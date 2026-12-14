import test from "node:test";
import assert from "node:assert/strict";
import {
  LocalTranslationCache,
  MAX_TRANSLATION_CACHE_ENTRIES,
  buildTranslationCacheKey,
  estimateTranslationCacheEntryBytes,
  sanitizeTranslationCacheConfig,
  type CachedTranslationEntry,
  type TranslationCacheFlushDelta,
  type TranslationCacheLoadedData,
  type TranslationCacheStorageAdapter,
} from "./translationCache";
import { MemoryTranslationCacheAdapter } from "./translationCacheStorage";

class InstrumentedAdapter implements TranslationCacheStorageAdapter {
  readonly backendId = "indexeddb" as const;
  private inner = new MemoryTranslationCacheAdapter();
  deltas: TranslationCacheFlushDelta[] = [];
  loadCalls = 0;
  failNextApplyCount = 0;
  delayMs = 0;
  onApplyStart?: () => void;

  async loadAll(): Promise<TranslationCacheLoadedData> {
    this.loadCalls += 1;
    if (this.delayMs > 0) {
      await new Promise((r) => setTimeout(r, this.delayMs));
    }
    return this.inner.loadAll();
  }

  async applyDelta(delta: TranslationCacheFlushDelta): Promise<void> {
    this.onApplyStart?.();
    if (this.delayMs > 0) {
      await new Promise((r) => setTimeout(r, this.delayMs));
    }
    if (this.failNextApplyCount > 0) {
      this.failNextApplyCount -= 1;
      throw new Error("Simulated transient storage error");
    }
    this.deltas.push({
      clearAll: delta.clearAll,
      clearServiceIds: [...delta.clearServiceIds],
      deletes: [...delta.deletes],
      upserts: delta.upserts.map((u) => ({ ...u })),
      ...(delta.config ? { config: { ...delta.config } } : {}),
      ...(delta.stats ? { stats: { ...delta.stats } } : {}),
    });
    await this.inner.applyDelta(delta);
  }

  storedSize(): number {
    return this.inner.size();
  }
}

function makeOutput(serviceId: number, translation: string) {
  return {
    service_id: serviceId,
    service_name: `Service ${serviceId}`,
    translation,
    source_language: 17,
    target_language: 44,
    data: "",
    service_link: "",
    error: null,
  };
}

test("translationCache — stores, reuses identical queries by (text, pair, engine), and isolates different engines/pairs", () => {
  const cache = new LocalTranslationCache({ persist: false });

  const keyA = { serviceId: 1, fromLang: 17, toLang: 44, text: "Hello world!" };
  assert.equal(cache.lookup(keyA), null);

  const stored = cache.store(keyA, {
    service_id: 1,
    service_name: "Google Translate",
    translation: "Olá mundo!",
    source_language: 17,
    target_language: 44,
    data: "",
    service_link: "",
    error: null,
  });
  assert.equal(stored, true);

  // Same text with trailing whitespace normalizes to same key
  const hit = cache.lookup({ ...keyA, text: "  Hello world! \r\n" });
  assert.ok(hit);
  assert.equal(hit.translation, "Olá mundo!");
  assert.equal(hit.from_cache, true);

  // Different engine misses
  assert.equal(cache.lookup({ ...keyA, serviceId: 2 }), null);
  // Different target language misses
  assert.equal(cache.lookup({ ...keyA, toLang: 19 }), null);

  const stats = cache.getStats();
  assert.equal(stats.entriesCount, 1);
  assert.equal(stats.sessionHits, 1);
  assert.equal(stats.totalHits, 1);
  assert.equal(stats.savedChars, "Hello world!".length);
});

test("translationCache — enforces LRU eviction, TTL expiration, skips error outputs, and supports clear()", () => {
  const cache = new LocalTranslationCache({
    persist: false,
    config: { enabled: true, maxEntries: 50, ttlDays: 7 },
  });

  // Never caches error responses or empty translations
  assert.equal(
    cache.store(
      { serviceId: 1, fromLang: 1, toLang: 44, text: "err" },
      {
        service_id: 1,
        service_name: "Google",
        translation: "",
        source_language: 1,
        target_language: 44,
        data: "",
        service_link: "",
        error: "HTTP 500",
      }
    ),
    false
  );

  const t0 = 1_700_000_000_000;
  cache.store(
    { serviceId: 1, fromLang: 1, toLang: 44, text: "alpha" },
    {
      service_id: 1,
      service_name: "Google",
      translation: "alfa",
      source_language: 17,
      target_language: 44,
      data: "",
      service_link: "",
      error: null,
    },
    t0
  );
  cache.store(
    { serviceId: 2, fromLang: 1, toLang: 44, text: "beta" },
    {
      service_id: 2,
      service_name: "DeepL",
      translation: "beta-pt",
      source_language: 17,
      target_language: 44,
      data: "",
      service_link: "",
      error: null,
    },
    t0
  );

  // Still valid 6 days later
  assert.ok(cache.lookup({ serviceId: 1, fromLang: 1, toLang: 44, text: "alpha" }, t0 + 6 * 86_400_000));
  // Expired 8 days later
  assert.equal(
    cache.lookup({ serviceId: 1, fromLang: 1, toLang: 44, text: "alpha" }, t0 + 8 * 86_400_000),
    null
  );

  // Per-service clear + full clear
  assert.equal(cache.clear({ serviceId: 2 }), 1);
  assert.equal(cache.getStats().entriesCount, 0);

  // Config sanitization clamps bounds safely (up to 100,000)
  const cfg = sanitizeTranslationCacheConfig({ enabled: true, maxEntries: 10, ttlDays: 999 });
  assert.equal(cfg.maxEntries, 50);
  assert.equal(cfg.ttlDays, 365);

  const cfgHigh = sanitizeTranslationCacheConfig({ maxEntries: 250_000 });
  assert.equal(cfgHigh.maxEntries, MAX_TRANSLATION_CACHE_ENTRIES);

  const cfg50k = sanitizeTranslationCacheConfig({ maxEntries: 50_000 });
  assert.equal(cfg50k.maxEntries, 50_000);

  assert.equal(
    buildTranslationCacheKey({ serviceId: 3, fromLang: 1, toLang: 44, text: "  hi\r\n" }),
    "3|1|44|hi"
  );
});

test("translationCache — coalesces rapid mutations into a single debounced delta flush containing only dirty rows", async () => {
  const adapter = new InstrumentedAdapter();
  const cache = new LocalTranslationCache({
    persist: true,
    adapter,
    flushDebounceMs: 35,
    flushMaxWaitMs: 250,
    config: { enabled: true, maxEntries: 500, ttlDays: 30 },
  });
  await cache.whenReady();

  const t0 = 1_750_000_000_000;
  for (let i = 0; i < 120; i++) {
    cache.store(
      { serviceId: 1, fromLang: 17, toLang: 44, text: `item-${i}` },
      makeOutput(1, `traducao-${i}`),
      t0 + i
    );
  }
  // Remove one before debounce fires: it should vanish from upserts and appear in deletes
  const deletedKey = buildTranslationCacheKey({
    serviceId: 1,
    fromLang: 17,
    toLang: 44,
    text: "item-10",
  });
  assert.equal(cache.removeEntry(deletedKey), true);

  // Before debounce expires, zero writes have been pushed synchronously
  assert.equal(adapter.deltas.length, 0);

  // Wait past debounce window
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(adapter.deltas.length, 1);
  assert.equal(adapter.deltas[0].upserts.length, 119);
  assert.deepEqual(adapter.deltas[0].deletes, [deletedKey]);
  assert.equal(adapter.storedSize(), 119);

  // Now perform a single lookup hit: ONLY that 1 entry + stats should flush (not all 119!)
  const hit = cache.lookup(
    { serviceId: 1, fromLang: 17, toLang: 44, text: "item-5" },
    t0 + 5_000
  );
  assert.ok(hit);
  await cache.flush();

  assert.equal(adapter.deltas.length, 2);
  assert.equal(adapter.deltas[1].upserts.length, 1);
  assert.equal(adapter.deltas[1].upserts[0].sourceText, "item-5");
  assert.equal(adapter.deltas[1].upserts[0].hitCount, 1);
  assert.equal(adapter.deltas[1].stats?.totalHits, 1);

  await cache.dispose();
});

test("translationCache — single-flight serialized flush queues concurrent mutations and recovers from transient errors", async () => {
  const adapter = new InstrumentedAdapter();
  adapter.delayMs = 25;
  const cache = new LocalTranslationCache({
    persist: true,
    adapter,
    flushDebounceMs: 500,
    flushMaxWaitMs: 2_000,
  });
  await cache.whenReady();

  const t0 = 1_750_000_100_000;
  cache.store(
    { serviceId: 1, fromLang: 17, toLang: 44, text: "first" },
    makeOutput(1, "primeiro"),
    t0
  );

  // Inject a mutation while the first flush is actively in flight
  let injected = false;
  adapter.onApplyStart = () => {
    if (!injected) {
      injected = true;
      cache.store(
        { serviceId: 1, fromLang: 17, toLang: 44, text: "second-in-flight" },
        makeOutput(1, "segundo"),
        t0 + 10
      );
    }
  };

  await cache.flush();
  assert.equal(adapter.storedSize(), 2);
  assert.equal(cache.getBackendInfo().pendingWrites, 0);

  // Transient error must re-queue the failed delta without losing data
  adapter.onApplyStart = undefined;
  adapter.delayMs = 0;
  adapter.failNextApplyCount = 1;

  cache.store(
    { serviceId: 1, fromLang: 17, toLang: 44, text: "resilient" },
    makeOutput(1, "resiliente"),
    t0 + 20
  );

  await assert.rejects(() => cache.flush(), /Simulated transient storage error/);
  assert.ok(cache.getBackendInfo().pendingWrites >= 1);
  assert.equal(adapter.storedSize(), 2);

  // Retry succeeds and persists the previously failed entry
  await cache.flush();
  assert.equal(adapter.storedSize(), 3);
  assert.equal(cache.getBackendInfo().pendingWrites, 0);

  await cache.dispose();
});

test("translationCache — round-trips persisted entries, stats, config, and exact LRU order across reload", async () => {
  const adapter = new InstrumentedAdapter();
  const cacheA = new LocalTranslationCache({
    persist: true,
    adapter,
    flushDebounceMs: 500,
    config: { enabled: true, maxEntries: 50, ttlDays: 0 },
  });
  await cacheA.whenReady();
  cacheA.setConfig({ maxEntries: 50, ttlDays: 0 });

  const t0 = 1_750_000_200_000;
  for (let i = 0; i < 50; i++) {
    cacheA.store(
      { serviceId: 1, fromLang: 17, toLang: 44, text: `word-${i}` },
      makeOutput(1, `palavra-${i}`),
      t0 + i * 10
    );
  }

  // Promote word-0 to MRU via lookup so word-1 becomes the oldest LRU entry
  const promoted = cacheA.lookup(
    { serviceId: 1, fromLang: 17, toLang: 44, text: "word-0" },
    t0 + 10_000
  );
  assert.ok(promoted);
  await cacheA.flush();
  await cacheA.dispose();

  // Hydrate brand-new instance from the same persistent adapter
  const cacheB = new LocalTranslationCache({
    persist: true,
    adapter,
    flushDebounceMs: 500,
  });
  await cacheB.whenReady();

  assert.equal(cacheB.getConfig().maxEntries, 50);
  assert.equal(cacheB.getConfig().ttlDays, 0);
  const statsB = cacheB.getStats();
  assert.equal(statsB.entriesCount, 50);
  assert.equal(statsB.totalHits, 1);
  assert.equal(statsB.savedChars, "word-0".length);
  assert.equal(statsB.backend, "indexeddb");
  assert.equal(statsB.hydrated, true);

  // Inserting one more entry must evict word-1 (oldest), NOT word-0 (promoted MRU)
  cacheB.store(
    { serviceId: 1, fromLang: 17, toLang: 44, text: "word-50" },
    makeOutput(1, "palavra-50"),
    t0 + 20_000
  );
  assert.equal(
    cacheB.has({ serviceId: 1, fromLang: 17, toLang: 44, text: "word-1" }),
    false
  );
  assert.equal(
    cacheB.has({ serviceId: 1, fromLang: 17, toLang: 44, text: "word-0" }),
    true
  );

  await cacheB.dispose();
});

test("translationCache — safely migrates legacy localStorage data once and cleans up only after commit succeeds", async () => {
  const now = Date.now();
  const legacyEntry: CachedTranslationEntry = {
    key: buildTranslationCacheKey({
      serviceId: 1,
      fromLang: 17,
      toLang: 44,
      text: "legacy phrase",
    }),
    serviceId: 1,
    serviceName: "Google",
    fromLang: 17,
    toLang: 44,
    sourceText: "legacy phrase",
    translation: "frase legada",
    detectedSourceLang: 17,
    targetLanguage: 44,
    data: "",
    serviceLink: "",
    createdAt: now - 1_000,
    lastHitAt: now - 500,
    hitCount: 3,
  };

  let legacyCleanedCount = 0;
  const adapter = new InstrumentedAdapter();
  adapter.failNextApplyCount = 1; // First flush during migration fails!

  const cache = new LocalTranslationCache({
    persist: true,
    adapter,
    flushDebounceMs: 500,
    legacyReader: () => ({
      config: { enabled: true, maxEntries: 10_000, ttlDays: 60 },
      entries: [legacyEntry],
      stats: { totalHits: 9, savedChars: 240, lastHitAt: now - 500 },
    }),
    legacyCleaner: () => {
      legacyCleanedCount += 1;
    },
  });
  await cache.whenReady();

  // Because initial commit failed, legacy data MUST still be preserved in localStorage
  assert.equal(legacyCleanedCount, 0);
  assert.equal(cache.getStats().entriesCount, 1);
  assert.equal(cache.getConfig().maxEntries, 10_000);
  assert.equal(cache.getBackendInfo().migratedLegacyCount, 1);

  // Next flush succeeds -> commits to async backend AND removes legacy localStorage keys
  await cache.flush();
  assert.equal(legacyCleanedCount, 1);
  assert.equal(adapter.storedSize(), 1);

  const hit = cache.lookup({
    serviceId: 1,
    fromLang: 17,
    toLang: 44,
    text: "legacy phrase",
  });
  assert.equal(hit?.translation, "frase legada");

  await cache.dispose();
});

test("translationCache — scales smoothly to 50,000 entries with O(1) stats, fast listEntries, and exact byte accounting", async () => {
  const adapter = new InstrumentedAdapter();
  const cache = new LocalTranslationCache({
    persist: true,
    adapter,
    flushDebounceMs: 5_000,
    flushMaxWaitMs: 10_000,
    config: { enabled: true, maxEntries: 50_000, ttlDays: 0 },
  });
  await cache.whenReady();

  const total = 50_000;
  const t0 = 1_750_000_500_000;
  const started = performance.now();

  for (let i = 0; i < total; i++) {
    cache.store(
      { serviceId: 1, fromLang: 17, toLang: 44, text: `sentence-${i}` },
      makeOutput(1, `frase-${i}`),
      t0 + i
    );
  }

  // 1,000 hot LRU lookups + 50 O(1) getStats() calls
  for (let i = 0; i < 1_000; i++) {
    const res = cache.lookup(
      { serviceId: 1, fromLang: 17, toLang: 44, text: `sentence-${i * 49}` },
      t0 + total + i
    );
    assert.ok(res);
  }
  for (let i = 0; i < 50; i++) {
    const s = cache.getStats();
    assert.equal(s.entriesCount, total);
  }

  const recent = cache.listEntries(20);
  assert.equal(recent.length, 20);
  assert.equal(recent[0].sourceText, `sentence-${999 * 49}`);

  const filtered = cache.listEntries(10, "sentence-49999");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].translation, "frase-49999");

  const elapsedMs = performance.now() - started;
  assert.ok(
    elapsedMs < 3_000,
    `50k LRU operations took too long: ${elapsedMs.toFixed(1)}ms`
  );

  // Verify O(1) incremental byte counter matches exact sum of all 50,000 entries
  const snapshot = cache.exportSnapshot();
  let exactBytes = 0;
  for (const entry of snapshot.state.entries) {
    exactBytes += estimateTranslationCacheEntryBytes(entry);
  }
  assert.equal(cache.getStats().estimatedBytes, exactBytes);

  // Overflow eviction at 50,000 cap
  for (let i = 0; i < 10; i++) {
    cache.store(
      { serviceId: 1, fromLang: 17, toLang: 44, text: `overflow-${i}` },
      makeOutput(1, `excesso-${i}`),
      t0 + total + 10_000 + i
    );
  }
  assert.equal(cache.getStats().entriesCount, 50_000);

  await cache.flush();
  assert.equal(adapter.storedSize(), 50_000);
  await cache.dispose();
});

test("translationCache — exportSnapshot and restoreSnapshot persist deltas cleanly across merge and replace", async () => {
  const adapter = new InstrumentedAdapter();
  const cache = new LocalTranslationCache({
    persist: true,
    adapter,
    flushDebounceMs: 500,
  });
  await cache.whenReady();

  const t0 = Date.now();
  cache.store(
    { serviceId: 1, fromLang: 17, toLang: 44, text: "keep-me" },
    makeOutput(1, "mantenha"),
    t0
  );
  await cache.flush();

  const backup = cache.exportSnapshot();
  cache.clear();
  await cache.flush();
  assert.equal(adapter.storedSize(), 0);

  const restored = cache.restoreSnapshot(backup, "replace");
  assert.equal(restored.importedCount, 1);
  await cache.flush();
  assert.equal(adapter.storedSize(), 1);

  const fresh = new LocalTranslationCache({ persist: true, adapter, flushDebounceMs: 500 });
  await fresh.whenReady();
  assert.equal(
    fresh.lookup({ serviceId: 1, fromLang: 17, toLang: 44, text: "keep-me" })?.translation,
    "mantenha"
  );

  await cache.dispose();
  await fresh.dispose();
});
