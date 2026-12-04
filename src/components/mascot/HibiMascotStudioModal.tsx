import { useEffect, useMemo, useRef, useState } from "react";
import { Player, type PlayerRef } from "@remotion/player";
import { Download, Film, Image as ImageIcon, Play, Sparkles, X } from "lucide-react";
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
import { useI18n } from "@/lib/i18n/useI18n";

export interface HibiMascotStudioModalProps {
  open: boolean;
  onClose: () => void;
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
      <div className="flex aspect-square w-full flex-col items-center justify-center gap-2 bg-[#161522] p-4 text-center">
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
      className="h-44 w-full bg-[#161522] object-contain p-2 transition-transform duration-200 group-hover:scale-[1.04]"
    />
  );
}

export function HibiMascotStudioModal({
  open,
  onClose,
  initialMood = "idle",
  sourceLangCode = "auto",
  targetLangCode = "pt",
}: HibiMascotStudioModalProps) {
  const { t } = useI18n();
  const localizedAssets = useMemo(() => getLocalizedMascotAssets(t), [t]);
  const [activeTab, setActiveTab] = useState<"studio" | "assets">("studio");
  const [compositionMode, setCompositionMode] =
    useState<HibiRemotionCompositionMode>("showreel");
  const [selectedMood, setSelectedMood] = useState<HibiTranslatorMood>(initialMood);
  const [petCount, setPetCount] = useState(0);
  const [celebrateSeq, setCelebrateSeq] = useState(0);
  const playerRef = useRef<PlayerRef>(null);

  useEffect(() => {
    if (open) {
      setSelectedMood(initialMood);
    }
  }, [initialMood, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  const pairLabel = useMemo(
    () => formatLanguagePairGlyphs(sourceLangCode, targetLangCode).compactLabel,
    [sourceLangCode, targetLangCode]
  );

  const inputProps = useMemo<HibiMascotCompositionProps>(
    () => ({
      mode: compositionMode,
      mood: selectedMood,
      sourceLangCode,
      targetLangCode,
    }),
    [compositionMode, selectedMood, sourceLangCode, targetLangCode]
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hibi-mascot-studio-title"
      data-testid="hibi-mascot-studio-modal"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-[var(--hibi-border)] px-5 py-3.5">
          <div className="min-w-0">
            <h2
              id="hibi-mascot-studio-title"
              className="truncate text-base font-semibold tracking-tight text-[var(--hibi-text)]"
            >
              {t("ui_mascot.estudio_de_animacao_assets_do_mascote")} </h2>
            <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
              {t("ui_mascot.remotion_60_fps_framer_motion_interativo_5")} </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/60 p-1">
              <button
                type="button"
                aria-pressed={activeTab === "studio"}
                onClick={() => setActiveTab("studio")}
                data-testid="mascot-tab-studio"
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === "studio"
                    ? "bg-[var(--hibi-accent)] text-white"
                    : "bg-transparent text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <Film className="h-3.5 w-3.5" />
                {t("ui_mascot.animacao_remotion")} </button>
              <button
                type="button"
                aria-pressed={activeTab === "assets"}
                onClick={() => setActiveTab("assets")}
                data-testid="mascot-tab-assets"
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === "assets"
                    ? "bg-[var(--hibi-accent)] text-white"
                    : "bg-transparent text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                {t("ui_mascot.assets_gerados")}{localizedAssets.length})
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label={t("ui_mascot.fechar_estudio_do_mascote")}
              data-testid="mascot-studio-close"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--hibi-border)] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-hover)] hover:text-[var(--hibi-text)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="hibi-scroll flex-1 overflow-y-auto p-5">
          {activeTab === "studio" ? (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-stretch">
              {/* Left: Remotion 60fps Player */}
              <div className="flex flex-col gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                      {t("ui_mascot.player_remotion")} </h3>
                    <p className="text-xs text-[var(--hibi-text-muted)] tabular-nums">
                      {HIBI_REMOTION_FPS} fps · {HIBI_REMOTION_DURATION_FRAMES} {t("ui_mascot.frames")}{" "}
                      {(HIBI_REMOTION_DURATION_FRAMES / HIBI_REMOTION_FPS).toFixed(1)}s
                    </p>
                  </div>

                  <div className="flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setCompositionMode("showreel")}
                      className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        compositionMode === "showreel"
                          ? "bg-[var(--hibi-accent)] text-white"
                          : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {t("ui_mascot.showreel_5_cenas")} </button>
                    <button
                      type="button"
                      onClick={() => setCompositionMode("mood-loop")}
                      className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        compositionMode === "mood-loop"
                          ? "bg-[var(--hibi-accent)] text-white"
                          : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {t("ui_mascot.loop_por_estado")} </button>
                  </div>
                </div>

                <div className="overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[#161522]">
                  <Player
                    ref={playerRef}
                    component={HibiMascotComposition}
                    inputProps={inputProps}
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
              <div className="flex flex-col justify-between gap-4 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/50 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                      {t("ui_mascot.palco_interativo_framer_motion")} </h3>
                    <p className="text-xs text-[var(--hibi-text-muted)]">
                      {t("ui_mascot.mova_o_mouse_para_olhar_clique_no_mascote_")} </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCelebrateSeq((n) => n + 1)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-1.5 text-xs font-medium text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-hover)]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--hibi-accent)]" />
                    {t("ui_mascot.celebrar")} </button>
                </div>

                <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-[var(--hibi-border)]/70 bg-[#161522]/75 py-6">
                  <HibiTranslateMotion
                    mood={selectedMood}
                    size={148}
                    sticker
                    interactive
                    sourceLangCode={sourceLangCode}
                    targetLangCode={targetLangCode}
                    celebrateSeq={celebrateSeq}
                    onPet={(combo) => setPetCount(combo)}
                    alt={t("ui_mascot.previa_interativa_hibi", { v1: getLocalizedMascotMoodLabel(selectedMood) })}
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
                        className={`whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                          selectedMood === m
                            ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent)]/15 text-[var(--hibi-text)]"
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
                  className="group flex flex-col overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/50"
                >
                  <div className="overflow-hidden bg-[#161522]">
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
                        className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-1.5 text-xs font-medium text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-hover)]"
                      >
                        <Play className="h-3.5 w-3.5 text-[var(--hibi-accent)]" />
                        {t("ui_mascot.animar")} </button>
                      <a
                        href={asset.src}
                        download={asset.downloadName}
                        className="inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--hibi-accent)] px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {t("ocr_models.download_btn")} </a>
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
