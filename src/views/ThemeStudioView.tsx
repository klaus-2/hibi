import { useState } from "react";
import { Check, LayoutPanelTop, Palette, RotateCcw } from "lucide-react";
import { HibiCompanion } from "@/components/mascot/HibiCompanion";
import { LayoutStudioPanel } from "@/components/layout/LayoutStudioPanel";
import { useHibiStore } from "@/store/useHibiStore";
import {
  ACCENT_PRESETS,
  getLocalizedDensityPresets,
  getLocalizedFontPresets,
  getLocalizedRadiusPresets,
  getLocalizedSurfacePresets,
} from "@/theme/hibiTheme";
import { hexToOklch, isValidHexColor, oklchToHex } from "@/lib/utils";
import { Slider } from "@/components/ui/Slider";
import { Button } from "@/components/ui/Button";
import { Keycap } from "@/components/ui/Keycap";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { useI18n } from "@/lib/i18n/useI18n";
import type { DensityMode, FontPreset, RadiusScale, SurfaceMode } from "@/types/hibi";

const HUE_GRADIENT =
  "linear-gradient(90deg, oklch(0.68 0.19 0), oklch(0.68 0.19 60), oklch(0.68 0.19 120), oklch(0.68 0.19 180), oklch(0.68 0.19 240), oklch(0.68 0.19 300), oklch(0.68 0.19 360))";

export function ThemeStudioView() {
  const { t } = useI18n();
  const hibiTheme = useHibiStore((s) => s.hibiTheme);
  const palette = useHibiStore((s) => s.palette);
  const updateHibiTheme = useHibiStore((s) => s.updateHibiTheme);
  const resetHibiTheme = useHibiStore((s) => s.resetHibiTheme);
  const themeStudioTab = useHibiStore((s) => s.themeStudioTab);
  const setThemeStudioTab = useHibiStore((s) => s.setThemeStudioTab);
  const resetLayoutToDefault = useHibiStore((s) => s.resetLayoutToDefault);
  const [hexDraft, setHexDraft] = useState("");
  const surfacePresets = getLocalizedSurfacePresets(t);
  const fontPresets = getLocalizedFontPresets(t);
  const densityPresets = getLocalizedDensityPresets(t);
  const radiusPresets = getLocalizedRadiusPresets(t);

  const applyCustomHexToAccent = (hex: string) => {
    setHexDraft(hex);
    if (!isValidHexColor(hex)) return;
    const oklch = hexToOklch(hex);
    if (oklch) {
      updateHibiTheme({
        accentHue: Math.round(oklch.h),
        accentChroma: Number(Math.min(0.28, Math.max(0.01, oklch.c)).toFixed(2)),
      });
    }
  };

  return (
    <div className="hibi-scroll h-full w-full px-4 py-5 sm:px-6 lg:px-8">
      <div className="w-full space-y-5 pb-8">
        {/* Header */}
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-[19px] font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
              {themeStudioTab === "layout" ? (
                <LayoutPanelTop className="h-[18px] w-[18px] text-[var(--hibi-accent-text)]" />
              ) : (
                <Palette className="h-[18px] w-[18px] text-[var(--hibi-accent-text)]" />
              )}
              {themeStudioTab === "layout" ? t("theme.layout_title") : t("theme.title")}
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
              {themeStudioTab === "layout" ? t("theme.layout_subtitle") : t("theme.subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label={t("theme.title")}
              data-testid="theme-studio-tabs"
              className="inline-flex items-center rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={themeStudioTab === "appearance"}
                data-testid="theme-tab-appearance"
                onClick={() => setThemeStudioTab("appearance")}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  themeStudioTab === "appearance"
                    ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "border-transparent text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <Palette className="h-3.5 w-3.5" />
                <span>{t("theme.tab_appearance")}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={themeStudioTab === "layout"}
                data-testid="theme-tab-layout"
                onClick={() => setThemeStudioTab("layout")}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  themeStudioTab === "layout"
                    ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "border-transparent text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <LayoutPanelTop className="h-3.5 w-3.5" />
                <span>{t("theme.tab_layout")}</span>
              </button>
            </div>
            {themeStudioTab === "appearance" ? (
              <span className="font-mono text-[10.5px] tabular-nums text-[var(--hibi-text-muted)]">
                AA {palette.primaryContrast}:1 {palette.primaryContrast >= 4.5 ? "OK" : t("ui_themes.contrast_low")}
              </span>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              onClick={themeStudioTab === "layout" ? resetLayoutToDefault : resetHibiTheme}
              data-testid="theme-studio-reset-btn"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t("common.reset_default")}</span>
            </Button>
          </div>
        </header>

        {themeStudioTab === "layout" ? (
          <LayoutStudioPanel />
        ) : (
          <>
        {/* Live HUD Preview with Classic Mochi Mascot */}
        <section
          className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5"
          style={{ borderRadius: "var(--hibi-radius-card)" }}
        >
          <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex items-center gap-4">
              <div className="flex shrink-0 items-center justify-center rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2">
                <HibiCompanion
                  pose="wave"
                  size={84}
                  sticker
                  interactive={false}
                  staticPose
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="hibi-nav-pill-active rounded-[var(--hibi-radius-ctrl)] px-2.5 py-1 text-[11px] font-medium">
                    {t("theme.live_preview")}
                  </span>
                  <Keycap className="text-[10px]">Ctrl</Keycap>
                  <Keycap className="text-[10px]">K</Keycap>
                </div>
                <div className="text-xs leading-relaxed text-[var(--hibi-text)]">
                  <span className="text-[var(--hibi-text-muted)]">{t("ui_themes.hello_world")} </span>
                  <span className="font-medium">{t("ui_themes.ola_mundo")}</span>
                </div>
                <div className="text-[11px] text-[var(--hibi-text-muted)]">
                  {surfacePresets.find((s) => s.id === hibiTheme.surface)?.label ?? hibiTheme.surface} ·{" "}
                  {fontPresets.find((f) => f.id === hibiTheme.fontFamily)?.label ?? hibiTheme.fontFamily} ·{" "}
                  {Math.round(hibiTheme.fontScale * 100)}%
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
              <Button size="sm" variant="secondary">
                OCR
              </Button>
              <Button size="sm" variant="primary">
                {t("translate.translate_action")}
              </Button>
            </div>
          </div>
        </section>

        {/* Solid Surface Selector */}
        <section className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[13px] font-semibold text-[var(--hibi-text)]">
              {t("theme.surface_title")}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
              {surfacePresets.length}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {surfacePresets.map((sp) => {
              const selected = hibiTheme.surface === sp.id;
              return (
                <button
                  key={sp.id}
                  type="button"
                  onClick={() => updateHibiTheme({ surface: sp.id as SurfaceMode })}
                  className={`flex cursor-pointer flex-col items-start gap-2 rounded-xl border p-3 text-left transition-colors ${
                    selected
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)]"
                  }`}
                >
                  <div
                    className="flex h-16 w-full overflow-hidden rounded-lg border"
                    style={{ background: sp.previewBg, borderColor: sp.previewBorder }}
                  >
                    <div
                      className="flex w-5 shrink-0 flex-col items-center gap-1.5 border-r py-2"
                      style={{ background: sp.previewSidebar, borderColor: sp.previewBorder }}
                    >
                      <span className="h-1.5 w-2.5 rounded-full" style={{ background: sp.previewAccent }} />
                      <span
                        className="h-1 w-2 rounded-full opacity-35"
                        style={{ background: sp.id === "light" ? "#2A2338" : "#E8E4F4" }}
                      />
                      <span
                        className="h-1 w-2 rounded-full opacity-25"
                        style={{ background: sp.id === "light" ? "#2A2338" : "#E8E4F4" }}
                      />
                    </div>
                    <div className="flex flex-1 flex-col gap-1.5 p-1.5">
                      <div className="flex items-center justify-between">
                        <span
                          className="h-1 w-7 rounded-full opacity-35"
                          style={{ background: sp.id === "light" ? "#2A2338" : "#E8E4F4" }}
                        />
                        <span className="h-2 w-5 rounded-full" style={{ background: sp.previewAccent }} />
                      </div>
                      <div className="grid flex-1 grid-cols-2 gap-1.5">
                        <span
                          className="flex flex-col gap-1 rounded border p-1"
                          style={{ background: sp.previewCard, borderColor: sp.previewBorder }}
                        >
                          <span
                            className="h-1 w-3/4 rounded-full opacity-35"
                            style={{ background: sp.id === "light" ? "#2A2338" : "#E8E4F4" }}
                          />
                          <span
                            className="h-1 w-1/2 rounded-full opacity-20"
                            style={{ background: sp.id === "light" ? "#2A2338" : "#E8E4F4" }}
                          />
                        </span>
                        <span
                          className="flex flex-col gap-1 rounded border p-1"
                          style={{ background: sp.previewCard, borderColor: sp.previewBorder }}
                        >
                          <span
                            className="h-1 w-2/3 rounded-full opacity-55"
                            style={{ background: sp.previewAccent }}
                          />
                          <span
                            className="h-1 w-1/2 rounded-full opacity-20"
                            style={{ background: sp.id === "light" ? "#2A2338" : "#E8E4F4" }}
                          />
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex w-full items-center justify-between gap-1">
                    <span className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                      {sp.label}
                    </span>
                    {selected ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                    ) : null}
                  </div>
                  <span className="truncate text-[10px] text-[var(--hibi-text-muted)]">{sp.hint}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Bottom Wide Precision Grid */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Accent Swatches + OKLCH Controls */}
          <section className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5 xl:col-span-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[var(--hibi-text)]">
                {t("theme.accent_title")}
              </span>
              <span className="font-mono text-[10px] text-[var(--hibi-text-muted)]">
                H {Math.round(hibiTheme.accentHue)}° · C {hibiTheme.accentChroma.toFixed(2)} · {palette.accentHex}
              </span>
            </div>

            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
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
                    className={`flex cursor-pointer items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-[11px] font-medium transition-colors ${
                      active
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex justify-between text-[11px] text-[var(--hibi-text-muted)]">
                  <span>{t("ui_themes.matiz_hue")}</span>
                  <span className="font-mono">{Math.round(hibiTheme.accentHue)}°</span>
                </div>
                <Slider
                  aria-label={t("ui_themes.matiz")}
                  min={0}
                  max={360}
                  step={1}
                  value={hibiTheme.accentHue}
                  onValueChange={(v) => updateHibiTheme({ accentHue: v })}
                  trackBackground={HUE_GRADIENT}
                  hideRange
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-[11px] text-[var(--hibi-text-muted)]">
                  <span>{t("ui_themes.chroma_vibracao")}</span>
                  <span className="font-mono">{hibiTheme.accentChroma.toFixed(2)}</span>
                </div>
                <Slider
                  aria-label={t("ui_themes.chroma")}
                  min={0}
                  max={0.28}
                  step={0.01}
                  value={hibiTheme.accentChroma}
                  onValueChange={(v) => updateHibiTheme({ accentChroma: v })}
                />
              </div>
            </div>

            <div className="mt-4 flex items-center justify-end gap-2 border-t border-[var(--hibi-border)] pt-3 text-[11px] text-[var(--hibi-text-muted)]">
              <span>{t("ui_themes.hex_livre")}</span>
              <input
                type="color"
                aria-label={t("ui_themes.seletor_de_cor_de_acento")}
                value={palette.accentHex}
                onChange={(e) => applyCustomHexToAccent(e.target.value)}
                className="h-6 w-7 cursor-pointer rounded border border-[var(--hibi-border)] bg-transparent p-0"
              />
              {hexDraft ? <span className="font-mono text-[10px]">{hexDraft}</span> : null}
            </div>
          </section>

          {/* Typography, Density, Radius & Solid Custom Colors */}
          <section className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5 xl:col-span-6">
            <div className="mb-3 text-[13px] font-semibold text-[var(--hibi-text)]">
              {t("theme.typography_title")}
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--hibi-text-muted)]">{t("ui_onboarding.densidade")}</span>
                <SegmentedControl<DensityMode>
                  aria-label={t("ui_onboarding.densidade")}
                  value={hibiTheme.density}
                  onValueChange={(v) => updateHibiTheme({ density: v })}
                  options={densityPresets.map((d) => ({ value: d.id, label: d.label }))}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--hibi-text-muted)]">{t("ui_themes.cantos_radius")}</span>
                <SegmentedControl<RadiusScale>
                  aria-label={t("ui_themes.raio_das_bordas")}
                  value={hibiTheme.radiusScale}
                  onValueChange={(v) => updateHibiTheme({ radiusScale: v })}
                  options={radiusPresets.map((r) => ({ value: r.id, label: r.label }))}
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-[11px] text-[var(--hibi-text-muted)]">
                  <span>{t("ui_themes.escala_da_fonte")}</span>
                  <span className="font-mono">{Math.round(hibiTheme.fontScale * 100)}%</span>
                </div>
                <Slider
                  aria-label={t("ui_themes.escala_da_fonte")}
                  min={0.85}
                  max={1.3}
                  step={0.02}
                  value={hibiTheme.fontScale}
                  onValueChange={(v) => updateHibiTheme({ fontScale: Number(v.toFixed(2)) })}
                />
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {fontPresets.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    data-font-card={f.id}
                    onClick={() => updateHibiTheme({ fontFamily: f.id as FontPreset })}
                    style={{ fontFamily: f.stack }}
                    className={`min-h-[54px] cursor-pointer rounded-xl border px-3 py-2 text-left text-[11px] transition-colors ${
                      hibiTheme.fontFamily === f.id
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    <div className="font-semibold text-[var(--hibi-text)]">{f.label}</div>
                    <div className="mt-0.5 truncate text-[10px] text-[var(--hibi-text-muted)]">{f.sample}</div>
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-2 border-t border-[var(--hibi-border)] pt-3">
                {(
                  [
                    [t("ui_themes.cor_fundo"), "customBgHex", palette.bgHex],
                    [t("ui_themes.cor_cartao"), "customSurfaceHex", palette.surfaceHex],
                    [t("ui_themes.cor_texto"), "customTextHex", palette.textHex],
                  ] as const
                ).map(([label, prop, currentHex]) => (
                  <div
                    key={prop}
                    className="flex flex-col gap-1.5 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2"
                  >
                    <div className="flex items-center justify-between text-[10px] text-[var(--hibi-text-muted)]">
                      <span>{label}</span>
                      {hibiTheme[prop] ? (
                        <button
                          type="button"
                          onClick={() => updateHibiTheme({ [prop]: "" })}
                          className="cursor-pointer text-[var(--hibi-accent-text)] hover:underline"
                        >
                          {t("ui_themes.reset")} </button>
                      ) : null}
                    </div>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="color"
                        aria-label={t("ui_themes.cor_personalizada_de", { label: label })}
                        value={currentHex}
                        onChange={(e) => updateHibiTheme({ [prop]: e.target.value.toUpperCase() })}
                        className="h-5 w-6 shrink-0 cursor-pointer rounded border border-[var(--hibi-border)] bg-transparent p-0"
                      />
                      <span className="truncate font-mono text-[10px]">{currentHex}</span>
                    </label>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
          </>
        )}
      </div>
    </div>
  );
}
