import express from "express";
import { recognizeImageNativeOs } from "../services/crossPlatformOcr";
import { runGoogleLensProtoOcr } from "../services/googleLensOcr";
import { runAiOcr, runAiOcrStructured } from "../../src/lib/aiEngine";
import { OCR_MAX_IMAGE_BASE64_CHARS } from "../../src/lib/ocrWorkspace";
import { extractRetryAfterMs, resilientFetch } from "../../src/lib/resilience/retryPolicy";
import { APP_VERSION } from "../../src/lib/githubUpdater";
import {
  WIKIMEDIA_DEFAULT_PAGE_SIZE,
  WIKIMEDIA_MAX_QUERY_LENGTH,
  buildWikimediaApiUrl,
  normalizeMediaFilter,
  normalizeSortMode,
  parseWikimediaApiResponse,
} from "../../src/lib/wikimedia/wikimediaCommons";
import type { WikimediaSearchResponse } from "../../src/lib/wikimedia/wikimediaTypes";
import {
  parseByokService,
  parseResilienceFromBody,
  sendError,
  type ServerRouteContext,
} from "./shared";

const WIKIMEDIA_CACHE_TTL_MS = 5 * 60 * 1000;
const WIKIMEDIA_CACHE_MAX_ENTRIES = 120;

export function createOcrRouter(_ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const wikimediaCache = new Map<string, { expiresAt: number; data: WikimediaSearchResponse }>();

  router.post("/api/ocr/google-lens", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
      if (!imageBase64.trim() || imageBase64.length > OCR_MAX_IMAGE_BASE64_CHARS) {
        res.status(400).json({ error: "Invalid image or exceeds the allowed size limit." });
        return;
      }
      const languageCode =
        typeof body.languageCode === "string" ? body.languageCode.slice(0, 24) : "eng";
      const region = typeof body.region === "string" ? body.region.slice(0, 8) : undefined;
      const rawW = Number(body.imageWidth ?? 0);
      const rawH = Number(body.imageHeight ?? 0);
      const inAppLensKey =
        typeof body.googleLensApiKey === "string" ? body.googleLensApiKey.trim() : "";
      const result = await runGoogleLensProtoOcr({
        imageBase64,
        imageWidth: Number.isFinite(rawW) && rawW > 0 ? rawW : undefined,
        imageHeight: Number.isFinite(rawH) && rawH > 0 ? rawH : undefined,
        languageCode,
        region,
        apiKey: inAppLensKey || undefined,
        resilience: parseResilienceFromBody(body),
      });
      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/ocr/native", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawB64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
      if (!rawB64.trim() || rawB64.length > OCR_MAX_IMAGE_BASE64_CHARS) {
        res.status(400).json({ error: "Invalid image or exceeds the allowed size limit." });
        return;
      }
      const cleanB64 = rawB64.includes(",")
        ? rawB64.slice(rawB64.indexOf(",") + 1).trim()
        : rawB64.trim();
      const imageBytes = Buffer.from(cleanB64, "base64");
      if (imageBytes.byteLength === 0) {
        res.status(400).json({ error: "Empty base64 image." });
        return;
      }
      const rawMime = typeof body.mimeType === "string" ? body.mimeType.toLowerCase() : "image/png";
      const mimeType = /^image\/(png|jpeg|jpg|webp|bmp|gif)$/.test(rawMime) ? rawMime : "image/png";
      const ocrLangCode =
        typeof body.ocrLangCode === "string" ? body.ocrLangCode.slice(0, 32) : "eng";
      const rawW = Number(body.imageWidth ?? 1000);
      const rawH = Number(body.imageHeight ?? 1000);
      const imageWidth = Number.isFinite(rawW) && rawW > 0 ? Math.round(rawW) : 1000;
      const imageHeight = Number.isFinite(rawH) && rawH > 0 ? Math.round(rawH) : 1000;

      const result = await recognizeImageNativeOs({
        imageBytes,
        mimeType,
        ocrLangCode,
        imageWidth,
        imageHeight,
      });

      if (!result) {
        res.status(503).json({
          available: false,
          error: "Native OS OCR engine is unavailable in this environment.",
        });
        return;
      }

      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/ocr", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const imageBase64 = String(body.imageBase64 ?? "");
      if (!imageBase64.trim()) {
        res.status(400).json({ error: "No image provided." });
        return;
      }
      const mimeType = String(body.mimeType ?? "image/png");
      const langHint = String(body.langHint ?? "English");
      const text = await runAiOcr(service, imageBase64, mimeType, langHint, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json({ text });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/ocr-structured", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
      if (!imageBase64.trim() || imageBase64.length > OCR_MAX_IMAGE_BASE64_CHARS) {
        res.status(400).json({ error: "Invalid image or exceeds the allowed size limit." });
        return;
      }
      const rawMime = typeof body.mimeType === "string" ? body.mimeType.toLowerCase() : "image/png";
      const mimeType = /^image\/(png|jpeg|jpg|webp|bmp|gif)$/.test(rawMime) ? rawMime : "image/png";
      const langHint = typeof body.langHint === "string" ? body.langHint.slice(0, 48) : "English";
      const imageWidth = Number(body.imageWidth ?? 1000);
      const imageHeight = Number(body.imageHeight ?? 1000);
      const result = await runAiOcrStructured(
        service,
        imageBase64,
        mimeType,
        langHint,
        Number.isFinite(imageWidth) && imageWidth > 0 ? imageWidth : 1000,
        Number.isFinite(imageHeight) && imageHeight > 0 ? imageHeight : 1000,
        {
          resilience: parseResilienceFromBody(body),
          circuitKey: `ai:${service.id}`,
        }
      );
      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.get("/api/wikimedia/search", async (req, res) => {
    const started = performance.now();
    try {
      const rawQ = typeof req.query.q === "string" ? req.query.q : "";
      const query = rawQ.trim().slice(0, WIKIMEDIA_MAX_QUERY_LENGTH);
      if (!query) {
        res.status(400).json({ error: "Provide a search term for Wikimedia Commons." });
        return;
      }

      const filter = normalizeMediaFilter(req.query.filter);
      const sort = normalizeSortMode(req.query.sort);
      const rawOffset = Number(req.query.offset ?? 0);
      const rawLimit = Number(req.query.limit ?? WIKIMEDIA_DEFAULT_PAGE_SIZE);
      const offset = Number.isFinite(rawOffset) ? rawOffset : 0;
      const limit = Number.isFinite(rawLimit) ? rawLimit : WIKIMEDIA_DEFAULT_PAGE_SIZE;

      const built = buildWikimediaApiUrl({
        query,
        filter,
        sort,
        offset,
        limit,
        thumbWidth: 640,
      });

      const cacheKey = `${built.effectiveSearch}|${sort}|${built.offset}|${built.limit}`;
      const cached = wikimediaCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        wikimediaCache.delete(cacheKey);
        wikimediaCache.set(cacheKey, cached);
        res.json({
          ...cached.data,
          cached: true,
          elapsedMs: Math.round((performance.now() - started) * 10) / 10,
        });
        return;
      }

      const { response: upstream } = await resilientFetch(
        built.url,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": `HibiTranslator/${APP_VERSION} (https://github.com/klaus-2/hibi; Wikimedia Commons Visual Search)`,
            "Api-User-Agent": `HibiTranslator/${APP_VERSION} (Wikimedia Commons Visual Search)`,
          },
        },
        {
          policy: { timeoutMs: 12_000, maxRetries: 2 },
          circuitKey: "upstream:wikimedia",
          pacerKey: "wikimedia",
        }
      );

      if (upstream.status === 429) {
        const retryAfterMs = extractRetryAfterMs(upstream.headers);
        if (retryAfterMs !== null && retryAfterMs > 0) {
          res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
        }
        res.status(429).json({
          error:
            "Wikimedia Commons reached a temporary request limit. Wait a few seconds and try again.",
          retryAfterMs,
        });
        return;
      }

      if (!upstream.ok) {
        res.status(502).json({
          error: `Wikimedia Commons responded with status ${upstream.status}. Try again shortly.`,
        });
        return;
      }

      const rawJson: unknown = await upstream.json();
      const parsed = parseWikimediaApiResponse(rawJson, {
        query,
        effectiveSearch: built.effectiveSearch,
        filter,
        sort,
        offset: built.offset,
        limit: built.limit,
      });

      if (wikimediaCache.size >= WIKIMEDIA_CACHE_MAX_ENTRIES) {
        const oldestKey = wikimediaCache.keys().next().value;
        if (typeof oldestKey === "string") {
          wikimediaCache.delete(oldestKey);
        }
      }
      wikimediaCache.set(cacheKey, {
        expiresAt: Date.now() + WIKIMEDIA_CACHE_TTL_MS,
        data: parsed,
      });

      res.json({
        ...parsed,
        cached: false,
        elapsedMs: Math.round((performance.now() - started) * 10) / 10,
      });
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        res.status(504).json({
          error: "Timed out while querying Wikimedia Commons. Try again.",
        });
        return;
      }
      sendError(res, err, 502);
    }
  });

  return router;
}
