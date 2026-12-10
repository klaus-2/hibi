import test from "node:test";
import assert from "node:assert/strict";
import {
  AEAD_SECRET_PREFIX,
  DPAPI_SECRET_PREFIX,
  countSecretFieldsInOptions,
  describeSecretStorageBackend,
  isAeadProtectedSecret,
  isDpapiProtectedSecret,
  isProtectedSecret,
  isSensitiveCustomHeader,
  isSensitiveHeaderName,
  looksLikeSecretValue,
  mergeImportedCustomHeaders,
  redactOptionsSecretsForStorage,
  sanitizeCustomHeadersForExport,
  stripUnreadableCiphertextSecrets,
} from "./secretStorage";
import { exportAiServicesJson, importAiServicesJson } from "./aiRouting";
import type { AiServiceConfig } from "@/types/ai";
import type { Options } from "@/types/hibi";

function makeService(overrides: Partial<AiServiceConfig> = {}): AiServiceConfig {
  return {
    id: overrides.id ?? "svc-1",
    numericId: overrides.numericId ?? 10001,
    name: overrides.name ?? "OpenAI Test",
    provider: overrides.provider ?? "OpenAI",
    capability: overrides.capability ?? "translation",
    apiFormat: overrides.apiFormat ?? "openai-chat",
    enabled: overrides.enabled ?? true,
    baseUrl: overrides.baseUrl ?? "https://api.openai.com/v1",
    apiKey: overrides.apiKey ?? "sk-proj-super-secret",
    authMode: overrides.authMode ?? "bearer",
    model: overrides.model ?? "gpt-4.1-mini",
    customHeaders: overrides.customHeaders ?? [],
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
  };
}

function makeOptions(services: AiServiceConfig[] = []): Options {
  return {
    HibiTheme: {
      surface: "cozy-dark",
      accentHue: 268,
      accentChroma: 0.175,
      customBgHex: "",
      customSurfaceHex: "",
      customTextHex: "",
      density: "comfortable",
      fontFamily: "jakarta",
      fontScale: 1,
      radiusScale: "balanced",
      glassBlur: 0,
      surfaceOpacity: 1,
      lightMode: false,
      shaderEnabled: false,
      noiseEnabled: false,
    },
    General: {
      InstantTranslation: false,
      LanguageDictionary: 17,
      LanguageKeyboard: 17,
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
      LanguageTo: 44,
      ShowTopPane: true,
      MidSplitterPos: 124,
      LanguageFrom: 1,
      LocaleFoderName: "Portuguese (Brazilian)",
      ReadPhonetically: false,
      FontName: "",
      MainWindowStartupAction: 0,
      ActiveDictionaryServices: [10],
      AlwaysDetectLanguage: false,
      MainWindowShowOnLoad: true,
      MinimizeToTrayOnClose: true,
      ExpandHistoryItems: false,
      MouseModeOn: false,
      SpellChecking: true,
      ClearOnDragDrop: true,
      TextSize: 9,
      StartWithWindows: false,
    },
    HotKeys: {
      EnableHotKeys: true,
      HotKeyListenText: 581,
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
      HotKeyDictionary: 1617,
      HotKeyListenTranslation: 0,
      HotKeyTranslateClipboard: 0,
      HotKeyKeyboard: 0,
      HotKeyPopupWindow: 593,
      HotKeyPopupWindowReverse: 849,
      HotKeyMainWindow: 33472,
    },
    Advanced: {
      EnableSlowerListening: true,
      OcrApiKey: "ocr-secret-key-888",
      LayoutIndicator: 0,
      EnableGuiTranslation: false,
      CopyAction: 0,
      SwitchMouseModeOnTrayClick: false,
      DefaultBrowserId: "",
      EnableMouseModeOnCtrl: false,
      RemoveLineBreaks: false,
      PreferredDomain: "com",
    },
    Appearance: {
      EnableWindowStyle: true,
      PopupAutoSize: true,
      ColorFrame: 8023133,
      PopupPinWhenDragging: true,
      PopupWindowFrameThickness: 2,
      Transparency: 217,
      PopupIcons: 30,
      ColorText: 0,
      PopupAutoFocus: false,
      ThemeName: "Flat Dark",
      PopupAutoPos: true,
      PopupTimeout: 5,
      ColorBack: 15790320,
    },
    Proxy: {
      Password: "proxy-secret-password",
      Scheme: 0,
      Host: "proxy.internal.local",
      ProxyType: 2,
      Username: "alice",
      Port: 8443,
    },
    Internet: { Timeout: 10000 },
    Exceptions: { Disabled: [], Enabled: [], DisabledMode: true },
    Ocr: { OcrLanguage: 17, SaveImagePath: "" },
    Dictionary: {
      ShowServicesPane: true,
      DictionaryZoom: -1,
      DictionaryExactSearch: true,
    },
    AutoDetection: {
      LanguageFirst: 0,
      LanguageSecond: 17,
      LanguageSpeechRecognition: 17,
    },
    Contents: {
      EditBackTranslation: "",
      SaveOnExit: true,
      EditTranslation: "",
      EditSource: "",
    },
    Application: {
      SaveHistoryPath: "",
      HistoryFilterFavorites: false,
      OptionsPageIndex: 0,
      HistoryFilter: "",
      OnboardingCompleted: true,
    },
    Update: {
      CheckForUpdates: true,
      CheckIntervalMinutes: 60,
      AutoDownload: false,
      AutoRestart: false,
      GithubRepo: "klaus-2/hibi",
      IncludePrereleases: false,
      LastSeenVersion: "1.0.0",
      LastCheckedAt: "",
    },
    OfflineDictionaries: [],
    DisabledServices: [],
    DisabledDictionaries: [],
    DisabledLanguages: [],
    ServicesOrder: [1],
    DictionariesOrder: [10],
    LanguagePairs: [],
    AiServices: {
      services,
      activeOcrServiceId: null,
      activeSttServiceId: null,
      activeTtsServiceId: null,
    },
  };
}

test("isDpapiProtectedSecret, isAeadProtectedSecret, and isProtectedSecret identify envelopes accurately", () => {
  assert.equal(isDpapiProtectedSecret(`${DPAPI_SECRET_PREFIX}AQAAANCMnd8BFdER`), true);
  assert.equal(isDpapiProtectedSecret(`  ${DPAPI_SECRET_PREFIX}abc=  `), true);
  assert.equal(isDpapiProtectedSecret(`${AEAD_SECRET_PREFIX}xyz=`), false);
  assert.equal(isDpapiProtectedSecret("sk-proj-plaintext"), false);
  assert.equal(isDpapiProtectedSecret(""), false);

  assert.equal(isAeadProtectedSecret(`${AEAD_SECRET_PREFIX}AbCdEf123456==`), true);
  assert.equal(isAeadProtectedSecret(`  ${AEAD_SECRET_PREFIX}abc=  `), true);
  assert.equal(isAeadProtectedSecret(`${DPAPI_SECRET_PREFIX}AQAA`), false);
  assert.equal(isAeadProtectedSecret("sk-proj-plaintext"), false);

  assert.equal(isProtectedSecret(`${DPAPI_SECRET_PREFIX}AQAA`), true);
  assert.equal(isProtectedSecret(`${AEAD_SECRET_PREFIX}AbCd==`), true);
  assert.equal(isProtectedSecret("sk-proj-plaintext"), false);
  assert.equal(looksLikeSecretValue(`${AEAD_SECRET_PREFIX}AbCd==`), true);
});

test("sensitive custom header detection distinguishes credentials from benign headers", () => {
  assert.equal(isSensitiveHeaderName("Authorization"), true);
  assert.equal(isSensitiveHeaderName("X-API-Key"), true);
  assert.equal(isSensitiveHeaderName("Ocp-Apim-Subscription-Key"), true);
  assert.equal(isSensitiveHeaderName("Cookie"), true);
  assert.equal(isSensitiveHeaderName("X-Title"), false);
  assert.equal(isSensitiveHeaderName("HTTP-Referer"), false);

  assert.equal(looksLikeSecretValue("Bearer eyJhbGciOi..."), true);
  assert.equal(looksLikeSecretValue("sk-live-12345"), true);
  assert.equal(looksLikeSecretValue("AIzaSyDummyKeyValue"), true);
  assert.equal(looksLikeSecretValue("Hibi Desktop"), false);

  assert.equal(isSensitiveCustomHeader("Authorization", "Bearer tok-123"), true);
  assert.equal(isSensitiveCustomHeader("X-Custom", "sk-hidden-token"), true);
  assert.equal(isSensitiveCustomHeader("X-Title", "Hibi Desktop"), false);
  assert.equal(isSensitiveCustomHeader("Authorization", "   "), false);
});

test("redactOptionsSecretsForStorage strips all secrets while preserving non-secret settings", () => {
  const opts = makeOptions([
    makeService({
      apiKey: "sk-live-999",
      customHeaders: [
        { key: "Authorization", value: "Bearer header-secret-777" },
        { key: "X-Title", value: "Hibi Desktop" },
      ],
    }),
  ]);

  const inventory = countSecretFieldsInOptions(opts);
  assert.equal(inventory.total, 4);
  assert.equal(inventory.ocrApiKey, true);
  assert.equal(inventory.proxyPassword, true);
  assert.equal(inventory.aiApiKeys, 1);
  assert.equal(inventory.sensitiveHeaders, 1);

  const redacted = redactOptionsSecretsForStorage(opts);
  const serialized = JSON.stringify(redacted);

  assert.equal(serialized.includes("ocr-secret-key-888"), false);
  assert.equal(serialized.includes("proxy-secret-password"), false);
  assert.equal(serialized.includes("sk-live-999"), false);
  assert.equal(serialized.includes("header-secret-777"), false);

  // Non-secret fields and benign custom headers stay intact
  assert.equal(redacted.Proxy.Host, "proxy.internal.local");
  assert.equal(redacted.Proxy.Username, "alice");
  assert.equal(redacted.AiServices?.services[0].customHeaders[0].key, "Authorization");
  assert.equal(redacted.AiServices?.services[0].customHeaders[0].value, "");
  assert.equal(redacted.AiServices?.services[0].customHeaders[1].value, "Hibi Desktop");
});

test("stripUnreadableCiphertextSecrets removes both dpapi:v1 and enc:v1 envelopes", () => {
  const opts = makeOptions([
    makeService({
      apiKey: "dpapi:v1:AQAAANCMnd8BFdER",
      customHeaders: [
        { key: "X-Auth-Token", value: "enc:v1:BBBB1234==" },
        { key: "X-Title", value: "Hibi" },
      ],
    }),
  ]);
  opts.Advanced.OcrApiKey = "enc:v1:CCCC5678==";
  opts.Proxy.Password = "dpapi:v1:DDDD";

  const { options: cleaned, strippedCount } = stripUnreadableCiphertextSecrets(opts);
  assert.equal(strippedCount, 4);
  assert.equal(cleaned.Advanced.OcrApiKey, "");
  assert.equal(cleaned.Proxy.Password, "");
  assert.equal(cleaned.AiServices?.services[0].apiKey, "");
  assert.equal(cleaned.AiServices?.services[0].customHeaders[0].value, "");
  assert.equal(cleaned.AiServices?.services[0].customHeaders[1].value, "Hibi");
});

test("describeSecretStorageBackend returns accurate localized metadata for every platform backend", () => {
  const base = {
    protectedAtRest: true,
    encryptedFieldCount: 2,
    migratedPlaintextCount: 0,
    unreadableCount: 0,
  };

  assert.equal(describeSecretStorageBackend({ ...base, backend: "windows-dpapi" }).shortLabel, "DPAPI");
  const mac = describeSecretStorageBackend({ ...base, backend: "macos-keychain" });
  assert.equal(mac.shortLabel, "Keychain");
  assert.equal(mac.protectedAtRest, true);
  assert.match(mac.description, /Apple Keychain/i);

  const linux = describeSecretStorageBackend({ ...base, backend: "linux-secret-service" });
  assert.equal(linux.shortLabel, "Keyring");
  assert.equal(linux.protectedAtRest, true);
  assert.match(linux.description, /AES-256-GCM/i);

  const keyfile = describeSecretStorageBackend({ ...base, backend: "local-keyfile-aes256gcm" });
  assert.equal(keyfile.shortLabel, "AES-256");
  assert.equal(keyfile.protectedAtRest, true);
  assert.match(keyfile.description, /0600/);

  const unavailable = describeSecretStorageBackend({
    ...base,
    protectedAtRest: false,
    backend: "unavailable",
  });
  assert.equal(unavailable.shortLabel, "Indisponível");
  assert.equal(unavailable.protectedAtRest, false);
  assert.match(unavailable.description, /bloqueia/i);

  const web = describeSecretStorageBackend(null);
  assert.equal(web.shortLabel, "Sessão");
  assert.equal(web.protectedAtRest, false);
  assert.equal(web.unreadableWarning, null);

  const withUnreadable = describeSecretStorageBackend({
    ...base,
    backend: "macos-keychain",
    unreadableCount: 3,
  });
  assert.match(withUnreadable.unreadableWarning ?? "", /3 credencial/);

  const enT = (key: string, params?: Record<string, string | number>) => {
    const dict: Record<string, string> = {
      "ui_secret_storage.unavailable_short": "Unavailable",
      "ui_secret_storage.unavailable_title": "Encrypted storage unavailable",
      "ui_secret_storage.unavailable_desc": "Encrypted disk storage is unavailable.",
      "ui_secret_storage.web_session_short": "Session",
      "ui_secret_storage.web_session_title": "Session memory only",
      "ui_secret_storage.web_session_desc": "Keys stay strictly in session memory.",
      "ui_secret_storage.unreadable_warning": "{count} credential(s) could not be decrypted.",
    };
    const tmpl = dict[key] ?? key;
    return tmpl.replace(/\{count\}/g, String(params?.count ?? ""));
  };
  const webEn = describeSecretStorageBackend(null, enT);
  assert.equal(webEn.shortLabel, "Session");
  assert.equal(webEn.title, "Session memory only");
  const unavailEn = describeSecretStorageBackend(
    { ...base, protectedAtRest: false, backend: "unavailable", unreadableCount: 2 },
    enT
  );
  assert.equal(unavailEn.shortLabel, "Unavailable");
  assert.equal(unavailEn.unreadableWarning, "2 credential(s) could not be decrypted.");
});

test("exportAiServicesJson and importAiServicesJson redact and preserve sensitive custom headers", () => {
  const existing = {
    services: [
      makeService({
        id: "tr-1",
        apiKey: "sk-secret-key",
        customHeaders: [
          { key: "Authorization", value: "Bearer custom-header-secret" },
          { key: "X-Title", value: "Hibi" },
        ],
      }),
    ],
    activeOcrServiceId: null,
    activeSttServiceId: null,
    activeTtsServiceId: null,
  };

  const exportedRedacted = exportAiServicesJson(existing, false);
  assert.equal(exportedRedacted.includes("sk-secret-key"), false);
  assert.equal(exportedRedacted.includes("custom-header-secret"), false);
  assert.equal(exportedRedacted.includes("Hibi"), true);

  // Re-importing redacted JSON preserves both existing apiKey and sensitive header values
  const reimported = importAiServicesJson(exportedRedacted, existing);
  assert.equal(reimported.config.services[0].apiKey, "sk-secret-key");
  assert.equal(
    reimported.config.services[0].customHeaders[0].value,
    "Bearer custom-header-secret"
  );
  assert.equal(reimported.config.services[0].customHeaders[1].value, "Hibi");

  // Direct helper test
  const sanitized = sanitizeCustomHeadersForExport(existing.services[0].customHeaders, false);
  assert.equal(sanitized[0].value, "");
  assert.equal(sanitized[1].value, "Hibi");
  const merged = mergeImportedCustomHeaders(sanitized, existing.services[0].customHeaders);
  assert.equal(merged[0].value, "Bearer custom-header-secret");
});
