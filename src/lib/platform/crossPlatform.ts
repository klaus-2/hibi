import type { NormalizedBbox, OcrLineBox, OcrStructuredResult, OcrWordBox } from "@/lib/ocrWorkspace";
import type { SpellcheckMatch, SpellcheckToken } from "@/lib/spellcheck";
import { translateNow } from "@/lib/i18n/i18nEngine";

export type HostPlatform = "windows" | "macos" | "linux" | "unknown";

export type NativeEngineStatus = "available" | "fallback" | "unavailable";

export interface NativeSubsystemCapability {
  id: "ocr" | "tts" | "spellcheck";
  engineId: string;
  engineLabel: string;
  status: NativeEngineStatus;
  nativeAvailable: boolean;
  detail: string;
  version?: string | null;
  itemCount?: number;
  languages?: string[];
  latencyMs?: number;
  installHint?: string;
}

export interface PlatformCapabilitiesSnapshot {
  platform: HostPlatform;
  arch: string;
  osRelease?: string;
  runtime: "tauri" | "node-server" | "web-client";
  checkedAt: string;
  ocr: NativeSubsystemCapability;
  tts: NativeSubsystemCapability;
  spellcheck: NativeSubsystemCapability;
}

export interface EnchantDictInfo {
  tag: string;
  provider: string;
}

/* =========================================================================
 * PLATFORM NORMALIZATION & LABELS
 * ========================================================================= */

export function normalizeHostPlatform(raw: string | undefined | null): HostPlatform {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "win32" || s === "windows" || s.startsWith("win")) return "windows";
  if (s === "darwin" || s === "macos" || s === "osx" || s.includes("mac")) return "macos";
  if (s === "linux" || s === "freebsd" || s === "openbsd" || s === "netbsd") return "linux";
  return "unknown";
}

export function formatPlatformDisplayName(platform: HostPlatform): string {
  switch (platform) {
    case "windows":
      return "Windows";
    case "macos":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return translateNow("ui_system.platform_cross", undefined, "Multiplataforma");
  }
}

export function formatNativeOcrProviderLabel(platform: HostPlatform): string {
  switch (platform) {
    case "macos":
      return translateNow(
        "ui_system.ocr_provider_macos",
        undefined,
        "Local (macOS Vision / WASM)"
      );
    case "linux":
      return translateNow(
        "ui_system.ocr_provider_linux",
        undefined,
        "Local (Tesseract / WASM)"
      );
    case "windows":
      return translateNow(
        "ui_system.ocr_provider_windows",
        undefined,
        "Local (WinRT / WASM)"
      );
    default:
      return translateNow("ui_system.ocr_provider_os", undefined, "Local (SO / WASM)");
  }
}

/* =========================================================================
 * STRICT CLI ARGUMENT SANITIZERS (ZERO SHELL / ZERO FLAG INJECTION)
 * ========================================================================= */

const SAFE_TESS_LANG_RE = /^[a-zA-Z][a-zA-Z0-9_]{1,15}(?:\+[a-zA-Z][a-zA-Z0-9_]{1,15}){0,3}$/;
const SAFE_ENCHANT_TAG_RE = /^[a-zA-Z]{2,3}(?:[_-][a-zA-Z0-9]{2,8}){0,2}$/;
const SAFE_VOICE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9 ._()+:/-]{0,95}$/;

export function isSafeTesseractLang(lang: string): boolean {
  const clean = lang.trim();
  if (!clean || clean.startsWith("-") || clean.includes("..")) return false;
  return SAFE_TESS_LANG_RE.test(clean);
}

export function isSafeEnchantTag(tag: string): boolean {
  const clean = tag.trim();
  if (!clean || clean.startsWith("-") || clean.includes("..")) return false;
  return SAFE_ENCHANT_TAG_RE.test(clean);
}

export function isSafeVoiceIdentifier(id: string): boolean {
  const clean = id.trim();
  if (!clean || clean.startsWith("-") || clean.includes("..") || clean.includes("[[") || clean.includes("]]")) {
    return false;
  }
  return SAFE_VOICE_ID_RE.test(clean);
}

/**
 * Neutralizes macOS `say` embedded speech command delimiters (`[[ ... ]]`)
 * inside untrusted text so user input can never inject `[[inpt ...]]` or `[[slnc ...]]`.
 */
export function sanitizeMacOsSayText(text: string): string {
  return text
    .replace(/\u0000/g, "")
    .replace(/\[\[/g, "[ [")
    .replace(/\]\]/g, "] ]")
    .trim();
}

/* =========================================================================
 * OCR LANGUAGE MAPPERS (TESSERACT & APPLE VISION)
 * ========================================================================= */

const OCR_TO_TESSERACT: Readonly<Record<string, string>> = {
  auto: "eng",
  eng: "eng",
  en: "eng",
  "en-us": "eng",
  "en-gb": "eng",
  por: "por",
  pt: "por",
  "pt-br": "por",
  "pt-pt": "por",
  spa: "spa",
  es: "spa",
  fre: "fra",
  fra: "fra",
  fr: "fra",
  ger: "deu",
  deu: "deu",
  de: "deu",
  ita: "ita",
  it: "ita",
  rus: "rus",
  ru: "rus",
  jpn: "jpn",
  ja: "jpn",
  kor: "kor",
  ko: "kor",
  chs: "chi_sim",
  "zh-cn": "chi_sim",
  "zh-hans": "chi_sim",
  chi_sim: "chi_sim",
  cht: "chi_tra",
  "zh-tw": "chi_tra",
  "zh-hant": "chi_tra",
  chi_tra: "chi_tra",
  ara: "ara",
  ar: "ara",
  bul: "bul",
  hrv: "hrv",
  cze: "ces",
  ces: "ces",
  dan: "dan",
  dut: "nld",
  nld: "nld",
  fin: "fin",
  gre: "ell",
  ell: "ell",
  heb: "heb",
  hun: "hun",
  ind: "ind",
  nor: "nor",
  pol: "pol",
  ron: "ron",
  slv: "slv",
  swe: "swe",
  tha: "tha",
  tur: "tur",
  ukr: "ukr",
  vie: "vie",
};

const OCR_TO_APPLE_VISION: Readonly<Record<string, readonly string[]>> = {
  auto: [],
  eng: ["en-US"],
  en: ["en-US"],
  por: ["pt-BR", "pt-PT", "en-US"],
  pt: ["pt-BR", "pt-PT", "en-US"],
  spa: ["es-ES", "es-MX", "en-US"],
  es: ["es-ES", "en-US"],
  fre: ["fr-FR", "en-US"],
  fra: ["fr-FR", "en-US"],
  fr: ["fr-FR", "en-US"],
  ger: ["de-DE", "en-US"],
  deu: ["de-DE", "en-US"],
  de: ["de-DE", "en-US"],
  ita: ["it-IT", "en-US"],
  it: ["it-IT", "en-US"],
  rus: ["ru-RU", "en-US"],
  ru: ["ru-RU", "en-US"],
  jpn: ["ja-JP", "en-US"],
  ja: ["ja-JP", "en-US"],
  kor: ["ko-KR", "en-US"],
  ko: ["ko-KR", "en-US"],
  chs: ["zh-Hans", "en-US"],
  "zh-cn": ["zh-Hans", "en-US"],
  cht: ["zh-Hant", "en-US"],
  "zh-tw": ["zh-Hant", "en-US"],
  ukr: ["uk-UA", "en-US"],
  ara: ["ar-SA", "en-US"],
  tha: ["th-TH", "en-US"],
  vie: ["vi-VN", "en-US"],
  tur: ["tr-TR", "en-US"],
  pol: ["pl-PL", "en-US"],
  dut: ["nl-NL", "en-US"],
  nld: ["nl-NL", "en-US"],
  swe: ["sv-SE", "en-US"],
  nor: ["nb-NO", "en-US"],
  dan: ["da-DK", "en-US"],
  fin: ["fi-FI", "en-US"],
  cze: ["cs-CZ", "en-US"],
  ron: ["ro-RO", "en-US"],
  hun: ["hu-HU", "en-US"],
  ind: ["id-ID", "en-US"],
};

export function mapOcrCodeToTesseractLang(
  ocrLangCode: string,
  installedLangs?: readonly string[]
): string {
  const raw = (ocrLangCode || "").trim().toLowerCase().replace(/_/g, "-");
  const mapped =
    OCR_TO_TESSERACT[raw] ??
    OCR_TO_TESSERACT[raw.replace(/-/g, "_")] ??
    (isSafeTesseractLang(ocrLangCode.trim()) ? ocrLangCode.trim() : "eng");

  if (!installedLangs || installedLangs.length === 0) {
    return mapped;
  }

  const installedSet = new Set(installedLangs.map((l) => l.trim()).filter(Boolean));
  if (installedSet.has(mapped)) return mapped;
  if (mapped !== "eng" && installedSet.has("eng")) return "eng";
  const firstUsable = installedLangs.find((l) => l !== "osd" && isSafeTesseractLang(l));
  return firstUsable ?? mapped;
}

export function mapOcrCodeToAppleVisionLangs(ocrLangCode: string): string[] {
  const raw = (ocrLangCode || "").trim().toLowerCase().replace(/_/g, "-");
  if (!raw || raw === "auto") return [];
  const exact = OCR_TO_APPLE_VISION[raw];
  if (exact) return [...exact];
  const base = raw.split("-")[0] ?? "";
  if (base && OCR_TO_APPLE_VISION[base]) {
    return [...OCR_TO_APPLE_VISION[base]];
  }
  if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(raw)) {
    return [raw, "en-US"];
  }
  return ["en-US"];
}

export function parseTesseractListLangs(stdout: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.toLowerCase().startsWith("list of available languages")) continue;
    if (!isSafeTesseractLang(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

/* =========================================================================
 * OCR STRUCTURED OUTPUT PARSERS (TESSERACT TSV & MACOS VISION JSON)
 * ========================================================================= */

function clampUnit(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function clampBbox(x: number, y: number, w: number, h: number): NormalizedBbox {
  const nx = Math.max(0, Math.min(0.995, Number.isFinite(x) ? x : 0));
  const ny = Math.max(0, Math.min(0.995, Number.isFinite(y) ? y : 0));
  const nw = Math.max(0.005, Math.min(1 - nx, Number.isFinite(w) ? w : 0.05));
  const nh = Math.max(0.005, Math.min(1 - ny, Number.isFinite(h) ? h : 0.025));
  return {
    x: Number(nx.toFixed(6)),
    y: Number(ny.toFixed(6)),
    w: Number(nw.toFixed(6)),
    h: Number(nh.toFixed(6)),
  };
}

export interface TesseractTsvParseOptions {
  languageCode: string;
  imageWidth: number;
  imageHeight: number;
  elapsedMs: number;
  providerId?: string;
  providerLabel?: string;
}

/**
 * Parses `tesseract <img_path> stdout -l <lang> --oem 1 --psm 3 tsv` output
 * into pixel-accurate normalized line & word bounding boxes with real confidence scores.
 */
export function parseTesseractTsvToStructuredOcr(
  tsv: string,
  opts: TesseractTsvParseOptions
): OcrStructuredResult {
  const imgW = Math.max(1, Math.round(opts.imageWidth || 1000));
  const imgH = Math.max(1, Math.round(opts.imageHeight || 1000));

  interface RawTsvWord {
    text: string;
    left: number;
    top: number;
    width: number;
    height: number;
    conf: number;
  }

  const lineGroups = new Map<string, RawTsvWord[]>();
  const lineOrder: string[] = [];

  for (const rawLine of tsv.split(/\r?\n/)) {
    if (!rawLine) continue;
    const cols = rawLine.split("\t");
    if (cols.length < 12) continue;
    if (cols[0] === "level") continue;

    const level = Number(cols[0]);
    if (level !== 5) continue; // level 5 = word

    const text = cols.slice(11).join("\t").trim();
    if (!text) continue;

    const pageNum = cols[1] ?? "1";
    const blockNum = cols[2] ?? "0";
    const parNum = cols[3] ?? "0";
    const lineNum = cols[4] ?? "0";
    const left = Number(cols[6]);
    const top = Number(cols[7]);
    const width = Number(cols[8]);
    const height = Number(cols[9]);
    const rawConf = Number(cols[10]);

    if (!Number.isFinite(left) || !Number.isFinite(top) || width <= 0 || height <= 0) {
      continue;
    }

    const conf = Number.isFinite(rawConf) && rawConf >= 0 ? clampUnit(rawConf / 100) : 0;
    const key = `${pageNum}:${blockNum}:${parNum}:${lineNum}`;
    let bucket = lineGroups.get(key);
    if (!bucket) {
      bucket = [];
      lineGroups.set(key, bucket);
      lineOrder.push(key);
    }
    bucket.push({ text, left, top, width, height, conf });
  }

  const lines: OcrLineBox[] = [];
  const lineTexts: string[] = [];
  let cursor = 0;

  for (const key of lineOrder) {
    const rawWords = lineGroups.get(key);
    if (!rawWords || rawWords.length === 0) continue;

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = 0;
    let maxY = 0;
    let confSum = 0;
    let confCount = 0;

    const lineIdx = lines.length;
    const words: OcrWordBox[] = [];

    for (let wi = 0; wi < rawWords.length; wi++) {
      const w = rawWords[wi];
      if (w.left < minX) minX = w.left;
      if (w.top < minY) minY = w.top;
      if (w.left + w.width > maxX) maxX = w.left + w.width;
      if (w.top + w.height > maxY) maxY = w.top + w.height;
      if (w.conf > 0) {
        confSum += w.conf;
        confCount++;
      }

      words.push({
        id: `tess-w-${lineIdx}-${wi}`,
        text: w.text,
        bbox: clampBbox(w.left / imgW, w.top / imgH, w.width / imgW, w.height / imgH),
        confidence: Number(w.conf.toFixed(4)),
      });
    }

    const lineText = rawWords.map((w) => w.text).join(" ").trim();
    if (!lineText) continue;

    const avgConf = confCount > 0 ? Number((confSum / confCount).toFixed(4)) : 0;
    const textStart = cursor;
    const textEnd = cursor + lineText.length;

    lines.push({
      id: `tess-line-${lineIdx + 1}`,
      lineIndex: lineIdx,
      text: lineText,
      bbox: clampBbox(minX / imgW, minY / imgH, (maxX - minX) / imgW, (maxY - minY) / imgH),
      confidence: avgConf,
      words,
      textStart,
      textEnd,
    });
    lineTexts.push(lineText);
    cursor = textEnd + 1;
  }

  return {
    text: lineTexts.join("\n"),
    lines,
    providerId: opts.providerId ?? "native",
    providerLabel: opts.providerLabel ?? "Linux Tesseract OCR",
    languageCode: opts.languageCode,
    imageWidth: imgW,
    imageHeight: imgH,
    elapsedMs: Math.max(1, Math.round(opts.elapsedMs)),
    engineKind: "linux-tesseract",
    geometrySource: "real",
  };
}

export interface MacOsVisionParseOptions {
  languageCode: string;
  imageWidth: number;
  imageHeight: number;
  elapsedMs: number;
  providerId?: string;
  providerLabel?: string;
}

interface VisionRawWord {
  text?: unknown;
  x?: unknown;
  y?: unknown;
  w?: unknown;
  h?: unknown;
  confidence?: unknown;
}

interface VisionRawLine {
  text?: unknown;
  x?: unknown;
  y?: unknown;
  w?: unknown;
  h?: unknown;
  confidence?: unknown;
  words?: unknown;
}

/**
 * Parses JSON output emitted by macOS Vision (`VNRecognizeTextRequest`),
 * flipping Apple's bottom-left normalized coordinate origin (`y=0` at bottom)
 * into top-left web/canvas coordinates (`y_top = 1 - y_vision - h`).
 */
export function parseMacOsVisionJsonToStructuredOcr(
  rawJson: string,
  opts: MacOsVisionParseOptions
): OcrStructuredResult {
  const parsed: unknown = JSON.parse(rawJson);
  const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const width =
    typeof obj.width === "number" && obj.width > 0 ? Math.round(obj.width) : Math.max(1, opts.imageWidth);
  const height =
    typeof obj.height === "number" && obj.height > 0 ? Math.round(obj.height) : Math.max(1, opts.imageHeight);
  const rawLines = Array.isArray(obj.lines) ? (obj.lines as VisionRawLine[]) : [];
  const origin = obj.coordinateOrigin === "top-left" ? "top-left" : "bottom-left";

  const convertY = (rawY: number, rawH: number): number =>
    origin === "bottom-left" ? 1 - rawY - rawH : rawY;

  const lines: OcrLineBox[] = [];
  const lineTexts: string[] = [];
  let cursor = 0;

  for (const item of rawLines) {
    if (!item || typeof item !== "object") continue;
    const text = typeof item.text === "string" ? item.text.trim() : "";
    if (!text) continue;

    const rawX = typeof item.x === "number" ? item.x : 0;
    const rawY = typeof item.y === "number" ? item.y : 0;
    const rawW = typeof item.w === "number" ? item.w : 0.1;
    const rawH = typeof item.h === "number" ? item.h : 0.03;
    const lineConf =
      typeof item.confidence === "number" && Number.isFinite(item.confidence)
        ? Number(clampUnit(item.confidence).toFixed(4))
        : 0;

    const lineIdx = lines.length;
    const lineBbox = clampBbox(rawX, convertY(rawY, rawH), rawW, rawH);

    const words: OcrWordBox[] = [];
    if (Array.isArray(item.words)) {
      for (const rawWItem of item.words as VisionRawWord[]) {
        if (!rawWItem || typeof rawWItem !== "object") continue;
        const wt = typeof rawWItem.text === "string" ? rawWItem.text.trim() : "";
        if (!wt) continue;
        const wx = typeof rawWItem.x === "number" ? rawWItem.x : rawX;
        const wy = typeof rawWItem.y === "number" ? rawWItem.y : rawY;
        const ww = typeof rawWItem.w === "number" ? rawWItem.w : 0.05;
        const wh = typeof rawWItem.h === "number" ? rawWItem.h : rawH;
        const wConf =
          typeof rawWItem.confidence === "number" && Number.isFinite(rawWItem.confidence)
            ? Number(clampUnit(rawWItem.confidence).toFixed(4))
            : lineConf;
        words.push({
          id: `vision-w-${lineIdx}-${words.length}`,
          text: wt,
          bbox: clampBbox(wx, convertY(wy, wh), ww, wh),
          confidence: wConf,
        });
      }
    }

    const textStart = cursor;
    const textEnd = cursor + text.length;
    lines.push({
      id: `vision-line-${lineIdx + 1}`,
      lineIndex: lineIdx,
      text,
      bbox: lineBbox,
      confidence: lineConf,
      words,
      textStart,
      textEnd,
    });
    lineTexts.push(text);
    cursor = textEnd + 1;
  }

  return {
    text: lineTexts.join("\n"),
    lines,
    providerId: opts.providerId ?? "native",
    providerLabel: opts.providerLabel ?? "macOS Vision OCR",
    languageCode: opts.languageCode,
    imageWidth: width,
    imageHeight: height,
    elapsedMs: Math.max(1, Math.round(opts.elapsedMs)),
    engineKind: "macos-vision",
    geometrySource: "real",
  };
}

/* =========================================================================
 * SPELLCHECK CROSS-PLATFORM PARSERS (ENCHANT & MACOS NSSpellChecker)
 * ========================================================================= */

/**
 * Parses `enchant-lsmod-2 -list-dicts` stdout lines such as:
 *   `en_US (hunspell)`
 *   `pt_BR (nuspell)`
 *   `fr_FR (aspell)`
 */
export function parseEnchantLsmodDicts(stdout: string): EnchantDictInfo[] {
  const out: EnchantDictInfo[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = /^([a-zA-Z]{2,3}(?:[_-][a-zA-Z0-9]{2,8}){0,2})\s*(?:\(([^)]+)\))?/.exec(line);
    if (!m) continue;
    const rawTag = m[1];
    if (!isSafeEnchantTag(rawTag)) continue;
    const canonical = rawTag.replace(/-/g, "_");
    const key = canonical.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      tag: canonical,
      provider: (m[2] ?? "enchant").trim() || "enchant",
    });
  }
  out.sort((a, b) => a.tag.localeCompare(b.tag));
  return out;
}

/**
 * Parses ispell-compatible `-a` pipe output emitted by both `enchant-2 -a` and `hunspell -a`
 * when fed one word per line (`^word`), mapping each misspelled entry back to exact UTF-16 token spans.
 */
export function parseIspellPipeOutput(
  stdout: string,
  tokens: readonly SpellcheckToken[],
  maxSuggestions = 6
): SpellcheckMatch[] {
  const results: Array<{ misspelled: boolean; suggestions: string[] }> = [];
  const rawLines = stdout.split(/\r?\n/);

  for (const rawLine of rawLines) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith("@(#)")) continue;
    const lead = line[0];
    if (lead === "*" || lead === "+" || lead === "-") {
      results.push({ misspelled: false, suggestions: [] });
    } else if (lead === "&") {
      const colonIdx = line.indexOf(":");
      const suggestions =
        colonIdx >= 0
          ? line
              .slice(colonIdx + 1)
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, maxSuggestions)
          : [];
      results.push({ misspelled: true, suggestions });
    } else if (lead === "#" || lead === "?") {
      results.push({ misspelled: true, suggestions: [] });
    }
  }

  const matches: SpellcheckMatch[] = [];
  const count = Math.min(tokens.length, results.length);
  for (let i = 0; i < count; i++) {
    if (!results[i].misspelled) continue;
    const tok = tokens[i];
    matches.push({
      word: tok.word,
      start: tok.start,
      end: tok.end,
      suggestions: results[i].suggestions,
    });
  }
  return matches;
}

/**
 * Parses JSON output from macOS `NSSpellChecker` helper, validating UTF-16 ranges against `text`.
 */
export function parseMacOsSpellcheckJson(
  rawJson: string,
  text: string,
  maxSuggestions = 6
): SpellcheckMatch[] {
  const parsed: unknown = JSON.parse(rawJson);
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).matches)
      ? ((parsed as Record<string, unknown>).matches as unknown[])
      : [];

  const out: SpellcheckMatch[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const start = Number(rec.start);
    const end = Number(rec.end);
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
    if (start < 0 || end <= start || end > text.length) continue;
    const word = text.slice(start, end);
    if (!word.trim()) continue;
    const suggestions = Array.isArray(rec.suggestions)
      ? rec.suggestions
          .filter((s): s is string => typeof s === "string")
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && s !== word)
          .slice(0, maxSuggestions)
      : [];
    out.push({ word, start, end, suggestions });
  }
  return out;
}

/* =========================================================================
 * TTS CROSS-PLATFORM ARGUMENT BUILDERS (MACOS say & LINUX espeak-ng/espeak)
 * ========================================================================= */

export interface MacOsSayArgsOptions {
  text: string;
  voiceName?: string | null;
  rate?: number;
  pitch?: number;
  volume?: number;
  outputWavPath?: string | null;
}

/**
 * Builds safe argv for macOS `/usr/bin/say`.
 * Applies rate (`-r`), optional voice (`-v`), optional WAV file output (`-o` + `--data-format`),
 * and safe embedded pitch/volume directives (`[[pbas ...]]`, `[[volm ...]]`) only when needed.
 */
export function buildMacOsSayArgs(opts: MacOsSayArgsOptions): string[] {
  const safeText = sanitizeMacOsSayText(opts.text);
  const rate = Math.min(2.0, Math.max(0.5, Number.isFinite(opts.rate) ? (opts.rate as number) : 1.0));
  const pitch = Math.min(2.0, Math.max(0.5, Number.isFinite(opts.pitch) ? (opts.pitch as number) : 1.0));
  const volume = Math.min(1.0, Math.max(0.0, Number.isFinite(opts.volume) ? (opts.volume as number) : 1.0));
  const wpm = Math.round(180 * rate);

  const args: string[] = [];
  if (opts.voiceName && isSafeVoiceIdentifier(opts.voiceName)) {
    args.push("-v", opts.voiceName.trim());
  }
  args.push("-r", String(wpm));

  if (opts.outputWavPath && opts.outputWavPath.trim()) {
    args.push("-o", opts.outputWavPath.trim(), "--data-format=LEI16@22050");
  }

  let payload = safeText;
  const prefixes: string[] = [];
  if (Math.abs(pitch - 1.0) > 0.04) {
    // Apple Speech Synthesis Manager baseline pitch (`pbas`) defaults around 44–50 Hz-equivalent MIDI scale
    const pbas = Math.round(Math.max(20, Math.min(90, 50 * pitch)));
    prefixes.push(`[[pbas ${pbas}]]`);
  }
  if (Math.abs(volume - 1.0) > 0.04) {
    prefixes.push(`[[volm ${volume.toFixed(2)}]]`);
  }
  if (prefixes.length > 0) {
    payload = `${prefixes.join(" ")} ${safeText}`;
  }

  args.push("--", payload);
  return args;
}

export interface LinuxEspeakArgsOptions {
  text: string;
  voiceId?: string | null;
  langCode?: string | null;
  rate?: number;
  pitch?: number;
  volume?: number;
  stdoutWav?: boolean;
}

/**
 * Builds safe argv for Linux `espeak-ng` / `espeak`.
 */
export function buildLinuxEspeakArgs(opts: LinuxEspeakArgsOptions): string[] {
  const rate = Math.min(2.0, Math.max(0.5, Number.isFinite(opts.rate) ? (opts.rate as number) : 1.0));
  const pitch = Math.min(2.0, Math.max(0.5, Number.isFinite(opts.pitch) ? (opts.pitch as number) : 1.0));
  const volume = Math.min(1.0, Math.max(0.0, Number.isFinite(opts.volume) ? (opts.volume as number) : 1.0));

  const wpm = Math.round(175 * rate);
  const p = Math.max(0, Math.min(99, Math.round(50 * pitch)));
  const amp = Math.max(0, Math.min(200, Math.round(volume * 200)));

  const args: string[] = [];

  const rawVoice = (opts.voiceId ?? "").replace(/^espeak:/i, "").trim();
  const rawLang = (opts.langCode ?? "").trim().replace(/_/g, "-").toLowerCase();
  const voiceArg =
    rawVoice && isSafeVoiceIdentifier(rawVoice)
      ? rawVoice
      : rawLang && rawLang !== "auto" && isSafeEnchantTag(rawLang)
        ? rawLang
        : "";

  if (voiceArg) {
    args.push("-v", voiceArg);
  }
  args.push("-s", String(wpm), "-p", String(p), "-a", String(amp));
  if (opts.stdoutWav) {
    args.push("--stdout");
  }
  args.push("--", opts.text.replace(/\u0000/g, "").trim());
  return args;
}
