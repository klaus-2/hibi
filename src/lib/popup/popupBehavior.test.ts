import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPopupHistoryItem,
  getEffectivePopupTimeoutSeconds,
  parseBooleanQueryFlag,
  parsePositiveLangParam,
  resolvePopupAutoHideMs,
  resolvePopupLanguagesForMode,
  resolvePopupSourceLanguage,
  resolvePopupTargetLanguage,
  resolvePopupToneAiServiceId,
  togglePopupDirection,
  withUpdatedTargetLanguage,
} from "./popupBehavior";
import type { AiServiceConfig } from "@/types/ai";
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

test("parseBooleanQueryFlag parses reverse query flags safely", () => {
  assert.equal(parseBooleanQueryFlag("1"), true);
  assert.equal(parseBooleanQueryFlag("true"), true);
  assert.equal(parseBooleanQueryFlag("TRUE"), true);
  assert.equal(parseBooleanQueryFlag("yes"), true);
  assert.equal(parseBooleanQueryFlag("0"), false);
  assert.equal(parseBooleanQueryFlag("false"), false);
  assert.equal(parseBooleanQueryFlag(""), false);
  assert.equal(parseBooleanQueryFlag(null), false);
});

test("resolvePopupLanguagesForMode swaps explicit from -> to direction when reverse is enabled", () => {
  assert.deepEqual(
    resolvePopupLanguagesForMode({
      reverse: false,
      optionsLanguageFrom: 17, // EN
      optionsLanguageTo: 44, // PT
    }),
    { fromLang: 17, toLang: 44, reversed: false }
  );

  assert.deepEqual(
    resolvePopupLanguagesForMode({
      reverse: true,
      optionsLanguageFrom: 17, // EN
      optionsLanguageTo: 44, // PT
    }),
    { fromLang: 44, toLang: 17, reversed: true }
  );

  assert.deepEqual(
    resolvePopupLanguagesForMode({
      reverse: true,
      optionsLanguageFrom: 23, // DE
      optionsLanguageTo: 21, // FR
    }),
    { fromLang: 21, toLang: 23, reversed: true }
  );
});

test("resolvePopupLanguagesForMode resolves smart reverse target when LanguageFrom is Auto-Detect (1)", () => {
  // Default Hibi profile: Auto (1) -> Portuguese (44) => reversed becomes Portuguese (44) -> English (17)
  assert.deepEqual(
    resolvePopupLanguagesForMode({
      reverse: true,
      optionsLanguageFrom: 1,
      optionsLanguageTo: 44,
    }),
    { fromLang: 44, toLang: 17, reversed: true }
  );

  // Uses configured LanguagePairs when available (e.g. Auto -> Spanish with pair [21, 50])
  assert.deepEqual(
    resolvePopupLanguagesForMode({
      reverse: true,
      optionsLanguageFrom: 1,
      optionsLanguageTo: 50,
      languagePairs: [[21, 50]],
    }),
    { fromLang: 50, toLang: 21, reversed: true }
  );

  // When target is already English (17) and no pairs exist, falls back cleanly to non-English target
  assert.deepEqual(
    resolvePopupLanguagesForMode({
      reverse: true,
      optionsLanguageFrom: 1,
      optionsLanguageTo: 17,
      fallbackLang: 44,
    }),
    { fromLang: 17, toLang: 44, reversed: true }
  );

  // Explicit live query params passed by Rust open_popup_at take precedence
  assert.deepEqual(
    resolvePopupLanguagesForMode({
      reverse: true,
      queryFromLang: 44,
      queryToLang: 17,
      optionsLanguageFrom: 1,
      optionsLanguageTo: 50,
    }),
    { fromLang: 44, toLang: 17, reversed: true }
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

test("togglePopupDirection flips back and forth cleanly for both explicit and Auto-Detect profiles", () => {
  // Auto (1) -> PT (44) => flip => PT (44) -> EN (17) => flip back => Auto (1) -> PT (44)
  const flipped = togglePopupDirection({
    currentFromLang: 1,
    currentToLang: 44,
    currentReversed: false,
    optionsLanguageFrom: 1,
    optionsLanguageTo: 44,
  });
  assert.deepEqual(flipped, { fromLang: 44, toLang: 17, reversed: true });

  const restored = togglePopupDirection({
    currentFromLang: flipped.fromLang,
    currentToLang: flipped.toLang,
    currentReversed: flipped.reversed,
    optionsLanguageFrom: 1,
    optionsLanguageTo: 44,
  });
  assert.deepEqual(restored, { fromLang: 1, toLang: 44, reversed: false });

  // Explicit DE (23) -> FR (21) swaps cleanly both ways
  const swapped = togglePopupDirection({
    currentFromLang: 23,
    currentToLang: 21,
    currentReversed: false,
    optionsLanguageFrom: 23,
    optionsLanguageTo: 21,
  });
  assert.deepEqual(swapped, { fromLang: 21, toLang: 23, reversed: true });

  const swappedBack = togglePopupDirection({
    currentFromLang: swapped.fromLang,
    currentToLang: swapped.toLang,
    currentReversed: swapped.reversed,
    optionsLanguageFrom: 23,
    optionsLanguageTo: 21,
  });
  assert.deepEqual(swappedBack, { fromLang: 23, toLang: 21, reversed: false });
});

test("resolvePopupToneAiServiceId prefers active LLM engine, falls back to first enabled LLM, or null when offline", () => {
  const baseAi: Omit<AiServiceConfig, "id" | "numericId" | "name" | "provider" | "enabled" | "apiFormat" | "baseUrl" | "model"> = {
    capability: "translation",
    apiKey: "k",
    authMode: "bearer",
    customHeaders: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const aiServices: AiServiceConfig[] = [
    {
      ...baseAi,
      id: "ai-disabled",
      numericId: 10001,
      name: "Disabled LLM",
      provider: "openai",
      enabled: false,
      apiFormat: "openai-chat",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
    },
    {
      ...baseAi,
      id: "ai-gemini",
      numericId: 10002,
      name: "Gemini",
      provider: "google",
      enabled: true,
      apiFormat: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      model: "gemini-2.5-flash",
    },
    {
      ...baseAi,
      id: "ai-claude",
      numericId: 10003,
      name: "Claude",
      provider: "anthropic",
      enabled: true,
      apiFormat: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet",
    },
  ];
  const translators = [
    { id: 1, is_ai: false },
    { id: 10003, is_ai: true, ai_service_id: "ai-claude" },
  ];

  // Active engine is Claude -> picks Claude
  assert.equal(
    resolvePopupToneAiServiceId({ activeServiceId: 10003, translators, aiServices }),
    "ai-claude"
  );

  // Active engine is Google (non-AI) -> picks first enabled LLM (Gemini)
  assert.equal(
    resolvePopupToneAiServiceId({ activeServiceId: 1, translators, aiServices }),
    "ai-gemini"
  );

  // No enabled AI services -> null (uses local offline rewrite fallback)
  assert.equal(
    resolvePopupToneAiServiceId({ activeServiceId: 1, translators, aiServices: [aiServices[0]] }),
    null
  );
});
