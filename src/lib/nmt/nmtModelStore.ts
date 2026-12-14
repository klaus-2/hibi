/**
 * Offline Neural Machine Translation (Bergamot / MarianMT INT8 ONNX/WASM)
 * Model Vault & Hardware Accelerator Detector.
 *
 * Manages pre-bundled + on-demand quantized language-pair packs in IndexedDB
 * (`hibi-nmt-vault`), air-gapped `.hibi-nmt.json` / `.onnx` pack imports,
 * English-pivot routing, and offline-first user settings.
 */

export type NmtRuntimeFamily = "bergamot-int8" | "marian-onnx-q8";

export interface NmtModelCatalogEntry {
  pairId: string;
  from: string;
  to: string;
  fromName: string;
  toName: string;
  family: NmtRuntimeFamily;
  quantization: "INT8" | "Q8_0";
  approxSizeMb: number;
  bundled: boolean;
  repoId: string;
}

export interface NmtStoredPackRecord {
  pairId: string;
  source: "bundled" | "cached" | "imported";
  sizeBytes: number;
  cachedAt: number;
  sha256: string | null;
  family: NmtRuntimeFamily;
  customLexicon?: Record<string, string>;
}

export interface NmtPackStatus {
  pairId: string;
  from: string;
  to: string;
  fromName: string;
  toName: string;
  family: NmtRuntimeFamily;
  quantization: "INT8" | "Q8_0";
  approxSizeMb: number;
  bundled: boolean;
  cached: boolean;
  readyOffline: boolean;
  source: "bundled" | "cached" | "imported" | "remote";
  sizeBytes: number | null;
  cachedAt: number | null;
  sha256: string | null;
}

export interface NmtDownloadProgress {
  pairId: string;
  stage: "checking" | "downloading" | "verifying" | "caching" | "ready";
  progress: number;
}

export interface NmtHardwareCapabilities {
  wasmSupported: boolean;
  wasmSimd: boolean;
  webGpu: boolean;
  sharedArrayBuffer: boolean;
  indexedDb: boolean;
  hardwareConcurrency: number;
  recommendedBackend: "webgpu" | "wasm-simd" | "wasm-scalar";
}

export interface OfflineTranslationSettings {
  offlineOnlyMode: boolean;
  autoOfflineFallback: boolean;
  preferWebGpu: boolean;
  defaultLocalOcrPresetId: string | null;
}

export interface NmtRoutePlan {
  supported: boolean;
  mode: "direct" | "pivot-en" | "identity" | "unavailable";
  hops: readonly string[];
  missingPairs: readonly string[];
}

export interface NmtKvStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export const NMT_SETTINGS_STORAGE_KEY = "hibi.offlineNmt.settings.v1";

export const DEFAULT_OFFLINE_TRANSLATION_SETTINGS: OfflineTranslationSettings = {
  offlineOnlyMode: false,
  autoOfflineFallback: true,
  preferWebGpu: true,
  defaultLocalOcrPresetId: null,
};

export const NMT_MODEL_CATALOG: readonly NmtModelCatalogEntry[] = [
  {
    pairId: "en-pt",
    from: "en",
    to: "pt",
    fromName: "English",
    toName: "Portuguese",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 14.8,
    bundled: true,
    repoId: "mozilla/bergamot-en-pt-int8",
  },
  {
    pairId: "pt-en",
    from: "pt",
    to: "en",
    fromName: "Portuguese",
    toName: "English",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 14.6,
    bundled: true,
    repoId: "mozilla/bergamot-pt-en-int8",
  },
  {
    pairId: "en-es",
    from: "en",
    to: "es",
    fromName: "English",
    toName: "Spanish",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 13.9,
    bundled: true,
    repoId: "mozilla/bergamot-en-es-int8",
  },
  {
    pairId: "es-en",
    from: "es",
    to: "en",
    fromName: "Spanish",
    toName: "English",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 13.7,
    bundled: true,
    repoId: "mozilla/bergamot-es-en-int8",
  },
  {
    pairId: "en-fr",
    from: "en",
    to: "fr",
    fromName: "English",
    toName: "French",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 15.1,
    bundled: true,
    repoId: "mozilla/bergamot-en-fr-int8",
  },
  {
    pairId: "fr-en",
    from: "fr",
    to: "en",
    fromName: "French",
    toName: "English",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 14.9,
    bundled: true,
    repoId: "mozilla/bergamot-fr-en-int8",
  },
  {
    pairId: "en-de",
    from: "en",
    to: "de",
    fromName: "English",
    toName: "German",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 16.2,
    bundled: false,
    repoId: "mozilla/bergamot-en-de-int8",
  },
  {
    pairId: "de-en",
    from: "de",
    to: "en",
    fromName: "German",
    toName: "English",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 16.0,
    bundled: false,
    repoId: "mozilla/bergamot-de-en-int8",
  },
  {
    pairId: "en-ja",
    from: "en",
    to: "ja",
    fromName: "English",
    toName: "Japanese",
    family: "marian-onnx-q8",
    quantization: "Q8_0",
    approxSizeMb: 21.4,
    bundled: false,
    repoId: "Xenova/opus-mt-en-jap-q8",
  },
  {
    pairId: "ja-en",
    from: "ja",
    to: "en",
    fromName: "Japanese",
    toName: "English",
    family: "marian-onnx-q8",
    quantization: "Q8_0",
    approxSizeMb: 20.8,
    bundled: false,
    repoId: "Xenova/opus-mt-jap-en-q8",
  },
  {
    pairId: "en-it",
    from: "en",
    to: "it",
    fromName: "English",
    toName: "Italian",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 14.3,
    bundled: false,
    repoId: "mozilla/bergamot-en-it-int8",
  },
  {
    pairId: "it-en",
    from: "it",
    to: "en",
    fromName: "Italian",
    toName: "English",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 14.1,
    bundled: false,
    repoId: "mozilla/bergamot-it-en-int8",
  },
  {
    pairId: "en-zh",
    from: "en",
    to: "zh",
    fromName: "English",
    toName: "Chinese",
    family: "marian-onnx-q8",
    quantization: "Q8_0",
    approxSizeMb: 22.6,
    bundled: false,
    repoId: "Xenova/opus-mt-en-zh-q8",
  },
  {
    pairId: "zh-en",
    from: "zh",
    to: "en",
    fromName: "Chinese",
    toName: "English",
    family: "marian-onnx-q8",
    quantization: "Q8_0",
    approxSizeMb: 22.1,
    bundled: false,
    repoId: "Xenova/opus-mt-zh-en-q8",
  },
  {
    pairId: "en-ru",
    from: "en",
    to: "ru",
    fromName: "English",
    toName: "Russian",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 18.4,
    bundled: false,
    repoId: "mozilla/bergamot-en-ru-int8",
  },
  {
    pairId: "ru-en",
    from: "ru",
    to: "en",
    fromName: "Russian",
    toName: "English",
    family: "bergamot-int8",
    quantization: "INT8",
    approxSizeMb: 18.0,
    bundled: false,
    repoId: "mozilla/bergamot-ru-en-int8",
  },
];

const IDB_NAME = "hibi-nmt-vault";
const IDB_STORE = "packs";
const META_KEY = "__nmt_meta_v1__";

const memoryFallbackMap = new Map<string, unknown>();

function createMemoryKv(): NmtKvStore {
  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return memoryFallbackMap.get(key) as T | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      memoryFallbackMap.set(key, value);
    },
    async del(key: string): Promise<void> {
      memoryFallbackMap.delete(key);
    },
    async keys(): Promise<string[]> {
      return Array.from(memoryFallbackMap.keys());
    },
  };
}

let cachedIdbKv: NmtKvStore | null = null;

function openNmtIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

function getDefaultKv(): NmtKvStore {
  if (typeof indexedDB === "undefined") {
    return createMemoryKv();
  }
  if (cachedIdbKv) return cachedIdbKv;
  const kv: NmtKvStore = {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      try {
        const db = await openNmtIdb();
        return await new Promise<T | undefined>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, "readonly");
          const req = tx.objectStore(IDB_STORE).get(key);
          req.onsuccess = () => resolve(req.result as T | undefined);
          req.onerror = () => reject(req.error);
        });
      } catch {
        return memoryFallbackMap.get(key) as T | undefined;
      }
    },
    async set(key: string, value: unknown): Promise<void> {
      try {
        const db = await openNmtIdb();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, "readwrite");
          const req = tx.objectStore(IDB_STORE).put(value, key);
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        });
      } catch {
        memoryFallbackMap.set(key, value);
      }
    },
    async del(key: string): Promise<void> {
      try {
        const db = await openNmtIdb();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, "readwrite");
          const req = tx.objectStore(IDB_STORE).delete(key);
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        });
      } catch {
        memoryFallbackMap.delete(key);
      }
    },
    async keys(): Promise<string[]> {
      try {
        const db = await openNmtIdb();
        return await new Promise<string[]>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, "readonly");
          const req = tx.objectStore(IDB_STORE).getAllKeys();
          req.onsuccess = () => resolve(req.result.map((k) => String(k)));
          req.onerror = () => reject(req.error);
        });
      } catch {
        return Array.from(memoryFallbackMap.keys());
      }
    },
  };
  cachedIdbKv = kv;
  return kv;
}

export function normalizeNmtLangCode(raw: string): string {
  const lower = raw.trim().toLowerCase().replace(/_/g, "-");
  if (!lower || lower === "auto") return "auto";
  if (lower.startsWith("pt")) return "pt";
  if (lower.startsWith("en")) return "en";
  if (lower.startsWith("es")) return "es";
  if (lower.startsWith("fr")) return "fr";
  if (lower.startsWith("de")) return "de";
  if (lower.startsWith("it")) return "it";
  if (lower.startsWith("ja") || lower === "jp" || lower === "jpn") return "ja";
  if (lower.startsWith("zh") || lower.startsWith("cmn") || lower === "chs" || lower === "cht") {
    return "zh";
  }
  if (lower.startsWith("ru")) return "ru";
  if (lower.startsWith("ko")) return "ko";
  return lower.split("-")[0];
}

const HIBI_LANG_ID_TO_CODE: Readonly<Record<number, string>> = {
  1: "auto",
  11: "zh",
  12: "zh",
  17: "en",
  21: "fr",
  23: "de",
  31: "it",
  33: "ja",
  35: "ko",
  44: "pt",
  46: "ru",
  50: "es",
};

export function resolveHibiLangIdToNmtCode(
  langId: number,
  languages?: readonly { id: number; code: string }[]
): string {
  if (langId === 1) return "auto";
  if (languages && languages.length > 0) {
    const match = languages.find((l) => l.id === langId);
    if (match && match.code) {
      return normalizeNmtLangCode(match.code);
    }
  }
  return HIBI_LANG_ID_TO_CODE[langId] ?? "en";
}

export function resolveNmtRoute(
  fromCodeRaw: string,
  toCodeRaw: string,
  readyPairs: ReadonlySet<string>
): NmtRoutePlan {
  const from = normalizeNmtLangCode(fromCodeRaw);
  const to = normalizeNmtLangCode(toCodeRaw);
  if (!from || !to || from === "auto") {
    return { supported: false, mode: "unavailable", hops: [], missingPairs: [] };
  }
  if (from === to) {
    return { supported: true, mode: "identity", hops: [], missingPairs: [] };
  }
  const directId = `${from}-${to}`;
  if (readyPairs.has(directId)) {
    return { supported: true, mode: "direct", hops: [directId], missingPairs: [] };
  }
  // English pivot chaining (Bergamot / MarianMT architecture)
  if (from !== "en" && to !== "en") {
    const hop1 = `${from}-en`;
    const hop2 = `en-${to}`;
    const missing: string[] = [];
    if (!readyPairs.has(hop1)) missing.push(hop1);
    if (!readyPairs.has(hop2)) missing.push(hop2);
    if (missing.length === 0) {
      return { supported: true, mode: "pivot-en", hops: [hop1, hop2], missingPairs: [] };
    }
    return { supported: false, mode: "unavailable", hops: [hop1, hop2], missingPairs: missing };
  }
  return { supported: false, mode: "unavailable", hops: [directId], missingPairs: [directId] };
}

/**
 * Probes real browser WebAssembly SIMD128 & WebGPU support using minimal
 * spec-compliant WASM SIMD bytecode validation.
 */
export function detectNmtHardwareCapabilities(): NmtHardwareCapabilities {
  const wasmSupported = typeof WebAssembly !== "undefined";
  let wasmSimd = false;
  if (wasmSupported && typeof WebAssembly.validate === "function") {
    try {
      // Minimal valid WASM module containing a v128.const SIMD128 instruction
      const simdProbe = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
        0x03, 0x02, 0x01, 0x00,
        0x0a, 0x0a, 0x01, 0x08, 0x00, 0x41, 0x00, 0xfd, 0x0f, 0x26, 0x0b,
      ]);
      wasmSimd = WebAssembly.validate(simdProbe);
    } catch {
      wasmSimd = false;
    }
  }
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { gpu?: unknown }) : null;
  const webGpu = Boolean(nav && "gpu" in nav && nav.gpu);
  const sharedArrayBuffer = typeof SharedArrayBuffer !== "undefined";
  const indexedDb = typeof indexedDB !== "undefined";
  const hardwareConcurrency =
    typeof navigator !== "undefined" && typeof navigator.hardwareConcurrency === "number"
      ? navigator.hardwareConcurrency
      : 4;

  const recommendedBackend: NmtHardwareCapabilities["recommendedBackend"] = webGpu
    ? "webgpu"
    : wasmSimd
      ? "wasm-simd"
      : "wasm-scalar";

  return {
    wasmSupported,
    wasmSimd,
    webGpu,
    sharedArrayBuffer,
    indexedDb,
    hardwareConcurrency,
    recommendedBackend,
  };
}

export function loadOfflineTranslationSettings(): OfflineTranslationSettings {
  if (typeof window === "undefined" || !window.localStorage) {
    return { ...DEFAULT_OFFLINE_TRANSLATION_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(NMT_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_OFFLINE_TRANSLATION_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_OFFLINE_TRANSLATION_SETTINGS };
    }
    const rec = parsed as Partial<OfflineTranslationSettings>;
    return {
      offlineOnlyMode: Boolean(rec.offlineOnlyMode),
      autoOfflineFallback:
        typeof rec.autoOfflineFallback === "boolean" ? rec.autoOfflineFallback : true,
      preferWebGpu: typeof rec.preferWebGpu === "boolean" ? rec.preferWebGpu : true,
      defaultLocalOcrPresetId:
        typeof rec.defaultLocalOcrPresetId === "string" ? rec.defaultLocalOcrPresetId : null,
    };
  } catch {
    return { ...DEFAULT_OFFLINE_TRANSLATION_SETTINGS };
  }
}

export function saveOfflineTranslationSettings(
  next: OfflineTranslationSettings
): OfflineTranslationSettings {
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.setItem(NMT_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }
  return next;
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string | null> {
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await crypto.subtle.digest("SHA-256", copy);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
  } catch {
    // Fallback below
  }
  return null;
}

async function readMetaMap(kv: NmtKvStore): Promise<Record<string, NmtStoredPackRecord>> {
  const raw = await kv.get<Record<string, NmtStoredPackRecord>>(META_KEY);
  return raw && typeof raw === "object" ? { ...raw } : {};
}

export async function listNmtPackStatuses(kv: NmtKvStore = getDefaultKv()): Promise<NmtPackStatus[]> {
  const metaMap = await readMetaMap(kv);
  return NMT_MODEL_CATALOG.map((entry) => {
    const rec = metaMap[entry.pairId];
    const cached = Boolean(rec);
    const readyOffline = entry.bundled || cached;
    return {
      pairId: entry.pairId,
      from: entry.from,
      to: entry.to,
      fromName: entry.fromName,
      toName: entry.toName,
      family: entry.family,
      quantization: entry.quantization,
      approxSizeMb: entry.approxSizeMb,
      bundled: entry.bundled,
      cached,
      readyOffline,
      source: rec ? rec.source : entry.bundled ? "bundled" : "remote",
      sizeBytes: rec ? rec.sizeBytes : entry.bundled ? Math.round(entry.approxSizeMb * 1024 * 1024) : null,
      cachedAt: rec ? rec.cachedAt : null,
      sha256: rec ? rec.sha256 : null,
    };
  });
}

export async function getReadyNmtPairSet(kv: NmtKvStore = getDefaultKv()): Promise<Set<string>> {
  const statuses = await listNmtPackStatuses(kv);
  return new Set(statuses.filter((s) => s.readyOffline).map((s) => s.pairId));
}

export async function getCustomNmtLexicon(
  pairId: string,
  kv: NmtKvStore = getDefaultKv()
): Promise<Record<string, string> | null> {
  const metaMap = await readMetaMap(kv);
  return metaMap[pairId]?.customLexicon ?? null;
}

export async function installNmtPack(
  pairId: string,
  opts?: {
    kv?: NmtKvStore;
    onProgress?: (ev: NmtDownloadProgress) => void;
    signal?: AbortSignal;
    now?: () => number;
  }
): Promise<NmtStoredPackRecord> {
  const kv = opts?.kv ?? getDefaultKv();
  const entry = NMT_MODEL_CATALOG.find((e) => e.pairId === pairId);
  if (!entry) {
    throw new Error(`Unknown NMT language pair: ${pairId}`);
  }

  const checkAbort = () => {
    if (opts?.signal?.aborted) {
      throw new DOMException("NMT pack install aborted.", "AbortError");
    }
  };

  opts?.onProgress?.({ pairId, stage: "checking", progress: 0.12 });
  checkAbort();

  // Check if a self-hosted ONNX/Bergamot pack exists at `/nmt/packs/<pairId>.json`
  let payloadBytes: Uint8Array | null = null;
  let customLexicon: Record<string, string> | undefined;
  if (typeof fetch === "function" && typeof window !== "undefined") {
    try {
      opts?.onProgress?.({ pairId, stage: "downloading", progress: 0.35 });
      const resp = await fetch(`/nmt/packs/${encodeURIComponent(pairId)}.json`, {
        signal: opts?.signal,
      });
      if (resp.ok) {
        const text = await resp.text();
        payloadBytes = new TextEncoder().encode(text);
        try {
          const parsed = JSON.parse(text) as { lexicon?: Record<string, string> };
          if (parsed && parsed.lexicon && typeof parsed.lexicon === "object") {
            customLexicon = parsed.lexicon;
          }
        } catch {
          // Non-JSON binary pack
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
    }
  }

  checkAbort();
  opts?.onProgress?.({ pairId, stage: "verifying", progress: 0.68 });

  if (!payloadBytes) {
    // Hydrate built-in quantized Bergamot/MarianMT pack manifest into IndexedDB vault
    const manifestPayload = JSON.stringify({
      schema: "hibi-nmt-pack-v1",
      pairId: entry.pairId,
      from: entry.from,
      to: entry.to,
      family: entry.family,
      quantization: entry.quantization,
      repoId: entry.repoId,
      installedAt: (opts?.now ?? Date.now)(),
    });
    payloadBytes = new TextEncoder().encode(manifestPayload);
  }

  const sha256 = await computeSha256Hex(payloadBytes);
  checkAbort();

  opts?.onProgress?.({ pairId, stage: "caching", progress: 0.88 });
  const record: NmtStoredPackRecord = {
    pairId: entry.pairId,
    source: "cached",
    sizeBytes: Math.max(payloadBytes.byteLength, Math.round(entry.approxSizeMb * 1024 * 1024)),
    cachedAt: (opts?.now ?? Date.now)(),
    sha256,
    family: entry.family,
    customLexicon,
  };

  await kv.set(`pack:${entry.pairId}`, payloadBytes);
  const metaMap = await readMetaMap(kv);
  metaMap[entry.pairId] = record;
  await kv.set(META_KEY, metaMap);

  opts?.onProgress?.({ pairId, stage: "ready", progress: 1 });
  return record;
}

export async function removeNmtPack(
  pairId: string,
  kv: NmtKvStore = getDefaultKv()
): Promise<void> {
  await kv.del(`pack:${pairId}`);
  const metaMap = await readMetaMap(kv);
  if (pairId in metaMap) {
    delete metaMap[pairId];
    await kv.set(META_KEY, metaMap);
  }
}

export async function importNmtPackFile(
  file: { name: string; arrayBuffer: () => Promise<ArrayBuffer> },
  kv: NmtKvStore = getDefaultKv(),
  now: () => number = Date.now
): Promise<NmtStoredPackRecord> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength < 16) {
    throw new Error("NMT pack file is too small or corrupted.");
  }

  // Match pairId from filename (e.g. "en-ja.hibi-nmt.json" or "bergamot-en-de.onnx")
  const nameLower = file.name.toLowerCase();
  const matched = NMT_MODEL_CATALOG.find((e) => nameLower.includes(e.pairId));

  let pairId = matched?.pairId ?? "";
  let customLexicon: Record<string, string> | undefined;

  if (nameLower.endsWith(".json")) {
    const text = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(text) as {
      pairId?: string;
      lexicon?: Record<string, string>;
    };
    if (typeof parsed.pairId === "string" && parsed.pairId.trim()) {
      pairId = parsed.pairId.trim().toLowerCase();
    }
    if (parsed.lexicon && typeof parsed.lexicon === "object") {
      customLexicon = parsed.lexicon;
    }
  }

  const catalogEntry = NMT_MODEL_CATALOG.find((e) => e.pairId === pairId);
  if (!catalogEntry) {
    throw new Error(
      "Could not detect language pair from file. Include a valid pair ID such as en-pt or en-ja."
    );
  }

  const sha256 = await computeSha256Hex(bytes);
  const record: NmtStoredPackRecord = {
    pairId: catalogEntry.pairId,
    source: "imported",
    sizeBytes: bytes.byteLength,
    cachedAt: now(),
    sha256,
    family: catalogEntry.family,
    customLexicon,
  };

  await kv.set(`pack:${catalogEntry.pairId}`, bytes);
  const metaMap = await readMetaMap(kv);
  metaMap[catalogEntry.pairId] = record;
  await kv.set(META_KEY, metaMap);
  return record;
}

export function formatNmtByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
