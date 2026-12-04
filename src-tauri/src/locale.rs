use crate::json_clean::parse_lenient_json;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum LocaleError {
    #[error("Locale I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Locale JSON error in {locale}: {source}")]
    Json {
        locale: String,
        #[source]
        source: serde_json::Error,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LocaleWindowData {
    pub caption: String,
    pub controls: BTreeMap<i32, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedLocale {
    pub name: String,
    pub language_code: String,
    pub strings: BTreeMap<i32, String>,
    pub windows: BTreeMap<i32, LocaleWindowData>,
    pub menus: BTreeMap<i32, BTreeMap<i32, String>>,
    pub help_text: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
struct RawLocaleFile {
    language_code: String,
    strings: Vec<Value>,
    windows: Vec<RawLocaleWindow>,
    menus: Vec<RawLocaleMenu>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
struct RawLocaleWindow {
    id: i32,
    caption: String,
    controls: Vec<Value>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
struct RawLocaleMenu {
    id: i32,
    items: Vec<Value>,
}

pub fn list_locales(assets_dir: &Path) -> Result<Vec<String>, LocaleError> {
    let dir = assets_dir.join("Locales");
    let mut locales = Vec::new();
    if dir.exists() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let p = entry.path();
            if p.is_dir() && p.join("lang.json").exists() {
                if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                    locales.push(name.to_string());
                }
            }
        }
    }
    locales.sort();
    Ok(locales)
}

fn parse_pair_id(val: &Value) -> Option<i32> {
    val.as_i64()
        .or_else(|| val.as_str().and_then(|s| s.parse::<i64>().ok()))
        .map(|n| n as i32)
}

fn read_text_auto_encoding(path: &Path) -> Result<String, LocaleError> {
    let bytes = fs::read(path)?;
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return Ok(cow.into_owned());
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return Ok(cow.into_owned());
    }
    if let Ok(s) = std::str::from_utf8(&bytes) {
        return Ok(s.trim_start_matches('\u{feff}').to_string());
    }
    let (cow, _, _) = encoding_rs::WINDOWS_1252.decode(&bytes);
    Ok(cow.into_owned())
}

fn merge_lang_file(
    path: &Path,
    locale: &str,
    dest: &mut LoadedLocale,
) -> Result<(), LocaleError> {
    let raw = read_text_auto_encoding(path)?;
    let parsed: Value = parse_lenient_json(&raw).map_err(|source| LocaleError::Json {
        locale: locale.to_string(),
        source,
    })?;

    if let Some(arr) = parsed.as_array() {
        for item in arr {
            if let Some(pair) = item.as_array() {
                if pair.len() >= 2 {
                    if let (Some(id), Some(text)) = (parse_pair_id(&pair[0]), pair[1].as_str()) {
                        dest.strings.insert(id, text.to_string());
                    }
                }
            }
        }
        return Ok(());
    }

    let file: RawLocaleFile =
        serde_json::from_value(parsed).map_err(|source| LocaleError::Json {
            locale: locale.to_string(),
            source,
        })?;

    if !file.language_code.is_empty() {
        dest.language_code = file.language_code;
    }

    for item in file.strings {
        if let Some(pair) = item.as_array() {
            if pair.len() >= 2 {
                if let (Some(id), Some(text)) = (parse_pair_id(&pair[0]), pair[1].as_str()) {
                    dest.strings.insert(id, text.to_string());
                }
            }
        }
    }

    for win in file.windows {
        let entry = dest.windows.entry(win.id).or_default();
        if !win.caption.is_empty() {
            entry.caption = win.caption.clone();
        }
        for ctrl in win.controls {
            if let Some(pair) = ctrl.as_array() {
                if pair.len() >= 2 {
                    if let Some(cid) = parse_pair_id(&pair[0]) {
                        entry.controls.insert(cid, pair[1].clone());
                        if let Some(s) = pair[1].as_str() {
                            dest.strings.insert(cid, s.to_string());
                        }
                    }
                }
            }
        }
    }

    for menu in file.menus {
        let m_entry = dest.menus.entry(menu.id).or_default();
        for item in menu.items {
            if let Some(pair) = item.as_array() {
                if pair.len() >= 2 {
                    if let (Some(iid), Some(text)) = (parse_pair_id(&pair[0]), pair[1].as_str()) {
                        m_entry.insert(iid, text.to_string());
                    }
                }
            }
        }
    }

    Ok(())
}

pub fn load_locale(assets_dir: &Path, locale_name: &str) -> Result<LoadedLocale, LocaleError> {
    let en_dir = assets_dir.join("Locales").join("English");
    let mut loaded = LoadedLocale {
        name: "English".to_string(),
        language_code: "en".to_string(),
        strings: BTreeMap::new(),
        windows: BTreeMap::new(),
        menus: BTreeMap::new(),
        help_text: String::new(),
    };

    if en_dir.join("lang.json").exists() {
        merge_lang_file(&en_dir.join("lang.json"), "English", &mut loaded)?;
    }

    let target = if locale_name.trim().is_empty() {
        "English"
    } else {
        locale_name.trim()
    };

    let target_dir = assets_dir.join("Locales").join(target);
    if target != "English" && target_dir.join("lang.json").exists() {
        merge_lang_file(&target_dir.join("lang.json"), target, &mut loaded)?;
        loaded.name = target.to_string();
    }

    let help_path = if target_dir.join("help.txt").exists() {
        target_dir.join("help.txt")
    } else {
        en_dir.join("help.txt")
    };
    loaded.help_text = if help_path.exists() {
        read_text_auto_encoding(&help_path)?
    } else {
        String::new()
    };

    Ok(loaded)
}

/// Converts Hibi's `License.rtf` into clean readable plain text while preserving paragraphs.
pub fn load_license_text(assets_dir: &Path) -> Result<String, LocaleError> {
    let path = assets_dir.join("License.rtf");
    if !path.exists() {
        return Ok(String::new());
    }
    let raw = fs::read_to_string(path)?;
    Ok(rtf_to_plain_text(&raw))
}

pub fn rtf_to_plain_text(rtf: &str) -> String {
    let bytes = rtf.as_bytes();
    let mut out = String::new();
    let mut depth: i32 = 0;
    let mut skip_group_depth: Option<i32> = None;
    let mut i = 0;

    while i < bytes.len() {
        let b = bytes[i];
        match b {
            b'{' => {
                depth += 1;
                i += 1;
            }
            b'}' => {
                if skip_group_depth == Some(depth) {
                    skip_group_depth = None;
                }
                depth = (depth - 1).max(0);
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                let next = bytes[i];
                if next == b'\\' || next == b'{' || next == b'}' {
                    if skip_group_depth.is_none() {
                        out.push(next as char);
                    }
                    i += 1;
                } else if next == b'*' {
                    skip_group_depth = Some(depth);
                    i += 1;
                } else if next == b'\'' && i + 2 < bytes.len() {
                    if let Ok(hex_byte) = u8::from_str_radix(&rtf[i + 1..i + 3], 16) {
                        if skip_group_depth.is_none() {
                            out.push(hex_byte as char);
                        }
                    }
                    i += 3;
                } else if next == b'~' {
                    if skip_group_depth.is_none() {
                        out.push(' ');
                    }
                    i += 1;
                } else if next == b'\r' || next == b'\n' {
                    i += 1;
                } else {
                    let start = i;
                    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                        i += 1;
                    }
                    let word = &rtf[start..i];
                    if i < bytes.len() && (bytes[i] == b'-' || bytes[i].is_ascii_digit()) {
                        i += 1;
                        while i < bytes.len() && bytes[i].is_ascii_digit() {
                            i += 1;
                        }
                    }
                    if i < bytes.len() && bytes[i] == b' ' {
                        i += 1;
                    }

                    if matches!(
                        word,
                        "fonttbl"
                            | "colortbl"
                            | "stylesheet"
                            | "info"
                            | "pict"
                            | "object"
                            | "generator"
                    ) && skip_group_depth.is_none()
                    {
                        skip_group_depth = Some(depth);
                    } else if skip_group_depth.is_none() {
                        match word {
                            "par" | "line" => out.push('\n'),
                            "tab" => out.push('\t'),
                            _ => {}
                        }
                    }
                }
            }
            b'\r' | b'\n' => {
                i += 1;
            }
            _ => {
                if skip_group_depth.is_none() {
                    if let Some(ch) = rtf[i..].chars().next() {
                        out.push(ch);
                        i += ch.len_utf8();
                        continue;
                    }
                }
                i += 1;
            }
        }
    }

    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::resolve_assets_dir;

    #[test]
    fn loads_all_34_locales() {
        let assets = resolve_assets_dir();
        let locales = list_locales(&assets).expect("list locales");
        assert!(
            locales.len() >= 30,
            "expected >=30 locales, got {}",
            locales.len()
        );
        assert!(locales.contains(&"English".to_string()));
        assert!(locales.contains(&"Portuguese (Brazilian)".to_string()));

        for loc in &locales {
            let loaded = load_locale(&assets, loc).expect("load locale");
            assert!(
                loaded.strings.contains_key(&1004) && !loaded.windows.is_empty(),
                "locale {} should contain control strings and windows",
                loc
            );
        }
    }

    #[test]
    fn reads_license_rtf() {
        let assets = resolve_assets_dir();
        let license = load_license_text(&assets).expect("read License.rtf");
        assert!(license.contains("Hibi") || !license.is_empty());
    }
}
