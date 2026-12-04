import type { PDFDocument, PDFFont, PDFPage, RGB } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import {
  decodeValidatedPdfFontPayload,
  hasNativeTauriRuntime,
  invokeNativeRustCommand,
  type PdfUnicodeFontPayload,
} from "../runtime/rustBackendBridge";

export const PDF_FONT_IDS = [
  "latin-regular",
  "latin-bold",
  "latin-italic",
  "cjk-jp",
  "cjk-sc",
  "cjk-kr",
  "arabic",
  "hebrew",
  "thai",
  "devanagari",
] as const;

export type PdfFontId = (typeof PDF_FONT_IDS)[number];

export type PdfFontLoader = (fontId: PdfFontId) => Promise<Uint8Array | null>;

export interface EmbeddedUnicodeFont {
  id: PdfFontId;
  font: PDFFont;
  charset: Set<number>;
}

export interface UnicodeFontBundle {
  regularChain: EmbeddedUnicodeFont[];
  boldChain: EmbeddedUnicodeFont[];
  italicChain: EmbeddedUnicodeFont[];
  embeddedFontIds: PdfFontId[];
}

export interface UnicodeTextRun {
  text: string;
  font: EmbeddedUnicodeFont;
}

export interface FitTextBoxOptions {
  text: string;
  fontChain: EmbeddedUnicodeFont[];
  maxWidth: number;
  maxHeight: number;
  initialFontSize: number;
  minFontSize?: number;
  preferredLineHeightRatio?: number;
}

export interface FitTextBoxResult {
  lines: string[];
  fontSize: number;
  lineHeight: number;
  totalHeight: number;
  overflowed: boolean;
}

const browserFontCache = new Map<PdfFontId, Uint8Array>();
const browserInFlight = new Map<PdfFontId, Promise<Uint8Array | null>>();

/* ------------------------------------------------ Script & Language Detection */

export interface DetectedTextScripts {
  hasHiraganaOrKatakana: boolean;
  hasHan: boolean;
  hasHangul: boolean;
  hasArabic: boolean;
  hasHebrew: boolean;
  hasThai: boolean;
  hasDevanagari: boolean;
  hasNonLatin1: boolean;
}

export function detectTextScripts(texts: readonly string[]): DetectedTextScripts {
  let hasHiraganaOrKatakana = false;
  let hasHan = false;
  let hasHangul = false;
  let hasArabic = false;
  let hasHebrew = false;
  let hasThai = false;
  let hasDevanagari = false;
  let hasNonLatin1 = false;

  for (const text of texts) {
    for (const ch of text) {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp > 0xff) {
        hasNonLatin1 = true;
      }
      if (
        (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana + Katakana
        (cp >= 0x31f0 && cp <= 0x31ff) || // Katakana Phonetic Extensions
        (cp >= 0xff65 && cp <= 0xff9f) // Halfwidth Katakana
      ) {
        hasHiraganaOrKatakana = true;
      } else if (
        (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
        (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Ext A
        (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility Ideographs
        (cp >= 0x3000 && cp <= 0x303f) || // CJK Symbols & Punctuation
        (cp >= 0xff01 && cp <= 0xff60) // Fullwidth ASCII/Punctuation
      ) {
        hasHan = true;
      } else if (
        (cp >= 0xac00 && cp <= 0xd7af) || // Hangul Syllables
        (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
        (cp >= 0x3130 && cp <= 0x318f) // Hangul Compatibility Jamo
      ) {
        hasHangul = true;
      } else if (
        (cp >= 0x0600 && cp <= 0x06ff) ||
        (cp >= 0x0750 && cp <= 0x077f) ||
        (cp >= 0x08a0 && cp <= 0x08ff) ||
        (cp >= 0xfb50 && cp <= 0xfdff) ||
        (cp >= 0xfe70 && cp <= 0xfeff)
      ) {
        hasArabic = true;
      } else if (
        (cp >= 0x0590 && cp <= 0x05ff) ||
        (cp >= 0xfb1d && cp <= 0xfb4f)
      ) {
        hasHebrew = true;
      } else if (cp >= 0x0e00 && cp <= 0x0e7f) {
        hasThai = true;
      } else if (cp >= 0x0900 && cp <= 0x097f) {
        hasDevanagari = true;
      }
    }
  }

  return {
    hasHiraganaOrKatakana,
    hasHan,
    hasHangul,
    hasArabic,
    hasHebrew,
    hasThai,
    hasDevanagari,
    hasNonLatin1,
  };
}

/**
 * Computes the minimal ordered list of TrueType font IDs required to render all strings
 * cleanly in Unicode with zero WinAnsi `?` fallbacks.
 */
export function detectRequiredFontIds(
  texts: readonly string[],
  options: {
    needBold?: boolean;
    needItalic?: boolean;
    targetLangCode?: string;
  } = {}
): PdfFontId[] {
  const scripts = detectTextScripts(texts);
  const lang = (options.targetLangCode ?? "").trim().toLowerCase();
  const ids: PdfFontId[] = [];
  const pushUnique = (id: PdfFontId) => {
    if (!ids.includes(id)) ids.push(id);
  };

  // Always embed crisp Latin/Cyrillic/Greek NotoSans Regular
  pushUnique("latin-regular");
  if (options.needBold) pushUnique("latin-bold");
  if (options.needItalic) pushUnique("latin-italic");

  const isJapanese = scripts.hasHiraganaOrKatakana || lang.startsWith("ja");
  const isKorean = scripts.hasHangul || lang.startsWith("ko");
  const isChinese =
    (scripts.hasHan && !scripts.hasHiraganaOrKatakana && !scripts.hasHangul) ||
    lang.startsWith("zh");

  if (isJapanese) pushUnique("cjk-jp");
  if (isKorean) pushUnique("cjk-kr");
  if (isChinese) pushUnique("cjk-sc");
  // If Han characters appear alongside Kana/Hangul, cjk-jp/cjk-kr already cover Kanji/Hanja,
  // but if neither matched, fall back to cjk-jp then cjk-sc.
  if (scripts.hasHan && !isJapanese && !isKorean && !isChinese) {
    pushUnique("cjk-jp");
  }

  if (scripts.hasArabic || lang.startsWith("ar") || lang.startsWith("fa") || lang.startsWith("ug")) {
    pushUnique("arabic");
  }
  if (scripts.hasHebrew || lang.startsWith("he") || lang.startsWith("iw")) {
    pushUnique("hebrew");
  }
  if (scripts.hasThai || lang.startsWith("th")) {
    pushUnique("thai");
  }
  if (scripts.hasDevanagari || lang.startsWith("hi") || lang.startsWith("mr")) {
    pushUnique("devanagari");
  }

  return ids;
}

/* ------------------------------------------- Text Normalization & RTL Support */

/**
 * Cleans control characters and tabs without stripping any valid Unicode script.
 */
export function normalizeUnicodePdfText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\u00A0/g, " ")
    .replace(/\t/g, "  ")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

function isRtlCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0590 && cp <= 0x05ff) || // Hebrew (letters, niqqud, cantillation, maqaf, geresh/gershayim)
    (cp >= 0xfb1d && cp <= 0xfb4f) || // Hebrew Presentation Forms (precomposed letter + dagesh/niqqud)
    (cp >= 0x0600 && cp <= 0x06ff) || // Arabic
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x08a0 && cp <= 0x08ff) ||
    (cp >= 0xfb50 && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff)
  );
}

function isInvisibleBidiControl(cp: number): boolean {
  return (
    cp === 0x061c || // Arabic Letter Mark (ALM)
    cp === 0x200e || // Left-to-Right Mark (LRM)
    cp === 0x200f || // Right-to-Left Mark (RLM)
    (cp >= 0x202a && cp <= 0x202e) || // LRE, RLE, PDF, LRO, RLO
    (cp >= 0x2066 && cp <= 0x2069) || // LRI, RLI, FSI, PDI
    cp === 0xfeff // BOM / ZWNBSP
  );
}

function stripInvisibleBidiControls(text: string): string {
  let needsStrip = false;
  for (const ch of text) {
    if (isInvisibleBidiControl(ch.codePointAt(0) ?? 0)) {
      needsStrip = true;
      break;
    }
  }
  if (!needsStrip) return text;
  return Array.from(text)
    .filter((ch) => !isInvisibleBidiControl(ch.codePointAt(0) ?? 0))
    .join("");
}

/**
 * Decomposes Hebrew Presentation Forms (`U+FB1D..U+FB4F`) via canonical NFD when
 * the loaded font charset lacks the precomposed code point, preventing `?` glyphs
 * while preserving full niqqud/dagesh marks attached to the base Hebrew consonant.
 */
export function normalizeHebrewPresentationForms(
  text: string,
  supportedCharset?: ReadonlySet<number>
): string {
  if (!supportedCharset) return text;
  let out = "";
  let changed = false;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0xfb1d && cp <= 0xfb4f && !supportedCharset.has(cp)) {
      const decomposed = ch.normalize("NFD");
      if (decomposed !== ch) {
        out += decomposed;
        changed = true;
        continue;
      }
    }
    out += ch;
  }
  return changed ? out : text;
}

/**
 * Detects first-strong paragraph/line base direction (`"rtl"` for Hebrew/Arabic/RLM,
 * `"ltr"` otherwise) for automatic PDF text alignment.
 */
export function detectLineBaseDirection(text: string): "ltr" | "rtl" {
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x200f || cp === 0x061c || isRtlCodePoint(cp)) {
      return "rtl";
    }
    if (cp === 0x200e || isStrongLtrCodePoint(cp)) {
      return "ltr";
    }
  }
  return "ltr";
}

/**
 * Full Unicode Arabic contextual shaping table [isolated, final, initial, medial]
 * covering standard Arabic (U+0621–U+064A, Presentation Forms-B U+FE80–U+FEF4) and
 * extended Persian/Urdu/Uyghur/Maghrebi letters (Presentation Forms-A U+FB50–U+FBFF).
 */
const ARABIC_FORMS: Readonly<Record<number, readonly [number, number, number, number]>> = {
  // Core Arabic alphabet (Presentation Forms-B)
  0x0621: [0xfe80, 0xfe80, 0xfe80, 0xfe80], // ء (non-joining)
  0x0622: [0xfe81, 0xfe82, 0xfe81, 0xfe82], // آ
  0x0623: [0xfe83, 0xfe84, 0xfe83, 0xfe84], // أ
  0x0624: [0xfe85, 0xfe86, 0xfe85, 0xfe86], // ؤ
  0x0625: [0xfe87, 0xfe88, 0xfe87, 0xfe88], // إ
  0x0626: [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c], // ئ
  0x0627: [0xfe8d, 0xfe8e, 0xfe8d, 0xfe8e], // ا
  0x0628: [0xfe8f, 0xfe90, 0xfe91, 0xfe92], // ب
  0x0629: [0xfe93, 0xfe94, 0xfe93, 0xfe94], // ة
  0x062a: [0xfe95, 0xfe96, 0xfe97, 0xfe98], // ت
  0x062b: [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c], // ث
  0x062c: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0], // ج
  0x062d: [0xfea1, 0xfea2, 0xfea3, 0xfea4], // ح
  0x062e: [0xfea5, 0xfea6, 0xfea7, 0xfea8], // خ
  0x062f: [0xfea9, 0xfeaa, 0xfea9, 0xfeaa], // د
  0x0630: [0xfeab, 0xfeac, 0xfeab, 0xfeac], // ذ
  0x0631: [0xfead, 0xfeae, 0xfead, 0xfeae], // ر
  0x0632: [0xfeaf, 0xfeb0, 0xfeaf, 0xfeb0], // ز
  0x0633: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4], // س
  0x0634: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8], // ش
  0x0635: [0xfeb9, 0xfeba, 0xfebb, 0xfebc], // ص
  0x0636: [0xfebd, 0xfebe, 0xfebf, 0xfec0], // ض
  0x0637: [0xfec1, 0xfec2, 0xfec3, 0xfec4], // ط
  0x0638: [0xfec5, 0xfec6, 0xfec7, 0xfec8], // ظ
  0x0639: [0xfec9, 0xfeca, 0xfecb, 0xfecc], // ع
  0x063a: [0xfecd, 0xfece, 0xfecf, 0xfed0], // غ
  0x0641: [0xfed1, 0xfed2, 0xfed3, 0xfed4], // ف
  0x0642: [0xfed5, 0xfed6, 0xfed7, 0xfed8], // ق
  0x0643: [0xfed9, 0xfeda, 0xfedb, 0xfedc], // ك
  0x0644: [0xfedd, 0xfede, 0xfedf, 0xfee0], // ل
  0x0645: [0xfee1, 0xfee2, 0xfee3, 0xfee4], // م
  0x0646: [0xfee5, 0xfee6, 0xfee7, 0xfee8], // ن
  0x0647: [0xfee9, 0xfeea, 0xfeeb, 0xfeec], // ه
  0x0648: [0xfeed, 0xfeee, 0xfeed, 0xfeee], // و
  0x0649: [0xfeef, 0xfef0, 0xfeef, 0xfef0], // ى
  0x064a: [0xfef1, 0xfef2, 0xfef3, 0xfef4], // ي
  // Extended Persian / Urdu / Uyghur / Maghrebi Arabic (Presentation Forms-A)
  0x0671: [0xfb50, 0xfb51, 0xfb50, 0xfb51], // ٱ Alef Wasla
  0x0679: [0xfb66, 0xfb67, 0xfb68, 0xfb69], // ٹ Tteh
  0x067e: [0xfb56, 0xfb57, 0xfb58, 0xfb59], // پ Peh
  0x0686: [0xfb7a, 0xfb7b, 0xfb7c, 0xfb7d], // چ Tcheh
  0x0688: [0xfb88, 0xfb89, 0xfb88, 0xfb89], // ڈ Ddal
  0x0691: [0xfb8c, 0xfb8d, 0xfb8c, 0xfb8d], // ڑ Rreh
  0x0698: [0xfb8a, 0xfb8b, 0xfb8a, 0xfb8b], // ژ Jeh
  0x06a4: [0xfb6a, 0xfb6b, 0xfb6c, 0xfb6d], // ڤ Veh
  0x06a9: [0xfb8e, 0xfb8f, 0xfb90, 0xfb91], // ک Keheh
  0x06ad: [0xfbd3, 0xfbd4, 0xfbd5, 0xfbd6], // ڭ Ng
  0x06af: [0xfb92, 0xfb93, 0xfb94, 0xfb95], // گ Gaf
  0x06ba: [0xfb9e, 0xfb9f, 0xfb9e, 0xfb9f], // ں Noon Ghunna
  0x06be: [0xfbaa, 0xfbab, 0xfbac, 0xfbad], // ھ Heh Doachashmee
  0x06c0: [0xfba4, 0xfba5, 0xfba4, 0xfba5], // ۀ Heh with Yeh Above
  0x06c1: [0xfba6, 0xfba7, 0xfba8, 0xfba9], // ہ Heh Goal
  0x06c6: [0xfbd9, 0xfbda, 0xfbd9, 0xfbda], // ۆ Oe
  0x06c7: [0xfbd7, 0xfbd8, 0xfbd7, 0xfbd8], // ۇ U
  0x06c8: [0xfbdb, 0xfbdc, 0xfbdb, 0xfbdc], // ۈ Yu
  0x06cb: [0xfbde, 0xfbdf, 0xfbde, 0xfbdf], // ۋ Ve
  0x06cc: [0xfbfc, 0xfbfd, 0xfbfe, 0xfbff], // ی Farsi Yeh
  0x06d0: [0xfbe4, 0xfbe5, 0xfbe6, 0xfbe7], // ې E
  0x06d2: [0xfbae, 0xfbaf, 0xfbae, 0xfbaf], // ے Yeh Barree
};

/** Mandatory Lam (U+0644) + Alef variant ligatures: [isolated, final]. */
const LAM_ALEF_LIGATURES: Readonly<Record<number, readonly [number, number]>> = {
  0x0622: [0xfef5, 0xfef6], // لآ
  0x0623: [0xfef7, 0xfef8], // لأ
  0x0625: [0xfef9, 0xfefa], // لإ
  0x0627: [0xfefb, 0xfefc], // لا
};

const ARABIC_NON_JOINING = new Set<number>([0x0621, 0x200c]); // Hamza, ZWNJ
const ARABIC_JOIN_CAUSING = new Set<number>([0x0640, 0x200d]); // Tatweel/Kashida, ZWJ

const ARABIC_RIGHT_JOIN_ONLY = new Set<number>([
  0x0622, 0x0623, 0x0624, 0x0625, 0x0627, 0x0629, 0x062f, 0x0630, 0x0631, 0x0632, 0x0648, 0x0649,
  0x0671, 0x0688, 0x0691, 0x0698, 0x06ba, 0x06c0, 0x06c6, 0x06c7, 0x06c8, 0x06cb, 0x06d2,
]);

const BIDI_MIRROR_PAIRS: Readonly<Record<string, string>> = {
  "(": ")",
  ")": "(",
  "[": "]",
  "]": "[",
  "{": "}",
  "}": "{",
  "<": ">",
  ">": "<",
  "«": "»",
  "»": "«",
  "‹": "›",
  "›": "‹",
};

function isCombiningTransparentMark(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) || // General Latin combining diacritics
    (cp >= 0x0591 && cp <= 0x05bd) || // Hebrew cantillation + niqqud
    cp === 0x05bf ||
    cp === 0x05c1 ||
    cp === 0x05c2 ||
    cp === 0x05c4 ||
    cp === 0x05c5 ||
    cp === 0x05c7 ||
    (cp >= 0x0610 && cp <= 0x061a) || // Arabic honorific marks
    (cp >= 0x064b && cp <= 0x065f) || // Arabic Harakat / Tashkeel
    cp === 0x0670 || // Arabic superscript Alef
    (cp >= 0x06d6 && cp <= 0x06dc) || // Quranic annotation marks
    (cp >= 0x06df && cp <= 0x06e4) ||
    cp === 0x06e7 ||
    cp === 0x06e8 ||
    (cp >= 0x06ea && cp <= 0x06ed)
  );
}

function canArabicJoinLeft(cp: number): boolean {
  if (ARABIC_JOIN_CAUSING.has(cp)) return true;
  if (ARABIC_NON_JOINING.has(cp) || ARABIC_RIGHT_JOIN_ONLY.has(cp)) return false;
  return Boolean(ARABIC_FORMS[cp]);
}

function canArabicJoinRight(cp: number): boolean {
  if (ARABIC_JOIN_CAUSING.has(cp)) return true;
  if (ARABIC_NON_JOINING.has(cp)) return false;
  return Boolean(ARABIC_FORMS[cp]);
}

function findPrevNonTransparentCp(cps: readonly number[], index: number): number {
  for (let i = index - 1; i >= 0; i--) {
    if (!isCombiningTransparentMark(cps[i])) {
      return cps[i];
    }
  }
  return 0;
}

function findNextNonTransparentIndex(cps: readonly number[], index: number): number {
  for (let i = index + 1; i < cps.length; i++) {
    if (!isCombiningTransparentMark(cps[i])) {
      return i;
    }
  }
  return -1;
}

/**
 * Performs full Unicode Arabic contextual shaping (Isolated / Final / Initial / Medial)
 * with mandatory Lam-Alef ligatures, transparent Harakat/Tashkeel handling, Tatweel/ZWJ/ZWNJ
 * rules, and optional font-charset fallback so missing Presentation Forms never emit `?`.
 */
export function shapeArabicText(
  text: string,
  supportedCharset?: ReadonlySet<number>
): string {
  const chars = Array.from(text);
  const cps = chars.map((c) => c.codePointAt(0) ?? 0);
  const out: string[] = [];

  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i];

    // Strip invisible join control chars after their joining influence has been applied
    if (cp === 0x200c || cp === 0x200d) {
      continue;
    }

    const forms = ARABIC_FORMS[cp];
    if (!forms) {
      out.push(chars[i]);
      continue;
    }

    const prevCp = findPrevNonTransparentCp(cps, i);
    const nextIdx = findNextNonTransparentIndex(cps, i);
    const nextCp = nextIdx >= 0 ? cps[nextIdx] : 0;

    // Mandatory Lam-Alef ligature (skipping intervening transparent Harakat)
    if (cp === 0x0644 && nextIdx >= 0) {
      const lig = LAM_ALEF_LIGATURES[nextCp];
      if (lig) {
        const prevConnects = canArabicJoinLeft(prevCp);
        const targetLigCp = prevConnects ? lig[1] : lig[0];
        if (!supportedCharset || supportedCharset.has(targetLigCp)) {
          out.push(String.fromCodePoint(targetLigCp));
          // Preserve any transparent Harakat that appeared between Lam and Alef
          for (let k = i + 1; k < nextIdx; k++) {
            out.push(chars[k]);
          }
          i = nextIdx;
          continue;
        }
      }
    }

    const prevConnects = canArabicJoinRight(cp) && canArabicJoinLeft(prevCp);
    const nextConnects = canArabicJoinLeft(cp) && canArabicJoinRight(nextCp);

    const formIndex =
      prevConnects && nextConnects
        ? 3
        : prevConnects
          ? 1
          : nextConnects
            ? 2
            : 0;
    const targetCp = forms[formIndex];
    if (!supportedCharset || supportedCharset.has(targetCp)) {
      out.push(String.fromCodePoint(targetCp));
    } else {
      out.push(chars[i]);
    }
  }

  return out.join("");
}

function isStrongLtrCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0041 && cp <= 0x005a) || // A-Z
    (cp >= 0x0061 && cp <= 0x007a) || // a-z
    (cp >= 0x00c0 && cp <= 0x02af) || // Latin Extended
    (cp >= 0x0370 && cp <= 0x052f) || // Greek + Cyrillic
    (cp >= 0x0900 && cp <= 0x0e7f) || // Indic + Thai
    (cp >= 0x3040 && cp <= 0x9fff) || // CJK + Kana
    (cp >= 0xac00 && cp <= 0xd7af) // Hangul
  );
}

function isDigitCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0030 && cp <= 0x0039) || // ASCII 0-9
    (cp >= 0x0660 && cp <= 0x0669) || // Arabic-Indic ٠-٩
    (cp >= 0x06f0 && cp <= 0x06f9) // Extended Arabic-Indic ۰-۹
  );
}

type BidiClusterClass = "rtl" | "ltr" | "num" | "neutral";

interface GraphemeCluster {
  text: string;
  baseCp: number;
  cls: BidiClusterClass;
}

function groupIntoBidiClusters(text: string): GraphemeCluster[] {
  const chars = Array.from(text);
  const clusters: GraphemeCluster[] = [];

  for (const ch of chars) {
    const cp = ch.codePointAt(0) ?? 0;
    // Honor LRM/RLM/ALM as zero-width directional anchors (empty rendered text so PDF never emits '?'),
    // and drop other invisible Bidi format overrides/isolates cleanly.
    if (cp === 0x200f || cp === 0x061c) {
      clusters.push({ text: "", baseCp: cp, cls: "rtl" });
      continue;
    }
    if (cp === 0x200e) {
      clusters.push({ text: "", baseCp: cp, cls: "ltr" });
      continue;
    }
    if (isInvisibleBidiControl(cp)) {
      continue;
    }
    if (isCombiningTransparentMark(cp) && clusters.length > 0 && clusters[clusters.length - 1].text.length > 0) {
      clusters[clusters.length - 1].text += ch;
      continue;
    }
    const cls: BidiClusterClass = isRtlCodePoint(cp)
      ? "rtl"
      : isStrongLtrCodePoint(cp)
        ? "ltr"
        : isDigitCodePoint(cp)
          ? "num"
          : "neutral";
    clusters.push({ text: ch, baseCp: cp, cls });
  }

  return clusters;
}

function isNumericConnector(ch: string): boolean {
  return ch === "." || ch === "," || ch === ":" || ch === "/" || ch === "-" || ch === "%" || ch === "+";
}

function mirrorRtlCluster(cluster: GraphemeCluster): string {
  if (cluster.text.length === 1) {
    return BIDI_MIRROR_PAIRS[cluster.text] ?? cluster.text;
  }
  return cluster.text;
}

function buildCombinedCharset(
  fontChain?: readonly EmbeddedUnicodeFont[]
): ReadonlySet<number> | undefined {
  if (!fontChain || fontChain.length === 0) return undefined;
  const union = new Set<number>();
  for (const f of fontChain) {
    for (const cp of f.charset) {
      union.add(cp);
    }
  }
  return union;
}

/**
 * Reorders RTL segments visually for PDF left-to-right drawing using first-strong base direction:
 * - Applies full Unicode Arabic contextual shaping (Presentation Forms-A/B + Lam-Alef ligatures
 *   + transparent Harakat + Tatweel/ZWJ/ZWNJ) before visual Bidi reordering.
 * - Preserves grapheme clusters so Harakat/Niqqud stay attached to their base glyph.
 * - Preserves embedded LTR words and numeric runs (e.g. `Hibi 2026`) in natural LTR order.
 * - Mirrors paired brackets (`()`, `[]`, `{}`, `«»`) in RTL contexts.
 */
export function prepareVisualLineForPdf(
  line: string,
  supportedCharset?: ReadonlySet<number>
): string {
  let hasRtl = false;
  let hasArabic = false;
  let hasHebrewPresentation = false;
  let baseDir: "ltr" | "rtl" | null = null;

  for (const ch of line) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x200f || cp === 0x061c) {
      hasRtl = true;
      if (baseDir === null) baseDir = "rtl";
      continue;
    }
    if (cp === 0x200e) {
      if (baseDir === null) baseDir = "ltr";
      continue;
    }
    if (isRtlCodePoint(cp)) {
      hasRtl = true;
      if (baseDir === null) baseDir = "rtl";
      if (
        (cp >= 0x0600 && cp <= 0x06ff) ||
        (cp >= 0x0750 && cp <= 0x077f) ||
        (cp >= 0x08a0 && cp <= 0x08ff)
      ) {
        hasArabic = true;
      } else if (cp >= 0xfb1d && cp <= 0xfb4f) {
        hasHebrewPresentation = true;
      }
    } else if (baseDir === null && isStrongLtrCodePoint(cp)) {
      baseDir = "ltr";
    }
  }
  if (!hasRtl) return stripInvisibleBidiControls(line);

  const effectiveBaseDir: "ltr" | "rtl" = baseDir ?? "rtl";
  const hebrewSafe = hasHebrewPresentation
    ? normalizeHebrewPresentationForms(line, supportedCharset)
    : line;
  const shaped = hasArabic ? shapeArabicText(hebrewSafe, supportedCharset) : hebrewSafe;
  const clusters = groupIntoBidiClusters(shaped);
  if (clusters.length === 0) return stripInvisibleBidiControls(shaped);

  // Step 1: Resolve each cluster to an effective directional level ("ltr" or "rtl")
  const resolved: Array<"ltr" | "rtl"> = new Array(clusters.length);

  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i];
    if (c.cls === "rtl") {
      resolved[i] = "rtl";
    } else if (c.cls === "ltr" || c.cls === "num") {
      resolved[i] = "ltr";
    } else {
      // Neutral punctuation/whitespace: bind numeric separators inside numbers as LTR,
      // otherwise resolve from surrounding strong/numeric context falling back to baseDir.
      const prev = i > 0 ? clusters[i - 1] : null;
      const next = i + 1 < clusters.length ? clusters[i + 1] : null;
      if (
        prev?.cls === "num" &&
        next?.cls === "num" &&
        isNumericConnector(c.text)
      ) {
        resolved[i] = "ltr";
        continue;
      }

      let prevStrong: "ltr" | "rtl" | null = null;
      for (let j = i - 1; j >= 0; j--) {
        if (clusters[j].cls === "rtl") {
          prevStrong = "rtl";
          break;
        }
        if (clusters[j].cls === "ltr" || clusters[j].cls === "num") {
          prevStrong = "ltr";
          break;
        }
      }

      let nextStrong: "ltr" | "rtl" | null = null;
      for (let j = i + 1; j < clusters.length; j++) {
        if (clusters[j].cls === "rtl") {
          nextStrong = "rtl";
          break;
        }
        if (clusters[j].cls === "ltr" || clusters[j].cls === "num") {
          nextStrong = "ltr";
          break;
        }
      }

      if (prevStrong && nextStrong && prevStrong === nextStrong) {
        resolved[i] = prevStrong;
      } else {
        resolved[i] = effectiveBaseDir;
      }
    }
  }

  // Step 2: Group adjacent clusters with the same resolved direction into visual runs
  interface VisualRun {
    dir: "ltr" | "rtl";
    clusters: GraphemeCluster[];
  }
  const runs: VisualRun[] = [];
  for (let i = 0; i < clusters.length; i++) {
    const dir = resolved[i];
    const last = runs[runs.length - 1];
    if (last && last.dir === dir) {
      last.clusters.push(clusters[i]);
    } else {
      runs.push({ dir, clusters: [clusters[i]] });
    }
  }

  // Step 3: Format each run (LTR stays in order; RTL reverses clusters and mirrors paired brackets)
  const renderedRuns = runs.map((run) => {
    if (run.dir === "ltr") {
      return run.clusters.map((c) => c.text).join("");
    }
    return run.clusters
      .slice()
      .reverse()
      .map((c) => mirrorRtlCluster(c))
      .join("");
  });

  if (effectiveBaseDir === "rtl") {
    return renderedRuns.reverse().join("");
  }
  return renderedRuns.join("");
}

/* ------------------------------------------- Font Loading & Subsetting */

async function defaultBrowserFontLoader(fontId: PdfFontId): Promise<Uint8Array | null> {
  const cached = browserFontCache.get(fontId);
  if (cached) return cached;

  const existing = browserInFlight.get(fontId);
  if (existing) return existing;

  const task = (async (): Promise<Uint8Array | null> => {
    try {
      // 1. Tauri desktop runtime: resolve pinned TrueType font directly from Rust (zero Express)
      if (hasNativeTauriRuntime()) {
        const rustPayload = await invokeNativeRustCommand<PdfUnicodeFontPayload>(
          "get_pdf_unicode_font",
          { fontId }
        );
        const rustBytes = decodeValidatedPdfFontPayload(rustPayload);
        if (rustBytes) {
          browserFontCache.set(fontId, rustBytes);
          return rustBytes;
        }
      }

      // 2. Web preview runtime: fetch binary TTF stream from local Express endpoint
      if (typeof fetch !== "function") return null;
      const resp = await fetch(`/api/fonts/pdf/${encodeURIComponent(fontId)}`, {
        method: "GET",
      });
      if (!resp.ok) return null;
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (bytes.byteLength < 12) return null;
      browserFontCache.set(fontId, bytes);
      return bytes;
    } catch {
      return null;
    } finally {
      browserInFlight.delete(fontId);
    }
  })();

  browserInFlight.set(fontId, task);
  return task;
}

async function resolveDefaultFontLoader(): Promise<PdfFontLoader> {
  if (typeof window !== "undefined") {
    return defaultBrowserFontLoader;
  }
  // In Node.js (unit tests / SSR), resolve directly via server pdfFontProvider without network round-trip
  try {
    const provider = await import("../../../server/services/pdfFontProvider");
    return (id: PdfFontId) => provider.resolveServerPdfFontBytes(id);
  } catch {
    return async () => null;
  }
}

export async function embedUnicodeFontBundle(
  pdf: PDFDocument,
  requiredIds: readonly PdfFontId[],
  customLoader?: PdfFontLoader
): Promise<UnicodeFontBundle | null> {
  const loader = customLoader ?? (await resolveDefaultFontLoader());
  const loaded = new Map<PdfFontId, Uint8Array>();

  const uniqueIds = Array.from(new Set(requiredIds));
  const fetchedEntries = await Promise.all(
    uniqueIds.map(async (id) => ({ id, bytes: await loader(id) }))
  );

  for (const entry of fetchedEntries) {
    if (entry.bytes && entry.bytes.byteLength >= 12) {
      loaded.set(entry.id, entry.bytes);
    }
  }

  if (loaded.size === 0) {
    return null;
  }

  pdf.registerFontkit(fontkit);
  const embeddedMap = new Map<PdfFontId, EmbeddedUnicodeFont>();

  for (const [id, bytes] of loaded.entries()) {
    try {
      const font = await pdf.embedFont(bytes, { subset: true });
      const charset = new Set<number>(font.getCharacterSet());
      embeddedMap.set(id, { id, font, charset });
    } catch {
      // Skip incompatible font cleanly; other fonts in the chain still serve
    }
  }

  if (embeddedMap.size === 0) {
    return null;
  }

  const pickChain = (preferredOrder: PdfFontId[]): EmbeddedUnicodeFont[] => {
    const chain: EmbeddedUnicodeFont[] = [];
    const seen = new Set<PdfFontId>();
    for (const id of preferredOrder) {
      const f = embeddedMap.get(id);
      if (f && !seen.has(id)) {
        seen.add(id);
        chain.push(f);
      }
    }
    for (const [id, f] of embeddedMap.entries()) {
      if (!seen.has(id)) {
        seen.add(id);
        chain.push(f);
      }
    }
    return chain;
  };

  const scriptPriority: PdfFontId[] = uniqueIds.filter(
    (id) => id !== "latin-regular" && id !== "latin-bold" && id !== "latin-italic"
  );

  return {
    regularChain: pickChain(["latin-regular", ...scriptPriority, "latin-bold", "latin-italic"]),
    boldChain: pickChain(["latin-bold", "latin-regular", ...scriptPriority]),
    italicChain: pickChain(["latin-italic", "latin-regular", ...scriptPriority]),
    embeddedFontIds: Array.from(embeddedMap.keys()),
  };
}

/* ---------------------------------- Per-Run Multi-Script Font Segmentation */

export function fontSupportsChar(font: EmbeddedUnicodeFont, ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  if (cp === 0x20) return true;
  return font.charset.has(cp);
}

/**
 * Splits a string into contiguous runs, selecting the highest-priority font in `fontChain`
 * that actually contains each glyph. Tracks whether any glyph lacked coverage across all fonts.
 */
export function segmentTextByFont(
  text: string,
  fontChain: readonly EmbeddedUnicodeFont[]
): { runs: UnicodeTextRun[]; missingGlyphCount: number } {
  if (!text || fontChain.length === 0) {
    return { runs: [], missingGlyphCount: 0 };
  }

  const runs: UnicodeTextRun[] = [];
  let currentFont: EmbeddedUnicodeFont | null = null;
  let buffer = "";
  let missingGlyphCount = 0;

  const flush = () => {
    if (buffer && currentFont) {
      runs.push({ text: buffer, font: currentFont });
    }
    buffer = "";
  };

  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    // Spaces inherit current font to keep runs unified
    if (cp === 0x20 && currentFont) {
      buffer += ch;
      continue;
    }

    let chosen: EmbeddedUnicodeFont | null = null;
    for (const candidate of fontChain) {
      if (fontSupportsChar(candidate, ch)) {
        chosen = candidate;
        break;
      }
    }

    if (!chosen) {
      missingGlyphCount++;
      chosen = fontChain[0];
    }

    if (currentFont && chosen.id !== currentFont.id) {
      flush();
    }
    currentFont = chosen;
    buffer += ch;
  }
  flush();

  return { runs, missingGlyphCount };
}

export function measureUnicodeTextWidth(
  text: string,
  fontChain: readonly EmbeddedUnicodeFont[],
  fontSize: number
): number {
  if (!text || fontChain.length === 0) return 0;
  const visual = prepareVisualLineForPdf(text, buildCombinedCharset(fontChain));
  const { runs } = segmentTextByFont(visual, fontChain);
  let total = 0;
  for (const run of runs) {
    try {
      total += run.font.font.widthOfTextAtSize(run.text, fontSize);
    } catch {
      total += run.text.length * fontSize * 0.6;
    }
  }
  return total;
}

export function drawUnicodeLine(
  page: PDFPage,
  text: string,
  options: {
    x: number;
    y: number;
    size: number;
    fontChain: readonly EmbeddedUnicodeFont[];
    color: RGB;
    maxWidth?: number;
    align?: "left" | "center" | "right";
  }
): { width: number; missingGlyphCount: number } {
  const visual = prepareVisualLineForPdf(text, buildCombinedCharset(options.fontChain));
  const { runs, missingGlyphCount } = segmentTextByFont(visual, options.fontChain);
  if (runs.length === 0) {
    return { width: 0, missingGlyphCount: 0 };
  }

  let totalWidth = 0;
  const runWidths: number[] = [];
  for (const run of runs) {
    let w = 0;
    try {
      w = run.font.font.widthOfTextAtSize(run.text, options.size);
    } catch {
      w = run.text.length * options.size * 0.6;
    }
    runWidths.push(w);
    totalWidth += w;
  }

  let cursorX = options.x;
  if (options.maxWidth && options.align === "center" && totalWidth < options.maxWidth) {
    cursorX = options.x + (options.maxWidth - totalWidth) / 2;
  } else if (options.maxWidth && options.align === "right" && totalWidth < options.maxWidth) {
    cursorX = options.x + (options.maxWidth - totalWidth);
  }

  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.text) {
      page.drawText(run.text, {
        x: cursorX,
        y: options.y,
        size: options.size,
        font: run.font.font,
        color: options.color,
      });
    }
    cursorX += runWidths[i];
  }

  return { width: totalWidth, missingGlyphCount };
}

/* -------------------------- CJK + Kinsoku Shori Unicode Line Wrapping */

function isCjkBreakableChar(cp: number): boolean {
  return (
    (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana + Katakana
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Ext A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0xff01 && cp <= 0xff60)
  );
}

// Kinsoku Shori: characters prohibited at the start of a wrapped line
const NO_LINE_START = new Set<string>([
  "。", "、", "，", "．", "・", "：", "；", "？", "！", "）", "」", "』", "】", "》", "〉", "〕",
  "ー", "っ", "ゃ", "ゅ", "ょ", "ッ", "ャ", "ュ", "ョ", ".", ",", ";", ":", "!", "?", ")", "]", "}",
]);

// Kinsoku Shori: opening brackets prohibited at the end of a wrapped line
const NO_LINE_END = new Set<string>(["（", "「", "『", "【", "《", "〈", "〔", "(", "[", "{"]);

/**
 * Tokenizes Unicode text into atomic wrapping units:
 * - Latin/Cyrillic/Arabic/numeric runs stay grouped as words
 * - CJK characters break individually while attaching Kinsoku punctuation
 */
export function tokenizeForUnicodeWrap(paragraph: string): string[] {
  const tokens: string[] = [];
  const chars = Array.from(paragraph);
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];
    if (/\s/.test(ch)) {
      // Collapse runs of whitespace to a single space token
      while (i < chars.length && /\s/.test(chars[i])) i++;
      if (tokens.length > 0) tokens.push(" ");
      continue;
    }

    const cp = ch.codePointAt(0) ?? 0;
    if (isCjkBreakableChar(cp)) {
      let unit = ch;
      i++;
      // Attach opening bracket to the following character so it never strands at line end
      if (NO_LINE_END.has(unit) && i < chars.length && !/\s/.test(chars[i])) {
        unit += chars[i];
        i++;
      }
      // Attach trailing prohibited line-start punctuation to this CJK unit
      while (i < chars.length && NO_LINE_START.has(chars[i])) {
        unit += chars[i];
        i++;
      }
      tokens.push(unit);
    } else {
      // Non-CJK word until whitespace or CJK character
      let word = ch;
      i++;
      while (i < chars.length) {
        const next = chars[i];
        const nextCp = next.codePointAt(0) ?? 0;
        if (/\s/.test(next)) break;
        if (isCjkBreakableChar(nextCp) && !NO_LINE_START.has(next)) break;
        word += next;
        i++;
      }
      tokens.push(word);
    }
  }

  return tokens;
}

export function wrapUnicodeTextLines(
  text: string,
  fontChain: readonly EmbeddedUnicodeFont[],
  fontSize: number,
  maxWidth: number
): string[] {
  const safeMaxWidth = Math.max(24, maxWidth);
  const normalized = normalizeUnicodePdfText(text);
  const paragraphs = normalized.split("\n");
  const out: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      out.push("");
      continue;
    }

    const tokens = tokenizeForUnicodeWrap(trimmed);
    let current = "";

    for (const token of tokens) {
      if (token === " ") {
        if (current && !current.endsWith(" ")) {
          // Only append space if next token fits or let candidate check decide
          current += " ";
        }
        continue;
      }

      const candidate = current ? `${current}${token}` : token;
      const candWidth = measureUnicodeTextWidth(candidate.trimEnd(), fontChain, fontSize);
      if (candWidth <= safeMaxWidth) {
        current = candidate;
      } else {
        const cleanCurrent = current.trimEnd();
        if (cleanCurrent) {
          out.push(cleanCurrent);
        }

        // Hard-break single over-wide token (e.g., long URL) cleanly by grapheme
        if (measureUnicodeTextWidth(token, fontChain, fontSize) > safeMaxWidth) {
          let chunk = "";
          for (const ch of Array.from(token)) {
            if (chunk && measureUnicodeTextWidth(chunk + ch, fontChain, fontSize) > safeMaxWidth) {
              out.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        } else {
          current = token;
        }
      }
    }

    const finalLine = current.trimEnd();
    if (finalLine) {
      out.push(finalLine);
    }
  }

  return out;
}

/**
 * Adaptive layout-fitting solver for in-place PDF reconstruction:
 * Finds the largest readable font size <= `initialFontSize` that wraps `text`
 * cleanly within `maxWidth x maxHeight`, tightening line spacing gently before
 * scaling down font size.
 */
export function fitTextToBox(options: FitTextBoxOptions): FitTextBoxResult {
  const maxWidth = Math.max(28, options.maxWidth);
  const maxHeight = Math.max(10, options.maxHeight);
  const initialSize = Math.max(6, Math.min(48, options.initialFontSize));
  const minSize = Math.max(5.5, Math.min(initialSize, options.minFontSize ?? initialSize * 0.58));
  const baseRatio = options.preferredLineHeightRatio ?? 1.24;

  // Try candidate (fontSize, lineHeightRatio) pairs from best typography to most compact
  const sizeSteps: number[] = [];
  const stepCount = 12;
  for (let i = 0; i <= stepCount; i++) {
    const size = initialSize - ((initialSize - minSize) * i) / stepCount;
    sizeSteps.push(Math.round(size * 20) / 20);
  }

  let bestFit: FitTextBoxResult | null = null;

  for (const fontSize of sizeSteps) {
    const lines = wrapUnicodeTextLines(options.text, options.fontChain, fontSize, maxWidth);
    const ratios = [baseRatio, Math.max(1.12, baseRatio - 0.08), 1.06];

    for (const ratio of ratios) {
      const lineHeight = fontSize * ratio;
      const totalHeight = lines.length <= 1 ? fontSize * 1.1 : (lines.length - 1) * lineHeight + fontSize * 1.1;
      const result: FitTextBoxResult = {
        lines,
        fontSize,
        lineHeight,
        totalHeight,
        overflowed: totalHeight > maxHeight + 1.5,
      };
      bestFit = result;
      if (!result.overflowed) {
        return result;
      }
    }
  }

  return (
    bestFit ?? {
      lines: [options.text],
      fontSize: minSize,
      lineHeight: minSize * 1.1,
      totalHeight: minSize * 1.1,
      overflowed: true,
    }
  );
}
