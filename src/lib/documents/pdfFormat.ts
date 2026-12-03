import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  StandardFonts,
  decodePDFRawStream,
  rgb,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import type {
  DocumentSegment,
  ParsedDocument,
  PdfBBox,
  PdfBlockMeta,
  PdfDocumentMeta,
  PdfExportLayoutMode,
  PdfPageGeometry,
  PdfPageSummary,
  PdfParseOptions,
} from "@/types/documents";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  detectLineBaseDirection,
  detectRequiredFontIds,
  drawUnicodeLine,
  embedUnicodeFontBundle,
  fitTextToBox,
  measureUnicodeTextWidth,
  normalizeUnicodePdfText,
  wrapUnicodeTextLines,
  type PdfFontLoader,
  type UnicodeFontBundle,
} from "@/lib/documents/pdfUnicodeFonts";

export interface RawPdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hasEOL?: boolean;
  fontName?: string;
}

export interface ReconstructedPdfBlock {
  text: string;
  isHeading: boolean;
  isBold: boolean;
  isItalic: boolean;
  fontSize: number;
  lineHeight: number;
  lineCount: number;
  align: "left" | "center" | "right";
  columnIndex: number;
  pageNumber: number;
  bbox: PdfBBox;
}

export interface PdfExportOptions {
  layoutMode?: PdfExportLayoutMode;
  targetLangCode?: string;
  fontLoader?: PdfFontLoader;
  /** Optional 1-indexed sorted subset of pages to include in the exported PDF. */
  pageNumbers?: readonly number[];
}

export interface PdfExportOutcome {
  bytes: Uint8Array;
  warnings: string[];
  modeUsed: PdfExportLayoutMode;
  unicodeFontsEmbedded: string[];
}

export interface PageRangeParseResult {
  pages: number[];
  error: string | null;
}

/**
 * Parses a human page-range expression such as `"1-3, 5, 8-10"` against `pageCount`.
 * Returns sorted, deduplicated 1-indexed page numbers or a validation error.
 * An empty/whitespace input selects all pages (`1..pageCount`).
 */
export function parsePageRangeSpec(spec: string, pageCount: number): PageRangeParseResult {
  const safeTotal = Math.max(0, Math.floor(pageCount));
  if (safeTotal === 0) {
    return { pages: [], error: null };
  }

  const trimmed = spec.trim();
  if (!trimmed) {
    return {
      pages: Array.from({ length: safeTotal }, (_, i) => i + 1),
      error: null,
    };
  }

  const selected = new Set<number>();
  const tokens = trimmed
    .split(/[;,\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    return {
      pages: Array.from({ length: safeTotal }, (_, i) => i + 1),
      error: null,
    };
  }

  for (const token of tokens) {
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(token);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start < 1 || end < 1 || start > safeTotal || end > safeTotal) {
        return {
          pages: [],
          error: translateNow(
            "ui_documents.pdf_range_out_of_bounds",
            { max: safeTotal },
            `Use page numbers between 1 and ${safeTotal}.`
          ),
        };
      }
      const lo = Math.min(start, end);
      const hi = Math.max(start, end);
      for (let p = lo; p <= hi; p++) {
        selected.add(p);
      }
      continue;
    }

    if (/^\d+$/.test(token)) {
      const page = Number(token);
      if (page < 1 || page > safeTotal) {
        return {
          pages: [],
          error: translateNow(
            "ui_documents.pdf_range_out_of_bounds",
            { max: safeTotal },
            `Use page numbers between 1 and ${safeTotal}.`
          ),
        };
      }
      selected.add(page);
      continue;
    }

    return {
      pages: [],
      error: translateNow(
        "ui_documents.pdf_range_invalid",
        { token },
        `Invalid page token "${token}". Use formats like 1-3, 5.`
      ),
    };
  }

  return {
    pages: Array.from(selected).sort((a, b) => a - b),
    error: null,
  };
}

/**
 * Formats a list of 1-indexed page numbers into a compact range string (e.g. `[1,2,3,5]` -> `"1-3, 5"`).
 */
export function formatPageRangeSpec(pages: readonly number[]): string {
  const unique = Array.from(new Set(pages.filter((n) => Number.isInteger(n) && n >= 1))).sort(
    (a, b) => a - b
  );
  if (unique.length === 0) return "";
  const parts: string[] = [];
  let start = unique[0];
  let prev = unique[0];

  for (let i = 1; i < unique.length; i++) {
    const cur = unique[i];
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = cur;
    prev = cur;
  }
  parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(", ");
}

/**
 * Computes per-page geometry & translation progress metrics for multi-page PDF navigation.
 */
export function summarizePdfPages(
  doc: Pick<ParsedDocument, "segments" | "pageCount" | "pdfMeta">
): PdfPageSummary[] {
  const totalPages = doc.pdfMeta?.pageCount ?? doc.pageCount ?? 0;
  if (totalPages <= 0) return [];

  const geoByPage = new Map<number, PdfPageGeometry>();
  for (const g of doc.pdfMeta?.pages ?? []) {
    geoByPage.set(g.pageNumber, g);
  }

  const summaries: PdfPageSummary[] = [];
  const byPage = new Map<number, PdfPageSummary>();
  for (let p = 1; p <= totalPages; p++) {
    const geo = geoByPage.get(p);
    const entry: PdfPageSummary = {
      pageNumber: p,
      width: geo?.width ?? 595.28,
      height: geo?.height ?? 841.89,
      rotation: geo?.rotation ?? 0,
      totalSegments: 0,
      translatableSegments: 0,
      translatedSegments: 0,
      errorSegments: 0,
      isEmpty: true,
    };
    summaries.push(entry);
    byPage.set(p, entry);
  }

  for (const seg of doc.segments) {
    const pageNum = seg.pageNumber ?? 1;
    const entry = byPage.get(pageNum);
    if (!entry) continue;
    entry.totalSegments += 1;
    entry.isEmpty = false;
    if (seg.status !== "skipped") {
      entry.translatableSegments += 1;
    }
    if (seg.status === "done") {
      entry.translatedSegments += 1;
    } else if (seg.status === "error") {
      entry.errorSegments += 1;
    }
  }

  return summaries;
}

function normalizeSelectedPageNumbers(
  pageNumbers: readonly number[] | undefined,
  totalPages: number
): number[] | null {
  if (!pageNumbers || pageNumbers.length === 0) return null;
  const clean = Array.from(
    new Set(
      pageNumbers.filter((p) => Number.isInteger(p) && p >= 1 && p <= totalPages)
    )
  ).sort((a, b) => a - b);
  if (clean.length === 0 || clean.length === totalPages) return null;
  return clean;
}

export function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  const maxOffset = Math.min(bytes.length - 5, 1024);
  for (let i = 0; i <= maxOffset; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

function isCjkChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af)
  );
}

/**
 * Joins wrapped PDF lines cleanly, undoing end-of-line hyphenation (e.g. "transla-\ntion" -> "translation")
 * while keeping CJK joins space-free and preserving explicit compound hyphens.
 */
export function joinWrappedPdfLines(lines: string[]): string {
  let result = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!result) {
      result = line;
      continue;
    }
    if (/[A-Za-zÀ-ÖØ-öø-ÿ]-$/.test(result) && /^[a-zà-öø-ÿ]/.test(line)) {
      result = result.slice(0, -1) + line;
    } else {
      const lastChar = Array.from(result).pop() ?? "";
      const firstChar = Array.from(line)[0] ?? "";
      if (isCjkChar(lastChar) && isCjkChar(firstChar)) {
        result += line;
      } else {
        result = `${result} ${line}`;
      }
    }
  }
  return result.replace(/\s+/g, " ").trim();
}

interface TextLineGroup {
  y: number;
  height: number;
  xStart: number;
  xEnd: number;
  text: string;
  isBold: boolean;
  isItalic: boolean;
  columnIndex: number;
}

function inferStyleFromFontName(fontName?: string): { isBold: boolean; isItalic: boolean } {
  const lower = (fontName ?? "").toLowerCase();
  const isBold = /(?:bold|black|heavy|semibold|demi|medi|\b700\b|\b800\b)/.test(lower);
  const isItalic = /(?:italic|oblique|\bslant\b)/.test(lower);
  return { isBold, isItalic };
}

/**
 * Detects whether a page has a clear 2-column vertical gutter and partitions items into
 * top spanning, left column, right column, and bottom spanning buckets so columns never merge horizontally.
 */
function partitionColumnItems(
  items: RawPdfTextItem[],
  pageWidth: number
): Array<{ columnIndex: number; items: RawPdfTextItem[]; columnLeft: number; columnRight: number }> {
  if (items.length < 6 || pageWidth < 260) {
    return [{ columnIndex: 0, items, columnLeft: 0, columnRight: pageWidth }];
  }

  const gutterCandidates = [0.46, 0.48, 0.5, 0.52, 0.54].map((r) => pageWidth * r);
  const gutterHalfWidth = Math.max(8, pageWidth * 0.015);

  let bestSplitX: number | null = null;
  let bestScore = 0;

  for (const splitX of gutterCandidates) {
    let leftCount = 0;
    let rightCount = 0;
    let crossingCount = 0;

    for (const it of items) {
      const x0 = it.x;
      const x1 = it.x + Math.max(it.width, it.str.length * Math.max(it.height, 8) * 0.42);
      if (x1 <= splitX - gutterHalfWidth) {
        leftCount++;
      } else if (x0 >= splitX + gutterHalfWidth) {
        rightCount++;
      } else {
        crossingCount++;
      }
    }

    const total = items.length;
    const minSide = Math.min(leftCount, rightCount);
    // Require genuine balanced two-column density with minimal crossing headers
    if (minSide >= 3 && minSide / total >= 0.25 && crossingCount / total <= 0.22) {
      const score = minSide - crossingCount * 2;
      if (score > bestScore) {
        bestScore = score;
        bestSplitX = splitX;
      }
    }
  }

  if (bestSplitX === null) {
    return [{ columnIndex: 0, items, columnLeft: 0, columnRight: pageWidth }];
  }

  const leftItems: RawPdfTextItem[] = [];
  const rightItems: RawPdfTextItem[] = [];
  const crossingItems: RawPdfTextItem[] = [];

  for (const it of items) {
    const x0 = it.x;
    const x1 = it.x + Math.max(it.width, it.str.length * Math.max(it.height, 8) * 0.42);
    if (x1 <= bestSplitX - gutterHalfWidth) {
      leftItems.push(it);
    } else if (x0 >= bestSplitX + gutterHalfWidth) {
      rightItems.push(it);
    } else {
      crossingItems.push(it);
    }
  }

  const colMaxY = Math.max(
    ...leftItems.map((i) => i.y),
    ...rightItems.map((i) => i.y)
  );
  const colMinY = Math.min(
    ...leftItems.map((i) => i.y),
    ...rightItems.map((i) => i.y)
  );

  const topSpan = crossingItems.filter((it) => it.y >= colMaxY - 4);
  const bottomSpan = crossingItems.filter((it) => it.y <= colMinY + 4);
  const midCrossing = crossingItems.filter((it) => it.y < colMaxY - 4 && it.y > colMinY + 4);

  // Assign any mid-page crossing fragment to whichever column holds its start X
  for (const it of midCrossing) {
    if (it.x < bestSplitX) leftItems.push(it);
    else rightItems.push(it);
  }

  const groups: Array<{
    columnIndex: number;
    items: RawPdfTextItem[];
    columnLeft: number;
    columnRight: number;
  }> = [];

  if (topSpan.length > 0) {
    groups.push({ columnIndex: 0, items: topSpan, columnLeft: 0, columnRight: pageWidth });
  }
  if (leftItems.length > 0) {
    groups.push({
      columnIndex: 1,
      items: leftItems,
      columnLeft: 0,
      columnRight: bestSplitX - gutterHalfWidth,
    });
  }
  if (rightItems.length > 0) {
    groups.push({
      columnIndex: 2,
      items: rightItems,
      columnLeft: bestSplitX + gutterHalfWidth,
      columnRight: pageWidth,
    });
  }
  if (bottomSpan.length > 0) {
    groups.push({ columnIndex: 0, items: bottomSpan, columnLeft: 0, columnRight: pageWidth });
  }

  return groups;
}

function inferLineAlignment(
  xStart: number,
  xEnd: number,
  regionLeft: number,
  regionRight: number
): "left" | "center" | "right" {
  const regionWidth = Math.max(60, regionRight - regionLeft);
  const boxWidth = Math.max(1, xEnd - xStart);
  if (boxWidth >= regionWidth * 0.72) return "left";
  const leftMargin = xStart - regionLeft;
  const rightMargin = regionRight - xEnd;
  if (leftMargin >= 36 && rightMargin >= 36 && Math.abs(leftMargin - rightMargin) <= 16) {
    return "center";
  }
  if (leftMargin > regionWidth * 0.5 && rightMargin <= 68) {
    return "right";
  }
  return "left";
}

function buildBlocksForRegion(
  items: RawPdfTextItem[],
  pageNumber: number,
  medianHeight: number,
  columnIndex: number,
  regionLeft: number,
  regionRight: number
): ReconstructedPdfBlock[] {
  if (items.length === 0) return [];

  const sorted = [...items].sort((a, b) => {
    const yTol = Math.max(2, Math.min(a.height, b.height) * 0.45);
    if (Math.abs(a.y - b.y) > yTol) {
      return b.y - a.y;
    }
    return a.x - b.x;
  });

  const lines: TextLineGroup[] = [];
  for (const it of sorted) {
    const h = it.height > 0 ? it.height : 11;
    const estWidth =
      it.width > 0 ? it.width : Math.max(4, it.str.length * h * 0.52);
    const xEnd = it.x + estWidth;
    const style = inferStyleFromFontName(it.fontName);
    const last = lines[lines.length - 1];
    const lineTol = Math.max(2.5, Math.min(h, last?.height ?? h) * 0.48);

    if (last && Math.abs(last.y - it.y) <= lineTol) {
      const horizGap = it.x - last.xEnd;
      // Split wildly separated table cells on the same Y line into distinct lines/blocks
      if (horizGap > Math.max(36, h * 3.8)) {
        lines.push({
          y: it.y,
          height: h,
          xStart: it.x,
          xEnd,
          text: it.str,
          isBold: style.isBold,
          isItalic: style.isItalic,
          columnIndex,
        });
        continue;
      }

      const lastChar = Array.from(last.text).pop() ?? "";
      const firstChar = Array.from(it.str)[0] ?? "";
      const needsSpace =
        last.text.length > 0 &&
        !last.text.endsWith(" ") &&
        !it.str.startsWith(" ") &&
        !/^[,.;:!?)}\]]/.test(it.str) &&
        !(isCjkChar(lastChar) && isCjkChar(firstChar)) &&
        horizGap > Math.max(1.2, h * 0.12);

      last.text += (needsSpace ? " " : "") + it.str;
      last.height = Math.max(last.height, h);
      last.xStart = Math.min(last.xStart, it.x);
      last.xEnd = Math.max(last.xEnd, xEnd);
      last.isBold = last.isBold || style.isBold;
      last.isItalic = last.isItalic && style.isItalic;
    } else {
      lines.push({
        y: it.y,
        height: h,
        xStart: it.x,
        xEnd,
        text: it.str,
        isBold: style.isBold,
        isItalic: style.isItalic,
        columnIndex,
      });
    }
  }

  const blocks: ReconstructedPdfBlock[] = [];
  let accLines: TextLineGroup[] = [];
  let accHeight = lines[0].height;
  let accIsHeading = lines[0].height >= medianHeight * 1.2;
  let prevLine: TextLineGroup | null = null;

  const flush = () => {
    const text = joinWrappedPdfLines(accLines.map((l) => l.text));
    if (text && accLines.length > 0) {
      const minX = Math.min(...accLines.map((l) => l.xStart));
      const maxX = Math.max(...accLines.map((l) => l.xEnd));
      const topLine = accLines[0];
      const bottomLine = accLines[accLines.length - 1];
      const fontSize = Math.round(accHeight * 10) / 10;
      const descender = Math.max(2, bottomLine.height * 0.28);
      const ascender = Math.max(fontSize * 0.88, topLine.height * 0.92);
      const bboxY = Math.max(0, bottomLine.y - descender);
      const bboxTop = topLine.y + ascender;
      const bboxHeight = Math.max(fontSize * 1.25, bboxTop - bboxY);
      const bboxWidth = Math.max(24, maxX - minX);

      let avgStep = fontSize * 1.28;
      if (accLines.length > 1) {
        const steps: number[] = [];
        for (let i = 1; i < accLines.length; i++) {
          const d = accLines[i - 1].y - accLines[i].y;
          if (d > 2) steps.push(d);
        }
        if (steps.length > 0) {
          avgStep = steps.reduce((s, v) => s + v, 0) / steps.length;
        }
      }

      const boldCount = accLines.filter((l) => l.isBold).length;
      const italicCount = accLines.filter((l) => l.isItalic).length;
      const align = inferLineAlignment(minX, maxX, regionLeft, regionRight);

      blocks.push({
        text,
        isHeading: accIsHeading && text.length <= 180,
        isBold: (accIsHeading && text.length <= 180) || boldCount >= Math.ceil(accLines.length / 2),
        isItalic: italicCount === accLines.length,
        fontSize,
        lineHeight: Math.round(avgStep * 10) / 10,
        lineCount: accLines.length,
        align,
        columnIndex,
        pageNumber,
        bbox: {
          x: Math.round(minX * 100) / 100,
          y: Math.round(bboxY * 100) / 100,
          width: Math.round(bboxWidth * 100) / 100,
          height: Math.round(bboxHeight * 100) / 100,
        },
      });
    }
    accLines = [];
  };

  for (const line of lines) {
    const trimmed = line.text.trim();
    if (!trimmed) continue;
    const isLineHeading = line.height >= medianHeight * 1.2;
    const isBullet = /^(?:[•●▪‣◦\-*]|\d+[.)])\s+/.test(trimmed);

    if (prevLine) {
      const verticalGap = prevLine.y - line.y;
      const expectedLineStep = Math.max(prevLine.height, line.height) * 1.55;
      const fontJump = Math.abs(line.height - accHeight) > medianHeight * 0.22;
      const sameRowTableJump = Math.abs(verticalGap) <= Math.max(prevLine.height, line.height) * 0.5;
      const xIndentJump = Math.abs(line.xStart - prevLine.xStart) > Math.max(36, accHeight * 3.5);
      const prevEndedSentence = /[.!?:。！？]$/.test(prevLine.text.trim());
      const paragraphBreak =
        sameRowTableJump ||
        verticalGap < 0 ||
        verticalGap > expectedLineStep ||
        fontJump ||
        xIndentJump ||
        isLineHeading !== accIsHeading ||
        isBullet ||
        (prevEndedSentence && verticalGap > Math.max(prevLine.height, line.height) * 1.25);

      if (paragraphBreak) {
        flush();
        accHeight = line.height;
        accIsHeading = isLineHeading;
      }
    }

    accLines.push(line);
    prevLine = line;
  }
  flush();

  return blocks;
}

/**
 * Pure, layout-aware PDF page block reconstructor:
 * - Detects multi-column gutters so columns never merge horizontally
 * - Groups text fragments into visual lines by baseline Y proximity
 * - Detects body median font size to classify headings, bold/italic, alignment, and exact bounding boxes
 * - Merges wrapped lines into coherent paragraphs and de-hyphenates line breaks
 */
export function reconstructPdfPageBlocks(
  items: RawPdfTextItem[],
  pageNumber: number,
  pageWidth = 595.28
): ReconstructedPdfBlock[] {
  const nonEmpty = items.filter((it) => it.str.trim().length > 0);
  if (nonEmpty.length === 0) return [];

  const heights = nonEmpty
    .map((it) => (it.height > 0 ? it.height : 11))
    .sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)] || 11;

  const regions = partitionColumnItems(nonEmpty, pageWidth);
  const blocks: ReconstructedPdfBlock[] = [];

  for (const region of regions) {
    const regionBlocks = buildBlocksForRegion(
      region.items,
      pageNumber,
      medianHeight,
      region.columnIndex,
      region.columnLeft,
      region.columnRight
    );
    blocks.push(...regionBlocks);
  }

  return blocks;
}

let pdfWorkerConfigured = false;

async function loadPdfJs() {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!pdfWorkerConfigured && typeof window !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();
    pdfWorkerConfigured = true;
  }
  return pdfjs;
}

export async function parsePdfDocument(
  fileName: string,
  bytes: Uint8Array,
  options: PdfParseOptions = {}
): Promise<ParsedDocument> {
  if (!hasPdfMagicBytes(bytes)) {
    throw new Error(
      translateNow(
        "ui_documents.err_invalid_pdf",
        undefined,
        "Invalid PDF file (missing %PDF- header)."
      )
    );
  }

  // Keep an immutable copy of the original PDF bytes for lossless layout-aware reconstruction
  const originalBytes = new Uint8Array(bytes);

  const pdfjs = await loadPdfJs();
  const isNode = typeof window === "undefined";
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(originalBytes),
    useWorkerFetch: false,
    disableFontFace: isNode,
    verbosity: 0,
  });

  const pdfDoc = await loadingTask.promise;
  const pageCount = pdfDoc.numPages;

  const segments: DocumentSegment[] = [];
  const pdfBlocks: PdfBlockMeta[] = [];
  const pages: PdfPageGeometry[] = [];
  const emptyPageNumbers: number[] = [];
  const warnings: string[] = [];

  try {
    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      if (options.signal?.aborted) {
        throw new Error("PDF parsing aborted.");
      }

      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const pageWidth = viewport.width || 595.28;
      const pageHeight = viewport.height || 841.89;
      pages.push({
        pageNumber: pageNum,
        width: Math.round(pageWidth * 100) / 100,
        height: Math.round(pageHeight * 100) / 100,
        rotation: page.rotate || 0,
      });

      const textContent = await page.getTextContent();
      const styles = (textContent.styles ?? {}) as Record<string, { fontFamily?: string }>;

      const rawItems: RawPdfTextItem[] = [];
      for (const item of textContent.items) {
        if (!("str" in item) || typeof item.str !== "string") continue;
        const transform = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 11, 0, 0];
        const x = Number(transform[4] ?? 0);
        const y = Number(transform[5] ?? 0);
        const h =
          typeof item.height === "number" && item.height > 0
            ? item.height
            : Math.abs(Number(transform[3] ?? 11)) || 11;
        const rawFontKey = "fontName" in item && typeof item.fontName === "string" ? item.fontName : "";
        const styleFamily = rawFontKey && styles[rawFontKey]?.fontFamily ? styles[rawFontKey].fontFamily : "";
        const combinedFontHint = [rawFontKey, styleFamily].filter(Boolean).join(" ");

        rawItems.push({
          str: item.str,
          x,
          y,
          width: typeof item.width === "number" ? item.width : 0,
          height: h,
          hasEOL: "hasEOL" in item ? Boolean(item.hasEOL) : false,
          fontName: combinedFontHint,
        });
      }

      const blocks = reconstructPdfPageBlocks(rawItems, pageNum, pageWidth);
      if (blocks.length === 0) {
        emptyPageNumbers.push(pageNum);
      } else {
        for (const block of blocks) {
          const segIdx = segments.length;
          const segId = `pdf-p${pageNum}-${segIdx + 1}`;
          segments.push({
            id: segId,
            index: segIdx,
            sourceText: block.text,
            translatedText: "",
            status: "pending",
            edited: false,
            error: null,
            contextLabel: block.isHeading
              ? `Page ${pageNum} · Heading`
              : block.columnIndex > 0
                ? `Page ${pageNum} · Col. ${block.columnIndex}`
                : `Page ${pageNum} · Paragraph`,
            kind: block.isHeading ? "heading" : "paragraph",
            pageNumber: pageNum,
          });
          pdfBlocks.push({
            segmentId: segId,
            pageNumber: pageNum,
            isHeading: block.isHeading,
            isBold: block.isBold,
            isItalic: block.isItalic,
            fontSize: block.fontSize,
            lineHeight: block.lineHeight,
            lineCount: block.lineCount,
            align: block.align,
            columnIndex: block.columnIndex,
            bbox: block.bbox,
          });
        }
      }

      options.onPageProgress?.(pageNum, pageCount);

      // Yield cooperatively on large multi-page PDFs in browser so UI progress renders smoothly
      if (!isNode && pageCount > 3 && pageNum % 4 === 0 && pageNum < pageCount) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    }
  } finally {
    await loadingTask.destroy();
  }

  if (segments.length === 0) {
    warnings.push(
      "This PDF appears to be scanned (no selectable text layer). Use Hibi AI Vision OCR to extract text from image pages."
    );
  } else if (emptyPageNumbers.length > 0) {
    warnings.push(
      `${emptyPageNumbers.length} of ${pageCount} page(s) contained no extractable text (may be images or covers).`
    );
  }

  const pdfMeta: PdfDocumentMeta = {
    pageCount,
    rawBytes: originalBytes,
    pages,
    blocks: pdfBlocks,
    emptyPageNumbers,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize: originalBytes.byteLength,
    format: "pdf",
    segments,
    warnings,
    pageCount,
    pdfMeta,
  };
}

/**
 * Renders a single 1-indexed PDF page to a PNG data URL using `pdfjs-dist` on an offscreen/DOM canvas.
 * Used for interactive multi-page PDF previews and sending scanned PDF pages straight to OCR Workspace.
 */
export async function renderPdfPageToDataUrl(
  rawBytes: Uint8Array,
  pageNumber: number,
  options: { scale?: number; maxWidth?: number } = {}
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (typeof document === "undefined") {
    throw new Error("PDF canvas rendering requires a browser DOM environment.");
  }

  const pdfjs = await loadPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(rawBytes),
    useWorkerFetch: false,
    verbosity: 0,
  });

  try {
    const pdfDoc = await loadingTask.promise;
    const clampedPage = Math.max(1, Math.min(pageNumber, pdfDoc.numPages));
    const page = await pdfDoc.getPage(clampedPage);
    const baseViewport = page.getViewport({ scale: 1 });
    let scale = options.scale ?? 1.25;
    if (options.maxWidth && baseViewport.width > 0) {
      scale = Math.min(scale, options.maxWidth / baseViewport.width);
    }
    scale = Math.max(0.35, Math.min(scale, 2.5));

    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not acquire 2D canvas context for PDF page preview.");
    }

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    }).promise;

    const dataUrl = canvas.toDataURL("image/png");
    return { dataUrl, width: canvas.width, height: canvas.height };
  } finally {
    await loadingTask.destroy();
  }
}

/* ------------------------------ Legacy StandardFont Fallback (Last Resort) */

function sanitizeForWinAnsiFallback(text: string): { safe: string; hadUnsupportedGlyphs: boolean } {
  const mapped = text
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u2022/g, "-")
    .replace(/\u00A0/g, " ")
    .replace(/\t/g, "  ");

  let hadUnsupportedGlyphs = false;
  let safe = "";
  for (const ch of mapped) {
    const code = ch.charCodeAt(0);
    if (
      code === 0x0a ||
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0xa0 && code <= 0xff) ||
      ch === "€"
    ) {
      safe += ch;
    } else {
      hadUnsupportedGlyphs = true;
      safe += "?";
    }
  }
  return { safe, hadUnsupportedGlyphs };
}

function wrapWinAnsiLines(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number
): string[] {
  const paragraphs = text.split(/\r?\n/);
  const out: string[] = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current) out.push(current);
        current = word;
      }
    }
    if (current) out.push(current);
  }
  return out;
}

/* ------------------ Spec-Aware PDF Content-Stream Text Stripping */

function isPdfDelimiter(code: number): boolean {
  return (
    code <= 0x20 ||
    code === 0x28 || // (
    code === 0x29 || // )
    code === 0x3c || // <
    code === 0x3e || // >
    code === 0x5b || // [
    code === 0x5d || // ]
    code === 0x7b || // {
    code === 0x7d || // }
    code === 0x2f || // /
    code === 0x25 // %
  );
}

/**
 * Strips PDF text objects (`BT ... ET`) from a decoded content stream while preserving
 * 100% of non-text graphics operators (rectangles, lines, curves, colors, transforms,
 * clipping paths, and embedded image XObjects `Do`).
 * Properly skips PDF string literals `(...)`, hex strings `<...>`, and `%` comments.
 */
export function stripPdfTextObjects(content: string): { stripped: string; removedCount: number } {
  const len = content.length;
  let i = 0;
  let inText = false;
  let removedCount = 0;
  const out: string[] = [];

  const emit = (chunk: string) => {
    if (!inText) out.push(chunk);
  };

  while (i < len) {
    const ch = content.charCodeAt(i);

    // PDF comment: % until EOL
    if (ch === 0x25) {
      const start = i;
      while (i < len && content.charCodeAt(i) !== 0x0a && content.charCodeAt(i) !== 0x0d) i++;
      emit(content.slice(start, i));
      continue;
    }

    // PDF literal string (...) with balanced parens and backslash escapes
    if (ch === 0x28) {
      const start = i;
      let depth = 1;
      i++;
      while (i < len && depth > 0) {
        const c = content.charCodeAt(i);
        if (c === 0x5c) {
          i += 2;
          continue;
        }
        if (c === 0x28) depth++;
        else if (c === 0x29) depth--;
        i++;
      }
      emit(content.slice(start, i));
      continue;
    }

    // PDF hex string <...> (not dictionary <<...>>)
    if (ch === 0x3c && i + 1 < len && content.charCodeAt(i + 1) !== 0x3c) {
      const start = i;
      i++;
      while (i < len && content.charCodeAt(i) !== 0x3e) i++;
      if (i < len) i++;
      emit(content.slice(start, i));
      continue;
    }

    // Check standalone BT / ET operator tokens
    if (
      !inText &&
      ch === 0x42 && // B
      i + 1 < len &&
      content.charCodeAt(i + 1) === 0x54 && // T
      (i === 0 || isPdfDelimiter(content.charCodeAt(i - 1))) &&
      (i + 2 >= len || isPdfDelimiter(content.charCodeAt(i + 2)))
    ) {
      inText = true;
      removedCount++;
      i += 2;
      continue;
    }

    if (
      inText &&
      ch === 0x45 && // E
      i + 1 < len &&
      content.charCodeAt(i + 1) === 0x54 && // T
      (i === 0 || isPdfDelimiter(content.charCodeAt(i - 1))) &&
      (i + 2 >= len || isPdfDelimiter(content.charCodeAt(i + 2)))
    ) {
      inText = false;
      i += 2;
      continue;
    }

    // Fast-forward non-special characters
    const start = i;
    i++;
    while (i < len) {
      const c = content.charCodeAt(i);
      if (c === 0x25 || c === 0x28 || c === 0x3c || c === 0x42 || c === 0x45) break;
      i++;
    }
    emit(content.slice(start, i));
  }

  return { stripped: out.join(""), removedCount };
}

function bytesToLatin1String(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 16_384;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    chunks.push(String.fromCharCode(...slice));
  }
  return chunks.join("");
}

function latin1StringToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

/**
 * Removes existing `BT ... ET` text objects from a PDF page's content stream(s)
 * while preserving all vector graphics, banners, borders, and images intact.
 * Returns `true` if at least one text block was cleanly stripped.
 */
function stripPageTextStreams(pdf: PDFDocument, page: PDFPage): boolean {
  const contentsEntry = page.node.get(PDFName.of("Contents"));
  if (!contentsEntry) return false;

  const stripSingleRef = (refOrObj: unknown): { ref: PDFRef | null; removed: number } => {
    const resolved = refOrObj instanceof PDFRef ? pdf.context.lookup(refOrObj) : refOrObj;
    if (!(resolved instanceof PDFRawStream)) {
      return { ref: null, removed: 0 };
    }
    try {
      const decodedBytes = decodePDFRawStream(resolved).decode();
      const rawText = bytesToLatin1String(decodedBytes);
      const { stripped, removedCount } = stripPdfTextObjects(rawText);
      if (removedCount === 0) {
        return { ref: refOrObj instanceof PDFRef ? refOrObj : null, removed: 0 };
      }
      const newStream = pdf.context.flateStream(latin1StringToBytes(stripped));
      const newRef = pdf.context.register(newStream);
      return { ref: newRef, removed: removedCount };
    } catch {
      return { ref: null, removed: 0 };
    }
  };

  if (contentsEntry instanceof PDFRef) {
    const resolved = pdf.context.lookup(contentsEntry);
    if (resolved instanceof PDFRawStream) {
      const res = stripSingleRef(contentsEntry);
      if (res.removed > 0 && res.ref) {
        page.node.set(PDFName.of("Contents"), res.ref);
        return true;
      }
      return false;
    }
    if (resolved instanceof PDFArray) {
      let totalRemoved = 0;
      const newArray = PDFArray.withContext(pdf.context);
      for (let idx = 0; idx < resolved.size(); idx++) {
        const item = resolved.get(idx);
        const res = stripSingleRef(item);
        if (res.removed > 0 && res.ref) {
          totalRemoved += res.removed;
          newArray.push(res.ref);
        } else {
          newArray.push(item);
        }
      }
      if (totalRemoved > 0) {
        page.node.set(PDFName.of("Contents"), newArray);
        return true;
      }
      return false;
    }
  } else if (contentsEntry instanceof PDFArray) {
    let totalRemoved = 0;
    const newArray = PDFArray.withContext(pdf.context);
    for (let idx = 0; idx < contentsEntry.size(); idx++) {
      const item = contentsEntry.get(idx);
      const res = stripSingleRef(item);
      if (res.removed > 0 && res.ref) {
        totalRemoved += res.removed;
        newArray.push(res.ref);
      } else {
        newArray.push(item);
      }
    }
    if (totalRemoved > 0) {
      page.node.set(PDFName.of("Contents"), newArray);
      return true;
    }
  }

  return false;
}

/* --------------------- Layout-Aware In-Place Original PDF Reconstruction */

function computeSafeExpandedBox(
  block: PdfBlockMeta,
  samePageBlocks: readonly PdfBlockMeta[],
  pageWidth: number
): { maxWidth: number; maxHeight: number; bbox: PdfBBox } {
  const bbox = block.bbox ?? { x: 48, y: 700, width: pageWidth - 96, height: block.fontSize * 1.6 };
  const blockTop = bbox.y + bbox.height;

  // Check if any sibling block overlaps horizontally to the right in the same vertical band
  let rightLimit = pageWidth - 28;
  for (const other of samePageBlocks) {
    if (other.segmentId === block.segmentId || !other.bbox) continue;
    const oTop = other.bbox.y + other.bbox.height;
    const verticalOverlap = other.bbox.y < blockTop + 2 && oTop > bbox.y - 2;
    if (verticalOverlap && other.bbox.x >= bbox.x + bbox.width - 4) {
      rightLimit = Math.min(rightLimit, other.bbox.x - 6);
    }
  }

  // Allow slight horizontal room when single-column & centered/left without encroaching on siblings
  const symmetricRight =
    block.align === "center"
      ? bbox.x + bbox.width
      : Math.max(bbox.x + bbox.width, Math.min(rightLimit, pageWidth - Math.max(28, Math.min(bbox.x, 72))));
  const maxWidth =
    (block.columnIndex ?? 0) > 0
      ? Math.max(bbox.width, Math.min(rightLimit - bbox.x, bbox.width * 1.06))
      : Math.max(bbox.width, Math.min(rightLimit - bbox.x, symmetricRight - bbox.x));

  // Compute safe vertical breathing room down to the nearest block directly beneath
  let nextBlockTopBelow = 24;
  for (const other of samePageBlocks) {
    if (other.segmentId === block.segmentId || !other.bbox) continue;
    const oRight = other.bbox.x + other.bbox.width;
    const horizOverlap = other.bbox.x < bbox.x + maxWidth && oRight > bbox.x;
    const oTop = other.bbox.y + other.bbox.height;
    if (horizOverlap && oTop <= bbox.y + 2) {
      nextBlockTopBelow = Math.max(nextBlockTopBelow, oTop);
    }
  }

  const gapBelow = Math.max(0, bbox.y - nextBlockTopBelow - 4);
  const extraHeightAllowance = Math.min(gapBelow * 0.65, Math.max(block.fontSize * 1.4, 14));
  const maxHeight = bbox.height + extraHeightAllowance;

  return {
    maxWidth: Math.max(28, maxWidth),
    maxHeight: Math.max(block.fontSize * 1.2, maxHeight),
    bbox,
  };
}

async function reconstructOriginalPdfInPlace(
  doc: Pick<ParsedDocument, "fileName" | "segments" | "pdfMeta">,
  bilingual: boolean,
  options: PdfExportOptions
): Promise<PdfExportOutcome> {
  const rawBytes = doc.pdfMeta?.rawBytes;
  const blocks = doc.pdfMeta?.blocks ?? [];
  if (!rawBytes || blocks.length === 0) {
    return buildUnicodeReflowPdf(doc, bilingual, options);
  }

  const segById = new Map<string, DocumentSegment>();
  for (const seg of doc.segments) {
    segById.set(seg.id, seg);
  }

  const pdf = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
  pdf.setTitle(doc.fileName);
  pdf.setCreator("Hibi Layout-Aware Document Translator");
  pdf.setProducer("Hibi Unicode PDF Engine");

  const pdfPages = pdf.getPages();
  const selectedPageNumbers = normalizeSelectedPageNumbers(options.pageNumbers, pdfPages.length);
  const selectedPageSet = selectedPageNumbers ? new Set<number>(selectedPageNumbers) : null;

  // Collect every string that will be drawn on selected pages (translated + untranslated blocks on stripped pages)
  const textsToDraw: string[] = [];
  let needBold = false;
  let needItalic = false;

  for (const block of blocks) {
    if (selectedPageSet && !selectedPageSet.has(block.pageNumber)) continue;
    const seg = segById.get(block.segmentId);
    if (!seg) continue;
    const textForBlock = seg.translatedText.trim() || seg.sourceText.trim();
    if (!textForBlock) continue;
    textsToDraw.push(textForBlock);
    if (block.isHeading || block.isBold) needBold = true;
    if (block.isItalic) needItalic = true;
  }
  if (bilingual) {
    textsToDraw.push("Original · Page 1 Translated · Page 1");
  }

  const requiredFontIds = detectRequiredFontIds(textsToDraw, {
    needBold,
    needItalic,
    targetLangCode: options.targetLangCode,
  });

  const unicodeBundle = await embedUnicodeFontBundle(pdf, requiredFontIds, options.fontLoader);

  // Fallback fonts only if zero TrueType fonts were reachable
  let fallbackRegular: PDFFont | null = null;
  let fallbackBold: PDFFont | null = null;
  let fallbackItalic: PDFFont | null = null;
  if (!unicodeBundle) {
    fallbackRegular = await pdf.embedFont(StandardFonts.Helvetica);
    fallbackBold = await pdf.embedFont(StandardFonts.HelveticaBold);
    fallbackItalic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  }

  const warnings: string[] = [];
  let missingGlyphs = 0;
  let hadWinAnsiFallback = false;

  // Group blocks by 1-indexed page number
  const blocksByPage = new Map<number, PdfBlockMeta[]>();
  for (const b of blocks) {
    if (selectedPageSet && !selectedPageSet.has(b.pageNumber)) continue;
    const list = blocksByPage.get(b.pageNumber) ?? [];
    list.push(b);
    blocksByPage.set(b.pageNumber, list);
  }

  for (let pIdx = 0; pIdx < pdfPages.length; pIdx++) {
    const pageNum = pIdx + 1;
    if (selectedPageSet && !selectedPageSet.has(pageNum)) continue;
    const page = pdfPages[pIdx];
    const pageBlocks = blocksByPage.get(pageNum);
    if (!pageBlocks || pageBlocks.length === 0) continue;

    const hasTranslatedOnPage = pageBlocks.some((b) => {
      const s = segById.get(b.segmentId);
      if (!s) return false;
      const tr = s.translatedText.trim();
      return Boolean(tr && (tr !== s.sourceText.trim() || s.edited));
    });
    if (!hasTranslatedOnPage) continue;

    const { width: pageWidth, height: pageHeight } = page.getSize();
    // Strip original BT..ET text streams while preserving 100% of vector graphics, borders, and images
    const strippedOriginalText = stripPageTextStreams(pdf, page);

    for (const block of pageBlocks) {
      const seg = segById.get(block.segmentId);
      if (!seg) continue;
      const translatedRaw = seg.translatedText.trim();
      const textToRender = strippedOriginalText
        ? translatedRaw || seg.sourceText.trim()
        : translatedRaw;
      if (!textToRender) continue;
      if (!strippedOriginalText && translatedRaw === seg.sourceText.trim() && !seg.edited) continue;

      const { maxWidth, maxHeight, bbox } = computeSafeExpandedBox(block, pageBlocks, pageWidth);

      // Only paint opaque box mask when original text stream could not be stripped directly (e.g. Form XObject)
      const bg = block.bgRgb ?? [1, 1, 1];
      const padX = 1.8;
      const padY = 1.6;
      const maskX = Math.max(0, bbox.x - padX);
      const maskY = Math.max(0, bbox.y - padY);
      const maskW = Math.min(pageWidth - maskX, bbox.width + padX * 2);
      const maskH = Math.min(pageHeight - maskY, bbox.height + padY * 2);

      if (!strippedOriginalText) {
        page.drawRectangle({
          x: maskX,
          y: maskY,
          width: maskW,
          height: maskH,
          color: rgb(bg[0], bg[1], bg[2]),
          opacity: 1,
        });
      }

      const ink = block.textRgb ?? (block.isHeading ? [0.06, 0.08, 0.14] : [0.11, 0.13, 0.18]);
      const textColor = rgb(ink[0], ink[1], ink[2]);

      // Render translated text fitted cleanly inside the box using embedded Unicode fonts
      if (unicodeBundle) {
        const chain =
          block.isHeading || block.isBold
            ? unicodeBundle.boldChain
            : block.isItalic
              ? unicodeBundle.italicChain
              : unicodeBundle.regularChain;

        const fitted = fitTextToBox({
          text: normalizeUnicodePdfText(textToRender),
          fontChain: chain,
          maxWidth,
          maxHeight,
          initialFontSize: block.fontSize,
          minFontSize: Math.max(5.8, block.fontSize * 0.56),
          preferredLineHeightRatio:
            block.lineHeight && block.fontSize > 0
              ? Math.max(1.12, Math.min(1.42, block.lineHeight / block.fontSize))
              : 1.24,
        });

        // If masking (non-stripped XObject fallback) and fitted text extends slightly downward, extend mask
        if (!strippedOriginalText) {
          const neededBottomY = bbox.y + bbox.height - fitted.totalHeight - 1.5;
          if (neededBottomY < maskY && neededBottomY >= 8) {
            page.drawRectangle({
              x: maskX,
              y: neededBottomY,
              width: Math.min(pageWidth - maskX, Math.max(maskW, maxWidth + padX * 2)),
              height: maskY - neededBottomY + 1,
              color: rgb(bg[0], bg[1], bg[2]),
              opacity: 1,
            });
          }
        }

        const startBaselineY = bbox.y + bbox.height - fitted.fontSize * 0.88;
        let cursorY = startBaselineY;
        const isRtlBlock = detectLineBaseDirection(textToRender) === "rtl";
        const effectiveAlign: "left" | "center" | "right" =
          block.align === "center"
            ? "center"
            : isRtlBlock
              ? "right"
              : (block.align ?? "left");
        const effectiveMaxWidth =
          block.align === "center" || block.align === "right" ? bbox.width : maxWidth;

        for (const line of fitted.lines) {
          if (cursorY < 8) break;
          if (line) {
            const drawn = drawUnicodeLine(page, line, {
              x: bbox.x,
              y: cursorY,
              size: fitted.fontSize,
              fontChain: chain,
              color: textColor,
              maxWidth: effectiveMaxWidth,
              align: effectiveAlign,
            });
            missingGlyphs += drawn.missingGlyphCount;
          }
          cursorY -= fitted.lineHeight;
        }
      } else if (fallbackRegular && fallbackBold && fallbackItalic) {
        const font =
          block.isHeading || block.isBold
            ? fallbackBold
            : block.isItalic
              ? fallbackItalic
              : fallbackRegular;
        const san = sanitizeForWinAnsiFallback(textToRender);
        if (san.hadUnsupportedGlyphs) hadWinAnsiFallback = true;
        const fontSize = Math.max(7, Math.min(block.fontSize, 28));
        const lines = wrapWinAnsiLines(san.safe, font, fontSize, maxWidth);
        const lineHeight = fontSize * 1.2;
        let cursorY = bbox.y + bbox.height - fontSize * 0.88;
        for (const line of lines) {
          if (cursorY < 8) break;
          if (line) {
            page.drawText(line, { x: bbox.x, y: cursorY, size: fontSize, font, color: textColor });
          }
          cursorY -= lineHeight;
        }
      }
    }
  }

  if (hadWinAnsiFallback) {
    warnings.push(
      "Unicode TrueType fonts were unavailable in this environment; non-Latin characters were simplified."
    );
  } else if (missingGlyphs > 0) {
    warnings.push(
      `${missingGlyphs} special glyph(s) had no coverage in the loaded Unicode font.`
    );
  }

  const targetPageIndices = selectedPageNumbers
    ? selectedPageNumbers.map((p) => p - 1)
    : Array.from({ length: pdfPages.length }, (_, i) => i);

  // Bilingual in-place mode: interleave untouched Original Page N + Reconstructed Translated Page N
  if (bilingual) {
    const translatedBytes = await pdf.save();
    const outPdf = await PDFDocument.create();
    outPdf.setTitle(doc.fileName);
    outPdf.setCreator("Hibi Layout-Aware Document Translator (Bilingual)");
    outPdf.setProducer("Hibi Unicode PDF Engine");

    const origSrc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
    const transSrc = await PDFDocument.load(translatedBytes, { ignoreEncryption: true });
    const maxCount = Math.min(origSrc.getPageCount(), transSrc.getPageCount());

    for (const pageIdx of targetPageIndices) {
      if (pageIdx < 0 || pageIdx >= maxCount) continue;
      const [origCopied] = await outPdf.copyPages(origSrc, [pageIdx]);
      outPdf.addPage(origCopied);
      const [transCopied] = await outPdf.copyPages(transSrc, [pageIdx]);
      outPdf.addPage(transCopied);
    }

    const finalBytes = await outPdf.save();
    return {
      bytes: new Uint8Array(finalBytes),
      warnings,
      modeUsed: "preserve-layout",
      unicodeFontsEmbedded: unicodeBundle?.embeddedFontIds ?? [],
    };
  }

  // Selective multi-page range export in preserve-layout mode: extract only requested pages
  if (selectedPageNumbers) {
    const translatedBytes = await pdf.save();
    const outPdf = await PDFDocument.create();
    outPdf.setTitle(doc.fileName);
    outPdf.setCreator("Hibi Layout-Aware Document Translator");
    outPdf.setProducer("Hibi Unicode PDF Engine");

    const transSrc = await PDFDocument.load(translatedBytes, { ignoreEncryption: true });
    const copied = await outPdf.copyPages(transSrc, targetPageIndices);
    for (const page of copied) {
      outPdf.addPage(page);
    }

    const finalBytes = await outPdf.save();
    return {
      bytes: new Uint8Array(finalBytes),
      warnings,
      modeUsed: "preserve-layout",
      unicodeFontsEmbedded: unicodeBundle?.embeddedFontIds ?? [],
    };
  }

  const finalBytes = await pdf.save();
  return {
    bytes: new Uint8Array(finalBytes),
    warnings,
    modeUsed: "preserve-layout",
    unicodeFontsEmbedded: unicodeBundle?.embeddedFontIds ?? [],
  };
}

/* ---------------------------------- Clean Unicode A4 Reflow PDF Builder */

async function buildUnicodeReflowPdf(
  doc: Pick<ParsedDocument, "fileName" | "segments">,
  bilingual: boolean,
  options: PdfExportOptions
): Promise<PdfExportOutcome> {
  const pageFilterSet =
    options.pageNumbers && options.pageNumbers.length > 0
      ? new Set<number>(options.pageNumbers)
      : null;
  const activeSegments = pageFilterSet
    ? doc.segments.filter((seg) => seg.pageNumber === undefined || pageFilterSet.has(seg.pageNumber))
    : doc.segments;

  const pdf = await PDFDocument.create();
  pdf.setTitle(doc.fileName);
  pdf.setCreator("Hibi Document Translator");
  pdf.setProducer("Hibi Unicode PDF Engine");

  const allTexts: string[] = [];
  let needBold = false;
  let needItalic = bilingual;

  for (const seg of activeSegments) {
    const tr = seg.translatedText.trim() || seg.sourceText;
    allTexts.push(tr);
    if (bilingual && seg.translatedText.trim() && tr !== seg.sourceText.trim()) {
      allTexts.push(seg.sourceText);
    }
    if (seg.kind === "heading") needBold = true;
  }
  allTexts.push("Page 1 of 1");

  const requiredFontIds = detectRequiredFontIds(allTexts, {
    needBold,
    needItalic,
    targetLangCode: options.targetLangCode,
  });

  const unicodeBundle: UnicodeFontBundle | null = await embedUnicodeFontBundle(
    pdf,
    requiredFontIds,
    options.fontLoader
  );

  let fallbackRegular: PDFFont | null = null;
  let fallbackBold: PDFFont | null = null;
  let fallbackItalic: PDFFont | null = null;
  if (!unicodeBundle) {
    fallbackRegular = await pdf.embedFont(StandardFonts.Helvetica);
    fallbackBold = await pdf.embedFont(StandardFonts.HelveticaBold);
    fallbackItalic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  }

  const pageWidth = 595.28; // A4 width in pt
  const pageHeight = 841.89; // A4 height in pt
  const marginX = 52;
  const marginTop = 56;
  const marginBottom = 52;
  const contentWidth = pageWidth - marginX * 2;

  let page = pdf.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight - marginTop;
  let hadWinAnsiFallback = false;
  let missingGlyphs = 0;

  const ensureSpace = (neededHeight: number) => {
    if (cursorY - neededHeight < marginBottom) {
      page = pdf.addPage([pageWidth, pageHeight]);
      cursorY = pageHeight - marginTop;
    }
  };

  for (const seg of activeSegments) {
    const translatedRaw = seg.translatedText.trim() || seg.sourceText;
    const isHeading = seg.kind === "heading";
    const fontSize = isHeading ? 14 : 10.5;
    const lineHeight = isHeading ? 19.5 : 15.5;

    if (unicodeBundle) {
      if (bilingual && seg.translatedText.trim() && translatedRaw !== seg.sourceText.trim()) {
        const origAlign = detectLineBaseDirection(seg.sourceText) === "rtl" ? "right" : "left";
        const origLines = wrapUnicodeTextLines(
          seg.sourceText,
          unicodeBundle.italicChain,
          9.2,
          contentWidth
        );
        for (const line of origLines) {
          ensureSpace(13.5);
          if (line) {
            const drawn = drawUnicodeLine(page, line, {
              x: marginX,
              y: cursorY,
              size: 9.2,
              fontChain: unicodeBundle.italicChain,
              color: rgb(0.42, 0.45, 0.52),
              maxWidth: contentWidth,
              align: origAlign,
            });
            missingGlyphs += drawn.missingGlyphCount;
          }
          cursorY -= 13.5;
        }
        cursorY -= 2;
      }

      const chain = isHeading ? unicodeBundle.boldChain : unicodeBundle.regularChain;
      const trAlign = detectLineBaseDirection(translatedRaw) === "rtl" ? "right" : "left";
      const trLines = wrapUnicodeTextLines(translatedRaw, chain, fontSize, contentWidth);

      if (isHeading) cursorY -= 4;

      for (const line of trLines) {
        ensureSpace(lineHeight);
        if (line) {
          const drawn = drawUnicodeLine(page, line, {
            x: marginX,
            y: cursorY,
            size: fontSize,
            fontChain: chain,
            color: isHeading ? rgb(0.08, 0.1, 0.16) : rgb(0.14, 0.16, 0.22),
            maxWidth: contentWidth,
            align: trAlign,
          });
          missingGlyphs += drawn.missingGlyphCount;
        }
        cursorY -= lineHeight;
      }
    } else if (fallbackRegular && fallbackBold && fallbackItalic) {
      const font = isHeading ? fallbackBold : fallbackRegular;
      if (bilingual && seg.translatedText.trim() && translatedRaw !== seg.sourceText.trim()) {
        const origSan = sanitizeForWinAnsiFallback(seg.sourceText);
        if (origSan.hadUnsupportedGlyphs) hadWinAnsiFallback = true;
        const origLines = wrapWinAnsiLines(origSan.safe, fallbackItalic, 9.2, contentWidth);
        for (const line of origLines) {
          ensureSpace(13);
          page.drawText(line, {
            x: marginX,
            y: cursorY,
            size: 9.2,
            font: fallbackItalic,
            color: rgb(0.42, 0.45, 0.52),
          });
          cursorY -= 13;
        }
        cursorY -= 2;
      }

      const trSan = sanitizeForWinAnsiFallback(translatedRaw);
      if (trSan.hadUnsupportedGlyphs) hadWinAnsiFallback = true;
      const trLines = wrapWinAnsiLines(trSan.safe, font, fontSize, contentWidth);

      if (isHeading) cursorY -= 4;
      for (const line of trLines) {
        ensureSpace(lineHeight);
        if (line) {
          page.drawText(line, {
            x: marginX,
            y: cursorY,
            size: fontSize,
            font,
            color: isHeading ? rgb(0.08, 0.1, 0.16) : rgb(0.14, 0.16, 0.22),
          });
        }
        cursorY -= lineHeight;
      }
    }

    cursorY -= isHeading ? 8 : 10;
  }

  // Add subtle page numbering footer on multi-page PDFs
  const pages = pdf.getPages();
  const totalPages = pages.length;
  if (totalPages > 1) {
    for (let i = 0; i < totalPages; i++) {
      const p = pages[i];
      const footer = `Page ${i + 1} of ${totalPages}`;
      if (unicodeBundle) {
        const footerW = measureUnicodeTextWidth(footer, unicodeBundle.regularChain, 8.5);
        drawUnicodeLine(p, footer, {
          x: pageWidth - marginX - footerW,
          y: 26,
          size: 8.5,
          fontChain: unicodeBundle.regularChain,
          color: rgb(0.5, 0.53, 0.6),
        });
      } else if (fallbackRegular) {
        const footerW = fallbackRegular.widthOfTextAtSize(footer, 8.5);
        p.drawText(footer, {
          x: pageWidth - marginX - footerW,
          y: 26,
          size: 8.5,
          font: fallbackRegular,
          color: rgb(0.5, 0.53, 0.6),
        });
      }
    }
  }

  const warnings: string[] = [];
  if (hadWinAnsiFallback) {
    warnings.push(
      "Unicode TrueType fonts were unavailable in this environment; non-Latin characters were simplified."
    );
  } else if (missingGlyphs > 0) {
    warnings.push(
      `${missingGlyphs} special glyph(s) had no coverage in the loaded Unicode font.`
    );
  }

  const bytes = await pdf.save();
  return {
    bytes: new Uint8Array(bytes),
    warnings,
    modeUsed: "reflow",
    unicodeFontsEmbedded: unicodeBundle?.embeddedFontIds ?? [],
  };
}

/**
 * Exports a translated document as a full-Unicode PDF.
 * When `doc.pdfMeta?.rawBytes` is present and `layoutMode` is `"preserve-layout"` (default),
 * reconstructs the ORIGINAL PDF in-place — preserving all images, vector graphics, page sizes,
 * and text block positions while rendering translated text in subsetted TrueType Unicode fonts.
 */
export async function exportTranslatedPdf(
  doc: Pick<ParsedDocument, "fileName" | "segments" | "pdfMeta">,
  bilingual: boolean,
  options: PdfExportOptions = {}
): Promise<PdfExportOutcome> {
  const requestedMode: PdfExportLayoutMode = options.layoutMode ?? "preserve-layout";
  const canPreserveLayout =
    requestedMode === "preserve-layout" &&
    Boolean(doc.pdfMeta?.rawBytes && doc.pdfMeta.rawBytes.byteLength > 0) &&
    Boolean(doc.pdfMeta?.blocks && doc.pdfMeta.blocks.length > 0);

  if (canPreserveLayout) {
    return reconstructOriginalPdfInPlace(doc, bilingual, options);
  }
  return buildUnicodeReflowPdf(doc, bilingual, options);
}
