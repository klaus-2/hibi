use crate::config::{InternetOptions, ProxyOptions};
use crate::resilience::{
    execute_resilient_request, ResilienceContext, ResiliencePolicyConfig, ResilientHttpError,
};
use crate::secret_store::is_protected_secret;
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::{build_http_client_for_url, build_http_client_for_url_with_fallback};
use base64::Engine;
use image::ImageEncoder;
use once_cell::sync::Lazy;
use roxmltree::{Document, Node};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt::Write as _;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use thiserror::Error;

pub const DEFAULT_OCR_API_KEY: &str = "f2fc8eb54888957";
const DEFAULT_OCR_RATE_LIMIT_TTL: Duration = Duration::from_secs(600);

static DEFAULT_OCR_KEY_RATE_LIMITED: Lazy<Mutex<Option<Instant>>> =
    Lazy::new(|| Mutex::new(None));

#[derive(Debug, Error)]
pub enum ExtraServiceError {
    #[error("HTTP request error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("{0}")]
    Resilient(#[from] ResilientHttpError),
    #[error("JSON parse error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("XML parse error: {0}")]
    Xml(#[from] roxmltree::Error),
    #[error("OCR error: {0}")]
    Ocr(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpellCheckItem {
    pub code: i32,
    pub pos: usize,
    pub row: usize,
    pub col: usize,
    pub len: usize,
    pub word: String,
    pub s: Vec<String>,
}

pub async fn yandex_spellcheck(
    text: &str,
    lang_code: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<Vec<SpellCheckItem>, ExtraServiceError> {
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    let short_lang = normalize_speller_lang(lang_code);
    let url = "https://speller.yandex.net/services/spellservice.json/checkText";
    let (client, _) = build_http_client_for_url(url, internet, proxy)?;
    let resilience = ResilienceContext::from_internet(internet, Arc::clone(health));
    let form = format!(
        "text={}&lang={}&options=518",
        urlencoding::encode(text),
        urlencoding::encode(&short_lang)
    );
    let req = client
        .post(url)
        .header("Content-Type", "application/x-www-form-urlencoded; charset=utf-8")
        .body(form);
    let resp = execute_resilient_request(
        &client,
        req,
        &resilience,
        "yandex:spellcheck",
        Some("yandex"),
    )
    .await?;
    let body = resp.text_lossy();
    let items: Vec<SpellCheckItem> = serde_json::from_str(&body).unwrap_or_default();
    Ok(items)
}

fn normalize_speller_lang(code: &str) -> String {
    let base = code.split(['-', '_']).next().unwrap_or("en").to_ascii_lowercase();
    match base.as_str() {
        "ru" | "uk" | "en" => base,
        _ => "en".to_string(),
    }
}

pub async fn google_autocomplete(
    query: &str,
    hl: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<Vec<String>, ExtraServiceError> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let url = format!(
        "https://www.google.com/complete/search?client=firefox&q={}&hl={}",
        urlencoding::encode(q),
        urlencoding::encode(hl)
    );
    let (client, _) = build_http_client_for_url(&url, internet, proxy)?;
    let resilience = ResilienceContext::from_internet(internet, Arc::clone(health));
    let req = client.get(&url);
    let resp = execute_resilient_request(
        &client,
        req,
        &resilience,
        "google:autocomplete",
        Some("google"),
    )
    .await?;
    let body = resp.text_lossy();
    let v: Value = serde_json::from_str(&body)?;
    let suggestions = v
        .get(1)
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    Ok(suggestions)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OcrApiError {
    RateLimited(String),
    Other(String),
}

impl OcrApiError {
    fn message(&self) -> &str {
        match self {
            OcrApiError::RateLimited(s) | OcrApiError::Other(s) => s,
        }
    }
}

fn is_rate_limit_message(status_code: u16, msg: &str) -> bool {
    if status_code == 429 {
        return true;
    }
    let lower = msg.to_ascii_lowercase();
    lower.contains("e557") || lower.contains("limit reached") || lower.contains("rate limit")
}

/// Parses an `api.ocr.space/parse/image` response, surfacing HTTP 429 and JSON API errors explicitly.
pub fn parse_ocr_space_response(status_code: u16, body: &str) -> Result<String, OcrApiError> {
    let v = validate_ocr_space_json(status_code, body)?;

    let parsed = v["ParsedResults"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|r| r["ParsedText"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\r\n")
        })
        .unwrap_or_default();

    Ok(parsed.trim().to_string())
}

fn validate_ocr_space_json(status_code: u16, body: &str) -> Result<Value, OcrApiError> {
    let parsed_json = serde_json::from_str::<Value>(body);
    let Ok(v) = parsed_json else {
        if status_code == 429 {
            return Err(OcrApiError::RateLimited("HTTP 429 Too Many Requests".into()));
        }
        if !(200..300).contains(&status_code) {
            return Err(OcrApiError::Other(format!(
                "HTTP {status_code}: {}",
                body.trim()
            )));
        }
        return Err(OcrApiError::Other(format!(
            "Invalid OCR response: {}",
            body.trim()
        )));
    };

    if let Some(err_str) = v["error"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        return Err(if is_rate_limit_message(status_code, err_str) {
            OcrApiError::RateLimited(err_str.to_string())
        } else {
            OcrApiError::Other(err_str.to_string())
        });
    }

    let err_msg = match &v["ErrorMessage"] {
        Value::Array(arr) => arr
            .iter()
            .filter_map(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("; "),
        Value::String(s) => s.trim().to_string(),
        _ => String::new(),
    };
    if !err_msg.is_empty() {
        return Err(if is_rate_limit_message(status_code, &err_msg) {
            OcrApiError::RateLimited(err_msg)
        } else {
            OcrApiError::Other(err_msg)
        });
    }

    if v["IsErroredOnProcessing"].as_bool() == Some(true) {
        let details = v["ErrorDetails"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("OCR processing failed")
            .to_string();
        return Err(if is_rate_limit_message(status_code, &details) {
            OcrApiError::RateLimited(details)
        } else {
            OcrApiError::Other(details)
        });
    }

    if let Some(exit_code) = v["OCRExitCode"].as_i64() {
        if exit_code >= 3 {
            let msg = format!("OCR exited with code {exit_code}");
            return Err(OcrApiError::Other(msg));
        }
    }

    if !(200..300).contains(&status_code) {
        let msg = format!("HTTP {status_code}: {}", body.trim());
        return Err(if status_code == 429 {
            OcrApiError::RateLimited(msg)
        } else {
            OcrApiError::Other(msg)
        });
    }

    Ok(v)
}

/// Maps `ocr_languages.json` codes to BCP-47 tags used by `Windows.Media.Ocr.OcrEngine`.
pub fn ocr_lang_to_winrt_tag(ocr_code: &str) -> &'static str {
    match ocr_code.trim().to_ascii_lowercase().as_str() {
        "ara" => "ar",
        "bul" => "bg",
        "chs" => "zh-Hans",
        "cht" => "zh-Hant",
        "hrv" => "hr",
        "cze" => "cs",
        "dan" => "da",
        "dut" => "nl",
        "eng" => "en",
        "fin" => "fi",
        "fre" => "fr",
        "ger" => "de",
        "gre" => "el",
        "hun" => "hu",
        "ita" => "it",
        "jpn" => "ja",
        "kor" => "ko",
        "nor" => "nb",
        "pol" => "pl",
        "por" => "pt",
        "rus" => "ru",
        "spa" => "es",
        "swe" => "sv",
        "tur" => "tr",
        _ => "en",
    }
}

fn default_key_is_rate_limited() -> bool {
    if let Ok(mut g) = DEFAULT_OCR_KEY_RATE_LIMITED.lock() {
        if let Some(ts) = *g {
            if ts.elapsed() < DEFAULT_OCR_RATE_LIMIT_TTL {
                return true;
            }
            *g = None;
        }
    }
    false
}

fn mark_default_key_rate_limited() {
    if let Ok(mut g) = DEFAULT_OCR_KEY_RATE_LIMITED.lock() {
        *g = Some(Instant::now());
    }
}

async fn ocr_recognize_png_api_raw(
    png_bytes: &[u8],
    ocr_lang_code: &str,
    api_key: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
    overlay_required: bool,
) -> Result<(u16, String), OcrApiError> {
    let lang = if ocr_lang_code.trim().is_empty() {
        "eng"
    } else {
        ocr_lang_code.trim()
    };

    // Build multipart/form-data OCR request, optionally requesting TextOverlay.
    let boundary = "----HibiOcrBoundary7MA4YWxkTrZu0gW";
    let mut body_bytes = Vec::with_capacity(png_bytes.len() + 1280);
    let mut fields: Vec<(&str, &str)> = vec![
        ("apikey", api_key),
        ("language", lang),
        ("filetype", "PNG"),
        ("scale", "true"),
    ];
    if overlay_required {
        fields.push(("OCREngine", "2"));
        fields.push(("isOverlayRequired", "true"));
    }
    for (name, val) in fields {
        body_bytes.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{val}\r\n"
            )
            .as_bytes(),
        );
    }
    body_bytes.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"capture.png\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .as_bytes(),
    );
    body_bytes.extend_from_slice(png_bytes);
    body_bytes.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let ocr_url = "https://api.ocr.space/parse/image";
    let fallback_timeout = internet.timeout.max(15_000);
    let (client, _) = build_http_client_for_url_with_fallback(
        ocr_url,
        internet,
        proxy,
        fallback_timeout,
    )
    .map_err(|e| OcrApiError::Other(e.to_string()))?;
    let resilience = ResilienceContext {
        policy: ResiliencePolicyConfig::from_internet_options(internet)
            .with_fallback_timeout(fallback_timeout),
        health: Arc::clone(health),
    };
    let req = client
        .post(ocr_url)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .header("User-Agent", "Hibi/1.0")
        .body(body_bytes);
    let resp = execute_resilient_request(
        &client,
        req,
        &resilience,
        "ocr:space",
        Some("ocr-space"),
    )
    .await
    .map_err(|e| match e {
        ResilientHttpError::RetryAfterExceeded { message, .. } => {
            OcrApiError::RateLimited(message)
        }
        other => OcrApiError::Other(other.to_string()),
    })?;

    Ok((resp.status, resp.text_lossy()))
}

async fn ocr_recognize_png_api(
    png_bytes: &[u8],
    ocr_lang_code: &str,
    api_key: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<String, OcrApiError> {
    let (status, text) = ocr_recognize_png_api_raw(
        png_bytes,
        ocr_lang_code,
        api_key,
        internet,
        proxy,
        health,
        false,
    )
    .await?;
    parse_ocr_space_response(status, &text)
}

struct TempFileCleanup(std::path::PathBuf);
impl Drop for TempFileCleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Runs local offline native OS OCR (Windows WinRT, macOS Apple Vision, or Linux Tesseract) on `png_bytes`.
#[cfg(target_os = "windows")]
pub async fn ocr_recognize_png_winrt(png_bytes: &[u8], ocr_lang_code: &str) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let upload_png: Vec<u8> = match image::load_from_memory(png_bytes) {
        Ok(dyn_img) => {
            let rgba = dyn_img.to_rgba8();
            let (w, h) = rgba.dimensions();
            if (w < 300 || h < 100) && w.saturating_mul(2) <= 4000 && h.saturating_mul(2) <= 4000 {
                let upscaled = image::imageops::resize(
                    &rgba,
                    w * 2,
                    h * 2,
                    image::imageops::FilterType::CatmullRom,
                );
                let mut out = Vec::new();
                if image::codecs::png::PngEncoder::new(&mut out)
                    .write_image(
                        &upscaled,
                        w * 2,
                        h * 2,
                        image::ExtendedColorType::Rgba8,
                    )
                    .is_ok()
                {
                    out
                } else {
                    png_bytes.to_vec()
                }
            } else {
                png_bytes.to_vec()
            }
        }
        Err(_) => png_bytes.to_vec(),
    };

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = std::env::temp_dir().join(format!("hibi_ocr_{}_{}.png", std::process::id(), nanos));
    std::fs::write(&tmp_path, &upload_png).map_err(|e| e.to_string())?;
    let _cleanup = TempFileCleanup(tmp_path.clone());

    let want_tag = ocr_lang_to_winrt_tag(ocr_lang_code).to_string();
    let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$imgPath = $env:HIBI_OCR_IMG
$want = $env:HIBI_OCR_LANG
if ([string]::IsNullOrWhiteSpace($imgPath) -or !(Test-Path -LiteralPath $imgPath)) {
  Write-Output '__HIBI_OCR_ERR__:Missing temp image'
  exit 0
}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function AwaitWinRT($op, $resultType) {
    $m = $asTaskGeneric.MakeGenericMethod($resultType)
    $t = $m.Invoke($null, @($op))
    $t.Wait()
    return $t.Result
  }
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
  $null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]

  $avail = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  $chosen = $null
  $wantBase = ($want -split '-')[0]
  foreach ($l in $avail) {
    if ($l.LanguageTag -ieq $want) { $chosen = $l; break }
  }
  if ($chosen -eq $null) {
    foreach ($l in $avail) {
      if ($l.LanguageTag -ieq $wantBase -or $l.LanguageTag.StartsWith($wantBase + '-', [System.StringComparison]::OrdinalIgnoreCase)) {
        $chosen = $l; break
      }
    }
  }
  $engine = $null
  if ($chosen -ne $null) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($chosen)
  }
  if ($engine -eq $null) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
  if ($engine -eq $null -and $avail.Count -gt 0) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($avail[0])
  }
  if ($engine -eq $null) {
    Write-Output '__HIBI_OCR_ERR__:No Windows OCR recognizer language installed'
    exit 0
  }

  $file = AwaitWinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
  $stream = AwaitWinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = AwaitWinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sbmp = AwaitWinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = AwaitWinRT ($engine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
    if ($res -ne $null) {
      $lines = @()
      foreach ($ln in $res.Lines) {
        if ($ln.Text) { $lines += $ln.Text }
      }
      if ($lines.Count -gt 0) {
        Write-Output ($lines -join "`r`n")
      } elseif ($res.Text) {
        Write-Output $res.Text
      }
    }
  } finally {
    $stream.Dispose()
  }
} catch {
  Write-Output ('__HIBI_OCR_ERR__:' + $_.Exception.Message)
}
"#;
    let utf16: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
    let img_env = tmp_path.to_string_lossy().to_string();

    let output = tokio::task::spawn_blocking(move || {
        std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-EncodedCommand",
                &encoded,
            ])
            .env("HIBI_OCR_IMG", &img_env)
            .env("HIBI_OCR_LANG", &want_tag)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if let Some(err) = stdout.strip_prefix("__HIBI_OCR_ERR__:") {
        return Err(err.trim().to_string());
    }
    if !output.status.success() && stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "Windows OCR process failed".to_string()
        } else {
            stderr
        });
    }
    Ok(stdout)
}

#[cfg(not(target_os = "windows"))]
pub async fn ocr_recognize_png_winrt(png_bytes: &[u8], ocr_lang_code: &str) -> Result<String, String> {
    ocr_recognize_png_winrt_structured(png_bytes, ocr_lang_code)
        .await
        .map(|res| res.text)
}

fn format_ocr_error(err: &OcrApiError, key_empty: bool) -> String {
    let mut msg = format!(
        "{}\n\nCheck API status page https://status.ocr.space",
        err.message()
    );
    if key_empty {
        msg.push_str(
            "\n\nGet free OCR API key:\n1) Register here for your free OCR API key https://eepurl.com/bOLOcf\n2) Save your API key in: Options > Advanced > OCR API key",
        );
    }
    msg
}

pub async fn ocr_recognize_png(
    png_bytes: &[u8],
    ocr_lang_code: &str,
    custom_api_key: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<String, ExtraServiceError> {
    let key_empty = custom_api_key.trim().is_empty() || is_protected_secret(custom_api_key);
    let api_key = if key_empty {
        DEFAULT_OCR_API_KEY
    } else {
        custom_api_key.trim()
    };

    let api_err = if key_empty && default_key_is_rate_limited() {
        OcrApiError::RateLimited("Default OCR API key rate limit reached".into())
    } else {
        match ocr_recognize_png_api(png_bytes, ocr_lang_code, api_key, internet, proxy, health)
            .await
        {
            Ok(text) => return Ok(text),
            Err(e) => {
                if key_empty && matches!(e, OcrApiError::RateLimited(_)) {
                    mark_default_key_rate_limited();
                }
                e
            }
        }
    };

    if key_empty || matches!(api_err, OcrApiError::RateLimited(_)) {
        if let Ok(local_text) = ocr_recognize_png_winrt(png_bytes, ocr_lang_code).await {
            return Ok(local_text);
        }
    }

    Err(ExtraServiceError::Ocr(format_ocr_error(&api_err, key_empty)))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrNormalizedBbox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrWordBoxDto {
    pub id: String,
    pub text: String,
    pub bbox: OcrNormalizedBbox,
    pub confidence: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLineBoxDto {
    pub id: String,
    pub line_index: usize,
    pub text: String,
    pub bbox: OcrNormalizedBbox,
    pub confidence: f64,
    pub words: Vec<OcrWordBoxDto>,
    pub text_start: usize,
    pub text_end: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrStructuredResultDto {
    pub text: String,
    pub lines: Vec<OcrLineBoxDto>,
    pub provider_id: String,
    pub provider_label: String,
    pub language_code: String,
    pub image_width: u32,
    pub image_height: u32,
    pub elapsed_ms: u64,
    pub engine_kind: String,
    /// Provenance of bounding-box geometry: `"real"`, `"estimated"`, or `"synthetic"`.
    pub geometry_source: String,
}

pub fn clamp_normalized_bbox(x: f64, y: f64, w: f64, h: f64) -> OcrNormalizedBbox {
    let sx = if x.is_finite() { x.clamp(0.0, 0.995) } else { 0.0 };
    let sy = if y.is_finite() { y.clamp(0.0, 0.995) } else { 0.0 };
    let max_w = (1.0 - sx).max(0.005);
    let max_h = (1.0 - sy).max(0.005);
    let sw = if w.is_finite() {
        w.clamp(0.005, max_w)
    } else {
        0.05_f64.min(max_w)
    };
    let sh = if h.is_finite() {
        h.clamp(0.005, max_h)
    } else {
        0.03_f64.min(max_h)
    };
    OcrNormalizedBbox {
        x: (sx * 10000.0).round() / 10000.0,
        y: (sy * 10000.0).round() / 10000.0,
        w: (sw * 10000.0).round() / 10000.0,
        h: (sh * 10000.0).round() / 10000.0,
    }
}

/// Builds a synthetic proportional layout ONLY when a provider returned plain text
/// without image coordinates. Explicitly tags `geometry_source = "synthetic"` and
/// sets `confidence = 0.0` so no fabricated confidence percentage is ever shown.
pub fn synthesize_ocr_structured(
    plain_text: &str,
    provider_id: &str,
    provider_label: &str,
    language_code: &str,
    image_width: u32,
    image_height: u32,
    elapsed_ms: u64,
    engine_kind: &str,
) -> OcrStructuredResultDto {
    let raw_lines: Vec<String> = plain_text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    let count = raw_lines.len();
    let max_chars = raw_lines
        .iter()
        .map(|s| s.chars().count())
        .max()
        .unwrap_or(12)
        .max(12) as f64;
    let slot_h = if count > 0 { 0.86 / (count as f64) } else { 0.08 };
    let box_h = (slot_h * 0.72).clamp(0.032, 0.11);

    let mut lines = Vec::with_capacity(count);
    let mut cursor: usize = 0;
    for (idx, line_text) in raw_lines.iter().enumerate() {
        let char_len = line_text.encode_utf16().count();
        let w = ((line_text.chars().count() as f64) / max_chars * 0.86).clamp(0.22, 0.88);
        lines.push(OcrLineBoxDto {
            id: format!("synth-line-{}", idx + 1),
            line_index: idx,
            text: line_text.clone(),
            bbox: clamp_normalized_bbox(
                0.06,
                (0.07 + (idx as f64) * slot_h + (slot_h - box_h) * 0.25).clamp(0.0, 0.96),
                w,
                box_h,
            ),
            confidence: 0.0,
            words: Vec::new(),
            text_start: cursor,
            text_end: cursor + char_len,
        });
        cursor += char_len + 1;
    }

    OcrStructuredResultDto {
        text: raw_lines.join("\n"),
        lines,
        provider_id: provider_id.to_string(),
        provider_label: provider_label.to_string(),
        language_code: language_code.to_string(),
        image_width: image_width.max(1),
        image_height: image_height.max(1),
        elapsed_ms: elapsed_ms.max(1),
        engine_kind: engine_kind.to_string(),
        geometry_source: "synthetic".to_string(),
    }
}

fn finalize_ocr_lines(
    mut lines: Vec<OcrLineBoxDto>,
    provider_id: &str,
    provider_label: &str,
    language_code: &str,
    image_width: u32,
    image_height: u32,
    elapsed_ms: u64,
    engine_kind: &str,
    geometry_source: &str,
) -> OcrStructuredResultDto {
    let mut cursor: usize = 0;
    let mut parts: Vec<String> = Vec::with_capacity(lines.len());
    for (idx, ln) in lines.iter_mut().enumerate() {
        ln.line_index = idx;
        let char_len = ln.text.encode_utf16().count();
        ln.text_start = cursor;
        ln.text_end = cursor + char_len;
        parts.push(ln.text.clone());
        cursor += char_len + 1;
    }
    OcrStructuredResultDto {
        text: parts.join("\n"),
        lines,
        provider_id: provider_id.to_string(),
        provider_label: provider_label.to_string(),
        language_code: language_code.to_string(),
        image_width: image_width.max(1),
        image_height: image_height.max(1),
        elapsed_ms: elapsed_ms.max(1),
        engine_kind: engine_kind.to_string(),
        geometry_source: geometry_source.to_string(),
    }
}

/// Parses OCR.Space JSON (`ParsedResults[].TextOverlay.Lines[]`) into real normalized
/// bounding boxes, falling back to clearly labeled `"synthetic"` geometry only if
/// `TextOverlay` is absent.
pub fn parse_ocr_space_overlay_value(
    v: &Value,
    image_width: u32,
    image_height: u32,
    provider_id: &str,
    provider_label: &str,
    language_code: &str,
    elapsed_ms: u64,
) -> OcrStructuredResultDto {
    let img_w = image_width.max(1) as f64;
    let img_h = image_height.max(1) as f64;
    let mut lines: Vec<OcrLineBoxDto> = Vec::new();
    let mut fallback_parts: Vec<String> = Vec::new();

    if let Some(parsed_results) = v["ParsedResults"].as_array() {
        for res in parsed_results {
            if let Some(pt) = res["ParsedText"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                fallback_parts.push(pt.to_string());
            }
            if let Some(overlay_lines) = res["TextOverlay"]["Lines"].as_array() {
                for ln in overlay_lines {
                    let line_text = ln["LineText"].as_str().unwrap_or("").trim().to_string();
                    let mut words: Vec<OcrWordBoxDto> = Vec::new();
                    let mut min_x = f64::INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_x = 0.0_f64;
                    let mut max_y = 0.0_f64;

                    if let Some(words_arr) = ln["Words"].as_array() {
                        for wd in words_arr {
                            let wt = wd["WordText"].as_str().unwrap_or("").trim().to_string();
                            let left = wd["Left"].as_f64().unwrap_or(0.0);
                            let top = wd["Top"].as_f64().unwrap_or(0.0);
                            let width = wd["Width"].as_f64().unwrap_or(0.0);
                            let height = wd["Height"].as_f64().unwrap_or(0.0);
                            if wt.is_empty() || width <= 0.0 || height <= 0.0 {
                                continue;
                            }
                            min_x = min_x.min(left);
                            min_y = min_y.min(top);
                            max_x = max_x.max(left + width);
                            max_y = max_y.max(top + height);
                            words.push(OcrWordBoxDto {
                                id: format!("os-w-{}-{}", lines.len(), words.len()),
                                text: wt,
                                bbox: clamp_normalized_bbox(
                                    left / img_w,
                                    top / img_h,
                                    width / img_w,
                                    height / img_h,
                                ),
                                confidence: 0.0,
                            });
                        }
                    }

                    if !line_text.is_empty() && min_x.is_finite() && max_x > min_x && max_y > min_y {
                        lines.push(OcrLineBoxDto {
                            id: format!("os-line-{}", lines.len() + 1),
                            line_index: lines.len(),
                            text: line_text,
                            bbox: clamp_normalized_bbox(
                                min_x / img_w,
                                min_y / img_h,
                                (max_x - min_x) / img_w,
                                (max_y - min_y) / img_h,
                            ),
                            confidence: 0.0,
                            words,
                            text_start: 0,
                            text_end: 0,
                        });
                    }
                }
            }
        }
    }

    if !lines.is_empty() {
        return finalize_ocr_lines(
            lines,
            provider_id,
            provider_label,
            language_code,
            image_width,
            image_height,
            elapsed_ms,
            "ocr-space",
            "real",
        );
    }

    synthesize_ocr_structured(
        &fallback_parts.join("\n"),
        provider_id,
        provider_label,
        language_code,
        image_width,
        image_height,
        elapsed_ms,
        "ocr-space",
    )
}

pub fn parse_ocr_space_structured_response(
    status_code: u16,
    body: &str,
    image_width: u32,
    image_height: u32,
    provider_id: &str,
    provider_label: &str,
    language_code: &str,
    elapsed_ms: u64,
) -> Result<OcrStructuredResultDto, OcrApiError> {
    let v = validate_ocr_space_json(status_code, body)?;
    Ok(parse_ocr_space_overlay_value(
        &v,
        image_width,
        image_height,
        provider_id,
        provider_label,
        language_code,
        elapsed_ms,
    ))
}

/// Parses Google Cloud Vision `DOCUMENT_TEXT_DETECTION` JSON into real normalized
/// per-line and per-word bounding boxes with real reported confidence scores.
pub fn parse_google_vision_structured_value(
    v: &Value,
    image_width: u32,
    image_height: u32,
    provider_id: &str,
    provider_label: &str,
    language_code: &str,
    elapsed_ms: u64,
) -> OcrStructuredResultDto {
    let first = &v["responses"][0];
    let full = &first["fullTextAnnotation"];
    let fallback_text = full["text"]
        .as_str()
        .or_else(|| first["textAnnotations"][0]["description"].as_str())
        .unwrap_or("")
        .trim();

    let first_page = &full["pages"][0];
    let page_w = first_page["width"]
        .as_f64()
        .filter(|w| *w > 0.0)
        .unwrap_or(image_width.max(1) as f64);
    let page_h = first_page["height"]
        .as_f64()
        .filter(|h| *h > 0.0)
        .unwrap_or(image_height.max(1) as f64);

    let mut lines: Vec<OcrLineBoxDto> = Vec::new();
    if let Some(blocks) = first_page["blocks"].as_array() {
        for block in blocks {
            let Some(paragraphs) = block["paragraphs"].as_array() else {
                continue;
            };
            for para in paragraphs {
                let Some(words_arr) = para["words"].as_array() else {
                    continue;
                };
                let mut line_words: Vec<OcrWordBoxDto> = Vec::new();
                let flush_line = |line_words: &mut Vec<OcrWordBoxDto>, lines: &mut Vec<OcrLineBoxDto>| {
                    if line_words.is_empty() {
                        return;
                    }
                    let mut min_x = f64::INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_x = 0.0_f64;
                    let mut max_y = 0.0_f64;
                    let mut conf_sum = 0.0_f64;
                    let mut conf_count = 0usize;
                    let mut text_parts: Vec<String> = Vec::with_capacity(line_words.len());
                    for w in line_words.iter() {
                        min_x = min_x.min(w.bbox.x);
                        min_y = min_y.min(w.bbox.y);
                        max_x = max_x.max(w.bbox.x + w.bbox.w);
                        max_y = max_y.max(w.bbox.y + w.bbox.h);
                        if w.confidence > 0.0 {
                            conf_sum += w.confidence;
                            conf_count += 1;
                        }
                        text_parts.push(w.text.clone());
                    }
                    let words_out = std::mem::take(line_words);
                    lines.push(OcrLineBoxDto {
                        id: format!("gv-line-{}", lines.len() + 1),
                        line_index: lines.len(),
                        text: text_parts.join(" "),
                        bbox: clamp_normalized_bbox(min_x, min_y, max_x - min_x, max_y - min_y),
                        confidence: if conf_count > 0 {
                            conf_sum / (conf_count as f64)
                        } else {
                            0.0
                        },
                        words: words_out,
                        text_start: 0,
                        text_end: 0,
                    });
                };

                for wd in words_arr {
                    let mut word_text = String::new();
                    let mut ends_line = false;
                    if let Some(symbols) = wd["symbols"].as_array() {
                        for sym in symbols {
                            if let Some(t) = sym["text"].as_str() {
                                word_text.push_str(t);
                            }
                            if let Some(brk) = sym["property"]["detectedBreak"]["type"].as_str() {
                                if brk == "EOL_SURE_SPACE" || brk == "LINE_BREAK" {
                                    ends_line = true;
                                }
                            }
                        }
                    }
                    let trimmed_word = word_text.trim();
                    if !trimmed_word.is_empty() {
                        if let Some(verts) = wd["boundingBox"]["vertices"].as_array() {
                            let xs: Vec<f64> = verts
                                .iter()
                                .map(|pt| pt["x"].as_f64().unwrap_or(0.0))
                                .collect();
                            let ys: Vec<f64> = verts
                                .iter()
                                .map(|pt| pt["y"].as_f64().unwrap_or(0.0))
                                .collect();
                            if !xs.is_empty() && !ys.is_empty() {
                                let x0 = xs.iter().copied().fold(f64::INFINITY, f64::min) / page_w;
                                let y0 = ys.iter().copied().fold(f64::INFINITY, f64::min) / page_h;
                                let x1 = xs.iter().copied().fold(0.0_f64, f64::max) / page_w;
                                let y1 = ys.iter().copied().fold(0.0_f64, f64::max) / page_h;
                                let conf = wd["confidence"]
                                    .as_f64()
                                    .filter(|c| c.is_finite() && *c > 0.0 && *c <= 1.0)
                                    .unwrap_or(0.0);
                                line_words.push(OcrWordBoxDto {
                                    id: format!("gv-w-{}-{}", lines.len(), line_words.len()),
                                    text: trimmed_word.to_string(),
                                    bbox: clamp_normalized_bbox(x0, y0, x1 - x0, y1 - y0),
                                    confidence: conf,
                                });
                            }
                        }
                    }
                    if ends_line {
                        flush_line(&mut line_words, &mut lines);
                    }
                }
                flush_line(&mut line_words, &mut lines);
            }
        }
    }

    if !lines.is_empty() {
        return finalize_ocr_lines(
            lines,
            provider_id,
            provider_label,
            language_code,
            page_w.round().max(1.0) as u32,
            page_h.round().max(1.0) as u32,
            elapsed_ms,
            "google-vision",
            "real",
        );
    }

    synthesize_ocr_structured(
        fallback_text,
        provider_id,
        provider_label,
        language_code,
        image_width,
        image_height,
        elapsed_ms,
        "google-vision",
    )
}

/// Parses Azure AI Vision Image Analysis `readResult.blocks[].lines[]` into real normalized boxes.
pub fn parse_azure_vision_structured_value(
    v: &Value,
    image_width: u32,
    image_height: u32,
    provider_id: &str,
    provider_label: &str,
    language_code: &str,
    elapsed_ms: u64,
) -> OcrStructuredResultDto {
    let img_w = v["metadata"]["width"]
        .as_f64()
        .filter(|w| *w > 0.0)
        .unwrap_or(image_width.max(1) as f64);
    let img_h = v["metadata"]["height"]
        .as_f64()
        .filter(|h| *h > 0.0)
        .unwrap_or(image_height.max(1) as f64);

    let mut lines: Vec<OcrLineBoxDto> = Vec::new();
    let mut fallback_lines: Vec<String> = Vec::new();

    if let Some(blocks) = v["readResult"]["blocks"].as_array() {
        for block in blocks {
            let Some(arr) = block["lines"].as_array() else {
                continue;
            };
            for ln in arr {
                let text = ln["text"].as_str().unwrap_or("").trim().to_string();
                if text.is_empty() {
                    continue;
                }
                fallback_lines.push(text.clone());
                let Some(poly) = ln["boundingPolygon"].as_array() else {
                    continue;
                };
                let xs: Vec<f64> = poly.iter().filter_map(|p| p["x"].as_f64()).collect();
                let ys: Vec<f64> = poly.iter().filter_map(|p| p["y"].as_f64()).collect();
                if xs.is_empty() || ys.is_empty() {
                    continue;
                }
                let x0 = xs.iter().copied().fold(f64::INFINITY, f64::min) / img_w;
                let y0 = ys.iter().copied().fold(f64::INFINITY, f64::min) / img_h;
                let x1 = xs.iter().copied().fold(0.0_f64, f64::max) / img_w;
                let y1 = ys.iter().copied().fold(0.0_f64, f64::max) / img_h;

                let mut words: Vec<OcrWordBoxDto> = Vec::new();
                let mut conf_sum = 0.0_f64;
                let mut conf_count = 0usize;
                if let Some(words_arr) = ln["words"].as_array() {
                    for wd in words_arr {
                        let wt = wd["text"].as_str().unwrap_or("").trim().to_string();
                        let w_conf = wd["confidence"]
                            .as_f64()
                            .filter(|c| c.is_finite() && *c > 0.0 && *c <= 1.0)
                            .unwrap_or(0.0);
                        if w_conf > 0.0 {
                            conf_sum += w_conf;
                            conf_count += 1;
                        }
                        if wt.is_empty() {
                            continue;
                        }
                        if let Some(wp) = wd["boundingPolygon"].as_array() {
                            let wxs: Vec<f64> = wp.iter().filter_map(|p| p["x"].as_f64()).collect();
                            let wys: Vec<f64> = wp.iter().filter_map(|p| p["y"].as_f64()).collect();
                            if !wxs.is_empty() && !wys.is_empty() {
                                let wx0 = wxs.iter().copied().fold(f64::INFINITY, f64::min) / img_w;
                                let wy0 = wys.iter().copied().fold(f64::INFINITY, f64::min) / img_h;
                                let wx1 = wxs.iter().copied().fold(0.0_f64, f64::max) / img_w;
                                let wy1 = wys.iter().copied().fold(0.0_f64, f64::max) / img_h;
                                words.push(OcrWordBoxDto {
                                    id: format!("az-w-{}-{}", lines.len(), words.len()),
                                    text: wt,
                                    bbox: clamp_normalized_bbox(wx0, wy0, wx1 - wx0, wy1 - wy0),
                                    confidence: w_conf,
                                });
                            }
                        }
                    }
                }

                lines.push(OcrLineBoxDto {
                    id: format!("az-line-{}", lines.len() + 1),
                    line_index: lines.len(),
                    text,
                    bbox: clamp_normalized_bbox(x0, y0, x1 - x0, y1 - y0),
                    confidence: if conf_count > 0 {
                        conf_sum / (conf_count as f64)
                    } else {
                        0.0
                    },
                    words,
                    text_start: 0,
                    text_end: 0,
                });
            }
        }
    }

    if !lines.is_empty() {
        return finalize_ocr_lines(
            lines,
            provider_id,
            provider_label,
            language_code,
            img_w.round().max(1.0) as u32,
            img_h.round().max(1.0) as u32,
            elapsed_ms,
            "azure-vision",
            "real",
        );
    }

    synthesize_ocr_structured(
        &fallback_lines.join("\n"),
        provider_id,
        provider_label,
        language_code,
        image_width,
        image_height,
        elapsed_ms,
        "azure-vision",
    )
}

/// Parses Vision LLM JSON (`{"lines":[{"text":"...","bbox":[x,y,w,h],"confidence":0.95}]}`
/// or Gemini's `box_2d: [ymin, xmin, ymax, xmax]`), tagging VLM geometry as `"estimated"`
/// and falling back to `"synthetic"` (with `confidence: 0.0`) on plain text.
pub fn parse_multimodal_llm_ocr_json(
    raw_text: &str,
    provider_id: &str,
    provider_label: &str,
    language_code: &str,
    image_width: u32,
    image_height: u32,
    elapsed_ms: u64,
    engine_kind: &str,
) -> OcrStructuredResultDto {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return synthesize_ocr_structured(
            "",
            provider_id,
            provider_label,
            language_code,
            image_width,
            image_height,
            elapsed_ms,
            engine_kind,
        );
    }

    let without_prefix = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```JSON"))
        .or_else(|| trimmed.strip_prefix("```"))
        .unwrap_or(trimmed)
        .trim();
    let cleaned = without_prefix
        .strip_suffix("```")
        .unwrap_or(without_prefix)
        .trim();

    if let (Some(start), Some(end)) = (cleaned.find('{'), cleaned.rfind('}')) {
        if end > start {
            if let Ok(parsed) = serde_json::from_str::<Value>(&cleaned[start..=end]) {
                if let Some(arr) = parsed["lines"].as_array() {
                    let mut lines: Vec<OcrLineBoxDto> = Vec::new();
                    for entry in arr {
                        let text = entry["text"].as_str().unwrap_or("").trim().to_string();
                        if text.is_empty() {
                            continue;
                        }
                        let mut bbox_opt: Option<OcrNormalizedBbox> = None;
                        if let Some(b_arr) = entry["bbox"].as_array() {
                            if b_arr.len() == 4 {
                                let vals: Vec<f64> = b_arr.iter().filter_map(|n| n.as_f64()).collect();
                                if vals.len() == 4 {
                                    let scale = if vals.iter().copied().fold(0.0_f64, f64::max) > 1.05 {
                                        1000.0
                                    } else {
                                        1.0
                                    };
                                    bbox_opt = Some(clamp_normalized_bbox(
                                        vals[0] / scale,
                                        vals[1] / scale,
                                        vals[2] / scale,
                                        vals[3] / scale,
                                    ));
                                }
                            }
                        } else if let Some(b2d) = entry["box_2d"].as_array() {
                            if b2d.len() == 4 {
                                let vals: Vec<f64> = b2d.iter().filter_map(|n| n.as_f64()).collect();
                                if vals.len() == 4 {
                                    let scale = if vals.iter().copied().fold(0.0_f64, f64::max) > 1.05 {
                                        1000.0
                                    } else {
                                        1.0
                                    };
                                    let (y_min, x_min, y_max, x_max) =
                                        (vals[0], vals[1], vals[2], vals[3]);
                                    bbox_opt = Some(clamp_normalized_bbox(
                                        x_min / scale,
                                        y_min / scale,
                                        ((x_max - x_min) / scale).max(0.005),
                                        ((y_max - y_min) / scale).max(0.005),
                                    ));
                                }
                            }
                        }
                        if let Some(bbox) = bbox_opt {
                            let conf = entry["confidence"]
                                .as_f64()
                                .filter(|c| c.is_finite() && *c > 0.0 && *c <= 1.0)
                                .unwrap_or(0.0);
                            lines.push(OcrLineBoxDto {
                                id: format!("llm-line-{}", lines.len() + 1),
                                line_index: lines.len(),
                                text,
                                bbox,
                                confidence: conf,
                                words: Vec::new(),
                                text_start: 0,
                                text_end: 0,
                            });
                        }
                    }
                    if !lines.is_empty() {
                        return finalize_ocr_lines(
                            lines,
                            provider_id,
                            provider_label,
                            language_code,
                            image_width,
                            image_height,
                            elapsed_ms,
                            engine_kind,
                            "estimated",
                        );
                    }
                }
            }
        }
    }

    synthesize_ocr_structured(
        cleaned,
        provider_id,
        provider_label,
        language_code,
        image_width,
        image_height,
        elapsed_ms,
        engine_kind,
    )
}

/// Calls OCR.Space with `isOverlayRequired=true` and returns real per-line/per-word
/// bounding boxes normalized to the decoded image dimensions (falling back to WinRT
/// when rate-limited on the default key).
#[allow(clippy::too_many_arguments)]
pub async fn ocr_recognize_png_structured(
    png_bytes: &[u8],
    ocr_lang_code: &str,
    custom_api_key: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
    provider_id: &str,
    provider_label: &str,
    hint_width: u32,
    hint_height: u32,
) -> Result<OcrStructuredResultDto, ExtraServiceError> {
    use image::GenericImageView;
    let started = Instant::now();
    let (img_w, img_h) = match image::load_from_memory(png_bytes) {
        Ok(img) => img.dimensions(),
        Err(_) => (hint_width.max(1), hint_height.max(1)),
    };

    let key_empty = custom_api_key.trim().is_empty() || is_protected_secret(custom_api_key);
    let api_key = if key_empty {
        DEFAULT_OCR_API_KEY
    } else {
        custom_api_key.trim()
    };

    let api_err = if key_empty && default_key_is_rate_limited() {
        OcrApiError::RateLimited("Default OCR API key rate limit reached".into())
    } else {
        match ocr_recognize_png_api_raw(
            png_bytes,
            ocr_lang_code,
            api_key,
            internet,
            proxy,
            health,
            true,
        )
        .await
        {
            Ok((status, body)) => match parse_ocr_space_structured_response(
                status,
                &body,
                img_w,
                img_h,
                provider_id,
                provider_label,
                ocr_lang_code,
                started.elapsed().as_millis() as u64,
            ) {
                Ok(structured) => return Ok(structured),
                Err(e) => {
                    if key_empty && matches!(e, OcrApiError::RateLimited(_)) {
                        mark_default_key_rate_limited();
                    }
                    e
                }
            },
            Err(e) => {
                if key_empty && matches!(e, OcrApiError::RateLimited(_)) {
                    mark_default_key_rate_limited();
                }
                e
            }
        }
    };

    if key_empty || matches!(api_err, OcrApiError::RateLimited(_)) {
        if let Ok(local_res) = ocr_recognize_png_winrt_structured(png_bytes, ocr_lang_code).await {
            return Ok(local_res);
        }
    }

    Err(ExtraServiceError::Ocr(format_ocr_error(&api_err, key_empty)))
}

/// Runs native OS OCR (Windows WinRT, macOS Apple Vision, or Linux Tesseract) returning exact
/// normalized per-line and per-word bounding boxes.
#[cfg(target_os = "windows")]
pub async fn ocr_recognize_png_winrt_structured(
    png_bytes: &[u8],
    ocr_lang_code: &str,
) -> Result<OcrStructuredResultDto, String> {
    use image::GenericImageView;
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let started = Instant::now();

    let (orig_w, orig_h) = match image::load_from_memory(png_bytes) {
        Ok(img) => img.dimensions(),
        Err(_) => (1000, 1000),
    };

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = std::env::temp_dir().join(format!("hibi_ocr_box_{}_{}.png", std::process::id(), nanos));
    std::fs::write(&tmp_path, png_bytes).map_err(|e| e.to_string())?;
    let _cleanup = TempFileCleanup(tmp_path.clone());

    let want_tag = ocr_lang_to_winrt_tag(ocr_lang_code).to_string();
    let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$imgPath = $env:HIBI_OCR_IMG
$want = $env:HIBI_OCR_LANG
if ([string]::IsNullOrWhiteSpace($imgPath) -or !(Test-Path -LiteralPath $imgPath)) {
  Write-Output '__HIBI_OCR_ERR__:Missing temp image'
  exit 0
}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function AwaitWinRT($op, $resultType) {
    $m = $asTaskGeneric.MakeGenericMethod($resultType)
    $t = $m.Invoke($null, @($op))
    $t.Wait()
    return $t.Result
  }
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
  $null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]

  $avail = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  $chosen = $null
  $wantBase = ($want -split '-')[0]
  foreach ($l in $avail) {
    if ($l.LanguageTag -ieq $want) { $chosen = $l; break }
  }
  if ($chosen -eq $null) {
    foreach ($l in $avail) {
      if ($l.LanguageTag -ieq $wantBase -or $l.LanguageTag.StartsWith($wantBase + '-', [System.StringComparison]::OrdinalIgnoreCase)) {
        $chosen = $l; break
      }
    }
  }
  $engine = $null
  if ($chosen -ne $null) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($chosen) }
  if ($engine -eq $null) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if ($engine -eq $null -and $avail.Count -gt 0) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($avail[0]) }
  if ($engine -eq $null) {
    Write-Output '__HIBI_OCR_ERR__:No Windows OCR recognizer language installed'
    exit 0
  }

  $file = AwaitWinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
  $stream = AwaitWinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = AwaitWinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sbmp = AwaitWinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $wImg = [double][Math]::Max(1, $sbmp.PixelWidth)
    $hImg = [double][Math]::Max(1, $sbmp.PixelHeight)
    $res = AwaitWinRT ($engine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
    $outLines = @()
    if ($res -ne $null) {
      foreach ($ln in $res.Lines) {
        if (-not $ln.Text) { continue }
        $minX = 1e9; $minY = 1e9; $maxX = 0.0; $maxY = 0.0
        $wArr = @()
        foreach ($wd in $ln.Words) {
          $r = $wd.BoundingRect
          if ($r.X -lt $minX) { $minX = $r.X }
          if ($r.Y -lt $minY) { $minY = $r.Y }
          if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
          if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
          $wArr += @{ text = $wd.Text; x = ($r.X / $wImg); y = ($r.Y / $hImg); w = ($r.Width / $wImg); h = ($r.Height / $hImg) }
        }
        if ($minX -lt 1e8) {
          $outLines += @{
            text = $ln.Text
            x = ($minX / $wImg)
            y = ($minY / $hImg)
            w = (($maxX - $minX) / $wImg)
            h = (($maxY - $minY) / $hImg)
            words = $wArr
          }
        }
      }
    }
    $payload = @{ width = [int]$wImg; height = [int]$hImg; lines = $outLines }
    Write-Output ($payload | ConvertTo-Json -Depth 6 -Compress)
  } finally {
    $stream.Dispose()
  }
} catch {
  Write-Output ('__HIBI_OCR_ERR__:' + $_.Exception.Message)
}
"#;
    let utf16: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
    let img_env = tmp_path.to_string_lossy().to_string();

    let output = tokio::task::spawn_blocking(move || {
        std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-EncodedCommand",
                &encoded,
            ])
            .env("HIBI_OCR_IMG", &img_env)
            .env("HIBI_OCR_LANG", &want_tag)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if let Some(err) = stdout.strip_prefix("__HIBI_OCR_ERR__:") {
        return Err(err.trim().to_string());
    }
    let val: serde_json::Value =
        serde_json::from_str(&stdout).map_err(|e| format!("Failed to parse WinRT OCR JSON: {e}"))?;
    let width = val.get("width").and_then(|v| v.as_u64()).unwrap_or(orig_w as u64) as u32;
    let height = val.get("height").and_then(|v| v.as_u64()).unwrap_or(orig_h as u64) as u32;
    let arr = val
        .get("lines")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut lines = Vec::new();
    let mut parts = Vec::new();
    let mut cursor: usize = 0;

    for (idx, item) in arr.iter().enumerate() {
        let text = item
            .get("text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if text.is_empty() {
            continue;
        }
        let x = item.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 0.995);
        let y = item.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 0.995);
        let w = item.get("w").and_then(|v| v.as_f64()).unwrap_or(0.1).clamp(0.005, 1.0 - x);
        let h = item.get("h").and_then(|v| v.as_f64()).unwrap_or(0.03).clamp(0.005, 1.0 - y);

        let mut words = Vec::new();
        if let Some(w_arr) = item.get("words").and_then(|v| v.as_array()) {
            for (wi, wd) in w_arr.iter().enumerate() {
                let wt = wd.get("text").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                if wt.is_empty() {
                    continue;
                }
                let wx = wd.get("x").and_then(|v| v.as_f64()).unwrap_or(x).clamp(0.0, 0.995);
                let wy = wd.get("y").and_then(|v| v.as_f64()).unwrap_or(y).clamp(0.0, 0.995);
                let ww = wd.get("w").and_then(|v| v.as_f64()).unwrap_or(0.05).clamp(0.005, 1.0 - wx);
                let wh = wd.get("h").and_then(|v| v.as_f64()).unwrap_or(h).clamp(0.005, 1.0 - wy);
                words.push(OcrWordBoxDto {
                    id: format!("winrt-w-{idx}-{wi}"),
                    text: wt,
                    bbox: OcrNormalizedBbox { x: wx, y: wy, w: ww, h: wh },
                    confidence: 0.0,
                });
            }
        }

        let char_len = text.encode_utf16().count();
        lines.push(OcrLineBoxDto {
            id: format!("winrt-line-{}", idx + 1),
            line_index: lines.len(),
            text: text.clone(),
            bbox: OcrNormalizedBbox { x, y, w, h },
            confidence: 0.0,
            words,
            text_start: cursor,
            text_end: cursor + char_len,
        });
        parts.push(text);
        cursor += char_len + 1;
    }

    Ok(OcrStructuredResultDto {
        text: parts.join("\n"),
        lines,
        provider_id: "native".to_string(),
        provider_label: "Sistema (WinRT OCR)".to_string(),
        language_code: ocr_lang_code.to_string(),
        image_width: width.max(1),
        image_height: height.max(1),
        elapsed_ms: (started.elapsed().as_millis() as u64).max(1),
        engine_kind: "winrt".to_string(),
        geometry_source: "real".to_string(),
    })
}

#[cfg(not(target_os = "windows"))]
fn prepare_ocr_png_bytes(png_bytes: &[u8]) -> (Vec<u8>, u32, u32) {
    match image::load_from_memory(png_bytes) {
        Ok(dyn_img) => {
            let rgba = dyn_img.to_rgba8();
            let (w, h) = rgba.dimensions();
            if (w < 300 || h < 100)
                && w.saturating_mul(2) <= 4000
                && h.saturating_mul(2) <= 4000
            {
                let nw = w * 2;
                let nh = h * 2;
                let upscaled = image::imageops::resize(
                    &rgba,
                    nw,
                    nh,
                    image::imageops::FilterType::CatmullRom,
                );
                let mut out = Vec::new();
                if image::codecs::png::PngEncoder::new(&mut out)
                    .write_image(&upscaled, nw, nh, image::ExtendedColorType::Rgba8)
                    .is_ok()
                {
                    return (out, nw.max(1), nh.max(1));
                }
            }
            (png_bytes.to_vec(), w.max(1), h.max(1))
        }
        Err(_) => (png_bytes.to_vec(), 1000, 1000),
    }
}

#[cfg(target_os = "macos")]
fn map_ocr_code_to_apple_vision_langs(code: &str) -> String {
    match code.trim().to_ascii_lowercase().as_str() {
        "por" | "pt" | "pt-br" | "pt-pt" => "pt-BR,pt-PT,en-US",
        "spa" | "es" => "es-ES,en-US",
        "fre" | "fra" | "fr" => "fr-FR,en-US",
        "ger" | "deu" | "de" => "de-DE,en-US",
        "ita" | "it" => "it-IT,en-US",
        "jpn" | "ja" => "ja-JP,en-US",
        "kor" | "ko" => "ko-KR,en-US",
        "chs" | "chi_sim" | "zh-cn" | "zh-hans" => "zh-Hans,en-US",
        "cht" | "chi_tra" | "zh-tw" | "zh-hant" => "zh-Hant,en-US",
        "rus" | "ru" => "ru-RU,en-US",
        "ukr" | "uk" => "uk-UA,en-US",
        "ara" | "ar" => "ar-SA,en-US",
        "dut" | "nld" | "nl" => "nl-NL,en-US",
        "pol" | "pl" => "pl-PL,en-US",
        "tur" | "tr" => "tr-TR,en-US",
        "swe" | "sv" => "sv-SE,en-US",
        "nor" | "nb" | "no" => "nb-NO,en-US",
        "dan" | "da" => "da-DK,en-US",
        "fin" | "fi" => "fi-FI,en-US",
        "ces" | "cze" | "cs" => "cs-CZ,en-US",
        "vie" | "vi" => "vi-VN,en-US",
        "tha" | "th" => "th-TH,en-US",
        _ => "en-US,pt-BR",
    }
    .to_string()
}

/// Runs native macOS Apple Vision (`VNRecognizeTextRequest`) returning real normalized bounding boxes.
#[cfg(target_os = "macos")]
pub async fn ocr_recognize_png_winrt_structured(
    png_bytes: &[u8],
    ocr_lang_code: &str,
) -> Result<OcrStructuredResultDto, String> {
    let started = Instant::now();
    let (prepared, img_w, img_h) = prepare_ocr_png_bytes(png_bytes);

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = std::env::temp_dir().join(format!(
        "hibi_vision_ocr_{}_{}.png",
        std::process::id(),
        nanos
    ));
    std::fs::write(&tmp_path, &prepared).map_err(|e| e.to_string())?;
    let _cleanup = TempFileCleanup(tmp_path.clone());

    let vision_langs = map_ocr_code_to_apple_vision_langs(ocr_lang_code);
    let img_env = tmp_path.to_string_lossy().to_string();

    let swift_script = r#"
import Foundation
import Vision
import ImageIO

let env = ProcessInfo.processInfo.environment
guard let imgPath = env["HIBI_OCR_IMG"], !imgPath.isEmpty else {
    fputs("Missing HIBI_OCR_IMG\n", stderr)
    exit(2)
}
let url = URL(fileURLWithPath: imgPath)
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cgImg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
    fputs("Failed to decode image\n", stderr)
    exit(3)
}

var linesOut: [[String: Any]] = []
let request = VNRecognizeTextRequest { req, err in
    if let err = err {
        fputs("Vision error: \(err.localizedDescription)\n", stderr)
        return
    }
    guard let obs = req.results as? [VNRecognizedTextObservation] else { return }
    for item in obs {
        guard let top = item.topCandidates(1).first else { continue }
        let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { continue }
        let b = item.boundingBox
        var wordsOut: [[String: Any]] = []
        var idx = text.startIndex
        while idx < text.endIndex {
            while idx < text.endIndex && text[idx].isWhitespace {
                idx = text.index(after: idx)
            }
            if idx >= text.endIndex { break }
            var end = idx
            while end < text.endIndex && !text[end].isWhitespace {
                end = text.index(after: end)
            }
            let wordStr = String(text[idx..<end])
            if let wb = try? top.boundingBox(for: idx..<end)?.boundingBox {
                wordsOut.append([
                    "text": wordStr,
                    "x": Double(wb.origin.x),
                    "y": Double(wb.origin.y),
                    "w": Double(wb.size.width),
                    "h": Double(wb.size.height),
                    "confidence": Double(top.confidence)
                ])
            }
            idx = end
        }
        linesOut.append([
            "text": text,
            "x": Double(b.origin.x),
            "y": Double(b.origin.y),
            "w": Double(b.size.width),
            "h": Double(b.size.height),
            "confidence": Double(top.confidence),
            "words": wordsOut
        ])
    }
}
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
if #available(macOS 13.0, *) {
    request.automaticallyDetectsLanguage = true
}
if let langsRaw = env["HIBI_OCR_LANGS"], !langsRaw.isEmpty {
    let langs = langsRaw.split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    if !langs.isEmpty {
        request.recognitionLanguages = langs
    }
}

let handler = VNImageRequestHandler(cgImage: cgImg, options: [:])
do {
    try handler.perform([request])
} catch {
    fputs("Vision perform error: \(error.localizedDescription)\n", stderr)
    exit(4)
}

let payload: [String: Any] = [
    "width": cgImg.width,
    "height": cgImg.height,
    "lines": linesOut
]
if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
   let json = String(data: data, encoding: .utf8) {
    print(json)
}
"#;

    let output = tokio::task::spawn_blocking(move || {
        std::process::Command::new("/usr/bin/swift")
            .args(["-e", swift_script])
            .env("HIBI_OCR_IMG", &img_env)
            .env("HIBI_OCR_LANGS", &vision_langs)
            .output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("macOS Vision OCR unavailable (/usr/bin/swift): {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "Failed to run macOS Vision OCR".to_string()
        } else {
            stderr
        });
    }

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let val: serde_json::Value = serde_json::from_str(&stdout)
        .map_err(|e| format!("Failed to parse macOS Vision OCR JSON: {e}"))?;
    let width = val.get("width").and_then(|v| v.as_u64()).unwrap_or(img_w as u64) as u32;
    let height = val.get("height").and_then(|v| v.as_u64()).unwrap_or(img_h as u64) as u32;
    let mut raw_lines = val
        .get("lines")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    // Sort top-to-bottom after flipping Vision's bottom-left Y coordinate.
    raw_lines.sort_by(|a, b| {
        let ay = 1.0
            - a.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0)
            - a.get("h").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let by = 1.0
            - b.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0)
            - b.get("h").and_then(|v| v.as_f64()).unwrap_or(0.0);
        ay.partial_cmp(&by).unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut lines = Vec::new();
    let mut parts = Vec::new();
    let mut cursor: usize = 0;

    for (idx, item) in raw_lines.iter().enumerate() {
        let text = item
            .get("text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if text.is_empty() {
            continue;
        }
        let vx = item.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let vy_bl = item.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let vw = item.get("w").and_then(|v| v.as_f64()).unwrap_or(0.1);
        let vh = item.get("h").and_then(|v| v.as_f64()).unwrap_or(0.03);
        let x = vx.clamp(0.0, 0.995);
        let y = (1.0 - vy_bl - vh).clamp(0.0, 0.995);
        let w = vw.clamp(0.005, 1.0 - x);
        let h = vh.clamp(0.005, 1.0 - y);
        let conf = item
            .get("confidence")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
            .clamp(0.0, 1.0) as f64;

        let mut words = Vec::new();
        if let Some(w_arr) = item.get("words").and_then(|v| v.as_array()) {
            for (wi, wd) in w_arr.iter().enumerate() {
                let wt = wd
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if wt.is_empty() {
                    continue;
                }
                let wx = wd.get("x").and_then(|v| v.as_f64()).unwrap_or(x).clamp(0.0, 0.995);
                let wy_bl = wd.get("y").and_then(|v| v.as_f64()).unwrap_or(vy_bl);
                let wh_raw = wd.get("h").and_then(|v| v.as_f64()).unwrap_or(vh);
                let wy = (1.0 - wy_bl - wh_raw).clamp(0.0, 0.995);
                let ww = wd.get("w").and_then(|v| v.as_f64()).unwrap_or(0.05).clamp(0.005, 1.0 - wx);
                let wh = wh_raw.clamp(0.005, 1.0 - wy);
                let wc = wd
                    .get("confidence")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(conf)
                    .clamp(0.0, 1.0);
                words.push(OcrWordBoxDto {
                    id: format!("vision-w-{idx}-{wi}"),
                    text: wt,
                    bbox: OcrNormalizedBbox {
                        x: wx,
                        y: wy,
                        w: ww,
                        h: wh,
                    },
                    confidence: wc,
                });
            }
        }

        let char_len = text.encode_utf16().count();
        lines.push(OcrLineBoxDto {
            id: format!("vision-line-{}", idx + 1),
            line_index: lines.len(),
            text: text.clone(),
            bbox: OcrNormalizedBbox { x, y, w, h },
            confidence: conf,
            words,
            text_start: cursor,
            text_end: cursor + char_len,
        });
        parts.push(text);
        cursor += char_len + 1;
    }

    Ok(OcrStructuredResultDto {
        text: parts.join("\n"),
        lines,
        provider_id: "native".to_string(),
        provider_label: "Sistema (macOS Vision)".to_string(),
        language_code: ocr_lang_code.to_string(),
        image_width: width.max(1),
        image_height: height.max(1),
        elapsed_ms: (started.elapsed().as_millis() as u64).max(1),
        engine_kind: "macos-vision".to_string(),
        geometry_source: "real".to_string(),
    })
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn map_ocr_code_to_tesseract_lang(code: &str) -> &'static str {
    match code.trim().to_ascii_lowercase().as_str() {
        "por" | "pt" | "pt-br" | "pt-pt" => "por",
        "spa" | "es" => "spa",
        "fre" | "fra" | "fr" => "fra",
        "ger" | "deu" | "de" => "deu",
        "ita" | "it" => "ita",
        "jpn" | "ja" => "jpn",
        "kor" | "ko" => "kor",
        "chs" | "chi_sim" | "zh-cn" | "zh-hans" => "chi_sim",
        "cht" | "chi_tra" | "zh-tw" | "zh-hant" => "chi_tra",
        "rus" | "ru" => "rus",
        "ukr" | "uk" => "ukr",
        "ara" | "ar" => "ara",
        "dut" | "nld" | "nl" => "nld",
        "gre" | "ell" | "el" => "ell",
        "cze" | "ces" | "cs" => "ces",
        "rum" | "ron" | "ro" => "ron",
        "pol" | "pl" => "pol",
        "tur" | "tr" => "tur",
        "swe" | "sv" => "swe",
        "nor" | "nb" | "no" => "nor",
        "dan" | "da" => "dan",
        "fin" | "fi" => "fin",
        "hun" | "hu" => "hun",
        "bul" | "bg" => "bul",
        "hrv" | "hr" => "hrv",
        "srp" | "sr" => "srp",
        "slk" | "sk" => "slk",
        "slv" | "sl" => "slv",
        "vie" | "vi" => "vie",
        "tha" | "th" => "tha",
        "heb" | "he" => "heb",
        "ind" | "id" => "ind",
        _ => "eng",
    }
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn is_safe_tesseract_lang_tag(lang: &str) -> bool {
    !lang.is_empty()
        && lang.len() <= 32
        && !lang.starts_with('-')
        && lang
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '+' || c == '-')
}

/// Runs native Linux Tesseract CLI (`tesseract --oem 1 --psm 3 tsv`) returning exact
/// normalized per-line and per-word bounding boxes and real word confidence scores.
#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
pub async fn ocr_recognize_png_winrt_structured(
    png_bytes: &[u8],
    ocr_lang_code: &str,
) -> Result<OcrStructuredResultDto, String> {
    use std::collections::BTreeMap;

    let started = Instant::now();
    let (prepared, img_w, img_h) = prepare_ocr_png_bytes(png_bytes);

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = std::env::temp_dir().join(format!(
        "hibi_tess_ocr_{}_{}.png",
        std::process::id(),
        nanos
    ));
    std::fs::write(&tmp_path, &prepared).map_err(|e| e.to_string())?;
    let _cleanup = TempFileCleanup(tmp_path.clone());

    let want = map_ocr_code_to_tesseract_lang(ocr_lang_code).to_string();
    let tmp_for_task = tmp_path.clone();

    let (chosen_lang, tsv_stdout) = tokio::task::spawn_blocking(move || -> Result<(String, String), String> {
        let list_out = std::process::Command::new("tesseract")
            .arg("--list-langs")
            .output()
            .map_err(|e| format!("Tesseract CLI not found in PATH: {e}"))?;
        let mut installed = Vec::new();
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&list_out.stdout),
            String::from_utf8_lossy(&list_out.stderr)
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
            if is_safe_tesseract_lang_tag(t) {
                installed.push(t.to_string());
            }
        }

        let chosen = if installed.iter().any(|l| l.eq_ignore_ascii_case(&want)) {
            want.clone()
        } else if installed.iter().any(|l| l.eq_ignore_ascii_case("eng")) {
            "eng".to_string()
        } else if let Some(first) = installed.first() {
            first.clone()
        } else {
            want.clone()
        };

        if !is_safe_tesseract_lang_tag(&chosen) {
            return Err("Invalid Tesseract language code".to_string());
        }

        let out = std::process::Command::new("tesseract")
            .arg(&tmp_for_task)
            .arg("stdout")
            .args(["-l", &chosen, "--oem", "1", "--psm", "3", "tsv"])
            .output()
            .map_err(|e| format!("Failed to run tesseract: {e}"))?;

        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                "Tesseract OCR returned an error".to_string()
            } else {
                stderr
            });
        }
        Ok((chosen, String::from_utf8_lossy(&out.stdout).to_string()))
    })
    .await
    .map_err(|e| e.to_string())??;

    let fw = (img_w.max(1)) as f64;
    let fh = (img_h.max(1)) as f64;

    struct RawWord {
        text: String,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
        conf: f64,
    }

    let mut groups: BTreeMap<(i32, i32, i32, i32), Vec<RawWord>> = BTreeMap::new();
    for line in tsv_stdout.lines().skip(1) {
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 12 {
            continue;
        }
        if cols[0].trim() != "5" {
            continue;
        }
        let text = cols[11..].join("\t").trim().to_string();
        if text.is_empty() {
            continue;
        }
        let page: i32 = cols[1].parse().unwrap_or(1);
        let block: i32 = cols[2].parse().unwrap_or(0);
        let par: i32 = cols[3].parse().unwrap_or(0);
        let line_num: i32 = cols[4].parse().unwrap_or(0);
        let left: f64 = cols[6].parse().unwrap_or(0.0);
        let top: f64 = cols[7].parse().unwrap_or(0.0);
        let width: f64 = cols[8].parse().unwrap_or(0.0);
        let height: f64 = cols[9].parse().unwrap_or(0.0);
        let conf_raw: f64 = cols[10].parse().unwrap_or(-1.0);
        let conf = if conf_raw >= 0.0 {
            (conf_raw / 100.0).clamp(0.0, 1.0)
        } else {
            0.0
        };
        groups
            .entry((page, block, par, line_num))
            .or_default()
            .push(RawWord {
                text,
                left,
                top,
                width,
                height,
                conf,
            });
    }

    let mut lines = Vec::new();
    let mut parts = Vec::new();
    let mut cursor: usize = 0;

    for (idx, (_, raw_words)) in groups.into_iter().enumerate() {
        if raw_words.is_empty() {
            continue;
        }
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = 0.0f64;
        let mut max_y = 0.0f64;
        let mut conf_sum = 0.0_f64;
        let mut conf_count = 0usize;
        let mut words = Vec::with_capacity(raw_words.len());
        let mut text_parts = Vec::with_capacity(raw_words.len());

        for (wi, rw) in raw_words.into_iter().enumerate() {
            min_x = min_x.min(rw.left);
            min_y = min_y.min(rw.top);
            max_x = max_x.max(rw.left + rw.width);
            max_y = max_y.max(rw.top + rw.height);
            if rw.conf > 0.0 {
                conf_sum += rw.conf;
                conf_count += 1;
            }
            let wx = (rw.left / fw).clamp(0.0, 0.995);
            let wy = (rw.top / fh).clamp(0.0, 0.995);
            let ww = (rw.width / fw).clamp(0.005, 1.0 - wx);
            let wh = (rw.height / fh).clamp(0.005, 1.0 - wy);
            text_parts.push(rw.text.clone());
            words.push(OcrWordBoxDto {
                id: format!("tess-w-{idx}-{wi}"),
                text: rw.text,
                bbox: OcrNormalizedBbox {
                    x: wx,
                    y: wy,
                    w: ww,
                    h: wh,
                },
                confidence: rw.conf,
            });
        }

        let line_text = text_parts.join(" ");
        let lx = (min_x / fw).clamp(0.0, 0.995);
        let ly = (min_y / fh).clamp(0.0, 0.995);
        let lw = ((max_x - min_x) / fw).clamp(0.005, 1.0 - lx);
        let lh = ((max_y - min_y) / fh).clamp(0.005, 1.0 - ly);
        let line_conf = if conf_count > 0 {
            conf_sum / (conf_count as f64)
        } else {
            0.0
        };
        let char_len = line_text.encode_utf16().count();
        lines.push(OcrLineBoxDto {
            id: format!("tess-line-{}", idx + 1),
            line_index: lines.len(),
            text: line_text.clone(),
            bbox: OcrNormalizedBbox {
                x: lx,
                y: ly,
                w: lw,
                h: lh,
            },
            confidence: line_conf,
            words,
            text_start: cursor,
            text_end: cursor + char_len,
        });
        parts.push(line_text);
        cursor += char_len + 1;
    }

    Ok(OcrStructuredResultDto {
        text: parts.join("\n"),
        lines,
        provider_id: "native".to_string(),
        provider_label: format!("Sistema (Tesseract {chosen_lang})"),
        language_code: ocr_lang_code.to_string(),
        image_width: img_w.max(1),
        image_height: img_h.max(1),
        elapsed_ms: (started.elapsed().as_millis() as u64).max(1),
        engine_kind: "linux-tesseract".to_string(),
        geometry_source: "real".to_string(),
    })
}

/// Recognizes a single phrase from the default microphone using Windows `System.Speech`.
/// Returns `Err("NO_MIC")` when no recognizer/microphone is available.
#[cfg(target_os = "windows")]
pub async fn recognize_speech_once(lang_code: &str) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let culture: String = lang_code
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    let script = format!(
        r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
try {{
  $want = '{culture}'
  $info = $null
  foreach ($r in [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()) {{
    if ($r.Culture.Name -ieq $want -or $r.Culture.TwoLetterISOLanguageName -ieq $want.Split('-')[0]) {{ $info = $r; break }}
  }}
  if ($info -eq $null) {{ $info = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Select-Object -First 1 }}
  if ($info -eq $null) {{ Write-Output '__HIBI_NO_MIC__'; exit 0 }}
  $e = New-Object System.Speech.Recognition.SpeechRecognitionEngine($info)
  $e.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  try {{ $e.SetInputToDefaultAudioDevice() }} catch {{ Write-Output '__HIBI_NO_MIC__'; exit 0 }}
  $res = $e.Recognize([TimeSpan]::FromSeconds(8))
  if ($res -ne $null) {{ Write-Output $res.Text }}
}} catch {{ Write-Output '__HIBI_NO_MIC__' }}
"#
    );
    let utf16: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);

    let output = tokio::task::spawn_blocking(move || {
        std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-EncodedCommand",
                &encoded,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.contains("__HIBI_NO_MIC__") {
        return Err("NO_MIC".to_string());
    }
    Ok(text)
}

#[cfg(not(target_os = "windows"))]
pub async fn recognize_speech_once(_lang_code: &str) -> Result<String, String> {
    Err("NO_MIC".to_string())
}

/// Renders an XDXF `<ar>...</ar>` article into HTML following `Resources/XdxfArticle.xslt`.
pub fn render_xdxf_article_html(xml_article: &str) -> Result<String, ExtraServiceError> {
    let wrapped = if xml_article.trim_start().starts_with("<ar") {
        xml_article.to_string()
    } else {
        format!("<ar>{xml_article}</ar>")
    };
    let doc = Document::parse(&wrapped)?;
    let mut out = String::from("<div class=\"xdxf-article\">");
    render_node(doc.root_element(), &mut out);
    out.push_str("</div>");
    Ok(out)
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn render_node(node: Node<'_, '_>, out: &mut String) {
    if node.is_text() {
        if let Some(t) = node.text() {
            out.push_str(&html_escape(t));
        }
        return;
    }
    if !node.is_element() {
        for child in node.children() {
            render_node(child, out);
        }
        return;
    }

    let tag = node.tag_name().name();
    match tag {
        "ar" => {
            for child in node.children() {
                render_node(child, out);
            }
        }
        "k" => {
            out.push_str("<div class=\"xdxf-k\"><b>");
            for child in node.children() {
                render_node(child, out);
            }
            out.push_str("</b></div>");
        }
        "tr" => {
            out.push_str(" <span class=\"xdxf-tr\">[");
            for child in node.children() {
                render_node(child, out);
            }
            out.push_str("]</span> ");
        }
        "kref" => {
            let word = node.text().unwrap_or("").trim();
            let _ = write!(out, "<a href=\"qtdp:{}\">", html_escape(word));
            for child in node.children() {
                render_node(child, out);
            }
            out.push_str("</a>");
        }
        "iref" => {
            let href = node.attribute("href").unwrap_or("").trim();
            let _ = write!(
                out,
                "<a href=\"{}\" target=\"_blank\" rel=\"noopener\">",
                html_escape(href)
            );
            for child in node.children() {
                render_node(child, out);
            }
            out.push_str("</a>");
        }
        "ex" => {
            out.push_str("<div class=\"xdxf-ex\"><i>");
            for child in node.children() {
                render_node(child, out);
            }
            out.push_str("</i></div>");
        }
        "c" => {
            if let Some(color) = node.attribute("c") {
                let _ = write!(out, "<span style=\"color:{}\">", html_escape(color));
                for child in node.children() {
                    render_node(child, out);
                }
                out.push_str("</span>");
            } else {
                for child in node.children() {
                    render_node(child, out);
                }
            }
        }
        "b" | "i" | "u" | "sub" | "sup" => {
            let _ = write!(out, "<{tag}>");
            for child in node.children() {
                render_node(child, out);
            }
            let _ = write!(out, "</{tag}>");
        }
        "blockquote" => {
            out.push_str("<blockquote>");
            for child in node.children() {
                render_node(child, out);
            }
            out.push_str("</blockquote>");
        }
        "abr" => {
            out.push_str("<span class=\"xdxf-abr\"><i>");
            for child in node.children() {
                render_node(child, out);
            }
            out.push_str("</i></span>");
        }
        "br" => out.push_str("<br>"),
        _ => {
            for child in node.children() {
                render_node(child, out);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgba};

    #[test]
    fn renders_xdxf_article_with_qtdp_links() {
        let xml = r#"<ar><k>test</k><tr>test</tr><blockquote><ex>This is a <kref>sample</kref>.</ex></blockquote></ar>"#;
        let html = render_xdxf_article_html(xml).expect("xdxf render");
        assert!(html.contains("<b>test</b>"));
        assert!(html.contains("[test]"));
        assert!(html.contains(r#"href="qtdp:sample""#));
    }

    #[test]
    fn parse_ocr_space_response_detects_429_and_errors() {
        let err_429 = parse_ocr_space_response(
            429,
            r#"{"error":"E557: Monthly E1+E2 conversion limit reached (25000)","used":25000,"limit":25000}"#,
        );
        assert!(matches!(err_429, Err(OcrApiError::RateLimited(_))));

        let err_proc = parse_ocr_space_response(
            200,
            r#"{"IsErroredOnProcessing":true,"ErrorMessage":["Invalid API key"],"ParsedResults":[]}"#,
        );
        assert!(matches!(err_proc, Err(OcrApiError::Other(_))));

        let ok = parse_ocr_space_response(
            200,
            r#"{"IsErroredOnProcessing":false,"OCRExitCode":1,"ParsedResults":[{"ParsedText":"Hello\r\nWorld"}]}"#,
        );
        assert_eq!(ok.unwrap(), "Hello\r\nWorld");
    }

    #[test]
    fn synthesize_marks_geometry_synthetic_without_fake_confidence() {
        let dto = synthesize_ocr_structured(
            "Linha um\nLinha dois",
            "byok:mistral",
            "Mistral OCR",
            "por",
            800,
            600,
            42,
            "mistral-ocr",
        );
        assert_eq!(dto.geometry_source, "synthetic");
        assert_eq!(dto.lines.len(), 2);
        assert_eq!(dto.lines[0].confidence, 0.0);
        assert_eq!(dto.lines[1].confidence, 0.0);
        assert!(dto.lines[0].id.starts_with("synth-line-"));
    }

    #[test]
    fn parse_ocr_space_structured_extracts_real_overlay_and_falls_back_cleanly() {
        let with_overlay = r##"{
            "IsErroredOnProcessing": false,
            "OCRExitCode": 1,
            "ParsedResults": [{
                "ParsedText": "Invoice #42",
                "TextOverlay": {
                    "Lines": [{
                        "LineText": "Invoice #42",
                        "Words": [
                            {"WordText": "Invoice", "Left": 100, "Top": 50, "Width": 150, "Height": 30},
                            {"WordText": "#42", "Left": 260, "Top": 50, "Width": 60, "Height": 30}
                        ]
                    }]
                }
            }]
        }"##;
        let real = parse_ocr_space_structured_response(
            200,
            with_overlay,
            1000,
            500,
            "ocr-space-default",
            "OCR.Space",
            "eng",
            25,
        )
        .expect("real overlay parse");
        assert_eq!(real.geometry_source, "real");
        assert_eq!(real.lines.len(), 1);
        assert_eq!(real.lines[0].bbox.x, 0.1);
        assert_eq!(real.lines[0].bbox.w, 0.22);
        assert_eq!(real.lines[0].confidence, 0.0);

        let no_overlay = r#"{"IsErroredOnProcessing":false,"OCRExitCode":1,"ParsedResults":[{"ParsedText":"Only plain text"}]}"#;
        let synth = parse_ocr_space_structured_response(
            200,
            no_overlay,
            1000,
            500,
            "ocr-space-default",
            "OCR.Space",
            "eng",
            25,
        )
        .expect("fallback parse");
        assert_eq!(synth.geometry_source, "synthetic");
        assert_eq!(synth.lines[0].confidence, 0.0);
    }

    #[test]
    fn parse_multimodal_llm_ocr_json_supports_bbox_box2d_and_synthetic_fallback() {
        let vlm = parse_multimodal_llm_ocr_json(
            r#"```json
            {"lines":[{"text":"Header","bbox":[100,50,400,60],"confidence":0.97},{"text":"Gemini","box_2d":[200,100,280,600]}]}
            ```"#,
            "byok:vlm",
            "Vision LLM",
            "eng",
            1000,
            500,
            88,
            "ai-vision",
        );
        assert_eq!(vlm.geometry_source, "estimated");
        assert_eq!(vlm.lines.len(), 2);
        assert_eq!(vlm.lines[0].bbox.x, 0.1);
        assert_eq!(vlm.lines[0].confidence, 0.97);
        assert_eq!(vlm.lines[1].bbox.x, 0.1);
        assert_eq!(vlm.lines[1].bbox.y, 0.2);
        assert_eq!(vlm.lines[1].bbox.w, 0.5);
        assert_eq!(vlm.lines[1].confidence, 0.0);

        let fallback = parse_multimodal_llm_ocr_json(
            "Plain text response without JSON",
            "byok:vlm",
            "Vision LLM",
            "eng",
            1000,
            500,
            40,
            "ai-vision",
        );
        assert_eq!(fallback.geometry_source, "synthetic");
        assert_eq!(fallback.lines[0].confidence, 0.0);
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn winrt_ocr_executes_cleanly_on_png() {
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_pixel(64, 32, Rgba([255, 255, 255, 255]));
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&img, 64, 32, image::ExtendedColorType::Rgba8)
            .expect("encode blank png");
        let res = ocr_recognize_png_winrt(&png, "eng").await;
        assert!(res.is_ok(), "WinRT OCR failed unexpectedly: {:?}", res);
    }
}
