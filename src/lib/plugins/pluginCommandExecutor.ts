import {
  getLocalizedPluginMeta,
  type InstalledPluginRecord,
  type PluginCommandContribution,
  type PluginExecutionContext,
  type PluginExecutionResult,
  type PluginSecurityPolicy,
  type PluginTrustTier,
} from "./pluginTypes";
import { translateNow } from "@/lib/i18n/i18nEngine";

export interface ActiveTranslatorContext {
  sourceText: string;
  translatedText: string;
  fromLang: number;
  toLang: number;
  sourceLangCode: string;
  targetLangCode: string;
  hasSnapshot: boolean;
}

export const EMPTY_ACTIVE_TRANSLATOR_CONTEXT: ActiveTranslatorContext = {
  sourceText: "",
  translatedText: "",
  fromLang: 1,
  toLang: 44,
  sourceLangCode: "auto",
  targetLangCode: "en",
  hasSnapshot: false,
};

export interface PendingPluginOutput {
  targetPane: "source" | "translation";
  text: string;
  pluginId: string;
  commandId: string;
  nonce: number;
}

export interface PluginCommandDescriptor {
  pluginId: string;
  pluginName: string;
  trustTier: PluginTrustTier;
  commandId: string;
  title: string;
  description?: string;
  shortcutHint?: string;
  restrictedBlocked: boolean;
  canReadText: boolean;
  canTransformText: boolean;
  searchKeywords: string;
}

export interface ResolvedCommandInput {
  text: string;
  translatedText?: string;
  inputOrigin: "source" | "translation" | "selection" | "redacted" | "empty";
  targetPane: "source" | "translation";
  needsInputText: boolean;
}

export type PluginCommandOutcomeStatus =
  | "applied"
  | "completed"
  | "needs-input"
  | "blocked"
  | "error";

export interface PluginCommandOutcome {
  ok: boolean;
  status: PluginCommandOutcomeStatus;
  pluginId: string;
  pluginName: string;
  commandId: string;
  commandTitle: string;
  targetPane?: "source" | "translation";
  appliedText?: string;
  summary: string;
  detail?: string;
  elapsedMs: number;
  copiedToClipboard: boolean;
  pluginEmittedToast: boolean;
  shouldNavigateToTranslate: boolean;
  outputWithheldByPermission?: boolean;
}

export function collectExecutablePluginCommands(
  plugins: ReadonlyArray<InstalledPluginRecord>,
  policy: PluginSecurityPolicy
): PluginCommandDescriptor[] {
  const list: PluginCommandDescriptor[] = [];

  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    if (!plugin.grantedPermissions.includes("command.register")) continue;
    const contributed = plugin.manifest.contributes?.commands;
    if (!contributed || contributed.length === 0) continue;

    const restrictedBlocked = policy.restrictedMode && plugin.trustTier !== "verified";
    const canReadText = plugin.grantedPermissions.includes("text.read");
    const canTransformText = plugin.grantedPermissions.includes("text.transform");
    const localizedName = getLocalizedPluginMeta(plugin.manifest).name;

    for (const cmd of contributed) {
      const keywordsParts = [
        "plugin",
        plugin.id,
        localizedName,
        plugin.manifest.name,
        cmd.id,
        cmd.title,
        cmd.description ?? "",
        ...(plugin.manifest.tags ?? []),
      ];
      list.push({
        pluginId: plugin.id,
        pluginName: localizedName,
        trustTier: plugin.trustTier,
        commandId: cmd.id,
        title: cmd.title,
        description: cmd.description,
        shortcutHint: cmd.shortcutHint,
        restrictedBlocked,
        canReadText,
        canTransformText,
        searchKeywords: keywordsParts.join(" ").toLowerCase(),
      });
    }
  }

  return list;
}

export function findPluginCommand(
  plugins: ReadonlyArray<InstalledPluginRecord>,
  pluginId: string,
  commandId: string
): { plugin: InstalledPluginRecord; command: PluginCommandContribution } | null {
  const plugin = plugins.find((p) => p.id === pluginId);
  if (!plugin) return null;
  const command = plugin.manifest.contributes?.commands?.find((c) => c.id === commandId);
  if (!command) return null;
  return { plugin, command };
}

export function prefersTranslatedTextInput(
  plugin: InstalledPluginRecord,
  command: PluginCommandContribution
): boolean {
  const hooks = plugin.manifest.contributes?.hooks ?? [];
  if (hooks.includes("postprocess") && !hooks.includes("preprocess")) {
    return true;
  }
  const copy = `${command.title} ${command.description ?? ""}`.toLowerCase();
  return /\b(texto traduzido|tradu[çc][ãa]o|translated text)\b/i.test(copy);
}

export function resolveCommandInputText(
  plugin: InstalledPluginRecord,
  command: PluginCommandContribution,
  activeCtx: ActiveTranslatorContext,
  selectionText?: string
): ResolvedCommandInput {
  const canReadText = plugin.grantedPermissions.includes("text.read");
  if (!canReadText) {
    return {
      text: "",
      translatedText: undefined,
      inputOrigin: "redacted",
      targetPane: "source",
      needsInputText: false,
    };
  }

  const sourceText = activeCtx.sourceText;
  const translatedText = activeCtx.translatedText;
  const trimmedSelection = (selectionText ?? "").trim();

  const hasSource = sourceText.trim().length > 0;
  const hasTranslation = translatedText.trim().length > 0;
  const hasSelection = trimmedSelection.length > 0;
  const preferTranslation = prefersTranslatedTextInput(plugin, command);

  if (preferTranslation && hasTranslation) {
    return {
      text: translatedText,
      translatedText,
      inputOrigin: "translation",
      targetPane: "translation",
      needsInputText: false,
    };
  }

  if (hasSource) {
    return {
      text: sourceText,
      translatedText: hasTranslation ? translatedText : undefined,
      inputOrigin: "source",
      targetPane: "source",
      needsInputText: false,
    };
  }

  if (hasTranslation) {
    return {
      text: translatedText,
      translatedText,
      inputOrigin: "translation",
      targetPane: "translation",
      needsInputText: false,
    };
  }

  if (hasSelection) {
    return {
      text: trimmedSelection,
      translatedText: undefined,
      inputOrigin: "selection",
      targetPane: "source",
      needsInputText: false,
    };
  }

  const expectsTextTransform =
    plugin.manifest.permissions.includes("text.read") &&
    plugin.manifest.permissions.includes("text.transform") &&
    plugin.grantedPermissions.includes("text.transform");

  return {
    text: "",
    translatedText: undefined,
    inputOrigin: "empty",
    targetPane: "source",
    needsInputText: expectsTextTransform,
  };
}

export function buildPluginCommandExecutionContext(
  plugin: InstalledPluginRecord,
  commandId: string,
  activeCtx: ActiveTranslatorContext,
  resolvedInput: ResolvedCommandInput
): PluginExecutionContext {
  return {
    action: "command",
    commandId,
    text: resolvedInput.text,
    translatedText: resolvedInput.translatedText,
    sourceLang: activeCtx.sourceLangCode || "auto",
    targetLang: activeCtx.targetLangCode || "en",
    settings: plugin.settings,
  };
}

export function evaluatePluginCommandOutcome(params: {
  plugin: InstalledPluginRecord;
  command: PluginCommandContribution;
  result: PluginExecutionResult;
  resolvedInput: ResolvedCommandInput;
}): PluginCommandOutcome {
  const { plugin, command, result, resolvedInput } = params;
  const pluginEmittedToast =
    result.toasts.length > 0 && plugin.grantedPermissions.includes("ui.toast");
  const copiedToClipboard = Boolean(
    result.clipboardText && plugin.grantedPermissions.includes("clipboard.write")
  );

  const localizedName = getLocalizedPluginMeta(plugin.manifest).name;

  if (!result.ok) {
    const errorText =
      result.error ??
      translateNow(
        "ui_plugins.cmd_unknown_error",
        undefined,
        "Unknown error while executing command in sandbox."
      );
    const isBlocked = /Restricted Mode|Modo Restrito|Required permission|Permissão obrigatória|static audit|auditoria estática|disabled|desativado/i.test(
      errorText
    );
    return {
      ok: false,
      status: isBlocked ? "blocked" : "error",
      pluginId: plugin.id,
      pluginName: localizedName,
      commandId: command.id,
      commandTitle: command.title,
      summary: isBlocked
        ? translateNow(
            "ui_plugins.cmd_blocked",
            { title: command.title },
            `Command blocked: ${command.title}`
          )
        : translateNow(
            "ui_plugins.cmd_failed",
            { title: command.title },
            `Command failed: ${command.title}`
          ),
      detail: errorText,
      elapsedMs: result.elapsedMs,
      copiedToClipboard: false,
      pluginEmittedToast: false,
      shouldNavigateToTranslate: false,
    };
  }

  const canTransformText = plugin.grantedPermissions.includes("text.transform");
  const hasOutputText = typeof result.outputText === "string" && result.outputText.length > 0;
  const baseSummary =
    result.summary?.trim() ||
    translateNow(
      "ui_plugins.cmd_executed_ms",
      { ms: result.elapsedMs },
      `Executed in ${result.elapsedMs} ms`
    );
  const clipboardSuffix =
    copiedToClipboard && !/clipboard|copied|transfer[êe]ncia|copiad/i.test(baseSummary)
      ? ` · ${translateNow("ui_plugins.cmd_copied_clipboard", undefined, "Copied to clipboard")}`
      : "";
  const timingSuffix = /\bms\b/i.test(baseSummary) ? "" : ` · ${result.elapsedMs} ms`;

  if (hasOutputText && canTransformText) {
    const targetPane = resolvedInput.targetPane;
    const paneLabel =
      targetPane === "translation"
        ? translateNow("ui_plugins.cmd_pane_translation", undefined, "translation")
        : translateNow("ui_plugins.cmd_pane_source", undefined, "source");
    return {
      ok: true,
      status: "applied",
      pluginId: plugin.id,
      pluginName: localizedName,
      commandId: command.id,
      commandTitle: command.title,
      targetPane,
      appliedText: result.outputText,
      summary: `${command.title}`,
      detail: `${translateNow("ui_plugins.cmd_applied_to", { summary: baseSummary, pane: paneLabel }, `${baseSummary} (applied to ${paneLabel})`)}${clipboardSuffix}${timingSuffix}`,
      elapsedMs: result.elapsedMs,
      copiedToClipboard,
      pluginEmittedToast,
      shouldNavigateToTranslate: true,
    };
  }

  const outputWithheldByPermission = hasOutputText && !canTransformText;
  const withheldNote = outputWithheldByPermission
    ? ` · ${translateNow("ui_plugins.cmd_text_withheld", undefined, 'Text change withheld ("text.transform" permission revoked)')}`
    : "";

  return {
    ok: true,
    status: "completed",
    pluginId: plugin.id,
    pluginName: localizedName,
    commandId: command.id,
    commandTitle: command.title,
    summary: `${command.title}`,
    detail: `${baseSummary}${clipboardSuffix}${withheldNote}${timingSuffix}`,
    elapsedMs: result.elapsedMs,
    copiedToClipboard,
    pluginEmittedToast,
    shouldNavigateToTranslate: false,
    outputWithheldByPermission,
  };
}
