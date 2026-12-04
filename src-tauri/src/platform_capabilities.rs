use crate::native_voices::NativeVoiceManager;
use crate::spellcheck::list_native_spellcheck_languages;
use serde::Serialize;
use std::time::Instant;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSubsystemCapabilityDto {
    pub id: String,
    pub engine_id: String,
    pub engine_label: String,
    pub status: String,
    pub native_available: bool,
    pub detail: String,
    pub version: Option<String>,
    pub item_count: Option<usize>,
    pub languages: Vec<String>,
    pub latency_ms: Option<u64>,
    pub install_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformCapabilitiesDto {
    pub platform: String,
    pub arch: String,
    pub runtime: String,
    pub checked_at: String,
    pub ocr: NativeSubsystemCapabilityDto,
    pub tts: NativeSubsystemCapabilityDto,
    pub spellcheck: NativeSubsystemCapabilityDto,
}

fn current_host_platform() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        "linux"
    }
}

fn now_checked_at_string() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}

#[cfg(target_os = "windows")]
async fn probe_ocr_capability() -> NativeSubsystemCapabilityDto {
    NativeSubsystemCapabilityDto {
        id: "ocr".to_string(),
        engine_id: "winrt-ocr".to_string(),
        engine_label: "Windows WinRT OCR".to_string(),
        status: "available".to_string(),
        native_available: true,
        detail: "Windows.Media.Ocr.OcrEngine nativo com caixas reais por palavra e linha."
            .to_string(),
        version: Some("WinRT".to_string()),
        item_count: None,
        languages: Vec::new(),
        latency_ms: Some(1),
        install_hint: None,
    }
}

#[cfg(target_os = "macos")]
async fn probe_ocr_capability() -> NativeSubsystemCapabilityDto {
    let started = Instant::now();
    let swift_ver = tokio::task::spawn_blocking(|| {
        std::process::Command::new("/usr/bin/swift")
            .arg("--version")
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .next()
                    .unwrap_or("Apple Vision")
                    .trim()
                    .to_string()
            })
    })
    .await
    .ok()
    .flatten();

    let latency = (started.elapsed().as_millis() as u64).max(1);
    if let Some(ver) = swift_ver {
        let langs = vec![
            "en-US".into(),
            "pt-BR".into(),
            "es-ES".into(),
            "fr-FR".into(),
            "de-DE".into(),
            "it-IT".into(),
            "ja-JP".into(),
            "ko-KR".into(),
            "zh-Hans".into(),
            "zh-Hant".into(),
            "ru-RU".into(),
        ];
        NativeSubsystemCapabilityDto {
            id: "ocr".to_string(),
            engine_id: "macos-vision".to_string(),
            engine_label: "macOS Apple Vision".to_string(),
            status: "available".to_string(),
            native_available: true,
            detail: "VNRecognizeTextRequest (Accurate + automatic language detection) active."
                .to_string(),
            version: Some(ver),
            item_count: Some(langs.len()),
            languages: langs,
            latency_ms: Some(latency),
            install_hint: None,
        }
    } else {
        NativeSubsystemCapabilityDto {
            id: "ocr".to_string(),
            engine_id: "tesseract-wasm".to_string(),
            engine_label: "Tesseract WASM (Fallback)".to_string(),
            status: "fallback".to_string(),
            native_available: false,
            detail:
                "macOS Vision requer Xcode Command Line Tools (/usr/bin/swift). Usando fallback WASM."
                    .to_string(),
            version: None,
            item_count: Some(0),
            languages: Vec::new(),
            latency_ms: Some(latency),
            install_hint: Some("xcode-select --install".to_string()),
        }
    }
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
async fn probe_ocr_capability() -> NativeSubsystemCapabilityDto {
    let started = Instant::now();
    let probe = tokio::task::spawn_blocking(|| {
        let ver = std::process::Command::new("tesseract").arg("--version").output();
        let Ok(ver_out) = ver else {
            return None;
        };
        if !ver_out.status.success() {
            return None;
        }
        let first_line = String::from_utf8_lossy(&ver_out.stdout)
            .lines()
            .next()
            .unwrap_or("tesseract")
            .trim()
            .to_string();
        let langs_out = std::process::Command::new("tesseract")
            .arg("--list-langs")
            .output()
            .ok();
        let mut langs = Vec::new();
        if let Some(lo) = langs_out {
            let combined = format!(
                "{}\n{}",
                String::from_utf8_lossy(&lo.stdout),
                String::from_utf8_lossy(&lo.stderr)
            );
            for line in combined.lines() {
                let t = line.trim();
                if t.is_empty()
                    || t.starts_with("List of available")
                    || t.eq_ignore_ascii_case("osd")
                    || t.contains(' ')
                {
                    continue;
                }
                if t.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                {
                    langs.push(t.to_string());
                }
            }
        }
        Some((first_line, langs))
    })
    .await
    .ok()
    .flatten();

    let latency = (started.elapsed().as_millis() as u64).max(1);
    if let Some((ver, langs)) = probe {
        let count = langs.len();
        NativeSubsystemCapabilityDto {
            id: "ocr".to_string(),
            engine_id: "linux-tesseract".to_string(),
            engine_label: "Linux Tesseract OCR".to_string(),
            status: "available".to_string(),
            native_available: true,
            detail: format!("{ver} ativo com {count} idioma(s) instalado(s) e caixas TSV reais."),
            version: Some(ver),
            item_count: Some(count),
            languages: langs,
            latency_ms: Some(latency),
            install_hint: None,
        }
    } else {
        NativeSubsystemCapabilityDto {
            id: "ocr".to_string(),
            engine_id: "tesseract-wasm".to_string(),
            engine_label: "Tesseract WASM (Fallback)".to_string(),
            status: "fallback".to_string(),
            native_available: false,
            detail: "tesseract binary not found in PATH. Using bundled WASM OCR."
                .to_string(),
            version: None,
            item_count: Some(0),
            languages: Vec::new(),
            latency_ms: Some(latency),
            install_hint: Some(
                "sudo apt install tesseract-ocr tesseract-ocr-por tesseract-ocr-eng".to_string(),
            ),
        }
    }
}

async fn probe_tts_capability(
    voices: &NativeVoiceManager,
    force_refresh: bool,
) -> NativeSubsystemCapabilityDto {
    let started = Instant::now();
    let discovery = voices.discover_voices(force_refresh).await;
    let latency = (started.elapsed().as_millis() as u64).max(1);
    let voice_count = discovery.voices.len();
    let available = voice_count > 0;
    let mut langs: Vec<String> = discovery.voices.iter().map(|v| v.language.clone()).collect();
    langs.sort();
    langs.dedup();
    langs.truncate(32);

    #[cfg(target_os = "windows")]
    let (engine_id, engine_label, install_hint) = (
        if available {
            "windows-sapi-onecore"
        } else {
            "web-speech"
        },
        if available {
            "Windows SAPI + OneCore"
        } else {
            "Web Speech API (Fallback)"
        },
        if available {
            None
        } else {
            Some("Install voice packs in Windows Settings → Speech".to_string())
        },
    );

    #[cfg(target_os = "macos")]
    let (engine_id, engine_label, install_hint) = (
        if available { "macos-say" } else { "web-speech" },
        if available {
            "macOS Speech (say)"
        } else {
            "Web Speech API (Fallback)"
        },
        None,
    );

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let (engine_id, engine_label, install_hint) = (
        if available {
            "linux-espeak"
        } else {
            "web-speech"
        },
        if available {
            "Linux eSpeak NG / eSpeak"
        } else {
            "Web Speech API (Fallback)"
        },
        if available {
            None
        } else {
            Some("sudo apt install espeak-ng".to_string())
        },
    );

    NativeSubsystemCapabilityDto {
        id: "tts".to_string(),
        engine_id: engine_id.to_string(),
        engine_label: engine_label.to_string(),
        status: if available {
            "available".to_string()
        } else {
            "fallback".to_string()
        },
        native_available: available,
        detail: if available {
            format!("{voice_count} voz(es) nativa(s) pronta(s) via {engine_label}.")
        } else {
            "Nenhuma voz nativa do sistema encontrada. Usando Web Speech API do navegador."
                .to_string()
        },
        version: Some(discovery.platform.clone()),
        item_count: Some(voice_count),
        languages: langs,
        latency_ms: Some(latency),
        install_hint,
    }
}

async fn probe_spellcheck_capability() -> NativeSubsystemCapabilityDto {
    let started = Instant::now();
    let langs = list_native_spellcheck_languages().await;
    let latency = (started.elapsed().as_millis() as u64).max(1);
    let available = !langs.is_empty();
    let count = langs.len();

    #[cfg(target_os = "windows")]
    let (engine_id, engine_label, version, install_hint) = (
        if available {
            "windows-ispellchecker"
        } else {
            "offline-lexicon"
        },
        if available {
            "Windows ISpellChecker"
        } else {
            "Offline Lexicon (Fallback)"
        },
        if available {
            Some("ISpellCheckerFactory".to_string())
        } else {
            None
        },
        None,
    );

    #[cfg(target_os = "macos")]
    let (engine_id, engine_label, version, install_hint) = (
        if available {
            "macos-nsspellchecker"
        } else {
            "offline-lexicon"
        },
        if available {
            "macOS NSSpellChecker"
        } else {
            "Offline Lexicon (Fallback)"
        },
        if available {
            Some("AppKit.NSSpellChecker".to_string())
        } else {
            None
        },
        None,
    );

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let (engine_id, engine_label, version, install_hint) = {
        let has_enchant = tokio::task::spawn_blocking(|| {
            std::process::Command::new("enchant-2")
                .arg("-v")
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        })
        .await
        .unwrap_or(false);
        if available && has_enchant {
            (
                "linux-enchant",
                "Linux Enchant 2",
                Some("enchant-2".to_string()),
                None,
            )
        } else if available {
            (
                "linux-hunspell",
                "Linux Hunspell",
                Some("hunspell".to_string()),
                None,
            )
        } else {
            (
                "offline-lexicon",
                "Offline Lexicon (Fallback)",
                None,
                Some("sudo apt install enchant-2 hunspell-pt-br hunspell-en-us".to_string()),
            )
        }
    };

    NativeSubsystemCapabilityDto {
        id: "spellcheck".to_string(),
        engine_id: engine_id.to_string(),
        engine_label: engine_label.to_string(),
        status: if available {
            "available".to_string()
        } else {
            "fallback".to_string()
        },
        native_available: available,
        detail: if available {
            format!("{engine_label} active with {count} system dictionary(ies).")
        } else {
            "No native dictionary detected. Using built-in offline spell checker.".to_string()
        },
        version,
        item_count: Some(count),
        languages: langs,
        latency_ms: Some(latency),
        install_hint,
    }
}

pub async fn probe_platform_capabilities(
    voices: &NativeVoiceManager,
    force_refresh: bool,
) -> PlatformCapabilitiesDto {
    let (ocr, tts, spellcheck) = tokio::join!(
        probe_ocr_capability(),
        probe_tts_capability(voices, force_refresh),
        probe_spellcheck_capability(),
    );
    PlatformCapabilitiesDto {
        platform: current_host_platform().to_string(),
        arch: std::env::consts::ARCH.to_string(),
        runtime: "tauri".to_string(),
        checked_at: now_checked_at_string(),
        ocr,
        tts,
        spellcheck,
    }
}
