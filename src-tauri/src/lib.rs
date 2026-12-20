pub mod ai_services;
pub mod assets;
pub mod audio;
pub mod config;
pub mod deepl_free;
pub mod google_lens_ocr;
pub mod i18n_locales;
pub mod js_runtime;
pub mod json_clean;
pub mod libretranslate;
pub mod locale;
pub mod modern_dictionary;
pub mod mymemory;
pub mod native_voices;
pub mod pdf_fonts;
pub mod platform_capabilities;
pub mod plugin_docs;
pub mod plugin_registry;
pub mod resilience;
pub mod secret_store;
pub mod services_extra;
pub mod single_instance;
pub mod spellcheck;
pub mod system_health;
pub mod theme;
pub mod token_fetcher;
pub mod translation_cache_db;
pub mod updater;
pub mod wikimedia;
pub mod win32_hooks;

use crate::ai_services::{
    ai_services_to_service_metas, fetch_ai_models as exec_fetch_ai_models, run_ai_ocr,
    run_ai_ocr_structured, run_ai_stt, run_ai_text_transform, run_ai_translation,
    run_ai_translation_stream, run_ai_tts, run_ai_web_search, sanitize_transform_output,
    test_ai_service as exec_test_ai_service, AiCapability, AiServiceConfig, AiTestResult,
    AI_SERVICE_ID_BASE,
};
use crate::resilience::CancelToken;

use crate::assets::{
    convert_text_layout, discover_history_plugins, discover_services, load_keyboard_layouts,
    load_languages, load_ocr_languages, load_ui_icons, HistoryPluginDescriptor, KeyboardLayout,
    LanguageInfo, ServiceDescriptor,
};
use crate::audio::AudioPlayer;
use crate::config::{AppPaths, HibiThemeConfig, HistoryEntry, Options, WindowPlacementRect};
use crate::js_runtime::{
    load_all_service_metas, run_history_export, run_service_detect_language, run_service_listen,
    run_service_translation, ServiceMeta, TranslationOutput, CAP_DETECT_LANGUAGE, CAP_DICTIONARY,
    CAP_LISTEN, CAP_TRANSLATE,
};
use crate::locale::{list_locales, load_license_text, load_locale, LoadedLocale};
use crate::native_voices::{
    NativeVoiceManager, NativeVoiceSpeakRequest, NativeVoiceSpeakResult, NativeVoiceStatus,
    NativeVoicesDiscoveryResponse,
};
use crate::plugin_docs::{
    get_embedded_plugin_doc, get_embedded_plugin_docs, search_embedded_plugin_docs,
    PluginDocEntryDto, PluginDocSearchHitDto, PluginDocsBundleDto,
};
use crate::secret_store::SecretStorageStatus;
use crate::services_extra::{
    google_autocomplete, ocr_recognize_png, ocr_recognize_png_structured,
    ocr_recognize_png_winrt_structured, recognize_speech_once, render_xdxf_article_html,
    yandex_spellcheck, OcrStructuredResultDto,
};
use crate::single_instance::{
    parse_second_instance_intent, SingleInstanceEventPayload, SingleInstanceIntent,
    SingleInstanceRuntime, SingleInstanceStatusDto, SINGLE_INSTANCE_EVENT_NAME,
};
use crate::spellcheck::{
    add_word_to_native_dictionary, detect_spellcheck_language, list_native_spellcheck_languages,
    run_native_system_spellcheck, NativeSpellMatch, NativeSpellResponse,
};
use crate::theme::{list_themes, load_theme, ResolvedTheme};
use crate::token_fetcher::TokenManager;
use crate::updater::{
    check_github_updates, clear_pending_install_error, download_update_installer,
    fetch_github_releases, launch_installer_and_relaunch, normalize_github_repo,
    read_pending_install_error, reveal_update_artifact, sanitize_interval_minutes,
    spawn_background_updater, AppUpdateStatus, GitHubReleaseEntry, UpdateCheckResult,
    UpdaterRuntime, APP_VERSION,
};
use crate::win32_hooks::{
    bring_window_to_foreground, capture_screen_region_rgba, capture_selected_text,
    capture_virtual_screen_fast, crop_rgba_to_png, encode_rgba_for_extension,
    encode_rgba_to_fast_png, get_clipboard_text, get_cursor_position, get_foreground_window_info,
    get_monitor_work_area_at, get_virtual_screen_rect, get_window_at_cursor_info,
    get_work_area_rect, is_foreground_desktop_or_own, open_url_with_browser,
    replace_selected_text, replace_selected_text_with_options, send_unicode_text,
    set_clipboard_image_rgba, set_clipboard_text,
    set_hotkey_recording as set_hook_hotkey_recording, set_window_exclude_from_capture,
    start_global_hooks, update_hook_config,
    validate_hotkeys_no_conflicts, HookEvent, HotkeySpec, WindowInspectInfo,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use tauri::image::Image;
use tauri::ipc::Channel;
use tauri::menu::{
    CheckMenuItemBuilder, Menu, MenuItemBuilder, PredefinedMenuItem, Submenu,
};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Position, RunEvent,
    Size, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

#[derive(Clone)]
pub struct CapturedScreen {
    pub seq: u64,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub rgba: Vec<u8>,
    pub preview_bytes: Vec<u8>,
    pub preview_mime: String,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CapturedScreenMeta {
    pub seq: u64,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub mime: String,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContinuousOcrRegionDto {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub ocr_lang_id: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContinuousOcrFrameResultDto {
    pub changed: bool,
    pub mean_abs_diff: f32,
    pub changed_cell_ratio: f32,
    pub width: u32,
    pub height: u32,
    pub image_base64: Option<String>,
}

impl CapturedScreen {
    pub fn meta(&self) -> CapturedScreenMeta {
        CapturedScreenMeta {
            seq: self.seq,
            x: self.x,
            y: self.y,
            width: self.width,
            height: self.height,
            mime: self.preview_mime.clone(),
            mode: self.mode.clone(),
        }
    }

    pub fn to_data_url(&self) -> String {
        let b64 = base64::engine::general_purpose::STANDARD.encode(&self.preview_bytes);
        format!("data:{};base64,{b64}", self.preview_mime)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrWorkspacePayloadDto {
    pub id: String,
    pub image_data_url: String,
    pub mime_type: String,
    pub image_width: u32,
    pub image_height: u32,
    pub ocr_lang_id: i32,
    pub provider_id: String,
    pub source_kind: String,
    pub initial_result: Option<OcrStructuredResultDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayMenuLabels {
    pub tooltip: String,
    pub open_hibi: String,
    pub text_recognition: String,
    pub dictionary: String,
    pub history: String,
    pub keyboard: String,
    pub enable_global_hotkeys: String,
    pub mouse_mode: String,
    pub mouse_enabled: String,
    pub mouse_show_icon: String,
    pub mouse_show_translation: String,
    pub mouse_show_translation_and_read: String,
    pub options: String,
    pub about_hibi: String,
    pub exit: String,
}

pub struct AppState {
    pub paths: AppPaths,
    pub options: Arc<RwLock<Options>>,
    pub history: Arc<RwLock<Vec<HistoryEntry>>>,
    pub languages: Vec<LanguageInfo>,
    pub keyboard_layouts: BTreeMap<i32, KeyboardLayout>,
    pub ocr_languages: BTreeMap<i32, String>,
    pub ui_icons: BTreeMap<u32, String>,
    pub services: Vec<ServiceDescriptor>,
    pub service_metas: Vec<ServiceMeta>,
    pub history_plugins: Vec<HistoryPluginDescriptor>,
    pub token_manager: TokenManager,
    pub audio_player: AudioPlayer,
    pub native_voices: NativeVoiceManager,
    pub license_text: String,
    pub initial_theme: ResolvedTheme,
    pub cached_theme: Arc<RwLock<ResolvedTheme>>,
    pub available_themes: Vec<String>,
    pub initial_locale: LoadedLocale,
    pub cached_locale: Arc<RwLock<LoadedLocale>>,
    pub tray_labels: Arc<RwLock<Option<TrayMenuLabels>>>,
    pub available_locales: Vec<String>,
    pub window_queries: Arc<Mutex<BTreeMap<String, String>>>,
    pub popup_anchor: Arc<Mutex<Option<(f64, f64)>>>,
    pub popup_icons_anchor: Arc<Mutex<Option<(f64, f64)>>>,
    pub captured_screen: Arc<Mutex<Option<CapturedScreen>>>,
    pub capture_seq: Arc<AtomicU64>,
    pub app_exiting: Arc<AtomicBool>,
    pub pending_ocr_workspace: Arc<Mutex<Option<OcrWorkspacePayloadDto>>>,
    pub continuous_ocr_region: Arc<Mutex<Option<ContinuousOcrRegionDto>>>,
    pub continuous_ocr_prev_luma: Arc<Mutex<BTreeMap<String, Vec<u8>>>>,
    pub updater: Arc<UpdaterRuntime>,
    pub secret_storage: Arc<RwLock<SecretStorageStatus>>,
    pub health: Arc<system_health::SystemHealthManager>,
    pub wikimedia_cache: wikimedia::WikimediaCache,
    pub pdf_font_cache: pdf_fonts::PdfFontCache,
    pub translation_cache_db: Arc<translation_cache_db::TranslationCacheDb>,
    pub active_translation_streams: Arc<Mutex<BTreeMap<String, CancelToken>>>,
}

impl AppState {
    pub fn initialize(paths: AppPaths) -> Result<Self, String> {
        let (mut options, secret_storage) = paths
            .load_options_with_status()
            .map_err(|e| e.to_string())?;
        let history = paths.load_history().map_err(|e| e.to_string())?;
        let languages = load_languages(&paths.assets_dir).map_err(|e| e.to_string())?;
        let keyboard_layouts =
            load_keyboard_layouts(&paths.assets_dir).map_err(|e| e.to_string())?;
        let ocr_languages = load_ocr_languages(&paths.assets_dir).map_err(|e| e.to_string())?;
        let ui_icons = load_ui_icons(&paths.assets_dir).map_err(|e| e.to_string())?;
        let services = discover_services(&paths.assets_dir).map_err(|e| e.to_string())?;
        let service_metas =
            load_all_service_metas(&paths.assets_dir, &services, &options)
                .map_err(|e| e.to_string())?;
        let history_plugins =
            discover_history_plugins(&paths.assets_dir).map_err(|e| e.to_string())?;
        let license_text = load_license_text(&paths.assets_dir).map_err(|e| e.to_string())?;
        let available_themes = list_themes(&paths.assets_dir).map_err(|e| e.to_string())?;
        let theme_name = if options.appearance.enable_window_style {
            options.appearance.theme_name.clone()
        } else {
            "--- Default ---".to_string()
        };
        let initial_theme = load_theme(&paths.assets_dir, &theme_name)
            .unwrap_or_else(|_| ResolvedTheme::default_native());
        let available_locales = list_locales(&paths.assets_dir).map_err(|e| e.to_string())?;
        let initial_locale = load_locale(&paths.assets_dir, &options.general.locale_folder_name)
            .map_err(|e| e.to_string())?;

        if options.services_order.is_empty() {
            options.services_order = service_metas
                .iter()
                .filter(|m| (m.capabilities & CAP_TRANSLATE) != 0)
                .map(|m| m.id)
                .collect();
        }
        if options.dictionaries_order.is_empty() {
            options.dictionaries_order = service_metas
                .iter()
                .filter(|m| (m.capabilities & CAP_DICTIONARY) != 0)
                .map(|m| m.id)
                .collect();
        }

        update_hook_config(
            options.hot_keys.clone(),
            options.exceptions.clone(),
            options.general.mouse_mode_on,
            options.advanced.enable_mouse_mode_on_ctrl,
        );

        let initial_tray_labels: Option<TrayMenuLabels> =
            fs::read_to_string(paths.data_dir.join("tray_labels.json"))
                .ok()
                .and_then(|raw| serde_json::from_str::<TrayMenuLabels>(&raw).ok());

        let translation_cache_db = Arc::new(translation_cache_db::TranslationCacheDb::new(
            paths.data_dir.join("translation_cache.sqlite3"),
        ));

        Ok(Self {
            paths,
            options: Arc::new(RwLock::new(options)),
            history: Arc::new(RwLock::new(history)),
            languages,
            keyboard_layouts,
            ocr_languages,
            ui_icons,
            services,
            service_metas,
            history_plugins,
            token_manager: TokenManager::new(),
            audio_player: AudioPlayer::spawn(),
            native_voices: NativeVoiceManager::spawn(),
            license_text,
            cached_theme: Arc::new(RwLock::new(initial_theme.clone())),
            initial_theme,
            available_themes,
            cached_locale: Arc::new(RwLock::new(initial_locale.clone())),
            tray_labels: Arc::new(RwLock::new(initial_tray_labels)),
            initial_locale,
            available_locales,
            window_queries: Arc::new(Mutex::new(BTreeMap::new())),
            popup_anchor: Arc::new(Mutex::new(None)),
            popup_icons_anchor: Arc::new(Mutex::new(None)),
            captured_screen: Arc::new(Mutex::new(None)),
            capture_seq: Arc::new(AtomicU64::new(0)),
            app_exiting: Arc::new(AtomicBool::new(false)),
            pending_ocr_workspace: Arc::new(Mutex::new(None)),
            continuous_ocr_region: Arc::new(Mutex::new(None)),
            continuous_ocr_prev_luma: Arc::new(Mutex::new(BTreeMap::new())),
            updater: Arc::new(UpdaterRuntime::new()),
            secret_storage: Arc::new(RwLock::new(secret_storage)),
            health: Arc::new(system_health::SystemHealthManager::new()),
            wikimedia_cache: wikimedia::WikimediaCache::new(),
            pdf_font_cache: pdf_fonts::PdfFontCache::new(),
            translation_cache_db,
            active_translation_streams: Arc::new(Mutex::new(BTreeMap::new())),
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapPayload {
    pub options: Options,
    pub theme: ResolvedTheme,
    pub available_themes: Vec<String>,
    pub locale: LoadedLocale,
    pub available_locales: Vec<String>,
    pub languages: Vec<LanguageInfo>,
    pub keyboard_layouts: BTreeMap<i32, KeyboardLayout>,
    pub ocr_languages: BTreeMap<i32, String>,
    pub ui_icons: BTreeMap<u32, String>,
    pub services: Vec<ServiceMeta>,
    pub history_plugins: Vec<HistoryPluginDescriptor>,
    pub license_text: String,
    pub data_dir: String,
    pub secret_storage: SecretStorageStatus,
}

fn current_ui_lang_code(options: &Options, languages: &[LanguageInfo]) -> String {
    languages
        .iter()
        .find(|l| l.id == options.general.language_to && !l.code.is_empty())
        .map(|l| l.code.clone())
        .unwrap_or_else(|| "en-US".to_string())
}

fn active_theme_for_options(paths: &AppPaths, options: &Options) -> ResolvedTheme {
    if !options.appearance.enable_window_style {
        return ResolvedTheme::default_native();
    }
    load_theme(&paths.assets_dir, &options.appearance.theme_name)
        .unwrap_or_else(|_| ResolvedTheme::default_native())
}

fn png_bytes_to_tauri_image(bytes: &[u8]) -> Option<Image<'static>> {
    let rgba = image::load_from_memory(bytes).ok()?.to_rgba8();
    let (w, h) = rgba.dimensions();
    Some(Image::new_owned(rgba.into_raw(), w, h))
}

fn update_tray_icon_for_mouse_mode(app: &AppHandle, assets_dir: &std::path::Path, mouse_on: bool) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let icon_file = if mouse_on {
            "tray_mouse_active.png"
        } else {
            "tray_default.png"
        };
        let path = assets_dir.join("hibi").join(icon_file);
        if let Ok(bytes) = fs::read(path) {
            if let Some(img) = png_bytes_to_tauri_image(&bytes) {
                let _ = tray.set_icon(Some(img));
            }
        }
    }
}

#[tauri::command]
fn get_bootstrap_state(state: State<'_, AppState>) -> Result<BootstrapPayload, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let theme = state
        .cached_theme
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| state.initial_theme.clone());
    let locale = state
        .cached_locale
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| state.initial_locale.clone());
    let mut services = state.service_metas.clone();
    services.extend(ai_services_to_service_metas(
        &options.ai_services,
        state.languages.len(),
    ));

    let secret_storage = state
        .secret_storage
        .read()
        .map(|g| g.clone())
        .unwrap_or_default();

    Ok(BootstrapPayload {
        options,
        theme,
        available_themes: state.available_themes.clone(),
        locale,
        available_locales: state.available_locales.clone(),
        languages: state.languages.clone(),
        keyboard_layouts: state.keyboard_layouts.clone(),
        ocr_languages: state.ocr_languages.clone(),
        ui_icons: state.ui_icons.clone(),
        services,
        history_plugins: state.history_plugins.clone(),
        license_text: state.license_text.clone(),
        data_dir: state.paths.data_dir.to_string_lossy().to_string(),
        secret_storage,
    })
}

#[tauri::command]
fn save_options(
    app: AppHandle,
    state: State<'_, AppState>,
    mut options: Options,
) -> Result<BootstrapPayload, String> {
    options.ai_services = options.ai_services.normalized();
    options.internet.normalize_in_place();
    validate_hotkeys_no_conflicts(&options.hot_keys)?;
    options.update.check_interval_minutes =
        sanitize_interval_minutes(options.update.check_interval_minutes);
    options.update.github_repo = normalize_github_repo(&options.update.github_repo);
    let saved_secret_status = state
        .paths
        .save_options_with_status(&options)
        .map_err(|e| e.to_string())?;
    if let Ok(mut sec) = state.secret_storage.write() {
        *sec = saved_secret_status;
    }
    let (prev_autostart, theme_changed, locale_changed) = {
        let mut g = state.options.write().map_err(|e| e.to_string())?;
        let prev = g.general.start_with_windows;
        let t_changed = g.appearance.theme_name != options.appearance.theme_name
            || g.appearance.enable_window_style != options.appearance.enable_window_style;
        let l_changed = g.general.locale_folder_name != options.general.locale_folder_name;
        *g = options.clone();
        (prev, t_changed, l_changed)
    };
    if theme_changed {
        let resolved = active_theme_for_options(&state.paths, &options);
        if let Ok(mut ct) = state.cached_theme.write() {
            *ct = resolved;
        }
    }
    if locale_changed {
        if let Ok(loaded) = load_locale(&state.paths.assets_dir, &options.general.locale_folder_name) {
            if let Ok(mut cl) = state.cached_locale.write() {
                *cl = loaded;
            }
        }
    }
    if prev_autostart != options.general.start_with_windows {
        apply_autostart(options.general.start_with_windows);
    }
    update_hook_config(
        options.hot_keys.clone(),
        options.exceptions.clone(),
        options.general.mouse_mode_on,
        options.advanced.enable_mouse_mode_on_ctrl,
    );
    update_tray_icon_for_mouse_mode(
        &app,
        &state.paths.assets_dir,
        options.general.mouse_mode_on,
    );
    if !options.general.mouse_mode_on {
        close_mouse_mode_overlays(&app);
    }
    refresh_tray_menu(&app);
    state.updater.config_notify.notify_one();

    let payload = get_bootstrap_state(state)?;
    let _ = app.emit("hibi://options-updated", &payload);
    Ok(payload)
}

#[tauri::command]
fn set_theme(
    app: AppHandle,
    state: State<'_, AppState>,
    theme_name: String,
    enable_window_style: bool,
) -> Result<ResolvedTheme, String> {
    let resolved = {
        let mut g = state.options.write().map_err(|e| e.to_string())?;
        g.appearance.theme_name = theme_name;
        g.appearance.enable_window_style = enable_window_style;
        state.paths.save_options(&g).map_err(|e| e.to_string())?;
        active_theme_for_options(&state.paths, &g)
    };
    if let Ok(mut ct) = state.cached_theme.write() {
        *ct = resolved.clone();
    }
    let _ = app.emit("hibi://theme-updated", &resolved);
    Ok(resolved)
}

#[tauri::command]
fn set_locale(
    app: AppHandle,
    state: State<'_, AppState>,
    locale_name: String,
) -> Result<LoadedLocale, String> {
    let locale = load_locale(&state.paths.assets_dir, &locale_name).map_err(|e| e.to_string())?;
    {
        let mut g = state.options.write().map_err(|e| e.to_string())?;
        g.general.locale_folder_name = locale.name.clone();
        state.paths.save_options(&g).map_err(|e| e.to_string())?;
    }
    if let Ok(mut cl) = state.cached_locale.write() {
        *cl = locale.clone();
    }
    refresh_tray_menu(&app);
    let _ = app.emit("hibi://locale-updated", &locale);
    emit_options_updated(&app);
    Ok(locale)
}

#[tauri::command]
fn reset_options_defaults(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BootstrapPayload, String> {
    let defaults = Options::default();
    save_options(app, state, defaults)
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum TranslationStreamEvent {
    Delta {
        delta: String,
        #[serde(rename = "ttftMs")]
        ttft_ms: u64,
        #[serde(rename = "chunkCount")]
        chunk_count: u32,
    },
    Done {
        output: TranslationOutput,
        #[serde(rename = "ttftMs")]
        ttft_ms: Option<u64>,
        #[serde(rename = "elapsedMs")]
        elapsed_ms: u64,
        #[serde(rename = "chunkCount")]
        chunk_count: u32,
        streamed: bool,
    },
}

#[tauri::command]
async fn translate_text(
    state: State<'_, AppState>,
    service_id: i32,
    text: String,
    from_lang: i32,
    to_lang: i32,
) -> Result<TranslationOutput, String> {
    smart_translate(&state, service_id, text, from_lang, to_lang).await
}

#[tauri::command]
async fn translation_cache_load(
    state: State<'_, AppState>,
) -> Result<translation_cache_db::TranslationCacheLoadedDataDto, String> {
    let db = state.translation_cache_db.clone();
    tokio::task::spawn_blocking(move || db.load_all())
        .await
        .map_err(|e| format!("Translation cache load task panicked: {e}"))?
}

#[tauri::command]
async fn translation_cache_flush_delta(
    state: State<'_, AppState>,
    delta: translation_cache_db::TranslationCacheFlushDeltaDto,
) -> Result<(), String> {
    let db = state.translation_cache_db.clone();
    tokio::task::spawn_blocking(move || db.apply_delta(delta))
        .await
        .map_err(|e| format!("Translation cache flush task panicked: {e}"))?
}

#[tauri::command]
fn cancel_translation_stream(state: State<'_, AppState>, stream_id: String) -> Result<bool, String> {
    let mut map = state
        .active_translation_streams
        .lock()
        .map_err(|e| e.to_string())?;
    if let Some(token) = map.remove(&stream_id) {
        token.cancel();
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn translate_text_stream(
    state: State<'_, AppState>,
    stream_id: String,
    service_id: i32,
    text: String,
    from_lang: i32,
    to_lang: i32,
    on_event: Channel<TranslationStreamEvent>,
) -> Result<TranslationOutput, String> {
    if service_id <= AI_SERVICE_ID_BASE {
        let started = std::time::Instant::now();
        let output = smart_translate(&state, service_id, text, from_lang, to_lang).await?;
        let elapsed_ms = started.elapsed().as_millis().max(1) as u64;
        let _ = on_event.send(TranslationStreamEvent::Done {
            output: output.clone(),
            ttft_ms: Some(elapsed_ms),
            elapsed_ms,
            chunk_count: if output.translation.is_empty() { 0 } else { 1 },
            streamed: false,
        });
        return Ok(output);
    }

    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let processed = if options.advanced.remove_line_breaks {
        text.replace("\r\n", " ").replace('\n', " ")
    } else {
        text
    };

    let ai_svc = options
        .ai_services
        .find_by_numeric_id(service_id)
        .cloned()
        .ok_or_else(|| format!("AI service {service_id} not found"))?;
    let from_info = state.languages.iter().find(|l| l.id == from_lang);
    let to_info = state.languages.iter().find(|l| l.id == to_lang);
    let from_name = from_info.map(|l| l.name.as_str()).unwrap_or("Auto");
    let from_code = from_info.map(|l| l.code.as_str()).unwrap_or("auto");
    let to_name = to_info.map(|l| l.name.as_str()).unwrap_or("English");
    let to_code = to_info.map(|l| l.code.as_str()).unwrap_or("en");

    let cancel_token = CancelToken::new();
    if let Ok(mut map) = state.active_translation_streams.lock() {
        map.insert(stream_id.clone(), cancel_token.clone());
    }

    let stream_res = run_ai_translation_stream(
        &ai_svc,
        &processed,
        from_name,
        from_code,
        to_name,
        to_code,
        &options.proxy,
        &options.internet,
        &state.health,
        Some(&cancel_token),
        |delta, ttft_ms, chunk_count| {
            let _ = on_event.send(TranslationStreamEvent::Delta {
                delta: delta.to_string(),
                ttft_ms,
                chunk_count,
            });
        },
    )
    .await;

    if let Ok(mut map) = state.active_translation_streams.lock() {
        map.remove(&stream_id);
    }

    let summary = stream_res.map_err(|e| e.to_string())?;
    let meta_info = if ai_svc.model.trim().is_empty() {
        ai_svc.provider.clone()
    } else {
        format!("{} · {}", ai_svc.provider, ai_svc.model)
    };
    let output = TranslationOutput {
        service_id: ai_svc.numeric_id,
        service_name: ai_svc.name,
        translation: summary.text,
        source_language: from_lang,
        target_language: to_lang,
        data: meta_info,
        service_link: String::new(),
        error: None,
    };
    let _ = on_event.send(TranslationStreamEvent::Done {
        output: output.clone(),
        ttft_ms: summary.ttft_ms,
        elapsed_ms: summary.elapsed_ms,
        chunk_count: summary.chunk_count,
        streamed: summary.streamed,
    });
    Ok(output)
}

fn resolve_language_id_by_code(languages: &[LanguageInfo], raw_code: &str) -> Option<i32> {
    let clean = raw_code.trim().to_ascii_lowercase();
    if clean.is_empty() {
        return None;
    }
    if let Some(exact) = languages
        .iter()
        .find(|l| l.id > 1 && l.code.eq_ignore_ascii_case(&clean))
    {
        return Some(exact.id);
    }

    let aliases: &[&str] = match clean.as_str() {
        "zh-hans" => &["zh-cn", "zh", "zh-hans"],
        "zh-hant" => &["zh-tw", "zh-hk", "zh-hant"],
        "nb" => &["no", "nb"],
        "fil" => &["tl", "fil"],
        "he" => &["he", "iw"],
        "sr-cyrl" | "sr-latn" => &["sr"],
        "pt-pt" => &["pt-pt", "pt"],
        _ => &[],
    };
    for alias in aliases {
        if let Some(found) = languages
            .iter()
            .find(|l| l.id > 1 && l.code.eq_ignore_ascii_case(alias))
        {
            return Some(found.id);
        }
    }

    let base = clean.split('-').next().unwrap_or(&clean);
    let prefix = format!("{base}-");
    languages
        .iter()
        .find(|l| {
            l.id > 1
                && (l.code.eq_ignore_ascii_case(base)
                    || l.code.to_ascii_lowercase().starts_with(&prefix))
        })
        .map(|l| l.id)
}

async fn try_bing_detect_language(
    st: &AppState,
    options: &Options,
    text: &str,
    ui_code: &str,
) -> Option<i32> {
    let snippet: String = text.trim().chars().take(240).collect();
    if snippet.is_empty() {
        return None;
    }

    if let Ok(edge_res) = st
        .token_manager
        .translate_with_bing_edge_auto_reauth(
            &snippet,
            None,
            "en",
            &options.internet,
            &options.proxy,
            &st.health,
        )
        .await
    {
        if let Some(code) = edge_res.detected_language_code.as_deref() {
            if let Some(lang_id) = resolve_language_id_by_code(&st.languages, code) {
                if lang_id > 1 {
                    return Some(lang_id);
                }
            }
        }
    }

    let bing_meta = st
        .service_metas
        .iter()
        .find(|m| m.id == 5 && (m.capabilities & CAP_DETECT_LANGUAGE) != 0)?
        .clone();
    let bing_desc = st
        .services
        .iter()
        .find(|d| d.folder_name == bing_meta.folder_name)?
        .clone();
    let id = run_service_detect_language(
        &st.paths.assets_dir,
        &bing_desc,
        &bing_meta,
        options,
        &st.token_manager,
        &st.health,
        &snippet,
        ui_code,
    )
    .await
    .ok()?;
    if id > 1 {
        Some(id)
    } else {
        None
    }
}

async fn detect_language_with(
    st: &AppState,
    options: &Options,
    preferred_service: i32,
    text: &str,
) -> i32 {
    let meta = st
        .service_metas
        .iter()
        .find(|m| m.id == preferred_service && (m.capabilities & CAP_DETECT_LANGUAGE) != 0)
        .or_else(|| st.service_metas.iter().find(|m| m.id == 1))
        .cloned();
    let Some(meta) = meta else { return 0 };
    let ui_code = current_ui_lang_code(options, &st.languages);

    if meta.id == 1
        && st
            .health
            .should_bypass_google_free(&options.advanced.preferred_domain)
            .bypass
    {
        if let Some(detected) = try_bing_detect_language(st, options, text, &ui_code).await {
            return detected;
        }
        return 0;
    }

    let Some(desc) = st
        .services
        .iter()
        .find(|d| d.folder_name == meta.folder_name)
        .cloned()
    else {
        return 0;
    };
    let primary = run_service_detect_language(
        &st.paths.assets_dir,
        &desc,
        &meta,
        options,
        &st.token_manager,
        &st.health,
        text,
        &ui_code,
    )
    .await
    .unwrap_or(0);

    if primary > 1 {
        return primary;
    }

    if meta.id == 1 {
        if let Some(detected) = try_bing_detect_language(st, options, text, &ui_code).await {
            return detected;
        }
    }
    primary
}

async fn smart_translate(
    st: &AppState,
    service_id: i32,
    text: String,
    from_lang: i32,
    to_lang: i32,
) -> Result<TranslationOutput, String> {
    let options = st.options.read().map_err(|e| e.to_string())?.clone();
    let processed = if options.advanced.remove_line_breaks {
        text.replace("\r\n", " ").replace('\n', " ")
    } else {
        text
    };

    if service_id > AI_SERVICE_ID_BASE {
        let ai_svc = options
            .ai_services
            .find_by_numeric_id(service_id)
            .cloned()
            .ok_or_else(|| format!("AI service {service_id} not found"))?;
        let from_info = st.languages.iter().find(|l| l.id == from_lang);
        let to_info = st.languages.iter().find(|l| l.id == to_lang);
        let from_name = from_info.map(|l| l.name.as_str()).unwrap_or("Auto");
        let from_code = from_info.map(|l| l.code.as_str()).unwrap_or("auto");
        let to_name = to_info.map(|l| l.name.as_str()).unwrap_or("English");
        let to_code = to_info.map(|l| l.code.as_str()).unwrap_or("en");

        let translated = run_ai_translation(
            &ai_svc,
            &processed,
            from_name,
            from_code,
            to_name,
            to_code,
            &options.proxy,
            &options.internet,
            &st.health,
        )
        .await
        .map_err(|e| e.to_string())?;

        let meta_info = if ai_svc.model.trim().is_empty() {
            ai_svc.provider.clone()
        } else {
            format!("{} · {}", ai_svc.provider, ai_svc.model)
        };
        return Ok(TranslationOutput {
            service_id: ai_svc.numeric_id,
            service_name: ai_svc.name,
            translation: translated,
            source_language: from_lang,
            target_language: to_lang,
            data: meta_info,
            service_link: String::new(),
            error: None,
        });
    }

    let meta = st
        .service_metas
        .iter()
        .find(|m| m.id == service_id)
        .cloned()
        .ok_or_else(|| format!("Service {service_id} not found"))?;
    let desc = st
        .services
        .iter()
        .find(|s| s.folder_name == meta.folder_name)
        .cloned()
        .ok_or_else(|| format!("Descriptor for {} not found", meta.folder_name))?;
    let ui_code = current_ui_lang_code(&options, &st.languages);

    let mut from = from_lang;
    if from == 1 && !meta.supported_languages.get(1).copied().unwrap_or(false) {
        let detected = detect_language_with(st, &options, service_id, &processed).await;
        if detected > 1 {
            from = detected;
        } else {
            return Err("Cannot detect language. Please choose it manually.".to_string());
        }
    }

    let mut bypassed_to_bing_reason: Option<String> = None;

    if service_id == 1 {
        let g_decision = st
            .health
            .should_bypass_google_free(&options.advanced.preferred_domain);
        if g_decision.bypass {
            let reason = g_decision
                .reason
                .unwrap_or_else(|| "cooldown".to_string());
            if let Some(bypassed) = try_bing_bypass_translate(
                st,
                &options,
                &processed,
                from,
                to_lang,
                &ui_code,
                &meta,
                &reason,
            )
            .await
            {
                bypassed_to_bing_reason = Some(reason);
                let mut result = bypassed;
                let source = result.source_language;
                if source > 1 && source == to_lang {
                    let first = options.auto_detection.language_first;
                    let second = options.auto_detection.language_second;
                    let alternate = if source == first && second > 1 {
                        second
                    } else if source == second && first > 1 {
                        first
                    } else {
                        0
                    };
                    if alternate > 1 && alternate != to_lang {
                        if let Some(alt_res) = try_bing_bypass_translate(
                            st,
                            &options,
                            &processed,
                            source,
                            alternate,
                            &ui_code,
                            &meta,
                            bypassed_to_bing_reason.as_deref().unwrap_or("cooldown"),
                        )
                        .await
                        {
                            result = alt_res;
                        }
                    }
                }
                return Ok(result);
            }
            return Err(format!(
                "Google free endpoint is in temporary bypass ({reason}). Wait for cooldown or use another engine."
            ));
        }
    }

    let mut served_via_bing_edge = false;

    let mut result = if service_id == mymemory::MYMEMORY_SERVICE_ID
        || service_id == libretranslate::LIBRETRANSLATE_SERVICE_ID
    {
        run_open_engine_translate(st, &options, service_id, &processed, from, to_lang, &meta)
            .await?
    } else if service_id == 5 {
        if let Some(edge_res) = try_bing_edge_translate(
            st,
            &options,
            &processed,
            from,
            to_lang,
            &meta,
            String::new(),
            "https://www.bing.com/translator".to_string(),
        )
        .await
        {
            served_via_bing_edge = true;
            edge_res
        } else {
            run_service_translation(
                &st.paths.assets_dir,
                &desc,
                &meta,
                &options,
                &st.token_manager,
                &st.health,
                &processed,
                from,
                to_lang,
                CAP_TRANSLATE,
                &ui_code,
            )
            .await
            .map_err(|e| e.to_string())?
        }
    } else {
        match run_service_translation(
            &st.paths.assets_dir,
            &desc,
            &meta,
            &options,
            &st.token_manager,
            &st.health,
            &processed,
            from,
            to_lang,
            CAP_TRANSLATE,
            &ui_code,
        )
        .await
        {
            Ok(res) if !res.translation.trim().is_empty() => res,
            primary_outcome => {
                if service_id == 1 {
                    let reason = match &primary_outcome {
                        Err(e) => e.to_string(),
                        Ok(_) => "resposta vazia do Google Free".to_string(),
                    };
                    if let Some(bypassed) = try_bing_bypass_translate(
                        st,
                        &options,
                        &processed,
                        from,
                        to_lang,
                        &ui_code,
                        &meta,
                        &reason,
                    )
                    .await
                    {
                        bypassed_to_bing_reason = Some(reason);
                        bypassed
                    } else {
                        primary_outcome.map_err(|e| e.to_string())?
                    }
                } else if service_id == 31 {
                    let src_code = if from <= 1 {
                        None
                    } else {
                        st.languages
                            .iter()
                            .find(|l| l.id == from)
                            .map(|l| l.code.as_str())
                    };
                    let dst_code = st
                        .languages
                        .iter()
                        .find(|l| l.id == to_lang)
                        .map(|l| l.code.as_str())
                        .unwrap_or("en");
                    if let Ok(dl) = deepl_free::translate_with_deepl_free_oneshot(
                        &processed,
                        src_code,
                        dst_code,
                        &options.internet,
                        &options.proxy,
                        &st.health,
                    )
                    .await
                    {
                        TranslationOutput {
                            service_id,
                            service_name: meta.name.clone(),
                            translation: dl.translation,
                            source_language: from,
                            target_language: to_lang,
                            data: String::new(),
                            service_link: "https://www.deepl.com/translator".to_string(),
                            error: None,
                        }
                    } else {
                        primary_outcome.map_err(|e| e.to_string())?
                    }
                } else {
                    primary_outcome.map_err(|e| e.to_string())?
                }
            }
        }
    };

    let source = result.source_language;
    if source > 1 && source == to_lang {
        let first = options.auto_detection.language_first;
        let second = options.auto_detection.language_second;
        let alternate = if source == first && second > 1 {
            second
        } else if source == second && first > 1 {
            first
        } else {
            0
        };
        if alternate > 1 && alternate != to_lang {
            if let Some(reason) = bypassed_to_bing_reason.as_deref() {
                if let Some(alt_res) = try_bing_bypass_translate(
                    st,
                    &options,
                    &processed,
                    source,
                    alternate,
                    &ui_code,
                    &meta,
                    reason,
                )
                .await
                {
                    result = alt_res;
                }
            } else if served_via_bing_edge {
                if let Some(alt_res) = try_bing_edge_translate(
                    st,
                    &options,
                    &processed,
                    source,
                    alternate,
                    &meta,
                    String::new(),
                    "https://www.bing.com/translator".to_string(),
                )
                .await
                {
                    result = alt_res;
                } else {
                    result = run_service_translation(
                        &st.paths.assets_dir,
                        &desc,
                        &meta,
                        &options,
                        &st.token_manager,
                        &st.health,
                        &processed,
                        source,
                        alternate,
                        CAP_TRANSLATE,
                        &ui_code,
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                }
            } else if service_id == mymemory::MYMEMORY_SERVICE_ID
                || service_id == libretranslate::LIBRETRANSLATE_SERVICE_ID
            {
                result = run_open_engine_translate(
                    st,
                    &options,
                    service_id,
                    &processed,
                    source,
                    alternate,
                    &meta,
                )
                .await?;
            } else {
                result = run_service_translation(
                    &st.paths.assets_dir,
                    &desc,
                    &meta,
                    &options,
                    &st.token_manager,
                    &st.health,
                    &processed,
                    source,
                    alternate,
                    CAP_TRANSLATE,
                    &ui_code,
                )
                .await
                .map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(result)
}

fn find_language_id_by_code(languages: &[LanguageInfo], raw_code: &str, fallback: i32) -> i32 {
    let norm = raw_code.trim().replace('_', "-").to_ascii_lowercase();
    if norm.is_empty() || norm == "auto" || norm == "autodetect" {
        return fallback;
    }
    let base = norm.split('-').next().unwrap_or("");
    if let Some(exact) = languages.iter().find(|l| {
        let lc = l.code.trim().replace('_', "-").to_ascii_lowercase();
        lc == norm || lc == base
    }) {
        return exact.id;
    }
    if norm.starts_with("zh-tw") || norm.starts_with("zh-hant") || norm == "zt" {
        if let Some(tw) = languages.iter().find(|l| l.code.eq_ignore_ascii_case("cmn-Hant-TW")) {
            return tw.id;
        }
    }
    if norm.starts_with("zh") {
        if let Some(cn) = languages.iter().find(|l| l.code.eq_ignore_ascii_case("cmn-Hans-CN")) {
            return cn.id;
        }
    }
    fallback
}

#[allow(clippy::too_many_arguments)]
async fn run_open_engine_translate(
    st: &AppState,
    options: &Options,
    service_id: i32,
    processed: &str,
    from_lang: i32,
    to_lang: i32,
    meta: &ServiceMeta,
) -> Result<TranslationOutput, String> {
    let from_code = if from_lang <= 1 {
        None
    } else {
        st.languages
            .iter()
            .find(|l| l.id == from_lang)
            .map(|l| l.code.as_str())
    };
    let to_code = st
        .languages
        .iter()
        .find(|l| l.id == to_lang)
        .map(|l| l.code.as_str())
        .unwrap_or("en");

    if service_id == mymemory::MYMEMORY_SERVICE_ID {
        let email = options.advanced.my_memory_email.trim();
        let email_opt = if email.is_empty() { None } else { Some(email) };
        let res = mymemory::translate_with_mymemory(
            processed,
            from_code,
            to_code,
            email_opt,
            &options.internet,
            &options.proxy,
            &st.health,
        )
        .await?;
        let detected_id = find_language_id_by_code(&st.languages, &res.detected_source_lang, from_lang);
        let data = if res.alternatives.is_empty() {
            String::new()
        } else {
            format!("Alternativas: {}", res.alternatives.join(" · "))
        };
        return Ok(TranslationOutput {
            service_id,
            service_name: meta.name.clone(),
            translation: res.translation,
            source_language: detected_id,
            target_language: to_lang,
            data,
            service_link: "https://mymemory.translated.net".to_string(),
            error: None,
        });
    }

    let custom_url = options.advanced.libre_translate_url.trim();
    let custom_url_opt = if custom_url.is_empty() { None } else { Some(custom_url) };
    let api_key = options.advanced.libre_translate_api_key.trim();
    let api_key_opt = if api_key.is_empty() { None } else { Some(api_key) };

    let res = libretranslate::translate_with_libretranslate(
        processed,
        from_code,
        to_code,
        custom_url_opt,
        api_key_opt,
        &options.internet,
        &options.proxy,
        &st.health,
    )
    .await?;
    let detected_id = find_language_id_by_code(&st.languages, &res.detected_source_lang, from_lang);
    let data = if res.alternatives.is_empty() {
        String::new()
    } else {
        format!("Alternativas: {}", res.alternatives.join(" · "))
    };
    Ok(TranslationOutput {
        service_id,
        service_name: meta.name.clone(),
        translation: res.translation,
        source_language: detected_id,
        target_language: to_lang,
        data,
        service_link: res.endpoint_used,
        error: None,
    })
}

#[allow(clippy::too_many_arguments)]
async fn try_bing_edge_translate(
    st: &AppState,
    options: &Options,
    processed: &str,
    from_lang: i32,
    to_lang: i32,
    target_meta: &ServiceMeta,
    data_note: String,
    service_link: String,
) -> Option<TranslationOutput> {
    let from_code = if from_lang <= 1 {
        None
    } else {
        st.languages
            .iter()
            .find(|l| l.id == from_lang)
            .map(|l| l.code.as_str())
    };
    let to_code = st
        .languages
        .iter()
        .find(|l| l.id == to_lang)
        .map(|l| l.code.as_str())
        .unwrap_or("en");

    let edge_res = st
        .token_manager
        .translate_with_bing_edge_auto_reauth(
            processed,
            from_code,
            to_code,
            &options.internet,
            &options.proxy,
            &st.health,
        )
        .await
        .ok()?;

    if edge_res.translation.trim().is_empty() {
        return None;
    }

    let resolved_source = if from_lang <= 1 {
        edge_res
            .detected_language_code
            .as_deref()
            .and_then(|c| resolve_language_id_by_code(&st.languages, c))
            .unwrap_or(from_lang)
    } else {
        from_lang
    };

    let effective_data = if edge_res.reauthenticated {
        if data_note.is_empty() {
            "BingAuth: automatic re-auth".to_string()
        } else {
            format!("{data_note} (re-auth)")
        }
    } else {
        data_note
    };

    Some(TranslationOutput {
        service_id: target_meta.id,
        service_name: target_meta.name.clone(),
        translation: edge_res.translation,
        source_language: resolved_source,
        target_language: to_lang,
        data: effective_data,
        service_link,
        error: None,
    })
}

#[allow(clippy::too_many_arguments)]
async fn try_bing_bypass_translate(
    st: &AppState,
    options: &Options,
    processed: &str,
    from_lang: i32,
    to_lang: i32,
    ui_code: &str,
    google_meta: &ServiceMeta,
    reason: &str,
) -> Option<TranslationOutput> {
    let domain = if options.advanced.preferred_domain.trim().is_empty() {
        "com"
    } else {
        options.advanced.preferred_domain.trim()
    };
    let google_link = format!("https://translate.google.{domain}/");

    if let Some(edge_out) = try_bing_edge_translate(
        st,
        options,
        processed,
        from_lang,
        to_lang,
        google_meta,
        format!("Bypass Google Free ativo ({reason}) → Bing Edge"),
        google_link.clone(),
    )
    .await
    {
        return Some(edge_out);
    }

    let bing_meta = st.service_metas.iter().find(|m| m.id == 5)?.clone();
    let bing_desc = st
        .services
        .iter()
        .find(|s| s.folder_name == bing_meta.folder_name)?
        .clone();

    let bing_out = run_service_translation(
        &st.paths.assets_dir,
        &bing_desc,
        &bing_meta,
        options,
        &st.token_manager,
        &st.health,
        processed,
        from_lang,
        to_lang,
        CAP_TRANSLATE,
        ui_code,
    )
    .await
    .ok()?;

    if bing_out.translation.trim().is_empty() {
        return None;
    }

    Some(TranslationOutput {
        service_id: google_meta.id,
        service_name: google_meta.name.clone(),
        translation: bing_out.translation,
        source_language: bing_out.source_language,
        target_language: bing_out.target_language,
        data: format!("Bypass Google Free ativo ({reason}) → Bing"),
        service_link: google_link,
        error: None,
    })
}

#[tauri::command]
async fn dictionary_lookup(
    state: State<'_, AppState>,
    service_id: i32,
    text: String,
    from_lang: i32,
    to_lang: i32,
) -> Result<TranslationOutput, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    if service_id > AI_SERVICE_ID_BASE {
        let ai_svc = options
            .ai_services
            .find_by_numeric_id(service_id)
            .cloned()
            .ok_or_else(|| format!("AI web search service {service_id} not found"))?;
        let to_info = state.languages.iter().find(|l| l.id == to_lang);
        let to_name = to_info.map(|l| l.name.as_str()).unwrap_or("English");
        let to_code = to_info.map(|l| l.code.as_str()).unwrap_or("en");
        let res = run_ai_web_search(
            &ai_svc,
            &text,
            to_name,
            to_code,
            &options.proxy,
            &options.internet,
            &state.health,
        )
            .await
            .map_err(|e| e.to_string())?;
        return Ok(TranslationOutput {
            service_id: ai_svc.numeric_id,
            service_name: ai_svc.name,
            translation: res.html,
            source_language: from_lang,
            target_language: to_lang,
            data: res.primary_link.clone(),
            service_link: res.primary_link,
            error: None,
        });
    }
    let meta = state
        .service_metas
        .iter()
        .find(|m| m.id == service_id)
        .cloned()
        .ok_or_else(|| format!("Dictionary service {service_id} not found"))?;
    let desc = state
        .services
        .iter()
        .find(|s| s.folder_name == meta.folder_name)
        .cloned()
        .ok_or_else(|| format!("Descriptor for {} not found", meta.folder_name))?;
    let ui_code = current_ui_lang_code(&options, &state.languages);
    let to_code = state
        .languages
        .iter()
        .find(|l| l.id == to_lang)
        .map(|l| l.code.as_str())
        .unwrap_or("en");

    if crate::modern_dictionary::is_modern_first_dictionary_service(meta.id) {
        if let Some(modern) = crate::modern_dictionary::run_modern_dictionary_lookup(
            meta.id,
            &meta.name,
            &text,
            to_code,
            &options.internet,
            &options.proxy,
            &state.health,
        )
        .await
        {
            return Ok(TranslationOutput {
                service_id: meta.id,
                service_name: meta.name,
                translation: modern.html,
                source_language: from_lang,
                target_language: to_lang,
                data: modern.source_url.clone(),
                service_link: modern.source_url,
                error: None,
            });
        }
    }

    let legacy_res = run_service_translation(
        &state.paths.assets_dir,
        &desc,
        &meta,
        &options,
        &state.token_manager,
        &state.health,
        &text,
        from_lang,
        to_lang,
        CAP_DICTIONARY,
        &ui_code,
    )
    .await;

    if let Ok(out) = &legacy_res {
        if crate::modern_dictionary::has_meaningful_dictionary_html(&out.translation, &text) {
            return Ok(out.clone());
        }
    }

    if let Some(modern) = crate::modern_dictionary::run_modern_dictionary_lookup(
        meta.id,
        &meta.name,
        &text,
        to_code,
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await
    {
        return Ok(TranslationOutput {
            service_id: meta.id,
            service_name: meta.name,
            translation: modern.html,
            source_language: from_lang,
            target_language: to_lang,
            data: modern.source_url.clone(),
            service_link: modern.source_url,
            error: None,
        });
    }

    legacy_res.map_err(|e| e.to_string())
}

#[tauri::command]
async fn detect_language(
    state: State<'_, AppState>,
    service_id: i32,
    text: String,
) -> Result<i32, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let ui_code = current_ui_lang_code(&options, &state.languages);

    if service_id == 1
        && state
            .health
            .should_bypass_google_free(&options.advanced.preferred_domain)
            .bypass
    {
        if let Some(detected) = try_bing_detect_language(&state, &options, &text, &ui_code).await {
            return Ok(detected);
        }
    }

    let meta = state
        .service_metas
        .iter()
        .find(|m| m.id == service_id)
        .cloned()
        .ok_or_else(|| format!("Service {service_id} not found"))?;
    let desc = state
        .services
        .iter()
        .find(|s| s.folder_name == meta.folder_name)
        .cloned()
        .ok_or_else(|| format!("Descriptor for {} not found", meta.folder_name))?;

    match run_service_detect_language(
        &state.paths.assets_dir,
        &desc,
        &meta,
        &options,
        &state.token_manager,
        &state.health,
        &text,
        &ui_code,
    )
    .await
    {
        Ok(id) if id > 1 => Ok(id),
        primary_outcome => {
            if service_id == 1 {
                if let Some(detected) =
                    try_bing_detect_language(&state, &options, &text, &ui_code).await
                {
                    return Ok(detected);
                }
            }
            primary_outcome.map_err(|e| e.to_string())
        }
    }
}

#[tauri::command]
async fn list_native_voices(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<NativeVoicesDiscoveryResponse, String> {
    Ok(state
        .native_voices
        .discover_voices(force_refresh.unwrap_or(false))
        .await)
}

#[tauri::command]
async fn speak_native_voice(
    app: AppHandle,
    state: State<'_, AppState>,
    request: NativeVoiceSpeakRequest,
) -> Result<NativeVoiceSpeakResult, String> {
    let _ = state.audio_player.stop();
    let app_clone = app.clone();
    state
        .native_voices
        .speak(
            request,
            Some(Box::new(move || {
                let _ = app_clone.emit("hibi://native-voice-ended", serde_json::json!({}));
            })),
        )
        .await
}

#[tauri::command]
fn stop_native_voice(state: State<'_, AppState>) -> Result<(), String> {
    state.native_voices.stop()
}

#[tauri::command]
fn get_native_voice_status(state: State<'_, AppState>) -> Result<NativeVoiceStatus, String> {
    Ok(state.native_voices.status())
}

#[tauri::command]
async fn get_platform_capabilities(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<platform_capabilities::PlatformCapabilitiesDto, String> {
    Ok(platform_capabilities::probe_platform_capabilities(
        &state.native_voices,
        force_refresh.unwrap_or(false),
    )
    .await)
}

#[tauri::command]
fn get_plugin_docs() -> PluginDocsBundleDto {
    get_embedded_plugin_docs()
}

#[tauri::command]
fn get_plugin_doc(slug: String) -> Option<PluginDocEntryDto> {
    get_embedded_plugin_doc(&slug)
}

#[tauri::command]
fn search_plugin_docs(query: String) -> Vec<PluginDocSearchHitDto> {
    search_embedded_plugin_docs(&query)
}

#[tauri::command]
async fn listen_tts(
    app: AppHandle,
    state: State<'_, AppState>,
    service_id: i32,
    text: String,
    lang_id: i32,
    slower: bool,
    voice_id: Option<String>,
    rate: Option<f64>,
    pitch: Option<f64>,
    volume: Option<f64>,
) -> Result<bool, String> {
    toggle_speak_with_native(
        Some(&app),
        &state,
        service_id,
        &text,
        lang_id,
        slower,
        voice_id,
        rate,
        pitch,
        volume,
    )
    .await
}

async fn toggle_speak(
    st: &AppState,
    service_id: i32,
    text: &str,
    lang_id: i32,
    slower: bool,
) -> Result<bool, String> {
    toggle_speak_with_native(None, st, service_id, text, lang_id, slower, None, None, None, None)
        .await
}

#[allow(clippy::too_many_arguments)]
async fn toggle_speak_with_native(
    app: Option<&AppHandle>,
    st: &AppState,
    service_id: i32,
    text: &str,
    lang_id: i32,
    slower: bool,
    voice_id: Option<String>,
    rate: Option<f64>,
    pitch: Option<f64>,
    volume: Option<f64>,
) -> Result<bool, String> {
    let was_playing = st.audio_player.is_playing() || st.native_voices.is_speaking();
    if was_playing {
        let _ = st.audio_player.stop();
        let _ = st.native_voices.stop();
        return Ok(false);
    }
    if text.trim().is_empty() {
        return Ok(false);
    }
    let options = st.options.read().map_err(|e| e.to_string())?.clone();
    let lang_code = st
        .languages
        .iter()
        .find(|l| l.id == lang_id && !l.code.is_empty())
        .map(|l| l.code.clone())
        .unwrap_or_else(|| "en-US".to_string());

    if let Some(ai_tts) = options.ai_services.active_tts_service().cloned() {
        let (audio_bytes, _mime) = run_ai_tts(
            &ai_tts,
            text,
            &lang_code,
            slower,
            &options.proxy,
            &options.internet,
            &st.health,
        )
                .await
                .map_err(|e| e.to_string())?;
        if audio_bytes.is_empty() {
            return Err("AI TTS service returned empty audio.".to_string());
        }
        st.audio_player
            .play_bytes(audio_bytes)
            .map_err(|e| e.to_string())?;
        return Ok(true);
    }

    let make_done_cb = |app_opt: Option<&AppHandle>| {
        app_opt.map(|a| {
            let handle = a.clone();
            Box::new(move || {
                let _ = handle.emit("hibi://native-voice-ended", serde_json::json!({}));
            }) as Box<dyn FnOnce() + Send + 'static>
        })
    };

    let base_rate = rate.unwrap_or(1.0);
    let effective_rate = if slower {
        (base_rate * 0.78).max(0.5)
    } else {
        base_rate
    };
    if voice_id.as_deref().map(|v| !v.trim().is_empty()).unwrap_or(false) {
        let res = st
            .native_voices
            .speak(
                NativeVoiceSpeakRequest {
                    text: text.to_string(),
                    voice_id: voice_id.clone(),
                    lang_code: Some(lang_code.clone()),
                    rate: Some(effective_rate),
                    pitch,
                    volume,
                },
                make_done_cb(app),
            )
            .await;
        if let Ok(r) = res {
            if r.spoken {
                return Ok(true);
            }
        }
    }

    let meta = st
        .service_metas
        .iter()
        .find(|m| m.id == service_id && (m.capabilities & CAP_LISTEN) != 0)
        .or_else(|| st.service_metas.iter().find(|m| m.id == 1))
        .cloned();

    if let Some(meta) = meta {
        if let Some(desc) = st
            .services
            .iter()
            .find(|s| s.folder_name == meta.folder_name)
            .cloned()
        {
            let ui_code = current_ui_lang_code(&options, &st.languages);
            let mut lang = lang_id;
            if lang <= 1 {
                let detected = detect_language_with(st, &options, service_id, text).await;
                lang = if detected > 1 { detected } else { 17 };
            }

            if let Ok(audio_bytes) = run_service_listen(
                &st.paths.assets_dir,
                &desc,
                &meta,
                &options,
                &st.token_manager,
                &st.health,
                text,
                lang,
                slower,
                &ui_code,
            )
            .await
            {
                if !audio_bytes.is_empty() {
                    st.audio_player
                        .play_bytes(audio_bytes)
                        .map_err(|e| e.to_string())?;
                    return Ok(true);
                }
            }
        }
    }

    let native_res = st
        .native_voices
        .speak(
            NativeVoiceSpeakRequest {
                text: text.to_string(),
                voice_id,
                lang_code: Some(lang_code),
                rate: Some(effective_rate),
                pitch,
                volume,
            },
            make_done_cb(app),
        )
        .await?;
    Ok(native_res.spoken)
}

#[tauri::command]
fn stop_tts(state: State<'_, AppState>) -> Result<(), String> {
    let _ = state.native_voices.stop();
    state.audio_player.stop().map_err(|e| e.to_string())
}

#[tauri::command]
fn get_history(state: State<'_, AppState>) -> Result<Vec<HistoryEntry>, String> {
    Ok(state.history.read().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
fn add_history_item(
    app: AppHandle,
    state: State<'_, AppState>,
    source: String,
    service_id: i32,
    from_lang: i32,
    to_lang: i32,
    translation: String,
    favorite: Option<bool>,
) -> Result<Vec<HistoryEntry>, String> {
    let trimmed = source.trim().to_string();
    if trimmed.is_empty() {
        return get_history(state);
    }

    let updated = {
        let mut hist = state.history.write().map_err(|e| e.to_string())?;
        if let Some(pos) = hist.iter().position(|(s, _, _)| s == &trimmed) {
            let mut entry = hist.remove(pos);
            if let Some(fav) = favorite {
                entry.2 = fav;
            }
            if let Some(tr_pos) = entry
                .1
                .iter()
                .position(|(sid, f, t, _)| *sid == service_id && *f == from_lang && *t == to_lang)
            {
                entry.1[tr_pos].3 = translation;
            } else {
                entry.1.push((service_id, from_lang, to_lang, translation));
            }
            hist.push(entry);
        } else {
            hist.push((
                trimmed,
                vec![(service_id, from_lang, to_lang, translation)],
                favorite.unwrap_or(false),
            ));
        }
        state.paths.save_history(&hist).map_err(|e| e.to_string())?;
        hist.clone()
    };

    let _ = app.emit("hibi://history-updated", &updated);
    Ok(updated)
}

#[tauri::command]
fn toggle_history_favorite(
    app: AppHandle,
    state: State<'_, AppState>,
    source: String,
    favorite: bool,
) -> Result<Vec<HistoryEntry>, String> {
    let updated = {
        let mut hist = state.history.write().map_err(|e| e.to_string())?;
        if let Some(entry) = hist.iter_mut().find(|(s, _, _)| s == &source) {
            entry.2 = favorite;
        }
        state.paths.save_history(&hist).map_err(|e| e.to_string())?;
        hist.clone()
    };
    let _ = app.emit("hibi://history-updated", &updated);
    Ok(updated)
}

#[tauri::command]
fn delete_history_item(
    app: AppHandle,
    state: State<'_, AppState>,
    index: usize,
) -> Result<Vec<HistoryEntry>, String> {
    let updated = {
        let mut hist = state.history.write().map_err(|e| e.to_string())?;
        if index < hist.len() {
            hist.remove(index);
            state.paths.save_history(&hist).map_err(|e| e.to_string())?;
        }
        hist.clone()
    };
    let _ = app.emit("hibi://history-updated", &updated);
    Ok(updated)
}

#[tauri::command]
fn clear_history(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<HistoryEntry>, String> {
    let updated = {
        let mut hist = state.history.write().map_err(|e| e.to_string())?;
        hist.clear();
        state.paths.save_history(&hist).map_err(|e| e.to_string())?;
        hist.clone()
    };
    let _ = app.emit("hibi://history-updated", &updated);
    Ok(updated)
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportedHistoryPayload {
    pub content: String,
    pub description: String,
    pub extension: String,
}

#[tauri::command]
fn export_history(
    state: State<'_, AppState>,
    plugin_name: String,
    entries: Option<Vec<HistoryEntry>>,
) -> Result<ExportedHistoryPayload, String> {
    let plugin = state
        .history_plugins
        .iter()
        .find(|p| p.name.eq_ignore_ascii_case(&plugin_name))
        .ok_or_else(|| format!("History plugin '{plugin_name}' not found"))?;
    let svc_names: BTreeMap<i32, String> = state
        .service_metas
        .iter()
        .map(|m| (m.id, m.name.clone()))
        .collect();
    let hist_guard = state.history.read().map_err(|e| e.to_string())?;
    let target = entries.as_deref().unwrap_or(hist_guard.as_slice());
    let (content, description, extension) =
        run_history_export(plugin, target, &svc_names, &state.languages)
            .map_err(|e| e.to_string())?;
    Ok(ExportedHistoryPayload {
        content,
        description,
        extension,
    })
}

#[tauri::command]
async fn spellcheck_text(
    state: State<'_, AppState>,
    text: String,
    lang_code: String,
    provider: Option<String>,
) -> Result<NativeSpellResponse, String> {
    let prov = provider.unwrap_or_else(|| "system".to_string());
    if prov.eq_ignore_ascii_case("yandex") {
        let effective_lang = detect_spellcheck_language(&text, &lang_code);
        let options = state.options.read().map_err(|e| e.to_string())?.clone();
        let items = yandex_spellcheck(
            &text,
            &effective_lang,
            &options.internet,
            &options.proxy,
            &state.health,
        )
            .await
            .map_err(|e| e.to_string())?;
        let matches = items
            .into_iter()
            .map(|it| NativeSpellMatch {
                word: it.word,
                start: it.pos,
                end: it.pos.saturating_add(it.len),
                suggestions: it.s,
            })
            .collect();
        return Ok(NativeSpellResponse {
            matches,
            engine: format!("Yandex Speller ({effective_lang})"),
            language: effective_lang,
            offline: false,
            available_languages: Vec::new(),
        });
    }
    run_native_system_spellcheck(text, lang_code).await
}

#[tauri::command]
async fn spellcheck_available_languages() -> Result<Vec<String>, String> {
    Ok(list_native_spellcheck_languages().await)
}

#[tauri::command]
async fn spellcheck_add_word(lang_code: String, word: String) -> Result<bool, String> {
    add_word_to_native_dictionary(lang_code, word).await?;
    Ok(true)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformOutputDto {
    pub output: String,
    pub engine_label: String,
    pub is_ai: bool,
}

#[tauri::command]
async fn transform_text(
    state: State<'_, AppState>,
    text: String,
    mode: String,
    ai_service_id: String,
    summary_length: Option<String>,
    rewrite_style: Option<String>,
    language_name: Option<String>,
) -> Result<TransformOutputDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();

    let svc = options
        .ai_services
        .services
        .iter()
        .find(|s| s.id == ai_service_id && s.enabled)
        .cloned()
        .ok_or_else(|| {
            "Selected AI service not found or disabled.".to_string()
        })?;

    let summary_length = summary_length.unwrap_or_else(|| "medium".to_string());
    let rewrite_style = rewrite_style.unwrap_or_else(|| "formal".to_string());
    let language_name = language_name.unwrap_or_default();

    let raw = run_ai_text_transform(
        &svc,
        &text,
        &mode,
        &summary_length,
        &rewrite_style,
        &language_name,
        &options.proxy,
        &options.internet,
        &state.health,
    )
    .await
    .map_err(|e| e.to_string())?;

    let output = sanitize_transform_output(&raw);
    let engine_label = if svc.model.trim().is_empty() {
        svc.name.clone()
    } else {
        format!("{} · {}", svc.name, svc.model)
    };

    Ok(TransformOutputDto {
        output,
        engine_label,
        is_ai: true,
    })
}

#[tauri::command]
async fn autocomplete_text(
    state: State<'_, AppState>,
    query: String,
    hl: String,
) -> Result<Vec<String>, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    google_autocomplete(&query, &hl, &options.internet, &options.proxy, &state.health)
        .await
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize)]
pub struct VirtualScreenCapture {
    pub data_url: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

fn capture_and_store_screen(state: &AppState) -> Result<CapturedScreen, String> {
    let (rgba, preview_bytes, preview_mime, x, y, width, height) = capture_virtual_screen_fast()?;
    let seq = state.capture_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let cap = CapturedScreen {
        seq,
        x,
        y,
        width,
        height,
        rgba,
        preview_bytes,
        preview_mime,
        mode: "standard".to_string(),
    };
    if let Ok(mut g) = state.captured_screen.lock() {
        *g = Some(cap.clone());
    }
    Ok(cap)
}

fn crop_captured_region(
    state: &AppState,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(Vec<u8>, Vec<u8>, u32, u32), String> {
    if let Ok(g) = state.captured_screen.lock() {
        if let Some(cap) = g.as_ref() {
            return crop_rgba_to_png(&cap.rgba, cap.width, cap.height, x, y, width, height);
        }
    }
    let (vx, vy, _, _) = get_virtual_screen_rect();
    let rgba = capture_screen_region_rgba(vx + x, vy + y, width, height)?;
    let png = encode_rgba_to_fast_png(&rgba, width as u32, height as u32)?;
    Ok((rgba, png, width as u32, height as u32))
}

#[tauri::command]
fn capture_virtual_desktop_screenshot(state: State<'_, AppState>) -> Result<VirtualScreenCapture, String> {
    let cap = capture_and_store_screen(&state)?;
    Ok(VirtualScreenCapture {
        data_url: cap.to_data_url(),
        x: cap.x,
        y: cap.y,
        width: cap.width,
        height: cap.height,
    })
}

#[tauri::command]
fn get_captured_screen_meta(state: State<'_, AppState>) -> Option<CapturedScreenMeta> {
    state
        .captured_screen
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|c| c.meta()))
}

#[tauri::command]
fn get_captured_screen_bytes(state: State<'_, AppState>) -> Result<tauri::ipc::Response, String> {
    let bytes = state
        .captured_screen
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|c| c.preview_bytes.clone())
        .ok_or_else(|| "No captured screen available".to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn capture_screen_region_fast(
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<String, String> {
    if width <= 0 || height <= 0 || width > 8192 || height > 8192 {
        return Err("Invalid screen capture region dimensions".to_string());
    }
    let png_bytes = tauri::async_runtime::spawn_blocking(move || {
        win32_hooks::capture_screen_region_png(x, y, width, height)
    })
    .await
    .map_err(|e| format!("Screen region capture join error: {e}"))??;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
    Ok(format!("data:image/png;base64,{b64}"))
}

fn compute_rgba_luma_grid_32x16(rgba: &[u8], width: usize, height: usize) -> Vec<u8> {
    const GRID_W: usize = 32;
    const GRID_H: usize = 16;
    let mut grid = vec![0u8; GRID_W * GRID_H];
    if width == 0 || height == 0 || rgba.len() < width.saturating_mul(height).saturating_mul(4) {
        return grid;
    }
    for gy in 0..GRID_H {
        let y0 = (gy * height) / GRID_H;
        let y1 = (((gy + 1) * height) / GRID_H).max(y0 + 1).min(height);
        for gx in 0..GRID_W {
            let x0 = (gx * width) / GRID_W;
            let x1 = (((gx + 1) * width) / GRID_W).max(x0 + 1).min(width);
            let mut sum: u64 = 0;
            let mut count: u64 = 0;
            for py in y0..y1 {
                let row = py * width * 4;
                for px in x0..x1 {
                    let i = row + px * 4;
                    let r = rgba[i] as u64;
                    let g = rgba[i + 1] as u64;
                    let b = rgba[i + 2] as u64;
                    // Rec. 709 integer luma approximation (2126*R + 7152*G + 722*B) / 10000
                    sum += (r * 2126 + g * 7152 + b * 722) / 10000;
                    count += 1;
                }
            }
            grid[gy * GRID_W + gx] = if count > 0 { (sum / count) as u8 } else { 0 };
        }
    }
    grid
}

#[tauri::command]
async fn capture_continuous_ocr_frame(
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    mean_diff_threshold: Option<f32>,
    cell_delta_cutoff: Option<u8>,
    min_changed_cell_ratio: Option<f32>,
    reset_diff: Option<bool>,
    region_key: Option<String>,
) -> Result<ContinuousOcrFrameResultDto, String> {
    if width <= 0 || height <= 0 || width > 8192 || height > 8192 {
        return Err("Invalid continuous OCR capture region dimensions".to_string());
    }
    let w_u32 = width as u32;
    let h_u32 = height as u32;
    let rgba = tauri::async_runtime::spawn_blocking(move || {
        capture_screen_region_rgba(x, y, width, height)
    })
    .await
    .map_err(|e| format!("Continuous OCR capture join error: {e}"))??;

    let grid = compute_rgba_luma_grid_32x16(&rgba, w_u32 as usize, h_u32 as usize);
    let slot_key = region_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default")
        .to_string();
    let prev_opt = {
        let mut guard = state
            .continuous_ocr_prev_luma
            .lock()
            .map_err(|e| e.to_string())?;
        if reset_diff.unwrap_or(false) {
            guard.remove(&slot_key);
        }
        let prev = guard.get(&slot_key).cloned();
        guard.insert(slot_key, grid.clone());
        prev
    };

    let mean_thresh = mean_diff_threshold.unwrap_or(5.0).clamp(0.5, 64.0);
    let delta_cut = cell_delta_cutoff.unwrap_or(14).clamp(2, 128);
    let ratio_thresh = min_changed_cell_ratio.unwrap_or(0.025).clamp(0.002, 0.9);

    let (changed, mean_abs_diff, changed_cell_ratio) = match prev_opt {
        None => (true, 255.0_f32, 1.0_f32),
        Some(prev) if prev.len() != grid.len() => (true, 255.0_f32, 1.0_f32),
        Some(prev) => {
            let mut sum_abs: u64 = 0;
            let mut changed_cells: usize = 0;
            for (&a, &b) in prev.iter().zip(grid.iter()) {
                let d = a.abs_diff(b);
                sum_abs += d as u64;
                if d >= delta_cut {
                    changed_cells += 1;
                }
            }
            let total = grid.len().max(1) as f32;
            let mean = (sum_abs as f32) / total;
            let ratio = (changed_cells as f32) / total;
            (mean >= mean_thresh || ratio >= ratio_thresh, mean, ratio)
        }
    };

    if !changed {
        return Ok(ContinuousOcrFrameResultDto {
            changed: false,
            mean_abs_diff,
            changed_cell_ratio,
            width: w_u32,
            height: h_u32,
            image_base64: None,
        });
    }

    let png_bytes = tauri::async_runtime::spawn_blocking(move || {
        encode_rgba_to_fast_png(&rgba, w_u32, h_u32)
    })
    .await
    .map_err(|e| format!("Continuous OCR PNG encode join error: {e}"))??;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
    Ok(ContinuousOcrFrameResultDto {
        changed: true,
        mean_abs_diff,
        changed_cell_ratio,
        width: w_u32,
        height: h_u32,
        image_base64: Some(b64),
    })
}

#[tauri::command]
fn get_continuous_ocr_region(state: State<'_, AppState>) -> Option<ContinuousOcrRegionDto> {
    state
        .continuous_ocr_region
        .lock()
        .ok()
        .and_then(|g| g.clone())
}

#[tauri::command]
fn update_continuous_ocr_region(
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    ocr_lang_id: Option<i32>,
) -> Result<(), String> {
    if width <= 0 || height <= 0 || width > 8192 || height > 8192 {
        return Err("Invalid continuous OCR region dimensions".to_string());
    }
    if let Ok(mut g) = state.continuous_ocr_region.lock() {
        let next_lang = ocr_lang_id.or_else(|| g.as_ref().and_then(|r| r.ocr_lang_id));
        *g = Some(ContinuousOcrRegionDto {
            x,
            y,
            width,
            height,
            ocr_lang_id: next_lang,
        });
    }
    if let Ok(mut prev) = state.continuous_ocr_prev_luma.lock() {
        prev.clear();
    }
    Ok(())
}

#[tauri::command]
fn set_continuous_ocr_click_through(app: AppHandle, ignore: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("continuous-ocr") {
        win.set_ignore_cursor_events(ignore)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn open_continuous_ocr_overlay(
    app: AppHandle,
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    ocr_lang_id: Option<i32>,
) -> Result<(), String> {
    if width <= 0 || height <= 0 || width > 8192 || height > 8192 {
        return Err("Invalid continuous OCR region dimensions".to_string());
    }
    let region = ContinuousOcrRegionDto {
        x,
        y,
        width,
        height,
        ocr_lang_id,
    };
    if let Ok(mut g) = state.continuous_ocr_region.lock() {
        *g = Some(region.clone());
    }
    if let Ok(mut prev) = state.continuous_ocr_prev_luma.lock() {
        prev.clear();
    }

    let work = get_monitor_work_area_at(x + width / 2, y + height / 2);
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let hud_w = (width as f64).clamp(440.0 * scale, 780.0 * scale);
    let hud_h = 200.0 * scale;
    let margin = 12.0 * scale;
    let work_x = work.0 as f64;
    let work_y = work.1 as f64;
    let work_right = work_x + (work.2 as f64);
    let work_bottom = work_y + (work.3 as f64);

    let below_y = (y + height) as f64 + margin;
    let above_y = (y as f64) - hud_h - margin;
    let pos_y = if below_y + hud_h <= work_bottom - margin {
        below_y
    } else if above_y >= work_y + margin {
        above_y
    } else {
        (work_bottom - hud_h - margin).max(work_y + margin)
    };
    let center_x = (x as f64) + (width as f64 - hud_w) / 2.0;
    let pos_x = center_x.clamp(
        work_x + margin,
        (work_right - hud_w - margin).max(work_x + margin),
    );

    if let Some(existing) = app.get_webview_window("continuous-ocr") {
        let _ = existing.set_ignore_cursor_events(false);
        let _ = existing.set_size(Size::Physical(PhysicalSize::new(
            hud_w.round() as u32,
            hud_h.round() as u32,
        )));
        let _ = existing.set_position(Position::Physical(PhysicalPosition::new(
            pos_x.round() as i32,
            pos_y.round() as i32,
        )));
        #[cfg(target_os = "windows")]
        if let Ok(hwnd) = existing.hwnd() {
            let _ = set_window_exclude_from_capture(hwnd.0 as isize, true);
        }
        let _ = existing.show();
        let _ = existing.set_always_on_top(true);
        let _ = existing.emit("hibi://continuous-ocr-updated", &region);
        return Ok(());
    }

    let active_theme = active_hibi_theme(&app);
    let win = WebviewWindowBuilder::new(
        &app,
        "continuous-ocr",
        WebviewUrl::App("index.html?window=continuous-ocr".into()),
    )
    .title("Hibi Live OCR")
    .inner_size(hud_w / scale, hud_h / scale)
    .position(pos_x / scale, pos_y / scale)
    .decorations(false)
    .transparent(true)
    .resizable(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(true)
    .visible(true)
    .initialization_script(&theme_init_script(&active_theme))
    .build()
    .map_err(|e| e.to_string())?;

    let _ = win.set_position(Position::Physical(PhysicalPosition::new(
        pos_x.round() as i32,
        pos_y.round() as i32,
    )));
    let _ = win.set_size(Size::Physical(PhysicalSize::new(
        hud_w.round() as u32,
        hud_h.round() as u32,
    )));
    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = win.hwnd() {
        let _ = set_window_exclude_from_capture(hwnd.0 as isize, true);
    }
    let _ = win.emit("hibi://continuous-ocr-updated", &region);
    Ok(())
}

#[tauri::command]
async fn get_captured_screen(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VirtualScreenCapture, String> {
    if let Ok(g) = state.captured_screen.lock() {
        if let Some(cap) = g.as_ref() {
            return Ok(VirtualScreenCapture {
                data_url: cap.to_data_url(),
                x: cap.x,
                y: cap.y,
                width: cap.width,
                height: cap.height,
            });
        }
    }
    let cap = tauri::async_runtime::spawn_blocking(capture_virtual_screen_fast)
        .await
        .map_err(|e| e.to_string())??;
    let (rgba, preview_bytes, preview_mime, x, y, width, height) = cap;
    let seq = state.capture_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let stored = CapturedScreen {
        seq,
        x,
        y,
        width,
        height,
        rgba,
        preview_bytes,
        preview_mime,
        mode: "standard".to_string(),
    };
    let res = VirtualScreenCapture {
        data_url: stored.to_data_url(),
        x,
        y,
        width,
        height,
    };
    if let Some(st) = app.try_state::<AppState>() {
        if let Ok(mut g) = st.captured_screen.lock() {
            *g = Some(stored);
        }
    }
    Ok(res)
}

#[tauri::command]
async fn ocr_capture_region(
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    ocr_lang_id: Option<i32>,
) -> Result<String, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let (_rgba, png, _w, _h) = crop_captured_region(&state, x, y, width, height)?;
    if !options.ocr.save_image_path.trim().is_empty() {
        let _ = fs::write(&options.ocr.save_image_path, &png);
    }
    let lang_id = ocr_lang_id.unwrap_or(options.ocr.ocr_language);
    let lang = state
        .ocr_languages
        .get(&lang_id)
        .map(|s| s.as_str())
        .unwrap_or("eng");
    if let Some(ai_ocr) = options.ai_services.active_ocr_service() {
        return run_ai_ocr(
            ai_ocr,
            &png,
            "image/png",
            lang,
            &options.proxy,
            &options.internet,
            &state.health,
        )
        .await
        .map_err(|e| e.to_string());
    }
    ocr_recognize_png(
        &png,
        lang,
        &options.advanced.ocr_api_key,
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn screen_capture_translate(
    app: AppHandle,
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    ocr_lang_id: Option<i32>,
) -> Result<(), String> {
    let (_rgba, png, _w, _h) = crop_captured_region(&state, x, y, width, height)?;
    let lang_id = {
        let mut g = state.options.write().map_err(|e| e.to_string())?;
        if let Some(lid) = ocr_lang_id {
            if g.ocr.ocr_language != lid {
                g.ocr.ocr_language = lid;
                let _ = state.paths.save_options(&g);
            }
        }
        g.ocr.ocr_language
    };
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    if !options.ocr.save_image_path.trim().is_empty() {
        let _ = fs::write(&options.ocr.save_image_path, &png);
    }
    let lang_code = state
        .ocr_languages
        .get(&lang_id)
        .cloned()
        .unwrap_or_else(|| "eng".to_string());
    if let Ok(mut g) = state.captured_screen.lock() {
        *g = None;
    }

    let app_clone = app.clone();
    let health_clone = state.health.clone();
    tauri::async_runtime::spawn(async move {
        hide_pooled_window(&app_clone, "screen-capture");
        tokio::time::sleep(std::time::Duration::from_millis(24)).await;
        show_main_window(&app_clone);
        let _ = app_clone.emit(
            "hibi://ocr-started",
            serde_json::json!({ "ocrLangId": lang_id }),
        );

        let ocr_outcome: Result<String, String> =
            if let Some(ai_ocr) = options.ai_services.active_ocr_service() {
                run_ai_ocr(
                    ai_ocr,
                    &png,
                    "image/png",
                    &lang_code,
                    &options.proxy,
                    &options.internet,
                    &health_clone,
                )
                .await
                .map_err(|e| e.to_string())
            } else {
                ocr_recognize_png(
                    &png,
                    &lang_code,
                    &options.advanced.ocr_api_key,
                    &options.internet,
                    &options.proxy,
                    &health_clone,
                )
                .await
                .map_err(|e| e.to_string())
            };

        match ocr_outcome {
            Ok(mut text) => {
                if options.advanced.remove_line_breaks {
                    text = text
                        .lines()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(" ");
                }
                show_main_window(&app_clone);
                let _ = app_clone.emit(
                    "hibi://ocr-result",
                    serde_json::json!({
                        "text": text,
                        "ocrLangId": lang_id,
                        "error": serde_json::Value::Null
                    }),
                );
            }
            Err(e) => {
                show_main_window(&app_clone);
                let _ = app_clone.emit(
                    "hibi://ocr-result",
                    serde_json::json!({
                        "text": "",
                        "ocrLangId": lang_id,
                        "error": e.to_string()
                    }),
                );
            }
        }
    });

    Ok(())
}

#[tauri::command]
async fn screen_capture_open_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    ocr_lang_id: Option<i32>,
) -> Result<(), String> {
    let (_rgba, png, w, h) = crop_captured_region(&state, x, y, width, height)?;
    let lang_id = {
        let mut g = state.options.write().map_err(|e| e.to_string())?;
        if let Some(lid) = ocr_lang_id {
            if g.ocr.ocr_language != lid {
                g.ocr.ocr_language = lid;
                let _ = state.paths.save_options(&g);
            }
        }
        g.ocr.ocr_language
    };
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let lang_code = state
        .ocr_languages
        .get(&lang_id)
        .cloned()
        .unwrap_or_else(|| "eng".to_string());
    if let Ok(mut g) = state.captured_screen.lock() {
        *g = None;
    }

    let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
    let data_url = format!("data:image/png;base64,{b64}");
    let provider_id = options
        .ai_services
        .active_ocr_service()
        .map(|s| format!("byok:{}", s.id))
        .unwrap_or_else(|| "native".to_string());

    let initial_result = if let Some(ai_ocr) = options.ai_services.active_ocr_service() {
        run_ai_ocr_structured(
            ai_ocr,
            &png,
            "image/png",
            &lang_code,
            w,
            h,
            &options.proxy,
            &options.internet,
            &state.health,
        )
        .await
        .ok()
    } else {
        ocr_recognize_png_winrt_structured(&png, &lang_code)
            .await
            .ok()
    };

    let payload = OcrWorkspacePayloadDto {
        id: format!("capture-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)),
        image_data_url: data_url,
        mime_type: "image/png".to_string(),
        image_width: w,
        image_height: h,
        ocr_lang_id: lang_id,
        provider_id,
        source_kind: "capture".to_string(),
        initial_result,
    };

    let payload_id = payload.id.clone();
    if let Ok(mut g) = state.pending_ocr_workspace.lock() {
        *g = Some(payload);
    }

    hide_pooled_window(&app, "screen-capture");

    spawn_open_dialog_window(
        app,
        WindowOpenArgs {
            label: "ocr-workspace".to_string(),
            window_kind: "ocr-workspace".to_string(),
            title: "Hibi — Workspace OCR".to_string(),
            width: 1180.0,
            height: 760.0,
            x: None,
            y: None,
            resizable: Some(true),
            always_on_top: Some(false),
            query: Some(format!("capture={payload_id}")),
        },
    );

    Ok(())
}

#[tauri::command]
fn get_ocr_workspace_payload(state: State<'_, AppState>) -> Option<OcrWorkspacePayloadDto> {
    state
        .pending_ocr_workspace
        .lock()
        .ok()
        .and_then(|g| g.clone())
}

#[tauri::command]
async fn ocr_recognize_image_structured(
    state: State<'_, AppState>,
    image_base64: String,
    mime_type: Option<String>,
    ocr_lang_id: Option<i32>,
    provider_id: Option<String>,
    image_width: Option<u32>,
    image_height: Option<u32>,
) -> Result<OcrStructuredResultDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let clean_b64 = image_base64
        .split_once(',')
        .map(|(_, rhs)| rhs)
        .unwrap_or(image_base64.as_str())
        .trim();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(clean_b64)
        .map_err(|e| format!("Invalid base64 image: {e}"))?;
    let lang_id = ocr_lang_id.unwrap_or(options.ocr.ocr_language);
    let lang_code = state
        .ocr_languages
        .get(&lang_id)
        .map(|s| s.as_str())
        .unwrap_or("eng");
    let pid = provider_id.unwrap_or_else(|| "native".to_string());
    let (decoded_w, decoded_h) = match image::load_from_memory(&bytes) {
        Ok(img) => {
            use image::GenericImageView;
            img.dimensions()
        }
        Err(_) => (1000, 1000),
    };
    let w = image_width.unwrap_or(decoded_w).max(1);
    let h = image_height.unwrap_or(decoded_h).max(1);
    let mime = mime_type.unwrap_or_else(|| "image/png".to_string());

    if let Some(svc_id) = pid.strip_prefix("byok:") {
        let svc = options
            .ai_services
            .services
            .iter()
            .find(|s| s.id == svc_id && s.capability == AiCapability::Ocr)
            .ok_or_else(|| "AI OCR service not found.".to_string())?;
        return run_ai_ocr_structured(
            svc,
            &bytes,
            &mime,
            lang_code,
            w,
            h,
            &options.proxy,
            &options.internet,
            &state.health,
        )
        .await
        .map_err(|e| e.to_string());
    }

    if pid == "google-lens" {
        let lens_key = options.advanced.google_lens_api_key.trim().to_string();
        return google_lens_ocr::run_google_lens_proto_ocr(
            &bytes,
            w,
            h,
            lang_code,
            if lens_key.is_empty() { None } else { Some(lens_key.as_str()) },
            &options.internet,
            &options.proxy,
            &state.health,
        )
        .await;
    }

    if pid == "ocr-space-default" {
        return ocr_recognize_png_structured(
            &bytes,
            lang_code,
            &options.advanced.ocr_api_key,
            &options.internet,
            &options.proxy,
            &state.health,
            "ocr-space-default",
            "OCR.Space (Default)",
            w,
            h,
        )
        .await
        .map_err(|e| e.to_string());
    }

    if let Ok(res) = ocr_recognize_png_winrt_structured(&bytes, lang_code).await {
        return Ok(res);
    }
    ocr_recognize_png_structured(
        &bytes,
        lang_code,
        &options.advanced.ocr_api_key,
        &options.internet,
        &options.proxy,
        &state.health,
        "native",
        "Sistema (OCR.Space)",
        w,
        h,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ocr_google_lens_structured(
    state: State<'_, AppState>,
    image_base64: String,
    language_code: Option<String>,
    image_width: Option<u32>,
    image_height: Option<u32>,
) -> Result<OcrStructuredResultDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let clean_b64 = image_base64
        .split_once(',')
        .map(|(_, rhs)| rhs)
        .unwrap_or(image_base64.as_str())
        .trim();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(clean_b64)
        .map_err(|e| format!("Invalid base64 image: {e}"))?;
    let (decoded_w, decoded_h) = match image::load_from_memory(&bytes) {
        Ok(img) => {
            use image::GenericImageView;
            img.dimensions()
        }
        Err(_) => (1000, 1000),
    };
    let w = image_width.unwrap_or(decoded_w).max(1);
    let h = image_height.unwrap_or(decoded_h).max(1);
    let lang = language_code.as_deref().unwrap_or("eng");
    let lens_key = options.advanced.google_lens_api_key.trim().to_string();
    google_lens_ocr::run_google_lens_proto_ocr(
        &bytes,
        w,
        h,
        lang,
        if lens_key.is_empty() { None } else { Some(lens_key.as_str()) },
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await
}

#[tauri::command]
async fn translate_deepl_free(
    state: State<'_, AppState>,
    text: String,
    source_lang: Option<String>,
    target_lang: String,
) -> Result<deepl_free::DeepLOneshotResultDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    deepl_free::translate_with_deepl_free_oneshot(
        &text,
        source_lang.as_deref(),
        &target_lang,
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await
}

#[tauri::command]
async fn test_libretranslate_connection(
    state: State<'_, AppState>,
    base_url: Option<String>,
    api_key: Option<String>,
) -> Result<libretranslate::LibreTranslateConnectionTestDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let resolved_url = base_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            let saved = options.advanced.libre_translate_url.trim();
            if saved.is_empty() { None } else { Some(saved.to_string()) }
        });
    let resolved_key = api_key
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            let saved = options.advanced.libre_translate_api_key.trim();
            if saved.is_empty() { None } else { Some(saved.to_string()) }
        });
    libretranslate::test_libretranslate_connection(
        resolved_url.as_deref(),
        resolved_key.as_deref(),
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await
}

#[tauri::command]
async fn search_wikimedia_commons(
    state: State<'_, AppState>,
    query: String,
    filter: Option<String>,
    sort: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<wikimedia::WikimediaSearchResponseDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    wikimedia::search_wikimedia_commons(
        &state.wikimedia_cache,
        &query,
        filter.as_deref(),
        sort.as_deref(),
        offset,
        limit,
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await
}

#[tauri::command]
async fn get_pdf_unicode_font(
    state: State<'_, AppState>,
    font_id: String,
) -> Result<pdf_fonts::PdfUnicodeFontDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    pdf_fonts::resolve_pdf_unicode_font(
        &state.pdf_font_cache,
        &state.paths,
        &font_id,
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await
}

#[tauri::command]
async fn get_plugin_registry(
    state: State<'_, AppState>,
    sync_github: Option<bool>,
    github_repo: Option<String>,
) -> Result<plugin_registry::PluginRegistryResponseDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    plugin_registry::get_plugin_registry(
        &state.paths,
        sync_github.unwrap_or(false),
        github_repo.as_deref(),
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await
}

#[tauri::command]
fn validate_plugin_package(
    bundle: serde_json::Value,
) -> Result<plugin_registry::PluginValidationResponseDto, String> {
    plugin_registry::validate_plugin_package(&bundle)
}

#[tauri::command]
fn list_i18n_locales(state: State<'_, AppState>) -> Result<i18n_locales::I18nLocalesListDto, String> {
    i18n_locales::list_i18n_locales(&state.paths)
}

#[tauri::command]
fn save_i18n_locale_override(
    state: State<'_, AppState>,
    code: String,
    raw_toml: String,
) -> Result<i18n_locales::I18nLocaleSaveDto, String> {
    i18n_locales::save_i18n_locale_override(&state.paths, &code, &raw_toml)
}

#[tauri::command]
fn delete_i18n_locale_override(
    state: State<'_, AppState>,
    code: String,
) -> Result<i18n_locales::I18nLocaleDeleteDto, String> {
    i18n_locales::delete_i18n_locale_override(&state.paths, &code)
}

#[tauri::command]
async fn get_system_health(
    state: State<'_, AppState>,
) -> Result<system_health::SystemHealthSnapshotDto, String> {
    if let Ok(opts) = state.options.read() {
        state
            .health
            .set_preferred_google_domain(&opts.advanced.preferred_domain);
    }
    let assets_ok = state.paths.assets_dir.is_dir();
    let bing_auth = state.token_manager.bing_auth_status().await;
    Ok(state.health.build_snapshot(
        state.service_metas.len(),
        state.languages.len(),
        assets_ok,
        1,
        Some(bing_auth),
    ))
}

#[tauri::command]
async fn run_health_checks(
    state: State<'_, AppState>,
    native_service_ids: Option<Vec<i32>>,
    ai_service_ids: Option<Vec<String>>,
) -> Result<system_health::HealthProbeResponseDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    state
        .health
        .set_preferred_google_domain(&options.advanced.preferred_domain);
    let assets_ok = state.paths.assets_dir.is_dir();
    let bing_auth = state.token_manager.bing_auth_status().await;
    system_health::run_health_checks(
        &state.health,
        &options,
        &state.service_metas,
        state.languages.len(),
        assets_ok,
        native_service_ids,
        ai_service_ids,
        Some(bing_auth),
    )
    .await
}

#[tauri::command]
async fn reset_health_circuits(
    state: State<'_, AppState>,
    key: Option<String>,
) -> Result<system_health::SystemHealthSnapshotDto, String> {
    let clean_key = key.as_deref().map(str::trim).filter(|s| !s.is_empty());
    state.health.reset_circuits(clean_key);
    if clean_key.is_none()
        || matches!(clean_key, Some("native:5" | "bing:auth" | "bing:web-auth"))
    {
        state.token_manager.invalidate_service(5).await;
    }
    if let Ok(opts) = state.options.read() {
        state
            .health
            .set_preferred_google_domain(&opts.advanced.preferred_domain);
    }
    let assets_ok = state.paths.assets_dir.is_dir();
    let bing_auth = state.token_manager.bing_auth_status().await;
    Ok(state.health.build_snapshot(
        state.service_metas.len(),
        state.languages.len(),
        assets_ok,
        1,
        Some(bing_auth),
    ))
}

#[tauri::command]
async fn probe_google_free_health(
    state: State<'_, AppState>,
    action: Option<String>,
    preferred_domain: Option<String>,
    duration_sec: Option<u64>,
) -> Result<system_health::GoogleFreeActionResponseDto, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let domain = preferred_domain
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if options.advanced.preferred_domain.trim().is_empty() {
                "com".to_string()
            } else {
                options.advanced.preferred_domain.clone()
            }
        });
    system_health::probe_google_free_action(
        &state.health,
        action.as_deref().unwrap_or("probe"),
        &domain,
        duration_sec.unwrap_or(120),
        &options.internet,
        &options.proxy,
    )
    .await
}

#[tauri::command]
fn screen_capture_copy_image(
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<bool, String> {
    let (rgba, _png, cw, ch) = crop_captured_region(&state, x, y, width, height)?;
    Ok(set_clipboard_image_rgba(&rgba, cw, ch))
}

#[tauri::command]
fn screen_capture_save_image(
    app: AppHandle,
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    path: String,
) -> Result<(), String> {
    let (rgba, _png, cw, ch) = crop_captured_region(&state, x, y, width, height)?;
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let encoded = encode_rgba_for_extension(&rgba, cw, ch, &ext)?;
    fs::write(&path, encoded).map_err(|e| e.to_string())?;
    let _ = mutate_options(&app, |o| {
        o.ocr.save_image_path = path;
    });
    Ok(())
}

#[tauri::command]
fn screen_capture_edit_image(
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    let (_rgba, png, _cw, _ch) = crop_captured_region(&state, x, y, width, height)?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tmp_path = std::env::temp_dir().join(format!("hibi_capture_{ts}.png"));
    fs::write(&tmp_path, png).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("mspaint.exe")
            .arg(&tmp_path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-a", "Preview"])
            .arg(&tmp_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&tmp_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn check_updates(
    app: AppHandle,
    state: State<'_, AppState>,
    repo: Option<String>,
    include_prereleases: Option<bool>,
) -> Result<UpdateCheckResult, String> {
    let mut options = state.options.read().map_err(|e| e.to_string())?.clone();
    if let Some(r) = repo {
        if !r.trim().is_empty() {
            options.update.github_repo = normalize_github_repo(&r);
        }
    }
    if let Some(pre) = include_prereleases {
        options.update.include_prereleases = pre;
    }
    let res = check_github_updates(
        &app,
        &state.updater,
        &options.update,
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await?;

    if let Ok(mut g) = state.options.write() {
        g.update.last_checked_at = state
            .updater
            .snapshot()
            .last_checked_at
            .unwrap_or_default();
        let _ = state.paths.save_options(&g);
    }
    Ok(res)
}

#[tauri::command]
fn get_update_status(state: State<'_, AppState>) -> AppUpdateStatus {
    let mut status = state.updater.snapshot();
    if status.last_install_error.is_none() {
        if let Some(record) = read_pending_install_error() {
            status.last_install_error = Some(record.clone());
            if let Ok(mut guard) = state.updater.status.lock() {
                guard.last_install_error = Some(record);
            }
        }
    }
    status
}

#[tauri::command]
fn dismiss_update_install_error(app: AppHandle, state: State<'_, AppState>) -> AppUpdateStatus {
    clear_pending_install_error();
    state.updater.update_and_emit(&app, |st| {
        st.last_install_error = None;
    })
}

#[tauri::command]
fn reveal_update_artifact_cmd(path: String) -> Result<(), String> {
    reveal_update_artifact(std::path::Path::new(&path))
}

#[tauri::command]
async fn get_release_changelog(
    state: State<'_, AppState>,
    repo: Option<String>,
) -> Result<Vec<GitHubReleaseEntry>, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let target_repo = repo
        .filter(|r| !r.trim().is_empty())
        .map(|r| normalize_github_repo(&r))
        .unwrap_or_else(|| normalize_github_repo(&options.update.github_repo));

    match fetch_github_releases(&target_repo, &options.internet, &options.proxy, &state.health)
        .await
    {
        Ok(list) => {
            if let Ok(mut g) = state.updater.cached_releases.lock() {
                *g = list.clone();
            }
            Ok(list)
        }
        Err(err) => {
            if let Ok(g) = state.updater.cached_releases.lock() {
                if !g.is_empty() {
                    return Ok(g.clone());
                }
            }
            Err(err)
        }
    }
}

#[tauri::command]
async fn download_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AppUpdateStatus, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let status = download_update_installer(
        &app,
        &state.updater,
        &options.internet,
        &options.proxy,
        &state.health,
        options.update.require_signature,
    )
    .await?;
    Ok(status)
}

#[tauri::command]
fn cancel_update_download(state: State<'_, AppState>) -> bool {
    state.updater.request_cancel_download();
    true
}

#[tauri::command]
fn install_update(
    app: AppHandle,
    state: State<'_, AppState>,
    silent: Option<bool>,
) -> Result<(), String> {
    let require_signature = state
        .options
        .read()
        .map(|g| g.update.require_signature)
        .unwrap_or(true);
    let status = state.updater.snapshot();
    if require_signature && !status.ed25519_verified {
        return Err(
            "Installation blocked: Ed25519 cryptographic signature was not verified for this installer."
                .to_string(),
        );
    }
    let installer_path = status
        .downloaded_path
        .as_deref()
        .ok_or_else(|| "No downloaded update available to install.".to_string())?;

    state.updater.update_and_emit(&app, |st| {
        st.state = "installing".to_string();
        st.auto_restart_pending = false;
        st.error = None;
        st.last_install_error = None;
    });

    if let Err(err) = launch_installer_and_relaunch(
        std::path::Path::new(installer_path),
        silent.unwrap_or(false),
        status.latest_version.as_deref(),
    ) {
        state.updater.update_and_emit(&app, |st| {
            st.state = "error".to_string();
            st.error = Some(err.clone());
        });
        return Err(err);
    }

    let app_clone = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(250));
        exit_app_internal(&app_clone);
    });
    Ok(())
}

#[tauri::command]
fn mark_whats_new_seen(state: State<'_, AppState>, version: Option<String>) -> Result<(), String> {
    let ver = version
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| APP_VERSION.to_string());
    let mut g = state.options.write().map_err(|e| e.to_string())?;
    g.update.last_seen_version = ver;
    state.paths.save_options(&g).map_err(|e| e.to_string())
}

#[tauri::command]
fn render_xdxf(xml: String) -> Result<String, String> {
    render_xdxf_article_html(&xml).map_err(|e| e.to_string())
}

#[tauri::command]
fn convert_keyboard_layout(
    state: State<'_, AppState>,
    text: String,
    from_lang: i32,
    to_lang: i32,
) -> String {
    convert_text_layout(&text, from_lang, to_lang, &state.keyboard_layouts)
}

#[tauri::command]
fn type_virtual_text(text: String) {
    send_unicode_text(&text);
}

#[tauri::command]
fn format_hotkey(code: u32) -> String {
    HotkeySpec::from_u32(code).display_string()
}

#[tauri::command]
fn set_hotkey_recording(active: bool) {
    set_hook_hotkey_recording(active);
}

#[tauri::command]
fn get_clipboard() -> String {
    get_clipboard_text().unwrap_or_default()
}

#[tauri::command]
fn set_clipboard(text: String) -> bool {
    set_clipboard_text(&text)
}

#[tauri::command]
fn capture_selection(state: State<'_, AppState>) -> Result<String, String> {
    let copy_action = state
        .options
        .read()
        .map_err(|e| e.to_string())?
        .advanced
        .copy_action;
    Ok(capture_selected_text(copy_action).unwrap_or_default())
}

#[tauri::command]
async fn replace_selection(
    app: AppHandle,
    text: String,
    hide_label: Option<String>,
    preserve_clipboard: Option<bool>,
    restore_delay_ms: Option<u64>,
) -> bool {
    if let Some(label) = hide_label {
        hide_pooled_window(&app, &label);
        tokio::time::sleep(std::time::Duration::from_millis(65)).await;
    }
    let preserve = preserve_clipboard.unwrap_or(true);
    let delay = restore_delay_ms.unwrap_or(150);
    tauri::async_runtime::spawn_blocking(move || {
        replace_selected_text_with_options(&text, preserve, delay)
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
fn toggle_mouse_mode(app: AppHandle, enabled: Option<bool>) -> Result<bool, String> {
    toggle_mouse_mode_internal(&app, enabled)
}

#[tauri::command]
fn get_cursor_pos() -> (i32, i32) {
    get_cursor_position()
}

#[tauri::command]
fn inspect_window_at_cursor(state: State<'_, AppState>) -> Result<WindowInspectInfo, String> {
    let g = state.options.read().map_err(|e| e.to_string())?;
    Ok(get_window_at_cursor_info(&g.exceptions))
}

#[tauri::command]
fn inspect_foreground_window(state: State<'_, AppState>) -> Result<WindowInspectInfo, String> {
    let g = state.options.read().map_err(|e| e.to_string())?;
    Ok(get_foreground_window_info(&g.exceptions))
}

#[derive(Debug, Clone, Deserialize)]
pub struct WindowOpenArgs {
    pub label: String,
    pub window_kind: String,
    pub title: String,
    pub width: f64,
    pub height: f64,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub resizable: Option<bool>,
    pub always_on_top: Option<bool>,
    pub query: Option<String>,
}

#[tauri::command]
async fn open_dialog_window(app: AppHandle, args: WindowOpenArgs) -> Result<(), String> {
    open_dialog_window_impl(&app, args)
}

fn is_pooled_secondary_window(label: &str) -> bool {
    matches!(
        label,
        "screen-capture"
            | "continuous-ocr"
            | "options"
            | "about"
            | "dictionary"
            | "history"
            | "keyboard"
            | "languages"
            | "ocr-workspace"
            | "popup"
            | "popup-icons"
            | "tray-flyout"
    )
}

fn hide_pooled_window(app: &AppHandle, label: &str) {
    if label == "options" {
        set_hook_hotkey_recording(false);
    }
    if label == "screen-capture" {
        if let Some(st) = app.try_state::<AppState>() {
            if let Ok(mut g) = st.captured_screen.lock() {
                *g = None;
            }
        }
    }
    if label == "continuous-ocr" {
        if let Some(st) = app.try_state::<AppState>() {
            if let Ok(mut prev) = st.continuous_ocr_prev_luma.lock() {
                prev.clear();
            }
        }
    }
    if let Some(win) = app.get_webview_window(label) {
        if label == "continuous-ocr" {
            let _ = win.set_ignore_cursor_events(false);
        }
        let _ = win.hide();
        if label == "screen-capture" || label == "continuous-ocr" {
            let _ = win.emit("hibi://window-hidden", label);
        }
    }
}

#[tauri::command]
fn close_window(app: AppHandle, label: String, hide_only: Option<bool>) -> Result<(), String> {
    let exiting = app
        .try_state::<AppState>()
        .map(|s| s.app_exiting.load(Ordering::SeqCst))
        .unwrap_or(false);
    if !exiting && (hide_only.unwrap_or(false) || is_pooled_secondary_window(&label)) {
        hide_pooled_window(&app, &label);
        return Ok(());
    }
    if let Some(win) = app.get_webview_window(&label) {
        if hide_only.unwrap_or(false) {
            win.hide().map_err(|e| e.to_string())?;
        } else {
            win.close().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn set_window_topmost(app: AppHandle, label: String, topmost: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(&label) {
        win.set_always_on_top(topmost).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn save_window_placement(
    state: State<'_, AppState>,
    field: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    let rect = WindowPlacementRect {
        flags: 0,
        show_cmd: 1,
        min_x: -1,
        min_y: -1,
        max_x: -1,
        max_y: -1,
        left: x,
        top: y,
        right: x + width,
        bottom: y + height,
    };
    let hex = rect.to_hex();
    let mut g = state.options.write().map_err(|e| e.to_string())?;
    match field.as_str() {
        "WindowMainPlacement" => g.general.window_main_placement = hex,
        "WindowPopupPlacement" => g.general.window_popup_placement = hex,
        "WindowHistoryPlacement" => g.general.window_history_placement = hex,
        "WindowDictionaryPlacement" => g.general.window_dictionary_placement = hex,
        "WindowKeyboardPlacement" => g.general.window_keyboard_placement = hex,
        "WindowOptionsPlacement" => g.general.window_options_placement = hex,
        _ => {}
    }
    state.paths.save_options(&g).map_err(|e| e.to_string())
}

fn clean_mnemonic(s: &str) -> String {
    s.replace("&&", "\u{0}").replace('&', "").replace('\u{0}', "&")
}

fn locale_for(app: &AppHandle) -> Option<LoadedLocale> {
    let state = app.try_state::<AppState>()?;
    state.cached_locale.read().ok().map(|g| g.clone())
}

fn locale_caption(loc: &Option<LoadedLocale>, win_id: i32, fallback: &str) -> String {
    loc.as_ref()
        .and_then(|l| l.windows.get(&win_id))
        .map(|w| w.caption.clone())
        .filter(|c| !c.is_empty())
        .map(|c| clean_mnemonic(&c))
        .unwrap_or_else(|| fallback.to_string())
}

fn locale_string(loc: &Option<LoadedLocale>, id: i32, fallback: &str) -> String {
    loc.as_ref()
        .and_then(|l| l.strings.get(&id))
        .map(|s| clean_mnemonic(s))
        .unwrap_or_else(|| fallback.to_string())
}

fn menu_label(loc: &Option<LoadedLocale>, menu_id: i32, item_id: i32, fallback: &str) -> String {
    loc.as_ref()
        .and_then(|l| l.menus.get(&menu_id))
        .and_then(|m| m.get(&item_id))
        .map(|s| clean_mnemonic(s))
        .unwrap_or_else(|| fallback.to_string())
}

fn clamp_to_virtual_screen(x: f64, y: f64, w: f64, h: f64) -> (f64, f64) {
    let (vx, vy, vw, vh) = get_virtual_screen_rect();
    let (vx, vy, vw, vh) = (vx as f64, vy as f64, vw as f64, vh as f64);
    let max_x = (vx + vw - w).max(vx);
    let max_y = (vy + vh - h).max(vy);
    (x.clamp(vx, max_x), y.clamp(vy, max_y))
}

fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let s = hex.trim().strip_prefix('#')?;
    if s.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&s[0..2], 16).ok()?;
    let g = u8::from_str_radix(&s[2..4], 16).ok()?;
    let b = u8::from_str_radix(&s[4..6], 16).ok()?;
    Some((r, g, b))
}

fn theme_bg_color(theme: &HibiThemeConfig) -> Color {
    let clean = theme.clone().sanitized();
    if let Some((r, g, b)) = parse_hex_rgb(&clean.custom_bg_hex) {
        return Color(r, g, b, 255);
    }
    match clean.surface.as_str() {
        "oled" => Color(0, 0, 0, 255),
        "cozy-dark" => Color(19, 17, 27, 255),
        "light" => Color(250, 248, 252, 255),
        _ => Color(24, 26, 32, 255),
    }
}

fn theme_init_script(theme: &HibiThemeConfig) -> String {
    let clean = theme.clone().sanitized();
    let json = serde_json::to_string(&clean).unwrap_or_else(|_| "null".to_string());
    format!("window.__HIBI_INITIAL_THEME__ = {json};")
}

fn active_hibi_theme(app: &AppHandle) -> HibiThemeConfig {
    app.try_state::<AppState>()
        .and_then(|s| s.options.read().ok().map(|o| o.hibi_theme.clone().sanitized()))
        .unwrap_or_default()
}

fn monitor_scale_at(app: &AppHandle, px: i32, py: i32) -> f64 {
    if let Ok(monitors) = app.available_monitors() {
        for m in &monitors {
            let pos = m.position();
            let sz = m.size();
            if px >= pos.x
                && px < pos.x + sz.width as i32
                && py >= pos.y
                && py < pos.y + sz.height as i32
            {
                return m.scale_factor();
            }
        }
    }
    app.primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0)
}

fn compute_smart_popup_position(
    anchor_x: f64,
    anchor_y: f64,
    popup_w: f64,
    popup_h: f64,
    work_rect: (i32, i32, i32, i32),
    scale: f64,
    prefer_above: bool,
) -> (f64, f64, f64, f64) {
    let s = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let work_x = work_rect.0 as f64;
    let work_y = work_rect.1 as f64;
    let work_w = (work_rect.2 as f64).max(1.0);
    let work_h = (work_rect.3 as f64).max(1.0);
    let work_right = work_x + work_w;
    let work_bottom = work_y + work_h;

    let edge_margin = (12.0 * s).round();
    let gap_below = (14.0 * s).round();
    let gap_above = (24.0 * s).round();
    let horizontal_lead = (20.0 * s).round();

    let max_usable_w = (work_w - edge_margin * 2.0).max(1.0);
    let max_usable_h = (work_h - edge_margin * 2.0).max(1.0);
    let eff_w = popup_w.max(1.0).min(max_usable_w);
    let eff_h = popup_h.max(1.0).min(max_usable_h);

    let min_x = work_x + edge_margin;
    let max_x = (work_right - edge_margin - eff_w).max(min_x);
    let min_y = work_y + edge_margin;
    let max_y = (work_bottom - edge_margin - eff_h).max(min_y);

    let below_y = anchor_y + gap_below;
    let above_y = anchor_y - gap_above - eff_h;
    let space_below = (work_bottom - edge_margin) - below_y;
    let space_above = (anchor_y - gap_above) - (work_y + edge_margin);

    let raw_y = if !prefer_above {
        if space_below >= eff_h {
            below_y
        } else if space_above >= eff_h {
            above_y
        } else if space_above > space_below {
            min_y
        } else {
            max_y
        }
    } else if space_above >= eff_h {
        above_y
    } else if space_below >= eff_h {
        below_y
    } else if space_below > space_above {
        max_y
    } else {
        min_y
    };
    let clamped_y = raw_y.round().clamp(min_y, max_y);

    let start_x = anchor_x - horizontal_lead;
    let end_x = anchor_x + horizontal_lead - eff_w;
    let raw_x = if start_x >= min_x && start_x <= max_x {
        start_x
    } else if start_x > max_x && end_x >= min_x && end_x <= max_x {
        end_x
    } else {
        start_x
    };
    let clamped_x = raw_x.round().clamp(min_x, max_x);

    (clamped_x, clamped_y, eff_w.round(), eff_h.round())
}

pub fn open_dialog_window_impl(app: &AppHandle, args: WindowOpenArgs) -> Result<(), String> {
    let mut popup_auto_focus = false;
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut q) = state.window_queries.lock() {
            q.insert(args.label.clone(), args.query.clone().unwrap_or_default());
        }
        if let Ok(o) = state.options.read() {
            popup_auto_focus = o.appearance.popup_auto_focus;
        }
        if args.label == "popup" {
            if let (Some(ax), Some(ay)) = (args.x, args.y) {
                if let Ok(mut anchor) = state.popup_anchor.lock() {
                    *anchor = Some((ax, ay));
                }
            }
        } else if args.label == "popup-icons" {
            if let (Some(ax), Some(ay)) = (args.x, args.y) {
                if let Ok(mut anchor) = state.popup_icons_anchor.lock() {
                    *anchor = Some((ax, ay));
                }
            }
        }
    }

    let active_theme = active_hibi_theme(app);
    let bg_color = theme_bg_color(&active_theme);

    let do_focus = match args.label.as_str() {
        "popup-icons" => false,
        "popup" => popup_auto_focus,
        _ => true,
    };

    let scale = match (args.x, args.y) {
        (Some(ax), Some(ay)) => monitor_scale_at(app, ax.round() as i32, ay.round() as i32),
        _ => app
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| m.scale_factor())
            .unwrap_or(1.0),
    };

    let is_smart_popup = args.label == "popup" || args.label == "popup-icons";
    let (placement, eff_logical_w, eff_logical_h) = match (args.x, args.y) {
        (Some(ax), Some(ay)) if is_smart_popup => {
            let work = get_monitor_work_area_at(ax.round() as i32, ay.round() as i32);
            let (px, py, pw, ph) = compute_smart_popup_position(
                ax,
                ay,
                args.width * scale,
                args.height * scale,
                work,
                scale,
                args.label == "popup-icons",
            );
            (Some((px, py)), pw / scale, ph / scale)
        }
        (Some(x), Some(y)) => (
            Some(clamp_to_virtual_screen(
                x,
                y,
                args.width * scale,
                args.height * scale,
            )),
            args.width,
            args.height,
        ),
        _ => (None, args.width, args.height),
    };

    if let Some(existing) = app.get_webview_window(&args.label) {
        let _ = existing.set_background_color(Some(bg_color));
        let _ = existing.set_size(Size::Logical(LogicalSize::new(
            eff_logical_w,
            eff_logical_h,
        )));
        if let Some((px, py)) = placement {
            let _ = existing.set_position(Position::Physical(PhysicalPosition::new(
                px as i32, py as i32,
            )));
        }
        let _ = existing.show();
        let _ = existing.unminimize();
        if do_focus {
            let _ = existing.set_focus();
            focus_native_window(&existing);
        }
        if let Some(q) = args.query {
            let _ = existing.emit("hibi://window-query", q);
        }
        return Ok(());
    }

    let mut url = format!("index.html?window={}", urlencoding::encode(&args.window_kind));
    if let Some(q) = &args.query {
        if !q.is_empty() {
            url.push('&');
            url.push_str(q);
        }
    }

    let is_overlay = args.label == "popup"
        || args.label == "popup-icons"
        || args.label == "screen-capture";
    let defer_visible = is_smart_popup || is_pooled_secondary_window(&args.label);

    let mut builder = WebviewWindowBuilder::new(app, &args.label, WebviewUrl::App(url.into()))
        .title(&args.title)
        .inner_size(eff_logical_w, eff_logical_h)
        .decorations(false)
        .transparent(args.label == "screen-capture")
        .resizable(args.resizable.unwrap_or(false))
        .always_on_top(args.always_on_top.unwrap_or(false))
        .skip_taskbar(is_overlay)
        .focused(if defer_visible { false } else { do_focus })
        .visible(!defer_visible)
        .initialization_script(&theme_init_script(&active_theme));

    if args.label != "screen-capture" {
        builder = builder.background_color(bg_color);
    }

    if let Some((px, py)) = placement {
        builder = builder.position(px / scale, py / scale);
    } else {
        builder = builder.center();
    }

    let win = builder.build().map_err(|e| e.to_string())?;
    if let Some((px, py)) = placement {
        let _ = win.set_position(Position::Physical(PhysicalPosition::new(
            px as i32, py as i32,
        )));
    }

    if defer_visible {
        let app_clone = app.clone();
        let label_clone = args.label.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(160)).await;
            reveal_window_internal(&app_clone, &label_clone);
        });
    } else if do_focus {
        focus_native_window(&win);
    }
    Ok(())
}

fn focus_native_window(win: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        if let Ok(hwnd) = win.hwnd() {
            bring_window_to_foreground(hwnd.0 as isize);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = win.set_focus();
    }
}

fn reveal_window_internal(app: &AppHandle, label: &str) {
    let Some(win) = app.get_webview_window(label) else {
        return;
    };
    if win.is_visible().unwrap_or(false) {
        return;
    }
    let popup_auto_focus = app
        .try_state::<AppState>()
        .and_then(|s| s.options.read().ok().map(|o| o.appearance.popup_auto_focus))
        .unwrap_or(false);
    let do_focus = match label {
        "popup-icons" => false,
        "popup" => popup_auto_focus,
        _ => true,
    };
    let _ = win.show();
    let _ = win.unminimize();
    if do_focus {
        let _ = win.set_focus();
        focus_native_window(&win);
    }
}

#[tauri::command]
fn reveal_window(app: AppHandle, label: String) {
    reveal_window_internal(&app, &label);
}

#[tauri::command]
fn resize_popup_smart(app: AppHandle, state: State<'_, AppState>, height: f64) {
    let Some(win) = app.get_webview_window("popup") else {
        return;
    };
    let clamped_h = height.clamp(212.0, 440.0).ceil();
    let scale = win.scale_factor().unwrap_or(1.0);
    let cur_w = win
        .inner_size()
        .map(|s| (s.width as f64 / scale).clamp(360.0, 680.0))
        .unwrap_or(456.0);

    let anchor = state.popup_anchor.lock().ok().and_then(|g| *g);
    let (ax, ay) = match anchor {
        Some(pt) => pt,
        None => {
            if let Ok(pos) = win.outer_position() {
                (pos.x as f64, pos.y as f64)
            } else {
                return;
            }
        }
    };

    let work = get_monitor_work_area_at(ax.round() as i32, ay.round() as i32);
    let (px, py, pw, ph) = compute_smart_popup_position(
        ax,
        ay,
        cur_w * scale,
        clamped_h * scale,
        work,
        scale,
        false,
    );
    let _ = win.set_size(Size::Logical(LogicalSize::new(pw / scale, ph / scale)));
    let _ = win.set_position(Position::Physical(PhysicalPosition::new(
        px as i32, py as i32,
    )));
}

#[tauri::command]
fn resize_popup_icons_smart(app: AppHandle, state: State<'_, AppState>, width: f64, height: f64) {
    let Some(win) = app.get_webview_window("popup-icons") else {
        return;
    };
    let clamped_w = width.clamp(100.0, 380.0).ceil();
    let clamped_h = height.clamp(38.0, 240.0).ceil();
    let scale = win.scale_factor().unwrap_or(1.0);

    let anchor = state.popup_icons_anchor.lock().ok().and_then(|g| *g);
    let (ax, ay) = match anchor {
        Some(pt) => pt,
        None => {
            if let Ok(pos) = win.outer_position() {
                (pos.x as f64, pos.y as f64)
            } else {
                return;
            }
        }
    };

    let work = get_monitor_work_area_at(ax.round() as i32, ay.round() as i32);
    let (px, py, pw, ph) = compute_smart_popup_position(
        ax,
        ay,
        clamped_w * scale,
        clamped_h * scale,
        work,
        scale,
        true,
    );
    let _ = win.set_size(Size::Logical(LogicalSize::new(pw / scale, ph / scale)));
    let _ = win.set_position(Position::Physical(PhysicalPosition::new(
        px as i32, py as i32,
    )));
}

#[tauri::command]
fn open_popup_at_cursor(
    app: AppHandle,
    text: String,
    read: Option<bool>,
    reverse: Option<bool>,
) {
    if text.trim().is_empty() {
        return;
    }
    let (cx, cy) = get_cursor_position();
    open_popup_at_with_direction(
        &app,
        &text,
        cx as f64,
        cy as f64,
        read.unwrap_or(false),
        reverse.unwrap_or(false),
    );
}

pub fn spawn_open_dialog_window(app: AppHandle, args: WindowOpenArgs) {
    tauri::async_runtime::spawn(async move {
        if let Err(e) = open_dialog_window_impl(&app, args) {
            eprintln!("open_dialog_window failed: {e}");
        }
    });
}

fn open_window_kind(app: &AppHandle, kind: &str, query: Option<String>) {
    let loc = locale_for(app);
    let (title, width, height, resizable) = match kind {
        "dictionary" => (locale_caption(&loc, 5, "Dictionary"), 680.0, 480.0, true),
        "history" => (locale_caption(&loc, 3, "History"), 700.0, 480.0, true),
        "keyboard" => (locale_string(&loc, 188, "Keyboard"), 600.0, 300.0, false),
        "options" => (locale_caption(&loc, 2, "Options"), 820.0, 580.0, true),
        "about" => ("About Hibi".to_string(), 500.0, 380.0, false),
        "languages" => (locale_caption(&loc, 13, "Languages"), 540.0, 360.0, false),
        _ => return,
    };
    let title = format!("Hibi — {title}");
    spawn_open_dialog_window(
        app.clone(),
        WindowOpenArgs {
            label: kind.to_string(),
            window_kind: kind.to_string(),
            title,
            width,
            height,
            x: None,
            y: None,
            resizable: Some(resizable),
            always_on_top: Some(false),
            query,
        },
    );
}

fn launch_screen_capture(app: &AppHandle) {
    launch_screen_capture_with_mode(app, "standard");
}

fn launch_screen_capture_with_mode(app: &AppHandle, mode: &str) {
    let app_clone = app.clone();
    let capture_mode = if mode == "continuous" {
        "continuous".to_string()
    } else {
        "standard".to_string()
    };
    tauri::async_runtime::spawn(async move {
        if let Some(existing) = app_clone.get_webview_window("screen-capture") {
            if existing.is_visible().unwrap_or(false) {
                hide_pooled_window(&app_clone, "screen-capture");
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        }

        let captured = tauri::async_runtime::spawn_blocking(capture_virtual_screen_fast)
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r);
        let (rgba, preview_bytes, preview_mime, vx, vy, vw, vh) = match captured {
            Ok(data) => data,
            Err(err) => {
                eprintln!("[hibi] Screen capture failed: {err}");
                show_main_window(&app_clone);
                let _ = app_clone.emit(
                    "hibi://ocr-result",
                    serde_json::json!({
                        "text": "",
                        "ocrLangId": 0,
                        "error": format!("Screen capture failed: {err}"),
                    }),
                );
                return;
            }
        };

        let seq = app_clone
            .try_state::<AppState>()
            .map(|st| st.capture_seq.fetch_add(1, Ordering::SeqCst) + 1)
            .unwrap_or(1);

        let stored = CapturedScreen {
            seq,
            x: vx,
            y: vy,
            width: vw,
            height: vh,
            rgba,
            preview_bytes,
            preview_mime,
            mode: capture_mode.clone(),
        };
        let meta = stored.meta();

        if let Some(st) = app_clone.try_state::<AppState>() {
            if let Ok(mut g) = st.captured_screen.lock() {
                *g = Some(stored);
            }
        }

        // Fast path: reuse warm pooled WebView2 window instead of cold-spawning a new process
        if let Some(existing) = app_clone.get_webview_window("screen-capture") {
            let _ = existing.set_position(Position::Physical(PhysicalPosition::new(vx, vy)));
            let _ = existing.set_size(Size::Physical(PhysicalSize::new(vw as u32, vh as u32)));
            let _ = existing.emit("hibi://screen-capture-ready", &meta);
            return;
        }

        let active_theme = active_hibi_theme(&app_clone);
        let scale = app_clone
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| m.scale_factor())
            .unwrap_or(1.0);
        let url_str = if capture_mode == "continuous" {
            "index.html?window=screen-capture&mode=continuous"
        } else {
            "index.html?window=screen-capture"
        };
        if let Ok(win) = WebviewWindowBuilder::new(
            &app_clone,
            "screen-capture",
            WebviewUrl::App(url_str.into()),
        )
        .title("Screen Capture")
        .inner_size(vw as f64 / scale, vh as f64 / scale)
        .position(vx as f64 / scale, vy as f64 / scale)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(true)
        .visible(false)
        .initialization_script(&theme_init_script(&active_theme))
        .build()
        {
            let _ = win.set_position(Position::Physical(PhysicalPosition::new(vx, vy)));
            let _ = win.set_size(Size::Physical(PhysicalSize::new(vw as u32, vh as u32)));
        }
    });
}

fn spawn_prewarm_pooled_windows(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // 1. Pre-warm hidden OCR screen-capture WebView2 on idle (~900ms after startup)
        tokio::time::sleep(std::time::Duration::from_millis(900)).await;
        let exiting = app
            .try_state::<AppState>()
            .map(|s| s.app_exiting.load(Ordering::SeqCst))
            .unwrap_or(false);
        if exiting {
            return;
        }

        if app.get_webview_window("screen-capture").is_none() {
            let active_theme = active_hibi_theme(&app);
            let (vx, vy, vw, vh) = get_virtual_screen_rect();
            let scale = app
                .primary_monitor()
                .ok()
                .flatten()
                .map(|m| m.scale_factor())
                .unwrap_or(1.0);
            let _ = WebviewWindowBuilder::new(
                &app,
                "screen-capture",
                WebviewUrl::App("index.html?window=screen-capture&prewarm=1".into()),
            )
            .title("Screen Capture")
            .inner_size((vw.max(320) as f64) / scale, (vh.max(240) as f64) / scale)
            .position((vx as f64) / scale, (vy as f64) / scale)
            .decorations(false)
            .resizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .visible(false)
            .initialization_script(&theme_init_script(&active_theme))
            .build();
        }

        // 2. Pre-warm hidden Options dialog WebView2 (~450ms later)
        tokio::time::sleep(std::time::Duration::from_millis(450)).await;
        let exiting = app
            .try_state::<AppState>()
            .map(|s| s.app_exiting.load(Ordering::SeqCst))
            .unwrap_or(false);
        if exiting {
            return;
        }

        if app.get_webview_window("options").is_none() {
            let active_theme = active_hibi_theme(&app);
            let bg_color = theme_bg_color(&active_theme);
            let loc = locale_for(&app);
            let title = locale_caption(&loc, 2, "Options");
            let _ = WebviewWindowBuilder::new(
                &app,
                "options",
                WebviewUrl::App("index.html?window=options&prewarm=1".into()),
            )
            .title(&title)
            .inner_size(820.0, 580.0)
            .decorations(false)
            .resizable(true)
            .always_on_top(false)
            .skip_taskbar(false)
            .focused(false)
            .visible(false)
            .background_color(bg_color)
            .center()
            .initialization_script(&theme_init_script(&active_theme))
            .build();
        }
    });
}

fn resolve_popup_direction_langs(
    from_lang: i32,
    to_lang: i32,
    pairs: &[[i32; 2]],
    reverse: bool,
) -> (i32, i32) {
    let normal_from = if from_lang >= 1 { from_lang } else { 1 };
    let normal_to = if to_lang > 1 { to_lang } else { 44 };
    if !reverse {
        return (normal_from, normal_to);
    }

    let reversed_to = if normal_from > 1 && normal_from != normal_to {
        normal_from
    } else if let Some(pair) = pairs
        .iter()
        .find(|p| p[0] == normal_to && p[1] > 1 && p[1] != normal_to)
    {
        pair[1]
    } else if let Some(pair) = pairs
        .iter()
        .find(|p| p[1] == normal_to && p[0] > 1 && p[0] != normal_to)
    {
        pair[0]
    } else if normal_to != 17 {
        17
    } else {
        44
    };

    (normal_to, reversed_to)
}

fn open_popup_at(app: &AppHandle, text: &str, x: f64, y: f64, read: bool) {
    open_popup_at_with_direction(app, text, x, y, read, false);
}

fn open_popup_at_with_direction(
    app: &AppHandle,
    text: &str,
    x: f64,
    y: f64,
    read: bool,
    reverse: bool,
) {
    let (raw_from, raw_to, pairs) = app
        .try_state::<AppState>()
        .and_then(|st| {
            st.options.read().ok().map(|o| {
                (
                    o.general.language_from,
                    o.general.language_to,
                    o.language_pairs.clone(),
                )
            })
        })
        .unwrap_or((1, 44, Vec::new()));
    let (from_lang, to_lang) =
        resolve_popup_direction_langs(raw_from, raw_to, &pairs, reverse);

    let mut query = format!("text={}", urlencoding::encode(text));
    if from_lang >= 1 {
        query.push_str(&format!("&from={from_lang}"));
    }
    if to_lang > 1 {
        query.push_str(&format!("&to={to_lang}"));
    }
    if read {
        query.push_str("&read=1");
    }
    if reverse {
        query.push_str("&reverse=1");
    }
    spawn_open_dialog_window(
        app.clone(),
        WindowOpenArgs {
            label: "popup".to_string(),
            window_kind: "popup".to_string(),
            title: "Hibi".to_string(),
            width: 456.0,
            height: 268.0,
            x: Some(x),
            y: Some(y),
            resizable: Some(true),
            always_on_top: Some(true),
            query: Some(query),
        },
    );
}

fn show_main_window(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = app_handle.get_webview_window("main") {
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
            focus_native_window(&w);
        }
    });
}

#[tauri::command]
fn get_window_query(state: State<'_, AppState>, label: String) -> Option<String> {
    state
        .window_queries
        .lock()
        .ok()
        .and_then(|q| q.get(&label).cloned())
        .filter(|s| !s.is_empty())
}

#[tauri::command]
fn open_screen_capture(app: AppHandle, mode: Option<String>) {
    launch_screen_capture_with_mode(&app, mode.as_deref().unwrap_or("standard"));
}

#[tauri::command]
fn exit_app(app: AppHandle) {
    exit_app_internal(&app);
}

fn exit_app_internal(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.app_exiting.store(true, Ordering::SeqCst);
        let clear = state
            .options
            .read()
            .map(|o| o.general.clear_history_on_exit)
            .unwrap_or(false);
        if clear {
            if let Ok(mut hist) = state.history.write() {
                hist.clear();
                let _ = state.paths.save_history(&hist);
            }
        }
    }
    app.exit(0);
}

#[tauri::command]
fn open_external_url(state: State<'_, AppState>, url: String) {
    let browser = state
        .options
        .read()
        .map(|o| o.advanced.default_browser_id.clone())
        .unwrap_or_default();
    open_url_with_browser(&url, &browser);
}

#[tauri::command]
async fn recognize_speech(state: State<'_, AppState>, lang_id: i32) -> Result<String, String> {
    let code = state
        .languages
        .iter()
        .find(|l| l.id == lang_id && !l.code.is_empty())
        .map(|l| l.code.clone())
        .unwrap_or_else(|| "en-US".to_string());
    recognize_speech_once(&code).await
}

#[tauri::command]
async fn recognize_speech_audio(
    state: State<'_, AppState>,
    audio_base64: String,
    mime_type: String,
    lang_id: i32,
) -> Result<String, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let ai_stt = options
        .ai_services
        .active_stt_service()
        .cloned()
        .ok_or_else(|| "No AI Speech (STT) service is active.".to_string())?;
    let clean_b64 = audio_base64
        .split_once(',')
        .map(|(_, rest)| rest)
        .unwrap_or(audio_base64.as_str());
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(clean_b64.trim())
        .map_err(|e| format!("Invalid base64 audio: {e}"))?;
    let lang_code = state
        .languages
        .iter()
        .find(|l| l.id == lang_id && !l.code.is_empty())
        .map(|l| l.code.as_str())
        .unwrap_or("en");
    run_ai_stt(
        &ai_stt,
        &bytes,
        &mime_type,
        lang_code,
        &options.proxy,
        &options.internet,
        &state.health,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ocr_recognize_image(
    state: State<'_, AppState>,
    image_base64: String,
    mime_type: String,
    ocr_lang_id: Option<i32>,
) -> Result<String, String> {
    let options = state.options.read().map_err(|e| e.to_string())?.clone();
    let clean_b64 = image_base64
        .split_once(',')
        .map(|(_, rest)| rest)
        .unwrap_or(image_base64.as_str());
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(clean_b64.trim())
        .map_err(|e| format!("Invalid base64 image: {e}"))?;
    let lang_id = ocr_lang_id.unwrap_or(options.ocr.ocr_language);
    let lang_code = state
        .ocr_languages
        .get(&lang_id)
        .map(|s| s.as_str())
        .unwrap_or("eng");
    if let Some(ai_ocr) = options.ai_services.active_ocr_service() {
        return run_ai_ocr(
            ai_ocr,
            &bytes,
            &mime_type,
            lang_code,
            &options.proxy,
            &options.internet,
            &state.health,
        )
        .await
        .map_err(|e| e.to_string());
    }
    ocr_recognize_png(
        &bytes,
        lang_code,
        &options.advanced.ocr_api_key,
        &options.internet,
        &options.proxy,
        &state.health,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn test_ai_service(
    state: State<'_, AppState>,
    service: AiServiceConfig,
) -> Result<AiTestResult, String> {
    let (proxy, internet) = {
        let g = state.options.read().map_err(|e| e.to_string())?;
        (g.proxy.clone(), g.internet.clone())
    };
    Ok(exec_test_ai_service(&service, &proxy, &internet, &state.health).await)
}

#[tauri::command]
async fn fetch_ai_models(
    state: State<'_, AppState>,
    service: AiServiceConfig,
) -> Result<Vec<String>, String> {
    let (proxy, internet) = {
        let g = state.options.read().map_err(|e| e.to_string())?;
        (g.proxy.clone(), g.internet.clone())
    };
    exec_fetch_ai_models(&service, &proxy, &internet, &state.health)
        .await
        .map_err(|e| e.to_string())
}

fn emit_options_updated(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(payload) = get_bootstrap_state(state) {
            let _ = app.emit("hibi://options-updated", &payload);
        }
    }
}

fn close_mouse_mode_overlays(app: &AppHandle) {
    hide_pooled_window(app, "popup-icons");
}

fn mutate_options<F: FnOnce(&mut Options)>(app: &AppHandle, mutate: F) -> Result<(), String> {
    let Some(state) = app.try_state::<AppState>() else {
        return Err("state unavailable".to_string());
    };
    let mouse_on = {
        let mut g = state.options.write().map_err(|e| e.to_string())?;
        mutate(&mut g);
        state.paths.save_options(&g).map_err(|e| e.to_string())?;
        update_hook_config(
            g.hot_keys.clone(),
            g.exceptions.clone(),
            g.general.mouse_mode_on,
            g.advanced.enable_mouse_mode_on_ctrl,
        );
        g.general.mouse_mode_on
    };
    if !mouse_on {
        close_mouse_mode_overlays(app);
    }
    update_tray_icon_for_mouse_mode(app, &state.paths.assets_dir, mouse_on);
    refresh_tray_menu(app);
    emit_options_updated(app);
    Ok(())
}

fn toggle_mouse_mode_internal(app: &AppHandle, enabled: Option<bool>) -> Result<bool, String> {
    mutate_options(app, |o| {
        o.general.mouse_mode_on = enabled.unwrap_or(!o.general.mouse_mode_on);
    })?;
    let state = app.state::<AppState>();
    let on = state
        .options
        .read()
        .map(|o| o.general.mouse_mode_on)
        .unwrap_or(false);
    if !on {
        close_mouse_mode_overlays(app);
    }
    let _ = app.emit("hibi://mouse-mode-changed", on);
    Ok(on)
}

fn apply_autostart(enabled: bool) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        let mut cmd = std::process::Command::new("reg");
        if enabled {
            let Ok(exe) = std::env::current_exe() else {
                return;
            };
            cmd.args(["add", key, "/v", "Hibi", "/t", "REG_SZ", "/d"])
                .arg(format!("\"{}\" /startup-minimized", exe.display()))
                .arg("/f");
        } else {
            cmd.args(["delete", key, "/v", "Hibi", "/f"]);
        }
        cmd.creation_flags(CREATE_NO_WINDOW);
        std::thread::spawn(move || {
            let _ = cmd.output();
        });
    }
    #[cfg(target_os = "macos")]
    {
        let Ok(home) = std::env::var("HOME") else {
            return;
        };
        let plist = std::path::PathBuf::from(home)
            .join("Library")
            .join("LaunchAgents")
            .join("com.hibi.translator.plist");
        if !enabled {
            let _ = fs::remove_file(&plist);
            return;
        }
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        if let Some(parent) = plist.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let exe_str = exe
            .to_string_lossy()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let content = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n  <key>Label</key>\n  <string>com.hibi.translator</string>\n  <key>ProgramArguments</key>\n  <array>\n    <string>{exe_str}</string>\n    <string>/startup-minimized</string>\n  </array>\n  <key>RunAtLoad</key>\n  <true/>\n</dict>\n</plist>\n"
        );
        let _ = fs::write(&plist, content);
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let Ok(home) = std::env::var("HOME") else {
            return;
        };
        let desktop = std::path::PathBuf::from(home)
            .join(".config")
            .join("autostart")
            .join("hibi.desktop");
        if !enabled {
            let _ = fs::remove_file(&desktop);
            return;
        }
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        if let Some(parent) = desktop.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let content = format!(
            "[Desktop Entry]\nType=Application\nName=Hibi\nExec=\"{}\" /startup-minimized\nX-GNOME-Autostart-enabled=true\n",
            exe.display()
        );
        let _ = fs::write(&desktop, content);
    }
}

fn resolve_tray_tooltip(app: &AppHandle) -> String {
    app.try_state::<AppState>()
        .and_then(|s| s.tray_labels.read().ok().and_then(|g| g.clone()))
        .map(|l| l.tooltip.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Hibi — Daily Companion".to_string())
}

fn build_tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let state = app.state::<AppState>();
    let (hotkeys_on, mouse_on, mouse_mode) = match state.options.read() {
        Ok(o) => (
            o.hot_keys.enable_hot_keys,
            o.general.mouse_mode_on,
            o.general.mouse_mode,
        ),
        Err(_) => (true, false, 0),
    };
    let custom = state.tray_labels.read().ok().and_then(|g| g.clone());
    let loc = locale_for(app);
    let pick = |custom_val: Option<&str>, legacy_id: Option<i32>, fallback: &str| -> String {
        if let Some(s) = custom_val.map(str::trim).filter(|s| !s.is_empty()) {
            return s.to_string();
        }
        if let Some(id) = legacy_id {
            return menu_label(&loc, 5, id, fallback);
        }
        fallback.to_string()
    };

    let show_main = MenuItemBuilder::with_id(
        "tray_show_main",
        pick(custom.as_ref().map(|c| c.open_hibi.as_str()), None, "Open Hibi"),
    )
    .build(app)?;
    let sep0 = PredefinedMenuItem::separator(app)?;
    let ocr = MenuItemBuilder::with_id(
        "tray_ocr",
        pick(
            custom.as_ref().map(|c| c.text_recognition.as_str()),
            Some(5),
            "Text recognition",
        ),
    )
    .build(app)?;
    let dictionary = MenuItemBuilder::with_id(
        "tray_dictionary",
        pick(
            custom.as_ref().map(|c| c.dictionary.as_str()),
            Some(10),
            "Dictionary",
        ),
    )
    .build(app)?;
    let history = MenuItemBuilder::with_id(
        "tray_history",
        pick(
            custom.as_ref().map(|c| c.history.as_str()),
            Some(20),
            "History",
        ),
    )
    .build(app)?;
    let keyboard = MenuItemBuilder::with_id(
        "tray_keyboard",
        pick(
            custom.as_ref().map(|c| c.keyboard.as_str()),
            Some(30),
            "Keyboard",
        ),
    )
    .build(app)?;
    let hotkeys = CheckMenuItemBuilder::with_id(
        "tray_toggle_hotkeys",
        pick(
            custom.as_ref().map(|c| c.enable_global_hotkeys.as_str()),
            Some(36),
            "Enable global hotkeys",
        ),
    )
    .checked(hotkeys_on)
    .build(app)?;
    let m_enabled = CheckMenuItemBuilder::with_id(
        "tray_mouse_enabled",
        pick(
            custom.as_ref().map(|c| c.mouse_enabled.as_str()),
            Some(50),
            "Enabled",
        ),
    )
    .checked(mouse_on)
    .build(app)?;
    let m_icon = CheckMenuItemBuilder::with_id(
        "tray_mouse_mode_0",
        pick(
            custom.as_ref().map(|c| c.mouse_show_icon.as_str()),
            Some(60),
            "Show icon",
        ),
    )
    .checked(mouse_mode == 0)
    .build(app)?;
    let m_translation = CheckMenuItemBuilder::with_id(
        "tray_mouse_mode_1",
        pick(
            custom.as_ref().map(|c| c.mouse_show_translation.as_str()),
            Some(70),
            "Show translation",
        ),
    )
    .checked(mouse_mode == 1)
    .build(app)?;
    let m_read = CheckMenuItemBuilder::with_id(
        "tray_mouse_mode_2",
        pick(
            custom
                .as_ref()
                .map(|c| c.mouse_show_translation_and_read.as_str()),
            Some(71),
            "Show translation and read",
        ),
    )
    .checked(mouse_mode == 2)
    .build(app)?;
    let sep_mouse = PredefinedMenuItem::separator(app)?;
    let mouse_sub = Submenu::with_items(
        app,
        pick(
            custom.as_ref().map(|c| c.mouse_mode.as_str()),
            Some(40),
            "Mouse mode",
        ),
        true,
        &[&m_enabled, &sep_mouse, &m_icon, &m_translation, &m_read],
    )?;
    let options = MenuItemBuilder::with_id(
        "tray_options",
        pick(
            custom.as_ref().map(|c| c.options.as_str()),
            Some(80),
            "Options",
        ),
    )
    .build(app)?;
    let about = MenuItemBuilder::with_id(
        "tray_about",
        pick(
            custom.as_ref().map(|c| c.about_hibi.as_str()),
            None,
            "About Hibi",
        ),
    )
    .build(app)?;
    let exit = MenuItemBuilder::with_id(
        "tray_exit",
        pick(custom.as_ref().map(|c| c.exit.as_str()), Some(100), "Exit"),
    )
    .build(app)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep3 = PredefinedMenuItem::separator(app)?;

    Menu::with_items(
        app,
        &[
            &show_main,
            &sep0,
            &ocr,
            &dictionary,
            &history,
            &keyboard,
            &sep1,
            &hotkeys,
            &mouse_sub,
            &sep2,
            &options,
            &about,
            &sep3,
            &exit,
        ],
    )
}

fn refresh_tray_menu(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(menu) = build_tray_menu(app) {
            let _ = tray.set_menu(Some(menu));
        }
        let tooltip = resolve_tray_tooltip(app);
        let _ = tray.set_tooltip(Some(&tooltip));
    }
}

#[tauri::command]
fn sync_tray_menu_labels(
    app: AppHandle,
    state: State<'_, AppState>,
    labels: TrayMenuLabels,
) -> Result<(), String> {
    if let Ok(mut guard) = state.tray_labels.write() {
        *guard = Some(labels.clone());
    }
    if let Ok(serialized) = serde_json::to_string(&labels) {
        let _ = fs::create_dir_all(&state.paths.data_dir);
        let target = state.paths.data_dir.join("tray_labels.json");
        let tmp = state.paths.data_dir.join("tray_labels.json.tmp");
        if fs::write(&tmp, serialized).is_ok() {
            let _ = fs::rename(&tmp, &target);
        }
    }
    refresh_tray_menu(&app);
    Ok(())
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    let mouse_on = state
        .options
        .read()
        .map(|o| o.general.mouse_mode_on)
        .unwrap_or(false);
    let menu = build_tray_menu(app)?;
    let tooltip = resolve_tray_tooltip(app);

    let icon_name = if mouse_on { "tray_mouse_active.png" } else { "tray_default.png" };
    let icon_path = state.paths.assets_dir.join("hibi").join(icon_name);
    let icon = fs::read(icon_path)
        .ok()
        .and_then(|bytes| png_bytes_to_tauri_image(&bytes))
        .unwrap_or_else(|| {
            app.default_window_icon()
                .cloned()
                .expect("default window icon")
        });

    TrayIconBuilder::with_id("main-tray")
        .icon(icon)
        .tooltip(&tooltip)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                ..
            } => {
                let app = tray.app_handle();
                let switch_on_click = app
                    .try_state::<AppState>()
                    .and_then(|s| s.options.read().ok().map(|o| o.advanced.switch_mouse_mode_on_tray_click))
                    .unwrap_or(false);
                if switch_on_click {
                    let _ = toggle_mouse_mode_internal(app, None);
                } else {
                    toggle_tray_flyout_internal(app, Some(position.x), Some(position.y));
                }
            }
            TrayIconEvent::Click {
                button: MouseButton::Middle,
                button_state: MouseButtonState::Up,
                ..
            } => {
                let _ = toggle_mouse_mode_internal(tray.app_handle(), None);
            }
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                let app = tray.app_handle();
                if let Some(w) = app.get_webview_window("tray-flyout") {
                    let _ = w.hide();
                }
                show_main_window(app);
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

static LAST_FLYOUT_SHOW: once_cell::sync::Lazy<Mutex<Option<std::time::Instant>>> =
    once_cell::sync::Lazy::new(|| Mutex::new(None));
const FLYOUT_WIDTH: f64 = 368.0;
const FLYOUT_HEIGHT: f64 = 432.0;
const FLYOUT_GRACE_MS: u128 = 220;

fn mark_flyout_shown() {
    if let Ok(mut g) = LAST_FLYOUT_SHOW.lock() {
        *g = Some(std::time::Instant::now());
    }
}

fn flyout_grace_elapsed() -> bool {
    LAST_FLYOUT_SHOW
        .lock()
        .ok()
        .and_then(|g| *g)
        .map(|t| t.elapsed().as_millis() > FLYOUT_GRACE_MS)
        .unwrap_or(true)
}

fn flyout_position(click_x: Option<f64>, scale: f64, logical_height: f64) -> (i32, i32) {
    let (wx, wy, ww, wh) = get_work_area_rect();
    let pw = (FLYOUT_WIDTH * scale).round() as i32;
    let ph = (logical_height * scale).round() as i32;
    let margin = (10.0 * scale).round() as i32;
    let min_x = wx + margin;
    let max_x = (wx + ww - pw - margin).max(min_x);
    let x = match click_x {
        Some(cx) => (cx.round() as i32 - pw / 2).clamp(min_x, max_x),
        None => max_x,
    };
    let y = (wy + wh - ph - margin).max(wy + margin);
    (x, y)
}

fn toggle_tray_flyout_impl(
    app: &AppHandle,
    click_x: Option<f64>,
) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("tray-flyout") {
        if existing.is_visible().unwrap_or(false) {
            let _ = existing.hide();
            return Ok(());
        }
    }
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let current_h = app
        .get_webview_window("tray-flyout")
        .and_then(|w| w.inner_size().ok())
        .map(|sz| (sz.height as f64 / scale).clamp(340.0, 560.0))
        .unwrap_or(FLYOUT_HEIGHT);
    let (px, py) = flyout_position(click_x, scale, current_h);

    let active_theme = active_hibi_theme(app);
    let bg_color = theme_bg_color(&active_theme);

    if let Some(existing) = app.get_webview_window("tray-flyout") {
        let _ = existing.set_background_color(Some(bg_color));
        let _ = existing.set_position(Position::Physical(PhysicalPosition::new(px, py)));
        let _ = existing.show();
        let _ = existing.set_focus();
        focus_native_window(&existing);
        mark_flyout_shown();
        let _ = existing.emit("hibi://flyout-shown", true);
        return Ok(());
    }

    let win = WebviewWindowBuilder::new(
        app,
        "tray-flyout",
        WebviewUrl::App("index.html?window=tray-flyout".into()),
    )
    .title("Hibi")
    .inner_size(FLYOUT_WIDTH, FLYOUT_HEIGHT)
    .decorations(false)
    .transparent(false)
    .background_color(bg_color)
    .initialization_script(&theme_init_script(&active_theme))
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(true)
    .visible(true)
    .build()
    .map_err(|e| e.to_string())?;
    let _ = win.set_position(Position::Physical(PhysicalPosition::new(px, py)));
    focus_native_window(&win);
    mark_flyout_shown();
    Ok(())
}

fn toggle_tray_flyout_internal(app: &AppHandle, click_x: Option<f64>, _click_y: Option<f64>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = toggle_tray_flyout_impl(&app, click_x) {
            eprintln!("tray flyout failed: {e}");
        }
    });
}

#[tauri::command]
fn toggle_tray_flyout(app: AppHandle, x: Option<f64>, y: Option<f64>) {
    toggle_tray_flyout_internal(&app, x, y);
}

#[tauri::command]
fn hide_tray_flyout(app: AppHandle) {
    if let Some(w) = app.get_webview_window("tray-flyout") {
        let _ = w.hide();
    }
}

#[tauri::command]
fn set_tray_flyout_height(app: AppHandle, height: f64) {
    let Some(w) = app.get_webview_window("tray-flyout") else {
        return;
    };
    let clamped = height.clamp(340.0, 560.0).ceil();
    let scale = w.scale_factor().unwrap_or(1.0);
    let (_wx, wy, _, wh) = get_work_area_rect();
    let margin = (10.0 * scale).round() as i32;
    let ph = (clamped * scale).round() as i32;
    let cur_x = w.outer_position().map(|p| p.x).ok();
    let _ = w.set_size(Size::Logical(LogicalSize::new(FLYOUT_WIDTH, clamped)));
    if let Some(px) = cur_x {
        let py = (wy + wh - ph - margin).max(wy + margin);
        let _ = w.set_position(Position::Physical(PhysicalPosition::new(px, py)));
    }
}

#[tauri::command]
fn show_main_window_cmd(app: AppHandle, tab: Option<String>) {
    show_main_window(&app);
    if let Some(t) = tab {
        let _ = app.emit("hibi://navigate", serde_json::json!({ "tab": t }));
    }
}

fn handle_second_instance_event(
    app: &AppHandle,
    runtime: &SingleInstanceRuntime,
    args: Vec<String>,
    cwd: String,
    source: &str,
) -> SingleInstanceEventPayload {
    let (focus_window, forward_args) = app
        .try_state::<AppState>()
        .and_then(|s| {
            s.options.read().ok().map(|o| {
                (
                    o.general.single_instance_focus_window,
                    o.general.single_instance_forward_args,
                )
            })
        })
        .unwrap_or((true, true));

    let mut parsed = parse_second_instance_intent(&args, &cwd);
    if !forward_args {
        parsed.intent = SingleInstanceIntent::Focus;
        parsed.has_actionable_intent = false;
        parsed.protocol_url = None;
    }

    let should_focus = focus_window && !parsed.silent;
    let should_capture =
        forward_args && matches!(parsed.intent, SingleInstanceIntent::ScreenCapture);

    if should_focus {
        if let Some(flyout) = app.get_webview_window("tray-flyout") {
            let _ = flyout.hide();
        }
        show_main_window(app);
    }

    let payload = runtime.record_activation(args, cwd, parsed, source, true);

    if runtime.is_frontend_ready() {
        let _ = app.emit(SINGLE_INSTANCE_EVENT_NAME, &payload);
    }

    if should_capture {
        launch_screen_capture(app);
    }

    payload
}

#[tauri::command]
fn get_single_instance_status(
    runtime: State<'_, Arc<SingleInstanceRuntime>>,
) -> SingleInstanceStatusDto {
    runtime.snapshot()
}

#[tauri::command]
fn consume_pending_single_instance(
    runtime: State<'_, Arc<SingleInstanceRuntime>>,
) -> Vec<SingleInstanceEventPayload> {
    runtime.mark_ready_and_drain_pending()
}

#[tauri::command]
fn dispatch_single_instance_args(
    app: AppHandle,
    runtime: State<'_, Arc<SingleInstanceRuntime>>,
    args: Vec<String>,
    cwd: Option<String>,
) -> SingleInstanceEventPayload {
    let effective_cwd = cwd
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .and_then(|p| p.to_str().map(ToString::to_string))
        })
        .unwrap_or_default();
    handle_second_instance_event(&app, runtime.inner(), args, effective_cwd, "ipc-dispatch")
}

#[tauri::command]
fn clear_single_instance_history(runtime: State<'_, Arc<SingleInstanceRuntime>>) {
    runtime.clear_history();
}

#[tauri::command]
fn save_hibi_theme(
    app: AppHandle,
    state: State<'_, AppState>,
    theme: HibiThemeConfig,
) -> Result<HibiThemeConfig, String> {
    let clean = theme.sanitized();
    {
        let mut g = state.options.write().map_err(|e| e.to_string())?;
        g.hibi_theme = clean.clone();
        state.paths.save_options(&g).map_err(|e| e.to_string())?;
    }
    let bg = theme_bg_color(&clean);
    for label in ["main", "popup", "popup-icons", "tray-flyout"] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.set_background_color(Some(bg));
        }
    }
    let _ = app.emit("hibi://theme-updated", &clean);
    emit_options_updated(&app);
    Ok(clean)
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "tray_show_main" => show_main_window(app),
        "tray_ocr" => launch_screen_capture(app),
        "tray_dictionary" => open_window_kind(app, "dictionary", None),
        "tray_history" => open_window_kind(app, "history", None),
        "tray_keyboard" => open_window_kind(app, "keyboard", None),
        "tray_options" => open_window_kind(app, "options", None),
        "tray_about" => open_window_kind(app, "about", None),
        "tray_toggle_hotkeys" => {
            let _ = mutate_options(app, |o| {
                o.hot_keys.enable_hot_keys = !o.hot_keys.enable_hot_keys;
            });
        }
        "tray_mouse_enabled" => {
            let _ = toggle_mouse_mode_internal(app, None);
        }
        "tray_mouse_mode_0" | "tray_mouse_mode_1" | "tray_mouse_mode_2" => {
            let mode: i32 = id.trim_start_matches("tray_mouse_mode_").parse().unwrap_or(0);
            let _ = mutate_options(app, |o| o.general.mouse_mode = mode);
        }
        "tray_exit" => exit_app_internal(app),
        _ => {}
    }
}

async fn capture_selection_async(app: &AppHandle) -> String {
    let copy_action = app
        .try_state::<AppState>()
        .and_then(|s| s.options.read().ok().map(|o| o.advanced.copy_action))
        .unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || {
        capture_selected_text(copy_action).unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

fn active_translation_params(st: &AppState) -> (i32, i32, i32) {
    match st.options.read() {
        Ok(o) => (
            o.general.active_services.first().copied().unwrap_or(1),
            o.general.language_from,
            o.general.language_to,
        ),
        Err(_) => (1, 1, 17),
    }
}

fn emit_to_main(app: &AppHandle, action: &str) {
    let _ = app.emit(
        "hibi://hotkey",
        serde_json::json!({ "action": action }),
    );
}

async fn handle_hotkey_action(app: &AppHandle, action: &str) {
    match action {
        "main_window" => {
            let (is_own, is_desktop) = is_foreground_desktop_or_own();
            let text = if !is_own && !is_desktop {
                capture_selection_async(app).await
            } else {
                String::new()
            };
            show_main_window(app);
            if !text.is_empty() {
                let _ = app.emit("hibi://main-translate-text", serde_json::json!({ "text": text }));
            }
        }
        "popup_window" => {
            let mut text = capture_selection_async(app).await;
            if text.trim().is_empty() {
                text = get_clipboard_text().unwrap_or_default();
            }
            if !text.trim().is_empty() {
                let (cx, cy) = get_cursor_position();
                open_popup_at(app, &text, cx as f64, cy as f64, false);
            }
        }
        "popup_window_reverse" => {
            let mut text = capture_selection_async(app).await;
            if text.trim().is_empty() {
                text = get_clipboard_text().unwrap_or_default();
            }
            if !text.trim().is_empty() {
                let (cx, cy) = get_cursor_position();
                open_popup_at_with_direction(app, &text, cx as f64, cy as f64, false, true);
            }
        }
        "dictionary" => {
            let text = capture_selection_async(app).await;
            let query = format!("word={}", urlencoding::encode(text.trim()));
            open_window_kind(app, "dictionary", Some(query));
        }
        "history" => open_window_kind(app, "history", None),
        "keyboard" => open_window_kind(app, "keyboard", None),
        "listen_text" => {
            let text = capture_selection_async(app).await;
            if text.trim().is_empty() {
                emit_to_main(app, "listen_text");
                return;
            }
            let state = app.state::<AppState>();
            let (svc, from, _) = active_translation_params(&state);
            let _ = toggle_speak(&state, svc, text.trim(), from, false).await;
        }
        "copy_translation" => {
            let (is_own, is_desktop) = is_foreground_desktop_or_own();
            if !is_own && !is_desktop {
                let text = capture_selection_async(app).await;
                if !text.trim().is_empty() {
                    let state = app.state::<AppState>();
                    let (svc, from, to) = active_translation_params(&state);
                    if let Ok(res) = smart_translate(&state, svc, text, from, to).await {
                        if !res.translation.is_empty() {
                            let _ = set_clipboard_text(&res.translation);
                            return;
                        }
                    }
                }
            }
            emit_to_main(app, "copy_translation");
        }
        "listen_translation" => {
            let (is_own, is_desktop) = is_foreground_desktop_or_own();
            if !is_own && !is_desktop {
                let text = capture_selection_async(app).await;
                if !text.trim().is_empty() {
                    let state = app.state::<AppState>();
                    let (svc, from, to) = active_translation_params(&state);
                    if let Ok(res) = smart_translate(&state, svc, text, from, to).await {
                        if !res.translation.is_empty() {
                            let target_lang = if res.target_language > 1 {
                                res.target_language
                            } else {
                                to
                            };
                            let _ = toggle_speak(&state, svc, &res.translation, target_lang, false)
                                .await;
                            return;
                        }
                    }
                }
            }
            emit_to_main(app, "listen_translation");
        }
        "speech_input" => {
            show_main_window(app);
            let _ = app.emit("hibi://start-speech-input", serde_json::json!({}));
        }
        "replace_selection" => {
            let text = capture_selection_async(app).await;
            if text.trim().is_empty() {
                return;
            }
            show_main_window(app);
            let _ = app.emit(
                "hibi://open-writing-assistant",
                serde_json::json!({
                    "text": text,
                    "fromSystemHotkey": true
                }),
            );
        }
        "convert_text_layout" => {
            let text = capture_selection_async(app).await;
            if text.is_empty() {
                return;
            }
            let state = app.state::<AppState>();
            let (_, from, to) = active_translation_params(&state);
            let from = if from > 1 { from } else { 17 };
            let converted = convert_text_layout(&text, from, to, &state.keyboard_layouts);
            if !converted.is_empty() {
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    replace_selected_text(&converted)
                })
                .await;
            }
        }
        "translate_clipboard" | "translate_clipboard_main" => {
            let clip = get_clipboard_text().unwrap_or_default();
            show_main_window(app);
            if !clip.trim().is_empty() {
                let _ = app.emit("hibi://main-translate-text", serde_json::json!({ "text": clip }));
            }
        }
        "translate_clipboard_popup" => {
            let clip = get_clipboard_text().unwrap_or_default();
            if !clip.trim().is_empty() {
                let (cx, cy) = get_cursor_position();
                open_popup_at(app, &clip, cx as f64, cy as f64, false);
            }
        }
        "dictionary_clipboard" => {
            let clip = get_clipboard_text().unwrap_or_default();
            let query = format!("word={}", urlencoding::encode(clip.trim()));
            open_window_kind(app, "dictionary", Some(query));
        }
        "switch_mouse_mode" => {
            let _ = toggle_mouse_mode_internal(app, None);
        }
        "text_recognition" => launch_screen_capture(app),
        _ => {}
    }
}

async fn handle_mouse_selection(app: &AppHandle, x: i32, y: i32) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let (mouse_on, mode, mask) = match state.options.read() {
        Ok(o) => (
            o.general.mouse_mode_on,
            o.general.mouse_mode,
            o.appearance.popup_icons,
        ),
        Err(_) => return,
    };
    if !mouse_on {
        return;
    }
    let text = capture_selection_async(app).await;
    if text.trim().is_empty() {
        return;
    }
    if mode == 0 {
        if let Some(w) = app.get_webview_window("popup") {
            let _ = w.close();
        }
        let icon_count = 1.0 + (mask & 0x1E).count_ones() as f64;
        spawn_open_dialog_window(
            app.clone(),
            WindowOpenArgs {
                label: "popup-icons".to_string(),
                window_kind: "popup-icons".to_string(),
                title: "Hibi".to_string(),
                width: 72.0 + icon_count * 30.0,
                height: 38.0,
                x: Some(x as f64),
                y: Some(y as f64),
                resizable: Some(false),
                always_on_top: Some(true),
                query: Some(format!("text={}", urlencoding::encode(&text))),
            },
        );
    } else {
        if let Some(w) = app.get_webview_window("popup-icons") {
            let _ = w.close();
        }
        open_popup_at(app, &text, x as f64, y as f64, mode == 2);
    }
}

async fn handle_hook_event(app: AppHandle, event: HookEvent) {
    match event {
        HookEvent::Hotkey(action) => handle_hotkey_action(&app, &action).await,
        HookEvent::MouseSelected { x, y } => handle_mouse_selection(&app, x, y).await,
        HookEvent::HotkeyRecorded {
            code,
            display,
            valid,
            control,
        } => {
            let _ = app.emit(
                "hibi://hotkey-recorded",
                serde_json::json!({
                    "code": code,
                    "display": display,
                    "valid": valid,
                    "control": control,
                }),
            );
        }
    }
}

fn is_loopback_local_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let parsed = match reqwest::Url::parse(trimmed) {
        Ok(u) => u,
        Err(_) => return false,
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    match parsed.host_str() {
        Some(h) => {
            let host = h.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
            host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "0.0.0.0"
        }
        None => false,
    }
}

#[tauri::command]
async fn anki_connect_request(
    url: Option<String>,
    payload: serde_json::Value,
    timeout_ms: Option<u64>,
) -> Result<serde_json::Value, String> {
    let target_url = url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "http://127.0.0.1:8765".to_string());
    if !is_loopback_local_url(&target_url) {
        return Err("AnkiConnect only allows local loopback URLs (127.0.0.1 or localhost).".to_string());
    }
    let timeout = std::time::Duration::from_millis(timeout_ms.unwrap_or(2500).clamp(400, 8000));
    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(&target_url)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Unable to reach AnkiConnect: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("AnkiConnect HTTP {}", resp.status()));
    }
    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Invalid AnkiConnect JSON response: {}", e))
}

#[tauri::command]
async fn fetch_study_media_base64(url: String) -> Result<serde_json::Value, String> {
    let trimmed = url.trim();
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "Invalid media URL.".to_string())?;
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    if parsed.scheme() != "https"
        || (host != "upload.wikimedia.org" && host != "commons.wikimedia.org")
    {
        return Err("Only Wikimedia Commons HTTPS media URLs are permitted.".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(5000))
        .user_agent("HibiTranslator/1.2 (Study Mode)")
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(parsed)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Wikimedia media fetch failed (HTTP {})", resp.status()));
    }
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .unwrap_or("image/jpeg")
        .trim()
        .to_string();
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("Media file exceeds 4 MB limit.".to_string());
    }
    use base64::Engine as _;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(serde_json::json!({
        "dataBase64": encoded,
        "mimeType": mime,
    }))
}

#[tauri::command]
async fn discover_local_ai_runtimes(
    ollama_url: Option<String>,
    lm_studio_url: Option<String>,
    custom_url: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<serde_json::Value, String> {
    let timeout = std::time::Duration::from_millis(timeout_ms.unwrap_or(1200).clamp(400, 3500));
    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())?;

    let ollama_base = ollama_url
        .filter(|s| is_loopback_local_url(s))
        .unwrap_or_else(|| "http://127.0.0.1:11434".to_string())
        .trim_end_matches('/')
        .to_string();
    let lms_base = lm_studio_url
        .filter(|s| is_loopback_local_url(s))
        .unwrap_or_else(|| "http://127.0.0.1:1234/v1".to_string())
        .trim_end_matches('/')
        .to_string();
    let custom_opt = custom_url
        .filter(|s| is_loopback_local_url(s))
        .map(|s| s.trim_end_matches('/').to_string());

    let classify = |id: &str, runtime: &str, base_url: &str, api_format: &str, size_bytes: Option<u64>, quant: Option<String>, family: Option<String>, loaded: bool| -> serde_json::Value {
        let lower = id.to_ascii_lowercase();
        let supports_vision = lower.contains("vl")
            || lower.contains("vision")
            || lower.contains("llava")
            || lower.contains("minicpm-v")
            || lower.contains("internvl")
            || lower.contains("pixtral")
            || lower.contains("moondream")
            || lower.contains("gemma3");
        let is_translation = lower.contains("translategemma")
            || lower.contains("tower")
            || lower.contains("nllb")
            || lower.contains("marian")
            || lower.contains("alma");
        let recommended = if supports_vision && !is_translation { "ocr" } else { "translation" };
        let estimated_vram = size_bytes.map(|b| ((b as f64 / (1024.0 * 1024.0 * 1024.0)) * 1.15 * 10.0).round() / 10.0);
        serde_json::json!({
            "id": id,
            "runtime": runtime,
            "baseUrl": base_url,
            "apiFormat": api_format,
            "sizeBytes": size_bytes,
            "paramBadge": serde_json::Value::Null,
            "quantization": quant,
            "family": family,
            "loadedInVram": loaded,
            "supportsVision": supports_vision,
            "isTranslationSpecialist": is_translation,
            "recommendedCapability": recommended,
            "estimatedVramGb": estimated_vram,
        })
    };

    let mut runtimes: Vec<serde_json::Value> = Vec::new();

    // 1. Probe Ollama
    let t0 = std::time::Instant::now();
    let ollama_entry = match client.get(format!("{}/api/tags", ollama_base)).send().await {
        Ok(resp) if resp.status().is_success() => {
            let latency = t0.elapsed().as_millis() as u64;
            let body: serde_json::Value = resp.json().await.unwrap_or_default();
            let ps_names: std::collections::HashSet<String> = match client.get(format!("{}/api/ps", ollama_base)).send().await {
                Ok(r) if r.status().is_success() => r
                    .json::<serde_json::Value>()
                    .await
                    .ok()
                    .and_then(|v| v.get("models").and_then(|m| m.as_array()).cloned())
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|m| m.get("name").and_then(|n| n.as_str()).map(|s| s.to_ascii_lowercase()))
                    .collect(),
                _ => std::collections::HashSet::new(),
            };
            let version = match client.get(format!("{}/api/version", ollama_base)).send().await {
                Ok(r) if r.status().is_success() => r
                    .json::<serde_json::Value>()
                    .await
                    .ok()
                    .and_then(|v| v.get("version").and_then(|s| s.as_str()).map(ToString::to_string)),
                _ => None,
            };
            let mut models = Vec::new();
            if let Some(arr) = body.get("models").and_then(|m| m.as_array()) {
                for item in arr {
                    let name = item
                        .get("name")
                        .or_else(|| item.get("model"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim();
                    if name.is_empty() {
                        continue;
                    }
                    let size = item.get("size").and_then(|v| v.as_u64());
                    let details = item.get("details");
                    let quant = details.and_then(|d| d.get("quantization_level")).and_then(|v| v.as_str()).map(ToString::to_string);
                    let family = details.and_then(|d| d.get("family")).and_then(|v| v.as_str()).map(ToString::to_string);
                    let loaded = ps_names.contains(&name.to_ascii_lowercase());
                    models.push(classify(name, "ollama", &ollama_base, "ollama", size, quant, family, loaded));
                }
            }
            serde_json::json!({
                "runtime": "ollama",
                "label": "Ollama",
                "baseUrl": ollama_base,
                "apiFormat": "ollama",
                "reachable": true,
                "latencyMs": latency,
                "version": version,
                "models": models,
                "error": serde_json::Value::Null,
            })
        }
        Ok(resp) => serde_json::json!({
            "runtime": "ollama",
            "label": "Ollama",
            "baseUrl": ollama_base,
            "apiFormat": "ollama",
            "reachable": false,
            "latencyMs": t0.elapsed().as_millis() as u64,
            "version": serde_json::Value::Null,
            "models": [],
            "error": format!("HTTP {}", resp.status().as_u16()),
        }),
        Err(e) => serde_json::json!({
            "runtime": "ollama",
            "label": "Ollama",
            "baseUrl": ollama_base,
            "apiFormat": "ollama",
            "reachable": false,
            "latencyMs": serde_json::Value::Null,
            "version": serde_json::Value::Null,
            "models": [],
            "error": e.to_string(),
        }),
    };
    runtimes.push(ollama_entry);

    // 2. Probe OpenAI-compatible local servers (LM Studio + optional custom)
    let mut oai_targets = vec![("lmstudio", "LM Studio", lms_base)];
    if let Some(c) = custom_opt {
        oai_targets.push(("custom", "Local OpenAI Server", c));
    }
    for (rt, label, base) in oai_targets {
        let models_url = if base.ends_with("/v1") {
            format!("{}/models", base)
        } else {
            format!("{}/v1/models", base)
        };
        let t1 = std::time::Instant::now();
        let entry = match client.get(&models_url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let latency = t1.elapsed().as_millis() as u64;
                let body: serde_json::Value = resp.json().await.unwrap_or_default();
                let mut models = Vec::new();
                if let Some(arr) = body.get("data").and_then(|d| d.as_array()) {
                    for item in arr {
                        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
                        if id.is_empty() {
                            continue;
                        }
                        let quant = item.get("quantization").and_then(|v| v.as_str()).map(ToString::to_string);
                        let arch = item.get("arch").and_then(|v| v.as_str()).map(ToString::to_string);
                        let loaded = item.get("state").and_then(|v| v.as_str()).map(|s| s.eq_ignore_ascii_case("loaded")).unwrap_or(false);
                        models.push(classify(id, rt, &base, "openai-chat", None, quant, arch, loaded));
                    }
                }
                serde_json::json!({
                    "runtime": rt,
                    "label": label,
                    "baseUrl": base,
                    "apiFormat": "openai-chat",
                    "reachable": true,
                    "latencyMs": latency,
                    "version": serde_json::Value::Null,
                    "models": models,
                    "error": serde_json::Value::Null,
                })
            }
            Ok(resp) => serde_json::json!({
                "runtime": rt,
                "label": label,
                "baseUrl": base,
                "apiFormat": "openai-chat",
                "reachable": false,
                "latencyMs": t1.elapsed().as_millis() as u64,
                "version": serde_json::Value::Null,
                "models": [],
                "error": format!("HTTP {}", resp.status().as_u16()),
            }),
            Err(e) => serde_json::json!({
                "runtime": rt,
                "label": label,
                "baseUrl": base,
                "apiFormat": "openai-chat",
                "reachable": false,
                "latencyMs": serde_json::Value::Null,
                "version": serde_json::Value::Null,
                "models": [],
                "error": e.to_string(),
            }),
        };
        runtimes.push(entry);
    }

    let total_models: usize = runtimes
        .iter()
        .filter_map(|r| r.get("models").and_then(|m| m.as_array()).map(|a| a.len()))
        .sum();
    let reachable_count: usize = runtimes
        .iter()
        .filter(|r| r.get("reachable").and_then(|v| v.as_bool()).unwrap_or(false))
        .count();

    Ok(serde_json::json!({
        "checkedAt": crate::system_health::iso_now_utc(),
        "runtimes": runtimes,
        "totalModels": total_models,
        "reachableCount": reachable_count,
    }))
}

pub fn run() {
    let raw_launch_args: Vec<String> = std::env::args().collect();
    let launch_cwd = std::env::current_dir()
        .ok()
        .and_then(|p| p.to_str().map(ToString::to_string))
        .unwrap_or_default();
    let force_show = raw_launch_args.iter().any(|a| a == "--startup-show");
    let startup_minimized = raw_launch_args
        .iter()
        .any(|a| a == "/startup-minimized" || a == "--startup-minimized" || a == "--minimized");

    let single_instance_rt = Arc::new(SingleInstanceRuntime::new());
    let mut builder = tauri::Builder::default();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let si_cb_rt = single_instance_rt.clone();
        builder = builder.plugin(tauri_plugin_single_instance::init(move |app, args, cwd| {
            let _ = handle_second_instance_event(
                app,
                &si_cb_rt,
                args,
                cwd,
                "tauri-single-instance",
            );
        }));
    }

    let setup_si_rt = single_instance_rt.clone();
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(single_instance_rt)
        .setup(move |app| {
            let resource_dir = app.path().resource_dir().ok();
            let paths = AppPaths::resolve_with_resource_dir(resource_dir.as_deref())
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;
            let app_state = AppState::initialize(paths)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            app.manage(app_state);

            let state = app.state::<AppState>();
            let (show_on_load, placement_hex, forward_cold_args) = {
                let opts = state.options.read().unwrap();
                let startup_show = match opts.general.main_window_startup_action {
                    0 => true,
                    1 => false,
                    _ => opts.general.main_window_show_on_load,
                };
                (
                    (startup_show || force_show) && !startup_minimized,
                    opts.general.window_main_placement.clone(),
                    opts.general.single_instance_forward_args,
                )
            };

            if forward_cold_args {
                let _ = setup_si_rt.record_cold_start_args(raw_launch_args, launch_cwd);
            }

            app.on_menu_event(|app_handle, event| {
                handle_menu_event(app_handle, event.id().as_ref());
            });

            let _ = setup_tray(app.handle());

            if let Some(main_win) = app.get_webview_window("main") {
                if let Some(rect) = WindowPlacementRect::from_hex(&placement_hex) {
                    if rect.width() >= 340 && rect.height() >= 420 {
                        let _ = main_win.set_size(Size::Physical(PhysicalSize::new(
                            rect.width() as u32,
                            rect.height() as u32,
                        )));
                        let (cx, cy) = clamp_to_virtual_screen(
                            rect.left as f64,
                            rect.top as f64,
                            rect.width() as f64,
                            rect.height() as f64,
                        );
                        let _ = main_win.set_position(Position::Physical(PhysicalPosition::new(
                            cx as i32, cy as i32,
                        )));
                    }
                }
                if show_on_load {
                    let _ = main_win.show();
                    let _ = main_win.set_focus();
                }
            }

            let hook_app = app.handle().clone();
            start_global_hooks(Arc::new(move |ev| {
                let app_clone = hook_app.clone();
                tauri::async_runtime::spawn(async move {
                    handle_hook_event(app_clone, ev).await;
                });
            }));

            let upd_app = app.handle().clone();
            if let Some(st) = app.try_state::<AppState>() {
                let updater_rt = st.updater.clone();
                let health_arc = st.health.clone();
                let opts_arc = st.options.clone();
                spawn_background_updater(
                    upd_app,
                    updater_rt,
                    health_arc,
                    Arc::new(move || {
                        opts_arc
                            .read()
                            .map(|o| (o.update.clone(), o.internet.clone(), o.proxy.clone()))
                            .unwrap_or_default()
                    }),
                );
            }

            spawn_prewarm_pooled_windows(app.handle().clone());

            Ok(())
        })
        .on_window_event(|win, event| {
            let label = win.label();
            let exiting = win
                .app_handle()
                .try_state::<AppState>()
                .map(|s| s.app_exiting.load(Ordering::SeqCst))
                .unwrap_or(false);
            if label == "tray-flyout" {
                match event {
                    WindowEvent::Focused(false) => {
                        if flyout_grace_elapsed() {
                            let _ = win.hide();
                        }
                    }
                    WindowEvent::CloseRequested { api, .. } if !exiting => {
                        api.prevent_close();
                        let _ = win.hide();
                    }
                    _ => {}
                }
            } else if is_pooled_secondary_window(label) {
                match event {
                    WindowEvent::CloseRequested { api, .. } if !exiting => {
                        api.prevent_close();
                        hide_pooled_window(win.app_handle(), label);
                    }
                    WindowEvent::Destroyed => {
                        if label == "options" {
                            set_hook_hotkey_recording(false);
                        } else if label == "screen-capture" {
                            if let Some(st) = win.app_handle().try_state::<AppState>() {
                                if let Ok(mut g) = st.captured_screen.lock() {
                                    *g = None;
                                }
                            }
                        }
                    }
                    _ => {}
                }
            } else if label == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let hide_on_close = win
                        .app_handle()
                        .try_state::<AppState>()
                        .and_then(|s| {
                            s.options
                                .read()
                                .ok()
                                .map(|o| o.general.minimize_to_tray_on_close)
                        })
                        .unwrap_or(true);
                    if hide_on_close && !exiting {
                        api.prevent_close();
                        let _ = win.hide();
                    } else {
                        exit_app_internal(win.app_handle());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap_state,
            save_options,
            set_theme,
            set_locale,
            reset_options_defaults,
            translate_text,
            translate_text_stream,
            cancel_translation_stream,
            dictionary_lookup,
            detect_language,
            listen_tts,
            stop_tts,
            list_native_voices,
            speak_native_voice,
            stop_native_voice,
            get_native_voice_status,
            get_platform_capabilities,
            get_plugin_docs,
            get_plugin_doc,
            search_plugin_docs,
            get_history,
            add_history_item,
            toggle_history_favorite,
            delete_history_item,
            clear_history,
            export_history,
            spellcheck_text,
            spellcheck_available_languages,
            spellcheck_add_word,
            transform_text,
            autocomplete_text,
            capture_virtual_desktop_screenshot,
            get_captured_screen,
            get_captured_screen_meta,
            get_captured_screen_bytes,
            capture_screen_region_fast,
            capture_continuous_ocr_frame,
            get_continuous_ocr_region,
            update_continuous_ocr_region,
            set_continuous_ocr_click_through,
            open_continuous_ocr_overlay,
            ocr_capture_region,
            screen_capture_translate,
            screen_capture_open_workspace,
            get_ocr_workspace_payload,
            ocr_recognize_image_structured,
            screen_capture_copy_image,
            screen_capture_save_image,
            screen_capture_edit_image,
            check_updates,
            get_update_status,
            dismiss_update_install_error,
            reveal_update_artifact_cmd,
            get_release_changelog,
            download_update,
            cancel_update_download,
            install_update,
            mark_whats_new_seen,
            render_xdxf,
            convert_keyboard_layout,
            type_virtual_text,
            format_hotkey,
            set_hotkey_recording,
            get_clipboard,
            set_clipboard,
            capture_selection,
            replace_selection,
            toggle_mouse_mode,
            get_cursor_pos,
            inspect_window_at_cursor,
            inspect_foreground_window,
            open_dialog_window,
            close_window,
            reveal_window,
            resize_popup_smart,
            resize_popup_icons_smart,
            open_popup_at_cursor,
            set_window_topmost,
            save_window_placement,
            get_window_query,
            open_screen_capture,
            exit_app,
            open_external_url,
            recognize_speech,
            recognize_speech_audio,
            ocr_recognize_image,
            test_ai_service,
            fetch_ai_models,
            toggle_tray_flyout,
            hide_tray_flyout,
            set_tray_flyout_height,
            sync_tray_menu_labels,
            show_main_window_cmd,
            save_hibi_theme,
            get_single_instance_status,
            consume_pending_single_instance,
            dispatch_single_instance_args,
            clear_single_instance_history,
            get_system_health,
            run_health_checks,
            reset_health_circuits,
            probe_google_free_health,
            ocr_google_lens_structured,
            translate_deepl_free,
            test_libretranslate_connection,
            search_wikimedia_commons,
            get_pdf_unicode_font,
            get_plugin_registry,
            validate_plugin_package,
            list_i18n_locales,
            save_i18n_locale_override,
            delete_i18n_locale_override,
            discover_local_ai_runtimes,
            anki_connect_request,
            fetch_study_media_base64,
            translation_cache_load,
            translation_cache_flush_delta,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Hibi")
        .run(|_app, event| {
            if let RunEvent::ExitRequested { api, code, .. } = event {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::resolve_assets_dir;

    #[test]
    fn initializes_full_app_state_from_sandbox() {
        let assets = resolve_assets_dir();
        let sandbox = assets
            .parent()
            .unwrap()
            .join(".sandbox")
            .join("appdata")
            .join("Hibi");
        let paths = AppPaths::for_testing(sandbox, assets).expect("sandbox paths");
        let st = AppState::initialize(paths).expect("AppState init");
        assert_eq!(st.service_metas.len(), 21);
        assert_eq!(st.languages.len(), 76);
        assert_eq!(st.keyboard_layouts.len(), 29);
        assert_eq!(st.history_plugins.len(), 4);
        assert!(!st.license_text.is_empty());
    }

    #[tokio::test]
    async fn live_google_translate_and_wikipedia_dictionary() {
        let assets = resolve_assets_dir();
        let sandbox = assets
            .parent()
            .unwrap()
            .join(".sandbox")
            .join("appdata")
            .join("Hibi");
        let paths = AppPaths::for_testing(sandbox, assets).expect("sandbox paths");
        let st = AppState::initialize(paths).expect("AppState init");
        let opts = st.options.read().unwrap().clone();

        let preferred_domain = if opts.advanced.preferred_domain.trim().is_empty() {
            "com".to_string()
        } else {
            opts.advanced.preferred_domain.clone()
        };
        if let Ok(probe) = system_health::probe_google_free_action(
            &st.health,
            "probe",
            &preferred_domain,
            0,
            &opts.internet,
            &opts.proxy,
        )
        .await
        {
            let status = probe.google_free.status.as_str();
            if status != "healthy" && status != "degraded" {
                eprintln!(
                    "SKIP: Google Free unavailable on this host (status={status}); \
                     live test requires access to the public endpoint."
                );
                return;
            }
        }

        let g_meta = st.service_metas.iter().find(|m| m.id == 1).unwrap();
        let g_desc = st
            .services
            .iter()
            .find(|d| d.folder_name == g_meta.folder_name)
            .unwrap();
        let tr = match run_service_translation(
            &st.paths.assets_dir,
            g_desc,
            g_meta,
            &opts,
            &st.token_manager,
            &st.health,
            "Hello world",
            17,
            44,
            CAP_TRANSLATE,
            "pt-BR",
        )
        .await
        {
            Ok(tr) => tr,
            Err(err) => {
                let reason = err.to_string();
                if reason.contains("429") || reason.contains("rate limit") {
                    eprintln!(
                        "SKIP: Google Free rate-limited this host during the live test; \
                         live test requires non-rate-limited access to the public endpoint."
                    );
                    return;
                }
                panic!("Google translate live request: {reason}");
            }
        };
        assert!(
            tr.translation.to_lowercase().contains("olá"),
            "unexpected Google translation: {}",
            tr.translation
        );

        let w_meta = st.service_metas.iter().find(|m| m.id == 14).unwrap();
        let w_desc = st
            .services
            .iter()
            .find(|d| d.folder_name == w_meta.folder_name)
            .unwrap();
        let dict = run_service_translation(
            &st.paths.assets_dir,
            w_desc,
            w_meta,
            &opts,
            &st.token_manager,
            &st.health,
            "Rust",
            17,
            17,
            CAP_DICTIONARY,
            "en-US",
        )
        .await
        .expect("Wikipedia live request");
        assert!(
            dict.service_link.contains("wikipedia.org/"),
            "Wikipedia link unexpected: {}",
            dict.service_link
        );

        if let Some(wr_meta) = st.service_metas.iter().find(|m| m.id == 19) {
            let wr_desc = st
                .services
                .iter()
                .find(|d| d.folder_name == wr_meta.folder_name)
                .unwrap();
            let wr = run_service_translation(
                &st.paths.assets_dir,
                wr_desc,
                wr_meta,
                &opts,
                &st.token_manager,
                &st.health,
                "hello",
                17,
                50,
                CAP_DICTIONARY,
                "en-US",
            )
            .await
            .expect("WordReference live request");
            assert!(
                !wr.service_link.is_empty(),
                "WordReference returned empty link"
            );
        }
    }

    #[test]
    fn export_verification_bootstrap_payloads() {
        let assets = resolve_assets_dir();
        let root = assets.parent().unwrap();
        let sandbox = root.join(".sandbox").join("appdata").join("Hibi");
        let verify_dir = root.join(".sandbox").join("verify_appdata");
        fs::create_dir_all(&verify_dir).expect("create verify_appdata dir");

        let paths = AppPaths::for_testing(sandbox, assets).expect("sandbox paths");
        let st = AppState::initialize(paths).expect("AppState init");
        let base_opts = st.options.read().unwrap().clone();
        let history = st.history.read().unwrap().clone();
        let locale = load_locale(&st.paths.assets_dir, "English").expect("load English locale");

        let write_payload = |filename: &str, theme_name: &str, back_tr: bool| {
            let mut opts = base_opts.clone();
            opts.appearance.theme_name = theme_name.to_string();
            opts.appearance.enable_window_style = true;
            opts.general.back_translation = back_tr;
            opts.general.locale_folder_name = "English".to_string();
            opts.general.main_window_show_on_load = true;
            let theme = active_theme_for_options(&st.paths, &opts);
            let payload = BootstrapPayload {
                options: opts,
                theme,
                available_themes: st.available_themes.clone(),
                locale: locale.clone(),
                available_locales: st.available_locales.clone(),
                languages: st.languages.clone(),
                keyboard_layouts: st.keyboard_layouts.clone(),
                ocr_languages: st.ocr_languages.clone(),
                ui_icons: st.ui_icons.clone(),
                services: st.service_metas.clone(),
                history_plugins: st.history_plugins.clone(),
                license_text: st.license_text.clone(),
                data_dir: st.paths.data_dir.to_string_lossy().to_string(),
                secret_storage: st
                    .secret_storage
                    .read()
                    .map(|g| g.clone())
                    .unwrap_or_default(),
            };
            let bundle = serde_json::json!({
                "bootstrap": payload,
                "history": history,
            });
            let out_path = verify_dir.join(filename);
            fs::write(&out_path, serde_json::to_string_pretty(&bundle).unwrap())
                .expect("write verification bootstrap payload");
            assert!(out_path.exists());
        };

        write_payload("bootstrap_flat_dark.json", "Flat Dark", false);
        write_payload("bootstrap_holo_light_backtr.json", "Holo Light", true);
    }

    #[test]
    fn smart_popup_position_flips_above_near_taskbar_and_clamps_corners() {
        let work = (0, 0, 1920, 1032);
        let (x, y, w, h) = compute_smart_popup_position(620.0, 900.0, 440.0, 270.0, work, 1.0, false);
        assert_eq!(y, 900.0 - 24.0 - 270.0);
        assert!(y >= 12.0 && y + h <= 1032.0 - 12.0);
        assert!(x >= 12.0 && x + w <= 1920.0 - 12.0);

        let (rx, ry, rw, rh) =
            compute_smart_popup_position(1890.0, 1010.0, 440.0, 270.0, work, 1.0, false);
        assert!(rx >= 12.0 && rx + rw <= 1920.0 - 12.0);
        assert!(ry >= 12.0 && ry + rh <= 1032.0 - 12.0);

        let (ix, iy, iw, ih) =
            compute_smart_popup_position(400.0, 18.0, 200.0, 38.0, work, 1.0, true);
        assert!(ix >= 12.0 && ix + iw <= 1920.0 - 12.0);
        assert!(iy >= 18.0 + 14.0 && iy + ih <= 1032.0 - 12.0);
    }

    #[test]
    fn theme_bg_color_matches_active_surface_and_custom_hex() {
        let light = HibiThemeConfig {
            surface: "light".to_string(),
            ..HibiThemeConfig::default()
        };
        assert_eq!(theme_bg_color(&light), Color(250, 248, 252, 255));

        let oled = HibiThemeConfig {
            surface: "oled".to_string(),
            ..HibiThemeConfig::default()
        };
        assert_eq!(theme_bg_color(&oled), Color(0, 0, 0, 255));

        let custom = HibiThemeConfig {
            custom_bg_hex: "#123456".to_string(),
            ..HibiThemeConfig::default()
        };
        assert_eq!(theme_bg_color(&custom), Color(0x12, 0x34, 0x56, 255));
    }
}
