import { memo, useCallback } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  Loader2,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { resolveTranslationPaneDirection } from "@/lib/i18n/rtlEngine";
import { translateNow } from "@/lib/i18n/useI18n";
import type { BatchItem, BatchTargetLanguage } from "@/lib/batch/batchTypes";

interface BatchGridRowProps {
  item: BatchItem;
  virtualIndex: number;
  hasKeys: boolean;
  sourceLangCode: string;
  targetLanguages: readonly BatchTargetLanguage[];
  running: boolean;
  /** Copied cell key scoped to this row (`${item.id}:${lang.id}`) or null so unrelated rows don't re-render. */
  activeCopiedCellKey: string | null;
  onMeasureRow: (itemKey: string, index: number, node: HTMLElement | null) => void;
  onSourceEdit: (itemId: string, nextSource: string) => void;
  onCellEdit: (itemId: string, langId: number, nextValue: string) => void;
  onCopySingleCell: (key: string, text: string) => void;
  onRetryCell: (itemId: string, langId: number) => void;
  onRetryRow: (itemId: string) => void;
  onDeleteRow: (itemId: string) => void;
}

export const BatchGridRow = memo(function BatchGridRow({
  item,
  virtualIndex,
  hasKeys,
  sourceLangCode,
  targetLanguages,
  running,
  activeCopiedCellKey,
  onMeasureRow,
  onSourceEdit,
  onCellEdit,
  onCopySingleCell,
  onRetryCell,
  onRetryRow,
  onDeleteRow,
}: BatchGridRowProps) {
  const attachRowRef = useCallback(
    (node: HTMLTableRowElement | null) => {
      onMeasureRow(item.id, virtualIndex, node);
    },
    [item.id, onMeasureRow, virtualIndex]
  );

  return (
    <tr
      ref={attachRowRef}
      aria-rowindex={virtualIndex + 2}
      data-testid={`batch-row-${item.index}`}
      className="group border-b border-[var(--hibi-border)] align-top transition-colors hover:bg-white/[0.015]"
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
          aria-label={translateNow("ui_translate.texto_de_origem_da_linha", { v1: item.index + 1 })}
          rows={Math.min(4, Math.max(1, Math.ceil(item.sourceText.length / 46)))}
          onChange={(e) => onSourceEdit(item.id, e.target.value)}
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
                  aria-label={translateNow("ui_translate.traducao_em_da_linha", {
                    name: lang.name,
                    v2: item.index + 1,
                  })}
                  placeholder={
                    isTranslating
                      ? translateNow("translate.translating")
                      : isError
                        ? translateNow("batch.cell_error")
                        : translateNow("common.pending")
                  }
                  rows={Math.min(
                    4,
                    Math.max(
                      1,
                      Math.ceil((cell?.translatedText || item.sourceText).length / 46)
                    )
                  )}
                  onChange={(e) => onCellEdit(item.id, lang.id, e.target.value)}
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
                      title={translateNow("common.copy")}
                      onClick={() => onCopySingleCell(cKey, cell.translatedText)}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-white/[0.08] hover:text-[var(--hibi-text)]"
                    >
                      {activeCopiedCellKey === cKey ? (
                        <Check className="h-3 w-3 text-[var(--hibi-success)]" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    title={translateNow("common.retry")}
                    disabled={running}
                    onClick={() => onRetryCell(item.id, lang.id)}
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
                  <span>{translateNow("translate.translating")}</span>
                </div>
              ) : isError ? (
                <div className="flex items-center gap-1.5 px-2 text-[10.5px] text-[var(--hibi-danger)]">
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  <span className="truncate">{cell.error || translateNow("common.error")}</span>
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
                    ? translateNow("common.edited")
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
            title={translateNow("common.retry")}
            disabled={running}
            onClick={() => onRetryRow(item.id)}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--hibi-text)] disabled:opacity-40"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={translateNow("common.remove")}
            disabled={running}
            onClick={() => onDeleteRow(item.id)}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-danger)]/15 hover:text-[var(--hibi-danger)] disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </td>
    </tr>
  );
});
