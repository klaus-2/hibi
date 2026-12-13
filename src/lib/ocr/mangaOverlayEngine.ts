import { clampBbox, type NormalizedBbox, type OcrLineBox } from "@/lib/ocrWorkspace";

export type MangaReadingDirection = "rtl-manga" | "ltr-comic";
export type BubbleDetectionMode = "auto" | "light-bubbles" | "dark-boxes";
export type BubbleShape = "ellipse" | "rounded-rect" | "rect";
export type BubbleKind = "speech-bubble" | "dark-box" | "narration" | "sfx" | "manual";
export type BubbleOrientation = "vertical-cjk" | "horizontal";
export type InpaintMode = "auto" | "flat" | "edge-bleed";
export type MangaFontStyle = "comic" | "clean-sans";

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface SampledBackground {
  fill: RgbColor;
  fillHex: string;
  inkHex: string;
  strokeHex: string | null;
  meanLuma: number;
  variance: number;
  isDark: boolean;
  isTextured: boolean;
}

export interface DetectedBubbleRegion {
  id: string;
  bbox: NormalizedBbox;
  shape: BubbleShape;
  kind: BubbleKind;
  confidence: number;
  fillRatio: number;
  inkDensity: number;
  orientation: BubbleOrientation;
}

export interface MangaBubbleItem {
  id: string;
  order: number;
  bbox: NormalizedBbox;
  shape: BubbleShape;
  kind: BubbleKind;
  orientation: BubbleOrientation;
  sourceText: string;
  translatedText: string;
  background: SampledBackground;
  fontScale: number;
  visible: boolean;
  status: "detected" | "ocr" | "translating" | "translated" | "error";
  error?: string;
  confidence: number;
}

export interface BubbleDetectionOptions {
  mode?: BubbleDetectionMode;
  readingDirection?: MangaReadingDirection;
  lightLumaThreshold?: number;
  darkLumaThreshold?: number;
  maxBubbles?: number;
}

export interface FittedTextLine {
  text: string;
  width: number;
  yOffset: number;
  maxWidth: number;
}

export interface FittedTextLayout {
  fontSize: number;
  lineHeight: number;
  lines: FittedTextLine[];
  totalHeight: number;
  truncated: boolean;
}

export interface FitTextOptions {
  minFontPx?: number;
  maxFontPx?: number;
  lineHeightRatio?: number;
  paddingRatioX?: number;
  paddingRatioY?: number;
  fontScale?: number;
}

export interface MangaOverlayRenderStyle {
  inpaintMode: InpaintMode;
  fontStyle: MangaFontStyle;
  overlayOpacity: number;
  showOrderBadges: boolean;
  showBubbleOutlines: boolean;
  selectedBubbleId: string | null;
  hoveredPeekBubbleId: string | null;
}

export const DEFAULT_MANGA_RENDER_STYLE: MangaOverlayRenderStyle = {
  inpaintMode: "auto",
  fontStyle: "comic",
  overlayOpacity: 1,
  showOrderBadges: true,
  showBubbleOutlines: false,
  selectedBubbleId: null,
  hoveredPeekBubbleId: null,
};

/* -------------------------------------------------------------------------- */
/*  1. Color, Luminance & WCAG Contrast Helpers                               */
/* -------------------------------------------------------------------------- */

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex(color: RgbColor): string {
  const toHex = (v: number) => clampByte(v).toString(16).padStart(2, "0");
  return `#${toHex(color.r)}${toHex(color.g)}${toHex(color.b)}`;
}

export function computeRgbLuma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function srgbChannelToLinear(channel: number): number {
  const c = clampByte(channel) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function computeRelativeLuminance(color: RgbColor): number {
  return (
    0.2126 * srgbChannelToLinear(color.r) +
    0.7152 * srgbChannelToLinear(color.g) +
    0.0722 * srgbChannelToLinear(color.b)
  );
}

export function computeContrastRatio(a: RgbColor, b: RgbColor): number {
  const la = computeRelativeLuminance(a);
  const lb = computeRelativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

export function pickReadableInkColor(bg: RgbColor): {
  inkHex: string;
  isDarkBg: boolean;
  contrast: number;
} {
  const darkInk: RgbColor = { r: 23, g: 20, b: 31 };
  const lightInk: RgbColor = { r: 248, g: 249, b: 252 };
  const darkContrast = computeContrastRatio(bg, darkInk);
  const lightContrast = computeContrastRatio(bg, lightInk);
  if (darkContrast >= lightContrast) {
    return { inkHex: "#17141f", isDarkBg: false, contrast: darkContrast };
  }
  return { inkHex: "#f8f9fc", isDarkBg: true, contrast: lightContrast };
}

/* -------------------------------------------------------------------------- */
/*  2. CJK Script Detection, Vertical Normalization & Reading Order           */
/* -------------------------------------------------------------------------- */

const CJK_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\u3400-\u4DBF]/;
const CJK_PUNCT_RE = /[\u3000-\u303F\uFF00-\uFFEF]/;

const VERTICAL_PUNCTUATION_MAP: Readonly<Record<string, string>> = {
  "\uFE30": "\u2025",
  "\uFE31": "\u2014",
  "\uFE32": "\u2013",
  "\uFE35": "\uFF08",
  "\uFE36": "\uFF09",
  "\uFE37": "\uFF5B",
  "\uFE38": "\uFF5D",
  "\uFE39": "\u3014",
  "\uFE3A": "\u3015",
  "\uFE3D": "\u300A",
  "\uFE3E": "\u300B",
  "\uFE3F": "\u3008",
  "\uFE40": "\u3009",
  "\uFE41": "\u300C",
  "\uFE42": "\u300D",
  "\uFE43": "\u300E",
  "\uFE44": "\u300F",
  "\uFE10": "\uFF0C",
  "\uFE11": "\u3001",
  "\uFE12": "\u3002",
  "\uFE13": "\uFF1A",
  "\uFE14": "\uFF1B",
  "\uFE15": "\uFF01",
  "\uFE16": "\uFF1F",
  "\uFE19": "\u2026",
};

export function computeCjkRatio(text: string): number {
  let cjkCount = 0;
  let significantCount = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    significantCount += 1;
    if (CJK_CHAR_RE.test(ch) || CJK_PUNCT_RE.test(ch)) {
      cjkCount += 1;
    }
  }
  return significantCount > 0 ? cjkCount / significantCount : 0;
}

export function isCjkText(text: string): boolean {
  return computeCjkRatio(text) >= 0.35;
}

/**
 * Normalizes OCR text recognized from vertical CJK manga columns:
 * maps vertical presentation punctuation to standard Unicode forms and
 * collapses spurious column line-breaks between adjacent CJK glyphs
 * without mangling spaces between Latin words.
 */
export function normalizeVerticalCjkText(raw: string): string {
  const mapped = Array.from(raw.replace(/\r\n?/g, "\n"))
    .map((ch) => VERTICAL_PUNCTUATION_MAP[ch] ?? ch)
    .join("");

  const lines = mapped
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return "";

  let out = "";
  for (const line of lines) {
    if (!out) {
      out = line;
      continue;
    }
    const prevChar = out[out.length - 1] ?? "";
    const nextChar = line[0] ?? "";
    const cjkBoundary =
      CJK_CHAR_RE.test(prevChar) ||
      CJK_PUNCT_RE.test(prevChar) ||
      CJK_CHAR_RE.test(nextChar) ||
      CJK_PUNCT_RE.test(nextChar);
    out += cjkBoundary ? line : ` ${line}`;
  }

  // Collapse stray spaces injected by OCR between two CJK characters
  return out
    .replace(
      /([\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\u3000-\u303F])[ \t]+(?=[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\u3000-\u303F])/g,
      "$1"
    )
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function detectBubbleOrientation(
  bbox: NormalizedBbox,
  text: string,
  childLines: readonly OcrLineBox[] = [],
  imageWidth = 1,
  imageHeight = 1
): BubbleOrientation {
  const cjk = isCjkText(text);
  const pixelW = Math.max(0.001, bbox.w * (imageWidth > 0 ? imageWidth : 1));
  const pixelH = Math.max(0.001, bbox.h * (imageHeight > 0 ? imageHeight : 1));
  const aspect = pixelH / pixelW;

  if (childLines.length >= 2 && cjk) {
    let verticalLines = 0;
    for (const ln of childLines) {
      const lw = ln.bbox.w * (imageWidth > 0 ? imageWidth : 1);
      const lh = ln.bbox.h * (imageHeight > 0 ? imageHeight : 1);
      if (lh > lw * 1.15) {
        verticalLines += 1;
      }
    }
    if (verticalLines >= Math.ceil(childLines.length / 2)) {
      return "vertical-cjk";
    }
  }

  if (cjk && aspect >= 1.05) {
    return "vertical-cjk";
  }

  if (!text.trim() && aspect >= 1.18) {
    return "vertical-cjk";
  }

  return "horizontal";
}

/**
 * Sorts speech bubbles in authentic comic/manga panel reading order:
 * - Groups bubbles into vertical reading bands/tiers (top to bottom) based on Y-overlap.
 * - Inside each band, orders right-to-left for `rtl-manga` (Japanese/Chinese/Korean vertical manga)
 *   or left-to-right for `ltr-comic` (Western comics, manhwa strips, game UI), breaking tight X ties top-to-bottom.
 */
export function sortBubblesReadingOrder<T extends { bbox: NormalizedBbox }>(
  items: readonly T[],
  direction: MangaReadingDirection
): T[] {
  if (items.length <= 1) return [...items];

  // Start sorted top-to-bottom to form panel tiers cleanly
  const byTop = [...items].sort((a, b) => a.bbox.y - b.bbox.y);
  const tiers: Array<{ minY: number; maxY: number; members: T[] }> = [];

  for (const item of byTop) {
    const itemTop = item.bbox.y;
    const itemBottom = item.bbox.y + item.bbox.h;
    const itemCenterY = itemTop + item.bbox.h * 0.5;

    let bestTier: { minY: number; maxY: number; members: T[] } | null = null;
    let bestOverlap = 0;

    for (const tier of tiers) {
      const overlap = Math.min(tier.maxY, itemBottom) - Math.max(tier.minY, itemTop);
      const minHeight = Math.min(tier.maxY - tier.minY, item.bbox.h);
      const overlapRatio = minHeight > 0 ? overlap / minHeight : 0;
      const tierCenterY = (tier.minY + tier.maxY) * 0.5;
      const closeVertically = Math.abs(itemCenterY - tierCenterY) <= 0.085;

      if ((overlapRatio >= 0.28 || closeVertically) && overlapRatio >= bestOverlap) {
        bestOverlap = Math.max(overlapRatio, 0.01);
        bestTier = tier;
      }
    }

    if (bestTier) {
      bestTier.members.push(item);
      bestTier.minY = Math.min(bestTier.minY, itemTop);
      bestTier.maxY = Math.max(bestTier.maxY, itemBottom);
    } else {
      tiers.push({ minY: itemTop, maxY: itemBottom, members: [item] });
    }
  }

  tiers.sort((a, b) => a.minY - b.minY);

  const ordered: T[] = [];
  for (const tier of tiers) {
    tier.members.sort((a, b) => {
      const ax = a.bbox.x + a.bbox.w * 0.5;
      const bx = b.bbox.x + b.bbox.w * 0.5;
      const ay = a.bbox.y + a.bbox.h * 0.5;
      const by = b.bbox.y + b.bbox.h * 0.5;
      if (Math.abs(ax - bx) < 0.055) {
        return ay - by;
      }
      return direction === "rtl-manga" ? bx - ax : ax - bx;
    });
    ordered.push(...tier.members);
  }

  return ordered;
}

/* -------------------------------------------------------------------------- */
/*  3. Speech-Bubble & Dialogue-Box Detector (Pure RGBA Typed-Array CV)       */
/* -------------------------------------------------------------------------- */

function computeIoU(a: NormalizedBbox, b: NormalizedBbox): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function isBoxContained(inner: NormalizedBbox, outer: NormalizedBbox): boolean {
  const cx = inner.x + inner.w * 0.5;
  const cy = inner.y + inner.h * 0.5;
  return (
    cx >= outer.x &&
    cx <= outer.x + outer.w &&
    cy >= outer.y &&
    cy <= outer.y + outer.h &&
    inner.w * inner.h <= outer.w * outer.h * 0.92
  );
}

/**
 * Downsamples an RGBA buffer to an analysis luma grid (max dimension <= 340px)
 * so connected-component speech-bubble detection runs in <12ms even on 4K pages.
 */
function buildAnalysisLumaGrid(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  maxDim = 340
): { luma: Uint8Array; aw: number; ah: number } {
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const aw = Math.max(16, Math.round(width * scale));
  const ah = Math.max(16, Math.round(height * scale));
  const luma = new Uint8Array(aw * ah);

  for (let y = 0; y < ah; y += 1) {
    const sy = Math.min(height - 1, Math.floor((y / ah) * height));
    const rowOut = y * aw;
    const rowIn = sy * width;
    for (let x = 0; x < aw; x += 1) {
      const sx = Math.min(width - 1, Math.floor((x / aw) * width));
      const idx = (rowIn + sx) * 4;
      luma[rowOut + x] = Math.round(
        computeRgbLuma(rgba[idx] ?? 0, rgba[idx + 1] ?? 0, rgba[idx + 2] ?? 0)
      );
    }
  }

  return { luma, aw, ah };
}

/**
 * Detects manga speech bubbles (enclosed bright regions containing dark text ink)
 * and JRPG/visual-novel dark dialogue boxes (uniform dark regions containing bright text)
 * directly from RGBA pixels using pure typed-array connected-component analysis.
 */
export function detectSpeechBubblesFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options?: BubbleDetectionOptions
): DetectedBubbleRegion[] {
  if (width < 32 || height < 32 || rgba.length < width * height * 4) {
    return [];
  }

  const mode = options?.mode ?? "auto";
  const readingDirection = options?.readingDirection ?? "rtl-manga";
  const lightThreshold = options?.lightLumaThreshold ?? 234;
  const darkThreshold = options?.darkLumaThreshold ?? 72;
  const maxBubbles = options?.maxBubbles ?? 32;

  const { luma, aw, ah } = buildAnalysisLumaGrid(rgba, width, height, 340);
  const totalPixels = aw * ah;
  const candidates: DetectedBubbleRegion[] = [];

  const queue = new Int32Array(totalPixels);

  const runPass = (passKind: "light" | "dark") => {
    const mask = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i += 1) {
      mask[i] =
        passKind === "light"
          ? luma[i] >= lightThreshold
            ? 1
            : 0
          : luma[i] <= darkThreshold
            ? 1
            : 0;
    }

    const visited = new Uint8Array(totalPixels);

    // Flood-fill border-connected background pixels for light pass so page margins/gutters are excluded
    if (passKind === "light") {
      let head = 0;
      let tail = 0;
      const enqueue = (idx: number) => {
        if (mask[idx] === 1 && visited[idx] === 0) {
          visited[idx] = 1;
          queue[tail++] = idx;
        }
      };
      for (let x = 0; x < aw; x += 1) {
        enqueue(x);
        enqueue((ah - 1) * aw + x);
      }
      for (let y = 0; y < ah; y += 1) {
        enqueue(y * aw);
        enqueue(y * aw + (aw - 1));
      }
      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % aw;
        const cy = (cur - cx) / aw;
        if (cx > 0) enqueue(cur - 1);
        if (cx + 1 < aw) enqueue(cur + 1);
        if (cy > 0) enqueue(cur - aw);
        if (cy + 1 < ah) enqueue(cur + aw);
      }
    }

    // Connected components over remaining interior mask pixels
    for (let start = 0; start < totalPixels; start += 1) {
      if (mask[start] === 0 || visited[start] === 1) continue;

      let head = 0;
      let tail = 0;
      visited[start] = 1;
      queue[tail++] = start;

      let minX = aw;
      let minY = ah;
      let maxX = 0;
      let maxY = 0;
      let compArea = 0;
      let touchesEdge = false;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % aw;
        const cy = (cur - cx) / aw;
        compArea += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (cx === 0 || cy === 0 || cx === aw - 1 || cy === ah - 1) {
          touchesEdge = true;
        }

        if (cx > 0) {
          const n = cur - 1;
          if (mask[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cx + 1 < aw) {
          const n = cur + 1;
          if (mask[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy > 0) {
          const n = cur - aw;
          if (mask[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy + 1 < ah) {
          const n = cur + aw;
          if (mask[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const boxArea = bw * bh;
      const areaRatio = boxArea / totalPixels;

      if (bw < Math.max(14, aw * 0.05) || bh < Math.max(14, ah * 0.04)) continue;
      if (areaRatio < 0.006 || areaRatio > (passKind === "dark" ? 0.52 : 0.34)) continue;
      if (passKind === "dark" && touchesEdge && areaRatio > 0.42) continue;

      const aspect = Math.max(bw / bh, bh / bw);
      if (aspect > 7.5) continue;

      // Measure interior text ink density strictly inside the core interior
      // (inscribed ellipse for light bubbles so curved dark outlines at box corners never count as text ink)
      const cxMid = (minX + maxX) * 0.5;
      const cyMid = (minY + maxY) * 0.5;
      const halfW = Math.max(1, bw * 0.5);
      const halfH = Math.max(1, bh * 0.5);
      const insetX = Math.max(2, Math.floor(bw * 0.12));
      const insetY = Math.max(2, Math.floor(bh * 0.12));
      const ix0 = Math.min(maxX, minX + insetX);
      const ix1 = Math.max(ix0, maxX - insetX);
      const iy0 = Math.min(maxY, minY + insetY);
      const iy1 = Math.max(iy0, maxY - insetY);

      let innerTotal = 0;
      let inkPixels = 0;
      for (let y = iy0; y <= iy1; y += 1) {
        const rowOffset = y * aw;
        const ny = (y - cyMid) / halfH;
        const nySq = ny * ny;
        for (let x = ix0; x <= ix1; x += 1) {
          if (passKind === "light") {
            const nx = (x - cxMid) / halfW;
            if (nx * nx + nySq > 0.68) continue;
          }
          innerTotal += 1;
          const lv = luma[rowOffset + x];
          if (passKind === "light") {
            if (lv < 145) inkPixels += 1;
          } else {
            if (lv > 158) inkPixels += 1;
          }
        }
      }

      const inkDensity = innerTotal > 0 ? inkPixels / innerTotal : 0;
      const fillRatio = (compArea + inkPixels) / Math.max(1, boxArea);

      // Must contain actual ink strokes (rules out empty bright panels / flat dark walls)
      if (inkDensity < 0.014 || inkDensity > 0.56) continue;
      if (fillRatio < (passKind === "dark" ? 0.62 : 0.46)) continue;

      // For light bubbles, verify there is a contrasting contour around the outer rim
      let rimContrastCount = 0;
      let rimSamples = 0;
      if (passKind === "light") {
        const rimPad = 2;
        const rx0 = Math.max(0, minX - rimPad);
        const rx1 = Math.min(aw - 1, maxX + rimPad);
        const ry0 = Math.max(0, minY - rimPad);
        const ry1 = Math.min(ah - 1, maxY + rimPad);
        for (let x = rx0; x <= rx1; x += 2) {
          rimSamples += 2;
          if (luma[ry0 * aw + x] < 185) rimContrastCount += 1;
          if (luma[ry1 * aw + x] < 185) rimContrastCount += 1;
        }
        for (let y = ry0; y <= ry1; y += 2) {
          rimSamples += 2;
          if (luma[y * aw + rx0] < 185) rimContrastCount += 1;
          if (luma[y * aw + rx1] < 185) rimContrastCount += 1;
        }
        const rimRatio = rimSamples > 0 ? rimContrastCount / rimSamples : 0;
        if (rimRatio < 0.16) continue;
      }

      // Check corners to distinguish elliptical speech bubbles from rectangular boxes
      let cornersInside = 0;
      const cornerOffsets: ReadonlyArray<[number, number]> = [
        [minX + 1, minY + 1],
        [maxX - 1, minY + 1],
        [minX + 1, maxY - 1],
        [maxX - 1, maxY - 1],
      ];
      for (const [cx, cy] of cornerOffsets) {
        if (cx >= 0 && cx < aw && cy >= 0 && cy < ah && mask[cy * aw + cx] === 1) {
          cornersInside += 1;
        }
      }

      const shape: BubbleShape =
        passKind === "dark"
          ? "rounded-rect"
          : cornersInside <= 1 && fillRatio < 0.9
            ? "ellipse"
            : "rounded-rect";

      const normBbox = clampBbox({
        x: minX / aw,
        y: minY / ah,
        w: bw / aw,
        h: bh / ah,
      });

      const confidence = Math.min(
        0.99,
        Math.round(
          (0.55 + Math.min(0.25, inkDensity * 1.4) + Math.min(0.18, fillRatio * 0.2)) * 100
        ) / 100
      );

      const orientation: BubbleOrientation =
        passKind === "light" && readingDirection === "rtl-manga" && bh / Math.max(1, bw) >= 1.12
          ? "vertical-cjk"
          : "horizontal";

      candidates.push({
        id: `cv-${passKind}-${candidates.length + 1}`,
        bbox: normBbox,
        shape,
        kind: passKind === "dark" ? "dark-box" : "speech-bubble",
        confidence,
        fillRatio: Math.round(fillRatio * 1000) / 1000,
        inkDensity: Math.round(inkDensity * 1000) / 1000,
        orientation,
      });
    }
  };

  if (mode === "auto" || mode === "light-bubbles") {
    runPass("light");
  }
  if (mode === "auto" || mode === "dark-boxes") {
    runPass("dark");
  }

  // Non-maximum suppression & containment cleanup
  candidates.sort((a, b) => b.confidence - a.confidence);
  const kept: DetectedBubbleRegion[] = [];
  for (const cand of candidates) {
    const duplicate = kept.some(
      (existing) =>
        computeIoU(existing.bbox, cand.bbox) > 0.55 ||
        isBoxContained(cand.bbox, existing.bbox)
    );
    if (!duplicate) {
      kept.push(cand);
    }
  }

  return sortBubblesReadingOrder(kept, readingDirection).slice(0, maxBubbles);
}

/* -------------------------------------------------------------------------- */
/*  4. Background Color Sampling & Lightweight RGBA Inpainting                */
/* -------------------------------------------------------------------------- */

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Samples the clean background fill color inside a bubble's inner perimeter band,
 * filtering out dark/bright ink strokes via luminance quartile trimming so the
 * original text ink never pollutes the sampled bubble color.
 */
export function sampleBubbleBackground(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  bbox: NormalizedBbox,
  shape: BubbleShape = "ellipse"
): SampledBackground {
  const x0 = Math.max(0, Math.floor(bbox.x * width));
  const y0 = Math.max(0, Math.floor(bbox.y * height));
  const x1 = Math.min(width - 1, Math.ceil((bbox.x + bbox.w) * width));
  const y1 = Math.min(height - 1, Math.ceil((bbox.y + bbox.h) * height));
  const bw = Math.max(1, x1 - x0);
  const bh = Math.max(1, y1 - y0);

  const cx = x0 + bw * 0.5;
  const cy = y0 + bh * 0.5;
  const rx = Math.max(1, bw * 0.5);
  const ry = Math.max(1, bh * 0.5);

  const stepX = Math.max(1, Math.floor(bw / 24));
  const stepY = Math.max(1, Math.floor(bh / 24));

  const samples: Array<{ r: number; g: number; b: number; luma: number }> = [];

  for (let y = y0; y <= y1; y += stepY) {
    for (let x = x0; x <= x1; x += stepX) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;

      // Keep pixels in the inner ring (inside bubble border, avoiding center ink mass)
      if (shape === "ellipse") {
        const rSq = nx * nx + ny * ny;
        if (rSq > 0.86 || rSq < 0.25) continue;
      } else {
        const edgeDist = Math.max(Math.abs(nx), Math.abs(ny));
        if (edgeDist > 0.92 || edgeDist < 0.56) continue;
      }

      const idx = (y * width + x) * 4;
      const r = rgba[idx] ?? 255;
      const g = rgba[idx + 1] ?? 255;
      const b = rgba[idx + 2] ?? 255;
      samples.push({ r, g, b, luma: computeRgbLuma(r, g, b) });
    }
  }

  // Fallback to full interior sample for very small regions
  if (samples.length < 8) {
    for (let y = y0; y <= y1; y += Math.max(1, Math.floor(bh / 8))) {
      for (let x = x0; x <= x1; x += Math.max(1, Math.floor(bw / 8))) {
        const idx = (y * width + x) * 4;
        const r = rgba[idx] ?? 255;
        const g = rgba[idx + 1] ?? 255;
        const b = rgba[idx + 2] ?? 255;
        samples.push({ r, g, b, luma: computeRgbLuma(r, g, b) });
      }
    }
  }

  if (samples.length === 0) {
    return {
      fill: { r: 255, g: 255, b: 255 },
      fillHex: "#ffffff",
      inkHex: "#17141f",
      strokeHex: null,
      meanLuma: 255,
      variance: 0,
      isDark: false,
      isTextured: false,
    };
  }

  samples.sort((a, b) => a.luma - b.luma);
  const rawMedianLuma = samples[Math.floor(samples.length / 2)].luma;
  const isDark = rawMedianLuma < 126;

  // Trim ink outliers: on light bubbles, keep upper 60% luma; on dark boxes, keep lower 60% luma
  const cleanSlice = isDark
    ? samples.slice(0, Math.max(1, Math.ceil(samples.length * 0.6)))
    : samples.slice(Math.floor(samples.length * 0.4));

  const fill: RgbColor = {
    r: clampByte(medianOf(cleanSlice.map((s) => s.r))),
    g: clampByte(medianOf(cleanSlice.map((s) => s.g))),
    b: clampByte(medianOf(cleanSlice.map((s) => s.b))),
  };

  const meanLuma =
    cleanSlice.reduce((acc, item) => acc + item.luma, 0) / Math.max(1, cleanSlice.length);
  const variance = Math.sqrt(
    cleanSlice.reduce((acc, item) => acc + (item.luma - meanLuma) ** 2, 0) /
      Math.max(1, cleanSlice.length)
  );

  const isTextured = variance > 24;
  const { inkHex, isDarkBg } = pickReadableInkColor(fill);
  const strokeHex = isTextured ? (isDarkBg ? "rgba(15, 13, 24, 0.85)" : "rgba(255, 255, 255, 0.9)") : null;

  return {
    fill,
    fillHex: rgbToHex(fill),
    inkHex,
    strokeHex,
    meanLuma: Math.round(meanLuma * 10) / 10,
    variance: Math.round(variance * 10) / 10,
    isDark: isDarkBg,
    isTextured,
  };
}

function computeBubbleMaskAlpha(
  nx: number,
  ny: number,
  shape: BubbleShape,
  featherRatio: number
): number {
  if (shape === "ellipse") {
    const dist = Math.sqrt(nx * nx + ny * ny);
    const innerEdge = 1 - featherRatio;
    if (dist <= innerEdge) return 1;
    if (dist >= 1) return 0;
    return 1 - (dist - innerEdge) / Math.max(0.001, featherRatio);
  }

  // Rounded-rect / rect signed distance in normalized [-1..1] box coordinates
  const corner = shape === "rounded-rect" ? 0.22 : 0.02;
  const qx = Math.max(0, Math.abs(nx) - (1 - corner));
  const qy = Math.max(0, Math.abs(ny) - (1 - corner));
  const outsideDist = Math.sqrt(qx * qx + qy * qy) - corner;
  const insideDist = Math.min(Math.max(Math.abs(nx) - 1, Math.abs(ny) - 1), 0);
  const sdf = outsideDist > 0 ? outsideDist : insideDist;

  if (sdf <= -featherRatio) return 1;
  if (sdf >= 0) return 0;
  return -sdf / Math.max(0.001, featherRatio);
}

/**
 * Lightweight, edge-preserving in-place inpainting directly on an RGBA buffer:
 * - Insets slightly from the detected bubble perimeter so drawn speech-bubble outlines stay crisp.
 * - Uses feathered flat background fill for clean comic bubbles (`flat` or low-variance `auto`).
 * - Uses smooth 2D perimeter-bleed interpolation for gradients / textured game HUD boxes (`edge-bleed` or high-variance `auto`).
 */
export function inpaintBubbleRegionRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: NormalizedBbox,
  shape: BubbleShape,
  bg: SampledBackground,
  mode: InpaintMode = "auto",
  opacity = 1
): void {
  const safeOpacity = Math.max(0, Math.min(1, opacity));
  if (safeOpacity <= 0 || width <= 0 || height <= 0) return;

  const rawX0 = bbox.x * width;
  const rawY0 = bbox.y * height;
  const rawW = bbox.w * width;
  const rawH = bbox.h * height;
  const insetPxX =
    shape === "ellipse"
      ? rawW * 0.055
      : Math.min(7, Math.max(3, rawW * 0.012));
  const insetPxY =
    shape === "ellipse"
      ? rawH * 0.055
      : Math.min(7, Math.max(3, rawH * 0.025));

  const x0 = Math.max(0, Math.floor(rawX0 + insetPxX));
  const y0 = Math.max(0, Math.floor(rawY0 + insetPxY));
  const x1 = Math.min(width - 1, Math.ceil(rawX0 + rawW - insetPxX));
  const y1 = Math.min(height - 1, Math.ceil(rawY0 + rawH - insetPxY));

  const bw = Math.max(1, x1 - x0);
  const bh = Math.max(1, y1 - y0);
  const cx = x0 + bw * 0.5;
  const cy = y0 + bh * 0.5;
  const rx = Math.max(1, bw * 0.5);
  const ry = Math.max(1, bh * 0.5);

  const useEdgeBleed = mode === "edge-bleed" || (mode === "auto" && bg.isTextured);
  const featherRatio =
    shape === "ellipse"
      ? Math.min(0.14, Math.max(0.05, 6 / Math.max(bw, bh)))
      : Math.min(0.04, Math.max(0.012, 4 / Math.max(bw, bh)));

  // Snapshot perimeter colors for edge-bleed interpolation, replacing ink pixels on the rim with bg.fill
  const readCleanRimPixel = (px: number, py: number): RgbColor => {
    const clampedX = Math.max(0, Math.min(width - 1, px));
    const clampedY = Math.max(0, Math.min(height - 1, py));
    const idx = (clampedY * width + clampedX) * 4;
    const r = rgba[idx] ?? bg.fill.r;
    const g = rgba[idx + 1] ?? bg.fill.g;
    const b = rgba[idx + 2] ?? bg.fill.b;
    const luma = computeRgbLuma(r, g, b);
    if (Math.abs(luma - bg.meanLuma) > 58) {
      return bg.fill;
    }
    return { r, g, b };
  };

  let topRim: RgbColor[] = [];
  let bottomRim: RgbColor[] = [];
  let leftRim: RgbColor[] = [];
  let rightRim: RgbColor[] = [];

  if (useEdgeBleed) {
    topRim = Array.from({ length: bw + 1 }, (_, i) => readCleanRimPixel(x0 + i, y0));
    bottomRim = Array.from({ length: bw + 1 }, (_, i) => readCleanRimPixel(x0 + i, y1));
    leftRim = Array.from({ length: bh + 1 }, (_, i) => readCleanRimPixel(x0, y0 + i));
    rightRim = Array.from({ length: bh + 1 }, (_, i) => readCleanRimPixel(x1, y0 + i));
  }

  for (let y = y0; y <= y1; y += 1) {
    const ny = (y - cy) / ry;
    const ty = (y - y0) / bh;
    const rowIdx = y * width;

    for (let x = x0; x <= x1; x += 1) {
      const nx = (x - cx) / rx;
      const maskAlpha = computeBubbleMaskAlpha(nx, ny, shape, featherRatio) * safeOpacity;
      if (maskAlpha <= 0.005) continue;

      let targetR = bg.fill.r;
      let targetG = bg.fill.g;
      let targetB = bg.fill.b;

      if (useEdgeBleed) {
        const tx = (x - x0) / bw;
        const ix = Math.min(bw, x - x0);
        const iy = Math.min(bh, y - y0);
        const top = topRim[ix];
        const bot = bottomRim[ix];
        const lft = leftRim[iy];
        const rgt = rightRim[iy];
        const horizR = lft.r * (1 - tx) + rgt.r * tx;
        const horizG = lft.g * (1 - tx) + rgt.g * tx;
        const horizB = lft.b * (1 - tx) + rgt.b * tx;
        const vertR = top.r * (1 - ty) + bot.r * ty;
        const vertG = top.g * (1 - ty) + bot.g * ty;
        const vertB = top.b * (1 - ty) + bot.b * ty;
        targetR = 0.5 * ((horizR + vertR) * 0.5) + 0.5 * bg.fill.r;
        targetG = 0.5 * ((horizG + vertG) * 0.5) + 0.5 * bg.fill.g;
        targetB = 0.5 * ((horizB + vertB) * 0.5) + 0.5 * bg.fill.b;
      }

      const idx = (rowIdx + x) * 4;
      const inv = 1 - maskAlpha;
      rgba[idx] = clampByte(rgba[idx] * inv + targetR * maskAlpha);
      rgba[idx + 1] = clampByte(rgba[idx + 1] * inv + targetG * maskAlpha);
      rgba[idx + 2] = clampByte(rgba[idx + 2] * inv + targetB * maskAlpha);
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  5. OCR Line Clustering -> Unified Speech Bubbles                          */
/* -------------------------------------------------------------------------- */

function bboxContainsCenter(outer: NormalizedBbox, inner: NormalizedBbox): boolean {
  const cx = inner.x + inner.w * 0.5;
  const cy = inner.y + inner.h * 0.5;
  const padX = outer.w * 0.08;
  const padY = outer.h * 0.08;
  return (
    cx >= outer.x - padX &&
    cx <= outer.x + outer.w + padX &&
    cy >= outer.y - padY &&
    cy <= outer.y + outer.h + padY
  );
}

/**
 * Merges CV-detected speech bubbles with structured OCR line boxes:
 * - Multiple OCR lines inside the same speech bubble combine into a single bubble.
 * - Vertical CJK lines inside a bubble are joined right-to-left & normalized cleanly.
 * - Unmatched OCR lines outside CV bubbles are spatially clustered into narration/SFX overlays.
 */
export function mergeOcrLinesIntoBubbles(
  cvBubbles: readonly DetectedBubbleRegion[],
  ocrLines: readonly OcrLineBox[],
  rgba: Uint8ClampedArray | Uint8Array | null,
  imageWidth: number,
  imageHeight: number,
  readingDirection: MangaReadingDirection = "rtl-manga"
): MangaBubbleItem[] {
  const assignedLines = new Map<string, OcrLineBox[]>();
  for (const bubble of cvBubbles) {
    assignedLines.set(bubble.id, []);
  }

  const unmatched: OcrLineBox[] = [];
  for (const line of ocrLines) {
    let bestBubble: DetectedBubbleRegion | null = null;
    let bestScore = 0;

    for (const bubble of cvBubbles) {
      if (!bboxContainsCenter(bubble.bbox, line.bbox)) continue;
      const iou = computeIoU(bubble.bbox, line.bbox);
      const areaScore = 1 / Math.max(0.001, bubble.bbox.w * bubble.bbox.h);
      const score = iou + areaScore * 0.0001;
      if (score > bestScore) {
        bestScore = score;
        bestBubble = bubble;
      }
    }

    if (bestBubble) {
      assignedLines.get(bestBubble.id)?.push(line);
    } else {
      unmatched.push(line);
    }
  }

  const items: MangaBubbleItem[] = [];

  const sampleOrDefault = (bbox: NormalizedBbox, shape: BubbleShape): SampledBackground => {
    if (rgba && imageWidth > 0 && imageHeight > 0) {
      return sampleBubbleBackground(rgba, imageWidth, imageHeight, bbox, shape);
    }
    return {
      fill: { r: 255, g: 255, b: 255 },
      fillHex: "#ffffff",
      inkHex: "#17141f",
      strokeHex: null,
      meanLuma: 255,
      variance: 0,
      isDark: false,
      isTextured: false,
    };
  };

  for (const bubble of cvBubbles) {
    const matched = assignedLines.get(bubble.id) ?? [];
    const previewText = matched.map((l) => l.text).join("\n");
    const orientation =
      matched.length > 0
        ? detectBubbleOrientation(bubble.bbox, previewText, matched, imageWidth, imageHeight)
        : bubble.orientation;

    const orderedLines = [...matched].sort((a, b) => {
      if (orientation === "vertical-cjk") {
        const ax = a.bbox.x + a.bbox.w * 0.5;
        const bx = b.bbox.x + b.bbox.w * 0.5;
        if (Math.abs(ax - bx) > 0.015) return bx - ax;
        return a.bbox.y - b.bbox.y;
      }
      if (Math.abs(a.bbox.y - b.bbox.y) > 0.012) return a.bbox.y - b.bbox.y;
      return a.bbox.x - b.bbox.x;
    });

    const rawText = orderedLines.map((l) => l.text.trim()).filter(Boolean).join("\n");
    const sourceText =
      orientation === "vertical-cjk" || isCjkText(rawText)
        ? normalizeVerticalCjkText(rawText)
        : rawText.replace(/\n+/g, " ").replace(/\s{2,}/g, " ").trim();

    items.push({
      id: bubble.id,
      order: 0,
      bbox: bubble.bbox,
      shape: bubble.shape,
      kind: bubble.kind,
      orientation,
      sourceText,
      translatedText: "",
      background: sampleOrDefault(bubble.bbox, bubble.shape),
      fontScale: 1,
      visible: true,
      status: sourceText ? "ocr" : "detected",
      confidence: bubble.confidence,
    });
  }

  // Cluster remaining unmatched OCR lines into nearby text blocks (SFX / narration)
  const clusters: OcrLineBox[][] = [];
  for (const line of unmatched) {
    let targetCluster: OcrLineBox[] | null = null;
    for (const cluster of clusters) {
      const near = cluster.some((member) => {
        const hGap = Math.max(
          0,
          Math.max(member.bbox.x - (line.bbox.x + line.bbox.w), line.bbox.x - (member.bbox.x + member.bbox.w))
        );
        const vGap = Math.max(
          0,
          Math.max(member.bbox.y - (line.bbox.y + line.bbox.h), line.bbox.y - (member.bbox.y + member.bbox.h))
        );
        const maxH = Math.max(member.bbox.h, line.bbox.h);
        return hGap <= 0.045 && vGap <= Math.max(0.035, maxH * 1.15);
      });
      if (near) {
        targetCluster = cluster;
        break;
      }
    }
    if (targetCluster) {
      targetCluster.push(line);
    } else {
      clusters.push([line]);
    }
  }

  for (let i = 0; i < clusters.length; i += 1) {
    const cluster = clusters[i];
    const minX = Math.min(...cluster.map((l) => l.bbox.x));
    const minY = Math.min(...cluster.map((l) => l.bbox.y));
    const maxX = Math.max(...cluster.map((l) => l.bbox.x + l.bbox.w));
    const maxY = Math.max(...cluster.map((l) => l.bbox.y + l.bbox.h));

    const padX = Math.max(0.01, (maxX - minX) * 0.12);
    const padY = Math.max(0.01, (maxY - minY) * 0.15);
    const bbox = clampBbox({
      x: Math.max(0, minX - padX),
      y: Math.max(0, minY - padY),
      w: Math.min(1, maxX - minX + padX * 2),
      h: Math.min(1, maxY - minY + padY * 2),
    });

    const preview = cluster.map((l) => l.text).join("\n");
    const orientation = detectBubbleOrientation(bbox, preview, cluster);
    const ordered = [...cluster].sort((a, b) =>
      orientation === "vertical-cjk"
        ? b.bbox.x - a.bbox.x || a.bbox.y - b.bbox.y
        : a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x
    );
    const rawText = ordered.map((l) => l.text.trim()).filter(Boolean).join("\n");
    const sourceText =
      orientation === "vertical-cjk" || isCjkText(rawText)
        ? normalizeVerticalCjkText(rawText)
        : rawText.replace(/\n+/g, " ").replace(/\s{2,}/g, " ").trim();

    if (!sourceText) continue;

    items.push({
      id: `ocr-block-${i + 1}`,
      order: 0,
      bbox,
      shape: "rounded-rect",
      kind: cluster.length === 1 && sourceText.length <= 12 ? "sfx" : "narration",
      orientation,
      sourceText,
      translatedText: "",
      background: sampleOrDefault(bbox, "rounded-rect"),
      fontScale: 1,
      visible: true,
      status: "ocr",
      confidence:
        Math.round(
          (cluster.reduce((sum, l) => sum + (l.confidence || 0.75), 0) / cluster.length) * 100
        ) / 100,
    });
  }

  return sortBubblesReadingOrder(items, readingDirection).map((item, idx) => ({
    ...item,
    order: idx + 1,
  }));
}

/* -------------------------------------------------------------------------- */
/*  6. Ellipse-Aware Auto-Fitted Typography Engine                            */
/* -------------------------------------------------------------------------- */

export type TextWidthMeasurer = (text: string, fontSizePx: number) => number;

/**
 * Deterministic fallback width measurer for Node.js unit tests or headless layout passes.
 */
export function estimateTextWidthPx(text: string, fontSizePx: number): number {
  let width = 0;
  for (const ch of text) {
    if (CJK_CHAR_RE.test(ch) || CJK_PUNCT_RE.test(ch)) {
      width += fontSizePx * 1.02;
    } else if (ch === " ") {
      width += fontSizePx * 0.32;
    } else if (/[ilI1.,!|'`]/.test(ch)) {
      width += fontSizePx * 0.36;
    } else if (/[MW@#%&]/.test(ch)) {
      width += fontSizePx * 0.82;
    } else {
      width += fontSizePx * 0.58;
    }
  }
  return width;
}

function tokenizeForWrap(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (isCjkText(clean) && !clean.includes(" ")) {
    return Array.from(clean);
  }
  return clean.split(" ");
}

function wrapTokensToWidths(
  tokens: readonly string[],
  joiner: string,
  fontSizePx: number,
  lineMaxWidths: readonly number[],
  measureWidth: TextWidthMeasurer
): { lines: Array<{ text: string; width: number; maxWidth: number }>; overflow: boolean } {
  const lines: Array<{ text: string; width: number; maxWidth: number }> = [];
  let lineIdx = 0;
  let current = "";
  let currentW = 0;
  let forcedWordBreak = false;

  const getMaxW = (idx: number): number =>
    lineMaxWidths[Math.min(idx, lineMaxWidths.length - 1)] ?? 40;

  for (const token of tokens) {
    const limit = getMaxW(lineIdx);
    const candidate = current ? `${current}${joiner}${token}` : token;
    const candidateW = measureWidth(candidate, fontSizePx);

    if (candidateW <= limit || !current) {
      if (!current && candidateW > limit && token.length > 3) {
        // Hard-split oversized single word only as fallback; flag overflow so binary search shrinks font
        forcedWordBreak = true;
        let chunk = "";
        for (const ch of token) {
          const nextChunk = chunk + ch;
          if (chunk && measureWidth(nextChunk, fontSizePx) > limit) {
            lines.push({
              text: chunk,
              width: measureWidth(chunk, fontSizePx),
              maxWidth: limit,
            });
            lineIdx += 1;
            chunk = ch;
          } else {
            chunk = nextChunk;
          }
        }
        current = chunk;
        currentW = measureWidth(current, fontSizePx);
      } else {
        current = candidate;
        currentW = candidateW;
      }
    } else {
      lines.push({ text: current, width: currentW, maxWidth: limit });
      lineIdx += 1;
      const nextLimit = getMaxW(lineIdx);
      if (measureWidth(token, fontSizePx) > nextLimit && token.length > 3) {
        forcedWordBreak = true;
      }
      current = token;
      currentW = measureWidth(current, fontSizePx);
    }
  }

  if (current) {
    const limit = getMaxW(lineIdx);
    lines.push({ text: current, width: currentW, maxWidth: limit });
  }

  // Balance ugly 1-word orphan last line if moving last word of penultimate line fits nicely
  if (joiner === " " && lines.length >= 2) {
    const last = lines[lines.length - 1];
    const prev = lines[lines.length - 2];
    const prevWords = prev.text.split(" ");
    const lastWords = last.text.split(" ");
    if (lastWords.length === 1 && prevWords.length >= 3) {
      const moved = prevWords[prevWords.length - 1];
      const nextPrevText = prevWords.slice(0, -1).join(" ");
      const nextLastText = `${moved} ${last.text}`;
      const nextPrevW = measureWidth(nextPrevText, fontSizePx);
      const nextLastW = measureWidth(nextLastText, fontSizePx);
      if (nextPrevW <= prev.maxWidth && nextLastW <= last.maxWidth) {
        lines[lines.length - 2] = { ...prev, text: nextPrevText, width: nextPrevW };
        lines[lines.length - 1] = { ...last, text: nextLastText, width: nextLastW };
      }
    }
  }

  const overflow =
    forcedWordBreak ||
    lines.length > lineMaxWidths.length ||
    lines.some((ln) => ln.width > ln.maxWidth * 1.02);

  return { lines, overflow };
}

/**
 * Binary-searches the largest crisp font size that fits `text` inside the bubble's
 * inscribed safe area (accounting for curved ellipse chords per line so translated
 * lettering hugs speech-bubble contours cleanly without clipping).
 */
export function fitTextInBubble(
  text: string,
  bubbleWidthPx: number,
  bubbleHeightPx: number,
  shape: BubbleShape,
  measureWidth: TextWidthMeasurer = estimateTextWidthPx,
  options?: FitTextOptions
): FittedTextLayout {
  const cleanText = text.replace(/\s+/g, " ").trim();
  const minFont = Math.max(8, Math.round(options?.minFontPx ?? 10));
  const maxFont = Math.max(minFont, Math.round(options?.maxFontPx ?? 34));
  const lineHeightRatio = options?.lineHeightRatio ?? 1.22;
  const padXRatio = options?.paddingRatioX ?? (shape === "ellipse" ? 0.14 : 0.1);
  const padYRatio = options?.paddingRatioY ?? (shape === "ellipse" ? 0.14 : 0.1);
  const scaleBias = Math.max(0.65, Math.min(1.45, options?.fontScale ?? 1));

  if (!cleanText || bubbleWidthPx <= 8 || bubbleHeightPx <= 8) {
    return { fontSize: minFont, lineHeight: minFont * lineHeightRatio, lines: [], totalHeight: 0, truncated: false };
  }

  const safeW = Math.max(20, bubbleWidthPx * (1 - padXRatio * 2));
  const safeH = Math.max(16, bubbleHeightPx * (1 - padYRatio * 2));
  const tokens = tokenizeForWrap(cleanText);
  const joiner = isCjkText(cleanText) && !cleanText.includes(" ") ? "" : " ";

  const evaluateFontSize = (
    fontSize: number
  ): { fits: boolean; lines: FittedTextLine[]; lineHeight: number; totalHeight: number } => {
    const lineHeight = fontSize * lineHeightRatio;
    const maxLineCount = Math.max(1, Math.floor(safeH / lineHeight));

    // Compute per-line chord widths for the estimated line stack
    const computeWidthsForCount = (count: number): number[] => {
      const stackH = count * lineHeight;
      const startY = -stackH * 0.5 + lineHeight * 0.5;
      const widths: number[] = [];
      for (let i = 0; i < count; i += 1) {
        if (shape === "ellipse") {
          const yCenter = startY + i * lineHeight;
          const normY = Math.min(0.95, Math.abs(yCenter) / Math.max(1, safeH * 0.56));
          const chordFactor = Math.sqrt(Math.max(0.32, 1 - normY * normY));
          widths.push(Math.max(18, safeW * chordFactor));
        } else {
          widths.push(safeW);
        }
      }
      return widths;
    };

    const maxWidths = computeWidthsForCount(maxLineCount);
    const wrapped = wrapTokensToWidths(tokens, joiner, fontSize, maxWidths, measureWidth);

    // Re-evaluate exact chord widths for the actual wrapped line count when elliptical
    let finalLines = wrapped.lines;
    let fits = !wrapped.overflow && finalLines.length * lineHeight <= safeH + 0.5;

    if (shape === "ellipse" && finalLines.length > 0 && finalLines.length <= maxLineCount) {
      const tightWidths = computeWidthsForCount(finalLines.length);
      const refined = wrapTokensToWidths(tokens, joiner, fontSize, tightWidths, measureWidth);
      if (!refined.overflow && refined.lines.length * lineHeight <= safeH + 0.5) {
        finalLines = refined.lines;
        fits = true;
      } else {
        fits = false;
      }
    }

    const totalHeight = finalLines.length * lineHeight;
    const startY = -totalHeight * 0.5 + lineHeight * 0.5;

    return {
      fits,
      lineHeight,
      totalHeight,
      lines: finalLines.map((ln, idx) => ({
        text: ln.text,
        width: ln.width,
        maxWidth: ln.maxWidth,
        yOffset: startY + idx * lineHeight,
      })),
    };
  };

  let lo = minFont;
  let hi = Math.min(maxFont, Math.max(minFont, Math.floor(safeH * 0.72)));
  let bestSize = minFont;
  let bestEval = evaluateFontSize(minFont);

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) * 0.5);
    const attempt = evaluateFontSize(mid);
    if (attempt.fits) {
      bestSize = mid;
      bestEval = attempt;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // Apply user fontScale override while clamping safely
  const targetSize = Math.max(minFont, Math.min(maxFont, Math.round(bestSize * scaleBias)));
  if (targetSize !== bestSize) {
    const scaled = evaluateFontSize(targetSize);
    if (scaled.fits || scaleBias < 1) {
      bestSize = targetSize;
      bestEval = scaled;
    }
  }

  // If still overflowing at minFont, truncate cleanly with ellipsis
  let truncated = false;
  let lines = bestEval.lines;
  const maxLinesAtMin = Math.max(1, Math.floor(safeH / bestEval.lineHeight));
  if (lines.length > maxLinesAtMin) {
    truncated = true;
    lines = lines.slice(0, maxLinesAtMin);
    const lastIdx = lines.length - 1;
    if (lastIdx >= 0) {
      const clipped = lines[lastIdx].text.replace(/\s+\S*$/, "").trim();
      lines[lastIdx] = {
        ...lines[lastIdx],
        text: `${clipped || lines[lastIdx].text.slice(0, 8)}...`,
      };
    }
  }

  const totalHeight = lines.length * bestEval.lineHeight;
  const startY = -totalHeight * 0.5 + bestEval.lineHeight * 0.5;

  return {
    fontSize: bestSize,
    lineHeight: bestEval.lineHeight,
    lines: lines.map((ln, idx) => ({
      ...ln,
      yOffset: startY + idx * bestEval.lineHeight,
    })),
    totalHeight,
    truncated,
  };
}

/* -------------------------------------------------------------------------- */
/*  7. High-DPI Canvas Compositor (Inpainting + Auto-Fitted Translated Text)  */
/* -------------------------------------------------------------------------- */

export function resolveMangaFontFamily(style: MangaFontStyle): string {
  if (style === "comic") {
    return '"Comic Sans MS", "Bangers", "Plus Jakarta Sans", "Segoe UI", sans-serif';
  }
  return '"Plus Jakarta Sans", "IBM Plex Sans", "Segoe UI", system-ui, sans-serif';
}

/**
 * Composites the original image, lightweight per-bubble inpainting, and auto-fitted
 * translated typography onto a target 2D canvas context.
 */
export function renderMangaOverlayOnCanvas(
  ctx: CanvasRenderingContext2D,
  sourceImage: CanvasImageSource,
  width: number,
  height: number,
  bubbles: readonly MangaBubbleItem[],
  style: MangaOverlayRenderStyle
): void {
  if (width <= 0 || height <= 0) return;

  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(sourceImage, 0, 0, width, height);

  const activeBubbles = bubbles.filter(
    (b) => b.visible && b.id !== style.hoveredPeekBubbleId
  );

  // Step 1: Lightweight inpainting directly onto the composited pixels for bubbles with translated text
  const toInpaint = activeBubbles.filter((b) => b.translatedText.trim().length > 0);
  if (toInpaint.length > 0 && style.overlayOpacity > 0.01) {
    const imgData = ctx.getImageData(0, 0, width, height);
    for (const bubble of toInpaint) {
      inpaintBubbleRegionRgba(
        imgData.data,
        width,
        height,
        bubble.bbox,
        bubble.shape,
        bubble.background,
        style.inpaintMode,
        style.overlayOpacity
      );
    }
    ctx.putImageData(imgData, 0, 0);
  }

  // Step 2: Render auto-fitted translated text inside each active bubble
  const fontFamily = resolveMangaFontFamily(style.fontStyle);
  for (const bubble of toInpaint) {
    const bx = bubble.bbox.x * width;
    const by = bubble.bbox.y * height;
    const bw = bubble.bbox.w * width;
    const bh = bubble.bbox.h * height;
    const cx = bx + bw * 0.5;
    const cy = by + bh * 0.5;

    const fontWeight = style.fontStyle === "comic" ? "700" : "600";
    const measure: TextWidthMeasurer = (str, px) => {
      ctx.font = `${fontWeight} ${px}px ${fontFamily}`;
      return ctx.measureText(str).width;
    };

    const fitted = fitTextInBubble(
      bubble.translatedText,
      bw,
      bh,
      bubble.shape,
      measure,
      {
        minFontPx: Math.max(10, Math.round(Math.min(width, height) * 0.013)),
        maxFontPx: Math.min(28, Math.max(16, Math.round(Math.min(bw, bh) * 0.22))),
        fontScale: bubble.fontScale,
      }
    );

    ctx.save();
    ctx.globalAlpha = style.overlayOpacity;
    ctx.font = `${fontWeight} ${fitted.fontSize}px ${fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = bubble.background.inkHex;

    // Clip to bubble interior so text can never spill outside the balloon
    ctx.beginPath();
    if (bubble.shape === "ellipse") {
      ctx.ellipse(cx, cy, bw * 0.46, bh * 0.46, 0, 0, Math.PI * 2);
    } else {
      const r = bubble.shape === "rounded-rect" ? Math.min(14, bw * 0.12, bh * 0.12) : 2;
      ctx.roundRect(bx + 2, by + 2, Math.max(4, bw - 4), Math.max(4, bh - 4), r);
    }
    ctx.clip();

    for (const line of fitted.lines) {
      const ly = cy + line.yOffset;
      if (bubble.background.strokeHex) {
        ctx.lineJoin = "round";
        ctx.lineWidth = Math.max(2.5, fitted.fontSize * 0.16);
        ctx.strokeStyle = bubble.background.strokeHex;
        ctx.strokeText(line.text, cx, ly);
      }
      ctx.fillText(line.text, cx, ly);
    }
    ctx.restore();
  }

  // Step 3: Optional interactive outlines & reading-order badges
  for (const bubble of bubbles) {
    const bx = bubble.bbox.x * width;
    const by = bubble.bbox.y * height;
    const bw = bubble.bbox.w * width;
    const bh = bubble.bbox.h * height;
    const isSelected = bubble.id === style.selectedBubbleId;
    const isPeeking = bubble.id === style.hoveredPeekBubbleId;

    if (style.showBubbleOutlines || isSelected || isPeeking || !bubble.translatedText.trim()) {
      ctx.save();
      ctx.strokeStyle = isSelected
        ? "#a78bfa"
        : isPeeking
          ? "#38bdf8"
          : bubble.visible
            ? "rgba(167, 139, 250, 0.72)"
            : "rgba(148, 163, 184, 0.45)";
      ctx.lineWidth = isSelected ? 2.5 : 1.5;
      if (!bubble.visible || isPeeking) {
        ctx.setLineDash([5, 4]);
      }
      ctx.beginPath();
      if (bubble.shape === "ellipse") {
        ctx.ellipse(bx + bw * 0.5, by + bh * 0.5, bw * 0.5, bh * 0.5, 0, 0, Math.PI * 2);
      } else {
        ctx.roundRect(bx, by, bw, bh, 8);
      }
      ctx.stroke();
      ctx.restore();
    }

    if (style.showOrderBadges && bubble.order > 0) {
      const badgeRadius = Math.max(10, Math.min(14, Math.round(width * 0.015)));
      const badgeX = Math.max(badgeRadius + 2, bx + bw - badgeRadius * 0.4);
      const badgeY = Math.max(badgeRadius + 2, by + badgeRadius * 0.4);

      ctx.save();
      ctx.beginPath();
      ctx.arc(badgeX, badgeY, badgeRadius, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? "#7c3aed" : "#2a2338";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#f8f9fc";
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.font = `700 ${Math.round(badgeRadius * 1.05)}px "JetBrains Mono", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(bubble.order), badgeX, badgeY + 0.5);
      ctx.restore();
    }
  }
}

/**
 * Crops a single normalized bubble region from a source canvas into a PNG data URL
 * with contrast padding so OCR engines can read individual speech bubbles accurately.
 */
export function cropBubbleToDataUrl(
  sourceCanvas: HTMLCanvasElement,
  bbox: NormalizedBbox,
  padPx = 8
): { dataUrl: string; width: number; height: number } {
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;
  const sx = Math.max(0, Math.floor(bbox.x * sw));
  const sy = Math.max(0, Math.floor(bbox.y * sh));
  const cw = Math.max(16, Math.min(sw - sx, Math.ceil(bbox.w * sw)));
  const ch = Math.max(16, Math.min(sh - sy, Math.ceil(bbox.h * sh)));

  const scale = Math.max(1, Math.min(2.2, 260 / Math.min(cw, ch)));
  const outW = Math.round(cw * scale) + padPx * 2;
  const outH = Math.round(ch * scale) + padPx * 2;

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { dataUrl: sourceCanvas.toDataURL("image/png"), width: sw, height: sh };
  }

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outW, outH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(sourceCanvas, sx, sy, cw, ch, padPx, padPx, Math.round(cw * scale), Math.round(ch * scale));

  return { dataUrl: canvas.toDataURL("image/png"), width: outW, height: outH };
}
