import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Compass,
  Languages,
  MousePointerClick,
  Palette,
  ScanText,
  Sparkles,
  Volume2,
} from "lucide-react";
import {
  selectEnabledLanguages,
  selectOrderedTranslators,
  useHibiStore,
} from "@/store/useHibiStore";
import {
  ACCENT_PRESETS,
  getLocalizedDensityPresets,
  getLocalizedFontPresets,
  getLocalizedSurfacePresets,
} from "@/theme/hibiTheme";
import {
  HibiChibi,
  HibiIllustrationAsset,
  HibiModuleIcon,
  HibiStampAsset,
} from "@/components/mascot/HibiAssets";
import { HibiLogo } from "@/components/ui/HibiLogo";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { KeycapCombo } from "@/components/ui/Keycap";
import { oklchToHex } from "@/lib/utils";
import { useI18n } from "@/lib/i18n/useI18n";
import type { DensityMode, FontPreset, Options, SurfaceMode } from "@/types/hibi";

const STEP_TITLE_KEYS = [
  "ui_onboarding.step_boas_vindas",
  "ui_onboarding.step_idiomas_motor",
  "ui_onboarding.step_modo_mouse_ocr",
  "ui_onboarding.step_aparencia",
  "ui_onboarding.step_ecossistema",
] as const;

export function OnboardingView() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const hibiTheme = useHibiStore((s) => s.hibiTheme);
  const updateHibiTheme = useHibiStore((s) => s.updateHibiTheme);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const setOnboardingOpen = useHibiStore((s) => s.setOnboardingOpen);
  const openProductTour = useHibiStore((s) => s.openProductTour);
  const setActiveTab = useHibiStore((s) => s.setActiveTab);
  const showToast = useHibiStore((s) => s.showToast);

  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const surfacePresets = getLocalizedSurfacePresets(t);
  const fontPresets = getLocalizedFontPresets(t);
  const densityPresets = getLocalizedDensityPresets(t);

  const translators = useMemo(() => selectOrderedTranslators(boot, options), [boot, options]);
  const fromLangs = useMemo(() => selectEnabledLanguages(boot, options, true), [boot, options]);
  const toLangs = useMemo(() => selectEnabledLanguages(boot, options, false), [boot, options]);

  const [fromLang, setFromLang] = useState<number>(options?.General?.LanguageFrom ?? 1);
  const [toLang, setToLang] = useState<number>(options?.General?.LanguageTo ?? 17);
  const [primarySvcId, setPrimarySvcId] = useState<number>(
    options?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? 1
  );
  const [mouseOn, setMouseOn] = useState<boolean>(Boolean(options?.General?.MouseModeOn));
  const [mouseMode, setMouseMode] = useState<number>(options?.General?.MouseMode ?? 0);

  useEffect(() => {
    if (!options) return;
    setFromLang(options.General.LanguageFrom ?? 1);
    setToLang(options.General.LanguageTo ?? 17);
    setPrimarySvcId(options.General.ActiveServices?.[0] ?? translators[0]?.id ?? 1);
    setMouseOn(Boolean(options.General.MouseModeOn));
    setMouseMode(options.General.MouseMode ?? 0);
  }, [options, translators]);

  const finishOnboarding = async (savePrefs: boolean) => {
    setSaving(true);
    try {
      if (options) {
        const nextOrder = savePrefs
          ? [primarySvcId, ...options.ServicesOrder.filter((id) => id !== primarySvcId)]
          : options.ServicesOrder;
        const nextActive = savePrefs
          ? [primarySvcId, ...options.General.ActiveServices.filter((id) => id !== primarySvcId)]
          : options.General.ActiveServices;

        const nextOptions: Options = {
          ...options,
          Application: {
            ...options.Application,
            OnboardingCompleted: true,
          },
          ServicesOrder: nextOrder,
          General: savePrefs
            ? {
                ...options.General,
                LanguageFrom: fromLang,
                LanguageTo: toLang,
                ActiveServices: nextActive,
                MouseModeOn: mouseOn,
                MouseMode: mouseMode,
              }
            : options.General,
        };
        await saveOptions(nextOptions);
      }
      setOnboardingOpen(false);
      setActiveTab("translate");
      showToast(
        t("ui_onboarding.tudo_pronto_no_hibi"),
        savePrefs ? t("ui_onboarding.suas_preferencias_iniciais_foram_aplicadas") : undefined,
        "success"
      );
    } catch {
      setOnboardingOpen(false);
      setActiveTab("translate");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-onboarding-root="true"
      className="hibi-scroll flex h-full w-full flex-col justify-between gap-4 bg-[var(--hibi-bg)] p-4 sm:p-6 lg:p-8"
    >
      {/* Top Progress Header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <HibiLogo size={28} />
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--hibi-text)]">
              <span>{t("ui_onboarding.configuracao_inicial_do_hibi")}</span>
              <span className="rounded-md border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] px-2 py-0.5 text-[10px] font-semibold">
                {t("ui_onboarding.passo_de", { current: step + 1, total: STEP_TITLE_KEYS.length })}
              </span>
            </div>
            <p className="text-xs text-[var(--hibi-text-muted)]">
              {t("ui_onboarding.prepare_seu_desktop_companion_em_menos_de_")} </p>
          </div>
        </div>

        <nav aria-label={t("ui_onboarding.etapas_do_onboarding")} className="flex flex-wrap items-center gap-1.5">
          {STEP_TITLE_KEYS.map((titleKey, idx) => {
            const active = idx === step;
            const done = idx < step;
            return (
              <button
                key={titleKey}
                type="button"
                data-onboarding-step={idx}
                onClick={() => setStep(idx)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                    : done
                      ? "border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)] text-[var(--hibi-accent-text)]"
                      : "border-[var(--hibi-border)] bg-transparent text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <span className="font-mono text-[10px]">{idx + 1}</span>
                <span className="hidden sm:inline">{t(titleKey)}</span>
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Fluid Stage (adapts naturally from compact windows to fullscreen) */}
      <div className="grid min-h-0 flex-1 grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
        {/* Left Visual Stage */}
        <section className="flex flex-col items-center justify-between gap-4 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5 text-center lg:col-span-5">
          <div className="flex w-full items-center justify-between text-[11px] font-medium text-[var(--hibi-text-muted)]">
            <span>Hibi · 日々</span>
            <span>{t(STEP_TITLE_KEYS[step])}</span>
          </div>

          <div className="flex w-full flex-1 items-center justify-center py-2">
            {step === 0 ? (
              <HibiIllustrationAsset
                name="step-1-welcome"
                width={380}
                className="max-h-[260px] rounded-xl"
              />
            ) : step === 1 ? (
              <HibiIllustrationAsset
                name="step-2-translate"
                width={380}
                className="max-h-[260px] rounded-xl"
              />
            ) : step === 2 ? (
              <HibiIllustrationAsset
                name="step-3-routine"
                width={380}
                className="max-h-[260px] rounded-xl"
              />
            ) : step === 3 ? (
              <div className="flex flex-col items-center gap-3">
                <HibiChibi
                  state="wave"
                  size={156}
                  sticker
                  interactive={false}
                  staticPose
                  alt={t("ui_onboarding.mascote_mochi_do_hibi_acenando")}
                />
                <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-4 py-2 text-xs text-[var(--hibi-text)]">
                  {t("ui_onboarding.preview")} <strong>{surfacePresets.find((s) => s.id === hibiTheme.surface)?.label}</strong> ·{" "}
                  <span>{fontPresets.find((f) => f.id === hibiTheme.fontFamily)?.label}</span>
                </div>
              </div>
            ) : (
              <div className="flex w-full flex-col items-center gap-3">
                <HibiIllustrationAsset
                  name="step-4-ready"
                  width={360}
                  className="max-h-[240px] rounded-xl"
                />
              </div>
            )}
          </div>

          <div className="flex w-full items-center justify-center gap-3 border-t border-[var(--hibi-border)] pt-3">
            <HibiChibi
              state={
                step === 0
                  ? "wave"
                  : step === 1
                    ? "translate"
                    : step === 2
                      ? "peek"
                      : step === 3
                        ? "celebrate"
                        : "idle"
              }
              size={44}
              sticker
              interactive={false}
              staticPose
            />
            <span className="text-start text-xs text-[var(--hibi-text-muted)]">
              {step === 0 && t("ui_onboarding.mascot_tip_0")}
              {step === 1 && t("ui_onboarding.mascot_tip_1")}
              {step === 2 && t("ui_onboarding.mascot_tip_2")}
              {step === 3 && t("ui_onboarding.mascot_tip_3")}
              {step === 4 && t("ui_onboarding.mascot_tip_4")}
            </span>
          </div>
        </section>

        {/* Right Interactive Controls */}
        <section className="flex flex-col justify-between gap-4 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5 lg:col-span-7 lg:p-6">
          {step === 0 ? (
            <div className="space-y-5">
              <div>
                <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
                  {t("onboarding.welcome_title")}
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--hibi-text-muted)]">
                  {t("onboarding.welcome_subtitle")}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(
                  [
                    ["translate", "Hibi Translate", t("ui_onboarding.card_translate_desc")],
                    ["manga-lens", t("ui_onboarding.card_ocr_title"), t("ui_onboarding.card_ocr_desc")],
                    ["water", t("ui_onboarding.card_water_title"), t("ui_onboarding.card_water_desc")],
                    ["media", t("ui_onboarding.card_media_title"), t("ui_onboarding.card_media_desc")],
                  ] as const
                ).map(([iconName, title, desc]) => (
                  <div
                    key={iconName}
                    className="flex items-start gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3.5"
                  >
                    <HibiModuleIcon name={iconName} size={32} className="shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--hibi-text)]">{title}</div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
                        {desc}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-4 py-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--hibi-text)]">
                    {t("ui_tour.modal_title")}
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[var(--hibi-text-muted)]">
                    {t("ui_tour.modal_subtitle")}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="onboarding-product-tour-btn"
                  onClick={() => openProductTour("tour")}
                >
                  <Compass className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                  <span>{t("ui_tour.try_onboarding_cta")}</span>
                </Button>
              </div>
            </div>
          ) : null}

          {step === 1 ? (
            <div className="space-y-5">
              <div>
                <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
                  <Languages className="h-5 w-5 text-[var(--hibi-accent-text)]" />
                  {t("ui_onboarding.idiomas_motor_preferido")} </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--hibi-text-muted)]">
                  {t("ui_onboarding.defina_seus_idiomas_padrao_e_qual_servico_")} </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="space-y-1.5 text-xs">
                  <span className="font-semibold text-[var(--hibi-text)]">{t("translate.source_lang_aria")}</span>
                  <Select
                    aria-label={t("ui_onboarding.idioma_de_origem_inicial")}
                    value={String(fromLang)}
                    onValueChange={(v) => setFromLang(Number(v))}
                    options={fromLangs.map((l) => ({ value: String(l.id), label: l.name }))}
                    className="h-9 w-full"
                  />
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="font-semibold text-[var(--hibi-text)]">{t("translate.target_lang_aria")}</span>
                  <Select
                    aria-label={t("ui_onboarding.idioma_de_destino_inicial")}
                    value={String(toLang)}
                    onValueChange={(v) => setToLang(Number(v))}
                    options={toLangs.map((l) => ({ value: String(l.id), label: l.name }))}
                    className="h-9 w-full"
                  />
                </label>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-[var(--hibi-text)]">
                  {t("ui_onboarding.motor_principal_de_traducao")} </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {translators.slice(0, 6).map((svc) => {
                    const active = svc.id === primarySvcId;
                    return (
                      <button
                        key={svc.id}
                        type="button"
                        onClick={() => setPrimarySvcId(svc.id)}
                        className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-start text-xs font-medium transition-colors ${
                          active
                            ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                            : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        {svc.icon_data_url ? (
                          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-white p-0.5">
                            <img src={svc.icon_data_url} alt="" className="h-3.5 w-3.5 object-contain" />
                          </span>
                        ) : null}
                        <span className="truncate">{svc.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            <div className="space-y-5">
              <div>
                <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
                  <MousePointerClick className="h-5 w-5 text-[var(--hibi-accent-text)]" />
                  {t("ui_onboarding.modo_mouse_barra_flutuante_ocr")} </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--hibi-text-muted)]">
                  {t("ui_onboarding.com_o_modo_mouse_ligado_basta_selecionar_q")} </p>
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-4 py-3.5">
                <div>
                  <div className="text-xs font-semibold text-[var(--hibi-text)]">
                    {t("ui_onboarding.ativar_modo_mouse_ao_selecionar_texto")} </div>
                  <div className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                    {t("ui_onboarding.exibe_acoes_instantaneas_perto_do_cursor_q")} </div>
                </div>
                <Switch
                  aria-label={t("ui_onboarding.ativar_modo_mouse_no_onboarding")}
                  checked={mouseOn}
                  onCheckedChange={setMouseOn}
                />
              </label>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-[var(--hibi-text)]">
                  {t("ui_onboarding.ao_selecionar_texto_com_o_mouse")} </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {(
                    [
                      [0, t("ui_onboarding.barra_de_icones"), t("ui_onboarding.barra_de_icones_hint")],
                      [1, t("ui_onboarding.popup_direto"), t("ui_onboarding.popup_direto_hint")],
                      [2, t("ui_onboarding.popup_audio"), t("ui_onboarding.popup_audio_hint")],
                    ] as const
                  ).map(([val, lbl, hint]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setMouseMode(val)}
                      className={`flex cursor-pointer flex-col items-start gap-1 rounded-xl border p-3 text-start transition-colors ${
                        mouseMode === val
                          ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                          : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      <span className="text-xs font-semibold text-[var(--hibi-text)]">{lbl}</span>
                      <span className="text-[11px] leading-snug">{hint}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3.5 sm:grid-cols-3">
                <div className="flex items-center justify-between gap-2 text-xs sm:flex-col sm:items-start">
                  <span className="flex items-center gap-1.5 text-[var(--hibi-text-muted)]">
                    <Languages className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                    {t("windows.tray_open_hibi")} </span>
                  <KeycapCombo combo="Ctrl + C + C" />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs sm:flex-col sm:items-start">
                  <span className="flex items-center gap-1.5 text-[var(--hibi-text-muted)]">
                    <ScanText className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                    {t("ui_onboarding.captura_ocr")} </span>
                  <KeycapCombo combo={t("ui_onboarding.ocr_in_bar")} />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs sm:flex-col sm:items-start">
                  <span className="flex items-center gap-1.5 text-[var(--hibi-text-muted)]">
                    <Volume2 className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                    {t("ui_onboarding.comandos")} </span>
                  <KeycapCombo combo="Ctrl + K" />
                </div>
              </div>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="space-y-4">
              <div>
                <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
                  <Palette className="h-5 w-5 text-[var(--hibi-accent-text)]" />
                  {t("ui_onboarding.aparencia_solida_confortavel")} </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--hibi-text-muted)]">
                  {t("ui_onboarding.escolha_sua_paleta_solida_sem_brilho_exces")} </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {surfacePresets.map((sp) => {
                  const selected = hibiTheme.surface === sp.id;
                  return (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() => updateHibiTheme({ surface: sp.id as SurfaceMode })}
                      className={`flex cursor-pointer flex-col items-start gap-1.5 rounded-xl border p-2.5 text-start transition-colors ${
                        selected
                          ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]"
                          : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] hover:border-[var(--hibi-border-strong)]"
                      }`}
                    >
                      <div
                        className="flex h-8 w-full items-center gap-1 rounded border px-1.5"
                        style={{ background: sp.previewBg, borderColor: sp.previewBorder }}
                      >
                        <span className="h-2.5 w-2.5 rounded-full" style={{ background: sp.previewAccent }} />
                        <span className="h-2 flex-1 rounded" style={{ background: sp.previewCard }} />
                      </div>
                      <span className="text-xs font-semibold text-[var(--hibi-text)]">{sp.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {ACCENT_PRESETS.map((p) => {
                  const swatchHex = oklchToHex(0.68, p.chroma, p.hue);
                  const active =
                    Math.abs(hibiTheme.accentHue - p.hue) < 10 &&
                    Math.abs(hibiTheme.accentChroma - p.chroma) < 0.04;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => updateHibiTheme({ accentHue: p.hue, accentChroma: p.chroma })}
                      className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-start text-xs font-medium ${
                        active
                          ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                          : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)]"
                      }`}
                    >
                      <span
                        className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/25"
                        style={{ background: swatchHex }}
                      />
                      <span className="truncate">{p.name}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">{t("ui_onboarding.fonte")}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {fontPresets.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => updateHibiTheme({ fontFamily: f.id as FontPreset })}
                        className={`cursor-pointer rounded-lg border px-2 py-1 text-[11px] font-medium ${
                          hibiTheme.fontFamily === f.id
                            ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                            : "border-[var(--hibi-border)] text-[var(--hibi-text-muted)]"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">{t("ui_onboarding.densidade")}</div>
                  <SegmentedControl<DensityMode>
                    aria-label={t("ui_onboarding.densidade_no_onboarding")}
                    value={hibiTheme.density}
                    onValueChange={(v) => updateHibiTheme({ density: v })}
                    options={densityPresets.map((d) => ({ value: d.id, label: d.label }))}
                  />
                </div>
              </div>
            </div>
          ) : null}

          {step === 4 ? (
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
                    <Sparkles className="h-5 w-5 text-[var(--hibi-accent-text)]" />
                    {t("ui_onboarding.tudo_pronto_para_comecar")} </h1>
                  <p className="mt-1.5 text-sm leading-relaxed text-[var(--hibi-text-muted)]">
                    {t("ui_onboarding.suas_ferramentas_de_traducao_estao_ativas_")} </p>
                </div>
                <HibiStampAsset name="hibi-founder" size={76} className="hidden shrink-0 sm:block" />
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {(
                  [
                    ["translate", t("ui_onboarding.mod_tradutor"), true],
                    ["manga-lens", t("ui_onboarding.mod_ocr_tela"), true],
                    ["shortcuts", t("ui_onboarding.mod_atalhos_bandeja"), true],
                    ["water", "Hibi Water", false],
                    ["media", "Hibi Media", false],
                    ["live", "Hibi Live", false],
                  ] as const
                ).map(([iconName, title, isActive]) => (
                  <div
                    key={iconName}
                    className="flex items-center gap-2.5 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3"
                  >
                    <HibiModuleIcon name={iconName} size={28} className="shrink-0" />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[var(--hibi-text)]">{title}</div>
                      <div
                        className={`text-[10px] font-medium ${
                          isActive
                            ? "text-emerald-400"
                            : "text-[var(--hibi-accent-text)]"
                        }`}
                      >
                        {isActive ? t("ui_onboarding.status_ativo") : t("ui_onboarding.status_em_breve")}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* Footer Navigation */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--hibi-border)] pt-4">
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => void finishOnboarding(false)}
            >
              {t("common.skip")}
            </Button>

            <div className="flex items-center gap-2">
              {step > 0 ? (
                <Button
                  size="md"
                  variant="secondary"
                  disabled={saving}
                  onClick={() => setStep((s) => Math.max(0, s - 1))}
                >
                  <ArrowLeft className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
                  <span>{t("common.back")}</span>
                </Button>
              ) : null}

              {step < STEP_TITLE_KEYS.length - 1 ? (
                <Button
                  size="md"
                  variant="primary"
                  onClick={() => setStep((s) => Math.min(STEP_TITLE_KEYS.length - 1, s + 1))}
                >
                  <span>{t("common.next")}</span>
                  <ArrowRight className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
                </Button>
              ) : (
                <Button
                  size="md"
                  variant="primary"
                  disabled={saving}
                  onClick={() => void finishOnboarding(true)}
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{t("common.finish")}</span>
                </Button>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
