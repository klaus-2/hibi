import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { RUST_UPDATER_ERROR_CODES } from "@/lib/githubUpdater";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

interface PackageJsonContract {
  packageManager?: unknown;
  engines?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface BunLockWorkspaceEntry {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface BunLockFile {
  lockfileVersion?: unknown;
  workspaces?: Record<string, BunLockWorkspaceEntry>;
  packages?: Record<string, unknown>;
}

function readPackageJson(): PackageJsonContract {
  const raw = fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8");
  return JSON.parse(raw) as PackageJsonContract;
}

function readBunLock(): BunLockFile {
  const lockPath = path.join(REPO_ROOT, "bun.lock");
  const raw = fs.readFileSync(lockPath, "utf-8");
  const parsed = ts.parseConfigFileTextToJson(lockPath, raw);
  assert.equal(
    parsed.error,
    undefined,
    `bun.lock must parse as valid JSONC: ${parsed.error ? String(parsed.error.messageText) : ""}`
  );
  return parsed.config as BunLockFile;
}

const FORBIDDEN_LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
]);

const SKIPPED_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "target",
  ".sandbox",
  ".dist-showcase",
]);

interface RepoWalkFindings {
  competingLockfiles: string[];
  subPackages: string[];
}

function walkRepoForPackagesAndLockfiles(
  dir: string,
  relDir = "",
  out: RepoWalkFindings = { competingLockfiles: [], subPackages: [] }
): RepoWalkFindings {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIPPED_SCAN_DIRS.has(entry.name)) continue;
      const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      walkRepoForPackagesAndLockfiles(path.join(dir, entry.name), nextRel, out);
      continue;
    }

    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (FORBIDDEN_LOCKFILES.has(entry.name)) {
      out.competingLockfiles.push(relPath);
    } else if (entry.name === "package.json" && relDir !== "") {
      out.subPackages.push(relPath);
    }
  }
  return out;
}

test("package.json pins Bun via packageManager and enforces a single canonical lockfile across the ENTIRE repo (root + sub-packages)", () => {
  const pkg = readPackageJson();

  assert.equal(typeof pkg.packageManager, "string", "package.json must declare packageManager");
  assert.match(
    pkg.packageManager as string,
    /^bun@\d+\.\d+\.\d+$/,
    `packageManager must be pinned to an exact Bun SemVer (e.g. bun@1.4.5), got: ${String(pkg.packageManager)}`
  );

  // Canonical lockfile must exist
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, "bun.lock")),
    true,
    "Canonical lockfile bun.lock must exist at repository root"
  );

  // Competing lockfiles must NOT exist ANYWHERE in the repository (root, brand-assets/, etc.)
  const scan = walkRepoForPackagesAndLockfiles(REPO_ROOT);
  assert.deepEqual(
    scan.competingLockfiles,
    [],
    `Competing lockfile(s) must not exist anywhere in the repository: ${scan.competingLockfiles.join(", ")}`
  );

  // Sub-packages declaring dependencies/devDependencies (such as brand-assets/package.json)
  // must pin the same Bun packageManager and include a local .npmrc disabling package-lock creation.
  assert.ok(
    scan.subPackages.includes("brand-assets/package.json"),
    "Expected brand-assets/package.json to be discovered by repo-wide sub-package audit"
  );
  for (const subPkgRel of scan.subPackages) {
    const subPkgPath = path.join(REPO_ROOT, subPkgRel);
    const subPkg = JSON.parse(fs.readFileSync(subPkgPath, "utf-8")) as PackageJsonContract;
    const hasDependencies =
      Object.keys(subPkg.dependencies ?? {}).length > 0 ||
      Object.keys(subPkg.devDependencies ?? {}).length > 0;
    if (!hasDependencies) continue;

    assert.equal(
      subPkg.packageManager,
      pkg.packageManager,
      `${subPkgRel} must pin the exact same packageManager (${String(pkg.packageManager)}) as root package.json`
    );

    const subNpmrcPath = path.join(path.dirname(subPkgPath), ".npmrc");
    assert.equal(
      fs.existsSync(subNpmrcPath),
      true,
      `${path.dirname(subPkgRel)}/.npmrc must exist to prevent recreating package-lock.json`
    );
    const subNpmrc = fs.readFileSync(subNpmrcPath, "utf-8");
    assert.match(
      subNpmrc,
      /^package-lock\s*=\s*false$/m,
      `${path.dirname(subPkgRel)}/.npmrc must set package-lock=false`
    );
  }

  // .gitignore and root .npmrc must prevent accidental recreation of package-lock.json
  const gitignore = fs.readFileSync(path.join(REPO_ROOT, ".gitignore"), "utf-8");
  assert.match(gitignore, /^package-lock\.json$/m, ".gitignore must ignore package-lock.json");
  assert.match(gitignore, /^npm-shrinkwrap\.json$/m, ".gitignore must ignore npm-shrinkwrap.json");

  const npmrcPath = path.join(REPO_ROOT, ".npmrc");
  assert.equal(fs.existsSync(npmrcPath), true, ".npmrc must exist to disable npm lockfile generation");
  const npmrc = fs.readFileSync(npmrcPath, "utf-8");
  assert.match(npmrc, /^package-lock\s*=\s*false$/m, ".npmrc must set package-lock=false");
});

test("bun.lock stays in exact parity with package.json dependencies and devDependencies", () => {
  const pkg = readPackageJson();
  const lock = readBunLock();

  const rootWorkspace = lock.workspaces?.[""];
  assert.ok(rootWorkspace, 'bun.lock must contain root workspace entry workspaces[""]');
  assert.ok(lock.packages && typeof lock.packages === "object", "bun.lock must contain packages map");

  const pkgDeps = pkg.dependencies ?? {};
  const pkgDevDeps = pkg.devDependencies ?? {};
  const lockDeps = rootWorkspace.dependencies ?? {};
  const lockDevDeps = rootWorkspace.devDependencies ?? {};

  assert.deepEqual(
    lockDeps,
    pkgDeps,
    "bun.lock workspaces[''].dependencies must match package.json dependencies exactly"
  );
  assert.deepEqual(
    lockDevDeps,
    pkgDevDeps,
    "bun.lock workspaces[''].devDependencies must match package.json devDependencies exactly"
  );

  // Verify every declared dependency has a resolved entry in bun.lock.packages
  const allDeclared = [...Object.keys(pkgDeps), ...Object.keys(pkgDevDeps)];
  for (const depName of allDeclared) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(lock.packages, depName),
      true,
      `Dependency "${depName}" from package.json must be resolved inside bun.lock packages`
    );
  }
});

test("GitHub Actions release workflow installs and tests with Bun (--frozen-lockfile), never npm ci, and gates on macOS/Linux live keyring tests", () => {
  const releaseYml = fs.readFileSync(
    path.join(REPO_ROOT, ".github/workflows/release.yml"),
    "utf-8"
  );

  assert.match(releaseYml, /uses:\s*oven-sh\/setup-bun@v\d+/, "release.yml must install Bun via oven-sh/setup-bun");
  assert.match(
    releaseYml,
    /bun-version-file:\s*package\.json/,
    "release.yml must pin Bun version from package.json packageManager"
  );
  assert.match(
    releaseYml,
    /bun install --frozen-lockfile/,
    "release.yml must run bun install --frozen-lockfile"
  );
  assert.match(releaseYml, /bun run test/, "release.yml must run bun run test");
  assert.match(releaseYml, /bun run build/, "release.yml must run bun run build");

  assert.doesNotMatch(releaseYml, /\bnpm ci\b/, "release.yml must not invoke npm ci");
  assert.doesNotMatch(releaseYml, /cache:\s*npm\b/, "release.yml must not enable setup-node npm lockfile cache");

  // Each platform runs its own live keyring verification inside the same job
  // that builds its installer: the test still gates that platform's build, but
  // a runner shortage on one platform (macOS arm64 capacity) can no longer
  // block the builds of the other platforms.
  assert.match(
    releaseYml,
    /Run macOS live Apple Keychain & Rust runtime tests/,
    "release.yml must run live Apple Keychain tests inside the macOS build job"
  );
  assert.match(
    releaseYml,
    /Run Linux live Secret Service \(D-Bus\), headless fallback & Rust runtime tests/,
    "release.yml must run live Linux Secret Service tests inside the Linux build job"
  );
  assert.doesNotMatch(
    releaseYml,
    /needs:\s*\[verify-cross-platform-rust\]/,
    "platform builds must not depend on a shared cross-platform verify job"
  );
  assert.match(releaseYml, /macos-latest/, "release.yml must run live Apple Keychain tests on macos-latest");
  assert.match(releaseYml, /ubuntu-latest/, "release.yml must run live Linux Secret Service tests on ubuntu-latest");
  assert.match(releaseYml, /HIBI_REQUIRE_LIVE_KEYRING/, "release.yml must enforce HIBI_REQUIRE_LIVE_KEYRING");
  assert.match(releaseYml, /HIBI_REQUIRE_HEADLESS_FALLBACK/, "release.yml must enforce HIBI_REQUIRE_HEADLESS_FALLBACK");

  const macosTestIdx = releaseYml.indexOf("Run macOS live Apple Keychain & Rust runtime tests");
  const macosBuildIdx = releaseYml.indexOf('tauri build --bundles "dmg"');
  assert.ok(
    macosTestIdx > 0 && macosTestIdx < macosBuildIdx,
    "the macOS live keychain test must run before the macOS build"
  );
  const linuxTestIdx = releaseYml.indexOf("Run Linux live Secret Service (D-Bus)");
  const linuxBuildIdx = releaseYml.indexOf('tauri build --bundles "appimage,deb"');
  assert.ok(
    linuxTestIdx > 0 && linuxTestIdx < linuxBuildIdx,
    "the Linux live Secret Service test must run before the Linux build"
  );
});

function detectBunBinary(): string | null {
  const probe = spawnSync("bun", ["--version"], {
    encoding: "utf-8",
    timeout: 5_000,
  });
  if (probe.error || probe.status !== 0) {
    return null;
  }
  return probe.stdout.trim() || null;
}

function runIsolatedFrozenDryRun(
  mutate?: (tmpDir: string) => void
): { status: number | null; stdout: string; stderr: string; error?: Error } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hibi-bun-lockcheck-"));
  try {
    fs.copyFileSync(path.join(REPO_ROOT, "package.json"), path.join(tmpDir, "package.json"));
    fs.copyFileSync(path.join(REPO_ROOT, "bun.lock"), path.join(tmpDir, "bun.lock"));
    if (mutate) {
      mutate(tmpDir);
    }
    const res = spawnSync("bun", ["install", "--frozen-lockfile", "--dry-run", "--offline"], {
      cwd: tmpDir,
      encoding: "utf-8",
      timeout: 15_000,
    });
    return {
      status: res.status,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      error: res.error,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test("live bun install --frozen-lockfile --dry-run --offline validates full dependency graph and catches real lockfile drift locally", (t) => {
  const bunVersion = detectBunBinary();
  if (!bunVersion) {
    const inCi = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
    assert.equal(
      inCi,
      false,
      "Bun binary must be available in CI to verify bun.lock via --frozen-lockfile --dry-run"
    );
    t.skip("bun binary not found in local PATH (enforced fail-closed in CI)");
    return;
  }

  // 1. Positive verification: real repo package.json + bun.lock must resolve cleanly offline with zero drift
  const clean = runIsolatedFrozenDryRun();
  assert.equal(
    clean.error,
    undefined,
    `Failed to invoke bun (${bunVersion}): ${clean.error?.message ?? ""}`
  );
  assert.equal(
    clean.status,
    0,
    `bun install --frozen-lockfile --dry-run --offline failed (lockfile drift or corrupted bun.lock):\n${clean.stderr || clean.stdout}`
  );

  // 2. Negative calibration A: incompatible dependency bump in package.json must fail frozen resolution
  const depBumpDrift = runIsolatedFrozenDryRun((tmpDir) => {
    const pkgPath = path.join(tmpDir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as PackageJsonContract;
    const deps = { ...(pkg.dependencies ?? {}), clsx: "^99.0.0" };
    fs.writeFileSync(pkgPath, JSON.stringify({ ...pkg, dependencies: deps }, null, 2));
  });
  assert.notEqual(
    depBumpDrift.status,
    0,
    "Calibration failed: bun --frozen-lockfile --dry-run must reject an un-locked dependency bump"
  );

  // 3. Negative calibration B: missing transitive package in bun.lock must fail frozen resolution
  const missingTransitiveDrift = runIsolatedFrozenDryRun((tmpDir) => {
    const lockPath = path.join(tmpDir, "bun.lock");
    const raw = fs.readFileSync(lockPath, "utf-8");
    const corrupted = raw.replace(/"csstype":\s*\[[^\n]+\n/, "");
    assert.notEqual(
      corrupted,
      raw,
      "Calibration setup expected transitive package 'csstype' in bun.lock"
    );
    fs.writeFileSync(lockPath, corrupted);
  });
  assert.notEqual(
    missingTransitiveDrift.status,
    0,
    "Calibration failed: bun --frozen-lockfile --dry-run must reject a corrupted transitive graph"
  );
});

interface FullPackageJsonContract extends PackageJsonContract {
  workspaces?: unknown;
  scripts?: Record<string, string>;
}

function collectTestFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTestFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      out.push(path.relative(REPO_ROOT, full).replace(/\\/g, "/"));
    }
  }
  return out.sort();
}

test("brand-assets stays an isolated standalone package (documented in BRAND_KIT.md, excluded from root workspaces)", () => {
  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8")
  ) as FullPackageJsonContract;

  // Root intentionally does NOT pull brand-assets into a Bun workspace
  if (Array.isArray(rootPkg.workspaces)) {
    assert.equal(
      rootPkg.workspaces.includes("brand-assets"),
      false,
      "brand-assets must remain a standalone package, not a root workspace member"
    );
  }

  const brandKitMd = fs.readFileSync(path.join(REPO_ROOT, "brand-assets", "BRAND_KIT.md"), "utf-8");
  assert.match(
    brandKitMd,
    /cd brand-assets[\r\n]+(?:>\s*)?bun install/,
    "brand-assets/BRAND_KIT.md must document standalone installation via `cd brand-assets && bun install`"
  );
  assert.doesNotMatch(
    brandKitMd,
    /\bnpm run\b/,
    "brand-assets/BRAND_KIT.md should use `bun run`, not stale `npm run` commands"
  );
});

test("scripts.test intentionally uses tsx --test (node:test) and covers 100% of *.test.ts files on disk", () => {
  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8")
  ) as FullPackageJsonContract;
  const testScript = rootPkg.scripts?.test ?? "";

  assert.match(
    testScript,
    /^tsx --test\s+/,
    "package.json scripts.test must invoke tsx --test (deliberate node:test runner contract)"
  );

  const scriptFiles = testScript
    .split(/\s+/)
    .filter((token) => token.endsWith(".test.ts"))
    .sort();
  const diskFiles = [
    ...collectTestFiles(path.join(REPO_ROOT, "src")),
    ...collectTestFiles(path.join(REPO_ROOT, "server")),
  ].sort();

  const missingFromScript = diskFiles.filter((f) => !scriptFiles.includes(f));
  const missingOnDisk = scriptFiles.filter((f) => !diskFiles.includes(f));

  assert.deepEqual(
    missingFromScript,
    [],
    `Test file(s) on disk missing from package.json scripts.test: ${missingFromScript.join(", ")}`
  );
  assert.deepEqual(
    missingOnDisk,
    [],
    `Non-existent test file(s) referenced in package.json scripts.test: ${missingOnDisk.join(", ")}`
  );
  assert.ok(diskFiles.length >= 46, `Expected >= 46 test suites, found ${diskFiles.length}`);
});

test("Cross-platform Rust CI matrix enforces live DPAPI (Windows), Apple Keychain (macOS), and Secret Service + headless fallback (Linux), documented in ENGINEERING_NOTES.md", () => {
  const rustCi = fs.readFileSync(
    path.join(REPO_ROOT, ".github/workflows/cross-platform-rust-tests.yml"),
    "utf-8"
  );
  assert.match(
    rustCi,
    /native_windows_dpapi_roundtrip_and_scope_isolation/,
    "cross-platform-rust-tests.yml must explicitly run and verify Windows live DPAPI roundtrip"
  );
  assert.match(
    rustCi,
    /keyring_slot_state_machine_handles_migration_readback_failure_and_unavailable/,
    "cross-platform-rust-tests.yml must explicitly verify KeyringSlot state machine on Windows"
  );
  assert.match(
    rustCi,
    /native_os_keyring_live_runtime_roundtrip_and_readback/,
    "cross-platform-rust-tests.yml must run live macOS/Linux OS keyring roundtrip"
  );
  assert.match(rustCi, /HIBI_REQUIRE_LIVE_KEYRING/, "cross-platform-rust-tests.yml must enforce HIBI_REQUIRE_LIVE_KEYRING");
  assert.match(rustCi, /HIBI_REQUIRE_HEADLESS_FALLBACK/, "cross-platform-rust-tests.yml must enforce HIBI_REQUIRE_HEADLESS_FALLBACK");

  const notesPath = path.join(REPO_ROOT, "docs", "ENGINEERING_NOTES.md");
  assert.equal(fs.existsSync(notesPath), true, "docs/ENGINEERING_NOTES.md must exist");
  const notes = fs.readFileSync(notesPath, "utf-8");
  assert.match(notes, /SRC_LIB_ACCENTED_LITERAL_MANIFEST/, "ENGINEERING_NOTES.md must document src/lib i18n ratchet");
  assert.match(notes, /native_windows_dpapi_roundtrip_and_scope_isolation/, "ENGINEERING_NOTES.md must document Windows DPAPI vs Unix keyring test design");
  assert.match(notes, /brand-assets\//, "ENGINEERING_NOTES.md must document brand-assets standalone package boundary");
  assert.match(notes, /tsx --test/, "ENGINEERING_NOTES.md must document intentional tsx --test / node:test runner retention");
  assert.match(notes, /HIBI_ERR:UPDATE_DOWNLOAD_CANCELLED/, "ENGINEERING_NOTES.md must document the Rust × i18n structured error-code boundary");
  assert.match(notes, /HIBI_ERR:UPDATE_DOWNLOAD_FAILED/, "ENGINEERING_NOTES.md must document HIBI_ERR:UPDATE_DOWNLOAD_FAILED");
  assert.match(notes, /HIBI_ERR:UPDATE_HTTP_STATUS/, "ENGINEERING_NOTES.md must document HIBI_ERR:UPDATE_HTTP_STATUS");
  assert.match(notes, /50 `\[HIBI_ERR:UPDATE_\*\]`/, "ENGINEERING_NOTES.md must document all 50 Rust updater error codes");
  assert.doesNotMatch(
    notes,
    /offline fallback release notes \(`githubUpdater\.ts`\)/,
    "ENGINEERING_NOTES.md must no longer classify githubUpdater.ts offline release notes as functional-linguistic-data"
  );

  // Verify 1:1 bijection between all [HIBI_ERR:UPDATE_*] codes in Rust updater.rs and TS RUST_UPDATER_ERROR_CODES
  const updaterRs = fs.readFileSync(path.join(REPO_ROOT, "src-tauri/src/updater.rs"), "utf-8");
  const prodUpdaterRs = updaterRs.split(/#\[cfg\(test\)\]/)[0] ?? updaterRs;
  const rustCodes = Array.from(
    new Set(
      Array.from(
        prodUpdaterRs.matchAll(/pub\s+const\s+ERR_UPDATE_[A-Z0-9_]+:\s*&str\s*=\s*"\[HIBI_ERR:(UPDATE_[A-Z0-9_]+)\]/g),
        (m) => m[1]
      )
    )
  ).sort();
  const tsCodes = Array.from(new Set(Object.values(RUST_UPDATER_ERROR_CODES))).sort();

  assert.equal(rustCodes.length, 50, `Expected 50 [HIBI_ERR:UPDATE_*] constants in updater.rs, found ${rustCodes.length}`);
  assert.deepEqual(
    rustCodes,
    tsCodes,
    "1:1 bijection violated between Rust updater.rs ERR_UPDATE_* codes and TS RUST_UPDATER_ERROR_CODES"
  );

  // Ensure zero unprefixed accented Portuguese user-facing error strings remain in production updater.rs
  const withoutInternalSpkiDecoder = prodUpdaterRs.replace(
    /fn\s+decode_ed25519_spki_base64[\s\S]*?\n\}/,
    ""
  );
  const accentRe = /[ãõçêôáéíóúâàÃÕÇÊÔÁÉÍÓÚÂÀ]/;
  const unprefixedErrors: string[] = [];
  const lines = withoutInternalSpkiDecoder.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("pub const ERR_UPDATE_")) continue;
    if (!accentRe.test(line)) continue;
    const windowText = lines.slice(Math.max(0, i - 3), Math.min(lines.length, i + 2)).join(" ");
    const looksLikeError = /\bErr\s*\(|st\.error\s*=\s*Some\(|map_err\s*\(/.test(windowText);
    const hasStructuredCode = /ERR_UPDATE_|\[HIBI_ERR:/.test(windowText);
    if (looksLikeError && !hasStructuredCode) {
      unprefixedErrors.push(`updater.rs:${i + 1}: ${trimmed}`);
    }
  }
  assert.deepEqual(
    unprefixedErrors,
    [],
    `Unprefixed Portuguese error string(s) found in src-tauri/src/updater.rs:\n${unprefixedErrors.join("\n")}`
  );
});

test("brand-assets standalone package manifest and isolated node_modules integrity", () => {
  const brandDir = path.join(REPO_ROOT, "brand-assets");
  const brandPkg = JSON.parse(
    fs.readFileSync(path.join(brandDir, "package.json"), "utf-8")
  ) as FullPackageJsonContract;

  assert.ok(brandPkg.scripts?.typecheck, "brand-assets/package.json must expose a typecheck script");
  assert.ok(brandPkg.scripts?.["build:assets"], "brand-assets/package.json must expose a build:assets script");
  assert.ok(brandPkg.scripts?.showcase, "brand-assets/package.json must expose a showcase script");

  const brandNodeModules = path.join(brandDir, "node_modules");
  if (fs.existsSync(brandNodeModules)) {
    const allBrandDeps = [
      ...Object.keys(brandPkg.dependencies ?? {}),
      ...Object.keys(brandPkg.devDependencies ?? {}),
    ];
    const missingFromIsolatedNodeModules: string[] = [];
    for (const dep of allBrandDeps) {
      const depPkgPath = path.join(brandNodeModules, ...dep.split("/"), "package.json");
      if (!fs.existsSync(depPkgPath)) {
        missingFromIsolatedNodeModules.push(dep);
      }
    }
    assert.deepEqual(
      missingFromIsolatedNodeModules,
      [],
      `brand-assets/node_modules exists on disk but is missing declared dependencies (run \`cd brand-assets && bun install\`): ${missingFromIsolatedNodeModules.join(", ")}`
    );
  }
});


