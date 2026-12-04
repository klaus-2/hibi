import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import {
  ALL_PLUGIN_HOOKS,
  type InstalledPluginRecord,
  type PluginHookName,
  type PluginManifest,
} from "./pluginTypes";
import {
  auditPluginSource,
  computeIntegrityDigest,
  validatePluginManifest,
} from "./pluginCrypto";
import { executePluginInSandbox } from "./pluginSandbox";
import {
  DEFAULT_PLUGIN_SECURITY_POLICY,
  inspectPluginBundle,
  runOcrPipelinePlugins,
  runTtsPipelinePlugins,
} from "./pluginManager";
import {
  DEFAULT_PLUGIN_SCAFFOLD_OPTIONS,
  buildScaffoldCliCommand,
  deriveLeastPrivilegePermissions,
  exportScaffoldToZipBlob,
  generatePluginScaffold,
  sanitizePluginId,
} from "./pluginScaffolder";

const SDK_PATH = path.resolve(process.cwd(), "src/lib/plugins/sdk/hibi-plugin-sdk.d.ts");
const TYPES_PATH = path.resolve(process.cwd(), "src/lib/plugins/pluginTypes.ts");
const SDK_SOURCE = fs.readFileSync(SDK_PATH, "utf8");

async function buildInstalledPlugin(
  overrides: Partial<PluginManifest> & { code: string }
): Promise<InstalledPluginRecord> {
  const { code, ...manifestOverrides } = overrides;
  const integrity = await computeIntegrityDigest(code);
  const manifest: PluginManifest = {
    manifestVersion: "hibi.plugin.manifest/v1",
    id: "teste.tts-ocr-plugin",
    name: "TTS & OCR Plugin",
    version: "1.0.0",
    apiVersion: "^1.2.0",
    engines: { hibi: ">=1.0.0 <2.0.0" },
    description: "Plugin de teste para ganchos onTTS e onOCR.",
    author: { name: "Hibi QA" },
    license: "MIT",
    category: "accessibility",
    tags: ["tts", "ocr"],
    permissions: ["text.read", "tts.preprocess", "ocr.postprocess"],
    contributes: {
      hooks: ["tts", "ocr"],
    },
    integrity,
    ...manifestOverrides,
  };

  return {
    id: manifest.id,
    manifest,
    code,
    trustTier: "sideloaded",
    source: "sideload-editor",
    enabled: true,
    installedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    grantedPermissions: [...manifest.permissions],
    settings: {},
    lastVerification: {
      integrityValid: true,
      computedSha256: integrity,
      declaredSha256: integrity,
      signaturePresent: false,
      signatureValid: false,
      keyId: null,
      trustTier: "sideloaded",
      summary: "Teste unitário",
    },
  };
}

test("SDK .d.ts exports complete v1.2.0 types, all 6 hooks, and is directly imported by pluginTypes.ts", () => {
  const requiredSymbols = [
    "HibiPermission",
    "HibiPluginHookName",
    "HibiPluginManifest",
    "HibiPluginPackageBundle",
    "HibiTtsMetadata",
    "HibiTtsOverrides",
    "HibiOcrMetadata",
    "HibiTransformContext",
    "HibiPreProcessContext",
    "HibiPostProcessContext",
    "HibiCommandContext",
    "HibiTtsContext",
    "HibiOcrContext",
    "HibiPluginApiV1",
    "HibiPluginModule",
    "onTransform",
    "onPreProcess",
    "onPostProcess",
    "onCommand",
    "onTTS",
    "onOCR",
    "tts.preprocess",
    "ocr.postprocess",
  ];

  for (const symbol of requiredSymbols) {
    assert.ok(SDK_SOURCE.includes(symbol), `Expected SDK .d.ts to define "${symbol}"`);
  }

  const pluginTypesSource = fs.readFileSync(TYPES_PATH, "utf8");
  assert.ok(
    pluginTypesSource.includes('from "./sdk/hibi-plugin-sdk"'),
    "pluginTypes.ts must directly import from ./sdk/hibi-plugin-sdk"
  );
  assert.deepEqual(ALL_PLUGIN_HOOKS, [
    "transform",
    "preprocess",
    "postprocess",
    "command",
    "tts",
    "ocr",
  ]);
});

test("SDK .d.ts, plugin docs, and permission metadata accurately document automatic + on-demand onTransform execution", async () => {
  const { PLUGIN_PERMISSIONS_CATALOG } = await import("./pluginTypes");
  const apiRefPath = path.resolve(process.cwd(), "docs/plugins/API_REFERENCE.md");
  const secPath = path.resolve(process.cwd(), "docs/plugins/SECURITY_AND_PERMISSIONS.md");
  const startPath = path.resolve(process.cwd(), "docs/plugins/GETTING_STARTED.md");

  const apiRef = fs.readFileSync(apiRefPath, "utf8");
  const secDoc = fs.readFileSync(secPath, "utf8");
  const startDoc = fs.readFileSync(startPath, "utf8");

  // 1. SDK .d.ts must document both automatic pre-process execution and on-demand invocation
  const sdkOnTransformBlock = SDK_SOURCE.slice(
    Math.max(0, SDK_SOURCE.indexOf("onTransform?:") - 500),
    SDK_SOURCE.indexOf("onTransform?:") + 60
  );
  assert.match(sdkOnTransformBlock, /automatically/i);
  assert.match(sdkOnTransformBlock, /onPreProcess/);
  assert.match(sdkOnTransformBlock, /on demand/i);
  assert.doesNotMatch(
    sdkOnTransformBlock,
    /\/\*\*\s*Invoked on demand from Translator Plugins menu/
  );

  // 2. API_REFERENCE.md must not describe onTransform as manual-only
  assert.doesNotMatch(
    apiRef,
    /onTransform\(ctx,\s*hibi\)[^.\n]*manual-only/i
  );
  assert.match(apiRef, /onTransform\(ctx,\s*hibi\)[^\n]*automatically/i);
  assert.match(apiRef, /onTransform\(ctx,\s*hibi\)[^\n]*on demand/i);
  assert.match(apiRef, /onPreProcess/);

  // 3. SECURITY_AND_PERMISSIONS.md & GETTING_STARTED.md must reflect automatic + on-demand behavior
  assert.match(secDoc, /`text\.transform`[^\n]*automatically[^\n]*on demand/i);
  assert.match(startDoc, /`onTransform`[^\n]*automatically/i);

  // 4. Permission catalog shown in approval modal must also reflect automatic execution
  assert.match(
    PLUGIN_PERMISSIONS_CATALOG["text.transform"].description,
    /automaticamente/i
  );
});

test("onTTS executes in sandbox, clamps ttsOverrides safely, and enforces tts.preprocess permission", async () => {
  const code = `
    module.exports.onTTS = function onTTS(ctx, hibi) {
      hibi.log.info("lang=" + (ctx.tts && ctx.tts.langCode));
      return {
        outputText: String(ctx.text || "").replace(/\\bAPI\\b/g, "A P I"),
        summary: "TTS preparado",
        ttsOverrides: {
          rate: 99,
          pitch: 0.05,
          volume: -3
        }
      };
    };
  `;

  const plugin = await buildInstalledPlugin({ code });
  const policy = { ...DEFAULT_PLUGIN_SECURITY_POLICY, restrictedMode: false };

  const res = await runTtsPipelinePlugins(
    [plugin],
    "Consulte a API agora.",
    { langCode: "pt-BR", rate: 1, pitch: 1, volume: 1, slot: "source" },
    { policy }
  );

  assert.equal(res.text, "Consulte a A P I agora.");
  assert.equal(res.rate, 2.0, "rate must be clamped to max 2.0");
  assert.equal(res.pitch, 0.5, "pitch must be clamped to min 0.5");
  assert.equal(res.volume, 0.0, "volume must be clamped to min 0.0");
  assert.deepEqual(res.appliedIds, [plugin.id]);
  assert.equal(res.errors.length, 0);

  // Revoking tts.preprocess must block sandbox execution
  const revoked: InstalledPluginRecord = {
    ...plugin,
    grantedPermissions: ["text.read"],
  };
  const blocked = await executePluginInSandbox(
    revoked,
    {
      action: "tts",
      text: "API",
      tts: { langCode: "pt-BR", rate: 1, pitch: 1, volume: 1 },
    },
    { policy }
  );
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? "", /tts\.preprocess/);
});

test("onOCR executes in sandbox, cleans hyphenated breaks, and enforces ocr.postprocess permission", async () => {
  const code = `
    module.exports.onOCR = function onOCR(ctx, hibi) {
      hibi.log.info("provider=" + (ctx.ocr && ctx.ocr.providerId));
      return {
        outputText: String(ctx.text || "").replace(/-\\r?\\n\\s*/g, "").trim(),
        summary: "OCR limpo"
      };
    };
  `;

  const plugin = await buildInstalledPlugin({ code });
  const policy = { ...DEFAULT_PLUGIN_SECURITY_POLICY, restrictedMode: false };

  const pipelineRes = await runOcrPipelinePlugins(
    [plugin],
    "Processa-\nmento rápido",
    { ocrLangCode: "por", providerId: "native", lineCount: 2, sourceKind: "screen" },
    { policy }
  );

  assert.equal(pipelineRes.text, "Processamento rápido");
  assert.deepEqual(pipelineRes.appliedIds, [plugin.id]);
  assert.equal(pipelineRes.errors.length, 0);

  // Revoking ocr.postprocess must block execution
  const revoked: InstalledPluginRecord = {
    ...plugin,
    grantedPermissions: ["text.read"],
  };
  const blocked = await executePluginInSandbox(
    revoked,
    {
      action: "ocr",
      text: "Processa-\nmento",
      ocr: { ocrLangCode: "por", sourceKind: "upload" },
    },
    { policy }
  );
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? "", /ocr\.postprocess/);
});

test("pluginScaffolder sanitizes IDs, derives least-privilege permissions, and builds valid CLI commands", () => {
  assert.equal(sanitizePluginId("  Meu Autor / Plugin!! "), "meu-autor-plugin");
  assert.equal(sanitizePluginId("a"), "comunidade.meu-plugin");

  const perms = deriveLeastPrivilegePermissions({
    ...DEFAULT_PLUGIN_SCAFFOLD_OPTIONS,
    hooks: ["tts", "ocr"],
    includeToast: false,
    includeStorage: true,
    includeClipboard: false,
  });
  assert.deepEqual(perms.sort(), ["ocr.postprocess", "storage.local", "text.read", "tts.preprocess"]);

  const cli = buildScaffoldCliCommand({
    ...DEFAULT_PLUGIN_SCAFFOLD_OPTIONS,
    id: "equipe.limpa-ocr",
    hooks: ["tts", "ocr"],
    language: "javascript",
    includeToast: false,
    includeClipboard: true,
  });
  assert.ok(cli.includes("--id equipe.limpa-ocr"));
  assert.ok(cli.includes("--hooks tts,ocr"));
  assert.ok(cli.includes("--lang js"));
  assert.ok(cli.includes("--clipboard"));
});

test("generatePluginScaffold (TypeScript, all 6 hooks) passes validation, audit, inspection, and executes every hook in sandbox", async () => {
  const allHooks: PluginHookName[] = [
    "transform",
    "preprocess",
    "postprocess",
    "command",
    "tts",
    "ocr",
  ];
  const project = await generatePluginScaffold(
    {
      ...DEFAULT_PLUGIN_SCAFFOLD_OPTIONS,
      id: "comunidade.suite-completa",
      name: "Suite Completa Hibi",
      hooks: allHooks,
      language: "typescript",
      includeStorage: true,
      includeToast: true,
      includeClipboard: true,
    },
    SDK_SOURCE
  );

  const paths = project.files.map((f) => f.path);
  assert.ok(paths.includes("types/hibi-plugin-sdk.d.ts"));
  assert.ok(paths.includes("src/index.ts"));
  assert.ok(paths.includes("tsconfig.json"));
  assert.ok(paths.includes("manifest.json"));
  assert.ok(paths.includes("comunidade.suite-completa.hibi-plugin.json"));
  assert.ok(paths.includes("package.json"));
  assert.ok(paths.includes("test/plugin.test.mjs"));
  assert.ok(paths.includes("README.md"));

  const tsEntry = project.files.find((f) => f.path === "src/index.ts");
  assert.ok(tsEntry?.content.includes("onTTS"));
  assert.ok(tsEntry?.content.includes("onOCR"));
  assert.ok(tsEntry?.content.includes("HibiPluginModule"));

  // Must pass manifest validation, static security audit, and full bundle inspection
  const manifestRes = validatePluginManifest(project.manifest);
  assert.equal(
    manifestRes.ok,
    true,
    `Manifest errors: ${manifestRes.ok ? "" : manifestRes.errors.join("; ")}`
  );

  const auditRes = auditPluginSource(project.bundle.code);
  assert.equal(auditRes.safeToRun, true);

  const inspection = await inspectPluginBundle(project.bundle);
  assert.equal(inspection.valid, true);

  // Execute all 6 hooks inside the real sandbox
  const installed: InstalledPluginRecord = {
    id: project.manifest.id,
    manifest: project.manifest,
    code: project.bundle.code,
    trustTier: "sideloaded",
    source: "sideload-editor",
    enabled: true,
    installedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    grantedPermissions: [...project.manifest.permissions],
    settings: {},
    lastVerification: {
      integrityValid: true,
      computedSha256: project.manifest.integrity,
      declaredSha256: project.manifest.integrity,
      signaturePresent: false,
      signatureValid: false,
      keyId: null,
      trustTier: "sideloaded",
      summary: "Scaffolder test",
    },
  };
  const policy = { ...DEFAULT_PLUGIN_SECURITY_POLICY, restrictedMode: false };

  for (const hook of allHooks) {
    const res = await executePluginInSandbox(
      installed,
      {
        action: hook,
        commandId: hook === "command" ? project.manifest.contributes?.commands?.[0]?.id : undefined,
        text: hook === "ocr" ? "Texto-\nquebrado" : "Teste API e SDK   aqui",
        sourceLang: "pt",
        targetLang: "en",
        tts: hook === "tts" ? { langCode: "pt-BR", rate: 1, pitch: 1, volume: 1 } : undefined,
        ocr: hook === "ocr" ? { ocrLangCode: "por", sourceKind: "sample" } : undefined,
      },
      { policy }
    );
    assert.equal(res.ok, true, `Hook "${hook}" failed: ${res.error ?? "unknown error"}`);
    assert.ok(
      typeof res.outputText === "string" && res.outputText.length > 0,
      `Hook "${hook}" should return non-empty outputText`
    );
    if (hook === "tts") {
      assert.ok(res.outputText?.includes("A P I"), "Generated onTTS should expand API");
      assert.ok(res.ttsOverrides && typeof res.ttsOverrides.rate === "number");
    }
    if (hook === "ocr") {
      assert.equal(res.outputText, "Textoquebrado", "Generated onOCR should remove hyphenated break");
    }
  }
});

test("generatePluginScaffold (JavaScript) and exportScaffoldToZipBlob create a valid JSZip archive", async () => {
  const project = await generatePluginScaffold(
    {
      ...DEFAULT_PLUGIN_SCAFFOLD_OPTIONS,
      id: "comunidade.js-starter",
      language: "javascript",
      hooks: ["transform", "tts"],
    },
    SDK_SOURCE
  );

  const jsFile = project.files.find((f) => f.path === "src/index.js");
  assert.ok(jsFile, "JavaScript scaffold must include src/index.js");
  assert.ok(jsFile.content.includes("@typedef"), "JS starter should include JSDoc SDK reference");
  assert.ok(!project.files.some((f) => f.path === "tsconfig.json"));

  const blob = await exportScaffoldToZipBlob(project);
  const arrayBuffer = await blob.arrayBuffer();
  const loadedZip = await JSZip.loadAsync(arrayBuffer);

  const zippedPaths = Object.keys(loadedZip.files).filter((p) => !loadedZip.files[p].dir);
  assert.equal(zippedPaths.length, project.files.length);
  assert.ok(zippedPaths.includes(`${project.folderName}/types/hibi-plugin-sdk.d.ts`));
  assert.ok(zippedPaths.includes(`${project.folderName}/src/index.js`));
});
