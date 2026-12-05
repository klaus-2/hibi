import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import type { HibiStoreState } from "@/store/types";
import {
  createCoreSlice,
  selectEnabledLanguages,
  selectOrderedDictionaries,
  selectOrderedTranslators,
} from "@/store/slices/coreSlice";
import { createThemeSlice } from "@/store/slices/themeSlice";
import { createUiSlice } from "@/store/slices/uiSlice";
import { createModulesSlice } from "@/store/slices/modulesSlice";
import { createUpdateSlice } from "@/store/slices/updateSlice";
import { createPluginSlice } from "@/store/slices/pluginSlice";
import { createOfflineDictSlice } from "@/store/slices/offlineDictSlice";
import { createI18nSlice } from "@/store/slices/i18nSlice";
import { createLayoutSlice } from "@/store/slices/layoutSlice";
import { createVoiceSlice } from "@/store/slices/voiceSlice";
import { createHealthSlice } from "@/store/slices/healthSlice";
import { createSingleInstanceSlice } from "@/store/slices/singleInstanceSlice";
import { createUsageSlice } from "@/store/slices/usageSlice";
import { registerDefaultRequirePinnedSha256 } from "@/lib/ocr/ocrModelStore";
import { registerUsageTrackingBridge } from "@/lib/usage/usageInterceptor";

export const useHibiStore = create<HibiStoreState>()(
  subscribeWithSelector((...args) => ({
    ...createCoreSlice(...args),
    ...createThemeSlice(...args),
    ...createUiSlice(...args),
    ...createModulesSlice(...args),
    ...createUpdateSlice(...args),
    ...createPluginSlice(...args),
    ...createOfflineDictSlice(...args),
    ...createI18nSlice(...args),
    ...createLayoutSlice(...args),
    ...createVoiceSlice(...args),
    ...createHealthSlice(...args),
    ...createSingleInstanceSlice(...args),
    ...createUsageSlice(...args),
  }))
);

registerDefaultRequirePinnedSha256(() =>
  Boolean(useHibiStore.getState().options?.Ocr?.RequirePinnedSha256)
);

registerUsageTrackingBridge(() => {
  const s = useHibiStore.getState();
  return {
    boot: s.boot,
    options: s.options,
    recordProviderUsage: s.recordProviderUsage,
  };
});

export {
  selectEnabledLanguages,
  selectOrderedDictionaries,
  selectOrderedTranslators,
};
export type * from "@/store/types";
