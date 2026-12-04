import { translateNow } from "@/lib/i18n/i18nEngine";
import type {
  LayoutExportBundle,
  LayoutProfile,
  PaneOrientation,
  ServiceSelectorPosition,
  ServiceSelectorStyle,
  ServiceSelectorStyleMeta,
  SidebarMode,
  SplitRatio,
  WorkspaceLayoutConfig,
} from "./layoutTypes";

export const DEFAULT_LAYOUT_CONFIG: WorkspaceLayoutConfig = {
  orientation: "side-by-side",
  splitRatio: "50-50",
  toolbarVisible: true,
  statusBarVisible: true,
  serviceSelectorVisible: true,
  serviceSelectorStyle: "dock",
  serviceSelectorPosition: "bottom",
  sidebarMode: "rail",
  compactPaneHeaders: false,
  showKeyboardHints: true,
};

export const SERVICE_SELECTOR_STYLE_META: ReadonlyArray<ServiceSelectorStyleMeta> = [
  {
    id: "dock",
    label: "Dock Flutuante",
    shortLabel: "Dock",
    description: "Barra moderna com ícone, nome e menu de overflow +N Mais.",
  },
  {
    id: "swing-tabs",
    label: "Abas Swing Clássicas",
    shortLabel: "Abas Swing",
    description: "Estilo desktop clássico (JTabbedPane) acoplado ao painel com abas contíguas.",
  },
  {
    id: "segmented",
    label: "Barra Segmentada",
    shortLabel: "Segmentado",
    description: "Faixa única de alta densidade com divisores finos entre provedores.",
  },
  {
    id: "icons-only",
    label: "Somente Ícones",
    shortLabel: "Ícones",
    description: "Faixa ultracompacta exibindo apenas ícones e tooltips dos motores.",
  },
  {
    id: "dropdown",
    label: "Seletor Dropdown",
    shortLabel: "Dropdown",
    description: "Combo compacto de uma linha que maximiza a área útil de leitura.",
  },
];

export const BUILT_IN_LAYOUT_PROFILES: ReadonlyArray<LayoutProfile> = [
  {
    id: "studio-split",
    name: "Studio Split",
    description: "Padrão equilibrado: 2 colunas lado a lado, toolbar completa, dock inferior e barra de status.",
    isBuiltIn: true,
    config: { ...DEFAULT_LAYOUT_CONFIG },
  },
  {
    id: "swing-classic",
    name: "Swing Clássico",
    description: "Layout desktop clássico empilhado (Origem em cima, Tradução embaixo) com abas Swing e status bar.",
    isBuiltIn: true,
    config: {
      orientation: "stacked",
      splitRatio: "50-50",
      toolbarVisible: true,
      statusBarVisible: true,
      serviceSelectorVisible: true,
      serviceSelectorStyle: "swing-tabs",
      serviceSelectorPosition: "top",
      sidebarMode: "rail",
      compactPaneHeaders: false,
      showKeyboardHints: true,
    },
  },
  {
    id: "zen-focus",
    name: "Foco Zen",
    description: "Sem distrações: oculta toolbar, barra de status e barra de motores deixando o texto em primeiro plano.",
    isBuiltIn: true,
    config: {
      orientation: "side-by-side",
      splitRatio: "50-50",
      toolbarVisible: false,
      statusBarVisible: false,
      serviceSelectorVisible: false,
      serviceSelectorStyle: "dropdown",
      serviceSelectorPosition: "bottom",
      sidebarMode: "rail",
      compactPaneHeaders: true,
      showKeyboardHints: false,
    },
  },
  {
    id: "compact-sidekick",
    name: "Compacto Lateral",
    description: "Ideal para janelas estreitas: painéis empilhados 40/60 com seletor somente ícones no topo.",
    isBuiltIn: true,
    config: {
      orientation: "stacked",
      splitRatio: "40-60",
      toolbarVisible: true,
      statusBarVisible: false,
      serviceSelectorVisible: true,
      serviceSelectorStyle: "icons-only",
      serviceSelectorPosition: "top",
      sidebarMode: "rail",
      compactPaneHeaders: true,
      showKeyboardHints: false,
    },
  },
  {
    id: "pro-workbench",
    name: "Workbench Pro",
    description: "Produtividade máxima: split 60/40, seletor segmentado no topo, toolbar completa e barra de status.",
    isBuiltIn: true,
    config: {
      orientation: "side-by-side",
      splitRatio: "60-40",
      toolbarVisible: true,
      statusBarVisible: true,
      serviceSelectorVisible: true,
      serviceSelectorStyle: "segmented",
      serviceSelectorPosition: "top",
      sidebarMode: "rail",
      compactPaneHeaders: false,
      showKeyboardHints: true,
    },
  },
  {
    id: "clean-topbar",
    name: "Barra Superior Limpa",
    description: "Navegação horizontal no topo, seletor dropdown compacto e tela ampla de ponta a ponta.",
    isBuiltIn: true,
    config: {
      orientation: "side-by-side",
      splitRatio: "50-50",
      toolbarVisible: true,
      statusBarVisible: true,
      serviceSelectorVisible: true,
      serviceSelectorStyle: "dropdown",
      serviceSelectorPosition: "top",
      sidebarMode: "top-bar",
      compactPaneHeaders: false,
      showKeyboardHints: true,
    },
  },
];

const BUILT_IN_PROFILE_NAME_KEYS: Record<string, string> = {
  "studio-split": "ui_layout.preset_studio_split_name",
  "swing-classic": "ui_layout.preset_swing_classic_name",
  "zen-focus": "ui_layout.preset_zen_focus_name",
  "compact-sidekick": "ui_layout.preset_compact_sidekick_name",
  "pro-workbench": "ui_layout.preset_pro_workbench_name",
  "clean-topbar": "ui_layout.preset_clean_topbar_name",
};

const BUILT_IN_PROFILE_DESC_KEYS: Record<string, string> = {
  "studio-split": "ui_layout.preset_studio_split_desc",
  "swing-classic": "ui_layout.preset_swing_classic_desc",
  "zen-focus": "ui_layout.preset_zen_focus_desc",
  "compact-sidekick": "ui_layout.preset_compact_sidekick_desc",
  "pro-workbench": "ui_layout.preset_pro_workbench_desc",
  "clean-topbar": "ui_layout.preset_clean_topbar_desc",
};

const STYLE_META_KEYS: Record<
  ServiceSelectorStyle,
  { label: string; shortLabel: string; description: string }
> = {
  dock: {
    label: "ui_layout.style_dock_label",
    shortLabel: "ui_layout.style_dock_short",
    description: "ui_layout.style_dock_desc",
  },
  "swing-tabs": {
    label: "ui_layout.style_swing_tabs_label",
    shortLabel: "ui_layout.style_swing_tabs_short",
    description: "ui_layout.style_swing_tabs_desc",
  },
  segmented: {
    label: "ui_layout.style_segmented_label",
    shortLabel: "ui_layout.style_segmented_short",
    description: "ui_layout.style_segmented_desc",
  },
  "icons-only": {
    label: "ui_layout.style_icons_only_label",
    shortLabel: "ui_layout.style_icons_only_short",
    description: "ui_layout.style_icons_only_desc",
  },
  dropdown: {
    label: "ui_layout.style_dropdown_label",
    shortLabel: "ui_layout.style_dropdown_short",
    description: "ui_layout.style_dropdown_desc",
  },
};

export function getLocalizedLayoutProfileName(profile: LayoutProfile): string {
  if (!profile.isBuiltIn) return profile.name;
  const key = BUILT_IN_PROFILE_NAME_KEYS[profile.id];
  return key ? translateNow(key, undefined, profile.name) : profile.name;
}

export function getLocalizedLayoutProfileDesc(profile: LayoutProfile): string {
  if (!profile.isBuiltIn) return profile.description;
  const key = BUILT_IN_PROFILE_DESC_KEYS[profile.id];
  return key ? translateNow(key, undefined, profile.description) : profile.description;
}

export function getLocalizedSelectorStyleMeta(
  style: ServiceSelectorStyleMeta
): ServiceSelectorStyleMeta {
  const keys = STYLE_META_KEYS[style.id];
  if (!keys) return style;
  return {
    ...style,
    label: translateNow(keys.label, undefined, style.label),
    shortLabel: translateNow(keys.shortLabel, undefined, style.shortLabel),
    description: translateNow(keys.description, undefined, style.description),
  };
}

const VALID_ORIENTATIONS: ReadonlySet<PaneOrientation> = new Set([
  "side-by-side",
  "stacked",
]);
const VALID_RATIOS: ReadonlySet<SplitRatio> = new Set([
  "50-50",
  "40-60",
  "60-40",
]);
const VALID_STYLES: ReadonlySet<ServiceSelectorStyle> = new Set([
  "dock",
  "swing-tabs",
  "segmented",
  "icons-only",
  "dropdown",
]);
const VALID_POSITIONS: ReadonlySet<ServiceSelectorPosition> = new Set([
  "bottom",
  "top",
]);
const VALID_SIDEBAR_MODES: ReadonlySet<SidebarMode> = new Set([
  "rail",
  "top-bar",
  "hidden",
]);

const MAX_CUSTOM_PROFILES = 24;

export function sanitizeLayoutConfig(raw: unknown): WorkspaceLayoutConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_LAYOUT_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const orientation = VALID_ORIENTATIONS.has(obj.orientation as PaneOrientation)
    ? (obj.orientation as PaneOrientation)
    : DEFAULT_LAYOUT_CONFIG.orientation;
  const splitRatio = VALID_RATIOS.has(obj.splitRatio as SplitRatio)
    ? (obj.splitRatio as SplitRatio)
    : DEFAULT_LAYOUT_CONFIG.splitRatio;
  const serviceSelectorStyle = VALID_STYLES.has(
    obj.serviceSelectorStyle as ServiceSelectorStyle
  )
    ? (obj.serviceSelectorStyle as ServiceSelectorStyle)
    : DEFAULT_LAYOUT_CONFIG.serviceSelectorStyle;
  const serviceSelectorPosition = VALID_POSITIONS.has(
    obj.serviceSelectorPosition as ServiceSelectorPosition
  )
    ? (obj.serviceSelectorPosition as ServiceSelectorPosition)
    : DEFAULT_LAYOUT_CONFIG.serviceSelectorPosition;
  const sidebarMode = VALID_SIDEBAR_MODES.has(obj.sidebarMode as SidebarMode)
    ? (obj.sidebarMode as SidebarMode)
    : DEFAULT_LAYOUT_CONFIG.sidebarMode;

  return {
    orientation,
    splitRatio,
    toolbarVisible:
      typeof obj.toolbarVisible === "boolean"
        ? obj.toolbarVisible
        : DEFAULT_LAYOUT_CONFIG.toolbarVisible,
    statusBarVisible:
      typeof obj.statusBarVisible === "boolean"
        ? obj.statusBarVisible
        : DEFAULT_LAYOUT_CONFIG.statusBarVisible,
    serviceSelectorVisible:
      typeof obj.serviceSelectorVisible === "boolean"
        ? obj.serviceSelectorVisible
        : DEFAULT_LAYOUT_CONFIG.serviceSelectorVisible,
    serviceSelectorStyle,
    serviceSelectorPosition,
    sidebarMode,
    compactPaneHeaders:
      typeof obj.compactPaneHeaders === "boolean"
        ? obj.compactPaneHeaders
        : DEFAULT_LAYOUT_CONFIG.compactPaneHeaders,
    showKeyboardHints:
      typeof obj.showKeyboardHints === "boolean"
        ? obj.showKeyboardHints
        : DEFAULT_LAYOUT_CONFIG.showKeyboardHints,
  };
}

export function sanitizeLayoutProfile(raw: unknown): LayoutProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim().slice(0, 64) : "";
  const name = typeof obj.name === "string" ? obj.name.trim().slice(0, 60) : "";
  if (!id || !name) return null;
  const description =
    typeof obj.description === "string"
      ? obj.description.trim().slice(0, 180)
      : "Perfil de layout personalizado";
  return {
    id,
    name,
    description,
    isBuiltIn: false,
    config: sanitizeLayoutConfig(obj.config),
    updatedAt: typeof obj.updatedAt === "number" ? obj.updatedAt : Date.now(),
  };
}

export function configsEqual(
  a: WorkspaceLayoutConfig,
  b: WorkspaceLayoutConfig
): boolean {
  return (
    a.orientation === b.orientation &&
    a.splitRatio === b.splitRatio &&
    a.toolbarVisible === b.toolbarVisible &&
    a.statusBarVisible === b.statusBarVisible &&
    a.serviceSelectorVisible === b.serviceSelectorVisible &&
    a.serviceSelectorStyle === b.serviceSelectorStyle &&
    a.serviceSelectorPosition === b.serviceSelectorPosition &&
    a.sidebarMode === b.sidebarMode &&
    a.compactPaneHeaders === b.compactPaneHeaders &&
    a.showKeyboardHints === b.showKeyboardHints
  );
}

export function findMatchingProfileId(
  config: WorkspaceLayoutConfig,
  profiles: ReadonlyArray<LayoutProfile>
): string | null {
  for (const profile of profiles) {
    if (configsEqual(config, profile.config)) {
      return profile.id;
    }
  }
  return null;
}

export function getSplitTrackTemplate(ratio: SplitRatio): string {
  switch (ratio) {
    case "40-60":
      return "minmax(0, 2fr) minmax(0, 3fr)";
    case "60-40":
      return "minmax(0, 3fr) minmax(0, 2fr)";
    case "50-50":
    default:
      return "minmax(0, 1fr) minmax(0, 1fr)";
  }
}

export function getSplitGridStyle(
  orientation: PaneOrientation,
  ratio: SplitRatio
): { gridTemplateColumns?: string; gridTemplateRows?: string } {
  const track = getSplitTrackTemplate(ratio);
  if (orientation === "stacked") {
    return {
      gridTemplateColumns: "minmax(0, 1fr)",
      gridTemplateRows: track,
    };
  }
  return {
    gridTemplateColumns: track,
    gridTemplateRows: "minmax(0, 1fr)",
  };
}

export function serializeProfilesExport(
  customProfiles: ReadonlyArray<LayoutProfile>,
  activeProfileId: string | null,
  activeConfig: WorkspaceLayoutConfig
): string {
  const bundle: LayoutExportBundle = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    activeProfileId,
    activeConfig,
    customProfiles: customProfiles.slice(0, MAX_CUSTOM_PROFILES),
  };
  return JSON.stringify(bundle, null, 2);
}

export function parseProfilesImport(jsonText: string): {
  customProfiles: LayoutProfile[];
  activeConfig?: WorkspaceLayoutConfig;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error(
      translateNow("ui_layout.invalid_profiles_json", undefined, "JSON de perfis inválido.")
    );
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error(
      translateNow(
        "ui_layout.unrecognized_profiles_format",
        undefined,
        "Unrecognized profiles file format."
      )
    );
  }
  const obj = parsed as Record<string, unknown>;
  const rawList = Array.isArray(obj.customProfiles) ? obj.customProfiles : [];
  const customProfiles: LayoutProfile[] = [];
  const seen = new Set<string>(BUILT_IN_LAYOUT_PROFILES.map((p) => p.id));

  for (const item of rawList) {
    if (customProfiles.length >= MAX_CUSTOM_PROFILES) break;
    const clean = sanitizeLayoutProfile(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    customProfiles.push(clean);
  }

  const activeConfig =
    obj.activeConfig && typeof obj.activeConfig === "object"
      ? sanitizeLayoutConfig(obj.activeConfig)
      : undefined;

  return { customProfiles, activeConfig };
}

export function createCustomProfileId(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = Math.random().toString(36).slice(2, 6);
  return `custom-${slug || "profile"}-${suffix}`;
}
