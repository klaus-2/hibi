import { memo, useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Pencil,
  RefreshCw,
  SkipForward,
} from "lucide-react";
import {
  auditSubtitleCue,
  formatSubtitleTimecode,
  parseSubtitleTimecode,
  SUBTITLE_MAX_LINE_CHARS,
} from "@/lib/documents/subtitleEditorEngine";
import type { DocumentFormat, DocumentSegment } from "@/types/documents";
import { translateNow } from "@/lib/i18n/useI18n";

interface DocumentSegmentRowProps {
  segment: DocumentSegment;
  docFormat?: DocumentFormat;
  disabled: boolean;
  virtualIndex?: number;
  totalCount?: number;
  onMeasureRow?: (itemKey: string, index: number, node: HTMLElement | null) => void;
  onFocusNextSegment?: (virtualIndex: number) => void;
  onEdit: (segmentId: string, nextValue: string) => void;
  onEditSource?: (segmentId: string, nextSource: string) => void;
  onEditTiming?: (segmentId: string, nextStartMs: number, nextEndMs: number) => void;
  onRetranslate: (segmentId: string) => void;
  onCopy: (text: string) => void;
  onApplyTmMatch?: (segmentId: string, targetText: string, entryId: string) => void;
  onCommitToTm?: (segmentId: string) => void;
}

export const DocumentSegmentRow = memo(function DocumentSegmentRow({
  segment,
  docFormat,
  disabled,
  virtualIndex,
  totalCount,
  onMeasureRow,
  onFocusNextSegment,
  onEdit,
  onEditSource,
  onEditTiming,
  onRetranslate,
  onCopy,
  onApplyTmMatch,
  onCommitToTm,
}: DocumentSegmentRowProps) {
  const [copied, setCopied] = useState(false);
  const [editingSource, setEditingSource] = useState(false);

  const attachRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (onMeasureRow && virtualIndex !== undefined) {
        onMeasureRow(segment.id, virtualIndex, node);
      }
    },
    [onMeasureRow, segment.id, virtualIndex]
  );

  const subFormat: "srt" | "vtt" = docFormat === "vtt" ? "vtt" : "srt";
  const subMeta = segment.subtitleMeta;

  const [startDraft, setStartDraft] = useState(() =>
    subMeta ? formatSubtitleTimecode(subMeta.startMs, subFormat) : ""
  );
  const [endDraft, setEndDraft] = useState(() =>
    subMeta ? formatSubtitleTimecode(subMeta.endMs, subFormat) : ""
  );
  const [timingError, setTimingError] = useState(false);

  useEffect(() => {
    if (!subMeta) return;
    setStartDraft(formatSubtitleTimecode(subMeta.startMs, subFormat));
    setEndDraft(formatSubtitleTimecode(subMeta.endMs, subFormat));
    setTimingError(false);
  }, [subFormat, subMeta?.endMs, subMeta?.startMs, subMeta]);

  const subtitleAudit = subMeta
    ? auditSubtitleCue(
        segment.translatedText.trim() ? segment.translatedText : segment.sourceText,
        subMeta.startMs,
        subMeta.endMs
      )
    : null;

  const cpsTranslated =
    subMeta && segment.translatedText.trim() && subtitleAudit ? subtitleAudit.cps : null;
  const cpsWarning = subtitleAudit ? subtitleAudit.issues.includes("high-cps") : false;
  const lineWarning = subtitleAudit
    ? subtitleAudit.issues.includes("line-too-long") || subtitleAudit.issues.includes("too-many-lines")
    : false;

  const durationSec = subMeta
    ? Math.max(0, (subMeta.endMs - subMeta.startMs) / 1000).toFixed(1)
    : null;

  const commitTimingEdit = (editedField: "start" | "end") => {
    if (!subMeta || !onEditTiming) return;
    const parsedStart = parseSubtitleTimecode(startDraft);
    const parsedEnd = parseSubtitleTimecode(endDraft);
    if (parsedStart === null || parsedEnd === null) {
      setTimingError(true);
      setStartDraft(formatSubtitleTimecode(subMeta.startMs, subFormat));
      setEndDraft(formatSubtitleTimecode(subMeta.endMs, subFormat));
      return;
    }

    let finalStart = parsedStart;
    let finalEnd = parsedEnd;
    if (finalEnd <= finalStart) {
      if (editedField === "start") {
        // User shifted start time forward before updating end time -> preserve cue duration smoothly
        const prevDuration = Math.max(500, subMeta.endMs - subMeta.startMs);
        finalEnd = finalStart + prevDuration;
        setEndDraft(formatSubtitleTimecode(finalEnd, subFormat));
      } else {
        setTimingError(true);
        setStartDraft(formatSubtitleTimecode(subMeta.startMs, subFormat));
        setEndDraft(formatSubtitleTimecode(subMeta.endMs, subFormat));
        return;
      }
    }

    setTimingError(false);
    if (finalStart !== subMeta.startMs || finalEnd !== subMeta.endMs) {
      onEditTiming(segment.id, finalStart, finalEnd);
    }
  };

  const handleCopy = () => {
    const val = segment.translatedText.trim() || segment.sourceText;
    if (!val) return;
    onCopy(val);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const focusNextCueTextarea = (currentEl: HTMLTextAreaElement) => {
    const row = currentEl.closest("[data-segment-id]");
    const nextRow = row?.nextElementSibling;
    const nextArea = nextRow?.querySelector<HTMLTextAreaElement>("textarea[data-translation-input]");
    if (nextArea) {
      nextArea.focus();
      nextArea.select();
    }
  };

  return (
    <div
      ref={attachRowRef}
      role="listitem"
      aria-setsize={totalCount}
      aria-posinset={virtualIndex !== undefined ? virtualIndex + 1 : undefined}
      data-segment-id={segment.id}
      className="grid grid-cols-1 border-b border-[var(--hibi-border)]/70 transition-colors hover:bg-[var(--hibi-elevated)]/35 md:grid-cols-2 md:divide-x md:divide-[var(--hibi-border)]/70"
    >
      {/* Source Column */}
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--hibi-text-muted)]">
          {subMeta && onEditTiming ? (
            <div className="flex flex-wrap items-center gap-1 font-mono tabular-nums">
              <span className="font-semibold text-[var(--hibi-text)]">#{segment.index + 1}</span>
              <input
                type="text"
                value={startDraft}
                disabled={disabled}
                data-testid={`subtitle-start-${segment.index + 1}`}
                aria-label={translateNow("subtitle_editor.start_time_aria", { index: segment.index + 1 })}
                onChange={(e) => {
                  setStartDraft(e.target.value);
                  setTimingError(false);
                }}
                onBlur={() => commitTimingEdit("start")}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                className={`h-6 w-[98px] rounded border bg-[var(--hibi-input-bg)]/80 px-1.5 text-[11px] text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)] ${
                  timingError ? "border-rose-400" : "border-[var(--hibi-border)]"
                }`}
              />
              <span aria-hidden="true">→</span>
              <input
                type="text"
                value={endDraft}
                disabled={disabled}
                data-testid={`subtitle-end-${segment.index + 1}`}
                aria-label={translateNow("subtitle_editor.end_time_aria", { index: segment.index + 1 })}
                onChange={(e) => {
                  setEndDraft(e.target.value);
                  setTimingError(false);
                }}
                onBlur={() => commitTimingEdit("end")}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                className={`h-6 w-[98px] rounded border bg-[var(--hibi-input-bg)]/80 px-1.5 text-[11px] text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)] ${
                  timingError ? "border-rose-400" : "border-[var(--hibi-border)]"
                }`}
              />
              <span className="ms-1 text-[10.5px] opacity-80">{durationSec}s</span>
            </div>
          ) : (
            <span className="font-mono tabular-nums">
              #{segment.index + 1} · {segment.contextLabel}
            </span>
          )}

          <div className="flex items-center gap-1.5">
            {subMeta ? (
              <span className="font-mono tabular-nums opacity-80">
                {subMeta.cpsSource} CPS
              </span>
            ) : null}
            {subMeta && onEditSource ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => setEditingSource((v) => !v)}
                title={translateNow("subtitle_editor.edit_source_btn")}
                aria-label={translateNow("subtitle_editor.edit_source_btn")}
                className={`inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:opacity-40 ${
                  editingSource
                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "text-[var(--hibi-text-muted)]"
                }`}
              >
                <Pencil className="h-3 w-3" />
              </button>
            ) : null}
            {subMeta ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => onEdit(segment.id, segment.sourceText)}
                title={translateNow("subtitle_editor.copy_source_to_target")}
                aria-label={translateNow("subtitle_editor.copy_source_to_target")}
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:opacity-40"
              >
                <ArrowRight className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        </div>

        {editingSource && onEditSource ? (
          <textarea
            value={segment.sourceText}
            onChange={(e) => onEditSource(segment.id, e.target.value)}
            rows={Math.min(6, Math.max(2, segment.sourceText.split("\n").length))}
            aria-label={translateNow("subtitle_editor.source_textarea_aria", { index: segment.index + 1 })}
            className="hibi-scroll w-full resize-y rounded-lg border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-surface)] px-2 py-1 text-[13px] leading-[1.58] text-[var(--hibi-text)] outline-none"
          />
        ) : (
          <p
            className={`whitespace-pre-wrap break-words text-[13px] leading-[1.58] text-[var(--hibi-text)] ${
              segment.kind === "heading" ? "font-semibold" : "font-normal"
            }`}
          >
            {segment.sourceText}
          </p>
        )}
      </div>

      {/* Translation Column */}
      <div className="flex flex-col gap-1.5 bg-[var(--hibi-input-bg)]/30 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {segment.status === "translating" ? (
              <span className="inline-flex items-center gap-1 text-[var(--hibi-accent-text)]">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>{translateNow("translate.translating")}</span>
              </span>
            ) : segment.status === "done" ? (
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <CheckCircle2 className="h-3 w-3" />
                <span>{segment.edited ? translateNow("common.edited") : translateNow("ui_documents.traduzido")}</span>
              </span>
            ) : segment.status === "skipped" ? (
              <span className="inline-flex items-center gap-1 text-[var(--hibi-text-muted)]">
                <SkipForward className="h-3 w-3" />
                <span>{translateNow("ui_documents.mantido")}{segment.skipReason ?? translateNow("ui_documents.skipped_fallback")})</span>
              </span>
            ) : segment.status === "error" ? (
              <span className="inline-flex items-center gap-1 text-rose-400">
                <AlertTriangle className="h-3 w-3" />
                <span>{translateNow("ui_documents.erro_na_traducao")}</span>
              </span>
            ) : (
              <span className="text-[var(--hibi-text-muted)]">{translateNow("ui_documents.aguardando_traducao")}</span>
            )}

            {cpsTranslated !== null ? (
              <span
                title={
                  cpsWarning
                    ? translateNow("ui_documents.velocidade_de_leitura_acima_de_22_caracter")
                    : translateNow("ui_documents.caracteres_por_segundo_leitura_confortavel")
                }
                className={`font-mono tabular-nums ${
                  cpsWarning ? "font-medium text-amber-400" : "text-[var(--hibi-text-muted)]"
                }`}
              >
                · {cpsTranslated} CPS{cpsWarning ? translateNow("ui_documents.rapida") : ""}
              </span>
            ) : null}

            {subMeta && subtitleAudit && segment.translatedText.trim() ? (
              <span
                className={`font-mono tabular-nums ${
                  lineWarning ? "font-medium text-amber-400" : "text-[var(--hibi-text-muted)]"
                }`}
              >
                · {subtitleAudit.lineCount}L · {subtitleAudit.maxLineChars}/{SUBTITLE_MAX_LINE_CHARS}
              </span>
            ) : null}

            {segment.tmMatch?.applied ? (
              <span
                title={segment.tmMatch.matchedSource}
                className="font-mono tabular-nums text-[var(--hibi-accent-text)]"
              >
                · TM {segment.tmMatch.score}%
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={disabled || segment.status === "translating"}
              onClick={() => onRetranslate(segment.id)}
              title={translateNow("ui_documents.re_traduzir_este_segmento")}
              aria-label={translateNow("ui_documents.re_traduzir_segmento", { v1: segment.index + 1 })}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3 w-3 ${segment.status === "translating" ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              disabled={!segment.translatedText.trim()}
              onClick={handleCopy}
              title={translateNow("ui_documents.copiar_traducao_do_segmento")}
              aria-label={translateNow("ui_documents.copiar_traducao_do_segmento_2", { v1: segment.index + 1 })}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {copied ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
          </div>
        </div>

        {segment.status === "error" && segment.error ? (
          <p className="text-[11px] text-rose-400">{segment.error}</p>
        ) : null}

        {segment.tmMatch &&
        !segment.tmMatch.applied &&
        segment.tmMatch.score >= 80 &&
        segment.translatedText.trim() !== segment.tmMatch.matchedTarget.trim() &&
        onApplyTmMatch ? (
          <div
            data-testid={`tm-suggestion-${segment.index + 1}`}
            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)]/80 px-2.5 py-1.5 text-[11px]"
          >
            <div className="min-w-0 flex-1">
              <span className="font-mono font-medium tabular-nums text-[var(--hibi-accent-text)]">
                {translateNow("ui_documents.tm_suggestion_label", { score: segment.tmMatch.score })}
              </span>
              <span className="mx-1.5 text-[var(--hibi-text-muted)]">·</span>
              <span className="text-[var(--hibi-text)]">{segment.tmMatch.matchedTarget}</span>
            </div>
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                onApplyTmMatch(
                  segment.id,
                  segment.tmMatch?.matchedTarget ?? "",
                  segment.tmMatch?.entryId ?? ""
                )
              }
              className="shrink-0 cursor-pointer whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--hibi-accent-text)] transition-colors hover:bg-[var(--hibi-accent-pill-bg)] disabled:opacity-40"
            >
              {translateNow("ui_documents.tm_apply_btn")}
            </button>
          </div>
        ) : null}

        <textarea
          data-translation-input="true"
          data-testid={`segment-translation-${segment.index + 1}`}
          value={segment.translatedText}
          onChange={(e) => onEdit(segment.id, e.target.value)}
          onBlur={() => {
            if (segment.edited && segment.translatedText.trim()) {
              onCommitToTm?.(segment.id);
            }
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              if (onFocusNextSegment && virtualIndex !== undefined) {
                onFocusNextSegment(virtualIndex);
              } else {
                focusNextCueTextarea(e.currentTarget);
              }
            }
          }}
          disabled={segment.status === "translating"}
          rows={Math.min(8, Math.max(2, segment.sourceText.split("\n").length + (segment.sourceText.length > 90 ? 1 : 0)))}
          placeholder={
            segment.status === "translating"
              ? translateNow("ui_documents.traduzindo_segmento")
              : translateNow("ui_documents.a_traducao_aparecera_aqui_voce_tambem_pode")
          }
          aria-label={translateNow("ui_documents.traducao_do_segmento", { v1: segment.index + 1 })}
          className={`hibi-scroll w-full resize-y rounded-lg border border-transparent bg-transparent px-2 py-1 text-[13px] leading-[1.58] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/50 outline-none transition-colors focus:border-[var(--hibi-accent-pill-border)] focus:bg-[var(--hibi-surface)] ${
            segment.kind === "heading" ? "font-semibold" : "font-normal"
          }`}
        />
      </div>
    </div>
  );
});
