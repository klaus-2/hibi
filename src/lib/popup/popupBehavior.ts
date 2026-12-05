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

export function parsePositiveLangParam(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) return null;
  return parsed;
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
