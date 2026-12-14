/**
 * Hibi Offline ABBYY Lingvo DSL Dictionary Parser (Dec 2026)
 *
 * Full `.dsl` / `.dsl.dz` / `.dsl.gz` parser supporting:
 * - Automatic encoding detection: UTF-16LE (BOM `FF FE`), UTF-16BE (BOM `FE FF`),
 *   UTF-8 with or without BOM (`EF BB BF`), plus Gzip/DictZip decompression
 * - Header directives: `#NAME`, `#INDEX_LANGUAGE`, `#CONTENTS_LANGUAGE`
 * - Stacked multi-headword cards, optional `(...)` expansion (e.g. `colo(u)r` -> `color`, `colour`),
 *   unsorted `{...}` stripping (e.g. `{to }run` -> `run`), and backslash escape handling (`\[`, `\]`, `\(`, `\{`)
 * - Full DSL body markup parsing: `[t]...[/t]` phonetic reading, `[p]...[/p]` POS/label,
 *   `[ex]...[/ex]` example, `[ref]...[/ref]` & `<<...>>` cross-references, `[trn]...[/trn]`
 *   & `[mN]` indentation blocks, stripping styling tags (`[b]`, `[i]`, `[u]`, `[c ...]`, `[*]`, `[s]...[/s]`, `[lang ...]`)
 */

import { gunzipBytes, isGzipMagic } from "./yomitanParser";
import {
  OFFLINE_DICT_MAX_ROWS,
  type OfflineDictEntry,
} from "./offlineDictTypes";

const MAX_DSL_HEADWORD_EXPANSIONS = 8;

export interface DslParseResult {
  title: string;
  sourceLang: string;
  targetLang: string;
  encoding: "utf-8" | "utf-16le" | "utf-16be";
  compression: "none" | "dictzip" | "gzip";
  entries: OfflineDictEntry[];
  skippedCount: number;
  variantCount: number;
  parseMs: number;
  rawByteSize: number;
}

const DSL_LANGUAGE_MAP: Readonly<Record<string, string>> = {
  english: "EN",
  portuguese: "PT-BR",
  "portuguese (brazil)": "PT-BR",
  spanish: "ES",
  french: "FR",
  german: "DE",
  italian: "IT",
  japanese: "JP",
  korean: "KO",
  chinese: "ZH",
  russian: "RU",
  arabic: "AR",
  dutch: "NL",
  polish: "PL",
  turkish: "TR",
  ukrainian: "UK",
  vietnamese: "VI",
  latin: "LA",
};

function normalizeDslLang(raw: string, fallback: string): string {
  const clean = raw.trim().replace(/^["']|["']$/g, "");
  if (!clean) return fallback;
  return DSL_LANGUAGE_MAP[clean.toLowerCase()] ?? clean.slice(0, 6).toUpperCase();
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Decodes raw `.dsl` or `.dsl.dz`/`.dsl.gz` bytes with UTF-16LE / UTF-16BE / UTF-8 BOM handling.
 */
export async function decodeDslBytes(bytes: Uint8Array): Promise<{
  text: string;
  encoding: "utf-8" | "utf-16le" | "utf-16be";
  compression: "none" | "dictzip" | "gzip";
}> {
  let compression: "none" | "dictzip" | "gzip" = "none";
  let raw = bytes;
  if (isGzipMagic(bytes)) {
    const isDz =
      bytes.byteLength >= 16 &&
      (bytes[3] & 0x04) !== 0 &&
      bytes[12] === 0x52 &&
      bytes[13] === 0x41;
    compression = isDz ? "dictzip" : "gzip";
    raw = await gunzipBytes(bytes);
  }

  if (raw.byteLength >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    return {
      text: new TextDecoder("utf-16le").decode(raw.subarray(2)),
      encoding: "utf-16le",
      compression,
    };
  }
  if (raw.byteLength >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    return {
      text: new TextDecoder("utf-16be").decode(raw.subarray(2)),
      encoding: "utf-16be",
      compression,
    };
  }
  const offset =
    raw.byteLength >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf ? 3 : 0;
  return {
    text: new TextDecoder("utf-8").decode(offset > 0 ? raw.subarray(offset) : raw),
    encoding: "utf-8",
    compression,
  };
}

/**
 * Fast heuristic check for ABBYY Lingvo DSL text content.
 */
export function isDslTextContent(rawText: string): boolean {
  if (!rawText) return false;
  const head = rawText.replace(/^\uFEFF/, "").slice(0, 4096);
  if (/^#NAME\s+"/im.test(head) || /^#INDEX_LANGUAGE\s+"/im.test(head)) {
    return true;
  }
  // Fallback heuristic: non-indented headword followed by tab/space indented line containing DSL tags
  return /^[^\s#][^\r\n]{0,80}\r?\n[ \t]+\[(?:m\d|trn|b|i|p|t|ex)\b/m.test(head);
}

/**
 * Unescapes DSL backslash escapes (`\[`, `\]`, `\(`, `\)`, `\{`, `\}`, `\\`) using placeholder tokens
 * during tag stripping, then restores literal characters.
 */
function unescapeDsl(input: string): string {
  return input.replace(/\\([\\[\](){}<>@~])/g, "$1");
}

/**
 * Expands DSL headword optional `(...)` groups and strips unsorted `{...}` segments.
 * Example: `colo(u)r` -> `["colour", "color"]`; `{to }run` -> `["run", "to run"]`.
 */
export function expandDslHeadword(rawHeadword: string): string[] {
  // Preserve escaped parens/braces temporarily
  const ESC_LP = "\uE001";
  const ESC_RP = "\uE002";
  const ESC_LB = "\uE003";
  const ESC_RB = "\uE004";

  const masked = rawHeadword
    .replace(/\\\(/g, ESC_LP)
    .replace(/\\\)/g, ESC_RP)
    .replace(/\\\{/g, ESC_LB)
    .replace(/\\\}/g, ESC_RB);

  const restore = (s: string): string =>
    collapseWs(
      unescapeDsl(
        s
          .replaceAll(ESC_LP, "(")
          .replaceAll(ESC_RP, ")")
          .replaceAll(ESC_LB, "{")
          .replaceAll(ESC_RB, "}")
      )
    );

  // Strip unsorted {...} text for primary sortable headword, and also keep full version if distinct
  const strippedBraces = masked.replace(/\{[^}]*\}/g, "");
  const keptBraces = masked.replace(/[{}]/g, "");

  const expandParens = (input: string): string[] => {
    let variants = [input];
    const optRe = /\(([^()]+)\)/;
    let guard = 0;
    while (guard < 4 && variants.length < MAX_DSL_HEADWORD_EXPANSIONS) {
      let expanded = false;
      const next: string[] = [];
      for (const v of variants) {
        const m = optRe.exec(v);
        if (m) {
          expanded = true;
          const withOpt = v.slice(0, m.index) + m[1] + v.slice(m.index + m[0].length);
          const withoutOpt = v.slice(0, m.index) + v.slice(m.index + m[0].length);
          next.push(withOpt, withoutOpt);
        } else {
          next.push(v);
        }
        if (next.length >= MAX_DSL_HEADWORD_EXPANSIONS) break;
      }
      variants = next;
      if (!expanded) break;
      guard += 1;
    }
    return variants;
  };

  const results: string[] = [];
  const pushUnique = (s: string) => {
    const clean = restore(s);
    if (clean && !results.includes(clean)) results.push(clean);
  };

  for (const v of expandParens(strippedBraces)) pushUnique(v);
  if (keptBraces !== strippedBraces) {
    for (const v of expandParens(keptBraces)) pushUnique(v);
  }
  return results;
}

function stripDslTags(input: string): string {
  const ESC_LB = "\uE010";
  const ESC_RB = "\uE011";
  const masked = input.replace(/\\\[/g, ESC_LB).replace(/\\\]/g, ESC_RB);
  const cleaned = masked
    // Remove media tags [s]audio.wav[/s]
    .replace(/\[s\][\s\S]*?\[\/s\]/gi, "")
    // Remove opening/closing DSL tags ([b], [/b], [m1], [c darkgreen], [lang id=1033], [*], [!trs], etc.)
    .replace(/\[\/?[a-z*!][^\]]*\]/gi, "")
    // Unwrap <<cross-reference>> markers
    .replace(/<<([^>]+)>>/g, "$1");
  return collapseWs(
    unescapeDsl(cleaned.replaceAll(ESC_LB, "[").replaceAll(ESC_RB, "]"))
  );
}

function parseDslCardBody(lines: string[]): {
  definition: string;
  reading?: string;
  partOfSpeech?: string;
  example?: string;
  refs: string[];
} {
  let reading: string | undefined;
  const posSet: string[] = [];
  const examples: string[] = [];
  const refs: string[] = [];
  const defLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Extract [t]...[/t] phonetic transcription
    const transRe = /\[t\]([\s\S]*?)\[\/t\]/gi;
    let tm = transRe.exec(line);
    while (tm !== null) {
      const cleaned = stripDslTags(tm[1]);
      if (cleaned && !reading) reading = cleaned;
      tm = transRe.exec(line);
    }

    // Extract [p]...[/p] part-of-speech labels
    const posRe = /\[p\]([\s\S]*?)\[\/p\]/gi;
    let pm = posRe.exec(line);
    while (pm !== null) {
      const cleaned = stripDslTags(pm[1]);
      if (cleaned && !posSet.includes(cleaned)) posSet.push(cleaned);
      pm = posRe.exec(line);
    }

    // Extract [ref]...[/ref] and <<...>> references
    const refRe = /\[ref\]([\s\S]*?)\[\/ref\]|<<([^>]+)>>/gi;
    let rm = refRe.exec(line);
    while (rm !== null) {
      const cleaned = stripDslTags(rm[1] ?? rm[2] ?? "");
      if (cleaned && !refs.includes(cleaned)) refs.push(cleaned);
      rm = refRe.exec(line);
    }

    // Extract [ex]...[/ex] examples
    const exRe = /\[ex\]([\s\S]*?)\[\/ex\]/gi;
    let em = exRe.exec(line);
    while (em !== null) {
      const cleaned = stripDslTags(em[1]);
      if (cleaned && !examples.includes(cleaned)) examples.push(cleaned);
      em = exRe.exec(line);
    }

    // Build definition text excluding pure transcription/POS/example/media tags already extracted into structured fields
    const withoutTransAndEx = line
      .replace(/\[t\][\s\S]*?\[\/t\]/gi, "")
      .replace(/\[p\][\s\S]*?\[\/p\]/gi, "")
      .replace(/\[ex\][\s\S]*?\[\/ex\]/gi, "")
      .replace(/\[s\][\s\S]*?\[\/s\]/gi, "");
    const cleanDef = stripDslTags(withoutTransAndEx);
    if (cleanDef) {
      // Avoid duplicating a standalone POS-only line when real definitions exist
      const isOnlyPos = posSet.length > 0 && posSet.includes(cleanDef);
      if (!isOnlyPos) {
        defLines.push(cleanDef);
      }
    }
  }

  return {
    definition: defLines.join(" · "),
    reading,
    partOfSpeech: posSet.length > 0 ? posSet.slice(0, 3).join(", ") : undefined,
    example: examples.length > 0 ? examples.slice(0, 2).join(" / ") : undefined,
    refs,
  };
}

/**
 * Parses decoded ABBYY Lingvo DSL text into structured `OfflineDictEntry[]`.
 */
export function parseDslContent(
  rawText: string,
  options?: {
    fileName?: string;
    encoding?: "utf-8" | "utf-16le" | "utf-16be";
    compression?: "none" | "dictzip" | "gzip";
  }
): DslParseResult {
  const t0 = performance.now();
  const cleanText = rawText.replace(/^\uFEFF/, "");
  const lines = cleanText.split(/\r?\n/);

  let title = "";
  let sourceLang = "Auto";
  let targetLang = "EN";

  const entries: OfflineDictEntry[] = [];
  let skippedCount = 0;
  let variantCount = 0;

  let currentHeadwords: string[] = [];
  let currentBodyLines: string[] = [];

  const flushCard = () => {
    if (currentHeadwords.length === 0) return;
    if (entries.length >= OFFLINE_DICT_MAX_ROWS) {
      currentHeadwords = [];
      currentBodyLines = [];
      return;
    }

    const expandedAll: string[] = [];
    for (const hw of currentHeadwords) {
      for (const variant of expandDslHeadword(hw)) {
        if (!expandedAll.includes(variant)) expandedAll.push(variant);
      }
    }

    const parsedBody = parseDslCardBody(currentBodyLines);
    const primaryTerm = expandedAll[0] ?? "";
    if (!primaryTerm || !parsedBody.definition) {
      skippedCount += 1;
      currentHeadwords = [];
      currentBodyLines = [];
      return;
    }

    const synonyms: string[] = [];
    for (const alt of expandedAll.slice(1)) {
      if (alt !== primaryTerm && !synonyms.includes(alt)) synonyms.push(alt);
    }
    for (const ref of parsedBody.refs) {
      if (ref !== primaryTerm && !synonyms.includes(ref)) synonyms.push(ref);
    }

    entries.push({
      rowIndex: entries.length + 1,
      term: primaryTerm,
      definition: parsedBody.definition,
      reading: parsedBody.reading,
      partOfSpeech: parsedBody.partOfSpeech,
      example: parsedBody.example,
      synonyms,
      tags: [],
      extras: [],
    });
    variantCount += synonyms.length;

    currentHeadwords = [];
    currentBodyLines = [];
  };

  for (const rawLine of lines) {
    // Strip unescaped {{comments}}
    const line = rawLine.replace(/\{\{[\s\S]*?\}\}/g, "");
    const trimmed = line.trim();

    if (!trimmed) {
      if (currentBodyLines.length > 0) {
        flushCard();
      }
      continue;
    }

    // Header directives at top of file
    if (currentHeadwords.length === 0 && trimmed.startsWith("#")) {
      const nameMatch = /^#NAME\s+"([^"]+)"/i.exec(trimmed);
      if (nameMatch) {
        title = nameMatch[1].trim();
        continue;
      }
      const idxLangMatch = /^#INDEX_LANGUAGE\s+"([^"]+)"/i.exec(trimmed);
      if (idxLangMatch) {
        sourceLang = normalizeDslLang(idxLangMatch[1], "Auto");
        continue;
      }
      const cntLangMatch = /^#CONTENTS_LANGUAGE\s+"([^"]+)"/i.exec(trimmed);
      if (cntLangMatch) {
        targetLang = normalizeDslLang(cntLangMatch[1], "EN");
        continue;
      }
      continue;
    }

    const isIndented = line.startsWith("\t") || line.startsWith(" ");
    if (isIndented) {
      if (currentHeadwords.length > 0) {
        currentBodyLines.push(line);
      }
    } else {
      // New headword line: if we already accumulated body lines for previous card, flush first
      if (currentBodyLines.length > 0) {
        flushCard();
      }
      currentHeadwords.push(trimmed);
    }
  }

  flushCard();

  const fallbackTitle =
    (options?.fileName ?? "DSL Dictionary").replace(/\.dsl(?:\.(?:dz|gz))?$/i, "") ||
    "DSL Dictionary";

  return {
    title: title || fallbackTitle,
    sourceLang,
    targetLang,
    encoding: options?.encoding ?? "utf-8",
    compression: options?.compression ?? "none",
    entries,
    skippedCount,
    variantCount,
    parseMs: Number((performance.now() - t0).toFixed(2)),
    rawByteSize: new TextEncoder().encode(cleanText).byteLength,
  };
}

/**
 * Convenience decoder + parser for raw `.dsl` / `.dsl.dz` / `.dsl.gz` bytes.
 */
export async function parseDslBytes(
  bytes: Uint8Array,
  fileName = "dictionary.dsl"
): Promise<DslParseResult> {
  const decoded = await decodeDslBytes(bytes);
  return parseDslContent(decoded.text, {
    fileName,
    encoding: decoded.encoding,
    compression: decoded.compression,
  });
}

/**
 * Generates a realistic ABBYY Lingvo DSL dictionary sample showcasing `#NAME`, `{...}`/`(...)`
 * headwords, `[t]` phonetics, `[p]` POS, `[trn]` definitions, `[ex]` examples, and `[ref]` links.
 */
export function buildSampleDslText(): string {
  return [
    '#NAME "Hibi Lingvo Core Verbs (DSL)"',
    '#INDEX_LANGUAGE "English"',
    '#CONTENTS_LANGUAGE "English"',
    "",
    "{to }run",
    "\t[t]/r\u028cn/[/t]",
    "\t[m1][p]v.[/p] [trn]To move swiftly on foot; to execute a program or background process.[/trn][/m]",
    "\t[m2][ex]The offline index runs in under a millisecond.[/ex][/m]",
    "\t[m2][ref]sprint[/ref], <<execute>>[/m]",
    "",
    "colo(u)r",
    "\t[t]/\u02c8k\u028cl.\u0259r/[/t]",
    "\t[m1][p]n.[/p] [trn]Visual hue, shade, or chromatic property of light.[/trn][/m]",
    "\t[m2][ex]Pick an accessible accent colour for dark mode.[/ex][/m]",
    "",
    "correr",
    "\t[t]/ko\u02c8\u0281e\u027e/[/t]",
    "\t[m1][p]v.[/p] [trn]To run, move rapidly, or flow quickly (Portuguese/Spanish verb).[/trn][/m]",
    "\t[m2][ex]He was running in the park at dawn.[/ex][/m]",
    "",
    "\u98df\u3079\u308b",
    "\u305f\u3079\u308b",
    "\t[t]ta-be-ru[/t]",
    "\t[m1][p]v1[/p] [trn]To eat; to consume food (Japanese ichidan verb).[/trn][/m]",
    "\t[m2][ex]\u5bff\u53f8\u3092\u98df\u3079\u308b \u2014 to eat sushi.[/ex][/m]",
  ].join("\n");
}
