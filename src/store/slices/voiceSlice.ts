import type { StateCreator } from "zustand";
import type { HibiStoreState, VoiceSlice } from "@/store/types";
import type { NativeVoiceDescriptor, VoicePreferences } from "@/lib/voices/voiceTypes";
import {
  DEFAULT_VOICE_PREFERENCES,
  getSamplePhraseForLocale,
  normalizeBcp47Locale,
  sanitizeVoicePreferences,
} from "@/lib/voices/voiceCatalog";
import { voiceSupport } from "@/lib/voices/voiceSupport";
import { applyTtsHooksToVoiceParams } from "@/lib/plugins/pluginAutoPipeline";
import { translateNow } from "@/lib/i18n/i18nEngine";

export const STORAGE_VOICE_PREFS_KEY = "hibi.voiceSupport.v1";

export function readStoredVoicePreferences(): VoicePreferences {
  if (typeof window === "undefined") {
    return { ...DEFAULT_VOICE_PREFERENCES, voiceByLanguage: {} };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_VOICE_PREFS_KEY);
    if (!raw) return { ...DEFAULT_VOICE_PREFERENCES, voiceByLanguage: {} };
    return sanitizeVoicePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_VOICE_PREFERENCES, voiceByLanguage: {} };
  }
}

function writeStoredVoicePreferences(prefs: VoicePreferences): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_VOICE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

const initialPrefs = readStoredVoicePreferences();

export const createVoiceSlice: StateCreator<HibiStoreState, [], [], VoiceSlice> = (
  set,
  get
) => ({
  nativeVoices: [],
  voicesLoading: false,
  voicesSourceLabel: "VoiceSupport",
  voicesDiscoveryInfo: voiceSupport.getDiscoveryInfo(),
  voicePrefs: initialPrefs,
  activeSpeakingVoiceId: null,
  servicesManagerTab: null,

  setServicesManagerTab: (tab) => set({ servicesManagerTab: tab }),

  openVoiceSettings: () => {
    set({
      servicesManagerTab: "tts",
      settingsPage: 2,
      activeTab: "settings",
    });
  },

  refreshNativeVoices: async (force = false) => {
    set({ voicesLoading: true });
    try {
      const voices = await voiceSupport.listVoices({ forceRefresh: force });
      set({
        nativeVoices: voices,
        voicesLoading: false,
        voicesSourceLabel: voiceSupport.getSourceLabel(),
        voicesDiscoveryInfo: voiceSupport.getDiscoveryInfo(),
      });
      return voices;
    } catch {
      set({ voicesLoading: false });
      return get().nativeVoices;
    }
  },

  updateVoicePrefs: (patch) => {
    const next = sanitizeVoicePreferences({
      ...get().voicePrefs,
      ...patch,
      voiceByLanguage: patch.voiceByLanguage ?? get().voicePrefs.voiceByLanguage,
    });
    writeStoredVoicePreferences(next);
    set({ voicePrefs: next });
  },

  setDefaultNativeVoice: (voiceId) => {
    const next: VoicePreferences = {
      ...get().voicePrefs,
      defaultVoiceId: voiceId && voiceId.trim() ? voiceId.trim() : null,
    };
    writeStoredVoicePreferences(next);
    set({ voicePrefs: next });
  },

  setLanguageNativeVoice: (langOrLocale, voiceId) => {
    const key = normalizeBcp47Locale(langOrLocale);
    const nextMap = { ...get().voicePrefs.voiceByLanguage };
    if (voiceId && voiceId.trim()) {
      nextMap[key] = voiceId.trim();
    } else {
      delete nextMap[key];
    }
    const next: VoicePreferences = {
      ...get().voicePrefs,
      voiceByLanguage: nextMap,
    };
    writeStoredVoicePreferences(next);
    set({ voicePrefs: next });
  },

  resetVoicePrefs: () => {
    const fresh: VoicePreferences = {
      ...DEFAULT_VOICE_PREFERENCES,
      voiceByLanguage: {},
    };
    writeStoredVoicePreferences(fresh);
    set({ voicePrefs: fresh });
  },

  previewNativeVoice: async (voice: NativeVoiceDescriptor, customText?: string) => {
    if (get().activeSpeakingVoiceId === voice.id) {
      voiceSupport.stop();
      set({ activeSpeakingVoiceId: null });
      return;
    }

    const phrase = customText?.trim() || getSamplePhraseForLocale(voice.locale);
    const prefs = get().voicePrefs;
    set({ activeSpeakingVoiceId: voice.id });

    try {
      const processed = await applyTtsHooksToVoiceParams({
        text: phrase,
        langCode: voice.locale,
        voiceId: voice.id,
        rate: prefs.rate,
        pitch: prefs.pitch,
        volume: prefs.volume,
      });
      await voiceSupport.speak({
        text: processed.text,
        langCode: voice.locale,
        voiceId: voice.id,
        rate: processed.rate ?? prefs.rate,
        pitch: processed.pitch ?? prefs.pitch,
        volume: processed.volume ?? prefs.volume,
        onEnd: () => {
          if (get().activeSpeakingVoiceId === voice.id) {
            set({ activeSpeakingVoiceId: null });
          }
        },
        onError: (msg) => {
          if (get().activeSpeakingVoiceId === voice.id) {
            set({ activeSpeakingVoiceId: null });
          }
          get().showToast(
            translateNow("ui_voices.test_voice_failed", undefined, "Failed to test voice"),
            msg,
            "error"
          );
        },
      });
    } catch (err) {
      set({ activeSpeakingVoiceId: null });
      get().showToast(
        translateNow("ui_voices.test_voice_failed", undefined, "Failed to test voice"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  },

  stopNativeVoicePreview: () => {
    voiceSupport.stop();
    set({ activeSpeakingVoiceId: null });
  },
});
