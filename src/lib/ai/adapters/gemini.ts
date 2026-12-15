import type { AiServiceConfig, AiTtsOutput, AiWebSearchSource } from "@/types/ai";
import { parseGoogleVisionBoxes, type OcrStructuredResult } from "@/lib/ocrWorkspace";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  appendQueryKeyIfNeeded,
  assertValidUrl,
  base64ToBytes,
  buildAuthHeaders,
  bytesToBase64,
  extractDomain,
  extractJsonPath,
  fetchJsonWithTimeout,
  pcm16ToWav,
} from "../core";
import type {
  AiProtocolAdapter,
  LlmCallInput,
  LlmCallOutput,
  OcrAdapterInput,
  RequestContext,
  StreamProviderHttpSpec,
  SttAdapterInput,
  TtsAdapterInput,
} from "../types";

export const GEMINI_FORMATS = [
  "gemini",
  "gemini-search",
  "gemini-audio",
  "gemini-tts",
  "google-vision",
  "google-cloud-tts",
] as const;

export function extractGeminiGrounding(json: Record<string, unknown>): AiWebSearchSource[] {
  const sources: AiWebSearchSource[] = [];
  const seen = new Set<string>();
  const candidates = Array.isArray(json.candidates) ? json.candidates : [];
  const first = candidates[0] as Record<string, unknown> | undefined;
  const gm = first?.groundingMetadata as Record<string, unknown> | undefined;
  const chunks = Array.isArray(gm?.groundingChunks) ? gm.groundingChunks : [];

  for (const c of chunks) {
    if (!c || typeof c !== "object") continue;
    const web = (c as Record<string, unknown>).web as Record<string, unknown> | undefined;
    const url = typeof web?.uri === "string" ? web.uri : "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    sources.push({
      title: typeof web?.title === "string" && web.title ? web.title : url,
      url,
      snippet: "",
      domain: extractDomain(url),
    });
  }
  return sources;
}

export function extractGeminiText(json: Record<string, unknown>): string {
  const respParts = extractJsonPath(json, "candidates.0.content.parts");
  if (!Array.isArray(respParts)) return "";
  return respParts
    .map((p) =>
      p && typeof p === "object" && "text" in p ? String((p as Record<string, unknown>).text) : ""
    )
    .join("")
    .trim();
}

export async function callGeminiLlm(
  service: AiServiceConfig,
  input: LlmCallInput,
  ctx?: RequestContext
): Promise<LlmCallOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 30000;
  const model = encodeURIComponent(service.model || "gemini-2.5-flash");
  const rawEndpoint = baseUrl.includes(":generateContent")
    ? baseUrl
    : `${baseUrl}/models/${model}:generateContent`;
  const url = appendQueryKeyIfNeeded(rawEndpoint, service, "key");

  const parts: unknown[] = [{ text: input.userText }];
  if (input.image) {
    parts.push({
      inline_data: {
        mime_type: input.image.mimeType,
        data: input.image.base64,
      },
    });
  }

  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      ...(typeof service.temperature === "number" ? { temperature: service.temperature } : {}),
      ...(service.maxTokens && service.maxTokens > 0 ? { maxOutputTokens: service.maxTokens } : {}),
    },
  };
  if (input.systemPrompt.trim()) {
    body.systemInstruction = { parts: [{ text: input.systemPrompt }] };
  }
  if (service.apiFormat === "gemini-search" || input.enableWebSearch) {
    body.tools = [{ google_search: {} }];
  }

  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    },
    timeoutMs,
    ctx
  );

  return {
    text: extractGeminiText(json),
    citations: extractGeminiGrounding(json),
  };
}

export function buildGeminiStreamRequest(
  service: AiServiceConfig,
  systemPrompt: string,
  userText: string
): StreamProviderHttpSpec {
  const baseUrl = assertValidUrl(service.baseUrl);
  const model = encodeURIComponent(service.model || "gemini-2.5-flash");
  const rawEndpoint = baseUrl.includes(":streamGenerateContent")
    ? baseUrl
    : baseUrl.includes(":generateContent")
      ? baseUrl.replace(":generateContent", ":streamGenerateContent")
      : `${baseUrl}/models/${model}:streamGenerateContent`;
  const withAlt = rawEndpoint.includes("alt=sse")
    ? rawEndpoint
    : `${rawEndpoint}${rawEndpoint.includes("?") ? "&" : "?"}alt=sse`;
  const url = appendQueryKeyIfNeeded(withAlt, service, "key");

  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: userText }] }],
    generationConfig: {
      ...(typeof service.temperature === "number" ? { temperature: service.temperature } : {}),
      ...(service.maxTokens && service.maxTokens > 0 ? { maxOutputTokens: service.maxTokens } : {}),
    },
  };
  if (systemPrompt.trim()) {
    body.systemInstruction = { parts: [{ text: systemPrompt }] };
  }

  return {
    url,
    headers: buildAuthHeaders(service, {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    }),
    body: JSON.stringify(body),
    wireFormat: "sse",
  };
}

export async function runGoogleVisionOcr(
  service: AiServiceConfig,
  input: OcrAdapterInput,
  ctx?: RequestContext
): Promise<string> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const endpoint = baseUrl.includes(":annotate") ? baseUrl : `${baseUrl}/images:annotate`;
  const url = appendQueryKeyIfNeeded(endpoint, service, "key");
  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        requests: [
          {
            image: { content: input.cleanB64 },
            features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
          },
        ],
      }),
    },
    timeoutMs,
    ctx
  );
  const full = extractJsonPath(json, "responses.0.fullTextAnnotation.text");
  const fallback = extractJsonPath(json, "responses.0.textAnnotations.0.description");
  return String(full ?? fallback ?? "").trim();
}

export async function runGoogleVisionOcrStructured(
  service: AiServiceConfig,
  input: OcrAdapterInput,
  ctx?: RequestContext
): Promise<OcrStructuredResult> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const endpoint = baseUrl.includes(":annotate") ? baseUrl : `${baseUrl}/images:annotate`;
  const url = appendQueryKeyIfNeeded(endpoint, service, "key");
  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        requests: [
          {
            image: { content: input.cleanB64 },
            features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
          },
        ],
      }),
    },
    timeoutMs,
    ctx
  );
  const parsed = parseGoogleVisionBoxes(json, input.imageWidth, input.imageHeight);
  return {
    ...parsed,
    providerId: `byok:${service.id}`,
    providerLabel: service.name || "Google Cloud Vision",
    languageCode: input.langHint || "auto",
    imageWidth: input.imageWidth,
    imageHeight: input.imageHeight,
    elapsedMs: Math.max(1, Date.now() - input.startedAt),
    engineKind: "google-vision",
  };
}

export async function runGeminiAudioStt(
  service: AiServiceConfig,
  input: SttAdapterInput,
  ctx?: RequestContext
): Promise<string> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const model = encodeURIComponent(service.model || "gemini-2.5-flash");
  const rawEndpoint = baseUrl.includes(":generateContent")
    ? baseUrl
    : `${baseUrl}/models/${model}:generateContent`;
  const url = appendQueryKeyIfNeeded(rawEndpoint, service, "key");
  const audioB64 = bytesToBase64(input.audioBytes);
  const prompt =
    service.systemPrompt?.trim() ||
    `Transcribe the spoken audio accurately${input.langCode ? ` (language: ${input.langCode})` : ""}. Return ONLY the transcribed text without commentary.`;

  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              { inline_data: { mime_type: input.mimeType || "audio/wav", data: audioB64 } },
            ],
          },
        ],
      }),
    },
    timeoutMs,
    ctx
  );
  return extractGeminiText(json);
}

export async function runGeminiOrGoogleTts(
  service: AiServiceConfig,
  input: TtsAdapterInput,
  ctx?: RequestContext
): Promise<AiTtsOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;

  if (service.apiFormat === "google-cloud-tts") {
    const endpoint = baseUrl.endsWith("/text:synthesize") ? baseUrl : `${baseUrl}/text:synthesize`;
    const url = appendQueryKeyIfNeeded(endpoint, service, "key");
    const voiceName = service.voice?.trim() || "";
    const lang =
      input.langCode || (voiceName ? voiceName.split("-").slice(0, 2).join("-") : "en-US");
    const json = await fetchJsonWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          input: { text: input.cleanText },
          voice: {
            languageCode: lang,
            ...(voiceName ? { name: voiceName } : {}),
          },
          audioConfig: {
            audioEncoding: "MP3",
            speakingRate: input.effectiveSpeed,
          },
        }),
      },
      timeoutMs,
      ctx
    );
    const b64 = String(json.audioContent ?? "");
    if (!b64) {
      throw new Error(
        translateNow(
          "ui_errors.ai_google_tts_no_audio",
          undefined,
          "Google Cloud TTS não retornou audioContent."
        )
      );
    }
    return { audioBytes: base64ToBytes(b64), mimeType: "audio/mpeg" };
  }

  // gemini-tts
  const model = encodeURIComponent(service.model || "gemini-2.5-flash-preview-tts");
  const rawEndpoint = baseUrl.includes(":generateContent")
    ? baseUrl
    : `${baseUrl}/models/${model}:generateContent`;
  const url = appendQueryKeyIfNeeded(rawEndpoint, service, "key");
  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: input.cleanText }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: service.voice?.trim() || "Kore" },
            },
          },
        },
      }),
    },
    timeoutMs,
    ctx
  );
  const inline = (extractJsonPath(json, "candidates.0.content.parts.0.inlineData") ??
    extractJsonPath(json, "candidates.0.content.parts.0.inline_data")) as
    | Record<string, unknown>
    | undefined;
  const b64 = typeof inline?.data === "string" ? inline.data : "";
  if (!b64) {
    throw new Error(
      translateNow(
        "ui_errors.ai_gemini_tts_no_audio",
        undefined,
        "Gemini TTS não retornou dados de áudio."
      )
    );
  }
  const rawMime = String(inline?.mimeType ?? inline?.mime_type ?? "audio/L16;rate=24000");
  const decoded = base64ToBytes(b64);
  if (rawMime.toLowerCase().includes("l16") || rawMime.toLowerCase().includes("pcm")) {
    const rateMatch = rawMime.match(/rate=(\d+)/i);
    const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
    return { audioBytes: pcm16ToWav(decoded, sampleRate, 1), mimeType: "audio/wav" };
  }
  return { audioBytes: decoded, mimeType: rawMime };
}

export async function fetchGeminiModels(
  service: AiServiceConfig,
  ctx?: RequestContext
): Promise<string[]> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = Math.min(service.timeoutMs ?? 15000, 15000);
  const url = appendQueryKeyIfNeeded(`${baseUrl}/models`, service, "key");
  const json = await fetchJsonWithTimeout(
    url,
    { method: "GET", headers: buildAuthHeaders(service) },
    timeoutMs,
    ctx
  );
  const models = Array.isArray(json.models) ? json.models : [];
  return models
    .map((m) =>
      m && typeof m === "object"
        ? String((m as Record<string, unknown>).name ?? "").replace(/^models\//, "")
        : ""
    )
    .filter(Boolean);
}

export const geminiAdapter: AiProtocolAdapter = {
  id: "gemini",
  formats: GEMINI_FORMATS,
  callLlm: callGeminiLlm,
  buildStreamRequest: buildGeminiStreamRequest,
  extractNonStreamFallback: (_apiFormat, json) => extractGeminiText(json),
  runOcr: runGoogleVisionOcr,
  runOcrStructured: runGoogleVisionOcrStructured,
  runStt: runGeminiAudioStt,
  runTts: runGeminiOrGoogleTts,
  fetchModels: fetchGeminiModels,
};
