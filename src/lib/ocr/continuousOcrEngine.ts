export interface NormalizedRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PhysicalRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FrameDiffMetrics {
  meanAbsDiff: number;
  changedCellRatio: number;
  changed: boolean;
}

export type DiffSensitivity = "high" | "balanced" | "low";
export type ContinuousDisplayMode = "subtitle-bar" | "overlay" | "compact";
export type ContinuousPreprocessMode = "auto" | "none" | "invert";
export type ContinuousFontSize = "sm" | "md" | "lg";
export type ContinuousPipelinePhase =
  | "idle"
  | "watching"
  | "settling"
  | "recognizing"
  | "translating"
  | "paused"
  | "error";

export interface ContinuousCaptionEntry {
  id: string;
  timestamp: string;
  sourceText: string;
  translatedText: string;
  diffScore: number;
  latencyMs: number;
  cached?: boolean;
  providerLabel?: string;
}

export interface ContinuousOcrSettings {
  intervalMs: number;
  sensitivity: DiffSensitivity;
  displayMode: ContinuousDisplayMode;
  preprocessMode: ContinuousPreprocessMode;
  fontSize: ContinuousFontSize;
  overlayOpacity: number;
  showSourceText: boolean;
  autoCopy: boolean;
  stabilityWindowMs: number;
}

export const CONTINUOUS_OCR_SETTINGS_KEY = "hibi:continuous-ocr:settings:v2";

export const CONTINUOUS_INTERVAL_OPTIONS = [350, 600, 1000, 1500, 2500] as const;

export const DEFAULT_CONTINUOUS_OCR_SETTINGS: ContinuousOcrSettings = {
  intervalMs: 600,
  sensitivity: "balanced",
  displayMode: "subtitle-bar",
  preprocessMode: "auto",
  fontSize: "md",
  overlayOpacity: 0.9,
  showSourceText: true,
  autoCopy: false,
  stabilityWindowMs: 180,
};

export interface SensitivityThresholds {
  meanDiffThreshold: number;
  cellDeltaCutoff: number;
  minChangedCellRatio: number;
}

export function getSensitivityThresholds(sensitivity: DiffSensitivity): SensitivityThresholds {
  switch (sensitivity) {
    case "high":
      return {
        meanDiffThreshold: 0.012,
        cellDeltaCutoff: 9,
        minChangedCellRatio: 0.018,
      };
    case "low":
      return {
        meanDiffThreshold: 0.045,
        cellDeltaCutoff: 20,
        minChangedCellRatio: 0.065,
      };
    case "balanced":
    default:
      return {
        meanDiffThreshold: 0.022,
        cellDeltaCutoff: 14,
        minChangedCellRatio: 0.032,
      };
  }
}

const MIN_REGION_W = 0.04;
const MIN_REGION_H = 0.04;

export function clampNormalizedRegion(region: NormalizedRegion): NormalizedRegion {
  const width = Math.min(1, Math.max(MIN_REGION_W, Number.isFinite(region.width) ? region.width : 0.5));
  const height = Math.min(1, Math.max(MIN_REGION_H, Number.isFinite(region.height) ? region.height : 0.22));
  const x = Math.min(1 - width, Math.max(0, Number.isFinite(region.x) ? region.x : 0));
  const y = Math.min(1 - height, Math.max(0, Number.isFinite(region.y) ? region.y : 0));
  return {
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000,
    width: Math.round(width * 10000) / 10000,
    height: Math.round(height * 10000) / 10000,
  };
}

export type ResizeHandleDir = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export function applyNormalizedResizeHandle(
  orig: NormalizedRegion,
  dir: ResizeHandleDir,
  dx: number,
  dy: number
): NormalizedRegion {
  let left = orig.x;
  let top = orig.y;
  let right = orig.x + orig.width;
  let bottom = orig.y + orig.height;

  if (dir.includes("w")) left += dx;
  if (dir.includes("e")) right += dx;
  if (dir.includes("n")) top += dy;
  if (dir.includes("s")) bottom += dy;

  if (right - left < MIN_REGION_W) {
    if (dir.includes("w")) left = right - MIN_REGION_W;
    else right = left + MIN_REGION_W;
  }
  if (bottom - top < MIN_REGION_H) {
    if (dir.includes("n")) top = bottom - MIN_REGION_H;
    else bottom = top + MIN_REGION_H;
  }

  left = Math.max(0, Math.min(1 - MIN_REGION_W, left));
  top = Math.max(0, Math.min(1 - MIN_REGION_H, top));
  right = Math.max(left + MIN_REGION_W, Math.min(1, right));
  bottom = Math.max(top + MIN_REGION_H, Math.min(1, bottom));

  return clampNormalizedRegion({
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  });
}

export function normalizedToPixelCrop(
  region: NormalizedRegion,
  mediaWidth: number,
  mediaHeight: number
): PhysicalRegion {
  const safeW = Math.max(1, Math.round(mediaWidth));
  const safeH = Math.max(1, Math.round(mediaHeight));
  const clamped = clampNormalizedRegion(region);
  const x = Math.max(0, Math.min(safeW - 1, Math.round(clamped.x * safeW)));
  const y = Math.max(0, Math.min(safeH - 1, Math.round(clamped.y * safeH)));
  const width = Math.max(8, Math.min(safeW - x, Math.round(clamped.width * safeW)));
  const height = Math.max(8, Math.min(safeH - y, Math.round(clamped.height * safeH)));
  return { x, y, width, height };
}

/**
 * Downsamples an RGBA buffer into a compact 32x16 Rec. 709 integer luma grid
 * for sub-millisecond perceptual change detection.
 */
export function computeDownsampledLumaGrid(
  rgba: Uint8ClampedArray | Uint8Array,
  srcWidth: number,
  srcHeight: number,
  gridW = 32,
  gridH = 16
): Uint8Array {
  const out = new Uint8Array(gridW * gridH);
  if (srcWidth <= 0 || srcHeight <= 0 || rgba.length < srcWidth * srcHeight * 4) {
    return out;
  }

  for (let gy = 0; gy < gridH; gy += 1) {
    const sy = Math.min(srcHeight - 1, Math.floor(((gy + 0.5) / gridH) * srcHeight));
    for (let gx = 0; gx < gridW; gx += 1) {
      const sx = Math.min(srcWidth - 1, Math.floor(((gx + 0.5) / gridW) * srcWidth));
      const idx = (sy * srcWidth + sx) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      // Rec. 709 integer luma approximation
      out[gy * gridW + gx] = (54 * r + 183 * g + 19 * b) >> 8;
    }
  }
  return out;
}

export function computeLumaDiffScore(
  prevGrid: Uint8Array | null,
  nextGrid: Uint8Array,
  opts?: Partial<SensitivityThresholds>
): FrameDiffMetrics {
  if (!prevGrid || prevGrid.length !== nextGrid.length || nextGrid.length === 0) {
    return {
      meanAbsDiff: 1,
      changedCellRatio: 1,
      changed: true,
    };
  }

  const meanThreshold = opts?.meanDiffThreshold ?? 0.022;
  const cellCutoff = opts?.cellDeltaCutoff ?? 14;
  const minCellRatio = opts?.minChangedCellRatio ?? 0.032;

  let totalAbs = 0;
  let changedCells = 0;
  for (let i = 0; i < nextGrid.length; i += 1) {
    const delta = Math.abs(nextGrid[i] - prevGrid[i]);
    totalAbs += delta;
    if (delta >= cellCutoff) {
      changedCells += 1;
    }
  }

  const meanAbsDiff = totalAbs / (nextGrid.length * 255);
  const changedCellRatio = changedCells / nextGrid.length;
  const changed = meanAbsDiff >= meanThreshold || changedCellRatio >= minCellRatio;

  return {
    meanAbsDiff: Math.round(meanAbsDiff * 10000) / 10000,
    changedCellRatio: Math.round(changedCellRatio * 10000) / 10000,
    changed,
  };
}

/**
 * Adaptive stability debounce gate:
 * Prevents firing expensive OCR mid-animation (e.g., RPG typewriter dialogue or
 * subtitle fade-in) while guaranteeing a bounded `maxWaitMs` flush when video
 * motion continues behind static subtitles.
 */
export interface FrameStabilityState {
  pendingSinceMs: number | null;
  lastMotionAtMs: number | null;
  hasCommittedFirstFrame: boolean;
}

export interface FrameStabilityDecision {
  shouldRunOcr: boolean;
  phase: "idle" | "settling" | "trigger";
  nextState: FrameStabilityState;
}

export function createInitialStabilityState(): FrameStabilityState {
  return {
    pendingSinceMs: null,
    lastMotionAtMs: null,
    hasCommittedFirstFrame: false,
  };
}

export function evaluateFrameStability(
  state: FrameStabilityState,
  frameChangedFromLastCommitted: boolean,
  frameChangedFromPreviousSample: boolean,
  nowMs: number,
  opts?: {
    stabilityWindowMs?: number;
    maxWaitMs?: number;
  }
): FrameStabilityDecision {
  const stabilityWindowMs = Math.max(0, opts?.stabilityWindowMs ?? 180);
  const maxWaitMs = Math.max(stabilityWindowMs + 150, opts?.maxWaitMs ?? 1100);

  // First frame always fires immediately so the user gets instant feedback
  if (!state.hasCommittedFirstFrame) {
    return {
      shouldRunOcr: true,
      phase: "trigger",
      nextState: {
        pendingSinceMs: null,
        lastMotionAtMs: null,
        hasCommittedFirstFrame: true,
      },
    };
  }

  if (!frameChangedFromLastCommitted) {
    return {
      shouldRunOcr: false,
      phase: "idle",
      nextState: {
        pendingSinceMs: null,
        lastMotionAtMs: null,
        hasCommittedFirstFrame: true,
      },
    };
  }

  if (stabilityWindowMs === 0) {
    return {
      shouldRunOcr: true,
      phase: "trigger",
      nextState: {
        pendingSinceMs: null,
        lastMotionAtMs: null,
        hasCommittedFirstFrame: true,
      },
    };
  }

  const pendingSince = state.pendingSinceMs ?? nowMs;
  const lastMotion = frameChangedFromPreviousSample
    ? nowMs
    : (state.lastMotionAtMs ?? pendingSince);

  const settledDuration = nowMs - lastMotion;
  const totalWaitDuration = nowMs - pendingSince;

  if (settledDuration >= stabilityWindowMs || totalWaitDuration >= maxWaitMs) {
    return {
      shouldRunOcr: true,
      phase: "trigger",
      nextState: {
        pendingSinceMs: null,
        lastMotionAtMs: null,
        hasCommittedFirstFrame: true,
      },
    };
  }

  return {
    shouldRunOcr: false,
    phase: "settling",
    nextState: {
      pendingSinceMs: pendingSince,
      lastMotionAtMs: lastMotion,
      hasCommittedFirstFrame: true,
    },
  };
}

/**
 * Analyzes RGBA pixels to determine whether a cropped region is predominantly dark
 * (e.g. light subtitles on dark cinema/game background) so OCR preprocessing can
 * auto-invert and contrast-stretch for significantly higher LSTM / WinRT accuracy.
 */
export function computeMeanLuminance(
  rgba: Uint8ClampedArray | Uint8Array,
  pixelCount: number
): number {
  if (pixelCount <= 0 || rgba.length < pixelCount * 4) return 128;
  const step = Math.max(1, Math.floor(pixelCount / 2048));
  let sum = 0;
  let samples = 0;
  for (let p = 0; p < pixelCount; p += step) {
    const i = p * 4;
    sum += (54 * rgba[i] + 183 * rgba[i + 1] + 19 * rgba[i + 2]) >> 8;
    samples += 1;
  }
  return samples > 0 ? sum / samples : 128;
}

/**
 * Preprocesses a cropped OCR canvas in-place or onto a scaled destination canvas:
 * - Upscales small regions (< 480px wide) up to 2x for crisp character recognition
 * - For `auto` (when dark background detected) or `invert`, converts to high-contrast
 *   dark-on-light grayscale so subtitles & game UI read cleanly.
 */
export function prepareCroppedCanvasForOcr(
  sourceCanvas: HTMLCanvasElement,
  mode: ContinuousPreprocessMode
): HTMLCanvasElement {
  if (typeof document === "undefined") return sourceCanvas;
  const srcW = Math.max(1, sourceCanvas.width);
  const srcH = Math.max(1, sourceCanvas.height);

  let scale = 1;
  if (srcW < 480 && srcH < 240) {
    scale = Math.min(2, 480 / Math.max(1, srcW));
  } else if (srcW > 1800) {
    scale = 1800 / srcW;
  }

  const outW = Math.max(16, Math.round(srcW * scale));
  const outH = Math.max(16, Math.round(srcH * scale));
  const outCanvas = document.createElement("canvas");
  outCanvas.width = outW;
  outCanvas.height = outH;
  const ctx = outCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return sourceCanvas;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(sourceCanvas, 0, 0, outW, outH);

  if (mode === "none") {
    return outCanvas;
  }

  const imgData = ctx.getImageData(0, 0, outW, outH);
  const data = imgData.data;
  const pixelCount = outW * outH;
  const meanLuma = computeMeanLuminance(data, pixelCount);
  const shouldInvert = mode === "invert" || (mode === "auto" && meanLuma < 112);

  if (!shouldInvert) {
    return outCanvas;
  }

  // Contrast-stretched inverted grayscale: crisp dark glyphs on clean light canvas
  let minL = 255;
  let maxL = 0;
  for (let i = 0; i < data.length; i += 4) {
    const l = (54 * data[i] + 183 * data[i + 1] + 19 * data[i + 2]) >> 8;
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
  }
  const span = Math.max(32, maxL - minL);
  for (let i = 0; i < data.length; i += 4) {
    const l = (54 * data[i] + 183 * data[i + 1] + 19 * data[i + 2]) >> 8;
    const stretched = Math.max(0, Math.min(255, Math.round(((l - minL) * 255) / span)));
    const inv = 255 - stretched;
    data[i] = inv;
    data[i + 1] = inv;
    data[i + 2] = inv;
    data[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return outCanvas;
}

export function normalizeOcrTextForDiff(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildTrigrams(normalized: string): Set<string> {
  const padded = `  ${normalized}  `;
  const grams = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i += 1) {
    grams.add(padded.slice(i, i + 3));
  }
  return grams;
}

export function computeTextSimilarity(a: string, b: string): number {
  const na = normalizeOcrTextForDiff(a);
  const nb = normalizeOcrTextForDiff(b);
  if (!na && !nb) return 1;
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  const ga = buildTrigrams(na);
  const gb = buildTrigrams(nb);
  let intersection = 0;
  for (const g of ga) {
    if (gb.has(g)) intersection += 1;
  }
  const union = ga.size + gb.size - intersection;
  return union === 0 ? 1 : intersection / union;
}

export function levenshteinDistance(a: string, b: string, maxLimit = 12): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxLimit) return maxLimit + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;

  const prev = new Uint16Array(lb + 1);
  const curr = new Uint16Array(lb + 1);
  for (let j = 0; j <= lb; j += 1) prev[j] = j;

  for (let i = 1; i <= la; i += 1) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= lb; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxLimit) return maxLimit + 1;
    prev.set(curr);
  }
  return prev[lb];
}

export function shouldRetranslateOcrText(
  previousText: string,
  candidateText: string,
  similarityThreshold = 0.86
): boolean {
  const cleanCandidate = normalizeOcrTextForDiff(candidateText);
  if (cleanCandidate.length < 2) return false;
  const cleanPrev = normalizeOcrTextForDiff(previousText);
  if (!cleanPrev) return true;
  if (cleanPrev === cleanCandidate) return false;

  // Suppress 1-character OCR noise flicker on longer lines (>= 10 chars)
  if (cleanPrev.length >= 10 && cleanCandidate.length >= 10) {
    const dist = levenshteinDistance(cleanPrev, cleanCandidate, 2);
    if (dist <= 1) return false;
  }

  const sim = computeTextSimilarity(cleanPrev, cleanCandidate);
  return sim < similarityThreshold;
}

export function appendCaptionEntry(
  history: ReadonlyArray<ContinuousCaptionEntry>,
  entry: ContinuousCaptionEntry,
  maxItems = 50
): ContinuousCaptionEntry[] {
  const next = [entry, ...history];
  return next.length > maxItems ? next.slice(0, maxItems) : next;
}

export function formatCaptionsAsText(history: ReadonlyArray<ContinuousCaptionEntry>): string {
  return [...history]
    .reverse()
    .map((item) => `[${item.timestamp}] ${item.translatedText}\n  ${item.sourceText}`)
    .join("\n\n");
}

/**
 * Fast bounded LRU cache for recurring on-screen UI prompts & subtitles.
 * Eliminates redundant translation calls when the same phrase returns.
 */
export class ContinuousTranslationCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, string>();

  constructor(maxEntries = 120) {
    this.maxEntries = Math.max(8, maxEntries);
  }

  private buildKey(sourceText: string, targetLangId: number, serviceId: number): string {
    return `${serviceId}:${targetLangId}:${normalizeOcrTextForDiff(sourceText)}`;
  }

  get(sourceText: string, targetLangId: number, serviceId: number): string | null {
    const key = this.buildKey(sourceText, targetLangId, serviceId);
    const hit = this.map.get(key);
    if (hit === undefined) return null;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  set(sourceText: string, targetLangId: number, serviceId: number, translation: string): void {
    const clean = translation.trim();
    if (!clean) return;
    const key = this.buildKey(sourceText, targetLangId, serviceId);
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, clean);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

export interface LiveHudPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  dockSide: "bottom" | "top" | "overlay";
}

/**
 * Computes optimal physical placement for the floating caption HUD relative
 * to a pinned monitor capture region, clamping safely within monitor work area
 * (including multi-monitor negative coordinates).
 */
export function computeLiveHudPlacement(
  captureRegion: PhysicalRegion,
  workArea: PhysicalRegion,
  opts?: {
    displayMode?: ContinuousDisplayMode;
    hudHeight?: number;
    minHudWidth?: number;
    gap?: number;
  }
): LiveHudPlacement {
  const mode = opts?.displayMode ?? "subtitle-bar";
  const hudHeight = Math.max(84, opts?.hudHeight ?? 148);
  const minHudWidth = Math.max(320, opts?.minHudWidth ?? 420);
  const gap = opts?.gap ?? 10;

  const hudWidth = Math.min(
    Math.max(300, workArea.width - 16),
    Math.max(minHudWidth, captureRegion.width)
  );
  const centeredX = Math.round(captureRegion.x + (captureRegion.width - hudWidth) / 2);
  const clampedX = Math.max(
    workArea.x + 8,
    Math.min(workArea.x + workArea.width - hudWidth - 8, centeredX)
  );

  if (mode === "overlay") {
    const clampedY = Math.max(
      workArea.y + 8,
      Math.min(workArea.y + workArea.height - Math.max(64, captureRegion.height) - 8, captureRegion.y)
    );
    return {
      x: Math.max(workArea.x + 8, Math.min(workArea.x + workArea.width - Math.max(240, captureRegion.width) - 8, captureRegion.x)),
      y: clampedY,
      width: Math.min(workArea.width - 16, Math.max(240, captureRegion.width)),
      height: Math.min(workArea.height - 16, Math.max(64, captureRegion.height)),
      dockSide: "overlay",
    };
  }

  const belowY = captureRegion.y + captureRegion.height + gap;
  const fitsBelow = belowY + hudHeight <= workArea.y + workArea.height - 8;
  if (fitsBelow) {
    return {
      x: clampedX,
      y: belowY,
      width: hudWidth,
      height: hudHeight,
      dockSide: "bottom",
    };
  }

  const aboveY = captureRegion.y - hudHeight - gap;
  const clampedAboveY = Math.max(workArea.y + 8, aboveY);
  return {
    x: clampedX,
    y: clampedAboveY,
    width: hudWidth,
    height: hudHeight,
    dockSide: "top",
  };
}

export function loadContinuousOcrSettings(): ContinuousOcrSettings {
  if (typeof window === "undefined") return { ...DEFAULT_CONTINUOUS_OCR_SETTINGS };
  try {
    const raw = window.localStorage.getItem(CONTINUOUS_OCR_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_CONTINUOUS_OCR_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_CONTINUOUS_OCR_SETTINGS };
    const rec = parsed as Record<string, unknown>;
    const intervalMs =
      typeof rec.intervalMs === "number" && rec.intervalMs >= 250 && rec.intervalMs <= 5000
        ? Math.round(rec.intervalMs)
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.intervalMs;
    const sensitivity: DiffSensitivity =
      rec.sensitivity === "high" || rec.sensitivity === "balanced" || rec.sensitivity === "low"
        ? rec.sensitivity
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.sensitivity;
    const displayMode: ContinuousDisplayMode =
      rec.displayMode === "subtitle-bar" ||
      rec.displayMode === "overlay" ||
      rec.displayMode === "compact"
        ? rec.displayMode
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.displayMode;
    const preprocessMode: ContinuousPreprocessMode =
      rec.preprocessMode === "auto" ||
      rec.preprocessMode === "none" ||
      rec.preprocessMode === "invert"
        ? rec.preprocessMode
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.preprocessMode;
    const fontSize: ContinuousFontSize =
      rec.fontSize === "sm" || rec.fontSize === "md" || rec.fontSize === "lg"
        ? rec.fontSize
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.fontSize;
    const overlayOpacity =
      typeof rec.overlayOpacity === "number" && Number.isFinite(rec.overlayOpacity)
        ? Math.max(0.45, Math.min(1, Math.round(rec.overlayOpacity * 100) / 100))
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.overlayOpacity;
    const showSourceText =
      typeof rec.showSourceText === "boolean"
        ? rec.showSourceText
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.showSourceText;
    const autoCopy =
      typeof rec.autoCopy === "boolean"
        ? rec.autoCopy
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.autoCopy;
    const stabilityWindowMs =
      typeof rec.stabilityWindowMs === "number" &&
      rec.stabilityWindowMs >= 0 &&
      rec.stabilityWindowMs <= 800
        ? Math.round(rec.stabilityWindowMs)
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.stabilityWindowMs;

    return {
      intervalMs,
      sensitivity,
      displayMode,
      preprocessMode,
      fontSize,
      overlayOpacity,
      showSourceText,
      autoCopy,
      stabilityWindowMs,
    };
  } catch {
    return { ...DEFAULT_CONTINUOUS_OCR_SETTINGS };
  }
}

export function saveContinuousOcrSettings(settings: ContinuousOcrSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CONTINUOUS_OCR_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}
