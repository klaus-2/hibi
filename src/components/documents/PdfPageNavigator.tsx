import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  ScanText,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";
import type { PdfPageSummary } from "@/types/documents";

interface PdfPageNavigatorProps {
  docId: string;
  rawBytes?: Uint8Array;
  pages: readonly PdfPageSummary[];
  /** `null` means showing all pages (or all pages in the active range). */
  activePage: number | null;
  onSelectPage: (page: number | null) => void;
  pageRangeInput: string;
  onPageRangeInputChange: (value: string) => void;
  selectedPages: readonly number[];
  pageRangeError: string | null;
  previewOpen: boolean;
  onTogglePreview: () => void;
  onSendPageToOcr: (pageNumber: number) => void;
  ocrBusyPage: number | null;
  disabled?: boolean;
}

const MAX_INLINE_PAGE_BUTTONS = 10;

export function PdfPageNavigator({
  pages,
  activePage,
  onSelectPage,
  pageRangeInput,
  onPageRangeInputChange,
  selectedPages,
  pageRangeError,
  previewOpen,
  onTogglePreview,
  onSendPageToOcr,
  ocrBusyPage,
  disabled = false,
}: PdfPageNavigatorProps) {
  const { t } = useI18n();
  const totalPages = pages.length;
  if (totalPages === 0) return null;

  const selectedSet = new Set<number>(selectedPages);
  const hasRangeSubset =
    pageRangeInput.trim().length > 0 &&
    !pageRangeError &&
    selectedPages.length > 0 &&
    selectedPages.length < totalPages;

  const currentFocusPage = activePage ?? selectedPages[0] ?? 1;
  const activeSummary = pages.find((p) => p.pageNumber === currentFocusPage) ?? pages[0];

  const goPrev = () => {
    if (activePage === null) {
      onSelectPage(1);
      return;
    }
    if (activePage > 1) {
      onSelectPage(activePage - 1);
    }
  };

  const goNext = () => {
    if (activePage === null) {
      onSelectPage(Math.min(2, totalPages));
      return;
    }
    if (activePage < totalPages) {
      onSelectPage(activePage + 1);
    }
  };

  return (
    <div
      data-testid="pdf-page-navigator"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)]/35 px-4 py-2 text-xs"
    >
      {/* Page switcher */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {totalPages > 1 ? (
          <>
            <button
              type="button"
              data-testid="pdf-page-all"
              onClick={() => onSelectPage(null)}
              aria-pressed={activePage === null}
              className={`cursor-pointer whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium tabular-nums transition-colors ${
                activePage === null
                  ? "bg-[var(--hibi-surface)] text-[var(--hibi-text)] shadow-xs ring-1 ring-[var(--hibi-border-strong)]"
                  : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-input-bg)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {t("ui_documents.pdf_all_pages", { count: totalPages })}
            </button>

            <div className="flex items-center gap-0.5 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/60 p-0.5">
              <button
                type="button"
                onClick={goPrev}
                disabled={activePage !== null && activePage <= 1}
                aria-label={t("ui_documents.pdf_prev_page")}
                title={t("ui_documents.pdf_prev_page")}
                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>

              {totalPages <= MAX_INLINE_PAGE_BUTTONS ? (
                pages.map((p) => {
                  const isActive = activePage === p.pageNumber;
                  const inRange = !hasRangeSubset || selectedSet.has(p.pageNumber);
                  const allDone =
                    p.translatableSegments > 0 && p.translatedSegments >= p.translatableSegments;
                  const hasErrors = p.errorSegments > 0;
                  const statusDotColor = hasErrors
                    ? "bg-rose-400"
                    : allDone
                      ? "bg-emerald-400"
                      : p.isEmpty
                        ? "bg-amber-400"
                        : null;

                  return (
                    <button
                      key={p.pageNumber}
                      type="button"
                      data-testid={`pdf-page-btn-${p.pageNumber}`}
                      onClick={() => onSelectPage(p.pageNumber)}
                      aria-pressed={isActive}
                      title={t("ui_documents.pdf_page_progress_title", {
                        page: p.pageNumber,
                        done: p.translatedSegments,
                        total: p.translatableSegments,
                      })}
                      className={`relative flex h-6 min-w-[26px] cursor-pointer items-center justify-center gap-1 rounded px-1.5 font-mono text-[11px] tabular-nums transition-colors ${
                        isActive
                          ? "bg-[var(--hibi-accent)] font-semibold text-[var(--hibi-accent-fg)]"
                          : inRange
                            ? "text-[var(--hibi-text)] hover:bg-[var(--hibi-surface)]"
                            : "text-[var(--hibi-text-muted)]/45 hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text-muted)]"
                      }`}
                    >
                      <span>{p.pageNumber}</span>
                      {statusDotColor ? (
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${
                            isActive ? "bg-current opacity-85" : statusDotColor
                          }`}
                        />
                      ) : null}
                    </button>
                  );
                })
              ) : (
                <select
                  aria-label={t("ui_documents.pdf_page_label", { page: currentFocusPage })}
                  value={activePage ?? ""}
                  onChange={(e) => {
                    const val = e.target.value;
                    onSelectPage(val ? Number(val) : null);
                  }}
                  className="h-6 rounded bg-transparent px-1.5 font-mono text-[11px] tabular-nums text-[var(--hibi-text)] outline-none"
                >
                  <option value="">{t("ui_documents.pdf_all_pages", { count: totalPages })}</option>
                  {pages.map((p) => (
                    <option key={p.pageNumber} value={p.pageNumber}>
                      {t("ui_documents.pdf_page_short", { page: p.pageNumber })} ({p.translatedSegments}/
                      {p.translatableSegments})
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={goNext}
                disabled={activePage !== null && activePage >= totalPages}
                aria-label={t("ui_documents.pdf_next_page")}
                title={t("ui_documents.pdf_next_page")}
                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </>
        ) : null}

        {/* Active page summary telemetry */}
        {activePage !== null && activeSummary ? (
          <span className="hidden font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)] sm:inline">
            {activeSummary.isEmpty
              ? t("ui_documents.pdf_page_empty_scanned", { page: activeSummary.pageNumber })
              : `${activeSummary.translatedSegments}/${activeSummary.translatableSegments} ${t("ui_documents.segmentos")}`}
          </span>
        ) : null}
      </div>

      {/* Right side: Page-range selector + Preview toggle + OCR page trigger */}
      <div className="flex flex-wrap items-center gap-2">
        {totalPages > 1 ? (
          <div className="flex items-center gap-1.5">
            <label
              htmlFor="hibi-pdf-page-range"
              className="text-[11px] text-[var(--hibi-text-muted)]"
            >
              {t("ui_documents.pdf_range_label")}
            </label>
            <div className="relative flex items-center">
              <input
                id="hibi-pdf-page-range"
                data-testid="pdf-page-range-input"
                type="text"
                dir="ltr"
                disabled={disabled}
                value={pageRangeInput}
                onChange={(e) => onPageRangeInputChange(e.target.value)}
                placeholder={t("ui_documents.pdf_range_placeholder")}
                aria-invalid={Boolean(pageRangeError)}
                className={`h-7 w-28 rounded-md border bg-[var(--hibi-input-bg)] px-2 pe-6 font-mono text-[11px] tabular-nums text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/55 outline-none transition-colors ${
                  pageRangeError
                    ? "border-rose-500/60 focus:border-rose-400"
                    : "border-[var(--hibi-border)] focus:border-[var(--hibi-accent)]"
                }`}
              />
              {pageRangeInput ? (
                <button
                  type="button"
                  onClick={() => onPageRangeInputChange("")}
                  aria-label={t("common.clear")}
                  className="absolute end-1.5 cursor-pointer text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </div>
            {pageRangeError ? (
              <span className="text-[10.5px] text-rose-400" role="alert">
                {pageRangeError}
              </span>
            ) : hasRangeSubset ? (
              <span
                data-testid="pdf-range-active-badge"
                className="font-mono text-[10.5px] tabular-nums text-[var(--hibi-accent-text)]"
              >
                {t("ui_documents.pdf_range_active", {
                  selected: selectedPages.length,
                  total: totalPages,
                })}
              </span>
            ) : null}
          </div>
        ) : null}

        <Button
          size="sm"
          variant={previewOpen ? "secondary" : "ghost"}
          data-testid="pdf-preview-toggle"
          onClick={onTogglePreview}
          aria-pressed={previewOpen}
          className="h-7 px-2 text-[11px]"
        >
          {previewOpen ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">{t("ui_documents.pdf_preview_toggle")}</span>
        </Button>

        {activeSummary?.isEmpty && !previewOpen ? (
          <Button
            size="sm"
            variant="ghost"
            data-testid="pdf-send-page-ocr"
            disabled={ocrBusyPage !== null}
            onClick={() => onSendPageToOcr(currentFocusPage)}
            className="h-7 px-2 text-[11px]"
          >
            {ocrBusyPage === currentFocusPage ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ScanText className="h-3.5 w-3.5" />
            )}
            <span>{t("ui_documents.pdf_send_page_ocr", { page: currentFocusPage })}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

interface PdfPagePreviewPaneProps {
  docId: string;
  rawBytes?: Uint8Array;
  pageNumber: number;
  pageCount: number;
  onSelectPage: (page: number) => void;
  onSendPageToOcr: (pageNumber: number) => void;
  ocrBusyPage: number | null;
}

export function PdfPagePreviewPane({
  docId,
  rawBytes,
  pageNumber,
  pageCount,
  onSelectPage,
  onSendPageToOcr,
  ocrBusyPage,
}: PdfPagePreviewPaneProps) {
  const { t } = useI18n();
  const cacheRef = useRef<Map<string, { dataUrl: string; width: number; height: number }>>(new Map());
  const [rendered, setRendered] = useState<{ dataUrl: string; width: number; height: number } | null>(
    null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    cacheRef.current.clear();
  }, [docId]);

  useEffect(() => {
    if (!rawBytes || rawBytes.byteLength === 0) {
      setRendered(null);
      return;
    }

    const cacheKey = `${docId}:${pageNumber}`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setRendered(cached);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    void import("@/lib/documents/pdfFormat")
      .then(({ renderPdfPageToDataUrl }) =>
        renderPdfPageToDataUrl(rawBytes, pageNumber, { scale: 1.15, maxWidth: 420 })
      )
      .then((res) => {
        if (cancelled) return;
        cacheRef.current.set(cacheKey, res);
        setRendered(res);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [docId, pageNumber, rawBytes]);

  return (
    <aside
      data-testid="pdf-page-preview-pane"
      aria-label={t("ui_documents.pdf_preview_toggle")}
      className="flex w-full shrink-0 flex-col border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)]/40 lg:w-[276px] lg:border-b-0 lg:border-e"
    >
      <div className="flex items-center justify-between border-b border-[var(--hibi-border)] px-3 py-1.5 text-[11px] text-[var(--hibi-text-muted)]">
        <span className="font-mono font-medium tabular-nums text-[var(--hibi-text)]">
          {t("ui_documents.pdf_page_label", { page: pageNumber })} / {pageCount}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            disabled={pageNumber <= 1}
            onClick={() => onSelectPage(pageNumber - 1)}
            aria-label={t("ui_documents.pdf_prev_page")}
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded hover:bg-[var(--hibi-elevated)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={pageNumber >= pageCount}
            onClick={() => onSelectPage(pageNumber + 1)}
            aria-label={t("ui_documents.pdf_next_page")}
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded hover:bg-[var(--hibi-elevated)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="hibi-scroll flex min-h-[200px] flex-1 flex-col items-center justify-start gap-2.5 p-3">
        {loading ? (
          <div className="flex h-48 w-full items-center justify-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/40 text-xs text-[var(--hibi-text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : error ? (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-[11px] text-rose-300">
            {error}
          </div>
        ) : rendered ? (
          <img
            src={rendered.dataUrl}
            alt={t("ui_documents.pdf_page_label", { page: pageNumber })}
            data-testid="pdf-page-preview-image"
            className="w-full rounded-lg border border-[var(--hibi-border)] bg-white shadow-sm"
          />
        ) : null}

        <Button
          size="sm"
          variant="secondary"
          data-testid="pdf-send-page-ocr"
          disabled={ocrBusyPage !== null}
          onClick={() => onSendPageToOcr(pageNumber)}
          className="w-full justify-center text-[11px]"
        >
          {ocrBusyPage === pageNumber ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ScanText className="h-3.5 w-3.5" />
          )}
          <span>{t("ui_documents.pdf_send_page_ocr", { page: pageNumber })}</span>
        </Button>
      </div>
    </aside>
  );
}
