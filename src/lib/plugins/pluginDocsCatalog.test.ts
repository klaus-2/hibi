import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PLUGIN_DOCS_MANIFEST,
  computePluginDocsBytes,
  formatBytesCompact,
  isSafeRelativeDocHref,
  parsePluginDocsBundle,
  resolveInternalDocLink,
  searchPluginDocs,
} from "./pluginDocsCatalog";
import { parseInlineMarkdown } from "../githubUpdater";
import type { PluginDocEntry } from "./pluginTypes";

const REPO_ROOT = path.resolve(process.cwd());
const DOCS_DIR = path.join(REPO_ROOT, "docs", "plugins");
const SDK_PATH = path.join(REPO_ROOT, "src", "lib", "plugins", "sdk", "hibi-plugin-sdk.d.ts");
const RUST_DOCS_MOD = path.join(REPO_ROOT, "src-tauri", "src", "plugin_docs.rs");

function loadDocsFromDisk(): { docs: PluginDocEntry[]; sdkTypes: string } {
  const docs: PluginDocEntry[] = PLUGIN_DOCS_MANIFEST.map((entry) => ({
    ...entry,
    content: fs.readFileSync(path.join(DOCS_DIR, entry.fileName), "utf-8"),
  }));
  const sdkTypes = fs.readFileSync(SDK_PATH, "utf-8");
  return { docs, sdkTypes };
}

describe("pluginDocsCatalog — embedded binary & bundle source-of-truth integrity", () => {
  it("verifies every manifest .md file, SDK .d.ts, and Rust include_str! binding exist and stay in sync", () => {
    const { docs, sdkTypes } = loadDocsFromDisk();
    const rustSource = fs.readFileSync(RUST_DOCS_MOD, "utf-8");

    assert.equal(docs.length, 5);
    assert.ok(sdkTypes.includes("HibiPluginApiV1"));
    assert.ok(rustSource.includes('include_str!("../../src/lib/plugins/sdk/hibi-plugin-sdk.d.ts")'));

    for (const doc of docs) {
      assert.ok(doc.content.trim().length > 200, `${doc.fileName} should have real content`);
      assert.ok(
        rustSource.includes(`include_str!("../../docs/plugins/${doc.fileName}")`),
        `src-tauri/src/plugin_docs.rs must embed ${doc.fileName} via include_str!`
      );
    }

    const totalBytes = computePluginDocsBytes(docs, sdkTypes);
    assert.ok(totalBytes > 15_000);
    assert.match(formatBytesCompact(totalBytes), /^\d+\.\d KB$/);
  });

  it("ensures every relative .md link inside docs/plugins/*.md resolves to a valid embedded slug", () => {
    const { docs } = loadDocsFromDisk();
    const relLinkRe = /\[[^\]]+\]\((\.\/[^)\s]+)\)/g;
    let totalChecked = 0;

    for (const doc of docs) {
      for (const match of doc.content.matchAll(relLinkRe)) {
        const href = match[1];
        totalChecked += 1;
        assert.equal(isSafeRelativeDocHref(href), true, `Unsafe link ${href} in ${doc.fileName}`);
        const resolved = resolveInternalDocLink(href, docs);
        assert.ok(resolved, `Unresolved relative doc link ${href} in ${doc.fileName}`);
      }
    }
    assert.ok(totalChecked >= 4, "Expected cross-links in README.md and SUBMITTING_PR.md");
  });

  it("rejects traversal and unsafe schemes in relative doc href checks", () => {
    const { docs } = loadDocsFromDisk();
    assert.equal(isSafeRelativeDocHref("./GETTING_STARTED.md"), true);
    assert.equal(isSafeRelativeDocHref("API_REFERENCE.md#hooks"), true);
    assert.equal(isSafeRelativeDocHref("../Cargo.toml"), false);
    assert.equal(isSafeRelativeDocHref("javascript:alert(1)"), false);
    assert.equal(isSafeRelativeDocHref("https://example.com/foo.md"), false);

    assert.equal(resolveInternalDocLink("./GETTING_STARTED.md", docs), "getting-started");
    assert.equal(resolveInternalDocLink("API_REFERENCE.md#hooks", docs), "api-reference");
    assert.equal(resolveInternalDocLink("hibi-plugin-sdk.d.ts", docs), "sdk-types");
    assert.equal(resolveInternalDocLink("../secret.md", docs), null);
  });

  it("validates Rust embedded-binary payloads and rejects malformed responses", () => {
    const { docs, sdkTypes } = loadDocsFromDisk();
    const parsed = parsePluginDocsBundle({
      docs,
      sdkTypes,
      source: "embedded-binary",
      apiVersion: "1.2.0",
      totalBytes: computePluginDocsBytes(docs, sdkTypes),
    });

    assert.ok(parsed);
    assert.equal(parsed.source, "embedded-binary");
    assert.equal(parsed.docs.length, 5);
    assert.equal(parsed.apiVersion, "1.2.0");

    assert.equal(parsePluginDocsBundle(null), null);
    assert.equal(parsePluginDocsBundle({ docs: [] }), null);
    assert.equal(parsePluginDocsBundle({ docs: [{ slug: "bad" }] }), null);
  });

  it("performs case-insensitive offline full-text search with match counts and snippets", () => {
    const { docs } = loadDocsFromDisk();
    const hits = searchPluginDocs(docs, "Ed25519");
    assert.ok(hits.length >= 2);
    assert.ok(hits.some((h) => h.slug === "security"));
    assert.ok(hits.every((h) => h.matchCount > 0 && h.snippet.length > 0));
    assert.deepEqual(searchPluginDocs(docs, "   "), []);
  });

  it("parses bold-wrapped relative .md links only when allowRelativeDocLinks is enabled", () => {
    const md = "**[Getting Started](./GETTING_STARTED.md)** — quick guide";

    const enabled = parseInlineMarkdown(md, { allowRelativeDocLinks: true });
    assert.equal(enabled[0]?.type, "link");
    if (enabled[0]?.type === "link") {
      assert.equal(enabled[0].label, "Getting Started");
      assert.equal(enabled[0].href, "./GETTING_STARTED.md");
      assert.equal(enabled[0].bold, true);
    }

    const strictDefault = parseInlineMarkdown(md);
    assert.equal(strictDefault[0]?.type, "bold");
    if (strictDefault[0]?.type === "bold") {
      assert.equal(strictDefault[0].text, "Getting Started");
    }
  });
});
