import type { GlossaryTerm } from "@/types/documents";

export type BatchInputFormat =
  | "auto"
  | "lines"
  | "paragraphs"
  | "json"
  | "csv"
  | "tsv"
  | "keyvalue";

export type ResolvedBatchFormat = Exclude<BatchInputFormat, "auto">;

export type BatchCellStatus = "pending" | "translating" | "done" | "skipped" | "error";

export interface BatchTargetLanguage {
  id: number;
  name: string;
  code: string;
}

export interface BatchCellState {
  status: BatchCellStatus;
  translatedText: string;
  edited: boolean;
  error?: string;
  skipReason?: string;
  warnings: string[];
  latencyMs?: number;
  fromCache?: boolean;
}

export interface BatchItem {
  id: string;
  index: number;
  /** Optional structural key (e.g. JSON dot-path "auth.login.title", CSV key column, or .properties key). */
  key?: string;
  /** Optional context/notes column from CSV or comment. */
  context?: string;
  sourceText: string;
  /** Per target-language ID translation states. */
  cells: Record<number, BatchCellState>;
}

export interface BatchImportMetadata {
  format: ResolvedBatchFormat;
  fileName?: string;
  /** Original parsed JSON root for lossless nested i18n re-export. */
  jsonTemplate?: unknown;
  /** Original CSV header names if imported from CSV/TSV. */
  csvHeaders?: string[];
  /** Original lines with comments for lossless key=value export. */
  keyValueLines?: Array<
    | { kind: "raw"; text: string }
    | { kind: "entry"; key: string; separator: string; itemId: string }
  >;
}

export interface BatchImportResult {
  items: BatchItem[];
  detectedFormat: ResolvedBatchFormat;
  metadata: BatchImportMetadata;
  skippedEmptyCount: number;
}

export type BatchConcurrency = 1 | 2 | 3 | 4 | 6;

export interface BatchTranslationOptions {
  concurrency: BatchConcurrency;
  enableBatchPacking: boolean;
  maxItemsPerPack: number;
  maxCharsPerPack: number;
  preservePlaceholders: boolean;
  skipNonTranslatable: boolean;
  glossary: GlossaryTerm[];
}

export const DEFAULT_BATCH_OPTIONS: BatchTranslationOptions = {
  concurrency: 3,
  enableBatchPacking: true,
  maxItemsPerPack: 8,
  maxCharsPerPack: 1800,
  preservePlaceholders: true,
  skipNonTranslatable: true,
  glossary: [],
};

export interface BatchRunProgress {
  totalCells: number;
  completedCells: number;
  translatedCells: number;
  skippedCells: number;
  errorCells: number;
  warningCells: number;
  cacheHits: number;
  apiCalls: number;
  elapsedMs: number;
  itemsPerSec: number;
  etaMs: number | null;
}

export type BatchExportFormat = "csv" | "tsv" | "json" | "txt" | "markdown";

export interface BatchSamplePreset {
  id: string;
  label: string;
  hint: string;
  format: ResolvedBatchFormat;
  fileName: string;
  content: string;
}

