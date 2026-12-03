//! Compile-time embedded Community Plugin Documentation (`.md`) & TypeScript SDK (`.d.ts`).
//!
//! All Markdown guides under `docs/plugins/` and `src/lib/plugins/sdk/hibi-plugin-sdk.d.ts`
//! are embedded directly into the compiled binary via `include_str!`:
//! - Zero filesystem I/O at runtime
//! - Works 100% offline in portable / installed desktop builds
//! - Cargo automatically tracks every source `.md` / `.d.ts` file and recompiles on edits

use serde::{Deserialize, Serialize};

pub const PLUGIN_DOCS_API_VERSION: &str = "1.2.0";

pub struct StaticPluginDoc {
    pub slug: &'static str,
    pub file_name: &'static str,
    pub title: &'static str,
    pub summary: &'static str,
    pub content: &'static str,
}

pub const EMBEDDED_PLUGIN_DOCS: &[StaticPluginDoc] = &[
    StaticPluginDoc {
        slug: "overview",
        file_name: "README.md",
        title: "Platform Overview",
        summary: "Plugin architecture, Verified vs. Sideloaded trust model, and documentation index.",
        content: include_str!("../../docs/plugins/README.md"),
    },
    StaticPluginDoc {
        slug: "getting-started",
        file_name: "GETTING_STARTED.md",
        title: "Getting Started & Local Testing",
        summary: "Create, test in the isolated Sandbox, and sideload your plugin in minutes.",
        content: include_str!("../../docs/plugins/GETTING_STARTED.md"),
    },
    StaticPluginDoc {
        slug: "api-reference",
        file_name: "API_REFERENCE.md",
        title: "API Reference v1.2.0",
        summary: "Manifest v1 contract, lifecycle hooks, hibi.* namespace, and SemVer compatibility.",
        content: include_str!("../../docs/plugins/API_REFERENCE.md"),
    },
    StaticPluginDoc {
        slug: "security",
        file_name: "SECURITY_AND_PERMISSIONS.md",
        title: "Security, Sandbox & Permissions",
        summary: "Web Worker isolation, Ed25519 + SHA-256 signing, scopes, and Restricted Mode.",
        content: include_str!("../../docs/plugins/SECURITY_AND_PERMISSIONS.md"),
    },
    StaticPluginDoc {
        slug: "submitting-pr",
        file_name: "SUBMITTING_PR.md",
        title: "Publishing to the Official Store (PR)",
        summary: "How to open a GitHub Pull Request, pass CI validation, and ship in upcoming releases.",
        content: include_str!("../../docs/plugins/SUBMITTING_PR.md"),
    },
];

pub const EMBEDDED_SDK_TYPES: &str = include_str!("../../src/lib/plugins/sdk/hibi-plugin-sdk.d.ts");

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginDocEntryDto {
    pub slug: String,
    pub title: String,
    pub summary: String,
    pub file_name: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginDocsBundleDto {
    pub docs: Vec<PluginDocEntryDto>,
    pub sdk_types: String,
    pub source: String,
    pub api_version: String,
    pub total_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginDocSearchHitDto {
    pub slug: String,
    pub title: String,
    pub file_name: String,
    pub match_count: usize,
    pub snippet: String,
}

impl From<&StaticPluginDoc> for PluginDocEntryDto {
    fn from(doc: &StaticPluginDoc) -> Self {
        Self {
            slug: doc.slug.to_string(),
            title: doc.title.to_string(),
            summary: doc.summary.to_string(),
            file_name: doc.file_name.to_string(),
            content: doc.content.to_string(),
        }
    }
}

/// Returns the complete bundle of compile-time embedded `.md` plugin guides and `.d.ts` SDK.
pub fn get_embedded_plugin_docs() -> PluginDocsBundleDto {
    let docs: Vec<PluginDocEntryDto> = EMBEDDED_PLUGIN_DOCS.iter().map(Into::into).collect();
    let docs_bytes: usize = EMBEDDED_PLUGIN_DOCS.iter().map(|d| d.content.len()).sum();
    let total_bytes = docs_bytes + EMBEDDED_SDK_TYPES.len();

    PluginDocsBundleDto {
        docs,
        sdk_types: EMBEDDED_SDK_TYPES.to_string(),
        source: "embedded-binary".to_string(),
        api_version: PLUGIN_DOCS_API_VERSION.to_string(),
        total_bytes,
    }
}

/// Looks up a single embedded plugin doc by slug (`"getting-started"`) or filename (`"GETTING_STARTED.md"`).
pub fn get_embedded_plugin_doc(slug_or_file: &str) -> Option<PluginDocEntryDto> {
    let needle = slug_or_file
        .trim()
        .trim_start_matches("./")
        .split('#')
        .next()
        .unwrap_or("")
        .trim();
    if needle.is_empty() {
        return None;
    }

    EMBEDDED_PLUGIN_DOCS
        .iter()
        .find(|d| d.slug.eq_ignore_ascii_case(needle) || d.file_name.eq_ignore_ascii_case(needle))
        .map(Into::into)
}

/// Case-insensitive full-text offline search across all embedded `.md` plugin guides.
pub fn search_embedded_plugin_docs(query: &str) -> Vec<PluginDocSearchHitDto> {
    let needle = query.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return Vec::new();
    }

    let mut hits = Vec::new();
    for doc in EMBEDDED_PLUGIN_DOCS {
        let title_lower = doc.title.to_ascii_lowercase();
        let summary_lower = doc.summary.to_ascii_lowercase();
        let file_lower = doc.file_name.to_ascii_lowercase();
        let content_lower = doc.content.to_ascii_lowercase();

        let body_matches = content_lower.matches(&needle).count();
        let meta_bonus = usize::from(title_lower.contains(&needle)) * 3
            + usize::from(summary_lower.contains(&needle)) * 2
            + usize::from(file_lower.contains(&needle));
        let total = body_matches + meta_bonus;
        if total == 0 {
            continue;
        }

        let snippet = extract_snippet(doc.content, &needle).unwrap_or_else(|| doc.summary.to_string());
        hits.push(PluginDocSearchHitDto {
            slug: doc.slug.to_string(),
            title: doc.title.to_string(),
            file_name: doc.file_name.to_string(),
            match_count: total,
            snippet,
        });
    }

    hits.sort_by(|a, b| b.match_count.cmp(&a.match_count));
    hits
}

fn extract_snippet(content: &str, lower_needle: &str) -> Option<String> {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("```") {
            continue;
        }
        if trimmed.to_ascii_lowercase().contains(lower_needle) {
            let clean = trimmed.trim_start_matches('#').trim();
            let shortened: String = clean.chars().take(140).collect();
            return Some(if clean.chars().count() > 140 {
                format!("{shortened}…")
            } else {
                shortened
            });
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn embeds_all_five_markdown_guides_and_sdk_types() {
        let bundle = get_embedded_plugin_docs();
        assert_eq!(bundle.source, "embedded-binary");
        assert_eq!(bundle.api_version, PLUGIN_DOCS_API_VERSION);
        assert_eq!(bundle.docs.len(), 5);
        assert!(bundle.sdk_types.contains("HibiPluginApiV1"));
        assert!(bundle.total_bytes > 10_000);

        let mut slugs = HashSet::new();
        for doc in &bundle.docs {
            assert!(!doc.slug.is_empty());
            assert!(!doc.content.trim().is_empty());
            assert!(slugs.insert(doc.slug.clone()), "duplicate slug {}", doc.slug);
        }
    }

    #[test]
    fn resolves_docs_by_slug_or_relative_markdown_filename() {
        let by_slug = get_embedded_plugin_doc("getting-started");
        assert_eq!(by_slug.as_ref().map(|d| d.file_name.as_str()), Some("GETTING_STARTED.md"));

        let by_rel = get_embedded_plugin_doc("./API_REFERENCE.md#hooks");
        assert_eq!(by_rel.as_ref().map(|d| d.slug.as_str()), Some("api-reference"));

        assert!(get_embedded_plugin_doc("../Cargo.toml").is_none());
    }

    #[test]
    fn searches_embedded_markdown_offline() {
        let hits = search_embedded_plugin_docs("Ed25519");
        assert!(!hits.is_empty());
        assert!(hits.iter().any(|h| h.slug == "security"));
    }
}
