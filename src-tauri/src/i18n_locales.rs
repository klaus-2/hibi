use crate::config::AppPaths;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_TOML_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct I18nLocaleMetaDto {
    pub code: String,
    pub name: String,
    pub native_name: String,
    pub direction: String,
    pub version: String,
    pub authors: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerLocaleSummaryDto {
    pub code: String,
    pub meta: I18nLocaleMetaDto,
    pub is_built_in: bool,
    pub is_modified: bool,
    pub raw_toml: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct I18nLocalesListDto {
    pub locales: Vec<ServerLocaleSummaryDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct I18nLocaleSaveDto {
    pub ok: bool,
    pub code: String,
    pub meta: I18nLocaleMetaDto,
    pub key_count: usize,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct I18nLocaleDeleteDto {
    pub ok: bool,
    pub code: String,
}

/// Validates BCP-47 locale codes strictly (e.g. `en`, `pt-BR`, `zh-Hans`, `sr-Latn-RS`)
/// preventing any path traversal characters.
pub fn is_valid_locale_code(code: &str) -> bool {
    let trimmed = code.trim();
    if trimmed.len() < 2 || trimmed.len() > 24 {
        return false;
    }
    let parts: Vec<&str> = trimmed.split('-').collect();
    if parts.is_empty() || parts.len() > 4 {
        return false;
    }
    // Primary language subtag: 2-3 ASCII letters
    let first = parts[0];
    if first.len() < 2 || first.len() > 3 || !first.chars().all(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    for part in &parts[1..] {
        if part.is_empty()
            || part.len() > 8
            || !part.chars().all(|c| c.is_ascii_alphanumeric())
        {
            return false;
        }
    }
    true
}

fn resolve_confined_toml_path(dir: &Path, code: &str) -> Option<PathBuf> {
    if !is_valid_locale_code(code) {
        return None;
    }
    let file_name = format!("{}.toml", code.trim());
    if file_name.contains('/') || file_name.contains('\\') || file_name.contains("..") {
        return None;
    }
    Some(dir.join(file_name))
}

fn unquote_toml_string(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        let inner = &trimmed[1..trimmed.len() - 1];
        inner
            .replace("\\\"", "\"")
            .replace("\\n", "\n")
            .replace("\\t", "\t")
            .replace("\\\\", "\\")
    } else if trimmed.len() >= 2 && trimmed.starts_with('\'') && trimmed.ends_with('\'') {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_toml_string_array(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    let Some(inner) = trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']')) else {
        return Vec::new();
    };
    inner
        .split(',')
        .map(unquote_toml_string)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

pub fn extract_toml_meta_and_key_count(raw_toml: &str, fallback_code: &str) -> (I18nLocaleMetaDto, usize) {
    let mut section = String::new();
    let mut code = fallback_code.to_string();
    let mut name = fallback_code.to_string();
    let mut native_name = String::new();
    let mut direction = "ltr".to_string();
    let mut version = "1.0.0".to_string();
    let mut authors: Vec<String> = Vec::new();
    let mut region: Option<String> = None;
    let mut key_count: usize = 0;

    for raw_line in raw_toml.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_string();
            continue;
        }
        let Some((k_raw, v_raw)) = line.split_once('=') else {
            continue;
        };
        let key = k_raw.trim();
        let val_part = v_raw.trim();
        if section == "meta" {
            match key {
                "code" => {
                    let parsed = unquote_toml_string(val_part);
                    if is_valid_locale_code(&parsed) {
                        code = parsed;
                    }
                }
                "name" => name = unquote_toml_string(val_part),
                "nativeName" | "native_name" => native_name = unquote_toml_string(val_part),
                "direction" => {
                    let d = unquote_toml_string(val_part).to_ascii_lowercase();
                    direction = if d == "rtl" { "rtl".to_string() } else { "ltr".to_string() };
                }
                "version" => version = unquote_toml_string(val_part),
                "authors" => authors = parse_toml_string_array(val_part),
                "region" => {
                    let r = unquote_toml_string(val_part);
                    if !r.is_empty() {
                        region = Some(r);
                    }
                }
                _ => {}
            }
        } else if !key.is_empty() {
            key_count += 1;
        }
    }

    if native_name.is_empty() {
        native_name = name.clone();
    }
    if authors.is_empty() {
        authors.push("Hibi".to_string());
    }

    (
        I18nLocaleMetaDto {
            code,
            name,
            native_name,
            direction,
            version,
            authors,
            region,
        },
        key_count,
    )
}

fn overrides_dir(paths: &AppPaths) -> PathBuf {
    paths.data_dir.join("locales_overrides")
}

fn builtin_locales_dir(paths: &AppPaths) -> Option<PathBuf> {
    let candidate = paths.assets_dir.parent()?.join("locales");
    if candidate.is_dir() {
        Some(candidate)
    } else {
        None
    }
}

pub fn list_i18n_locales(paths: &AppPaths) -> Result<I18nLocalesListDto, String> {
    let mut map: BTreeMap<String, ServerLocaleSummaryDto> = BTreeMap::new();

    if let Some(dir) = builtin_locales_dir(paths) {
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) != Some("toml") {
                    continue;
                }
                let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                if !is_valid_locale_code(stem) {
                    continue;
                }
                let Ok(raw_toml) = fs::read_to_string(&p) else {
                    continue;
                };
                let (meta, _) = extract_toml_meta_and_key_count(&raw_toml, stem);
                map.insert(
                    meta.code.clone(),
                    ServerLocaleSummaryDto {
                        code: meta.code.clone(),
                        meta,
                        is_built_in: true,
                        is_modified: false,
                        raw_toml,
                        updated_at: None,
                    },
                );
            }
        }
    }

    let ov_dir = overrides_dir(paths);
    if ov_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&ov_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) != Some("toml") {
                    continue;
                }
                let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                if !is_valid_locale_code(stem) {
                    continue;
                }
                let Ok(raw_toml) = fs::read_to_string(&p) else {
                    continue;
                };
                let updated_at = fs::metadata(&p)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64);
                let is_built_in = map.contains_key(stem);
                let (meta, _) = extract_toml_meta_and_key_count(&raw_toml, stem);
                map.insert(
                    meta.code.clone(),
                    ServerLocaleSummaryDto {
                        code: meta.code.clone(),
                        meta,
                        is_built_in,
                        is_modified: true,
                        raw_toml,
                        updated_at,
                    },
                );
            }
        }
    }

    Ok(I18nLocalesListDto {
        locales: map.into_values().collect(),
    })
}

pub fn save_i18n_locale_override(
    paths: &AppPaths,
    code: &str,
    raw_toml: &str,
) -> Result<I18nLocaleSaveDto, String> {
    let trimmed_code = code.trim();
    let ov_dir = overrides_dir(paths);
    let target = resolve_confined_toml_path(&ov_dir, trimmed_code)
        .ok_or_else(|| "Invalid BCP-47 language code.".to_string())?;

    if raw_toml.trim().is_empty() {
        return Err("Empty TOML content.".to_string());
    }
    if raw_toml.len() > MAX_TOML_BYTES {
        return Err("TOML file exceeds the maximum limit of 256 KB.".to_string());
    }

    let (meta, key_count) = extract_toml_meta_and_key_count(raw_toml, trimmed_code);
    if meta.code != trimmed_code {
        return Err(format!(
            "[meta].code (\"{}\") does not match the selected locale (\"{}\").",
            meta.code, trimmed_code
        ));
    }

    fs::create_dir_all(&ov_dir).map_err(|e| format!("Failed to create locales directory: {e}"))?;
    let tmp = ov_dir.join(format!("{trimmed_code}.{}.tmp", std::process::id()));
    fs::write(&tmp, raw_toml).map_err(|e| format!("Failed to write TOML locale: {e}"))?;
    fs::rename(&tmp, &target).map_err(|e| format!("Failed to finalize TOML write: {e}"))?;

    let now_ms = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    Ok(I18nLocaleSaveDto {
        ok: true,
        code: trimmed_code.to_string(),
        meta,
        key_count,
        updated_at: now_ms,
    })
}

pub fn delete_i18n_locale_override(
    paths: &AppPaths,
    code: &str,
) -> Result<I18nLocaleDeleteDto, String> {
    let trimmed_code = code.trim();
    let ov_dir = overrides_dir(paths);
    let target = resolve_confined_toml_path(&ov_dir, trimmed_code)
        .ok_or_else(|| "Invalid BCP-47 language code.".to_string())?;

    if target.exists() {
        fs::remove_file(&target).map_err(|e| format!("Failed to remove TOML locale: {e}"))?;
    }

    Ok(I18nLocaleDeleteDto {
        ok: true,
        code: trimmed_code.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_bcp47_codes_and_blocks_traversal() {
        assert!(is_valid_locale_code("pt-BR"));
        assert!(is_valid_locale_code("en"));
        assert!(is_valid_locale_code("zh-Hans"));
        assert!(!is_valid_locale_code("../secret"));
        assert!(!is_valid_locale_code("en/../../etc"));
        assert!(!is_valid_locale_code("a"));
    }

    #[test]
    fn extracts_toml_meta_and_counts_message_keys() {
        let raw = r#"
[meta]
code = "pt-BR"
name = "Portuguese (Brazil)"
nativeName = "Português (Brasil)"
direction = "ltr"
version = "1.0.0"
authors = ["Hibi"]

[nav]
translate = "Traduzir"
history = "Histórico"
"#;
        let (meta, count) = extract_toml_meta_and_key_count(raw, "pt-BR");
        assert_eq!(meta.code, "pt-BR");
        assert_eq!(meta.native_name, "Português (Brasil)");
        assert_eq!(count, 2);
    }
}
