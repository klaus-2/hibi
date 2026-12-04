use crate::config::{AppPaths, InternetOptions, ProxyOptions};
use crate::resilience::{
    execute_resilient_request, ResilienceContext, ResiliencePolicyConfig,
};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_url_with_fallback;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const MAX_FONT_BYTES: usize = 26 * 1024 * 1024;

struct FontSourceSpec {
    id: &'static str,
    cache_file_name: &'static str,
    local_candidates: &'static [&'static str],
    remote_url: &'static str,
}

const FONT_SPECS: &[FontSourceSpec] = &[
    FontSourceSpec {
        id: "latin-regular",
        cache_file_name: "NotoSans-Regular.ttf",
        local_candidates: &[
            "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
            "C:\\Windows\\Fonts\\segoeui.ttf",
            "C:\\Windows\\Fonts\\arial.ttf",
            "/System/Library/Fonts/Supplemental/Arial.ttf",
        ],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosans/NotoSans%5Bwdth%2Cwght%5D.ttf",
    },
    FontSourceSpec {
        id: "latin-bold",
        cache_file_name: "NotoSans-Bold.ttf",
        local_candidates: &[
            "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
            "C:\\Windows\\Fonts\\segoeuib.ttf",
            "C:\\Windows\\Fonts\\arialbd.ttf",
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        ],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosans/NotoSans%5Bwdth%2Cwght%5D.ttf",
    },
    FontSourceSpec {
        id: "latin-italic",
        cache_file_name: "NotoSans-Italic.ttf",
        local_candidates: &[
            "/usr/share/fonts/truetype/noto/NotoSans-Italic.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "C:\\Windows\\Fonts\\segoeuii.ttf",
            "C:\\Windows\\Fonts\\ariali.ttf",
            "/System/Library/Fonts/Supplemental/Arial Italic.ttf",
        ],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosans/NotoSans-Italic%5Bwdth%2Cwght%5D.ttf",
    },
    FontSourceSpec {
        id: "cjk-jp",
        cache_file_name: "NotoSansJP-wght.ttf",
        local_candidates: &["/usr/share/fonts/truetype/noto/NotoSansJP-Regular.ttf"],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansjp/NotoSansJP%5Bwght%5D.ttf",
    },
    FontSourceSpec {
        id: "cjk-sc",
        cache_file_name: "NotoSansSC-wght.ttf",
        local_candidates: &["/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf"],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf",
    },
    FontSourceSpec {
        id: "cjk-kr",
        cache_file_name: "NotoSansKR-wght.ttf",
        local_candidates: &["/usr/share/fonts/truetype/noto/NotoSansKR-Regular.ttf"],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanskr/NotoSansKR%5Bwght%5D.ttf",
    },
    FontSourceSpec {
        id: "arabic",
        cache_file_name: "NotoSansArabic-Regular.ttf",
        local_candidates: &[
            "/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf",
            "/usr/share/fonts/truetype/noto/NotoNaskhArabic-Regular.ttf",
        ],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansarabic/NotoSansArabic%5Bwdth%2Cwght%5D.ttf",
    },
    FontSourceSpec {
        id: "hebrew",
        cache_file_name: "NotoSansHebrew-Regular.ttf",
        local_candidates: &[
            "/usr/share/fonts/truetype/noto/NotoSansHebrew-Regular.ttf",
            "/usr/share/fonts/truetype/noto/NotoRashiHebrew-Regular.ttf",
        ],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanshebrew/NotoSansHebrew%5Bwdth%2Cwght%5D.ttf",
    },
    FontSourceSpec {
        id: "thai",
        cache_file_name: "NotoSansThai-Regular.ttf",
        local_candidates: &[
            "/usr/share/fonts/truetype/noto/NotoSansThai-Regular.ttf",
            "/usr/share/fonts/truetype/noto/NotoLoopedThai-Regular.ttf",
        ],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansthai/NotoSansThai%5Bwdth%2Cwght%5D.ttf",
    },
    FontSourceSpec {
        id: "devanagari",
        cache_file_name: "NotoSansDevanagari-Regular.ttf",
        local_candidates: &["/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf"],
        remote_url: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansdevanagari/NotoSansDevanagari%5Bwdth%2Cwght%5D.ttf",
    },
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfUnicodeFontDto {
    pub font_id: String,
    pub source: String,
    pub base64: String,
    pub byte_length: usize,
}

#[derive(Default)]
pub struct PdfFontCache {
    entries: Mutex<HashMap<String, PdfUnicodeFontDto>>,
}

impl PdfFontCache {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }
}

pub fn is_true_type_bytes(bytes: &[u8]) -> bool {
    if bytes.len() < 12 || bytes.len() > MAX_FONT_BYTES {
        return false;
    }
    let sfnt = bytes[0] == 0x00 && bytes[1] == 0x01 && bytes[2] == 0x00 && bytes[3] == 0x00;
    let apple_true = bytes[0] == 0x74 && bytes[1] == 0x72 && bytes[2] == 0x75 && bytes[3] == 0x65;
    sfnt || apple_true
}

fn read_valid_ttf(path: &Path) -> Option<Vec<u8>> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() < 12 || meta.len() > MAX_FONT_BYTES as u64 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if is_true_type_bytes(&bytes) {
        Some(bytes)
    } else {
        None
    }
}

fn write_cache_atomically(cache_dir: &Path, file_name: &str, bytes: &[u8]) {
    if fs::create_dir_all(cache_dir).is_err() {
        return;
    }
    let target = cache_dir.join(file_name);
    let tmp = cache_dir.join(format!("{file_name}.{}.tmp", std::process::id()));
    if fs::write(&tmp, bytes).is_ok() {
        let _ = fs::rename(&tmp, &target);
    }
}

fn find_spec(font_id: &str) -> Option<&'static FontSourceSpec> {
    FONT_SPECS.iter().find(|s| s.id == font_id)
}

pub async fn resolve_pdf_unicode_font(
    cache: &PdfFontCache,
    paths: &AppPaths,
    font_id: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<PdfUnicodeFontDto, String> {
    let spec = find_spec(font_id.trim())
        .ok_or_else(|| format!("Invalid PDF font identifier: {font_id}"))?;

    if let Ok(guard) = cache.entries.lock() {
        if let Some(hit) = guard.get(spec.id) {
            return Ok(hit.clone());
        }
    }

    // 1. Bundled assets/fonts/<file>
    let bundled_path = paths.assets_dir.join("fonts").join(spec.cache_file_name);
    if let Some(bytes) = read_valid_ttf(&bundled_path) {
        return Ok(store_and_return(cache, spec.id, "bundled", &bytes));
    }

    // 2. Local OS TrueType font (instant & offline)
    for local_str in spec.local_candidates {
        let local_path = PathBuf::from(local_str);
        if let Some(bytes) = read_valid_ttf(&local_path) {
            return Ok(store_and_return(cache, spec.id, "system", &bytes));
        }
    }

    // 3. Persistent AppData disk cache
    let disk_cache_dir = paths.data_dir.join("fonts");
    let disk_cache_path = disk_cache_dir.join(spec.cache_file_name);
    if let Some(bytes) = read_valid_ttf(&disk_cache_path) {
        return Ok(store_and_return(cache, spec.id, "cache", &bytes));
    }

    // 4. Pinned official Google Fonts TrueType download (strictly allowlisted URL)
    let fallback_timeout = internet.timeout.max(25_000);
    let (client, _) = build_http_client_for_url_with_fallback(
        spec.remote_url,
        internet,
        proxy,
        fallback_timeout,
    )
    .map_err(|e| e.to_string())?;
    let resilience = ResilienceContext {
        policy: ResiliencePolicyConfig::from_internet_options(internet)
            .with_fallback_timeout(fallback_timeout),
        health: Arc::clone(health),
    };
    let req = client
        .get(spec.remote_url)
        .header("Accept", "application/octet-stream, font/ttf, */*");
    let resp = execute_resilient_request(
        &client,
        req,
        &resilience,
        "pdf:fonts",
        Some("github"),
    )
    .await
    .map_err(|e| format!("Failed to download PDF font {}: {e}", spec.id))?;
    if !resp.is_success() {
        return Err(format!(
            "PDF font {} unavailable (HTTP {}).",
            spec.id, resp.status
        ));
    }
    let bytes = resp.bytes;
    if !is_true_type_bytes(&bytes) {
        return Err(format!(
            "Downloaded file for font {} does not have a valid TrueType header.",
            spec.id
        ));
    }

    write_cache_atomically(&disk_cache_dir, spec.cache_file_name, &bytes);
    Ok(store_and_return(cache, spec.id, "remote", &bytes))
}

fn store_and_return(
    cache: &PdfFontCache,
    font_id: &str,
    source: &str,
    bytes: &[u8],
) -> PdfUnicodeFontDto {
    let dto = PdfUnicodeFontDto {
        font_id: font_id.to_string(),
        source: source.to_string(),
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        byte_length: bytes.len(),
    };
    if let Ok(mut guard) = cache.entries.lock() {
        guard.insert(font_id.to_string(), dto.clone());
    }
    dto
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_truetype_magic_headers() {
        assert!(is_true_type_bytes(&[0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(is_true_type_bytes(&[0x74, 0x72, 0x75, 0x65, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(!is_true_type_bytes(&[0x47, 0x49, 0x46, 0x38, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(!is_true_type_bytes(&[0x00, 0x01]));
    }
}
