/**
 * Hibi MyMemory Translation Engine (Service #32)
 *
 * Complete, production-grade MyMemory REST API client (`https://api.mymemory.translated.net/get`):
 *  - Accurate BCP-47/RFC-3066 language normalization for all 75 Hibi languages
 *    (including `cmn-Hans-CN` -> `zh-CN`, `cmn-Hant-TW` -> `zh-TW`, `auto` -> `Autodetect`).
 *  - UTF-8 byte-aware sentence/paragraph chunker staying strictly under MyMemory's
 *    hard 500-byte `q` limit while preserving exact newlines and paragraph formatting.
 *  - Clean HTML entity decoding and alternative translation extraction from `matches[]`.
 *  - Explicit daily quota (`quotaFinished` / HTTP 429 / `MYMEMORY WARNING`) detection
 *    with RequestPacer cooldown penalization and optional `de=<email>` 10x quota boost
 *    (50,000 chars/day free vs 5,000 chars/day anonymous).
 */

import {
  ResilientHttpError,
  extractRetryAfterMs,
  resilientFetch,
  sharedCircuitBreaker,
} from "../../src/lib/resilience/retryPolicy";
import type { ResiliencePolicyConfig } from "../../src/lib/resilience/resilienceConfig";
import {
  evaluateHealthStatus,
  type ServiceHealthReport,
} from "../../src/lib/resilience/healthCheck";
import { sharedRequestPacer } from "../../src/lib/resilience/requestPacer";

export const MYMEMORY_SERVICE_ID = 32;
export const MYMEMORY_API_ENDPOINT = "https://api.mymemory.translated.net/get";
export const MYMEMORY_MAX_CHUNK_BYTES = 460;
const MYMEMORY_DEFAULT_UA = "HibiTranslator/1.0 (+https://hibi.app)";

export interface MyMemoryChunk {
  kind: "text" | "separator";
  value: string;
}

export interface MyMemoryTranslateParams {
  text: string;
  sourceLang: string;
  targetLang: string;
  /** Optional valid email (`de=`) unlocking 50,000 free chars/day instead of 5,000/day. */
  email?: string;
  /** Optional custom fetch implementation (for unit tests). */
  fetchImpl?: typeof fetch;
  resilience?: Partial<ResiliencePolicyConfig>;
  signal?: AbortSignal;
}

export interface MyMemoryTranslateResult {
  translation: string;
  detectedSourceLang: string;
  matchQuality: number | null;
  alternatives: string[];
  chunksProcessed: number;
  usedEmailQuota: boolean;
}

const MYMEMORY_LANG_OVERRIDES: Readonly<Record<string, string>> = {
  "": "Autodetect",
  auto: "Autodetect",
  autodetect: "Autodetect",
  "cmn-hans-cn": "zh-CN",
  "cmn-hant-tw": "zh-TW",
  "zh-hans": "zh-CN",
  "zh-hant": "zh-TW",
  "zh-cn": "zh-CN",
  "zh-tw": "zh-TW",
  "zh-hk": "zh-HK",
  zh: "zh-CN",
  "fil-ph": "tl-PH",
  fil: "tl-PH",
  "nb-no": "nb-NO",
  no: "nb-NO",
  iw: "he-IL",
  he: "he-IL",
  "he-il": "he-IL",
  "pt-br": "pt-BR",
  "pt-pt": "pt-PT",
  pt: "pt-BR",
  "en-us": "en-US",
  "en-gb": "en-GB",
  en: "en-US",
  "es-es": "es-ES",
  es: "es-ES",
  "fr-fr": "fr-FR",
  fr: "fr-FR",
  "de-de": "de-DE",
  de: "de-DE",
  "it-it": "it-IT",
  it: "it-IT",
  "ja-jp": "ja-JP",
  ja: "ja-JP",
  "ko-kr": "ko-KR",
  ko: "ko-KR",
  "ru-ru": "ru-RU",
  ru: "ru-RU",
  "ar-eg": "ar-SA",
  ar: "ar-SA",
  "uk-ua": "uk-UA",
  uk: "uk-UA",
  "pl-pl": "pl-PL",
  pl: "pl-PL",
  "nl-nl": "nl-NL",
  nl: "nl-NL",
  "sv-se": "sv-SE",
  sv: "sv-SE",
  "tr-tr": "tr-TR",
  tr: "tr-TR",
  "vi-vn": "vi-VN",
  vi: "vi-VN",
  "id-id": "id-ID",
  id: "id-ID",
  "hi-in": "hi-IN",
  hi: "hi-IN",
  "th-th": "th-TH",
  th: "th-TH",
  "cs-cz": "cs-CZ",
  cs: "cs-CZ",
  "el-gr": "el-GR",
  el: "el-GR",
  "ro-ro": "ro-RO",
  ro: "ro-RO",
  "hu-hu": "hu-HU",
  hu: "hu-HU",
  "fi-fi": "fi-FI",
  fi: "fi-FI",
  "da-dk": "da-DK",
  da: "da-DK",
  "sk-sk": "sk-SK",
  sk: "sk-SK",
  "sl-si": "sl-SI",
  sl: "sl-SI",
  "bg-bg": "bg-BG",
  bg: "bg-BG",
  "hr-hr": "hr-HR",
  hr: "hr-HR",
  "sr-rs": "sr-RS",
  sr: "sr-RS",
  "ca-es": "ca-ES",
  ca: "ca-ES",
  "fa-ir": "fa-IR",
  fa: "fa-IR",
  "ur-pk": "ur-PK",
  ur: "ur-PK",
  "bn-bd": "bn-BD",
  bn: "bn-BD",
  "ta-in": "ta-IN",
  ta: "ta-IN",
  "te-in": "te-IN",
  te: "te-IN",
  "ms-my": "ms-MY",
  ms: "ms-MY",
  sw: "sw-SZ",
};

/**
 * Normalizes any Hibi/ISO/BCP-47 language code into a valid MyMemory `langpair` code.
 */
export function normalizeMyMemoryLangCode(raw: string, allowAuto = false): string {
  const clean = (raw ?? "").trim().replace(/_/g, "-");
  const lower = clean.toLowerCase();
  if (!lower || lower === "auto" || lower === "autodetect") {
    return allowAuto ? "Autodetect" : "en-US";
  }
  const direct = MYMEMORY_LANG_OVERRIDES[lower];
  if (direct) return direct;

  // Preserve valid BCP-47 `xx-YY` tags as canonical casing
  const regionMatch = /^([a-z]{2,3})-([a-z]{2})$/i.exec(clean);
  if (regionMatch) {
    return `${regionMatch[1].toLowerCase()}-${regionMatch[2].toUpperCase()}`;
  }
  const base = lower.split("-")[0];
  if (MYMEMORY_LANG_OVERRIDES[base]) {
    return MYMEMORY_LANG_OVERRIDES[base];
  }
  if (/^[a-z]{2,3}$/.test(base)) {
    return base;
  }
  return allowAuto ? "Autodetect" : "en-US";
}

/**
 * Validates an optional MyMemory contact email (`de=` parameter).
 * Returns sanitized email or `undefined` if empty/invalid.
 */
export function validateMyMemoryEmail(raw?: string): string | undefined {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed.length > 254) return undefined;
  if (/[\r\n\s<>()[\]\\,;:]/.test(trimmed)) return undefined;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) return undefined;
  return trimmed;
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  aacute: "á",
  Aacute: "Á",
  agrave: "à",
  Agrave: "À",
  acirc: "â",
  Acirc: "Â",
  atilde: "ã",
  Atilde: "Ã",
  auml: "ä",
  Auml: "Ä",
  eacute: "é",
  Eacute: "É",
  egrave: "è",
  Egrave: "È",
  ecirc: "ê",
  Ecirc: "Ê",
  iacute: "í",
  Iacute: "Í",
  oacute: "ó",
  Oacute: "Ó",
  ocirc: "ô",
  Ocirc: "Ô",
  otilde: "õ",
  Otilde: "Õ",
  ouml: "ö",
  Ouml: "Ö",
  uacute: "ú",
  Uacute: "Ú",
  uuml: "ü",
  Uuml: "Ü",
  ccedil: "ç",
  Ccedil: "Ç",
  ntilde: "ñ",
  Ntilde: "Ñ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  laquo: "«",
  raquo: "»",
};

/**
 * Decodes HTML entities occasionally returned by MyMemory TM entries (`&#39;`, `&quot;`, `&aacute;`, etc.).
 */
export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const cp = Number.parseInt(body.slice(2), 16);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return full;
        }
      }
      return full;
    }
    if (body.startsWith("#")) {
      const cp = Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return full;
        }
      }
      return full;
    }
    const mapped = NAMED_HTML_ENTITIES[body] ?? NAMED_HTML_ENTITIES[body.toLowerCase()];
    return mapped ?? full;
  });
}

function utf8ByteLength(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

function splitOversizedSegmentByUtf8Bytes(segment: string, maxBytes: number): string[] {
  if (utf8ByteLength(segment) <= maxBytes) return [segment];

  const out: string[] = [];
  // First try splitting on sentence boundaries
  const sentenceParts = segment.split(/(?<=[.!?。！？;；])\s+/);
  let current = "";

  const flush = () => {
    if (current) {
      out.push(current);
      current = "";
    }
  };

  const pushOversizedWord = (word: string) => {
    let piece = "";
    for (const ch of Array.from(word)) {
      if (piece && utf8ByteLength(piece + ch) > maxBytes) {
        out.push(piece);
        piece = ch;
      } else {
        piece += ch;
      }
    }
    if (piece) out.push(piece);
  };

  const pushSentence = (sent: string) => {
    if (utf8ByteLength(sent) <= maxBytes) {
      const candidate = current ? `${current} ${sent}` : sent;
      if (utf8ByteLength(candidate) <= maxBytes) {
        current = candidate;
      } else {
        flush();
        current = sent;
      }
      return;
    }

    flush();
    // Split oversized sentence on whitespace word boundaries
    const words = sent.split(/\s+/).filter(Boolean);
    for (const w of words) {
      if (utf8ByteLength(w) > maxBytes) {
        flush();
        pushOversizedWord(w);
        continue;
      }
      const candidate = current ? `${current} ${w}` : w;
      if (utf8ByteLength(candidate) <= maxBytes) {
        current = candidate;
      } else {
        flush();
        current = w;
      }
    }
    flush();
  };

  for (const part of sentenceParts) {
    if (!part) continue;
    pushSentence(part);
  }
  flush();
  return out;
}

/**
 * Splits arbitrary text into UTF-8 byte-bounded chunks (`<= maxBytes`, default 460 B)
 * while preserving exact line breaks and paragraph spacing as separator tokens.
 */
export function splitTextIntoMyMemoryChunks(
  text: string,
  maxBytes: number = MYMEMORY_MAX_CHUNK_BYTES
): MyMemoryChunk[] {
  const safeMax = Math.max(64, Math.min(490, Math.floor(maxBytes)));
  const normalized = (text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.trim()) return [];

  const chunks: MyMemoryChunk[] = [];
  // Keep explicit newline separators intact so multi-line layout is preserved verbatim
  const parts = normalized.split(/(\n+)/);
  for (const part of parts) {
    if (!part) continue;
    if (/^\n+$/.test(part)) {
      chunks.push({ kind: "separator", value: part });
      continue;
    }
    if (!part.trim()) {
      chunks.push({ kind: "separator", value: part });
      continue;
    }
    const leadMatch = /^([ \t]+)/.exec(part);
    const trailMatch = /([ \t]+)$/.exec(part);
    const lead = leadMatch ? leadMatch[1] : "";
    const trail = trailMatch ? trailMatch[1] : "";
    const core = part.slice(lead.length, part.length - trail.length);

    if (lead) chunks.push({ kind: "separator", value: lead });
    const subParts = splitOversizedSegmentByUtf8Bytes(core, safeMax);
    subParts.forEach((sp, idx) => {
      if (idx > 0) chunks.push({ kind: "separator", value: " " });
      chunks.push({ kind: "text", value: sp });
    });
    if (trail) chunks.push({ kind: "separator", value: trail });
  }
  return chunks;
}

interface RawMyMemoryMatch {
  translation?: unknown;
  match?: unknown;
  quality?: unknown;
  segment?: unknown;
  target?: unknown;
}

interface RawMyMemoryPayload {
  responseStatus?: unknown;
  responseDetails?: unknown;
  quotaFinished?: unknown;
  responseData?: {
    translatedText?: unknown;
    match?: unknown;
    detectedLanguage?: unknown;
  } | null;
  matches?: unknown;
}

export interface ParsedMyMemoryResponse {
  translation: string;
  detectedSourceLang: string;
  matchQuality: number | null;
  alternatives: string[];
}

export class MyMemoryApiError extends Error {
  readonly statusCode: number;
  readonly quotaExceeded: boolean;

  constructor(message: string, statusCode: number, quotaExceeded = false) {
    super(message);
    this.name = "MyMemoryApiError";
    this.statusCode = statusCode;
    this.quotaExceeded = quotaExceeded;
  }
}

export function parseMyMemoryResponse(
  raw: unknown,
  expectedTargetLang?: string
): ParsedMyMemoryResponse {
  if (!raw || typeof raw !== "object") {
    throw new MyMemoryApiError("MyMemory returned an invalid JSON response.", 502);
  }
  const data = raw as RawMyMemoryPayload;
  const status = Number(data.responseStatus ?? 200);
  const details = typeof data.responseDetails === "string" ? data.responseDetails.trim() : "";
  const rawTranslated =
    typeof data.responseData?.translatedText === "string"
      ? decodeHtmlEntities(data.responseData.translatedText).trim()
      : "";

  const quotaHit =
    data.quotaFinished === true ||
    status === 429 ||
    /MYMEMORY WARNING:\s*YOU USED ALL AVAILABLE FREE TRANSLATIONS/i.test(rawTranslated) ||
    /MYMEMORY WARNING:\s*YOU USED ALL AVAILABLE FREE TRANSLATIONS/i.test(details);

  if (quotaHit) {
    throw new MyMemoryApiError(
      "MyMemory free daily quota reached. Configure an optional email in Settings → Services (raises the free limit to 50,000 chars/day) or wait for renewal.",
      429,
      true
    );
  }

  if (status >= 400 || (status !== 200 && !rawTranslated)) {
    const lowerDetails = details.toLowerCase();
    if (lowerDetails.includes("two distinct languages")) {
      throw new MyMemoryApiError(
        "MyMemory requires distinct source and target languages.",
        400
      );
    }
    if (lowerDetails.includes("invalid source language") || lowerDetails.includes("invalid target language")) {
      throw new MyMemoryApiError(
        `MyMemory does not support this language pair (${details || `status ${status}`}).`,
        400
      );
    }
    throw new MyMemoryApiError(
      details ? `MyMemory: ${details}` : `MyMemory returned status ${status}.`,
      status >= 400 ? status : 502
    );
  }

  if (!rawTranslated) {
    throw new MyMemoryApiError("MyMemory returned an empty translation.", 502);
  }

  const detectedSourceLang =
    typeof data.responseData?.detectedLanguage === "string"
      ? data.responseData.detectedLanguage.trim()
      : "";

  const rawMatch = data.responseData?.match;
  const matchQuality =
    typeof rawMatch === "number" && Number.isFinite(rawMatch)
      ? Math.max(0, Math.min(1, rawMatch))
      : null;

  const expectedTargetBase = expectedTargetLang
    ? expectedTargetLang.trim().toLowerCase().split("-")[0]
    : "";
  const alternatives: string[] = [];
  const seen = new Set<string>([rawTranslated.toLowerCase()]);
  if (Array.isArray(data.matches)) {
    const ranked = (data.matches as RawMyMemoryMatch[])
      .filter((m): m is RawMyMemoryMatch => Boolean(m && typeof m === "object"))
      .filter((m) => {
        if (!expectedTargetBase || typeof m.target !== "string" || !m.target.trim()) return true;
        const matchTargetBase = m.target.trim().toLowerCase().split("-")[0];
        return matchTargetBase === expectedTargetBase;
      })
      .map((m) => ({
        text: typeof m.translation === "string" ? decodeHtmlEntities(m.translation).trim() : "",
        match: typeof m.match === "number" && Number.isFinite(m.match) ? m.match : 0,
        quality: Number(m.quality ?? 0) || 0,
      }))
      .filter((m) => m.text.length > 0 && !/MYMEMORY WARNING/i.test(m.text))
      .sort((a, b) => b.match - a.match || b.quality - a.quality);

    for (const item of ranked) {
      const key = item.text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      alternatives.push(item.text);
      if (alternatives.length >= 3) break;
    }
  }

  return {
    translation: rawTranslated,
    detectedSourceLang,
    matchQuality,
    alternatives,
  };
}

/**
 * Translates text using MyMemory REST API with automatic UTF-8 byte-safe chunking,
 * HTML entity decoding, RequestPacer pacing, and circuit breaker protection.
 */
export async function translateWithMyMemory(
  params: MyMemoryTranslateParams
): Promise<MyMemoryTranslateResult> {
  const sourceText = params.text ?? "";
  if (!sourceText.trim()) {
    throw new MyMemoryApiError("Empty text for MyMemory translation.", 400);
  }

  const srcCode = normalizeMyMemoryLangCode(params.sourceLang, true);
  const tgtCode = normalizeMyMemoryLangCode(params.targetLang, false);

  if (srcCode !== "Autodetect" && srcCode.toLowerCase() === tgtCode.toLowerCase()) {
    return {
      translation: sourceText,
      detectedSourceLang: srcCode,
      matchQuality: 1,
      alternatives: [],
      chunksProcessed: 0,
      usedEmailQuota: false,
    };
  }

  const email = validateMyMemoryEmail(params.email ?? process.env.MYMEMORY_EMAIL);
  const chunks = splitTextIntoMyMemoryChunks(sourceText, MYMEMORY_MAX_CHUNK_BYTES);
  const textChunkCount = chunks.filter((c) => c.kind === "text").length;
  const outputParts: string[] = [];
  let detectedSourceLang = srcCode === "Autodetect" ? "" : srcCode;
  let bestMatchQuality: number | null = null;
  let firstAlternatives: string[] = [];
  let processed = 0;

  for (const chunk of chunks) {
    if (chunk.kind === "separator") {
      outputParts.push(chunk.value);
      continue;
    }

    const qs = new URLSearchParams({
      q: chunk.value,
      langpair: `${srcCode}|${tgtCode}`,
      mt: "1",
    });
    if (email) {
      qs.set("de", email);
    }

    const url = `${MYMEMORY_API_ENDPOINT}?${qs.toString()}`;
    const fetched = await resilientFetch(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": MYMEMORY_DEFAULT_UA,
        },
      },
      {
        fetchImpl: params.fetchImpl,
        signal: params.signal,
        circuitKey: `native:${MYMEMORY_SERVICE_ID}`,
        pacerKey: "mymemory",
        policy: {
          timeoutMs: 12_000,
          maxRetries: 2,
          ...(params.resilience ?? {}),
        },
      }
    );

    const resp = fetched.response;
    if (resp.status === 429) {
      const retryAfterMs = extractRetryAfterMs(resp.headers) ?? 60_000;
      sharedRequestPacer.penalize("mymemory", retryAfterMs);
      throw new MyMemoryApiError(
        "MyMemory temporary quota reached (HTTP 429). Configure an optional email in Settings → Services for 50,000 free chars/day or wait.",
        429,
        true
      );
    }

    let rawJson: unknown;
    try {
      rawJson = await resp.json();
    } catch {
      throw new MyMemoryApiError(
        `MyMemory returned a non-JSON response (HTTP ${resp.status}).`,
        resp.status >= 400 ? resp.status : 502
      );
    }

    let parsed: ParsedMyMemoryResponse;
    try {
      parsed = parseMyMemoryResponse(rawJson, tgtCode);
    } catch (err) {
      if (err instanceof MyMemoryApiError && err.quotaExceeded) {
        sharedRequestPacer.penalize("mymemory", 60_000);
      }
      throw err;
    }

    outputParts.push(parsed.translation);
    processed += 1;
    if (!detectedSourceLang && parsed.detectedSourceLang) {
      detectedSourceLang = parsed.detectedSourceLang;
    }
    if (parsed.matchQuality !== null) {
      bestMatchQuality =
        bestMatchQuality === null ? parsed.matchQuality : Math.min(bestMatchQuality, parsed.matchQuality);
    }
    if (textChunkCount === 1 && parsed.alternatives.length > 0) {
      firstAlternatives = parsed.alternatives;
    }
  }

  return {
    translation: outputParts.join(""),
    detectedSourceLang: detectedSourceLang || (srcCode === "Autodetect" ? "" : srcCode),
    matchQuality: bestMatchQuality,
    alternatives: firstAlternatives,
    chunksProcessed: processed,
    usedEmailQuota: Boolean(email),
  };
}

/**
 * Lightweight active health probe for MyMemory API (`native:32`).
 */
export async function probeMyMemoryHealth(
  options: {
    email?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    resilience?: Partial<ResiliencePolicyConfig>;
  } = {}
): Promise<ServiceHealthReport> {
  const serviceKey = `native:${MYMEMORY_SERVICE_ID}`;
  const checkedAt = new Date().toISOString();
  const started = Date.now();
  const email = validateMyMemoryEmail(options.email ?? process.env.MYMEMORY_EMAIL);

  const qs = new URLSearchParams({
    q: "hi",
    langpair: "en-US|pt-BR",
    mt: "1",
  });
  if (email) qs.set("de", email);

  try {
    const fetched = await resilientFetch(
      `${MYMEMORY_API_ENDPOINT}?${qs.toString()}`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": MYMEMORY_DEFAULT_UA,
        },
      },
      {
        fetchImpl: options.fetchImpl,
        circuitKey: serviceKey,
        pacerKey: "mymemory",
        policy: {
          timeoutMs: Math.min(options.timeoutMs ?? 6_000, 10_000),
          maxRetries: 1,
          ...(options.resilience ?? {}),
        },
      }
    );

    const latencyMs = Math.max(1, Date.now() - started);
    const status = fetched.response.status;
    const retryAfterMs = extractRetryAfterMs(fetched.response.headers);
    const json = (await fetched.response.json().catch(() => null)) as RawMyMemoryPayload | null;

    let ok = status >= 200 && status < 300;
    let message = email
      ? "API operational (extended 50k/day quota)"
      : "API operational (default 5k/day quota)";

    if (ok && json) {
      try {
        parseMyMemoryResponse(json);
      } catch (err) {
        ok = false;
        message = err instanceof Error ? err.message : "Invalid MyMemory response";
      }
    } else if (!ok) {
      message = status === 429 ? "Daily quota limit reached (HTTP 429)" : `HTTP ${status}`;
    }

    if (ok) {
      sharedCircuitBreaker.recordSuccess(serviceKey, status);
    } else if (status === 429 || status >= 500) {
      sharedCircuitBreaker.recordFailure(serviceKey, {
        errorMessage: message,
        statusCode: status,
        retryAfterMs,
        threshold: 3,
        cooldownMs: 30_000,
      });
    }

    const snap = sharedCircuitBreaker.getSnapshot(serviceKey);
    return {
      serviceKey,
      serviceId: MYMEMORY_SERVICE_ID,
      label: "MyMemory",
      kind: "native",
      status: evaluateHealthStatus({
        ok,
        latencyMs,
        httpStatus: status,
        retryAfterMs,
        circuitState: snap?.state ?? "closed",
        consecutiveFailures: snap?.consecutiveFailures ?? (ok ? 0 : 1),
      }),
      latencyMs,
      httpStatus: status,
      checkedAt,
      lastSuccessAt: ok ? checkedAt : null,
      consecutiveFailures: snap?.consecutiveFailures ?? (ok ? 0 : 1),
      retryAfterMs,
      retryAfterUntil: snap?.retryAfterUntil ?? (retryAfterMs ? Date.now() + retryAfterMs : null),
      circuitState: snap?.state ?? "closed",
      attempts: fetched.attempts,
      message,
      detail: "api.mymemory.translated.net",
    };
  } catch (err: unknown) {
    const latencyMs = Math.max(1, Date.now() - started);
    const snap = sharedCircuitBreaker.getSnapshot(serviceKey);
    const statusCode = err instanceof ResilientHttpError ? err.statusCode : null;
    const retryAfterMs = err instanceof ResilientHttpError ? err.retryAfterMs : null;
    const circuitState =
      snap?.state ?? (err instanceof ResilientHttpError && err.circuitOpen ? "open" : "closed");
    return {
      serviceKey,
      serviceId: MYMEMORY_SERVICE_ID,
      label: "MyMemory",
      kind: "native",
      status: evaluateHealthStatus({
        ok: false,
        latencyMs,
        httpStatus: statusCode,
        retryAfterMs,
        circuitState,
        consecutiveFailures: snap?.consecutiveFailures ?? 1,
      }),
      latencyMs,
      httpStatus: statusCode,
      checkedAt,
      lastSuccessAt: null,
      consecutiveFailures: snap?.consecutiveFailures ?? 1,
      retryAfterMs,
      retryAfterUntil: snap?.retryAfterUntil ?? (retryAfterMs ? Date.now() + retryAfterMs : null),
      circuitState,
      attempts: err instanceof ResilientHttpError ? err.attempts : 1,
      message: err instanceof Error ? err.message : String(err),
      detail: "api.mymemory.translated.net",
    };
  }
}
