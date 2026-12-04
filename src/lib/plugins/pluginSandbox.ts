import {
  HIBI_PLUGIN_API_VERSION,
  PLUGIN_DEFAULT_TIMEOUT_MS,
  PLUGIN_MAX_OUTPUT_CHARS,
  PLUGIN_STORAGE_QUOTA_BYTES,
  type HibiPluginApiV1,
  type HibiTtsOverrides,
  type InstalledPluginRecord,
  type PluginExecutionContext,
  type PluginExecutionResult,
  type PluginPermission,
  type PluginSandboxLogEntry,
  type PluginSecurityPolicy,
} from "./pluginTypes";
import { auditPluginSource, validatePluginFetchUrl } from "./pluginCrypto";
import { translateNow } from "@/lib/i18n/i18nEngine";

function sanitizeTtsOverrides(raw: unknown): HibiTtsOverrides | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as Record<string, unknown>;
  const out: HibiTtsOverrides = {};
  if (typeof rec.rate === "number" && Number.isFinite(rec.rate)) {
    out.rate = Math.max(0.5, Math.min(2.0, rec.rate));
  }
  if (typeof rec.pitch === "number" && Number.isFinite(rec.pitch)) {
    out.pitch = Math.max(0.5, Math.min(2.0, rec.pitch));
  }
  if (typeof rec.volume === "number" && Number.isFinite(rec.volume)) {
    out.volume = Math.max(0.0, Math.min(1.0, rec.volume));
  }
  return out.rate !== undefined || out.pitch !== undefined || out.volume !== undefined
    ? out
    : undefined;
}

const PLUGIN_STORAGE_PREFIX = "hibi:plugin:kv:v1:";

export interface PluginStorageAdapter {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  keys(): string[];
}

export function createIsolatedPluginStorage(
  pluginId: string,
  backingMap?: Map<string, string>
): PluginStorageAdapter {
  const prefix = `${PLUGIN_STORAGE_PREFIX}${pluginId}:`;

  const readAllEntries = (): Array<[string, string]> => {
    const out: Array<[string, string]> = [];
    if (backingMap) {
      for (const [k, v] of backingMap.entries()) {
        if (k.startsWith(prefix)) out.push([k.slice(prefix.length), v]);
      }
      return out;
    }
    if (typeof window === "undefined" || !window.localStorage) return out;
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        const v = window.localStorage.getItem(k);
        if (v !== null) out.push([k.slice(prefix.length), v]);
      }
    }
    return out;
  };

  const totalBytes = (): number => {
    let bytes = 0;
    for (const [k, v] of readAllEntries()) {
      bytes += k.length * 2 + v.length * 2;
    }
    return bytes;
  };

  return {
    get(key: string): string | null {
      const cleanKey = String(key).slice(0, 128);
      if (backingMap) return backingMap.get(prefix + cleanKey) ?? null;
      if (typeof window === "undefined" || !window.localStorage) return null;
      return window.localStorage.getItem(prefix + cleanKey);
    },
    set(key: string, value: string): void {
      const cleanKey = String(key).slice(0, 128);
      const cleanVal = String(value);
      const nextBytes = totalBytes() + cleanKey.length * 2 + cleanVal.length * 2;
      if (nextBytes > PLUGIN_STORAGE_QUOTA_BYTES) {
        const kb = Math.round(PLUGIN_STORAGE_QUOTA_BYTES / 1024);
        throw new Error(
          translateNow(
            "ui_plugins.sandbox_err_storage_quota",
            { kb },
            `Plugin storage quota exceeded (${kb} KB).`
          )
        );
      }
      if (backingMap) {
        backingMap.set(prefix + cleanKey, cleanVal);
        return;
      }
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(prefix + cleanKey, cleanVal);
      }
    },
    remove(key: string): void {
      const cleanKey = String(key).slice(0, 128);
      if (backingMap) {
        backingMap.delete(prefix + cleanKey);
        return;
      }
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.removeItem(prefix + cleanKey);
      }
    },
    keys(): string[] {
      return readAllEntries().map(([k]) => k);
    },
  };
}

/**
 * Generates the hardened Web Worker bootstrap script.
 * - Strips direct network/storage/worker globals BEFORE plugin code is evaluated.
 * - Freezes core JS prototypes to prevent prototype pollution.
 * - Exposes ONLY the versioned `hibi` v1 capability-gated RPC bridge.
 */
export function buildHardenedWorkerSource(pluginCode: string): string {
  const safeCodeJson = JSON.stringify(pluginCode);
  return `"use strict";
(function () {
  const _postMessage = self.postMessage.bind(self);
  const _addEventListener = self.addEventListener.bind(self);
  const _clearTimeout = self.clearTimeout.bind(self);
  const _setTimeout = self.setTimeout.bind(self);

  // Strip dangerous ambient capabilities from Worker global scope
  const blockedGlobals = [
    "importScripts",
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "BroadcastChannel",
    "Worker",
    "SharedWorker",
    "caches",
    "indexedDB",
    "openDatabase",
    "FileSystemSyncAccessHandle"
  ];
  for (const name of blockedGlobals) {
    try {
      Object.defineProperty(self, name, {
        value: undefined,
        writable: false,
        configurable: false
      });
    } catch (_) {
      try { self[name] = undefined; } catch (__) {}
    }
  }

  // Freeze core prototypes against prototype pollution
  try {
    Object.freeze(Object.prototype);
    Object.freeze(Array.prototype);
    Object.freeze(Promise.prototype);
    Object.freeze(String.prototype);
  } catch (_) {}

  let nextRpcId = 1;
  const pendingRpc = new Map();

  function callHost(method, params) {
    return new Promise((resolve, reject) => {
      const id = nextRpcId++;
      pendingRpc.set(id, { resolve, reject });
      _postMessage({ type: "rpc-request", id, method, params });
    });
  }

  function createFrozenApi(meta) {
    const perms = new Set(meta.grantedPermissions || []);
    const requirePerm = (perm) => {
      if (!perms.has(perm)) {
        throw new Error('Permission denied by Hibi sandbox: "' + perm + '" was not granted.');
      }
    };

    const api = {
      apiVersion: meta.apiVersion,
      plugin: Object.freeze({
        id: meta.pluginId,
        version: meta.pluginVersion,
        trustTier: meta.trustTier,
        grantedPermissions: Object.freeze([...perms]),
      }),
      log: Object.freeze({
        info: (msg) => _postMessage({ type: "log", level: "info", message: String(msg).slice(0, 600) }),
        warn: (msg) => _postMessage({ type: "log", level: "warn", message: String(msg).slice(0, 600) }),
      }),
      ui: Object.freeze({
        notify: async (title, detail) => {
          requirePerm("ui.toast");
          return callHost("ui.notify", {
            title: String(title || "").slice(0, 120),
            detail: detail ? String(detail).slice(0, 240) : undefined,
          });
        },
      }),
      clipboard: Object.freeze({
        writeText: async (text) => {
          requirePerm("clipboard.write");
          return callHost("clipboard.writeText", { text: String(text || "") });
        },
      }),
      storage: Object.freeze({
        get: async (key) => {
          requirePerm("storage.local");
          return callHost("storage.get", { key: String(key || "") });
        },
        set: async (key, value) => {
          requirePerm("storage.local");
          return callHost("storage.set", { key: String(key || ""), value: String(value ?? "") });
        },
        remove: async (key) => {
          requirePerm("storage.local");
          return callHost("storage.remove", { key: String(key || "") });
        },
        keys: async () => {
          requirePerm("storage.local");
          return callHost("storage.keys", {});
        },
      }),
      net: Object.freeze({
        fetchJson: async (url, init) => {
          requirePerm("network.fetch");
          return callHost("net.fetchJson", {
            url: String(url || ""),
            method: init && init.method === "POST" ? "POST" : "GET",
            body: init && typeof init.body === "string" ? init.body.slice(0, 32768) : undefined,
          });
        },
      }),
    };
    return Object.freeze(api);
  }

  let compiledModule = null;

  function loadPluginModule() {
    if (compiledModule) return compiledModule;
    const exportsObj = {};
    const moduleObj = { exports: exportsObj };
    // Evaluate plugin source inside a locked function scope with shadowed globals
    const sourceText = ${safeCodeJson};
    const factory = new Function(
      "module",
      "exports",
      "window",
      "document",
      "globalThis",
      "self",
      "fetch",
      "XMLHttpRequest",
      "WebSocket",
      "importScripts",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      '"use strict";\\n' + sourceText
    );
    factory(
      moduleObj,
      exportsObj,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    );
    compiledModule = moduleObj.exports;
    return compiledModule;
  }

  _addEventListener("message", async (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "rpc-response") {
      const waiter = pendingRpc.get(msg.id);
      if (!waiter) return;
      pendingRpc.delete(msg.id);
      if (msg.ok) waiter.resolve(msg.value);
      else waiter.reject(new Error(msg.error || "Host RPC call failed."));
      return;
    }

    if (msg.type === "execute") {
      const started = Date.now();
      try {
        const mod = loadPluginModule();
        const api = createFrozenApi(msg.meta);
        const ctx = Object.freeze({ ...(msg.context || {}) });
        let handler = null;
        if (ctx.action === "preprocess" && typeof mod.onPreProcess === "function") {
          handler = mod.onPreProcess;
        } else if (ctx.action === "postprocess" && typeof mod.onPostProcess === "function") {
          handler = mod.onPostProcess;
        } else if (ctx.action === "command" && typeof mod.onCommand === "function") {
          handler = mod.onCommand;
        } else if (ctx.action === "tts" && typeof mod.onTTS === "function") {
          handler = mod.onTTS;
        } else if (ctx.action === "ocr" && typeof mod.onOCR === "function") {
          handler = mod.onOCR;
        } else if (typeof mod.onTransform === "function") {
          handler = mod.onTransform;
        } else if (typeof mod.run === "function") {
          handler = mod.run;
        } else if (typeof mod.default === "function") {
          handler = mod.default;
        }

        if (!handler) {
          throw new Error("Plugin does not export a valid function (onTransform / onPreProcess / onPostProcess / onCommand / onTTS / onOCR).");
        }

        const rawResult = await handler(ctx, api);
        let normalized;
        if (typeof rawResult === "string") {
          normalized = { outputText: rawResult };
        } else if (rawResult && typeof rawResult === "object") {
          normalized = {
            outputText: typeof rawResult.outputText === "string"
              ? rawResult.outputText
              : typeof rawResult.text === "string"
                ? rawResult.text
                : undefined,
            summary: typeof rawResult.summary === "string" ? rawResult.summary.slice(0, 400) : undefined,
            metadata: rawResult.metadata && typeof rawResult.metadata === "object"
              ? rawResult.metadata
              : undefined,
            ttsOverrides: rawResult.ttsOverrides && typeof rawResult.ttsOverrides === "object"
              ? rawResult.ttsOverrides
              : undefined,
          };
        } else {
          normalized = { outputText: ctx.text };
        }

        _postMessage({
          type: "execute-result",
          ok: true,
          result: normalized,
          elapsedMs: Math.max(1, Date.now() - started),
        });
      } catch (err) {
        _postMessage({
          type: "execute-result",
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          elapsedMs: Math.max(1, Date.now() - started),
        });
      }
    }
  });

  // Suppress unused timer warnings while keeping references available
  void _clearTimeout;
  void _setTimeout;
})();`;
}

function getRequiredActionPermission(action: PluginExecutionContext["action"]): PluginPermission {
  if (action === "preprocess") return "translation.preprocess";
  if (action === "postprocess") return "translation.postprocess";
  if (action === "command") return "command.register";
  if (action === "tts") return "tts.preprocess";
  if (action === "ocr") return "ocr.postprocess";
  return "text.transform";
}

export interface ExecutePluginOptions {
  policy?: PluginSecurityPolicy;
  storageBackingMap?: Map<string, string>;
  onToast?: (title: string, detail?: string) => void;
  onClipboardWrite?: (text: string) => Promise<void> | void;
}

/**
 * Executes an installed plugin inside a hardened isolated sandbox with:
 * 1. Policy check (Restricted Mode blocks sideloaded plugins)
 * 2. Static security audit pre-flight
 * 3. Action permission check
 * 4. Dedicated Worker isolation + hard timeout termination (or Node vm in headless unit tests)
 */
export async function executePluginInSandbox(
  plugin: InstalledPluginRecord,
  context: PluginExecutionContext,
  opts?: ExecutePluginOptions
): Promise<PluginExecutionResult> {
  const startedAt = Date.now();
  const logs: PluginSandboxLogEntry[] = [];
  const toasts: Array<{ title: string; detail?: string }> = [];
  let clipboardText: string | undefined;

  const policy: PluginSecurityPolicy = opts?.policy ?? {
    restrictedMode: false,
    executionTimeoutMs: PLUGIN_DEFAULT_TIMEOUT_MS,
  };

  if (!plugin.enabled) {
    return {
      ok: false,
      error: translateNow(
        "ui_plugins.sandbox_err_disabled",
        { name: plugin.manifest.name },
        `Plugin "${plugin.manifest.name}" is disabled.`
      ),
      elapsedMs: 1,
      logs,
      toasts,
    };
  }

  if (policy.restrictedMode && plugin.trustTier !== "verified") {
    return {
      ok: false,
      error: translateNow(
        "ui_plugins.sandbox_err_restricted_mode",
        undefined,
        "Restricted Mode active: only Official Verified plugins (Ed25519 + SHA-256) can run. Disable Restricted Mode to run sideloaded plugins."
      ),
      elapsedMs: 1,
      logs,
      toasts,
    };
  }

  const audit = auditPluginSource(plugin.code);
  if (!audit.safeToRun) {
    const blocked = audit.findings
      .filter((f) => f.severity === "block")
      .map((f) => f.message)
      .join(" ");
    return {
      ok: false,
      error: translateNow(
        "ui_plugins.sandbox_err_static_audit",
        { detail: blocked },
        `Execution blocked by static audit: ${blocked}`
      ),
      elapsedMs: 1,
      logs,
      toasts,
    };
  }

  const requiredPerm = getRequiredActionPermission(context.action);
  const grantedSet = new Set<PluginPermission>(plugin.grantedPermissions);
  if (!grantedSet.has(requiredPerm)) {
    return {
      ok: false,
      error: translateNow(
        "ui_plugins.sandbox_err_required_permission",
        { permission: requiredPerm, name: plugin.manifest.name },
        `Required permission "${requiredPerm}" was revoked or not granted for "${plugin.manifest.name}".`
      ),
      elapsedMs: 1,
      logs,
      toasts,
    };
  }

  if (context.action === "command" && context.commandId) {
    const declaredCommands = plugin.manifest.contributes?.commands;
    if (
      Array.isArray(declaredCommands) &&
      declaredCommands.length > 0 &&
      !declaredCommands.some((cmd) => cmd.id === context.commandId)
    ) {
      return {
        ok: false,
        error: translateNow(
          "ui_plugins.sandbox_err_command_unregistered",
          { commandId: context.commandId, name: plugin.manifest.name },
          `Command "${context.commandId}" is not registered in the manifest of "${plugin.manifest.name}".`
        ),
        elapsedMs: 1,
        logs,
        toasts,
      };
    }
  }

  const canReadText = grantedSet.has("text.read");
  const canReturnOutputText =
    context.action === "preprocess"
      ? grantedSet.has("translation.preprocess")
      : context.action === "postprocess"
        ? grantedSet.has("translation.postprocess")
        : context.action === "tts"
          ? grantedSet.has("tts.preprocess")
          : context.action === "ocr"
            ? grantedSet.has("ocr.postprocess")
            : grantedSet.has("text.transform");

  const sanitizedContext: PluginExecutionContext = {
    ...context,
    text: canReadText ? String(context.text ?? "") : "",
    translatedText:
      canReadText && typeof context.translatedText === "string"
        ? context.translatedText
        : undefined,
    settings: context.settings ?? plugin.settings,
  };

  const timeoutMs = Math.max(500, Math.min(10_000, policy.executionTimeoutMs || PLUGIN_DEFAULT_TIMEOUT_MS));
  const storage = createIsolatedPluginStorage(plugin.id, opts?.storageBackingMap);

  const handleHostRpc = async (
    method: string,
    params: Record<string, unknown>
  ): Promise<unknown> => {
    const denyPermission = (permission: PluginPermission): never => {
      throw new Error(
        translateNow(
          "ui_plugins.sandbox_err_permission_not_granted",
          { permission },
          `Permission "${permission}" not granted.`
        )
      );
    };

    switch (method) {
      case "ui.notify": {
        if (!grantedSet.has("ui.toast")) {
          denyPermission("ui.toast");
        }
        const title = String(params.title ?? "").slice(0, 120);
        const detail = typeof params.detail === "string" ? params.detail.slice(0, 240) : undefined;
        toasts.push({ title, detail });
        opts?.onToast?.(title, detail);
        return true;
      }
      case "clipboard.writeText": {
        if (!grantedSet.has("clipboard.write")) {
          denyPermission("clipboard.write");
        }
        const text = String(params.text ?? "").slice(0, PLUGIN_MAX_OUTPUT_CHARS);
        clipboardText = text;
        await opts?.onClipboardWrite?.(text);
        return true;
      }
      case "storage.get": {
        if (!grantedSet.has("storage.local")) {
          denyPermission("storage.local");
        }
        return storage.get(String(params.key ?? ""));
      }
      case "storage.set": {
        if (!grantedSet.has("storage.local")) {
          denyPermission("storage.local");
        }
        storage.set(String(params.key ?? ""), String(params.value ?? ""));
        return true;
      }
      case "storage.remove": {
        if (!grantedSet.has("storage.local")) {
          denyPermission("storage.local");
        }
        storage.remove(String(params.key ?? ""));
        return true;
      }
      case "storage.keys": {
        if (!grantedSet.has("storage.local")) {
          denyPermission("storage.local");
        }
        return storage.keys();
      }
      case "net.fetchJson": {
        if (!grantedSet.has("network.fetch")) {
          denyPermission("network.fetch");
        }
        const rawUrl = String(params.url ?? "");
        const check = validatePluginFetchUrl(rawUrl, plugin.manifest.allowedHosts ?? []);
        if (!check.ok) {
          throw new Error(check.reason);
        }
        const resp = await fetch(check.url.toString(), {
          method: params.method === "POST" ? "POST" : "GET",
          headers: { Accept: "application/json" },
          body: typeof params.body === "string" ? params.body : undefined,
        });
        if (!resp.ok) {
          throw new Error(
            translateNow(
              "ui_plugins.sandbox_err_http_host",
              { status: resp.status, host: check.url.hostname },
              `HTTP ${resp.status} from ${check.url.hostname}`
            )
          );
        }
        return await resp.json();
      }
      default:
        throw new Error(
          translateNow(
            "ui_plugins.sandbox_err_unknown_rpc",
            { method },
            `Unknown RPC method: ${method}`
          )
        );
    }
  };

  // Browser / Tauri WebView runtime -> Dedicated Hardened Web Worker
  if (typeof Worker !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
    const workerSrc = buildHardenedWorkerSource(plugin.code);
    const blob = new Blob([workerSrc], { type: "application/javascript" });
    const blobUrl = URL.createObjectURL(blob);

    return await new Promise<PluginExecutionResult>((resolve) => {
      let settled = false;
      const worker = new Worker(blobUrl, { name: `hibi-sandbox:${plugin.id}` });

      const finish = (res: PluginExecutionResult) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(blobUrl);
        resolve(res);
      };

      const timer = window.setTimeout(() => {
        finish({
          ok: false,
          timedOut: true,
          error: translateNow(
            "ui_plugins.sandbox_err_worker_timeout",
            { ms: timeoutMs },
            `Sandbox timeout (${timeoutMs} ms): the isolated Worker was terminated to protect Hibi.`
          ),
          elapsedMs: Date.now() - startedAt,
          logs,
          toasts,
          clipboardText,
        });
      }, timeoutMs);

      worker.onerror = (ev) => {
        finish({
          ok: false,
          error:
            ev.message ||
            translateNow(
              "ui_plugins.sandbox_err_worker_internal",
              undefined,
              "Internal error in the isolated plugin Worker."
            ),
          elapsedMs: Math.max(1, Date.now() - startedAt),
          logs,
          toasts,
          clipboardText,
        });
      };

      worker.onmessage = (ev: MessageEvent<unknown>) => {
        const msg = ev.data as Record<string, unknown> | null;
        if (!msg || typeof msg !== "object") return;

        if (msg.type === "log") {
          if (logs.length < 40) {
            logs.push({
              level: msg.level === "warn" ? "warn" : "info",
              message: String(msg.message ?? ""),
              timestamp: Date.now(),
            });
          }
          return;
        }

        if (msg.type === "rpc-request") {
          const rpcId = Number(msg.id);
          const method = String(msg.method ?? "");
          const params =
            msg.params && typeof msg.params === "object"
              ? (msg.params as Record<string, unknown>)
              : {};
          void handleHostRpc(method, params)
            .then((value) => {
              if (!settled) {
                worker.postMessage({ type: "rpc-response", id: rpcId, ok: true, value });
              }
            })
            .catch((err: unknown) => {
              if (!settled) {
                worker.postMessage({
                  type: "rpc-response",
                  id: rpcId,
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                });
              }
            });
          return;
        }

        if (msg.type === "execute-result") {
          if (msg.ok) {
            const payload = (msg.result ?? {}) as {
              outputText?: string;
              summary?: string;
              metadata?: Record<string, string | number | boolean>;
              ttsOverrides?: unknown;
            };
            const outputText =
              canReturnOutputText && typeof payload.outputText === "string"
                ? payload.outputText.slice(0, PLUGIN_MAX_OUTPUT_CHARS)
                : undefined;
            const ttsOverrides =
              context.action === "tts" && canReturnOutputText
                ? sanitizeTtsOverrides(payload.ttsOverrides)
                : undefined;
            finish({
              ok: true,
              outputText,
              summary: payload.summary,
              metadata: payload.metadata,
              ttsOverrides,
              elapsedMs: Number(msg.elapsedMs ?? Math.max(1, Date.now() - startedAt)),
              logs,
              toasts,
              clipboardText,
            });
          } else {
            finish({
              ok: false,
              error: String(msg.error ?? "Plugin execution failed."),
              elapsedMs: Number(msg.elapsedMs ?? Math.max(1, Date.now() - startedAt)),
              logs,
              toasts,
              clipboardText,
            });
          }
        }
      };

      worker.postMessage({
        type: "execute",
        meta: {
          apiVersion: HIBI_PLUGIN_API_VERSION,
          pluginId: plugin.id,
          pluginVersion: plugin.manifest.version,
          trustTier: plugin.trustTier,
          grantedPermissions: plugin.grantedPermissions,
        },
        context: sanitizedContext,
      });
    });
  }

  // Headless Node.js isolated vm.Context path (used solely by node:test unit verification)
  try {
    const vm = await import("node:vm");
    const exportsObj: Record<string, unknown> = {};
    const moduleObj = { exports: exportsObj };

    const api: HibiPluginApiV1 = Object.freeze({
      apiVersion: HIBI_PLUGIN_API_VERSION,
      plugin: Object.freeze({
        id: plugin.id,
        version: plugin.manifest.version,
        trustTier: plugin.trustTier,
        grantedPermissions: Object.freeze([...plugin.grantedPermissions]),
      }),
      log: Object.freeze({
        info: (m: string) =>
          logs.push({ level: "info", message: String(m).slice(0, 600), timestamp: Date.now() }),
        warn: (m: string) =>
          logs.push({ level: "warn", message: String(m).slice(0, 600), timestamp: Date.now() }),
      }),
      ui: Object.freeze({
        notify: async (title: string, detail?: string) =>
          Boolean(await handleHostRpc("ui.notify", { title, detail })),
      }),
      clipboard: Object.freeze({
        writeText: async (text: string) =>
          Boolean(await handleHostRpc("clipboard.writeText", { text })),
      }),
      storage: Object.freeze({
        get: async (key: string) => {
          const v = await handleHostRpc("storage.get", { key });
          return typeof v === "string" ? v : null;
        },
        set: async (key: string, value: string) =>
          Boolean(await handleHostRpc("storage.set", { key, value })),
        remove: async (key: string) =>
          Boolean(await handleHostRpc("storage.remove", { key })),
        keys: async () => {
          const v = await handleHostRpc("storage.keys", {});
          return Array.isArray(v) ? v.map(String) : [];
        },
      }),
      net: Object.freeze({
        fetchJson: async <T = unknown>(
          url: string,
          init?: { method?: "GET" | "POST"; body?: string }
        ): Promise<T> =>
          (await handleHostRpc("net.fetchJson", {
            url,
            method: init?.method,
            body: init?.body,
          })) as T,
      }),
    });

    const sandboxGlobals = vm.createContext({
      module: moduleObj,
      exports: exportsObj,
      Math,
      JSON,
      Date,
      RegExp,
      Array,
      Object,
      String,
      Number,
      Boolean,
      Map,
      Set,
      Promise,
      Error,
      TypeError,
      RangeError,
      encodeURIComponent,
      decodeURIComponent,
    });

    const script = new vm.Script(`"use strict";\n${plugin.code}`, {
      filename: `hibi-plugin:${plugin.id}`,
    });
    script.runInContext(sandboxGlobals, { timeout: timeoutMs });

    const mod = moduleObj.exports as Record<string, unknown>;
    const fn =
      (context.action === "preprocess" && typeof mod.onPreProcess === "function"
        ? mod.onPreProcess
        : context.action === "postprocess" && typeof mod.onPostProcess === "function"
          ? mod.onPostProcess
          : context.action === "command" && typeof mod.onCommand === "function"
            ? mod.onCommand
            : context.action === "tts" && typeof mod.onTTS === "function"
              ? mod.onTTS
              : context.action === "ocr" && typeof mod.onOCR === "function"
                ? mod.onOCR
                : typeof mod.onTransform === "function"
                  ? mod.onTransform
                  : typeof mod.run === "function"
                    ? mod.run
                    : null) as
        | ((ctx: PluginExecutionContext, hibiApi: HibiPluginApiV1) => Promise<unknown> | unknown)
        | null;

    if (!fn) {
      return {
        ok: false,
        error: translateNow(
          "ui_plugins.sandbox_err_no_export",
          undefined,
          "Plugin does not export a valid function (onTransform / onPreProcess / onPostProcess / onCommand / onTTS / onOCR)."
        ),
        elapsedMs: Math.max(1, Date.now() - startedAt),
        logs,
        toasts,
      };
    }

    sandboxGlobals.__hibi_fn__ = fn;
    sandboxGlobals.__hibi_ctx__ = Object.freeze(sanitizedContext);
    sandboxGlobals.__hibi_api__ = api;

    const invokeScript = new vm.Script("__hibi_fn__(__hibi_ctx__, __hibi_api__)", {
      filename: `hibi-plugin:${plugin.id}:invoke`,
    });
    const invoked: unknown = invokeScript.runInContext(sandboxGlobals, { timeout: timeoutMs });

    let raceTimer: ReturnType<typeof setTimeout> | null = null;
    const rawRes = await Promise.race([
      Promise.resolve(invoked),
      new Promise<never>((_, reject) => {
        raceTimer = setTimeout(() => {
          const timeoutErr = new Error(
            translateNow(
              "ui_plugins.sandbox_err_timeout",
              { ms: timeoutMs },
              `Sandbox timeout (${timeoutMs} ms).`
            )
          );
          timeoutErr.name = "SandboxTimeoutError";
          reject(timeoutErr);
        }, timeoutMs);
      }),
    ]).finally(() => {
      if (raceTimer !== null) clearTimeout(raceTimer);
    });

    const rawOutputText =
      typeof rawRes === "string"
        ? rawRes.slice(0, PLUGIN_MAX_OUTPUT_CHARS)
        : rawRes && typeof rawRes === "object" && "outputText" in rawRes
          ? String((rawRes as { outputText?: unknown }).outputText ?? "").slice(
              0,
              PLUGIN_MAX_OUTPUT_CHARS
            )
          : undefined;
    const outputText = canReturnOutputText ? rawOutputText : undefined;

    const summary =
      rawRes && typeof rawRes === "object" && "summary" in rawRes
        ? String((rawRes as { summary?: unknown }).summary ?? "").slice(0, 400)
        : undefined;

    const metadata =
      rawRes && typeof rawRes === "object" && "metadata" in rawRes
        ? ((rawRes as { metadata?: Record<string, string | number | boolean> }).metadata ??
          undefined)
        : undefined;

    const ttsOverrides =
      context.action === "tts" &&
      canReturnOutputText &&
      rawRes &&
      typeof rawRes === "object" &&
      "ttsOverrides" in rawRes
        ? sanitizeTtsOverrides((rawRes as { ttsOverrides?: unknown }).ttsOverrides)
        : undefined;

    return {
      ok: true,
      outputText,
      summary,
      metadata,
      ttsOverrides,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      logs,
      toasts,
      clipboardText,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const timedOut =
      (err instanceof Error && err.name === "SandboxTimeoutError") ||
      /timed out|timeout/i.test(message);
    return {
      ok: false,
      timedOut,
      error: message,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      logs,
      toasts,
      clipboardText,
    };
  }
}
