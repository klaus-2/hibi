#!/usr/bin/env node
/**
 * Hibi Official Plugin Registry — Ed25519 Signer, Preflight Guard & Verifier
 *
 * Zero-dependency Node.js (>=20) CLI using built-in `node:crypto` (Ed25519 + SHA-256).
 * Produces canonical `HIBI-PLUGIN-SIG-V1` signatures byte-for-byte compatible with
 * `src/lib/plugins/pluginCrypto.ts` (Web Crypto Ed25519) and
 * `scripts/validate-plugin-registry.mjs`.
 *
 * Security invariants:
 *   - Private key is NEVER accepted via CLI flags or stored in the repository;
 *     it is read exclusively from `HIBI_PLUGIN_SIGNING_PRIVATE_KEY`
 *     (raw PKCS#8 PEM or Base64-encoded PEM) plus optional
 *     `HIBI_PLUGIN_SIGNING_KEY_PASSWORD`.
 *   - Fail-closed preflight verifies in constant time that the signing key matches
 *     `registry/plugins/public-key.pem`, `registry/plugins/index.json`, and
 *     `OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64` in `src/lib/plugins/pluginCrypto.ts`.
 *   - Refuses to sign any plugin that fails manifest validation, SSRF host checks,
 *     or static security audit rules.
 *   - Re-verifies every signature immediately after signing before atomically
 *     writing `registry/plugins/index.json`.
 *
 * Usage:
 *   node scripts/sign-plugin-registry.mjs keygen [--out-dir ./plugin-keys] [--passphrase-env HIBI_PLUGIN_SIGNING_KEY_PASSWORD]
 *   node scripts/sign-plugin-registry.mjs preflight [--registry registry/plugins/index.json] [--public-key registry/plugins/public-key.pem] [--key-id hibi-official-ed25519-2026]
 *   node scripts/sign-plugin-registry.mjs sign [--registry registry/plugins/index.json] [--public-key registry/plugins/public-key.pem] [--key-id hibi-official-ed25519-2026] [--only id1,id2] [--all] [--dry-run] [--check] [--json]
 *   node scripts/sign-plugin-registry.mjs verify [--registry registry/plugins/index.json] [--public-key registry/plugins/public-key.pem] [--require-signatures] [--check-key-sync] [--json]
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const REGISTRY_SCHEMA_VERSION = "hibi.registry/v1";
export const PLUGIN_MANIFEST_VERSION = "hibi.plugin.manifest/v1";
export const DEFAULT_REGISTRY_REL_PATH = "registry/plugins/index.json";
export const DEFAULT_PUBLIC_KEY_REL_PATH = "registry/plugins/public-key.pem";
export const DEFAULT_PLUGIN_CRYPTO_REL_PATH = "src/lib/plugins/pluginCrypto.ts";
export const DEFAULT_REGISTRY_KEY_ID = "hibi-official-ed25519-2026";
export const MAX_PLUGIN_BUNDLE_BYTES = 512 * 1024;

export const VALID_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9.-]{2,63}$/;
export const VALID_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const VALID_PERMISSIONS = new Set([
  "text.read",
  "text.transform",
  "translation.preprocess",
  "translation.postprocess",
  "command.register",
  "tts.preprocess",
  "ocr.postprocess",
  "storage.local",
  "clipboard.write",
  "ui.toast",
  "network.fetch",
]);

export const VALID_CATEGORIES = new Set([
  "translation",
  "productivity",
  "formatting",
  "language",
  "developer",
  "accessibility",
]);

export const BLOCKED_PATTERNS = [
  { code: "NO_EVAL", re: /\beval\s*\(/ },
  { code: "NO_NEW_FUNCTION", re: /\bnew\s+Function\s*\(|\bconstructor\s*\.\s*constructor\b/ },
  { code: "NO_IMPORT_SCRIPTS", re: /\bimportScripts\s*\(/ },
  { code: "NO_PROTO", re: /__proto__|Object\s*\.\s*setPrototypeOf/ },
  { code: "NO_HOST_STORAGE", re: /\b(?:document\.cookie|localStorage|sessionStorage|indexedDB)\b/ },
];

const PRIVATE_IP_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[::1\]|::1|172\.(1[6-9]|2\d|3[0-1])\.)/i;
const RAW_IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const VALID_FQDN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/* -------------------------------------------------------------------------- */
/*  1. Key Parsing, Derivation & Constant-Time Comparison                     */
/* -------------------------------------------------------------------------- */

function timingSafeStringEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ""), "utf8");
  const bufB = Buffer.from(String(b ?? ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Parses an Ed25519 PKCS#8 private key from raw PEM or Base64-encoded PEM.
 * Supports optional passphrase for encrypted PKCS#8 keys.
 */
export function parsePluginSigningPrivateKey(rawInput, passphrase) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) {
    throw new Error(
      "Missing private key. Set the HIBI_PLUGIN_SIGNING_PRIVATE_KEY environment variable."
    );
  }

  let pemText = trimmed;
  if (!pemText.includes("-----BEGIN")) {
    const normalized = pemText.replace(/\\n/g, "\n").trim();
    if (normalized.includes("-----BEGIN")) {
      pemText = normalized;
    } else {
      const decoded = Buffer.from(trimmed.replace(/\s+/g, ""), "base64").toString("utf8").trim();
      if (decoded.includes("-----BEGIN")) {
        pemText = decoded;
      } else {
        throw new Error(
          "Invalid private key format. Provide an Ed25519 PKCS#8 PEM (raw or Base64-encoded PEM)."
        );
      }
    }
  } else {
    pemText = pemText.replace(/\\n/g, "\n");
  }

  let keyObject;
  try {
    keyObject = crypto.createPrivateKey({
      key: pemText,
      format: "pem",
      ...(passphrase ? { passphrase } : {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to load plugin registry Ed25519 private key: ${msg}`);
  }

  if (keyObject.asymmetricKeyType !== "ed25519") {
    throw new Error(
      `Unsupported private key type: "${keyObject.asymmetricKeyType}". Only Ed25519 is supported.`
    );
  }
  return keyObject;
}

/**
 * Parses an Ed25519 SPKI public key from PEM or raw SPKI Base64 string.
 */
export function parsePluginSigningPublicKey(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) {
    throw new Error("Missing registry Ed25519 public key.");
  }

  let keyObject;
  try {
    if (trimmed.includes("-----BEGIN")) {
      keyObject = crypto.createPublicKey({
        key: trimmed.replace(/\\n/g, "\n"),
        format: "pem",
      });
    } else {
      const der = Buffer.from(trimmed.replace(/\s+/g, ""), "base64");
      keyObject = crypto.createPublicKey({
        key: der,
        format: "der",
        type: "spki",
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to load registry Ed25519 public key: ${msg}`);
  }

  if (keyObject.asymmetricKeyType !== "ed25519") {
    throw new Error(
      `Unsupported public key type: "${keyObject.asymmetricKeyType}". Only Ed25519 is supported.`
    );
  }
  return keyObject;
}

export function deriveSpkiBase64(keyObject) {
  const pubKey =
    keyObject.type === "private" ? crypto.createPublicKey(keyObject) : keyObject;
  const der = pubKey.export({ format: "der", type: "spki" });
  return Buffer.from(der).toString("base64");
}

export function computeKeyFingerprint(spkiBase64) {
  const der = Buffer.from(String(spkiBase64).replace(/\s+/g, ""), "base64");
  return crypto.createHash("sha256").update(der).digest("hex");
}

/**
 * Extracts `OFFICIAL_REGISTRY_KEY_ID` and `OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64`
 * from `src/lib/plugins/pluginCrypto.ts` so CI/preflight can fail closed if the
 * app-pinned public key diverges from `registry/plugins/public-key.pem` or `index.json`.
 */
export function extractPinnedPublicKeyFromSource(sourceText) {
  const text = String(sourceText ?? "");
  const keyIdMatch = /OFFICIAL_REGISTRY_KEY_ID\s*=\s*["']([^"']+)["']/.exec(text);
  const spkiMatch =
    /OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64\s*=\s*(?:\r?\n\s*)?["']([A-Za-z0-9+/=]+)["']/.exec(text);
  return {
    keyId: keyIdMatch ? keyIdMatch[1].trim() : null,
    spkiBase64: spkiMatch ? spkiMatch[1].trim() : null,
  };
}

/* -------------------------------------------------------------------------- */
/*  2. Canonical Payload, Integrity & Security Validation                     */
/* -------------------------------------------------------------------------- */

export function computePluginIntegrity(code) {
  const sha = crypto.createHash("sha256").update(String(code ?? ""), "utf8").digest("hex");
  return `sha256-${sha}`;
}

/**
 * Deterministic `HIBI-PLUGIN-SIG-V1` canonical payload.
 * MUST remain byte-for-byte identical to `buildCanonicalSignaturePayload`
 * in `src/lib/plugins/pluginCrypto.ts`.
 */
export function buildCanonicalPluginPayload(manifest) {
  const sortedPerms = [...(manifest.permissions || [])].sort().join(",");
  const sortedHosts = [...(manifest.allowedHosts || [])]
    .map((h) => String(h).trim().toLowerCase())
    .sort()
    .join(",");
  return [
    "HIBI-PLUGIN-SIG-V1",
    `id=${manifest.id}`,
    `version=${manifest.version}`,
    `api=${manifest.apiVersion}`,
    `hibi=${manifest.engines.hibi}`,
    `integrity=${manifest.integrity}`,
    `permissions=${sortedPerms}`,
    `hosts=${sortedHosts}`,
  ].join("\n");
}

export function isValidAllowedHost(host) {
  if (typeof host !== "string") return false;
  const clean = host.trim().toLowerCase();
  if (!clean || clean.includes("*") || clean.includes("/") || clean.includes(":")) return false;
  if (PRIVATE_IP_RE.test(clean) || RAW_IPV4_RE.test(clean)) return false;
  if (clean.endsWith(".local") || clean.endsWith(".internal")) return false;
  return VALID_FQDN_RE.test(clean);
}

function isSafeHttpsUrl(rawUrl) {
  if (rawUrl === undefined || rawUrl === null || rawUrl === "") return true;
  if (typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Validates a plugin registry entry (manifest fields, permissions, SSRF hosts,
 * HTTPS URLs, bundle size, and blocked security patterns).
 *
 * Used both before signing (fail-closed) and during CI verification.
 */
export function auditPluginEntryForSigning(entry, options = {}) {
  const errors = [];
  if (!entry || typeof entry !== "object") {
    return { ok: false, errors: ["Invalid plugin entry (expected JSON object)."] };
  }

  const m = entry.manifest;
  const label = m && typeof m.id === "string" && m.id.trim() ? m.id.trim() : "(no id)";

  if (!m || typeof m !== "object") {
    return { ok: false, errors: [`[${label}] Entry is missing a valid manifest.`] };
  }

  if (m.manifestVersion !== PLUGIN_MANIFEST_VERSION) {
    errors.push(`[${label}] manifestVersion must be ${PLUGIN_MANIFEST_VERSION}.`);
  }
  if (typeof m.id !== "string" || !VALID_PLUGIN_ID_RE.test(m.id)) {
    errors.push(`[${label}] Invalid id.`);
  }
  if (typeof m.name !== "string" || m.name.trim().length < 2 || m.name.trim().length > 64) {
    errors.push(`[${label}] name must be between 2 and 64 characters.`);
  }
  if (typeof m.version !== "string" || !VALID_SEMVER_RE.test(m.version)) {
    errors.push(`[${label}] Invalid version (${String(m.version)}).`);
  }
  if (typeof m.apiVersion !== "string" || !m.apiVersion.trim()) {
    errors.push(`[${label}] apiVersion is required.`);
  }
  if (!m.engines || typeof m.engines.hibi !== "string" || !m.engines.hibi.trim()) {
    errors.push(`[${label}] engines.hibi is required.`);
  }
  if (
    typeof m.description !== "string" ||
    m.description.trim().length < 8 ||
    m.description.trim().length > 280
  ) {
    errors.push(`[${label}] description must be between 8 and 280 characters.`);
  }
  if (!m.author || typeof m.author.name !== "string" || m.author.name.trim().length < 2) {
    errors.push(`[${label}] author.name is required.`);
  }
  if (m.author && m.author.url !== undefined && !isSafeHttpsUrl(m.author.url)) {
    errors.push(`[${label}] author.url must use the https:// protocol.`);
  }
  if (typeof m.license !== "string" || m.license.trim().length < 2) {
    errors.push(`[${label}] license is required.`);
  }
  if (typeof m.category !== "string" || !VALID_CATEGORIES.has(m.category)) {
    errors.push(`[${label}] Invalid category (${String(m.category)}).`);
  }
  if (m.repository !== undefined && !isSafeHttpsUrl(m.repository)) {
    errors.push(`[${label}] repository must use the https:// protocol.`);
  }
  if (m.homepage !== undefined && !isSafeHttpsUrl(m.homepage)) {
    errors.push(`[${label}] homepage must use the https:// protocol.`);
  }

  if (!Array.isArray(m.permissions)) {
    errors.push(`[${label}] permissions must be an array.`);
  } else {
    const seenPerms = new Set();
    for (const p of m.permissions) {
      if (typeof p !== "string" || !VALID_PERMISSIONS.has(p)) {
        errors.push(`[${label}] Unknown permission: ${String(p)}`);
      } else if (seenPerms.has(p)) {
        errors.push(`[${label}] Duplicate permission: ${p}`);
      }
      seenPerms.add(p);
    }

    if (m.permissions.includes("network.fetch")) {
      if (!Array.isArray(m.allowedHosts) || m.allowedHosts.length === 0) {
        errors.push(
          `[${label}] network.fetch requires allowedHosts with at least 1 public HTTPS domain.`
        );
      }
    }
  }

  if (m.allowedHosts !== undefined) {
    if (!Array.isArray(m.allowedHosts)) {
      errors.push(`[${label}] allowedHosts must be an array of domains.`);
    } else {
      for (const h of m.allowedHosts) {
        if (!isValidAllowedHost(h)) {
          errors.push(`[${label}] Invalid or unsafe host in allowedHosts: ${String(h)}`);
        }
      }
    }
  }

  const code = typeof entry.code === "string" ? entry.code : "";
  const byteSize = Buffer.byteLength(code, "utf8");
  if (byteSize === 0 || byteSize > MAX_PLUGIN_BUNDLE_BYTES) {
    errors.push(`[${label}] Code size out of range (1 B – 512 KB).`);
  }
  for (const rule of BLOCKED_PATTERNS) {
    if (rule.re.test(code)) {
      errors.push(`[${label}] Blocked security pattern detected: ${rule.code}`);
    }
  }

  if (options.checkIntegrity) {
    const expectedIntegrity = computePluginIntegrity(code);
    if (m.integrity !== expectedIntegrity) {
      errors.push(
        `[${label}] integrity mismatch: expected ${expectedIntegrity}, got ${String(m.integrity)}`
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Verifies a single plugin entry's SHA-256 integrity, key ID, and Ed25519 signature.
 */
export function verifyPluginEntrySignature(entry, publicKey, expectedKeyId) {
  const m = entry?.manifest;
  if (!m || typeof m !== "object") {
    return { valid: false, reason: "Missing manifest." };
  }
  const code = typeof entry.code === "string" ? entry.code : "";
  const expectedIntegrity = computePluginIntegrity(code);
  if (m.integrity !== expectedIntegrity) {
    return { valid: false, reason: "SHA-256 integrity hash does not match plugin code." };
  }
  if (typeof m.signature !== "string" || !m.signature.trim()) {
    return { valid: false, reason: "Missing Ed25519 signature." };
  }
  if (expectedKeyId && m.signatureKeyId !== expectedKeyId) {
    return {
      valid: false,
      reason: `Mismatched signatureKeyId (expected "${expectedKeyId}", got "${String(m.signatureKeyId)}").`,
    };
  }
  let sigBytes;
  try {
    sigBytes = Buffer.from(m.signature.trim(), "base64");
  } catch {
    return { valid: false, reason: "Malformed Base64 signature." };
  }
  if (sigBytes.length !== 64) {
    return { valid: false, reason: "Ed25519 signature must be exactly 64 bytes." };
  }
  const canonical = buildCanonicalPluginPayload(m);
  const ok = crypto.verify(null, Buffer.from(canonical, "utf8"), publicKey, sigBytes);
  return ok
    ? { valid: true, reason: null }
    : { valid: false, reason: "Invalid Ed25519 signature." };
}

/* -------------------------------------------------------------------------- */
/*  3. Fail-Closed Preflight Check                                            */
/* -------------------------------------------------------------------------- */

export function runRegistryPreflightCheck({
  privateKeyRaw,
  passphrase,
  expectedPublicKeyRaw,
  keyId = DEFAULT_REGISTRY_KEY_ID,
  indexPublicKeySpkiB64,
  pinnedCodePublicKeySpkiB64,
  pinnedCodeKeyId,
}) {
  const privKey =
    privateKeyRaw && typeof privateKeyRaw === "object" && privateKeyRaw.type === "private"
      ? privateKeyRaw
      : parsePluginSigningPrivateKey(privateKeyRaw, passphrase);

  const derivedSpki = deriveSpkiBase64(privKey);
  const expectedPub =
    expectedPublicKeyRaw &&
    typeof expectedPublicKeyRaw === "object" &&
    expectedPublicKeyRaw.type === "public"
      ? expectedPublicKeyRaw
      : parsePluginSigningPublicKey(expectedPublicKeyRaw);
  const expectedSpki = deriveSpkiBase64(expectedPub);

  if (!timingSafeStringEqual(derivedSpki, expectedSpki)) {
    throw new Error(
      "Preflight failed (fail-closed): HIBI_PLUGIN_SIGNING_PRIVATE_KEY does not match the public key in registry/plugins/public-key.pem."
    );
  }

  if (indexPublicKeySpkiB64 && !timingSafeStringEqual(derivedSpki, indexPublicKeySpkiB64.trim())) {
    throw new Error(
      "Preflight failed (fail-closed): publicKeySpkiBase64 in registry/plugins/index.json diverges from the official public key."
    );
  }

  if (
    pinnedCodePublicKeySpkiB64 &&
    !timingSafeStringEqual(derivedSpki, pinnedCodePublicKeySpkiB64.trim())
  ) {
    throw new Error(
      "Preflight failed (fail-closed): OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64 in src/lib/plugins/pluginCrypto.ts diverges from the signing key."
    );
  }

  if (pinnedCodeKeyId && keyId && !timingSafeStringEqual(keyId, pinnedCodeKeyId)) {
    throw new Error(
      `Preflight failed (fail-closed): keyId "${keyId}" diverges from OFFICIAL_REGISTRY_KEY_ID ("${pinnedCodeKeyId}") in src/lib/plugins/pluginCrypto.ts.`
    );
  }

  // Round-trip self-test with an ephemeral challenge to guarantee signing capability.
  const challenge = Buffer.from(`hibi-registry-preflight:${keyId}:${Date.now()}`, "utf8");
  const sig = crypto.sign(null, challenge, privKey);
  if (!crypto.verify(null, challenge, expectedPub, sig)) {
    throw new Error("Preflight failed: Ed25519 sign/verify self-test failed.");
  }

  return {
    ok: true,
    keyId,
    spkiBase64: derivedSpki,
    fingerprint: computeKeyFingerprint(derivedSpki),
  };
}

/* -------------------------------------------------------------------------- */
/*  4. Core Registry Verification & Signing Operations                        */
/* -------------------------------------------------------------------------- */

export function verifyPluginRegistry({
  registryPath,
  publicKeyPath,
  requireSignatures = false,
  expectedKeyId,
  checkKeySync = false,
  pluginCryptoPath,
}) {
  const errors = [];
  const rawRegistry = fs.readFileSync(registryPath, "utf8");
  let registry;
  try {
    registry = JSON.parse(rawRegistry);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      errors: [`Invalid JSON in ${registryPath}: ${msg}`],
      pluginCount: 0,
      signedCount: 0,
      unsignedIds: [],
      keyId: null,
      fingerprint: null,
    };
  }

  const pubPem = fs.readFileSync(publicKeyPath, "utf8");
  const publicKey = parsePluginSigningPublicKey(pubPem);
  const pubSpki = deriveSpkiBase64(publicKey);
  const fingerprint = computeKeyFingerprint(pubSpki);

  if (registry.schemaVersion !== REGISTRY_SCHEMA_VERSION) {
    errors.push(`Invalid schemaVersion: ${String(registry.schemaVersion)}`);
  }
  if (typeof registry.keyId !== "string" || registry.keyId.trim().length < 3) {
    errors.push("registry.keyId is required.");
  }
  if (expectedKeyId && registry.keyId !== expectedKeyId) {
    errors.push(
      `Mismatched registry.keyId (expected "${expectedKeyId}", found "${String(registry.keyId)}").`
    );
  }

  // Always prevent publicKeySpkiBase64 substitution against public-key.pem.
  if (
    typeof registry.publicKeySpkiBase64 !== "string" ||
    !timingSafeStringEqual(registry.publicKeySpkiBase64.trim(), pubSpki)
  ) {
    errors.push(
      "publicKeySpkiBase64 in registry/plugins/index.json does not match registry/plugins/public-key.pem."
    );
  }

  if (checkKeySync && pluginCryptoPath && fs.existsSync(pluginCryptoPath)) {
    const pinned = extractPinnedPublicKeyFromSource(fs.readFileSync(pluginCryptoPath, "utf8"));
    if (!pinned.spkiBase64 || !timingSafeStringEqual(pinned.spkiBase64, pubSpki)) {
      errors.push(
        "OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64 in src/lib/plugins/pluginCrypto.ts does not match registry/plugins/public-key.pem."
      );
    }
    if (pinned.keyId && registry.keyId && !timingSafeStringEqual(pinned.keyId, registry.keyId)) {
      errors.push(
        `OFFICIAL_REGISTRY_KEY_ID ("${pinned.keyId}") in src/lib/plugins/pluginCrypto.ts diverges from registry.keyId ("${registry.keyId}").`
      );
    }
  }

  if (!Array.isArray(registry.plugins) || registry.plugins.length === 0) {
    errors.push("registry.plugins must contain at least 1 plugin.");
  }

  const seenIds = new Set();
  const unsignedIds = [];
  let signedCount = 0;
  const activeKeyId = expectedKeyId || registry.keyId;

  for (const entry of registry.plugins || []) {
    const label = entry?.manifest?.id || "(no id)";
    const audit = auditPluginEntryForSigning(entry, { checkIntegrity: true });
    if (!audit.ok) {
      errors.push(...audit.errors);
    }

    const id = entry?.manifest?.id;
    if (typeof id === "string" && id.length > 0) {
      if (seenIds.has(id)) {
        errors.push(`[${label}] Duplicate id in registry.`);
      }
      seenIds.add(id);
    }

    const hasSig =
      typeof entry?.manifest?.signature === "string" && entry.manifest.signature.trim().length > 0;
    if (hasSig) {
      const sigCheck = verifyPluginEntrySignature(entry, publicKey, activeKeyId);
      if (!sigCheck.valid) {
        errors.push(`[${label}] ${sigCheck.reason}`);
      } else {
        signedCount += 1;
      }
    } else {
      unsignedIds.push(label);
      if (requireSignatures) {
        errors.push(`[${label}] Missing Ed25519 signature (--require-signatures).`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    pluginCount: Array.isArray(registry.plugins) ? registry.plugins.length : 0,
    signedCount,
    unsignedIds,
    keyId: typeof registry.keyId === "string" ? registry.keyId : null,
    fingerprint,
  };
}

/**
 * Signs unsigned or modified plugins (or all plugins when `signAll: true`) in
 * `registry/plugins/index.json`, updating SHA-256 integrity hashes and Ed25519
 * signatures atomically after strict pre-sign auditing and post-sign verification.
 */
export function signPluginRegistry({
  registryPath,
  publicKeyPath,
  privateKeyInput,
  passphrase,
  keyId,
  onlyIds,
  signAll = false,
  dryRun = false,
  checkOnly = false,
  nowIso = new Date().toISOString(),
  pluginCryptoPath,
}) {
  const rawRegistry = fs.readFileSync(registryPath, "utf8");
  const registry = JSON.parse(rawRegistry);

  if (registry.schemaVersion !== REGISTRY_SCHEMA_VERSION) {
    throw new Error(`Invalid schemaVersion in registry: ${String(registry.schemaVersion)}`);
  }
  if (!Array.isArray(registry.plugins) || registry.plugins.length === 0) {
    throw new Error("registry.plugins must contain at least 1 plugin.");
  }

  const pubPem = fs.readFileSync(publicKeyPath, "utf8");
  const publicKey = parsePluginSigningPublicKey(pubPem);
  const expectedSpki = deriveSpkiBase64(publicKey);
  const activeKeyId = keyId || registry.keyId || DEFAULT_REGISTRY_KEY_ID;

  // Check pinned source code key sync when path is supplied and exists.
  let pinnedCode = { keyId: null, spkiBase64: null };
  if (pluginCryptoPath && fs.existsSync(pluginCryptoPath)) {
    pinnedCode = extractPinnedPublicKeyFromSource(fs.readFileSync(pluginCryptoPath, "utf8"));
  }

  let privateKey = null;
  if (!checkOnly) {
    privateKey =
      privateKeyInput && typeof privateKeyInput === "object" && privateKeyInput.type === "private"
        ? privateKeyInput
        : parsePluginSigningPrivateKey(privateKeyInput, passphrase);

    runRegistryPreflightCheck({
      privateKeyRaw: privateKey,
      expectedPublicKeyRaw: publicKey,
      keyId: activeKeyId,
      indexPublicKeySpkiB64: registry.publicKeySpkiBase64,
      pinnedCodePublicKeySpkiB64: pinnedCode.spkiBase64 ?? undefined,
      pinnedCodeKeyId: pinnedCode.keyId ?? undefined,
    });
  } else {
    // Even in --check mode, ensure index.json public key matches public-key.pem.
    if (
      typeof registry.publicKeySpkiBase64 !== "string" ||
      !timingSafeStringEqual(registry.publicKeySpkiBase64.trim(), expectedSpki)
    ) {
      throw new Error(
        "publicKeySpkiBase64 in registry/plugins/index.json does not match registry/plugins/public-key.pem."
      );
    }
  }

  // Validate unique IDs across the whole registry first.
  const seenIds = new Set();
  for (const entry of registry.plugins) {
    const id = entry?.manifest?.id;
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("Found plugin entry without a valid manifest.id.");
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate ID detected in registry: "${id}".`);
    }
    seenIds.add(id);
  }

  const filterSet =
    Array.isArray(onlyIds) && onlyIds.length > 0 ? new Set(onlyIds.map((s) => s.trim())) : null;
  if (filterSet) {
    for (const reqId of filterSet) {
      if (!seenIds.has(reqId)) {
        throw new Error(`Plugin requested via --only was not found in registry: "${reqId}".`);
      }
    }
  }

  const auditFailures = [];
  const pendingIds = [];
  const signedIds = [];
  const skippedIds = [];

  for (const entry of registry.plugins) {
    const id = entry.manifest.id;
    const isTarget = !filterSet || filterSet.has(id);

    // Always enforce security audit & manifest validity on target entries before signing.
    if (isTarget) {
      const audit = auditPluginEntryForSigning(entry, { checkIntegrity: false });
      if (!audit.ok) {
        auditFailures.push(...audit.errors);
        continue;
      }
    }

    const currentSigCheck = verifyPluginEntrySignature(entry, publicKey, activeKeyId);
    const needsSigning = isTarget && (signAll || !currentSigCheck.valid);

    if (!needsSigning) {
      skippedIds.push(id);
      continue;
    }

    pendingIds.push(id);
    if (checkOnly) {
      continue;
    }

    // Recompute fresh integrity hash and sign canonical payload.
    const freshIntegrity = computePluginIntegrity(entry.code);
    entry.manifest.integrity = freshIntegrity;
    entry.manifest.signatureKeyId = activeKeyId;
    const canonical = buildCanonicalPluginPayload(entry.manifest);
    const sigBuffer = crypto.sign(null, Buffer.from(canonical, "utf8"), privateKey);
    entry.manifest.signature = sigBuffer.toString("base64");
    entry.updatedAt = nowIso;

    // Immediate self-verification of the freshly signed entry.
    const postCheck = verifyPluginEntrySignature(entry, publicKey, activeKeyId);
    if (!postCheck.valid) {
      throw new Error(
        `Immediate self-verification failed after signing "${id}": ${postCheck.reason}`
      );
    }

    signedIds.push(id);
  }

  if (auditFailures.length > 0) {
    throw new Error(
      `Signing aborted (fail-closed) due to validation/security violations:\n  - ${auditFailures.join(
        "\n  - "
      )}`
    );
  }

  if (checkOnly) {
    return {
      changed: false,
      needsSigning: pendingIds.length > 0,
      pendingIds,
      signedIds: [],
      skippedIds,
      keyId: activeKeyId,
      fingerprint: computeKeyFingerprint(expectedSpki),
      registryPath,
    };
  }

  const changed = signedIds.length > 0;
  if (changed) {
    registry.keyId = activeKeyId;
    registry.publicKeySpkiBase64 = expectedSpki;
    registry.updatedAt = nowIso;
  }

  // Write atomically via temp file + rename only when modified and not in dryRun mode.
  if (changed && !dryRun) {
    const serialized = `${JSON.stringify(registry, null, 2)}\n`;
    const tmpPath = `${registryPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o644 });
    try {
      // Verify the serialized temp file end-to-end before swapping into place.
      const fullCheck = verifyPluginRegistry({
        registryPath: tmpPath,
        publicKeyPath,
        requireSignatures: !filterSet,
        expectedKeyId: activeKeyId,
        checkKeySync: Boolean(pluginCryptoPath && fs.existsSync(pluginCryptoPath)),
        pluginCryptoPath,
      });
      if (!fullCheck.valid) {
        throw new Error(
          `Post-write verification failed before atomic swap:\n  - ${fullCheck.errors.join("\n  - ")}`
        );
      }
      fs.renameSync(tmpPath, registryPath);
    } catch (err) {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
      throw err;
    }
  }

  return {
    changed,
    needsSigning: false,
    pendingIds,
    signedIds,
    skippedIds,
    keyId: activeKeyId,
    fingerprint: computeKeyFingerprint(expectedSpki),
    registryPath,
  };
}

/* -------------------------------------------------------------------------- */
/*  5. Ed25519 Keypair Generation                                             */
/* -------------------------------------------------------------------------- */

export function generatePluginRegistryKeypair({ outDir, passphrase }) {
  fs.mkdirSync(outDir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");

  const privatePem = privateKey.export({
    format: "pem",
    type: "pkcs8",
    ...(passphrase ? { cipher: "aes-256-cbc", passphrase } : {}),
  });
  const publicPem = publicKey.export({
    format: "pem",
    type: "spki",
  });

  const spkiBase64 = deriveSpkiBase64(publicKey);
  const fingerprint = computeKeyFingerprint(spkiBase64);
  const privateKeyPath = path.resolve(outDir, "plugin-registry-private.pem");
  const publicKeyPath = path.resolve(outDir, "public-key.pem");

  fs.writeFileSync(privateKeyPath, privatePem, { mode: 0o600 });
  fs.writeFileSync(publicKeyPath, publicPem, { mode: 0o644 });

  return {
    privateKeyPath,
    publicKeyPath,
    spkiBase64,
    fingerprint,
  };
}

/* -------------------------------------------------------------------------- */
/*  6. CLI Argument Parser & Entrypoint                                       */
/* -------------------------------------------------------------------------- */

function parseCliArgs(argv) {
  const args = argv.slice(2);
  const command = args[0] || "";
  const flags = {};

  for (let i = 1; i < args.length; i += 1) {
    const token = args[i];
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = args[i + 1];
        if (next && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    }
  }
  return { command, flags };
}

function runCli() {
  const root = process.cwd();
  const { command, flags } = parseCliArgs(process.argv);
  const asJson = Boolean(flags.json);

  const registryPath = path.resolve(
    root,
    typeof flags.registry === "string" ? flags.registry : DEFAULT_REGISTRY_REL_PATH
  );
  const publicKeyPath = path.resolve(
    root,
    typeof flags["public-key"] === "string" ? flags["public-key"] : DEFAULT_PUBLIC_KEY_REL_PATH
  );
  const pluginCryptoPath = flags["skip-code-sync"]
    ? undefined
    : path.resolve(root, DEFAULT_PLUGIN_CRYPTO_REL_PATH);
  const keyId =
    typeof flags["key-id"] === "string"
      ? flags["key-id"]
      : process.env.HIBI_PLUGIN_KEY_ID || DEFAULT_REGISTRY_KEY_ID;

  if (command === "keygen") {
    const outDir = path.resolve(
      root,
      typeof flags["out-dir"] === "string" ? flags["out-dir"] : "./plugin-keys"
    );
    const passEnvName =
      typeof flags["passphrase-env"] === "string"
        ? flags["passphrase-env"]
        : "HIBI_PLUGIN_SIGNING_KEY_PASSWORD";
    const passphrase = process.env[passEnvName] || undefined;

    const result = generatePluginRegistryKeypair({ outDir, passphrase });
    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log("Official Plugin Registry Ed25519 keypair generated successfully:");
      console.log(`  Private key (0600, DO NOT COMMIT): ${result.privateKeyPath}`);
      console.log(`  Public key (SPKI PEM):             ${result.publicKeyPath}`);
      console.log(`  SPKI Base64:                       ${result.spkiBase64}`);
      console.log(`  SHA-256 Fingerprint:               ${result.fingerprint}`);
      console.log("");
      console.log("Next steps for secure key rotation:");
      console.log("  1. Store the private key contents in the HIBI_PLUGIN_SIGNING_PRIVATE_KEY GitHub Actions secret.");
      console.log("  2. Replace registry/plugins/public-key.pem with the new public key.");
      console.log("  3. Update OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64 in src/lib/plugins/pluginCrypto.ts.");
      console.log("  4. Run `node scripts/sign-plugin-registry.mjs sign --all` to re-sign the catalog.");
    }
    return;
  }

  if (command === "preflight") {
    const pubPem = fs.readFileSync(publicKeyPath, "utf8");
    const indexJson = fs.existsSync(registryPath)
      ? JSON.parse(fs.readFileSync(registryPath, "utf8"))
      : null;
    const pinned =
      pluginCryptoPath && fs.existsSync(pluginCryptoPath)
        ? extractPinnedPublicKeyFromSource(fs.readFileSync(pluginCryptoPath, "utf8"))
        : { keyId: null, spkiBase64: null };

    const result = runRegistryPreflightCheck({
      privateKeyRaw: process.env.HIBI_PLUGIN_SIGNING_PRIVATE_KEY || "",
      passphrase: process.env.HIBI_PLUGIN_SIGNING_KEY_PASSWORD || undefined,
      expectedPublicKeyRaw: pubPem,
      keyId,
      indexPublicKeySpkiB64: indexJson?.publicKeySpkiBase64,
      pinnedCodePublicKeySpkiB64: pinned.spkiBase64 ?? undefined,
      pinnedCodeKeyId: pinned.keyId ?? undefined,
    });

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Ed25519 Preflight OK — keyId="${result.keyId}", fingerprint=${result.fingerprint.slice(0, 16)}...`
      );
    }
    return;
  }

  if (command === "sign") {
    const onlyRaw = typeof flags.only === "string" ? flags.only : "";
    const onlyIds = onlyRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const signAll = Boolean(flags.all);
    const dryRun = Boolean(flags["dry-run"]);
    const checkOnly = Boolean(flags.check);

    const result = signPluginRegistry({
      registryPath,
      publicKeyPath,
      privateKeyInput: checkOnly ? undefined : process.env.HIBI_PLUGIN_SIGNING_PRIVATE_KEY || "",
      passphrase: process.env.HIBI_PLUGIN_SIGNING_KEY_PASSWORD || undefined,
      keyId,
      onlyIds: onlyIds.length > 0 ? onlyIds : undefined,
      signAll,
      dryRun,
      checkOnly,
      pluginCryptoPath,
    });

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else if (checkOnly) {
      if (result.needsSigning) {
        console.log(
          `Plugins pending Ed25519 signature (${result.pendingIds.length}): ${result.pendingIds.join(", ")}`
        );
      } else {
        console.log(
          `All ${result.skippedIds.length} plugin(s) already have valid Ed25519 signatures.`
        );
      }
    } else if (result.signedIds.length === 0) {
      console.log(
        `No changes needed — ${result.skippedIds.length} plugin(s) are already signed and intact.`
      );
    } else {
      console.log(
        `${dryRun ? "[DRY-RUN] " : ""}Signed ${result.signedIds.length} plugin(s) with Ed25519 (${result.keyId}): ${result.signedIds.join(", ")}`
      );
      if (result.skippedIds.length > 0) {
        console.log(`Unchanged (${result.skippedIds.length}): ${result.skippedIds.join(", ")}`);
      }
    }

    if (checkOnly && result.needsSigning) {
      process.exit(2);
    }
    return;
  }

  if (command === "verify") {
    const requireSignatures = Boolean(flags["require-signatures"]);
    const checkKeySync = Boolean(flags["check-key-sync"]);
    const result = verifyPluginRegistry({
      registryPath,
      publicKeyPath,
      requireSignatures,
      checkKeySync,
      pluginCryptoPath: checkKeySync ? path.resolve(root, DEFAULT_PLUGIN_CRYPTO_REL_PATH) : undefined,
    });

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else if (!result.valid) {
      console.error("Hibi official plugin registry verification failed:");
      for (const err of result.errors) {
        console.error("  - " + err);
      }
    } else {
      console.log(
        `Registry verified: ${result.pluginCount} plugin(s) (${result.signedCount} signed with Ed25519, keyId="${result.keyId}").`
      );
    }

    if (!result.valid) {
      process.exit(1);
    }
    return;
  }

  console.error(
    "Usage: node scripts/sign-plugin-registry.mjs <keygen|preflight|sign|verify> [options]"
  );
  process.exit(1);
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  try {
    runCli();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${msg}`);
    process.exit(1);
  }
}
