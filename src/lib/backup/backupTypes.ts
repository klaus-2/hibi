import type { HibiThemeConfig, Options } from "@/types/hibi";
import type { AiServicesConfig } from "@/types/ai";
import type { GlossaryConfig } from "@/lib/glossary/glossaryStore";
import type {
  TranslationCacheConfig,
  TranslationCacheStoreState,
} from "@/lib/cache/translationCache";
import type { SourceLanguageRoutingConfig } from "@/lib/routing/sourceLangRouting";
import type { LayoutProfile, WorkspaceLayoutConfig } from "@/lib/layout/layoutTypes";

export const HIBI_BACKUP_SCHEMA = "hibi.encrypted-backup/v1" as const;
export const HIBI_BACKUP_MAGIC = "HIBIBKP1" as const;
export const HIBI_BACKUP_VERSION = 1 as const;
export const HIBI_BACKUP_HKDF_INFO = "hibi-backup-v1-enc" as const;
export const HIBI_BACKUP_FILE_EXTENSION = ".hibi-backup" as const;

export const HIBI_BACKUP_DEFAULT_PBKDF2_ITERATIONS = 600_000;
export const HIBI_BACKUP_MIN_PBKDF2_ITERATIONS = 100_000;
export const HIBI_BACKUP_MAX_PBKDF2_ITERATIONS = 5_000_000;
export const HIBI_BACKUP_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const HIBI_BACKUP_MAX_DECOMPRESSED_BYTES = 100 * 1024 * 1024;
export const HIBI_BACKUP_STANDARD_MIN_PASSPHRASE_LENGTH = 8;
export const HIBI_BACKUP_VAULT_MIN_PASSPHRASE_LENGTH = 10;

export type HibiBackupSectionId =
  | "settings"
  | "glossaries"
  | "translationMemory"
  | "themes"
  | "aiProfiles"
  | "layouts";

export const ALL_HIBI_BACKUP_SECTIONS: readonly HibiBackupSectionId[] = [
  "settings",
  "glossaries",
  "translationMemory",
  "themes",
  "aiProfiles",
  "layouts",
] as const;

export type HibiBackupSecretsMode = "redacted" | "encrypted-vault";

export type HibiBackupRestoreStrategy = "merge" | "replace";

export type HibiBackupCompression = "gzip" | "none";

export interface HibiBackupSectionCounts {
  settingsKeys: number;
  glossaryEntries: number;
  translationMemoryEntries: number;
  aiProfiles: number;
  aiSecretsIncluded: number;
  layoutProfiles: number;
  hasTheme: boolean;
}

export interface HibiBackupHeaderMeta {
  createdAt: string;
  appVersion: string;
  sections: HibiBackupSectionId[];
  secretsMode: HibiBackupSecretsMode;
  counts: HibiBackupSectionCounts;
}

export interface HibiBackupKdfDescriptor {
  name: "PBKDF2-SHA256";
  hkdfInfo: typeof HIBI_BACKUP_HKDF_INFO;
  iterations: number;
  saltB64: string;
}

export interface HibiBackupCipherDescriptor {
  name: "AES-256-GCM";
  ivB64: string;
  tagBits: 128;
}

export interface HibiBackupEnvelopeV1 {
  schema: typeof HIBI_BACKUP_SCHEMA;
  magic: typeof HIBI_BACKUP_MAGIC;
  version: typeof HIBI_BACKUP_VERSION;
  kdf: HibiBackupKdfDescriptor;
  cipher: HibiBackupCipherDescriptor;
  compression: HibiBackupCompression;
  headerMeta: HibiBackupHeaderMeta;
  ciphertextB64: string;
}

export interface HibiBackupSettingsSection {
  options: Partial<Omit<Options, "AiServices" | "HibiTheme">>;
  sourceLanguageRouting?: SourceLanguageRoutingConfig;
  uiLocale?: string;
}

export interface HibiBackupTranslationMemorySection {
  config: TranslationCacheConfig;
  state: TranslationCacheStoreState;
}

export interface HibiBackupAiProfilesSection {
  aiServices: AiServicesConfig;
  ocrApiKey?: string;
  libreTranslateApiKey?: string;
  proxyPassword?: string;
  redactedServiceIds: string[];
  redactedSecretFieldsCount: number;
}

export interface HibiBackupLayoutsSection {
  activeConfig: WorkspaceLayoutConfig;
  customProfiles: LayoutProfile[];
}

export interface HibiBackupSectionsData {
  settings?: HibiBackupSettingsSection;
  glossaries?: GlossaryConfig;
  translationMemory?: HibiBackupTranslationMemorySection;
  themes?: HibiThemeConfig;
  aiProfiles?: HibiBackupAiProfilesSection;
  layouts?: HibiBackupLayoutsSection;
}

export interface HibiBackupPayloadV1 {
  payloadVersion: 1;
  exportedAt: string;
  appVersion: string;
  secretsMode: HibiBackupSecretsMode;
  sections: HibiBackupSectionsData;
  integrity: {
    algorithm: "SHA-256";
    sectionsDigestHex: string;
  };
}

export type HibiBackupErrorCode =
  | "INVALID_FORMAT"
  | "UNSUPPORTED_VERSION"
  | "UNSAFE_KDF_PARAMS"
  | "PAYLOAD_TOO_LARGE"
  | "PASSPHRASE_TOO_SHORT"
  | "WRONG_PASSPHRASE_OR_TAMPERED"
  | "CHECKSUM_MISMATCH"
  | "CORRUPT_PAYLOAD"
  | "CRYPTO_UNAVAILABLE";

export class HibiBackupError extends Error {
  readonly code: HibiBackupErrorCode;

  constructor(code: HibiBackupErrorCode, message: string) {
    super(message);
    this.name = "HibiBackupError";
    this.code = code;
  }
}

export type PassphraseStrengthLevel = "empty" | "weak" | "fair" | "strong" | "excellent";

export interface PassphraseStrength {
  level: PassphraseStrengthLevel;
  score: number;
  estimatedBits: number;
  meetsStandardMin: boolean;
  meetsVaultMin: boolean;
}

export interface HibiBackupInspectResult {
  valid: true;
  fileBytes: number;
  envelope: HibiBackupEnvelopeV1;
  headerMeta: HibiBackupHeaderMeta;
  kdfIterations: number;
  compression: HibiBackupCompression;
  fingerprintHex: string;
}

export interface HibiBackupEncryptResult {
  bytes: Uint8Array;
  envelope: HibiBackupEnvelopeV1;
  fingerprintHex: string;
  uncompressedBytes: number;
  compressedBytes: number;
}

export interface HibiBackupHistoryEntry {
  id: string;
  direction: "export" | "import";
  fileName: string;
  timestamp: string;
  sections: HibiBackupSectionId[];
  secretsMode: HibiBackupSecretsMode;
  byteSize: number;
  fingerprintHex: string;
}
