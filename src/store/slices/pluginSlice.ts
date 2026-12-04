import type { StateCreator } from "zustand";
import type { HibiStoreState, PluginSlice } from "@/store/types";
import {
  createInstalledPluginRecord,
  fetchOfficialPluginRegistry,
  getBundledOfficialRegistry,
  loadInstalledPlugins,
  loadPluginSecurityPolicy,
  persistInstalledPlugins,
  persistPluginSecurityPolicy,
} from "@/lib/plugins/pluginManager";
import { executePluginInSandbox } from "@/lib/plugins/pluginSandbox";
import {
  buildPluginCommandExecutionContext,
  evaluatePluginCommandOutcome,
  findPluginCommand,
  resolveCommandInputText,
  type PluginCommandOutcome,
} from "@/lib/plugins/pluginCommandExecutor";
import {
  getLocalizedPluginMeta,
  type InstalledPluginRecord,
  type PluginExecutionContext,
  type PluginExecutionResult,
  type PluginPackageBundle,
  type PluginPermission,
  type PluginSecurityPolicy,
} from "@/lib/plugins/pluginTypes";
import { registerPluginPipelineHostBridge } from "@/lib/plugins/pluginAutoPipeline";
import { translateNow } from "@/lib/i18n/i18nEngine";
import { invoke } from "@/lib/tauri";

const STORAGE_INSTALLED_KEY = "hibi:plugins:installed:v1";
const STORAGE_POLICY_KEY = "hibi:plugins:policy:v1";
let storageSyncBound = false;

export const createPluginSlice: StateCreator<HibiStoreState, [], [], PluginSlice> = (set, get) => {
  registerPluginPipelineHostBridge({
    getInstalledPlugins: () => get().installedPlugins,
    getPluginPolicy: () => get().pluginPolicy,
    getVoicePrefs: () => get().voicePrefs,
    resolveLangCodeById: (langId: number) =>
      get().boot?.languages.find((l) => l.id === langId)?.code,
    resolveOcrLangCodeById: (ocrLangId: number) =>
      get().boot?.ocr_languages?.[String(ocrLangId)],
    onToast: (title: string, detail?: string) => {
      get().showToast(title, detail, "info");
    },
    onClipboardWrite: async (text: string) => {
      await invoke("set_clipboard", { text }).catch(() => {});
    },
    onPluginRunMetrics: (runs) => {
      if (runs.length === 0) return;
      const byId = new Map(runs.map((r) => [r.id, r]));
      const current = get().installedPlugins;
      let changed = false;
      const next = current.map((p) => {
        const m = byId.get(p.id);
        if (!m) return p;
        changed = true;
        return {
          ...p,
          lastRunMs: m.elapsedMs,
          lastError: m.ok
            ? null
            : (m.error ?? translateNow("ui_plugins.toast_execution_error", undefined, "Erro de execução")),
        };
      });
      if (changed) {
        persistInstalledPlugins(next);
        set({ installedPlugins: next });
      }
    },
  });

  if (typeof window !== "undefined" && !storageSyncBound) {
    storageSyncBound = true;
    window.addEventListener("storage", (ev: StorageEvent) => {
      if (ev.key === STORAGE_INSTALLED_KEY) {
        set({ installedPlugins: loadInstalledPlugins() });
      } else if (ev.key === STORAGE_POLICY_KEY) {
        set({ pluginPolicy: loadPluginSecurityPolicy() });
      }
    });
  }

  return {
  officialRegistry: getBundledOfficialRegistry(),
  registrySource: "bundled",
  registryLoading: false,
  registryNote: null,
  installedPlugins: loadInstalledPlugins(),
  pluginPolicy: loadPluginSecurityPolicy(),
  pendingPluginInstall: null,
  runningPluginCommandKey: null,

  refreshOfficialRegistry: async (opts) => {
    set({ registryLoading: true });
    try {
      const repo = opts?.githubRepo ?? get().options?.Update?.GithubRepo;
      const result = await fetchOfficialPluginRegistry({
        syncGithub: opts?.syncGithub,
        githubRepo: repo,
      });
      set({
        officialRegistry: result.registry,
        registrySource: result.source,
        registryNote: result.note ?? null,
        registryLoading: false,
      });
    } catch {
      set({
        registryLoading: false,
        registryNote: translateNow(
          "ui_plugins.toast_using_bundled_registry",
          undefined,
          "Usando catálogo oficial embutido."
        ),
      });
    }
  },

  openPluginInstallDialog: (bundle, source) => {
    set({ pendingPluginInstall: { bundle, source } });
  },

  closePluginInstallDialog: () => {
    set({ pendingPluginInstall: null });
  },

  confirmInstallPlugin: async (
    bundle: PluginPackageBundle,
    source: InstalledPluginRecord["source"],
    grantedPermissions: PluginPermission[]
  ) => {
    const pinnedKey = get().officialRegistry.publicKeySpkiBase64;
    const record = await createInstalledPluginRecord({
      bundle,
      source,
      grantedPermissions,
      pinnedPublicKeySpkiB64: pinnedKey,
    });

    const current = get().installedPlugins;
    const idx = current.findIndex((p) => p.id === record.id);
    const next =
      idx >= 0
        ? current.map((p, i) =>
            i === idx
              ? {
                  ...record,
                  installedAt: p.installedAt,
                  settings: { ...record.settings, ...p.settings },
                }
              : p
          )
        : [record, ...current];

    persistInstalledPlugins(next);
    set({ installedPlugins: next, pendingPluginInstall: null });

    const tierLabel =
      record.trustTier === "verified"
        ? translateNow("ui_plugins.toast_tier_verified", undefined, "Verificado Oficial")
        : translateNow("ui_plugins.toast_tier_sideload", undefined, "Lado a Lado (Local)");
    const localized = getLocalizedPluginMeta(record.manifest);
    get().showToast(
      translateNow("ui_plugins.toast_installed_title", { name: localized.name }, `Plugin instalado: ${localized.name}`),
      translateNow(
        "ui_plugins.toast_installed_detail",
        {
          tier: tierLabel,
          version: record.manifest.version,
          count: record.grantedPermissions.length,
        },
        `${tierLabel} · v${record.manifest.version} · ${record.grantedPermissions.length} permissão(ões)`
      ),
      "success"
    );
    return record;
  },

  uninstallPlugin: (pluginId: string) => {
    const target = get().installedPlugins.find((p) => p.id === pluginId);
    const next = get().installedPlugins.filter((p) => p.id !== pluginId);
    persistInstalledPlugins(next);
    set({ installedPlugins: next });
    if (target) {
      const name = getLocalizedPluginMeta(target.manifest).name;
      get().showToast(
        translateNow("ui_plugins.toast_removed_title", { name }, `Plugin removido: ${name}`),
        pluginId,
        "info"
      );
    }
  },

  togglePluginEnabled: (pluginId: string, enabled?: boolean) => {
    const next = get().installedPlugins.map((p) =>
      p.id === pluginId ? { ...p, enabled: enabled ?? !p.enabled, updatedAt: new Date().toISOString() } : p
    );
    persistInstalledPlugins(next);
    set({ installedPlugins: next });
  },

  togglePluginPermission: (pluginId: string, permission: PluginPermission) => {
    const next = get().installedPlugins.map((p) => {
      if (p.id !== pluginId) return p;
      if (!p.manifest.permissions.includes(permission)) return p;
      const has = p.grantedPermissions.includes(permission);
      const grantedPermissions = has
        ? p.grantedPermissions.filter((perm) => perm !== permission)
        : [...p.grantedPermissions, permission];
      return {
        ...p,
        grantedPermissions,
        updatedAt: new Date().toISOString(),
      };
    });
    persistInstalledPlugins(next);
    set({ installedPlugins: next });
  },

  updatePluginSetting: (pluginId: string, key: string, value: string | boolean | number) => {
    const next = get().installedPlugins.map((p) =>
      p.id === pluginId
        ? {
            ...p,
            settings: { ...p.settings, [key]: value },
            updatedAt: new Date().toISOString(),
          }
        : p
    );
    persistInstalledPlugins(next);
    set({ installedPlugins: next });
  },

  updatePluginPolicy: (patch: Partial<PluginSecurityPolicy>) => {
    const next: PluginSecurityPolicy = {
      ...get().pluginPolicy,
      ...patch,
    };
    persistPluginSecurityPolicy(next);
    set({ pluginPolicy: next });
  },

  runInstalledPlugin: async (
    pluginId: string,
    context: PluginExecutionContext
  ): Promise<PluginExecutionResult> => {
    const plugin = get().installedPlugins.find((p) => p.id === pluginId);
    if (!plugin) {
      return {
        ok: false,
        error: translateNow(
          "ui_plugins.toast_not_installed",
          { pluginId },
          `Plugin "${pluginId}" não está instalado.`
        ),
        elapsedMs: 0,
        logs: [],
        toasts: [],
      };
    }

    const policy = get().pluginPolicy;
    const result = await executePluginInSandbox(plugin, context, { policy });

    const next = get().installedPlugins.map((p) =>
      p.id === pluginId
        ? {
            ...p,
            lastRunMs: result.elapsedMs,
            lastError: result.ok
              ? null
              : (result.error ?? translateNow("ui_plugins.toast_execution_error", undefined, "Erro de execução")),
          }
        : p
    );
    persistInstalledPlugins(next);
    set({ installedPlugins: next });

    if (result.ok && result.clipboardText && plugin.grantedPermissions.includes("clipboard.write")) {
      void invoke("set_clipboard", { text: result.clipboardText }).catch(() => {});
    }

    if (result.ok && result.toasts.length > 0 && plugin.grantedPermissions.includes("ui.toast")) {
      const firstToast = result.toasts[0];
      get().showToast(firstToast.title, firstToast.detail, "info");
    }

    return result;
  },

  executePluginCommand: async (
    pluginId: string,
    commandId: string,
    opts?: { selectionText?: string }
  ): Promise<PluginCommandOutcome> => {
    const match = findPluginCommand(get().installedPlugins, pluginId, commandId);
    if (!match) {
      const detail = translateNow(
        "ui_plugins.toast_cmd_not_found",
        { commandId, pluginId },
        `Comando "${commandId}" não encontrado no plugin "${pluginId}".`
      );
      const summary = translateNow(
        "ui_plugins.toast_cmd_unavailable",
        undefined,
        "Comando de plugin indisponível"
      );
      get().showToast(summary, detail, "error");
      return {
        ok: false,
        status: "error",
        pluginId,
        pluginName: pluginId,
        commandId,
        commandTitle: commandId,
        summary,
        detail,
        elapsedMs: 0,
        copiedToClipboard: false,
        pluginEmittedToast: false,
        shouldNavigateToTranslate: false,
      };
    }

    const { plugin, command } = match;
    const policy = get().pluginPolicy;

    // Security policy & capability gates take strict precedence over empty-input prompts
    const blockedByDisabled = !plugin.enabled;
    const blockedByPermission = !plugin.grantedPermissions.includes("command.register");
    const blockedByRestrictedMode = policy.restrictedMode && plugin.trustTier !== "verified";

    const activeCtx = get().activeTranslatorContext;
    const resolvedInput = resolveCommandInputText(plugin, command, activeCtx, opts?.selectionText);

    if (
      !blockedByDisabled &&
      !blockedByPermission &&
      !blockedByRestrictedMode &&
      resolvedInput.needsInputText
    ) {
      get().setActiveTab("translate");
      const summary = translateNow(
        "ui_plugins.toast_cmd_no_active_text",
        { title: command.title },
        `Nenhum texto ativo · ${command.title}`
      );
      const detail = translateNow(
        "ui_plugins.toast_cmd_no_active_text_detail",
        undefined,
        "Digite ou traduza um texto no Tradutor (ou selecione um trecho) antes de executar este comando."
      );
      get().showToast(summary, detail, "info");
      return {
        ok: false,
        status: "needs-input",
        pluginId: plugin.id,
        pluginName: getLocalizedPluginMeta(plugin.manifest).name,
        commandId: command.id,
        commandTitle: command.title,
        summary,
        detail,
        elapsedMs: 0,
        copiedToClipboard: false,
        pluginEmittedToast: false,
        shouldNavigateToTranslate: true,
      };
    }

    const commandKey = `${plugin.id}:${command.id}`;
    set({ runningPluginCommandKey: commandKey });

    try {
      const execCtx = buildPluginCommandExecutionContext(
        plugin,
        command.id,
        activeCtx,
        resolvedInput
      );
      const result = await get().runInstalledPlugin(plugin.id, execCtx);
      const outcome = evaluatePluginCommandOutcome({
        plugin,
        command,
        result,
        resolvedInput,
      });

      if (!outcome.ok) {
        get().showToast(outcome.summary, outcome.detail, "error");
        return outcome;
      }

      if (outcome.appliedText !== undefined && outcome.targetPane) {
        get().queuePluginOutput(
          {
            targetPane: outcome.targetPane,
            text: outcome.appliedText,
            pluginId: plugin.id,
            commandId: command.id,
          },
          outcome.shouldNavigateToTranslate
        );
      }

      if (!outcome.pluginEmittedToast) {
        get().showToast(outcome.summary, outcome.detail, "success");
      }

      return outcome;
    } finally {
      if (get().runningPluginCommandKey === commandKey) {
        set({ runningPluginCommandKey: null });
      }
    }
  },
  };
};
