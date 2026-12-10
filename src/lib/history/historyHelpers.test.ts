import test from "node:test";
import assert from "node:assert/strict";
import {
  buildGlossaryInputFromHistory,
  computeHistoryStats,
  extractHistoryFacets,
  filterHistoryEntries,
  formatHistoryPreview,
  MAX_GLOSSARY_PROMOTE_LENGTH,
} from "./historyHelpers";
import type { HistoryEntry } from "@/types/hibi";

const SAMPLE_ENTRIES: HistoryEntry[] = [
  [
    "Hello world",
    [
      [1, 17, 63, "Ola mundo"],
      [2, 17, 63, "Alo mundo"],
    ],
    false,
  ],
  [
    "Deployment pipeline",
    [[1, 17, 73, "Canalizacion de despliegue"]],
    true,
  ],
  [
    "Workspace",
    [[2, 17, 63, "Workspace"]],
    true,
  ],
];

const SAMPLE_SERVICES = [
  { id: 1, name: "Google Translate" },
  { id: 2, name: "DeepL" },
];

const SAMPLE_LANGUAGES = [
  { id: 17, name: "English" },
  { id: 63, name: "Portuguese" },
  { id: 73, name: "Spanish" },
];

test("filterHistoryEntries returns reverse chronological order with preserved indices", () => {
  const res = filterHistoryEntries(SAMPLE_ENTRIES, {
    query: "",
    favOnly: false,
    serviceId: 0,
    targetLangId: 0,
  });
  assert.equal(res.length, 3);
  assert.deepEqual(
    res.map((r) => r.idx),
    [2, 1, 0]
  );
  assert.equal(res[2]?.visibleTranslations.length, 2);
});

test("filterHistoryEntries filters by serviceId and narrows visibleTranslations", () => {
  const res = filterHistoryEntries(SAMPLE_ENTRIES, {
    query: "",
    favOnly: false,
    serviceId: 2,
    targetLangId: 0,
  });
  assert.equal(res.length, 2);
  assert.deepEqual(
    res.map((r) => r.idx),
    [2, 0]
  );
  assert.equal(res[1]?.visibleTranslations.length, 1);
  assert.equal(res[1]?.visibleTranslations[0]?.[0], 2);
});

test("filterHistoryEntries combines query, favorites, engine, and target language filters", () => {
  const res = filterHistoryEntries(SAMPLE_ENTRIES, {
    query: "despliegue",
    favOnly: true,
    serviceId: 1,
    targetLangId: 73,
  });
  assert.equal(res.length, 1);
  assert.equal(res[0]?.idx, 1);

  const none = filterHistoryEntries(SAMPLE_ENTRIES, {
    query: "despliegue",
    favOnly: true,
    serviceId: 2,
    targetLangId: 73,
  });
  assert.equal(none.length, 0);
});

test("extractHistoryFacets counts unique entries per service and target language", () => {
  const facets = extractHistoryFacets(SAMPLE_ENTRIES, SAMPLE_SERVICES, SAMPLE_LANGUAGES);
  assert.deepEqual(facets.services, [
    { id: 2, label: "DeepL", count: 2 },
    { id: 1, label: "Google Translate", count: 2 },
  ]);
  assert.deepEqual(facets.targetLanguages, [
    { id: 63, label: "Portuguese", count: 2 },
    { id: 73, label: "Spanish", count: 1 },
  ]);
});

test("computeHistoryStats accurately tracks favorites and active filter state", () => {
  const unfiltered = computeHistoryStats(SAMPLE_ENTRIES, 3, {
    query: "",
    favOnly: false,
    serviceId: 0,
    targetLangId: 0,
  });
  assert.deepEqual(unfiltered, {
    totalCount: 3,
    favoritesCount: 2,
    filteredCount: 3,
    hasActiveFilters: false,
  });

  const filtered = computeHistoryStats(SAMPLE_ENTRIES, 1, {
    query: "",
    favOnly: false,
    serviceId: 1,
    targetLangId: 0,
  });
  assert.equal(filtered.hasActiveFilters, true);
  assert.equal(filtered.filteredCount, 1);
});

test("buildGlossaryInputFromHistory builds replace/keep entries and rejects empty or oversized text", () => {
  const replaceInput = buildGlossaryInputFromHistory("  Hello   world ", [1, 17, 63, "  Ola mundo "]);
  assert.deepEqual(replaceInput, {
    source: "Hello world",
    target: "Ola mundo",
    mode: "replace",
    fromLang: 17,
    toLang: 63,
    caseSensitive: false,
    wholeWord: true,
    enabled: true,
  });

  const preserveInput = buildGlossaryInputFromHistory("Workspace", [2, 17, 63, "workspace"]);
  assert.equal(preserveInput?.mode, "preserve");
  assert.equal(preserveInput?.target, "");

  assert.equal(buildGlossaryInputFromHistory("   ", [1, 17, 63, "Ola"]), null);
  assert.equal(buildGlossaryInputFromHistory("Hello", [1, 17, 63, "   "]), null);
  assert.equal(
    buildGlossaryInputFromHistory("a".repeat(MAX_GLOSSARY_PROMOTE_LENGTH + 1), [1, 17, 63, "b"]),
    null
  );
});

test("formatHistoryPreview collapses whitespace and truncates cleanly", () => {
  assert.equal(formatHistoryPreview("  hello\nworld  ", 20), "hello world");
  assert.equal(formatHistoryPreview("1234567890", 6), "12345…");
});
