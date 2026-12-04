/**
 * Automatic Plugin Pipeline Orchestrator for `onTTS` and `onOCR` SDK hooks.
 *
 * Ensures every TTS and OCR execution path across the entire application —
 * TranslateView, Comparison cards, ExtraOutputPanel, PopupWindow, PopupIconsWindow,
 * TrayFlyoutWindow, HistoryView, DictionaryView, OcrWorkspace, ScreenCaptureWindow,
 * and Voice Preview — automatically invokes eligible sandboxed `onTTS` / `onOCR`
 * hooks with:
 *   - Fresh cross-window plugin/policy resolution (no stale secondary windows)
 *   - Safe parameter clamping and `ttsOverrides` propagation (`rate`, `pitch`, `volume`)
 *   - Synchronized OCR bounding-box line updates (`syncEditedTextToLines`)
 *   - Strict fail-isolation (a failing plugin never breaks TTS or OCR)
 *   - Internal metadata stripping so unknown keys never cross the Tauri IPC boundary
 */

import {
  DEFAULT_PLUGIN_SECURITY_POLICY,
  loadInstalledPlugins,
  loadPluginSecurityPolicy,
  runOcrPipelinePlugins,
  runTtsPipelinePlugins,
  type PluginPipelineRunMetric,
} from "./pluginManager";
import type {
  InstalledPluginRecord,
  PluginOcrMetadata,
  PluginSecurityPolicy,
  PluginTtsMetadata,
} from "./pluginTypes";
import { syncEditedTextToLines, type OcrStructuredResult } from "../ocrWorkspace";
import { DEFAULT_VOICE_PREFERENCES, sanitizeVoicePreferences } from "../voices/voiceCatalog";
import type { VoicePreferences } from "../voices/voiceTypes";

const STORAGE_VOICE_PREFS_KEY = "hibi.voiceSupport.v1";

function readFallbackVoicePreferences(): VoicePreferences {
  if (typeof window === "undefined" || !window.localStorage) {
    return { ...DEFAULT_VOICE_PREFERENCES, voiceByLanguage: {} };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_VOICE_PREFS_KEY);
    if (!raw) return { ...DEFAULT_VOICE_PREFERENCES, voiceByLanguage: {} };
    return sanitizeVoicePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_VOICE_PREFERENCES, voiceByLanguage: {} };
  }
}

export const INTERNAL_SKIP_TTS_HOOKS_KEY = "__skipTtsPluginHooks" as const;
export const INTERNAL_SKIP_OCR_HOOKS_KEY = "__skipOcrPluginHooks" as const;
export const INTERNAL_TTS_SLOT_KEY = "__ttsSlot" as const;
export const INTERNAL_OCR_SOURCE_KIND_KEY = "__ocrSourceKind" as const;

const INTERNAL_IPC_META_KEYS: ReadonlySet<string> = new Set([
  INTERNAL_SKIP_TTS_HOOKS_KEY,
  INTERNAL_SKIP_OCR_HOOKS_KEY,
  INTERNAL_TTS_SLOT_KEY,
  INTERNAL_OCR_SOURCE_KIND_KEY,
]);

export interface PluginPipelineHostBridge {
  getInstalledPlugins: () => ReadonlyArray<InstalledPluginRecord>;
  getPluginPolicy: () => PluginSecurityPolicy;
  getVoicePrefs?: () => VoicePreferences;
  resolveLangCodeById?: (langId: number) => string | undefined;
  resolveOcrLangCodeById?: (ocrLangId: number) => string | undefined;
  onToast?: (title: string, detail?: string) => void;
  onClipboardWrite?: (text: string) => void | Promise<void>;
  onPluginRunMetrics?: (runs: ReadonlyArray<PluginPipelineRunMetric>) => void;
}

export interface PluginAutoPipelineDeps {
  plugins?: ReadonlyArray<InstalledPluginRecord>;
  policy?: PluginSecurityPolicy;
  voicePrefs?: VoicePreferences;
  resolveLangCodeById?: (langId: number) => string | undefined;
  resolveOcrLangCodeById?: (ocrLangId: number) => string | undefined;
  onToast?: (title: string, detail?: string) => void;
  onClipboardWrite?: (text: string) => void | Promise<void>;
  onPluginRunMetrics?: (runs: ReadonlyArray<PluginPipelineRunMetric>) => void;
}

let activeHostBridge: PluginPipelineHostBridge | null = null;

/**
 * Registers the live application store bridge (called once by `pluginSlice`).
 * Decouples `tauri.ts` from Zustand to avoid circular imports while keeping
 * tests completely pure via dependency injection.
 */
export function registerPluginPipelineHostBridge(bridge: PluginPipelineHostBridge | null): void {
  activeHostBridge = bridge;
}

/**
 * Removes internal plugin-pipeline metadata keys before crossing Tauri IPC / Web Runtime.
 */
export function stripInternalPluginIpcArgs(
  args?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!args) return args;
  let hasInternal = false;
  for (const key of Object.keys(args)) {
    if (INTERNAL_IPC_META_KEYS.has(key)) {
      hasInternal = true;
      break;
    }
  }
  if (!hasInternal) return args;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (!INTERNAL_IPC_META_KEYS.has(k)) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

function resolveRuntimeContext(deps?: PluginAutoPipelineDeps): {
  plugins: ReadonlyArray<InstalledPluginRecord>;
  policy: PluginSecurityPolicy;
  voicePrefs: VoicePreferences;
  resolveLangCodeById: (langId: number) => string | undefined;
  resolveOcrLangCodeById: (ocrLangId: number) => string | undefined;
  onToast?: (title: string, detail?: string) => void;
  onClipboardWrite?: (text: string) => void | Promise<void>;
  onPluginRunMetrics?: (runs: ReadonlyArray<PluginPipelineRunMetric>) => void;
} {
  // Prefer explicit injected deps (tests), then fresh localStorage (multi-window Tauri parity),
  // then registered host store bridge.
  let plugins: ReadonlyArray<InstalledPluginRecord>;
  if (deps?.plugins !== undefined) {
    plugins = deps.plugins;
  } else if (typeof window !== "undefined" && window.localStorage) {
    const hasPersisted = window.localStorage.getItem("hibi:plugins:installed:v1") !== null;
    plugins = hasPersisted
      ? loadInstalledPlugins()
      : (activeHostBridge?.getInstalledPlugins() ?? []);
  } else {
    plugins = activeHostBridge?.getInstalledPlugins() ?? [];
  }

  let policy: PluginSecurityPolicy;
  if (deps?.policy !== undefined) {
    policy = deps.policy;
  } else if (typeof window !== "undefined" && window.localStorage) {
    policy = loadPluginSecurityPolicy();
  } else {
    policy = activeHostBridge?.getPluginPolicy() ?? { ...DEFAULT_PLUGIN_SECURITY_POLICY };
  }

  const voicePrefs =
    deps?.voicePrefs ??
    activeHostBridge?.getVoicePrefs?.() ??
    readFallbackVoicePreferences();

  return {
    plugins,
    policy,
    voicePrefs,
    resolveLangCodeById:
      deps?.resolveLangCodeById ??
      activeHostBridge?.resolveLangCodeById ??
      (() => undefined),
    resolveOcrLangCodeById:
      deps?.resolveOcrLangCodeById ??
      activeHostBridge?.resolveOcrLangCodeById ??
      (() => undefined),
    onToast: deps?.onToast ?? activeHostBridge?.onToast,
    onClipboardWrite: deps?.onClipboardWrite ?? activeHostBridge?.onClipboardWrite,
    onPluginRunMetrics: deps?.onPluginRunMetrics ?? activeHostBridge?.onPluginRunMetrics,
  };
}

function hasEligibleHookPlugins(
  plugins: ReadonlyArray<InstalledPluginRecord>,
  hook: "tts" | "ocr"
): boolean {
  const perm = hook === "tts" ? "tts.preprocess" : "ocr.postprocess";
  return plugins.some(
    (p) =>
      p.enabled &&
      p.grantedPermissions.includes(perm) &&
      (p.manifest.contributes?.hooks?.includes(hook) ?? false)
  );
}

function finiteNumberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseTtsSlot(raw: unknown): PluginTtsMetadata["slot"] {
  if (raw === "source" || raw === "translation") return raw;
  return undefined;
}

function parseOcrSourceKind(raw: unknown): PluginOcrMetadata["sourceKind"] {
  if (raw === "screen" || raw === "upload" || raw === "paste" || raw === "sample") {
    return raw;
  }
  return undefined;
}

function isStructuredOcrResult(value: unknown): value is OcrStructuredResult {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return typeof rec.text === "string" && Array.isArray(rec.lines);
}

/**
 * Automatically runs `onTTS` plugin hooks for `listen_tts` and `speak_native_voice`
 * IPC invocations before dispatching to Tauri Rust or the Web Runtime.
 */
export async function interceptTtsInvokeArgs(
  cmd: string,
  rawArgs?: Record<string, unknown>,
  deps?: PluginAutoPipelineDeps
): Promise<Record<string, unknown> | undefined> {
  if (!rawArgs) return rawArgs;
  if (cmd !== "listen_tts" && cmd !== "speak_native_voice") {
    return rawArgs;
  }

  const skip = Boolean(rawArgs[INTERNAL_SKIP_TTS_HOOKS_KEY]);
  const slot = parseTtsSlot(rawArgs[INTERNAL_TTS_SLOT_KEY]);
  const cleaned = stripInternalPluginIpcArgs(rawArgs) ?? {};
  if (skip) return cleaned;

  const ctx = resolveRuntimeContext(deps);
  if (!hasEligibleHookPlugins(ctx.plugins, "tts")) {
    return cleaned;
  }

  try {
    if (cmd === "listen_tts") {
      const rawText = typeof cleaned.text === "string" ? cleaned.text : "";
      if (!rawText.trim()) return cleaned;

      const langId = finiteNumberOrUndefined(cleaned.langId);
      const explicitLangCode =
        typeof cleaned.langCode === "string" && cleaned.langCode.trim()
          ? cleaned.langCode.trim()
          : undefined;
      const langCode =
        explicitLangCode ?? (langId !== undefined ? ctx.resolveLangCodeById(langId) : undefined);

      const voiceId =
        typeof cleaned.voiceId === "string" && cleaned.voiceId.trim()
          ? cleaned.voiceId.trim()
          : null;
      const baseRate = finiteNumberOrUndefined(cleaned.rate) ?? ctx.voicePrefs.rate;
      const basePitch = finiteNumberOrUndefined(cleaned.pitch) ?? ctx.voicePrefs.pitch;
      const baseVolume = finiteNumberOrUndefined(cleaned.volume) ?? ctx.voicePrefs.volume;

      const hookRes = await runTtsPipelinePlugins(
        ctx.plugins,
        rawText,
        {
          voiceId,
          langCode,
          rate: baseRate,
          pitch: basePitch,
          volume: baseVolume,
          slot,
        },
        {
          policy: ctx.policy,
          onToast: ctx.onToast,
          onClipboardWrite: ctx.onClipboardWrite,
        }
      );

      if (hookRes.runs.length > 0) {
        ctx.onPluginRunMetrics?.(hookRes.runs);
      }

      const nextArgs: Record<string, unknown> = {
        ...cleaned,
        text: hookRes.text,
      };
      if (hookRes.rate !== undefined) nextArgs.rate = hookRes.rate;
      if (hookRes.pitch !== undefined) nextArgs.pitch = hookRes.pitch;
      if (hookRes.volume !== undefined) nextArgs.volume = hookRes.volume;
      return nextArgs;
    }

    // `speak_native_voice` accepts either `{ request: { text, ... } }` or flat args
    const hasNestedRequest =
      Boolean(cleaned.request) && typeof cleaned.request === "object" && !Array.isArray(cleaned.request);
    const targetObj: Record<string, unknown> = hasNestedRequest
      ? { ...(cleaned.request as Record<string, unknown>) }
      : { ...cleaned };

    const rawText = typeof targetObj.text === "string" ? targetObj.text : "";
    if (!rawText.trim()) return cleaned;

    const voiceId =
      typeof targetObj.voiceId === "string" && targetObj.voiceId.trim()
        ? targetObj.voiceId.trim()
        : null;
    const langCode =
      typeof targetObj.langCode === "string" && targetObj.langCode.trim()
        ? targetObj.langCode.trim()
        : undefined;
    const baseRate = finiteNumberOrUndefined(targetObj.rate) ?? ctx.voicePrefs.rate;
    const basePitch = finiteNumberOrUndefined(targetObj.pitch) ?? ctx.voicePrefs.pitch;
    const baseVolume = finiteNumberOrUndefined(targetObj.volume) ?? ctx.voicePrefs.volume;

    const hookRes = await runTtsPipelinePlugins(
      ctx.plugins,
      rawText,
      {
        voiceId,
        langCode,
        rate: baseRate,
        pitch: basePitch,
        volume: baseVolume,
        slot,
      },
      {
        policy: ctx.policy,
        onToast: ctx.onToast,
        onClipboardWrite: ctx.onClipboardWrite,
      }
    );

    if (hookRes.runs.length > 0) {
      ctx.onPluginRunMetrics?.(hookRes.runs);
    }

    targetObj.text = hookRes.text;
    if (hookRes.rate !== undefined) targetObj.rate = hookRes.rate;
    if (hookRes.pitch !== undefined) targetObj.pitch = hookRes.pitch;
    if (hookRes.volume !== undefined) targetObj.volume = hookRes.volume;

    return hasNestedRequest ? { ...cleaned, request: targetObj } : targetObj;
  } catch {
    // Strict fail-isolation: never break TTS synthesis if plugin hooks throw
    return cleaned;
  }
}

/**
 * Runs `onTTS` plugin hooks for direct `voiceSupport.speak(...)` calls
 * (e.g. Voice Preview in Settings) that do not traverse `invoke("listen_tts")`.
 */
export async function applyTtsHooksToVoiceParams(
  params: {
    text: string;
    langCode?: string;
    voiceId?: string | null;
    rate?: number;
    pitch?: number;
    volume?: number;
    slot?: PluginTtsMetadata["slot"];
  },
  deps?: PluginAutoPipelineDeps
): Promise<{
  text: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  appliedIds: string[];
}> {
  if (!params.text.trim()) {
    return {
      text: params.text,
      rate: params.rate,
      pitch: params.pitch,
      volume: params.volume,
      appliedIds: [],
    };
  }
  const ctx = resolveRuntimeContext(deps);
  if (!hasEligibleHookPlugins(ctx.plugins, "tts")) {
    return {
      text: params.text,
      rate: params.rate,
      pitch: params.pitch,
      volume: params.volume,
      appliedIds: [],
    };
  }

  try {
    const hookRes = await runTtsPipelinePlugins(
      ctx.plugins,
      params.text,
      {
        voiceId: params.voiceId ?? null,
        langCode: params.langCode,
        rate: params.rate ?? ctx.voicePrefs.rate,
        pitch: params.pitch ?? ctx.voicePrefs.pitch,
        volume: params.volume ?? ctx.voicePrefs.volume,
        slot: params.slot,
      },
      {
        policy: ctx.policy,
        onToast: ctx.onToast,
        onClipboardWrite: ctx.onClipboardWrite,
      }
    );
    if (hookRes.runs.length > 0) {
      ctx.onPluginRunMetrics?.(hookRes.runs);
    }
    return {
      text: hookRes.text,
      rate: hookRes.rate ?? params.rate,
      pitch: hookRes.pitch ?? params.pitch,
      volume: hookRes.volume ?? params.volume,
      appliedIds: hookRes.appliedIds,
    };
  } catch {
    return {
      text: params.text,
      rate: params.rate,
      pitch: params.pitch,
      volume: params.volume,
      appliedIds: [],
    };
  }
}

/**
 * Runs `onOCR` plugin hooks on plain recognized OCR text (e.g. `hibi://ocr-result`
 * desktop events, `ocr_capture_region`, or `ocr_recognize_image`).
 */
export async function applyOcrHooksToText(
  rawText: string,
  meta: PluginOcrMetadata,
  deps?: PluginAutoPipelineDeps
): Promise<{ text: string; appliedIds: string[] }> {
  if (!rawText.trim()) {
    return { text: rawText, appliedIds: [] };
  }
  const ctx = resolveRuntimeContext(deps);
  if (!hasEligibleHookPlugins(ctx.plugins, "ocr")) {
    return { text: rawText, appliedIds: [] };
  }
  try {
    const hookRes = await runOcrPipelinePlugins(ctx.plugins, rawText, meta, {
      policy: ctx.policy,
      onToast: ctx.onToast,
      onClipboardWrite: ctx.onClipboardWrite,
    });
    if (hookRes.runs.length > 0) {
      ctx.onPluginRunMetrics?.(hookRes.runs);
    }
    const nextText = hookRes.text.trim() ? hookRes.text : rawText;
    return { text: nextText, appliedIds: hookRes.appliedIds };
  } catch {
    return { text: rawText, appliedIds: [] };
  }
}

/**
 * Runs `onOCR` plugin hooks on an `OcrStructuredResult`, synchronizing any text
 * edits cleanly back onto `lines` so bounding-box selection stays consistent.
 */
export async function applyOcrHooksToStructuredResult(
  rawResult: OcrStructuredResult,
  meta: PluginOcrMetadata,
  deps?: PluginAutoPipelineDeps
): Promise<OcrStructuredResult> {
  if (!rawResult.text.trim()) return rawResult;
  const ctx = resolveRuntimeContext(deps);
  if (!hasEligibleHookPlugins(ctx.plugins, "ocr")) {
    return rawResult;
  }
  try {
    const hookRes = await runOcrPipelinePlugins(
      ctx.plugins,
      rawResult.text,
      {
        ...meta,
        lineCount: meta.lineCount ?? rawResult.lines.length,
        providerId: meta.providerId ?? rawResult.providerId,
        ocrLangCode: meta.ocrLangCode ?? rawResult.languageCode,
      },
      {
        policy: ctx.policy,
        onToast: ctx.onToast,
        onClipboardWrite: ctx.onClipboardWrite,
      }
    );
    if (hookRes.runs.length > 0) {
      ctx.onPluginRunMetrics?.(hookRes.runs);
    }
    if (hookRes.appliedIds.length === 0 || hookRes.text === rawResult.text) {
      return rawResult;
    }
    return {
      ...rawResult,
      text: hookRes.text,
      lines: syncEditedTextToLines(hookRes.text, rawResult.lines),
    };
  } catch {
    return rawResult;
  }
}

/**
 * Automatically runs `onOCR` plugin hooks on OCR command outputs returned through `invoke`:
 *   - `ocr_capture_region` -> `string`
 *   - `ocr_recognize_image` -> `string`
 *   - `ocr_recognize_image_structured` -> `OcrStructuredResult`
 */
export async function interceptOcrInvokeResult<T>(
  cmd: string,
  rawArgs: Record<string, unknown> | undefined,
  rawResult: T,
  deps?: PluginAutoPipelineDeps
): Promise<T> {
  if (
    cmd !== "ocr_capture_region" &&
    cmd !== "ocr_recognize_image" &&
    cmd !== "ocr_recognize_image_structured"
  ) {
    return rawResult;
  }

  if (rawArgs && Boolean(rawArgs[INTERNAL_SKIP_OCR_HOOKS_KEY])) {
    return rawResult;
  }

  const ctx = resolveRuntimeContext(deps);
  if (!hasEligibleHookPlugins(ctx.plugins, "ocr")) {
    return rawResult;
  }

  const ocrLangId = finiteNumberOrUndefined(rawArgs?.ocrLangId);
  const resolvedOcrLang =
    ocrLangId !== undefined ? ctx.resolveOcrLangCodeById(ocrLangId) : undefined;
  const providerId =
    typeof rawArgs?.providerId === "string" && rawArgs.providerId.trim()
      ? rawArgs.providerId.trim()
      : undefined;
  const explicitSourceKind = parseOcrSourceKind(rawArgs?.[INTERNAL_OCR_SOURCE_KIND_KEY]);

  if (cmd === "ocr_recognize_image_structured") {
    if (!isStructuredOcrResult(rawResult)) return rawResult;
    const processed = await applyOcrHooksToStructuredResult(
      rawResult,
      {
        ocrLangCode: resolvedOcrLang ?? rawResult.languageCode,
        providerId: providerId ?? rawResult.providerId,
        lineCount: rawResult.lines.length,
        sourceKind: explicitSourceKind ?? "upload",
      },
      deps
    );
    return processed as T;
  }

  if (typeof rawResult === "string" && rawResult.trim()) {
    const processed = await applyOcrHooksToText(
      rawResult,
      {
        ocrLangCode: resolvedOcrLang,
        providerId,
        sourceKind: explicitSourceKind ?? (cmd === "ocr_capture_region" ? "screen" : "upload"),
      },
      deps
    );
    return processed.text as T;
  }

  return rawResult;
}
