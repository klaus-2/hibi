/**
 * Dedicated persistent Web Worker for the Offline Dictionary inverted index & fuzzy search engine.
 * Keeps 100k+ entry indexing, trigram candidate voting, Damerau-Levenshtein edit distance,
 * morphological deinflection, and full-text scanning completely off the UI main thread,
 * transferring strictly the top-N ranked matches back across `postMessage`.
 */

import {
  OfflineDictionaryIndex,
  type OfflineIndexStats,
  type OfflineIndexSyncPatch,
} from "./offlineDictIndex";
import type {
  OfflineCsvDictionaryRecord,
  OfflineDictEntry,
  OfflineDictSearchResult,
  OfflineSearchMode,
} from "./offlineDictTypes";

export type OfflineDictWorkerRequest =
  | {
      id: number;
      kind: "rebuild";
      dictionaries: OfflineCsvDictionaryRecord[];
    }
  | {
      id: number;
      kind: "sync";
      patch: OfflineIndexSyncPatch;
    }
  | {
      id: number;
      kind: "search";
      query: string;
      mode?: OfflineSearchMode;
      dictionaryId?: string;
      limit?: number;
    }
  | {
      id: number;
      kind: "lookup-single-word";
      word: string;
      dictionaryId?: string;
      limit?: number;
    }
  | {
      id: number;
      kind: "autocomplete";
      prefix: string;
      limit?: number;
      dictionaryId?: string;
    }
  | {
      id: number;
      kind: "get-browse-entries";
      dictionaryId?: string;
      offset?: number;
      limit?: number;
    }
  | {
      id: number;
      kind: "get-dictionary-entries";
      dictionaryId: string;
    };

export type OfflineDictWorkerResponse =
  | {
      id: number;
      kind: "stats";
      ok: true;
      stats: OfflineIndexStats;
    }
  | {
      id: number;
      kind: "search-result";
      ok: true;
      result: OfflineDictSearchResult;
    }
  | {
      id: number;
      kind: "autocomplete-result";
      ok: true;
      suggestions: string[];
    }
  | {
      id: number;
      kind: "browse-entries-result";
      ok: true;
      items: Array<{ dictionaryId: string; entry: OfflineDictEntry }>;
    }
  | {
      id: number;
      kind: "dictionary-entries-result";
      ok: true;
      entries: OfflineDictEntry[];
    }
  | {
      id: number;
      kind: "error";
      ok: false;
      error: string;
    };

/**
 * Pure request dispatcher shared between the live Web Worker runtime and deterministic unit tests.
 */
export function createOfflineDictWorkerHandler(
  index: OfflineDictionaryIndex = new OfflineDictionaryIndex()
): (req: OfflineDictWorkerRequest) => OfflineDictWorkerResponse {
  return (req: OfflineDictWorkerRequest): OfflineDictWorkerResponse => {
    try {
      switch (req.kind) {
        case "rebuild": {
          const stats = index.rebuild(req.dictionaries);
          return {
            id: req.id,
            kind: "stats",
            ok: true,
            stats: { ...stats, workerBacked: true },
          };
        }
        case "sync": {
          const stats = index.syncDictionaries(req.patch);
          return {
            id: req.id,
            kind: "stats",
            ok: true,
            stats: { ...stats, workerBacked: true },
          };
        }
        case "search": {
          const result = index.search(req.query, {
            mode: req.mode,
            dictionaryId: req.dictionaryId,
            limit: req.limit,
          });
          return {
            id: req.id,
            kind: "search-result",
            ok: true,
            result,
          };
        }
        case "lookup-single-word": {
          const result = index.lookupSingleWord(req.word, {
            dictionaryId: req.dictionaryId,
            limit: req.limit,
          });
          return {
            id: req.id,
            kind: "search-result",
            ok: true,
            result,
          };
        }
        case "autocomplete": {
          const suggestions = index.autocomplete(
            req.prefix,
            req.limit ?? 8,
            req.dictionaryId
          );
          return {
            id: req.id,
            kind: "autocomplete-result",
            ok: true,
            suggestions,
          };
        }
        case "get-browse-entries": {
          const items = index.getBrowseEntries({
            dictionaryId: req.dictionaryId,
            offset: req.offset,
            limit: req.limit,
          });
          return {
            id: req.id,
            kind: "browse-entries-result",
            ok: true,
            items,
          };
        }
        case "get-dictionary-entries": {
          const entries = index.getDictionaryEntries(req.dictionaryId);
          return {
            id: req.id,
            kind: "dictionary-entries-result",
            ok: true,
            entries,
          };
        }
      }
    } catch (err: unknown) {
      return {
        id: req.id,
        kind: "error",
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Offline dictionary worker encountered an unexpected error.",
      };
    }
  };
}

// Attach to dedicated Web Worker global scope only when executed as a Worker
const isDedicatedWorkerScope =
  typeof self !== "undefined" &&
  typeof window === "undefined" &&
  typeof self.postMessage === "function";

if (isDedicatedWorkerScope) {
  const handleRequest = createOfflineDictWorkerHandler(new OfflineDictionaryIndex());
  self.onmessage = (event: MessageEvent<OfflineDictWorkerRequest>) => {
    const req = event.data;
    if (!req || typeof req.id !== "number") return;
    const response = handleRequest(req);
    self.postMessage(response);
  };
}
