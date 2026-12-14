import { memo, useState } from "react";
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowUpLeft,
  Check,
  Copy,
  Loader2,
  RefreshCw,
  Settings2,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { BackTranslationStrip } from "@/components/translate/BackTranslationStrip";
import { Button } from "@/components/ui/Button";
import {
  formatLatencyMs,
  type ComparisonBackTranslationState,
  type ComparisonConsensusState,
} from "@/lib/comparisonSupervisor";
import type { AiServiceConfig } from "@/types/ai";
import { useI18n } from "@/lib/i18n/useI18n";

interface ConsensusPanelProps {
  consensus: ComparisonConsensusState;
  backTranslation: ComparisonBackTranslationState | null;
  backTargetLangName: string;
  llmServices: AiServiceConfig[];
  selectedEngineId: string;
  isSpeaking: boolean;
  onSelectEngineId: (engineId: string) => void;
  onRegenerate: (engineId?: string) => void;
  onDismiss: () => void;
  onPromote: (text: string, label: string) => void;
  onCopy: (text: string, label: string) => void;
  onSpeak: (text: string) => void;
  onBackTranslate: () => void;
  onDismissBackTranslation: () => void;
  onManageServices: () => void;
}

export const ConsensusPanel = memo(function ConsensusPanel({
  consensus,
  backTranslation,
  backTargetLangName,
  llmServices,
  selectedEngineId,
  isSpeaking,
  onSelectEngineId,
  onRegenerate,
  onDismiss,
  onPromote,
  onCopy,
  onSpeak,
  onBackTranslate,
  onDismissBackTranslation,
  onManageServices,
}: ConsensusPanelProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  if (consensus.status === "IDLE") {
    return null;
  }

  const label = consensus.engineLabel || t("ui_translate.consensus_title");

  const methodSubtitle =
    consensus.method === "llm"
      ? t("ui_translate.consensus_method_llm")
      : consensus.method === "mbr_sentence_fusion"
        ? t("ui_translate.consensus_method_fusion")
        : consensus.method === "mbr_medoid"
          ? t("ui_translate.consensus_method_mbr")
          : "";

  const handleCopy = () => {
    if (!consensus.text.trim()) return;
    onCopy(consensus.text, label);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <section
      data-testid="comparison-consensus-panel"
      data-consensus-status={consensus.status}
      aria-label={t("ui_translate.consensus_title")}
      className="mb-3 overflow-hidden rounded-xl border border-[var(--hibi-accent-pill-border)]/80 bg-[var(--hibi-elevated)]/85"
    >
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)]/70 px-3.5 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--hibi-text)]">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
            <span>{t("ui_translate.consensus_title")}</span>
          </span>
          {consensus.candidateCount > 0 ? (
            <span className="text-[var(--hibi-text-muted)]">
              · {t("ui_translate.consensus_sources_count", { count: consensus.candidateCount })}
            </span>
          ) : null}
          {consensus.status === "SUCCESS" && consensus.agreementPercent !== null ? (
            <span className="text-[var(--hibi-text-muted)]">
              · {t("ui_translate.diff_agreement_short", { percent: consensus.agreementPercent })}
            </span>
          ) : null}
          {consensus.status === "SUCCESS" && methodSubtitle ? (
            <span className="hidden text-[var(--hibi-text-muted)] sm:inline">
              · {methodSubtitle}
            </span>
          ) : null}
          {consensus.status === "SUCCESS" && consensus.latencyMs !== null ? (
            <span className="text-[var(--hibi-text-muted)]">
              · {formatLatencyMs(consensus.latencyMs)}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {llmServices.length > 0 ? (
            <select
              aria-label={t("ui_translate.consensus_engine_select")}
              value={selectedEngineId}
              onChange={(e) => {
                const nextId = e.target.value;
                onSelectEngineId(nextId);
                onRegenerate(nextId);
              }}
              className="h-6 max-w-[165px] cursor-pointer rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            >
              {llmServices.map((svc) => (
                <option key={svc.id} value={svc.id}>
                  {svc.model ? `${svc.name} (${svc.model})` : svc.name}
                </option>
              ))}
              <option value="local">{t("ui_translate.consensus_local_mbr_label")}</option>
            </select>
          ) : (
            <button
              type="button"
              onClick={onManageServices}
              className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap text-[11px] text-[var(--hibi-accent-text)] hover:underline"
            >
              <Settings2 className="h-3 w-3" />
              <span>{t("ui_translate.configurar_ia")}</span>
            </button>
          )}

          <Button
            size="icon"
            variant="ghost"
            disabled={consensus.status === "LOADING"}
            onClick={() => onRegenerate()}
            title={t("ui_translate.consensus_regenerate")}
            aria-label={t("ui_translate.consensus_regenerate")}
            className="h-6 w-6"
          >
            <RefreshCw className={`h-3 w-3 ${consensus.status === "LOADING" ? "animate-spin" : ""}`} />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            onClick={onDismiss}
            title={t("common.close")}
            aria-label={t("ui_translate.consensus_close")}
            className="h-6 w-6"
          >
            <X className="h-3 w-3" />
          </Button>
        </div>
      </header>

      {/* Body */}
      <div className="px-3.5 py-3">
        {consensus.status === "LOADING" ? (
          consensus.streaming && consensus.text.length > 0 ? (
            <div
              data-testid="comparison-consensus-output"
              aria-live="polite"
              aria-busy="true"
              className="whitespace-pre-wrap break-words text-[14px] leading-[1.6] text-[var(--hibi-text)] select-text"
            >
              {consensus.text}
              <span
                aria-hidden="true"
                className="ml-0.5 inline-block h-[1em] w-[2px] animate-pulse bg-[var(--hibi-accent)] align-[-0.15em]"
              />
            </div>
          ) : (
            <div className="flex items-center gap-2 py-1 text-xs text-[var(--hibi-text-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--hibi-accent-text)]" />
              <span>{t("ui_translate.consensus_loading")}</span>
            </div>
          )
        ) : consensus.status === "FAILURE" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--hibi-danger)]">
            <span className="flex items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{consensus.error || t("ui_translate.provider_failed_fallback")}</span>
            </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onRegenerate()}
              className="h-7 rounded-full px-2.5 text-[11px]"
            >
              <RefreshCw className="h-3 w-3" />
              <span>{t("common.retry")}</span>
            </Button>
          </div>
        ) : (
          <div
            data-testid="comparison-consensus-output"
            className="whitespace-pre-wrap break-words text-[14px] leading-[1.6] text-[var(--hibi-text)] select-text"
          >
            {consensus.text}
          </div>
        )}
      </div>

      {/* Optional inline Back-Translation Fidelity Check */}
      {backTranslation ? (
        <BackTranslationStrip
          state={backTranslation}
          targetLangName={backTargetLangName}
          onRetry={onBackTranslate}
          onDismiss={onDismissBackTranslation}
          onCopy={(txt) => onCopy(txt, `${t("translate.back_translate")} · ${label}`)}
        />
      ) : null}

      {/* Footer Actions */}
      {consensus.status === "SUCCESS" ? (
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hibi-border)]/60 px-3.5 py-2">
          <span className="min-w-0 truncate text-[11px] text-[var(--hibi-text-muted)]">
            {consensus.engineLabel}
            {consensus.contributors.length > 0
              ? ` · ${consensus.contributors.slice(0, 4).join(", ")}`
              : ""}
          </span>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="sm"
              variant="accentSoft"
              onClick={() => onPromote(consensus.text, label)}
              className="h-7 whitespace-nowrap rounded-full px-2.5 text-[11px]"
            >
              <ArrowUpLeft className="h-3 w-3" />
              <span>{t("ui_translate.consensus_apply")}</span>
            </Button>
            <Button
              size="sm"
              variant={backTranslation ? "accentSoft" : "ghost"}
              onClick={onBackTranslate}
              title={t("ui_translate.bt_check_tooltip")}
              aria-label={t("ui_translate.bt_check_consensus")}
              className="h-7 whitespace-nowrap rounded-full px-2.5 text-[11px]"
            >
              <ArrowLeftRight className="h-3 w-3" />
              <span>{t("ui_translate.bt_short_button")}</span>
            </Button>
            <Button
              size="icon"
              variant={isSpeaking ? "accentSoft" : "ghost"}
              onClick={() => onSpeak(consensus.text)}
              title={isSpeaking ? t("ui_translate.parar_audio") : t("ui_translate.ouvir_esta_traducao")}
              aria-label={t("ui_translate.ouvir_traducao_de", { serviceName: label })}
              className="h-7 w-7"
            >
              {isSpeaking ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            </Button>
            <Button
              size="icon"
              variant={copied ? "accentSoft" : "ghost"}
              onClick={handleCopy}
              title={t("ui_translate.copiar_traducao_deste_motor")}
              aria-label={t("ui_translate.copiar_traducao_de", { serviceName: label })}
              className={`h-7 w-7 ${
                copied ? "border-emerald-400/45 bg-emerald-500/18 text-emerald-300" : ""
              }`}
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            </Button>
          </div>
        </footer>
      ) : null}
    </section>
  );
});
