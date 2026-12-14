/**
 * Hibi Unified Community Dictionary Loader (Dec 2026)
 *
 * Auto-detects and parses community-standard offline dictionaries from single files,
 * multi-file StarDict bundles, ZIP archives, or pasted text:
 * - Yomitan / Yomichan (`.zip`, `term_bank_*.json`) & JMdict (`.xml`, `.xml.gz`)
 * - StarDict (`.ifo` + `.idx` + `.dict`/`.dict.dz` + optional `.syn`, or `.zip`)
 * - ABBYY Lingvo DSL (`.dsl`, `.dsl.dz`, `.dsl.gz`, or `.zip`)
 */

import JSZip from "jszip";
import {
  gunzipBytes,
  isGzipMagic,
  isJmdictXmlContent,
  isZipMagic,
  parseJmdictXml,
  parseYomitanTermBankJson,
  parseYomitanZip,
} from "./yomitanParser";
import { parseStarDictBundle, parseStarDictZip } from "./stardictParser";
import { isDslTextContent, parseDslBytes, parseDslContent } from "./dslParser";
import type {
  CommunityDictFormat,
  CommunityDictParseResult,
  OfflineDictSourceFormat,
} from "./offlineDictTypes";

export interface NamedBinaryFile {
  name: string;
  bytes: Uint8Array;
}

/**
 * Inspects a file name (or set of file names) to infer the dictionary source format.
 */
export function detectFormatFromFileNames(fileNames: string[]): OfflineDictSourceFormat | null {
  const lowers = fileNames.map((n) => n.trim().toLowerCase());
  if (lowers.some((n) => n.endsWith(".ifo") || n.endsWith(".idx") || n.endsWith(".dict") || n.endsWith(".dict.dz"))) {
    return "stardict";
  }
  if (lowers.some((n) => n.endsWith(".dsl") || n.endsWith(".dsl.dz") || n.endsWith(".dsl.gz"))) {
    return "dsl";
  }
  if (lowers.some((n) => /jmdict/i.test(n) || /term_bank_\d+\.json$/i.test(n))) {
    return "yomitan";
  }
  if (lowers.some((n) => n.endsWith(".xdxf") || n.endsWith(".xdxf.gz") || n.endsWith(".xdxf.dz") || n.endsWith(".xdxf.zip"))) {
    return "xdxf";
  }
  if (lowers.some((n) => n.endsWith(".csv") || n.endsWith(".tsv"))) {
    return "csv";
  }
  return null;
}

/**
 * Inspects a ZIP archive's directory table (without full extraction) to classify its dictionary format.
 */
export async function inspectZipDictionaryFormat(
  zipBytes: Uint8Array
): Promise<OfflineDictSourceFormat | null> {
  try {
    const zip = await JSZip.loadAsync(zipBytes);
    const names = Object.keys(zip.files).map((n) => n.toLowerCase());
    if (names.some((n) => /(?:^|\/)index\.json$/.test(n)) && names.some((n) => /term_bank_\d+\.json$/.test(n))) {
      return "yomitan";
    }
    if (names.some((n) => n.endsWith(".ifo")) && names.some((n) => /\.idx(?:\.gz)?$/.test(n))) {
      return "stardict";
    }
    if (names.some((n) => /\.dsl(?:\.(?:dz|gz))?$/.test(n))) {
      return "dsl";
    }
    if (names.some((n) => /\.xdxf(?:\.(?:gz|dz))?$/.test(n))) {
      return "xdxf";
    }
    if (names.some((n) => /jmdict.*\.xml$/i.test(n))) {
      return "yomitan";
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Parses one or more uploaded/dropped binary files as Yomitan/JMdict, StarDict, or DSL.
 */
export async function parseCommunityDictionaryFiles(
  files: NamedBinaryFile[],
  preferredFormat?: CommunityDictFormat
): Promise<CommunityDictParseResult> {
  if (files.length === 0) {
    throw new Error("No dictionary files provided.");
  }

  // Case 1: Multi-file StarDict bundle (.ifo + .idx + .dict[.dz] + optional .syn)
  const ifoFile = files.find((f) => f.name.toLowerCase().endsWith(".ifo"));
  const idxFile = files.find((f) => /\.idx(?:\.gz)?$/i.test(f.name));
  const dictFile = files.find((f) => /\.dict(?:\.(?:dz|gz))?$/i.test(f.name));
  const synFile = files.find((f) => /\.syn(?:\.gz)?$/i.test(f.name));

  if (ifoFile || idxFile || dictFile) {
    if (!ifoFile || !idxFile || !dictFile) {
      throw new Error(
        "StarDict import requires .ifo, .idx, and .dict (or .dict.dz) files selected together, or packed inside a .zip archive."
      );
    }
    const parsed = await parseStarDictBundle({
      ifoBytes: ifoFile.bytes,
      idxBytes: idxFile.bytes,
      dictBytes: dictFile.bytes,
      synBytes: synFile?.bytes,
      fileName: ifoFile.name,
    });
    return {
      format: "stardict",
      subformat: "stardict-bundle",
      title: parsed.meta.bookname,
      description: parsed.meta.description,
      sourceLang: "Auto",
      targetLang: "Auto",
      entries: parsed.entries,
      skippedCount: parsed.skippedCount,
      rawByteSize: parsed.rawByteSize,
      meta: {
        format: "stardict",
        subformat: "stardict-bundle",
        revision: parsed.meta.version,
        author: parsed.meta.author || undefined,
        compression: parsed.compression,
        sametypesequence: parsed.meta.sametypesequence || undefined,
        idxOffsetBits: parsed.meta.idxoffsetbits,
        variantCount: parsed.synonymCount,
        parseMs: parsed.parseMs,
      },
    };
  }

  // Single-file inspection
  const primary = files[0];
  const lower = primary.name.toLowerCase();

  // Case 2: ZIP archive -> auto-detect Yomitan vs StarDict vs DSL vs JMdict inside ZIP
  if (isZipMagic(primary.bytes) || lower.endsWith(".zip")) {
    const zipKind = await inspectZipDictionaryFormat(primary.bytes);
    if (zipKind === "yomitan" || (!zipKind && preferredFormat === "yomitan")) {
      // Check if it contains JMdict XML instead of index.json
      const zip = await JSZip.loadAsync(primary.bytes);
      const hasIndex = zip.file(/(?:^|\/)index\.json$/i).length > 0;
      if (hasIndex) {
        const res = await parseYomitanZip(primary.bytes, primary.name);
        return {
          format: "yomitan",
          subformat: "yomitan-zip",
          title: res.title,
          description: res.description,
          sourceLang: res.sourceLang,
          targetLang: res.targetLang,
          entries: res.entries,
          skippedCount: res.skippedCount,
          rawByteSize: res.rawByteSize,
          meta: {
            format: "yomitan",
            subformat: "yomitan-zip",
            revision: res.revision || undefined,
            author: res.author || undefined,
            compression: "zip",
            variantCount: res.variantCount,
            parseMs: res.parseMs,
          },
        };
      }
      const jmdictEntry = zip.file(/jmdict.*\.xml$/i)[0];
      if (jmdictEntry) {
        const xmlText = await jmdictEntry.async("string");
        const res = parseJmdictXml(xmlText, jmdictEntry.name, "none");
        return {
          format: "yomitan",
          subformat: "jmdict-xml",
          title: res.title,
          description: res.description,
          sourceLang: res.sourceLang,
          targetLang: res.targetLang,
          entries: res.entries,
          skippedCount: res.skippedCount,
          rawByteSize: res.rawByteSize,
          meta: {
            format: "yomitan",
            subformat: "jmdict-xml",
            revision: res.revision,
            author: res.author,
            compression: "zip",
            variantCount: res.variantCount,
            parseMs: res.parseMs,
          },
        };
      }
    }

    if (zipKind === "stardict" || (!zipKind && preferredFormat === "stardict")) {
      const res = await parseStarDictZip(primary.bytes, primary.name);
      return {
        format: "stardict",
        subformat: "stardict-zip",
        title: res.meta.bookname,
        description: res.meta.description,
        sourceLang: "Auto",
        targetLang: "Auto",
        entries: res.entries,
        skippedCount: res.skippedCount,
        rawByteSize: res.rawByteSize,
        meta: {
          format: "stardict",
          subformat: "stardict-zip",
          revision: res.meta.version,
          author: res.meta.author || undefined,
          compression: "zip",
          sametypesequence: res.meta.sametypesequence || undefined,
          idxOffsetBits: res.meta.idxoffsetbits,
          variantCount: res.synonymCount,
          parseMs: res.parseMs,
        },
      };
    }

    if (zipKind === "dsl" || (!zipKind && preferredFormat === "dsl")) {
      const zip = await JSZip.loadAsync(primary.bytes);
      const dslEntry = zip.file(/\.dsl(?:\.(?:dz|gz))?$/i)[0];
      if (!dslEntry) {
        throw new Error("ZIP archive does not contain a .dsl dictionary file.");
      }
      const innerBytes = await dslEntry.async("uint8array");
      const res = await parseDslBytes(innerBytes, dslEntry.name);
      return {
        format: "dsl",
        subformat: "dsl-text",
        title: res.title,
        description: "",
        sourceLang: res.sourceLang,
        targetLang: res.targetLang,
        entries: res.entries,
        skippedCount: res.skippedCount,
        rawByteSize: res.rawByteSize,
        meta: {
          format: "dsl",
          subformat: "dsl-text",
          compression: "zip",
          encoding: res.encoding,
          variantCount: res.variantCount,
          parseMs: res.parseMs,
        },
      };
    }

    throw new Error(
      "Unsupported ZIP structure. Expected Yomitan (index.json + term_bank_*.json), StarDict (.ifo + .idx + .dict), or DSL (.dsl)."
    );
  }

  // Case 3: DSL file (.dsl, .dsl.dz, .dsl.gz)
  if (lower.endsWith(".dsl") || lower.endsWith(".dsl.dz") || lower.endsWith(".dsl.gz") || preferredFormat === "dsl") {
    const res = await parseDslBytes(primary.bytes, primary.name);
    return {
      format: "dsl",
      subformat: "dsl-text",
      title: res.title,
      description: "",
      sourceLang: res.sourceLang,
      targetLang: res.targetLang,
      entries: res.entries,
      skippedCount: res.skippedCount,
      rawByteSize: res.rawByteSize,
      meta: {
        format: "dsl",
        subformat: "dsl-text",
        compression: res.compression,
        encoding: res.encoding,
        variantCount: res.variantCount,
        parseMs: res.parseMs,
      },
    };
  }

  // Case 4: JSON Yomitan term bank or JMdict XML (optionally gzipped)
  let rawBytes = primary.bytes;
  let compression: "none" | "gzip" = "none";
  if (isGzipMagic(rawBytes)) {
    rawBytes = await gunzipBytes(rawBytes);
    compression = "gzip";
  }
  const text = new TextDecoder("utf-8").decode(rawBytes);

  if (lower.endsWith(".json") || text.trimStart().startsWith("[")) {
    const res = parseYomitanTermBankJson(text, primary.name);
    return {
      format: "yomitan",
      subformat: "yomitan-json",
      title: res.title,
      description: res.description,
      sourceLang: res.sourceLang,
      targetLang: res.targetLang,
      entries: res.entries,
      skippedCount: res.skippedCount,
      rawByteSize: res.rawByteSize,
      meta: {
        format: "yomitan",
        subformat: "yomitan-json",
        revision: res.revision,
        compression,
        variantCount: res.variantCount,
        parseMs: res.parseMs,
      },
    };
  }

  if (isJmdictXmlContent(text) || /jmdict/i.test(lower)) {
    const res = parseJmdictXml(text, primary.name, compression);
    return {
      format: "yomitan",
      subformat: "jmdict-xml",
      title: res.title,
      description: res.description,
      sourceLang: res.sourceLang,
      targetLang: res.targetLang,
      entries: res.entries,
      skippedCount: res.skippedCount,
      rawByteSize: res.rawByteSize,
      meta: {
        format: "yomitan",
        subformat: "jmdict-xml",
        revision: res.revision,
        author: res.author,
        compression,
        variantCount: res.variantCount,
        parseMs: res.parseMs,
      },
    };
  }

  if (isDslTextContent(text)) {
    const res = parseDslContent(text, { fileName: primary.name, compression });
    return {
      format: "dsl",
      subformat: "dsl-text",
      title: res.title,
      description: "",
      sourceLang: res.sourceLang,
      targetLang: res.targetLang,
      entries: res.entries,
      skippedCount: res.skippedCount,
      rawByteSize: res.rawByteSize,
      meta: {
        format: "dsl",
        subformat: "dsl-text",
        compression,
        encoding: res.encoding,
        variantCount: res.variantCount,
        parseMs: res.parseMs,
      },
    };
  }

  throw new Error("Could not recognize Yomitan/JMdict, StarDict, or DSL structure in the selected file.");
}

/**
 * Parses pasted raw text for DSL, JMdict XML, or Yomitan term_bank JSON directly in the wizard.
 */
export function parseCommunityDictionaryText(
  rawText: string,
  format: "yomitan" | "dsl",
  fileName?: string
): CommunityDictParseResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("Input text is empty.");
  }
  if (format === "dsl") {
    const res = parseDslContent(rawText, { fileName: fileName ?? "pasted.dsl" });
    return {
      format: "dsl",
      subformat: "dsl-text",
      title: res.title,
      description: "",
      sourceLang: res.sourceLang,
      targetLang: res.targetLang,
      entries: res.entries,
      skippedCount: res.skippedCount,
      rawByteSize: res.rawByteSize,
      rawSourceText: rawText,
      meta: {
        format: "dsl",
        subformat: "dsl-text",
        compression: "none",
        encoding: "utf-8",
        variantCount: res.variantCount,
        parseMs: res.parseMs,
      },
    };
  }

  if (trimmed.startsWith("[")) {
    const res = parseYomitanTermBankJson(rawText, fileName ?? "term_bank_1.json");
    return {
      format: "yomitan",
      subformat: "yomitan-json",
      title: res.title,
      description: res.description,
      sourceLang: res.sourceLang,
      targetLang: res.targetLang,
      entries: res.entries,
      skippedCount: res.skippedCount,
      rawByteSize: res.rawByteSize,
      rawSourceText: rawText,
      meta: {
        format: "yomitan",
        subformat: "yomitan-json",
        revision: res.revision,
        compression: "none",
        variantCount: res.variantCount,
        parseMs: res.parseMs,
      },
    };
  }

  if (isJmdictXmlContent(rawText)) {
    const res = parseJmdictXml(rawText, fileName ?? "JMdict_e.xml", "none");
    return {
      format: "yomitan",
      subformat: "jmdict-xml",
      title: res.title,
      description: res.description,
      sourceLang: res.sourceLang,
      targetLang: res.targetLang,
      entries: res.entries,
      skippedCount: res.skippedCount,
      rawByteSize: res.rawByteSize,
      rawSourceText: rawText,
      meta: {
        format: "yomitan",
        subformat: "jmdict-xml",
        revision: res.revision,
        author: res.author,
        compression: "none",
        variantCount: res.variantCount,
        parseMs: res.parseMs,
      },
    };
  }

  throw new Error("Expected JMdict XML (<JMdict><entry>...) or Yomitan term_bank JSON array.");
}
