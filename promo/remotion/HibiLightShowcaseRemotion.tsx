import React from "react";

/**
 * Remotion-compatible motion specification for Hibi's Real Light-Theme Showcase.
 * Mirrors the exact 6-chapter choreography rendered by `promo/hyperframes/index.html`
 * using authentic Light-theme English screenshots and official Hibi mascot stickers.
 *
 * Designed with zero external runtime dependency lock-in inside the desktop app bundle,
 * while mapping 1:1 to Remotion's `<Composition>`, `<Sequence>`, `spring()`, and `interpolate()` primitives.
 */

export interface ShowcaseChapterSpec {
  readonly id: string;
  readonly indexLabel: string;
  readonly title: string;
  readonly kicker: string;
  readonly subtitle: string;
  readonly shortcut: string;
  readonly startFrame: number;
  readonly durationInFrames: number;
  readonly primaryScreen: string;
  readonly secondaryScreen?: string;
  readonly mascotSticker: string;
  readonly cameraTarget: {
    readonly scaleTo: number;
    readonly translateXTo: number;
    readonly translateYTo: number;
  };
}

export const HIBI_LIGHT_COMPOSITION_CONFIG = {
  id: "HibiLightRealShowcase",
  width: 1280,
  height: 720,
  fps: 20,
  durationInFrames: 300,
  surfaceHex: "#FAF8FC",
  inkHex: "#1C172B",
  accentHex: "#6C5CE7",
} as const;

export const HIBI_LIGHT_CHAPTERS: readonly ShowcaseChapterSpec[] = [
  {
    id: "translate-compare",
    indexLabel: "01 / 06",
    title: "Dual-Pane Workspace + Parallel Comparison Deck",
    kicker: "20+ Engines",
    subtitle: "Live language detection, sub-200ms engine racing, and inline word-level diff highlights.",
    shortcut: "Ctrl + M",
    startFrame: 0,
    durationInFrames: 56,
    primaryScreen: "screens/01-translate-compare.png",
    mascotSticker: "mascot/hibi-translate-sticker.png",
    cameraTarget: { scaleTo: 1.04, translateXTo: 0, translateYTo: -10 },
  },
  {
    id: "ocr-vision",
    indexLabel: "02 / 06",
    title: "Interactive Bounding Boxes & Instant Inline Translation",
    kicker: "Screen OCR",
    subtitle: "Tesseract offline packs, Google Lens, and AI Vision with live editable text extraction.",
    shortcut: "Ctrl + Shift + O",
    startFrame: 56,
    durationInFrames: 48,
    primaryScreen: "screens/03-ocr-workspace.png",
    mascotSticker: "mascot/hibi-peek-sticker.png",
    cameraTarget: { scaleTo: 1.035, translateXTo: -6, translateYTo: -6 },
  },
  {
    id: "document-studio",
    indexLabel: "03 / 06",
    title: "Layout-Preserving PDF, DOCX, SRT & VTT Translation",
    kicker: "Doc Studio",
    subtitle: "Live subtitle cue table with timecode integrity, reading-speed CPS metrics, and export.",
    shortcut: "PDF · DOCX · SRT",
    startFrame: 104,
    durationInFrames: 52,
    primaryScreen: "screens/04-documents-studio.png",
    mascotSticker: "mascot/hibi-idle-sticker.png",
    cameraTarget: { scaleTo: 1.04, translateXTo: 0, translateYTo: -10 },
  },
  {
    id: "offline-and-visual",
    indexLabel: "04 / 06",
    title: "Local XDXF/CSV Dictionaries + Visual Disambiguation",
    kicker: "0.5 ms Offline",
    subtitle: "Sub-millisecond offline lookups paired with Wikimedia Commons visual references.",
    shortcut: "0.5 ms Offline",
    startFrame: 156,
    durationInFrames: 48,
    primaryScreen: "screens/05-dictionary-offline.png",
    secondaryScreen: "screens/08-visual-images.png",
    mascotSticker: "mascot/hibi-wave-sticker.png",
    cameraTarget: { scaleTo: 1.0, translateXTo: 0, translateYTo: 0 },
  },
  {
    id: "plugins-and-palette",
    indexLabel: "05 / 06",
    title: "Verified Plugin Ecosystem & Keyboard-First Command Palette",
    kicker: "Ed25519 Signed",
    subtitle: "Sandboxed Web Workers, verified registry signatures, and instant navigation via Ctrl + K.",
    shortcut: "Ctrl + K",
    startFrame: 204,
    durationInFrames: 48,
    primaryScreen: "screens/06-plugins-store.png",
    secondaryScreen: "screens/09-command-palette.png",
    mascotSticker: "mascot/hibi-live-sticker.png",
    cameraTarget: { scaleTo: 1.0, translateXTo: 0, translateYTo: 0 },
  },
  {
    id: "light-theme-outro",
    indexLabel: "06 / 06",
    title: "Light Theme Studio · Daylight Paper",
    kicker: "Zero-Blur OKLCH",
    subtitle: "Solid daylight paper surfaces, OKLCH AA accents, and 20 native locales.",
    shortcut: "Zero-Blur OKLCH",
    startFrame: 252,
    durationInFrames: 48,
    primaryScreen: "screens/07-theme-studio.png",
    mascotSticker: "mascot/hibi-celebrate-sticker.png",
    cameraTarget: { scaleTo: 1.0, translateXTo: 0, translateYTo: 0 },
  },
] as const;

export interface RemotionFrameProps {
  readonly frame: number;
  readonly assetBaseUrl?: string;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function easeOutExpo(progress: number): number {
  const clamped = clamp01(progress);
  return clamped >= 1 ? 1 : 1 - Math.pow(2, -10 * clamped);
}

function easeInOutCubic(progress: number): number {
  const t = clamp01(progress);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function getActiveShowcaseChapter(frame: number): ShowcaseChapterSpec {
  const safeFrame = Math.max(
    0,
    Math.min(HIBI_LIGHT_COMPOSITION_CONFIG.durationInFrames - 1, Math.floor(frame)),
  );
  const found = HIBI_LIGHT_CHAPTERS.find(
    (chapter) =>
      safeFrame >= chapter.startFrame &&
      safeFrame < chapter.startFrame + chapter.durationInFrames,
  );
  return found ?? HIBI_LIGHT_CHAPTERS[0];
}

export const HibiLightShowcaseRemotion: React.FC<RemotionFrameProps> = ({
  frame,
  assetBaseUrl = "/promo/hyperframes/assets",
}) => {
  const chapter = getActiveShowcaseChapter(frame);
  const localFrame = Math.max(0, frame - chapter.startFrame);
  const enterProgress = easeOutExpo(localFrame / 12);
  const zoomProgress = easeInOutCubic((localFrame - 14) / 24);
  const progressPercent =
    (Math.max(0, Math.min(HIBI_LIGHT_COMPOSITION_CONFIG.durationInFrames, frame)) /
      HIBI_LIGHT_COMPOSITION_CONFIG.durationInFrames) *
    100;

  const scale = 1 + (chapter.cameraTarget.scaleTo - 1) * zoomProgress;
  const tx = chapter.cameraTarget.translateXTo * zoomProgress;
  const ty = chapter.cameraTarget.translateYTo * zoomProgress;

  return (
    <div
      style={{
        position: "relative",
        width: HIBI_LIGHT_COMPOSITION_CONFIG.width,
        height: HIBI_LIGHT_COMPOSITION_CONFIG.height,
        backgroundColor: HIBI_LIGHT_COMPOSITION_CONFIG.surfaceHex,
        color: HIBI_LIGHT_COMPOSITION_CONFIG.inkHex,
        overflow: "hidden",
        fontFamily: "Inter, Segoe UI, sans-serif",
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 20,
          left: 36,
          right: 36,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <strong>hibi · 日々 — Light Theme Real UI</strong>
        <span>
          {chapter.indexLabel} · {chapter.title}
        </span>
        <span>{chapter.shortcut}</span>
      </div>

      <div
        style={{
          position: "absolute",
          left: 108,
          top: 82,
          width: 912,
          height: 570,
          borderRadius: 16,
          overflow: "hidden",
          backgroundColor: "#FFFFFF",
          opacity: enterProgress,
          transform: `translate3d(0, ${(1 - enterProgress) * 32}px, 0) scale(${0.94 + enterProgress * 0.06})`,
        }}
      >
        <img
          src={`${assetBaseUrl}/${chapter.primaryScreen}`}
          alt={chapter.title}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            transform: `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`,
          }}
        />
      </div>

      <img
        src={`${assetBaseUrl}/${chapter.mascotSticker}`}
        alt="Hibi Mascot"
        style={{
          position: "absolute",
          right: 36,
          bottom: 48,
          width: 184,
          height: 184,
          objectFit: "contain",
        }}
      />

      <div
        style={{
          position: "absolute",
          left: 36,
          right: 36,
          bottom: 14,
          height: 5,
          borderRadius: 999,
          backgroundColor: "rgba(34, 26, 62, 0.1)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${progressPercent}%`,
            height: "100%",
            backgroundColor: HIBI_LIGHT_COMPOSITION_CONFIG.accentHex,
          }}
        />
      </div>
    </div>
  );
};

export default HibiLightShowcaseRemotion;
