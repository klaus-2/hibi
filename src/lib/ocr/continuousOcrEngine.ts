export interface NormalizedRegion {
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

export interface ContinuousCaptionEntry {
  id: string;
  timestamp: string;
  sourceText: string;
  translatedText: string;
  diffScore: number;
  latencyMs: number;
}

export interface ContinuousOcrSceneLine {
  speaker?: string;
  text: string;
}

export const DEFAULT_SUBTITLE_REGION: NormalizedRegion = {
  x: 0.08,
  y: 0.72,
  width: 0.84,
  height: 0.22,
};

export const DEFAULT_GAME_DIALOG_REGION: NormalizedRegion = {
  x: 0.06,
  y: 0.64,
  width: 0.88,
  height: 0.3,
};

export const CONTINUOUS_OCR_DEMO_SUBTITLES: ReadonlyArray<ContinuousOcrSceneLine> = [
  { text: "The archives remain offline until the hash is verified." },
  { text: "Wait — did you hear that signal from the northern tower?" },
  { text: "Every translation stays fast when the region is pinned." },
  { text: "Hold position. The next transmission starts in ten seconds." },
];

export const CONTINUOUS_OCR_DEMO_DIALOGUE: ReadonlyArray<ContinuousOcrSceneLine> = [
  {
    speaker: "ELENA",
    text: "Check the crystal bridge before nightfall. The gates will lock automatically.",
  },
  {
    speaker: "KAI",
    text: "Our map is incomplete, but the old observatory should reveal the eastern route.",
  },
  {
    speaker: "ELENA",
    text: "Stay close to the lantern light and watch the southern ridge for patrols.",
  },
  {
    speaker: "ARCHIVE VOICE",
    text: "Access granted. Ancient lexicon synchronized across all regional relays.",
  },
];

const MIN_REGION_W = 0.08;
const MIN_REGION_H = 0.06;

export function clampNormalizedRegion(region: NormalizedRegion): NormalizedRegion {
  const width = Math.min(1, Math.max(MIN_REGION_W, Number.isFinite(region.width) ? region.width : 0.5));
  const height = Math.min(1, Math.max(MIN_REGION_H, Number.isFinite(region.height) ? region.height : 0.22));
  const x = Math.min(1 - width, Math.max(0, Number.isFinite(region.x) ? region.x : 0));
  const y = Math.min(1 - height, Math.max(0, Number.isFinite(region.y) ? region.y : 0));
  return {
    x: Math.round(x * 1000) / 1000,
    y: Math.round(y * 1000) / 1000,
    width: Math.round(width * 1000) / 1000,
    height: Math.round(height * 1000) / 1000,
  };
}

/**
 * Downsamples an RGBA buffer into a compact gridW x gridH grayscale fingerprint (values 0..255)
 * for ultra-fast perceptual change detection before invoking OCR.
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

/**
 * Compares two downsampled grayscale grids and determines whether the pinned region changed
 * meaningfully enough to justify a new OCR pass.
 */
export function computeLumaDiffScore(
  prevGrid: Uint8Array | null,
  nextGrid: Uint8Array,
  opts?: {
    meanDiffThreshold?: number;
    cellDeltaCutoff?: number;
    minChangedCellRatio?: number;
  }
): FrameDiffMetrics {
  if (!prevGrid || prevGrid.length !== nextGrid.length || nextGrid.length === 0) {
    return {
      meanAbsDiff: 1,
      changedCellRatio: 1,
      changed: true,
    };
  }

  const meanThreshold = opts?.meanDiffThreshold ?? 0.025;
  const cellCutoff = opts?.cellDeltaCutoff ?? 14;
  const minCellRatio = opts?.minChangedCellRatio ?? 0.035;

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

/**
 * Decides whether freshly recognized OCR text represents a genuinely new subtitle/dialogue line
 * rather than minor OCR jitter on the same static screen frame.
 */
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
  const sim = computeTextSimilarity(cleanPrev, cleanCandidate);
  return sim < similarityThreshold;
}

export function appendCaptionEntry(
  history: ReadonlyArray<ContinuousCaptionEntry>,
  entry: ContinuousCaptionEntry,
  maxItems = 24
): ContinuousCaptionEntry[] {
  const next = [entry, ...history];
  return next.length > maxItems ? next.slice(0, maxItems) : next;
}
