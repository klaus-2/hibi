import type { StateCreator } from "zustand";
import type {
  AppUpdateStatus,
  GitHubReleaseEntry,
  UpdateCheckResult,
} from "@/types/hibi";
import { invoke } from "@/lib/tauri";
import {
  APP_VERSION,
  createInitialUpdateStatus,
  getLocalFallbackReleases,
  isRustUpdaterCancelledError,
  localizeRustUpdaterError,
  normalizeInstallErrorRecord,
  normalizeUpdateOptions,
} from "@/lib/githubUpdater";
import { translateNow } from "@/lib/i18n/i18nEngine";
import type { HibiStoreState, UpdateSlice } from "@/store/types";

function normalizeRemoteUpdateStatus(status: AppUpdateStatus): AppUpdateStatus {
  const normalizedInstallError = normalizeInstallErrorRecord(status.last_install_error);
  return {
    ...status,
    error: status.error ? localizeRustUpdaterError(status.error) : null,
    last_install_error: normalizedInstallError,
  };
}

let autoRestartInterval: number | null = null;

function stopAutoRestartTimer(): void {
  if (autoRestartInterval !== null) {
    window.clearInterval(autoRestartInterval);
    autoRestartInterval = null;
  }
}

export const createUpdateSlice: StateCreator<HibiStoreState, [], [], UpdateSlice> = (set, get) => {
  const startAutoRestartCountdown = () => {
    stopAutoRestartTimer();
    set({ autoRestartSeconds: 10 });
    autoRestartInterval = window.setInterval(() => {
      const cur = get().autoRestartSeconds;
      if (cur === null) {
        stopAutoRestartTimer();
        return;
      }
      if (cur <= 1) {
        stopAutoRestartTimer();
        set({ autoRestartSeconds: null });
        void get().installUpdate(true);
      } else {
        set({ autoRestartSeconds: cur - 1 });
      }
    }, 1000);
  };

  return {
    updateStatus: createInitialUpdateStatus(APP_VERSION),
    releases: getLocalFallbackReleases(),
    releasesLoading: false,
    releasesError: null,
    whatsNewOpen: false,
    autoRestartSeconds: null,

    setUpdateStatusFromRemote: (status: AppUpdateStatus) => {
      const localizedStatus = normalizeRemoteUpdateStatus(status);
      set({ updateStatus: localizedStatus });
      if (localizedStatus.auto_restart_pending && get().autoRestartSeconds === null) {
        startAutoRestartCountdown();
      } else if (!localizedStatus.auto_restart_pending && localizedStatus.state !== "ready") {
        stopAutoRestartTimer();
        set({ autoRestartSeconds: null });
      }
    },

    refreshUpdateStatus: async () => {
      const st = await invoke<AppUpdateStatus>("get_update_status").catch(() => null);
      if (st) {
        const localizedStatus = normalizeRemoteUpdateStatus(st);
        set({ updateStatus: localizedStatus });
        if (localizedStatus.auto_restart_pending && get().autoRestartSeconds === null) {
          startAutoRestartCountdown();
        }
      }
    },

    checkForUpdates: async (params) => {
      const silent = Boolean(params?.silent);
      const updOpts = normalizeUpdateOptions(get().options?.Update);
      const repo = params?.repo?.trim() || updOpts.GithubRepo;
      const includePrereleases =
        typeof params?.includePrereleases === "boolean"
          ? params.includePrereleases
          : updOpts.IncludePrereleases;

      set((s) => ({
        updateStatus: { ...s.updateStatus, state: "checking", error: null },
      }));

      try {
        const res = await invoke<UpdateCheckResult>("check_updates", {
          repo,
          includePrereleases,
        });
        const fresh = await invoke<AppUpdateStatus>("get_update_status").catch(() => null);
        if (fresh) {
          set({ updateStatus: normalizeRemoteUpdateStatus(fresh) });
        } else {
          set((s) => ({
            updateStatus: {
              ...s.updateStatus,
              state: res.update_available ? "available" : "up_to_date",
              current_version: res.current_version || APP_VERSION,
              latest_version: res.latest_version,
              release_name: res.release_name,
              changelog: res.changelog,
              release_url: res.release_url,
              published_at: res.published_at,
              asset_name: res.asset_name || null,
              asset_size: res.asset_size,
              error: null,
              last_checked_at: new Date().toISOString(),
            },
          }));
        }

        if (res.update_available) {
          void get().loadReleaseChangelog(repo);
          if (!silent) {
            get().showToast(
              translateNow(
                "ui_updates.nova_versao_disponivel_v",
                { latest_version: res.latest_version },
                `Nova versão disponível: v${res.latest_version}`
              ),
              translateNow(
                "ui_updates.toast_open_whats_new_detail",
                undefined,
                "Abra Novidades para ver o changelog e atualizar."
              ),
              "info"
            );
          }
          if (updOpts.AutoDownload && res.asset_name) {
            await get().downloadUpdate();
          }
        } else if (!silent) {
          get().showToast(
            translateNow("ui_updates.toast_up_to_date_title", undefined, "Hibi está atualizado"),
            translateNow(
              "ui_updates.toast_current_version_detail",
              { version: APP_VERSION },
              `Versão atual: v${APP_VERSION}`
            ),
            "success"
          );
        }
        return res;
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const msg = localizeRustUpdaterError(rawMsg);
        set((s) => ({
          updateStatus: {
            ...s.updateStatus,
            state: "error",
            error: msg,
            last_checked_at: new Date().toISOString(),
          },
        }));
        if (!silent) {
          get().showToast(
            translateNow(
              "ui_updates.falha_ao_verificar_atualizacoes",
              undefined,
              "Falha ao verificar atualizações"
            ),
            msg,
            "error"
          );
        }
        return null;
      }
    },

    loadReleaseChangelog: async (repoOverride) => {
      const updOpts = normalizeUpdateOptions(get().options?.Update);
      const repo = repoOverride?.trim() || updOpts.GithubRepo;
      set({ releasesLoading: true, releasesError: null });
      try {
        const list = await invoke<GitHubReleaseEntry[]>("get_release_changelog", { repo });
        if (Array.isArray(list) && list.length > 0) {
          set({ releases: list, releasesLoading: false, releasesError: null });
          return list;
        }
        const fallbackReleases = getLocalFallbackReleases();
        set({
          releases: fallbackReleases,
          releasesLoading: false,
          releasesError: null,
        });
        return fallbackReleases;
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const msg = localizeRustUpdaterError(rawMsg);
        const fallbackReleases = getLocalFallbackReleases();
        set({
          releases: get().releases.length > 0 ? get().releases : fallbackReleases,
          releasesLoading: false,
          releasesError: msg,
        });
        return get().releases;
      }
    },

    downloadUpdate: async () => {
      const updOpts = normalizeUpdateOptions(get().options?.Update);
      set((s) => ({
        updateStatus: {
          ...s.updateStatus,
          state: "downloading",
          error: null,
        },
      }));
      try {
        const next = await invoke<AppUpdateStatus>("download_update");
        if (next) {
          const localizedNext = normalizeRemoteUpdateStatus(next);
          set({ updateStatus: localizedNext });
          if (localizedNext.state === "ready") {
            if (updOpts.AutoRestart || localizedNext.auto_restart_pending) {
              startAutoRestartCountdown();
              get().showToast(
                translateNow(
                  "ui_updates.toast_ready_autorestart_title",
                  undefined,
                  "Atualização pronta — reiniciando em breve"
                ),
                translateNow(
                  "ui_updates.toast_ready_autorestart_detail",
                  undefined,
                  "Você pode cancelar ou reiniciar imediatamente."
                ),
                "info"
              );
            } else {
              get().showToast(
                translateNow(
                  "ui_updates.toast_ready_manual_title",
                  undefined,
                  "Atualização baixada e verificada"
                ),
                translateNow(
                  "ui_updates.toast_ready_manual_detail",
                  undefined,
                  "Clique em Instalar e reiniciar quando quiser aplicar."
                ),
                "success"
              );
            }
          }
        }
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const msg = localizeRustUpdaterError(rawMsg);
        if (isRustUpdaterCancelledError(rawMsg)) {
          set((s) => ({
            updateStatus: {
              ...s.updateStatus,
              state: s.updateStatus.latest_version ? "available" : "idle",
              downloaded_bytes: 0,
              progress_percent: 0,
              error: null,
            },
          }));
          get().showToast(msg, undefined, "info");
          return;
        }
        set((s) => ({
          updateStatus: {
            ...s.updateStatus,
            state: "error",
            error: msg,
          },
        }));
        get().showToast(
          translateNow("ui_updates.toast_download_error_title", undefined, "Erro ao baixar atualização"),
          msg,
          "error"
        );
      }
    },

    cancelUpdateDownload: async () => {
      await invoke("cancel_update_download").catch(() => {});
      set((s) => ({
        updateStatus: {
          ...s.updateStatus,
          state: s.updateStatus.latest_version ? "available" : "idle",
          downloaded_bytes: 0,
          progress_percent: 0,
        },
      }));
    },

    installUpdate: async (silent = false) => {
      stopAutoRestartTimer();
      set({ autoRestartSeconds: null });
      set((s) => ({
        updateStatus: {
          ...s.updateStatus,
          state: "installing",
          auto_restart_pending: false,
          error: null,
          last_install_error: null,
        },
      }));
      try {
        await invoke("install_update", { silent });
        get().showToast(
          translateNow("ui_updates.toast_installing_title", undefined, "Instalando nova versão do Hibi..."),
          translateNow(
            "ui_updates.toast_installing_detail",
            undefined,
            "O aplicativo será reiniciado automaticamente após concluir."
          ),
          "info"
        );
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const msg = localizeRustUpdaterError(rawMsg);
        set((s) => ({
          updateStatus: {
            ...s.updateStatus,
            state: "error",
            error: msg,
          },
        }));
        get().showToast(
          translateNow("ui_updates.toast_install_failed_title", undefined, "Falha ao iniciar instalação"),
          msg,
          "error"
        );
      }
    },

    dismissInstallError: async () => {
      await invoke("dismiss_update_install_error").catch(() => {});
      set((s) => ({
        updateStatus: {
          ...s.updateStatus,
          last_install_error: null,
        },
      }));
    },

    revealUpdateArtifact: async (path: string) => {
      const trimmed = path.trim();
      if (!trimmed) return;
      try {
        await invoke("reveal_update_artifact_cmd", { path: trimmed });
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const msg = localizeRustUpdaterError(rawMsg);
        get().showToast(
          translateNow("ui_updates.install_error_banner_title", undefined, "A última instalação da atualização falhou"),
          msg,
          "error"
        );
      }
    },

    cancelAutoRestart: () => {
      stopAutoRestartTimer();
      set((s) => ({
        autoRestartSeconds: null,
        updateStatus: { ...s.updateStatus, auto_restart_pending: false },
      }));
      get().showToast(
        translateNow("ui_updates.toast_autorestart_cancelled_title", undefined, "Reinício automático cancelado"),
        translateNow("ui_updates.toast_autorestart_cancelled_detail", undefined, "Você pode instalar quando preferir.")
      );
    },

    openWhatsNew: (repoOverride) => {
      set({ whatsNewOpen: true });
      void get().loadReleaseChangelog(repoOverride);
      void invoke("mark_whats_new_seen", { version: APP_VERSION }).catch(() => {});
    },

    closeWhatsNew: () => {
      set({ whatsNewOpen: false });
      void invoke("mark_whats_new_seen", { version: APP_VERSION }).catch(() => {});
    },
  };
};
