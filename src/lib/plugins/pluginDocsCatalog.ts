import {
  HIBI_PLUGIN_API_VERSION,
  type PluginDocEntry,
  type PluginDocSearchMatch,
  type PluginDocSource,
  type PluginDocsBundle,
} from "./pluginTypes";
import { translateNow } from "@/lib/i18n/i18nEngine";

export interface PluginDocManifestItem {
  readonly slug: string;
  readonly fileName: string;
  readonly title: string;
  readonly summary: string;
}

/**
 * Single source of truth for all embedded community plugin documentation guides.
 * Must stay aligned with `EMBEDDED_PLUGIN_DOCS` in `src-tauri/src/plugin_docs.rs`.
 */
export const PLUGIN_DOCS_MANIFEST: ReadonlyArray<PluginDocManifestItem> = [
  {
    slug: "overview",
    fileName: "README.md",
    title: "Platform Overview",
    summary: "Plugin architecture, Verified vs. Sideloaded trust model, and documentation index.",
  },
  {
    slug: "getting-started",
    fileName: "GETTING_STARTED.md",
    title: "Getting Started & Local Testing",
    summary: "Create, test in the isolated Sandbox, and sideload your plugin in minutes.",
  },
  {
    slug: "api-reference",
    fileName: "API_REFERENCE.md",
    title: "API Reference v1.2.0",
    summary: "Manifest v1 contract, lifecycle hooks, hibi.* namespace, and SemVer compatibility.",
  },
  {
    slug: "security",
    fileName: "SECURITY_AND_PERMISSIONS.md",
    title: "Security, Sandbox & Permissions",
    summary: "Web Worker isolation, Ed25519 + SHA-256 signing, scopes, and Restricted Mode.",
  },
  {
    slug: "submitting-pr",
    fileName: "SUBMITTING_PR.md",
    title: "Publishing to the Official Store (PR)",
    summary: "How to open a GitHub Pull Request, pass CI validation, and ship in upcoming releases.",
  },
];

const PLUGIN_DOC_I18N_KEYS: Record<string, { titleKey: string; summaryKey: string }> = {
  overview: {
    titleKey: "ui_plugins.doc_overview_title",
    summaryKey: "ui_plugins.doc_overview_summary",
  },
  "getting-started": {
    titleKey: "ui_plugins.doc_getting_started_title",
    summaryKey: "ui_plugins.doc_getting_started_summary",
  },
  "api-reference": {
    titleKey: "ui_plugins.doc_api_reference_title",
    summaryKey: "ui_plugins.doc_api_reference_summary",
  },
  security: {
    titleKey: "ui_plugins.doc_security_title",
    summaryKey: "ui_plugins.doc_security_summary",
  },
  "submitting-pr": {
    titleKey: "ui_plugins.doc_submitting_pr_title",
    summaryKey: "ui_plugins.doc_submitting_pr_summary",
  },
};

export function getLocalizedPluginDocMeta(
  doc: Pick<PluginDocManifestItem, "slug" | "title" | "summary">
): { title: string; summary: string } {
  const keys = PLUGIN_DOC_I18N_KEYS[doc.slug];
  if (!keys) {
    return { title: doc.title, summary: doc.summary };
  }
  return {
    title: translateNow(keys.titleKey, undefined, doc.title),
    summary: translateNow(keys.summaryKey, undefined, doc.summary),
  };
}

const VALID_DOC_SOURCES = new Set<PluginDocSource>([
  "embedded-binary",
  "embedded-bundle",
  "server-fs",
]);

const SAFE_RELATIVE_DOC_HREF_RE = /^(?:\.\/)?[A-Za-z0-9_-]+\.md(?:#[A-Za-z0-9_-]+)?$/;

export function isSafeRelativeDocHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || trimmed.includes("..")) return false;
  return SAFE_RELATIVE_DOC_HREF_RE.test(trimmed);
}

/**
 * Resolves an internal Markdown link (e.g. `./GETTING_STARTED.md`, `API_REFERENCE.md#hooks`,
 * or `hibi-plugin-sdk.d.ts`) to a viewer slug (`getting-started`, `sdk-types`, etc.).
 */
export function resolveInternalDocLink(
  href: string,
  docs: ReadonlyArray<PluginDocEntry>
): string | null {
  const cleaned = href.trim().replace(/^\.\//, "").split("#")[0]?.trim() ?? "";
  if (!cleaned || cleaned.includes("..")) return null;

  if (cleaned.toLowerCase().endsWith("hibi-plugin-sdk.d.ts")) {
    return "sdk-types";
  }

  const lower = cleaned.toLowerCase();
  const match = docs.find(
    (d) => d.fileName.toLowerCase() === lower || d.slug.toLowerCase() === lower
  );
  return match ? match.slug : null;
}

export function computePluginDocsBytes(
  docs: ReadonlyArray<Pick<PluginDocEntry, "content">>,
  sdkTypes: string
): number {
  const encoder = new TextEncoder();
  let total = encoder.encode(sdkTypes).byteLength;
  for (const doc of docs) {
    total += encoder.encode(doc.content).byteLength;
  }
  return total;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Validates and narrows an untrusted payload returned by Rust `get_plugin_docs` or `/api/plugins/docs`.
 */
export function parsePluginDocsBundle(raw: unknown): PluginDocsBundle | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.docs)) return null;

  const docs: PluginDocEntry[] = [];
  const seenSlugs = new Set<string>();

  for (const item of obj.docs) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const slug = typeof rec.slug === "string" ? rec.slug.trim() : "";
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const summary = typeof rec.summary === "string" ? rec.summary.trim() : "";
    const fileName = typeof rec.fileName === "string" ? rec.fileName.trim() : "";
    const content = typeof rec.content === "string" ? rec.content : "";

    if (!slug || !title || !fileName || !content.trim() || seenSlugs.has(slug)) {
      continue;
    }
    seenSlugs.add(slug);
    docs.push({ slug, title, summary, fileName, content });
  }

  if (docs.length === 0) return null;

  const sdkTypes = typeof obj.sdkTypes === "string" ? obj.sdkTypes : "";
  const rawSource = typeof obj.source === "string" ? obj.source : "";
  const source: PluginDocSource = VALID_DOC_SOURCES.has(rawSource as PluginDocSource)
    ? (rawSource as PluginDocSource)
    : "embedded-binary";
  const apiVersion =
    typeof obj.apiVersion === "string" && obj.apiVersion.trim()
      ? obj.apiVersion.trim()
      : HIBI_PLUGIN_API_VERSION;
  const totalBytes =
    typeof obj.totalBytes === "number" && Number.isFinite(obj.totalBytes) && obj.totalBytes > 0
      ? Math.round(obj.totalBytes)
      : computePluginDocsBytes(docs, sdkTypes);

  return {
    docs,
    sdkTypes,
    source,
    apiVersion,
    totalBytes,
  };
}

function extractLineSnippet(content: string, needleLower: string): string | null {
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("```") || trimmed === "---") continue;
    if (trimmed.toLowerCase().includes(needleLower)) {
      const clean = trimmed
        .replace(/^#+\s*/, "")
        .replace(/[*`]/g, "")
        .trim();
      return clean.length > 120 ? `${clean.slice(0, 120)}…` : clean;
    }
  }
  return null;
}

/**
 * Full-text offline search across embedded plugin docs (titles, summaries, filenames, and body).
 */
export function searchPluginDocs(
  docs: ReadonlyArray<PluginDocEntry>,
  query: string
): PluginDocSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const matches: PluginDocSearchMatch[] = [];

  for (const doc of docs) {
    const titleLower = doc.title.toLowerCase();
    const summaryLower = doc.summary.toLowerCase();
    const fileLower = doc.fileName.toLowerCase();
    const contentLower = doc.content.toLowerCase();

    let bodyCount = 0;
    let offset = 0;
    while (offset < contentLower.length) {
      const idx = contentLower.indexOf(needle, offset);
      if (idx < 0) break;
      bodyCount += 1;
      offset = idx + needle.length;
    }

    const metaBonus =
      (titleLower.includes(needle) ? 3 : 0) +
      (summaryLower.includes(needle) ? 2 : 0) +
      (fileLower.includes(needle) ? 1 : 0);

    const matchCount = bodyCount + metaBonus;
    if (matchCount === 0) continue;

    matches.push({
      slug: doc.slug,
      title: doc.title,
      fileName: doc.fileName,
      matchCount,
      snippet: extractLineSnippet(doc.content, needle) ?? doc.summary,
    });
  }

  return matches.sort((a, b) => b.matchCount - a.matchCount);
}
