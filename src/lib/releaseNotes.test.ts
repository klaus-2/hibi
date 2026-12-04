import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { APP_VERSION } from "@/lib/githubUpdater";
import { HIBI_HOST_APP_VERSION } from "@/lib/plugins/pluginTypes";

const ROOT = path.resolve(import.meta.dirname, "..", "..");

function readPackageJson(): { version: string } {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string };
}

function runReleaseNotes(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, "scripts", "release-notes.mjs"), ...args], {
    encoding: "utf-8",
    cwd: ROOT,
    timeout: 15_000,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

describe("app version — single source of truth", () => {
  it("keeps the frontend version constants in sync with package.json", () => {
    const expected = readPackageJson().version;
    assert.equal(
      APP_VERSION,
      expected,
      "APP_VERSION in src/lib/githubUpdater.ts must match package.json"
    );
    assert.equal(
      HIBI_HOST_APP_VERSION,
      expected,
      "HIBI_HOST_APP_VERSION in src/lib/plugins/pluginTypes.ts must match package.json"
    );
  });
});

describe("release notes — the real changelog of the released tag", () => {
  it("renders the CHANGELOG entry of the tag so the app's What's New shows real changes", () => {
    const version = readPackageJson().version;
    const result = runReleaseNotes(["--tag", `v${version}`]);
    assert.equal(result.status, 0, `release-notes.mjs failed: ${result.stderr}`);

    const changelog = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
    const heading = `## [${version}]`;
    assert.ok(changelog.includes(heading), `CHANGELOG.md must have a "${heading}" section`);

    assert.ok(
      result.stdout.startsWith(heading),
      `the release body must start with "${heading}", got: ${result.stdout.slice(0, 120)}`
    );
    assert.ok(
      !result.stdout.includes("What's New & Improvements"),
      "the release body must not use the generic template"
    );

    assert.ok(result.stdout.includes("### Installation"));
    assert.ok(result.stdout.includes("### Cryptographic Verification (Ed25519 + SHA-256)"));
  });

  it("fails closed when the tag has no changelog section", () => {
    const result = runReleaseNotes(["--tag", "v99.99.99"]);
    assert.notEqual(result.status, 0, "a tag without a changelog section must fail");
    assert.match(result.stderr, /no "## \[99\.99\.99\]" section/);
  });
});
