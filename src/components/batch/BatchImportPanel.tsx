import { useMemo, useRef, useState } from "react";
import { FileCode2, FileSpreadsheet, FileText, Layers, Plus, Upload } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { useI18n } from "@/lib/i18n/useI18n";
import { notifyFileDropConsumed } from "@/components/fileDrop/GlobalFileDropController";
import {
  BATCH_SAMPLE_PRESETS,
  detectBatchInputFormat,
  parseBatchInput,
} from "@/lib/batch/batchParser";
import type {
  BatchImportResult,
  BatchInputFormat,
  BatchSamplePreset,
  ResolvedBatchFormat,
} from "@/lib/batch/batchTypes";

interface BatchImportPanelProps {
  hasExistingItems: boolean;
  onImport: (result: BatchImportResult, mode: "replace" | "append") => void;
  onCancel?: () => void;
}

const FORMAT_LABELS: Record<ResolvedBatchFormat, string> = {
  lines: "TXT",
  paragraphs: "TXT",
  json: "JSON (i18n)",
  csv: "CSV",
  tsv: "TSV",
  keyvalue: "Key=Value",
};

export function BatchImportPanel({
  hasExistingItems,
  onImport,
  onCancel,
}: BatchImportPanelProps) {
  const { t } = useI18n();
  const [rawText, setRawText] = useState("");
  const [format, setFormat] = useState<BatchInputFormat>("auto");
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const formatOptions = useMemo<{ value: BatchInputFormat; label: string }[]>(
    () => [
      { value: "auto", label: t("batch.format_auto") },
      { value: "lines", label: t("batch.format_lines") },
      { value: "paragraphs", label: t("batch.format_paragraphs") },
      { value: "json", label: t("batch.format_json") },
      { value: "csv", label: t("batch.format_csv") },
      { value: "tsv", label: t("batch.format_tsv") },
      { value: "keyvalue", label: t("batch.format_keyvalue") },
    ],
    [t]
  );

  const preview = useMemo(() => {
    if (!rawText.trim()) return null;
    try {
      const detected = format === "auto" ? detectBatchInputFormat(rawText) : format;
      const parsed = parseBatchInput(rawText, format);
      return {
        ok: true as const,
        format: detected,
        count: parsed.items.length,
        hasKeys: parsed.items.some((i) => Boolean(i.key)),
      };
    } catch (err) {
      return {
        ok: false as const,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }, [format, rawText]);

  const handleSubmit = (mode: "replace" | "append") => {
    if (!rawText.trim()) return;
    setError(null);
    try {
      const result = parseBatchInput(rawText, format);
      if (result.items.length === 0) {
        setError(t("ui_batch.nenhum_texto_traduzivel_foi_encontrado_na_"));
        return;
      }
      onImport(result, mode);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    try {
      const fileArray = Array.from(files);
      if (fileArray.length === 1) {
        const file = fileArray[0];
        const content = await file.text();
        const result = parseBatchInput(content, format, { fileName: file.name });
        if (result.items.length === 0) {
          setError(t("ui_batch.arquivo_nao_contem_textos_traduziveis", { name: file.name }));
          return;
        }
        onImport(result, hasExistingItems ? "append" : "replace");
        return;
      }

      // Multi-file batch merge
      const mergedItems: BatchImportResult["items"] = [];
      let totalSkipped = 0;
      let cursor = 0;
      for (const file of fileArray) {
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
        setError(t("ui_batch.nenhum_texto_traduzivel_foi_encontrado_nos"));
        return;
      }

      onImport(
        {
          items: mergedItems,
          detectedFormat: "lines",
          metadata: { format: "lines", fileName: `${fileArray.length}-arquivos` },
          skippedEmptyCount: totalSkipped,
        },
        hasExistingItems ? "append" : "replace"
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePresetClick = (preset: BatchSamplePreset) => {
    setError(null);
    const parsed = parseBatchInput(preset.content, preset.format, {
      fileName: preset.fileName,
    });
    onImport(parsed, "replace");
  };

  return (
    <div
      data-testid="batch-import-panel"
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
        void handleFiles(e.dataTransfer.files);
      }}
      className={`space-y-4 rounded-2xl border p-5 transition-colors ${
        dragActive
          ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent-pill-bg)]/35"
          : "border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
      }`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em] text-[var(--hibi-text)]">
            <Layers className="h-4 w-4 text-[var(--hibi-accent-text)]" />
            <span>
              {hasExistingItems ? t("batch.import_add_title") : t("batch.import_new_title")}
            </span>
          </h2>
          <p className="text-xs text-[var(--hibi-text-muted)]">
            {t("batch.import_desc")}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".txt,.csv,.tsv,.json,.properties,.env,.ini,.md"
            className="hidden"
            onChange={(e) => {
              void handleFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <Button
            size="sm"
            variant="secondary"
            data-testid="batch-upload-btn"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{t("batch.upload_files")}</span>
          </Button>
        </div>
      </div>

      {/* Direct Paste Input */}
      <div className="space-y-2">
        <textarea
          value={rawText}
          data-testid="batch-paste-input"
          aria-label={t("batch.import_desc")}
          placeholder={t("batch.import_desc")}
          onChange={(e) => {
            setRawText(e.target.value);
            setError(null);
          }}
          rows={6}
          className="w-full resize-y rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3 font-mono text-xs leading-relaxed text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none transition-colors focus:border-[var(--hibi-accent)]"
        />

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <Select
              aria-label={t("batch.format_auto")}
              value={format}
              onValueChange={(v) => setFormat(v as BatchInputFormat)}
              options={formatOptions}
              className="min-w-[215px]"
            />

            {preview ? (
              preview.ok ? (
                <span
                  data-testid="batch-import-preview"
                  className="text-xs font-medium tabular-nums text-[var(--hibi-accent-text)]"
                >
                  {FORMAT_LABELS[preview.format]} · {preview.count}
                </span>
              ) : (
                <span className="text-xs text-[var(--hibi-danger)]">{preview.message}</span>
              )
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onCancel ? (
              <Button size="sm" variant="ghost" onClick={onCancel}>
                {t("common.cancel")}
              </Button>
            ) : null}

            {hasExistingItems ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="batch-import-append"
                disabled={!rawText.trim() || (preview !== null && !preview.ok)}
                onClick={() => handleSubmit("append")}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t("batch.append_btn")}</span>
              </Button>
            ) : null}

            <Button
              size="sm"
              variant="primary"
              data-testid="batch-import-submit"
              disabled={!rawText.trim() || (preview !== null && !preview.ok)}
              onClick={() => handleSubmit("replace")}
            >
              <span>{hasExistingItems ? t("batch.replace_btn") : t("batch.load_btn")}</span>
            </Button>
          </div>
        </div>

        {error ? (
          <p role="alert" className="text-xs text-[var(--hibi-danger)]">
            {error}
          </p>
        ) : null}
      </div>

      {/* Sample Presets */}
      <div className="border-t border-[var(--hibi-border)] pt-3.5">
        <div className="mb-2 text-[11px] font-medium text-[var(--hibi-text-muted)]">
          {t("batch.samples_hint")}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {BATCH_SAMPLE_PRESETS.map((preset) => {
            const Icon =
              preset.format === "json"
                ? FileCode2
                : preset.format === "csv"
                  ? FileSpreadsheet
                  : FileText;
            const label =
              preset.format === "json"
                ? t("batch.export_json")
                : preset.format === "csv"
                  ? t("batch.export_csv")
                  : t("batch.format_lines");
            const hint =
              preset.format === "json"
                ? t("batch.format_json")
                : preset.format === "csv"
                  ? t("batch.format_csv")
                  : t("batch.export_txt");
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`batch-sample-${preset.id}`}
                onClick={() => handlePresetClick(preset)}
                className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-2.5 text-start transition-colors hover:border-[var(--hibi-accent)] hover:bg-[var(--hibi-elevated)]"
              >
                <Icon className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                    {label}
                  </div>
                  <div className="truncate text-[11px] text-[var(--hibi-text-muted)]">
                    {hint}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
