import type { AiServiceConfig, AiTtsOutput, AiWebSearchSource } from "@/types/ai";
import {
  assertValidUrl,
  buildAuthHeaders,
  extractDomain,
  extractJsonPath,
  fetchJsonWithTimeout,
  fetchWithTimeout,
  formatHttpError,
  mimeToExt,
} from "../core";
import type {
  AiProtocolAdapter,
  LlmCallInput,
  LlmCallOutput,
  RequestContext,
  StreamProviderHttpSpec,
  SttAdapterInput,
  TtsAdapterInput,
} from "../types";

export const OPENAI_FORMATS = [
  "openai-chat",
  "perplexity",
  "openai-responses",
  "openai-web-search",
  "openai-whisper",
  "openai-tts",
] as const;

export function extractOpenAiResponsesText(json: Record<string, unknown>): {
  text: string;
  citations: AiWebSearchSource[];
} {
  if (typeof json.output_text === "string" && json.output_text.trim()) {
    return { text: json.output_text.trim(), citations: [] };
  }
  const output = Array.isArray(json.output) ? json.output : [];
  const textParts: string[] = [];
  const citations: AiWebSearchSource[] = [];
  const seenUrls = new Set<string>();

  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = (item as Record<string, unknown>).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const rec = part as Record<string, unknown>;
      if (typeof rec.text === "string") textParts.push(rec.text);
      if (Array.isArray(rec.annotations)) {
        for (const ann of rec.annotations) {
          if (!ann || typeof ann !== "object") continue;
          const a = ann as Record<string, unknown>;
          const url = typeof a.url === "string" ? a.url : "";
          if (url && !seenUrls.has(url)) {
            seenUrls.add(url);
            citations.push({
              title: typeof a.title === "string" && a.title ? a.title : url,
              url,
              snippet: "",
              domain: extractDomain(url),
            });
          }
        }
      }
    }
  }
  return { text: textParts.join("\n").trim(), citations };
}

export function extractOpenAiChatContent(json: Record<string, unknown>): string {
  const content = extractJsonPath(json, "choices.0.message.content");
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((p) =>
        typeof p === "object" && p && "text" in p ? String((p as Record<string, unknown>).text) : ""
      )
      .join("")
      .trim();
  }
  return "";
}

export async function callOpenAiLlm(
  service: AiServiceConfig,
  input: LlmCallInput,
  ctx?: RequestContext
): Promise<LlmCallOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 30000;
  const fmt = service.apiFormat;

  if (fmt === "openai-responses" || fmt === "openai-web-search") {
    const url = baseUrl.endsWith("/responses") ? baseUrl : `${baseUrl}/responses`;
    const userContent: unknown[] = [{ type: "input_text", text: input.userText }];
    if (input.image) {
      userContent.push({
        type: "input_image",
        image_url: `data:${input.image.mimeType};base64,${input.image.base64}`,
      });
    }
    const body: Record<string, unknown> = {
      model: service.model,
      input: [
        ...(input.systemPrompt.trim()
          ? [{ role: "system", content: [{ type: "input_text", text: input.systemPrompt }] }]
          : []),
        { role: "user", content: userContent },
      ],
    };
    if (fmt === "openai-web-search" || input.enableWebSearch) {
      body.tools = [{ type: "web_search_preview" }];
    }
    if (typeof service.temperature === "number") body.temperature = service.temperature;
    if (typeof service.maxTokens === "number" && service.maxTokens > 0) {
      body.max_output_tokens = service.maxTokens;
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
    return extractOpenAiResponsesText(json);
  }

  // openai-chat | perplexity
  const url = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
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
  if (input.systemPrompt.trim()) {
    messages.push({ role: "system", content: input.systemPrompt });
  }
  messages.push({ role: "user", content: userContent });

  const body: Record<string, unknown> = {
    model: service.model,
    messages,
  };
  if (typeof service.temperature === "number") body.temperature = service.temperature;
  if (typeof service.maxTokens === "number" && service.maxTokens > 0) {
    body.max_tokens = service.maxTokens;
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
  const text = extractOpenAiChatContent(json);

  // Perplexity returns top-level `citations: string[]` or `search_results`
  const citations: AiWebSearchSource[] = [];
  if (Array.isArray(json.search_results)) {
    for (const r of json.search_results) {
      if (!r || typeof r !== "object") continue;
      const rec = r as Record<string, unknown>;
      const u = typeof rec.url === "string" ? rec.url : "";
      if (!u) continue;
      citations.push({
        title: typeof rec.title === "string" && rec.title ? rec.title : u,
        url: u,
        snippet: typeof rec.snippet === "string" ? rec.snippet : "",
        domain: extractDomain(u),
      });
    }
  } else if (Array.isArray(json.citations)) {
    for (const u of json.citations) {
      if (typeof u === "string" && u) {
        citations.push({
          title: extractDomain(u) || u,
          url: u,
          snippet: "",
          domain: extractDomain(u),
        });
      }
    }
  }
  return { text, citations };
}

export function buildOpenAiStreamRequest(
  service: AiServiceConfig,
  systemPrompt: string,
  userText: string
): StreamProviderHttpSpec | null {
  const baseUrl = assertValidUrl(service.baseUrl);
  const fmt = service.apiFormat;

  if (fmt === "openai-chat" || fmt === "perplexity") {
    const url = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
    const messages: unknown[] = [];
    if (systemPrompt.trim()) messages.push({ role: "system", content: systemPrompt });
    messages.push({ role: "user", content: userText });

    const body: Record<string, unknown> = {
      model: service.model,
      messages,
      stream: true,
    };
    if (typeof service.temperature === "number") body.temperature = service.temperature;
    if (typeof service.maxTokens === "number" && service.maxTokens > 0) {
      body.max_tokens = service.maxTokens;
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

  if (fmt === "openai-responses" || fmt === "openai-web-search") {
    const url = baseUrl.endsWith("/responses") ? baseUrl : `${baseUrl}/responses`;
    const body: Record<string, unknown> = {
      model: service.model,
      stream: true,
      input: [
        ...(systemPrompt.trim()
          ? [{ role: "system", content: [{ type: "input_text", text: systemPrompt }] }]
          : []),
        { role: "user", content: [{ type: "input_text", text: userText }] },
      ],
    };
    if (typeof service.temperature === "number") body.temperature = service.temperature;
    if (typeof service.maxTokens === "number" && service.maxTokens > 0) {
      body.max_output_tokens = service.maxTokens;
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

  return null;
}

export function extractOpenAiNonStreamFallback(
  apiFormat: string,
  json: Record<string, unknown>
): string {
  if (apiFormat === "openai-responses" || apiFormat === "openai-web-search") {
    return extractOpenAiResponsesText(json).text;
  }
  return extractOpenAiChatContent(json);
}

export async function runOpenAiWhisperStt(
  service: AiServiceConfig,
  input: SttAdapterInput,
  ctx?: RequestContext
): Promise<string> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const url = baseUrl.endsWith("/audio/transcriptions")
    ? baseUrl
    : `${baseUrl}/audio/transcriptions`;
  const form = new FormData();
  const ext = mimeToExt(input.mimeType);
  const blob = new Blob([input.audioBytes.slice().buffer], {
    type: input.mimeType || "audio/wav",
  });
  form.append("file", blob, `speech.${ext}`);
  form.append("model", service.model || "whisper-1");
  if (input.shortLang) form.append("language", input.shortLang);

  const resp = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service),
      body: form,
    },
    timeoutMs,
    ctx
  );
  const raw = await resp.text();
  if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
  try {
    const json = JSON.parse(raw) as Record<string, unknown>;
    return String(json.text ?? "").trim();
  } catch {
    return raw.trim();
  }
}

export async function runOpenAiTts(
  service: AiServiceConfig,
  input: TtsAdapterInput,
  ctx?: RequestContext
): Promise<AiTtsOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const url = baseUrl.endsWith("/audio/speech") ? baseUrl : `${baseUrl}/audio/speech`;
  const audioFmt = service.audioFormat || "mp3";
  const resp = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        model: service.model || "gpt-4o-mini-tts",
        input: input.cleanText,
        voice: service.voice?.trim() || "alloy",
        response_format: audioFmt,
        speed: input.effectiveSpeed,
      }),
    },
    timeoutMs,
    ctx
  );
  if (!resp.ok) {
    throw new Error(formatHttpError(resp.status, await resp.text()));
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  const mime =
    resp.headers.get("content-type") || (audioFmt === "wav" ? "audio/wav" : "audio/mpeg");
  return { audioBytes: buf, mimeType: mime };
}

export async function fetchOpenAiModels(
  service: AiServiceConfig,
  ctx?: RequestContext
): Promise<string[]> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = Math.min(service.timeoutMs ?? 15000, 15000);
  const modelsUrl = baseUrl.endsWith("/models") ? baseUrl : `${baseUrl}/models`;
  const json = await fetchJsonWithTimeout(
    modelsUrl,
    { method: "GET", headers: buildAuthHeaders(service) },
    timeoutMs,
    ctx
  );
  const data = Array.isArray(json.data) ? json.data : [];
  return data
    .map((m) => (m && typeof m === "object" ? String((m as Record<string, unknown>).id ?? "") : ""))
    .filter(Boolean)
    .sort();
}

export const openaiAdapter: AiProtocolAdapter = {
  id: "openai",
  formats: OPENAI_FORMATS,
  callLlm: callOpenAiLlm,
  buildStreamRequest: buildOpenAiStreamRequest,
  extractNonStreamFallback: extractOpenAiNonStreamFallback,
  runStt: runOpenAiWhisperStt,
  runTts: runOpenAiTts,
  fetchModels: fetchOpenAiModels,
};
