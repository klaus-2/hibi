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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isLanguageInfoItem(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.id === "number" &&
    Number.isFinite(value.id) &&
    typeof value.name === "string" &&
    typeof value.code === "string"
  );
}

function isServiceMetaItem(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.id === "number" &&
    Number.isFinite(value.id) &&
    typeof value.name === "string"
  );
}

function isBootstrapPayload(value: unknown): value is BootstrapPayload {
  if (!isPlainRecord(value)) return false;
  if (!isPlainRecord(value.options)) return false;
  if (!isStringArray(value.available_themes)) return false;
  if (!isPlainRecord(value.locale) || typeof value.locale.name !== "string") return false;
  if (!isStringArray(value.available_locales)) return false;
  if (!Array.isArray(value.languages) || !value.languages.every(isLanguageInfoItem)) {
    return false;
  }
  if (!isPlainRecord(value.keyboard_layouts)) return false;
  if (!isPlainRecord(value.ocr_languages)) return false;
  if (!isPlainRecord(value.ui_icons)) return false;
  if (!Array.isArray(value.services) || !value.services.every(isServiceMetaItem)) {
    return false;
  }
  if (!Array.isArray(value.history_plugins)) return false;
  if (typeof value.license_text !== "string") return false;
  if (typeof value.data_dir !== "string") return false;
  return true;
}

export function parseBootstrapCacheSnapshot(
  raw: string | null,
  nowMs: number = Date.now()
): BootstrapPayload | null {
  if (!raw || raw.length > BOOTSTRAP_CACHE_MAX_CHARS) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return null;
    if (parsed.v !== 1 || typeof parsed.savedAt !== "number" || !Number.isFinite(parsed.savedAt)) {
      return null;
    }
    if (nowMs - parsed.savedAt > BOOTSTRAP_CACHE_TTL_MS || parsed.savedAt > nowMs + 60_000) {
      return null;
    }
    return isBootstrapPayload(parsed.payload) ? parsed.payload : null;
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
  if (Array.isArray(raw) && raw.length > 0) {
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      const value: unknown = raw[i];
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 255) {
        return null;
      }
      out[i] = value;
    }
    return out;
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
