import type { StateCreator } from "zustand";
import type { HibiStoreState, I18nSlice } from "@/store/types";
import type {
  LocaleCoverageReport,
  LocaleDirection,
  LocaleMeta,
  ParsedTomlLocale,
} from "@/lib/i18n/i18nTypes";
import {
  isBuiltInLocaleCode,
  loadAllBundledTomlLocales,
  loadBundledLocaleByCode,
  loadBundledTomlLocales,
} from "@/lib/i18n/bundledLocales";
import {
  isValidLocaleCode,
  parseTomlLocale,
  serializeTomlLocale,
} from "@/lib/i18n/tomlCodec";
import {
  computeLocaleCoverage,
  DEFAULT_REFERENCE_LOCALE,
  translateFromCatalog,
  translateNow,
} from "@/lib/i18n/i18nEngine";
import { syncNativeTrayMenuLabels } from "@/lib/i18n/trayMenuI18n";
import {
  STORAGE_DIR_PREFERENCE_KEY,
  STORAGE_RESOLVED_DIR_KEY,
  applyDocumentDirectionToDom,
  normalizeDirectionPreference,
  resolveDocumentDirection,
  type DirectionPreference,
} from "@/lib/i18n/rtlEngine";
import { invoke } from "@/lib/tauri";
import { normalizeI18nLocalesPayload } from "@/lib/runtime/rustBackendBridge";

const STORAGE_ACTIVE_LOCALE_KEY = "hibi.i18n.activeLocale.v1";
const STORAGE_OVERRIDES_KEY = "hibi.i18n.tomlOverrides.v1";

interface StoredOverridesMap {
  [code: string]: {
    rawToml: string;
    isBuiltIn: boolean;
    updatedAt: number;
  };
}

function readStoredActiveLocale(): string {
  if (typeof window === "undefined") return DEFAULT_REFERENCE_LOCALE;
  try {
    const saved = window.localStorage.getItem(STORAGE_ACTIVE_LOCALE_KEY);
    if (saved && isValidLocaleCode(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_REFERENCE_LOCALE;
}

function writeStoredActiveLocale(code: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_ACTIVE_LOCALE_KEY, code);
  } catch {
    // ignore storage errors
  }
}

function readStoredOverrides(): StoredOverridesMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const safe: StoredOverridesMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        isValidLocaleCode(k) &&
        v &&
        typeof v === "object" &&
        typeof (v as { rawToml?: unknown }).rawToml === "string"
      ) {
        const entry = v as { rawToml: string; isBuiltIn?: boolean; updatedAt?: number };
        safe[k] = {
          rawToml: entry.rawToml,
          isBuiltIn: Boolean(entry.isBuiltIn),
          updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
        };
      }
    }
    return safe;
  } catch {
    return {};
  }
}

function writeStoredOverrides(overrides: StoredOverridesMap): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_OVERRIDES_KEY, JSON.stringify(overrides));
  } catch {
    // ignore storage errors
  }
}

function readStoredDirectionPreference(): DirectionPreference {
  if (typeof window === "undefined") return "auto";
  try {
    return normalizeDirectionPreference(window.localStorage.getItem(STORAGE_DIR_PREFERENCE_KEY));
  } catch {
    return "auto";
  }
}

function writeStoredDirectionPreference(pref: DirectionPreference): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_DIR_PREFERENCE_KEY, pref);
  } catch {
    // ignore storage errors
  }
}

function writeStoredResolvedDirection(dir: LocaleDirection): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_RESOLVED_DIR_KEY, dir);
  } catch {
    // ignore storage errors
  }
}

function applyDocumentLocaleAttributes(
  code: string,
  localeDirection: LocaleDirection | undefined,
  preference: DirectionPreference
): LocaleDirection {
  const resolved = resolveDocumentDirection(localeDirection, preference, code);
  writeStoredResolvedDirection(resolved);
  applyDocumentDirectionToDom(code, resolved, preference);
  return resolved;
}

function buildCoverageMap(
  locales: Record<string, ParsedTomlLocale>,
  referenceCode = DEFAULT_REFERENCE_LOCALE
): Record<string, LocaleCoverageReport> {
  const ref = locales[referenceCode] ?? Object.values(locales)[0];
  if (!ref) return {};
  const map: Record<string, LocaleCoverageReport> = {};
  for (const [code, locale] of Object.entries(locales)) {
    map[code] = computeLocaleCoverage(ref, locale);
  }
  return map;
}

function isLazyStubLocale(locale: ParsedTomlLocale | undefined): boolean {
  return Boolean(
    locale &&
      locale.isBuiltIn &&
      !locale.isModified &&
      locale.rawToml === "" &&
      Object.keys(locale.messages).length === 0
  );
}

function syncTrayMenuForCatalog(
  locales: Record<string, ParsedTomlLocale>,
  activeCode: string
): void {
  if (isLazyStubLocale(locales[activeCode])) return;
  void syncNativeTrayMenuLabels((key, params, fallback) =>
    translateFromCatalog(locales, activeCode, key, params, fallback)
  );
}

const INITIAL_BUNDLED_LOCALES = loadBundledTomlLocales();

function buildInitialCatalog(): {
  activeCode: string;
  dirPreference: DirectionPreference;
  resolvedDir: LocaleDirection;
  locales: Record<string, ParsedTomlLocale>;
  coverage: Record<string, LocaleCoverageReport>;
} {
  const locales: Record<string, ParsedTomlLocale> = { ...INITIAL_BUNDLED_LOCALES };
  const overrides = readStoredOverrides();

  for (const [code, override] of Object.entries(overrides)) {
    try {
      const builtIn = isBuiltInLocaleCode(code);
      const parsed = parseTomlLocale(override.rawToml, {
        fallbackCode: code,
        isBuiltIn: builtIn,
        isModified: true,
        updatedAt: override.updatedAt,
      });
      locales[parsed.meta.code] = parsed;
    } catch {
      // ignore corrupted local override
    }
  }

  const desired = readStoredActiveLocale();
  const activeCode = locales[desired] ? desired : DEFAULT_REFERENCE_LOCALE;
  const dirPreference = readStoredDirectionPreference();
  const resolvedDir = applyDocumentLocaleAttributes(
    activeCode,
    locales[activeCode]?.meta.direction,
    dirPreference
  );

  // Defer expensive full 20-locale coverage computation until LanguageEditorPanel opens
  return {
    activeCode,
    dirPreference,
    resolvedDir,
    locales,
    coverage: {},
  };
}

async function persistLocaleToServer(code: string, rawToml: string): Promise<void> {
  try {
    await invoke("save_i18n_locale_override", { code, rawToml });
  } catch {
    // offline or static preview fallback — localStorage already persisted
  }
}

async function deleteLocaleOverrideOnServer(code: string): Promise<void> {
  try {
    await invoke("delete_i18n_locale_override", { code });
  } catch {
    // ignore offline errors
  }
}

const initial = buildInitialCatalog();

export const createI18nSlice: StateCreator<HibiStoreState, [], [], I18nSlice> = (
  set,
  get
) => {
  const hydrateLocaleChunkIfNeeded = (code: string) => {
    const existing = get().uiLocales[code];
    if (!isLazyStubLocale(existing)) return;
    void loadBundledLocaleByCode(code).then((loaded) => {
      if (!loaded) return;
      const cur = get().uiLocales[code];
      if (!isLazyStubLocale(cur)) return;
      const nextLocales = { ...get().uiLocales, [loaded.meta.code]: loaded };
      set({ uiLocales: nextLocales });
      if (get().activeUiLocale === loaded.meta.code) {
        syncTrayMenuForCatalog(nextLocales, loaded.meta.code);
      }
    });
  };

  // If the user's persisted locale is one of the 18 lazy locales, hydrate it immediately
  if (isLazyStubLocale(initial.locales[initial.activeCode])) {
    void loadBundledLocaleByCode(initial.activeCode).then((loaded) => {
      if (!loaded) return;
      const cur = get().uiLocales[loaded.meta.code];
      if (!isLazyStubLocale(cur)) return;
      const nextLocales = { ...get().uiLocales, [loaded.meta.code]: loaded };
      set({ uiLocales: nextLocales });
      if (get().activeUiLocale === loaded.meta.code) {
        syncTrayMenuForCatalog(nextLocales, loaded.meta.code);
      }
    });
  }

  return {
    activeUiLocale: initial.activeCode,
    uiDirectionPreference: initial.dirPreference,
    resolvedUiDirection: initial.resolvedDir,
    uiLocales: initial.locales,
    uiCoverageMap: initial.coverage,
    uiI18nSynced: false,

    setActiveUiLocale: (code) => {
      const state = get();
      const target = state.uiLocales[code];
      if (!target) return;
      writeStoredActiveLocale(code);
      const resolvedUiDirection = applyDocumentLocaleAttributes(
        code,
        target.meta.direction,
        state.uiDirectionPreference
      );
      set({ activeUiLocale: code, resolvedUiDirection });
      hydrateLocaleChunkIfNeeded(code);
      syncTrayMenuForCatalog(get().uiLocales, code);
    },

    setUiDirectionPreference: (preference) => {
      const safePref = normalizeDirectionPreference(preference);
      const state = get();
      const activeLocale = state.uiLocales[state.activeUiLocale];
      writeStoredDirectionPreference(safePref);
      const resolvedUiDirection = applyDocumentLocaleAttributes(
        state.activeUiLocale,
        activeLocale?.meta.direction,
        safePref
      );
      set({ uiDirectionPreference: safePref, resolvedUiDirection });
    },

    syncDirectionFromStorage: () => {
      const state = get();
      const storedCode = readStoredActiveLocale();
      const nextCode = state.uiLocales[storedCode] ? storedCode : state.activeUiLocale;
      const nextPref = readStoredDirectionPreference();
      const nextResolved = applyDocumentLocaleAttributes(
        nextCode,
        state.uiLocales[nextCode]?.meta.direction,
        nextPref
      );
      if (
        nextCode !== state.activeUiLocale ||
        nextPref !== state.uiDirectionPreference ||
        nextResolved !== state.resolvedUiDirection
      ) {
        set({
          activeUiLocale: nextCode,
          uiDirectionPreference: nextPref,
          resolvedUiDirection: nextResolved,
        });
      }
      hydrateLocaleChunkIfNeeded(nextCode);
    },

    updateUiLocaleKey: (code, key, value) => {
      const state = get();
      const existing = state.uiLocales[code];
      if (!existing) return;

      const nextMessages: Record<string, string> = { ...existing.messages };
      if (value === "") {
        nextMessages[key] = "";
      } else {
        nextMessages[key] = value;
      }

      const nextRaw = serializeTomlLocale(existing.meta, nextMessages);
      const updatedAt = Date.now();
      const updatedLocale: ParsedTomlLocale = {
        ...existing,
        messages: nextMessages,
        rawToml: nextRaw,
        isModified: true,
        updatedAt,
      };

      const nextLocales = { ...state.uiLocales, [code]: updatedLocale };
      const overrides = readStoredOverrides();
      overrides[code] = {
        rawToml: nextRaw,
        isBuiltIn: existing.isBuiltIn,
        updatedAt,
      };
      writeStoredOverrides(overrides);
      void persistLocaleToServer(code, nextRaw);

      set({
        uiLocales: nextLocales,
        uiCoverageMap: buildCoverageMap(nextLocales),
      });
      if (get().activeUiLocale === code) {
        syncTrayMenuForCatalog(nextLocales, code);
      }
    },

    saveRawTomlLocale: async (code, rawToml) => {
      const existing = get().uiLocales[code];
      const isBuiltIn = isBuiltInLocaleCode(code);
      const parsed = parseTomlLocale(rawToml, {
        fallbackCode: code,
        isBuiltIn,
        isModified: true,
        updatedAt: Date.now(),
      });

      const targetCode = parsed.meta.code;
      const updatedAt = Date.now();
      const finalLocale: ParsedTomlLocale = {
        ...parsed,
        isBuiltIn: isBuiltInLocaleCode(targetCode),
        isModified: true,
        updatedAt,
      };

      const nextLocales = {
        ...get().uiLocales,
        [targetCode]: finalLocale,
      };

      const overrides = readStoredOverrides();
      overrides[targetCode] = {
        rawToml,
        isBuiltIn: finalLocale.isBuiltIn,
        updatedAt,
      };
      writeStoredOverrides(overrides);

      let nextResolvedDir = get().resolvedUiDirection;
      if (get().activeUiLocale === targetCode) {
        nextResolvedDir = applyDocumentLocaleAttributes(
          targetCode,
          finalLocale.meta.direction,
          get().uiDirectionPreference
        );
      }

      set({
        uiLocales: nextLocales,
        uiCoverageMap: buildCoverageMap(nextLocales),
        resolvedUiDirection: nextResolvedDir,
      });
      if (get().activeUiLocale === targetCode) {
        syncTrayMenuForCatalog(nextLocales, targetCode);
      }

      await persistLocaleToServer(targetCode, rawToml);
      return existing ? finalLocale : finalLocale;
    },

    createCustomUiLocale: async (metaInput) => {
      const code = metaInput.code.trim();
      if (!isValidLocaleCode(code)) {
        throw new Error(
          translateNow(
            "ui_errors.i18n_invalid_locale_code",
            { code },
            `Código de idioma inválido "${code}". Use formato BCP-47 como "eo", "pt-PT" ou "fr-CA".`
          )
        );
      }
      if (get().uiLocales[code]) {
        throw new Error(
          translateNow(
            "ui_errors.i18n_duplicate_locale_code",
            { code },
            `O idioma "${code}" já existe no catálogo.`
          )
        );
      }

      const meta: LocaleMeta = {
        code,
        name: metaInput.name.trim() || code,
        nativeName: metaInput.nativeName.trim() || metaInput.name.trim() || code,
        direction: metaInput.direction,
        version: "1.0.0",
        authors: [metaInput.author?.trim() || "Hibi User"],
        ...(metaInput.region?.trim() ? { region: metaInput.region.trim() } : {}),
      };

      const rawToml = serializeTomlLocale(meta, {});
      const updatedAt = Date.now();
      const created: ParsedTomlLocale = {
        meta,
        messages: {},
        rawToml,
        isBuiltIn: false,
        isModified: true,
        updatedAt,
      };

      const nextLocales = { ...get().uiLocales, [code]: created };
      const overrides = readStoredOverrides();
      overrides[code] = {
        rawToml,
        isBuiltIn: false,
        updatedAt,
      };
      writeStoredOverrides(overrides);

      set({
        uiLocales: nextLocales,
        uiCoverageMap: buildCoverageMap(nextLocales),
      });

      await persistLocaleToServer(code, rawToml);
      return created;
    },

    resetUiLocaleToDefault: async (code) => {
      const builtIn = isBuiltInLocaleCode(code) ? await loadBundledLocaleByCode(code) : null;
      const overrides = readStoredOverrides();
      delete overrides[code];
      writeStoredOverrides(overrides);

      const nextLocales = { ...get().uiLocales };
      if (builtIn) {
        nextLocales[code] = builtIn;
      } else {
        delete nextLocales[code];
      }

      const nextActive =
        !builtIn && get().activeUiLocale === code
          ? DEFAULT_REFERENCE_LOCALE
          : get().activeUiLocale;

      if (nextActive !== get().activeUiLocale) {
        writeStoredActiveLocale(nextActive);
      }
      const nextResolvedDir = applyDocumentLocaleAttributes(
        nextActive,
        nextLocales[nextActive]?.meta.direction,
        get().uiDirectionPreference
      );

      set({
        activeUiLocale: nextActive,
        resolvedUiDirection: nextResolvedDir,
        uiLocales: nextLocales,
        uiCoverageMap: buildCoverageMap(nextLocales),
      });
      syncTrayMenuForCatalog(nextLocales, nextActive);

      await deleteLocaleOverrideOnServer(code);
    },

    syncUiLocalesFromServer: async () => {
      if (get().uiI18nSynced) return;
      set({ uiI18nSynced: true });

      const allBuiltIn = await loadAllBundledTomlLocales();
      const currentLocales: Record<string, ParsedTomlLocale> = { ...allBuiltIn };
      for (const [code, existing] of Object.entries(get().uiLocales)) {
        if (existing.isModified || !existing.isBuiltIn) {
          currentLocales[code] = existing;
        }
      }

      try {
        const payload = await invoke<unknown>("list_i18n_locales");
        const localesList = normalizeI18nLocalesPayload(payload);
        const localOverrides = readStoredOverrides();

        for (const item of localesList) {
          if (!item || typeof item.rawToml !== "string" || !isValidLocaleCode(item.code)) {
            continue;
          }
          const localEntry = localOverrides[item.code];
          const serverUpdated = item.updatedAt ?? 0;
          if (item.isModified && (!localEntry || serverUpdated > localEntry.updatedAt)) {
            try {
              const parsed = parseTomlLocale(item.rawToml, {
                fallbackCode: item.code,
                isBuiltIn: isBuiltInLocaleCode(item.code),
                isModified: true,
                updatedAt: serverUpdated || Date.now(),
              });
              currentLocales[parsed.meta.code] = parsed;
            } catch {
              // skip invalid server entry
            }
          }
        }
      } catch {
        // stay gracefully on bundled + localStorage state
      }

      set({
        uiLocales: currentLocales,
        uiCoverageMap: buildCoverageMap(currentLocales),
      });
      syncTrayMenuForCatalog(currentLocales, get().activeUiLocale);
    },
  };
};
