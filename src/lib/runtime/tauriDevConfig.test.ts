import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

interface TauriBuildConfig {
  beforeDevCommand?: unknown;
  devUrl?: unknown;
  beforeBuildCommand?: unknown;
  frontendDist?: unknown;
}

interface TauriConfigFile {
  build?: TauriBuildConfig;
}

interface PackageJsonFile {
  scripts?: Record<string, string>;
}

function readJsonFile<T>(relativePath: string): T {
  const raw = fs.readFileSync(path.join(REPO_ROOT, relativePath), "utf-8");
  return JSON.parse(raw) as T;
}

function parsePackageScriptName(command: string): string | null {
  const match = command.trim().match(/^bun\s+run\s+([A-Za-z0-9:_-]+)$/);
  return match ? match[1] : null;
}

function extractVitePortFromScript(scriptBody: string): number | null {
  const match = scriptBody.match(/--port(?:=|\s+)(\d{2,5})\b/);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : null;
}

test("Tauri devUrl matches dedicated beforeDevCommand Vite port without booting Express", () => {
  const tauriConf = readJsonFile<TauriConfigFile>("src-tauri/tauri.conf.json");
  const pkg = readJsonFile<PackageJsonFile>("package.json");

  assert.ok(tauriConf.build, "tauri.conf.json must define build config");
  assert.equal(typeof tauriConf.build.devUrl, "string");
  assert.equal(typeof tauriConf.build.beforeDevCommand, "string");

  const devUrl = new URL(tauriConf.build.devUrl as string);
  assert.equal(devUrl.protocol, "http:");
  assert.equal(devUrl.hostname, "localhost");
  const devUrlPort = Number.parseInt(devUrl.port, 10);
  assert.equal(devUrlPort, 1420, "Tauri devUrl should use dedicated desktop dev port 1420");

  const beforeDevCmd = tauriConf.build.beforeDevCommand as string;
  const scriptName = parsePackageScriptName(beforeDevCmd);
  assert.ok(scriptName, `beforeDevCommand must invoke a bun package.json script, got: ${beforeDevCmd}`);

  const scriptBody = pkg.scripts?.[scriptName];
  assert.ok(scriptBody, `package.json must define scripts["${scriptName}"]`);

  // Must use pure Vite (zero Express server.ts dependency in desktop dev)
  assert.match(scriptBody, /\bvite\b/, "Tauri dev script must launch Vite directly");
  assert.doesNotMatch(
    scriptBody,
    /server\.ts/,
    "Tauri dev script must not launch Express server.ts"
  );

  // Port in script must match devUrl exactly and enforce --strictPort
  const scriptPort = extractVitePortFromScript(scriptBody);
  assert.equal(
    scriptPort,
    devUrlPort,
    `Vite script port (${String(scriptPort)}) must match tauri.conf.json devUrl port (${devUrlPort})`
  );
  assert.match(
    scriptBody,
    /--strictPort\b/,
    "Tauri dev script must pass --strictPort so Vite never drifts from devUrl"
  );

  // Must not collide with Express web preview port (3000)
  assert.notEqual(devUrlPort, 3000, "Tauri dev port should stay isolated from Express web preview port 3000");
  assert.equal(pkg.scripts?.dev, "tsx server.ts", "Web preview dev script must remain tsx server.ts");
});

test("Tauri beforeBuildCommand and frontendDist match Vite production output", () => {
  const tauriConf = readJsonFile<TauriConfigFile>("src-tauri/tauri.conf.json");
  const pkg = readJsonFile<PackageJsonFile>("package.json");

  assert.ok(tauriConf.build);
  const beforeBuildCmd = String(tauriConf.build.beforeBuildCommand ?? "");
  const scriptName = parsePackageScriptName(beforeBuildCmd);
  assert.ok(scriptName && pkg.scripts?.[scriptName], `beforeBuildCommand script must exist: ${beforeBuildCmd}`);
  assert.equal(tauriConf.build.frontendDist, "../dist");
});

test("vite.config.ts applies Tauri v2 watch ignore, envPrefix, and TAURI_DEV_HOST support", () => {
  const viteConfigSrc = fs.readFileSync(path.join(REPO_ROOT, "vite.config.ts"), "utf-8");

  assert.match(viteConfigSrc, /\*\*\/src-tauri\/\*\*/, "vite.config.ts should ignore src-tauri watch changes");
  assert.match(viteConfigSrc, /TAURI_DEV_HOST/, "vite.config.ts should support TAURI_DEV_HOST for remote/mobile dev");
  assert.match(viteConfigSrc, /TAURI_ENV_\*/, "vite.config.ts should expose TAURI_ENV_* envPrefix");
  assert.match(viteConfigSrc, /strictPort/, "vite.config.ts should configure strictPort for Tauri dev");
});
