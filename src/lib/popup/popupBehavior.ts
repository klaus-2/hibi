import type { AppearanceOptions, Options, TranslationOutput } from "@/types/hibi";

export interface PopupTargetLangInput {
  queryToLang?: number | null;
  optionsLanguageTo?: number | null;
  fallbackLang?: number;
}

export interface PopupSourceLangInput {
  queryFromLang?: number | null;
  optionsLanguageFrom?: number | null;
}

export interface PopupDirectionInput {
  reverse?: boolean;
  queryFromLang?: number | null;
  queryToLang?: number | null;
  optionsLanguageFrom?: number | null;
  optionsLanguageTo?: number | null;
  languagePairs?: readonly [number, number][] | null;
  fallbackLang?: number;
}

export interface PopupResolvedDirection {
  fromLang: number;
  toLang: number;
  reversed: boolean;
}

export interface PopupHistoryPayload {
  source: string;
  serviceId: number;
  fromLang: number;
  toLang: number;
  translation: string;
  favorite: null;
}

export interface BuildPopupHistoryInput {
  sourceText: string;
  result: Pick<TranslationOutput, "translation" | "error" | "source_language" | "target_language">;
  serviceId: number;
  fromLang: number;
  toLang: number;
  enableHistory?: boolean;
}

const DEFAULT_FALLBACK_TARGET_LANG = 44;
const ENGLISH_LANG_ID = 17;

export function parsePositiveLangParam(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

export function parseBooleanQueryFlag(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function resolvePopupTargetLanguage(input: PopupTargetLangInput): number {
  const { queryToLang, optionsLanguageTo, fallbackLang = DEFAULT_FALLBACK_TARGET_LANG } = input;

  if (typeof queryToLang === "number" && Number.isInteger(queryToLang) && queryToLang > 1) {
    return queryToLang;
  }
  if (
    typeof optionsLanguageTo === "number" &&
    Number.isInteger(optionsLanguageTo) &&
    optionsLanguageTo > 1
  ) {
    return optionsLanguageTo;
  }
  if (Number.isInteger(fallbackLang) && fallbackLang > 1) {
    return fallbackLang;
  }
  return DEFAULT_FALLBACK_TARGET_LANG;
}

export function resolvePopupSourceLanguage(input: PopupSourceLangInput): number {
  const { queryFromLang, optionsLanguageFrom } = input;

  if (typeof queryFromLang === "number" && Number.isInteger(queryFromLang) && queryFromLang >= 1) {
    return queryFromLang;
  }
  if (
    typeof optionsLanguageFrom === "number" &&
    Number.isInteger(optionsLanguageFrom) &&
    optionsLanguageFrom >= 1
  ) {
    return optionsLanguageFrom;
  }
  return 1;
}

function resolveReverseFallbackTarget(
  normalTo: number,
  languagePairs?: readonly [number, number][] | null,
  fallbackLang?: number
): number {
  if (Array.isArray(languagePairs)) {
    for (const [fromId, toId] of languagePairs) {
      if (fromId === normalTo && Number.isInteger(toId) && toId > 1 && toId !== normalTo) {
        return toId;
      }
    }
    for (const [fromId, toId] of languagePairs) {
      if (toId === normalTo && Number.isInteger(fromId) && fromId > 1 && fromId !== normalTo) {
        return fromId;
      }
    }
  }
  if (normalTo !== ENGLISH_LANG_ID) {
    return ENGLISH_LANG_ID;
  }
  if (
    typeof fallbackLang === "number" &&
    Number.isInteger(fallbackLang) &&
    fallbackLang > 1 &&
    fallbackLang !== normalTo
  ) {
    return fallbackLang;
  }
  return DEFAULT_FALLBACK_TARGET_LANG;
}

/**
 * Computes effective (fromLang, toLang) for the popup window.
 *
 * - Normal mode (`reverse = false`): uses explicit query params if provided,
 *   otherwise `(optionsLanguageFrom || Auto, optionsLanguageTo || fallback)`.
 * - Reversed mode (`reverse = true`):
 *   - If explicit query params were already computed by the caller (e.g. Rust backend),
 *     respects them directly.
 *   - Otherwise swaps `optionsLanguageFrom -> optionsLanguageTo` into
 *     `optionsLanguageTo -> optionsLanguageFrom`.
 *   - When `optionsLanguageFrom` is Auto-Detect (`1`) or equals `optionsLanguageTo`,
 *     picks the paired language from `languagePairs` (or English `17` when target != English,
 *     else fallback/Portuguese `44`).
 */
export function resolvePopupLanguagesForMode(
  input: PopupDirectionInput
): PopupResolvedDirection {
  const reversed = Boolean(input.reverse);
  const normalFrom = resolvePopupSourceLanguage({
    queryFromLang: null,
    optionsLanguageFrom: input.optionsLanguageFrom,
  });
  const normalTo = resolvePopupTargetLanguage({
    queryToLang: null,
    optionsLanguageTo: input.optionsLanguageTo,
    fallbackLang: input.fallbackLang,
  });

  if (!reversed) {
    return {
      fromLang: resolvePopupSourceLanguage({
        queryFromLang: input.queryFromLang,
        optionsLanguageFrom: input.optionsLanguageFrom,
      }),
      toLang: resolvePopupTargetLanguage({
        queryToLang: input.queryToLang,
        optionsLanguageTo: input.optionsLanguageTo,
        fallbackLang: input.fallbackLang,
      }),
      reversed: false,
    };
  }

  const hasExplicitQueryTo =
    typeof input.queryToLang === "number" &&
    Number.isInteger(input.queryToLang) &&
    input.queryToLang > 1;
  const hasExplicitQueryFrom =
    typeof input.queryFromLang === "number" &&
    Number.isInteger(input.queryFromLang) &&
    input.queryFromLang >= 1;

  const computedTo =
    normalFrom > 1 && normalFrom !== normalTo
      ? normalFrom
      : resolveReverseFallbackTarget(normalTo, input.languagePairs, input.fallbackLang);

  return {
    fromLang: hasExplicitQueryFrom ? (input.queryFromLang as number) : normalTo,
    toLang: hasExplicitQueryTo ? (input.queryToLang as number) : computedTo,
    reversed: true,
  };
}

export function resolvePopupAutoHideMs(
  appearance?: Pick<AppearanceOptions, "PopupTimeout" | "PopupAutoHideEnabled"> | null
): number {
  if (!appearance) return 0;
  if (appearance.PopupAutoHideEnabled !== true) return 0;
  const sec = Number(appearance.PopupTimeout ?? 0);
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.round(sec * 1000);
}

export function getEffectivePopupTimeoutSeconds(
  appearance?: Pick<AppearanceOptions, "PopupTimeout" | "PopupAutoHideEnabled"> | null
): number {
  const ms = resolvePopupAutoHideMs(appearance);
  return ms > 0 ? Math.round(ms / 1000) : 0;
}

export function buildPopupHistoryItem(
  input: BuildPopupHistoryInput
): PopupHistoryPayload | null {
  if (input.enableHistory === false) return null;

  const source = input.sourceText.trim();
  const translation = (input.result.translation ?? "").trim();
  if (!source || !translation) return null;
  if (input.result.error && input.result.error.trim().length > 0) return null;

  const effectiveFrom =
    typeof input.result.source_language === "number" && input.result.source_language > 1
      ? input.result.source_language
      : input.fromLang >= 1
        ? input.fromLang
        : 1;

  const effectiveTo =
    typeof input.result.target_language === "number" && input.result.target_language > 1
      ? input.result.target_language
      : input.toLang > 1
        ? input.toLang
        : DEFAULT_FALLBACK_TARGET_LANG;

  return {
    source,
    serviceId: input.serviceId,
    fromLang: effectiveFrom,
    toLang: effectiveTo,
    translation,
    favorite: null,
  };
}

export function withUpdatedTargetLanguage(options: Options, targetLangId: number): Options {
  return {
    ...options,
    General: {
      ...options.General,
      LanguageTo: targetLangId,
    },
  };
}
