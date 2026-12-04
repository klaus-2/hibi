import type { StateCreator } from "zustand";
import { DEFAULT_HIBI_THEME, type HibiThemeConfig } from "@/types/hibi";
import { invoke } from "@/lib/tauri";
import {
  applyHibiThemeToDocument,
  computeHibiPalette,
  normalizeHibiTheme,
  readInitialHibiTheme,
} from "@/theme/hibiTheme";
import { translateNow } from "@/lib/i18n/i18nEngine";
import type { HibiStoreState, ThemeSlice } from "@/store/types";

let saveThemeTimer: number | null = null;
const INITIAL_THEME = readInitialHibiTheme();

export const createThemeSlice: StateCreator<HibiStoreState, [], [], ThemeSlice> = (set, get) => ({
  hibiTheme: INITIAL_THEME,
  palette: computeHibiPalette(INITIAL_THEME),

  setHibiThemeFromRemote: (theme: HibiThemeConfig) => {
    const next = normalizeHibiTheme(theme);
    applyHibiThemeToDocument(next);
    set({
      hibiTheme: next,
      palette: computeHibiPalette(next),
    });
  },

  updateHibiTheme: (patch: Partial<HibiThemeConfig>) => {
    const next = normalizeHibiTheme({ ...get().hibiTheme, ...patch });
    applyHibiThemeToDocument(next);

    set({
      hibiTheme: next,
      palette: computeHibiPalette(next),
    });

    if (saveThemeTimer !== null) window.clearTimeout(saveThemeTimer);
    saveThemeTimer = window.setTimeout(() => {
      void invoke<HibiThemeConfig>("save_hibi_theme", { theme: next }).catch(() => {});
    }, 120);
  },

  resetHibiTheme: () => {
    if (saveThemeTimer !== null) window.clearTimeout(saveThemeTimer);
    applyHibiThemeToDocument(DEFAULT_HIBI_THEME);
    set({
      hibiTheme: DEFAULT_HIBI_THEME,
      palette: computeHibiPalette(DEFAULT_HIBI_THEME),
    });
    void invoke<HibiThemeConfig>("save_hibi_theme", { theme: DEFAULT_HIBI_THEME }).catch(() => {});
    get().showToast(
      translateNow("ui_themes.toast_reset_default", undefined, "Tema restaurado para o padrão Hibi")
    );
  },
});
