import type { StateCreator } from "zustand";
import { invoke, isTauriRuntime } from "@/lib/tauri";
import {
  describeSingleInstanceIntent,
  normalizeSingleInstanceOptions,
  resolveLanguageCodeToId,
  type SingleInstanceEventPayload,
  type SingleInstanceStatus,
} from "@/lib/singleInstance/singleInstanceEngine";
import { browserSingleInstanceCoordinator } from "@/lib/singleInstance/singleInstanceCoordinator";
import { translateNow } from "@/lib/i18n/i18nEngine";
import type { HibiStoreState, SingleInstanceSlice } from "@/store/types";

export const createSingleInstanceSlice: StateCreator<
  HibiStoreState,
  [],
  [],
  SingleInstanceSlice
> = (set, get) => ({
  singleInstanceStatus: null,
  singleInstanceRole: "primary",
  secondaryBannerDismissed: false,
  secondaryHandoffAcked: false,

  setSingleInstanceStatus: (status: SingleInstanceStatus, handoffAcked?: boolean) =>
    set((state) => ({
      singleInstanceStatus: status,
      singleInstanceRole: status.role,
      secondaryHandoffAcked:
        handoffAcked !== undefined ? handoffAcked : state.secondaryHandoffAcked,
      secondaryBannerDismissed:
        status.role === "primary" ? false : state.secondaryBannerDismissed,
    })),

  refreshSingleInstanceStatus: async () => {
    try {
      const status = await invoke<SingleInstanceStatus>("get_single_instance_status");
      if (status && typeof status === "object") {
        set({
          singleInstanceStatus: status,
          singleInstanceRole: status.role,
        });
        return status;
      }
    } catch {
      // Ignore if backend is unavailable
    }
    return get().singleInstanceStatus;
  },

  applySingleInstanceEvent: (payload: SingleInstanceEventPayload) => {
    const state = get();
    const prefs = normalizeSingleInstanceOptions(state.options?.General);
    const languages = state.boot?.languages ?? [];

    // Ensure onboarding never blocks a redirected action
    if (state.onboardingOpen && payload.intent.kind !== "focus") {
      state.setOnboardingOpen(false);
    }

    switch (payload.intent.kind) {
      case "translate": {
        const fromLang = resolveLanguageCodeToId(payload.intent.from, languages);
        const toLang = resolveLanguageCodeToId(payload.intent.to, languages);
        state.sendTextToMainTranslator({
          text: payload.intent.text,
          ...(fromLang !== undefined ? { fromLang } : {}),
          ...(toLang !== undefined ? { toLang } : {}),
        });
        break;
      }
      case "dictionary": {
        state.openDictionaryWithWord(payload.intent.word, payload.intent.mode);
        break;
      }
      case "image-search": {
        state.openImageSearchWithQuery(payload.intent.query);
        break;
      }
      case "screen-capture": {
        state.openOcrWorkspace();
        break;
      }
      case "open-document": {
        state.setActiveTab("documents");
        break;
      }
      case "navigate": {
        if (
          payload.intent.tab === "settings" &&
          payload.intent.settingsPage !== undefined
        ) {
          state.openSettingsAt(payload.intent.settingsPage);
        } else {
          state.setActiveTab(payload.intent.tab);
        }
        break;
      }
      case "focus":
      default:
        break;
    }

    if (prefs.notifyOnFocus && !payload.silent) {
      const { title, detail } = describeSingleInstanceIntent(payload.intent);
      state.showToast(title, detail, "info");
    }

    void state.refreshSingleInstanceStatus();
  },

  dispatchSingleInstanceArgs: async (args: string[]) => {
    try {
      const payload = await invoke<SingleInstanceEventPayload>(
        "dispatch_single_instance_args",
        { args }
      );
      if (payload) {
        await get().refreshSingleInstanceStatus();
      }
      return payload ?? null;
    } catch {
      return null;
    }
  },

  clearSingleInstanceHistory: async () => {
    try {
      await invoke("clear_single_instance_history");
      await get().refreshSingleInstanceStatus();
    } catch {
      // Ignore transient errors
    }
  },

  claimPrimaryInstance: async () => {
    if (isTauriRuntime()) return;
    await browserSingleInstanceCoordinator.claimPrimaryRole();
    set({ secondaryBannerDismissed: false });
    get().showToast(
      translateNow(
        "ui_errors.single_instance_claimed_title",
        undefined,
        "Esta aba assumiu como instância principal"
      ),
      translateNow(
        "ui_errors.single_instance_claimed_detail",
        undefined,
        "Novas ativações e links serão redirecionados para cá."
      ),
      "success"
    );
  },

  dismissSecondaryBanner: () => set({ secondaryBannerDismissed: true }),
});
