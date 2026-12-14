import {
  executableNamesMatch,
  matchesBlocklistRule,
  normalizeExecutableName,
} from "@/lib/popup/blocklistEngine";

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
export type OcrRoiRole = "speaker" | "dialogue" | "objective" | "hud" | "custom";
export type ContinuousPipelinePhase =
  | "idle"
  | "watching"
  | "settling"
  | "recognizing"
  | "translating"
  | "paused"
  | "error";

export interface ContinuousOcrRoi {
  id: string;
  label: string;
  role: OcrRoiRole;
  region: NormalizedRegion;
  physicalRegion?: PhysicalRegion;
  enabled: boolean;
  colorHex: string;
  priority: number;
  ocrLangId?: number | null;
  preprocessMode?: ContinuousPreprocessMode | null;
}

export interface AppWindowTarget {
  executable: string;
  className: string;
  windowTitle?: string;
}

export interface ContinuousOcrAppProfile {
  id: string;
  name: string;
  executable: string;
  className: string;
  windowTitlePattern?: string;
  autoSwitch: boolean;
  rois: ContinuousOcrRoi[];
  ocrLangId?: number | null;
  toLangId?: number | null;
  updatedAt: string;
}

export interface ContinuousCaptionEntry {
  id: string;
  timestamp: string;
  sourceText: string;
  translatedText: string;
  diffScore: number;
  latencyMs: number;
  cached?: boolean;
  providerLabel?: string;
  roiId?: string;
  roiLabel?: string;
  roiRole?: OcrRoiRole;
  roiColorHex?: string;
  profileId?: string;
  profileName?: string;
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
  autoSwitchProfiles: boolean;
}

export const CONTINUOUS_OCR_SETTINGS_KEY = "hibi:continuous-ocr:settings:v2";
export const CONTINUOUS_OCR_PROFILES_KEY = "hibi:continuous-ocr:app-profiles:v1";
export const MAX_ROIS_PER_PROFILE = 6;
export const MAX_APP_PROFILES = 48;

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
  autoSwitchProfiles: true,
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
    .map((item) => {
      const tag = item.roiLabel ? `[${item.roiLabel}] ` : "";
      return `[${item.timestamp}] ${tag}${item.translatedText}\n  ${item.sourceText}`;
    })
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

    const autoSwitchProfiles =
      typeof rec.autoSwitchProfiles === "boolean"
        ? rec.autoSwitchProfiles
        : DEFAULT_CONTINUOUS_OCR_SETTINGS.autoSwitchProfiles;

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
      autoSwitchProfiles,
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

// ---------------------------------------------------------------------------
// Multi-ROI & Per-App Profile Engine (reuses blocklistEngine active-window match)
// ---------------------------------------------------------------------------

export const ROI_ROLE_COLORS: Record<OcrRoiRole, string> = {
  speaker: "#a78bfa",
  dialogue: "#34d399",
  objective: "#fbbf24",
  hud: "#38bdf8",
  custom: "#f472b6",
};

export const ROI_ROLE_DEFAULT_PRIORITY: Record<OcrRoiRole, number> = {
  speaker: 1,
  dialogue: 2,
  objective: 3,
  hud: 4,
  custom: 5,
};

const ROI_COLOR_PALETTE: ReadonlyArray<string> = [
  "#34d399",
  "#a78bfa",
  "#fbbf24",
  "#38bdf8",
  "#f472b6",
  "#fb923c",
];

const VALID_ROI_ROLES: ReadonlySet<OcrRoiRole> = new Set([
  "speaker",
  "dialogue",
  "objective",
  "hud",
  "custom",
]);

export function getDefaultColorForRoiRole(role: OcrRoiRole, fallbackIndex = 0): string {
  if (role === "custom") {
    return ROI_COLOR_PALETTE[Math.abs(fallbackIndex) % ROI_COLOR_PALETTE.length] ?? "#f472b6";
  }
  return ROI_ROLE_COLORS[role] ?? "#34d399";
}

export function createContinuousOcrRoi(input: {
  id?: string;
  label: string;
  role?: OcrRoiRole;
  region: NormalizedRegion;
  physicalRegion?: PhysicalRegion;
  enabled?: boolean;
  colorHex?: string;
  priority?: number;
  ocrLangId?: number | null;
  preprocessMode?: ContinuousPreprocessMode | null;
  indexHint?: number;
}): ContinuousOcrRoi {
  const role: OcrRoiRole =
    input.role && VALID_ROI_ROLES.has(input.role) ? input.role : "dialogue";
  const colorHex =
    input.colorHex && /^#[0-9a-fA-F]{6}$/.test(input.colorHex)
      ? input.colorHex
      : getDefaultColorForRoiRole(role, input.indexHint ?? 0);
  const label = input.label.trim().slice(0, 48) || "Region";
  return {
    id:
      input.id && input.id.trim().length > 0
        ? input.id.trim()
        : `roi-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    label,
    role,
    region: clampNormalizedRegion(input.region),
    physicalRegion: input.physicalRegion
      ? {
          x: Math.round(input.physicalRegion.x),
          y: Math.round(input.physicalRegion.y),
          width: Math.max(8, Math.round(input.physicalRegion.width)),
          height: Math.max(8, Math.round(input.physicalRegion.height)),
        }
      : undefined,
    enabled: input.enabled !== false,
    colorHex,
    priority:
      typeof input.priority === "number" && Number.isFinite(input.priority)
        ? Math.max(1, Math.min(20, Math.round(input.priority)))
        : ROI_ROLE_DEFAULT_PRIORITY[role],
    ocrLangId:
      typeof input.ocrLangId === "number" && Number.isFinite(input.ocrLangId)
        ? input.ocrLangId
        : null,
    preprocessMode:
      input.preprocessMode === "auto" ||
      input.preprocessMode === "none" ||
      input.preprocessMode === "invert"
        ? input.preprocessMode
        : null,
  };
}

export type MultiRoiTemplateId = "rpg-dialogue" | "subtitles-objective" | "single-subtitle";

export interface MultiRoiTemplateLabels {
  speaker: string;
  dialogue: string;
  objective: string;
  subtitle: string;
}

export function buildMultiRoiTemplate(
  templateId: MultiRoiTemplateId,
  labels: MultiRoiTemplateLabels
): ContinuousOcrRoi[] {
  switch (templateId) {
    case "rpg-dialogue":
      return [
        createContinuousOcrRoi({
          id: "roi-speaker",
          label: labels.speaker,
          role: "speaker",
          region: { x: 0.14, y: 0.61, width: 0.25, height: 0.068 },
          priority: 1,
        }),
        createContinuousOcrRoi({
          id: "roi-dialogue",
          label: labels.dialogue,
          role: "dialogue",
          region: { x: 0.14, y: 0.72, width: 0.72, height: 0.195 },
          priority: 2,
        }),
        createContinuousOcrRoi({
          id: "roi-objective",
          label: labels.objective,
          role: "objective",
          region: { x: 0.68, y: 0.08, width: 0.28, height: 0.14 },
          priority: 3,
        }),
      ];
    case "subtitles-objective":
      return [
        createContinuousOcrRoi({
          id: "roi-subtitle",
          label: labels.subtitle,
          role: "dialogue",
          region: { x: 0.14, y: 0.77, width: 0.72, height: 0.16 },
          priority: 1,
        }),
        createContinuousOcrRoi({
          id: "roi-objective",
          label: labels.objective,
          role: "objective",
          region: { x: 0.24, y: 0.05, width: 0.52, height: 0.11 },
          priority: 2,
        }),
      ];
    case "single-subtitle":
    default:
      return [
        createContinuousOcrRoi({
          id: "roi-subtitle",
          label: labels.subtitle,
          role: "dialogue",
          region: { x: 0.14, y: 0.75, width: 0.72, height: 0.18 },
          priority: 1,
        }),
      ];
  }
}

export function computeCompositeNormalizedBounds(
  rois: ReadonlyArray<ContinuousOcrRoi>
): NormalizedRegion | null {
  const active = rois.filter((r) => r.enabled);
  const source = active.length > 0 ? active : rois;
  if (source.length === 0) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const item of source) {
    const c = clampNormalizedRegion(item.region);
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x + c.width > maxX) maxX = c.x + c.width;
    if (c.y + c.height > maxY) maxY = c.y + c.height;
  }
  return clampNormalizedRegion({
    x: minX,
    y: minY,
    width: Math.max(MIN_REGION_W, maxX - minX),
    height: Math.max(MIN_REGION_H, maxY - minY),
  });
}

const HIBI_SELF_EXECUTABLES: ReadonlyArray<string> = ["hibi.exe", "hibi"];

export function isSelfHibiWindow(candidate: AppWindowTarget): boolean {
  const exe = normalizeExecutableName(candidate.executable);
  if (!exe) return false;
  return HIBI_SELF_EXECUTABLES.some((selfExe) => executableNamesMatch(selfExe, exe));
}

export interface AppProfileMatchResult {
  profile: ContinuousOcrAppProfile;
  score: number;
  matchedBy: {
    executable: boolean;
    className: boolean;
    windowTitle: boolean;
  };
}

/**
 * Matches the active foreground window against saved Multi-ROI App Profiles using
 * the exact same executable & window-class matching engine from `blocklistEngine.ts`,
 * enhanced with optional window-title substring matching and deterministic specificity scoring.
 */
export function matchAppProfileForWindow(
  candidate: AppWindowTarget,
  profiles: ReadonlyArray<ContinuousOcrAppProfile>,
  opts?: { includeDisabledAutoSwitch?: boolean }
): AppProfileMatchResult | null {
  if (isSelfHibiWindow(candidate)) return null;

  const candExe = normalizeExecutableName(candidate.executable);
  const candCls = candidate.className.trim();
  const candTitle = (candidate.windowTitle ?? "").trim().toLowerCase();

  if (!candExe && !candCls && !candTitle) return null;

  let best: AppProfileMatchResult | null = null;

  for (const profile of profiles) {
    if (!opts?.includeDisabledAutoSwitch && !profile.autoSwitch) continue;
    if (profile.rois.length === 0) continue;

    const profExe = normalizeExecutableName(profile.executable);
    const profCls = profile.className.trim();
    const profTitle = (profile.windowTitlePattern ?? "").trim().toLowerCase();

    // A profile must declare at least one matcher criterion to auto-match a window.
    if (!profExe && !profCls && !profTitle) continue;

    const hasExeOrCls = Boolean(profExe || profCls);
    if (hasExeOrCls) {
      const ruleOk = matchesBlocklistRule(candExe, candCls, [profExe, profCls]);
      if (!ruleOk) continue;
    }

    if (profTitle) {
      if (!candTitle || !candTitle.includes(profTitle)) continue;
    }

    let score = 0;
    if (profExe) score += 100;
    if (profCls) score += 60;
    if (profTitle) score += 40 + Math.min(20, profTitle.length);

    if (
      !best ||
      score > best.score ||
      (score === best.score && profile.updatedAt.localeCompare(best.profile.updatedAt) > 0)
    ) {
      best = {
        profile,
        score,
        matchedBy: {
          executable: Boolean(profExe),
          className: Boolean(profCls),
          windowTitle: Boolean(profTitle),
        },
      };
    }
  }

  return best;
}

export interface AppProfileSwitchState {
  activeProfileId: string | null;
  manualOverrideProfileId: string | null;
  manualOverrideWindowKey: string | null;
  pendingProfileId: string | null;
  pendingSinceMs: number | null;
  lastObservedWindowKey: string;
}

export interface AppProfileSwitchDecision {
  switched: boolean;
  nextProfileId: string | null;
  matchedProfile: ContinuousOcrAppProfile | null;
  reason:
    | "disabled"
    | "self-window-ignored"
    | "manual-override-held"
    | "unchanged"
    | "hysteresis-pending"
    | "switched"
    | "no-match";
  nextState: AppProfileSwitchState;
}

export function buildWindowIdentityKey(target: AppWindowTarget): string {
  const exe = normalizeExecutableName(target.executable).toLowerCase();
  const cls = target.className.trim().toLowerCase();
  const title = (target.windowTitle ?? "").trim().toLowerCase().slice(0, 80);
  return `${exe}|${cls}|${title}`;
}

export function createInitialAppProfileSwitchState(
  initialProfileId: string | null = null
): AppProfileSwitchState {
  return {
    activeProfileId: initialProfileId,
    manualOverrideProfileId: null,
    manualOverrideWindowKey: null,
    pendingProfileId: null,
    pendingSinceMs: null,
    lastObservedWindowKey: "",
  };
}

export function applyManualProfileSelection(
  state: AppProfileSwitchState,
  profileId: string | null,
  currentWindow: AppWindowTarget | null
): AppProfileSwitchState {
  const winKey = currentWindow ? buildWindowIdentityKey(currentWindow) : state.lastObservedWindowKey;
  return {
    ...state,
    activeProfileId: profileId,
    manualOverrideProfileId: profileId,
    manualOverrideWindowKey: winKey || null,
    pendingProfileId: null,
    pendingSinceMs: null,
  };
}

/**
 * Hysteresis-protected automatic profile switcher:
 * - Ignores Hibi's own windows so interacting with the HUD never drops the game profile.
 * - Respects a user's manual profile override while the same foreground app remains focused,
 *   then automatically releases the lock once the user switches to a different app.
 * - Debounces transient focus flickers (Alt-Tab / OS notifications) via `hysteresisMs`.
 */
export function evaluateAppProfileAutoSwitch(
  state: AppProfileSwitchState,
  candidate: AppWindowTarget,
  profiles: ReadonlyArray<ContinuousOcrAppProfile>,
  nowMs: number,
  opts?: {
    enabled?: boolean;
    hysteresisMs?: number;
  }
): AppProfileSwitchDecision {
  if (opts?.enabled === false) {
    return {
      switched: false,
      nextProfileId: state.activeProfileId,
      matchedProfile: null,
      reason: "disabled",
      nextState: state,
    };
  }

  if (isSelfHibiWindow(candidate)) {
    return {
      switched: false,
      nextProfileId: state.activeProfileId,
      matchedProfile: null,
      reason: "self-window-ignored",
      nextState: state,
    };
  }

  const winKey = buildWindowIdentityKey(candidate);
  const hysteresisMs = Math.max(0, opts?.hysteresisMs ?? 450);

  // If the user manually picked a profile while on this exact window, keep honoring it
  if (
    state.manualOverrideProfileId !== null &&
    state.manualOverrideWindowKey !== null &&
    winKey === state.manualOverrideWindowKey
  ) {
    return {
      switched: false,
      nextProfileId: state.activeProfileId,
      matchedProfile: null,
      reason: "manual-override-held",
      nextState: {
        ...state,
        lastObservedWindowKey: winKey,
      },
    };
  }

  // Foreground app changed -> release any prior manual override
  const baseState: AppProfileSwitchState =
    state.manualOverrideWindowKey !== null && winKey !== state.manualOverrideWindowKey
      ? {
          ...state,
          manualOverrideProfileId: null,
          manualOverrideWindowKey: null,
          lastObservedWindowKey: winKey,
        }
      : {
          ...state,
          lastObservedWindowKey: winKey,
        };

  const match = matchAppProfileForWindow(candidate, profiles);
  if (!match) {
    return {
      switched: false,
      nextProfileId: baseState.activeProfileId,
      matchedProfile: null,
      reason: "no-match",
      nextState: {
        ...baseState,
        pendingProfileId: null,
        pendingSinceMs: null,
      },
    };
  }

  const targetId = match.profile.id;
  if (baseState.activeProfileId === targetId) {
    return {
      switched: false,
      nextProfileId: targetId,
      matchedProfile: match.profile,
      reason: "unchanged",
      nextState: {
        ...baseState,
        pendingProfileId: null,
        pendingSinceMs: null,
      },
    };
  }

  if (hysteresisMs === 0) {
    return {
      switched: true,
      nextProfileId: targetId,
      matchedProfile: match.profile,
      reason: "switched",
      nextState: {
        ...baseState,
        activeProfileId: targetId,
        pendingProfileId: null,
        pendingSinceMs: null,
      },
    };
  }

  if (baseState.pendingProfileId !== targetId) {
    return {
      switched: false,
      nextProfileId: baseState.activeProfileId,
      matchedProfile: match.profile,
      reason: "hysteresis-pending",
      nextState: {
        ...baseState,
        pendingProfileId: targetId,
        pendingSinceMs: nowMs,
      },
    };
  }

  const elapsed = nowMs - (baseState.pendingSinceMs ?? nowMs);
  if (elapsed >= hysteresisMs) {
    return {
      switched: true,
      nextProfileId: targetId,
      matchedProfile: match.profile,
      reason: "switched",
      nextState: {
        ...baseState,
        activeProfileId: targetId,
        pendingProfileId: null,
        pendingSinceMs: null,
      },
    };
  }

  return {
    switched: false,
    nextProfileId: baseState.activeProfileId,
    matchedProfile: match.profile,
    reason: "hysteresis-pending",
    nextState: baseState,
  };
}

/**
 * Extracts a clean AppWindowTarget from browser `getDisplayMedia` MediaStreamTrack labels
 * (e.g. "window:1234:0" or "Genshin Impact" or "Persona 5 Royal - Steam") so Web mode
 * also supports automatic profile matching without native OS hooks.
 */
export function parseWindowTargetFromTrackLabel(trackLabel: string): AppWindowTarget {
  const clean = trackLabel.trim();
  if (!clean) {
    return { executable: "", className: "", windowTitle: "" };
  }
  const exeMatch = clean.match(/\b([a-zA-Z0-9._-]+\.exe)\b/i);
  return {
    executable: exeMatch ? normalizeExecutableName(exeMatch[1]) : "",
    className: "",
    windowTitle: clean,
  };
}

// ---------------------------------------------------------------------------
// Multi-ROI Per-Region Luma / Stability Tracker & Fair Priority Scheduler
// ---------------------------------------------------------------------------

export interface RoiRuntimeSlot {
  roiId: string;
  committedLuma: Uint8Array | null;
  prevSampleLuma: Uint8Array | null;
  stability: FrameStabilityState;
  lastRecognizedText: string;
  lastOcrAtMs: number;
}

export interface RoiSampleEvaluation {
  roi: ContinuousOcrRoi;
  shouldRunOcr: boolean;
  phase: "idle" | "settling" | "trigger";
  diffScore: number;
  nextGrid: Uint8Array;
}

export class MultiRoiTracker {
  private readonly slots = new Map<string, RoiRuntimeSlot>();

  private getOrCreate(roiId: string): RoiRuntimeSlot {
    let slot = this.slots.get(roiId);
    if (!slot) {
      slot = {
        roiId,
        committedLuma: null,
        prevSampleLuma: null,
        stability: createInitialStabilityState(),
        lastRecognizedText: "",
        lastOcrAtMs: 0,
      };
      this.slots.set(roiId, slot);
    }
    return slot;
  }

  evaluateSample(
    roi: ContinuousOcrRoi,
    nextGrid: Uint8Array,
    nowMs: number,
    opts: {
      sensitivity: DiffSensitivity;
      stabilityWindowMs: number;
      maxWaitMs: number;
      force?: boolean;
    }
  ): RoiSampleEvaluation {
    const slot = this.getOrCreate(roi.id);
    const thresholds = getSensitivityThresholds(opts.sensitivity);
    const diffFromCommitted = computeLumaDiffScore(slot.committedLuma, nextGrid, thresholds);
    const diffFromPrev = computeLumaDiffScore(slot.prevSampleLuma, nextGrid, thresholds);
    slot.prevSampleLuma = nextGrid;

    if (opts.force) {
      slot.stability = {
        pendingSinceMs: null,
        lastMotionAtMs: null,
        hasCommittedFirstFrame: true,
      };
      return {
        roi,
        shouldRunOcr: true,
        phase: "trigger",
        diffScore: diffFromCommitted.meanAbsDiff,
        nextGrid,
      };
    }

    const decision = evaluateFrameStability(
      slot.stability,
      diffFromCommitted.changed,
      diffFromPrev.changed,
      nowMs,
      {
        stabilityWindowMs: opts.stabilityWindowMs,
        maxWaitMs: opts.maxWaitMs,
      }
    );
    slot.stability = decision.nextState;

    return {
      roi,
      shouldRunOcr: decision.shouldRunOcr,
      phase: decision.phase,
      diffScore: diffFromCommitted.meanAbsDiff,
      nextGrid,
    };
  }

  commitOcrStart(roiId: string, grid: Uint8Array, nowMs: number): void {
    const slot = this.getOrCreate(roiId);
    slot.committedLuma = grid;
    slot.lastOcrAtMs = nowMs;
  }

  getLastRecognizedText(roiId: string): string {
    return this.slots.get(roiId)?.lastRecognizedText ?? "";
  }

  setLastRecognizedText(roiId: string, text: string): void {
    const slot = this.getOrCreate(roiId);
    slot.lastRecognizedText = text;
  }

  getLastOcrAtMs(roiId: string): number {
    return this.slots.get(roiId)?.lastOcrAtMs ?? 0;
  }

  resetRoi(roiId: string): void {
    this.slots.delete(roiId);
  }

  pruneToIds(activeIds: ReadonlySet<string>): void {
    for (const key of Array.from(this.slots.keys())) {
      if (!activeIds.has(key)) {
        this.slots.delete(key);
      }
    }
  }

  resetAll(): void {
    this.slots.clear();
  }
}

/**
 * Selects up to `maxOcrPerTick` due ROIs using priority + anti-starvation fairness
 * (ties broken by oldest `lastOcrAtMs` so a constantly animated HUD can never starve
 * speaker/dialogue boxes).
 */
export function selectRoisDueForOcr(
  evaluations: ReadonlyArray<RoiSampleEvaluation>,
  tracker: MultiRoiTracker,
  maxOcrPerTick = 3
): RoiSampleEvaluation[] {
  const due = evaluations.filter((ev) => ev.shouldRunOcr && ev.roi.enabled);
  if (due.length <= 1) return due;

  const sorted = [...due].sort((a, b) => {
    if (a.roi.priority !== b.roi.priority) {
      return a.roi.priority - b.roi.priority;
    }
    return tracker.getLastOcrAtMs(a.roi.id) - tracker.getLastOcrAtMs(b.roi.id);
  });

  const cap = Math.max(1, Math.min(MAX_ROIS_PER_PROFILE, Math.round(maxOcrPerTick)));
  return sorted.slice(0, cap);
}

/**
 * Formats multi-ROI latest caption slots into a clean combined string for
 * clipboard auto-copy or Document Picture-in-Picture display.
 */
export function composeMultiRoiCaption(
  rois: ReadonlyArray<ContinuousOcrRoi>,
  entriesByRoiId: Readonly<Record<string, ContinuousCaptionEntry>>
): { translated: string; source: string } {
  const ordered = [...rois]
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority);

  const transParts: string[] = [];
  const srcParts: string[] = [];

  for (const roi of ordered) {
    const entry = entriesByRoiId[roi.id];
    if (!entry) continue;
    const prefix = ordered.length > 1 ? `[${roi.label}] ` : "";
    if (entry.translatedText.trim()) {
      transParts.push(`${prefix}${entry.translatedText.trim()}`);
    }
    if (entry.sourceText.trim()) {
      srcParts.push(`${prefix}${entry.sourceText.trim()}`);
    }
  }

  return {
    translated: transParts.join("\n"),
    source: srcParts.join(" · "),
  };
}

// ---------------------------------------------------------------------------
// Validated App Profile Persistence & CRUD
// ---------------------------------------------------------------------------

function sanitizePhysicalRegion(raw: unknown): PhysicalRegion | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.x !== "number" ||
    typeof r.y !== "number" ||
    typeof r.width !== "number" ||
    typeof r.height !== "number"
  ) {
    return undefined;
  }
  if (!Number.isFinite(r.x) || !Number.isFinite(r.y) || r.width <= 0 || r.height <= 0) {
    return undefined;
  }
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.max(8, Math.round(r.width)),
    height: Math.max(8, Math.round(r.height)),
  };
}

function sanitizeRoi(raw: unknown, idx: number): ContinuousOcrRoi | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const regRaw = rec.region;
  if (!regRaw || typeof regRaw !== "object") return null;
  const reg = regRaw as Record<string, unknown>;
  if (
    typeof reg.x !== "number" ||
    typeof reg.y !== "number" ||
    typeof reg.width !== "number" ||
    typeof reg.height !== "number"
  ) {
    return null;
  }

  const role: OcrRoiRole =
    typeof rec.role === "string" && VALID_ROI_ROLES.has(rec.role as OcrRoiRole)
      ? (rec.role as OcrRoiRole)
      : "custom";

  return createContinuousOcrRoi({
    id: typeof rec.id === "string" ? rec.id : undefined,
    label: typeof rec.label === "string" ? rec.label : `Region ${idx + 1}`,
    role,
    region: { x: reg.x, y: reg.y, width: reg.width, height: reg.height },
    physicalRegion: sanitizePhysicalRegion(rec.physicalRegion),
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : true,
    colorHex: typeof rec.colorHex === "string" ? rec.colorHex : undefined,
    priority: typeof rec.priority === "number" ? rec.priority : idx + 1,
    ocrLangId: typeof rec.ocrLangId === "number" ? rec.ocrLangId : null,
    preprocessMode:
      rec.preprocessMode === "auto" ||
      rec.preprocessMode === "none" ||
      rec.preprocessMode === "invert"
        ? rec.preprocessMode
        : null,
    indexHint: idx,
  });
}

export function sanitizeAppProfile(raw: unknown): ContinuousOcrAppProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
  const executable = typeof rec.executable === "string" ? normalizeExecutableName(rec.executable) : "";
  const className = typeof rec.className === "string" ? rec.className.trim().slice(0, 128) : "";
  const windowTitlePattern =
    typeof rec.windowTitlePattern === "string"
      ? rec.windowTitlePattern.trim().slice(0, 128)
      : "";

  if (!name && !executable && !className && !windowTitlePattern) return null;

  const rawRois = Array.isArray(rec.rois) ? rec.rois : [];
  const rois: ContinuousOcrRoi[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rawRois.length && rois.length < MAX_ROIS_PER_PROFILE; i += 1) {
    const clean = sanitizeRoi(rawRois[i], i);
    if (!clean) continue;
    if (seenIds.has(clean.id)) {
      clean.id = `${clean.id}-${i}`;
    }
    seenIds.add(clean.id);
    rois.push(clean);
  }
  if (rois.length === 0) return null;

  return {
    id:
      typeof rec.id === "string" && rec.id.trim().length > 0
        ? rec.id.trim()
        : `prof-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: name || executable || className || windowTitlePattern,
    executable,
    className,
    windowTitlePattern: windowTitlePattern || undefined,
    autoSwitch: typeof rec.autoSwitch === "boolean" ? rec.autoSwitch : true,
    rois,
    ocrLangId: typeof rec.ocrLangId === "number" ? rec.ocrLangId : null,
    toLangId: typeof rec.toLangId === "number" ? rec.toLangId : null,
    updatedAt:
      typeof rec.updatedAt === "string" && rec.updatedAt.trim().length > 0
        ? rec.updatedAt
        : new Date().toISOString(),
  };
}

export function loadContinuousOcrAppProfiles(): ContinuousOcrAppProfile[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CONTINUOUS_OCR_PROFILES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ContinuousOcrAppProfile[] = [];
    for (const item of parsed) {
      if (out.length >= MAX_APP_PROFILES) break;
      const clean = sanitizeAppProfile(item);
      if (clean) out.push(clean);
    }
    return out;
  } catch {
    return [];
  }
}

export function saveContinuousOcrAppProfiles(
  profiles: ReadonlyArray<ContinuousOcrAppProfile>
): void {
  if (typeof window === "undefined") return;
  try {
    const bounded = profiles.slice(0, MAX_APP_PROFILES);
    window.localStorage.setItem(CONTINUOUS_OCR_PROFILES_KEY, JSON.stringify(bounded));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export function upsertAppProfile(
  profiles: ReadonlyArray<ContinuousOcrAppProfile>,
  profile: ContinuousOcrAppProfile
): ContinuousOcrAppProfile[] {
  const clean = sanitizeAppProfile({
    ...profile,
    updatedAt: new Date().toISOString(),
  });
  if (!clean) return [...profiles];
  const idx = profiles.findIndex((p) => p.id === clean.id);
  if (idx >= 0) {
    const copy = [...profiles];
    copy[idx] = clean;
    return copy;
  }
  return [clean, ...profiles].slice(0, MAX_APP_PROFILES);
}

export function deleteAppProfile(
  profiles: ReadonlyArray<ContinuousOcrAppProfile>,
  profileId: string
): ContinuousOcrAppProfile[] {
  return profiles.filter((p) => p.id !== profileId);
}

export function exportAppProfilesJson(
  profiles: ReadonlyArray<ContinuousOcrAppProfile>
): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      profiles,
    },
    null,
    2
  );
}

export function parseAppProfilesImportJson(rawJson: string): ContinuousOcrAppProfile[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { profiles?: unknown }).profiles)
      ? (parsed as { profiles: unknown[] }).profiles
      : [];
  const out: ContinuousOcrAppProfile[] = [];
  for (const item of list) {
    if (out.length >= MAX_APP_PROFILES) break;
    const clean = sanitizeAppProfile(item);
    if (clean) out.push(clean);
  }
  return out;
}

