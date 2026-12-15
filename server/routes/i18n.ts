import fs from "node:fs";
import path from "node:path";
import express from "express";
import { runYandexSpellcheck } from "../services/hunspellEngine";
import {
  addWordToCrossPlatformDictionary,
  listCrossPlatformSpellcheckLanguages,
  runCrossPlatformSystemSpellcheck,
} from "../services/crossPlatformSpellcheck";
import {
  getMaxTomlBytes,
  isValidLocaleCode,
  parseTomlLocale,
} from "../../src/lib/i18n/tomlCodec";
import type { ServerLocaleSummary } from "../../src/lib/i18n/i18nTypes";
import {
  getXdxfCatalogPayload,
  isValidXdxfCatalogId,
  listXdxfCatalogSpecs,
} from "../../src/lib/offlineDict/xdxfCatalog";
import { sendError, type ServerRouteContext } from "./shared";

function resolveConfinedTomlPath(dir: string, code: string): string | null {
  if (!isValidLocaleCode(code)) return null;
  const candidate = path.resolve(dir, `${code}.toml`);
  if (!candidate.startsWith(dir + path.sep)) return null;
  return candidate;
}

export function createI18nRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const { localesDir, localeOverridesDir } = ctx.paths;

  router.get("/api/i18n/locales", (_req, res) => {
    try {
      const summaries = new Map<string, ServerLocaleSummary>();

      if (fs.existsSync(localesDir)) {
        const builtInFiles = fs
          .readdirSync(localesDir)
          .filter((f) => f.endsWith(".toml"))
          .sort();
        for (const file of builtInFiles) {
          const code = file.replace(/\.toml$/i, "");
          const filePath = resolveConfinedTomlPath(localesDir, code);
          if (!filePath) continue;
          const rawToml = fs.readFileSync(filePath, "utf8");
          const parsed = parseTomlLocale(rawToml, {
            fallbackCode: code,
            isBuiltIn: true,
            isModified: false,
          });
          summaries.set(parsed.meta.code, {
            code: parsed.meta.code,
            meta: parsed.meta,
            isBuiltIn: true,
            isModified: false,
            rawToml,
          });
        }
      }

      if (fs.existsSync(localeOverridesDir)) {
        const overrideFiles = fs
          .readdirSync(localeOverridesDir)
          .filter((f) => f.endsWith(".toml"))
          .sort();
        for (const file of overrideFiles) {
          const code = file.replace(/\.toml$/i, "");
          const filePath = resolveConfinedTomlPath(localeOverridesDir, code);
          if (!filePath) continue;
          const stat = fs.statSync(filePath);
          const rawToml = fs.readFileSync(filePath, "utf8");
          const isBuiltIn = summaries.has(code);
          const parsed = parseTomlLocale(rawToml, {
            fallbackCode: code,
            isBuiltIn,
            isModified: true,
            updatedAt: Math.floor(stat.mtimeMs),
          });
          summaries.set(parsed.meta.code, {
            code: parsed.meta.code,
            meta: parsed.meta,
            isBuiltIn,
            isModified: true,
            rawToml,
            updatedAt: Math.floor(stat.mtimeMs),
          });
        }
      }

      res.json({ locales: Array.from(summaries.values()) });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.put("/api/i18n/locales/:code", (req, res) => {
    try {
      const code = typeof req.params.code === "string" ? req.params.code.trim() : "";
      const overridePath = resolveConfinedTomlPath(localeOverridesDir, code);
      if (!overridePath) {
        res.status(400).json({ error: "Invalid BCP-47 language code." });
        return;
      }

      const rawToml =
        req.body && typeof req.body === "object" && typeof req.body.rawToml === "string"
          ? req.body.rawToml
          : "";
      if (!rawToml.trim()) {
        res.status(400).json({ error: "Empty TOML content." });
        return;
      }
      if (Buffer.byteLength(rawToml, "utf8") > getMaxTomlBytes()) {
        res.status(413).json({ error: "TOML file exceeds the maximum limit of 256 KB." });
        return;
      }

      const parsed = parseTomlLocale(rawToml, { fallbackCode: code, isModified: true });
      if (parsed.meta.code !== code) {
        res.status(400).json({
          error: `[meta].code ("${parsed.meta.code}") does not match route ("${code}").`,
        });
        return;
      }

      fs.mkdirSync(localeOverridesDir, { recursive: true });
      fs.writeFileSync(overridePath, rawToml, "utf8");

      res.json({
        ok: true,
        code,
        meta: parsed.meta,
        keyCount: Object.keys(parsed.messages).length,
        updatedAt: Date.now(),
      });
    } catch (err) {
      sendError(res, err, 400);
    }
  });

  router.delete("/api/i18n/locales/:code", (req, res) => {
    try {
      const code = typeof req.params.code === "string" ? req.params.code.trim() : "";
      const overridePath = resolveConfinedTomlPath(localeOverridesDir, code);
      if (!overridePath) {
        res.status(400).json({ error: "Invalid BCP-47 language code." });
        return;
      }
      if (fs.existsSync(overridePath)) {
        fs.unlinkSync(overridePath);
      }
      res.json({ ok: true, code });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.get("/api/dictionaries/xdxf/catalog", (_req, res) => {
    try {
      const dictionaries = listXdxfCatalogSpecs();
      res.setHeader("Cache-Control", "public, max-age=300");
      res.json({ dictionaries });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.get("/api/dictionaries/xdxf/:id", (req, res) => {
    try {
      const id = typeof req.params.id === "string" ? req.params.id.trim() : "";
      if (!isValidXdxfCatalogId(id)) {
        res.status(404).json({ error: "XDXF catalog dictionary not found." });
        return;
      }
      const payload = getXdxfCatalogPayload(id);
      if (!payload) {
        res.status(404).json({ error: "XDXF catalog dictionary not found." });
        return;
      }
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader("X-Content-SHA256", payload.spec.sha256);
      res.setHeader("Cache-Control", "public, max-age=3600");
      res.send(Buffer.from(payload.bytes));
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.get("/api/spellcheck/languages", async (_req, res) => {
    try {
      const languages = await listCrossPlatformSpellcheckLanguages();
      res.json({ languages });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.post("/api/spellcheck", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (text.length > 12_000) {
        res.status(400).json({ error: "Text exceeds the maximum limit for spell checking." });
        return;
      }
      const langCode = typeof body.langCode === "string" ? body.langCode.slice(0, 24) : "auto";
      const provider = body.provider === "yandex" ? "yandex" : "system";
      const result =
        provider === "yandex"
          ? await runYandexSpellcheck(text, langCode)
          : await runCrossPlatformSystemSpellcheck(text, langCode);
      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/spellcheck/add-word", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const word = typeof body.word === "string" ? body.word.trim() : "";
      const langCode = typeof body.langCode === "string" ? body.langCode.slice(0, 24) : "en_US";
      if (!word || word.length > 64) {
        res.status(400).json({ error: "Invalid word for the personal dictionary." });
        return;
      }
      const out = await addWordToCrossPlatformDictionary(word, langCode);
      res.json(out);
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  return router;
}
