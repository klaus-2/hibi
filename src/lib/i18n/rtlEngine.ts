import type { LocaleDirection } from "./i18nTypes";

export type DirectionPreference = "auto" | "ltr" | "rtl";
export type TextDirection = "ltr" | "rtl" | "auto";

export const STORAGE_DIR_PREFERENCE_KEY = "hibi.i18n.dirPreference.v1";
export const STORAGE_RESOLVED_DIR_KEY = "hibi.i18n.resolvedDir.v1";

/**
 * ISO 639-1 / 639-2 / 639-3 primary language subtags whose default script is RTL.
 */
const RTL_PRIMARY_LANGUAGES = new Set<string>([
  "ar", // Arabic
  "arc", // Aramaic
  "azb", // South Azerbaijani
  "bgn", // Western Balochi
  "ckb", // Central Kurdish (Sorani)
  "dv", // Divehi / Maldivian
  "fa", // Persian / Farsi
  "glk", // Gilaki
  "he", // Hebrew
  "iw", // Legacy Hebrew code
  "ji", // Legacy Yiddish code
  "khw", // Khowar
  "ks", // Kashmiri (default Arabic script)
  "lrc", // Northern Luri
  "mzn", // Mazanderani
  "nqo", // N'Ko
  "pnb", // Western Punjabi
  "prs", // Dari
  "ps", // Pashto
  "sd", // Sindhi
  "skr", // Saraiki
  "syc", // Classical Syriac
  "syr", // Syriac
  "ug", // Uyghur
  "ur", // Urdu
  "yi", // Yiddish
]);

/**
 * Explicit ISO 15924 script subtags (lowercased) that are written right-to-left.
 */
const RTL_SCRIPTS = new Set<string>([
  "adlm", // Adlam
  "arab", // Arabic
  "aran", // Arabic (Nastaliq)
  "armi", // Imperial Aramaic
  "avst", // Avestan
  "cprt", // Cypriot
  "egyp", // Egyptian hieroglyphs
  "hebr", // Hebrew
  "mand", // Mandaic
  "mend", // Mende Kikakui
  "nkoo", // N'Ko
  "phnx", // Phoenician
  "rohg", // Hanifi Rohingya
  "samr", // Samaritan
  "syrc", // Syriac
  "thaa", // Thaana
  "yezi", // Yezidi
]);

/**
 * Explicit LTR script subtags that override an otherwise RTL primary language
 * (e.g. "uz-Latn", "ug-Latn", "ku-Latn", "az-Latn", "pa-Guru").
 */
const EXPLICIT_LTR_SCRIPTS = new Set<string>([
  "latn",
  "cyrl",
  "deva",
  "guru",
  "grek",
  "hans",
  "hant",
  "jpan",
  "kore",
  "thai",
]);

interface IntlLocaleTextInfoLike {
  direction?: string;
}

interface IntlLocaleWithTextInfo extends Intl.Locale {
  getTextInfo?: () => IntlLocaleTextInfoLike;
  textInfo?: IntlLocaleTextInfoLike;
}

export function normalizeDirectionPreference(raw: unknown): DirectionPreference {
  if (raw === "ltr" || raw === "rtl" || raw === "auto") {
    return raw;
  }
  return "auto";
}

/**
 * Determines whether a BCP-47 language tag (or language name alias) is Right-to-Left.
 * Respects explicit script subtags (e.g. `ku-Arab` -> true, `ku-Latn` -> false),
 * uses modern `Intl.Locale` textInfo when available, and falls back deterministically.
 */
export function isRtlLanguageCode(rawCode: string | null | undefined): boolean {
  if (typeof rawCode !== "string") return false;
  const cleaned = rawCode.trim().replace(/_/g, "-").toLowerCase();
  if (!cleaned || cleaned === "auto") return false;

  const parts = cleaned.split("-").filter(Boolean);
  const primary = parts[0] ?? "";
  if (!primary) return false;

  // Check explicit 4-letter ISO 15924 script subtag first (takes highest precedence)
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i];
    if (part.length === 4) {
      if (RTL_SCRIPTS.has(part)) return true;
      if (EXPLICIT_LTR_SCRIPTS.has(part)) return false;
    }
  }

  if (RTL_PRIMARY_LANGUAGES.has(primary)) {
    return true;
  }

  // Consult standard Intl.Locale textInfo (2025/2026 ES Intl API) for any additional tags
  if (typeof Intl !== "undefined" && typeof Intl.Locale === "function") {
    try {
      const loc = new Intl.Locale(cleaned) as IntlLocaleWithTextInfo;
      const info =
        typeof loc.getTextInfo === "function" ? loc.getTextInfo() : loc.textInfo;
      if (info?.direction === "rtl") return true;
      if (info?.direction === "ltr") return false;
    } catch {
      // Ignore invalid BCP-47 tags cleanly
    }
  }

  return false;
}

/**
 * Checks whether a single Unicode code point is a strong Right-to-Left (R or AL) character
 * per Unicode Bidirectional Algorithm (UAX #9).
 */
function isStrongRtlCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0590 && cp <= 0x05ff) || // Hebrew
    (cp >= 0x0600 && cp <= 0x06ff) || // Arabic
    (cp >= 0x0700 && cp <= 0x074f) || // Syriac
    (cp >= 0x0750 && cp <= 0x077f) || // Arabic Supplement
    (cp >= 0x0780 && cp <= 0x07bf) || // Thaana
    (cp >= 0x07c0 && cp <= 0x07ff) || // NKo
    (cp >= 0x0800 && cp <= 0x085f) || // Samaritan / Mandaic
    (cp >= 0x0860 && cp <= 0x08ff) || // Syriac Supp & Arabic Extended-A/B
    (cp >= 0xfb1d && cp <= 0xfb4f) || // Hebrew Presentation Forms
    (cp >= 0xfb50 && cp <= 0xfdff) || // Arabic Presentation Forms-A
    (cp >= 0xfe70 && cp <= 0xfeff) || // Arabic Presentation Forms-B
    (cp >= 0x10800 && cp <= 0x10fff) || // Historic RTL scripts
    (cp >= 0x1e800 && cp <= 0x1e9ff) // Mende Kikakui / Adlam
  );
}

/**
 * Checks whether a Unicode code point is a strong Left-to-Right (L) character.
 */
function isStrongLtrCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0041 && cp <= 0x005a) || // A-Z
    (cp >= 0x0061 && cp <= 0x007a) || // a-z
    (cp >= 0x00c0 && cp <= 0x02af) || // Latin Extended
    (cp >= 0x0370 && cp <= 0x058f) || // Greek, Cyrillic, Armenian
    (cp >= 0x0900 && cp <= 0x137f) || // Indic, Thai, Georgian, Ethiopic
    (cp >= 0x1e00 && cp <= 0x1fff) || // Latin/Greek Extended Additional
    (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana & Katakana
    (cp >= 0x3400 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0xac00 && cp <= 0xd7af) // Hangul Syllables
  );
}

/**
 * Detects paragraph text direction using UAX #9 First-Strong character scan.
 * Skips whitespace, numbers, punctuation, symbols, and emojis.
 * Returns `null` if no strong directional character is found.
 */
export function detectTextDirection(
  text: string | null | undefined,
  maxScanChars = 512
): LocaleDirection | null {
  if (typeof text !== "string" || !text) return null;
  let scanned = 0;
  for (const ch of text) {
    if (scanned >= maxScanChars) break;
    scanned += 1;
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (isStrongRtlCodePoint(cp)) return "rtl";
    if (isStrongLtrCodePoint(cp)) return "ltr";
  }
  return null;
}

/**
 * Resolves the effective document `dir` ("ltr" | "rtl") from:
 * 1. Explicit user preference ("rtl" or "ltr")
 * 2. Active locale's declared metadata direction
 * 3. BCP-47 script/language fallback when metadata is omitted
 */
export function resolveDocumentDirection(
  localeDirection: LocaleDirection | undefined,
  preference: DirectionPreference,
  localeCode?: string
): LocaleDirection {
  if (preference === "rtl" || preference === "ltr") {
    return preference;
  }
  if (localeDirection === "rtl") return "rtl";
  if (localeDirection === "ltr") {
    // Respect explicit locale metadata unless it's an RTL code without explicit override
    return "ltr";
  }
  return isRtlLanguageCode(localeCode) ? "rtl" : "ltr";
}

/**
 * Resolves the optimal `dir` attribute for a translation input/output pane:
 * - Explicit RTL target/source language (e.g. Arabic, Hebrew, Farsi, Urdu, Uyghur) -> "rtl" immediately
 * - Explicit LTR target/source language (e.g. English, Portuguese, Japanese) -> "ltr"
 * - Auto-Detect ("auto") or unknown -> detects from actual text content, or "auto" when empty/neutral
 */
export function resolveTranslationPaneDirection(
  langCode: string | null | undefined,
  text: string | null | undefined
): TextDirection {
  const cleanCode = (langCode || "").trim().toLowerCase();
  if (cleanCode && cleanCode !== "auto") {
    return isRtlLanguageCode(cleanCode) ? "rtl" : "ltr";
  }
  return detectTextDirection(text) ?? "auto";
}

/**
 * Resolves a logical placement side ("inline-start" | "inline-end") into a physical side
 * for floating UI libraries (Base UI Tooltip, Floating UI, etc.).
 */
export function resolveLogicalSide(
  side: "top" | "bottom" | "left" | "right" | "inline-start" | "inline-end",
  dir: LocaleDirection
): "top" | "bottom" | "left" | "right" {
  if (side === "inline-start") return dir === "rtl" ? "right" : "left";
  if (side === "inline-end") return dir === "rtl" ? "left" : "right";
  return side;
}

/**
 * Applies `lang`, `dir`, and `data-dir` attributes cleanly to `<html>` and `<body>`.
 */
export function applyDocumentDirectionToDom(
  code: string,
  direction: LocaleDirection,
  preference: DirectionPreference
): void {
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  html.lang = code;
  html.dir = direction;
  html.dataset.dir = direction;
  html.dataset.dirPreference = preference;
  if (document.body) {
    document.body.dir = direction;
  }
}
