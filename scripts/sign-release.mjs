#!/usr/bin/env node
/**
 * Hibi Release Ed25519 Signer, Preflight Guard & Verifier (Node 22+)
 *
 * Produces tamper-evident release artifacts with domain-separated Ed25519 signatures:
 *   - SHA256SUMS.txt                (standard sha256sum manifest for all installers)
 *   - SHA256SUMS.txt.sig            (base64 raw Ed25519 signature over exact SHA256SUMS.txt bytes)
 *   - <installer>.sig               (base64 Ed25519 signature over canonical HIBI-ARTIFACT-SIG-V1)
 *   - HIBI-RELEASE-SIGNATURES.json  (signed canonical HIBI-RELEASE-SIG-V1 manifest with anti-downgrade tag/version/repo binding)
 *
 * Usage:
 *   node scripts/sign-release.mjs keygen [--out-dir ./release-keys] [--passphrase-env HIBI_RELEASE_SIGNING_KEY_PASSWORD]
 *   node scripts/sign-release.mjs preflight [--public-key scripts/release-public-key.pem]
 *   node scripts/sign-release.mjs sign --tag v1.2.0 --repo hibi-app/hibi --out-dir ./dist-sigs <file1> [file2 ...]
 *   node scripts/sign-release.mjs verify --dir ./dist-sigs [--tag v1.2.0] [--repo hibi-app/hibi] [--public-key scripts/release-public-key.pem]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const RELEASE_SIGNATURE_SCHEMA = "hibi.release.sig/v1";
export const RELEASE_MANIFEST_FILENAME = "HIBI-RELEASE-SIGNATURES.json";
export const SHA256SUMS_FILENAME = "SHA256SUMS.txt";
export const SHA256SUMS_SIG_FILENAME = "SHA256SUMS.txt.sig";
export const DEFAULT_RELEASE_KEY_ID = "hibi-release-ed25519-2026";
export const DEFAULT_PUBLIC_KEY_REL_PATH = "scripts/release-public-key.pem";

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

/**
 * Normalize raw PEM or Base64-encoded PEM private key from environment variables.
 * Never logs or echoes private key material.
 */
export function parsePrivateKeyInput(rawInput, passphrase) {
  if (typeof rawInput !== "string" || !rawInput.trim()) {
    throw new Error(
      "HIBI_RELEASE_SIGNING_PRIVATE_KEY is missing or empty. Configure the Ed25519 secret in GitHub Actions."
    );
  }

  let candidate = rawInput.trim();
  if (!candidate.includes("-----BEGIN")) {
    // Support base64-encoded PEM stored in CI secrets
    const decoded = Buffer.from(candidate.replace(/\s+/g, ""), "base64").toString("utf8").trim();
    if (decoded.includes("-----BEGIN")) {
      candidate = decoded;
    } else {
      throw new Error(
        "Invalid HIBI_RELEASE_SIGNING_PRIVATE_KEY format: provide an Ed25519 PKCS#8 PEM or Base64-encoded PEM key."
      );
    }
  }

  const keyInput = {
    key: candidate,
    format: "pem",
  };
  if (typeof passphrase === "string" && passphrase.length > 0) {
    keyInput.passphrase = passphrase;
  }

  let privateKey;
  try {
    privateKey = crypto.createPrivateKey(keyInput);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to load Ed25519 private key (check PEM and HIBI_RELEASE_SIGNING_KEY_PASSWORD): ${detail}`
    );
  }

  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error(
      `Invalid key type: expected 'ed25519', got '${String(privateKey.asymmetricKeyType)}'.`
    );
  }

  return privateKey;
}

/**
 * Load an Ed25519 public key from either SPKI DER Base64 string or a PEM file/string.
 */
export function parsePublicKeyInput(rawInput) {
  if (typeof rawInput !== "string" || !rawInput.trim()) {
    throw new Error("Missing Ed25519 public key.");
  }
  const trimmed = rawInput.trim();
  let publicKey;
  try {
    if (trimmed.includes("-----BEGIN PUBLIC KEY-----")) {
      publicKey = crypto.createPublicKey({ key: trimmed, format: "pem", type: "spki" });
    } else {
      const der = Buffer.from(trimmed.replace(/\s+/g, ""), "base64");
      publicKey = crypto.createPublicKey({ key: der, format: "der", type: "spki" });
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid Ed25519 public key: ${detail}`);
  }

  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new Error(
      `Invalid public key type: expected 'ed25519', got '${String(publicKey.asymmetricKeyType)}'.`
    );
  }
  return publicKey;
}

export function deriveSpkiBase64(keyObject) {
  const pub = keyObject.type === "public" ? keyObject : crypto.createPublicKey(keyObject);
  return pub.export({ type: "spki", format: "der" }).toString("base64");
}

export function computeKeyFingerprint(spkiBase64) {
  const der = Buffer.from(spkiBase64.replace(/\s+/g, ""), "base64");
  return crypto.createHash("sha256").update(der).digest("hex").slice(0, 16);
}

/**
 * Canonical per-artifact signing payload (byte-for-byte identical in Node, TS, and Rust).
 */
export function buildCanonicalArtifactPayload({ keyId, repo, tag, version, name, size, sha256 }) {
  return [
    "HIBI-ARTIFACT-SIG-V1",
    `key_id=${keyId}`,
    `repo=${repo.trim()}`,
    `tag=${tag.trim()}`,
    `version=${version.trim()}`,
    `name=${name.trim()}`,
    `size=${String(size)}`,
    `sha256=${sha256.trim().toLowerCase()}`,
  ].join("\n");
}

/**
 * Canonical release manifest signing payload (byte-for-byte identical in Node, TS, and Rust).
 * Sorts artifacts deterministically by filename to prevent ordering ambiguity.
 */
export function buildCanonicalManifestPayload({
  keyId,
  repo,
  tag,
  version,
  publishedAt,
  sha256SumsHash,
  artifacts,
}) {
  const sorted = [...artifacts].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const lines = [
    "HIBI-RELEASE-SIG-V1",
    `key_id=${keyId}`,
    `repo=${repo.trim()}`,
    `tag=${tag.trim()}`,
    `version=${version.trim()}`,
    `published_at=${publishedAt.trim()}`,
    `sha256sums_sha256=${sha256SumsHash.trim().toLowerCase()}`,
  ];
  for (const art of sorted) {
    lines.push(`file=${art.name.trim()}|${String(art.size)}|${art.sha256.trim().toLowerCase()}`);
  }
  return lines.join("\n");
}

/**
 * Streams a file from disk to compute SHA-256 and exact byte size in O(1) memory.
 */
export async function hashFileStreaming(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    let size = 0;
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => {
      size += chunk.length;
      hash.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => {
      resolve({ sha256: hash.digest("hex").toLowerCase(), size });
    });
  });
}

/**
 * Signs a list of release files and writes:
 *  - SHA256SUMS.txt
 *  - SHA256SUMS.txt.sig
 *  - <filename>.sig (one per artifact)
 *  - HIBI-RELEASE-SIGNATURES.json
 */
export async function signReleaseArtifacts({
  files,
  tag,
  repo,
  outDir,
  privateKeyInput,
  passphrase,
  keyId = DEFAULT_RELEASE_KEY_ID,
  publishedAt = new Date().toISOString(),
  copyArtifactsToOutDir = false,
}) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("No installer files provided for signing.");
  }
  const cleanTag = String(tag || "").trim();
  const cleanRepo = String(repo || "").trim();
  if (!SAFE_TAG_RE.test(cleanTag)) {
    throw new Error(`Invalid release tag: '${cleanTag}'`);
  }
  if (!REPO_SLUG_RE.test(cleanRepo) || cleanRepo.includes("..")) {
    throw new Error(`Invalid GitHub repository: '${cleanRepo}'`);
  }
  const version = cleanTag.replace(/^v/i, "");
  const privateKey =
    privateKeyInput && typeof privateKeyInput === "object" && privateKeyInput.type === "private"
      ? privateKeyInput
      : parsePrivateKeyInput(privateKeyInput, passphrase);

  const publicKeySpkiBase64 = deriveSpkiBase64(privateKey);
  const resolvedOutDir = path.resolve(outDir);
  fs.mkdirSync(resolvedOutDir, { recursive: true });

  const seenNames = new Set();
  const artifacts = [];

  for (const rawFile of files) {
    const resolvedFile = path.resolve(rawFile);
    if (!fs.existsSync(resolvedFile) || !fs.statSync(resolvedFile).isFile()) {
      throw new Error(`File not found for signing: ${rawFile}`);
    }
    const name = path.basename(resolvedFile);
    if (seenNames.has(name)) {
      throw new Error(`Duplicate file in signing list: ${name}`);
    }
    seenNames.add(name);

    const { sha256, size } = await hashFileStreaming(resolvedFile);
    const artifactPayload = buildCanonicalArtifactPayload({
      keyId,
      repo: cleanRepo,
      tag: cleanTag,
      version,
      name,
      size,
      sha256,
    });
    const artifactSig = crypto
      .sign(null, Buffer.from(artifactPayload, "utf8"), privateKey)
      .toString("base64");

    artifacts.push({
      name,
      size,
      sha256,
      signature: artifactSig,
      sourcePath: resolvedFile,
    });
  }

  artifacts.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // 1. Write deterministic SHA256SUMS.txt (LF endings)
  const sha256SumsContent =
    artifacts.map((art) => `${art.sha256}  ${art.name}`).join("\n") + "\n";
  const sha256SumsBytes = Buffer.from(sha256SumsContent, "utf8");
  const sha256SumsHash = crypto.createHash("sha256").update(sha256SumsBytes).digest("hex");
  const sha256SumsSig = crypto.sign(null, sha256SumsBytes, privateKey).toString("base64");

  const sumsPath = path.join(resolvedOutDir, SHA256SUMS_FILENAME);
  const sumsSigPath = path.join(resolvedOutDir, SHA256SUMS_SIG_FILENAME);
  fs.writeFileSync(sumsPath, sha256SumsBytes);
  fs.writeFileSync(sumsSigPath, `${sha256SumsSig}\n`, "utf8");

  // 2. Write per-artifact detached .sig files
  const writtenSigPaths = [sumsPath, sumsSigPath];
  for (const art of artifacts) {
    const sigPath = path.join(resolvedOutDir, `${art.name}.sig`);
    fs.writeFileSync(sigPath, `${art.signature}\n`, "utf8");
    writtenSigPaths.push(sigPath);
    if (copyArtifactsToOutDir) {
      const destArtifact = path.join(resolvedOutDir, art.name);
      if (destArtifact !== art.sourcePath) {
        fs.copyFileSync(art.sourcePath, destArtifact);
      }
    }
  }

  // 3. Build and sign HIBI-RELEASE-SIGNATURES.json
  const manifestArtifacts = artifacts.map(({ name, size, sha256, signature }) => ({
    name,
    size,
    sha256,
    signature,
  }));
  const canonicalManifest = buildCanonicalManifestPayload({
    keyId,
    repo: cleanRepo,
    tag: cleanTag,
    version,
    publishedAt,
    sha256SumsHash,
    artifacts: manifestArtifacts,
  });
  const manifestSignature = crypto
    .sign(null, Buffer.from(canonicalManifest, "utf8"), privateKey)
    .toString("base64");

  const manifest = {
    schemaVersion: RELEASE_SIGNATURE_SCHEMA,
    algorithm: "Ed25519",
    keyId,
    publicKeyFingerprint: computeKeyFingerprint(publicKeySpkiBase64),
    repo: cleanRepo,
    tag: cleanTag,
    version,
    publishedAt,
    sha256SumsFile: SHA256SUMS_FILENAME,
    sha256SumsHash,
    sha256SumsSignature: sha256SumsSig,
    artifacts: manifestArtifacts,
    manifestSignature,
  };

  const manifestPath = path.join(resolvedOutDir, RELEASE_MANIFEST_FILENAME);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  writtenSigPaths.push(manifestPath);

  return {
    manifest,
    manifestPath,
    sumsPath,
    sumsSigPath,
    writtenSigPaths,
    publicKeySpkiBase64,
  };
}

/**
 * Verifies a signed release directory against a pinned Ed25519 public key.
 * Checks:
 *  1. HIBI-RELEASE-SIGNATURES.json schema, optional tag/repo/keyId match, and Ed25519 manifest signature
 *  2. SHA256SUMS.txt exact SHA-256 hash and SHA256SUMS.txt.sig Ed25519 signature
 *  3. Each artifact's detached .sig, Ed25519 signature, and (if artifact files exist) streaming SHA-256 & byte size
 */
export async function verifyReleaseDirectory({
  dir,
  artifactsDir,
  publicKeyInput,
  expectedTag,
  expectedRepo,
  expectedKeyId,
  requireArtifactFiles = true,
}) {
  const resolvedDir = path.resolve(dir);
  const resolvedArtifactsDir = artifactsDir ? path.resolve(artifactsDir) : resolvedDir;
  const publicKey =
    publicKeyInput && typeof publicKeyInput === "object" && publicKeyInput.type === "public"
      ? publicKeyInput
      : parsePublicKeyInput(publicKeyInput);
  const spkiB64 = deriveSpkiBase64(publicKey);
  const expectedFingerprint = computeKeyFingerprint(spkiB64);

  const manifestPath = path.join(resolvedDir, RELEASE_MANIFEST_FILENAME);
  const sumsPath = path.join(resolvedDir, SHA256SUMS_FILENAME);
  const sumsSigPath = path.join(resolvedDir, SHA256SUMS_SIG_FILENAME);

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing signature manifest: ${manifestPath}`);
  }
  if (!fs.existsSync(sumsPath)) {
    throw new Error(`Missing ${SHA256SUMS_FILENAME} in ${resolvedDir}`);
  }
  if (!fs.existsSync(sumsSigPath)) {
    throw new Error(`Missing ${SHA256SUMS_SIG_FILENAME} in ${resolvedDir}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.schemaVersion !== RELEASE_SIGNATURE_SCHEMA) {
    throw new Error(`Invalid schemaVersion in manifest: ${String(manifest.schemaVersion)}`);
  }
  if (manifest.algorithm !== "Ed25519") {
    throw new Error(`Invalid algorithm in manifest: ${String(manifest.algorithm)}`);
  }
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
    throw new Error("Manifest contains no signed artifacts.");
  }
  if (expectedKeyId && manifest.keyId !== expectedKeyId) {
    throw new Error(
      `Mismatched keyId: expected '${expectedKeyId}', found '${String(manifest.keyId)}'.`
    );
  }
  if (manifest.publicKeyFingerprint && manifest.publicKeyFingerprint !== expectedFingerprint) {
    throw new Error(
      `Mismatched public key fingerprint: expected '${expectedFingerprint}', found '${manifest.publicKeyFingerprint}'.`
    );
  }
  if (expectedTag && manifest.tag !== expectedTag) {
    throw new Error(
      `Mismatched release tag: expected '${expectedTag}', found '${String(manifest.tag)}'.`
    );
  }
  if (expectedRepo && manifest.repo !== expectedRepo) {
    throw new Error(
      `Mismatched repository: expected '${expectedRepo}', found '${String(manifest.repo)}'.`
    );
  }

  // 1. Verify SHA256SUMS.txt bytes + SHA256SUMS.txt.sig
  const sumsBytes = fs.readFileSync(sumsPath);
  const computedSumsHash = crypto.createHash("sha256").update(sumsBytes).digest("hex");
  if (computedSumsHash !== manifest.sha256SumsHash) {
    throw new Error("SHA-256 of SHA256SUMS.txt does not match the signed manifest.");
  }
  const sumsSigText = fs.readFileSync(sumsSigPath, "utf8").trim();
  if (manifest.sha256SumsSignature && sumsSigText !== manifest.sha256SumsSignature) {
    throw new Error("SHA256SUMS.txt.sig diverges from the manifest's sha256SumsSignature field.");
  }
  const sumsSigBuf = Buffer.from(sumsSigText, "base64");
  if (sumsSigBuf.length !== 64 || !crypto.verify(null, sumsBytes, publicKey, sumsSigBuf)) {
    throw new Error("Invalid Ed25519 signature in SHA256SUMS.txt.sig.");
  }

  // 2. Verify canonical manifest Ed25519 signature
  const canonicalManifest = buildCanonicalManifestPayload({
    keyId: manifest.keyId,
    repo: manifest.repo,
    tag: manifest.tag,
    version: manifest.version,
    publishedAt: manifest.publishedAt,
    sha256SumsHash: manifest.sha256SumsHash,
    artifacts: manifest.artifacts,
  });
  const manifestSigBuf = Buffer.from(String(manifest.manifestSignature || ""), "base64");
  if (
    manifestSigBuf.length !== 64 ||
    !crypto.verify(null, Buffer.from(canonicalManifest, "utf8"), publicKey, manifestSigBuf)
  ) {
    throw new Error("Invalid Ed25519 signature on HIBI-RELEASE-SIGNATURES.json manifest.");
  }

  // 3. Verify every artifact entry, its detached .sig, and actual file bytes
  const sumsLines = sumsBytes
    .toString("utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const art of manifest.artifacts) {
    if (!art.name || typeof art.size !== "number" || !SHA256_HEX_RE.test(String(art.sha256 || ""))) {
      throw new Error(`Malformed artifact entry in manifest: ${JSON.stringify(art)}`);
    }
    const expectedLine = `${art.sha256}  ${art.name}`;
    if (!sumsLines.includes(expectedLine)) {
      throw new Error(`Artifact '${art.name}' is not listed with an identical hash in SHA256SUMS.txt.`);
    }

    const artPayload = buildCanonicalArtifactPayload({
      keyId: manifest.keyId,
      repo: manifest.repo,
      tag: manifest.tag,
      version: manifest.version,
      name: art.name,
      size: art.size,
      sha256: art.sha256,
    });
    const artSigBuf = Buffer.from(String(art.signature || ""), "base64");
    if (
      artSigBuf.length !== 64 ||
      !crypto.verify(null, Buffer.from(artPayload, "utf8"), publicKey, artSigBuf)
    ) {
      throw new Error(`Invalid Ed25519 signature for artifact '${art.name}'.`);
    }

    const detachedSigPath = path.join(resolvedDir, `${art.name}.sig`);
    if (!fs.existsSync(detachedSigPath)) {
      throw new Error(`Missing detached signature file: ${detachedSigPath}`);
    }
    const detachedSig = fs.readFileSync(detachedSigPath, "utf8").trim();
    if (detachedSig !== art.signature) {
      throw new Error(`Detached signature '${art.name}.sig' diverges from manifest.`);
    }

    const filePath = path.join(resolvedArtifactsDir, art.name);
    if (fs.existsSync(filePath)) {
      const actual = await hashFileStreaming(filePath);
      if (actual.size !== art.size) {
        throw new Error(
          `Size mismatch for '${art.name}': expected ${art.size} B, got ${actual.size} B.`
        );
      }
      if (actual.sha256 !== art.sha256) {
        throw new Error(
          `SHA-256 mismatch for '${art.name}': expected ${art.sha256}, got ${actual.sha256}.`
        );
      }
    } else if (requireArtifactFiles) {
      throw new Error(`Missing artifact binary for hash verification: ${filePath}`);
    }
  }

  return {
    verified: true,
    keyId: manifest.keyId,
    fingerprint: expectedFingerprint,
    tag: manifest.tag,
    version: manifest.version,
    repo: manifest.repo,
    artifactCount: manifest.artifacts.length,
  };
}

/**
 * Preflight CI check: validates that the signing private key secret exists,
 * is valid Ed25519 PKCS#8, and derives the EXACT pinned public key before building.
 */
export function runPreflightCheck({
  privateKeyRaw,
  passphrase,
  expectedPublicKeyRaw,
  keyId = DEFAULT_RELEASE_KEY_ID,
}) {
  const privateKey = parsePrivateKeyInput(privateKeyRaw, passphrase);
  const derivedSpkiB64 = deriveSpkiBase64(privateKey);
  const expectedPub = parsePublicKeyInput(expectedPublicKeyRaw);
  const expectedSpkiB64 = deriveSpkiBase64(expectedPub);

  const a = Buffer.from(derivedSpkiB64, "base64");
  const b = Buffer.from(expectedSpkiB64, "base64");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error(
      `Ed25519 key mismatch (keyId=${keyId}): ` +
        `the private key in HIBI_RELEASE_SIGNING_PRIVATE_KEY (fingerprint=${computeKeyFingerprint(derivedSpkiB64)}) ` +
        `does NOT match the public key pinned in the repository (fingerprint=${computeKeyFingerprint(expectedSpkiB64)}). ` +
        `Update scripts/release-public-key.pem (or the HIBI_RELEASE_PUBLIC_KEY_SPKI_B64 variable) to match the secret before publishing.`
    );
  }

  return {
    ok: true,
    keyId,
    fingerprint: computeKeyFingerprint(derivedSpkiB64),
    spkiBase64: derivedSpkiB64,
  };
}

function loadExpectedPublicKeyString(publicKeyArg) {
  const envB64 = (process.env.HIBI_RELEASE_PUBLIC_KEY_SPKI_B64 || "").trim();
  if (!publicKeyArg && envB64) {
    return envB64;
  }
  const keyPath = path.resolve(process.cwd(), publicKeyArg || DEFAULT_PUBLIC_KEY_REL_PATH);
  if (!fs.existsSync(keyPath)) {
    throw new Error(`Public key file not found: ${keyPath}`);
  }
  return fs.readFileSync(keyPath, "utf8");
}

function parseCliArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[name] = next;
        i += 1;
      } else {
        flags[name] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

async function runCli() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseCliArgs(rest);

  if (command === "keygen") {
    const outDir = path.resolve(process.cwd(), typeof flags["out-dir"] === "string" ? flags["out-dir"] : ".release-keys");
    const passphraseEnv = typeof flags["passphrase-env"] === "string" ? flags["passphrase-env"] : "";
    const passphrase = passphraseEnv ? process.env[passphraseEnv] || "" : "";

    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const privExportOpts = passphrase
      ? { type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase }
      : { type: "pkcs8", format: "pem" };
    const privPem = privateKey.export(privExportOpts);
    const pubPem = publicKey.export({ type: "spki", format: "pem" });
    const spkiB64 = deriveSpkiBase64(publicKey);
    const fingerprint = computeKeyFingerprint(spkiB64);

    const privPath = path.join(outDir, "hibi-release-private.pem");
    const pubPath = path.join(outDir, "release-public-key.pem");
    fs.writeFileSync(privPath, privPem, { mode: 0o600 });
    fs.writeFileSync(pubPath, pubPem, { mode: 0o644 });

    console.log("Release Ed25519 keypair generated successfully:");
    console.log(`  Private key (NEVER commit): ${privPath}`);
    console.log(`  Public key (SPKI PEM):      ${pubPath}`);
    console.log(`  SPKI Base64:                ${spkiB64}`);
    console.log(`  Fingerprint (SHA-256/16):   ${fingerprint}`);
    console.log("");
    console.log("Secure next steps:");
    console.log("  1. Save the private key contents in the GitHub Secret: HIBI_RELEASE_SIGNING_PRIVATE_KEY");
    console.log("  2. (Optional) If encrypted with a passphrase, save it in: HIBI_RELEASE_SIGNING_KEY_PASSWORD");
    console.log("  3. Copy release-public-key.pem to scripts/release-public-key.pem and sync the pinned SPKI B64 constant (or set the HIBI_RELEASE_PUBLIC_KEY_SPKI_B64 repository variable).");
    return;
  }

  if (command === "preflight") {
    const keyId =
      (typeof flags["key-id"] === "string" ? flags["key-id"] : "") ||
      process.env.HIBI_RELEASE_KEY_ID ||
      DEFAULT_RELEASE_KEY_ID;
    const expectedPubRaw = loadExpectedPublicKeyString(
      typeof flags["public-key"] === "string" ? flags["public-key"] : undefined
    );
    const res = runPreflightCheck({
      privateKeyRaw: process.env.HIBI_RELEASE_SIGNING_PRIVATE_KEY || "",
      passphrase: process.env.HIBI_RELEASE_SIGNING_KEY_PASSWORD || "",
      expectedPublicKeyRaw: expectedPubRaw,
      keyId,
    });
    console.log(
      `[Ed25519 Preflight OK] keyId=${res.keyId} fingerprint=${res.fingerprint} (private key matches pinned public key).`
    );
    return;
  }

  if (command === "sign") {
    const tag = typeof flags.tag === "string" ? flags.tag : "";
    const repo = typeof flags.repo === "string" ? flags.repo : "";
    const outDir = typeof flags["out-dir"] === "string" ? flags["out-dir"] : ".";
    const keyId =
      (typeof flags["key-id"] === "string" ? flags["key-id"] : "") ||
      process.env.HIBI_RELEASE_KEY_ID ||
      DEFAULT_RELEASE_KEY_ID;

    const result = await signReleaseArtifacts({
      files: positional,
      tag,
      repo,
      outDir,
      privateKeyInput: process.env.HIBI_RELEASE_SIGNING_PRIVATE_KEY || "",
      passphrase: process.env.HIBI_RELEASE_SIGNING_KEY_PASSWORD || "",
      keyId,
      copyArtifactsToOutDir: Boolean(flags["copy-artifacts"]),
    });

    console.log(
      `[Ed25519 Sign OK] ${result.manifest.artifacts.length} artifact(s) signed for ${result.manifest.repo}@${result.manifest.tag} (keyId=${result.manifest.keyId}, fingerprint=${result.manifest.publicKeyFingerprint}).`
    );
    return;
  }

  if (command === "verify") {
    const dir = typeof flags.dir === "string" ? flags.dir : ".";
    const artifactsDir =
      typeof flags["artifacts-dir"] === "string" ? flags["artifacts-dir"] : undefined;
    const expectedTag = typeof flags.tag === "string" ? flags.tag : undefined;
    const expectedRepo = typeof flags.repo === "string" ? flags.repo : undefined;
    const expectedKeyId =
      (typeof flags["key-id"] === "string" ? flags["key-id"] : undefined) ||
      process.env.HIBI_RELEASE_KEY_ID ||
      undefined;
    const publicKeyRaw = loadExpectedPublicKeyString(
      typeof flags["public-key"] === "string" ? flags["public-key"] : undefined
    );

    const res = await verifyReleaseDirectory({
      dir,
      artifactsDir,
      publicKeyInput: publicKeyRaw,
      expectedTag,
      expectedRepo,
      expectedKeyId,
      requireArtifactFiles: !flags["skip-binary-hash"],
    });

    console.log(
      `[Ed25519 Verify OK] ${res.artifactCount} artifact(s) verified for ${res.repo}@${res.tag} (keyId=${res.keyId}, fingerprint=${res.fingerprint}).`
    );
    return;
  }

  console.error(
    "Usage: node scripts/sign-release.mjs <keygen|preflight|sign|verify> [options]"
  );
  process.exit(1);
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runCli().catch((err) => {
    console.error(`[Ed25519 Error] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
