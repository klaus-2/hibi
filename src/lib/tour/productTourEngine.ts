import { DEFAULT_HIBI_THEME, type SurfaceMode } from "@/types/hibi";
import { computeHibiPalette, type ComputedHibiPalette } from "@/theme/hibiTheme";
import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";

export type ProductTourChapterId =
  | "workspace"
  | "popup"
  | "ocr"
  | "ecosystem"
  | "craft";

export interface ProductTourChapterSpec {
  id: ProductTourChapterId;
  index: number;
  startFrame: number;
  durationFrames: number;
  endFrame: number;
  titleKey: string;
  summaryKey: string;
  defaultTitle: string;
  defaultSummary: string;
  shortcutHint: string;
  metricBadge: string;
}

export interface LocalizedProductTourChapter extends ProductTourChapterSpec {
  title: string;
  summary: string;
}

export const PRODUCT_TOUR_FPS = 60;
export const PRODUCT_TOUR_CHAPTER_FRAMES = 180;
export const PRODUCT_TOUR_WIDTH = 960;
export const PRODUCT_TOUR_HEIGHT = 540;

export const PRODUCT_TOUR_SURFACES: readonly SurfaceMode[] = [
  "cozy-dark",
  "oled",
  "graphite",
  "light",
];

const CHAPTER_DEFINITIONS: readonly {
  id: ProductTourChapterId;
  titleKey: string;
  summaryKey: string;
  defaultTitle: string;
  defaultSummary: string;
  shortcutHint: string;
  metricBadge: string;
}[] = [
  {
    id: "workspace",
    titleKey: "ui_tour.chapter_workspace_title",
    summaryKey: "ui_tour.chapter_workspace_summary",
    defaultTitle: "Dual-Pane & Comparison Deck",
    defaultSummary:
      "Translate side by side across 20+ engines and compare Google, DeepL, and BYOK AI in parallel.",
    shortcutHint: "Ctrl + Enter",
    metricBadge: "20+ engines",
  },
  {
    id: "popup",
    titleKey: "ui_tour.chapter_popup_title",
    summaryKey: "ui_tour.chapter_popup_summary",
    defaultTitle: "Instant Floating Popup",
    defaultSummary:
      "Press Ctrl+C+C in any app to open a solid borderless popup with offline word definitions and audio.",
    shortcutHint: "Ctrl + C + C",
    metricBadge: "Borderless",
  },
  {
    id: "ocr",
    titleKey: "ui_tour.chapter_ocr_title",
    summaryKey: "ui_tour.chapter_ocr_summary",
    defaultTitle: "Screen OCR & Documents",
    defaultSummary:
      "Capture manga panels or any screen region, or translate PDF, DOCX, SRT, and VTT files preserving layout.",
    shortcutHint: "Ctrl + Shift + O",
    metricBadge: "PDF · DOCX · SRT",
  },
  {
    id: "ecosystem",
    titleKey: "ui_tour.chapter_ecosystem_title",
    summaryKey: "ui_tour.chapter_ecosystem_summary",
    defaultTitle: "Offline XDXF & Signed Plugins",
    defaultSummary:
      "Query local dictionaries in under 1 ms and extend workflows with Ed25519-verified sandbox plugins.",
    shortcutHint: "Ctrl + K",
    metricBadge: "Ed25519 · 0.4 ms",
  },
  {
    id: "craft",
    titleKey: "ui_tour.chapter_craft_title",
    summaryKey: "ui_tour.chapter_craft_summary",
    defaultTitle: "Solid Surfaces & 20 Locales",
    defaultSummary:
      "Switch between Cozy Dark, OLED, Graphite, and Light with AA OKLCH contrast and full RTL support.",
    shortcutHint: "4 surfaces",
    metricBadge: "20 locales · RTL",
  },
];

export const PRODUCT_TOUR_CHAPTERS: readonly ProductTourChapterSpec[] =
  CHAPTER_DEFINITIONS.map((item, index) => {
    const startFrame = index * PRODUCT_TOUR_CHAPTER_FRAMES;
    const endFrame = startFrame + PRODUCT_TOUR_CHAPTER_FRAMES - 1;
    return {
      ...item,
      index,
      startFrame,
      durationFrames: PRODUCT_TOUR_CHAPTER_FRAMES,
      endFrame,
    };
  });

export const PRODUCT_TOUR_TOTAL_FRAMES =
  PRODUCT_TOUR_CHAPTERS.length * PRODUCT_TOUR_CHAPTER_FRAMES;

export function clampTourFrame(frame: number): number {
  if (!Number.isFinite(frame)) return 0;
  const rounded = Math.floor(frame);
  if (rounded < 0) return 0;
  if (rounded >= PRODUCT_TOUR_TOTAL_FRAMES) {
    return PRODUCT_TOUR_TOTAL_FRAMES - 1;
  }
  return rounded;
}

export function resolveTourChapterAtFrame(frame: number): ProductTourChapterSpec {
  const safeFrame = clampTourFrame(frame);
  const idx = Math.min(
    PRODUCT_TOUR_CHAPTERS.length - 1,
    Math.floor(safeFrame / PRODUCT_TOUR_CHAPTER_FRAMES)
  );
  return PRODUCT_TOUR_CHAPTERS[idx];
}

export function getChapterSeekFrame(chapterId: ProductTourChapterId): number {
  const found = PRODUCT_TOUR_CHAPTERS.find((c) => c.id === chapterId);
  return found ? found.startFrame : 0;
}

export function getChapterLocalFrame(
  globalFrame: number,
  chapterId: ProductTourChapterId
): number {
  const safeFrame = clampTourFrame(globalFrame);
  const startFrame = getChapterSeekFrame(chapterId);
  const delta = safeFrame - startFrame;
  if (delta < 0) return 0;
  if (delta >= PRODUCT_TOUR_CHAPTER_FRAMES) {
    return PRODUCT_TOUR_CHAPTER_FRAMES - 1;
  }
  return delta;
}

export function computeTourProgress(frame: number): number {
  const safeFrame = clampTourFrame(frame);
  if (PRODUCT_TOUR_TOTAL_FRAMES <= 1) return 1;
  return Number((safeFrame / (PRODUCT_TOUR_TOTAL_FRAMES - 1)).toFixed(4));
}

export function getTourSurfacePalette(
  surface: SurfaceMode,
  accentHue = DEFAULT_HIBI_THEME.accentHue,
  accentChroma = DEFAULT_HIBI_THEME.accentChroma
): ComputedHibiPalette {
  return computeHibiPalette({
    ...DEFAULT_HIBI_THEME,
    surface,
    accentHue,
    accentChroma,
  });
}

export function resolveCraftShowcaseSurface(
  localFrame: number,
  baseSurface: SurfaceMode
): SurfaceMode {
  const ordered: SurfaceMode[] = [
    baseSurface,
    ...PRODUCT_TOUR_SURFACES.filter((s) => s !== baseSurface),
  ];
  const clamped = Math.max(0, Math.min(PRODUCT_TOUR_CHAPTER_FRAMES - 1, Math.floor(localFrame)));
  const slot = Math.min(ordered.length - 1, Math.floor(clamped / 36));
  return ordered[slot];
}

export function getLocalizedTourChapters(
  t: ActiveTranslatorFn = translateNow
): LocalizedProductTourChapter[] {
  return PRODUCT_TOUR_CHAPTERS.map((chapter) => ({
    ...chapter,
    title: t(chapter.titleKey, undefined, chapter.defaultTitle),
    summary: t(chapter.summaryKey, undefined, chapter.defaultSummary),
  }));
}
