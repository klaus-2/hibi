import type { StateCreator } from "zustand";
import type { TransformMode } from "@/lib/textTransform";
import type { OcrWorkspaceSession } from "@/lib/ocrWorkspace";
import type { HibiNavTab } from "@/types/hibi";
import type {
  HibiStoreState,
  PendingMainTranslate,
  ToastVariant,
  UiSlice,
} from "@/store/types";
import {
  EMPTY_ACTIVE_TRANSLATOR_CONTEXT,
  type ActiveTranslatorContext,
  type PendingPluginOutput,
} from "@/lib/plugins/pluginCommandExecutor";

let toastTimer: number | null = null;
const COMPARISON_MODE_STORAGE_KEY = "hibi:comparison:enabled:v1";

function loadComparisonModeInitial(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(COMPARISON_MODE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export const createUiSlice: StateCreator<HibiStoreState, [], [], UiSlice> = (set) => ({
  activeTab: "translate",
  settingsPage: null,
  toastMsg: "",
  toastDetail: "",
  toastVariant: "info",
  commandPaletteOpen: false,
  topmost: false,
  onboardingOpen: false,
  comparisonMode: loadComparisonModeInitial(),
  extraOutputMode: null,
  ocrWorkspaceOpen: false,
  ocrWorkspaceSession: null,
  continuousOcrOpen: false,
  continuousOcrInitialRegion: null,
  floatingPopupText: null,
  floatingPopupReverse: false,
  writingAssistantOpen: false,
  writingAssistantSeed: null,
  pendingMainTranslate: null,
  pendingDictionaryLookup: null,
  pendingImageSearchQuery: null,
  pendingDroppedDocument: null,
  pendingDroppedBatchFiles: null,
  pendingDroppedDictionaryCsv: null,
  pendingDroppedPluginFile: null,
  pendingDroppedAudioFile: null,
  pendingDroppedBackupFile: null,
  activeTranslatorContext: EMPTY_ACTIVE_TRANSLATOR_CONTEXT,
  pendingPluginOutput: null,

  setActiveTab: (tab: HibiNavTab) => set({ activeTab: tab }),

  openSettingsAt: (page: number) => set({ activeTab: "settings", settingsPage: page }),

  clearSettingsPage: () => set({ settingsPage: null }),

  showToast: (msg: string, detail = "", variant?: ToastVariant) => {
    const inferred: ToastVariant =
      variant ?? (/copiad|salvo|salva|atualizado/i.test(msg) ? "success" : "info");
    set({ toastMsg: msg, toastDetail: detail, toastVariant: inferred });
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(
      () => set({ toastMsg: "", toastDetail: "", toastVariant: "info" }),
      3000
    );
  },

  clearToast: () => {
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = null;
    set({ toastMsg: "", toastDetail: "", toastVariant: "info" });
  },

  setCommandPaletteOpen: (open: boolean) => set({ commandPaletteOpen: open }),

  setTopmost: (topmost: boolean) => set({ topmost }),

  setOnboardingOpen: (open: boolean) => set({ onboardingOpen: open }),

  setComparisonMode: (enabled: boolean) => {
    try {
      window.localStorage.setItem(COMPARISON_MODE_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
      // Ignore storage quota errors in restricted webviews
    }
    set((state) => ({
      comparisonMode: enabled,
      extraOutputMode: enabled ? null : state.extraOutputMode,
    }));
  },

  setExtraOutputMode: (mode: TransformMode | null) => {
    if (mode !== null) {
      try {
        window.localStorage.setItem(COMPARISON_MODE_STORAGE_KEY, "0");
      } catch {
        // Ignore storage quota errors
      }
      set({ extraOutputMode: mode, comparisonMode: false });
    } else {
      set({ extraOutputMode: null });
    }
  },

  openOcrWorkspace: (session?: OcrWorkspaceSession | null) =>
    set((state) => ({
      ocrWorkspaceOpen: true,
      ocrWorkspaceSession: session !== undefined ? session : state.ocrWorkspaceSession,
    })),

  closeOcrWorkspace: () => set({ ocrWorkspaceOpen: false }),

  openContinuousOcr: (region) =>
    set((state) => ({
      continuousOcrOpen: true,
      continuousOcrInitialRegion: region !== undefined ? region : state.continuousOcrInitialRegion,
    })),

  closeContinuousOcr: () => set({ continuousOcrOpen: false }),

  openFloatingPopup: (text: string, opts?: { reverse?: boolean }) =>
    set({
      floatingPopupText: text.trim() || null,
      floatingPopupReverse: Boolean(opts?.reverse),
    }),

  closeFloatingPopup: () => set({ floatingPopupText: null, floatingPopupReverse: false }),

  openWritingAssistant: (seed) =>
    set({
      writingAssistantOpen: true,
      writingAssistantSeed: {
        text: seed?.text ?? "",
        target: seed?.target ?? null,
        fromSystemHotkey: Boolean(seed?.fromSystemHotkey),
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    }),

  closeWritingAssistant: () =>
    set({
      writingAssistantOpen: false,
      writingAssistantSeed: null,
    }),

  sendTextToMainTranslator: (payload: Omit<PendingMainTranslate, "nonce">) =>
    set({
      activeTab: "translate",
      ocrWorkspaceOpen: false,
      pendingMainTranslate: {
        ...payload,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    }),

  clearPendingMainTranslate: () => set({ pendingMainTranslate: null }),

  openDictionaryWithWord: (word: string, mode?: "offline" | "online") => {
    const clean = word.trim();
    if (!clean) return;
    set((state) => ({
      activeTab: "dictionary",
      floatingPopupText: null,
      floatingPopupReverse: false,
      dictionaryViewMode: mode ?? state.dictionaryViewMode,
      pendingDictionaryLookup: {
        word: clean,
        mode,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    }));
  },

  clearPendingDictionaryLookup: () => set({ pendingDictionaryLookup: null }),

  openImageSearchWithQuery: (query: string) =>
    set({
      activeTab: "images",
      pendingImageSearchQuery: query.trim() || null,
    }),

  clearPendingImageSearchQuery: () => set({ pendingImageSearchQuery: null }),

  queueDroppedDocument: (file: File) =>
    set({
      activeTab: "documents",
      ocrWorkspaceOpen: false,
      pendingDroppedDocument: {
        file,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    }),

  clearPendingDroppedDocument: () => set({ pendingDroppedDocument: null }),

  queueDroppedBatchFiles: (files: File[], mode?: "replace" | "append") =>
    set({
      activeTab: "batch",
      ocrWorkspaceOpen: false,
      pendingDroppedBatchFiles: {
        files,
        mode,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    }),

  clearPendingDroppedBatchFiles: () => set({ pendingDroppedBatchFiles: null }),

  queueDroppedDictionaryCsv: (file: File) =>
    set({
      activeTab: "dictionary",
      ocrWorkspaceOpen: false,
      dictionaryViewMode: "offline",
      pendingDroppedDictionaryCsv: {
        file,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    }),

  clearPendingDroppedDictionaryCsv: () => set({ pendingDroppedDictionaryCsv: null }),

  queueDroppedPluginFile: (file: File) =>
    set({
      activeTab: "plugins",
      ocrWorkspaceOpen: false,
      pendingDroppedPluginFile: {
        file,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    }),

  clearPendingDroppedPluginFile: () => set({ pendingDroppedPluginFile: null }),

  queueDroppedAudioFile: (file: File) =>
    set({
      activeTab: "translate",
      ocrWorkspaceOpen: false,
      pendingDroppedAudioFile: {
        file,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    }),

  clearPendingDroppedAudioFile: () => set({ pendingDroppedAudioFile: null }),

  queueDroppedBackupFile: (file: File) =>
    set({
      activeTab: "settings",
      settingsPage: 7,
      ocrWorkspaceOpen: false,
      pendingDroppedBackupFile: {
        file,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    }),

  clearPendingDroppedBackupFile: () => set({ pendingDroppedBackupFile: null }),

  setActiveTranslatorContext: (ctx: Omit<ActiveTranslatorContext, "hasSnapshot">) =>
    set((state) => {
      const prev = state.activeTranslatorContext;
      if (
        prev.hasSnapshot &&
        prev.sourceText === ctx.sourceText &&
        prev.translatedText === ctx.translatedText &&
        prev.fromLang === ctx.fromLang &&
        prev.toLang === ctx.toLang &&
        prev.sourceLangCode === ctx.sourceLangCode &&
        prev.targetLangCode === ctx.targetLangCode
      ) {
        return state;
      }
      return {
        activeTranslatorContext: {
          ...ctx,
          hasSnapshot: true,
        },
      };
    }),

  queuePluginOutput: (
    payload: Omit<PendingPluginOutput, "nonce">,
    navigateToTranslate = true
  ) =>
    set((state) => ({
      activeTab: navigateToTranslate ? "translate" : state.activeTab,
      ocrWorkspaceOpen: navigateToTranslate ? false : state.ocrWorkspaceOpen,
      activeTranslatorContext: {
        ...state.activeTranslatorContext,
        sourceText:
          payload.targetPane === "source"
            ? payload.text
            : state.activeTranslatorContext.sourceText,
        translatedText:
          payload.targetPane === "translation"
            ? payload.text
            : state.activeTranslatorContext.translatedText,
        hasSnapshot: true,
      },
      pendingPluginOutput: {
        ...payload,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      },
    })),

  clearPendingPluginOutput: () => set({ pendingPluginOutput: null }),
});
