use crate::assets::{HistoryPluginDescriptor, LanguageInfo, ServiceDescriptor};
use crate::config::{HistoryEntry, Options};
use crate::resilience::{
    execute_resilient_request, extract_retry_after_ms, is_retryable_http_status, now_unix_ms,
    ResilienceContext, ResilientHttpError,
};
use crate::system_health::{inspect_google_free_response, SystemHealthManager};
use crate::token_fetcher::{
    build_http_client_for_internet, is_bing_auth_failure, ServiceTokens, TokenManager,
};
use boa_engine::object::ObjectInitializer;
use boa_engine::property::Attribute;
use boa_engine::{Context, JsArgs, JsResult, JsString, JsValue, NativeFunction, Source};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use thiserror::Error;

pub const CAP_TRANSLATE: i32 = 1;
pub const CAP_DETECT_LANGUAGE: i32 = 2;
pub const CAP_LISTEN: i32 = 4;
pub const CAP_DICTIONARY: i32 = 8;

#[derive(Debug, Error)]
pub enum JsRuntimeError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JavaScript execution error: {0}")]
    Js(String),
    #[error("HTTP request error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("{0}")]
    Resilience(String),
    #[error("Session expired on service #{service_id} (HTTP {status})")]
    AuthExpired { service_id: i32, status: u16 },
    #[error("Google Free blocked/CAPTCHA: {0}")]
    GoogleFreeBlocked(String),
    #[error("Service not found: {0}")]
    ServiceNotFound(String),
    #[error("History plugin not found: {0}")]
    PluginNotFound(String),
    #[error("Service returned no valid request data")]
    InvalidRequestData,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServiceMeta {
    pub id: i32,
    pub folder_name: String,
    pub name: String,
    pub info: String,
    pub capabilities: i32,
    pub icon_data_url: Option<String>,
    pub supported_languages: Vec<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_ai: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_service_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_format: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranslationOutput {
    pub service_id: i32,
    pub service_name: String,
    pub translation: String,
    pub source_language: i32,
    pub target_language: i32,
    pub data: String,
    pub service_link: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
struct JsRequestData {
    method: i32,
    uri: String,
    data: String,
    headers: String,
    codepage: i32,
    response_handler: String,
}

#[derive(Debug, Clone)]
struct JsResponseData {
    translation: String,
    source_language: i32,
    translation_language: i32,
    data: String,
    next_request_handler: String,
}

fn md5_native(_this: &JsValue, args: &[JsValue], ctx: &mut Context) -> JsResult<JsValue> {
    let input = args
        .get_or_undefined(0)
        .to_string(ctx)?
        .to_std_string_escaped();
    let mut hasher = Md5::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    Ok(JsValue::from(JsString::from(hex)))
}

fn build_context(
    common_js: &str,
    service_js: &str,
    options: &Options,
    tokens: &ServiceTokens,
    ui_lang_code: &str,
) -> Result<Context, JsRuntimeError> {
    let mut ctx = Context::default();

    // Register Utils.md5 for youdao/Service.js
    let utils_obj = ObjectInitializer::new(&mut ctx)
        .function(NativeFunction::from_fn_ptr(md5_native), boa_engine::js_string!("md5"), 1)
        .build();
    ctx.register_global_property(
        boa_engine::js_string!("Utils"),
        utils_obj,
        Attribute::all(),
    )
    .map_err(|e| JsRuntimeError::Js(e.to_string()))?;

    const ES5_SHIM: &str = r#"
if (!String.prototype.substr) {
  String.prototype.substr = function(start, len) {
    var s = String(this), n = s.length;
    var i = start < 0 ? Math.max(n + start, 0) : Math.min(start, n);
    var l = len === undefined ? n - i : Math.max(0, Math.min(len, n - i));
    return s.slice(i, i + l);
  };
}
if (typeof escape !== "function") {
  escape = function(str) {
    var s = String(str), out = "", safe = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@*_+-./";
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 128 && safe.indexOf(s.charAt(i)) !== -1) out += s.charAt(i);
      else if (c < 256) out += "%" + ("00" + c.toString(16).toUpperCase()).slice(-2);
      else out += "%u" + ("0000" + c.toString(16).toUpperCase()).slice(-4);
    }
    return out;
  };
}
if (typeof unescape !== "function") {
  unescape = function(str) {
    return String(str).replace(/%u([0-9A-Fa-f]{4})|%([0-9A-Fa-f]{2})/g, function(_, u4, u2) {
      return String.fromCharCode(parseInt(u4 || u2, 16));
    });
  };
}
"#;
    ctx.eval(Source::from_bytes(ES5_SHIM.as_bytes()))
        .map_err(|e| JsRuntimeError::Js(format!("ES5_SHIM: {e}")))?;

    ctx.eval(Source::from_bytes(common_js.as_bytes()))
        .map_err(|e| JsRuntimeError::Js(format!("Common.js: {e}")))?;
    ctx.eval(Source::from_bytes(service_js.as_bytes()))
        .map_err(|e| JsRuntimeError::Js(format!("Service.js: {e}")))?;

    // Service endpoints may answer with an HTML error page instead of JSON; never throw on it.
    const SAFE_PARSE_JSON: &str = r#"
var __origParseJSON = parseJSON;
parseJSON = function(a) {
  if (typeof a !== "string") return null;
  var t = a.replace(/^\s+/, "");
  if (!t || t.charAt(0) === "<") return null;
  try { return __origParseJSON(a); } catch (e) {
    try { return JSON.parse(a); } catch (_) { return null; }
  }
};
"#;
    ctx.eval(Source::from_bytes(SAFE_PARSE_JSON.as_bytes()))
        .map_err(|e| JsRuntimeError::Js(format!("SAFE_PARSE_JSON: {e}")))?;

    // Inject runtime Options used across Common.js & Service.js scripts
    let pref_domain = if options.advanced.preferred_domain.trim().is_empty() {
        "com"
    } else {
        options.advanced.preferred_domain.trim()
    };
    let google_tkk = if tokens.google_tkk.is_empty() {
        "440610.3037069800"
    } else {
        &tokens.google_tkk
    };
    let mut init_opts = String::new();
    let pairs: [(&str, &str); 14] = [
        ("LanguageCode", ui_lang_code),
        ("PreferredDomain", pref_domain),
        ("GoogleDomain", pref_domain),
        ("GoogleTkk", google_tkk),
        ("IG", &tokens.bing_ig),
        ("BingToken", &tokens.bing_token),
        ("BingKey", &tokens.bing_key),
        ("BingCookie", &tokens.bing_cookie),
        ("YandexAppId", &tokens.yandex_app_id),
        ("PromtPaft", &tokens.promt_paft),
        ("PromtCookie", &tokens.promt_cookie),
        ("PromtXsrf", &tokens.promt_xsrf),
        ("BaiduCookie", &tokens.baidu_cookie),
        ("BaiduGtk", &tokens.baidu_gtk),
    ];
    for (k, v) in pairs {
        let escaped = serde_json::to_string(v).unwrap_or_else(|_| "\"\"".into());
        init_opts.push_str(&format!("addOption({k:?}, {escaped});\n"));
    }
    let btok = serde_json::to_string(&tokens.baidu_token).unwrap_or_else(|_| "\"\"".into());
    init_opts.push_str(&format!("addOption(\"BaiduToken\", {btok});\n"));

    ctx.eval(Source::from_bytes(init_opts.as_bytes()))
        .map_err(|e| JsRuntimeError::Js(format!("Inject Options: {e}")))?;

    Ok(ctx)
}

fn eval_str(ctx: &mut Context, code: &str) -> Result<String, JsRuntimeError> {
    let val = ctx
        .eval(Source::from_bytes(code.as_bytes()))
        .map_err(|e| JsRuntimeError::Js(e.to_string()))?;
    if val.is_null() || val.is_undefined() {
        return Ok(String::new());
    }
    val.to_string(ctx)
        .map(|s| s.to_std_string_escaped())
        .map_err(|e| JsRuntimeError::Js(e.to_string()))
}

fn extract_json(ctx: &mut Context, expr: &str) -> Result<serde_json::Value, JsRuntimeError> {
    let code = format!("JSON.stringify({expr})");
    let raw = eval_str(ctx, &code)?;
    if raw.is_empty() {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_str(&raw).map_err(|e| JsRuntimeError::Js(e.to_string()))
}

pub fn load_all_service_metas(
    assets_dir: &Path,
    descriptors: &[ServiceDescriptor],
    options: &Options,
) -> Result<Vec<ServiceMeta>, JsRuntimeError> {
    let common_js = fs::read_to_string(assets_dir.join("Services").join("Common.js"))?;
    let tokens = ServiceTokens::default();
    let mut metas = Vec::new();

    for desc in descriptors {
        let service_js = fs::read_to_string(&desc.script_path)?;
        let mut ctx = build_context(&common_js, &service_js, options, &tokens, "en")?;
        let header = extract_json(&mut ctx, "serviceHeader()")?;
        let langs_json = extract_json(
            &mut ctx,
            "(SupportedLanguages || []).map(function(v){ return v !== -1; })",
        )?;

        let id = header["id"].as_i64().unwrap_or(0) as i32;
        let name = header["name"]
            .as_str()
            .unwrap_or(&desc.folder_name)
            .to_string();
        let info = header["info"].as_str().unwrap_or("").to_string();
        let capabilities = header["capabilities"].as_i64().unwrap_or(0) as i32;
        let supported_languages = langs_json
            .as_array()
            .map(|a| a.iter().map(|v| v.as_bool().unwrap_or(false)).collect())
            .unwrap_or_default();

        metas.push(ServiceMeta {
            id,
            folder_name: desc.folder_name.clone(),
            name,
            info,
            capabilities,
            icon_data_url: desc.icon_data_url.clone(),
            supported_languages,
            is_ai: None,
            ai_service_id: None,
            ai_provider: None,
            ai_model: None,
            ai_format: None,
        });
    }

    metas.sort_by_key(|m| m.id);
    Ok(metas)
}

fn call_host(
    ctx: &mut Context,
    capability: i32,
    from_lang: i32,
    to_lang: i32,
) -> Result<String, JsRuntimeError> {
    let code = format!(
        "(typeof serviceHost === 'function') ? serviceHost({capability}, {from_lang}, {to_lang}) : ''"
    );
    eval_str(ctx, &code)
}

fn call_link(
    ctx: &mut Context,
    source: &str,
    from_lang: i32,
    to_lang: i32,
    is_dict: bool,
) -> String {
    let src_lit = serde_json::to_string(source).unwrap_or_else(|_| "\"\"".into());
    let code = format!(
        "(typeof serviceLink === 'function') ? (serviceLink({src_lit}, {from_lang}, {to_lang}, {is_dict}) || '') : ''"
    );
    eval_str(ctx, &code).unwrap_or_default()
}

fn call_request_fn(
    ctx: &mut Context,
    fn_name: &str,
    args_js: &str,
) -> Result<JsRequestData, JsRuntimeError> {
    let code = format!(
        "JSON.stringify((function(){{ var r = {fn_name}({args_js}); return r || null; }})())"
    );
    let raw = eval_str(ctx, &code)?;
    let v: serde_json::Value =
        serde_json::from_str(&raw).map_err(|_| JsRuntimeError::InvalidRequestData)?;
    if v.is_null() {
        return Err(JsRuntimeError::InvalidRequestData);
    }
    Ok(JsRequestData {
        method: v["method"].as_i64().unwrap_or(1) as i32,
        uri: v["uri"].as_str().unwrap_or("").to_string(),
        data: v["data"].as_str().unwrap_or("").to_string(),
        headers: v["headers"].as_str().unwrap_or("").to_string(),
        codepage: v["codepage"].as_i64().unwrap_or(65001) as i32,
        response_handler: v["responseHandler"].as_str().unwrap_or("").to_string(),
    })
}

fn call_response_fn(
    ctx: &mut Context,
    fn_name: &str,
    source: &str,
    body: &str,
    from_lang: i32,
    to_lang: i32,
) -> Result<JsResponseData, JsRuntimeError> {
    let src_lit = serde_json::to_string(source).unwrap_or_else(|_| "\"\"".into());
    let body_lit = serde_json::to_string(body).unwrap_or_else(|_| "\"\"".into());
    let code = format!(
        "JSON.stringify((function(){{ var r = {fn_name}({src_lit}, {body_lit}, {from_lang}, {to_lang}); return r || null; }})())"
    );
    let raw = eval_str(ctx, &code)?;
    let v: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| JsRuntimeError::Js(e.to_string()))?;
    if v.is_null() {
        return Err(JsRuntimeError::InvalidRequestData);
    }
    Ok(JsResponseData {
        translation: v["translation"].as_str().unwrap_or("").to_string(),
        source_language: v["sourceLanguage"].as_i64().unwrap_or(from_lang as i64) as i32,
        translation_language: v["translationLanguage"].as_i64().unwrap_or(to_lang as i64) as i32,
        data: v["data"].as_str().unwrap_or("").to_string(),
        next_request_handler: v["nextRequestHandler"].as_str().unwrap_or("").to_string(),
    })
}

fn resolve_url(host: &str, uri: &str) -> String {
    if uri.starts_with("http://") || uri.starts_with("https://") {
        return uri.to_string();
    }
    let clean_host = host.trim().trim_end_matches('/');
    let base = if clean_host.starts_with("http://") || clean_host.starts_with("https://") {
        clean_host.to_string()
    } else if clean_host.is_empty() {
        String::new()
    } else {
        format!("https://{clean_host}")
    };
    if uri.starts_with('/') {
        format!("{base}{uri}")
    } else if base.is_empty() {
        uri.to_string()
    } else {
        format!("{base}/{uri}")
    }
}

fn decode_body_by_codepage(bytes: &[u8], codepage: i32) -> String {
    match codepage {
        1251 => {
            let (cow, _, _) = encoding_rs::WINDOWS_1251.decode(bytes);
            cow.into_owned()
        }
        28591 => {
            let (cow, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
            cow.into_owned()
        }
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

struct RawHttpOutcome {
    status: u16,
    content_type: String,
    retry_after_ms: Option<u64>,
    latency_ms: u64,
    host: String,
    bytes: Vec<u8>,
}

/// Checks whether a response from a token-authenticated native service (Bing/Microsoft #5,
/// Yandex #11, Baidu #28, Promt #12) indicates an expired session that warrants invalidating
/// cached tokens via `TokenManager::invalidate_service()` and transparently retrying once.
pub fn is_token_service_auth_failure(service_id: i32, status: u16, body: &str) -> bool {
    match service_id {
        5 => is_bing_auth_failure(status, body),
        11 | 28 | 12 => status == 401 || status == 403,
        _ => false,
    }
}

async fn execute_http_raw(
    client: &reqwest::Client,
    host: &str,
    req_data: &JsRequestData,
    resilience: &ResilienceContext,
    service_id: i32,
) -> Result<RawHttpOutcome, JsRuntimeError> {
    let url = resolve_url(host, &req_data.uri);
    let parsed_host = reqwest::Url::parse(&url)
        .ok()
        .and_then(|u| u.host_str().map(|s| s.to_string()))
        .unwrap_or_default();

    let mut builder = if req_data.method == 2 {
        client.post(&url)
    } else {
        client.get(&url)
    };

    let mut has_content_type = false;
    for line in req_data.headers.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some((name, val)) = line.split_once(':') {
            let name_trim = name.trim();
            let val_trim = val.trim();
            if name_trim.eq_ignore_ascii_case("Accept-Encoding") {
                // Let reqwest manage compression negotiation automatically
                continue;
            }
            if name_trim.eq_ignore_ascii_case("Content-Type") {
                has_content_type = true;
            }
            if !val_trim.is_empty() {
                builder = builder.header(name_trim, val_trim);
            }
        }
    }

    if req_data.method == 2 {
        if !has_content_type {
            builder = builder.header(
                "Content-Type",
                "application/x-www-form-urlencoded; charset=utf-8",
            );
        }
        builder = builder.body(req_data.data.clone());
    }

    let circuit_key = format!("native:{service_id}");
    let resp = match execute_resilient_request(
        client,
        builder,
        resilience,
        &circuit_key,
        Some(&circuit_key),
    )
    .await
    {
        Ok(r) => r,
        Err(err) => {
            if service_id == 1 && !parsed_host.is_empty() {
                let (status_opt, is_rl, ra_opt) = match &err {
                    ResilientHttpError::RetryAfterExceeded {
                        status,
                        retry_after_ms,
                        ..
                    } => (Some(*status), true, Some(*retry_after_ms)),
                    ResilientHttpError::CircuitOpen { retry_after_ms, .. } => {
                        (Some(429), true, *retry_after_ms)
                    }
                    _ => (None, false, None),
                };
                resilience.health.record_google_free_failure(
                    &parsed_host,
                    &err.to_string(),
                    status_opt,
                    is_rl,
                    ra_opt,
                );
            }
            return Err(JsRuntimeError::Resilience(err.to_string()));
        }
    };

    let retry_after_ms = extract_retry_after_ms(&resp.headers, now_unix_ms());
    let content_type = resp
        .headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    // If retries were exhausted on a retryable HTTP status (429/5xx), surface a clear error
    // instead of handing an HTML error page to legacy Service.js parsers.
    if is_retryable_http_status(resp.status) {
        let msg = format!(
            "Native service #{service_id} returned HTTP {} after {} attempt(s).",
            resp.status, resp.attempts
        );
        if service_id == 1 && !parsed_host.is_empty() {
            resilience.health.record_google_free_failure(
                &parsed_host,
                &msg,
                Some(resp.status),
                resp.status == 429 || resp.status == 503,
                retry_after_ms,
            );
        }
        return Err(JsRuntimeError::Resilience(msg));
    }

    Ok(RawHttpOutcome {
        status: resp.status,
        content_type,
        retry_after_ms,
        latency_ms: resp.total_elapsed_ms.max(1),
        host: parsed_host,
        bytes: resp.bytes,
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn run_service_translation(
    assets_dir: &Path,
    descriptor: &ServiceDescriptor,
    meta: &ServiceMeta,
    options: &Options,
    token_mgr: &TokenManager,
    health: &Arc<SystemHealthManager>,
    source_text: &str,
    from_lang: i32,
    to_lang: i32,
    capability: i32,
    ui_lang_code: &str,
) -> Result<TranslationOutput, JsRuntimeError> {
    let common_js = fs::read_to_string(assets_dir.join("Services").join("Common.js"))?;
    let service_js = fs::read_to_string(&descriptor.script_path)?;
    let client = build_http_client_for_internet(&options.internet, &options.proxy, None)?;
    let domain = &options.advanced.preferred_domain;
    let resilience = ResilienceContext::from_internet(&options.internet, Arc::clone(health));
    let rt = tokio::runtime::Handle::current();

    // Up to 2 auth attempts for token-backed services (Bing #5, Yandex #11, Baidu #28, Promt #12):
    // on HTTP 401/403 or Bing auth-error payload, invalidate cached token and retry cleanly once.
    for auth_attempt in 0..2 {
        let tokens = token_mgr
            .ensure_for_service(meta.id, domain, &client, &options.internet, health)
            .await;

        let google_mirror_override: Option<String> =
            if meta.id == 1 && capability == CAP_TRANSLATE {
                let decision = health.should_bypass_google_free(domain);
                decision
                    .recommended_host
                    .filter(|h| !h.starts_with("clients5."))
                    .map(|h| format!("https://{h}"))
            } else {
                None
            };

        let common_c = common_js.clone();
        let service_c = service_js.clone();
        let client_c = client.clone();
        let opts_owned = options.clone();
        let meta_owned = meta.clone();
        let src_owned = source_text.to_string();
        let ui_code_owned = ui_lang_code.to_string();
        let resilience_c = resilience.clone();
        let rt_c = rt.clone();

        let attempt_res = tokio::task::spawn_blocking(
            move || -> Result<TranslationOutput, JsRuntimeError> {
                let mut ctx =
                    build_context(&common_c, &service_c, &opts_owned, &tokens, &ui_code_owned)?;
                // Always reset global YandexModel if present before a fresh request
                let _ = eval_str(
                    &mut ctx,
                    "if (typeof yandexModel !== 'undefined') { yandexModel = null; }",
                );

                let initial_req_fn = if capability == CAP_DICTIONARY {
                    "serviceDictionaryRequest"
                } else {
                    "serviceTranslateRequest"
                };
                let initial_resp_fn = if capability == CAP_DICTIONARY {
                    "serviceDictionaryResponse"
                } else {
                    "serviceTranslateResponse"
                };

                let src_lit = serde_json::to_string(&src_owned).unwrap_or_else(|_| "\"\"".into());
                let args_js = format!("{src_lit}, {from_lang}, {to_lang}");

                let vm_host = call_host(&mut ctx, capability, from_lang, to_lang)?;
                let host = google_mirror_override.unwrap_or(vm_host);
                let mut current_req = call_request_fn(&mut ctx, initial_req_fn, &args_js)?;
                let mut current_handler = if current_req.response_handler.is_empty() {
                    initial_resp_fn.to_string()
                } else {
                    current_req.response_handler.clone()
                };

                let mut combined_translation = String::new();
                let mut detected_from = from_lang;
                let mut final_to = to_lang;
                let mut last_data = String::new();

                // Execute up to 8 chained requests (Microsoft dictionary step, Yandex multi-chunk + dict)
                for step in 0..8 {
                    let raw = rt_c.block_on(execute_http_raw(
                        &client_c,
                        &host,
                        &current_req,
                        &resilience_c,
                        meta_owned.id,
                    ))?;
                    let body = decode_body_by_codepage(&raw.bytes, current_req.codepage);

                    // Detect stale/rejected session on Bing (#5) and other token-authenticated services
                    if is_token_service_auth_failure(meta_owned.id, raw.status, &body) {
                        return Err(JsRuntimeError::AuthExpired {
                            service_id: meta_owned.id,
                            status: raw.status,
                        });
                    }

                    // Track Google Free endpoint health (CAPTCHA / soft-block detection & mirror metrics)
                    if meta_owned.id == 1 && capability == CAP_TRANSLATE {
                        let verdict =
                            inspect_google_free_response(raw.status, &raw.content_type, &body);
                        if verdict.ok {
                            resilience_c.health.record_google_free_success(
                                &raw.host,
                                raw.latency_ms,
                                raw.status,
                            );
                        } else {
                            resilience_c.health.record_google_free_failure(
                                &raw.host,
                                &verdict.reason,
                                Some(raw.status),
                                verdict.is_captcha_or_blocked,
                                raw.retry_after_ms,
                            );
                            if verdict.is_captcha_or_blocked {
                                return Err(JsRuntimeError::GoogleFreeBlocked(verdict.reason));
                            }
                        }
                    }

                    let resp_data = call_response_fn(
                        &mut ctx,
                        &current_handler,
                        &src_owned,
                        &body,
                        detected_from,
                        final_to,
                    )?;

                    if step == 0 {
                        combined_translation = resp_data.translation;
                        detected_from = resp_data.source_language;
                        final_to = resp_data.translation_language;
                        last_data = resp_data.data;
                    } else {
                        if !resp_data.translation.is_empty() {
                            if !combined_translation.is_empty()
                                && !resp_data.translation.starts_with('\r')
                                && !resp_data.translation.starts_with('\n')
                                && !combined_translation.ends_with('\n')
                            {
                                combined_translation.push_str("\r\n");
                            }
                            combined_translation.push_str(&resp_data.translation);
                        }
                        if !resp_data.data.is_empty() {
                            last_data = resp_data.data;
                        }
                    }

                    let next_fn = resp_data.next_request_handler.trim().to_string();
                    if next_fn.is_empty() {
                        break;
                    }

                    let next_args = format!("{src_lit}, {detected_from}, {final_to}");
                    current_req = call_request_fn(&mut ctx, &next_fn, &next_args)?;
                    current_handler = if current_req.response_handler.is_empty() {
                        initial_resp_fn.to_string()
                    } else {
                        current_req.response_handler.clone()
                    };
                }

                let link = call_link(
                    &mut ctx,
                    &src_owned,
                    detected_from,
                    final_to,
                    capability == CAP_DICTIONARY,
                );

                let no_data = capability == CAP_TRANSLATE
                    && !src_owned.trim().is_empty()
                    && combined_translation.trim().is_empty();

                Ok(TranslationOutput {
                    service_id: meta_owned.id,
                    service_name: meta_owned.name,
                    translation: combined_translation
                        .trim_end_matches(&['\r', '\n'][..])
                        .to_string(),
                    source_language: detected_from,
                    target_language: final_to,
                    data: if auth_attempt > 0 && meta_owned.id == 5 && last_data.is_empty() {
                        "BingAuth: automatic re-auth".to_string()
                    } else {
                        last_data
                    },
                    service_link: link,
                    error: if no_data {
                        Some("No data returned.".to_string())
                    } else {
                        None
                    },
                })
            },
        )
        .await
        .map_err(|e| JsRuntimeError::Js(format!("Task join error: {e}")))?;

        match attempt_res {
            Err(JsRuntimeError::AuthExpired { .. }) if auth_attempt == 0 => {
                token_mgr.invalidate_service(meta.id).await;
                token_mgr.record_reauth(meta.id);
                continue;
            }
            other => return other,
        }
    }

    Err(JsRuntimeError::AuthExpired {
        service_id: meta.id,
        status: 401,
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn run_service_detect_language(
    assets_dir: &Path,
    descriptor: &ServiceDescriptor,
    meta: &ServiceMeta,
    options: &Options,
    token_mgr: &TokenManager,
    health: &Arc<SystemHealthManager>,
    source_text: &str,
    ui_lang_code: &str,
) -> Result<i32, JsRuntimeError> {
    if (meta.capabilities & CAP_DETECT_LANGUAGE) == 0 {
        return Ok(0);
    }
    let common_js = fs::read_to_string(assets_dir.join("Services").join("Common.js"))?;
    let service_js = fs::read_to_string(&descriptor.script_path)?;
    let client = build_http_client_for_internet(&options.internet, &options.proxy, None)?;
    let resilience = ResilienceContext::from_internet(&options.internet, Arc::clone(health));
    let rt = tokio::runtime::Handle::current();

    for auth_attempt in 0..2 {
        let tokens = token_mgr
            .ensure_for_service(
                meta.id,
                &options.advanced.preferred_domain,
                &client,
                &options.internet,
                health,
            )
            .await;

        let common_c = common_js.clone();
        let service_c = service_js.clone();
        let client_c = client.clone();
        let opts_owned = options.clone();
        let service_id = meta.id;
        let src_owned = source_text.to_string();
        let ui_code_owned = ui_lang_code.to_string();
        let resilience_c = resilience.clone();
        let rt_c = rt.clone();

        let attempt_res = tokio::task::spawn_blocking(move || -> Result<i32, JsRuntimeError> {
            let mut ctx =
                build_context(&common_c, &service_c, &opts_owned, &tokens, &ui_code_owned)?;
            let host = call_host(&mut ctx, CAP_DETECT_LANGUAGE, 1, 17)?;
            let src_lit = serde_json::to_string(&src_owned).unwrap_or_else(|_| "\"\"".into());
            let req = call_request_fn(&mut ctx, "serviceDetectLanguageRequest", &src_lit)?;
            let raw = rt_c.block_on(execute_http_raw(
                &client_c,
                &host,
                &req,
                &resilience_c,
                service_id,
            ))?;
            let body = decode_body_by_codepage(&raw.bytes, req.codepage);
            if is_token_service_auth_failure(service_id, raw.status, &body) {
                return Err(JsRuntimeError::AuthExpired {
                    service_id,
                    status: raw.status,
                });
            }
            let body_lit = serde_json::to_string(&body).unwrap_or_else(|_| "\"\"".into());
            let code = format!("Number(serviceDetectLanguageResponse({body_lit}) || 0)");
            let num_str = eval_str(&mut ctx, &code)?;
            Ok(num_str.parse::<i32>().unwrap_or(0))
        })
        .await
        .map_err(|e| JsRuntimeError::Js(format!("Task join error: {e}")))?;

        match attempt_res {
            Err(JsRuntimeError::AuthExpired { .. }) if auth_attempt == 0 => {
                token_mgr.invalidate_service(meta.id).await;
                token_mgr.record_reauth(meta.id);
                continue;
            }
            other => return other,
        }
    }

    Ok(0)
}

#[allow(clippy::too_many_arguments)]
pub async fn run_service_listen(
    assets_dir: &Path,
    descriptor: &ServiceDescriptor,
    meta: &ServiceMeta,
    options: &Options,
    token_mgr: &TokenManager,
    health: &Arc<SystemHealthManager>,
    text: &str,
    lang: i32,
    slower: bool,
    ui_lang_code: &str,
) -> Result<Vec<u8>, JsRuntimeError> {
    if (meta.capabilities & CAP_LISTEN) == 0 {
        return Err(JsRuntimeError::InvalidRequestData);
    }
    let common_js = fs::read_to_string(assets_dir.join("Services").join("Common.js"))?;
    let service_js = fs::read_to_string(&descriptor.script_path)?;
    let client = build_http_client_for_internet(&options.internet, &options.proxy, None)?;
    let resilience = ResilienceContext::from_internet(&options.internet, Arc::clone(health));

    for auth_attempt in 0..2 {
        let tokens = token_mgr
            .ensure_for_service(
                meta.id,
                &options.advanced.preferred_domain,
                &client,
                &options.internet,
                health,
            )
            .await;

        let common_c = common_js.clone();
        let service_c = service_js.clone();
        let opts_owned = options.clone();
        let service_id = meta.id;
        let txt_owned = text.to_string();
        let ui_code_owned = ui_lang_code.to_string();

        let (host, req) = tokio::task::spawn_blocking(
            move || -> Result<(String, JsRequestData), JsRuntimeError> {
                let mut ctx =
                    build_context(&common_c, &service_c, &opts_owned, &tokens, &ui_code_owned)?;
                let host = call_host(&mut ctx, CAP_LISTEN, lang, lang)?;
                let txt_lit = serde_json::to_string(&txt_owned).unwrap_or_else(|_| "\"\"".into());
                let req = call_request_fn(
                    &mut ctx,
                    "serviceListenRequest",
                    &format!("{txt_lit}, {lang}, {slower}"),
                )?;
                Ok((host, req))
            },
        )
        .await
        .map_err(|e| JsRuntimeError::Js(format!("Task join error: {e}")))??;

        let raw = execute_http_raw(&client, &host, &req, &resilience, service_id).await?;
        if (raw.status == 401 || raw.status == 403)
            && matches!(service_id, 5 | 11 | 28 | 12)
            && auth_attempt == 0
        {
            token_mgr.invalidate_service(service_id).await;
            token_mgr.record_reauth(service_id);
            continue;
        }
        return Ok(raw.bytes);
    }

    Err(JsRuntimeError::AuthExpired {
        service_id: meta.id,
        status: 401,
    })
}

pub fn run_history_export(
    plugin: &HistoryPluginDescriptor,
    entries: &[HistoryEntry],
    service_names: &BTreeMap<i32, String>,
    languages: &[LanguageInfo],
) -> Result<(String, String, String), JsRuntimeError> {
    let script = fs::read_to_string(&plugin.script_path)?;
    let mut ctx = Context::default();
    ctx.eval(Source::from_bytes(script.as_bytes()))
        .map_err(|e| JsRuntimeError::Js(format!("History plugin {}: {e}", plugin.name)))?;

    let lang_name = |id: i32| -> String {
        languages
            .iter()
            .find(|l| l.id == id)
            .map(|l| l.name.clone())
            .unwrap_or_else(|| format!("Lang {id}"))
    };

    let mut out = eval_str(&mut ctx, "historyHeader()")?;
    let total_entries = entries.len();
    for (entry_idx, (src, trs, _fav)) in entries.iter().enumerate() {
        let src_lit = serde_json::to_string(src).unwrap_or_else(|_| "\"\"".into());
        out.push_str(&eval_str(
            &mut ctx,
            &format!("historyItemBegin({src_lit}, {})", trs.len()),
        )?);
        let total_trs = trs.len();
        for (idx, (svc_id, from_id, to_id, tr)) in trs.iter().enumerate() {
            let svc = service_names
                .get(svc_id)
                .cloned()
                .unwrap_or_else(|| format!("Service {svc_id}"));
            let from_n = lang_name(*from_id);
            let to_n = lang_name(*to_id);
            let call = format!(
                "historyItem({}, {src_lit}, {}, {}, {}, {total_trs}, {idx})",
                serde_json::to_string(&svc).unwrap(),
                serde_json::to_string(&from_n).unwrap(),
                serde_json::to_string(tr).unwrap(),
                serde_json::to_string(&to_n).unwrap(),
            );
            out.push_str(&eval_str(&mut ctx, &call)?);
        }
        out.push_str(&eval_str(
            &mut ctx,
            &format!("historyItemEnd({total_entries}, {entry_idx})"),
        )?);
    }
    out.push_str(&eval_str(&mut ctx, "historyFooter()")?);

    let desc = eval_str(&mut ctx, "historyFileDescription()")?;
    let ext = eval_str(&mut ctx, "historyFileExtension()")?;
    Ok((out, desc, ext))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assets::{discover_history_plugins, discover_services, load_languages};
    use crate::config::resolve_assets_dir;

    #[test]
    fn loads_all_21_service_headers_and_4_history_plugins_in_boa() {
        let assets = resolve_assets_dir();
        let descs = discover_services(&assets).expect("discover services");
        assert_eq!(descs.len(), 21);

        let opts = Options::default();
        let metas = load_all_service_metas(&assets, &descs, &opts).expect("load metas");
        assert_eq!(metas.len(), 21);

        // Verify key known service IDs and capabilities
        let google = metas.iter().find(|m| m.id == 1).expect("Google");
        assert_eq!(google.name, "Google");
        assert_eq!(google.capabilities, 7);

        let deepl = metas.iter().find(|m| m.id == 31).expect("DeepL");
        assert_eq!(deepl.name, "DeepL");

        // Verify RequestData generation for all translators & youdao (Utils.md5) and Naver (CryptoJS)
        let common_js = fs::read_to_string(assets.join("Services").join("Common.js")).unwrap();
        let tokens = ServiceTokens {
            google_tkk: "440610.3037069800".into(),
            bing_ig: "IGTEST".into(),
            bing_token: "TOK".into(),
            bing_key: "123".into(),
            baidu_gtk: "320305.131321201".into(),
            baidu_token: "bdtok".into(),
            yandex_app_id: "sid.1.2".into(),
            promt_paft: "paft".into(),
            ..Default::default()
        };
        for desc in &descs {
            let svc_js = fs::read_to_string(&desc.script_path).unwrap();
            let meta = metas.iter().find(|m| m.folder_name == desc.folder_name).unwrap();
            let mut ctx = build_context(&common_js, &svc_js, &opts, &tokens, "en").unwrap();
            if (meta.capabilities & CAP_TRANSLATE) != 0 {
                let req = call_request_fn(&mut ctx, "serviceTranslateRequest", "\"hello\", 17, 44")
                    .expect("translate req");
                assert!(!req.uri.is_empty(), "{} uri empty", meta.name);
            }
            if (meta.capabilities & CAP_DICTIONARY) != 0 {
                let req = call_request_fn(&mut ctx, "serviceDictionaryRequest", "\"hello\", 17, 46")
                    .expect("dict req");
                assert!(!req.uri.is_empty(), "{} dict uri empty", meta.name);
            }
        }

        // Verify all 4 history export plugins
        let plugins = discover_history_plugins(&assets).expect("plugins");
        let langs = load_languages(&assets).expect("langs");
        let mut svc_names = BTreeMap::new();
        svc_names.insert(1, "Google".to_string());
        let sample = vec![
            ("hello".to_string(), vec![(1, 17, 44, "olá".to_string())], false),
            ("world".to_string(), vec![(1, 17, 44, "mundo".to_string())], true),
        ];
        for plugin in &plugins {
            let (exported, desc, ext) =
                run_history_export(plugin, &sample, &svc_names, &langs).expect("export");
            assert!(!desc.is_empty());
            assert!(!ext.is_empty());
            assert!(exported.contains("hello") && exported.contains("olá"));
            if plugin.name == "Json" {
                let parsed: serde_json::Value = serde_json::from_str(&exported).expect("valid json");
                assert_eq!(parsed.as_array().unwrap().len(), 2);
            }
        }
    }

    #[test]
    fn token_service_auth_failure_detection_covers_bing_and_token_services() {
        assert!(is_token_service_auth_failure(5, 401, ""));
        assert!(is_token_service_auth_failure(5, 403, "Forbidden"));
        assert!(is_token_service_auth_failure(5, 200, r#"{"statusCode":205}"#));
        assert!(is_token_service_auth_failure(
            5,
            200,
            r#"{"error":{"code":401000}}"#
        ));
        assert!(!is_token_service_auth_failure(
            5,
            200,
            r#"[{"translations":[{"text":"Oi"}]}]"#
        ));
        assert!(is_token_service_auth_failure(11, 401, ""));
        assert!(!is_token_service_auth_failure(1, 401, ""));
    }
}
