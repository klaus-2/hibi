import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { emit as tauriEmit, listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as dialogOpen, save as dialogSave } from "@tauri-apps/plugin-dialog";
import { invokeWebRuntime } from "@/lib/webRuntime";
import {
  interceptOcrInvokeResult,
  interceptTtsInvokeArgs,
  stripInternalPluginIpcArgs,
} from "@/lib/plugins/pluginAutoPipeline";
import { shouldHideWindowOnClose } from "@/lib/runtime/windowPerformance";
import { interceptUsageTracking } from "@/lib/usage/usageInterceptor";

interface MockInternals {
  mock?: boolean;
}

interface MockWindowApi {
  __TAURI_INTERNALS__?: MockInternals;
  __TAURI__?: {
    core?: { invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
    event?: {
      listen?: <T>(event: string, cb: (ev: { event: string; payload: T }) => void) => Promise<UnlistenFn>;
      emit?: (event: string, payload?: unknown) => Promise<void>;
    };
    window?: {
      getCurrentWindow?: () => {
        label?: string;
        show?: () => Promise<void>;
        hide?: () => Promise<void>;
        minimize?: () => Promise<void>;
        toggleMaximize?: () => Promise<void>;
        close?: () => Promise<void>;
        setFocus?: () => Promise<void>;
        unminimize?: () => Promise<void>;
        startDragging?: () => Promise<void>;
        startResizeDragging?: (dir: string) => Promise<void>;
      };
    };
    dialog?: {
      open?: (opts: Record<string, unknown>) => Promise<string | null>;
      save?: (opts: Record<string, unknown>) => Promise<string | null>;
    };
  };
}

function isRealTauriRuntime(): boolean {
  const w = window as unknown as MockWindowApi;
  return Boolean(w.__TAURI_INTERNALS__ && !w.__TAURI_INTERNALS__.mock);
}

export function isTauriRuntime(): boolean {
  return isRealTauriRuntime();
}

export async function invoke<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> {
  // 1. Automatic `onTTS` pre-processing for all TTS entry points (`listen_tts`, `speak_native_voice`)
  const ttsProcessedArgs = await interceptTtsInvokeArgs(cmd, args);
  const dispatchArgs = stripInternalPluginIpcArgs(ttsProcessedArgs);

  let rawResult: T;
  if (!isRealTauriRuntime()) {
    const mockInvoke = (window as unknown as MockWindowApi).__TAURI__?.core?.invoke;
    if (mockInvoke) {
      rawResult = await mockInvoke<T>(cmd, dispatchArgs);
    } else {
      rawResult = await invokeWebRuntime<T>(cmd, dispatchArgs);
    }
  } else if (dispatchArgs && "signal" in dispatchArgs) {
    const { signal: _omitted, ...serializable } = dispatchArgs;
    rawResult = await tauriInvoke<T>(cmd, serializable);
  } else {
    rawResult = await tauriInvoke<T>(cmd, dispatchArgs);
  }

  // 2. Automatic `onOCR` post-processing for all OCR entry points
  const finalResult = await interceptOcrInvokeResult<T>(cmd, args, rawResult);

  // 3. Automatic non-blocking per-provider usage & quota tracking
  interceptUsageTracking(cmd, args, finalResult);

  return finalResult;
}

export async function listen<T = unknown>(
  event: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (!isRealTauriRuntime()) {
    const mockListen = (window as unknown as MockWindowApi).__TAURI__?.event?.listen;
    if (mockListen) {
      return mockListen<T>(event, (ev) => handler(ev.payload));
    }
    const busName = `hibi:bus:${event}`;
    const listener = (ev: Event) => {
      const custom = ev as CustomEvent<T>;
      handler(custom.detail);
    };
    window.addEventListener(busName, listener);
    return () => {
      window.removeEventListener(busName, listener);
    };
  }
  return tauriListen<T>(event, (ev) => handler(ev.payload));
}

export async function emit(event: string, payload?: unknown): Promise<void> {
  if (!isRealTauriRuntime()) {
    const mockEmit = (window as unknown as MockWindowApi).__TAURI__?.event?.emit;
    if (mockEmit) {
      await mockEmit(event, payload);
      return;
    }
    window.dispatchEvent(new CustomEvent(`hibi:bus:${event}`, { detail: payload }));
    return;
  }
  await tauriEmit(event, payload);
}

export function getWindowLabel(): string {
  const params = new URLSearchParams(window.location.search);
  const q = params.get("window");
  if (q) return q;
  if (isRealTauriRuntime()) {
    try {
      return getCurrentWindow().label;
    } catch {
      return "main";
    }
  }
  const mockWin = (window as unknown as MockWindowApi).__TAURI__?.window?.getCurrentWindow?.();
  return mockWin?.label || "main";
}

export const windowControls = {
  startDrag: async () => {
    if (isRealTauriRuntime()) await getCurrentWindow().startDragging().catch(() => {});
    else (window as unknown as MockWindowApi).__TAURI__?.window?.getCurrentWindow?.()?.startDragging?.();
  },
  startResize: async () => {
    if (isRealTauriRuntime()) {
      await getCurrentWindow().startResizeDragging("SouthEast").catch(() => {});
    } else {
      (window as unknown as MockWindowApi).__TAURI__?.window?.getCurrentWindow?.()?.startResizeDragging?.("SouthEast");
    }
  },
  minimize: async (hideToTray: boolean) => {
    if (isRealTauriRuntime()) {
      const w = getCurrentWindow();
      if (hideToTray) await w.hide().catch(() => {});
      else await w.minimize().catch(() => {});
    }
  },
  toggleMaximize: async () => {
    if (isRealTauriRuntime()) await getCurrentWindow().toggleMaximize().catch(() => {});
  },
  showSelf: async () => {
    if (isRealTauriRuntime()) {
      const w = getCurrentWindow();
      await w.show().catch(() => {});
      await w.unminimize().catch(() => {});
      await w.setFocus().catch(() => {});
    }
  },
  closeSelf: async (label: string, minimizeToTrayOnClose: boolean) => {
    if (label === "main") {
      if (!minimizeToTrayOnClose) {
        await invoke("exit_app").catch(() => {});
      } else {
        await invoke("close_window", { label: "main", hideOnly: true }).catch(() => {});
      }
      return;
    }
    const hideOnly = shouldHideWindowOnClose(label);
    await invoke("close_window", { label, hideOnly }).catch(() => {});
  },
};

export async function openExternalUrl(url: string): Promise<void> {
  if (!url) return;
  if (isRealTauriRuntime() || (window as unknown as MockWindowApi).__TAURI__?.core?.invoke) {
    await invoke("open_external_url", { url }).catch(() => {});
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export async function pickDirectoryDialog(title: string): Promise<string | null> {
  if (!isRealTauriRuntime()) {
    const fn = (window as unknown as MockWindowApi).__TAURI__?.dialog?.open;
    if (fn) return fn({ directory: true, title });
    return null;
  }
  const res = await dialogOpen({ directory: true, title });
  return typeof res === "string" ? res : null;
}

export async function saveFilePathDialog(opts: {
  title: string;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
}): Promise<string | null> {
  if (!isRealTauriRuntime()) {
    const fn = (window as unknown as MockWindowApi).__TAURI__?.dialog?.save;
    if (fn) return fn(opts);
    return null;
  }
  const res = await dialogSave(opts);
  return typeof res === "string" ? res : null;
}
