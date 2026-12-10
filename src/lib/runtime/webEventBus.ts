const WEB_EVENT_BUS_PREFIX = "hibi:bus:";
export const WEB_HISTORY_STORAGE_KEY = "hibi:web:history:v1";

export type WebBusUnlistenFn = () => void;

export interface WebRuntimeUiHandlers {
  openOcrWorkspace: () => void;
  openContinuousOcr?: () => void;
  openFloatingPopup: (text: string, opts?: { reverse?: boolean }) => void;
}

let activeWebRuntimeUiHandlers: WebRuntimeUiHandlers | null = null;
let activeWebHistoryCacheInvalidator: (() => void) | null = null;

export function registerWebRuntimeUiHandlers(
  handlers: WebRuntimeUiHandlers | null
): () => void {
  activeWebRuntimeUiHandlers = handlers;
  return () => {
    if (activeWebRuntimeUiHandlers === handlers) {
      activeWebRuntimeUiHandlers = null;
    }
  };
}

export function getWebRuntimeUiHandlers(): WebRuntimeUiHandlers | null {
  return activeWebRuntimeUiHandlers;
}

export function registerWebHistoryCacheInvalidator(fn: (() => void) | null): void {
  activeWebHistoryCacheInvalidator = fn;
}

export function invalidateWebHistoryCache(): void {
  activeWebHistoryCacheInvalidator?.();
}

export function emitWebBusEvent<T = unknown>(event: string, payload?: T): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<T | undefined>(`${WEB_EVENT_BUS_PREFIX}${event}`, {
      detail: payload,
    })
  );
}

export function listenWebBusEvent<T = unknown>(
  event: string,
  handler: (payload: T) => void
): WebBusUnlistenFn {
  if (typeof window === "undefined") {
    return () => {};
  }
  const busName = `${WEB_EVENT_BUS_PREFIX}${event}`;
  const listener = (ev: Event) => {
    const custom = ev as CustomEvent<T>;
    handler(custom.detail);
  };
  window.addEventListener(busName, listener);
  return () => {
    window.removeEventListener(busName, listener);
  };
}
