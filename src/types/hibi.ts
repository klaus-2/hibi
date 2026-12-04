import type { AiApiFormat, AiServicesConfig } from "@/types/ai";
import type { SpellcheckProvider } from "@/lib/spellcheck";
import type { SingleWordAutoLookupOptions } from "@/lib/singleWordLookup";
import type { InternetOptions } from "@/lib/resilience/resilienceConfig";

export type SurfaceMode = "cozy-dark" | "oled" | "graphite" | "light";
export type DensityMode = "compact" | "comfortable" | "spacious";
export type FontPreset = "inter" | "jakarta" | "ibm" | "mono" | "system";
export type RadiusScale = "sharp" | "balanced" | "pill";

export interface HibiThemeConfig {
  surface: SurfaceMode;
  accentHue: number;
  accentChroma: number;
  customBgHex: string;
  customSurfaceHex: string;
  customTextHex: string;
  density: DensityMode;
  fontFamily: FontPreset;
  fontScale: number;
  radiusScale: RadiusScale;
  glassBlur: number;
  surfaceOpacity: number;
  lightMode: boolean;
  shaderEnabled: boolean;
  noiseEnabled: boolean;
}

export const DEFAULT_HIBI_THEME: HibiThemeConfig = {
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
};

/* ------------------------------------------------------------------ Options */

export interface GeneralOptions {
  InstantTranslation: boolean;
  LanguageDictionary: number;
  LanguageKeyboard: number;
  AutoCleanupOfTranslation: boolean;
  MouseMode: number;
  ClearHistoryOnExit: boolean;
  EnableHistory: boolean;
  ShowServicesPane: boolean;
  MinimizeToTrayOnMinimize: boolean;
  WindowMainPlacement: string;
  BackTranslation: boolean;
  ActiveServices: number[];
  UseSmartDetection: boolean;
  ShowMiddlePane: boolean;
  LanguageTo: number;
  ShowTopPane: boolean;
  MidSplitterPos: number;
  LanguageFrom: number;
  LocaleFoderName: string;
  ReadPhonetically: boolean;
  FontName: string;
  MainWindowStartupAction: number;
  ActiveDictionaryServices: number[];
  AlwaysDetectLanguage: boolean;
  MainWindowShowOnLoad: boolean;
  MinimizeToTrayOnClose: boolean;
  ExpandHistoryItems: boolean;
  MouseModeOn: boolean;
  SpellChecking: boolean;
  SpellCheckProvider?: SpellcheckProvider;
  SpellCheckDictionary?: string[];
  ClearOnDragDrop: boolean;
  TextSize: number;
  StartWithWindows: boolean;
  SingleInstanceFocusWindow?: boolean;
  SingleInstanceForwardArgs?: boolean;
  SingleInstanceNotifyOnFocus?: boolean;
}

export interface HotKeysOptions {
  EnableHotKeys: boolean;
  HotKeyListenText: number;
  HotKeyTranslateClipboardInMainWindow: number;
  HotKeyReplaceSelection: number;
  HotKeyHistory: number;
  HotKeySwitchMouseMode: number;
  HotKeyTextRecognition: number;
  HotKeyDictionaryClipboard: number;
  HotKeySpeechInput: number;
  HotKeyConvertTextLayout: number;
  HotKeyCopyTranslation: number;
  HotKeyTranslateClipboardInPopupWindow: number;
  HotKeyDictionary: number;
  HotKeyListenTranslation: number;
  HotKeyTranslateClipboard: number;
  HotKeyKeyboard: number;
  HotKeyPopupWindow: number;
  HotKeyMainWindow: number;
}

export type HotKeyField = Exclude<keyof HotKeysOptions, "EnableHotKeys">;

export interface AdvancedOptions {
  EnableSlowerListening: boolean;
  OcrApiKey: string;
  LayoutIndicator: number;
  EnableGuiTranslation: boolean;
  CopyAction: number;
  SwitchMouseModeOnTrayClick: boolean;
  DefaultBrowserId: string;
  EnableMouseModeOnCtrl: boolean;
  RemoveLineBreaks: boolean;
  PreferredDomain: string;
  MyMemoryEmail?: string;
  LibreTranslateUrl?: string;
  LibreTranslateApiKey?: string;
  GoogleLensApiKey?: string;
}

export interface AppearanceOptions {
  EnableWindowStyle: boolean;
  PopupAutoSize: boolean;
  ColorFrame: number;
  PopupPinWhenDragging: boolean;
  PopupWindowFrameThickness: number;
  Transparency: number;
  PopupIcons: number;
  ColorText: number;
  PopupAutoFocus: boolean;
  ThemeName: string;
  PopupAutoPos: boolean;
  PopupTimeout: number;
  ColorBack: number;
}

export interface ProxyOptions {
  Password: string;
  Scheme: number;
  Host: string;
  ProxyType: number;
  Username: string;
  Port: number;
}

export type ExceptionRule = [string, string];

export interface ExceptionsOptions {
  Disabled: ExceptionRule[];
  Enabled: ExceptionRule[];
  DisabledMode: boolean;
}

export interface OfflineDictionary {
  Path: string;
  Enabled: boolean;
}

export type UpdateIntervalMinutes = 30 | 60 | 360 | 1440;

export interface UpdateOptions {
  /** Automatic updates ON/OFF (checks for a newer update). */
  CheckForUpdates: boolean;
  /** Auto-check interval in minutes: 30 min, 1h (60), 6h (360), 24h (1440). */
  CheckIntervalMinutes: UpdateIntervalMinutes;
  /** Download updates automatically ON/OFF. */
  AutoDownload: boolean;
  /** Restart automatically to install downloaded update ON/OFF. */
  AutoRestart: boolean;
  /** GitHub repository slug in "owner/repo" format. */
  GithubRepo: string;
  /** Include pre-release builds from GitHub Releases. */
  IncludePrereleases: boolean;
  /** Require verified Ed25519 cryptographic release signature before installing (fail-closed by default). */
  RequireSignature?: boolean;
  /** Last app version for which "What's New" was shown. */
  LastSeenVersion: string;
  /** ISO-8601 timestamp of last update check. */
  LastCheckedAt: string;
}

export interface Options {
  HibiTheme: HibiThemeConfig;
  Application: {
    SaveHistoryPath: string;
    HistoryFilterFavorites: boolean;
    OptionsPageIndex: number;
    HistoryFilter: string;
    OnboardingCompleted?: boolean;
  };
  Exceptions: ExceptionsOptions;
  Contents: {
    EditBackTranslation: string;
    SaveOnExit: boolean;
    EditTranslation: string;
    EditSource: string;
  };
  Advanced: AdvancedOptions;
  Appearance: AppearanceOptions;
  Internet: InternetOptions;
  HotKeys: HotKeysOptions;
  OfflineDictionaries: OfflineDictionary[];
  Ocr: {
    OcrLanguage: number;
    SaveImagePath: string;
    RequirePinnedSha256?: boolean;
  };
  Update: UpdateOptions;
  DisabledServices: number[];
  Proxy: ProxyOptions;
  DictionariesOrder: number[];
  DisabledLanguages: number[];
  DisabledDictionaries: number[];
  Dictionary: {
    ShowServicesPane: boolean;
    DictionaryZoom: number;
    DictionaryExactSearch: boolean;
    AutoLookup?: SingleWordAutoLookupOptions;
  };
  LanguagePairs: [number, number][];
  General: GeneralOptions;
  ServicesOrder: number[];
  AutoDetection: { LanguageFirst: number; LanguageSecond: number; LanguageSpeechRecognition: number };
  AiServices?: AiServicesConfig;
}

/* ------------------------------------------------------------ Backend data */

export interface LanguageInfo {
  id: number;
  name: string;
  code: string;
}

export interface KeyboardLayout {
  normal: string;
  shift: string;
  alt: string | null;
}

export interface ServiceMeta {
  id: number;
  folder_name: string;
  name: string;
  info: string;
  capabilities: number;
  icon_data_url: string | null;
  supported_languages: boolean[];
  is_ai?: boolean;
  ai_service_id?: string;
  ai_provider?: string;
  ai_model?: string;
  ai_format?: AiApiFormat;
}

export interface HistoryPluginDescriptor {
  name: string;
  script_path: string;
}

export type LocaleControlValue = string | [number, string][];

export interface LocaleWindowData {
  caption: string;
  controls: Record<string, LocaleControlValue>;
}

export interface LoadedLocale {
  name: string;
  language_code: string;
  strings: Record<string, string>;
  windows: Record<string, LocaleWindowData>;
  menus: Record<string, Record<string, string>>;
  help_text: string;
}

export type SecretStorageBackend =
  | "windows-dpapi"
  | "macos-keychain"
  | "linux-secret-service"
  | "local-keyfile-aes256gcm"
  | "web-session-only"
  | "unavailable";

export interface SecretStorageStatus {
  protectedAtRest: boolean;
  backend: SecretStorageBackend | string;
  encryptedFieldCount: number;
  migratedPlaintextCount: number;
  unreadableCount: number;
}

export interface BootstrapPayload {
  options: Options;
  theme: unknown;
  available_themes: string[];
  locale: LoadedLocale;
  available_locales: string[];
  languages: LanguageInfo[];
  keyboard_layouts: Record<string, KeyboardLayout>;
  ocr_languages: Record<string, string>;
  ui_icons: Record<string, string>;
  services: ServiceMeta[];
  history_plugins: HistoryPluginDescriptor[];
  license_text: string;
  data_dir: string;
  secret_storage?: SecretStorageStatus;
}

export interface TranslationOutput {
  service_id: number;
  service_name: string;
  translation: string;
  source_language: number;
  target_language: number;
  data: string;
  service_link: string;
  error: string | null;
}

/** `[serviceId, langFrom, langTo, translatedText]` */
export type HistoryTranslation = [number, number, number, string];
/** `[sourceText, translations, isFavorite]` */
export type HistoryEntry = [string, HistoryTranslation[], boolean];

export interface SpellCheckItem {
  code: number;
  pos: number;
  row: number;
  col: number;
  len: number;
  word: string;
  s: string[];
}

export interface GitHubReleaseAsset {
  name: string;
  download_url: string;
  size: number;
  content_type: string;
}

export interface GitHubReleaseEntry {
  version: string;
  tag_name: string;
  name: string;
  body: string;
  html_url: string;
  published_at: string;
  prerelease: boolean;
  author_login: string;
  installer_asset: GitHubReleaseAsset | null;
  checksum_asset: GitHubReleaseAsset | null;
  signature_asset?: GitHubReleaseAsset | null;
  assets: GitHubReleaseAsset[];
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  download_url: string;
  release_url: string;
  release_name: string;
  changelog: string;
  published_at: string;
  prerelease: boolean;
  asset_name: string;
  asset_size: number;
  checksum_url: string | null;
  signature_url?: string | null;
  repo: string;
  raw_response: string;
  update_available: boolean;
}

export type UpdateStateKind =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

export type UpdateSignatureStatus = "unverified" | "verified" | "missing" | "invalid";

export interface AppUpdateStatus {
  state: UpdateStateKind;
  current_version: string;
  latest_version: string | null;
  release_name: string | null;
  changelog: string | null;
  release_url: string | null;
  published_at: string | null;
  asset_name: string | null;
  asset_size: number;
  downloaded_bytes: number;
  total_bytes: number;
  progress_percent: number;
  downloaded_path: string | null;
  sha256_verified: boolean;
  ed25519_verified?: boolean;
  signature_key_id?: string | null;
  signature_status?: UpdateSignatureStatus;
  error: string | null;
  last_checked_at: string | null;
  auto_restart_pending: boolean;
}

export interface VirtualScreenCapture {
  data_url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowInspectInfo {
  executable: string;
  class_name: string;
  allowed: boolean;
}

export interface ExportedHistoryPayload {
  content: string;
  description: string;
  extension: string;
}

export interface HotkeyRecordedPayload {
  code: number;
  display: string;
  valid: boolean;
  control: "clear" | "cancel" | "confirm" | null;
}

export interface OcrResultPayload {
  text: string;
  ocrLangId?: number;
  error: string | null;
}

/* ------------------------------------------------------------ Navigation */

export type HibiNavTab =
  | "translate"
  | "documents"
  | "batch"
  | "dictionary"
  | "images"
  | "history"
  | "keyboard"
  | "plugins"
  | "modules"
  | "theme"
  | "settings";

export type ModuleStatus = "active" | "soon";

export interface HibiModuleItem {
  id: string;
  title: string;
  description: string;
  status: ModuleStatus;
  tab?: HibiNavTab;
}

export const CAP_TRANSLATE = 1;
export const CAP_LISTEN = 4;
export const CAP_DICTIONARY = 8;
