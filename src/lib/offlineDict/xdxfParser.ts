/**
 * Hibi Offline XDXF Dictionary Loader & Codec (2026)
 *
 * Zero-DOM, linear O(N) single-pass XML/XDXF scanner & serializer supporting:
 * - XDXF Logical format (v0.32–0.34+): <meta_info>, <abbreviations>, <lexicon>,
 *   <ar>, multiple <k> headwords with <opt> optional affix expansion, <tr> IPA/reading,
 *   <gr>/<pos> grammar, nested <def>/<deftext>/<dtrn>, <ex>/<ex_orig>/<ex_tran>,
 *   <sr>/<syn>, <ant>, <co>/<categ>/<dom>, <etm>, <kref>, <abbr>/<abr> expansion.
 * - XDXF Visual format (v0.29–0.31 legacy): <full_name>, <description>, inline
 *   formatting tags (<i>, <b>, <c>, <nu>, <abr>, <kref>, <ex>, <tr>).
 * - Compressed containers: .xdxf.gz (gzip), .xdxf.dz (RFC 1952 dictzip with FEXTRA RA),
 *   .xdxf.zip (ZIP archive via JSZip), plus UTF-8 / UTF-16LE / UTF-16BE BOM detection.
 * - Security hardened: ignores <!DOCTYPE>/<!ENTITY> (XXE immune), strips <script>/<style>,
 *   enforces decompressed byte cap against decompression bombs, emits pure structured text.
 */

import JSZip from "jszip";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  OFFLINE_DICT_MAX_ROWS,
  OFFLINE_DICT_MAX_XDXF_BYTES,
  type OfflineDictEntry,
  type XdxfCompressionFormat,
  type XdxfDetectionResult,
  type XdxfFormatVariant,
  type XdxfMetaInfo,
  type XdxfParseResult,
  type XdxfProgressOptions,
} from "./offlineDictTypes";

const PROGRESS_THROTTLE_MS = 45;

export function createXdxfAbortError(): Error {
  const err = new Error("XDXF import aborted.");
  err.name = "AbortError";
  return err;
}

export function isXdxfAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

const MAX_OPT_EXPANSIONS_PER_HEADWORD = 8;
const MAX_ABBREVIATIONS = 4_000;

const ISO_639_3_SHORT_MAP: Readonly<Record<string, string>> = {
  ENG: "EN",
  POR: "PT",
  SPA: "ES",
  FRA: "FR",
  FRE: "FR",
  DEU: "DE",
  GER: "DE",
  ITA: "IT",
  JPN: "JP",
  KOR: "KO",
  ZHO: "ZH",
  CHI: "ZH",
  RUS: "RU",
  ARA: "AR",
  HEB: "HE",
  HIN: "HI",
  NLD: "NL",
  DUT: "NL",
  POL: "PL",
  SWE: "SV",
  TUR: "TR",
  UKR: "UK",
  VIE: "VI",
  LAT: "LA",
  GRC: "GRC",
  ELL: "EL",
};

const NAMED_XML_ENTITIES: Readonly<Record<string, string>> = {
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
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
};

export interface DecodedXdxfPayload {
  xmlText: string;
  compression: XdxfCompressionFormat;
  extractedFileName: string;
  rawByteSize: number;
}

/**
 * Checks whether a file name corresponds to an XDXF dictionary or supported compressed XDXF archive.
 */
export function isXdxfFileName(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  return (
    lower.endsWith(".xdxf") ||
    lower.endsWith(".xdxf.gz") ||
    lower.endsWith(".xdxf.dz") ||
    lower.endsWith(".xdxf.zip") ||
    lower.endsWith(".dz")
  );
}

/**
 * Fast prefix sniff for XDXF XML root element (checks first 8 KB, O(1) bounded).
 */
export function isXdxfXmlContent(rawText: string): boolean {
  if (!rawText) return false;
  const head = rawText.slice(0, 8192);
  return /<xdxf(?:\s|>|\/)/i.test(head);
}

/**
 * Normalizes ISO-639-3 XDXF language codes (e.g. ENG -> EN, POR -> PT) while keeping custom codes intact.
 */
export function normalizeXdxfLangCode(raw: string | undefined, fallback: string): string {
  const clean = (raw ?? "").trim();
  if (!clean) return fallback;
  const upper = clean.toUpperCase();
  return ISO_639_3_SHORT_MAP[upper] ?? upper;
}

/**
 * Safely decodes standard XML named and numeric character entities without HTML execution.
 */
export function decodeXmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, ent: string) => {
    if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const code = Number.parseInt(ent.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return "";
    }
    if (ent.startsWith("#")) {
      const code = Number.parseInt(ent.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return "";
    }
    return NAMED_XML_ENTITIES[ent.toLowerCase()] ?? full;
  });
}

/**
 * Escapes text safely for XML element bodies and attribute values.
 */
export function escapeXmlText(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

function stripBomAndDecodeText(bytes: Uint8Array): string {
  if (bytes.byteLength >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder("utf-16le").decode(bytes.subarray(2));
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder("utf-16be").decode(bytes.subarray(2));
    }
  }
  const offset =
    bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  return new TextDecoder("utf-8").decode(offset > 0 ? bytes.subarray(offset) : bytes);
}

/**
 * Detects whether an RFC 1952 GZIP stream carries a DictZip (.dz) `RA` random-access FEXTRA subfield.
 */
function detectGzipOrDictzip(bytes: Uint8Array, fileName?: string): "gzip" | "dictzip" {
  // RFC 1952 header: ID1=0x1f, ID2=0x8b, CM=0x08, FLG at byte 3 (bit 2 = FEXTRA = 0x04)
  if (bytes.byteLength >= 16 && (bytes[3] & 0x04) !== 0) {
    // Byte 10..11 = XLEN (little-endian), Byte 12..13 = SI1/SI2 ('R', 'A' for dictzip)
    const si1 = bytes[12];
    const si2 = bytes[13];
    if (si1 === 0x52 && si2 === 0x41) {
      return "dictzip";
    }
  }
  if (fileName && fileName.trim().toLowerCase().endsWith(".dz")) {
    return "dictzip";
  }
  return "gzip";
}

async function gunzipWithSizeCap(
  bytes: Uint8Array,
  maxBytes: number,
  options?: XdxfProgressOptions
): Promise<Uint8Array> {
  if (options?.signal?.aborted) {
    throw createXdxfAbortError();
  }
  if (typeof DecompressionStream === "undefined") {
    throw new Error(
      translateNow(
        "ui_dictionary.err_xdxf_gzip_unsupported",
        undefined,
        "Gzip/DictZip decompression is not supported in this runtime."
      )
    );
  }
  const t0 = performance.now();
  const onProgress = options?.onProgress;
  let lastProgressAt = 0;
  onProgress?.({
    phase: "decompressing",
    percent: null,
    bytesProcessed: 0,
    entriesParsed: 0,
    skippedArticles: 0,
    elapsedMs: 0,
  });

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      if (options?.signal?.aborted) {
        await reader.cancel();
        throw createXdxfAbortError();
      }
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        const mb = Math.round(maxBytes / (1024 * 1024));
        throw new Error(
          translateNow(
            "ui_dictionary.err_xdxf_too_large",
            { mb },
            `XDXF file exceeds the maximum decompressed limit of ${mb} MB.`
          )
        );
      }
      chunks.push(value);
      if (onProgress) {
        const now = performance.now();
        if (now - lastProgressAt >= PROGRESS_THROTTLE_MS) {
          lastProgressAt = now;
          onProgress({
            phase: "decompressing",
            percent: null,
            bytesProcessed: total,
            entriesParsed: 0,
            skippedArticles: 0,
            elapsedMs: Number((now - t0).toFixed(1)),
          });
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  onProgress?.({
    phase: "decompressing",
    percent: 100,
    bytesProcessed: total,
    totalBytes: total,
    entriesParsed: 0,
    skippedArticles: 0,
    elapsedMs: Number((performance.now() - t0).toFixed(1)),
  });

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Decodes raw bytes from .xdxf, .xdxf.gz, .xdxf.dz (DictZip), or .xdxf.zip into clean XML text.
 * Enforces OFFLINE_DICT_MAX_XDXF_BYTES against decompression bombs and supports progress + abort.
 */
export async function decodeXdxfBytes(
  bytes: Uint8Array,
  fileName = "dictionary.xdxf",
  options?: XdxfProgressOptions
): Promise<DecodedXdxfPayload> {
  if (options?.signal?.aborted) {
    throw createXdxfAbortError();
  }
  if (bytes.byteLength === 0) {
    throw new Error(
      translateNow(
        "ui_dictionary.err_xdxf_empty",
        undefined,
        "XDXF file is empty."
      )
    );
  }

  // GZIP or DictZip (.dz) magic header: 0x1F 0x8B
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const compression = detectGzipOrDictzip(bytes, fileName);
    const inflated = await gunzipWithSizeCap(bytes, OFFLINE_DICT_MAX_XDXF_BYTES, options);
    const xmlText = stripBomAndDecodeText(inflated);
    return {
      xmlText,
      compression,
      extractedFileName: fileName.replace(/\.(?:gz|dz)$/i, "") || fileName,
      rawByteSize: inflated.byteLength,
    };
  }

  // ZIP magic header: 0x50 0x4B 0x03 0x04
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  ) {
    const t0 = performance.now();
    const onProgress = options?.onProgress;
    onProgress?.({
      phase: "decompressing",
      percent: 0,
      bytesProcessed: 0,
      totalBytes: bytes.byteLength,
      entriesParsed: 0,
      skippedArticles: 0,
      elapsedMs: 0,
    });

    const zip = await JSZip.loadAsync(bytes);
    if (options?.signal?.aborted) {
      throw createXdxfAbortError();
    }
    const fileEntries = Object.values(zip.files).filter((f) => !f.dir);
    const target =
      fileEntries.find((f) => f.name.toLowerCase().endsWith(".xdxf")) ??
      fileEntries.find((f) => f.name.toLowerCase().endsWith(".xdxf.gz")) ??
      fileEntries.find((f) => f.name.toLowerCase().endsWith(".xdxf.dz")) ??
      fileEntries.find((f) => f.name.toLowerCase().endsWith(".xml"));

    if (!target) {
      throw new Error(
        translateNow(
          "ui_dictionary.err_xdxf_zip_no_entry",
          undefined,
          "No .xdxf or .xml dictionary file was found inside the ZIP archive."
        )
      );
    }

    let lastProgressAt = 0;
    const innerBytes = await target.async("uint8array", (meta) => {
      if (options?.signal?.aborted) {
        return;
      }
      if (onProgress) {
        const now = performance.now();
        if (now - lastProgressAt >= PROGRESS_THROTTLE_MS || meta.percent >= 100) {
          lastProgressAt = now;
          onProgress({
            phase: "decompressing",
            percent: Math.min(100, Math.round(meta.percent)),
            bytesProcessed: Math.round((bytes.byteLength * meta.percent) / 100),
            totalBytes: bytes.byteLength,
            entriesParsed: 0,
            skippedArticles: 0,
            elapsedMs: Number((now - t0).toFixed(1)),
          });
        }
      }
    });
    if (options?.signal?.aborted) {
      throw createXdxfAbortError();
    }

    if (innerBytes.byteLength > OFFLINE_DICT_MAX_XDXF_BYTES) {
      const mb = Math.round(OFFLINE_DICT_MAX_XDXF_BYTES / (1024 * 1024));
      throw new Error(
        translateNow(
          "ui_dictionary.err_xdxf_too_large",
          { mb },
          `XDXF file exceeds the maximum decompressed limit of ${mb} MB.`
        )
      );
    }

    // Handle nested .xdxf.dz or .xdxf.gz inside a ZIP archive
    if (innerBytes.byteLength >= 2 && innerBytes[0] === 0x1f && innerBytes[1] === 0x8b) {
      const inflated = await gunzipWithSizeCap(innerBytes, OFFLINE_DICT_MAX_XDXF_BYTES, options);
      return {
        xmlText: stripBomAndDecodeText(inflated),
        compression: "zip",
        extractedFileName: target.name.split("/").pop() ?? fileName,
        rawByteSize: inflated.byteLength,
      };
    }

    return {
      xmlText: stripBomAndDecodeText(innerBytes),
      compression: "zip",
      extractedFileName: target.name.split("/").pop() ?? fileName,
      rawByteSize: innerBytes.byteLength,
    };
  }

  if (bytes.byteLength > OFFLINE_DICT_MAX_XDXF_BYTES) {
    const mb = Math.round(OFFLINE_DICT_MAX_XDXF_BYTES / (1024 * 1024));
    throw new Error(
      translateNow(
        "ui_dictionary.err_xdxf_too_large",
        { mb },
        `XDXF file exceeds the maximum decompressed limit of ${mb} MB.`
      )
    );
  }

  return {
    xmlText: stripBomAndDecodeText(bytes),
    compression: "none",
    extractedFileName: fileName,
    rawByteSize: bytes.byteLength,
  };
}

// ============================================================================
// Linear O(N) Zero-DOM XML / XDXF State-Machine Scanner
// ============================================================================

interface RawXmlTag {
  name: string;
  attrs: string;
  closing: boolean;
  selfClosing: boolean;
  endPos: number;
}

function parseAttributes(attrSource: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!attrSource) return out;
  const attrRe = /([a-zA-Z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null = attrRe.exec(attrSource);
  while (match !== null) {
    const key = match[1].toLowerCase();
    const val = decodeXmlEntities(match[2] ?? match[3] ?? "");
    out[key] = val;
    match = attrRe.exec(attrSource);
  }
  return out;
}

/**
 * Finds the end index of a tag starting at `ltPos` (respecting quoted attribute values).
 */
function findTagClose(xml: string, ltPos: number): number {
  const len = xml.length;
  let quote: string | null = null;
  for (let i = ltPos + 1; i < len; i++) {
    const ch = xml.charAt(i);
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

/**
 * Scans a single XML tag starting at `<` (`ltPos`). Returns null for comments, CDATA, PIs, and DOCTYPE.
 */
function readTagAt(xml: string, ltPos: number): RawXmlTag | null {
  const gtPos = findTagClose(xml, ltPos);
  if (gtPos < 0) return null;

  let inner = xml.slice(ltPos + 1, gtPos).trim();
  if (!inner) return null;

  const closing = inner.startsWith("/");
  if (closing) inner = inner.slice(1).trim();

  const selfClosing = !closing && inner.endsWith("/");
  if (selfClosing) inner = inner.slice(0, -1).trim();

  let nameEnd = 0;
  while (nameEnd < inner.length && !/\s/.test(inner.charAt(nameEnd))) {
    nameEnd += 1;
  }
  const name = inner.slice(0, nameEnd).toLowerCase();
  if (!name) return null;

  const attrs = nameEnd < inner.length ? inner.slice(nameEnd).trim() : "";
  return { name, attrs, closing, selfClosing, endPos: gtPos + 1 };
}

/**
 * Skips XML comments (`<!-- ... -->`), CDATA (`<![CDATA[ ... ]]>`), processing instructions (`<? ... ?>`),
 * and DOCTYPE/ENTITY declarations (`<!DOCTYPE ...>`) safely without ever evaluating entities.
 */
function skipXmlSpecial(xml: string, ltPos: number): { nextPos: number; cdataText?: string } | null {
  if (xml.startsWith("<!--", ltPos)) {
    const end = xml.indexOf("-->", ltPos + 4);
    return { nextPos: end >= 0 ? end + 3 : xml.length };
  }
  if (xml.startsWith("<![CDATA[", ltPos)) {
    const end = xml.indexOf("]]>", ltPos + 9);
    if (end >= 0) {
      return { nextPos: end + 3, cdataText: xml.slice(ltPos + 9, end) };
    }
    return { nextPos: xml.length, cdataText: xml.slice(ltPos + 9) };
  }
  if (xml.startsWith("<?", ltPos)) {
    const end = xml.indexOf("?>", ltPos + 2);
    return { nextPos: end >= 0 ? end + 2 : xml.length };
  }
  if (xml.startsWith("<!", ltPos)) {
    // Handle DOCTYPE with optional internal subset `[ ... ]>` safely by ignoring entity declarations
    let depth = 0;
    let inBracket = false;
    let quote: string | null = null;
    for (let i = ltPos + 2; i < xml.length; i++) {
      const ch = xml.charAt(i);
      if (quote !== null) {
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "[") {
        inBracket = true;
        depth += 1;
      } else if (ch === "]" && inBracket) {
        depth = Math.max(0, depth - 1);
        if (depth === 0) inBracket = false;
      } else if (ch === ">" && !inBracket) {
        return { nextPos: i + 1 };
      }
    }
    return { nextPos: xml.length };
  }
  return null;
}

/**
 * Extracts clean plain text from an XML fragment, resolving `<abbr>`/`<abr>` when provided,
 * ignoring `<script>`/`<style>`, and decoding XML entities safely.
 */
function extractFragmentText(
  fragment: string,
  abbreviations?: Readonly<Record<string, string>>,
  options?: { expandAbbreviations?: boolean; skipTags?: ReadonlySet<string> }
): string {
  if (!fragment) return "";
  const expandAbbr = options?.expandAbbreviations === true && abbreviations !== undefined;
  const skipTags = options?.skipTags;

  let out = "";
  let i = 0;
  const len = fragment.length;
  let skippedTagName: string | null = null;
  let skippedDepth = 0;
  let inAbbr = false;
  let abbrBuf = "";

  while (i < len) {
    const lt = fragment.indexOf("<", i);
    if (lt < 0) {
      const tail = decodeXmlEntities(fragment.slice(i));
      if (skippedTagName === null) {
        if (inAbbr) abbrBuf += tail;
        else out += tail;
      }
      break;
    }

    if (lt > i && skippedTagName === null) {
      const chunk = decodeXmlEntities(fragment.slice(i, lt));
      if (inAbbr) abbrBuf += chunk;
      else out += chunk;
    }

    const special = skipXmlSpecial(fragment, lt);
    if (special) {
      if (special.cdataText && skippedTagName === null) {
        if (inAbbr) abbrBuf += special.cdataText;
        else out += special.cdataText;
      }
      i = special.nextPos;
      continue;
    }

    const tag = readTagAt(fragment, lt);
    if (!tag) {
      i = lt + 1;
      continue;
    }
    i = tag.endPos;

    if (skippedTagName !== null) {
      if (tag.name === skippedTagName) {
        if (tag.closing) {
          skippedDepth -= 1;
          if (skippedDepth <= 0) {
            skippedTagName = null;
            skippedDepth = 0;
          }
        } else if (!tag.selfClosing) {
          skippedDepth += 1;
        }
      }
      continue;
    }

    if (
      !tag.closing &&
      !tag.selfClosing &&
      (tag.name === "script" || tag.name === "style" || (skipTags && skipTags.has(tag.name)))
    ) {
      skippedTagName = tag.name;
      skippedDepth = 1;
      continue;
    }

    if (tag.name === "br" || tag.name === "p" || tag.name === "def" || tag.name === "deftext") {
      out += " ";
      continue;
    }

    if (expandAbbr && (tag.name === "abbr" || tag.name === "abr")) {
      if (!tag.closing && !tag.selfClosing) {
        inAbbr = true;
        abbrBuf = "";
      } else if (tag.closing && inAbbr) {
        const key = abbrBuf.trim();
        const expanded = abbreviations[key] ?? abbreviations[key.toLowerCase()];
        out += expanded ? expanded : key;
        inAbbr = false;
        abbrBuf = "";
      }
    }
  }

  return collapseWhitespace(out);
}

/**
 * Expands XDXF `<opt>...</opt>` optional affix segments inside a `<k>` headword.
 * Example: `colo<opt>u</opt>r` -> primary `"colour"`, variants `["color"]`.
 * Example: `book<opt>s</opt>` -> primary `"book"`, variants `["books"]`.
 */
const HEADWORD_SKIP_TAGS = new Set(["nu", "script", "style"]);

export function expandXdxfHeadwordOpt(rawKInner: string): {
  primary: string;
  variants: string[];
} {
  const hasOpt = /<opt(?:\s|>)/i.test(rawKInner);
  if (!hasOpt) {
    const clean = extractFragmentText(rawKInner, undefined, { skipTags: HEADWORD_SKIP_TAGS });
    return { primary: clean, variants: [] };
  }

  // Parse into alternating literal and optional chunks
  const chunks: Array<{ text: string; optional: boolean }> = [];
  let pos = 0;
  const optRe = /<opt(?:\s[^>]*)?>([\s\S]*?)<\/opt>/gi;
  let match: RegExpExecArray | null = optRe.exec(rawKInner);

  while (match !== null) {
    if (match.index > pos) {
      const literal = extractFragmentText(rawKInner.slice(pos, match.index), undefined, {
        skipTags: HEADWORD_SKIP_TAGS,
      });
      if (literal) chunks.push({ text: literal, optional: false });
    }
    const optText = extractFragmentText(match[1], undefined, { skipTags: HEADWORD_SKIP_TAGS });
    if (optText) chunks.push({ text: optText, optional: true });
    pos = match.index + match[0].length;
    match = optRe.exec(rawKInner);
  }
  if (pos < rawKInner.length) {
    const tail = extractFragmentText(rawKInner.slice(pos), undefined, {
      skipTags: HEADWORD_SKIP_TAGS,
    });
    if (tail) chunks.push({ text: tail, optional: false });
  }

  // Count optional slots; cap combinatorial expansion at MAX_OPT_EXPANSIONS_PER_HEADWORD
  const optIndices: number[] = [];
  chunks.forEach((c, idx) => {
    if (c.optional) optIndices.push(idx);
  });

  const withoutOpt = collapseWhitespace(
    chunks
      .filter((c) => !c.optional)
      .map((c) => c.text)
      .join("")
  );
  const withAllOpt = collapseWhitespace(chunks.map((c) => c.text).join(""));

  // Prefer the full (expanded) form if optional segment is internal (e.g. colo<opt>u</opt>r -> colour)
  // or the base form if optional segment is a trailing inflection (e.g. book<opt>s</opt> -> book)
  const lastChunkIsOpt = chunks.length > 1 && chunks[chunks.length - 1].optional;
  const primary = lastChunkIsOpt && withoutOpt ? withoutOpt : withAllOpt || withoutOpt;

  const variantsSet = new Set<string>();
  const addVariant = (candidate: string) => {
    const clean = collapseWhitespace(candidate);
    if (clean && clean !== primary) {
      variantsSet.add(clean);
    }
  };

  addVariant(withoutOpt);
  addVariant(withAllOpt);

  if (optIndices.length > 1 && optIndices.length <= 3) {
    const combos = 1 << optIndices.length;
    for (let mask = 0; mask < combos && variantsSet.size < MAX_OPT_EXPANSIONS_PER_HEADWORD; mask++) {
      let built = "";
      let optBit = 0;
      for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
        const ch = chunks[cIdx];
        if (!ch.optional) {
          built += ch.text;
        } else {
          if ((mask & (1 << optBit)) !== 0) {
            built += ch.text;
          }
          optBit += 1;
        }
      }
      addVariant(built);
    }
  }

  return {
    primary,
    variants: Array.from(variantsSet).slice(0, MAX_OPT_EXPANSIONS_PER_HEADWORD),
  };
}

/**
 * Extracts all inner slices for matching non-nested or balanced tags of a given name inside an XML block.
 */
function extractTagBlocks(block: string, tagName: string): string[] {
  const results: string[] = [];
  const lowerBlock = block.toLowerCase();
  const openPrefix = `<${tagName}`;
  const closeToken = `</${tagName}>`;
  let pos = 0;

  while (pos < block.length) {
    const openIdx = lowerBlock.indexOf(openPrefix, pos);
    if (openIdx < 0) break;

    const afterName = lowerBlock.charAt(openIdx + openPrefix.length);
    if (afterName !== ">" && afterName !== "/" && !/\s/.test(afterName)) {
      pos = openIdx + openPrefix.length;
      continue;
    }

    const tag = readTagAt(block, openIdx);
    if (!tag) {
      pos = openIdx + 1;
      continue;
    }
    if (tag.selfClosing) {
      pos = tag.endPos;
      continue;
    }

    // Find matching closing tag handling nested tags of the same name (e.g. nested <def>)
    let depth = 1;
    let cursor = tag.endPos;
    let foundClose = -1;

    while (cursor < block.length && depth > 0) {
      const nextOpen = lowerBlock.indexOf(openPrefix, cursor);
      const nextClose = lowerBlock.indexOf(closeToken, cursor);
      if (nextClose < 0) break;

      if (nextOpen >= 0 && nextOpen < nextClose) {
        const chAfter = lowerBlock.charAt(nextOpen + openPrefix.length);
        if (chAfter === ">" || chAfter === "/" || /\s/.test(chAfter)) {
          const nested = readTagAt(block, nextOpen);
          if (nested && !nested.selfClosing && !nested.closing) {
            depth += 1;
          }
          cursor = nested ? nested.endPos : nextOpen + openPrefix.length;
          continue;
        }
        cursor = nextOpen + openPrefix.length;
        continue;
      }

      depth -= 1;
      if (depth === 0) {
        foundClose = nextClose;
      }
      cursor = nextClose + closeToken.length;
    }

    if (foundClose >= 0) {
      results.push(block.slice(tag.endPos, foundClose));
      pos = foundClose + closeToken.length;
    } else {
      break;
    }
  }

  return results;
}

function extractTagBlocksWithAttrs(
  block: string,
  tagName: string
): Array<{ attrs: Record<string, string>; inner: string }> {
  const results: Array<{ attrs: Record<string, string>; inner: string }> = [];
  const lowerBlock = block.toLowerCase();
  const openPrefix = `<${tagName}`;
  const closeToken = `</${tagName}>`;
  let pos = 0;

  while (pos < block.length) {
    const openIdx = lowerBlock.indexOf(openPrefix, pos);
    if (openIdx < 0) break;

    const afterName = lowerBlock.charAt(openIdx + openPrefix.length);
    if (afterName !== ">" && afterName !== "/" && !/\s/.test(afterName)) {
      pos = openIdx + openPrefix.length;
      continue;
    }

    const tag = readTagAt(block, openIdx);
    if (!tag) {
      pos = openIdx + 1;
      continue;
    }
    if (tag.selfClosing) {
      results.push({ attrs: parseAttributes(tag.attrs), inner: "" });
      pos = tag.endPos;
      continue;
    }

    let depth = 1;
    let cursor = tag.endPos;
    let foundClose = -1;

    while (cursor < block.length && depth > 0) {
      const nextOpen = lowerBlock.indexOf(openPrefix, cursor);
      const nextClose = lowerBlock.indexOf(closeToken, cursor);
      if (nextClose < 0) break;

      if (nextOpen >= 0 && nextOpen < nextClose) {
        const chAfter = lowerBlock.charAt(nextOpen + openPrefix.length);
        if (chAfter === ">" || chAfter === "/" || /\s/.test(chAfter)) {
          const nested = readTagAt(block, nextOpen);
          if (nested && !nested.selfClosing && !nested.closing) {
            depth += 1;
          }
          cursor = nested ? nested.endPos : nextOpen + openPrefix.length;
          continue;
        }
        cursor = nextOpen + openPrefix.length;
        continue;
      }

      depth -= 1;
      if (depth === 0) {
        foundClose = nextClose;
      }
      cursor = nextClose + closeToken.length;
    }

    if (foundClose >= 0) {
      results.push({
        attrs: parseAttributes(tag.attrs),
        inner: block.slice(tag.endPos, foundClose),
      });
      pos = foundClose + closeToken.length;
    } else {
      break;
    }
  }

  return results;
}

function extractRev34LangAttr(metaBlock: string, tagName: "from" | "to"): string {
  const langContainer = extractTagBlocks(metaBlock, "languages")[0] ?? metaBlock;
  const tags = extractTagBlocksWithAttrs(langContainer, tagName);
  for (const item of tags) {
    const raw = (item.attrs["xml:lang"] ?? item.attrs.lang ?? "").trim();
    if (raw) return raw;
  }
  return "";
}

function parseMetaInfoBlock(
  metaBlock: string,
  abbreviations: Record<string, string>
): {
  title: string;
  fullTitle: string;
  description: string;
  sourceLang: string;
  targetLang: string;
} {
  const titleBlock = extractTagBlocks(metaBlock, "title")[0] ?? "";
  const fullTitleBlock =
    extractTagBlocks(metaBlock, "full_title")[0] ??
    extractTagBlocks(metaBlock, "full_name")[0] ??
    "";
  const descBlock = extractTagBlocks(metaBlock, "description")[0] ?? "";
  const langFromBlock = extractTagBlocks(metaBlock, "lang_from")[0] ?? "";
  const langToBlock = extractTagBlocks(metaBlock, "lang_to")[0] ?? "";

  // XDXF rev 034 official schema stores languages in <languages><from xml:lang="..."/><to xml:lang="..."/></languages>
  const rev34From = extractRev34LangAttr(metaBlock, "from");
  const rev34To = extractRev34LangAttr(metaBlock, "to");

  // Parse <abbreviations><abbr_def><abbr_k>...</abbr_k><abbr_v>...</abbr_v></abbr_def></abbreviations>
  const abbrSections = extractTagBlocks(metaBlock, "abbreviations");
  for (const sec of abbrSections) {
    parseAbbreviationsFragment(sec, abbreviations);
  }

  return {
    title: extractFragmentText(titleBlock),
    fullTitle: extractFragmentText(fullTitleBlock),
    description: extractFragmentText(descBlock),
    sourceLang: extractFragmentText(langFromBlock) || rev34From,
    targetLang: extractFragmentText(langToBlock) || rev34To,
  };
}

function parseAbbreviationsFragment(
  abbrXml: string,
  target: Record<string, string>
): void {
  const defs = extractTagBlocks(abbrXml, "abbr_def");
  let count = Object.keys(target).length;
  for (const def of defs) {
    if (count >= MAX_ABBREVIATIONS) break;
    const keys = extractTagBlocks(def, "abbr_k");
    const valBlock = extractTagBlocks(def, "abbr_v")[0] ?? "";
    const val = extractFragmentText(valBlock);
    if (!val) continue;
    for (const kBlock of keys) {
      const k = extractFragmentText(kBlock);
      if (k && !(k in target)) {
        target[k] = val;
        count += 1;
      }
    }
  }
}

const VISUAL_SKIP_FOR_DEF = new Set([
  "k",
  "tr",
  "gr",
  "pos",
  "ex",
  "sr",
  "syn",
  "ire",
  "ant",
  "etm",
  "co",
  "categ",
  "dom",
  "rref",
  "script",
  "style",
]);

const LOGICAL_SKIP_INSIDE_DEF = new Set([
  "k",
  "tr",
  "gr",
  "pos",
  "ex",
  "sr",
  "syn",
  "ire",
  "ant",
  "etm",
  "co",
  "categ",
  "dom",
  "rref",
  "script",
  "style",
]);

const GR_SKIP_TAGS = new Set(["tr", "rref", "iref", "script", "style"]);

/**
 * Recursively collects leaf `<def>` blocks from arbitrarily nested XDXF v0.33/v0.34 `<def>` trees.
 */
function collectLeafDefBlocks(defBlocks: readonly string[], depth = 0): string[] {
  if (depth >= 8) return [...defBlocks];
  const leaves: string[] = [];
  for (const defRaw of defBlocks) {
    const nestedDefs = extractTagBlocks(defRaw, "def");
    if (nestedDefs.length > 0) {
      leaves.push(...collectLeafDefBlocks(nestedDefs, depth + 1));
    } else {
      leaves.push(defRaw);
    }
  }
  return leaves;
}

function parseSingleArticle(
  arBody: string,
  rowIndex: number,
  abbreviations: Readonly<Record<string, string>>,
  formatVariant: XdxfFormatVariant
): { entry: OfflineDictEntry | null; headwordCount: number } {
  // 1. Extract all <k> headwords + expand <opt> optional segments
  const kBlocks = extractTagBlocks(arBody, "k");
  if (kBlocks.length === 0) {
    return { entry: null, headwordCount: 0 };
  }

  let primaryTerm = "";
  const extraHeadwords: string[] = [];
  const headwordSeen = new Set<string>();

  for (const kRaw of kBlocks) {
    const expanded = expandXdxfHeadwordOpt(kRaw);
    if (!expanded.primary) continue;
    if (!primaryTerm) {
      primaryTerm = expanded.primary;
      headwordSeen.add(primaryTerm.toLowerCase());
    } else {
      const lower = expanded.primary.toLowerCase();
      if (!headwordSeen.has(lower)) {
        headwordSeen.add(lower);
        extraHeadwords.push(expanded.primary);
      }
    }
    for (const variant of expanded.variants) {
      const lower = variant.toLowerCase();
      if (!headwordSeen.has(lower)) {
        headwordSeen.add(lower);
        extraHeadwords.push(variant);
      }
    }
  }

  if (!primaryTerm) {
    return { entry: null, headwordCount: 0 };
  }

  // 2. Reading / IPA transcription (<tr>)
  const trBlocks = extractTagBlocks(arBody, "tr");
  const readings = trBlocks
    .map((b) => extractFragmentText(b))
    .filter(Boolean);
  const reading = readings.length > 0 ? Array.from(new Set(readings)).join(" · ") : undefined;

  // 3. Part of speech / grammar (<gr>, <pos>, skipping nested <tr>/<rref> per XDXF rev 033/034)
  const grBlocks = [...extractTagBlocks(arBody, "gr"), ...extractTagBlocks(arBody, "pos")];
  const posParts: string[] = [];
  for (const gr of grBlocks) {
    const txt = extractFragmentText(gr, abbreviations, {
      expandAbbreviations: true,
      skipTags: GR_SKIP_TAGS,
    });
    if (txt) {
      const resolved = abbreviations[txt] ?? abbreviations[txt.toLowerCase()] ?? txt;
      if (!posParts.includes(resolved)) posParts.push(resolved);
    }
  }
  const partOfSpeech = posParts.length > 0 ? posParts.join(", ") : undefined;

  // 4. Usage examples (<ex> with optional <ex_orig> and <ex_tran>)
  const exBlocks = extractTagBlocks(arBody, "ex");
  const examples: string[] = [];
  for (const ex of exBlocks) {
    const orig = extractTagBlocks(ex, "ex_orig")[0];
    const tran = extractTagBlocks(ex, "ex_tran")[0];
    if (orig && tran) {
      const origTxt = extractFragmentText(orig);
      const tranTxt = extractFragmentText(tran);
      if (origTxt && tranTxt) {
        examples.push(`${origTxt} — ${tranTxt}`);
        continue;
      }
    }
    const plainEx = extractFragmentText(ex, abbreviations, { expandAbbreviations: true });
    if (plainEx) examples.push(plainEx);
    if (examples.length >= 2) break;
  }
  const example = examples.length > 0 ? examples.join(" / ") : undefined;

  // 5. Synonyms (<sr>, <syn>, Visual <ire>, secondary <k>, <opt> variants) + <sr><kref type="ant">
  const synonyms: string[] = [...extraHeadwords];
  const synSeen = new Set<string>([
    primaryTerm.toLowerCase(),
    ...extraHeadwords.map((s) => s.toLowerCase()),
  ]);
  const srAntonyms: string[] = [];
  const pushSyn = (candidate: string) => {
    const clean = collapseWhitespace(candidate);
    if (!clean) return;
    const lower = clean.toLowerCase();
    if (synSeen.has(lower)) return;
    synSeen.add(lower);
    synonyms.push(clean);
  };

  for (const sr of [...extractTagBlocks(arBody, "sr"), ...extractTagBlocks(arBody, "syn")]) {
    const krefs = extractTagBlocksWithAttrs(sr, "kref");
    if (krefs.length > 0) {
      for (const ref of krefs) {
        const refText = extractFragmentText(ref.inner, abbreviations, {
          expandAbbreviations: true,
        });
        if (!refText) continue;
        if ((ref.attrs.type ?? "").toLowerCase() === "ant") {
          srAntonyms.push(refText);
        } else {
          pushSyn(refText);
        }
      }
    } else {
      const rawSyn = extractFragmentText(sr, abbreviations, { expandAbbreviations: true });
      for (const piece of rawSyn.split(/[;,|]/)) {
        pushSyn(piece);
      }
    }
  }

  // Visual XDXF structured synonym/related-entry tag: <ire>...</ire> (distinct from external <iref>)
  for (const ire of extractTagBlocks(arBody, "ire")) {
    const krefs = extractTagBlocksWithAttrs(ire, "kref");
    if (krefs.length > 0) {
      for (const ref of krefs) {
        const refText = extractFragmentText(ref.inner, abbreviations, {
          expandAbbreviations: true,
        });
        if (refText) pushSyn(refText);
      }
    } else {
      const rawIre = extractFragmentText(ire, abbreviations, { expandAbbreviations: true });
      for (const piece of rawIre.split(/[,;|]/)) {
        pushSyn(piece);
      }
    }
  }

  // 6. Tags / domains (<co>, <categ>, <dom>)
  const tags: string[] = [];
  const tagSeen = new Set<string>();
  const tagBlocks = [
    ...extractTagBlocks(arBody, "categ"),
    ...extractTagBlocks(arBody, "dom"),
    ...extractTagBlocks(arBody, "co"),
  ];
  for (const tb of tagBlocks) {
    const txt = extractFragmentText(tb, abbreviations, { expandAbbreviations: true });
    if (txt && txt.length <= 42) {
      const lower = txt.toLowerCase();
      if (!tagSeen.has(lower)) {
        tagSeen.add(lower);
        tags.push(txt);
      }
    }
  }

  // 7. Definitions (<def> / <deftext> / <dtrn> for logical, clean stripped body for visual)
  let definition = "";
  const defBlocks = extractTagBlocks(arBody, "def");
  if (defBlocks.length > 0) {
    const senses: string[] = [];
    const leafBlocks = collectLeafDefBlocks(defBlocks);
    for (const leaf of leafBlocks) {
      const deftexts = extractTagBlocks(leaf, "deftext");
      const dtrns = extractTagBlocks(leaf, "dtrn");
      let senseText = "";
      if (deftexts.length > 0) {
        senseText = deftexts
          .map((dt) =>
            extractFragmentText(dt, abbreviations, {
              expandAbbreviations: true,
              skipTags: LOGICAL_SKIP_INSIDE_DEF,
            })
          )
          .filter(Boolean)
          .join("; ");
      } else if (dtrns.length > 0) {
        senseText = dtrns
          .map((dt) => extractFragmentText(dt, abbreviations, { expandAbbreviations: true }))
          .filter(Boolean)
          .join(", ");
      } else {
        senseText = extractFragmentText(leaf, abbreviations, {
          expandAbbreviations: true,
          skipTags: LOGICAL_SKIP_INSIDE_DEF,
        });
      }
      if (senseText && !senses.includes(senseText)) {
        senses.push(senseText);
      }
    }
    if (senses.length === 1) {
      definition = senses[0];
    } else if (senses.length > 1) {
      definition = senses.map((s, idx) => `${idx + 1}. ${s}`).join(" ");
    }
  }

  if (!definition) {
    // Visual XDXF or compact <ar><k>...</k><dtrn>...</dtrn></ar> fallback
    const dtrns = extractTagBlocks(arBody, "dtrn");
    if (formatVariant === "logical" && dtrns.length > 0) {
      definition = dtrns
        .map((dt) => extractFragmentText(dt, abbreviations, { expandAbbreviations: true }))
        .filter(Boolean)
        .join("; ");
    } else {
      definition = extractFragmentText(arBody, abbreviations, {
        expandAbbreviations: true,
        skipTags: VISUAL_SKIP_FOR_DEF,
      });
    }
  }

  // Transliteration-only dictionary support (romaji, pinyin, kana, phonetic):
  // When an article has <k> + <tr> without <def>/<dtrn>/body text, promote <tr> to definition.
  if (!definition && reading) {
    definition = reading;
  }

  if (!definition) {
    return { entry: null, headwordCount: 0 };
  }

  // 8. Structured extras (Antonyms, Etymology, Cross-references)
  const extras: Array<{ label: string; value: string }> = [];
  const antBlocks = extractTagBlocks(arBody, "ant");
  const allAnts = [
    ...antBlocks.map((a) => extractFragmentText(a)).filter(Boolean),
    ...srAntonyms,
  ];
  if (allAnts.length > 0) {
    extras.push({ label: "Ant", value: Array.from(new Set(allAnts)).join(", ") });
  }

  const etmBlocks = extractTagBlocks(arBody, "etm");
  if (etmBlocks.length > 0) {
    const etms = Array.from(
      new Set(
        etmBlocks
          .map((e) => extractFragmentText(e, abbreviations, { expandAbbreviations: true }))
          .filter(Boolean)
      )
    );
    if (etms.length > 0) {
      extras.push({ label: "Etm", value: etms.join(" · ") });
    }
  }

  return {
    entry: {
      rowIndex,
      term: primaryTerm,
      definition,
      reading,
      partOfSpeech,
      example,
      synonyms,
      tags,
      extras,
    },
    headwordCount: 1 + extraHeadwords.length,
  };
}

/**
 * Single-pass, zero-DOM XDXF XML parser supporting Logical (v0.32–0.34+) and Visual (v0.29–0.31) specs.
 */
export function parseXdxfEntries(
  rawXml: string,
  options?: {
    maxArticles?: number;
    compression?: XdxfCompressionFormat;
  } & XdxfProgressOptions
): XdxfParseResult {
  if (options?.signal?.aborted) {
    throw createXdxfAbortError();
  }
  const t0 = performance.now();
  const onProgress = options?.onProgress;
  const signal = options?.signal;
  const cleanXml = rawXml.charCodeAt(0) === 0xfeff ? rawXml.slice(1) : rawXml;
  const rawXmlBytes = new TextEncoder().encode(cleanXml).byteLength;

  if (rawXmlBytes > OFFLINE_DICT_MAX_XDXF_BYTES) {
    const mb = Math.round(OFFLINE_DICT_MAX_XDXF_BYTES / (1024 * 1024));
    throw new Error(
      translateNow(
        "ui_dictionary.err_xdxf_too_large",
        { mb },
        `XDXF file exceeds the maximum decompressed limit of ${mb} MB.`
      )
    );
  }

  const lowerXml = cleanXml.toLowerCase();
  const xdxfStart = lowerXml.indexOf("<xdxf");
  if (xdxfStart < 0) {
    throw new Error(
      translateNow(
        "ui_dictionary.err_xdxf_invalid_root",
        undefined,
        "Invalid XDXF file: root <xdxf> element was not found."
      )
    );
  }

  const rootTag = readTagAt(cleanXml, xdxfStart);
  if (!rootTag) {
    throw new Error(
      translateNow(
        "ui_dictionary.err_xdxf_invalid_root",
        undefined,
        "Invalid XDXF file: root <xdxf> element was not found."
      )
    );
  }

  const rootAttrs = parseAttributes(rootTag.attrs);
  const formatAttr = (rootAttrs.format ?? "").toLowerCase();
  const revision = rootAttrs.revision || undefined;

  const abbreviations: Record<string, string> = {};
  let title = "";
  let fullTitle = "";
  let description = "";
  let sourceLang = rootAttrs.lang_from ?? "";
  let targetLang = rootAttrs.lang_to ?? "";

  // Inspect header region before first <lexicon> or <ar>
  const firstLexIdx = lowerXml.indexOf("<lexicon", rootTag.endPos);
  const firstArIdx = lowerXml.indexOf("<ar", rootTag.endPos);
  const headerEnd =
    firstLexIdx >= 0 && (firstArIdx < 0 || firstLexIdx < firstArIdx)
      ? firstLexIdx
      : firstArIdx >= 0
        ? firstArIdx
        : cleanXml.length;

  const headerSlice = cleanXml.slice(rootTag.endPos, headerEnd);

  // Logical v0.32–0.34 <meta_info> block
  const metaBlocks = extractTagBlocks(headerSlice, "meta_info");
  if (metaBlocks.length > 0) {
    const metaParsed = parseMetaInfoBlock(metaBlocks[0], abbreviations);
    title = metaParsed.title || title;
    fullTitle = metaParsed.fullTitle || fullTitle;
    description = metaParsed.description || description;
    if (!sourceLang && metaParsed.sourceLang) sourceLang = metaParsed.sourceLang;
    if (!targetLang && metaParsed.targetLang) targetLang = metaParsed.targetLang;
  } else {
    // Visual v0.29–0.31 legacy header tags directly under <xdxf>
    const legacyTitle = extractTagBlocks(headerSlice, "full_name")[0] ?? "";
    const legacyDesc = extractTagBlocks(headerSlice, "description")[0] ?? "";
    fullTitle = extractFragmentText(legacyTitle);
    title = fullTitle;
    description = extractFragmentText(legacyDesc);
    for (const sec of extractTagBlocks(headerSlice, "abbreviations")) {
      parseAbbreviationsFragment(sec, abbreviations);
    }
  }

  const formatVariant: XdxfFormatVariant =
    formatAttr === "visual"
      ? "visual"
      : formatAttr === "logical" || metaBlocks.length > 0 || firstLexIdx >= 0
        ? "logical"
        : "visual";

  const maxArticles = Math.min(
    options?.maxArticles ?? OFFLINE_DICT_MAX_ROWS,
    OFFLINE_DICT_MAX_ROWS
  );

  const entries: OfflineDictEntry[] = [];
  let skippedArticles = 0;
  let headwordVariantCount = 0;

  // Linear single-pass scan over every <ar>...</ar> article in the XML
  let pos = headerEnd;
  const xmlLen = cleanXml.length;
  let scannedArticles = 0;
  let lastProgressAt = t0;

  onProgress?.({
    phase: "parsing",
    percent: 0,
    bytesProcessed: pos,
    totalBytes: xmlLen,
    entriesParsed: 0,
    skippedArticles: 0,
    elapsedMs: 0,
  });

  while (pos < xmlLen && entries.length < maxArticles) {
    const arOpen = lowerXml.indexOf("<ar", pos);
    if (arOpen < 0) break;

    const chAfter = lowerXml.charAt(arOpen + 3);
    if (chAfter !== ">" && chAfter !== "/" && !/\s/.test(chAfter)) {
      pos = arOpen + 3;
      continue;
    }

    const arOpenTag = readTagAt(cleanXml, arOpen);
    if (!arOpenTag) {
      pos = arOpen + 3;
      continue;
    }
    if (arOpenTag.selfClosing) {
      pos = arOpenTag.endPos;
      skippedArticles += 1;
      continue;
    }

    const arClose = lowerXml.indexOf("</ar>", arOpenTag.endPos);
    if (arClose < 0) break;

    const arBody = cleanXml.slice(arOpenTag.endPos, arClose);
    pos = arClose + 5;

    const parsed = parseSingleArticle(arBody, entries.length, abbreviations, formatVariant);
    if (parsed.entry) {
      entries.push(parsed.entry);
      headwordVariantCount += parsed.headwordCount;
    } else {
      skippedArticles += 1;
    }

    scannedArticles += 1;
    if ((scannedArticles & 0xff) === 0) {
      if (signal?.aborted) {
        throw createXdxfAbortError();
      }
      if (onProgress) {
        const now = performance.now();
        if (now - lastProgressAt >= PROGRESS_THROTTLE_MS) {
          lastProgressAt = now;
          onProgress({
            phase: "parsing",
            percent: xmlLen > 0 ? Math.min(99, Math.round((pos / xmlLen) * 100)) : 99,
            bytesProcessed: pos,
            totalBytes: xmlLen,
            entriesParsed: entries.length,
            skippedArticles,
            elapsedMs: Number((now - t0).toFixed(1)),
          });
        }
      }
    }
  }

  if (signal?.aborted) {
    throw createXdxfAbortError();
  }

  const parseMs = Number((performance.now() - t0).toFixed(2));
  onProgress?.({
    phase: "parsing",
    percent: 100,
    bytesProcessed: xmlLen,
    totalBytes: xmlLen,
    entriesParsed: entries.length,
    skippedArticles,
    elapsedMs: parseMs,
  });

  const resolvedSourceLang = normalizeXdxfLangCode(sourceLang, "Auto");
  const resolvedTargetLang = normalizeXdxfLangCode(targetLang, "PT-BR");
  const resolvedTitle = title || fullTitle || "XDXF Dictionary";

  const meta: XdxfMetaInfo = {
    formatVariant,
    revision,
    fullTitle: fullTitle || undefined,
    abbreviations,
    headwordVariantCount,
    compression: options?.compression ?? "none",
    parseMs,
  };

  return {
    title: resolvedTitle,
    description,
    sourceLang: resolvedSourceLang,
    targetLang: resolvedTargetLang,
    meta,
    entries,
    skippedArticles,
    rawXmlBytes,
  };
}

/**
 * Inspects an XDXF payload for the Import Wizard preview (metadata, counts, and sample entries).
 */
export function detectXdxfFormat(
  rawXml: string,
  compression: XdxfCompressionFormat = "none"
): XdxfDetectionResult {
  if (!rawXml.trim()) {
    return {
      valid: false,
      title: "",
      description: "",
      sourceLang: "Auto",
      targetLang: "PT-BR",
      formatVariant: "logical",
      abbreviationCount: 0,
      entryCount: 0,
      headwordVariantCount: 0,
      skippedArticles: 0,
      compression,
      parseMs: 0,
      previewEntries: [],
    };
  }

  try {
    const parsed = parseXdxfEntries(rawXml, { compression });
    return {
      valid: parsed.entries.length > 0,
      title: parsed.title,
      description: parsed.description,
      sourceLang: parsed.sourceLang,
      targetLang: parsed.targetLang,
      formatVariant: parsed.meta.formatVariant,
      revision: parsed.meta.revision,
      abbreviationCount: Object.keys(parsed.meta.abbreviations).length,
      entryCount: parsed.entries.length,
      headwordVariantCount: parsed.meta.headwordVariantCount,
      skippedArticles: parsed.skippedArticles,
      compression,
      parseMs: parsed.meta.parseMs,
      previewEntries: parsed.entries.slice(0, 8),
      error:
        parsed.entries.length === 0
          ? translateNow(
              "ui_dictionary.err_xdxf_no_articles",
              undefined,
              "No valid <ar> articles with headword and definition were found in this XDXF file."
            )
          : undefined,
    };
  } catch (err: unknown) {
    return {
      valid: false,
      title: "",
      description: "",
      sourceLang: "Auto",
      targetLang: "PT-BR",
      formatVariant: "logical",
      abbreviationCount: 0,
      entryCount: 0,
      headwordVariantCount: 0,
      skippedArticles: 0,
      compression,
      parseMs: 0,
      previewEntries: [],
      error:
        err instanceof Error
          ? err.message
          : translateNow(
              "ui_dictionary.err_xdxf_parse",
              undefined,
              "Failed to parse XDXF XML file."
            ),
    };
  }
}

/**
 * Serializes OfflineDictEntry records into valid XDXF v0.34 Logical XML.
 */
export function serializeEntriesToXdxf(
  entries: OfflineDictEntry[],
  meta: {
    name: string;
    description?: string;
    sourceLang?: string;
    targetLang?: string;
    abbreviations?: Readonly<Record<string, string>>;
  }
): string {
  const langFrom = escapeXmlText((meta.sourceLang || "ENG").trim());
  const langTo = escapeXmlText((meta.targetLang || "POR").trim());
  const title = escapeXmlText((meta.name || "Hibi XDXF Dictionary").trim());
  const desc = escapeXmlText((meta.description || "").trim());

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<xdxf lang_from="${langFrom}" lang_to="${langTo}" format="logical" revision="034">`,
    "  <meta_info>",
    `    <title>${title}</title>`,
    `    <full_title>${title}</full_title>`,
  ];

  if (desc) {
    lines.push(`    <description>${desc}</description>`);
  }

  const abbrEntries = meta.abbreviations ? Object.entries(meta.abbreviations) : [];
  if (abbrEntries.length > 0) {
    lines.push("    <abbreviations>");
    for (const [k, v] of abbrEntries) {
      lines.push(
        `      <abbr_def><abbr_k>${escapeXmlText(k)}</abbr_k><abbr_v>${escapeXmlText(v)}</abbr_v></abbr_def>`
      );
    }
    lines.push("    </abbreviations>");
  }

  lines.push("  </meta_info>");
  lines.push("  <lexicon>");

  for (const entry of entries) {
    lines.push("    <ar>");
    lines.push(`      <k>${escapeXmlText(entry.term)}</k>`);
    if (entry.reading) {
      lines.push(`      <tr>${escapeXmlText(entry.reading)}</tr>`);
    }
    if (entry.partOfSpeech) {
      lines.push(`      <gr>${escapeXmlText(entry.partOfSpeech)}</gr>`);
    }
    lines.push("      <def>");
    lines.push(`        <deftext>${escapeXmlText(entry.definition)}</deftext>`);
    if (entry.example) {
      lines.push(`        <ex>${escapeXmlText(entry.example)}</ex>`);
    }
    if (entry.synonyms.length > 0) {
      const refs = entry.synonyms
        .map((s) => `<kref>${escapeXmlText(s)}</kref>`)
        .join(" ");
      lines.push(`        <sr>${refs}</sr>`);
    }
    for (const tag of entry.tags) {
      lines.push(`        <categ>${escapeXmlText(tag)}</categ>`);
    }
    for (const ex of entry.extras) {
      if (ex.label.toLowerCase() === "ant") {
        lines.push(`        <ant>${escapeXmlText(ex.value)}</ant>`);
      } else if (ex.label.toLowerCase() === "etm") {
        lines.push(`        <etm>${escapeXmlText(ex.value)}</etm>`);
      }
    }
    lines.push("      </def>");
    lines.push("    </ar>");
  }

  lines.push("  </lexicon>");
  lines.push("</xdxf>");
  return lines.join("\n");
}

/**
 * Builds a compact, valid XDXF v0.34 Logical sample demonstrating `<meta_info>`, `<abbreviations>`,
 * `<opt>` optional headword affixes, IPA `<tr>`, `<def>`, `<ex>`, `<sr><kref>`, and `<categ>`.
 */
export function buildSampleXdxfXml(
  t?: (key: string, params?: Record<string, string | number>, fallbackText?: string) => string
): string {
  const title = t
    ? t("xdxf_wizard.sample_title", undefined, "XDXF Engineering Sample (EN → PT)")
    : "XDXF Engineering Sample (EN → PT)";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xdxf lang_from="ENG" lang_to="POR" format="logical" revision="034">',
    "  <meta_info>",
    `    <title>${escapeXmlText(title)}</title>`,
    "    <description>Compact XDXF v0.34 sample with abbreviations, IPA, and optional headword affixes.</description>",
    "    <abbreviations>",
    "      <abbr_def><abbr_k>n.</abbr_k><abbr_v>noun</abbr_v></abbr_def>",
    "      <abbr_def><abbr_k>v.</abbr_k><abbr_v>verb</abbr_v></abbr_def>",
    "      <abbr_def><abbr_k>adj.</abbr_k><abbr_v>adjective</abbr_v></abbr_def>",
    "    </abbreviations>",
    "  </meta_info>",
    "  <lexicon>",
    "    <ar>",
    "      <k>optimize<opt>s</opt></k>",
    "      <k>optimise</k>",
    "      <tr>/ˈɒp.tɪ.maɪz/</tr>",
    "      <gr><abbr>v.</abbr></gr>",
    "      <def>",
    "        <deftext>To make a system, algorithm, or lookup structure as fast and resource-efficient as possible.</deftext>",
    "        <ex><ex_orig>We optimize single-word lookups for sub-millisecond latency.</ex_orig><ex_tran>Sub-millisecond O(1) dictionary lookups in memory.</ex_tran></ex>",
    "        <sr><kref>tune</kref> <kref>refine</kref></sr>",
    "        <categ>engineering</categ>",
    "      </def>",
    "    </ar>",
    "    <ar>",
    "      <k>lexeme<opt>s</opt></k>",
    "      <tr>/ˈlɛk.siːm/</tr>",
    "      <gr><abbr>n.</abbr></gr>",
    "      <def>",
    "        <deftext>A fundamental unit of lexical meaning underlying a set of inflected word forms.</deftext>",
    "        <ex><ex_orig>Run, runs, and running belong to the same lexeme.</ex_orig><ex_tran>All inflections map to one canonical headword.</ex_tran></ex>",
    "        <sr><kref>lemma</kref> <kref>headword</kref></sr>",
    "        <categ>linguistics</categ>",
    "      </def>",
    "    </ar>",
    "    <ar>",
    "      <k>ephemera</k>",
    "      <tr>/ɪˈfɛm.ər.ə/</tr>",
    "      <gr><abbr>n.</abbr></gr>",
    "      <def>",
    "        <deftext>Things that exist or are enjoyed for only a brief period of time.</deftext>",
    "        <sr><kref>transience</kref></sr>",
    "        <categ>literature</categ>",
    "      </def>",
    "    </ar>",
    "  </lexicon>",
    "</xdxf>",
  ].join("\n");
}
