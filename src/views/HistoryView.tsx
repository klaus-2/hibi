import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  RotateCcw,
  Search,
  Star,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { emit, invoke, listen, saveFilePathDialog } from "@/lib/tauri";
import { WEB_HISTORY_STORAGE_KEY, invalidateWebHistoryCache } from "@/lib/runtime/webEventBus";
import { glossaryStore } from "@/lib/glossary/glossaryStore";
import {
  buildGlossaryInputFromHistory,
  computeHistoryStats,
  extractHistoryFacets,
  filterHistoryEntries,
  formatHistoryPreview,
} from "@/lib/history/historyHelpers";
import { HibiIllustrationAsset } from "@/components/mascot/HibiAssets";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { Select, type SelectOption } from "@/components/ui/Select";
import { AddToStudyButton } from "@/components/study/AddToStudyButton";
import { useI18n } from "@/lib/i18n/useI18n";
import type {
  ExportedHistoryPayload,
  HistoryEntry,
  HistoryTranslation,
  LanguageInfo,
  ServiceMeta,
} from "@/types/hibi";

export function HistoryView() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const setActiveTab = useHibiStore((s) => s.setActiveTab);
  const showToast = useHibiStore((s) => s.showToast);

  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [filter, setFilter] = useState("");
  const [favOnly, setFavOnly] = useState(Boolean(options?.Application?.HistoryFilterFavorites));
  const [serviceFilter, setServiceFilter] = useState(0);
  const [targetLangFilter, setTargetLangFilter] = useState(0);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [exportOpen, setExportOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [savedGlossaryKey, setSavedGlossaryKey] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const glossaryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void invoke<HistoryEntry[]>("get_history").then((list) => setEntries(list ?? []));
    const unsub = listen<HistoryEntry[]>("hibi://history-updated", (list) => {
      setEntries(list ?? []);
    });
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === WEB_HISTORY_STORAGE_KEY || ev.key === null) {
        invalidateWebHistoryCache();
        void invoke<HistoryEntry[]>("get_history").then((list) => setEntries(list ?? []));
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      void unsub.then((fn) => fn());
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (glossaryTimerRef.current !== null) window.clearTimeout(glossaryTimerRef.current);
    };
  }, []);

  const serviceById = useMemo(() => {
    const map = new Map<number, ServiceMeta>();
    for (const svc of boot?.services ?? []) map.set(svc.id, svc);
    return map;
  }, [boot?.services]);

  const langById = useMemo(() => {
    const map = new Map<number, LanguageInfo>();
    for (const lang of boot?.languages ?? []) map.set(lang.id, lang);
    return map;
  }, [boot?.languages]);

  const facets = useMemo(
    () => extractHistoryFacets(entries, boot?.services ?? [], boot?.languages ?? []),
    [entries, boot?.services, boot?.languages]
  );

  // Reset facet filters if the selected option disappears after deletions/clears
  useEffect(() => {
    if (serviceFilter > 0 && !facets.services.some((f) => f.id === serviceFilter)) {
      setServiceFilter(0);
    }
    if (targetLangFilter > 0 && !facets.targetLanguages.some((f) => f.id === targetLangFilter)) {
      setTargetLangFilter(0);
    }
  }, [facets, serviceFilter, targetLangFilter]);

  useEffect(() => {
    if (entries.length === 0 && confirmClear) {
      setConfirmClear(false);
    }
  }, [entries.length, confirmClear]);

  const criteria = useMemo(
    () => ({
      query: filter,
      favOnly,
      serviceId: serviceFilter,
      targetLangId: targetLangFilter,
    }),
    [filter, favOnly, serviceFilter, targetLangFilter]
  );

  const filtered = useMemo(
    () => filterHistoryEntries(entries, criteria),
    [entries, criteria]
  );

  const stats = useMemo(
    () => computeHistoryStats(entries, filtered.length, criteria),
    [entries, filtered.length, criteria]
  );

  const defaultExpanded = Boolean(options?.General?.ExpandHistoryItems);

  const allExpanded = useMemo(
    () =>
      filtered.length > 0 &&
      filtered.every(({ idx }) => expanded[idx] ?? defaultExpanded),
    [filtered, expanded, defaultExpanded]
  );

  const serviceOptions: SelectOption[] = useMemo(
    () => [
      { value: "0", label: t("history.all_services") },
      ...facets.services.map((s) => ({
        value: String(s.id),
        label: `${s.label} (${s.count})`,
      })),
    ],
    [facets.services, t]
  );

  const languageOptions: SelectOption[] = useMemo(
    () => [
      { value: "0", label: t("history.all_languages") },
      ...facets.targetLanguages.map((l) => ({
        value: String(l.id),
        label: `${l.label} (${l.count})`,
      })),
    ],
    [facets.targetLanguages, t]
  );

  const handleToggleExpandAll = () => {
    const targetOpen = !allExpanded;
    setExpanded((prev) => {
      const next = { ...prev };
      for (const item of filtered) {
        next[item.idx] = targetOpen;
      }
      return next;
    });
  };

  const handleResetFilters = () => {
    setFilter("");
    setFavOnly(false);
    setServiceFilter(0);
    setTargetLangFilter(0);
  };

  const handleCopyTranslation = async (key: string, text: string) => {
    await invoke("set_clipboard", { text });
    setCopiedKey(key);
    showToast(t("history.copied_toast"));
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 1800);
  };

  const handleSaveToGlossary = (
    key: string,
    src: string,
    translation: HistoryTranslation
  ) => {
    const input = buildGlossaryInputFromHistory(src, translation);
    if (!input) return;
    glossaryStore.upsertEntry(input);
    setSavedGlossaryKey(key);
    showToast(t("history.saved_to_glossary_toast"));
    if (glossaryTimerRef.current !== null) window.clearTimeout(glossaryTimerRef.current);
    glossaryTimerRef.current = window.setTimeout(() => {
      setSavedGlossaryKey((current) => (current === key ? null : current));
    }, 2400);
  };

  const handleExport = async (pluginName: string) => {
    setExportOpen(false);
    const slice = filtered.slice().reverse().map((x) => x.entry);
    const res = await invoke<ExportedHistoryPayload>("export_history", {
      pluginName,
      entries: slice,
    });
    const path = await saveFilePathDialog({
      title: t("ui_misc.exportar_historico", { pluginName }),
      defaultPath: `Hibi-History.${res.extension}`,
      filters: [{ name: res.description || pluginName, extensions: [res.extension] }],
    }).catch(() => null);
    if (path) {
      showToast(t("ui_misc.exportado", { pluginName }));
    } else {
      const blob = new Blob([res.content], { type: "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Hibi-History.${res.extension}`;
      a.click();
    }
  };

  const handleConfirmClearAll = async () => {
    const list = await invoke<HistoryEntry[]>("clear_history");
    setEntries(list ?? []);
    setConfirmClear(false);
    setExpanded({});
    handleResetFilters();
    showToast(t("history.cleared_toast"));
  };

  return (
    <div className="flex h-full flex-col gap-2.5 p-3 sm:p-4" data-testid="history-view">
      <div className="hibi-glass flex flex-wrap items-center gap-2 px-3 py-2">
        <div className="relative flex min-w-[180px] flex-1 items-center">
          <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("history.search_placeholder")}
            aria-label={t("history.search_placeholder")}
            className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-7 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
          />
          {filter ? (
            <button
              type="button"
              onClick={() => setFilter("")}
              aria-label={t("history.clear_search")}
              title={t("history.clear_search")}
              className="absolute end-1.5 rounded p-0.5 text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-accent-soft)] hover:text-[var(--hibi-text)]"
            >
              <X className="h-3 w-3" />
            </button>
          ) : null}
        </div>

        {facets.services.length > 0 ? (
          <Select
            value={String(serviceFilter)}
            onValueChange={(v) => setServiceFilter(Number(v) || 0)}
            options={serviceOptions}
            aria-label={t("history.filter_service_aria")}
            className="w-40 shrink-0"
          />
        ) : null}

        {facets.targetLanguages.length > 0 ? (
          <Select
            value={String(targetLangFilter)}
            onValueChange={(v) => setTargetLangFilter(Number(v) || 0)}
            options={languageOptions}
            aria-label={t("history.filter_language_aria")}
            className="w-40 shrink-0"
          />
        ) : null}

        <Button
          size="sm"
          variant={favOnly ? "accentSoft" : "secondary"}
          onClick={() => setFavOnly((v) => !v)}
          title={t("history.favorites_only")}
          aria-pressed={favOnly}
          className="whitespace-nowrap"
        >
          <Star className={`h-3.5 w-3.5 ${favOnly ? "fill-amber-400 text-amber-400" : ""}`} />
          <span>{t("history.favorites")}</span>
        </Button>

        <Popover
          open={exportOpen}
          onOpenChange={setExportOpen}
          trigger={
            <Button
              size="sm"
              variant="secondary"
              disabled={filtered.length === 0}
              className="whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t("common.export")}</span>
              <ChevronDown className="h-3 w-3" />
            </Button>
          }
          className="w-44"
        >
          <div className="space-y-1">
            {(boot?.history_plugins ?? []).map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => void handleExport(p.name)}
                className="block w-full rounded px-2.5 py-1.5 text-start text-xs hover:bg-[var(--hibi-accent-soft)]"
              >
                {p.name} (*.{p.name.toLowerCase()})
              </button>
            ))}
          </div>
        </Popover>

        {confirmClear ? (
          <div className="flex items-center gap-1.5" data-testid="history-clear-confirm">
            <Button
              size="sm"
              variant="danger"
              onClick={() => void handleConfirmClearAll()}
              className="whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{t("history.clear_confirm")}</span>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setConfirmClear(false)}
              className="whitespace-nowrap"
            >
              <span>{t("common.cancel")}</span>
            </Button>
          </div>
        ) : (
          <Button
            size="sm"
            variant="danger"
            disabled={entries.length === 0}
            onClick={() => setConfirmClear(true)}
            className="whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t("common.clear")}</span>
          </Button>
        )}
      </div>

      {entries.length > 0 ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-[var(--hibi-text-muted)]"
          data-testid="history-stats"
        >
          <div className="flex flex-wrap items-center gap-2 tabular-nums">
            <span>
              {stats.hasActiveFilters
                ? t("history.count_filtered", {
                    filtered: stats.filteredCount,
                    total: stats.totalCount,
                  })
                : t("history.count_total", { count: stats.totalCount })}
            </span>
            <span aria-hidden="true">·</span>
            <span>{t("history.count_favorites", { count: stats.favoritesCount })}</span>
            {stats.hasActiveFilters ? (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="inline-flex items-center gap-1 font-medium text-[var(--hibi-accent)] hover:underline"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>{t("history.clear_filters")}</span>
                </button>
              </>
            ) : null}
          </div>

          {filtered.length > 0 ? (
            <button
              type="button"
              onClick={handleToggleExpandAll}
              className="inline-flex items-center gap-1 font-medium text-[var(--hibi-text-muted)] transition-colors hover:text-[var(--hibi-text)]"
            >
              {allExpanded ? (
                <ChevronsDownUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronsUpDown className="h-3.5 w-3.5" />
              )}
              <span>{allExpanded ? t("history.collapse_all") : t("history.expand_all")}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="hibi-glass hibi-scroll min-h-0 flex-1 space-y-1.5 p-2.5">
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 py-8 text-center text-xs text-[var(--hibi-text-muted)]">
            {entries.length === 0 ? (
              <>
                <HibiIllustrationAsset name="no-history" width={220} className="max-w-full rounded-xl" />
                <span>{t("history.empty_hint")}</span>
              </>
            ) : (
              <>
                <span>{t("history.no_matches")}</span>
                <Button size="sm" variant="secondary" onClick={handleResetFilters}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t("history.clear_filters")}</span>
                </Button>
              </>
            )}
          </div>
        ) : (
          filtered.map(({ idx, entry, visibleTranslations }) => {
            const [src, trs, fav] = entry;
            const isOpen = expanded[idx] ?? defaultExpanded;
            const preview = formatHistoryPreview(src, 28);
            const firstTr = visibleTranslations[0] ?? trs[0];
            const firstSvc = firstTr ? serviceById.get(firstTr[0]) : undefined;
            const fromLangName = firstTr ? langById.get(firstTr[1])?.name : undefined;
            const toLangName = firstTr ? langById.get(firstTr[2])?.name : undefined;
            const extraCount = Math.max(0, visibleTranslations.length - 1);

            return (
              <div
                key={`${idx}-${src.slice(0, 18)}`}
                data-testid="history-item"
                className="rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 transition-colors hover:border-[var(--hibi-border-strong)]"
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpanded((prev) => ({ ...prev, [idx]: !isOpen }))}
                    className="flex min-w-0 flex-1 items-start gap-2 text-start"
                  >
                    <span className="mt-0.5 shrink-0 text-[var(--hibi-text-muted)]">
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span
                        dir="auto"
                        className="block line-clamp-2 text-xs font-medium text-[var(--hibi-text)]"
                      >
                        {src}
                      </span>
                      {!isOpen && firstTr ? (
                        <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
                          {fromLangName && toLangName ? (
                            <span>
                              {fromLangName} → {toLangName}
                            </span>
                          ) : null}
                          {fromLangName && toLangName && firstSvc ? (
                            <span aria-hidden="true">·</span>
                          ) : null}
                          {firstSvc ? <span>{firstSvc.name}</span> : null}
                          {extraCount > 0 ? <span>+{extraCount}</span> : null}
                        </span>
                      ) : null}
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    {firstTr ? (
                      <AddToStudyButton
                        variant="icon"
                        testId={`history-add-study-${idx}`}
                        payload={{
                          word: src.trim().split(/\s+/).length <= 5 ? src.trim() : src.trim().slice(0, 64),
                          contextSentence: src.trim(),
                          translation: firstTr[3],
                          sourceLangId: firstTr[1],
                          sourceLangCode: langById.get(firstTr[1])?.code ?? "",
                          sourceLangName: fromLangName ?? "",
                          targetLangId: firstTr[2],
                          targetLangCode: langById.get(firstTr[2])?.code ?? "",
                          targetLangName: toLangName ?? "",
                          serviceId: firstTr[0],
                          origin: "history",
                        }}
                      />
                    ) : null}
                    <Button
                      size="icon"
                      variant="ghost"
                      title={t("history.open_in_translator")}
                      aria-label={`${t("history.open_in_translator")}: ${preview}`}
                      onClick={() => {
                        void emit("hibi://load-history-item", { entry });
                        setActiveTab("translate");
                      }}
                    >
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title={t("translate.listen")}
                      aria-label={`${t("translate.listen")}: ${preview}`}
                      onClick={() => {
                        const lang = trs[0]?.[1] ?? options?.General?.LanguageFrom ?? 17;
                        const svc = trs[0]?.[0] ?? 1;
                        void invoke("listen_tts", {
                          serviceId: svc,
                          text: src,
                          langId: lang,
                          slower: false,
                        });
                      }}
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title={t("translate.favorite")}
                      aria-label={`${t("translate.favorite")}: ${preview}`}
                      aria-pressed={fav}
                      onClick={async () => {
                        const next = await invoke<HistoryEntry[]>("toggle_history_favorite", {
                          source: src,
                          favorite: !fav,
                        });
                        setEntries(next ?? []);
                      }}
                    >
                      <Star
                        className={`h-3.5 w-3.5 ${
                          fav ? "fill-amber-400 text-amber-400" : "text-[var(--hibi-text-muted)]"
                        }`}
                      />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title={t("common.delete")}
                      aria-label={`${t("common.delete")}: ${preview}`}
                      onClick={async () => {
                        const next = await invoke<HistoryEntry[]>("delete_history_item", {
                          index: idx,
                        });
                        setEntries(next ?? []);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {isOpen && visibleTranslations.length > 0 ? (
                  <div className="mt-2 space-y-1.5 border-t border-[var(--hibi-border)] pt-2">
                    {visibleTranslations.map((translation, tIdx) => {
                      const [svcId, fromId, toId, tr] = translation;
                      const svc = serviceById.get(svcId);
                      const fromLang = langById.get(fromId)?.name;
                      const toLang = langById.get(toId)?.name;
                      const rowKey = `${idx}-${svcId}-${tIdx}`;
                      const isCopied = copiedKey === rowKey;
                      const isSavedToGlossary = savedGlossaryKey === rowKey;
                      const canPromoteToGlossary =
                        buildGlossaryInputFromHistory(src, translation) !== null;
                      const rowLabel = svc?.name ?? `#${svcId}`;

                      return (
                        <div
                          key={rowKey}
                          className="flex items-start justify-between gap-2 text-xs text-[var(--hibi-text-muted)]"
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-1.5">
                            {svc?.icon_data_url ? (
                              <img
                                src={svc.icon_data_url}
                                alt=""
                                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                              />
                            ) : null}
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--hibi-text-muted)]">
                                <span className="font-medium text-[var(--hibi-text)]/75">
                                  {rowLabel}
                                </span>
                                {fromLang && toLang ? (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      {fromLang} → {toLang}
                                    </span>
                                  </>
                                ) : null}
                              </div>
                              <div
                                dir="auto"
                                className="break-words text-xs text-[var(--hibi-text)]/95"
                              >
                                {tr}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-0.5">
                            <AddToStudyButton
                              variant="icon"
                              testId={`history-row-add-study-${rowKey}`}
                              payload={{
                                word: src.trim().split(/\s+/).length <= 5 ? src.trim() : src.trim().slice(0, 64),
                                contextSentence: src.trim(),
                                translation: tr,
                                sourceLangId: fromId,
                                sourceLangCode: langById.get(fromId)?.code ?? "",
                                sourceLangName: fromLang ?? "",
                                targetLangId: toId,
                                targetLangCode: langById.get(toId)?.code ?? "",
                                targetLangName: toLang ?? "",
                                serviceId: svcId,
                                origin: "history",
                              }}
                            />
                            {canPromoteToGlossary ? (
                              <button
                                type="button"
                                onClick={() => handleSaveToGlossary(rowKey, src, translation)}
                                title={t("history.save_to_glossary")}
                                aria-label={`${t("history.save_to_glossary")} (${rowLabel})`}
                                className="shrink-0 rounded p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-accent-soft)] hover:text-[var(--hibi-accent)]"
                              >
                                {isSavedToGlossary ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                ) : (
                                  <BookMarked className="h-3.5 w-3.5" />
                                )}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void handleCopyTranslation(rowKey, tr)}
                              title={t("history.copy_translation")}
                              aria-label={`${t("history.copy_translation")} (${rowLabel})`}
                              className="shrink-0 rounded p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-accent-soft)] hover:text-[var(--hibi-text)]"
                            >
                              {isCopied ? (
                                <Check className="h-3.5 w-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

