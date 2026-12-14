import { memo, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowUpLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  RotateCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { ServiceBadgeIcon } from "@/components/services/ServiceDockBar";
import { BackTranslationStrip } from "@/components/translate/BackTranslationStrip";
import { Button } from "@/components/ui/Button";
import type { CardDiffAnalysis } from "@/lib/comparisonIntelligence";
import {
  DEFAULT_COMPARISON_TIMEOUT_MS,
  computeTranslationDiff,
  formatLatencyMs,
  type ComparisonBackTranslationState,
  type ComparisonCardState,
} from "@/lib/comparisonSupervisor";
import { openExternalUrl } from "@/lib/tauri";
import type { ServiceMeta } from "@/types/hibi";
import { translateNow } from "@/lib/i18n/useI18n";

interface ComparisonCardProps {
  card: ComparisonCardState;
  service: ServiceMeta | undefined;
  primaryTranslation: string;
  highlightDiff: boolean;
  diffAnalysis?: CardDiffAnalysis | null;
  backTranslation?: ComparisonBackTranslationState | null;
  backTargetLangName?: string;
  isFastest: boolean;
  isSpeaking: boolean;
  isCopied: boolean;
  timeoutMs?: number;
  onRetry: (serviceId: number) => void;
  onPromote: (card: ComparisonCardState) => void;
  onCopy: (card: ComparisonCardState) => void;
  onSpeak: (card: ComparisonCardState) => void;
  onBackTranslate?: (card: ComparisonCardState) => void;
  onDismissBackTranslation?: (serviceId: number) => void;
  onCopyBackTranslation?: (text: string, label: string) => void;
  onManageServices: () => void;
}

function useLiveElapsedMs(active: boolean, startedAt: number | null): number {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!active || startedAt === null) {
      setElapsed(0);
      return;
    }
    const update = () => setElapsed(Math.max(0, Date.now() - startedAt));
    update();
    const timer = window.setInterval(update, 100);
    return () => window.clearInterval(timer);
  }, [active, startedAt]);

  return elapsed;
}

export const ComparisonCard = memo(function ComparisonCard({
  card,
  service,
  primaryTranslation,
  highlightDiff,
  diffAnalysis = null,
  backTranslation = null,
  backTargetLangName = "",
  isFastest,
  isSpeaking,
  isCopied,
  timeoutMs = DEFAULT_COMPARISON_TIMEOUT_MS,
  onRetry,
  onPromote,
  onCopy,
  onSpeak,
  onBackTranslate,
  onDismissBackTranslation,
  onCopyBackTranslation,
  onManageServices,
}: ComparisonCardProps) {
  const liveElapsedMs = useLiveElapsedMs(card.status === "LOADING", card.startedAt);

  const fallbackDiffSpans = useMemo(() => {
    if (
      diffAnalysis ||
      card.status !== "SUCCESS" ||
      !highlightDiff ||
      !primaryTranslation.trim()
    ) {
      return null;
    }
    return computeTranslationDiff(primaryTranslation, card.translation);
  }, [card.status, card.translation, diffAnalysis, highlightDiff, primaryTranslation]);

  const timeoutSec = Math.round(timeoutMs / 1000);
  const elapsedSecText = `${(liveElapsedMs / 1000).toFixed(1)}s / ${timeoutSec}s`;

  const cardSurfaceClass =
    card.status === "FAILURE"
      ? "border-rose-400/35 bg-rose-500/[0.04]"
      : card.status === "LOADING"
        ? "border-[var(--hibi-accent-pill-border)]/70 bg-[var(--hibi-elevated)]/65"
        : "border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/65";

  const showConsensusSpans =
    card.status === "SUCCESS" &&
    highlightDiff &&
    diffAnalysis !== null &&
    diffAnalysis.spans.length > 0;

  const hasDiffHighlights =
    showConsensusSpans &&
    (diffAnalysis.divergentCount > 0 || diffAnalysis.uniqueCount > 0);

  return (
    <article
      data-testid={`comparison-card-${card.serviceId}`}
      data-service-id={card.serviceId}
      data-card-status={card.status}
      data-card-streaming={card.streaming ? "true" : "false"}
      data-card-generation={card.generation}
      className={`flex min-h-[176px] flex-col overflow-hidden rounded-xl border transition-colors ${cardSurfaceClass}`}
    >
      {/* Card Header: Provider identity + explicit status indicator */}
      <header className="flex items-center justify-between gap-2 border-b border-[var(--hibi-border)]/70 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {service ? <ServiceBadgeIcon svc={service} size="sm" /> : null}
          <span className="truncate text-xs font-semibold text-[var(--hibi-text)]">
            {card.serviceName}
          </span>
          {card.isAi && card.modelLabel ? (
            <span className="hidden truncate font-mono text-[10px] text-[var(--hibi-text-muted)] @[340px]:inline">
              · {card.modelLabel}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums">
          {card.status === "LOADING" ? (
            <>
              {card.streaming ? (
                <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--hibi-accent)]" />
              ) : (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--hibi-accent-text)]" />
              )}
              <span className="font-medium text-[var(--hibi-accent-text)]">
                {translateNow("ui_translate.carregando")}
              </span>
              <span className="text-[var(--hibi-text-muted)]">· {elapsedSecText}</span>
            </>
          ) : card.status === "SUCCESS" ? (
            <>
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              <span className="font-medium text-emerald-400">
                {translateNow("ui_translate.sucesso")}
              </span>
              {card.latencyMs !== null ? (
                <span className="text-[var(--hibi-text-muted)]">
                  · {formatLatencyMs(card.latencyMs)}
                </span>
              ) : null}
              {isFastest ? (
                <span className="hidden font-medium text-[var(--hibi-accent-text)] sm:inline">
                  {translateNow("ui_translate.mais_rapido")}
                </span>
              ) : null}
            </>
          ) : card.status === "FAILURE" ? (
            <>
              <AlertCircle className="h-3.5 w-3.5 text-[var(--hibi-danger)]" />
              <span className="font-medium text-[var(--hibi-danger)]">
                {card.timedOut
                  ? translateNow("ui_translate.timeout_s", { timeoutSec: timeoutSec })
                  : translateNow("ui_translate.falha")}
              </span>
              {card.latencyMs !== null ? (
                <span className="text-[var(--hibi-text-muted)]">
                  · {formatLatencyMs(card.latencyMs)}
                </span>
              ) : null}
            </>
          ) : (
            <>
              <Clock className="h-3.5 w-3.5 text-[var(--hibi-text-muted)]/75" />
              <span className="text-[var(--hibi-text-muted)]">
                {translateNow("ui_translate.aguardando")}
              </span>
            </>
          )}
        </div>
      </header>

      {/* Card Body */}
      <div className="hibi-scroll flex max-h-[185px] min-h-0 flex-1 flex-col overflow-y-auto px-3.5 py-3">
        {card.status === "LOADING" ? (
          card.streaming && card.translation.length > 0 ? (
            <div
              data-testid={`comparison-output-${card.serviceId}`}
              data-streaming="true"
              aria-live="polite"
              aria-busy="true"
              className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.58] text-[var(--hibi-text)] select-text"
            >
              {card.translation}
              <span
                aria-hidden="true"
                className="ml-0.5 inline-block h-[1em] w-[2px] animate-pulse bg-[var(--hibi-accent)] align-[-0.15em]"
              />
            </div>
          ) : (
            <div className="flex flex-1 flex-col justify-between gap-3 py-0.5" aria-busy="true">
              <div className="space-y-2">
                <div className="h-3 w-[88%] animate-pulse rounded bg-[var(--hibi-border)]/80" />
                <div className="h-3 w-[72%] animate-pulse rounded bg-[var(--hibi-border)]/60" />
                <div className="h-3 w-[46%] animate-pulse rounded bg-[var(--hibi-border)]/45" />
              </div>
              <p className="text-[11px] text-[var(--hibi-text-muted)]">
                {translateNow("ui_translate.executando_em_paralelo_com_isolamento_limi")} {timeoutSec}s)...
              </p>
            </div>
          )
        ) : card.status === "FAILURE" ? (
          <div className="flex flex-1 flex-col justify-between gap-2.5">
            <p className="text-xs leading-relaxed text-[var(--hibi-text)]/90">
              {card.error || translateNow("ui_translate.provider_failed_fallback")}
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onRetry(card.serviceId)}
                className="h-7 rounded-full px-2.5 text-[11px]"
              >
                <RotateCw className="h-3 w-3" />
                <span>{translateNow("common.retry")}</span>
              </Button>
              {card.isAi ? (
                <button
                  type="button"
                  onClick={onManageServices}
                  className="cursor-pointer text-[11px] text-[var(--hibi-accent-text)] hover:underline"
                >
                  {translateNow("ui_translate.configurar_ia")}
                </button>
              ) : null}
            </div>
          </div>
        ) : card.status === "SUCCESS" ? (
          <div
            data-testid={`comparison-output-${card.serviceId}`}
            className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.58] text-[var(--hibi-text)] select-text"
          >
            {showConsensusSpans
              ? diffAnalysis.spans.map((span, idx) =>
                  span.kind === "divergent" ? (
                    <mark
                      key={idx}
                      data-diff-kind="divergent"
                      title={translateNow("ui_translate.diff_divergent_tooltip", {
                        count: span.agreementCount,
                        total: span.totalProviders,
                      })}
                      className="rounded-[3px] border-b border-amber-400/45 bg-amber-400/14 px-0.5 text-[var(--hibi-text)]"
                    >
                      {span.text}
                    </mark>
                  ) : span.kind === "unique" ? (
                    <mark
                      key={idx}
                      data-diff-kind="unique"
                      title={translateNow("ui_translate.diff_unique_tooltip", {
                        total: span.totalProviders,
                      })}
                      className="rounded-[3px] border-b border-[var(--hibi-accent-text)]/40 bg-[var(--hibi-accent)]/14 px-0.5 text-[var(--hibi-text)]"
                    >
                      {span.text}
                    </mark>
                  ) : (
                    <span key={idx}>{span.text}</span>
                  )
                )
              : fallbackDiffSpans
                ? fallbackDiffSpans.map((span, idx) =>
                    span.changed ? (
                      <mark
                        key={idx}
                        data-diff-kind="divergent"
                        className="rounded-[3px] border-b border-amber-400/45 bg-amber-400/14 px-0.5 text-[var(--hibi-text)]"
                      >
                        {span.text}
                      </mark>
                    ) : (
                      <span key={idx}>{span.text}</span>
                    )
                  )
                : card.translation}
          </div>
        ) : (
          <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]/75">
            {translateNow("ui_translate.traduza_um_texto_para_comparar_a_saida_des")}
          </p>
        )}
      </div>

      {/* Inline Back-Translation Fidelity Drawer */}
      {card.status === "SUCCESS" && backTranslation ? (
        <BackTranslationStrip
          state={backTranslation}
          targetLangName={backTargetLangName}
          onRetry={() => onBackTranslate?.(card)}
          onDismiss={() => onDismissBackTranslation?.(card.serviceId)}
          onCopy={(txt) =>
            onCopyBackTranslation?.(
              txt,
              `${translateNow("translate.back_translate")} · ${card.serviceName}`
            )
          }
        />
      ) : null}

      {/* Card Footer Actions */}
      {card.status === "SUCCESS" || (card.status === "FAILURE" && card.retryCount > 0) ? (
        <footer className="flex items-center justify-between gap-2 border-t border-[var(--hibi-border)]/60 px-3 py-1.5">
          <span className="min-w-0 truncate text-[10.5px] text-[var(--hibi-text-muted)] tabular-nums">
            {card.status === "SUCCESS" && showConsensusSpans ? (
              hasDiffHighlights
                ? translateNow("ui_translate.diff_agreement_short", {
                    percent: diffAnalysis.agreementPercent,
                  })
                : translateNow("ui_translate.diff_identical_consensus")
            ) : card.retryCount > 0 ? (
              translateNow("ui_translate.tentativa", {
                v1: card.retryCount + 1,
                v2: card.data ? ` · ${card.data}` : "",
              })
            ) : (
              card.data || translateNow("ui_translate.geracao_n", { generation: card.generation })
            )}
          </span>

          {card.status === "SUCCESS" ? (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onPromote(card)}
                title={translateNow("ui_translate.usar_esta_traducao_como_principal")}
                className="h-6 whitespace-nowrap rounded-full px-2 text-[11px]"
              >
                <ArrowUpLeft className="h-3 w-3" />
                <span>{translateNow("ui_translate.usar")}</span>
              </Button>
              {onBackTranslate ? (
                <Button
                  size="icon"
                  variant={backTranslation ? "accentSoft" : "ghost"}
                  onClick={() => onBackTranslate(card)}
                  title={translateNow("ui_translate.bt_check_provider", {
                    serviceName: card.serviceName,
                  })}
                  aria-label={translateNow("ui_translate.bt_check_provider", {
                    serviceName: card.serviceName,
                  })}
                  data-testid={`comparison-bt-btn-${card.serviceId}`}
                  className="h-6 w-6"
                >
                  <ArrowLeftRight className="h-3 w-3" />
                </Button>
              ) : null}
              <Button
                size="icon"
                variant={isSpeaking ? "accentSoft" : "ghost"}
                onClick={() => onSpeak(card)}
                title={
                  isSpeaking
                    ? translateNow("ui_translate.parar_audio")
                    : translateNow("ui_translate.ouvir_esta_traducao")
                }
                aria-label={translateNow("ui_translate.ouvir_traducao_de", {
                  serviceName: card.serviceName,
                })}
                className="h-6 w-6"
              >
                {isSpeaking ? (
                  <VolumeX className="h-3 w-3" />
                ) : (
                  <Volume2 className="h-3 w-3" />
                )}
              </Button>
              <Button
                size="icon"
                variant={isCopied ? "accentSoft" : "ghost"}
                onClick={() => onCopy(card)}
                title={translateNow("ui_translate.copiar_traducao_deste_motor")}
                aria-label={translateNow("ui_translate.copiar_traducao_de", {
                  serviceName: card.serviceName,
                })}
                className={`h-6 w-6 ${
                  isCopied ? "border-emerald-400/45 bg-emerald-500/18 text-emerald-300" : ""
                }`}
              >
                {isCopied ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </Button>
              {card.serviceLink ? (
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => void openExternalUrl(card.serviceLink)}
                  title={translateNow("ui_translate.abrir_no", { serviceName: card.serviceName })}
                  aria-label={translateNow("ui_translate.abrir_no", {
                    serviceName: card.serviceName,
                  })}
                  className="h-6 w-6"
                >
                  <ExternalLink className="h-3 w-3" />
                </Button>
              ) : null}
            </div>
          ) : null}
        </footer>
      ) : null}
    </article>
  );
});

