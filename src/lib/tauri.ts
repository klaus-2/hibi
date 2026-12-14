import { Channel, invoke as tauriInvoke } from "@tauri-apps/api/core";
import { emit as tauriEmit, listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as dialogOpen, save as dialogSave } from "@tauri-apps/plugin-dialog";
import { StreamingGlossaryProjector } from "@/lib/streaming/sseParser";
import {
  interceptOcrInvokeResult,
  interceptTtsInvokeArgs,
  stripInternalPluginIpcArgs,
} from "@/lib/plugins/pluginAutoPipeline";
import { shouldHideWindowOnClose } from "@/lib/runtime/windowPerformance";
import { interceptUsageTracking } from "@/lib/usage/usageInterceptor";
import {
  lookupCachedTranslation,
  storeCachedTranslation,
  type TranslationCacheLookupKey,
} from "@/lib/cache/translationCache";
import {
  RequestCoalescer,
  buildTranslationCoalesceKey,
  type RequestCoalescerStats,
  type TranslationCoalesceContextPair,
} from "@/lib/resilience/requestCoalescer";
import {
  restoreGlossaryInTranslation,
  type GlossaryTranslationPlan,
} from "@/lib/glossary/glossaryEngine";
import { glossaryStore } from "@/lib/glossary/glossaryStore";
import {
  emitWebBusEvent,
  listenWebBusEvent,
} from "@/lib/runtime/webEventBus";
import {
  LOCAL_NMT_SERVICE_ID,
  LOCAL_NMT_SERVICE_META,
  translateLocalNmt,
} from "@/lib/nmt/localNmtEngine";
import {
  loadOfflineTranslationSettings,
  resolveHibiLangIdToNmtCode,
} from "@/lib/nmt/nmtModelStore";
import { AI_SERVICE_ID_BASE } from "@/types/ai";
import type { TranslationOutput } from "@/types/hibi";

function shouldRouteToLocalNmt(serviceId: number): { useLocal: boolean; failover: boolean } {
  if (serviceId === LOCAL_NMT_SERVICE_ID) {
    return { useLocal: true, failover: false };
  }
  if (serviceId > AI_SERVICE_ID_BASE) {
    return { useLocal: false, failover: false };
  }
  const settings = loadOfflineTranslationSettings();
  if (settings.offlineOnlyMode) {
    return { useLocal: true, failover: true };
  }
  const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
  if (settings.autoOfflineFallback && isOffline) {
    return { useLocal: true, failover: true };
  }
  return { useLocal: false, failover: false };
}

async function runDirectLocalNmt(params: {
  serviceId: number;
  text: string;
  fromLang: number;
  toLang: number;
  failover: boolean;
  signal?: AbortSignal;
  onDelta?: (delta: string, ttftMs: number, chunkCount: number) => void;
}): Promise<TranslationOutput> {
  const fromCode = resolveHibiLangIdToNmtCode(params.fromLang);
  const toCode = resolveHibiLangIdToNmtCode(params.toLang);
  const res = await translateLocalNmt({
    text: params.text,
    fromCode,
    toCode,
    signal: params.signal,
    onDelta: params.onDelta,
  });
  const suffix = params.failover ? " · Offline Failover" : "";
  return {
    service_id: LOCAL_NMT_SERVICE_ID,
    service_name: LOCAL_NMT_SERVICE_META.name,
    translation: res.translation,
    source_language: params.fromLang,
    target_language: params.toLang,
    data: `${res.backendLabel} · ${res.latencyMs}ms${suffix}`,
    service_link: "",
    error: null,
  };
}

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

let webRuntimeModulePromise: Promise<typeof import("@/lib/webRuntime")> | null = null;

function loadWebRuntimeModule(): Promise<typeof import("@/lib/webRuntime")> {
  if (!webRuntimeModulePromise) {
    webRuntimeModulePromise = import("@/lib/webRuntime");
  }
  return webRuntimeModulePromise;
}

function extractTranslateCacheKey(args?: Record<string, unknown>): TranslationCacheLookupKey | null {
  if (!args) return null;
  const serviceId = Number(args.serviceId);
  const fromLang = Number(args.fromLang ?? 1);
  const toLang = Number(args.toLang);
  const text = typeof args.text === "string" ? args.text : "";
  if (!Number.isFinite(serviceId) || !Number.isFinite(toLang) || !text.trim()) return null;
  return { serviceId, fromLang, toLang, text };
}

function extractContextWindowPairs(
  args?: Record<string, unknown>
): TranslationCoalesceContextPair[] | undefined {
  if (!args || !Array.isArray(args.contextWindow)) return undefined;
  const pairs: TranslationCoalesceContextPair[] = [];
  for (const item of args.contextWindow) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.source === "string" && typeof rec.target === "string") {
      pairs.push({ source: rec.source, target: rec.target });
    }
  }
  return pairs.length > 0 ? pairs : undefined;
}

function isTranslationOutputLike(value: unknown): value is TranslationOutput {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return typeof obj.translation === "string" && "error" in obj;
}

/**
 * Shared in-flight translation coalescer deduplicating identical concurrent requests
 * across `invoke("translate_text", ...)` and `invokeTranslateStream(...)`
 * (TranslateView, PopupWindow, FloatingPopupPreview, DocumentsView, BatchTranslateView, OCR).
 *
 * Uses a 30ms abort-grace window so rapid abort-then-redispatch sequences (e.g., double-click
 * or overlapping hotkeys on identical text) reclaim the live upstream request instead of
 * cancelling and spending quota twice.
 */
export const translationRequestCoalescer = new RequestCoalescer<
  TranslationOutput,
  TranslateStreamProgress
>({
  abortGraceMs: 30,
  cloneResult: (output) => ({ ...output }),
});

export function getTranslationCoalescerStats(): RequestCoalescerStats {
  return translationRequestCoalescer.getStats();
}

export async function invoke<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> {
  // 0. Prepare Glossary masking & local translation cache lookup (text + pair + engine + glossary)
  const bypassCache = Boolean(args && args.bypassCache === true);
  const bypassGlossary = Boolean(args && args.bypassGlossary === true);
  const translateCacheKey = cmd === "translate_text" ? extractTranslateCacheKey(args) : null;
  let glossaryPlan: GlossaryTranslationPlan | null = null;
  if (translateCacheKey && !bypassGlossary) {
    glossaryPlan = glossaryStore.prepareForTranslation({
      text: translateCacheKey.text,
      fromLang: translateCacheKey.fromLang,
      toLang: translateCacheKey.toLang,
    });
    if (glossaryPlan.fingerprint) {
      translateCacheKey.glossaryFingerprint = glossaryPlan.fingerprint;
    }
  }
  if (translateCacheKey && !bypassCache) {
    const cached = lookupCachedTranslation(translateCacheKey);
    if (cached) {
      return cached as unknown as T;
    }
  }

  // 1. Automatic `onTTS` pre-processing for all TTS entry points (`listen_tts`, `speak_native_voice`)
  const ttsProcessedArgs = await interceptTtsInvokeArgs(cmd, args);
  const rawDispatchArgs = stripInternalPluginIpcArgs(ttsProcessedArgs);
  // Strip internal client-only flags before sending over Tauri IPC & inject masked glossary text
  let dispatchArgs = rawDispatchArgs;
  if (dispatchArgs && ("bypassCache" in dispatchArgs || "bypassGlossary" in dispatchArgs)) {
    const { bypassCache: _bc, bypassGlossary: _bg, ...rest } = dispatchArgs;
    dispatchArgs = rest;
  }
  if (glossaryPlan && glossaryPlan.appliedCount > 0 && dispatchArgs) {
    dispatchArgs = {
      ...dispatchArgs,
      text: glossaryPlan.maskedText,
    };
  }

  const localRoute =
    cmd === "translate_text" && dispatchArgs
      ? shouldRouteToLocalNmt(Number(dispatchArgs.serviceId ?? 1))
      : { useLocal: false, failover: false };

  if (cmd === "translate_text" && translateCacheKey && dispatchArgs) {
    const callerSignal =
      dispatchArgs.signal instanceof AbortSignal ? dispatchArgs.signal : undefined;
    const contextWindow = extractContextWindowPairs(dispatchArgs);
    const coalesceKey = buildTranslationCoalesceKey({
      serviceId: translateCacheKey.serviceId,
      fromLang: translateCacheKey.fromLang,
      toLang: translateCacheKey.toLang,
      text: translateCacheKey.text,
      glossaryFingerprint: translateCacheKey.glossaryFingerprint,
      contextWindow,
      bypassCache,
      extraScope: localRoute.useLocal
        ? localRoute.failover
          ? "local-failover"
          : "local"
        : undefined,
    });

    const coalescedResult = await translationRequestCoalescer.run(
      coalesceKey,
      async ({ signal: sharedSignal }) => {
        const sharedDispatchArgs: Record<string, unknown> = {
          ...dispatchArgs,
          signal: sharedSignal,
        };
        let upstreamResult: TranslationOutput;
        if (localRoute.useLocal) {
          upstreamResult = await runDirectLocalNmt({
            serviceId: Number(sharedDispatchArgs.serviceId ?? LOCAL_NMT_SERVICE_ID),
            text: String(sharedDispatchArgs.text ?? ""),
            fromLang: Number(sharedDispatchArgs.fromLang ?? 1),
            toLang: Number(sharedDispatchArgs.toLang ?? 44),
            failover: localRoute.failover,
            signal: sharedSignal,
          });
        } else if (!isRealTauriRuntime()) {
          const mockInvoke = (window as unknown as MockWindowApi).__TAURI__?.core?.invoke;
          if (mockInvoke) {
            upstreamResult = await mockInvoke<TranslationOutput>(cmd, sharedDispatchArgs);
          } else {
            const { invokeWebRuntime } = await loadWebRuntimeModule();
            upstreamResult = await invokeWebRuntime<TranslationOutput>(cmd, sharedDispatchArgs);
          }
        } else {
          const { signal: _omitted, contextWindow: _ctxOmitted, ...serializable } =
            sharedDispatchArgs;
          upstreamResult = await tauriInvoke<TranslationOutput>(cmd, serializable);
        }

        const restoredResult: TranslationOutput =
          glossaryPlan &&
          glossaryPlan.appliedCount > 0 &&
          isTranslationOutputLike(upstreamResult) &&
          upstreamResult.translation
            ? {
                ...upstreamResult,
                translation: restoreGlossaryInTranslation(
                  upstreamResult.translation,
                  glossaryPlan
                ),
                glossary_applied_count: glossaryPlan.appliedCount,
              }
            : upstreamResult;

        if (isTranslationOutputLike(restoredResult)) {
          storeCachedTranslation(translateCacheKey, restoredResult);
        }
        interceptUsageTracking("translate_text", sharedDispatchArgs, restoredResult);
        return restoredResult;
      },
      { signal: callerSignal }
    );

    return coalescedResult as unknown as T;
  }

  let rawResult: T;
  if (!isRealTauriRuntime()) {
    const mockInvoke = (window as unknown as MockWindowApi).__TAURI__?.core?.invoke;
    if (mockInvoke) {
      rawResult = await mockInvoke<T>(cmd, dispatchArgs);
    } else {
      const { invokeWebRuntime } = await loadWebRuntimeModule();
      rawResult = await invokeWebRuntime<T>(cmd, dispatchArgs);
    }
  } else if (dispatchArgs && ("signal" in dispatchArgs || "contextWindow" in dispatchArgs)) {
    const { signal: _omitted, contextWindow: _ctxOmitted, ...serializable } = dispatchArgs;
    rawResult = await tauriInvoke<T>(cmd, serializable);
  } else {
    rawResult = await tauriInvoke<T>(cmd, dispatchArgs);
  }

  // 2. Automatic `onOCR` post-processing for all OCR entry points
  const ocrResult = await interceptOcrInvokeResult<T>(cmd, args, rawResult);

  // 3. Automatic non-blocking per-provider usage & quota tracking (only on real non-cached calls)
  interceptUsageTracking(cmd, dispatchArgs, ocrResult);

  return ocrResult;
}

export interface TranslateStreamParams {
  serviceId: number;
  text: string;
  fromLang: number;
  toLang: number;
  signal?: AbortSignal;
  bypassCache?: boolean;
  bypassGlossary?: boolean;
}

export interface TranslateStreamProgress {
  text: string;
  delta: string;
  ttftMs: number;
  chunkCount: number;
}

export interface TranslateStreamCallbacks {
  onProgress?: (progress: TranslateStreamProgress) => void;
}

type TauriTranslationStreamEvent =
  | {
      event: "delta";
      data: {
        delta: string;
        ttftMs: number;
        chunkCount: number;
      };
    }
  | {
      event: "done";
      data: {
        output: TranslationOutput;
        ttftMs: number | null;
        elapsedMs: number;
        chunkCount: number;
        streamed: boolean;
      };
    };

function generateStreamId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `stream-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Streams a translation in real time across both Tauri desktop (`tauri::ipc::Channel`
 * backed by `execute_resilient_stream`) and Web/Express (`POST /api/byok/translate/stream`
 * SSE). Preserves the exact glossary masking/restoration, local cache, and usage
 * tracking semantics of `invoke("translate_text", ...)`.
 */
export async function invokeTranslateStream(
  params: TranslateStreamParams,
  callbacks: TranslateStreamCallbacks = {}
): Promise<TranslationOutput> {
  if (params.signal?.aborted) {
    throw new DOMException("Translation stream aborted.", "AbortError");
  }

  const bypassCache = Boolean(params.bypassCache);
  const bypassGlossary = Boolean(params.bypassGlossary);
  const translateCacheKey = extractTranslateCacheKey({
    serviceId: params.serviceId,
    fromLang: params.fromLang,
    toLang: params.toLang,
    text: params.text,
  });

  let glossaryPlan: GlossaryTranslationPlan | null = null;
  if (translateCacheKey && !bypassGlossary) {
    glossaryPlan = glossaryStore.prepareForTranslation({
      text: translateCacheKey.text,
      fromLang: translateCacheKey.fromLang,
      toLang: translateCacheKey.toLang,
    });
    if (glossaryPlan.fingerprint) {
      translateCacheKey.glossaryFingerprint = glossaryPlan.fingerprint;
    }
  }

  if (translateCacheKey && !bypassCache) {
    const cached = lookupCachedTranslation(translateCacheKey);
    if (cached) {
      return cached;
    }
  }

  const dispatchedText =
    glossaryPlan && glossaryPlan.appliedCount > 0
      ? glossaryPlan.maskedText
      : params.text;

  const dispatchArgs: Record<string, unknown> = {
    serviceId: params.serviceId,
    text: dispatchedText,
    fromLang: params.fromLang,
    toLang: params.toLang,
  };

  const localStreamRoute = shouldRouteToLocalNmt(params.serviceId);
  const coalesceKey = buildTranslationCoalesceKey({
    serviceId: params.serviceId,
    fromLang: params.fromLang,
    toLang: params.toLang,
    text: params.text,
    glossaryFingerprint: translateCacheKey?.glossaryFingerprint,
    bypassCache,
    extraScope: localStreamRoute.useLocal
      ? localStreamRoute.failover
        ? "local-failover"
        : "local"
      : undefined,
  });

  return translationRequestCoalescer.run(
    coalesceKey,
    async ({ signal: sharedSignal, emitProgress }) => {
      const projector = new StreamingGlossaryProjector(glossaryPlan);
      const emitDelta = (delta: string, ttftMs: number, chunkCount: number) => {
        if (!delta || sharedSignal.aborted) return;
        const projected = projector.push(delta);
        emitProgress({
          text: projected,
          delta,
          ttftMs,
          chunkCount,
        });
      };

      let rawResult: TranslationOutput;
      if (localStreamRoute.useLocal) {
        rawResult = await runDirectLocalNmt({
          serviceId: params.serviceId,
          text: dispatchedText,
          fromLang: params.fromLang,
          toLang: params.toLang,
          failover: localStreamRoute.failover,
          signal: sharedSignal,
          onDelta: emitDelta,
        });
      } else if (isRealTauriRuntime()) {
        const streamId = generateStreamId();
        const channel = new Channel<TauriTranslationStreamEvent>();
        channel.onmessage = (msg) => {
          if (msg.event === "delta") {
            emitDelta(msg.data.delta, msg.data.ttftMs, msg.data.chunkCount);
          }
        };

        const onAbort = () => {
          void tauriInvoke("cancel_translation_stream", { streamId }).catch(() => {});
        };
        sharedSignal.addEventListener("abort", onAbort, { once: true });

        try {
          rawResult = await tauriInvoke<TranslationOutput>("translate_text_stream", {
            streamId,
            serviceId: params.serviceId,
            text: dispatchedText,
            fromLang: params.fromLang,
            toLang: params.toLang,
            onEvent: channel,
          });
        } finally {
          sharedSignal.removeEventListener("abort", onAbort);
        }

        if (sharedSignal.aborted) {
          throw new DOMException("Translation stream aborted.", "AbortError");
        }
      } else {
        const mockInvoke = (window as unknown as MockWindowApi).__TAURI__?.core?.invoke;
        if (mockInvoke) {
          rawResult = await mockInvoke<TranslationOutput>("translate_text", {
            ...dispatchArgs,
            signal: sharedSignal,
          });
        } else {
          const { streamTranslateWebRuntime } = await loadWebRuntimeModule();
          rawResult = await streamTranslateWebRuntime(
            {
              serviceId: params.serviceId,
              text: dispatchedText,
              fromLang: params.fromLang,
              toLang: params.toLang,
              signal: sharedSignal,
            },
            ({ delta, ttftMs, chunkCount }) => {
              emitDelta(delta, ttftMs, chunkCount);
            }
          );
        }
      }

      const finalResult: TranslationOutput =
        glossaryPlan &&
        glossaryPlan.appliedCount > 0 &&
        isTranslationOutputLike(rawResult) &&
        rawResult.translation
          ? {
              ...rawResult,
              translation: projector.finish(rawResult.translation),
              glossary_applied_count: glossaryPlan.appliedCount,
            }
          : rawResult;

      if (translateCacheKey && isTranslationOutputLike(finalResult)) {
        storeCachedTranslation(translateCacheKey, finalResult);
      }

      interceptUsageTracking("translate_text", dispatchArgs, finalResult);

      return finalResult;
    },
    {
      signal: params.signal,
      onProgress: callbacks.onProgress,
    }
  );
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
    return listenWebBusEvent<T>(event, handler);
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
    emitWebBusEvent(event, payload);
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
