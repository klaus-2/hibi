import { useEffect, useMemo, useState } from "react";
import { Check, Play, SlidersHorizontal, Square, Volume2 } from "lucide-react";
import { Popover } from "@/components/ui/Popover";
import { Button } from "@/components/ui/Button";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import {
  VOICE_GENDER_LABELS,
  extractBaseLanguage,
  normalizeBcp47Locale,
  resolveBestVoiceForLanguage,
} from "@/lib/voices/voiceCatalog";

interface VoiceQuickPopoverProps {
  /** Current pane language code (e.g. "pt", "en", "ja", or "auto"). */
  langCode: string;
  /** Human-readable language label for context (e.g. "Portuguese"). */
  langLabel: string;
  /** Optional BYOK TTS name if cloud AI TTS is currently active. */
  activeAiTtsName?: string | null;
}

const SPEED_PRESETS = [0.75, 1.0, 1.25, 1.5] as const;

export function VoiceQuickPopover({
  langCode,
  langLabel,
  activeAiTtsName,
}: VoiceQuickPopoverProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const nativeVoices = useHibiStore((s) => s.nativeVoices);
  const voicePrefs = useHibiStore((s) => s.voicePrefs);
  const activeSpeakingVoiceId = useHibiStore((s) => s.activeSpeakingVoiceId);
  const refreshNativeVoices = useHibiStore((s) => s.refreshNativeVoices);
  const updateVoicePrefs = useHibiStore((s) => s.updateVoicePrefs);
  const setLanguageNativeVoice = useHibiStore((s) => s.setLanguageNativeVoice);
  const previewNativeVoice = useHibiStore((s) => s.previewNativeVoice);
  const openVoiceSettings = useHibiStore((s) => s.openVoiceSettings);

  useEffect(() => {
    if (nativeVoices.length === 0) {
      void refreshNativeVoices(false);
    }
  }, [nativeVoices.length, refreshNativeVoices]);

  const effectiveLang = langCode && langCode !== "auto" ? langCode : "pt-BR";
  const baseLang = extractBaseLanguage(effectiveLang);

  const resolvedVoice = useMemo(
    () => resolveBestVoiceForLanguage(nativeVoices, effectiveLang, voicePrefs),
    [effectiveLang, nativeVoices, voicePrefs]
  );

  const matchingVoices = useMemo(() => {
    const exactOrBase = nativeVoices.filter((v) => v.language === baseLang);
    return exactOrBase.length > 0 ? exactOrBase : nativeVoices.slice(0, 8);
  }, [baseLang, nativeVoices]);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      trigger={
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="voice-quick-trigger"
          title={
            activeAiTtsName
              ? `${t("translate.select_voice")}: ${activeAiTtsName}`
              : resolvedVoice
                ? `${t("translate.voice")} (${langLabel}): ${resolvedVoice.name} · ${resolvedVoice.locale}`
                : t("translate.select_voice")
          }
          aria-label={t("translate.select_voice")}
          className="h-7 gap-1.5 rounded-full px-2 text-[11px]"
        >
          <Volume2 className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
          <span className="hidden max-w-[96px] truncate @[520px]:inline">
            {activeAiTtsName
              ? activeAiTtsName
              : resolvedVoice
                ? resolvedVoice.name.split(" ")[0]
                : t("translate.voice")}
          </span>
        </Button>
      }
      className="w-72 p-2.5"
    >
      <div className="space-y-2.5" data-testid="voice-quick-menu">
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold text-[var(--hibi-text)]">
            {t("ui_voices.voz_nativa")} {langLabel}
          </span>
          <span className="font-mono text-[10px] tabular-nums text-[var(--hibi-text-muted)]">
            {voicePrefs.rate.toFixed(2)}×
          </span>
        </div>

        {activeAiTtsName ? (
          <p className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
            {t("ui_voices.o_provedor_ia")} <strong className="text-[var(--hibi-text)]">{activeAiTtsName}</strong>{" "}
            {t("ui_voices.esta_ativo_para_tts_desative_o_em_servicos")} </p>
        ) : null}

        {/* Matching Voices List */}
        <div className="hibi-scroll max-h-48 space-y-0.5 overflow-y-auto">
          {matchingVoices.map((voice) => {
            const isSelected = resolvedVoice?.id === voice.id;
            const isSpeaking = activeSpeakingVoiceId === voice.id;
            return (
              <div
                key={voice.id}
                className={`flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                  isSelected
                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                    : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <button
                  type="button"
                  data-testid={`quick-voice-pick-${voice.id}`}
                  onClick={() => {
                    const bindKey =
                      langCode && langCode !== "auto"
                        ? normalizeBcp47Locale(langCode)
                        : voice.locale;
                    setLanguageNativeVoice(bindKey, voice.id);
                  }}
                  className="flex min-w-0 flex-1 cursor-pointer flex-col text-left"
                >
                  <span className="flex items-center gap-1.5 truncate font-medium">
                    <span className="truncate">{voice.name}</span>
                    {isSelected ? (
                      <Check className="h-3 w-3 shrink-0 text-[var(--hibi-accent-text)]" />
                    ) : null}
                  </span>
                  <span className="truncate text-[10.5px] opacity-75">
                    {voice.locale} · {VOICE_GENDER_LABELS[voice.gender]}
                  </span>
                </button>

                <button
                  type="button"
                  aria-label={isSpeaking ? t("ui_voices.parar", { name: voice.name }) : t("services_mgr.test_service_aria", { name: voice.name })}
                  onClick={() => void previewNativeVoice(voice)}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-accent-text)]"
                >
                  {isSpeaking ? (
                    <Square className="h-3 w-3" />
                  ) : (
                    <Play className="h-3 w-3" />
                  )}
                </button>
              </div>
            );
          })}
        </div>

        {/* Speed Quick Selector */}
        <div className="border-t border-[var(--hibi-border)] pt-2">
          <div className="mb-1 px-1 text-[10.5px] text-[var(--hibi-text-muted)]">
            {t("ui_voices.velocidade_da_fala")} </div>
          <div className="grid grid-cols-4 gap-1">
            {SPEED_PRESETS.map((spd) => {
              const active = Math.abs(voicePrefs.rate - spd) < 0.03;
              return (
                <button
                  key={spd}
                  type="button"
                  data-testid={`quick-voice-rate-${spd}`}
                  onClick={() => updateVoicePrefs({ rate: spd })}
                  className={`cursor-pointer rounded-md border py-1 font-mono text-[11px] tabular-nums transition-colors ${
                    active
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] font-medium text-[var(--hibi-accent-text)]"
                      : "border-[var(--hibi-border)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  {spd}×
                </button>
              );
            })}
          </div>
        </div>

        {/* Jump to Full VoiceSupport Manager */}
        <div className="border-t border-[var(--hibi-border)] pt-2">
          <button
            type="button"
            data-testid="quick-open-voice-settings"
            onClick={() => {
              setOpen(false);
              openVoiceSettings();
            }}
            className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--hibi-accent-text)] hover:bg-[var(--hibi-accent-pill-bg)]"
          >
            <span className="flex items-center gap-1.5">
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>{t("ui_voices.todas_as_vozes_voicesupport")}</span>
            </span>
            <span>→</span>
          </button>
        </div>
      </div>
    </Popover>
  );
}
