export type DocumentFormat = "docx" | "pdf" | "txt" | "srt" | "vtt";

export type ExportFormat = DocumentFormat;

export type SegmentStatus = "pending" | "translating" | "done" | "skipped" | "error";

export type SegmentKind =
  | "heading"
  | "paragraph"
  | "table_cell"
  | "header_footer"
  | "subtitle"
  | "list_item"
  | "note";

export interface SubtitleCueMeta {
  cueId: string;
  startMs: number;
  endMs: number;
  rawTiming: string;
  settings: string;
  cpsSource: number;
}

export interface DocumentSegment {
  id: string;
  index: number;
  sourceText: string;
  translatedText: string;
  status: SegmentStatus;
  edited: boolean;
  error: string | null;
  contextLabel: string;
  kind: SegmentKind;
  pageNumber?: number;
  subtitleMeta?: SubtitleCueMeta;
  skipReason?: string;
}

export interface GlossaryTerm {
  id: string;
  source: string;
  target: string;
  caseSensitive: boolean;
}

export type ConcurrencyLevel = 1 | 2 | 3 | 4;

export type PdfExportLayoutMode = "preserve-layout" | "reflow";

export interface DocumentTranslationOptions {
  bilingual: boolean;
  preserveInlineTags: boolean;
  skipCodeAndUrls: boolean;
  concurrency: ConcurrencyLevel;
  glossary: GlossaryTerm[];
  pdfLayoutMode?: PdfExportLayoutMode;
}

export const DEFAULT_DOCUMENT_OPTIONS: DocumentTranslationOptions = {
  bilingual: false,
  preserveInlineTags: true,
  skipCodeAndUrls: true,
  concurrency: 2,
  glossary: [],
  pdfLayoutMode: "preserve-layout",
};

export interface DocumentMetrics {
  totalSegments: number;
  translatableSegments: number;
  skippedSegments: number;
  translatedSegments: number;
  editedSegments: number;
  errorSegments: number;
  totalWords: number;
  totalChars: number;
  cacheHits: number;
  apiCalls: number;
  elapsedMs: number;
}

/* ------------------------------------------- Format-Specific Lossless Meta */

export interface TxtBlockMeta {
  segmentId: string | null;
  leadingPrefix: string;
  rawText: string;
  separatorAfter: string;
  isCodeFence: boolean;
}

export interface TxtDocumentMeta {
  lineEnding: "\r\n" | "\n";
  blocks: TxtBlockMeta[];
}

export interface SubtitleBlockMeta {
  kind: "header" | "cue" | "passthrough";
  rawBlock: string;
  segmentId?: string;
  cueIdentifier?: string;
  timingLine?: string;
}

export interface SubtitleDocumentMeta {
  format: "srt" | "vtt";
  lineEnding: "\r\n" | "\n";
  headerText: string;
  blocks: SubtitleBlockMeta[];
}

export interface DocxParagraphLocator {
  segmentId: string;
  partPath: string;
  paragraphIndex: number;
  runTextsCount: number;
}

export interface DocxDocumentMeta {
  rawBytes: Uint8Array;
  partPaths: string[];
  locators: DocxParagraphLocator[];
}

export interface PdfBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfPageGeometry {
  pageNumber: number;
  width: number;
  height: number;
  rotation: number;
}

export interface PdfBlockMeta {
  segmentId: string;
  pageNumber: number;
  isHeading: boolean;
  isBold?: boolean;
  isItalic?: boolean;
  fontSize: number;
  lineHeight?: number;
  lineCount?: number;
  align?: "left" | "center" | "right";
  columnIndex?: number;
  bbox?: PdfBBox;
  bgRgb?: [number, number, number];
  textRgb?: [number, number, number];
}

export interface PdfDocumentMeta {
  pageCount: number;
  rawBytes?: Uint8Array;
  pages?: PdfPageGeometry[];
  blocks: PdfBlockMeta[];
  emptyPageNumbers?: number[];
}

export interface PdfPageSummary {
  pageNumber: number;
  width: number;
  height: number;
  rotation: number;
  totalSegments: number;
  translatableSegments: number;
  translatedSegments: number;
  errorSegments: number;
  isEmpty: boolean;
}

export interface PdfParseOptions {
  onPageProgress?: (currentPage: number, totalPages: number) => void;
  signal?: AbortSignal;
}

export interface ParsedDocument {
  id: string;
  fileName: string;
  fileSize: number;
  format: DocumentFormat;
  segments: DocumentSegment[];
  warnings: string[];
  pageCount?: number;
  txtMeta?: TxtDocumentMeta;
  subtitleMeta?: SubtitleDocumentMeta;
  docxMeta?: DocxDocumentMeta;
  pdfMeta?: PdfDocumentMeta;
}

export interface ExportResult {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  warnings: string[];
}
