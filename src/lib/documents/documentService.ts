import type {
  DocumentFormat,
  DocumentMetrics,
  ExportFormat,
  ExportResult,
  ParsedDocument,
  PdfExportLayoutMode,
  PdfParseOptions,
} from "@/types/documents";
import {
  buildDocxFromSegments,
  exportTranslatedDocx,
  parseDocxDocument,
} from "@/lib/documents/docxFormat";
import {
  createSampleEpub,
  exportTranslatedEpub,
  parseEpubDocument,
} from "@/lib/documents/epubFormat";
import {
  createSampleAss,
  parseAssDocument,
  serializeAssDocument,
} from "@/lib/documents/assFormat";
import {
  createSampleMarkdown,
  parseMarkdownDocument,
  serializeMarkdownDocument,
} from "@/lib/documents/markdownFormat";
import {
  createSampleDevI18n,
  parseJsonI18nDocument,
  parsePoDocument,
  parseTomlDocument,
  parseYamlDocument,
  serializeStructuredI18nDocument,
} from "@/lib/documents/devI18nFormats";
import {
  createSampleXlsx,
  exportTranslatedXlsx,
  parseXlsxDocument,
} from "@/lib/documents/xlsxFormat";
import { parseSubtitleDocument, serializeSubtitleDocument } from "@/lib/documents/subtitleFormat";
import { buildRawTimingLine } from "@/lib/documents/subtitleEditorEngine";
import { parseTxtDocument, serializeTxtDocument } from "@/lib/documents/txtFormat";
import { translateNow } from "@/lib/i18n/i18nEngine";

export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024; // 25 MB hard safety cap

const MIME_BY_FORMAT: Record<ExportFormat, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  epub: "application/epub+zip",
  ass: "text/x-ssa;charset=utf-8",
  ssa: "text/x-ssa;charset=utf-8",
  md: "text/markdown;charset=utf-8",
  json: "application/json;charset=utf-8",
  po: "text/x-gettext-translation;charset=utf-8",
  yaml: "application/x-yaml;charset=utf-8",
  toml: "application/toml;charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  txt: "text/plain;charset=utf-8",
  srt: "application/x-subrip;charset=utf-8",
  vtt: "text/vtt;charset=utf-8",
};

export function detectDocumentFormat(fileName: string): DocumentFormat | null {
  const lower = fileName.trim().toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = lower.slice(dot + 1);
  if (ext === "docx") return "docx";
  if (ext === "pdf") return "pdf";
  if (ext === "epub") return "epub";
  if (ext === "ass") return "ass";
  if (ext === "ssa") return "ssa";
  if (ext === "md" || ext === "markdown") return "md";
  if (ext === "json") return "json";
  if (ext === "po" || ext === "pot") return "po";
  if (ext === "yaml" || ext === "yml") return "yaml";
  if (ext === "toml") return "toml";
  if (ext === "xlsx") return "xlsx";
  if (ext === "txt") return "txt";
  if (ext === "srt") return "srt";
  if (ext === "vtt") return "vtt";
  return null;
}

export function isSubtitleDocumentFormat(format: DocumentFormat): boolean {
  return format === "srt" || format === "vtt" || format === "ass" || format === "ssa";
}

export function sanitizeExportFileName(
  originalFileName: string,
  targetLangCode: string,
  exportFormat: ExportFormat,
  bilingual: boolean
): string {
  const cleanName = originalFileName
    .replace(/^.*[/\\]/, "")
    .replace(/[\u0000-\u001F<>:"/\\|?*]+/g, "_")
    .trim();
  const dotIdx = cleanName.lastIndexOf(".");
  const base = (dotIdx > 0 ? cleanName.slice(0, dotIdx) : cleanName) || "documento";
  const safeBase =
    base
      .slice(0, 80)
      .replace(/^\.+/, "")
      .replace(/_+$/g, "") || "documento";
  const safeLang =
    targetLangCode
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")
      .slice(0, 10) || "traduzido";
  const modeSuffix = bilingual ? "_bilingue" : "";
  return `${safeBase}_${safeLang}${modeSuffix}.${exportFormat}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val >= 10 || u === 0 ? Math.round(val) : val.toFixed(1)} ${units[u]}`;
}

export function computeDocumentMetrics(
  doc: ParsedDocument | null,
  extra?: { cacheHits?: number; tmHits?: number; apiCalls?: number; elapsedMs?: number }
): DocumentMetrics {
  if (!doc) {
    return {
      totalSegments: 0,
      translatableSegments: 0,
      skippedSegments: 0,
      translatedSegments: 0,
      editedSegments: 0,
      errorSegments: 0,
      totalWords: 0,
      totalChars: 0,
      cacheHits: extra?.cacheHits ?? 0,
      tmHits: extra?.tmHits ?? 0,
      apiCalls: extra?.apiCalls ?? 0,
      elapsedMs: extra?.elapsedMs ?? 0,
    };
  }

  let skippedSegments = 0;
  let translatedSegments = 0;
  let editedSegments = 0;
  let errorSegments = 0;
  let totalWords = 0;
  let totalChars = 0;

  for (const seg of doc.segments) {
    if (seg.status === "skipped") skippedSegments++;
    if (seg.status === "done") translatedSegments++;
    if (seg.edited) editedSegments++;
    if (seg.status === "error") errorSegments++;
    const clean = seg.sourceText.trim();
    totalChars += clean.length;
    if (clean) {
      totalWords += clean.split(/\s+/).length;
    }
  }

  return {
    totalSegments: doc.segments.length,
    translatableSegments: doc.segments.length - skippedSegments,
    skippedSegments,
    translatedSegments,
    editedSegments,
    errorSegments,
    totalWords,
    totalChars,
    cacheHits: extra?.cacheHits ?? 0,
    tmHits: extra?.tmHits ?? 0,
    apiCalls: extra?.apiCalls ?? 0,
    elapsedMs: extra?.elapsedMs ?? 0,
  };
}

export async function parseDocumentFile(
  fileName: string,
  bytes: Uint8Array,
  options?: PdfParseOptions
): Promise<ParsedDocument> {
  if (bytes.byteLength === 0) {
    throw new Error(
      translateNow("ui_documents.err_empty_file", undefined, "The selected file is empty.")
    );
  }
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) {
    const size = formatFileSize(bytes.byteLength);
    throw new Error(
      translateNow(
        "ui_documents.err_file_too_large",
        { size },
        `File is too large (${size}). The safe limit is 25 MB.`
      )
    );
  }

  const format = detectDocumentFormat(fileName);
  if (!format) {
    throw new Error(
      translateNow(
        "ui_documents.err_unsupported_format",
        undefined,
        "Unsupported format. Upload DOCX, PDF, EPUB, ASS/SSA, MD, JSON, PO, YAML, TOML, XLSX, TXT, SRT, or VTT files."
      )
    );
  }

  if (format === "docx") return parseDocxDocument(fileName, bytes);
  if (format === "pdf") {
    const { parsePdfDocument } = await import("@/lib/documents/pdfFormat");
    return parsePdfDocument(fileName, bytes, options);
  }
  if (format === "epub") return parseEpubDocument(fileName, bytes);
  if (format === "xlsx") return parseXlsxDocument(fileName, bytes);

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const text = decoder.decode(bytes);

  if (format === "ass" || format === "ssa") {
    return parseAssDocument(fileName, bytes.byteLength, text, format);
  }
  if (format === "md") {
    return parseMarkdownDocument(fileName, bytes.byteLength, text);
  }
  if (format === "json") {
    return parseJsonI18nDocument(fileName, bytes.byteLength, text);
  }
  if (format === "po") {
    return parsePoDocument(fileName, bytes.byteLength, text);
  }
  if (format === "yaml") {
    return parseYamlDocument(fileName, bytes.byteLength, text);
  }
  if (format === "toml") {
    return parseTomlDocument(fileName, bytes.byteLength, text);
  }
  if (format === "txt") {
    return parseTxtDocument(fileName, bytes.byteLength, text);
  }
  return parseSubtitleDocument(fileName, bytes.byteLength, text, format);
}

export async function exportTranslatedDocument(
  doc: ParsedDocument,
  exportFormat: ExportFormat,
  bilingual: boolean,
  targetLangCode: string,
  options?: {
    pdfLayoutMode?: PdfExportLayoutMode;
    pageNumbers?: readonly number[];
    subtitleBilingualOrder?: "translation-first" | "source-first";
  }
): Promise<ExportResult> {
  const fileName = sanitizeExportFileName(doc.fileName, targetLangCode, exportFormat, bilingual);
  const mimeType = MIME_BY_FORMAT[exportFormat];
  const encoder = new TextEncoder();

  if (exportFormat === "docx") {
    const bytes = await exportTranslatedDocx(doc, bilingual);
    return { bytes, fileName, mimeType, warnings: [] };
  }

  if (exportFormat === "epub") {
    const bytes = await exportTranslatedEpub(doc, bilingual);
    return { bytes, fileName, mimeType, warnings: [] };
  }

  if (exportFormat === "xlsx") {
    const bytes = await exportTranslatedXlsx(doc, bilingual);
    return { bytes, fileName, mimeType, warnings: [] };
  }

  if (exportFormat === "pdf") {
    const { exportTranslatedPdf } = await import("@/lib/documents/pdfFormat");
    const { bytes, warnings } = await exportTranslatedPdf(doc, bilingual, {
      layoutMode: options?.pdfLayoutMode ?? "preserve-layout",
      targetLangCode,
      pageNumbers: options?.pageNumbers,
    });
    return { bytes, fileName, mimeType, warnings };
  }

  if (exportFormat === "ass" || exportFormat === "ssa") {
    const text = serializeAssDocument(
      doc,
      bilingual,
      options?.subtitleBilingualOrder ?? "translation-first"
    );
    return { bytes: encoder.encode(text), fileName, mimeType, warnings: [] };
  }

  if (exportFormat === "md") {
    const text = serializeMarkdownDocument(doc, bilingual);
    return { bytes: encoder.encode(text), fileName, mimeType, warnings: [] };
  }

  if (
    exportFormat === "json" ||
    exportFormat === "po" ||
    exportFormat === "yaml" ||
    exportFormat === "toml"
  ) {
    const targetDoc: ParsedDocument =
      doc.format === exportFormat ? doc : { ...doc, format: exportFormat, structuredMeta: undefined };
    const text = serializeStructuredI18nDocument(targetDoc, bilingual);
    return { bytes: encoder.encode(text), fileName, mimeType, warnings: [] };
  }

  if (exportFormat === "srt" || exportFormat === "vtt") {
    let effectiveDoc = doc;
    if (doc.format !== exportFormat) {
      const convertedSegments = doc.segments.map((seg, idx) => {
        const startMs = seg.subtitleMeta?.startMs ?? idx * 2500;
        const endMs = seg.subtitleMeta?.endMs ?? startMs + 2000;
        const rawTiming = buildRawTimingLine(
          startMs,
          endMs,
          exportFormat,
          exportFormat === "vtt" ? (seg.subtitleMeta?.settings ?? "") : ""
        );
        return {
          ...seg,
          subtitleMeta: seg.subtitleMeta
            ? { ...seg.subtitleMeta, rawTiming }
            : {
                cueId: String(idx + 1),
                startMs,
                endMs,
                rawTiming,
                settings: "",
                cpsSource: 0,
              },
        };
      });
      effectiveDoc = {
        ...doc,
        format: exportFormat,
        segments: convertedSegments,
        subtitleMeta: {
          format: exportFormat,
          lineEnding: doc.subtitleMeta?.lineEnding ?? "\n",
          headerText: exportFormat === "vtt" ? "WEBVTT" : "",
          blocks: convertedSegments.map((seg, idx) => ({
            kind: "cue" as const,
            rawBlock: "",
            segmentId: seg.id,
            cueIdentifier: exportFormat === "srt" ? String(idx + 1) : seg.subtitleMeta?.cueId ?? "",
            timingLine: seg.subtitleMeta?.rawTiming ?? "",
          })),
        },
      };
    }
    const text = serializeSubtitleDocument(
      effectiveDoc,
      bilingual,
      options?.subtitleBilingualOrder ?? "translation-first"
    );
    return { bytes: encoder.encode(text), fileName, mimeType, warnings: [] };
  }

  // TXT export
  const text = serializeTxtDocument(doc, bilingual);
  return { bytes: encoder.encode(text), fileName, mimeType, warnings: [] };
}

/* ------------------------------------------- Deterministic Real Samples */

export async function createSampleDocument(format: DocumentFormat): Promise<{
  fileName: string;
  bytes: Uint8Array;
}> {
  const encoder = new TextEncoder();

  if (format === "epub") return createSampleEpub();
  if (format === "ass" || format === "ssa") return createSampleAss();
  if (format === "md") return createSampleMarkdown();
  if (format === "json" || format === "po" || format === "yaml" || format === "toml") {
    return createSampleDevI18n(format);
  }
  if (format === "xlsx") return createSampleXlsx();

  if (format === "srt") {
    const srt = [
      "1",
      "00:00:01,200 --> 00:00:04,500",
      "<i>Previously on Hibi Chronicles...</i>",
      "",
      "2",
      "00:00:05,000 --> 00:00:08,600",
      "The new document engine preserves every timestamp and style tag.",
      "",
      "3",
      "00:00:09,100 --> 00:00:12,400",
      "{\\an8}We can even export bilingual subtitles for language study!",
      "",
      "4",
      "00:00:13,000 --> 00:00:16,200",
      "Ready to launch the translation pipeline?",
      "",
    ].join("\n");
    return { fileName: "episodio_01_demo.srt", bytes: encoder.encode(srt) };
  }

  if (format === "vtt") {
    const vtt = [
      "WEBVTT",
      "Kind: captions",
      "Language: en",
      "",
      "NOTE Preserved comment block for WebVTT compliance",
      "",
      "intro-1",
      "00:00:00.800 --> 00:00:04.200 align:start position:10%",
      "<v Narrator>Welcome to the <b>Hibi</b> workflow walkthrough.",
      "",
      "intro-2",
      "00:00:04.600 --> 00:00:08.500 line:88%",
      "Batch packing combines nearby cues to keep natural context across sentences.",
      "",
      "intro-3",
      "00:00:09.000 --> 00:00:12.800",
      "Every timestamp, style region, and speaker voice tag remains intact.",
      "",
    ].join("\n");
    return { fileName: "keynote_demo.vtt", bytes: encoder.encode(vtt) };
  }

  if (format === "txt") {
    const txt = [
      "# Hibi Architecture Notes",
      "",
      "Hibi processes local documents with smart chunk batching and translation memory caching.",
      "",
      "- Preserves Markdown headings, bullet lists, and paragraph breaks.",
      "- Protects custom glossary terms consistently across the entire file.",
      "",
      "```ts",
      "const untouchedCode = true;",
      "```",
      "",
      "Repeated segments are translated once and reused instantly.",
      "",
    ].join("\n");
    return { fileName: "arquitetura_demo.txt", bytes: encoder.encode(txt) };
  }

  if (format === "docx") {
    const sampleDoc: Pick<ParsedDocument, "fileName" | "segments"> = {
      fileName: "relatorio_q4_demo.docx",
      segments: [
        {
          id: "s1",
          index: 0,
          sourceText: "Quarterly Product Update",
          translatedText: "",
          status: "pending",
          edited: false,
          error: null,
          contextLabel: "Heading · #1",
          kind: "heading",
        },
        {
          id: "s2",
          index: 1,
          sourceText:
            "Our engineering team completed the lossless DOCX translation pipeline while keeping original styles, tables, and headers intact.",
          translatedText: "",
          status: "pending",
          edited: false,
          error: null,
          contextLabel: "Paragraph #2",
          kind: "paragraph",
        },
        {
          id: "s3",
          index: 2,
          sourceText:
            "Glossary rules ensure product names like Hibi remain untouched across every section.",
          translatedText: "",
          status: "pending",
          edited: false,
          error: null,
          contextLabel: "Paragraph #3",
          kind: "paragraph",
        },
        {
          id: "s4",
          index: 3,
          sourceText: "Quarterly Product Update",
          translatedText: "",
          status: "pending",
          edited: false,
          error: null,
          contextLabel: "Paragraph #4",
          kind: "paragraph",
        },
      ],
    };
    const bytes = await buildDocxFromSegments(sampleDoc, false);
    return { fileName: "relatorio_q4_demo.docx", bytes };
  }

  // Real 3-page binary PDF sample with vector header, two-column technical layout, and summary card
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const samplePdf = await PDFDocument.create();
  samplePdf.setTitle("guia_usuario_demo.pdf");
  samplePdf.setCreator("Hibi Multi-Page Sample Builder");
  const helv = await samplePdf.embedFont(StandardFonts.Helvetica);
  const helvBold = await samplePdf.embedFont(StandardFonts.HelveticaBold);

  const page1 = samplePdf.addPage([595.28, 841.89]);
  page1.drawRectangle({
    x: 0,
    y: 826,
    width: 595.28,
    height: 16,
    color: rgb(0.24, 0.42, 0.88),
  });
  page1.drawRectangle({
    x: 46,
    y: 592,
    width: 503,
    height: 92,
    borderColor: rgb(0.76, 0.82, 0.94),
    borderWidth: 1.2,
    color: rgb(1, 1, 1),
  });

  page1.drawText("Hibi Document Translation Guide", {
    x: 52,
    y: 774,
    size: 18,
    font: helvBold,
    color: rgb(0.08, 0.11, 0.2),
  });
  page1.drawLine({
    start: { x: 52, y: 760 },
    end: { x: 543, y: 760 },
    thickness: 0.9,
    color: rgb(0.84, 0.87, 0.93),
  });
  page1.drawText(
    "This multi-page PDF demonstrates layout-aware reconstruction that preserves",
    { x: 52, y: 730, size: 11, font: helv, color: rgb(0.14, 0.17, 0.24) }
  );
  page1.drawText(
    "vector graphics, borders, and paragraph geometry across every page.",
    { x: 52, y: 714, size: 11, font: helv, color: rgb(0.14, 0.17, 0.24) }
  );
  page1.drawText(
    "Translate this guide into Japanese, Arabic, Russian, or Portuguese without",
    { x: 58, y: 654, size: 10.5, font: helv, color: rgb(0.16, 0.2, 0.28) }
  );
  page1.drawText(
    "losing boxes, dividers, or non-Latin characters in the exported PDF.",
    { x: 58, y: 638, size: 10.5, font: helv, color: rgb(0.16, 0.2, 0.28) }
  );
  page1.drawText(
    "Navigate between pages or filter a custom page range before translating.",
    { x: 52, y: 556, size: 10.5, font: helv, color: rgb(0.18, 0.21, 0.28) }
  );

  const page2 = samplePdf.addPage([595.28, 841.89]);
  page2.drawRectangle({
    x: 0,
    y: 834,
    width: 595.28,
    height: 8,
    color: rgb(0.24, 0.42, 0.88),
  });
  page2.drawText("Multi-Column Layout & Selective Ranges", {
    x: 52,
    y: 786,
    size: 16,
    font: helvBold,
    color: rgb(0.08, 0.11, 0.2),
  });
  page2.drawLine({
    start: { x: 298, y: 748 },
    end: { x: 298, y: 580 },
    thickness: 0.75,
    color: rgb(0.86, 0.89, 0.94),
  });
  page2.drawText("Column Detection", {
    x: 52,
    y: 740,
    size: 12.5,
    font: helvBold,
    color: rgb(0.12, 0.16, 0.26),
  });
  page2.drawText("Hibi detects independent columns", {
    x: 52,
    y: 716,
    size: 10.5,
    font: helv,
    color: rgb(0.16, 0.2, 0.28),
  });
  page2.drawText("so reading order stays natural", {
    x: 52,
    y: 700,
    size: 10.5,
    font: helv,
    color: rgb(0.16, 0.2, 0.28),
  });
  page2.drawText("instead of merging across rows.", {
    x: 52,
    y: 684,
    size: 10.5,
    font: helv,
    color: rgb(0.16, 0.2, 0.28),
  });
  page2.drawText("Page-Range Export", {
    x: 318,
    y: 740,
    size: 12.5,
    font: helvBold,
    color: rgb(0.12, 0.16, 0.26),
  });
  page2.drawText("Specify ranges like 1-2 or 1, 3", {
    x: 318,
    y: 716,
    size: 10.5,
    font: helv,
    color: rgb(0.16, 0.2, 0.28),
  });
  page2.drawText("to translate and export only the", {
    x: 318,
    y: 700,
    size: 10.5,
    font: helv,
    color: rgb(0.16, 0.2, 0.28),
  });
  page2.drawText("exact pages your team needs.", {
    x: 318,
    y: 684,
    size: 10.5,
    font: helv,
    color: rgb(0.16, 0.2, 0.28),
  });

  const page3 = samplePdf.addPage([595.28, 841.89]);
  page3.drawRectangle({
    x: 0,
    y: 834,
    width: 595.28,
    height: 8,
    color: rgb(0.24, 0.42, 0.88),
  });
  page3.drawRectangle({
    x: 46,
    y: 642,
    width: 503,
    height: 88,
    borderColor: rgb(0.76, 0.82, 0.94),
    borderWidth: 1.1,
    color: rgb(0.98, 0.99, 1),
  });
  page3.drawText("Review, Bilingual Interleave & OCR Bridge", {
    x: 52,
    y: 780,
    size: 16,
    font: helvBold,
    color: rgb(0.08, 0.11, 0.2),
  });
  page3.drawText(
    "In bilingual preserve-layout mode, each original page is paired right before",
    { x: 58, y: 702, size: 10.5, font: helv, color: rgb(0.16, 0.2, 0.28) }
  );
  page3.drawText(
    "its reconstructed translation so reviewers can compare graphics and text.",
    { x: 58, y: 686, size: 10.5, font: helv, color: rgb(0.16, 0.2, 0.28) }
  );
  page3.drawText(
    "Scanned pages without a text layer can be sent straight to Vision OCR.",
    { x: 52, y: 604, size: 10.5, font: helv, color: rgb(0.18, 0.21, 0.28) }
  );

  const sampleBytes = await samplePdf.save();
  return { fileName: "guia_usuario_demo.pdf", bytes: new Uint8Array(sampleBytes) };
}
