import type { AiServiceConfig } from "@/types/ai";
import type { Options } from "@/types/hibi";
import { translateNow } from "@/lib/i18n/i18nEngine";

export interface NormalizedBbox {
  /** Left coordinate in normalized image space [0..1]. */
  x: number;
  /** Top coordinate in normalized image space [0..1]. */
  y: number;
  /** Width in normalized image space [0..1]. */
  w: number;
  /** Height in normalized image space [0..1]. */
  h: number;
}

export interface OcrWordBox {
  id: string;
  text: string;
  bbox: NormalizedBbox;
  confidence: number;
}

export interface OcrLineBox {
  id: string;
  lineIndex: number;
  text: string;
  bbox: NormalizedBbox;
  confidence: number;
  words: OcrWordBox[];
  /** Start character offset in the synchronized editable document text. */
  textStart: number;
  /** Exclusive end character offset in the synchronized editable document text. */
  textEnd: number;
}

export type OcrEngineKind =
  | "winrt"
  | "macos-vision"
  | "linux-tesseract"
  | "tesseract-wasm"
  | "google-lens"
  | "ai-vision"
  | "ocr-space"
  | "google-vision"
  | "azure-vision"
  | "mistral-ocr"
  | "ui-fixture";

export type OcrGeometrySource = "real" | "estimated" | "synthetic";

export interface OcrStructuredResult {
  text: string;
  lines: OcrLineBox[];
  providerId: string;
  providerLabel: string;
  languageCode: string;
  imageWidth: number;
  imageHeight: number;
  elapsedMs: number;
  engineKind: OcrEngineKind;
  /** Provenance of bounding-box geometry: pixel-accurate ("real"), VLM JSON ("estimated"), or proportional fallback ("synthetic"). */
  geometrySource?: OcrGeometrySource;
}

/**
 * Resolves the effective geometry provenance of an OCR structured result,
 * remaining backwards-compatible with payloads that predate `geometrySource`.
 */
export function resolveOcrGeometrySource(
  result: Pick<OcrStructuredResult, "geometrySource" | "lines"> | null | undefined
): OcrGeometrySource {
  if (!result) return "real";
  if (
    result.geometrySource === "real" ||
    result.geometrySource === "estimated" ||
    result.geometrySource === "synthetic"
  ) {
    return result.geometrySource;
  }
  if (result.lines.length === 0) return "real";
  if (result.lines.every((ln) => ln.id.startsWith("synth-line-") || ln.id.startsWith("native-line-"))) {
    return "synthetic";
  }
  if (result.lines.every((ln) => ln.id.startsWith("llm-line-"))) {
    return "estimated";
  }
  return "real";
}

export interface OcrWorkspaceSession {
  id: string;
  imageDataUrl: string;
  mimeType: string;
  imageWidth: number;
  imageHeight: number;
  ocrLangId: number;
  providerId: string;
  sourceKind: "capture" | "upload" | "paste" | "sample";
  fileName?: string;
  sampleId?: string;
  initialResult?: OcrStructuredResult | null;
}

export interface OcrProviderOption {
  id: string;
  label: string;
  kind: "native" | "google-lens" | "ocr-space-default" | "byok";
  serviceId?: string;
  formatLabel?: string;
}

export type ZoomMode = "fit" | "actual" | "custom";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4.0;
export const ZOOM_PRESETS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
export const OCR_MAX_IMAGE_BASE64_CHARS = 16_000_000;

/* -------------------------------------------------------------------------- */
/*  1. Zoom / Fit / Actual Viewport Math                                      */
/* -------------------------------------------------------------------------- */

export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, scale)) * 1000) / 1000;
}

export function computeViewportFitZoom(
  viewportWidth: number,
  viewportHeight: number,
  imageWidth: number,
  imageHeight: number,
  padding = 32
): number {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return 1;
  }
  const availW = Math.max(80, viewportWidth - padding * 2);
  const availH = Math.max(80, viewportHeight - padding * 2);
  const fit = Math.min(availW / imageWidth, availH / imageHeight);
  // Do not over-upscale tiny crops past 200% on initial fit so text stays crisp
  return clampZoom(Math.min(2, fit));
}

export function stepZoom(currentScale: number, direction: "in" | "out"): number {
  const cur = clampZoom(currentScale);
  if (direction === "in") {
    const next = ZOOM_PRESETS.find((z) => z > cur + 0.02);
    return clampZoom(next ?? cur * 1.25);
  }
  for (let i = ZOOM_PRESETS.length - 1; i >= 0; i--) {
    if (ZOOM_PRESETS[i] < cur - 0.02) {
      return clampZoom(ZOOM_PRESETS[i]);
    }
  }
  return clampZoom(cur / 1.25);
}

/**
 * Computes new pan offsets so the image point under (pointerX, pointerY)
 * relative to viewport center remains stationary while zooming.
 */
export function computeZoomAroundPoint(
  currentZoom: number,
  nextZoom: number,
  panX: number,
  panY: number,
  pointerOffsetX: number,
  pointerOffsetY: number
): { panX: number; panY: number } {
  const safeCur = Math.max(MIN_ZOOM, currentZoom);
  const safeNext = clampZoom(nextZoom);
  const ratio = safeNext / safeCur;
  return {
    panX: Math.round((pointerOffsetX - (pointerOffsetX - panX) * ratio) * 100) / 100,
    panY: Math.round((pointerOffsetY - (pointerOffsetY - panY) * ratio) * 100) / 100,
  };
}

export function clampBbox(raw: Partial<NormalizedBbox>): NormalizedBbox {
  const x = Math.max(0, Math.min(0.995, Number.isFinite(raw.x) ? Number(raw.x) : 0));
  const y = Math.max(0, Math.min(0.995, Number.isFinite(raw.y) ? Number(raw.y) : 0));
  const maxW = Math.max(0.005, 1 - x);
  const maxH = Math.max(0.005, 1 - y);
  const w = Math.max(0.005, Math.min(maxW, Number.isFinite(raw.w) ? Number(raw.w) : 0.05));
  const h = Math.max(0.005, Math.min(maxH, Number.isFinite(raw.h) ? Number(raw.h) : 0.03));
  return {
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000,
    w: Math.round(w * 10000) / 10000,
    h: Math.round(h * 10000) / 10000,
  };
}

/* -------------------------------------------------------------------------- */
/*  2. Bidirectional Box <-> Editable Text Synchronization                    */
/* -------------------------------------------------------------------------- */

export interface RawOcrLineInput {
  id?: string;
  text: string;
  bbox: NormalizedBbox;
  confidence?: number;
  words?: OcrWordBox[];
}

export function buildDocumentFromLines(
  rawLines: RawOcrLineInput[]
): { text: string; lines: OcrLineBox[] } {
  const cleaned = rawLines
    .map((item, idx) => ({
      id: item.id?.trim() || `ocr-line-${idx + 1}`,
      text: item.text.replace(/\r\n?/g, " ").trim(),
      bbox: clampBbox(item.bbox),
      confidence:
        typeof item.confidence === "number" &&
        Number.isFinite(item.confidence) &&
        item.confidence > 0
          ? Math.max(0, Math.min(1, item.confidence))
          : 0,
      words: Array.isArray(item.words) ? item.words : [],
    }))
    .filter((item) => item.text.length > 0);

  let cursor = 0;
  const lines: OcrLineBox[] = [];
  const parts: string[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const item = cleaned[i];
    const start = cursor;
    const end = start + item.text.length;
    lines.push({
      id: item.id,
      lineIndex: i,
      text: item.text,
      bbox: item.bbox,
      confidence: item.confidence,
      words: item.words,
      textStart: start,
      textEnd: end,
    });
    parts.push(item.text);
    cursor = end + 1; // +1 for "\n"
  }

  return { text: parts.join("\n"), lines };
}

/**
 * Re-synchronizes editable textarea contents back onto OCR line boxes so
 * clicking a box or moving the caret stays aligned even after manual edits.
 */
export function syncEditedTextToLines(
  editedText: string,
  existingLines: OcrLineBox[]
): OcrLineBox[] {
  if (existingLines.length === 0) return [];
  const normalized = editedText.replace(/\r\n?/g, "\n");
  const rawSegments = normalized.split("\n");
  const next: OcrLineBox[] = [];
  let cursor = 0;

  for (let i = 0; i < existingLines.length; i++) {
    const base = existingLines[i];
    const seg = rawSegments[i];
    if (seg === undefined) {
      // User deleted trailing lines (e.g. joined lines) — anchor to end of text
      const endPos = normalized.length;
      next.push({
        ...base,
        lineIndex: i,
        textStart: endPos,
        textEnd: endPos,
      });
      continue;
    }

    const start = cursor;
    const end = start + seg.length;
    next.push({
      ...base,
      lineIndex: i,
      text: seg,
      textStart: start,
      textEnd: end,
    });
    cursor = end + 1;
  }

  return next;
}

export function findLineAtCaret(lines: OcrLineBox[], caretOffset: number): OcrLineBox | null {
  if (lines.length === 0) return null;
  const safeOffset = Math.max(0, caretOffset);

  for (const line of lines) {
    if (line.textEnd > line.textStart && safeOffset >= line.textStart && safeOffset <= line.textEnd) {
      return line;
    }
  }

  // Fallback for blank lines or cursor right after last line
  let closest: OcrLineBox | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line.textEnd === line.textStart && line.text.length === 0) continue;
    const dist =
      safeOffset < line.textStart
        ? line.textStart - safeOffset
        : Math.max(0, safeOffset - line.textEnd);
    if (dist < bestDist) {
      bestDist = dist;
      closest = line;
    }
  }
  return closest;
}

export function getSelectedBlocksText(
  lines: OcrLineBox[],
  selectedLineIds: ReadonlySet<string>,
  fullEditedText: string
): string {
  if (selectedLineIds.size === 0) return fullEditedText.trim();
  const picked = lines
    .filter((ln) => selectedLineIds.has(ln.id) && ln.text.trim().length > 0)
    .sort((a, b) => a.lineIndex - b.lineIndex)
    .map((ln) => ln.text.trim());
  return picked.length > 0 ? picked.join("\n") : fullEditedText.trim();
}

export function joinLinesPreservingParagraphs(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  return normalized
    .split(/\n{2,}/)
    .map((paragraph) => {
      const lines = paragraph
        .split("\n")
        .map((ln) => ln.trim())
        .filter(Boolean);
      let joined = "";
      for (const ln of lines) {
        if (!joined) {
          joined = ln;
        } else if (/[A-Za-zÀ-ÿ]-$/.test(joined) && /^[a-zà-ÿ]/.test(ln)) {
          joined = joined.slice(0, -1) + ln;
        } else {
          joined = `${joined} ${ln}`;
        }
      }
      return joined;
    })
    .filter(Boolean)
    .join("\n\n");
}

export function computeAverageConfidence(
  lines: OcrLineBox[],
  geometrySource?: OcrGeometrySource
): number | null {
  if (geometrySource === "synthetic" || lines.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (const ln of lines) {
    if (Number.isFinite(ln.confidence) && ln.confidence > 0) {
      sum += ln.confidence;
      count++;
    }
  }
  if (count === 0) return null;
  return Math.round((sum / count) * 100);
}

/* -------------------------------------------------------------------------- */
/*  3. Provider Catalog Helpers                                               */
/* -------------------------------------------------------------------------- */

export function buildOcrProviderOptions(
  options: Options | null,
  nativeLabel?: string
): OcrProviderOption[] {
  const list: OcrProviderOption[] = [
    {
      id: "native",
      label: nativeLabel?.trim() || "Local (WinRT / Vision / Tesseract)",
      kind: "native",
      formatLabel: "Offline",
    },
    {
      id: "google-lens",
      label: "Google Lens (Chromium)",
      kind: "google-lens",
      formatLabel: "Proto",
    },
  ];

  const aiServices: AiServiceConfig[] = options?.AiServices?.services ?? [];
  const ocrAiServices = aiServices.filter((s) => s.capability === "ocr");
  for (const svc of ocrAiServices) {
    list.push({
      id: `byok:${svc.id}`,
      label: svc.name || svc.model || svc.apiFormat,
      kind: "byok",
      serviceId: svc.id,
      formatLabel: svc.apiFormat,
    });
  }

  list.push({
    id: "ocr-space-default",
    label: translateNow("ocr_ws.provider_ocr_space_default", undefined, "OCR.Space (Default)"),
    kind: "ocr-space-default",
    formatLabel: "REST",
  });

  return list;
}

export function resolveInitialOcrProviderId(options: Options | null): string {
  const activeId = options?.AiServices?.activeOcrServiceId;
  if (activeId) {
    const exists = (options?.AiServices?.services ?? []).some(
      (s) => s.id === activeId && s.capability === "ocr" && s.enabled
    );
    if (exists) return `byok:${activeId}`;
  }
  return "native";
}

/* -------------------------------------------------------------------------- */
/*  4. Structured OCR Response Parsers (All Providers)                        */
/* -------------------------------------------------------------------------- */

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export interface ParsedOcrGeometry {
  text: string;
  lines: OcrLineBox[];
  geometrySource: OcrGeometrySource;
}

export function synthesizeLineBoxesFromPlainText(text: string): ParsedOcrGeometry {
  const rawLines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((ln) => ln.trim())
    .filter(Boolean);
  if (rawLines.length === 0) return { text: "", lines: [], geometrySource: "synthetic" };

  const topPad = 0.07;
  const bottomPad = 0.07;
  const usableH = Math.max(0.2, 1 - topPad - bottomPad);
  const slotH = usableH / rawLines.length;
  const boxH = Math.min(0.11, Math.max(0.032, slotH * 0.72));
  const maxChars = Math.max(12, ...rawLines.map((l) => l.length));

  const inputs: RawOcrLineInput[] = rawLines.map((lineText, idx) => {
    const widthRatio = Math.max(0.22, Math.min(0.88, (lineText.length / maxChars) * 0.86));
    return {
      id: `synth-line-${idx + 1}`,
      text: lineText,
      bbox: clampBbox({
        x: 0.06,
        y: topPad + idx * slotH + (slotH - boxH) * 0.25,
        w: widthRatio,
        h: boxH,
      }),
      confidence: 0,
    };
  });

  return { ...buildDocumentFromLines(inputs), geometrySource: "synthetic" };
}

/**
 * Parses Google Cloud Vision `DOCUMENT_TEXT_DETECTION` response into
 * real normalized per-line bounding boxes.
 */
export function parseGoogleVisionBoxes(
  json: unknown,
  imageWidth: number,
  imageHeight: number
): ParsedOcrGeometry {
  const root = asRecord(json);
  const responses = Array.isArray(root?.responses) ? root.responses : [];
  const first = asRecord(responses[0]);
  const full = asRecord(first?.fullTextAnnotation);
  const pages = Array.isArray(full?.pages) ? full.pages : [];
  const fallbackText =
    typeof full?.text === "string"
      ? full.text
      : typeof asRecord(Array.isArray(first?.textAnnotations) ? first.textAnnotations[0] : null)
            ?.description === "string"
        ? String(
            asRecord(Array.isArray(first?.textAnnotations) ? first.textAnnotations[0] : null)
              ?.description ?? ""
          )
        : "";

  const firstPage = asRecord(pages[0]);
  const pageW = Math.max(1, Number(firstPage?.width ?? imageWidth) || 1000);
  const pageH = Math.max(1, Number(firstPage?.height ?? imageHeight) || 1000);

  const rawLines: RawOcrLineInput[] = [];
  const blocks = Array.isArray(firstPage?.blocks) ? firstPage.blocks : [];

  for (const blockUnknown of blocks) {
    const block = asRecord(blockUnknown);
    const paragraphs = Array.isArray(block?.paragraphs) ? block.paragraphs : [];
    for (const paraUnknown of paragraphs) {
      const para = asRecord(paraUnknown);
      const words = Array.isArray(para?.words) ? para.words : [];
      if (words.length === 0) continue;

      let lineWords: OcrWordBox[] = [];
      const flushLine = () => {
        if (lineWords.length === 0) return;
        const minX = Math.min(...lineWords.map((w) => w.bbox.x));
        const minY = Math.min(...lineWords.map((w) => w.bbox.y));
        const maxX = Math.max(...lineWords.map((w) => w.bbox.x + w.bbox.w));
        const maxY = Math.max(...lineWords.map((w) => w.bbox.y + w.bbox.h));
        const confWords = lineWords.filter((w) => w.confidence > 0);
        const avgConf =
          confWords.length > 0
            ? confWords.reduce((acc, w) => acc + w.confidence, 0) / confWords.length
            : 0;
        rawLines.push({
          id: `gv-line-${rawLines.length + 1}`,
          text: lineWords.map((w) => w.text).join(" "),
          bbox: clampBbox({ x: minX, y: minY, w: maxX - minX, h: maxY - minY }),
          confidence: avgConf,
          words: lineWords,
        });
        lineWords = [];
      };

      for (const wordUnknown of words) {
        const word = asRecord(wordUnknown);
        const symbols = Array.isArray(word?.symbols) ? word.symbols : [];
        let wordText = "";
        let endsLine = false;
        for (const symUnknown of symbols) {
          const sym = asRecord(symUnknown);
          if (typeof sym?.text === "string") wordText += sym.text;
          const prop = asRecord(sym?.property);
          const brk = asRecord(prop?.detectedBreak);
          const brkType = typeof brk?.type === "string" ? brk.type : "";
          if (brkType === "EOL_SURE_SPACE" || brkType === "LINE_BREAK") {
            endsLine = true;
          }
        }
        const poly = asRecord(word?.boundingBox);
        const verts = Array.isArray(poly?.vertices) ? poly.vertices : [];
        const xs = verts.map((v) => Number(asRecord(v)?.x ?? 0)).filter(Number.isFinite);
        const ys = verts.map((v) => Number(asRecord(v)?.y ?? 0)).filter(Number.isFinite);
        if (wordText.trim() && xs.length > 0 && ys.length > 0) {
          const x0 = Math.min(...xs) / pageW;
          const y0 = Math.min(...ys) / pageH;
          const x1 = Math.max(...xs) / pageW;
          const y1 = Math.max(...ys) / pageH;
          lineWords.push({
            id: `gv-w-${rawLines.length}-${lineWords.length}`,
            text: wordText.trim(),
            bbox: clampBbox({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }),
            confidence:
              typeof word?.confidence === "number" && word.confidence > 0
                ? word.confidence
                : 0,
          });
        }
        if (endsLine) flushLine();
      }
      flushLine();
    }
  }

  if (rawLines.length > 0) {
    return { ...buildDocumentFromLines(rawLines), geometrySource: "real" };
  }
  return synthesizeLineBoxesFromPlainText(fallbackText);
}

/**
 * Parses Azure AI Vision Image Analysis `readResult.blocks[].lines[]`.
 */
export function parseAzureVisionBoxes(
  json: unknown,
  imageWidth: number,
  imageHeight: number
): ParsedOcrGeometry {
  const root = asRecord(json);
  const meta = asRecord(root?.metadata);
  const imgW = Math.max(1, Number(meta?.width ?? imageWidth) || 1000);
  const imgH = Math.max(1, Number(meta?.height ?? imageHeight) || 1000);
  const readResult = asRecord(root?.readResult);
  const blocks = Array.isArray(readResult?.blocks) ? readResult.blocks : [];

  const rawLines: RawOcrLineInput[] = [];
  for (const blockUnknown of blocks) {
    const block = asRecord(blockUnknown);
    const lines = Array.isArray(block?.lines) ? block.lines : [];
    for (const lnUnknown of lines) {
      const ln = asRecord(lnUnknown);
      const text = typeof ln?.text === "string" ? ln.text.trim() : "";
      if (!text) continue;
      const poly = Array.isArray(ln?.boundingPolygon) ? ln.boundingPolygon : [];
      const xs = poly.map((p) => Number(asRecord(p)?.x ?? 0)).filter(Number.isFinite);
      const ys = poly.map((p) => Number(asRecord(p)?.y ?? 0)).filter(Number.isFinite);
      if (xs.length === 0 || ys.length === 0) continue;

      const x0 = Math.min(...xs) / imgW;
      const y0 = Math.min(...ys) / imgH;
      const x1 = Math.max(...xs) / imgW;
      const y1 = Math.max(...ys) / imgH;

      const wordsRaw = Array.isArray(ln?.words) ? ln.words : [];
      const words: OcrWordBox[] = [];
      let confSum = 0;
      let confCount = 0;
      for (const wUnknown of wordsRaw) {
        const wRec = asRecord(wUnknown);
        const wText = typeof wRec?.text === "string" ? wRec.text.trim() : "";
        const wConf =
          typeof wRec?.confidence === "number" && wRec.confidence > 0
            ? wRec.confidence
            : 0;
        if (wConf > 0) {
          confSum += wConf;
          confCount++;
        }
        const wPoly = Array.isArray(wRec?.boundingPolygon) ? wRec.boundingPolygon : [];
        const wxs = wPoly.map((p) => Number(asRecord(p)?.x ?? 0)).filter(Number.isFinite);
        const wys = wPoly.map((p) => Number(asRecord(p)?.y ?? 0)).filter(Number.isFinite);
        if (wText && wxs.length > 0 && wys.length > 0) {
          words.push({
            id: `az-w-${rawLines.length}-${words.length}`,
            text: wText,
            bbox: clampBbox({
              x: Math.min(...wxs) / imgW,
              y: Math.min(...wys) / imgH,
              w: (Math.max(...wxs) - Math.min(...wxs)) / imgW,
              h: (Math.max(...wys) - Math.min(...wys)) / imgH,
            }),
            confidence: wConf,
          });
        }
      }

      rawLines.push({
        id: `az-line-${rawLines.length + 1}`,
        text,
        bbox: clampBbox({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }),
        confidence: confCount > 0 ? confSum / confCount : 0,
        words,
      });
    }
  }

  return { ...buildDocumentFromLines(rawLines), geometrySource: "real" };
}

/**
 * Parses OCR.Space `ParsedResults[].TextOverlay.Lines[]` (when `isOverlayRequired=true`).
 */
export function parseOcrSpaceOverlayBoxes(
  json: unknown,
  imageWidth: number,
  imageHeight: number
): ParsedOcrGeometry {
  const root = asRecord(json);
  const parsedResults = Array.isArray(root?.ParsedResults) ? root.ParsedResults : [];
  const imgW = Math.max(1, imageWidth || 1000);
  const imgH = Math.max(1, imageHeight || 1000);

  const rawLines: RawOcrLineInput[] = [];
  const fallbackParts: string[] = [];

  for (const resUnknown of parsedResults) {
    const res = asRecord(resUnknown);
    if (typeof res?.ParsedText === "string" && res.ParsedText.trim()) {
      fallbackParts.push(res.ParsedText.trim());
    }
    const overlay = asRecord(res?.TextOverlay);
    const lines = Array.isArray(overlay?.Lines) ? overlay.Lines : [];
    for (const lnUnknown of lines) {
      const ln = asRecord(lnUnknown);
      const lineText = typeof ln?.LineText === "string" ? ln.LineText.trim() : "";
      const wordsArr = Array.isArray(ln?.Words) ? ln.Words : [];
      const words: OcrWordBox[] = [];
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = 0;
      let maxY = 0;

      for (const wUnknown of wordsArr) {
        const wRec = asRecord(wUnknown);
        const wt = typeof wRec?.WordText === "string" ? wRec.WordText.trim() : "";
        const left = Number(wRec?.Left ?? 0);
        const top = Number(wRec?.Top ?? 0);
        const width = Number(wRec?.Width ?? 0);
        const height = Number(wRec?.Height ?? 0);
        if (!wt || width <= 0 || height <= 0) continue;

        minX = Math.min(minX, left);
        minY = Math.min(minY, top);
        maxX = Math.max(maxX, left + width);
        maxY = Math.max(maxY, top + height);

        words.push({
          id: `os-w-${rawLines.length}-${words.length}`,
          text: wt,
          bbox: clampBbox({
            x: left / imgW,
            y: top / imgH,
            w: width / imgW,
            h: height / imgH,
          }),
          confidence: 0,
        });
      }

      if (lineText && Number.isFinite(minX) && maxX > minX && maxY > minY) {
        rawLines.push({
          id: `os-line-${rawLines.length + 1}`,
          text: lineText,
          bbox: clampBbox({
            x: minX / imgW,
            y: minY / imgH,
            w: (maxX - minX) / imgW,
            h: (maxY - minY) / imgH,
          }),
          confidence: 0,
          words,
        });
      }
    }
  }

  if (rawLines.length > 0) {
    return { ...buildDocumentFromLines(rawLines), geometrySource: "real" };
  }
  return synthesizeLineBoxesFromPlainText(fallbackParts.join("\n"));
}

/**
 * Parses Windows WinRT structured JSON payload emitted by `services_extra.rs`.
 */
export function parseWinRtOcrJson(json: unknown): ParsedOcrGeometry & {
  imageWidth: number;
  imageHeight: number;
} {
  const root = asRecord(json);
  const imgW = Math.max(1, Number(root?.width ?? 1000) || 1000);
  const imgH = Math.max(1, Number(root?.height ?? 1000) || 1000);
  const rawArr = Array.isArray(root?.lines) ? root.lines : [];
  const rawLines: RawOcrLineInput[] = [];

  for (const itemUnknown of rawArr) {
    const item = asRecord(itemUnknown);
    const text = typeof item?.text === "string" ? item.text.trim() : "";
    if (!text) continue;
    const x = Number(item?.x ?? 0);
    const y = Number(item?.y ?? 0);
    const w = Number(item?.w ?? 0);
    const h = Number(item?.h ?? 0);
    // Accept either pixel coordinates (>1) or already-normalized coordinates (<=1)
    const isNorm = x <= 1 && y <= 1 && w <= 1 && h <= 1;
    const bbox = clampBbox(
      isNorm
        ? { x, y, w, h }
        : { x: x / imgW, y: y / imgH, w: w / imgW, h: h / imgH }
    );
    const wordsRaw = Array.isArray(item?.words) ? item.words : [];
    const words: OcrWordBox[] = [];
    for (const wUnknown of wordsRaw) {
      const wr = asRecord(wUnknown);
      const wt = typeof wr?.text === "string" ? wr.text.trim() : "";
      if (!wt) continue;
      const wx = Number(wr?.x ?? 0);
      const wy = Number(wr?.y ?? 0);
      const ww = Number(wr?.w ?? 0);
      const wh = Number(wr?.h ?? 0);
      const wNorm = wx <= 1 && wy <= 1 && ww <= 1 && wh <= 1;
      words.push({
        id: `winrt-w-${rawLines.length}-${words.length}`,
        text: wt,
        bbox: clampBbox(
          wNorm
            ? { x: wx, y: wy, w: ww, h: wh }
            : { x: wx / imgW, y: wy / imgH, w: ww / imgW, h: wh / imgH }
        ),
        confidence: 0,
      });
    }
    rawLines.push({
      id: `winrt-line-${rawLines.length + 1}`,
      text,
      bbox,
      confidence: 0,
      words,
    });
  }

  const built = buildDocumentFromLines(rawLines);
  return { ...built, geometrySource: "real", imageWidth: imgW, imageHeight: imgH };
}

/**
 * Parses multimodal Vision LLM JSON output (`{ "lines": [{ "text": "...", "bbox": [x, y, w, h] }] }`
 * or Gemini's `box_2d: [ymin, xmin, ymax, xmax]`) in 0..1000 or 0..1 space,
 * marking grounded VLM coordinates as `"estimated"` and falling back to `"synthetic"` for plain text.
 */
export function parseMultimodalLlmOcrJson(rawText: string): ParsedOcrGeometry {
  const trimmed = rawText.trim();
  if (!trimmed) return { text: "", lines: [], geometrySource: "synthetic" };

  const cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const candidate = cleaned.slice(firstBrace, lastBrace + 1);
    try {
      const parsed = asRecord(JSON.parse(candidate));
      const arr = Array.isArray(parsed?.lines) ? parsed.lines : [];
      const rawLines: RawOcrLineInput[] = [];
      for (const entryUnknown of arr) {
        const entry = asRecord(entryUnknown);
        const text = typeof entry?.text === "string" ? entry.text.trim() : "";
        if (!text) continue;
        let bbox: NormalizedBbox | null = null;
        const bboxArr = Array.isArray(entry?.bbox) ? entry.bbox.map(Number) : [];
        if (bboxArr.length === 4 && bboxArr.every(Number.isFinite)) {
          const [a, b, c, d] = bboxArr;
          const scale = Math.max(a, b, c, d) > 1.05 ? 1000 : 1;
          bbox = clampBbox({
            x: a / scale,
            y: b / scale,
            w: c / scale,
            h: d / scale,
          });
        } else {
          // Support Gemini-style box_2d: [ymin, xmin, ymax, xmax] in 0..1000 or 0..1
          const box2d = Array.isArray(entry?.box_2d) ? entry.box_2d.map(Number) : [];
          if (box2d.length === 4 && box2d.every(Number.isFinite)) {
            const [yMin, xMin, yMax, xMax] = box2d;
            const scale = Math.max(yMin, xMin, yMax, xMax) > 1.05 ? 1000 : 1;
            const w = Math.max(0.005, (xMax - xMin) / scale);
            const h = Math.max(0.005, (yMax - yMin) / scale);
            bbox = clampBbox({
              x: xMin / scale,
              y: yMin / scale,
              w,
              h,
            });
          }
        }
        if (bbox) {
          const reportedConfidence =
            typeof entry?.confidence === "number" &&
            Number.isFinite(entry.confidence) &&
            entry.confidence > 0 &&
            entry.confidence <= 1
              ? entry.confidence
              : 0;
          rawLines.push({
            id: `llm-line-${rawLines.length + 1}`,
            text,
            bbox,
            confidence: reportedConfidence,
          });
        }
      }
      if (rawLines.length > 0) {
        return { ...buildDocumentFromLines(rawLines), geometrySource: "estimated" };
      }
    } catch {
      // Fall through cleanly to plain text line synthesis
    }
  }

  return synthesizeLineBoxesFromPlainText(cleaned);
}

/* -------------------------------------------------------------------------- */
/*  5. Offline Pixel Projection-Profile Text Line Detector                    */
/* -------------------------------------------------------------------------- */

/**
 * Pure grayscale projection-profile detector that finds actual horizontal
 * text-band bounding boxes on arbitrary uploaded/pasted images offline
 * (zero network dependencies, deterministic, sub-15ms on 1200px images).
 */
export function detectTextLineBoxesFromLuma(
  luma: Uint8Array,
  width: number,
  height: number
): NormalizedBbox[] {
  if (width < 16 || height < 16 || luma.length < width * height) return [];

  // Estimate border background luminance using top & bottom margin samples
  let bgSum = 0;
  let bgCount = 0;
  const sampleStep = Math.max(1, Math.floor(width / 40));
  for (let x = 0; x < width; x += sampleStep) {
    bgSum += luma[x];
    bgSum += luma[(height - 1) * width + x];
    bgCount += 2;
  }
  const bgLuma = bgCount > 0 ? bgSum / bgCount : 240;
  const contrastThreshold = 34;

  // Compute per-row foreground ink ratio and min/max X extent
  const rowCounts = new Uint32Array(height);
  const rowMinX = new Int32Array(height).fill(width);
  const rowMaxX = new Int32Array(height).fill(0);

  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    let count = 0;
    let minX = width;
    let maxX = 0;
    for (let x = 0; x < width; x++) {
      if (Math.abs(luma[rowStart + x] - bgLuma) >= contrastThreshold) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    rowCounts[y] = count;
    rowMinX[y] = minX;
    rowMaxX[y] = maxX;
  }

  // Group contiguous active rows into candidate text bands
  const minRowInk = Math.max(3, Math.floor(width * 0.012));
  const maxRowInk = Math.floor(width * 0.88);
  const minBandH = Math.max(6, Math.floor(height * 0.014));
  const maxGap = Math.max(2, Math.floor(height * 0.008));

  const bands: Array<{ y0: number; y1: number; x0: number; x1: number }> = [];
  let inBand = false;
  let gap = 0;
  let curY0 = 0;
  let curY1 = 0;
  let curX0 = width;
  let curX1 = 0;

  const commitBand = () => {
    const bh = curY1 - curY0 + 1;
    const bw = curX1 - curX0 + 1;
    if (bh >= minBandH && bw >= Math.max(12, width * 0.04) && bh <= height * 0.35) {
      bands.push({ y0: curY0, y1: curY1, x0: curX0, x1: curX1 });
    }
  };

  for (let y = 0; y < height; y++) {
    const active = rowCounts[y] >= minRowInk && rowCounts[y] <= maxRowInk;
    if (active) {
      if (!inBand) {
        inBand = true;
        curY0 = y;
        curY1 = y;
        curX0 = rowMinX[y];
        curX1 = rowMaxX[y];
        gap = 0;
      } else {
        curY1 = y;
        if (rowMinX[y] < curX0) curX0 = rowMinX[y];
        if (rowMaxX[y] > curX1) curX1 = rowMaxX[y];
        gap = 0;
      }
    } else if (inBand) {
      gap++;
      if (gap > maxGap) {
        commitBand();
        inBand = false;
      }
    }
  }
  if (inBand) commitBand();

  const padX = Math.max(3, Math.round(width * 0.006));
  const padY = Math.max(2, Math.round(height * 0.006));

  return bands.slice(0, 48).map((b) =>
    clampBbox({
      x: Math.max(0, b.x0 - padX) / width,
      y: Math.max(0, b.y0 - padY) / height,
      w: Math.min(width, b.x1 - b.x0 + padX * 2) / width,
      h: Math.min(height, b.y1 - b.y0 + padY * 2) / height,
    })
  );
}
