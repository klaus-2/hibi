import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeftRight,
  ChevronDown,
  Download,
  FileText,
  FolderOpen,
  Languages,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Upload,
  X,
} from "lucide-react";
import {
  selectEnabledLanguages,
  selectOrderedTranslators,
  useHibiStore,
} from "@/store/useHibiStore";
import { invoke } from "@/lib/tauri";
import {
  computeDocumentMetrics,
  createSampleDocument,
  exportTranslatedDocument,
  formatFileSize,
  isSubtitleDocumentFormat,
  parseDocumentFile,
} from "@/lib/documents/documentService";
import {
  parsePageRangeSpec,
  summarizePdfPages,
} from "@/lib/documents/pdfPageUtils";
import {
  GLOSSARY_STORAGE_KEY,
  loadSavedGlossary,
  runDocumentTranslation,
} from "@/lib/documents/translationEngine";
import { translationMemoryStore } from "@/lib/documents/translationMemory";
import { resolveInitialOcrProviderId } from "@/lib/ocrWorkspace";
import { ServiceDockBar } from "@/components/services/ServiceDockBar";
import { GlossaryPopover } from "@/components/documents/GlossaryPopover";
import { TranslationMemoryPopover } from "@/components/documents/TranslationMemoryPopover";
import { DocumentSegmentRow } from "@/components/documents/DocumentSegmentRow";
import { DocumentCostEstimateBar } from "@/components/documents/DocumentCostEstimateBar";
import { SubtitleStudioBar } from "@/components/documents/SubtitleStudioBar";
import {
  estimateDocumentTranslationCost,
  type CustomCostRateOverride,
} from "@/lib/documents/costEstimator";
import {
  auditSubtitleCue,
  shiftAllSubtitleTimings,
  updateSubtitleCueSource,
  updateSubtitleCueTiming,
  type SubtitleBilingualOrder,
} from "@/lib/documents/subtitleEditorEngine";
import {
  hasCachedTranslation,
  lookupCachedTranslation,
  storeCachedTranslation,
  translationCache,
} from "@/lib/cache/translationCache";
import {
  PdfPageNavigator,
  PdfPagePreviewPane,
} from "@/components/documents/PdfPageNavigator";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { Select } from "@/components/ui/Select";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/lib/i18n/useI18n";
import { useVirtualList } from "@/lib/virtual/useVirtualList";
import { notifyFileDropConsumed } from "@/components/fileDrop/GlobalFileDropController";
import type {
  ConcurrencyLevel,
  ContextWindowSize,
  DocumentFormat,
  DocumentTranslationOptions,
  ExportFormat,
  GlossaryTerm,
  ParsedDocument,
  PdfExportLayoutMode,
} from "@/types/documents";
import { DEFAULT_DOCUMENT_OPTIONS } from "@/types/documents";
import type { ServiceMeta, TranslationOutput } from "@/types/hibi";

type SegmentFilter = "all" | "done" | "pending" | "edited" | "error";

const FORMAT_LABELS: Record<DocumentFormat, string> = {
  docx: "DOCX",
  pdf: "PDF",
  epub: "EPUB",
  ass: "ASS",
  ssa: "SSA",
  md: "MD",
  json: "JSON",
  po: "PO",
  yaml: "YAML",
  toml: "TOML",
  xlsx: "XLSX",
  txt: "TXT",
  srt: "SRT",
  vtt: "VTT",
};

interface SampleFormatItem {
  format: DocumentFormat;
  label: string;
  hintKey: string;
}

const SAMPLE_GROUPS: { groupKey: string; items: SampleFormatItem[] }[] = [
  {
    groupKey: "ui_documents.sample_group_docs",
    items: [
      { format: "epub", label: "EPUB", hintKey: "ui_documents.sample_epub_hint" },
      { format: "md", label: "MD", hintKey: "ui_documents.sample_md_hint" },
      { format: "docx", label: "DOCX", hintKey: "ui_documents.sample_docx_hint" },
      { format: "pdf", label: "PDF", hintKey: "ui_documents.sample_pdf_hint" },
      { format: "txt", label: "TXT", hintKey: "ui_documents.sample_txt_hint" },
    ],
  },
  {
    groupKey: "ui_documents.sample_group_subtitles",
    items: [
      { format: "ass", label: "ASS", hintKey: "ui_documents.sample_ass_hint" },
      { format: "srt", label: "SRT", hintKey: "ui_documents.sample_srt_hint" },
      { format: "vtt", label: "VTT", hintKey: "ui_documents.sample_vtt_hint" },
    ],
  },
  {
    groupKey: "ui_documents.sample_group_dev",
    items: [
      { format: "json", label: "JSON", hintKey: "ui_documents.sample_json_hint" },
      { format: "po", label: "PO", hintKey: "ui_documents.sample_po_hint" },
      { format: "yaml", label: "YAML", hintKey: "ui_documents.sample_yaml_hint" },
      { format: "toml", label: "TOML", hintKey: "ui_documents.sample_toml_hint" },
      { format: "xlsx", label: "XLSX", hintKey: "ui_documents.sample_xlsx_hint" },
    ],
  },
];

function triggerFileDownload(bytes: Uint8Array, fileName: string, mimeType: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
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

export function DocumentsView() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const openSettingsAt = useHibiStore((s) => s.openSettingsAt);
  const openOcrWorkspace = useHibiStore((s) => s.openOcrWorkspace);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const showToast = useHibiStore((s) => s.showToast);
  const pendingDroppedDocument = useHibiStore((s) => s.pendingDroppedDocument);
  const clearPendingDroppedDocument = useHibiStore((s) => s.clearPendingDroppedDocument);

  const translators = useMemo(() => selectOrderedTranslators(boot, options), [boot, options]);
  const fromLangs = useMemo(() => selectEnabledLanguages(boot, options, true), [boot, options]);
  const toLangs = useMemo(() => selectEnabledLanguages(boot, options, false), [boot, options]);

  const [fromLang, setFromLang] = useState<number>(options?.General?.LanguageFrom ?? 1);
  const [toLang, setToLang] = useState<number>(options?.General?.LanguageTo ?? 44);
  const [serviceId, setServiceId] = useState<number>(
    options?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? 1
  );

  const [docOptions, setDocOptions] = useState<DocumentTranslationOptions>(() => ({
    ...DEFAULT_DOCUMENT_OPTIONS,
    glossary: loadSavedGlossary(),
  }));

  const [doc, setDoc] = useState<ParsedDocument | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState<{ current: number; total: number } | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [lastExportName, setLastExportName] = useState<string | null>(null);

  const [filter, setFilter] = useState<SegmentFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [activePdfPage, setActivePdfPage] = useState<number | null>(null);
  const [pdfPageRangeInput, setPdfPageRangeInput] = useState("");
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false);
  const [ocrBusyPage, setOcrBusyPage] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [subtitleBilingualOrder, setSubtitleBilingualOrder] =
    useState<SubtitleBilingualOrder>("translation-first");
  const [onlySubtitleIssues, setOnlySubtitleIssues] = useState(false);
  const [customCostRatesByService, setCustomCostRatesByService] = useState<
    Record<number, CustomCostRateOverride>
  >({});
  const [cacheVersion, setCacheVersion] = useState(0);
  const [tmVersion, setTmVersion] = useState(0);

  const [runStats, setRunStats] = useState<{
    cacheHits: number;
    tmHits: number;
    apiCalls: number;
    elapsedMs: number;
  }>({ cacheHits: 0, tmHits: 0, apiCalls: 0, elapsedMs: 0 });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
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

  useEffect(() => {
    return translationCache.subscribe(() => {
      setCacheVersion((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    return translationMemoryStore.subscribe(() => {
      setTmVersion((v) => v + 1);
    });
  }, []);

  const activeService = useMemo(
    () => translators.find((s) => s.id === serviceId) ?? translators[0],
    [serviceId, translators]
  );

  const sourceLangCode = useMemo(() => {
    if (fromLang <= 1) return "auto";
    const found = boot?.languages.find((l) => l.id === fromLang);
    return found?.code || "auto";
  }, [boot?.languages, fromLang]);

  const targetLangCode = useMemo(() => {
    const found = boot?.languages.find((l) => l.id === toLang);
    return found?.code || "pt";
  }, [boot?.languages, toLang]);

  const metrics = useMemo(
    () => computeDocumentMetrics(doc, runStats),
    [doc, runStats]
  );

  const progressPercent = useMemo(() => {
    if (!doc || metrics.translatableSegments === 0) return 0;
    const completed = metrics.translatedSegments + metrics.errorSegments;
    return Math.min(100, Math.round((completed / metrics.translatableSegments) * 100));
  }, [doc, metrics.errorSegments, metrics.translatableSegments, metrics.translatedSegments]);

  const updateGlossary = useCallback((nextGlossary: GlossaryTerm[]) => {
    setDocOptions((prev) => ({ ...prev, glossary: nextGlossary }));
    try {
      window.localStorage.setItem(GLOSSARY_STORAGE_KEY, JSON.stringify(nextGlossary));
    } catch {
      // Storage unavailable
    }
  }, []);

  const loadBytesAsDocument = useCallback(
    async (fileName: string, bytes: Uint8Array) => {
      abortRef.current?.abort();
      setRunning(false);
      setPaused(false);
      pausedRef.current = false;
      setParseError(null);
      setParseProgress(null);
      setLastExportName(null);
      setFilter("all");
      setSearchQuery("");
      setActivePdfPage(null);
      setPdfPageRangeInput("");
      setPdfPreviewOpen(false);
      setOnlySubtitleIssues(false);
      setRunStats({ cacheHits: 0, tmHits: 0, apiCalls: 0, elapsedMs: 0 });
      setParsing(true);

      try {
        const parsed = await parseDocumentFile(fileName, bytes, {
          onPageProgress: (current, total) => {
            if (total > 1) {
              setParseProgress({ current, total });
            }
          },
        });
        setDoc(parsed);
        showToast(
          t("ui_documents.documento_carregado", { fileName: parsed.fileName }),
          t("ui_documents.segmento_s_prontos_para_traducao", { v1: parsed.segments.length }),
          "success"
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setParseError(msg);
        showToast(t("ui_documents.erro_ao_ler_documento"), msg, "error");
      } finally {
        setParsing(false);
        setParseProgress(null);
      }
    },
    [showToast, t]
  );

  // Pre-scan pending segments against persistent Translation Memory so fuzzy (80–99%) & exact (100%)
  // suggestions appear live when a document is opened or when TM / target language changes.
  useEffect(() => {
    if (!doc || docOptions.useTranslationMemory === false || running) return;
    void tmVersion;
    let changed = false;
    const nextSegments = doc.segments.map((seg) => {
      if (seg.tmMatch?.applied) return seg;
      const match = translationMemoryStore.findBestMatch(
        seg.sourceText,
        sourceLangCode,
        targetLangCode,
        80
      );
      if (!match) {
        if (seg.tmMatch) {
          changed = true;
          return { ...seg, tmMatch: undefined };
        }
        return seg;
      }
      if (
        seg.tmMatch?.entryId === match.entryId &&
        seg.tmMatch?.score === match.score &&
        seg.tmMatch?.matchedTarget === match.matchedTarget
      ) {
        return seg;
      }
      changed = true;
      return { ...seg, tmMatch: match };
    });
    if (changed) {
      setDoc((prev) => (prev && prev.id === doc.id ? { ...prev, segments: nextSegments } : prev));
    }
  }, [doc, docOptions.useTranslationMemory, running, sourceLangCode, targetLangCode, tmVersion]);

  const handleFilePicked = useCallback(
    async (file: File) => {
      const buf = await file.arrayBuffer();
      await loadBytesAsDocument(file.name, new Uint8Array(buf));
    },
    [loadBytesAsDocument]
  );

  useEffect(() => {
    if (!pendingDroppedDocument) return;
    const { file } = pendingDroppedDocument;
    clearPendingDroppedDocument();
    void handleFilePicked(file);
  }, [clearPendingDroppedDocument, handleFilePicked, pendingDroppedDocument]);

  const handleLoadSample = useCallback(
    async (format: DocumentFormat) => {
      setParsing(true);
      setParseError(null);
      try {
        const sample = await createSampleDocument(format);
        await loadBytesAsDocument(sample.fileName, sample.bytes);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setParseError(msg);
        setParsing(false);
      }
    },
    [loadBytesAsDocument]
  );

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

  const cancelTranslation = useCallback(() => {
    abortRef.current?.abort();
    pausedRef.current = false;
    setPaused(false);
    const resolvers = resumeResolversRef.current.splice(0);
    for (const resolve of resolvers) resolve();
    setRunning(false);
    setDoc((prev) =>
      prev
        ? {
            ...prev,
            segments: prev.segments.map((s) =>
              s.status === "translating" ? { ...s, status: "pending" } : s
            ),
          }
        : null
    );
    showToast(t("ui_documents.traducao_interrompida"), t("ui_documents.o_progresso_ja_traduzido_foi_preservado"), "info");
  }, [showToast]);

  const executeTranslationRun = useCallback(
    async (onlySegmentIds?: Set<string>) => {
      if (!doc || doc.segments.length === 0) return;

      const controller = new AbortController();
      abortRef.current = controller;
      pausedRef.current = false;
      setPaused(false);
      setRunning(true);

      const startedAt = performance.now();

      const isSingleSegmentForceRetry = Boolean(onlySegmentIds && onlySegmentIds.size === 1);

      const translateOne = async (
        text: string,
        callContext?: { contextWindow?: { source: string; target: string }[] }
      ): Promise<string> => {
        const res = await invoke<TranslationOutput>("translate_text", {
          serviceId,
          text,
          fromLang,
          toLang,
          ...(isSingleSegmentForceRetry ? { bypassCache: true } : {}),
          ...(callContext?.contextWindow && callContext.contextWindow.length > 0
            ? { contextWindow: callContext.contextWindow, bypassCache: true }
            : {}),
        });
        if (res.error && !res.translation) {
          throw new Error(res.error);
        }
        return res.translation || "";
      };

      try {
        const summary = await runDocumentTranslation({
          segments: doc.segments,
          options: docOptions,
          isAiEngine: Boolean(activeService?.is_ai),
          translate: translateOne,
          signal: controller.signal,
          waitIfPaused,
          onlySegmentIds,
          lookupTranslationMemory: (text) => {
            const match = translationMemoryStore.findBestMatch(
              text,
              sourceLangCode,
              targetLangCode,
              80
            );
            if (match && match.score >= (docOptions.tmAutoApplyThreshold ?? 100)) {
              translationMemoryStore.recordReuse(match.entryId);
            }
            return match;
          },
          storeTranslationMemory: (srcText, tgtText) => {
            translationMemoryStore.upsert({
              sourceLang: sourceLangCode,
              targetLang: targetLangCode,
              sourceText: srcText,
              targetText: tgtText,
              originDoc: doc.fileName,
            });
          },
          lookupExternalCache: (text) => {
            const hit = lookupCachedTranslation({
              serviceId,
              fromLang,
              toLang,
              text,
            });
            return hit?.translation ?? null;
          },
          storeExternalCache: (text, translated) => {
            storeCachedTranslation(
              {
                serviceId,
                fromLang,
                toLang,
                text,
              },
              {
                service_id: serviceId,
                service_name: activeService?.name ?? "",
                translation: translated,
                source_language: fromLang,
                target_language: toLang,
                data: "",
                service_link: "",
                error: null,
              }
            );
          },
          onSegmentUpdate: (segmentId, patch) => {
            setDoc((prev) => {
              if (!prev) return null;
              return {
                ...prev,
                segments: prev.segments.map((seg) =>
                  seg.id === segmentId
                    ? {
                        ...seg,
                        status: patch.status,
                        translatedText:
                          patch.status === "translating" ? seg.translatedText : patch.translatedText,
                        error: patch.error,
                        skipReason: patch.skipReason,
                        tmMatch: patch.tmMatch !== undefined ? patch.tmMatch : seg.tmMatch,
                        edited: patch.status === "done" ? false : seg.edited,
                      }
                    : seg
                ),
              };
            });
          },
          onStatsUpdate: ({ cacheHits, tmHits, apiCalls }) => {
            setRunStats({
              cacheHits,
              tmHits,
              apiCalls,
              elapsedMs: Math.round(performance.now() - startedAt),
            });
          },
        });

        setRunStats((prev) => ({
          ...prev,
          cacheHits: summary.cacheHits,
          tmHits: summary.tmHits,
          apiCalls: summary.apiCalls,
          elapsedMs: Math.round(performance.now() - startedAt),
        }));

        if (!summary.aborted) {
          if (summary.errors > 0) {
            showToast(
              t("ui_documents.traducao_concluida_com_erro_s", { errors: summary.errors }),
              t("ui_documents.use_o_botao_re_traduzir_erros_para_tentar_"),
              "info"
            );
          } else {
            showToast(
              t("ui_documents.documento_traduzido_com_sucesso"),
              t("ui_documents.segmento_s_prontos_para_revisao_e_exportac", { translated: summary.translated }),
              "success"
            );
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          showToast(
            t("ui_documents.falha_ao_traduzir_documento"),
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
    [
      activeService?.is_ai,
      activeService?.name,
      doc,
      docOptions,
      fromLang,
      serviceId,
      showToast,
      sourceLangCode,
      t,
      targetLangCode,
      toLang,
      waitIfPaused,
    ]
  );

  const handleEditSegment = useCallback((segmentId: string, nextValue: string) => {
    setDoc((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        segments: prev.segments.map((seg) =>
          seg.id === segmentId
            ? {
                ...seg,
                translatedText: nextValue,
                edited: true,
                status: nextValue.trim() ? "done" : "pending",
                error: null,
              }
            : seg
        ),
      };
    });
  }, []);

  const handleApplyTmMatch = useCallback(
    (segmentId: string, targetText: string, entryId: string) => {
      if (!targetText.trim()) return;
      if (entryId) {
        translationMemoryStore.recordReuse(entryId);
      }
      setDoc((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          segments: prev.segments.map((seg) =>
            seg.id === segmentId
              ? {
                  ...seg,
                  translatedText: targetText,
                  status: "done",
                  edited: true,
                  error: null,
                  tmMatch: seg.tmMatch ? { ...seg.tmMatch, applied: true } : undefined,
                }
              : seg
          ),
        };
      });
    },
    []
  );

  const handleCommitSegmentToTm = useCallback(
    (segmentId: string) => {
      if (!doc || docOptions.useTranslationMemory === false) return;
      const seg = doc.segments.find((s) => s.id === segmentId);
      if (!seg || !seg.sourceText.trim() || !seg.translatedText.trim()) return;
      translationMemoryStore.upsert({
        sourceLang: sourceLangCode,
        targetLang: targetLangCode,
        sourceText: seg.sourceText,
        targetText: seg.translatedText,
        originDoc: doc.fileName,
      });
    },
    [doc, docOptions.useTranslationMemory, sourceLangCode, targetLangCode]
  );

  const handleEditSegmentSource = useCallback((segmentId: string, nextSource: string) => {
    setDoc((prev) => (prev ? updateSubtitleCueSource(prev, segmentId, nextSource) : null));
  }, []);

  const handleEditSegmentTiming = useCallback(
    (segmentId: string, nextStartMs: number, nextEndMs: number) => {
      setDoc((prev) =>
        prev ? updateSubtitleCueTiming(prev, segmentId, nextStartMs, nextEndMs) : null
      );
    },
    []
  );

  const handleShiftSubtitleTimings = useCallback(
    (deltaMs: number) => {
      setDoc((prev) => (prev ? shiftAllSubtitleTimings(prev, deltaMs) : null));
      showToast(
        t("subtitle_editor.shifted_toast", {
          delta: `${deltaMs > 0 ? "+" : ""}${(deltaMs / 1000).toFixed(1)}s`,
        }),
        undefined,
        "info"
      );
    },
    [showToast, t]
  );

  const handleRetranslateSegment = useCallback(
    (segmentId: string) => {
      void executeTranslationRun(new Set([segmentId]));
    },
    [executeTranslationRun]
  );

  const handleRetryErrors = useCallback(() => {
    if (!doc) return;
    const failed = new Set(doc.segments.filter((s) => s.status === "error").map((s) => s.id));
    if (failed.size > 0) {
      void executeTranslationRun(failed);
    }
  }, [doc, executeTranslationRun]);

  const handleCopyText = useCallback(
    (text: string) => {
      void invoke("set_clipboard", { text }).catch(() => {});
      showToast(t("ui_documents.segmento_copiado"), undefined, "success");
    },
    [showToast]
  );

  const pdfPageSummaries = useMemo(
    () => (doc?.format === "pdf" ? summarizePdfPages(doc) : []),
    [doc]
  );

  const pdfPageRange = useMemo(() => {
    if (!doc || doc.format !== "pdf") {
      return { pages: [] as number[], error: null as string | null };
    }
    return parsePageRangeSpec(pdfPageRangeInput, doc.pageCount ?? 0);
  }, [doc, pdfPageRangeInput]);

  const activePdfRangeSubset = useMemo(() => {
    if (!doc || doc.format !== "pdf") return null;
    const total = doc.pageCount ?? 0;
    if (
      pdfPageRangeInput.trim().length > 0 &&
      !pdfPageRange.error &&
      pdfPageRange.pages.length > 0 &&
      pdfPageRange.pages.length < total
    ) {
      return pdfPageRange.pages;
    }
    return null;
  }, [doc, pdfPageRange.error, pdfPageRange.pages, pdfPageRangeInput]);

  const handleSendPdfPageToOcr = useCallback(
    async (pageNumber: number) => {
      if (!doc || doc.format !== "pdf" || !doc.pdfMeta?.rawBytes) return;
      setOcrBusyPage(pageNumber);
      try {
        const { renderPdfPageToDataUrl } = await import("@/lib/documents/pdfFormat");
        const rendered = await renderPdfPageToDataUrl(doc.pdfMeta.rawBytes, pageNumber, {
          scale: 1.75,
        });
        const ocrLangId = options?.Ocr?.OcrLanguage ?? 17;
        const providerId = resolveInitialOcrProviderId(options);
        openOcrWorkspace({
          id: `pdf-ocr-p${pageNumber}-${Date.now()}`,
          imageDataUrl: rendered.dataUrl,
          mimeType: "image/png",
          imageWidth: rendered.width,
          imageHeight: rendered.height,
          ocrLangId,
          providerId,
          sourceKind: "upload",
          fileName: `${doc.fileName.replace(/\.pdf$/i, "")}_p${pageNumber}.png`,
          initialResult: null,
        });
      } catch (err) {
        showToast(
          t("ui_documents.erro_ao_ler_documento"),
          err instanceof Error ? err.message : String(err),
          "error"
        );
      } finally {
        setOcrBusyPage(null);
      }
    },
    [doc, openOcrWorkspace, options, showToast, t]
  );

  const handleExport = useCallback(
    async (format: ExportFormat, bilingualOverride?: boolean) => {
      if (!doc) return;
      const bilingual = bilingualOverride ?? docOptions.bilingual;
      setExporting(true);
      setExportMenuOpen(false);
      try {
        const result = await exportTranslatedDocument(doc, format, bilingual, targetLangCode, {
          pdfLayoutMode: docOptions.pdfLayoutMode ?? "preserve-layout",
          pageNumbers: format === "pdf" && activePdfRangeSubset ? activePdfRangeSubset : undefined,
          subtitleBilingualOrder,
        });
        triggerFileDownload(result.bytes, result.fileName, result.mimeType);
        setLastExportName(result.fileName);
        if (result.warnings.length > 0) {
          showToast(t("ui_documents.exportado", { fileName: result.fileName }), result.warnings[0], "info");
        } else {
          showToast(
            t("ui_documents.exportado", { fileName: result.fileName }),
            t("ui_documents.pronto_para_uso", { v1: formatFileSize(result.bytes.byteLength) }),
            "success"
          );
        }
      } catch (err) {
        showToast(
          t("ui_documents.falha_ao_exportar_documento"),
          err instanceof Error ? err.message : String(err),
          "error"
        );
      } finally {
        setExporting(false);
      }
    },
    [
      activePdfRangeSubset,
      doc,
      docOptions.bilingual,
      docOptions.pdfLayoutMode,
      showToast,
      subtitleBilingualOrder,
      t,
      targetLangCode,
    ]
  );

  const selectEngine = useCallback(
    (svc: ServiceMeta) => {
      setServiceId(svc.id);
      if (options) {
        void saveOptions({
          ...options,
          General: { ...options.General, ActiveServices: [svc.id] },
        }).catch(() => {});
      }
    },
    [options, saveOptions]
  );

  const swapLanguages = useCallback(() => {
    if (fromLang <= 1) return;
    const prevFrom = fromLang;
    const prevTo = toLang;
    setFromLang(prevTo);
    setToLang(prevFrom);
  }, [fromLang, toLang]);

  const scopedPdfSegmentIds = useMemo(() => {
    if (!doc || !activePdfRangeSubset) return undefined;
    const pageSet = new Set<number>(activePdfRangeSubset);
    return new Set(
      doc.segments
        .filter((s) => s.pageNumber !== undefined && pageSet.has(s.pageNumber))
        .map((s) => s.id)
    );
  }, [activePdfRangeSubset, doc]);

  const activeCustomCostRate = customCostRatesByService[serviceId] ?? null;

  const handleChangeCustomCostRate = useCallback(
    (next: CustomCostRateOverride | null) => {
      setCustomCostRatesByService((prev) => {
        if (!next) {
          if (!(serviceId in prev)) return prev;
          const copy = { ...prev };
          delete copy[serviceId];
          return copy;
        }
        return { ...prev, [serviceId]: next };
      });
    },
    [serviceId]
  );

  const costEstimate = useMemo(() => {
    void cacheVersion;
    return estimateDocumentTranslationCost({
      doc,
      service: activeService,
      options: docOptions,
      targetLangCode,
      scopedSegmentIds: scopedPdfSegmentIds,
      isTextCached: (text) =>
        hasCachedTranslation({
          serviceId,
          fromLang,
          toLang,
          text,
        }),
      customRate: activeCustomCostRate,
    });
  }, [
    activeCustomCostRate,
    activeService,
    cacheVersion,
    doc,
    docOptions,
    fromLang,
    scopedPdfSegmentIds,
    serviceId,
    targetLangCode,
    toLang,
  ]);

  const filteredSegments = useMemo(() => {
    if (!doc) return [];
    const q = searchQuery.trim().toLowerCase();
    const rangeSet = activePdfRangeSubset ? new Set<number>(activePdfRangeSubset) : null;
    return doc.segments.filter((seg) => {
      if (doc.format === "pdf") {
        if (activePdfPage !== null && seg.pageNumber !== activePdfPage) return false;
        if (activePdfPage === null && rangeSet && seg.pageNumber !== undefined && !rangeSet.has(seg.pageNumber)) {
          return false;
        }
      }
      if (onlySubtitleIssues && seg.subtitleMeta) {
        const audit = auditSubtitleCue(
          seg.translatedText.trim() ? seg.translatedText : seg.sourceText,
          seg.subtitleMeta.startMs,
          seg.subtitleMeta.endMs
        );
        if (audit.issues.length === 0) return false;
      }
      if (filter === "done" && seg.status !== "done") return false;
      if (filter === "pending" && seg.status !== "pending" && seg.status !== "translating") {
        return false;
      }
      if (filter === "edited" && !seg.edited) return false;
      if (filter === "error" && seg.status !== "error") return false;
      if (q) {
        return (
          seg.sourceText.toLowerCase().includes(q) ||
          seg.translatedText.toLowerCase().includes(q) ||
          seg.contextLabel.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [activePdfPage, activePdfRangeSubset, doc, filter, onlySubtitleIssues, searchQuery]);

  const filteredSegmentsRef = useRef(filteredSegments);
  filteredSegmentsRef.current = filteredSegments;

  const getSegmentKey = useCallback((idx: number) => {
    return filteredSegmentsRef.current[idx]?.id ?? `seg-${idx}`;
  }, []);

  const estimateSegmentHeight = useCallback((idx: number) => {
    const seg = filteredSegmentsRef.current[idx];
    if (!seg) return 124;
    const lines = Math.min(
      8,
      Math.max(2, seg.sourceText.split("\n").length + (seg.sourceText.length > 90 ? 1 : 0))
    );
    const hasTmBanner = Boolean(seg.tmMatch && !seg.tmMatch.applied && seg.tmMatch.score >= 80);
    return 66 + lines * 22 + (hasTmBanner ? 44 : 0);
  }, []);

  const segmentsResetKey = `${doc?.id ?? "none"}|${filter}|${searchQuery}|${activePdfPage ?? "all"}|${pdfPageRangeInput}|${onlySubtitleIssues ? "1" : "0"}`;

  const segmentsVirtual = useVirtualList({
    count: filteredSegments.length,
    getItemKey: getSegmentKey,
    estimateSize: estimateSegmentHeight,
    overscan: 6,
    resetScrollKey: segmentsResetKey,
  });

  const handleFocusNextSegment = useCallback(
    (virtualIdx: number) => {
      const nextSeg = filteredSegmentsRef.current[virtualIdx + 1];
      if (!nextSeg) return;
      segmentsVirtual.scrollToIndex(virtualIdx + 1, "auto");
      window.requestAnimationFrame(() => {
        const escapedId =
          typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(nextSeg.id)
            : nextSeg.id.replace(/"/g, '\\"');
        const nextArea = document.querySelector<HTMLTextAreaElement>(
          `[data-segment-id="${escapedId}"] textarea[data-translation-input]`
        );
        if (nextArea) {
          nextArea.focus();
          nextArea.select();
        }
      });
    },
    [segmentsVirtual.scrollToIndex]
  );

  const visibleSegments = useMemo(
    () =>
      segmentsVirtual.renderedCount > 0
        ? filteredSegments.slice(segmentsVirtual.startIndex, segmentsVirtual.endIndex + 1)
        : [],
    [filteredSegments, segmentsVirtual.endIndex, segmentsVirtual.renderedCount, segmentsVirtual.startIndex]
  );

  const hasUntranslated = useMemo(() => {
    if (!doc) return false;
    const scope = scopedPdfSegmentIds
      ? doc.segments.filter((s) => scopedPdfSegmentIds.has(s.id))
      : doc.segments;
    return scope.some((s) => s.status === "pending" || s.status === "error");
  }, [doc, scopedPdfSegmentIds]);

  const hasAnyTranslated = metrics.translatedSegments > 0;

  return (
    <div className="@container flex h-full flex-col px-2.5 pt-2.5 pb-2.5 @[520px]:px-5 @[520px]:pt-3.5 @[520px]:pb-3">
      {/* Hidden native file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".docx,.pdf,.epub,.ass,.ssa,.md,.markdown,.json,.po,.pot,.yaml,.yml,.toml,.xlsx,.txt,.srt,.vtt"
        aria-label={t("ui_documents.selecionar_arquivo_de_documento")}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFilePicked(file);
          e.currentTarget.value = "";
        }}
      />

      {/* Top Control Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
        {/* Language Pair Strip */}
        <div className="flex min-w-[230px] flex-1 items-center gap-1.5">
          <Select
            aria-label={t("translate.source_lang_aria")}
            value={String(fromLang)}
            onValueChange={(v) => setFromLang(Number(v))}
            options={fromLangs.map((l) => ({ value: String(l.id), label: l.name }))}
            className="min-w-0 flex-1 @[520px]:max-w-[170px]"
          />

          <button
            type="button"
            disabled={fromLang <= 1}
            onClick={swapLanguages}
            title={t("translate.swap_languages")}
            aria-label={t("translate.swap_languages")}
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent-pill-border)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>

          <Select
            aria-label={t("translate.target_lang_aria")}
            value={String(toLang)}
            onValueChange={(v) => setToLang(Number(v))}
            options={toLangs.map((l) => ({ value: String(l.id), label: l.name }))}
            className="min-w-0 flex-1 @[520px]:max-w-[170px]"
          />
        </div>

        {/* Right Controls: Translation Memory, Glossary, Pipeline Options & Single Primary CTA */}
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <TranslationMemoryPopover
            enabled={docOptions.useTranslationMemory !== false}
            autoApplyThreshold={docOptions.tmAutoApplyThreshold ?? 100}
            sourceLangCode={sourceLangCode}
            targetLangCode={targetLangCode}
            onToggleEnabled={(v) =>
              setDocOptions((p) => ({ ...p, useTranslationMemory: v }))
            }
            onChangeThreshold={(v) =>
              setDocOptions((p) => ({ ...p, tmAutoApplyThreshold: v }))
            }
            onNotify={showToast}
          />

          <GlossaryPopover terms={docOptions.glossary} onChange={updateGlossary} />

          <Popover
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            align="end"
            className="w-80 p-3.5"
            trigger={
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("ui_documents.opcoes_de_traducao_de_documentos")}
                title={t("ui_documents.opcoes_do_motor_de_documentos")}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span className="hidden @[560px]:inline">{t("ui_documents.opcoes")}</span>
              </Button>
            }
          >
            <div className="space-y-3">
              <div className="text-xs font-semibold text-[var(--hibi-text)]">
                {t("ui_documents.otimizacao_formatacao")} </div>

              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-medium text-[var(--hibi-text)]">{t("ui_documents.exportacao_bilingue")}</div>
                  <div className="text-[11px] text-[var(--hibi-text-muted)]">
                    {t("ui_documents.inclui_original_traducao_no_arquivo_final")} </div>
                </div>
                <Switch
                  checked={docOptions.bilingual}
                  onCheckedChange={(v) => setDocOptions((p) => ({ ...p, bilingual: v }))}
                  aria-label={t("ui_documents.ativar_exportacao_bilingue")}
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-medium text-[var(--hibi-text)]">{t("ui_documents.preservar_tags_inline")}</div>
                  <div className="text-[11px] text-[var(--hibi-text-muted)]">
                    {t("ui_documents.protege_i_b")} {"{\\an8}"} {t("ui_documents.e_v_em_srt_vtt")} </div>
                </div>
                <Switch
                  checked={docOptions.preserveInlineTags}
                  onCheckedChange={(v) => setDocOptions((p) => ({ ...p, preserveInlineTags: v }))}
                  aria-label={t("ui_documents.preservar_tags_inline")}
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-medium text-[var(--hibi-text)]">{t("ui_documents.pular_urls_e_numeros")}</div>
                  <div className="text-[11px] text-[var(--hibi-text-muted)]">
                    {t("ui_documents.economiza_tokens_ignorando_links_e_digitos")} </div>
                </div>
                <Switch
                  checked={docOptions.skipCodeAndUrls}
                  onCheckedChange={(v) => setDocOptions((p) => ({ ...p, skipCodeAndUrls: v }))}
                  aria-label={t("ui_documents.pular_urls_e_numeros")}
                />
              </label>

              <div className="space-y-1.5 border-t border-[var(--hibi-border)] pt-2.5">
                <div>
                  <div className="text-[11px] font-medium text-[var(--hibi-text)]">
                    {t("ui_documents.reconstrucao_pdf_unicode")} </div>
                  <div className="text-[10px] text-[var(--hibi-text-muted)]">
                    {t("ui_documents.preserva_graficos_caixas_do_pdf_original_c")} </div>
                </div>
                <SegmentedControl
                  aria-label={t("ui_documents.modo_de_reconstrucao_pdf")}
                  value={docOptions.pdfLayoutMode ?? "preserve-layout"}
                  onValueChange={(v) =>
                    setDocOptions((p) => ({
                      ...p,
                      pdfLayoutMode: v as PdfExportLayoutMode,
                    }))
                  }
                  options={[
                    { value: "preserve-layout", label: t("ui_documents.layout_original") },
                    { value: "reflow", label: t("ui_documents.refluxo_a4") },
                  ]}
                  className="w-full justify-between"
                />
              </div>

              <div className="space-y-1.5 border-t border-[var(--hibi-border)] pt-2.5">
                <div>
                  <div className="text-[11px] font-medium text-[var(--hibi-text)]">
                    {t("ui_documents.context_window_title")}
                  </div>
                  <div className="text-[10px] text-[var(--hibi-text-muted)]">
                    {t("ui_documents.context_window_desc")}
                  </div>
                </div>
                <SegmentedControl
                  aria-label={t("ui_documents.context_window_aria")}
                  value={String(docOptions.contextWindowSize ?? 3)}
                  onValueChange={(v) =>
                    setDocOptions((p) => ({
                      ...p,
                      contextWindowSize: Number(v) as ContextWindowSize,
                    }))
                  }
                  options={[
                    { value: "0", label: t("ui_documents.context_window_off") },
                    { value: "2", label: t("ui_documents.context_window_sentences", { count: 2 }) },
                    { value: "3", label: t("ui_documents.context_window_sentences", { count: 3 }) },
                  ]}
                  className="w-full justify-between"
                />
              </div>

              <div className="space-y-1.5 border-t border-[var(--hibi-border)] pt-2.5">
                <div className="text-[11px] font-medium text-[var(--hibi-text)]">
                  {t("ui_documents.lotes_paralelos_concorrencia")} </div>
                <SegmentedControl
                  aria-label={t("ui_documents.nivel_de_paralelismo")}
                  value={String(docOptions.concurrency)}
                  onValueChange={(v) =>
                    setDocOptions((p) => ({
                      ...p,
                      concurrency: Number(v) as ConcurrencyLevel,
                    }))
                  }
                  options={[
                    { value: "1", label: "1x" },
                    { value: "2", label: "2x" },
                    { value: "3", label: "3x" },
                    { value: "4", label: "4x" },
                  ]}
                  className="w-full justify-between"
                />
              </div>
            </div>
          </Popover>

          {/* Primary Action */}
          {running ? (
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="secondary" onClick={togglePause}>
                {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                <span>{paused ? t("common.resume") : t("common.pause")}</span>
              </Button>
              <Button size="sm" variant="ghost" onClick={cancelTranslation} aria-label={t("common.stop")}>
                <Square className="h-3 w-3" />
                <span>{t("common.stop")}</span>
              </Button>
            </div>
          ) : doc ? (
            hasUntranslated ? (
              <Button
                size="sm"
                variant="primary"
                disabled={doc.segments.length === 0 || Boolean(pdfPageRange.error)}
                onClick={() => void executeTranslationRun(scopedPdfSegmentIds)}
                className="rounded-full px-4"
              >
                <Languages className="h-3.5 w-3.5" />
                <span>
                  {activePdfRangeSubset
                    ? t("ui_documents.pdf_translate_selected_pages", {
                        count: activePdfRangeSubset.length,
                      })
                    : t("documents.translate_doc")}
                </span>
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                disabled={exporting || Boolean(pdfPageRange.error)}
                onClick={() => void handleExport(doc.format)}
                className="rounded-full px-4"
              >
                {exporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>{t("common.export")} {FORMAT_LABELS[doc.format]}</span>
              </Button>
            )
          ) : (
            <Button
              size="sm"
              variant="primary"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-full px-4"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>{t("documents.upload_action")}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Main Unified Document Workspace Surface */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        {running || parsing ? (
          <div className="h-0.5 w-full shrink-0 overflow-hidden bg-[var(--hibi-input-bg)]">
            <div
              className="h-full bg-[var(--hibi-accent)] transition-all duration-200"
              style={{
                width: `${
                  parsing
                    ? parseProgress
                      ? Math.max(8, Math.round((parseProgress.current / parseProgress.total) * 100))
                      : 35
                    : Math.max(6, progressPercent)
                }%`,
              }}
            />
          </div>
        ) : null}

        {!doc ? (
          /* Empty / Upload Dropzone State */
          <div className="hibi-scroll flex min-h-0 flex-1 flex-col items-center justify-center p-5 sm:p-8">
            <div className="w-full max-w-3xl space-y-6">
              <div className="space-y-1.5 text-center">
                <h1 className="text-lg font-semibold tracking-tight text-[var(--hibi-text)] sm:text-xl">
                  {t("documents.title")}
                </h1>
                <p className="mx-auto max-w-xl text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                  {t("documents.subtitle")}
                </p>
              </div>

              {parseError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <div className="min-w-0 flex-1">{parseError}</div>
                  <button
                    type="button"
                    onClick={() => setParseError(null)}
                    aria-label={t("common.close")}
                    className="cursor-pointer opacity-70 hover:opacity-100"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : null}

              {/* Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  notifyFileDropConsumed();
                  setDragActive(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleFilePicked(file);
                }}
                className={`flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed px-6 py-10 text-center transition-colors ${
                  dragActive
                    ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent-pill-bg)]"
                    : "border-[var(--hibi-border-strong)] bg-[var(--hibi-input-bg)]/45 hover:border-[var(--hibi-accent-pill-border)]"
                }`}
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-accent-text)]">
                  {parsing ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <Upload className="h-5 w-5" />
                  )}
                </div>

                <div className="space-y-1">
                  <p className="text-sm font-medium text-[var(--hibi-text)]">
                    {parsing
                      ? parseProgress
                        ? t("ui_documents.pdf_parsing_page", {
                            current: parseProgress.current,
                            total: parseProgress.total,
                          })
                        : t("common.loading")
                      : t("documents.dropzone_title")}
                  </p>
                  <p className="text-xs text-[var(--hibi-text-muted)]">
                    {t("ui_documents.docx_pdf_txt_srt_vtt_25_mb")} </p>
                </div>

                <Button
                  size="sm"
                  variant="secondary"
                  disabled={parsing}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-1"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>{t("documents.upload_action")}</span>
                </Button>
              </div>

              {/* Quick Sample Document Loaders grouped cleanly by category */}
              <div className="space-y-3 border-t border-[var(--hibi-border)] pt-5">
                <div className="flex items-center justify-between text-xs text-[var(--hibi-text-muted)]">
                  <span>{t("batch.samples_hint")}</span>
                </div>
                <div className="space-y-3">
                  {SAMPLE_GROUPS.map((group) => (
                    <div key={group.groupKey} className="space-y-1.5">
                      <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                        {t(group.groupKey)}
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-5">
                        {group.items.map((sample) => (
                          <button
                            key={sample.format}
                            type="button"
                            disabled={parsing}
                            data-testid={`sample-doc-${sample.format}`}
                            onClick={() => void handleLoadSample(sample.format)}
                            className="flex cursor-pointer flex-col items-start gap-0.5 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/40 px-2.5 py-2 text-start transition-colors hover:border-[var(--hibi-accent-pill-border)] hover:bg-[var(--hibi-elevated)] disabled:opacity-50"
                          >
                            <span className="font-mono text-xs font-semibold text-[var(--hibi-text)]">
                              .{sample.label.toLowerCase()}
                            </span>
                            <span className="line-clamp-2 text-[10.5px] leading-snug text-[var(--hibi-text-muted)]">
                              {t(sample.hintKey)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* Loaded / Review / Live Translation Workspace */
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Document Summary Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)]/60 px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-accent-text)]">
                  <FileText className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                    {doc.fileName}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                    <span className="font-mono font-medium text-[var(--hibi-text)]">
                      {FORMAT_LABELS[doc.format]}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatFileSize(doc.fileSize)}</span>
                    {doc.pageCount ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {doc.pageCount} {doc.pageCount === 1 ? t("ui_documents.pagina") : t("ui_documents.paginas")}
                        </span>
                      </>
                    ) : null}
                    <span aria-hidden="true">·</span>
                    <span>
                      {metrics.translatedSegments}/{metrics.translatableSegments} {t("ui_documents.segmentos")}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{metrics.totalWords} {t("ui_documents.palavras")}</span>
                    {metrics.cacheHits > 0 ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-emerald-400">
                          {metrics.cacheHits} {t("ui_documents.reaproveitado_s_do_cache")}
                        </span>
                      </>
                    ) : null}
                    {metrics.tmHits && metrics.tmHits > 0 ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[var(--hibi-accent-text)]">
                          {t("ui_documents.tm_reused_summary", { count: metrics.tmHits })}
                        </span>
                      </>
                    ) : null}
                    {lastExportName ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[var(--hibi-accent-text)]">
                          {t("ui_documents.salvo")} {lastExportName}
                        </span>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {metrics.errorSegments > 0 && !running ? (
                  <Button size="sm" variant="secondary" onClick={handleRetryErrors}>
                    <RefreshCw className="h-3 w-3" />
                    <span>{t("batch.retry_errors", { count: metrics.errorSegments })}</span>
                  </Button>
                ) : null}

                {hasAnyTranslated ? (
                  <Popover
                    open={exportMenuOpen}
                    onOpenChange={setExportMenuOpen}
                    align="end"
                    className="w-60 p-1.5"
                    trigger={
                      <Button
                        size="sm"
                        variant={hasUntranslated ? "secondary" : "ghost"}
                        disabled={exporting}
                        aria-label={t("common.export")}
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>{t("common.export")}</span>
                        <ChevronDown className="h-3 w-3 opacity-70" />
                      </Button>
                    }
                  >
                    <div className="space-y-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => void handleExport(doc.format, false)}
                        className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-start text-[var(--hibi-text)] hover:bg-[var(--hibi-elevated)]"
                      >
                        <span>{FORMAT_LABELS[doc.format]}</span>
                        <span className="font-mono text-[10px] text-[var(--hibi-text-muted)]">
                          .{doc.format}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExport(doc.format, true)}
                        className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-start text-[var(--hibi-text)] hover:bg-[var(--hibi-elevated)]"
                      >
                        <span>{t("documents.bilingual_mode")} ({FORMAT_LABELS[doc.format]})</span>
                        <span className="text-[10px] text-[var(--hibi-accent-text)]">
                          .{doc.format}
                        </span>
                      </button>
                      {doc.format !== "docx" ? (
                        <button
                          type="button"
                          onClick={() => void handleExport("docx", docOptions.bilingual)}
                          className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-start text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                        >
                          <span>DOCX</span>
                          <span className="font-mono text-[10px]">.docx</span>
                        </button>
                      ) : null}
                      {doc.format !== "pdf" ? (
                        <button
                          type="button"
                          onClick={() => void handleExport("pdf", docOptions.bilingual)}
                          className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-start text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                        >
                          <span>PDF</span>
                          <span className="font-mono text-[10px]">.pdf</span>
                        </button>
                      ) : null}
                      {doc.format !== "txt" ? (
                        <button
                          type="button"
                          onClick={() => void handleExport("txt", docOptions.bilingual)}
                          className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-start text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                        >
                          <span>TXT</span>
                          <span className="font-mono text-[10px]">.txt</span>
                        </button>
                      ) : null}
                    </div>
                  </Popover>
                ) : null}

                <Button
                  size="sm"
                  variant="ghost"
                  disabled={running}
                  onClick={() => {
                    setDoc(null);
                    setParseError(null);
                    setLastExportName(null);
                  }}
                >
                  <X className="h-3.5 w-3.5" />
                  <span>{t("common.close")}</span>
                </Button>
              </div>
            </div>

            {/* Warnings Strip (if any) */}
            {doc.warnings.length > 0 ? (
              <div className="flex flex-col gap-1 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-[11.5px] text-amber-200">
                {doc.warnings.map((w, idx) => (
                  <div key={idx} className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            ) : null}

            {/* Pre-Translation Cost & Token Estimate Strip */}
            <DocumentCostEstimateBar
              estimate={costEstimate}
              customRate={activeCustomCostRate}
              onChangeCustomRate={handleChangeCustomCostRate}
            />

            {/* Bilingual Subtitle Studio Bar for SRT, VTT & ASS/SSA */}
            {isSubtitleDocumentFormat(doc.format) ? (
              <SubtitleStudioBar
                doc={doc}
                bilingual={docOptions.bilingual}
                bilingualOrder={subtitleBilingualOrder}
                onlyIssues={onlySubtitleIssues}
                disabled={running}
                onChangeExportMode={(bilingualNext, orderNext) => {
                  setDocOptions((p) => ({ ...p, bilingual: bilingualNext }));
                  setSubtitleBilingualOrder(orderNext);
                }}
                onToggleOnlyIssues={() => setOnlySubtitleIssues((v) => !v)}
                onShiftTimings={handleShiftSubtitleTimings}
                onExportNow={() => void handleExport(doc.format)}
                onCopyPreview={handleCopyText}
              />
            ) : null}

            {/* Filter, Search & Bilingual Toggle Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] px-4 py-2">
              <div
                role="tablist"
                aria-label={t("documents.title")}
                className="flex items-center gap-1 rounded-lg bg-[var(--hibi-input-bg)] p-0.5"
              >
                {(
                  [
                    { id: "all", label: t("batch.filter_all", { count: metrics.totalSegments }) },
                    { id: "done", label: `${t("common.done")} (${metrics.translatedSegments})` },
                    {
                      id: "pending",
                      label: `${t("common.pending")} (${Math.max(
                        0,
                        metrics.translatableSegments -
                          metrics.translatedSegments -
                          metrics.errorSegments
                      )})`,
                    },
                    { id: "edited", label: `${t("common.edited")} (${metrics.editedSegments})` },
                    ...(metrics.errorSegments > 0
                      ? [{ id: "error" as const, label: t("batch.filter_errors", { count: metrics.errorSegments }) }]
                      : []),
                  ] satisfies { id: SegmentFilter; label: string }[]
                ).map((tab) => {
                  const active = filter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setFilter(tab.id)}
                      className={`cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors ${
                        active
                          ? "bg-[var(--hibi-surface)] text-[var(--hibi-text)] shadow-xs"
                          : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex min-w-0 flex-1 items-center justify-end gap-3">
                {!isSubtitleDocumentFormat(doc.format) ? (
                  <label className="hidden cursor-pointer items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)] @[740px]:flex">
                    <Switch
                      checked={docOptions.bilingual}
                      onCheckedChange={(v) => setDocOptions((p) => ({ ...p, bilingual: v }))}
                      aria-label={t("documents.bilingual_mode")}
                    />
                    <span className="whitespace-nowrap">{t("documents.bilingual_mode")}</span>
                  </label>
                ) : null}

                <div className="relative w-full max-w-[220px]">
                  <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t("common.search")}
                    aria-label={t("common.search")}
                    className="h-7 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
                  />
                </div>
              </div>
            </div>

            {/* Multi-page PDF Navigator & Range Selector */}
            {doc.format === "pdf" && pdfPageSummaries.length > 0 ? (
              <PdfPageNavigator
                docId={doc.id}
                rawBytes={doc.pdfMeta?.rawBytes}
                pages={pdfPageSummaries}
                activePage={activePdfPage}
                onSelectPage={setActivePdfPage}
                pageRangeInput={pdfPageRangeInput}
                onPageRangeInputChange={setPdfPageRangeInput}
                selectedPages={pdfPageRange.pages}
                pageRangeError={pdfPageRange.error}
                previewOpen={pdfPreviewOpen}
                onTogglePreview={() => setPdfPreviewOpen((v) => !v)}
                onSendPageToOcr={(pageNum) => void handleSendPdfPageToOcr(pageNum)}
                ocrBusyPage={ocrBusyPage}
                disabled={running}
              />
            ) : null}

            {/* Body: Optional PDF Visual Page Preview + Side-by-Side Segment List */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
              {doc.format === "pdf" && pdfPreviewOpen && doc.pdfMeta?.rawBytes ? (
                <PdfPagePreviewPane
                  docId={doc.id}
                  rawBytes={doc.pdfMeta.rawBytes}
                  pageNumber={activePdfPage ?? activePdfRangeSubset?.[0] ?? 1}
                  pageCount={doc.pageCount ?? 1}
                  onSelectPage={(p) => setActivePdfPage(p)}
                  onSendPageToOcr={(p) => void handleSendPdfPageToOcr(p)}
                  ocrBusyPage={ocrBusyPage}
                />
              ) : null}

              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {/* Column Header */}
                <div className="hidden border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)]/40 text-[11px] font-medium text-[var(--hibi-text-muted)] md:grid md:grid-cols-2 md:divide-x md:rtl:divide-x-reverse md:divide-[var(--hibi-border)]">
                  <div className="px-4 py-1.5">{t("translate.source_label")}</div>
                  <div className="flex items-center justify-between px-4 py-1.5">
                    <span>{t("translate.target_label")}</span>
                    <span className="font-mono text-[10.5px]">
                      {t("translate.engine_label", { name: activeService?.name ?? "Hibi" })}
                    </span>
                  </div>
                </div>

                {/* Scrollable Virtualized Side-by-Side Segment List */}
                <div
                  ref={segmentsVirtual.scrollContainerRef}
                  data-testid="documents-segment-list"
                  data-total-count={filteredSegments.length}
                  className="hibi-scroll min-h-0 flex-1"
                >
                  {filteredSegments.length === 0 ? (
                    <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-2 p-6 text-center text-xs text-[var(--hibi-text-muted)]">
                      {doc.format === "pdf" &&
                      activePdfPage !== null &&
                      pdfPageSummaries.find((p) => p.pageNumber === activePdfPage)?.isEmpty ? (
                        <>
                          <span>
                            {t("ui_documents.pdf_page_empty_scanned", { page: activePdfPage })}
                          </span>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={ocrBusyPage !== null}
                            onClick={() => void handleSendPdfPageToOcr(activePdfPage)}
                          >
                            <span>{t("ui_documents.pdf_send_page_ocr", { page: activePdfPage })}</span>
                          </Button>
                        </>
                      ) : (
                        <>
                          <span>{t("ui_documents.nenhum_segmento_corresponde_ao_filtro_atua")}</span>
                          {filter !== "all" || searchQuery || activePdfPage !== null || pdfPageRangeInput ? (
                            <button
                              type="button"
                              onClick={() => {
                                setFilter("all");
                                setSearchQuery("");
                                setActivePdfPage(null);
                                setPdfPageRangeInput("");
                              }}
                              className="cursor-pointer text-[var(--hibi-accent-text)] hover:underline"
                            >
                              {t("ui_voices.limpar_filtros")}
                            </button>
                          ) : null}
                        </>
                      )}
                    </div>
                  ) : (
                    <div role="list" className="flex flex-col">
                      {segmentsVirtual.paddingTop > 0 ? (
                        <div
                          aria-hidden="true"
                          data-virtual-spacer="top"
                          style={{ height: segmentsVirtual.paddingTop }}
                        />
                      ) : null}
                      {visibleSegments.map((seg, offsetIdx) => {
                        const virtualIdx = segmentsVirtual.startIndex + offsetIdx;
                        return (
                          <DocumentSegmentRow
                            key={seg.id}
                            segment={seg}
                            docFormat={doc.format}
                            disabled={running}
                            virtualIndex={virtualIdx}
                            totalCount={filteredSegments.length}
                            onMeasureRow={segmentsVirtual.measureRow}
                            onFocusNextSegment={handleFocusNextSegment}
                            onEdit={handleEditSegment}
                            onEditSource={
                              isSubtitleDocumentFormat(doc.format)
                                ? handleEditSegmentSource
                                : undefined
                            }
                            onEditTiming={
                              isSubtitleDocumentFormat(doc.format)
                                ? handleEditSegmentTiming
                                : undefined
                            }
                            onRetranslate={handleRetranslateSegment}
                            onCopy={handleCopyText}
                            onApplyTmMatch={handleApplyTmMatch}
                            onCommitToTm={handleCommitSegmentToTm}
                          />
                        );
                      })}
                      {segmentsVirtual.paddingBottom > 0 ? (
                        <div
                          aria-hidden="true"
                          data-virtual-spacer="bottom"
                          style={{ height: segmentsVirtual.paddingBottom }}
                        />
                      ) : null}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Unified Service Dock Bar (Native + BYOK AI Translators) */}
      <ServiceDockBar
        id="documents-service-dock"
        services={translators}
        activeServiceId={serviceId}
        onSelect={selectEngine}
        onManageServices={() => openSettingsAt(2)}
        overflowHeading={t("ui_services.outros_motores")}
        moreAriaSubject={t("ui_documents.motores_de_traducao")}
      />
    </div>
  );
}
