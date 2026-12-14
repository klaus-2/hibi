import { parseOfflineDictEntries } from "./csvParser";
import { parseXdxfEntries } from "./xdxfParser";
import {
  deinflectQuery,
  type DeinflectionCandidate,
  type DeinflectionLanguage,
} from "./deinflector";
import type {
  OfflineCsvDictionaryRecord,
  OfflineDictEntry,
  OfflineDictSearchMatch,
  OfflineDictSearchResult,
  OfflineDictSourceFormat,
  OfflineMatchType,
  OfflineSearchMode,
} from "./offlineDictTypes";

interface IndexedEntrySlot {
  dictionaryId: string;
  dictionaryName: string;
  sourceLang: string;
  targetLang: string;
  sourceFormat: OfflineDictSourceFormat;
  normTerm: string;
  normReading: string;
  normSynonyms: string[];
  normDefAndMeta: string;
  entry: OfflineDictEntry;
}

// Reusable rolling-row buffers for zero-allocation Damerau-Levenshtein (OSA)
let dlPrev2 = new Int32Array(128);
let dlPrev1 = new Int32Array(128);
let dlCurr = new Int32Array(128);

function ensureDlCapacity(size: number): void {
  if (dlCurr.length >= size) return;
  let nextCap = dlCurr.length;
  while (nextCap < size) nextCap *= 2;
  dlPrev2 = new Int32Array(nextCap);
  dlPrev1 = new Int32Array(nextCap);
  dlCurr = new Int32Array(nextCap);
}

/**
 * High-speed Unicode-aware normalizer:
 * - Zero-regex ASCII fast path for printable ASCII single-word queries (sub-microsecond).
 * - Automatic NFKD diacritic folding for Latin accents while preserving CJK/Cyrillic/Arabic scripts.
 */
export function normalizeLookupKey(raw: string): string {
  const len = raw.length;
  if (len === 0) return "";

  let isAscii = true;
  let needsRewrite = false;
  let prevSpace = true;

  for (let i = 0; i < len; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x80) {
      isAscii = false;
      break;
    }
    if (code <= 0x20) {
      if (prevSpace || code !== 0x20 || i === len - 1) {
        needsRewrite = true;
      }
      prevSpace = true;
    } else {
      if (code >= 0x41 && code <= 0x5a) {
        needsRewrite = true;
      }
      prevSpace = false;
    }
  }

  if (isAscii) {
    if (!needsRewrite) return raw;
    let out = "";
    let inSpace = true;
    for (let i = 0; i < len; i++) {
      const code = raw.charCodeAt(i);
      if (code <= 0x20) {
        if (!inSpace) {
          out += " ";
          inSpace = true;
        }
      } else {
        out +=
          code >= 0x41 && code <= 0x5a
            ? String.fromCharCode(code + 32)
            : raw.charAt(i);
        inSpace = false;
      }
    }
    return out.endsWith(" ") ? out.slice(0, -1) : out;
  }

  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strips hyphens and apostrophes from a normalized lookup key for O(1) compound-word resolution
 * (e.g. "wabisabi" -> "wabi-sabi").
 */
function foldJoiners(normKey: string): string {
  if (
    !normKey.includes("-") &&
    !normKey.includes("'") &&
    !normKey.includes("’")
  ) {
    return normKey;
  }
  return normKey.replace(/[-'’]/g, "");
}

function extractTrigrams(normText: string): string[] {
  if (!normText) return [];
  const padded = ` ${normText} `;
  if (padded.length < 3) return [padded];
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i <= padded.length - 3; i++) {
    const gram = padded.slice(i, i + 3);
    if (!seen.has(gram)) {
      seen.add(gram);
      out.push(gram);
    }
  }
  return out;
}

/**
 * Zero-allocation Optimal String Alignment (restricted Damerau-Levenshtein) distance
 * with rolling Int32Array rows and early-exit max threshold.
 * Handles adjacent transpositions (e.g. "komoerbi" -> "komorebi") in 1 edit.
 */
export function damerauLevenshteinBounded(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (m === 0) return n;
  if (n === 0) return m;

  ensureDlCapacity(n + 1);
  let prev2 = dlPrev2;
  let prev1 = dlPrev1;
  let curr = dlCurr;

  for (let j = 0; j <= n; j++) {
    prev1[j] = j;
  }

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = i;
    const ai = a.charCodeAt(i - 1);
    const aiPrev = i > 1 ? a.charCodeAt(i - 2) : -1;

    for (let j = 1; j <= n; j++) {
      const bj = b.charCodeAt(j - 1);
      const cost = ai === bj ? 0 : 1;
      const del = prev1[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev1[j - 1] + cost;
      let val = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);

      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && aiPrev === bj) {
        const trans = prev2[j - 2] + 1;
        if (trans < val) val = trans;
      }

      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }

    if (rowMin > maxDist) return maxDist + 1;

    const tmp = prev2;
    prev2 = prev1;
    prev1 = curr;
    curr = tmp;
  }

  return prev1[n];
}

function lowerBound(sorted: string[], target: string): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface OfflineIndexStats {
  dictionaryCount: number;
  enabledDictionaryCount: number;
  xdxfDictionaryCount: number;
  csvDictionaryCount: number;
  communityDictionaryCount: number;
  totalEntries: number;
  uniqueTerms: number;
  trigramKeys: number;
  buildMs: number;
  workerBacked?: boolean;
}

export interface OfflineIndexSyncPatch {
  /** Full replacement or newly added/updated dictionaries */
  upserts: OfflineCsvDictionaryRecord[];
  /** Lightweight toggle-only updates (zero entry serialization across Worker IPC) */
  enabledPatches: Array<{ id: string; enabled: boolean; updatedAt: string }>;
  /** Deleted dictionary IDs */
  removeIds: string[];
  /** Canonical display/search order of live dictionary IDs */
  orderedIds: string[];
}

interface ScoredHit {
  matchType: OfflineMatchType;
  score: number;
  matchedLemma?: string;
  deinflectionChain?: string[];
  deinflectionLang?: DeinflectionLanguage;
}

const MAX_FUZZY_CANDIDATE_EVALS = 1_500;
const MAX_TRIGRAM_POSTINGS_COMMON = 6_000;

/**
 * Multi-tier, 100% offline in-memory index supporting XDXF, Yomitan/JMdict, StarDict, DSL & CSV:
 * - Sub-millisecond O(1) single-word lookup (`lookupSingleWord`) across `exactMap`,
 *   `synonymMap` (secondary <k>, <opt> variants, <tr> readings, <sr> synonyms), `foldedKeyMap`,
 *   and morphological deinflection / lemmatization (Japanese, Korean, Latin/Romance & English)
 * - O(log N) binary-search prefix matching & instant autocomplete (`sortedKeys`)
 * - Zero-allocation trigram-accelerated Damerau-Levenshtein typo tolerance & bounded top-N ranking
 * - Designed to run inside `offlineDictSearch.worker.ts` (100k+ entries with 0 main-thread FPS drops)
 *   while maintaining full in-thread compatibility for tests and Worker-restricted environments.
 */
export class OfflineDictionaryIndex {
  private slots: IndexedEntrySlot[] = [];
  private exactMap = new Map<string, number[]>();
  private synonymMap = new Map<string, number[]>();
  private foldedKeyMap = new Map<string, number[]>();
  private sortedKeys: string[] = [];
  private trigramMap = new Map<string, number[]>();
  private entriesByDict = new Map<string, OfflineDictEntry[]>();
  private parseCache = new Map<string, { sig: string; entries: OfflineDictEntry[] }>();
  private dictRecords = new Map<string, OfflineCsvDictionaryRecord>();
  private orderedDictIds: string[] = [];
  private stats: OfflineIndexStats = {
    dictionaryCount: 0,
    enabledDictionaryCount: 0,
    xdxfDictionaryCount: 0,
    csvDictionaryCount: 0,
    communityDictionaryCount: 0,
    totalEntries: 0,
    uniqueTerms: 0,
    trigramKeys: 0,
    buildMs: 0,
  };

  private resolveDictionaryEntries(dict: OfflineCsvDictionaryRecord): OfflineDictEntry[] {
    const sourceFormat: OfflineDictSourceFormat = dict.sourceFormat ?? "csv";

    // Zero-parse fast path when pre-parsed entries are attached (e.g. Worker import, community formats, or IDB cache)
    if (Array.isArray(dict.parsedEntries) && dict.parsedEntries.length === dict.entryCount) {
      return dict.parsedEntries;
    }

    if (sourceFormat === "yomitan" || sourceFormat === "stardict" || sourceFormat === "dsl") {
      return dict.parsedEntries ?? [];
    }

    const sig = `${sourceFormat}|${dict.updatedAt}|${dict.byteSize}|${dict.entryCount}|${dict.format.delimiter}|${dict.format.columns.termCol}|${dict.format.columns.definitionCol}`;
    const cached = this.parseCache.get(dict.id);
    if (cached && cached.sig === sig) {
      return cached.entries;
    }

    let parsedEntries: OfflineDictEntry[] = [];
    try {
      if (sourceFormat === "xdxf") {
        const xml = dict.rawXdxf ?? "";
        if (xml.trim().length > 0) {
          parsedEntries = parseXdxfEntries(xml, {
            compression: dict.xdxfMeta?.compression ?? "none",
          }).entries;
        }
      } else {
        parsedEntries = parseOfflineDictEntries(dict.rawCsv, dict.format).entries;
      }
    } catch {
      parsedEntries = [];
    }

    this.parseCache.set(dict.id, { sig, entries: parsedEntries });
    return parsedEntries;
  }

  /**
   * Incremental sync entry point used by the Web Worker client so toggling or editing
   * a single dictionary never re-transfers untouched 100k-entry dictionaries over IPC.
   */
  syncDictionaries(patch: OfflineIndexSyncPatch): OfflineIndexStats {
    for (const id of patch.removeIds) {
      this.dictRecords.delete(id);
      this.parseCache.delete(id);
      this.entriesByDict.delete(id);
    }

    for (const record of patch.upserts) {
      this.dictRecords.set(record.id, record);
    }

    for (const toggle of patch.enabledPatches) {
      const existing = this.dictRecords.get(toggle.id);
      if (existing) {
        this.dictRecords.set(toggle.id, {
          ...existing,
          enabled: toggle.enabled,
          updatedAt: toggle.updatedAt,
        });
      }
    }

    this.orderedDictIds = patch.orderedIds.filter((id) => this.dictRecords.has(id));
    const orderedRecords: OfflineCsvDictionaryRecord[] = [];
    for (const id of this.orderedDictIds) {
      const rec = this.dictRecords.get(id);
      if (rec) orderedRecords.push(rec);
    }

    return this.rebuildFromOrdered(orderedRecords);
  }

  rebuild(dictionaries: OfflineCsvDictionaryRecord[]): OfflineIndexStats {
    this.dictRecords.clear();
    this.orderedDictIds = [];
    for (const dict of dictionaries) {
      this.dictRecords.set(dict.id, dict);
      this.orderedDictIds.push(dict.id);
    }
    return this.rebuildFromOrdered(dictionaries);
  }

  private rebuildFromOrdered(dictionaries: OfflineCsvDictionaryRecord[]): OfflineIndexStats {
    const t0 = performance.now();
    this.slots = [];
    this.exactMap = new Map();
    this.synonymMap = new Map();
    this.foldedKeyMap = new Map();
    this.trigramMap = new Map();
    this.entriesByDict = new Map();

    // Evict deleted dictionaries from parse cache
    const liveIds = new Set(dictionaries.map((d) => d.id));
    for (const cachedId of this.parseCache.keys()) {
      if (!liveIds.has(cachedId)) {
        this.parseCache.delete(cachedId);
      }
    }

    let enabledCount = 0;
    let xdxfCount = 0;
    let csvCount = 0;
    let communityCount = 0;

    for (const dict of dictionaries) {
      const sourceFormat: OfflineDictSourceFormat = dict.sourceFormat ?? "csv";
      if (sourceFormat === "xdxf") xdxfCount += 1;
      else if (sourceFormat === "csv") csvCount += 1;
      else communityCount += 1;

      const parsedEntries = this.resolveDictionaryEntries(dict);
      this.entriesByDict.set(dict.id, parsedEntries);

      if (!dict.enabled) continue;
      enabledCount += 1;

      for (let eIdx = 0; eIdx < parsedEntries.length; eIdx++) {
        const entry = parsedEntries[eIdx];
        const slotIdx = this.slots.length;
        const normTerm = normalizeLookupKey(entry.term);
        if (!normTerm) continue;

        const normReading = entry.reading ? normalizeLookupKey(entry.reading) : "";
        const normSynonyms: string[] = [];
        for (let sIdx = 0; sIdx < entry.synonyms.length; sIdx++) {
          const ns = normalizeLookupKey(entry.synonyms[sIdx]);
          if (ns) normSynonyms.push(ns);
        }

        const metaParts = [
          entry.definition,
          entry.example ?? "",
          entry.partOfSpeech ?? "",
          entry.tags.join(" "),
          entry.extras.map((x) => x.value).join(" "),
        ];
        const normDefAndMeta = normalizeLookupKey(metaParts.join(" "));

        this.slots.push({
          dictionaryId: dict.id,
          dictionaryName: dict.name,
          sourceLang: dict.sourceLang,
          targetLang: dict.targetLang,
          sourceFormat,
          normTerm,
          normReading,
          normSynonyms,
          normDefAndMeta,
          entry,
        });

        this.pushToMap(this.exactMap, normTerm, slotIdx);

        const foldedTerm = foldJoiners(normTerm);
        if (foldedTerm && foldedTerm !== normTerm) {
          this.pushToMap(this.foldedKeyMap, foldedTerm, slotIdx);
        }

        if (normReading && normReading !== normTerm) {
          this.pushToMap(this.synonymMap, normReading, slotIdx);
        }
        for (let sIdx = 0; sIdx < normSynonyms.length; sIdx++) {
          const syn = normSynonyms[sIdx];
          this.pushToMap(this.synonymMap, syn, slotIdx);
          const foldedSyn = foldJoiners(syn);
          if (foldedSyn && foldedSyn !== syn) {
            this.pushToMap(this.foldedKeyMap, foldedSyn, slotIdx);
          }
        }

        // Index term trigrams for fast fuzzy candidate narrowing
        const grams = extractTrigrams(normTerm);
        for (let gIdx = 0; gIdx < grams.length; gIdx++) {
          this.pushToMap(this.trigramMap, grams[gIdx], slotIdx);
        }
      }
    }

    this.sortedKeys = Array.from(this.exactMap.keys()).sort();

    const buildMs = Math.max(0.05, Number((performance.now() - t0).toFixed(2)));
    this.stats = {
      dictionaryCount: dictionaries.length,
      enabledDictionaryCount: enabledCount,
      xdxfDictionaryCount: xdxfCount,
      csvDictionaryCount: csvCount,
      communityDictionaryCount: communityCount,
      totalEntries: this.slots.length,
      uniqueTerms: this.sortedKeys.length,
      trigramKeys: this.trigramMap.size,
      buildMs,
    };
    return this.stats;
  }

  getStats(): OfflineIndexStats {
    return this.stats;
  }

  getDictionaryEntries(dictionaryId: string): OfflineDictEntry[] {
    return this.entriesByDict.get(dictionaryId) ?? [];
  }

  /**
   * Returns only a bounded slice of entries across one dictionary or all enabled dictionaries
   * so browse views never transfer 100k+ entries across the Worker boundary.
   */
  getBrowseEntries(options?: {
    dictionaryId?: string;
    offset?: number;
    limit?: number;
  }): Array<{ dictionaryId: string; entry: OfflineDictEntry }> {
    const offset = Math.max(0, options?.offset ?? 0);
    const limit = Math.max(1, Math.min(200, options?.limit ?? 24));
    const dictFilter =
      options?.dictionaryId && options.dictionaryId !== "all"
        ? options.dictionaryId
        : undefined;

    const items: Array<{ dictionaryId: string; entry: OfflineDictEntry }> = [];
    let skipped = 0;

    for (const id of this.orderedDictIds) {
      const rec = this.dictRecords.get(id);
      if (!rec) continue;
      if (dictFilter ? rec.id !== dictFilter : !rec.enabled) continue;

      const entries = this.entriesByDict.get(id) ?? [];
      if (skipped + entries.length <= offset) {
        skipped += entries.length;
        continue;
      }

      const startIdx = Math.max(0, offset - skipped);
      skipped += startIdx;

      for (let i = startIdx; i < entries.length; i++) {
        items.push({ dictionaryId: id, entry: entries[i] });
        if (items.length >= limit) return items;
      }
    }

    return items;
  }

  /**
   * Dedicated sub-millisecond O(1) single-word lookup fast path.
   * Directly probes exact headwords, secondary <k>/<opt>/synonym/reading keys, and
   * hyphen/apostrophe-folded keys with zero prefix scanning, zero trigram allocation,
   * and zero full-text scanning.
   */
  lookupSingleWord(
    rawWord: string,
    options?: {
      dictionaryId?: string;
      limit?: number;
    }
  ): OfflineDictSearchResult {
    const t0 = performance.now();
    const limit = Math.max(1, Math.min(60, options?.limit ?? 12));
    const dictFilter =
      options?.dictionaryId && options.dictionaryId !== "all"
        ? options.dictionaryId
        : undefined;

    const normalizedQuery = normalizeLookupKey(rawWord);
    if (!normalizedQuery) {
      return {
        query: rawWord,
        normalizedQuery: "",
        mode: "exact",
        totalMatches: 0,
        elapsedMs: 0,
        matches: [],
      };
    }

    const matches: OfflineDictSearchMatch[] = [];
    const seenSlots = new Set<number>();
    const matchedCandidates: DeinflectionCandidate[] = [];

    const collect = (
      indices: number[] | undefined,
      matchType: OfflineMatchType,
      score: number,
      lemmaMeta?: {
        matchedLemma: string;
        deinflectionChain: string[];
        deinflectionLang: DeinflectionLanguage;
      }
    ): boolean => {
      if (!indices) return false;
      let added = false;
      for (let i = 0; i < indices.length; i++) {
        const slotIdx = indices[i];
        if (seenSlots.has(slotIdx)) continue;
        const slot = this.slots[slotIdx];
        if (!slot) continue;
        if (dictFilter && slot.dictionaryId !== dictFilter) continue;
        seenSlots.add(slotIdx);
        added = true;
        matches.push({
          dictionaryId: slot.dictionaryId,
          dictionaryName: slot.dictionaryName,
          sourceLang: slot.sourceLang,
          targetLang: slot.targetLang,
          sourceFormat: slot.sourceFormat,
          matchType,
          score,
          entry: slot.entry,
          ...(lemmaMeta ?? {}),
        });
      }
      return added;
    };

    // Tier 1: O(1) exact headword
    collect(this.exactMap.get(normalizedQuery), "exact", 1000);

    // Tier 2: O(1) exact secondary <k>, <opt> variant, reading, or synonym
    collect(this.synonymMap.get(normalizedQuery), "synonym", 920);

    // Tier 2b: O(1) joiner-folded lookup (e.g. "wabisabi" -> "wabi-sabi")
    const folded = foldJoiners(normalizedQuery);
    collect(this.foldedKeyMap.get(folded), "synonym", 880);

    // Tier 2c: O(1) Morphological Deinflection / Lemmatization (JP, KO, PT/ES/FR/IT/EN)
    const deinf = deinflectQuery(rawWord);
    for (const cand of deinf.candidates) {
      const exactLemma = this.exactMap.get(cand.normalizedTerm);
      const synLemma = this.synonymMap.get(cand.normalizedTerm);
      const lemmaMeta = {
        matchedLemma: cand.term,
        deinflectionChain: cand.reasons,
        deinflectionLang: cand.language,
      };
      const exactScore = Math.round(860 + cand.score * 0.9 - (cand.depth - 1) * 3);
      const synScore = Math.round(820 + cand.score * 0.8 - (cand.depth - 1) * 3);
      const hitExact = collect(exactLemma, "lemma", exactScore, lemmaMeta);
      const hitSyn = collect(synLemma, "lemma", synScore, lemmaMeta);
      if (hitExact || hitSyn) {
        matchedCandidates.push(cand);
      }
    }

    matches.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.entry.term.localeCompare(b.entry.term);
    });

    const elapsedMs = Number((performance.now() - t0).toFixed(3));
    return {
      query: rawWord,
      normalizedQuery,
      mode: "exact",
      totalMatches: matches.length,
      elapsedMs,
      matches: matches.length > limit ? matches.slice(0, limit) : matches,
      deinflectionCandidates: matchedCandidates.length > 0 ? matchedCandidates : undefined,
    };
  }

  /**
   * Instant O(log N) prefix autocomplete suggestions from active offline dictionaries.
   */
  autocomplete(prefix: string, limit = 8, dictionaryId?: string): string[] {
    const norm = normalizeLookupKey(prefix);
    if (!norm) return [];

    const dictFilter = dictionaryId && dictionaryId !== "all" ? dictionaryId : undefined;
    const start = lowerBound(this.sortedKeys, norm);
    const results: string[] = [];
    const seen = new Set<string>();

    for (let i = start; i < this.sortedKeys.length && results.length < limit; i++) {
      const key = this.sortedKeys[i];
      if (!key.startsWith(norm)) break;
      const indices = this.exactMap.get(key) ?? [];
      for (let j = 0; j < indices.length; j++) {
        const slot = this.slots[indices[j]];
        if (!slot) continue;
        if (dictFilter && slot.dictionaryId !== dictFilter) continue;
        if (!seen.has(slot.entry.term)) {
          seen.add(slot.entry.term);
          results.push(slot.entry.term);
          if (results.length >= limit) break;
        }
      }
    }
    return results;
  }

  /**
   * Multi-tier ranked search returning strictly the top-N matches.
   * Optimized for 100k+ entries with rarest-trigram-first voting, zero-allocation
   * Damerau-Levenshtein, and bounded top-N match construction.
   */
  search(
    rawQuery: string,
    options?: {
      mode?: OfflineSearchMode;
      dictionaryId?: string;
      limit?: number;
    }
  ): OfflineDictSearchResult {
    const mode: OfflineSearchMode = options?.mode ?? "smart";
    if (mode === "exact") {
      return this.lookupSingleWord(rawQuery, {
        dictionaryId: options?.dictionaryId,
        limit: options?.limit ?? 40,
      });
    }

    const t0 = performance.now();
    const limit = Math.max(1, Math.min(200, options?.limit ?? 40));
    const dictFilter =
      options?.dictionaryId && options.dictionaryId !== "all"
        ? options.dictionaryId
        : undefined;

    const normalizedQuery = normalizeLookupKey(rawQuery);
    if (!normalizedQuery) {
      return {
        query: rawQuery,
        normalizedQuery: "",
        mode,
        totalMatches: 0,
        elapsedMs: 0,
        matches: [],
      };
    }

    const scored = new Map<number, ScoredHit>();
    const matchedCandidates: DeinflectionCandidate[] = [];

    const recordHit = (
      slotIdx: number,
      matchType: OfflineMatchType,
      score: number,
      lemmaMeta?: {
        matchedLemma: string;
        deinflectionChain: string[];
        deinflectionLang: DeinflectionLanguage;
      }
    ): boolean => {
      const slot = this.slots[slotIdx];
      if (!slot) return false;
      if (dictFilter && slot.dictionaryId !== dictFilter) return false;
      const existing = scored.get(slotIdx);
      if (!existing || score > existing.score) {
        scored.set(slotIdx, {
          matchType,
          score,
          ...(lemmaMeta ?? {}),
        });
        return true;
      }
      return false;
    };

    // Tier 1: O(1) Exact headword match
    const exactHits = this.exactMap.get(normalizedQuery);
    if (exactHits) {
      for (let i = 0; i < exactHits.length; i++) recordHit(exactHits[i], "exact", 1000);
    }

    // Tier 2: O(1) Exact synonym / <opt> variant / reading match
    const synHits = this.synonymMap.get(normalizedQuery);
    if (synHits) {
      for (let i = 0; i < synHits.length; i++) recordHit(synHits[i], "synonym", 920);
    }

    // Tier 2b: O(1) Joiner-folded match
    const foldedHits = this.foldedKeyMap.get(foldJoiners(normalizedQuery));
    if (foldedHits) {
      for (let i = 0; i < foldedHits.length; i++) recordHit(foldedHits[i], "synonym", 880);
    }

    // Tier 2c: O(1) Morphological Deinflection / Lemmatization (JP, KO, PT/ES/FR/IT/EN)
    if (mode === "smart" || mode === "fulltext") {
      const deinf = deinflectQuery(rawQuery);
      for (const cand of deinf.candidates) {
        const lemmaMeta = {
          matchedLemma: cand.term,
          deinflectionChain: cand.reasons,
          deinflectionLang: cand.language,
        };
        const exactScore = Math.round(860 + cand.score * 0.9 - (cand.depth - 1) * 3);
        const synScore = Math.round(820 + cand.score * 0.8 - (cand.depth - 1) * 3);
        let candHit = false;
        const lemmaExact = this.exactMap.get(cand.normalizedTerm);
        if (lemmaExact) {
          for (let i = 0; i < lemmaExact.length; i++) {
            if (recordHit(lemmaExact[i], "lemma", exactScore, lemmaMeta)) candHit = true;
          }
        }
        const lemmaSyn = this.synonymMap.get(cand.normalizedTerm);
        if (lemmaSyn) {
          for (let i = 0; i < lemmaSyn.length; i++) {
            if (recordHit(lemmaSyn[i], "lemma", synScore, lemmaMeta)) candHit = true;
          }
        }
        if (candHit) {
          matchedCandidates.push(cand);
        }
      }
    }

    // Tier 3: O(log N) Binary-search prefix match
    const start = lowerBound(this.sortedKeys, normalizedQuery);
    const maxPrefixScan = Math.max(160, limit * 3);
    for (let i = start; i < this.sortedKeys.length && i - start < maxPrefixScan; i++) {
      const key = this.sortedKeys[i];
      if (!key.startsWith(normalizedQuery)) break;
      if (key === normalizedQuery) continue;
      const lenDelta = key.length - normalizedQuery.length;
      const score = Math.max(700, 860 - lenDelta * 8);
      const indices = this.exactMap.get(key) ?? [];
      for (let j = 0; j < indices.length; j++) recordHit(indices[j], "prefix", score);
    }

    // Tier 4: Rarest-first trigram-accelerated fuzzy & substring term match
    if ((mode === "smart" || mode === "fulltext") && normalizedQuery.length >= 2) {
      const qGrams = extractTrigrams(normalizedQuery);
      const postingLists: number[][] = [];
      for (let g = 0; g < qGrams.length; g++) {
        const list = this.trigramMap.get(qGrams[g]);
        if (list && list.length > 0) {
          postingLists.push(list);
        }
      }

      // Process rarest trigram postings first for maximum selectivity on 100k+ indices
      postingLists.sort((a, b) => a.length - b.length);

      const candidateVotes = new Map<number, number>();
      let usedLists = 0;
      for (let p = 0; p < postingLists.length; p++) {
        const list = postingLists[p];
        if (
          list.length > MAX_TRIGRAM_POSTINGS_COMMON &&
          qGrams.length > 3 &&
          usedLists >= 2
        ) {
          continue;
        }
        usedLists += 1;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          candidateVotes.set(idx, (candidateVotes.get(idx) ?? 0) + 1);
        }
      }

      const qLen = normalizedQuery.length;
      const maxEdit = qLen >= 7 ? 2 : qLen >= 4 ? 1 : 0;
      const minVotesForFuzzy = Math.max(1, Math.floor(qGrams.length * 0.35));

      let fuzzyCandidates: Array<[number, number]>;
      if (candidateVotes.size > MAX_FUZZY_CANDIDATE_EVALS) {
        // Keep only highest-overlap candidates before running Damerau-Levenshtein
        fuzzyCandidates = [];
        for (const entry of candidateVotes.entries()) {
          if (entry[1] >= minVotesForFuzzy) {
            fuzzyCandidates.push(entry);
          }
        }
        if (fuzzyCandidates.length > MAX_FUZZY_CANDIDATE_EVALS) {
          fuzzyCandidates.sort((a, b) => b[1] - a[1]);
          fuzzyCandidates.length = MAX_FUZZY_CANDIDATE_EVALS;
        }
      } else {
        fuzzyCandidates = Array.from(candidateVotes.entries());
      }

      for (let i = 0; i < fuzzyCandidates.length; i++) {
        const slotIdx = fuzzyCandidates[i][0];
        const votes = fuzzyCandidates[i][1];
        if (scored.has(slotIdx)) continue;
        const slot = this.slots[slotIdx];
        if (!slot) continue;
        if (dictFilter && slot.dictionaryId !== dictFilter) continue;

        if (slot.normTerm.includes(normalizedQuery)) {
          recordHit(slotIdx, "prefix", 680 - Math.min(80, slot.normTerm.length));
          continue;
        }

        if (
          maxEdit > 0 &&
          votes >= minVotesForFuzzy &&
          Math.abs(slot.normTerm.length - qLen) <= maxEdit
        ) {
          const dist = damerauLevenshteinBounded(normalizedQuery, slot.normTerm, maxEdit);
          if (dist <= maxEdit) {
            recordHit(slotIdx, "fuzzy", 620 - dist * 85 + votes * 4);
          }
        }
      }
    }

    // Tier 5: Full-text definition, example, synonym & tag scan (with bounded match ceiling)
    if (
      mode === "fulltext" ||
      (mode === "smart" && scored.size < 12 && normalizedQuery.length >= 2)
    ) {
      const tokens = normalizedQuery.split(" ").filter((t) => t.length >= 2);
      if (tokens.length > 0) {
        const fulltextCap = mode === "smart" ? limit * 3 : Math.max(limit * 8, 500);
        for (let idx = 0; idx < this.slots.length; idx++) {
          if (scored.has(idx)) continue;
          const slot = this.slots[idx];
          if (dictFilter && slot.dictionaryId !== dictFilter) continue;

          if (slot.normSynonyms.some((s) => s.includes(normalizedQuery))) {
            recordHit(idx, "synonym", 640);
            if (scored.size >= fulltextCap) break;
            continue;
          }
          if (slot.normReading && slot.normReading.includes(normalizedQuery)) {
            recordHit(idx, "synonym", 630);
            if (scored.size >= fulltextCap) break;
            continue;
          }
          if (tokens.every((tok) => slot.normDefAndMeta.includes(tok))) {
            const phraseBonus = slot.normDefAndMeta.includes(normalizedQuery) ? 50 : 0;
            recordHit(idx, "definition", 480 + phraseBonus);
            if (scored.size >= fulltextCap) break;
          }
        }
      }
    }

    const totalMatches = scored.size;
    const topMatches = this.selectTopNMatches(scored, limit);
    const elapsedMs = Number((performance.now() - t0).toFixed(3));

    return {
      query: rawQuery,
      normalizedQuery,
      mode,
      totalMatches,
      elapsedMs,
      matches: topMatches,
      deinflectionCandidates: matchedCandidates.length > 0 ? matchedCandidates : undefined,
    };
  }

  /**
   * Selects strictly the top-N matches without constructing full match DTOs
   * for thousands of low-ranked candidates on 100k+ dictionaries.
   */
  private selectTopNMatches(
    scored: Map<number, ScoredHit>,
    limit: number
  ): OfflineDictSearchMatch[] {
    const comparePairs = (
      aSlotIdx: number,
      aScore: number,
      bSlotIdx: number,
      bScore: number
    ): number => {
      if (aScore !== bScore) return bScore - aScore;
      return this.slots[aSlotIdx].entry.term.localeCompare(
        this.slots[bSlotIdx].entry.term
      );
    };

    const toMatch = (slotIdx: number, meta: ScoredHit): OfflineDictSearchMatch => {
      const slot = this.slots[slotIdx];
      return {
        dictionaryId: slot.dictionaryId,
        dictionaryName: slot.dictionaryName,
        sourceLang: slot.sourceLang,
        targetLang: slot.targetLang,
        sourceFormat: slot.sourceFormat,
        matchType: meta.matchType,
        score: meta.score,
        entry: slot.entry,
        matchedLemma: meta.matchedLemma,
        deinflectionChain: meta.deinflectionChain,
        deinflectionLang: meta.deinflectionLang,
      };
    };

    if (scored.size <= limit * 2) {
      const all = Array.from(scored.entries());
      all.sort((a, b) => comparePairs(a[0], a[1].score, b[0], b[1].score));
      const count = Math.min(limit, all.length);
      const out: OfflineDictSearchMatch[] = new Array(count);
      for (let i = 0; i < count; i++) {
        out[i] = toMatch(all[i][0], all[i][1]);
      }
      return out;
    }

    // Bounded top-N insertion for large match sets (rejects inferior scores in O(1))
    const top: Array<[number, ScoredHit]> = [];
    for (const entry of scored.entries()) {
      const [slotIdx, meta] = entry;
      if (top.length === limit) {
        const worst = top[limit - 1];
        if (meta.score < worst[1].score) continue;
        if (
          meta.score === worst[1].score &&
          this.slots[slotIdx].entry.term.localeCompare(
            this.slots[worst[0]].entry.term
          ) >= 0
        ) {
          continue;
        }
      }

      // Binary search insertion position in descending-ordered top array
      let lo = 0;
      let hi = top.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (comparePairs(slotIdx, meta.score, top[mid][0], top[mid][1].score) < 0) {
          hi = mid;
        } else {
          lo = mid + 1;
        }
      }
      top.splice(lo, 0, entry);
      if (top.length > limit) {
        top.pop();
      }
    }

    const out: OfflineDictSearchMatch[] = new Array(top.length);
    for (let i = 0; i < top.length; i++) {
      out[i] = toMatch(top[i][0], top[i][1]);
    }
    return out;
  }

  private pushToMap(map: Map<string, number[]>, key: string, value: number): void {
    const existing = map.get(key);
    if (existing) {
      existing.push(value);
    } else {
      map.set(key, [value]);
    }
  }
}
