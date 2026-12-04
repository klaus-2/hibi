import { useEffect, useMemo, useRef, useState } from "react";
import { Player, type CallbackListener, type PlayerRef } from "@remotion/player";
import {
  Compass,
  Download,
  Film,
  Image as ImageIcon,
  Play,
  Sparkles,
  X,
} from "lucide-react";
import {
  formatLanguagePairGlyphs,
  getLocalizedMascotMoodLabel,
  getMascotSpeechLine,
  type HibiTranslatorMood,
} from "@/lib/mascot/hibiMascotEngine";
import {
  getLocalizedMascotAssets,
  type HibiGeneratedMascotAsset,
} from "./hibiMascotAssets";
import {
  HIBI_REMOTION_DURATION_FRAMES,
  HIBI_REMOTION_FPS,
  HibiMascotComposition,
  type HibiMascotCompositionProps,
  type HibiRemotionCompositionMode,
} from "./HibiMascotComposition";
import { HibiTranslateMotion } from "./HibiTranslateMotion";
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
import type { ProductTourTab } from "@/store/types";
import type { SurfaceMode } from "@/types/hibi";

export interface HibiMascotStudioModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: ProductTourTab;
  initialMood?: HibiTranslatorMood;
  sourceLangCode?: string;
  targetLangCode?: string;
}

const STUDIO_MOODS: readonly HibiTranslatorMood[] = [
  "idle",
  "typing",
  "translating",
  "ocr",
  "listening",
  "speaking",
  "celebrate",
  "error",
  "sleep",
];

function AssetCardImage({ asset }: { asset: HibiGeneratedMascotAsset }) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className="flex aspect-square w-full flex-col items-center justify-center gap-2 bg-[var(--hibi-input-bg)] p-4 text-center">
        <Sparkles className="h-6 w-6 text-[var(--hibi-accent)]" />
        <span className="text-xs font-medium text-[var(--hibi-text-muted)]">{asset.title}</span>
      </div>
    );
  }

  return (
    <img
      src={asset.src}
      alt={`${asset.title} — ${asset.subtitle}`}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-44 w-full bg-[var(--hibi-input-bg)] object-contain p-2 transition-transform duration-200 group-hover:scale-[1.04]"
    />
  );
}

export function HibiMascotStudioModal({
  open,
  onClose,
  initialTab = "tour",
  initialMood = "idle",
  sourceLangCode = "auto",
  targetLangCode = "pt",
}: HibiMascotStudioModalProps) {
  const { t } = useI18n();
  const hibiTheme = useHibiStore((s) => s.hibiTheme);
  const localizedAssets = useMemo(() => getLocalizedMascotAssets(t), [t]);
  const localizedChapters = useMemo(() => getLocalizedTourChapters(t), [t]);
  const surfacePresets = useMemo(() => getLocalizedSurfacePresets(t), [t]);

  const [activeTab, setActiveTab] = useState<ProductTourTab>(initialTab);
  const [previewSurface, setPreviewSurface] = useState<SurfaceMode>(hibiTheme.surface);
  const [activeChapterId, setActiveChapterId] = useState<ProductTourChapterId>("workspace");
  const [compositionMode, setCompositionMode] =
    useState<HibiRemotionCompositionMode>("showreel");
  const [selectedMood, setSelectedMood] = useState<HibiTranslatorMood>(initialMood);
  const [petCount, setPetCount] = useState(0);
  const [celebrateSeq, setCelebrateSeq] = useState(0);

  const tourPlayerRef = useRef<PlayerRef>(null);
  const mascotPlayerRef = useRef<PlayerRef>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setSelectedMood(initialMood);
      setPreviewSurface(hibiTheme.surface);
      setActiveChapterId("workspace");
    }
  }, [hibiTheme.surface, initialMood, initialTab, open]);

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

  useEffect(() => {
    if (!open || activeTab !== "tour") return;
    const player = tourPlayerRef.current;
    if (!player) return;

    const onFrameUpdate: CallbackListener<"frameupdate"> = (ev) => {
      const nextChapter = resolveTourChapterAtFrame(ev.detail.frame);
      setActiveChapterId((prev) => (prev === nextChapter.id ? prev : nextChapter.id));
    };

    player.addEventListener("frameupdate", onFrameUpdate);
    return () => {
      player.removeEventListener("frameupdate", onFrameUpdate);
    };
  }, [activeTab, open]);

  const pairLabel = useMemo(
    () => formatLanguagePairGlyphs(sourceLangCode, targetLangCode).compactLabel,
    [sourceLangCode, targetLangCode]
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

  const mascotInputProps = useMemo<HibiMascotCompositionProps>(
    () => ({
      mode: compositionMode,
      mood: selectedMood,
      sourceLangCode,
      targetLangCode,
    }),
    [compositionMode, selectedMood, sourceLangCode, targetLangCode]
  );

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
      aria-labelledby="hibi-mascot-studio-title"
      data-testid="hibi-mascot-studio-modal"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)] text-[var(--hibi-text)] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-5 py-3.5">
          <div className="min-w-0">
            <h2
              id="hibi-mascot-studio-title"
              className="truncate text-base font-semibold tracking-tight text-[var(--hibi-text)]"
            >
              {activeTab === "tour"
                ? t("ui_tour.modal_title")
                : t("ui_mascot.estudio_de_animacao_assets_do_mascote")}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
              {activeTab === "tour"
                ? t("ui_tour.modal_subtitle")
                : t("ui_mascot.remotion_60_fps_framer_motion_interativo_5")}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-1">
              <button
                type="button"
                aria-pressed={activeTab === "tour"}
                onClick={() => setActiveTab("tour")}
                data-testid="mascot-tab-tour"
                className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "tour"
                    ? "bg-[var(--hibi-accent)] text-[var(--hibi-accent-fg)]"
                    : "bg-transparent text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <Compass className="h-3.5 w-3.5" />
                {t("ui_tour.tab_label")}
              </button>
              <button
                type="button"
                aria-pressed={activeTab === "studio"}
                onClick={() => setActiveTab("studio")}
                data-testid="mascot-tab-studio"
                className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "studio"
                    ? "bg-[var(--hibi-accent)] text-[var(--hibi-accent-fg)]"
                    : "bg-transparent text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <Film className="h-3.5 w-3.5" />
                {t("ui_mascot.animacao_remotion")}
              </button>
              <button
                type="button"
                aria-pressed={activeTab === "assets"}
                onClick={() => setActiveTab("assets")}
                data-testid="mascot-tab-assets"
                className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "assets"
                    ? "bg-[var(--hibi-accent)] text-[var(--hibi-accent-fg)]"
                    : "bg-transparent text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                {t("ui_mascot.assets_gerados")}
                {localizedAssets.length})
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label={t("ui_mascot.fechar_estudio_do_mascote")}
              data-testid="mascot-studio-close"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--hibi-border)] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="hibi-scroll flex-1 overflow-y-auto p-5">
          {activeTab === "tour" ? (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
              {/* Left 8 cols: 16:9 Remotion 60fps Product Tour Player */}
              <div className="flex flex-col gap-3 lg:col-span-8">
                <div className="overflow-hidden rounded-xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-bg)]">
                  <Player
                    ref={tourPlayerRef}
                    component={HibiProductTourComposition}
                    inputProps={tourInputProps}
                    durationInFrames={PRODUCT_TOUR_TOTAL_FRAMES}
                    compositionWidth={PRODUCT_TOUR_WIDTH}
                    compositionHeight={PRODUCT_TOUR_HEIGHT}
                    fps={PRODUCT_TOUR_FPS}
                    loop
                    autoPlay
                    controls
                    acknowledgeRemotionLicense
                    style={{ width: "100%", aspectRatio: "16 / 9" }}
                  />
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
          ) : activeTab === "studio" ? (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-stretch">
              {/* Left: Remotion 60fps Mascot Player */}
              <div className="flex flex-col gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                      {t("ui_mascot.player_remotion")}
                    </h3>
                    <p className="text-xs text-[var(--hibi-text-muted)] tabular-nums">
                      {HIBI_REMOTION_FPS} fps · {HIBI_REMOTION_DURATION_FRAMES} {t("ui_mascot.frames")}{" "}
                      {(HIBI_REMOTION_DURATION_FRAMES / HIBI_REMOTION_FPS).toFixed(1)}s
                    </p>
                  </div>

                  <div className="flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setCompositionMode("showreel")}
                      className={`cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        compositionMode === "showreel"
                          ? "bg-[var(--hibi-accent)] text-[var(--hibi-accent-fg)]"
                          : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {t("ui_mascot.showreel_5_cenas")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCompositionMode("mood-loop")}
                      className={`cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        compositionMode === "mood-loop"
                          ? "bg-[var(--hibi-accent)] text-[var(--hibi-accent-fg)]"
                          : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {t("ui_mascot.loop_por_estado")}
                    </button>
                  </div>
                </div>

                <div className="overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
                  <Player
                    ref={mascotPlayerRef}
                    component={HibiMascotComposition}
                    inputProps={mascotInputProps}
                    durationInFrames={HIBI_REMOTION_DURATION_FRAMES}
                    compositionWidth={480}
                    compositionHeight={380}
                    fps={HIBI_REMOTION_FPS}
                    loop
                    autoPlay
                    controls
                    acknowledgeRemotionLicense
                    style={{ width: "100%", aspectRatio: "480 / 380" }}
                  />
                </div>
              </div>

              {/* Right: Interactive Framer Motion Live Rig Playground */}
              <div className="flex flex-col justify-between gap-4 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                      {t("ui_mascot.palco_interativo_framer_motion")}
                    </h3>
                    <p className="text-xs text-[var(--hibi-text-muted)]">
                      {t("ui_mascot.mova_o_mouse_para_olhar_clique_no_mascote_")}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCelebrateSeq((n) => n + 1)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-1.5 text-xs font-medium text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-elevated)]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--hibi-accent)]" />
                    {t("ui_mascot.celebrar")}
                  </button>
                </div>

                <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)] py-6">
                  <HibiTranslateMotion
                    mood={selectedMood}
                    size={148}
                    sticker
                    interactive
                    sourceLangCode={sourceLangCode}
                    targetLangCode={targetLangCode}
                    celebrateSeq={celebrateSeq}
                    onPet={(combo) => setPetCount(combo)}
                    alt={t("ui_mascot.previa_interativa_hibi", {
                      v1: getLocalizedMascotMoodLabel(selectedMood),
                    })}
                  />
                  <p className="text-xs text-[var(--hibi-text-muted)]">
                    {getMascotSpeechLine(selectedMood, petCount, pairLabel)}
                  </p>
                </div>

                {/* State selector */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between text-xs text-[var(--hibi-text-muted)]">
                    <span>{t("ui_mascot.testar_estado_do_aplicativo")}</span>
                    <span className="font-mono tabular-nums">
                      {t("ui_mascot.interacoes")} {petCount}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {STUDIO_MOODS.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setSelectedMood(m);
                          setCompositionMode("mood-loop");
                        }}
                        className={`cursor-pointer whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                          selectedMood === m
                            ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                            : "border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        {getLocalizedMascotMoodLabel(m)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {localizedAssets.map((asset) => (
                <div
                  key={asset.id}
                  className="group flex flex-col overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]"
                >
                  <div className="overflow-hidden bg-[var(--hibi-bg)]">
                    <AssetCardImage asset={asset} />
                  </div>
                  <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                        {asset.title}
                      </h3>
                      <p className="mt-0.5 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                        {asset.subtitle}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMood(asset.mood);
                          setCompositionMode("mood-loop");
                          setActiveTab("studio");
                        }}
                        className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-1.5 text-xs font-medium text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-elevated)]"
                      >
                        <Play className="h-3.5 w-3.5 text-[var(--hibi-accent)]" />
                        {t("ui_mascot.animar")}
                      </button>
                      <a
                        href={asset.src}
                        download={asset.downloadName}
                        className="inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--hibi-accent)] px-3 py-1.5 text-xs font-medium text-[var(--hibi-accent-fg)] transition-opacity hover:opacity-90"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {t("ocr_models.download_btn")}
                      </a>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
