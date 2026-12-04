import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SINGLE_WORD_AUTO_LOOKUP,
  POPUP_ICONS_BASE_HEIGHT,
  POPUP_ICONS_EXPANDED_MAX_HEIGHT,
  POPUP_ICONS_EXPANDED_MAX_WIDTH,
  POPUP_ICONS_EXPANDED_MIN_HEIGHT,
  POPUP_ICONS_EXPANDED_MIN_WIDTH,
  SingleWordLookupCache,
  computePopupIconsWindowSize,
  extractOnlineDictionarySnippet,
  extractSingleWordCandidate,
  filterAccurateOfflineHits,
  isAutoLookupSurfaceEnabled,
  normalizeDictionaryOptions,
  normalizeSingleWordAutoLookup,
  shouldAutoLookupRunImmediately,
} from "./singleWordLookup";
import type { OfflineDictSearchMatch } from "./offlineDict/offlineDictTypes";

test("singleWordLookup — accepts clean single words across scripts and strips edge punctuation", () => {
  const r1 = extractSingleWordCandidate("  komorebi  ");
  assert.equal(r1.eligible, true);
  if (r1.eligible) {
    assert.equal(r1.word, "komorebi");
    assert.equal(r1.normalized, "komorebi");
    assert.equal(r1.isCjk, false);
  }

  const r2 = extractSingleWordCandidate("«Café»!");
  assert.equal(r2.eligible, true);
  if (r2.eligible) {
    assert.equal(r2.word, "Café");
    assert.equal(r2.normalized, "cafe");
  }

  const r3 = extractSingleWordCandidate("wabi-sabi");
  assert.equal(r3.eligible, true);
  if (r3.eligible) {
    assert.equal(r3.word, "wabi-sabi");
  }

  const r4 = extractSingleWordCandidate("don't");
  assert.equal(r4.eligible, true);

  // Single CJK ideograph qualifies even when minLength === 2
  const r5 = extractSingleWordCandidate("『猫』");
  assert.equal(r5.eligible, true);
  if (r5.eligible) {
    assert.equal(r5.word, "猫");
    assert.equal(r5.isCjk, true);
    assert.equal(r5.charCount, 1);
  }

  const r6 = extractSingleWordCandidate("木漏れ日");
  assert.equal(r6.eligible, true);
  if (r6.eligible) {
    assert.equal(r6.isCjk, true);
  }
});

test("singleWordLookup — rejects multi-word phrases, multiline text, URLs, emails, paths, numbers, and code tokens", () => {
  const cases: Array<[string, string]> = [
    ["", "empty"],
    ["   ", "empty"],
    ["hello\nworld", "multiline"],
    ["hello world", "multi-word"],
    ["bom dia", "multi-word"],
    ["https://hibi.app/docs", "url-or-email"],
    ["user@example.com", "url-or-email"],
    ["example.com", "url-or-email"],
    ["123456", "number-or-code"],
    ["#ff00aa", "number-or-code"],
    ["0xdeadbeef", "number-or-code"],
    ["snake_case_token", "number-or-code"],
    ["src/lib/app.ts", "number-or-code"],
    ["v2", "number-or-code"],
    ["a", "too-short"],
    ["!!!", "no-letters"],
    ["supercalifragilisticexpialidocioussupercalifragilistic", "too-long"],
  ];

  for (const [input, expectedReason] of cases) {
    const res = extractSingleWordCandidate(input);
    assert.equal(res.eligible, false, `Expected "${input}" to be rejected`);
    if (!res.eligible) {
      assert.equal(res.reason, expectedReason, `Mismatch reason for "${input}"`);
    }
  }
});

test("singleWordLookup — honors custom hyphen, length, and number/URL filter configuration", () => {
  const noHyphen = normalizeSingleWordAutoLookup({ includeHyphenated: false });
  const hyphenRes = extractSingleWordCandidate("wabi-sabi", noHyphen);
  assert.equal(hyphenRes.eligible, false);
  if (!hyphenRes.eligible) {
    assert.equal(hyphenRes.reason, "hyphen-disabled");
  }

  const strictLen = normalizeSingleWordAutoLookup({ minLength: 5, maxLength: 14 });
  assert.equal(extractSingleWordCandidate("casa", strictLen).eligible, false);
  assert.equal(extractSingleWordCandidate("saudade", strictLen).eligible, true);

  const allowAlnum = normalizeSingleWordAutoLookup({ ignoreNumbersAndUrls: false });
  assert.equal(extractSingleWordCandidate("gpt4", allowAlnum).eligible, true);
});

test("singleWordLookup — normalizes and clamps out-of-range or legacy options safely", () => {
  const normalized = normalizeSingleWordAutoLookup({
    enabled: false,
    triggerMode: "invalid" as unknown as "while-typing",
    sourceMode: "unknown" as unknown as "offline-only",
    debounceMs: 99999,
    minLength: -5,
    maxLength: 500,
    maxOfflineEntries: 25,
    preferredServiceId: -10,
  });

  assert.equal(normalized.enabled, false);
  assert.equal(normalized.triggerMode, DEFAULT_SINGLE_WORD_AUTO_LOOKUP.triggerMode);
  assert.equal(normalized.sourceMode, DEFAULT_SINGLE_WORD_AUTO_LOOKUP.sourceMode);
  assert.equal(normalized.debounceMs, 1500);
  assert.equal(normalized.minLength, 1);
  assert.equal(normalized.maxLength, 80);
  assert.equal(normalized.maxOfflineEntries, 6);
  assert.equal(normalized.preferredServiceId, null);

  const dictOpts = normalizeDictionaryOptions({ ShowServicesPane: false });
  assert.equal(dictOpts.ShowServicesPane, false);
  assert.equal(dictOpts.AutoLookup.enabled, true);
});

test("singleWordLookup — filters only high-precision offline hits and deduplicates entries", () => {
  const mkHit = (
    matchType: OfflineDictSearchMatch["matchType"],
    rowIndex: number,
    term: string
  ): OfflineDictSearchMatch => ({
    dictionaryId: "dict-1",
    dictionaryName: "Glossário",
    sourceLang: "EN",
    targetLang: "PT-BR",
    matchType,
    score: 100,
    entry: {
      rowIndex,
      term,
      definition: `Definição de ${term}`,
      synonyms: [],
      tags: [],
      extras: [],
    },
  });

  const hits = [
    mkHit("exact", 0, "debounce"),
    mkHit("exact", 0, "debounce"), // duplicate
    mkHit("synonym", 1, "atraso"),
    mkHit("prefix", 2, "debouncer"),
    mkHit("fuzzy", 3, "debance"),
    mkHit("definition", 4, "latency"),
  ];

  const filtered = filterAccurateOfflineHits(hits, 3);
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0].entry.term, "debounce");
  assert.equal(filtered[1].entry.term, "atraso");
});

test("singleWordLookup — extracts clean XSS-safe plain-text snippet from online dictionary HTML", () => {
  const html = `
    <div class="hibi-ai-search-result">
      <script>alert("xss")</script>
      <style>.x { color: red; }</style>
      <h3>Serendipity</h3>
      <p>The occurrence of finding &ldquo;valuable&rdquo; &amp; agreeable things by chance.</p>
      <p>Example: Pure serendipity led to the discovery.</p>
    </div>
  `;
  const snippet = extractOnlineDictionarySnippet(html, 200);
  assert.ok(!snippet.summary.includes("alert"));
  assert.ok(!snippet.summary.includes("<p>"));
  assert.ok(snippet.summary.includes("Serendipity"));
  assert.ok(snippet.summary.includes("& agreeable"));
  assert.equal(snippet.truncated, false);

  const short = extractOnlineDictionarySnippet(html, 40);
  assert.equal(short.truncated, true);
  assert.ok(short.summary.endsWith("…"));
});

test("singleWordLookup — bounded LRU cache honors eviction and TTL expiry", () => {
  const cache = new SingleWordLookupCache(4, 10_000);
  const base = {
    serviceId: 14,
    serviceName: "Wikipedia",
    html: "<p>ok</p>",
    snippet: { summary: "ok", lines: ["ok"], truncated: false },
    externalLink: "https://example.org",
    error: null,
  };

  for (let i = 0; i < 5; i++) {
    cache.set(SingleWordLookupCache.makeKey(14, 44, `word${i}`), {
      ...base,
      storedAt: 1000 + i,
    });
  }
  assert.equal(cache.size, 4);
  assert.equal(cache.get(SingleWordLookupCache.makeKey(14, 44, "word0"), 2000), null);
  assert.ok(cache.get(SingleWordLookupCache.makeKey(14, 44, "word4"), 2000));
  // Expired after TTL
  assert.equal(cache.get(SingleWordLookupCache.makeKey(14, 44, "word4"), 20_000), null);
});

test("singleWordLookup — enables Mouse Mode 0 popup-icons surface by default and respects per-surface toggles", () => {
  // Legacy config missing showInPopupIcons defaults to true
  const legacy = normalizeSingleWordAutoLookup({
    enabled: true,
    showInMainTranslator: false,
    showInPopup: false,
  });
  assert.equal(legacy.showInPopupIcons, true);
  assert.equal(isAutoLookupSurfaceEnabled(legacy, "main"), false);
  assert.equal(isAutoLookupSurfaceEnabled(legacy, "popup"), false);
  assert.equal(isAutoLookupSurfaceEnabled(legacy, "popup-icons"), true);

  // Explicit opt-out disables popup-icons while leaving popup enabled
  const iconBarOff = normalizeSingleWordAutoLookup({
    enabled: true,
    showInPopup: true,
    showInPopupIcons: false,
  });
  assert.equal(isAutoLookupSurfaceEnabled(iconBarOff, "popup"), true);
  assert.equal(isAutoLookupSurfaceEnabled(iconBarOff, "popup-icons"), false);

  // Master switch off disables every surface
  const masterOff = normalizeSingleWordAutoLookup({
    enabled: false,
    showInMainTranslator: true,
    showInPopup: true,
    showInPopupIcons: true,
  });
  assert.equal(isAutoLookupSurfaceEnabled(masterOff, "main"), false);
  assert.equal(isAutoLookupSurfaceEnabled(masterOff, "popup"), false);
  assert.equal(isAutoLookupSurfaceEnabled(masterOff, "popup-icons"), false);
});

test("singleWordLookup — Mouse Mode 0 popup-icons and popup always fire immediately regardless of triggerMode", () => {
  assert.equal(shouldAutoLookupRunImmediately("popup-icons", "while-typing"), true);
  assert.equal(shouldAutoLookupRunImmediately("popup-icons", "on-translate"), true);
  assert.equal(shouldAutoLookupRunImmediately("popup", "while-typing"), true);
  assert.equal(shouldAutoLookupRunImmediately("popup", "on-translate"), true);
  assert.equal(shouldAutoLookupRunImmediately("main", "while-typing"), false);
  assert.equal(
    shouldAutoLookupRunImmediately("main", "while-typing", { forceOnline: true }),
    true
  );
  assert.equal(shouldAutoLookupRunImmediately("main", "on-translate"), true);
});

test("singleWordLookup — computes compact and expanded smart dimensions for Mouse Mode 0 popup-icons", () => {
  // Default mask 30 (0b11110) => 4 optional icons + 1 translate icon = 5 icons => 72 + 150 = 222 x 38
  const compactDefault = computePopupIconsWindowSize({
    iconMask: 30,
    hasLookupCard: false,
  });
  assert.deepEqual(compactDefault, { width: 222, height: POPUP_ICONS_BASE_HEIGHT });

  // Minimal mask 0 => only translate icon => 72 + 30 = 102 x 38
  const compactMinimal = computePopupIconsWindowSize({
    iconMask: 0,
    hasLookupCard: false,
  });
  assert.deepEqual(compactMinimal, { width: 102, height: POPUP_ICONS_BASE_HEIGHT });

  // Expanded with typical card height
  const expanded = computePopupIconsWindowSize({
    iconMask: 30,
    hasLookupCard: true,
    measuredCardHeight: 112,
  });
  assert.equal(expanded.width, POPUP_ICONS_EXPANDED_MIN_WIDTH);
  assert.equal(expanded.height, POPUP_ICONS_BASE_HEIGHT + 112 + 2);

  // Expanded clamps extreme heights safely within bounds
  const expandedTiny = computePopupIconsWindowSize({
    iconMask: 30,
    hasLookupCard: true,
    measuredCardHeight: 20,
  });
  assert.equal(expandedTiny.height, POPUP_ICONS_EXPANDED_MIN_HEIGHT);

  const expandedHuge = computePopupIconsWindowSize({
    iconMask: 30,
    hasLookupCard: true,
    measuredCardHeight: 999,
  });
  assert.equal(expandedHuge.height, POPUP_ICONS_EXPANDED_MAX_HEIGHT);
  assert.ok(expandedHuge.width <= POPUP_ICONS_EXPANDED_MAX_WIDTH);
});
