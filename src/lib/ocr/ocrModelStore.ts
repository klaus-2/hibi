/**
 * Offline-first Tesseract.js v7 model vault & asset resolver.
 *
 * Eliminates the "requires network on first run" limitation across three layers:
 * 1. Self-hosted worker (`worker.min.js`) and LSTM WASM cores (`public/tesseract/core/`),
 *    eliminating all jsDelivr CDN dependencies at runtime.
 * 2. Pre-bundled core language models (`eng`, `por`, `spa`) inside `public/tesseract/tessdata/`
 *    with SHA-256 integrity verification via `manifest.json` — 100% offline from day 1.
 * 3. Unified IndexedDB vault sharing `tesseract.js`'s exact `keyval-store/keyval` database
 *    under `hibi-tessdata/<lang>.traineddata` (plus legacy `./<lang>.traineddata` detection),
 *    supporting 1-click pre-download of 30+ languages and air-gapped `.traineddata(.gz)` file import.
 */

import { getActiveLocaleCode, translateNow } from "@/lib/i18n/i18nEngine";

export const TESSERACT_ASSET_PATHS = {
  workerPath: "/tesseract/worker.min.js",
  corePath: "/tesseract/core",
  tessdataPath: "/tesseract/tessdata",
  manifestPath: "/tesseract/tessdata/manifest.json",
} as const;

export const HIBI_TESSDATA_CACHE_PATH = "hibi-tessdata";
export const TESSDATA_MODEL_VERSION = "4.0.0_best_int";
export const BUNDLED_TESSERACT_LANGS = ["eng", "por", "spa"] as const;

const IDB_DB_NAME = "keyval-store";
const IDB_STORE_NAME = "keyval";
const META_STORE_KEY = `${HIBI_TESSDATA_CACHE_PATH}:__meta__`;
const MIN_VALID_TRAINEDDATA_BYTES = 16_384;

export type OcrModelSource = "bundled" | "cached" | "downloaded" | "imported";
export type OcrModelIntegrityMode = "sha256-pinned" | "magic-bytes-only" | "local-import";

/**
 * Verified SHA-256 checksums for gzipped `4.0.0_best_int` `.traineddata.gz` archives.
 * Additional verified hashes can be provided via `manifest.json` (`remoteChecksums`)
 * or runtime `deps.pinnedChecksums` without requiring a rebuild.
 */
export const REMOTE_TESSDATA_SHA256: Readonly<Record<string, string>> = Object.freeze({
  eng: "45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91",
  por: "dacebc1386ddaaf8389f81094236cca0d690897cde693d48cbdaa881c86e2b4c",
  spa: "40be52f97b5d4eb7460073dc1f94cd546b27150333c0bf854ed7e7132db6bceb",
});

export interface OcrModelCatalogEntry {
  code: string;
  label: string;
  nativeName: string;
  hibiCodes: readonly string[];
  approxSizeMb: number;
  bundled: boolean;
}

export interface BundledManifestModelInfo {
  code: string;
  file: string;
  gzipBytes: number;
  sha256: string;
  version: string;
}

export interface BundledTesseractManifest {
  schemaVersion: number;
  tesseractVersion: string;
  coreVersion: string;
  modelVersion: string;
  workerFile: string;
  coreFiles: string[];
  bundledLanguages: string[];
  models: Record<string, BundledManifestModelInfo>;
  remoteChecksums?: Record<string, string>;
}

export interface OcrModelMetaRecord {
  code: string;
  source: OcrModelSource;
  sizeBytes: number;
  cachedAt: number;
  version: string;
  integrity?: OcrModelIntegrityMode;
  sha256?: string | null;
}

export interface OcrModelStatus {
  code: string;
  label: string;
  nativeName: string;
  approxSizeMb: number;
  bundled: boolean;
  cached: boolean;
  readyOffline: boolean;
  source: OcrModelSource | "remote";
  sizeBytes: number | null;
  cachedAt: number | null;
  integrity: OcrModelIntegrityMode | null;
  sha256: string | null;
  pinnedSha256: string | null;
}

export interface OcrModelProgressEvent {
  tessLang: string;
  stage: "checking" | "bundled" | "downloading" | "decompressing" | "caching" | "ready";
  progress: number;
  loadedBytes?: number;
  totalBytes?: number;
  label: string;
}

export interface OcrModelEnsureResult {
  tessLang: string;
  source: OcrModelSource;
  sizeBytes: number;
  fromCache: boolean;
  integrity?: OcrModelIntegrityMode;
  sha256?: string | null;
}

export interface OcrKvStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export interface OcrModelStoreDeps {
  kv?: OcrKvStore;
  fetchImpl?: typeof fetch;
  isOnline?: () => boolean;
  decompressGzip?: (bytes: Uint8Array) => Promise<Uint8Array>;
  sha256Hex?: (bytes: Uint8Array) => Promise<string | null>;
  pinnedChecksums?: Readonly<Record<string, string>>;
  now?: () => number;
}

export const OCR_MODEL_CATALOG: readonly OcrModelCatalogEntry[] = [
  { code: "por", label: "Português", nativeName: "Português", hibiCodes: ["por"], approxSizeMb: 1.4, bundled: true },
  { code: "eng", label: "Inglês", nativeName: "English", hibiCodes: ["eng"], approxSizeMb: 3.0, bundled: true },
  { code: "spa", label: "Espanhol", nativeName: "Español", hibiCodes: ["spa"], approxSizeMb: 2.1, bundled: true },
  { code: "fra", label: "Francês", nativeName: "Français", hibiCodes: ["fre", "fra"], approxSizeMb: 0.7, bundled: false },
  { code: "deu", label: "Alemão", nativeName: "Deutsch", hibiCodes: ["ger", "deu"], approxSizeMb: 1.3, bundled: false },
  { code: "ita", label: "Italiano", nativeName: "Italiano", hibiCodes: ["ita"], approxSizeMb: 1.4, bundled: false },
  { code: "jpn", label: "Japonês", nativeName: "日本語", hibiCodes: ["jpn"], approxSizeMb: 2.4, bundled: false },
  { code: "kor", label: "Coreano", nativeName: "한국어", hibiCodes: ["kor"], approxSizeMb: 1.7, bundled: false },
  { code: "chi_sim", label: "Chinês (Simplificado)", nativeName: "简体中文", hibiCodes: ["chs", "chi_sim"], approxSizeMb: 2.4, bundled: false },
  { code: "chi_tra", label: "Chinês (Tradicional)", nativeName: "繁體中文", hibiCodes: ["cht", "chi_tra"], approxSizeMb: 2.3, bundled: false },
  { code: "rus", label: "Russo", nativeName: "Русский", hibiCodes: ["rus"], approxSizeMb: 1.7, bundled: false },
  { code: "ara", label: "Árabe", nativeName: "العربية", hibiCodes: ["ara"], approxSizeMb: 0.7, bundled: false },
  { code: "ukr", label: "Ucraniano", nativeName: "Українська", hibiCodes: ["ukr"], approxSizeMb: 1.6, bundled: false },
  { code: "pol", label: "Polonês", nativeName: "Polski", hibiCodes: ["pol"], approxSizeMb: 1.5, bundled: false },
  { code: "nld", label: "Holandês", nativeName: "Nederlands", hibiCodes: ["dut", "nld"], approxSizeMb: 2.2, bundled: false },
  { code: "tur", label: "Turco", nativeName: "Türkçe", hibiCodes: ["tur"], approxSizeMb: 1.4, bundled: false },
  { code: "vie", label: "Vietnamita", nativeName: "Tiếng Việt", hibiCodes: ["vie"], approxSizeMb: 0.4, bundled: false },
  { code: "hin", label: "Hindi", nativeName: "हिन्दी", hibiCodes: ["hin"], approxSizeMb: 1.0, bundled: false },
  { code: "tha", label: "Tailandês", nativeName: "ไทย", hibiCodes: ["tha"], approxSizeMb: 0.9, bundled: false },
  { code: "heb", label: "Hebraico", nativeName: "עברית", hibiCodes: ["heb"], approxSizeMb: 0.5, bundled: false },
  { code: "ell", label: "Grego", nativeName: "Ελληνικά", hibiCodes: ["gre", "ell"], approxSizeMb: 0.9, bundled: false },
  { code: "ces", label: "Tcheco", nativeName: "Čeština", hibiCodes: ["cze", "ces"], approxSizeMb: 1.7, bundled: false },
  { code: "swe", label: "Sueco", nativeName: "Svenska", hibiCodes: ["swe"], approxSizeMb: 1.7, bundled: false },
  { code: "nor", label: "Norueguês", nativeName: "Norsk", hibiCodes: ["nor"], approxSizeMb: 1.5, bundled: false },
  { code: "dan", label: "Dinamarquês", nativeName: "Dansk", hibiCodes: ["dan"], approxSizeMb: 1.8, bundled: false },
  { code: "fin", label: "Finlandês", nativeName: "Suomi", hibiCodes: ["fin"], approxSizeMb: 2.1, bundled: false },
  { code: "hun", label: "Húngaro", nativeName: "Magyar", hibiCodes: ["hun"], approxSizeMb: 1.8, bundled: false },
  { code: "bul", label: "Búlgaro", nativeName: "Български", hibiCodes: ["bul"], approxSizeMb: 1.2, bundled: false },
  { code: "hrv", label: "Croata", nativeName: "Hrvatski", hibiCodes: ["hrv"], approxSizeMb: 1.4, bundled: false },
];

const SAFE_TESS_CODE_RE = /^[a-z]{2,4}(?:_[a-z]{2,8})?$/;

export function isValidTesseractLangCode(code: string): boolean {
  return SAFE_TESS_CODE_RE.test(code.trim().toLowerCase());
}

export function getCatalogEntry(tessLang: string): OcrModelCatalogEntry | undefined {
  const normalized = tessLang.trim().toLowerCase();
  return OCR_MODEL_CATALOG.find((entry) => entry.code === normalized);
}

export function getCacheKeyForLang(tessLang: string): string {
  return `${HIBI_TESSDATA_CACHE_PATH}/${tessLang}.traineddata`;
}

export function getLegacyCacheKeyForLang(tessLang: string): string {
  return `./${tessLang}.traineddata`;
}

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Validates that a binary payload is a genuine `.traineddata` or `.traineddata.gz`
 * archive and not a truncated response or HTML/JSON error page from a captive portal/CDN.
 */
export function validateTraineddataBytes(bytes: Uint8Array): {
  valid: boolean;
  isGzip: boolean;
  reason?: string;
} {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < MIN_VALID_TRAINEDDATA_BYTES) {
    return {
      valid: false,
      isGzip: false,
      reason: translateNow(
        "ui_errors.ocr_model_too_small",
        { bytes: bytes?.byteLength ?? 0 },
        "Arquivo de modelo muito pequeno ({bytes} bytes)."
      ),
    };
  }

  if (isGzipBytes(bytes)) {
    return { valid: true, isGzip: true };
  }

  // Reject HTML / XML / JSON / plain-text responses disguised as traineddata
  const headLen = Math.min(64, bytes.byteLength);
  let headText = "";
  for (let i = 0; i < headLen; i += 1) {
    headText += String.fromCharCode(bytes[i]);
  }
  const trimmedHead = headText.trimStart().toLowerCase();
  if (
    trimmedHead.startsWith("<!doctype") ||
    trimmedHead.startsWith("<html") ||
    trimmedHead.startsWith("<?xml") ||
    trimmedHead.startsWith("{") ||
    trimmedHead.startsWith("not found")
  ) {
    return {
      valid: false,
      isGzip: false,
      reason: translateNow(
        "ui_errors.ocr_model_invalid_binary",
        undefined,
        "O arquivo recebido não é um modelo binário Tesseract válido."
      ),
    };
  }

  return { valid: true, isGzip: false };
}

/**
 * Extracts a safe Tesseract language code from an imported filename
 * (e.g. `jpn.traineddata.gz` -> `"jpn"`, `chi_sim.traineddata` -> `"chi_sim"`).
 */
export function inferTesseractLangFromFilename(filename: string): string | null {
  const base = filename.split(/[\\/]/).pop()?.trim().toLowerCase() ?? "";
  const match = base.match(/^([a-z]{2,4}(?:_[a-z]{2,8})?)\.traineddata(?:\.gz)?$/);
  if (!match) return null;
  return match[1] ?? null;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export function normalizeSha256Hex(hash: string | null | undefined): string | null {
  if (typeof hash !== "string") return null;
  const trimmed = hash.trim().toLowerCase();
  return SHA256_HEX_RE.test(trimmed) ? trimmed : null;
}

export function resolvePinnedModelSha256(
  tessLang: string,
  manifest?: BundledTesseractManifest | null,
  pinnedChecksums?: Readonly<Record<string, string>>
): string | null {
  const safe = tessLang.trim().toLowerCase();
  return (
    normalizeSha256Hex(pinnedChecksums?.[safe]) ??
    normalizeSha256Hex(manifest?.remoteChecksums?.[safe]) ??
    normalizeSha256Hex(manifest?.models?.[safe]?.sha256) ??
    normalizeSha256Hex(REMOTE_TESSDATA_SHA256[safe])
  );
}

export async function verifyRemoteModelSha256(
  bytes: Uint8Array,
  expectedSha256: string | null,
  computeSha256: (bytes: Uint8Array) => Promise<string | null>
): Promise<{
  ok: boolean;
  integrity: OcrModelIntegrityMode;
  actualSha256: string | null;
  reason?: string;
}> {
  const actualSha = normalizeSha256Hex(await computeSha256(bytes));
  const normalizedExpected = normalizeSha256Hex(expectedSha256);
  if (!normalizedExpected) {
    return {
      ok: true,
      integrity: "magic-bytes-only",
      actualSha256: actualSha,
    };
  }
  if (!actualSha) {
    return {
      ok: false,
      integrity: "sha256-pinned",
      actualSha256: null,
      reason: translateNow(
        "ui_errors.ocr_sha256_compute_failed",
        undefined,
        "Não foi possível calcular SHA-256 para validar a integridade do modelo."
      ),
    };
  }
  if (actualSha !== normalizedExpected) {
    return {
      ok: false,
      integrity: "sha256-pinned",
      actualSha256: actualSha,
      reason: translateNow(
        "ui_errors.ocr_sha256_mismatch",
        {
          expected: normalizedExpected.slice(0, 12),
          actual: actualSha.slice(0, 12),
        },
        "Checksum SHA-256 divergente (esperado {expected}…, recebido {actual}…)."
      ),
    };
  }
  return {
    ok: true,
    integrity: "sha256-pinned",
    actualSha256: actualSha,
  };
}

export function buildRemoteTraineddataUrls(tessLang: string): string[] {
  const safe = tessLang.trim().toLowerCase();
  return [
    `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${safe}/${TESSDATA_MODEL_VERSION}/${safe}.traineddata.gz`,
    `https://unpkg.com/@tesseract.js-data/${safe}/${TESSDATA_MODEL_VERSION}/${safe}.traineddata.gz`,
  ];
}

export function formatModelByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function buildOfflineUnavailableMessage(
  tessLang: string,
  availableOfflineLangs: readonly string[]
): string {
  const entry = getCatalogEntry(tessLang);
  const displayName = entry
    ? getActiveLocaleCode() === "pt-BR"
      ? entry.label
      : entry.nativeName
    : null;
  const display = displayName ? `${displayName} (${tessLang})` : tessLang;
  const readyList =
    availableOfflineLangs.length > 0
      ? availableOfflineLangs.join(", ")
      : BUNDLED_TESSERACT_LANGS.join(", ");
  return translateNow(
    "ui_errors.ocr_offline_unavailable",
    { display, readyList, lang: tessLang },
    'O modelo OCR "{display}" ainda não está salvo offline e não há conexão de rede no momento. Idiomas prontos offline agora: {readyList}. Conecte-se uma vez para baixar em Modelos Offline ou importe um arquivo "{lang}.traineddata(.gz)" local.'
  );
}

/* -------------------------------------------------------------------------- */
/*  IndexedDB KV Store (shared 1:1 with tesseract.js idb-keyval store)        */
/* -------------------------------------------------------------------------- */

function openTesseractIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(
        new Error(
          translateNow(
            "ui_errors.ocr_idb_unavailable",
            undefined,
            "IndexedDB indisponível neste ambiente."
          )
        )
      );
      return;
    }
    const req = indexedDB.open(IDB_DB_NAME);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
        db.createObjectStore(IDB_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(
        req.error ??
          new Error(
            translateNow(
              "ui_errors.ocr_idb_open_failed",
              undefined,
              "Falha ao abrir cache IndexedDB de OCR."
            )
          )
      );
  });
}

function createBrowserIdbKvStore(): OcrKvStore {
  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      const db = await openTesseractIdb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_NAME, "readonly");
        const store = tx.objectStore(IDB_STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result as T | undefined);
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => db.close();
        tx.onabort = () => db.close();
      });
    },
    async set(key: string, value: unknown): Promise<void> {
      const db = await openTesseractIdb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_NAME, "readwrite");
        const store = tx.objectStore(IDB_STORE_NAME);
        store.put(value, key);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
        tx.onabort = () => {
          db.close();
          reject(
            tx.error ??
              new Error(
                translateNow(
                  "ui_errors.ocr_idb_tx_aborted",
                  undefined,
                  "Transação IndexedDB abortada."
                )
              )
          );
        };
      });
    },
    async del(key: string): Promise<void> {
      const db = await openTesseractIdb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_NAME, "readwrite");
        const store = tx.objectStore(IDB_STORE_NAME);
        store.delete(key);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
        tx.onabort = () => {
          db.close();
          reject(
            tx.error ??
              new Error(
                translateNow(
                  "ui_errors.ocr_idb_tx_aborted",
                  undefined,
                  "Transação IndexedDB abortada."
                )
              )
          );
        };
      });
    },
    async keys(): Promise<string[]> {
      const db = await openTesseractIdb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_NAME, "readonly");
        const store = tx.objectStore(IDB_STORE_NAME);
        const req = store.getAllKeys();
        req.onsuccess = () => resolve(req.result.map((k) => String(k)));
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => db.close();
        tx.onabort = () => db.close();
      });
    },
  };
}

/** Creates an in-memory KV store for deterministic unit tests and fallback environments. */
export function createMemoryOcrKvStore(): OcrKvStore {
  const map = new Map<string, unknown>();
  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return map.get(key) as T | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      map.set(key, value);
    },
    async del(key: string): Promise<void> {
      map.delete(key);
    },
    async keys(): Promise<string[]> {
      return Array.from(map.keys());
    },
  };
}

const fallbackMemoryStore = createMemoryOcrKvStore();

function resolveKvStore(deps?: OcrModelStoreDeps): OcrKvStore {
  if (deps?.kv) return deps.kv;
  if (typeof indexedDB !== "undefined") return createBrowserIdbKvStore();
  return fallbackMemoryStore;
}

function resolveFetch(deps?: OcrModelStoreDeps): typeof fetch {
  return deps?.fetchImpl ?? globalThis.fetch.bind(globalThis);
}

function resolveIsOnline(deps?: OcrModelStoreDeps): boolean {
  if (deps?.isOnline) return deps.isOnline();
  if (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean") {
    return navigator.onLine;
  }
  return true;
}

async function defaultDecompressGzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (!isGzipBytes(bytes)) return bytes;
  if (typeof DecompressionStream === "undefined") {
    // tesseract.js worker natively detects gzip magic bytes and gunzips via zlibjs fallback
    return bytes;
  }
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const writePromise = writer.write(copy).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
  } catch {
    return bytes;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function defaultSha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest("SHA-256", copy);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

let cachedManifest: BundledTesseractManifest | null = null;
let persistenceRequested = false;

export function resetOcrModelStoreCacheForTests(): void {
  cachedManifest = null;
}

/** Requests persistent browser storage so OS/browser eviction won't drop cached OCR models. */
export async function requestPersistentOcrStorage(): Promise<boolean> {
  if (persistenceRequested) return true;
  persistenceRequested = true;
  if (typeof navigator === "undefined" || !navigator.storage?.persist) {
    return false;
  }
  try {
    const already = await navigator.storage.persisted?.();
    if (already) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function loadBundledTesseractManifest(
  deps?: OcrModelStoreDeps
): Promise<BundledTesseractManifest | null> {
  if (!deps?.fetchImpl && cachedManifest) {
    return cachedManifest;
  }
  const fetchFn = resolveFetch(deps);
  try {
    const resp = await fetchFn(TESSERACT_ASSET_PATHS.manifestPath, { cache: "no-cache" });
    if (!resp.ok) return null;
    const raw = (await resp.json()) as unknown;
    if (!raw || typeof raw !== "object") return null;
    const parsed = raw as BundledTesseractManifest;
    if (!Array.isArray(parsed.bundledLanguages)) return null;
    if (!deps?.fetchImpl) {
      cachedManifest = parsed;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function readMetaMap(kv: OcrKvStore): Promise<Record<string, OcrModelMetaRecord>> {
  try {
    const raw = await kv.get<Record<string, OcrModelMetaRecord>>(META_STORE_KEY);
    if (raw && typeof raw === "object") return { ...raw };
  } catch {
    // Ignore corrupt metadata; rebuilt lazily
  }
  return {};
}

async function writeMetaRecord(kv: OcrKvStore, record: OcrModelMetaRecord): Promise<void> {
  const map = await readMetaMap(kv);
  map[record.code] = record;
  await kv.set(META_STORE_KEY, map);
}

async function deleteMetaRecord(kv: OcrKvStore, code: string): Promise<void> {
  const map = await readMetaMap(kv);
  if (code in map) {
    delete map[code];
    await kv.set(META_STORE_KEY, map);
  }
}

async function readResponseWithProgress(
  resp: Response,
  tessLang: string,
  stage: "bundled" | "downloading",
  onProgress?: (event: OcrModelProgressEvent) => void
): Promise<Uint8Array> {
  const totalHeader = Number(resp.headers.get("content-length") ?? "0");
  const totalBytes = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : undefined;

  if (!resp.body) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    onProgress?.({
      tessLang,
      stage,
      progress: 0.75,
      loadedBytes: buf.byteLength,
      totalBytes: totalBytes ?? buf.byteLength,
      label:
        stage === "bundled"
          ? translateNow(
              "ui_errors.ocr_progress_loading_bundled",
              { lang: tessLang },
              'Carregando modelo embutido "{lang}" (offline)...'
            )
          : translateNow(
              "ui_errors.ocr_progress_downloading_done",
              { lang: tessLang },
              'Baixando modelo OCR "{lang}" (100%)...'
            ),
    });
    return buf;
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      const ratio = totalBytes ? Math.min(0.75, (loaded / totalBytes) * 0.75) : 0.35;
      const pct = totalBytes ? Math.min(100, Math.round((loaded / totalBytes) * 100)) : 0;
      onProgress?.({
        tessLang,
        stage,
        progress: ratio,
        loadedBytes: loaded,
        totalBytes,
        label:
          stage === "bundled"
            ? translateNow(
                "ui_errors.ocr_progress_loading_bundled",
                { lang: tessLang },
                'Carregando modelo embutido "{lang}" (offline)...'
              )
            : totalBytes
              ? translateNow(
                  "ui_errors.ocr_progress_downloading_pct",
                  { lang: tessLang, pct, size: formatModelByteSize(loaded) },
                  'Baixando modelo OCR "{lang}" ({pct}% · {size})...'
                )
              : translateNow(
                  "ui_errors.ocr_progress_downloading_size",
                  { lang: tessLang, size: formatModelByteSize(loaded) },
                  'Baixando modelo OCR "{lang}" ({size})...'
                ),
      });
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const inflightEnsure = new Map<string, Promise<OcrModelEnsureResult>>();

let defaultRequirePinnedSha256Reader: (() => boolean) | null = null;

/**
 * Typed error raised when strict SHA-256 pinning blocks an unpinned remote model download.
 * Enables upstream OCR engines to surface the localized message verbatim without re-wrapping.
 */
export class OcrStrictPinError extends Error {
  readonly code = "OCR_STRICT_PIN_BLOCKED" as const;
  readonly tessLang: string;

  constructor(tessLang: string, message: string) {
    super(message);
    this.name = "OcrStrictPinError";
    this.tessLang = tessLang;
  }
}

/**
 * Registers a lazy policy reader (e.g. bound to Zustand `options.Ocr.RequirePinnedSha256`)
 * so all OCR callers honor the user's strict SHA-256 pinning preference by default without
 * coupling `ocrModelStore` directly to UI state.
 */
export function registerDefaultRequirePinnedSha256(reader: (() => boolean) | null): void {
  defaultRequirePinnedSha256Reader = reader;
}

/** Returns the active default strict SHA-256 pinning policy (false when unregistered). */
export function getDefaultRequirePinnedSha256(): boolean {
  try {
    return Boolean(defaultRequirePinnedSha256Reader?.());
  } catch {
    return false;
  }
}

/**
 * Ensures a Tesseract language model is stored in the local IndexedDB cache so
 * `tesseract.js` runs with 0 network calls inside the Web Worker.
 *
 * Resolution order:
 * 1. Existing IndexedDB entry (`hibi-tessdata/<lang>.traineddata` or legacy `./<lang>.traineddata`)
 * 2. Pre-bundled local app asset (`/tesseract/tessdata/<lang>.traineddata.gz`) — works 100% offline!
 * 3. Multi-mirror CDN download (`cdn.jsdelivr.net` -> `unpkg.com`) when online, persisted to IndexedDB.
 */
export async function ensureOcrModelReady(
  tessLang: string,
  opts?: {
    onProgress?: (event: OcrModelProgressEvent) => void;
    signal?: AbortSignal;
    forceRedownload?: boolean;
    requirePinnedSha256?: boolean;
    deps?: OcrModelStoreDeps;
  }
): Promise<OcrModelEnsureResult> {
  const lang = tessLang.trim().toLowerCase();
  if (!isValidTesseractLangCode(lang)) {
    throw new Error(
      translateNow(
        "ui_errors.ocr_invalid_lang_code",
        { lang: tessLang },
        'Código de idioma OCR inválido: "{lang}".'
      )
    );
  }

  const requirePinnedSha256 = opts?.requirePinnedSha256 ?? getDefaultRequirePinnedSha256();

  // Deduplicate concurrent requests for the same language when using default browser store
  const useDedup = !opts?.deps && !opts?.forceRedownload && !requirePinnedSha256 && !opts?.signal;
  if (useDedup) {
    const existing = inflightEnsure.get(lang);
    if (existing) return existing;
  }

  const run = async (): Promise<OcrModelEnsureResult> => {
    const kv = resolveKvStore(opts?.deps);
    const fetchFn = resolveFetch(opts?.deps);
    const decompress = opts?.deps?.decompressGzip ?? defaultDecompressGzip;
    const computeSha256 = opts?.deps?.sha256Hex ?? defaultSha256Hex;
    const now = opts?.deps?.now ?? Date.now;
    const cacheKey = getCacheKeyForLang(lang);
    const legacyKey = getLegacyCacheKeyForLang(lang);

    opts?.onProgress?.({
      tessLang: lang,
      stage: "checking",
      progress: 0.04,
      label: translateNow(
        "ui_errors.ocr_progress_checking_cache",
        { lang },
        'Verificando cache offline de "{lang}"...'
      ),
    });

    // Tier 1: Local IndexedDB cache hit (instant, 0 network)
    if (!opts?.forceRedownload) {
      try {
        const cached = await kv.get<Uint8Array>(cacheKey);
        if (cached instanceof Uint8Array && cached.byteLength >= MIN_VALID_TRAINEDDATA_BYTES) {
          const metaMap = await readMetaMap(kv);
          const meta = metaMap[lang];
          const source = meta?.source ?? "cached";
          opts?.onProgress?.({
            tessLang: lang,
            stage: "ready",
            progress: 1,
            label: translateNow(
              "ui_errors.ocr_progress_ready_cache",
              { lang },
              'Modelo "{lang}" pronto no cache offline.'
            ),
          });
          return {
            tessLang: lang,
            source,
            sizeBytes: cached.byteLength,
            fromCache: true,
            integrity: meta?.integrity,
            sha256: meta?.sha256 ?? null,
          };
        }

        // Migrate any existing tesseract.js default `./<lang>.traineddata` cache entry
        const legacy = await kv.get<Uint8Array>(legacyKey);
        if (legacy instanceof Uint8Array && legacy.byteLength >= MIN_VALID_TRAINEDDATA_BYTES) {
          await kv.set(cacheKey, legacy);
          await writeMetaRecord(kv, {
            code: lang,
            source: "cached",
            sizeBytes: legacy.byteLength,
            cachedAt: now(),
            version: TESSDATA_MODEL_VERSION,
            integrity: "magic-bytes-only",
            sha256: null,
          });
          opts?.onProgress?.({
            tessLang: lang,
            stage: "ready",
            progress: 1,
            label: translateNow(
              "ui_errors.ocr_progress_ready_cache",
              { lang },
              'Modelo "{lang}" pronto no cache offline.'
            ),
          });
          return {
            tessLang: lang,
            source: "cached",
            sizeBytes: legacy.byteLength,
            fromCache: true,
            integrity: "magic-bytes-only",
            sha256: null,
          };
        }
      } catch {
        // Proceed to bundled / download tiers if IndexedDB read failed
      }
    }

    // Tier 2: Pre-bundled same-origin app asset (`/tesseract/tessdata/<lang>.traineddata.gz`)
    const manifest = await loadBundledTesseractManifest(opts?.deps);
    const bundledInfo = manifest?.models?.[lang];
    const isKnownBundled =
      Boolean(bundledInfo) ||
      (BUNDLED_TESSERACT_LANGS as readonly string[]).includes(lang);

    if (isKnownBundled && !opts?.forceRedownload) {
      const localUrl = `${TESSERACT_ASSET_PATHS.tessdataPath}/${bundledInfo?.file ?? `${lang}.traineddata.gz`}`;
      try {
        opts?.onProgress?.({
          tessLang: lang,
          stage: "bundled",
          progress: 0.15,
          label: translateNow(
            "ui_errors.ocr_progress_loading_bundled",
            { lang },
            'Carregando modelo embutido "{lang}" (offline)...'
          ),
        });
        const resp = await fetchFn(localUrl, { signal: opts?.signal });
        if (resp.ok) {
          const rawBytes = await readResponseWithProgress(resp, lang, "bundled", opts?.onProgress);
          const check = validateTraineddataBytes(rawBytes);
          if (check.valid) {
            const expectedBundledSha = check.isGzip
              ? resolvePinnedModelSha256(lang, manifest, opts?.deps?.pinnedChecksums)
              : null;
            const verification = await verifyRemoteModelSha256(
              rawBytes,
              expectedBundledSha,
              computeSha256
            );
            if (!verification.ok) {
              throw new Error(
                translateNow(
                  "ui_errors.ocr_bundled_sha256_mismatch",
                  {
                    lang,
                    reason:
                      verification.reason ??
                      translateNow("ui_errors.ocr_invalid_generic", undefined, "inválido"),
                  },
                  'Checksum SHA-256 divergente no modelo embutido "{lang}" ({reason}).'
                )
              );
            }
            opts?.onProgress?.({
              tessLang: lang,
              stage: "decompressing",
              progress: 0.82,
              label: translateNow(
                "ui_errors.ocr_progress_preparing_local",
                { lang },
                'Preparando modelo local "{lang}"...'
              ),
            });
            const prepared = check.isGzip ? await decompress(rawBytes) : rawBytes;
            opts?.onProgress?.({
              tessLang: lang,
              stage: "caching",
              progress: 0.92,
              label: translateNow(
                "ui_errors.ocr_progress_saving_vault",
                { lang },
                'Salvando "{lang}" no cofre offline...'
              ),
            });
            await kv.set(cacheKey, prepared);
            await writeMetaRecord(kv, {
              code: lang,
              source: "bundled",
              sizeBytes: prepared.byteLength,
              cachedAt: now(),
              version: bundledInfo?.version ?? TESSDATA_MODEL_VERSION,
              integrity: verification.integrity,
              sha256: verification.actualSha256,
            });
            void requestPersistentOcrStorage();
            opts?.onProgress?.({
              tessLang: lang,
              stage: "ready",
              progress: 1,
              label: translateNow(
                "ui_errors.ocr_progress_bundled_ready",
                { lang },
                'Modelo embutido "{lang}" pronto (offline).'
              ),
            });
            return {
              tessLang: lang,
              source: "bundled",
              sizeBytes: prepared.byteLength,
              fromCache: false,
              integrity: verification.integrity,
              sha256: verification.actualSha256,
            };
          }
        }
      } catch (bundledErr) {
        if (opts?.signal?.aborted) {
          throw bundledErr;
        }
        // If same-origin asset is missing in a custom build, fall through to remote mirrors when online
      }
    }

    // Tier 3: Remote multi-mirror CDN download (only for non-bundled languages not yet cached)
    if (!resolveIsOnline(opts?.deps)) {
      const statuses = await listOcrModelStatuses(opts?.deps);
      const readyLangs = statuses.filter((s) => s.readyOffline).map((s) => s.code);
      throw new Error(buildOfflineUnavailableMessage(lang, readyLangs));
    }

    const expectedRemoteSha = resolvePinnedModelSha256(
      lang,
      manifest,
      opts?.deps?.pinnedChecksums
    );
    if (requirePinnedSha256 && !expectedRemoteSha) {
      throw new OcrStrictPinError(
        lang,
        translateNow(
          "ui_errors.ocr_strict_pin_blocked",
          { lang },
          'Download remoto bloqueado para "{lang}": modo estrito exige checksum SHA-256 pinado.'
        )
      );
    }

    const mirrors = buildRemoteTraineddataUrls(lang);
    let lastError: unknown = null;

    for (const url of mirrors) {
      try {
        opts?.onProgress?.({
          tessLang: lang,
          stage: "downloading",
          progress: 0.1,
          label: translateNow(
            "ui_errors.ocr_progress_downloading_offline",
            { lang },
            'Baixando modelo OCR "{lang}" para uso offline...'
          ),
        });
        const resp = await fetchFn(url, { signal: opts?.signal });
        if (!resp.ok) {
          throw new Error(
            translateNow(
              "ui_errors.ocr_http_download_failed",
              { status: resp.status, lang },
              "HTTP {status} ao baixar {lang}.traineddata.gz"
            )
          );
        }
        const rawBytes = await readResponseWithProgress(resp, lang, "downloading", opts?.onProgress);
        const check = validateTraineddataBytes(rawBytes);
        if (!check.valid) {
          throw new Error(
            check.reason ??
              translateNow("ui_errors.ocr_model_invalid_named", { lang }, 'Modelo "{lang}" inválido.')
          );
        }

        const verification = await verifyRemoteModelSha256(
          rawBytes,
          expectedRemoteSha,
          computeSha256
        );
        if (!verification.ok) {
          throw new Error(
            verification.reason ??
              translateNow(
                "ui_errors.ocr_remote_sha256_invalid",
                { lang },
                'Checksum SHA-256 inválido para o modelo remoto "{lang}".'
              )
          );
        }

        opts?.onProgress?.({
          tessLang: lang,
          stage: "decompressing",
          progress: 0.82,
          label: translateNow(
            "ui_errors.ocr_progress_decompressing",
            { lang },
            'Descompactando modelo "{lang}"...'
          ),
        });
        const prepared = check.isGzip ? await decompress(rawBytes) : rawBytes;

        opts?.onProgress?.({
          tessLang: lang,
          stage: "caching",
          progress: 0.92,
          label: translateNow(
            "ui_errors.ocr_progress_saving_cache",
            { lang },
            'Salvando "{lang}" no cache offline...'
          ),
        });
        await kv.set(cacheKey, prepared);
        await writeMetaRecord(kv, {
          code: lang,
          source: "downloaded",
          sizeBytes: prepared.byteLength,
          cachedAt: now(),
          version: TESSDATA_MODEL_VERSION,
          integrity: verification.integrity,
          sha256: verification.actualSha256,
        });
        void requestPersistentOcrStorage();

        opts?.onProgress?.({
          tessLang: lang,
          stage: "ready",
          progress: 1,
          label: translateNow(
            "ui_errors.ocr_progress_saved_offline",
            { lang },
            'Modelo "{lang}" salvo para uso offline.'
          ),
        });

        return {
          tessLang: lang,
          source: "downloaded",
          sizeBytes: prepared.byteLength,
          fromCache: false,
          integrity: verification.integrity,
          sha256: verification.actualSha256,
        };
      } catch (err) {
        if (opts?.signal?.aborted) {
          throw new Error(
            translateNow(
              "ui_errors.ocr_download_aborted",
              { lang },
              'Download do modelo "{lang}" cancelado.'
            )
          );
        }
        lastError = err;
      }
    }

    const statuses = await listOcrModelStatuses(opts?.deps);
    const readyLangs = statuses.filter((s) => s.readyOffline).map((s) => s.code);
    const detail = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(
      translateNow(
        "ui_errors.ocr_download_all_mirrors_failed",
        { lang, detail, readyList: readyLangs.join(", ") || "eng, por, spa" },
        'Não foi possível baixar o modelo OCR "{lang}" ({detail}). Idiomas prontos offline agora: {readyList}.'
      )
    );
  };

  const promise = run();
  if (useDedup) {
    inflightEnsure.set(lang, promise);
    void promise.finally(() => {
      if (inflightEnsure.get(lang) === promise) {
        inflightEnsure.delete(lang);
      }
    });
  }
  return promise;
}

/** Downloads and persists an OCR language model for permanent offline use. */
export async function downloadOcrModel(
  tessLang: string,
  opts?: {
    onProgress?: (event: OcrModelProgressEvent) => void;
    signal?: AbortSignal;
    requirePinnedSha256?: boolean;
    deps?: OcrModelStoreDeps;
  }
): Promise<OcrModelEnsureResult> {
  return ensureOcrModelReady(tessLang, {
    onProgress: opts?.onProgress,
    signal: opts?.signal,
    requirePinnedSha256: opts?.requirePinnedSha256,
    deps: opts?.deps,
  });
}

/**
 * Imports a user-supplied `.traineddata` or `.traineddata.gz` binary payload
 * into the local offline vault for 100% air-gapped environments.
 */
export async function importTraineddataBytes(
  rawBytes: Uint8Array,
  tessLang: string,
  deps?: OcrModelStoreDeps
): Promise<OcrModelEnsureResult> {
  const lang = tessLang.trim().toLowerCase();
  if (!isValidTesseractLangCode(lang)) {
    throw new Error(
      translateNow(
        "ui_errors.ocr_invalid_lang_code",
        { lang: tessLang },
        'Código de idioma OCR inválido: "{lang}".'
      )
    );
  }
  const check = validateTraineddataBytes(rawBytes);
  if (!check.valid) {
    throw new Error(
      check.reason ??
        translateNow(
          "ui_errors.ocr_invalid_traineddata_file",
          undefined,
          "Arquivo .traineddata inválido."
        )
    );
  }
  const decompress = deps?.decompressGzip ?? defaultDecompressGzip;
  const computeSha256 = deps?.sha256Hex ?? defaultSha256Hex;
  const actualSha = normalizeSha256Hex(await computeSha256(rawBytes));
  const prepared = check.isGzip ? await decompress(rawBytes) : rawBytes;
  const kv = resolveKvStore(deps);
  const now = deps?.now ?? Date.now;

  await kv.set(getCacheKeyForLang(lang), prepared);
  await writeMetaRecord(kv, {
    code: lang,
    source: "imported",
    sizeBytes: prepared.byteLength,
    cachedAt: now(),
    version: "local-import",
    integrity: "local-import",
    sha256: actualSha,
  });
  void requestPersistentOcrStorage();

  return {
    tessLang: lang,
    source: "imported",
    sizeBytes: prepared.byteLength,
    fromCache: false,
    integrity: "local-import",
    sha256: actualSha,
  };
}

/** Imports a browser `File` (`.traineddata` or `.traineddata.gz`) into the offline vault. */
export async function importTraineddataFile(
  file: File,
  overrideLang?: string,
  deps?: OcrModelStoreDeps
): Promise<OcrModelEnsureResult> {
  const detected = overrideLang?.trim().toLowerCase() || inferTesseractLangFromFilename(file.name);
  if (!detected) {
    throw new Error(
      translateNow(
        "ui_errors.ocr_filename_lang_unknown",
        { fileName: file.name },
        'Não foi possível identificar o idioma pelo nome "{fileName}". Renomeie como "<codigo>.traineddata" ou "<codigo>.traineddata.gz" (ex: jpn.traineddata.gz).'
      )
    );
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return importTraineddataBytes(bytes, detected, deps);
}

/** Deletes a cached language model from IndexedDB (bundled languages remain available from local app assets). */
export async function removeCachedOcrModel(
  tessLang: string,
  deps?: OcrModelStoreDeps
): Promise<void> {
  const lang = tessLang.trim().toLowerCase();
  if (!isValidTesseractLangCode(lang)) return;
  const kv = resolveKvStore(deps);
  await kv.del(getCacheKeyForLang(lang));
  await kv.del(getLegacyCacheKeyForLang(lang));
  await deleteMetaRecord(kv, lang);
}

/** Lists offline readiness status for every supported OCR language + any custom imported languages. */
export async function listOcrModelStatuses(deps?: OcrModelStoreDeps): Promise<OcrModelStatus[]> {
  const kv = resolveKvStore(deps);
  const [manifest, keys, metaMap] = await Promise.all([
    loadBundledTesseractManifest(deps),
    kv.keys().catch(() => [] as string[]),
    readMetaMap(kv),
  ]);

  const bundledSet = new Set<string>(
    manifest?.bundledLanguages ?? [...BUNDLED_TESSERACT_LANGS]
  );

  const cachedCodes = new Set<string>();
  const hibiPrefix = `${HIBI_TESSDATA_CACHE_PATH}/`;
  for (const key of keys) {
    if (key.startsWith(hibiPrefix) && key.endsWith(".traineddata")) {
      const code = key.slice(hibiPrefix.length, -".traineddata".length);
      if (isValidTesseractLangCode(code)) cachedCodes.add(code);
    } else if (key.startsWith("./") && key.endsWith(".traineddata")) {
      const code = key.slice(2, -".traineddata".length);
      if (isValidTesseractLangCode(code)) cachedCodes.add(code);
    }
  }

  const seen = new Set<string>();
  const results: OcrModelStatus[] = [];

  for (const entry of OCR_MODEL_CATALOG) {
    seen.add(entry.code);
    const bundled = bundledSet.has(entry.code);
    const cached = cachedCodes.has(entry.code);
    const meta = metaMap[entry.code];
    const manifestModel = manifest?.models?.[entry.code];
    const source: OcrModelStatus["source"] = cached
      ? (meta?.source ?? (bundled ? "bundled" : "cached"))
      : bundled
        ? "bundled"
        : "remote";

    const pinnedSha256 = resolvePinnedModelSha256(entry.code, manifest, deps?.pinnedChecksums);
    results.push({
      code: entry.code,
      label: entry.label,
      nativeName: entry.nativeName,
      approxSizeMb: entry.approxSizeMb,
      bundled,
      cached,
      readyOffline: bundled || cached,
      source,
      sizeBytes: meta?.sizeBytes ?? manifestModel?.gzipBytes ?? null,
      cachedAt: meta?.cachedAt ?? null,
      integrity: meta?.integrity ?? (bundled ? "sha256-pinned" : null),
      sha256: meta?.sha256 ?? manifestModel?.sha256 ?? null,
      pinnedSha256,
    });
  }

  // Include any custom air-gapped imported language codes not in the default catalog
  for (const code of cachedCodes) {
    if (seen.has(code)) continue;
    const meta = metaMap[code];
    results.push({
      code,
      label: code.toUpperCase(),
      nativeName: code,
      approxSizeMb: meta ? Math.round((meta.sizeBytes / (1024 * 1024)) * 10) / 10 : 1.5,
      bundled: false,
      cached: true,
      readyOffline: true,
      source: meta?.source ?? "imported",
      sizeBytes: meta?.sizeBytes ?? null,
      cachedAt: meta?.cachedAt ?? null,
      integrity: meta?.integrity ?? "local-import",
      sha256: meta?.sha256 ?? null,
      pinnedSha256: resolvePinnedModelSha256(code, manifest, deps?.pinnedChecksums),
    });
  }

  return results;
}

/**
 * Quietly pre-warms bundled or configured language models during browser idle time
 * so the first OCR invocation hits IndexedDB instantaneously without even gunzip latency.
 */
export function prefetchOcrLanguagesInBackground(tessLangs: readonly string[]): void {
  if (typeof window === "undefined") return;
  const unique = Array.from(
    new Set(tessLangs.map((l) => l.trim().toLowerCase()).filter(isValidTesseractLangCode))
  );
  if (unique.length === 0) return;

  const start = () => {
    void (async () => {
      for (const lang of unique) {
        // Only auto-prefetch bundled languages when offline; allow configured language prefetch when online
        const isBundled = (BUNDLED_TESSERACT_LANGS as readonly string[]).includes(lang);
        if (!isBundled && typeof navigator !== "undefined" && navigator.onLine === false) {
          continue;
        }
        try {
          await ensureOcrModelReady(lang);
        } catch {
          // Background warm-up is best-effort and never throws to the user
        }
      }
    })();
  };

  if ("requestIdleCallback" in window && typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(start, { timeout: 4000 });
  } else {
    window.setTimeout(start, 1500);
  }
}
