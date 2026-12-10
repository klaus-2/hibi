import React, { useEffect } from "react";
import { AlertCircle, Check, Sparkles, X } from "lucide-react";
import {
  type AppUpdateStatus,
  type BootstrapPayload,
  type HibiNavTab,
  type HibiThemeConfig,
} from "@/types/hibi";
import { getWindowLabel, invoke, isTauriRuntime, listen } from "@/lib/tauri";
import { registerWebRuntimeUiHandlers } from "@/lib/runtime/webEventBus";
import {
  APP_VERSION,
  isNewerVersion,
  localizeInstallErrorRecord,
  normalizeUpdateOptions,
} from "@/lib/githubUpdater";
import { translateFromCatalog, translateNow } from "@/lib/i18n/i18nEngine";
import { syncNativeTrayMenuLabels } from "@/lib/i18n/trayMenuI18n";
import { normalizeInternetOptions } from "@/lib/resilience/resilienceConfig";
import {
  SINGLE_INSTANCE_EVENT_NAME,
  normalizeSingleInstanceOptions,
  type SingleInstanceEventPayload,
} from "@/lib/singleInstance/singleInstanceEngine";
import { browserSingleInstanceCoordinator } from "@/lib/singleInstance/singleInstanceCoordinator";
import {
  BOOTSTRAP_CACHE_STORAGE_KEY,
  getWindowHydrationProfile,
  readCachedBootstrapPayload,
  writeCachedBootstrapPayload,
} from "@/lib/runtime/windowPerformance";
import { applyHibiThemeToDocument, readInitialHibiTheme } from "@/theme/hibiTheme";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";

function scheduleIdleWork(task: () => void, timeoutMs = 1200): () => void {
  const win = window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof win.requestIdleCallback === "function") {
    const id = win.requestIdleCallback(task, { timeout: timeoutMs });
    return () => win.cancelIdleCallback?.(id);
  }
  const timer = window.setTimeout(task, Math.min(timeoutMs, 180));
  return () => window.clearTimeout(timer);
}

function HibiToastHost() {
  const { t } = useI18n();
  const toastMsg = useHibiStore((s) => s.toastMsg);
  const toastDetail = useHibiStore((s) => s.toastDetail);
  const toastVariant = useHibiStore((s) => s.toastVariant);
  const clearToast = useHibiStore((s) => s.clearToast);
  const isCompactPopup = typeof window !== "undefined" && window.innerHeight <= 360;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-none fixed end-3 z-[9999] flex max-w-[min(92vw,340px)] flex-col items-end ${
        isCompactPopup ? "top-11" : "bottom-4 end-4"
      }`}
    >
      {toastMsg ? (
        <div className="pointer-events-auto flex w-full items-center gap-3 rounded-2xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-elevated)] px-3.5 py-2.5 text-[var(--hibi-text)] shadow-lg">
          {toastVariant === "success" ? (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-300 ring-1 ring-emerald-400/45">
              <Check className="h-3.5 w-3.5 stroke-[2.6]" />
            </span>
          ) : toastVariant === "error" ? (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-rose-400/20 text-rose-300 ring-1 ring-rose-400/45">
              <AlertCircle className="h-3.5 w-3.5" />
            </span>
          ) : (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)] ring-1 ring-[var(--hibi-accent-pill-border)]">
              <Sparkles className="h-3.5 w-3.5" />
            </span>
          )}

          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-semibold leading-tight text-[var(--hibi-text)]">
              {toastMsg}
            </div>
            {toastDetail ? (
              <div className="mt-0.5 truncate text-[11px] leading-tight text-[var(--hibi-text-muted)]">
                {toastDetail}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            onClick={clearToast}
            aria-label={t("ui_misc.fechar_aviso")}
            className="shrink-0 cursor-pointer rounded-full p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-white/10 hover:text-[var(--hibi-text)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function HibiStoreRuntime({ children }: { children: React.ReactNode }) {
  const updateOpts = useHibiStore((s) => s.options?.Update);
  const internetOpts = useHibiStore((s) => s.options?.Internet);
  const initialized = useHibiStore((s) => s.initialized);

  useEffect(() => {
    let alive = true;
    const windowLabel = getWindowLabel();
    const profile = getWindowHydrationProfile(windowLabel);
    const isMainWindow = profile.tier === "full";
    const cancelIdleHandles: (() => void)[] = [];

    applyHibiThemeToDocument(useHibiStore.getState().hibiTheme ?? readInitialHibiTheme());

    if (isMainWindow) {
      const i18nState = useHibiStore.getState();
      const activeLoc = i18nState.uiLocales[i18nState.activeUiLocale];
      if (activeLoc && Object.keys(activeLoc.messages).length > 0) {
        void syncNativeTrayMenuLabels((key, params, fallback) =>
          translateFromCatalog(i18nState.uiLocales, i18nState.activeUiLocale, key, params, fallback)
        );
      }
    }

    // Instant Frame-0 hydration from warm localStorage snapshot so secondary windows
    // (options, about, popup, screen-capture, etc.) render populated UI immediately before IPC resolves.
    if (profile.hydrateFromCacheFirst && !useHibiStore.getState().initialized) {
      const cached = readCachedBootstrapPayload();
      if (cached) {
        useHibiStore.getState().hydrateBootstrap(cached);
      }
    }

    let unregisterWebUi: (() => void) | null = null;
    if (!isTauriRuntime() && isMainWindow) {
      unregisterWebUi = registerWebRuntimeUiHandlers({
        openOcrWorkspace: () => {
          if (!alive) return;
          useHibiStore.getState().openOcrWorkspace();
        },
        openContinuousOcr: () => {
          if (!alive) return;
          useHibiStore.getState().openContinuousOcr(null);
        },
        openFloatingPopup: (text, opts) => {
          if (!alive) return;
          useHibiStore.getState().openFloatingPopup(text, opts);
        },
      });
    }

    if (profile.runSingleInstance && !isTauriRuntime()) {
      browserSingleInstanceCoordinator.start({
        onActivation: (payload) => {
          if (!alive) return;
          useHibiStore.getState().applySingleInstanceEvent(payload);
        },
        onStatusChange: (status, handoffAcked) => {
          if (!alive) return;
          useHibiStore.getState().setSingleInstanceStatus(status, handoffAcked);
        },
        shouldForwardArgs: () =>
          normalizeSingleInstanceOptions(useHibiStore.getState().options?.General).forwardArgs,
      });
    }

    invoke<BootstrapPayload>("get_bootstrap_state")
      .then((data) => {
        if (!alive) return;
        useHibiStore.getState().hydrateBootstrap(data);
        writeCachedBootstrapPayload(data);

        const runSecondaryChecks = () => {
          if (!alive) return;
          if (profile.runUpdateStatusCheck) {
            void useHibiStore
              .getState()
              .refreshUpdateStatus()
              .then(() => {
                if (!alive || !isMainWindow) return;
                const installErr = useHibiStore.getState().updateStatus.last_install_error;
                if (installErr) {
                  useHibiStore.getState().showToast(
                    translateNow(
                      "ui_updates.install_error_banner_title",
                      undefined,
                      "A última instalação da atualização falhou"
                    ),
                    localizeInstallErrorRecord(installErr),
                    "error"
                  );
                }
              });
          }

          if (profile.runHealthCheck) {
            void useHibiStore.getState().fetchSystemHealth({ silent: true });
          }
        };

        if (profile.runUpdateStatusCheck || profile.runHealthCheck) {
          if (profile.deferBackgroundChecks) {
            cancelIdleHandles.push(scheduleIdleWork(runSecondaryChecks, 900));
          } else {
            runSecondaryChecks();
          }
        }

        if (profile.runSingleInstance) {
          void invoke<SingleInstanceEventPayload[]>("consume_pending_single_instance")
            .then((pending) => {
              if (!alive) return;
              if (Array.isArray(pending)) {
                for (const ev of pending) {
                  useHibiStore.getState().applySingleInstanceEvent(ev);
                }
              }
              void useHibiStore.getState().refreshSingleInstanceStatus();
            })
            .catch(() => {
              void useHibiStore.getState().refreshSingleInstanceStatus();
            });
        }

        if (isMainWindow) {
          const upd = normalizeUpdateOptions(data.options?.Update);
          if (
            upd.LastSeenVersion &&
            isNewerVersion(APP_VERSION, upd.LastSeenVersion)
          ) {
            useHibiStore.getState().openWhatsNew(upd.GithubRepo);
          }
        }
      })
      .catch((err) => {
        console.error("Hibi bootstrap failed:", err);
      });

    const unsubs: (() => void)[] = [];
    void listen<BootstrapPayload>("hibi://options-updated", (p) => {
      if (!p) return;
      useHibiStore.getState().applyOptionsUpdate(p);
      writeCachedBootstrapPayload(p);
    }).then((fn) => unsubs.push(fn));

    void listen<HibiThemeConfig>("hibi://theme-updated", (t) => {
      if (!t) return;
      useHibiStore.getState().setHibiThemeFromRemote(t);
    }).then((fn) => unsubs.push(fn));

    if (profile.runUpdateStatusCheck) {
      void listen<AppUpdateStatus>("hibi://update-status", (st) => {
        if (!st) return;
        useHibiStore.getState().setUpdateStatusFromRemote(st);
      }).then((fn) => unsubs.push(fn));
    }

    if (profile.listenNavigationEvents) {
      void listen<boolean>("hibi://mouse-mode-changed", (on) => {
        useHibiStore.getState().setMouseModeOn(Boolean(on));
      }).then((fn) => unsubs.push(fn));

      void listen<{ tab?: HibiNavTab }>("hibi://navigate", (payload) => {
        if (payload?.tab) useHibiStore.getState().setActiveTab(payload.tab);
      }).then((fn) => unsubs.push(fn));
    }

    if (profile.runSingleInstance) {
      void listen<SingleInstanceEventPayload>(SINGLE_INSTANCE_EVENT_NAME, (payload) => {
        if (!payload) return;
        useHibiStore.getState().applySingleInstanceEvent(payload);
      }).then((fn) => unsubs.push(fn));
    }

    void listen<unknown>("hibi://locale-updated", (payload) => {
      const store = useHibiStore.getState();
      const rawName =
        typeof payload === "string"
          ? payload
          : payload && typeof payload === "object" && "name" in payload && typeof (payload as { name?: unknown }).name === "string"
            ? (payload as { name: string }).name
            : "";
      const candidate = rawName.trim();
      if (candidate && store.uiLocales[candidate]) {
        store.setActiveUiLocale(candidate);
      } else {
        store.syncDirectionFromStorage();
      }
    }).then((fn) => unsubs.push(fn));

    if (profile.tier !== "minimal") {
      void listen<unknown>("hibi://native-voice-ended", () => {
        if (useHibiStore.getState().activeSpeakingVoiceId !== null) {
          useHibiStore.setState({ activeSpeakingVoiceId: null });
        }
        window.dispatchEvent(new CustomEvent("hibi:tts-ended"));
      }).then((fn) => unsubs.push(fn));
    }

    const onStorage = (ev: StorageEvent) => {
      if (
        ev.key === "hibi.i18n.activeLocale.v1" ||
        ev.key === "hibi.i18n.dirPreference.v1" ||
        ev.key === "hibi.i18n.resolvedDir.v1"
      ) {
        useHibiStore.getState().syncDirectionFromStorage();
      } else if (ev.key === BOOTSTRAP_CACHE_STORAGE_KEY) {
        const latest = readCachedBootstrapPayload();
        if (latest) {
          useHibiStore.getState().applyOptionsUpdate(latest);
        }
      }
    };
    window.addEventListener("storage", onStorage);

    return () => {
      alive = false;
      for (const cancel of cancelIdleHandles) cancel();
      window.removeEventListener("storage", onStorage);
      unregisterWebUi?.();
      for (const fn of unsubs) fn();
      if (profile.runSingleInstance && !isTauriRuntime()) {
        browserSingleInstanceCoordinator.stop();
      }
    };
  }, []);

  useEffect(() => {
    if (!initialized || getWindowLabel() !== "main") return;
    const upd = normalizeUpdateOptions(updateOpts);
    if (!upd.CheckForUpdates) return;

    const intervalMs = upd.CheckIntervalMinutes * 60 * 1000;
    const timer = window.setInterval(() => {
      void useHibiStore.getState().checkForUpdates({ silent: true });
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [
    initialized,
    updateOpts?.CheckForUpdates,
    updateOpts?.CheckIntervalMinutes,
    updateOpts?.GithubRepo,
    updateOpts?.IncludePrereleases,
  ]);

  useEffect(() => {
    if (!initialized || getWindowLabel() !== "main") return;
    const net = normalizeInternetOptions(internetOpts);
    if (!net.HealthCheckEnabled || net.HealthCheckIntervalSec <= 0) return;

    const intervalMs = net.HealthCheckIntervalSec * 1000;
    const timer = window.setInterval(() => {
      void useHibiStore.getState().fetchSystemHealth({ silent: true });
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [
    initialized,
    internetOpts?.HealthCheckEnabled,
    internetOpts?.HealthCheckIntervalSec,
  ]);

  return (
    <>
      {children}
      <HibiToastHost />
    </>
  );
}
