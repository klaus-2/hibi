/**
 * Hibi Offline Yomitan / Yomichan & JMdict Dictionary Parser (Dec 2026)
 *
 * Supports:
 * - Yomitan / Yomichan `.zip` archives (`index.json` + `term_bank_*.json`, v1 & v3 schemas)
 * - Yomitan recursive `structured-content` glossary nodes, `text` objects, plain strings,
 *   reading/expression pairing, `definitionTags`, `rules`, `score`, `sequence`, `termTags`
 * - Standalone Yomitan `term_bank_*.json` files
 * - JMdict / JMdict_e XML (`<JMdict><entry><k_ele><keb>`, `<r_ele><reb>`, `<sense><pos><gloss>`)
 *   including gzipped `.xml.gz` / `JMdict_e.gz`
 */

import JSZip from "jszip";
import { decodeXmlEntities } from "./xdxfParser";
import {
  OFFLINE_DICT_MAX_ROWS,
  type OfflineDictEntry,
} from "./offlineDictTypes";

const MAX_DECOMPRESSED_BYTES = 128 * 1024 * 1024; // 128 MB decompression bomb cap

export interface YomitanParseResult {
  subformat: "yomitan-zip" | "yomitan-json" | "jmdict-xml";
  title: string;
  revision: string;
  author: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  entries: OfflineDictEntry[];
  skippedCount: number;
  variantCount: number;
  compression: "none" | "zip" | "gzip";
  parseMs: number;
  rawByteSize: number;
}

interface YomitanIndexJson {
  title?: unknown;
  revision?: unknown;
  author?: unknown;
  description?: unknown;
  sourceLanguage?: unknown;
  targetLanguage?: unknown;
  format?: unknown;
  version?: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export async function gunzipBytes(bytes: Uint8Array, maxBytes = MAX_DECOMPRESSED_BYTES): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Gzip decompression is not supported in this runtime.");
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Decompressed dictionary exceeds safety limit (${Math.round(maxBytes / (1024 * 1024))} MB).`);
      }
      chunks.push(value);
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function isGzipMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06)
  );
}

/**
 * Recursively extracts readable plain text from Yomitan v3 structured-content glossary objects.
 */
export function extractYomitanGlossaryText(node: unknown, depth = 0): string {
  if (depth > 24 || node === null || node === undefined) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number" || typeof node === "boolean") return String(node);
  if (Array.isArray(node)) {
    const parts: string[] = [];
    for (const child of node) {
      const txt = extractYomitanGlossaryText(child, depth + 1);
      if (txt) parts.push(txt);
    }
    return parts.join("");
  }
  if (isRecord(node)) {
    const type = asNonEmptyString(node.type);
    if (type === "image") return "";
    if (type === "text" && typeof node.text === "string") {
      return node.text;
    }
    if (type === "structured-content" && "content" in node) {
      return extractYomitanGlossaryText(node.content, depth + 1);
    }
    const tag = asNonEmptyString(node.tag).toLowerCase();
    // Skip furigana <rt> / <rp> inside <ruby> so gloss text stays clean
    if (tag === "rt" || tag === "rp") return "";
    if ("content" in node) {
      const inner = extractYomitanGlossaryText(node.content, depth + 1);
      if (!inner) return "";
      if (tag === "li" || tag === "div" || tag === "p" || tag === "tr") {
        return `${inner}\n`;
      }
      if (tag === "td" || tag === "th") {
        return `${inner} `;
      }
      return inner;
    }
    if (typeof node.text === "string") {
      return node.text;
    }
  }
  return "";
}

function parseYomitanGlossaryArray(rawGlossary: unknown): string {
  if (!Array.isArray(rawGlossary)) {
    return collapseWs(extractYomitanGlossaryText(rawGlossary));
  }
  const defs: string[] = [];
  for (const item of rawGlossary) {
    const text = extractYomitanGlossaryText(item)
      .split(/\r?\n+/)
      .map((line) => collapseWs(line))
      .filter(Boolean)
      .join(" · ");
    if (text && !defs.includes(text)) {
      defs.push(text);
    }
  }
  return defs.join("; ");
}

function normalizeYomitanLang(raw: string, fallback: string): string {
  const clean = raw.trim().toLowerCase();
  if (!clean) return fallback;
  const map: Readonly<Record<string, string>> = {
    ja: "JP",
    jp: "JP",
    jpn: "JP",
    japanese: "JP",
    en: "EN",
    eng: "EN",
    english: "EN",
    pt: "PT-BR",
    por: "PT-BR",
    portuguese: "PT-BR",
    ko: "KO",
    kor: "KO",
    korean: "KO",
    es: "ES",
    spa: "ES",
    fr: "FR",
    fra: "FR",
    de: "DE",
    deu: "DE",
    it: "IT",
    ita: "IT",
    zh: "ZH",
    zho: "ZH",
    ru: "RU",
    rus: "RU",
  };
  return map[clean] ?? clean.toUpperCase();
}

function parseYomitanTermTuple(
  tuple: unknown,
  rowIndex: number,
  isV1: boolean
): { entry: OfflineDictEntry | null; variantCount: number } {
  if (!Array.isArray(tuple) || tuple.length < 6) {
    return { entry: null, variantCount: 0 };
  }
  const expression = asNonEmptyString(tuple[0]);
  const reading = asNonEmptyString(tuple[1]);
  const defTagsRaw = asNonEmptyString(tuple[2]);
  const rulesRaw = asNonEmptyString(tuple[3]);
  const score = typeof tuple[4] === "number" && Number.isFinite(tuple[4]) ? tuple[4] : 0;

  let definition = "";
  let sequence = 0;
  let termTagsRaw = "";

  if (isV1) {
    definition = parseYomitanGlossaryArray(tuple.slice(5));
  } else {
    const glossField = tuple[5];
    definition = parseYomitanGlossaryArray(Array.isArray(glossField) ? glossField : [glossField]);
    sequence = typeof tuple[6] === "number" && Number.isFinite(tuple[6]) ? tuple[6] : 0;
    termTagsRaw = asNonEmptyString(tuple[7]);
  }

  const term = expression || reading;
  if (!term || !definition) {
    return { entry: null, variantCount: 0 };
  }

  const synonyms: string[] = [];
  if (reading && expression && reading !== expression) {
    synonyms.push(reading);
  }

  const posParts = [defTagsRaw, rulesRaw]
    .join(" ")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const uniquePos = Array.from(new Set(posParts));

  const tags = termTagsRaw
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const extras: Array<{ label: string; value: string }> = [];
  if (rulesRaw) extras.push({ label: "rules", value: rulesRaw });
  if (sequence > 0) extras.push({ label: "seq", value: String(sequence) });
  if (score !== 0) extras.push({ label: "score", value: String(score) });

  return {
    entry: {
      rowIndex,
      term,
      definition,
      reading: reading && reading !== term ? reading : undefined,
      partOfSpeech: uniquePos.length > 0 ? uniquePos.slice(0, 4).join(", ") : undefined,
      synonyms,
      tags,
      extras,
    },
    variantCount: synonyms.length,
  };
}

/**
 * Parses a Yomitan / Yomichan `.zip` archive (`index.json` + `term_bank_*.json`).
 */
export async function parseYomitanZip(
  zipBytes: Uint8Array,
  fileName = "yomitan-dict.zip"
): Promise<YomitanParseResult> {
  const t0 = performance.now();
  const zip = await JSZip.loadAsync(zipBytes);

  const indexFile = zip.file(/^index\.json$/i)[0] ?? zip.file(/(?:^|\/)index\.json$/i)[0];
  if (!indexFile) {
    throw new Error("Invalid Yomitan archive: missing index.json.");
  }

  const indexText = await indexFile.async("string");
  let indexMeta: YomitanIndexJson = {};
  try {
    const parsed: unknown = JSON.parse(indexText);
    if (isRecord(parsed)) indexMeta = parsed as YomitanIndexJson;
  } catch {
    throw new Error("Invalid Yomitan archive: malformed index.json.");
  }

  const versionNum =
    typeof indexMeta.format === "number"
      ? indexMeta.format
      : typeof indexMeta.version === "number"
        ? indexMeta.version
        : 3;
  const isV1 = versionNum === 1;

  const termBankFiles = zip
    .file(/(?:^|\/)term_bank_(\d+)\.json$/i)
    .sort((a, b) => {
      const na = Number.parseInt(a.name.match(/term_bank_(\d+)/i)?.[1] ?? "0", 10);
      const nb = Number.parseInt(b.name.match(/term_bank_(\d+)/i)?.[1] ?? "0", 10);
      return na - nb;
    });

  if (termBankFiles.length === 0) {
    throw new Error("Invalid Yomitan archive: no term_bank_*.json files found.");
  }

  const entries: OfflineDictEntry[] = [];
  let skippedCount = 0;
  let variantCount = 0;
  let rawByteSize = indexText.length;

  for (const bankFile of termBankFiles) {
    if (entries.length >= OFFLINE_DICT_MAX_ROWS) break;
    const bankText = await bankFile.async("string");
    rawByteSize += bankText.length;
    let parsedBank: unknown;
    try {
      parsedBank = JSON.parse(bankText);
    } catch {
      skippedCount += 1;
      continue;
    }
    if (!Array.isArray(parsedBank)) continue;

    for (const tuple of parsedBank) {
      if (entries.length >= OFFLINE_DICT_MAX_ROWS) break;
      const res = parseYomitanTermTuple(tuple, entries.length + 1, isV1);
      if (res.entry) {
        entries.push(res.entry);
        variantCount += res.variantCount;
      } else {
        skippedCount += 1;
      }
    }
  }

  const fallbackTitle = fileName.replace(/\.zip$/i, "") || "Yomitan Dictionary";
  return {
    subformat: "yomitan-zip",
    title: asNonEmptyString(indexMeta.title) || fallbackTitle,
    revision: asNonEmptyString(indexMeta.revision) || `v${versionNum}`,
    author: asNonEmptyString(indexMeta.author),
    description: asNonEmptyString(indexMeta.description),
    sourceLang: normalizeYomitanLang(asNonEmptyString(indexMeta.sourceLanguage), "JP"),
    targetLang: normalizeYomitanLang(asNonEmptyString(indexMeta.targetLanguage), "EN"),
    entries,
    skippedCount,
    variantCount,
    compression: "zip",
    parseMs: Number((performance.now() - t0).toFixed(2)),
    rawByteSize,
  };
}

/**
 * Parses a standalone Yomitan `term_bank_*.json` JSON array string.
 */
export function parseYomitanTermBankJson(
  rawJson: string,
  fileName = "term_bank_1.json"
): YomitanParseResult {
  const t0 = performance.now();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Invalid Yomitan JSON: failed to parse term bank array.");
  }
  if (!Array.isArray(parsed)) {
    throw new Error("Invalid Yomitan JSON: root value must be an array of term tuples.");
  }

  const entries: OfflineDictEntry[] = [];
  let skippedCount = 0;
  let variantCount = 0;

  for (const tuple of parsed) {
    if (entries.length >= OFFLINE_DICT_MAX_ROWS) break;
    const isV1 = Array.isArray(tuple) && tuple.length >= 6 && typeof tuple[5] === "string";
    const res = parseYomitanTermTuple(tuple, entries.length + 1, isV1);
    if (res.entry) {
      entries.push(res.entry);
      variantCount += res.variantCount;
    } else {
      skippedCount += 1;
    }
  }

  return {
    subformat: "yomitan-json",
    title: fileName.replace(/\.json$/i, "") || "Yomitan Term Bank",
    revision: "v3",
    author: "",
    description: "",
    sourceLang: "JP",
    targetLang: "EN",
    entries,
    skippedCount,
    variantCount,
    compression: "none",
    parseMs: Number((performance.now() - t0).toFixed(2)),
    rawByteSize: new TextEncoder().encode(rawJson).byteLength,
  };
}

/**
 * Fast prefix check for JMdict / JMdict_e XML files.
 */
export function isJmdictXmlContent(rawText: string): boolean {
  if (!rawText) return false;
  const head = rawText.slice(0, 8192);
  return /<JMdict(?:\s|>)/i.test(head) || (/<entry>/i.test(head) && /<(?:r_ele|k_ele)>/i.test(head));
}

function extractXmlTagTexts(block: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "gi");
  const results: string[] = [];
  let match: RegExpExecArray | null = re.exec(block);
  while (match !== null) {
    const cleaned = collapseWs(decodeXmlEntities(match[1].replace(/<[^>]+>/g, " ")));
    if (cleaned) results.push(cleaned);
    match = re.exec(block);
  }
  return results;
}

/**
 * Parses standard JMdict / JMdict_e XML without DOM overhead.
 */
export function parseJmdictXml(
  xmlText: string,
  fileName = "JMdict_e.xml",
  compression: "none" | "gzip" = "none"
): YomitanParseResult {
  const t0 = performance.now();
  const entries: OfflineDictEntry[] = [];
  let skippedCount = 0;
  let variantCount = 0;

  // Map common JMdict POS entity shorthand (&v1;, &v5k;, &adj-i;, etc.)
  const JMDICT_ENTITY_MAP: Readonly<Record<string, string>> = {
    "&v1;": "v1 (ichidan)",
    "&v5u;": "v5u",
    "&v5k;": "v5k",
    "&v5k-s;": "v5k-s",
    "&v5g;": "v5g",
    "&v5s;": "v5s",
    "&v5t;": "v5t",
    "&v5n;": "v5n",
    "&v5b;": "v5b",
    "&v5m;": "v5m",
    "&v5r;": "v5r",
    "&vs;": "vs (suru)",
    "&vk;": "vk (kuru)",
    "&adj-i;": "adj-i",
    "&adj-na;": "adj-na",
    "&n;": "noun",
    "&adv;": "adv",
    "&exp;": "expr",
    "&uk;": "usually kana",
  };

  const decodeJmdictVal = (s: string): string => {
    const replaced = s.replace(/&[a-zA-Z0-9-]+;/g, (ent) => JMDICT_ENTITY_MAP[ent] ?? ent.slice(1, -1));
    return collapseWs(decodeXmlEntities(replaced));
  };

  let cursor = 0;
  const openTag = "<entry>";
  const closeTag = "</entry>";

  while (entries.length < OFFLINE_DICT_MAX_ROWS) {
    const start = xmlText.indexOf(openTag, cursor);
    if (start === -1) break;
    const end = xmlText.indexOf(closeTag, start + openTag.length);
    if (end === -1) break;
    const block = xmlText.slice(start + openTag.length, end);
    cursor = end + closeTag.length;

    const kebs = extractXmlTagTexts(block, "keb");
    const rebs = extractXmlTagTexts(block, "reb");
    const seqs = extractXmlTagTexts(block, "ent_seq");
    const senses = extractXmlTagTexts(block, "sense");

    const term = kebs[0] || rebs[0] || "";
    const primaryReading = rebs[0] && rebs[0] !== term ? rebs[0] : undefined;

    const glosses: string[] = [];
    const posList: string[] = [];
    const tagList: string[] = [];

    if (senses.length > 0) {
      const senseRe = /<sense(?:\s[^>]*)?>([\s\S]*?)<\/sense>/gi;
      let sm: RegExpExecArray | null = senseRe.exec(block);
      while (sm !== null) {
        const sBlock = sm[1];
        const sGlosses = extractXmlTagTexts(sBlock, "gloss");
        if (sGlosses.length > 0) {
          glosses.push(sGlosses.join(", "));
        }
        for (const p of extractXmlTagTexts(sBlock, "pos")) {
          const decoded = decodeJmdictVal(p);
          if (decoded && !posList.includes(decoded)) posList.push(decoded);
        }
        for (const m of extractXmlTagTexts(sBlock, "misc")) {
          const decoded = decodeJmdictVal(m);
          if (decoded && !tagList.includes(decoded)) tagList.push(decoded);
        }
        for (const f of extractXmlTagTexts(sBlock, "field")) {
          const decoded = decodeJmdictVal(f);
          if (decoded && !tagList.includes(decoded)) tagList.push(decoded);
        }
        sm = senseRe.exec(block);
      }
    } else {
      const fallbackGlosses = extractXmlTagTexts(block, "gloss");
      if (fallbackGlosses.length > 0) glosses.push(fallbackGlosses.join(", "));
    }

    const definition = glosses
      .map((g, i) => (glosses.length > 1 ? `${i + 1}. ${g}` : g))
      .join(" | ");

    if (!term || !definition) {
      skippedCount += 1;
      continue;
    }

    const synonyms: string[] = [];
    for (const k of kebs.slice(1)) {
      if (k !== term && !synonyms.includes(k)) synonyms.push(k);
    }
    for (const r of rebs) {
      if (r !== term && !synonyms.includes(r)) synonyms.push(r);
    }

    const extras: Array<{ label: string; value: string }> = [];
    if (seqs[0]) extras.push({ label: "ent_seq", value: seqs[0] });

    entries.push({
      rowIndex: entries.length + 1,
      term,
      definition,
      reading: primaryReading,
      partOfSpeech: posList.length > 0 ? posList.slice(0, 3).join(", ") : undefined,
      synonyms,
      tags: tagList.slice(0, 6),
      extras,
    });
    variantCount += synonyms.length;
  }

  return {
    subformat: "jmdict-xml",
    title: fileName.replace(/\.(?:xml(?:\.gz)?|gz)$/i, "") || "JMdict",
    revision: "JMdict",
    author: "EDRDG",
    description: "JMdict Japanese-Multilingual Dictionary",
    sourceLang: "JP",
    targetLang: "EN",
    entries,
    skippedCount,
    variantCount,
    compression,
    parseMs: Number((performance.now() - t0).toFixed(2)),
    rawByteSize: new TextEncoder().encode(xmlText).byteLength,
  };
}

/**
 * Generates a realistic Yomitan v3 `.zip` sample archive in memory for instant testing/demo.
 */
export async function buildSampleYomitanZipBytes(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "index.json",
    JSON.stringify(
      {
        title: "JMdict Mini (Yomitan v3)",
        revision: "2026.12",
        format: 3,
        sequenced: true,
        author: "EDRDG / Hibi Sample",
        description: "Sample Yomitan v3 Japanese-English dictionary with structured content and verb rules.",
        sourceLanguage: "ja",
        targetLanguage: "en",
      },
      null,
      2
    )
  );
  zip.file(
    "term_bank_1.json",
    JSON.stringify([
      [
        "\u98df\u3079\u308b",
        "\u305f\u3079\u308b",
        "v1 vt",
        "v1",
        98,
        [
          {
            type: "structured-content",
            content: {
              tag: "ul",
              content: [
                { tag: "li", content: "to eat" },
                { tag: "li", content: "to live on (e.g. a salary); to make a living" },
              ],
            },
          },
        ],
        1358280,
        "JLPT-N5 common",
      ],
      [
        "\u66f8\u304f",
        "\u304b\u304f",
        "v5k vt",
        "v5",
        96,
        ["to write; to compose; to pen", "to draw; to paint"],
        1352130,
        "JLPT-N5 common",
      ],
      [
        "\u884c\u304f",
        "\u3044\u304f",
        "v5k-s vi",
        "v5",
        99,
        ["to go; to move (towards)", "to proceed; to take place"],
        1578850,
        "JLPT-N5 common",
      ],
      [
        "\u7f8e\u3057\u3044",
        "\u3046\u3064\u304f\u3057\u3044",
        "adj-i",
        "adj-i",
        92,
        ["beautiful; pretty; lovely; sweet; pure"],
        1483150,
        "JLPT-N4 common",
      ],
      [
        "\u52c9\u5f37\u3059\u308b",
        "\u3079\u3093\u304d\u3087\u3046\u3059\u308b",
        "vs",
        "vs",
        95,
        ["to study; to learn; to work hard"],
        1512920,
        "JLPT-N5 common",
      ],
    ])
  );
  return zip.generateAsync({ type: "uint8array" });
}
