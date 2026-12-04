import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  OFFICIAL_RELEASE_KEY_FINGERPRINT,
  OFFICIAL_RELEASE_KEY_ID,
  OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64,
  RELEASE_MANIFEST_FILENAME,
  buildCanonicalReleaseArtifactPayload,
  buildCanonicalReleaseManifestPayload,
  computePublicKeyFingerprint,
  parseReleaseSignatureManifest,
  verifyReleaseArtifact,
  verifyReleaseManifest,
  verifySha256SumsSignature,
} from "./releaseSignature";
import { evaluateUpdateCheck, normalizeGithubRelease } from "./githubUpdater";

import * as signReleaseCli from "../../scripts/sign-release.mjs";

const ROOT = process.cwd();

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("releaseSignature — End-to-End Ed25519 Signer + Web Crypto Verifier", () => {
  it("signs installers with scripts/sign-release.mjs and verifies across Node + Web Crypto", async () => {
    const tmp = createTempDir("hibi-ed25519-e2e-");
    try {
      const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
      const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      const pubSpkiB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");

      const exePath = path.join(tmp, "Hibi_1.2.0_x64-setup.exe");
      const msiPath = path.join(tmp, "Hibi_1.2.0_x64_en-US.msi");
      const exeBytes = Buffer.from("MZ-fake-nsis-installer-payload-v1.2.0-hibi-release");
      const msiBytes = Buffer.from("D0CF11E0-fake-msi-installer-payload-v1.2.0-hibi");
      fs.writeFileSync(exePath, exeBytes);
      fs.writeFileSync(msiPath, msiBytes);

      const signResult = await signReleaseCli.signReleaseArtifacts({
        files: [msiPath, exePath],
        tag: "v1.2.0",
        repo: "klaus-2/hibi",
        outDir: tmp,
        privateKeyInput: privPem,
        keyId: OFFICIAL_RELEASE_KEY_ID,
        publishedAt: "2026-11-30T16:30:00Z",
      });

      assert.equal(signResult.publicKeySpkiBase64, pubSpkiB64);
      assert.equal(fs.existsSync(path.join(tmp, "SHA256SUMS.txt")), true);
      assert.equal(fs.existsSync(path.join(tmp, "SHA256SUMS.txt.sig")), true);
      assert.equal(fs.existsSync(path.join(tmp, "Hibi_1.2.0_x64-setup.exe.sig")), true);
      assert.equal(fs.existsSync(path.join(tmp, "Hibi_1.2.0_x64_en-US.msi.sig")), true);
      assert.equal(fs.existsSync(path.join(tmp, RELEASE_MANIFEST_FILENAME)), true);

      // 1. Node verifier passes
      const cliVerify = await signReleaseCli.verifyReleaseDirectory({
        dir: tmp,
        publicKeyInput: pubSpkiB64,
        expectedTag: "v1.2.0",
        expectedRepo: "klaus-2/hibi",
        expectedKeyId: OFFICIAL_RELEASE_KEY_ID,
      });
      assert.equal(cliVerify.verified, true);
      assert.equal(cliVerify.artifactCount, 2);

      // 2. Web Crypto TypeScript verifier verifies the exact CLI-produced manifest & signatures
      const rawManifestText = fs.readFileSync(path.join(tmp, RELEASE_MANIFEST_FILENAME), "utf8");
      const parsed = parseReleaseSignatureManifest(rawManifestText);
      assert.ok(parsed, "manifest produced by CLI must parse cleanly");

      // Canonical payload parity between CLI and TS module
      assert.equal(
        buildCanonicalReleaseManifestPayload(parsed),
        signReleaseCli.buildCanonicalManifestPayload(parsed)
      );
      const exeEntry = parsed.artifacts.find((a) => a.name === "Hibi_1.2.0_x64-setup.exe");
      assert.ok(exeEntry);
      assert.equal(
        buildCanonicalReleaseArtifactPayload({
          keyId: parsed.keyId,
          repo: parsed.repo,
          tag: parsed.tag,
          version: parsed.version,
          name: exeEntry.name,
          size: exeEntry.size,
          sha256: exeEntry.sha256,
        }),
        signReleaseCli.buildCanonicalArtifactPayload({
          keyId: parsed.keyId,
          repo: parsed.repo,
          tag: parsed.tag,
          version: parsed.version,
          name: exeEntry.name,
          size: exeEntry.size,
          sha256: exeEntry.sha256,
        })
      );

      const pinnedKeys = { [OFFICIAL_RELEASE_KEY_ID]: pubSpkiB64 };
      const manifestRes = await verifyReleaseManifest(
        parsed,
        { repo: "klaus-2/hibi", tag: "v1.2.0", version: "1.2.0" },
        pinnedKeys
      );
      assert.equal(manifestRes.valid, true);
      assert.equal(manifestRes.keyId, OFFICIAL_RELEASE_KEY_ID);

      const actualExeSha = crypto.createHash("sha256").update(exeBytes).digest("hex");
      const artRes = await verifyReleaseArtifact(
        parsed,
        "Hibi_1.2.0_x64-setup.exe",
        actualExeSha,
        exeBytes.length,
        { repo: "klaus-2/hibi", tag: "v1.2.0", version: "1.2.0" },
        pinnedKeys
      );
      assert.equal(artRes.valid, true);

      // 3. Raw SHA256SUMS.txt + SHA256SUMS.txt.sig Web Crypto verification passes
      const sumsText = fs.readFileSync(path.join(tmp, "SHA256SUMS.txt"), "utf8");
      const sumsSig = fs.readFileSync(path.join(tmp, "SHA256SUMS.txt.sig"), "utf8").trim();
      assert.equal(await verifySha256SumsSignature(sumsText, sumsSig, pubSpkiB64), true);

      // 4. Negative security checks: tamper, downgrade, cross-repo, wrong key
      const tamperedSha = `${actualExeSha.slice(0, 63)}${actualExeSha.endsWith("0") ? "1" : "0"}`;
      const badShaRes = await verifyReleaseArtifact(
        parsed,
        "Hibi_1.2.0_x64-setup.exe",
        tamperedSha,
        exeBytes.length,
        { repo: "klaus-2/hibi", version: "1.2.0" },
        pinnedKeys
      );
      assert.equal(badShaRes.valid, false);

      const downgradeRes = await verifyReleaseArtifact(
        parsed,
        "Hibi_1.2.0_x64-setup.exe",
        actualExeSha,
        exeBytes.length,
        { repo: "klaus-2/hibi", version: "1.3.0" },
        pinnedKeys
      );
      assert.equal(downgradeRes.valid, false);

      const crossRepoRes = await verifyReleaseArtifact(
        parsed,
        "Hibi_1.2.0_x64-setup.exe",
        actualExeSha,
        exeBytes.length,
        { repo: "attacker/hibi", version: "1.2.0" },
        pinnedKeys
      );
      assert.equal(crossRepoRes.valid, false);

      const { publicKey: otherPub } = crypto.generateKeyPairSync("ed25519");
      const otherSpkiB64 = otherPub.export({ type: "spki", format: "der" }).toString("base64");
      const wrongKeyRes = await verifyReleaseManifest(
        parsed,
        { repo: "klaus-2/hibi", version: "1.2.0" },
        { [OFFICIAL_RELEASE_KEY_ID]: otherSpkiB64 }
      );
      assert.equal(wrongKeyRes.valid, false);

      assert.equal(await verifySha256SumsSignature(`${sumsText} `, sumsSig, pubSpkiB64), false);

      // 5. Tampering 1 byte of installer on disk causes CLI verifier to fail closed
      fs.writeFileSync(exePath, Buffer.concat([exeBytes, Buffer.from([0x00])]));
      await assert.rejects(
        () =>
          signReleaseCli.verifyReleaseDirectory({
            dir: tmp,
            publicKeyInput: pubSpkiB64,
            expectedTag: "v1.2.0",
            expectedRepo: "klaus-2/hibi",
          }),
        /Size mismatch|SHA-256 mismatch/
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces fail-closed preflight checks for raw PEM, base64 PEM, encrypted PEM, and mismatched keys", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const privBase64 = Buffer.from(privPem, "utf8").toString("base64");
    const encryptedPem = privateKey
      .export({
        type: "pkcs8",
        format: "pem",
        cipher: "aes-256-cbc",
        passphrase: "test-ci-passphrase-2026",
      })
      .toString();

    // Raw PEM
    const okRaw = signReleaseCli.runPreflightCheck({
      privateKeyRaw: privPem,
      expectedPublicKeyRaw: pubPem,
    });
    assert.equal(okRaw.ok, true);

    // Base64-encoded PEM
    const okB64 = signReleaseCli.runPreflightCheck({
      privateKeyRaw: privBase64,
      expectedPublicKeyRaw: pubPem,
    });
    assert.equal(okB64.ok, true);

    // Passphrase-encrypted PKCS#8 PEM
    const okEnc = signReleaseCli.runPreflightCheck({
      privateKeyRaw: encryptedPem,
      passphrase: "test-ci-passphrase-2026",
      expectedPublicKeyRaw: pubPem,
    });
    assert.equal(okEnc.ok, true);

    // Missing secret fails closed
    assert.throws(
      () =>
        signReleaseCli.runPreflightCheck({
          privateKeyRaw: "",
          expectedPublicKeyRaw: pubPem,
        }),
      /missing/i
    );

    // Mismatched key pair fails closed
    const { privateKey: wrongPriv } = crypto.generateKeyPairSync("ed25519");
    const wrongPrivPem = wrongPriv.export({ type: "pkcs8", format: "pem" }).toString();
    assert.throws(
      () =>
        signReleaseCli.runPreflightCheck({
          privateKeyRaw: wrongPrivPem,
          expectedPublicKeyRaw: pubPem,
        }),
      /Ed25519 key mismatch/
    );
  });

  it("executes scripts/sign-release.mjs CLI end-to-end (preflight -> sign -> verify)", () => {
    const tmp = createTempDir("hibi-cli-smoke-");
    try {
      const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
      const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      const pubPemPath = path.join(tmp, "pub.pem");
      fs.writeFileSync(pubPemPath, publicKey.export({ type: "spki", format: "pem" }));

      const installerPath = path.join(tmp, "Hibi_1.5.0_x64-setup.exe");
      fs.writeFileSync(installerPath, "installer-binary-content-1.5.0");

      const env = {
        ...process.env,
        HIBI_RELEASE_SIGNING_PRIVATE_KEY: privPem,
        HIBI_RELEASE_PUBLIC_KEY_SPKI_B64: "",
      };

      const preflightOut = execFileSync(
        process.execPath,
        [path.join(ROOT, "scripts/sign-release.mjs"), "preflight", "--public-key", pubPemPath],
        { env, encoding: "utf8" }
      );
      assert.match(preflightOut, /Ed25519 Preflight OK/);

      const signOut = execFileSync(
        process.execPath,
        [
          path.join(ROOT, "scripts/sign-release.mjs"),
          "sign",
          "--tag",
          "v1.5.0",
          "--repo",
          "klaus-2/hibi",
          "--out-dir",
          tmp,
          installerPath,
        ],
        { env, encoding: "utf8" }
      );
      assert.match(signOut, /Ed25519 Sign OK/);

      const verifyOut = execFileSync(
        process.execPath,
        [
          path.join(ROOT, "scripts/sign-release.mjs"),
          "verify",
          "--dir",
          tmp,
          "--tag",
          "v1.5.0",
          "--repo",
          "klaus-2/hibi",
          "--public-key",
          pubPemPath,
        ],
        { env, encoding: "utf8" }
      );
      assert.match(verifyOut, /Ed25519 Verify OK/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("releaseSignature — Pinned Key Parity, Domain Separation & release.yml Audit", () => {
  it("keeps the pinned Ed25519 release public key identical across PEM, TypeScript, and Rust", async () => {
    const pemText = fs.readFileSync(path.join(ROOT, "scripts/release-public-key.pem"), "utf8");
    const pemPub = crypto.createPublicKey(pemText);
    assert.equal(pemPub.asymmetricKeyType, "ed25519");
    const pemSpkiB64 = pemPub.export({ type: "spki", format: "der" }).toString("base64");

    // 1. Matches TypeScript pinned constant and fingerprint
    assert.equal(pemSpkiB64, OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64);
    assert.equal(
      await computePublicKeyFingerprint(OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64),
      OFFICIAL_RELEASE_KEY_FINGERPRINT
    );

    // 2. Matches Rust updater.rs pinned constant & keyId
    const rustSrc = fs.readFileSync(path.join(ROOT, "src-tauri/src/updater.rs"), "utf8");
    assert.equal(
      rustSrc.includes(`"${OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64}"`),
      true,
      "src-tauri/src/updater.rs must pin the exact same Ed25519 SPKI public key"
    );
    assert.equal(
      rustSrc.includes(`"${OFFICIAL_RELEASE_KEY_ID}"`),
      true,
      "src-tauri/src/updater.rs must pin the exact same OFFICIAL_RELEASE_KEY_ID"
    );

    // 3. Domain separation: release public key MUST NOT reuse plugin registry public key
    const pluginPem = fs.readFileSync(path.join(ROOT, "registry/plugins/public-key.pem"), "utf8");
    const pluginSpkiB64 = crypto
      .createPublicKey(pluginPem)
      .export({ type: "spki", format: "der" })
      .toString("base64");
    assert.notEqual(
      pemSpkiB64,
      pluginSpkiB64,
      "Release Ed25519 key must be cryptographically separated from the plugin registry key"
    );
  });

  it("audits .github/workflows/release.yml for fail-closed Ed25519 signing, verification, and atomic publish", () => {
    const yml = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");

    assert.match(yml, /sign-release\.mjs\s+preflight/, "must run fail-closed preflight check before build");
    // Every platform builds through the Tauri CLI directly and stages its own
    // installer; the draft release is created only by the final publish job so
    // that all platforms are signed together in one unified manifest.
    assert.match(yml, /gh release create[\s\S]{0,240}?--draft/, "must create release as draft before signing");
    assert.match(yml, /sign-release\.mjs\s+sign/, "must sign installers with Ed25519");
    assert.match(yml, /sign-release\.mjs\s+verify/, "must self-verify Ed25519 signatures before publishing");
    assert.match(yml, /HIBI-RELEASE-SIGNATURES\.json/, "must upload signed Ed25519 manifest");
    assert.match(yml, /gh release edit[^\n]*--draft=false/, "must publish draft release atomically after verification");
    // SLSA provenance attestations are not available for user-owned private
    // repositories — the step was removed and must stay absent.
    assert.doesNotMatch(yml, /actions\/attest-build-provenance@v2/);
    assert.match(yml, /HIBI_RELEASE_SIGNING_PRIVATE_KEY:\s*\$\{\{\s*secrets\.HIBI_RELEASE_SIGNING_PRIVATE_KEY\s*\}\}/);

    // Regression guard: tauri-action only runs the build when includeRelease
    // or includeDebug is enabled — `includeRelease: false` skips the build
    // entirely (not just the release upload) and silently yields zero
    // artifacts. Each platform must therefore invoke the Tauri CLI directly.
    assert.doesNotMatch(
      yml,
      /includeRelease:\s*false/,
      "tauri-action with includeRelease:false skips the build entirely"
    );
    assert.match(yml, /tauri build --bundles "nsis,msi"/, "must build the Windows installers");
    assert.match(yml, /tauri build --bundles "dmg"/, "must build the macOS installer");
    assert.match(yml, /tauri build --bundles "appimage,deb"/, "must build the Linux installers");
    assert.match(
      yml,
      /@tauri-apps\/cli@2\.11\.5/,
      "the Tauri CLI must be pinned to the same version as the tauri crate"
    );
    // Each platform owns its own runtime verification and build, so a runner
    // shortage on one platform (macOS arm64 capacity) never blocks the others.
    assert.doesNotMatch(
      yml,
      /needs:\s*\[verify-cross-platform-rust\]/,
      "the shared cross-platform verify job must not gate the platform builds"
    );
    assert.match(
      yml,
      /Run macOS live Apple Keychain & Rust runtime tests/,
      "the macOS live keychain test must gate the macOS build"
    );
    assert.match(
      yml,
      /Run Linux live Secret Service \(D-Bus\), headless fallback & Rust runtime tests/,
      "the Linux live Secret Service test must gate the Linux build"
    );
    // The release notes must reach `gh release create` through a quoted
    // heredoc: inside a double-quoted string the `**` markdown emphasis and
    // the apostrophe in "What's New" reach the shell, where `New**` is
    // expanded as a glob and aborts the step with "no matches found".
    assert.match(
      yml,
      /cat <<'RELEASE_NOTES'/,
      "the release notes must use a quoted heredoc"
    );
    assert.doesNotMatch(
      yml,
      /'"'"'/,
      "shell-escaping an apostrophe inside a double-quoted string breaks the notes"
    );

    // Ensure secrets are never interpolated directly inside a shell `run:` body
    const runBlocks = yml.split(/^\s*run:\s*\|?/m).slice(1);
    for (const block of runBlocks) {
      const nextStepIdx = block.search(/^\s*-\s+name:/m);
      const body = nextStepIdx >= 0 ? block.slice(0, nextStepIdx) : block;
      assert.equal(
        /\$\{\{\s*secrets\./.test(body),
        false,
        "Secrets must only be passed via env:, never interpolated inside run: shell scripts"
      );
    }
  });

  it("discovers HIBI-RELEASE-SIGNATURES.json in GitHub release normalization and update checks", () => {
    const rel = normalizeGithubRelease({
      tag_name: "v1.2.0",
      name: "Hibi 1.2.0",
      body: "## Security\n- Ed25519 release signing",
      html_url: "https://github.com/klaus-2/hibi/releases/tag/v1.2.0",
      published_at: "2026-11-30T16:00:00Z",
      prerelease: false,
      assets: [
        {
          name: "Hibi_1.2.0_x64-setup.exe",
          browser_download_url:
            "https://github.com/klaus-2/hibi/releases/download/v1.2.0/Hibi_1.2.0_x64-setup.exe",
          size: 16_000_000,
        },
        {
          name: "SHA256SUMS.txt",
          browser_download_url:
            "https://github.com/klaus-2/hibi/releases/download/v1.2.0/SHA256SUMS.txt",
          size: 120,
        },
        {
          name: "HIBI-RELEASE-SIGNATURES.json",
          browser_download_url:
            "https://github.com/klaus-2/hibi/releases/download/v1.2.0/HIBI-RELEASE-SIGNATURES.json",
          size: 980,
        },
      ],
    });

    assert.ok(rel);
    assert.equal(rel.signature_asset?.name, "HIBI-RELEASE-SIGNATURES.json");
    const check = evaluateUpdateCheck([rel], "1.0.0", "klaus-2/hibi", false);
    assert.equal(
      check.signature_url,
      "https://github.com/klaus-2/hibi/releases/download/v1.2.0/HIBI-RELEASE-SIGNATURES.json"
    );
  });
});
