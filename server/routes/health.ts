import fs from "node:fs";
import path from "node:path";
import express from "express";
import {
  getAllLegacyServiceMetas,
  probeNativeServiceHealth,
} from "../services/legacyServiceRunner";
import { discoverInstalledHunspellDictionaries } from "../services/hunspellEngine";
import { getPlatformCapabilities } from "../services/platformCapabilities";
import { sharedBingAuthManager } from "../services/bingAuthManager";
import { isPdfFontId, resolveServerPdfFontBytes } from "../services/pdfFontProvider";
import { probeAiServiceHealth } from "../../src/lib/aiEngine";
import {
  extractRetryAfterMs,
  resilientFetch,
  sharedCircuitBreaker,
  sharedRetryMetrics,
} from "../../src/lib/resilience/retryPolicy";
import { sharedHostTimeoutTracker } from "../../src/lib/resilience/hostTimeout";
import {
  aggregateSystemHealth,
  type ServiceHealthReport,
  type SubsystemHealth,
  type SystemHealthSnapshot,
} from "../../src/lib/resilience/healthCheck";
import { sharedRequestPacer } from "../../src/lib/resilience/requestPacer";
import {
  sanitizeGoogleDomainSuffix,
  sharedGoogleFreeHealth,
} from "../../src/lib/resilience/googleFreeHealth";
import {
  APP_VERSION,
  isValidGithubRepo,
  normalizeGithubRelease,
  normalizeGithubRepo,
} from "../../src/lib/githubUpdater";
import { LOCAL_NMT_SERVICE_ID, LOCAL_NMT_SERVICE_META } from "../../src/lib/nmt/localNmtEngine";
import type { AiServiceConfig } from "../../src/types/ai";
import type { GitHubReleaseEntry } from "../../src/types/hibi";
import {
  parseByokService,
  parseResilienceFromBody,
  readJsonAsset,
  runWithConcurrency,
  sendError,
  type ServerRouteContext,
} from "./shared";

const MAX_PROVIDER_HEALTH_CACHE = 120;
const MAX_PROBE_BATCH_TARGETS = 25;
const PROBE_CONCURRENCY = 5;

export function createHealthRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const { assetsDir, localesDir, pluginRegistryPath } = ctx.paths;
  const providerHealthCache = new Map<string, ServiceHealthReport>();

  const cacheProviderHealth = (report: ServiceHealthReport): void => {
    if (
      providerHealthCache.size >= MAX_PROVIDER_HEALTH_CACHE &&
      !providerHealthCache.has(report.serviceKey)
    ) {
      const oldestKey = providerHealthCache.keys().next().value;
      if (typeof oldestKey === "string") {
        providerHealthCache.delete(oldestKey);
      }
    }
    providerHealthCache.set(report.serviceKey, report);
  };

  const buildSystemHealthSnapshot = (startedMs: number): SystemHealthSnapshot => {
    const subsystems: SubsystemHealth[] = [];

    const assetsStart = performance.now();
    const langsExist = fs.existsSync(path.join(assetsDir, "languages.json"));
    subsystems.push({
      id: "assets",
      label: "Assets & Languages",
      status: langsExist ? "healthy" : "unhealthy",
      detail: langsExist ? "languages.json loaded" : "Assets directory missing",
      latencyMs: Math.max(1, Math.round(performance.now() - assetsStart)),
    });

    const svcStart = performance.now();
    const legacyServices = getAllLegacyServiceMetas(assetsDir);
    subsystems.push({
      id: "legacy_services",
      label: "Native Services",
      status: legacyServices.length > 0 ? "healthy" : "degraded",
      detail: `${legacyServices.length} services available`,
      latencyMs: Math.max(1, Math.round(performance.now() - svcStart)),
    });

    const locStart = performance.now();
    const localeFiles = fs.existsSync(localesDir)
      ? fs.readdirSync(localesDir).filter((f) => f.endsWith(".toml"))
      : [];
    subsystems.push({
      id: "locales",
      label: "Interface Languages (TOML)",
      status: localeFiles.length > 0 ? "healthy" : "degraded",
      detail: `${localeFiles.length} language packs`,
      latencyMs: Math.max(1, Math.round(performance.now() - locStart)),
    });

    const spellStart = performance.now();
    const hunspellDicts = discoverInstalledHunspellDictionaries();
    subsystems.push({
      id: "hunspell",
      label: "Spell Checker",
      status: "healthy",
      detail:
        hunspellDicts.length === 1
          ? "1 local dictionary"
          : hunspellDicts.length > 1
            ? `${hunspellDicts.length} local dictionaries`
            : "Fallback mode (Yandex Speller available)",
      latencyMs: Math.max(1, Math.round(performance.now() - spellStart)),
    });

    const regStart = performance.now();
    const regExists = fs.existsSync(pluginRegistryPath);
    subsystems.push({
      id: "plugin_registry",
      label: "Plugin Registry",
      status: regExists ? "healthy" : "degraded",
      detail: regExists ? "Signed local registry ready" : "Local registry not found",
      latencyMs: Math.max(1, Math.round(performance.now() - regStart)),
    });

    const googleFree = sharedGoogleFreeHealth.getSnapshot();
    const bingAuth = sharedBingAuthManager.getStatus();
    const pacer = sharedRequestPacer.listSnapshots();

    const providers = Array.from(providerHealthCache.values());
    const status = aggregateSystemHealth(subsystems, providers);
    const serverLatencyMs = Math.max(1, Math.round(performance.now() - startedMs));

    return {
      status,
      version: APP_VERSION,
      checkedAt: new Date().toISOString(),
      uptimeSec: Math.max(0, Math.floor((Date.now() - ctx.serverStartedAt) / 1000)),
      serverLatencyMs,
      runtime: "express-server",
      subsystems,
      circuits: sharedCircuitBreaker.listSnapshots(),
      retryMetrics: sharedRetryMetrics.getSnapshot(),
      providers,
      hostTimeouts: sharedHostTimeoutTracker.listSnapshots(),
      pacer,
      googleFree,
      bingAuth,
    };
  };

  router.get("/api/health/live", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      status: "ok",
      version: APP_VERSION,
      uptimeSec: Math.max(0, Math.floor((Date.now() - ctx.serverStartedAt) / 1000)),
      checkedAt: new Date().toISOString(),
    });
  });

  router.get("/api/health", (_req, res) => {
    const started = performance.now();
    res.setHeader("Cache-Control", "no-store");
    const snapshot = buildSystemHealthSnapshot(started);
    const httpCode = snapshot.status === "unhealthy" ? 503 : 200;
    res.status(httpCode).json(snapshot);
  });

  router.post("/api/health/probe", async (req, res) => {
    const started = performance.now();
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawNativeIds = Array.isArray(body.nativeServiceIds) ? body.nativeServiceIds : [];
      const nativeIds = Array.from(
        new Set(
          rawNativeIds
            .map((id) => Number(id))
            .filter((id) => Number.isFinite(id) && id > 0 && id < 1000)
        )
      ).slice(0, 15);

      const rawAiServices = Array.isArray(body.aiServices) ? body.aiServices : [];
      const aiServices: AiServiceConfig[] = [];
      for (const item of rawAiServices.slice(0, 15)) {
        try {
          aiServices.push(parseByokService(item));
        } catch {
          // Ignore malformed/blocked service items in batch health probe
        }
      }

      const rawDomain = typeof body.preferredDomain === "string" ? body.preferredDomain.trim() : "com";
      const preferredDomain = /^[a-z0-9.-]{1,16}$/i.test(rawDomain) ? rawDomain : "com";
      const myMemoryEmail =
        typeof body.myMemoryEmail === "string" ? body.myMemoryEmail.trim().slice(0, 254) : undefined;
      const libreTranslateUrl =
        typeof body.libreTranslateUrl === "string"
          ? body.libreTranslateUrl.trim().slice(0, 512)
          : undefined;
      const libreTranslateApiKey =
        typeof body.libreTranslateApiKey === "string"
          ? body.libreTranslateApiKey.trim().slice(0, 512)
          : undefined;
      const resilience = parseResilienceFromBody(body);

      type ProbeTask =
        | { kind: "native"; serviceId: number }
        | { kind: "ai"; service: AiServiceConfig };

      const tasks: ProbeTask[] = [
        ...nativeIds.map((serviceId): ProbeTask => ({ kind: "native", serviceId })),
        ...aiServices.map((service): ProbeTask => ({ kind: "ai", service })),
      ].slice(0, MAX_PROBE_BATCH_TARGETS);

      const probed = await runWithConcurrency(tasks, PROBE_CONCURRENCY, async (task) => {
        const report =
          task.kind === "native"
            ? await probeNativeServiceHealth(assetsDir, task.serviceId, {
                preferredDomain,
                timeoutMs: Math.min(resilience?.timeoutMs ?? 6_000, 8_000),
                resilience,
                myMemoryEmail,
                libreTranslateUrl,
                libreTranslateApiKey,
              })
            : await probeAiServiceHealth(task.service, {
                resilience,
                circuitKey: `ai:${task.service.id}`,
                circuitBreaker: sharedCircuitBreaker,
              });
        cacheProviderHealth(report);
        return report;
      });

      const snapshot = buildSystemHealthSnapshot(started);
      res.status(200).json({ snapshot, probed });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.post("/api/health/google-free", async (req, res) => {
    const started = performance.now();
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "probe";
      const domain = sanitizeGoogleDomainSuffix(
        typeof body.preferredDomain === "string" ? body.preferredDomain : "com"
      );

      if (action === "clear-bypass") {
        sharedGoogleFreeHealth.clearBypass();
      } else if (action === "bypass") {
        const durationSec = Math.max(10, Math.min(300, Number(body.durationSec ?? 120) || 120));
        sharedGoogleFreeHealth.setManualBypass(
          durationSec * 1000,
          `Manual bypass enabled for ${durationSec}s`
        );
      } else {
        await sharedGoogleFreeHealth.probe({
          preferredDomain: domain,
          timeoutMs: 6_000,
        });
      }

      const gSnap = sharedGoogleFreeHealth.getSnapshot(domain);
      const primaryMirror =
        gSnap.mirrors.find((m) => m.host === gSnap.activeMirrorHost) ?? gSnap.mirrors[0];
      cacheProviderHealth({
        serviceKey: "native:1",
        serviceId: 1,
        label: "Google",
        kind: "native",
        status: gSnap.bypassActive
          ? "cooldown"
          : gSnap.status === "healthy"
            ? "healthy"
            : gSnap.status === "degraded"
              ? "degraded"
              : "unknown",
        latencyMs: gSnap.lastLatencyMs,
        httpStatus: primaryMirror?.httpStatus ?? null,
        checkedAt: new Date().toISOString(),
        lastSuccessAt: gSnap.status === "healthy" ? new Date().toISOString() : null,
        consecutiveFailures: primaryMirror?.consecutiveFailures ?? 0,
        retryAfterMs:
          gSnap.bypassUntil && gSnap.bypassUntil > Date.now()
            ? Math.max(0, gSnap.bypassUntil - Date.now())
            : null,
        retryAfterUntil: gSnap.bypassUntil,
        circuitState: gSnap.bypassActive ? "open" : "closed",
        attempts: 1,
        message: gSnap.bypassActive
          ? `Bypass active: ${gSnap.bypassReason ?? "automatic failover"}`
          : gSnap.status === "healthy"
            ? `Free endpoint operational (${gSnap.activeMirrorHost ?? "translate.googleapis.com"})`
            : "Ready to probe",
        detail: gSnap.activeMirrorHost ?? "translate.googleapis.com",
      });

      const snapshot = buildSystemHealthSnapshot(started);
      res.status(200).json({
        googleFree: snapshot.googleFree,
        snapshot,
      });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/health/reset-circuits", (req, res) => {
    const started = performance.now();
    res.setHeader("Cache-Control", "no-store");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const key =
      typeof body.key === "string" && body.key.trim() ? body.key.trim().slice(0, 120) : null;
    if (key) {
      sharedCircuitBreaker.reset(key);
      providerHealthCache.delete(key);
      if (key === "native:1" || key === "google-free") {
        sharedGoogleFreeHealth.clearBypass();
      }
    } else {
      sharedCircuitBreaker.resetAll();
      sharedGoogleFreeHealth.clearBypass();
      sharedRequestPacer.reset();
      for (const [k, report] of providerHealthCache.entries()) {
        if (report.circuitState !== "closed") {
          providerHealthCache.set(k, {
            ...report,
            circuitState: "closed",
            retryAfterMs: null,
            retryAfterUntil: null,
            status: report.status === "cooldown" ? "unknown" : report.status,
          });
        }
      }
    }
    const snapshot = buildSystemHealthSnapshot(started);
    res.status(200).json({
      ok: true,
      circuits: snapshot.circuits,
      snapshot,
    });
  });

  router.get("/api/fonts/pdf/:fontId", async (req, res) => {
    try {
      const rawId = typeof req.params.fontId === "string" ? req.params.fontId.trim() : "";
      if (!isPdfFontId(rawId)) {
        res.status(400).json({ error: "Invalid PDF font identifier." });
        return;
      }
      const bytes = await resolveServerPdfFontBytes(rawId, {
        assetsDir,
      });
      if (!bytes) {
        res.status(404).json({ error: `Unicode font '${rawId}' is unavailable on the server.` });
        return;
      }
      res.setHeader("Content-Type", "font/ttf");
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.status(200).send(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.get("/api/platform/capabilities", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
      const capabilities = await getPlatformCapabilities(forceRefresh);
      res.json(capabilities);
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.get("/api/bootstrap/assets", (_req, res) => {
    const languages = readJsonAsset(assetsDir, "languages.json", [
      { id: 1, name: "Auto", code: "auto" },
      { id: 17, name: "English", code: "en" },
      { id: 44, name: "Portuguese", code: "pt" },
      { id: 32, name: "Japanese", code: "ja" },
      { id: 50, name: "Spanish", code: "es" },
    ]);
    const ocrLanguages = readJsonAsset(assetsDir, "ocr_languages.json", {
      "17": "eng",
      "32": "jpn",
      "44": "por",
    });
    const keyboardLayouts = readJsonAsset(assetsDir, "keyboard_layouts.json", {});
    const legacyServices = getAllLegacyServiceMetas(assetsDir);
    const hasLocalNmt = legacyServices.some((s) => s.id === LOCAL_NMT_SERVICE_ID);
    const services = hasLocalNmt
      ? legacyServices
      : [...legacyServices, LOCAL_NMT_SERVICE_META];

    res.json({
      languages,
      ocr_languages: ocrLanguages,
      keyboard_layouts: keyboardLayouts,
      services,
    });
  });

  router.get("/api/updates/releases", async (req, res) => {
    try {
      const rawRepo = typeof req.query.repo === "string" ? req.query.repo : "";
      const repo = normalizeGithubRepo(rawRepo);
      if (!isValidGithubRepo(repo)) {
        res.status(400).json({ error: "Invalid GitHub repository (use owner/repo format)." });
        return;
      }
      const [owner, name] = repo.split("/");
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases?per_page=10`;
      const { response: ghResp } = await resilientFetch(
        apiUrl,
        {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": `Hibi/${APP_VERSION}`,
            "X-GitHub-Api-Version": "2022-11-28",
          },
        },
        {
          policy: { timeoutMs: 15_000, maxRetries: 2 },
          circuitKey: "upstream:github",
        }
      );

      if (ghResp.status === 404) {
        res.status(200).json({
          repo,
          current_version: APP_VERSION,
          releases: [],
          not_found: true,
          message: `GitHub repository '${repo}' not found or has no published releases yet.`,
        });
        return;
      }
      if (ghResp.status === 403 || ghResp.status === 429) {
        const retryAfterMs = extractRetryAfterMs(ghResp.headers);
        if (retryAfterMs !== null && retryAfterMs > 0) {
          res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
        }
        res.status(429).json({
          error: "GitHub API rate limit reached. Try again in a few minutes.",
          repo,
          retryAfterMs,
        });
        return;
      }
      if (!ghResp.ok) {
        res.status(502).json({
          error: `GitHub API returned HTTP ${ghResp.status}.`,
          repo,
        });
        return;
      }

      const rawList = (await ghResp.json()) as unknown;
      const releases: GitHubReleaseEntry[] = Array.isArray(rawList)
        ? rawList
            .map((item) => normalizeGithubRelease(item))
            .filter((entry): entry is GitHubReleaseEntry => entry !== null)
        : [];
      res.json({ repo, current_version: APP_VERSION, releases });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  return router;
}
