import type { StateCreator } from "zustand";
import type { HibiStoreState, OfflineDictSlice } from "@/store/types";
import { translateNow } from "@/lib/i18n/i18nEngine";
import { parseOfflineDictEntries, serializeEntriesToCsv } from "@/lib/offlineDict/csvParser";
import { parseXdxfEntries, serializeEntriesToXdxf } from "@/lib/offlineDict/xdxfParser";
import type { OfflineIndexStats } from "@/lib/offlineDict/offlineDictIndex";
import { offlineDictSearchClient } from "@/lib/offlineDict/offlineDictSearchClient";
import {
  BUILTIN_OFFLINE_CSV_PACKS,
  BUILTIN_OFFLINE_XDXF_PACKS,
  buildDictionaryRecordFromCommunity,
  buildDictionaryRecordFromCsv,
  buildDictionaryRecordFromXdxf,
  createDefaultStarterDictionaries,
  loadOfflineDictionariesFromStorage,
  saveAllOfflineDictionariesToStorage,
} from "@/lib/offlineDict/offlineDictStorage";
import type {
  CsvFormatConfig,
  OfflineCsvDictionaryRecord,
  OfflineDictEntry,
  OfflineDictSearchResult,
  OfflineSearchMode,
} from "@/lib/offlineDict/offlineDictTypes";

function summarizeInitialStats(records: OfflineCsvDictionaryRecord[]): OfflineIndexStats {
  let enabledDictionaryCount = 0;
  let xdxfDictionaryCount = 0;
  let csvDictionaryCount = 0;
  let communityDictionaryCount = 0;
  let totalEntries = 0;

  for (const dict of records) {
    const fmt = dict.sourceFormat ?? "csv";
    if (fmt === "xdxf") xdxfDictionaryCount += 1;
    else if (fmt === "csv") csvDictionaryCount += 1;
    else communityDictionaryCount += 1;

    if (dict.enabled) {
      enabledDictionaryCount += 1;
      totalEntries += dict.entryCount;
    }
  }

  return {
    dictionaryCount: records.length,
    enabledDictionaryCount,
    xdxfDictionaryCount,
    csvDictionaryCount,
    communityDictionaryCount,
    totalEntries,
    uniqueTerms: totalEntries,
    trigramKeys: 0,
    buildMs: 0,
    workerBacked: offlineDictSearchClient.isWorkerActive(),
  };
}

const initialRecords = createDefaultStarterDictionaries();
const initialStats: OfflineIndexStats = summarizeInitialStats(initialRecords);

export const createOfflineDictSlice: StateCreator<
  HibiStoreState,
  [],
  [],
  OfflineDictSlice
> = (set, get) => {
  // Warm the dedicated Web Worker asynchronously with starter packs without blocking startup
  let syncSeq = 0;

  const syncWorkerAndUpdateStats = async (records: OfflineCsvDictionaryRecord[]) => {
    const mySeq = ++syncSeq;
    const stats = await offlineDictSearchClient.syncDictionaries(records);
    if (mySeq !== syncSeq) return stats;
    set({
      offlineIndexStats: stats,
      offlineIndexVersion: get().offlineIndexVersion + 1,
    });
    return stats;
  };

  void syncWorkerAndUpdateStats(initialRecords);

  const commitRecords = async (next: OfflineCsvDictionaryRecord[]) => {
    set({
      offlineDictionaries: next,
    });
    await syncWorkerAndUpdateStats(next);
    await saveAllOfflineDictionariesToStorage(next);
  };

  return {
    offlineDictionaries: initialRecords,
    offlineDictHydrated: false,
    offlineIndexStats: initialStats,
    offlineIndexVersion: 1,
    dictionaryViewMode: "offline",

    setDictionaryViewMode: (mode) => set({ dictionaryViewMode: mode }),

    hydrateOfflineDictionaries: async () => {
      if (get().offlineDictHydrated) return;
      try {
        const stored = await loadOfflineDictionariesFromStorage();
        set({
          offlineDictionaries: stored,
          offlineDictHydrated: true,
        });
        await syncWorkerAndUpdateStats(stored);
      } catch {
        set({ offlineDictHydrated: true });
      }
    },

    importOfflineCsvDictionary: async (params) => {
      const record = buildDictionaryRecordFromCsv({
        id: params.id,
        name: params.name,
        fileName: params.fileName,
        description: params.description,
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        enabled: true,
        builtIn: false,
        rawCsv: params.rawCsv,
        format: params.format,
      });

      const current = get().offlineDictionaries;
      const idx = current.findIndex((d) => d.id === record.id);
      const next =
        idx >= 0
          ? current.map((d, i) => (i === idx ? { ...record, createdAt: d.createdAt } : d))
          : [record, ...current];

      await commitRecords(next);
      const locale = get().activeUiLocale || "pt-BR";
      const formattedCount = record.entryCount.toLocaleString(locale);
      get().showToast(
        translateNow(
          "ui_errors.offline_dict_indexed_title",
          { name: record.name },
          `Offline dictionary indexed: ${record.name}`
        ),
        translateNow(
          "ui_errors.offline_dict_indexed_detail",
          { count: formattedCount },
          `${formattedCount} entries in memory · 100% offline`
        ),
        "success"
      );
      return record;
    },

    importOfflineXdxfDictionary: async (params) => {
      const record = buildDictionaryRecordFromXdxf({
        id: params.id,
        name: params.name,
        fileName: params.fileName,
        description: params.description,
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        enabled: true,
        builtIn: false,
        rawXdxf: params.rawXdxf,
        compression: params.compression,
        preParsed: params.preParsed,
      });

      const current = get().offlineDictionaries;
      const idx = current.findIndex((d) => d.id === record.id);
      const next =
        idx >= 0
          ? current.map((d, i) => (i === idx ? { ...record, createdAt: d.createdAt } : d))
          : [record, ...current];

      await commitRecords(next);
      const locale = get().activeUiLocale || "pt-BR";
      const formattedCount = record.entryCount.toLocaleString(locale);
      get().showToast(
        translateNow(
          "ui_errors.offline_dict_indexed_title",
          { name: record.name },
          `Offline dictionary indexed: ${record.name}`
        ),
        translateNow(
          "ui_errors.offline_dict_indexed_detail",
          { count: formattedCount },
          `${formattedCount} entries in memory · 100% offline`
        ),
        "success"
      );
      return record;
    },

    importOfflineCommunityDictionary: async (params) => {
      const record = buildDictionaryRecordFromCommunity({
        id: params.id,
        name: params.name,
        fileName: params.fileName,
        description: params.description,
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        enabled: true,
        builtIn: false,
        parsed: params.parsed,
      });

      const current = get().offlineDictionaries;
      const idx = current.findIndex((d) => d.id === record.id);
      const next =
        idx >= 0
          ? current.map((d, i) => (i === idx ? { ...record, createdAt: d.createdAt } : d))
          : [record, ...current];

      await commitRecords(next);
      const locale = get().activeUiLocale || "pt-BR";
      const formattedCount = record.entryCount.toLocaleString(locale);
      get().showToast(
        translateNow(
          "ui_errors.offline_dict_indexed_title",
          { name: record.name },
          `Offline dictionary indexed: ${record.name}`
        ),
        translateNow(
          "ui_errors.offline_dict_indexed_detail",
          { count: formattedCount },
          `${formattedCount} entries in memory · 100% offline`
        ),
        "success"
      );
      return record;
    },

    updateOfflineDictionaryConfig: async (id, patch) => {
      const current = get().offlineDictionaries;
      const target = current.find((d) => d.id === id);
      if (!target) return;

      let updated: OfflineCsvDictionaryRecord;
      if (target.sourceFormat === "xdxf") {
        const nextRawXdxf = patch.rawXdxf ?? target.rawXdxf ?? "";
        const parsed = parseXdxfEntries(nextRawXdxf, {
          compression: target.xdxfMeta?.compression ?? "none",
        });
        updated = {
          ...target,
          name: patch.name?.trim() || target.name,
          description:
            patch.description !== undefined ? patch.description.trim() : target.description,
          sourceLang: patch.sourceLang?.trim() || target.sourceLang,
          targetLang: patch.targetLang?.trim() || target.targetLang,
          rawXdxf: nextRawXdxf,
          xdxfMeta: parsed.meta,
          parsedEntries: parsed.entries,
          entryCount: parsed.entries.length,
          byteSize: parsed.rawXmlBytes,
          updatedAt: new Date().toISOString(),
        };
      } else if (
        target.sourceFormat === "yomitan" ||
        target.sourceFormat === "stardict" ||
        target.sourceFormat === "dsl"
      ) {
        updated = {
          ...target,
          name: patch.name?.trim() || target.name,
          description:
            patch.description !== undefined ? patch.description.trim() : target.description,
          sourceLang: patch.sourceLang?.trim() || target.sourceLang,
          targetLang: patch.targetLang?.trim() || target.targetLang,
          updatedAt: new Date().toISOString(),
        };
      } else {
        const nextFormat: CsvFormatConfig = patch.format ?? target.format;
        const nextRawCsv = patch.rawCsv ?? target.rawCsv;
        const parsed = parseOfflineDictEntries(nextRawCsv, nextFormat);
        const byteSize = new TextEncoder().encode(nextRawCsv).byteLength;

        updated = {
          ...target,
          name: patch.name?.trim() || target.name,
          description:
            patch.description !== undefined ? patch.description.trim() : target.description,
          sourceLang: patch.sourceLang?.trim() || target.sourceLang,
          targetLang: patch.targetLang?.trim() || target.targetLang,
          format: nextFormat,
          rawCsv: nextRawCsv,
          parsedEntries: parsed.entries,
          headers: parsed.headers,
          entryCount: parsed.entries.length,
          byteSize,
          updatedAt: new Date().toISOString(),
        };
      }

      const next = current.map((d) => (d.id === id ? updated : d));
      await commitRecords(next);
      const locale = get().activeUiLocale || "pt-BR";
      const formattedCount = updated.entryCount.toLocaleString(locale);
      get().showToast(
        translateNow(
          "ui_errors.offline_dict_updated_title",
          { name: updated.name },
          `Configuration updated: ${updated.name}`
        ),
        translateNow(
          "ui_errors.offline_dict_updated_detail",
          { count: formattedCount },
          `${formattedCount} entries re-indexed in memory`
        ),
        "success"
      );
    },

    toggleOfflineDictionaryEnabled: async (id, enabled) => {
      const next = get().offlineDictionaries.map((d) =>
        d.id === id
          ? { ...d, enabled: enabled ?? !d.enabled, updatedAt: new Date().toISOString() }
          : d
      );
      await commitRecords(next);
    },

    deleteOfflineDictionary: async (id) => {
      const target = get().offlineDictionaries.find((d) => d.id === id);
      const next = get().offlineDictionaries.filter((d) => d.id !== id);
      await commitRecords(next);
      if (target) {
        get().showToast(
          translateNow(
            "ui_errors.offline_dict_removed_title",
            { name: target.name },
            `Dictionary removed: ${target.name}`
          ),
          target.fileName,
          "info"
        );
      }
    },

    upsertOfflineDictionaryEntry: async (dictId, entryInput, existingRowIndex) => {
      const target = get().offlineDictionaries.find((d) => d.id === dictId);
      if (!target) return;

      const isXdxf = target.sourceFormat === "xdxf";
      const isCommunity =
        target.sourceFormat === "yomitan" ||
        target.sourceFormat === "stardict" ||
        target.sourceFormat === "dsl";
      const currentEntries =
        isXdxf || isCommunity
          ? await offlineDictSearchClient.getDictionaryEntries(dictId)
          : parseOfflineDictEntries(target.rawCsv, target.format).entries;
      const list: OfflineDictEntry[] = [...currentEntries];

      const cleanEntry: OfflineDictEntry = {
        rowIndex:
          typeof existingRowIndex === "number" && existingRowIndex >= 0
            ? existingRowIndex
            : list.length,
        term: entryInput.term.trim(),
        definition: entryInput.definition.trim(),
        reading: entryInput.reading?.trim() || undefined,
        partOfSpeech: entryInput.partOfSpeech?.trim() || undefined,
        example: entryInput.example?.trim() || undefined,
        synonyms: entryInput.synonyms.map((s) => s.trim()).filter(Boolean),
        tags: entryInput.tags.map((t) => t.trim()).filter(Boolean),
        extras: entryInput.extras ?? [],
      };

      if (!cleanEntry.term || !cleanEntry.definition) return;

      if (
        typeof existingRowIndex === "number" &&
        existingRowIndex >= 0 &&
        existingRowIndex < list.length
      ) {
        list[existingRowIndex] = cleanEntry;
      } else {
        list.unshift(cleanEntry);
      }

      let updated: OfflineCsvDictionaryRecord;
      if (isXdxf) {
        const reindexedList = list.map((e, idx) => ({ ...e, rowIndex: idx }));
        const nextXdxf = serializeEntriesToXdxf(reindexedList, {
          name: target.name,
          description: target.description,
          sourceLang: target.sourceLang,
          targetLang: target.targetLang,
          abbreviations: target.xdxfMeta?.abbreviations,
        });
        const reparsed = parseXdxfEntries(nextXdxf, {
          compression: target.xdxfMeta?.compression ?? "none",
        });
        updated = {
          ...target,
          rawXdxf: nextXdxf,
          xdxfMeta: reparsed.meta,
          parsedEntries: reparsed.entries,
          entryCount: reparsed.entries.length,
          byteSize: reparsed.rawXmlBytes,
          updatedAt: new Date().toISOString(),
        };
      } else if (isCommunity) {
        const reindexedList = list.map((e, idx) => ({ ...e, rowIndex: idx }));
        updated = {
          ...target,
          parsedEntries: reindexedList,
          entryCount: reindexedList.length,
          updatedAt: new Date().toISOString(),
        };
      } else {
        const parsed = parseOfflineDictEntries(target.rawCsv, target.format);
        const nextCsv = serializeEntriesToCsv(list, target.format, parsed.headers, false);
        const nextParsed = parseOfflineDictEntries(nextCsv, target.format);
        updated = {
          ...target,
          rawCsv: nextCsv,
          parsedEntries: nextParsed.entries,
          headers: nextParsed.headers,
          entryCount: nextParsed.entries.length,
          byteSize: new TextEncoder().encode(nextCsv).byteLength,
          updatedAt: new Date().toISOString(),
        };
      }

      const next = get().offlineDictionaries.map((d) => (d.id === dictId ? updated : d));
      await commitRecords(next);
      get().showToast(
        typeof existingRowIndex === "number"
          ? translateNow(
              "ui_errors.offline_dict_term_updated",
              { term: cleanEntry.term },
              `Term updated: ${cleanEntry.term}`
            )
          : translateNow(
              "ui_errors.offline_dict_term_added",
              { term: cleanEntry.term },
              `Term added: ${cleanEntry.term}`
            ),
        target.name,
        "success"
      );
    },

    deleteOfflineDictionaryEntry: async (dictId, rowIndex) => {
      const target = get().offlineDictionaries.find((d) => d.id === dictId);
      if (!target) return;

      let updated: OfflineCsvDictionaryRecord;
      if (target.sourceFormat === "xdxf") {
        const existingEntries = await offlineDictSearchClient.getDictionaryEntries(dictId);
        const list = existingEntries
          .filter((_, i) => i !== rowIndex)
          .map((e, idx) => ({ ...e, rowIndex: idx }));
        const nextXdxf = serializeEntriesToXdxf(list, {
          name: target.name,
          description: target.description,
          sourceLang: target.sourceLang,
          targetLang: target.targetLang,
          abbreviations: target.xdxfMeta?.abbreviations,
        });
        const reparsed = parseXdxfEntries(nextXdxf, {
          compression: target.xdxfMeta?.compression ?? "none",
        });
        updated = {
          ...target,
          rawXdxf: nextXdxf,
          xdxfMeta: reparsed.meta,
          parsedEntries: reparsed.entries,
          entryCount: reparsed.entries.length,
          byteSize: reparsed.rawXmlBytes,
          updatedAt: new Date().toISOString(),
        };
      } else if (
        target.sourceFormat === "yomitan" ||
        target.sourceFormat === "stardict" ||
        target.sourceFormat === "dsl"
      ) {
        const existingEntries = await offlineDictSearchClient.getDictionaryEntries(dictId);
        const list = existingEntries
          .filter((_, i) => i !== rowIndex)
          .map((e, idx) => ({ ...e, rowIndex: idx }));
        updated = {
          ...target,
          parsedEntries: list,
          entryCount: list.length,
          updatedAt: new Date().toISOString(),
        };
      } else {
        const parsed = parseOfflineDictEntries(target.rawCsv, target.format);
        const list = parsed.entries.filter((_, i) => i !== rowIndex);
        const nextCsv = serializeEntriesToCsv(list, target.format, parsed.headers, false);
        const nextParsed = parseOfflineDictEntries(nextCsv, target.format);
        updated = {
          ...target,
          rawCsv: nextCsv,
          parsedEntries: nextParsed.entries,
          entryCount: nextParsed.entries.length,
          byteSize: new TextEncoder().encode(nextCsv).byteLength,
          updatedAt: new Date().toISOString(),
        };
      }

      const next = get().offlineDictionaries.map((d) => (d.id === dictId ? updated : d));
      await commitRecords(next);
      get().showToast(
        translateNow("ui_errors.offline_dict_entry_removed", undefined, "Entry removed from local dictionary"),
        target.name,
        "info"
      );
    },

    restoreBuiltInOfflinePack: async (packId) => {
      const xdxfPack = BUILTIN_OFFLINE_XDXF_PACKS.find((p) => p.id === packId);
      const csvPack = BUILTIN_OFFLINE_CSV_PACKS.find((p) => p.id === packId);

      let record: OfflineCsvDictionaryRecord | null = null;
      if (xdxfPack) {
        record = buildDictionaryRecordFromXdxf({
          id: xdxfPack.id,
          name: xdxfPack.name,
          fileName: xdxfPack.fileName,
          description: xdxfPack.description,
          sourceLang: xdxfPack.sourceLang,
          targetLang: xdxfPack.targetLang,
          enabled: true,
          builtIn: true,
          rawXdxf: xdxfPack.rawXdxf,
        });
      } else if (csvPack) {
        record = buildDictionaryRecordFromCsv({
          id: csvPack.id,
          name: csvPack.name,
          fileName: csvPack.fileName,
          description: csvPack.description,
          sourceLang: csvPack.sourceLang,
          targetLang: csvPack.targetLang,
          enabled: true,
          builtIn: true,
          rawCsv: csvPack.rawCsv,
        });
      }
      if (!record) return;

      const current = get().offlineDictionaries;
      const exists = current.some((d) => d.id === record.id);
      const next = exists
        ? current.map((d) => (d.id === record.id ? record : d))
        : [record, ...current];
      await commitRecords(next);
      get().showToast(
        translateNow(
          "ui_errors.offline_dict_pack_loaded_title",
          { name: record.name },
          `Offline pack loaded: ${record.name}`
        ),
        translateNow(
          "ui_errors.offline_dict_pack_loaded_detail",
          { count: record.entryCount },
          `${record.entryCount} entries`
        ),
        "success"
      );
    },

    lookupSingleWordOffline: (
      word: string,
      opts?: { dictionaryId?: string; limit?: number; signal?: AbortSignal }
    ): Promise<OfflineDictSearchResult> =>
      offlineDictSearchClient.lookupSingleWord(word, {
        dictionaryId: opts?.dictionaryId,
        limit: opts?.limit,
        channel: "single-word",
        signal: opts?.signal,
      }),

    searchOfflineDictionaries: (
      query: string,
      opts?: {
        mode?: OfflineSearchMode;
        dictionaryId?: string;
        limit?: number;
        signal?: AbortSignal;
      }
    ): Promise<OfflineDictSearchResult> =>
      offlineDictSearchClient.search(query, {
        mode: opts?.mode,
        dictionaryId: opts?.dictionaryId,
        limit: opts?.limit,
        channel: "workspace-search",
        signal: opts?.signal,
      }),

    autocompleteOfflineDictionaries: (
      prefix: string,
      limit = 8,
      dictionaryId?: string,
      signal?: AbortSignal
    ): Promise<string[]> =>
      offlineDictSearchClient.autocomplete(prefix, limit, dictionaryId, {
        channel: "workspace-autocomplete",
        signal,
      }),

    getOfflineBrowseEntries: (opts?: {
      dictionaryId?: string;
      offset?: number;
      limit?: number;
      signal?: AbortSignal;
    }): Promise<Array<{ dictionaryId: string; entry: OfflineDictEntry }>> =>
      offlineDictSearchClient.getBrowseEntries({
        dictionaryId: opts?.dictionaryId,
        offset: opts?.offset,
        limit: opts?.limit,
        channel: "workspace-browse",
        signal: opts?.signal,
      }),

    getOfflineDictionaryEntries: (dictId: string): Promise<OfflineDictEntry[]> =>
      offlineDictSearchClient.getDictionaryEntries(dictId),
  };
};
