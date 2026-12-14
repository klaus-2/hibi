import test from "node:test";
import assert from "node:assert/strict";
import {
  OfflineDictionaryIndex,
  damerauLevenshteinBounded,
} from "./offlineDictIndex";
import {
  createOfflineDictWorkerHandler,
  type OfflineDictWorkerRequest,
  type OfflineDictWorkerResponse,
} from "./offlineDictSearch.worker";
import {
  OfflineDictSearchWorkerClient,
  isOfflineDictQueryCancelled,
  type OfflineDictWorkerLike,
} from "./offlineDictSearchClient";
import { createDefaultStarterDictionaries } from "./offlineDictStorage";
import type {
  OfflineCsvDictionaryRecord,
  OfflineDictEntry,
} from "./offlineDictTypes";

class SimulatedAsyncWorker implements OfflineDictWorkerLike {
  onmessage: ((event: MessageEvent<OfflineDictWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postedRequests: OfflineDictWorkerRequest[] = [];
  terminated = false;
  delayMs = 0;

  private handler = createOfflineDictWorkerHandler(new OfflineDictionaryIndex());

  postMessage(message: OfflineDictWorkerRequest): void {
    this.postedRequests.push(message);
    const dispatch = () => {
      if (this.terminated) return;
      const resp = this.handler(message);
      this.onmessage?.({ data: resp } as MessageEvent<OfflineDictWorkerResponse>);
    };
    if (this.delayMs > 0) {
      setTimeout(dispatch, this.delayMs);
    } else {
      queueMicrotask(dispatch);
    }
  }

  triggerCrash(): void {
    this.onerror?.({ message: "Simulated worker crash" } as ErrorEvent);
  }

  terminate(): void {
    this.terminated = true;
  }
}

function makeLargePreParsedDictionary(
  id: string,
  count: number
): OfflineCsvDictionaryRecord {
  const parsedEntries: OfflineDictEntry[] = new Array(count);
  for (let i = 0; i < count; i++) {
    parsedEntries[i] = {
      rowIndex: i,
      term: i === 54_321 ? "komorebi" : `lexicon_${String(i).padStart(6, "0")}`,
      definition:
        i === 54_321
          ? "Sunlight filtering through the leaves of trees"
          : `Definition body for vocabulary slot ${i} in large corpus`,
      reading: i === 54_321 ? "こもれび" : undefined,
      synonyms: i === 54_321 ? ["dappled light"] : [],
      tags: [`bucket_${i % 25}`],
      extras: [],
    };
  }

  const now = new Date().toISOString();
  return {
    id,
    name: `Large Corpus ${count}`,
    fileName: `${id}.json`,
    description: "Synthetic 100k benchmark corpus",
    sourceLang: "en",
    targetLang: "pt-BR",
    enabled: true,
    builtIn: false,
    sourceFormat: "yomitan",
    format: {
      delimiterMode: ",",
      delimiter: ",",
      hasHeader: true,
      columns: {
        termCol: 0,
        definitionCol: 1,
        readingCol: null,
        partOfSpeechCol: null,
        exampleCol: null,
        synonymsCol: null,
        tagsCol: null,
      },
    },
    headers: ["term", "definition"],
    rawCsv: "",
    parsedEntries,
    entryCount: count,
    byteSize: count * 64,
    createdAt: now,
    updatedAt: now,
  };
}

test("offlineDictWorker — rolling-row damerauLevenshteinBounded matches exact OSA distances and early-exits cleanly", () => {
  assert.equal(damerauLevenshteinBounded("komorebi", "komorebi", 2), 0);
  assert.equal(damerauLevenshteinBounded("komoerbi", "komorebi", 2), 1); // adjacent transposition
  assert.equal(damerauLevenshteinBounded("komoreby", "komorebi", 2), 1); // substitution
  assert.equal(damerauLevenshteinBounded("kmorebi", "komorebi", 2), 1); // deletion
  assert.equal(damerauLevenshteinBounded("komorebii", "komorebi", 2), 1); // insertion
  assert.equal(damerauLevenshteinBounded("kmorby", "komorebi", 2), 3); // exceeds bound -> maxDist + 1
  assert.equal(damerauLevenshteinBounded("abc", "abcdef", 2), 3); // length delta early exit
  assert.equal(damerauLevenshteinBounded("食べる", "食べろ", 1), 1); // CJK Unicode
});

test("offlineDictWorker — scales to 100,000 entries and returns strictly top-N fuzzy, prefix, exact, and browse results", () => {
  const bigDict = makeLargePreParsedDictionary("corpus-100k", 100_000);
  const index = new OfflineDictionaryIndex();

  const stats = index.rebuild([bigDict]);
  assert.equal(stats.totalEntries, 100_000);
  assert.equal(stats.uniqueTerms, 100_000);

  // Exact O(1) lookup
  const exact = index.lookupSingleWord("komorebi", { limit: 10 });
  assert.equal(exact.matches.length, 1);
  assert.equal(exact.matches[0].entry.term, "komorebi");
  assert.equal(exact.matches[0].matchType, "exact");

  // Trigram + rolling-row Damerau-Levenshtein typo tolerance on 100k entries
  const tFuzzy = performance.now();
  const fuzzy = index.search("komoerbi", { mode: "smart", limit: 15 });
  const fuzzyMs = performance.now() - tFuzzy;
  assert.ok(fuzzy.matches.length >= 1 && fuzzy.matches.length <= 15);
  assert.equal(fuzzy.matches[0].entry.term, "komorebi");
  assert.equal(fuzzy.matches[0].matchType, "fuzzy");
  assert.ok(fuzzyMs < 250, `100k fuzzy search took too long: ${fuzzyMs.toFixed(1)}ms`);

  // Bounded top-N on wide prefix matching thousands of entries
  const prefixRes = index.search("lexicon_00", { mode: "prefix", limit: 20 });
  assert.equal(prefixRes.matches.length, 20);
  assert.ok(prefixRes.totalMatches > 20);

  // Fast O(log N) autocomplete
  const suggestions = index.autocomplete("lexicon_05432", 5);
  assert.equal(suggestions.length, 5);
  assert.equal(suggestions[0], "lexicon_054320");

  // Paginated browse slice returns strictly requested page size (24 out of 100k)
  const page = index.getBrowseEntries({ dictionaryId: "corpus-100k", offset: 10, limit: 24 });
  assert.equal(page.length, 24);
  assert.equal(page[0].entry.term, "lexicon_000010");
});

test("offlineDictWorker — incremental Worker sync avoids re-sending untouched dictionaries on toggle and delete", async () => {
  const mockWorker = new SimulatedAsyncWorker();
  const client = new OfflineDictSearchWorkerClient({
    workerFactory: () => mockWorker,
  });

  const starters = createDefaultStarterDictionaries();
  assert.ok(starters.length >= 2);

  // Initial sync sends all starter dictionaries once
  const stats1 = await client.syncDictionaries(starters);
  assert.equal(stats1.workerBacked, true);
  assert.equal(stats1.enabledDictionaryCount, starters.length);
  assert.equal(mockWorker.postedRequests.length, 1);
  assert.equal(mockWorker.postedRequests[0].kind, "sync");
  if (mockWorker.postedRequests[0].kind === "sync") {
    assert.equal(mockWorker.postedRequests[0].patch.upserts.length, starters.length);
  }

  // Re-syncing identical records sends ZERO messages to the Worker
  await client.syncDictionaries(starters);
  assert.equal(mockWorker.postedRequests.length, 1);

  // Toggling enabled sends ONLY enabledPatches with 0 upserts (no entry serialization!)
  const toggled = starters.map((d) =>
    d.id === "builtin-cultural-jp-pt"
      ? { ...d, enabled: false, updatedAt: new Date(Date.now() + 1000).toISOString() }
      : d
  );
  const stats2 = await client.syncDictionaries(toggled);
  assert.equal(stats2.enabledDictionaryCount, starters.length - 1);
  assert.equal(mockWorker.postedRequests.length, 2);
  const toggleReq = mockWorker.postedRequests[1];
  assert.equal(toggleReq.kind, "sync");
  if (toggleReq.kind === "sync") {
    assert.equal(toggleReq.patch.upserts.length, 0);
    assert.equal(toggleReq.patch.enabledPatches.length, 1);
    assert.equal(toggleReq.patch.enabledPatches[0].id, "builtin-cultural-jp-pt");
    assert.equal(toggleReq.patch.enabledPatches[0].enabled, false);
  }

  // Search reflects disabled dictionary immediately in the Worker
  const resDisabled = await client.search("komorebi", { mode: "exact" });
  assert.equal(resDisabled.matches.length, 0);

  const resEnabled = await client.search("debounce", { mode: "exact" });
  assert.equal(resEnabled.matches.length, 1);

  // Deleting a dictionary sends ONLY removeIds with 0 upserts
  const removed = toggled.filter((d) => d.id !== "builtin-cultural-jp-pt");
  await client.syncDictionaries(removed);
  const deleteReq = mockWorker.postedRequests[mockWorker.postedRequests.length - 1];
  assert.equal(deleteReq.kind, "sync");
  if (deleteReq.kind === "sync") {
    assert.equal(deleteReq.patch.upserts.length, 0);
    assert.deepEqual(deleteReq.patch.removeIds, ["builtin-cultural-jp-pt"]);
  }

  client.dispose();
});

test("offlineDictWorker — latest-wins channel coalescing and AbortSignal prevent stale out-of-order search results", async () => {
  const mockWorker = new SimulatedAsyncWorker();
  mockWorker.delayMs = 25;

  const client = new OfflineDictSearchWorkerClient({
    workerFactory: () => mockWorker,
  });

  const starters = createDefaultStarterDictionaries();
  await client.syncDictionaries(starters);

  // Fire 3 rapid queries on the same channel while the Worker is busy
  const p1 = client.search("kom", { mode: "smart", channel: "workspace-search", limit: 10 });
  const p2 = client.search("komo", { mode: "smart", channel: "workspace-search", limit: 10 });
  const p3 = client.search("komoreby", { mode: "smart", channel: "workspace-search", limit: 10 });

  await assert.rejects(() => p1, (err: unknown) => isOfflineDictQueryCancelled(err));
  await assert.rejects(() => p2, (err: unknown) => isOfflineDictQueryCancelled(err));

  const finalRes = await p3;
  assert.ok(finalRes.matches.length >= 1);
  assert.equal(finalRes.matches[0].entry.term, "komorebi");
  assert.equal(finalRes.matches[0].matchType, "fuzzy");

  // Explicit AbortSignal cancels pending query immediately
  const controller = new AbortController();
  const abortedPromise = client.autocomplete("kom", 5, undefined, {
    channel: "workspace-autocomplete",
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(() => abortedPromise, (err: unknown) => isOfflineDictQueryCancelled(err));

  client.dispose();
});

test("offlineDictWorker — gracefully degrades to in-thread index when Worker is unavailable or crashes", async () => {
  const starters = createDefaultStarterDictionaries();

  // Case 1: Worker unavailable (Node / SSR / CSP)
  const noWorkerClient = new OfflineDictSearchWorkerClient({
    workerFactory: () => null,
  });
  const stats = await noWorkerClient.syncDictionaries(starters);
  assert.equal(stats.workerBacked, false);
  const res = await noWorkerClient.search("komoreby", { mode: "smart", limit: 10 });
  assert.equal(res.matches[0]?.entry.term, "komorebi");
  noWorkerClient.dispose();

  // Case 2: Worker crashes mid-session -> seamless automatic fallback with zero data loss
  const flakyWorker = new SimulatedAsyncWorker();
  const resilientClient = new OfflineDictSearchWorkerClient({
    workerFactory: () => flakyWorker,
  });
  await resilientClient.syncDictionaries(starters);
  flakyWorker.triggerCrash();

  const recovered = await resilientClient.lookupSingleWord("cafe");
  assert.equal(recovered.matches.length, 1);
  assert.equal(recovered.matches[0].entry.term, "café");
  resilientClient.dispose();
});
