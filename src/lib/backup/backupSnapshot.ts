import type { HibiThemeConfig, Options } from "@/types/hibi";
import { DEFAULT_AI_SERVICES_CONFIG, type AiServiceConfig, type AiServicesConfig } from "@/types/ai";
import { normalizeHibiTheme } from "@/theme/hibiTheme";
import {
  countSecretFieldsInOptions,
  isSensitiveCustomHeader,
  mergeImportedCustomHeaders,
  sanitizeCustomHeadersForExport,
  stripUnreadableCiphertextSecrets,
} from "@/lib/secretStorage";
import type { GlossaryConfig } from "@/lib/glossary/glossaryStore";
import type {
  TranslationCacheConfig,
  TranslationCacheStoreState,
} from "@/lib/cache/translationCache";
import {
  sanitizeSourceLanguageRoutingConfig,
  type SourceLanguageRoutingConfig,
} from "@/lib/routing/sourceLangRouting";
import type { LayoutProfile, WorkspaceLayoutConfig } from "@/lib/layout/layoutTypes";
import {
  ALL_HIBI_BACKUP_SECTIONS,
  HIBI_BACKUP_FILE_EXTENSION,
  type HibiBackupAiProfilesSection,
  type HibiBackupHistoryEntry,
  type HibiBackupLayoutsSection,
  type HibiBackupPayloadV1,
  type HibiBackupRestoreStrategy,
  type HibiBackupSectionId,
  type HibiBackupSectionsData,
  type HibiBackupSecretsMode,
  type HibiBackupSettingsSection,
} from "./backupTypes";

export const BACKUP_HISTORY_STORAGE_KEY = "hibi:backup-history:v1";
const MAX_BACKUP_HISTORY_ITEMS = 12;

export interface CollectBackupSources {
  options: Options | null;
  hibiTheme: HibiThemeConfig;
  glossaryConfig: GlossaryConfig;
  translationMemory: {
    config: TranslationCacheConfig;
    state: TranslationCacheStoreState;
  };
  sourceLanguageRouting: SourceLanguageRoutingConfig;
  uiLocale: string;
  layouts: {
    activeConfig: WorkspaceLayoutConfig;
    customProfiles: LayoutProfile[];
  };
  appVersion: string;
}

export interface CollectBackupOptions {
  sections: readonly HibiBackupSectionId[];
  secretsMode: HibiBackupSecretsMode;
  nowIso?: string;
}

function cloneJsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isSecretCipherEnvelope(value: string | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  return trimmed.startsWith("dpapi:v1:") || trimmed.startsWith("enc:v1:");
}

function cleanSecretForVault(value: string | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed || isSecretCipherEnvelope(trimmed)) return "";
  return trimmed;
}

function buildSettingsSection(
  options: Options,
  sourceLanguageRouting: SourceLanguageRoutingConfig,
  uiLocale: string
): HibiBackupSettingsSection {
  const cleaned = stripUnreadableCiphertextSecrets(cloneJsonSafe(options)).options;
  const { AiServices: _ai, HibiTheme: _theme, ...rest } = cleaned;

  // Always redact credential fields out of the general settings section;
  // they belong strictly to the aiProfiles secret-controlled section.
  if (rest.Advanced) {
    rest.Advanced = {
      ...rest.Advanced,
      OcrApiKey: "",
      LibreTranslateApiKey: "",
    };
  }
  if (rest.Proxy) {
    rest.Proxy = {
      ...rest.Proxy,
      Password: "",
    };
  }

  return {
    options: rest,
    sourceLanguageRouting: sanitizeSourceLanguageRoutingConfig(sourceLanguageRouting),
    uiLocale: uiLocale.trim() || undefined,
  };
}

function buildAiProfilesSection(
  options: Options,
  secretsMode: HibiBackupSecretsMode
): HibiBackupAiProfilesSection {
  const cleaned = stripUnreadableCiphertextSecrets(cloneJsonSafe(options)).options;
  const aiCfg: AiServicesConfig = cleaned.AiServices
    ? cloneJsonSafe(cleaned.AiServices)
    : cloneJsonSafe(DEFAULT_AI_SERVICES_CONFIG);

  const includeSecrets = secretsMode === "encrypted-vault";
  const redactedServiceIds: string[] = [];
  let redactedSecretFieldsCount = 0;

  const services: AiServiceConfig[] = (aiCfg.services ?? []).map((svc) => {
    const rawKey = cleanSecretForVault(svc.apiKey);
    const sensitiveHeaderCount = (svc.customHeaders ?? []).filter(
      (h) => Boolean(h.value?.trim()) && isSensitiveCustomHeader(h.key, h.value)
    ).length;

    if (!includeSecrets) {
      if (rawKey || sensitiveHeaderCount > 0) {
        redactedServiceIds.push(svc.id);
        redactedSecretFieldsCount += (rawKey ? 1 : 0) + sensitiveHeaderCount;
      }
      return {
        ...svc,
        apiKey: "",
        customHeaders: sanitizeCustomHeadersForExport(svc.customHeaders ?? [], false),
      };
    }

    return {
      ...svc,
      apiKey: rawKey,
      customHeaders: sanitizeCustomHeadersForExport(svc.customHeaders ?? [], true),
    };
  });

  const ocrApiKey = cleanSecretForVault(cleaned.Advanced?.OcrApiKey);
  const libreTranslateApiKey = cleanSecretForVault(cleaned.Advanced?.LibreTranslateApiKey);
  const proxyPassword = cleanSecretForVault(cleaned.Proxy?.Password);

  if (!includeSecrets) {
    if (ocrApiKey) redactedSecretFieldsCount += 1;
    if (libreTranslateApiKey) redactedSecretFieldsCount += 1;
    if (proxyPassword) redactedSecretFieldsCount += 1;
  }

  return {
    aiServices: {
      ...aiCfg,
      services,
    },
    ...(includeSecrets && ocrApiKey ? { ocrApiKey } : {}),
    ...(includeSecrets && libreTranslateApiKey ? { libreTranslateApiKey } : {}),
    ...(includeSecrets && proxyPassword ? { proxyPassword } : {}),
    redactedServiceIds,
    redactedSecretFieldsCount,
  };
}

export function collectBackupPayload(
  sources: CollectBackupSources,
  options: CollectBackupOptions
): HibiBackupPayloadV1 {
  const selected = new Set<HibiBackupSectionId>(options.sections);
  const sections: HibiBackupSectionsData = {};

  if (selected.has("settings") && sources.options) {
    sections.settings = buildSettingsSection(
      sources.options,
      sources.sourceLanguageRouting,
      sources.uiLocale
    );
  }

  if (selected.has("glossaries")) {
    sections.glossaries = cloneJsonSafe(sources.glossaryConfig);
  }

  if (selected.has("translationMemory")) {
    sections.translationMemory = cloneJsonSafe(sources.translationMemory);
  }

  if (selected.has("themes")) {
    sections.themes = normalizeHibiTheme(cloneJsonSafe(sources.hibiTheme));
  }

  if (selected.has("aiProfiles") && sources.options) {
    sections.aiProfiles = buildAiProfilesSection(sources.options, options.secretsMode);
  }

  if (selected.has("layouts")) {
    sections.layouts = {
      activeConfig: cloneJsonSafe(sources.layouts.activeConfig),
      customProfiles: cloneJsonSafe(sources.layouts.customProfiles),
    };
  }

  return {
    payloadVersion: 1,
    exportedAt: options.nowIso ?? new Date().toISOString(),
    appVersion: sources.appVersion || "1.0.0",
    secretsMode: options.secretsMode,
    sections,
    integrity: {
      algorithm: "SHA-256",
      sectionsDigestHex: "",
    },
  };
}

export interface RestoreBackupTargets {
  currentOptions: Options | null;
  saveOptions: (next: Options) => Promise<void>;
  applyTheme: (theme: HibiThemeConfig) => Promise<void>;
  restoreGlossary: (
    config: GlossaryConfig,
    strategy: HibiBackupRestoreStrategy
  ) => { importedCount: number };
  restoreTranslationMemory: (
    tm: { config: TranslationCacheConfig; state: TranslationCacheStoreState },
    strategy: HibiBackupRestoreStrategy
  ) => { importedCount: number };
  restoreLayouts: (
    layouts: HibiBackupLayoutsSection,
    strategy: HibiBackupRestoreStrategy
  ) => { importedProfiles: number };
  saveSourceLanguageRouting?: (config: SourceLanguageRoutingConfig) => void;
  setUiLocale?: (code: string) => void;
}

export interface RestoreBackupOptions {
  sections: readonly HibiBackupSectionId[];
  strategy: HibiBackupRestoreStrategy;
}

export interface RestoreBackupSummary {
  restoredSections: HibiBackupSectionId[];
  settingsApplied: boolean;
  glossaryCount: number;
  translationMemoryCount: number;
  themeApplied: boolean;
  aiProfilesCount: number;
  preservedLocalSecretsCount: number;
  layoutProfilesCount: number;
}

function mergeAiServices(
  existingServices: readonly AiServiceConfig[],
  incomingServices: readonly AiServiceConfig[],
  strategy: HibiBackupRestoreStrategy,
  payloadSecretsMode: HibiBackupSecretsMode
): { services: AiServiceConfig[]; preservedLocalSecretsCount: number } {
  const existingById = new Map<string, AiServiceConfig>();
  for (const svc of existingServices) {
    existingById.set(svc.id, svc);
  }

  let preservedLocalSecretsCount = 0;

  const hydrateIncoming = (incoming: AiServiceConfig): AiServiceConfig => {
    const prev = existingById.get(incoming.id);
    const incomingKey = cleanSecretForVault(incoming.apiKey);
    let resolvedKey = incomingKey;

    if (!resolvedKey && prev?.apiKey && prev.apiKey.trim()) {
      resolvedKey = prev.apiKey;
      preservedLocalSecretsCount += 1;
    }

    const mergedHeaders = mergeImportedCustomHeaders(
      incoming.customHeaders ?? [],
      prev?.customHeaders ?? []
    );

    if (payloadSecretsMode === "redacted" && prev?.customHeaders?.length) {
      const preservedSensitive = mergedHeaders.filter(
        (h) =>
          isSensitiveCustomHeader(h.key, h.value) &&
          !(incoming.customHeaders ?? []).some(
            (ih) => ih.key.trim().toLowerCase() === h.key.trim().toLowerCase() && ih.value.trim()
          )
      ).length;
      preservedLocalSecretsCount += preservedSensitive;
    }

    return {
      ...incoming,
      apiKey: resolvedKey,
      customHeaders: mergedHeaders,
    };
  };

  if (strategy === "replace") {
    return {
      services: incomingServices.map(hydrateIncoming),
      preservedLocalSecretsCount,
    };
  }

  const incomingIds = new Set(incomingServices.map((s) => s.id));
  const keptExisting = existingServices.filter((s) => !incomingIds.has(s.id));
  const mergedIncoming = incomingServices.map(hydrateIncoming);

  return {
    services: [...keptExisting, ...mergedIncoming],
    preservedLocalSecretsCount,
  };
}

export async function applyBackupPayload(
  payload: HibiBackupPayloadV1,
  targets: RestoreBackupTargets,
  options: RestoreBackupOptions
): Promise<RestoreBackupSummary> {
  const selected = new Set<HibiBackupSectionId>(options.sections);
  const restoredSections: HibiBackupSectionId[] = [];

  let settingsApplied = false;
  let glossaryCount = 0;
  let translationMemoryCount = 0;
  let themeApplied = false;
  let aiProfilesCount = 0;
  let preservedLocalSecretsCount = 0;
  let layoutProfilesCount = 0;

  let nextOptions: Options | null = targets.currentOptions
    ? cloneJsonSafe(targets.currentOptions)
    : null;
  let optionsMutated = false;

  if (selected.has("settings") && payload.sections.settings && nextOptions) {
    const incomingOpts = payload.sections.settings.options ?? {};
    // Preserve existing local credential fields while applying restored general settings
    const preservedOcrKey = nextOptions.Advanced?.OcrApiKey ?? "";
    const preservedLibreKey = nextOptions.Advanced?.LibreTranslateApiKey ?? "";
    const preservedProxyPass = nextOptions.Proxy?.Password ?? "";
    const preservedAi = nextOptions.AiServices;
    const preservedTheme = nextOptions.HibiTheme;

    if (options.strategy === "replace") {
      nextOptions = {
        ...nextOptions,
        ...cloneJsonSafe(incomingOpts),
        AiServices: preservedAi,
        HibiTheme: preservedTheme,
      };
    } else {
      nextOptions = {
        ...nextOptions,
        ...cloneJsonSafe(incomingOpts),
        General: { ...nextOptions.General, ...(incomingOpts.General ?? {}) },
        HotKeys: { ...nextOptions.HotKeys, ...(incomingOpts.HotKeys ?? {}) },
        Appearance: { ...nextOptions.Appearance, ...(incomingOpts.Appearance ?? {}) },
        Advanced: { ...nextOptions.Advanced, ...(incomingOpts.Advanced ?? {}) },
        Internet: { ...nextOptions.Internet, ...(incomingOpts.Internet ?? {}) },
        Proxy: { ...nextOptions.Proxy, ...(incomingOpts.Proxy ?? {}) },
        Ocr: { ...nextOptions.Ocr, ...(incomingOpts.Ocr ?? {}) },
        Dictionary: { ...nextOptions.Dictionary, ...(incomingOpts.Dictionary ?? {}) },
        AiServices: preservedAi,
        HibiTheme: preservedTheme,
      };
    }

    if (nextOptions.Advanced) {
      nextOptions.Advanced.OcrApiKey = preservedOcrKey;
      nextOptions.Advanced.LibreTranslateApiKey = preservedLibreKey;
    }
    if (nextOptions.Proxy) {
      nextOptions.Proxy.Password = preservedProxyPass;
    }

    if (payload.sections.settings.sourceLanguageRouting && targets.saveSourceLanguageRouting) {
      targets.saveSourceLanguageRouting(
        sanitizeSourceLanguageRoutingConfig(payload.sections.settings.sourceLanguageRouting)
      );
    }
    if (payload.sections.settings.uiLocale && targets.setUiLocale) {
      targets.setUiLocale(payload.sections.settings.uiLocale);
    }

    optionsMutated = true;
    settingsApplied = true;
    restoredSections.push("settings");
  }

  if (selected.has("aiProfiles") && payload.sections.aiProfiles && nextOptions) {
    const aiSec = payload.sections.aiProfiles;
    const existingAi = nextOptions.AiServices ?? cloneJsonSafe(DEFAULT_AI_SERVICES_CONFIG);
    const merged = mergeAiServices(
      existingAi.services ?? [],
      aiSec.aiServices?.services ?? [],
      options.strategy,
      payload.secretsMode
    );
    preservedLocalSecretsCount += merged.preservedLocalSecretsCount;

    nextOptions.AiServices = {
      ...existingAi,
      ...(aiSec.aiServices ?? {}),
      services: merged.services,
    };

    if (payload.secretsMode === "encrypted-vault") {
      if (aiSec.ocrApiKey && nextOptions.Advanced) {
        nextOptions.Advanced.OcrApiKey = cleanSecretForVault(aiSec.ocrApiKey);
      }
      if (aiSec.libreTranslateApiKey && nextOptions.Advanced) {
        nextOptions.Advanced.LibreTranslateApiKey = cleanSecretForVault(aiSec.libreTranslateApiKey);
      }
      if (aiSec.proxyPassword && nextOptions.Proxy) {
        nextOptions.Proxy.Password = cleanSecretForVault(aiSec.proxyPassword);
      }
    }

    nextOptions = stripUnreadableCiphertextSecrets(nextOptions).options;
    optionsMutated = true;
    aiProfilesCount = aiSec.aiServices?.services?.length ?? 0;
    restoredSections.push("aiProfiles");
  }

  if (selected.has("themes") && payload.sections.themes) {
    const normalizedTheme = normalizeHibiTheme(payload.sections.themes);
    if (nextOptions) {
      nextOptions.HibiTheme = normalizedTheme;
    }
    await targets.applyTheme(normalizedTheme);
    themeApplied = true;
    restoredSections.push("themes");
  }

  if (optionsMutated && nextOptions) {
    await targets.saveOptions(nextOptions);
  }

  if (selected.has("glossaries") && payload.sections.glossaries) {
    const res = targets.restoreGlossary(payload.sections.glossaries, options.strategy);
    glossaryCount = res.importedCount;
    restoredSections.push("glossaries");
  }

  if (selected.has("translationMemory") && payload.sections.translationMemory) {
    const res = targets.restoreTranslationMemory(
      payload.sections.translationMemory,
      options.strategy
    );
    translationMemoryCount = res.importedCount;
    restoredSections.push("translationMemory");
  }

  if (selected.has("layouts") && payload.sections.layouts) {
    const res = targets.restoreLayouts(payload.sections.layouts, options.strategy);
    layoutProfilesCount = res.importedProfiles;
    restoredSections.push("layouts");
  }

  return {
    restoredSections,
    settingsApplied,
    glossaryCount,
    translationMemoryCount,
    themeApplied,
    aiProfilesCount,
    preservedLocalSecretsCount,
    layoutProfilesCount,
  };
}

export function countCurrentActiveSecrets(options: Options | null): number {
  return options ? countSecretFieldsInOptions(options).total : 0;
}

export function buildBackupFileName(date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `hibi-backup-${yyyy}-${mm}-${dd}${HIBI_BACKUP_FILE_EXTENSION}`;
}

export function loadBackupHistory(): HibiBackupHistoryEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(BACKUP_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: HibiBackupHistoryEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.id === "string" &&
        (rec.direction === "export" || rec.direction === "import") &&
        typeof rec.fileName === "string" &&
        typeof rec.timestamp === "string" &&
        Array.isArray(rec.sections) &&
        (rec.secretsMode === "redacted" || rec.secretsMode === "encrypted-vault") &&
        typeof rec.byteSize === "number" &&
        typeof rec.fingerprintHex === "string"
      ) {
        const cleanSections = rec.sections.filter((s): s is HibiBackupSectionId =>
          (ALL_HIBI_BACKUP_SECTIONS as readonly string[]).includes(String(s))
        );
        valid.push({
          id: rec.id,
          direction: rec.direction,
          fileName: rec.fileName,
          timestamp: rec.timestamp,
          sections: cleanSections,
          secretsMode: rec.secretsMode,
          byteSize: rec.byteSize,
          fingerprintHex: rec.fingerprintHex,
        });
      }
    }
    return valid.slice(0, MAX_BACKUP_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

export function recordBackupHistoryEntry(
  entry: Omit<HibiBackupHistoryEntry, "id">
): HibiBackupHistoryEntry[] {
  const nextEntry: HibiBackupHistoryEntry = {
    ...entry,
    id: `bkp-${Date.now().toString(36)}-${entry.fingerprintHex.slice(0, 6)}`,
  };
  const next = [nextEntry, ...loadBackupHistory()].slice(0, MAX_BACKUP_HISTORY_ITEMS);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(BACKUP_HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}

export function clearBackupHistory(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(BACKUP_HISTORY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
