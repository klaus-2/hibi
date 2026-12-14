import { useEffect, useMemo, useState } from "react";
import {
  BookMarked,
  Copy,
  Database,
  Download,
  FilePlus2,
  Image as ImageIcon,
  Languages,
  Library,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { serializeEntriesToCsv } from "@/lib/offlineDict/csvParser";
import { serializeEntriesToXdxf } from "@/lib/offlineDict/xdxfParser";
import { normalizeLookupKey } from "@/lib/offlineDict/offlineDictIndex";
import { isOfflineDictQueryCancelled } from "@/lib/offlineDict/offlineDictSearchClient";
import {
  BUILTIN_OFFLINE_CSV_PACKS,
  BUILTIN_OFFLINE_XDXF_PACKS,
  formatOfflineBytes,
} from "@/lib/offlineDict/offlineDictStorage";
import { getDeinflectionReasonMeta } from "@/lib/offlineDict/deinflector";
import type {
  OfflineCsvDictionaryRecord,
  OfflineDictEntry,
  OfflineDictSearchMatch,
  OfflineDictSearchResult,
  OfflineMatchType,
  OfflineSearchMode,
} from "@/lib/offlineDict/offlineDictTypes";
import { invoke } from "@/lib/tauri";
import { CsvImportWizardModal } from "@/components/dictionary/CsvImportWizardModal";
import { OfflineEntryEditorModal } from "@/components/dictionary/OfflineEntryEditorModal";
import { XdxfCatalogPanel } from "@/components/dictionary/XdxfCatalogPanel";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

const SEARCH_MODES: ReadonlyArray<{ id: OfflineSearchMode; labelKey: string }> = [
  { id: "smart", labelKey: "ui_dictionary.mode_smart" },
  { id: "exact", labelKey: "ui_dictionary.mode_exact" },
  { id: "prefix", labelKey: "ui_dictionary.mode_prefix" },
  { id: "fulltext", labelKey: "ui_dictionary.mode_fulltext" },
];

const MATCH_TYPE_LABEL_KEYS: Record<OfflineMatchType, string> = {
  exact: "ui_dictionary.match_exact",
  lemma: "ui_dictionary.match_lemma",
  synonym: "ui_dictionary.match_synonym",
  prefix: "ui_dictionary.match_prefix",
  fuzzy: "ui_dictionary.match_fuzzy",
  definition: "ui_dictionary.match_definition",
};

function formatDictFormatLabel(dict: OfflineCsvDictionaryRecord): string {
  const fmt = dict.sourceFormat ?? "csv";
  if (fmt === "xdxf") return `XDXF${dict.xdxfMeta?.revision ? ` ${dict.xdxfMeta.revision}` : ""}`;
  if (fmt === "yomitan") {
    return dict.communityMeta?.subformat === "jmdict-xml" ? "JMdict" : "Yomitan";
  }
  if (fmt === "stardict") return "StarDict";
  if (fmt === "dsl") return "DSL";
  return "CSV";
}

function formatDelimiterLabel(delim: string, t: (key: string) => string): string {
  if (delim === "\t") return "TAB";
  if (delim === ",") return t("ui_dictionary.delim_comma");
  if (delim === ";") return t("ui_dictionary.delim_semicolon");
  if (delim === "|") return t("ui_dictionary.delim_pipe");
  return `"${delim}"`;
}

export function OfflineDictionaryWorkspace({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange: (next: string) => void;
}) {
  const { t, formatNumber } = useI18n();
  const offlineDictionaries = useHibiStore((s) => s.offlineDictionaries);
  const offlineIndexStats = useHibiStore((s) => s.offlineIndexStats);
  const offlineIndexVersion = useHibiStore((s) => s.offlineIndexVersion);
  const hydrateOfflineDictionaries = useHibiStore((s) => s.hydrateOfflineDictionaries);
  const toggleOfflineDictionaryEnabled = useHibiStore((s) => s.toggleOfflineDictionaryEnabled);
  const deleteOfflineDictionary = useHibiStore((s) => s.deleteOfflineDictionary);
  const deleteOfflineDictionaryEntry = useHibiStore((s) => s.deleteOfflineDictionaryEntry);
  const restoreBuiltInOfflinePack = useHibiStore((s) => s.restoreBuiltInOfflinePack);
  const searchOfflineDictionaries = useHibiStore((s) => s.searchOfflineDictionaries);
  const autocompleteOfflineDictionaries = useHibiStore((s) => s.autocompleteOfflineDictionaries);
  const getOfflineBrowseEntries = useHibiStore((s) => s.getOfflineBrowseEntries);
  const getOfflineDictionaryEntries = useHibiStore((s) => s.getOfflineDictionaryEntries);
  const sendTextToMainTranslator = useHibiStore((s) => s.sendTextToMainTranslator);
  const openImageSearchWithQuery = useHibiStore((s) => s.openImageSearchWithQuery);
  const showToast = useHibiStore((s) => s.showToast);
  const pendingDroppedDictionaryCsv = useHibiStore((s) => s.pendingDroppedDictionaryCsv);
  const clearPendingDroppedDictionaryCsv = useHibiStore(
    (s) => s.clearPendingDroppedDictionaryCsv
  );

  const [selectedDictId, setSelectedDictId] = useState<string>("all");
  const [rightPaneTab, setRightPaneTab] = useState<"search" | "catalog">("search");
  const [searchMode, setSearchMode] = useState<OfflineSearchMode>("smart");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [droppedCsvFile, setDroppedCsvFile] = useState<File | null>(null);
  const [editingDict, setEditingDict] = useState<OfflineCsvDictionaryRecord | null>(null);
  const [entryModalDict, setEntryModalDict] = useState<OfflineCsvDictionaryRecord | null>(null);
  const [editingEntry, setEditingEntry] = useState<OfflineDictEntry | null>(null);

  const [searchResult, setSearchResult] = useState<OfflineDictSearchResult>(() => ({
    query: "",
    normalizedQuery: "",
    mode: "smart",
    totalMatches: 0,
    elapsedMs: 0,
    matches: [],
  }));
  const [autocompleteItems, setAutocompleteItems] = useState<string[]>([]);
  const [browseEntries, setBrowseEntries] = useState<
    Array<{ dict: OfflineCsvDictionaryRecord; entry: OfflineDictEntry }>
  >([]);

  useEffect(() => {
    void hydrateOfflineDictionaries();
  }, [hydrateOfflineDictionaries]);

  useEffect(() => {
    if (!pendingDroppedDictionaryCsv) return;
    const { file } = pendingDroppedDictionaryCsv;
    clearPendingDroppedDictionaryCsv();
    setEditingDict(null);
    setDroppedCsvFile(file);
    setImportModalOpen(true);
  }, [clearPendingDroppedDictionaryCsv, pendingDroppedDictionaryCsv]);

  useEffect(() => {
    if (
      selectedDictId !== "all" &&
      !offlineDictionaries.some((d) => d.id === selectedDictId)
    ) {
      setSelectedDictId("all");
    }
  }, [offlineDictionaries, selectedDictId]);

  const activeDictFilter = selectedDictId === "all" ? undefined : selectedDictId;

  // Off-main-thread Worker top-N search with micro-debounce & latest-wins cancellation
  useEffect(() => {
    const clean = query.trim();
    if (!clean) {
      setSearchResult({
        query,
        normalizedQuery: "",
        mode: searchMode,
        totalMatches: 0,
        elapsedMs: 0,
        matches: [],
      });
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void searchOfflineDictionaries(query, {
        mode: searchMode,
        dictionaryId: activeDictFilter,
        limit: 60,
        signal: controller.signal,
      })
        .then((res) => {
          if (!controller.signal.aborted) {
            setSearchResult(res);
          }
        })
        .catch((err: unknown) => {
          if (!isOfflineDictQueryCancelled(err)) {
            // Keep prior visible result cleanly on transient cancellation/error
          }
        });
    }, 30);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [activeDictFilter, offlineIndexVersion, query, searchMode, searchOfflineDictionaries]);

  // Off-main-thread Worker prefix autocomplete
  useEffect(() => {
    const clean = query.trim();
    if (!clean || clean.length > 60) {
      setAutocompleteItems([]);
      return;
    }

    const controller = new AbortController();
    const normalizedQuery = normalizeLookupKey(clean);
    const timer = window.setTimeout(() => {
      void autocompleteOfflineDictionaries(clean, 6, activeDictFilter, controller.signal)
        .then((items) => {
          if (!controller.signal.aborted) {
            setAutocompleteItems(
              items.filter((item) => normalizeLookupKey(item) !== normalizedQuery)
            );
          }
        })
        .catch((err: unknown) => {
          if (!isOfflineDictQueryCancelled(err)) {
            setAutocompleteItems([]);
          }
        });
    }, 25);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [activeDictFilter, autocompleteOfflineDictionaries, offlineIndexVersion, query]);

  // Off-main-thread paginated browse slice (transfers strictly top 24 entries over IPC)
  useEffect(() => {
    const controller = new AbortController();
    const dictById = new Map<string, OfflineCsvDictionaryRecord>();
    for (const d of offlineDictionaries) {
      dictById.set(d.id, d);
    }

    void getOfflineBrowseEntries({
      dictionaryId: selectedDictId,
      offset: 0,
      limit: 24,
      signal: controller.signal,
    })
      .then((rows) => {
        if (controller.signal.aborted) return;
        const resolved: Array<{ dict: OfflineCsvDictionaryRecord; entry: OfflineDictEntry }> = [];
        for (const row of rows) {
          const dict = dictById.get(row.dictionaryId);
          if (dict) {
            resolved.push({ dict, entry: row.entry });
          }
        }
        setBrowseEntries(resolved);
      })
      .catch((err: unknown) => {
        if (!isOfflineDictQueryCancelled(err)) {
          setBrowseEntries([]);
        }
      });

    return () => {
      controller.abort();
    };
  }, [getOfflineBrowseEntries, offlineDictionaries, offlineIndexVersion, selectedDictId]);

  const missingBuiltInPacks = useMemo(() => {
    const allBuiltIns: Array<{ id: string; name: string }> = [
      ...BUILTIN_OFFLINE_XDXF_PACKS.map((p) => ({ id: p.id, name: p.name })),
      ...BUILTIN_OFFLINE_CSV_PACKS.map((p) => ({ id: p.id, name: p.name })),
    ];
    return allBuiltIns.filter(
      (pack) => !offlineDictionaries.some((d) => d.id === pack.id)
    );
  }, [offlineDictionaries]);

  const handleExportDictionary = async (dict: OfflineCsvDictionaryRecord) => {
    const entries = await getOfflineDictionaryEntries(dict.id);
    if (
      dict.sourceFormat === "xdxf" ||
      dict.sourceFormat === "yomitan" ||
      dict.sourceFormat === "stardict" ||
      dict.sourceFormat === "dsl"
    ) {
      const xml = serializeEntriesToXdxf(entries, {
        name: dict.name,
        description: dict.description,
        sourceLang: dict.sourceLang,
        targetLang: dict.targetLang,
        abbreviations: dict.xdxfMeta?.abbreviations,
      });
      const blob = new Blob([xml], { type: "application/xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const downloadName = dict.fileName.toLowerCase().endsWith(".xdxf")
        ? dict.fileName
        : `${dict.fileName.replace(/\.[^.]+$/, "")}.xdxf`;
      a.download = downloadName;
      a.click();
      URL.revokeObjectURL(url);
      showToast(
        t("ui_dictionary.xdxf_exportado", { fileName: downloadName }),
        t("ui_dictionary.n_verbetes", { count: entries.length }),
        "success"
      );
      return;
    }

    const csv = serializeEntriesToCsv(entries, dict.format, dict.headers, true);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = dict.fileName.endsWith(".csv") ? dict.fileName : `${dict.fileName}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(
      t("ui_dictionary.csv_exportado", { fileName: dict.fileName }),
      t("ui_dictionary.n_verbetes", { count: entries.length }),
      "success"
    );
  };

  const renderEntryCard = (
    dict: OfflineCsvDictionaryRecord,
    entry: OfflineDictEntry,
    match?: OfflineDictSearchMatch
  ) => {
    const matchType = match?.matchType;
    const isLemmaHit = matchType === "lemma" && Boolean(match?.matchedLemma);
    const localizedChain = (match?.deinflectionChain ?? []).map((reason) => {
      const meta = getDeinflectionReasonMeta(reason);
      return t(meta.i18nKey, undefined, meta.fallback);
    });

    return (
    <article
      key={`${dict.id}-${entry.rowIndex}-${entry.term}`}
      data-testid={`offline-entry-${entry.term}`}
      className="space-y-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 transition-colors hover:border-[var(--hibi-border-strong)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-sm font-semibold text-[var(--hibi-text)]">{entry.term}</h3>
            {entry.reading && entry.reading !== entry.definition ? (
              <span className="font-mono text-xs text-[var(--hibi-accent-text)]">
                {entry.reading}
              </span>
            ) : null}
            {entry.partOfSpeech ? (
              <span className="text-[11px] italic text-[var(--hibi-text-muted)]">
                {entry.partOfSpeech}
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
            <span>{dict.name}</span>
            <span>·</span>
            <span>
              {dict.sourceLang} → {dict.targetLang}
            </span>
            {matchType ? (
              <>
                <span>·</span>
                <span className="font-medium text-emerald-400">
                  {t(MATCH_TYPE_LABEL_KEYS[matchType])}
                </span>
              </>
            ) : null}
          </div>
          {isLemmaHit && match?.matchedLemma ? (
            <div
              data-testid={`offline-lemma-badge-${entry.term}`}
              className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] text-[var(--hibi-accent-text)]"
            >
              <span>
                {query.trim()} → {match.matchedLemma}
              </span>
              {localizedChain.length > 0 ? (
                <span className="text-[var(--hibi-text-muted)]">
                  ({localizedChain.join(" · ")})
                </span>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            title={t("ui_dictionary.copiar_termo_e_definicao")}
            aria-label={t("ui_dictionary.copiar", { term: entry.term })}
            onClick={() => {
              void invoke("set_clipboard", {
                text: `${entry.term} — ${entry.definition}`,
              }).catch(() => {});
              showToast(t("ui_dictionary.verbete_copiado"), entry.term, "success");
            }}
          >
            <Copy className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            title={t("ui_dictionary.buscar_imagens_no_wikimedia_commons")}
            aria-label={t("ui_dictionary.buscar_imagens_de", { term: entry.term })}
            onClick={() => openImageSearchWithQuery(entry.term)}
          >
            <ImageIcon className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            title={t("ui_dictionary.enviar_termo_para_o_tradutor")}
            aria-label={t("ui_dictionary.traduzir", { term: entry.term })}
            onClick={() => sendTextToMainTranslator({ text: entry.term })}
          >
            <Languages className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            title={t("ui_dictionary.editar_verbete_no_csv_local")}
            aria-label={t("ui_dictionary.editar", { term: entry.term })}
            onClick={() => {
              setEntryModalDict(dict);
              setEditingEntry(entry);
            }}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            title={t("ui_dictionary.excluir_verbete_do_csv_local")}
            aria-label={t("ui_dictionary.excluir", { term: entry.term })}
            onClick={() => void deleteOfflineDictionaryEntry(dict.id, entry.rowIndex)}
          >
            <Trash2 className="h-3.5 w-3.5 text-rose-400" />
          </Button>
        </div>
      </div>

      <p className="text-[13px] leading-relaxed text-[var(--hibi-text)]">{entry.definition}</p>

      {entry.example ? (
        <p className="text-xs italic leading-relaxed text-[var(--hibi-text-muted)]">
          &ldquo;{entry.example}&rdquo;
        </p>
      ) : null}

      {entry.synonyms.length > 0 || entry.tags.length > 0 || entry.extras.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--hibi-border)]/70 pt-2 text-[11px] text-[var(--hibi-text-muted)]">
          {entry.synonyms.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-[var(--hibi-text)]">{t("word_lookup.synonyms_label")}</span>
              {entry.synonyms.map((syn, idx) => (
                <span key={syn} className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onQueryChange(syn)}
                    className="cursor-pointer text-[var(--hibi-accent-text)] hover:underline"
                  >
                    {syn}
                  </button>
                  {idx < entry.synonyms.length - 1 ? <span aria-hidden="true">·</span> : null}
                </span>
              ))}
            </div>
          ) : null}

          {entry.tags.length > 0 ? (
            <div>
              <span className="font-medium text-[var(--hibi-text)]">{t("ui_dictionary.areas")} </span>
              <span>{entry.tags.join(" · ")}</span>
            </div>
          ) : null}

          {entry.extras.map((ex) => (
            <div key={ex.label}>
              <span className="font-medium text-[var(--hibi-text)]">{ex.label}: </span>
              <span>{ex.value}</span>
            </div>
          ))}
        </div>
      ) : null}
    </article>
    );
  };

  return (
    <div
      data-testid="offline-dict-workspace"
      data-worker-backed={offlineIndexStats.workerBacked ? "true" : "false"}
      className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden lg:grid-cols-[310px_1fr]"
    >
      {/* Left Column: Local CSV Dictionaries Manager */}
      <aside className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        <div className="flex flex-col gap-2.5 border-b border-[var(--hibi-border)] px-3.5 py-3">
          <div className="min-w-0">
            <h2 className="truncate text-xs font-semibold text-[var(--hibi-text)]">
              {t("ui_dictionary.dicionarios_csv_locais")}
            </h2>
            <p className="mt-0.5 truncate font-mono text-[10.5px] tabular-nums text-[var(--hibi-text-muted)]">
              {formatNumber(offlineIndexStats.totalEntries)} {t("ui_dictionary.verbetes")}{" "}
              {offlineIndexStats.buildMs} {t("ui_dictionary.ms_indice")}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={() => {
                setEditingDict(null);
                setImportModalOpen(true);
              }}
              data-testid="open-csv-import-btn"
              className="w-full justify-center whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{t("ui_dictionary.importar_xdxf_csv")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={rightPaneTab === "catalog" ? "secondary" : "ghost"}
              onClick={() =>
                setRightPaneTab((prev) => (prev === "catalog" ? "search" : "catalog"))
              }
              data-testid="open-xdxf-catalog-btn"
              className="w-full justify-center whitespace-nowrap border border-[var(--hibi-border)]"
            >
              <Library className="h-3.5 w-3.5" />
              <span>{t("xdxf_catalog.tab_label")}</span>
            </Button>
          </div>
        </div>

        <div className="hibi-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2.5">
          {/* All Enabled Dictionaries Scope */}
          <button
            type="button"
            onClick={() => setSelectedDictId("all")}
            className={`flex w-full cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-start text-xs transition-colors ${
              selectedDictId === "all"
                ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <span className="flex items-center gap-2 font-medium">
              <Database className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
              <span>{t("ui_dictionary.todos_os_ativos")}</span>
            </span>
            <span className="font-mono text-[11px] tabular-nums">
              {formatNumber(offlineIndexStats.totalEntries)}
            </span>
          </button>

          {/* Individual Local CSV Dictionaries */}
          {offlineDictionaries.map((dict) => {
            const active = selectedDictId === dict.id;
            return (
              <div
                key={dict.id}
                data-testid={`offline-dict-item-${dict.id}`}
                className={`rounded-xl border p-2.5 transition-colors ${
                  active
                    ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]/60"
                    : "border-[var(--hibi-border)]/70 bg-[var(--hibi-bg)]/50 hover:border-[var(--hibi-border-strong)]"
                }`}
              >
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    aria-label={t("ui_dictionary.ativar_dicionario", { name: dict.name })}
                    data-testid={`toggle-dict-${dict.id}`}
                    checked={dict.enabled}
                    onChange={() => void toggleOfflineDictionaryEnabled(dict.id)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--hibi-accent)]"
                  />
                  <button
                    type="button"
                    onClick={() => setSelectedDictId(dict.id)}
                    className="min-w-0 flex-1 cursor-pointer text-start"
                  >
                    <div className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                      {dict.name}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1 font-mono text-[10px] tabular-nums text-[var(--hibi-text-muted)]">
                      <span>{formatDictFormatLabel(dict)}</span>
                      <span>·</span>
                      <span>{t("ui_dictionary.n_verbetes", { count: formatNumber(dict.entryCount) })}</span>
                      {(dict.sourceFormat ?? "csv") === "csv" ? (
                        <>
                          <span>·</span>
                          <span>{formatDelimiterLabel(dict.format.delimiter, t)}</span>
                        </>
                      ) : null}
                      <span>·</span>
                      <span>{formatOfflineBytes(dict.byteSize)}</span>
                    </div>
                  </button>
                </div>

                <div className="mt-2 flex items-center justify-between gap-1 border-t border-[var(--hibi-border)]/60 pt-1.5">
                  <span className="truncate font-mono text-[10px] tabular-nums text-[var(--hibi-text-muted)]">
                    {dict.sourceFormat === "xdxf"
                      ? t("ui_dictionary.xdxf_meta_summary", {
                          variant:
                            dict.xdxfMeta?.formatVariant === "visual"
                              ? t("xdxf_wizard.variant_visual")
                              : t("xdxf_wizard.variant_logical"),
                          variants: formatNumber(
                            dict.xdxfMeta?.headwordVariantCount ?? dict.entryCount
                          ),
                        })
                      : dict.communityMeta
                        ? t("ui_dictionary.community_meta_summary", {
                            format: formatDictFormatLabel(dict),
                            variants: formatNumber(
                              dict.entryCount + (dict.communityMeta.variantCount ?? 0)
                            ),
                          })
                        : `${t("ui_dictionary.col")} ${dict.format.columns.termCol + 1} ${t("ui_dictionary.col_2")} ${dict.format.columns.definitionCol + 1}`}
                  </span>
                  <div className="flex items-center gap-0.5">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title={t("ui_dictionary.adicionar_novo_verbete")}
                      aria-label={t("ui_dictionary.adicionar_verbete_em", { name: dict.name })}
                      data-testid={`add-entry-${dict.id}`}
                      onClick={() => {
                        setEntryModalDict(dict);
                        setEditingEntry(null);
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title={t("ui_dictionary.configurar_delimitador_e_colunas")}
                      aria-label={t("ui_dictionary.configurar_colunas_de", { name: dict.name })}
                      data-testid={`config-dict-${dict.id}`}
                      onClick={() => {
                        setEditingDict(dict);
                        setImportModalOpen(true);
                      }}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title={
                        (dict.sourceFormat ?? "csv") === "csv"
                          ? t("ui_dictionary.exportar_csv")
                          : t("ui_dictionary.exportar_xdxf")
                      }
                      aria-label={t("ui_dictionary.exportar", { name: dict.name })}
                      onClick={() => handleExportDictionary(dict)}
                    >
                      <Download className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title={t("ui_dictionary.remover_dicionario")}
                      aria-label={t("services_mgr.remove_service_aria", { name: dict.name })}
                      onClick={() => void deleteOfflineDictionary(dict.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}

          {missingBuiltInPacks.length > 0 ? (
            <div className="space-y-1.5 border-t border-[var(--hibi-border)] pt-2.5">
              <div className="px-1 text-[10.5px] font-medium text-[var(--hibi-text-muted)]">
                {t("ui_dictionary.restaurar_pacotes_embutidos")} </div>
              {missingBuiltInPacks.map((pack) => (
                <button
                  key={pack.id}
                  type="button"
                  onClick={() => void restoreBuiltInOfflinePack(pack.id)}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] px-2.5 py-1.5 text-start text-[11px] text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                >
                  <RotateCcw className="h-3 w-3 shrink-0" />
                  <span className="truncate">{pack.name}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </aside>

      {/* Right Column: Instant Offline Search & Integrated XDXF Catalog */}
      <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
        {/* Segmented Sub-view Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-2">
          <div
            role="tablist"
            aria-label={t("xdxf_catalog.workspace_tabs_aria")}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={rightPaneTab === "search"}
              data-testid="offline-tab-search"
              onClick={() => setRightPaneTab("search")}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                rightPaneTab === "search"
                  ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              <Search className="h-3.5 w-3.5" />
              <span>{t("xdxf_catalog.tab_search")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightPaneTab === "catalog"}
              data-testid="offline-tab-catalog"
              onClick={() => setRightPaneTab("catalog")}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                rightPaneTab === "catalog"
                  ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              <Library className="h-3.5 w-3.5" />
              <span>{t("xdxf_catalog.tab_label")}</span>
            </button>
          </div>

          <span className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
            {offlineIndexStats.enabledDictionaryCount} {t("ui_dictionary.dicionario_s_ativo_s")} ·{" "}
            {formatNumber(offlineIndexStats.uniqueTerms)} {t("ui_dictionary.termos_unicos_indexados")}
          </span>
        </div>

        {rightPaneTab === "catalog" ? (
          <XdxfCatalogPanel
            onLookupInstalled={(dictId, sampleTerm) => {
              setSelectedDictId(dictId);
              onQueryChange(sampleTerm);
              setRightPaneTab("search");
            }}
          />
        ) : (
          <>
        {/* Search & Match Mode Bar */}
        <div className="space-y-2 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex min-w-[240px] flex-1 items-center">
              <Search className="pointer-events-none absolute start-3 h-4 w-4 text-[var(--hibi-accent-text)]" />
              <input
                type="text"
                dir="auto"
                value={query}
                data-testid="offline-search-input"
                aria-label={t("ui_dictionary.buscar_nos_dicionarios_offline_csv")}
                onFocus={() => setShowSuggestions(true)}
                onBlur={() => window.setTimeout(() => setShowSuggestions(false), 160)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" || e.key === "Enter") {
                    setShowSuggestions(false);
                  }
                }}
                onChange={(e) => {
                  onQueryChange(e.target.value);
                  setShowSuggestions(true);
                }}
                placeholder={t("ui_dictionary.buscar_termo_sinonimo_leitura_ou_definicao")}
                className="h-9 w-full rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-9 pe-9 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/75 outline-none focus:border-[var(--hibi-accent)]"
              />
              {query ? (
                <button
                  type="button"
                  aria-label={t("ui_dictionary.limpar_busca_offline")}
                  onClick={() => onQueryChange("")}
                  className="absolute end-2.5 cursor-pointer rounded p-0.5 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}

              {showSuggestions && autocompleteItems.length > 0 ? (
                <div
                  data-testid="offline-autocomplete-list"
                  className="hibi-glass-elevated absolute inset-x-0 top-10 z-30 rounded-xl border border-[var(--hibi-border-strong)] p-1 shadow-xl"
                >
                  {autocompleteItems.map((item) => (
                    <button
                      key={item}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onQueryChange(item);
                        setShowSuggestions(false);
                      }}
                      className="block w-full cursor-pointer rounded-lg px-3 py-1.5 text-start text-xs text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-pill-bg)]"
                    >
                      {item}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div
              className="flex shrink-0 flex-wrap items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/60 p-0.5"
              role="group"
              aria-label={t("ui_dictionary.modo_de_busca_offline")}
            >
              {SEARCH_MODES.map((m) => {
                const active = searchMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-testid={`offline-mode-${m.id}`}
                    aria-pressed={active}
                    onClick={() => {
                      setShowSuggestions(false);
                      setSearchMode(m.id);
                    }}
                    className={`cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {t(m.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            data-testid="offline-search-meta"
            className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]"
          >
            {query.trim() ? (
              <span>
                {formatNumber(searchResult.totalMatches)} {t("ui_dictionary.resultado_s")}{" "}
                {searchResult.elapsedMs} {t("ui_dictionary.ms_100_offline")}
              </span>
            ) : (
              <span>
                {offlineIndexStats.enabledDictionaryCount} {t("ui_dictionary.dicionario_s_ativo_s")}{" "}
                {formatNumber(offlineIndexStats.uniqueTerms)} {t("ui_dictionary.termos_unicos_indexados")}
              </span>
            )}
            {query.trim() &&
            searchResult.deinflectionCandidates &&
            searchResult.deinflectionCandidates.length > 0 ? (
              <span
                data-testid="offline-lemma-summary"
                className="truncate text-[var(--hibi-accent-text)]"
              >
                {t("ui_dictionary.lemma_resolved_label", {
                  source: query.trim(),
                  lemma: searchResult.deinflectionCandidates[0].term,
                })}
              </span>
            ) : null}
          </div>
        </div>

        {/* Results / Directory Browser */}
        <div className="hibi-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
          {query.trim() ? (
            searchResult.matches.length === 0 ? (
              <div className="space-y-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-8 text-center">
                <BookMarked className="mx-auto h-6 w-6 text-[var(--hibi-text-muted)]" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-[var(--hibi-text)]">
                    {t("ui_dictionary.nenhum_verbete_encontrado_para")}{query.trim()}&rdquo;
                  </p>
                  <p className="text-xs text-[var(--hibi-text-muted)]">
                    {searchMode === "exact"
                      ? t("ui_dictionary.tente_alternar_para_o_modo_inteligente_ou_")
                      : t("ui_dictionary.importe_outro_arquivo_csv_local_ou_cadastr")}
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  {searchMode === "exact" ? (
                    <Button size="sm" variant="secondary" onClick={() => setSearchMode("smart")}>
                      {t("ui_dictionary.usar_modo_inteligente")} </Button>
                  ) : null}
                  {offlineDictionaries[0] ? (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        const target =
                          offlineDictionaries.find((d) => d.id === selectedDictId) ??
                          offlineDictionaries[0];
                        setEntryModalDict(target);
                        setEditingEntry({
                          rowIndex: -1,
                          term: query.trim(),
                          definition: "",
                          synonyms: [],
                          tags: [],
                          extras: [],
                        });
                      }}
                    >
                      <FilePlus2 className="h-3.5 w-3.5" />
                      <span>{t("ui_dictionary.cadastrar")}{query.trim()}&rdquo;</span>
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              searchResult.matches.map((match) => {
                const dict = offlineDictionaries.find((d) => d.id === match.dictionaryId);
                if (!dict) return null;
                return renderEntryCard(dict, match.entry, match);
              })
            )
          ) : browseEntries.length === 0 ? (
            <div className="space-y-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-8 text-center">
              <Database className="mx-auto h-6 w-6 text-[var(--hibi-text-muted)]" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-[var(--hibi-text)]">
                  {t("ui_dictionary.nenhum_dicionario_csv_ativo")} </p>
                <p className="text-xs text-[var(--hibi-text-muted)]">
                  {t("ui_dictionary.ative_um_dicionario_na_coluna_esquerda_ou_")} </p>
              </div>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setEditingDict(null);
                  setImportModalOpen(true);
                }}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t("ui_dictionary.importar_primeiro_csv")}</span>
              </Button>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--hibi-text-muted)]">
                <span>
                  {t("ui_dictionary.verbetes_indexados_em_memoria_digite_acima")} </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {["食べられなかった", "correndo", "먹었습니다", "colour", "komorebi"].map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      data-testid={`offline-sample-${sample}`}
                      onClick={() => onQueryChange(sample)}
                      className="cursor-pointer rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 py-0.5 text-[11px] text-[var(--hibi-text)] hover:border-[var(--hibi-accent-pill-border)] hover:text-[var(--hibi-accent-text)]"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              </div>
              {browseEntries.map(({ dict, entry }) => renderEntryCard(dict, entry))}
            </div>
          )}
        </div>
          </>
        )}
      </section>

      {/* Modals */}
      <CsvImportWizardModal
        open={importModalOpen}
        editingDict={editingDict}
        initialDroppedFile={droppedCsvFile}
        onClose={() => {
          setImportModalOpen(false);
          setEditingDict(null);
          setDroppedCsvFile(null);
        }}
      />
      <OfflineEntryEditorModal
        open={Boolean(entryModalDict)}
        dictionary={entryModalDict}
        editingEntry={editingEntry && editingEntry.rowIndex >= 0 ? editingEntry : null}
        initialTerm={editingEntry && editingEntry.rowIndex < 0 ? editingEntry.term : undefined}
        onClose={() => {
          setEntryModalDict(null);
          setEditingEntry(null);
        }}
      />
    </div>
  );
}
