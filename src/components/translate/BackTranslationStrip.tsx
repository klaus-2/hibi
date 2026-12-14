import { memo, useState } from "react";
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Copy,
  Loader2,
  RotateCw,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  formatLatencyMs,
  type ComparisonBackTranslationState,
} from "@/lib/comparisonSupervisor";
import { useI18n } from "@/lib/i18n/useI18n";

interface BackTranslationStripProps {
  state: ComparisonBackTranslationState;
  targetLangName: string;
  onRetry: () => void;
  onDismiss: () => void;
  onCopy: (text: string) => void;
}

export const BackTranslationStrip = memo(function BackTranslationStrip({
  state,
  targetLangName,
  onRetry,
  onDismiss,
  onCopy,
}: BackTranslationStripProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const fidelity = state.fidelity;
  const verdictLabel =
    fidelity?.verdict === "high"
      ? t("ui_translate.bt_fidelity_high")
      : fidelity?.verdict === "moderate"
        ? t("ui_translate.bt_fidelity_moderate")
        : t("ui_translate.bt_fidelity_drift");

  const verdictToneClass =
    fidelity?.verdict === "high"
      ? "text-emerald-400"
      : fidelity?.verdict === "moderate"
        ? "text-amber-400"
        : "text-rose-400";

  const handleCopy = () => {
    if (!state.backTranslation.trim()) return;
    onCopy(state.backTranslation);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div
      data-testid={`back-translation-strip-${state.targetKey}`}
      data-bt-status={state.status}
      className="border-t border-[var(--hibi-border)]/70 bg-[var(--hibi-input-bg)]/45 px-3.5 py-2.5"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] tabular-nums">
          <ArrowLeftRight className="h-3 w-3 shrink-0 text-[var(--hibi-accent-text)]" />
          <span className="font-semibold text-[var(--hibi-text)]">
            {t("translate.back_translate")}
          </span>
          {targetLangName ? (
            <span className="text-[var(--hibi-text-muted)]">· {targetLangName}</span>
          ) : null}
          {state.status === "SUCCESS" && fidelity ? (
            <>
              <span aria-hidden="true" className="text-[var(--hibi-text-muted)]">
                ·
              </span>
              <span
                data-testid={`bt-fidelity-${state.targetKey}`}
                className={`font-medium ${verdictToneClass}`}
              >
                {t("ui_translate.bt_fidelity_score", {
                  percent: fidelity.scorePercent,
                  verdict: verdictLabel,
                })}
              </span>
            </>
          ) : null}
          {state.status === "SUCCESS" && state.latencyMs !== null ? (
            <span className="text-[var(--hibi-text-muted)]">
              · {formatLatencyMs(state.latencyMs)}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {state.status === "SUCCESS" ? (
            <Button
              size="icon"
              variant="ghost"
              onClick={handleCopy}
              title={t("ui_translate.bt_copy")}
              aria-label={t("ui_translate.bt_copy")}
              className="h-5 w-5"
            >
              {copied ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </Button>
          ) : null}
          {state.status !== "LOADING" ? (
            <Button
              size="icon"
              variant="ghost"
              onClick={onRetry}
              title={t("ui_translate.bt_rerun")}
              aria-label={t("ui_translate.bt_rerun")}
              className="h-5 w-5"
            >
              <RotateCw className="h-3 w-3" />
            </Button>
          ) : null}
          <Button
            size="icon"
            variant="ghost"
            onClick={onDismiss}
            title={t("common.close")}
            aria-label={t("ui_translate.bt_close")}
            className="h-5 w-5"
          >
            <X className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {state.status === "LOADING" ? (
        state.streaming && state.backTranslation.length > 0 ? (
          <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--hibi-text)]/90 select-text">
            {state.backTranslation}
            <span
              aria-hidden="true"
              className="ml-0.5 inline-block h-[0.95em] w-[2px] animate-pulse bg-[var(--hibi-accent)] align-[-0.12em]"
            />
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
            <Loader2 className="h-3 w-3 animate-spin text-[var(--hibi-accent-text)]" />
            <span>{t("ui_translate.bt_loading")}</span>
          </div>
        )
      ) : state.status === "FAILURE" ? (
        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--hibi-danger)]">
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{state.error || t("ui_translate.provider_failed_fallback")}</span>
          </span>
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 cursor-pointer font-medium text-[var(--hibi-accent-text)] hover:underline"
          >
            {t("common.retry")}
          </button>
        </div>
      ) : state.status === "SUCCESS" ? (
        <div
          data-testid={`bt-output-${state.targetKey}`}
          className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--hibi-text)]/90 select-text"
        >
          {fidelity && fidelity.spans.length > 0
            ? fidelity.spans.map((span, idx) =>
                span.kind !== "consensus" ? (
                  <mark
                    key={idx}
                    data-diff-kind={span.kind}
                    title={t("ui_translate.bt_drift_tooltip")}
                    className="rounded-[3px] border-b border-amber-400/50 bg-amber-400/14 px-0.5 text-[var(--hibi-text)]"
                  >
                    {span.text}
                  </mark>
                ) : (
                  <span key={idx}>{span.text}</span>
                )
              )
            : state.backTranslation}
        </div>
      ) : null}
    </div>
  );
});
