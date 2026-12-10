import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { DEFAULT_HIBI_THEME } from "@/types/hibi";
import {
  ALL_PLUGIN_HOOKS,
  ALL_PLUGIN_PERMISSIONS,
  HIBI_PLUGIN_API_VERSION,
} from "@/lib/plugins/pluginTypes";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const SKIPPED_DIRS = new Set(["node_modules", "dist", "target", ".git", ".dist-showcase"]);

function walkFiles(dir: string, predicate: (relPath: string, name: string) => boolean): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      results.push(...walkFiles(full, predicate));
    } else if (entry.isFile()) {
      const rel = path.relative(REPO_ROOT, full).replace(/\\/g, "/");
      if (predicate(rel, entry.name)) {
        results.push(full);
      }
    }
  }

  return results.sort();
}

/**
 * Existing browser/Tauri global window & JSON interop boundaries where double-casts
 * exist today. Ratchet prevents adding `as unknown as` to any new production module.
 */
const ALLOWED_PROD_DOUBLE_CAST_FILES = new Set([
  "src/components/ocr/ContinuousOcrOverlay.tsx",
  "src/lib/plugins/pluginDocsLoader.ts",
  "src/lib/plugins/pluginManager.ts",
  "src/lib/runtime/rustBackendBridge.ts",
  "src/lib/tauri.ts",
  "src/lib/voices/voiceSupport.ts",
  "src/store/HibiStoreRuntime.tsx",
  "src/theme/hibiTheme.ts",
  "src/windows/MainWindow.tsx",
]);

test("TypeScript AST policy: zero `any`, zero @ts-ignore/@ts-expect-error/@ts-nocheck, and ratcheted double-casts across src/ and server/", () => {
  const tsFiles = [
    ...walkFiles(path.join(REPO_ROOT, "src"), (_rel, name) => name.endsWith(".ts") || name.endsWith(".tsx")),
    ...walkFiles(path.join(REPO_ROOT, "server"), (_rel, name) => name.endsWith(".ts") || name.endsWith(".tsx")),
  ];

  const anyViolations: string[] = [];
  const directiveViolations: string[] = [];
  const doubleCastViolations: string[] = [];

  for (const fullPath of tsFiles) {
    const rel = path.relative(REPO_ROOT, fullPath).replace(/\\/g, "/");
    const isTestFile = rel.endsWith(".test.ts") || rel.endsWith(".test.tsx");
    const sourceText = fs.readFileSync(fullPath, "utf-8");
    const scriptKind = rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(rel, sourceText, ts.ScriptTarget.ESNext, true, scriptKind);

    const visit = (node: ts.Node) => {
      if (node.kind === ts.SyntaxKind.AnyKeyword) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        anyViolations.push(`${rel}:${pos.line + 1}:${pos.character + 1}`);
      }

      if (
        !isTestFile &&
        !ALLOWED_PROD_DOUBLE_CAST_FILES.has(rel) &&
        ts.isAsExpression(node) &&
        ts.isAsExpression(node.expression) &&
        node.expression.type.kind === ts.SyntaxKind.UnknownKeyword
      ) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        doubleCastViolations.push(`${rel}:${pos.line + 1}:${pos.character + 1}`);
      }

      ts.forEachChild(node, visit);
    };
    visit(sf);

    const lines = sourceText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (/(?:\/\/|\/\*)\s*@ts-(?:ignore|expect-error|nocheck)\b/.test(lines[i])) {
        directiveViolations.push(`${rel}:${i + 1}`);
      }
    }
  }

  assert.deepEqual(
    anyViolations,
    [],
    `Explicit \`any\` is forbidden in src/ and server/:\n${anyViolations.join("\n")}`
  );
  assert.deepEqual(
    directiveViolations,
    [],
    `@ts-ignore / @ts-expect-error / @ts-nocheck directives are forbidden:\n${directiveViolations.join("\n")}`
  );
  assert.deepEqual(
    doubleCastViolations,
    [],
    `New \`as unknown as\` blind casts are forbidden in production code:\n${doubleCastViolations.join("\n")}`
  );
});

test("Secret hygiene policy: zero hardcoded API keys, tokens, or private keys in source and scripts", () => {
  const secretPatterns: ReadonlyArray<{ name: string; re: RegExp }> = [
    { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    { name: "OpenAI-style secret key", re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{24,}\b/ },
    { name: "GitHub personal access token", re: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{36}\b/ },
    { name: "GitHub fine-grained PAT", re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
    { name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
    { name: "Private key PEM block", re: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
  ];

  const scanDirs = ["src", "server", "src-tauri/src", "scripts"];
  const violations: string[] = [];

  for (const dirRel of scanDirs) {
    const files = walkFiles(path.join(REPO_ROOT, dirRel), (rel, name) => {
      if (name.endsWith(".test.ts") || name.endsWith(".test.tsx")) return false;
      if (rel.endsWith(".pem") && rel.includes("public-key")) return false;
      return /\.(ts|tsx|js|mjs|cjs|rs|json|toml)$/.test(name);
    });

    for (const fullPath of files) {
      const rel = path.relative(REPO_ROOT, fullPath).replace(/\\/g, "/");
      const content = fs.readFileSync(fullPath, "utf-8");
      for (const { name, re } of secretPatterns) {
        if (re.test(content)) {
          violations.push(`${rel} matched ${name}`);
        }
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Hardcoded secret or private key pattern detected:\n${violations.join("\n")}`
  );
});

test("Brand & Mascot SVG contract: zero pure #000000 outlines, canonical 256x256 viewBox, and all 10 poses + stickers present", () => {
  const expectedPoses = [
    "idle",
    "wave",
    "peek",
    "translate",
    "media",
    "live",
    "water",
    "sleep",
    "confused",
    "celebrate",
  ] as const;

  const mascotDir = path.join(REPO_ROOT, "brand-assets/svg/mascot");
  const pureBlackRe = /#000000\b|#000(?![0-9a-fA-F])/i;

  for (const pose of expectedPoses) {
    const basePath = path.join(mascotDir, `hibi-${pose}.svg`);
    const stickerPath = path.join(mascotDir, `hibi-${pose}-sticker.svg`);

    assert.equal(fs.existsSync(basePath), true, `Missing mascot SVG: hibi-${pose}.svg`);
    assert.equal(fs.existsSync(stickerPath), true, `Missing sticker SVG: hibi-${pose}-sticker.svg`);

    const baseSvg = fs.readFileSync(basePath, "utf-8");
    const stickerSvg = fs.readFileSync(stickerPath, "utf-8");

    assert.match(baseSvg, /viewBox="0 0 256 256"/, `hibi-${pose}.svg must use 0 0 256 256 viewBox`);
    assert.match(baseSvg, /#2A2338/i, `hibi-${pose}.svg must use Plum Ink (#2A2338)`);
    assert.doesNotMatch(baseSvg, pureBlackRe, `hibi-${pose}.svg must never use pure #000000`);
    assert.doesNotMatch(stickerSvg, pureBlackRe, `hibi-${pose}-sticker.svg must never use pure #000000`);
    assert.match(
      stickerSvg,
      /stroke-width="20"/,
      `hibi-${pose}-sticker.svg must include the 20px white die-cut sticker outline`
    );
  }

  const brandReactFiles = walkFiles(
    path.join(REPO_ROOT, "brand-assets/react/src"),
    (_rel, name) => name.endsWith(".ts") || name.endsWith(".tsx")
  );
  for (const file of brandReactFiles) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    const content = fs.readFileSync(file, "utf-8");
    assert.doesNotMatch(content, pureBlackRe, `${rel} must use Plum Ink (#2A2338), never pure #000000`);
  }
});

test("Documentation drift guard: referenced package scripts, relative file links, default surface, and plugin API tables stay in sync with code", () => {
  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8")
  ) as { scripts?: Record<string, string> };
  const rootScripts = new Set(Object.keys(rootPkg.scripts ?? {}));

  const rootDocs = [
    "README.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "SUPPORT.md",
    "docs/ENGINEERING_NOTES.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
  ];

  const missingScripts: string[] = [];
  const brokenLinks: string[] = [];

  for (const docRel of rootDocs) {
    const full = path.join(REPO_ROOT, docRel);
    assert.equal(fs.existsSync(full), true, `Expected doc file to exist: ${docRel}`);
    const content = fs.readFileSync(full, "utf-8");

    for (const m of content.matchAll(/\b(?:bun|npm)\s+run\s+([a-zA-Z0-9:_-]+)/g)) {
      const scriptName = m[1];
      if (!rootScripts.has(scriptName)) {
        missingScripts.push(`${docRel}: references unknown script \`${scriptName}\``);
      }
    }

    for (const m of content.matchAll(/\[[^\]]+\]\(([^)\s#]+)(?:#[^)\s]*)?\)/g)) {
      const href = m[1];
      if (/^(?:https?:|mailto:|#)/i.test(href)) continue;
      const target = path.resolve(path.dirname(full), href);
      if (!fs.existsSync(target)) {
        brokenLinks.push(`${docRel}: broken local link -> ${href}`);
      }
    }
  }

  assert.deepEqual(
    missingScripts,
    [],
    `Documentation references non-existent root package.json script(s):\n${missingScripts.join("\n")}`
  );
  assert.deepEqual(
    brokenLinks,
    [],
    `Documentation contains broken local file link(s):\n${brokenLinks.join("\n")}`
  );

  // Verify brand-assets/BRAND_KIT.md only references scripts that exist in brand-assets/package.json
  const brandPkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "brand-assets/package.json"), "utf-8")
  ) as { scripts?: Record<string, string> };
  const brandScripts = new Set(Object.keys(brandPkg.scripts ?? {}));
  const brandKit = fs.readFileSync(path.join(REPO_ROOT, "brand-assets/BRAND_KIT.md"), "utf-8");
  for (const m of brandKit.matchAll(/\bbun\s+run\s+([a-zA-Z0-9:_-]+)/g)) {
    assert.equal(
      brandScripts.has(m[1]),
      true,
      `brand-assets/BRAND_KIT.md references unknown brand-assets script \`${m[1]}\``
    );
  }

  // README must not contradict DEFAULT_HIBI_THEME.surface
  const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf-8");
  assert.equal(DEFAULT_HIBI_THEME.surface, "graphite");
  assert.doesNotMatch(
    readme,
    /Cozy Dark\*\*\s*\*\(default\)\*/i,
    "README.md must not claim Cozy Dark is the default surface (DEFAULT_HIBI_THEME.surface is graphite)"
  );

  // Runtime-embedded plugin docs must stay aligned with SDK version, permissions, and hook names
  const apiRef = fs.readFileSync(path.join(REPO_ROOT, "docs/plugins/API_REFERENCE.md"), "utf-8");
  const secDoc = fs.readFileSync(path.join(REPO_ROOT, "docs/plugins/SECURITY_AND_PERMISSIONS.md"), "utf-8");
  assert.ok(
    apiRef.includes(HIBI_PLUGIN_API_VERSION),
    `docs/plugins/API_REFERENCE.md must reference HIBI_PLUGIN_API_VERSION (${HIBI_PLUGIN_API_VERSION})`
  );
  for (const perm of ALL_PLUGIN_PERMISSIONS) {
    assert.ok(
      secDoc.includes(`\`${perm}\``),
      `docs/plugins/SECURITY_AND_PERMISSIONS.md missing permission \`${perm}\``
    );
  }
  const expectedHookExports: Record<(typeof ALL_PLUGIN_HOOKS)[number], string> = {
    transform: "onTransform",
    preprocess: "onPreProcess",
    postprocess: "onPostProcess",
    command: "onCommand",
    tts: "onTTS",
    ocr: "onOCR",
  };
  for (const hook of ALL_PLUGIN_HOOKS) {
    const fnName = expectedHookExports[hook];
    assert.ok(
      apiRef.includes(`module.exports.${fnName}`),
      `docs/plugins/API_REFERENCE.md missing hook export module.exports.${fnName}`
    );
  }
});

test("CI workflow enforces lint, test, plugin:validate, and build on PRs and pushes", () => {
  const ciPath = path.join(REPO_ROOT, ".github/workflows/ci.yml");
  assert.equal(fs.existsSync(ciPath), true, ".github/workflows/ci.yml must exist");
  const ci = fs.readFileSync(ciPath, "utf-8");
  assert.match(ci, /pull_request:/, "ci.yml must trigger on pull_request");
  assert.match(ci, /bun install --frozen-lockfile/, "ci.yml must install with --frozen-lockfile");
  assert.match(ci, /bun run lint/, "ci.yml must run bun run lint");
  assert.match(ci, /bun run test/, "ci.yml must run bun run test");
  assert.match(ci, /bun run plugin:validate/, "ci.yml must run bun run plugin:validate");
  assert.match(ci, /bun run build/, "ci.yml must run bun run build");
});
