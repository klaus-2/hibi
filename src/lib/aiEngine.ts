import type {
  AiServiceConfig,
  AiTestResult,
  AiTtsOutput,
  AiWebSearchOutput,
  AiWebSearchSource,
} from "@/types/ai";
import { isValidHttpUrl } from "@/lib/aiRouting";
import { isProtectedSecret } from "@/lib/secretStorage";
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
  parseAzureVisionBoxes,
  parseGoogleVisionBoxes,
  parseMultimodalLlmOcrJson,
  parseOcrSpaceOverlayBoxes,
  synthesizeLineBoxesFromPlainText,
  type OcrStructuredResult,
} from "@/lib/ocrWorkspace";
import {
  ResilientHttpError,
  extractRetryAfterMs,
  resilientFetch,
  sharedCircuitBreaker,
  type CircuitBreakerRegistry,
  type RetryAttemptEvent,
} from "@/lib/resilience/retryPolicy";
import type { ResiliencePolicyConfig } from "@/lib/resilience/resilienceConfig";
import { resolveTimeoutForUrl } from "@/lib/resilience/hostTimeout";
import {
  buildAiHealthProbe,
  evaluateHealthStatus,
  validateProbeUrl,
  type ServiceHealthReport,
} from "@/lib/resilience/healthCheck";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  NdjsonLineParser,
  SseEventParser,
  extractProviderStreamDelta,
  supportsAiFormatStreaming,
} from "@/lib/streaming/sseParser";

export type FetchLike = typeof fetch;

export interface AiContextWindowPair {
  source: string;
  target: string;
}

export interface RequestContext {
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  resilience?: Partial<ResiliencePolicyConfig>;
  circuitKey?: string;
  circuitBreaker?: CircuitBreakerRegistry;
  onRetry?: (event: RetryAttemptEvent) => void;
  /** Disable retries for one-shot diagnostic probes if desired. */
  disableRetries?: boolean;
  /** Optional read-only sliding window of the last 2–3 translated sentences for pronoun & tone continuity. */
  contextWindow?: readonly AiContextWindowPair[];
}

function getFetch(ctx?: RequestContext): FetchLike {
  return ctx?.fetchImpl ?? globalThis.fetch.bind(globalThis);
}

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function assertValidUrl(url: string): string {
  if (!isValidHttpUrl(url)) {
    throw new Error(
      translateNow(
        "ui_errors.ai_invalid_endpoint",
        undefined,
        "Endpoint inválido. Use uma URL http:// ou https://."
      )
    );
  }
  return stripTrailingSlash(url);
}

function buildAuthHeaders(service: AiServiceConfig, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const key = service.apiKey.trim();

  if (key && !isProtectedSecret(key) && service.authMode !== "none" && service.authMode !== "query-key") {
    switch (service.authMode) {
      case "bearer":
        headers["Authorization"] = `Bearer ${key}`;
        break;
      case "x-api-key":
        if (service.apiFormat === "gemini" || service.apiFormat === "gemini-search" || service.apiFormat === "gemini-audio" || service.apiFormat === "gemini-tts") {
          headers["x-goog-api-key"] = key;
        } else {
          headers["x-api-key"] = key;
        }
        break;
      case "api-key":
        headers["api-key"] = key;
        break;
      case "token":
        headers["Authorization"] = `Token ${key}`;
        break;
      case "xi-api-key":
        headers["xi-api-key"] = key;
        break;
      case "subscription-token":
        headers["X-Subscription-Token"] = key;
        break;
      case "ocp-apim-key":
        headers["Ocp-Apim-Subscription-Key"] = key;
        break;
      case "basic":
        headers["Authorization"] = `Basic ${key}`;
        break;
      case "header-custom": {
        const hdrName = service.authHeaderName?.trim() || "Authorization";
        headers[hdrName] = key;
        break;
      }
    }
  }

  for (const h of service.customHeaders ?? []) {
    const k = h.key.trim();
    if (k && !isProtectedSecret(h.value)) headers[k] = h.value;
  }

  return headers;
}

function appendQueryKeyIfNeeded(url: string, service: AiServiceConfig, paramName = "key"): string {
  const key = service.apiKey.trim();
  if (!key || isProtectedSecret(key) || service.authMode !== "query-key") return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}${encodeURIComponent(paramName)}=${encodeURIComponent(key)}`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  ctx?: RequestContext
): Promise<Response> {
  const timeout = Math.max(2000, timeoutMs || 30000);
  const policyOverride: Partial<ResiliencePolicyConfig> = {
    ...(ctx?.resilience ?? {}),
    timeoutMs: ctx?.resilience?.timeoutMs ?? timeout,
    ...(ctx?.disableRetries ? { maxRetries: 0 } : {}),
  };

  const result = await resilientFetch(url, init, {
    fetchImpl: getFetch(ctx),
    signal: ctx?.signal,
    policy: policyOverride,
    circuitKey: ctx?.circuitKey,
    circuitBreaker: ctx?.circuitBreaker,
    onRetry: ctx?.onRetry,
  });
  return result.response;
}

export function formatHttpError(status: number, bodyText: string): string {
  let detail = "";
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const errField = parsed.error;
    if (typeof errField === "string") detail = errField;
    else if (errField && typeof errField === "object" && "message" in errField) {
      detail = String((errField as Record<string, unknown>).message ?? "");
    } else if (typeof parsed.message === "string") {
      detail = parsed.message;
    } else if (typeof parsed.detail === "string") {
      detail = parsed.detail;
    }
  } catch {
    detail = bodyText.trim().slice(0, 200);
  }

  const suffix = detail ? `: ${detail}` : "";
  if (status === 401) {
    return translateNow(
      "ui_errors.ai_http_401",
      { suffix },
      "Não autorizado (401) — verifique sua API Key{suffix}"
    );
  }
  if (status === 403) {
    return translateNow(
      "ui_errors.ai_http_403",
      { suffix },
      "Acesso negado (403) — verifique permissões da chave{suffix}"
    );
  }
  if (status === 404) {
    return translateNow(
      "ui_errors.ai_http_404",
      { suffix },
      "Endpoint ou modelo não encontrado (404){suffix}"
    );
  }
  if (status === 429) {
    return translateNow(
      "ui_errors.ai_http_429",
      { suffix },
      "Limite de requisições excedido (429){suffix}"
    );
  }
  if (status >= 500) {
    return translateNow(
      "ui_errors.ai_http_5xx",
      { status, suffix },
      "Erro interno no provedor ({status}){suffix}"
    );
  }
  return translateNow(
    "ui_errors.ai_http_generic",
    { status, suffix },
    "Erro HTTP {status}{suffix}"
  );
}

export function extractJsonPath(data: unknown, path: string): unknown {
  const clean = path.trim();
  if (!clean) return data;
  const parts = clean.split(".").filter(Boolean);
  let cur: unknown = data;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

export function renderJsonTemplate(
  template: string,
  variables: Record<string, string>
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, key: string) => {
    const raw = variables[key] ?? "";
    // Escape safely for insertion inside a JSON string literal
    return JSON.stringify(raw).slice(1, -1);
  });
}

export function htmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(url: string): string {
  return isValidHttpUrl(url) ? htmlEscape(url.trim()) : "#";
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function renderMarkdownLiteToHtml(text: string): string {
  const escaped = htmlEscape(text.trim());
  const withBold = escaped.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  const withCode = withBold.replace(/`([^`]+)`/g, "<code>$1</code>");
  const paragraphs = withCode
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 8px 0;">${p.replace(/\n/g, "<br>")}</p>`)
    .join("");
  return paragraphs || "<p></p>";
}

export function buildWebSearchHtml(
  answer: string,
  sources: AiWebSearchSource[],
  providerLabel: string
): string {
  const parts: string[] = [];
  parts.push(`<div class="hibi-ai-search-result">`);

  if (answer.trim()) {
    parts.push(`<div class="hibi-ai-answer">${renderMarkdownLiteToHtml(answer)}</div>`);
  }

  if (sources.length > 0) {
    parts.push(
      `<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--hibi-border);">`
    );
    const sourcesHeader = htmlEscape(
      translateNow(
        "ui_errors.ai_search_sources_header",
        { count: sources.length, provider: providerLabel },
        "Fontes ({count}) · {provider}"
      )
    );
    parts.push(
      `<div style="font-size:11px;font-weight:600;color:var(--hibi-text-muted);margin-bottom:8px;">${sourcesHeader}</div>`
    );
    parts.push(`<div style="display:flex;flex-direction:column;gap:8px;">`);
    sources.forEach((src, i) => {
      const domain = src.domain || extractDomain(src.url);
      const href = safeHref(src.url);
      parts.push(
        `<div style="padding:8px 10px;border-radius:10px;border:1px solid var(--hibi-border);background:var(--hibi-input-bg);">`
      );
      parts.push(
        `<div style="display:flex;align-items:baseline;gap:6px;font-size:12.5px;font-weight:600;">` +
          `<span style="color:var(--hibi-accent-text);font-family:var(--font-mono);font-size:11px;">[${i + 1}]</span>` +
          `<a href="${href}" target="_blank" rel="noopener noreferrer">${htmlEscape(src.title || src.url)}</a>` +
          `</div>`
      );
      if (domain) {
        parts.push(
          `<div style="font-size:11px;color:var(--hibi-text-muted);margin-top:2px;">${htmlEscape(domain)}</div>`
        );
      }
      if (src.snippet.trim()) {
        parts.push(
          `<div style="font-size:12px;color:var(--hibi-text);opacity:0.88;margin-top:4px;line-height:1.45;">${htmlEscape(src.snippet.trim())}</div>`
        );
      }
      parts.push(`</div>`);
    });
    parts.push(`</div></div>`);
  }

  parts.push(`</div>`);
  return parts.join("");
}

export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(cleaned, "base64"));
  }
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * Wraps raw signed 16-bit little-endian PCM bytes into a standard WAV container.
 * Required for Gemini Native TTS audio output.
 */
export function pcm16ToWav(pcmBytes: Uint8Array, sampleRate = 24000, channels = 1): Uint8Array {
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const dataSize = pcmBytes.byteLength;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  new Uint8Array(buf, 44).set(pcmBytes);
  return new Uint8Array(buf);
}

/* -------------------------------------------------------------------------- */
/*  Shared LLM Text / Vision Helpers                                          */
/* -------------------------------------------------------------------------- */

interface LlmCallInput {
  systemPrompt: string;
  userText: string;
  image?: { base64: string; mimeType: string };
  enableWebSearch?: boolean;
}

interface LlmCallOutput {
  text: string;
  citations: AiWebSearchSource[];
}

function extractOpenAiResponsesText(json: Record<string, unknown>): {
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

function extractGeminiGrounding(json: Record<string, unknown>): AiWebSearchSource[] {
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

async function callLlmProvider(
  service: AiServiceConfig,
  input: LlmCallInput,
  ctx?: RequestContext
): Promise<LlmCallOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 30000;
  const fmt = service.apiFormat;

  if (fmt === "openai-chat" || fmt === "perplexity") {
    const url = baseUrl.endsWith("/chat/completions")
      ? baseUrl
      : `${baseUrl}/chat/completions`;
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

    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const content = extractJsonPath(json, "choices.0.message.content");
    const text =
      typeof content === "string"
        ? content.trim()
        : Array.isArray(content)
          ? content
              .map((p) => (typeof p === "object" && p && "text" in p ? String((p as Record<string, unknown>).text) : ""))
              .join("")
              .trim()
          : "";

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
          citations.push({ title: extractDomain(u) || u, url: u, snippet: "", domain: extractDomain(u) });
        }
      }
    }
    return { text, citations };
  }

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

    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    return extractOpenAiResponsesText(json);
  }

  if (fmt === "anthropic") {
    const url = baseUrl.endsWith("/messages") ? baseUrl : `${baseUrl}/messages`;
    const contentBlocks: unknown[] = [];
    if (input.image) {
      contentBlocks.push({
        type: "image",
        source: {
          type: "base64",
          media_type: input.image.mimeType,
          data: input.image.base64,
        },
      });
    }
    contentBlocks.push({ type: "text", text: input.userText });

    const body: Record<string, unknown> = {
      model: service.model,
      max_tokens: service.maxTokens && service.maxTokens > 0 ? service.maxTokens : 2048,
      messages: [{ role: "user", content: contentBlocks }],
    };
    if (input.systemPrompt.trim()) body.system = input.systemPrompt;
    if (typeof service.temperature === "number") body.temperature = service.temperature;

    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, {
          "Content-Type": "application/json",
          "anthropic-version": service.apiVersion?.trim() || "2023-06-01",
        }),
        body: JSON.stringify(body),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const blocks = Array.isArray(json.content) ? json.content : [];
    const text = blocks
      .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => String(b.text))
      .join("\n")
      .trim();
    return { text, citations: [] };
  }

  if (fmt === "gemini" || fmt === "gemini-search") {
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
    if (fmt === "gemini-search" || input.enableWebSearch) {
      body.tools = [{ google_search: {} }];
    }

    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const respParts = extractJsonPath(json, "candidates.0.content.parts");
    const text = Array.isArray(respParts)
      ? respParts
          .map((p) => (p && typeof p === "object" && "text" in p ? String((p as Record<string, unknown>).text) : ""))
          .join("")
          .trim()
      : "";
    return { text, citations: extractGeminiGrounding(json) };
  }

  if (fmt === "azure-openai") {
    const deployment = encodeURIComponent(service.model);
    const apiVersion = encodeURIComponent(service.apiVersion?.trim() || "2024-10-21");
    const url = baseUrl.includes("/chat/completions")
      ? baseUrl
      : `${baseUrl}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`;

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

    const resp = await fetchWithTimeout(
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
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const text = String(extractJsonPath(json, "choices.0.message.content") ?? "").trim();
    return { text, citations: [] };
  }

  if (fmt === "ollama") {
    const url = baseUrl.endsWith("/api/chat") ? baseUrl : `${baseUrl}/api/chat`;
    const messages: unknown[] = [];
    if (input.systemPrompt.trim()) {
      messages.push({ role: "system", content: input.systemPrompt });
    }
    messages.push({
      role: "user",
      content: input.userText,
      ...(input.image ? { images: [input.image.base64] } : {}),
    });

    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          model: service.model,
          stream: false,
          messages,
          options:
            typeof service.temperature === "number"
              ? { temperature: service.temperature }
              : undefined,
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const text = String(
      extractJsonPath(json, "message.content") ?? extractJsonPath(json, "response") ?? ""
    ).trim();
    return { text, citations: [] };
  }

  if (fmt === "cohere") {
    const url = baseUrl.endsWith("/chat") ? baseUrl : `${baseUrl}/chat`;
    const messages: unknown[] = [];
    if (input.systemPrompt.trim()) messages.push({ role: "system", content: input.systemPrompt });
    messages.push({ role: "user", content: input.userText });

    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          model: service.model,
          messages,
          ...(typeof service.temperature === "number" ? { temperature: service.temperature } : {}),
          ...(service.maxTokens && service.maxTokens > 0 ? { max_tokens: service.maxTokens } : {}),
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const text = String(
      extractJsonPath(json, "message.content.0.text") ?? extractJsonPath(json, "text") ?? ""
    ).trim();
    return { text, citations: [] };
  }

  throw new Error(
    translateNow(
      "ui_errors.ai_unsupported_api_format",
      { fmt },
      "Formato de API não suportado para esta operação: {fmt}"
    )
  );
}

async function runCustomHttpText(
  service: AiServiceConfig,
  vars: Record<string, string>,
  ctx?: RequestContext
): Promise<string> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const cfg = service.customHttp;
  if (!cfg) {
    throw new Error(
      translateNow("ui_errors.ai_custom_http_missing", undefined, "Configuração Custom HTTP ausente.")
    );
  }

  const method = cfg.method || "POST";
  const resolvedUrl = appendQueryKeyIfNeeded(
    baseUrl.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, k: string) =>
      encodeURIComponent(vars[k] ?? "")
    ),
    service
  );
  const headers = buildAuthHeaders(
    service,
    method === "POST" ? { "Content-Type": cfg.contentType || "application/json" } : undefined
  );
  const body = method === "POST" ? renderJsonTemplate(cfg.bodyTemplate || "{}", vars) : undefined;

  const resp = await fetchWithTimeout(
    resolvedUrl,
    { method, headers, body },
    service.timeoutMs ?? 30000,
    ctx
  );
  const raw = await resp.text();
  if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));

  if (cfg.responseType === "raw-text") {
    return raw.trim();
  }
  const json = JSON.parse(raw) as unknown;
  const extracted = extractJsonPath(json, cfg.responsePath || "");
  if (typeof extracted === "string") return extracted.trim();
  if (extracted !== undefined && extracted !== null) return JSON.stringify(extracted);
  throw new Error(
    translateNow(
      "ui_errors.ai_custom_http_json_path_missing",
      { path: cfg.responsePath || "" },
      'Caminho JSON "{path}" não encontrado na resposta.'
    )
  );
}

/* -------------------------------------------------------------------------- */
/*  1. AI TRANSLATION                                                         */
/* -------------------------------------------------------------------------- */

export function buildReadOnlyContextPromptBlock(
  contextWindow?: readonly AiContextWindowPair[]
): string {
  if (!contextWindow || contextWindow.length === 0) return "";
  const sanitized = contextWindow
    .filter((pair) => pair.source.trim().length > 0 && pair.target.trim().length > 0)
    .slice(-3);
  if (sanitized.length === 0) return "";

  const clip = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 280);
  const lines = sanitized.map(
    (pair, idx) =>
      `${idx + 1}. Source: "${clip(pair.source)}" -> Translation: "${clip(pair.target)}"`
  );

  return [
    "",
    "READ-ONLY PREVIOUS CONTEXT (DO NOT TRANSLATE OR REPEAT THESE LINES IN YOUR OUTPUT):",
    "Use the previously translated sentences below strictly as reference to keep pronouns, character names, honorifics, terminology, and tone consistent:",
    ...lines,
    "Translate ONLY the new user message below and preserve any [[[HB#]]] batch markers or ⟦...⟧ placeholders verbatim.",
  ].join("\n");
}

export async function runAiTranslation(
  service: AiServiceConfig,
  text: string,
  sourceLangName: string,
  targetLangName: string,
  ctx?: RequestContext
): Promise<string> {
  if (!text.trim()) return "";
  const baseSystem =
    service.systemPrompt?.trim() ||
    `You are a precise professional translator. Translate the user's text from ${sourceLangName} to ${targetLangName}. Return ONLY the translated text without explanations, quotes, or markdown wrappers. Preserve formatting and line breaks.`;
  const defaultSystem = `${baseSystem}${buildReadOnlyContextPromptBlock(ctx?.contextWindow)}`;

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

export interface AiStreamDeltaInfo {
  delta: string;
  accumulated: string;
  ttftMs: number;
  chunkCount: number;
}

export interface AiStreamCallbacks {
  onDelta: (info: AiStreamDeltaInfo) => void;
}

export interface AiStreamResult {
  text: string;
  ttftMs: number | null;
  elapsedMs: number;
  chunkCount: number;
  streamed: boolean;
}

export function supportsAiStreaming(service: AiServiceConfig): boolean {
  return supportsAiFormatStreaming(service.apiFormat);
}

interface StreamProviderHttpSpec {
  url: string;
  headers: Record<string, string>;
  body: string;
  wireFormat: "sse" | "ndjson";
}

function buildStreamProviderRequest(
  service: AiServiceConfig,
  systemPrompt: string,
  userText: string
): StreamProviderHttpSpec | null {
  const baseUrl = assertValidUrl(service.baseUrl);
  const fmt = service.apiFormat;

  if (fmt === "openai-chat" || fmt === "perplexity") {
    const url = baseUrl.endsWith("/chat/completions")
      ? baseUrl
      : `${baseUrl}/chat/completions`;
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

  if (fmt === "azure-openai") {
    const deployment = encodeURIComponent(service.model);
    const apiVersion = encodeURIComponent(service.apiVersion?.trim() || "2024-10-21");
    const url = baseUrl.includes("/chat/completions")
      ? baseUrl
      : `${baseUrl}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`;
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

  if (fmt === "anthropic") {
    const url = baseUrl.endsWith("/messages") ? baseUrl : `${baseUrl}/messages`;
    const body: Record<string, unknown> = {
      model: service.model,
      max_tokens: service.maxTokens && service.maxTokens > 0 ? service.maxTokens : 2048,
      stream: true,
      messages: [{ role: "user", content: [{ type: "text", text: userText }] }],
    };
    if (systemPrompt.trim()) body.system = systemPrompt;
    if (typeof service.temperature === "number") body.temperature = service.temperature;

    return {
      url,
      headers: buildAuthHeaders(service, {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "anthropic-version": service.apiVersion?.trim() || "2023-06-01",
      }),
      body: JSON.stringify(body),
      wireFormat: "sse",
    };
  }

  if (fmt === "gemini" || fmt === "gemini-search") {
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

  if (fmt === "ollama") {
    const url = baseUrl.endsWith("/api/chat") ? baseUrl : `${baseUrl}/api/chat`;
    const messages: unknown[] = [];
    if (systemPrompt.trim()) messages.push({ role: "system", content: systemPrompt });
    messages.push({ role: "user", content: userText });

    return {
      url,
      headers: buildAuthHeaders(service, {
        "Content-Type": "application/json",
        Accept: "application/x-ndjson",
      }),
      body: JSON.stringify({
        model: service.model,
        stream: true,
        messages,
        options:
          typeof service.temperature === "number"
            ? { temperature: service.temperature }
            : undefined,
      }),
      wireFormat: "ndjson",
    };
  }

  if (fmt === "cohere") {
    const url = baseUrl.endsWith("/chat") ? baseUrl : `${baseUrl}/chat`;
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
        model: service.model,
        stream: true,
        messages,
        ...(typeof service.temperature === "number" ? { temperature: service.temperature } : {}),
        ...(service.maxTokens && service.maxTokens > 0 ? { max_tokens: service.maxTokens } : {}),
      }),
      wireFormat: "sse",
    };
  }

  return null;
}

function extractNonStreamJsonFallback(
  apiFormat: string,
  json: Record<string, unknown>
): string {
  if (apiFormat === "openai-chat" || apiFormat === "perplexity" || apiFormat === "azure-openai") {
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
  if (apiFormat === "openai-responses" || apiFormat === "openai-web-search") {
    return extractOpenAiResponsesText(json).text;
  }
  if (apiFormat === "anthropic") {
    const blocks = Array.isArray(json.content) ? json.content : [];
    return blocks
      .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => String(b.text))
      .join("\n")
      .trim();
  }
  if (apiFormat === "gemini" || apiFormat === "gemini-search") {
    const respParts = extractJsonPath(json, "candidates.0.content.parts");
    if (!Array.isArray(respParts)) return "";
    return respParts
      .map((p) =>
        p && typeof p === "object" && "text" in p ? String((p as Record<string, unknown>).text) : ""
      )
      .join("")
      .trim();
  }
  if (apiFormat === "ollama") {
    return String(
      extractJsonPath(json, "message.content") ?? extractJsonPath(json, "response") ?? ""
    ).trim();
  }
  if (apiFormat === "cohere") {
    return String(
      extractJsonPath(json, "message.content.0.text") ?? extractJsonPath(json, "text") ?? ""
    ).trim();
  }
  return "";
}

async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
  signal?: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal?.aborted) {
    throw new DOMException("Request cancelled.", "AbortError");
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;

  const racePromises: Promise<ReadableStreamReadResult<Uint8Array>>[] = [reader.read()];

  if (idleTimeoutMs > 0) {
    racePromises.push(
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(
            new ResilientHttpError({
              message: `Stream stalled after ${Math.max(1, Math.round(idleTimeoutMs / 1000))}s without data.`,
              retryable: true,
              timedOut: true,
            })
          );
        }, idleTimeoutMs);
      })
    );
  }

  if (signal) {
    racePromises.push(
      new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          void reader.cancel().catch(() => {});
          reject(new DOMException("Request cancelled.", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      })
    );
  }

  try {
    return await Promise.race(racePromises);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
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

  const defaultSystem =
    service.systemPrompt?.trim() ||
    `You are a precise professional translator. Translate the user's text from ${sourceLangName} to ${targetLangName}. Return ONLY the translated text without explanations, quotes, or markdown wrappers. Preserve formatting and line breaks.`;

  const spec = buildStreamProviderRequest(service, defaultSystem, text);
  if (!spec) {
    // Non-streaming format (e.g. custom-http): graceful fallback to standard translation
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

  const timeoutMs = Math.max(2_000, service.timeoutMs ?? 30_000);
  const resp = await fetchWithTimeout(
    spec.url,
    {
      method: "POST",
      headers: spec.headers,
      body: spec.body,
    },
    timeoutMs,
    ctx
  );

  if (!resp.ok) {
    const errRaw = await resp.text();
    throw new Error(formatHttpError(resp.status, errRaw));
  }

  const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
  const isNonStreamJson =
    spec.wireFormat === "sse" &&
    contentType.includes("application/json") &&
    !contentType.includes("text/event-stream");

  if (isNonStreamJson || !resp.body) {
    const raw = await resp.text();
    let extracted = "";
    try {
      const json = JSON.parse(raw) as Record<string, unknown>;
      extracted = extractNonStreamJsonFallback(service.apiFormat, json);
    } catch {
      extracted = raw.trim();
    }
    if (!extracted) {
      throw new Error(
        translateNow(
          "ui_errors.ai_empty_translation",
          undefined,
          "O provedor retornou uma tradução vazia."
        )
      );
    }
    const elapsedMs = Math.max(1, Date.now() - startedAt);
    callbacks.onDelta({
      delta: extracted,
      accumulated: extracted,
      ttftMs: elapsedMs,
      chunkCount: 1,
    });
    return {
      text: extracted,
      ttftMs: elapsedMs,
      elapsedMs,
      chunkCount: 1,
      streamed: false,
    };
  }

  const reader = resp.body.getReader();
  const idleTimeoutMs = Math.max(10_000, timeoutMs);
  let accumulated = "";
  let fullTextFallback = "";
  let ttftMs: number | null = null;
  let chunkCount = 0;

  const emitDelta = (delta: string) => {
    if (!delta) return;
    if (ttftMs === null) {
      ttftMs = Math.max(1, Date.now() - startedAt);
    }
    chunkCount += 1;
    accumulated += delta;
    callbacks.onDelta({
      delta,
      accumulated,
      ttftMs,
      chunkCount,
    });
  };

  try {
    if (spec.wireFormat === "ndjson") {
      const parser = new NdjsonLineParser();
      let streamDone = false;
      while (!streamDone) {
        const { done, value } = await readChunkWithIdleTimeout(reader, idleTimeoutMs, ctx?.signal);
        const lines = done ? parser.flush() : value ? parser.feedBytes(value) : [];
        for (const line of lines) {
          const ext = extractProviderStreamDelta(service.apiFormat, "message", line);
          if (ext.error) throw new Error(ext.error);
          if (ext.delta) emitDelta(ext.delta);
          if (ext.fullTextFallback && !fullTextFallback) {
            fullTextFallback = ext.fullTextFallback;
          }
          if (ext.done) {
            streamDone = true;
            break;
          }
        }
        if (done) break;
      }
    } else {
      const parser = new SseEventParser();
      let streamDone = false;
      while (!streamDone) {
        const { done, value } = await readChunkWithIdleTimeout(reader, idleTimeoutMs, ctx?.signal);
        const events = done ? parser.flush() : value ? parser.feedBytes(value) : [];
        for (const ev of events) {
          const ext = extractProviderStreamDelta(service.apiFormat, ev.event, ev.data);
          if (ext.error) throw new Error(ext.error);
          if (ext.delta) emitDelta(ext.delta);
          if (ext.fullTextFallback && !fullTextFallback) {
            fullTextFallback = ext.fullTextFallback;
          }
          if (ext.done) {
            streamDone = true;
            break;
          }
        }
        if (done) break;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore already-closed reader
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors
    }
  }

  let finalText = accumulated.trim();
  if (!finalText && fullTextFallback.trim()) {
    finalText = fullTextFallback.trim();
    emitDelta(finalText);
  }

  if (!finalText) {
    throw new Error(
      translateNow(
        "ui_errors.ai_empty_translation",
        undefined,
        "O provedor retornou uma tradução vazia."
      )
    );
  }

  return {
    text: finalText,
    ttftMs,
    elapsedMs: Math.max(1, Date.now() - startedAt),
    chunkCount,
    streamed: chunkCount > 0,
  };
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

  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 30000;
  const maxResults = Math.max(1, Math.min(20, service.maxResults ?? 5));
  const fmt = service.apiFormat;

  if (fmt === "tavily") {
    const url = baseUrl.endsWith("/search") ? baseUrl : `${baseUrl}/search`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          api_key: service.apiKey.trim(),
          query: cleanQuery,
          search_depth: service.searchDepth || "basic",
          include_answer: true,
          max_results: maxResults,
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const answer = typeof json.answer === "string" ? json.answer.trim() : "";
    const rawResults = Array.isArray(json.results) ? json.results : [];
    const sources: AiWebSearchSource[] = rawResults
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        title: String(r.title ?? r.url ?? ""),
        url: String(r.url ?? ""),
        snippet: String(r.content ?? ""),
        domain: extractDomain(String(r.url ?? "")),
      }))
      .filter((s) => Boolean(s.url));
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
  }

  if (fmt === "brave-search") {
    const endpoint = baseUrl.endsWith("/web/search") ? baseUrl : `${baseUrl}/web/search`;
    const url = `${endpoint}?q=${encodeURIComponent(cleanQuery)}&count=${maxResults}`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: buildAuthHeaders(service, { Accept: "application/json" }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const webResults = extractJsonPath(json, "web.results");
    const sources: AiWebSearchSource[] = Array.isArray(webResults)
      ? webResults
          .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
          .map((r) => ({
            title: String(r.title ?? ""),
            url: String(r.url ?? ""),
            snippet: String(r.description ?? ""),
            domain: extractDomain(String(r.url ?? "")),
          }))
          .filter((s) => Boolean(s.url))
      : [];
    const summary = String(extractJsonPath(json, "summarizer.key") ?? "");
    const answer =
      summary && !summary.startsWith("{")
        ? summary
        : sources[0]?.snippet ||
          translateNow(
            "ui_errors.ai_web_search_results_for",
            { query: cleanQuery },
            'Resultados da web para "{query}".'
          );
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || `https://search.brave.com/search?q=${encodeURIComponent(cleanQuery)}`,
    };
  }

  if (fmt === "serper") {
    const url = baseUrl.endsWith("/search") ? baseUrl : `${baseUrl}/search`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({ q: cleanQuery, num: maxResults }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const answerBox = extractJsonPath(json, "answerBox.answer") ?? extractJsonPath(json, "answerBox.snippet");
    const kgDesc = extractJsonPath(json, "knowledgeGraph.description");
    const answer = String(answerBox ?? kgDesc ?? "").trim();
    const organic = Array.isArray(json.organic) ? json.organic : [];
    const sources: AiWebSearchSource[] = organic
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        title: String(r.title ?? ""),
        url: String(r.link ?? ""),
        snippet: String(r.snippet ?? ""),
        domain: extractDomain(String(r.link ?? "")),
      }))
      .filter((s) => Boolean(s.url));
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
  }

  if (fmt === "exa") {
    const url = baseUrl.endsWith("/search") ? baseUrl : `${baseUrl}/search`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          query: cleanQuery,
          numResults: maxResults,
          contents: { text: { maxCharacters: 420 } },
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const results = Array.isArray(json.results) ? json.results : [];
    const sources: AiWebSearchSource[] = results
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        title: String(r.title ?? r.url ?? ""),
        url: String(r.url ?? ""),
        snippet: String(r.text ?? r.summary ?? ""),
        domain: extractDomain(String(r.url ?? "")),
      }))
      .filter((s) => Boolean(s.url));
    const answer =
      sources[0]?.snippet ||
      translateNow(
        "ui_errors.ai_exa_results_for",
        { query: cleanQuery },
        'Resultados semânticos Exa para "{query}".'
      );
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
  }

  if (fmt === "jina-search") {
    const url = `${baseUrl}/${encodeURIComponent(cleanQuery)}`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: buildAuthHeaders(service, { Accept: "application/json" }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    let sources: AiWebSearchSource[] = [];
    let answer = "";
    try {
      const json = JSON.parse(raw) as Record<string, unknown>;
      const data = Array.isArray(json.data) ? json.data : [];
      sources = data
        .slice(0, maxResults)
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
        .map((r) => ({
          title: String(r.title ?? ""),
          url: String(r.url ?? ""),
          snippet: String(r.description ?? r.content ?? "").slice(0, 320),
          domain: extractDomain(String(r.url ?? "")),
        }))
        .filter((s) => Boolean(s.url));
      answer = sources[0]?.snippet || "";
    } catch {
      answer = raw.trim().slice(0, 1800);
    }
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
  }

  if (fmt === "searxng") {
    const endpoint = baseUrl.endsWith("/search") ? baseUrl : `${baseUrl}/search`;
    const url = `${endpoint}?q=${encodeURIComponent(cleanQuery)}&format=json`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: buildAuthHeaders(service, { Accept: "application/json" }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const results = Array.isArray(json.results) ? json.results : [];
    const sources: AiWebSearchSource[] = results
      .slice(0, maxResults)
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        title: String(r.title ?? ""),
        url: String(r.url ?? ""),
        snippet: String(r.content ?? ""),
        domain: extractDomain(String(r.url ?? "")),
      }))
      .filter((s) => Boolean(s.url));
    const answer = Array.isArray(json.answers) && json.answers.length > 0
      ? String(json.answers[0])
      : "";
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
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

  // LLM-powered Web Search (perplexity, gemini-search, openai-web-search) or AI Dictionary (openai-chat, anthropic, gemini, ollama, cohere)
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

  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const fmt = service.apiFormat;
  const prompt =
    service.systemPrompt?.trim() ||
    `Extract all visible text from this image faithfully${langHint ? ` (primary language hint: ${langHint})` : ""}. Preserve natural line breaks. Return ONLY the extracted text without commentary or markdown code fences.`;

  if (fmt === "mistral-ocr") {
    const url = baseUrl.endsWith("/ocr") ? baseUrl : `${baseUrl}/ocr`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          model: service.model || "mistral-ocr-latest",
          document: {
            type: "image_url",
            image_url: `data:${mimeType};base64,${cleanB64}`,
          },
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const pages = Array.isArray(json.pages) ? json.pages : [];
    const text = pages
      .map((p) => (p && typeof p === "object" && "markdown" in p ? String((p as Record<string, unknown>).markdown) : ""))
      .filter(Boolean)
      .join("\n\n")
      .trim();
    return text;
  }

  if (fmt === "google-vision") {
    const endpoint = baseUrl.includes(":annotate") ? baseUrl : `${baseUrl}/images:annotate`;
    const url = appendQueryKeyIfNeeded(endpoint, service, "key");
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          requests: [
            {
              image: { content: cleanB64 },
              features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
            },
          ],
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const full = extractJsonPath(json, "responses.0.fullTextAnnotation.text");
    const fallback = extractJsonPath(json, "responses.0.textAnnotations.0.description");
    return String(full ?? fallback ?? "").trim();
  }

  if (fmt === "azure-vision") {
    const url = baseUrl.includes("imageanalysis:analyze")
      ? baseUrl
      : `${baseUrl}/computervision/imageanalysis:analyze?api-version=${encodeURIComponent(service.apiVersion?.trim() || "2024-02-01")}&features=read`;
    const bytes = base64ToBytes(cleanB64);
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/octet-stream" }),
        body: bytes.slice().buffer,
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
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

  if (fmt === "ocr-space") {
    const form = new URLSearchParams();
    form.set("apikey", service.apiKey.trim());
    form.set("base64Image", `data:${mimeType};base64,${cleanB64}`);
    form.set("language", langHint || "eng");
    form.set("OCREngine", "2");
    form.set("scale", "true");
    const resp = await fetchWithTimeout(
      baseUrl,
      {
        method: "POST",
        headers: buildAuthHeaders(service, {
          "Content-Type": "application/x-www-form-urlencoded",
        }),
        body: form.toString(),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    if (json.IsErroredOnProcessing === true) {
      throw new Error(
        String(
          json.ErrorMessage ??
            json.ErrorDetails ??
            translateNow("ui_errors.ai_ocr_space_error", undefined, "Erro no OCR.Space")
        )
      );
    }
    const results = Array.isArray(json.ParsedResults) ? json.ParsedResults : [];
    return results
      .map((r) => (r && typeof r === "object" ? String((r as Record<string, unknown>).ParsedText ?? "") : ""))
      .join("\n")
      .trim();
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

  // Multimodal LLMs: openai-chat, openai-responses, anthropic, gemini, azure-openai, ollama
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

/**
 * Executes Vision/OCR via any BYOK AI format and returns normalized per-line
 * bounding boxes synchronized with the extracted text.
 */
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

  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const fmt = service.apiFormat;
  const safeW = Math.max(1, Math.round(imageWidth) || 1000);
  const safeH = Math.max(1, Math.round(imageHeight) || 1000);

  if (fmt === "google-vision") {
    const endpoint = baseUrl.includes(":annotate") ? baseUrl : `${baseUrl}/images:annotate`;
    const url = appendQueryKeyIfNeeded(endpoint, service, "key");
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          requests: [
            {
              image: { content: cleanB64 },
              features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
            },
          ],
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const parsed = parseGoogleVisionBoxes(JSON.parse(raw) as unknown, safeW, safeH);
    return {
      ...parsed,
      providerId: `byok:${service.id}`,
      providerLabel: service.name || "Google Cloud Vision",
      languageCode: langHint || "auto",
      imageWidth: safeW,
      imageHeight: safeH,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      engineKind: "google-vision",
    };
  }

  if (fmt === "azure-vision") {
    const url = baseUrl.includes("imageanalysis:analyze")
      ? baseUrl
      : `${baseUrl}/computervision/imageanalysis:analyze?api-version=${encodeURIComponent(service.apiVersion?.trim() || "2024-02-01")}&features=read`;
    const bytes = base64ToBytes(cleanB64);
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/octet-stream" }),
        body: bytes.slice().buffer,
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const parsed = parseAzureVisionBoxes(JSON.parse(raw) as unknown, safeW, safeH);
    return {
      ...parsed,
      providerId: `byok:${service.id}`,
      providerLabel: service.name || "Azure AI Vision",
      languageCode: langHint || "auto",
      imageWidth: safeW,
      imageHeight: safeH,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      engineKind: "azure-vision",
    };
  }

  if (fmt === "ocr-space") {
    const form = new URLSearchParams();
    form.set("apikey", service.apiKey.trim());
    form.set("base64Image", `data:${mimeType};base64,${cleanB64}`);
    form.set("language", langHint || "eng");
    form.set("OCREngine", "2");
    form.set("scale", "true");
    form.set("isOverlayRequired", "true");
    const resp = await fetchWithTimeout(
      baseUrl,
      {
        method: "POST",
        headers: buildAuthHeaders(service, {
          "Content-Type": "application/x-www-form-urlencoded",
        }),
        body: form.toString(),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    if (json.IsErroredOnProcessing === true) {
      throw new Error(
        String(
          json.ErrorMessage ??
            json.ErrorDetails ??
            translateNow("ui_errors.ai_ocr_space_error", undefined, "Erro no OCR.Space")
        )
      );
    }
    const parsed = parseOcrSpaceOverlayBoxes(json, safeW, safeH);
    return {
      ...parsed,
      providerId: `byok:${service.id}`,
      providerLabel: service.name || "OCR.Space",
      languageCode: langHint || "eng",
      imageWidth: safeW,
      imageHeight: safeH,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      engineKind: "ocr-space",
    };
  }

  if (fmt === "mistral-ocr" || fmt === "custom-http") {
    const plain = await runAiOcr(service, cleanB64, mimeType, langHint, ctx);
    const parsed =
      fmt === "custom-http"
        ? parseMultimodalLlmOcrJson(plain)
        : synthesizeLineBoxesFromPlainText(plain);
    return {
      ...parsed,
      providerId: `byok:${service.id}`,
      providerLabel: service.name || (fmt === "mistral-ocr" ? "Mistral OCR" : "Custom OCR"),
      languageCode: langHint || "auto",
      imageWidth: safeW,
      imageHeight: safeH,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      engineKind: fmt === "mistral-ocr" ? "mistral-ocr" : "ai-vision",
    };
  }

  // Multimodal Vision LLMs: request normalized 0..1000 bounding boxes per line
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

function mimeToExt(mimeType: string): string {
  const low = mimeType.toLowerCase();
  if (low.includes("webm")) return "webm";
  if (low.includes("ogg")) return "ogg";
  if (low.includes("mpeg") || low.includes("mp3")) return "mp3";
  if (low.includes("mp4") || low.includes("m4a")) return "m4a";
  return "wav";
}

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

  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const fmt = service.apiFormat;
  const shortLang = (langCode || "").split(/[-_]/)[0].toLowerCase();

  if (fmt === "openai-whisper") {
    const url = baseUrl.endsWith("/audio/transcriptions")
      ? baseUrl
      : `${baseUrl}/audio/transcriptions`;
    const form = new FormData();
    const ext = mimeToExt(mimeType);
    const blob = new Blob([audioBytes.slice().buffer], { type: mimeType || "audio/wav" });
    form.append("file", blob, `speech.${ext}`);
    form.append("model", service.model || "whisper-1");
    if (shortLang) form.append("language", shortLang);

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

  if (fmt === "deepgram") {
    const endpoint = baseUrl.endsWith("/listen") ? baseUrl : `${baseUrl}/listen`;
    const params = new URLSearchParams();
    if (service.model.trim()) params.set("model", service.model.trim());
    params.set("smart_format", "true");
    if (shortLang) params.set("language", shortLang);
    const url = `${endpoint}?${params.toString()}`;

    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": mimeType || "audio/wav" }),
        body: audioBytes.slice().buffer,
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    return String(
      extractJsonPath(json, "results.channels.0.alternatives.0.transcript") ?? ""
    ).trim();
  }

  if (fmt === "assemblyai") {
    const uploadUrl = `${baseUrl}/upload`;
    const authHeaders = buildAuthHeaders({
      ...service,
      authMode: service.authMode === "none" ? "none" : "header-custom",
      authHeaderName: service.authHeaderName || "Authorization",
    });
    const upResp = await fetchWithTimeout(
      uploadUrl,
      {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/octet-stream" },
        body: audioBytes.slice().buffer,
      },
      timeoutMs,
      ctx
    );
    const upRaw = await upResp.text();
    if (!upResp.ok) throw new Error(formatHttpError(upResp.status, upRaw));
    const uploadJson = JSON.parse(upRaw) as Record<string, unknown>;
    const audioUrl = String(uploadJson.upload_url ?? "");
    if (!audioUrl) {
      throw new Error(
        translateNow(
          "ui_errors.ai_assemblyai_no_upload_url",
          undefined,
          "AssemblyAI não retornou upload_url."
        )
      );
    }

    const createResp = await fetchWithTimeout(
      `${baseUrl}/transcript`,
      {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          audio_url: audioUrl,
          ...(shortLang ? { language_code: shortLang } : {}),
        }),
      },
      timeoutMs,
      ctx
    );
    const createRaw = await createResp.text();
    if (!createResp.ok) throw new Error(formatHttpError(createResp.status, createRaw));
    const created = JSON.parse(createRaw) as Record<string, unknown>;
    if (created.status === "completed") {
      return String(created.text ?? "").trim();
    }
    const transcriptId = String(created.id ?? "");
    if (!transcriptId) {
      throw new Error(
        translateNow(
          "ui_errors.ai_assemblyai_no_transcript_id",
          undefined,
          "AssemblyAI não retornou ID da transcrição."
        )
      );
    }

    const pollDeadline = Date.now() + timeoutMs;
    while (Date.now() < pollDeadline) {
      const pollResp = await fetchWithTimeout(
        `${baseUrl}/transcript/${encodeURIComponent(transcriptId)}`,
        { method: "GET", headers: authHeaders },
        10000,
        ctx
      );
      const pollRaw = await pollResp.text();
      if (!pollResp.ok) throw new Error(formatHttpError(pollResp.status, pollRaw));
      const polled = JSON.parse(pollRaw) as Record<string, unknown>;
      if (polled.status === "completed") return String(polled.text ?? "").trim();
      if (polled.status === "error") {
        throw new Error(
          String(
            polled.error ??
              translateNow(
                "ui_errors.ai_assemblyai_error",
                undefined,
                "Erro na transcrição AssemblyAI."
              )
          )
        );
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(
      translateNow(
        "ui_errors.ai_assemblyai_timeout",
        undefined,
        "Tempo limite aguardando transcrição do AssemblyAI."
      )
    );
  }

  if (fmt === "gemini-audio") {
    const model = encodeURIComponent(service.model || "gemini-2.5-flash");
    const rawEndpoint = baseUrl.includes(":generateContent")
      ? baseUrl
      : `${baseUrl}/models/${model}:generateContent`;
    const url = appendQueryKeyIfNeeded(rawEndpoint, service, "key");
    const audioB64 = bytesToBase64(audioBytes);
    const prompt =
      service.systemPrompt?.trim() ||
      `Transcribe the spoken audio accurately${langCode ? ` (language: ${langCode})` : ""}. Return ONLY the transcribed text without commentary.`;

    const resp = await fetchWithTimeout(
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
                { inline_data: { mime_type: mimeType || "audio/wav", data: audioB64 } },
              ],
            },
          ],
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const respParts = extractJsonPath(json, "candidates.0.content.parts");
    const text = Array.isArray(respParts)
      ? respParts
          .map((p) => (p && typeof p === "object" && "text" in p ? String((p as Record<string, unknown>).text) : ""))
          .join("")
          .trim()
      : "";
    return text;
  }

  if (fmt === "elevenlabs-stt") {
    const url = baseUrl.endsWith("/speech-to-text") ? baseUrl : `${baseUrl}/speech-to-text`;
    const form = new FormData();
    const ext = mimeToExt(mimeType);
    const blob = new Blob([audioBytes.slice().buffer], { type: mimeType || "audio/wav" });
    form.append("file", blob, `speech.${ext}`);
    form.append("model_id", service.model || "scribe_v1");
    if (shortLang) form.append("language_code", shortLang);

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
    const json = JSON.parse(raw) as Record<string, unknown>;
    return String(json.text ?? "").trim();
  }

  if (fmt === "azure-speech-stt") {
    const language = langCode || "en-US";
    const url = baseUrl.includes("/speech/recognition/")
      ? baseUrl
      : `${baseUrl}/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(language)}`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": mimeType || "audio/wav" }),
        body: audioBytes.slice().buffer,
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    return String(json.DisplayText ?? extractJsonPath(json, "NBest.0.Display") ?? "").trim();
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

  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const fmt = service.apiFormat;
  const baseSpeed = service.speechSpeed ?? 1.0;
  const effectiveSpeed = slower ? Math.max(0.5, Number((baseSpeed * 0.78).toFixed(2))) : baseSpeed;

  if (fmt === "openai-tts") {
    const url = baseUrl.endsWith("/audio/speech") ? baseUrl : `${baseUrl}/audio/speech`;
    const audioFmt = service.audioFormat || "mp3";
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          model: service.model || "gpt-4o-mini-tts",
          input: cleanText,
          voice: service.voice?.trim() || "alloy",
          response_format: audioFmt,
          speed: effectiveSpeed,
        }),
      },
      timeoutMs,
      ctx
    );
    if (!resp.ok) {
      throw new Error(formatHttpError(resp.status, await resp.text()));
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    const mime = resp.headers.get("content-type") || (audioFmt === "wav" ? "audio/wav" : "audio/mpeg");
    return { audioBytes: buf, mimeType: mime };
  }

  if (fmt === "elevenlabs-tts") {
    const voiceId = encodeURIComponent(service.voice?.trim() || "21m00Tcm4TlvDq8ikWAM");
    const url = baseUrl.includes("/text-to-speech/")
      ? baseUrl
      : `${baseUrl}/text-to-speech/${voiceId}`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, {
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        }),
        body: JSON.stringify({
          text: cleanText,
          model_id: service.model || "eleven_multilingual_v2",
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
      },
      timeoutMs,
      ctx
    );
    if (!resp.ok) throw new Error(formatHttpError(resp.status, await resp.text()));
    return {
      audioBytes: new Uint8Array(await resp.arrayBuffer()),
      mimeType: resp.headers.get("content-type") || "audio/mpeg",
    };
  }

  if (fmt === "gemini-tts") {
    const model = encodeURIComponent(service.model || "gemini-2.5-flash-preview-tts");
    const rawEndpoint = baseUrl.includes(":generateContent")
      ? baseUrl
      : `${baseUrl}/models/${model}:generateContent`;
    const url = appendQueryKeyIfNeeded(rawEndpoint, service, "key");
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: cleanText }] }],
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
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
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

  if (fmt === "google-cloud-tts") {
    const endpoint = baseUrl.endsWith("/text:synthesize") ? baseUrl : `${baseUrl}/text:synthesize`;
    const url = appendQueryKeyIfNeeded(endpoint, service, "key");
    const voiceName = service.voice?.trim() || "";
    const lang = langCode || (voiceName ? voiceName.split("-").slice(0, 2).join("-") : "en-US");
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          input: { text: cleanText },
          voice: {
            languageCode: lang,
            ...(voiceName ? { name: voiceName } : {}),
          },
          audioConfig: {
            audioEncoding: "MP3",
            speakingRate: effectiveSpeed,
          },
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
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

  if (fmt === "azure-speech-tts") {
    const url = baseUrl.includes("/cognitiveservices/v1")
      ? baseUrl
      : `${baseUrl}/cognitiveservices/v1`;
    const voice = service.voice?.trim() || "en-US-JennyNeural";
    const xmlLang = langCode || voice.split("-").slice(0, 2).join("-") || "en-US";
    const ratePct = Math.round((effectiveSpeed - 1) * 100);
    const rateStr = `${ratePct >= 0 ? "+" : ""}${ratePct}%`;
    const ssml = `<speak version='1.0' xml:lang='${htmlEscape(xmlLang)}'><voice name='${htmlEscape(voice)}'><prosody rate='${rateStr}'>${htmlEscape(cleanText)}</prosody></voice></speak>`;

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

  if (fmt === "cartesia-tts") {
    const url = baseUrl.endsWith("/tts/bytes") ? baseUrl : `${baseUrl}/tts/bytes`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, {
          "Content-Type": "application/json",
          "Cartesia-Version": service.apiVersion?.trim() || "2024-06-10",
        }),
        body: JSON.stringify({
          model_id: service.model || "sonic-2",
          transcript: cleanText,
          voice: { mode: "id", id: service.voice?.trim() || "" },
          output_format: { container: "wav", encoding: "pcm_s16le", sample_rate: 24000 },
        }),
      },
      timeoutMs,
      ctx
    );
    if (!resp.ok) throw new Error(formatHttpError(resp.status, await resp.text()));
    return {
      audioBytes: new Uint8Array(await resp.arrayBuffer()),
      mimeType: "audio/wav",
    };
  }

  if (fmt === "custom-http") {
    const cfg = service.customHttp;
    if (!cfg) {
      throw new Error(
        translateNow(
          "ui_errors.ai_custom_http_tts_missing",
          undefined,
          "Configuração Custom HTTP ausente para TTS."
        )
      );
    }
    const method = cfg.method || "POST";
    const vars = {
      text: cleanText,
      voice: service.voice ?? "",
      language: langCode,
      model: service.model,
      speed: String(effectiveSpeed),
    };
    const resolvedUrl = appendQueryKeyIfNeeded(
      baseUrl.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, k: string) =>
        encodeURIComponent(vars[k as keyof typeof vars] ?? "")
      ),
      service
    );
    const headers = buildAuthHeaders(
      service,
      method === "POST" ? { "Content-Type": cfg.contentType || "application/json" } : undefined
    );
    const body = method === "POST" ? renderJsonTemplate(cfg.bodyTemplate || "{}", vars) : undefined;
    const resp = await fetchWithTimeout(resolvedUrl, { method, headers, body }, timeoutMs, ctx);
    if (!resp.ok) throw new Error(formatHttpError(resp.status, await resp.text()));

    if (cfg.responseType === "json-audio-base64") {
      const json = JSON.parse(await resp.text()) as unknown;
      const b64 = String(extractJsonPath(json, cfg.responsePath || "") ?? "");
      if (!b64) {
        throw new Error(
          translateNow(
            "ui_errors.ai_custom_http_tts_no_b64",
            undefined,
            "Campo base64 de áudio não encontrado na resposta JSON."
          )
        );
      }
      return { audioBytes: base64ToBytes(b64), mimeType: "audio/mpeg" };
    }
    return {
      audioBytes: new Uint8Array(await resp.arrayBuffer()),
      mimeType: resp.headers.get("content-type") || "audio/mpeg",
    };
  }

  throw new Error(
    translateNow("ui_errors.ai_unsupported_tts_format", { fmt }, "Formato TTS não suportado: {fmt}")
  );
}

/* -------------------------------------------------------------------------- */
/*  6. LIVE CONNECTION TEST & MODEL DISCOVERY                                 */
/* -------------------------------------------------------------------------- */

export async function fetchAiModels(
  service: AiServiceConfig,
  ctx?: RequestContext
): Promise<string[]> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = Math.min(service.timeoutMs ?? 15000, 15000);
  const fmt = service.apiFormat;

  if (fmt === "ollama") {
    const resp = await fetchWithTimeout(
      `${baseUrl}/api/tags`,
      { method: "GET", headers: buildAuthHeaders(service) },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const models = Array.isArray(json.models) ? json.models : [];
    return models
      .map((m) => (m && typeof m === "object" ? String((m as Record<string, unknown>).name ?? "") : ""))
      .filter(Boolean);
  }

  if (fmt === "gemini" || fmt === "gemini-search" || fmt === "gemini-audio" || fmt === "gemini-tts") {
    const url = appendQueryKeyIfNeeded(`${baseUrl}/models`, service, "key");
    const resp = await fetchWithTimeout(
      url,
      { method: "GET", headers: buildAuthHeaders(service) },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const models = Array.isArray(json.models) ? json.models : [];
    return models
      .map((m) =>
        m && typeof m === "object"
          ? String((m as Record<string, unknown>).name ?? "").replace(/^models\//, "")
          : ""
      )
      .filter(Boolean);
  }

  if (fmt === "anthropic") {
    const resp = await fetchWithTimeout(
      `${baseUrl}/models`,
      {
        method: "GET",
        headers: buildAuthHeaders(service, {
          "anthropic-version": service.apiVersion?.trim() || "2023-06-01",
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const data = Array.isArray(json.data) ? json.data : [];
    return data
      .map((m) => (m && typeof m === "object" ? String((m as Record<string, unknown>).id ?? "") : ""))
      .filter(Boolean);
  }

  // OpenAI-compatible `/models`
  const modelsUrl = baseUrl.endsWith("/models") ? baseUrl : `${baseUrl}/models`;
  const resp = await fetchWithTimeout(
    modelsUrl,
    { method: "GET", headers: buildAuthHeaders(service) },
    timeoutMs,
    ctx
  );
  const raw = await resp.text();
  if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
  const json = JSON.parse(raw) as Record<string, unknown>;
  const data = Array.isArray(json.data) ? json.data : [];
  return data
    .map((m) => (m && typeof m === "object" ? String((m as Record<string, unknown>).id ?? "") : ""))
    .filter(Boolean)
    .sort();
}

export async function testAiService(
  service: AiServiceConfig,
  ctx?: RequestContext
): Promise<AiTestResult> {
  const start = Date.now();
  try {
    if (service.capability === "translation") {
      const sample = await runAiTranslation(service, "Hello", "English", "Portuguese", ctx);
      return {
        ok: true,
        statusCode: 200,
        latencyMs: Date.now() - start,
        message: translateNow(
          "ui_errors.ai_test_conn_ok",
          undefined,
          "Conexão validada com sucesso."
        ),
        detail: translateNow(
          "ui_errors.ai_test_response_sample",
          { sample: sample.slice(0, 80) },
          'Resposta: "{sample}"'
        ),
      };
    }

    if (service.capability === "web_search") {
      const res = await runAiWebSearch(service, "Hibi", "Portuguese", ctx);
      return {
        ok: true,
        statusCode: 200,
        latencyMs: Date.now() - start,
        message: translateNow(
          "ui_errors.ai_test_search_ok",
          undefined,
          "Pesquisa/Dicionário validado com sucesso."
        ),
        detail:
          res.sources.length > 0
            ? translateNow(
                "ui_errors.ai_test_sources_returned",
                { count: res.sources.length },
                "{count} fontes retornadas."
              )
            : res.answer.slice(0, 80),
      };
    }

    if (service.capability === "tts") {
      const res = await runAiTts(service, "Hi", "en-US", false, ctx);
      return {
        ok: true,
        statusCode: 200,
        latencyMs: Date.now() - start,
        message: translateNow(
          "ui_errors.ai_test_tts_ok",
          undefined,
          "Áudio sintetizado com sucesso."
        ),
        detail: `${res.audioBytes.byteLength} bytes (${res.mimeType})`,
      };
    }

    if (service.capability === "ocr") {
      // 1x1 transparent PNG pixel for lightweight vision endpoint check
      const tinyPng =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
      await runAiOcr(service, tinyPng, "image/png", "eng", ctx);
      return {
        ok: true,
        statusCode: 200,
        latencyMs: Date.now() - start,
        message: translateNow(
          "ui_errors.ai_test_ocr_ok",
          undefined,
          "Endpoint de Visão / OCR respondeu corretamente."
        ),
      };
    }

    // STT: synthesize a minimal 0.1s silent WAV buffer to test real STT transcription endpoint
    const silentPcm = new Uint8Array(3200);
    const silentWav = pcm16ToWav(silentPcm, 16000, 1);
    await runAiStt(service, silentWav, "audio/wav", "en-US", ctx);
    return {
      ok: true,
      statusCode: 200,
      latencyMs: Date.now() - start,
      message: translateNow(
        "ui_errors.ai_test_stt_ok",
        undefined,
        "Endpoint de Voz (STT) respondeu corretamente."
      ),
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const codeMatch = msg.match(/\((\d{3})\)|HTTP (\d{3})/);
    const statusCode =
      err instanceof ResilientHttpError
        ? err.statusCode
        : codeMatch
          ? Number(codeMatch[1] || codeMatch[2])
          : null;
    return {
      ok: false,
      statusCode,
      latencyMs: Date.now() - start,
      message: msg,
      attempts: err instanceof ResilientHttpError ? err.attempts : 1,
      retryAfterMs: err instanceof ResilientHttpError ? err.retryAfterMs : null,
    };
  }
}

/**
 * Lightweight zero-token health probe for any BYOK AI service.
 * Verifies connectivity, latency, HTTP auth status, RFC 9110 Retry-After cooldown,
 * and updates the shared circuit breaker state.
 */
export async function probeAiServiceHealth(
  service: AiServiceConfig,
  ctx?: RequestContext & { allowLoopback?: boolean }
): Promise<ServiceHealthReport> {
  const serviceKey = `ai:${service.id}`;
  const breaker = ctx?.circuitBreaker ?? sharedCircuitBreaker;
  const checkedAt = new Date().toISOString();
  const started = Date.now();

  const urlCheck = validateProbeUrl(service.baseUrl, {
    allowLoopback: ctx?.allowLoopback ?? true,
  });
  if (!urlCheck.ok) {
    const prevSnap = breaker.getSnapshot(serviceKey);
    return {
      serviceKey,
      serviceId: service.numericId,
      aiServiceId: service.id,
      label: service.name,
      kind: "ai",
      status: "unhealthy",
      latencyMs: null,
      httpStatus: null,
      checkedAt,
      lastSuccessAt:
        prevSnap && prevSnap.lastSuccessAt !== null
          ? new Date(prevSnap.lastSuccessAt).toISOString()
          : null,
      consecutiveFailures: 1,
      retryAfterMs: null,
      retryAfterUntil: null,
      circuitState: prevSnap?.state ?? "closed",
      attempts: 0,
      message: urlCheck.reason,
    };
  }

  const probe = buildAiHealthProbe(service);
  const probeFallbackMs = Math.min(service.timeoutMs ?? 8000, 8000);
  const resolvedProbeTimeout = resolveTimeoutForUrl(
    probe.url,
    ctx?.resilience?.hostTimeouts,
    probeFallbackMs
  );
  const timeoutMs = Math.min(resolvedProbeTimeout.timeoutMs, 15_000);
  const probeHostRules = resolvedProbeTimeout.matchedRule
    ? [{ ...resolvedProbeTimeout.matchedRule, timeoutMs }]
    : [];

  try {
    const res = await resilientFetch(
      probe.url,
      {
        method: probe.method,
        headers: probe.headers,
      },
      {
        fetchImpl: getFetch(ctx),
        signal: ctx?.signal,
        policy: {
          ...(ctx?.resilience ?? {}),
          timeoutMs,
          hostTimeouts: probeHostRules,
          maxRetries: Math.min(ctx?.resilience?.maxRetries ?? 1, 1),
          circuitBreakerEnabled: ctx?.resilience?.circuitBreakerEnabled ?? true,
        },
        circuitKey: serviceKey,
        circuitBreaker: breaker,
      }
    );

    const latencyMs = Math.max(1, Date.now() - started);
    const status = res.response.status;
    const retryAfterMs = extractRetryAfterMs(res.response.headers);
    const accepted = res.response.ok || probe.acceptedStatuses.includes(status);

    // Drain body cleanly to keep connections healthy
    try {
      await res.response.body?.cancel();
    } catch {
      // ignore
    }

    if (accepted) {
      breaker.recordSuccess(serviceKey, status);
    } else if (status === 429 || status >= 500) {
      breaker.recordFailure(serviceKey, {
        errorMessage: `HTTP ${status}`,
        statusCode: status,
        retryAfterMs,
        threshold: 3,
        cooldownMs: 25_000,
      });
    }

    const snap = breaker.getSnapshot(serviceKey);
    const healthStatus = evaluateHealthStatus({
      ok: accepted,
      latencyMs,
      httpStatus: status,
      retryAfterMs,
      circuitState: snap?.state ?? "closed",
      consecutiveFailures: snap?.consecutiveFailures ?? 0,
    });

    let message = `${probe.probeLabel} · HTTP ${status}`;
    if (status === 401 || status === 403) {
      message = translateNow(
        "ui_errors.ai_health_auth_rejected",
        { status },
        "Autenticação rejeitada (HTTP {status}) — verifique sua API Key"
      );
    } else if (status === 429) {
      const waitSec = retryAfterMs !== null ? ` (Retry-After ${Math.ceil(retryAfterMs / 1000)}s)` : "";
      message = translateNow(
        "ui_errors.ai_health_rate_limited",
        { wait: waitSec },
        "Rate limit ativo (HTTP 429){wait}"
      );
    } else if (accepted) {
      message = translateNow(
        "ui_errors.ai_health_online",
        { probe: probe.probeLabel },
        "Online ({probe})"
      );
    }

    return {
      serviceKey,
      serviceId: service.numericId,
      aiServiceId: service.id,
      label: service.name,
      kind: "ai",
      status: healthStatus,
      latencyMs,
      httpStatus: status,
      checkedAt,
      lastSuccessAt: snap?.lastSuccessAt ? new Date(snap.lastSuccessAt).toISOString() : accepted ? checkedAt : null,
      consecutiveFailures: snap?.consecutiveFailures ?? (accepted ? 0 : 1),
      retryAfterMs,
      retryAfterUntil: snap?.retryAfterUntil ?? (retryAfterMs ? Date.now() + retryAfterMs : null),
      circuitState: snap?.state ?? "closed",
      attempts: res.attempts,
      message,
      detail: service.model ? `${service.provider} · ${service.model}` : service.provider,
    };
  } catch (err: unknown) {
    const latencyMs = Math.max(1, Date.now() - started);
    const snap = breaker.getSnapshot(serviceKey);
    const statusCode = err instanceof ResilientHttpError ? err.statusCode : null;
    const retryAfterMs = err instanceof ResilientHttpError ? err.retryAfterMs : null;
    const circuitState = snap?.state ?? (err instanceof ResilientHttpError && err.circuitOpen ? "open" : "closed");
    const healthStatus = evaluateHealthStatus({
      ok: false,
      latencyMs,
      httpStatus: statusCode,
      retryAfterMs,
      circuitState,
      consecutiveFailures: snap?.consecutiveFailures ?? 1,
    });

    return {
      serviceKey,
      serviceId: service.numericId,
      aiServiceId: service.id,
      label: service.name,
      kind: "ai",
      status: healthStatus,
      latencyMs,
      httpStatus: statusCode,
      checkedAt,
      lastSuccessAt: snap?.lastSuccessAt ? new Date(snap.lastSuccessAt).toISOString() : null,
      consecutiveFailures: snap?.consecutiveFailures ?? 1,
      retryAfterMs,
      retryAfterUntil: snap?.retryAfterUntil ?? (retryAfterMs ? Date.now() + retryAfterMs : null),
      circuitState,
      attempts: err instanceof ResilientHttpError ? err.attempts : 1,
      message: err instanceof Error ? err.message : String(err),
      detail: service.model ? `${service.provider} · ${service.model}` : service.provider,
    };
  }
}
