import express from "express";
import {
  CAP_DICTIONARY,
  CAP_TRANSLATE,
  runLegacyService,
} from "../services/legacyServiceRunner";
import {
  discoverHostOsVoices,
  synthesizeNativeVoiceWav,
} from "../services/nativeVoices";
import { translateWithDeepLFreeOneshot } from "../services/deeplFreeOneshot";
import { translateWithMyMemory } from "../services/myMemoryService";
import {
  detectLanguageWithLibreTranslate,
  fetchLibreTranslateLanguages,
  translateWithLibreTranslate,
} from "../services/libreTranslateService";
import {
  base64ToBytes,
  bytesToBase64,
  fetchAiModels,
  runAiConsensusSynthesis,
  runAiStt,
  runAiTextTransform,
  runAiTranslation,
  runAiTranslationStream,
  runAiTts,
  runAiWebSearch,
  testAiService,
} from "../../src/lib/aiEngine";
import type { ConsensusCandidate } from "../../src/lib/comparisonIntelligence";
import { ResilientHttpError } from "../../src/lib/resilience/retryPolicy";
import type { ResiliencePolicyConfig } from "../../src/lib/resilience/resilienceConfig";
import {
  RequestCoalescer,
  buildTranslationCoalesceKey,
} from "../../src/lib/resilience/requestCoalescer";
import {
  LOCAL_NMT_SERVICE_ID,
  LOCAL_NMT_SERVICE_META,
  translateLocalNmt,
} from "../../src/lib/nmt/localNmtEngine";
import { resolveHibiLangIdToNmtCode } from "../../src/lib/nmt/nmtModelStore";
import {
  discoverLocalAiRuntimes,
  isLoopbackLocalUrl,
} from "../../src/lib/nmt/localRuntimeDiscovery";
import type { AiServiceConfig } from "../../src/types/ai";
import {
  hashScopeSecret,
  parseByokService,
  parseResilienceFromBody,
  readJsonAsset,
  sendError,
  type ServerRouteContext,
} from "./shared";

export function createAiRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const { assetsDir } = ctx.paths;
  const serverTranslateCoalescer = new RequestCoalescer<unknown>({ abortGraceMs: 0 });

  router.post("/api/services/translate", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const serviceId = Number(body.serviceId);
      const text = String(body.text ?? "");
      const fromLang = Number(body.fromLang ?? 1);
      const toLang = Number(body.toLang ?? 17);
      if (!Number.isFinite(serviceId) || !text.trim() || text.length > 12000) {
        res.status(400).json({ error: "Invalid translation parameters." });
        return;
      }

      const preferredDomain =
        typeof body.preferredDomain === "string" ? body.preferredDomain : "com";
      const myMemoryEmail =
        typeof body.myMemoryEmail === "string"
          ? body.myMemoryEmail.trim().slice(0, 254)
          : undefined;
      const libreTranslateUrl =
        typeof body.libreTranslateUrl === "string"
          ? body.libreTranslateUrl.trim().slice(0, 512)
          : undefined;
      const libreTranslateApiKey =
        typeof body.libreTranslateApiKey === "string"
          ? body.libreTranslateApiKey.trim().slice(0, 512)
          : undefined;

      const extraScope = [
        `dom:${preferredDomain}`,
        myMemoryEmail ? `mm:${hashScopeSecret(myMemoryEmail)}` : "",
        libreTranslateUrl
          ? `lt:${hashScopeSecret(`${libreTranslateUrl}|${libreTranslateApiKey ?? ""}`)}`
          : "",
      ]
        .filter(Boolean)
        .join(",");

      const coalesceKey = buildTranslationCoalesceKey({
        serviceId,
        fromLang,
        toLang,
        text,
        extraScope,
      });

      const out = await serverTranslateCoalescer.run(coalesceKey, async () => {
        if (serviceId === LOCAL_NMT_SERVICE_ID) {
          const languages = readJsonAsset<{ id: number; code: string }[]>(
            assetsDir,
            "languages.json",
            []
          );
          const fromCode = resolveHibiLangIdToNmtCode(fromLang, languages);
          const toCode = resolveHibiLangIdToNmtCode(toLang, languages);
          const nmt = await translateLocalNmt({ text, fromCode, toCode });
          return {
            service_id: LOCAL_NMT_SERVICE_ID,
            service_name: LOCAL_NMT_SERVICE_META.name,
            translation: nmt.translation,
            source_language: fromLang,
            target_language: toLang,
            data: `${nmt.backendLabel} · ${nmt.latencyMs}ms`,
            service_link: "",
            error: null,
          };
        }
        return runLegacyService(assetsDir, {
          serviceId,
          text,
          fromLang,
          toLang,
          capability: CAP_TRANSLATE,
          preferredDomain,
          resilience: parseResilienceFromBody(body),
          myMemoryEmail,
          libreTranslateUrl,
          libreTranslateApiKey,
        });
      });
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/services/dictionary", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const serviceId = Number(body.serviceId);
      const text = String(body.text ?? "");
      const fromLang = Number(body.fromLang ?? 17);
      const toLang = Number(body.toLang ?? 44);
      if (!Number.isFinite(serviceId) || !text.trim() || text.length > 500) {
        res.status(400).json({ error: "Invalid dictionary parameters." });
        return;
      }
      const out = await runLegacyService(assetsDir, {
        serviceId,
        text,
        fromLang,
        toLang,
        capability: CAP_DICTIONARY,
        preferredDomain: typeof body.preferredDomain === "string" ? body.preferredDomain : "com",
        resilience: parseResilienceFromBody(body),
      });
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/services/deepl-free", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim() || text.length > 12_000) {
        res.status(400).json({ error: "Invalid text or exceeds the 12,000-character limit." });
        return;
      }
      const sourceLang = typeof body.sourceLang === "string" ? body.sourceLang.slice(0, 16) : "auto";
      const targetLang =
        typeof body.targetLang === "string" ? body.targetLang.slice(0, 16) : "PT-BR";
      const key = `deepl-free|${sourceLang}|${targetLang}|${text.replace(/\r\n/g, "\n").trim()}`;
      const out = await serverTranslateCoalescer.run(key, () =>
        translateWithDeepLFreeOneshot({
          text,
          sourceLang,
          targetLang,
          resilience: parseResilienceFromBody(body),
        })
      );
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/services/mymemory", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim() || text.length > 12_000) {
        res.status(400).json({ error: "Invalid text or exceeds the 12,000-character limit." });
        return;
      }
      const sourceLang = typeof body.sourceLang === "string" ? body.sourceLang.slice(0, 24) : "auto";
      const targetLang =
        typeof body.targetLang === "string" ? body.targetLang.slice(0, 24) : "pt-BR";
      const email = typeof body.email === "string" ? body.email.trim().slice(0, 254) : undefined;
      const key = `mymemory|${sourceLang}|${targetLang}|${email ? hashScopeSecret(email) : ""}|${text.replace(/\r\n/g, "\n").trim()}`;
      const out = await serverTranslateCoalescer.run(key, () =>
        translateWithMyMemory({
          text,
          sourceLang,
          targetLang,
          email,
          resilience: parseResilienceFromBody(body),
        })
      );
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/services/libretranslate", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim() || text.length > 24_000) {
        res.status(400).json({ error: "Invalid text or exceeds the 24,000-character limit." });
        return;
      }
      const sourceLang = typeof body.sourceLang === "string" ? body.sourceLang.slice(0, 24) : "auto";
      const targetLang = typeof body.targetLang === "string" ? body.targetLang.slice(0, 24) : "pt";
      const baseUrl =
        typeof body.baseUrl === "string" ? body.baseUrl.trim().slice(0, 512) : undefined;
      const apiKey =
        typeof body.apiKey === "string" ? body.apiKey.trim().slice(0, 512) : undefined;
      const alternatives =
        typeof body.alternatives === "number" && Number.isFinite(body.alternatives)
          ? Math.max(0, Math.min(3, Math.floor(body.alternatives)))
          : 2;

      const key = `libretranslate|${sourceLang}|${targetLang}|${alternatives}|${baseUrl ?? ""}|${apiKey ? hashScopeSecret(apiKey) : ""}|${text.replace(/\r\n/g, "\n").trim()}`;
      const out = await serverTranslateCoalescer.run(key, () =>
        translateWithLibreTranslate({
          text,
          sourceLang,
          targetLang,
          baseUrl,
          apiKey,
          alternatives,
          resilience: parseResilienceFromBody(body),
        })
      );
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/services/libretranslate/detect", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim() || text.length > 2_000) {
        res.status(400).json({ error: "Invalid text for language detection." });
        return;
      }
      const out = await detectLanguageWithLibreTranslate({
        text,
        baseUrl: typeof body.baseUrl === "string" ? body.baseUrl.trim().slice(0, 512) : undefined,
        apiKey: typeof body.apiKey === "string" ? body.apiKey.trim().slice(0, 512) : undefined,
        resilience: parseResilienceFromBody(body),
      });
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/services/libretranslate/languages", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = await fetchLibreTranslateLanguages({
        baseUrl: typeof body.baseUrl === "string" ? body.baseUrl.trim().slice(0, 512) : undefined,
        apiKey: typeof body.apiKey === "string" ? body.apiKey.trim().slice(0, 512) : undefined,
        timeoutMs: 8_000,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/translate", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const text = String(body.text ?? "");
      if (!text.trim()) {
        res.status(400).json({ error: "Input text is empty." });
        return;
      }
      const sourceLangName = String(body.sourceLangName ?? "Auto");
      const targetLangName = String(body.targetLangName ?? "English");
      const rawCtx = Array.isArray(body.contextWindow) ? body.contextWindow : [];
      const contextWindow = rawCtx
        .filter(
          (item): item is { source: string; target: string } =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as Record<string, unknown>).source === "string" &&
            typeof (item as Record<string, unknown>).target === "string"
        )
        .slice(-3)
        .map((pair) => ({
          source: pair.source.slice(0, 320),
          target: pair.target.slice(0, 320),
        }));
      const byokFingerprint = hashScopeSecret(
        [
          service.provider,
          service.baseUrl,
          service.model,
          service.systemPrompt ?? "",
          service.apiKey ?? "",
        ].join("\u001f")
      );
      const ctxPart =
        contextWindow.length > 0
          ? contextWindow.map((p) => `${p.source}=>${p.target}`).join("\u001f")
          : "";
      const byokCoalesceKey = `byok|${byokFingerprint}|${sourceLangName}|${targetLangName}|${ctxPart}|${text.replace(/\r\n/g, "\n").trim()}`;

      const translation = await serverTranslateCoalescer.run(byokCoalesceKey, () =>
        runAiTranslation(service, text, sourceLangName, targetLangName, {
          resilience: parseResilienceFromBody(body),
          circuitKey: `ai:${service.id}`,
          ...(contextWindow.length > 0 ? { contextWindow } : {}),
        })
      );
      res.json({ translation });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/translate/stream", async (req, res) => {
    let service: AiServiceConfig;
    let text = "";
    let sourceLangName = "Auto";
    let targetLangName = "English";
    let resilience: Partial<ResiliencePolicyConfig> | undefined;

    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      service = parseByokService(body.service);
      text = String(body.text ?? "");
      if (!text.trim() || text.length > 64_000) {
        res.status(400).json({ error: "Input text is empty or exceeds the 64,000 character limit." });
        return;
      }
      sourceLangName = String(body.sourceLangName ?? "Auto").slice(0, 80);
      targetLangName = String(body.targetLangName ?? "English").slice(0, 80);
      resilience = parseResilienceFromBody(body);
    } catch (err) {
      sendError(res, err, 400);
      return;
    }

    const abortController = new AbortController();
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const writeSse = (event: string, payload: Record<string, unknown>) => {
      if (clientClosed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const result = await runAiTranslationStream(
        service,
        text,
        sourceLangName,
        targetLangName,
        {
          onDelta: ({ delta, ttftMs, chunkCount }) => {
            writeSse("delta", { delta, ttftMs, chunkCount });
          },
        },
        {
          resilience,
          circuitKey: `ai:${service.id}`,
          signal: abortController.signal,
        }
      );

      if (!clientClosed && !res.writableEnded) {
        writeSse("done", {
          translation: result.text,
          ttftMs: result.ttftMs,
          elapsedMs: result.elapsedMs,
          chunkCount: result.chunkCount,
          streamed: result.streamed,
        });
        res.end();
      }
    } catch (err) {
      if (
        clientClosed ||
        res.writableEnded ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        if (!res.writableEnded) res.end();
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      const retryAfterMs = err instanceof ResilientHttpError ? err.retryAfterMs : null;
      const statusCode = err instanceof ResilientHttpError ? err.statusCode : null;
      const circuitOpen = err instanceof ResilientHttpError ? err.circuitOpen : false;
      writeSse("error", {
        error: message,
        statusCode,
        retryAfterMs,
        circuitOpen,
      });
      res.end();
    }
  });

  router.post("/api/byok/transform", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const text = String(body.text ?? "");
      if (!text.trim() || text.length > 32000) {
        res.status(400).json({ error: "Input text is invalid or exceeds the allowed limit." });
        return;
      }
      const mode =
        body.mode === "summarize" ? "summarize" : body.mode === "rewrite" ? "rewrite" : null;
      if (!mode) {
        res.status(400).json({ error: "Invalid transform mode (use summarize or rewrite)." });
        return;
      }
      const rawLength = body.summaryLength;
      const summaryLength =
        rawLength === "short" || rawLength === "medium" || rawLength === "long"
          ? rawLength
          : "medium";
      const rawStyle = body.rewriteStyle;
      const rewriteStyle =
        rawStyle === "formal" ||
        rawStyle === "casual" ||
        rawStyle === "concise" ||
        rawStyle === "detailed" ||
        rawStyle === "simplified" ||
        rawStyle === "grammar" ||
        rawStyle === "technical"
          ? rawStyle
          : "formal";
      const languageName = typeof body.languageName === "string" ? body.languageName : "";

      const output = await runAiTextTransform(
        service,
        {
          text,
          mode,
          summaryLength,
          rewriteStyle,
          languageName,
        },
        {
          resilience: parseResilienceFromBody(body),
          circuitKey: `ai:${service.id}`,
        }
      );
      res.json({ output });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/consensus", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const sourceText = String(body.sourceText ?? "");
      if (!sourceText.trim() || sourceText.length > 32_000) {
        res.status(400).json({ error: "Source text is invalid or exceeds the allowed limit." });
        return;
      }
      const rawCandidates = Array.isArray(body.candidates) ? body.candidates : [];
      const candidates: ConsensusCandidate[] = [];
      for (let i = 0; i < Math.min(rawCandidates.length, 8); i++) {
        const entry = rawCandidates[i];
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const text = typeof rec.text === "string" ? rec.text.slice(0, 16_000) : "";
        if (!text.trim()) continue;
        candidates.push({
          id: typeof rec.id === "string" ? rec.id.slice(0, 64) : `cand-${i}`,
          serviceId: typeof rec.serviceId === "number" ? rec.serviceId : i,
          serviceName:
            typeof rec.serviceName === "string"
              ? rec.serviceName.slice(0, 80)
              : `Provider ${i + 1}`,
          text,
          isPrimary: Boolean(rec.isPrimary),
          isAi: Boolean(rec.isAi),
        });
      }
      if (candidates.length < 2) {
        res.status(400).json({
          error: "At least 2 candidate translations are required for consensus synthesis.",
        });
        return;
      }
      const sourceLangName =
        typeof body.sourceLangName === "string" ? body.sourceLangName.slice(0, 64) : "Auto";
      const targetLangName =
        typeof body.targetLangName === "string" ? body.targetLangName.slice(0, 64) : "English";

      const output = await runAiConsensusSynthesis(
        service,
        {
          sourceText,
          sourceLangName,
          targetLangName,
          candidates,
        },
        {
          resilience: parseResilienceFromBody(body),
          circuitKey: `ai:${service.id}`,
        }
      );
      res.json({ output });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/web-search", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const query = String(body.query ?? "");
      if (!query.trim()) {
        res.status(400).json({ error: "Search query is empty." });
        return;
      }
      const langName = String(body.langName ?? "Portuguese");
      const output = await runAiWebSearch(service, query, langName, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json(output);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/stt", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const audioBase64 = String(body.audioBase64 ?? "");
      if (!audioBase64.trim()) {
        res.status(400).json({ error: "No audio provided." });
        return;
      }
      const mimeType = String(body.mimeType ?? "audio/wav");
      const langCode = String(body.langCode ?? "");
      const bytes = base64ToBytes(audioBase64);
      const text = await runAiStt(service, bytes, mimeType, langCode, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json({ text });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/tts", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const text = String(body.text ?? "");
      if (!text.trim()) {
        res.status(400).json({ error: "Speech synthesis text is empty." });
        return;
      }
      const langCode = String(body.langCode ?? "en");
      const slower = Boolean(body.slower);
      const out = await runAiTts(service, text, langCode, slower, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json({
        audioBase64: bytesToBase64(out.audioBytes),
        mimeType: out.mimeType,
      });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/models", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const models = await fetchAiModels(service, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json({ models });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  router.post("/api/byok/test", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const result = await testAiService(service, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json(result);
    } catch (err) {
      res.json({
        ok: false,
        statusCode: err instanceof ResilientHttpError ? err.statusCode : null,
        latencyMs: 0,
        attempts: err instanceof ResilientHttpError ? err.attempts : 1,
        retryAfterMs: err instanceof ResilientHttpError ? err.retryAfterMs : null,
        message: err instanceof Error ? err.message : "Failed to test service.",
      });
    }
  });

  router.post("/api/local-ai/discover", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawOllama = typeof body.ollamaUrl === "string" ? body.ollamaUrl.trim() : "";
      const rawLmStudio = typeof body.lmStudioUrl === "string" ? body.lmStudioUrl.trim() : "";
      const rawCustom = typeof body.customUrl === "string" ? body.customUrl.trim() : "";
      const timeoutMs =
        typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
          ? Math.max(400, Math.min(3500, Math.round(body.timeoutMs)))
          : 1200;

      if (rawOllama && !isLoopbackLocalUrl(rawOllama)) {
        res.status(400).json({ error: "Ollama auto-discovery only probes local loopback URLs." });
        return;
      }
      if (rawLmStudio && !isLoopbackLocalUrl(rawLmStudio)) {
        res.status(400).json({
          error: "LM Studio auto-discovery only probes local loopback URLs.",
        });
        return;
      }
      if (rawCustom && !isLoopbackLocalUrl(rawCustom)) {
        res.status(400).json({
          error: "Custom local discovery only probes local loopback URLs.",
        });
        return;
      }

      const report = await discoverLocalAiRuntimes({
        ollamaUrl: rawOllama || undefined,
        lmStudioUrl: rawLmStudio || undefined,
        customUrl: rawCustom || undefined,
        timeoutMs,
      });
      res.json(report);
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.get("/api/voices", async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
      const result = await discoverHostOsVoices(forceRefresh);
      res.json(result);
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  router.post("/api/voices/speak", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > 6_000) {
        res.status(400).json({
          error: "Invalid text or exceeds the maximum limit (6,000 characters).",
        });
        return;
      }
      const synth = await synthesizeNativeVoiceWav({
        text,
        voiceId: typeof body.voiceId === "string" ? body.voiceId.slice(0, 120) : null,
        voiceName: typeof body.voiceName === "string" ? body.voiceName.slice(0, 120) : null,
        langCode: typeof body.langCode === "string" ? body.langCode.slice(0, 32) : null,
        rate: typeof body.rate === "number" ? body.rate : undefined,
        pitch: typeof body.pitch === "number" ? body.pitch : undefined,
        volume: typeof body.volume === "number" ? body.volume : undefined,
      });
      if (!synth) {
        res.status(503).json({
          available: false,
          error: "Native OS speech synthesis is unavailable in this environment.",
        });
        return;
      }
      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("X-Hibi-Tts-Engine", synth.engine);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      res.status(200).send(synth.wav);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  return router;
}
