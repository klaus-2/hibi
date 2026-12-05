import test from "node:test";
import assert from "node:assert/strict";
import {
  RECOMMENDED_ROUTE_PRESETS,
  SOURCE_LANG_ROUTING_STORAGE_KEY,
  detectSourceLanguageCode,
  findPreferredServiceForPreset,
  langCodesMatch,
  loadStoredSourceLanguageRouting,
  normalizeLangCode,
  resolveActiveSourceLanguageRouting,
  resolveEngineForSourceLanguage,
  upsertSourceLanguageRule,
  type SourceLanguageRoutingConfig,
} from "./sourceLangRouting";
import type { LanguageInfo, ServiceMeta } from "@/types/hibi";

const LANGUAGES: LanguageInfo[] = [
  { id: 1, name: "Auto", code: "auto" },
  { id: 11, name: "Chinese (Simplified)", code: "cmn-Hans-CN" },
  { id: 12, name: "Chinese (Traditional)", code: "cmn-Hant-TW" },
  { id: 17, name: "English", code: "en" },
  { id: 24, name: "German", code: "de" },
  { id: 34, name: "Japanese", code: "ja" },
  { id: 37, name: "Korean", code: "ko" },
  { id: 44, name: "Portuguese", code: "pt" },
  { id: 52, name: "Spanish", code: "es" },
];

const SERVICES: ServiceMeta[] = [
  { id: 1, folder_name: "Google Translate", name: "Google Translate", info: "", capabilities: 1, icon_data_url: null, supported_languages: [], is_ai: false },
  { id: 4, folder_name: "DeepL", name: "DeepL", info: "", capabilities: 1, icon_data_url: null, supported_languages: [], is_ai: false },
  { id: 9, folder_name: "Naver", name: "Naver Papago", info: "", capabilities: 1, icon_data_url: null, supported_languages: [], is_ai: false },
];

test("sourceLangRouting — detects Korean, Japanese, Chinese, German, French, and explicit languages accurately", () => {
  assert.equal(
    detectSourceLanguageCode("안녕하세요, 오늘 회의 일정 확인 부탁드립니다.", 1, LANGUAGES).code,
    "ko"
  );
  assert.equal(
    detectSourceLanguageCode("こんにちは、最新のリリースノートを確認してください。", 1, LANGUAGES).code,
    "ja"
  );
  assert.equal(
    detectSourceLanguageCode("你好，请确认今天的翻译任务。", 1, LANGUAGES).code,
    "zh-CN"
  );
  assert.equal(
    detectSourceLanguageCode("好", 1, LANGUAGES).code,
    "zh-CN"
  );
  assert.equal(
    detectSourceLanguageCode("Guten Morgen, die Dokumentation ist jetzt vollständig bereit.", 1, LANGUAGES).code,
    "de"
  );
  assert.equal(
    detectSourceLanguageCode("Bonjour, merci pour votre patience aujourd'hui.", 1, LANGUAGES).code,
    "fr"
  );
  assert.equal(
    detectSourceLanguageCode("Xin chào, tài liệu tiếng Việt đã sẵn sàng.", 1, LANGUAGES).code,
    "vi"
  );
  // Explicit source language overrides heuristic detection
  assert.equal(detectSourceLanguageCode("hello", 24, LANGUAGES).code, "de");
  assert.equal(detectSourceLanguageCode("hello", 24, LANGUAGES).confidence, "explicit");
  assert.equal(detectSourceLanguageCode("hello", 11, LANGUAGES).code, "zh-CN");
});

test("sourceLangRouting — sanitizes malformed persisted rules instead of trusting localStorage", () => {
  const store = new Map<string, string>();
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
    },
  });

  try {
    store.set(SOURCE_LANG_ROUTING_STORAGE_KEY, "{not json");
    assert.equal(loadStoredSourceLanguageRouting(), null);

    store.set(SOURCE_LANG_ROUTING_STORAGE_KEY, JSON.stringify({ rules: "x" }));
    assert.deepEqual(loadStoredSourceLanguageRouting()?.rules, []);

    store.set(
      SOURCE_LANG_ROUTING_STORAGE_KEY,
      JSON.stringify({ rules: [{ sourceLangCode: "ko", serviceId: "9", enabled: true }] })
    );
    assert.deepEqual(loadStoredSourceLanguageRouting()?.rules, []);

    store.set(
      SOURCE_LANG_ROUTING_STORAGE_KEY,
      JSON.stringify({ rules: [{ sourceLangCode: "   ", serviceId: 9, enabled: true }] })
    );
    assert.deepEqual(loadStoredSourceLanguageRouting()?.rules, []);

    store.set(
      SOURCE_LANG_ROUTING_STORAGE_KEY,
      JSON.stringify({ rules: [{ sourceLangCode: "ko", serviceId: 9, enabled: true }] })
    );
    assert.equal(loadStoredSourceLanguageRouting()?.rules.length, 1);
  } finally {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
    }
  }
});

test("sourceLangRouting — normalizes cmn-Hans-CN/cmn-Hant-TW aliases and resolves freshest cross-window config", () => {
  assert.equal(normalizeLangCode("cmn-Hans-CN"), "zh-CN");
  assert.equal(normalizeLangCode("cmn-Hant-TW"), "zh-TW");
  assert.equal(langCodesMatch("cmn-Hans-CN", "zh-CN"), true);
  assert.equal(langCodesMatch("zh-CN", "zh-TW"), false);
  assert.equal(langCodesMatch("zh", "zh-CN"), true);

  const stalePopupOpt: SourceLanguageRoutingConfig = {
    enabled: true,
    applyInMain: true,
    applyInPopup: true,
    rules: [{ id: "old", sourceLangCode: "de", serviceId: 4, enabled: true }],
    updatedAt: 1000,
  };
  const freshStoredDeleted: SourceLanguageRoutingConfig = {
    enabled: true,
    applyInMain: true,
    applyInPopup: true,
    rules: [],
    updatedAt: 2000,
  };
  const resolved = resolveActiveSourceLanguageRouting(stalePopupOpt, freshStoredDeleted);
  assert.equal(resolved.rules.length, 0);
});

test("sourceLangRouting — routes Korean -> Papago and German -> DeepL in both Main and Popup surfaces", () => {
  const config: SourceLanguageRoutingConfig = {
    enabled: true,
    applyInMain: true,
    applyInPopup: true,
    rules: [
      { id: "r1", sourceLangCode: "ko", serviceId: 9, enabled: true },
      { id: "r2", sourceLangCode: "de", serviceId: 4, enabled: true },
    ],
  };

  const koPopup = resolveEngineForSourceLanguage({
    text: "안녕하세요, 번역 테스트입니다.",
    explicitFromLangId: 1,
    languages: LANGUAGES,
    availableTranslators: SERVICES,
    config,
    surface: "popup",
    fallbackServiceId: 1,
  });
  assert.equal(koPopup.serviceId, 9);
  assert.equal(koPopup.detectedLangCode, "ko");
  assert.equal(koPopup.overridden, true);

  const deMain = resolveEngineForSourceLanguage({
    text: "Das Dokument ist für die Veröffentlichung bereit.",
    explicitFromLangId: 1,
    languages: LANGUAGES,
    availableTranslators: SERVICES,
    config,
    surface: "main",
    fallbackServiceId: 1,
  });
  assert.equal(deMain.serviceId, 4);
  assert.equal(deMain.detectedLangCode, "de");
  assert.equal(deMain.overridden, true);

  // Respects applyInPopup = false
  const disabledPopup = resolveEngineForSourceLanguage({
    text: "안녕하세요",
    explicitFromLangId: 1,
    languages: LANGUAGES,
    availableTranslators: SERVICES,
    config: { ...config, applyInPopup: false },
    surface: "popup",
    fallbackServiceId: 1,
  });
  assert.equal(disabledPopup.serviceId, 1);
  assert.equal(disabledPopup.overridden, false);

  // Falls back safely when target engine is disabled/unavailable
  const missingSvc = resolveEngineForSourceLanguage({
    text: "안녕하세요",
    explicitFromLangId: 1,
    languages: LANGUAGES,
    availableTranslators: [SERVICES[0]],
    config,
    surface: "popup",
    fallbackServiceId: 1,
  });
  assert.equal(missingSvc.serviceId, 1);
  assert.equal(missingSvc.overridden, false);
});

test("sourceLangRouting — deduplicates upserted rules and resolves preset services cleanly", () => {
  let rules = upsertSourceLanguageRule([], "ko", 9);
  rules = upsertSourceLanguageRule(rules, "KO", 4);
  assert.equal(rules.length, 1);
  assert.equal(rules[0].serviceId, 4);

  const koPreset = RECOMMENDED_ROUTE_PRESETS.find((p) => p.id === "ko-papago");
  assert.ok(koPreset);
  const found = findPreferredServiceForPreset(koPreset, SERVICES);
  assert.equal(found?.id, 9);
});
