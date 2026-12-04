export type PaneOrientation = "side-by-side" | "stacked";

export type SplitRatio = "50-50" | "40-60" | "60-40";

export type ServiceSelectorStyle =
  | "dock"
  | "swing-tabs"
  | "segmented"
  | "icons-only"
  | "dropdown";

export type ServiceSelectorPosition = "bottom" | "top";

export type SidebarMode = "rail" | "top-bar" | "hidden";

export interface WorkspaceLayoutConfig {
  orientation: PaneOrientation;
  splitRatio: SplitRatio;
  toolbarVisible: boolean;
  statusBarVisible: boolean;
  serviceSelectorVisible: boolean;
  serviceSelectorStyle: ServiceSelectorStyle;
  serviceSelectorPosition: ServiceSelectorPosition;
  sidebarMode: SidebarMode;
  compactPaneHeaders: boolean;
  showKeyboardHints: boolean;
}

export interface LayoutProfile {
  id: string;
  name: string;
  description: string;
  isBuiltIn: boolean;
  config: WorkspaceLayoutConfig;
  updatedAt?: number;
}

export interface ServiceSelectorStyleMeta {
  id: ServiceSelectorStyle;
  label: string;
  shortLabel: string;
  description: string;
}

export interface LayoutExportBundle {
  schemaVersion: 1;
  exportedAt: string;
  activeProfileId: string | null;
  activeConfig: WorkspaceLayoutConfig;
  customProfiles: LayoutProfile[];
}
