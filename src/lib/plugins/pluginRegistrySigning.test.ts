import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import * as registrySigner from "../../../scripts/sign-plugin-registry.mjs";
import {
  buildCanonicalSignaturePayload,
  OFFICIAL_REGISTRY_KEY_ID,
  OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64,
  verifyPluginPackage,
} from "./pluginCrypto";
import type { PluginManifest } from "./pluginTypes";

const ROOT = process.cwd();
const SIGNER_SCRIPT = path.join(ROOT, "scripts/sign-plugin-registry.mjs");
const VALIDATOR_SCRIPT = path.join(ROOT, "scripts/validate-plugin-registry.mjs");

interface TestRegistryFixture {
  schemaVersion: "hibi.registry/v1";
  registryId: string;
  keyId: string;
  publicKeySpkiBase64: string;
  updatedAt: string;
  plugins: registrySigner.RegistryPluginEntry[];
}

function makePluginEntry(overrides: {
  id: string;
  name?: string;
  version?: string;
  code?: string;
  permissions?: string[];
  allowedHosts?: string[];
  updatedAt?: string;
}): registrySigner.RegistryPluginEntry {
  const code =
    overrides.code ??
    `module.exports = { activate() {}, hooks: { onPreTranslate: (text) => text.trim() } };`;
  return {
    registryChannel: "official",
    addedInVersion: "1.1.0",
    updatedAt: overrides.updatedAt ?? "2026-11-01T00:00:00.000Z",
    sampleInput: "hello world",
    manifest: {
      manifestVersion: "hibi.plugin.manifest/v1",
      id: overrides.id,
      name: overrides.name ?? `Test Plugin ${overrides.id}`,
      version: overrides.version ?? "1.0.0",
      apiVersion: "^1.0.0",
      engines: { hibi: ">=1.0.0 <2.0.0" },
      description: "Test plugin for validating automated Ed25519 registry signing.",
      author: { name: "Hibi QA", github: "hibi-app", url: "https://hibi.app" },
      license: "MIT",
      category: "productivity",
      tags: ["test", "signing"],
      permissions: overrides.permissions ?? ["text.read", "translation.preprocess"],
      ...(overrides.allowedHosts !== undefined ? { allowedHosts: overrides.allowedHosts } : {}),
      integrity: registrySigner.computePluginIntegrity(code),
    },
    code,
  };
}

function withTempDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hibi-plugin-sign-test-"));
  const cleanup = () => {
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(cleanup);
}

describe("Official Plugin Registry Ed25519 Signing Pipeline", () => {
  it("generates Ed25519 keys, passes preflight (PEM, Base64 PEM, passphrase), signs, and cross-verifies via Node + Web Crypto", async () => {
    await withTempDir(async (tmpDir) => {
      const passphrase = "ephemeral-test-passphrase-2026";
      const keys = registrySigner.generatePluginRegistryKeypair({
        outDir: path.join(tmpDir, "keys"),
        passphrase,
      });

      const privatePem = fs.readFileSync(keys.privateKeyPath, "utf8");
      const publicPem = fs.readFileSync(keys.publicKeyPath, "utf8");
      const privatePemB64 = Buffer.from(privatePem, "utf8").toString("base64");

      // Private key must be restricted on POSIX systems (0600)
      if (process.platform !== "win32") {
        const mode = fs.statSync(keys.privateKeyPath).mode & 0o777;
        assert.equal(mode, 0o600);
      }

      // Preflight accepts both raw PEM and Base64-encoded PEM
      const preflightRaw = registrySigner.runRegistryPreflightCheck({
        privateKeyRaw: privatePem,
        passphrase,
        expectedPublicKeyRaw: publicPem,
        keyId: "hibi-test-ed25519-2026",
        indexPublicKeySpkiB64: keys.spkiBase64,
        pinnedCodePublicKeySpkiB64: keys.spkiBase64,
        pinnedCodeKeyId: "hibi-test-ed25519-2026",
      });
      assert.equal(preflightRaw.ok, true);
      assert.equal(preflightRaw.spkiBase64, keys.spkiBase64);

      const preflightB64 = registrySigner.runRegistryPreflightCheck({
        privateKeyRaw: privatePemB64,
        passphrase,
        expectedPublicKeyRaw: publicPem,
        keyId: "hibi-test-ed25519-2026",
      });
      assert.equal(preflightB64.fingerprint, keys.fingerprint);

      const registryPath = path.join(tmpDir, "index.json");
      const fixture: TestRegistryFixture = {
        schemaVersion: "hibi.registry/v1",
        registryId: "hibi-official-community-plugins",
        keyId: "hibi-test-ed25519-2026",
        publicKeySpkiBase64: keys.spkiBase64,
        updatedAt: "2026-11-01T00:00:00.000Z",
        plugins: [
          makePluginEntry({
            id: "hibi.alpha-formatter",
            permissions: ["text.read", "tts.preprocess", "ocr.postprocess"],
          }),
          makePluginEntry({
            id: "hibi.beta-glossary",
            permissions: ["text.read", "network.fetch"],
            allowedHosts: ["api.dictionaryapi.dev"],
          }),
        ],
      };
      fs.writeFileSync(registryPath, JSON.stringify(fixture, null, 2), "utf8");

      // Check mode detects both plugins pending before signing
      const beforeCheck = registrySigner.signPluginRegistry({
        registryPath,
        publicKeyPath: keys.publicKeyPath,
        keyId: "hibi-test-ed25519-2026",
        checkOnly: true,
      });
      assert.equal(beforeCheck.needsSigning, true);
      assert.deepEqual(beforeCheck.pendingIds, ["hibi.alpha-formatter", "hibi.beta-glossary"]);

      // Sign atomically
      const signTime = "2026-11-15T12:00:00.000Z";
      const signRes = registrySigner.signPluginRegistry({
        registryPath,
        publicKeyPath: keys.publicKeyPath,
        privateKeyInput: privatePemB64,
        passphrase,
        keyId: "hibi-test-ed25519-2026",
        nowIso: signTime,
      });
      assert.equal(signRes.changed, true);
      assert.deepEqual(signRes.signedIds, ["hibi.alpha-formatter", "hibi.beta-glossary"]);

      // Verify via Node crypto
      const nodeVerify = registrySigner.verifyPluginRegistry({
        registryPath,
        publicKeyPath: keys.publicKeyPath,
        requireSignatures: true,
        expectedKeyId: "hibi-test-ed25519-2026",
      });
      assert.equal(nodeVerify.valid, true, nodeVerify.errors.join("; "));
      assert.equal(nodeVerify.signedCount, 2);

      // Cross-verify EVERY signed entry using the app's real Web Crypto verifyPluginPackage()
      const signedRegistry = JSON.parse(fs.readFileSync(registryPath, "utf8")) as TestRegistryFixture;
      for (const entry of signedRegistry.plugins) {
        const m = entry.manifest;
        const manifest: PluginManifest = {
          manifestVersion: "hibi.plugin.manifest/v1",
          id: m.id,
          name: m.name,
          version: m.version,
          apiVersion: m.apiVersion,
          engines: { hibi: m.engines.hibi },
          description: m.description,
          author: { ...m.author },
          license: m.license,
          category: "productivity",
          tags: m.tags ?? [],
          permissions: m.permissions as PluginManifest["permissions"],
          allowedHosts: m.allowedHosts,
          integrity: m.integrity,
          signature: m.signature,
          signatureKeyId: m.signatureKeyId,
          repository: m.repository,
          homepage: m.homepage,
        };
        assert.equal(
          registrySigner.buildCanonicalPluginPayload(m),
          buildCanonicalSignaturePayload(manifest)
        );
        const webVerify = await verifyPluginPackage(manifest, entry.code, keys.spkiBase64);
        assert.equal(webVerify.integrityValid, true);
        assert.equal(webVerify.signatureValid, true);
        assert.equal(webVerify.trustTier, "verified");
        assert.equal(webVerify.keyId, "hibi-test-ed25519-2026");
      }
    });
  });

  it("is idempotent on untouched signed plugins and re-signs only modified entries", async () => {
    await withTempDir((tmpDir) => {
      const keys = registrySigner.generatePluginRegistryKeypair({
        outDir: path.join(tmpDir, "keys"),
      });
      const privatePem = fs.readFileSync(keys.privateKeyPath, "utf8");
      const registryPath = path.join(tmpDir, "index.json");

      const fixture: TestRegistryFixture = {
        schemaVersion: "hibi.registry/v1",
        registryId: "hibi-official-community-plugins",
        keyId: "hibi-test-ed25519-2026",
        publicKeySpkiBase64: keys.spkiBase64,
        updatedAt: "2026-11-01T00:00:00.000Z",
        plugins: [
          makePluginEntry({ id: "hibi.plugin-one" }),
          makePluginEntry({ id: "hibi.plugin-two" }),
        ],
      };
      fs.writeFileSync(registryPath, JSON.stringify(fixture, null, 2), "utf8");

      const t1 = "2026-11-10T10:00:00.000Z";
      registrySigner.signPluginRegistry({
        registryPath,
        publicKeyPath: keys.publicKeyPath,
        privateKeyInput: privatePem,
        keyId: "hibi-test-ed25519-2026",
        nowIso: t1,
      });

      const afterFirst = JSON.parse(fs.readFileSync(registryPath, "utf8")) as TestRegistryFixture;
      const firstSigOne = afterFirst.plugins[0].manifest.signature;
      const firstSigTwo = afterFirst.plugins[1].manifest.signature;

      // Second run with no edits must be a pure no-op
      const secondRun = registrySigner.signPluginRegistry({
        registryPath,
        publicKeyPath: keys.publicKeyPath,
        privateKeyInput: privatePem,
        keyId: "hibi-test-ed25519-2026",
        nowIso: "2026-11-11T10:00:00.000Z",
      });
      assert.equal(secondRun.changed, false);
      assert.deepEqual(secondRun.signedIds, []);
      assert.deepEqual(secondRun.skippedIds, ["hibi.plugin-one", "hibi.plugin-two"]);

      // Modify ONLY plugin-two's code (simulating a community PR bumping code without signing)
      afterFirst.plugins[1].code = `module.exports = { activate() {}, v: 2 };`;
      fs.writeFileSync(registryPath, JSON.stringify(afterFirst, null, 2), "utf8");

      const t3 = "2026-11-12T10:00:00.000Z";
      const thirdRun = registrySigner.signPluginRegistry({
        registryPath,
        publicKeyPath: keys.publicKeyPath,
        privateKeyInput: privatePem,
        keyId: "hibi-test-ed25519-2026",
        nowIso: t3,
      });
      assert.equal(thirdRun.changed, true);
      assert.deepEqual(thirdRun.signedIds, ["hibi.plugin-two"]);
      assert.deepEqual(thirdRun.skippedIds, ["hibi.plugin-one"]);

      const afterThird = JSON.parse(fs.readFileSync(registryPath, "utf8")) as TestRegistryFixture;
      assert.equal(afterThird.plugins[0].manifest.signature, firstSigOne);
      assert.equal(afterThird.plugins[0].updatedAt, t1);
      assert.notEqual(afterThird.plugins[1].manifest.signature, firstSigTwo);
      assert.equal(afterThird.plugins[1].updatedAt, t3);
      assert.equal(
        afterThird.plugins[1].manifest.integrity,
        registrySigner.computePluginIntegrity(afterThird.plugins[1].code)
      );
    });
  });

  it("refuses to sign unsafe plugins (eval, SSRF hosts) and fails closed on key mismatch or tampering", async () => {
    await withTempDir((tmpDir) => {
      const keysA = registrySigner.generatePluginRegistryKeypair({
        outDir: path.join(tmpDir, "keys-a"),
      });
      const keysB = registrySigner.generatePluginRegistryKeypair({
        outDir: path.join(tmpDir, "keys-b"),
      });
      const privateA = fs.readFileSync(keysA.privateKeyPath, "utf8");
      const publicA = fs.readFileSync(keysA.publicKeyPath, "utf8");
      const publicB = fs.readFileSync(keysB.publicKeyPath, "utf8");

      // Mismatched private/public key MUST fail preflight
      assert.throws(
        () =>
          registrySigner.runRegistryPreflightCheck({
            privateKeyRaw: privateA,
            expectedPublicKeyRaw: publicB,
            keyId: "hibi-test-ed25519-2026",
          }),
        /fail-closed/i
      );

      // Divergent pinned source key MUST fail preflight
      assert.throws(
        () =>
          registrySigner.runRegistryPreflightCheck({
            privateKeyRaw: privateA,
            expectedPublicKeyRaw: publicA,
            keyId: "hibi-test-ed25519-2026",
            pinnedCodePublicKeySpkiB64: keysB.spkiBase64,
          }),
        /pluginCrypto\.ts/i
      );

      // Unsafe eval() plugin MUST be rejected before signing
      const badEvalPath = path.join(tmpDir, "bad-eval.json");
      fs.writeFileSync(
        badEvalPath,
        JSON.stringify(
          {
            schemaVersion: "hibi.registry/v1",
            registryId: "hibi-official-community-plugins",
            keyId: "hibi-test-ed25519-2026",
            publicKeySpkiBase64: keysA.spkiBase64,
            updatedAt: "2026-11-01T00:00:00.000Z",
            plugins: [
              makePluginEntry({
                id: "evil.eval-plugin",
                code: "module.exports = { run(x) { return eval(x); } };",
              }),
            ],
          },
          null,
          2
        ),
        "utf8"
      );
      assert.throws(
        () =>
          registrySigner.signPluginRegistry({
            registryPath: badEvalPath,
            publicKeyPath: keysA.publicKeyPath,
            privateKeyInput: privateA,
            keyId: "hibi-test-ed25519-2026",
          }),
        /NO_EVAL/
      );

      // Unsafe SSRF allowedHosts (localhost / private IP / raw IPv4 / wildcard) MUST be rejected
      const badSsrfPath = path.join(tmpDir, "bad-ssrf.json");
      fs.writeFileSync(
        badSsrfPath,
        JSON.stringify(
          {
            schemaVersion: "hibi.registry/v1",
            registryId: "hibi-official-community-plugins",
            keyId: "hibi-test-ed25519-2026",
            publicKeySpkiBase64: keysA.spkiBase64,
            updatedAt: "2026-11-01T00:00:00.000Z",
            plugins: [
              makePluginEntry({
                id: "evil.ssrf-plugin",
                permissions: ["network.fetch"],
                allowedHosts: ["127.0.0.1", "*.example.com", "metadata.internal"],
              }),
            ],
          },
          null,
          2
        ),
        "utf8"
      );
      assert.throws(
        () =>
          registrySigner.signPluginRegistry({
            registryPath: badSsrfPath,
            publicKeyPath: keysA.publicKeyPath,
            privateKeyInput: privateA,
            keyId: "hibi-test-ed25519-2026",
          }),
        /allowedHosts/
      );

      // Tampering with permissions OR substituting publicKeySpkiBase64 MUST fail verifyPluginRegistry
      const tamperPath = path.join(tmpDir, "tamper.json");
      fs.writeFileSync(
        tamperPath,
        JSON.stringify(
          {
            schemaVersion: "hibi.registry/v1",
            registryId: "hibi-official-community-plugins",
            keyId: "hibi-test-ed25519-2026",
            publicKeySpkiBase64: keysA.spkiBase64,
            updatedAt: "2026-11-01T00:00:00.000Z",
            plugins: [makePluginEntry({ id: "hibi.clean-plugin" })],
          },
          null,
          2
        ),
        "utf8"
      );
      registrySigner.signPluginRegistry({
        registryPath: tamperPath,
        publicKeyPath: keysA.publicKeyPath,
        privateKeyInput: privateA,
        keyId: "hibi-test-ed25519-2026",
      });

      const tampered = JSON.parse(fs.readFileSync(tamperPath, "utf8")) as TestRegistryFixture;
      tampered.plugins[0].manifest.permissions.push("clipboard.write");
      fs.writeFileSync(tamperPath, JSON.stringify(tampered, null, 2), "utf8");
      const verifyTampered = registrySigner.verifyPluginRegistry({
        registryPath: tamperPath,
        publicKeyPath: keysA.publicKeyPath,
        requireSignatures: true,
      });
      assert.equal(verifyTampered.valid, false);
      assert.match(verifyTampered.errors.join("\n"), /Invalid Ed25519 signature/);

      // Key substitution inside index.json MUST fail even against valid PEM
      tampered.publicKeySpkiBase64 = keysB.spkiBase64;
      fs.writeFileSync(tamperPath, JSON.stringify(tampered, null, 2), "utf8");
      const verifySub = registrySigner.verifyPluginRegistry({
        registryPath: tamperPath,
        publicKeyPath: keysA.publicKeyPath,
        requireSignatures: false,
      });
      assert.equal(verifySub.valid, false);
      assert.match(verifySub.errors.join("\n"), /publicKeySpkiBase64/);
    });
  });

  it("executes CLI end-to-end (keygen -> preflight -> sign --check -> sign -> verify -> validate)", async () => {
    await withTempDir((tmpDir) => {
      const keysDir = path.join(tmpDir, "cli-keys");
      execFileSync(
        process.execPath,
        [SIGNER_SCRIPT, "keygen", "--out-dir", keysDir, "--json"],
        { encoding: "utf8" }
      );

      const privPath = path.join(keysDir, "plugin-registry-private.pem");
      const pubPath = path.join(keysDir, "public-key.pem");
      const privPem = fs.readFileSync(privPath, "utf8");
      const pubSpki = registrySigner.deriveSpkiBase64(
        registrySigner.parsePluginSigningPublicKey(fs.readFileSync(pubPath, "utf8"))
      );

      const registryPath = path.join(tmpDir, "index.json");
      const fixture: TestRegistryFixture = {
        schemaVersion: "hibi.registry/v1",
        registryId: "hibi-official-community-plugins",
        keyId: "hibi-cli-ed25519-2026",
        publicKeySpkiBase64: pubSpki,
        updatedAt: "2026-11-01T00:00:00.000Z",
        plugins: [makePluginEntry({ id: "hibi.cli-plugin" })],
      };
      fs.writeFileSync(registryPath, JSON.stringify(fixture, null, 2), "utf8");

      const env = {
        ...process.env,
        HIBI_PLUGIN_SIGNING_PRIVATE_KEY: privPem,
      };

      // Preflight CLI succeeds (skip code sync because temp key != repo key)
      execFileSync(
        process.execPath,
        [
          SIGNER_SCRIPT,
          "preflight",
          "--registry",
          registryPath,
          "--public-key",
          pubPath,
          "--key-id",
          "hibi-cli-ed25519-2026",
          "--skip-code-sync",
        ],
        { env, encoding: "utf8" }
      );

      // sign --check returns exit code 2 when unsigned entries exist
      const checkBefore = spawnSync(
        process.execPath,
        [
          SIGNER_SCRIPT,
          "sign",
          "--check",
          "--registry",
          registryPath,
          "--public-key",
          pubPath,
          "--key-id",
          "hibi-cli-ed25519-2026",
          "--skip-code-sync",
        ],
        { encoding: "utf8" }
      );
      assert.equal(checkBefore.status, 2);

      // sign signs the entry atomically
      execFileSync(
        process.execPath,
        [
          SIGNER_SCRIPT,
          "sign",
          "--registry",
          registryPath,
          "--public-key",
          pubPath,
          "--key-id",
          "hibi-cli-ed25519-2026",
          "--skip-code-sync",
        ],
        { env, encoding: "utf8" }
      );

      // sign --check now returns exit code 0
      const checkAfter = spawnSync(
        process.execPath,
        [
          SIGNER_SCRIPT,
          "sign",
          "--check",
          "--registry",
          registryPath,
          "--public-key",
          pubPath,
          "--key-id",
          "hibi-cli-ed25519-2026",
          "--skip-code-sync",
        ],
        { encoding: "utf8" }
      );
      assert.equal(checkAfter.status, 0);

      // Both sign-plugin-registry verify and validate-plugin-registry pass with --require-signatures
      execFileSync(
        process.execPath,
        [
          SIGNER_SCRIPT,
          "verify",
          "--registry",
          registryPath,
          "--public-key",
          pubPath,
          "--require-signatures",
        ],
        { encoding: "utf8" }
      );
      execFileSync(
        process.execPath,
        [
          VALIDATOR_SCRIPT,
          "--registry",
          registryPath,
          "--public-key",
          pubPath,
          "--require-signatures",
        ],
        { encoding: "utf8" }
      );
    });
  });

  it("validates the real repository registry, key-sync, schema permissions, and GitHub Actions security contracts", () => {
    // 1. Real official registry passes --require-signatures --check-key-sync untouched
    const realOut = execFileSync(
      process.execPath,
      [VALIDATOR_SCRIPT, "--require-signatures", "--check-key-sync"],
      { cwd: ROOT, encoding: "utf8" }
    );
    assert.match(realOut, /Registry valid:/);

    // 2. Pinned source key extraction matches exported constants
    const cryptoSrc = fs.readFileSync(path.join(ROOT, "src/lib/plugins/pluginCrypto.ts"), "utf8");
    const extracted = registrySigner.extractPinnedPublicKeyFromSource(cryptoSrc);
    assert.equal(extracted.keyId, OFFICIAL_REGISTRY_KEY_ID);
    assert.equal(extracted.spkiBase64, OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64);

    // 3. Schema includes tts.preprocess and ocr.postprocess
    const schema = JSON.parse(
      fs.readFileSync(path.join(ROOT, "registry/plugins/schema.json"), "utf8")
    ) as {
      properties: {
        plugins: {
          items: {
            properties: {
              manifest: {
                properties: {
                  permissions: { items: { enum: string[] } };
                };
              };
            };
          };
        };
      };
    };
    const schemaPerms = schema.properties.plugins.items.properties.manifest.properties.permissions.items.enum;
    assert.ok(schemaPerms.includes("tts.preprocess"));
    assert.ok(schemaPerms.includes("ocr.postprocess"));

    // 4. Signing workflow security contract
    const signWorkflow = fs.readFileSync(
      path.join(ROOT, ".github/workflows/sign-plugin-registry.yml"),
      "utf8"
    );
    assert.doesNotMatch(
      signWorkflow,
      /pull_request_target/,
      "must NEVER use pull_request_target with signing secrets"
    );
    assert.match(signWorkflow, /sign-plugin-registry\.mjs\s+preflight/);
    assert.match(signWorkflow, /scripts\/sign-plugin-registry\.mjs\s+sign\b/);
    assert.match(signWorkflow, /validate-plugin-registry\.mjs\s+--require-signatures\s+--check-key-sync/);
    assert.match(signWorkflow, /\[skip-registry-sign\]/);
    assert.match(signWorkflow, /concurrency:/);

    // Ensure workflow_dispatch inputs are never directly interpolated inside bash `run:` scripts
    const runBlocks = [...signWorkflow.matchAll(/run:\s*\|\r?\n([\s\S]*?)(?:\r?\n\s{6}- name:|$)/g)];
    for (const block of runBlocks) {
      assert.doesNotMatch(
        block[1],
        /\$\{\{\s*inputs\./,
        "workflow_dispatch inputs must be passed via env:, never interpolated directly into shell run:"
      );
    }

    // 5. Validation workflow enforces key sync & mandatory signatures on push
    const validateWorkflow = fs.readFileSync(
      path.join(ROOT, ".github/workflows/validate-plugin-registry.yml"),
      "utf8"
    );
    assert.match(validateWorkflow, /validate-plugin-registry\.mjs\s+--check-key-sync/);
    assert.match(
      validateWorkflow,
      /validate-plugin-registry\.mjs\s+--require-signatures\s+--check-key-sync/
    );
  });
});
