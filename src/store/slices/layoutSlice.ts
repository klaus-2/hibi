import type { StateCreator } from "zustand";
import type { HibiStoreState, LayoutSlice } from "@/store/types";
import type {
  LayoutProfile,
  ServiceSelectorStyle,
  WorkspaceLayoutConfig,
} from "@/lib/layout/layoutTypes";
import {
  BUILT_IN_LAYOUT_PROFILES,
  DEFAULT_LAYOUT_CONFIG,
  createCustomProfileId,
  findMatchingProfileId,
  parseProfilesImport,
  sanitizeLayoutConfig,
  sanitizeLayoutProfile,
} from "@/lib/layout/layoutPresets";
import { translateNow } from "@/lib/i18n/i18nEngine";

const STORAGE_LAYOUT_KEY = "hibi.workspaceLayout.v1";

interface PersistedLayoutState {
  activeConfig: WorkspaceLayoutConfig;
  customProfiles: LayoutProfile[];
}

function readPersistedLayout(): {
  activeConfig: WorkspaceLayoutConfig;
  customProfiles: LayoutProfile[];
  activeProfileId: string | null;
} {
  if (typeof window === "undefined") {
    return {
      activeConfig: { ...DEFAULT_LAYOUT_CONFIG },
      customProfiles: [],
      activeProfileId: "studio-split",
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_LAYOUT_KEY);
    if (!raw) {
      return {
        activeConfig: { ...DEFAULT_LAYOUT_CONFIG },
        customProfiles: [],
        activeProfileId: "studio-split",
      };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return {
        activeConfig: { ...DEFAULT_LAYOUT_CONFIG },
        customProfiles: [],
        activeProfileId: "studio-split",
      };
    }
    const obj = parsed as Record<string, unknown>;
    const activeConfig = sanitizeLayoutConfig(obj.activeConfig);
    const rawCustoms = Array.isArray(obj.customProfiles) ? obj.customProfiles : [];
    const customProfiles: LayoutProfile[] = [];
    for (const item of rawCustoms) {
      const clean = sanitizeLayoutProfile(item);
      if (clean) customProfiles.push(clean);
    }
    const allProfiles = [...BUILT_IN_LAYOUT_PROFILES, ...customProfiles];
    const activeProfileId = findMatchingProfileId(activeConfig, allProfiles);
    return { activeConfig, customProfiles, activeProfileId };
  } catch {
    return {
      activeConfig: { ...DEFAULT_LAYOUT_CONFIG },
      customProfiles: [],
      activeProfileId: "studio-split",
    };
  }
}

function writePersistedLayout(state: PersistedLayoutState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_LAYOUT_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

const initial = readPersistedLayout();

export const createLayoutSlice: StateCreator<HibiStoreState, [], [], LayoutSlice> = (
  set,
  get
) => ({
  layoutConfig: initial.activeConfig,
  activeLayoutProfileId: initial.activeProfileId,
  customLayoutProfiles: initial.customProfiles,
  themeStudioTab: "appearance",

  setThemeStudioTab: (tab) => set({ themeStudioTab: tab }),

  openLayoutStudio: () => {
    set({ themeStudioTab: "layout", activeTab: "theme" });
  },

  applyLayoutPreset: (profileId) => {
    const allProfiles = [...BUILT_IN_LAYOUT_PROFILES, ...get().customLayoutProfiles];
    const found = allProfiles.find((p) => p.id === profileId);
    if (!found) return;
    const nextConfig = { ...found.config };
    writePersistedLayout({
      activeConfig: nextConfig,
      customProfiles: get().customLayoutProfiles,
    });
    set({
      layoutConfig: nextConfig,
      activeLayoutProfileId: found.id,
    });
  },

  updateLayoutConfig: (patch) => {
    const nextConfig: WorkspaceLayoutConfig = {
      ...get().layoutConfig,
      ...patch,
    };
    const allProfiles = [...BUILT_IN_LAYOUT_PROFILES, ...get().customLayoutProfiles];
    const matched = findMatchingProfileId(nextConfig, allProfiles);
    writePersistedLayout({
      activeConfig: nextConfig,
      customProfiles: get().customLayoutProfiles,
    });
    set({
      layoutConfig: nextConfig,
      activeLayoutProfileId: matched,
    });
  },

  toggleToolbarVisible: () => {
    get().updateLayoutConfig({ toolbarVisible: !get().layoutConfig.toolbarVisible });
  },

  toggleStatusBarVisible: () => {
    get().updateLayoutConfig({ statusBarVisible: !get().layoutConfig.statusBarVisible });
  },

  toggleServiceSelectorVisible: () => {
    get().updateLayoutConfig({
      serviceSelectorVisible: !get().layoutConfig.serviceSelectorVisible,
    });
  },

  setServiceSelectorStyle: (style: ServiceSelectorStyle) => {
    get().updateLayoutConfig({
      serviceSelectorStyle: style,
      serviceSelectorVisible: true,
    });
  },

  saveCustomLayoutProfile: (name, description) => {
    const cleanName = name.trim().slice(0, 60);
    if (!cleanName) {
      throw new Error(
        translateNow(
          "ui_layout.profile_name_required",
          undefined,
          "Enter a name for the layout profile."
        )
      );
    }
    const newProfile: LayoutProfile = {
      id: createCustomProfileId(cleanName),
      name: cleanName,
      description:
        description?.trim().slice(0, 180) ||
        translateNow(
          "ui_layout.custom_profile_default_desc",
          undefined,
          "Custom layout profile"
        ),
      isBuiltIn: false,
      config: { ...get().layoutConfig },
      updatedAt: Date.now(),
    };
    const nextCustoms = [...get().customLayoutProfiles, newProfile];
    writePersistedLayout({
      activeConfig: get().layoutConfig,
      customProfiles: nextCustoms,
    });
    set({
      customLayoutProfiles: nextCustoms,
      activeLayoutProfileId: newProfile.id,
    });
    return newProfile;
  },

  deleteCustomLayoutProfile: (profileId) => {
    const nextCustoms = get().customLayoutProfiles.filter((p) => p.id !== profileId);
    const allProfiles = [...BUILT_IN_LAYOUT_PROFILES, ...nextCustoms];
    const matched = findMatchingProfileId(get().layoutConfig, allProfiles);
    writePersistedLayout({
      activeConfig: get().layoutConfig,
      customProfiles: nextCustoms,
    });
    set({
      customLayoutProfiles: nextCustoms,
      activeLayoutProfileId: matched,
    });
  },

  importLayoutProfilesJson: (rawJson) => {
    const parsed = parseProfilesImport(rawJson);
    const existingIds = new Set(get().customLayoutProfiles.map((p) => p.id));
    const merged = [...get().customLayoutProfiles];
    let added = 0;
    for (const prof of parsed.customProfiles) {
      if (!existingIds.has(prof.id)) {
        merged.push(prof);
        existingIds.add(prof.id);
        added += 1;
      }
    }
    const nextConfig = parsed.activeConfig ?? get().layoutConfig;
    const allProfiles = [...BUILT_IN_LAYOUT_PROFILES, ...merged];
    const matched = findMatchingProfileId(nextConfig, allProfiles);
    writePersistedLayout({
      activeConfig: nextConfig,
      customProfiles: merged,
    });
    set({
      customLayoutProfiles: merged,
      layoutConfig: nextConfig,
      activeLayoutProfileId: matched,
    });
    return added;
  },

  restoreLayoutState: (input, strategy) => {
    const incomingProfiles = Array.isArray(input.customProfiles)
      ? input.customProfiles.filter(
          (p): p is LayoutProfile =>
            Boolean(p) &&
            typeof p === "object" &&
            typeof p.id === "string" &&
            typeof p.name === "string" &&
            Boolean(p.config)
        )
      : [];

    const normalizedIncoming: LayoutProfile[] = incomingProfiles.map((p) => ({
      id: p.id,
      name: p.name.trim().slice(0, 60) || "Layout",
      description: typeof p.description === "string" ? p.description.trim().slice(0, 180) : "",
      isBuiltIn: false,
      config: sanitizeLayoutConfig(p.config),
      updatedAt:
        typeof p.updatedAt === "number" && Number.isFinite(p.updatedAt) ? p.updatedAt : Date.now(),
    }));

    let nextCustoms: LayoutProfile[];
    let importedProfiles = 0;

    if (strategy === "replace") {
      nextCustoms = normalizedIncoming;
      importedProfiles = normalizedIncoming.length;
    } else {
      const byId = new Map<string, LayoutProfile>();
      for (const existing of get().customLayoutProfiles) {
        byId.set(existing.id, existing);
      }
      for (const incoming of normalizedIncoming) {
        byId.set(incoming.id, incoming);
        importedProfiles += 1;
      }
      nextCustoms = Array.from(byId.values());
    }

    const nextConfig = input.activeConfig
      ? sanitizeLayoutConfig(input.activeConfig)
      : get().layoutConfig;
    const allProfiles = [...BUILT_IN_LAYOUT_PROFILES, ...nextCustoms];
    const matched = findMatchingProfileId(nextConfig, allProfiles);

    writePersistedLayout({
      activeConfig: nextConfig,
      customProfiles: nextCustoms,
    });
    set({
      customLayoutProfiles: nextCustoms,
      layoutConfig: nextConfig,
      activeLayoutProfileId: matched,
    });
    return { importedProfiles };
  },

  resetLayoutToDefault: () => {
    const nextConfig = { ...DEFAULT_LAYOUT_CONFIG };
    writePersistedLayout({
      activeConfig: nextConfig,
      customProfiles: get().customLayoutProfiles,
    });
    set({
      layoutConfig: nextConfig,
      activeLayoutProfileId: "studio-split",
    });
  },
});
