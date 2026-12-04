import type {
  OfflineDictSearchMatch,
  OfflineMatchType,
} from "@/lib/offlineDict/offlineDictTypes";

export type AutoLookupSourceMode =
  | "offline-then-online"
  | "offline-only"
  | "online-only";

export type AutoLookupTriggerMode = "while-typing" | "on-translate";

export type AutoLookupSurface = "main" | "popup" | "popup-icons";

export interface SingleWordAutoLookupOptions {
  /** Master ON/OFF switch for single-word automatic dictionary lookup */
  enabled: boolean;
  /** Whether lookup runs automatically after typing debounce or only when translating */
  triggerMode: AutoLookupTriggerMode;
  /** Source priority: offline CSV first with online fallback, strictly offline, or online/AI */
  sourceMode: AutoLookupSourceMode;
  /** Show inline 1-word dictionary card inside the main translator view */
  showInMainTranslator: boolean;
  /** Show compact 1-word dictionary section inside the floating popup window */
  showInPopup: boolean;
  /** Show compact 1-word dictionary card inside Mouse Mode 0 floating icon bar */
  showInPopupIcons: boolean;
  /** Typing debounce delay in milliseconds when triggerMode === "while-typing" */
  debounceMs: number;
  /** Minimum character length for Latin/alphabetic single words (single CJK ideographs still qualify) */
  minLength: number;
  /** Maximum character length for a single-word candidate */
  maxLength: number;
  /** Allow hyphenated or apostrophe compound words such as "wabi-sabi" or "don't" */
  includeHyphenated: boolean;
  /** Ignore URLs, emails, file paths, hex codes, pure numbers, and snake_case/code tokens */
  ignoreNumbersAndUrls: boolean;
  /** Maximum number of offline CSV entries displayed in the inline card */
  maxOfflineEntries: number;
  /** Optional explicit online/AI dictionary service ID; null follows active dictionary service */
  preferredServiceId: number | null;
}

export const DEFAULT_SINGLE_WORD_AUTO_LOOKUP: SingleWordAutoLookupOptions = {
  enabled: true,
  triggerMode: "while-typing",
  sourceMode: "offline-then-online",
  showInMainTranslator: true,
  showInPopup: true,
  showInPopupIcons: true,
  debounceMs: 320,
  minLength: 2,
  maxLength: 42,
  includeHyphenated: true,
  ignoreNumbersAndUrls: true,
  maxOfflineEntries: 3,
  preferredServiceId: null,
};

export interface DictionaryOptionsNormalized {
  ShowServicesPane: boolean;
  DictionaryZoom: number;
  DictionaryExactSearch: boolean;
  AutoLookup: SingleWordAutoLookupOptions;
}

export type SingleWordRejectionReason =
  | "empty"
  | "multiline"
  | "multi-word"
  | "url-or-email"
  | "number-or-code"
  | "hyphen-disabled"
  | "no-letters"
  | "too-short"
  | "too-long";

export type SingleWordAnalysis =
  | {
      eligible: true;
      word: string;
      normalized: string;
      isCjk: boolean;
      charCount: number;
    }
  | {
      eligible: false;
      reason: SingleWordRejectionReason;
    };

export interface OnlineDictionarySnippet {
  summary: string;
  lines: string[];
  truncated: boolean;
}

const VALID_SOURCE_MODES = new Set<AutoLookupSourceMode>([
  "offline-then-online",
  "offline-only",
  "online-only",
]);

const VALID_TRIGGER_MODES = new Set<AutoLookupTriggerMode>([
  "while-typing",
  "on-translate",
]);

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function normalizeSingleWordAutoLookup(
  raw?: Partial<SingleWordAutoLookupOptions> | null
): SingleWordAutoLookupOptions {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SINGLE_WORD_AUTO_LOOKUP };
  }

  const triggerMode: AutoLookupTriggerMode = VALID_TRIGGER_MODES.has(
    raw.triggerMode as AutoLookupTriggerMode
  )
    ? (raw.triggerMode as AutoLookupTriggerMode)
    : DEFAULT_SINGLE_WORD_AUTO_LOOKUP.triggerMode;

  const sourceMode: AutoLookupSourceMode = VALID_SOURCE_MODES.has(
    raw.sourceMode as AutoLookupSourceMode
  )
    ? (raw.sourceMode as AutoLookupSourceMode)
    : DEFAULT_SINGLE_WORD_AUTO_LOOKUP.sourceMode;

  const minLength = clampInt(
    raw.minLength,
    DEFAULT_SINGLE_WORD_AUTO_LOOKUP.minLength,
    1,
    10
  );
  const maxLength = clampInt(
    raw.maxLength,
    DEFAULT_SINGLE_WORD_AUTO_LOOKUP.maxLength,
    Math.max(12, minLength + 2),
    80
  );

  const prefRaw = raw.preferredServiceId;
  const preferredServiceId =
    typeof prefRaw === "number" && Number.isFinite(prefRaw) && prefRaw > 0
      ? Math.trunc(prefRaw)
      : null;

  return {
    enabled:
      typeof raw.enabled === "boolean"
        ? raw.enabled
        : DEFAULT_SINGLE_WORD_AUTO_LOOKUP.enabled,
    triggerMode,
    sourceMode,
    showInMainTranslator:
      typeof raw.showInMainTranslator === "boolean"
        ? raw.showInMainTranslator
        : DEFAULT_SINGLE_WORD_AUTO_LOOKUP.showInMainTranslator,
    showInPopup:
      typeof raw.showInPopup === "boolean"
        ? raw.showInPopup
        : DEFAULT_SINGLE_WORD_AUTO_LOOKUP.showInPopup,
    showInPopupIcons:
      typeof raw.showInPopupIcons === "boolean"
        ? raw.showInPopupIcons
        : DEFAULT_SINGLE_WORD_AUTO_LOOKUP.showInPopupIcons,
    debounceMs: clampInt(
      raw.debounceMs,
      DEFAULT_SINGLE_WORD_AUTO_LOOKUP.debounceMs,
      150,
      1500
    ),
    minLength,
    maxLength,
    includeHyphenated:
      typeof raw.includeHyphenated === "boolean"
        ? raw.includeHyphenated
        : DEFAULT_SINGLE_WORD_AUTO_LOOKUP.includeHyphenated,
    ignoreNumbersAndUrls:
      typeof raw.ignoreNumbersAndUrls === "boolean"
        ? raw.ignoreNumbersAndUrls
        : DEFAULT_SINGLE_WORD_AUTO_LOOKUP.ignoreNumbersAndUrls,
    maxOfflineEntries: clampInt(
      raw.maxOfflineEntries,
      DEFAULT_SINGLE_WORD_AUTO_LOOKUP.maxOfflineEntries,
      1,
      6
    ),
    preferredServiceId,
  };
}

/**
 * Checks whether single-word auto-lookup is enabled on the requested UI surface.
 */
export function isAutoLookupSurfaceEnabled(
  config: SingleWordAutoLookupOptions,
  surface: AutoLookupSurface
): boolean {
  if (!config.enabled) return false;
  switch (surface) {
    case "main":
      return config.showInMainTranslator;
    case "popup":
      return config.showInPopup;
    case "popup-icons":
      return config.showInPopupIcons;
  }
}

/**
 * Mouse-selection overlays ("popup" and Mouse Mode 0 "popup-icons") have a single
 * already-selected term rather than a live typing stream, so auto-lookup fires immediately
 * without waiting for debounce or an explicit Translate click.
 */
export function shouldAutoLookupRunImmediately(
  surface: AutoLookupSurface,
  triggerMode: AutoLookupTriggerMode,
  opts?: { forceOnline?: boolean; manualRetry?: boolean }
): boolean {
  if (surface === "popup" || surface === "popup-icons") {
    return true;
  }
  return Boolean(triggerMode === "on-translate" || opts?.forceOnline || opts?.manualRetry);
}

export const POPUP_ICONS_BASE_HEIGHT = 38;
export const POPUP_ICONS_EXPANDED_MIN_WIDTH = 332;
export const POPUP_ICONS_EXPANDED_MAX_WIDTH = 368;
export const POPUP_ICONS_EXPANDED_MIN_HEIGHT = 108;
export const POPUP_ICONS_EXPANDED_MAX_HEIGHT = 240;

function countEnabledOptionalIcons(mask: number): number {
  let bits = Math.trunc(mask) & 0x1e;
  let count = 0;
  while (bits !== 0) {
    count += bits & 1;
    bits >>>= 1;
  }
  return count;
}

/**
 * Computes the logical window size for the Mouse Mode 0 floating icon bar (`popup-icons`),
 * matching the Rust base icon strip formula (`72 + (1 + popcount(mask & 0x1E)) * 30 x 38`)
 * and expanding cleanly when an inline single-word auto-lookup card is attached below it.
 */
export function computePopupIconsWindowSize(params: {
  iconMask: number;
  hasLookupCard: boolean;
  measuredCardHeight?: number;
}): { width: number; height: number } {
  const iconCount = 1 + countEnabledOptionalIcons(params.iconMask);
  const baseWidth = 72 + iconCount * 30;
  if (!params.hasLookupCard) {
    return { width: baseWidth, height: POPUP_ICONS_BASE_HEIGHT };
  }

  const cardH =
    typeof params.measuredCardHeight === "number" &&
    Number.isFinite(params.measuredCardHeight) &&
    params.measuredCardHeight > 0
      ? Math.ceil(params.measuredCardHeight)
      : 96;

  const width = Math.min(
    POPUP_ICONS_EXPANDED_MAX_WIDTH,
    Math.max(baseWidth, POPUP_ICONS_EXPANDED_MIN_WIDTH)
  );
  const height = Math.min(
    POPUP_ICONS_EXPANDED_MAX_HEIGHT,
    Math.max(POPUP_ICONS_EXPANDED_MIN_HEIGHT, POPUP_ICONS_BASE_HEIGHT + cardH + 2)
  );

  return { width, height };
}

export function normalizeDictionaryOptions(
  raw?: {
    ShowServicesPane?: boolean;
    DictionaryZoom?: number;
    DictionaryExactSearch?: boolean;
    AutoLookup?: Partial<SingleWordAutoLookupOptions>;
  } | null
): DictionaryOptionsNormalized {
  return {
    ShowServicesPane: raw?.ShowServicesPane !== false,
    DictionaryZoom:
      typeof raw?.DictionaryZoom === "number" && Number.isFinite(raw.DictionaryZoom)
        ? raw.DictionaryZoom
        : -1,
    DictionaryExactSearch: raw?.DictionaryExactSearch !== false,
    AutoLookup: normalizeSingleWordAutoLookup(raw?.AutoLookup),
  };
}

const EDGE_DECORATION_RE =
  /^[\s"'`“”‘’«»‹›「」『』（）()[\]{}<>.,;:!?…—–~*•·]+|[\s"'`“”‘’«»‹›「」『』（）()[\]{}<>.,;:!?…—–~*•·]+$/gu;
const URL_OR_EMAIL_RE =
  /^(?:https?:\/\/|ftp:\/\/|www\.|mailto:)|@[^\s]+\.[^\s]+|\.(?:com|org|net|io|dev|app|gov|edu|br|jp|uk|de|fr|es|ru|cn|ai|co)(?:\/|$)/i;
const PATH_OR_CODE_RE =
  /(?:[/\\]|::|->|=>|\$\{|^[a-zA-Z]:\\|^0x[0-9a-f]+$|^#[0-9a-f]{3,8}$|_|^\d+(?:[.,:/-]\d+)*$)/i;
const CJK_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LETTER_RE = /\p{L}/u;
const INTERNAL_SENTENCE_PUNCT_RE = /[。、！？，；：,.!?;:/\\()[\]{}"<>|+=*&^%$#@~`]/u;
const VALID_WORD_CHARS_RE = /^[\p{L}\p{M}\p{N}'’`-]+$/u;
const VALID_WORD_NO_HYPHEN_RE = /^[\p{L}\p{M}\p{N}]+$/u;

export function normalizeWordKey(word: string): string {
  return word
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Classifies whether `rawText` is a clean single-word dictionary lookup candidate
 * under the user's configured rules.
 */
export function extractSingleWordCandidate(
  rawText: string,
  config: SingleWordAutoLookupOptions = DEFAULT_SINGLE_WORD_AUTO_LOOKUP
): SingleWordAnalysis {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { eligible: false, reason: "empty" };
  }

  if (/[\r\n]/.test(trimmed)) {
    return { eligible: false, reason: "multiline" };
  }

  if (/\s/.test(trimmed)) {
    return { eligible: false, reason: "multi-word" };
  }

  if (config.ignoreNumbersAndUrls) {
    if (URL_OR_EMAIL_RE.test(trimmed)) {
      return { eligible: false, reason: "url-or-email" };
    }
    if (PATH_OR_CODE_RE.test(trimmed)) {
      return { eligible: false, reason: "number-or-code" };
    }
  }

  const cleaned = trimmed.replace(EDGE_DECORATION_RE, "").trim();
  if (!cleaned) {
    return { eligible: false, reason: "no-letters" };
  }

  if (config.ignoreNumbersAndUrls) {
    if (URL_OR_EMAIL_RE.test(cleaned)) {
      return { eligible: false, reason: "url-or-email" };
    }
    if (PATH_OR_CODE_RE.test(cleaned)) {
      return { eligible: false, reason: "number-or-code" };
    }
    // Reject mixed alphanumeric identifiers like "v2", "err404", "gpt5" when ignoring numbers/code
    if (/\p{N}/u.test(cleaned)) {
      return { eligible: false, reason: "number-or-code" };
    }
  }

  if (!LETTER_RE.test(cleaned)) {
    return { eligible: false, reason: "no-letters" };
  }

  if (INTERNAL_SENTENCE_PUNCT_RE.test(cleaned)) {
    return { eligible: false, reason: "multi-word" };
  }

  const hasHyphenOrApostrophe = /[-'’`]/.test(cleaned);
  if (hasHyphenOrApostrophe) {
    if (!config.includeHyphenated) {
      return { eligible: false, reason: "hyphen-disabled" };
    }
    // Reject double hyphens ("foo--bar") or leading/trailing joiners
    if (/--|\'\'|’’|^[-'’`]|[-'’`]$/.test(cleaned)) {
      return { eligible: false, reason: "number-or-code" };
    }
    // At most 2 joiners (e.g. "mother-in-law", "guarda-chuva", "l'aujourd'hui")
    const joinerCount = (cleaned.match(/[-'’`]/g) ?? []).length;
    if (joinerCount > 2) {
      return { eligible: false, reason: "multi-word" };
    }
  }

  const allowedPattern = config.includeHyphenated
    ? VALID_WORD_CHARS_RE
    : VALID_WORD_NO_HYPHEN_RE;
  if (!allowedPattern.test(cleaned)) {
    return { eligible: false, reason: "number-or-code" };
  }

  const chars = Array.from(cleaned);
  const charCount = chars.length;
  const isCjk = CJK_SCRIPT_RE.test(cleaned);

  // Single CJK ideographs (e.g. "猫", "愛") are complete words even if minLength is 2
  const effectiveMin = isCjk ? 1 : config.minLength;
  const effectiveMax = isCjk ? Math.min(config.maxLength, 10) : config.maxLength;

  if (charCount < effectiveMin) {
    return { eligible: false, reason: "too-short" };
  }
  if (charCount > effectiveMax) {
    return { eligible: false, reason: "too-long" };
  }

  return {
    eligible: true,
    word: cleaned,
    normalized: normalizeWordKey(cleaned),
    isCjk,
    charCount,
  };
}

const ACCURATE_AUTO_LOOKUP_TIERS = new Set<OfflineMatchType>([
  "exact",
  "synonym",
]);

/**
 * Keeps only high-precision offline dictionary matches (exact/diacritic-folded or synonym)
 * so single-word auto-lookup never displays unrelated fuzzy or full-text noise.
 */
export function filterAccurateOfflineHits(
  matches: readonly OfflineDictSearchMatch[],
  maxEntries: number
): OfflineDictSearchMatch[] {
  const limit = Math.max(1, Math.min(6, Math.round(maxEntries)));
  const seen = new Set<string>();
  const out: OfflineDictSearchMatch[] = [];

  for (const hit of matches) {
    if (!ACCURATE_AUTO_LOOKUP_TIERS.has(hit.matchType)) continue;
    const dedupKey = `${hit.dictionaryId}::${hit.entry.rowIndex}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push(hit);
    if (out.length >= limit) break;
  }

  return out;
}

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  laquo: "«",
  raquo: "»",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (_match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    }
    return HTML_ENTITY_MAP[entity.toLowerCase()] ?? " ";
  });
}

/**
 * Safely converts an online/AI dictionary HTML article into clean, plain-text
 * summary lines for compact inline rendering without injecting raw HTML.
 */
export function extractOnlineDictionarySnippet(
  rawHtml: string,
  maxChars = 340
): OnlineDictionarySnippet {
  if (!rawHtml || !rawHtml.trim()) {
    return { summary: "", lines: [], truncated: false };
  }

  const stripped = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/dd|\/dt)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  const decoded = decodeHtmlEntities(stripped);
  const rawLines = decoded
    .split(/\n+/)
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter((line) => line.length > 0);

  const uniqueLines: string[] = [];
  const seen = new Set<string>();
  for (const line of rawLines) {
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueLines.push(line);
    if (uniqueLines.length >= 4) break;
  }

  const joined = uniqueLines.join(" · ");
  if (joined.length <= maxChars) {
    return { summary: joined, lines: uniqueLines, truncated: false };
  }

  const cut = joined.slice(0, maxChars).replace(/\s+\S*$/, "").trim();
  const summary = `${cut || joined.slice(0, maxChars).trim()}…`;
  return {
    summary,
    lines: uniqueLines.slice(0, 3),
    truncated: true,
  };
}

export interface CachedOnlineLookupEntry {
  serviceId: number;
  serviceName: string;
  html: string;
  snippet: OnlineDictionarySnippet;
  externalLink: string;
  error: string | null;
  storedAt: number;
}

/**
 * Bounded LRU + TTL cache for online single-word dictionary responses.
 */
export class SingleWordLookupCache {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly map = new Map<string, CachedOnlineLookupEntry>();

  constructor(maxEntries = 64, ttlMs = 5 * 60 * 1000) {
    this.maxEntries = Math.max(4, maxEntries);
    this.ttlMs = Math.max(1000, ttlMs);
  }

  static makeKey(serviceId: number, targetLangId: number, normalizedWord: string): string {
    return `${serviceId}|${targetLangId}|${normalizedWord}`;
  }

  get(key: string, now = Date.now()): CachedOnlineLookupEntry | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (now - entry.storedAt > this.ttlMs) {
      this.map.delete(key);
      return null;
    }
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, entry);
    return entry;
  }

  set(key: string, entry: CachedOnlineLookupEntry): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) {
        this.map.delete(oldest);
      }
    }
    this.map.set(key, entry);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}
