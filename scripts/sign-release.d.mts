import type crypto from "node:crypto";

export const RELEASE_SIGNATURE_SCHEMA: "hibi.release.sig/v1";
export const RELEASE_MANIFEST_FILENAME: "HIBI-RELEASE-SIGNATURES.json";
export const SHA256SUMS_FILENAME: "SHA256SUMS.txt";
export const SHA256SUMS_SIG_FILENAME: "SHA256SUMS.txt.sig";
export const DEFAULT_RELEASE_KEY_ID: string;
export const DEFAULT_PUBLIC_KEY_REL_PATH: string;

export interface SignedArtifactEntry {
  name: string;
  size: number;
  sha256: string;
  signature: string;
}

export interface SignedReleaseManifest {
  schemaVersion: "hibi.release.sig/v1";
  algorithm: "Ed25519";
  keyId: string;
  publicKeyFingerprint: string;
  repo: string;
  tag: string;
  version: string;
  publishedAt: string;
  sha256SumsFile: string;
  sha256SumsHash: string;
  sha256SumsSignature: string;
  artifacts: SignedArtifactEntry[];
  manifestSignature: string;
}

export function parsePrivateKeyInput(rawInput: string, passphrase?: string): crypto.KeyObject;
export function parsePublicKeyInput(rawInput: string): crypto.KeyObject;
export function deriveSpkiBase64(keyObject: crypto.KeyObject): string;
export function computeKeyFingerprint(spkiBase64: string): string;

export function buildCanonicalArtifactPayload(params: {
  keyId: string;
  repo: string;
  tag: string;
  version: string;
  name: string;
  size: number;
  sha256: string;
}): string;

export function buildCanonicalManifestPayload(params: {
  keyId: string;
  repo: string;
  tag: string;
  version: string;
  publishedAt: string;
  sha256SumsHash: string;
  artifacts: ReadonlyArray<{ name: string; size: number; sha256: string }>;
}): string;

export function hashFileStreaming(filePath: string): Promise<{ sha256: string; size: number }>;

export function signReleaseArtifacts(params: {
  files: string[];
  tag: string;
  repo: string;
  outDir: string;
  privateKeyInput: string | crypto.KeyObject;
  passphrase?: string;
  keyId?: string;
  publishedAt?: string;
  copyArtifactsToOutDir?: boolean;
}): Promise<{
  manifest: SignedReleaseManifest;
  manifestPath: string;
  sumsPath: string;
  sumsSigPath: string;
  writtenSigPaths: string[];
  publicKeySpkiBase64: string;
}>;

export function verifyReleaseDirectory(params: {
  dir: string;
  artifactsDir?: string;
  publicKeyInput: string | crypto.KeyObject;
  expectedTag?: string;
  expectedRepo?: string;
  expectedKeyId?: string;
  requireArtifactFiles?: boolean;
}): Promise<{
  verified: boolean;
  keyId: string;
  fingerprint: string;
  tag: string;
  version: string;
  repo: string;
  artifactCount: number;
}>;

export function runPreflightCheck(params: {
  privateKeyRaw: string;
  passphrase?: string;
  expectedPublicKeyRaw: string;
  keyId?: string;
}): {
  ok: true;
  keyId: string;
  fingerprint: string;
  spkiBase64: string;
};
