import { invoke as tauriCoreInvoke } from "@tauri-apps/api/core";
import type { OfficialPluginRegistry } from "../plugins/pluginTypes";
import type { ServerLocaleSummary } from "../i18n/i18nTypes";
import type { GoogleFreeHealthSnapshot } from "../resilience/googleFreeHealth";
import { translateNow } from "../i18n/i18nEngine";

interface TauriBridgeWindow {
  __TAURI_INTERNALS__?: { mock?: boolean };
  __TAURI__?: {
    core?: { invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
  };
}

function getTauriBridgeWindow(): TauriBridgeWindow | null {
  if (typeof window === "undefined") return null;
  return window as unknown as TauriBridgeWindow;
}

export function hasNativeTauriRuntime(): boolean {
  const w = getTauriBridgeWindow();
  if (!w) return false;
  if (w.__TAURI_INTERNALS__ && !w.__TAURI_INTERNALS__.mock) return true;
  return typeof w.__TAURI__?.core?.invoke === "function";
}

export async function invokeNativeRustCommand<T>(
  cmd: RustMigratedCommand,
  args?: Record<string, unknown>
): Promise<T | null> {
  const w = getTauriBridgeWindow();
  if (!w) return null;
  if (w.__TAURI_INTERNALS__ && !w.__TAURI_INTERNALS__.mock) {
    return tauriCoreInvoke<T>(cmd, args);
  }
  const mockInvoke = w.__TAURI__?.core?.invoke;
  if (typeof mockInvoke === "function") {
    return mockInvoke<T>(cmd, args);
  }
  return null;
}

export const RUST_MIGRATED_COMMANDS = [
  "get_system_health",
  "run_health_checks",
  "reset_health_circuits",
  "probe_google_free_health",
  "ocr_google_lens_structured",
  "translate_deepl_free",
  "test_libretranslate_connection",
  "search_wikimedia_commons",
  "get_pdf_unicode_font",
  "get_plugin_registry",
  "validate_plugin_package",
  "list_i18n_locales",
  "save_i18n_locale_override",
  "delete_i18n_locale_override",
] as const;

export type RustMigratedCommand = (typeof RUST_MIGRATED_COMMANDS)[number];

export type GoogleFreeAction = "probe" | "bypass" | "clear-bypass";

export interface GoogleFreeActionResult {
  ok: boolean;
  googleFree: GoogleFreeHealthSnapshot;
}

export interface PdfUnicodeFontPayload {
  fontId: string;
  source: "bundled" | "system" | "cache" | "remote";
  base64: string;
  byteLength: number;
}

export interface PluginRegistryFetchResult {
  registry: OfficialPluginRegistry;
  source: "rust-bundled" | "server" | "github" | "bundled";
  note?: string;
}

export interface PluginValidationResult {
  valid: boolean;
  manifestErrors: string[];
  integrityValid: boolean;
  computedSha256: string;
  signatureValid: boolean;
  trustTier: "verified" | "sideloaded";
  safeToRun: boolean;
  findings: Array<{ severity: "high" | "medium" | "low"; rule: string; detail: string }>;
}

export interface I18nLocalesListResponse {
  locales: ServerLocaleSummary[];
}

export interface I18nLocaleSaveResponse {
  ok: boolean;
  code: string;
  keyCount: number;
  updatedAt: number;
}

export interface DeepLFreeTranslateResponse {
  translation: string;
  detectedSourceLang: string;
  targetLang: string;
  alternatives: string[];
  methodUsed: "LMT_handle_texts" | "LMT_handle_jobs";
  elapsedMs: number;
  attempts: number;
}

export interface LibreTranslateConnectionTestResult {
  ok: boolean;
  instanceUrl: string;
  languageCount: number;
  latencyMs: number;
  message: string;
}

export const SUPPORTED_PDF_FONT_IDS = [
  "latin-regular",
  "latin-bold",
  "latin-italic",
  "cjk-jp",
  "cjk-sc",
  "cjk-kr",
  "arabic",
  "hebrew",
  "thai",
  "devanagari",
] as const;

export type SupportedPdfFontId = (typeof SUPPORTED_PDF_FONT_IDS)[number];

export function isSupportedPdfFontId(value: string): value is SupportedPdfFontId {
  return (SUPPORTED_PDF_FONT_IDS as readonly string[]).includes(value);
}

export function normalizeGoogleFreeAction(raw: unknown): GoogleFreeAction {
  if (raw === "bypass" || raw === "clear-bypass" || raw === "probe") {
    return raw;
  }
  return "probe";
}

export function isTrueTypeMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const isSfnt =
    bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00;
  const isAppleTrue =
    bytes[0] === 0x74 && bytes[1] === 0x72 && bytes[2] === 0x75 && bytes[3] === 0x65;
  return isSfnt || isAppleTrue;
}

export function decodeBase64ToBytes(b64: string): Uint8Array | null {
  const clean = b64.replace(/\s+/g, "");
  if (!clean) return null;
  try {
    if (typeof Buffer !== "undefined") {
      const buf = Buffer.from(clean, "base64");
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    if (typeof atob === "function") {
      const binary = atob(clean);
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
      }
      return out;
    }
    return null;
  } catch {
    return null;
  }
}

export function decodeValidatedPdfFontPayload(payload: unknown): Uint8Array | null {
  if (!payload || typeof payload !== "object") return null;
  const rec = payload as Record<string, unknown>;
  if (typeof rec.base64 !== "string" || !rec.base64.trim()) return null;
  const bytes = decodeBase64ToBytes(rec.base64);
  if (!bytes || !isTrueTypeMagicBytes(bytes)) return null;
  return bytes;
}

export function normalizePluginRegistryPayload(
  payload: unknown
): PluginRegistryFetchResult | null {
  if (!payload || typeof payload !== "object") return null;
  const rec = payload as Record<string, unknown>;
  const registry = rec.registry;
  if (!registry || typeof registry !== "object") return null;
  const regRec = registry as Record<string, unknown>;
  if (!Array.isArray(regRec.plugins)) return null;

  const rawSource = rec.source;
  const source: PluginRegistryFetchResult["source"] =
    rawSource === "rust-bundled" ||
    rawSource === "server" ||
    rawSource === "github" ||
    rawSource === "bundled"
      ? rawSource
      : "server";

  return {
    registry: registry as OfficialPluginRegistry,
    source,
    note: typeof rec.note === "string" ? rec.note : undefined,
  };
}

export function normalizeI18nLocalesPayload(payload: unknown): ServerLocaleSummary[] {
  if (!payload || typeof payload !== "object") return [];
  const rec = payload as Record<string, unknown>;
  if (!Array.isArray(rec.locales)) return [];
  const out: ServerLocaleSummary[] = [];
  for (const item of rec.locales) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.code !== "string" || typeof entry.rawToml !== "string") continue;
    if (!entry.meta || typeof entry.meta !== "object") continue;
    out.push(item as ServerLocaleSummary);
  }
  return out;
}

export function formatBackendRuntimeLabel(
  runtime: "tauri-rust" | "express-server" | "web-client" | string | undefined
): string {
  switch (runtime) {
    case "tauri-rust":
      return translateNow("ui_system.runtime_tauri_rust", undefined, "Nativo Rust (Tauri)");
    case "express-server":
      return translateNow("ui_system.runtime_express_server", undefined, "Servidor Local (Web)");
    case "web-client":
      return translateNow("ui_system.runtime_web_client", undefined, "Cliente Web");
    default:
      return translateNow("ui_system.runtime_unknown", undefined, "Desconhecido");
  }
}
