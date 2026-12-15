import fs from "node:fs";
import path from "node:path";
import express from "express";
import { resilientFetch } from "../../src/lib/resilience/retryPolicy";
import {
  APP_VERSION,
  isValidGithubRepo,
  normalizeGithubRepo,
} from "../../src/lib/githubUpdater";
import {
  OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64,
  auditPluginSource,
  checkPluginCompatibility,
  validatePluginManifest,
  verifyPluginPackage,
} from "../../src/lib/plugins/pluginCrypto";
import {
  HIBI_PLUGIN_API_VERSION,
  PLUGIN_MAX_BUNDLE_BYTES,
} from "../../src/lib/plugins/pluginTypes";
import {
  PLUGIN_DOCS_MANIFEST,
  computePluginDocsBytes,
} from "../../src/lib/plugins/pluginDocsCatalog";
import { isLoopbackLocalUrl } from "../../src/lib/nmt/localRuntimeDiscovery";
import { sendError, type ServerRouteContext } from "./shared";

export function createPluginsRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const { pluginRegistryPath, pluginDocsDir, pluginSdkPath } = ctx.paths;

  router.get("/api/plugins/registry", async (req, res) => {
    const readLocalRegistry = (): unknown => {
      try {
        return JSON.parse(fs.readFileSync(pluginRegistryPath, "utf-8"));
      } catch {
        return null;
      }
    };

    const sync = String(req.query.sync ?? "") === "1";
    const repoRaw = String(req.query.repo ?? "").trim();

    if (sync && repoRaw && isValidGithubRepo(repoRaw)) {
      const safeRepo = normalizeGithubRepo(repoRaw);
      const rawUrl = `https://raw.githubusercontent.com/${safeRepo}/main/registry/plugins/index.json`;
      try {
        const { response: upstream } = await resilientFetch(
          rawUrl,
          {
            headers: { Accept: "application/json", "User-Agent": `Hibi/${APP_VERSION}` },
          },
          {
            policy: { timeoutMs: 6_000, maxRetries: 1 },
            circuitKey: "upstream:github-raw",
          }
        );
        if (upstream.ok) {
          const remote: unknown = await upstream.json();
          if (
            remote &&
            typeof remote === "object" &&
            "plugins" in remote &&
            Array.isArray((remote as { plugins: unknown }).plugins)
          ) {
            res.json({
              registry: remote,
              source: "github",
              note: `Registry synced from github.com/${safeRepo}`,
            });
            return;
          }
        }
      } catch {
        // Fallback cleanly to verified local registry below
      }
    }

    const local = readLocalRegistry();
    if (!local) {
      res.status(500).json({ error: "Official plugin registry not found." });
      return;
    }
    res.json({
      registry: local,
      source: "server",
      note: sync ? "Verified local registry loaded (remote GitHub unavailable)." : undefined,
    });
  });

  router.get("/api/plugins/docs", (_req, res) => {
    const docs = PLUGIN_DOCS_MANIFEST.map((entry) => {
      const resolved = path.resolve(pluginDocsDir, entry.fileName);
      if (!resolved.startsWith(pluginDocsDir + path.sep)) {
        return { ...entry, content: "" };
      }
      try {
        const content = fs.readFileSync(resolved, "utf-8");
        return { ...entry, content };
      } catch {
        return { ...entry, content: "" };
      }
    }).filter((d) => d.content.length > 0);

    let sdkTypes = "";
    try {
      sdkTypes = fs.readFileSync(pluginSdkPath, "utf-8");
    } catch {
      sdkTypes = "";
    }

    res.json({
      docs,
      sdkTypes,
      source: "server-fs",
      apiVersion: HIBI_PLUGIN_API_VERSION,
      totalBytes: computePluginDocsBytes(docs, sdkTypes),
    });
  });

  router.post("/api/plugins/validate", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const code = typeof body.code === "string" ? body.code : "";
      if (new TextEncoder().encode(code).byteLength > PLUGIN_MAX_BUNDLE_BYTES) {
        res.status(413).json({ error: "Plugin code exceeds the 512 KB limit." });
        return;
      }

      const manifestRes = validatePluginManifest(body.manifest);
      const staticAudit = auditPluginSource(code);
      if (!manifestRes.ok) {
        res.status(400).json({
          valid: false,
          manifestErrors: manifestRes.errors,
          staticAudit,
        });
        return;
      }

      const compatibility = checkPluginCompatibility(manifestRes.manifest);
      const verification = await verifyPluginPackage(
        manifestRes.manifest,
        code,
        OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64
      );

      res.json({
        valid: compatibility.compatible && staticAudit.safeToRun && verification.integrityValid,
        manifestErrors: [],
        compatibility,
        verification,
        staticAudit,
      });
    } catch (err) {
      sendError(res, err, 400);
    }
  });

  router.post("/api/anki/connect", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawUrl =
        typeof body.url === "string" && body.url.trim()
          ? body.url.trim()
          : "http://127.0.0.1:8765";
      if (!isLoopbackLocalUrl(rawUrl)) {
        res.status(400).json({
          result: null,
          error: "AnkiConnect proxy only permits local loopback URLs (127.0.0.1 or localhost).",
        });
        return;
      }
      const payload =
        body.payload && typeof body.payload === "object"
          ? (body.payload as Record<string, unknown>)
          : null;
      if (!payload || typeof payload.action !== "string") {
        res.status(400).json({
          result: null,
          error: "Invalid AnkiConnect payload (missing action).",
        });
        return;
      }
      const timeoutMs =
        typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
          ? Math.max(400, Math.min(8000, Math.round(body.timeoutMs)))
          : 2500;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const upstream = await fetch(rawUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const data = (await upstream.json().catch(() => null)) as {
          result?: unknown;
          error?: string | null;
        } | null;
        if (!upstream.ok || !data) {
          res.status(200).json({
            result: null,
            error: `AnkiConnect returned HTTP ${upstream.status}.`,
          });
          return;
        }
        res.json({
          result: data.result ?? null,
          error: typeof data.error === "string" ? data.error : null,
        });
      } catch (err: unknown) {
        const msg =
          err instanceof Error && err.name === "AbortError"
            ? "AnkiConnect connection timed out (is Anki open with add-on 2055492159?)."
            : err instanceof Error
              ? err.message
              : "Unable to reach AnkiConnect.";
        res.status(200).json({ result: null, error: msg });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.post("/api/anki/fetch-media", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
      if (!rawUrl) {
        res.status(400).json({ error: "Media URL is required." });
        return;
      }
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        res.status(400).json({ error: "Invalid media URL." });
        return;
      }
      const host = parsed.hostname.toLowerCase();
      if (
        parsed.protocol !== "https:" ||
        (host !== "upload.wikimedia.org" && host !== "commons.wikimedia.org")
      ) {
        res.status(400).json({ error: "Only Wikimedia Commons HTTPS media URLs are permitted." });
        return;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const upstream = await fetch(parsed.toString(), {
          method: "GET",
          headers: {
            "User-Agent": "HibiTranslator/1.2 (Study Mode; https://github.com/hibi)",
            Accept: "image/*,*/*;q=0.8",
          },
          signal: controller.signal,
        });
        if (!upstream.ok) {
          res.status(502).json({ error: `Wikimedia media fetch failed (HTTP ${upstream.status}).` });
          return;
        }
        const arr = new Uint8Array(await upstream.arrayBuffer());
        if (arr.byteLength > 4 * 1024 * 1024) {
          res.status(413).json({ error: "Media file exceeds 4 MB limit." });
          return;
        }
        const mimeType = upstream.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
        res.json({
          dataBase64: Buffer.from(arr).toString("base64"),
          mimeType,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  return router;
}
