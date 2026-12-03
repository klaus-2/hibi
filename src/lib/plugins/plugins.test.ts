import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64,
  auditPluginSource,
  checkPluginCompatibility,
  computeIntegrityDigest,
  satisfiesSemverRange,
  validatePluginFetchUrl,
  validatePluginManifest,
  verifyPluginPackage,
} from "./pluginCrypto";
import {
  buildCommunityPrSubmissionJson,
  createInstalledPluginRecord,
  inspectPluginBundle,
  runTranslationPipelinePlugins,
} from "./pluginManager";
import { executePluginInSandbox } from "./pluginSandbox";
import type { OfficialPluginRegistry } from "./pluginTypes";

function loadOfficialRegistryFromDisk(): OfficialPluginRegistry {
  const filePath = path.resolve(process.cwd(), "registry/plugins/index.json");
  return JSON.parse(readFileSync(filePath, "utf8")) as OfficialPluginRegistry;
}

test("plugins — SemVer range evaluator & host compatibility gating", () => {
  assert.equal(satisfiesSemverRange("1.2.0", "^1.0.0"), true);
  assert.equal(satisfiesSemverRange("1.2.0", ">=1.0.0 <2.0.0"), true);
  assert.equal(satisfiesSemverRange("1.2.0", "~1.2.0"), true);
  assert.equal(satisfiesSemverRange("1.2.0", "^2.0.0"), false);
  assert.equal(satisfiesSemverRange("1.0.0", ">=1.1.0"), false);

  const ok = checkPluginCompatibility(
    { apiVersion: "^1.0.0", engines: { hibi: ">=1.0.0 <2.0.0" } },
    "1.0.0",
    "1.2.0"
  );
  assert.equal(ok.compatible, true);
  assert.equal(ok.reasons.length, 0);

  const bad = checkPluginCompatibility(
    { apiVersion: "^2.0.0", engines: { hibi: ">=2.0.0" } },
    "1.0.0",
    "1.2.0"
  );
  assert.equal(bad.compatible, false);
  assert.equal(bad.reasons.length, 2);
});

test("plugins — verifies real Ed25519 signatures and SHA-256 digests for all official registry plugins", async () => {
  const registry = loadOfficialRegistryFromDisk();
  assert.equal(registry.publicKeySpkiBase64, OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64);
  assert.ok(registry.plugins.length >= 6);

  for (const entry of registry.plugins) {
    const manifestCheck = validatePluginManifest(entry.manifest);
    assert.equal(manifestCheck.ok, true, `Manifest failed for ${entry.manifest.id}`);

    const verification = await verifyPluginPackage(entry.manifest, entry.code);
    assert.equal(verification.integrityValid, true, `SHA-256 failed for ${entry.manifest.id}`);
    assert.equal(verification.signatureValid, true, `Ed25519 failed for ${entry.manifest.id}`);
    assert.equal(verification.trustTier, "verified");
  }
});

test("plugins — detects code tampering and permission escalation immediately", async () => {
  const registry = loadOfficialRegistryFromDisk();
  const target = registry.plugins[0];

  // Tamper 1 byte in code -> integrity & signature both fail
  const codeTamper = await verifyPluginPackage(target.manifest, target.code + " ");
  assert.equal(codeTamper.integrityValid, false);
  assert.equal(codeTamper.signatureValid, false);
  assert.equal(codeTamper.trustTier, "sideloaded");

  // Escalate permissions while keeping original code & signature -> Ed25519 fails
  const escalated = {
    ...target.manifest,
    permissions: [...target.manifest.permissions, "network.fetch" as const],
  };
  const permTamper = await verifyPluginPackage(escalated, target.code);
  assert.equal(permTamper.integrityValid, true);
  assert.equal(permTamper.signatureValid, false);
  assert.equal(permTamper.trustTier, "sideloaded");
});

test("plugins — static security audit blocks sandbox escapes & SSRF host guard blocks private/http URLs", () => {
  const badEval = auditPluginSource("module.exports.onTransform = () => eval('1+1');");
  assert.equal(badEval.safeToRun, false);
  assert.ok(badEval.findings.some((f) => f.code === "NO_DYNAMIC_EVAL"));

  const badProto = auditPluginSource("Object.setPrototypeOf({}, null);");
  assert.equal(badProto.safeToRun, false);

  const badStorage = auditPluginSource("const s = localStorage.getItem('x');");
  assert.equal(badStorage.safeToRun, false);

  assert.equal(
    validatePluginFetchUrl("https://api.dictionaryapi.dev/api/v2/entries/en/hi", [
      "api.dictionaryapi.dev",
    ]).ok,
    true
  );
  assert.equal(
    validatePluginFetchUrl("http://api.dictionaryapi.dev/test", ["api.dictionaryapi.dev"]).ok,
    false
  );
  assert.equal(
    validatePluginFetchUrl("https://127.0.0.1/admin", ["127.0.0.1"]).ok,
    false
  );
  assert.equal(
    validatePluginFetchUrl("https://169.254.169.254/latest/meta-data", ["169.254.169.254"]).ok,
    false
  );
  assert.equal(
    validatePluginFetchUrl("https://evil.example.com/exfil", ["api.dictionaryapi.dev"]).ok,
    false
  );
});

test("plugins — isolated sandbox runs verified plugins, enforces permissions, Restricted Mode, and hard timeout kill", async () => {
  const registry = loadOfficialRegistryFromDisk();
  const mdEntry = registry.plugins.find((p) => p.manifest.id === "hibi.markdown-preserver");
  const glossaryEntry = registry.plugins.find((p) => p.manifest.id === "hibi.smart-glossary");
  assert.ok(mdEntry && glossaryEntry);

  const mdPlugin = await createInstalledPluginRecord({
    bundle: mdEntry,
    source: "official-store",
    grantedPermissions: [...mdEntry.manifest.permissions],
  });
  assert.equal(mdPlugin.trustTier, "verified");

  // Run verified plugin in sandbox
  const mdRun = await executePluginInSandbox(mdPlugin, {
    action: "transform",
    text: "Run `npm test` with {{token}} now.",
  });
  assert.equal(mdRun.ok, true);
  assert.ok(mdRun.outputText?.includes("[[HIBI_TOK_0]]"));
  assert.ok(mdRun.outputText?.includes("[[HIBI_TOK_1]]"));

  // Run glossary plugin with isolated storage adapter & verify permission revocation blocks storage
  const storageBacking = new Map<string, string>();
  const glossaryPlugin = await createInstalledPluginRecord({
    bundle: glossaryEntry,
    source: "official-store",
    grantedPermissions: [...glossaryEntry.manifest.permissions],
  });
  const glossaryRun = await executePluginInSandbox(
    glossaryPlugin,
    {
      action: "transform",
      text: "Review the pull request before deployment.",
    },
    { storageBackingMap: storageBacking }
  );
  assert.equal(glossaryRun.ok, true);
  assert.ok(glossaryRun.outputText?.includes("Pull Request (PR)"));
  assert.equal(storageBacking.get("hibi:plugin:kv:v1:hibi.smart-glossary:lastReplacements"), "2");

  // Revoking storage.local must block hibi.storage.set inside the plugin
  const revokedGlossary = {
    ...glossaryPlugin,
    grantedPermissions: glossaryPlugin.grantedPermissions.filter((p) => p !== "storage.local"),
  };
  const revokedRun = await executePluginInSandbox(revokedGlossary, {
    action: "transform",
    text: "Review the pull request.",
  });
  assert.equal(revokedRun.ok, false);
  assert.match(revokedRun.error || "", /storage\.local/);

  // Sideloaded unsigned plugin is blocked in Restricted Mode while Verified plugin continues to work
  const sideCode = `module.exports.onTransform = (ctx) => ({ outputText: ctx.text.toUpperCase() });`;
  const sideIntegrity = await computeIntegrityDigest(sideCode);
  const sideBundle = {
    manifest: {
      manifestVersion: "hibi.plugin.manifest/v1" as const,
      id: "community.upper-demo",
      name: "Upper Demo",
      version: "1.0.0",
      apiVersion: "^1.0.0",
      engines: { hibi: ">=1.0.0 <2.0.0" },
      description: "Converte texto em maiúsculas para teste de sideload.",
      author: { name: "Dev" },
      license: "MIT",
      category: "formatting" as const,
      tags: ["test"],
      permissions: ["text.read" as const, "text.transform" as const],
      contributes: { hooks: ["transform" as const] },
      integrity: sideIntegrity,
    },
    code: sideCode,
  };
  const inspected = await inspectPluginBundle(sideBundle);
  assert.equal(inspected.valid, true);
  assert.equal(inspected.verification?.trustTier, "sideloaded");

  const sideRecord = await createInstalledPluginRecord({
    bundle: sideBundle,
    source: "sideload-editor",
    grantedPermissions: ["text.read", "text.transform"],
  });
  const blockedRestricted = await executePluginInSandbox(
    sideRecord,
    { action: "transform", text: "hello" },
    { policy: { restrictedMode: true, executionTimeoutMs: 1500 } }
  );
  assert.equal(blockedRestricted.ok, false);
  assert.match(blockedRestricted.error || "", /Restricted Mode/i);

  const allowedNormal = await executePluginInSandbox(
    sideRecord,
    { action: "transform", text: "hello" },
    { policy: { restrictedMode: false, executionTimeoutMs: 1500 } }
  );
  assert.equal(allowedNormal.ok, true);
  assert.equal(allowedNormal.outputText, "HELLO");

  // Hard timeout kill on infinite loop
  const loopCode = `module.exports.onTransform = () => { while (true) {} };`;
  const loopRecord = await createInstalledPluginRecord({
    bundle: {
      manifest: {
        ...sideBundle.manifest,
        id: "community.loop-kill",
        integrity: await computeIntegrityDigest(loopCode),
      },
      code: loopCode,
    },
    source: "sideload-editor",
    grantedPermissions: ["text.read", "text.transform"],
  });
  const killed = await executePluginInSandbox(
    loopRecord,
    { action: "transform", text: "test" },
    { policy: { restrictedMode: false, executionTimeoutMs: 500 } }
  );
  assert.equal(killed.ok, false);
  assert.equal(killed.timedOut, true);

  // Pipeline runner: preprocess runs preprocess hooks AND automatic transform-only plugins (without double-running dual-hook plugins)
  const pipe = await runTranslationPipelinePlugins("preprocess", [mdPlugin], "Check `code`.", {});
  assert.deepEqual(pipe.appliedIds, ["hibi.markdown-preserver"]);
  assert.ok(pipe.text.includes("[[HIBI_TOK_0]]"));

  const pipeWithAutoTransform = await runTranslationPipelinePlugins(
    "preprocess",
    [mdPlugin, sideRecord],
    "Check `code`.",
    {},
    { policy: { restrictedMode: false, executionTimeoutMs: 1500 } }
  );
  assert.deepEqual(pipeWithAutoTransform.appliedIds, [
    "hibi.markdown-preserver",
    "community.upper-demo",
  ]);
  assert.equal(pipeWithAutoTransform.text, "CHECK [[HIBI_TOK_0]].");

  // Opting out with includeTransform: false skips transform-only plugins
  const pipePreprocessOnly = await runTranslationPipelinePlugins(
    "preprocess",
    [mdPlugin, sideRecord],
    "Check `code`.",
    {},
    { policy: { restrictedMode: false, executionTimeoutMs: 1500 }, includeTransform: false }
  );
  assert.deepEqual(pipePreprocessOnly.appliedIds, ["hibi.markdown-preserver"]);
  assert.equal(pipePreprocessOnly.text, "Check [[HIBI_TOK_0]].");

  const prJson = await buildCommunityPrSubmissionJson(sideBundle);
  const parsedPr = JSON.parse(prJson) as { registryChannel: string; manifest: { integrity: string } };
  assert.equal(parsedPr.registryChannel, "official");
  assert.equal(parsedPr.manifest.integrity, sideIntegrity);

  // Verify generated browser Web Worker bootstrap script parses cleanly without syntax errors
  const vm = await import("node:vm");
  const { buildHardenedWorkerSource } = await import("./pluginSandbox");
  const workerSource = buildHardenedWorkerSource(mdEntry.code);
  assert.doesNotThrow(() => new vm.Script(workerSource, { filename: "hibi-worker-check.js" }));
});
