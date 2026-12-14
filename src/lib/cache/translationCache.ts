import type { TranslationOutput } from "@/types/hibi";

export const TRANSLATION_CACHE_STORAGE_KEY = "hibi:translation-cache:v1";
export const TRANSLATION_CACHE_CONFIG_KEY = "hibi:translation-cache-config:v1";
export const MAX_CACHED_TEXT_CHARS = 12_000;

export interface TranslationCacheConfig {
  enabled: boolean;
  maxEntries: number;
  ttlDays: number; // 0 = never expire
}

export const DEFAULT_TRANSLATION_CACHE_CONFIG: TranslationCacheConfig = {
  enabled: true,
  maxEntries: 500,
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
  const enabled = typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_TRANSLATION_CACHE_CONFIG.enabled;
  const maxEntriesRaw = Number(raw?.maxEntries);
  const maxEntries = Number.isFinite(maxEntriesRaw)
    ? Math.max(50, Math.min(5000, Math.round(maxEntriesRaw)))
    : DEFAULT_TRANSLATION_CACHE_CONFIG.maxEntries;
  const ttlRaw = Number(raw?.ttlDays);
  const ttlDays = Number.isFinite(ttlRaw)
    ? Math.max(0, Math.min(365, Math.round(ttlRaw)))
    : DEFAULT_TRANSLATION_CACHE_CONFIG.ttlDays;
  return { enabled, maxEntries, ttlDays };
}

function isEntryExpired(entry: CachedTranslationEntry, ttlDays: number, now: number): boolean {
  if (ttlDays <= 0) return false;
  const maxAgeMs = ttlDays * 24 * 60 * 60 * 1000;
  return now - entry.createdAt > maxAgeMs;
}

function estimateEntryBytes(entry: CachedTranslationEntry): number {
  return (
    (entry.key.length +
      entry.sourceText.length +
      entry.translation.length +
      (entry.data?.length ?? 0)) *
      2 +
    128
  );
}

export class LocalTranslationCache {
  private config: TranslationCacheConfig = { ...DEFAULT_TRANSLATION_CACHE_CONFIG };
  private entries = new Map<string, CachedTranslationEntry>();
  private totalHits = 0;
  private sessionHits = 0;
  private savedChars = 0;
  private lastHitAt: number | null = null;
  private listeners = new Set<CacheListener>();
  private hydrated = false;
  private storageListenerAttached = false;
  private persistEnabled: boolean;

  constructor(options?: { persist?: boolean; config?: Partial<TranslationCacheConfig> }) {
    this.persistEnabled = options?.persist ?? true;
    if (options?.config) {
      this.config = sanitizeTranslationCacheConfig(options.config);
    }
  }

  private hydrateFromStorage(): void {
    if (!this.persistEnabled || typeof window === "undefined") return;

    try {
      const rawCfg = window.localStorage.getItem(TRANSLATION_CACHE_CONFIG_KEY);
      if (rawCfg) {
        const parsedCfg: unknown = JSON.parse(rawCfg);
        if (parsedCfg && typeof parsedCfg === "object") {
          this.config = sanitizeTranslationCacheConfig(parsedCfg as Partial<TranslationCacheConfig>);
        }
      } else {
        this.config = { ...DEFAULT_TRANSLATION_CACHE_CONFIG };
      }
    } catch {
      // Ignore malformed storage
    }

    try {
      const raw = window.localStorage.getItem(TRANSLATION_CACHE_STORAGE_KEY);
      this.entries.clear();
      if (!raw) {
        this.totalHits = 0;
        this.savedChars = 0;
        this.lastHitAt = null;
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      const obj = parsed as Partial<TranslationCacheStoreState>;
      const now = Date.now();
      if (Array.isArray(obj.entries)) {
        for (const item of obj.entries) {
          if (
            item &&
            typeof item === "object" &&
            typeof item.key === "string" &&
            typeof item.translation === "string" &&
            typeof item.sourceText === "string" &&
            typeof item.serviceId === "number" &&
            typeof item.fromLang === "number" &&
            typeof item.toLang === "number"
          ) {
            if (!isEntryExpired(item, this.config.ttlDays, now)) {
              this.entries.set(item.key, item);
            }
          }
        }
      }
      this.totalHits = typeof obj.totalHits === "number" && Number.isFinite(obj.totalHits) ? Math.max(0, obj.totalHits) : 0;
      this.savedChars = typeof obj.savedChars === "number" && Number.isFinite(obj.savedChars) ? Math.max(0, obj.savedChars) : 0;
      this.lastHitAt = typeof obj.lastHitAt === "number" && Number.isFinite(obj.lastHitAt) ? obj.lastHitAt : null;
      this.evictOverflow();
    } catch {
      this.entries.clear();
    }
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    this.hydrateFromStorage();

    if (
      this.persistEnabled &&
      !this.storageListenerAttached &&
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
    ) {
      this.storageListenerAttached = true;
      window.addEventListener("storage", (ev: StorageEvent) => {
        if (
          ev.key === null ||
          ev.key === TRANSLATION_CACHE_STORAGE_KEY ||
          ev.key === TRANSLATION_CACHE_CONFIG_KEY
        ) {
          this.hydrateFromStorage();
          this.emitChange();
        }
      });
    }
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private persist(): void {
    if (!this.persistEnabled || typeof window === "undefined") return;
    const serialize = (): string => {
      const state: TranslationCacheStoreState = {
        version: 1,
        entries: Array.from(this.entries.values()),
        totalHits: this.totalHits,
        savedChars: this.savedChars,
        lastHitAt: this.lastHitAt,
      };
      return JSON.stringify(state);
    };
    try {
      window.localStorage.setItem(TRANSLATION_CACHE_STORAGE_KEY, serialize());
    } catch {
      // QuotaExceededError fallback: drop oldest 25% of entries and retry once
      const dropCount = Math.max(1, Math.ceil(this.entries.size * 0.25));
      const keys = Array.from(this.entries.keys());
      for (let i = 0; i < dropCount && i < keys.length; i++) {
        this.entries.delete(keys[i]);
      }
      try {
        window.localStorage.setItem(TRANSLATION_CACHE_STORAGE_KEY, serialize());
      } catch {
        // Storage unavailable
      }
    }
  }

  private persistConfig(): void {
    if (!this.persistEnabled || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(TRANSLATION_CACHE_CONFIG_KEY, JSON.stringify(this.config));
    } catch {
      // Ignore storage error
    }
  }

  private evictOverflow(): void {
    while (this.entries.size > this.config.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  subscribe(listener: CacheListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getConfig(): TranslationCacheConfig {
    this.ensureHydrated();
    return { ...this.config };
  }

  setConfig(patch: Partial<TranslationCacheConfig>): TranslationCacheConfig {
    this.ensureHydrated();
    this.config = sanitizeTranslationCacheConfig({ ...this.config, ...patch });
    this.pruneExpired();
    this.evictOverflow();
    this.persistConfig();
    this.persist();
    this.emitChange();
    return { ...this.config };
  }

  pruneExpired(now = Date.now()): number {
    this.ensureHydrated();
    let removed = 0;
    for (const [k, entry] of this.entries.entries()) {
      if (isEntryExpired(entry, this.config.ttlDays, now)) {
        this.entries.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  has(params: TranslationCacheLookupKey, now = Date.now()): boolean {
    this.ensureHydrated();
    if (!this.config.enabled) return false;
    const normalized = normalizeCacheText(params.text);
    if (!normalized || normalized.length > MAX_CACHED_TEXT_CHARS) return false;
    const key = buildTranslationCacheKey(params);
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (isEntryExpired(entry, this.config.ttlDays, now)) {
      this.entries.delete(key);
      return false;
    }
    return true;
  }

  lookup(params: TranslationCacheLookupKey, now = Date.now()): CachedTranslationOutput | null {
    this.ensureHydrated();
    if (!this.config.enabled) return null;
    const normalized = normalizeCacheText(params.text);
    if (!normalized || normalized.length > MAX_CACHED_TEXT_CHARS) return null;

    const key = buildTranslationCacheKey(params);
    const entry = this.entries.get(key);
    if (!entry) return null;

    if (isEntryExpired(entry, this.config.ttlDays, now)) {
      this.entries.delete(key);
      this.persist();
      this.emitChange();
      return null;
    }

    // Refresh LRU order (delete + re-insert at Map tail)
    this.entries.delete(key);
    const updated: CachedTranslationEntry = {
      ...entry,
      lastHitAt: now,
      hitCount: entry.hitCount + 1,
    };
    this.entries.set(key, updated);

    this.sessionHits += 1;
    this.totalHits += 1;
    this.savedChars += normalized.length;
    this.lastHitAt = now;

    this.persist();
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
    this.ensureHydrated();
    if (!this.config.enabled) return false;
    if (output.error || !output.translation || !output.translation.trim()) return false;

    const normalized = normalizeCacheText(params.text);
    if (!normalized || normalized.length > MAX_CACHED_TEXT_CHARS) return false;

    const key = buildTranslationCacheKey(params);
    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
    }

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

    this.entries.set(key, entry);
    this.evictOverflow();
    this.persist();
    this.emitChange();
    return true;
  }

  removeEntry(key: string): boolean {
    this.ensureHydrated();
    const deleted = this.entries.delete(key);
    if (deleted) {
      this.persist();
      this.emitChange();
    }
    return deleted;
  }

  clear(filter?: { serviceId?: number }): number {
    this.ensureHydrated();
    let removed = 0;
    if (typeof filter?.serviceId === "number") {
      for (const [k, entry] of this.entries.entries()) {
        if (entry.serviceId === filter.serviceId) {
          this.entries.delete(k);
          removed += 1;
        }
      }
    } else {
      removed = this.entries.size;
      this.entries.clear();
      this.totalHits = 0;
      this.sessionHits = 0;
      this.savedChars = 0;
      this.lastHitAt = null;
    }

    if (removed > 0 || !filter?.serviceId) {
      this.persist();
      this.emitChange();
    }
    return removed;
  }

  listEntries(limit = 50, query = ""): CachedTranslationEntry[] {
    this.ensureHydrated();
    this.pruneExpired();
    const q = query.trim().toLowerCase();
    const all = Array.from(this.entries.values()).reverse();
    const filtered = q
      ? all.filter(
          (e) =>
            e.sourceText.toLowerCase().includes(q) ||
            e.translation.toLowerCase().includes(q)
        )
      : all;
    return filtered.slice(0, Math.max(1, limit));
  }

  getStats(): TranslationCacheStats {
    this.ensureHydrated();
    this.pruneExpired();
    let estimatedBytes = 0;
    for (const entry of this.entries.values()) {
      estimatedBytes += estimateEntryBytes(entry);
    }
    return {
      enabled: this.config.enabled,
      maxEntries: this.config.maxEntries,
      ttlDays: this.config.ttlDays,
      entriesCount: this.entries.size,
      estimatedBytes,
      sessionHits: this.sessionHits,
      totalHits: this.totalHits,
      savedChars: this.savedChars,
      lastHitAt: this.lastHitAt,
    };
  }

  exportSnapshot(): {
    config: TranslationCacheConfig;
    state: TranslationCacheStoreState;
  } {
    this.ensureHydrated();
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
    this.ensureHydrated();

    if (snapshot.config && typeof snapshot.config === "object") {
      this.config = sanitizeTranslationCacheConfig(
        strategy === "replace" ? snapshot.config : { ...this.config, ...snapshot.config }
      );
    }

    if (strategy === "replace") {
      this.entries.clear();
      this.totalHits = 0;
      this.sessionHits = 0;
      this.savedChars = 0;
      this.lastHitAt = null;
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
        targetLanguage: typeof candidate.targetLanguage === "number" ? candidate.targetLanguage : 0,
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
        // Keep whichever entry is fresher while accumulating hit count
        const preferred = entry.lastHitAt >= existing.lastHitAt ? entry : existing;
        this.entries.delete(entry.key);
        this.entries.set(entry.key, {
          ...preferred,
          hitCount: Math.max(existing.hitCount, entry.hitCount),
        });
      } else {
        this.entries.set(entry.key, entry);
      }
      importedCount += 1;
    }

    if (snapshot.state) {
      const incomingHits =
        typeof snapshot.state.totalHits === "number" && Number.isFinite(snapshot.state.totalHits)
          ? Math.max(0, Math.floor(snapshot.state.totalHits))
          : 0;
      const incomingSaved =
        typeof snapshot.state.savedChars === "number" && Number.isFinite(snapshot.state.savedChars)
          ? Math.max(0, Math.floor(snapshot.state.savedChars))
          : 0;
      const incomingLastHit =
        typeof snapshot.state.lastHitAt === "number" && Number.isFinite(snapshot.state.lastHitAt)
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
            this.lastHitAt !== null ? Math.max(this.lastHitAt, incomingLastHit) : incomingLastHit;
        }
      }
    }

    this.pruneExpired(now);
    this.evictOverflow();
    this.persistConfig();
    this.persist();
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

export function getEmptyTranslationCacheState(): TranslationCacheStoreState {
  return { ...EMPTY_STATE, entries: [] };
}
