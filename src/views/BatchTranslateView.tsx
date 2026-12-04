import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Download,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  selectEnabledLanguages,
  selectOrderedTranslators,
  useHibiStore,
} from "@/store/useHibiStore";
import { invoke } from "@/lib/tauri";
import { resolveTranslationPaneDirection } from "@/lib/i18n/rtlEngine";
import { createBatchItemId, parseBatchInput } from "@/lib/batch/batchParser";
import { exportBatchTranslations } from "@/lib/batch/batchExporter";
import { runBatchTranslation, type CellTargetKey } from "@/lib/batch/batchEngine";
import {
  DEFAULT_BATCH_OPTIONS,
  type BatchConcurrency,
  type BatchExportFormat,
  type BatchImportMetadata,
  type BatchImportResult,
  type BatchItem,
  type BatchRunProgress,
  type BatchTargetLanguage,
  type BatchTranslationOptions,
} from "@/lib/batch/batchTypes";
import { BatchImportPanel } from "@/components/batch/BatchImportPanel";
import { BatchTargetLanguagesPicker } from "@/components/batch/BatchTargetLanguagesPicker";
import { GlossaryPopover } from "@/components/documents/GlossaryPopover";
import { ServiceDockBar } from "@/components/services/ServiceDockBar";
import { Button } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { Popover } from "@/components/ui/Popover";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/lib/i18n/useI18n";
import { GLOSSARY_STORAGE_KEY, loadSavedGlossary } from "@/lib/documents/translationEngine";
import type { GlossaryTerm } from "@/types/documents";
import type { ServiceMeta, TranslationOutput } from "@/types/hibi";

type BatchRowFilter = "all" | "done" | "pending" | "error" | "warnings";

function triggerTextDownload(content: string, fileName: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function formatDurationCompact(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)} s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${m}m ${rem}s`;
}

export function BatchTranslateView() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const openSettingsAt = useHibiStore((s) => s.openSettingsAt);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const showToast = useHibiStore((s) => s.showToast);
  const pendingDroppedBatchFiles = useHibiStore((s) => s.pendingDroppedBatchFiles);
  const clearPendingDroppedBatchFiles = useHibiStore((s) => s.clearPendingDroppedBatchFiles);

  const translators = useMemo(() => selectOrderedTranslators(boot, options), [boot, options]);
  const fromLangs = useMemo(() => selectEnabledLanguages(boot, options, true), [boot, options]);
  const toLangs = useMemo(() => selectEnabledLanguages(boot, options, false), [boot, options]);

  const [fromLang, setFromLang] = useState<number>(options?.General?.LanguageFrom ?? 1);
  const [targetLangIds, setTargetLangIds] = useState<number[]>(() => {
    const initialTo = options?.General?.LanguageTo ?? 44;
    return [initialTo];
  });
  const [serviceId, setServiceId] = useState<number>(
    options?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? 1
  );

  const [batchOptions, setBatchOptions] = useState<BatchTranslationOptions>(() => ({
    ...DEFAULT_BATCH_OPTIONS,
    glossary: loadSavedGlossary(),
  }));

  const [items, setItems] = useState<BatchItem[]>([]);
  const [metadata, setMetadata] = useState<BatchImportMetadata | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const [filter, setFilter] = useState<BatchRowFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedCellKey, setCopiedCellKey] = useState<string | null>(null);

  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [runProgress, setRunProgress] = useState<BatchRunProgress | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const pausedRef = useRef(false);
  const resumeResolversRef = useRef<(() => void)[]>([]);

  useEffect(() => {
    if (translators.length > 0 && !translators.some((s) => s.id === serviceId)) {
      setServiceId(translators[0].id);
    }
  }, [serviceId, translators]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const targetLanguages = useMemo<BatchTargetLanguage[]>(() => {
    const byId = new Map(toLangs.map((l) => [l.id, l]));
    const resolved: BatchTargetLanguage[] = [];
    for (const id of targetLangIds) {
      const found = byId.get(id);
      if (found) {
        resolved.push({ id: found.id, name: found.name, code: found.code });
      }
    }
    if (resolved.length === 0 && toLangs[0]) {
      resolved.push({ id: toLangs[0].id, name: toLangs[0].name, code: toLangs[0].code });
    }
    return resolved;
  }, [targetLangIds, toLangs]);

  const sourceLangCode = useMemo(
    () => fromLangs.find((l) => l.id === fromLang)?.code ?? "auto",
    [fromLang, fromLangs]
  );

  const updateGlossary = useCallback((nextGlossary: GlossaryTerm[]) => {
    setBatchOptions((prev) => ({ ...prev, glossary: nextGlossary }));
    try {
      window.localStorage.setItem(GLOSSARY_STORAGE_KEY, JSON.stringify(nextGlossary));
    } catch {
      // Storage unavailable
    }
  }, []);

  const liveCounts = useMemo(() => {
    const totalCells = items.length * targetLanguages.length;
    let done = 0;
    let skipped = 0;
    let errors = 0;
    let warnings = 0;
    let pending = 0;
    let translating = 0;

    for (const item of items) {
      for (const lang of targetLanguages) {
        const cell = item.cells[lang.id];
        if (!cell || cell.status === "pending") {
          pending++;
        } else if (cell.status === "translating") {
          translating++;
        } else if (cell.status === "done") {
          done++;
          if (cell.warnings.length > 0) warnings++;
        } else if (cell.status === "skipped") {
          skipped++;
        } else if (cell.status === "error") {
          errors++;
        }
      }
    }

    const completed = done + skipped + errors;
    const percent = totalCells > 0 ? Math.min(100, Math.round((completed / totalCells) * 100)) : 0;
    return { totalCells, completed, done, skipped, errors, warnings, pending, translating, percent };
  }, [items, targetLanguages]);

  const waitIfPaused = useCallback(async () => {
    if (!pausedRef.current) return;
    await new Promise<void>((resolve) => {
      resumeResolversRef.current.push(resolve);
    });
  }, []);

  const togglePause = useCallback(() => {
    if (!running) return;
    if (pausedRef.current) {
      pausedRef.current = false;
      setPaused(false);
      const resolvers = resumeResolversRef.current.splice(0);
      for (const resolve of resolvers) resolve();
    } else {
      pausedRef.current = true;
      setPaused(true);
    }
  }, [running]);

  const cancelRun = useCallback(() => {
    abortRef.current?.abort();
    pausedRef.current = false;
    setPaused(false);
    const resolvers = resumeResolversRef.current.splice(0);
    for (const resolve of resolvers) resolve();
    setRunning(false);
    setItems((prev) =>
      prev.map((item) => {
        let changed = false;
        const nextCells = { ...item.cells };
        for (const [k, cell] of Object.entries(nextCells)) {
          if (cell.status === "translating") {
            nextCells[Number(k)] = { ...cell, status: "pending" };
            changed = true;
          }
        }
        return changed ? { ...item, cells: nextCells } : item;
      })
    );
    showToast(t("ui_translate.traducao_em_lote_interrompida"), t("ui_translate.os_itens_ja_concluidos_foram_mantidos"), "info");
  }, [showToast]);

  const executeBatchRun = useCallback(
    async (opts?: { onlyCells?: CellTargetKey[]; skipCompleted?: boolean }) => {
      if (items.length === 0 || targetLanguages.length === 0) return;

      const controller = new AbortController();
      abortRef.current = controller;
      pausedRef.current = false;
      setPaused(false);
      setRunning(true);

      const translateOne = async (text: string, toLangId: number): Promise<string> => {
        const res = await invoke<TranslationOutput>("translate_text", {
          serviceId,
          text,
          fromLang,
          toLang: toLangId,
        });
        if (res.error && !res.translation) {
          throw new Error(res.error);
        }
        return res.translation || "";
      };

      try {
        const summary = await runBatchTranslation({
          items,
          targetLanguages,
          options: batchOptions,
          translate: translateOne,
          signal: controller.signal,
          waitIfPaused,
          onlyCells: opts?.onlyCells,
          skipCompleted: opts?.skipCompleted ?? true,
          onCellUpdate: (itemId, langId, patch) => {
            setItems((prev) =>
              prev.map((item) =>
                item.id === itemId
                  ? {
                      ...item,
                      cells: {
                        ...item.cells,
                        [langId]: patch,
                      },
                    }
                  : item
              )
            );
          },
          onProgress: (prog) => {
            setRunProgress(prog);
          },
        });

        setRunProgress(summary);

        if (!summary.aborted) {
          if (summary.errorCells > 0) {
            showToast(
              t("ui_translate.lote_concluido_com_erro_s", { errorCells: summary.errorCells }),
              t("ui_translate.use_retentar_erros_para_reprocessar_apenas"),
              "info"
            );
          } else if (summary.totalCells === 0) {
            showToast(t("ui_translate.tudo_ja_esta_traduzido"), t("ui_translate.adicione_novos_itens_ou_idiomas_para_tradu"), "info");
          } else {
            showToast(
              t("ui_translate.traducao_em_lote_concluida"),
              t("ui_translate.celula_s_traduzidas_via_cache_tm_chamada_s", { translatedCells: summary.translatedCells, cacheHits: summary.cacheHits, apiCalls: summary.apiCalls }),
              "success"
            );
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          showToast(
            t("ui_translate.erro_na_traducao_em_lote"),
            err instanceof Error ? err.message : String(err),
            "error"
          );
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        pausedRef.current = false;
        setPaused(false);
        setRunning(false);
      }
    },
    [batchOptions, fromLang, items, serviceId, showToast, targetLanguages, waitIfPaused]
  );

  const handleImport = useCallback(
    (result: BatchImportResult, mode: "replace" | "append") => {
      if (mode === "replace") {
        setItems(result.items);
        setMetadata(result.metadata);
        setRunProgress(null);
        setFilter("all");
        setSearchQuery("");
      } else {
        setItems((prev) => {
          const baseIdx = prev.length;
          const appended = result.items.map((it, idx) => ({
            ...it,
            index: baseIdx + idx,
          }));
          return [...prev, ...appended];
        });
      }
      setImportModalOpen(false);
      showToast(
        result.items.length === 1
          ? t("ui_batch.item_carregado_one", { count: result.items.length })
          : t("ui_batch.item_carregado_other", { count: result.items.length }),
        t("ui_translate.formato_pronto_para_traducao_em_lote", { v1: result.detectedFormat.toUpperCase() }),
        "success"
      );
    },
    [showToast]
  );

  useEffect(() => {
    if (!pendingDroppedBatchFiles) return;
    const { files, mode } = pendingDroppedBatchFiles;
    clearPendingDroppedBatchFiles();
    if (files.length === 0) return;

    const targetMode: "replace" | "append" = mode ?? (items.length > 0 ? "append" : "replace");

    void (async () => {
      try {
        if (files.length === 1) {
          const file = files[0];
          const content = await file.text();
          const parsed = parseBatchInput(content, "auto", { fileName: file.name });
          if (parsed.items.length === 0) {
            showToast(t("ui_translate.arquivo_sem_textos"), t("ui_translate.nao_contem_itens_traduziveis", { name: file.name }), "error");
            return;
          }
          handleImport(parsed, targetMode);
          return;
        }

        const mergedItems: BatchItem[] = [];
        let totalSkipped = 0;
        let cursor = 0;
        for (const file of files) {
          const content = await file.text();
          const parsed = parseBatchInput(content, "auto", {
            fileName: file.name,
            startIndex: cursor,
          });
          for (const item of parsed.items) {
            mergedItems.push({
              ...item,
              key: item.key ? `${file.name}:${item.key}` : `${file.name}#${item.index + 1}`,
            });
          }
          cursor += parsed.items.length;
          totalSkipped += parsed.skippedEmptyCount;
        }

        if (mergedItems.length === 0) {
          showToast(
            t("ui_translate.arquivos_sem_textos"),
            t("ui_translate.nenhum_texto_traduzivel_foi_encontrado_nos"),
            "error"
          );
          return;
        }

        handleImport(
          {
            items: mergedItems,
            detectedFormat: "lines",
            metadata: { format: "lines", fileName: `${files.length}-arquivos` },
            skippedEmptyCount: totalSkipped,
          },
          targetMode
        );
      } catch (err: unknown) {
        showToast(
          t("ui_translate.falha_ao_importar_arquivos_no_lote"),
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    })();
  }, [clearPendingDroppedBatchFiles, handleImport, items.length, pendingDroppedBatchFiles, showToast]);

  const handleAddEmptyRow = useCallback(() => {
    setItems((prev) => [
      ...prev,
      {
        id: createBatchItemId(),
        index: prev.length,
        sourceText: "",
        cells: {},
      },
    ]);
  }, []);

  const handleSourceEdit = useCallback((itemId: string, nextSource: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === itemId
          ? {
              ...item,
              sourceText: nextSource,
            }
          : item
      )
    );
  }, []);

  const handleCellEdit = useCallback((itemId: string, langId: number, nextValue: string) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const prevCell = item.cells[langId];
        return {
          ...item,
          cells: {
            ...item.cells,
            [langId]: {
              status: nextValue.trim() ? "done" : "pending",
              translatedText: nextValue,
              edited: true,
              warnings: prevCell?.warnings ?? [],
              fromCache: false,
            },
          },
        };
      })
    );
  }, []);

  const handleDeleteRow = useCallback((itemId: string) => {
    setItems((prev) =>
      prev.filter((i) => i.id !== itemId).map((it, idx) => ({ ...it, index: idx }))
    );
  }, []);

  const handleRetryFailed = useCallback(() => {
    const failedCells: CellTargetKey[] = [];
    for (const item of items) {
      for (const lang of targetLanguages) {
        if (item.cells[lang.id]?.status === "error") {
          failedCells.push({ itemId: item.id, langId: lang.id });
        }
      }
    }
    if (failedCells.length === 0) return;
    void executeBatchRun({ onlyCells: failedCells, skipCompleted: false });
  }, [executeBatchRun, items, targetLanguages]);

  const handleExport = useCallback(
    (format: BatchExportFormat) => {
      if (items.length === 0 || targetLanguages.length === 0) return;
      const payload = exportBatchTranslations({
        items,
        targetLanguages,
        format,
        metadata,
        primaryLangId: targetLanguages[0]?.id,
      });
      triggerTextDownload(payload.content, payload.fileName, payload.mimeType);
      setExportOpen(false);
      showToast(t("ui_translate.lote_exportado"), payload.fileName, "success");
    },
    [items, metadata, showToast, targetLanguages]
  );

  const handleCopyColumn = useCallback(
    async (lang: BatchTargetLanguage) => {
      const lines = items.map((item) => {
        const cell = item.cells[lang.id];
        return cell?.translatedText || (cell?.status === "skipped" ? item.sourceText : "");
      });
      try {
        await navigator.clipboard.writeText(lines.join("\n"));
        showToast(t("ui_translate.coluna_copiada", { name: lang.name }), t("ui_translate.linhas_na_area_de_transferencia", { v1: items.length }), "success");
      } catch {
        showToast(t("ui_translate.nao_foi_possivel_copiar"), t("ui_translate.permissao_de_area_de_transferencia_indispo"), "error");
      }
    },
    [items, showToast]
  );

  const handleCopySingleCell = useCallback(async (key: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCellKey(key);
      window.setTimeout(() => {
        setCopiedCellKey((prev) => (prev === key ? null : prev));
      }, 1400);
    } catch {
      // Ignore clipboard failure
    }
  }, []);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== "all") {
        const statuses = targetLanguages.map((l) => item.cells[l.id]);
        if (filter === "done" && !statuses.every((c) => c?.status === "done" || c?.status === "skipped")) {
          return false;
        }
        if (filter === "pending" && !statuses.some((c) => !c || c.status === "pending")) {
          return false;
        }
        if (filter === "error" && !statuses.some((c) => c?.status === "error")) {
          return false;
        }
        if (filter === "warnings" && !statuses.some((c) => (c?.warnings.length ?? 0) > 0)) {
          return false;
        }
      }
      if (!q) return true;
      if (item.sourceText.toLowerCase().includes(q)) return true;
      if (item.key?.toLowerCase().includes(q)) return true;
      if (item.context?.toLowerCase().includes(q)) return true;
      return targetLanguages.some((l) =>
        (item.cells[l.id]?.translatedText ?? "").toLowerCase().includes(q)
      );
    });
  }, [filter, items, searchQuery, targetLanguages]);

  const handleServiceSelect = useCallback(
    (svc: ServiceMeta) => {
      setServiceId(svc.id);
      if (options) {
        void saveOptions({
          ...options,
          General: { ...options.General, ActiveServices: [svc.id] },
        });
      }
    },
    [options, saveOptions]
  );

  const hasKeys = useMemo(() => items.some((i) => Boolean(i.key)), [items]);

  return (
    <div data-testid="batch-translate-view" className="flex h-full min-h-0 flex-col overflow-hidden">
      {/* Top Workspace Header */}
      <header className="shrink-0 space-y-2.5 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)]/45 px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label={t("translate.source_lang_aria")}
              value={String(fromLang)}
              onValueChange={(v) => setFromLang(Number(v))}
              options={fromLangs.map((l) => ({ value: String(l.id), label: l.name }))}
              className="min-w-[140px]"
            />

            <span className="text-xs text-[var(--hibi-text-muted)]" aria-hidden="true">
              →
            </span>

            <BatchTargetLanguagesPicker
              allLanguages={toLangs}
              selectedIds={targetLangIds}
              disabled={running}
              onChange={setTargetLangIds}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {items.length > 0 ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="batch-open-import-btn"
                disabled={running}
                onClick={() => setImportModalOpen(true)}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t("batch.import_btn")}</span>
              </Button>
            ) : null}

            <GlossaryPopover
              terms={batchOptions.glossary}
              onChange={updateGlossary}
            />

            <Popover
              open={settingsOpen}
              onOpenChange={setSettingsOpen}
              align="end"
              className="w-[300px] space-y-3 p-3.5"
              trigger={
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="batch-options-btn"
                  title={t("batch.engine_title")}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t("batch.engine_btn")}</span>
                </Button>
              }
            >
              <div className="space-y-3 text-xs">
                <div className="font-semibold text-[var(--hibi-text)]">
                  {t("batch.engine_title")}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-[var(--hibi-text-muted)]">
                    <span>{t("batch.workers_label")}</span>
                    <span className="font-mono font-semibold tabular-nums text-[var(--hibi-text)]">
                      {batchOptions.concurrency}×
                    </span>
                  </div>
                  <SegmentedControl
                    value={String(batchOptions.concurrency)}
                    onValueChange={(v) =>
                      setBatchOptions((p) => ({
                        ...p,
                        concurrency: Number(v) as BatchConcurrency,
                      }))
                    }
                    options={[
                      { value: "1", label: "1×" },
                      { value: "2", label: "2×" },
                      { value: "3", label: "3×" },
                      { value: "4", label: "4×" },
                      { value: "6", label: "6×" },
                    ]}
                  />
                </div>

                <label className="flex cursor-pointer items-center justify-between gap-2 pt-1">
                  <span className="min-w-0">
                    <span className="block font-medium text-[var(--hibi-text)]">
                      {t("batch.packing_title")}
                    </span>
                    <span className="block text-[11px] text-[var(--hibi-text-muted)]">
                      {t("batch.packing_desc")}
                    </span>
                  </span>
                  <Switch
                    checked={batchOptions.enableBatchPacking}
                    onCheckedChange={(v) =>
                      setBatchOptions((p) => ({ ...p, enableBatchPacking: v }))
                    }
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block font-medium text-[var(--hibi-text)]">
                      {t("batch.placeholders_title")}
                    </span>
                    <span className="block text-[11px] text-[var(--hibi-text-muted)]">
                      {t("batch.placeholders_desc")}
                    </span>
                  </span>
                  <Switch
                    checked={batchOptions.preservePlaceholders}
                    onCheckedChange={(v) =>
                      setBatchOptions((p) => ({ ...p, preservePlaceholders: v }))
                    }
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block font-medium text-[var(--hibi-text)]">
                      {t("batch.skip_title")}
                    </span>
                    <span className="block text-[11px] text-[var(--hibi-text-muted)]">
                      {t("batch.skip_desc")}
                    </span>
                  </span>
                  <Switch
                    checked={batchOptions.skipNonTranslatable}
                    onCheckedChange={(v) =>
                      setBatchOptions((p) => ({ ...p, skipNonTranslatable: v }))
                    }
                  />
                </label>
              </div>
            </Popover>

            {items.length > 0 ? (
              <Popover
                open={exportOpen}
                onOpenChange={setExportOpen}
                align="end"
                className="w-[225px] p-1.5"
                trigger={
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="batch-export-btn"
                    disabled={liveCounts.completed === 0}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{t("common.export")}</span>
                    <ChevronDown className="h-3 w-3 opacity-70" />
                  </Button>
                }
              >
                <div className="space-y-0.5 text-xs">
                  {(
                    [
                      ["csv", t("batch.export_csv")],
                      ["tsv", t("batch.export_tsv")],
                      ["json", t("batch.export_json")],
                      ["txt", t("batch.export_txt")],
                      ["markdown", t("batch.export_md")],
                    ] as const
                  ).map(([fmt, lbl]) => (
                    <button
                      key={fmt}
                      type="button"
                      data-testid={`batch-export-${fmt}`}
                      onClick={() => handleExport(fmt)}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-start text-[var(--hibi-text)] transition-colors hover:bg-white/[0.06]"
                    >
                      <span>{lbl}</span>
                    </button>
                  ))}
                </div>
              </Popover>
            ) : null}

            {!running ? (
              <>
                {liveCounts.errors > 0 ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="batch-retry-errors-btn"
                    onClick={handleRetryFailed}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span className="tabular-nums">
                      {t("batch.retry_errors", { count: liveCounts.errors })}
                    </span>
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="batch-run-btn"
                  disabled={items.length === 0 || targetLanguages.length === 0}
                  onClick={() => void executeBatchRun({ skipCompleted: liveCounts.pending > 0 })}
                >
                  <Play className="h-3.5 w-3.5" />
                  <span className="tabular-nums">
                    {liveCounts.pending > 0
                      ? t("batch.run_btn_count", { count: liveCounts.pending })
                      : items.length > 0
                        ? t("batch.rerun_btn")
                        : t("batch.run_btn")}
                  </span>
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="batch-pause-btn"
                  onClick={togglePause}
                >
                  {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                  <span>{paused ? t("common.resume") : t("common.pause")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  data-testid="batch-stop-btn"
                  onClick={cancelRun}
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>{t("common.stop")}</span>
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Live Telemetry & Progress Bar (shown once items exist) */}
        {items.length > 0 ? (
          <div className="space-y-1.5">
            <div className="h-[3px] w-full overflow-hidden rounded-full bg-[var(--hibi-border)]">
              <div
                data-testid="batch-progress-bar"
                className="h-full bg-[var(--hibi-accent)] transition-[width] duration-200"
                style={{ width: `${liveCounts.percent}%` }}
              />
            </div>

            <div
              data-testid="batch-telemetry-strip"
              className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] tabular-nums text-[var(--hibi-text-muted)]"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-[var(--hibi-text)]">
                  {t("batch.telemetry_matrix", {
                    rows: items.length,
                    langs: targetLanguages.length,
                  })}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {t("batch.telemetry_completed", {
                    done: liveCounts.completed,
                    total: liveCounts.totalCells,
                    percent: liveCounts.percent,
                  })}
                </span>
                {runProgress ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{t("batch.telemetry_tm", { count: runProgress.cacheHits })}</span>
                    <span aria-hidden="true">·</span>
                    <span>{t("batch.telemetry_api", { count: runProgress.apiCalls })}</span>
                  </>
                ) : null}
                {liveCounts.errors > 0 ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[var(--hibi-danger)]">
                      {t("batch.filter_errors", { count: liveCounts.errors })}
                    </span>
                  </>
                ) : null}
                {liveCounts.warnings > 0 ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[var(--hibi-warning)]">
                      {t("batch.filter_warnings", { count: liveCounts.warnings })}
                    </span>
                  </>
                ) : null}
              </div>

              {runProgress ? (
                <div className="flex items-center gap-1.5">
                  <span>{runProgress.itemsPerSec.toFixed(1)}/s</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {running
                      ? t("ui_translate.eta", { v1: formatDurationCompact(runProgress.etaMs) })
                      : formatDurationCompact(runProgress.elapsedMs)}
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </header>

      {/* Main Content Area: Empty State vs Spreadsheet Grid */}
      {items.length === 0 ? (
        <div className="hibi-scroll min-h-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-4xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
                  <Layers className="h-5 w-5 text-[var(--hibi-accent-text)]" />
                  <span>{t("batch.title")}</span>
                </h1>
                <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
                  {t("batch.subtitle")}
                </p>
              </div>
            </div>

            <BatchImportPanel hasExistingItems={false} onImport={handleImport} />
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Filter, Search & Row Actions Bar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] px-4 py-2 sm:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl
                value={filter}
                onValueChange={(v) => setFilter(v as BatchRowFilter)}
                options={[
                  { value: "all", label: t("batch.filter_all", { count: items.length }) },
                  { value: "done", label: t("batch.filter_done") },
                  { value: "pending", label: t("batch.filter_pending") },
                  ...(liveCounts.errors > 0
                    ? [{ value: "error", label: t("batch.filter_errors", { count: liveCounts.errors }) }]
                    : []),
                  ...(liveCounts.warnings > 0
                    ? [{ value: "warnings", label: t("batch.filter_warnings", { count: liveCounts.warnings }) }]
                    : []),
                ]}
              />

              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]"
                />
                <input
                  type="text"
                  role="searchbox"
                  value={searchQuery}
                  data-testid="batch-search-input"
                  aria-label={t("batch.search_rows")}
                  placeholder={t("batch.search_rows")}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-8 w-[200px] rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-7 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    aria-label={t("common.clear")}
                    onClick={() => setSearchQuery("")}
                    className="absolute end-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                data-testid="batch-add-row-btn"
                disabled={running}
                onClick={handleAddEmptyRow}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t("batch.add_row")}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                data-testid="batch-clear-all-btn"
                disabled={running}
                onClick={() => {
                  setItems([]);
                  setMetadata(null);
                  setRunProgress(null);
                  setFilter("all");
                  setSearchQuery("");
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t("batch.clear_batch")}</span>
              </Button>
            </div>
          </div>

          {/* Multi-Language Review Grid */}
          <div className="hibi-scroll min-h-0 flex-1 overflow-auto">
            <table
              data-testid="batch-grid-table"
              className="w-full min-w-[760px] border-collapse text-start text-xs"
            >
              <thead className="sticky top-0 z-20 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                <tr>
                  <th className="w-[40px] px-2.5 py-2.5 text-start tabular-nums">#</th>
                  {hasKeys ? (
                    <th className="w-[152px] px-2.5 py-2.5 text-start">{t("batch.col_key")}</th>
                  ) : null}
                  <th
                    className={`${
                      targetLanguages.length >= 3 ? "min-w-[195px]" : "min-w-[240px]"
                    } px-2.5 py-2.5 text-start`}
                  >
                    {t("batch.col_source")}
                  </th>
                  {targetLanguages.map((lang) => (
                    <th
                      key={lang.id}
                      className={`${
                        targetLanguages.length >= 3 ? "min-w-[205px]" : "min-w-[250px]"
                      } px-2.5 py-2.5 text-start`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[var(--hibi-text)]">{lang.name}</span>
                          <span className="shrink-0 font-mono text-[10px] opacity-70">{lang.code}</span>
                        </span>
                        <button
                          type="button"
                          title={`${t("common.copy")} (${lang.name})`}
                          onClick={() => void handleCopyColumn(lang)}
                          className="shrink-0 cursor-pointer rounded p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--hibi-text)]"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                      </div>
                    </th>
                  ))}
                  <th className="sticky end-0 z-20 w-[64px] border-s border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 py-2.5 text-end">
                    {t("batch.col_actions")}
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-[var(--hibi-border)]">
                {filteredItems.map((item) => (
                  <tr
                    key={item.id}
                    data-testid={`batch-row-${item.index}`}
                    className="group align-top transition-colors hover:bg-white/[0.015]"
                  >
                    <td className="px-2.5 py-2.5 font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                      {item.index + 1}
                    </td>

                    {hasKeys ? (
                      <td className="px-2.5 py-2.5">
                        <div
                          title={item.key}
                          className="max-w-[144px] truncate font-mono text-[11px] text-[var(--hibi-accent-text)]"
                        >
                          {item.key || "—"}
                        </div>
                        {item.context ? (
                          <div
                            title={item.context}
                            className="mt-0.5 max-w-[144px] truncate text-[10.5px] text-[var(--hibi-text-muted)]"
                          >
                            {item.context}
                          </div>
                        ) : null}
                      </td>
                    ) : null}

                    {/* Editable Source Cell */}
                    <td className="px-3 py-2">
                      <textarea
                        dir={resolveTranslationPaneDirection(sourceLangCode, item.sourceText)}
                        value={item.sourceText}
                        disabled={running}
                        aria-label={t("ui_translate.texto_de_origem_da_linha", { v1: item.index + 1 })}
                        rows={Math.min(4, Math.max(1, Math.ceil(item.sourceText.length / 46)))}
                        onChange={(e) => handleSourceEdit(item.id, e.target.value)}
                        className="w-full resize-none rounded-lg border border-transparent bg-transparent px-2 py-1 text-[12.5px] leading-relaxed text-[var(--hibi-text)] outline-none transition-colors hover:border-[var(--hibi-border)] focus:border-[var(--hibi-accent)] focus:bg-[var(--hibi-input-bg)]"
                      />
                    </td>

                    {/* Target Language Cells */}
                    {targetLanguages.map((lang) => {
                      const cell = item.cells[lang.id];
                      const cKey = `${item.id}:${lang.id}`;
                      const cellDir = resolveTranslationPaneDirection(
                        lang.code,
                        cell?.translatedText || ""
                      );
                      const isTranslating = cell?.status === "translating";
                      const isError = cell?.status === "error";
                      const isSkipped = cell?.status === "skipped";
                      const hasWarnings = (cell?.warnings.length ?? 0) > 0;

                      return (
                        <td
                          key={lang.id}
                          data-testid={`batch-cell-${item.index}-${lang.code}`}
                          data-cell-status={cell?.status ?? "pending"}
                          className="px-3 py-2"
                        >
                          <div className="space-y-1">
                            <div className="relative">
                              <textarea
                                dir={cellDir}
                                value={cell?.translatedText ?? ""}
                                disabled={running && isTranslating}
                                aria-label={t("ui_translate.traducao_em_da_linha", { name: lang.name, v2: item.index + 1 })}
                                placeholder={
                                  isTranslating
                                    ? t("translate.translating")
                                    : isError
                                      ? t("batch.cell_error")
                                      : t("common.pending")
                                }
                                rows={Math.min(
                                  4,
                                  Math.max(
                                    1,
                                    Math.ceil(
                                      (cell?.translatedText || item.sourceText).length / 46
                                    )
                                  )
                                )}
                                onChange={(e) => handleCellEdit(item.id, lang.id, e.target.value)}
                                className={`w-full resize-none rounded-lg border px-2 py-1 pe-12 text-[12.5px] leading-relaxed text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/55 outline-none transition-colors ${
                                  isError
                                    ? "border-[var(--hibi-danger)]/50 bg-[var(--hibi-danger)]/[0.06]"
                                    : hasWarnings
                                      ? "border-[var(--hibi-warning)]/50 bg-[var(--hibi-warning)]/[0.05]"
                                      : "border-transparent bg-transparent hover:border-[var(--hibi-border)] focus:border-[var(--hibi-accent)] focus:bg-[var(--hibi-input-bg)]"
                                }`}
                              />

                              <div className="absolute end-1 top-1 flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                                {cell?.translatedText ? (
                                  <button
                                    type="button"
                                    title={t("common.copy")}
                                    onClick={() =>
                                      void handleCopySingleCell(cKey, cell.translatedText)
                                    }
                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-white/[0.08] hover:text-[var(--hibi-text)]"
                                  >
                                    {copiedCellKey === cKey ? (
                                      <Check className="h-3 w-3 text-[var(--hibi-success)]" />
                                    ) : (
                                      <Copy className="h-3 w-3" />
                                    )}
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  title={t("common.retry")}
                                  disabled={running}
                                  onClick={() =>
                                    void executeBatchRun({
                                      onlyCells: [{ itemId: item.id, langId: lang.id }],
                                      skipCompleted: false,
                                    })
                                  }
                                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-white/[0.08] hover:text-[var(--hibi-text)] disabled:opacity-40"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                </button>
                              </div>
                            </div>

                            {/* Unboxed status / diagnostics metadata line */}
                            {isTranslating ? (
                              <div className="flex items-center gap-1.5 px-2 text-[10.5px] text-[var(--hibi-accent-text)]">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                <span>{t("translate.translating")}</span>
                              </div>
                            ) : isError ? (
                              <div className="flex items-center gap-1.5 px-2 text-[10.5px] text-[var(--hibi-danger)]">
                                <AlertCircle className="h-3 w-3 shrink-0" />
                                <span className="truncate">{cell.error || t("common.error")}</span>
                              </div>
                            ) : hasWarnings ? (
                              <div className="flex items-center gap-1.5 px-2 text-[10.5px] text-[var(--hibi-warning)]">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span className="truncate">{cell.warnings[0]}</span>
                              </div>
                            ) : isSkipped ? (
                              <div className="px-2 text-[10.5px] text-[var(--hibi-text-muted)]">
                                {cell.skipReason || "—"}
                              </div>
                            ) : cell?.status === "done" && (cell.fromCache || cell.edited || cell.latencyMs) ? (
                              <div className="px-2 text-[10.5px] tabular-nums text-[var(--hibi-text-muted)]/75">
                                {cell.edited
                                  ? t("common.edited")
                                  : cell.fromCache
                                    ? "TM"
                                    : cell.latencyMs
                                      ? `${cell.latencyMs} ms`
                                      : ""}
                              </div>
                            ) : null}
                          </div>
                        </td>
                      );
                    })}

                    {/* Row Actions */}
                    <td className="sticky end-0 z-10 border-s border-[var(--hibi-border)]/60 bg-[var(--hibi-bg)] px-2 py-2 text-end">
                      <div className="inline-flex items-center gap-0.5">
                        <button
                          type="button"
                          title={t("common.retry")}
                          disabled={running}
                          onClick={() =>
                            void executeBatchRun({
                              onlyCells: targetLanguages.map((l) => ({
                                itemId: item.id,
                                langId: l.id,
                              })),
                              skipCompleted: false,
                            })
                          }
                          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--hibi-text)] disabled:opacity-40"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title={t("common.remove")}
                          disabled={running}
                          onClick={() => handleDeleteRow(item.id)}
                          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-danger)]/15 hover:text-[var(--hibi-danger)] disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}

                {filteredItems.length === 0 ? (
                  <tr>
                    <td
                      colSpan={targetLanguages.length + (hasKeys ? 4 : 3)}
                      className="px-4 py-10 text-center text-xs text-[var(--hibi-text-muted)]"
                    >
                      {t("batch.no_matching_rows")}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Bottom Service Dock (supports Native Translators + BYOK AI providers) */}
      <ServiceDockBar
        services={translators}
        activeServiceId={serviceId}
        onSelect={handleServiceSelect}
        onManageServices={() => openSettingsAt(2)}
      />

      {/* Import / Append Modal when a batch is already loaded */}
      <ModalDialog
        open={importModalOpen}
        onOpenChange={setImportModalOpen}
        title={t("batch.import_add_title")}
        className="w-[min(94vw,680px)]"
      >
        <BatchImportPanel
          hasExistingItems={items.length > 0}
          onImport={handleImport}
          onCancel={() => setImportModalOpen(false)}
        />
      </ModalDialog>
    </div>
  );
}
