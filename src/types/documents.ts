export type DocumentFormat =
  | "docx"
  | "pdf"
  | "epub"
  | "ass"
  | "ssa"
  | "md"
  | "json"
  | "po"
  | "yaml"
  | "toml"
  | "xlsx"
  | "txt"
  | "srt"
  | "vtt";

export type ExportFormat = DocumentFormat;

export type SegmentStatus = "pending" | "translating" | "done" | "skipped" | "error";

export type SegmentKind =
  | "heading"
  | "paragraph"
  | "table_cell"
  | "header_footer"
  | "subtitle"
  | "list_item"
  | "note"
  | "key_value"
  | "cell";

export interface SubtitleCueMeta {
  cueId: string;
  startMs: number;
  endMs: number;
  rawTiming: string;
  settings: string;
  cpsSource: number;
}

export interface TranslationMemoryMatch {
  entryId: string;
  score: number; // 80..100
  matchedSource: string;
  matchedTarget: string;
  exact: boolean;
  applied: boolean;
}

export interface ContextWindowPair {
  source: string;
  target: string;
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
  tmMatch?: TranslationMemoryMatch;
}

export interface GlossaryTerm {
  id: string;
  source: string;
  target: string;
  caseSensitive: boolean;
}

export type ConcurrencyLevel = 1 | 2 | 3 | 4;

export type PdfExportLayoutMode = "preserve-layout" | "reflow";

export type ContextWindowSize = 0 | 2 | 3;

export interface DocumentTranslationOptions {
  bilingual: boolean;
  preserveInlineTags: boolean;
  skipCodeAndUrls: boolean;
  concurrency: ConcurrencyLevel;
  glossary: GlossaryTerm[];
  pdfLayoutMode?: PdfExportLayoutMode;
  useTranslationMemory?: boolean;
  /** Minimum TM similarity percentage (80–100) to auto-apply without calling the translator. Default 100 (exact only; 80–99 surfaced as suggestions). */
  tmAutoApplyThreshold?: number;
  /** Number of previous translated sentences sent as read-only context to LLMs (0, 2, or 3). */
  contextWindowSize?: ContextWindowSize;
}

export const DEFAULT_DOCUMENT_OPTIONS: DocumentTranslationOptions = {
  bilingual: false,
  preserveInlineTags: true,
  skipCodeAndUrls: true,
  concurrency: 2,
  glossary: [],
  pdfLayoutMode: "preserve-layout",
  useTranslationMemory: true,
  tmAutoApplyThreshold: 100,
  contextWindowSize: 3,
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
  tmHits?: number;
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

export interface AssDialogueLocator {
  segmentId: string;
  lineIndex: number;
  prefixColumns: string[];
  startFieldIndex: number;
  endFieldIndex: number;
  styleName: string;
  speakerName: string;
}

export interface AssDocumentMeta {
  format: "ass" | "ssa";
  lineEnding: "\r\n" | "\n";
  lines: string[];
  formatFields: string[];
  startFieldIndex: number;
  endFieldIndex: number;
  styleFieldIndex: number;
  nameFieldIndex: number;
  textFieldIndex: number;
  locators: AssDialogueLocator[];
}

export interface EpubBlockLocator {
  segmentId: string;
  chapterPath: string;
  tagName: string;
  innerStart: number;
  innerEnd: number;
  blockEnd: number;
}

export interface EpubDocumentMeta {
  rawBytes: Uint8Array;
  opfPath: string;
  bookTitle: string;
  chapterPaths: string[];
  chapterContents: Record<string, string>;
  locators: EpubBlockLocator[];
}

export interface MarkdownAstNodeMeta {
  kind:
    | "passthrough"
    | "heading"
    | "paragraph"
    | "list_item"
    | "blockquote"
    | "table_row";
  raw: string;
  prefix?: string;
  suffix?: string;
  segmentId?: string;
  tableCells?: {
    segmentId: string | null;
    rawCell: string;
  }[];
  tableHasLeadingPipe?: boolean;
  tableHasTrailingPipe?: boolean;
}

export interface MarkdownDocumentMeta {
  lineEnding: "\r\n" | "\n";
  nodes: MarkdownAstNodeMeta[];
}

export interface JsonLeafLocator {
  segmentId: string;
  path: (string | number)[];
}

export interface PoEntryBlock {
  kind: "raw" | "entry";
  rawLines: string[];
  segmentId?: string;
  msgctxt?: string;
  msgid?: string;
  msgidPlural?: string;
  msgstrIndex?: number;
  isPlural?: boolean;
  prefixLines?: string[];
  /** Line index range inside entry for msgstr rewriting */
  msgstrKeyword?: string;
  trailingLines?: string[];
}

export interface LineValueLocator {
  segmentId: string;
  lineIndex: number;
  endLineIndex: number;
  prefix: string;
  quoteStyle: "double" | "single" | "bare" | "block-literal" | "block-folded" | "triple-double" | "triple-single";
  trailingComment: string;
  blockIndent?: string;
}

export interface StructuredI18nMeta {
  format: "json" | "po" | "yaml" | "toml";
  lineEnding: "\r\n" | "\n";
  /** JSON-specific */
  jsonRoot?: unknown;
  jsonIndent?: string;
  jsonLocators?: JsonLeafLocator[];
  /** PO-specific */
  poBlocks?: PoEntryBlock[];
  /** YAML / TOML-specific */
  rawLines?: string[];
  lineLocators?: LineValueLocator[];
}

export interface XlsxCellLocator {
  segmentId: string;
  sheetName: string;
  sheetPath: string;
  cellRef: string;
  cellType: "s" | "inlineStr";
  sharedStringIndex?: number;
}

export interface XlsxDocumentMeta {
  rawBytes: Uint8Array;
  sheetPaths: { name: string; path: string }[];
  sharedStrings: string[];
  hasSharedStringsPart: boolean;
  locators: XlsxCellLocator[];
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
  assMeta?: AssDocumentMeta;
  epubMeta?: EpubDocumentMeta;
  markdownMeta?: MarkdownDocumentMeta;
  structuredMeta?: StructuredI18nMeta;
  xlsxMeta?: XlsxDocumentMeta;
  docxMeta?: DocxDocumentMeta;
  pdfMeta?: PdfDocumentMeta;
}

export interface ExportResult {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  warnings: string[];
}
