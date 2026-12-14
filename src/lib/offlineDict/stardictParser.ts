/**
 * Hibi Offline StarDict Dictionary Parser (Dec 2026)
 *
 * Complete binary StarDict 2.4.2 / 3.0.0 reader supporting:
 * - `.ifo` metadata header (`bookname`, `wordcount`, `synwordcount`, `idxfilesize`,
 *   `idxoffsetbits` [32-bit & 64-bit], `sametypesequence`, `author`, `description`, `date`)
 * - `.idx` (and `.idx.gz`) binary headword table (null-terminated UTF-8 + big-endian offset/size)
 * - `.dict` and `.dict.dz` (RFC 1952 dictzip / gzip compressed payload)
 * - `.syn` (and `.syn.gz`) binary synonym table mapping aliases to original `.idx` word indices
 * - Payload type decoding: `m` (plain text), `g` (Pango markup), `h` (HTML), `x` (XDXF),
 *   `t`/`y` (IPA/phonetic reading), `l` (locale text), and mixed untyped records
 * - Both multi-file selection (`.ifo` + `.idx` + `.dict[.dz]` + optional `.syn`)
 *   AND single `.zip` archive bundles
 */

import JSZip from "jszip";
import { decodeXmlEntities } from "./xdxfParser";
import { gunzipBytes, isGzipMagic } from "./yomitanParser";
import {
  OFFLINE_DICT_MAX_ROWS,
  type OfflineDictEntry,
} from "./offlineDictTypes";

export interface StarDictIfoMeta {
  version: string;
  bookname: string;
  wordcount: number;
  synwordcount: number;
  idxfilesize: number;
  idxoffsetbits: 32 | 64;
  sametypesequence: string;
  author: string;
  description: string;
  date: string;
}

export interface StarDictInputBundle {
  ifoBytes: Uint8Array;
  idxBytes: Uint8Array;
  dictBytes: Uint8Array;
  synBytes?: Uint8Array;
  fileName?: string;
}

export interface StarDictParseResult {
  meta: StarDictIfoMeta;
  entries: OfflineDictEntry[];
  skippedCount: number;
  synonymCount: number;
  compression: "none" | "dictzip" | "gzip" | "zip";
  parseMs: number;
  rawByteSize: number;
}

interface RawIdxRecord {
  word: string;
  offset: number;
  size: number;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function collapseWs(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

function stripMarkupToPlain(raw: string): string {
  const noScript = raw.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const withBreaks = noScript
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|def|dtrn|ex)>/gi, "\n");
  const stripped = decodeXmlEntities(withBreaks.replace(/<[^>]+>/g, " "));
  return stripped
    .split(/\r?\n+/)
    .map((line) => collapseWs(line))
    .filter(Boolean)
    .join(" · ");
}

/**
 * Parses a StarDict `.ifo` header file.
 */
export function parseStarDictIfo(ifoText: string): StarDictIfoMeta {
  const lines = ifoText.replace(/^\uFEFF/, "").split(/\r?\n/);
  const map = new Map<string, string>();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim().toLowerCase();
    const val = trimmed.slice(eqIdx + 1).trim();
    map.set(key, val);
  }

  const bitsRaw = Number.parseInt(map.get("idxoffsetbits") ?? "32", 10);
  const idxoffsetbits: 32 | 64 = bitsRaw === 64 ? 64 : 32;

  return {
    version: map.get("version") ?? "2.4.2",
    bookname: map.get("bookname") ?? "",
    wordcount: Number.parseInt(map.get("wordcount") ?? "0", 10) || 0,
    synwordcount: Number.parseInt(map.get("synwordcount") ?? "0", 10) || 0,
    idxfilesize: Number.parseInt(map.get("idxfilesize") ?? "0", 10) || 0,
    idxoffsetbits,
    sametypesequence: map.get("sametypesequence") ?? "",
    author: map.get("author") ?? "",
    description: map.get("description") ?? "",
    date: map.get("date") ?? "",
  };
}

/**
 * Parses a StarDict binary `.idx` index table (32-bit or 64-bit offsets).
 */
export function parseStarDictIdx(
  idxBytes: Uint8Array,
  idxOffsetBits: 32 | 64 = 32
): RawIdxRecord[] {
  const records: RawIdxRecord[] = [];
  const view = new DataView(idxBytes.buffer, idxBytes.byteOffset, idxBytes.byteLength);
  const offsetWidth = idxOffsetBits === 64 ? 8 : 4;
  let pos = 0;
  const len = idxBytes.byteLength;

  while (pos < len && records.length < OFFLINE_DICT_MAX_ROWS) {
    let nul = pos;
    while (nul < len && idxBytes[nul] !== 0) {
      nul += 1;
    }
    if (nul >= len) break;
    const word = utf8Decoder.decode(idxBytes.subarray(pos, nul)).trim();
    pos = nul + 1;

    if (pos + offsetWidth + 4 > len) break;

    let offset = 0;
    if (offsetWidth === 8) {
      const hi = view.getUint32(pos, false);
      const lo = view.getUint32(pos + 4, false);
      offset = hi * 4294967296 + lo;
    } else {
      offset = view.getUint32(pos, false);
    }
    const size = view.getUint32(pos + offsetWidth, false);
    pos += offsetWidth + 4;

    if (word) {
      records.push({ word, offset, size });
    }
  }

  return records;
}

/**
 * Parses a StarDict `.syn` synonym table mapping synonym -> original 0-based `.idx` index.
 */
export function parseStarDictSyn(synBytes: Uint8Array): Map<number, string[]> {
  const byOriginalIdx = new Map<number, string[]>();
  const view = new DataView(synBytes.buffer, synBytes.byteOffset, synBytes.byteLength);
  let pos = 0;
  const len = synBytes.byteLength;

  while (pos < len) {
    let nul = pos;
    while (nul < len && synBytes[nul] !== 0) {
      nul += 1;
    }
    if (nul >= len) break;
    const syn = utf8Decoder.decode(synBytes.subarray(pos, nul)).trim();
    pos = nul + 1;
    if (pos + 4 > len) break;
    const origIdx = view.getUint32(pos, false);
    pos += 4;
    if (!syn) continue;
    let list = byOriginalIdx.get(origIdx);
    if (!list) {
      list = [];
      byOriginalIdx.set(origIdx, list);
    }
    if (!list.includes(syn)) list.push(syn);
  }

  return byOriginalIdx;
}

interface DecodedStarDictFields {
  definition: string;
  reading?: string;
}

function decodeTypedSegment(typeCode: string, payload: Uint8Array): { text: string; isReading: boolean } {
  const rawText = utf8Decoder.decode(payload);
  switch (typeCode) {
    case "t":
    case "y":
      return { text: collapseWs(rawText), isReading: true };
    case "h":
    case "g":
    case "x":
      return { text: stripMarkupToPlain(rawText), isReading: false };
    case "m":
    case "l":
    case "k":
    case "w":
      return {
        text: rawText
          .split(/\r?\n+/)
          .map((l) => collapseWs(l))
          .filter(Boolean)
          .join(" · "),
        isReading: false,
      };
    default:
      // Binary resource types ('W', 'P', 'r', etc.) are skipped in text lookup
      return { text: "", isReading: false };
  }
}

/**
 * Decodes a StarDict `.dict` record slice according to `sametypesequence` (or embedded type markers).
 */
export function decodeStarDictRecord(
  dictBytes: Uint8Array,
  offset: number,
  size: number,
  sametypesequence: string
): DecodedStarDictFields {
  if (offset < 0 || size <= 0 || offset + size > dictBytes.byteLength) {
    return { definition: "" };
  }
  const slice = dictBytes.subarray(offset, offset + size);
  const defs: string[] = [];
  let reading: string | undefined;

  if (sametypesequence.length > 0) {
    let pos = 0;
    for (let i = 0; i < sametypesequence.length && pos < slice.byteLength; i++) {
      const typeCode = sametypesequence[i];
      const isLast = i === sametypesequence.length - 1;
      const isUpperBinary = typeCode >= "A" && typeCode <= "Z";

      let segEnd = slice.byteLength;
      if (!isLast) {
        if (isUpperBinary) {
          if (pos + 4 > slice.byteLength) break;
          const segView = new DataView(slice.buffer, slice.byteOffset + pos, 4);
          const segLen = segView.getUint32(0, false);
          pos += 4;
          segEnd = Math.min(slice.byteLength, pos + segLen);
        } else {
          let nul = pos;
          while (nul < slice.byteLength && slice[nul] !== 0) nul += 1;
          segEnd = nul;
        }
      }

      const seg = slice.subarray(pos, segEnd);
      const decoded = decodeTypedSegment(typeCode, seg);
      if (decoded.text) {
        if (decoded.isReading && !reading) {
          reading = decoded.text;
        } else if (!decoded.isReading) {
          defs.push(decoded.text);
        }
      }
      pos = isUpperBinary ? segEnd : segEnd + 1;
    }
  } else {
    // Untyped stream: each field starts with 1-byte ASCII type identifier
    let pos = 0;
    while (pos < slice.byteLength) {
      const typeCode = String.fromCharCode(slice[pos]);
      pos += 1;
      const isUpperBinary = typeCode >= "A" && typeCode <= "Z";
      if (isUpperBinary) {
        if (pos + 4 > slice.byteLength) break;
        const segView = new DataView(slice.buffer, slice.byteOffset + pos, 4);
        const segLen = segView.getUint32(0, false);
        pos += 4;
        pos = Math.min(slice.byteLength, pos + segLen);
      } else {
        let nul = pos;
        while (nul < slice.byteLength && slice[nul] !== 0) nul += 1;
        const seg = slice.subarray(pos, nul);
        const decoded = decodeTypedSegment(typeCode, seg);
        if (decoded.text) {
          if (decoded.isReading && !reading) {
            reading = decoded.text;
          } else if (!decoded.isReading) {
            defs.push(decoded.text);
          }
        }
        pos = nul + 1;
      }
    }
  }

  return {
    definition: defs.join(" | "),
    reading,
  };
}

/**
 * Parses a StarDict dictionary from its component byte arrays (`.ifo`, `.idx`, `.dict`/`.dict.dz`, optional `.syn`).
 */
export async function parseStarDictBundle(
  bundle: StarDictInputBundle
): Promise<StarDictParseResult> {
  const t0 = performance.now();
  const ifoText = utf8Decoder.decode(bundle.ifoBytes);
  const meta = parseStarDictIfo(ifoText);

  const idxBytes = isGzipMagic(bundle.idxBytes) ? await gunzipBytes(bundle.idxBytes) : bundle.idxBytes;
  let compression: "none" | "dictzip" | "gzip" = "none";
  let dictBytes = bundle.dictBytes;
  if (isGzipMagic(bundle.dictBytes)) {
    // RFC 1952 dictzip check: FEXTRA flag (0x04) + SI1='R', SI2='A'
    const isDz =
      bundle.dictBytes.byteLength >= 16 &&
      (bundle.dictBytes[3] & 0x04) !== 0 &&
      bundle.dictBytes[12] === 0x52 &&
      bundle.dictBytes[13] === 0x41;
    compression = isDz ? "dictzip" : "gzip";
    dictBytes = await gunzipBytes(bundle.dictBytes);
  }

  let synMap = new Map<number, string[]>();
  if (bundle.synBytes && bundle.synBytes.byteLength > 0) {
    const rawSyn = isGzipMagic(bundle.synBytes)
      ? await gunzipBytes(bundle.synBytes)
      : bundle.synBytes;
    synMap = parseStarDictSyn(rawSyn);
  }

  const idxRecords = parseStarDictIdx(idxBytes, meta.idxoffsetbits);
  const entries: OfflineDictEntry[] = [];
  let skippedCount = 0;
  let synonymCount = 0;

  for (let i = 0; i < idxRecords.length; i++) {
    const rec = idxRecords[i];
    const decoded = decodeStarDictRecord(dictBytes, rec.offset, rec.size, meta.sametypesequence);
    if (!decoded.definition) {
      skippedCount += 1;
      continue;
    }
    const synonyms = synMap.get(i) ?? [];
    synonymCount += synonyms.length;
    entries.push({
      rowIndex: entries.length + 1,
      term: rec.word,
      definition: decoded.definition,
      reading: decoded.reading,
      synonyms,
      tags: [],
      extras: [],
    });
  }

  if (!meta.bookname) {
    meta.bookname =
      (bundle.fileName ?? "StarDict Dictionary").replace(/\.(?:ifo|zip)$/i, "") ||
      "StarDict Dictionary";
  }

  return {
    meta,
    entries,
    skippedCount,
    synonymCount,
    compression,
    parseMs: Number((performance.now() - t0).toFixed(2)),
    rawByteSize: bundle.ifoBytes.byteLength + idxBytes.byteLength + dictBytes.byteLength,
  };
}

/**
 * Parses a StarDict dictionary packed inside a `.zip` archive (auto-locates `.ifo`, `.idx`, `.dict[.dz]`, `.syn`).
 */
export async function parseStarDictZip(
  zipBytes: Uint8Array,
  fileName = "stardict.zip"
): Promise<StarDictParseResult> {
  const zip = await JSZip.loadAsync(zipBytes);
  const ifoEntry = zip.file(/\.ifo$/i)[0];
  const idxEntry = zip.file(/\.idx(?:\.gz)?$/i)[0];
  const dictEntry = zip.file(/\.dict(?:\.(?:dz|gz))?$/i)[0];
  const synEntry = zip.file(/\.syn(?:\.gz)?$/i)[0];

  if (!ifoEntry || !idxEntry || !dictEntry) {
    throw new Error("Invalid StarDict archive: requires .ifo, .idx, and .dict (or .dict.dz) files.");
  }

  const [ifoBytes, idxBytes, dictBytes, synBytes] = await Promise.all([
    ifoEntry.async("uint8array"),
    idxEntry.async("uint8array"),
    dictEntry.async("uint8array"),
    synEntry ? synEntry.async("uint8array") : Promise.resolve(undefined),
  ]);

  const result = await parseStarDictBundle({
    ifoBytes,
    idxBytes,
    dictBytes,
    synBytes,
    fileName,
  });
  return {
    ...result,
    compression: "zip",
  };
}

/**
 * Serializes a list of entries into a valid binary StarDict `.zip` (`.ifo` + `.idx` + `.dict` + `.syn`)
 * for instant demo loading and round-trip verification.
 */
export async function buildSampleStarDictZipBytes(options?: {
  idxOffsetBits?: 32 | 64;
  gzipDict?: boolean;
}): Promise<Uint8Array> {
  const offsetBits: 32 | 64 = options?.idxOffsetBits ?? 32;
  const encoder = new TextEncoder();

  const items: Array<{ term: string; reading: string; def: string; syns: string[] }> = [
    {
      term: "correr",
      reading: "/koˈʁeɾ/",
      def: "Mover-se rapidamente com passadas aceleradas; fluir ou decorrer com rapidez.",
      syns: ["disparar", "apressar-se"],
    },
    {
      term: "falar",
      reading: "/faˈlaɾ/",
      def: "Expressar pensamentos ou ideias por meio de palavras faladas; conversar.",
      syns: ["conversar", "dizer"],
    },
    {
      term: "fazer",
      reading: "/faˈzeɾ/",
      def: "Realizar, construir, executar ou produzir uma tarefa ou objeto.",
      syns: ["realizar", "executar"],
    },
    {
      term: "\uba39\ub2e4", // 먹다
      reading: "meok-da",
      def: "To eat; to consume food or drink (Korean core verb).",
      syns: ["\ub4dc\uc2dc\ub2e4"],
    },
    {
      term: "\uac00\ub2e4", // 가다
      reading: "ga-da",
      def: "To go; to head toward a destination (Korean core verb).",
      syns: ["\ud5a5\ud558\ub2e4"],
    },
  ];

  // Sort by UTF-8 byte order (StarDict convention)
  items.sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));

  const dictChunks: Uint8Array[] = [];
  const idxChunks: Uint8Array[] = [];
  const synChunks: Uint8Array[] = [];
  let dictOffset = 0;

  items.forEach((item, wordIndex) => {
    const readingBytes = encoder.encode(item.reading);
    const defBytes = encoder.encode(item.def);
    // sametypesequence = "tm" => phonetic NUL-terminated + plain text
    const record = new Uint8Array(readingBytes.byteLength + 1 + defBytes.byteLength);
    record.set(readingBytes, 0);
    record[readingBytes.byteLength] = 0;
    record.set(defBytes, readingBytes.byteLength + 1);
    dictChunks.push(record);

    const termBytes = encoder.encode(item.term);
    const offsetWidth = offsetBits === 64 ? 8 : 4;
    const idxEntry = new Uint8Array(termBytes.byteLength + 1 + offsetWidth + 4);
    idxEntry.set(termBytes, 0);
    idxEntry[termBytes.byteLength] = 0;
    const view = new DataView(idxEntry.buffer);
    if (offsetWidth === 8) {
      view.setUint32(termBytes.byteLength + 1, Math.floor(dictOffset / 4294967296), false);
      view.setUint32(termBytes.byteLength + 5, dictOffset >>> 0, false);
    } else {
      view.setUint32(termBytes.byteLength + 1, dictOffset, false);
    }
    view.setUint32(termBytes.byteLength + 1 + offsetWidth, record.byteLength, false);
    idxChunks.push(idxEntry);

    for (const syn of item.syns) {
      const synBytes = encoder.encode(syn);
      const synEntry = new Uint8Array(synBytes.byteLength + 1 + 4);
      synEntry.set(synBytes, 0);
      synEntry[synBytes.byteLength] = 0;
      new DataView(synEntry.buffer).setUint32(synBytes.byteLength + 1, wordIndex, false);
      synChunks.push(synEntry);
    }

    dictOffset += record.byteLength;
  });

  const concat = (parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
    const out = new Uint8Array(total);
    let p = 0;
    for (const chunk of parts) {
      out.set(chunk, p);
      p += chunk.byteLength;
    }
    return out;
  };

  const dictRaw = concat(dictChunks);
  const idxRaw = concat(idxChunks);
  const synRaw = concat(synChunks);

  let dictFinal = dictRaw;
  let dictFileName = "hibi-sample.dict";
  if (options?.gzipDict && typeof CompressionStream !== "undefined") {
    const copy = new Uint8Array(dictRaw.byteLength);
    copy.set(dictRaw);
    const compressedStream = new Blob([copy]).stream().pipeThrough(new CompressionStream("gzip"));
    dictFinal = new Uint8Array(await new Response(compressedStream).arrayBuffer());
    dictFileName = "hibi-sample.dict.dz";
  }

  const ifoText = [
    "StarDict's dict ifo file",
    "version=3.0.0",
    "bookname=Hibi Multilingual Verbs (StarDict)",
    `wordcount=${items.length}`,
    `synwordcount=${items.reduce((a, b) => a + b.syns.length, 0)}`,
    `idxfilesize=${idxRaw.byteLength}`,
    `idxoffsetbits=${offsetBits}`,
    "sametypesequence=tm",
    "author=Hibi Sample",
    "description=Sample StarDict 3.0 dictionary with phonetic readings and synonyms.",
  ].join("\n");

  const zip = new JSZip();
  zip.file("hibi-sample.ifo", ifoText);
  zip.file("hibi-sample.idx", idxRaw);
  zip.file(dictFileName, dictFinal);
  if (synRaw.byteLength > 0) {
    zip.file("hibi-sample.syn", synRaw);
  }
  return zip.generateAsync({ type: "uint8array" });
}
