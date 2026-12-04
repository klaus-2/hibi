#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const INSTALLATION_FOOTER = `### Installation
- **Windows (Recommended, NSIS)**: download \`Hibi_*_x64-setup.exe\` (supports automatic updates and silent restart via Hibi).
- **Windows (Enterprise MSI)**: download \`Hibi_*_x64_en-US.msi\`.
- **macOS**: download \`Hibi_*.dmg\`.
- **Linux**: download \`Hibi_*.AppImage\` or \`Hibi_*.deb\`.

### Cryptographic Verification (Ed25519 + SHA-256)
All installers in this release are signed with **Ed25519** (\`HIBI-RELEASE-SIGNATURES.json\`, \`SHA256SUMS.txt.sig\`, and \`*.sig\`) and automatically verified by Hibi's updater before installation.`;

export function extractChangelogSection(markdown, version) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const headerPattern = new RegExp(`^##\\s*\\[${escapeRegExp(version)}\\]`);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (headerPattern.test(lines[i].trim())) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;

  const section = [lines[start].trim()];
  for (let i = start + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^##\s*\[/.test(trimmed)) break;
    section.push(lines[i]);
  }

  while (section.length > 0 && /^\[.*\]:\s+\S+$/.test(section[section.length - 1].trim())) {
    section.pop();
  }
  while (section.length > 0 && section[section.length - 1].trim() === "") {
    section.pop();
  }
  return section.join("\n");
}

export function buildReleaseNotes(markdown, tag) {
  const version = String(tag || "").trim().replace(/^v/, "");
  if (!version) {
    throw new Error("A release tag is required (e.g. --tag v1.0.1).");
  }
  const section = extractChangelogSection(markdown, version);
  if (!section) {
    throw new Error(
      `CHANGELOG.md has no "## [${version}]" section. Refusing to publish a release without its changelog.`
    );
  }
  return `${section}\n\n${INSTALLATION_FOOTER}\n`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const eq = token.indexOf("=");
    if (eq >= 0) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function runCli() {
  const root = process.cwd();
  const flags = parseArgs(process.argv.slice(2));
  const tag = typeof flags.tag === "string" ? flags.tag : "";
  const changelogPath = path.resolve(
    root,
    typeof flags.changelog === "string" ? flags.changelog : "CHANGELOG.md"
  );
  const markdown = fs.readFileSync(changelogPath, "utf8");
  const notes = buildReleaseNotes(markdown, tag);

  if (typeof flags.out === "string") {
    fs.writeFileSync(path.resolve(root, flags.out), notes);
    console.log(`Release notes for ${tag} written to ${flags.out}`);
  } else {
    process.stdout.write(notes);
  }
}

const invokedDirectly =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  try {
    runCli();
  } catch (error) {
    console.error(`[release-notes] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
