import officialRegistryBundled from "../../../registry/plugins/index.json";
import {
  HIBI_PLUGIN_MANIFEST_SCHEMA,
  PLUGIN_DEFAULT_TIMEOUT_MS,
  type InstalledPluginRecord,
  type OfficialPluginRegistry,
  type OfficialRegistryEntry,
  type PluginOcrMetadata,
  type PluginPackageBundle,
  type PluginPermission,
  type PluginSecurityPolicy,
  type PluginTtsMetadata,
} from "./pluginTypes";
import {
  OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64,
  auditPluginSource,
  checkPluginCompatibility,
  computeIntegrityDigest,
  validatePluginManifest,
  verifyPluginPackage,
} from "./pluginCrypto";
import { executePluginInSandbox, type ExecutePluginOptions } from "./pluginSandbox";
import {
  hasNativeTauriRuntime,
  invokeNativeRustCommand,
  normalizePluginRegistryPayload,
} from "../runtime/rustBackendBridge";
import { translateNow } from "@/lib/i18n/i18nEngine";

const STORAGE_INSTALLED_KEY = "hibi:plugins:installed:v1";
const STORAGE_POLICY_KEY = "hibi:plugins:policy:v1";

export const DEFAULT_PLUGIN_SECURITY_POLICY: PluginSecurityPolicy = {
  restrictedMode: false,
  executionTimeoutMs: PLUGIN_DEFAULT_TIMEOUT_MS,
};

export function getBundledOfficialRegistry(): OfficialPluginRegistry {
  return officialRegistryBundled as unknown as OfficialPluginRegistry;
}

export async function fetchOfficialPluginRegistry(
  options?: { syncGithub?: boolean; githubRepo?: string }
): Promise<{
  registry: OfficialPluginRegistry;
  source: "rust-bundled" | "server" | "github" | "bundled";
  note?: string;
}> {
  // 1. Tauri desktop runtime: call native Rust plugin registry command directly (zero Express)
  if (hasNativeTauriRuntime()) {
    try {
      const raw = await invokeNativeRustCommand<unknown>("get_plugin_registry", {
        syncGithub: Boolean(options?.syncGithub),
        githubRepo: options?.githubRepo ?? null,
      });
      const normalized = normalizePluginRegistryPayload(raw);
      if (normalized) {
        return normalized;
      }
    } catch {
      // Fall back cleanly to bundled registry
    }
  }

  // 2. Web preview runtime: query Express /api/plugins/registry when available
  if (typeof fetch !== "undefined") {
    try {
      const qs = new URLSearchParams();
      if (options?.syncGithub) qs.set("sync", "1");
      if (options?.githubRepo) qs.set("repo", options.githubRepo);
      const url = `/api/plugins/registry${qs.toString() ? `?${qs.toString()}` : ""}`;
      const resp = await fetch(url, { headers: { Accept: "application/json" } });
      if (resp.ok) {
        const normalized = normalizePluginRegistryPayload(await resp.json());
        if (normalized) {
          return normalized;
        }
      }
    } catch {
      // Fall back transparently to bundled registry
    }
  }
  return {
    registry: getBundledOfficialRegistry(),
    source: "bundled",
  };
}

export function loadInstalledPlugins(): InstalledPluginRecord[] {
  if (typeof window === "undefined" || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_INSTALLED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is InstalledPluginRecord =>
        Boolean(item && typeof item === "object" && "id" in item && "manifest" in item && "code" in item)
    );
  } catch {
    return [];
  }
}

export function persistInstalledPlugins(list: InstalledPluginRecord[]): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_INSTALLED_KEY, JSON.stringify(list));
  } catch {
    // Ignore quota errors cleanly
  }
}

export function loadPluginSecurityPolicy(): PluginSecurityPolicy {
  if (typeof window === "undefined" || !window.localStorage) {
    return { ...DEFAULT_PLUGIN_SECURITY_POLICY };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_POLICY_KEY);
    if (!raw) return { ...DEFAULT_PLUGIN_SECURITY_POLICY };
    const parsed = JSON.parse(raw) as Partial<PluginSecurityPolicy>;
    return {
      restrictedMode: Boolean(parsed.restrictedMode),
      executionTimeoutMs: Math.max(
        500,
        Math.min(10_000, Number(parsed.executionTimeoutMs) || PLUGIN_DEFAULT_TIMEOUT_MS)
      ),
    };
  } catch {
    return { ...DEFAULT_PLUGIN_SECURITY_POLICY };
  }
}

export function persistPluginSecurityPolicy(policy: PluginSecurityPolicy): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_POLICY_KEY, JSON.stringify(policy));
  } catch {
    // Ignore storage write errors
  }
}

export interface PreparedPluginInspection {
  valid: boolean;
  manifestErrors: string[];
  bundle: PluginPackageBundle | null;
  compatibility: ReturnType<typeof checkPluginCompatibility> | null;
  verification: Awaited<ReturnType<typeof verifyPluginPackage>> | null;
  staticAudit: ReturnType<typeof auditPluginSource>;
}

/**
 * Full pre-install security & compatibility inspection pipeline used for BOTH
 * Official Store packages and local Sideload ("lado a lado") bundles.
 */
export async function inspectPluginBundle(
  rawBundle: unknown,
  pinnedPublicKeySpkiB64: string = OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64
): Promise<PreparedPluginInspection> {
  if (!rawBundle || typeof rawBundle !== "object") {
    return {
      valid: false,
      manifestErrors: [
        translateNow(
          "ui_plugins.err_invalid_package_object",
          undefined,
          "Invalid package: expected a JSON object with { manifest, code }."
        ),
      ],
      bundle: null,
      compatibility: null,
      verification: null,
      staticAudit: { safeToRun: false, findings: [] },
    };
  }

  const candidate = rawBundle as Record<string, unknown>;
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const sampleInput = typeof candidate.sampleInput === "string" ? candidate.sampleInput : undefined;
  const staticAudit = auditPluginSource(code);

  const manifestRes = validatePluginManifest(candidate.manifest);
  if (!manifestRes.ok) {
    return {
      valid: false,
      manifestErrors: manifestRes.errors,
      bundle: null,
      compatibility: null,
      verification: null,
      staticAudit,
    };
  }

  const compatibility = checkPluginCompatibility(manifestRes.manifest);
  const verification = await verifyPluginPackage(
    manifestRes.manifest,
    code,
    pinnedPublicKeySpkiB64
  );

  return {
    valid: compatibility.compatible && staticAudit.safeToRun && verification.integrityValid,
    manifestErrors: [],
    bundle: {
      manifest: manifestRes.manifest,
      code,
      sampleInput,
    },
    compatibility,
    verification,
    staticAudit,
  };
}

export function buildDefaultPluginSettings(
  bundle: PluginPackageBundle
): Record<string, string | boolean | number> {
  const out: Record<string, string | boolean | number> = {};
  for (const field of bundle.manifest.contributes?.settings ?? []) {
    out[field.key] = field.defaultValue;
  }
  return out;
}

export async function createInstalledPluginRecord(params: {
  bundle: PluginPackageBundle;
  source: InstalledPluginRecord["source"];
  grantedPermissions: PluginPermission[];
  pinnedPublicKeySpkiB64?: string;
}): Promise<InstalledPluginRecord> {
  const verification = await verifyPluginPackage(
    params.bundle.manifest,
    params.bundle.code,
    params.pinnedPublicKeySpkiB64 ?? OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64
  );
  const now = new Date().toISOString();
  const allowed = new Set<PluginPermission>(params.bundle.manifest.permissions);
  const cleanGranted = params.grantedPermissions.filter((p) => allowed.has(p));

  return {
    id: params.bundle.manifest.id,
    manifest: params.bundle.manifest,
    code: params.bundle.code,
    sampleInput: params.bundle.sampleInput,
    trustTier: verification.trustTier,
    source: params.source,
    enabled: true,
    grantedPermissions: cleanGranted,
    settings: buildDefaultPluginSettings(params.bundle),
    installedAt: now,
    updatedAt: now,
    lastVerification: verification,
    lastError: null,
  };
}

export interface RunTranslationPipelineOptions extends ExecutePluginOptions {
  /**
   * When `phase === "preprocess"`, automatically execute enabled plugins declaring
   * `hooks: ["transform"]` (and `text.transform` permission) that did not already run
   * as a `preprocess` hook. Defaults to `true`.
   */
  includeTransform?: boolean;
}

/**
 * Runs enabled plugins with `translation.preprocess` (plus automatic `onTransform`
 * plugins during `preprocess`) or `translation.postprocess` sequentially in isolated
 * workers; any individual plugin failure is isolated so translation never breaks.
 */
export async function runTranslationPipelinePlugins(
  phase: "preprocess" | "postprocess",
  plugins: InstalledPluginRecord[],
  initialText: string,
  meta: { sourceLang?: string; targetLang?: string },
  opts?: RunTranslationPipelineOptions
): Promise<{ text: string; appliedIds: string[]; errors: Array<{ id: string; error: string }> }> {
  const requiredPerm: PluginPermission =
    phase === "preprocess" ? "translation.preprocess" : "translation.postprocess";
  const phaseEligible = plugins.filter(
    (p) =>
      p.enabled &&
      p.grantedPermissions.includes(requiredPerm) &&
      (p.manifest.contributes?.hooks?.includes(phase) ?? false)
  );

  const steps: Array<{ plugin: InstalledPluginRecord; action: "preprocess" | "postprocess" | "transform" }> =
    phaseEligible.map((plugin) => ({ plugin, action: phase }));

  if (phase === "preprocess" && opts?.includeTransform !== false) {
    const alreadyQueued = new Set(phaseEligible.map((p) => p.id));
    for (const plugin of plugins) {
      if (
        plugin.enabled &&
        !alreadyQueued.has(plugin.id) &&
        plugin.grantedPermissions.includes("text.transform") &&
        (plugin.manifest.contributes?.hooks?.includes("transform") ?? false)
      ) {
        steps.push({ plugin, action: "transform" });
      }
    }
  }

  let current = initialText;
  const appliedIds: string[] = [];
  const errors: Array<{ id: string; error: string }> = [];

  for (const { plugin, action } of steps) {
    const res = await executePluginInSandbox(
      plugin,
      {
        action,
        text: current,
        sourceLang: meta.sourceLang,
        targetLang: meta.targetLang,
      },
      opts
    );
    if (res.ok && typeof res.outputText === "string" && res.outputText.length > 0) {
      current = res.outputText;
      appliedIds.push(plugin.id);
    } else if (!res.ok && res.error) {
      errors.push({ id: plugin.id, error: res.error });
    }
  }

  return { text: current, appliedIds, errors };
}

export interface PluginPipelineRunMetric {
  id: string;
  elapsedMs: number;
  ok: boolean;
  error?: string;
}

export interface PluginTtsPipelineResult {
  text: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  appliedIds: string[];
  errors: Array<{ id: string; error: string }>;
  runs: PluginPipelineRunMetric[];
  toasts: Array<{ pluginId: string; title: string; detail?: string }>;
  clipboardText?: string;
}

export interface PluginOcrPipelineResult {
  text: string;
  appliedIds: string[];
  errors: Array<{ id: string; error: string }>;
  runs: PluginPipelineRunMetric[];
  toasts: Array<{ pluginId: string; title: string; detail?: string }>;
  clipboardText?: string;
}

/**
 * Runs enabled plugins with `tts.preprocess` + `hooks: ["tts"]` before audio synthesis.
 * Failures are isolated per plugin so TTS playback never breaks.
 */
export async function runTtsPipelinePlugins(
  plugins: ReadonlyArray<InstalledPluginRecord>,
  initialText: string,
  meta: PluginTtsMetadata,
  opts?: ExecutePluginOptions
): Promise<PluginTtsPipelineResult> {
  const eligible = plugins.filter(
    (p) =>
      p.enabled &&
      p.grantedPermissions.includes("tts.preprocess") &&
      (p.manifest.contributes?.hooks?.includes("tts") ?? false)
  );
  if (eligible.length === 0) {
    return {
      text: initialText,
      rate: meta.rate,
      pitch: meta.pitch,
      volume: meta.volume,
      appliedIds: [],
      errors: [],
      runs: [],
      toasts: [],
    };
  }

  let current = initialText;
  let rate = meta.rate;
  let pitch = meta.pitch;
  let volume = meta.volume;
  const appliedIds: string[] = [];
  const errors: Array<{ id: string; error: string }> = [];
  const runs: PluginPipelineRunMetric[] = [];
  const toasts: Array<{ pluginId: string; title: string; detail?: string }> = [];
  let clipboardText: string | undefined;

  for (const plugin of eligible) {
    const res = await executePluginInSandbox(
      plugin,
      {
        action: "tts",
        text: current,
        sourceLang: meta.langCode,
        tts: { ...meta, rate, pitch, volume },
      },
      opts
    );
    runs.push({
      id: plugin.id,
      elapsedMs: res.elapsedMs,
      ok: res.ok,
      error: res.ok ? undefined : (res.error ?? "Execution error"),
    });
    if (res.ok) {
      let touched = false;
      if (typeof res.outputText === "string" && res.outputText.length > 0) {
        current = res.outputText;
        touched = true;
      }
      if (res.ttsOverrides) {
        if (res.ttsOverrides.rate !== undefined) {
          rate = res.ttsOverrides.rate;
          touched = true;
        }
        if (res.ttsOverrides.pitch !== undefined) {
          pitch = res.ttsOverrides.pitch;
          touched = true;
        }
        if (res.ttsOverrides.volume !== undefined) {
          volume = res.ttsOverrides.volume;
          touched = true;
        }
      }
      if (res.toasts.length > 0 && plugin.grantedPermissions.includes("ui.toast")) {
        for (const item of res.toasts) {
          toasts.push({ pluginId: plugin.id, title: item.title, detail: item.detail });
        }
      }
      if (res.clipboardText && plugin.grantedPermissions.includes("clipboard.write")) {
        clipboardText = res.clipboardText;
      }
      if (touched) appliedIds.push(plugin.id);
    } else if (res.error) {
      errors.push({ id: plugin.id, error: res.error });
    }
  }

  return { text: current, rate, pitch, volume, appliedIds, errors, runs, toasts, clipboardText };
}

/**
 * Runs enabled plugins with `ocr.postprocess` + `hooks: ["ocr"]` after optical recognition.
 * Failures are isolated per plugin so OCR never breaks.
 */
export async function runOcrPipelinePlugins(
  plugins: ReadonlyArray<InstalledPluginRecord>,
  initialText: string,
  meta: PluginOcrMetadata,
  opts?: ExecutePluginOptions
): Promise<PluginOcrPipelineResult> {
  const eligible = plugins.filter(
    (p) =>
      p.enabled &&
      p.grantedPermissions.includes("ocr.postprocess") &&
      (p.manifest.contributes?.hooks?.includes("ocr") ?? false)
  );
  if (eligible.length === 0) {
    return { text: initialText, appliedIds: [], errors: [], runs: [], toasts: [] };
  }

  let current = initialText;
  const appliedIds: string[] = [];
  const errors: Array<{ id: string; error: string }> = [];
  const runs: PluginPipelineRunMetric[] = [];
  const toasts: Array<{ pluginId: string; title: string; detail?: string }> = [];
  let clipboardText: string | undefined;

  for (const plugin of eligible) {
    const res = await executePluginInSandbox(
      plugin,
      {
        action: "ocr",
        text: current,
        sourceLang: meta.ocrLangCode,
        ocr: meta,
      },
      opts
    );
    runs.push({
      id: plugin.id,
      elapsedMs: res.elapsedMs,
      ok: res.ok,
      error: res.ok ? undefined : (res.error ?? "Execution error"),
    });
    if (res.ok) {
      if (typeof res.outputText === "string" && res.outputText.length > 0) {
        current = res.outputText;
        appliedIds.push(plugin.id);
      }
      if (res.toasts.length > 0 && plugin.grantedPermissions.includes("ui.toast")) {
        for (const item of res.toasts) {
          toasts.push({ pluginId: plugin.id, title: item.title, detail: item.detail });
        }
      }
      if (res.clipboardText && plugin.grantedPermissions.includes("clipboard.write")) {
        clipboardText = res.clipboardText;
      }
    } else if (res.error) {
      errors.push({ id: plugin.id, error: res.error });
    }
  }

  return { text: current, appliedIds, errors, runs, toasts, clipboardText };
}

/**
 * Generates a ready-to-submit Pull Request JSON snippet for `registry/plugins/index.json`
 * with exact computed SHA-256 integrity hash (maintainers add Ed25519 signature at merge).
 */
export async function buildCommunityPrSubmissionJson(
  bundle: PluginPackageBundle
): Promise<string> {
  const integrity = await computeIntegrityDigest(bundle.code);
  const { signature: _omitSig, signatureKeyId: _omitKey, ...cleanManifest } = bundle.manifest;
  const prEntry: Omit<OfficialRegistryEntry, "manifest"> & {
    manifest: Omit<PluginPackageBundle["manifest"], "signature" | "signatureKeyId">;
  } = {
    registryChannel: "official",
    addedInVersion: "1.1.0",
    updatedAt: new Date().toISOString(),
    featured: false,
    sampleInput: bundle.sampleInput ?? "Sample input text for the Sandbox Runner.",
    manifest: {
      ...cleanManifest,
      manifestVersion: HIBI_PLUGIN_MANIFEST_SCHEMA,
      integrity,
    },
    code: bundle.code,
  };
  return JSON.stringify(prEntry, null, 2);
}

export interface SideloadStarterTemplate {
  id: string;
  label: string;
  manifestDraft: Omit<PluginPackageBundle["manifest"], "integrity">;
  code: string;
  sampleInput: string;
}

export const SIDELOAD_STARTER_TEMPLATES: readonly SideloadStarterTemplate[] = [
  {
    id: "case-normalizer",
    label: "Template: Cleanup & Highlight (Safe)",
    manifestDraft: {
      manifestVersion: HIBI_PLUGIN_MANIFEST_SCHEMA,
      id: "community.highlight-terms",
      name: "Term Highlighter (Local)",
      version: "1.0.0",
      apiVersion: "^1.0.0",
      engines: { hibi: ">=1.0.0 <2.0.0" },
      description:
        "Local sideloaded plugin that normalizes extra spaces and highlights terms wrapped in *asterisks*.",
      author: {
        name: "Community Developer",
        github: "your-username",
        url: "https://github.com/your-username",
      },
      license: "MIT",
      category: "formatting",
      tags: ["local", "sideload", "formatting"],
      permissions: ["text.read", "text.transform", "command.register", "ui.toast"],
      contributes: {
        hooks: ["transform"],
        commands: [
          {
            id: "highlight-local",
            title: "Highlight marked terms (*text*)",
            description: "Converts *term* into [TERM] inside the isolated sandbox.",
          },
        ],
      },
    },
    sampleInput: "Review the *critical terms* and the *final summary* before publishing.",
    code: `module.exports.onTransform = async function onTransform(ctx, hibi) {
  let count = 0;
  const outputText = String(ctx.text || "")
    .replace(/\\*([^*]+)\\*/g, (_, word) => {
      count++;
      return "[" + word.trim().toUpperCase() + "]";
    })
    .replace(/[ \\t]{2,}/g, " ")
    .trim();
  hibi.log.info("API v" + hibi.apiVersion + " · " + count + " term(s) processed.");
  return {
    outputText,
    summary: count + " term(s) highlighted in isolated sandbox.",
    metadata: { highlighted: count }
  };
};
module.exports.onCommand = module.exports.onTransform;`,
  },
  {
    id: "tts-ocr-polish",
    label: "Template: Voice (onTTS) & OCR (onOCR)",
    manifestDraft: {
      manifestVersion: HIBI_PLUGIN_MANIFEST_SCHEMA,
      id: "community.tts-ocr-polisher",
      name: "Voice & OCR Normalizer (Local)",
      version: "1.0.0",
      apiVersion: "^1.2.0",
      engines: { hibi: ">=1.0.0 <2.0.0" },
      description:
        "Expands acronyms before speech synthesis (onTTS) and fixes broken line hyphenation from OCR captures (onOCR).",
      author: {
        name: "Community Developer",
        github: "your-username",
        url: "https://github.com/your-username",
      },
      license: "MIT",
      category: "accessibility",
      tags: ["tts", "ocr", "accessibility"],
      permissions: ["text.read", "tts.preprocess", "ocr.postprocess", "text.transform"],
      contributes: {
        hooks: ["tts", "ocr", "transform"],
      },
    },
    sampleInput: "Read the API and SDK with OCR-\nrecognized text without line breaks.",
    code: `module.exports.onTTS = function onTTS(ctx, hibi) {
  const expanded = String(ctx.text || "")
    .replace(/\\bAPI\\b/g, "A P I")
    .replace(/\\bSDK\\b/g, "S D K")
    .replace(/\\bOCR\\b/g, "O C R");
  hibi.log.info("onTTS prepared text for speech (" + (ctx.tts && ctx.tts.langCode || "auto") + ").");
  return {
    outputText: expanded,
    summary: "Acronyms expanded for clearer TTS pronunciation."
  };
};
module.exports.onOCR = function onOCR(ctx, hibi) {
  const cleaned = String(ctx.text || "")
    .replace(/-\\r?\\n\\s*/g, "")
    .replace(/[ \\t]{2,}/g, " ")
    .trim();
  hibi.log.info("onOCR normalized capture line breaks.");
  return {
    outputText: cleaned,
    summary: "OCR hyphenation and noise removed."
  };
};
module.exports.onTransform = module.exports.onOCR;`,
  },
  {
    id: "timeout-demo",
    label: "Security Test: Infinite Loop (Kill)",
    manifestDraft: {
      manifestVersion: HIBI_PLUGIN_MANIFEST_SCHEMA,
      id: "security.timeout-test",
      name: "Timeout Protection Test",
      version: "1.0.0",
      apiVersion: "^1.0.0",
      engines: { hibi: ">=1.0.0 <2.0.0" },
      description:
        "Demonstrates how the isolated Worker automatically terminates infinite-loop code without freezing the UI.",
      author: { name: "Audit Sandbox", github: "hibi-app" },
      license: "MIT",
      category: "developer",
      tags: ["sandbox", "timeout", "security"],
      permissions: ["text.read", "text.transform"],
      contributes: { hooks: ["transform"] },
    },
    sampleInput: "Sandbox watchdog forced-termination test.",
    code: `module.exports.onTransform = function onTransform() {
  // Intentional infinite loop — the Hibi sandbox terminates the Worker on timeout
  while (true) {}
};`,
  },
];

const SIDELOAD_STARTER_LABEL_KEYS: Record<string, string> = {
  "case-normalizer": "ui_plugins.starter_case_normalizer",
  "tts-ocr-polish": "ui_plugins.starter_tts_ocr_polish",
  "timeout-demo": "ui_plugins.starter_timeout_demo",
};

export function getLocalizedSideloadStarterLabel(id: string, fallback: string): string {
  const key = SIDELOAD_STARTER_LABEL_KEYS[id];
  return key ? translateNow(key, undefined, fallback) : fallback;
}
