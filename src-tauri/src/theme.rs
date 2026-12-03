use crate::json_clean::parse_lenient_json;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ThemeError {
    #[error("Failed reading theme directory or file: {0}")]
    Io(#[from] std::io::Error),
    #[error("Failed parsing theme JSON {name}: {source}")]
    Json {
        name: String,
        #[source]
        source: serde_json::Error,
    },
    #[error("Theme not found: {0}")]
    NotFound(String),
}

/// Parses Hibi shorthand and full hex theme color strings:
/// - trims whitespace and leading `#`
/// - len 0 => `None`
/// - len 1 (`c`) => `#cccccc`
/// - len 2 (`ab`) => `#ababab`
/// - len 3 (`rgb`) => `#rrggbb`
/// - len 6 (`rrggbb`) => `#rrggbb`
pub fn parse_theme_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('#').trim();
    if trimmed.is_empty() {
        return None;
    }
    let hex: String = trimmed.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if hex.len() != trimmed.len() {
        return None;
    }
    let bytes: Vec<char> = hex.chars().collect();
    let expanded = match bytes.len() {
        1 => {
            let c = bytes[0];
            format!("{c}{c}{c}{c}{c}{c}")
        }
        2 => {
            let (a, b) = (bytes[0], bytes[1]);
            format!("{a}{b}{a}{b}{a}{b}")
        }
        3 => {
            let (r, g, b) = (bytes[0], bytes[1], bytes[2]);
            format!("{r}{r}{g}{g}{b}{b}")
        }
        6 => hex,
        _ => return None,
    };
    Some(format!("#{}", expanded.to_ascii_uppercase()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct ThemeCommon {
    #[serde(default)]
    pub button_radius: i32,
    #[serde(default)]
    pub window_border_radius: i32,
    #[serde(default)]
    pub client_back_color: Option<String>,
    #[serde(default)]
    pub group_box_color: Option<String>,
    #[serde(default)]
    pub paint_classic_focus: bool,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for ThemeCommon {
    fn default() -> Self {
        Self {
            button_radius: 0,
            window_border_radius: 0,
            client_back_color: Some("#F0F0F0".to_string()),
            group_box_color: Some("#D0D0D0".to_string()),
            paint_classic_focus: true,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedTheme {
    pub name: String,
    pub is_default_native: bool,
    pub common: ThemeCommon,
    pub sections: BTreeMap<String, Value>,
}

impl ResolvedTheme {
    pub fn default_native() -> Self {
        let mut sections = BTreeMap::new();
        sections.insert(
            "Window".into(),
            serde_json::json!({
                "Normal": {
                    "Back": "#F0F0F0",
                    "Text": "#000000",
                    "Border": "#707070",
                    "BorderInner": "#F0F0F0",
                    "Caption": "#F0F0F0"
                },
                "Disabled": {
                    "Back": "#F0F0F0",
                    "Text": "#6D6D6D",
                    "Border": "#A0A0A0",
                    "BorderInner": "#F0F0F0",
                    "Caption": "#F0F0F0"
                }
            }),
        );
        sections.insert(
            "WindowButton".into(),
            serde_json::json!({
                "Normal": { "Main": "#000000", "Shadow": "" },
                "Hover": { "Main": "#000000", "Shadow": "", "Back": "#E5F1FB" },
                "Pressed": { "Main": "#000000", "Shadow": "", "Back": "#CCE4F7" },
                "Disabled": { "Main": "#808080", "Shadow": "" }
            }),
        );
        sections.insert(
            "Button".into(),
            serde_json::json!({
                "Normal": {
                    "ShadowTop": "#F0F0F0",
                    "Border": "#ADADAD",
                    "GleamTop": "",
                    "BackTop": "#E1E1E1",
                    "BackBottom": "#E1E1E1",
                    "GleamBottom": "",
                    "ShadowBottom": "#ADADAD",
                    "Text": "#000000"
                },
                "Hover": {
                    "ShadowTop": "#E5F1FB",
                    "Border": "#0078D7",
                    "BackTop": "#E5F1FB",
                    "BackBottom": "#E5F1FB",
                    "Text": "#000000"
                },
                "Pressed": {
                    "ShadowTop": "#CCE4F7",
                    "Border": "#005499",
                    "BackTop": "#CCE4F7",
                    "BackBottom": "#CCE4F7",
                    "Text": "#000000"
                },
                "Disabled": {
                    "ShadowTop": "#CCCCCC",
                    "Border": "#CCCCCC",
                    "BackTop": "#CCCCCC",
                    "BackBottom": "#CCCCCC",
                    "Text": "#838383"
                }
            }),
        );
        sections.insert(
            "Edit".into(),
            serde_json::json!({
                "Normal": {
                    "ShadowTop": "#7A7A7A",
                    "Border": "#7A7A7A",
                    "Back": "#FFFFFF",
                    "ShadowBottom": "#7A7A7A",
                    "Text": "#000000"
                },
                "Focused": {
                    "Border": "#0078D7",
                    "Back": "#FFFFFF",
                    "Text": "#000000"
                },
                "Disabled": {
                    "Border": "#CCCCCC",
                    "Back": "#F0F0F0",
                    "Text": "#6D6D6D"
                }
            }),
        );
        sections.insert(
            "Icon".into(),
            serde_json::json!({
                "Normal": { "Gleam": "#000000", "Main": "#333333", "Shadow": "" },
                "Disabled": { "Main": "#A0A0A0" }
            }),
        );

        Self {
            name: "--- Default ---".to_string(),
            is_default_native: true,
            common: ThemeCommon::default(),
            sections,
        }
    }
}

fn normalize_value_colors(v: &mut Value) {
    match v {
        Value::String(s) => {
            if let Some(hex) = parse_theme_color(s) {
                *s = hex;
            }
        }
        Value::Array(arr) => {
            for item in arr {
                normalize_value_colors(item);
            }
        }
        Value::Object(map) => {
            for (_, val) in map.iter_mut() {
                normalize_value_colors(val);
            }
        }
        _ => {}
    }
}

pub fn list_themes(assets_dir: &Path) -> Result<Vec<String>, ThemeError> {
    let themes_dir = assets_dir.join("Themes");
    let mut names = Vec::new();
    if themes_dir.exists() {
        for entry in fs::read_dir(&themes_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                    names.push(stem.to_string());
                }
            }
        }
    }
    names.sort();
    let mut out = Vec::with_capacity(names.len() + 1);
    out.push("--- Default ---".to_string());
    out.extend(names);
    Ok(out)
}

pub fn load_theme(assets_dir: &Path, theme_name: &str) -> Result<ResolvedTheme, ThemeError> {
    let trimmed = theme_name.trim();
    if trimmed.is_empty()
        || trimmed == "--- Default ---"
        || trimmed.eq_ignore_ascii_case("Default")
    {
        return Ok(ResolvedTheme::default_native());
    }

    let path = assets_dir.join("Themes").join(format!("{trimmed}.json"));
    if !path.exists() {
        return Err(ThemeError::NotFound(trimmed.to_string()));
    }

    let raw = fs::read_to_string(&path)?;
    let mut root: Map<String, Value> =
        parse_lenient_json(&raw).map_err(|source| ThemeError::Json {
            name: trimmed.to_string(),
            source,
        })?;

    normalize_object_map(&mut root);

    let common: ThemeCommon = match root.remove("Common") {
        Some(v) => serde_json::from_value(v).unwrap_or_default(),
        None => ThemeCommon::default(),
    };

    let mut sections = BTreeMap::new();
    for (k, v) in root {
        sections.insert(k, v);
    }

    Ok(ResolvedTheme {
        name: trimmed.to_string(),
        is_default_native: false,
        common,
        sections,
    })
}

fn normalize_object_map(map: &mut Map<String, Value>) {
    for (k, v) in map.iter_mut() {
        if k == "ButtonRadius" || k == "WindowBorderRadius" || k == "PaintClassicFocus" {
            continue;
        }
        normalize_value_colors(v);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::resolve_assets_dir;

    #[test]
    fn theme_color_parser_matches_reverse_engineered_rules() {
        assert_eq!(parse_theme_color(""), None);
        assert_eq!(parse_theme_color("#"), None);
        assert_eq!(parse_theme_color("3"), Some("#333333".into()));
        assert_eq!(parse_theme_color("b"), Some("#BBBBBB".into()));
        assert_eq!(parse_theme_color("f2"), Some("#F2F2F2".into()));
        assert_eq!(parse_theme_color("20"), Some("#202020".into()));
        assert_eq!(parse_theme_color("09c"), Some("#0099CC".into()));
        assert_eq!(parse_theme_color("#1a2B3c"), Some("#1A2B3C".into()));
    }

    #[test]
    fn loads_all_bundled_themes_including_commented_json() {
        let assets = resolve_assets_dir();
        let themes = list_themes(&assets).expect("list themes");
        assert!(themes.contains(&"--- Default ---".to_string()));
        assert!(themes.contains(&"Flat Dark".to_string()));
        assert!(themes.contains(&"Blue".to_string()));
        assert!(themes.contains(&"Brackets".to_string()));
        assert!(themes.contains(&"Metro".to_string()));
        for name in &themes {
            let resolved = load_theme(&assets, name).expect("load theme");
            assert!(resolved.sections.contains_key("Window"));
        }
    }
}
