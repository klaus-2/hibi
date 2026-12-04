import type { StateCreator } from "zustand";
import type { HibiStoreState, ModulesSlice } from "@/store/types";

export const createModulesSlice: StateCreator<HibiStoreState, [], [], ModulesSlice> = (set) => ({
  waterModule: {
    enabled: false,
    glassesToday: 0,
    dailyGoal: 8,
    intervalMinutes: 45,
  },
  mediaModule: {
    enabled: false,
    playing: false,
    trackTitle: "Nenhuma faixa ativa",
    artist: "Hibi Media",
  },
  liveModule: {
    enabled: false,
    followedCount: 0,
    liveNowCount: 0,
  },
  mangaVisionModule: {
    liveOverlayActive: false,
    autoDetectOrientation: true,
  },

  addWaterGlass: () =>
    set((state) => ({
      waterModule: {
        ...state.waterModule,
        glassesToday: state.waterModule.glassesToday + 1,
      },
    })),

  resetWaterDay: () =>
    set((state) => ({
      waterModule: {
        ...state.waterModule,
        glassesToday: 0,
      },
    })),

  setMediaPlaying: (playing: boolean) =>
    set((state) => ({
      mediaModule: {
        ...state.mediaModule,
        playing,
      },
    })),

  setMangaOverlayActive: (liveOverlayActive: boolean) =>
    set((state) => ({
      mangaVisionModule: {
        ...state.mangaVisionModule,
        liveOverlayActive,
      },
    })),
});
