import type {
  AppUpdateStatus,
  BootstrapPayload,
  GitHubReleaseEntry,
  HibiNavTab,
  HibiThemeConfig,
  LoadedLocale,
  Options,
  UpdateCheckResult,
} from "@/types/hibi";
import type { ComputedHibiPalette } from "@/theme/hibiTheme";
import type { TransformMode } from "@/lib/textTransform";
import type { OcrWorkspaceSession } from "@/lib/ocrWorkspace";
import type {
  InstalledPluginRecord,
  OfficialPluginRegistry,
  PluginExecutionContext,
  PluginExecutionResult,
  PluginPackageBundle,
  PluginPermission,
  PluginSecurityPolicy,
} from "@/lib/plugins/pluginTypes";
import type {
  ActiveTranslatorContext,
  PendingPluginOutput,
  PluginCommandOutcome,
} from "@/lib/plugins/pluginCommandExecutor";
import type { WritingAssistantSeed } from "@/components/writing/WritingAssistantOverlay";
import type {
  CsvFormatConfig,
  OfflineCsvDictionaryRecord,
  OfflineDictEntry,
  OfflineDictSearchResult,
  OfflineSearchMode,
} from "@/lib/offlineDict/offlineDictTypes";
import type { OfflineIndexStats } from "@/lib/offlineDict/offlineDictIndex";
import type {
  LocaleCoverageReport,
  LocaleDirection,
  ParsedTomlLocale,
} from "@/lib/i18n/i18nTypes";
import type {
  LayoutProfile,
  ServiceSelectorStyle,
  WorkspaceLayoutConfig,
} from "@/lib/layout/layoutTypes";
import type {
  NativeVoiceDescriptor,
  VoiceDiscoveryInfo,
  VoicePreferences,
} from "@/lib/voices/voiceTypes";
import type {
  ServiceHealthReport,
  SystemHealthSnapshot,
} from "@/lib/resilience/healthCheck";
import type {
  SingleInstanceEventPayload,
  SingleInstanceRole,
  SingleInstanceStatus,
} from "@/lib/singleInstance/singleInstanceEngine";
import type {
  ProviderQuotaConfig,
  UsageEventInput,
  UsageLedgerState,
} from "@/lib/usage/usageTracker";

export interface ContinuousOcrInitialRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  ocrLangId?: number;
}

export interface PendingMainTranslate {
  text: string;
  fromLang?: number;
  toLang?: number;
  translation?: string;
  nonce: number;
}

export interface PendingDictionaryLookup {
  word: string;
  mode?: "offline" | "online";
  nonce: number;
}

export interface PendingDroppedDocument {
  file: File;
  nonce: number;
}

export interface PendingDroppedBatchFiles {
  files: File[];
  mode?: "replace" | "append";
  nonce: number;
}

export interface PendingDroppedDictionaryCsv {
  file: File;
  nonce: number;
}

export interface PendingDroppedPluginFile {
  file: File;
  nonce: number;
}

export interface PendingDroppedAudioFile {
  file: File;
  nonce: number;
}

export interface PendingDroppedBackupFile {
  file: File;
  nonce: number;
}

export interface CoreSlice {
  boot: BootstrapPayload | null;
  options: Options | null;
  locale: LoadedLocale | null;
  mouseModeOn: boolean;
  initialized: boolean;
  hydrateBootstrap: (payload: BootstrapPayload) => void;
  applyOptionsUpdate: (payload: BootstrapPayload) => void;
  saveOptions: (nextOptions: Options) => Promise<void>;
  toggleMouseMode: () => Promise<void>;
  setMouseModeOn: (enabled: boolean) => void;
}

export interface ThemeSlice {
  hibiTheme: HibiThemeConfig;
  palette: ComputedHibiPalette;
  setHibiThemeFromRemote: (theme: HibiThemeConfig) => void;
  updateHibiTheme: (patch: Partial<HibiThemeConfig>) => void;
  resetHibiTheme: () => void;
}

export type ToastVariant = "success" | "info" | "error";

export interface UiSlice {
  activeTab: HibiNavTab;
  settingsPage: number | null;
  toastMsg: string;
  toastDetail: string;
  toastVariant: ToastVariant;
  commandPaletteOpen: boolean;
  topmost: boolean;
  onboardingOpen: boolean;
  comparisonMode: boolean;
  extraOutputMode: TransformMode | null;
  ocrWorkspaceOpen: boolean;
  ocrWorkspaceSession: OcrWorkspaceSession | null;
  continuousOcrOpen: boolean;
  continuousOcrInitialRegion: ContinuousOcrInitialRegion | null;
  floatingPopupText: string | null;
  floatingPopupReverse: boolean;
  writingAssistantOpen: boolean;
  writingAssistantSeed: WritingAssistantSeed | null;
  pendingMainTranslate: PendingMainTranslate | null;
  pendingDictionaryLookup: PendingDictionaryLookup | null;
  pendingImageSearchQuery: string | null;
  pendingDroppedDocument: PendingDroppedDocument | null;
  pendingDroppedBatchFiles: PendingDroppedBatchFiles | null;
  pendingDroppedDictionaryCsv: PendingDroppedDictionaryCsv | null;
  pendingDroppedPluginFile: PendingDroppedPluginFile | null;
  pendingDroppedAudioFile: PendingDroppedAudioFile | null;
  pendingDroppedBackupFile: PendingDroppedBackupFile | null;
  activeTranslatorContext: ActiveTranslatorContext;
  pendingPluginOutput: PendingPluginOutput | null;
  setActiveTab: (tab: HibiNavTab) => void;
  openSettingsAt: (page: number) => void;
  clearSettingsPage: () => void;
  showToast: (msg: string, detail?: string, variant?: ToastVariant) => void;
  clearToast: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setTopmost: (topmost: boolean) => void;
  setOnboardingOpen: (open: boolean) => void;
  setComparisonMode: (enabled: boolean) => void;
  setExtraOutputMode: (mode: TransformMode | null) => void;
  openOcrWorkspace: (session?: OcrWorkspaceSession | null) => void;
  closeOcrWorkspace: () => void;
  openContinuousOcr: (region?: ContinuousOcrInitialRegion | null) => void;
  closeContinuousOcr: () => void;
  openFloatingPopup: (text: string, opts?: { reverse?: boolean }) => void;
  closeFloatingPopup: () => void;
  openWritingAssistant: (seed?: Omit<WritingAssistantSeed, "nonce">) => void;
  closeWritingAssistant: () => void;
  sendTextToMainTranslator: (payload: Omit<PendingMainTranslate, "nonce">) => void;
  clearPendingMainTranslate: () => void;
  openDictionaryWithWord: (word: string, mode?: "offline" | "online") => void;
  clearPendingDictionaryLookup: () => void;
  openImageSearchWithQuery: (query: string) => void;
  clearPendingImageSearchQuery: () => void;
  queueDroppedDocument: (file: File) => void;
  clearPendingDroppedDocument: () => void;
  queueDroppedBatchFiles: (files: File[], mode?: "replace" | "append") => void;
  clearPendingDroppedBatchFiles: () => void;
  queueDroppedDictionaryCsv: (file: File) => void;
  clearPendingDroppedDictionaryCsv: () => void;
  queueDroppedPluginFile: (file: File) => void;
  clearPendingDroppedPluginFile: () => void;
  queueDroppedAudioFile: (file: File) => void;
  clearPendingDroppedAudioFile: () => void;
  queueDroppedBackupFile: (file: File) => void;
  clearPendingDroppedBackupFile: () => void;
  setActiveTranslatorContext: (ctx: Omit<ActiveTranslatorContext, "hasSnapshot">) => void;
  queuePluginOutput: (
    payload: Omit<PendingPluginOutput, "nonce">,
    navigateToTranslate?: boolean
  ) => void;
  clearPendingPluginOutput: () => void;
}

export interface WaterModuleState {
  enabled: boolean;
  glassesToday: number;
  dailyGoal: number;
  intervalMinutes: number;
}

export interface MediaModuleState {
  enabled: boolean;
  playing: boolean;
  trackTitle: string;
  artist: string;
}

export interface LiveModuleState {
  enabled: boolean;
  followedCount: number;
  liveNowCount: number;
}

export interface MangaVisionModuleState {
  liveOverlayActive: boolean;
  autoDetectOrientation: boolean;
}

export interface ModulesSlice {
  waterModule: WaterModuleState;
  mediaModule: MediaModuleState;
  liveModule: LiveModuleState;
  mangaVisionModule: MangaVisionModuleState;
  addWaterGlass: () => void;
  resetWaterDay: () => void;
  setMediaPlaying: (playing: boolean) => void;
  setMangaOverlayActive: (active: boolean) => void;
}

export interface UpdateSlice {
  updateStatus: AppUpdateStatus;
  releases: GitHubReleaseEntry[];
  releasesLoading: boolean;
  releasesError: string | null;
  whatsNewOpen: boolean;
  autoRestartSeconds: number | null;
  setUpdateStatusFromRemote: (status: AppUpdateStatus) => void;
  refreshUpdateStatus: () => Promise<void>;
  checkForUpdates: (params?: {
    silent?: boolean;
    repo?: string;
    includePrereleases?: boolean;
  }) => Promise<UpdateCheckResult | null>;
  loadReleaseChangelog: (repoOverride?: string) => Promise<GitHubReleaseEntry[]>;
  downloadUpdate: () => Promise<void>;
  cancelUpdateDownload: () => Promise<void>;
  installUpdate: (silent?: boolean) => Promise<void>;
  dismissInstallError: () => Promise<void>;
  revealUpdateArtifact: (path: string) => Promise<void>;
  cancelAutoRestart: () => void;
  openWhatsNew: (repoOverride?: string) => void;
  closeWhatsNew: () => void;
}

export interface PendingPluginInstall {
  bundle: PluginPackageBundle;
  source: InstalledPluginRecord["source"];
}

export interface PluginSlice {
  officialRegistry: OfficialPluginRegistry;
  registrySource: "rust-bundled" | "server" | "github" | "bundled";
  registryLoading: boolean;
  registryNote: string | null;
  installedPlugins: InstalledPluginRecord[];
  pluginPolicy: PluginSecurityPolicy;
  pendingPluginInstall: PendingPluginInstall | null;
  runningPluginCommandKey: string | null;
  refreshOfficialRegistry: (opts?: { syncGithub?: boolean; githubRepo?: string }) => Promise<void>;
  openPluginInstallDialog: (
    bundle: PluginPackageBundle,
    source: InstalledPluginRecord["source"]
  ) => void;
  closePluginInstallDialog: () => void;
  confirmInstallPlugin: (
    bundle: PluginPackageBundle,
    source: InstalledPluginRecord["source"],
    grantedPermissions: PluginPermission[]
  ) => Promise<InstalledPluginRecord>;
  uninstallPlugin: (pluginId: string) => void;
  togglePluginEnabled: (pluginId: string, enabled?: boolean) => void;
  togglePluginPermission: (pluginId: string, permission: PluginPermission) => void;
  updatePluginSetting: (pluginId: string, key: string, value: string | boolean | number) => void;
  updatePluginPolicy: (patch: Partial<PluginSecurityPolicy>) => void;
  runInstalledPlugin: (
    pluginId: string,
    context: PluginExecutionContext
  ) => Promise<PluginExecutionResult>;
  executePluginCommand: (
    pluginId: string,
    commandId: string,
    opts?: { selectionText?: string }
  ) => Promise<PluginCommandOutcome>;
}

export interface OfflineDictSlice {
  offlineDictionaries: OfflineCsvDictionaryRecord[];
  offlineDictHydrated: boolean;
  offlineIndexStats: OfflineIndexStats;
  offlineIndexVersion: number;
  dictionaryViewMode: "offline" | "online";
  setDictionaryViewMode: (mode: "offline" | "online") => void;
  hydrateOfflineDictionaries: () => Promise<void>;
  importOfflineCsvDictionary: (params: {
    id?: string;
    name: string;
    fileName: string;
    description?: string;
    sourceLang?: string;
    targetLang?: string;
    rawCsv: string;
    format: CsvFormatConfig;
  }) => Promise<OfflineCsvDictionaryRecord>;
  importOfflineXdxfDictionary: (params: {
    id?: string;
    name?: string;
    fileName: string;
    description?: string;
    sourceLang?: string;
    targetLang?: string;
    rawXdxf: string;
    compression?: import("@/lib/offlineDict/offlineDictTypes").XdxfCompressionFormat;
    preParsed?: import("@/lib/offlineDict/offlineDictTypes").XdxfParseResult;
  }) => Promise<OfflineCsvDictionaryRecord>;
  importOfflineCommunityDictionary: (params: {
    id?: string;
    name?: string;
    fileName: string;
    description?: string;
    sourceLang?: string;
    targetLang?: string;
    parsed: import("@/lib/offlineDict/offlineDictTypes").CommunityDictParseResult;
  }) => Promise<OfflineCsvDictionaryRecord>;
  updateOfflineDictionaryConfig: (
    id: string,
    patch: {
      name?: string;
      description?: string;
      sourceLang?: string;
      targetLang?: string;
      format?: CsvFormatConfig;
      rawCsv?: string;
      rawXdxf?: string;
    }
  ) => Promise<void>;
  toggleOfflineDictionaryEnabled: (id: string, enabled?: boolean) => Promise<void>;
  deleteOfflineDictionary: (id: string) => Promise<void>;
  upsertOfflineDictionaryEntry: (
    dictId: string,
    entryInput: Omit<OfflineDictEntry, "rowIndex">,
    existingRowIndex?: number
  ) => Promise<void>;
  deleteOfflineDictionaryEntry: (dictId: string, rowIndex: number) => Promise<void>;
  restoreBuiltInOfflinePack: (packId: string) => Promise<void>;
  lookupSingleWordOffline: (
    word: string,
    opts?: { dictionaryId?: string; limit?: number; signal?: AbortSignal }
  ) => Promise<OfflineDictSearchResult>;
  searchOfflineDictionaries: (
    query: string,
    opts?: {
      mode?: OfflineSearchMode;
      dictionaryId?: string;
      limit?: number;
      signal?: AbortSignal;
    }
  ) => Promise<OfflineDictSearchResult>;
  autocompleteOfflineDictionaries: (
    prefix: string,
    limit?: number,
    dictionaryId?: string,
    signal?: AbortSignal
  ) => Promise<string[]>;
  getOfflineBrowseEntries: (opts?: {
    dictionaryId?: string;
    offset?: number;
    limit?: number;
    signal?: AbortSignal;
  }) => Promise<Array<{ dictionaryId: string; entry: OfflineDictEntry }>>;
  getOfflineDictionaryEntries: (dictId: string) => Promise<OfflineDictEntry[]>;
}

export interface I18nSlice {
  activeUiLocale: string;
  uiDirectionPreference: "auto" | "ltr" | "rtl";
  resolvedUiDirection: LocaleDirection;
  uiLocales: Record<string, ParsedTomlLocale>;
  uiCoverageMap: Record<string, LocaleCoverageReport>;
  uiI18nSynced: boolean;
  setActiveUiLocale: (code: string) => void;
  setUiDirectionPreference: (preference: "auto" | "ltr" | "rtl") => void;
  syncDirectionFromStorage: () => void;
  updateUiLocaleKey: (code: string, key: string, value: string) => void;
  saveRawTomlLocale: (code: string, rawToml: string) => Promise<ParsedTomlLocale>;
  createCustomUiLocale: (metaInput: {
    code: string;
    name: string;
    nativeName: string;
    direction: LocaleDirection;
    region?: string;
    author?: string;
  }) => Promise<ParsedTomlLocale>;
  resetUiLocaleToDefault: (code: string) => Promise<void>;
  syncUiLocalesFromServer: () => Promise<void>;
}

export interface LayoutSlice {
  layoutConfig: WorkspaceLayoutConfig;
  activeLayoutProfileId: string | null;
  customLayoutProfiles: LayoutProfile[];
  themeStudioTab: "appearance" | "layout";
  setThemeStudioTab: (tab: "appearance" | "layout") => void;
  openLayoutStudio: () => void;
  applyLayoutPreset: (profileId: string) => void;
  updateLayoutConfig: (patch: Partial<WorkspaceLayoutConfig>) => void;
  toggleToolbarVisible: () => void;
  toggleStatusBarVisible: () => void;
  toggleServiceSelectorVisible: () => void;
  setServiceSelectorStyle: (style: ServiceSelectorStyle) => void;
  saveCustomLayoutProfile: (name: string, description?: string) => LayoutProfile;
  deleteCustomLayoutProfile: (profileId: string) => void;
  importLayoutProfilesJson: (rawJson: string) => number;
  restoreLayoutState: (
    input: { activeConfig?: WorkspaceLayoutConfig; customProfiles?: LayoutProfile[] },
    strategy: "merge" | "replace"
  ) => { importedProfiles: number };
  resetLayoutToDefault: () => void;
}

export type ServicesManagerTabId =
  | "translation"
  | "web_search"
  | "ocr"
  | "stt"
  | "tts"
  | "all_ai";

export interface VoiceSlice {
  nativeVoices: NativeVoiceDescriptor[];
  voicesLoading: boolean;
  voicesSourceLabel: string;
  voicesDiscoveryInfo: VoiceDiscoveryInfo;
  voicePrefs: VoicePreferences;
  activeSpeakingVoiceId: string | null;
  servicesManagerTab: ServicesManagerTabId | null;
  setServicesManagerTab: (tab: ServicesManagerTabId | null) => void;
  openVoiceSettings: () => void;
  refreshNativeVoices: (force?: boolean) => Promise<NativeVoiceDescriptor[]>;
  updateVoicePrefs: (patch: Partial<VoicePreferences>) => void;
  setDefaultNativeVoice: (voiceId: string | null) => void;
  setLanguageNativeVoice: (langOrLocale: string, voiceId: string | null) => void;
  resetVoicePrefs: () => void;
  previewNativeVoice: (voice: NativeVoiceDescriptor, customText?: string) => Promise<void>;
  stopNativeVoicePreview: () => void;
}

export interface HealthSlice {
  systemHealth: SystemHealthSnapshot | null;
  providerHealthMap: Record<string, ServiceHealthReport>;
  healthChecking: boolean;
  healthCheckingKeys: string[];
  lastHealthCheckAt: string | null;
  healthError: string | null;
  fetchSystemHealth: (opts?: { silent?: boolean }) => Promise<SystemHealthSnapshot | null>;
  runHealthChecks: (params?: {
    nativeServiceIds?: number[];
    aiServiceIds?: string[];
    silent?: boolean;
  }) => Promise<SystemHealthSnapshot | null>;
  probeSingleProvider: (
    target:
      | { kind: "native"; serviceId: number }
      | { kind: "ai"; aiServiceId: string }
  ) => Promise<ServiceHealthReport | null>;
  resetHealthCircuits: (key?: string) => Promise<SystemHealthSnapshot | null>;
}

export interface SingleInstanceSlice {
  singleInstanceStatus: SingleInstanceStatus | null;
  singleInstanceRole: SingleInstanceRole;
  secondaryBannerDismissed: boolean;
  secondaryHandoffAcked: boolean;
  setSingleInstanceStatus: (status: SingleInstanceStatus, handoffAcked?: boolean) => void;
  refreshSingleInstanceStatus: () => Promise<SingleInstanceStatus | null>;
  applySingleInstanceEvent: (payload: SingleInstanceEventPayload) => void;
  dispatchSingleInstanceArgs: (args: string[]) => Promise<SingleInstanceEventPayload | null>;
  clearSingleInstanceHistory: () => Promise<void>;
  claimPrimaryInstance: () => Promise<void>;
  dismissSecondaryBanner: () => void;
}

export interface UsageSlice {
  usageLedger: UsageLedgerState;
  usageVersion: number;
  servicesSubTab: "providers" | "routing" | "usage";
  setServicesSubTab: (tab: "providers" | "routing" | "usage") => void;
  openUsagePanel: () => void;
  languagesSubTab: "ui" | "translator" | "glossary";
  setLanguagesSubTab: (tab: "ui" | "translator" | "glossary") => void;
  openGlossaryPanel: () => void;
  recordProviderUsage: (event: UsageEventInput) => void;
  setProviderQuota: (providerKey: string, quotaInput: Partial<ProviderQuotaConfig>) => void;
  clearProviderQuota: (providerKey: string) => void;
  resetProviderUsage: (providerKey?: string) => void;
}

export type HibiStoreState = CoreSlice &
  ThemeSlice &
  UiSlice &
  ModulesSlice &
  UpdateSlice &
  PluginSlice &
  OfflineDictSlice &
  I18nSlice &
  LayoutSlice &
  VoiceSlice &
  HealthSlice &
  SingleInstanceSlice &
  UsageSlice;
