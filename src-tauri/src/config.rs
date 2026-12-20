use crate::json_clean::parse_lenient_json;
use crate::secret_store::{
    default_secret_storage_status, protect_options_for_disk_in_dir,
    unprotect_options_in_place_in_dir, SecretStorageStatus,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("I/O error accessing {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("JSON parse error in {path}: {source}")]
    Json {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },
    #[error("Refusing to write to forbidden real AppData path: {0}")]
    ForbiddenRealAppData(PathBuf),
    #[error("Failed to protect secrets in Options.json: {0}")]
    SecretProtection(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
pub struct ApplicationOptions {
    pub save_history_path: String,
    pub history_filter_favorites: bool,
    pub options_page_index: usize,
    pub history_filter: String,
    pub onboarding_completed: bool,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct ExceptionsOptions {
    pub disabled: Vec<(String, String)>,
    pub enabled: Vec<(String, String)>,
    pub disabled_mode: bool,
    #[serde(default = "default_true_flag")]
    pub block_ctrl_cc: bool,
    #[serde(default = "default_true_flag")]
    pub block_mouse_selection: bool,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for ExceptionsOptions {
    fn default() -> Self {
        Self {
            disabled: vec![
                ("".into(), "SysListView32".into()),
                ("".into(), "SysTreeView32".into()),
                ("".into(), "ListBox".into()),
                ("".into(), "ScrollBar".into()),
                ("".into(), "ComboBox".into()),
                ("".into(), "msctls_hotkey32".into()),
                ("".into(), "ConsoleWindowClass".into()),
                ("mstsc.exe".into(), "".into()),
            ],
            enabled: Vec::new(),
            disabled_mode: true,
            block_ctrl_cc: true,
            block_mouse_selection: true,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct ContentsOptions {
    pub edit_back_translation: String,
    pub save_on_exit: bool,
    pub edit_translation: String,
    pub edit_source: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for ContentsOptions {
    fn default() -> Self {
        Self {
            edit_back_translation: String::new(),
            save_on_exit: true,
            edit_translation: String::new(),
            edit_source: String::new(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct AdvancedOptions {
    pub enable_slower_listening: bool,
    pub ocr_api_key: String,
    pub layout_indicator: i32,
    pub enable_gui_translation: bool,
    pub copy_action: i32,
    pub switch_mouse_mode_on_tray_click: bool,
    pub default_browser_id: String,
    pub enable_mouse_mode_on_ctrl: bool,
    pub remove_line_breaks: bool,
    pub preferred_domain: String,
    pub my_memory_email: String,
    pub libre_translate_url: String,
    pub libre_translate_api_key: String,
    pub google_lens_api_key: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for AdvancedOptions {
    fn default() -> Self {
        Self {
            enable_slower_listening: true,
            ocr_api_key: String::new(),
            layout_indicator: 0,
            enable_gui_translation: false,
            copy_action: 0,
            switch_mouse_mode_on_tray_click: false,
            default_browser_id: String::new(),
            enable_mouse_mode_on_ctrl: false,
            remove_line_breaks: false,
            preferred_domain: "com".to_string(),
            my_memory_email: String::new(),
            libre_translate_url: String::new(),
            libre_translate_api_key: String::new(),
            google_lens_api_key: String::new(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct AppearanceOptions {
    pub enable_window_style: bool,
    pub popup_auto_size: bool,
    pub color_frame: u32,
    pub popup_pin_when_dragging: bool,
    pub popup_window_frame_thickness: i32,
    pub transparency: u8,
    pub popup_icons: u32,
    pub color_text: u32,
    pub popup_auto_focus: bool,
    pub theme_name: String,
    pub popup_auto_pos: bool,
    pub popup_timeout: i32,
    pub popup_auto_hide_enabled: bool,
    pub color_back: u32,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for AppearanceOptions {
    fn default() -> Self {
        Self {
            enable_window_style: true,
            popup_auto_size: true,
            color_frame: 8023133,
            popup_pin_when_dragging: true,
            popup_window_frame_thickness: 2,
            transparency: 217,
            popup_icons: 30,
            color_text: 0,
            popup_auto_focus: false,
            theme_name: "Holo Light".to_string(),
            popup_auto_pos: true,
            popup_timeout: 0,
            popup_auto_hide_enabled: false,
            color_back: 15790320,
            extra: BTreeMap::new(),
        }
    }
}

fn default_true_flag() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostTimeoutRuleConfig {
    #[serde(default)]
    pub id: String,
    pub pattern: String,
    pub timeout_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_budget_ms: Option<u64>,
    #[serde(default = "default_true_flag")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct InternetOptions {
    pub timeout: u64,
    pub host_timeouts: Vec<HostTimeoutRuleConfig>,
    pub max_retries: u32,
    pub base_backoff_ms: u64,
    pub max_backoff_ms: u64,
    pub jitter_strategy: String,
    pub respect_retry_after: bool,
    pub max_retry_after_ms: u64,
    pub circuit_breaker_enabled: bool,
    pub health_check_enabled: bool,
    pub health_check_interval_sec: u64,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for InternetOptions {
    fn default() -> Self {
        Self {
            timeout: 15_000,
            host_timeouts: Vec::new(),
            max_retries: 2,
            base_backoff_ms: 500,
            max_backoff_ms: 8_000,
            jitter_strategy: "equal".to_string(),
            respect_retry_after: true,
            max_retry_after_ms: 15_000,
            circuit_breaker_enabled: true,
            health_check_enabled: true,
            health_check_interval_sec: 120,
            extra: BTreeMap::new(),
        }
    }
}

impl InternetOptions {
    pub fn normalize_in_place(&mut self) {
        self.timeout = self.timeout.clamp(2_000, 120_000);
        self.max_retries = self.max_retries.min(5);
        self.base_backoff_ms = self.base_backoff_ms.clamp(100, 5_000);
        self.max_backoff_ms = self.max_backoff_ms.clamp(500, 30_000).max(self.base_backoff_ms);
        self.jitter_strategy = match self.jitter_strategy.trim().to_ascii_lowercase().as_str() {
            "full" => "full".to_string(),
            "decorrelated" => "decorrelated".to_string(),
            _ => "equal".to_string(),
        };
        self.max_retry_after_ms = self.max_retry_after_ms.clamp(1_000, 60_000);
        if !matches!(self.health_check_interval_sec, 0 | 60 | 120 | 300) {
            self.health_check_interval_sec = 120;
        }
        if self.host_timeouts.len() > 50 {
            self.host_timeouts.truncate(50);
        }
        for rule in &mut self.host_timeouts {
            rule.pattern = rule.pattern.trim().to_ascii_lowercase();
            rule.timeout_ms = rule.timeout_ms.clamp(1_000, 180_000);
            if let Some(budget) = rule.total_budget_ms {
                rule.total_budget_ms = Some(budget.clamp(rule.timeout_ms, 300_000));
            }
        }
        self.host_timeouts.retain(|r| !r.pattern.is_empty());
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct HotKeysOptions {
    pub enable_hot_keys: bool,
    pub hot_key_listen_text: u32,
    pub hot_key_translate_clipboard_in_main_window: u32,
    pub hot_key_replace_selection: u32,
    pub hot_key_history: u32,
    pub hot_key_switch_mouse_mode: u32,
    pub hot_key_text_recognition: u32,
    pub hot_key_dictionary_clipboard: u32,
    pub hot_key_speech_input: u32,
    pub hot_key_convert_text_layout: u32,
    pub hot_key_copy_translation: u32,
    pub hot_key_translate_clipboard_in_popup_window: u32,
    pub hot_key_dictionary: u32,
    pub hot_key_listen_translation: u32,
    pub hot_key_translate_clipboard: u32,
    pub hot_key_keyboard: u32,
    pub hot_key_popup_window: u32,
    pub hot_key_popup_window_reverse: u32,
    pub hot_key_main_window: u32,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for HotKeysOptions {
    fn default() -> Self {
        Self {
            enable_hot_keys: true,
            hot_key_listen_text: 581,
            hot_key_translate_clipboard_in_main_window: 0,
            hot_key_replace_selection: 0,
            hot_key_history: 0,
            hot_key_switch_mouse_mode: 0,
            hot_key_text_recognition: 0,
            hot_key_dictionary_clipboard: 0,
            hot_key_speech_input: 0,
            hot_key_convert_text_layout: 0,
            hot_key_copy_translation: 0,
            hot_key_translate_clipboard_in_popup_window: 0,
            hot_key_dictionary: 1617,
            hot_key_listen_translation: 0,
            hot_key_translate_clipboard: 0,
            hot_key_keyboard: 0,
            hot_key_popup_window: 593,
            hot_key_popup_window_reverse: 849,
            hot_key_main_window: 33472,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct OcrOptions {
    pub ocr_language: i32,
    pub save_image_path: String,
    pub require_pinned_sha256: bool,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for OcrOptions {
    fn default() -> Self {
        Self {
            ocr_language: 17,
            save_image_path: String::new(),
            require_pinned_sha256: false,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct UpdateOptions {
    pub check_for_updates: bool,
    pub check_interval_minutes: u32,
    pub auto_download: bool,
    pub auto_restart: bool,
    pub github_repo: String,
    pub include_prereleases: bool,
    pub require_signature: bool,
    pub last_seen_version: String,
    pub last_checked_at: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for UpdateOptions {
    fn default() -> Self {
        Self {
            check_for_updates: true,
            check_interval_minutes: 60,
            auto_download: false,
            auto_restart: false,
            github_repo: "klaus-2/hibi".to_string(),
            include_prereleases: false,
            require_signature: true,
            last_seen_version: env!("CARGO_PKG_VERSION").to_string(),
            last_checked_at: String::new(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
pub struct ProxyOptions {
    pub password: String,
    pub scheme: i32,
    pub host: String,
    pub proxy_type: i32,
    pub username: String,
    pub port: u16,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SingleWordAutoLookupOptions {
    pub enabled: bool,
    pub trigger_mode: String,
    pub source_mode: String,
    pub show_in_main_translator: bool,
    pub show_in_popup: bool,
    pub show_in_popup_icons: bool,
    pub debounce_ms: u32,
    pub min_length: u8,
    pub max_length: u8,
    pub include_hyphenated: bool,
    pub ignore_numbers_and_urls: bool,
    pub max_offline_entries: u8,
    pub preferred_service_id: Option<i32>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for SingleWordAutoLookupOptions {
    fn default() -> Self {
        Self {
            enabled: true,
            trigger_mode: "while-typing".to_string(),
            source_mode: "offline-then-online".to_string(),
            show_in_main_translator: true,
            show_in_popup: true,
            show_in_popup_icons: true,
            debounce_ms: 320,
            min_length: 2,
            max_length: 42,
            include_hyphenated: true,
            ignore_numbers_and_urls: true,
            max_offline_entries: 3,
            preferred_service_id: None,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct DictionaryOptions {
    pub show_services_pane: bool,
    pub dictionary_zoom: i32,
    pub dictionary_exact_search: bool,
    pub auto_lookup: SingleWordAutoLookupOptions,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for DictionaryOptions {
    fn default() -> Self {
        Self {
            show_services_pane: true,
            dictionary_zoom: -1,
            dictionary_exact_search: true,
            auto_lookup: SingleWordAutoLookupOptions::default(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct GeneralOptions {
    pub instant_translation: bool,
    pub language_dictionary: i32,
    pub language_keyboard: i32,
    pub auto_cleanup_of_translation: bool,
    pub mouse_mode: i32,
    pub window_popup_placement: String,
    pub clear_history_on_exit: bool,
    pub enable_history: bool,
    pub window_keyboard_placement: String,
    pub show_services_pane: bool,
    pub minimize_to_tray_on_minimize: bool,
    pub window_main_placement: String,
    pub back_translation: bool,
    pub window_history_placement: String,
    pub window_options_placement: String,
    pub active_services: Vec<i32>,
    pub use_smart_detection: bool,
    pub show_middle_pane: bool,
    pub language_to: i32,
    pub window_dictionary_placement: String,
    pub show_top_pane: bool,
    pub mid_splitter_pos: i32,
    pub language_from: i32,
    #[serde(rename = "LocaleFoderName")]
    pub locale_folder_name: String,
    pub read_phonetically: bool,
    pub font_name: String,
    pub main_window_startup_action: i32,
    pub active_dictionary_services: Vec<i32>,
    pub always_detect_language: bool,
    pub main_window_show_on_load: bool,
    pub minimize_to_tray_on_close: bool,
    pub expand_history_items: bool,
    pub back_translation_splitter_pos: i32,
    pub mouse_mode_on: bool,
    pub spell_checking: bool,
    pub clear_on_drag_drop: bool,
    pub text_size: i32,
    pub start_with_windows: bool,
    pub single_instance_focus_window: bool,
    pub single_instance_forward_args: bool,
    pub single_instance_notify_on_focus: bool,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for GeneralOptions {
    fn default() -> Self {
        Self {
            instant_translation: false,
            language_dictionary: 17,
            language_keyboard: 17,
            auto_cleanup_of_translation: false,
            mouse_mode: 0,
            window_popup_placement: String::new(),
            clear_history_on_exit: false,
            enable_history: true,
            window_keyboard_placement: String::new(),
            show_services_pane: true,
            minimize_to_tray_on_minimize: false,
            window_main_placement: String::new(),
            back_translation: false,
            window_history_placement: String::new(),
            window_options_placement: String::new(),
            active_services: vec![1],
            use_smart_detection: true,
            show_middle_pane: true,
            language_to: 17,
            window_dictionary_placement: String::new(),
            show_top_pane: true,
            mid_splitter_pos: 124,
            language_from: 1,
            locale_folder_name: "English".to_string(),
            read_phonetically: false,
            font_name: String::new(),
            main_window_startup_action: 0,
            active_dictionary_services: vec![10],
            always_detect_language: false,
            main_window_show_on_load: true,
            minimize_to_tray_on_close: true,
            expand_history_items: false,
            back_translation_splitter_pos: -1,
            mouse_mode_on: false,
            spell_checking: true,
            clear_on_drag_drop: true,
            text_size: 9,
            start_with_windows: false,
            single_instance_focus_window: true,
            single_instance_forward_args: true,
            single_instance_notify_on_focus: true,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct AutoDetectionOptions {
    pub language_first: i32,
    pub language_second: i32,
    pub language_speech_recognition: i32,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for AutoDetectionOptions {
    fn default() -> Self {
        Self {
            language_first: 0,
            language_second: 17,
            language_speech_recognition: 17,
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct HibiThemeConfig {
    pub surface: String,
    pub accent_hue: f64,
    pub accent_chroma: f64,
    pub custom_bg_hex: String,
    pub custom_surface_hex: String,
    pub custom_text_hex: String,
    pub density: String,
    pub font_family: String,
    pub font_scale: f64,
    pub radius_scale: String,
    pub glass_blur: u32,
    pub surface_opacity: f64,
    pub light_mode: bool,
    pub shader_enabled: bool,
    pub noise_enabled: bool,
}

impl Default for HibiThemeConfig {
    fn default() -> Self {
        Self {
            surface: "graphite".to_string(),
            accent_hue: 268.0,
            accent_chroma: 0.175,
            custom_bg_hex: String::new(),
            custom_surface_hex: String::new(),
            custom_text_hex: String::new(),
            density: "comfortable".to_string(),
            font_family: "jakarta".to_string(),
            font_scale: 1.0,
            radius_scale: "balanced".to_string(),
            glass_blur: 0,
            surface_opacity: 1.0,
            light_mode: false,
            shader_enabled: false,
            noise_enabled: false,
        }
    }
}

impl HibiThemeConfig {
    pub fn sanitized(mut self) -> Self {
        if self.surface == "sakura-day" {
            self.surface = "light".to_string();
        } else if !["cozy-dark", "oled", "graphite", "light"].contains(&self.surface.as_str()) {
            self.surface = "graphite".to_string();
        }
        if !["compact", "comfortable", "spacious"].contains(&self.density.as_str()) {
            self.density = "comfortable".to_string();
        }
        if !["inter", "jakarta", "ibm", "mono", "system"].contains(&self.font_family.as_str()) {
            self.font_family = "inter".to_string();
        }
        if !["sharp", "balanced", "pill"].contains(&self.radius_scale.as_str()) {
            self.radius_scale = "balanced".to_string();
        }
        self.accent_hue = self.accent_hue.clamp(0.0, 360.0);
        self.accent_chroma = self.accent_chroma.clamp(0.0, 0.28);
        self.font_scale = self.font_scale.clamp(0.85, 1.30);
        self.glass_blur = 0;
        self.surface_opacity = 1.0;
        self.shader_enabled = false;
        self.noise_enabled = false;
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct Options {
    pub hibi_theme: HibiThemeConfig,
    pub application: ApplicationOptions,
    pub exceptions: ExceptionsOptions,
    pub contents: ContentsOptions,
    pub advanced: AdvancedOptions,
    pub appearance: AppearanceOptions,
    pub internet: InternetOptions,
    pub hot_keys: HotKeysOptions,
    pub offline_dictionaries: Vec<serde_json::Value>,
    pub ocr: OcrOptions,
    pub update: UpdateOptions,
    pub disabled_services: Vec<i32>,
    pub proxy: ProxyOptions,
    pub dictionaries_order: Vec<i32>,
    pub disabled_languages: Vec<i32>,
    pub disabled_dictionaries: Vec<i32>,
    pub dictionary: DictionaryOptions,
    pub language_pairs: Vec<[i32; 2]>,
    pub general: GeneralOptions,
    pub services_order: Vec<i32>,
    pub auto_detection: AutoDetectionOptions,
    pub ai_services: crate::ai_services::AiServicesConfig,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            hibi_theme: HibiThemeConfig::default(),
            application: ApplicationOptions::default(),
            exceptions: ExceptionsOptions::default(),
            contents: ContentsOptions::default(),
            advanced: AdvancedOptions::default(),
            appearance: AppearanceOptions::default(),
            internet: InternetOptions::default(),
            hot_keys: HotKeysOptions::default(),
            offline_dictionaries: Vec::new(),
            ocr: OcrOptions::default(),
            update: UpdateOptions::default(),
            disabled_services: Vec::new(),
            proxy: ProxyOptions::default(),
            dictionaries_order: vec![10, 19, 20, 14, 17, 18, 22, 24, 25, 26, 29],
            disabled_languages: Vec::new(),
            disabled_dictionaries: Vec::new(),
            dictionary: DictionaryOptions::default(),
            language_pairs: Vec::new(),
            general: GeneralOptions::default(),
            services_order: vec![1, 5, 12, 13, 11, 26, 28, 30, 31],
            auto_detection: AutoDetectionOptions::default(),
            ai_services: crate::ai_services::AiServicesConfig::default(),
            extra: BTreeMap::new(),
        }
    }
}

pub type HistoryTranslation = (i32, i32, i32, String);
pub type HistoryEntry = (String, Vec<HistoryTranslation>, bool);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowPlacementRect {
    pub flags: u32,
    pub show_cmd: u32,
    pub min_x: i32,
    pub min_y: i32,
    pub max_x: i32,
    pub max_y: i32,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl WindowPlacementRect {
    pub fn width(&self) -> i32 {
        self.right - self.left
    }

    pub fn height(&self) -> i32 {
        self.bottom - self.top
    }

    pub fn from_hex(hex: &str) -> Option<Self> {
        let hex = hex.trim();
        if hex.len() != 88 {
            return None;
        }
        let mut bytes = [0u8; 44];
        for i in 0..44 {
            bytes[i] = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
        }
        let read_u32 = |off: usize| -> u32 {
            u32::from_le_bytes(bytes[off..off + 4].try_into().unwrap())
        };
        let read_i32 = |off: usize| -> i32 {
            i32::from_le_bytes(bytes[off..off + 4].try_into().unwrap())
        };
        let length = read_u32(0);
        if length != 44 {
            return None;
        }
        Some(Self {
            flags: read_u32(4),
            show_cmd: read_u32(8),
            min_x: read_i32(12),
            min_y: read_i32(16),
            max_x: read_i32(20),
            max_y: read_i32(24),
            left: read_i32(28),
            top: read_i32(32),
            right: read_i32(36),
            bottom: read_i32(40),
        })
    }

    pub fn to_hex(&self) -> String {
        let mut bytes = [0u8; 44];
        let mut write_u32 = |off: usize, val: u32| {
            bytes[off..off + 4].copy_from_slice(&val.to_le_bytes());
        };
        write_u32(0, 44);
        write_u32(4, self.flags);
        write_u32(8, self.show_cmd);
        write_u32(12, self.min_x as u32);
        write_u32(16, self.min_y as u32);
        write_u32(20, self.max_x as u32);
        write_u32(24, self.max_y as u32);
        write_u32(28, self.left as u32);
        write_u32(32, self.top as u32);
        write_u32(36, self.right as u32);
        write_u32(40, self.bottom as u32);
        bytes.iter().map(|b| format!("{:02X}", b)).collect()
    }
}

pub fn colorref_to_hex(colorref: u32) -> String {
    let r = colorref & 0xFF;
    let g = (colorref >> 8) & 0xFF;
    let b = (colorref >> 16) & 0xFF;
    format!("#{:02X}{:02X}{:02X}", r, g, b)
}

pub fn hex_to_colorref(hex: &str) -> Option<u32> {
    let s = hex.trim().trim_start_matches('#');
    let (r, g, b) = match s.len() {
        6 => (
            u32::from_str_radix(&s[0..2], 16).ok()?,
            u32::from_str_radix(&s[2..4], 16).ok()?,
            u32::from_str_radix(&s[4..6], 16).ok()?,
        ),
        3 => {
            let expand = |c: &str| u32::from_str_radix(c, 16).ok().map(|v| v * 17);
            (expand(&s[0..1])?, expand(&s[1..2])?, expand(&s[2..3])?)
        }
        _ => return None,
    };
    Some(r | (g << 8) | (b << 16))
}

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub assets_dir: PathBuf,
}

impl AppPaths {
    pub fn resolve() -> Result<Self, ConfigError> {
        Self::resolve_with_resource_dir(None)
    }

    pub fn resolve_with_resource_dir(resource_dir: Option<&Path>) -> Result<Self, ConfigError> {
        let assets_dir = resolve_assets_dir_near(resource_dir);
        if !is_assets_dir(&assets_dir) {
            return Err(ConfigError::Io {
                path: assets_dir,
                source: std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "Hibi assets directory was not found",
                ),
            });
        }
        let data_dir = resolve_data_dir(&assets_dir)?;
        Ok(Self {
            data_dir,
            assets_dir,
        })
    }

    pub fn for_testing(data_dir: PathBuf, assets_dir: PathBuf) -> Result<Self, ConfigError> {
        ensure_not_real_appdata(&data_dir)?;
        Ok(Self {
            data_dir,
            assets_dir,
        })
    }

    pub fn options_path(&self) -> PathBuf {
        self.data_dir.join("Options.json")
    }

    pub fn history_path(&self) -> PathBuf {
        self.data_dir.join("History.json")
    }

    pub fn load_options(&self) -> Result<Options, ConfigError> {
        self.load_options_with_status().map(|(opts, _)| opts)
    }

    pub fn load_options_with_status(&self) -> Result<(Options, SecretStorageStatus), ConfigError> {
        let path = self.options_path();
        if !path.exists() {
            return Ok((
                Options::default(),
                default_secret_storage_status(&self.data_dir),
            ));
        }
        let raw = fs::read_to_string(&path).map_err(|source| ConfigError::Io {
            path: path.clone(),
            source,
        })?;
        let mut options: Options =
            parse_lenient_json(&raw).map_err(|source| ConfigError::Json { path, source })?;
        let repo_migrated = match crate::updater::migrate_legacy_github_repo(
            &options.update.github_repo,
        ) {
            Some(canonical) => {
                options.update.github_repo = canonical.to_string();
                true
            }
            None => false,
        };
        let status = unprotect_options_in_place_in_dir(&mut options, &self.data_dir);
        if repo_migrated || (status.protected_at_rest && status.migrated_plaintext_count > 0) {
            let _ = self.save_options(&options);
        }
        Ok((options, status))
    }

    pub fn save_options(&self, options: &Options) -> Result<(), ConfigError> {
        self.save_options_with_status(options).map(|_| ())
    }

    pub fn save_options_with_status(
        &self,
        options: &Options,
    ) -> Result<SecretStorageStatus, ConfigError> {
        let path = self.options_path();
        ensure_not_real_appdata(&path)?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|source| ConfigError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }
        let (disk_options, protected_count, backend) =
            protect_options_for_disk_in_dir(options, &self.data_dir)
                .map_err(|e| ConfigError::SecretProtection(e.to_string()))?;
        let serialized =
            serde_json::to_string_pretty(&disk_options).map_err(|source| ConfigError::Json {
                path: path.clone(),
                source,
            })?;
        let mut with_bom = String::with_capacity(serialized.len() + 3);
        with_bom.push('\u{feff}');
        with_bom.push_str(&serialized);

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp_path = path.with_file_name(format!(
            "Options.json.tmp.{}.{}",
            std::process::id(),
            nanos
        ));
        write_private_file(&tmp_path, with_bom.as_bytes()).map_err(|source| ConfigError::Io {
            path: tmp_path.clone(),
            source,
        })?;
        if let Err(rename_err) = fs::rename(&tmp_path, &path) {
            let _ = fs::remove_file(&tmp_path);
            write_private_file(&path, with_bom.as_bytes()).map_err(|_| ConfigError::Io {
                path,
                source: rename_err,
            })?;
        }
        Ok(SecretStorageStatus {
            protected_at_rest: backend != "unavailable",
            backend: backend.to_string(),
            encrypted_field_count: protected_count,
            migrated_plaintext_count: 0,
            unreadable_count: 0,
        })
    }

    pub fn load_history(&self) -> Result<Vec<HistoryEntry>, ConfigError> {
        let path = self.history_path();
        if !path.exists() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(&path).map_err(|source| ConfigError::Io {
            path: path.clone(),
            source,
        })?;
        parse_lenient_json(&raw).map_err(|source| ConfigError::Json { path, source })
    }

    pub fn save_history(&self, entries: &[HistoryEntry]) -> Result<(), ConfigError> {
        let path = self.history_path();
        ensure_not_real_appdata(&path)?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|source| ConfigError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }
        let serialized =
            serde_json::to_string(entries).map_err(|source| ConfigError::Json {
                path: path.clone(),
                source,
            })?;
        fs::write(&path, serialized).map_err(|source| ConfigError::Io { path, source })
    }
}

fn ensure_not_real_appdata(candidate: &Path) -> Result<(), ConfigError> {
    let _ = candidate;
    Ok(())
}

fn write_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        Ok(())
    }
    #[cfg(not(unix))]
    {
        fs::write(path, bytes)
    }
}

fn resolve_data_dir(assets_dir: &Path) -> Result<PathBuf, ConfigError> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--appdata-dir" {
            if let Some(dir) = args.next() {
                let p = PathBuf::from(dir);
                ensure_not_real_appdata(&p)?;
                return Ok(p);
            }
        } else if let Some(rest) = arg.strip_prefix("--appdata-dir=") {
            let p = PathBuf::from(rest);
            ensure_not_real_appdata(&p)?;
            return Ok(p);
        }
    }

    if let Ok(env_dir) = std::env::var("HIBI_APPDATA") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            ensure_not_real_appdata(&p)?;
            return Ok(p);
        }
    }

    for base in candidate_roots() {
        let sandbox = base.join(".sandbox").join("appdata").join("Hibi");
        if sandbox.exists() {
            ensure_not_real_appdata(&sandbox)?;
            return Ok(sandbox);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            let portable = exe_dir.join("Data");
            if portable.exists() {
                ensure_not_real_appdata(&portable)?;
                return Ok(portable);
            }
        }
    }

    if let Some(roaming) = dirs_next::data_dir() {
        let user_dir = roaming.join("Hibi");
        ensure_not_real_appdata(&user_dir)?;
        return Ok(user_dir);
    }

    let fallback = assets_dir
        .parent()
        .unwrap_or(assets_dir)
        .join(".sandbox")
        .join("appdata")
        .join("Hibi");
    ensure_not_real_appdata(&fallback)?;
    Ok(fallback)
}

fn candidate_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        let mut cur = Some(cwd.as_path());
        while let Some(p) = cur {
            roots.push(p.to_path_buf());
            cur = p.parent();
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent();
        while let Some(p) = cur {
            roots.push(p.to_path_buf());
            cur = p.parent();
        }
    }
    if let Some(manifest) = option_env!("CARGO_MANIFEST_DIR") {
        let p = PathBuf::from(manifest);
        roots.push(p.clone());
        if let Some(parent) = p.parent() {
            roots.push(parent.to_path_buf());
        }
    }
    roots
}

fn is_assets_dir(dir: &Path) -> bool {
    dir.join("Services").is_dir() && dir.join("Themes").is_dir()
}

fn push_unique_path(paths: &mut Vec<PathBuf>, path: PathBuf) {
    if !paths.iter().any(|existing| existing == &path) {
        paths.push(path);
    }
}

/// Packaged layouts that `candidate_roots()` misses.
/// macOS apps keep the binary in `Contents/MacOS` and the bundled files in
/// `Contents/Resources/assets`, so joining `assets` to the executable directory
/// never finds them.
fn packaged_asset_candidates(exe: &Path) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let Some(exe_dir) = exe.parent() else {
        return candidates;
    };

    push_unique_path(&mut candidates, exe_dir.join("assets"));

    if exe_dir.file_name().and_then(|name| name.to_str()) == Some("MacOS") {
        if let Some(contents_dir) = exe_dir.parent() {
            push_unique_path(
                &mut candidates,
                contents_dir.join("Resources").join("assets"),
            );
        }
    }

    if let Some(parent) = exe_dir.parent() {
        push_unique_path(&mut candidates, parent.join("Resources").join("assets"));
    }

    candidates
}

fn resolve_assets_dir_from(
    env_override: Option<&Path>,
    resource_dir: Option<&Path>,
    cwd: Option<&Path>,
    exe: Option<&Path>,
    manifest_dir: Option<&Path>,
) -> PathBuf {
    if let Some(env_dir) = env_override {
        if env_dir.exists() {
            return env_dir.to_path_buf();
        }
    }

    if let Some(resource_dir) = resource_dir {
        let bundled = resource_dir.join("assets");
        if is_assets_dir(&bundled) {
            return bundled;
        }
        if is_assets_dir(resource_dir) {
            return resource_dir.to_path_buf();
        }
    }

    let mut roots = Vec::new();
    if let Some(cwd) = cwd {
        let mut cur = Some(cwd);
        while let Some(path) = cur {
            push_unique_path(&mut roots, path.to_path_buf());
            cur = path.parent();
        }
    }
    for base in &roots {
        let assets = base.join("assets");
        if is_assets_dir(&assets) {
            return assets;
        }
    }

    if let Some(exe) = exe {
        for candidate in packaged_asset_candidates(exe) {
            if is_assets_dir(&candidate) {
                return candidate;
            }
        }
        let mut cur = exe.parent();
        while let Some(path) = cur {
            push_unique_path(&mut roots, path.to_path_buf());
            cur = path.parent();
        }
    }
    if let Some(manifest_dir) = manifest_dir {
        push_unique_path(&mut roots, manifest_dir.to_path_buf());
        if let Some(parent) = manifest_dir.parent() {
            push_unique_path(&mut roots, parent.to_path_buf());
        }
    }

    for base in roots {
        let assets = base.join("assets");
        if is_assets_dir(&assets) {
            return assets;
        }
    }

    PathBuf::from("assets")
}

pub fn resolve_assets_dir() -> PathBuf {
    resolve_assets_dir_near(None)
}

pub fn resolve_assets_dir_near(resource_dir: Option<&Path>) -> PathBuf {
    let env_override = std::env::var("HIBI_ASSETS_DIR")
        .ok()
        .map(|value| PathBuf::from(value.trim()))
        .filter(|path| !path.as_os_str().is_empty());
    let cwd = std::env::current_dir().ok();
    let exe = std::env::current_exe().ok();
    let manifest_dir = option_env!("CARGO_MANIFEST_DIR").map(PathBuf::from);
    resolve_assets_dir_from(
        env_override.as_deref(),
        resource_dir,
        cwd.as_deref(),
        exe.as_deref(),
        manifest_dir.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_marker_assets(dir: &Path) {
        std::fs::create_dir_all(dir.join("Services")).expect("create Services");
        std::fs::create_dir_all(dir.join("Themes")).expect("create Themes");
    }

    #[test]
    fn resolves_macos_bundle_resources_when_cwd_has_no_assets() {
        let root = std::env::temp_dir().join(format!(
            "hibi-macos-assets-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let exe = root
            .join("Hibi.app")
            .join("Contents")
            .join("MacOS")
            .join("hibi");
        let bundled = root
            .join("Hibi.app")
            .join("Contents")
            .join("Resources")
            .join("assets");
        std::fs::create_dir_all(exe.parent().unwrap()).expect("create MacOS dir");
        std::fs::write(&exe, b"").expect("create fake executable");
        write_marker_assets(&bundled);

        let resolved = resolve_assets_dir_from(None, None, Some(Path::new("/")), Some(&exe), None);
        assert_eq!(resolved, bundled);

        let from_resource_dir = resolve_assets_dir_from(
            None,
            bundled.parent(),
            Some(Path::new("/")),
            Some(&exe),
            None,
        );
        assert_eq!(from_resource_dir, bundled);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolves_assets_beside_the_executable() {
        let root = std::env::temp_dir().join(format!(
            "hibi-exe-assets-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let exe_dir = root.join("Hibi");
        let exe = exe_dir.join("hibi");
        let assets = exe_dir.join("assets");
        std::fs::create_dir_all(&exe_dir).expect("create exe dir");
        std::fs::write(&exe, b"").expect("create fake executable");
        write_marker_assets(&assets);

        let resolved = resolve_assets_dir_from(None, None, Some(Path::new("/")), Some(&exe), None);
        assert_eq!(resolved, assets);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_sandbox_options_and_history() {
        let assets = resolve_assets_dir();
        let sandbox = assets
            .parent()
            .unwrap()
            .join(".sandbox")
            .join("appdata")
            .join("Hibi");
        if sandbox.exists() {
            let paths = AppPaths::for_testing(sandbox, assets).expect("sandbox allowed");
            let opts = paths.load_options().expect("load Options.json");
            assert_eq!(opts.appearance.theme_name, "Flat Dark");
            assert_eq!(opts.general.locale_folder_name, "Portuguese (Brazilian)");
            assert_eq!(opts.hot_keys.hot_key_main_window, 33472);
            let hist = paths.load_history().expect("load History.json");
            assert!(!hist.is_empty());
        }
    }

    #[test]
    fn legacy_update_repository_slug_is_migrated_and_persisted_on_load() {
        let assets = resolve_assets_dir();
        let data_dir = std::env::temp_dir().join(format!(
            "hibi-config-migration-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&data_dir);
        std::fs::create_dir_all(&data_dir).expect("create temp data dir");

        let paths = AppPaths::for_testing(data_dir, assets).expect("temp dir allowed");
        let mut options = Options::default();
        options.update.github_repo = "hibi-app/hibi".to_string();
        std::fs::write(
            paths.options_path(),
            serde_json::to_string(&options).expect("serialize options"),
        )
        .expect("write Options.json");

        let loaded = paths.load_options().expect("load Options.json");
        assert_eq!(
            loaded.update.github_repo,
            crate::updater::DEFAULT_GITHUB_REPO,
            "a persisted legacy slug must be migrated on load"
        );

        let on_disk = std::fs::read_to_string(paths.options_path()).expect("read Options.json");
        assert!(
            on_disk.contains(crate::updater::DEFAULT_GITHUB_REPO),
            "the migrated repository must be written back to disk"
        );
        assert!(
            !on_disk.contains("hibi-app/hibi"),
            "the legacy slug must not survive on disk"
        );

        let _ = std::fs::remove_dir_all(&paths.data_dir);
    }

    #[test]
    fn placement_hex_roundtrip() {        let hex = "2C0000000000000001000000FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF807000030010000060A00009E020000";
        let rect = WindowPlacementRect::from_hex(hex).expect("valid placement");
        assert_eq!(rect.left, 2040);
        assert_eq!(rect.top, 304);
        assert_eq!(rect.width(), 526);
        assert_eq!(rect.height(), 366);
        assert_eq!(rect.to_hex(), hex);
    }

    #[test]
    fn colorref_conversions() {
        assert_eq!(colorref_to_hex(15790320), "#F0F0F0");
        assert_eq!(colorref_to_hex(8023133), "#5D6C7A");
        assert_eq!(hex_to_colorref("#5D6C7A"), Some(8023133));
    }

    #[test]
    fn hibi_theme_defaults_roundtrip_and_sanitize() {
        let opts = Options::default();
        assert_eq!(opts.hibi_theme.surface, "graphite");
        assert!(!opts.hibi_theme.light_mode);
        assert!(!opts.application.onboarding_completed);
        assert!(!opts.advanced.switch_mouse_mode_on_tray_click);
        let json = serde_json::to_string(&opts).expect("serialize options");
        assert!(json.contains("\"HibiTheme\""));
        assert!(json.contains("\"accentHue\""));
        assert!(json.contains("\"OnboardingCompleted\""));
        let back: Options = serde_json::from_str(&json).expect("deserialize options");
        assert_eq!(back.hibi_theme, opts.hibi_theme);

        let legacy: Options = serde_json::from_str("{\"General\":{}}").expect("legacy options");
        assert_eq!(legacy.hibi_theme, HibiThemeConfig::default());
        assert!(!legacy.application.onboarding_completed);

        let dirty = HibiThemeConfig {
            surface: "midnight-sakura".into(),
            accent_hue: 900.0,
            accent_chroma: 3.0,
            font_scale: 0.1,
            glass_blur: 99,
            surface_opacity: 0.0,
            shader_enabled: true,
            noise_enabled: true,
            ..HibiThemeConfig::default()
        }
        .sanitized();
        assert_eq!(dirty.surface, "graphite");
        assert_eq!(dirty.accent_hue, 360.0);
        assert_eq!(dirty.accent_chroma, 0.28);
        assert_eq!(dirty.font_scale, 0.85);
        assert_eq!(dirty.glass_blur, 0);
        assert_eq!(dirty.surface_opacity, 1.0);
        assert!(!dirty.shader_enabled);
        assert!(!dirty.noise_enabled);

        let day = HibiThemeConfig {
            surface: "sakura-day".into(),
            ..HibiThemeConfig::default()
        }
        .sanitized();
        assert_eq!(day.surface, "light");

        let legacy_glass = HibiThemeConfig {
            surface: "glass-dark".into(),
            ..HibiThemeConfig::default()
        }
        .sanitized();
        assert_eq!(legacy_glass.surface, "graphite");
    }

    #[test]
    fn allows_hibi_appdata_path() {
        if let Some(roaming) = dirs_next::data_dir() {
            let hibi_path = roaming.join("Hibi").join("Options.json");
            assert!(ensure_not_real_appdata(&hibi_path).is_ok());
        }
    }

    #[test]
    fn single_word_auto_lookup_options_roundtrip_and_legacy_defaults() {
        let opts = Options::default();
        assert!(opts.dictionary.auto_lookup.enabled);
        assert!(opts.dictionary.auto_lookup.show_in_popup_icons);
        assert_eq!(opts.dictionary.auto_lookup.trigger_mode, "while-typing");
        assert_eq!(opts.dictionary.auto_lookup.source_mode, "offline-then-online");
        assert_eq!(opts.dictionary.auto_lookup.debounce_ms, 320);

        let json = serde_json::to_string(&opts).expect("serialize options");
        assert!(json.contains("\"AutoLookup\""));
        assert!(json.contains("\"showInPopupIcons\":true"));
        assert!(json.contains("\"triggerMode\":\"while-typing\""));
        let back: Options = serde_json::from_str(&json).expect("deserialize options");
        assert_eq!(back.dictionary.auto_lookup, opts.dictionary.auto_lookup);

        let legacy: Options =
            serde_json::from_str("{\"Dictionary\":{\"ShowServicesPane\":false}}")
                .expect("deserialize legacy options");
        assert!(!legacy.dictionary.show_services_pane);
        assert_eq!(
            legacy.dictionary.auto_lookup,
            SingleWordAutoLookupOptions::default()
        );
        let partial_legacy: Options = serde_json::from_str(
            "{\"Dictionary\":{\"AutoLookup\":{\"enabled\":true,\"showInPopup\":false}}}",
        )
        .expect("deserialize partial legacy auto lookup");
        assert!(!partial_legacy.dictionary.auto_lookup.show_in_popup);
        assert!(partial_legacy.dictionary.auto_lookup.show_in_popup_icons);
    }
}
