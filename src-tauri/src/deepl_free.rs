use crate::config::{InternetOptions, ProxyOptions};
use crate::resilience::{execute_resilient_request, ResilienceContext};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const DEEPL_JSONRPC_ENDPOINT: &str =
    "https://www2.deepl.com/jsonrpc?client=chrome-extension,1.28.0";

const DEEPL_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const SUPPORTED_DEEPL_TARGETS: &[&str] = &[
    "AR", "BG", "CS", "DA", "DE", "EL", "EN", "EN-GB", "EN-US", "ES", "ET", "FI", "FR", "HU",
    "ID", "IT", "JA", "KO", "LT", "LV", "NB", "NL", "PL", "PT", "PT-BR", "PT-PT", "RO", "RU",
    "SK", "SL", "SV", "TR", "UK", "ZH",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeepLOneshotResultDto {
    pub translation: String,
    pub detected_source_lang: String,
    pub target_lang: String,
    pub alternatives: Vec<String>,
    pub method_used: String,
    pub elapsed_ms: u64,
    pub attempts: u32,
}

fn is_supported_deepl_target(code: &str) -> bool {
    SUPPORTED_DEEPL_TARGETS.contains(&code)
}

pub fn normalize_deepl_language_code(raw: Option<&str>, is_source: bool) -> String {
    let cleaned = raw.unwrap_or("").trim().replace('_', "-");
    if cleaned.is_empty() || cleaned.eq_ignore_ascii_case("auto") {
        return if is_source {
            "auto".to_string()
        } else {
            "EN".to_string()
        };
    }

    let upper = cleaned.to_ascii_uppercase();
    if matches!(
        upper.as_str(),
        "ZH-CN" | "ZH-HANS" | "ZH-TW" | "ZH-HANT" | "CHS" | "CHT"
    ) {
        return "ZH".to_string();
    }
    if upper == "NO" {
        return "NB".to_string();
    }

    if is_source {
        let base = upper.split('-').next().unwrap_or("auto");
        return if is_supported_deepl_target(base) {
            base.to_string()
        } else {
            "auto".to_string()
        };
    }

    if upper == "PT" {
        return "PT-BR".to_string();
    }
    if is_supported_deepl_target(&upper) {
        return upper;
    }

    let base = upper.split('-').next().unwrap_or("EN");
    if base == "PT" {
        return "PT-BR".to_string();
    }
    if is_supported_deepl_target(base) {
        return base.to_string();
    }
    "EN".to_string()
}

/// Computes DeepL's required `i`-weighted timestamp:
/// `i_count = 1 + count('i')`, then rounds `now_ms` up to the next multiple of `i_count`.
pub fn compute_deepl_timestamp(lines: &[&str], now_ms: u64) -> u64 {
    let mut i_count: u64 = 1;
    for line in lines {
        for b in line.bytes() {
            if b == b'i' {
                i_count += 1;
            }
        }
    }
    let safe_now = now_ms.max(1);
    safe_now - (safe_now % i_count) + i_count
}

fn generate_rpc_id() -> u64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos() as u64)
        .unwrap_or(42);
    1_000_000 + (nanos % 89_000_000)
}

/// Applies DeepL's authentic JSON-RPC `"method"` colon-spacing rule.
pub fn serialize_deepl_rpc_body(payload: &Value, id: u64) -> String {
    let raw = serde_json::to_string(payload).unwrap_or_default();
    let use_wide_spacing = (id + 5) % 29 == 0 || (id + 3) % 13 == 0;
    let replacement = if use_wide_spacing {
        "\"method\" : \""
    } else {
        "\"method\": \""
    };
    raw.replacen("\"method\":\"", replacement, 1)
}

pub fn build_deepl_oneshot_payload(
    text: &str,
    source_lang: Option<&str>,
    target_lang: &str,
    id: u64,
    now_ms: u64,
) -> (String, String, Option<String>) {
    let source_base = normalize_deepl_language_code(source_lang, true);
    let normalized_target = normalize_deepl_language_code(Some(target_lang), false);
    let (target_base, regional_variant) = if let Some((base, _)) = normalized_target.split_once('-') {
        (base.to_string(), Some(normalized_target.clone()))
    } else {
        (normalized_target.clone(), None)
    };

    let normalized_newlines = text.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized_newlines.split('\n').collect();
    let texts: Vec<Value> = lines
        .iter()
        .map(|line| {
            json!({
                "text": line,
                "requestAlternatives": 3
            })
        })
        .collect();

    let timestamp = compute_deepl_timestamp(&lines, now_ms);
    let mut common_job_params = serde_json::Map::new();
    common_job_params.insert("mode".to_string(), json!("translate"));
    common_job_params.insert("browserType".to_string(), json!(1));
    common_job_params.insert("textType".to_string(), json!("plaintext"));
    if let Some(ref variant) = regional_variant {
        common_job_params.insert("regionalVariant".to_string(), json!(variant));
    }

    let payload = json!({
        "jsonrpc": "2.0",
        "method": "LMT_handle_texts",
        "id": id,
        "params": {
            "splitting": "newlines",
            "lang": {
                "source_lang_user_selected": source_base,
                "target_lang": target_base,
            },
            "texts": texts,
            "commonJobParams": Value::Object(common_job_params),
            "timestamp": timestamp,
        }
    });

    (
        serialize_deepl_rpc_body(&payload, id),
        target_base,
        regional_variant,
    )
}

pub fn parse_deepl_oneshot_response(
    root: &Value,
) -> Result<(String, String, Vec<String>), String> {
    if let Some(err_obj) = root.get("error").and_then(|v| v.as_object()) {
        let msg = err_obj
            .get("message")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                format!(
                    "DeepL JSON-RPC erro {}",
                    err_obj
                        .get("code")
                        .map(|c| c.to_string())
                        .unwrap_or_default()
                )
            });
        return Err(msg);
    }

    let Some(result) = root.get("result").and_then(|v| v.as_object()) else {
        return Err("DeepL did not return a result field.".to_string());
    };

    let detected = result
        .get("lang")
        .or_else(|| result.get("source_lang"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    if let Some(texts) = result.get("texts").and_then(|v| v.as_array()) {
        let mut out_lines: Vec<String> = Vec::with_capacity(texts.len());
        let mut alt_seen: HashSet<String> = HashSet::new();
        let mut alternatives: Vec<String> = Vec::new();
        for entry in texts {
            let t = entry.get("text").and_then(|v| v.as_str()).unwrap_or("");
            out_lines.push(t.to_string());
            if let Some(alts) = entry.get("alternatives").and_then(|v| v.as_array()) {
                for alt in alts {
                    if let Some(alt_t) = alt.get("text").and_then(|v| v.as_str()) {
                        let trimmed = alt_t.trim();
                        if !trimmed.is_empty()
                            && trimmed != t.trim()
                            && alt_seen.insert(trimmed.to_string())
                            && alternatives.len() < 6
                        {
                            alternatives.push(trimmed.to_string());
                        }
                    }
                }
            }
        }
        return Ok((out_lines.join("\n"), detected, alternatives));
    }

    if let Some(translations) = result.get("translations").and_then(|v| v.as_array()) {
        let mut parts: Vec<String> = Vec::new();
        for tr in translations {
            if let Some(first_beam) = tr
                .get("beams")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
            {
                if let Some(pp) = first_beam
                    .get("postprocessed_sentence")
                    .and_then(|v| v.as_str())
                {
                    parts.push(pp.to_string());
                } else if let Some(sentences) =
                    first_beam.get("sentences").and_then(|v| v.as_array())
                {
                    let joined: String = sentences
                        .iter()
                        .filter_map(|s| s.get("text").and_then(|v| v.as_str()))
                        .collect();
                    parts.push(joined);
                }
            }
        }
        return Ok((parts.join("\n"), detected, Vec::new()));
    }

    Err("Formato de resposta inesperado do DeepL.".to_string())
}

pub async fn translate_with_deepl_free_oneshot(
    text: &str,
    source_lang: Option<&str>,
    target_lang: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<DeepLOneshotResultDto, String> {
    let clean_text = text.trim();
    if clean_text.is_empty() {
        return Err("Empty text for DeepL translation.".to_string());
    }

    let started = Instant::now();
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(1_700_000_000_000);
    let id = generate_rpc_id();
    let (body, target_base, regional_variant) =
        build_deepl_oneshot_payload(clean_text, source_lang, target_lang, id, now_ms);

    let resilience = ResilienceContext {
        policy: crate::resilience::ResiliencePolicyConfig::from_internet_options(internet)
            .with_fallback_timeout(internet.timeout.max(12_000)),
        health: Arc::clone(health),
    };
    let (client, _) = build_http_client_for_url(DEEPL_JSONRPC_ENDPOINT, internet, proxy)
        .map_err(|e| e.to_string())?;

    let req = client
        .post(DEEPL_JSONRPC_ENDPOINT)
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Accept", "*/*")
        .header("Accept-Language", "en-US,en;q=0.9")
        .header(
            "Origin",
            "chrome-extension://cofdbpoegempjloogbagkncekinflcnj",
        )
        .header("Referer", "https://www.deepl.com/")
        .header("User-Agent", DEEPL_USER_AGENT)
        .body(body);

    let resp = execute_resilient_request(&client, req, &resilience, "native:31", Some("deepl"))
        .await
        .map_err(|e| format!("DeepL Free: {e}"))?;

    if resp.status == 429 {
        return Err(
            "DeepL Free reached a temporary request limit (HTTP 429). Wait a moment and try again."
                .to_string(),
        );
    }
    if !resp.is_success() {
        return Err(format!("DeepL Free returned HTTP {}.", resp.status));
    }

    let raw_text = resp.text_lossy();
    let parsed_json: Value = serde_json::from_str(&raw_text)
        .map_err(|_| "DeepL Free returned a non-JSON response.".to_string())?;
    let (translation, detected, alternatives) =
        parse_deepl_oneshot_response(&parsed_json).map_err(|e| format!("DeepL Free: {e}"))?;
    if translation.trim().is_empty() {
        return Err("DeepL Free returned an empty translation.".to_string());
    }

    let detected_source = if detected.is_empty() {
        normalize_deepl_language_code(source_lang, true)
    } else {
        detected
    };

    Ok(DeepLOneshotResultDto {
        translation,
        detected_source_lang: detected_source,
        target_lang: regional_variant.unwrap_or(target_base),
        alternatives,
        method_used: "LMT_handle_texts".to_string(),
        elapsed_ms: started.elapsed().as_millis().max(1) as u64,
        attempts: resp.attempts,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_i_weighted_timestamp_accurately() {
        // "hi Hibi" has 3 lowercase 'i' -> i_count = 4
        let ts = compute_deepl_timestamp(&["hi Hibi"], 1_700_000_000_001);
        assert_eq!(ts % 4, 0);
        assert_eq!(ts, 1_700_000_000_004);
    }

    #[test]
    fn applies_deepl_method_spacing_quirk() {
        // id = 24 -> (24 + 5) % 29 == 0 -> wide spacing
        let (wide, _, _) = build_deepl_oneshot_payload("Hello", Some("en"), "pt-BR", 24, 1_700_000_000_000);
        assert!(wide.contains("\"method\" : \"LMT_handle_texts\""));

        // id = 10 -> (10 + 3) % 13 == 0 -> also wide spacing
        let (also_wide, _, _) = build_deepl_oneshot_payload("Hello", Some("en"), "pt-BR", 10, 1_700_000_000_000);
        assert!(also_wide.contains("\"method\" : \"LMT_handle_texts\""));

        // id = 1_000_001 -> neither (id + 5) % 29 nor (id + 3) % 13 == 0 -> standard spacing
        let (normal, _, _) =
            build_deepl_oneshot_payload("Hello", Some("en"), "pt-BR", 1_000_001, 1_700_000_000_000);
        assert!(normal.contains("\"method\": \"LMT_handle_texts\""));
    }

    #[test]
    fn parses_lmt_handle_texts_response() {
        let v = json!({
            "result": {
                "lang": "EN",
                "texts": [{
                    "text": "Olá mundo",
                    "alternatives": [{ "text": "Oi mundo" }]
                }]
            }
        });
        let (tr, lang, alts) = parse_deepl_oneshot_response(&v).expect("parse");
        assert_eq!(tr, "Olá mundo");
        assert_eq!(lang, "EN");
        assert_eq!(alts, vec!["Oi mundo".to_string()]);
    }
}
