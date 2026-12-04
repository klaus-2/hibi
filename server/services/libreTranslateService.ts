/**
 * Hibi LibreTranslate Engine (Service #33)
 *
 * Full-featured open-source LibreTranslate (Argos Translate) REST v1.6+ client:
 *  - Supports BOTH custom/self-hosted instances (e.g. `http://localhost:5000`, LAN Docker,
 *    or private HTTPS endpoint with optional API key) AND automatic HTTPS public mirror
 *    failover with per-mirror cooldown tracking when no custom URL is configured.
 *  - Privacy invariant: when the user configures a custom URL, requests NEVER fall back
 *    or leak text to public mirrors.
 *  - Strict SSRF & URL guard: blocks cloud metadata IPs (`169.254.169.254`,
 *    `metadata.google.internal`, `100.100.100.200`), embedded credentials, non-HTTP(S)
 *    schemes, and cleartext `http://` on public internet hosts (allowing `http://` only
 *    for loopback / private LAN self-hosted Docker instances).
 *  - Paragraph-preserving chunker (`<= 4,500` chars) to avoid `char_limit` errors on
 *    long texts, native `source: "auto"` detection, `alternatives` extraction with
 *    automatic downgrade for older instances, `/detect`, `/languages`, and health probe.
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

export const LIBRETRANSLATE_SERVICE_ID = 33;
export const LIBRETRANSLATE_MAX_CHUNK_CHARS = 4_500;
export const LIBRETRANSLATE_MAX_BATCH_ITEMS = 12;
export const LIBRETRANSLATE_MAX_BATCH_CHARS = 12_000;
const LIBRETRANSLATE_DEFAULT_UA = "HibiTranslator/1.0 (+https://hibi.app)";
const MIRROR_COOLDOWN_MS = 5 * 60_000;

export const DEFAULT_LIBRETRANSLATE_PUBLIC_MIRRORS: readonly string[] = [
  "https://translate.fedilab.app",
  "https://lt.vern.cc",
  "https://translate.terraprint.co",
  "https://libretranslate.de",
  "https://libretranslate.com",
];

export interface LibreTranslateLanguageItem {
  code: string;
  name: string;
  targets: string[];
}

export interface LibreTranslateChunk {
  kind: "text" | "separator";
  value: string;
}

export interface LibreTranslateTranslateParams {
  text: string;
  sourceLang: string;
  targetLang: string;
  /** Optional custom instance URL (e.g. `http://localhost:5000` or `https://lt.myorg.com`). */
  baseUrl?: string;
  /** Optional API key (required on `libretranslate.com` and key-protected instances). */
  apiKey?: string;
  /** Number of alternative translations to request (0–3). Default: 2. */
  alternatives?: number;
  /** Override mirror list (primarily for unit tests). */
  mirrors?: readonly string[];
  fetchImpl?: typeof fetch;
  resilience?: Partial<ResiliencePolicyConfig>;
  signal?: AbortSignal;
}

export interface LibreTranslateTranslateResult {
  translation: string;
  detectedSourceLang: string;
  confidence: number | null;
  alternatives: string[];
  instanceUrl: string;
  chunksProcessed: number;
}

export interface LibreTranslateDetectResult {
  language: string;
  confidence: number;
  instanceUrl: string;
}

export interface LibreTranslateConnectionTestResult {
  ok: boolean;
  instanceUrl: string;
  latencyMs: number;
  languageCount: number;
  languages: LibreTranslateLanguageItem[];
  message: string;
}

export class LibreTranslateApiError extends Error {
  readonly statusCode: number;
  readonly apiKeyRequired: boolean;
  readonly rateLimited: boolean;
  readonly instanceUrl: string;

  constructor(
    message: string,
    statusCode: number,
    options: { apiKeyRequired?: boolean; rateLimited?: boolean; instanceUrl?: string } = {}
  ) {
    super(message);
    this.name = "LibreTranslateApiError";
    this.statusCode = statusCode;
    this.apiKeyRequired = Boolean(options.apiKeyRequired);
    this.rateLimited = Boolean(options.rateLimited);
    this.instanceUrl = options.instanceUrl ?? "";
  }
}

/* -------------------------------------------------------------------------- */
/*  1. URL Validation (SSRF & Self-Hosted Guard)                              */
/* -------------------------------------------------------------------------- */

const CLOUD_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata",
  "100.100.100.200",
  "169.254.170.2",
]);

function isLoopbackOrPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h === "0.0.0.0") return true;
  if (h.startsWith("127.")) return true;
  if (h.startsWith("10.")) return true;
  if (h.startsWith("192.168.")) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  if (h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa")) return true;
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(h)) return true;
  return false;
}

/**
 * Validates and normalizes a LibreTranslate base URL.
 * - Accepts `https://` for any public or private host (blocking cloud metadata IPs).
 * - Accepts `http://` ONLY for loopback or private LAN self-hosted Docker instances.
 * - Strips accidental trailing `/translate`, `/detect`, `/languages` paths.
 */
export function validateLibreTranslateBaseUrl(
  rawUrl: string
): { ok: true; baseUrl: string; isLocalOrPrivate: boolean } | { ok: false; reason: string } {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) {
    return { ok: false, reason: "URL do servidor LibreTranslate vazia." };
  }
  if (trimmed.length > 512) {
    return { ok: false, reason: "URL do servidor LibreTranslate muito longa." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      reason: "Invalid LibreTranslate URL (use https://... or http://localhost:5000).",
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: "Only http:// (local) or https:// protocols are allowed." };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      reason: "Do not include credentials in the URL; use the dedicated API Key field.",
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || CLOUD_METADATA_HOSTS.has(host) || host.startsWith("169.254.") || host.startsWith("fe80:")) {
    return {
      ok: false,
      reason: "Metadata or link-local address blocked for security (SSRF protection).",
    };
  }

  const isLocal = isLoopbackOrPrivateHost(host);
  if (parsed.protocol === "http:" && !isLocal) {
    return {
      ok: false,
      reason:
        "Public LibreTranslate instances must use HTTPS. Plain HTTP is only allowed for localhost or local networks (Docker).",
    };
  }

  // Strip known endpoint suffixes if user pasted the full `/translate` URL
  let cleanPath = parsed.pathname.replace(/\/+$/, "");
  cleanPath = cleanPath.replace(/\/(translate|detect|languages)$/i, "");
  const normalized = `${parsed.origin}${cleanPath}`.replace(/\/+$/, "");

  return { ok: true, baseUrl: normalized, isLocalOrPrivate: isLocal };
}

/* -------------------------------------------------------------------------- */
/*  2. Language Normalization & Paragraph-Safe Chunking                       */
/* -------------------------------------------------------------------------- */

const LIBRETRANSLATE_LANG_OVERRIDES: Readonly<Record<string, string>> = {
  "": "auto",
  auto: "auto",
  "cmn-hans-cn": "zh",
  "cmn-hant-tw": "zt",
  "zh-hans": "zh",
  "zh-hant": "zt",
  "zh-cn": "zh",
  "zh-tw": "zt",
  "zh-hk": "zt",
  zh: "zh",
  zt: "zt",
  "fil-ph": "tl",
  fil: "tl",
  "nb-no": "nb",
  no: "nb",
  iw: "he",
  "he-il": "he",
  "pt-br": "pt",
  "pt-pt": "pt",
};

/**
 * Normalizes any Hibi/BCP-47 language code to LibreTranslate's ISO-639-1 code (`zh`, `zt`, `pt`, `en`, `auto`, ...).
 */
export function normalizeLibreTranslateLangCode(raw: string, allowAuto = false): string {
  const clean = (raw ?? "").trim().replace(/_/g, "-").toLowerCase();
  if (!clean || clean === "auto" || clean === "autodetect") {
    return allowAuto ? "auto" : "en";
  }
  const direct = LIBRETRANSLATE_LANG_OVERRIDES[clean];
  if (direct) return direct;

  const base = clean.split("-")[0];
  if (LIBRETRANSLATE_LANG_OVERRIDES[base]) {
    return LIBRETRANSLATE_LANG_OVERRIDES[base];
  }
  if (/^[a-z]{2,3}$/.test(base)) {
    return base;
  }
  return allowAuto ? "auto" : "en";
}

/**
 * Splits long texts into chunks (`<= maxChars`, default 4,500) preserving paragraph & line structure.
 */
export function splitTextIntoLibreTranslateChunks(
  text: string,
  maxChars: number = LIBRETRANSLATE_MAX_CHUNK_CHARS
): LibreTranslateChunk[] {
  const safeMax = Math.max(200, Math.min(10_000, Math.floor(maxChars)));
  const normalized = (text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.trim()) return [];
  if (normalized.length <= safeMax) {
    return [{ kind: "text", value: normalized }];
  }

  const chunks: LibreTranslateChunk[] = [];
  const paragraphs = normalized.split(/(\n{2,})/);
  let buffer = "";

  const flushBuffer = () => {
    if (buffer) {
      chunks.push({ kind: "text", value: buffer });
      buffer = "";
    }
  };

  const splitLargeParagraph = (para: string) => {
    const sentences = para.split(/(?<=[.!?。！？\n])\s+/);
    let cur = "";
    for (const s of sentences) {
      if (!s) continue;
      if (s.length > safeMax) {
        if (cur) {
          chunks.push({ kind: "text", value: cur });
          cur = "";
        }
        // Hard-slice extreme unbroken string at codepoint boundaries
        const chars = Array.from(s);
        for (let i = 0; i < chars.length; i += safeMax) {
          if (i > 0) chunks.push({ kind: "separator", value: " " });
          chunks.push({ kind: "text", value: chars.slice(i, i + safeMax).join("") });
        }
        continue;
      }
      const next = cur ? `${cur} ${s}` : s;
      if (next.length <= safeMax) {
        cur = next;
      } else {
        if (cur) chunks.push({ kind: "text", value: cur });
        cur = s;
      }
    }
    if (cur) chunks.push({ kind: "text", value: cur });
  };

  let pendingSep = "";

  const flushBufferWithSep = () => {
    flushBuffer();
    if (pendingSep) {
      chunks.push({ kind: "separator", value: pendingSep });
      pendingSep = "";
    }
  };

  for (const part of paragraphs) {
    if (!part) continue;
    if (/^\n{2,}$/.test(part)) {
      pendingSep += part;
      continue;
    }

    if (part.length > safeMax) {
      flushBufferWithSep();
      splitLargeParagraph(part);
      continue;
    }

    if (!buffer) {
      if (pendingSep) {
        chunks.push({ kind: "separator", value: pendingSep });
        pendingSep = "";
      }
      buffer = part;
    } else if (buffer.length + pendingSep.length + part.length <= safeMax) {
      buffer += pendingSep + part;
      pendingSep = "";
    } else {
      flushBufferWithSep();
      buffer = part;
    }
  }
  flushBufferWithSep();
  return chunks;
}

/* -------------------------------------------------------------------------- */
/*  3. Mirror Cooldown Pool (Public Zero-Config Resilience)                   */
/* -------------------------------------------------------------------------- */

interface MirrorState {
  cooldownUntil: number;
  lastError: string | null;
  lastLatencyMs: number | null;
}

export class LibreTranslateMirrorPool {
  private readonly states = new Map<string, MirrorState>();

  getOrderedCandidates(options: {
    mirrors?: readonly string[];
    hasApiKey: boolean;
    now?: number;
  }): string[] {
    const now = options.now ?? Date.now();
    const baseList = Array.from(
      new Set(
        (options.mirrors && options.mirrors.length > 0
          ? options.mirrors
          : DEFAULT_LIBRETRANSLATE_PUBLIC_MIRRORS
        ).map((u) => u.replace(/\/+$/, ""))
      )
    );

    // If user configured an API key without a custom URL, prefer official libretranslate.com first
    if (options.hasApiKey) {
      const idx = baseList.findIndex((u) => u.includes("libretranslate.com"));
      if (idx > 0) {
        const [official] = baseList.splice(idx, 1);
        baseList.unshift(official);
      }
    }

    const healthy: string[] = [];
    const cooling: string[] = [];
    for (const url of baseList) {
      const st = this.states.get(url);
      if (st && st.cooldownUntil > now) {
        cooling.push(url);
      } else {
        healthy.push(url);
      }
    }
    // Always fall back to cooling mirrors as last resort if all mirrors are cooling
    return [...healthy, ...cooling];
  }

  recordSuccess(url: string, latencyMs: number): void {
    const key = url.replace(/\/+$/, "");
    this.states.set(key, {
      cooldownUntil: 0,
      lastError: null,
      lastLatencyMs: latencyMs,
    });
  }

  recordFailure(url: string, reason: string, cooldownMs = MIRROR_COOLDOWN_MS, now = Date.now()): void {
    const key = url.replace(/\/+$/, "");
    const prev = this.states.get(key);
    this.states.set(key, {
      cooldownUntil: now + cooldownMs,
      lastError: reason,
      lastLatencyMs: prev?.lastLatencyMs ?? null,
    });
  }

  reset(): void {
    this.states.clear();
  }
}

export const sharedLibreTranslateMirrorPool = new LibreTranslateMirrorPool();

/* -------------------------------------------------------------------------- */
/*  4. Response Parsing & Core REST Calls                                     */
/* -------------------------------------------------------------------------- */

interface RawLibreTranslateResponse {
  translatedText?: unknown;
  detectedLanguage?: {
    language?: unknown;
    confidence?: unknown;
  } | null;
  alternatives?: unknown;
  error?: unknown;
}

export function parseLibreTranslateResponse(
  raw: unknown,
  httpStatus: number,
  instanceUrl: string
): {
  translation: string;
  detectedSourceLang: string;
  confidence: number | null;
  alternatives: string[];
} {
  if (!raw || typeof raw !== "object") {
    throw new LibreTranslateApiError(
      `LibreTranslate (${instanceUrl}) returned a non-JSON response (HTTP ${httpStatus}).`,
      httpStatus >= 400 ? httpStatus : 502,
      { instanceUrl }
    );
  }

  const data = raw as RawLibreTranslateResponse;
  const errMsg = typeof data.error === "string" ? data.error.trim() : "";

  if (errMsg || httpStatus >= 400) {
    const lower = errMsg.toLowerCase();
    const apiKeyRequired =
      httpStatus === 401 ||
      httpStatus === 403 ||
      lower.includes("api key") ||
      lower.includes("portal.libretranslate.com");
    const rateLimited =
      httpStatus === 429 ||
      lower.includes("slow down") ||
      lower.includes("rate limit") ||
      lower.includes("too many requests");

    const friendly = apiKeyRequired
      ? `LibreTranslate instance (${new URL(instanceUrl).hostname}) requires an API key. Configure your key or a self-hosted instance in Settings → Services.`
      : rateLimited
        ? `LibreTranslate (${new URL(instanceUrl).hostname}) reached the temporary request rate limit (HTTP 429).`
        : errMsg
          ? `LibreTranslate: ${errMsg}`
          : `LibreTranslate returned HTTP ${httpStatus}.`;

    throw new LibreTranslateApiError(friendly, httpStatus >= 400 ? httpStatus : 502, {
      apiKeyRequired,
      rateLimited,
      instanceUrl,
    });
  }

  const translation = typeof data.translatedText === "string" ? data.translatedText : "";
  if (!translation.trim()) {
    throw new LibreTranslateApiError(
      `LibreTranslate (${new URL(instanceUrl).hostname}) returned an empty translation.`,
      502,
      { instanceUrl }
    );
  }

  const detectedSourceLang =
    typeof data.detectedLanguage?.language === "string"
      ? data.detectedLanguage.language.trim()
      : "";
  const rawConf = data.detectedLanguage?.confidence;
  const confidence =
    typeof rawConf === "number" && Number.isFinite(rawConf) ? rawConf : null;

  const alternatives: string[] = [];
  if (Array.isArray(data.alternatives)) {
    const seen = new Set<string>([translation.trim().toLowerCase()]);
    for (const item of data.alternatives) {
      if (typeof item !== "string") continue;
      const clean = item.trim();
      if (!clean || seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      alternatives.push(clean);
      if (alternatives.length >= 3) break;
    }
  }

  return { translation, detectedSourceLang, confidence, alternatives };
}

/**
 * Groups text chunk indices into bounded batches for LibreTranslate `q: string[]` batch requests.
 */
export function groupLibreTranslateBatches(
  texts: readonly string[],
  maxItems: number = LIBRETRANSLATE_MAX_BATCH_ITEMS,
  maxChars: number = LIBRETRANSLATE_MAX_BATCH_CHARS
): number[][] {
  const safeItems = Math.max(1, Math.floor(maxItems));
  const safeChars = Math.max(200, Math.floor(maxChars));
  const batches: number[][] = [];
  let current: number[] = [];
  let currentChars = 0;

  for (let i = 0; i < texts.length; i++) {
    const len = texts[i].length;
    if (
      current.length > 0 &&
      (current.length >= safeItems || currentChars + len > safeChars)
    ) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(i);
    currentChars += len;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

/**
 * Parses a LibreTranslate batch `q: string[]` response (`translatedText: string[]`).
 */
export function parseLibreTranslateBatchResponse(
  raw: unknown,
  expectedCount: number,
  httpStatus: number,
  instanceUrl: string
): {
  translations: string[];
  detectedSourceLang: string;
  confidence: number | null;
} {
  if (!raw || typeof raw !== "object") {
    throw new LibreTranslateApiError(
      `LibreTranslate (${instanceUrl}) returned a non-JSON response (HTTP ${httpStatus}).`,
      httpStatus >= 400 ? httpStatus : 502,
      { instanceUrl }
    );
  }

  const data = raw as RawLibreTranslateResponse;
  const errMsg = typeof data.error === "string" ? data.error.trim() : "";
  if (errMsg || httpStatus >= 400) {
    // Delegate error classification to single parser
    parseLibreTranslateResponse(raw, httpStatus, instanceUrl);
  }

  if (!Array.isArray(data.translatedText) || data.translatedText.length !== expectedCount) {
    throw new LibreTranslateApiError(
      `LibreTranslate (${new URL(instanceUrl).hostname}) did not return a compatible batch array.`,
      502,
      { instanceUrl }
    );
  }

  const translations: string[] = [];
  for (const item of data.translatedText) {
    if (typeof item !== "string" || !item.trim()) {
      throw new LibreTranslateApiError(
        `LibreTranslate (${new URL(instanceUrl).hostname}) returned an empty batch segment.`,
        502,
        { instanceUrl }
      );
    }
    translations.push(item);
  }

  let detectedSourceLang = "";
  let confidence: number | null = null;
  const rawDet: unknown = data.detectedLanguage;
  const detObj = Array.isArray(rawDet) ? rawDet[0] : rawDet;
  if (detObj && typeof detObj === "object") {
    const rec = detObj as { language?: unknown; confidence?: unknown };
    if (typeof rec.language === "string") {
      detectedSourceLang = rec.language.trim();
    }
    if (typeof rec.confidence === "number" && Number.isFinite(rec.confidence)) {
      confidence = rec.confidence;
    }
  }

  return { translations, detectedSourceLang, confidence };
}

async function translateChunksOnInstance(params: {
  baseUrl: string;
  chunks: LibreTranslateChunk[];
  sourceCode: string;
  targetCode: string;
  apiKey?: string;
  alternatives: number;
  fetchImpl?: typeof fetch;
  resilience?: Partial<ResiliencePolicyConfig>;
  signal?: AbortSignal;
}): Promise<LibreTranslateTranslateResult> {
  const endpoint = `${params.baseUrl}/translate`;
  const textSlots: Array<{ chunkIndex: number; text: string }> = [];
  params.chunks.forEach((c, idx) => {
    if (c.kind === "text") {
      textSlots.push({ chunkIndex: idx, text: c.value });
    }
  });

  const translatedByChunkIndex = new Map<number, string>();
  let detectedSourceLang = params.sourceCode === "auto" ? "" : params.sourceCode;
  let detectedConfidence: number | null = null;
  let firstAlternatives: string[] = [];
  let processed = 0;
  let useAlternatives = textSlots.length === 1 && params.alternatives > 0;
  let supportsBatch = textSlots.length > 1;

  const postTranslate = async (qValue: string | string[], withAlts: boolean) => {
    const payload: Record<string, unknown> = {
      q: qValue,
      source: params.sourceCode,
      target: params.targetCode,
      format: "text",
    };
    if (withAlts && typeof qValue === "string" && params.alternatives > 0) {
      payload.alternatives = Math.min(3, Math.max(1, Math.floor(params.alternatives)));
    }
    if (params.apiKey) {
      payload.api_key = params.apiKey;
    }

    const fetched = await resilientFetch(
      endpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": LIBRETRANSLATE_DEFAULT_UA,
        },
        body: JSON.stringify(payload),
      },
      {
        fetchImpl: params.fetchImpl,
        signal: params.signal,
        circuitKey: `native:${LIBRETRANSLATE_SERVICE_ID}:${new URL(params.baseUrl).host}`,
        pacerKey: "libretranslate",
        policy: {
          timeoutMs: 12_000,
          maxRetries: 1,
          ...(params.resilience ?? {}),
        },
      }
    );

    const status = fetched.response.status;
    if (status === 429) {
      const retryMs = extractRetryAfterMs(fetched.response.headers) ?? 30_000;
      sharedRequestPacer.penalize("libretranslate", retryMs);
    }

    const rawJson: unknown = await fetched.response.json().catch(() => null);
    return { status, rawJson };
  };

  const translateSingleSlot = async (slot: { chunkIndex: number; text: string }) => {
    let attempt = await postTranslate(slot.text, useAlternatives);

    // Older LibreTranslate instances (<1.5) return HTTP 400 when `alternatives` is unsupported
    if (
      useAlternatives &&
      attempt.status === 400 &&
      attempt.rawJson &&
      typeof attempt.rawJson === "object" &&
      typeof (attempt.rawJson as { error?: unknown }).error === "string" &&
      /alternative/i.test(String((attempt.rawJson as { error?: unknown }).error))
    ) {
      useAlternatives = false;
      attempt = await postTranslate(slot.text, false);
    }

    const parsed = parseLibreTranslateResponse(attempt.rawJson, attempt.status, params.baseUrl);
    translatedByChunkIndex.set(slot.chunkIndex, parsed.translation);
    processed += 1;

    if (!detectedSourceLang && parsed.detectedSourceLang) {
      detectedSourceLang = parsed.detectedSourceLang;
      detectedConfidence = parsed.confidence;
    }
    if (textSlots.length === 1 && parsed.alternatives.length > 0) {
      firstAlternatives = parsed.alternatives;
    }
  };

  const batches = groupLibreTranslateBatches(textSlots.map((s) => s.text));

  for (const batchSlotIndices of batches) {
    if (supportsBatch && batchSlotIndices.length > 1) {
      const batchTexts = batchSlotIndices.map((si) => textSlots[si].text);
      const attempt = await postTranslate(batchTexts, false);

      // Older or custom LibreTranslate instances may reject array `q[]` with 400/422 or return a scalar
      const isBatchUnsupported =
        attempt.status === 400 ||
        attempt.status === 422 ||
        (attempt.status >= 200 &&
          attempt.status < 300 &&
          (!attempt.rawJson ||
            typeof attempt.rawJson !== "object" ||
            !Array.isArray((attempt.rawJson as RawLibreTranslateResponse).translatedText)));

      if (!isBatchUnsupported) {
        const parsedBatch = parseLibreTranslateBatchResponse(
          attempt.rawJson,
          batchTexts.length,
          attempt.status,
          params.baseUrl
        );
        batchSlotIndices.forEach((si, idx) => {
          translatedByChunkIndex.set(textSlots[si].chunkIndex, parsedBatch.translations[idx]);
        });
        processed += batchTexts.length;
        if (!detectedSourceLang && parsedBatch.detectedSourceLang) {
          detectedSourceLang = parsedBatch.detectedSourceLang;
          detectedConfidence = parsedBatch.confidence;
        }
        continue;
      }

      // Downgrade cleanly to single-string sequential chunking for this instance
      supportsBatch = false;
    }

    for (const si of batchSlotIndices) {
      await translateSingleSlot(textSlots[si]);
    }
  }

  const outputParts = params.chunks.map((chunk, idx) =>
    chunk.kind === "separator" ? chunk.value : (translatedByChunkIndex.get(idx) ?? "")
  );

  return {
    translation: outputParts.join(""),
    detectedSourceLang:
      detectedSourceLang || (params.sourceCode === "auto" ? "" : params.sourceCode),
    confidence: detectedConfidence,
    alternatives: firstAlternatives,
    instanceUrl: params.baseUrl,
    chunksProcessed: processed,
  };
}

/**
 * Translates text using LibreTranslate (custom self-hosted instance OR automatic HTTPS mirror pool).
 */
export async function translateWithLibreTranslate(
  params: LibreTranslateTranslateParams
): Promise<LibreTranslateTranslateResult> {
  const sourceText = params.text ?? "";
  if (!sourceText.trim()) {
    throw new LibreTranslateApiError("Empty text for LibreTranslate translation.", 400);
  }

  const sourceCode = normalizeLibreTranslateLangCode(params.sourceLang, true);
  const targetCode = normalizeLibreTranslateLangCode(params.targetLang, false);

  if (sourceCode !== "auto" && sourceCode === targetCode) {
    return {
      translation: sourceText,
      detectedSourceLang: sourceCode,
      confidence: 100,
      alternatives: [],
      instanceUrl: (params.baseUrl ?? "").trim() || DEFAULT_LIBRETRANSLATE_PUBLIC_MIRRORS[0],
      chunksProcessed: 0,
    };
  }

  const configuredBaseUrl = (params.baseUrl ?? process.env.LIBRETRANSLATE_URL ?? "").trim();
  const apiKey = (params.apiKey ?? process.env.LIBRETRANSLATE_API_KEY ?? "").trim() || undefined;
  const alternatives = params.alternatives ?? 2;
  const chunks = splitTextIntoLibreTranslateChunks(sourceText, LIBRETRANSLATE_MAX_CHUNK_CHARS);

  // Privacy-strict custom instance mode: NEVER leak text to public mirrors when user set a custom URL!
  if (configuredBaseUrl) {
    const check = validateLibreTranslateBaseUrl(configuredBaseUrl);
    if (!check.ok) {
      throw new LibreTranslateApiError(check.reason, 400);
    }
    return translateChunksOnInstance({
      baseUrl: check.baseUrl,
      chunks,
      sourceCode,
      targetCode,
      apiKey,
      alternatives,
      fetchImpl: params.fetchImpl,
      resilience: params.resilience,
      signal: params.signal,
    });
  }

  // Zero-config public mirror pool with automatic failover & cooldown tracking
  const candidates = sharedLibreTranslateMirrorPool.getOrderedCandidates({
    mirrors: params.mirrors,
    hasApiKey: Boolean(apiKey),
  });

  let lastError: unknown = null;
  for (const candidate of candidates) {
    const check = validateLibreTranslateBaseUrl(candidate);
    if (!check.ok) continue;

    const started = Date.now();
    try {
      const result = await translateChunksOnInstance({
        baseUrl: check.baseUrl,
        chunks,
        sourceCode,
        targetCode,
        apiKey,
        alternatives,
        fetchImpl: params.fetchImpl,
        resilience: {
          timeoutMs: Math.min(params.resilience?.timeoutMs ?? 8_000, 10_000),
          maxRetries: 0,
          ...(params.resilience ?? {}),
        },
        signal: params.signal,
      });
      sharedLibreTranslateMirrorPool.recordSuccess(check.baseUrl, Math.max(1, Date.now() - started));
      return result;
    } catch (err: unknown) {
      if (params.signal?.aborted) throw err;
      lastError = err;
      const reason = err instanceof Error ? err.message : String(err);
      const cooldown =
        err instanceof LibreTranslateApiError && err.apiKeyRequired
          ? 15 * 60_000
          : MIRROR_COOLDOWN_MS;
      sharedLibreTranslateMirrorPool.recordFailure(check.baseUrl, reason, cooldown);
    }
  }

  if (lastError instanceof LibreTranslateApiError) {
    throw lastError;
  }
  const detail = lastError instanceof Error ? lastError.message : "no mirrors available";
  throw new LibreTranslateApiError(
    `LibreTranslate is unavailable on public mirrors (${detail}). Configure a self-hosted instance (e.g. local Docker http://localhost:5000) or an API key in Settings → Services.`,
    503
  );
}

/**
 * Detects source language via `POST <baseUrl>/detect`.
 */
export async function detectLanguageWithLibreTranslate(params: {
  text: string;
  baseUrl?: string;
  apiKey?: string;
  mirrors?: readonly string[];
  fetchImpl?: typeof fetch;
  resilience?: Partial<ResiliencePolicyConfig>;
  signal?: AbortSignal;
}): Promise<LibreTranslateDetectResult> {
  const snippet = (params.text ?? "").trim().slice(0, 500);
  if (!snippet) {
    throw new LibreTranslateApiError("Empty text for language detection.", 400);
  }
  const configuredBaseUrl = (params.baseUrl ?? process.env.LIBRETRANSLATE_URL ?? "").trim();
  const apiKey = (params.apiKey ?? process.env.LIBRETRANSLATE_API_KEY ?? "").trim() || undefined;

  const candidates = configuredBaseUrl
    ? [configuredBaseUrl]
    : sharedLibreTranslateMirrorPool.getOrderedCandidates({
        mirrors: params.mirrors,
        hasApiKey: Boolean(apiKey),
      });

  let lastError: unknown = null;
  for (const rawUrl of candidates) {
    const check = validateLibreTranslateBaseUrl(rawUrl);
    if (!check.ok) {
      if (configuredBaseUrl) throw new LibreTranslateApiError(check.reason, 400);
      continue;
    }
    try {
      const payload: Record<string, unknown> = { q: snippet };
      if (apiKey) payload.api_key = apiKey;

      const fetched = await resilientFetch(
        `${check.baseUrl}/detect`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "User-Agent": LIBRETRANSLATE_DEFAULT_UA,
          },
          body: JSON.stringify(payload),
        },
        {
          fetchImpl: params.fetchImpl,
          signal: params.signal,
          circuitKey: `native:${LIBRETRANSLATE_SERVICE_ID}`,
          pacerKey: "libretranslate",
          policy: {
            timeoutMs: 8_000,
            maxRetries: 0,
            ...(params.resilience ?? {}),
          },
        }
      );

      if (!fetched.response.ok) {
        throw new LibreTranslateApiError(
          `LibreTranslate /detect returned HTTP ${fetched.response.status}.`,
          fetched.response.status,
          { instanceUrl: check.baseUrl }
        );
      }
      const list = (await fetched.response.json()) as unknown;
      if (Array.isArray(list) && list.length > 0 && list[0] && typeof list[0] === "object") {
        const top = list[0] as { language?: unknown; confidence?: unknown };
        const language = typeof top.language === "string" ? top.language.trim() : "";
        const confidence = typeof top.confidence === "number" ? top.confidence : 0;
        if (language) {
          return { language, confidence, instanceUrl: check.baseUrl };
        }
      }
      throw new LibreTranslateApiError("LibreTranslate /detect did not return a language.", 502, {
        instanceUrl: check.baseUrl,
      });
    } catch (err) {
      lastError = err;
      if (configuredBaseUrl) throw err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new LibreTranslateApiError("Failed to detect language via LibreTranslate.", 503);
}

/**
 * Fetches supported languages (`GET <baseUrl>/languages`) to test connectivity and inspect
 * instance capabilities without consuming translation quota.
 */
export async function fetchLibreTranslateLanguages(params: {
  baseUrl?: string;
  apiKey?: string;
  mirrors?: readonly string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<LibreTranslateConnectionTestResult> {
  const configuredBaseUrl = (params.baseUrl ?? process.env.LIBRETRANSLATE_URL ?? "").trim();
  const apiKey = (params.apiKey ?? process.env.LIBRETRANSLATE_API_KEY ?? "").trim() || undefined;
  const candidates = configuredBaseUrl
    ? [configuredBaseUrl]
    : sharedLibreTranslateMirrorPool.getOrderedCandidates({
        mirrors: params.mirrors,
        hasApiKey: Boolean(apiKey),
      });

  let lastReason = "No reachable LibreTranslate server.";
  let lastUrl = configuredBaseUrl || candidates[0] || DEFAULT_LIBRETRANSLATE_PUBLIC_MIRRORS[0];
  let lastLatency = 0;

  for (const rawUrl of candidates) {
    const check = validateLibreTranslateBaseUrl(rawUrl);
    if (!check.ok) {
      if (configuredBaseUrl) {
        return {
          ok: false,
          instanceUrl: configuredBaseUrl,
          latencyMs: 0,
          languageCount: 0,
          languages: [],
          message: check.reason,
        };
      }
      continue;
    }

    lastUrl = check.baseUrl;
    const started = Date.now();
    try {
      const fetched = await resilientFetch(
        `${check.baseUrl}/languages`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": LIBRETRANSLATE_DEFAULT_UA,
          },
        },
        {
          fetchImpl: params.fetchImpl,
          signal: params.signal,
          circuitKey: `native:${LIBRETRANSLATE_SERVICE_ID}:probe`,
          pacerKey: "libretranslate",
          policy: {
            timeoutMs: Math.min(params.timeoutMs ?? 6_000, 10_000),
            maxRetries: 0,
          },
        }
      );

      const latencyMs = Math.max(1, Date.now() - started);
      lastLatency = latencyMs;
      if (!fetched.response.ok) {
        lastReason = `HTTP ${fetched.response.status}`;
        if (configuredBaseUrl) {
          return {
            ok: false,
            instanceUrl: check.baseUrl,
            latencyMs,
            languageCount: 0,
            languages: [],
            message: `Instance returned HTTP ${fetched.response.status}.`,
          };
        }
        continue;
      }

      const rawList: unknown = await fetched.response.json().catch(() => null);
      if (!Array.isArray(rawList) || rawList.length === 0) {
        lastReason = "Invalid /languages response";
        continue;
      }

      const languages: LibreTranslateLanguageItem[] = rawList
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item) => ({
          code: typeof item.code === "string" ? item.code.trim() : "",
          name: typeof item.name === "string" ? item.name.trim() : "",
          targets: Array.isArray(item.targets)
            ? item.targets.filter((t): t is string => typeof t === "string")
            : [],
        }))
        .filter((item) => item.code.length > 0);

      if (languages.length === 0) {
        lastReason = "Empty language list";
        continue;
      }

      sharedLibreTranslateMirrorPool.recordSuccess(check.baseUrl, latencyMs);
      return {
        ok: true,
        instanceUrl: check.baseUrl,
        latencyMs,
        languageCount: languages.length,
        languages,
        message: `Connected to ${new URL(check.baseUrl).host} (${languages.length} languages · ${latencyMs} ms)`,
      };
    } catch (err) {
      lastLatency = Math.max(1, Date.now() - started);
      lastReason = err instanceof Error ? err.message : String(err);
      if (configuredBaseUrl) {
        return {
          ok: false,
          instanceUrl: check.baseUrl,
          latencyMs: lastLatency,
          languageCount: 0,
          languages: [],
          message: `Failed to connect to ${check.baseUrl}: ${lastReason}`,
        };
      }
    }
  }

  return {
    ok: false,
    instanceUrl: lastUrl,
    latencyMs: lastLatency,
    languageCount: 0,
    languages: [],
    message: `No LibreTranslate server available (${lastReason}).`,
  };
}

/**
 * Lightweight active health probe for LibreTranslate (`native:33`).
 */
export async function probeLibreTranslateHealth(
  options: {
    baseUrl?: string;
    apiKey?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<ServiceHealthReport> {
  const serviceKey = `native:${LIBRETRANSLATE_SERVICE_ID}`;
  const checkedAt = new Date().toISOString();
  const res = await fetchLibreTranslateLanguages({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    timeoutMs: options.timeoutMs ?? 6_000,
    fetchImpl: options.fetchImpl,
  });

  if (res.ok) {
    sharedCircuitBreaker.recordSuccess(serviceKey, 200);
  } else {
    sharedCircuitBreaker.recordFailure(serviceKey, {
      errorMessage: res.message,
      statusCode: 503,
      threshold: 3,
      cooldownMs: 30_000,
    });
  }

  const snap = sharedCircuitBreaker.getSnapshot(serviceKey);
  let detailHost = "libretranslate";
  try {
    detailHost = new URL(res.instanceUrl).host;
  } catch {
    detailHost = res.instanceUrl || "libretranslate";
  }

  return {
    serviceKey,
    serviceId: LIBRETRANSLATE_SERVICE_ID,
    label: "LibreTranslate",
    kind: "native",
    status: evaluateHealthStatus({
      ok: res.ok,
      latencyMs: res.latencyMs || null,
      httpStatus: res.ok ? 200 : 503,
      retryAfterMs: null,
      circuitState: snap?.state ?? "closed",
      consecutiveFailures: snap?.consecutiveFailures ?? (res.ok ? 0 : 1),
    }),
    latencyMs: res.latencyMs || null,
    httpStatus: res.ok ? 200 : 503,
    checkedAt,
    lastSuccessAt: res.ok ? checkedAt : null,
    consecutiveFailures: snap?.consecutiveFailures ?? (res.ok ? 0 : 1),
    retryAfterMs: null,
    retryAfterUntil: snap?.retryAfterUntil ?? null,
    circuitState: snap?.state ?? "closed",
    attempts: 1,
    message: res.message,
    detail: detailHost,
  };
}
