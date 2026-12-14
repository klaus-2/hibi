import test from "node:test";
import assert from "node:assert/strict";
import {
  decryptEncryptedBackupFile,
  encryptBackupPayload,
  evaluatePassphraseStrength,
  findLeakedPlaintextSecrets,
  generateStrongPassphrase,
  inspectEncryptedBackupFile,
} from "./backupCrypto";
import { applyBackupPayload, buildBackupFileName, collectBackupPayload } from "./backupSnapshot";
import {
  ALL_HIBI_BACKUP_SECTIONS,
  HIBI_BACKUP_MAGIC,
  HIBI_BACKUP_SCHEMA,
  HibiBackupError,
  type HibiBackupEnvelopeV1,
  type HibiBackupLayoutsSection,
} from "./backupTypes";
import { LocalTranslationCache } from "@/lib/cache/translationCache";
import { DEFAULT_HIBI_THEME, type HibiThemeConfig, type Options } from "@/types/hibi";
import { DEFAULT_AI_SERVICES_CONFIG } from "@/types/ai";
import type { LayoutProfile } from "@/lib/layout/layoutTypes";
import { DEFAULT_LAYOUT_CONFIG } from "@/lib/layout/layoutPresets";
import {
  DEFAULT_ADVANCED_OPTIONS,
  DEFAULT_APPEARANCE_OPTIONS,
  DEFAULT_EXCEPTIONS_OPTIONS,
  DEFAULT_HOTKEYS_OPTIONS,
  DEFAULT_PROXY_OPTIONS,
} from "@/lib/settings/settingsPageDefaults";
import { DEFAULT_INTERNET_OPTIONS } from "@/lib/resilience/resilienceConfig";
import { DEFAULT_UPDATE_OPTIONS } from "@/lib/githubUpdater";
import { DEFAULT_SINGLE_WORD_AUTO_LOOKUP } from "@/lib/singleWordLookup";
import { classifyFileDescriptor, resolveDropPlan } from "@/lib/fileDrop/fileDropClassifier";
import { searchSettings } from "@/lib/settings/settingsSearchIndex";
import type { GlossaryConfig } from "@/lib/glossary/glossaryStore";
import type { SourceLanguageRoutingConfig } from "@/lib/routing/sourceLangRouting";

const TEST_KDF_ITERATIONS = 10_000;

function makeSampleOptions(): Options {
  return {
    HibiTheme: { ...DEFAULT_HIBI_THEME, surface: "oled", accentHue: 22 },
    Application: {
      SaveHistoryPath: "",
      HistoryFilterFavorites: false,
      OptionsPageIndex: 7,
      HistoryFilter: "",
      OnboardingCompleted: true,
    },
    Exceptions: {
      Disabled: DEFAULT_EXCEPTIONS_OPTIONS.Disabled.map(([p, c]) => [p, c]),
      Enabled: [],
      DisabledMode: true,
    },
    Contents: {
      EditBackTranslation: "",
      SaveOnExit: true,
      EditTranslation: "",
      EditSource: "",
    },
    Advanced: {
      ...DEFAULT_ADVANCED_OPTIONS,
      OcrApiKey: "ocr-secret-key-8844",
      LibreTranslateApiKey: "lt-secret-key-7733",
      RemoveLineBreaks: true,
    },
    Appearance: { ...DEFAULT_APPEARANCE_OPTIONS },
    Internet: { ...DEFAULT_INTERNET_OPTIONS, HostTimeouts: [] },
    HotKeys: { ...DEFAULT_HOTKEYS_OPTIONS },
    OfflineDictionaries: [],
    Ocr: { OcrLanguage: 17, SaveImagePath: "" },
    Update: { ...DEFAULT_UPDATE_OPTIONS, LastSeenVersion: "2.4.0" },
    DisabledServices: [],
    Proxy: {
      ...DEFAULT_PROXY_OPTIONS,
      Host: "127.0.0.1",
      Port: 8080,
      Password: "proxy-top-secret-password-9911",
    },
    DictionariesOrder: [14, 19],
    DisabledLanguages: [],
    DisabledDictionaries: [],
    Dictionary: {
      ShowServicesPane: true,
      DictionaryZoom: -1,
      DictionaryExactSearch: true,
      AutoLookup: { ...DEFAULT_SINGLE_WORD_AUTO_LOOKUP },
    },
    LanguagePairs: [[17, 44]],
    General: {
      InstantTranslation: true,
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
      ActiveDictionaryServices: [14],
      AlwaysDetectLanguage: false,
      MainWindowShowOnLoad: true,
      MinimizeToTrayOnClose: true,
      ExpandHistoryItems: false,
      MouseModeOn: false,
      SpellChecking: true,
      SpellCheckProvider: "system",
      SpellCheckDictionary: [],
      ClearOnDragDrop: true,
      TextSize: 10,
      StartWithWindows: false,
      SingleInstanceFocusWindow: true,
      SingleInstanceForwardArgs: true,
      SingleInstanceNotifyOnFocus: true,
    },
    ServicesOrder: [1, 5],
    AutoDetection: {
      LanguageFirst: 44,
      LanguageSecond: 17,
      LanguageSpeechRecognition: 44,
    },
    AiServices: {
      ...DEFAULT_AI_SERVICES_CONFIG,
      services: [
        {
          id: "ai-openai-prod",
          numericId: 10001,
          name: "OpenAI Production",
          provider: "openai",
          capability: "translation",
          apiFormat: "openai-chat",
          enabled: true,
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-live-super-secret-key-9999",
          authMode: "bearer",
          model: "gpt-4o-mini",
          customHeaders: [
            { key: "Authorization", value: "Bearer tok-ultra-secret-42" },
            { key: "X-Custom-Region", value: "sa-east-1" },
          ],
          createdAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-01T00:00:00Z",
        },
        {
          id: "ai-dpapi-bound",
          numericId: 10002,
          name: "OS Bound Profile",
          provider: "gemini",
          capability: "translation",
          apiFormat: "gemini",
          enabled: true,
          baseUrl: "https://generativelanguage.googleapis.com/v1beta",
          apiKey: "dpapi:v1:deadbeefcafebabe",
          authMode: "query-key",
          model: "gemini-2.5-flash",
          customHeaders: [],
          createdAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-01T00:00:00Z",
        },
      ],
    },
  };
}

function makeSampleGlossary(): GlossaryConfig {
  return {
    version: 1,
    enabled: true,
    entries: [
      {
        id: "g-1",
        source: "Hibi Engine",
        target: "Motor Hibi",
        mode: "replace",
        caseSensitive: true,
        wholeWord: true,
        enabled: true,
        fromLang: 0,
        toLang: 0,
        createdAt: 1700000000000,
      },
    ],
  };
}

function makeSampleLayouts(): HibiBackupLayoutsSection {
  const customProfile: LayoutProfile = {
    id: "custom-manga-desk",
    name: "Manga Desk",
    description: "Compact reader layout",
    isBuiltIn: false,
    config: { ...DEFAULT_LAYOUT_CONFIG, sidebarMode: "hidden" },
    updatedAt: 1700000000000,
  };
  return {
    activeConfig: { ...DEFAULT_LAYOUT_CONFIG, sidebarMode: "hidden" },
    customProfiles: [customProfile],
  };
}

test("encrypted backup — full 6-section round-trip with redacted AI keys leaks zero secrets in archive bytes or decrypted payload", async () => {
  const options = makeSampleOptions();
  const cache = new LocalTranslationCache({ persist: false });
  cache.store(
    { text: "Confidential project brief", fromLang: 17, toLang: 44, serviceId: 1 },
    {
      service_id: 1,
      service_name: "Google",
      translation: "Resumo confidencial do projeto",
      source_language: 17,
      target_language: 44,
      data: "",
      service_link: "",
      error: null,
    }
  );
  const routing: SourceLanguageRoutingConfig = {
    enabled: true,
    applyInMain: true,
    applyInPopup: true,
    rules: [{ id: "r1", sourceLangCode: "ja", serviceId: 5, enabled: true }],
    updatedAt: 1700000000000,
  };

  const payload = collectBackupPayload(
    {
      options,
      hibiTheme: options.HibiTheme,
      glossaryConfig: makeSampleGlossary(),
      translationMemory: cache.exportSnapshot(),
      sourceLanguageRouting: routing,
      uiLocale: "pt-BR",
      layouts: makeSampleLayouts(),
      appVersion: "2.4.0",
    },
    {
      sections: ALL_HIBI_BACKUP_SECTIONS,
      secretsMode: "redacted",
      nowIso: "2026-12-14T10:00:00.000Z",
    }
  );

  const encrypted = await encryptBackupPayload(payload, "Correct-Horse-2026", {
    iterations: TEST_KDF_ITERATIONS,
  });

  // 1. Verify raw archive bytes NEVER leak ANY secret or sensitive user text in plaintext
  const leaked = findLeakedPlaintextSecrets(encrypted.bytes, [
    "sk-live-super-secret-key-9999",
    "tok-ultra-secret-42",
    "ocr-secret-key-8844",
    "lt-secret-key-7733",
    "proxy-top-secret-password-9911",
    "dpapi:v1:deadbeefcafebabe",
    "Confidential project brief",
    "Resumo confidencial do projeto",
    "Hibi Engine",
  ]);
  assert.deepEqual(leaked, [], `Unexpected plaintext leak in archive: ${leaked.join(", ")}`);

  // 2. Pre-decryption header inspection succeeds without passphrase
  const inspection = await inspectEncryptedBackupFile(encrypted.bytes);
  assert.equal(inspection.envelope.schema, HIBI_BACKUP_SCHEMA);
  assert.equal(inspection.envelope.magic, HIBI_BACKUP_MAGIC);
  assert.equal(inspection.headerMeta.secretsMode, "redacted");
  assert.deepEqual(inspection.headerMeta.sections, [...ALL_HIBI_BACKUP_SECTIONS]);
  assert.equal(inspection.headerMeta.counts.glossaryEntries, 1);
  assert.equal(inspection.headerMeta.counts.translationMemoryEntries, 1);
  assert.equal(inspection.headerMeta.counts.aiProfiles, 2);
  assert.equal(inspection.headerMeta.counts.aiSecretsIncluded, 0);
  assert.equal(inspection.headerMeta.counts.layoutProfiles, 1);
  assert.equal(inspection.headerMeta.counts.hasTheme, true);

  // 3. Decrypt and verify redacted mode stripped every secret while preserving non-sensitive AI profile settings
  const { payload: decrypted } = await decryptEncryptedBackupFile(
    encrypted.bytes,
    "Correct-Horse-2026",
    { minIterations: TEST_KDF_ITERATIONS }
  );
  assert.equal(decrypted.secretsMode, "redacted");
  const openaiSvc = decrypted.sections.aiProfiles?.aiServices.services.find(
    (s) => s.id === "ai-openai-prod"
  );
  assert.ok(openaiSvc);
  assert.equal(openaiSvc.apiKey, "");
  assert.equal(openaiSvc.model, "gpt-4o-mini");
  assert.deepEqual(openaiSvc.customHeaders, [
    { key: "Authorization", value: "" },
    { key: "X-Custom-Region", value: "sa-east-1" },
  ]);
  assert.equal(decrypted.sections.aiProfiles?.ocrApiKey, undefined);
  assert.equal(decrypted.sections.aiProfiles?.libreTranslateApiKey, undefined);
  assert.equal(decrypted.sections.aiProfiles?.proxyPassword, undefined);
  assert.equal(decrypted.sections.settings?.options.Advanced?.OcrApiKey, "");
  assert.equal(decrypted.sections.settings?.options.Proxy?.Password, "");
  assert.equal(decrypted.sections.themes?.surface, "oled");
  assert.equal(decrypted.sections.layouts?.customProfiles[0]?.id, "custom-manga-desk");
});

test("encrypted backup — encrypted-vault mode seals secrets strictly inside AES-256-GCM ciphertext and strips OS-bound DPAPI blobs", async () => {
  const options = makeSampleOptions();
  const payload = collectBackupPayload(
    {
      options,
      hibiTheme: options.HibiTheme,
      glossaryConfig: makeSampleGlossary(),
      translationMemory: new LocalTranslationCache({ persist: false }).exportSnapshot(),
      sourceLanguageRouting: { enabled: true, applyInMain: true, applyInPopup: true, rules: [] },
      uiLocale: "en",
      layouts: makeSampleLayouts(),
      appVersion: "2.4.0",
    },
    {
      sections: ["aiProfiles"],
      secretsMode: "encrypted-vault",
    }
  );

  // Enforces >=10 chars passphrase for vault mode
  await assert.rejects(
    () => encryptBackupPayload(payload, "short1234", { iterations: TEST_KDF_ITERATIONS }),
    (err: unknown) => err instanceof HibiBackupError && err.code === "PASSPHRASE_TOO_SHORT"
  );

  const encrypted = await encryptBackupPayload(payload, "Vault-Passphrase-2026!", {
    iterations: TEST_KDF_ITERATIONS,
  });

  // Zero plaintext leakage in archive bytes
  const leaked = findLeakedPlaintextSecrets(encrypted.bytes, [
    "sk-live-super-secret-key-9999",
    "tok-ultra-secret-42",
    "ocr-secret-key-8844",
    "lt-secret-key-7733",
    "proxy-top-secret-password-9911",
    "dpapi:v1:deadbeefcafebabe",
  ]);
  assert.deepEqual(leaked, []);

  const { payload: decrypted } = await decryptEncryptedBackupFile(
    encrypted.bytes,
    "Vault-Passphrase-2026!",
    { minIterations: TEST_KDF_ITERATIONS }
  );
  const openaiSvc = decrypted.sections.aiProfiles?.aiServices.services.find(
    (s) => s.id === "ai-openai-prod"
  );
  const dpapiSvc = decrypted.sections.aiProfiles?.aiServices.services.find(
    (s) => s.id === "ai-dpapi-bound"
  );
  assert.equal(openaiSvc?.apiKey, "sk-live-super-secret-key-9999");
  assert.equal(dpapiSvc?.apiKey, "");
  assert.equal(decrypted.sections.aiProfiles?.ocrApiKey, "ocr-secret-key-8844");
  assert.equal(decrypted.sections.aiProfiles?.proxyPassword, "proxy-top-secret-password-9911");
});

test("encrypted backup — rejects wrong passphrase, ciphertext bit-flip, AAD header tampering, and KDF downgrade", async () => {
  const options = makeSampleOptions();
  const payload = collectBackupPayload(
    {
      options,
      hibiTheme: options.HibiTheme,
      glossaryConfig: makeSampleGlossary(),
      translationMemory: new LocalTranslationCache({ persist: false }).exportSnapshot(),
      sourceLanguageRouting: { enabled: true, applyInMain: true, applyInPopup: true, rules: [] },
      uiLocale: "en",
      layouts: makeSampleLayouts(),
      appVersion: "2.4.0",
    },
    { sections: ["themes"], secretsMode: "redacted" }
  );

  const encrypted = await encryptBackupPayload(payload, "Strong-Backup-Key-2026", {
    iterations: TEST_KDF_ITERATIONS,
  });

  // Wrong passphrase
  await assert.rejects(
    () =>
      decryptEncryptedBackupFile(encrypted.bytes, "Wrong-Backup-Key-2026", {
        minIterations: TEST_KDF_ITERATIONS,
      }),
    (err: unknown) => err instanceof HibiBackupError && err.code === "WRONG_PASSPHRASE_OR_TAMPERED"
  );

  // Tamper cleartext AAD headerMeta (must fail AES-GCM auth tag verification)
  const parsedHeaderTamper = JSON.parse(
    new TextDecoder().decode(encrypted.bytes)
  ) as HibiBackupEnvelopeV1;
  parsedHeaderTamper.headerMeta.appVersion = "9.9.9-tampered";
  await assert.rejects(
    () =>
      decryptEncryptedBackupFile(JSON.stringify(parsedHeaderTamper), "Strong-Backup-Key-2026", {
        minIterations: TEST_KDF_ITERATIONS,
      }),
    (err: unknown) => err instanceof HibiBackupError && err.code === "WRONG_PASSPHRASE_OR_TAMPERED"
  );

  // Tamper 1 character in ciphertext
  const parsedCtTamper = JSON.parse(
    new TextDecoder().decode(encrypted.bytes)
  ) as HibiBackupEnvelopeV1;
  const flipped =
    parsedCtTamper.ciphertextB64[0] === "A"
      ? `B${parsedCtTamper.ciphertextB64.slice(1)}`
      : `A${parsedCtTamper.ciphertextB64.slice(1)}`;
  parsedCtTamper.ciphertextB64 = flipped;
  await assert.rejects(
    () =>
      decryptEncryptedBackupFile(JSON.stringify(parsedCtTamper), "Strong-Backup-Key-2026", {
        minIterations: TEST_KDF_ITERATIONS,
      }),
    (err: unknown) => err instanceof HibiBackupError && err.code === "WRONG_PASSPHRASE_OR_TAMPERED"
  );

  // Production default enforces >= 100,000 PBKDF2 iterations (KDF downgrade protection)
  await assert.rejects(
    () => decryptEncryptedBackupFile(encrypted.bytes, "Strong-Backup-Key-2026"),
    (err: unknown) => err instanceof HibiBackupError && err.code === "UNSAFE_KDF_PARAMS"
  );
});

test("encrypted backup — merge restore preserves existing local AI keys while applying updated models, glossaries, TM, themes, and layouts", async () => {
  const sourceOpts = makeSampleOptions();
  if (sourceOpts.AiServices?.services[0]) {
    sourceOpts.AiServices.services[0].model = "gpt-5-mini-2026";
  }
  sourceOpts.General.TextSize = 12;

  const sourceCache = new LocalTranslationCache({ persist: false });
  sourceCache.store(
    { text: "Hello world", fromLang: 17, toLang: 44, serviceId: 1 },
    {
      service_id: 1,
      service_name: "Google",
      translation: "Ola mundo",
      source_language: 17,
      target_language: 44,
      data: "",
      service_link: "",
      error: null,
    }
  );

  const payload = collectBackupPayload(
    {
      options: sourceOpts,
      hibiTheme: { ...DEFAULT_HIBI_THEME, surface: "oled", accentHue: 145 },
      glossaryConfig: makeSampleGlossary(),
      translationMemory: sourceCache.exportSnapshot(),
      sourceLanguageRouting: {
        enabled: true,
        applyInMain: true,
        applyInPopup: false,
        rules: [{ id: "r-ko", sourceLangCode: "ko", serviceId: 5, enabled: true }],
      },
      uiLocale: "ja",
      layouts: makeSampleLayouts(),
      appVersion: "2.4.0",
    },
    { sections: ALL_HIBI_BACKUP_SECTIONS, secretsMode: "redacted" }
  );

  // Target device already has its own local API key & auth header + an existing TM item
  const targetOpts = makeSampleOptions();
  if (targetOpts.AiServices?.services[0]) {
    targetOpts.AiServices.services[0].apiKey = "sk-local-device-key-keep-intact";
    targetOpts.AiServices.services[0].customHeaders = [
      { key: "Authorization", value: "Bearer local-device-bearer" },
    ];
  }
  targetOpts.General.TextSize = 9;

  const targetCache = new LocalTranslationCache({ persist: false });
  targetCache.store(
    { text: "Existing entry", fromLang: 17, toLang: 44, serviceId: 1 },
    {
      service_id: 1,
      service_name: "Google",
      translation: "Entrada existente",
      source_language: 17,
      target_language: 44,
      data: "",
      service_link: "",
      error: null,
    }
  );

  let savedOpts: Options | null = null;
  let appliedTheme: HibiThemeConfig | null = null;
  let savedRouting: SourceLanguageRoutingConfig | null = null;
  let appliedLocale = "";
  let restoredLayoutCount = 0;

  const summary = await applyBackupPayload(
    payload,
    {
      currentOptions: targetOpts,
      saveOptions: async (next) => {
        savedOpts = next;
      },
      applyTheme: async (theme) => {
        appliedTheme = theme;
      },
      restoreGlossary: (cfg) => ({ importedCount: cfg.entries.length }),
      restoreTranslationMemory: (tm, strategy) => targetCache.restoreSnapshot(tm, strategy),
      restoreLayouts: (layouts) => {
        restoredLayoutCount = layouts.customProfiles.length;
        return { importedProfiles: layouts.customProfiles.length };
      },
      saveSourceLanguageRouting: (cfg) => {
        savedRouting = cfg;
      },
      setUiLocale: (code) => {
        appliedLocale = code;
      },
    },
    { sections: ALL_HIBI_BACKUP_SECTIONS, strategy: "merge" }
  );

  assert.equal(summary.restoredSections.length, 6);
  assert.ok(summary.preservedLocalSecretsCount >= 2);
  assert.ok(savedOpts);
  const restoredOpenAi = (savedOpts as Options).AiServices?.services.find(
    (s) => s.id === "ai-openai-prod"
  );
  assert.equal(restoredOpenAi?.model, "gpt-5-mini-2026");
  assert.equal(restoredOpenAi?.apiKey, "sk-local-device-key-keep-intact");
  assert.ok(
    restoredOpenAi?.customHeaders.some(
      (h) => h.key === "Authorization" && h.value === "Bearer local-device-bearer"
    )
  );
  assert.equal((savedOpts as Options).General.TextSize, 12);
  assert.equal((appliedTheme as HibiThemeConfig | null)?.accentHue, 145);
  assert.equal(appliedLocale, "ja");
  assert.equal(restoredLayoutCount, 1);
  assert.equal((savedRouting as SourceLanguageRoutingConfig | null)?.rules.length, 1);
  // Merge preserved existing TM entry AND added incoming TM entry
  assert.equal(targetCache.getStats().entriesCount, 2);
});

test("passphrase generator, strength estimator, fileDrop classifier, and settings search integrate cleanly", () => {
  const weak = evaluatePassphraseStrength("abc");
  assert.equal(weak.level, "weak");
  assert.equal(weak.meetsStandardMin, false);

  const generatedA = generateStrongPassphrase();
  const generatedB = generateStrongPassphrase();
  assert.notEqual(generatedA, generatedB);
  const strong = evaluatePassphraseStrength(generatedA);
  assert.equal(strong.meetsStandardMin, true);
  assert.equal(strong.meetsVaultMin, true);
  assert.ok(strong.level === "strong" || strong.level === "excellent");

  assert.equal(
    buildBackupFileName(new Date("2026-12-14T12:00:00Z")),
    "hibi-backup-2026-12-14.hibi-backup"
  );

  assert.equal(
    classifyFileDescriptor({
      name: "my-sync.hibi-backup",
      type: "application/octet-stream",
      size: 4096,
    }),
    "encrypted_backup"
  );

  const plan = resolveDropPlan(
    [
      {
        id: "f1",
        name: "hibi-backup-2026-12-14.hibi-backup",
        size: 4096,
        type: "",
        extension: "hibi-backup",
        category: "encrypted_backup",
      },
    ],
    [],
    { activeTab: "translate" }
  );
  assert.equal(plan.primaryTarget?.id, "encrypted_backup");
  assert.equal(plan.needsChooser, false);

  const matches = searchSettings("hibi-backup");
  assert.ok(matches.some((m) => m.item.id === "advanced-encrypted-backup" && m.item.page === 7));
});
