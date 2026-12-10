import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AI_SERVICE_ID_BASE,
  DEFAULT_AI_SERVICES_CONFIG,
  type AiServiceConfig,
  type AiServicesConfig,
} from "@/types/ai";
import {
  CAP_DICTIONARY,
  CAP_TRANSLATE,
  DEFAULT_HIBI_THEME,
  type Options,
  type ServiceMeta,
} from "@/types/hibi";
import {
  aiServicesToServiceMetas,
  allocateAiNumericId,
  buildUnifiedOrderedServiceIds,
  deleteAiServiceInOptions,
  exportAiServicesJson,
  importAiServicesJson,
  isExclusiveCapability,
  isValidHttpUrl,
  moveServiceToIndex,
  normalizeAiServicesConfig,
  partitionDockServices,
  reorderServiceInOrder,
  setActiveExclusiveService,
  toggleAiServiceInOptions,
  upsertAiServiceInOptions,
  validateAiService,
} from "@/lib/aiRouting";

function makeOptions(ai?: Partial<AiServicesConfig>): Options {
  return {
    HibiTheme: DEFAULT_HIBI_THEME,
    Application: {
      SaveHistoryPath: "",
      HistoryFilterFavorites: false,
      OptionsPageIndex: 0,
      HistoryFilter: "",
      OnboardingCompleted: true,
    },
    Exceptions: { Disabled: [], Enabled: [], DisabledMode: true },
    Contents: {
      EditBackTranslation: "",
      SaveOnExit: false,
      EditTranslation: "",
      EditSource: "",
    },
    Advanced: {
      EnableSlowerListening: false,
      OcrApiKey: "",
      LayoutIndicator: 0,
      EnableGuiTranslation: false,
      CopyAction: 0,
      SwitchMouseModeOnTrayClick: false,
      DefaultBrowserId: "",
      EnableMouseModeOnCtrl: false,
      RemoveLineBreaks: false,
      PreferredDomain: "",
    },
    Appearance: {
      EnableWindowStyle: false,
      PopupAutoSize: true,
      ColorFrame: 0,
      PopupPinWhenDragging: false,
      PopupWindowFrameThickness: 1,
      Transparency: 100,
      PopupIcons: 0,
      ColorText: 0,
      PopupAutoFocus: false,
      ThemeName: "Flat Dark",
      PopupAutoPos: true,
      PopupTimeout: 0,
      ColorBack: 0,
    },
    Internet: { Timeout: 30 },
    HotKeys: {
      EnableHotKeys: false,
      HotKeyListenText: 0,
      HotKeyTranslateClipboardInMainWindow: 0,
      HotKeyReplaceSelection: 0,
      HotKeyHistory: 0,
      HotKeySwitchMouseMode: 0,
      HotKeyTextRecognition: 0,
      HotKeyDictionaryClipboard: 0,
      HotKeySpeechInput: 0,
      HotKeyConvertTextLayout: 0,
      HotKeyCopyTranslation: 0,
      HotKeyTranslateClipboardInPopupWindow: 0,
      HotKeyDictionary: 0,
      HotKeyListenTranslation: 0,
      HotKeyTranslateClipboard: 0,
      HotKeyKeyboard: 0,
      HotKeyPopupWindow: 0,
      HotKeyPopupWindowReverse: 0,
      HotKeyMainWindow: 0,
    },
    OfflineDictionaries: [],
    Ocr: { OcrLanguage: 0, SaveImagePath: "" },
    Update: {
      CheckForUpdates: false,
      CheckIntervalMinutes: 60,
      AutoDownload: false,
      AutoRestart: false,
      GithubRepo: "klaus-2/hibi",
      IncludePrereleases: false,
      LastSeenVersion: "1.0.0",
      LastCheckedAt: "",
    },
    DisabledServices: [],
    Proxy: { Password: "", Scheme: 0, Host: "", ProxyType: 0, Username: "", Port: 0 },
    DictionariesOrder: [10, 11],
    DisabledLanguages: [],
    DisabledDictionaries: [],
    Dictionary: { ShowServicesPane: true, DictionaryZoom: 100, DictionaryExactSearch: false },
    LanguagePairs: [],
    General: {
      InstantTranslation: false,
      LanguageDictionary: 1,
      LanguageKeyboard: 1,
      AutoCleanupOfTranslation: false,
      MouseMode: 0,
      ClearHistoryOnExit: false,
      EnableHistory: true,
      ShowServicesPane: true,
      MinimizeToTrayOnMinimize: false,
      WindowMainPlacement: "",
      BackTranslation: false,
      ActiveServices: [1],
      UseSmartDetection: true,
      ShowMiddlePane: true,
      LanguageTo: 2,
      ShowTopPane: true,
      MidSplitterPos: 50,
      LanguageFrom: 0,
      LocaleFoderName: "Portuguese (Brazilian)",
      ReadPhonetically: false,
      FontName: "Inter",
      MainWindowStartupAction: 0,
      ActiveDictionaryServices: [10],
      AlwaysDetectLanguage: true,
      MainWindowShowOnLoad: true,
      MinimizeToTrayOnClose: false,
      ExpandHistoryItems: false,
      MouseModeOn: false,
      SpellChecking: false,
      ClearOnDragDrop: false,
      TextSize: 14,
      StartWithWindows: false,
    },
    ServicesOrder: [1, 2],
    AutoDetection: { LanguageFirst: 1, LanguageSecond: 2, LanguageSpeechRecognition: 1 },
    AiServices: ai
      ? {
          ...DEFAULT_AI_SERVICES_CONFIG,
          ...ai,
        }
      : { ...DEFAULT_AI_SERVICES_CONFIG },
  };
}

function makeService(overrides: Partial<AiServiceConfig> = {}): AiServiceConfig {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id: overrides.id ?? "ai_test_1",
    numericId: overrides.numericId ?? 0,
    name: overrides.name ?? "OpenAI GPT-4o Mini",
    provider: overrides.provider ?? "OpenAI",
    capability: overrides.capability ?? "translation",
    apiFormat: overrides.apiFormat ?? "openai-chat",
    enabled: overrides.enabled ?? true,
    baseUrl: overrides.baseUrl ?? "https://api.openai.com/v1",
    apiKey: overrides.apiKey ?? "sk-test-1234",
    authMode: overrides.authMode ?? "bearer",
    model: overrides.model ?? "gpt-4o-mini",
    customHeaders: overrides.customHeaders ?? [],
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
}

describe("aiRouting — capability exclusivity & normalization", () => {
  it("classifies OCR, STT, and TTS as exclusive, and Translation and Web Search as multi-active", () => {
    assert.equal(isExclusiveCapability("ocr"), true);
    assert.equal(isExclusiveCapability("stt"), true);
    assert.equal(isExclusiveCapability("tts"), true);
    assert.equal(isExclusiveCapability("translation"), false);
    assert.equal(isExclusiveCapability("web_search"), false);
  });

  it("keeps multiple active translation and web_search services while enforcing single active OCR/STT/TTS", () => {
    const raw: AiServicesConfig = {
      services: [
        makeService({ id: "tr1", numericId: 10001, capability: "translation", enabled: true }),
        makeService({ id: "tr2", numericId: 10002, capability: "translation", enabled: true }),
        makeService({ id: "ws1", numericId: 10003, capability: "web_search", apiFormat: "tavily", enabled: true }),
        makeService({ id: "ws2", numericId: 10004, capability: "web_search", apiFormat: "perplexity", enabled: true }),
        makeService({ id: "tts1", numericId: 10005, capability: "tts", apiFormat: "openai-tts", enabled: true }),
        makeService({ id: "tts2", numericId: 10006, capability: "tts", apiFormat: "elevenlabs-tts", enabled: true }),
        makeService({ id: "stt1", numericId: 10007, capability: "stt", apiFormat: "openai-whisper", enabled: true }),
        makeService({ id: "stt2", numericId: 10008, capability: "stt", apiFormat: "deepgram", enabled: true }),
        makeService({ id: "ocr1", numericId: 10009, capability: "ocr", apiFormat: "mistral-ocr", enabled: true }),
        makeService({ id: "ocr2", numericId: 10010, capability: "ocr", apiFormat: "google-vision", enabled: true }),
      ],
      activeOcrServiceId: "ocr2",
      activeSttServiceId: null,
      activeTtsServiceId: "nonexistent",
    };

    const norm = normalizeAiServicesConfig(raw);
    assert.equal(norm.services.filter((s) => s.capability === "translation" && s.enabled).length, 2);
    assert.equal(norm.services.filter((s) => s.capability === "web_search" && s.enabled).length, 2);

    // OCR keeps explicitly pointed activeOcrServiceId ("ocr2") and disables "ocr1"
    assert.equal(norm.activeOcrServiceId, "ocr2");
    assert.equal(norm.services.find((s) => s.id === "ocr1")?.enabled, false);
    assert.equal(norm.services.find((s) => s.id === "ocr2")?.enabled, true);

    // STT falls back to first enabled ("stt1") and disables "stt2"
    assert.equal(norm.activeSttServiceId, "stt1");
    assert.equal(norm.services.find((s) => s.id === "stt1")?.enabled, true);
    assert.equal(norm.services.find((s) => s.id === "stt2")?.enabled, false);

    // TTS recovers from stale ID to first enabled ("tts1") and disables "tts2"
    assert.equal(norm.activeTtsServiceId, "tts1");
    assert.equal(norm.services.find((s) => s.id === "tts1")?.enabled, true);
    assert.equal(norm.services.find((s) => s.id === "tts2")?.enabled, false);
  });

  it("switches exclusive active service and reverts to Native Default on null", () => {
    const initial: AiServicesConfig = {
      services: [
        makeService({ id: "tts1", numericId: 10001, capability: "tts", apiFormat: "openai-tts", enabled: true }),
        makeService({ id: "tts2", numericId: 10002, capability: "tts", apiFormat: "elevenlabs-tts", enabled: false }),
        makeService({ id: "tr1", numericId: 10003, capability: "translation", enabled: true }),
      ],
      activeOcrServiceId: null,
      activeSttServiceId: null,
      activeTtsServiceId: "tts1",
    };

    const switched = setActiveExclusiveService(initial, "tts", "tts2");
    assert.equal(switched.activeTtsServiceId, "tts2");
    assert.equal(switched.services.find((s) => s.id === "tts1")?.enabled, false);
    assert.equal(switched.services.find((s) => s.id === "tts2")?.enabled, true);
    assert.equal(switched.services.find((s) => s.id === "tr1")?.enabled, true);

    const nativeFallback = setActiveExclusiveService(switched, "tts", null);
    assert.equal(nativeFallback.activeTtsServiceId, null);
    assert.equal(nativeFallback.services.find((s) => s.id === "tts1")?.enabled, false);
    assert.equal(nativeFallback.services.find((s) => s.id === "tts2")?.enabled, false);
  });
});

describe("aiRouting — Options upsert, toggle, delete & ServiceMeta projection", () => {
  it("upserts services with unique numericId > 10000 and updates order lists", () => {
    let opts = makeOptions();
    opts = upsertAiServiceInOptions(
      opts,
      makeService({ id: "tr1", numericId: 0, capability: "translation", enabled: true })
    );
    opts = upsertAiServiceInOptions(
      opts,
      makeService({ id: "tr2", numericId: 0, capability: "translation", enabled: true })
    );
    opts = upsertAiServiceInOptions(
      opts,
      makeService({ id: "ws1", numericId: 0, capability: "web_search", apiFormat: "tavily", enabled: true })
    );

    const svcs = opts.AiServices?.services ?? [];
    assert.equal(svcs.length, 3);
    assert.equal(svcs[0].numericId, AI_SERVICE_ID_BASE + 1);
    assert.equal(svcs[1].numericId, AI_SERVICE_ID_BASE + 2);
    assert.equal(svcs[2].numericId, AI_SERVICE_ID_BASE + 3);
    assert.ok(opts.ServicesOrder.includes(10001));
    assert.ok(opts.ServicesOrder.includes(10002));
    assert.ok(!opts.ServicesOrder.includes(10003));
    assert.ok(opts.DictionariesOrder.includes(10003));

    // Preserves numericId and createdAt on update
    const origCreated = svcs[0].createdAt;
    opts = upsertAiServiceInOptions(opts, { ...svcs[0], name: "OpenAI Renamed" });
    const updated = opts.AiServices?.services.find((s) => s.id === "tr1");
    assert.equal(updated?.numericId, 10001);
    assert.equal(updated?.createdAt, origCreated);
    assert.equal(updated?.name, "OpenAI Renamed");
  });

  it("enforces exclusive activation on upsert and toggle for TTS/STT/OCR while keeping multi-active for translation", () => {
    let opts = makeOptions();
    opts = upsertAiServiceInOptions(
      opts,
      makeService({ id: "tts1", capability: "tts", apiFormat: "openai-tts", enabled: true })
    );
    assert.equal(opts.AiServices?.activeTtsServiceId, "tts1");

    // Adding a second enabled TTS must automatically deactivate the first
    opts = upsertAiServiceInOptions(
      opts,
      makeService({ id: "tts2", capability: "tts", apiFormat: "elevenlabs-tts", enabled: true })
    );
    assert.equal(opts.AiServices?.activeTtsServiceId, "tts2");
    assert.equal(opts.AiServices?.services.find((s) => s.id === "tts1")?.enabled, false);
    assert.equal(opts.AiServices?.services.find((s) => s.id === "tts2")?.enabled, true);

    // Toggling tts1 on swaps activeTtsServiceId back to tts1
    opts = toggleAiServiceInOptions(opts, "tts1", true);
    assert.equal(opts.AiServices?.activeTtsServiceId, "tts1");
    assert.equal(opts.AiServices?.services.find((s) => s.id === "tts2")?.enabled, false);

    // Toggling tts1 off reverts to Native Default (null)
    opts = toggleAiServiceInOptions(opts, "tts1", false);
    assert.equal(opts.AiServices?.activeTtsServiceId, null);

    // Multi-active translation toggle
    opts = upsertAiServiceInOptions(
      opts,
      makeService({ id: "tr1", capability: "translation", enabled: true })
    );
    opts = upsertAiServiceInOptions(
      opts,
      makeService({ id: "tr2", capability: "translation", enabled: false })
    );
    opts = toggleAiServiceInOptions(opts, "tr2", true);
    assert.equal(opts.AiServices?.services.find((s) => s.id === "tr1")?.enabled, true);
    assert.equal(opts.AiServices?.services.find((s) => s.id === "tr2")?.enabled, true);
  });

  it("cleans up orders, active engines, and exclusive pointers when deleting a service", () => {
    let opts = makeOptions();
    opts = upsertAiServiceInOptions(
      opts,
      makeService({ id: "tr1", capability: "translation", enabled: true })
    );
    opts = upsertAiServiceInOptions(
      opts,
      makeService({ id: "ocr1", capability: "ocr", apiFormat: "mistral-ocr", enabled: true })
    );
    const trNumId = opts.AiServices?.services.find((s) => s.id === "tr1")?.numericId ?? 0;
    opts = {
      ...opts,
      General: { ...opts.General, ActiveServices: [trNumId] },
    };

    opts = deleteAiServiceInOptions(opts, "tr1");
    assert.equal(opts.AiServices?.services.some((s) => s.id === "tr1"), false);
    assert.equal(opts.ServicesOrder.includes(trNumId), false);
    // Falls back to native Google [1] when active services would become empty
    assert.deepEqual(opts.General.ActiveServices, [1]);

    opts = deleteAiServiceInOptions(opts, "ocr1");
    assert.equal(opts.AiServices?.activeOcrServiceId, null);
  });

  it("projects only enabled translation & web_search services to ServiceMeta", () => {
    const config: AiServicesConfig = {
      services: [
        makeService({ id: "tr1", numericId: 10001, name: "GPT-4o", capability: "translation", enabled: true }),
        makeService({ id: "tr2", numericId: 10002, name: "Disabled", capability: "translation", enabled: false }),
        makeService({ id: "ws1", numericId: 10003, name: "Tavily", capability: "web_search", apiFormat: "tavily", enabled: true }),
        makeService({ id: "ocr1", numericId: 10004, name: "Mistral OCR", capability: "ocr", apiFormat: "mistral-ocr", enabled: true }),
        makeService({ id: "stt1", numericId: 10005, name: "Whisper", capability: "stt", apiFormat: "openai-whisper", enabled: true }),
        makeService({ id: "tts1", numericId: 10006, name: "OpenAI TTS", capability: "tts", apiFormat: "openai-tts", enabled: true }),
      ],
      activeOcrServiceId: "ocr1",
      activeSttServiceId: "stt1",
      activeTtsServiceId: "tts1",
    };

    const metas = aiServicesToServiceMetas(config, 76);
    assert.equal(metas.length, 2);
    assert.equal(metas[0].id, 10001);
    assert.equal(metas[0].capabilities, CAP_TRANSLATE);
    assert.equal(metas[0].is_ai, true);
    assert.equal(metas[0].folder_name, "ai:tr1");

    assert.equal(metas[1].id, 10003);
    assert.equal(metas[1].capabilities, CAP_DICTIONARY);
    assert.equal(metas[1].is_ai, true);
    assert.equal(metas[1].folder_name, "ai:ws1");
  });

  it("allocates sequential numeric IDs safely", () => {
    assert.equal(allocateAiNumericId([]), 10001);
    assert.equal(
      allocateAiNumericId([makeService({ numericId: 10005 }), makeService({ numericId: 10002 })]),
      10006
    );
  });
});

describe("aiRouting — validation & BYOK JSON export/import", () => {
  it("validates URLs, required fields, custom-http JSON templates, and numeric bounds", () => {
    assert.equal(isValidHttpUrl("https://api.openai.com/v1"), true);
    assert.equal(isValidHttpUrl("http://localhost:11434"), true);
    assert.equal(isValidHttpUrl("ftp://example.com"), false);
    assert.equal(isValidHttpUrl("javascript:alert(1)"), false);
    assert.equal(isValidHttpUrl("not a url"), false);

    // Valid cloud OpenAI
    assert.equal(validateAiService(makeService()).valid, true);

    // Valid local Ollama without key
    assert.equal(
      validateAiService(
        makeService({
          apiFormat: "ollama",
          baseUrl: "http://localhost:11434",
          authMode: "none",
          apiKey: "",
          model: "llama3.2",
        })
      ).valid,
      true
    );

    // Invalid empty name, bad URL, missing key, missing model, bad temperature/speed
    const bad = validateAiService(
      makeService({
        name: "   ",
        baseUrl: "javascript:void(0)",
        apiKey: "",
        model: "",
        temperature: 3.5,
        speechSpeed: 5.0,
      })
    );
    assert.equal(bad.valid, false);
    assert.ok(bad.errors.name);
    assert.ok(bad.errors.baseUrl);
    assert.ok(bad.errors.apiKey);
    assert.ok(bad.errors.model);
    assert.ok(bad.errors.temperature);
    assert.ok(bad.errors.speechSpeed);

    // Custom header mode requires authHeaderName
    const badCustomHdr = validateAiService(
      makeService({ authMode: "header-custom", authHeaderName: "" })
    );
    assert.equal(badCustomHdr.valid, false);
    assert.ok(badCustomHdr.errors.authHeaderName);

    // Custom HTTP JSON body template check
    const goodCustomHttp = validateAiService(
      makeService({
        apiFormat: "custom-http",
        authMode: "none",
        apiKey: "",
        model: "",
        customHttp: {
          method: "POST",
          contentType: "application/json",
          bodyTemplate: '{"q": "{{text}}", "to": "{{target_lang}}"}',
          responsePath: "result",
          responseType: "json-text",
        },
      })
    );
    assert.equal(goodCustomHttp.valid, true);

    const badCustomHttp = validateAiService(
      makeService({
        apiFormat: "custom-http",
        authMode: "none",
        apiKey: "",
        model: "",
        customHttp: {
          method: "POST",
          contentType: "application/json",
          bodyTemplate: "{broken json",
          responsePath: "result",
          responseType: "json-text",
        },
      })
    );
    assert.equal(badCustomHttp.valid, false);
    assert.ok(badCustomHttp.errors.bodyTemplate);
  });

  it("redacts API keys on export by default and preserves local keys when re-importing redacted JSON", () => {
    const config: AiServicesConfig = {
      services: [
        makeService({ id: "tr1", numericId: 10001, name: "My OpenAI", apiKey: "sk-secret-value" }),
      ],
      activeOcrServiceId: null,
      activeSttServiceId: null,
      activeTtsServiceId: null,
    };

    const redactedJson = exportAiServicesJson(config, false);
    assert.equal(redactedJson.includes("sk-secret-value"), false);
    const parsedRedacted = JSON.parse(redactedJson) as {
      keysIncluded: boolean;
      config: AiServicesConfig;
    };
    assert.equal(parsedRedacted.keysIncluded, false);
    assert.equal(parsedRedacted.config.services[0].apiKey, "");

    const withKeysJson = exportAiServicesJson(config, true);
    assert.equal(withKeysJson.includes("sk-secret-value"), true);

    // Re-importing redacted JSON with renamed service preserves existing local API key
    const modifiedRedacted = redactedJson.replace("My OpenAI", "My OpenAI Updated");
    const imported = importAiServicesJson(modifiedRedacted, config);
    assert.equal(imported.importedCount, 1);
    assert.equal(imported.config.services[0].name, "My OpenAI Updated");
    assert.equal(imported.config.services[0].apiKey, "sk-secret-value");
  });

  it("rejects malformed JSON and skips unsafe URLs on import", () => {
    assert.throws(() => importAiServicesJson("{bad", DEFAULT_AI_SERVICES_CONFIG));
    assert.throws(() => importAiServicesJson("{}", DEFAULT_AI_SERVICES_CONFIG));
    assert.throws(() =>
      importAiServicesJson(
        JSON.stringify({
          services: [
            makeService({ id: "evil", baseUrl: "javascript:alert(1)" }),
          ],
        }),
        DEFAULT_AI_SERVICES_CONFIG
      )
    );
  });
});

function makeMeta(id: number, name: string, isAi = false): ServiceMeta {
  return {
    id,
    folder_name: isAi ? `ai:${name}` : name,
    name,
    info: name,
    capabilities: CAP_TRANSLATE,
    icon_data_url: null,
    supported_languages: [true],
    is_ai: isAi,
  };
}

describe("aiRouting — unified service ordering & dock partitioning", () => {
  it("places newly added AI services in overflow (+Mais) instead of forcing them onto the main dock", () => {
    const ordered: ServiceMeta[] = [
      makeMeta(1, "Google"),
      makeMeta(5, "Microsoft"),
      makeMeta(30, "Papago"),
      makeMeta(31, "DeepL"),
      makeMeta(28, "Baidu"),
      makeMeta(11, "Yandex"),
      makeMeta(10001, "OpenAI GPT-4o", true),
      makeMeta(10002, "Ollama Llama", true),
    ];

    const { primary, overflow } = partitionDockServices(ordered, 1, 5);
    assert.deepEqual(
      primary.map((s) => s.id),
      [1, 5, 30, 31, 28]
    );
    assert.deepEqual(
      overflow.map((s) => s.id),
      [11, 10001, 10002]
    );
  });

  it("surfaces an overflow AI service while selected and returns it to overflow when switching back to a primary service", () => {
    const ordered: ServiceMeta[] = [
      makeMeta(1, "Google"),
      makeMeta(5, "Microsoft"),
      makeMeta(30, "Papago"),
      makeMeta(31, "DeepL"),
      makeMeta(28, "Baidu"),
      makeMeta(10001, "OpenAI GPT-4o", true),
      makeMeta(10002, "Ollama Llama", true),
    ];

    const selectedAi = partitionDockServices(ordered, 10001, 5);
    assert.deepEqual(
      selectedAi.primary.map((s) => s.id),
      [1, 5, 30, 31, 28, 10001]
    );
    assert.deepEqual(
      selectedAi.overflow.map((s) => s.id),
      [10002]
    );

    const backToNative = partitionDockServices(ordered, 31, 5);
    assert.deepEqual(
      backToNative.primary.map((s) => s.id),
      [1, 5, 30, 31, 28]
    );
    assert.deepEqual(
      backToNative.overflow.map((s) => s.id),
      [10001, 10002]
    );
  });

  it("reorders AI services together with native services via up/down and drag-drop index moves", () => {
    const allIds = [1, 5, 30, 31, 28, 11, 10001];
    const initial = buildUnifiedOrderedServiceIds([1, 5, 30, 31], allIds);
    assert.deepEqual(initial, [1, 5, 30, 31, 28, 11, 10001]);

    // Move AI service up one slot (past Yandex 11)
    const upOne = reorderServiceInOrder(initial, allIds, 10001, -1);
    assert.deepEqual(upOne, [1, 5, 30, 31, 28, 10001, 11]);

    // Drag AI service directly to slot #2 (index 1, ahead of Microsoft 5)
    const draggedToTop = moveServiceToIndex(upOne, allIds, 10001, 5);
    assert.deepEqual(draggedToTop, [1, 10001, 5, 30, 31, 28, 11]);

    // Verify dock partitioning now shows AI service in slot #2 and moves Baidu (28) into overflow
    const metaById = new Map<number, ServiceMeta>([
      [1, makeMeta(1, "Google")],
      [5, makeMeta(5, "Microsoft")],
      [30, makeMeta(30, "Papago")],
      [31, makeMeta(31, "DeepL")],
      [28, makeMeta(28, "Baidu")],
      [11, makeMeta(11, "Yandex")],
      [10001, makeMeta(10001, "OpenAI GPT-4o", true)],
    ]);
    const orderedMetas = draggedToTop
      .map((id) => metaById.get(id))
      .filter((m): m is ServiceMeta => Boolean(m));
    const { primary, overflow } = partitionDockServices(orderedMetas, 1, 5);
    assert.deepEqual(
      primary.map((s) => s.id),
      [1, 10001, 5, 30, 31]
    );
    assert.deepEqual(
      overflow.map((s) => s.id),
      [28, 11]
    );
  });
});

