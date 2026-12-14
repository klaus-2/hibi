import type {
  CachedTranslationEntry,
  TranslationCacheConfig,
} from "./translationCache";

export type TranslationCacheBackendId = "indexeddb" | "sqlite" | "memory";

export interface TranslationCachePersistedStats {
  totalHits: number;
  savedChars: number;
  lastHitAt: number | null;
}

export interface TranslationCacheFlushDelta {
  clearAll: boolean;
  clearServiceIds: number[];
  deletes: string[];
  upserts: CachedTranslationEntry[];
  config?: TranslationCacheConfig;
  stats?: TranslationCachePersistedStats;
}

export interface TranslationCacheLoadedData {
  config: Partial<TranslationCacheConfig> | null;
  entries: CachedTranslationEntry[];
  stats: TranslationCachePersistedStats;
}

export interface TranslationCacheStorageAdapter {
  readonly backendId: TranslationCacheBackendId;
  loadAll(): Promise<TranslationCacheLoadedData>;
  applyDelta(delta: TranslationCacheFlushDelta): Promise<void>;
  close?(): Promise<void>;
}

export interface LegacyLocalStorageCacheData {
  config: Partial<TranslationCacheConfig> | null;
  entries: CachedTranslationEntry[];
  stats: TranslationCachePersistedStats;
}

export const TRANSLATION_CACHE_IDB_NAME = "hibi_translation_cache_v1";
export const TRANSLATION_CACHE_IDB_VERSION = 1;
const IDB_STORE_ENTRIES = "entries";
const IDB_STORE_META = "meta";
const IDB_INDEX_LAST_HIT = "by_lastHitAt";
const IDB_INDEX_SERVICE_ID = "by_serviceId";
const IDB_INDEX_CREATED_AT = "by_createdAt";

const LEGACY_STORAGE_KEY = "hibi:translation-cache:v1";
const LEGACY_CONFIG_KEY = "hibi:translation-cache-config:v1";

interface MetaRecord {
  id: "config" | "stats";
  value: TranslationCacheConfig | TranslationCachePersistedStats;
}

export function emptyPersistedStats(): TranslationCachePersistedStats {
  return {
    totalHits: 0,
    savedChars: 0,
    lastHitAt: null,
  };
}

export function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizeCachedEntry(raw: unknown): CachedTranslationEntry | null {
  if (!isRecordObject(raw)) return null;
  const key = raw.key;
  const sourceText = raw.sourceText;
  const translation = raw.translation;
  const serviceId = raw.serviceId;
  const fromLang = raw.fromLang;
  const toLang = raw.toLang;
  if (
    typeof key !== "string" ||
    !key ||
    typeof sourceText !== "string" ||
    typeof translation !== "string" ||
    !translation.trim() ||
    typeof serviceId !== "number" ||
    !Number.isFinite(serviceId) ||
    typeof fromLang !== "number" ||
    !Number.isFinite(fromLang) ||
    typeof toLang !== "number" ||
    !Number.isFinite(toLang)
  ) {
    return null;
  }

  const now = Date.now();
  const createdAt =
    typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : now;
  const lastHitAt =
    typeof raw.lastHitAt === "number" && Number.isFinite(raw.lastHitAt)
      ? raw.lastHitAt
      : createdAt;
  const hitCount =
    typeof raw.hitCount === "number" && Number.isFinite(raw.hitCount)
      ? Math.max(0, Math.floor(raw.hitCount))
      : 0;
  const detectedSourceLang =
    typeof raw.detectedSourceLang === "number" && Number.isFinite(raw.detectedSourceLang)
      ? raw.detectedSourceLang
      : fromLang;
  const targetLanguage =
    typeof raw.targetLanguage === "number" && Number.isFinite(raw.targetLanguage)
      ? raw.targetLanguage
      : toLang;
  const glossaryAppliedCount =
    typeof raw.glossaryAppliedCount === "number" &&
    Number.isFinite(raw.glossaryAppliedCount) &&
    raw.glossaryAppliedCount > 0
      ? Math.floor(raw.glossaryAppliedCount)
      : undefined;

  return {
    key,
    serviceId,
    serviceName: typeof raw.serviceName === "string" ? raw.serviceName : "",
    fromLang,
    toLang,
    sourceText,
    translation,
    detectedSourceLang,
    targetLanguage,
    data: typeof raw.data === "string" ? raw.data : "",
    serviceLink: typeof raw.serviceLink === "string" ? raw.serviceLink : "",
    createdAt,
    lastHitAt,
    hitCount,
    ...(glossaryAppliedCount !== undefined ? { glossaryAppliedCount } : {}),
  };
}

function sanitizePersistedStats(raw: unknown): TranslationCachePersistedStats {
  if (!isRecordObject(raw)) return emptyPersistedStats();
  const totalHits =
    typeof raw.totalHits === "number" && Number.isFinite(raw.totalHits)
      ? Math.max(0, Math.floor(raw.totalHits))
      : 0;
  const savedChars =
    typeof raw.savedChars === "number" && Number.isFinite(raw.savedChars)
      ? Math.max(0, Math.floor(raw.savedChars))
      : 0;
  const lastHitAt =
    typeof raw.lastHitAt === "number" && Number.isFinite(raw.lastHitAt)
      ? raw.lastHitAt
      : null;
  return { totalHits, savedChars, lastHitAt };
}

function sanitizePartialConfig(raw: unknown): Partial<TranslationCacheConfig> | null {
  if (!isRecordObject(raw)) return null;
  const out: Partial<TranslationCacheConfig> = {};
  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  if (typeof raw.maxEntries === "number" && Number.isFinite(raw.maxEntries)) {
    out.maxEntries = raw.maxEntries;
  }
  if (typeof raw.ttlDays === "number" && Number.isFinite(raw.ttlDays)) {
    out.ttlDays = raw.ttlDays;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function isTauriDesktopRuntime(): boolean {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
}

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined" && typeof indexedDB.open === "function";
}

function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function idbTransactionComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function deleteByServiceIdIndex(store: IDBObjectStore, serviceId: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const index = store.index(IDB_INDEX_SERVICE_ID);
    const req = index.openKeyCursor(IDBKeyRange.only(serviceId));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve();
        return;
      }
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
    req.onerror = () => reject(req.error ?? new Error("Failed to iterate serviceId index"));
  });
}

export class IndexedDbTranslationCacheAdapter implements TranslationCacheStorageAdapter {
  readonly backendId: TranslationCacheBackendId = "indexeddb";
  private dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(dbName = TRANSLATION_CACHE_IDB_NAME) {
    this.dbName = dbName;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    if (!isIndexedDbAvailable()) {
      return Promise.reject(new Error("IndexedDB is unavailable in this environment"));
    }

    const promise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.dbName, TRANSLATION_CACHE_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE_ENTRIES)) {
          const entriesStore = db.createObjectStore(IDB_STORE_ENTRIES, {
            keyPath: "key",
          });
          entriesStore.createIndex(IDB_INDEX_LAST_HIT, "lastHitAt", { unique: false });
          entriesStore.createIndex(IDB_INDEX_SERVICE_ID, "serviceId", { unique: false });
          entriesStore.createIndex(IDB_INDEX_CREATED_AT, "createdAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(IDB_STORE_META)) {
          db.createObjectStore(IDB_STORE_META, { keyPath: "id" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          if (this.dbPromise === promise) {
            this.dbPromise = null;
          }
        };
        resolve(db);
      };
      req.onerror = () => {
        if (this.dbPromise === promise) {
          this.dbPromise = null;
        }
        reject(req.error ?? new Error("Failed to open IndexedDB translation cache"));
      };
      req.onblocked = () => {
        if (this.dbPromise === promise) {
          this.dbPromise = null;
        }
        reject(new Error("IndexedDB translation cache open was blocked"));
      };
    });

    this.dbPromise = promise;
    return promise;
  }

  async loadAll(): Promise<TranslationCacheLoadedData> {
    const db = await this.openDb();
    const tx = db.transaction([IDB_STORE_ENTRIES, IDB_STORE_META], "readonly");
    const entriesStore = tx.objectStore(IDB_STORE_ENTRIES);
    const metaStore = tx.objectStore(IDB_STORE_META);

    // Fetch all entries ordered by lastHitAt ASC via native index.getAll()
    // so Map insertion order matches exact LRU order in a single IPC round-trip.
    const entriesPromise = entriesStore.indexNames.contains(IDB_INDEX_LAST_HIT)
      ? idbRequestToPromise<unknown[]>(entriesStore.index(IDB_INDEX_LAST_HIT).getAll())
      : idbRequestToPromise<unknown[]>(entriesStore.getAll());
    const configPromise = idbRequestToPromise<unknown>(metaStore.get("config"));
    const statsPromise = idbRequestToPromise<unknown>(metaStore.get("stats"));

    const [rawEntries, rawConfigRec, rawStatsRec] = await Promise.all([
      entriesPromise,
      configPromise,
      statsPromise,
    ]);
    await idbTransactionComplete(tx);

    const entries: CachedTranslationEntry[] = [];
    if (Array.isArray(rawEntries)) {
      for (const item of rawEntries) {
        const clean = sanitizeCachedEntry(item);
        if (clean) entries.push(clean);
      }
    }

    const config = isRecordObject(rawConfigRec)
      ? sanitizePartialConfig(rawConfigRec.value)
      : null;
    const stats = isRecordObject(rawStatsRec)
      ? sanitizePersistedStats(rawStatsRec.value)
      : emptyPersistedStats();

    return { config, entries, stats };
  }

  async applyDelta(delta: TranslationCacheFlushDelta): Promise<void> {
    const db = await this.openDb();
    let tx: IDBTransaction;
    try {
      tx = db.transaction([IDB_STORE_ENTRIES, IDB_STORE_META], "readwrite", {
        durability: "relaxed",
      });
    } catch {
      tx = db.transaction([IDB_STORE_ENTRIES, IDB_STORE_META], "readwrite");
    }

    const entriesStore = tx.objectStore(IDB_STORE_ENTRIES);
    const metaStore = tx.objectStore(IDB_STORE_META);
    const completion = idbTransactionComplete(tx);

    if (delta.clearAll) {
      entriesStore.clear();
    } else if (delta.clearServiceIds.length > 0) {
      for (const serviceId of delta.clearServiceIds) {
        await deleteByServiceIdIndex(entriesStore, serviceId);
      }
    }

    for (const key of delta.deletes) {
      entriesStore.delete(key);
    }

    for (const entry of delta.upserts) {
      entriesStore.put(entry);
    }

    if (delta.config) {
      const rec: MetaRecord = { id: "config", value: delta.config };
      metaStore.put(rec);
    }

    if (delta.stats) {
      const rec: MetaRecord = { id: "stats", value: delta.stats };
      metaStore.put(rec);
    }

    await completion;
  }

  async close(): Promise<void> {
    if (!this.dbPromise) return;
    try {
      const db = await this.dbPromise;
      db.close();
    } catch {
      // Ignore close errors
    } finally {
      this.dbPromise = null;
    }
  }
}

export class SqliteTranslationCacheAdapter implements TranslationCacheStorageAdapter {
  private activeBackend: TranslationCacheBackendId = "sqlite";
  private fallback: IndexedDbTranslationCacheAdapter | null;
  private usingFallback = false;

  constructor(fallback: IndexedDbTranslationCacheAdapter | null = null) {
    this.fallback = fallback;
  }

  get backendId(): TranslationCacheBackendId {
    return this.activeBackend;
  }

  private async invokeCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    const core = await import("@tauri-apps/api/core");
    return core.invoke<T>(command, args);
  }

  async loadAll(): Promise<TranslationCacheLoadedData> {
    if (this.usingFallback && this.fallback) {
      return this.fallback.loadAll();
    }
    try {
      const raw = await this.invokeCommand<unknown>("translation_cache_load");
      if (!isRecordObject(raw)) {
        return { config: null, entries: [], stats: emptyPersistedStats() };
      }
      const entries: CachedTranslationEntry[] = [];
      if (Array.isArray(raw.entries)) {
        for (const item of raw.entries) {
          const clean = sanitizeCachedEntry(item);
          if (clean) entries.push(clean);
        }
      }
      return {
        config: sanitizePartialConfig(raw.config),
        entries,
        stats: sanitizePersistedStats(raw.stats),
      };
    } catch (err) {
      if (this.fallback) {
        this.usingFallback = true;
        this.activeBackend = "indexeddb";
        return this.fallback.loadAll();
      }
      throw err;
    }
  }

  async applyDelta(delta: TranslationCacheFlushDelta): Promise<void> {
    if (this.usingFallback && this.fallback) {
      return this.fallback.applyDelta(delta);
    }
    try {
      await this.invokeCommand<void>("translation_cache_flush_delta", { delta });
    } catch (err) {
      if (this.fallback) {
        this.usingFallback = true;
        this.activeBackend = "indexeddb";
        return this.fallback.applyDelta(delta);
      }
      throw err;
    }
  }

  async close(): Promise<void> {
    if (this.fallback) {
      await this.fallback.close();
    }
  }
}

export class MemoryTranslationCacheAdapter implements TranslationCacheStorageAdapter {
  readonly backendId: TranslationCacheBackendId = "memory";
  private entries = new Map<string, CachedTranslationEntry>();
  private config: Partial<TranslationCacheConfig> | null = null;
  private stats: TranslationCachePersistedStats = emptyPersistedStats();

  async loadAll(): Promise<TranslationCacheLoadedData> {
    const ordered = Array.from(this.entries.values())
      .sort((a, b) => a.lastHitAt - b.lastHitAt)
      .map((entry) => ({ ...entry }));
    return {
      config: this.config ? { ...this.config } : null,
      entries: ordered,
      stats: { ...this.stats },
    };
  }

  async applyDelta(delta: TranslationCacheFlushDelta): Promise<void> {
    if (delta.clearAll) {
      this.entries.clear();
    } else if (delta.clearServiceIds.length > 0) {
      const idSet = new Set(delta.clearServiceIds);
      for (const [k, entry] of this.entries.entries()) {
        if (idSet.has(entry.serviceId)) {
          this.entries.delete(k);
        }
      }
    }

    for (const key of delta.deletes) {
      this.entries.delete(key);
    }

    for (const entry of delta.upserts) {
      this.entries.set(entry.key, { ...entry });
    }

    if (delta.config) {
      this.config = { ...delta.config };
    }

    if (delta.stats) {
      this.stats = { ...delta.stats };
    }
  }

  size(): number {
    return this.entries.size;
  }
}

export function createDefaultTranslationCacheAdapter(): TranslationCacheStorageAdapter {
  if (isTauriDesktopRuntime()) {
    const idbFallback = isIndexedDbAvailable()
      ? new IndexedDbTranslationCacheAdapter()
      : null;
    return new SqliteTranslationCacheAdapter(idbFallback);
  }
  if (isIndexedDbAvailable()) {
    return new IndexedDbTranslationCacheAdapter();
  }
  return new MemoryTranslationCacheAdapter();
}

export function readLegacyLocalStorageCache(): LegacyLocalStorageCacheData | null {
  if (typeof window === "undefined") return null;
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch {
    return null;
  }

  let rawData: string | null = null;
  let rawConfig: string | null = null;
  try {
    rawData = storage.getItem(LEGACY_STORAGE_KEY);
    rawConfig = storage.getItem(LEGACY_CONFIG_KEY);
  } catch {
    return null;
  }

  if (rawData === null && rawConfig === null) {
    return null;
  }

  let config: Partial<TranslationCacheConfig> | null = null;
  if (rawConfig) {
    try {
      const parsed: unknown = JSON.parse(rawConfig);
      config = sanitizePartialConfig(parsed);
    } catch {
      config = null;
    }
  }

  const entries: CachedTranslationEntry[] = [];
  let stats = emptyPersistedStats();
  if (rawData) {
    try {
      const parsed: unknown = JSON.parse(rawData);
      if (isRecordObject(parsed)) {
        if (Array.isArray(parsed.entries)) {
          for (const item of parsed.entries) {
            const clean = sanitizeCachedEntry(item);
            if (clean) entries.push(clean);
          }
        }
        stats = sanitizePersistedStats(parsed);
      }
    } catch {
      // Corrupted legacy blob; still return so we can clean up the stale key
    }
  }

  return { config, entries, stats };
}

export function clearLegacyLocalStorageCache(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_CONFIG_KEY);
  } catch {
    // Ignore storage access errors
  }
}
