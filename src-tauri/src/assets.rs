use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AssetsError {
    #[error("Asset I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Asset JSON parse error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanguageInfo {
    pub id: i32,
    pub name: String,
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeyboardLayout {
    pub normal: String,
    pub shift: String,
    pub alt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServiceDescriptor {
    pub folder_name: String,
    pub script_path: String,
    pub icon_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryPluginDescriptor {
    pub name: String,
    pub script_path: String,
}

pub fn load_languages(assets_dir: &Path) -> Result<Vec<LanguageInfo>, AssetsError> {
    let raw = fs::read_to_string(assets_dir.join("languages.json"))?;
    Ok(serde_json::from_str(&raw)?)
}

pub fn load_keyboard_layouts(
    assets_dir: &Path,
) -> Result<BTreeMap<i32, KeyboardLayout>, AssetsError> {
    let raw = fs::read_to_string(assets_dir.join("keyboard_layouts.json"))?;
    let str_map: BTreeMap<String, KeyboardLayout> = serde_json::from_str(&raw)?;
    let mut out = BTreeMap::new();
    for (k, v) in str_map {
        if let Ok(id) = k.parse::<i32>() {
            out.insert(id, v);
        }
    }
    Ok(out)
}

pub fn load_ocr_languages(assets_dir: &Path) -> Result<BTreeMap<i32, String>, AssetsError> {
    let raw = fs::read_to_string(assets_dir.join("ocr_languages.json"))?;
    let str_map: BTreeMap<String, String> = serde_json::from_str(&raw)?;
    let mut out = BTreeMap::new();
    for (k, v) in str_map {
        if let Ok(id) = k.parse::<i32>() {
            out.insert(id, v);
        }
    }
    Ok(out)
}

pub fn load_ui_icons(assets_dir: &Path) -> Result<BTreeMap<u32, String>, AssetsError> {
    let icons_dir = assets_dir.join("icons");
    let mut icons = BTreeMap::new();
    if !icons_dir.exists() {
        return Ok(icons);
    }
    let b64 = base64::engine::general_purpose::STANDARD;
    for entry in fs::read_dir(&icons_dir)? {
        let entry = entry?;
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) == Some("png") {
            if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                if let Some(id_str) = stem.strip_prefix("group_") {
                    if let Ok(id) = id_str.parse::<u32>() {
                        let bytes = fs::read(&p)?;
                        icons.insert(id, format!("data:image/png;base64,{}", b64.encode(bytes)));
                    }
                }
            }
        }
    }
    Ok(icons)
}

pub fn discover_services(assets_dir: &Path) -> Result<Vec<ServiceDescriptor>, AssetsError> {
    let services_dir = assets_dir.join("Services");
    let mut list = Vec::new();
    if !services_dir.exists() {
        return Ok(list);
    }
    let b64 = base64::engine::general_purpose::STANDARD;
    for entry in fs::read_dir(&services_dir)? {
        let entry = entry?;
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let script = dir.join("Service.js");
        if !script.exists() {
            continue;
        }
        let ico = dir.join("Service.ico");
        let icon_data_url = if ico.exists() {
            fs::read(&ico)
                .ok()
                .map(|bytes| format!("data:image/x-icon;base64,{}", b64.encode(bytes)))
        } else {
            None
        };
        if let Some(folder_name) = dir.file_name().and_then(|s| s.to_str()) {
            list.push(ServiceDescriptor {
                folder_name: folder_name.to_string(),
                script_path: script.to_string_lossy().to_string(),
                icon_data_url,
            });
        }
    }
    list.sort_by(|a, b| a.folder_name.cmp(&b.folder_name));
    Ok(list)
}

pub fn discover_history_plugins(
    assets_dir: &Path,
) -> Result<Vec<HistoryPluginDescriptor>, AssetsError> {
    let plugins_dir = assets_dir.join("Plugins").join("History");
    let mut list = Vec::new();
    if !plugins_dir.exists() {
        return Ok(list);
    }
    for entry in fs::read_dir(&plugins_dir)? {
        let entry = entry?;
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) == Some("js") {
            if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                list.push(HistoryPluginDescriptor {
                    name: stem.to_string(),
                    script_path: p.to_string_lossy().to_string(),
                });
            }
        }
    }
    list.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(list)
}

/// Converts text typed in one physical keyboard layout into the equivalent characters in `to_layout`.
/// Skips placeholder box-drawing characters (`━│┈┅┆┃`) used in Hibi keyboard layout strings for dead/ISO keys.
pub fn convert_text_layout(
    text: &str,
    from_id: i32,
    to_id: i32,
    layouts: &BTreeMap<i32, KeyboardLayout>,
) -> String {
    let Some(from_layout) = layouts.get(&from_id) else {
        return text.to_string();
    };
    let Some(to_layout) = layouts.get(&to_id) else {
        return text.to_string();
    };

    let from_n: Vec<char> = from_layout.normal.chars().collect();
    let from_s: Vec<char> = from_layout.shift.chars().collect();
    let to_n: Vec<char> = to_layout.normal.chars().collect();
    let to_s: Vec<char> = to_layout.shift.chars().collect();

    let is_placeholder = |c: char| matches!(c, '━' | '│' | '┈' | '┅' | '┆' | '┃' | ' ');

    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if is_placeholder(ch) {
            out.push(ch);
            continue;
        }
        if let Some(idx) = from_n
            .iter()
            .position(|&c| c == ch && !is_placeholder(c))
            .filter(|&idx| idx < to_n.len() && !is_placeholder(to_n[idx]))
        {
            out.push(to_n[idx]);
        } else if let Some(idx) = from_s
            .iter()
            .position(|&c| c == ch && !is_placeholder(c))
            .filter(|&idx| idx < to_s.len() && !is_placeholder(to_s[idx]))
        {
            out.push(to_s[idx]);
        } else if let (Some(fa), Some(ta)) = (&from_layout.alt, &to_layout.alt) {
            let fa_v: Vec<char> = fa.chars().collect();
            let ta_v: Vec<char> = ta.chars().collect();
            if let Some(idx) = fa_v
                .iter()
                .position(|&c| c == ch && !is_placeholder(c))
                .filter(|&idx| idx < ta_v.len() && !is_placeholder(ta_v[idx]))
            {
                out.push(ta_v[idx]);
            } else {
                out.push(ch);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::resolve_assets_dir;

    #[test]
    fn loads_languages_layouts_icons_services_and_plugins() {
        let assets = resolve_assets_dir();
        let langs = load_languages(&assets).expect("languages");
        assert_eq!(langs.len(), 76);

        let layouts = load_keyboard_layouts(&assets).expect("layouts");
        assert_eq!(layouts.len(), 29);

        let ocr = load_ocr_languages(&assets).expect("ocr");
        assert_eq!(ocr.len(), 24);

        let icons = load_ui_icons(&assets).expect("icons");
        assert!(icons.len() >= 24);

        let services = discover_services(&assets).expect("services");
        assert_eq!(services.len(), 21);

        let plugins = discover_history_plugins(&assets).expect("plugins");
        assert_eq!(plugins.len(), 4);

        // Layout swap EN <-> RU ("ghbdtn" -> "привет")
        let converted = convert_text_layout("ghbdtn", 17, 46, &layouts);
        assert_eq!(converted, "привет");
    }
}
