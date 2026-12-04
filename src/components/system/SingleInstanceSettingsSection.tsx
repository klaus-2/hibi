import { useEffect, useState } from "react";
import { Play, Trash2 } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import {
  describeSingleInstanceIntent,
  normalizeSingleInstanceOptions,
  tokenizeCommandLine,
  type SingleInstanceEventPayload,
} from "@/lib/singleInstance/singleInstanceEngine";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import type { GeneralOptions } from "@/types/hibi";
import { useI18n } from "@/lib/i18n/useI18n";

interface SingleInstanceSettingsSectionProps {
  general: GeneralOptions;
  onChangeGeneral: (fn: (general: GeneralOptions) => void) => void;
}

const EXAMPLE_COMMANDS: readonly { labelKey: string; command: string }[] = [
  {
    labelKey: "ui_system.exemplo_traduzir_hibi",
    command: "hibi://translate?text=Bom+dia+mundo&from=pt&to=en",
  },
  {
    labelKey: "ui_system.exemplo_dicionario_hibi",
    command: "hibi://dictionary?q=serendipity",
  },
  {
    labelKey: "ui_system.exemplo_dicionario_cli",
    command: "--dict serendipity",
  },
  {
    labelKey: "ui_system.exemplo_abrir_rede_proxy",
    command: "hibi://settings?tab=network",
  },
];

function formatTime(tsMs: number): string {
  try {
    return new Date(tsMs).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "--:--:--";
  }
}

function formatSourceLabel(
  source: SingleInstanceEventPayload["source"],
  t: (key: string) => string
): string {
  switch (source) {
    case "tauri-single-instance":
      return "tauri-plugin-single-instance";
    case "browser-broadcast":
      return "BroadcastChannel";
    case "cold-start":
      return t("ui_system.source_inicializacao");
    case "ipc-dispatch":
      return t("ui_system.source_teste_local");
  }
}

export function SingleInstanceSettingsSection({
  general,
  onChangeGeneral,
}: SingleInstanceSettingsSectionProps) {
  const { t } = useI18n();
  const status = useHibiStore((s) => s.singleInstanceStatus);
  const refreshSingleInstanceStatus = useHibiStore((s) => s.refreshSingleInstanceStatus);
  const dispatchSingleInstanceArgs = useHibiStore((s) => s.dispatchSingleInstanceArgs);
  const clearSingleInstanceHistory = useHibiStore((s) => s.clearSingleInstanceHistory);
  const claimPrimaryInstance = useHibiStore((s) => s.claimPrimaryInstance);

  const [commandInput, setCommandInput] = useState(
    "hibi://translate?text=Single+instance+ativo&from=pt&to=en"
  );
  const [dispatching, setDispatching] = useState(false);

  const prefs = normalizeSingleInstanceOptions(general);

  useEffect(() => {
    void refreshSingleInstanceStatus();
  }, [refreshSingleInstanceStatus]);

  const handleDispatch = async () => {
    const tokens = tokenizeCommandLine(commandInput);
    const args = tokens.length > 0 ? tokens : ["--focus"];
    setDispatching(true);
    try {
      await dispatchSingleInstanceArgs(args);
    } finally {
      setDispatching(false);
    }
  };

  const recent = status?.recentActivations ?? [];
  const roleLabel =
    status?.role === "secondary"
      ? t("ui_system.instancia_secundaria")
      : t("ui_system.instancia_principal");
  const runtimeLabel = status?.runtime ?? "tauri-plugin-single-instance";

  return (
    <section
      className="space-y-2"
      data-testid="single-instance-settings"
      aria-labelledby="single-instance-heading"
    >
      <h2
        id="single-instance-heading"
        className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-accent-text)]"
      >
        {t("ui_system.instancia_unica_single_instance")} </h2>

      <div className="divide-y divide-[var(--hibi-border)] overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        {/* Live status metadata row — clean unboxed typography, zero pills */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium text-[var(--hibi-text)]">
              {t("ui_system.protecao_contra_multiplas_instancias_ativa")} </div>
            <div
              data-testid="single-instance-meta"
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--hibi-text-muted)]"
            >
              <span>{t("ui_system.papel")} {roleLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{t("ui_system.motor")} {runtimeLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums" dir="ltr">
                {status?.activationsCount ?? 0}{" "}
                {(status?.activationsCount ?? 0) === 1
                  ? t("ui_system.redirecionamento")
                  : t("ui_system.redirecionamentos")}
              </span>
              {status?.instanceId ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-[10px]" dir="ltr">
                    {status.instanceId}
                  </span>
                </>
              ) : null}
            </div>
          </div>

          {status?.role === "secondary" ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void claimPrimaryInstance()}
            >
              {t("windows.secondary_claim_primary")} </Button>
          ) : null}
        </div>

        {/* Persisted behavior switches */}
        <label className="flex min-h-[46px] cursor-pointer items-center justify-between gap-4 px-4 py-2.5 text-[13px] transition-colors hover:bg-white/[0.02]">
          <span className="min-w-0">
            <span className="block font-medium text-[var(--hibi-text)]">
              {t("ui_system.trazer_janela_principal_para_frente_ao_rea")} </span>
            <span className="mt-0.5 block text-[11px] leading-snug text-[var(--hibi-text-muted)]">
              {t("ui_system.restaura_automaticamente_da_bandeja_ou_bar")} </span>
          </span>
          <Switch
            checked={prefs.focusWindow}
            aria-label={t("ui_system.trazer_janela_principal_para_frente_ao_rea")}
            onCheckedChange={(v) =>
              onChangeGeneral((g) => {
                g.SingleInstanceFocusWindow = v;
              })
            }
          />
        </label>

        <label className="flex min-h-[46px] cursor-pointer items-center justify-between gap-4 px-4 py-2.5 text-[13px] transition-colors hover:bg-white/[0.02]">
          <span className="min-w-0">
            <span className="block font-medium text-[var(--hibi-text)]">
              {t("ui_system.encaminhar_argumentos_cli_e_links_hibi_par")} </span>
            <span className="mt-0.5 block text-[11px] leading-snug text-[var(--hibi-text-muted)]">
              {t("ui_system.interpreta_flags_translate_dict_tab_ocr_do")} </span>
          </span>
          <Switch
            checked={prefs.forwardArgs}
            aria-label={t("ui_system.encaminhar_argumentos_cli_e_links_hibi_par")}
            onCheckedChange={(v) =>
              onChangeGeneral((g) => {
                g.SingleInstanceForwardArgs = v;
              })
            }
          />
        </label>

        <label className="flex min-h-[46px] cursor-pointer items-center justify-between gap-4 px-4 py-2.5 text-[13px] transition-colors hover:bg-white/[0.02]">
          <span className="min-w-0">
            <span className="block font-medium text-[var(--hibi-text)]">
              {t("ui_system.notificar_quando_uma_segunda_instancia_for")} </span>
            <span className="mt-0.5 block text-[11px] leading-snug text-[var(--hibi-text-muted)]">
              {t("ui_system.exibe_uma_confirmacao_discreta_sempre_que_")} </span>
          </span>
          <Switch
            checked={prefs.notifyOnFocus}
            aria-label={t("ui_system.notificar_quando_uma_segunda_instancia_for")}
            onCheckedChange={(v) =>
              onChangeGeneral((g) => {
                g.SingleInstanceNotifyOnFocus = v;
              })
            }
          />
        </label>

        {/* Interactive CLI / deep-link test runner */}
        <div className="space-y-2.5 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-[var(--hibi-text)]">
                {t("ui_system.testar_encaminhamento_de_segunda_instancia")} </div>
              <p className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                {t("ui_system.dispara_o_mesmo_pipeline_do_plugin_nativo_")}{" "}
                <span className="font-mono" dir="ltr">
                  hibi://
                </span>
                .
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              dir="ltr"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleDispatch();
                }
              }}
              aria-label={t("ui_system.argumentos_cli_ou_link_hibi_para_testar_in")}
              data-testid="single-instance-command-input"
              placeholder={t("ui_system.cli_exemplo_placeholder")}
              className="h-9 min-w-0 flex-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none transition-colors focus:border-[var(--hibi-accent)]"
            />
            <Button
              size="sm"
              variant="primary"
              disabled={dispatching}
              onClick={() => void handleDispatch()}
              data-testid="single-instance-dispatch-btn"
              className="shrink-0 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("ui_system.simular_2_instancia")}</span>
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--hibi-text-muted)]">
            <span>{t("ui_system.exemplos")}</span>
            {EXAMPLE_COMMANDS.map((ex) => (
              <button
                key={ex.labelKey}
                type="button"
                onClick={() => setCommandInput(ex.command)}
                className="cursor-pointer whitespace-nowrap text-[var(--hibi-accent-text)] transition-opacity hover:underline"
              >
                {t(ex.labelKey)}
              </button>
            ))}
          </div>
        </div>

        {/* Recent redirected activations log */}
        <div className="px-4 py-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--hibi-text)]">
              {t("ui_system.ativacoes_recentes_redirecionadas")} </span>
            {recent.length > 0 ? (
              <button
                type="button"
                onClick={() => void clearSingleInstanceHistory()}
                data-testid="single-instance-clear-btn"
                className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--hibi-text-muted)] transition-colors hover:text-[var(--hibi-danger)]"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                <span>{t("common.clear")}</span>
              </button>
            ) : null}
          </div>

          {recent.length === 0 ? (
            <p
              data-testid="single-instance-empty-log"
              className="text-[11px] text-[var(--hibi-text-muted)]"
            >
              {t("ui_system.nenhuma_reativacao_registrada_nesta_sessao")} </p>
          ) : (
            <ul
              data-testid="single-instance-log-list"
              className="divide-y divide-[var(--hibi-border)] text-xs"
            >
              {recent.slice(0, 5).map((item) => {
                const summary = describeSingleInstanceIntent(item.intent);
                return (
                  <li
                    key={`${item.sequence}-${item.timestampMs}`}
                    className="flex flex-wrap items-baseline justify-between gap-2 py-1.5 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-[var(--hibi-text)]">
                        {summary.title}
                      </span>
                      <span className="ms-2 text-[11px] text-[var(--hibi-text-muted)]">
                        {summary.detail}
                      </span>
                    </div>
                    <div
                      className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums text-[var(--hibi-text-muted)]"
                      dir="ltr"
                    >
                      <span>{formatSourceLabel(item.source, t)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatTime(item.timestampMs)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
