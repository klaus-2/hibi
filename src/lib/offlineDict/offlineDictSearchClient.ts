/**
 * Persistent Web Worker client for Offline Dictionary indexing and top-N search:
 * - Owns a single long-lived module Web Worker so the 100k+ entry inverted index,
 *   trigram postings, and Damerau-Levenshtein matcher never touch the UI main thread.
 * - Performs incremental per-dictionary sync diffs (`enabledPatches`, `upserts`, `removeIds`)
 *   so toggling or editing a single dictionary never re-transfers untouched dictionaries.
 * - Enforces latest-wins request coalescing per channel + AbortSignal cancellation so
 *   rapid typing never renders stale out-of-order search results.
 * - Falls back transparently to an in-thread `OfflineDictionaryIndex` when `Worker` is
 *   unavailable (e.g. Node unit tests or Worker-restricted sandboxes).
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
import type {
  OfflineDictWorkerRequest,
  OfflineDictWorkerResponse,
} from "./offlineDictSearch.worker";

export interface OfflineDictWorkerLike {
  onmessage: ((event: MessageEvent<OfflineDictWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: OfflineDictWorkerRequest): void;
  terminate(): void;
}

export class OfflineDictQueryCancelledError extends Error {
  constructor(reason = "Query superseded or aborted") {
    super(reason);
    this.name = "OfflineDictQueryCancelledError";
  }
}

export function isOfflineDictQueryCancelled(err: unknown): boolean {
  return (
    err instanceof OfflineDictQueryCancelledError ||
    (err instanceof Error && err.name === "AbortError")
  );
}

interface PendingRpc {
  id: number;
  channel?: string;
  resolve: (resp: OfflineDictWorkerResponse) => void;
  reject: (err: Error) => void;
  cleanupAbort?: () => void;
}

interface SyncedDictMeta {
  contentSig: string;
  enabled: boolean;
  updatedAt: string;
}

const EMPTY_STATS: OfflineIndexStats = {
  dictionaryCount: 0,
  enabledDictionaryCount: 0,
  xdxfDictionaryCount: 0,
  csvDictionaryCount: 0,
  communityDictionaryCount: 0,
  totalEntries: 0,
  uniqueTerms: 0,
  trigramKeys: 0,
  buildMs: 0,
  workerBacked: false,
};

function computeContentSignature(dict: OfflineCsvDictionaryRecord): string {
  const fmt = dict.sourceFormat ?? "csv";
  const parsedLen = Array.isArray(dict.parsedEntries) ? dict.parsedEntries.length : -1;
  return [
    dict.id,
    fmt,
    dict.name,
    dict.sourceLang,
    dict.targetLang,
    dict.entryCount,
    dict.byteSize,
    parsedLen,
    dict.format.delimiter,
    dict.format.hasHeader ? "1" : "0",
    dict.format.columns.termCol,
    dict.format.columns.definitionCol,
    dict.format.columns.readingCol ?? -1,
    dict.format.columns.partOfSpeechCol ?? -1,
    dict.format.columns.exampleCol ?? -1,
    dict.format.columns.synonymsCol ?? -1,
    dict.format.columns.tagsCol ?? -1,
    dict.rawCsv.length,
    dict.rawXdxf?.length ?? 0,
    dict.updatedAt,
  ].join("|");
}

function defaultWorkerFactory(): OfflineDictWorkerLike | null {
  if (typeof Worker === "undefined" || typeof window === "undefined") {
    return null;
  }
  try {
    return new Worker(
      new URL("./offlineDictSearch.worker.ts", import.meta.url),
      { type: "module" }
    );
  } catch {
    return null;
  }
}

export interface OfflineDictSearchClientOptions {
  workerFactory?: () => OfflineDictWorkerLike | null;
}

export class OfflineDictSearchWorkerClient {
  private worker: OfflineDictWorkerLike | null = null;
  private workerInitialized = false;
  private workerFailed = false;
  private workerFactory: () => OfflineDictWorkerLike | null;

  private fallbackIndex: OfflineDictionaryIndex | null = null;
  private lastRecords: OfflineCsvDictionaryRecord[] = [];
  private syncedMeta = new Map<string, SyncedDictMeta>();
  private syncedOrder: string[] = [];
  private lastStats: OfflineIndexStats = { ...EMPTY_STATS };

  private seq = 1;
  private pending = new Map<number, PendingRpc>();
  private latestIdByChannel = new Map<string, number>();

  constructor(options?: OfflineDictSearchClientOptions) {
    this.workerFactory = options?.workerFactory ?? defaultWorkerFactory;
  }

  private ensureWorker(): OfflineDictWorkerLike | null {
    if (this.workerFailed) return null;
    if (this.workerInitialized) return this.worker;
    this.workerInitialized = true;

    const created = this.workerFactory();
    if (!created) {
      this.workerFailed = true;
      return null;
    }

    created.onmessage = (event: MessageEvent<OfflineDictWorkerResponse>) => {
      const resp = event.data;
      if (!resp || typeof resp.id !== "number") return;
      const entry = this.pending.get(resp.id);
      if (!entry) return;
      this.pending.delete(resp.id);
      entry.cleanupAbort?.();

      if (
        entry.channel &&
        this.latestIdByChannel.get(entry.channel) !== resp.id
      ) {
        entry.reject(new OfflineDictQueryCancelledError("Superseded by newer query"));
        return;
      }

      if (!resp.ok) {
        entry.reject(new Error(resp.error));
      } else {
        entry.resolve(resp);
      }
    };

    created.onerror = () => {
      this.degradeToFallback();
    };

    this.worker = created;
    return created;
  }

  private degradeToFallback(): void {
    this.workerFailed = true;
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore termination failure
      }
      this.worker = null;
    }

    // Fail any in-flight RPCs cleanly so callers can fall back or retry
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      entry.cleanupAbort?.();
      entry.reject(new Error("Offline dictionary worker crashed; switching to fallback"));
    }

    if (!this.fallbackIndex) {
      this.fallbackIndex = new OfflineDictionaryIndex();
      if (this.lastRecords.length > 0) {
        const stats = this.fallbackIndex.rebuild(this.lastRecords);
        this.lastStats = { ...stats, workerBacked: false };
      }
    }
  }

  private getOrBuildFallbackIndex(): OfflineDictionaryIndex {
    if (!this.fallbackIndex) {
      this.fallbackIndex = new OfflineDictionaryIndex();
      if (this.lastRecords.length > 0) {
        const stats = this.fallbackIndex.rebuild(this.lastRecords);
        this.lastStats = { ...stats, workerBacked: false };
      }
    }
    return this.fallbackIndex;
  }

  isWorkerActive(): boolean {
    return this.ensureWorker() !== null;
  }

  getStats(): OfflineIndexStats {
    return this.lastStats;
  }

  private sendRpc(
    buildRequest: (id: number) => OfflineDictWorkerRequest,
    options?: { channel?: string; signal?: AbortSignal }
  ): Promise<OfflineDictWorkerResponse> {
    if (options?.signal?.aborted) {
      return Promise.reject(new OfflineDictQueryCancelledError("Aborted"));
    }

    const worker = this.ensureWorker();
    if (!worker) {
      return Promise.reject(new Error("Worker unavailable"));
    }

    const id = this.seq++;
    const channel = options?.channel;

    // Supersede any earlier pending query on the same channel immediately
    if (channel) {
      const prevId = this.latestIdByChannel.get(channel);
      if (prevId !== undefined) {
        const prev = this.pending.get(prevId);
        if (prev) {
          this.pending.delete(prevId);
          prev.cleanupAbort?.();
          prev.reject(new OfflineDictQueryCancelledError("Superseded by newer query"));
        }
      }
      this.latestIdByChannel.set(channel, id);
    }

    return new Promise<OfflineDictWorkerResponse>((resolve, reject) => {
      let cleanupAbort: (() => void) | undefined;
      if (options?.signal) {
        const signal = options.signal;
        const onAbort = () => {
          const entry = this.pending.get(id);
          if (!entry) return;
          this.pending.delete(id);
          reject(new OfflineDictQueryCancelledError("Aborted"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }

      this.pending.set(id, { id, channel, resolve, reject, cleanupAbort });

      try {
        worker.postMessage(buildRequest(id));
      } catch (err: unknown) {
        this.pending.delete(id);
        cleanupAbort?.();
        this.degradeToFallback();
        reject(
          err instanceof Error
            ? err
            : new Error("Failed to post message to offline dictionary worker")
        );
      }
    });
  }

  /**
   * Computes a minimal incremental sync patch against what the Worker already holds
   * and updates the off-main-thread inverted index.
   */
  async syncDictionaries(
    dictionaries: OfflineCsvDictionaryRecord[]
  ): Promise<OfflineIndexStats> {
    this.lastRecords = dictionaries;

    const worker = this.ensureWorker();
    if (!worker) {
      const idx = this.getOrBuildFallbackIndex();
      const stats = idx.rebuild(dictionaries);
      this.lastStats = { ...stats, workerBacked: false };
      this.updateLocalSyncTracker(dictionaries);
      return this.lastStats;
    }

    const patch = this.buildIncrementalSyncPatch(dictionaries);
    const hasChanges =
      patch.upserts.length > 0 ||
      patch.enabledPatches.length > 0 ||
      patch.removeIds.length > 0 ||
      !this.ordersEqual(patch.orderedIds, this.syncedOrder);

    if (!hasChanges && this.syncedMeta.size > 0) {
      return this.lastStats;
    }

    // Optimistically record what we are posting (FIFO postMessage order guarantees consistency)
    this.updateLocalSyncTracker(dictionaries);

    try {
      const resp = await this.sendRpc((id) => ({ id, kind: "sync", patch }));
      if (resp.kind === "stats") {
        this.lastStats = resp.stats;
        return resp.stats;
      }
      return this.lastStats;
    } catch {
      const idx = this.getOrBuildFallbackIndex();
      const stats = idx.rebuild(dictionaries);
      this.lastStats = { ...stats, workerBacked: false };
      return this.lastStats;
    }
  }

  private buildIncrementalSyncPatch(
    dictionaries: OfflineCsvDictionaryRecord[]
  ): OfflineIndexSyncPatch {
    const liveIds = new Set<string>();
    const upserts: OfflineCsvDictionaryRecord[] = [];
    const enabledPatches: Array<{ id: string; enabled: boolean; updatedAt: string }> = [];
    const orderedIds: string[] = [];

    for (const dict of dictionaries) {
      liveIds.add(dict.id);
      orderedIds.push(dict.id);
      const prev = this.syncedMeta.get(dict.id);
      const contentSig = computeContentSignature(dict);

      if (!prev) {
        upserts.push(dict);
      } else if (prev.contentSig !== contentSig) {
        // Check if ONLY `enabled` + `updatedAt` changed (ignore updatedAt when checking content)
        const prevWithoutUpdated = prev.contentSig.slice(0, prev.contentSig.lastIndexOf("|"));
        const nextWithoutUpdated = contentSig.slice(0, contentSig.lastIndexOf("|"));
        if (prevWithoutUpdated === nextWithoutUpdated && prev.enabled !== dict.enabled) {
          enabledPatches.push({
            id: dict.id,
            enabled: dict.enabled,
            updatedAt: dict.updatedAt,
          });
        } else {
          upserts.push(dict);
        }
      } else if (prev.enabled !== dict.enabled) {
        enabledPatches.push({
          id: dict.id,
          enabled: dict.enabled,
          updatedAt: dict.updatedAt,
        });
      }
    }

    const removeIds: string[] = [];
    for (const prevId of this.syncedMeta.keys()) {
      if (!liveIds.has(prevId)) {
        removeIds.push(prevId);
      }
    }

    return {
      upserts,
      enabledPatches,
      removeIds,
      orderedIds,
    };
  }

  private updateLocalSyncTracker(dictionaries: OfflineCsvDictionaryRecord[]): void {
    this.syncedMeta.clear();
    this.syncedOrder = [];
    for (const dict of dictionaries) {
      this.syncedMeta.set(dict.id, {
        contentSig: computeContentSignature(dict),
        enabled: dict.enabled,
        updatedAt: dict.updatedAt,
      });
      this.syncedOrder.push(dict.id);
    }
  }

  private ordersEqual(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  async search(
    query: string,
    options?: {
      mode?: OfflineSearchMode;
      dictionaryId?: string;
      limit?: number;
      channel?: string;
      signal?: AbortSignal;
    }
  ): Promise<OfflineDictSearchResult> {
    if (options?.signal?.aborted) {
      throw new OfflineDictQueryCancelledError("Aborted");
    }

    if (!this.ensureWorker()) {
      return this.getOrBuildFallbackIndex().search(query, {
        mode: options?.mode,
        dictionaryId: options?.dictionaryId,
        limit: options?.limit,
      });
    }

    try {
      const resp = await this.sendRpc(
        (id) => ({
          id,
          kind: "search",
          query,
          mode: options?.mode,
          dictionaryId: options?.dictionaryId,
          limit: options?.limit,
        }),
        { channel: options?.channel, signal: options?.signal }
      );
      if (resp.kind === "search-result") {
        return resp.result;
      }
      throw new Error("Unexpected worker response for search");
    } catch (err: unknown) {
      if (isOfflineDictQueryCancelled(err)) throw err;
      return this.getOrBuildFallbackIndex().search(query, {
        mode: options?.mode,
        dictionaryId: options?.dictionaryId,
        limit: options?.limit,
      });
    }
  }

  async lookupSingleWord(
    word: string,
    options?: {
      dictionaryId?: string;
      limit?: number;
      channel?: string;
      signal?: AbortSignal;
    }
  ): Promise<OfflineDictSearchResult> {
    if (options?.signal?.aborted) {
      throw new OfflineDictQueryCancelledError("Aborted");
    }

    if (!this.ensureWorker()) {
      return this.getOrBuildFallbackIndex().lookupSingleWord(word, {
        dictionaryId: options?.dictionaryId,
        limit: options?.limit,
      });
    }

    try {
      const resp = await this.sendRpc(
        (id) => ({
          id,
          kind: "lookup-single-word",
          word,
          dictionaryId: options?.dictionaryId,
          limit: options?.limit,
        }),
        { channel: options?.channel, signal: options?.signal }
      );
      if (resp.kind === "search-result") {
        return resp.result;
      }
      throw new Error("Unexpected worker response for lookupSingleWord");
    } catch (err: unknown) {
      if (isOfflineDictQueryCancelled(err)) throw err;
      return this.getOrBuildFallbackIndex().lookupSingleWord(word, {
        dictionaryId: options?.dictionaryId,
        limit: options?.limit,
      });
    }
  }

  async autocomplete(
    prefix: string,
    limit = 8,
    dictionaryId?: string,
    options?: { channel?: string; signal?: AbortSignal }
  ): Promise<string[]> {
    if (options?.signal?.aborted) {
      throw new OfflineDictQueryCancelledError("Aborted");
    }

    if (!this.ensureWorker()) {
      return this.getOrBuildFallbackIndex().autocomplete(prefix, limit, dictionaryId);
    }

    try {
      const resp = await this.sendRpc(
        (id) => ({
          id,
          kind: "autocomplete",
          prefix,
          limit,
          dictionaryId,
        }),
        { channel: options?.channel, signal: options?.signal }
      );
      if (resp.kind === "autocomplete-result") {
        return resp.suggestions;
      }
      throw new Error("Unexpected worker response for autocomplete");
    } catch (err: unknown) {
      if (isOfflineDictQueryCancelled(err)) throw err;
      return this.getOrBuildFallbackIndex().autocomplete(prefix, limit, dictionaryId);
    }
  }

  async getBrowseEntries(options?: {
    dictionaryId?: string;
    offset?: number;
    limit?: number;
    channel?: string;
    signal?: AbortSignal;
  }): Promise<Array<{ dictionaryId: string; entry: OfflineDictEntry }>> {
    if (options?.signal?.aborted) {
      throw new OfflineDictQueryCancelledError("Aborted");
    }

    if (!this.ensureWorker()) {
      return this.getOrBuildFallbackIndex().getBrowseEntries({
        dictionaryId: options?.dictionaryId,
        offset: options?.offset,
        limit: options?.limit,
      });
    }

    try {
      const resp = await this.sendRpc(
        (id) => ({
          id,
          kind: "get-browse-entries",
          dictionaryId: options?.dictionaryId,
          offset: options?.offset,
          limit: options?.limit,
        }),
        { channel: options?.channel, signal: options?.signal }
      );
      if (resp.kind === "browse-entries-result") {
        return resp.items;
      }
      throw new Error("Unexpected worker response for getBrowseEntries");
    } catch (err: unknown) {
      if (isOfflineDictQueryCancelled(err)) throw err;
      return this.getOrBuildFallbackIndex().getBrowseEntries({
        dictionaryId: options?.dictionaryId,
        offset: options?.offset,
        limit: options?.limit,
      });
    }
  }

  async getDictionaryEntries(dictionaryId: string): Promise<OfflineDictEntry[]> {
    // Fast path: if the record already has parsedEntries attached in memory, return directly
    const localRec = this.lastRecords.find((d) => d.id === dictionaryId);
    if (
      localRec &&
      Array.isArray(localRec.parsedEntries) &&
      localRec.parsedEntries.length === localRec.entryCount
    ) {
      return localRec.parsedEntries;
    }

    if (!this.ensureWorker()) {
      return this.getOrBuildFallbackIndex().getDictionaryEntries(dictionaryId);
    }

    try {
      const resp = await this.sendRpc((id) => ({
        id,
        kind: "get-dictionary-entries",
        dictionaryId,
      }));
      if (resp.kind === "dictionary-entries-result") {
        return resp.entries;
      }
      throw new Error("Unexpected worker response for getDictionaryEntries");
    } catch {
      return this.getOrBuildFallbackIndex().getDictionaryEntries(dictionaryId);
    }
  }

  dispose(): void {
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      entry.cleanupAbort?.();
      entry.reject(new OfflineDictQueryCancelledError("Client disposed"));
    }
    this.latestIdByChannel.clear();
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore terminate error
      }
      this.worker = null;
    }
    this.workerInitialized = false;
  }
}

export const offlineDictSearchClient = new OfflineDictSearchWorkerClient();
