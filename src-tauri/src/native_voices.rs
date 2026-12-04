//! Native OS voice discovery & text-to-speech synthesis in Rust.
//!
//! - **Windows**: Direct in-process SAPI 5 COM (`ISpObjectTokenCategory`, `ISpObjectToken`,
//!   `ISpDataKey`, `ISpVoice`) enumerating both Windows 10/11 **OneCore**
//!   (`SOFTWARE\Microsoft\Speech_OneCore\Voices`) and classic **SAPI 5 Desktop**
//!   (`SOFTWARE\Microsoft\Speech\Voices`) tokens with zero PowerShell subprocesses,
//!   plus a dedicated STA COM worker thread for real asynchronous playback and instant cancel.
//! - **macOS**: Native `say -v ?` discovery and managed `say` playback process.
//! - **Linux**: Native `espeak-ng --voices` / `espeak --voices` discovery and managed playback.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

const CACHE_TTL: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeVoiceDescriptorDto {
    pub id: String,
    pub name: String,
    pub locale: String,
    pub language: String,
    pub region: Option<String>,
    pub gender: String,
    pub local_service: bool,
    pub is_default: bool,
    pub origin: String,
    pub quality: String,
    pub provider_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vendor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub age: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeVoicesDiscoveryResponse {
    pub platform: String,
    pub engine: String,
    pub backend: String,
    pub native_discovered: bool,
    pub one_core_count: usize,
    pub sapi5_count: usize,
    pub elapsed_ms: u64,
    pub voices: Vec<NativeVoiceDescriptorDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeVoiceSpeakRequest {
    pub text: String,
    #[serde(default)]
    pub voice_id: Option<String>,
    #[serde(default)]
    pub lang_code: Option<String>,
    #[serde(default)]
    pub rate: Option<f64>,
    #[serde(default)]
    pub pitch: Option<f64>,
    #[serde(default)]
    pub volume: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeVoiceSpeakResult {
    pub spoken: bool,
    pub voice_id: Option<String>,
    pub voice_name: Option<String>,
    pub engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeVoiceStatus {
    pub is_speaking: bool,
    pub active_voice_id: Option<String>,
    pub backend: String,
    pub cached_count: usize,
}

/* =========================================================================
 * PURE CROSS-PLATFORM NORMALIZATION, LCID MAPPING & SAPI PARAMETER MATH
 * ========================================================================= */

/// Normalizes any locale tag (`pt_br`, `EN_us`, `zh_hans_cn`, `ja`) to canonical BCP-47.
pub fn normalize_bcp47_locale(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .replace('_', "-")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    if cleaned.is_empty() {
        return "en-US".to_string();
    }

    let mut out = Vec::new();
    for (idx, part) in cleaned.split('-').filter(|p| !p.is_empty()).enumerate() {
        if idx == 0 {
            out.push(part.to_ascii_lowercase());
        } else if part.len() == 4 {
            let mut chars = part.chars();
            if let Some(first) = chars.next() {
                let mut s = String::with_capacity(4);
                s.push(first.to_ascii_uppercase());
                s.push_str(&chars.as_str().to_ascii_lowercase());
                out.push(s);
            }
        } else if part.len() == 2 || (part.len() == 3 && part.bytes().all(|b| b.is_ascii_digit())) {
            out.push(part.to_ascii_uppercase());
        } else {
            out.push(part.to_ascii_lowercase());
        }
    }

    if out.is_empty() {
        "en-US".to_string()
    } else {
        out.join("-")
    }
}

pub fn extract_base_language(locale: &str) -> String {
    normalize_bcp47_locale(locale)
        .split('-')
        .next()
        .unwrap_or("en")
        .to_ascii_lowercase()
}

pub fn extract_region_subtag(locale: &str) -> Option<String> {
    let norm = normalize_bcp47_locale(locale);
    for part in norm.split('-').skip(1) {
        let is_alpha2 = part.len() == 2 && part.bytes().all(|b| b.is_ascii_uppercase());
        let is_num3 = part.len() == 3 && part.bytes().all(|b| b.is_ascii_digit());
        if is_alpha2 || is_num3 {
            return Some(part.to_string());
        }
    }
    None
}

/// Static fallback mapping of common Windows SAPI hex LCIDs to BCP-47 tags.
/// On Windows, `LCIDToLocaleName` (kernel32) is queried first; this table serves
/// both as fallback and for deterministic cross-platform unit testing.
pub fn static_lcid_to_bcp47(lcid: u32) -> Option<&'static str> {
    match lcid {
        0x0401 => Some("ar-SA"),
        0x0C01 => Some("ar-EG"),
        0x0402 => Some("bg-BG"),
        0x0403 => Some("ca-ES"),
        0x0404 => Some("zh-TW"),
        0x0804 => Some("zh-CN"),
        0x0C04 => Some("zh-HK"),
        0x1004 => Some("zh-SG"),
        0x0405 => Some("cs-CZ"),
        0x0406 => Some("da-DK"),
        0x0407 => Some("de-DE"),
        0x0807 => Some("de-CH"),
        0x0C07 => Some("de-AT"),
        0x0408 => Some("el-GR"),
        0x0409 => Some("en-US"),
        0x0809 => Some("en-GB"),
        0x0C09 => Some("en-AU"),
        0x1009 => Some("en-CA"),
        0x1409 => Some("en-NZ"),
        0x1809 => Some("en-IE"),
        0x4009 => Some("en-IN"),
        0x040A | 0x0C0A => Some("es-ES"),
        0x080A => Some("es-MX"),
        0x2C0A => Some("es-AR"),
        0x240A => Some("es-CO"),
        0x340A => Some("es-CL"),
        0x540A => Some("es-US"),
        0x040B => Some("fi-FI"),
        0x040C => Some("fr-FR"),
        0x080C => Some("fr-BE"),
        0x0C0C => Some("fr-CA"),
        0x100C => Some("fr-CH"),
        0x040D => Some("he-IL"),
        0x040E => Some("hu-HU"),
        0x0410 => Some("it-IT"),
        0x0411 => Some("ja-JP"),
        0x0412 => Some("ko-KR"),
        0x0413 => Some("nl-NL"),
        0x0813 => Some("nl-BE"),
        0x0414 => Some("nb-NO"),
        0x0415 => Some("pl-PL"),
        0x0416 => Some("pt-BR"),
        0x0816 => Some("pt-PT"),
        0x0418 => Some("ro-RO"),
        0x0419 => Some("ru-RU"),
        0x041A => Some("hr-HR"),
        0x041B => Some("sk-SK"),
        0x041D => Some("sv-SE"),
        0x041E => Some("th-TH"),
        0x041F => Some("tr-TR"),
        0x0421 => Some("id-ID"),
        0x0422 => Some("uk-UA"),
        0x0424 => Some("sl-SI"),
        0x0426 => Some("lv-LV"),
        0x0427 => Some("lt-LT"),
        0x0429 => Some("fa-IR"),
        0x042A => Some("vi-VN"),
        0x0439 => Some("hi-IN"),
        0x043E => Some("ms-MY"),
        _ => None,
    }
}

/// Parses a SAPI `Attributes\Language` string (e.g. `"416"`, `"0409"`, `"416;409"`) into the
/// primary numeric Windows LCID.
pub fn parse_sapi_language_attr(attr: &str) -> Option<u32> {
    for part in attr.split([';', ',', ' ']) {
        let trimmed = part.trim().trim_start_matches("0x").trim_start_matches("0X");
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = u32::from_str_radix(trimmed, 16) {
            if val > 0 {
                return Some(val);
            }
        }
    }
    None
}

/// Maps speech rate multiplier (`0.5..=2.0`, default `1.0`) to SAPI `ISpVoice::SetRate` (`-10..=10`).
pub fn rate_to_sapi_rate(rate: f64) -> i32 {
    let clamped = if rate.is_finite() {
        rate.clamp(0.5, 2.0)
    } else {
        1.0
    };
    let mapped = (clamped.ln() / 2.0_f64.ln()) * 10.0;
    mapped.round().clamp(-10.0, 10.0) as i32
}

/// Maps speech pitch multiplier (`0.5..=2.0`, default `1.0`) to SAPI XML `<pitch absmiddle="-10..=10">`.
pub fn pitch_to_sapi_pitch(pitch: f64) -> i32 {
    let clamped = if pitch.is_finite() {
        pitch.clamp(0.5, 2.0)
    } else {
        1.0
    };
    let mapped = (clamped.ln() / 2.0_f64.ln()) * 10.0;
    mapped.round().clamp(-10.0, 10.0) as i32
}

/// Maps normalized output volume (`0.0..=1.0`, default `1.0`) to SAPI `ISpVoice::SetVolume` (`0..=100`).
pub fn volume_to_sapi_volume(volume: f64) -> u16 {
    let clamped = if volume.is_finite() {
        volume.clamp(0.0, 1.0)
    } else {
        1.0
    };
    (clamped * 100.0).round().clamp(0.0, 100.0) as u16
}

/// Escapes XML special characters before embedding user text into SAPI XML `<pitch>` tags.
pub fn escape_sapi_xml(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\0' => {}
            _ => out.push(ch),
        }
    }
    out
}

/// Formats text + optional SAPI pitch override into `(payload, use_sapi_xml)`.
pub fn build_sapi_speak_payload(text: &str, pitch: f64) -> (String, bool) {
    let sapi_pitch = pitch_to_sapi_pitch(pitch);
    if sapi_pitch == 0 {
        (text.replace('\0', ""), false)
    } else {
        (
            format!("<pitch absmiddle=\"{sapi_pitch}\">{}</pitch>", escape_sapi_xml(text)),
            true,
        )
    }
}

pub fn normalize_gender(explicit: Option<&str>, name: &str, id: &str) -> String {
    if let Some(raw) = explicit {
        let lower = raw.trim().to_ascii_lowercase();
        match lower.as_str() {
            "female" | "f" | "feminina" | "woman" => return "female".to_string(),
            "male" | "m" | "masculina" | "man" => return "male".to_string(),
            "neutral" | "neutra" | "n" => return "neutral".to_string(),
            _ => {}
        }
    }

    let combined = format!("{name} {id}").to_ascii_lowercase();
    const FEMALE_HINTS: &[&str] = &[
        "maria", "francisca", "thalita", "raquel", "luciana", "helena", "sabina", "aria",
        "jenny", "sonia", "zira", "hazel", "susan", "catherine", "samantha", "hortense",
        "julie", "denise", "hedda", "katja", "elsa", "isabella", "haruka", "ayumi", "sayaka",
        "nanami", "kyoko", "heami", "sunhi", "huihui", "yaoyao", "xiaoxiao", "irina",
        "paulina", "zofia", "kalpana", "heera", "female", "+f",
    ];
    const MALE_HINTS: &[&str] = &[
        "daniel", "antonio", "duarte", "david", "mark", "george", "james", "richard", "sean",
        "andrew", "guy", "pablo", "raul", "alvaro", "jorge", "paul", "henri", "stefan",
        "conrad", "cosimo", "ichiro", "keita", "injoon", "kangkang", "yunxi", "pavel",
        "dmitry", "adam", "male", "+m",
    ];

    for hint in FEMALE_HINTS {
        if combined.contains(hint) {
            return "female".to_string();
        }
    }
    for hint in MALE_HINTS {
        if combined.contains(hint) {
            return "male".to_string();
        }
    }
    "unknown".to_string()
}

pub fn infer_quality(name: &str, id: &str, category: Option<&str>) -> String {
    let combined = format!("{name} {id}").to_ascii_lowercase();
    if combined.contains("neural")
        || combined.contains("natural")
        || combined.contains("premium")
        || combined.contains("siri")
    {
        return "neural".to_string();
    }
    if category == Some("onecore")
        || combined.contains("onecore")
        || combined.contains("enhanced")
        || combined.contains("hd")
    {
        return "enhanced".to_string();
    }
    "standard".to_string()
}

fn quality_rank(q: &str) -> u8 {
    match q {
        "neural" => 3,
        "enhanced" => 2,
        _ => 1,
    }
}

/// Deduplicates voices preferring earlier entries (e.g. OneCore before legacy Desktop duplicates)
/// and sorts deterministically by default flag, locale, quality tier, and display name.
pub fn dedupe_and_sort_voices(voices: Vec<NativeVoiceDescriptorDto>) -> Vec<NativeVoiceDescriptorDto> {
    let mut seen_ids = HashSet::new();
    let mut seen_name_locale = HashSet::new();
    let mut unique = Vec::with_capacity(voices.len());

    for voice in voices {
        let id_key = voice.id.trim().to_ascii_lowercase();
        let name_locale_key = format!(
            "{}::{}",
            voice.name.trim().to_ascii_lowercase(),
            voice.locale.to_ascii_lowercase()
        );
        if id_key.is_empty() || seen_ids.contains(&id_key) || seen_name_locale.contains(&name_locale_key) {
            continue;
        }
        seen_ids.insert(id_key);
        seen_name_locale.insert(name_locale_key);
        unique.push(voice);
    }

    unique.sort_by(|a, b| {
        b.is_default
            .cmp(&a.is_default)
            .then_with(|| a.locale.cmp(&b.locale))
            .then_with(|| quality_rank(&b.quality).cmp(&quality_rank(&a.quality)))
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });

    unique
}

/// Matches a requested `voice_id` or `lang_code` against discovered voice descriptors.
pub fn select_matching_voice<'a>(
    voices: &'a [NativeVoiceDescriptorDto],
    voice_id: Option<&str>,
    lang_code: Option<&str>,
) -> Option<&'a NativeVoiceDescriptorDto> {
    if voices.is_empty() {
        return None;
    }
    if let Some(vid) = voice_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(exact) = voices.iter().find(|v| v.id.eq_ignore_ascii_case(vid)) {
            return Some(exact);
        }
        let suffix = vid.rsplit('\\').next().unwrap_or(vid);
        if let Some(by_suffix) = voices.iter().find(|v| {
            v.id.rsplit('\\')
                .next()
                .map(|s| s.eq_ignore_ascii_case(suffix))
                .unwrap_or(false)
                || v.name.eq_ignore_ascii_case(vid)
        }) {
            return Some(by_suffix);
        }
    }

    if let Some(lang) = lang_code
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
    {
        let norm = normalize_bcp47_locale(lang);
        let base = extract_base_language(&norm);
        if let Some(exact) = voices
            .iter()
            .find(|v| v.locale.eq_ignore_ascii_case(&norm))
        {
            return Some(exact);
        }
        if let Some(same_base) = voices
            .iter()
            .find(|v| v.language.eq_ignore_ascii_case(&base))
        {
            return Some(same_base);
        }
    }

    voices.iter().find(|v| v.is_default).or_else(|| voices.first())
}

/* =========================================================================
 * WINDOWS: DIRECT SAPI 5 + ONECORE COM DISCOVERY & STA PLAYBACK ENGINE
 * ========================================================================= */
#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use std::ptr;
    use windows_sys::core::{GUID, HRESULT, PCWSTR, PWSTR};
    use windows_sys::Win32::Foundation::{S_FALSE, S_OK};
    use windows_sys::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };

    // Official Microsoft SAPI 5.4 CLSIDs & IIDs (sapi.h)
    const CLSID_SP_VOICE: GUID = GUID::from_u128(0x96749377_3391_11D2_9EE3_00C04F797396);
    const IID_ISP_VOICE: GUID = GUID::from_u128(0x6C44DF74_72B9_4992_A1EC_EF996E0422D4);
    const CLSID_SP_OBJECT_TOKEN_CATEGORY: GUID =
        GUID::from_u128(0xA910187F_0C7A_45AC_92CC_59EDAFB77B53);
    const IID_ISP_OBJECT_TOKEN_CATEGORY: GUID =
        GUID::from_u128(0x2D3D3845_39AF_4850_BBF9_40B49780011D);

    const SPCAT_VOICES_ONECORE: &str =
        r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech_OneCore\Voices";
    const SPCAT_VOICES_SAPI5: &str = r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech\Voices";

    const SPF_ASYNC: u32 = 1 << 0;
    const SPF_PURGEBEFORESPEAK: u32 = 1 << 1;
    const SPF_IS_XML: u32 = 1 << 3;
    const SPF_IS_NOT_XML: u32 = 1 << 4;
    const SPF_PARSE_SAPI: u32 = 1 << 7;

    const CLSCTX_INPROC_OR_LOCAL: u32 = CLSCTX_INPROC_SERVER | 0x4;

    #[link(name = "kernel32")]
    extern "system" {
        fn LCIDToLocaleName(locale: u32, lpname: PWSTR, cchname: i32, dwflags: u32) -> i32;
    }

    #[repr(C)]
    struct IUnknownVtbl {
        query_interface:
            unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
        add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
    }

    #[repr(C)]
    struct ISpDataKeyVtbl {
        base: IUnknownVtbl,
        set_data: unsafe extern "system" fn(*mut c_void, PCWSTR, u32, *const u8) -> HRESULT,
        get_data: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut u32, *mut u8) -> HRESULT,
        set_string_value: unsafe extern "system" fn(*mut c_void, PCWSTR, PCWSTR) -> HRESULT,
        get_string_value: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut PWSTR) -> HRESULT,
        set_dword: unsafe extern "system" fn(*mut c_void, PCWSTR, u32) -> HRESULT,
        get_dword: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut u32) -> HRESULT,
        open_key: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut *mut c_void) -> HRESULT,
        create_key: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut *mut c_void) -> HRESULT,
        delete_key: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
        delete_value: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
        enum_keys: unsafe extern "system" fn(*mut c_void, u32, *mut PWSTR) -> HRESULT,
        enum_values: unsafe extern "system" fn(*mut c_void, u32, *mut PWSTR) -> HRESULT,
    }

    #[repr(C)]
    struct ISpObjectTokenCategoryVtbl {
        base: ISpDataKeyVtbl,
        set_id: unsafe extern "system" fn(*mut c_void, PCWSTR, i32) -> HRESULT,
        get_id: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
        get_data_key: unsafe extern "system" fn(*mut c_void, i32, *mut *mut c_void) -> HRESULT,
        enum_tokens:
            unsafe extern "system" fn(*mut c_void, PCWSTR, PCWSTR, *mut *mut c_void) -> HRESULT,
        set_default_token_id: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
        get_default_token_id: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
    }

    #[repr(C)]
    struct ISpObjectTokenVtbl {
        base: ISpDataKeyVtbl,
        set_id: unsafe extern "system" fn(*mut c_void, PCWSTR, PCWSTR, i32) -> HRESULT,
        get_id: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
        get_category: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
        create_instance: unsafe extern "system" fn(
            *mut c_void,
            *mut c_void,
            u32,
            *const GUID,
            *mut *mut c_void,
        ) -> HRESULT,
        get_storage_file_name: unsafe extern "system" fn(
            *mut c_void,
            *const GUID,
            PCWSTR,
            PCWSTR,
            u32,
            *mut PWSTR,
        ) -> HRESULT,
        remove_storage_file_name:
            unsafe extern "system" fn(*mut c_void, *const GUID, PCWSTR, i32) -> HRESULT,
        remove: unsafe extern "system" fn(*mut c_void, *const GUID) -> HRESULT,
        is_ui_supported: unsafe extern "system" fn(
            *mut c_void,
            PCWSTR,
            *mut c_void,
            u32,
            *mut c_void,
            *mut i32,
        ) -> HRESULT,
        display_ui: unsafe extern "system" fn(
            *mut c_void,
            isize,
            PCWSTR,
            PCWSTR,
            *mut c_void,
            u32,
            *mut c_void,
        ) -> HRESULT,
        matches_attributes: unsafe extern "system" fn(*mut c_void, PCWSTR, *mut i32) -> HRESULT,
    }

    #[repr(C)]
    struct IEnumSpObjectTokensVtbl {
        base: IUnknownVtbl,
        next: unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void, *mut u32) -> HRESULT,
        skip: unsafe extern "system" fn(*mut c_void, u32) -> HRESULT,
        reset: unsafe extern "system" fn(*mut c_void) -> HRESULT,
        clone: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
        item: unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> HRESULT,
        get_count: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
    }

    #[repr(C)]
    struct ISpNotifySourceVtbl {
        base: IUnknownVtbl,
        set_notify_sink: unsafe extern "system" fn(*mut c_void, *mut c_void) -> HRESULT,
        set_notify_window_message:
            unsafe extern "system" fn(*mut c_void, isize, u32, usize, isize) -> HRESULT,
        set_notify_callback_function:
            unsafe extern "system" fn(*mut c_void, *mut c_void, usize, isize) -> HRESULT,
        set_notify_callback_interface:
            unsafe extern "system" fn(*mut c_void, *mut c_void, usize, isize) -> HRESULT,
        set_notify_win32_event: unsafe extern "system" fn(*mut c_void) -> HRESULT,
        wait_for_notify_event: unsafe extern "system" fn(*mut c_void, u32) -> HRESULT,
        get_notify_event_handle: unsafe extern "system" fn(*mut c_void) -> *mut c_void,
    }

    #[repr(C)]
    struct ISpEventSourceVtbl {
        base: ISpNotifySourceVtbl,
        set_interest: unsafe extern "system" fn(*mut c_void, u64, u64) -> HRESULT,
        get_events:
            unsafe extern "system" fn(*mut c_void, u32, *mut c_void, *mut u32) -> HRESULT,
        get_info: unsafe extern "system" fn(*mut c_void, *mut c_void) -> HRESULT,
    }

    #[repr(C)]
    struct ISpVoiceVtbl {
        base: ISpEventSourceVtbl,
        set_output: unsafe extern "system" fn(*mut c_void, *mut c_void, i32) -> HRESULT,
        get_output_object_token: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
        get_output_stream: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
        pause: unsafe extern "system" fn(*mut c_void) -> HRESULT,
        resume: unsafe extern "system" fn(*mut c_void) -> HRESULT,
        set_voice: unsafe extern "system" fn(*mut c_void, *mut c_void) -> HRESULT,
        get_voice: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
        speak: unsafe extern "system" fn(*mut c_void, PCWSTR, u32, *mut u32) -> HRESULT,
        speak_stream: unsafe extern "system" fn(*mut c_void, *mut c_void, u32, *mut u32) -> HRESULT,
        get_status: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut PWSTR) -> HRESULT,
        skip: unsafe extern "system" fn(*mut c_void, PCWSTR, i32, *mut i32) -> HRESULT,
        set_priority: unsafe extern "system" fn(*mut c_void, i32) -> HRESULT,
        get_priority: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
        set_alert_boundary: unsafe extern "system" fn(*mut c_void, i32) -> HRESULT,
        get_alert_boundary: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
        set_rate: unsafe extern "system" fn(*mut c_void, i32) -> HRESULT,
        get_rate: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
        set_volume: unsafe extern "system" fn(*mut c_void, u16) -> HRESULT,
        get_volume: unsafe extern "system" fn(*mut c_void, *mut u16) -> HRESULT,
        wait_until_done: unsafe extern "system" fn(*mut c_void, u32) -> HRESULT,
        set_sync_speak_timeout: unsafe extern "system" fn(*mut c_void, u32) -> HRESULT,
        get_sync_speak_timeout: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
        speak_complete_event: unsafe extern "system" fn(*mut c_void) -> *mut c_void,
        is_ui_supported: unsafe extern "system" fn(
            *mut c_void,
            PCWSTR,
            *mut c_void,
            u32,
            *mut c_void,
            *mut i32,
        ) -> HRESULT,
        display_ui: unsafe extern "system" fn(
            *mut c_void,
            isize,
            PCWSTR,
            PCWSTR,
            *mut c_void,
            u32,
            *mut c_void,
        ) -> HRESULT,
    }

    struct ComGuard(bool);
    impl ComGuard {
        fn init() -> Self {
            let hr = unsafe { CoInitializeEx(ptr::null(), COINIT_APARTMENTTHREADED as u32) };
            Self(hr == S_OK || hr == S_FALSE)
        }
    }
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct ComPtr(*mut c_void);
    impl Drop for ComPtr {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let vtbl = *(self.0 as *const *const IUnknownVtbl);
                    ((*vtbl).release)(self.0);
                }
            }
        }
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn pwstr_to_string_and_free(p: PWSTR) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        while *p.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(p, len);
        let out = String::from_utf16_lossy(slice);
        CoTaskMemFree(p as *const c_void);
        out
    }

    fn lcid_to_locale_name(lcid: u32) -> String {
        let mut buf = [0u16; 85];
        let written = unsafe { LCIDToLocaleName(lcid, buf.as_mut_ptr(), buf.len() as i32, 0) };
        if written > 1 {
            let raw = String::from_utf16_lossy(&buf[..(written as usize - 1)]);
            if !raw.trim().is_empty() {
                return normalize_bcp47_locale(&raw);
            }
        }
        if let Some(mapped) = static_lcid_to_bcp47(lcid) {
            return mapped.to_string();
        }
        "en-US".to_string()
    }

    unsafe fn read_data_key_string(key: *mut c_void, value_name: Option<&str>) -> Option<String> {
        if key.is_null() {
            return None;
        }
        let vtbl = *(key as *const *const ISpDataKeyVtbl);
        let wide_opt = value_name.map(to_wide_null);
        let name_ptr = wide_opt
            .as_ref()
            .map(|w| w.as_ptr())
            .unwrap_or(ptr::null());
        let mut out_ptr: PWSTR = ptr::null_mut();
        let hr = ((*vtbl).get_string_value)(key, name_ptr, &mut out_ptr);
        if hr < 0 || out_ptr.is_null() {
            return None;
        }
        let val = pwstr_to_string_and_free(out_ptr).trim().to_string();
        if val.is_empty() {
            None
        } else {
            Some(val)
        }
    }

    unsafe fn open_category(category_id: &str) -> Option<ComPtr> {
        let mut cat_ptr: *mut c_void = ptr::null_mut();
        let hr = CoCreateInstance(
            &CLSID_SP_OBJECT_TOKEN_CATEGORY,
            ptr::null_mut(),
            CLSCTX_INPROC_OR_LOCAL,
            &IID_ISP_OBJECT_TOKEN_CATEGORY,
            &mut cat_ptr,
        );
        if hr < 0 || cat_ptr.is_null() {
            return None;
        }
        let cat = ComPtr(cat_ptr);
        let vtbl = *(cat.0 as *const *const ISpObjectTokenCategoryVtbl);
        let wide_cat = to_wide_null(category_id);
        let set_hr = ((*vtbl).set_id)(cat.0, wide_cat.as_ptr(), 0);
        if set_hr < 0 {
            return None;
        }
        Some(cat)
    }

    unsafe fn enumerate_category(
        category_id: &str,
        category_tag: &str,
        provider_label: &str,
    ) -> Vec<NativeVoiceDescriptorDto> {
        let mut out = Vec::new();
        let Some(cat) = open_category(category_id) else {
            return out;
        };
        let cat_vtbl = *(cat.0 as *const *const ISpObjectTokenCategoryVtbl);

        let mut default_id_ptr: PWSTR = ptr::null_mut();
        let default_token_id =
            if ((*cat_vtbl).get_default_token_id)(cat.0, &mut default_id_ptr) >= 0 {
                pwstr_to_string_and_free(default_id_ptr)
            } else {
                String::new()
            };

        let mut enum_ptr: *mut c_void = ptr::null_mut();
        let enum_hr = ((*cat_vtbl).enum_tokens)(cat.0, ptr::null(), ptr::null(), &mut enum_ptr);
        if enum_hr < 0 || enum_ptr.is_null() {
            return out;
        }
        let enum_guard = ComPtr(enum_ptr);
        let enum_vtbl = *(enum_guard.0 as *const *const IEnumSpObjectTokensVtbl);

        let mut count: u32 = 0;
        let _ = ((*enum_vtbl).get_count)(enum_guard.0, &mut count);
        let max_items = count.min(256);

        for idx in 0..max_items {
            let mut tok_ptr: *mut c_void = ptr::null_mut();
            let item_hr = ((*enum_vtbl).item)(enum_guard.0, idx, &mut tok_ptr);
            if item_hr < 0 || tok_ptr.is_null() {
                continue;
            }
            let tok = ComPtr(tok_ptr);
            let tok_vtbl = *(tok.0 as *const *const ISpObjectTokenVtbl);

            let mut id_ptr: PWSTR = ptr::null_mut();
            let token_id = if ((*tok_vtbl).get_id)(tok.0, &mut id_ptr) >= 0 {
                pwstr_to_string_and_free(id_ptr)
            } else {
                String::new()
            };
            if token_id.is_empty() {
                continue;
            }

            let token_default_desc = read_data_key_string(tok.0, None);

            let wide_attrs = to_wide_null("Attributes");
            let mut attrs_ptr: *mut c_void = ptr::null_mut();
            let mut attr_name: Option<String> = None;
            let mut attr_lang: Option<String> = None;
            let mut attr_gender: Option<String> = None;
            let mut attr_vendor: Option<String> = None;
            let mut attr_age: Option<String> = None;

            if ((*tok_vtbl).base.open_key)(tok.0, wide_attrs.as_ptr(), &mut attrs_ptr) >= 0
                && !attrs_ptr.is_null()
            {
                let attrs = ComPtr(attrs_ptr);
                attr_name = read_data_key_string(attrs.0, Some("Name"));
                attr_lang = read_data_key_string(attrs.0, Some("Language"));
                attr_gender = read_data_key_string(attrs.0, Some("Gender"));
                attr_vendor = read_data_key_string(attrs.0, Some("Vendor"));
                attr_age = read_data_key_string(attrs.0, Some("Age"));
            }

            let name = attr_name
                .or(token_default_desc)
                .unwrap_or_else(|| token_id.rsplit('\\').next().unwrap_or(&token_id).to_string());

            let locale = attr_lang
                .as_deref()
                .and_then(parse_sapi_language_attr)
                .map(lcid_to_locale_name)
                .unwrap_or_else(|| "en-US".to_string());

            let language = extract_base_language(&locale);
            let region = extract_region_subtag(&locale);
            let gender = normalize_gender(attr_gender.as_deref(), &name, &token_id);
            let quality = infer_quality(&name, &token_id, Some(category_tag));
            let is_default = !default_token_id.is_empty()
                && token_id.eq_ignore_ascii_case(&default_token_id);

            out.push(NativeVoiceDescriptorDto {
                id: token_id,
                name,
                locale,
                language,
                region,
                gender,
                local_service: true,
                is_default,
                origin: "os-windows".to_string(),
                quality,
                provider_label: provider_label.to_string(),
                category: Some(category_tag.to_string()),
                vendor: attr_vendor,
                age: attr_age,
            });
        }

        out
    }

    pub fn backend_id() -> &'static str {
        "rust-sapi-com"
    }

    pub fn discover_voices() -> NativeVoicesDiscoveryResponse {
        let started = Instant::now();
        let _com = ComGuard::init();

        let one_core = unsafe {
            enumerate_category(
                SPCAT_VOICES_ONECORE,
                "onecore",
                "Windows OneCore (SAPI COM)",
            )
        };
        let sapi5 = unsafe {
            enumerate_category(SPCAT_VOICES_SAPI5, "sapi5", "Windows SAPI 5 (COM)")
        };

        let one_core_count = one_core.len();
        let sapi5_count = sapi5.len();

        // OneCore first so modern Windows 10/11 voices win over legacy Desktop duplicates
        let mut combined = Vec::with_capacity(one_core_count + sapi5_count);
        combined.extend(one_core);
        combined.extend(sapi5);
        let voices = dedupe_and_sort_voices(combined);
        let native_discovered = !voices.is_empty();

        let engine = match (one_core_count > 0, sapi5_count > 0) {
            (true, true) => "Rust SAPI 5 + OneCore (COM)",
            (true, false) => "Rust Windows OneCore (COM)",
            (false, true) => "Rust Windows SAPI 5 (COM)",
            (false, false) => "Rust SAPI 5 (nenhuma voz encontrada)",
        };

        NativeVoicesDiscoveryResponse {
            platform: "win32".to_string(),
            engine: engine.to_string(),
            backend: backend_id().to_string(),
            native_discovered,
            one_core_count,
            sapi5_count,
            elapsed_ms: started.elapsed().as_millis() as u64,
            voices,
        }
    }

    unsafe fn find_token_for_voice(target_id: &str, target_name: Option<&str>) -> Option<ComPtr> {
        let suffix = target_id.rsplit('\\').next().unwrap_or(target_id);
        for category_id in [SPCAT_VOICES_ONECORE, SPCAT_VOICES_SAPI5] {
            let Some(cat) = open_category(category_id) else {
                continue;
            };
            let cat_vtbl = *(cat.0 as *const *const ISpObjectTokenCategoryVtbl);
            let mut enum_ptr: *mut c_void = ptr::null_mut();
            if ((*cat_vtbl).enum_tokens)(cat.0, ptr::null(), ptr::null(), &mut enum_ptr) < 0
                || enum_ptr.is_null()
            {
                continue;
            }
            let enum_guard = ComPtr(enum_ptr);
            let enum_vtbl = *(enum_guard.0 as *const *const IEnumSpObjectTokensVtbl);
            let mut count: u32 = 0;
            let _ = ((*enum_vtbl).get_count)(enum_guard.0, &mut count);

            for idx in 0..count.min(256) {
                let mut tok_ptr: *mut c_void = ptr::null_mut();
                if ((*enum_vtbl).item)(enum_guard.0, idx, &mut tok_ptr) < 0 || tok_ptr.is_null() {
                    continue;
                }
                let tok = ComPtr(tok_ptr);
                let tok_vtbl = *(tok.0 as *const *const ISpObjectTokenVtbl);
                let mut id_ptr: PWSTR = ptr::null_mut();
                let token_id = if ((*tok_vtbl).get_id)(tok.0, &mut id_ptr) >= 0 {
                    pwstr_to_string_and_free(id_ptr)
                } else {
                    String::new()
                };

                if token_id.eq_ignore_ascii_case(target_id)
                    || token_id
                        .rsplit('\\')
                        .next()
                        .map(|s| s.eq_ignore_ascii_case(suffix))
                        .unwrap_or(false)
                {
                    return Some(tok);
                }

                if let Some(want_name) = target_name {
                    if let Some(desc) = read_data_key_string(tok.0, None) {
                        if desc.eq_ignore_ascii_case(want_name) {
                            return Some(tok);
                        }
                    }
                }
            }
        }
        None
    }

    pub struct WorkerState {
        // Field order matters: Rust drops struct fields in declaration order.
        // The COM pointer must be released BEFORE the apartment is torn down
        // (ComGuard::drop calls CoUninitialize), otherwise Release() runs on an
        // uninitialized apartment and crashes with STATUS_ACCESS_VIOLATION.
        sp_voice: Option<ComPtr>,
        _com: ComGuard,
        speaking: bool,
    }

    impl WorkerState {
        pub fn new() -> Self {
            let com = ComGuard::init();
            let mut voice_ptr: *mut c_void = ptr::null_mut();
            let hr = unsafe {
                CoCreateInstance(
                    &CLSID_SP_VOICE,
                    ptr::null_mut(),
                    CLSCTX_INPROC_OR_LOCAL,
                    &IID_ISP_VOICE,
                    &mut voice_ptr,
                )
            };
            let sp_voice = if hr >= 0 && !voice_ptr.is_null() {
                Some(ComPtr(voice_ptr))
            } else {
                None
            };
            Self {
                _com: com,
                sp_voice,
                speaking: false,
            }
        }

        pub fn speak(
            &mut self,
            text: &str,
            voice_id: Option<&str>,
            voice_name: Option<&str>,
            rate: f64,
            pitch: f64,
            volume: f64,
        ) -> Result<(), String> {
            let Some(ref voice) = self.sp_voice else {
                return Err("ISpVoice COM interface unavailable".to_string());
            };
            unsafe {
                let vtbl = *(voice.0 as *const *const ISpVoiceVtbl);

                if let Some(vid) = voice_id {
                    if let Some(token) = find_token_for_voice(vid, voice_name) {
                        let _ = ((*vtbl).set_voice)(voice.0, token.0);
                    }
                }

                let _ = ((*vtbl).set_rate)(voice.0, rate_to_sapi_rate(rate));
                let _ = ((*vtbl).set_volume)(voice.0, volume_to_sapi_volume(volume));

                let (payload, is_xml) = build_sapi_speak_payload(text, pitch);
                let wide = to_wide_null(&payload);
                let flags = if is_xml {
                    SPF_ASYNC | SPF_PURGEBEFORESPEAK | SPF_IS_XML | SPF_PARSE_SAPI
                } else {
                    SPF_ASYNC | SPF_PURGEBEFORESPEAK | SPF_IS_NOT_XML
                };
                let hr = ((*vtbl).speak)(voice.0, wide.as_ptr(), flags, ptr::null_mut());
                if hr < 0 {
                    self.speaking = false;
                    return Err(format!("ISpVoice::Speak failed (HRESULT 0x{:08X})", hr as u32));
                }
                self.speaking = true;
            }
            Ok(())
        }

        pub fn stop(&mut self) {
            if let Some(ref voice) = self.sp_voice {
                unsafe {
                    let vtbl = *(voice.0 as *const *const ISpVoiceVtbl);
                    let _ = ((*vtbl).speak)(
                        voice.0,
                        ptr::null(),
                        SPF_ASYNC | SPF_PURGEBEFORESPEAK,
                        ptr::null_mut(),
                    );
                }
            }
            self.speaking = false;
        }

        pub fn poll_finished(&mut self) -> bool {
            if !self.speaking {
                return false;
            }
            let Some(ref voice) = self.sp_voice else {
                self.speaking = false;
                return true;
            };
            let done = unsafe {
                let vtbl = *(voice.0 as *const *const ISpVoiceVtbl);
                ((*vtbl).wait_until_done)(voice.0, 0) == S_OK
            };
            if done {
                self.speaking = false;
                true
            } else {
                false
            }
        }
    }
}

/* =========================================================================
 * macOS: NATIVE `say` VOICE DISCOVERY & MANAGED PLAYBACK
 * ========================================================================= */
#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::process::{Child, Command, Stdio};

    pub fn backend_id() -> &'static str {
        "rust-macos-say"
    }

    pub fn discover_voices() -> NativeVoicesDiscoveryResponse {
        let started = Instant::now();
        let mut voices = Vec::new();

        if let Ok(output) = Command::new("say").args(["-v", "?"]).output() {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                for raw_line in stdout.lines() {
                    let line = raw_line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    let Some((left, _sample)) = line.split_once('#') else {
                        continue;
                    };
                    let trimmed = left.trim();
                    let mut parts = trimmed.rsplitn(2, char::is_whitespace);
                    let Some(raw_locale) = parts.next() else {
                        continue;
                    };
                    let Some(raw_name) = parts.next() else {
                        continue;
                    };
                    let name = raw_name.trim().to_string();
                    let locale = normalize_bcp47_locale(raw_locale);
                    if name.is_empty() {
                        continue;
                    }
                    let id = format!("macos:{name}:{locale}");
                    let gender = normalize_gender(None, &name, &id);
                    let quality = infer_quality(&name, &id, Some("avspeech"));
                    voices.push(NativeVoiceDescriptorDto {
                        id,
                        name,
                        language: extract_base_language(&locale),
                        region: extract_region_subtag(&locale),
                        locale,
                        gender,
                        local_service: true,
                        is_default: voices.is_empty(),
                        origin: "os-macos".to_string(),
                        quality,
                        provider_label: "macOS AVSpeech (Rust)".to_string(),
                        category: Some("avspeech".to_string()),
                        vendor: Some("Apple".to_string()),
                        age: None,
                    });
                }
            }
        }

        let voices = dedupe_and_sort_voices(voices);
        let native_discovered = !voices.is_empty();
        NativeVoicesDiscoveryResponse {
            platform: "darwin".to_string(),
            engine: if native_discovered {
                "Rust macOS AVSpeech (say)".to_string()
            } else {
                "Rust macOS AVSpeech (unavailable)".to_string()
            },
            backend: backend_id().to_string(),
            native_discovered,
            one_core_count: 0,
            sapi5_count: 0,
            elapsed_ms: started.elapsed().as_millis() as u64,
            voices,
        }
    }

    pub struct WorkerState {
        child: Option<Child>,
    }

    impl WorkerState {
        pub fn new() -> Self {
            Self { child: None }
        }

        pub fn speak(
            &mut self,
            text: &str,
            _voice_id: Option<&str>,
            voice_name: Option<&str>,
            rate: f64,
            pitch: f64,
            volume: f64,
        ) -> Result<(), String> {
            self.stop();
            let wpm = (180.0 * rate.clamp(0.5, 2.0)).round() as u32;
            let safe_text = text
                .replace('\0', "")
                .replace("[[", "[ [")
                .replace("]]", "] ]");
            let mut prefixes: Vec<String> = Vec::new();
            if (pitch - 1.0).abs() > 0.04 {
                let pbas = (50.0 * pitch.clamp(0.5, 2.0)).round().clamp(20.0, 90.0) as u32;
                prefixes.push(format!("[[pbas {pbas}]]"));
            }
            if (volume - 1.0).abs() > 0.04 {
                let vol = volume.clamp(0.0, 1.0);
                prefixes.push(format!("[[volm {vol:.2}]]"));
            }
            let payload = if prefixes.is_empty() {
                safe_text
            } else {
                format!("{} {}", prefixes.join(" "), safe_text)
            };

            let mut cmd = Command::new("say");
            if let Some(name) = voice_name
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.starts_with('-') && !s.contains("[["))
            {
                cmd.args(["-v", name]);
            }
            cmd.args(["-r", &wpm.to_string(), "--", &payload])
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            let child = cmd.spawn().map_err(|e| format!("say spawn failed: {e}"))?;
            self.child = Some(child);
            Ok(())
        }

        pub fn stop(&mut self) {
            if let Some(mut c) = self.child.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }

        pub fn poll_finished(&mut self) -> bool {
            let Some(ref mut c) = self.child else {
                return false;
            };
            match c.try_wait() {
                Ok(Some(_)) => {
                    self.child = None;
                    true
                }
                _ => false,
            }
        }
    }
}

/* =========================================================================
 * LINUX / UNIX: NATIVE eSpeak-NG / eSpeak DISCOVERY & MANAGED PLAYBACK
 * ========================================================================= */
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod platform {
    use super::*;
    use std::process::{Child, Command, Stdio};

    pub fn backend_id() -> &'static str {
        "rust-linux-espeak"
    }

    fn parse_espeak_table(stdout: &str) -> Vec<NativeVoiceDescriptorDto> {
        let mut voices = Vec::new();
        for raw_line in stdout.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with("Pty ") {
                continue;
            }
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 5 {
                continue;
            }
            let locale = normalize_bcp47_locale(cols[1]);
            let gender_hint = cols[2].split('/').nth(1);
            let name = cols[3].replace('_', " ");
            let file_id = cols[4];
            let id = format!("espeak:{file_id}");
            let gender = normalize_gender(gender_hint, &name, &id);
            voices.push(NativeVoiceDescriptorDto {
                id,
                name,
                language: extract_base_language(&locale),
                region: extract_region_subtag(&locale),
                locale,
                gender,
                local_service: true,
                is_default: voices.is_empty(),
                origin: "os-linux".to_string(),
                quality: "standard".to_string(),
                provider_label: "Linux eSpeak-NG (Rust)".to_string(),
                category: Some("espeak".to_string()),
                vendor: Some("eSpeak-NG".to_string()),
                age: None,
            });
        }
        voices
    }

    pub fn discover_voices() -> NativeVoicesDiscoveryResponse {
        let started = Instant::now();
        let mut voices = Vec::new();
        for bin in ["espeak-ng", "espeak"] {
            if let Ok(output) = Command::new(bin).arg("--voices").output() {
                if output.status.success() {
                    let parsed = parse_espeak_table(&String::from_utf8_lossy(&output.stdout));
                    if !parsed.is_empty() {
                        voices = parsed;
                        break;
                    }
                }
            }
        }
        let voices = dedupe_and_sort_voices(voices);
        let native_discovered = !voices.is_empty();
        NativeVoicesDiscoveryResponse {
            platform: "linux".to_string(),
            engine: if native_discovered {
                "Rust Linux eSpeak-NG".to_string()
            } else {
                "Rust Linux eSpeak-NG (unavailable)".to_string()
            },
            backend: backend_id().to_string(),
            native_discovered,
            one_core_count: 0,
            sapi5_count: 0,
            elapsed_ms: started.elapsed().as_millis() as u64,
            voices,
        }
    }

    pub struct WorkerState {
        child: Option<Child>,
    }

    impl WorkerState {
        pub fn new() -> Self {
            Self { child: None }
        }

        pub fn speak(
            &mut self,
            text: &str,
            voice_id: Option<&str>,
            _voice_name: Option<&str>,
            rate: f64,
            pitch: f64,
            volume: f64,
        ) -> Result<(), String> {
            self.stop();
            let wpm = (175.0 * rate.clamp(0.5, 2.0)).round() as u32;
            let p = (50.0 * pitch.clamp(0.5, 2.0)).round().clamp(0.0, 99.0) as u32;
            let amp = (volume.clamp(0.0, 1.0) * 200.0).round() as u32;
            let voice_arg = voice_id
                .and_then(|v| v.strip_prefix("espeak:"))
                .map(str::trim)
                .filter(|s| {
                    !s.is_empty()
                        && !s.starts_with('-')
                        && !s.contains("..")
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'/' | b'+' | b'.'))
                });

            for bin in ["espeak-ng", "espeak"] {
                let mut cmd = Command::new(bin);
                if let Some(v) = voice_arg {
                    cmd.args(["-v", v]);
                }
                cmd.args([
                    "-s",
                    &wpm.to_string(),
                    "-p",
                    &p.to_string(),
                    "-a",
                    &amp.to_string(),
                    "--",
                    text,
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null());
                if let Ok(child) = cmd.spawn() {
                    self.child = Some(child);
                    return Ok(());
                }
            }
            Err("espeak-ng/espeak binary unavailable".to_string())
        }

        pub fn stop(&mut self) {
            if let Some(mut c) = self.child.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }

        pub fn poll_finished(&mut self) -> bool {
            let Some(ref mut c) = self.child else {
                return false;
            };
            match c.try_wait() {
                Ok(Some(_)) => {
                    self.child = None;
                    true
                }
                _ => false,
            }
        }
    }
}

/* =========================================================================
 * UNIFIED THREAD-SAFE NATIVE VOICE MANAGER (STORED ON AppState)
 * ========================================================================= */

type DoneCallback = Box<dyn FnOnce() + Send + 'static>;

enum VoiceWorkerCmd {
    Speak {
        text: String,
        voice_id: Option<String>,
        voice_name: Option<String>,
        rate: f64,
        pitch: f64,
        volume: f64,
        reply: mpsc::Sender<Result<(), String>>,
        on_done: Option<DoneCallback>,
    },
    Stop,
}

struct CachedVoiceDiscovery {
    response: NativeVoicesDiscoveryResponse,
    fetched_at: Instant,
}

#[derive(Clone)]
pub struct NativeVoiceManager {
    tx: Sender<VoiceWorkerCmd>,
    is_speaking: Arc<AtomicBool>,
    active_voice_id: Arc<Mutex<Option<String>>>,
    cache: Arc<RwLock<Option<CachedVoiceDiscovery>>>,
}

impl NativeVoiceManager {
    pub fn spawn() -> Self {
        let (tx, rx) = mpsc::channel::<VoiceWorkerCmd>();
        let is_speaking = Arc::new(AtomicBool::new(false));
        let active_voice_id = Arc::new(Mutex::new(None));

        let speaking_flag = Arc::clone(&is_speaking);
        let active_id_ref = Arc::clone(&active_voice_id);

        std::thread::Builder::new()
            .name("hibi-sapi-tts".into())
            .spawn(move || {
                let mut worker = platform::WorkerState::new();
                let mut pending_done: Option<DoneCallback> = None;

                loop {
                    match rx.recv_timeout(Duration::from_millis(60)) {
                        Ok(VoiceWorkerCmd::Stop) => {
                            worker.stop();
                            speaking_flag.store(false, Ordering::SeqCst);
                            if let Ok(mut g) = active_id_ref.lock() {
                                *g = None;
                            }
                            if let Some(cb) = pending_done.take() {
                                cb();
                            }
                        }
                        Ok(VoiceWorkerCmd::Speak {
                            text,
                            voice_id,
                            voice_name,
                            rate,
                            pitch,
                            volume,
                            reply,
                            on_done,
                        }) => {
                            if let Some(prev_cb) = pending_done.take() {
                                prev_cb();
                            }
                            let res = worker.speak(
                                &text,
                                voice_id.as_deref(),
                                voice_name.as_deref(),
                                rate,
                                pitch,
                                volume,
                            );
                            match res {
                                Ok(()) => {
                                    speaking_flag.store(true, Ordering::SeqCst);
                                    if let Ok(mut g) = active_id_ref.lock() {
                                        *g = voice_id;
                                    }
                                    pending_done = on_done;
                                    let _ = reply.send(Ok(()));
                                }
                                Err(err) => {
                                    speaking_flag.store(false, Ordering::SeqCst);
                                    if let Ok(mut g) = active_id_ref.lock() {
                                        *g = None;
                                    }
                                    let _ = reply.send(Err(err));
                                }
                            }
                        }
                        Err(RecvTimeoutError::Timeout) => {
                            if worker.poll_finished() {
                                speaking_flag.store(false, Ordering::SeqCst);
                                if let Ok(mut g) = active_id_ref.lock() {
                                    *g = None;
                                }
                                if let Some(cb) = pending_done.take() {
                                    cb();
                                }
                            }
                        }
                        Err(RecvTimeoutError::Disconnected) => {
                            worker.stop();
                            break;
                        }
                    }
                }
            })
            .expect("spawn hibi-sapi-tts worker thread");

        Self {
            tx,
            is_speaking,
            active_voice_id,
            cache: Arc::new(RwLock::new(None)),
        }
    }

    pub async fn discover_voices(&self, force_refresh: bool) -> NativeVoicesDiscoveryResponse {
        if !force_refresh {
            if let Ok(guard) = self.cache.read() {
                if let Some(entry) = guard.as_ref() {
                    if entry.fetched_at.elapsed() < CACHE_TTL {
                        return entry.response.clone();
                    }
                }
            }
        }

        let fresh = tokio::task::spawn_blocking(platform::discover_voices)
            .await
            .unwrap_or_else(|_| NativeVoicesDiscoveryResponse {
                platform: std::env::consts::OS.to_string(),
                engine: "Rust Native Voice (erro)".to_string(),
                backend: platform::backend_id().to_string(),
                native_discovered: false,
                one_core_count: 0,
                sapi5_count: 0,
                elapsed_ms: 0,
                voices: Vec::new(),
            });

        if let Ok(mut guard) = self.cache.write() {
            *guard = Some(CachedVoiceDiscovery {
                response: fresh.clone(),
                fetched_at: Instant::now(),
            });
        }
        fresh
    }

    pub async fn speak(
        &self,
        request: NativeVoiceSpeakRequest,
        on_done: Option<DoneCallback>,
    ) -> Result<NativeVoiceSpeakResult, String> {
        let text = request.text.trim().to_string();
        if text.is_empty() {
            if let Some(cb) = on_done {
                cb();
            }
            return Ok(NativeVoiceSpeakResult {
                spoken: false,
                voice_id: None,
                voice_name: None,
                engine: platform::backend_id().to_string(),
            });
        }

        let catalog = self.discover_voices(false).await;
        let matched = select_matching_voice(
            &catalog.voices,
            request.voice_id.as_deref(),
            request.lang_code.as_deref(),
        )
        .cloned();

        let chosen_id = matched
            .as_ref()
            .map(|v| v.id.clone())
            .or_else(|| request.voice_id.clone());
        let chosen_name = matched.as_ref().map(|v| v.name.clone());
        let rate = request.rate.unwrap_or(1.0).clamp(0.5, 2.0);
        let pitch = request.pitch.unwrap_or(1.0).clamp(0.5, 2.0);
        let volume = request.volume.unwrap_or(1.0).clamp(0.0, 1.0);

        let (reply_tx, reply_rx) = mpsc::channel();
        self.tx
            .send(VoiceWorkerCmd::Speak {
                text,
                voice_id: chosen_id.clone(),
                voice_name: chosen_name.clone(),
                rate,
                pitch,
                volume,
                reply: reply_tx,
                on_done,
            })
            .map_err(|_| "Native voice worker channel closed".to_string())?;

        let worker_result: Result<(), String> = tokio::task::spawn_blocking(move || {
            reply_rx
                .recv_timeout(Duration::from_secs(5))
                .map_err(|_| "Native voice worker timed out".to_string())
                .and_then(|r| r)
        })
        .await
        .map_err(|e| e.to_string())?;

        worker_result?;

        Ok(NativeVoiceSpeakResult {
            spoken: true,
            voice_id: chosen_id,
            voice_name: chosen_name,
            engine: catalog.engine,
        })
    }

    pub fn stop(&self) -> Result<(), String> {
        self.tx
            .send(VoiceWorkerCmd::Stop)
            .map_err(|_| "Native voice worker channel closed".to_string())
    }

    pub fn is_speaking(&self) -> bool {
        self.is_speaking.load(Ordering::SeqCst)
    }

    pub fn status(&self) -> NativeVoiceStatus {
        let cached_count = self
            .cache
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(|c| c.response.voices.len()))
            .unwrap_or(0);
        let active_voice_id = self.active_voice_id.lock().ok().and_then(|g| g.clone());
        NativeVoiceStatus {
            is_speaking: self.is_speaking(),
            active_voice_id,
            backend: platform::backend_id().to_string(),
            cached_count,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_bcp47_and_lcid_attributes() {
        assert_eq!(normalize_bcp47_locale("pt_br"), "pt-BR");
        assert_eq!(normalize_bcp47_locale("zh_hans_cn"), "zh-Hans-CN");
        assert_eq!(parse_sapi_language_attr("416"), Some(0x0416));
        assert_eq!(parse_sapi_language_attr("0409;416"), Some(0x0409));
        assert_eq!(static_lcid_to_bcp47(0x0416), Some("pt-BR"));
        assert_eq!(static_lcid_to_bcp47(0x0411), Some("ja-JP"));
    }

    #[test]
    fn maps_rate_pitch_volume_to_sapi_bounds() {
        assert_eq!(rate_to_sapi_rate(1.0), 0);
        assert_eq!(rate_to_sapi_rate(0.5), -10);
        assert_eq!(rate_to_sapi_rate(2.0), 10);
        assert_eq!(pitch_to_sapi_pitch(1.0), 0);
        assert_eq!(pitch_to_sapi_pitch(0.5), -10);
        assert_eq!(pitch_to_sapi_pitch(2.0), 10);
        assert_eq!(volume_to_sapi_volume(0.0), 0);
        assert_eq!(volume_to_sapi_volume(0.75), 75);
        assert_eq!(volume_to_sapi_volume(1.5), 100);
    }

    #[test]
    fn escapes_sapi_xml_safely_when_pitch_modified() {
        let (plain, is_xml) = build_sapi_speak_payload("1 < 2 & 3 > 0", 1.0);
        assert!(!is_xml);
        assert_eq!(plain, "1 < 2 & 3 > 0");

        let (xml, is_xml_pitch) = build_sapi_speak_payload("1 < 2 & \"hi\"", 1.4);
        assert!(is_xml_pitch);
        assert!(xml.contains("&lt;"));
        assert!(xml.contains("&amp;"));
        assert!(xml.contains("&quot;"));
        assert!(xml.starts_with("<pitch absmiddle=\""));
    }

    #[test]
    fn dedupes_onecore_over_legacy_sapi5_duplicates() {
        let one_core = NativeVoiceDescriptorDto {
            id: r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens\MSTTS_V110_ptBR_MariaM".into(),
            name: "Microsoft Maria - Portuguese (Brazil)".into(),
            locale: "pt-BR".into(),
            language: "pt".into(),
            region: Some("BR".into()),
            gender: "female".into(),
            local_service: true,
            is_default: true,
            origin: "os-windows".into(),
            quality: "enhanced".into(),
            provider_label: "Windows OneCore (SAPI COM)".into(),
            category: Some("onecore".into()),
            vendor: Some("Microsoft".into()),
            age: Some("Adult".into()),
        };
        let legacy_dup = NativeVoiceDescriptorDto {
            id: r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech\Voices\Tokens\TTS_MS_PT-BR_MARIA_11.0".into(),
            category: Some("sapi5".into()),
            quality: "standard".into(),
            ..one_core.clone()
        };
        let res = dedupe_and_sort_voices(vec![one_core, legacy_dup]);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].category.as_deref(), Some("onecore"));
    }
}
