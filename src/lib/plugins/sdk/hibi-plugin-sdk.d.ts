/**
 * Hibi Plugin SDK — Official TypeScript Definitions (API v1.2.0)
 *
 * Single source of truth imported directly by the Hibi host application and
 * bundled into generated plugin scaffolds for strict compile-time safety
 * against the Hibi v1 sandbox runtime.
 */

export type HibiManifestSchemaVersion = "hibi.plugin.manifest/v1";

export type HibiPermission =
  | "text.read"
  | "text.transform"
  | "translation.preprocess"
  | "translation.postprocess"
  | "command.register"
  | "tts.preprocess"
  | "ocr.postprocess"
  | "storage.local"
  | "clipboard.write"
  | "ui.toast"
  | "network.fetch";

export type HibiPluginCategory =
  | "translation"
  | "productivity"
  | "formatting"
  | "language"
  | "developer"
  | "accessibility";

export type HibiPluginTrustTier = "verified" | "sideloaded";

export type HibiPluginHookName =
  | "transform"
  | "preprocess"
  | "postprocess"
  | "command"
  | "tts"
  | "ocr";

export type HibiPluginAction = HibiPluginHookName;

export type HibiPluginSettingType = "string" | "boolean" | "number";

export type HibiPluginSettingValue = string | boolean | number;

export type HibiPluginSettingsMap = Readonly<Record<string, HibiPluginSettingValue>>;

export type HibiPluginMetadataValue = string | number | boolean;

export type HibiPluginMetadataMap = Record<string, HibiPluginMetadataValue>;

export interface HibiPluginAuthor {
  name: string;
  github?: string;
  url?: string;
}

export interface HibiPluginCommandContribution {
  id: string;
  title: string;
  description?: string;
  shortcutHint?: string;
}

export interface HibiPluginSettingField {
  key: string;
  label: string;
  type: HibiPluginSettingType;
  defaultValue: HibiPluginSettingValue;
  description?: string;
}

export interface HibiPluginContributes {
  commands?: HibiPluginCommandContribution[];
  hooks?: HibiPluginHookName[];
  settings?: HibiPluginSettingField[];
}

export interface HibiPluginManifest {
  manifestVersion: HibiManifestSchemaVersion;
  id: string;
  name: string;
  version: string;
  apiVersion: string;
  engines: {
    hibi: string;
  };
  description: string;
  author: HibiPluginAuthor;
  license: string;
  category: HibiPluginCategory;
  tags: string[];
  permissions: HibiPermission[];
  /** Explicit HTTPS hostnames allowed when `network.fetch` is requested (no wildcards) */
  allowedHosts?: string[];
  contributes?: HibiPluginContributes;
  /** SHA-256 digest of `code` in format `sha256-<64 hex chars>` */
  integrity: string;
  /** Optional base64 Ed25519 signature over canonical manifest+integrity payload */
  signature?: string;
  /** Key identifier for rotation, e.g. `hibi-official-ed25519-2026` */
  signatureKeyId?: string;
  repository?: string;
  homepage?: string;
  minAppNote?: string;
}

export interface HibiPluginPackageBundle {
  manifest: HibiPluginManifest;
  /** Self-contained JS module source executed strictly inside the Worker sandbox */
  code: string;
  /** Optional sample input used by the in-app Sandbox Test Runner */
  sampleInput?: string;
}

export interface HibiTtsMetadata {
  voiceId?: string | null;
  langCode?: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  slot?: "source" | "translation";
}

export interface HibiTtsOverrides {
  /** Speech rate multiplier clamped by host to 0.5..2.0 */
  rate?: number;
  /** Pitch multiplier clamped by host to 0.5..2.0 */
  pitch?: number;
  /** Volume multiplier clamped by host to 0.0..1.0 */
  volume?: number;
}

export interface HibiOcrMetadata {
  ocrLangCode?: string;
  providerId?: string;
  confidence?: number;
  imageWidth?: number;
  imageHeight?: number;
  lineCount?: number;
  sourceKind?: "screen" | "upload" | "paste" | "drop" | "sample";
}

export interface HibiPluginContext {
  readonly action: HibiPluginAction;
  readonly commandId?: string;
  readonly text: string;
  readonly translatedText?: string;
  readonly sourceLang?: string;
  readonly targetLang?: string;
  readonly settings?: HibiPluginSettingsMap;
  /** Populated when `action === "tts"` */
  readonly tts?: Readonly<HibiTtsMetadata>;
  /** Populated when `action === "ocr"` */
  readonly ocr?: Readonly<HibiOcrMetadata>;
}

export interface HibiTransformContext extends HibiPluginContext {
  readonly action: "transform";
}

export interface HibiPreProcessContext extends HibiPluginContext {
  readonly action: "preprocess";
}

export interface HibiPostProcessContext extends HibiPluginContext {
  readonly action: "postprocess";
}

export interface HibiCommandContext extends HibiPluginContext {
  readonly action: "command";
  readonly commandId?: string;
}

export interface HibiTtsContext extends HibiPluginContext {
  readonly action: "tts";
  readonly tts?: Readonly<HibiTtsMetadata>;
}

export interface HibiOcrContext extends HibiPluginContext {
  readonly action: "ocr";
  readonly ocr?: Readonly<HibiOcrMetadata>;
}

export interface HibiPluginResult {
  outputText?: string;
  summary?: string;
  metadata?: HibiPluginMetadataMap;
  /** Optional audio synthesis overrides returned by `onTTS` (clamped safely by host) */
  ttsOverrides?: HibiTtsOverrides;
}

export type HibiPluginReturnValue =
  | Promise<HibiPluginResult | string>
  | HibiPluginResult
  | string;

export type HibiPluginHookHandler<TContext extends HibiPluginContext = HibiPluginContext> = (
  ctx: TContext,
  hibi: HibiPluginApiV1
) => HibiPluginReturnValue;

export interface HibiPluginNetFetchInit {
  method?: "GET" | "POST";
  body?: string;
}

export interface HibiPluginApiV1 {
  readonly apiVersion: string;
  readonly plugin: Readonly<{
    id: string;
    version: string;
    trustTier: HibiPluginTrustTier;
    grantedPermissions: readonly HibiPermission[];
  }>;
  readonly log: Readonly<{
    info(message: string): void;
    warn(message: string): void;
  }>;
  readonly ui: Readonly<{
    /** Requires permission: `ui.toast` */
    notify(title: string, detail?: string): Promise<boolean>;
  }>;
  readonly clipboard: Readonly<{
    /** Requires permission: `clipboard.write` */
    writeText(text: string): Promise<boolean>;
  }>;
  readonly storage: Readonly<{
    /** Requires permission: `storage.local` (1 MB isolated quota per plugin) */
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<boolean>;
    remove(key: string): Promise<boolean>;
    keys(): Promise<string[]>;
  }>;
  readonly net: Readonly<{
    /** Requires permission: `network.fetch` + hostname declared in manifest `allowedHosts` (HTTPS only) */
    fetchJson<T = unknown>(url: string, init?: HibiPluginNetFetchInit): Promise<T>;
  }>;
}

export interface HibiPluginModule {
  /**
   * Invoked automatically during the translation pre-process pipeline (right after
   * `onPreProcess`, for enabled plugins declaring `contributes.hooks: ["transform"]`
   * that did not already run `onPreProcess`), and also on demand from the Translator
   * Plugins menu or Sandbox Runner (requires `text.transform`).
   * For strictly manual-only actions, expose `onCommand` (`command.register`) without
   * declaring `"transform"` in `contributes.hooks`.
   */
  onTransform?: HibiPluginHookHandler<HibiTransformContext>;
  /** Invoked automatically before sending text to translation engine (requires `translation.preprocess`). */
  onPreProcess?: HibiPluginHookHandler<HibiPreProcessContext>;
  /** Invoked automatically after receiving translated text (requires `translation.postprocess`). */
  onPostProcess?: HibiPluginHookHandler<HibiPostProcessContext>;
  /** Invoked from Command Palette (`Ctrl+K`) or Plugins menu (requires `command.register`). */
  onCommand?: HibiPluginHookHandler<HibiCommandContext>;
  /** Invoked before text-to-speech synthesis to normalize pronunciation/prosody (requires `tts.preprocess`). */
  onTTS?: HibiPluginHookHandler<HibiTtsContext>;
  /** Invoked after OCR extraction to clean line breaks, noise, or ligatures (requires `ocr.postprocess`). */
  onOCR?: HibiPluginHookHandler<HibiOcrContext>;
}
