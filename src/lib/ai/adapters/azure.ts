import type { AiServiceConfig, AiTtsOutput } from "@/types/ai";
import { parseAzureVisionBoxes, type OcrStructuredResult } from "@/lib/ocrWorkspace";
import {
  assertValidUrl,
  base64ToBytes,
  buildAuthHeaders,
  extractJsonPath,
  fetchJsonWithTimeout,
  fetchWithTimeout,
  formatHttpError,
  htmlEscape,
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
import { extractOpenAiChatContent } from "./openai";

export const AZURE_FORMATS = [
  "azure-openai",
  "azure-vision",
  "azure-speech-stt",
  "azure-speech-tts",
] as const;

function buildAzureOpenAiUrl(service: AiServiceConfig): string {
  const baseUrl = assertValidUrl(service.baseUrl);
  const deployment = encodeURIComponent(service.model);
  const apiVersion = encodeURIComponent(service.apiVersion?.trim() || "2024-10-21");
  return baseUrl.includes("/chat/completions")
    ? baseUrl
    : `${baseUrl}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`;
}

export async function callAzureOpenAiLlm(
  service: AiServiceConfig,
  input: LlmCallInput,
  ctx?: RequestContext
): Promise<LlmCallOutput> {
  const url = buildAzureOpenAiUrl(service);
  const timeoutMs = service.timeoutMs ?? 30000;

  const userContent = input.image
    ? [
        { type: "text", text: input.userText },
        {
          type: "image_url",
          image_url: { url: `data:${input.image.mimeType};base64,${input.image.base64}` },
        },
      ]
    : input.userText;

  const messages: unknown[] = [];
  if (input.systemPrompt.trim()) messages.push({ role: "system", content: input.systemPrompt });
  messages.push({ role: "user", content: userContent });

  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        messages,
        ...(typeof service.temperature === "number" ? { temperature: service.temperature } : {}),
        ...(service.maxTokens && service.maxTokens > 0 ? { max_tokens: service.maxTokens } : {}),
      }),
    },
    timeoutMs,
    ctx
  );
  const text = String(extractJsonPath(json, "choices.0.message.content") ?? "").trim();
  return { text, citations: [] };
}

export function buildAzureOpenAiStreamRequest(
  service: AiServiceConfig,
  systemPrompt: string,
  userText: string
): StreamProviderHttpSpec {
  const url = buildAzureOpenAiUrl(service);
  const messages: unknown[] = [];
  if (systemPrompt.trim()) messages.push({ role: "system", content: systemPrompt });
  messages.push({ role: "user", content: userText });

  return {
    url,
    headers: buildAuthHeaders(service, {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    }),
    body: JSON.stringify({
      messages,
      stream: true,
      ...(typeof service.temperature === "number" ? { temperature: service.temperature } : {}),
      ...(service.maxTokens && service.maxTokens > 0 ? { max_tokens: service.maxTokens } : {}),
    }),
    wireFormat: "sse",
  };
}

export async function runAzureVisionOcr(
  service: AiServiceConfig,
  input: OcrAdapterInput,
  ctx?: RequestContext
): Promise<string> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const url = baseUrl.includes("imageanalysis:analyze")
    ? baseUrl
    : `${baseUrl}/computervision/imageanalysis:analyze?api-version=${encodeURIComponent(service.apiVersion?.trim() || "2024-02-01")}&features=read`;
  const bytes = base64ToBytes(input.cleanB64);
  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/octet-stream" }),
      body: bytes.slice().buffer,
    },
    timeoutMs,
    ctx
  );
  const blocks = extractJsonPath(json, "readResult.blocks");
  const lines: string[] = [];
  if (Array.isArray(blocks)) {
    for (const b of blocks) {
      if (!b || typeof b !== "object") continue;
      const bLines = (b as Record<string, unknown>).lines;
      if (Array.isArray(bLines)) {
        for (const ln of bLines) {
          if (ln && typeof ln === "object" && typeof (ln as Record<string, unknown>).text === "string") {
            lines.push(String((ln as Record<string, unknown>).text));
          }
        }
      }
    }
  }
  return lines.join("\n").trim();
}

export async function runAzureVisionOcrStructured(
  service: AiServiceConfig,
  input: OcrAdapterInput,
  ctx?: RequestContext
): Promise<OcrStructuredResult> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const url = baseUrl.includes("imageanalysis:analyze")
    ? baseUrl
    : `${baseUrl}/computervision/imageanalysis:analyze?api-version=${encodeURIComponent(service.apiVersion?.trim() || "2024-02-01")}&features=read`;
  const bytes = base64ToBytes(input.cleanB64);
  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/octet-stream" }),
      body: bytes.slice().buffer,
    },
    timeoutMs,
    ctx
  );
  const parsed = parseAzureVisionBoxes(json, input.imageWidth, input.imageHeight);
  return {
    ...parsed,
    providerId: `byok:${service.id}`,
    providerLabel: service.name || "Azure AI Vision",
    languageCode: input.langHint || "auto",
    imageWidth: input.imageWidth,
    imageHeight: input.imageHeight,
    elapsedMs: Math.max(1, Date.now() - input.startedAt),
    engineKind: "azure-vision",
  };
}

export async function runAzureSpeechStt(
  service: AiServiceConfig,
  input: SttAdapterInput,
  ctx?: RequestContext
): Promise<string> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const language = input.langCode || "en-US";
  const url = baseUrl.includes("/speech/recognition/")
    ? baseUrl
    : `${baseUrl}/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(language)}`;
  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": input.mimeType || "audio/wav" }),
      body: input.audioBytes.slice().buffer,
    },
    timeoutMs,
    ctx
  );
  return String(json.DisplayText ?? extractJsonPath(json, "NBest.0.Display") ?? "").trim();
}

export async function runAzureSpeechTts(
  service: AiServiceConfig,
  input: TtsAdapterInput,
  ctx?: RequestContext
): Promise<AiTtsOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const url = baseUrl.includes("/cognitiveservices/v1")
    ? baseUrl
    : `${baseUrl}/cognitiveservices/v1`;
  const voice = service.voice?.trim() || "en-US-JennyNeural";
  const xmlLang = input.langCode || voice.split("-").slice(0, 2).join("-") || "en-US";
  const ratePct = Math.round((input.effectiveSpeed - 1) * 100);
  const rateStr = `${ratePct >= 0 ? "+" : ""}${ratePct}%`;
  const ssml = `<speak version='1.0' xml:lang='${htmlEscape(xmlLang)}'><voice name='${htmlEscape(voice)}'><prosody rate='${rateStr}'>${htmlEscape(input.cleanText)}</prosody></voice></speak>`;

  const resp = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, {
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3",
        "User-Agent": "Hibi",
      }),
      body: ssml,
    },
    timeoutMs,
    ctx
  );
  if (!resp.ok) throw new Error(formatHttpError(resp.status, await resp.text()));
  return {
    audioBytes: new Uint8Array(await resp.arrayBuffer()),
    mimeType: "audio/mpeg",
  };
}

export const azureAdapter: AiProtocolAdapter = {
  id: "azure",
  formats: AZURE_FORMATS,
  callLlm: callAzureOpenAiLlm,
  buildStreamRequest: buildAzureOpenAiStreamRequest,
  extractNonStreamFallback: (_apiFormat, json) => extractOpenAiChatContent(json),
  runOcr: runAzureVisionOcr,
  runOcrStructured: runAzureVisionOcrStructured,
  runStt: runAzureSpeechStt,
  runTts: runAzureSpeechTts,
};
