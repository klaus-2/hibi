import type { GitHubReleaseAsset } from "@/types/hibi";
import { translateNow } from "@/lib/i18n/i18nEngine";

/**
 * Pinned Hibi Official Release Ed25519 Public Key (SPKI DER, Base64).
 * Dedicated to OS installer releases (cryptographically domain-separated from the plugin registry key).
 * Private signing keys NEVER exist in source code — they live exclusively in GitHub Actions Secrets.
 */
export const RELEASE_SIGNATURE_SCHEMA = "hibi.release.sig/v1" as const;
export const RELEASE_MANIFEST_FILENAME = "HIBI-RELEASE-SIGNATURES.json" as const;
export const SHA256SUMS_SIG_FILENAME = "SHA256SUMS.txt.sig" as const;

export const OFFICIAL_RELEASE_KEY_ID = "hibi-release-ed25519-2026" as const;
export const OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64 =
  "MCowBQYDK2VwAyEAFg9ARxccddufXDtxujH8PfdoxiI0VNMQK7bMlYwufuI=";
export const OFFICIAL_RELEASE_KEY_FINGERPRINT = "80b3853c3b540250" as const;

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export interface ReleaseArtifactSignature {
  name: string;
  size: number;
  sha256: string;
  signature: string;
}

export interface ReleaseSignatureManifest {
  schemaVersion: typeof RELEASE_SIGNATURE_SCHEMA;
  algorithm: "Ed25519";
  keyId: string;
  publicKeyFingerprint?: string;
  repo: string;
  tag: string;
  version: string;
  publishedAt: string;
  sha256SumsFile?: string;
  sha256SumsHash: string;
  sha256SumsSignature?: string;
  artifacts: ReleaseArtifactSignature[];
  manifestSignature: string;
}

export interface ReleaseExpectedBinding {
  repo?: string;
  tag?: string;
  version?: string;
}

export interface ReleaseSignatureVerificationResult {
  valid: boolean;
  keyId: string | null;
  fingerprint: string | null;
  reason: string;
}

function readViteBuildEnv(key: "VITE_HIBI_RELEASE_PUBLIC_KEY" | "VITE_HIBI_RELEASE_KEY_ID"): string {
  const meta: object = import.meta;
  if (!("env" in meta)) return "";
  const envVal: unknown = meta.env;
  if (!envVal || typeof envVal !== "object" || !(key in envVal)) return "";
  const val: unknown = (envVal as Record<string, unknown>)[key];
  return typeof val === "string" ? val.trim() : "";
}

/**
 * Returns the active key-rotation map of pinned Ed25519 release public keys (`keyId -> SPKI Base64`).
 * Supports optional build-time override via `VITE_HIBI_RELEASE_PUBLIC_KEY` / `VITE_HIBI_RELEASE_KEY_ID`.
 */
export function getPinnedReleasePublicKeys(): Record<string, string> {
  const keys: Record<string, string> = {
    [OFFICIAL_RELEASE_KEY_ID]: OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64,
  };
  const customPub = readViteBuildEnv("VITE_HIBI_RELEASE_PUBLIC_KEY");
  const customKeyId = readViteBuildEnv("VITE_HIBI_RELEASE_KEY_ID") || OFFICIAL_RELEASE_KEY_ID;
  if (customPub) {
    keys[customKeyId] = customPub;
  }
  return keys;
}

export function getActiveReleaseKeyId(): string {
  return readViteBuildEnv("VITE_HIBI_RELEASE_KEY_ID") || OFFICIAL_RELEASE_KEY_ID;
}

function getSubtleCrypto(): SubtleCrypto {
  if (typeof globalThis.crypto?.subtle === "undefined") {
    throw new Error(
      translateNow(
        "ui_updates.sig_err_webcrypto_unavailable",
        undefined,
        "Web Crypto API (crypto.subtle) is unavailable in this runtime."
      )
    );
  }
  return globalThis.crypto.subtle;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  if (!clean) return new Uint8Array(0);
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(clean, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Computes the short 16-hex-char SHA-256 fingerprint of an SPKI DER Base64 Ed25519 key.
 */
export async function computePublicKeyFingerprint(spkiBase64: string): Promise<string> {
  const subtle = getSubtleCrypto();
  const der = base64ToUint8Array(spkiBase64);
  const digest = await subtle.digest("SHA-256", toArrayBuffer(der));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 8 && i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Canonical per-artifact signing payload (byte-for-byte identical to `scripts/sign-release.mjs` & `updater.rs`).
 */
export function buildCanonicalReleaseArtifactPayload(params: {
  keyId: string;
  repo: string;
  tag: string;
  version: string;
  name: string;
  size: number;
  sha256: string;
}): string {
  return [
    "HIBI-ARTIFACT-SIG-V1",
    `key_id=${params.keyId.trim()}`,
    `repo=${params.repo.trim()}`,
    `tag=${params.tag.trim()}`,
    `version=${params.version.trim()}`,
    `name=${params.name.trim()}`,
    `size=${String(params.size)}`,
    `sha256=${params.sha256.trim().toLowerCase()}`,
  ].join("\n");
}

/**
 * Canonical release manifest signing payload (byte-for-byte identical to `scripts/sign-release.mjs` & `updater.rs`).
 * Sorts artifacts deterministically by name.
 */
export function buildCanonicalReleaseManifestPayload(
  manifest: Pick<
    ReleaseSignatureManifest,
    "keyId" | "repo" | "tag" | "version" | "publishedAt" | "sha256SumsHash" | "artifacts"
  >
): string {
  const sorted = [...manifest.artifacts].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
  const lines = [
    "HIBI-RELEASE-SIG-V1",
    `key_id=${manifest.keyId.trim()}`,
    `repo=${manifest.repo.trim()}`,
    `tag=${manifest.tag.trim()}`,
    `version=${manifest.version.trim()}`,
    `published_at=${manifest.publishedAt.trim()}`,
    `sha256sums_sha256=${manifest.sha256SumsHash.trim().toLowerCase()}`,
  ];
  for (const art of sorted) {
    lines.push(`file=${art.name.trim()}|${String(art.size)}|${art.sha256.trim().toLowerCase()}`);
  }
  return lines.join("\n");
}

/**
 * Strictly parses and validates an untrusted `HIBI-RELEASE-SIGNATURES.json` payload.
 */
export function parseReleaseSignatureManifest(raw: unknown): ReleaseSignatureManifest | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const r = obj as Record<string, unknown>;

  if (r.schemaVersion !== RELEASE_SIGNATURE_SCHEMA) return null;
  if (r.algorithm !== "Ed25519") return null;

  const keyId = typeof r.keyId === "string" ? r.keyId.trim() : "";
  const repo = typeof r.repo === "string" ? r.repo.trim() : "";
  const tag = typeof r.tag === "string" ? r.tag.trim() : "";
  const version = typeof r.version === "string" ? r.version.trim() : "";
  const publishedAt = typeof r.publishedAt === "string" ? r.publishedAt.trim() : "";
  const sha256SumsHash =
    typeof r.sha256SumsHash === "string" ? r.sha256SumsHash.trim().toLowerCase() : "";
  const manifestSignature =
    typeof r.manifestSignature === "string" ? r.manifestSignature.trim() : "";

  if (
    !keyId ||
    !repo ||
    !tag ||
    !version ||
    !publishedAt ||
    !SHA256_HEX_RE.test(sha256SumsHash) ||
    !manifestSignature
  ) {
    return null;
  }

  if (!Array.isArray(r.artifacts) || r.artifacts.length === 0) return null;

  const artifacts: ReleaseArtifactSignature[] = [];
  for (const item of r.artifacts) {
    if (!item || typeof item !== "object") return null;
    const a = item as Record<string, unknown>;
    const name = typeof a.name === "string" ? a.name.trim() : "";
    const size = typeof a.size === "number" && Number.isSafeInteger(a.size) && a.size >= 0 ? a.size : -1;
    const sha256 = typeof a.sha256 === "string" ? a.sha256.trim().toLowerCase() : "";
    const signature = typeof a.signature === "string" ? a.signature.trim() : "";
    if (!name || size < 0 || !SHA256_HEX_RE.test(sha256) || !signature) return null;
    artifacts.push({ name, size, sha256, signature });
  }

  return {
    schemaVersion: RELEASE_SIGNATURE_SCHEMA,
    algorithm: "Ed25519",
    keyId,
    publicKeyFingerprint:
      typeof r.publicKeyFingerprint === "string" ? r.publicKeyFingerprint.trim() : undefined,
    repo,
    tag,
    version,
    publishedAt,
    sha256SumsFile: typeof r.sha256SumsFile === "string" ? r.sha256SumsFile.trim() : undefined,
    sha256SumsHash,
    sha256SumsSignature:
      typeof r.sha256SumsSignature === "string" ? r.sha256SumsSignature.trim() : undefined,
    artifacts,
    manifestSignature,
  };
}

/**
 * Verifies a raw Ed25519 signature (64 bytes, base64) over raw bytes using Web Crypto SubtleCrypto.
 */
export async function verifyEd25519SignatureBytes(
  messageBytes: Uint8Array,
  signatureBase64: string,
  publicKeySpkiBase64: string = OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64
): Promise<boolean> {
  if (!signatureBase64 || !publicKeySpkiBase64) return false;
  try {
    const subtle = getSubtleCrypto();
    const keyBytes = base64ToUint8Array(publicKeySpkiBase64);
    const sigBytes = base64ToUint8Array(signatureBase64);
    if (sigBytes.byteLength !== 64 || keyBytes.byteLength === 0) return false;

    const publicKey = await subtle.importKey(
      "spki",
      toArrayBuffer(keyBytes),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    return await subtle.verify(
      { name: "Ed25519" },
      publicKey,
      toArrayBuffer(sigBytes),
      toArrayBuffer(messageBytes)
    );
  } catch {
    return false;
  }
}

/**
 * Verifies a detached `SHA256SUMS.txt.sig` Ed25519 signature over the exact UTF-8 bytes of `SHA256SUMS.txt`.
 */
export async function verifySha256SumsSignature(
  sha256SumsText: string,
  signatureBase64: string,
  publicKeySpkiBase64: string = OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64
): Promise<boolean> {
  const bytes = new TextEncoder().encode(sha256SumsText);
  return verifyEd25519SignatureBytes(bytes, signatureBase64.trim(), publicKeySpkiBase64);
}

/**
 * Verifies the top-level Ed25519 signature and anti-downgrade bindings (repo/tag/version)
 * of `HIBI-RELEASE-SIGNATURES.json`.
 */
export async function verifyReleaseManifest(
  manifest: ReleaseSignatureManifest,
  expected: ReleaseExpectedBinding = {},
  pinnedKeys: Record<string, string> = getPinnedReleasePublicKeys()
): Promise<ReleaseSignatureVerificationResult> {
  const pubKeyB64 = pinnedKeys[manifest.keyId];
  if (!pubKeyB64) {
    return {
      valid: false,
      keyId: manifest.keyId,
      fingerprint: null,
      reason: translateNow(
        "ui_updates.sig_err_unknown_key",
        { keyId: manifest.keyId },
        `Unknown or untrusted Ed25519 key: '${manifest.keyId}'.`
      ),
    };
  }

  const fingerprint = await computePublicKeyFingerprint(pubKeyB64);

  if (expected.repo && manifest.repo.toLowerCase() !== expected.repo.trim().toLowerCase()) {
    return {
      valid: false,
      keyId: manifest.keyId,
      fingerprint,
      reason: translateNow(
        "ui_updates.sig_err_repo_mismatch",
        { actual: manifest.repo, expected: expected.repo },
        `Signed repository ('${manifest.repo}') does not match expected ('${expected.repo}').`
      ),
    };
  }
  if (expected.tag && manifest.tag !== expected.tag.trim()) {
    return {
      valid: false,
      keyId: manifest.keyId,
      fingerprint,
      reason: translateNow(
        "ui_updates.sig_err_tag_mismatch",
        { actual: manifest.tag, expected: expected.tag },
        `Signed tag ('${manifest.tag}') does not match expected ('${expected.tag}').`
      ),
    };
  }
  if (
    expected.version &&
    manifest.version.replace(/^v/i, "") !== expected.version.trim().replace(/^v/i, "")
  ) {
    return {
      valid: false,
      keyId: manifest.keyId,
      fingerprint,
      reason: translateNow(
        "ui_updates.sig_err_version_mismatch",
        { actual: manifest.version, expected: expected.version },
        `Signed version ('${manifest.version}') does not match expected ('${expected.version}').`
      ),
    };
  }

  const canonical = buildCanonicalReleaseManifestPayload(manifest);
  const ok = await verifyEd25519SignatureBytes(
    new TextEncoder().encode(canonical),
    manifest.manifestSignature,
    pubKeyB64
  );

  if (!ok) {
    return {
      valid: false,
      keyId: manifest.keyId,
      fingerprint,
      reason: translateNow(
        "ui_updates.sig_err_invalid_manifest",
        undefined,
        "Invalid release manifest Ed25519 signature."
      ),
    };
  }

  return {
    valid: true,
    keyId: manifest.keyId,
    fingerprint,
    reason: translateNow(
      "ui_updates.sig_ok_manifest",
      undefined,
      "Release manifest Ed25519 signature verified."
    ),
  };
}

/**
 * Full artifact verification: validates the signed manifest AND verifies the artifact's
 * size, SHA-256 digest, and per-artifact canonical Ed25519 signature.
 */
export async function verifyReleaseArtifact(
  manifest: ReleaseSignatureManifest,
  artifactName: string,
  actualSha256Hex: string,
  actualSizeBytes: number,
  expected: ReleaseExpectedBinding = {},
  pinnedKeys: Record<string, string> = getPinnedReleasePublicKeys()
): Promise<ReleaseSignatureVerificationResult> {
  const manifestCheck = await verifyReleaseManifest(manifest, expected, pinnedKeys);
  if (!manifestCheck.valid) return manifestCheck;

  const pubKeyB64 = pinnedKeys[manifest.keyId];
  const entry = manifest.artifacts.find(
    (a) => a.name.toLowerCase() === artifactName.trim().toLowerCase()
  );
  if (!entry) {
    return {
      valid: false,
      keyId: manifest.keyId,
      fingerprint: manifestCheck.fingerprint,
      reason: translateNow(
        "ui_updates.sig_err_missing_artifact",
        { name: artifactName },
        `Installer '${artifactName}' is missing from the signed manifest.`
      ),
    };
  }

  if (entry.size !== actualSizeBytes) {
    return {
      valid: false,
      keyId: manifest.keyId,
      fingerprint: manifestCheck.fingerprint,
      reason: translateNow(
        "ui_updates.sig_err_size_mismatch",
        { actual: actualSizeBytes, expected: entry.size },
        `Installer size does not match signed manifest (${actualSizeBytes} vs ${entry.size}).`
      ),
    };
  }

  if (entry.sha256.toLowerCase() !== actualSha256Hex.trim().toLowerCase()) {
    return {
      valid: false,
      keyId: manifest.keyId,
      fingerprint: manifestCheck.fingerprint,
      reason: translateNow(
        "ui_updates.sig_err_sha256_mismatch",
        undefined,
        "Installer SHA-256 digest does not match signed manifest."
      ),
    };
  }

  const artCanonical = buildCanonicalReleaseArtifactPayload({
    keyId: manifest.keyId,
    repo: manifest.repo,
    tag: manifest.tag,
    version: manifest.version,
    name: entry.name,
    size: entry.size,
    sha256: entry.sha256,
  });

  const artOk = await verifyEd25519SignatureBytes(
    new TextEncoder().encode(artCanonical),
    entry.signature,
    pubKeyB64
  );

  if (!artOk) {
    return {
      valid: false,
      keyId: manifest.keyId,
      fingerprint: manifestCheck.fingerprint,
      reason: translateNow(
        "ui_updates.sig_err_invalid_artifact_sig",
        { name: entry.name },
        `Individual Ed25519 signature for installer '${entry.name}' is invalid.`
      ),
    };
  }

  return {
    valid: true,
    keyId: manifest.keyId,
    fingerprint: manifestCheck.fingerprint,
    reason: translateNow(
      "ui_updates.sig_ok_artifact",
      undefined,
      "Installer Ed25519 signature and SHA-256 integrity verified."
    ),
  };
}

export function findReleaseSignatureManifestAsset(
  assets: GitHubReleaseAsset[],
  isAllowedUrl: (url: string) => boolean
): GitHubReleaseAsset | null {
  const valid = assets.filter((a) => isAllowedUrl(a.download_url));
  return (
    valid.find((a) => a.name.toLowerCase() === RELEASE_MANIFEST_FILENAME.toLowerCase()) ??
    valid.find((a) => a.name.toLowerCase() === SHA256SUMS_SIG_FILENAME.toLowerCase()) ??
    null
  );
}
