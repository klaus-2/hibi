import { useCallback } from "react";
import { useHibiStore } from "@/store/useHibiStore";
import { registerActiveTranslator, translateFromCatalog } from "./i18nEngine";
import type { I18nParams } from "./i18nTypes";

/**
 * Non-React helper for translating keys from store actions or utility handlers.
 */
export function translateNow(
  key: string,
  params?: I18nParams,
  fallbackText?: string
): string {
  const state = useHibiStore.getState();
  return translateFromCatalog(
    state.uiLocales,
    state.activeUiLocale,
    key,
    params,
    fallbackText
  );
}

registerActiveTranslator(
  translateNow,
  () => useHibiStore.getState().activeUiLocale
);


/**
 * Primary React hook for Hibi's custom TOML i18n framework.
 * Re-renders immediately when active language or live key edits change.
 */
export function useI18n() {
  const activeUiLocale = useHibiStore((s) => s.activeUiLocale);
  const resolvedUiDirection = useHibiStore((s) => s.resolvedUiDirection);
  const uiDirectionPreference = useHibiStore((s) => s.uiDirectionPreference);
  const uiLocales = useHibiStore((s) => s.uiLocales);
  const uiCoverageMap = useHibiStore((s) => s.uiCoverageMap);
  const setActiveUiLocale = useHibiStore((s) => s.setActiveUiLocale);
  const setUiDirectionPreference = useHibiStore((s) => s.setUiDirectionPreference);

  const activeLocale = uiLocales[activeUiLocale];
  const dir = resolvedUiDirection;
  const coverage = uiCoverageMap[activeUiLocale];

  const t = useCallback(
    (key: string, params?: I18nParams, fallbackText?: string): string =>
      translateFromCatalog(uiLocales, activeUiLocale, key, params, fallbackText),
    [uiLocales, activeUiLocale]
  );

  const formatNumber = useCallback(
    (value: number, options?: Intl.NumberFormatOptions): string => {
      try {
        return new Intl.NumberFormat(activeUiLocale, options).format(value);
      } catch {
        return String(value);
      }
    },
    [activeUiLocale]
  );

  const formatPercent = useCallback(
    (percentValue: number): string => {
      try {
        return new Intl.NumberFormat(activeUiLocale, {
          style: "percent",
          maximumFractionDigits: 1,
        }).format(percentValue / 100);
      } catch {
        return `${percentValue}%`;
      }
    },
    [activeUiLocale]
  );

  return {
    t,
    locale: activeUiLocale,
    dir,
    isRtl: dir === "rtl",
    directionPreference: uiDirectionPreference,
    setDirectionPreference: setUiDirectionPreference,
    meta: activeLocale?.meta,
    coverage,
    setLocale: setActiveUiLocale,
    formatNumber,
    formatPercent,
  };
}

