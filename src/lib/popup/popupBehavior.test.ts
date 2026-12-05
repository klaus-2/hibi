import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPopupHistoryItem,
  getEffectivePopupTimeoutSeconds,
  parsePositiveLangParam,
  resolvePopupAutoHideMs,
  resolvePopupSourceLanguage,
  resolvePopupTargetLanguage,
  withUpdatedTargetLanguage,
} from "./popupBehavior";
import type { Options } from "@/types/hibi";

test("resolvePopupTargetLanguage uses main app options.General.LanguageTo instead of reverting to English (17)", () => {
  assert.equal(
    resolvePopupTargetLanguage({
      queryToLang: null,
      optionsLanguageTo: 44, // Portuguese
    }),
    44
  );

  assert.equal(
    resolvePopupTargetLanguage({
      queryToLang: null,
      optionsLanguageTo: 50, // Spanish
    }),
    50
  );
});

test("resolvePopupTargetLanguage prefers explicit live query parameter from Ctrl+Q trigger over stale store", () => {
  assert.equal(
    resolvePopupTargetLanguage({
      queryToLang: 21, // French passed live by Rust open_popup_at
      optionsLanguageTo: 17, // Stale cache
    }),
    21
  );
});

test("resolvePopupTargetLanguage ignores invalid or auto (1) target IDs and falls back cleanly", () => {
  assert.equal(
    resolvePopupTargetLanguage({
      queryToLang: 1,
      optionsLanguageTo: 0,
      fallbackLang: 44,
    }),
    44
  );
});

test("parsePositiveLangParam and resolvePopupSourceLanguage parse valid IDs safely", () => {
  assert.equal(parsePositiveLangParam("44"), 44);
  assert.equal(parsePositiveLangParam("0"), null);
  assert.equal(parsePositiveLangParam("-3"), null);
  assert.equal(parsePositiveLangParam("abc"), null);
  assert.equal(parsePositiveLangParam(null), null);

  assert.equal(
    resolvePopupSourceLanguage({ queryFromLang: 17, optionsLanguageFrom: 1 }),
    17
  );
  assert.equal(
    resolvePopupSourceLanguage({ queryFromLang: null, optionsLanguageFrom: 44 }),
    44
  );
  assert.equal(
    resolvePopupSourceLanguage({ queryFromLang: null, optionsLanguageFrom: null }),
    1
  );
});

test("resolvePopupAutoHideMs disables auto-close by default AND for legacy PopupTimeout=5 profiles", () => {
  // Fresh default
  assert.equal(
    resolvePopupAutoHideMs({ PopupTimeout: 0, PopupAutoHideEnabled: false }),
    0
  );
  // Legacy persisted Options.json without PopupAutoHideEnabled flag
  assert.equal(resolvePopupAutoHideMs({ PopupTimeout: 5 }), 0);
  assert.equal(getEffectivePopupTimeoutSeconds({ PopupTimeout: 5 }), 0);

  // Explicit user opt-in in Settings
  assert.equal(
    resolvePopupAutoHideMs({ PopupTimeout: 10, PopupAutoHideEnabled: true }),
    10_000
  );
  assert.equal(
    getEffectivePopupTimeoutSeconds({ PopupTimeout: 10, PopupAutoHideEnabled: true }),
    10
  );

  // Explicit opt-in with 0 seconds still stays disabled
  assert.equal(
    resolvePopupAutoHideMs({ PopupTimeout: 0, PopupAutoHideEnabled: true }),
    0
  );
});

test("buildPopupHistoryItem creates valid payload for successful Ctrl+Q translations", () => {
  const item = buildPopupHistoryItem({
    sourceText: "  hello world  ",
    result: {
      translation: "olá mundo",
      error: null,
      source_language: 17,
      target_language: 44,
    },
    serviceId: 1,
    fromLang: 1,
    toLang: 44,
    enableHistory: true,
  });

  assert.deepEqual(item, {
    source: "hello world",
    serviceId: 1,
    fromLang: 17,
    toLang: 44,
    translation: "olá mundo",
    favorite: null,
  });
});

test("buildPopupHistoryItem skips recording when history is disabled, empty, or errored", () => {
  assert.equal(
    buildPopupHistoryItem({
      sourceText: "hello",
      result: { translation: "olá", error: null, source_language: 17, target_language: 44 },
      serviceId: 1,
      fromLang: 1,
      toLang: 44,
      enableHistory: false,
    }),
    null
  );

  assert.equal(
    buildPopupHistoryItem({
      sourceText: "hello",
      result: { translation: "", error: "Timeout", source_language: 17, target_language: 44 },
      serviceId: 1,
      fromLang: 1,
      toLang: 44,
      enableHistory: true,
    }),
    null
  );

  assert.equal(
    buildPopupHistoryItem({
      sourceText: "   ",
      result: { translation: "olá", error: null, source_language: 17, target_language: 44 },
      serviceId: 1,
      fromLang: 1,
      toLang: 44,
      enableHistory: true,
    }),
    null
  );
});

test("withUpdatedTargetLanguage immutably updates General.LanguageTo", () => {
  const base = {
    General: { LanguageFrom: 1, LanguageTo: 17, EnableHistory: true },
  } as unknown as Options;

  const updated = withUpdatedTargetLanguage(base, 44);
  assert.equal(updated.General.LanguageTo, 44);
  assert.equal(base.General.LanguageTo, 17);
  assert.equal(updated.General.EnableHistory, true);
});
