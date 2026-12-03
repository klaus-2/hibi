use crate::config::{AppPaths, InternetOptions, ProxyOptions};
use crate::resilience::{
    execute_resilient_request, ResilienceContext, ResiliencePolicyConfig,
};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_url_with_fallback;
use crate::updater::{decode_ed25519_spki_base64, verify_ed25519_bytes};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::sync::Arc;

pub const OFFICIAL_PLUGIN_REGISTRY_PUBLIC_KEY_SPKI_B64: &str =
    "MCowBQYDK2VwAyEAcA2cIQbB6mZktmAcWrKT0psGh+TSt7uyOmPl5XfoVSw=";

const EMBEDDED_PLUGIN_REGISTRY_JSON: &str = include_str!("../../registry/plugins/index.json");
const PLUGIN_MAX_BUNDLE_BYTES: usize = 512 * 1024;
const ALLOWED_PERMISSIONS: &[&str] = &[
    "text:transform",
    "ui:toast",
    "storage:plugin",
    "network:fetch",
    "ocr:provider",
    "tts:provider",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginRegistryResponseDto {
    pub registry: Value,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginAuditFindingDto {
    pub severity: String,
    pub rule: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginValidationResponseDto {
    pub valid: bool,
    pub manifest_errors: Vec<String>,
    pub integrity_valid: bool,
    pub computed_sha256: String,
    pub signature_valid: bool,
    pub trust_tier: String,
    pub safe_to_run: bool,
    pub findings: Vec<PluginAuditFindingDto>,
}

pub fn is_valid_github_repo_slug(slug: &str) -> bool {
    let trimmed = slug.trim();
    let Some((owner, repo)) = trimmed.split_once('/') else {
        return false;
    };
    if owner.is_empty()
        || repo.is_empty()
        || repo.contains('/')
        || owner.contains("..")
        || repo.contains("..")
    {
        return false;
    }
    let valid_part = |s: &str| {
        s.len() <= 100
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    };
    valid_part(owner) && valid_part(repo)
}

fn load_local_registry_json(paths: &AppPaths) -> Value {
    if let Some(root) = paths.assets_dir.parent() {
        let on_disk = root.join("registry").join("plugins").join("index.json");
        if let Ok(raw) = fs::read_to_string(&on_disk) {
            if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                if parsed.get("plugins").and_then(|v| v.as_array()).is_some() {
                    return parsed;
                }
            }
        }
    }
    serde_json::from_str::<Value>(EMBEDDED_PLUGIN_REGISTRY_JSON).unwrap_or_else(|_| {
        serde_json::json!({
            "registryVersion": 1,
            "generatedAt": "",
            "keyId": "hibi-official-ed25519-2026",
            "publicKeySpkiBase64": OFFICIAL_PLUGIN_REGISTRY_PUBLIC_KEY_SPKI_B64,
            "plugins": []
        })
    })
}

pub async fn get_plugin_registry(
    paths: &AppPaths,
    sync_github: bool,
    github_repo: Option<&str>,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<PluginRegistryResponseDto, String> {
    let local_registry = load_local_registry_json(paths);

    if sync_github {
        if let Some(repo) = github_repo.map(str::trim).filter(|s| !s.is_empty()) {
            if is_valid_github_repo_slug(repo) {
                let raw_url = format!(
                    "https://raw.githubusercontent.com/{repo}/main/registry/plugins/index.json"
                );
                let fallback_timeout = internet.timeout.clamp(3_000, 10_000);
                if let Ok((client, _)) = build_http_client_for_url_with_fallback(
                    &raw_url,
                    internet,
                    proxy,
                    fallback_timeout,
                ) {
                    let resilience = ResilienceContext {
                        policy: ResiliencePolicyConfig::from_internet_options(internet)
                            .with_fallback_timeout(fallback_timeout),
                        health: Arc::clone(health),
                    };
                    let req = client
                        .get(&raw_url)
                        .header("Accept", "application/json");
                    if let Ok(resp) = execute_resilient_request(
                        &client,
                        req,
                        &resilience,
                        "plugin:registry",
                        Some("github"),
                    )
                    .await
                    {
                        if resp.is_success() {
                            if let Ok(remote) = serde_json::from_slice::<Value>(&resp.bytes) {
                                if remote.get("plugins").and_then(|v| v.as_array()).is_some() {
                                    return Ok(PluginRegistryResponseDto {
                                        registry: remote,
                                        source: "github".to_string(),
                                        note: Some(format!("Sincronizado com GitHub ({repo}).")),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(PluginRegistryResponseDto {
        registry: local_registry,
        source: "rust-bundled".to_string(),
        note: None,
    })
}

pub fn sha256_hex(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn audit_plugin_source(code: &str) -> (bool, Vec<PluginAuditFindingDto>) {
    let mut findings: Vec<PluginAuditFindingDto> = Vec::new();
    let rules: &[(&str, &str, &str, &str)] = &[
        (
            "high",
            "no-dynamic-eval",
            "eval(",
            "Direct use of eval() is prohibited in Hibi plugins.",
        ),
        (
            "high",
            "no-function-constructor",
            "new Function",
            "Dynamic construction via Function is prohibited in Hibi plugins.",
        ),
        (
            "high",
            "no-node-process",
            "child_process",
            "Reference to child_process is blocked in the plugin sandbox.",
        ),
        (
            "high",
            "no-dom-cookie",
            "document.cookie",
            "Access to host cookies/DOM is blocked in the sandbox.",
        ),
        (
            "high",
            "no-proto-pollution",
            "__proto__",
            "Manipulation of __proto__ is prohibited.",
        ),
        (
            "medium",
            "network-raw-fetch",
            "XMLHttpRequest",
            "Use context.http.fetch() em vez de XMLHttpRequest.",
        ),
    ];

    for (severity, rule, needle, detail) in rules {
        if code.contains(needle) {
            findings.push(PluginAuditFindingDto {
                severity: (*severity).to_string(),
                rule: (*rule).to_string(),
                detail: (*detail).to_string(),
            });
        }
    }

    let safe = !findings.iter().any(|f| f.severity == "high");
    (safe, findings)
}

fn build_canonical_plugin_sig_payload(manifest: &serde_json::Map<String, Value>) -> String {
    let get_str = |k: &str| {
        manifest
            .get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    };
    let hibi_engine = manifest
        .get("engines")
        .and_then(|v| v.get("hibi"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let mut perms: Vec<String> = manifest
        .get("permissions")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    perms.sort();

    let mut hosts: Vec<String> = manifest
        .get("allowedHosts")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_ascii_lowercase()))
                .collect()
        })
        .unwrap_or_default();
    hosts.sort();

    [
        "HIBI-PLUGIN-SIG-V1".to_string(),
        format!("id={}", get_str("id")),
        format!("version={}", get_str("version")),
        format!("api={}", get_str("apiVersion")),
        format!("hibi={hibi_engine}"),
        format!("integrity={}", get_str("integrity")),
        format!("permissions={}", perms.join(",")),
        format!("hosts={}", hosts.join(",")),
    ]
    .join("\n")
}

pub fn validate_plugin_package(bundle: &Value) -> Result<PluginValidationResponseDto, String> {
    let serialized = serde_json::to_string(bundle).unwrap_or_default();
    if serialized.len() > PLUGIN_MAX_BUNDLE_BYTES {
        return Err("Plugin package exceeds the maximum limit of 512 KB.".to_string());
    }

    let Some(obj) = bundle.as_object() else {
        return Err("Invalid package: expected a JSON object with { manifest, code }.".to_string());
    };
    let code = obj.get("code").and_then(|v| v.as_str()).unwrap_or("");
    let (safe_to_run, findings) = audit_plugin_source(code);
    let computed_sha256 = sha256_hex(code);

    let mut manifest_errors: Vec<String> = Vec::new();
    let Some(manifest) = obj.get("manifest").and_then(|v| v.as_object()) else {
        manifest_errors.push("Missing or invalid manifest.".to_string());
        return Ok(PluginValidationResponseDto {
            valid: false,
            manifest_errors,
            integrity_valid: false,
            computed_sha256,
            signature_valid: false,
            trust_tier: "sideloaded".to_string(),
            safe_to_run,
            findings,
        });
    };

    let id = manifest.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
    if id.len() < 3
        || id.len() > 64
        || !id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-'))
    {
        manifest_errors.push("Invalid plugin ID (use lowercase letters, numbers, '.' or '-').".to_string());
    }
    if manifest
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().is_empty())
        .unwrap_or(true)
    {
        manifest_errors.push("Plugin name is required.".to_string());
    }
    if manifest
        .get("version")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().is_empty())
        .unwrap_or(true)
    {
        manifest_errors.push("Plugin SemVer version is required.".to_string());
    }
    if let Some(perms) = manifest.get("permissions").and_then(|v| v.as_array()) {
        for p in perms {
            if let Some(ps) = p.as_str() {
                if !ALLOWED_PERMISSIONS.contains(&ps) {
                    manifest_errors.push(format!("Unknown permission in manifest: {ps}"));
                }
            }
        }
    }

    let declared_integrity = manifest
        .get("integrity")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let expected_integrity = format!("sha256-{computed_sha256}");
    let integrity_valid = declared_integrity == expected_integrity;

    let mut signature_valid = false;
    if integrity_valid {
        if let Some(sig_b64) = manifest
            .get("signature")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if let Ok(vk) =
                decode_ed25519_spki_base64(OFFICIAL_PLUGIN_REGISTRY_PUBLIC_KEY_SPKI_B64)
            {
                let canonical = build_canonical_plugin_sig_payload(manifest);
                signature_valid = verify_ed25519_bytes(canonical.as_bytes(), sig_b64, &vk).is_ok();
            }
        }
    }

    let trust_tier = if integrity_valid && signature_valid {
        "verified"
    } else {
        "sideloaded"
    };
    let valid = manifest_errors.is_empty() && safe_to_run && !code.trim().is_empty();

    Ok(PluginValidationResponseDto {
        valid,
        manifest_errors,
        integrity_valid,
        computed_sha256,
        signature_valid,
        trust_tier: trust_tier.to_string(),
        safe_to_run,
        findings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_github_repo_slugs_strictly() {
        assert!(is_valid_github_repo_slug("hibi-translator/hibi"));
        assert!(!is_valid_github_repo_slug("../etc/passwd"));
        assert!(!is_valid_github_repo_slug("owner/repo/extra"));
        assert!(!is_valid_github_repo_slug("https://evil.com/a/b"));
    }

    #[test]
    fn embedded_registry_parses_with_plugins_array() {
        let parsed: Value = serde_json::from_str(EMBEDDED_PLUGIN_REGISTRY_JSON).expect("valid json");
        assert!(parsed.get("plugins").and_then(|v| v.as_array()).is_some());
    }

    #[test]
    fn detects_unsafe_eval_and_verifies_sha256() {
        let code = "export default { run() { return eval('1+1'); } }";
        let digest = format!("sha256-{}", sha256_hex(code));
        let bundle = serde_json::json!({
            "manifest": {
                "id": "demo.unsafe",
                "name": "Demo",
                "version": "1.0.0",
                "apiVersion": "1.0.0",
                "engines": { "hibi": "^1.0.0" },
                "integrity": digest,
                "permissions": ["text:transform"]
            },
            "code": code
        });
        let report = validate_plugin_package(&bundle).expect("validate");
        assert!(report.integrity_valid);
        assert!(!report.safe_to_run);
        assert!(!report.valid);
    }
}
