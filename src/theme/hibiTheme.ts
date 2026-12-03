import {
  DEFAULT_HIBI_THEME,
  type DensityMode,
  type FontPreset,
  type HibiThemeConfig,
  type RadiusScale,
  type SurfaceMode,
} from "@/types/hibi";
import { contrastRatio, isValidHexColor, oklchToHex } from "@/lib/utils";
import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";

export interface SurfacePresetInfo {
  id: SurfaceMode;
  label: string;
  hint: string;
  previewBg: string;
  previewSidebar: string;
  previewCard: string;
  previewBorder: string;
  previewAccent: string;
}

export const SURFACE_PRESETS: SurfacePresetInfo[] = [
  {
    id: "cozy-dark",
    label: "Cozy Dark",
    hint: "Ameixa acolhedora",
    previewBg: "#13111B",
    previewSidebar: "#181523",
    previewCard: "#1D1A2A",
    previewBorder: "rgba(232,222,255,0.12)",
    previewAccent: "#8B7CFF",
  },
  {
    id: "oled",
    label: "OLED",
    hint: "Preto puro",
    previewBg: "#000000",
    previewSidebar: "#050507",
    previewCard: "#0B0B10",
    previewBorder: "rgba(255,255,255,0.14)",
    previewAccent: "#8B7CFF",
  },
  {
    id: "graphite",
    label: "Grafite",
    hint: "Ardósia neutra",
    previewBg: "#181A20",
    previewSidebar: "#14161B",
    previewCard: "#21242C",
    previewBorder: "rgba(226,232,246,0.14)",
    previewAccent: "#8B93FF",
  },
  {
    id: "light",
    label: "Claro",
    hint: "Papel diurno",
    previewBg: "#FAF8FC",
    previewSidebar: "#F3F0F8",
    previewCard: "#FFFFFF",
    previewBorder: "rgba(42,35,56,0.11)",
    previewAccent: "#6E5EF6",
  },
];

export interface AccentPreset {
  id: string;
  name: string;
  hue: number;
  chroma: number;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: "translate", name: "Lavanda Pop", hue: 268, chroma: 0.175 },
  { id: "pink-pop", name: "Rosa Pop", hue: 346, chroma: 0.175 },
  { id: "water", name: "Soda Water", hue: 222, chroma: 0.155 },
  { id: "media", name: "Yuzu Media", hue: 52, chroma: 0.165 },
  { id: "matcha", name: "Matcha", hue: 162, chroma: 0.155 },
  { id: "amora", name: "Amora", hue: 292, chroma: 0.165 },
];

export const FONT_PRESETS: { id: FontPreset; label: string; stack: string; sample: string }[] = [
  {
    id: "jakarta",
    label: "Plus Jakarta",
    stack: '"Plus Jakarta Sans Variable", "Plus Jakarta Sans", "Segoe UI Variable Display", sans-serif',
    sample: "Humanista acolhedora",
  },
  {
    id: "inter",
    label: "Inter",
    stack: '"Inter Variable", "Inter", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
    sample: "Clareza geométrica",
  },
  {
    id: "ibm",
    label: "IBM Plex",
    stack: '"IBM Plex Sans", "Segoe UI", system-ui, sans-serif',
    sample: "Editorial precisa",
  },
  {
    id: "mono",
    label: "JetBrains Mono",
    stack: '"JetBrains Mono Variable", "JetBrains Mono", "Cascadia Code", monospace',
    sample: "Técnica tabular",
  },
  {
    id: "system",
    label: "Sistema",
    stack: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
    sample: "Nativa Windows 11",
  },
];

export const DENSITY_PRESETS: { id: DensityMode; label: string; gapPx: number; padY: number; padX: number }[] = [
  { id: "compact", label: "Compacto", gapPx: 6, padY: 6, padX: 10 },
  { id: "comfortable", label: "Confortável", gapPx: 10, padY: 9, padX: 14 },
  { id: "spacious", label: "Espaçoso", gapPx: 14, padY: 12, padX: 18 },
];

export const RADIUS_PRESETS: { id: RadiusScale; label: string; cardPx: number; ctrlPx: number }[] = [
  { id: "sharp", label: "Preciso", cardPx: 10, ctrlPx: 6 },
  { id: "balanced", label: "Equilibrado", cardPx: 16, ctrlPx: 10 },
  { id: "pill", label: "Orgânico", cardPx: 22, ctrlPx: 14 },
];

const SURFACE_PRESET_I18N: Readonly<
  Record<SurfaceMode, { labelKey?: string; hintKey: string }>
> = {
  "cozy-dark": { hintKey: "ui_themes.surface_cozy_dark_hint" },
  oled: { hintKey: "ui_themes.surface_oled_hint" },
  graphite: {
    labelKey: "ui_themes.surface_graphite_label",
    hintKey: "ui_themes.surface_graphite_hint",
  },
  light: {
    labelKey: "ui_themes.surface_light_label",
    hintKey: "ui_themes.surface_light_hint",
  },
};

const FONT_PRESET_I18N: Readonly<
  Record<FontPreset, { labelKey?: string; sampleKey: string }>
> = {
  jakarta: { sampleKey: "ui_themes.font_jakarta_sample" },
  inter: { sampleKey: "ui_themes.font_inter_sample" },
  ibm: { sampleKey: "ui_themes.font_ibm_sample" },
  mono: { sampleKey: "ui_themes.font_mono_sample" },
  system: {
    labelKey: "ui_themes.font_system_label",
    sampleKey: "ui_themes.font_system_sample",
  },
};

const DENSITY_PRESET_I18N: Readonly<Record<DensityMode, string>> = {
  compact: "ui_themes.density_compact",
  comfortable: "ui_themes.density_comfortable",
  spacious: "ui_themes.density_spacious",
};

const RADIUS_PRESET_I18N: Readonly<Record<RadiusScale, string>> = {
  sharp: "ui_themes.radius_sharp",
  balanced: "ui_themes.radius_balanced",
  pill: "ui_themes.radius_pill",
};

export function getLocalizedSurfacePresets(
  t: ActiveTranslatorFn = translateNow
): SurfacePresetInfo[] {
  return SURFACE_PRESETS.map((preset) => {
    const keys = SURFACE_PRESET_I18N[preset.id];
    return {
      ...preset,
      label: keys.labelKey ? t(keys.labelKey, undefined, preset.label) : preset.label,
      hint: t(keys.hintKey, undefined, preset.hint),
    };
  });
}

export function getLocalizedFontPresets(
  t: ActiveTranslatorFn = translateNow
): { id: FontPreset; label: string; stack: string; sample: string }[] {
  return FONT_PRESETS.map((preset) => {
    const keys = FONT_PRESET_I18N[preset.id];
    return {
      ...preset,
      label: keys.labelKey ? t(keys.labelKey, undefined, preset.label) : preset.label,
      sample: t(keys.sampleKey, undefined, preset.sample),
    };
  });
}

export function getLocalizedDensityPresets(
  t: ActiveTranslatorFn = translateNow
): { id: DensityMode; label: string; gapPx: number; padY: number; padX: number }[] {
  return DENSITY_PRESETS.map((preset) => ({
    ...preset,
    label: t(DENSITY_PRESET_I18N[preset.id], undefined, preset.label),
  }));
}

export function getLocalizedRadiusPresets(
  t: ActiveTranslatorFn = translateNow
): { id: RadiusScale; label: string; cardPx: number; ctrlPx: number }[] {
  return RADIUS_PRESETS.map((preset) => ({
    ...preset,
    label: t(RADIUS_PRESET_I18N[preset.id], undefined, preset.label),
  }));
}

export interface ComputedHibiPalette {
  isDark: boolean;
  bgHex: string;
  bgCanvas: string;
  sidebarCss: string;
  surfaceHex: string;
  surfaceCss: string;
  elevatedHex: string;
  elevatedCss: string;
  inputCss: string;
  textHex: string;
  textMuted: string;
  border: string;
  borderStrong: string;
  accentHex: string;
  accentTextHex: string;
  accentBtnTop: string;
  accentBtnBottom: string;
  accentGlow: string;
  accentPillBg: string;
  accentPillBorder: string;
  accentSoft: string;
  accentBorder: string;
  accentFgHex: string;
  keycapBg: string;
  keycapBorder: string;
  successHex: string;
  warningHex: string;
  dangerHex: string;
  primaryContrast: number;
  accentContrast: number;
}

export function normalizeSurface(raw: string | undefined): SurfaceMode {
  if (raw === "sakura-day" || raw === "light") return "light";
  if (raw === "oled" || raw === "graphite" || raw === "cozy-dark") return raw;
  return "cozy-dark";
}

export function normalizeHibiTheme(theme: Partial<HibiThemeConfig> | undefined): HibiThemeConfig {
  const merged = { ...DEFAULT_HIBI_THEME, ...(theme ?? {}) };
  return {
    ...merged,
    surface: normalizeSurface(merged.surface),
    glassBlur: 0,
    surfaceOpacity: 1,
    shaderEnabled: false,
    noiseEnabled: false,
  };
}

function circularHueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function pickAwayHue(target: number, avoid: number, shift = 28): number {
  if (circularHueDistance(target, avoid) >= 16) return target;
  return (target + shift) % 360;
}

function calibrateHexContrast(
  hue: number,
  chroma: number,
  startL: number,
  fgHex: string,
  preferDark: boolean
): { hex: string; l: number } {
  let l = startL;
  let hex = oklchToHex(l, chroma, hue);
  for (let i = 0; i < 10; i++) {
    if (contrastRatio(hex, fgHex) >= 4.5) break;
    l = preferDark ? Math.min(0.88, l + 0.03) : Math.max(0.36, l - 0.03);
    hex = oklchToHex(l, chroma, hue);
  }
  return { hex, l };
}

export function computeHibiPalette(rawTheme: HibiThemeConfig): ComputedHibiPalette {
  const surface = normalizeSurface(rawTheme.surface);
  const isDark = surface !== "light";
  const hue = rawTheme.accentHue;
  const chroma = Math.min(0.26, Math.max(0, rawTheme.accentChroma));

  let defaultBgHex: string;
  let defaultSidebarHex: string;
  let defaultSurfaceHex: string;
  let defaultElevatedHex: string;
  let defaultTextHex: string;
  let textMuted: string;
  let border: string;
  let borderStrong: string;
  let inputCss: string;
  let keycapBg: string;
  let keycapBorder: string;

  if (surface === "light") {
    defaultBgHex = "#FAF8FC";
    defaultSidebarHex = "#F3F0F8";
    defaultSurfaceHex = "#FFFFFF";
    defaultElevatedHex = "#EFEAF6";
    defaultTextHex = "#1E192B";
    textMuted = "#655E7A";
    border = "rgba(42, 35, 56, 0.10)";
    borderStrong = "rgba(42, 35, 56, 0.18)";
    inputCss = "#FFFFFF";
    keycapBg = "#F3F0F8";
    keycapBorder = "rgba(42, 35, 56, 0.16)";
  } else if (surface === "oled") {
    // oled: true pixel-off black canvas with precision obsidian elevation
    defaultBgHex = "#000000";
    defaultSidebarHex = "#050507";
    defaultSurfaceHex = "#0B0B10";
    defaultElevatedHex = "#16161E";
    defaultTextHex = "#EDEDF2";
    textMuted = "#9193A4";
    border = "rgba(255, 255, 255, 0.09)";
    borderStrong = "rgba(255, 255, 255, 0.18)";
    inputCss = "#060609";
    keycapBg = "#14141C";
    keycapBorder = "rgba(255, 255, 255, 0.16)";
  } else if (surface === "graphite") {
    // graphite: architectural neutral carbon-slate with recessed rail
    defaultBgHex = "#181A20";
    defaultSidebarHex = "#14161B";
    defaultSurfaceHex = "#21242C";
    defaultElevatedHex = "#2B2F3A";
    defaultTextHex = "#F1F3F7";
    textMuted = "#98A0B0";
    border = "rgba(226, 232, 246, 0.095)";
    borderStrong = "rgba(226, 232, 246, 0.185)";
    inputCss = "#16181E";
    keycapBg = "#282C36";
    keycapBorder = "rgba(226, 232, 246, 0.17)";
  } else {
    // cozy-dark: warm dusk-velvet plum with gentle twilight depth
    defaultBgHex = "#13111B";
    defaultSidebarHex = "#181523";
    defaultSurfaceHex = "#1D1A2A";
    defaultElevatedHex = "#272338";
    defaultTextHex = "#F3EFFA";
    textMuted = "#A9A0BC";
    border = "rgba(232, 222, 255, 0.085)";
    borderStrong = "rgba(232, 222, 255, 0.17)";
    inputCss = "#151220";
    keycapBg = "#262136";
    keycapBorder = "rgba(232, 222, 255, 0.16)";
  }

  const bgHex = isValidHexColor(rawTheme.customBgHex) ? rawTheme.customBgHex.trim() : defaultBgHex;
  const surfaceHex = isValidHexColor(rawTheme.customSurfaceHex)
    ? rawTheme.customSurfaceHex.trim()
    : defaultSurfaceHex;
  const textHex = isValidHexColor(rawTheme.customTextHex)
    ? rawTheme.customTextHex.trim()
    : defaultTextHex;

  const whiteHex = "#FFFFFF";
  const darkFgHex = "#181426";
  const preferDarkOnBrightYellow = hue >= 74 && hue <= 122 && chroma >= 0.12;
  const accentFgHex = preferDarkOnBrightYellow ? darkFgHex : whiteHex;

  const baseCal = calibrateHexContrast(
    hue,
    chroma,
    preferDarkOnBrightYellow ? 0.78 : isDark ? 0.55 : 0.49,
    accentFgHex,
    preferDarkOnBrightYellow
  );
  const accentHex = baseCal.hex;
  const accentBtnTop = oklchToHex(
    Math.min(0.92, baseCal.l + (isDark ? 0.038 : 0.03)),
    chroma,
    hue
  );
  const accentBtnBottom = oklchToHex(
    Math.max(0.28, baseCal.l - 0.025),
    Math.min(0.26, chroma * 1.04),
    hue
  );

  // Surface-calibrated selection tint: deep, restrained dark fills that keep muted text and icons legible
  let pillTintHex: string;
  let pillBorderHex: string;
  if (!isDark) {
    pillTintHex = oklchToHex(0.92, Math.min(chroma, 0.09), hue);
    pillBorderHex = oklchToHex(0.76, Math.min(chroma, 0.13), hue);
  } else if (surface === "oled") {
    pillTintHex = oklchToHex(0.175, Math.min(chroma * 0.32, 0.048), hue);
    pillBorderHex = oklchToHex(0.42, Math.min(chroma * 0.56, 0.095), hue);
  } else if (surface === "graphite") {
    pillTintHex = oklchToHex(0.268, Math.min(chroma * 0.32, 0.05), hue);
    pillBorderHex = oklchToHex(0.48, Math.min(chroma * 0.56, 0.095), hue);
  } else {
    pillTintHex = oklchToHex(0.238, Math.min(chroma * 0.34, 0.052), hue);
    pillBorderHex = oklchToHex(0.45, Math.min(chroma * 0.56, 0.095), hue);
  }

  // Guarantee AA contrast (>= 4.5:1) for accent text on both the card surface and active pill tint
  const accentTextChroma = Math.min(chroma * 0.92, isDark ? 0.175 : 0.2);
  let accentTextL = isDark ? 0.8 : 0.46;
  let accentTextHex = oklchToHex(accentTextL, accentTextChroma, hue);
  for (let i = 0; i < 8; i++) {
    const onSurface = contrastRatio(accentTextHex, surfaceHex);
    const onPill = contrastRatio(accentTextHex, pillTintHex);
    if (onSurface >= 4.5 && onPill >= 4.5) break;
    accentTextL = isDark ? Math.min(0.93, accentTextL + 0.025) : Math.max(0.32, accentTextL - 0.025);
    accentTextHex = oklchToHex(accentTextL, accentTextChroma, hue);
  }

  const successHue = pickAwayHue(154, hue, 30);
  const warningHue = pickAwayHue(75, hue, 30);
  const dangerHue = pickAwayHue(24, hue, 28);

  const successHex = oklchToHex(isDark ? 0.74 : 0.52, 0.16, successHue);
  const warningHex = oklchToHex(isDark ? 0.78 : 0.6, 0.16, warningHue);
  const dangerHex = oklchToHex(isDark ? 0.68 : 0.54, 0.18, dangerHue);

  return {
    isDark,
    bgHex,
    bgCanvas: bgHex,
    sidebarCss: defaultSidebarHex,
    surfaceHex,
    surfaceCss: surfaceHex,
    elevatedHex: defaultElevatedHex,
    elevatedCss: defaultElevatedHex,
    inputCss,
    textHex,
    textMuted,
    border,
    borderStrong,
    accentHex,
    accentTextHex,
    accentBtnTop,
    accentBtnBottom,
    accentGlow: "transparent",
    accentPillBg: pillTintHex,
    accentPillBorder: pillBorderHex,
    accentSoft: pillTintHex,
    accentBorder: pillBorderHex,
    accentFgHex,
    keycapBg,
    keycapBorder,
    successHex,
    warningHex,
    dangerHex,
    primaryContrast: Number(contrastRatio(textHex, bgHex).toFixed(2)),
    accentContrast: Number(contrastRatio(accentFgHex, accentHex).toFixed(2)),
  };
}

export const HIBI_THEME_CACHE_KEY = "hibi:active-theme:v1";

interface HibiThemeBootstrapGlobal {
  __HIBI_INITIAL_THEME__?: Partial<HibiThemeConfig>;
}

export function resolveThemeCanvasHex(theme: HibiThemeConfig): string {
  const clean = normalizeHibiTheme(theme);
  if (clean.customBgHex && isValidHexColor(clean.customBgHex)) {
    return clean.customBgHex;
  }
  if (clean.surface === "oled") return "#000000";
  if (clean.surface === "graphite") return "#181A20";
  if (clean.surface === "light") return "#FAF8FC";
  return "#13111B";
}

export function readInitialHibiTheme(overrides?: {
  injectedTheme?: Partial<HibiThemeConfig>;
  cachedJson?: string | null;
}): HibiThemeConfig {
  const injected =
    overrides !== undefined
      ? overrides.injectedTheme
      : typeof window !== "undefined"
        ? (window as unknown as HibiThemeBootstrapGlobal).__HIBI_INITIAL_THEME__
        : undefined;

  if (injected && typeof injected === "object") {
    return normalizeHibiTheme(injected);
  }

  let rawCached: string | null | undefined = overrides?.cachedJson;
  if (overrides === undefined && typeof window !== "undefined") {
    try {
      rawCached = window.localStorage.getItem(HIBI_THEME_CACHE_KEY);
    } catch {
      rawCached = null;
    }
  }

  if (rawCached) {
    try {
      const parsed: unknown = JSON.parse(rawCached);
      if (parsed && typeof parsed === "object") {
        return normalizeHibiTheme(parsed as Partial<HibiThemeConfig>);
      }
    } catch {
      // Ignore corrupted localStorage cache and fall back to default theme
    }
  }

  return normalizeHibiTheme(DEFAULT_HIBI_THEME);
}

export function writeCachedHibiTheme(theme: HibiThemeConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HIBI_THEME_CACHE_KEY, JSON.stringify(normalizeHibiTheme(theme)));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export function applyHibiThemeToDocument(theme: HibiThemeConfig): ComputedHibiPalette {
  const root = document.documentElement;
  const clean = normalizeHibiTheme(theme);
  const pal = computeHibiPalette(clean);
  const density = DENSITY_PRESETS.find((d) => d.id === clean.density) ?? DENSITY_PRESETS[1];
  const font = FONT_PRESETS.find((f) => f.id === clean.fontFamily) ?? FONT_PRESETS[0];
  const radius = RADIUS_PRESETS.find((r) => r.id === clean.radiusScale) ?? RADIUS_PRESETS[1];

  root.dataset.surface = clean.surface;
  root.dataset.density = clean.density;
  root.dataset.radius = clean.radiusScale;
  root.dataset.lightMode = "true";
  root.classList.toggle("dark", pal.isDark);
  root.style.colorScheme = pal.isDark ? "dark" : "light";
  root.style.backgroundColor = pal.bgHex;

  root.style.setProperty("--hibi-bg", pal.bgHex);
  root.style.setProperty("--hibi-bg-canvas", pal.bgCanvas);
  root.style.setProperty("--hibi-sidebar", pal.sidebarCss);
  root.style.setProperty("--hibi-surface", pal.surfaceCss);
  root.style.setProperty("--hibi-surface-solid", pal.surfaceHex);
  root.style.setProperty("--hibi-elevated", pal.elevatedCss);
  root.style.setProperty("--hibi-input-bg", pal.inputCss);
  root.style.setProperty("--hibi-text", pal.textHex);
  root.style.setProperty("--hibi-text-muted", pal.textMuted);
  root.style.setProperty("--hibi-border", pal.border);
  root.style.setProperty("--hibi-border-strong", pal.borderStrong);
  root.style.setProperty("--hibi-accent", pal.accentHex);
  root.style.setProperty("--hibi-accent-text", pal.accentTextHex);
  root.style.setProperty("--hibi-accent-btn-top", pal.accentBtnTop);
  root.style.setProperty("--hibi-accent-btn-bottom", pal.accentBtnBottom);
  root.style.setProperty("--hibi-accent-glow", "transparent");
  root.style.setProperty("--hibi-accent-pill-bg", pal.accentPillBg);
  root.style.setProperty("--hibi-accent-pill-border", pal.accentPillBorder);
  root.style.setProperty("--hibi-accent-soft", pal.accentSoft);
  root.style.setProperty("--hibi-accent-border", pal.accentBorder);
  root.style.setProperty("--hibi-accent-fg", pal.accentFgHex);
  root.style.setProperty("--hibi-accent-hue", String(clean.accentHue));
  root.style.setProperty("--hibi-keycap-bg", pal.keycapBg);
  root.style.setProperty("--hibi-keycap-border", pal.keycapBorder);
  root.style.setProperty("--hibi-success", pal.successHex);
  root.style.setProperty("--hibi-warning", pal.warningHex);
  root.style.setProperty("--hibi-danger", pal.dangerHex);

  root.style.setProperty("--hibi-font-sans", font.stack);
  root.style.setProperty("--hibi-font-scale", String(clean.fontScale));
  root.style.fontSize = `${(14 * clean.fontScale).toFixed(2)}px`;

  root.style.setProperty("--hibi-radius-card", `${radius.cardPx}px`);
  root.style.setProperty("--hibi-radius-ctrl", `${radius.ctrlPx}px`);
  root.style.setProperty("--hibi-gap", `${density.gapPx}px`);
  root.style.setProperty("--hibi-pad-y", `${density.padY}px`);
  root.style.setProperty("--hibi-pad-x", `${density.padX}px`);

  root.style.setProperty("--hibi-blur", "0px");
  root.style.setProperty("--hibi-backdrop", "none");
  root.style.setProperty("--hibi-backdrop-elevated", "none");

  writeCachedHibiTheme(clean);

  return pal;
}
