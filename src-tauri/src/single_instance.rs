use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_RECENT_ACTIVATIONS: usize = 12;
pub const MAX_PENDING_EVENTS: usize = 16;
pub const MAX_TEXT_CHARS: usize = 16_384;
pub const MAX_QUERY_CHARS: usize = 256;
pub const MAX_PATH_CHARS: usize = 1_024;
pub const SINGLE_INSTANCE_EVENT_NAME: &str = "hibi://second-instance";

const ALLOWED_TABS: &[&str] = &[
    "translate",
    "documents",
    "dictionary",
    "images",
    "history",
    "keyboard",
    "plugins",
    "modules",
    "theme",
    "settings",
];

const SUPPORTED_DOC_EXTENSIONS: &[&str] = &[
    "txt", "md", "markdown", "pdf", "docx", "srt", "vtt", "html", "htm", "json", "csv",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum SingleInstanceIntent {
    Focus,
    Translate {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        from: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        to: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        service: Option<String>,
        #[serde(rename = "autoTranslate")]
        auto_translate: bool,
    },
    Dictionary {
        word: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        mode: Option<String>,
    },
    Navigate {
        tab: String,
        #[serde(rename = "settingsPage", skip_serializing_if = "Option::is_none")]
        settings_page: Option<usize>,
    },
    ImageSearch {
        query: String,
    },
    ScreenCapture,
    OpenDocument {
        path: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SingleInstanceEventPayload {
    pub sequence: u64,
    pub args: Vec<String>,
    pub cwd: String,
    pub timestamp_ms: u64,
    pub intent: SingleInstanceIntent,
    pub silent: bool,
    pub protocol_url: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SingleInstanceStatusDto {
    pub enabled: bool,
    pub role: String,
    pub runtime: String,
    pub instance_id: String,
    pub pid: u32,
    pub started_at_ms: u64,
    pub activations_count: u64,
    pub last_activation: Option<SingleInstanceEventPayload>,
    pub recent_activations: Vec<SingleInstanceEventPayload>,
    pub pending_count: usize,
    pub supported_schemes: Vec<String>,
    pub supported_flags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSecondInstance {
    pub intent: SingleInstanceIntent,
    pub silent: bool,
    pub protocol_url: Option<String>,
    pub has_actionable_intent: bool,
}

pub struct SingleInstanceRuntime {
    instance_id: String,
    pid: u32,
    started_at_ms: u64,
    sequence: AtomicU64,
    activations_count: AtomicU64,
    frontend_ready: AtomicBool,
    pending_events: Mutex<VecDeque<SingleInstanceEventPayload>>,
    recent_activations: Mutex<VecDeque<SingleInstanceEventPayload>>,
}

impl SingleInstanceRuntime {
    pub fn new() -> Self {
        let now_ms = current_timestamp_ms();
        let pid = std::process::id();
        let instance_id = format!("hibi-desktop-{pid}-{:x}", now_ms & 0xffff_ffff);
        Self {
            instance_id,
            pid,
            started_at_ms: now_ms,
            sequence: AtomicU64::new(0),
            activations_count: AtomicU64::new(0),
            frontend_ready: AtomicBool::new(false),
            pending_events: Mutex::new(VecDeque::new()),
            recent_activations: Mutex::new(VecDeque::new()),
        }
    }

    pub fn is_frontend_ready(&self) -> bool {
        self.frontend_ready.load(Ordering::Acquire)
    }

    pub fn record_activation(
        &self,
        args: Vec<String>,
        cwd: String,
        parsed: ParsedSecondInstance,
        source: &str,
        queue_if_not_ready: bool,
    ) -> SingleInstanceEventPayload {
        let seq = self.sequence.fetch_add(1, Ordering::AcqRel) + 1;
        if source != "cold-start" {
            self.activations_count.fetch_add(1, Ordering::AcqRel);
        }

        let payload = SingleInstanceEventPayload {
            sequence: seq,
            args: args.into_iter().take(32).map(|a| sanitize_text(&a, 2048, false)).collect(),
            cwd: sanitize_text(&cwd, MAX_PATH_CHARS, false),
            timestamp_ms: current_timestamp_ms(),
            intent: parsed.intent,
            silent: parsed.silent,
            protocol_url: parsed.protocol_url,
            source: source.to_string(),
        };

        if let Ok(mut recent) = self.recent_activations.lock() {
            recent.push_front(payload.clone());
            while recent.len() > MAX_RECENT_ACTIVATIONS {
                recent.pop_back();
            }
        }

        if queue_if_not_ready && !self.is_frontend_ready() {
            if let Ok(mut pending) = self.pending_events.lock() {
                pending.push_back(payload.clone());
                while pending.len() > MAX_PENDING_EVENTS {
                    pending.pop_front();
                }
            }
        }

        payload
    }

    pub fn record_cold_start_args(&self, args: Vec<String>, cwd: String) -> Option<SingleInstanceEventPayload> {
        let parsed = parse_second_instance_intent(&args, &cwd);
        if !parsed.has_actionable_intent {
            return None;
        }
        Some(self.record_activation(args, cwd, parsed, "cold-start", true))
    }

    pub fn mark_ready_and_drain_pending(&self) -> Vec<SingleInstanceEventPayload> {
        self.frontend_ready.store(true, Ordering::Release);
        match self.pending_events.lock() {
            Ok(mut pending) => pending.drain(..).collect(),
            Err(_) => Vec::new(),
        }
    }

    pub fn clear_history(&self) {
        if let Ok(mut recent) = self.recent_activations.lock() {
            recent.clear();
        }
    }

    pub fn snapshot(&self) -> SingleInstanceStatusDto {
        let recent: Vec<SingleInstanceEventPayload> = self
            .recent_activations
            .lock()
            .map(|g| g.iter().cloned().collect())
            .unwrap_or_default();
        let pending_count = self.pending_events.lock().map(|g| g.len()).unwrap_or(0);
        let last_activation = recent.first().cloned();

        SingleInstanceStatusDto {
            enabled: true,
            role: "primary".to_string(),
            runtime: "tauri-plugin-single-instance".to_string(),
            instance_id: self.instance_id.clone(),
            pid: self.pid,
            started_at_ms: self.started_at_ms,
            activations_count: self.activations_count.load(Ordering::Acquire),
            last_activation,
            recent_activations: recent,
            pending_count,
            supported_schemes: vec!["hibi://".to_string()],
            supported_flags: vec![
                "--translate <texto>".to_string(),
                "--from <lang>".to_string(),
                "--to <lang>".to_string(),
                "--dict <palavra>".to_string(),
                "--tab <aba>".to_string(),
                "--settings [0-8]".to_string(),
                "--ocr".to_string(),
                "--minimized".to_string(),
            ],
        }
    }
}

impl Default for SingleInstanceRuntime {
    fn default() -> Self {
        Self::new()
    }
}

pub fn current_timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sanitize_text(input: &str, max_chars: usize, preserve_multiline: bool) -> String {
    let mut out = String::with_capacity(input.len().min(max_chars));
    let mut count = 0usize;
    for ch in input.chars() {
        if count >= max_chars {
            break;
        }
        if ch == '\0' {
            continue;
        }
        if ch.is_control() {
            if preserve_multiline && (ch == '\n' || ch == '\r' || ch == '\t') {
                out.push(ch);
                count += 1;
            }
            continue;
        }
        out.push(ch);
        count += 1;
    }
    out.trim().to_string()
}

fn sanitize_lang_code(raw: &str) -> Option<String> {
    let clean = sanitize_text(raw, 24, false);
    if clean.is_empty() {
        return None;
    }
    let valid = clean
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if valid {
        Some(clean)
    } else {
        None
    }
}

fn normalize_tab_name(raw: &str) -> Option<String> {
    let lower = raw.trim().to_ascii_lowercase();
    let mapped = match lower.as_str() {
        "translator" | "tr" | "main" => "translate",
        "doc" | "docs" | "document" => "documents",
        "dict" | "dic" => "dictionary",
        "img" | "image" | "wikimedia" => "images",
        "hist" => "history",
        "kbd" | "keys" => "keyboard",
        "plugin" | "extensions" => "plugins",
        "hub" | "module" => "modules",
        "appearance" | "layout" | "studio" => "theme",
        "options" | "config" | "preferences" => "settings",
        other => other,
    };
    if ALLOWED_TABS.contains(&mapped) {
        Some(mapped.to_string())
    } else {
        None
    }
}

fn parse_settings_page(raw: &str) -> Option<usize> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if let Ok(n) = trimmed.parse::<usize>() {
        return if n <= 8 { Some(n) } else { None };
    }
    match trimmed.as_str() {
        "general" | "geral" => Some(0),
        "hotkeys" | "atalhos" => Some(1),
        "services" | "servicos" => Some(2),
        "languages" | "i18n" | "idiomas" => Some(3),
        "popup" => Some(4),
        "exceptions" | "excecoes" => Some(5),
        "network" | "rede" | "internet" | "proxy" => Some(6),
        "advanced" | "avancado" => Some(7),
        "updates" | "atualizacoes" => Some(8),
        _ => None,
    }
}

fn looks_like_supported_document(arg: &str) -> bool {
    if arg.starts_with('-') || arg.starts_with('/') || arg.contains("://") {
        return false;
    }
    Path::new(arg)
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| SUPPORTED_DOC_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn decode_query_component(raw: &str) -> String {
    let plus_as_space = raw.replace('+', " ");
    urlencoding::decode(&plus_as_space)
        .map(|cow| cow.into_owned())
        .unwrap_or(plus_as_space)
}

fn parse_query_pairs(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .filter(|segment| !segment.is_empty())
        .map(|segment| {
            let mut parts = segment.splitn(2, '=');
            let k = decode_query_component(parts.next().unwrap_or_default()).to_ascii_lowercase();
            let v = decode_query_component(parts.next().unwrap_or_default());
            (k, v)
        })
        .collect()
}

pub fn parse_hibi_deep_link(raw_url: &str) -> Option<ParsedSecondInstance> {
    let trimmed = raw_url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("hibi://") {
        return None;
    }
    let rest = &trimmed[7..];
    let (route_raw, query_raw) = match rest.split_once('?') {
        Some((r, q)) => (r, q),
        None => (rest, ""),
    };
    let route_clean = route_raw.trim_matches('/').to_ascii_lowercase();
    let primary_segment = route_clean.split('/').next().unwrap_or("");
    let params = parse_query_pairs(query_raw);
    let get_param = |keys: &[&str]| -> Option<String> {
        params
            .iter()
            .find(|(k, _)| keys.contains(&k.as_str()))
            .map(|(_, v)| v.clone())
    };
    let silent = get_param(&["silent", "minimized"])
        .map(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false);

    let intent = match primary_segment {
        "" | "focus" | "open" | "show" => SingleInstanceIntent::Focus,
        "translate" | "tr" => {
            let text = get_param(&["text", "q", "source"])
                .map(|s| sanitize_text(&s, MAX_TEXT_CHARS, true))
                .unwrap_or_default();
            if text.is_empty() {
                SingleInstanceIntent::Navigate {
                    tab: "translate".to_string(),
                    settings_page: None,
                }
            } else {
                let from = get_param(&["from", "sl", "source_lang"])
                    .and_then(|v| sanitize_lang_code(&v));
                let to = get_param(&["to", "tl", "target_lang"])
                    .and_then(|v| sanitize_lang_code(&v));
                let service = get_param(&["service", "svc"])
                    .map(|v| sanitize_text(&v, 64, false))
                    .filter(|s| !s.is_empty());
                let auto_translate = get_param(&["auto", "run"])
                    .map(|v| !matches!(v.to_ascii_lowercase().as_str(), "0" | "false" | "no"))
                    .unwrap_or(true);
                SingleInstanceIntent::Translate {
                    text,
                    from,
                    to,
                    service,
                    auto_translate,
                }
            }
        }
        "dictionary" | "dict" | "define" => {
            let word = get_param(&["word", "q", "term"])
                .map(|s| sanitize_text(&s, MAX_QUERY_CHARS, false))
                .unwrap_or_default();
            let mode = get_param(&["mode"]).and_then(|m| match m.to_ascii_lowercase().as_str() {
                "offline" => Some("offline".to_string()),
                "online" => Some("online".to_string()),
                _ => None,
            });
            if word.is_empty() {
                SingleInstanceIntent::Navigate {
                    tab: "dictionary".to_string(),
                    settings_page: None,
                }
            } else {
                SingleInstanceIntent::Dictionary { word, mode }
            }
        }
        "images" | "image" | "wikimedia" => {
            let query = get_param(&["q", "query", "text"])
                .map(|s| sanitize_text(&s, MAX_QUERY_CHARS, false))
                .unwrap_or_default();
            if query.is_empty() {
                SingleInstanceIntent::Navigate {
                    tab: "images".to_string(),
                    settings_page: None,
                }
            } else {
                SingleInstanceIntent::ImageSearch { query }
            }
        }
        "ocr" | "capture" | "screen-capture" => SingleInstanceIntent::ScreenCapture,
        "settings" | "options" => {
            let settings_page = get_param(&["tab", "page", "section"])
                .and_then(|v| parse_settings_page(&v))
                .or_else(|| {
                    route_clean
                        .split('/')
                        .nth(1)
                        .and_then(parse_settings_page)
                });
            SingleInstanceIntent::Navigate {
                tab: "settings".to_string(),
                settings_page,
            }
        }
        other => {
            if let Some(tab) = normalize_tab_name(other) {
                SingleInstanceIntent::Navigate {
                    tab,
                    settings_page: None,
                }
            } else {
                SingleInstanceIntent::Focus
            }
        }
    };

    Some(ParsedSecondInstance {
        has_actionable_intent: !matches!(intent, SingleInstanceIntent::Focus),
        intent,
        silent,
        protocol_url: Some(sanitize_text(trimmed, 4096, false)),
    })
}

/// Parses CLI arguments forwarded by `tauri-plugin-single-instance` (or cold-start `std::env::args()`).
/// Note: `args[0]` is skipped when it looks like the executable path.
pub fn parse_second_instance_intent(args: &[String], _cwd: &str) -> ParsedSecondInstance {
    let slice: &[String] = match args.first() {
        Some(first)
            if !first.starts_with('-')
                && !first.starts_with('/')
                && !first.to_ascii_lowercase().starts_with("hibi://")
                && !looks_like_supported_document(first) =>
        {
            &args[1..]
        }
        _ => args,
    };

    let mut silent = false;
    let mut translate_text: Option<String> = None;
    let mut from_lang: Option<String> = None;
    let mut to_lang: Option<String> = None;
    let mut service_name: Option<String> = None;
    let mut dict_word: Option<String> = None;
    let mut dict_mode: Option<String> = None;
    let mut image_query: Option<String> = None;
    let mut nav_tab: Option<String> = None;
    let mut settings_page: Option<usize> = None;
    let mut screen_capture = false;
    let mut document_path: Option<String> = None;

    let mut i = 0usize;
    while i < slice.len() {
        let raw = slice[i].trim();
        let lower = raw.to_ascii_lowercase();

        if lower.starts_with("hibi://") {
            if let Some(mut parsed_url) = parse_hibi_deep_link(raw) {
                if silent {
                    parsed_url.silent = true;
                }
                return parsed_url;
            }
            i += 1;
            continue;
        }

        if matches!(
            lower.as_str(),
            "/startup-minimized" | "--startup-minimized" | "--minimized" | "--silent"
        ) {
            silent = true;
            i += 1;
            continue;
        }

        if matches!(lower.as_str(), "--startup-show" | "--focus" | "--show") {
            silent = false;
            i += 1;
            continue;
        }

        if matches!(lower.as_str(), "--ocr" | "--capture" | "--screen-capture") {
            screen_capture = true;
            i += 1;
            continue;
        }

        if lower == "--history" {
            nav_tab = Some("history".to_string());
            i += 1;
            continue;
        }

        if lower == "--settings" || lower == "--options" {
            nav_tab = Some("settings".to_string());
            if let Some(next) = slice.get(i + 1) {
                if !next.starts_with('-') {
                    if let Some(p) = parse_settings_page(next) {
                        settings_page = Some(p);
                        i += 1;
                    }
                }
            }
            i += 1;
            continue;
        }

        if let Some(val) = lower.strip_prefix("--settings=") {
            nav_tab = Some("settings".to_string());
            settings_page = parse_settings_page(val);
            i += 1;
            continue;
        }

        if matches!(lower.as_str(), "--translate" | "-t") {
            if let Some(next) = slice.get(i + 1) {
                let clean = sanitize_text(next, MAX_TEXT_CHARS, true);
                if !clean.is_empty() {
                    translate_text = Some(clean);
                }
                i += 2;
                continue;
            }
        } else if let Some(val) = raw.strip_prefix("--translate=") {
            let clean = sanitize_text(val, MAX_TEXT_CHARS, true);
            if !clean.is_empty() {
                translate_text = Some(clean);
            }
            i += 1;
            continue;
        }

        if matches!(lower.as_str(), "--from" | "-f") {
            if let Some(next) = slice.get(i + 1) {
                from_lang = sanitize_lang_code(next);
                i += 2;
                continue;
            }
        } else if let Some(val) = raw.strip_prefix("--from=") {
            from_lang = sanitize_lang_code(val);
            i += 1;
            continue;
        }

        if lower == "--to" {
            if let Some(next) = slice.get(i + 1) {
                to_lang = sanitize_lang_code(next);
                i += 2;
                continue;
            }
        } else if let Some(val) = raw.strip_prefix("--to=") {
            to_lang = sanitize_lang_code(val);
            i += 1;
            continue;
        }

        if matches!(lower.as_str(), "--service" | "-s") {
            if let Some(next) = slice.get(i + 1) {
                let clean = sanitize_text(next, 64, false);
                if !clean.is_empty() {
                    service_name = Some(clean);
                }
                i += 2;
                continue;
            }
        } else if let Some(val) = raw.strip_prefix("--service=") {
            let clean = sanitize_text(val, 64, false);
            if !clean.is_empty() {
                service_name = Some(clean);
            }
            i += 1;
            continue;
        }

        if matches!(lower.as_str(), "--dictionary" | "--dict" | "-d") {
            if let Some(next) = slice.get(i + 1) {
                if !next.starts_with('-') {
                    let clean = sanitize_text(next, MAX_QUERY_CHARS, false);
                    if !clean.is_empty() {
                        dict_word = Some(clean);
                    }
                    i += 2;
                    continue;
                }
            }
            nav_tab = Some("dictionary".to_string());
            i += 1;
            continue;
        } else if let Some(val) = raw.strip_prefix("--dict=").or_else(|| raw.strip_prefix("--dictionary=")) {
            let clean = sanitize_text(val, MAX_QUERY_CHARS, false);
            if !clean.is_empty() {
                dict_word = Some(clean);
            }
            i += 1;
            continue;
        }

        if lower == "--dict-mode" {
            if let Some(next) = slice.get(i + 1) {
                let m = next.trim().to_ascii_lowercase();
                if m == "offline" || m == "online" {
                    dict_mode = Some(m);
                }
                i += 2;
                continue;
            }
        }

        if matches!(lower.as_str(), "--images" | "--image-search") {
            if let Some(next) = slice.get(i + 1) {
                if !next.starts_with('-') {
                    let clean = sanitize_text(next, MAX_QUERY_CHARS, false);
                    if !clean.is_empty() {
                        image_query = Some(clean);
                    }
                    i += 2;
                    continue;
                }
            }
            nav_tab = Some("images".to_string());
            i += 1;
            continue;
        }

        if matches!(lower.as_str(), "--tab" | "--open") {
            if let Some(next) = slice.get(i + 1) {
                nav_tab = normalize_tab_name(next);
                i += 2;
                continue;
            }
        } else if let Some(val) = raw.strip_prefix("--tab=").or_else(|| raw.strip_prefix("--open=")) {
            nav_tab = normalize_tab_name(val);
            i += 1;
            continue;
        }

        if document_path.is_none() && looks_like_supported_document(raw) {
            document_path = Some(sanitize_text(raw, MAX_PATH_CHARS, false));
        }

        i += 1;
    }

    if let Some(text) = translate_text {
        return ParsedSecondInstance {
            intent: SingleInstanceIntent::Translate {
                text,
                from: from_lang,
                to: to_lang,
                service: service_name,
                auto_translate: true,
            },
            silent,
            protocol_url: None,
            has_actionable_intent: true,
        };
    }

    if let Some(word) = dict_word {
        return ParsedSecondInstance {
            intent: SingleInstanceIntent::Dictionary {
                word,
                mode: dict_mode,
            },
            silent,
            protocol_url: None,
            has_actionable_intent: true,
        };
    }

    if let Some(query) = image_query {
        return ParsedSecondInstance {
            intent: SingleInstanceIntent::ImageSearch { query },
            silent,
            protocol_url: None,
            has_actionable_intent: true,
        };
    }

    if screen_capture {
        return ParsedSecondInstance {
            intent: SingleInstanceIntent::ScreenCapture,
            silent,
            protocol_url: None,
            has_actionable_intent: true,
        };
    }

    if let Some(path) = document_path {
        return ParsedSecondInstance {
            intent: SingleInstanceIntent::OpenDocument { path },
            silent,
            protocol_url: None,
            has_actionable_intent: true,
        };
    }

    if let Some(tab) = nav_tab {
        return ParsedSecondInstance {
            intent: SingleInstanceIntent::Navigate {
                tab,
                settings_page,
            },
            silent,
            protocol_url: None,
            has_actionable_intent: true,
        };
    }

    ParsedSecondInstance {
        intent: SingleInstanceIntent::Focus,
        silent,
        protocol_url: None,
        has_actionable_intent: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_translate_cli_flags_with_languages() {
        let args = vec![
            "C:\\Program Files\\Hibi\\hibi.exe".to_string(),
            "--translate".to_string(),
            "Olá mundo".to_string(),
            "--from".to_string(),
            "pt".to_string(),
            "--to".to_string(),
            "en".to_string(),
        ];
        let parsed = parse_second_instance_intent(&args, "C:\\Users\\demo");
        assert!(!parsed.silent);
        assert!(parsed.has_actionable_intent);
        assert_eq!(
            parsed.intent,
            SingleInstanceIntent::Translate {
                text: "Olá mundo".to_string(),
                from: Some("pt".to_string()),
                to: Some("en".to_string()),
                service: None,
                auto_translate: true,
            }
        );
    }

    #[test]
    fn parses_hibi_deep_link_url() {
        let args = vec![
            "hibi.exe".to_string(),
            "hibi://translate?text=Bom%20dia&from=pt&to=ja".to_string(),
        ];
        let parsed = parse_second_instance_intent(&args, "/tmp");
        assert!(parsed.has_actionable_intent);
        assert_eq!(
            parsed.protocol_url.as_deref(),
            Some("hibi://translate?text=Bom%20dia&from=pt&to=ja")
        );
        assert_eq!(
            parsed.intent,
            SingleInstanceIntent::Translate {
                text: "Bom dia".to_string(),
                from: Some("pt".to_string()),
                to: Some("ja".to_string()),
                service: None,
                auto_translate: true,
            }
        );
    }

    #[test]
    fn parses_document_path_and_ignores_executables() {
        let args = vec!["hibi.exe".to_string(), "C:\\Docs\\manual.pdf".to_string()];
        let parsed = parse_second_instance_intent(&args, "C:\\Docs");
        assert_eq!(
            parsed.intent,
            SingleInstanceIntent::OpenDocument {
                path: "C:\\Docs\\manual.pdf".to_string()
            }
        );

        let ignored = parse_second_instance_intent(
            &["hibi.exe".to_string(), "C:\\Temp\\script.bat".to_string()],
            "C:\\Temp",
        );
        assert_eq!(ignored.intent, SingleInstanceIntent::Focus);
        assert!(!ignored.has_actionable_intent);
    }

    #[test]
    fn respects_silent_minimized_flag() {
        let args = vec!["hibi.exe".to_string(), "/startup-minimized".to_string()];
        let parsed = parse_second_instance_intent(&args, "C:\\");
        assert!(parsed.silent);
        assert_eq!(parsed.intent, SingleInstanceIntent::Focus);
    }

    #[test]
    fn buffers_pending_events_until_frontend_ready() {
        let rt = SingleInstanceRuntime::new();
        let parsed = parse_second_instance_intent(
            &["hibi.exe".to_string(), "--dict".to_string(), "serendipity".to_string()],
            "/tmp",
        );
        rt.record_activation(
            vec!["hibi.exe".to_string(), "--dict".to_string(), "serendipity".to_string()],
            "/tmp".to_string(),
            parsed,
            "tauri-single-instance",
            true,
        );
        assert_eq!(rt.snapshot().pending_count, 1);
        assert_eq!(rt.snapshot().activations_count, 1);

        let drained = rt.mark_ready_and_drain_pending();
        assert_eq!(drained.len(), 1);
        assert_eq!(rt.snapshot().pending_count, 0);
        assert!(rt.is_frontend_ready());
    }
}
