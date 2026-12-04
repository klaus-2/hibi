import type { BootstrapPayload } from "@/types/hibi";

export const POOLED_SECONDARY_WINDOW_LABELS = [
  "screen-capture",
  "options",
  "about",
  "dictionary",
  "history",
  "keyboard",
  "languages",
  "ocr-workspace",
  "popup",
  "popup-icons",
  "tray-flyout",
] as const;

export type PooledSecondaryWindowLabel =
  (typeof POOLED_SECONDARY_WINDOW_LABELS)[number];

const POOLED_LABEL_SET: ReadonlySet<string> = new Set(POOLED_SECONDARY_WINDOW_LABELS);

export type WindowHydrationTier = "minimal" | "compact" | "dialog" | "full";

export interface WindowHydrationProfile {
  label: string;
  tier: WindowHydrationTier;
  /** Hydrate immediately from warm localStorage snapshot before fresh IPC completes. */
  hydrateFromCacheFirst: boolean;
  /** Whether to fetch /api/health or Rust health snapshot at startup. */
  runHealthCheck: boolean;
  /** Delay non-critical startup health & update checks until idle. */
  deferBackgroundChecks: boolean;
  /** Whether this window displays or manages update status at startup. */
  runUpdateStatusCheck: boolean;
  /** Whether single-instance coordination belongs to this window. */
  runSingleInstance: boolean;
  /** Whether this window needs navigation & mouse-mode global event listeners. */
  listenNavigationEvents: boolean;
}

export interface CapturedScreenMeta {
  seq: number;
  x: number;
  y: number;
  width: number;
  height: number;
  mime: string;
}

export interface PrewarmWindowStep {
  label: PooledSecondaryWindowLabel;
  delayMs: number;
}

export const BOOTSTRAP_CACHE_STORAGE_KEY = "hibi.bootstrap.snapshot.v1";
export const BOOTSTRAP_CACHE_MAX_CHARS = 1_600_000;
export const BOOTSTRAP_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface BootstrapCacheEnvelope {
  v: 1;
  savedAt: number;
  payload: BootstrapPayload;
}

export function shouldHideWindowOnClose(label: string): boolean {
  return POOLED_LABEL_SET.has(label.trim());
}

export function getWindowHydrationProfile(rawLabel: string): WindowHydrationProfile {
  const label = rawLabel.trim() || "main";

  if (label === "screen-capture") {
    return {
      label,
      tier: "minimal",
      hydrateFromCacheFirst: true,
      runHealthCheck: false,
      deferBackgroundChecks: true,
      runUpdateStatusCheck: false,
      runSingleInstance: false,
      listenNavigationEvents: false,
    };
  }

  if (label === "popup" || label === "popup-icons" || label === "tray-flyout") {
    return {
      label,
      tier: "compact",
      hydrateFromCacheFirst: true,
      runHealthCheck: false,
      deferBackgroundChecks: true,
      runUpdateStatusCheck: false,
      runSingleInstance: false,
      listenNavigationEvents: label === "tray-flyout",
    };
  }

  if (label === "main") {
    return {
      label,
      tier: "full",
      hydrateFromCacheFirst: true,
      runHealthCheck: true,
      deferBackgroundChecks: true,
      runUpdateStatusCheck: true,
      runSingleInstance: true,
      listenNavigationEvents: true,
    };
  }

  // Secondary dialog windows: options, about, dictionary, history, keyboard, languages, ocr-workspace
  return {
    label,
    tier: "dialog",
    hydrateFromCacheFirst: true,
    runHealthCheck: label === "options",
    deferBackgroundChecks: true,
    runUpdateStatusCheck: label === "about" || label === "options",
    runSingleInstance: false,
    listenNavigationEvents: false,
  };
}

export function getPrewarmWindowSchedule(): readonly PrewarmWindowStep[] {
  return [
    { label: "screen-capture", delayMs: 900 },
    { label: "options", delayMs: 1350 },
  ];
}

export function serializeBootstrapCacheSnapshot(
  payload: BootstrapPayload,
  nowMs: number = Date.now()
): string | null {
  try {
    const envelope: BootstrapCacheEnvelope = {
      v: 1,
      savedAt: nowMs,
      payload,
    };
    const json = JSON.stringify(envelope);
    if (json.length <= BOOTSTRAP_CACHE_MAX_CHARS) {
      return json;
    }
    // Fallback without ui_icons / license_text if oversized
    const compact: BootstrapCacheEnvelope = {
      v: 1,
      savedAt: nowMs,
      payload: {
        ...payload,
        ui_icons: {},
        license_text: "",
      },
    };
    const compactJson = JSON.stringify(compact);
    return compactJson.length <= BOOTSTRAP_CACHE_MAX_CHARS ? compactJson : null;
  } catch {
    return null;
  }
}

export function parseBootstrapCacheSnapshot(
  raw: string | null,
  nowMs: number = Date.now()
): BootstrapPayload | null {
  if (!raw || raw.length > BOOTSTRAP_CACHE_MAX_CHARS) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const rec = parsed as Record<string, unknown>;
    if (rec.v !== 1 || typeof rec.savedAt !== "number") return null;
    if (nowMs - rec.savedAt > BOOTSTRAP_CACHE_TTL_MS || rec.savedAt > nowMs + 60_000) {
      return null;
    }
    const payload = rec.payload;
    if (!payload || typeof payload !== "object") return null;
    const p = payload as Record<string, unknown>;
    if (
      !p.options ||
      typeof p.options !== "object" ||
      !Array.isArray(p.languages) ||
      !Array.isArray(p.services)
    ) {
      return null;
    }
    return payload as BootstrapPayload;
  } catch {
    return null;
  }
}

export function readCachedBootstrapPayload(): BootstrapPayload | null {
  if (typeof window === "undefined") return null;
  try {
    return parseBootstrapCacheSnapshot(
      window.localStorage.getItem(BOOTSTRAP_CACHE_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

export function writeCachedBootstrapPayload(payload: BootstrapPayload): void {
  if (typeof window === "undefined") return;
  try {
    const serialized = serializeBootstrapCacheSnapshot(payload);
    if (serialized) {
      window.localStorage.setItem(BOOTSTRAP_CACHE_STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function normalizeCapturedScreenMeta(raw: unknown): CapturedScreenMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const seq = typeof r.seq === "number" && Number.isFinite(r.seq) ? r.seq : 0;
  const x = typeof r.x === "number" && Number.isFinite(r.x) ? r.x : 0;
  const y = typeof r.y === "number" && Number.isFinite(r.y) ? r.y : 0;
  const width = typeof r.width === "number" && Number.isFinite(r.width) ? r.width : 0;
  const height = typeof r.height === "number" && Number.isFinite(r.height) ? r.height : 0;
  if (width <= 0 || height <= 0) return null;
  const rawMime = typeof r.mime === "string" && r.mime.trim() ? r.mime.trim() : "image/jpeg";
  return { seq, x, y, width, height, mime: rawMime };
}

export function normalizeBinaryImageBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) {
    return raw.byteLength > 0 ? raw : null;
  }
  if (raw instanceof ArrayBuffer) {
    return raw.byteLength > 0 ? new Uint8Array(raw) : null;
  }
  if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === "number") {
    return new Uint8Array(raw as number[]);
  }
  return null;
}

export interface ObjectUrlController {
  replaceFromBytes: (bytes: Uint8Array, mime: string) => string;
  clear: () => void;
  current: () => string | null;
}

export function createObjectUrlController(
  createFn: (blob: Blob) => string = (blob) => URL.createObjectURL(blob),
  revokeFn: (url: string) => void = (url) => URL.revokeObjectURL(url)
): ObjectUrlController {
  let activeUrl: string | null = null;

  return {
    replaceFromBytes(bytes: Uint8Array, mime: string): string {
      if (activeUrl) {
        revokeFn(activeUrl);
        activeUrl = null;
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: mime || "image/jpeg" });
      activeUrl = createFn(blob);
      return activeUrl;
    },
    clear(): void {
      if (activeUrl) {
        revokeFn(activeUrl);
        activeUrl = null;
      }
    },
    current(): string | null {
      return activeUrl;
    },
  };
}
