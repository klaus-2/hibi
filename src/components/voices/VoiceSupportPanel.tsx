import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Globe,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Star,
  Volume2,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import {
  VOICE_CATEGORY_LABELS,
  VOICE_GENDER_LABELS,
  VOICE_QUALITY_LABELS,
  extractUniqueLocales,
  filterVoices,
  getSamplePhraseForLocale,
  resolveBestVoiceForLanguage,
} from "@/lib/voices/voiceCatalog";
import type { VoiceGender } from "@/lib/voices/voiceTypes";
import { voiceSupport } from "@/lib/voices/voiceSupport";
import { Button } from "@/components/ui/Button";
import { Slider } from "@/components/ui/Slider";
import { Switch } from "@/components/ui/Switch";
import { Select } from "@/components/ui/Select";
import { useI18n } from "@/lib/i18n/useI18n";

const GENDER_FILTER_OPTIONS: ReadonlyArray<{
  value: VoiceGender | "all";
  labelKey: string;
}> = [
  { value: "all", labelKey: "ui_voices.todos" },
  { value: "female", labelKey: "ui_voices.feminina" },
  { value: "male", labelKey: "ui_voices.masculina" },
  { value: "neutral", labelKey: "ui_voices.neutra" },
];

const PREFERRED_GENDER_OPTIONS: ReadonlyArray<{
  value: VoiceGender | "any";
  labelKey: string;
}> = [
  { value: "any", labelKey: "ui_voices.qualquer" },
  { value: "female", labelKey: "ui_voices.feminina" },
  { value: "male", labelKey: "ui_voices.masculina" },
  { value: "neutral", labelKey: "ui_voices.neutra" },
];

function formatCompactVoiceId(id: string): string {
  if (/^HKEY_/i.test(id) && id.includes("\\")) {
    const tail = id.split("\\").pop()?.trim();
    if (tail) return tail;
  }
  return id;
}

function formatShortVoiceName(name: string): string {
  const cleaned = name.replace(/^(?:Microsoft|Apple|Google)\s+/i, "").trim();
  const first = cleaned.split(/[\s-(]+/)[0];
  return first || name.split(" ")[0] || name;
}

export function VoiceSupportPanel() {
  const { t } = useI18n();
  const nativeVoices = useHibiStore((s) => s.nativeVoices);
  const voicesLoading = useHibiStore((s) => s.voicesLoading);
  const voicesSourceLabel = useHibiStore((s) => s.voicesSourceLabel);
  const voicesDiscoveryInfo = useHibiStore((s) => s.voicesDiscoveryInfo);
  const voicePrefs = useHibiStore((s) => s.voicePrefs);
  const activeSpeakingVoiceId = useHibiStore((s) => s.activeSpeakingVoiceId);
  const refreshNativeVoices = useHibiStore((s) => s.refreshNativeVoices);
  const updateVoicePrefs = useHibiStore((s) => s.updateVoicePrefs);
  const setDefaultNativeVoice = useHibiStore((s) => s.setDefaultNativeVoice);
  const setLanguageNativeVoice = useHibiStore((s) => s.setLanguageNativeVoice);
  const resetVoicePrefs = useHibiStore((s) => s.resetVoicePrefs);
  const previewNativeVoice = useHibiStore((s) => s.previewNativeVoice);
  const stopNativeVoicePreview = useHibiStore((s) => s.stopNativeVoicePreview);
  const showToast = useHibiStore((s) => s.showToast);

  const [query, setQuery] = useState("");
  const [localeFilter, setLocaleFilter] = useState("all");
  const [genderFilter, setGenderFilter] = useState<VoiceGender | "all">("all");
  const [localOnly, setLocalOnly] = useState(false);
  const [sampleText, setSampleText] = useState("");

  useEffect(() => {
    void refreshNativeVoices(false);
    const unsub = voiceSupport.onVoicesChanged(() => {
      void refreshNativeVoices(true);
    });
    return () => {
      unsub();
    };
  }, [refreshNativeVoices]);

  const uniqueLocales = useMemo(() => extractUniqueLocales(nativeVoices), [nativeVoices]);

  const filteredVoices = useMemo(
    () =>
      filterVoices(nativeVoices, {
        query,
        locale: localeFilter,
        gender: genderFilter,
        localOnly,
      }),
    [genderFilter, localOnly, localeFilter, nativeVoices, query]
  );

  const localVoicesCount = useMemo(
    () => nativeVoices.filter((v) => v.localService).length,
    [nativeVoices]
  );

  const resolvedDefaultVoice = useMemo(
    () => resolveBestVoiceForLanguage(nativeVoices, localeFilter !== "all" ? localeFilter : "pt-BR", voicePrefs),
    [localeFilter, nativeVoices, voicePrefs]
  );

  const boundLanguageEntries = useMemo(() => {
    return Object.entries(voicePrefs.voiceByLanguage).map(([locale, voiceId]) => {
      const voice = nativeVoices.find((v) => v.id === voiceId);
      return { locale, voiceId, voiceName: voice?.name ?? voiceId };
    });
  }, [nativeVoices, voicePrefs.voiceByLanguage]);

  return (
    <section
      data-testid="voice-support-panel"
      className="space-y-4 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <Volume2 className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
            <h2 className="text-[14px] font-semibold text-[var(--hibi-text)]">
              {t("ui_voices.vozes_nativas_selecionaveis_voicesupport")} </h2>
          </div>
          <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
            {nativeVoices.length} {t("ui_voices.vozes")} {uniqueLocales.length} {t("ui_voices.locales")} {localVoicesCount} {t("ui_voices.locais_offline")} {voicesDiscoveryInfo.oneCoreCount > 0 || voicesDiscoveryInfo.sapi5Count > 0 ? (
              <>
                <span className="mx-1.5 opacity-45">·</span>
                <span>
                  {voicesDiscoveryInfo.oneCoreCount} {t("ui_voices.onecore")} {voicesDiscoveryInfo.sapi5Count} SAPI 5
                </span>
              </>
            ) : null}
            <span className="mx-1.5 opacity-45">·</span>
            <span data-testid="voices-source-label">{voicesSourceLabel}</span>
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={voicesLoading}
            onClick={() => void refreshNativeVoices(true)}
            data-testid="voices-refresh-btn"
          >
            {voicesLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>{t("ui_voices.atualizar")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              stopNativeVoicePreview();
              resetVoicePrefs();
              showToast(
                t("ui_voices.preferencias_de_voz_restauradas"),
                t("ui_voices.selecao_automatica_reativada"),
                "info"
              );
            }}
            data-testid="voices-reset-btn"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{t("common.reset")}</span>
          </Button>
        </div>
      </div>

      {/* Calibration Controls (Rate, Pitch, Volume, Auto-Match, Preferred Gender) */}
      <div className="grid grid-cols-1 gap-4 border-y border-[var(--hibi-border)] py-4 lg:grid-cols-12">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:col-span-7">
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--hibi-text-muted)]">
              <span>{t("ui_voices.velocidade")}</span>
              <span className="font-mono tabular-nums text-[var(--hibi-text)]">
                {voicePrefs.rate.toFixed(2)}×
              </span>
            </div>
            <Slider
              aria-label={t("ui_voices.velocidade_da_voz_nativa")}
              min={0.5}
              max={2.0}
              step={0.05}
              value={voicePrefs.rate}
              onValueChange={(v) => updateVoicePrefs({ rate: Number(v.toFixed(2)) })}
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--hibi-text-muted)]">
              <span>{t("ui_voices.tom_pitch")}</span>
              <span className="font-mono tabular-nums text-[var(--hibi-text)]">
                {voicePrefs.pitch.toFixed(2)}
              </span>
            </div>
            <Slider
              aria-label={t("ui_voices.tom_da_voz_nativa")}
              min={0.5}
              max={2.0}
              step={0.05}
              value={voicePrefs.pitch}
              onValueChange={(v) => updateVoicePrefs({ pitch: Number(v.toFixed(2)) })}
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--hibi-text-muted)]">
              <span>{t("ui_voices.volume")}</span>
              <span className="font-mono tabular-nums text-[var(--hibi-text)]">
                {Math.round(voicePrefs.volume * 100)}%
              </span>
            </div>
            <Slider
              aria-label={t("ui_voices.volume_da_voz_nativa")}
              min={0}
              max={1}
              step={0.05}
              value={voicePrefs.volume}
              onValueChange={(v) => updateVoicePrefs({ volume: Number(v.toFixed(2)) })}
            />
          </div>
        </div>

        <div className="space-y-2.5 lg:col-span-5 lg:border-l lg:border-[var(--hibi-border)] lg:pl-4">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-[var(--hibi-text)]">{t("ui_voices.casar_idioma_automaticamente")}</span>
            <Switch
              checked={voicePrefs.autoMatchLanguage}
              onCheckedChange={(checked) => updateVoicePrefs({ autoMatchLanguage: checked })}
              aria-label={t("ui_voices.casar_idioma_automaticamente")}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-[var(--hibi-text)]">{t("ui_voices.preferir_vozes_offline_locais")}</span>
            <Switch
              checked={voicePrefs.preferLocalOffline}
              onCheckedChange={(checked) => updateVoicePrefs({ preferLocalOffline: checked })}
              aria-label={t("ui_voices.preferir_vozes_offline_locais")}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span className="text-[11px] text-[var(--hibi-text-muted)]">{t("ui_voices.genero_preferido")}</span>
            <div
              role="group"
              aria-label={t("ui_voices.genero_preferido_para_selecao_automatica")}
              className="inline-flex items-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5"
            >
              {PREFERRED_GENDER_OPTIONS.map((opt) => {
                const active = voicePrefs.preferredGender === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`voice-pref-gender-${opt.value}`}
                    onClick={() => updateVoicePrefs({ preferredGender: opt.value })}
                    className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      active
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {t(opt.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Active Per-Language Voice Bindings */}
      {boundLanguageEntries.length > 0 ? (
        <div
          data-testid="voice-language-bindings"
          className="space-y-1.5 border-b border-[var(--hibi-border)] pb-3"
        >
          <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("ui_voices.vozes_fixadas_por_idioma")}{boundLanguageEntries.length})
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
            {boundLanguageEntries.map((entry) => (
              <div
                key={entry.locale}
                data-testid={`voice-binding-${entry.locale}`}
                className="inline-flex items-center gap-1.5 text-[var(--hibi-text)]"
              >
                <span className="font-mono text-[11px] text-[var(--hibi-accent-text)]">
                  {entry.locale}
                </span>
                <span className="opacity-45">→</span>
                <span className="font-medium">{entry.voiceName}</span>
                <button
                  type="button"
                  aria-label={t("ui_voices.remover_vinculo_de", { locale: entry.locale })}
                  onClick={() => setLanguageNativeVoice(entry.locale, null)}
                  className="ml-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("ui_voices.filtrar_por_nome_id_locale_ou_provedor")}
            data-testid="voices-search-input"
            className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] pl-8 pr-3 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/70 outline-none focus:border-[var(--hibi-accent-pill-border)]"
          />
        </div>

        <Select
          aria-label={t("ui_voices.filtrar_por_locale")}
          value={localeFilter}
          onValueChange={setLocaleFilter}
          options={[
            { value: "all", label: t("ui_voices.todos_os_locales_count", { count: uniqueLocales.length }) },
            ...uniqueLocales.map((loc) => ({ value: loc, label: loc })),
          ]}
          className="w-44"
        />

        <div
          role="group"
          aria-label={t("ui_voices.filtrar_vozes_por_genero")}
          className="inline-flex items-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5"
        >
          {GENDER_FILTER_OPTIONS.map((opt) => {
            const active = genderFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                data-testid={`voices-filter-gender-${opt.value}`}
                onClick={() => setGenderFilter(opt.value)}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  active
                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                {t(opt.labelKey)}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="voices-filter-local-only"
          aria-pressed={localOnly}
          onClick={() => setLocalOnly((v) => !v)}
          className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
            localOnly
              ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
              : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
          }`}
        >
          <HardDrive className="h-3.5 w-3.5" />
          <span>{t("ocr_models.badge_offline")}</span>
        </button>
      </div>

      {/* High-Density Voice Catalog List */}
      <div
        data-testid="voices-catalog-list"
        className="hibi-scroll max-h-80 divide-y divide-[var(--hibi-border)]/70 overflow-y-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/45"
      >
        {voicesLoading && nativeVoices.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--hibi-text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t("ui_voices.descobrindo_vozes_nativas_do_sistema")}</span>
          </div>
        ) : filteredVoices.length === 0 ? (
          <div className="space-y-1.5 py-8 text-center text-xs text-[var(--hibi-text-muted)]">
            <p>{t("ui_voices.nenhuma_voz_encontrada_com_os_filtros_atua")}</p>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setLocaleFilter("all");
                setGenderFilter("all");
                setLocalOnly(false);
              }}
              className="cursor-pointer font-medium text-[var(--hibi-accent-text)] hover:underline"
            >
              {t("ui_voices.limpar_filtros")} </button>
          </div>
        ) : (
          filteredVoices.map((voice) => {
            const isGlobalDefault = voicePrefs.defaultVoiceId === voice.id;
            const isBoundForLocale = voicePrefs.voiceByLanguage[voice.locale] === voice.id;
            const isSpeaking = activeSpeakingVoiceId === voice.id;

            return (
              <div
                key={voice.id}
                data-testid={`voice-row-${voice.id}`}
                data-voice-locale={voice.locale}
                data-voice-gender={voice.gender}
                className={`flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs transition-colors sm:flex-nowrap ${
                  isGlobalDefault || isBoundForLocale
                    ? "bg-[var(--hibi-accent-pill-bg)]/40"
                    : "hover:bg-[var(--hibi-elevated)]/40"
                }`}
              >
                {/* Left: Name, ID, and unboxed metadata */}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-semibold text-[var(--hibi-text)]">
                      {voice.name}
                    </span>
                    {isGlobalDefault ? (
                      <span className="shrink-0 text-[10.5px] font-medium text-[var(--hibi-accent-text)]">
                        {t("ui_voices.padrao_global")} </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
                    <span className="font-mono text-[var(--hibi-text)]/85">{voice.locale}</span>
                    <span aria-hidden="true" className="opacity-45">
                      ·
                    </span>
                    <span>{VOICE_GENDER_LABELS[voice.gender]}</span>
                    <span aria-hidden="true" className="opacity-45">
                      ·
                    </span>
                    <span>{VOICE_QUALITY_LABELS[voice.quality]}</span>
                    {voice.category ? (
                      <>
                        <span aria-hidden="true" className="opacity-45">
                          ·
                        </span>
                        <span>{VOICE_CATEGORY_LABELS[voice.category]}</span>
                      </>
                    ) : null}
                    <span aria-hidden="true" className="opacity-45">
                      ·
                    </span>
                    <span>{voice.localService ? t("ui_voices.local_offline") : t("ui_voices.rede")}</span>
                    <span aria-hidden="true" className="hidden opacity-45 md:inline">
                      ·
                    </span>
                    <span
                      title={voice.id}
                      className="hidden max-w-[240px] truncate font-mono text-[10px] opacity-70 md:inline"
                    >
                      {formatCompactVoiceId(voice.id)}
                    </span>
                  </div>
                </div>

                {/* Right: Functional Row Actions */}
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant={isSpeaking ? "accentSoft" : "ghost"}
                    onClick={() => void previewNativeVoice(voice, sampleText || undefined)}
                    aria-label={isSpeaking ? t("ui_voices.parar_teste_de", { name: voice.name }) : t("ui_voices.testar_voz", { name: voice.name })}
                    data-testid={`voice-test-${voice.id}`}
                    className="h-7 px-2.5 text-[11px] whitespace-nowrap"
                  >
                    {isSpeaking ? (
                      <>
                        <Square className="h-3 w-3" />
                        <span>{t("common.stop")}</span>
                      </>
                    ) : (
                      <>
                        <Play className="h-3 w-3" />
                        <span>{t("services_mgr.btn_test")}</span>
                      </>
                    )}
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant={isBoundForLocale ? "accentSoft" : "secondary"}
                    onClick={() => {
                      const nextId = isBoundForLocale ? null : voice.id;
                      setLanguageNativeVoice(voice.locale, nextId);
                      showToast(
                        nextId
                          ? t("ui_voices.voz_fixada_para", { locale: voice.locale })
                          : t("ui_voices.vinculo_removido_para", { locale: voice.locale }),
                        voice.name,
                        "success"
                      );
                    }}
                    data-testid={`voice-bind-locale-${voice.id}`}
                    className="h-7 px-2.5 text-[11px] whitespace-nowrap"
                  >
                    {isBoundForLocale ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Globe className="h-3 w-3" />
                    )}
                    <span>{isBoundForLocale ? voice.locale : t("ui_voices.usar_em", { locale: voice.locale })}</span>
                  </Button>

                  <Button
                    type="button"
                    size="icon"
                    variant={isGlobalDefault ? "accentSoft" : "ghost"}
                    onClick={() => {
                      const nextId = isGlobalDefault ? null : voice.id;
                      setDefaultNativeVoice(nextId);
                      showToast(
                        nextId
                          ? t("ui_voices.voz_padrao_global_definida")
                          : t("ui_voices.voz_padrao_voltou_para_automatico"),
                        voice.name,
                        "success"
                      );
                    }}
                    title={
                      isGlobalDefault
                        ? t("ui_voices.remover_como_voz_padrao_global")
                        : t("ui_voices.definir_como_voz_padrao_global")
                    }
                    aria-label={t("ui_voices.definir_como_padrao_global", { name: voice.name })}
                    data-testid={`voice-set-default-${voice.id}`}
                    className="h-7 w-7"
                  >
                    <Star
                      className={`h-3.5 w-3.5 ${
                        isGlobalDefault ? "fill-amber-400 text-amber-400" : ""
                      }`}
                    />
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Custom Audition Test Input */}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <input
          type="text"
          value={sampleText}
          onChange={(e) => setSampleText(e.target.value)}
          placeholder={
            resolvedDefaultVoice
              ? t("ui_voices.frase_de_teste_personalizada_padrao", { v1: getSamplePhraseForLocale(resolvedDefaultVoice.locale) })
              : t("ui_voices.digite_uma_frase_personalizada_para_testar")
          }
          data-testid="voices-sample-input"
          className="h-8 min-w-[220px] flex-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/65 outline-none focus:border-[var(--hibi-accent-pill-border)]"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!resolvedDefaultVoice}
          onClick={() => {
            if (!resolvedDefaultVoice) return;
            void previewNativeVoice(resolvedDefaultVoice, sampleText || undefined);
          }}
          data-testid="voices-preview-active-btn"
          className="whitespace-nowrap"
        >
          <Play className="h-3.5 w-3.5" />
          <span>
            {t("ui_voices.ouvir_ativa")}{resolvedDefaultVoice ? ` (${formatShortVoiceName(resolvedDefaultVoice.name)})` : ""}
          </span>
        </Button>
      </div>
    </section>
  );
}
