import { useState } from "react";
import { Calculator, ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import {
  formatUsdEstimate,
  type CustomCostRateOverride,
  type DocumentCostEstimate,
} from "@/lib/documents/costEstimator";
import { useI18n } from "@/lib/i18n/useI18n";

interface DocumentCostEstimateBarProps {
  estimate: DocumentCostEstimate;
  customRate: CustomCostRateOverride | null;
  onChangeCustomRate: (next: CustomCostRateOverride | null) => void;
}

export function DocumentCostEstimateBar({
  estimate,
  customRate,
  onChangeCustomRate,
}: DocumentCostEstimateBarProps) {
  const { t, formatNumber } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const freeLabel = t("doc_cost.free_label");
  const formattedTotal = formatUsdEstimate(estimate.estimatedTotalCostUsd, freeLabel);
  const formattedSaved = formatUsdEstimate(estimate.savedCostUsdFromCache, freeLabel);

  const isFree = estimate.pricing.unit === "free" || estimate.estimatedTotalCostUsd <= 0;

  return (
    <div
      data-testid="doc-cost-estimate-bar"
      className="border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)]/90 px-4 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] tabular-nums text-[var(--hibi-text-muted)]">
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--hibi-text)]">
            <Calculator className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
            <span>{t("doc_cost.title")}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span data-testid="doc-cost-chars" className="font-mono text-[var(--hibi-text)]">
            {formatNumber(estimate.inputChars)} {t("doc_cost.chars_unit")}
          </span>
          <span aria-hidden="true">·</span>
          <span data-testid="doc-cost-tokens" className="font-mono">
            ~{formatNumber(estimate.inputTokens + estimate.estimatedOutputTokens)}{" "}
            {t("doc_cost.tokens_unit")}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">
            {formatNumber(estimate.estimatedApiCalls)} {t("doc_cost.batches_unit")}
          </span>
          {estimate.cachedSegments > 0 ? (
            <>
              <span aria-hidden="true">·</span>
              <span data-testid="doc-cost-cache-savings" className="text-emerald-400">
                {t("doc_cost.cached_segments", { count: estimate.cachedSegments })}
              </span>
            </>
          ) : null}
          {estimate.skippedSegments > 0 ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{t("doc_cost.skipped_segments", { count: estimate.skippedSegments })}</span>
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
            <span className="max-w-[180px] truncate text-[11px] text-[var(--hibi-text-muted)]">
              {estimate.modelName ? `${estimate.providerName} · ${estimate.modelName}` : estimate.providerName}
            </span>
            <span aria-hidden="true" className="text-[var(--hibi-text-muted)]">
              ·
            </span>
            <span
              data-testid="doc-cost-total"
              title={
                isFree
                  ? undefined
                  : estimate.pricing.isEstimatedFallback
                    ? t("doc_cost.rate_fallback_note")
                    : t("doc_cost.rate_reference_note")
              }
              className={`font-semibold ${
                isFree ? "text-emerald-400" : "text-[var(--hibi-accent-text)]"
              }`}
            >
              {isFree || formattedTotal.startsWith("~") || formattedTotal.startsWith("<")
                ? formattedTotal
                : `~${formattedTotal}`}
            </span>
          </div>

          <button
            type="button"
            data-testid="doc-cost-details-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
          >
            <span>{t("doc_cost.details_btn")}</span>
            {expanded ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
        </div>
      </div>

      {expanded ? (
        <div
          data-testid="doc-cost-details-panel"
          className="mt-2.5 grid grid-cols-1 gap-3 border-t border-[var(--hibi-border)] pt-2.5 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--hibi-text-muted)]">
              {t("doc_cost.metric_billable")}
            </div>
            <div className="font-mono text-xs font-semibold tabular-nums text-[var(--hibi-text)]">
              {formatNumber(estimate.billableSegments)} / {formatNumber(estimate.totalSegments)}{" "}
              {t("doc_cost.segments_unit")}
            </div>
            <div className="font-mono text-[10.5px] tabular-nums text-[var(--hibi-text-muted)]">
              {formatNumber(estimate.inputChars)} → ~{formatNumber(estimate.estimatedOutputChars)}{" "}
              {t("doc_cost.chars_unit")}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--hibi-text-muted)]">
              {t("doc_cost.metric_tokens")}
            </div>
            <div className="font-mono text-xs font-semibold tabular-nums text-[var(--hibi-text)]">
              {t("doc_cost.tokens_in_out", {
                input: formatNumber(estimate.inputTokens),
                output: formatNumber(estimate.estimatedOutputTokens),
              })}
            </div>
            <div className="text-[10.5px] text-[var(--hibi-text-muted)]">
              {t("doc_cost.tokens_note")}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--hibi-text-muted)]">
              {t("doc_cost.metric_rate")}
            </div>
            <div className="font-mono text-xs font-semibold tabular-nums text-[var(--hibi-text)]">
              {estimate.pricing.unit === "free"
                ? t("doc_cost.rate_free")
                : estimate.pricing.unit === "per-1m-chars"
                  ? t("doc_cost.rate_per_1m_chars", {
                      rate: `$${estimate.pricing.inputUsdPer1M.toFixed(2)}`,
                    })
                  : t("doc_cost.rate_per_1m_tokens", {
                      input: `$${estimate.pricing.inputUsdPer1M.toFixed(2)}`,
                      output: `$${estimate.pricing.outputUsdPer1M.toFixed(2)}`,
                    })}
            </div>
            {estimate.savedCharsFromCache > 0 ? (
              <div className="font-mono text-[10.5px] tabular-nums text-emerald-400">
                {t("doc_cost.cache_saved_line", {
                  chars: formatNumber(estimate.savedCharsFromCache),
                  cost: formattedSaved,
                })}
              </div>
            ) : (
              <div className="text-[10.5px] text-[var(--hibi-text-muted)]">
                {estimate.pricing.isEstimatedFallback
                  ? t("doc_cost.rate_fallback_note")
                  : t("doc_cost.rate_reference_note")}
              </div>
            )}
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--hibi-text-muted)]">
              <span>{t("doc_cost.custom_rate_label")}</span>
              {customRate ? (
                <button
                  type="button"
                  onClick={() => onChangeCustomRate(null)}
                  className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-[var(--hibi-accent-text)] hover:underline"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  <span>{t("common.reset")}</span>
                </button>
              ) : null}
            </div>
            <div className={estimate.pricing.unit === "per-1m-chars" ? "grid grid-cols-1 gap-1.5" : "grid grid-cols-2 gap-1.5"}>
              <input
                type="number"
                min={0}
                step={0.05}
                data-testid="doc-cost-custom-in"
                aria-label={t("doc_cost.custom_in_aria")}
                placeholder={t("doc_cost.custom_in_placeholder")}
                value={customRate ? String(customRate.inputUsdPer1M) : ""}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    if (!customRate || customRate.outputUsdPer1M <= 0) {
                      onChangeCustomRate(null);
                    } else {
                      onChangeCustomRate({ inputUsdPer1M: 0, outputUsdPer1M: customRate.outputUsdPer1M });
                    }
                    return;
                  }
                  const val = Number.parseFloat(raw);
                  if (!Number.isFinite(val) || val < 0) return;
                  onChangeCustomRate({
                    inputUsdPer1M: val,
                    outputUsdPer1M: customRate?.outputUsdPer1M ?? 0,
                  });
                }}
                className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 font-mono text-[11px] tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
              {estimate.pricing.unit !== "per-1m-chars" ? (
                <input
                  type="number"
                  min={0}
                  step={0.05}
                  data-testid="doc-cost-custom-out"
                  aria-label={t("doc_cost.custom_out_aria")}
                  placeholder={t("doc_cost.custom_out_placeholder")}
                  value={customRate ? String(customRate.outputUsdPer1M) : ""}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (!raw) {
                      if (!customRate || customRate.inputUsdPer1M <= 0) {
                        onChangeCustomRate(null);
                      } else {
                        onChangeCustomRate({ inputUsdPer1M: customRate.inputUsdPer1M, outputUsdPer1M: 0 });
                      }
                      return;
                    }
                    const val = Number.parseFloat(raw);
                    if (!Number.isFinite(val) || val < 0) return;
                    onChangeCustomRate({
                      inputUsdPer1M: customRate?.inputUsdPer1M ?? 0,
                      outputUsdPer1M: val,
                    });
                  }}
                  className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 font-mono text-[11px] tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                />
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
