import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useHibiStore } from "@/store/useHibiStore";
import {
  formatHealthStatusLabel,
  type HealthStatus,
  type ServiceHealthReport,
} from "@/lib/resilience/healthCheck";
import { invoke } from "@/lib/tauri";
import { formatBackendRuntimeLabel } from "@/lib/runtime/rustBackendBridge";
import { AI_SERVICE_ID_BASE } from "@/types/ai";
import { useI18n } from "@/lib/i18n/useI18n";

function statusDotClass(status: HealthStatus): string {
  switch (status) {
    case "healthy":
      return "bg-emerald-500";
    case "degraded":
    case "cooldown":
      return "bg-amber-500";
    case "unhealthy":
      return "bg-rose-500";
    default:
      return "bg-[var(--hibi-text-muted)]/45";
  }
}

function statusTextClass(status: HealthStatus): string {
  switch (status) {
    case "healthy":
      return "text-emerald-500";
    case "degraded":
    case "cooldown":
      return "text-amber-500";
    case "unhealthy":
      return "text-rose-500";
    default:
      return "text-[var(--hibi-text-muted)]";
  }
}

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m ${sec % 60}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

function formatTimeShort(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

interface ProviderListRow {
  serviceKey: string;
  label: string;
  kind: "native" | "ai";
  nativeServiceId?: number;
  aiServiceId?: string;
  detail?: string;
  report: ServiceHealthReport | null;
}

export function HealthCheckPanel() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const systemHealth = useHibiStore((s) => s.systemHealth);
  const providerHealthMap = useHibiStore((s) => s.providerHealthMap);
  const healthChecking = useHibiStore((s) => s.healthChecking);
  const healthCheckingKeys = useHibiStore((s) => s.healthCheckingKeys);
  const lastHealthCheckAt = useHibiStore((s) => s.lastHealthCheckAt);
  const healthError = useHibiStore((s) => s.healthError);
  const fetchSystemHealth = useHibiStore((s) => s.fetchSystemHealth);
  const runHealthChecks = useHibiStore((s) => s.runHealthChecks);
  const probeSingleProvider = useHibiStore((s) => s.probeSingleProvider);
  const resetHealthCircuits = useHibiStore((s) => s.resetHealthCircuits);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [googleFreeBusy, setGoogleFreeBusy] = useState(false);

  const handleGoogleFreeAction = async (action: "probe" | "bypass" | "clear-bypass") => {
    setGoogleFreeBusy(true);
    try {
      await invoke("probe_google_free_health", {
        action,
        preferredDomain: options?.Advanced.PreferredDomain || "com",
        durationSec: 120,
      });
      await fetchSystemHealth({ silent: true });
    } catch {
      // Non-fatal in client-only preview without backend
    } finally {
      setGoogleFreeBusy(false);
    }
  };

  useEffect(() => {
    if (!systemHealth) {
      void fetchSystemHealth({ silent: true });
    }
  }, [fetchSystemHealth, systemHealth]);

  const hasActiveCooldown = useMemo(() => {
    const now = Date.now();
    const providerCooling = Object.values(providerHealthMap).some(
      (p) => typeof p.retryAfterUntil === "number" && p.retryAfterUntil > now
    );
    const circuitCooling = (systemHealth?.circuits ?? []).some(
      (c) =>
        (typeof c.retryAfterUntil === "number" && c.retryAfterUntil > now) ||
        (typeof c.nextAttemptAt === "number" && c.nextAttemptAt > now)
    );
    const googleBypassCooling =
      typeof systemHealth?.googleFree?.bypassUntil === "number" &&
      systemHealth.googleFree.bypassUntil > now;
    return providerCooling || circuitCooling || googleBypassCooling;
  }, [providerHealthMap, systemHealth?.circuits, systemHealth?.googleFree?.bypassUntil]);

  useEffect(() => {
    if (!hasActiveCooldown) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveCooldown]);

  const providerRows = useMemo<ProviderListRow[]>(() => {
    const rows: ProviderListRow[] = [];
    const seen = new Set<string>();

    const activeNativeIds = Array.from(
      new Set([
        ...(options?.General.ActiveServices ?? []),
        ...(options?.General.ActiveDictionaryServices ?? []),
      ])
    ).filter((id) => id > 0 && id < AI_SERVICE_ID_BASE);

    const nativeServices = boot?.services ?? [];
    for (const id of activeNativeIds) {
      const key = `native:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const meta = nativeServices.find((s) => s.id === id);
      rows.push({
        serviceKey: key,
        label: meta?.name ?? t("ui_services.servico_num", { id }),
        kind: "native",
        nativeServiceId: id,
        detail: meta?.folder_name,
        report: providerHealthMap[key] ?? null,
      });
    }

    const aiServices = options?.AiServices?.services ?? [];
    for (const svc of aiServices) {
      if (!svc.enabled) continue;
      const key = `ai:${svc.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        serviceKey: key,
        label: svc.name,
        kind: "ai",
        aiServiceId: svc.id,
        detail: svc.model ? `${svc.provider} · ${svc.model}` : svc.provider,
        report: providerHealthMap[key] ?? null,
      });
    }

    // Include any additional probed providers not in the active list above
    for (const report of Object.values(providerHealthMap)) {
      if (seen.has(report.serviceKey)) continue;
      if (report.kind !== "native" && report.kind !== "ai") continue;
      seen.add(report.serviceKey);
      rows.push({
        serviceKey: report.serviceKey,
        label: report.label,
        kind: report.kind,
        nativeServiceId: report.serviceId,
        aiServiceId: report.aiServiceId,
        detail: report.detail,
        report,
      });
    }

    return rows;
  }, [boot?.services, options?.AiServices?.services, options?.General.ActiveDictionaryServices, options?.General.ActiveServices, providerHealthMap]);

  const openCircuitCount = useMemo(
    () => (systemHealth?.circuits ?? []).filter((c) => c.state !== "closed").length,
    [systemHealth?.circuits]
  );

  const hasResettableCircuits = useMemo(
    () =>
      openCircuitCount > 0 ||
      (systemHealth?.circuits ?? []).some((c) => c.consecutiveFailures > 0),
    [openCircuitCount, systemHealth?.circuits]
  );

  const overallStatus: HealthStatus = systemHealth?.status ?? "unknown";
  const metrics = systemHealth?.retryMetrics;

  return (
    <section
      data-testid="health-check-panel"
      className="space-y-2"
      aria-label={t("ui_services.monitor_de_health_check_e_resiliencia")}
    >
      <h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-accent-text)]">
        {t("ui_services.health_check_circuit_breakers")} </h2>

      <div className="divide-y divide-[var(--hibi-border)] overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        {/* Header Summary & Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] ${statusTextClass(overallStatus)}`}
            >
              {overallStatus === "healthy" ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : overallStatus === "degraded" ? (
                <AlertTriangle className="h-4 w-4" />
              ) : overallStatus === "unhealthy" ? (
                <XCircle className="h-4 w-4" />
              ) : (
                <Activity className="h-4 w-4" />
              )}
            </span>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-semibold text-[var(--hibi-text)]">
                  {t("ui_services.status_do_sistema")} </span>
                <span
                  data-testid="health-overall-status"
                  className={`inline-flex items-center gap-1.5 text-[12px] font-semibold ${statusTextClass(overallStatus)}`}
                >
                  <span className={`h-2 w-2 rounded-full ${statusDotClass(overallStatus)}`} />
                  {formatHealthStatusLabel(overallStatus)}
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
                <span className="inline-flex items-center gap-1">
                  <Server className="h-3 w-3" />
                  {systemHealth
                    ? `${formatBackendRuntimeLabel(systemHealth.runtime)} · ${systemHealth.serverLatencyMs} ms`
                    : "—"}
                </span>
                {systemHealth && systemHealth.uptimeSec > 0 ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{t("ui_services.uptime_label")} {formatUptime(systemHealth.uptimeSec)}</span>
                  </>
                ) : null}
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  {t("ui_services.ultima_verificacao")} {formatTimeShort(lastHealthCheckAt)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasResettableCircuits ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="health-reset-circuits-btn"
                onClick={() => void resetHealthCircuits()}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{t("ui_services.resetar_circuitos")}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="primary"
              data-testid="health-run-check-btn"
              disabled={healthChecking}
              onClick={() => void runHealthChecks()}
            >
              {healthChecking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Activity className="h-3.5 w-3.5" />
              )}
              <span>{healthChecking ? t("services_mgr.checking_health") : t("ui_services.executar_health_check")}</span>
            </Button>
          </div>
        </div>

        {/* Quiet Single-Line Retry Telemetry Strip */}
        <div
          data-testid="health-retry-telemetry"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-[var(--hibi-elevated)]/35 px-4 py-2 text-[11.5px] text-[var(--hibi-text-muted)] tabular-nums"
        >
          <span>
            {t("ui_services.requisicoes")}{" "}
            <strong className="font-semibold text-[var(--hibi-text)]">
              {metrics?.totalRequests ?? 0}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {t("ui_services.retries_recuperados")}{" "}
            <strong className="font-semibold text-[var(--hibi-text)]">
              {metrics?.recoveredAfterRetryCount ?? 0}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {t("ui_services.retry_after_respeitados")}{" "}
            <strong className="font-semibold text-[var(--hibi-text)]">
              {metrics?.retryAfterHonoredCount ?? 0}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {t("ui_services.pacer_throttled")}{" "}
            <strong className="font-semibold text-[var(--hibi-text)]">
              {metrics?.pacerThrottledCount ?? 0}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {t("ui_services.circuitos_abertos")}{" "}
            <strong
              className={`font-semibold ${
                openCircuitCount > 0 ? "text-amber-500" : "text-[var(--hibi-text)]"
              }`}
            >
              {openCircuitCount}
            </strong>
          </span>
        </div>

        {healthError ? (
          <div className="flex items-center gap-2 bg-rose-500/10 px-4 py-2 text-xs text-rose-400">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span>{healthError}</span>
          </div>
        ) : null}

        {/* Backend Subsystems */}
        {systemHealth && systemHealth.subsystems.length > 0 ? (
          <div className="px-4 py-3">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
              {t("ui_services.subsistemas_internos")} </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {systemHealth.subsystems.map((sub) => (
                <div
                  key={sub.id}
                  data-health-subsystem={sub.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--hibi-border)]/70 bg-[var(--hibi-elevated)]/25 px-3 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(sub.status)}`} />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-[var(--hibi-text)]">
                        {sub.label}
                      </div>
                      <div className="truncate text-[10.5px] text-[var(--hibi-text-muted)]">
                        {sub.detail}
                      </div>
                    </div>
                  </div>
                  {typeof sub.latencyMs === "number" ? (
                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--hibi-text-muted)]">
                      {sub.latencyMs}ms
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {/* Providers Readiness & Circuit Status */}
        <div className="px-4 py-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
              {t("ui_services.provedores_ativos")}{providerRows.length})
            </span>
            <span className="text-[10.5px] text-[var(--hibi-text-muted)]">
              {t("ui_services.sondas_leves_zero_token_para_apis_de_ia")} </span>
          </div>

          {providerRows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--hibi-border)] px-3 py-3 text-center text-xs text-[var(--hibi-text-muted)]">
              {t("ui_services.nenhum_provedor_ativo_selecionado_ative_tr")} </div>
          ) : (
            <div className="divide-y divide-[var(--hibi-border)]/60 rounded-xl border border-[var(--hibi-border)]/80 bg-[var(--hibi-elevated)]/20">
              {providerRows.map((row) => {
                const report = row.report;
                const status: HealthStatus = report?.status ?? "unknown";
                const isRowChecking = healthChecking || healthCheckingKeys.includes(row.serviceKey);
                const cooldownRemSec =
                  report?.retryAfterUntil && report.retryAfterUntil > nowMs
                    ? Math.max(1, Math.ceil((report.retryAfterUntil - nowMs) / 1000))
                    : null;

                return (
                  <div
                    key={row.serviceKey}
                    data-health-provider={row.serviceKey}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(status)}`} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="truncate text-xs font-medium text-[var(--hibi-text)]">
                            {row.label}
                          </span>
                          <span className="text-[10.5px] text-[var(--hibi-text-muted)]">
                            {row.kind === "native" ? t("services_mgr.badge_native") : t("ui_services.ia")}
                          </span>
                          {report && report.circuitState !== "closed" ? (
                            <span className="font-mono text-[10.5px] font-medium text-amber-500">
                              · CB {report.circuitState}
                            </span>
                          ) : null}
                          {cooldownRemSec !== null ? (
                            <span className="font-mono text-[10.5px] font-medium tabular-nums text-amber-500">
                              {t("ui_services.retry_after")} {cooldownRemSec}s
                            </span>
                          ) : null}
                        </div>
                        <div className="truncate text-[11px] text-[var(--hibi-text-muted)]">
                          {report
                            ? report.message
                            : row.detail || t("ui_services.aguardando_verificacao")}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {report && report.latencyMs !== null ? (
                        <span
                          className={`font-mono text-[11px] tabular-nums ${statusTextClass(status)}`}
                        >
                          {report.latencyMs}ms
                        </span>
                      ) : (
                        <span className="text-[11px] text-[var(--hibi-text-muted)]">—</span>
                      )}
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        disabled={isRowChecking}
                        title={t("ui_services.verificar", { label: row.label })}
                        aria-label={t("ui_services.verificar_saude_de", { label: row.label })}
                        onClick={() => {
                          if (row.kind === "native" && typeof row.nativeServiceId === "number") {
                            void probeSingleProvider({
                              kind: "native",
                              serviceId: row.nativeServiceId,
                            });
                          } else if (row.kind === "ai" && row.aiServiceId) {
                            void probeSingleProvider({
                              kind: "ai",
                              aiServiceId: row.aiServiceId,
                            });
                          }
                        }}
                      >
                        {isRowChecking ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Google Free Bypass, BingAuthManager & RequestPacer Telemetry */}
        {systemHealth && (systemHealth.googleFree || systemHealth.bingAuth) ? (
          <div className="space-y-2.5 px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
              {t("ui_services.motores_gratuitos_auto_auth_requestpacer")} </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {systemHealth.googleFree ? (
                <div
                  data-testid="google-free-health-card"
                  className="flex flex-col justify-between gap-2 rounded-xl border border-[var(--hibi-border)]/80 bg-[var(--hibi-elevated)]/20 px-3 py-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            systemHealth.googleFree.bypassActive
                              ? "bg-amber-500"
                              : systemHealth.googleFree.status === "healthy"
                                ? "bg-emerald-500"
                                : "bg-[var(--hibi-text-muted)]/45"
                          }`}
                        />
                        <span className="text-xs font-medium text-[var(--hibi-text)]">
                          {t("ui_services.google_free_endpoint")} </span>
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[var(--hibi-text-muted)]">
                        {systemHealth.googleFree.bypassActive
                          ? t("ui_services.bypass_ativo", { v1: systemHealth.googleFree.bypassUntil &&
                              systemHealth.googleFree.bypassUntil > nowMs
                                ? ` (${Math.max(
                                    1,
                                    Math.ceil((systemHealth.googleFree.bypassUntil - nowMs) / 1000)
                                  )}s)`
                                : "", v2: systemHealth.googleFree.bypassReason ?? t("ui_services.failover_automatico") })
                          : systemHealth.googleFree.activeMirrorHost
                            ? t("ui_services.espelho", { activeMirrorHost: systemHealth.googleFree.activeMirrorHost, v2: systemHealth.googleFree.lastLatencyMs
                                  ? ` · ${systemHealth.googleFree.lastLatencyMs}ms`
                                  : "" })
                            : t("ui_services.pronto_para_sonda")}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="google-free-probe-btn"
                      disabled={googleFreeBusy}
                      onClick={() => void handleGoogleFreeAction("probe")}
                      className="h-7 px-2.5 text-[11px]"
                    >
                      {googleFreeBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      <span>{t("services_mgr.btn_test")}</span>
                    </Button>
                    {systemHealth.googleFree.bypassActive ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid="google-free-clear-bypass-btn"
                        disabled={googleFreeBusy}
                        onClick={() => void handleGoogleFreeAction("clear-bypass")}
                        className="h-7 px-2.5 text-[11px]"
                      >
                        <span>{t("ui_services.desativar_bypass")}</span>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid="google-free-enable-bypass-btn"
                        disabled={googleFreeBusy}
                        onClick={() => void handleGoogleFreeAction("bypass")}
                        className="h-7 px-2.5 text-[11px]"
                      >
                        <span>{t("ui_services.ativar_bypass")}</span>
                      </Button>
                    )}
                  </div>
                </div>
              ) : null}

              {systemHealth.bingAuth ? (
                <div
                  data-testid="bing-auth-health-card"
                  className="flex flex-col justify-between gap-1.5 rounded-xl border border-[var(--hibi-border)]/80 bg-[var(--hibi-elevated)]/20 px-3 py-2.5"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        systemHealth.bingAuth.hasEdgeToken || systemHealth.bingAuth.hasWebSession
                          ? "bg-emerald-500"
                          : "bg-[var(--hibi-text-muted)]/45"
                      }`}
                    />
                    <span className="text-xs font-medium text-[var(--hibi-text)]">
                      {t("ui_services.bingauthmanager_re_auth_automatico")} </span>
                  </div>
                  <div className="text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
                    {systemHealth.bingAuth.hasEdgeToken
                      ? t("ui_services.token_edge_jwt_ativo_expira_em_s", { v1: systemHealth.bingAuth.edgeExpiresInSec ?? 0 })
                      : systemHealth.bingAuth.hasWebSession
                        ? t("ui_services.sessao_web_ativa", { v1: systemHealth.bingAuth.webHost ?? "www.bing.com" })
                        : t("ui_services.token_sob_demanda_renovacao_automatica_em_")}
                  </div>
                  <div className="text-[10.5px] text-[var(--hibi-text-muted)] tabular-nums">
                    {t("ui_services.renovacoes")} {systemHealth.bingAuth.refreshCount} {t("ui_services.re_auths")}{" "}
                    {systemHealth.bingAuth.reauthCount}
                  </div>
                </div>
              ) : null}
            </div>

            {systemHealth.pacer && systemHealth.pacer.length > 0 ? (
              <div
                data-testid="request-pacer-telemetry"
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-[var(--hibi-border)]/60 bg-[var(--hibi-elevated)]/20 px-3 py-1.5 text-[11px] text-[var(--hibi-text-muted)] tabular-nums"
              >
                <span className="font-medium text-[var(--hibi-text)]">RequestPacer:</span>
                {systemHealth.pacer.slice(0, 5).map((bucket) => (
                  <span key={bucket.serviceKey} className="font-mono text-[10.5px]">
                    {bucket.serviceKey} ({bucket.minIntervalMs}ms · {bucket.totalRequests} req
                    {bucket.totalThrottled > 0 ? t("ui_services.paced", { totalThrottled: bucket.totalThrottled }) : ""})
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
