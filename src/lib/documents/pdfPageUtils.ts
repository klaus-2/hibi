import type { ParsedDocument, PdfPageGeometry, PdfPageSummary } from "@/types/documents";
import { translateNow } from "@/lib/i18n/i18nEngine";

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
