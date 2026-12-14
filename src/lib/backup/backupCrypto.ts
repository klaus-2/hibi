import {
  ALL_HIBI_BACKUP_SECTIONS,
  HIBI_BACKUP_DEFAULT_PBKDF2_ITERATIONS,
  HIBI_BACKUP_HKDF_INFO,
  HIBI_BACKUP_MAGIC,
  HIBI_BACKUP_MAX_DECOMPRESSED_BYTES,
  HIBI_BACKUP_MAX_FILE_BYTES,
  HIBI_BACKUP_MAX_PBKDF2_ITERATIONS,
  HIBI_BACKUP_MIN_PBKDF2_ITERATIONS,
  HIBI_BACKUP_SCHEMA,
  HIBI_BACKUP_STANDARD_MIN_PASSPHRASE_LENGTH,
  HIBI_BACKUP_VAULT_MIN_PASSPHRASE_LENGTH,
  HIBI_BACKUP_VERSION,
  HibiBackupError,
  type HibiBackupCompression,
  type HibiBackupEncryptResult,
  type HibiBackupEnvelopeV1,
  type HibiBackupHeaderMeta,
  type HibiBackupInspectResult,
  type HibiBackupPayloadV1,
  type HibiBackupSectionCounts,
  type HibiBackupSectionId,
  type HibiBackupSecretsMode,
  type PassphraseStrength,
} from "./backupTypes";

const SALT_BYTES = 32;
const IV_BYTES = 12;
const KEY_BITS = 256;
const TAG_BITS = 128;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function getCryptoApi(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== "function") {
    throw new HibiBackupError(
      "CRYPTO_UNAVAILABLE",
      "Web Crypto API is unavailable in this runtime environment."
    );
  }
  return c;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    for (let j = 0; j < slice.length; j += 1) {
      binary += String.fromCharCode(slice[j]);
    }
  }
  const b64 =
    typeof btoa === "function"
      ? btoa(binary)
      : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(input: string): Uint8Array {
  if (typeof input !== "string" || input.length === 0) {
    throw new HibiBackupError("INVALID_FORMAT", "Empty base64url field in backup envelope.");
  }
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid base64url characters in backup envelope.");
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  if (typeof atob === "function") {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(padded, "base64"));
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  const cryptoApi = getCryptoApi();
  const data = typeof input === "string" ? textEncoder.encode(input) : input;
  const digest = await cryptoApi.subtle.digest("SHA-256", toArrayBuffer(data));
  return bytesToHex(new Uint8Array(digest));
}

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalStringify(item))).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const v = record[key];
    if (v === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalStringify(v)}`);
  }
  return `{${pairs.join(",")}}`;
}

function buildEnvelopeAadBytes(envelope: Omit<HibiBackupEnvelopeV1, "ciphertextB64">): Uint8Array {
  const aadObject = {
    schema: envelope.schema,
    magic: envelope.magic,
    version: envelope.version,
    kdf: envelope.kdf,
    cipher: envelope.cipher,
    compression: envelope.compression,
    headerMeta: envelope.headerMeta,
  };
  return textEncoder.encode(canonicalStringify(aadObject));
}

async function compressGzip(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== "function") {
    return null;
  }
  try {
    const stream = new CompressionStream("gzip");
    const writer = stream.writable.getWriter();
    const writePromise = writer
      .write(new Uint8Array(toArrayBuffer(input)))
      .then(() => writer.close());
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

async function decompressGzip(input: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "function") {
    throw new HibiBackupError(
      "CORRUPT_PAYLOAD",
      "Gzip decompression is unavailable in this runtime environment."
    );
  }
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const writePromise = writer
    .write(new Uint8Array(toArrayBuffer(input)))
    .then(() => writer.close())
    .catch(() => {
      // Handled when reader errors out
    });
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new HibiBackupError(
            "PAYLOAD_TOO_LARGE",
            "Decompressed backup payload exceeds maximum safe size limit."
          );
        }
        chunks.push(value);
      }
    }
    await writePromise;
  } catch (err: unknown) {
    if (err instanceof HibiBackupError) throw err;
    throw new HibiBackupError("CORRUPT_PAYLOAD", "Failed to decompress backup archive payload.");
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function deriveBackupAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const cryptoApi = getCryptoApi();
  const passBytes = textEncoder.encode(passphrase);
  const pbkdf2BaseKey = await cryptoApi.subtle.importKey(
    "raw",
    toArrayBuffer(passBytes),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const masterBits = await cryptoApi.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      iterations,
    },
    pbkdf2BaseKey,
    KEY_BITS
  );
  const hkdfBaseKey = await cryptoApi.subtle.importKey("raw", masterBits, "HKDF", false, [
    "deriveKey",
  ]);
  const infoBytes = textEncoder.encode(HIBI_BACKUP_HKDF_INFO);
  return cryptoApi.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(infoBytes),
    },
    hkdfBaseKey,
    {
      name: "AES-GCM",
      length: KEY_BITS,
    },
    false,
    ["encrypt", "decrypt"]
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isValidSectionId(value: unknown): value is HibiBackupSectionId {
  return (
    typeof value === "string" &&
    (ALL_HIBI_BACKUP_SECTIONS as readonly string[]).includes(value)
  );
}

function isValidSecretsMode(value: unknown): value is HibiBackupSecretsMode {
  return value === "redacted" || value === "encrypted-vault";
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseHeaderMeta(raw: unknown): HibiBackupHeaderMeta {
  if (!isRecord(raw)) {
    throw new HibiBackupError("INVALID_FORMAT", "Missing backup header metadata.");
  }
  if (typeof raw.createdAt !== "string" || !raw.createdAt.trim()) {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid createdAt timestamp in backup header.");
  }
  if (typeof raw.appVersion !== "string") {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid appVersion in backup header.");
  }
  if (!Array.isArray(raw.sections) || !raw.sections.every(isValidSectionId)) {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid section list in backup header.");
  }
  if (!isValidSecretsMode(raw.secretsMode)) {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid secretsMode in backup header.");
  }
  if (!isRecord(raw.counts)) {
    throw new HibiBackupError("INVALID_FORMAT", "Missing section counts in backup header.");
  }
  const c = raw.counts;
  if (
    !isNonNegativeInt(c.settingsKeys) ||
    !isNonNegativeInt(c.glossaryEntries) ||
    !isNonNegativeInt(c.translationMemoryEntries) ||
    !isNonNegativeInt(c.aiProfiles) ||
    !isNonNegativeInt(c.aiSecretsIncluded) ||
    !isNonNegativeInt(c.layoutProfiles) ||
    typeof c.hasTheme !== "boolean"
  ) {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid count fields in backup header.");
  }

  return {
    createdAt: raw.createdAt,
    appVersion: raw.appVersion,
    sections: [...raw.sections],
    secretsMode: raw.secretsMode,
    counts: {
      settingsKeys: c.settingsKeys,
      glossaryEntries: c.glossaryEntries,
      translationMemoryEntries: c.translationMemoryEntries,
      aiProfiles: c.aiProfiles,
      aiSecretsIncluded: c.aiSecretsIncluded,
      layoutProfiles: c.layoutProfiles,
      hasTheme: c.hasTheme,
    },
  };
}

export function computeSectionCounts(payload: HibiBackupPayloadV1): HibiBackupSectionCounts {
  const settingsKeys = payload.sections.settings
    ? Object.keys(payload.sections.settings.options ?? {}).length
    : 0;
  const glossaryEntries = payload.sections.glossaries?.entries?.length ?? 0;
  const translationMemoryEntries = payload.sections.translationMemory?.state?.entries?.length ?? 0;
  const aiProfiles = payload.sections.aiProfiles?.aiServices?.services?.length ?? 0;

  let aiSecretsIncluded = 0;
  if (payload.secretsMode === "encrypted-vault" && payload.sections.aiProfiles) {
    const aiSec = payload.sections.aiProfiles;
    for (const svc of aiSec.aiServices.services) {
      if (svc.apiKey && svc.apiKey.trim()) aiSecretsIncluded += 1;
      for (const h of svc.customHeaders ?? []) {
        if (h.value && h.value.trim()) aiSecretsIncluded += 1;
      }
    }
    if (aiSec.ocrApiKey && aiSec.ocrApiKey.trim()) aiSecretsIncluded += 1;
    if (aiSec.libreTranslateApiKey && aiSec.libreTranslateApiKey.trim()) aiSecretsIncluded += 1;
    if (aiSec.proxyPassword && aiSec.proxyPassword.trim()) aiSecretsIncluded += 1;
  }

  const layoutProfiles = payload.sections.layouts?.customProfiles?.length ?? 0;
  const hasTheme = Boolean(payload.sections.themes);

  return {
    settingsKeys,
    glossaryEntries,
    translationMemoryEntries,
    aiProfiles,
    aiSecretsIncluded,
    layoutProfiles,
    hasTheme,
  };
}

export interface EncryptBackupOptions {
  iterations?: number;
  disableCompression?: boolean;
}

export async function encryptBackupPayload(
  payload: HibiBackupPayloadV1,
  passphrase: string,
  options?: EncryptBackupOptions
): Promise<HibiBackupEncryptResult> {
  const minLen =
    payload.secretsMode === "encrypted-vault"
      ? HIBI_BACKUP_VAULT_MIN_PASSPHRASE_LENGTH
      : HIBI_BACKUP_STANDARD_MIN_PASSPHRASE_LENGTH;

  if (typeof passphrase !== "string" || passphrase.length < minLen) {
    throw new HibiBackupError(
      "PASSPHRASE_TOO_SHORT",
      `Passphrase must be at least ${minLen} characters long.`
    );
  }

  const iterations = options?.iterations ?? HIBI_BACKUP_DEFAULT_PBKDF2_ITERATIONS;
  if (
    !Number.isInteger(iterations) ||
    iterations < 1_000 ||
    iterations > HIBI_BACKUP_MAX_PBKDF2_ITERATIONS
  ) {
    throw new HibiBackupError("UNSAFE_KDF_PARAMS", "Invalid PBKDF2 iteration count.");
  }

  const sectionsDigestHex = await sha256Hex(canonicalStringify(payload.sections));
  const finalizedPayload: HibiBackupPayloadV1 = {
    ...payload,
    payloadVersion: 1,
    integrity: {
      algorithm: "SHA-256",
      sectionsDigestHex,
    },
  };

  const plaintextBytes: Uint8Array = textEncoder.encode(JSON.stringify(finalizedPayload));
  let bodyBytes: Uint8Array = plaintextBytes;
  let compression: HibiBackupCompression = "none";

  if (!options?.disableCompression) {
    const gz = await compressGzip(plaintextBytes);
    if (gz && gz.byteLength < plaintextBytes.byteLength) {
      bodyBytes = gz;
      compression = "gzip";
    }
  }

  const cryptoApi = getCryptoApi();
  const salt = new Uint8Array(SALT_BYTES);
  const iv = new Uint8Array(IV_BYTES);
  cryptoApi.getRandomValues(salt);
  cryptoApi.getRandomValues(iv);

  const includedSections = ALL_HIBI_BACKUP_SECTIONS.filter(
    (sec) => finalizedPayload.sections[sec] !== undefined
  );

  const headerMeta: HibiBackupHeaderMeta = {
    createdAt: finalizedPayload.exportedAt,
    appVersion: finalizedPayload.appVersion,
    sections: includedSections,
    secretsMode: finalizedPayload.secretsMode,
    counts: computeSectionCounts(finalizedPayload),
  };

  const envelopeHeader: Omit<HibiBackupEnvelopeV1, "ciphertextB64"> = {
    schema: HIBI_BACKUP_SCHEMA,
    magic: HIBI_BACKUP_MAGIC,
    version: HIBI_BACKUP_VERSION,
    kdf: {
      name: "PBKDF2-SHA256",
      hkdfInfo: HIBI_BACKUP_HKDF_INFO,
      iterations,
      saltB64: bytesToBase64Url(salt),
    },
    cipher: {
      name: "AES-256-GCM",
      ivB64: bytesToBase64Url(iv),
      tagBits: TAG_BITS,
    },
    compression,
    headerMeta,
  };

  const aadBytes = buildEnvelopeAadBytes(envelopeHeader);
  const aesKey = await deriveBackupAesKey(passphrase, salt, iterations);
  const cipherBuffer = await cryptoApi.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: TAG_BITS,
    },
    aesKey,
    toArrayBuffer(bodyBytes)
  );

  const envelope: HibiBackupEnvelopeV1 = {
    ...envelopeHeader,
    ciphertextB64: bytesToBase64Url(new Uint8Array(cipherBuffer)),
  };

  const encodedBytes = textEncoder.encode(JSON.stringify(envelope, null, 2));
  const fingerprintHex = await sha256Hex(encodedBytes);

  return {
    bytes: encodedBytes,
    envelope,
    fingerprintHex,
    uncompressedBytes: plaintextBytes.byteLength,
    compressedBytes: bodyBytes.byteLength,
  };
}

export async function inspectEncryptedBackupFile(
  input: Uint8Array | string
): Promise<HibiBackupInspectResult> {
  const rawBytes = typeof input === "string" ? textEncoder.encode(input) : input;
  if (rawBytes.byteLength === 0) {
    throw new HibiBackupError("INVALID_FORMAT", "Backup file is empty.");
  }
  if (rawBytes.byteLength > HIBI_BACKUP_MAX_FILE_BYTES) {
    throw new HibiBackupError("PAYLOAD_TOO_LARGE", "Backup file exceeds maximum allowed size.");
  }

  let text: string;
  try {
    text = textDecoder.decode(rawBytes);
  } catch {
    throw new HibiBackupError("INVALID_FORMAT", "Backup file is not valid UTF-8.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HibiBackupError("INVALID_FORMAT", "Backup file is not valid JSON.");
  }

  if (!isRecord(parsed)) {
    throw new HibiBackupError("INVALID_FORMAT", "Backup file root must be a JSON object.");
  }
  if (parsed.schema !== HIBI_BACKUP_SCHEMA || parsed.magic !== HIBI_BACKUP_MAGIC) {
    throw new HibiBackupError("INVALID_FORMAT", "Not a recognized .hibi-backup archive.");
  }
  if (parsed.version !== HIBI_BACKUP_VERSION) {
    throw new HibiBackupError(
      "UNSUPPORTED_VERSION",
      `Unsupported .hibi-backup version: ${String(parsed.version)}.`
    );
  }

  if (!isRecord(parsed.kdf)) {
    throw new HibiBackupError("INVALID_FORMAT", "Missing KDF descriptor.");
  }
  if (
    parsed.kdf.name !== "PBKDF2-SHA256" ||
    parsed.kdf.hkdfInfo !== HIBI_BACKUP_HKDF_INFO ||
    typeof parsed.kdf.iterations !== "number" ||
    !Number.isInteger(parsed.kdf.iterations) ||
    typeof parsed.kdf.saltB64 !== "string"
  ) {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid KDF descriptor in backup archive.");
  }
  const saltBytes = base64UrlToBytes(parsed.kdf.saltB64);
  if (saltBytes.byteLength !== SALT_BYTES) {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid salt length in backup archive.");
  }

  if (!isRecord(parsed.cipher)) {
    throw new HibiBackupError("INVALID_FORMAT", "Missing cipher descriptor.");
  }
  if (
    parsed.cipher.name !== "AES-256-GCM" ||
    parsed.cipher.tagBits !== TAG_BITS ||
    typeof parsed.cipher.ivB64 !== "string"
  ) {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid cipher descriptor in backup archive.");
  }
  const ivBytes = base64UrlToBytes(parsed.cipher.ivB64);
  if (ivBytes.byteLength !== IV_BYTES) {
    throw new HibiBackupError("INVALID_FORMAT", "Invalid IV length in backup archive.");
  }

  if (parsed.compression !== "gzip" && parsed.compression !== "none") {
    throw new HibiBackupError("INVALID_FORMAT", "Unsupported compression mode in backup archive.");
  }
  if (typeof parsed.ciphertextB64 !== "string" || parsed.ciphertextB64.length < 22) {
    throw new HibiBackupError("INVALID_FORMAT", "Missing or truncated ciphertext.");
  }
  // Validate ciphertext base64url syntax eagerly
  const ctBytes = base64UrlToBytes(parsed.ciphertextB64);
  if (ctBytes.byteLength < 16) {
    throw new HibiBackupError("INVALID_FORMAT", "Ciphertext shorter than AES-GCM auth tag.");
  }

  const headerMeta = parseHeaderMeta(parsed.headerMeta);

  const envelope: HibiBackupEnvelopeV1 = {
    schema: HIBI_BACKUP_SCHEMA,
    magic: HIBI_BACKUP_MAGIC,
    version: HIBI_BACKUP_VERSION,
    kdf: {
      name: "PBKDF2-SHA256",
      hkdfInfo: HIBI_BACKUP_HKDF_INFO,
      iterations: parsed.kdf.iterations,
      saltB64: parsed.kdf.saltB64,
    },
    cipher: {
      name: "AES-256-GCM",
      ivB64: parsed.cipher.ivB64,
      tagBits: TAG_BITS,
    },
    compression: parsed.compression,
    headerMeta,
    ciphertextB64: parsed.ciphertextB64,
  };

  const fingerprintHex = await sha256Hex(rawBytes);

  return {
    valid: true,
    fileBytes: rawBytes.byteLength,
    envelope,
    headerMeta,
    kdfIterations: envelope.kdf.iterations,
    compression: envelope.compression,
    fingerprintHex,
  };
}

export interface DecryptBackupOptions {
  minIterations?: number;
}

export async function decryptEncryptedBackupFile(
  input: Uint8Array | string,
  passphrase: string,
  options?: DecryptBackupOptions
): Promise<{ payload: HibiBackupPayloadV1; inspection: HibiBackupInspectResult }> {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new HibiBackupError("PASSPHRASE_TOO_SHORT", "Passphrase is required to decrypt backup.");
  }

  const inspection = await inspectEncryptedBackupFile(input);
  const { envelope } = inspection;

  const minIterations = options?.minIterations ?? HIBI_BACKUP_MIN_PBKDF2_ITERATIONS;
  if (
    envelope.kdf.iterations < minIterations ||
    envelope.kdf.iterations > HIBI_BACKUP_MAX_PBKDF2_ITERATIONS
  ) {
    throw new HibiBackupError(
      "UNSAFE_KDF_PARAMS",
      `PBKDF2 iterations (${envelope.kdf.iterations}) are outside allowed security bounds.`
    );
  }

  const salt = base64UrlToBytes(envelope.kdf.saltB64);
  const iv = base64UrlToBytes(envelope.cipher.ivB64);
  const ciphertext = base64UrlToBytes(envelope.ciphertextB64);
  const aadBytes = buildEnvelopeAadBytes({
    schema: envelope.schema,
    magic: envelope.magic,
    version: envelope.version,
    kdf: envelope.kdf,
    cipher: envelope.cipher,
    compression: envelope.compression,
    headerMeta: envelope.headerMeta,
  });

  const cryptoApi = getCryptoApi();
  const aesKey = await deriveBackupAesKey(passphrase, salt, envelope.kdf.iterations);

  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await cryptoApi.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aadBytes),
        tagLength: TAG_BITS,
      },
      aesKey,
      toArrayBuffer(ciphertext)
    );
  } catch {
    throw new HibiBackupError(
      "WRONG_PASSPHRASE_OR_TAMPERED",
      "Invalid passphrase or corrupted/tampered backup archive."
    );
  }

  let plaintextBytes: Uint8Array = new Uint8Array(decryptedBuffer);
  if (envelope.compression === "gzip") {
    plaintextBytes = await decompressGzip(plaintextBytes, HIBI_BACKUP_MAX_DECOMPRESSED_BYTES);
  }

  let decodedJson: string;
  try {
    decodedJson = textDecoder.decode(plaintextBytes);
  } catch {
    throw new HibiBackupError("CORRUPT_PAYLOAD", "Decrypted payload is not valid UTF-8.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodedJson);
  } catch {
    throw new HibiBackupError("CORRUPT_PAYLOAD", "Decrypted payload is not valid JSON.");
  }

  if (!isRecord(parsed)) {
    throw new HibiBackupError("CORRUPT_PAYLOAD", "Decrypted payload root must be an object.");
  }
  if (parsed.payloadVersion !== 1) {
    throw new HibiBackupError("UNSUPPORTED_VERSION", "Unsupported decrypted backup payload version.");
  }
  if (!isRecord(parsed.sections)) {
    throw new HibiBackupError("CORRUPT_PAYLOAD", "Decrypted backup payload is missing sections.");
  }
  if (!isValidSecretsMode(parsed.secretsMode) || parsed.secretsMode !== envelope.headerMeta.secretsMode) {
    throw new HibiBackupError(
      "WRONG_PASSPHRASE_OR_TAMPERED",
      "Backup secrets mode mismatch between envelope and payload."
    );
  }
  if (
    !isRecord(parsed.integrity) ||
    parsed.integrity.algorithm !== "SHA-256" ||
    typeof parsed.integrity.sectionsDigestHex !== "string"
  ) {
    throw new HibiBackupError("CORRUPT_PAYLOAD", "Missing integrity checksum in decrypted payload.");
  }

  const computedDigest = await sha256Hex(canonicalStringify(parsed.sections));
  if (computedDigest !== parsed.integrity.sectionsDigestHex) {
    throw new HibiBackupError(
      "CHECKSUM_MISMATCH",
      "SHA-256 integrity verification failed for backup sections."
    );
  }

  const payload: HibiBackupPayloadV1 = {
    payloadVersion: 1,
    exportedAt: typeof parsed.exportedAt === "string" ? parsed.exportedAt : envelope.headerMeta.createdAt,
    appVersion: typeof parsed.appVersion === "string" ? parsed.appVersion : envelope.headerMeta.appVersion,
    secretsMode: parsed.secretsMode,
    sections: parsed.sections as HibiBackupPayloadV1["sections"],
    integrity: {
      algorithm: "SHA-256",
      sectionsDigestHex: parsed.integrity.sectionsDigestHex,
    },
  };

  return { payload, inspection };
}

export function evaluatePassphraseStrength(passphrase: string): PassphraseStrength {
  const len = passphrase.length;
  if (len === 0) {
    return {
      level: "empty",
      score: 0,
      estimatedBits: 0,
      meetsStandardMin: false,
      meetsVaultMin: false,
    };
  }

  let pool = 0;
  if (/[a-z]/.test(passphrase)) pool += 26;
  if (/[A-Z]/.test(passphrase)) pool += 26;
  if (/[0-9]/.test(passphrase)) pool += 10;
  if (/[^A-Za-z0-9]/.test(passphrase)) pool += 33;
  const uniqueChars = new Set(passphrase).size;
  const uniqueRatio = uniqueChars / len;
  const rawBits = pool > 0 ? len * Math.log2(pool) : 0;
  const estimatedBits = Math.round(rawBits * (0.45 + 0.55 * uniqueRatio));

  const score = Math.min(100, Math.round((estimatedBits / 96) * 100));
  const meetsStandardMin = len >= HIBI_BACKUP_STANDARD_MIN_PASSPHRASE_LENGTH;
  const meetsVaultMin = len >= HIBI_BACKUP_VAULT_MIN_PASSPHRASE_LENGTH;

  let level: PassphraseStrength["level"];
  if (!meetsStandardMin || estimatedBits < 36) {
    level = "weak";
  } else if (estimatedBits < 56) {
    level = "fair";
  } else if (estimatedBits < 80) {
    level = "strong";
  } else {
    level = "excellent";
  }

  return {
    level,
    score,
    estimatedBits,
    meetsStandardMin,
    meetsVaultMin,
  };
}

// Ambiguity-free alphanumeric alphabet for readable CSPRNG passphrases
const PASSPHRASE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

export function generateStrongPassphrase(groups = 5, charsPerGroup = 4): string {
  const cryptoApi = getCryptoApi();
  const alphabetLen = PASSPHRASE_ALPHABET.length;
  const maxUnbiased = Math.floor(256 / alphabetLen) * alphabetLen;
  const segments: string[] = [];

  for (let g = 0; g < groups; g += 1) {
    let seg = "";
    while (seg.length < charsPerGroup) {
      const buf = new Uint8Array(16);
      cryptoApi.getRandomValues(buf);
      for (let i = 0; i < buf.length && seg.length < charsPerGroup; i += 1) {
        if (buf[i] < maxUnbiased) {
          seg += PASSPHRASE_ALPHABET[buf[i] % alphabetLen];
        }
      }
    }
    segments.push(seg);
  }
  return segments.join("-");
}

export function findLeakedPlaintextSecrets(
  archiveBytes: Uint8Array,
  secrets: readonly string[]
): string[] {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(archiveBytes);
  const leaked: string[] = [];
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length < 4) continue;
    const b64 = bytesToBase64Url(textEncoder.encode(trimmed));
    if (text.includes(trimmed) || text.includes(b64)) {
      leaked.push(trimmed);
    }
  }
  return leaked;
}
