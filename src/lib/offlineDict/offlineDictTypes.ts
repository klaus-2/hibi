/**
 * Hibi Local Offline CSV Dictionary Engine — Core Types & Constants
 * 100% offline, configurable delimiter & column mapping, in-memory multi-tier index.
 */

import type { DeinflectionCandidate, DeinflectionLanguage } from "./deinflector";

export const OFFLINE_DICT_MAX_CSV_BYTES = 25 * 1024 * 1024; // 25 MB safety cap
export const OFFLINE_DICT_MAX_XDXF_BYTES = 50 * 1024 * 1024; // 50 MB decompressed XDXF safety cap
export const OFFLINE_DICT_MAX_ROWS = 250_000; // 250k entries safety cap

export type OfflineDictSourceFormat = "csv" | "xdxf" | "yomitan" | "stardict" | "dsl";

export type CommunityDictFormat = "yomitan" | "stardict" | "dsl";

export type CommunityDictSubformat =
  | "yomitan-zip"
  | "yomitan-json"
  | "jmdict-xml"
  | "stardict-bundle"
  | "stardict-zip"
  | "dsl-text";

export interface CommunityDictMetaInfo {
  format: CommunityDictFormat;
  subformat: CommunityDictSubformat;
  revision?: string;
  author?: string;
  compression: XdxfCompressionFormat;
  encoding?: "utf-8" | "utf-16le" | "utf-16be";
  sametypesequence?: string;
  idxOffsetBits?: 32 | 64;
  variantCount: number;
  parseMs: number;
}

export interface CommunityDictParseResult {
  format: CommunityDictFormat;
  subformat: CommunityDictSubformat;
  title: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  entries: OfflineDictEntry[];
  skippedCount: number;
  rawByteSize: number;
  meta: CommunityDictMetaInfo;
  /** Optional raw UTF-8 text preserved for text-based formats (DSL / JMdict / small JSON) */
  rawSourceText?: string;
}

export type XdxfFormatVariant = "logical" | "visual";

export type XdxfCompressionFormat = "none" | "gzip" | "dictzip" | "zip";

export interface XdxfMetaInfo {
  /** Logical (0.32-0.34+) vs Visual (0.29-0.31 legacy) XDXF layout */
  formatVariant: XdxfFormatVariant;
  /** XDXF revision string if declared (e.g. "034", "033", "031") */
  revision?: string;
  /** Full title from <full_title> or <full_name> */
  fullTitle?: string;
  /** Abbreviation lookup map parsed from <abbreviations> */
  abbreviations: Record<string, string>;
  /** Total indexed headword forms including multiple <k> and <opt> expansions */
  headwordVariantCount: number;
  /** Source transport compression detected on import */
  compression: XdxfCompressionFormat;
  /** Time spent parsing the XML payload in milliseconds */
  parseMs: number;
}

export interface XdxfParseResult {
  title: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  meta: XdxfMetaInfo;
  entries: OfflineDictEntry[];
  skippedArticles: number;
  rawXmlBytes: number;
}

export type XdxfProgressPhase = "decompressing" | "parsing" | "indexing";

export interface XdxfProgressEvent {
  phase: XdxfProgressPhase;
  /** Normalized progress percentage (0..100), or null when total size is indeterminate (e.g. raw gzip stream). */
  percent: number | null;
  bytesProcessed: number;
  totalBytes?: number;
  entriesParsed: number;
  skippedArticles: number;
  elapsedMs: number;
}

export interface XdxfProgressOptions {
  onProgress?: (event: XdxfProgressEvent) => void;
  signal?: AbortSignal;
}

export interface XdxfDetectionResult {
  valid: boolean;
  title: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  formatVariant: XdxfFormatVariant;
  revision?: string;
  abbreviationCount: number;
  entryCount: number;
  headwordVariantCount: number;
  skippedArticles: number;
  compression: XdxfCompressionFormat;
  parseMs: number;
  previewEntries: OfflineDictEntry[];
  error?: string;
}

export type CsvDelimiterOption = "auto" | "," | ";" | "\t" | "|" | "custom";

export interface CsvColumnMapping {
  /** Zero-based column index for headword / term (required) */
  termCol: number;
  /** Zero-based column index for primary definition / translation (required) */
  definitionCol: number;
  /** Optional pronunciation / IPA / furigana / reading column */
  readingCol: number | null;
  /** Optional grammatical class / part of speech column */
  partOfSpeechCol: number | null;
  /** Optional usage example column */
  exampleCol: number | null;
  /** Optional synonyms / aliases column (split by ; , / or |) */
  synonymsCol: number | null;
  /** Optional tags / domain labels column */
  tagsCol: number | null;
}

export interface CsvFormatConfig {
  /** Selected delimiter mode; when `custom`, `customDelimiter` is used */
  delimiterMode: CsvDelimiterOption;
  /** Resolved concrete 1-character delimiter used for parsing */
  delimiter: string;
  /** Custom delimiter string (used when delimiterMode === 'custom') */
  customDelimiter?: string;
  /** Whether the first non-empty row contains column headers */
  hasHeader: boolean;
  /** Column mapping onto canonical dictionary entry fields */
  columns: CsvColumnMapping;
}

export interface OfflineDictEntry {
  /** Stable zero-based row index inside the dictionary's data rows */
  rowIndex: number;
  term: string;
  definition: string;
  reading?: string;
  partOfSpeech?: string;
  example?: string;
  synonyms: string[];
  tags: string[];
  /** Any additional unmapped CSV columns or XDXF linguistic notes preserved faithfully */
  extras: Array<{ label: string; value: string }>;
}

export interface OfflineCsvDictionaryRecord {
  id: string;
  name: string;
  fileName: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  enabled: boolean;
  builtIn?: boolean;
  /** Storage source format; omitted in legacy v1 records (defaults to "csv") */
  sourceFormat?: OfflineDictSourceFormat;
  format: CsvFormatConfig;
  /** Raw UTF-8 CSV source stored persistently offline (IndexedDB) */
  rawCsv: string;
  /** Raw UTF-8 XDXF XML source stored persistently offline when sourceFormat === "xdxf" */
  rawXdxf?: string;
  /** Parsed XDXF metadata when sourceFormat === "xdxf" */
  xdxfMeta?: XdxfMetaInfo;
  /** Parsed community format metadata when sourceFormat is yomitan | stardict | dsl */
  communityMeta?: CommunityDictMetaInfo;
  /** Pre-parsed entries cached in IndexedDB for near-instant cold-boot index hydration */
  parsedEntries?: OfflineDictEntry[];
  /** Column headers detected or generated (`Coluna 1`, `Coluna 2`, ...) */
  headers: string[];
  entryCount: number;
  byteSize: number;
  createdAt: string;
  updatedAt: string;
}

export type OfflineDictionaryRecord = OfflineCsvDictionaryRecord;

export interface OfflineDictSummary {
  id: string;
  name: string;
  fileName: string;
  description: string;
  sourceLang: string;
  targetLang: string;
  enabled: boolean;
  builtIn?: boolean;
  sourceFormat?: OfflineDictSourceFormat;
  format: CsvFormatConfig;
  xdxfMeta?: XdxfMetaInfo;
  communityMeta?: CommunityDictMetaInfo;
  headers: string[];
  entryCount: number;
  byteSize: number;
  createdAt: string;
  updatedAt: string;
}

export type OfflineMatchType = "exact" | "lemma" | "synonym" | "prefix" | "fuzzy" | "definition";

export type OfflineSearchMode = "smart" | "exact" | "prefix" | "fulltext";

export interface OfflineDictSearchMatch {
  dictionaryId: string;
  dictionaryName: string;
  sourceLang: string;
  targetLang: string;
  sourceFormat?: OfflineDictSourceFormat;
  matchType: OfflineMatchType;
  score: number;
  entry: OfflineDictEntry;
  /** Canonical lemma resolved via morphological deinflection when matchType === "lemma" */
  matchedLemma?: string;
  /** Inflection steps connecting surface query to matchedLemma (e.g. ["potential_passive", "negative", "past"]) */
  deinflectionChain?: string[];
  /** Language detected by the deinflector */
  deinflectionLang?: DeinflectionLanguage;
}

export interface OfflineDictSearchResult {
  query: string;
  normalizedQuery: string;
  mode: OfflineSearchMode;
  totalMatches: number;
  elapsedMs: number;
  matches: OfflineDictSearchMatch[];
  /** Top deinflection candidates that successfully matched entries in the offline index */
  deinflectionCandidates?: DeinflectionCandidate[];
}

export interface CsvDetectionResult {
  delimiter: string;
  delimiterMode: CsvDelimiterOption;
  hasHeader: boolean;
  headers: string[];
  columnCount: number;
  suggestedMapping: CsvColumnMapping;
  previewRows: string[][];
  totalSampleRows: number;
}
