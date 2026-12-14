import { useMemo, useState } from "react";
import {
  Check,
  Columns3,
  Loader2,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
} from "lucide-react";
import { ServiceBadgeIcon } from "@/components/services/ServiceDockBar";
import { ComparisonCard } from "@/components/translate/ComparisonCard";
import { ConsensusPanel } from "@/components/translate/ConsensusPanel";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { Switch } from "@/components/ui/Switch";
import {
  computeMultiProviderDiff,
  type ConsensusCandidate,
} from "@/lib/comparisonIntelligence";
import type { ComparisonCardState, ComparisonSnapshot } from "@/lib/comparisonSupervisor";
import type { AiServiceConfig } from "@/types/ai";
import type { ServiceMeta } from "@/types/hibi";
import { useI18n } from "@/lib/i18n/useI18n";

const MAX_SECONDARY_PROVIDERS = 8;

interface ComparisonDeckProps {
  snapshot: ComparisonSnapshot;
  availableSecondaries: ServiceMeta[];
  selectedIds: number[];
  primaryServiceId: number;
  primaryServiceName: string;
  primaryServiceIsAi: boolean;
  primaryTranslation: string;
  backTargetLangName: string;
  llmServices: AiServiceConfig[];
  selectedConsensusEngineId: string;
  hasSourceText: boolean;
  highlightDiff: boolean;
  speakingServiceId: number | null;
  isSpeakingConsensus: boolean;
  copiedServiceId: number | null;
  onHighlightDiffChange: (next: boolean) => void;
  onSelectedIdsChange: (nextIds: number[]) => void;
  onSelectConsensusEngineId: (engineId: string) => void;
  onSynthesizeConsensus: (candidates: ConsensusCandidate[], engineIdOverride?: string) => void;
  onDismissConsensus: () => void;
  onPromoteConsensus: (text: string, label: string) => void;
  onSpeakConsensus: (text: string) => void;
  onBackTranslateConsensus: () => void;
  onBackTranslateCard: (card: ComparisonCardState) => void;
  onDismissBackTranslation: (targetKey: string) => void;
  onCopyText: (text: string, label: string) => void;
  onRerunAll: () => void;
  onCancelAll: () => void;
  onRetryCard: (serviceId: number) => void;
  onPromoteCard: (card: ComparisonCardState) => void;
  onCopyCard: (card: ComparisonCardState) => void;
  onSpeakCard: (card: ComparisonCardState) => void;
  onManageServices: () => void;
}

export function ComparisonDeck({
  snapshot,
  availableSecondaries,
  selectedIds,
  primaryServiceId,
  primaryServiceName,
  primaryServiceIsAi,
  primaryTranslation,
  backTargetLangName,
  llmServices,
  selectedConsensusEngineId,
  hasSourceText,
  highlightDiff,
  speakingServiceId,
  isSpeakingConsensus,
  copiedServiceId,
  onHighlightDiffChange,
  onSelectedIdsChange,
  onSelectConsensusEngineId,
  onSynthesizeConsensus,
  onDismissConsensus,
  onPromoteConsensus,
  onSpeakConsensus,
  onBackTranslateConsensus,
  onBackTranslateCard,
  onDismissBackTranslation,
  onCopyText,
  onRerunAll,
  onCancelAll,
  onRetryCard,
  onPromoteCard,
  onCopyCard,
  onSpeakCard,
  onManageServices,
}: ComparisonDeckProps) {
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);

  const serviceById = useMemo(() => {
    const map = new Map<number, ServiceMeta>();
    for (const s of availableSecondaries) {
      map.set(s.id, s);
    }
    return map;
  }, [availableSecondaries]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const aiSecondaries = useMemo(
    () => availableSecondaries.filter((s) => Boolean(s.is_ai)),
    [availableSecondaries]
  );

  const consensusCandidates = useMemo<ConsensusCandidate[]>(() => {
    const list: ConsensusCandidate[] = [];
    if (primaryTranslation.trim()) {
      list.push({
        id: `primary:${primaryServiceId}`,
        serviceId: primaryServiceId,
        serviceName: primaryServiceName,
        text: primaryTranslation,
        isPrimary: true,
        isAi: primaryServiceIsAi,
      });
    }
    for (const card of snapshot.cards) {
      if (card.status === "SUCCESS" && card.translation.trim()) {
        list.push({
          id: `card:${card.serviceId}`,
          serviceId: card.serviceId,
          serviceName: card.serviceName,
          text: card.translation,
          isPrimary: false,
          isAi: card.isAi,
          latencyMs: card.latencyMs,
        });
      }
    }
    return list;
  }, [
    primaryServiceId,
    primaryServiceIsAi,
    primaryServiceName,
    primaryTranslation,
    snapshot.cards,
  ]);

  const deckDiffReport = useMemo(
    () => computeMultiProviderDiff(consensusCandidates),
    [consensusCandidates]
  );

  const toggleProvider = (id: number) => {
    if (selectedSet.has(id)) {
      onSelectedIdsChange(selectedIds.filter((item) => item !== id));
    } else if (selectedIds.length < MAX_SECONDARY_PROVIDERS) {
      onSelectedIdsChange([...selectedIds, id]);
    }
  };

  const selectPreset = (preset: "top3" | "top6" | "ai") => {
    if (preset === "top3") {
      onSelectedIdsChange(availableSecondaries.slice(0, 3).map((s) => s.id));
    } else if (preset === "top6") {
      onSelectedIdsChange(availableSecondaries.slice(0, 6).map((s) => s.id));
    } else {
      onSelectedIdsChange(aiSecondaries.slice(0, MAX_SECONDARY_PROVIDERS).map((s) => s.id));
    }
  };

  const { total, loading, success, failure, fastestServiceId } = snapshot.summary;
  const canSynthesize = hasSourceText && consensusCandidates.length >= 2;
  const consensusLoading = snapshot.consensus.status === "LOADING";
  const consensusActive = snapshot.consensus.status !== "IDLE";

  const summaryText = useMemo(() => {
    if (total === 0) return t("ui_translate.nenhum_motor_secundario_selecionado");
    const parts: string[] = [];
    if (loading > 0) {
      parts.push(t("ui_translate.comparison_loading", { loading, total }));
    }
    if (success > 0) {
      parts.push(
        success === 1
          ? t("ui_translate.comparison_done_one", { success, total })
          : t("ui_translate.comparison_done_other", { success, total })
      );
    }
    if (failure > 0) {
      parts.push(
        failure === 1
          ? t("ui_translate.comparison_fail_one", { failure })
          : t("ui_translate.comparison_fail_other", { failure })
      );
    }
    if (parts.length === 0) {
      parts.push(
        total === 1
          ? t("ui_translate.comparison_ready_one", { total })
          : t("ui_translate.comparison_ready_other", { total })
      );
    }
    if (highlightDiff && deckDiffReport.providerCount >= 2) {
      parts.push(
        t("ui_translate.diff_agreement_short", {
          percent: deckDiffReport.overallAgreementPercent,
        })
      );
    }
    return parts.join(" · ");
  }, [
    deckDiffReport.overallAgreementPercent,
    deckDiffReport.providerCount,
    failure,
    highlightDiff,
    loading,
    success,
    t,
    total,
  ]);

  return (
    <section
      data-testid="comparison-deck"
      data-comparison-generation={snapshot.generation}
      data-comparison-running={snapshot.running ? "true" : "false"}
      aria-label={t("ui_translate.comparacao_paralela_de_provedores")}
      className="flex min-h-0 flex-1 flex-col border-t border-[var(--hibi-border)] bg-[var(--hibi-bg)]/35"
    >
      {/* Deck Control Strip */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-[var(--hibi-border)]/80 px-4 py-2 @[520px]:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <Columns3 className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
          <span className="whitespace-nowrap text-xs font-semibold text-[var(--hibi-text)]">
            {t("ui_translate.comparacao_paralela")}
          </span>
          <span
            data-testid="comparison-summary"
            className="truncate text-[11px] text-[var(--hibi-text-muted)] tabular-nums"
          >
            · {summaryText}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Diff Highlight Toggle */}
          <label
            htmlFor="comparison-diff-switch"
            className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[11px] text-[var(--hibi-text-muted)] select-none hover:text-[var(--hibi-text)]"
          >
            <Switch
              id="comparison-diff-switch"
              checked={highlightDiff}
              onCheckedChange={onHighlightDiffChange}
              aria-label={t("ui_translate.destacar_diferencas_em_relacao_a_traducao_")}
            />
            <span className="hidden sm:inline">{t("ui_translate.destacar_diferencas")}</span>
            <span className="sm:hidden">Diff</span>
          </label>

          {/* Best-of-N AI Consensus Synthesis Trigger */}
          <Button
            size="sm"
            variant={consensusActive ? "accentSoft" : "secondary"}
            disabled={!canSynthesize || consensusLoading}
            onClick={() => onSynthesizeConsensus(consensusCandidates)}
            title={t("ui_translate.consensus_btn_tooltip")}
            data-testid="comparison-consensus-trigger"
            className="h-7 shrink-0 whitespace-nowrap rounded-full px-2.5 text-[11px]"
          >
            {consensusLoading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3 text-[var(--hibi-accent-text)]" />
            )}
            <span className="tabular-nums">
              {consensusLoading
                ? t("ui_translate.consensus_loading_short")
                : canSynthesize
                  ? t("ui_translate.consensus_btn_count", { count: consensusCandidates.length })
                  : t("ui_translate.consensus_btn")}
            </span>
          </Button>

          {/* Secondary Providers Multi-Selector */}
          <Popover
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            align="end"
            className="w-72"
            trigger={
              <Button
                size="sm"
                variant="secondary"
                className="h-7 shrink-0 whitespace-nowrap rounded-full px-2.5 text-[11px]"
                title={t("ui_translate.escolher_motores_secundarios")}
                data-testid="comparison-providers-trigger"
              >
                <SlidersHorizontal className="h-3 w-3" />
                <span className="tabular-nums">
                  {t("ui_translate.motores_count", { count: selectedIds.length })}
                </span>
              </Button>
            }
          >
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--hibi-text)]">
                  {t("ui_translate.motores_secundarios")}
                </span>
                <span className="text-[10px] text-[var(--hibi-text-muted)] tabular-nums">
                  {selectedIds.length}/{Math.min(MAX_SECONDARY_PROVIDERS, availableSecondaries.length)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--hibi-border)] pb-2 text-[10.5px]">
                <button
                  type="button"
                  onClick={() => selectPreset("top3")}
                  className="cursor-pointer rounded-md border border-[var(--hibi-border)] px-2 py-0.5 text-[var(--hibi-text-muted)] hover:border-[var(--hibi-accent-pill-border)] hover:text-[var(--hibi-text)]"
                >
                  {t("ui_translate.top_3")}
                </button>
                <button
                  type="button"
                  onClick={() => selectPreset("top6")}
                  className="cursor-pointer rounded-md border border-[var(--hibi-border)] px-2 py-0.5 text-[var(--hibi-text-muted)] hover:border-[var(--hibi-accent-pill-border)] hover:text-[var(--hibi-text)]"
                >
                  {t("ui_translate.ate_6")}
                </button>
                {aiSecondaries.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => selectPreset("ai")}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] px-2 py-0.5 text-[var(--hibi-accent-text)] hover:border-[var(--hibi-accent-pill-border)]"
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    {t("ui_translate.somente_ia")}
                    {aiSecondaries.length})
                  </button>
                ) : null}
              </div>

              {availableSecondaries.length === 0 ? (
                <div className="py-3 text-center text-[11px] text-[var(--hibi-text-muted)]">
                  {t("ui_translate.ative_mais_servicos_de_traducao_para_compa")}
                </div>
              ) : (
                <div className="hibi-scroll max-h-56 space-y-0.5 pr-0.5">
                  {availableSecondaries.map((svc) => {
                    const checked = selectedSet.has(svc.id);
                    const disabled = !checked && selectedIds.length >= MAX_SECONDARY_PROVIDERS;
                    return (
                      <button
                        key={svc.id}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        disabled={disabled}
                        data-testid={`comparison-picker-option-${svc.id}`}
                        onClick={() => toggleProvider(svc.id)}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                          checked
                            ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                            : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <ServiceBadgeIcon svc={svc} size="sm" />
                          <span className="truncate font-medium text-[var(--hibi-text)]">
                            {svc.name}
                          </span>
                          {svc.is_ai && svc.ai_model ? (
                            <span className="truncate font-mono text-[10px] text-[var(--hibi-text-muted)]">
                              {svc.ai_model}
                            </span>
                          ) : null}
                        </span>
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                            checked
                              ? "border-transparent bg-[var(--hibi-accent)] text-white"
                              : "border-[var(--hibi-border-strong)] bg-[var(--hibi-input-bg)]"
                          }`}
                        >
                          {checked ? <Check className="h-3 w-3" /> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-[var(--hibi-border)] pt-2">
                <span className="text-[10px] text-[var(--hibi-text-muted)]">
                  {t("ui_translate.timeout_30s_isolado_por_motor")}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPickerOpen(false);
                    onManageServices();
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-[var(--hibi-accent-text)] hover:underline"
                >
                  <Settings2 className="h-3 w-3" />
                  {t("ui_translate.gerenciar")}
                </button>
              </div>
            </div>
          </Popover>

          {/* Re-run or Cancel Parallel Batch */}
          {snapshot.running ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={onCancelAll}
              className="h-7 shrink-0 whitespace-nowrap rounded-full px-2.5 text-[11px]"
            >
              <Square className="h-3 w-3" />
              <span>{t("common.stop")}</span>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={!hasSourceText || selectedIds.length === 0}
              onClick={onRerunAll}
              title={t("ui_translate.re_executar_todos_os_motores_secundarios_e")}
              className="h-7 shrink-0 whitespace-nowrap rounded-full px-2.5 text-[11px]"
            >
              <RefreshCw className="h-3 w-3" />
              <span className="hidden sm:inline">{t("ui_translate.re_comparar")}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Parallel Cards & Consensus Workspace */}
      <div className="hibi-scroll min-h-0 flex-1 overflow-y-auto p-3 @[520px]:p-3.5">
        {consensusActive ? (
          <ConsensusPanel
            consensus={snapshot.consensus}
            backTranslation={snapshot.backTranslations["consensus"] ?? null}
            backTargetLangName={backTargetLangName}
            llmServices={llmServices}
            selectedEngineId={selectedConsensusEngineId}
            isSpeaking={isSpeakingConsensus}
            onSelectEngineId={onSelectConsensusEngineId}
            onRegenerate={(engineIdOverride) =>
              onSynthesizeConsensus(consensusCandidates, engineIdOverride)
            }
            onDismiss={onDismissConsensus}
            onPromote={onPromoteConsensus}
            onCopy={onCopyText}
            onSpeak={onSpeakConsensus}
            onBackTranslate={onBackTranslateConsensus}
            onDismissBackTranslation={() => onDismissBackTranslation("consensus")}
            onManageServices={onManageServices}
          />
        ) : null}

        {snapshot.cards.length === 0 ? (
          <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-[var(--hibi-border)] px-4 py-6 text-center">
            <p className="max-w-sm text-xs text-[var(--hibi-text-muted)]">
              {t("ui_translate.selecione_ao_menos_um_motor_secundario_par")}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {availableSecondaries.length > 0 ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => selectPreset("top3")}
                  className="rounded-full px-3 text-xs"
                >
                  {t("ui_translate.selecionar_top")} {Math.min(3, availableSecondaries.length)}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={onManageServices}
                className="rounded-full px-3 text-xs"
              >
                {t("ui_translate.gerenciar_servicos")}
              </Button>
            </div>
          </div>
        ) : (
          <div
            className={`grid grid-cols-1 gap-3 @[660px]:grid-cols-2 @[1040px]:grid-cols-3 ${
              snapshot.cards.length <= 3 && !consensusActive
                ? "min-h-full auto-rows-[minmax(176px,1fr)]"
                : ""
            }`}
          >
            {snapshot.cards.map((card) => (
              <ComparisonCard
                key={card.serviceId}
                card={card}
                service={serviceById.get(card.serviceId)}
                primaryTranslation={primaryTranslation}
                highlightDiff={highlightDiff}
                diffAnalysis={deckDiffReport.byCandidateId[`card:${card.serviceId}`] ?? null}
                backTranslation={snapshot.backTranslations[`card:${card.serviceId}`] ?? null}
                backTargetLangName={backTargetLangName}
                isFastest={fastestServiceId === card.serviceId}
                isSpeaking={speakingServiceId === card.serviceId}
                isCopied={copiedServiceId === card.serviceId}
                onRetry={onRetryCard}
                onPromote={onPromoteCard}
                onCopy={onCopyCard}
                onSpeak={onSpeakCard}
                onBackTranslate={onBackTranslateCard}
                onDismissBackTranslation={(sid) => onDismissBackTranslation(`card:${sid}`)}
                onCopyBackTranslation={onCopyText}
                onManageServices={onManageServices}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

