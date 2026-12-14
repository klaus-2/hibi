import type { TranslationOutput } from "@/types/hibi";
import {
  clearLegacyLocalStorageCache,
  createDefaultTranslationCacheAdapter,
  readLegacyLocalStorageCache,
  type LegacyLocalStorageCacheData,
  type TranslationCacheBackendId,
  type TranslationCacheFlushDelta,
  type TranslationCacheLoadedData,
  type TranslationCachePersistedStats,
  type TranslationCacheStorageAdapter,
} from "./translationCacheStorage";

export type {
  TranslationCacheBackendId,
  TranslationCacheFlushDelta,
  TranslationCacheLoadedData,
  TranslationCachePersistedStats,
  TranslationCacheStorageAdapter,
};

export const TRANSLATION_CACHE_STORAGE_KEY = "hibi:translation-cache:v1";
export const TRANSLATION_CACHE_CONFIG_KEY = "hibi:translation-cache-config:v1";
export const TRANSLATION_CACHE_SYNC_CHANNEL = "hibi:translation-cache-sync:v1";
export const MAX_CACHED_TEXT_CHARS = 12_000;
export const MIN_TRANSLATION_CACHE_ENTRIES = 50;
export const MAX_TRANSLATION_CACHE_ENTRIES = 100_000;
export const DEFAULT_FLUSH_DEBOUNCE_MS = 250;
export const DEFAULT_FLUSH_MAX_WAIT_MS = 1_500;
const AUTO_PRUNE_INTERVAL_MS = 60_000;

export interface TranslationCacheConfig {
  enabled: boolean;
  maxEntries: number;
  ttlDays: number; // 0 = never expire
}

export const DEFAULT_TRANSLATION_CACHE_CONFIG: TranslationCacheConfig = {
  enabled: true,
  maxEntries: 5_000,
  ttlDays: 30,
};

export interface TranslationCacheLookupKey {
  serviceId: number;
  fromLang: number;
  toLang: number;
  text: string;
  glossaryFingerprint?: string;
}

export interface CachedTranslationEntry {
  key: string;
  serviceId: number;
  serviceName: string;
  fromLang: number;
  toLang: number;
  sourceText: string;
  translation: string;
  detectedSourceLang: number;
  targetLanguage: number;
  data: string;
  serviceLink: string;
  createdAt: number;
  lastHitAt: number;
  hitCount: number;
  glossaryAppliedCount?: number;
}

export interface TranslationCacheStoreState {
  version: 1;
  entries: CachedTranslationEntry[];
  totalHits: number;
  savedChars: number;
  lastHitAt: number | null;
}

export interface TranslationCacheStats {
  enabled: boolean;
  maxEntries: number;
  ttlDays: number;
  entriesCount: number;
  estimatedBytes: number;
  sessionHits: number;
  totalHits: number;
  savedChars: number;
  lastHitAt: number | null;
  backend: TranslationCacheBackendId;
  hydrated: boolean;
}

export interface TranslationCacheBackendInfo {
  backend: TranslationCacheBackendId;
  hydrated: boolean;
  pendingWrites: number;
  migratedLegacyCount: number;
}

export interface LocalTranslationCacheOptions {
  persist?: boolean;
  config?: Partial<TranslationCacheConfig>;
  adapter?: TranslationCacheStorageAdapter;
  flushDebounceMs?: number;
  flushMaxWaitMs?: number;
  enableBroadcastSync?: boolean;
  legacyReader?: () => LegacyLocalStorageCacheData | null;
  legacyCleaner?: () => void;
}

export type CachedTranslationOutput = TranslationOutput & {
  from_cache?: boolean;
};

type CacheListener = () => void;

const EMPTY_STATE: TranslationCacheStoreState = {
  version: 1,
  entries: [],
  totalHits: 0,
  savedChars: 0,
  lastHitAt: null,
};

function normalizeCacheText(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

export function buildTranslationCacheKey(params: TranslationCacheLookupKey): string {
  const normalized = normalizeCacheText(params.text);
  if (params.glossaryFingerprint) {
    return `${params.serviceId}|${params.fromLang}|${params.toLang}|g:${params.glossaryFingerprint}|${normalized}`;
  }
  return `${params.serviceId}|${params.fromLang}|${params.toLang}|${normalized}`;
}

export function sanitizeTranslationCacheConfig(
  raw: Partial<TranslationCacheConfig> | null | undefined
): TranslationCacheConfig {
  const enabled =
    typeof raw?.enabled === "boolean"
      ? raw.enabled
      : DEFAULT_TRANSLATION_CACHE_CONFIG.enabled;
  const maxEntriesRaw = Number(raw?.maxEntries);
  const maxEntries = Number.isFinite(maxEntriesRaw)
    ? Math.max(
        MIN_TRANSLATION_CACHE_ENTRIES,
        Math.min(MAX_TRANSLATION_CACHE_ENTRIES, Math.round(maxEntriesRaw))
      )
    : DEFAULT_TRANSLATION_CACHE_CONFIG.maxEntries;
  const ttlRaw = Number(raw?.ttlDays);
  const ttlDays = Number.isFinite(ttlRaw)
    ? Math.max(0, Math.min(365, Math.round(ttlRaw)))
    : DEFAULT_TRANSLATION_CACHE_CONFIG.ttlDays;
  return { enabled, maxEntries, ttlDays };
}

function isEntryExpired(
  entry: CachedTranslationEntry,
  ttlDays: number,
  now: number
): boolean {
  if (ttlDays <= 0) return false;
  const maxAgeMs = ttlDays * 24 * 60 * 60 * 1000;
  return now - entry.createdAt > maxAgeMs;
}

export function estimateTranslationCacheEntryBytes(entry: CachedTranslationEntry): number {
  return (
    (entry.key.length +
      entry.sourceText.length +
      entry.translation.length +
      (entry.data?.length ?? 0)) *
      2 +
    128
  );
}

function generateTabId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class LocalTranslationCache {
  private config: TranslationCacheConfig = { ...DEFAULT_TRANSLATION_CACHE_CONFIG };
  private entries = new Map<string, CachedTranslationEntry>();
  private estimatedBytes = 0;
  private totalHits = 0;
  private sessionHits = 0;
  private savedChars = 0;
  private lastHitAt: number | null = null;
  private lastPruneAt = 0;

  private listeners = new Set<CacheListener>();
  private persistEnabled: boolean;
  private adapter: TranslationCacheStorageAdapter | null;
  private flushDebounceMs: number;
  private flushMaxWaitMs: number;
  private legacyReader: (() => LegacyLocalStorageCacheData | null) | null;
  private legacyCleaner: (() => void) | null;

  // Hydration state
  private hydrated = false;
  private hydrating = false;
  private hydrationStarted = false;
  private hydrationPromise: Promise<void> | null = null;
  private preHydrationTouchedKeys = new Set<string>();
  private preHydrationCleared = false;
  private preHydrationConfigTouched = false;
  private pendingLegacyCleanup = false;
  private migratedLegacyCount = 0;

  // Incremental delta buffers (only changed/deleted rows are flushed)
  private pendingClearAll = false;
  private pendingClearServiceIds = new Set<number>();
  private pendingDeletes = new Set<string>();
  private pendingUpserts = new Map<string, CachedTranslationEntry>();
  private pendingConfigDirty = false;
  private pendingStatsDirty = false;

  // Async debounce + single-flight flush state
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private flushInFlight: Promise<void> | null = null;
  private flushAgainRequested = false;

  // Cross-tab & page lifecycle listeners
  private tabId = generateTabId();
  private broadcastChannel: BroadcastChannel | null = null;
  private lifecycleAttached = false;
  private onVisibilityChangeBound: (() => void) | null = null;
  private onPageHideBound: (() => void) | null = null;

  constructor(options?: LocalTranslationCacheOptions) {
    this.persistEnabled = options?.persist ?? true;
    this.flushDebounceMs = Math.max(0, options?.flushDebounceMs ?? DEFAULT_FLUSH_DEBOUNCE_MS);
    this.flushMaxWaitMs = Math.max(
      this.flushDebounceMs,
      options?.flushMaxWaitMs ?? DEFAULT_FLUSH_MAX_WAIT_MS
    );

    if (options?.config) {
      this.config = sanitizeTranslationCacheConfig(options.config);
      this.preHydrationConfigTouched = true;
    }

    if (this.persistEnabled) {
      this.adapter = options?.adapter ?? createDefaultTranslationCacheAdapter();
      const useDefaultBrowserLegacy = !options?.adapter;
      this.legacyReader =
        options?.legacyReader ??
        (useDefaultBrowserLegacy ? readLegacyLocalStorageCache : null);
      this.legacyCleaner =
        options?.legacyCleaner ??
        (useDefaultBrowserLegacy ? clearLegacyLocalStorageCache : null);

      this.attachBrowserLifecycle(options?.enableBroadcastSync ?? !options?.adapter);
      this.startHydration();
    } else {
      this.adapter = null;
      this.legacyReader = null;
      this.legacyCleaner = null;
      this.hydrated = true;
    }
  }

  private attachBrowserLifecycle(enableBroadcastSync: boolean): void {
    if (typeof window === "undefined") return;

    if (!this.lifecycleAttached && typeof window.addEventListener === "function") {
      this.lifecycleAttached = true;
      this.onVisibilityChangeBound = () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          if (this.hasPendingDelta()) {
            void this.flush();
          }
        }
      };
      this.onPageHideBound = () => {
        if (this.hasPendingDelta()) {
          void this.flush();
        }
      };
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("visibilitychange", this.onVisibilityChangeBound);
      }
      window.addEventListener("pagehide", this.onPageHideBound);
    }

    if (
      enableBroadcastSync &&
      typeof BroadcastChannel !== "undefined" &&
      !this.broadcastChannel
    ) {
      try {
        const channel = new BroadcastChannel(TRANSLATION_CACHE_SYNC_CHANNEL);
        channel.onmessage = (event: MessageEvent<unknown>) => {
          const data = event.data;
          if (
            typeof data === "object" &&
            data !== null &&
            "tabId" in data &&
            (data as { tabId?: unknown }).tabId === this.tabId
          ) {
            return;
          }
          if (!this.hasPendingDelta() && !this.flushInFlight) {
            void this.reloadFromAdapter();
          }
        };
        this.broadcastChannel = channel;
      } catch {
        this.broadcastChannel = null;
      }
    }
  }

  private setEntryInMemory(key: string, entry: CachedTranslationEntry): void {
    const existing = this.entries.get(key);
    if (existing) {
      this.estimatedBytes = Math.max(
        0,
        this.estimatedBytes - estimateTranslationCacheEntryBytes(existing)
      );
      this.entries.delete(key);
    }
    this.entries.set(key, entry);
    this.estimatedBytes += estimateTranslationCacheEntryBytes(entry);
  }

  private deleteEntryInMemory(key: string): boolean {
    const existing = this.entries.get(key);
    if (!existing) return false;
    this.entries.delete(key);
    this.estimatedBytes = Math.max(
      0,
      this.estimatedBytes - estimateTranslationCacheEntryBytes(existing)
    );
    return true;
  }

  private clearEntriesInMemory(): void {
    this.entries.clear();
    this.estimatedBytes = 0;
  }

  private markUpsert(entry: CachedTranslationEntry): void {
    if (!this.persistEnabled) return;
    if (!this.hydrated) {
      this.preHydrationTouchedKeys.add(entry.key);
    }
    this.pendingDeletes.delete(entry.key);
    this.pendingUpserts.set(entry.key, entry);
  }

  private markDelete(key: string): void {
    if (!this.persistEnabled) return;
    if (!this.hydrated) {
      this.preHydrationTouchedKeys.add(key);
    }
    this.pendingUpserts.delete(key);
    if (!this.pendingClearAll) {
      this.pendingDeletes.add(key);
    }
  }

  private markClearAll(): void {
    if (!this.persistEnabled) return;
    if (!this.hydrated) {
      this.preHydrationCleared = true;
      this.preHydrationTouchedKeys.clear();
    }
    this.pendingClearAll = true;
    this.pendingClearServiceIds.clear();
    this.pendingDeletes.clear();
    this.pendingUpserts.clear();
    this.pendingStatsDirty = true;
  }

  private markClearService(serviceId: number): void {
    if (!this.persistEnabled) return;
    if (!this.pendingClearAll) {
      this.pendingClearServiceIds.add(serviceId);
    }
    for (const [key, entry] of this.pendingUpserts.entries()) {
      if (entry.serviceId === serviceId) {
        this.pendingUpserts.delete(key);
      }
    }
  }

  private hasPendingDelta(): boolean {
    return (
      this.pendingClearAll ||
      this.pendingClearServiceIds.size > 0 ||
      this.pendingDeletes.size > 0 ||
      this.pendingUpserts.size > 0 ||
      this.pendingConfigDirty ||
      this.pendingStatsDirty
    );
  }

  private countPendingWrites(): number {
    return (
      this.pendingUpserts.size +
      this.pendingDeletes.size +
      this.pendingClearServiceIds.size +
      (this.pendingClearAll ? 1 : 0) +
      (this.pendingConfigDirty ? 1 : 0) +
      (this.pendingStatsDirty ? 1 : 0)
    );
  }

  private takeDelta(): TranslationCacheFlushDelta {
    const delta: TranslationCacheFlushDelta = {
      clearAll: this.pendingClearAll,
      clearServiceIds: Array.from(this.pendingClearServiceIds),
      deletes: Array.from(this.pendingDeletes),
      upserts: Array.from(this.pendingUpserts.values()).map((entry) => ({ ...entry })),
      ...(this.pendingConfigDirty ? { config: { ...this.config } } : {}),
      ...(this.pendingStatsDirty
        ? {
            stats: {
              totalHits: this.totalHits,
              savedChars: this.savedChars,
              lastHitAt: this.lastHitAt,
            },
          }
        : {}),
    };

    this.pendingClearAll = false;
    this.pendingClearServiceIds.clear();
    this.pendingDeletes.clear();
    this.pendingUpserts.clear();
    this.pendingConfigDirty = false;
    this.pendingStatsDirty = false;
    return delta;
  }

  private restoreFailedDelta(delta: TranslationCacheFlushDelta): void {
    if (delta.clearAll) {
      this.pendingClearAll = true;
    } else if (!this.pendingClearAll) {
      for (const id of delta.clearServiceIds) {
        this.pendingClearServiceIds.add(id);
      }
      for (const key of delta.deletes) {
        if (!this.pendingUpserts.has(key)) {
          this.pendingDeletes.add(key);
        }
      }
    }

    for (const entry of delta.upserts) {
      if (!this.pendingUpserts.has(entry.key) && !this.pendingDeletes.has(entry.key)) {
        this.pendingUpserts.set(entry.key, entry);
      }
    }

    if (delta.config) {
      this.pendingConfigDirty = true;
    }
    if (delta.stats) {
      this.pendingStatsDirty = true;
    }
  }

  private clearFlushTimers(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxWaitTimer !== null) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
  }

  private scheduleFlush(): void {
    if (!this.persistEnabled || !this.adapter) return;
    if (!this.hasPendingDelta()) return;

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flush().catch(() => {
        // Failed delta was re-queued by flush() for next retry
      });
    }, this.flushDebounceMs);

    if (this.maxWaitTimer === null) {
      this.maxWaitTimer = setTimeout(() => {
        this.maxWaitTimer = null;
        void this.flush().catch(() => {
          // Failed delta was re-queued by flush() for next retry
        });
      }, this.flushMaxWaitMs);
    }
  }

  private startHydration(): void {
    if (this.hydrationStarted || !this.persistEnabled || !this.adapter) return;
    this.hydrationStarted = true;
    this.hydrating = true;

    this.hydrationPromise = this.performInitialHydration()
      .catch(() => {
        // Graceful in-memory continuation if storage backend failed to open
      })
      .finally(() => {
        this.hydrating = false;
        this.hydrated = true;
        this.preHydrationTouchedKeys.clear();
        this.preHydrationCleared = false;
        this.preHydrationConfigTouched = false;
        this.emitChange();
      });
  }

  private async performInitialHydration(): Promise<void> {
    if (!this.adapter) return;

    let loaded: TranslationCacheLoadedData = {
      config: null,
      entries: [],
      stats: { totalHits: 0, savedChars: 0, lastHitAt: null },
    };

    try {
      loaded = await this.adapter.loadAll();
    } catch {
      // Continue with empty loaded snapshot; legacy migration can still populate memory
    }

    const now = Date.now();
    const preHydrationEntries = Array.from(this.entries.values());
    const preHydrationHits = this.totalHits;
    const preHydrationSavedChars = this.savedChars;
    const preHydrationLastHitAt = this.lastHitAt;

    if (!this.preHydrationConfigTouched && loaded.config) {
      this.config = sanitizeTranslationCacheConfig(loaded.config);
    }

    if (!this.preHydrationCleared) {
      this.clearEntriesInMemory();

      // Insert persisted entries in ascending lastHitAt (LRU) order first
      for (const entry of loaded.entries) {
        if (this.preHydrationTouchedKeys.has(entry.key)) continue;
        if (isEntryExpired(entry, this.config.ttlDays, now)) {
          this.markDelete(entry.key);
          continue;
        }
        this.setEntryInMemory(entry.key, entry);
      }

      // Re-apply pre-hydration mutations at the MRU tail
      for (const entry of preHydrationEntries) {
        this.setEntryInMemory(entry.key, entry);
      }

      this.totalHits = loaded.stats.totalHits + preHydrationHits;
      this.savedChars = loaded.stats.savedChars + preHydrationSavedChars;
      if (loaded.stats.lastHitAt !== null && preHydrationLastHitAt !== null) {
        this.lastHitAt = Math.max(loaded.stats.lastHitAt, preHydrationLastHitAt);
      } else {
        this.lastHitAt = preHydrationLastHitAt ?? loaded.stats.lastHitAt;
      }
    }

    // One-time safe migration from legacy synchronous localStorage
    const legacy = this.legacyReader ? this.legacyReader() : null;
    if (legacy) {
      let migratedEntries = 0;

      if (!this.preHydrationConfigTouched && !loaded.config && legacy.config) {
        this.config = sanitizeTranslationCacheConfig(legacy.config);
        this.pendingConfigDirty = true;
      }

      if (!this.preHydrationCleared) {
        for (const legacyEntry of legacy.entries) {
          if (isEntryExpired(legacyEntry, this.config.ttlDays, now)) continue;
          const existing = this.entries.get(legacyEntry.key);
          if (!existing || legacyEntry.lastHitAt > existing.lastHitAt) {
            this.setEntryInMemory(legacyEntry.key, legacyEntry);
            this.markUpsert(legacyEntry);
            migratedEntries += 1;
          }
        }

        if (legacy.stats.totalHits > 0 && loaded.stats.totalHits === 0) {
          this.totalHits = Math.max(this.totalHits, legacy.stats.totalHits + preHydrationHits);
          this.savedChars = Math.max(
            this.savedChars,
            legacy.stats.savedChars + preHydrationSavedChars
          );
          if (legacy.stats.lastHitAt !== null) {
            this.lastHitAt =
              this.lastHitAt !== null
                ? Math.max(this.lastHitAt, legacy.stats.lastHitAt)
                : legacy.stats.lastHitAt;
          }
          this.pendingStatsDirty = true;
        }
      }

      this.migratedLegacyCount = migratedEntries;
      this.pendingLegacyCleanup = true;
    }

    this.evictOverflow(true);

    if (this.hasPendingDelta()) {
      // Flush migrated/cleaned data asynchronously; legacy localStorage is only removed on success
      try {
        await this.flushInternal();
      } catch {
        // Keep legacy localStorage intact and keep dirty delta queued
      }
    } else if (this.pendingLegacyCleanup) {
      // Legacy keys existed but had 0 live entries to migrate — safe to clean up now
      this.pendingLegacyCleanup = false;
      this.legacyCleaner?.();
    }
  }

  private async reloadFromAdapter(): Promise<void> {
    if (!this.adapter || !this.persistEnabled) return;
    try {
      const loaded = await this.adapter.loadAll();
      if (this.hasPendingDelta()) return;
      const now = Date.now();
      if (loaded.config) {
        this.config = sanitizeTranslationCacheConfig(loaded.config);
      }
      this.clearEntriesInMemory();
      for (const entry of loaded.entries) {
        if (!isEntryExpired(entry, this.config.ttlDays, now)) {
          this.setEntryInMemory(entry.key, entry);
        }
      }
      this.totalHits = loaded.stats.totalHits;
      this.savedChars = loaded.stats.savedChars;
      this.lastHitAt = loaded.stats.lastHitAt;
      this.evictOverflow(false);
      this.emitChange();
    } catch {
      // Ignore cross-tab reload failure
    }
  }

  private async flushInternal(): Promise<void> {
    if (!this.persistEnabled || !this.adapter) return;

    this.clearFlushTimers();

    if (this.flushInFlight) {
      this.flushAgainRequested = true;
      await this.flushInFlight;
      return;
    }

    const run = async (): Promise<void> => {
      if (!this.adapter) return;
      do {
        this.flushAgainRequested = false;
        if (!this.hasPendingDelta()) break;

        const delta = this.takeDelta();
        try {
          await this.adapter.applyDelta(delta);
        } catch (err) {
          this.restoreFailedDelta(delta);
          throw err;
        }

        if (this.pendingLegacyCleanup) {
          this.pendingLegacyCleanup = false;
          this.legacyCleaner?.();
        }

        if (this.broadcastChannel) {
          try {
            this.broadcastChannel.postMessage({
              tabId: this.tabId,
              ts: Date.now(),
            });
          } catch {
            // Ignore closed channel errors
          }
        }
      } while (this.flushAgainRequested || this.hasPendingDelta());
    };

    const promise = run().finally(() => {
      if (this.flushInFlight === promise) {
        this.flushInFlight = null;
      }
    });

    this.flushInFlight = promise;
    await promise;
  }

  async whenReady(): Promise<void> {
    if (this.hydrationPromise) {
      await this.hydrationPromise;
    }
  }

  async flush(): Promise<void> {
    if (!this.persistEnabled || !this.adapter) return;
    if (this.hydrationPromise && !this.hydrated && !this.hydrating) {
      await this.hydrationPromise;
    }
    await this.flushInternal();
  }

  async dispose(): Promise<void> {
    this.clearFlushTimers();
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.close();
      } catch {
        // Ignore close errors
      }
      this.broadcastChannel = null;
    }
    if (this.lifecycleAttached && typeof window !== "undefined") {
      if (
        this.onVisibilityChangeBound &&
        typeof document !== "undefined" &&
        typeof document.removeEventListener === "function"
      ) {
        document.removeEventListener("visibilitychange", this.onVisibilityChangeBound);
      }
      if (
        this.onPageHideBound &&
        typeof window.removeEventListener === "function"
      ) {
        window.removeEventListener("pagehide", this.onPageHideBound);
      }
      this.lifecycleAttached = false;
      this.onVisibilityChangeBound = null;
      this.onPageHideBound = null;
    }
    if (this.adapter?.close) {
      await this.adapter.close();
    }
  }

  getBackendInfo(): TranslationCacheBackendInfo {
    return {
      backend: this.adapter?.backendId ?? "memory",
      hydrated: this.hydrated,
      pendingWrites: this.countPendingWrites(),
      migratedLegacyCount: this.migratedLegacyCount,
    };
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private evictOverflow(trackDeletes = true): number {
    let evicted = 0;
    while (this.entries.size > this.config.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.deleteEntryInMemory(oldestKey);
      if (trackDeletes) {
        this.markDelete(oldestKey);
      }
      evicted += 1;
    }
    return evicted;
  }

  private maybeAutoPrune(now: number): void {
    if (this.config.ttlDays <= 0 || this.entries.size === 0) return;
    if (this.entries.size > 500 && now - this.lastPruneAt < AUTO_PRUNE_INTERVAL_MS) {
      return;
    }
    const removed = this.pruneExpired(now);
    if (removed > 0) {
      this.scheduleFlush();
    }
  }

  subscribe(listener: CacheListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getConfig(): TranslationCacheConfig {
    return { ...this.config };
  }

  setConfig(patch: Partial<TranslationCacheConfig>): TranslationCacheConfig {
    if (!this.hydrated) {
      this.preHydrationConfigTouched = true;
    }
    this.config = sanitizeTranslationCacheConfig({ ...this.config, ...patch });
    this.pruneExpired();
    this.evictOverflow(true);
    this.pendingConfigDirty = true;
    this.scheduleFlush();
    this.emitChange();
    return { ...this.config };
  }

  pruneExpired(now = Date.now()): number {
    this.lastPruneAt = now;
    if (this.config.ttlDays <= 0) return 0;
    let removed = 0;
    for (const [k, entry] of this.entries.entries()) {
      if (isEntryExpired(entry, this.config.ttlDays, now)) {
        this.deleteEntryInMemory(k);
        this.markDelete(k);
        removed += 1;
      }
    }
    return removed;
  }

  has(params: TranslationCacheLookupKey, now = Date.now()): boolean {
    if (!this.config.enabled) return false;
    const normalized = normalizeCacheText(params.text);
    if (!normalized || normalized.length > MAX_CACHED_TEXT_CHARS) return false;
    const key = buildTranslationCacheKey(params);
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (isEntryExpired(entry, this.config.ttlDays, now)) {
      this.deleteEntryInMemory(key);
      this.markDelete(key);
      this.scheduleFlush();
      return false;
    }
    return true;
  }

  lookup(
    params: TranslationCacheLookupKey,
    now = Date.now()
  ): CachedTranslationOutput | null {
    if (!this.config.enabled) return null;
    const normalized = normalizeCacheText(params.text);
    if (!normalized || normalized.length > MAX_CACHED_TEXT_CHARS) return null;

    const key = buildTranslationCacheKey(params);
    const entry = this.entries.get(key);
    if (!entry) return null;

    if (isEntryExpired(entry, this.config.ttlDays, now)) {
      this.deleteEntryInMemory(key);
      this.markDelete(key);
      this.scheduleFlush();
      this.emitChange();
      return null;
    }

    // Refresh O(1) LRU order (delete + re-insert at Map tail)
    const updated: CachedTranslationEntry = {
      ...entry,
      lastHitAt: now,
      hitCount: entry.hitCount + 1,
    };
    this.setEntryInMemory(key, updated);

    this.sessionHits += 1;
    this.totalHits += 1;
    this.savedChars += normalized.length;
    this.lastHitAt = now;

    this.markUpsert(updated);
    this.pendingStatsDirty = true;
    this.scheduleFlush();
    this.emitChange();

    return {
      service_id: updated.serviceId,
      service_name: updated.serviceName || "",
      translation: updated.translation,
      source_language: updated.detectedSourceLang,
      target_language: updated.targetLanguage,
      data: updated.data || "",
      service_link: updated.serviceLink || "",
      error: null,
      from_cache: true,
      ...(updated.glossaryAppliedCount
        ? { glossary_applied_count: updated.glossaryAppliedCount }
        : {}),
    };
  }

  store(
    params: TranslationCacheLookupKey,
    output: TranslationOutput,
    now = Date.now()
  ): boolean {
    if (!this.config.enabled) return false;
    if (output.error || !output.translation || !output.translation.trim()) return false;

    const normalized = normalizeCacheText(params.text);
    if (!normalized || normalized.length > MAX_CACHED_TEXT_CHARS) return false;

    const key = buildTranslationCacheKey(params);
    const existing = this.entries.get(key);

    const entry: CachedTranslationEntry = {
      key,
      serviceId: output.service_id || params.serviceId,
      serviceName: output.service_name || "",
      fromLang: params.fromLang,
      toLang: params.toLang,
      sourceText: normalized,
      translation: output.translation,
      detectedSourceLang: output.source_language || params.fromLang,
      targetLanguage: output.target_language || params.toLang,
      data: output.data || "",
      serviceLink: output.service_link || "",
      createdAt: now,
      lastHitAt: now,
      hitCount: existing?.hitCount ?? 0,
      ...(output.glossary_applied_count
        ? { glossaryAppliedCount: output.glossary_applied_count }
        : {}),
    };

    this.setEntryInMemory(key, entry);
    this.markUpsert(entry);
    this.evictOverflow(true);
    this.scheduleFlush();
    this.emitChange();
    return true;
  }

  removeEntry(key: string): boolean {
    const deleted = this.deleteEntryInMemory(key);
    if (deleted) {
      this.markDelete(key);
      this.scheduleFlush();
      this.emitChange();
    }
    return deleted;
  }

  clear(filter?: { serviceId?: number }): number {
    let removed = 0;
    if (typeof filter?.serviceId === "number") {
      const targetId = filter.serviceId;
      for (const [k, entry] of this.entries.entries()) {
        if (entry.serviceId === targetId) {
          this.deleteEntryInMemory(k);
          removed += 1;
        }
      }
      if (removed > 0) {
        this.markClearService(targetId);
        this.scheduleFlush();
        this.emitChange();
      }
      return removed;
    }

    removed = this.entries.size;
    this.clearEntriesInMemory();
    this.totalHits = 0;
    this.sessionHits = 0;
    this.savedChars = 0;
    this.lastHitAt = null;
    this.markClearAll();
    this.scheduleFlush();
    this.emitChange();
    return removed;
  }

  listEntries(limit = 50, query = ""): CachedTranslationEntry[] {
    const now = Date.now();
    this.maybeAutoPrune(now);

    const safeLimit = Math.max(1, limit);
    const q = query.trim().toLowerCase();
    const values = Array.from(this.entries.values());
    const result: CachedTranslationEntry[] = [];

    for (let i = values.length - 1; i >= 0 && result.length < safeLimit; i--) {
      const entry = values[i];
      if (isEntryExpired(entry, this.config.ttlDays, now)) continue;
      if (
        !q ||
        entry.sourceText.toLowerCase().includes(q) ||
        entry.translation.toLowerCase().includes(q)
      ) {
        result.push(entry);
      }
    }
    return result;
  }

  getStats(): TranslationCacheStats {
    this.maybeAutoPrune(Date.now());
    return {
      enabled: this.config.enabled,
      maxEntries: this.config.maxEntries,
      ttlDays: this.config.ttlDays,
      entriesCount: this.entries.size,
      estimatedBytes: this.estimatedBytes,
      sessionHits: this.sessionHits,
      totalHits: this.totalHits,
      savedChars: this.savedChars,
      lastHitAt: this.lastHitAt,
      backend: this.adapter?.backendId ?? "memory",
      hydrated: this.hydrated,
    };
  }

  exportSnapshot(): {
    config: TranslationCacheConfig;
    state: TranslationCacheStoreState;
  } {
    this.pruneExpired();
    return {
      config: { ...this.config },
      state: {
        version: 1,
        entries: Array.from(this.entries.values()).map((entry) => ({ ...entry })),
        totalHits: this.totalHits,
        savedChars: this.savedChars,
        lastHitAt: this.lastHitAt,
      },
    };
  }

  restoreSnapshot(
    snapshot: {
      config?: Partial<TranslationCacheConfig>;
      state?: Partial<TranslationCacheStoreState>;
    },
    strategy: "merge" | "replace"
  ): { importedCount: number } {
    if (!this.hydrated) {
      this.preHydrationConfigTouched = true;
    }

    if (snapshot.config && typeof snapshot.config === "object") {
      this.config = sanitizeTranslationCacheConfig(
        strategy === "replace" ? snapshot.config : { ...this.config, ...snapshot.config }
      );
      this.pendingConfigDirty = true;
    }

    if (strategy === "replace") {
      this.clearEntriesInMemory();
      this.totalHits = 0;
      this.sessionHits = 0;
      this.savedChars = 0;
      this.lastHitAt = null;
      this.markClearAll();
    }

    let importedCount = 0;
    const rawEntries = Array.isArray(snapshot.state?.entries) ? snapshot.state.entries : [];
    const now = Date.now();

    for (const candidate of rawEntries) {
      if (!candidate || typeof candidate !== "object") continue;
      if (
        typeof candidate.key !== "string" ||
        !candidate.key.trim() ||
        typeof candidate.sourceText !== "string" ||
        typeof candidate.translation !== "string" ||
        !candidate.translation.trim()
      ) {
        continue;
      }
      const entry: CachedTranslationEntry = {
        key: candidate.key,
        serviceId: typeof candidate.serviceId === "number" ? candidate.serviceId : 0,
        serviceName: typeof candidate.serviceName === "string" ? candidate.serviceName : "",
        fromLang: typeof candidate.fromLang === "number" ? candidate.fromLang : 0,
        toLang: typeof candidate.toLang === "number" ? candidate.toLang : 0,
        sourceText: candidate.sourceText,
        translation: candidate.translation,
        detectedSourceLang:
          typeof candidate.detectedSourceLang === "number" ? candidate.detectedSourceLang : 0,
        targetLanguage:
          typeof candidate.targetLanguage === "number" ? candidate.targetLanguage : 0,
        data: typeof candidate.data === "string" ? candidate.data : "",
        serviceLink: typeof candidate.serviceLink === "string" ? candidate.serviceLink : "",
        createdAt:
          typeof candidate.createdAt === "number" && Number.isFinite(candidate.createdAt)
            ? candidate.createdAt
            : now,
        lastHitAt:
          typeof candidate.lastHitAt === "number" && Number.isFinite(candidate.lastHitAt)
            ? candidate.lastHitAt
            : now,
        hitCount:
          typeof candidate.hitCount === "number" && Number.isFinite(candidate.hitCount)
            ? Math.max(0, Math.floor(candidate.hitCount))
            : 0,
        ...(typeof candidate.glossaryAppliedCount === "number" &&
        candidate.glossaryAppliedCount > 0
          ? { glossaryAppliedCount: candidate.glossaryAppliedCount }
          : {}),
      };

      if (isEntryExpired(entry, this.config.ttlDays, now)) continue;

      const existing = this.entries.get(entry.key);
      if (existing && strategy === "merge") {
        const preferred = entry.lastHitAt >= existing.lastHitAt ? entry : existing;
        const merged: CachedTranslationEntry = {
          ...preferred,
          hitCount: Math.max(existing.hitCount, entry.hitCount),
        };
        this.setEntryInMemory(entry.key, merged);
        this.markUpsert(merged);
      } else {
        this.setEntryInMemory(entry.key, entry);
        this.markUpsert(entry);
      }
      importedCount += 1;
    }

    if (snapshot.state) {
      const incomingHits =
        typeof snapshot.state.totalHits === "number" &&
        Number.isFinite(snapshot.state.totalHits)
          ? Math.max(0, Math.floor(snapshot.state.totalHits))
          : 0;
      const incomingSaved =
        typeof snapshot.state.savedChars === "number" &&
        Number.isFinite(snapshot.state.savedChars)
          ? Math.max(0, Math.floor(snapshot.state.savedChars))
          : 0;
      const incomingLastHit =
        typeof snapshot.state.lastHitAt === "number" &&
        Number.isFinite(snapshot.state.lastHitAt)
          ? snapshot.state.lastHitAt
          : null;

      if (strategy === "replace") {
        this.totalHits = incomingHits;
        this.savedChars = incomingSaved;
        this.lastHitAt = incomingLastHit;
      } else {
        this.totalHits = Math.max(this.totalHits, incomingHits);
        this.savedChars = Math.max(this.savedChars, incomingSaved);
        if (incomingLastHit !== null) {
          this.lastHitAt =
            this.lastHitAt !== null
              ? Math.max(this.lastHitAt, incomingLastHit)
              : incomingLastHit;
        }
      }
      this.pendingStatsDirty = true;
    }

    this.pruneExpired(now);
    this.evictOverflow(true);
    this.scheduleFlush();
    this.emitChange();
    return { importedCount };
  }
}

export const translationCache = new LocalTranslationCache({ persist: true });

export function lookupCachedTranslation(
  params: TranslationCacheLookupKey
): CachedTranslationOutput | null {
  return translationCache.lookup(params);
}

export function storeCachedTranslation(
  params: TranslationCacheLookupKey,
  output: TranslationOutput
): boolean {
  return translationCache.store(params, output);
}

export function hasCachedTranslation(params: TranslationCacheLookupKey): boolean {
  return translationCache.has(params);
}

export function clearTranslationCache(filter?: { serviceId?: number }): number {
  return translationCache.clear(filter);
}

export function getTranslationCacheStats(): TranslationCacheStats {
  return translationCache.getStats();
}

export function flushTranslationCache(): Promise<void> {
  return translationCache.flush();
}

export function waitForTranslationCacheReady(): Promise<void> {
  return translationCache.whenReady();
}

export function getEmptyTranslationCacheState(): TranslationCacheStoreState {
  return { ...EMPTY_STATE, entries: [] };
}
