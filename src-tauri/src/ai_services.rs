use crate::config::{InternetOptions, ProxyOptions};
use crate::js_runtime::{ServiceMeta, CAP_DICTIONARY, CAP_TRANSLATE};
use crate::resilience::{
    execute_resilient_request, execute_resilient_stream, CancelToken, ResilienceContext,
    ResilientHttpError,
};
use crate::secret_store::is_protected_secret;
use crate::services_extra::{
    parse_azure_vision_structured_value, parse_google_vision_structured_value,
    parse_multimodal_llm_ocr_json, parse_ocr_space_overlay_value, synthesize_ocr_structured,
    OcrStructuredResultDto,
};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_internet;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};
use thiserror::Error;

pub const AI_SERVICE_ID_BASE: i32 = 10_000;

#[derive(Debug, Error)]
pub enum AiServiceError {
    #[error("Invalid configuration: {0}")]
    InvalidConfig(String),
    #[error("HTTP error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("API error ({status}): {message}")]
    Api { status: u16, message: String },
    #[error("Invalid response: {0}")]
    InvalidResponse(String),
    #[error("{0}")]
    Resilience(String),
}

fn map_resilient_error(err: ResilientHttpError) -> AiServiceError {
    match err {
        ResilientHttpError::RetryAfterExceeded {
            status, message, ..
        } => AiServiceError::Api { status, message },
        ResilientHttpError::CircuitOpen { message, .. } => AiServiceError::Api {
            status: 503,
            message,
        },
        other => AiServiceError::Resilience(other.to_string()),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AiCapability {
    Translation,
    WebSearch,
    Ocr,
    Stt,
    Tts,
}

impl AiCapability {
    pub fn is_exclusive(&self) -> bool {
        matches!(self, Self::Ocr | Self::Stt | Self::Tts)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AiAuthMode {
    Bearer,
    XApiKey,
    ApiKey,
    QueryKey,
    Token,
    XiApiKey,
    SubscriptionToken,
    OcpApimKey,
    HeaderCustom,
    Basic,
    None,
}

impl Default for AiAuthMode {
    fn default() -> Self {
        Self::Bearer
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCustomHeader {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AiCustomHttpConfig {
    pub method: Option<String>,
    pub content_type: Option<String>,
    pub body_template: Option<String>,
    pub response_path: Option<String>,
    pub response_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AiServiceConfig {
    pub id: String,
    pub numeric_id: i32,
    pub name: String,
    pub provider: String,
    pub capability: AiCapability,
    pub api_format: String,
    pub enabled: bool,
    pub base_url: String,
    pub api_key: String,
    pub auth_mode: AiAuthMode,
    pub auth_header_name: Option<String>,
    pub model: String,
    pub api_version: Option<String>,
    pub system_prompt: Option<String>,
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
    pub timeout_ms: Option<u64>,
    pub voice: Option<String>,
    pub speech_speed: Option<f64>,
    pub audio_format: Option<String>,
    pub search_depth: Option<String>,
    pub max_results: Option<u32>,
    pub custom_headers: Vec<AiCustomHeader>,
    pub custom_http: Option<AiCustomHttpConfig>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
}

impl Default for AiServiceConfig {
    fn default() -> Self {
        Self {
            id: String::new(),
            numeric_id: AI_SERVICE_ID_BASE + 1,
            name: String::new(),
            provider: "Custom".to_string(),
            capability: AiCapability::Translation,
            api_format: "openai-chat".to_string(),
            enabled: false,
            base_url: String::new(),
            api_key: String::new(),
            auth_mode: AiAuthMode::Bearer,
            auth_header_name: None,
            model: String::new(),
            api_version: None,
            system_prompt: None,
            temperature: Some(0.2),
            max_tokens: None,
            timeout_ms: Some(30_000),
            voice: None,
            speech_speed: Some(1.0),
            audio_format: Some("mp3".to_string()),
            search_depth: Some("basic".to_string()),
            max_results: Some(5),
            custom_headers: Vec::new(),
            custom_http: None,
            created_at: None,
            updated_at: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AiServicesConfig {
    pub services: Vec<AiServiceConfig>,
    pub active_ocr_service_id: Option<String>,
    pub active_stt_service_id: Option<String>,
    pub active_tts_service_id: Option<String>,
}

impl AiServicesConfig {
    /// Enforces unique numeric IDs (> 10000) and guarantees at most 1 active service
    /// for exclusive capabilities (`ocr`, `stt`, `tts`).
    pub fn normalized(mut self) -> Self {
        let mut used_ids: HashSet<i32> = HashSet::new();
        let mut next_id = AI_SERVICE_ID_BASE + 1;

        for svc in &mut self.services {
            if svc.numeric_id <= AI_SERVICE_ID_BASE || used_ids.contains(&svc.numeric_id) {
                while used_ids.contains(&next_id) {
                    next_id += 1;
                }
                svc.numeric_id = next_id;
                next_id += 1;
            }
            used_ids.insert(svc.numeric_id);
        }

        let resolve = |services: &[AiServiceConfig],
                       cap: AiCapability,
                       current: &Option<String>|
         -> Option<String> {
            if let Some(id) = current {
                if services
                    .iter()
                    .any(|s| &s.id == id && s.capability == cap && s.enabled)
                {
                    return Some(id.clone());
                }
            }
            services
                .iter()
                .find(|s| s.capability == cap && s.enabled)
                .map(|s| s.id.clone())
        };

        self.active_ocr_service_id =
            resolve(&self.services, AiCapability::Ocr, &self.active_ocr_service_id);
        self.active_stt_service_id =
            resolve(&self.services, AiCapability::Stt, &self.active_stt_service_id);
        self.active_tts_service_id =
            resolve(&self.services, AiCapability::Tts, &self.active_tts_service_id);

        for svc in &mut self.services {
            match svc.capability {
                AiCapability::Ocr => {
                    svc.enabled = self.active_ocr_service_id.as_deref() == Some(svc.id.as_str());
                }
                AiCapability::Stt => {
                    svc.enabled = self.active_stt_service_id.as_deref() == Some(svc.id.as_str());
                }
                AiCapability::Tts => {
                    svc.enabled = self.active_tts_service_id.as_deref() == Some(svc.id.as_str());
                }
                _ => {}
            }
        }
        self
    }

    pub fn find_by_numeric_id(&self, numeric_id: i32) -> Option<&AiServiceConfig> {
        self.services.iter().find(|s| s.numeric_id == numeric_id)
    }

    pub fn active_ocr_service(&self) -> Option<&AiServiceConfig> {
        self.services
            .iter()
            .find(|s| s.capability == AiCapability::Ocr && s.enabled)
    }

    pub fn active_stt_service(&self) -> Option<&AiServiceConfig> {
        self.services
            .iter()
            .find(|s| s.capability == AiCapability::Stt && s.enabled)
    }

    pub fn active_tts_service(&self) -> Option<&AiServiceConfig> {
        self.services
            .iter()
            .find(|s| s.capability == AiCapability::Tts && s.enabled)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub status_code: Option<u16>,
    pub message: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiWebSearchSource {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiWebSearchOutput {
    pub answer: String,
    pub sources: Vec<AiWebSearchSource>,
    pub html: String,
    pub primary_link: String,
}

/// Projects configured AI translation and web-search services into `ServiceMeta` entries.
pub fn ai_services_to_service_metas(
    config: &AiServicesConfig,
    lang_count: usize,
) -> Vec<ServiceMeta> {
    let supported = vec![true; lang_count.max(80)];
    config
        .services
        .iter()
        .filter(|s| {
            s.enabled
                && matches!(
                    s.capability,
                    AiCapability::Translation | AiCapability::WebSearch
                )
        })
        .map(|s| {
            let cap = match s.capability {
                AiCapability::Translation => CAP_TRANSLATE,
                AiCapability::WebSearch => CAP_DICTIONARY,
                _ => 0,
            };
            let info = if s.model.trim().is_empty() {
                format!("{} (BYOK IA · {})", s.provider, s.api_format)
            } else {
                format!("{} · {} (BYOK IA)", s.provider, s.model)
            };
            ServiceMeta {
                id: s.numeric_id,
                folder_name: format!("ai:{}", s.id),
                name: s.name.clone(),
                info,
                capabilities: cap,
                icon_data_url: None,
                supported_languages: supported.clone(),
                is_ai: Some(true),
                ai_service_id: Some(s.id.clone()),
                ai_provider: Some(s.provider.clone()),
                ai_model: Some(s.model.clone()),
                ai_format: Some(s.api_format.clone()),
            }
        })
        .collect()
}

fn trim_slash(url: &str) -> String {
    url.trim().trim_end_matches('/').to_string()
}

fn join_url(base: &str, path: &str) -> String {
    let b = trim_slash(base);
    if path.is_empty() {
        return b;
    }
    if path.starts_with('/') {
        format!("{b}{path}")
    } else {
        format!("{b}/{path}")
    }
}

fn append_query_param(url: &str, key: &str, value: &str) -> String {
    if key.is_empty() || value.is_empty() {
        return url.to_string();
    }
    let sep = if url.contains('?') { '&' } else { '?' };
    format!(
        "{url}{sep}{}={}",
        urlencoding::encode(key),
        urlencoding::encode(value)
    )
}

fn is_valid_http_url(raw: &str) -> bool {
    let t = raw.trim();
    t.starts_with("http://") || t.starts_with("https://")
}

fn apply_auth_headers(
    svc: &AiServiceConfig,
    mut builder: reqwest::RequestBuilder,
) -> reqwest::RequestBuilder {
    let key = svc.api_key.trim();
    if !key.is_empty() && !is_protected_secret(key) {
        match svc.auth_mode {
            AiAuthMode::Bearer => {
                builder = builder.header("Authorization", format!("Bearer {key}"));
            }
            AiAuthMode::XApiKey => {
                if matches!(
                    svc.api_format.as_str(),
                    "gemini" | "gemini-search" | "gemini-audio" | "gemini-tts"
                ) {
                    builder = builder.header("x-goog-api-key", key);
                } else {
                    builder = builder.header("x-api-key", key);
                }
            }
            AiAuthMode::ApiKey => {
                builder = builder.header("api-key", key);
            }
            AiAuthMode::Token => {
                builder = builder.header("Authorization", format!("Token {key}"));
            }
            AiAuthMode::XiApiKey => {
                builder = builder.header("xi-api-key", key);
            }
            AiAuthMode::SubscriptionToken => {
                builder = builder.header("X-Subscription-Token", key);
            }
            AiAuthMode::OcpApimKey => {
                builder = builder.header("Ocp-Apim-Subscription-Key", key);
            }
            AiAuthMode::Basic => {
                builder = builder.header("Authorization", format!("Basic {key}"));
            }
            AiAuthMode::HeaderCustom => {
                let header = svc
                    .auth_header_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Authorization");
                builder = builder.header(header, key);
            }
            AiAuthMode::QueryKey | AiAuthMode::None => {}
        }
    }

    for h in &svc.custom_headers {
        let k = h.key.trim();
        if !k.is_empty() && !is_protected_secret(&h.value) {
            builder = builder.header(k, h.value.as_str());
        }
    }
    builder
}

fn build_request(
    client: &reqwest::Client,
    method: reqwest::Method,
    raw_url: &str,
    svc: &AiServiceConfig,
) -> reqwest::RequestBuilder {
    let mut url = raw_url.to_string();
    let key = svc.api_key.trim();
    if !key.is_empty() && !is_protected_secret(key) && svc.auth_mode == AiAuthMode::QueryKey {
        url = append_query_param(&url, "key", key);
    }

    let builder = apply_auth_headers(svc, client.request(method, &url));
    let timeout_ms = svc.timeout_ms.unwrap_or(30_000).clamp(2_000, 120_000);
    builder.timeout(Duration::from_millis(timeout_ms))
}

fn format_api_error(status: u16, body: &str) -> AiServiceError {
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        let msg = v
            .pointer("/error/message")
            .and_then(Value::as_str)
            .or_else(|| v.get("message").and_then(Value::as_str))
            .or_else(|| v.get("detail").and_then(Value::as_str))
            .or_else(|| v.get("error").and_then(Value::as_str));
        if let Some(m) = msg {
            if !m.trim().is_empty() {
                return AiServiceError::Api {
                    status,
                    message: m.trim().to_string(),
                };
            }
        }
    }
    let clean = body.trim();
    let snippet: String = clean.chars().take(240).collect();
    AiServiceError::Api {
        status,
        message: if snippet.is_empty() {
            format!("HTTP {status}")
        } else {
            snippet
        },
    }
}

async fn send_json_request(
    client: &reqwest::Client,
    builder: reqwest::RequestBuilder,
    resilience: &ResilienceContext,
    circuit_key: &str,
) -> Result<(u16, Value, String), AiServiceError> {
    let resp = execute_resilient_request(
        client,
        builder,
        resilience,
        circuit_key,
        Some(circuit_key),
    )
    .await
    .map_err(map_resilient_error)?;
    let status = resp.status;
    let raw = resp.text_lossy();
    if !(200..300).contains(&status) {
        return Err(format_api_error(status, &raw));
    }
    let parsed = serde_json::from_str::<Value>(&raw).unwrap_or(Value::String(raw.clone()));
    Ok((status, parsed, raw))
}

async fn send_bytes_request(
    client: &reqwest::Client,
    builder: reqwest::RequestBuilder,
    resilience: &ResilienceContext,
    circuit_key: &str,
) -> Result<(u16, Vec<u8>, String), AiServiceError> {
    let resp = execute_resilient_request(
        client,
        builder,
        resilience,
        circuit_key,
        Some(circuit_key),
    )
    .await
    .map_err(map_resilient_error)?;
    let status = resp.status;
    let content_type = resp.content_type();
    if !(200..300).contains(&status) {
        let text = resp.text_lossy();
        return Err(format_api_error(status, &text));
    }
    Ok((status, resp.bytes, content_type))
}

/// Extracts a dot/bracket JSON path such as `choices[0].message.content` or `data.text`.
pub fn extract_json_path(root: &Value, path: &str) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return value_to_text(root);
    }
    let mut cur = root;
    for raw_seg in trimmed.split('.') {
        if raw_seg.is_empty() {
            continue;
        }
        let mut rem = raw_seg;
        while !rem.is_empty() {
            if let Some(open) = rem.find('[') {
                let key = &rem[..open];
                if !key.is_empty() {
                    cur = cur.get(key)?;
                }
                let rest = &rem[open + 1..];
                let close = rest.find(']')?;
                let idx_str = &rest[..close];
                let idx: usize = idx_str.parse().ok()?;
                cur = cur.get(idx)?;
                rem = &rest[close + 1..];
            } else {
                cur = cur.get(rem)?;
                break;
            }
        }
    }
    value_to_text(cur)
}

fn value_to_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Array(arr) => {
            let parts: Vec<String> = arr.iter().filter_map(value_to_text).collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join("\n"))
            }
        }
        Value::Null => None,
        Value::Object(_) => Some(v.to_string()),
    }
}

/// Renders a template replacing `{{key}}` with JSON-safe escaped values.
pub fn render_json_template(template: &str, vars: &[(&str, &str)]) -> String {
    let mut out = template.to_string();
    for (k, v) in vars {
        let needle = format!("{{{{{k}}}}}");
        // JSON-escape inner string without surrounding quotes so it works cleanly inside `"..."`
        let escaped = serde_json::to_string(v)
            .map(|s| s[1..s.len().saturating_sub(1)].to_string())
            .unwrap_or_else(|_| (*v).to_string());
        out = out.replace(&needle, &escaped);
    }
    out
}

pub fn html_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn safe_href(url: &str) -> Option<String> {
    let t = url.trim();
    if t.starts_with("http://") || t.starts_with("https://") {
        Some(html_escape(t))
    } else {
        None
    }
}

pub fn build_web_search_html(
    service_name: &str,
    query: &str,
    answer: &str,
    sources: &[AiWebSearchSource],
) -> String {
    let mut html = String::from("<div class=\"hibi-ai-search-result\">");
    if !answer.trim().is_empty() {
        html.push_str("<div class=\"hibi-ai-answer\">");
        for para in answer.trim().split("\n\n") {
            let p = para.trim();
            if !p.is_empty() {
                html.push_str("<p>");
                html.push_str(&html_escape(p).replace('\n', "<br/>"));
                html.push_str("</p>");
            }
        }
        html.push_str("</div>");
    }
    if !sources.is_empty() {
        html.push_str("<div class=\"hibi-ai-sources\"><h4>Fontes</h4><ul>");
        for src in sources {
            let title = if src.title.trim().is_empty() {
                src.url.as_str()
            } else {
                src.title.as_str()
            };
            html.push_str("<li>");
            if let Some(href) = safe_href(&src.url) {
                html.push_str(&format!(
                    "<a href=\"{href}\" target=\"_blank\" rel=\"noopener noreferrer\">{}</a>",
                    html_escape(title)
                ));
            } else {
                html.push_str(&format!("<strong>{}</strong>", html_escape(title)));
            }
            if !src.snippet.trim().is_empty() {
                html.push_str(&format!("<p>{}</p>", html_escape(src.snippet.trim())));
            }
            html.push_str("</li>");
        }
        html.push_str("</ul></div>");
    }
    if answer.trim().is_empty() && sources.is_empty() {
        html.push_str(&format!(
            "<p>Nenhum resultado retornado por {} para &quot;{}&quot;.</p>",
            html_escape(service_name),
            html_escape(query)
        ));
    }
    html.push_str("</div>");
    html
}

/// Wraps raw signed 16-bit little-endian PCM bytes in a valid RIFF WAVE header.
pub fn pcm16_to_wav(pcm: &[u8], sample_rate: u32, channels: u16) -> Vec<u8> {
    let bits_per_sample: u16 = 16;
    let byte_rate = sample_rate * (channels as u32) * (bits_per_sample as u32 / 8);
    let block_align = channels * (bits_per_sample / 8);
    let data_len = pcm.len() as u32;
    let riff_len = 36u32.saturating_add(data_len);

    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_len.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits_per_sample.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(pcm);
    out
}

/// Builds a manual RFC 7578 `multipart/form-data` payload without needing reqwest's `multipart` feature.
fn build_multipart_body(
    fields: &[(&str, &str)],
    file_part: Option<(&str, &str, &str, &[u8])>,
) -> (String, Vec<u8>) {
    let boundary = "----HibiAiMultipartBoundary7f9c4d1e";
    let mut body: Vec<u8> = Vec::new();
    for (name, val) in fields {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes(),
        );
        body.extend_from_slice(val.as_bytes());
        body.extend_from_slice(b"\r\n");
    }
    if let Some((field_name, filename, content_type, data)) = file_part {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            format!(
                "Content-Disposition: form-data; name=\"{field_name}\"; filename=\"{filename}\"\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(format!("Content-Type: {content_type}\r\n\r\n").as_bytes());
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}

fn extract_openai_chat_text(v: &Value) -> String {
    let content = &v["choices"][0]["message"]["content"];
    if let Some(s) = content.as_str() {
        return s.trim().to_string();
    }
    if let Some(arr) = content.as_array() {
        return arr
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("")
            .trim()
            .to_string();
    }
    String::new()
}

fn extract_openai_responses_text(v: &Value) -> String {
    if let Some(s) = v["output_text"].as_str() {
        if !s.trim().is_empty() {
            return s.trim().to_string();
        }
    }
    let mut parts: Vec<String> = Vec::new();
    if let Some(output) = v["output"].as_array() {
        for item in output {
            if let Some(content) = item["content"].as_array() {
                for block in content {
                    if let Some(t) = block["text"].as_str() {
                        parts.push(t.to_string());
                    }
                }
            }
        }
    }
    parts.join("\n").trim().to_string()
}

fn extract_anthropic_text(v: &Value) -> String {
    v["content"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|b| b["type"].as_str() == Some("text"))
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
                .trim()
                .to_string()
        })
        .unwrap_or_default()
}

fn extract_gemini_text(v: &Value) -> String {
    v["candidates"][0]["content"]["parts"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|p| p["text"].as_str())
                .collect::<Vec<_>>()
                .join("")
                .trim()
                .to_string()
        })
        .unwrap_or_default()
}

fn extract_cohere_text(v: &Value) -> String {
    if let Some(arr) = v["message"]["content"].as_array() {
        let joined = arr
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("")
            .trim()
            .to_string();
        if !joined.is_empty() {
            return joined;
        }
    }
    v["text"].as_str().unwrap_or("").trim().to_string()
}

fn extract_ollama_text(v: &Value) -> String {
    v["message"]["content"]
        .as_str()
        .or_else(|| v["response"].as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

fn resolve_openai_chat_url(base_url: &str) -> String {
    let b = trim_slash(base_url);
    if b.ends_with("/chat/completions") {
        b
    } else {
        format!("{b}/chat/completions")
    }
}

fn resolve_openai_responses_url(base_url: &str) -> String {
    let b = trim_slash(base_url);
    if b.ends_with("/responses") {
        b
    } else {
        format!("{b}/responses")
    }
}

fn resolve_anthropic_url(base_url: &str) -> String {
    let b = trim_slash(base_url);
    if b.ends_with("/messages") {
        b
    } else {
        format!("{b}/messages")
    }
}

fn resolve_gemini_url(svc: &AiServiceConfig) -> String {
    let b = trim_slash(&svc.base_url);
    if b.contains(":generateContent") {
        b
    } else {
        let model = if svc.model.trim().is_empty() {
            "gemini-2.5-flash"
        } else {
            svc.model.trim()
        };
        format!("{b}/models/{}:generateContent", urlencoding::encode(model))
    }
}

fn resolve_azure_openai_url(svc: &AiServiceConfig) -> String {
    let b = trim_slash(&svc.base_url);
    if b.contains("/chat/completions") {
        b
    } else {
        let api_version = svc
            .api_version
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("2024-10-21");
        format!(
            "{b}/openai/deployments/{}/chat/completions?api-version={}",
            urlencoding::encode(svc.model.trim()),
            urlencoding::encode(api_version)
        )
    }
}

fn resolve_ollama_chat_url(base_url: &str) -> String {
    let b = trim_slash(base_url);
    if b.ends_with("/api/chat") || b.ends_with("/api/generate") {
        b
    } else {
        format!("{b}/api/chat")
    }
}

fn resolve_cohere_url(base_url: &str) -> String {
    let b = trim_slash(base_url);
    if b.ends_with("/chat") {
        b
    } else {
        format!("{b}/chat")
    }
}

/* ================================================================ Translation */

/// Shared LLM prompt pipeline for every chat-completions compatible format.
/// Used by translation, summarization and rewriting so all of them behave
/// identically across providers (payload shape, auth headers, response parsing).
async fn run_ai_chat_prompt(
    svc: &AiServiceConfig,
    system_prompt: &str,
    user_prompt: &str,
    temp: f64,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<String, AiServiceError> {
    let resilience =
        ResilienceContext::for_ai(internet, svc.timeout_ms, 25_000, Arc::clone(health));
    let circuit_key = format!("ai:{}", svc.id);
    let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;

    match svc.api_format.as_str() {
        "openai-chat" | "azure-openai" => {
            let url = if svc.api_format == "azure-openai" {
                resolve_azure_openai_url(svc)
            } else {
                resolve_openai_chat_url(&svc.base_url)
            };
            let mut payload = json!({
                "model": svc.model,
                "temperature": temp,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ]
            });
            if let Some(mt) = svc.max_tokens {
                payload["max_tokens"] = json!(mt);
            }
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_openai_chat_text(&v))
        }
        "openai-responses" => {
            let url = resolve_openai_responses_url(&svc.base_url);
            let mut payload = json!({
                "model": svc.model,
                "instructions": system_prompt,
                "input": user_prompt,
                "temperature": temp
            });
            if let Some(mt) = svc.max_tokens {
                payload["max_output_tokens"] = json!(mt);
            }
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_openai_responses_text(&v))
        }
        "anthropic" => {
            let url = resolve_anthropic_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "max_tokens": svc.max_tokens.unwrap_or(2048),
                "temperature": temp,
                "system": system_prompt,
                "messages": [{ "role": "user", "content": user_prompt }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header(
                    "anthropic-version",
                    svc.api_version.as_deref().unwrap_or("2023-06-01"),
                )
                .json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_anthropic_text(&v))
        }
        "gemini" => {
            let url = resolve_gemini_url(svc);
            let mut gen_cfg = json!({ "temperature": temp });
            if let Some(mt) = svc.max_tokens {
                gen_cfg["maxOutputTokens"] = json!(mt);
            }
            let payload = json!({
                "systemInstruction": { "parts": [{ "text": system_prompt }] },
                "contents": [{ "role": "user", "parts": [{ "text": user_prompt }] }],
                "generationConfig": gen_cfg
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_gemini_text(&v))
        }
        "ollama" => {
            let url = resolve_ollama_chat_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "stream": false,
                "options": { "temperature": temp },
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_ollama_text(&v))
        }
        "cohere" => {
            let url = resolve_cohere_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "temperature": temp,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_cohere_text(&v))
        }
        other => Err(AiServiceError::InvalidConfig(format!(
            "Unsupported format for translation: {other}"
        ))),
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn run_ai_translation(
    svc: &AiServiceConfig,
    text: &str,
    from_lang_name: &str,
    from_lang_code: &str,
    to_lang_name: &str,
    to_lang_code: &str,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<String, AiServiceError> {
    if !is_valid_http_url(&svc.base_url) {
        return Err(AiServiceError::InvalidConfig(
            "Invalid base URL (use http:// or https://).".into(),
        ));
    }
    let system_prompt = svc
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            "You are a precise translator. Return ONLY the translated text without explanations, quotes, or markdown wrappers. Preserve formatting and line breaks.".to_string()
        });
    let from_desc = if from_lang_code.eq_ignore_ascii_case("auto") || from_lang_name.is_empty() {
        "auto-detected source language".to_string()
    } else {
        format!("{from_lang_name} ({from_lang_code})")
    };
    let user_prompt = format!(
        "Translate from {from_desc} to {to_lang_name} ({to_lang_code}):\n\n{text}"
    );
    let temp = svc.temperature.unwrap_or(0.2);

    match svc.api_format.as_str() {
        "custom-http" => {
            let resilience =
                ResilienceContext::for_ai(internet, svc.timeout_ms, 25_000, Arc::clone(health));
            let circuit_key = format!("ai:{}", svc.id);
            let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;
            let cfg = svc.custom_http.as_ref();
            let method = match cfg
                .and_then(|c| c.method.as_deref())
                .unwrap_or("POST")
                .to_ascii_uppercase()
                .as_str()
            {
                "GET" => reqwest::Method::GET,
                "PUT" => reqwest::Method::PUT,
                _ => reqwest::Method::POST,
            };
            let template = cfg
                .and_then(|c| c.body_template.as_deref())
                .unwrap_or("{\"text\":\"{{text}}\",\"source\":\"{{sourceLangCode}}\",\"target\":\"{{targetLangCode}}\",\"model\":\"{{model}}\"}");
            let rendered = render_json_template(
                template,
                &[
                    ("text", text),
                    ("sourceLang", from_lang_name),
                    ("sourceLangCode", from_lang_code),
                    ("targetLang", to_lang_name),
                    ("targetLangCode", to_lang_code),
                    ("model", &svc.model),
                    ("systemPrompt", &system_prompt),
                ],
            );
            let mut req = build_request(&client, method.clone(), &svc.base_url, svc);
            if method != reqwest::Method::GET {
                let ct = cfg
                    .and_then(|c| c.content_type.as_deref())
                    .unwrap_or("application/json");
                req = req.header("Content-Type", ct).body(rendered);
            }
            let (_, v, raw) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            if let Some(path) = cfg.and_then(|c| c.response_path.as_deref()) {
                if !path.trim().is_empty() {
                    if let Some(extracted) = extract_json_path(&v, path) {
                        return Ok(extracted.trim().to_string());
                    }
                }
            }
            Ok(raw.trim().to_string())
        }
        "openai-chat" | "azure-openai" | "openai-responses" | "anthropic" | "gemini" | "ollama"
        | "cohere" => {
            run_ai_chat_prompt(svc, &system_prompt, &user_prompt, temp, proxy, internet, health)
                .await
        }
        other => Err(AiServiceError::InvalidConfig(format!(
            "Unsupported format for translation: {other}"
        ))),
    }
}

#[derive(Debug, Clone)]
pub struct AiStreamSummary {
    pub text: String,
    pub ttft_ms: Option<u64>,
    pub elapsed_ms: u64,
    pub chunk_count: u32,
    pub streamed: bool,
}

fn resolve_gemini_stream_url(svc: &AiServiceConfig) -> String {
    let b = trim_slash(&svc.base_url);
    let endpoint = if b.contains(":streamGenerateContent") {
        b
    } else if b.contains(":generateContent") {
        b.replace(":generateContent", ":streamGenerateContent")
    } else {
        let model = if svc.model.trim().is_empty() {
            "gemini-2.5-flash"
        } else {
            svc.model.trim()
        };
        format!(
            "{b}/models/{}:streamGenerateContent",
            urlencoding::encode(model)
        )
    };
    if endpoint.contains("alt=sse") {
        endpoint
    } else if endpoint.contains('?') {
        format!("{endpoint}&alt=sse")
    } else {
        format!("{endpoint}?alt=sse")
    }
}

fn extract_stream_delta_from_json(
    api_format: &str,
    event_name: &str,
    raw_data: &str,
) -> (String, bool, Option<String>, Option<String>) {
    let trimmed = raw_data.trim();
    if trimmed.is_empty() {
        return (String::new(), false, None, None);
    }
    if trimmed == "[DONE]" {
        return (String::new(), true, None, None);
    }
    let v: Value = match serde_json::from_str(trimmed) {
        Ok(val) => val,
        Err(_) => return (String::new(), false, None, None),
    };

    if let Some(err_str) = v["error"]["message"]
        .as_str()
        .or_else(|| v["error"].as_str())
    {
        if !err_str.trim().is_empty() {
            return (String::new(), true, Some(err_str.trim().to_string()), None);
        }
    }

    match api_format {
        "openai-chat" | "azure-openai" | "perplexity" => {
            let first = &v["choices"][0];
            let delta_content = &first["delta"]["content"];
            let delta = if let Some(s) = delta_content.as_str() {
                s.to_string()
            } else if let Some(arr) = delta_content.as_array() {
                arr.iter()
                    .filter_map(|p| p["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("")
            } else if let Some(s) = first["message"]["content"].as_str() {
                s.to_string()
            } else {
                String::new()
            };
            let done = first["finish_reason"]
                .as_str()
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            (delta, done, None, None)
        }
        "openai-responses" | "openai-web-search" => {
            let ev_type = v["type"].as_str().unwrap_or(event_name);
            match ev_type {
                "response.output_text.delta" => (
                    v["delta"].as_str().unwrap_or("").to_string(),
                    false,
                    None,
                    None,
                ),
                "response.output_text.done" => (
                    String::new(),
                    false,
                    None,
                    v["text"].as_str().map(String::from),
                ),
                "response.completed" => (
                    String::new(),
                    true,
                    None,
                    v["response"]["output_text"].as_str().map(String::from),
                ),
                "response.failed" | "error" => {
                    let msg = v["response"]["error"]["message"]
                        .as_str()
                        .or_else(|| v["message"].as_str())
                        .unwrap_or("Stream failed");
                    (String::new(), true, Some(msg.to_string()), None)
                }
                _ => (String::new(), false, None, None),
            }
        }
        "anthropic" => {
            let ev_type = v["type"].as_str().unwrap_or(event_name);
            match ev_type {
                "content_block_delta" => {
                    if v["delta"]["type"].as_str() == Some("text_delta") {
                        (
                            v["delta"]["text"].as_str().unwrap_or("").to_string(),
                            false,
                            None,
                            None,
                        )
                    } else {
                        (String::new(), false, None, None)
                    }
                }
                "message_stop" => (String::new(), true, None, None),
                "error" => {
                    let msg = v["error"]["message"]
                        .as_str()
                        .unwrap_or("Anthropic stream error");
                    (String::new(), true, Some(msg.to_string()), None)
                }
                _ => (String::new(), false, None, None),
            }
        }
        "gemini" | "gemini-search" => {
            let first = &v["candidates"][0];
            let delta = first["content"]["parts"]
                .as_array()
                .map(|parts| {
                    parts
                        .iter()
                        .filter(|p| p["thought"].as_bool() != Some(true))
                        .filter_map(|p| p["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("")
                })
                .unwrap_or_default();
            let done = first["finishReason"]
                .as_str()
                .map(|r| !r.is_empty() && r != "FINISH_REASON_UNSPECIFIED")
                .unwrap_or(false);
            (delta, done, None, None)
        }
        "ollama" => {
            let delta = v["message"]["content"]
                .as_str()
                .or_else(|| v["response"].as_str())
                .unwrap_or("")
                .to_string();
            let done = v["done"].as_bool().unwrap_or(false);
            (delta, done, None, None)
        }
        "cohere" => {
            let ev_type = v["type"].as_str().unwrap_or(event_name);
            match ev_type {
                "content-delta" => (
                    v["delta"]["message"]["content"]["text"]
                        .as_str()
                        .unwrap_or("")
                        .to_string(),
                    false,
                    None,
                    None,
                ),
                "text-generation" => (
                    v["text"].as_str().unwrap_or("").to_string(),
                    false,
                    None,
                    None,
                ),
                "message-end" | "stream-end" => (String::new(), true, None, None),
                _ => (String::new(), false, None, None),
            }
        }
        _ => (String::new(), false, None, None),
    }
}

/// Streams an AI translation token-by-token through `execute_resilient_stream`,
/// honoring circuit breakers, host timeouts, retry handshakes, and immediate
/// `CancelToken` cancellation across all supported LLM wire protocols.
#[allow(clippy::too_many_arguments)]
pub async fn run_ai_translation_stream<F>(
    svc: &AiServiceConfig,
    text: &str,
    from_lang_name: &str,
    from_lang_code: &str,
    to_lang_name: &str,
    to_lang_code: &str,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
    cancel_token: Option<&CancelToken>,
    mut on_delta: F,
) -> Result<AiStreamSummary, AiServiceError>
where
    F: FnMut(&str, u64, u32),
{
    let started = Instant::now();
    if text.trim().is_empty() {
        return Ok(AiStreamSummary {
            text: String::new(),
            ttft_ms: None,
            elapsed_ms: 0,
            chunk_count: 0,
            streamed: false,
        });
    }
    if !is_valid_http_url(&svc.base_url) {
        return Err(AiServiceError::InvalidConfig(
            "Invalid base URL (use http:// or https://).".into(),
        ));
    }

    let is_streamable = matches!(
        svc.api_format.as_str(),
        "openai-chat"
            | "azure-openai"
            | "perplexity"
            | "openai-responses"
            | "openai-web-search"
            | "anthropic"
            | "gemini"
            | "gemini-search"
            | "ollama"
            | "cohere"
    );

    if !is_streamable {
        let translated = run_ai_translation(
            svc,
            text,
            from_lang_name,
            from_lang_code,
            to_lang_name,
            to_lang_code,
            proxy,
            internet,
            health,
        )
        .await?;
        let elapsed_ms = started.elapsed().as_millis().max(1) as u64;
        if !translated.is_empty() {
            on_delta(&translated, elapsed_ms, 1);
        }
        return Ok(AiStreamSummary {
            ttft_ms: if translated.is_empty() {
                None
            } else {
                Some(elapsed_ms)
            },
            chunk_count: if translated.is_empty() { 0 } else { 1 },
            text: translated,
            elapsed_ms,
            streamed: false,
        });
    }

    let system_prompt = svc
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            "You are a precise translator. Return ONLY the translated text without explanations, quotes, or markdown wrappers. Preserve formatting and line breaks.".to_string()
        });
    let from_desc = if from_lang_code.eq_ignore_ascii_case("auto") || from_lang_name.is_empty() {
        "auto-detected source language".to_string()
    } else {
        format!("{from_lang_name} ({from_lang_code})")
    };
    let user_prompt = format!(
        "Translate from {from_desc} to {to_lang_name} ({to_lang_code}):\n\n{text}"
    );
    let temp = svc.temperature.unwrap_or(0.2);

    let resilience =
        ResilienceContext::for_ai(internet, svc.timeout_ms, 25_000, Arc::clone(health));
    let circuit_key = format!("ai:{}", svc.id);
    let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;
    let idle_timeout = Duration::from_millis(svc.timeout_ms.unwrap_or(30_000).max(10_000));

    let is_ndjson = svc.api_format == "ollama";
    let req = match svc.api_format.as_str() {
        "openai-chat" | "azure-openai" | "perplexity" => {
            let url = if svc.api_format == "azure-openai" {
                resolve_azure_openai_url(svc)
            } else {
                resolve_openai_chat_url(&svc.base_url)
            };
            let mut payload = json!({
                "model": svc.model,
                "temperature": temp,
                "stream": true,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ]
            });
            if let Some(mt) = svc.max_tokens {
                payload["max_tokens"] = json!(mt);
            }
            build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Accept", "text/event-stream")
                .json(&payload)
        }
        "openai-responses" | "openai-web-search" => {
            let url = resolve_openai_responses_url(&svc.base_url);
            let mut payload = json!({
                "model": svc.model,
                "instructions": system_prompt,
                "input": user_prompt,
                "temperature": temp,
                "stream": true
            });
            if let Some(mt) = svc.max_tokens {
                payload["max_output_tokens"] = json!(mt);
            }
            build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Accept", "text/event-stream")
                .json(&payload)
        }
        "anthropic" => {
            let url = resolve_anthropic_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "max_tokens": svc.max_tokens.unwrap_or(2048),
                "temperature": temp,
                "stream": true,
                "system": system_prompt,
                "messages": [{ "role": "user", "content": user_prompt }]
            });
            build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Accept", "text/event-stream")
                .header(
                    "anthropic-version",
                    svc.api_version.as_deref().unwrap_or("2023-06-01"),
                )
                .json(&payload)
        }
        "gemini" | "gemini-search" => {
            let url = resolve_gemini_stream_url(svc);
            let mut gen_cfg = json!({ "temperature": temp });
            if let Some(mt) = svc.max_tokens {
                gen_cfg["maxOutputTokens"] = json!(mt);
            }
            let payload = json!({
                "systemInstruction": { "parts": [{ "text": system_prompt }] },
                "contents": [{ "role": "user", "parts": [{ "text": user_prompt }] }],
                "generationConfig": gen_cfg
            });
            build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Accept", "text/event-stream")
                .json(&payload)
        }
        "ollama" => {
            let url = resolve_ollama_chat_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "stream": true,
                "options": { "temperature": temp },
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ]
            });
            build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Accept", "application/x-ndjson")
                .json(&payload)
        }
        "cohere" => {
            let url = resolve_cohere_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "temperature": temp,
                "stream": true,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ]
            });
            build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Accept", "text/event-stream")
                .json(&payload)
        }
        other => {
            return Err(AiServiceError::InvalidConfig(format!(
                "Unsupported format for translation: {other}"
            )));
        }
    };

    let mut stream = execute_resilient_stream(
        &client,
        req,
        &resilience,
        &circuit_key,
        None,
        svc.timeout_ms,
        cancel_token,
    )
    .await
    .map_err(map_resilient_error)?;

    if !stream.is_success() {
        let status = stream.status;
        let err_body = stream.response.text().await.unwrap_or_default();
        return Err(AiServiceError::Api {
            status,
            message: extract_api_error_message(&err_body),
        });
    }

    let content_type = stream
        .headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    // Transparent fallback if an OpenAI-compatible proxy returns plain JSON instead of SSE
    if !is_ndjson
        && content_type.contains("application/json")
        && !content_type.contains("text/event-stream")
    {
        let raw = stream.response.text().await.unwrap_or_default();
        let v: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        let extracted = match svc.api_format.as_str() {
            "openai-chat" | "azure-openai" | "perplexity" => extract_openai_chat_text(&v),
            "openai-responses" | "openai-web-search" => extract_openai_responses_text(&v),
            "anthropic" => extract_anthropic_text(&v),
            "gemini" | "gemini-search" => extract_gemini_text(&v),
            "cohere" => extract_cohere_text(&v),
            _ => String::new(),
        };
        if extracted.is_empty() {
            return Err(AiServiceError::InvalidResponse(
                "Provider returned an empty translation.".into(),
            ));
        }
        let elapsed_ms = started.elapsed().as_millis().max(1) as u64;
        on_delta(&extracted, elapsed_ms, 1);
        return Ok(AiStreamSummary {
            text: extracted,
            ttft_ms: Some(elapsed_ms),
            elapsed_ms,
            chunk_count: 1,
            streamed: false,
        });
    }

    let mut accumulated = String::new();
    let mut full_text_fallback = String::new();
    let mut ttft_ms: Option<u64> = None;
    let mut chunk_count: u32 = 0;

    let mut byte_buf: Vec<u8> = Vec::with_capacity(4096);
    let mut current_event = String::new();
    let mut data_lines: Vec<String> = Vec::new();
    let mut stream_done = false;

    loop {
        if stream_done {
            break;
        }
        let next_chunk = if let Some(token) = cancel_token {
            tokio::select! {
                biased;
                _ = token.cancelled() => {
                    return Err(AiServiceError::Resilience("Translation stream cancelled.".into()));
                }
                res = tokio::time::timeout(idle_timeout, stream.response.chunk()) => {
                    match res {
                        Ok(inner) => inner?,
                        Err(_) => {
                            return Err(AiServiceError::Resilience(
                                "Translation stream timed out waiting for next token.".into(),
                            ));
                        }
                    }
                }
            }
        } else {
            match tokio::time::timeout(idle_timeout, stream.response.chunk()).await {
                Ok(inner) => inner?,
                Err(_) => {
                    return Err(AiServiceError::Resilience(
                        "Translation stream timed out waiting for next token.".into(),
                    ));
                }
            }
        };

        let Some(bytes) = next_chunk else {
            break;
        };
        byte_buf.extend_from_slice(&bytes);

        while let Some(nl_pos) = byte_buf.iter().position(|&b| b == b'\n') {
            let mut raw_line = byte_buf.drain(..=nl_pos).collect::<Vec<u8>>();
            if raw_line.ends_with(b"\n") {
                raw_line.pop();
            }
            if raw_line.ends_with(b"\r") {
                raw_line.pop();
            }
            let line = String::from_utf8_lossy(&raw_line).into_owned();

            if is_ndjson {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let (delta, done, err, fallback) =
                    extract_stream_delta_from_json(&svc.api_format, "message", trimmed);
                if let Some(msg) = err {
                    return Err(AiServiceError::Api {
                        status: 502,
                        message: msg,
                    });
                }
                if !delta.is_empty() {
                    let t = ttft_ms.unwrap_or_else(|| started.elapsed().as_millis().max(1) as u64);
                    ttft_ms = Some(t);
                    chunk_count = chunk_count.saturating_add(1);
                    accumulated.push_str(&delta);
                    on_delta(&delta, t, chunk_count);
                }
                if let Some(fb) = fallback {
                    if full_text_fallback.is_empty() {
                        full_text_fallback = fb;
                    }
                }
                if done {
                    stream_done = true;
                    break;
                }
                continue;
            }

            if line.is_empty() {
                if !data_lines.is_empty() {
                    let payload = data_lines.join("\n");
                    data_lines.clear();
                    let ev_name = if current_event.is_empty() {
                        "message".to_string()
                    } else {
                        std::mem::take(&mut current_event)
                    };
                    let (delta, done, err, fallback) =
                        extract_stream_delta_from_json(&svc.api_format, &ev_name, &payload);
                    if let Some(msg) = err {
                        return Err(AiServiceError::Api {
                            status: 502,
                            message: msg,
                        });
                    }
                    if !delta.is_empty() {
                        let t =
                            ttft_ms.unwrap_or_else(|| started.elapsed().as_millis().max(1) as u64);
                        ttft_ms = Some(t);
                        chunk_count = chunk_count.saturating_add(1);
                        accumulated.push_str(&delta);
                        on_delta(&delta, t, chunk_count);
                    }
                    if let Some(fb) = fallback {
                        if full_text_fallback.is_empty() {
                            full_text_fallback = fb;
                        }
                    }
                    if done {
                        stream_done = true;
                        break;
                    }
                } else {
                    current_event.clear();
                }
                continue;
            }

            if line.starts_with(':') {
                continue;
            }
            if let Some(rest) = line.strip_prefix("event:") {
                current_event = rest.trim().to_string();
            } else if let Some(rest) = line.strip_prefix("data:") {
                let cleaned = rest.strip_prefix(' ').unwrap_or(rest);
                data_lines.push(cleaned.to_string());
            }
        }
    }

    // Flush any remaining buffered SSE event on EOF
    if !is_ndjson && !data_lines.is_empty() {
        let payload = data_lines.join("\n");
        let ev_name = if current_event.is_empty() {
            "message".to_string()
        } else {
            current_event
        };
        let (delta, _done, err, fallback) =
            extract_stream_delta_from_json(&svc.api_format, &ev_name, &payload);
        if let Some(msg) = err {
            return Err(AiServiceError::Api {
                status: 502,
                message: msg,
            });
        }
        if !delta.is_empty() {
            let t = ttft_ms.unwrap_or_else(|| started.elapsed().as_millis().max(1) as u64);
            ttft_ms = Some(t);
            chunk_count = chunk_count.saturating_add(1);
            accumulated.push_str(&delta);
            on_delta(&delta, t, chunk_count);
        }
        if let Some(fb) = fallback {
            if full_text_fallback.is_empty() {
                full_text_fallback = fb;
            }
        }
    }

    let mut final_text = accumulated.trim().to_string();
    if final_text.is_empty() && !full_text_fallback.trim().is_empty() {
        final_text = full_text_fallback.trim().to_string();
        let t = ttft_ms.unwrap_or_else(|| started.elapsed().as_millis().max(1) as u64);
        ttft_ms = Some(t);
        chunk_count = chunk_count.saturating_add(1);
        on_delta(&final_text, t, chunk_count);
    }

    if final_text.is_empty() {
        return Err(AiServiceError::InvalidResponse(
            "Provider returned an empty translation.".into(),
        ));
    }

    Ok(AiStreamSummary {
        text: final_text,
        ttft_ms,
        elapsed_ms: started.elapsed().as_millis().max(1) as u64,
        chunk_count,
        streamed: chunk_count > 0,
    })
}

/* ============================================================== Text Transform */

/// Builds the summarization / rewriting system prompt, mirroring the
/// TypeScript contract in `src/lib/textTransform.ts` so both runtimes behave
/// the same way.
pub fn build_transform_prompts(
    mode: &str,
    summary_length: &str,
    rewrite_style: &str,
    language_name: &str,
) -> (String, String) {
    let lang = language_name.trim();
    let lang_clause = if !lang.is_empty() && !lang.eq_ignore_ascii_case("auto") {
        format!("Write the output strictly in {lang} (matching the input language).")
    } else {
        "Write the output strictly in the exact same language as the input text.".to_string()
    };
    let shared_rules = format!(
        "{lang_clause} Preserve factual accuracy, numbers, names, URLs, and technical entities without inventing information. Return ONLY the final transformed text — no greetings, no meta-commentary, no quotes, and no markdown code fences."
    );

    if mode == "summarize" {
        let rubric = match summary_length {
            "short" => "Produce a SHORT summary: 1 to 2 crisp sentences (~15-25% of the original length) capturing only the core takeaway.",
            "long" => "Produce a LONG, thorough executive summary (~55-70% of the original length) retaining key arguments, context, figures, and conclusions while eliminating fluff.",
            _ => "Produce a MEDIUM summary: 3 to 5 clear sentences or a compact synthesis (~35-45% of the original length) covering the main theme and key supporting points.",
        };
        return (
            format!("You are an expert editor specializing in high-signal summarization. {rubric} {shared_rules}"),
            String::new(),
        );
    }

    let rubric = match rewrite_style {
        "casual" => "Rewrite the text in a CASUAL, warm, natural conversational tone as if speaking clearly to a colleague or friend, while keeping the exact meaning.",
        "concise" => "Rewrite the text to be maximally CONCISE and punchy. Eliminate filler words, redundancies, and hedging while keeping every essential fact.",
        "detailed" => "Rewrite the text in a DETAILED, thorough, well-structured manner with smoother transitions and explicit clarity, without fabricating facts not present in the source.",
        "simplified" => "Rewrite the text in a SIMPLIFIED, plain-language style using short sentences and everyday vocabulary so anyone can understand it effortlessly.",
        "grammar" => "Fix all grammar, spelling, punctuation, accentuation, and agreement mistakes while keeping the original wording, meaning, and natural voice intact.",
        "technical" => "Rewrite the text in a crisp TECHNICAL / ENGINEERING register using precise terminology, unambiguous phrasing, and objective structure without losing factual details.",
        _ => "Rewrite the text in a FORMAL, polished, executive/professional register. Avoid slang, contractions, and colloquialisms while keeping the exact meaning.",
    };
    (
        format!("You are an expert multilingual editor specializing in stylistic rewriting. {rubric} {shared_rules} Preserve paragraph breaks where appropriate."),
        String::new(),
    )
}

/// Removes common LLM wrappers (markdown code fences, preamble headers and
/// symmetric outer quotes) from a summarization/rewriting response.
/// Mirrors `sanitizeTransformOutput` in `src/lib/textTransform.ts`.
pub fn sanitize_transform_output(raw: &str) -> String {
    let mut out = raw.trim().to_string();
    if out.is_empty() {
        return String::new();
    }

    // Strip a wrapping markdown code fence when the model ignored the instruction.
    if out.starts_with("```") && out.ends_with("```") && out.len() >= 6 {
        let inner = out[3..out.len() - 3].trim();
        // Drop an optional language tag on the opening fence.
        let inner = match inner.find('\n') {
            Some(nl) => {
                let head = inner[..nl].trim();
                if head.is_empty() || head.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                {
                    inner[nl + 1..].trim()
                } else {
                    inner
                }
            }
            None => inner,
        };
        if !inner.is_empty() {
            out = inner.to_string();
        }
    }

    // Strip single-line preambles such as "Here's the summary:" / "Resumo:".
    let preambles = [
        "here's the summary:",
        "here is the summary:",
        "here's a summary:",
        "here is a summary:",
        "here's the rewritten text:",
        "here is the rewritten text:",
        "here's the rewrite:",
        "here is the rewrite:",
        "here's the result:",
        "here is the result:",
        "aqui está o resumo:",
        "aqui esta o resumo:",
        "aqui está a resumo:",
        "aqui está o reescrita:",
        "aqui está o texto reescrito:",
        "aqui esta o texto reescrito:",
        "aqui está a versão:",
        "aqui está a versao:",
        "resumo:",
        "texto reescrito:",
        "summary:",
        "rewritten text:",
    ];
    let lowered = out.to_lowercase();
    for preamble in preambles {
        if lowered.starts_with(preamble) {
            out = out[preamble.len()..].trim_start().to_string();
            break;
        }
    }

    // Strip symmetric outer quotation marks wrapping the whole answer.
    let chars: Vec<char> = out.chars().collect();
    if chars.len() >= 2 {
        let first = chars[0];
        let last = chars[chars.len() - 1];
        let is_quote_pair = (first == '"' && last == '"') || (first == '\u{201C}' && last == '\u{201D}');
        if is_quote_pair {
            let inner: String = chars[1..chars.len() - 1].iter().collect();
            let inner = inner.trim();
            if !inner.is_empty() && !inner.contains('"') {
                out = inner.to_string();
            }
        }
    }

    out.trim().to_string()
}

/// Runs a summarization or rewriting request through an AI service.
#[allow(clippy::too_many_arguments)]
pub async fn run_ai_text_transform(
    svc: &AiServiceConfig,
    text: &str,
    mode: &str,
    summary_length: &str,
    rewrite_style: &str,
    language_name: &str,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<String, AiServiceError> {
    if !is_valid_http_url(&svc.base_url) {
        return Err(AiServiceError::InvalidConfig(
            "Invalid base URL (use http:// or https://).".into(),
        ));
    }
    let (system_prompt, _) = build_transform_prompts(mode, summary_length, rewrite_style, language_name);
    let user_prompt = text.trim().to_string();
    let temp = svc.temperature.unwrap_or(0.3);

    match svc.api_format.as_str() {
        "custom-http" => {
            let resilience =
                ResilienceContext::for_ai(internet, svc.timeout_ms, 25_000, Arc::clone(health));
            let circuit_key = format!("ai:{}", svc.id);
            let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;
            let cfg = svc.custom_http.as_ref();
            let method = match cfg
                .and_then(|c| c.method.as_deref())
                .unwrap_or("POST")
                .to_ascii_uppercase()
                .as_str()
            {
                "GET" => reqwest::Method::GET,
                "PUT" => reqwest::Method::PUT,
                _ => reqwest::Method::POST,
            };
            let template = cfg
                .and_then(|c| c.body_template.as_deref())
                .unwrap_or("{\"text\":\"{{text}}\",\"mode\":\"{{mode}}\",\"model\":\"{{model}}\"}");
            let rendered = render_json_template(
                template,
                &[
                    ("text", &user_prompt),
                    ("mode", mode),
                    ("summaryLength", summary_length),
                    ("rewriteStyle", rewrite_style),
                    ("languageName", language_name),
                    ("model", &svc.model),
                    ("systemPrompt", &system_prompt),
                ],
            );
            let mut req = build_request(&client, method.clone(), &svc.base_url, svc);
            if method != reqwest::Method::GET {
                let ct = cfg
                    .and_then(|c| c.content_type.as_deref())
                    .unwrap_or("application/json");
                req = req.header("Content-Type", ct).body(rendered);
            }
            let (_, v, raw) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            if let Some(path) = cfg.and_then(|c| c.response_path.as_deref()) {
                if !path.trim().is_empty() {
                    if let Some(extracted) = extract_json_path(&v, path) {
                        return Ok(extracted.trim().to_string());
                    }
                }
            }
            Ok(raw.trim().to_string())
        }
        "openai-chat" | "azure-openai" | "openai-responses" | "anthropic" | "gemini" | "ollama"
        | "cohere" => {
            run_ai_chat_prompt(svc, &system_prompt, &user_prompt, temp, proxy, internet, health)
                .await
        }
        other => Err(AiServiceError::InvalidConfig(format!(
            "Unsupported format for text transformation: {other}"
        ))),
    }
}

/* ================================================================ Web Search */

#[allow(clippy::too_many_arguments)]
pub async fn run_ai_web_search(
    svc: &AiServiceConfig,
    query: &str,
    target_lang_name: &str,
    target_lang_code: &str,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<AiWebSearchOutput, AiServiceError> {
    if !is_valid_http_url(&svc.base_url) {
        return Err(AiServiceError::InvalidConfig(
            "Invalid base URL (use http:// or https://).".into(),
        ));
    }
    let resilience =
        ResilienceContext::for_ai(internet, svc.timeout_ms, 25_000, Arc::clone(health));
    let circuit_key = format!("ai:{}", svc.id);
    let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;
    let max_results = svc.max_results.unwrap_or(5).clamp(1, 20);
    let mut answer = String::new();
    let mut sources: Vec<AiWebSearchSource> = Vec::new();

    match svc.api_format.as_str() {
        "tavily" => {
            let url = if trim_slash(&svc.base_url).ends_with("/search") {
                trim_slash(&svc.base_url)
            } else {
                join_url(&svc.base_url, "/search")
            };
            let payload = json!({
                "api_key": svc.api_key.trim(),
                "query": query,
                "search_depth": svc.search_depth.as_deref().unwrap_or("basic"),
                "include_answer": true,
                "max_results": max_results
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            answer = v["answer"].as_str().unwrap_or("").trim().to_string();
            if let Some(arr) = v["results"].as_array() {
                for item in arr {
                    sources.push(AiWebSearchSource {
                        title: item["title"].as_str().unwrap_or("").to_string(),
                        url: item["url"].as_str().unwrap_or("").to_string(),
                        snippet: item["content"].as_str().unwrap_or("").to_string(),
                    });
                }
            }
        }
        "perplexity" => {
            let url = resolve_openai_chat_url(&svc.base_url);
            let sys = svc
                .system_prompt
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("You are a concise research & dictionary assistant. Answer clearly in the requested target language with definitions, nuances, and factual context.");
            let payload = json!({
                "model": if svc.model.trim().is_empty() { "sonar" } else { svc.model.trim() },
                "messages": [
                    { "role": "system", "content": sys },
                    { "role": "user", "content": format!("Explain or research \"{query}\" in {target_lang_name} ({target_lang_code}).") }
                ]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            answer = extract_openai_chat_text(&v);
            if let Some(cits) = v["citations"].as_array() {
                for (i, c) in cits.iter().enumerate() {
                    if let Some(u) = c.as_str() {
                        sources.push(AiWebSearchSource {
                            title: format!("Fonte {}", i + 1),
                            url: u.to_string(),
                            snippet: String::new(),
                        });
                    }
                }
            }
        }
        "brave-search" => {
            let url = append_query_param(
                &append_query_param(&svc.base_url, "q", query),
                "count",
                &max_results.to_string(),
            );
            let req = build_request(&client, reqwest::Method::GET, &url, svc)
                .header("Accept", "application/json");
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            if let Some(arr) = v["web"]["results"].as_array() {
                for item in arr {
                    sources.push(AiWebSearchSource {
                        title: item["title"].as_str().unwrap_or("").to_string(),
                        url: item["url"].as_str().unwrap_or("").to_string(),
                        snippet: item["description"].as_str().unwrap_or("").to_string(),
                    });
                }
            }
        }
        "serper" => {
            let url = if trim_slash(&svc.base_url).ends_with("/search") {
                trim_slash(&svc.base_url)
            } else {
                join_url(&svc.base_url, "/search")
            };
            let payload = json!({ "q": query, "num": max_results });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            answer = v["answerBox"]["answer"]
                .as_str()
                .or_else(|| v["answerBox"]["snippet"].as_str())
                .or_else(|| v["knowledgeGraph"]["description"].as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if let Some(arr) = v["organic"].as_array() {
                for item in arr {
                    sources.push(AiWebSearchSource {
                        title: item["title"].as_str().unwrap_or("").to_string(),
                        url: item["link"].as_str().unwrap_or("").to_string(),
                        snippet: item["snippet"].as_str().unwrap_or("").to_string(),
                    });
                }
            }
        }
        "exa" => {
            let url = if trim_slash(&svc.base_url).ends_with("/search") {
                trim_slash(&svc.base_url)
            } else {
                join_url(&svc.base_url, "/search")
            };
            let payload = json!({
                "query": query,
                "numResults": max_results,
                "contents": { "highlights": true }
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            if let Some(arr) = v["results"].as_array() {
                for item in arr {
                    let snippet = item["highlights"]
                        .as_array()
                        .and_then(|h| h.first())
                        .and_then(Value::as_str)
                        .or_else(|| item["text"].as_str())
                        .unwrap_or("");
                    sources.push(AiWebSearchSource {
                        title: item["title"].as_str().unwrap_or("").to_string(),
                        url: item["url"].as_str().unwrap_or("").to_string(),
                        snippet: snippet.to_string(),
                    });
                }
            }
        }
        "jina-search" => {
            let url = format!("{}/{}", trim_slash(&svc.base_url), urlencoding::encode(query));
            let req = build_request(&client, reqwest::Method::GET, &url, svc)
                .header("Accept", "application/json");
            let (_, v, raw) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            if let Some(arr) = v["data"].as_array() {
                for item in arr.iter().take(max_results as usize) {
                    sources.push(AiWebSearchSource {
                        title: item["title"].as_str().unwrap_or("").to_string(),
                        url: item["url"].as_str().unwrap_or("").to_string(),
                        snippet: item["description"]
                            .as_str()
                            .or_else(|| item["content"].as_str())
                            .unwrap_or("")
                            .chars()
                            .take(360)
                            .collect(),
                    });
                }
            } else {
                answer = raw.trim().to_string();
            }
        }
        "searxng" => {
            let url = append_query_param(
                &append_query_param(&svc.base_url, "q", query),
                "format",
                "json",
            );
            let req = build_request(&client, reqwest::Method::GET, &url, svc)
                .header("Accept", "application/json");
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            if let Some(arr) = v["results"].as_array() {
                for item in arr.iter().take(max_results as usize) {
                    sources.push(AiWebSearchSource {
                        title: item["title"].as_str().unwrap_or("").to_string(),
                        url: item["url"].as_str().unwrap_or("").to_string(),
                        snippet: item["content"].as_str().unwrap_or("").to_string(),
                    });
                }
            }
        }
        "gemini-search" => {
            let url = resolve_gemini_url(svc);
            let payload = json!({
                "contents": [{ "role": "user", "parts": [{ "text": format!("Research and explain \"{query}\" in {target_lang_name} ({target_lang_code}). Include definitions, context, and key facts.") }] }],
                "tools": [{ "google_search": {} }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            answer = extract_gemini_text(&v);
            if let Some(chunks) = v["candidates"][0]["groundingMetadata"]["groundingChunks"].as_array() {
                for c in chunks {
                    if let Some(u) = c["web"]["uri"].as_str() {
                        sources.push(AiWebSearchSource {
                            title: c["web"]["title"].as_str().unwrap_or(u).to_string(),
                            url: u.to_string(),
                            snippet: String::new(),
                        });
                    }
                }
            }
        }
        "openai-web-search" => {
            let url = resolve_openai_responses_url(&svc.base_url);
            let payload = json!({
                "model": if svc.model.trim().is_empty() { "gpt-4.1-mini" } else { svc.model.trim() },
                "tools": [{ "type": "web_search_preview" }],
                "input": format!("Research and explain \"{query}\" in {target_lang_name} ({target_lang_code}).")
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            answer = extract_openai_responses_text(&v);
        }
        "openai-chat" | "openai-responses" | "anthropic" | "gemini" | "azure-openai" | "ollama" | "cohere" => {
            let mut dict_svc = svc.clone();
            if dict_svc
                .system_prompt
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
            {
                dict_svc.system_prompt = Some(
                    "You are an expert dictionary and encyclopedia assistant. Provide clear definition, part of speech, usage examples, synonyms, and nuances in the target language.".to_string()
                );
            }
            answer = run_ai_translation(
                &dict_svc,
                &format!("Define and explain: {query}"),
                "Auto",
                "auto",
                target_lang_name,
                target_lang_code,
                proxy,
                internet,
                health,
            )
            .await?;
        }
        "custom-http" => {
            let cfg = svc.custom_http.as_ref();
            let method = match cfg
                .and_then(|c| c.method.as_deref())
                .unwrap_or("POST")
                .to_ascii_uppercase()
                .as_str()
            {
                "GET" => reqwest::Method::GET,
                _ => reqwest::Method::POST,
            };
            let template = cfg
                .and_then(|c| c.body_template.as_deref())
                .unwrap_or("{\"query\":\"{{query}}\",\"lang\":\"{{targetLangCode}}\"}");
            let rendered = render_json_template(
                template,
                &[
                    ("query", query),
                    ("text", query),
                    ("targetLang", target_lang_name),
                    ("targetLangCode", target_lang_code),
                    ("model", &svc.model),
                ],
            );
            let target_url = if method == reqwest::Method::GET {
                svc.base_url
                    .replace("{{query}}", &urlencoding::encode(query))
            } else {
                svc.base_url.clone()
            };
            let mut req = build_request(&client, method.clone(), &target_url, svc);
            if method != reqwest::Method::GET {
                let ct = cfg
                    .and_then(|c| c.content_type.as_deref())
                    .unwrap_or("application/json");
                req = req.header("Content-Type", ct).body(rendered);
            }
            let (_, v, raw) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            answer = cfg
                .and_then(|c| c.response_path.as_deref())
                .and_then(|p| extract_json_path(&v, p))
                .unwrap_or(raw)
                .trim()
                .to_string();
        }
        other => {
            return Err(AiServiceError::InvalidConfig(format!(
                "Unsupported format for web search: {other}"
            )))
        }
    }

    let html = build_web_search_html(&svc.name, query, &answer, &sources);
    let primary_link = sources.first().map(|s| s.url.clone()).unwrap_or_default();
    Ok(AiWebSearchOutput {
        answer,
        sources,
        html,
        primary_link,
    })
}

/* ================================================================ OCR / Vision */

#[allow(clippy::too_many_arguments)]
pub async fn run_ai_ocr(
    svc: &AiServiceConfig,
    image_bytes: &[u8],
    mime_type: &str,
    ocr_lang_hint: &str,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<String, AiServiceError> {
    if !is_valid_http_url(&svc.base_url) {
        return Err(AiServiceError::InvalidConfig(
            "Invalid base URL (use http:// or https://).".into(),
        ));
    }
    let resilience =
        ResilienceContext::for_ai(internet, svc.timeout_ms, 30_000, Arc::clone(health));
    let circuit_key = format!("ai:{}", svc.id);
    let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(image_bytes);
    let mime = if mime_type.trim().is_empty() {
        "image/png"
    } else {
        mime_type
    };
    let data_uri = format!("data:{mime};base64,{b64}");
    let prompt = svc
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            format!(
                "Extract all visible text from this image accurately (language hint: {ocr_lang_hint}). Return ONLY the extracted text without commentary or markdown fences."
            )
        });

    match svc.api_format.as_str() {
        "openai-chat" | "azure-openai" => {
            let url = if svc.api_format == "azure-openai" {
                resolve_azure_openai_url(svc)
            } else {
                resolve_openai_chat_url(&svc.base_url)
            };
            let payload = json!({
                "model": svc.model,
                "temperature": 0.0,
                "messages": [{
                    "role": "user",
                    "content": [
                        { "type": "text", "text": prompt },
                        { "type": "image_url", "image_url": { "url": data_uri } }
                    ]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_openai_chat_text(&v))
        }
        "openai-responses" => {
            let url = resolve_openai_responses_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "input": [{
                    "role": "user",
                    "content": [
                        { "type": "input_text", "text": prompt },
                        { "type": "input_image", "image_url": data_uri }
                    ]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_openai_responses_text(&v))
        }
        "anthropic" => {
            let url = resolve_anthropic_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "max_tokens": svc.max_tokens.unwrap_or(2048),
                "messages": [{
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": { "type": "base64", "media_type": mime, "data": b64 }
                        },
                        { "type": "text", "text": prompt }
                    ]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header(
                    "anthropic-version",
                    svc.api_version.as_deref().unwrap_or("2023-06-01"),
                )
                .json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_anthropic_text(&v))
        }
        "gemini" => {
            let url = resolve_gemini_url(svc);
            let payload = json!({
                "contents": [{
                    "role": "user",
                    "parts": [
                        { "text": prompt },
                        { "inlineData": { "mimeType": mime, "data": b64 } }
                    ]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_gemini_text(&v))
        }
        "ollama" => {
            let url = resolve_ollama_chat_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "stream": false,
                "messages": [{
                    "role": "user",
                    "content": prompt,
                    "images": [b64]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_ollama_text(&v))
        }
        "mistral-ocr" => {
            let url = if trim_slash(&svc.base_url).ends_with("/ocr") {
                trim_slash(&svc.base_url)
            } else {
                join_url(&svc.base_url, "/ocr")
            };
            let payload = json!({
                "model": if svc.model.trim().is_empty() { "mistral-ocr-latest" } else { svc.model.trim() },
                "document": {
                    "type": "image_url",
                    "image_url": data_uri
                }
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let text = v["pages"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|p| p["markdown"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n\n")
                })
                .unwrap_or_default();
            Ok(text.trim().to_string())
        }
        "google-vision" => {
            let url = svc.base_url.clone();
            let payload = json!({
                "requests": [{
                    "image": { "content": b64 },
                    "features": [{ "type": "DOCUMENT_TEXT_DETECTION" }]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let text = v["responses"][0]["fullTextAnnotation"]["text"]
                .as_str()
                .or_else(|| v["responses"][0]["textAnnotations"][0]["description"].as_str())
                .unwrap_or("");
            Ok(text.trim().to_string())
        }
        "azure-vision" => {
            let url = if svc.base_url.contains("imageanalysis:analyze") {
                svc.base_url.clone()
            } else {
                join_url(
                    &svc.base_url,
                    "/computervision/imageanalysis:analyze?api-version=2024-02-01&features=read",
                )
            };
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Content-Type", "application/octet-stream")
                .body(image_bytes.to_vec());
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let mut lines: Vec<String> = Vec::new();
            if let Some(blocks) = v["readResult"]["blocks"].as_array() {
                for blk in blocks {
                    if let Some(ls) = blk["lines"].as_array() {
                        for line in ls {
                            if let Some(t) = line["text"].as_str() {
                                lines.push(t.to_string());
                            }
                        }
                    }
                }
            }
            Ok(lines.join("\n").trim().to_string())
        }
        "ocr-space" => {
            let form = format!(
                "base64Image={}&language={}&OCREngine=2",
                urlencoding::encode(&data_uri),
                urlencoding::encode(if ocr_lang_hint.len() == 3 {
                    ocr_lang_hint
                } else {
                    "eng"
                })
            );
            let req = build_request(&client, reqwest::Method::POST, &svc.base_url, svc)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(form);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let text = v["ParsedResults"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|r| r["ParsedText"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            Ok(text.trim().to_string())
        }
        "custom-http" => {
            let cfg = svc.custom_http.as_ref();
            let template = cfg
                .and_then(|c| c.body_template.as_deref())
                .unwrap_or("{\"imageBase64\":\"{{imageBase64}}\",\"mimeType\":\"{{mimeType}}\",\"model\":\"{{model}}\"}");
            let rendered = render_json_template(
                template,
                &[
                    ("imageBase64", &b64),
                    ("imageDataUri", &data_uri),
                    ("mimeType", mime),
                    ("model", &svc.model),
                    ("lang", ocr_lang_hint),
                ],
            );
            let ct = cfg
                .and_then(|c| c.content_type.as_deref())
                .unwrap_or("application/json");
            let req = build_request(&client, reqwest::Method::POST, &svc.base_url, svc)
                .header("Content-Type", ct)
                .body(rendered);
            let (_, v, raw) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            if let Some(path) = cfg.and_then(|c| c.response_path.as_deref()) {
                if let Some(extracted) = extract_json_path(&v, path) {
                    return Ok(extracted.trim().to_string());
                }
            }
            Ok(raw.trim().to_string())
        }
        other => Err(AiServiceError::InvalidConfig(format!(
            "Unsupported format for OCR: {other}"
        ))),
    }
}

/// Executes BYOK OCR/Vision and returns real or Vision-LLM-estimated bounding boxes
/// whenever supported by the provider, falling back to clearly labeled `"synthetic"`
/// geometry (`confidence: 0.0`) only when a provider returns plain text without coordinates.
#[allow(clippy::too_many_arguments)]
pub async fn run_ai_ocr_structured(
    svc: &AiServiceConfig,
    image_bytes: &[u8],
    mime_type: &str,
    ocr_lang_hint: &str,
    image_width: u32,
    image_height: u32,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<OcrStructuredResultDto, AiServiceError> {
    if !is_valid_http_url(&svc.base_url) {
        return Err(AiServiceError::InvalidConfig(
            "Invalid base URL (use http:// or https://).".into(),
        ));
    }
    let started = Instant::now();
    let resilience =
        ResilienceContext::for_ai(internet, svc.timeout_ms, 45_000, Arc::clone(health));
    let circuit_key = format!("ai:{}", svc.id);
    let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(image_bytes);
    let mime = if mime_type.trim().is_empty() {
        "image/png"
    } else {
        mime_type
    };
    let data_uri = format!("data:{mime};base64,{b64}");
    let provider_id = format!("byok:{}", svc.id);
    let provider_label = if svc.name.trim().is_empty() {
        if svc.model.trim().is_empty() {
            svc.api_format.as_str()
        } else {
            svc.model.as_str()
        }
    } else {
        svc.name.as_str()
    };
    let safe_w = image_width.max(1);
    let safe_h = image_height.max(1);

    let structured_prompt = format!(
        "Extract every visible line of text from this image in natural reading order (primary language hint: {ocr_lang_hint}). \
Return ONLY valid JSON with no markdown fences in the exact schema: \
{{\"lines\":[{{\"text\":\"exact line text\",\"bbox\":[x,y,w,h],\"confidence\":0.98}}]}} \
where x,y,w,h are integers in 0..1000 normalized to image width and height (x=left, y=top, w=width, h=height)."
    );

    match svc.api_format.as_str() {
        "google-vision" => {
            let url = if svc.base_url.contains(":annotate") {
                svc.base_url.clone()
            } else {
                join_url(&svc.base_url, "/images:annotate")
            };
            let payload = json!({
                "requests": [{
                    "image": { "content": b64 },
                    "features": [{ "type": "DOCUMENT_TEXT_DETECTION" }]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(parse_google_vision_structured_value(
                &v,
                safe_w,
                safe_h,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                started.elapsed().as_millis() as u64,
            ))
        }
        "azure-vision" => {
            let url = if svc.base_url.contains("imageanalysis:analyze") {
                svc.base_url.clone()
            } else {
                let ver = svc.api_version.as_deref().unwrap_or("2024-02-01");
                join_url(
                    &svc.base_url,
                    &format!("/computervision/imageanalysis:analyze?api-version={ver}&features=read"),
                )
            };
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Content-Type", "application/octet-stream")
                .body(image_bytes.to_vec());
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(parse_azure_vision_structured_value(
                &v,
                safe_w,
                safe_h,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                started.elapsed().as_millis() as u64,
            ))
        }
        "ocr-space" => {
            let form = format!(
                "base64Image={}&language={}&OCREngine=2&scale=true&isOverlayRequired=true",
                urlencoding::encode(&data_uri),
                urlencoding::encode(if ocr_lang_hint.len() == 3 {
                    ocr_lang_hint
                } else {
                    "eng"
                })
            );
            let req = build_request(&client, reqwest::Method::POST, &svc.base_url, svc)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(form);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            if v["IsErroredOnProcessing"].as_bool() == Some(true) {
                let msg = v["ErrorMessage"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("; ")
                    })
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| v["ErrorMessage"].as_str().map(str::to_string))
                    .or_else(|| v["ErrorDetails"].as_str().map(str::to_string))
                    .unwrap_or_else(|| "Erro no OCR.Space".to_string());
                return Err(AiServiceError::Api {
                    status: 400,
                    message: msg,
                });
            }
            Ok(parse_ocr_space_overlay_value(
                &v,
                safe_w,
                safe_h,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                started.elapsed().as_millis() as u64,
            ))
        }
        "openai-chat" | "azure-openai" => {
            let url = if svc.api_format == "azure-openai" {
                resolve_azure_openai_url(svc)
            } else {
                resolve_openai_chat_url(&svc.base_url)
            };
            let payload = json!({
                "model": svc.model,
                "temperature": 0.0,
                "response_format": { "type": "json_object" },
                "messages": [{
                    "role": "user",
                    "content": [
                        { "type": "text", "text": structured_prompt },
                        { "type": "image_url", "image_url": { "url": data_uri } }
                    ]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let raw = extract_openai_chat_text(&v);
            Ok(parse_multimodal_llm_ocr_json(
                &raw,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                safe_w,
                safe_h,
                started.elapsed().as_millis() as u64,
                "ai-vision",
            ))
        }
        "openai-responses" => {
            let url = resolve_openai_responses_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "input": [{
                    "role": "user",
                    "content": [
                        { "type": "input_text", "text": structured_prompt },
                        { "type": "input_image", "image_url": data_uri }
                    ]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let raw = extract_openai_responses_text(&v);
            Ok(parse_multimodal_llm_ocr_json(
                &raw,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                safe_w,
                safe_h,
                started.elapsed().as_millis() as u64,
                "ai-vision",
            ))
        }
        "anthropic" => {
            let url = resolve_anthropic_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "max_tokens": svc.max_tokens.unwrap_or(2048),
                "messages": [{
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": { "type": "base64", "media_type": mime, "data": b64 }
                        },
                        { "type": "text", "text": structured_prompt }
                    ]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header(
                    "anthropic-version",
                    svc.api_version.as_deref().unwrap_or("2023-06-01"),
                )
                .json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let raw = extract_anthropic_text(&v);
            Ok(parse_multimodal_llm_ocr_json(
                &raw,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                safe_w,
                safe_h,
                started.elapsed().as_millis() as u64,
                "ai-vision",
            ))
        }
        "gemini" => {
            let url = resolve_gemini_url(svc);
            let payload = json!({
                "contents": [{
                    "role": "user",
                    "parts": [
                        { "text": structured_prompt },
                        { "inlineData": { "mimeType": mime, "data": b64 } }
                    ]
                }],
                "generationConfig": {
                    "temperature": 0.0,
                    "responseMimeType": "application/json"
                }
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let raw = extract_gemini_text(&v);
            Ok(parse_multimodal_llm_ocr_json(
                &raw,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                safe_w,
                safe_h,
                started.elapsed().as_millis() as u64,
                "ai-vision",
            ))
        }
        "ollama" => {
            let url = resolve_ollama_chat_url(&svc.base_url);
            let payload = json!({
                "model": svc.model,
                "stream": false,
                "format": "json",
                "messages": [{
                    "role": "user",
                    "content": structured_prompt,
                    "images": [b64]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let raw = extract_ollama_text(&v);
            Ok(parse_multimodal_llm_ocr_json(
                &raw,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                safe_w,
                safe_h,
                started.elapsed().as_millis() as u64,
                "ai-vision",
            ))
        }
        "mistral-ocr" => {
            let plain =
                run_ai_ocr(svc, image_bytes, mime, ocr_lang_hint, proxy, internet, health).await?;
            Ok(synthesize_ocr_structured(
                &plain,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                safe_w,
                safe_h,
                started.elapsed().as_millis() as u64,
                "mistral-ocr",
            ))
        }
        "custom-http" => {
            let plain =
                run_ai_ocr(svc, image_bytes, mime, ocr_lang_hint, proxy, internet, health).await?;
            Ok(parse_multimodal_llm_ocr_json(
                &plain,
                &provider_id,
                provider_label,
                ocr_lang_hint,
                safe_w,
                safe_h,
                started.elapsed().as_millis() as u64,
                "ai-vision",
            ))
        }
        other => Err(AiServiceError::InvalidConfig(format!(
            "Unsupported format for OCR: {other}"
        ))),
    }
}

/* ================================================================ Speech-to-Text */

#[allow(clippy::too_many_arguments)]
pub async fn run_ai_stt(
    svc: &AiServiceConfig,
    audio_bytes: &[u8],
    mime_type: &str,
    lang_code: &str,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<String, AiServiceError> {
    if !is_valid_http_url(&svc.base_url) {
        return Err(AiServiceError::InvalidConfig(
            "Invalid base URL (use http:// or https://).".into(),
        ));
    }
    let resilience =
        ResilienceContext::for_ai(internet, svc.timeout_ms, 30_000, Arc::clone(health));
    let circuit_key = format!("ai:{}", svc.id);
    let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;
    let mime = if mime_type.trim().is_empty() {
        "audio/wav"
    } else {
        mime_type
    };
    let ext = if mime.contains("webm") {
        "webm"
    } else if mime.contains("mpeg") || mime.contains("mp3") {
        "mp3"
    } else if mime.contains("ogg") {
        "ogg"
    } else {
        "wav"
    };
    let effective_lang = lang_code;

    match svc.api_format.as_str() {
        "openai-whisper" => {
            let url = if trim_slash(&svc.base_url).ends_with("/audio/transcriptions") {
                trim_slash(&svc.base_url)
            } else {
                join_url(&svc.base_url, "/audio/transcriptions")
            };
            let model = if svc.model.trim().is_empty() {
                "whisper-1"
            } else {
                svc.model.trim()
            };
            let mut fields: Vec<(&str, &str)> = vec![("model", model)];
            let short_lang = effective_lang.split(['-', '_']).next().unwrap_or("");
            if !short_lang.is_empty() && !short_lang.eq_ignore_ascii_case("auto") {
                fields.push(("language", short_lang));
            }
            let filename = format!("audio.{ext}");
            let (ct, body) = build_multipart_body(&fields, Some(("file", &filename, mime, audio_bytes)));
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Content-Type", ct)
                .body(body);
            let (_, v, raw) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(v["text"].as_str().unwrap_or(raw.as_str()).trim().to_string())
        }
        "deepgram" => {
            let mut url = svc.base_url.clone();
            if !svc.model.trim().is_empty() && !url.contains("model=") {
                url = append_query_param(&url, "model", svc.model.trim());
            }
            if !effective_lang.is_empty()
                && !effective_lang.eq_ignore_ascii_case("auto")
                && !url.contains("language=")
            {
                url = append_query_param(&url, "language", effective_lang);
            }
            let mut req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Content-Type", mime)
                .body(audio_bytes.to_vec());
            if svc.auth_mode == AiAuthMode::Bearer && !svc.api_key.trim().is_empty() {
                req = req.header("Authorization", format!("Token {}", svc.api_key.trim()));
            }
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let transcript = v["results"]["channels"][0]["alternatives"][0]["transcript"]
                .as_str()
                .unwrap_or("");
            Ok(transcript.trim().to_string())
        }
        "assemblyai" => {
            let upload_url = join_url(&svc.base_url, "/upload");
            let up_req = build_request(&client, reqwest::Method::POST, &upload_url, svc)
                .header("Content-Type", "application/octet-stream")
                .body(audio_bytes.to_vec());
            let (_, up_v, _) =
                send_json_request(&client, up_req, &resilience, &circuit_key).await?;
            let audio_url = up_v["upload_url"].as_str().ok_or_else(|| {
                AiServiceError::InvalidResponse("AssemblyAI did not return upload_url".into())
            })?;
            let create_url = join_url(&svc.base_url, "/transcript");
            let mut body = json!({ "audio_url": audio_url });
            if !effective_lang.is_empty() && !effective_lang.eq_ignore_ascii_case("auto") {
                body["language_code"] = json!(effective_lang.split(['-', '_']).next().unwrap_or("en"));
            }
            let cr_req = build_request(&client, reqwest::Method::POST, &create_url, svc).json(&body);
            let (_, cr_v, _) =
                send_json_request(&client, cr_req, &resilience, &circuit_key).await?;
            if cr_v["status"].as_str() == Some("completed") {
                return Ok(cr_v["text"].as_str().unwrap_or("").trim().to_string());
            }
            let id = cr_v["id"].as_str().ok_or_else(|| {
                AiServiceError::InvalidResponse("AssemblyAI did not return a transcript ID".into())
            })?;
            let poll_url = join_url(&svc.base_url, &format!("/transcript/{id}"));
            for _ in 0..30 {
                tokio::time::sleep(Duration::from_millis(600)).await;
                let p_req = build_request(&client, reqwest::Method::GET, &poll_url, svc);
                let (_, pv, _) =
                    send_json_request(&client, p_req, &resilience, &circuit_key).await?;
                match pv["status"].as_str() {
                    Some("completed") => {
                        return Ok(pv["text"].as_str().unwrap_or("").trim().to_string());
                    }
                    Some("error") => {
                        return Err(AiServiceError::InvalidResponse(
                            pv["error"]
                                .as_str()
                                .unwrap_or("AssemblyAI transcription error")
                                .to_string(),
                        ));
                    }
                    _ => {}
                }
            }
            Err(AiServiceError::InvalidResponse(
                "Timed out waiting for AssemblyAI transcription".into(),
            ))
        }
        "gemini-audio" => {
            let url = resolve_gemini_url(svc);
            let b64 = base64::engine::general_purpose::STANDARD.encode(audio_bytes);
            let prompt = format!(
                "Transcribe the following audio accurately (language hint: {}). Return ONLY the transcript text.",
                if effective_lang.is_empty() { "auto" } else { effective_lang }
            );
            let payload = json!({
                "contents": [{
                    "role": "user",
                    "parts": [
                        { "text": prompt },
                        { "inlineData": { "mimeType": mime, "data": b64 } }
                    ]
                }]
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(extract_gemini_text(&v))
        }
        "elevenlabs-stt" => {
            let url = if trim_slash(&svc.base_url).ends_with("/speech-to-text") {
                trim_slash(&svc.base_url)
            } else {
                join_url(&svc.base_url, "/speech-to-text")
            };
            let model = if svc.model.trim().is_empty() {
                "scribe_v1"
            } else {
                svc.model.trim()
            };
            let filename = format!("audio.{ext}");
            let (ct, body) = build_multipart_body(
                &[("model_id", model)],
                Some(("file", &filename, mime, audio_bytes)),
            );
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Content-Type", ct)
                .body(body);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            Ok(v["text"].as_str().unwrap_or("").trim().to_string())
        }
        "azure-speech-stt" => {
            let lang = if effective_lang.is_empty() || effective_lang.eq_ignore_ascii_case("auto") {
                "en-US"
            } else {
                effective_lang
            };
            let url = if svc.base_url.contains("language=") {
                svc.base_url.clone()
            } else {
                append_query_param(&svc.base_url, "language", lang)
            };
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Content-Type", mime)
                .body(audio_bytes.to_vec());
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let text = v["DisplayText"]
                .as_str()
                .or_else(|| v["NBest"][0]["Display"].as_str())
                .unwrap_or("");
            Ok(text.trim().to_string())
        }
        "custom-http" => {
            let cfg = svc.custom_http.as_ref();
            let b64 = base64::engine::general_purpose::STANDARD.encode(audio_bytes);
            let template = cfg
                .and_then(|c| c.body_template.as_deref())
                .unwrap_or("{\"audioBase64\":\"{{audioBase64}}\",\"mimeType\":\"{{mimeType}}\",\"language\":\"{{lang}}\"}");
            let rendered = render_json_template(
                template,
                &[
                    ("audioBase64", &b64),
                    ("mimeType", mime),
                    ("lang", effective_lang),
                    ("model", &svc.model),
                ],
            );
            let ct = cfg
                .and_then(|c| c.content_type.as_deref())
                .unwrap_or("application/json");
            let req = build_request(&client, reqwest::Method::POST, &svc.base_url, svc)
                .header("Content-Type", ct)
                .body(rendered);
            let (_, v, raw) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            if let Some(path) = cfg.and_then(|c| c.response_path.as_deref()) {
                if let Some(extracted) = extract_json_path(&v, path) {
                    return Ok(extracted.trim().to_string());
                }
            }
            Ok(raw.trim().to_string())
        }
        other => Err(AiServiceError::InvalidConfig(format!(
            "Unsupported format for STT: {other}"
        ))),
    }
}

/* ================================================================ Text-to-Speech */

#[allow(clippy::too_many_arguments)]
pub async fn run_ai_tts(
    svc: &AiServiceConfig,
    text: &str,
    lang_code: &str,
    slower: bool,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<(Vec<u8>, String), AiServiceError> {
    if !is_valid_http_url(&svc.base_url) {
        return Err(AiServiceError::InvalidConfig(
            "Invalid base URL (use http:// or https://).".into(),
        ));
    }
    let resilience =
        ResilienceContext::for_ai(internet, svc.timeout_ms, 30_000, Arc::clone(health));
    let circuit_key = format!("ai:{}", svc.id);
    let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;
    let base_speed = svc.speech_speed.unwrap_or(1.0);
    let speed = if slower {
        (base_speed * 0.78).clamp(0.25, 4.0)
    } else {
        base_speed.clamp(0.25, 4.0)
    };

    match svc.api_format.as_str() {
        "openai-tts" => {
            let url = if trim_slash(&svc.base_url).ends_with("/audio/speech") {
                trim_slash(&svc.base_url)
            } else {
                join_url(&svc.base_url, "/audio/speech")
            };
            let format = svc.audio_format.as_deref().unwrap_or("mp3");
            let payload = json!({
                "model": if svc.model.trim().is_empty() { "gpt-4o-mini-tts" } else { svc.model.trim() },
                "voice": svc.voice.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or("alloy"),
                "input": text,
                "response_format": format,
                "speed": speed
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, bytes, ct) = send_bytes_request(&client, req, &resilience, &circuit_key).await?;
            Ok((bytes, ct))
        }
        "elevenlabs-tts" => {
            let voice_id = svc
                .voice
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("EXAVITQu4vr4xnSDxMaL");
            let url = if svc.base_url.contains("/text-to-speech/") {
                svc.base_url.clone()
            } else {
                join_url(
                    &svc.base_url,
                    &format!("/text-to-speech/{}", urlencoding::encode(voice_id)),
                )
            };
            let payload = json!({
                "text": text,
                "model_id": if svc.model.trim().is_empty() { "eleven_multilingual_v2" } else { svc.model.trim() }
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header("Accept", "audio/mpeg")
                .json(&payload);
            let (_, bytes, ct) = send_bytes_request(&client, req, &resilience, &circuit_key).await?;
            Ok((bytes, ct))
        }
        "gemini-tts" => {
            let url = resolve_gemini_url(svc);
            let voice = svc
                .voice
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Kore");
            let payload = json!({
                "contents": [{ "role": "user", "parts": [{ "text": text }] }],
                "generationConfig": {
                    "responseModalities": ["AUDIO"],
                    "speechConfig": {
                        "voiceConfig": {
                            "prebuiltVoiceConfig": { "voiceName": voice }
                        }
                    }
                }
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let part = &v["candidates"][0]["content"]["parts"][0]["inlineData"];
            let b64 = part["data"].as_str().ok_or_else(|| {
                AiServiceError::InvalidResponse("Gemini TTS did not return audio data".into())
            })?;
            let mime = part["mimeType"].as_str().unwrap_or("audio/L16;rate=24000");
            let raw_bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|e| AiServiceError::InvalidResponse(e.to_string()))?;
            if mime.contains("L16") || mime.contains("pcm") {
                Ok((pcm16_to_wav(&raw_bytes, 24_000, 1), "audio/wav".to_string()))
            } else {
                Ok((raw_bytes, mime.to_string()))
            }
        }
        "google-cloud-tts" => {
            let payload = json!({
                "input": { "text": text },
                "voice": {
                    "languageCode": if lang_code.is_empty() { "en-US" } else { lang_code },
                    "name": svc.voice.as_deref().unwrap_or("")
                },
                "audioConfig": {
                    "audioEncoding": "MP3",
                    "speakingRate": speed
                }
            });
            let req = build_request(&client, reqwest::Method::POST, &svc.base_url, svc).json(&payload);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let b64 = v["audioContent"].as_str().ok_or_else(|| {
                AiServiceError::InvalidResponse("Google Cloud TTS did not return audioContent".into())
            })?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|e| AiServiceError::InvalidResponse(e.to_string()))?;
            Ok((bytes, "audio/mpeg".to_string()))
        }
        "azure-speech-tts" => {
            let voice = svc
                .voice
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("en-US-JennyNeural");
            let xml_lang = if lang_code.is_empty() { "en-US" } else { lang_code };
            let ssml = format!(
                "<speak version='1.0' xml:lang='{}'><voice name='{}'><prosody rate='{:.2}'>{}</prosody></voice></speak>",
                html_escape(xml_lang),
                html_escape(voice),
                speed,
                html_escape(text)
            );
            let req = build_request(&client, reqwest::Method::POST, &svc.base_url, svc)
                .header("Content-Type", "application/ssml+xml")
                .header("X-Microsoft-OutputFormat", "audio-24khz-96kbitrate-mono-mp3")
                .body(ssml);
            let (_, bytes, ct) = send_bytes_request(&client, req, &resilience, &circuit_key).await?;
            Ok((bytes, ct))
        }
        "cartesia-tts" => {
            let url = if trim_slash(&svc.base_url).ends_with("/tts/bytes") {
                trim_slash(&svc.base_url)
            } else {
                join_url(&svc.base_url, "/tts/bytes")
            };
            let payload = json!({
                "model_id": if svc.model.trim().is_empty() { "sonic-2" } else { svc.model.trim() },
                "transcript": text,
                "voice": {
                    "mode": "id",
                    "id": svc.voice.as_deref().unwrap_or("a0e99841-438c-4a64-b679-ae501e7d6091")
                },
                "output_format": {
                    "container": "wav",
                    "encoding": "pcm_s16le",
                    "sample_rate": 24000
                }
            });
            let req = build_request(&client, reqwest::Method::POST, &url, svc)
                .header(
                    "Cartesia-Version",
                    svc.api_version.as_deref().unwrap_or("2025-04-16"),
                )
                .json(&payload);
            let (_, bytes, ct) = send_bytes_request(&client, req, &resilience, &circuit_key).await?;
            Ok((bytes, ct))
        }
        "custom-http" => {
            let cfg = svc.custom_http.as_ref();
            let template = cfg
                .and_then(|c| c.body_template.as_deref())
                .unwrap_or("{\"text\":\"{{text}}\",\"voice\":\"{{voice}}\",\"lang\":\"{{lang}}\"}");
            let rendered = render_json_template(
                template,
                &[
                    ("text", text),
                    ("voice", svc.voice.as_deref().unwrap_or("")),
                    ("lang", lang_code),
                    ("model", &svc.model),
                ],
            );
            let ct = cfg
                .and_then(|c| c.content_type.as_deref())
                .unwrap_or("application/json");
            let req = build_request(&client, reqwest::Method::POST, &svc.base_url, svc)
                .header("Content-Type", ct)
                .body(rendered);
            let resp_type = cfg
                .and_then(|c| c.response_type.as_deref())
                .unwrap_or("audio");
            if resp_type == "json-audio-base64" || resp_type == "base64-audio" {
                let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
                let path = cfg
                    .and_then(|c| c.response_path.as_deref())
                    .unwrap_or("audio");
                let b64 = extract_json_path(&v, path).ok_or_else(|| {
                    AiServiceError::InvalidResponse("Base64 audio path not found".into())
                })?;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(b64.trim())
                    .map_err(|e| AiServiceError::InvalidResponse(e.to_string()))?;
                Ok((bytes, "audio/mpeg".to_string()))
            } else {
                let (_, bytes, mime) = send_bytes_request(&client, req, &resilience, &circuit_key).await?;
                Ok((bytes, mime))
            }
        }
        other => Err(AiServiceError::InvalidConfig(format!(
            "Unsupported format for TTS: {other}"
        ))),
    }
}

/* ================================================================ Models & Test */

pub async fn fetch_ai_models(
    svc: &AiServiceConfig,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<Vec<String>, AiServiceError> {
    if !is_valid_http_url(&svc.base_url) {
        return Err(AiServiceError::InvalidConfig("Invalid base URL.".into()));
    }
    let resilience =
        ResilienceContext::for_ai(internet, svc.timeout_ms, 15_000, Arc::clone(health));
    let circuit_key = format!("ai:{}", svc.id);
    let client = build_http_client_for_internet(internet, proxy, Some(&svc.base_url))?;

    match svc.api_format.as_str() {
        "ollama" => {
            let url = join_url(&svc.base_url, "/api/tags");
            let req = build_request(&client, reqwest::Method::GET, &url, svc);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let list = v["models"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m["name"].as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            Ok(list)
        }
        "gemini" | "gemini-search" | "gemini-audio" | "gemini-tts" => {
            let url = join_url(&svc.base_url, "/models");
            let req = build_request(&client, reqwest::Method::GET, &url, svc);
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let list = v["models"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m["name"].as_str())
                        .map(|n| n.trim_start_matches("models/").to_string())
                        .collect()
                })
                .unwrap_or_default();
            Ok(list)
        }
        _ => {
            let base = trim_slash(&svc.base_url);
            let url = if base.ends_with("/models") {
                base
            } else {
                format!("{base}/models")
            };
            let mut req = build_request(&client, reqwest::Method::GET, &url, svc);
            if svc.api_format == "anthropic" {
                req = req.header(
                    "anthropic-version",
                    svc.api_version.as_deref().unwrap_or("2023-06-01"),
                );
            }
            let (_, v, _) = send_json_request(&client, req, &resilience, &circuit_key).await?;
            let list = v["data"]
                .as_array()
                .or_else(|| v["models"].as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| {
                            m["id"]
                                .as_str()
                                .or_else(|| m["name"].as_str())
                                .map(String::from)
                        })
                        .collect()
                })
                .unwrap_or_default();
            Ok(list)
        }
    }
}

pub async fn test_ai_service(
    svc: &AiServiceConfig,
    proxy: &ProxyOptions,
    internet: &InternetOptions,
    health: &Arc<SystemHealthManager>,
) -> AiTestResult {
    let started = Instant::now();
    if !is_valid_http_url(&svc.base_url) {
        return AiTestResult {
            ok: false,
            latency_ms: 0,
            status_code: None,
            message: "Invalid base URL. Provide an http:// or https:// URL.".into(),
            detail: None,
        };
    }

    let result: Result<(String, Option<String>), AiServiceError> = match svc.capability {
        AiCapability::Translation => {
            run_ai_translation(
                svc,
                "Hello",
                "English",
                "en",
                "Portuguese",
                "pt",
                proxy,
                internet,
                health,
            )
            .await
            .map(|tr| ("Connection validated successfully.".to_string(), Some(tr)))
        }
        AiCapability::WebSearch => {
            run_ai_web_search(
                svc,
                "Rust programming language",
                "Portuguese",
                "pt",
                proxy,
                internet,
                health,
            )
            .await
            .map(|out| {
                let sample = if !out.answer.is_empty() {
                    out.answer.chars().take(120).collect()
                } else {
                    format!("{} fontes encontradas", out.sources.len())
                };
                ("Pesquisa web validada com sucesso.".to_string(), Some(sample))
            })
        }
        AiCapability::Tts => {
            run_ai_tts(svc, "Hello", "en-US", false, proxy, internet, health)
                .await
                .map(|(bytes, mime)| {
                    (
                        "Speech synthesis validated successfully.".to_string(),
                        Some(format!("{} bytes ({mime})", bytes.len())),
                    )
                })
        }
        AiCapability::Ocr => {
            // Minimal valid 1x1 white PNG
            const TINY_PNG: &[u8] = &[
                0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49,
                0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02,
                0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44,
                0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00, 0x00, 0x03, 0x01, 0x01,
                0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44,
                0xAE, 0x42, 0x60, 0x82,
            ];
            run_ai_ocr(svc, TINY_PNG, "image/png", "eng", proxy, internet, health)
                .await
                .map(|txt| ("OCR / Vision validated successfully.".to_string(), Some(txt)))
        }
        AiCapability::Stt => {
            // Minimal valid 0.1s silent 16kHz mono WAV
            let silent = vec![0u8; 3200];
            let wav = pcm16_to_wav(&silent, 16_000, 1);
            run_ai_stt(svc, &wav, "audio/wav", "en", proxy, internet, health)
                .await
                .map(|txt| ("STT validado com sucesso.".to_string(), Some(txt)))
        }
    };

    let latency_ms = started.elapsed().as_millis() as u64;
    match result {
        Ok((message, detail)) => AiTestResult {
            ok: true,
            latency_ms,
            status_code: Some(200),
            message,
            detail,
        },
        Err(AiServiceError::Api { status, message }) => AiTestResult {
            ok: false,
            latency_ms,
            status_code: Some(status),
            message,
            detail: None,
        },
        Err(err) => AiTestResult {
            ok: false,
            latency_ms,
            status_code: None,
            message: err.to_string(),
            detail: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn transform_prompts_summarize_respects_length_rubric() {
        let (short_prompt, _) = build_transform_prompts("summarize", "short", "formal", "Português");
        assert!(short_prompt.contains("SHORT summary"));
        assert!(short_prompt.contains("Português"));

        let (medium_prompt, _) = build_transform_prompts("summarize", "medium", "formal", "");
        assert!(medium_prompt.contains("MEDIUM summary"));
        assert!(medium_prompt.contains("exact same language as the input text"));

        let (long_prompt, _) = build_transform_prompts("summarize", "long", "formal", "auto");
        assert!(long_prompt.contains("LONG, thorough executive summary"));
    }

    #[test]
    fn transform_prompts_rewrite_respects_style_rubric() {
        for (style, marker) in [
            ("formal", "FORMAL, polished"),
            ("casual", "CASUAL, warm"),
            ("concise", "maximally CONCISE"),
            ("detailed", "DETAILED, thorough"),
            ("simplified", "SIMPLIFIED, plain-language"),
        ] {
            let (prompt, _) = build_transform_prompts("rewrite", "medium", style, "");
            assert!(
                prompt.contains(marker),
                "expected rewrite prompt for {style} to contain {marker}"
            );
            assert!(prompt.contains("stylistic rewriting"));
        }
    }

    #[test]
    fn sanitize_transform_output_strips_code_fence() {
        assert_eq!(
            sanitize_transform_output("```text\nResumo final do texto\n```"),
            "Resumo final do texto"
        );
        assert_eq!(
            sanitize_transform_output("```\nResumo final do texto\n```"),
            "Resumo final do texto"
        );
    }

    #[test]
    fn sanitize_transform_output_strips_preambles() {
        assert_eq!(
            sanitize_transform_output("Here is the summary:\nO texto resume a ideia"),
            "O texto resume a ideia"
        );
        assert_eq!(
            sanitize_transform_output("Resumo:\nConteudo curto"),
            "Conteudo curto"
        );
        assert_eq!(
            sanitize_transform_output("Aqui está o resumo:\nConteudo curto"),
            "Conteudo curto"
        );
    }

    #[test]
    fn sanitize_transform_output_strips_symmetric_quotes() {
        assert_eq!(
            sanitize_transform_output("\"Texto entre aspas\""),
            "Texto entre aspas"
        );
        assert_eq!(
            sanitize_transform_output("\u{201C}Texto entre aspas\u{201D}"),
            "Texto entre aspas"
        );
        // Inner quotes are preserved because the answer is not fully wrapped.
        assert_eq!(
            sanitize_transform_output("\"Texto \"com\" aspas internas\""),
            "\"Texto \"com\" aspas internas\""
        );
    }

    #[test]
    fn sanitize_transform_output_keeps_clean_text_untouched() {
        assert_eq!(
            sanitize_transform_output("  Um resumo normal.  "),
            "Um resumo normal."
        );
        assert_eq!(sanitize_transform_output("   "), "");
    }

    async fn spawn_mock_server(
        status: u16,
        content_type: &'static str,
        body: Vec<u8>,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = vec![0u8; 8192];
                let _ = socket.read(&mut buf).await;
                let header = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(header.as_bytes()).await;
                let _ = socket.write_all(&body).await;
            }
        });
        format!("http://{}", addr)
    }

    #[test]
    fn normalizes_exclusive_capabilities_and_preserves_multi_active() {
        let cfg = AiServicesConfig {
            services: vec![
                AiServiceConfig {
                    id: "tr1".into(),
                    numeric_id: 10001,
                    name: "GPT".into(),
                    capability: AiCapability::Translation,
                    enabled: true,
                    ..Default::default()
                },
                AiServiceConfig {
                    id: "tr2".into(),
                    numeric_id: 10002,
                    name: "Claude".into(),
                    capability: AiCapability::Translation,
                    enabled: true,
                    ..Default::default()
                },
                AiServiceConfig {
                    id: "tts1".into(),
                    numeric_id: 10003,
                    name: "OpenAI TTS".into(),
                    capability: AiCapability::Tts,
                    enabled: true,
                    ..Default::default()
                },
                AiServiceConfig {
                    id: "tts2".into(),
                    numeric_id: 10004,
                    name: "ElevenLabs".into(),
                    capability: AiCapability::Tts,
                    enabled: true,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
        .normalized();

        assert!(cfg.services[0].enabled);
        assert!(cfg.services[1].enabled);
        assert!(cfg.services[2].enabled);
        assert!(!cfg.services[3].enabled);
        assert_eq!(cfg.active_tts_service().map(|s| s.id.as_str()), Some("tts1"));
    }

    #[test]
    fn pcm16_to_wav_produces_valid_riff_header() {
        let wav = pcm16_to_wav(&[0u8; 64], 24_000, 1);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(wav.len(), 44 + 64);
    }

    #[test]
    fn json_path_and_html_escape_work_safely() {
        let v = json!({ "choices": [{ "message": { "content": "Olá <script>" } }] });
        let extracted = extract_json_path(&v, "choices[0].message.content");
        assert_eq!(extracted.as_deref(), Some("Olá <script>"));
        let html = build_web_search_html(
            "Test",
            "q",
            "Answer <script>alert(1)</script>",
            &[AiWebSearchSource {
                title: "Bad".into(),
                url: "javascript:alert(1)".into(),
                snippet: "safe".into(),
            }],
        );
        assert!(!html.contains("<script>"));
        assert!(!html.contains("javascript:"));
    }

    #[tokio::test]
    async fn openai_chat_translation_roundtrip() {
        let body = serde_json::to_vec(&json!({
            "choices": [{ "message": { "content": "Olá mundo" } }]
        }))
        .unwrap();
        let base = spawn_mock_server(200, "application/json", body).await;
        let svc = AiServiceConfig {
            id: "test-tr".into(),
            numeric_id: 10001,
            name: "Mock OpenAI".into(),
            capability: AiCapability::Translation,
            api_format: "openai-chat".into(),
            enabled: true,
            base_url: base,
            api_key: "sk-test".into(),
            model: "gpt-4o-mini".into(),
            ..Default::default()
        };
        let health = Arc::new(SystemHealthManager::new());
        let internet = InternetOptions::default();
        let out = run_ai_translation(
            &svc,
            "Hello world",
            "English",
            "en",
            "Portuguese",
            "pt",
            &ProxyOptions::default(),
            &internet,
            &health,
        )
        .await
        .expect("translation ok");
        assert_eq!(out, "Olá mundo");
    }

    #[tokio::test]
    async fn tavily_web_search_and_openai_tts_roundtrip() {
        let search_body = serde_json::to_vec(&json!({
            "answer": "Rust is a systems language.",
            "results": [{
                "title": "Rust Lang",
                "url": "https://www.rust-lang.org",
                "content": "Fast and safe"
            }]
        }))
        .unwrap();
        let search_base = spawn_mock_server(200, "application/json", search_body).await;
        let search_svc = AiServiceConfig {
            id: "test-tavily".into(),
            numeric_id: 10002,
            name: "Tavily".into(),
            capability: AiCapability::WebSearch,
            api_format: "tavily".into(),
            enabled: true,
            base_url: search_base,
            api_key: "tvly-test".into(),
            ..Default::default()
        };
        let health = Arc::new(SystemHealthManager::new());
        let internet = InternetOptions::default();
        let search_out = run_ai_web_search(
            &search_svc,
            "Rust",
            "Portuguese",
            "pt",
            &ProxyOptions::default(),
            &internet,
            &health,
        )
        .await
        .expect("search ok");
        assert_eq!(search_out.answer, "Rust is a systems language.");
        assert_eq!(search_out.sources.len(), 1);
        assert_eq!(search_out.primary_link, "https://www.rust-lang.org");

        let tts_base = spawn_mock_server(200, "audio/mpeg", vec![0x49, 0x44, 0x33, 0x04]).await;
        let tts_svc = AiServiceConfig {
            id: "test-tts".into(),
            numeric_id: 10003,
            name: "OpenAI TTS".into(),
            capability: AiCapability::Tts,
            api_format: "openai-tts".into(),
            enabled: true,
            base_url: tts_base,
            api_key: "sk-test".into(),
            model: "gpt-4o-mini-tts".into(),
            voice: Some("alloy".into()),
            ..Default::default()
        };
        let (bytes, mime) = run_ai_tts(
            &tts_svc,
            "Hi",
            "en-US",
            false,
            &ProxyOptions::default(),
            &internet,
            &health,
        )
        .await
        .expect("tts ok");
        assert_eq!(bytes, vec![0x49, 0x44, 0x33, 0x04]);
        assert!(mime.contains("audio/mpeg"));
    }

    #[tokio::test]
    async fn ai_translation_retries_transient_429_and_updates_health_metrics() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let ok_body = serde_json::to_vec(&json!({
            "choices": [{ "message": { "content": "Recuperado com sucesso" } }]
        }))
        .unwrap();

        tokio::spawn(async move {
            // Attempt 1: 429 with Retry-After: 0
            if let Ok((mut s1, _)) = listener.accept().await {
                let mut buf = vec![0u8; 8192];
                let _ = s1.read(&mut buf).await;
                let err_body = br#"{"error":{"message":"rate limit"}}"#;
                let header = format!(
                    "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nRetry-After: 0\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    err_body.len()
                );
                let _ = s1.write_all(header.as_bytes()).await;
                let _ = s1.write_all(err_body).await;
            }
            // Attempt 2: 200 OK
            if let Ok((mut s2, _)) = listener.accept().await {
                let mut buf = vec![0u8; 8192];
                let _ = s2.read(&mut buf).await;
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    ok_body.len()
                );
                let _ = s2.write_all(header.as_bytes()).await;
                let _ = s2.write_all(&ok_body).await;
            }
        });

        let svc = AiServiceConfig {
            id: "test-tr-retry".into(),
            numeric_id: 10009,
            name: "Retryable OpenAI".into(),
            capability: AiCapability::Translation,
            api_format: "openai-chat".into(),
            enabled: true,
            base_url: format!("http://{addr}"),
            api_key: "sk-test".into(),
            model: "gpt-4o-mini".into(),
            ..Default::default()
        };
        let health = Arc::new(SystemHealthManager::new());
        let internet = InternetOptions {
            max_retries: 2,
            base_backoff_ms: 50,
            max_backoff_ms: 200,
            ..Default::default()
        };

        let out = run_ai_translation(
            &svc,
            "Recover",
            "English",
            "en",
            "Portuguese",
            "pt",
            &ProxyOptions::default(),
            &internet,
            &health,
        )
        .await
        .expect("should succeed on retry");
        assert_eq!(out, "Recuperado com sucesso");

        let m = health.metrics_snapshot();
        assert_eq!(m.retried_requests, 1);
        assert_eq!(m.total_retry_attempts, 1);
        assert_eq!(m.recovered_after_retry_count, 1);
        assert_eq!(m.retry_after_honored_count, 1);
    }
}
