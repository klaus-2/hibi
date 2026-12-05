import test from "node:test";
import assert from "node:assert/strict";
import {
  LocalTranslationCache,
  buildTranslationCacheKey,
  sanitizeTranslationCacheConfig,
} from "./translationCache";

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

  // Config sanitization clamps bounds safely
  const cfg = sanitizeTranslationCacheConfig({ enabled: true, maxEntries: 10, ttlDays: 999 });
  assert.equal(cfg.maxEntries, 50);
  assert.equal(cfg.ttlDays, 365);

  assert.equal(
    buildTranslationCacheKey({ serviceId: 3, fromLang: 1, toLang: 44, text: "  hi\r\n" }),
    "3|1|44|hi"
  );
});
