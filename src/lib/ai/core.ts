import type { AiServiceConfig, AiWebSearchSource } from "@/types/ai";
import { isValidHttpUrl } from "@/lib/aiRouting";
import { isProtectedSecret } from "@/lib/secretStorage";
import { resilientFetch } from "@/lib/resilience/retryPolicy";
import type { ResiliencePolicyConfig } from "@/lib/resilience/resilienceConfig";
import { translateNow } from "@/lib/i18n/i18nEngine";
import type { AiContextWindowPair, FetchLike, RequestContext } from "./types";

export function getFetch(ctx?: RequestContext): FetchLike {
  return ctx?.fetchImpl ?? globalThis.fetch.bind(globalThis);
}

export function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function assertValidUrl(url: string): string {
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

export function buildAuthHeaders(
  service: AiServiceConfig,
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const key = service.apiKey.trim();

  if (
    key &&
    !isProtectedSecret(key) &&
    service.authMode !== "none" &&
    service.authMode !== "query-key"
  ) {
    switch (service.authMode) {
      case "bearer":
        headers["Authorization"] = `Bearer ${key}`;
        break;
      case "x-api-key":
        if (
          service.apiFormat === "gemini" ||
          service.apiFormat === "gemini-search" ||
          service.apiFormat === "gemini-audio" ||
          service.apiFormat === "gemini-tts"
        ) {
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

export function appendQueryKeyIfNeeded(
  url: string,
  service: AiServiceConfig,
  paramName = "key"
): string {
  const key = service.apiKey.trim();
  if (!key || isProtectedSecret(key) || service.authMode !== "query-key") return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}${encodeURIComponent(paramName)}=${encodeURIComponent(key)}`;
}

export async function fetchWithTimeout(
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

export async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  ctx?: RequestContext
): Promise<Record<string, unknown>> {
  const resp = await fetchWithTimeout(url, init, timeoutMs, ctx);
  const raw = await resp.text();
  if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
  return JSON.parse(raw) as Record<string, unknown>;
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

export function safeHref(url: string): string {
  return isValidHttpUrl(url) ? htmlEscape(url.trim()) : "#";
}

export function extractDomain(url: string): string {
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

export function mimeToExt(mimeType: string): string {
  const low = mimeType.toLowerCase();
  if (low.includes("webm")) return "webm";
  if (low.includes("ogg")) return "ogg";
  if (low.includes("mpeg") || low.includes("mp3")) return "mp3";
  if (low.includes("mp4") || low.includes("m4a")) return "m4a";
  return "wav";
}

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

export function buildDefaultTranslationSystemPrompt(
  service: AiServiceConfig,
  sourceLangName: string,
  targetLangName: string,
  contextWindow?: readonly AiContextWindowPair[]
): string {
  const baseSystem =
    service.systemPrompt?.trim() ||
    `You are a precise professional translator. Translate the user's text from ${sourceLangName} to ${targetLangName}. Return ONLY the translated text without explanations, quotes, or markdown wrappers. Preserve formatting and line breaks.`;
  return `${baseSystem}${buildReadOnlyContextPromptBlock(contextWindow)}`;
}
