import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { PluginDocsBundle } from "./pluginTypes";
import { parsePluginDocsBundle } from "./pluginDocsCatalog";
import { EMBEDDED_PLUGIN_DOCS_BUNDLE } from "./embeddedPluginDocs";

interface TauriDocsBridgeWindow {
  __TAURI_INTERNALS__?: { mock?: boolean };
  __TAURI__?: {
    core?: { invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
  };
}

function getBridgeWindow(): TauriDocsBridgeWindow | null {
  if (typeof window === "undefined") return null;
  return window as unknown as TauriDocsBridgeWindow;
}

function isRealTauriRuntime(): boolean {
  const w = getBridgeWindow();
  return Boolean(w?.__TAURI_INTERNALS__ && !w.__TAURI_INTERNALS__.mock);
}

function hasNativeTauriBridge(): boolean {
  const w = getBridgeWindow();
  if (!w) return false;
  if (w.__TAURI_INTERNALS__ && !w.__TAURI_INTERNALS__.mock) return true;
  return typeof w.__TAURI__?.core?.invoke === "function";
}

async function invokeNativeDocs<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isRealTauriRuntime()) {
    return tauriInvoke<T>(cmd, args);
  }
  const mockInvoke = getBridgeWindow()?.__TAURI__?.core?.invoke;
  if (mockInvoke) {
    return mockInvoke<T>(cmd, args);
  }
  throw new Error("Tauri native bridge unavailable");
}

let cachedBinaryBundle: PluginDocsBundle | null = null;

/**
 * Synchronous initial bundle embedded directly in the frontend build.
 * Eliminates loading flicker and works 100% offline in browser/standalone builds.
 */
export function getInitialEmbeddedPluginDocs(): PluginDocsBundle {
  return cachedBinaryBundle ?? EMBEDDED_PLUGIN_DOCS_BUNDLE;
}

/**
 * Loads the plugin documentation bundle with priority:
 * 1. Rust binary (`get_plugin_docs` via `include_str!`) when running inside Tauri desktop
 * 2. Compile-time Vite-embedded `.md` + `.d.ts` bundle (zero network I/O)
 */
export async function loadPluginDocsBundle(): Promise<PluginDocsBundle> {
  if (hasNativeTauriBridge()) {
    if (cachedBinaryBundle) return cachedBinaryBundle;
    try {
      const raw = await invokeNativeDocs<unknown>("get_plugin_docs");
      const parsed = parsePluginDocsBundle(raw);
      if (parsed) {
        cachedBinaryBundle = parsed;
        return parsed;
      }
    } catch {
      // Fall back transparently to the Vite-embedded bundle
    }
  }
  return EMBEDDED_PLUGIN_DOCS_BUNDLE;
}
