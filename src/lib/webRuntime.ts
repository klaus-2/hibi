import {
  AI_SERVICE_ID_BASE,
  DEFAULT_AI_SERVICES_CONFIG,
  type AiServiceConfig,
  type AiTestResult,
  type AiWebSearchOutput,
} from "@/types/ai";
import {
  CAP_DICTIONARY,
  CAP_LISTEN,
  CAP_TRANSLATE,
  DEFAULT_HIBI_THEME,
  type BootstrapPayload,
  type HibiThemeConfig,
  type HistoryEntry,
  type KeyboardLayout,
  type LanguageInfo,
  type LoadedLocale,
  type Options,
  type ServiceMeta,
  type TranslationOutput,
} from "@/types/hibi";
import {
  aiServicesToServiceMetas,
  getActiveExclusiveService,
  normalizeAiServicesConfig,
} from "@/lib/aiRouting";
import { validateHotkeysForSave } from "@/lib/settings/hotkeyConflicts";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  base64ToBytes,
  fetchAiModels,
  probeAiServiceHealth,
  runAiConsensusSynthesis,
  runAiOcr,
  runAiOcrStructured,
  runAiStt,
  runAiTextTransform,
  runAiTranslation,
  runAiTranslationStream,
  runAiTts,
  runAiWebSearch,
  testAiService,
} from "@/lib/aiEngine";
import {
  synthesizeLocalMbrConsensus,
  type ConsensusCandidate,
} from "@/lib/comparisonIntelligence";
import { SseEventParser } from "@/lib/streaming/sseParser";
import { executeWithClipboardPreservation } from "@/lib/writing/writingAssistantEngine";
import {
  DEFAULT_INTERNET_OPTIONS,
  internetOptionsToResiliencePolicy,
  normalizeInternetOptions,
} from "@/lib/resilience/resilienceConfig";
import {
  ResilientHttpError,
  extractRetryAfterMs,
  sharedCircuitBreaker,
  sharedRetryMetrics,
} from "@/lib/resilience/retryPolicy";
import {
  aggregateSystemHealth,
  type ServiceHealthReport,
  type SystemHealthSnapshot,
} from "@/lib/resilience/healthCheck";
import type { OcrStructuredResult } from "@/lib/ocrWorkspace";
import {
  runLocalTextTransform,
  type RewriteStyle,
  type SummaryLength,
  type TransformMode,
} from "@/lib/textTransform";
import { voiceSupport } from "@/lib/voices/voiceSupport";
import type {
  NativeVoiceSpeakResult,
  NativeVoiceStatus,
  ServerVoicesResponse,
} from "@/lib/voices/voiceTypes";
import { EMBEDDED_PLUGIN_DOCS_BUNDLE } from "@/lib/plugins/embeddedPluginDocs";
import { resolveInternalDocLink, searchPluginDocs } from "@/lib/plugins/pluginDocsCatalog";
import {
  countSecretFieldsInOptions,
  redactOptionsSecretsForStorage,
  stripUnreadableCiphertextSecrets,
} from "@/lib/secretStorage";
import { readStoredVoicePreferences } from "@/store/slices/voiceSlice";
import {
  normalizeCustomDictionary,
  normalizeSpellcheckProvider,
  resolveSpellcheckRequestLanguage,
  type SpellcheckResponse,
} from "@/lib/spellcheck";
import {
  DEFAULT_SINGLE_WORD_AUTO_LOOKUP,
  normalizeDictionaryOptions,
} from "@/lib/singleWordLookup";
import {
  APP_VERSION,
  DEFAULT_UPDATE_OPTIONS,
  compareSemver,
  getLocalFallbackReleases,
  createInitialUpdateStatus,
  evaluateUpdateCheck,
  isAllowedGithubDownloadUrl,
  normalizeGithubRelease,
  normalizeGithubRepo,
  normalizeInstallErrorRecord,
  normalizeUpdateOptions,
} from "@/lib/githubUpdater";
import { formatHkLocal } from "@/lib/utils";
import { browserSingleInstanceCoordinator } from "@/lib/singleInstance/singleInstanceCoordinator";
import {
  WEB_HISTORY_STORAGE_KEY,
  emitWebBusEvent,
  getWebRuntimeUiHandlers,
  invalidateWebHistoryCache,
  registerWebHistoryCacheInvalidator,
  registerWebRuntimeUiHandlers,
  type WebRuntimeUiHandlers,
} from "@/lib/runtime/webEventBus";
import type {
  AppUpdateStatus,
  GitHubReleaseEntry,
  InstallErrorRecord,
  UpdateCheckResult,
} from "@/types/hibi";
import {
  LOCAL_NMT_SERVICE_ID,
  LOCAL_NMT_SERVICE_META,
  translateLocalNmt,
} from "@/lib/nmt/localNmtEngine";
import { resolveHibiLangIdToNmtCode } from "@/lib/nmt/nmtModelStore";
import {
  discoverLocalAiRuntimes,
  type LocalDiscoveryReport,
} from "@/lib/nmt/localRuntimeDiscovery";

export { WEB_HISTORY_STORAGE_KEY, invalidateWebHistoryCache, registerWebRuntimeUiHandlers };
export type { WebRuntimeUiHandlers };

const STORAGE_OPTIONS_KEY = "hibi:web:options:v2";
const STORAGE_HISTORY_KEY = WEB_HISTORY_STORAGE_KEY;
const STORAGE_LAST_INSTALL_ERROR_KEY = "hibi:web:last_install_error:v1";

interface RemoteBootstrapAssets {
  languages: LanguageInfo[];
  ocr_languages: Record<string, string>;
  keyboard_layouts: Record<string, KeyboardLayout>;
  services: ServiceMeta[];
}

const FALLBACK_LANGUAGES: LanguageInfo[] = [
  { id: 0, name: "None", code: "" },
  { id: 1, name: "Auto", code: "auto" },
  { id: 2, name: "Arabic", code: "ar" },
  { id: 8, name: "Bulgarian", code: "bg" },
  { id: 10, name: "Catalan", code: "ca" },
  { id: 11, name: "Chinese (Simplified)", code: "zh-CN" },
  { id: 12, name: "Chinese (Traditional)", code: "zh-TW" },
  { id: 14, name: "Czech", code: "cs" },
  { id: 15, name: "Danish", code: "da" },
  { id: 16, name: "Dutch", code: "nl" },
  { id: 17, name: "English", code: "en" },
  { id: 20, name: "Finnish", code: "fi" },
  { id: 21, name: "French", code: "fr" },
  { id: 23, name: "German", code: "de" },
  { id: 24, name: "Greek", code: "el" },
  { id: 26, name: "Hebrew", code: "he" },
  { id: 27, name: "Hindi", code: "hi" },
  { id: 28, name: "Hungarian", code: "hu" },
  { id: 29, name: "Indonesian", code: "id" },
  { id: 31, name: "Italian", code: "it" },
  { id: 32, name: "Japanese", code: "ja" },
  { id: 35, name: "Korean", code: "ko" },
  { id: 42, name: "Norwegian", code: "no" },
  { id: 43, name: "Polish", code: "pl" },
  { id: 44, name: "Portuguese", code: "pt" },
  { id: 45, name: "Romanian", code: "ro" },
  { id: 46, name: "Russian", code: "ru" },
  { id: 50, name: "Spanish", code: "es" },
  { id: 52, name: "Swedish", code: "sv" },
  { id: 54, name: "Thai", code: "th" },
  { id: 55, name: "Turkish", code: "tr" },
  { id: 56, name: "Ukrainian", code: "uk" },
  { id: 58, name: "Vietnamese", code: "vi" },
];

const FALLBACK_OCR_LANGUAGES: Record<string, string> = {
  "17": "eng",
  "44": "por",
  "50": "spa",
  "21": "fre",
  "23": "ger",
  "31": "ita",
  "32": "jpn",
  "35": "kor",
  "11": "chs",
  "12": "cht",
  "46": "rus",
};

const ALL_LANGS_SUPPORTED = new Array<boolean>(80).fill(true);

const FALLBACK_NATIVE_SERVICES: ServiceMeta[] = [
  {
    id: 1,
    folder_name: "Google Translate",
    name: "Google",
    info: "Google Translate (nativo)",
    capabilities: CAP_TRANSLATE | 2 | CAP_LISTEN | CAP_DICTIONARY,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  {
    id: 31,
    folder_name: "DeepL",
    name: "DeepL",
    info: "DeepL Translator (nativo)",
    capabilities: CAP_TRANSLATE,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  {
    id: 5,
    folder_name: "Microsoft Translator",
    name: "Microsoft",
    info: "Microsoft Translator (nativo)",
    capabilities: CAP_TRANSLATE | CAP_LISTEN,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  {
    id: 30,
    folder_name: "Naver",
    name: "Papago",
    info: "Naver Papago (nativo)",
    capabilities: CAP_TRANSLATE,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  {
    id: 32,
    folder_name: "MyMemory",
    name: "MyMemory",
    info: "MyMemory Translation Memory & MT (nativo)",
    capabilities: CAP_TRANSLATE | 2,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  {
    id: 33,
    folder_name: "LibreTranslate",
    name: "LibreTranslate",
    info: "LibreTranslate / Argos Translate (nativo)",
    capabilities: CAP_TRANSLATE | 2,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  LOCAL_NMT_SERVICE_META,
  {
    id: 14,
    folder_name: "Wikipedia",
    name: "Wikipedia",
    info: "Wikipedia (nativo)",
    capabilities: CAP_DICTIONARY,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  {
    id: 19,
    folder_name: "WordReference",
    name: "WordReference",
    info: "WordReference (nativo)",
    capabilities: CAP_DICTIONARY,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  {
    id: 24,
    folder_name: "Oxford Learner Dictionary",
    name: "Oxford Learner",
    info: "Oxford Learner's Dictionary (nativo)",
    capabilities: CAP_DICTIONARY,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  {
    id: 29,
    folder_name: "Reverso",
    name: "Reverso",
    info: "Reverso Context (nativo)",
    capabilities: CAP_DICTIONARY,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
  {
    id: 10,
    folder_name: "Google Search",
    name: "Google Search",
    info: "Google Search (nativo)",
    capabilities: CAP_DICTIONARY,
    icon_data_url: null,
    supported_languages: ALL_LANGS_SUPPORTED,
  },
];

const DEFAULT_LOCALE: LoadedLocale = {
  name: "Portuguese (Brazilian)",
  language_code: "pt-BR",
  strings: {},
  windows: {},
  menus: {},
  help_text: "Hibi — Estúdio de Tradução & IA BYOK",
};

function createDefaultOptions(): Options {
  return {
    HibiTheme: { ...DEFAULT_HIBI_THEME },
    Application: {
      SaveHistoryPath: "",
      HistoryFilterFavorites: false,
      OptionsPageIndex: 0,
      HistoryFilter: "",
      OnboardingCompleted: true,
    },
    Exceptions: {
      Disabled: [],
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
      EnableSlowerListening: true,
      OcrApiKey: "",
      LayoutIndicator: 0,
      EnableGuiTranslation: false,
      CopyAction: 0,
      SwitchMouseModeOnTrayClick: false,
      DefaultBrowserId: "",
      EnableMouseModeOnCtrl: false,
      RemoveLineBreaks: false,
      PreferredDomain: "com",
      MyMemoryEmail: "",
      LibreTranslateUrl: "",
      LibreTranslateApiKey: "",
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
      PopupTimeout: 0,
      PopupAutoHideEnabled: false,
      ColorBack: 15790320,
    },
    Internet: { ...DEFAULT_INTERNET_OPTIONS },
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
    OfflineDictionaries: [],
    Ocr: { OcrLanguage: 17, SaveImagePath: "", RequirePinnedSha256: false },
    Update: { ...DEFAULT_UPDATE_OPTIONS },
    DisabledServices: [],
    Proxy: { Password: "", Scheme: 0, Host: "", ProxyType: 0, Username: "", Port: 0 },
    DictionariesOrder: [14, 19, 29, 22, 10, 24, 17, 18, 20, 25, 26],
    DisabledLanguages: [],
    DisabledDictionaries: [],
    Dictionary: {
      ShowServicesPane: true,
      DictionaryZoom: -1,
      DictionaryExactSearch: true,
      AutoLookup: { ...DEFAULT_SINGLE_WORD_AUTO_LOOKUP },
    },
    LanguagePairs: [
      [17, 44],
      [44, 17],
    ],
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
      TextSize: 9,
      StartWithWindows: false,
      SingleInstanceFocusWindow: true,
      SingleInstanceForwardArgs: true,
      SingleInstanceNotifyOnFocus: true,
    },
    ServicesOrder: [1, 5, 31, 34, 32, 33, 30, 28, 11, 12, 13, 26],
    AutoDetection: {
      LanguageFirst: 44,
      LanguageSecond: 17,
      LanguageSpeechRecognition: 44,
    },
    AiServices: { ...DEFAULT_AI_SERVICES_CONFIG },
  };
}

let cachedAssets: RemoteBootstrapAssets | null = null;
let cachedOptions: Options | null = null;
let cachedHistory: HistoryEntry[] | null = null;
let activeAudioEl: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let webUpdateStatus: AppUpdateStatus = createInitialUpdateStatus(APP_VERSION);
let webLatestCheck: UpdateCheckResult | null = null;
let webCachedReleases: GitHubReleaseEntry[] = [];

function clearStoredInstallError(): void {
  try {
    window.localStorage.removeItem(STORAGE_LAST_INSTALL_ERROR_KEY);
  } catch {
  }
}

function loadStoredInstallError(): InstallErrorRecord | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_LAST_INSTALL_ERROR_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    const normalized = normalizeInstallErrorRecord(parsed);
    if (!normalized) {
      clearStoredInstallError();
      return null;
    }
    if (normalized.targetVersion && compareSemver(APP_VERSION, normalized.targetVersion) >= 0) {
      clearStoredInstallError();
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

async function fetchWebGithubReleases(
  repo: string,
  strictNotFound = false
): Promise<GitHubReleaseEntry[]> {
  const cleanRepo = normalizeGithubRepo(repo);
  try {
    const resp = await fetch(`/api/updates/releases?repo=${encodeURIComponent(cleanRepo)}`);
    const json = (await resp.json().catch(() => null)) as
      | { releases?: GitHubReleaseEntry[]; error?: string; not_found?: boolean; message?: string }
      | null;
    if (!resp.ok) {
      throw new Error(
        json?.error ||
          translateNow(
            "ui_errors.web_releases_failed",
            { status: resp.status },
            "Falha ao consultar releases ({status})"
          )
      );
    }
    if (json?.not_found && strictNotFound) {
      throw new Error(
        json.message ||
          translateNow(
            "ui_errors.web_releases_not_found",
            { repo: cleanRepo },
            "Repositório '{repo}' não encontrado ou sem releases publicadas."
          )
      );
    }
    const list = Array.isArray(json?.releases) ? json.releases : [];
    if (list.length > 0) {
      webCachedReleases = list;
    }
    return list;
  } catch (err) {
    if (err instanceof TypeError) {
      const [owner, name] = cleanRepo.split("/");
      const directResp = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases?per_page=10`,
        { headers: { Accept: "application/vnd.github+json" } }
      );
      if (!directResp.ok) {
        throw new Error(
          translateNow(
            "ui_errors.web_github_api_http",
            { status: directResp.status },
            "API do GitHub retornou HTTP {status}"
          )
        );
      }
      const raw = (await directResp.json()) as unknown;
      const list = Array.isArray(raw)
        ? raw
            .map((item) => normalizeGithubRelease(item))
            .filter((entry): entry is GitHubReleaseEntry => entry !== null)
        : [];
      if (list.length > 0) {
        webCachedReleases = list;
      }
      return list;
    }
    throw err;
  }
}

async function ensureBootstrapAssets(): Promise<RemoteBootstrapAssets> {
  if (cachedAssets) return cachedAssets;
  try {
    const resp = await fetch("/api/bootstrap/assets");
    if (resp.ok) {
      const data = (await resp.json()) as Partial<RemoteBootstrapAssets>;
      const remoteServices =
        Array.isArray(data.services) && data.services.length > 0
          ? data.services
          : FALLBACK_NATIVE_SERVICES;
      const services = remoteServices.some((s) => s.id === LOCAL_NMT_SERVICE_ID)
        ? remoteServices
        : [...remoteServices, LOCAL_NMT_SERVICE_META];
      cachedAssets = {
        languages: Array.isArray(data.languages) && data.languages.length > 0 ? data.languages : FALLBACK_LANGUAGES,
        ocr_languages: data.ocr_languages ?? FALLBACK_OCR_LANGUAGES,
        keyboard_layouts: data.keyboard_layouts ?? {},
        services,
      };
      return cachedAssets;
    }
  } catch {
  }
  cachedAssets = {
    languages: FALLBACK_LANGUAGES,
    ocr_languages: FALLBACK_OCR_LANGUAGES,
    keyboard_layouts: {},
    services: FALLBACK_NATIVE_SERVICES,
  };
  return cachedAssets;
}

let webMigratedPlaintextCount = 0;
let webStrippedCiphertextCount = 0;

function loadStoredOptions(): Options {
  if (cachedOptions) return cachedOptions;
  const defaults = createDefaultOptions();
  try {
    const raw = window.localStorage.getItem(STORAGE_OPTIONS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        const rec = parsed as Partial<Options>;
        const merged: Options = {
          ...defaults,
          ...rec,
          HibiTheme: { ...defaults.HibiTheme, ...(rec.HibiTheme ?? {}) },
          Application: { ...defaults.Application, ...(rec.Application ?? {}) },
          General: { ...defaults.General, ...(rec.General ?? {}) },
          HotKeys: { ...defaults.HotKeys, ...(rec.HotKeys ?? {}) },
          Advanced: { ...defaults.Advanced, ...(rec.Advanced ?? {}) },
          Appearance: { ...defaults.Appearance, ...(rec.Appearance ?? {}) },
          Internet: normalizeInternetOptions(rec.Internet),
          AutoDetection: { ...defaults.AutoDetection, ...(rec.AutoDetection ?? {}) },
          Dictionary: normalizeDictionaryOptions(rec.Dictionary),
          Ocr: { ...defaults.Ocr, ...(rec.Ocr ?? {}) },
          Update: normalizeUpdateOptions(rec.Update),
          AiServices: normalizeAiServicesConfig(rec.AiServices),
        };
        const { options: cleaned, strippedCount } = stripUnreadableCiphertextSecrets(merged);
        webStrippedCiphertextCount = strippedCount;
        const legacySecretCount = countSecretFieldsInOptions(cleaned).total;
        if (legacySecretCount > 0 || strippedCount > 0) {
          webMigratedPlaintextCount = legacySecretCount;
          try {
            window.localStorage.setItem(
              STORAGE_OPTIONS_KEY,
              JSON.stringify(redactOptionsSecretsForStorage(cleaned))
            );
          } catch {
          }
        }
        cachedOptions = cleaned;
        return cleaned;
      }
    }
  } catch {
  }
  cachedOptions = defaults;
  return defaults;
}

function persistOptions(next: Options): Options {
  const normalized: Options = {
    ...next,
    Internet: normalizeInternetOptions(next.Internet),
    Dictionary: normalizeDictionaryOptions(next.Dictionary),
    Update: normalizeUpdateOptions(next.Update),
    AiServices: normalizeAiServicesConfig(next.AiServices),
  };
  cachedOptions = normalized;
  webMigratedPlaintextCount = 0;
  webStrippedCiphertextCount = 0;
  try {
    window.localStorage.setItem(
      STORAGE_OPTIONS_KEY,
      JSON.stringify(redactOptionsSecretsForStorage(normalized))
    );
  } catch {
  }
  return normalized;
}

registerWebHistoryCacheInvalidator(() => {
  cachedHistory = null;
});

function loadStoredHistory(): HistoryEntry[] {
  if (cachedHistory) return cachedHistory;
  try {
    const raw = window.localStorage.getItem(STORAGE_HISTORY_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        cachedHistory = parsed as HistoryEntry[];
        return cachedHistory;
      }
    }
  } catch {
  }
  cachedHistory = [];
  return cachedHistory;
}

function persistHistory(entries: HistoryEntry[]): HistoryEntry[] {
  cachedHistory = entries;
  try {
    window.localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(entries));
  } catch {
  }
  try {
    emitWebBusEvent("hibi://history-updated", entries);
  } catch {
  }
  return entries;
}

function buildBootstrapPayload(options: Options, assets: RemoteBootstrapAssets): BootstrapPayload {
  const langCount = Math.max(80, assets.languages.length + 2);
  const aiMetas = aiServicesToServiceMetas(options.AiServices, langCount);
  const services: ServiceMeta[] = [...assets.services, ...aiMetas];
  const secretCount = countSecretFieldsInOptions(options).total;
  return {
    options,
    theme: null,
    available_themes: ["Flat Dark", "Holo Light", "Holo Dark"],
    locale: DEFAULT_LOCALE,
    available_locales: ["Portuguese (Brazilian)", "English"],
    languages: assets.languages,
    keyboard_layouts: assets.keyboard_layouts,
    ocr_languages: assets.ocr_languages,
    ui_icons: {},
    services,
    history_plugins: [],
    license_text: "Hibi Desktop Companion",
    data_dir: "browser-local-storage",
    secret_storage: {
      protectedAtRest: true,
      backend: "web-session-only",
      encryptedFieldCount: secretCount,
      migratedPlaintextCount: webMigratedPlaintextCount,
      unreadableCount: webStrippedCiphertextCount,
    },
  };
}

function getLangInfo(langId: number, assets: RemoteBootstrapAssets): LanguageInfo {
  return (
    assets.languages.find((l) => l.id === langId) ?? {
      id: langId,
      name: langId === 1 ? "Auto" : "English",
      code: langId === 1 ? "auto" : "en",
    }
  );
}

function stopWebAudio(): void {
  if (activeAudioEl) {
    activeAudioEl.pause();
    activeAudioEl.src = "";
    activeAudioEl = null;
  }
  if (activeAudioUrl) {
    URL.revokeObjectURL(activeAudioUrl);
    activeAudioUrl = null;
  }
  voiceSupport.stop();
}

async function playAudioBytes(bytes: Uint8Array, mimeType: string): Promise<boolean> {
  stopWebAudio();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType || "audio/mpeg" });
  const url = URL.createObjectURL(blob);
  activeAudioUrl = url;
  const audio = new Audio(url);
  activeAudioEl = audio;
  audio.addEventListener("ended", () => {
    stopWebAudio();
  });
  await audio.play();
  return true;
}

function findAiServiceByNumericId(
  options: Options,
  numericId: number
): AiServiceConfig | null {
  const list = options.AiServices?.services ?? [];
  return list.find((s) => s.numericId === numericId) ?? null;
}

async function postByokJson<T>(
  endpoint: string,
  payload: Record<string, unknown>,
  directFallback: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const policyPayload =
    "resilience" in payload
      ? payload
      : {
          ...payload,
          resilience: internetOptionsToResiliencePolicy(loadStoredOptions().Internet),
        };
  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(policyPayload),
      signal,
    });
    if (resp.status === 404) {
      return await directFallback();
    }
    const data: unknown = await resp.json().catch(() => null);
    if (!resp.ok) {
      const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
      const msg =
        rec && typeof rec.error === "string" && rec.error.trim()
          ? rec.error
          : `HTTP ${resp.status}`;
      const headerRetryAfter = extractRetryAfterMs(resp.headers);
      const bodyRetryAfter =
        rec && typeof rec.retryAfterMs === "number" && Number.isFinite(rec.retryAfterMs)
          ? rec.retryAfterMs
          : null;
      const retryAfterMs = headerRetryAfter ?? bodyRetryAfter;
      const attempts =
        rec && typeof rec.attempts === "number" && Number.isFinite(rec.attempts)
          ? rec.attempts
          : 1;
      const retryable =
        rec && typeof rec.retryable === "boolean"
          ? rec.retryable
          : resp.status === 429 || resp.status >= 500;
      const circuitOpen = Boolean(rec?.circuitOpen);
      throw new ResilientHttpError({
        message: msg,
        statusCode: resp.status,
        retryAfterMs,
        attempts,
        retryable,
        timedOut: resp.status === 504,
        circuitOpen,
      });
    }
    return data as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    if (err instanceof TypeError) {
      return await directFallback();
    }
    throw err;
  }
}

export interface WebStreamDeltaInfo {
  delta: string;
  ttftMs: number;
  chunkCount: number;
}

export interface WebStreamTranslateArgs {
  serviceId: number;
  text: string;
  fromLang: number;
  toLang: number;
  signal?: AbortSignal;
}

/**
 * Executes a real-time streaming translation in Web / Express runtime.
 *
 * - For BYOK AI services (`serviceId > AI_SERVICE_ID_BASE`), connects to the
 *   Express SSE proxy (`POST /api/byok/translate/stream`) and emits deltas as
 *   tokens arrive. Transparently falls back to direct browser streaming
 *   (`runAiTranslationStream`) when hosted statically without Express (`404`
 *   or unreachable local proxy).
 * - For native non-AI services, delegates to the existing `translate_text` path.
 */
export async function streamTranslateWebRuntime(
  args: WebStreamTranslateArgs,
  onDelta?: (info: WebStreamDeltaInfo) => void
): Promise<TranslationOutput> {
  const { serviceId, text, fromLang, toLang, signal } = args;
  if (serviceId === LOCAL_NMT_SERVICE_ID) {
    const opts = loadStoredOptions();
    const assets = await ensureBootstrapAssets();
    const processed = opts.Advanced.RemoveLineBreaks
      ? text.replace(/\r?\n/g, " ")
      : text;
    const fromCode = resolveHibiLangIdToNmtCode(fromLang, assets.languages);
    const toCode = resolveHibiLangIdToNmtCode(toLang, assets.languages);
    const res = await translateLocalNmt({
      text: processed,
      fromCode,
      toCode,
      signal,
      onDelta: (delta, ttftMs, chunkCount) => {
        onDelta?.({ delta, ttftMs, chunkCount });
      },
    });
    return {
      service_id: LOCAL_NMT_SERVICE_ID,
      service_name: LOCAL_NMT_SERVICE_META.name,
      translation: res.translation,
      source_language: fromLang,
      target_language: toLang,
      data: `${res.backendLabel} · ${res.latencyMs}ms`,
      service_link: "",
      error: null,
    };
  }
  if (serviceId <= AI_SERVICE_ID_BASE) {
    return invokeWebRuntime<TranslationOutput>("translate_text", {
      serviceId,
      text,
      fromLang,
      toLang,
      signal,
    });
  }

  const opts = loadStoredOptions();
  const assets = await ensureBootstrapAssets();
  const processed = opts.Advanced.RemoveLineBreaks
    ? text.replace(/\r?\n/g, " ")
    : text;

  const svc = findAiServiceByNumericId(opts, serviceId);
  if (!svc) {
    throw new Error(
      translateNow(
        "ui_errors.web_ai_service_not_found",
        { serviceId },
        "Serviço de IA #{serviceId} não encontrado."
      )
    );
  }

  const fromInfo = getLangInfo(fromLang, assets);
  const toInfo = getLangInfo(toLang, assets);
  const resilience = internetOptionsToResiliencePolicy(opts.Internet);

  const buildOutput = (translation: string): TranslationOutput => ({
    service_id: svc.numericId,
    service_name: svc.name,
    translation,
    source_language: fromLang,
    target_language: toLang,
    data: svc.model ? `${svc.provider} · ${svc.model}` : svc.provider,
    service_link: "",
    error: null,
  });

  const runDirectStream = async (): Promise<TranslationOutput> => {
    const res = await runAiTranslationStream(
      svc,
      processed,
      fromInfo.name,
      toInfo.name,
      {
        onDelta: (info) => {
          onDelta?.(info);
        },
      },
      {
        resilience,
        circuitKey: `ai:${svc.id}`,
        signal,
      }
    );
    return buildOutput(res.text);
  };

  let receivedAnyDelta = false;
  try {
    const resp = await fetch("/api/byok/translate/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        service: svc,
        text: processed,
        sourceLangName: fromInfo.name,
        targetLangName: toInfo.name,
        resilience,
      }),
      signal,
    });

    if (resp.status === 404) {
      return await runDirectStream();
    }

    if (!resp.ok) {
      const data: unknown = await resp.json().catch(() => null);
      const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
      const msg =
        rec && typeof rec.error === "string" && rec.error.trim()
          ? rec.error
          : `HTTP ${resp.status}`;
      const headerRetryAfter = extractRetryAfterMs(resp.headers);
      const bodyRetryAfter =
        rec && typeof rec.retryAfterMs === "number" && Number.isFinite(rec.retryAfterMs)
          ? rec.retryAfterMs
          : null;
      const retryAfterMs = headerRetryAfter ?? bodyRetryAfter;
      const attempts =
        rec && typeof rec.attempts === "number" && Number.isFinite(rec.attempts)
          ? rec.attempts
          : 1;
      const retryable =
        rec && typeof rec.retryable === "boolean"
          ? rec.retryable
          : resp.status === 429 || resp.status >= 500;
      const circuitOpen = Boolean(rec?.circuitOpen);
      throw new ResilientHttpError({
        message: msg,
        statusCode: resp.status,
        retryAfterMs,
        attempts,
        retryable,
        timedOut: resp.status === 504,
        circuitOpen,
      });
    }

    const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.includes("application/json")) {
      const json = (await resp.json()) as { translation?: unknown };
      const fullText = typeof json.translation === "string" ? json.translation.trim() : "";
      return buildOutput(fullText);
    }

    if (!resp.body) {
      return await runDirectStream();
    }

    const reader = resp.body.getReader();
    const parser = new SseEventParser();
    const startedAt = Date.now();
    let accumulated = "";
    let finalTranslation: string | null = null;
    let streamError: ResilientHttpError | null = null;
    let localChunks = 0;

    const handleSseEvents = (events: ReturnType<SseEventParser["feedBytes"]>) => {
      for (const evt of events) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(evt.data);
        } catch {
          continue;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
        const payload = parsed as Record<string, unknown>;

        if (evt.event === "delta") {
          const delta = typeof payload.delta === "string" ? payload.delta : "";
          if (!delta) continue;
          receivedAnyDelta = true;
          accumulated += delta;
          localChunks++;
          const ttftMs =
            typeof payload.ttftMs === "number" && Number.isFinite(payload.ttftMs)
              ? payload.ttftMs
              : Math.max(1, Date.now() - startedAt);
          const chunkCount =
            typeof payload.chunkCount === "number" && Number.isFinite(payload.chunkCount)
              ? payload.chunkCount
              : localChunks;
          onDelta?.({ delta, ttftMs, chunkCount });
        } else if (evt.event === "done") {
          if (typeof payload.translation === "string") {
            finalTranslation = payload.translation;
          }
        } else if (evt.event === "error") {
          const msg =
            typeof payload.error === "string" && payload.error.trim()
              ? payload.error.trim()
              : "Streaming translation failed.";
          const statusCode =
            typeof payload.statusCode === "number" && Number.isFinite(payload.statusCode)
              ? payload.statusCode
              : null;
          const retryAfterMs =
            typeof payload.retryAfterMs === "number" && Number.isFinite(payload.retryAfterMs)
              ? payload.retryAfterMs
              : null;
          const circuitOpen = Boolean(payload.circuitOpen);
          streamError = new ResilientHttpError({
            message: msg,
            statusCode,
            retryAfterMs,
            attempts: 1,
            retryable: statusCode === 429 || (statusCode !== null && statusCode >= 500),
            timedOut: statusCode === 504,
            circuitOpen,
          });
        }
      }
    };

    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        throw new DOMException("Translation stream aborted.", "AbortError");
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      while (true) {
        if (signal?.aborted) {
          throw new DOMException("Translation stream aborted.", "AbortError");
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          handleSseEvents(parser.feedBytes(value));
          if (streamError) {
            throw streamError;
          }
        }
      }
      handleSseEvents(parser.flush());
      if (streamError) {
        throw streamError;
      }
    } finally {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be cancelled/released
      }
    }

    const resolved = (finalTranslation ?? accumulated).trim();
    return buildOutput(resolved);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    if (err instanceof TypeError && !receivedAnyDelta) {
      return await runDirectStream();
    }
    throw err;
  }
}

export async function invokeWebRuntime<T>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> {
  const a = args ?? {};

  switch (cmd) {
    case "get_bootstrap_state": {
      const [opts, assets] = [loadStoredOptions(), await ensureBootstrapAssets()];
      return buildBootstrapPayload(opts, assets) as T;
    }

    case "save_options": {
      const next = a.options as Options;
      if (next?.HotKeys) {
        const hkValidation = validateHotkeysForSave(next.HotKeys);
        if (!hkValidation.ok) {
          throw new Error(
            hkValidation.summaryMessage ||
              translateNow(
                "ui_errors.web_hotkey_conflict_blocks_save",
                undefined,
                "Conflito de atalho bloqueante impede salvar as configurações."
              )
          );
        }
      }
      const saved = persistOptions(next);
      const assets = await ensureBootstrapAssets();
      const payload = buildBootstrapPayload(saved, assets);
      try {
        emitWebBusEvent("hibi://options-updated", payload);
      } catch {
      }
      return payload as T;
    }

    case "save_hibi_theme": {
      const theme = a.theme as HibiThemeConfig;
      const opts = loadStoredOptions();
      const saved = persistOptions({ ...opts, HibiTheme: theme });
      return saved.HibiTheme as T;
    }

    case "reset_options_defaults": {
      const saved = persistOptions(createDefaultOptions());
      const assets = await ensureBootstrapAssets();
      return buildBootstrapPayload(saved, assets) as T;
    }

    case "translate_text": {
      const serviceId = Number(a.serviceId ?? 1);
      const text = String(a.text ?? "");
      const fromLang = Number(a.fromLang ?? 1);
      const toLang = Number(a.toLang ?? 44);
      const signal = a.signal instanceof AbortSignal ? a.signal : undefined;
      const opts = loadStoredOptions();
      const assets = await ensureBootstrapAssets();
      const processed = opts.Advanced.RemoveLineBreaks
        ? text.replace(/\r?\n/g, " ")
        : text;

      if (serviceId === LOCAL_NMT_SERVICE_ID) {
        const fromCode = resolveHibiLangIdToNmtCode(fromLang, assets.languages);
        const toCode = resolveHibiLangIdToNmtCode(toLang, assets.languages);
        const nmt = await translateLocalNmt({
          text: processed,
          fromCode,
          toCode,
          signal,
        });
        const output: TranslationOutput = {
          service_id: LOCAL_NMT_SERVICE_ID,
          service_name: LOCAL_NMT_SERVICE_META.name,
          translation: nmt.translation,
          source_language: fromLang,
          target_language: toLang,
          data: `${nmt.backendLabel} · ${nmt.latencyMs}ms`,
          service_link: "",
          error: null,
        };
        return output as T;
      }

      if (serviceId > AI_SERVICE_ID_BASE) {
        const svc = findAiServiceByNumericId(opts, serviceId);
        if (!svc) {
          throw new Error(
            translateNow(
              "ui_errors.web_ai_service_not_found",
              { serviceId },
              "Serviço de IA #{serviceId} não encontrado."
            )
          );
        }
        const fromInfo = getLangInfo(fromLang, assets);
        const toInfo = getLangInfo(toLang, assets);
        const rawCtx = Array.isArray(a.contextWindow) ? a.contextWindow : [];
        const contextWindow = rawCtx
          .filter(
            (item): item is { source: string; target: string } =>
              Boolean(item) &&
              typeof item === "object" &&
              typeof (item as Record<string, unknown>).source === "string" &&
              typeof (item as Record<string, unknown>).target === "string"
          )
          .slice(-3);
        const res = await postByokJson<{ translation: string }>(
          "/api/byok/translate",
          {
            service: svc,
            text: processed,
            sourceLangName: fromInfo.name,
            targetLangName: toInfo.name,
            ...(contextWindow.length > 0 ? { contextWindow } : {}),
          },
          async () => ({
            translation: await runAiTranslation(svc, processed, fromInfo.name, toInfo.name, {
              resilience: internetOptionsToResiliencePolicy(opts.Internet),
              signal,
              ...(contextWindow.length > 0 ? { contextWindow } : {}),
            }),
          }),
          signal
        );
        const output: TranslationOutput = {
          service_id: svc.numericId,
          service_name: svc.name,
          translation: res.translation,
          source_language: fromLang,
          target_language: toLang,
          data: svc.model ? `${svc.provider} · ${svc.model}` : svc.provider,
          service_link: "",
          error: null,
        };
        return output as T;
      }

      const resp = await fetch("/api/services/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceId,
          text: processed,
          fromLang,
          toLang,
          preferredDomain: opts.Advanced.PreferredDomain || "com",
          myMemoryEmail: opts.Advanced.MyMemoryEmail || "",
          libreTranslateUrl: opts.Advanced.LibreTranslateUrl || "",
          libreTranslateApiKey: opts.Advanced.LibreTranslateApiKey || "",
          resilience: internetOptionsToResiliencePolicy(opts.Internet),
        }),
        signal,
      });
      const json = (await resp.json().catch(() => null)) as TranslationOutput | { error?: string } | null;
      if (!resp.ok || !json || !("service_id" in json)) {
        const nativeMeta = assets.services.find((s) => s.id === serviceId);
        const errText =
          json && "error" in json && typeof json.error === "string"
            ? json.error
            : translateNow(
                "ui_errors.web_native_translate_failed",
                {
                  service:
                    nativeMeta?.name ??
                    translateNow("ui_errors.web_native_service_lower", undefined, "serviço nativo"),
                },
                "Falha ao traduzir com {service}."
              );
        const fallbackOut: TranslationOutput = {
          service_id: serviceId,
          service_name:
            nativeMeta?.name ??
            translateNow("ui_errors.web_native_service_title", undefined, "Serviço Nativo"),
          translation: "",
          source_language: fromLang,
          target_language: toLang,
          data: "",
          service_link: "",
          error: errText,
        };
        return fallbackOut as T;
      }
      return json as T;
    }

    case "transform_text": {
      const text = String(a.text ?? "");
      if (!text.trim()) {
        return {
          output: "",
          engineLabel: translateNow("ui_errors.web_local_engine", undefined, "Motor Local"),
          isAi: false,
        } as T;
      }
      const mode: TransformMode = a.mode === "summarize" ? "summarize" : "rewrite";
      const summaryLength: SummaryLength =
        a.summaryLength === "short" || a.summaryLength === "medium" || a.summaryLength === "long"
          ? a.summaryLength
          : "medium";
      const rewriteStyle: RewriteStyle =
        a.rewriteStyle === "formal" ||
        a.rewriteStyle === "casual" ||
        a.rewriteStyle === "concise" ||
        a.rewriteStyle === "detailed" ||
        a.rewriteStyle === "simplified"
          ? a.rewriteStyle
          : "formal";
      const languageName = typeof a.languageName === "string" ? a.languageName : "";
      const aiServiceId = typeof a.aiServiceId === "string" ? a.aiServiceId : "";
      const signal = a.signal instanceof AbortSignal ? a.signal : undefined;

      if (aiServiceId && aiServiceId !== "local") {
        const opts = loadStoredOptions();
        const svc = (opts.AiServices?.services ?? []).find(
          (s) => s.id === aiServiceId && s.enabled
        );
        if (!svc) {
          throw new Error(
            translateNow(
              "ui_errors.web_ai_service_missing_or_disabled",
              undefined,
              "Serviço de IA selecionado não encontrado ou desativado."
            )
          );
        }
        const res = await postByokJson<{ output: string }>(
          "/api/byok/transform",
          {
            service: svc,
            text,
            mode,
            summaryLength,
            rewriteStyle,
            languageName,
          },
          async () => ({
            output: await runAiTextTransform(
              svc,
              { text, mode, summaryLength, rewriteStyle, languageName },
              { resilience: internetOptionsToResiliencePolicy(opts.Internet), signal }
            ),
          }),
          signal
        );
        return {
          output: res.output,
          engineLabel: svc.model ? `${svc.name} · ${svc.model}` : svc.name,
          isAi: true,
        } as T;
      }

      const output = runLocalTextTransform({
        text,
        mode,
        summaryLength,
        rewriteStyle,
        languageName,
      });
      return {
        output,
        engineLabel: translateNow(
          "ui_errors.web_local_engine_offline",
          undefined,
          "Motor Local (Offline)"
        ),
        isAi: false,
      } as T;
    }

    case "consensus_synthesize": {
      const sourceText = String(a.sourceText ?? "");
      const sourceLangName = typeof a.sourceLangName === "string" ? a.sourceLangName : "Auto";
      const targetLangName = typeof a.targetLangName === "string" ? a.targetLangName : "English";
      const aiServiceId = typeof a.aiServiceId === "string" ? a.aiServiceId : "";
      const signal = a.signal instanceof AbortSignal ? a.signal : undefined;
      const rawCandidates = Array.isArray(a.candidates) ? a.candidates : [];
      const candidates: ConsensusCandidate[] = [];
      for (const item of rawCandidates) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const text = typeof rec.text === "string" ? rec.text : "";
        if (!text.trim()) continue;
        candidates.push({
          id: typeof rec.id === "string" ? rec.id : `cand-${candidates.length}`,
          serviceId: typeof rec.serviceId === "number" ? rec.serviceId : candidates.length,
          serviceName: typeof rec.serviceName === "string" ? rec.serviceName : "Provider",
          text,
          isPrimary: Boolean(rec.isPrimary),
          isAi: Boolean(rec.isAi),
        });
      }

      const mbr = synthesizeLocalMbrConsensus(candidates);
      if (aiServiceId && aiServiceId !== "local" && candidates.length >= 2) {
        const opts = loadStoredOptions();
        const svc = (opts.AiServices?.services ?? []).find(
          (s) => s.id === aiServiceId && s.enabled
        );
        if (svc) {
          const res = await postByokJson<{ output: string }>(
            "/api/byok/consensus",
            {
              service: svc,
              sourceText,
              sourceLangName,
              targetLangName,
              candidates,
            },
            async () => ({
              output: await runAiConsensusSynthesis(
                svc,
                { sourceText, sourceLangName, targetLangName, candidates },
                { resilience: internetOptionsToResiliencePolicy(opts.Internet), signal }
              ),
            }),
            signal
          );
          return {
            text: res.output,
            engineLabel: svc.model ? `${svc.name} · ${svc.model}` : svc.name,
            isAi: true,
            method: "llm",
            contributors: candidates.map((c) => c.serviceName),
            agreementPercent: mbr.agreementPercent,
          } as T;
        }
      }

      return {
        text: mbr.text,
        engineLabel: translateNow(
          "ui_translate.consensus_local_mbr_label",
          undefined,
          "Local MBR Consensus"
        ),
        isAi: false,
        method: mbr.method,
        contributors: mbr.contributors,
        agreementPercent: mbr.agreementPercent,
      } as T;
    }

    case "dictionary_lookup": {
      const serviceId = Number(a.serviceId ?? 14);
      const text = String(a.text ?? "");
      const fromLang = Number(a.fromLang ?? 17);
      const toLang = Number(a.toLang ?? 44);
      const opts = loadStoredOptions();
      const assets = await ensureBootstrapAssets();

      if (serviceId > AI_SERVICE_ID_BASE) {
        const svc = findAiServiceByNumericId(opts, serviceId);
        if (!svc) {
          throw new Error(
            translateNow(
              "ui_errors.web_ai_search_service_not_found",
              { serviceId },
              "Serviço de Pesquisa IA #{serviceId} não encontrado."
            )
          );
        }
        const toInfo = getLangInfo(toLang, assets);
        const result = await postByokJson<AiWebSearchOutput>(
          "/api/byok/web-search",
          {
            service: svc,
            query: text,
            langName: toInfo.name,
          },
          () =>
            runAiWebSearch(svc, text, toInfo.name, {
              resilience: internetOptionsToResiliencePolicy(opts.Internet),
            })
        );
        const output: TranslationOutput = {
          service_id: svc.numericId,
          service_name: svc.name,
          translation: result.html,
          source_language: fromLang,
          target_language: toLang,
          data: result.serviceLink,
          service_link: result.serviceLink,
          error: null,
        };
        return output as T;
      }

      const resp = await fetch("/api/services/dictionary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceId,
          text,
          fromLang,
          toLang,
          preferredDomain: opts.Advanced.PreferredDomain || "com",
          resilience: internetOptionsToResiliencePolicy(opts.Internet),
        }),
      });
      const json = (await resp.json().catch(() => null)) as TranslationOutput | { error?: string } | null;
      if (!resp.ok || !json || !("service_id" in json)) {
        const nativeMeta = assets.services.find((s) => s.id === serviceId);
        const errText =
          json && "error" in json && typeof json.error === "string"
            ? json.error
            : translateNow(
                "ui_errors.web_native_dict_failed",
                {
                  service:
                    nativeMeta?.name ??
                    translateNow("ui_errors.web_native_dict_lower", undefined, "dicionário nativo"),
                },
                "Falha ao consultar {service}."
              );
        const fallbackOut: TranslationOutput = {
          service_id: serviceId,
          service_name:
            nativeMeta?.name ??
            translateNow("ui_errors.web_native_dict_title", undefined, "Dicionário Nativo"),
          translation: "",
          source_language: fromLang,
          target_language: toLang,
          data: "",
          service_link: "",
          error: errText,
        };
        return fallbackOut as T;
      }
      return json as T;
    }

    case "listen_tts": {
      if (activeAudioEl && !activeAudioEl.paused) {
        stopWebAudio();
        return false as T;
      }
      const text = String(a.text ?? "").trim();
      if (!text) return false as T;
      const langId = Number(a.langId ?? 17);
      const slower = Boolean(a.slower);
      const opts = loadStoredOptions();
      const assets = await ensureBootstrapAssets();
      const activeTts = getActiveExclusiveService(opts.AiServices, "tts");
      const langInfo = getLangInfo(langId, assets);

      if (activeTts) {
        const res = await postByokJson<{ audioBase64: string; mimeType: string }>(
          "/api/byok/tts",
          {
            service: activeTts,
            text,
            langCode: langInfo.code || "en",
            slower,
          },
          async () => {
            const direct = await runAiTts(activeTts, text, langInfo.code || "en", slower, {
              resilience: internetOptionsToResiliencePolicy(opts.Internet),
            });
            let binary = "";
            for (let i = 0; i < direct.audioBytes.length; i++) {
              binary += String.fromCharCode(direct.audioBytes[i]);
            }
            return { audioBase64: btoa(binary), mimeType: direct.mimeType };
          }
        );
        const bytes = base64ToBytes(res.audioBase64);
        const played = await playAudioBytes(bytes, res.mimeType);
        return played as T;
      }

      const voiceIdOverride =
        typeof a.voiceId === "string" && a.voiceId.trim() ? a.voiceId.trim() : null;
      const storedPrefs = readStoredVoicePreferences();
      const prefs = {
        ...storedPrefs,
        rate:
          typeof a.rate === "number" && Number.isFinite(a.rate)
            ? Math.max(0.5, Math.min(2.0, a.rate))
            : storedPrefs.rate,
        pitch:
          typeof a.pitch === "number" && Number.isFinite(a.pitch)
            ? Math.max(0.5, Math.min(2.0, a.pitch))
            : storedPrefs.pitch,
        volume:
          typeof a.volume === "number" && Number.isFinite(a.volume)
            ? Math.max(0.0, Math.min(1.0, a.volume))
            : storedPrefs.volume,
      };
      await voiceSupport.speakWithPreferences({
        text,
        langCode: langInfo.code || "en",
        voiceId: voiceIdOverride,
        slower,
        prefs,
        onEnd: () => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("hibi:tts-ended"));
          }
        },
        onError: () => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("hibi:tts-ended"));
          }
        },
      });
      return true as T;
    }

    case "list_native_voices": {
      const force = Boolean(a.forceRefresh);
      const voices = await voiceSupport.listVoices({ forceRefresh: force });
      const info = voiceSupport.getDiscoveryInfo();
      const response: ServerVoicesResponse = {
        platform: typeof navigator !== "undefined" ? navigator.platform || "web" : "web",
        engine: info.engine,
        backend: info.backend,
        nativeDiscovered: info.nativeDiscovered,
        oneCoreCount: info.oneCoreCount,
        sapi5Count: info.sapi5Count,
        elapsedMs: info.elapsedMs,
        voices,
      };
      return response as T;
    }

    case "speak_native_voice": {
      const rawReq = (a.request && typeof a.request === "object"
        ? (a.request as Record<string, unknown>)
        : a) as Record<string, unknown>;
      const text = typeof rawReq.text === "string" ? rawReq.text : "";
      const voiceId =
        typeof rawReq.voiceId === "string" && rawReq.voiceId.trim()
          ? rawReq.voiceId.trim()
          : null;
      const langCode =
        typeof rawReq.langCode === "string" && rawReq.langCode.trim()
          ? rawReq.langCode.trim()
          : undefined;
      const rate = typeof rawReq.rate === "number" ? rawReq.rate : undefined;
      const pitch = typeof rawReq.pitch === "number" ? rawReq.pitch : undefined;
      const volume = typeof rawReq.volume === "number" ? rawReq.volume : undefined;

      const handle = await voiceSupport.speak({
        text,
        voiceId,
        langCode,
        rate,
        pitch,
        volume,
        onEnd: () => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("hibi:tts-ended"));
          }
        },
        onError: () => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("hibi:tts-ended"));
          }
        },
      });
      const result: NativeVoiceSpeakResult = {
        spoken: Boolean(text.trim()),
        voiceId: handle.voice?.id ?? voiceId,
        voiceName: handle.voice?.name ?? null,
        engine: handle.engine,
      };
      return result as T;
    }

    case "stop_native_voice": {
      voiceSupport.stop();
      return undefined as T;
    }

    case "get_native_voice_status": {
      const status: NativeVoiceStatus = voiceSupport.getLocalStatus();
      return status as T;
    }

    case "get_platform_capabilities": {
      const qs = a.forceRefresh ? "?refresh=1" : "";
      const resp = await fetch(`/api/platform/capabilities${qs}`);
      if (!resp.ok) {
        throw new Error(
          translateNow(
            "ui_errors.web_platform_caps_failed",
            { status: resp.status },
            "Falha ao consultar capacidades da plataforma (HTTP {status})"
          )
        );
      }
      const data: unknown = await resp.json();
      return data as T;
    }

    case "get_plugin_docs": {
      return EMBEDDED_PLUGIN_DOCS_BUNDLE as T;
    }

    case "get_plugin_doc": {
      const slug = String(a.slug ?? "");
      const resolvedSlug = resolveInternalDocLink(slug, EMBEDDED_PLUGIN_DOCS_BUNDLE.docs);
      const found = resolvedSlug
        ? EMBEDDED_PLUGIN_DOCS_BUNDLE.docs.find((d) => d.slug === resolvedSlug) ?? null
        : null;
      return found as T;
    }

    case "search_plugin_docs": {
      const query = String(a.query ?? "");
      return searchPluginDocs(EMBEDDED_PLUGIN_DOCS_BUNDLE.docs, query) as T;
    }

    case "stop_tts": {
      stopWebAudio();
      return undefined as T;
    }

    case "recognize_speech_audio": {
      const audioBase64 = String(a.audioBase64 ?? "");
      const mimeType = String(a.mimeType ?? "audio/wav");
      const langId = Number(a.langId ?? 44);
      const opts = loadStoredOptions();
      const assets = await ensureBootstrapAssets();
      const activeStt = getActiveExclusiveService(opts.AiServices, "stt");
      if (!activeStt) {
        throw new Error(
          translateNow(
            "ui_errors.web_stt_no_active_service",
            undefined,
            "Nenhum serviço de Voz (STT) IA ativo. Ative um provedor STT em Configurações → Serviços."
          )
        );
      }
      const langInfo = getLangInfo(langId, assets);
      const langCode = langInfo.code === "auto" ? "" : langInfo.code;
      const res = await postByokJson<{ text: string }>(
        "/api/byok/stt",
        {
          service: activeStt,
          audioBase64,
          mimeType,
          langCode,
        },
        async () => ({
          text: await runAiStt(activeStt, base64ToBytes(audioBase64), mimeType, langCode, {
            resilience: internetOptionsToResiliencePolicy(opts.Internet),
          }),
        })
      );
      return res.text as T;
    }

    case "recognize_speech": {
      const opts = loadStoredOptions();
      const activeStt = getActiveExclusiveService(opts.AiServices, "stt");
      if (activeStt) {
        throw new Error(
          translateNow(
            "ui_errors.web_stt_use_mic_button",
            undefined,
            "Use o botão de microfone para gravar áudio para o serviço STT IA ativo."
          )
        );
      }
      throw new Error(
        translateNow(
          "ui_errors.web_stt_native_requires_desktop",
          undefined,
          "Reconhecimento de voz nativo requer o app desktop ou um serviço de Voz (STT) IA ativo em Configurações → Serviços."
        )
      );
    }

    case "ocr_recognize_image": {
      const imageBase64 = String(a.imageBase64 ?? "");
      const mimeType = String(a.mimeType ?? "image/png");
      const ocrLangId = Number(a.ocrLangId ?? 17);
      const opts = loadStoredOptions();
      const assets = await ensureBootstrapAssets();
      const activeOcr = getActiveExclusiveService(opts.AiServices, "ocr");
      if (!activeOcr) {
        const ocrLangCode = assets.ocr_languages[String(ocrLangId)] || "eng";
        const dataUrl = imageBase64.startsWith("data:")
          ? imageBase64
          : `data:${mimeType};base64,${imageBase64}`;
        const { recognizeImageWithTesseractWasm } = await import("./ocr/browserOcrEngine");
        const localRes = await recognizeImageWithTesseractWasm(dataUrl, ocrLangCode, 0, 0, {
          requirePinnedSha256: Boolean(opts.Ocr?.RequirePinnedSha256),
        });
        return localRes.text as T;
      }
      const langInfo = getLangInfo(ocrLangId, assets);
      const res = await postByokJson<{ text: string }>(
        "/api/byok/ocr",
        {
          service: activeOcr,
          imageBase64,
          mimeType,
          langHint: langInfo.name || "English",
        },
        async () => ({
          text: await runAiOcr(activeOcr, imageBase64, mimeType, langInfo.name || "English", {
            resilience: internetOptionsToResiliencePolicy(opts.Internet),
          }),
        })
      );
      return res.text as T;
    }

    case "ocr_recognize_image_structured": {
      const imageBase64 = String(a.imageBase64 ?? "");
      const mimeType = String(a.mimeType ?? "image/png");
      const ocrLangId = Number(a.ocrLangId ?? 17);
      const providerId = String(a.providerId ?? "native");
      const imageWidth = Number(a.imageWidth ?? 1000) || 1000;
      const imageHeight = Number(a.imageHeight ?? 1000) || 1000;
      const opts = loadStoredOptions();
      const assets = await ensureBootstrapAssets();
      const langInfo = getLangInfo(ocrLangId, assets);
      const ocrLangCode = assets.ocr_languages[String(ocrLangId)] || "eng";

      if (providerId.startsWith("byok:")) {
        const svcId = providerId.slice("byok:".length);
        const targetSvc = (opts.AiServices?.services ?? []).find(
          (s) => s.id === svcId && s.capability === "ocr"
        );
        if (!targetSvc) {
          throw new Error(
            translateNow(
              "ui_errors.web_ocr_ai_not_found",
              undefined,
              "Serviço OCR IA selecionado não foi encontrado em Configurações → Serviços."
            )
          );
        }
        const res = await postByokJson<OcrStructuredResult>(
          "/api/byok/ocr-structured",
          {
            service: targetSvc,
            imageBase64,
            mimeType,
            langHint: targetSvc.apiFormat === "ocr-space" ? ocrLangCode : langInfo.name || "English",
            imageWidth,
            imageHeight,
          },
          () =>
            runAiOcrStructured(
              targetSvc,
              imageBase64,
              mimeType,
              targetSvc.apiFormat === "ocr-space" ? ocrLangCode : langInfo.name || "English",
              imageWidth,
              imageHeight,
              { resilience: internetOptionsToResiliencePolicy(opts.Internet) }
            )
        );
        return res as T;
      }

      if (providerId === "google-lens") {
        const resp = await fetch("/api/ocr/google-lens", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64,
            languageCode: ocrLangCode,
            imageWidth,
            imageHeight,
            googleLensApiKey: (opts.Advanced?.GoogleLensApiKey ?? "").trim() || undefined,
            resilience: internetOptionsToResiliencePolicy(opts.Internet),
          }),
        });
        const json = (await resp.json().catch(() => null)) as
          | (OcrStructuredResult & { error?: undefined })
          | { error?: string }
          | null;
        if (!resp.ok || !json || "error" in json) {
          throw new Error(
            (json && "error" in json && typeof json.error === "string" && json.error) ||
              translateNow(
                "ui_errors.web_ocr_google_lens_failed",
                { status: resp.status },
                "Google Lens OCR falhou (HTTP {status})."
              )
          );
        }
        return json as T;
      }

      if (providerId === "ocr-space-default") {
        const key = (opts.Advanced?.OcrApiKey || "").trim();
        if (!key) {
          throw new Error(
            translateNow(
              "ui_errors.web_ocr_space_key_missing",
              undefined,
              "Configure sua chave OCR.Space em Configurações → Avançado ou adicione um provedor OCR IA em Configurações → Serviços."
            )
          );
        }
        const syntheticSvc: AiServiceConfig = {
          id: "ocr-space-default",
          numericId: 99999,
          name: translateNow(
            "ui_errors.web_ocr_space_default_name",
            undefined,
            "OCR.Space (Padrão)"
          ),
          provider: "ocr-space",
          capability: "ocr",
          apiFormat: "ocr-space",
          baseUrl: "https://api.ocr.space/parse/image",
          apiKey: key,
          authMode: "none",
          model: "engine2",
          enabled: true,
          customHeaders: [],
          createdAt: "",
          updatedAt: "",
        };
        const res = await postByokJson<OcrStructuredResult>(
          "/api/byok/ocr-structured",
          {
            service: syntheticSvc,
            imageBase64,
            mimeType,
            langHint: ocrLangCode,
            imageWidth,
            imageHeight,
          },
          () =>
            runAiOcrStructured(
              syntheticSvc,
              imageBase64,
              mimeType,
              ocrLangCode,
              imageWidth,
              imageHeight,
              { resilience: internetOptionsToResiliencePolicy(opts.Internet) }
            )
        );
        return res as T;
      }

      try {
        const resp = await fetch("/api/ocr/native", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64,
            languageCode: ocrLangCode,
            imageWidth,
            imageHeight,
          }),
        });
        if (resp.ok) {
          const json: unknown = await resp.json().catch(() => null);
          if (
            json &&
            typeof json === "object" &&
            "text" in json &&
            "lines" in json &&
            Array.isArray((json as { lines?: unknown }).lines)
          ) {
            return json as T;
          }
        }
      } catch {
      }
      throw new Error("__WEB_LOCAL_OCR_FALLBACK__");
    }

    case "test_ai_service": {
      const service = a.service as AiServiceConfig;
      const opts = loadStoredOptions();
      const result = await postByokJson<AiTestResult>(
        "/api/byok/test",
        { service },
        () =>
          testAiService(service, {
            resilience: internetOptionsToResiliencePolicy(opts.Internet),
          })
      );
      return result as T;
    }

    case "fetch_ai_models": {
      const service = a.service as AiServiceConfig;
      const opts = loadStoredOptions();
      const res = await postByokJson<{ models: string[] }>(
        "/api/byok/models",
        { service },
        async () => ({
          models: await fetchAiModels(service, {
            resilience: internetOptionsToResiliencePolicy(opts.Internet),
          }),
        })
      );
      return res.models as T;
    }

    case "get_history": {
      return loadStoredHistory() as T;
    }

    case "add_history_item": {
      const source = String(a.source ?? "").trim();
      const serviceId = Number(a.serviceId ?? 1);
      const fromLang = Number(a.fromLang ?? 1);
      const toLang = Number(a.toLang ?? 44);
      const translation = String(a.translation ?? "");
      const favorite = a.favorite === null || a.favorite === undefined ? null : Boolean(a.favorite);
      const list = [...loadStoredHistory()];
      if (!source) return list as T;
      const idx = list.findIndex(([s]) => s === source);
      if (idx >= 0) {
        const [entry] = list.splice(idx, 1);
        const nextFav = favorite !== null ? favorite : entry[2];
        const trs = [...entry[1]];
        const trIdx = trs.findIndex(
          ([sid, f, t]) => sid === serviceId && f === fromLang && t === toLang
        );
        if (trIdx >= 0) trs[trIdx] = [serviceId, fromLang, toLang, translation];
        else trs.push([serviceId, fromLang, toLang, translation]);
        list.push([source, trs, nextFav]);
      } else {
        list.push([source, [[serviceId, fromLang, toLang, translation]], Boolean(favorite)]);
      }
      return persistHistory(list) as T;
    }

    case "toggle_history_favorite": {
      const source = String(a.source ?? "");
      const favorite = Boolean(a.favorite);
      const list = loadStoredHistory().map((entry): HistoryEntry =>
        entry[0] === source ? [entry[0], entry[1], favorite] : entry
      );
      return persistHistory(list) as T;
    }

    case "delete_history_item": {
      const index = Number(a.index ?? -1);
      const list = [...loadStoredHistory()];
      if (index >= 0 && index < list.length) list.splice(index, 1);
      return persistHistory(list) as T;
    }

    case "clear_history": {
      return persistHistory([]) as T;
    }

    case "set_clipboard": {
      const text = String(a.text ?? "");
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text).catch(() => {});
      }
      return true as T;
    }

    case "replace_selection": {
      const text = String(a.text ?? "");
      const preserveClipboard = a.preserveClipboard !== false;
      const restoreDelayMs =
        typeof a.restoreDelayMs === "number" ? a.restoreDelayMs : 150;
      const res = await executeWithClipboardPreservation(
        text,
        { preserveClipboard, restoreDelayMs },
        {
          readClipboard: async () => {
            if (!navigator.clipboard?.readText) return null;
            return navigator.clipboard.readText().catch(() => null);
          },
          writeClipboard: async (value: string) => {
            if (!navigator.clipboard?.writeText) return false;
            return navigator.clipboard
              .writeText(value)
              .then(() => true)
              .catch(() => false);
          },
          paste: async () => {
            // Browser security prevents OS-level Ctrl+V; caller uses DOM in-place replace when available
          },
          sleep: (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms)),
        }
      );
      return res.clipboardRestored as T;
    }

    case "get_clipboard": {
      if (navigator.clipboard?.readText) {
        const txt = await navigator.clipboard.readText().catch(() => "");
        return txt as T;
      }
      return "" as T;
    }

    case "format_hotkey": {
      return formatHkLocal(Number(a.code ?? 0)) as T;
    }

    case "toggle_mouse_mode": {
      const opts = loadStoredOptions();
      const nextVal =
        typeof a.enabled === "boolean" ? a.enabled : !opts.General.MouseModeOn;
      persistOptions({
        ...opts,
        General: { ...opts.General, MouseModeOn: nextVal },
      });
      return nextVal as T;
    }

    case "autocomplete_text": {
      return [] as T;
    }

    case "spellcheck_text": {
      const text = typeof a.text === "string" ? a.text : "";
      const rawLangCode = typeof a.langCode === "string" ? a.langCode : "auto";
      const opts = loadStoredOptions();
      const provider = normalizeSpellcheckProvider(a.provider ?? opts.General.SpellCheckProvider);
      const signal = a.signal instanceof AbortSignal ? a.signal : undefined;
      if (!text.trim()) {
        const empty: SpellcheckResponse = {
          matches: [],
          engine: provider === "yandex" ? "Yandex Speller" : "System",
          language: rawLangCode || "auto",
          offline: provider === "system",
        };
        return empty as T;
      }
      const langCode = resolveSpellcheckRequestLanguage(text, rawLangCode);
      const resp = await fetch("/api/spellcheck", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, langCode, provider }),
        signal,
      });
      const json: unknown = await resp.json().catch(() => null);
      if (!resp.ok || !json || typeof json !== "object") {
        throw new Error(
          translateNow(
            "ui_errors.web_spellcheck_failed",
            { status: resp.status },
            "Falha no corretor ortográfico (HTTP {status})"
          )
        );
      }
      return json as T;
    }

    case "spellcheck_available_languages": {
      try {
        const resp = await fetch("/api/spellcheck/languages");
        if (resp.ok) {
          const json = (await resp.json()) as { languages?: string[] };
          return (Array.isArray(json.languages) ? json.languages : []) as T;
        }
      } catch {
      }
      return [] as T;
    }

    case "spellcheck_add_word": {
      const word = typeof a.word === "string" ? a.word.trim().toLowerCase() : "";
      const langCode = typeof a.langCode === "string" ? a.langCode.trim() : undefined;
      if (!word) return false as T;
      const opts = loadStoredOptions();
      const current = normalizeCustomDictionary(opts.General.SpellCheckDictionary);
      if (!current.includes(word)) {
        persistOptions({
          ...opts,
          General: {
            ...opts.General,
            SpellCheckDictionary: [...current, word],
          },
        });
      }
      void fetch("/api/spellcheck/add-word", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ word, langCode }),
      }).catch(() => {});
      return true as T;
    }

    case "check_updates": {
      const opts = loadStoredOptions();
      const repo =
        typeof a.repo === "string" && a.repo.trim()
          ? normalizeGithubRepo(a.repo)
          : normalizeGithubRepo(opts.Update.GithubRepo);
      const includePrereleases =
        typeof a.includePrereleases === "boolean"
          ? a.includePrereleases
          : opts.Update.IncludePrereleases;

      const checkedAt = new Date().toISOString();
      webUpdateStatus = { ...webUpdateStatus, state: "checking", error: null };
      try {
        const releases = await fetchWebGithubReleases(repo, true);
        const result = evaluateUpdateCheck(releases, APP_VERSION, repo, includePrereleases);
        webLatestCheck = result;
        webUpdateStatus = {
          ...webUpdateStatus,
          state: result.update_available ? "available" : "up_to_date",
          current_version: APP_VERSION,
          latest_version: result.latest_version,
          release_name: result.release_name,
          changelog: result.changelog,
          release_url: result.release_url,
          published_at: result.published_at,
          asset_name: result.asset_name || null,
          asset_size: result.asset_size,
          downloaded_bytes: 0,
          total_bytes: result.asset_size,
          progress_percent: 0,
          downloaded_path: null,
          sha256_verified: false,
          ed25519_verified: false,
          signature_key_id: null,
          signature_status: result.signature_url ? "unverified" : "missing",
          error: null,
          last_checked_at: checkedAt,
          auto_restart_pending: false,
        };
        persistOptions({
          ...opts,
          Update: { ...opts.Update, LastCheckedAt: checkedAt },
        });
        return result as T;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        webUpdateStatus = {
          ...webUpdateStatus,
          state: "error",
          error: msg,
          last_checked_at: checkedAt,
        };
        throw new Error(msg);
      }
    }

    case "get_update_status": {
      const persistedInstallError = loadStoredInstallError();
      webUpdateStatus = {
        ...webUpdateStatus,
        last_install_error: persistedInstallError,
      };
      return { ...webUpdateStatus } as T;
    }

    case "dismiss_update_install_error": {
      clearStoredInstallError();
      webUpdateStatus = {
        ...webUpdateStatus,
        last_install_error: null,
      };
      return undefined as T;
    }

    case "reveal_update_artifact_cmd": {
      const targetPath = typeof a.path === "string" ? a.path.trim() : "";
      if (targetPath && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(targetPath).catch(() => {});
      }
      return undefined as T;
    }

    case "get_release_changelog": {
      const opts = loadStoredOptions();
      const repo =
        typeof a.repo === "string" && a.repo.trim()
          ? normalizeGithubRepo(a.repo)
          : normalizeGithubRepo(opts.Update.GithubRepo);
      try {
        const list = await fetchWebGithubReleases(repo);
        if (list.length > 0) return list as T;
      } catch {
      }
      return (webCachedReleases.length > 0 ? webCachedReleases : getLocalFallbackReleases()) as T;
    }

    case "download_update": {
      if (!webLatestCheck || !webLatestCheck.update_available) {
        throw new Error(
          translateNow(
            "ui_errors.web_update_none_available",
            undefined,
            "Nenhuma atualização disponível para download."
          )
        );
      }
      if (webLatestCheck.download_url && isAllowedGithubDownloadUrl(webLatestCheck.download_url)) {
        const anchor = document.createElement("a");
        anchor.href = webLatestCheck.download_url;
        anchor.rel = "noopener noreferrer";
        anchor.target = "_blank";
        if (webLatestCheck.asset_name) {
          anchor.download = webLatestCheck.asset_name;
        }
        anchor.click();
      }
      webUpdateStatus = {
        ...webUpdateStatus,
        state: "ready",
        downloaded_bytes: webLatestCheck.asset_size,
        total_bytes: webLatestCheck.asset_size,
        progress_percent: 100,
        downloaded_path: webLatestCheck.asset_name || webLatestCheck.download_url,
        sha256_verified: false,
        ed25519_verified: false,
        signature_key_id: null,
        signature_status: webLatestCheck.signature_url ? "unverified" : "missing",
        error: null,
      };
      return { ...webUpdateStatus } as T;
    }

    case "cancel_update_download": {
      if (webUpdateStatus.state === "downloading") {
        webUpdateStatus = {
          ...webUpdateStatus,
          state: "available",
          downloaded_bytes: 0,
          progress_percent: 0,
        };
      }
      return true as T;
    }

    case "install_update": {
      clearStoredInstallError();
      if (webLatestCheck?.download_url && isAllowedGithubDownloadUrl(webLatestCheck.download_url)) {
        const anchor = document.createElement("a");
        anchor.href = webLatestCheck.download_url;
        anchor.rel = "noopener noreferrer";
        anchor.target = "_blank";
        anchor.click();
      }
      webUpdateStatus = {
        ...webUpdateStatus,
        state: "installing",
        auto_restart_pending: false,
        last_install_error: null,
      };
      return undefined as T;
    }

    case "mark_whats_new_seen": {
      const ver = typeof a.version === "string" && a.version.trim() ? a.version.trim() : APP_VERSION;
      const opts = loadStoredOptions();
      persistOptions({
        ...opts,
        Update: { ...opts.Update, LastSeenVersion: ver },
      });
      return undefined as T;
    }

    case "set_hotkey_recording":
    case "set_window_topmost":
    case "close_window":
    case "reveal_window":
    case "resize_popup_smart":
    case "resize_popup_icons_smart":
    case "exit_app":
    case "show_main_window_cmd":
    case "open_external_url": {
      return undefined as T;
    }

    case "open_popup_at_cursor": {
      const text = String(a.text ?? "");
      if (text) {
        getWebRuntimeUiHandlers()?.openFloatingPopup(text, { reverse: Boolean(a.reverse) });
      }
      return undefined as T;
    }

    case "open_screen_capture": {
      const ui = getWebRuntimeUiHandlers();
      if (a.mode === "continuous") {
        ui?.openContinuousOcr?.();
      } else {
        ui?.openOcrWorkspace();
      }
      return undefined as T;
    }

    case "open_continuous_ocr_overlay":
    case "update_continuous_ocr_region":
    case "set_continuous_ocr_click_through": {
      return undefined as T;
    }

    case "get_continuous_ocr_region": {
      return null as T;
    }

    case "capture_continuous_ocr_frame": {
      return {
        changed: false,
        meanAbsDiff: 0,
        changedCellRatio: 0,
        width: Number(a.width ?? 0) || 0,
        height: Number(a.height ?? 0) || 0,
        imageBase64: null,
      } as T;
    }

    case "inspect_foreground_window":
    case "inspect_window_at_cursor": {
      return {
        executable: "",
        class_name: "",
        window_title: typeof document !== "undefined" ? document.title : "",
        allowed: true,
      } as T;
    }

    case "get_ocr_workspace_payload":
    case "get_captured_screen_meta":
    case "get_captured_screen_bytes": {
      return null as T;
    }

    case "get_system_health": {
      const started = performance.now();
      try {
        const resp = await fetch("/api/health", {
          method: "GET",
          cache: "no-store",
        });
        const data = (await resp.json().catch(() => null)) as SystemHealthSnapshot | null;
        if (data && typeof data === "object" && "status" in data && Array.isArray(data.subsystems)) {
          return {
            ...data,
            serverLatencyMs: Math.max(1, Math.round(performance.now() - started)),
          } as T;
        }
      } catch {
      }
      const fallback: SystemHealthSnapshot = {
        status: "unhealthy",
        version: APP_VERSION,
        checkedAt: new Date().toISOString(),
        uptimeSec: 0,
        serverLatencyMs: Math.max(1, Math.round(performance.now() - started)),
        runtime: "web-client",
        subsystems: [
          {
            id: "backend",
            label: translateNow(
              "ui_errors.web_local_server_label",
              undefined,
              "Servidor Local Hibi"
            ),
            status: "unhealthy",
            detail: translateNow(
              "ui_errors.web_backend_unavailable",
              undefined,
              "Servidor backend indisponível no momento."
            ),
          },
        ],
        circuits: sharedCircuitBreaker.listSnapshots(),
        retryMetrics: sharedRetryMetrics.getSnapshot(),
        providers: [],
      };
      return fallback as T;
    }

    case "run_health_checks": {
      const started = performance.now();
      const opts = loadStoredOptions();
      const resilience = internetOptionsToResiliencePolicy(opts.Internet);

      const rawNativeIds = Array.isArray(a.nativeServiceIds) ? a.nativeServiceIds : null;
      const nativeServiceIds = rawNativeIds
        ? rawNativeIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0 && id < AI_SERVICE_ID_BASE)
        : Array.from(
            new Set([
              ...(opts.General.ActiveServices ?? []),
              ...(opts.General.ActiveDictionaryServices ?? []),
            ])
          ).filter((id) => id > 0 && id < AI_SERVICE_ID_BASE);

      const rawAiIds = Array.isArray(a.aiServiceIds)
        ? a.aiServiceIds.filter((id): id is string => typeof id === "string")
        : null;
      const allAi = opts.AiServices?.services ?? [];
      const aiServices = rawAiIds
        ? allAi.filter((s) => rawAiIds.includes(s.id))
        : allAi.filter((s) => s.enabled);

      try {
        const resp = await fetch("/api/health/probe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            nativeServiceIds,
            aiServices,
            preferredDomain: opts.Advanced.PreferredDomain || "com",
            myMemoryEmail: opts.Advanced.MyMemoryEmail || "",
            libreTranslateUrl: opts.Advanced.LibreTranslateUrl || "",
            libreTranslateApiKey: opts.Advanced.LibreTranslateApiKey || "",
            resilience,
          }),
        });
        const data = (await resp.json().catch(() => null)) as
          | { snapshot?: SystemHealthSnapshot; probed?: ServiceHealthReport[]; error?: string }
          | null;
        if (resp.ok && data?.snapshot && Array.isArray(data.probed)) {
          return {
            snapshot: {
              ...data.snapshot,
              serverLatencyMs: Math.max(1, Math.round(performance.now() - started)),
            },
            probed: data.probed,
          } as T;
        }
        throw new Error(
          data?.error ||
            translateNow(
              "ui_errors.web_health_check_failed",
              { status: resp.status },
              "Falha ao executar health-check (HTTP {status})"
            )
        );
      } catch (err) {
        if (err instanceof TypeError) {
          const probed: ServiceHealthReport[] = await Promise.all(
            aiServices.map((svc) =>
              probeAiServiceHealth(svc, {
                resilience,
                circuitKey: `ai:${svc.id}`,
                circuitBreaker: sharedCircuitBreaker,
              })
            )
          );
          const subsystems = [
            {
              id: "backend",
              label: translateNow(
                "ui_errors.web_local_server_label",
                undefined,
                "Servidor Local Hibi"
              ),
              status: "degraded" as const,
              detail: translateNow(
                "ui_errors.web_browser_direct_fallback",
                undefined,
                "Execução direta no navegador (servidor indisponível)."
              ),
            },
          ];
          const snapshot: SystemHealthSnapshot = {
            status: aggregateSystemHealth(subsystems, probed),
            version: APP_VERSION,
            checkedAt: new Date().toISOString(),
            uptimeSec: 0,
            serverLatencyMs: Math.max(1, Math.round(performance.now() - started)),
            runtime: "web-client",
            subsystems,
            circuits: sharedCircuitBreaker.listSnapshots(),
            retryMetrics: sharedRetryMetrics.getSnapshot(),
            providers: probed,
          };
          return { snapshot, probed } as T;
        }
        throw err;
      }
    }

    case "reset_health_circuits": {
      const key = typeof a.key === "string" && a.key.trim() ? a.key.trim() : undefined;
      if (key) {
        sharedCircuitBreaker.reset(key);
      } else {
        sharedCircuitBreaker.resetAll();
      }
      try {
        const resp = await fetch("/api/health/reset-circuits", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify(key ? { key } : {}),
        });
        const data = (await resp.json().catch(() => null)) as
          | { ok?: boolean; snapshot?: SystemHealthSnapshot }
          | null;
        if (resp.ok && data?.snapshot) {
          return data.snapshot as T;
        }
      } catch {
      }
      return (await invokeWebRuntime<SystemHealthSnapshot>("get_system_health")) as T;
    }

    case "get_single_instance_status": {
      return browserSingleInstanceCoordinator.getStatus() as T;
    }

    case "consume_pending_single_instance": {
      return browserSingleInstanceCoordinator.consumePending() as T;
    }

    case "dispatch_single_instance_args": {
      const rawArgs = Array.isArray(a.args)
        ? a.args.filter((item): item is string => typeof item === "string")
        : [];
      const cwd =
        typeof a.cwd === "string" && a.cwd.trim()
          ? a.cwd.trim()
          : typeof window !== "undefined"
            ? window.location.pathname || "/"
            : "/";
      return browserSingleInstanceCoordinator.dispatchArgs(rawArgs, cwd, "ipc-dispatch") as T;
    }

    case "probe_google_free_health": {
      const action = typeof a.action === "string" ? a.action : "probe";
      const preferredDomain =
        typeof a.preferredDomain === "string" && a.preferredDomain.trim()
          ? a.preferredDomain.trim()
          : loadStoredOptions().Advanced.PreferredDomain || "com";
      const durationSec = typeof a.durationSec === "number" ? a.durationSec : 120;
      const resp = await fetch("/api/health/google-free", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ action, preferredDomain, durationSec }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data) {
        throw new Error(
          translateNow(
            "ui_errors.web_google_free_health_failed",
            { status: resp.status },
            "Falha ao consultar saúde do Google Free (HTTP {status})."
          )
        );
      }
      return data as T;
    }

    case "ocr_google_lens_structured": {
      const resp = await fetch("/api/ocr/google-lens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageBase64: a.imageBase64,
          imageWidth: a.imageWidth,
          imageHeight: a.imageHeight,
          languageCode: a.languageCode,
          googleLensApiKey:
            (loadStoredOptions().Advanced?.GoogleLensApiKey ?? "").trim() || undefined,
        }),
      });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok || !data) {
        throw new Error(
          data?.error ||
            translateNow(
              "ui_errors.web_google_lens_http",
              { status: resp.status },
              "Google Lens OCR retornou HTTP {status}."
            )
        );
      }
      return data as T;
    }

    case "translate_deepl_free": {
      const resp = await fetch("/api/services/deepl-free", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: a.text,
          sourceLang: a.sourceLang ?? "auto",
          targetLang: a.targetLang ?? "en",
        }),
      });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok || !data) {
        throw new Error(
          data?.error ||
            translateNow(
              "ui_errors.web_deepl_free_http",
              { status: resp.status },
              "DeepL Free retornou HTTP {status}."
            )
        );
      }
      return data as T;
    }

    case "test_libretranslate_connection": {
      const opts = loadStoredOptions();
      const baseUrl =
        typeof a.baseUrl === "string"
          ? a.baseUrl.trim()
          : (opts.Advanced.LibreTranslateUrl ?? "").trim();
      const apiKey =
        typeof a.apiKey === "string"
          ? a.apiKey.trim()
          : (opts.Advanced.LibreTranslateApiKey ?? "").trim();
      const resp = await fetch("/api/services/libretranslate/languages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl, apiKey }),
      });
      const data = (await resp.json().catch(() => null)) as
        | { ok?: boolean; message?: string; error?: string; instanceUrl?: string; latencyMs?: number; languageCount?: number }
        | null;
      if (!data) {
        return {
          ok: false,
          instanceUrl: baseUrl,
          latencyMs: 0,
          languageCount: 0,
          languages: [],
          message: translateNow(
            "ui_errors.web_libretranslate_test_failed",
            { status: resp.status },
            "Falha ao testar LibreTranslate (HTTP {status})."
          ),
        } as T;
      }
      if (typeof data.ok !== "boolean") {
        return {
          ok: false,
          instanceUrl: baseUrl,
          latencyMs: 0,
          languageCount: 0,
          languages: [],
          message:
            data.error ||
            translateNow(
              "ui_errors.web_libretranslate_http",
              { status: resp.status },
              "LibreTranslate retornou HTTP {status}."
            ),
        } as T;
      }
      return data as T;
    }

    case "search_wikimedia_commons": {
      const params = new URLSearchParams({
        q: typeof a.query === "string" ? a.query : "",
        filter: typeof a.filter === "string" ? a.filter : "all",
        sort: typeof a.sort === "string" ? a.sort : "relevance",
        offset: String(typeof a.offset === "number" ? Math.max(0, Math.floor(a.offset)) : 0),
        limit: String(typeof a.limit === "number" ? Math.max(1, Math.floor(a.limit)) : 24),
      });
      const resp = await fetch(`/api/wikimedia/search?${params.toString()}`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok || !data) {
        throw new Error(
          data?.error ||
            translateNow(
              "ui_errors.web_wikimedia_search_failed",
              { status: resp.status },
              "Falha na busca do Wikimedia Commons (HTTP {status})."
            )
        );
      }
      return data as T;
    }

    case "get_pdf_unicode_font": {
      const fontId = typeof a.fontId === "string" ? a.fontId.trim() : "";
      const resp = await fetch(`/api/fonts/pdf/${encodeURIComponent(fontId)}`, {
        method: "GET",
      });
      if (!resp.ok) {
        throw new Error(
          translateNow(
            "ui_errors.web_pdf_font_unavailable",
            { status: resp.status },
            "Fonte PDF indisponível (HTTP {status})."
          )
        );
      }
      const buf = new Uint8Array(await resp.arrayBuffer());
      let binary = "";
      for (let i = 0; i < buf.byteLength; i++) {
        binary += String.fromCharCode(buf[i]);
      }
      return {
        fontId,
        source: "remote",
        base64: btoa(binary),
        byteLength: buf.byteLength,
      } as T;
    }

    case "get_plugin_registry": {
      const qs = new URLSearchParams();
      if (a.syncGithub === true) qs.set("sync", "1");
      if (typeof a.githubRepo === "string" && a.githubRepo.trim()) {
        qs.set("repo", a.githubRepo.trim());
      }
      const resp = await fetch(`/api/plugins/registry${qs.toString() ? `?${qs.toString()}` : ""}`, {
        headers: { Accept: "application/json" },
      });
      if (!resp.ok) {
        throw new Error(
          translateNow(
            "ui_errors.web_plugin_registry_failed",
            { status: resp.status },
            "Falha ao carregar registro de plugins (HTTP {status})."
          )
        );
      }
      return (await resp.json()) as T;
    }

    case "validate_plugin_package": {
      const resp = await fetch("/api/plugins/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(a.bundle ?? a),
      });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok || !data) {
        throw new Error(
          data?.error ||
            translateNow(
              "ui_errors.web_plugin_validate_failed",
              { status: resp.status },
              "Falha ao validar pacote de plugin (HTTP {status})."
            )
        );
      }
      return data as T;
    }

    case "list_i18n_locales": {
      const resp = await fetch("/api/i18n/locales", {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!resp.ok) {
        return { locales: [] } as T;
      }
      return (await resp.json()) as T;
    }

    case "save_i18n_locale_override": {
      const code = typeof a.code === "string" ? a.code.trim() : "";
      const rawToml = typeof a.rawToml === "string" ? a.rawToml : "";
      const resp = await fetch(`/api/i18n/locales/${encodeURIComponent(code)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rawToml }),
      });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok) {
        throw new Error(
          data?.error ||
            translateNow(
              "ui_errors.web_i18n_save_failed",
              { status: resp.status },
              "Falha ao salvar idioma TOML (HTTP {status})."
            )
        );
      }
      return data as T;
    }

    case "delete_i18n_locale_override": {
      const code = typeof a.code === "string" ? a.code.trim() : "";
      const resp = await fetch(`/api/i18n/locales/${encodeURIComponent(code)}`, {
        method: "DELETE",
      });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok) {
        throw new Error(
          data?.error ||
            translateNow(
              "ui_errors.web_i18n_delete_failed",
              { status: resp.status },
              "Falha ao remover idioma TOML (HTTP {status})."
            )
        );
      }
      return data as T;
    }

    case "clear_single_instance_history": {
      browserSingleInstanceCoordinator.clearHistory();
      return undefined as T;
    }

    case "discover_local_ai_runtimes": {
      const ollamaUrl = typeof a.ollamaUrl === "string" ? a.ollamaUrl.trim() : undefined;
      const lmStudioUrl = typeof a.lmStudioUrl === "string" ? a.lmStudioUrl.trim() : undefined;
      const customUrl = typeof a.customUrl === "string" ? a.customUrl.trim() : undefined;
      const timeoutMs =
        typeof a.timeoutMs === "number" && Number.isFinite(a.timeoutMs)
          ? a.timeoutMs
          : 1200;
      try {
        const resp = await fetch("/api/local-ai/discover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ollamaUrl, lmStudioUrl, customUrl, timeoutMs }),
        });
        if (resp.ok) {
          return (await resp.json()) as T;
        }
      } catch {
        // Fallback to direct browser probe if running without Express backend
      }
      const report: LocalDiscoveryReport = await discoverLocalAiRuntimes({
        ollamaUrl,
        lmStudioUrl,
        customUrl,
        timeoutMs,
      });
      return report as T;
    }

    case "anki_connect_request": {
      const url = typeof a.url === "string" && a.url.trim() ? a.url.trim() : "http://127.0.0.1:8765";
      const payload =
        a.payload && typeof a.payload === "object"
          ? (a.payload as Record<string, unknown>)
          : { action: "version", version: 6 };
      const timeoutMs =
        typeof a.timeoutMs === "number" && Number.isFinite(a.timeoutMs)
          ? a.timeoutMs
          : 2500;
      const resp = await fetch("/api/anki/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, payload, timeoutMs }),
      });
      const data = (await resp.json().catch(() => null)) as {
        result?: unknown;
        error?: string | null;
      } | null;
      if (!data) {
        throw new Error("AnkiConnect request failed.");
      }
      return {
        result: data.result ?? null,
        error: typeof data.error === "string" ? data.error : null,
      } as T;
    }

    case "fetch_study_media_base64": {
      const url = typeof a.url === "string" ? a.url.trim() : "";
      if (!url) return null as T;
      const resp = await fetch("/api/anki/fetch-media", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (!resp.ok) return null as T;
      return (await resp.json()) as T;
    }

    default:
      return undefined as T;
  }
}
