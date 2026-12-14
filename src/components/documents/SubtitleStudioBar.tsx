import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  Subtitles,
  X,
} from "lucide-react";
import { formatShortTiming, serializeSubtitleDocument } from "@/lib/documents/subtitleFormat";
import { serializeAssDocument } from "@/lib/documents/assFormat";
import {
  summarizeSubtitleDeck,
  type SubtitleBilingualOrder,
} from "@/lib/documents/subtitleEditorEngine";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";
import type { ParsedDocument } from "@/types/documents";

interface SubtitleStudioBarProps {
  doc: ParsedDocument;
  bilingual: boolean;
  bilingualOrder: SubtitleBilingualOrder;
  onlyIssues: boolean;
  disabled: boolean;
  onChangeExportMode: (bilingual: boolean, order: SubtitleBilingualOrder) => void;
  onToggleOnlyIssues: () => void;
  onShiftTimings: (deltaMs: number) => void;
  onExportNow: () => void;
  onCopyPreview: (content: string) => void;
}

type ExportLayoutValue = "translated-only" | "translation-first" | "source-first";

export function SubtitleStudioBar({
  doc,
  bilingual,
  bilingualOrder,
  onlyIssues,
  disabled,
  onChangeExportMode,
  onToggleOnlyIssues,
  onShiftTimings,
  onExportNow,
  onCopyPreview,
}: SubtitleStudioBarProps) {
  const { t, formatNumber } = useI18n();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [copiedPreview, setCopiedPreview] = useState(false);

  const summary = useMemo(() => summarizeSubtitleDeck(doc.segments), [doc.segments]);

  const activeLayout: ExportLayoutValue = !bilingual
    ? "translated-only"
    : bilingualOrder;

  const previewContent = useMemo(() => {
    if (!previewOpen) return "";
    if (doc.format === "ass" || doc.format === "ssa") {
      return serializeAssDocument(doc, bilingual, bilingualOrder);
    }
    return serializeSubtitleDocument(doc, bilingual, bilingualOrder);
  }, [bilingual, bilingualOrder, doc, previewOpen]);

  useEffect(() => {
    if (!previewOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setPreviewOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewOpen]);

  const handleLayoutChange = (val: ExportLayoutValue) => {
    if (val === "translated-only") {
      onChangeExportMode(false, bilingualOrder);
    } else {
      onChangeExportMode(true, val);
    }
  };

  return (
    <>
      <div
        data-testid="subtitle-studio-bar"
        className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)]/40 px-4 py-2 text-xs"
      >
        {/* Left: Subtitle Studio Telemetry (unboxed metadata) */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--hibi-text)]">
            <Subtitles className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
            <span>{t("subtitle_editor.studio_title")}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">
            {formatNumber(summary.totalCues)} {t("subtitle_editor.cues_unit")}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">
            {formatShortTiming(summary.totalDurationMs)}
          </span>
          {summary.editedCues > 0 ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-400">
                {t("subtitle_editor.edited_count", { count: summary.editedCues })}
              </span>
            </>
          ) : null}
          {summary.cuesWithIssues > 0 || onlyIssues ? (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                data-testid="subtitle-filter-issues-btn"
                aria-pressed={onlyIssues}
                onClick={onToggleOnlyIssues}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition-colors ${
                  onlyIssues
                    ? "bg-amber-500/20 text-amber-300"
                    : "text-amber-400 hover:bg-amber-500/10"
                }`}
              >
                <AlertTriangle className="h-3 w-3" />
                <span>{t("subtitle_editor.issues_count", { count: summary.cuesWithIssues })}</span>
              </button>
            </>
          ) : null}
        </div>

        {/* Right: Bilingual Export Layout, Global Time Shift & Preview */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="radiogroup"
            aria-label={t("subtitle_editor.export_layout_aria")}
            className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5"
          >
            {(
              [
                { id: "translated-only", label: t("subtitle_editor.layout_translated_only") },
                { id: "translation-first", label: t("subtitle_editor.layout_translation_first") },
                { id: "source-first", label: t("subtitle_editor.layout_source_first") },
              ] satisfies { id: ExportLayoutValue; label: string }[]
            ).map((opt) => {
              const active = activeLayout === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`subtitle-layout-${opt.id}`}
                  onClick={() => handleLayoutChange(opt.id)}
                  className={`cursor-pointer whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums">
            <Clock className="h-3 w-3 text-[var(--hibi-text-muted)]" />
            <button
              type="button"
              disabled={disabled}
              data-testid="subtitle-shift-minus-btn"
              onClick={() => onShiftTimings(-500)}
              title={t("subtitle_editor.shift_minus_tooltip")}
              className="cursor-pointer rounded px-1.5 py-0.5 text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:opacity-40"
            >
              -0.5s
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="subtitle-shift-plus-btn"
              onClick={() => onShiftTimings(500)}
              title={t("subtitle_editor.shift_plus_tooltip")}
              className="cursor-pointer rounded px-1.5 py-0.5 text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:opacity-40"
            >
              +0.5s
            </button>
          </div>

          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="subtitle-preview-export-btn"
            onClick={() => setPreviewOpen(true)}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>{t("subtitle_editor.preview_export_btn")}</span>
          </Button>
        </div>
      </div>

      {previewOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("subtitle_editor.preview_modal_title")}
          data-testid="subtitle-preview-modal"
          onClick={() => setPreviewOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-bg)] shadow-2xl"
          >
            <header className="flex items-center justify-between gap-3 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-[var(--hibi-text)]">
                  {t("subtitle_editor.preview_modal_title")}
                </h3>
                <p className="text-[11px] text-[var(--hibi-text-muted)]">
                  {doc.fileName} · {doc.format.toUpperCase()} ·{" "}
                  {bilingual
                    ? bilingualOrder === "source-first"
                      ? t("subtitle_editor.layout_source_first")
                      : t("subtitle_editor.layout_translation_first")
                    : t("subtitle_editor.layout_translated_only")}
                </p>
              </div>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setPreviewOpen(false)}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            <pre
              data-testid="subtitle-preview-code"
              className="hibi-scroll min-h-[260px] flex-1 overflow-auto bg-[var(--hibi-input-bg)]/60 p-4 font-mono text-xs leading-relaxed text-[var(--hibi-text)] whitespace-pre-wrap"
            >
              {previewContent}
            </pre>

            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3">
              <span className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                {formatNumber(summary.totalCues)} {t("subtitle_editor.cues_unit")} ·{" "}
                {formatNumber(previewContent.length)} {t("doc_cost.chars_unit")}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    onCopyPreview(previewContent);
                    setCopiedPreview(true);
                    window.setTimeout(() => setCopiedPreview(false), 1400);
                  }}
                >
                  {copiedPreview ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedPreview ? t("common.copied") : t("translate.copy")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  data-testid="subtitle-preview-save-btn"
                  onClick={() => {
                    setPreviewOpen(false);
                    onExportNow();
                  }}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{t("common.export")} {doc.format.toUpperCase()}</span>
                </Button>
              </div>
            </footer>
          </div>
        </div>
      ) : null}
    </>
  );
}
