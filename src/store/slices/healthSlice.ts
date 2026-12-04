import type { StateCreator } from "zustand";
import { invoke } from "@/lib/tauri";
import type {
  ServiceHealthReport,
  SystemHealthSnapshot,
} from "@/lib/resilience/healthCheck";
import type { HealthSlice, HibiStoreState } from "@/store/types";
import { translateNow } from "@/lib/i18n/i18nEngine";

interface HealthProbeResponse {
  snapshot: SystemHealthSnapshot;
  probed: ServiceHealthReport[];
}

function mergeProviderReports(
  existing: Record<string, ServiceHealthReport>,
  incoming: ServiceHealthReport[]
): Record<string, ServiceHealthReport> {
  if (incoming.length === 0) return existing;
  const next = { ...existing };
  for (const report of incoming) {
    next[report.serviceKey] = report;
  }
  return next;
}

export const createHealthSlice: StateCreator<HibiStoreState, [], [], HealthSlice> = (set, get) => ({
  systemHealth: null,
  providerHealthMap: {},
  healthChecking: false,
  healthCheckingKeys: [],
  lastHealthCheckAt: null,
  healthError: null,

  fetchSystemHealth: async (opts) => {
    const silent = Boolean(opts?.silent);
    if (!silent) {
      set({ healthError: null });
    }
    try {
      const snapshot = await invoke<SystemHealthSnapshot>("get_system_health");
      if (!snapshot || typeof snapshot !== "object") return null;
      set((state) => ({
        systemHealth: snapshot,
        providerHealthMap: mergeProviderReports(state.providerHealthMap, snapshot.providers ?? []),
        lastHealthCheckAt: snapshot.checkedAt,
        healthError: null,
      }));
      return snapshot;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : translateNow("ui_errors.health_fetch_failed", undefined, "Falha ao consultar saúde do sistema.");
      if (!silent) {
        set({ healthError: msg });
      }
      return null;
    }
  },

  runHealthChecks: async (params) => {
    const silent = Boolean(params?.silent);
    set({ healthChecking: true, healthError: null });
    try {
      const res = await invoke<HealthProbeResponse>("run_health_checks", {
        nativeServiceIds: params?.nativeServiceIds,
        aiServiceIds: params?.aiServiceIds,
      });
      if (!res || !res.snapshot) {
        set({ healthChecking: false });
        return null;
      }
      set((state) => ({
        systemHealth: res.snapshot,
        providerHealthMap: mergeProviderReports(
          mergeProviderReports(state.providerHealthMap, res.snapshot.providers ?? []),
          res.probed ?? []
        ),
        healthChecking: false,
        lastHealthCheckAt: res.snapshot.checkedAt,
        healthError: null,
      }));
      if (!silent) {
        const total = res.probed.length;
        const okCount = res.probed.filter((p) => p.status === "healthy" || p.status === "degraded").length;
        get().showToast(
          translateNow("ui_errors.health_check_done_title", undefined, "Health-check concluído"),
          total > 0
            ? translateNow(
                "ui_errors.health_check_done_providers",
                { ok: okCount, total, ms: res.snapshot.serverLatencyMs },
                `${okCount}/${total} provedores acessíveis · Servidor ${res.snapshot.serverLatencyMs} ms`
              )
            : translateNow(
                "ui_errors.health_check_done_server",
                { ms: res.snapshot.serverLatencyMs },
                `Servidor verificado em ${res.snapshot.serverLatencyMs} ms`
              ),
          res.snapshot.status === "unhealthy" ? "error" : "success"
        );
      }
      return res.snapshot;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : translateNow("ui_errors.health_check_run_failed", undefined, "Falha ao executar health-check.");
      set({ healthChecking: false, healthError: msg });
      if (!silent) {
        get().showToast(
          translateNow("ui_errors.health_check_error_title", undefined, "Erro no health-check"),
          msg,
          "error"
        );
      }
      return null;
    }
  },

  probeSingleProvider: async (target) => {
    const key = target.kind === "native" ? `native:${target.serviceId}` : `ai:${target.aiServiceId}`;
    set((state) => ({
      healthCheckingKeys: state.healthCheckingKeys.includes(key)
        ? state.healthCheckingKeys
        : [...state.healthCheckingKeys, key],
      healthError: null,
    }));
    try {
      const res = await invoke<HealthProbeResponse>("run_health_checks", {
        nativeServiceIds: target.kind === "native" ? [target.serviceId] : [],
        aiServiceIds: target.kind === "ai" ? [target.aiServiceId] : [],
      });
      const report = res?.probed?.find((p) => p.serviceKey === key) ?? res?.probed?.[0] ?? null;
      set((state) => ({
        systemHealth: res?.snapshot ?? state.systemHealth,
        providerHealthMap: res?.probed
          ? mergeProviderReports(state.providerHealthMap, res.probed)
          : state.providerHealthMap,
        healthCheckingKeys: state.healthCheckingKeys.filter((k) => k !== key),
        lastHealthCheckAt: res?.snapshot?.checkedAt ?? state.lastHealthCheckAt,
      }));
      return report;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : translateNow("ui_errors.health_probe_failed", undefined, "Falha ao testar provedor.");
      set((state) => ({
        healthCheckingKeys: state.healthCheckingKeys.filter((k) => k !== key),
        healthError: msg,
      }));
      return null;
    }
  },

  resetHealthCircuits: async (key) => {
    try {
      const snapshot = await invoke<SystemHealthSnapshot>("reset_health_circuits", {
        key: key ?? null,
      });
      if (snapshot && typeof snapshot === "object") {
        set((state) => {
          const nextMap = { ...state.providerHealthMap };
          if (key) {
            delete nextMap[key];
          } else {
            for (const [k, report] of Object.entries(nextMap)) {
              if (report.circuitState !== "closed" || report.status === "cooldown") {
                nextMap[k] = {
                  ...report,
                  circuitState: "closed",
                  retryAfterMs: null,
                  retryAfterUntil: null,
                  status: report.status === "cooldown" ? "unknown" : report.status,
                };
              }
            }
          }
          return {
            systemHealth: snapshot,
            providerHealthMap: nextMap,
            lastHealthCheckAt: snapshot.checkedAt,
            healthError: null,
          };
        });
        get().showToast(
          translateNow("ui_errors.health_circuits_reset_title", undefined, "Circuit breakers resetados"),
          key
            ? translateNow(
                "ui_errors.health_circuit_reopened",
                { key },
                `Circuito ${key} reaberto para tráfego.`
              )
            : translateNow(
                "ui_errors.health_circuits_all_closed",
                undefined,
                "Todos os circuitos redefinidos para fechado."
              ),
          "info"
        );
        return snapshot;
      }
      return null;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : translateNow("ui_errors.health_circuits_reset_failed", undefined, "Falha ao resetar circuitos.");
      set({ healthError: msg });
      get().showToast(
        translateNow("ui_errors.health_circuits_reset_error_title", undefined, "Erro ao resetar circuitos"),
        msg,
        "error"
      );
      return null;
    }
  },
});
