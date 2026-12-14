import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  BookOpen,
  CheckCircle2,
  Database,
  FileCode2,
  FileSpreadsheet,
  Languages,
  Loader2,
  SlidersHorizontal,
  Upload,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import {
  buildColumnHeaders,
  buildSamplePasteCsv,
  detectCsvFormat,
  inferColumnMapping,
  parseCsvRows,
  parseOfflineDictEntries,
  resolveDelimiterChar,
} from "@/lib/offlineDict/csvParser";
import {
  buildSampleXdxfXml,
  detectXdxfFormat,
  isXdxfAbortError,
  isXdxfFileName,
  isXdxfXmlContent,
} from "@/lib/offlineDict/xdxfParser";
import { decodeAndParseXdxfFile } from "@/lib/offlineDict/xdxfWorkerClient";
import {
  detectFormatFromFileNames,
  inspectZipDictionaryFormat,
  parseCommunityDictionaryFiles,
  parseCommunityDictionaryText,
} from "@/lib/offlineDict/communityDictLoader";
import { buildSampleYomitanZipBytes, isJmdictXmlContent } from "@/lib/offlineDict/yomitanParser";
import { buildSampleStarDictZipBytes } from "@/lib/offlineDict/stardictParser";
import { buildSampleDslText, isDslTextContent } from "@/lib/offlineDict/dslParser";
import { formatOfflineBytes } from "@/lib/offlineDict/offlineDictStorage";
import type {
  CommunityDictFormat,
  CommunityDictParseResult,
  CsvColumnMapping,
  CsvDelimiterOption,
  CsvFormatConfig,
  OfflineCsvDictionaryRecord,
  OfflineDictSourceFormat,
  XdxfCompressionFormat,
  XdxfParseResult,
  XdxfProgressEvent,
} from "@/lib/offlineDict/offlineDictTypes";
import { ModalDialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { notifyFileDropConsumed } from "@/components/fileDrop/GlobalFileDropController";
import { useI18n } from "@/lib/i18n/useI18n";

const DELIMITER_CHOICES: ReadonlyArray<{ id: CsvDelimiterOption; labelKey: string }> = [
  { id: "auto", labelKey: "csv_wizard.delim_auto" },
  { id: ",", labelKey: "csv_wizard.delim_comma" },
  { id: ";", labelKey: "csv_wizard.delim_semicolon" },
  { id: "\t", labelKey: "csv_wizard.delim_tab" },
  { id: "|", labelKey: "csv_wizard.delim_pipe" },
  { id: "custom", labelKey: "csv_wizard.delim_custom" },
];

const COMPRESSION_LABEL_KEYS: Record<XdxfCompressionFormat, string> = {
  none: "xdxf_wizard.compression_none",
  gzip: "xdxf_wizard.compression_gzip",
  dictzip: "xdxf_wizard.compression_dictzip",
  zip: "xdxf_wizard.compression_zip",
};

export function CsvImportWizardModal({
  open,
  editingDict,
  initialDroppedFile = null,
  onClose,
}: {
  open: boolean;
  editingDict: OfflineCsvDictionaryRecord | null;
  initialDroppedFile?: File | null;
  onClose: () => void;
}) {
  const { t, locale, formatNumber } = useI18n();
  const defaultTargetLang = locale.toUpperCase();
  const importOfflineCsvDictionary = useHibiStore((s) => s.importOfflineCsvDictionary);
  const importOfflineXdxfDictionary = useHibiStore((s) => s.importOfflineXdxfDictionary);
  const importOfflineCommunityDictionary = useHibiStore(
    (s) => s.importOfflineCommunityDictionary
  );
  const updateOfflineDictionaryConfig = useHibiStore((s) => s.updateOfflineDictionaryConfig);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importFormat, setImportFormat] = useState<OfflineDictSourceFormat>("xdxf");
  const [name, setName] = useState("");
  const [fileName, setFileName] = useState("local-dictionary.xdxf");
  const [sourceLang, setSourceLang] = useState("Auto");
  const [targetLang, setTargetLang] = useState(defaultTargetLang);

  // CSV state
  const [rawCsv, setRawCsv] = useState("");
  const [delimiterMode, setDelimiterMode] = useState<CsvDelimiterOption>("auto");
  const [customDelimiter, setCustomDelimiter] = useState(":");
  const [hasHeader, setHasHeader] = useState(true);
  const [columns, setColumns] = useState<CsvColumnMapping>({
    termCol: 0,
    definitionCol: 1,
    readingCol: null,
    partOfSpeechCol: null,
    exampleCol: null,
    synonymsCol: null,
    tagsCol: null,
  });

  // XDXF state
  const [rawXdxf, setRawXdxf] = useState("");
  const [xdxfCompression, setXdxfCompression] = useState<XdxfCompressionFormat>("none");
  const [xdxfPreParsed, setXdxfPreParsed] = useState<XdxfParseResult | null>(null);
  const [xdxfParsing, setXdxfParsing] = useState(false);
  const [xdxfProgress, setXdxfProgress] = useState<XdxfProgressEvent | null>(null);
  const xdxfAbortRef = useRef<AbortController | null>(null);

  // Community formats state (Yomitan / JMdict, StarDict, DSL)
  const [communityParsed, setCommunityParsed] = useState<CommunityDictParseResult | null>(null);
  const [communityRawText, setCommunityRawText] = useState("");
  const [communityParsing, setCommunityParsing] = useState(false);

  const [dragActive, setDragActive] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const isCommunityFormat =
    importFormat === "yomitan" || importFormat === "stardict" || importFormat === "dsl";

  const cancelActiveXdxfParse = () => {
    if (xdxfAbortRef.current) {
      xdxfAbortRef.current.abort();
      xdxfAbortRef.current = null;
    }
    setXdxfParsing(false);
    setXdxfProgress(null);
  };

  const applyRawCsvWithAutoDetect = (text: string, suggestedName?: string) => {
    setImportFormat("csv");
    setRawCsv(text);
    setErrorMsg(null);
    if (suggestedName) {
      setFileName(suggestedName);
      if (!name.trim()) {
        setName(suggestedName.replace(/\.[^.]+$/, ""));
      }
    }
    const detected = detectCsvFormat(text);
    setDelimiterMode(detected.delimiterMode);
    setHasHeader(detected.hasHeader);
    setColumns(detected.suggestedMapping);
  };

  const applyRawXdxfWithAutoDetect = (
    xmlText: string,
    suggestedName?: string,
    compression: XdxfCompressionFormat = "none",
    preParsed?: XdxfParseResult
  ) => {
    setImportFormat("xdxf");
    setRawXdxf(xmlText);
    setXdxfCompression(compression);
    setXdxfPreParsed(preParsed ?? null);
    setErrorMsg(null);
    if (suggestedName) {
      setFileName(suggestedName);
    }
    const det = preParsed
      ? {
          valid: preParsed.entries.length > 0,
          title: preParsed.title,
          sourceLang: preParsed.sourceLang,
          targetLang: preParsed.targetLang,
        }
      : detectXdxfFormat(xmlText, compression);
    if (det.title) {
      setName(det.title);
    } else if (suggestedName) {
      setName(suggestedName.replace(/\.(?:xdxf(?:\.(?:gz|dz|zip))?|dz|xml)$/i, ""));
    }
    if (det.sourceLang && det.sourceLang !== "Auto") {
      setSourceLang(det.sourceLang);
    }
    if (det.targetLang) {
      setTargetLang(det.targetLang);
    }
  };

  const applyCommunityParsed = (parsed: CommunityDictParseResult, suggestedFileName?: string) => {
    setImportFormat(parsed.format);
    setCommunityParsed(parsed);
    setErrorMsg(null);
    if (suggestedFileName) {
      setFileName(suggestedFileName);
    }
    if (parsed.title) {
      setName(parsed.title);
    } else if (suggestedFileName) {
      setName(suggestedFileName.replace(/\.(?:zip|ifo|dsl(?:\.(?:dz|gz))?|xml(?:\.gz)?|json)$/i, ""));
    }
    if (parsed.sourceLang && parsed.sourceLang !== "Auto") {
      setSourceLang(parsed.sourceLang);
    }
    if (parsed.targetLang && parsed.targetLang !== "Auto") {
      setTargetLang(parsed.targetLang);
    }
  };

  const handleLoadCommunitySample = async (fmt: CommunityDictFormat) => {
    setErrorMsg(null);
    setCommunityParsing(true);
    try {
      if (fmt === "yomitan") {
        const bytes = await buildSampleYomitanZipBytes();
        const parsed = await parseCommunityDictionaryFiles(
          [{ name: "jmdict-mini-yomitan.zip", bytes }],
          "yomitan"
        );
        setCommunityRawText("");
        applyCommunityParsed(parsed, "jmdict-mini-yomitan.zip");
      } else if (fmt === "stardict") {
        const bytes = await buildSampleStarDictZipBytes({ gzipDict: true });
        const parsed = await parseCommunityDictionaryFiles(
          [{ name: "hibi-multilingual-stardict.zip", bytes }],
          "stardict"
        );
        setCommunityRawText("");
        applyCommunityParsed(parsed, "hibi-multilingual-stardict.zip");
      } else {
        const dslText = buildSampleDslText();
        setCommunityRawText(dslText);
        const parsed = parseCommunityDictionaryText(dslText, "dsl", "hibi-lingvo-sample.dsl");
        applyCommunityParsed(parsed, "hibi-lingvo-sample.dsl");
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : t("csv_wizard.err_read_file"));
    } finally {
      setCommunityParsing(false);
    }
  };

  const handleFilesPicked = async (files: File[]) => {
    if (files.length === 0) return;
    setErrorMsg(null);

    const names = files.map((f) => f.name);
    const detectedByName = detectFormatFromFileNames(names);

    // Multi-file StarDict bundle (.ifo + .idx + .dict[.dz] + optional .syn)
    if (detectedByName === "stardict" || detectedByName === "dsl" || detectedByName === "yomitan") {
      setCommunityParsing(true);
      try {
        const binaryFiles = await Promise.all(
          files.map(async (f) => ({
            name: f.name,
            bytes: new Uint8Array(await f.arrayBuffer()),
          }))
        );
        const parsed = await parseCommunityDictionaryFiles(binaryFiles, detectedByName);
        setCommunityRawText(parsed.rawSourceText ?? "");
        applyCommunityParsed(parsed, files[0].name);
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : t("csv_wizard.err_read_file"));
      } finally {
        setCommunityParsing(false);
      }
      return;
    }

    const file = files[0];
    const lower = file.name.trim().toLowerCase();

    // Inspect ZIP archives to distinguish Yomitan vs StarDict vs DSL vs XDXF automatically
    if (lower.endsWith(".zip")) {
      setCommunityParsing(true);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const zipKind = await inspectZipDictionaryFormat(bytes);
        if (zipKind === "yomitan" || zipKind === "stardict" || zipKind === "dsl") {
          const parsed = await parseCommunityDictionaryFiles([{ name: file.name, bytes }], zipKind);
          setCommunityRawText("");
          applyCommunityParsed(parsed, file.name);
          return;
        }
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : t("csv_wizard.err_read_file"));
        setCommunityParsing(false);
        return;
      } finally {
        setCommunityParsing(false);
      }
    }

    // Check plain .json (Yomitan term_bank_*.json)
    if (lower.endsWith(".json")) {
      setCommunityParsing(true);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const parsed = await parseCommunityDictionaryFiles([{ name: file.name, bytes }], "yomitan");
        setCommunityRawText("");
        applyCommunityParsed(parsed, file.name);
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : t("csv_wizard.err_read_file"));
      } finally {
        setCommunityParsing(false);
      }
      return;
    }

    // Check .xml (JMdict vs XDXF)
    if (lower.endsWith(".xml")) {
      try {
        const text = await file.text();
        if (isJmdictXmlContent(text)) {
          const parsed = parseCommunityDictionaryText(text, "yomitan", file.name);
          setCommunityRawText(text.length <= 200_000 ? text : "");
          applyCommunityParsed(parsed, file.name);
          return;
        }
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : t("csv_wizard.err_read_file"));
        return;
      }
    }

    const looksXdxfBinary =
      isXdxfFileName(lower) ||
      lower.endsWith(".xml") ||
      lower.endsWith(".zip") ||
      lower.endsWith(".gz");

    if (looksXdxfBinary) {
      cancelActiveXdxfParse();
      const controller = new AbortController();
      xdxfAbortRef.current = controller;
      const isCompressedExt =
        lower.endsWith(".gz") || lower.endsWith(".dz") || lower.endsWith(".zip");
      setImportFormat("xdxf");
      setXdxfParsing(true);
      setXdxfProgress({
        phase: isCompressedExt ? "decompressing" : "parsing",
        percent: isCompressedExt ? null : 0,
        bytesProcessed: 0,
        totalBytes: isCompressedExt ? undefined : file.size,
        entriesParsed: 0,
        skippedArticles: 0,
        elapsedMs: 0,
      });
      try {
        const buffer = await file.arrayBuffer();
        if (controller.signal.aborted) return;
        const bytes = new Uint8Array(buffer);
        const parsed = await decodeAndParseXdxfFile(bytes, file.name, {
          signal: controller.signal,
          onProgress: (ev) => {
            if (!controller.signal.aborted) {
              setXdxfProgress(ev);
            }
          },
        });
        if (controller.signal.aborted) return;
        applyRawXdxfWithAutoDetect(
          parsed.xmlText,
          parsed.extractedFileName || file.name,
          parsed.compression,
          parsed.result
        );
      } catch (err: unknown) {
        if (isXdxfAbortError(err)) {
          return;
        }
        setErrorMsg(err instanceof Error ? err.message : t("csv_wizard.err_read_file"));
      } finally {
        if (xdxfAbortRef.current === controller) {
          xdxfAbortRef.current = null;
          setXdxfParsing(false);
          setXdxfProgress(null);
        }
      }
      return;
    }

    try {
      const text = await file.text();
      if (isXdxfXmlContent(text)) {
        applyRawXdxfWithAutoDetect(text, file.name, "none");
      } else if (isJmdictXmlContent(text)) {
        const parsed = parseCommunityDictionaryText(text, "yomitan", file.name);
        setCommunityRawText(text.length <= 200_000 ? text : "");
        applyCommunityParsed(parsed, file.name);
      } else if (isDslTextContent(text)) {
        const parsed = parseCommunityDictionaryText(text, "dsl", file.name);
        setCommunityRawText(text.length <= 200_000 ? text : "");
        applyCommunityParsed(parsed, file.name);
      } else {
        applyRawCsvWithAutoDetect(text, file.name);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : t("csv_wizard.err_read_file"));
    }
  };

  useEffect(() => {
    if (!open) {
      cancelActiveXdxfParse();
      return;
    }
    setErrorMsg(null);
    cancelActiveXdxfParse();
    if (editingDict) {
      const fmt: OfflineDictSourceFormat = editingDict.sourceFormat ?? "csv";
      setImportFormat(fmt);
      setName(editingDict.name);
      setFileName(editingDict.fileName);
      setSourceLang(editingDict.sourceLang);
      setTargetLang(editingDict.targetLang);
      setRawCsv(editingDict.rawCsv);
      setRawXdxf(editingDict.rawXdxf ?? "");
      setXdxfCompression(editingDict.xdxfMeta?.compression ?? "none");
      setXdxfPreParsed(null);
      setCommunityParsed(null);
      setCommunityRawText("");
      setDelimiterMode(editingDict.format.delimiterMode);
      setCustomDelimiter(editingDict.format.customDelimiter ?? ":");
      setHasHeader(editingDict.format.hasHeader);
      setColumns({ ...editingDict.format.columns });
    } else {
      const detectedDrop = initialDroppedFile
        ? detectFormatFromFileNames([initialDroppedFile.name])
        : null;
      const initialFmt: OfflineDictSourceFormat =
        detectedDrop ?? (initialDroppedFile && isXdxfFileName(initialDroppedFile.name) ? "xdxf" : "xdxf");
      setImportFormat(initialFmt);
      setName("");
      setFileName(initialFmt === "csv" ? "local-dictionary.csv" : `local-dictionary.${initialFmt}`);
      setSourceLang("Auto");
      setTargetLang(defaultTargetLang);
      setRawCsv("");
      setRawXdxf("");
      setXdxfCompression("none");
      setXdxfPreParsed(null);
      setCommunityParsed(null);
      setCommunityRawText("");
      setDelimiterMode("auto");
      setCustomDelimiter(":");
      setHasHeader(true);
      setColumns({
        termCol: 0,
        definitionCol: 1,
        readingCol: null,
        partOfSpeechCol: null,
        exampleCol: null,
        synonymsCol: null,
        tagsCol: null,
      });
      if (initialDroppedFile) {
        void handleFilesPicked([initialDroppedFile]);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultTargetLang, editingDict, initialDroppedFile, open]);

  // CSV live preview
  const detectedAuto = useMemo(() => detectCsvFormat(rawCsv), [rawCsv]);

  const resolvedDelimiter = useMemo(
    () => resolveDelimiterChar(delimiterMode, customDelimiter, detectedAuto.delimiter),
    [customDelimiter, delimiterMode, detectedAuto.delimiter]
  );

  const previewData = useMemo(() => {
    if (importFormat !== "csv" || !rawCsv.trim()) {
      return {
        headers: [t("csv_wizard.col_fallback_1"), t("csv_wizard.col_fallback_2")],
        rows: [] as string[][],
        validCount: 0,
        skippedCount: 0,
        parseError: null as string | null,
      };
    }
    try {
      const sampleRows = parseCsvRows(rawCsv.slice(0, 64 * 1024), resolvedDelimiter, {
        maxRows: 8,
      });
      const colCount = Math.max(
        2,
        sampleRows.reduce((m, r) => Math.max(m, r.length), 0)
      );
      const headers = buildColumnHeaders(sampleRows[0] ?? [], colCount, hasHeader);
      const previewRows = (hasHeader ? sampleRows.slice(1, 6) : sampleRows.slice(0, 5)).map(
        (row) => {
          if (row.length >= colCount) return row;
          return [...row, ...Array<string>(colCount - row.length).fill("")];
        }
      );

      const format: CsvFormatConfig = {
        delimiterMode,
        delimiter: resolvedDelimiter,
        customDelimiter: delimiterMode === "custom" ? customDelimiter : undefined,
        hasHeader,
        columns,
      };
      const fullParsed = parseOfflineDictEntries(rawCsv, format);
      return {
        headers,
        rows: previewRows,
        validCount: fullParsed.entries.length,
        skippedCount: fullParsed.skippedRows,
        parseError: null as string | null,
      };
    } catch (err) {
      return {
        headers: [t("csv_wizard.col_fallback_1"), t("csv_wizard.col_fallback_2")],
        rows: [] as string[][],
        validCount: 0,
        skippedCount: 0,
        parseError: err instanceof Error ? err.message : t("csv_wizard.err_parse"),
      };
    }
  }, [columns, customDelimiter, delimiterMode, hasHeader, importFormat, rawCsv, resolvedDelimiter, t]);

  // XDXF live preview (reuses Worker preParsed when available for instant zero-reparse preview)
  const xdxfPreview = useMemo(() => {
    if (importFormat !== "xdxf") return null;
    if (xdxfPreParsed) {
      return {
        valid: xdxfPreParsed.entries.length > 0,
        title: xdxfPreParsed.title,
        description: xdxfPreParsed.description,
        sourceLang: xdxfPreParsed.sourceLang,
        targetLang: xdxfPreParsed.targetLang,
        formatVariant: xdxfPreParsed.meta.formatVariant,
        revision: xdxfPreParsed.meta.revision,
        abbreviationCount: Object.keys(xdxfPreParsed.meta.abbreviations).length,
        entryCount: xdxfPreParsed.entries.length,
        headwordVariantCount: xdxfPreParsed.meta.headwordVariantCount,
        skippedArticles: xdxfPreParsed.skippedArticles,
        compression: xdxfPreParsed.meta.compression,
        parseMs: xdxfPreParsed.meta.parseMs,
        previewEntries: xdxfPreParsed.entries.slice(0, 8),
        error:
          xdxfPreParsed.entries.length === 0
            ? t("ui_dictionary.err_xdxf_no_articles")
            : undefined,
      };
    }
    return detectXdxfFormat(rawXdxf, xdxfCompression);
  }, [importFormat, rawXdxf, t, xdxfCompression, xdxfPreParsed]);

  const columnOptions = useMemo(
    () =>
      previewData.headers.map((h, idx) => ({
        idx,
        label: `${idx + 1}. ${h}`,
      })),
    [previewData.headers]
  );

  const columnRoleBadge = (colIdx: number): string | null => {
    if (columns.termCol === colIdx) return t("csv_wizard.badge_term");
    if (columns.definitionCol === colIdx) return t("csv_wizard.badge_definition");
    if (columns.readingCol === colIdx) return t("csv_wizard.badge_reading");
    if (columns.partOfSpeechCol === colIdx) return t("csv_wizard.badge_pos");
    if (columns.exampleCol === colIdx) return t("csv_wizard.badge_example");
    if (columns.synonymsCol === colIdx) return t("csv_wizard.badge_synonyms");
    if (columns.tagsCol === colIdx) return t("csv_wizard.badge_tags");
    return null;
  };

  const handleAutoRemapColumns = () => {
    const inferred = inferColumnMapping(previewData.headers, previewData.headers.length);
    setColumns(inferred);
  };

  const canSubmit =
    !saving &&
    !xdxfParsing &&
    !communityParsing &&
    (importFormat === "xdxf"
      ? rawXdxf.trim().length > 0 && Boolean(xdxfPreview?.valid)
      : isCommunityFormat
        ? editingDict
          ? name.trim().length > 0
          : Boolean(communityParsed && communityParsed.entries.length > 0)
        : rawCsv.trim().length > 0 &&
          !previewData.parseError &&
          previewData.validCount > 0 &&
          columns.termCol !== columns.definitionCol);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      if (importFormat === "xdxf") {
        if (editingDict) {
          await updateOfflineDictionaryConfig(editingDict.id, {
            name: name.trim() || editingDict.name,
            sourceLang,
            targetLang,
            rawXdxf,
          });
        } else {
          await importOfflineXdxfDictionary({
            name:
              name.trim() ||
              xdxfPreview?.title ||
              fileName.replace(/\.(?:xdxf(?:\.(?:gz|dz|zip))?|dz|xml)$/i, ""),
            fileName: fileName || "local-dictionary.xdxf",
            sourceLang,
            targetLang,
            rawXdxf,
            compression: xdxfCompression,
            preParsed: xdxfPreParsed ?? undefined,
          });
        }
        onClose();
        return;
      }

      if (isCommunityFormat) {
        if (editingDict) {
          await updateOfflineDictionaryConfig(editingDict.id, {
            name: name.trim() || editingDict.name,
            sourceLang,
            targetLang,
          });
        } else if (communityParsed) {
          await importOfflineCommunityDictionary({
            name: name.trim() || communityParsed.title,
            fileName: fileName || `dictionary.${communityParsed.format}`,
            sourceLang,
            targetLang,
            parsed: communityParsed,
          });
        }
        onClose();
        return;
      }

      const format: CsvFormatConfig = {
        delimiterMode,
        delimiter: resolvedDelimiter,
        customDelimiter: delimiterMode === "custom" ? customDelimiter : undefined,
        hasHeader,
        columns,
      };
      if (editingDict) {
        await updateOfflineDictionaryConfig(editingDict.id, {
          name: name.trim() || editingDict.name,
          sourceLang,
          targetLang,
          format,
          rawCsv,
        });
      } else {
        await importOfflineCsvDictionary({
          name: name.trim() || fileName.replace(/\.[^.]+$/, "") || t("csv_wizard.default_dict_name"),
          fileName,
          sourceLang,
          targetLang,
          rawCsv,
          format,
        });
      }
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t("csv_wizard.err_save"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
      title={
        editingDict
          ? importFormat === "xdxf"
            ? t("xdxf_wizard.submit_edit")
            : isCommunityFormat
              ? t("community_wizard.submit_edit")
              : t("csv_wizard.title_edit", { name: editingDict.name })
          : importFormat === "xdxf"
            ? t("xdxf_wizard.submit_new")
            : isCommunityFormat
              ? t("community_wizard.submit_new")
              : t("csv_wizard.title_new")
      }
      className="flex max-h-[90vh] w-[min(95vw,860px)] flex-col overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="hibi-scroll min-h-0 flex-1 space-y-4 pr-1">
          {/* Format Mode Switcher (New Dictionary only) */}
          {!editingDict ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="flex flex-wrap items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-1"
                role="tablist"
                aria-label={t("ui_dictionary.modo_do_dicionario")}
              >
                {(
                  [
                    { id: "xdxf", labelKey: "xdxf_wizard.tab_xdxf", Icon: BookOpen },
                    { id: "yomitan", labelKey: "community_wizard.tab_yomitan", Icon: Languages },
                    { id: "stardict", labelKey: "community_wizard.tab_stardict", Icon: Archive },
                    { id: "dsl", labelKey: "community_wizard.tab_dsl", Icon: FileCode2 },
                    { id: "csv", labelKey: "xdxf_wizard.tab_csv", Icon: FileSpreadsheet },
                  ] as const
                ).map(({ id, labelKey, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={importFormat === id}
                    data-testid={`import-format-${id}`}
                    onClick={() => {
                      setImportFormat(id);
                      setErrorMsg(null);
                      if (id !== importFormat && (id === "yomitan" || id === "stardict" || id === "dsl")) {
                        setCommunityParsed(null);
                        setCommunityRawText("");
                      }
                    }}
                    className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      importFormat === id
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{t(labelKey)}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* File Dropzone or Paste Area */}
          {!editingDict ? (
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
                const dropped = Array.from(e.dataTransfer.files ?? []);
                if (dropped.length > 0) void handleFilesPicked(dropped);
              }}
              className={`rounded-xl border border-dashed p-3.5 transition-colors ${
                dragActive
                  ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent-pill-bg)]"
                  : "border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)]"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  {importFormat === "xdxf" ? (
                    <BookOpen className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                  ) : importFormat === "yomitan" ? (
                    <Languages className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                  ) : importFormat === "stardict" ? (
                    <Archive className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                  ) : importFormat === "dsl" ? (
                    <FileCode2 className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                  ) : (
                    <FileSpreadsheet className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                  )}
                  <div className="text-xs">
                    <div className="font-semibold text-[var(--hibi-text)]">
                      {importFormat === "xdxf"
                        ? t("xdxf_wizard.dropzone_title")
                        : importFormat === "yomitan"
                          ? t("community_wizard.yomitan_drop_title")
                          : importFormat === "stardict"
                            ? t("community_wizard.stardict_drop_title")
                            : importFormat === "dsl"
                              ? t("community_wizard.dsl_drop_title")
                              : t("csv_wizard.dropzone_title")}
                    </div>
                    <div className="text-[11px] text-[var(--hibi-text-muted)]">
                      {importFormat === "xdxf"
                        ? t("xdxf_wizard.dropzone_subtitle")
                        : importFormat === "yomitan"
                          ? t("community_wizard.yomitan_drop_subtitle")
                          : importFormat === "stardict"
                            ? t("community_wizard.stardict_drop_subtitle")
                            : importFormat === "dsl"
                              ? t("community_wizard.dsl_drop_subtitle")
                              : t("csv_wizard.dropzone_subtitle")}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    data-testid="dict-import-file-input"
                    accept=".xdxf,.xdxf.gz,.xdxf.dz,.xdxf.zip,.zip,.xml,.xml.gz,.json,.ifo,.idx,.idx.gz,.dict,.dict.dz,.syn,.syn.gz,.dsl,.dsl.dz,.dsl.gz,.dz,.csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain,application/xml,text/xml,application/json,application/zip"
                    className="hidden"
                    onChange={(e) => {
                      const picked = Array.from(e.target.files ?? []);
                      if (picked.length > 0) void handleFilesPicked(picked);
                      e.currentTarget.value = "";
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => fileInputRef.current?.click()}
                    className="whitespace-nowrap"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{t("csv_wizard.choose_file_btn")}</span>
                  </Button>
                  {importFormat === "xdxf" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="xdxf-load-sample"
                      onClick={() =>
                        applyRawXdxfWithAutoDetect(
                          buildSampleXdxfXml(t),
                          "hibi-sample.xdxf",
                          "none"
                        )
                      }
                      className="whitespace-nowrap"
                    >
                      {t("xdxf_wizard.load_sample_btn")}
                    </Button>
                  ) : isCommunityFormat ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid={`community-load-sample-${importFormat}`}
                      onClick={() => void handleLoadCommunitySample(importFormat)}
                      className="whitespace-nowrap"
                    >
                      {t("community_wizard.load_sample_btn")}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="csv-load-sample-pipe"
                      onClick={() =>
                        applyRawCsvWithAutoDetect(buildSamplePasteCsv(t), "glossary-pipe.csv")
                      }
                      className="whitespace-nowrap"
                    >
                      {t("csv_wizard.load_sample_btn")}
                    </Button>
                  )}
                </div>
              </div>

              {importFormat === "xdxf" ? (
                <textarea
                  aria-label={t("xdxf_wizard.raw_xdxf_aria")}
                  data-testid="xdxf-raw-input"
                  value={rawXdxf}
                  onChange={(e) => {
                    const val = e.target.value;
                    setRawXdxf(val);
                    setXdxfPreParsed(null);
                    setXdxfCompression("none");
                    setErrorMsg(null);
                    if (isXdxfXmlContent(val)) {
                      const det = detectXdxfFormat(val, "none");
                      if (det.title && !name.trim()) setName(det.title);
                      if (det.sourceLang && det.sourceLang !== "Auto") setSourceLang(det.sourceLang);
                      if (det.targetLang) setTargetLang(det.targetLang);
                    }
                  }}
                  rows={4}
                  spellCheck={false}
                  placeholder={t("xdxf_wizard.raw_xdxf_placeholder")}
                  className="hibi-scroll mt-3 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
                />
              ) : importFormat === "dsl" || importFormat === "yomitan" ? (
                <textarea
                  aria-label={
                    importFormat === "dsl"
                      ? t("community_wizard.dsl_paste_aria")
                      : t("community_wizard.yomitan_paste_aria")
                  }
                  data-testid={`community-raw-input-${importFormat}`}
                  value={communityRawText}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCommunityRawText(val);
                    setErrorMsg(null);
                    if (!val.trim()) {
                      setCommunityParsed(null);
                      return;
                    }
                    try {
                      const parsed = parseCommunityDictionaryText(val, importFormat);
                      applyCommunityParsed(parsed, importFormat === "dsl" ? "pasted.dsl" : "pasted-jmdict.xml");
                    } catch (err: unknown) {
                      setCommunityParsed(null);
                      setErrorMsg(err instanceof Error ? err.message : t("csv_wizard.err_parse"));
                    }
                  }}
                  rows={4}
                  spellCheck={false}
                  placeholder={
                    importFormat === "dsl"
                      ? t("community_wizard.dsl_paste_placeholder")
                      : t("community_wizard.yomitan_paste_placeholder")
                  }
                  className="hibi-scroll mt-3 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
                />
              ) : importFormat === "stardict" ? null : (
                <textarea
                  aria-label={t("csv_wizard.raw_csv_aria")}
                  data-testid="csv-raw-input"
                  value={rawCsv}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (isXdxfXmlContent(val)) {
                      applyRawXdxfWithAutoDetect(val, "pasted.xdxf", "none");
                    } else if (isJmdictXmlContent(val)) {
                      try {
                        const parsed = parseCommunityDictionaryText(val, "yomitan", "pasted-jmdict.xml");
                        setCommunityRawText(val);
                        applyCommunityParsed(parsed, "pasted-jmdict.xml");
                      } catch {
                        applyRawCsvWithAutoDetect(val);
                      }
                    } else if (isDslTextContent(val)) {
                      try {
                        const parsed = parseCommunityDictionaryText(val, "dsl", "pasted.dsl");
                        setCommunityRawText(val);
                        applyCommunityParsed(parsed, "pasted.dsl");
                      } catch {
                        applyRawCsvWithAutoDetect(val);
                      }
                    } else {
                      applyRawCsvWithAutoDetect(val);
                    }
                  }}
                  rows={4}
                  spellCheck={false}
                  placeholder={t("csv_wizard.raw_csv_placeholder")}
                  className="hibi-scroll mt-3 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
                />
              )}
            </div>
          ) : null}

          {/* Metadata Row */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px_140px]">
            <div className="space-y-1">
              <label htmlFor="csv-dict-name" className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                {t("csv_wizard.field_name")}
              </label>
              <input
                id="csv-dict-name"
                data-testid="csv-dict-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("csv_wizard.field_name_placeholder")}
                className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="csv-src-lang" className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                {t("csv_wizard.field_source_lang")}
              </label>
              <input
                id="csv-src-lang"
                type="text"
                value={sourceLang}
                onChange={(e) => setSourceLang(e.target.value)}
                placeholder="EN / JP"
                className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="csv-tgt-lang" className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                {t("csv_wizard.field_target_lang")}
              </label>
              <input
                id="csv-tgt-lang"
                type="text"
                value={targetLang}
                onChange={(e) => setTargetLang(e.target.value)}
                placeholder={defaultTargetLang}
                className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </div>
          </div>

          {importFormat === "xdxf" ? (
            /* XDXF Metadata & Live Structured Preview */
            <div className="space-y-3">
              {xdxfParsing ? (
                <div
                  data-testid="xdxf-parse-progress"
                  className="space-y-2.5 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-medium text-[var(--hibi-text)]">
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--hibi-accent-text)]" />
                      <span>
                        {xdxfProgress?.phase === "decompressing"
                          ? t("xdxf_wizard.progress_decompressing")
                          : xdxfProgress?.phase === "parsing"
                            ? t("xdxf_wizard.progress_parsing")
                            : t("xdxf_wizard.parsing_worker")}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {xdxfProgress && xdxfProgress.percent !== null ? (
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--hibi-accent-text)]">
                          {xdxfProgress.percent}%
                        </span>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid="xdxf-cancel-parse"
                        onClick={cancelActiveXdxfParse}
                        className="h-6 px-2 text-[11px]"
                      >
                        {t("common.cancel")}
                      </Button>
                    </div>
                  </div>

                  <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={
                      xdxfProgress && xdxfProgress.percent !== null ? xdxfProgress.percent : undefined
                    }
                    className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hibi-bg)]"
                  >
                    {xdxfProgress && xdxfProgress.percent !== null ? (
                      <div
                        className="h-full rounded-full bg-[var(--hibi-accent)] transition-[width] duration-150 ease-out"
                        style={{ width: `${Math.max(4, Math.min(100, xdxfProgress.percent))}%` }}
                      />
                    ) : (
                      <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--hibi-accent)]" />
                    )}
                  </div>

                  {xdxfProgress ? (
                    <div className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                      {xdxfProgress.phase === "decompressing"
                        ? t("xdxf_wizard.progress_decompressed_bytes", {
                            size: formatOfflineBytes(xdxfProgress.bytesProcessed),
                          })
                        : t("xdxf_wizard.progress_entries_parsed", {
                            entries: formatNumber(xdxfProgress.entriesParsed),
                            processed: formatOfflineBytes(xdxfProgress.bytesProcessed),
                            total: formatOfflineBytes(
                              xdxfProgress.totalBytes ?? xdxfProgress.bytesProcessed
                            ),
                          })}
                    </div>
                  ) : null}
                </div>
              ) : xdxfPreview && rawXdxf.trim() ? (
                <>
                  <div
                    data-testid="xdxf-meta-summary"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--hibi-text)]">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      <span>{t("xdxf_wizard.meta_heading")}</span>
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                      {t("xdxf_wizard.meta_summary", {
                        variant: `${
                          xdxfPreview.formatVariant === "logical"
                            ? t("xdxf_wizard.variant_logical")
                            : t("xdxf_wizard.variant_visual")
                        }${xdxfPreview.revision ? ` ${xdxfPreview.revision}` : ""} (${t(
                          COMPRESSION_LABEL_KEYS[xdxfPreview.compression]
                        )})`,
                        entries: formatNumber(xdxfPreview.entryCount),
                        variants: formatNumber(xdxfPreview.headwordVariantCount),
                        abbrs: formatNumber(xdxfPreview.abbreviationCount),
                        ms: xdxfPreview.parseMs,
                      })}
                    </div>
                  </div>

                  {xdxfPreview.error ? (
                    <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-300">
                      {xdxfPreview.error}
                    </div>
                  ) : (
                    <div className="hibi-scroll overflow-x-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
                      <table
                        data-testid="xdxf-preview-table"
                        className="w-full border-collapse text-left text-[11.5px]"
                      >
                        <thead>
                          <tr className="border-b border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
                            <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                              {t("xdxf_wizard.col_headword")}
                            </th>
                            <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                              {t("xdxf_wizard.col_ipa")}
                            </th>
                            <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                              {t("xdxf_wizard.col_pos")}
                            </th>
                            <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                              {t("xdxf_wizard.col_definition")}
                            </th>
                            <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                              {t("xdxf_wizard.col_variants")}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--hibi-border)]/70">
                          {xdxfPreview.previewEntries.map((entry) => (
                            <tr key={`${entry.rowIndex}-${entry.term}`} className="hover:bg-[var(--hibi-elevated)]/40">
                              <td className="whitespace-nowrap px-3 py-1.5 font-semibold text-[var(--hibi-text)]">
                                {entry.term}
                              </td>
                              <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[11px] text-[var(--hibi-accent-text)]">
                                {entry.reading || "—"}
                              </td>
                              <td className="whitespace-nowrap px-3 py-1.5 italic text-[var(--hibi-text-muted)]">
                                {entry.partOfSpeech || "—"}
                              </td>
                              <td
                                className="max-w-[300px] truncate px-3 py-1.5 text-[var(--hibi-text-muted)]"
                                title={entry.definition}
                              >
                                {entry.definition}
                              </td>
                              <td
                                className="max-w-[180px] truncate px-3 py-1.5 text-[var(--hibi-text-muted)]"
                                title={entry.synonyms.join(" · ")}
                              >
                                {entry.synonyms.length > 0 ? entry.synonyms.join(" · ") : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5 text-center text-xs text-[var(--hibi-text-muted)]">
                  {t("xdxf_wizard.preview_empty")}
                </div>
              )}
            </div>
          ) : isCommunityFormat ? (
            /* Community Format (Yomitan/JMdict, StarDict, DSL) Metadata & Live Preview */
            <div className="space-y-3">
              {communityParsing ? (
                <div className="flex items-center gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 text-xs text-[var(--hibi-text)]">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--hibi-accent-text)]" />
                  <span>{t("community_wizard.parsing_status")}</span>
                </div>
              ) : communityParsed && communityParsed.entries.length > 0 ? (
                <>
                  <div
                    data-testid="community-meta-summary"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--hibi-text)]">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      <span>{t("community_wizard.meta_heading")}</span>
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                      {t("community_wizard.meta_summary", {
                        format: communityParsed.meta.subformat.toUpperCase(),
                        entries: formatNumber(communityParsed.entries.length),
                        variants: formatNumber(communityParsed.meta.variantCount),
                        ms: communityParsed.meta.parseMs,
                      })}
                    </div>
                  </div>
                  <div className="hibi-scroll overflow-x-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
                    <table
                      data-testid="community-preview-table"
                      className="w-full border-collapse text-left text-[11.5px]"
                    >
                      <thead>
                        <tr className="border-b border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
                          <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                            {t("xdxf_wizard.col_headword")}
                          </th>
                          <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                            {t("xdxf_wizard.col_ipa")}
                          </th>
                          <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                            {t("xdxf_wizard.col_pos")}
                          </th>
                          <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                            {t("xdxf_wizard.col_definition")}
                          </th>
                          <th className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]">
                            {t("xdxf_wizard.col_variants")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--hibi-border)]/70">
                        {communityParsed.entries.slice(0, 8).map((entry) => (
                          <tr key={`${entry.rowIndex}-${entry.term}`} className="hover:bg-[var(--hibi-elevated)]/40">
                            <td className="whitespace-nowrap px-3 py-1.5 font-semibold text-[var(--hibi-text)]">
                              {entry.term}
                            </td>
                            <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[11px] text-[var(--hibi-accent-text)]">
                              {entry.reading || "—"}
                            </td>
                            <td className="whitespace-nowrap px-3 py-1.5 italic text-[var(--hibi-text-muted)]">
                              {entry.partOfSpeech || "—"}
                            </td>
                            <td
                              className="max-w-[300px] truncate px-3 py-1.5 text-[var(--hibi-text-muted)]"
                              title={entry.definition}
                            >
                              {entry.definition}
                            </td>
                            <td
                              className="max-w-[180px] truncate px-3 py-1.5 text-[var(--hibi-text-muted)]"
                              title={entry.synonyms.join(" · ")}
                            >
                              {entry.synonyms.length > 0 ? entry.synonyms.join(" · ") : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : !editingDict ? (
                <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5 text-center text-xs text-[var(--hibi-text-muted)]">
                  {t("community_wizard.preview_empty")}
                </div>
              ) : null}
            </div>
          ) : (
            /* CSV Delimiter, Column Mapping & Live Parsed Table Preview */
            <>
              <div className="space-y-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--hibi-text)]">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                    <span>{t("csv_wizard.delimiter_heading")}</span>
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--hibi-text)]">
                    <input
                      type="checkbox"
                      checked={hasHeader}
                      onChange={(e) => setHasHeader(e.target.checked)}
                      data-testid="csv-has-header"
                      className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
                    />
                    <span>{t("csv_wizard.has_header_label")}</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {DELIMITER_CHOICES.map((d) => {
                    const active = delimiterMode === d.id;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        data-testid={`csv-delim-${d.id === "\t" ? "tab" : d.id}`}
                        onClick={() => setDelimiterMode(d.id)}
                        className={`cursor-pointer whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          active
                            ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                            : "border-[var(--hibi-border)] bg-[var(--hibi-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        {t(d.labelKey)}
                      </button>
                    );
                  })}

                  {delimiterMode === "custom" ? (
                    <input
                      type="text"
                      maxLength={1}
                      aria-label={t("csv_wizard.custom_delim_aria")}
                      value={customDelimiter}
                      onChange={(e) => setCustomDelimiter(e.target.value)}
                      className="w-12 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 py-1 text-center font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  ) : null}

                  <span className="ml-auto font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                    {t("csv_wizard.active_delim_meta", {
                      delim: resolvedDelimiter === "\t" ? "TAB" : `"${resolvedDelimiter}"`,
                      count: previewData.headers.length,
                    })}
                  </span>
                </div>

                <div className="border-t border-[var(--hibi-border)] pt-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[var(--hibi-text)]">
                      {t("csv_wizard.mapping_heading")}
                    </span>
                    <button
                      type="button"
                      onClick={handleAutoRemapColumns}
                      className="cursor-pointer text-[11px] font-medium text-[var(--hibi-accent-text)] hover:underline"
                    >
                      {t("csv_wizard.auto_remap_btn")}
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="space-y-1">
                      <label htmlFor="map-term" className="text-[10.5px] font-medium text-[var(--hibi-text)]">
                        {t("csv_wizard.col_term")}
                      </label>
                      <select
                        id="map-term"
                        data-testid="csv-map-term"
                        value={columns.termCol}
                        onChange={(e) =>
                          setColumns((prev) => ({ ...prev, termCol: Number(e.target.value) }))
                        }
                        className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 py-1.5 text-[11.5px] text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                      >
                        {columnOptions.map((c) => (
                          <option key={c.idx} value={c.idx}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="map-def" className="text-[10.5px] font-medium text-[var(--hibi-text)]">
                        {t("csv_wizard.col_definition")}
                      </label>
                      <select
                        id="map-def"
                        data-testid="csv-map-definition"
                        value={columns.definitionCol}
                        onChange={(e) =>
                          setColumns((prev) => ({ ...prev, definitionCol: Number(e.target.value) }))
                        }
                        className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 py-1.5 text-[11.5px] text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                      >
                        {columnOptions.map((c) => (
                          <option key={c.idx} value={c.idx}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {(
                      [
                        { key: "readingCol", labelKey: "csv_wizard.col_reading" },
                        { key: "partOfSpeechCol", labelKey: "csv_wizard.col_pos" },
                        { key: "exampleCol", labelKey: "csv_wizard.col_example" },
                        { key: "synonymsCol", labelKey: "csv_wizard.col_synonyms" },
                        { key: "tagsCol", labelKey: "csv_wizard.col_tags" },
                      ] as const
                    ).map((field) => (
                      <div key={field.key} className="space-y-1">
                        <label
                          htmlFor={`map-${field.key}`}
                          className="text-[10.5px] font-medium text-[var(--hibi-text-muted)]"
                        >
                          {t(field.labelKey)}
                        </label>
                        <select
                          id={`map-${field.key}`}
                          data-testid={`csv-map-${field.key}`}
                          value={columns[field.key] === null ? "-1" : String(columns[field.key])}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            setColumns((prev) => ({ ...prev, [field.key]: v < 0 ? null : v }));
                          }}
                          className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 py-1.5 text-[11.5px] text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                        >
                          <option value="-1">{t("csv_wizard.col_none")}</option>
                          {columnOptions.map((c) => (
                            <option key={c.idx} value={c.idx}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>

                  {columns.termCol === columns.definitionCol ? (
                    <p className="mt-2 text-[11px] text-rose-400">
                      {t("csv_wizard.err_same_cols")}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-[var(--hibi-text)]">
                    {t("csv_wizard.preview_heading", { count: previewData.rows.length })}
                  </span>
                  {rawCsv.trim() ? (
                    <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[var(--hibi-text-muted)]">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      <span>
                        {t("csv_wizard.preview_ready", {
                          valid: formatNumber(previewData.validCount),
                        })}
                        {previewData.skippedCount > 0
                          ? t("csv_wizard.preview_skipped", { count: previewData.skippedCount })
                          : ""}
                      </span>
                    </span>
                  ) : null}
                </div>

                {previewData.parseError ? (
                  <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-300">
                    {previewData.parseError}
                  </div>
                ) : previewData.rows.length === 0 ? (
                  <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5 text-center text-xs text-[var(--hibi-text-muted)]">
                    {t("csv_wizard.preview_empty")}
                  </div>
                ) : (
                  <div className="hibi-scroll overflow-x-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
                    <table
                      data-testid="csv-preview-table"
                      className="w-full border-collapse text-left text-[11.5px]"
                    >
                      <thead>
                        <tr className="border-b border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
                          {previewData.headers.map((h, idx) => {
                            const role = columnRoleBadge(idx);
                            return (
                              <th
                                key={idx}
                                className="whitespace-nowrap px-3 py-2 font-medium text-[var(--hibi-text)]"
                              >
                                <div>{h}</div>
                                {role ? (
                                  <div className="font-mono text-[10px] font-semibold text-[var(--hibi-accent-text)]">
                                    → {role}
                                  </div>
                                ) : (
                                  <div className="font-mono text-[10px] text-[var(--hibi-text-muted)]">
                                    {t("csv_wizard.badge_extra")}
                                  </div>
                                )}
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--hibi-border)]/70">
                        {previewData.rows.map((row, rIdx) => (
                          <tr key={rIdx} className="hover:bg-[var(--hibi-elevated)]/40">
                            {previewData.headers.map((_, cIdx) => (
                              <td
                                key={cIdx}
                                className="max-w-[240px] truncate px-3 py-1.5 text-[var(--hibi-text-muted)]"
                                title={row[cIdx] ?? ""}
                              >
                                {row[cIdx] || "—"}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {errorMsg ? (
            <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-300">
              {errorMsg}
            </div>
          ) : null}
        </div>

        {/* Modal Footer */}
        <div className="mt-4 flex items-center justify-end gap-2 border-t border-[var(--hibi-border)] pt-3">
          <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
            data-testid={
              importFormat === "xdxf"
                ? "xdxf-confirm-import"
                : isCommunityFormat
                  ? "community-confirm-import"
                  : "csv-confirm-import"
            }
          >
            <Database className="h-3.5 w-3.5" />
            <span>
              {importFormat === "xdxf"
                ? editingDict
                  ? t("xdxf_wizard.submit_edit")
                  : t("xdxf_wizard.submit_new")
                : isCommunityFormat
                  ? editingDict
                    ? t("community_wizard.submit_edit")
                    : t("community_wizard.submit_new")
                  : editingDict
                    ? t("csv_wizard.submit_edit")
                    : t("csv_wizard.submit_new")}
            </span>
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
}
