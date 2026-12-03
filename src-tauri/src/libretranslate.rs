use crate::config::{InternetOptions, ProxyOptions};
use crate::resilience::{execute_resilient_request, ResilienceContext};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Instant;

pub const LIBRETRANSLATE_SERVICE_ID: i32 = 33;
pub const LIBRETRANSLATE_MAX_CHUNK_CHARS: usize = 4_500;
pub const LIBRETRANSLATE_MAX_BATCH_ITEMS: usize = 12;
pub const LIBRETRANSLATE_MAX_BATCH_CHARS: usize = 12_000;

pub const DEFAULT_LIBRETRANSLATE_PUBLIC_MIRRORS: &[&str] = &[
    "https://translate.fedilab.app",
    "https://lt.vern.cc",
    "https://translate.terraprint.co",
    "https://libretranslate.de",
    "https://libretranslate.com",
];

const LIBRETRANSLATE_USER_AGENT: &str = "Hibi-Desktop/1.0 (+https://github.com/hibi-app/hibi)";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibreTranslateResultDto {
    pub translation: String,
    pub detected_source_lang: String,
    pub target_lang: String,
    pub alternatives: Vec<String>,
    pub endpoint_used: String,
    pub chunks: usize,
    pub elapsed_ms: u64,
    pub attempts: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibreTranslateConnectionTestDto {
    pub ok: bool,
    pub instance_url: String,
    pub language_count: usize,
    pub latency_ms: u64,
    pub message: String,
}

fn is_loopback_or_private_host(host: &str) -> bool {
    let lower = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".local") || lower.ends_with(".localhost") {
        return true;
    }
    if let Ok(ip) = lower.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
            }
            IpAddr::V6(v6) => {
                v6.is_loopback() || ((v6.segments()[0] & 0xfe00) == 0xfc00)
            }
        };
    }
    false
}

fn is_blocked_metadata_host(host: &str) -> bool {
    let lower = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if lower == "metadata.google.internal"
        || lower == "metadata"
        || lower == "169.254.169.254"
        || lower == "100.100.100.200"
        || lower == "fd00:ec2::254"
    {
        return true;
    }
    if let Ok(IpAddr::V4(v4)) = lower.parse::<IpAddr>() {
        if v4.is_link_local() || v4.is_unspecified() {
            return true;
        }
    }
    false
}

/// Validates and normalizes a user-supplied LibreTranslate base URL with SSRF protection.
pub fn validate_libretranslate_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty LibreTranslate URL.".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "Invalid LibreTranslate URL. Use http://localhost:5000 or https://...".to_string())?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Embedded credentials in the LibreTranslate URL are not allowed.".to_string());
    }

    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Only HTTP or HTTPS protocols are allowed for LibreTranslate.".to_string());
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| "LibreTranslate URL has no valid hostname.".to_string())?;

    if is_blocked_metadata_host(host) {
        return Err("Cloud metadata host blocked by security policy.".to_string());
    }

    if scheme == "http" && !is_loopback_or_private_host(host) {
        return Err(
            "Plain HTTP is only allowed for local/LAN instances (localhost or private network). Use HTTPS for public servers."
                .to_string(),
        );
    }

    let mut base = format!("{}://{}", scheme, host);
    if let Some(port) = parsed.port() {
        base.push(':');
        base.push_str(&port.to_string());
    }

    let mut path = parsed.path().trim_end_matches('/').to_string();
    for suffix in ["/translate", "/detect", "/languages"] {
        if path.ends_with(suffix) {
            path.truncate(path.len() - suffix.len());
            break;
        }
    }
    if !path.is_empty() && path != "/" {
        base.push_str(&path);
    }

    Ok(base)
}

pub fn normalize_libretranslate_lang_code(raw: Option<&str>, is_source: bool) -> String {
    let cleaned = raw.unwrap_or("").trim().replace('_', "-");
    if cleaned.is_empty()
        || cleaned.eq_ignore_ascii_case("auto")
        || cleaned.eq_ignore_ascii_case("autodetect")
    {
        return if is_source {
            "auto".to_string()
        } else {
            "en".to_string()
        };
    }

    let lower = cleaned.to_ascii_lowercase();
    match lower.as_str() {
        "cmn-hans-cn" | "zh-hans" | "zh-cn" | "zh" | "chs" => "zh".to_string(),
        "cmn-hant-tw" | "zh-hant" | "zh-tw" | "zh-hk" | "cht" => "zt".to_string(),
        "pt-br" | "pt-pt" | "pt" => "pt".to_string(),
        "fil" | "fil-ph" | "tl" | "tl-ph" => "tl".to_string(),
        "iw" | "he" => "he".to_string(),
        "no" | "nb" => "nb".to_string(),
        _ => lower.split('-').next().unwrap_or("en").to_string(),
    }
}

pub fn split_text_into_libretranslate_chunks(text: &str, max_chars: usize) -> Vec<String> {
    let normalized = text.replace("\r\n", "\n");
    if normalized.chars().count() <= max_chars {
        return vec![normalized];
    }

    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_chars = 0usize;

    for (idx, line) in normalized.split('\n').enumerate() {
        let sep = if idx == 0 { "" } else { "\n" };
        let line_chars = line.chars().count();
        if line_chars > max_chars {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
                current_chars = 0;
            }
            let mut slice = String::new();
            let mut count = 0usize;
            for ch in line.chars() {
                if count >= max_chars {
                    chunks.push(std::mem::take(&mut slice));
                    count = 0;
                }
                slice.push(ch);
                count += 1;
            }
            if !slice.is_empty() {
                chunks.push(slice);
            }
            continue;
        }
        let add_chars = sep.len() + line_chars;
        if !current.is_empty() && current_chars + add_chars > max_chars {
            chunks.push(std::mem::take(&mut current));
            current.push_str(line);
            current_chars = line_chars;
        } else {
            current.push_str(sep);
            current.push_str(line);
            current_chars += add_chars;
        }
    }

    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

pub fn parse_libretranslate_response(
    root: &Value,
) -> Result<(String, String, Vec<String>), String> {
    if let Some(err) = root.get("error").and_then(|v| v.as_str()) {
        if !err.trim().is_empty() {
            return Err(format!("LibreTranslate: {}", err.trim()));
        }
    }

    let translated = root
        .get("translatedText")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if translated.is_empty() {
        return Err("LibreTranslate returned an empty translation.".to_string());
    }

    let detected = root
        .get("detectedLanguage")
        .and_then(|d| {
            d.get("language")
                .and_then(|v| v.as_str())
                .or_else(|| d.as_str())
        })
        .unwrap_or("")
        .trim()
        .to_string();

    let mut seen: HashSet<String> = HashSet::new();
    seen.insert(translated.to_ascii_lowercase());
    let mut alternatives: Vec<String> = Vec::new();
    if let Some(alts) = root.get("alternatives").and_then(|v| v.as_array()) {
        for item in alts {
            if alternatives.len() >= 3 {
                break;
            }
            if let Some(s) = item.as_str() {
                let t = s.trim();
                if !t.is_empty() && seen.insert(t.to_ascii_lowercase()) {
                    alternatives.push(t.to_string());
                }
            }
        }
    }

    Ok((translated, detected, alternatives))
}

pub fn group_libretranslate_batches(
    chunks: &[String],
    max_items: usize,
    max_chars: usize,
) -> Vec<Vec<usize>> {
    let safe_items = max_items.max(1);
    let safe_chars = max_chars.max(200);
    let mut batches: Vec<Vec<usize>> = Vec::new();
    let mut current: Vec<usize> = Vec::new();
    let mut current_chars: usize = 0;

    for (idx, chunk) in chunks.iter().enumerate() {
        let len = chunk.chars().count();
        if !current.is_empty()
            && (current.len() >= safe_items || current_chars.saturating_add(len) > safe_chars)
        {
            batches.push(std::mem::take(&mut current));
            current_chars = 0;
        }
        current.push(idx);
        current_chars = current_chars.saturating_add(len);
    }
    if !current.is_empty() {
        batches.push(current);
    }
    batches
}

pub fn parse_libretranslate_batch_response(
    root: &Value,
    expected_count: usize,
) -> Result<(Vec<String>, String), String> {
    if let Some(err) = root.get("error").and_then(|v| v.as_str()) {
        if !err.trim().is_empty() {
            return Err(format!("LibreTranslate: {}", err.trim()));
        }
    }

    let arr = root
        .get("translatedText")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "LibreTranslate did not return a batch array in translatedText.".to_string())?;
    if arr.len() != expected_count {
        return Err(format!(
            "LibreTranslate returned {} items in batch (expected {expected_count}).",
            arr.len()
        ));
    }

    let mut translations = Vec::with_capacity(expected_count);
    for item in arr {
        let s = item
            .as_str()
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        if s.is_empty() {
            return Err("LibreTranslate returned an empty batch segment.".to_string());
        }
        translations.push(s);
    }

    let detected = root
        .get("detectedLanguage")
        .and_then(|d| {
            d.as_array()
                .and_then(|list| list.first())
                .unwrap_or(d)
                .get("language")
                .and_then(|v| v.as_str())
                .or_else(|| d.as_str())
        })
        .unwrap_or("")
        .trim()
        .to_string();

    Ok((translations, detected))
}

fn resolve_candidate_endpoints(
    custom_url: Option<&str>,
    api_key: Option<&str>,
) -> Result<(Vec<String>, bool), String> {
    if let Some(raw) = custom_url.map(str::trim).filter(|s| !s.is_empty()) {
        let valid = validate_libretranslate_base_url(raw)?;
        return Ok((vec![valid], true));
    }

    let mut mirrors: Vec<String> = Vec::with_capacity(DEFAULT_LIBRETRANSLATE_PUBLIC_MIRRORS.len());
    let has_key = api_key.map(|k| !k.trim().is_empty()).unwrap_or(false);
    if has_key {
        mirrors.push("https://libretranslate.com".to_string());
    }
    for m in DEFAULT_LIBRETRANSLATE_PUBLIC_MIRRORS {
        if has_key && *m == "https://libretranslate.com" {
            continue;
        }
        mirrors.push((*m).to_string());
    }
    Ok((mirrors, false))
}

pub async fn translate_with_libretranslate(
    text: &str,
    source_lang: Option<&str>,
    target_lang: &str,
    custom_url: Option<&str>,
    api_key: Option<&str>,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<LibreTranslateResultDto, String> {
    let clean_text = text.trim();
    if clean_text.is_empty() {
        return Err("Empty text for LibreTranslate translation.".to_string());
    }

    let started = Instant::now();
    let src_code = normalize_libretranslate_lang_code(source_lang, true);
    let dst_code = normalize_libretranslate_lang_code(Some(target_lang), false);
    let (endpoints, is_custom) = resolve_candidate_endpoints(custom_url, api_key)?;
    let chunks = split_text_into_libretranslate_chunks(clean_text, LIBRETRANSLATE_MAX_CHUNK_CHARS);

    let resilience = ResilienceContext {
        policy: crate::resilience::ResiliencePolicyConfig::from_internet_options(internet)
            .with_fallback_timeout(internet.timeout.max(15_000)),
        health: Arc::clone(health),
    };

    let clean_key = api_key.map(str::trim).filter(|s| !s.is_empty());
    let mut last_error = String::from("No LibreTranslate instance responded.");
    let mut total_attempts: u32 = 0;

    for endpoint in endpoints {
        let translate_url = format!("{endpoint}/translate");
        let (client, _) = match build_http_client_for_url(&translate_url, internet, proxy) {
            Ok(c) => c,
            Err(e) => {
                last_error = format!("{endpoint}: {e}");
                if is_custom {
                    return Err(last_error);
                }
                continue;
            }
        };

        let mut out_parts: Vec<String> = vec![String::new(); chunks.len()];
        let mut detected_source = String::new();
        let mut alternatives: Vec<String> = Vec::new();
        let mut include_alternatives = chunks.len() == 1;
        let mut supports_batch = chunks.len() > 1;
        let mut endpoint_failed = false;

        let batches = group_libretranslate_batches(
            &chunks,
            LIBRETRANSLATE_MAX_BATCH_ITEMS,
            LIBRETRANSLATE_MAX_BATCH_CHARS,
        );

        for batch_indices in batches {
            let non_empty_indices: Vec<usize> = batch_indices
                .iter()
                .copied()
                .filter(|&i| !chunks[i].trim().is_empty())
                .collect();

            for &i in &batch_indices {
                if chunks[i].trim().is_empty() {
                    out_parts[i] = chunks[i].clone();
                }
            }

            if non_empty_indices.is_empty() {
                continue;
            }

            // Try single HTTP batch request with `q: string[]` when multiple chunks are present
            let mut batch_handled = false;
            if supports_batch && non_empty_indices.len() > 1 {
                let q_array: Vec<&str> = non_empty_indices
                    .iter()
                    .map(|&i| chunks[i].as_str())
                    .collect();
                let mut payload = json!({
                    "q": q_array,
                    "source": src_code,
                    "target": dst_code,
                    "format": "text",
                });
                if let Some(key) = clean_key {
                    payload["api_key"] = json!(key);
                }

                let req = client
                    .post(&translate_url)
                    .header("Content-Type", "application/json; charset=utf-8")
                    .header("Accept", "application/json")
                    .header("User-Agent", LIBRETRANSLATE_USER_AGENT)
                    .body(payload.to_string());

                match execute_resilient_request(
                    &client,
                    req,
                    &resilience,
                    "native:33",
                    Some("libretranslate"),
                )
                .await
                {
                    Ok(resp) => {
                        total_attempts += resp.attempts;
                        let raw_text = resp.text_lossy();
                        if resp.status == 400 || resp.status == 422 {
                            // Older LibreTranslate instance without array `q[]` support -> downgrade
                            supports_batch = false;
                        } else if !resp.is_success() {
                            let detail = serde_json::from_str::<Value>(&raw_text)
                                .ok()
                                .and_then(|v| {
                                    v.get("error").and_then(|e| e.as_str()).map(str::to_string)
                                })
                                .unwrap_or_else(|| format!("HTTP {}", resp.status));
                            last_error = format!("LibreTranslate ({endpoint}): {detail}");
                            endpoint_failed = true;
                            break;
                        } else if let Ok(parsed_json) = serde_json::from_str::<Value>(&raw_text) {
                            if let Ok((batch_trs, detected)) = parse_libretranslate_batch_response(
                                &parsed_json,
                                non_empty_indices.len(),
                            ) {
                                for (slot_idx, tr) in
                                    non_empty_indices.iter().copied().zip(batch_trs.into_iter())
                                {
                                    out_parts[slot_idx] = tr;
                                }
                                if detected_source.is_empty() && !detected.is_empty() {
                                    detected_source = detected;
                                }
                                batch_handled = true;
                            } else {
                                supports_batch = false;
                            }
                        } else {
                            last_error =
                                format!("LibreTranslate ({endpoint}) returned a non-JSON response.");
                            endpoint_failed = true;
                            break;
                        }
                    }
                    Err(e) => {
                        last_error = format!("LibreTranslate ({endpoint}): {e}");
                        endpoint_failed = true;
                        break;
                    }
                }
            }

            if batch_handled {
                continue;
            }

            // Single-chunk path (or fallback when instance does not support array `q[]`)
            for idx in non_empty_indices {
                let chunk = &chunks[idx];
                let mut attempt_success = false;
                for pass in 0..2 {
                    let mut payload = json!({
                        "q": chunk,
                        "source": src_code,
                        "target": dst_code,
                        "format": "text",
                    });
                    if include_alternatives && idx == 0 && pass == 0 {
                        payload["alternatives"] = json!(3);
                    }
                    if let Some(key) = clean_key {
                        payload["api_key"] = json!(key);
                    }

                    let req = client
                        .post(&translate_url)
                        .header("Content-Type", "application/json; charset=utf-8")
                        .header("Accept", "application/json")
                        .header("User-Agent", LIBRETRANSLATE_USER_AGENT)
                        .body(payload.to_string());

                    let resp = match execute_resilient_request(
                        &client,
                        req,
                        &resilience,
                        "native:33",
                        Some("libretranslate"),
                    )
                    .await
                    {
                        Ok(r) => r,
                        Err(e) => {
                            last_error = format!("LibreTranslate ({endpoint}): {e}");
                            endpoint_failed = true;
                            break;
                        }
                    };
                    total_attempts += resp.attempts;

                    let raw_text = resp.text_lossy();
                    if resp.status == 400
                        && include_alternatives
                        && pass == 0
                        && raw_text.to_ascii_lowercase().contains("alternative")
                    {
                        include_alternatives = false;
                        continue;
                    }

                    if !resp.is_success() {
                        let detail = serde_json::from_str::<Value>(&raw_text)
                            .ok()
                            .and_then(|v| {
                                v.get("error").and_then(|e| e.as_str()).map(str::to_string)
                            })
                            .unwrap_or_else(|| format!("HTTP {}", resp.status));
                        last_error = format!("LibreTranslate ({endpoint}): {detail}");
                        endpoint_failed = true;
                        break;
                    }

                    let parsed_json: Value = match serde_json::from_str(&raw_text) {
                        Ok(v) => v,
                        Err(_) => {
                            last_error =
                                format!("LibreTranslate ({endpoint}) returned a non-JSON response.");
                            endpoint_failed = true;
                            break;
                        }
                    };

                    match parse_libretranslate_response(&parsed_json) {
                        Ok((tr, detected, alts)) => {
                            out_parts[idx] = tr;
                            if detected_source.is_empty() && !detected.is_empty() {
                                detected_source = detected;
                            }
                            if idx == 0 {
                                alternatives = alts;
                            }
                            attempt_success = true;
                            break;
                        }
                        Err(e) => {
                            last_error = e;
                            endpoint_failed = true;
                            break;
                        }
                    }
                }

                if endpoint_failed || !attempt_success {
                    endpoint_failed = true;
                    break;
                }
            }

            if endpoint_failed {
                break;
            }
        }

        if !endpoint_failed {
            let final_translation = out_parts.join("\n").trim().to_string();
            if !final_translation.is_empty() {
                return Ok(LibreTranslateResultDto {
                    translation: final_translation,
                    detected_source_lang: if detected_source.is_empty() {
                        src_code
                    } else {
                        detected_source
                    },
                    target_lang: dst_code,
                    alternatives,
                    endpoint_used: endpoint,
                    chunks: chunks.len(),
                    elapsed_ms: started.elapsed().as_millis().max(1) as u64,
                    attempts: total_attempts.max(1),
                });
            }
        }

        if is_custom {
            return Err(last_error);
        }
    }

    Err(last_error)
}

pub async fn test_libretranslate_connection(
    custom_url: Option<&str>,
    api_key: Option<&str>,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<LibreTranslateConnectionTestDto, String> {
    let started = Instant::now();
    let (endpoints, is_custom) = resolve_candidate_endpoints(custom_url, api_key)?;
    let resilience = ResilienceContext {
        policy: crate::resilience::ResiliencePolicyConfig::from_internet_options(internet)
            .with_fallback_timeout(internet.timeout.min(10_000).max(4_000)),
        health: Arc::clone(health),
    };

    let mut last_error = String::from("No LibreTranslate instance reachable.");
    for endpoint in endpoints {
        let langs_url = format!("{endpoint}/languages");
        let (client, _) = match build_http_client_for_url(&langs_url, internet, proxy) {
            Ok(c) => c,
            Err(e) => {
                last_error = e.to_string();
                if is_custom {
                    break;
                }
                continue;
            }
        };

        let req = client
            .get(&langs_url)
            .header("Accept", "application/json")
            .header("User-Agent", LIBRETRANSLATE_USER_AGENT);

        match execute_resilient_request(
            &client,
            req,
            &resilience,
            "native:33",
            Some("libretranslate"),
        )
        .await
        {
            Ok(resp) if resp.is_success() => {
                let raw = resp.text_lossy();
                if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw) {
                    let count = items.len();
                    let latency = started.elapsed().as_millis().max(1) as u64;
                    return Ok(LibreTranslateConnectionTestDto {
                        ok: true,
                        instance_url: endpoint,
                        language_count: count,
                        latency_ms: latency,
                        message: format!("Connected · {count} languages available."),
                    });
                }
                last_error = format!("{endpoint} returned an invalid response on /languages.");
            }
            Ok(resp) => {
                last_error = format!("{endpoint} returned HTTP {}.", resp.status);
            }
            Err(e) => {
                last_error = format!("{endpoint}: {e}");
            }
        }

        if is_custom {
            break;
        }
    }

    Ok(LibreTranslateConnectionTestDto {
        ok: false,
        instance_url: custom_url.unwrap_or("").trim().to_string(),
        language_count: 0,
        latency_ms: started.elapsed().as_millis().max(1) as u64,
        message: last_error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_ssrf_and_http_policy() {
        assert_eq!(
            validate_libretranslate_base_url("http://localhost:5000/translate").unwrap(),
            "http://localhost:5000"
        );
        assert_eq!(
            validate_libretranslate_base_url("http://192.168.1.40:5000/").unwrap(),
            "http://192.168.1.40:5000"
        );
        assert_eq!(
            validate_libretranslate_base_url("https://lt.example.org/api/languages").unwrap(),
            "https://lt.example.org/api"
        );
        assert!(validate_libretranslate_base_url("http://public.example.org").is_err());
        assert!(validate_libretranslate_base_url("http://169.254.169.254/latest").is_err());
        assert!(validate_libretranslate_base_url("https://metadata.google.internal").is_err());
        assert!(validate_libretranslate_base_url("https://user:pass@lt.example.org").is_err());
    }

    #[test]
    fn normalizes_libretranslate_language_codes() {
        assert_eq!(normalize_libretranslate_lang_code(None, true), "auto");
        assert_eq!(normalize_libretranslate_lang_code(Some("cmn-Hans-CN"), false), "zh");
        assert_eq!(normalize_libretranslate_lang_code(Some("cmn-Hant-TW"), false), "zt");
        assert_eq!(normalize_libretranslate_lang_code(Some("pt-BR"), false), "pt");
    }

    #[test]
    fn groups_and_parses_libretranslate_batch_arrays() {
        let chunks = vec!["a".repeat(4_000), "b".repeat(4_000), "c".repeat(4_000)];
        let batches = group_libretranslate_batches(&chunks, 12, 12_000);
        assert_eq!(batches, vec![vec![0, 1, 2]]);

        let parsed = parse_libretranslate_batch_response(
            &json!({
                "translatedText": ["um", "dois", "três"],
                "detectedLanguage": [{ "language": "en", "confidence": 99.0 }]
            }),
            3,
        )
        .unwrap();
        assert_eq!(parsed.0, vec!["um", "dois", "três"]);
        assert_eq!(parsed.1, "en");
    }
}
