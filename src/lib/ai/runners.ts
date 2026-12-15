import type {
  AiServiceConfig,
  AiTtsOutput,
  AiWebSearchOutput,
} from "@/types/ai";
import {
  buildTransformPrompts,
  sanitizeTransformOutput,
  type TransformRequest,
} from "@/lib/textTransform";
import {
  buildConsensusSynthesisPrompt,
  sanitizeConsensusOutput,
  type ConsensusCandidate,
} from "@/lib/comparisonIntelligence";
import {
  parseMultimodalLlmOcrJson,
  type OcrStructuredResult,
} from "@/lib/ocrWorkspace";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  buildDefaultTranslationSystemPrompt,
  buildWebSearchHtml,
  bytesToBase64,
} from "./core";
import { executeStreamingRequest } from "./streaming";
import {
  buildOpenAiStreamRequest,
  callOpenAiLlm,
  extractOpenAiNonStreamFallback,
  fetchOpenAiModels,
  runOpenAiTts,
  runOpenAiWhisperStt,
} from "./adapters/openai";
import {
  buildGeminiStreamRequest,
  callGeminiLlm,
  extractGeminiText,
  fetchGeminiModels,
  runGeminiAudioStt,
  runGeminiOrGoogleTts,
  runGoogleVisionOcr,
  runGoogleVisionOcrStructured,
} from "./adapters/gemini";
import {
  buildAnthropicStreamRequest,
  callAnthropicLlm,
  extractAnthropicText,
  fetchAnthropicModels,
} from "./adapters/anthropic";
import {
  buildAzureOpenAiStreamRequest,
  callAzureOpenAiLlm,
  runAzureSpeechStt,
  runAzureSpeechTts,
  runAzureVisionOcr,
  runAzureVisionOcrStructured,
} from "./adapters/azure";
import { callDeepLTranslate, isDeepLApiService } from "./adapters/deepl";
import {
  buildCohereStreamRequest,
  buildOllamaStreamRequest,
  callCohereLlm,
  callOllamaLlm,
  extractCohereNonStreamFallback,
  extractOllamaNonStreamFallback,
  fetchOllamaModels,
} from "./adapters/ollamaCohere";
import { runDedicatedWebSearch } from "./adapters/webSearch";
import {
  runSpecializedOcr,
  runSpecializedOcrStructured,
  runSpecializedStt,
  runSpecializedTts,
} from "./adapters/ocrMedia";
import { runCustomHttpText, runCustomHttpTts } from "./adapters/customHttp";
import type {
  AiStreamCallbacks,
  AiStreamResult,
  LlmCallInput,
  LlmCallOutput,
  RequestContext,
  StreamProviderHttpSpec,
} from "./types";

/* -------------------------------------------------------------------------- */
/*  Protocol Dispatch (LLM & Streaming)                                       */
/* -------------------------------------------------------------------------- */

export async function callLlmProvider(
  service: AiServiceConfig,
  input: LlmCallInput,
  ctx?: RequestContext
): Promise<LlmCallOutput> {
  const fmt = service.apiFormat;
  if (
    fmt === "openai-chat" ||
    fmt === "perplexity" ||
    fmt === "openai-responses" ||
    fmt === "openai-web-search"
  ) {
    return callOpenAiLlm(service, input, ctx);
  }
  if (fmt === "anthropic") {
    return callAnthropicLlm(service, input, ctx);
  }
  if (fmt === "gemini" || fmt === "gemini-search") {
    return callGeminiLlm(service, input, ctx);
  }
  if (fmt === "azure-openai") {
    return callAzureOpenAiLlm(service, input, ctx);
  }
  if (fmt === "ollama") {
    return callOllamaLlm(service, input, ctx);
  }
  if (fmt === "cohere") {
    return callCohereLlm(service, input, ctx);
  }

  throw new Error(
    translateNow(
      "ui_errors.ai_unsupported_api_format",
      { fmt },
      "Formato de API não suportado para esta operação: {fmt}"
    )
  );
}

export function buildStreamProviderRequest(
  service: AiServiceConfig,
  systemPrompt: string,
  userText: string
): StreamProviderHttpSpec | null {
  const fmt = service.apiFormat;
  if (
    fmt === "openai-chat" ||
    fmt === "perplexity" ||
    fmt === "openai-responses" ||
    fmt === "openai-web-search"
  ) {
    return buildOpenAiStreamRequest(service, systemPrompt, userText);
  }
  if (fmt === "azure-openai") {
    return buildAzureOpenAiStreamRequest(service, systemPrompt, userText);
  }
  if (fmt === "anthropic") {
    return buildAnthropicStreamRequest(service, systemPrompt, userText);
  }
  if (fmt === "gemini" || fmt === "gemini-search") {
    return buildGeminiStreamRequest(service, systemPrompt, userText);
  }
  if (fmt === "ollama") {
    return buildOllamaStreamRequest(service, systemPrompt, userText);
  }
  if (fmt === "cohere") {
    return buildCohereStreamRequest(service, systemPrompt, userText);
  }
  return null;
}

export function extractNonStreamJsonFallback(
  apiFormat: string,
  json: Record<string, unknown>
): string {
  if (
    apiFormat === "openai-chat" ||
    apiFormat === "perplexity" ||
    apiFormat === "azure-openai" ||
    apiFormat === "openai-responses" ||
    apiFormat === "openai-web-search"
  ) {
    return extractOpenAiNonStreamFallback(apiFormat, json);
  }
  if (apiFormat === "anthropic") {
    return extractAnthropicText(json);
  }
  if (apiFormat === "gemini" || apiFormat === "gemini-search") {
    return extractGeminiText(json);
  }
  if (apiFormat === "ollama") {
    return extractOllamaNonStreamFallback(apiFormat, json);
  }
  if (apiFormat === "cohere") {
    return extractCohereNonStreamFallback(apiFormat, json);
  }
  return "";
}

/* -------------------------------------------------------------------------- */
/*  1. AI TRANSLATION, STREAMING, TRANSFORM & CONSENSUS                       */
/* -------------------------------------------------------------------------- */

export async function runAiTranslation(
  service: AiServiceConfig,
  text: string,
  sourceLangName: string,
  targetLangName: string,
  ctx?: RequestContext
): Promise<string> {
  if (!text.trim()) return "";

  if (isDeepLApiService(service)) {
    const res = await callDeepLTranslate(service, text, sourceLangName, targetLangName, ctx);
    return res.text;
  }

  const defaultSystem = buildDefaultTranslationSystemPrompt(
    service,
    sourceLangName,
    targetLangName,
    ctx?.contextWindow
  );

  if (service.apiFormat === "custom-http") {
    return runCustomHttpText(
      service,
      {
        text,
        source_lang: sourceLangName,
        target_lang: targetLangName,
        prompt: defaultSystem,
        model: service.model,
      },
      ctx
    );
  }

  const res = await callLlmProvider(
    service,
    {
      systemPrompt: defaultSystem,
      userText: text,
    },
    ctx
  );
  if (!res.text) {
    throw new Error(
      translateNow(
        "ui_errors.ai_empty_translation",
        undefined,
        "O provedor retornou uma tradução vazia."
      )
    );
  }
  return res.text;
}

/**
 * Streams AI translation token-by-token via SSE or NDJSON with full resilience
 * (handshake retries, circuit breaker, per-host timeouts, AbortSignal propagation,
 * mid-stream inactivity timeout, and transparent JSON fallback).
 */
export async function runAiTranslationStream(
  service: AiServiceConfig,
  text: string,
  sourceLangName: string,
  targetLangName: string,
  callbacks: AiStreamCallbacks,
  ctx?: RequestContext
): Promise<AiStreamResult> {
  const startedAt = Date.now();
  if (!text.trim()) {
    return { text: "", ttftMs: null, elapsedMs: 0, chunkCount: 0, streamed: false };
  }

  const defaultSystem = buildDefaultTranslationSystemPrompt(
    service,
    sourceLangName,
    targetLangName,
    ctx?.contextWindow
  );

  const spec = buildStreamProviderRequest(service, defaultSystem, text);
  if (!spec) {
    const full = await runAiTranslation(service, text, sourceLangName, targetLangName, ctx);
    const elapsedMs = Math.max(1, Date.now() - startedAt);
    if (full) {
      callbacks.onDelta({ delta: full, accumulated: full, ttftMs: elapsedMs, chunkCount: 1 });
    }
    return {
      text: full,
      ttftMs: full ? elapsedMs : null,
      elapsedMs,
      chunkCount: full ? 1 : 0,
      streamed: false,
    };
  }

  return executeStreamingRequest({
    service,
    spec,
    callbacks,
    extractNonStreamFallback: extractNonStreamJsonFallback,
    startedAt,
    ctx,
  });
}

export async function runAiTextTransform(
  service: AiServiceConfig,
  req: TransformRequest,
  ctx?: RequestContext
): Promise<string> {
  if (!req.text.trim()) return "";
  const { systemPrompt, userText } = buildTransformPrompts(req);

  if (service.apiFormat === "custom-http") {
    const raw = await runCustomHttpText(
      service,
      {
        text: userText,
        prompt: systemPrompt,
        mode: req.mode,
        style: req.rewriteStyle ?? "",
        length: req.summaryLength ?? "",
        target_lang: req.languageName ?? "",
        model: service.model,
      },
      ctx
    );
    const cleaned = sanitizeTransformOutput(raw);
    if (!cleaned) {
      throw new Error(
        translateNow(
          "ui_errors.ai_empty_response",
          undefined,
          "O provedor retornou uma resposta vazia."
        )
      );
    }
    return cleaned;
  }

  const res = await callLlmProvider(
    service,
    {
      systemPrompt,
      userText,
    },
    ctx
  );
  const cleaned = sanitizeTransformOutput(res.text);
  if (!cleaned) {
    throw new Error(
      translateNow(
        "ui_errors.ai_empty_response",
        undefined,
        "O provedor retornou uma resposta vazia."
      )
    );
  }
  return cleaned;
}

export interface ConsensusSynthesisRequest {
  sourceText: string;
  sourceLangName: string;
  targetLangName: string;
  candidates: ConsensusCandidate[];
}

/**
 * Synthesizes a single natural, accurate Best-of-N translation from N provider
 * candidate translations using a configured LLM (OpenAI, Claude, Gemini, Ollama, LM Studio, etc.).
 */
export async function runAiConsensusSynthesis(
  service: AiServiceConfig,
  req: ConsensusSynthesisRequest,
  ctx?: RequestContext
): Promise<string> {
  const validCandidates = req.candidates.filter((c) => c.text.trim().length > 0);
  if (!req.sourceText.trim() || validCandidates.length < 2) return "";

  const { systemPrompt, userPrompt } = buildConsensusSynthesisPrompt({
    sourceText: req.sourceText,
    sourceLangName: req.sourceLangName,
    targetLangName: req.targetLangName,
    candidates: validCandidates,
  });

  if (service.apiFormat === "custom-http") {
    const raw = await runCustomHttpText(
      service,
      {
        text: userPrompt,
        prompt: systemPrompt,
        mode: "consensus",
        source_lang: req.sourceLangName,
        target_lang: req.targetLangName,
        model: service.model,
      },
      ctx
    );
    const cleaned = sanitizeConsensusOutput(raw);
    if (!cleaned) {
      throw new Error(
        translateNow(
          "ui_errors.ai_empty_response",
          undefined,
          "The provider returned an empty response."
        )
      );
    }
    return cleaned;
  }

  const res = await callLlmProvider(
    service,
    {
      systemPrompt,
      userText: userPrompt,
    },
    ctx
  );
  const cleaned = sanitizeConsensusOutput(res.text);
  if (!cleaned) {
    throw new Error(
      translateNow(
        "ui_errors.ai_empty_response",
        undefined,
        "The provider returned an empty response."
      )
    );
  }
  return cleaned;
}

/* -------------------------------------------------------------------------- */
/*  2. AI WEB SEARCH & DICTIONARY                                             */
/* -------------------------------------------------------------------------- */

export async function runAiWebSearch(
  service: AiServiceConfig,
  query: string,
  langName: string,
  ctx?: RequestContext
): Promise<AiWebSearchOutput> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return { answer: "", sources: [], html: "", serviceLink: "" };
  }

  const maxResults = Math.max(1, Math.min(20, service.maxResults ?? 5));
  const fmt = service.apiFormat;

  if (
    fmt === "tavily" ||
    fmt === "brave-search" ||
    fmt === "serper" ||
    fmt === "exa" ||
    fmt === "jina-search" ||
    fmt === "searxng"
  ) {
    return runDedicatedWebSearch(service, { cleanQuery, langName, maxResults }, ctx);
  }

  if (fmt === "custom-http") {
    const answer = await runCustomHttpText(
      service,
      {
        query: cleanQuery,
        text: cleanQuery,
        language: langName,
        model: service.model,
        prompt:
          service.systemPrompt?.trim() ||
          `Explain or research "${cleanQuery}" concisely in ${langName}.`,
      },
      ctx
    );
    return {
      answer,
      sources: [],
      html: buildWebSearchHtml(answer, [], service.name),
      serviceLink: "",
    };
  }

  const isSearchModel =
    fmt === "perplexity" || fmt === "gemini-search" || fmt === "openai-web-search";
  const systemPrompt =
    service.systemPrompt?.trim() ||
    (isSearchModel
      ? `You are a concise, accurate research and dictionary assistant. Answer in ${langName} with clear definitions, key facts, and practical context.`
      : `You are a concise, authoritative bilingual dictionary and linguistic reference. Explain the word, phrase, or concept clearly in ${langName}: include definition, part of speech, pronunciation/nuance, 2 natural usage examples, and key synonyms. Keep formatting clean.`);

  const llmRes = await callLlmProvider(
    service,
    {
      systemPrompt,
      userText: cleanQuery,
      enableWebSearch: isSearchModel,
    },
    ctx
  );

  return {
    answer: llmRes.text,
    sources: llmRes.citations,
    html: buildWebSearchHtml(llmRes.text, llmRes.citations, service.name),
    serviceLink: llmRes.citations[0]?.url || "",
  };
}

/* -------------------------------------------------------------------------- */
/*  3. AI IMAGE RECOGNITION / OCR                                             */
/* -------------------------------------------------------------------------- */

export async function runAiOcr(
  service: AiServiceConfig,
  imageBase64: string,
  mimeType: string,
  langHint: string,
  ctx?: RequestContext
): Promise<string> {
  const cleanB64 = imageBase64.replace(/^data:[^;]+;base64,/, "").trim();
  if (!cleanB64) {
    throw new Error(
      translateNow(
        "ui_errors.ai_ocr_empty_image",
        undefined,
        "Imagem vazia para reconhecimento OCR."
      )
    );
  }

  const prompt =
    service.systemPrompt?.trim() ||
    `Extract all visible text from this image faithfully${langHint ? ` (primary language hint: ${langHint})` : ""}. Preserve natural line breaks. Return ONLY the extracted text without commentary or markdown code fences.`;
  const input = {
    cleanB64,
    mimeType,
    langHint,
    prompt,
    imageWidth: 1000,
    imageHeight: 1000,
    startedAt: Date.now(),
  };

  const fmt = service.apiFormat;
  if (fmt === "google-vision") return runGoogleVisionOcr(service, input, ctx);
  if (fmt === "azure-vision") return runAzureVisionOcr(service, input, ctx);
  if (fmt === "mistral-ocr" || fmt === "ocr-space") {
    return runSpecializedOcr(service, input, ctx);
  }
  if (fmt === "custom-http") {
    return runCustomHttpText(
      service,
      {
        image_base64: cleanB64,
        image_data_url: `data:${mimeType};base64,${cleanB64}`,
        mime_type: mimeType,
        language: langHint,
        prompt,
        model: service.model,
      },
      ctx
    );
  }

  const res = await callLlmProvider(
    service,
    {
      systemPrompt: "",
      userText: prompt,
      image: { base64: cleanB64, mimeType },
    },
    ctx
  );
  return res.text;
}

export async function runAiOcrStructured(
  service: AiServiceConfig,
  imageBase64: string,
  mimeType: string,
  langHint: string,
  imageWidth = 1000,
  imageHeight = 1000,
  ctx?: RequestContext
): Promise<OcrStructuredResult> {
  const startedAt = Date.now();
  const cleanB64 = imageBase64.replace(/^data:[^;]+;base64,/, "").trim();
  if (!cleanB64) {
    throw new Error(
      translateNow(
        "ui_errors.ai_ocr_empty_image",
        undefined,
        "Imagem vazia para reconhecimento OCR."
      )
    );
  }

  const safeW = Math.max(1, Math.round(imageWidth) || 1000);
  const safeH = Math.max(1, Math.round(imageHeight) || 1000);
  const input = {
    cleanB64,
    mimeType,
    langHint,
    prompt: "",
    imageWidth: safeW,
    imageHeight: safeH,
    startedAt,
  };

  const fmt = service.apiFormat;
  if (fmt === "google-vision") return runGoogleVisionOcrStructured(service, input, ctx);
  if (fmt === "azure-vision") return runAzureVisionOcrStructured(service, input, ctx);
  if (fmt === "ocr-space" || fmt === "mistral-ocr") {
    return runSpecializedOcrStructured(service, input, ctx);
  }
  if (fmt === "custom-http") {
    const plain = await runAiOcr(service, cleanB64, mimeType, langHint, ctx);
    const parsed = parseMultimodalLlmOcrJson(plain);
    return {
      ...parsed,
      providerId: `byok:${service.id}`,
      providerLabel: service.name || "Custom OCR",
      languageCode: langHint || "auto",
      imageWidth: safeW,
      imageHeight: safeH,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      engineKind: "ai-vision",
    };
  }

  const structuredPrompt =
    `Extract every visible line of text from this image in natural reading order${langHint ? ` (primary language hint: ${langHint})` : ""}. ` +
    `Return ONLY valid JSON with no markdown fences in the exact schema: ` +
    `{"lines":[{"text":"exact line text","bbox":[x,y,w,h],"confidence":0.98}]} ` +
    `where x,y,w,h are integers in 0..1000 normalized to image width and height (x=left, y=top, w=width, h=height).`;

  const res = await callLlmProvider(
    service,
    {
      systemPrompt: service.systemPrompt?.trim() || "",
      userText: structuredPrompt,
      image: { base64: cleanB64, mimeType },
    },
    ctx
  );
  const parsed = parseMultimodalLlmOcrJson(res.text);
  return {
    ...parsed,
    providerId: `byok:${service.id}`,
    providerLabel: service.name || service.model || service.apiFormat,
    languageCode: langHint || "auto",
    imageWidth: safeW,
    imageHeight: safeH,
    elapsedMs: Math.max(1, Date.now() - startedAt),
    engineKind: "ai-vision",
  };
}

/* -------------------------------------------------------------------------- */
/*  4. AI SPEECH-TO-TEXT (STT)                                                */
/* -------------------------------------------------------------------------- */

export async function runAiStt(
  service: AiServiceConfig,
  audioBytes: Uint8Array,
  mimeType: string,
  langCode: string,
  ctx?: RequestContext
): Promise<string> {
  if (!audioBytes.byteLength) {
    throw new Error(
      translateNow("ui_errors.ai_stt_empty_audio", undefined, "Áudio vazio para transcrição.")
    );
  }

  const shortLang = (langCode || "").split(/[-_]/)[0].toLowerCase();
  const input = { audioBytes, mimeType, langCode, shortLang };
  const fmt = service.apiFormat;

  if (fmt === "openai-whisper") return runOpenAiWhisperStt(service, input, ctx);
  if (fmt === "gemini-audio") return runGeminiAudioStt(service, input, ctx);
  if (fmt === "azure-speech-stt") return runAzureSpeechStt(service, input, ctx);
  if (fmt === "deepgram" || fmt === "assemblyai" || fmt === "elevenlabs-stt") {
    return runSpecializedStt(service, input, ctx);
  }
  if (fmt === "custom-http") {
    return runCustomHttpText(
      service,
      {
        audio_base64: bytesToBase64(audioBytes),
        mime_type: mimeType,
        language: langCode,
        model: service.model,
        prompt: service.systemPrompt ?? "",
      },
      ctx
    );
  }

  throw new Error(
    translateNow("ui_errors.ai_unsupported_stt_format", { fmt }, "Formato STT não suportado: {fmt}")
  );
}

/* -------------------------------------------------------------------------- */
/*  5. AI TEXT-TO-SPEECH (TTS)                                                */
/* -------------------------------------------------------------------------- */

export async function runAiTts(
  service: AiServiceConfig,
  text: string,
  langCode: string,
  slower: boolean,
  ctx?: RequestContext
): Promise<AiTtsOutput> {
  const cleanText = text.trim();
  if (!cleanText) {
    throw new Error(
      translateNow("ui_errors.ai_tts_empty_text", undefined, "Texto vazio para síntese de voz.")
    );
  }

  const baseSpeed = service.speechSpeed ?? 1.0;
  const effectiveSpeed = slower
    ? Math.max(0.5, Number((baseSpeed * 0.78).toFixed(2)))
    : baseSpeed;
  const input = { cleanText, langCode, effectiveSpeed };
  const fmt = service.apiFormat;

  if (fmt === "openai-tts") return runOpenAiTts(service, input, ctx);
  if (fmt === "gemini-tts" || fmt === "google-cloud-tts") {
    return runGeminiOrGoogleTts(service, input, ctx);
  }
  if (fmt === "azure-speech-tts") return runAzureSpeechTts(service, input, ctx);
  if (fmt === "elevenlabs-tts" || fmt === "cartesia-tts") {
    return runSpecializedTts(service, input, ctx);
  }
  if (fmt === "custom-http") return runCustomHttpTts(service, input, ctx);

  throw new Error(
    translateNow("ui_errors.ai_unsupported_tts_format", { fmt }, "Formato TTS não suportado: {fmt}")
  );
}

/* -------------------------------------------------------------------------- */
/*  6. MODEL DISCOVERY                                                        */
/* -------------------------------------------------------------------------- */

export async function fetchAiModels(
  service: AiServiceConfig,
  ctx?: RequestContext
): Promise<string[]> {
  if (isDeepLApiService(service)) {
    return ["deepl-v2", "deepl-next-gen"];
  }

  const fmt = service.apiFormat;
  if (fmt === "ollama") return fetchOllamaModels(service, ctx);
  if (
    fmt === "gemini" ||
    fmt === "gemini-search" ||
    fmt === "gemini-audio" ||
    fmt === "gemini-tts"
  ) {
    return fetchGeminiModels(service, ctx);
  }
  if (fmt === "anthropic") return fetchAnthropicModels(service, ctx);

  // OpenAI-compatible `/models`
  return fetchOpenAiModels(service, ctx);
}
