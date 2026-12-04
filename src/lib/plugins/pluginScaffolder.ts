import JSZip from "jszip";
import {
  ALL_PLUGIN_HOOKS,
  HIBI_PLUGIN_API_VERSION,
  HIBI_PLUGIN_MANIFEST_SCHEMA,
  type PluginCategory,
  type PluginHookName,
  type PluginManifest,
  type PluginPackageBundle,
  type PluginPermission,
} from "./pluginTypes";
import { computeIntegrityDigest } from "./pluginCrypto";

export type PluginScaffoldLanguage = "typescript" | "javascript";

export interface PluginScaffoldOptions {
  id: string;
  name: string;
  description: string;
  authorName: string;
  authorGithub?: string;
  category: PluginCategory;
  hooks: PluginHookName[];
  language: PluginScaffoldLanguage;
  commandTitle?: string;
  includeStorage?: boolean;
  includeToast?: boolean;
  includeClipboard?: boolean;
}

export interface ScaffoldedFile {
  path: string;
  content: string;
  language: "typescript" | "javascript" | "json" | "markdown";
}

export interface ScaffoldedPluginProject {
  pluginId: string;
  folderName: string;
  manifest: PluginManifest;
  bundle: PluginPackageBundle;
  files: ScaffoldedFile[];
  cliCommand: string;
}

export const DEFAULT_PLUGIN_SCAFFOLD_OPTIONS: PluginScaffoldOptions = {
  id: "comunidade.meu-plugin",
  name: "Meu Plugin Hibi",
  description: "Plugin personalizado para transformar texto, voz (TTS) e OCR no sandbox do Hibi.",
  authorName: "Desenvolvedor Hibi",
  authorGithub: "seu-usuario",
  category: "productivity",
  hooks: ["transform", "command", "tts", "ocr"],
  language: "typescript",
  commandTitle: "Executar Meu Plugin",
  includeStorage: false,
  includeToast: true,
  includeClipboard: false,
};

export function sanitizePluginId(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[.-]{2,}/g, "-")
    .replace(/[^a-z0-9]+$/, "")
    .slice(0, 64);

  if (normalized.length >= 3 && /^[a-z0-9][a-z0-9.-]{2,63}$/.test(normalized)) {
    return normalized;
  }
  return "comunidade.meu-plugin";
}

export function normalizeScaffoldHooks(hooks: ReadonlyArray<PluginHookName>): PluginHookName[] {
  const validSet = new Set<PluginHookName>(ALL_PLUGIN_HOOKS);
  const unique = Array.from(new Set(hooks.filter((h) => validSet.has(h))));
  return unique.length > 0 ? unique : ["transform"];
}

/**
 * Automatically derives the exact least-privilege permission set required
 * by the selected hooks and optional capabilities.
 */
export function deriveLeastPrivilegePermissions(opts: PluginScaffoldOptions): PluginPermission[] {
  const hooks = normalizeScaffoldHooks(opts.hooks);
  const perms = new Set<PluginPermission>(["text.read"]);

  for (const hook of hooks) {
    if (hook === "transform") perms.add("text.transform");
    if (hook === "preprocess") perms.add("translation.preprocess");
    if (hook === "postprocess") perms.add("translation.postprocess");
    if (hook === "command") {
      perms.add("command.register");
      perms.add("text.transform");
    }
    if (hook === "tts") perms.add("tts.preprocess");
    if (hook === "ocr") perms.add("ocr.postprocess");
  }

  if (opts.includeStorage) perms.add("storage.local");
  if (opts.includeToast) perms.add("ui.toast");
  if (opts.includeClipboard) perms.add("clipboard.write");

  return Array.from(perms);
}

function buildSampleInputForHooks(hooks: ReadonlyArray<PluginHookName>): string {
  if (hooks.includes("ocr")) {
    return "Texto capturado via OCR-\ncom quebra de linha e sigla API.";
  }
  if (hooks.includes("tts")) {
    return "Leia a API e o SDK do Hibi com pronúncia natural.";
  }
  return "Texto de exemplo para testar o plugin no Sandbox isolado do Hibi.";
}

function buildRuntimeJsSource(opts: PluginScaffoldOptions, hooks: PluginHookName[]): string {
  const sections: string[] = [];
  const toastLine = opts.includeToast
    ? `  await hibi.ui.notify(${JSON.stringify(opts.name.trim() || "Plugin Hibi")}, "Processamento concluído no sandbox.");\n`
    : "";
  const storageLine = opts.includeStorage
    ? `  const prevRuns = Number((await hibi.storage.get("runs")) || "0");\n  await hibi.storage.set("runs", String(prevRuns + 1));\n`
    : "";
  const clipboardLine = opts.includeClipboard
    ? `  await hibi.clipboard.writeText(outputText);\n`
    : "";

  if (hooks.includes("transform")) {
    sections.push(`module.exports.onTransform = async function onTransform(ctx, hibi) {
  const outputText = String(ctx.text || "").replace(/[ \\t]{2,}/g, " ").trim();
${storageLine}${clipboardLine}${toastLine}  hibi.log.info("onTransform executado (API v" + hibi.apiVersion + ").");
  return {
    outputText,
    summary: "Texto normalizado (" + outputText.length + " caracteres)."
  };
};`);
  }

  if (hooks.includes("preprocess")) {
    sections.push(`module.exports.onPreProcess = async function onPreProcess(ctx, hibi) {
  const outputText = String(ctx.text || "").replace(/[ \\t]{2,}/g, " ").trim();
  hibi.log.info("onPreProcess preparado para " + (ctx.sourceLang || "auto") + " -> " + (ctx.targetLang || "auto") + ".");
  return {
    outputText,
    summary: "Texto pré-processado antes da tradução."
  };
};`);
  }

  if (hooks.includes("postprocess")) {
    sections.push(`module.exports.onPostProcess = async function onPostProcess(ctx, hibi) {
  const outputText = String(ctx.text || "").replace(/[ \\t]{2,}/g, " ").trim();
  hibi.log.info("onPostProcess revisou a saída traduzida.");
  return {
    outputText,
    summary: "Tradução revisada no pós-processamento."
  };
};`);
  }

  if (hooks.includes("command")) {
    sections.push(`module.exports.onCommand = async function onCommand(ctx, hibi) {
  const outputText = String(ctx.text || "").replace(/[ \\t]{2,}/g, " ").trim();
${storageLine}${clipboardLine}${toastLine}  hibi.log.info("onCommand acionado: " + (ctx.commandId || "default") + ".");
  return {
    outputText,
    summary: "Comando executado com sucesso no sandbox."
  };
};`);
  }

  if (hooks.includes("tts")) {
    sections.push(`module.exports.onTTS = async function onTTS(ctx, hibi) {
  const outputText = String(ctx.text || "")
    .replace(/\\bAPI\\b/g, "A P I")
    .replace(/\\bSDK\\b/g, "S D K")
    .replace(/\\bOCR\\b/g, "O C R")
    .trim();
  hibi.log.info("onTTS preparou pronúncia (" + ((ctx.tts && ctx.tts.langCode) || "auto") + ").");
  return {
    outputText,
    summary: "Texto adaptado para leitura em voz alta (TTS).",
    ttsOverrides: {
      rate: ctx.tts && typeof ctx.tts.rate === "number" ? ctx.tts.rate : 1.0
    }
  };
};`);
  }

  if (hooks.includes("ocr")) {
    sections.push(`module.exports.onOCR = async function onOCR(ctx, hibi) {
  const outputText = String(ctx.text || "")
    .replace(/-\\r?\\n\\s*/g, "")
    .replace(/[ \\t]{2,}/g, " ")
    .trim();
  hibi.log.info("onOCR limpou texto extraído (" + ((ctx.ocr && ctx.ocr.ocrLangCode) || "auto") + ").");
  return {
    outputText,
    summary: "Quebras de linha e ruídos de OCR removidos."
  };
};`);
  }

  return sections.join("\n\n") + "\n";
}

function buildTypeScriptSource(opts: PluginScaffoldOptions, hooks: PluginHookName[]): string {
  const contextImports: string[] = ["HibiPluginApiV1", "HibiPluginModule", "HibiPluginResult"];
  if (hooks.includes("transform")) contextImports.push("HibiTransformContext");
  if (hooks.includes("preprocess")) contextImports.push("HibiPreProcessContext");
  if (hooks.includes("postprocess")) contextImports.push("HibiPostProcessContext");
  if (hooks.includes("command")) contextImports.push("HibiCommandContext");
  if (hooks.includes("tts")) contextImports.push("HibiTtsContext");
  if (hooks.includes("ocr")) contextImports.push("HibiOcrContext");

  const toastLine = opts.includeToast
    ? `    await hibi.ui.notify(${JSON.stringify(opts.name.trim() || "Plugin Hibi")}, "Processamento concluído no sandbox.");\n`
    : "";
  const storageLine = opts.includeStorage
    ? `    const prevRuns = Number((await hibi.storage.get("runs")) ?? "0");\n    await hibi.storage.set("runs", String(prevRuns + 1));\n`
    : "";
  const clipboardLine = opts.includeClipboard
    ? `    await hibi.clipboard.writeText(outputText);\n`
    : "";

  const methods: string[] = [];

  if (hooks.includes("transform")) {
    methods.push(`  async onTransform(ctx: HibiTransformContext, hibi: HibiPluginApiV1): Promise<HibiPluginResult> {
    const outputText = ctx.text.replace(/[ \\t]{2,}/g, " ").trim();
${storageLine}${clipboardLine}${toastLine}    hibi.log.info(\`onTransform executado (API v\${hibi.apiVersion}).\`);
    return {
      outputText,
      summary: \`Texto normalizado (\${outputText.length} caracteres).\`,
    };
  }`);
  }

  if (hooks.includes("preprocess")) {
    methods.push(`  async onPreProcess(ctx: HibiPreProcessContext, hibi: HibiPluginApiV1): Promise<HibiPluginResult> {
    const outputText = ctx.text.replace(/[ \\t]{2,}/g, " ").trim();
    hibi.log.info(\`onPreProcess: \${ctx.sourceLang ?? "auto"} -> \${ctx.targetLang ?? "auto"}\`);
    return {
      outputText,
      summary: "Texto pré-processado antes da tradução.",
    };
  }`);
  }

  if (hooks.includes("postprocess")) {
    methods.push(`  async onPostProcess(ctx: HibiPostProcessContext, hibi: HibiPluginApiV1): Promise<HibiPluginResult> {
    const outputText = ctx.text.replace(/[ \\t]{2,}/g, " ").trim();
    hibi.log.info("onPostProcess revisou a saída traduzida.");
    return {
      outputText,
      summary: "Tradução revisada no pós-processamento.",
    };
  }`);
  }

  if (hooks.includes("command")) {
    methods.push(`  async onCommand(ctx: HibiCommandContext, hibi: HibiPluginApiV1): Promise<HibiPluginResult> {
    const outputText = ctx.text.replace(/[ \\t]{2,}/g, " ").trim();
${storageLine}${clipboardLine}${toastLine}    hibi.log.info(\`onCommand acionado: \${ctx.commandId ?? "default"}\`);
    return {
      outputText,
      summary: "Comando executado com sucesso no sandbox.",
    };
  }`);
  }

  if (hooks.includes("tts")) {
    methods.push(`  async onTTS(ctx: HibiTtsContext, hibi: HibiPluginApiV1): Promise<HibiPluginResult> {
    const outputText = ctx.text
      .replace(/\\bAPI\\b/g, "A P I")
      .replace(/\\bSDK\\b/g, "S D K")
      .replace(/\\bOCR\\b/g, "O C R")
      .trim();
    hibi.log.info(\`onTTS (\${ctx.tts?.langCode ?? "auto"})\`);
    return {
      outputText,
      summary: "Texto adaptado para leitura em voz alta (TTS).",
      ttsOverrides: {
        rate: ctx.tts?.rate ?? 1.0,
      },
    };
  }`);
  }

  if (hooks.includes("ocr")) {
    methods.push(`  async onOCR(ctx: HibiOcrContext, hibi: HibiPluginApiV1): Promise<HibiPluginResult> {
    const outputText = ctx.text
      .replace(/-\\r?\\n\\s*/g, "")
      .replace(/[ \\t]{2,}/g, " ")
      .trim();
    hibi.log.info(\`onOCR (\${ctx.ocr?.ocrLangCode ?? "auto"})\`);
    return {
      outputText,
      summary: "Quebras de linha e ruídos de OCR removidos.",
    };
  }`);
  }

  return `import type {
  ${contextImports.join(",\n  ")},
} from "../types/hibi-plugin-sdk";

const plugin: HibiPluginModule = {
${methods.join(",\n\n")},
};

export = plugin;
`;
}

function buildJsDocTypedSource(runtimeJs: string): string {
  return `// @ts-check
/**
 * @typedef {import("../types/hibi-plugin-sdk").HibiPluginApiV1} HibiPluginApiV1
 * @typedef {import("../types/hibi-plugin-sdk").HibiPluginContext} HibiPluginContext
 * @typedef {import("../types/hibi-plugin-sdk").HibiPluginResult} HibiPluginResult
 */

${runtimeJs}`;
}

function buildUnitTestSource(pluginId: string, hooks: PluginHookName[]): string {
  const assertions: string[] = [];
  if (hooks.includes("transform")) {
    assertions.push(`  const tr = await plugin.onTransform({ action: "transform", text: "Olá   Hibi" }, mockApi);
  assert.equal(tr.outputText, "Olá Hibi");`);
  }
  if (hooks.includes("preprocess")) {
    assertions.push(`  const pre = await plugin.onPreProcess({ action: "preprocess", text: "Olá   mundo", sourceLang: "pt", targetLang: "en" }, mockApi);
  assert.equal(pre.outputText, "Olá mundo");`);
  }
  if (hooks.includes("postprocess")) {
    assertions.push(`  const post = await plugin.onPostProcess({ action: "postprocess", text: "Hello   world", sourceLang: "pt", targetLang: "en" }, mockApi);
  assert.equal(post.outputText, "Hello world");`);
  }
  if (hooks.includes("command")) {
    assertions.push(`  const cmd = await plugin.onCommand({ action: "command", commandId: "run", text: "Comando   teste" }, mockApi);
  assert.equal(cmd.outputText, "Comando teste");`);
  }
  if (hooks.includes("tts")) {
    assertions.push(`  const tts = await plugin.onTTS({ action: "tts", text: "Use a API", tts: { langCode: "pt-BR", rate: 1 } }, mockApi);
  assert.ok(tts.outputText.includes("A P I"));`);
  }
  if (hooks.includes("ocr")) {
    assertions.push(`  const ocr = await plugin.onOCR({ action: "ocr", text: "pala-\\nvra", ocr: { ocrLangCode: "por" } }, mockApi);
  assert.equal(ocr.outputText, "palavra");`);
  }

  return `import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("${pluginId} — executa ganchos declarados no bundle", async () => {
  const bundlePath = new URL("../${pluginId}.hibi-plugin.json", import.meta.url);
  const bundle = JSON.parse(readFileSync(bundlePath, "utf8"));
  const moduleObj = { exports: {} };
  const ctx = vm.createContext({ module: moduleObj, exports: moduleObj.exports });
  new vm.Script('"use strict";\\n' + bundle.code).runInContext(ctx);
  const plugin = moduleObj.exports;

  const mockApi = {
    apiVersion: "${HIBI_PLUGIN_API_VERSION}",
    plugin: { id: "${pluginId}", version: "1.0.0", trustTier: "sideloaded", grantedPermissions: bundle.manifest.permissions },
    log: { info: () => {}, warn: () => {} },
    ui: { notify: async () => true },
    clipboard: { writeText: async () => true },
    storage: { get: async () => null, set: async () => true, remove: async () => true, keys: async () => [] },
    net: { fetchJson: async () => ({}) },
  };

${assertions.join("\n\n")}
});
`;
}

export function buildScaffoldCliCommand(opts: PluginScaffoldOptions): string {
  const cleanId = sanitizePluginId(opts.id);
  const hooks = normalizeScaffoldHooks(opts.hooks).join(",");
  const lang = opts.language === "typescript" ? "ts" : "js";
  const parts = [
    "npm run plugin:new --",
    `--id ${cleanId}`,
    `--name ${JSON.stringify(opts.name.trim() || "Meu Plugin Hibi")}`,
    `--hooks ${hooks}`,
    `--lang ${lang}`,
  ];
  if (opts.includeStorage) parts.push("--storage");
  if (opts.includeToast) parts.push("--toast");
  if (opts.includeClipboard) parts.push("--clipboard");
  return parts.join(" ");
}

export async function generatePluginScaffold(
  rawOpts: PluginScaffoldOptions,
  sdkTypesSource: string
): Promise<ScaffoldedPluginProject> {
  const pluginId = sanitizePluginId(rawOpts.id);
  const hooks = normalizeScaffoldHooks(rawOpts.hooks);
  const name = rawOpts.name.trim().slice(0, 64) || "Meu Plugin Hibi";
  const description =
    rawOpts.description.trim().slice(0, 280).length >= 8
      ? rawOpts.description.trim().slice(0, 280)
      : "Plugin personalizado para o sandbox seguro do Hibi.";
  const authorName = rawOpts.authorName.trim().length >= 2 ? rawOpts.authorName.trim() : "Comunidade Hibi";
  const authorGithub = rawOpts.authorGithub?.trim() || undefined;

  const opts: PluginScaffoldOptions = {
    ...rawOpts,
    id: pluginId,
    name,
    description,
    authorName,
    authorGithub,
    hooks,
  };

  const permissions = deriveLeastPrivilegePermissions(opts);
  const runtimeJs = buildRuntimeJsSource(opts, hooks);
  const integrity = await computeIntegrityDigest(runtimeJs);
  const sampleInput = buildSampleInputForHooks(hooks);

  const commandId = pluginId.split(".").pop() || "run";
  const manifest: PluginManifest = {
    manifestVersion: HIBI_PLUGIN_MANIFEST_SCHEMA,
    id: pluginId,
    name,
    version: "1.0.0",
    apiVersion: "^1.2.0",
    engines: { hibi: ">=1.0.0 <2.0.0" },
    description,
    author: {
      name: authorName,
      github: authorGithub,
      url: authorGithub ? `https://github.com/${authorGithub}` : undefined,
    },
    license: "MIT",
    category: opts.category,
    tags: Array.from(new Set([opts.category, ...hooks])).slice(0, 6),
    permissions,
    contributes: {
      hooks,
      commands: hooks.includes("command")
        ? [
            {
              id: `run-${commandId}`,
              title: opts.commandTitle?.trim() || name,
              description,
            },
          ]
        : undefined,
    },
    integrity,
  };

  const bundle: PluginPackageBundle = {
    manifest,
    code: runtimeJs,
    sampleInput,
  };

  const folderName = pluginId.replace(/\./g, "-");
  const files: ScaffoldedFile[] = [
    {
      path: "types/hibi-plugin-sdk.d.ts",
      content: sdkTypesSource,
      language: "typescript",
    },
  ];

  if (opts.language === "typescript") {
    files.push(
      {
        path: "src/index.ts",
        content: buildTypeScriptSource(opts, hooks),
        language: "typescript",
      },
      {
        path: "tsconfig.json",
        content:
          JSON.stringify(
            {
              compilerOptions: {
                target: "ES2022",
                module: "CommonJS",
                moduleResolution: "Node",
                strict: true,
                outDir: "dist",
                rootDir: "src",
                esModuleInterop: false,
                skipLibCheck: true,
              },
              include: ["src/**/*.ts", "types/**/*.d.ts"],
            },
            null,
            2
          ) + "\n",
        language: "json",
      }
    );
  } else {
    files.push({
      path: "src/index.js",
      content: buildJsDocTypedSource(runtimeJs),
      language: "javascript",
    });
  }

  files.push(
    {
      path: "manifest.json",
      content: JSON.stringify(manifest, null, 2) + "\n",
      language: "json",
    },
    {
      path: `${pluginId}.hibi-plugin.json`,
      content: JSON.stringify(bundle, null, 2) + "\n",
      language: "json",
    },
    {
      path: "package.json",
      content:
        JSON.stringify(
          {
            name: folderName,
            version: "1.0.0",
            private: true,
            description,
            license: "MIT",
            scripts:
              opts.language === "typescript"
                ? {
                    typecheck: "tsc --noEmit",
                    build: "tsc",
                    test: "node --test test/plugin.test.mjs",
                  }
                : {
                    test: "node --test test/plugin.test.mjs",
                  },
          },
          null,
          2
        ) + "\n",
      language: "json",
    },
    {
      path: "test/plugin.test.mjs",
      content: buildUnitTestSource(pluginId, hooks),
      language: "javascript",
    },
    {
      path: "README.md",
      content: `# ${name} (\`${pluginId}\`)

${description}

## Ganchos habilitados
${hooks.map((h) => `- \`${h}\``).join("\n")}

## Permissões (Menor Privilégio)
${permissions.map((p) => `- \`${p}\``).join("\n")}

## Como testar localmente
1. Execute os testes unitários:
   \`\`\`bash
   npm test
   \`\`\`
2. Arraste \`${pluginId}.hibi-plugin.json\` diretamente para o Hibi (ou importe em **Plugins → Lado a Lado**).
3. Use o **Sandbox Runner** para testar cada gancho isoladamente.
`,
      language: "markdown",
    }
  );

  return {
    pluginId,
    folderName,
    manifest,
    bundle,
    files,
    cliCommand: buildScaffoldCliCommand(opts),
  };
}

export async function exportScaffoldToZipBlob(project: ScaffoldedPluginProject): Promise<Blob> {
  const zip = new JSZip();
  const root = zip.folder(project.folderName);
  if (!root) {
    throw new Error("Não foi possível inicializar o pacote ZIP do projeto.");
  }
  for (const file of project.files) {
    root.file(file.path, file.content);
  }
  return zip.generateAsync({ type: "blob" });
}
