/**
 * Hibi Plugin Platform — Stable Versioned Contract (API v1.2.0)
 *
 * Imports core public SDK types directly from `./sdk/hibi-plugin-sdk.d.ts` so the
 * host runtime and developer-facing TypeScript SDK can never drift out of sync.
 */

import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";
import type {
  HibiManifestSchemaVersion,
  HibiOcrMetadata,
  HibiPermission,
  HibiPluginAction,
  HibiPluginApiV1,
  HibiPluginAuthor,
  HibiPluginCategory,
  HibiPluginCommandContribution,
  HibiPluginContext,
  HibiPluginContributes,
  HibiPluginHookName,
  HibiPluginManifest,
  HibiPluginMetadataMap,
  HibiPluginModule,
  HibiPluginPackageBundle,
  HibiPluginResult,
  HibiPluginSettingField,
  HibiPluginSettingValue,
  HibiPluginTrustTier,
  HibiTtsMetadata,
  HibiTtsOverrides,
} from "./sdk/hibi-plugin-sdk";

export type {
  HibiManifestSchemaVersion,
  HibiOcrMetadata,
  HibiPermission,
  HibiPluginAction,
  HibiPluginApiV1,
  HibiPluginAuthor,
  HibiPluginCategory,
  HibiPluginCommandContribution,
  HibiPluginContext,
  HibiPluginContributes,
  HibiPluginHookName,
  HibiPluginManifest,
  HibiPluginMetadataMap,
  HibiPluginModule,
  HibiPluginPackageBundle,
  HibiPluginResult,
  HibiPluginSettingField,
  HibiPluginSettingValue,
  HibiPluginTrustTier,
  HibiTtsMetadata,
  HibiTtsOverrides,
};

export const HIBI_PLUGIN_MANIFEST_SCHEMA: HibiManifestSchemaVersion = "hibi.plugin.manifest/v1";
export const HIBI_PLUGIN_API_VERSION = "1.2.0" as const;
export const HIBI_HOST_APP_VERSION = "1.0.0" as const;
export const PLUGIN_MAX_BUNDLE_BYTES = 512 * 1024; // 512 KB max code size
export const PLUGIN_MAX_OUTPUT_CHARS = 256 * 1024; // 256 KB max sandbox output
export const PLUGIN_DEFAULT_TIMEOUT_MS = 3000; // Hard kill timeout for runaway workers
export const PLUGIN_STORAGE_QUOTA_BYTES = 1024 * 1024; // 1 MB per-plugin isolated storage

export type PluginPermission = HibiPermission;
export type PluginCategory = HibiPluginCategory;
export type PluginTrustTier = HibiPluginTrustTier;
export type PluginHookName = HibiPluginHookName;
export type PluginCommandContribution = HibiPluginCommandContribution;
export type PluginSettingField = HibiPluginSettingField;
export type PluginManifest = HibiPluginManifest;
export type PluginPackageBundle = HibiPluginPackageBundle;
export type PluginExecutionContext = HibiPluginContext;
export type PluginTtsMetadata = HibiTtsMetadata;
export type PluginTtsOverrides = HibiTtsOverrides;
export type PluginOcrMetadata = HibiOcrMetadata;

export const ALL_PLUGIN_HOOKS: readonly PluginHookName[] = [
  "transform",
  "preprocess",
  "postprocess",
  "command",
  "tts",
  "ocr",
] as const;

export type PermissionRiskLevel = "low" | "medium" | "high";

export interface PermissionMeta {
  id: PluginPermission;
  label: string;
  description: string;
  risk: PermissionRiskLevel;
  /** Whether permission can be revoked individually after install */
  revocable: boolean;
}

export const PLUGIN_PERMISSIONS_CATALOG: Record<PluginPermission, PermissionMeta> = {
  "text.read": {
    id: "text.read",
    label: "Ler texto ativo",
    description: "Permite ler o texto de origem ou tradução quando você acionar o plugin.",
    risk: "low",
    revocable: true,
  },
  "text.transform": {
    id: "text.transform",
    label: "Transformar texto",
    description:
      'Permite devolver texto modificado automaticamente antes da tradução (hooks: ["transform"]) e sob demanda no Tradutor.',
    risk: "low",
    revocable: true,
  },
  "translation.preprocess": {
    id: "translation.preprocess",
    label: "Pré-processar antes da tradução",
    description: "Executa automaticamente sobre o texto antes de enviá-lo ao motor tradutor.",
    risk: "medium",
    revocable: true,
  },
  "translation.postprocess": {
    id: "translation.postprocess",
    label: "Pós-processar após a tradução",
    description: "Executa automaticamente sobre o resultado devolvido pelo motor tradutor.",
    risk: "medium",
    revocable: true,
  },
  "command.register": {
    id: "command.register",
    label: "Registrar ações e comandos",
    description: "Adiciona ações na Paleta de Comandos (Ctrl+K) e no menu de Plugins do Tradutor.",
    risk: "low",
    revocable: true,
  },
  "tts.preprocess": {
    id: "tts.preprocess",
    label: "Pré-processar texto para voz (TTS)",
    description:
      "Executa o gancho onTTS antes da síntese de voz para ajustar pronúncia, siglas ou ritmo.",
    risk: "medium",
    revocable: true,
  },
  "ocr.postprocess": {
    id: "ocr.postprocess",
    label: "Pós-processar texto de OCR",
    description:
      "Executa o gancho onOCR após a leitura óptica para corrigir quebras de linha e ruídos.",
    risk: "medium",
    revocable: true,
  },
  "storage.local": {
    id: "storage.local",
    label: "Armazenamento isolado (1 MB)",
    description: "Salva preferências ou glossários em um cofre exclusivo deste plugin.",
    risk: "low",
    revocable: true,
  },
  "clipboard.write": {
    id: "clipboard.write",
    label: "Gravar na área de transferência",
    description: "Permite copiar resultados formatados para o Ctrl+V mediante ação do usuário.",
    risk: "medium",
    revocable: true,
  },
  "ui.toast": {
    id: "ui.toast",
    label: "Exibir notificações",
    description: "Mostra avisos breves no canto da interface após executar um comando.",
    risk: "low",
    revocable: true,
  },
  "network.fetch": {
    id: "network.fetch",
    label: "Acesso à rede restrito (HTTPS)",
    description: "Permite requisições HTTPS exclusivamente aos domínios listados no manifesto.",
    risk: "high",
    revocable: true,
  },
};

export const ALL_PLUGIN_PERMISSIONS = Object.keys(
  PLUGIN_PERMISSIONS_CATALOG
) as PluginPermission[];

const PLUGIN_PERMISSION_I18N_KEYS: Readonly<
  Record<PluginPermission, { readonly label: string; readonly description: string }>
> = {
  "text.read": {
    label: "ui_plugins.perm_text_read_label",
    description: "ui_plugins.perm_text_read_desc",
  },
  "text.transform": {
    label: "ui_plugins.perm_text_transform_label",
    description: "ui_plugins.perm_text_transform_desc",
  },
  "translation.preprocess": {
    label: "ui_plugins.perm_translation_preprocess_label",
    description: "ui_plugins.perm_translation_preprocess_desc",
  },
  "translation.postprocess": {
    label: "ui_plugins.perm_translation_postprocess_label",
    description: "ui_plugins.perm_translation_postprocess_desc",
  },
  "command.register": {
    label: "ui_plugins.perm_command_register_label",
    description: "ui_plugins.perm_command_register_desc",
  },
  "tts.preprocess": {
    label: "ui_plugins.perm_tts_preprocess_label",
    description: "ui_plugins.perm_tts_preprocess_desc",
  },
  "ocr.postprocess": {
    label: "ui_plugins.perm_ocr_postprocess_label",
    description: "ui_plugins.perm_ocr_postprocess_desc",
  },
  "storage.local": {
    label: "ui_plugins.perm_storage_local_label",
    description: "ui_plugins.perm_storage_local_desc",
  },
  "clipboard.write": {
    label: "ui_plugins.perm_clipboard_write_label",
    description: "ui_plugins.perm_clipboard_write_desc",
  },
  "ui.toast": {
    label: "ui_plugins.perm_ui_toast_label",
    description: "ui_plugins.perm_ui_toast_desc",
  },
  "network.fetch": {
    label: "ui_plugins.perm_network_fetch_label",
    description: "ui_plugins.perm_network_fetch_desc",
  },
};

export function getLocalizedPluginPermissionMeta(
  perm: PluginPermission,
  t?: ActiveTranslatorFn
): PermissionMeta {
  const base = PLUGIN_PERMISSIONS_CATALOG[perm];
  const keys = PLUGIN_PERMISSION_I18N_KEYS[perm];
  const tr = t ?? translateNow;
  return {
    ...base,
    label: tr(keys.label, undefined, base.label),
    description: tr(keys.description, undefined, base.description),
  };
}

export interface LocalizedPluginMeta {
  name: string;
  description: string;
}

const OFFICIAL_PLUGIN_I18N_KEYS: Readonly<
  Record<string, { readonly name: string; readonly description: string }>
> = {
  "hibi.markdown-preserver": {
    name: "ui_plugins.catalog_markdown_preserver_name",
    description: "ui_plugins.catalog_markdown_preserver_desc",
  },
  "hibi.smart-glossary": {
    name: "ui_plugins.catalog_smart_glossary_name",
    description: "ui_plugins.catalog_smart_glossary_desc",
  },
  "hibi.jp-furigana": {
    name: "ui_plugins.catalog_jp_furigana_name",
    description: "ui_plugins.catalog_jp_furigana_desc",
  },
  "hibi.srt-cleaner": {
    name: "ui_plugins.catalog_srt_cleaner_name",
    description: "ui_plugins.catalog_srt_cleaner_desc",
  },
  "hibi.reading-metrics": {
    name: "ui_plugins.catalog_reading_metrics_name",
    description: "ui_plugins.catalog_reading_metrics_desc",
  },
  "hibi.citation-formatter": {
    name: "ui_plugins.catalog_citation_formatter_name",
    description: "ui_plugins.catalog_citation_formatter_desc",
  },
};

export const OFFICIAL_PLUGIN_OVERLAY_IDS: readonly string[] = Object.keys(
  OFFICIAL_PLUGIN_I18N_KEYS
);

/**
 * Resolves localized display `name` and `description` for official built-in plugins
 * via frontend locale overlays (`ui_plugins.catalog_*`), keeping `registry/plugins/index.json`
 * and its Ed25519 signature untouched. Unknown/custom plugins fall back directly to their manifest.
 */
export function getLocalizedPluginMeta(
  manifest: Pick<PluginManifest, "id" | "name" | "description">,
  t: ActiveTranslatorFn = translateNow
): LocalizedPluginMeta {
  const keys = OFFICIAL_PLUGIN_I18N_KEYS[manifest.id];
  if (!keys) {
    return { name: manifest.name, description: manifest.description };
  }
  return {
    name: t(keys.name, undefined, manifest.name),
    description: t(keys.description, undefined, manifest.description),
  };
}

export interface OfficialRegistryEntry extends PluginPackageBundle {
  registryChannel: "official";
  addedInVersion: string;
  updatedAt: string;
  prNumber?: number;
  featured?: boolean;
}

export interface OfficialPluginRegistry {
  schemaVersion: "hibi.registry/v1";
  registryId: string;
  keyId: string;
  publicKeySpkiBase64: string;
  updatedAt: string;
  plugins: OfficialRegistryEntry[];
}

export interface CompatibilityReport {
  compatible: boolean;
  appVersion: string;
  apiVersion: string;
  requiredAppRange: string;
  requiredApiRange: string;
  reasons: string[];
}

export interface SignatureVerificationReport {
  integrityValid: boolean;
  computedSha256: string;
  declaredSha256: string;
  signaturePresent: boolean;
  signatureValid: boolean;
  keyId: string | null;
  trustTier: PluginTrustTier;
  summary: string;
}

export interface StaticAuditFinding {
  severity: "block" | "warn";
  code: string;
  message: string;
}

export interface StaticAuditReport {
  safeToRun: boolean;
  findings: StaticAuditFinding[];
}

export interface InstalledPluginRecord {
  id: string;
  manifest: PluginManifest;
  code: string;
  sampleInput?: string;
  trustTier: PluginTrustTier;
  source: "official-store" | "sideload-file" | "sideload-editor";
  enabled: boolean;
  grantedPermissions: PluginPermission[];
  settings: Record<string, HibiPluginSettingValue>;
  installedAt: string;
  updatedAt: string;
  lastVerification: SignatureVerificationReport;
  lastRunMs?: number;
  lastError?: string | null;
}

export interface PluginSecurityPolicy {
  /** Like VS Code Restricted Mode: when true, only cryptographically verified official plugins may run */
  restrictedMode: boolean;
  /** Default execution timeout in milliseconds (500..10000) */
  executionTimeoutMs: number;
}

export interface PluginSandboxLogEntry {
  level: "info" | "warn";
  message: string;
  timestamp: number;
}

export interface PluginExecutionResult {
  ok: boolean;
  outputText?: string;
  summary?: string;
  metadata?: HibiPluginMetadataMap;
  ttsOverrides?: HibiTtsOverrides;
  error?: string;
  timedOut?: boolean;
  elapsedMs: number;
  logs: PluginSandboxLogEntry[];
  toasts: Array<{ title: string; detail?: string }>;
  clipboardText?: string;
}

export type PluginDocSource = "embedded-binary" | "embedded-bundle" | "server-fs";

export interface PluginDocEntry {
  slug: string;
  title: string;
  summary: string;
  fileName: string;
  content: string;
}

export interface PluginDocsBundle {
  docs: PluginDocEntry[];
  sdkTypes: string;
  source: PluginDocSource;
  apiVersion: string;
  totalBytes: number;
}

export interface PluginDocSearchMatch {
  slug: string;
  title: string;
  fileName: string;
  matchCount: number;
  snippet: string;
}
