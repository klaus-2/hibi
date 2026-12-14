import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { X } from "lucide-react";
import {
  MotionStagePlayer,
  type MotionStagePlayerRef,
  type StageChapterMarker,
} from "@/components/motion/MotionStagePlayer";
import {
  HibiProductTourComposition,
  type HibiProductTourCompositionProps,
} from "@/components/tour/HibiProductTourComposition";
import {
  getLocalizedTourChapters,
  PRODUCT_TOUR_FPS,
  PRODUCT_TOUR_HEIGHT,
  PRODUCT_TOUR_TOTAL_FRAMES,
  PRODUCT_TOUR_WIDTH,
  resolveTourChapterAtFrame,
  type ProductTourChapterId,
} from "@/lib/tour/productTourEngine";
import { getLocalizedSurfacePresets } from "@/theme/hibiTheme";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import type { SurfaceMode } from "@/types/hibi";

export interface HibiMascotStudioModalProps {
  open: boolean;
  onClose: () => void;
}

export function HibiMascotStudioModal({
  open,
  onClose,
}: HibiMascotStudioModalProps) {
  const { t } = useI18n();
  const hibiTheme = useHibiStore((s) => s.hibiTheme);
  const localizedChapters = useMemo(() => getLocalizedTourChapters(t), [t]);
  const surfacePresets = useMemo(() => getLocalizedSurfacePresets(t), [t]);

  const [previewSurface, setPreviewSurface] = useState<SurfaceMode>(hibiTheme.surface);
  const [activeChapterId, setActiveChapterId] = useState<ProductTourChapterId>("workspace");
  const tourPlayerRef = useRef<MotionStagePlayerRef>(null);

  useEffect(() => {
    if (open) {
      setPreviewSurface(hibiTheme.surface);
      setActiveChapterId("workspace");
    }
  }, [hibiTheme.surface, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, open]);

  const chapterMarkers = useMemo<readonly StageChapterMarker[]>(
    () =>
      localizedChapters.map((chapter) => ({
        id: chapter.id,
        startFrame: chapter.startFrame,
        label: chapter.title,
      })),
    [localizedChapters]
  );

  const tourInputProps = useMemo<HibiProductTourCompositionProps>(
    () => ({
      surface: previewSurface,
      accentHue: hibiTheme.accentHue,
      accentChroma: hibiTheme.accentChroma,
      chapterTitles: localizedChapters.map((c) => c.title),
      chapterSummaries: localizedChapters.map((c) => c.summary),
    }),
    [hibiTheme.accentChroma, hibiTheme.accentHue, localizedChapters, previewSurface]
  );

  const handleFrameChange = (frame: number) => {
    const nextChapter = resolveTourChapterAtFrame(frame);
    setActiveChapterId((prev) => (prev === nextChapter.id ? prev : nextChapter.id));
  };

  const jumpToChapter = (chapterId: ProductTourChapterId, startFrame: number) => {
    setActiveChapterId(chapterId);
    const player = tourPlayerRef.current;
    if (player) {
      player.seekTo(startFrame);
      player.play();
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[9400] flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hibi-product-tour-title"
      data-testid="hibi-mascot-studio-modal"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)] text-[var(--hibi-text)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-5 py-3.5">
          <div className="min-w-0">
            <h2
              id="hibi-product-tour-title"
              className="truncate text-base font-semibold tracking-tight text-[var(--hibi-text)]"
            >
              {t("ui_tour.modal_title")}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
              {t("ui_tour.modal_subtitle")}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            data-testid="mascot-studio-close"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--hibi-border)] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="hibi-scroll flex-1 overflow-y-auto p-5">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
            {/* Left 8 cols: 16:9 Lightweight SVG + Motion 60fps Product Tour Player */}
            <div className="flex flex-col gap-3 lg:col-span-8">
              <div className="overflow-hidden rounded-xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-bg)]">
                <MotionStagePlayer
                  ref={tourPlayerRef}
                  durationInFrames={PRODUCT_TOUR_TOTAL_FRAMES}
                  compositionWidth={PRODUCT_TOUR_WIDTH}
                  compositionHeight={PRODUCT_TOUR_HEIGHT}
                  fps={PRODUCT_TOUR_FPS}
                  chapters={chapterMarkers}
                  onFrameChange={handleFrameChange}
                  ariaLabel={t("ui_tour.modal_title")}
                  loop
                  autoPlay
                  controls
                >
                  <HibiProductTourComposition {...tourInputProps} />
                </MotionStagePlayer>
              </div>

              {/* Live Solid Surface Preview Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--hibi-text-muted)]">
                  <span>{t("ui_tour.surface_preview_label")}</span>
                  <span className="font-mono text-[11px] opacity-70 tabular-nums">
                    {PRODUCT_TOUR_FPS} fps · {(PRODUCT_TOUR_TOTAL_FRAMES / PRODUCT_TOUR_FPS).toFixed(0)}s
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {surfacePresets.map((preset) => {
                    const active = previewSurface === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`tour-surface-${preset.id}`}
                        aria-pressed={active}
                        onClick={() => setPreviewSurface(preset.id)}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                          active
                            ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                            : "border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        <span
                          className="h-2.5 w-2.5 rounded-sm border"
                          style={{
                            backgroundColor: preset.previewBg,
                            borderColor: preset.previewBorder,
                          }}
                        />
                        <span>{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right 4 cols: Interactive 5-Chapter Jump Rail */}
            <div className="flex flex-col gap-2 lg:col-span-4">
              <div className="flex items-center justify-between px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                <span>{t("ui_tour.chapters_label")}</span>
                <span className="font-mono tabular-nums">05</span>
              </div>

              {localizedChapters.map((chapter) => {
                const isActive = activeChapterId === chapter.id;
                return (
                  <button
                    key={chapter.id}
                    type="button"
                    data-testid={`tour-chapter-${chapter.id}`}
                    aria-pressed={isActive}
                    onClick={() => jumpToChapter(chapter.id, chapter.startFrame)}
                    className={`group flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-start transition-colors ${
                      isActive
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`font-mono text-[11px] font-bold tabular-nums ${
                            isActive
                              ? "text-[var(--hibi-accent-text)]"
                              : "text-[var(--hibi-text-muted)]"
                          }`}
                        >
                          0{chapter.index + 1}
                        </span>
                        <span className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                          {chapter.title}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-[var(--hibi-text-muted)] tabular-nums">
                        {chapter.shortcutHint}
                      </span>
                    </div>
                    <p className="text-[11.5px] leading-relaxed text-[var(--hibi-text-muted)]">
                      {chapter.summary}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
