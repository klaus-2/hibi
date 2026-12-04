import type crypto from "node:crypto";

export const REGISTRY_SCHEMA_VERSION: "hibi.registry/v1";
export const PLUGIN_MANIFEST_VERSION: "hibi.plugin.manifest/v1";
export const DEFAULT_REGISTRY_REL_PATH: string;
export const DEFAULT_PUBLIC_KEY_REL_PATH: string;
export const DEFAULT_PLUGIN_CRYPTO_REL_PATH: string;
export const DEFAULT_REGISTRY_KEY_ID: string;
export const MAX_PLUGIN_BUNDLE_BYTES: number;

export const VALID_PLUGIN_ID_RE: RegExp;
export const VALID_SEMVER_RE: RegExp;
export const VALID_PERMISSIONS: Set<string>;
export const VALID_CATEGORIES: Set<string>;
export const BLOCKED_PATTERNS: ReadonlyArray<{ code: string; re: RegExp }>;

export interface RegistryPluginManifest {
  manifestVersion: string;
  id: string;
  name: string;
  version: string;
  apiVersion: string;
  engines: { hibi: string };
  description: string;
  author: { name: string; github?: string; url?: string };
  license: string;
  category: string;
  tags?: string[];
  permissions: string[];
  allowedHosts?: string[];
  integrity: string;
  signature?: string;
  signatureKeyId?: string;
  repository?: string;
  homepage?: string;
}

export interface RegistryPluginEntry {
  registryChannel: string;
  addedInVersion: string;
  updatedAt: string;
  featured?: boolean;
  prNumber?: number;
  sampleInput?: string;
  manifest: RegistryPluginManifest;
  code: string;
}

export interface RegistryPreflightResult {
  ok: true;
  keyId: string;
  spkiBase64: string;
  fingerprint: string;
}

export interface RegistrySignResult {
  changed: boolean;
  needsSigning: boolean;
  pendingIds: string[];
  signedIds: string[];
  skippedIds: string[];
  keyId: string;
  fingerprint: string;
  registryPath: string;
}

export interface RegistryVerifyResult {
  valid: boolean;
  errors: string[];
  pluginCount: number;
  signedCount: number;
  unsignedIds: string[];
  keyId: string | null;
  fingerprint: string | null;
}

export interface GeneratedRegistryKeypair {
  privateKeyPath: string;
  publicKeyPath: string;
  spkiBase64: string;
  fingerprint: string;
}

export function parsePluginSigningPrivateKey(
  rawInput: string,
  passphrase?: string
): crypto.KeyObject;

export function parsePluginSigningPublicKey(rawInput: string): crypto.KeyObject;
export function deriveSpkiBase64(keyObject: crypto.KeyObject): string;
export function computeKeyFingerprint(spkiBase64: string): string;
export function extractPinnedPublicKeyFromSource(sourceText: string): {
  keyId: string | null;
  spkiBase64: string | null;
};

export function computePluginIntegrity(code: string): string;
export function buildCanonicalPluginPayload(
  manifest: Pick<
    RegistryPluginManifest,
    "id" | "version" | "apiVersion" | "engines" | "integrity" | "permissions" | "allowedHosts"
  >
): string;
export function isValidAllowedHost(host: string): boolean;

export function auditPluginEntryForSigning(
  entry: unknown,
  options?: { checkIntegrity?: boolean }
): { ok: boolean; errors: string[] };

export function verifyPluginEntrySignature(
  entry: unknown,
  publicKey: crypto.KeyObject,
  expectedKeyId?: string
): { valid: boolean; reason: string | null };

export function runRegistryPreflightCheck(params: {
  privateKeyRaw: string | crypto.KeyObject;
  passphrase?: string;
  expectedPublicKeyRaw: string | crypto.KeyObject;
  keyId?: string;
  indexPublicKeySpkiB64?: string;
  pinnedCodePublicKeySpkiB64?: string;
  pinnedCodeKeyId?: string;
}): RegistryPreflightResult;

export function verifyPluginRegistry(params: {
  registryPath: string;
  publicKeyPath: string;
  requireSignatures?: boolean;
  expectedKeyId?: string;
  checkKeySync?: boolean;
  pluginCryptoPath?: string;
}): RegistryVerifyResult;

export function signPluginRegistry(params: {
  registryPath: string;
  publicKeyPath: string;
  privateKeyInput?: string | crypto.KeyObject;
  passphrase?: string;
  keyId?: string;
  onlyIds?: string[];
  signAll?: boolean;
  dryRun?: boolean;
  checkOnly?: boolean;
  nowIso?: string;
  pluginCryptoPath?: string;
}): RegistrySignResult;

export function generatePluginRegistryKeypair(params: {
  outDir: string;
  passphrase?: string;
}): GeneratedRegistryKeypair;
