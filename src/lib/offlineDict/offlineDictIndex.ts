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
 * Optimal String Alignment (restricted Damerau-Levenshtein) distance with early-exit max threshold.
 * Handles adjacent transpositions (e.g. "komoerbi" -> "komorebi") in 1 edit.
 */
export function damerauLevenshteinBounded(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    let rowMin = maxDist + 1;
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const bj = b.charCodeAt(j - 1);
      const cost = ai === bj ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (
        i > 1 &&
        j > 1 &&
        ai === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === bj
      ) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }

  return dp[m][n];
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
}

/**
 * Multi-tier, 100% offline in-memory index supporting XDXF, Yomitan/JMdict, StarDict, DSL & CSV:
 * - Sub-millisecond O(1) single-word lookup (`lookupSingleWord`) across `exactMap`,
 *   `synonymMap` (secondary <k>, <opt> variants, <tr> readings, <sr> synonyms), `foldedKeyMap`,
 *   and morphological deinflection / lemmatization (Japanese, Korean, Latin/Romance & English)
 * - O(log N) binary-search prefix matching & instant autocomplete (`sortedKeys`)
 * - Trigram-accelerated Damerau-Levenshtein typo tolerance & full-text definition search
 * - Incremental per-dictionary parse cache so untouched dictionaries never re-parse on updates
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

  rebuild(dictionaries: OfflineCsvDictionaryRecord[]): OfflineIndexStats {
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

      for (const entry of parsedEntries) {
        const slotIdx = this.slots.length;
        const normTerm = normalizeLookupKey(entry.term);
        if (!normTerm) continue;

        const normReading = entry.reading ? normalizeLookupKey(entry.reading) : "";
        const normSynonyms = entry.synonyms
          .map((s) => normalizeLookupKey(s))
          .filter(Boolean);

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
        for (const syn of normSynonyms) {
          this.pushToMap(this.synonymMap, syn, slotIdx);
          const foldedSyn = foldJoiners(syn);
          if (foldedSyn && foldedSyn !== syn) {
            this.pushToMap(this.foldedKeyMap, foldedSyn, slotIdx);
          }
        }

        // Index term trigrams for fast fuzzy candidate narrowing
        for (const gram of extractTrigrams(normTerm)) {
          this.pushToMap(this.trigramMap, gram, slotIdx);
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

    const start = lowerBound(this.sortedKeys, norm);
    const results: string[] = [];
    const seen = new Set<string>();

    for (let i = start; i < this.sortedKeys.length && results.length < limit; i++) {
      const key = this.sortedKeys[i];
      if (!key.startsWith(norm)) break;
      const indices = this.exactMap.get(key) ?? [];
      for (const idx of indices) {
        const slot = this.slots[idx];
        if (!slot) continue;
        if (dictionaryId && slot.dictionaryId !== dictionaryId) continue;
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
   * Multi-tier ranked search across the in-memory index.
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
    const dictFilter = options?.dictionaryId && options.dictionaryId !== "all"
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

    interface ScoredHit {
      matchType: OfflineMatchType;
      score: number;
      matchedLemma?: string;
      deinflectionChain?: string[];
      deinflectionLang?: DeinflectionLanguage;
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
      for (const idx of exactHits) recordHit(idx, "exact", 1000);
    }

    // Tier 2: O(1) Exact synonym / <opt> variant / reading match
    const synHits = this.synonymMap.get(normalizedQuery);
    if (synHits) {
      for (const idx of synHits) recordHit(idx, "synonym", 920);
    }

    // Tier 2b: O(1) Joiner-folded match
    const foldedHits = this.foldedKeyMap.get(foldJoiners(normalizedQuery));
    if (foldedHits) {
      for (const idx of foldedHits) recordHit(idx, "synonym", 880);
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
          for (const idx of lemmaExact) {
            if (recordHit(idx, "lemma", exactScore, lemmaMeta)) candHit = true;
          }
        }
        const lemmaSyn = this.synonymMap.get(cand.normalizedTerm);
        if (lemmaSyn) {
          for (const idx of lemmaSyn) {
            if (recordHit(idx, "lemma", synScore, lemmaMeta)) candHit = true;
          }
        }
        if (candHit) {
          matchedCandidates.push(cand);
        }
      }
    }

    // Tier 3: O(log N) Binary-search prefix match
    const start = lowerBound(this.sortedKeys, normalizedQuery);
    const maxPrefixScan = 160;
    for (let i = start; i < this.sortedKeys.length && i - start < maxPrefixScan; i++) {
      const key = this.sortedKeys[i];
      if (!key.startsWith(normalizedQuery)) break;
      if (key === normalizedQuery) continue;
      const lenDelta = key.length - normalizedQuery.length;
      const score = Math.max(700, 860 - lenDelta * 8);
      const indices = this.exactMap.get(key) ?? [];
      for (const idx of indices) recordHit(idx, "prefix", score);
    }

    // Tier 4: Trigram-accelerated fuzzy & substring term match
    if ((mode === "smart" || mode === "fulltext") && normalizedQuery.length >= 2) {
      const qGrams = extractTrigrams(normalizedQuery);
      const candidateVotes = new Map<number, number>();
      for (const gram of qGrams) {
        const list = this.trigramMap.get(gram);
        if (!list) continue;
        if (list.length > 2500 && qGrams.length > 3) continue;
        for (const idx of list) {
          candidateVotes.set(idx, (candidateVotes.get(idx) ?? 0) + 1);
        }
      }

      const maxEdit = normalizedQuery.length >= 7 ? 2 : normalizedQuery.length >= 4 ? 1 : 0;

      for (const [slotIdx, votes] of candidateVotes.entries()) {
        if (scored.has(slotIdx)) continue;
        const slot = this.slots[slotIdx];
        if (!slot) continue;
        if (dictFilter && slot.dictionaryId !== dictFilter) continue;

        if (slot.normTerm.includes(normalizedQuery)) {
          recordHit(slotIdx, "prefix", 680 - Math.min(80, slot.normTerm.length));
          continue;
        }

        if (maxEdit > 0 && votes >= Math.max(1, Math.floor(qGrams.length * 0.35))) {
          const dist = damerauLevenshteinBounded(normalizedQuery, slot.normTerm, maxEdit);
          if (dist <= maxEdit) {
            recordHit(slotIdx, "fuzzy", 620 - dist * 85 + votes * 4);
          }
        }
      }
    }

    // Tier 5: Full-text definition, example, synonym & tag scan
    if (mode === "fulltext" || (mode === "smart" && scored.size < 12 && normalizedQuery.length >= 2)) {
      const tokens = normalizedQuery.split(" ").filter((t) => t.length >= 2);
      if (tokens.length > 0) {
        for (let idx = 0; idx < this.slots.length; idx++) {
          if (scored.has(idx)) continue;
          const slot = this.slots[idx];
          if (dictFilter && slot.dictionaryId !== dictFilter) continue;

          if (slot.normSynonyms.some((s) => s.includes(normalizedQuery))) {
            recordHit(idx, "synonym", 640);
            continue;
          }
          if (slot.normReading && slot.normReading.includes(normalizedQuery)) {
            recordHit(idx, "synonym", 630);
            continue;
          }
          if (tokens.every((tok) => slot.normDefAndMeta.includes(tok))) {
            const phraseBonus = slot.normDefAndMeta.includes(normalizedQuery) ? 50 : 0;
            recordHit(idx, "definition", 480 + phraseBonus);
            if (scored.size >= limit * 3 && mode === "smart") break;
          }
        }
      }
    }

    const sortedMatches: OfflineDictSearchMatch[] = Array.from(scored.entries())
      .map(([slotIdx, meta]) => {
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
      })
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.entry.term.localeCompare(b.entry.term);
      });

    const elapsedMs = Number((performance.now() - t0).toFixed(3));

    return {
      query: rawQuery,
      normalizedQuery,
      mode,
      totalMatches: sortedMatches.length,
      elapsedMs,
      matches: sortedMatches.slice(0, limit),
      deinflectionCandidates: matchedCandidates.length > 0 ? matchedCandidates : undefined,
    };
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
