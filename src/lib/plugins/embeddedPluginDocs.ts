import readmeMd from "@plugin-docs/README.md?raw";
import gettingStartedMd from "@plugin-docs/GETTING_STARTED.md?raw";
import apiReferenceMd from "@plugin-docs/API_REFERENCE.md?raw";
import securityMd from "@plugin-docs/SECURITY_AND_PERMISSIONS.md?raw";
import submittingPrMd from "@plugin-docs/SUBMITTING_PR.md?raw";
import sdkTypesRaw from "./sdk/hibi-plugin-sdk.d.ts?raw";
import {
  HIBI_PLUGIN_API_VERSION,
  type PluginDocEntry,
  type PluginDocsBundle,
} from "./pluginTypes";
import { PLUGIN_DOCS_MANIFEST, computePluginDocsBytes } from "./pluginDocsCatalog";

const RAW_CONTENT_BY_FILE: Readonly<Record<string, string>> = {
  "README.md": readmeMd,
  "GETTING_STARTED.md": gettingStartedMd,
  "API_REFERENCE.md": apiReferenceMd,
  "SECURITY_AND_PERMISSIONS.md": securityMd,
  "SUBMITTING_PR.md": submittingPrMd,
};

const EMBEDDED_DOCS: PluginDocEntry[] = PLUGIN_DOCS_MANIFEST.map((meta) => ({
  slug: meta.slug,
  title: meta.title,
  summary: meta.summary,
  fileName: meta.fileName,
  content: RAW_CONTENT_BY_FILE[meta.fileName] ?? "",
})).filter((entry) => entry.content.trim().length > 0);

/**
 * Compile-time Vite-embedded plugin documentation and TypeScript SDK bundle.
 * Guarantees 100% offline availability even without an Express backend.
 */
export const EMBEDDED_PLUGIN_DOCS_BUNDLE: PluginDocsBundle = {
  docs: EMBEDDED_DOCS,
  sdkTypes: sdkTypesRaw,
  source: "embedded-bundle",
  apiVersion: HIBI_PLUGIN_API_VERSION,
  totalBytes: computePluginDocsBytes(EMBEDDED_DOCS, sdkTypesRaw),
};
