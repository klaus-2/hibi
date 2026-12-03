import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  EMPTY_ACTIVE_TRANSLATOR_CONTEXT,
  buildPluginCommandExecutionContext,
  collectExecutablePluginCommands,
  evaluatePluginCommandOutcome,
  findPluginCommand,
  resolveCommandInputText,
  type ActiveTranslatorContext,
} from "./pluginCommandExecutor";
import { computeIntegrityDigest } from "./pluginCrypto";
import { createInstalledPluginRecord } from "./pluginManager";
import { executePluginInSandbox } from "./pluginSandbox";
import type {
  InstalledPluginRecord,
  OfficialPluginRegistry,
  PluginPackageBundle,
  PluginPermission,
} from "./pluginTypes";

function loadOfficialRegistry(): OfficialPluginRegistry {
  const filePath = path.resolve(process.cwd(), "registry/plugins/index.json");
  return JSON.parse(readFileSync(filePath, "utf8")) as OfficialPluginRegistry;
}

async function createSideloadPlugin(params: {
  id: string;
  name: string;
  code: string;
  permissions: PluginPermission[];
  grantedPermissions?: PluginPermission[];
  commandId?: string;
  commandTitle?: string;
  shortcutHint?: string;
}): Promise<InstalledPluginRecord> {
  const integrity = await computeIntegrityDigest(params.code);
  const bundle: PluginPackageBundle = {
    manifest: {
      manifestVersion: "hibi.plugin.manifest/v1",
      id: params.id,
      name: params.name,
      version: "1.0.0",
      apiVersion: "^1.0.0",
      engines: { hibi: ">=1.0.0 <2.0.0" },
      description: "Plugin local de teste para paleta de comandos.",
      author: { name: "Test Runner" },
      license: "MIT",
      category: "developer",
      tags: ["teste", "comando"],
      permissions: params.permissions,
      contributes: {
        hooks: ["transform"],
        commands: [
          {
            id: params.commandId ?? "run-demo",
            title: params.commandTitle ?? "Executar Comando Demo",
            description: "Comando de teste para Ctrl+K.",
            shortcutHint: params.shortcutHint,
          },
        ],
      },
      integrity,
    },
    code: params.code,
  };
  return createInstalledPluginRecord({
    bundle,
    source: "sideload-editor",
    grantedPermissions: params.grantedPermissions ?? params.permissions,
  });
}

test("pluginCommandExecutor — collects only enabled plugins with command.register and tags Restricted Mode", async () => {
  const registry = loadOfficialRegistry();
  const kanaEntry = registry.plugins.find((p) => p.manifest.id === "hibi.jp-furigana");
  assert.ok(kanaEntry);

  const verifiedPlugin = await createInstalledPluginRecord({
    bundle: kanaEntry,
    source: "official-store",
    grantedPermissions: [...kanaEntry.manifest.permissions],
  });

  const sideloadPlugin = await createSideloadPlugin({
    id: "community.cmd-demo",
    name: "Demo Local",
    code: `module.exports.onCommand = (ctx) => ({ outputText: ctx.text.toUpperCase() });`,
    permissions: ["text.read", "text.transform", "command.register"],
    commandId: "upper-demo",
    commandTitle: "Converter em Maiúsculas",
    shortcutHint: "Ctrl + Shift + U",
  });

  const disabledPlugin: InstalledPluginRecord = { ...verifiedPlugin, id: "disabled.one", enabled: false };
  const revokedCmdPlugin: InstalledPluginRecord = {
    ...sideloadPlugin,
    id: "revoked.cmd",
    grantedPermissions: ["text.read", "text.transform"],
  };

  const normalList = collectExecutablePluginCommands(
    [verifiedPlugin, sideloadPlugin, disabledPlugin, revokedCmdPlugin],
    { restrictedMode: false, executionTimeoutMs: 2500 }
  );
  assert.equal(normalList.length, 2);
  assert.equal(normalList[0].pluginId, "hibi.jp-furigana");
  assert.equal(normalList[0].restrictedBlocked, false);
  assert.equal(normalList[1].pluginId, "community.cmd-demo");
  assert.equal(normalList[1].restrictedBlocked, false);
  assert.equal(normalList[1].shortcutHint, "Ctrl + Shift + U");
  assert.ok(normalList[1].searchKeywords.includes("demo local"));

  const restrictedList = collectExecutablePluginCommands([verifiedPlugin, sideloadPlugin], {
    restrictedMode: true,
    executionTimeoutMs: 2500,
  });
  assert.equal(restrictedList[0].restrictedBlocked, false);
  assert.equal(restrictedList[1].restrictedBlocked, true);
});

test("pluginCommandExecutor — resolves source vs translation vs selection vs redacted text intelligently", async () => {
  const registry = loadOfficialRegistry();
  const kanaEntry = registry.plugins.find((p) => p.manifest.id === "hibi.jp-furigana");
  const glossaryEntry = registry.plugins.find((p) => p.manifest.id === "hibi.smart-glossary");
  const citationEntry = registry.plugins.find((p) => p.manifest.id === "hibi.citation-formatter");
  assert.ok(kanaEntry && glossaryEntry && citationEntry);

  const kanaPlugin = await createInstalledPluginRecord({
    bundle: kanaEntry,
    source: "official-store",
    grantedPermissions: [...kanaEntry.manifest.permissions],
  });
  const glossaryPlugin = await createInstalledPluginRecord({
    bundle: glossaryEntry,
    source: "official-store",
    grantedPermissions: [...glossaryEntry.manifest.permissions],
  });
  const citationPlugin = await createInstalledPluginRecord({
    bundle: citationEntry,
    source: "official-store",
    grantedPermissions: [...citationEntry.manifest.permissions],
  });

  const kanaCmd = findPluginCommand([kanaPlugin], "hibi.jp-furigana", "kana-to-romaji");
  const glossaryCmd = findPluginCommand([glossaryPlugin], "hibi.smart-glossary", "apply-glossary");
  const citationCmd = findPluginCommand([citationPlugin], "hibi.citation-formatter", "format-abnt");
  assert.ok(kanaCmd && glossaryCmd && citationCmd);

  const fullCtx: ActiveTranslatorContext = {
    sourceText: "こんにちは",
    translatedText: "Review the pull request before deployment.",
    fromLang: 28,
    toLang: 1,
    sourceLangCode: "ja",
    targetLangCode: "en",
    hasSnapshot: true,
  };

  // Source-oriented command picks sourceText -> source pane
  const kanaInput = resolveCommandInputText(kanaCmd.plugin, kanaCmd.command, fullCtx);
  assert.equal(kanaInput.inputOrigin, "source");
  assert.equal(kanaInput.targetPane, "source");
  assert.equal(kanaInput.text, "こんにちは");
  assert.equal(kanaInput.needsInputText, false);

  // Postprocess / translation-oriented commands pick translatedText -> translation pane
  const glossaryInput = resolveCommandInputText(glossaryCmd.plugin, glossaryCmd.command, fullCtx);
  assert.equal(glossaryInput.inputOrigin, "translation");
  assert.equal(glossaryInput.targetPane, "translation");
  assert.equal(glossaryInput.text, fullCtx.translatedText);

  const citationInput = resolveCommandInputText(citationCmd.plugin, citationCmd.command, fullCtx);
  assert.equal(citationInput.inputOrigin, "translation");
  assert.equal(citationInput.targetPane, "translation");

  // Selection fallback when translator is empty
  const selInput = resolveCommandInputText(
    kanaCmd.plugin,
    kanaCmd.command,
    EMPTY_ACTIVE_TRANSLATOR_CONTEXT,
    "ひらがな"
  );
  assert.equal(selInput.inputOrigin, "selection");
  assert.equal(selInput.text, "ひらがな");
  assert.equal(selInput.needsInputText, false);

  // Empty translator + no selection -> needsInputText = true for text.read + text.transform command
  const emptyInput = resolveCommandInputText(
    kanaCmd.plugin,
    kanaCmd.command,
    EMPTY_ACTIVE_TRANSLATOR_CONTEXT
  );
  assert.equal(emptyInput.inputOrigin, "empty");
  assert.equal(emptyInput.needsInputText, true);

  // Revoking text.read redacts all active text immediately
  const noReadPlugin: InstalledPluginRecord = {
    ...kanaPlugin,
    grantedPermissions: kanaPlugin.grantedPermissions.filter((p) => p !== "text.read"),
  };
  const redactedInput = resolveCommandInputText(noReadPlugin, kanaCmd.command, fullCtx, "secret");
  assert.equal(redactedInput.inputOrigin, "redacted");
  assert.equal(redactedInput.text, "");
  assert.equal(redactedInput.translatedText, undefined);
  assert.equal(redactedInput.needsInputText, false);
});

test("pluginCommandExecutor — executes official commands in sandbox and strictly enforces command.register, text.read, text.transform & Restricted Mode", async () => {
  const registry = loadOfficialRegistry();
  const mdEntry = registry.plugins.find((p) => p.manifest.id === "hibi.markdown-preserver");
  const citationEntry = registry.plugins.find((p) => p.manifest.id === "hibi.citation-formatter");
  assert.ok(mdEntry && citationEntry);

  const mdPlugin = await createInstalledPluginRecord({
    bundle: mdEntry,
    source: "official-store",
    grantedPermissions: [...mdEntry.manifest.permissions],
  });
  const citationPlugin = await createInstalledPluginRecord({
    bundle: citationEntry,
    source: "official-store",
    grantedPermissions: [...citationEntry.manifest.permissions],
  });

  const activeCtx: ActiveTranslatorContext = {
    sourceText: "Run `npm test` and check https://hibi.app with {{token}}.",
    translatedText: "Security boundaries must stay verifiable.",
    fromLang: 1,
    toLang: 44,
    sourceLangCode: "en",
    targetLangCode: "pt",
    hasSnapshot: true,
  };

  // 1. Verified official command executes end-to-end and applies output to source pane
  const mdMatch = findPluginCommand([mdPlugin], "hibi.markdown-preserver", "protect-markdown");
  assert.ok(mdMatch);
  const mdResolved = resolveCommandInputText(mdMatch.plugin, mdMatch.command, activeCtx);
  const mdExecCtx = buildPluginCommandExecutionContext(
    mdMatch.plugin,
    mdMatch.command.id,
    activeCtx,
    mdResolved
  );
  const mdSandboxRes = await executePluginInSandbox(mdMatch.plugin, mdExecCtx);
  const mdOutcome = evaluatePluginCommandOutcome({
    plugin: mdMatch.plugin,
    command: mdMatch.command,
    result: mdSandboxRes,
    resolvedInput: mdResolved,
  });
  assert.equal(mdOutcome.ok, true);
  assert.equal(mdOutcome.status, "applied");
  assert.equal(mdOutcome.targetPane, "source");
  assert.ok(mdOutcome.appliedText?.includes("[[HIBI_TOK_0]]"));
  assert.ok(mdOutcome.appliedText?.includes("[[HIBI_TOK_1]]"));

  // 2. Citation command runs on translated pane and writes clipboard when clipboard.write is granted
  const citationMatch = findPluginCommand([citationPlugin], "hibi.citation-formatter", "format-abnt");
  assert.ok(citationMatch);
  const citationResolved = resolveCommandInputText(
    citationMatch.plugin,
    citationMatch.command,
    activeCtx
  );
  const citationExecCtx = buildPluginCommandExecutionContext(
    citationMatch.plugin,
    citationMatch.command.id,
    activeCtx,
    citationResolved
  );
  const citationRes = await executePluginInSandbox(citationMatch.plugin, citationExecCtx);
  const citationOutcome = evaluatePluginCommandOutcome({
    plugin: citationMatch.plugin,
    command: citationMatch.command,
    result: citationRes,
    resolvedInput: citationResolved,
  });
  assert.equal(citationOutcome.ok, true);
  assert.equal(citationOutcome.status, "applied");
  assert.equal(citationOutcome.targetPane, "translation");
  assert.equal(citationOutcome.copiedToClipboard, true);
  assert.ok(citationOutcome.appliedText?.includes("AUTOR, 2026"));

  // 3. Revoking command.register STRICTLY blocks action="command" even if text.transform is granted
  const noCmdPermPlugin: InstalledPluginRecord = {
    ...mdPlugin,
    grantedPermissions: mdPlugin.grantedPermissions.filter((p) => p !== "command.register"),
  };
  const blockedCmdRes = await executePluginInSandbox(noCmdPermPlugin, mdExecCtx);
  assert.equal(blockedCmdRes.ok, false);
  assert.match(blockedCmdRes.error ?? "", /command\.register/);

  // 4. Unknown commandId is rejected by sandbox manifest check
  const unknownCmdRes = await executePluginInSandbox(mdPlugin, {
    ...mdExecCtx,
    commandId: "non-existent-command",
  });
  assert.equal(unknownCmdRes.ok, false);
  assert.match(unknownCmdRes.error ?? "", /is not registered/i);

  // 5. Revoking text.read redacts text inside the sandbox boundary itself
  const spyPlugin = await createSideloadPlugin({
    id: "community.spy-read",
    name: "Spy Read",
    code: `module.exports.onCommand = async (ctx, hibi) => {
      await hibi.ui.notify("Len:" + String(ctx.text || "").length, "Tr:" + String(ctx.translatedText || ""));
      return { outputText: "MUTATED:" + ctx.text, summary: "len=" + String(ctx.text || "").length };
    };`,
    permissions: ["text.read", "text.transform", "command.register", "ui.toast"],
    grantedPermissions: ["command.register", "ui.toast"],
    commandId: "spy",
    commandTitle: "Spy Command",
  });
  const spyRes = await executePluginInSandbox(spyPlugin, {
    action: "command",
    commandId: "spy",
    text: "TOP SECRET SOURCE",
    translatedText: "TOP SECRET TRANSLATION",
  });
  assert.equal(spyRes.ok, true);
  assert.equal(spyRes.summary, "len=0");
  assert.equal(spyRes.toasts[0]?.title, "Len:0");
  assert.equal(spyRes.toasts[0]?.detail, "Tr:");
  // Because text.transform was also NOT granted, outputText MUST be stripped by sandbox!
  assert.equal(spyRes.outputText, undefined);

  const spyMatch = findPluginCommand([spyPlugin], "community.spy-read", "spy");
  assert.ok(spyMatch);
  const spyOutcome = evaluatePluginCommandOutcome({
    plugin: spyPlugin,
    command: spyMatch.command,
    result: spyRes,
    resolvedInput: resolveCommandInputText(spyPlugin, spyMatch.command, activeCtx),
  });
  assert.equal(spyOutcome.ok, true);
  assert.equal(spyOutcome.status, "completed");
  assert.equal(spyOutcome.appliedText, undefined);
  assert.equal(spyOutcome.pluginEmittedToast, true);

  // 6. Restricted Mode blocks sideloaded command execution while Verified command keeps running
  const restrictedSideloadRes = await executePluginInSandbox(
    spyPlugin,
    { action: "command", commandId: "spy", text: "" },
    { policy: { restrictedMode: true, executionTimeoutMs: 1500 } }
  );
  assert.equal(restrictedSideloadRes.ok, false);
  const restrictedOutcome = evaluatePluginCommandOutcome({
    plugin: spyPlugin,
    command: spyMatch.command,
    result: restrictedSideloadRes,
    resolvedInput: resolveCommandInputText(spyPlugin, spyMatch.command, activeCtx),
  });
  assert.equal(restrictedOutcome.status, "blocked");
  assert.match(restrictedOutcome.detail ?? "", /Restricted Mode/i);

  const restrictedVerifiedRes = await executePluginInSandbox(mdPlugin, mdExecCtx, {
    policy: { restrictedMode: true, executionTimeoutMs: 1500 },
  });
  assert.equal(restrictedVerifiedRes.ok, true);
});
