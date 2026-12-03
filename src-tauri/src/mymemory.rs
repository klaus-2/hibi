use crate::config::{InternetOptions, ProxyOptions};
use crate::resilience::{execute_resilient_request, ResilienceContext};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Instant;

pub const MYMEMORY_SERVICE_ID: i32 = 32;
pub const MYMEMORY_API_ENDPOINT: &str = "https://api.mymemory.translated.net/get";
pub const MYMEMORY_MAX_CHUNK_BYTES: usize = 460;

const MYMEMORY_USER_AGENT: &str = "Hibi-Desktop/1.0 (+https://github.com/hibi-app/hibi)";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyMemoryTranslateResultDto {
    pub translation: String,
    pub detected_source_lang: String,
    pub target_lang: String,
    pub alternatives: Vec<String>,
    pub match_quality: Option<f64>,
    pub chunks: usize,
    pub elapsed_ms: u64,
    pub attempts: u32,
}

pub fn normalize_mymemory_lang_code(raw: Option<&str>, is_source: bool) -> String {
    let cleaned = raw.unwrap_or("").trim().replace('_', "-");
    if cleaned.is_empty()
        || cleaned.eq_ignore_ascii_case("auto")
        || cleaned.eq_ignore_ascii_case("autodetect")
    {
        return if is_source {
            "Autodetect".to_string()
        } else {
            "en".to_string()
        };
    }

    let lower = cleaned.to_ascii_lowercase();
    match lower.as_str() {
        "cmn-hans-cn" | "zh-hans" | "zh-cn" | "zh" | "chs" => "zh-CN".to_string(),
        "cmn-hant-tw" | "zh-hant" | "zh-tw" | "zh-hk" | "cht" => "zh-TW".to_string(),
        "pt-br" => "pt-BR".to_string(),
        "pt-pt" => "pt-PT".to_string(),
        "pt" => "pt-BR".to_string(),
        "en-us" => "en-US".to_string(),
        "en-gb" => "en-GB".to_string(),
        "fil" | "fil-ph" | "tl" | "tl-ph" => "tl-PH".to_string(),
        "he" | "iw" => "he".to_string(),
        "nb" | "no" => "no".to_string(),
        "sr-cyrl" | "sr" => "sr".to_string(),
        "sr-latn" => "sr-Latn".to_string(),
        _ => {
            if let Some((base, region)) = cleaned.split_once('-') {
                format!(
                    "{}-{}",
                    base.to_ascii_lowercase(),
                    region.to_ascii_uppercase()
                )
            } else {
                lower
            }
        }
    }
}

pub fn validate_mymemory_email(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() || trimmed.len() > 254 || trimmed.contains(char::is_whitespace) {
        return None;
    }
    let (local, domain) = trimmed.split_once('@')?;
    if local.is_empty() || domain.is_empty() || !domain.contains('.') || domain.contains('@') {
        return None;
    }
    Some(trimmed.to_string())
}

/// Resolves a named HTML entity (without the `&`/`;` delimiters).
/// Mirrors `NAMED_HTML_ENTITIES` in `server/services/myMemoryService.ts`.
fn named_html_entity(name: &str) -> Option<char> {
    if let Some(c) = named_html_entity_exact(name) {
        return Some(c);
    }
    // Case-insensitive fallback that preserves a leading capital
    // (e.g. "Aacute" -> 'Á', mirroring the TypeScript map).
    let mut chars = name.chars();
    let first = chars.next()?;
    if !first.is_ascii_alphabetic() {
        return None;
    }
    let lower = name.to_ascii_lowercase();
    let c = named_html_entity_exact(&lower)?;
    if first.is_uppercase() {
        return c.to_uppercase().next();
    }
    Some(c)
}

fn named_html_entity_exact(name: &str) -> Option<char> {
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        "aacute" => 'á',
        "agrave" => 'à',
        "acirc" => 'â',
        "atilde" => 'ã',
        "auml" => 'ä',
        "eacute" => 'é',
        "egrave" => 'è',
        "ecirc" => 'ê',
        "iacute" => 'í',
        "oacute" => 'ó',
        "ocirc" => 'ô',
        "otilde" => 'õ',
        "ouml" => 'ö',
        "uacute" => 'ú',
        "uuml" => 'ü',
        "ccedil" => 'ç',
        "ntilde" => 'ñ',
        "ndash" => '–',
        "mdash" => '—',
        "hellip" => '…',
        "laquo" => '«',
        "raquo" => '»',
        _ => return None,
    })
}

/// Decodes the HTML entities MyMemory occasionally returns
/// (`&#39;`, `&quot;`, `&aacute;`, `&#x2192;`, ...).
/// Single pass so `&amp;lt;` correctly decodes to `&lt;`.
pub fn decode_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let decoded = after
            .find(';')
            .filter(|semi| *semi <= 32)
            .and_then(|semi| {
                let body = &after[..semi];
                if let Some(hex) = body.strip_prefix("#x").or_else(|| body.strip_prefix("#X")) {
                    u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
                } else if let Some(dec) = body.strip_prefix('#') {
                    dec.parse::<u32>().ok().and_then(char::from_u32)
                } else {
                    named_html_entity(body)
                }
            });
        match decoded {
            Some(ch) => {
                out.push(ch);
                rest = &after[after.find(';').unwrap_or(0) + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn split_by_max_bytes(text: &str, max_bytes: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut current_bytes = 0usize;

    for ch in text.chars() {
        let ch_len = ch.len_utf8();
        if current_bytes + ch_len > max_bytes && !current.is_empty() {
            out.push(std::mem::take(&mut current));
            current_bytes = 0;
        }
        current.push(ch);
        current_bytes += ch_len;
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

fn split_paragraph_by_bytes(paragraph: &str, max_bytes: usize) -> Vec<String> {
    if paragraph.len() <= max_bytes {
        return vec![paragraph.to_string()];
    }

    let mut chunks = Vec::new();
    let mut current = String::new();

    for word in paragraph.split_inclusive(char::is_whitespace) {
        if word.len() > max_bytes {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
            }
            chunks.extend(split_by_max_bytes(word, max_bytes));
            continue;
        }
        if !current.is_empty() && current.len() + word.len() > max_bytes {
            chunks.push(std::mem::take(&mut current));
        }
        current.push_str(word);
    }

    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

pub fn split_text_into_mymemory_chunks(text: &str, max_bytes: usize) -> Vec<String> {
    let normalized = text.replace("\r\n", "\n");
    if normalized.len() <= max_bytes {
        return vec![normalized];
    }

    let mut chunks = Vec::new();
    let mut current = String::new();

    for (idx, line) in normalized.split('\n').enumerate() {
        let sep = if idx == 0 { "" } else { "\n" };
        if line.len() > max_bytes {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
            }
            chunks.extend(split_paragraph_by_bytes(line, max_bytes));
            continue;
        }
        let candidate_len = current.len() + sep.len() + line.len();
        if !current.is_empty() && candidate_len > max_bytes {
            chunks.push(std::mem::take(&mut current));
            current.push_str(line);
        } else {
            current.push_str(sep);
            current.push_str(line);
        }
    }

    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

pub fn parse_mymemory_response(
    root: &Value,
) -> Result<(String, String, Vec<String>, Option<f64>), String> {
    let status = root
        .get("responseStatus")
        .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
        .unwrap_or(200);
    let quota_finished = root
        .get("quotaFinished")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let details = root
        .get("responseDetails")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let translated_raw = root
        .get("responseData")
        .and_then(|d| d.get("translatedText"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let translated = decode_html_entities(translated_raw).trim().to_string();

    if quota_finished
        || status == 429
        || translated.to_ascii_uppercase().contains("MYMEMORY WARNING")
        || details.to_ascii_uppercase().contains("MYMEMORY WARNING")
    {
        return Err(
            "MyMemory reached its free daily quota. Provide your email in MyMemory settings to expand the quota to 50,000 characters/day."
                .to_string(),
        );
    }

    if status != 200 {
        return Err(if details.is_empty() {
            format!("MyMemory returned status {status}.")
        } else {
            format!("MyMemory: {details}")
        });
    }

    if translated.is_empty() {
        return Err("MyMemory returned an empty translation.".to_string());
    }

    let detected = root
        .get("responseData")
        .and_then(|d| d.get("detectedLanguage"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let match_quality = root
        .get("responseData")
        .and_then(|d| d.get("match"))
        .and_then(|v| v.as_f64());

    let mut seen: HashSet<String> = HashSet::new();
    seen.insert(translated.to_ascii_lowercase());
    let mut alternatives: Vec<String> = Vec::new();
    if let Some(matches) = root.get("matches").and_then(|v| v.as_array()) {
        for item in matches {
            if alternatives.len() >= 3 {
                break;
            }
            if let Some(cand_raw) = item.get("translation").and_then(|v| v.as_str()) {
                let cand = decode_html_entities(cand_raw).trim().to_string();
                if !cand.is_empty() && seen.insert(cand.to_ascii_lowercase()) {
                    alternatives.push(cand);
                }
            }
        }
    }

    Ok((translated, detected, alternatives, match_quality))
}

pub async fn translate_with_mymemory(
    text: &str,
    source_lang: Option<&str>,
    target_lang: &str,
    email: Option<&str>,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<MyMemoryTranslateResultDto, String> {
    let clean_text = text.trim();
    if clean_text.is_empty() {
        return Err("Empty text for MyMemory translation.".to_string());
    }

    let started = Instant::now();
    let src_code = normalize_mymemory_lang_code(source_lang, true);
    let dst_code = normalize_mymemory_lang_code(Some(target_lang), false);
    let langpair = format!("{src_code}|{dst_code}");
    let valid_email = validate_mymemory_email(email);

    let chunks = split_text_into_mymemory_chunks(clean_text, MYMEMORY_MAX_CHUNK_BYTES);
    let resilience = ResilienceContext {
        policy: crate::resilience::ResiliencePolicyConfig::from_internet_options(internet)
            .with_fallback_timeout(internet.timeout.max(12_000)),
        health: Arc::clone(health),
    };
    let (client, _) = build_http_client_for_url(MYMEMORY_API_ENDPOINT, internet, proxy)
        .map_err(|e| e.to_string())?;

    let mut out_parts: Vec<String> = Vec::with_capacity(chunks.len());
    let mut detected_source = String::new();
    let mut alternatives: Vec<String> = Vec::new();
    let mut match_quality: Option<f64> = None;
    let mut total_attempts: u32 = 0;

    for (idx, chunk) in chunks.iter().enumerate() {
        if chunk.trim().is_empty() {
            out_parts.push(chunk.clone());
            continue;
        }

        let mut url = format!(
            "{}?q={}&langpair={}",
            MYMEMORY_API_ENDPOINT,
            urlencoding::encode(chunk),
            urlencoding::encode(&langpair)
        );
        if let Some(ref de) = valid_email {
            url.push_str("&de=");
            url.push_str(&urlencoding::encode(de));
        }

        let req = client
            .get(&url)
            .header("Accept", "application/json")
            .header("User-Agent", MYMEMORY_USER_AGENT);

        let resp = execute_resilient_request(&client, req, &resilience, "native:32", Some("mymemory"))
            .await
            .map_err(|e| format!("MyMemory: {e}"))?;
        total_attempts += resp.attempts;

        if resp.status == 429 {
            return Err(
                "MyMemory reached its free daily quota (HTTP 429). Provide your email in MyMemory settings to expand the quota."
                    .to_string(),
            );
        }
        if !resp.is_success() {
            return Err(format!("MyMemory returned HTTP {}.", resp.status));
        }

        let raw_text = resp.text_lossy();
        let parsed_json: Value = serde_json::from_str(&raw_text)
            .map_err(|_| "MyMemory returned a non-JSON response.".to_string())?;
        let (tr, detected, alts, quality) = parse_mymemory_response(&parsed_json)?;
        out_parts.push(tr);

        if detected_source.is_empty() && !detected.is_empty() {
            detected_source = detected;
        }
        if idx == 0 {
            alternatives = alts;
            match_quality = quality;
        }
    }

    let final_translation = out_parts.join("\n").trim().to_string();
    if final_translation.is_empty() {
        return Err("MyMemory returned an empty translation.".to_string());
    }

    Ok(MyMemoryTranslateResultDto {
        translation: final_translation,
        detected_source_lang: if detected_source.is_empty() {
            src_code
        } else {
            detected_source
        },
        target_lang: dst_code,
        alternatives,
        match_quality,
        chunks: chunks.len(),
        elapsed_ms: started.elapsed().as_millis().max(1) as u64,
        attempts: total_attempts.max(1),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_mymemory_language_codes() {
        assert_eq!(normalize_mymemory_lang_code(None, true), "Autodetect");
        assert_eq!(normalize_mymemory_lang_code(Some("auto"), true), "Autodetect");
        assert_eq!(normalize_mymemory_lang_code(Some("cmn-Hans-CN"), false), "zh-CN");
        assert_eq!(normalize_mymemory_lang_code(Some("cmn-Hant-TW"), false), "zh-TW");
        assert_eq!(normalize_mymemory_lang_code(Some("pt-BR"), false), "pt-BR");
    }

    #[test]
    fn splits_multibyte_text_safely_within_utf8_limit() {
        let sample = "Olá coração — 日本語のテスト ".repeat(30);
        let chunks = split_text_into_mymemory_chunks(&sample, 460);
        assert!(chunks.len() > 1);
        for chunk in chunks {
            assert!(chunk.len() <= 460);
        }
    }

    #[test]
    fn parses_mymemory_json_and_detects_quota_warning() {
        let ok_json = json!({
            "responseStatus": 200,
            "quotaFinished": false,
            "responseData": {
                "translatedText": "Ol&aacute; mundo &amp; amigos",
                "detectedLanguage": "en",
                "match": 0.99
            },
            "matches": [
                { "translation": "Olá mundo & amigos" },
                { "translation": "Oi mundo & amigos" }
            ]
        });
        let (tr, lang, alts, quality) = parse_mymemory_response(&ok_json).expect("ok");
        assert!(tr.contains("amigos"));
        assert_eq!(lang, "en");
        assert_eq!(alts.len(), 1);
        assert_eq!(quality, Some(0.99));

        let quota_json = json!({
            "responseStatus": 429,
            "quotaFinished": true,
            "responseData": { "translatedText": "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS" }
        });
        assert!(parse_mymemory_response(&quota_json).is_err());
    }
}
