import type { StateCreator } from "zustand";
import {
  CAP_DICTIONARY,
  CAP_TRANSLATE,
  type BootstrapPayload,
  type LanguageInfo,
  type Options,
  type ServiceMeta,
} from "@/types/hibi";
import { invoke } from "@/lib/tauri";
import { normalizeUpdateOptions } from "@/lib/githubUpdater";
import { applyHibiThemeToDocument, computeHibiPalette, normalizeHibiTheme } from "@/theme/hibiTheme";
import { writeCachedBootstrapPayload } from "@/lib/runtime/windowPerformance";
import { LOCAL_NMT_SERVICE_ID, LOCAL_NMT_SERVICE_META } from "@/lib/nmt/localNmtEngine";
import type { CoreSlice, HibiStoreState } from "@/store/types";

function ensureLocalNmtService(services: ServiceMeta[]): ServiceMeta[] {
  if (services.some((s) => s.id === LOCAL_NMT_SERVICE_ID)) {
    return services;
  }
  return [...services, LOCAL_NMT_SERVICE_META];
}

export const createCoreSlice: StateCreator<HibiStoreState, [], [], CoreSlice> = (set, get) => ({
  boot: null,
  options: null,
  locale: null,
  mouseModeOn: false,
  initialized: false,

  hydrateBootstrap: (payload: BootstrapPayload) => {
    const themeCfg = normalizeHibiTheme(payload.options?.HibiTheme);
    applyHibiThemeToDocument(themeCfg);
    const options = payload.options
      ? { ...payload.options, Update: normalizeUpdateOptions(payload.options.Update) }
      : payload.options;
    const normalizedBoot: BootstrapPayload = {
      ...payload,
      services: ensureLocalNmtService(payload.services ?? []),
    };
    set({
      boot: normalizedBoot,
      options,
      locale: payload.locale,
      mouseModeOn: Boolean(payload.options?.General?.MouseModeOn),
      hibiTheme: themeCfg,
      palette: computeHibiPalette(themeCfg),
      initialized: true,
    });
  },

  applyOptionsUpdate: (payload: BootstrapPayload) => {
    const prevBoot = get().boot;
    const nextTheme = payload.options?.HibiTheme
      ? normalizeHibiTheme(payload.options.HibiTheme)
      : get().hibiTheme;
    if (payload.options?.HibiTheme) {
      applyHibiThemeToDocument(nextTheme);
    }
    set({
      boot: prevBoot
        ? {
            ...prevBoot,
            options: payload.options,
            locale: payload.locale,
            services: ensureLocalNmtService(payload.services ?? prevBoot.services),
          }
        : {
            ...payload,
            services: ensureLocalNmtService(payload.services ?? []),
          },
      options: payload.options,
      locale: payload.locale,
      mouseModeOn: Boolean(payload.options?.General?.MouseModeOn),
      hibiTheme: nextTheme,
      palette: computeHibiPalette(nextTheme),
    });
  },

  saveOptions: async (nextOptions: Options) => {
    const updated = await invoke<BootstrapPayload>("save_options", { options: nextOptions });
    const prevBoot = get().boot;
    const nextBoot: BootstrapPayload = prevBoot
      ? {
          ...prevBoot,
          options: updated.options,
          locale: updated.locale,
          services: ensureLocalNmtService(updated.services ?? prevBoot.services),
        }
      : {
          ...updated,
          services: ensureLocalNmtService(updated.services ?? []),
        };
    writeCachedBootstrapPayload(nextBoot);
    set({
      boot: nextBoot,
      options: updated.options,
      locale: updated.locale,
      mouseModeOn: Boolean(updated.options?.General?.MouseModeOn),
    });
  },

  toggleMouseMode: async () => {
    const fallback = !get().mouseModeOn;
    const on = await invoke<boolean>("toggle_mouse_mode", { enabled: null }).catch(() => fallback);
    set({ mouseModeOn: Boolean(on) });
    get().showToast(on ? "Modo Mouse ativado" : "Modo Mouse desativado");
  },

  setMouseModeOn: (enabled: boolean) => {
    set({ mouseModeOn: enabled });
  },
});

export function selectEnabledLanguages(
  boot: BootstrapPayload | null,
  options: Options | null,
  includeAuto: boolean
): LanguageInfo[] {
  if (!boot) return [];
  const disabled = options?.DisabledLanguages ?? [];
  return boot.languages.filter((l) => {
    if (l.id === 0) return false;
    if (l.id === 1) return includeAuto;
    return !disabled.includes(l.id);
  });
}

export function selectOrderedTranslators(
  boot: BootstrapPayload | null,
  options: Options | null
): ServiceMeta[] {
  if (!boot) return [];
  const dis = options?.DisabledServices ?? [];
  const order = options?.ServicesOrder ?? [];
  return boot.services
    .filter((s) => (s.capabilities & CAP_TRANSLATE) !== 0 && !dis.includes(s.id))
    .sort((a, b) => {
      const ia = order.indexOf(a.id);
      const ib = order.indexOf(b.id);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    });
}

export function selectOrderedDictionaries(
  boot: BootstrapPayload | null,
  options: Options | null
): ServiceMeta[] {
  if (!boot) return [];
  const dis = options?.DisabledDictionaries ?? [];
  const order = options?.DictionariesOrder ?? [];
  return boot.services
    .filter((s) => (s.capabilities & CAP_DICTIONARY) !== 0 && !dis.includes(s.id))
    .sort((a, b) => {
      const ia = order.indexOf(a.id);
      const ib = order.indexOf(b.id);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    });
}
