use crate::config::{InternetOptions, ProxyOptions};
use crate::resilience::{
    execute_resilient_request, resolve_timeout_for_url, ResilienceContext, ResolvedHostTimeout,
};
use crate::secret_store::is_protected_secret;
use crate::system_health::{iso_now_utc, SystemHealthManager};
use base64::Engine;
use reqwest::{Client, Proxy};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{Mutex as AsyncMutex, RwLock};

/// Default desktop HTTP User-Agent for legacy web service adapters.
pub const HIBI_HTTP_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 6.1; WOW64; Trident/7.0; rv:11.0) like Gecko";

const BING_EDGE_AUTH_URL: &str = "https://edge.microsoft.com/translate/auth";
const BING_EDGE_TRANSLATE_BASE: &str =
    "https://api-edge.cognitive.microsofttranslator.com/translate";
const BING_EDGE_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";

const TOKEN_TTL: Duration = Duration::from_secs(20 * 60);
const BING_PROACTIVE_REFRESH_MARGIN: Duration = Duration::from_secs(60);
const FALLBACK_BING_EDGE_TTL_MS: u64 = 9 * 60 * 1_000;
const FALLBACK_BING_TTL_MS: u64 = 20 * 60 * 1_000;
const MIN_BING_TTL_MS: u64 = 60_000;
const MAX_BING_TTL_MS: u64 = 24 * 60 * 60 * 1_000;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ServiceTokens {
    pub google_tkk: String,
    pub bing_ig: String,
    pub bing_token: String,
    pub bing_key: String,
    pub bing_cookie: String,
    pub yandex_app_id: String,
    pub baidu_cookie: String,
    pub baidu_gtk: String,
    pub baidu_token: String,
    pub promt_paft: String,
    pub promt_cookie: String,
    pub promt_xsrf: String,
}

#[derive(Debug, Clone)]
struct BingEdgeToken {
    jwt: String,
    expires_at: Instant,
}

#[derive(Debug, Clone)]
pub struct BingEdgeTranslateResult {
    pub translation: String,
    pub detected_language_code: Option<String>,
    pub reauthenticated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BingAuthHealthSummaryDto {
    pub has_edge_token: bool,
    pub edge_expires_in_sec: Option<u64>,
    pub has_web_session: bool,
    pub web_expires_in_sec: Option<u64>,
    pub web_host: Option<String>,
    pub refresh_count: u64,
    pub reauth_count: u64,
    pub last_refresh_at: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Default)]
pub struct TokenManager {
    tokens: RwLock<ServiceTokens>,
    google_ts: RwLock<Option<Instant>>,
    bing_ts: RwLock<Option<Instant>>,
    bing_expires_at: RwLock<Option<Instant>>,
    bing_web_host: RwLock<Option<String>>,
    bing_web_fetch_lock: AsyncMutex<()>,
    bing_edge_token: RwLock<Option<BingEdgeToken>>,
    bing_edge_fetch_lock: AsyncMutex<()>,
    bing_last_refresh_at: RwLock<Option<String>>,
    bing_last_error: RwLock<Option<String>>,
    yandex_ts: RwLock<Option<Instant>>,
    baidu_ts: RwLock<Option<Instant>>,
    promt_ts: RwLock<Option<Instant>>,
    bing_refresh_count: AtomicU64,
    bing_reauth_count: AtomicU64,
}

/// Builds a `reqwest::Client` with an explicit timeout and proxy settings.
pub fn build_http_client(timeout_ms: u64, proxy: &ProxyOptions) -> Result<Client, reqwest::Error> {
    let clamped_ms = timeout_ms.clamp(1_000, 300_000);
    let connect_ms = clamped_ms.min(15_000);
    let mut builder = Client::builder()
        .timeout(Duration::from_millis(clamped_ms))
        .connect_timeout(Duration::from_millis(connect_ms))
        .user_agent(HIBI_HTTP_USER_AGENT);

    // ProxyType (per original lang.json control 1135): 0 = system proxy settings, 1 = no proxy,
    // 2 = manual HTTP / SOCKS, 3 = auto-detect (system)
    if proxy.proxy_type == 2 && !proxy.host.trim().is_empty() {
        let scheme = match proxy.scheme {
            1 => "socks4",
            2 => "socks5",
            _ => "http",
        };
        let port = if proxy.port == 0 { 8080 } else { proxy.port };
        let url = format!("{scheme}://{}:{port}", proxy.host.trim());
        let mut p = Proxy::all(&url)?;
        if !proxy.username.is_empty() && !is_protected_secret(&proxy.password) {
            p = p.basic_auth(&proxy.username, &proxy.password);
        }
        builder = builder.proxy(p);
    } else if proxy.proxy_type == 1 {
        builder = builder.no_proxy();
    }

    builder.build()
}

/// Resolves the per-host timeout for `url_or_host` using the exact same precedence algorithm as TS
/// (`exact host:port` > `exact host` > `longest *.subdomain` > `internet.timeout`) and builds a
/// `reqwest::Client` configured with that resolved timeout.
pub fn build_http_client_for_url(
    url_or_host: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
) -> Result<(Client, ResolvedHostTimeout), reqwest::Error> {
    let resolved = resolve_timeout_for_url(url_or_host, &internet.host_timeouts, internet.timeout);
    let client = build_http_client(resolved.timeout_ms, proxy)?;
    Ok((client, resolved))
}

/// Resolves the per-host timeout for `url_or_host`, honoring any matching enabled `HostTimeouts`
/// rule from `Options.json` and falling back to `fallback_ms` (up to 300s for large downloads)
/// only when no host-specific rule matches.
pub fn build_http_client_for_url_with_fallback(
    url_or_host: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    fallback_ms: u64,
) -> Result<(Client, ResolvedHostTimeout), reqwest::Error> {
    let mut resolved = resolve_timeout_for_url(
        url_or_host,
        &internet.host_timeouts,
        fallback_ms.clamp(1_000, 180_000),
    );
    if resolved.matched_rule_pattern.is_none() && fallback_ms > 180_000 {
        resolved.timeout_ms = fallback_ms.clamp(1_000, 300_000);
    }
    let client = build_http_client(resolved.timeout_ms, proxy)?;
    Ok((client, resolved))
}

/// Builds a host-timeout-aware `reqwest::Client` from `InternetOptions`.
/// - When `target_url` is provided, resolves that host's exact rule timeout.
/// - When `target_url` is `None` (shared multi-host client), sizes the client timeout to the
///   maximum enabled host rule timeout so per-request `timeout_mut()` overrides for slower hosts
///   (e.g. local Ollama `localhost:11434` at 60s) are never truncated by a lower global timeout.
pub fn build_http_client_for_internet(
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    target_url: Option<&str>,
) -> Result<Client, reqwest::Error> {
    if let Some(url) = target_url.map(str::trim).filter(|s| !s.is_empty()) {
        let (client, _) = build_http_client_for_url(url, internet, proxy)?;
        return Ok(client);
    }
    let max_rule_timeout = internet
        .host_timeouts
        .iter()
        .filter(|r| r.enabled)
        .map(|r| r.timeout_ms)
        .max()
        .unwrap_or(internet.timeout);
    let effective_ceiling = internet.timeout.max(max_rule_timeout).clamp(1_000, 180_000);
    build_http_client(effective_ceiling, proxy)
}

/// Checks whether a Microsoft/Bing HTTP status or response body indicates an expired, invalid,
/// or rejected auth session that warrants invalidating cached tokens and re-authenticating once.
pub fn is_bing_auth_failure(status: u16, body: &str) -> bool {
    if status == 401 || status == 403 {
        return true;
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return status >= 400;
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if let Some(obj) = val.as_object() {
            if let Some(code) = obj.get("statusCode").and_then(|v| v.as_i64()) {
                if matches!(code, 205 | 401 | 403) {
                    return true;
                }
            }
            if let Some(err_code) = obj
                .get("error")
                .and_then(|e| e.get("code"))
                .and_then(|v| v.as_i64())
            {
                if matches!(err_code, 401000 | 401001 | 403000) {
                    return true;
                }
            }
        }
    } else {
        let prefix = trimmed
            .as_bytes()
            .get(..trimmed.len().min(32))
            .map(|b| String::from_utf8_lossy(b).to_ascii_lowercase())
            .unwrap_or_default();
        if prefix.starts_with("<!doctype") || prefix.starts_with("<html") {
            return true;
        }
    }
    false
}

impl TokenManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn snapshot(&self) -> ServiceTokens {
        self.tokens.read().await.clone()
    }

    pub fn bing_refresh_count(&self) -> u64 {
        self.bing_refresh_count.load(Ordering::Relaxed)
    }

    pub fn bing_reauth_count(&self) -> u64 {
        self.bing_reauth_count.load(Ordering::Relaxed)
    }

    pub fn record_reauth(&self, service_id: i32) {
        if service_id == 5 {
            self.bing_reauth_count.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub async fn bing_auth_status(&self) -> BingAuthHealthSummaryDto {
        let now = Instant::now();
        let edge_rem = self
            .bing_edge_token
            .read()
            .await
            .as_ref()
            .and_then(|tok| {
                if !tok.jwt.is_empty() && tok.expires_at > now {
                    Some(tok.expires_at.saturating_duration_since(now).as_secs())
                } else {
                    None
                }
            });

        let web_rem = {
            let has_creds = {
                let g = self.tokens.read().await;
                !g.bing_token.is_empty() && !g.bing_key.is_empty()
            };
            if has_creds {
                self.bing_expires_at.read().await.and_then(|exp| {
                    if exp > now {
                        Some(exp.saturating_duration_since(now).as_secs())
                    } else {
                        None
                    }
                })
            } else {
                None
            }
        };

        let web_host = self.bing_web_host.read().await.clone();
        let last_refresh_at = self.bing_last_refresh_at.read().await.clone();
        let last_error = self.bing_last_error.read().await.clone();

        BingAuthHealthSummaryDto {
            has_edge_token: edge_rem.map(|s| s > 0).unwrap_or(false),
            edge_expires_in_sec: edge_rem,
            has_web_session: web_rem.map(|s| s > 0).unwrap_or(false),
            web_expires_in_sec: web_rem,
            web_host,
            refresh_count: self.bing_refresh_count(),
            reauth_count: self.bing_reauth_count(),
            last_refresh_at,
            last_error,
        }
    }

    pub async fn invalidate_bing_edge_token(&self) {
        *self.bing_edge_token.write().await = None;
    }

    pub async fn invalidate_service(&self, service_id: i32) {
        match service_id {
            1 => *self.google_ts.write().await = None,
            5 => {
                *self.bing_ts.write().await = None;
                *self.bing_expires_at.write().await = None;
                *self.bing_web_host.write().await = None;
                *self.bing_edge_token.write().await = None;
                let mut guard = self.tokens.write().await;
                guard.bing_ig.clear();
                guard.bing_key.clear();
                guard.bing_token.clear();
                guard.bing_cookie.clear();
            }
            11 => {
                *self.yandex_ts.write().await = None;
                self.tokens.write().await.yandex_app_id.clear();
            }
            28 => {
                *self.baidu_ts.write().await = None;
                let mut guard = self.tokens.write().await;
                guard.baidu_cookie.clear();
                guard.baidu_gtk.clear();
                guard.baidu_token.clear();
            }
            12 => {
                *self.promt_ts.write().await = None;
                let mut guard = self.tokens.write().await;
                guard.promt_cookie.clear();
                guard.promt_xsrf.clear();
                guard.promt_paft.clear();
            }
            _ => {}
        }
    }

    pub async fn ensure_for_service(
        &self,
        service_id: i32,
        domain: &str,
        client: &Client,
        internet: &InternetOptions,
        health: &Arc<SystemHealthManager>,
    ) -> ServiceTokens {
        match service_id {
            1 => self.ensure_google(domain, client).await,
            5 => self.ensure_bing(domain, client, internet, health).await,
            11 => self.ensure_yandex(client, internet, health).await,
            28 => self.ensure_baidu(client, internet, health).await,
            12 => self.ensure_promt(client, internet, health).await,
            _ => {}
        }
        self.snapshot().await
    }

    async fn is_bing_fresh(&self, expected_host: &str) -> bool {
        let host_matches = self
            .bing_web_host
            .read()
            .await
            .as_deref()
            .map(|h| h.eq_ignore_ascii_case(expected_host))
            .unwrap_or(false);
        if !host_matches {
            return false;
        }
        let now = Instant::now();
        if let Some(exp) = *self.bing_expires_at.read().await {
            if now + BING_PROACTIVE_REFRESH_MARGIN < exp {
                let guard = self.tokens.read().await;
                return !guard.bing_token.is_empty() && !guard.bing_key.is_empty();
            }
            return false;
        }
        if is_fresh(&self.bing_ts).await {
            let guard = self.tokens.read().await;
            return !guard.bing_token.is_empty() && !guard.bing_key.is_empty();
        }
        false
    }

    async fn get_cached_fresh_bing_edge_jwt(&self) -> Option<String> {
        let guard = self.bing_edge_token.read().await;
        if let Some(tok) = guard.as_ref() {
            if Instant::now() + BING_PROACTIVE_REFRESH_MARGIN < tok.expires_at
                && !tok.jwt.is_empty()
            {
                return Some(tok.jwt.clone());
            }
        }
        None
    }

    /// Acquires (or returns a fresh cached) Microsoft Edge Cognitive Translator JWT from
    /// `edge.microsoft.com/translate/auth`, with single-flight deduplication and Base64URL `exp`
    /// proactive refresh (60s before expiry).
    pub async fn get_bing_edge_token(
        &self,
        force_refresh: bool,
        internet: &InternetOptions,
        proxy: &ProxyOptions,
        health: &Arc<SystemHealthManager>,
    ) -> Result<String, String> {
        self.get_bing_edge_token_from(BING_EDGE_AUTH_URL, force_refresh, internet, proxy, health)
            .await
    }

    async fn get_bing_edge_token_from(
        &self,
        auth_url: &str,
        force_refresh: bool,
        internet: &InternetOptions,
        proxy: &ProxyOptions,
        health: &Arc<SystemHealthManager>,
    ) -> Result<String, String> {
        if !force_refresh {
            if let Some(cached) = self.get_cached_fresh_bing_edge_jwt().await {
                return Ok(cached);
            }
        }

        // Single-flight async lock prevents thundering-herd token fetches across concurrent tasks
        let _flight_guard = self.bing_edge_fetch_lock.lock().await;
        if !force_refresh {
            if let Some(cached) = self.get_cached_fresh_bing_edge_jwt().await {
                return Ok(cached);
            }
        }

        let (client, _) = build_http_client_for_url(auth_url, internet, proxy)
            .map_err(|e| format!("Failed to initialize Bing Edge HTTP client: {e}"))?;
        let resilience = ResilienceContext::from_internet(internet, Arc::clone(health));
        let req = client
            .get(auth_url)
            .header("Accept", "text/plain, */*")
            .header("User-Agent", BING_EDGE_USER_AGENT);

        let resp = match execute_resilient_request(&client, req, &resilience, "bing:auth", Some("bing"))
            .await
        {
            Ok(r) => r,
            Err(e) => {
                let msg = format!("Failed to obtain Bing Edge JWT token: {e}");
                *self.bing_last_error.write().await = Some(msg.clone());
                return Err(msg);
            }
        };

        let jwt = resp.text_lossy().trim().to_string();
        if !resp.is_success() || jwt.split('.').count() < 3 {
            let msg = format!(
                "Failed to obtain Bing Edge JWT token (HTTP {}).",
                resp.status
            );
            *self.bing_last_error.write().await = Some(msg.clone());
            return Err(msg);
        }

        let now_unix_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let ttl_ms = parse_jwt_expiry_unix_ms(&jwt)
            .and_then(|exp_ms| exp_ms.checked_sub(now_unix_ms))
            .filter(|&rem| rem > 30_000)
            .unwrap_or(FALLBACK_BING_EDGE_TTL_MS);

        *self.bing_edge_token.write().await = Some(BingEdgeToken {
            jwt: jwt.clone(),
            expires_at: Instant::now() + Duration::from_millis(ttl_ms),
        });
        self.bing_refresh_count.fetch_add(1, Ordering::Relaxed);
        *self.bing_last_refresh_at.write().await = Some(iso_now_utc());
        *self.bing_last_error.write().await = None;
        Ok(jwt)
    }

    /// Translates `text` via Microsoft Edge Cognitive Translator API v3 with automatic JWT
    /// acquisition and transparent single-retry re-authentication on HTTP 401/403/auth errors.
    /// Used both for Bing (#5) and as the primary engine for Google Free → Bing bypass.
    pub async fn translate_with_bing_edge_auto_reauth(
        &self,
        text: &str,
        from_code: Option<&str>,
        to_code: &str,
        internet: &InternetOptions,
        proxy: &ProxyOptions,
        health: &Arc<SystemHealthManager>,
    ) -> Result<BingEdgeTranslateResult, String> {
        self.translate_with_bing_edge_endpoints(
            BING_EDGE_AUTH_URL,
            BING_EDGE_TRANSLATE_BASE,
            text,
            from_code,
            to_code,
            internet,
            proxy,
            health,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn translate_with_bing_edge_endpoints(
        &self,
        auth_url: &str,
        translate_base: &str,
        text: &str,
        from_code: Option<&str>,
        to_code: &str,
        internet: &InternetOptions,
        proxy: &ProxyOptions,
        health: &Arc<SystemHealthManager>,
    ) -> Result<BingEdgeTranslateResult, String> {
        let from_norm = normalize_bing_language_code(from_code);
        let to_norm_raw = normalize_bing_language_code(Some(to_code));
        let to_norm = if to_norm_raw.is_empty() {
            "en".to_string()
        } else {
            to_norm_raw
        };

        let mut endpoint = format!(
            "{translate_base}?api-version=3.0&to={}&includeSentenceLength=true",
            urlencoding::encode(&to_norm)
        );
        if !from_norm.is_empty() {
            endpoint.push_str("&from=");
            endpoint.push_str(&urlencoding::encode(&from_norm));
        }

        let payload = serde_json::json!([{ "Text": text }]).to_string();
        let (client, _) = build_http_client_for_url(&endpoint, internet, proxy)
            .map_err(|e| format!("Failed to create Bing Edge HTTP client: {e}"))?;
        let resilience = ResilienceContext::from_internet(internet, Arc::clone(health));

        let mut reauthenticated = false;

        for auth_attempt in 0..2u8 {
            let jwt = self
                .get_bing_edge_token_from(auth_url, auth_attempt > 0, internet, proxy, health)
                .await?;

            let req = client
                .post(&endpoint)
                .header("Authorization", format!("Bearer {jwt}"))
                .header("Content-Type", "application/json; charset=utf-8")
                .header("Accept", "application/json")
                .header("User-Agent", BING_EDGE_USER_AGENT)
                .body(payload.clone());

            let resp = execute_resilient_request(&client, req, &resilience, "native:5", Some("bing"))
                .await
                .map_err(|e| e.to_string())?;

            let body_text = resp.text_lossy();
            if is_bing_auth_failure(resp.status, &body_text) && auth_attempt == 0 {
                self.invalidate_bing_edge_token().await;
                self.record_reauth(5);
                reauthenticated = true;
                continue;
            }

            if !resp.is_success() {
                let msg = format!("Microsoft/Bing Translator returned HTTP {}.", resp.status);
                *self.bing_last_error.write().await = Some(msg.clone());
                return Err(msg);
            }

            let (translation, detected_language_code) =
                parse_bing_edge_translate_response(&body_text)?;

            *self.bing_last_error.write().await = None;
            return Ok(BingEdgeTranslateResult {
                translation,
                detected_language_code,
                reauthenticated,
            });
        }

        let msg = "Microsoft/Bing Translator automatic authentication failed after re-auth."
            .to_string();
        *self.bing_last_error.write().await = Some(msg.clone());
        Err(msg)
    }

    async fn ensure_google(&self, _domain: &str, _client: &Client) {
        if is_fresh(&self.google_ts).await {
            return;
        }
        // The current `translate_a/element.js` no longer exposes a TKK; the endpoint accepts the
        // bundled default key, so no blocking network round trip is needed before translating.
        self.tokens.write().await.google_tkk = "440610.3037069800".to_string();
        *self.google_ts.write().await = Some(Instant::now());
    }

    async fn ensure_bing(
        &self,
        domain: &str,
        client: &Client,
        internet: &InternetOptions,
        health: &Arc<SystemHealthManager>,
    ) {
        let host = if domain.eq_ignore_ascii_case("cn") {
            "cn.bing.com"
        } else {
            "www.bing.com"
        };
        if self.is_bing_fresh(host).await {
            return;
        }

        // Single-flight async lock prevents concurrent web-session scrapes from racing
        let _flight_guard = self.bing_web_fetch_lock.lock().await;
        if self.is_bing_fresh(host).await {
            return;
        }

        let url = format!("https://{host}/translator");
        let resilience = ResilienceContext::from_internet(internet, Arc::clone(health));
        let req = client
            .get(&url)
            .header("Accept", "text/html,application/xhtml+xml")
            .header("User-Agent", BING_EDGE_USER_AGENT);

        let mut parsed_ttl_ms = FALLBACK_BING_TTL_MS;
        let mut fetched_valid = false;
        let mut fetch_err: Option<String> = None;

        match execute_resilient_request(client, req, &resilience, "bing:web-auth", Some("bing"))
            .await
        {
            Ok(resp) if resp.is_success() => {
                let cookies = collect_cookies(&resp.headers);
                let html = resp.text_lossy();
                let ig = extract_between(&html, "IG:\"", "\"")
                    .or_else(|| extract_between(&html, "IG: \"", "\""))
                    .unwrap_or_default();
                let iid = extract_between(&html, "data-iid=\"", "\"")
                    .filter(|s| s.starts_with("translator."))
                    .unwrap_or_else(|| "translator.5023".to_string());
                let (key, token, ttl_ms) =
                    parse_bing_abuse_helper_with_ttl(&html).unwrap_or_else(|| {
                        (String::new(), String::new(), FALLBACK_BING_TTL_MS)
                    });
                parsed_ttl_ms = ttl_ms;

                // Warm-up call observed at 0x0045e68f (routed through resilience pipeline)
                if !ig.is_empty() && !token.is_empty() && !key.is_empty() {
                    fetched_valid = true;
                    let warmup_url = format!(
                        "https://{host}/ttranslatev3?isVertical=1&IG={ig}&IID={iid}.1"
                    );
                    let form = format!(
                        "text=car&fromLang=en&to=ru&token={token}&key={key}&isAuthv2=true"
                    );
                    let warmup_req = client
                        .post(&warmup_url)
                        .header("Content-Type", "application/x-www-form-urlencoded")
                        .header("Cookie", &cookies)
                        .header("Origin", format!("https://{host}"))
                        .header("Referer", &url)
                        .header("User-Agent", BING_EDGE_USER_AGENT)
                        .body(form);
                    let _ = execute_resilient_request(
                        client,
                        warmup_req,
                        &resilience,
                        "bing:web-auth",
                        Some("bing"),
                    )
                    .await;
                } else {
                    fetch_err = Some(
                        "Could not extract params_AbusePreventionHelper from the Bing page."
                            .to_string(),
                    );
                }

                let mut guard = self.tokens.write().await;
                guard.bing_ig = ig;
                guard.bing_key = key;
                guard.bing_token = token;
                guard.bing_cookie = cookies;
            }
            Ok(resp) => {
                fetch_err = Some(format!(
                    "Failed to obtain Bing Translator web session (HTTP {}).",
                    resp.status
                ));
            }
            Err(e) => {
                fetch_err = Some(format!("Failed to obtain Bing Translator web session: {e}"));
            }
        }

        let now = Instant::now();
        *self.bing_ts.write().await = Some(now);
        if fetched_valid {
            *self.bing_web_host.write().await = Some(host.to_string());
            *self.bing_expires_at.write().await =
                Some(now + Duration::from_millis(parsed_ttl_ms));
            self.bing_refresh_count.fetch_add(1, Ordering::Relaxed);
            *self.bing_last_refresh_at.write().await = Some(iso_now_utc());
            *self.bing_last_error.write().await = None;
        } else {
            // Short cooldown so a transient fetch failure doesn't lock out re-auth for 20 min
            *self.bing_expires_at.write().await = Some(now + Duration::from_secs(15));
            if let Some(err) = fetch_err {
                *self.bing_last_error.write().await = Some(err);
            }
        }
    }

    async fn ensure_yandex(
        &self,
        client: &Client,
        internet: &InternetOptions,
        health: &Arc<SystemHealthManager>,
    ) {
        if is_not_expired(&self.yandex_ts).await {
            return;
        }
        let resilience = ResilienceContext {
            policy: crate::resilience::ResiliencePolicyConfig::from_internet_options(internet)
                .with_fallback_timeout(internet.timeout.min(12_000).max(4_000)),
            health: Arc::clone(health),
        };
        let req = client.get("https://translate.yandex.com/");
        let mut fetched_valid = false;
        if let Ok(resp) = execute_resilient_request(
            client,
            req,
            &resilience,
            "yandex:auth",
            Some("yandex"),
        )
        .await
        {
            if resp.is_success() {
                let html = resp.text_lossy();
                if let Some(sid_raw) = extract_between(&html, "SID: '", "'")
                    .or_else(|| extract_between(&html, "\"SID\":\"", "\""))
                {
                    let sid: String = sid_raw
                        .split('.')
                        .map(|part| part.chars().rev().collect::<String>())
                        .collect::<Vec<_>>()
                        .join(".");
                    if !sid.is_empty() {
                        self.tokens.write().await.yandex_app_id = sid;
                        fetched_valid = true;
                    }
                }
            }
        }
        let next_expiry = if fetched_valid {
            Instant::now() + TOKEN_TTL
        } else {
            Instant::now() + Duration::from_secs(15)
        };
        *self.yandex_ts.write().await = Some(next_expiry);
    }

    async fn ensure_baidu(
        &self,
        client: &Client,
        internet: &InternetOptions,
        health: &Arc<SystemHealthManager>,
    ) {
        if is_not_expired(&self.baidu_ts).await {
            return;
        }
        let resilience = ResilienceContext {
            policy: crate::resilience::ResiliencePolicyConfig::from_internet_options(internet)
                .with_fallback_timeout(internet.timeout.min(12_000).max(4_000)),
            health: Arc::clone(health),
        };
        let req = client.get("https://fanyi.baidu.com/");
        let mut fetched_valid = false;
        if let Ok(resp) = execute_resilient_request(
            client,
            req,
            &resilience,
            "baidu:auth",
            Some("baidu"),
        )
        .await
        {
            if resp.is_success() {
                let cookies = collect_cookies(&resp.headers);
                let html = resp.text_lossy();
                let gtk = extract_between(&html, "window.gtk = '", "'")
                    .or_else(|| extract_between(&html, "window.gtk = \"", "\""))
                    .unwrap_or_default();
                let token = extract_between(&html, "token: '", "'")
                    .or_else(|| extract_between(&html, "token: \"", "\""))
                    .unwrap_or_default();
                if !token.is_empty() || !gtk.is_empty() || !cookies.is_empty() {
                    let mut guard = self.tokens.write().await;
                    guard.baidu_cookie = cookies;
                    guard.baidu_gtk = gtk;
                    guard.baidu_token = token;
                    fetched_valid = true;
                }
            }
        }
        let next_expiry = if fetched_valid {
            Instant::now() + TOKEN_TTL
        } else {
            Instant::now() + Duration::from_secs(15)
        };
        *self.baidu_ts.write().await = Some(next_expiry);
    }

    async fn ensure_promt(
        &self,
        client: &Client,
        internet: &InternetOptions,
        health: &Arc<SystemHealthManager>,
    ) {
        if is_not_expired(&self.promt_ts).await {
            return;
        }
        let resilience = ResilienceContext {
            policy: crate::resilience::ResiliencePolicyConfig::from_internet_options(internet)
                .with_fallback_timeout(internet.timeout.min(12_000).max(4_000)),
            health: Arc::clone(health),
        };
        let req = client.get("https://www.online-translator.com/");
        let mut fetched_valid = false;
        if let Ok(resp) = execute_resilient_request(
            client,
            req,
            &resilience,
            "promt:auth",
            Some("promt"),
        )
        .await
        {
            if resp.is_success() {
                let cookies = collect_cookies(&resp.headers);
                let mut xsrf = String::new();
                for pair in cookies.split(';') {
                    let pair = pair.trim();
                    if let Some(val) = pair.strip_prefix("XSRF-TOKEN=") {
                        xsrf = urlencoding::decode(val)
                            .map(|c| c.into_owned())
                            .unwrap_or_else(|_| val.to_string());
                    }
                }
                let html = resp.text_lossy();
                let paft = extract_between(&html, "paft = '", "'")
                    .or_else(|| extract_between(&html, "paft=\"", "\""))
                    .or_else(|| extract_between(&html, "\"aft\":\"", "\""))
                    .unwrap_or_default();
                if !paft.is_empty() || !xsrf.is_empty() || !cookies.is_empty() {
                    let mut guard = self.tokens.write().await;
                    guard.promt_cookie = cookies;
                    guard.promt_xsrf = xsrf;
                    guard.promt_paft = paft;
                    fetched_valid = true;
                }
            }
        }
        let next_expiry = if fetched_valid {
            Instant::now() + TOKEN_TTL
        } else {
            Instant::now() + Duration::from_secs(15)
        };
        *self.promt_ts.write().await = Some(next_expiry);
    }
}

async fn is_fresh(lock: &RwLock<Option<Instant>>) -> bool {
    let guard = lock.read().await;
    matches!(*guard, Some(ts) if ts.elapsed() < TOKEN_TTL)
}

async fn is_not_expired(lock: &RwLock<Option<Instant>>) -> bool {
    let guard = lock.read().await;
    matches!(*guard, Some(exp) if Instant::now() < exp)
}

fn collect_cookies(headers: &reqwest::header::HeaderMap) -> String {
    let mut parts = Vec::new();
    for val in headers.get_all(reqwest::header::SET_COOKIE) {
        if let Ok(s) = val.to_str() {
            if let Some(nv) = s.split(';').next() {
                let nv = nv.trim();
                if !nv.is_empty() {
                    parts.push(nv.to_string());
                }
            }
        }
    }
    parts.join("; ")
}

fn extract_between(haystack: &str, start_pat: &str, end_pat: &str) -> Option<String> {
    let start = haystack.find(start_pat)? + start_pat.len();
    let rest = &haystack[start..];
    let end = rest.find(end_pat)?;
    Some(rest[..end].to_string())
}

pub fn parse_google_tkk(js: &str) -> Option<String> {
    extract_between(js, "_ctkk='", "'")
        .or_else(|| extract_between(js, "tkk:'", "'"))
        .or_else(|| extract_between(js, "TKK='", "'"))
}

pub fn parse_bing_abuse_helper_with_ttl(html: &str) -> Option<(String, String, u64)> {
    let sub = extract_between(html, "params_AbusePreventionHelper = [", "]")
        .or_else(|| extract_between(html, "params_AbusePreventionHelper=[", "]"))?;
    let mut parts = sub.split(',');
    let key = parts.next()?.trim().trim_matches('"').to_string();
    let token = parts.next()?.trim().trim_matches('"').to_string();
    let ttl_ms = parts
        .next()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&v| (MIN_BING_TTL_MS..=MAX_BING_TTL_MS).contains(&v))
        .unwrap_or(FALLBACK_BING_TTL_MS);
    if key.is_empty() || token.is_empty() {
        return None;
    }
    Some((key, token, ttl_ms))
}

pub fn parse_bing_abuse_helper(html: &str) -> Option<(String, String)> {
    parse_bing_abuse_helper_with_ttl(html).map(|(k, t, _)| (k, t))
}

/// Decodes the `exp` claim (Unix epoch milliseconds) from a JWT payload using Base64URL decoding.
pub fn parse_jwt_expiry_unix_ms(jwt: &str) -> Option<u64> {
    let payload_b64 = jwt.trim().split('.').nth(1)?.trim_end_matches('=');
    if payload_b64.is_empty() {
        return None;
    }
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload_b64)
        .ok()?;
    let val: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    let exp_sec = val.get("exp").and_then(|v| {
        v.as_u64().or_else(|| {
            v.as_f64()
                .filter(|f| f.is_finite() && *f > 1_000_000_000.0)
                .map(|f| f.round() as u64)
        })
    })?;
    if exp_sec > 1_000_000_000 {
        Some(exp_sec.saturating_mul(1_000))
    } else {
        None
    }
}

/// Normalizes a Hibi/ISO language code into the exact code expected by Microsoft/Bing Translator API v3.
pub fn normalize_bing_language_code(raw_code: Option<&str>) -> String {
    let code = raw_code.unwrap_or("").trim();
    if code.is_empty()
        || code.eq_ignore_ascii_case("auto")
        || code.eq_ignore_ascii_case("auto-detect")
    {
        return String::new();
    }
    let lower = code.to_ascii_lowercase();
    match lower.as_str() {
        "zh-cn" | "zh" | "zh-hans" | "chs" => "zh-Hans".to_string(),
        "zh-tw" | "zh-hk" | "zh-hant" | "cht" => "zh-Hant".to_string(),
        "pt-br" | "pt" => "pt".to_string(),
        "pt-pt" => "pt-pt".to_string(),
        "no" | "nb" => "nb".to_string(),
        "iw" => "he".to_string(),
        "tl" => "fil".to_string(),
        "sr" => "sr-Cyrl".to_string(),
        _ => lower
            .split('-')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or(&lower)
            .to_string(),
    }
}

/// Parses a Microsoft Edge Cognitive Translator API v3 JSON array response.
pub fn parse_bing_edge_translate_response(body: &str) -> Result<(String, Option<String>), String> {
    let parsed: serde_json::Value = serde_json::from_str(body)
        .map_err(|_| "Invalid JSON response from Microsoft/Bing Translator.".to_string())?;
    let first = parsed
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_object())
        .ok_or_else(|| "Microsoft/Bing Translator returned no translations.".to_string())?;

    let translated_text = first
        .get("translations")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|t| t.get("text"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();

    if translated_text.trim().is_empty() {
        return Err("Microsoft/Bing Translator returned empty text.".to_string());
    }

    let detected_lang = first
        .get("detectedLanguage")
        .and_then(|d| d.get("language"))
        .and_then(|l| l.as_str())
        .map(|s| s.to_string());

    Ok((translated_text, detected_lang))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::HostTimeoutRuleConfig;

    #[test]
    fn parses_tkk_and_bing_helper_with_ttl() {
        let js = r#"var c='xyz';function a(){return '_ctkk'};window._ctkk='440610.3037069800';"#;
        assert_eq!(parse_google_tkk(js), Some("440610.3037069800".into()));

        let html = r#"var params_AbusePreventionHelper = [1710000000000,"abcDEF123_-",3600000];"#;
        assert_eq!(
            parse_bing_abuse_helper(html),
            Some(("1710000000000".into(), "abcDEF123_-".into()))
        );
        assert_eq!(
            parse_bing_abuse_helper_with_ttl(html),
            Some(("1710000000000".into(), "abcDEF123_-".into(), 3_600_000))
        );
    }

    #[test]
    fn detects_bing_auth_failures_accurately() {
        assert!(is_bing_auth_failure(401, ""));
        assert!(is_bing_auth_failure(403, "Forbidden"));
        assert!(is_bing_auth_failure(200, r#"{"statusCode":205}"#));
        assert!(is_bing_auth_failure(
            200,
            r#"{"error":{"code":401001,"message":"Token expired"}}"#
        ));
        assert!(is_bing_auth_failure(200, "<!DOCTYPE html><html>auth wall</html>"));
        assert!(!is_bing_auth_failure(
            200,
            r#"[{"translations":[{"text":"Olá","to":"pt"}]}]"#
        ));
    }

    #[tokio::test]
    async fn invalidate_service_clears_bing_tokens_host_and_expiry() {
        let mgr = TokenManager::new();
        {
            let mut g = mgr.tokens.write().await;
            g.bing_ig = "IG123".to_string();
            g.bing_key = "1710000".to_string();
            g.bing_token = "tok".to_string();
            g.bing_cookie = "a=b".to_string();
        }
        *mgr.bing_web_host.write().await = Some("www.bing.com".to_string());
        *mgr.bing_ts.write().await = Some(Instant::now());
        *mgr.bing_expires_at.write().await = Some(Instant::now() + Duration::from_secs(600));
        assert!(mgr.is_bing_fresh("www.bing.com").await);
        assert!(!mgr.is_bing_fresh("cn.bing.com").await);

        let before = mgr.bing_auth_status().await;
        assert!(before.has_web_session);
        assert_eq!(before.web_host.as_deref(), Some("www.bing.com"));

        mgr.invalidate_service(5).await;
        mgr.record_reauth(5);

        assert!(!mgr.is_bing_fresh("www.bing.com").await);
        let snap = mgr.snapshot().await;
        assert!(snap.bing_token.is_empty());
        assert!(snap.bing_key.is_empty());
        let after = mgr.bing_auth_status().await;
        assert!(!after.has_web_session);
        assert!(!after.has_edge_token);
        assert_eq!(after.reauth_count, 1);
    }

    #[test]
    fn build_http_client_for_url_resolves_per_host_timeout_rules() {
        let internet = InternetOptions {
            timeout: 15_000,
            host_timeouts: vec![
                HostTimeoutRuleConfig {
                    id: "r1".into(),
                    pattern: "*.openai.com".into(),
                    timeout_ms: 25_000,
                    total_budget_ms: None,
                    enabled: true,
                    note: None,
                },
                HostTimeoutRuleConfig {
                    id: "r2".into(),
                    pattern: "api.openai.com".into(),
                    timeout_ms: 35_000,
                    total_budget_ms: Some(90_000),
                    enabled: true,
                    note: None,
                },
                HostTimeoutRuleConfig {
                    id: "r3".into(),
                    pattern: "localhost:11434".into(),
                    timeout_ms: 60_000,
                    total_budget_ms: None,
                    enabled: true,
                    note: None,
                },
            ],
            ..Default::default()
        };
        let proxy = ProxyOptions::default();

        let (_, local) =
            build_http_client_for_url("http://localhost:11434/api/chat", &internet, &proxy)
                .expect("client");
        assert_eq!(local.timeout_ms, 60_000);
        assert_eq!(local.matched_rule_pattern.as_deref(), Some("localhost:11434"));

        let (_, exact) =
            build_http_client_for_url("https://api.openai.com/v1/chat/completions", &internet, &proxy)
                .expect("client");
        assert_eq!(exact.timeout_ms, 35_000);

        let (_, wild) =
            build_http_client_for_url("https://audio.openai.com/v1/speech", &internet, &proxy)
                .expect("client");
        assert_eq!(wild.timeout_ms, 25_000);

        let (_, fallback) =
            build_http_client_for_url("https://translate.googleapis.com/translate_a/single", &internet, &proxy)
                .expect("client");
        assert_eq!(fallback.timeout_ms, 15_000);
        assert!(fallback.matched_rule_pattern.is_none());
    }

    #[test]
    fn parses_jwt_expiry_and_normalizes_bing_codes_and_edge_payload() {
        let header = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"alg":"HS256","typ":"JWT"}"#);
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"sub":"edge","exp":1893456000}"#);
        let jwt = format!("{header}.{payload}.signature");
        assert_eq!(parse_jwt_expiry_unix_ms(&jwt), Some(1_893_456_000_000));
        assert_eq!(parse_jwt_expiry_unix_ms("invalid"), None);

        assert_eq!(normalize_bing_language_code(None), "");
        assert_eq!(normalize_bing_language_code(Some("auto")), "");
        assert_eq!(normalize_bing_language_code(Some("zh-CN")), "zh-Hans");
        assert_eq!(normalize_bing_language_code(Some("zh-TW")), "zh-Hant");
        assert_eq!(normalize_bing_language_code(Some("pt-BR")), "pt");
        assert_eq!(normalize_bing_language_code(Some("pt-PT")), "pt-pt");
        assert_eq!(normalize_bing_language_code(Some("iw")), "he");
        assert_eq!(normalize_bing_language_code(Some("tl")), "fil");
        assert_eq!(normalize_bing_language_code(Some("sr")), "sr-Cyrl");
        assert_eq!(normalize_bing_language_code(Some("en-US")), "en");

        let sample = r#"[{"detectedLanguage":{"language":"en","score":1.0},"translations":[{"text":"Olá mundo","to":"pt"}]}]"#;
        let (tr, det) = parse_bing_edge_translate_response(sample).expect("edge parse");
        assert_eq!(tr, "Olá mundo");
        assert_eq!(det.as_deref(), Some("en"));
    }

    #[tokio::test]
    async fn bing_edge_auto_reauth_recovers_on_401_and_updates_status() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");

        let make_jwt = |tag: &str| -> String {
            let h = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(r#"{"alg":"HS256","typ":"JWT"}"#);
            let exp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs() + 600)
                .unwrap_or(1_893_456_000);
            let p = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(format!(r#"{{"sub":"{tag}","exp":{exp}}}"#));
            format!("{h}.{p}.sig")
        };

        let stale_jwt = make_jwt("stale");
        let fresh_jwt = make_jwt("fresh");
        let stale_c = stale_jwt.clone();
        let fresh_c = fresh_jwt.clone();

        let server = tokio::spawn(async move {
            let mut auth_calls = 0u32;
            for _ in 0..4 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req_str = String::from_utf8_lossy(&buf[..n]);
                let first_line = req_str.lines().next().unwrap_or("");
                let (status_line, content_type, body) = if first_line.starts_with("GET /auth") {
                    auth_calls += 1;
                    let tok = if auth_calls == 1 {
                        stale_c.clone()
                    } else {
                        fresh_c.clone()
                    };
                    ("HTTP/1.1 200 OK", "text/plain", tok)
                } else if req_str.contains(&format!("Bearer {fresh_c}")) {
                    (
                        "HTTP/1.1 200 OK",
                        "application/json",
                        r#"[{"detectedLanguage":{"language":"en","score":1.0},"translations":[{"text":"Olá","to":"pt"}]}]"#.to_string(),
                    )
                } else {
                    (
                        "HTTP/1.1 401 Unauthorized",
                        "application/json",
                        r#"{"error":{"code":401001,"message":"Token expired"}}"#.to_string(),
                    )
                };
                let resp = format!(
                    "{status_line}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            }
        });

        let mgr = TokenManager::new();
        let health = Arc::new(SystemHealthManager::new());
        let internet = InternetOptions::default();
        let proxy = ProxyOptions {
            proxy_type: 1,
            ..Default::default()
        };

        let auth_url = format!("http://{addr}/auth");
        let translate_base = format!("http://{addr}/translate");
        let res = mgr
            .translate_with_bing_edge_endpoints(
                &auth_url,
                &translate_base,
                "Hello",
                Some("auto"),
                "pt",
                &internet,
                &proxy,
                &health,
            )
            .await
            .expect("auto reauth should recover on second attempt");

        assert!(res.reauthenticated);
        assert_eq!(res.translation, "Olá");
        assert_eq!(res.detected_language_code.as_deref(), Some("en"));
        assert_eq!(mgr.bing_reauth_count(), 1);
        assert_eq!(mgr.bing_refresh_count(), 2);

        let status = mgr.bing_auth_status().await;
        assert!(status.has_edge_token);
        assert_eq!(status.reauth_count, 1);
        assert_eq!(status.refresh_count, 2);
        assert!(status.last_refresh_at.is_some());
        assert!(status.last_error.is_none());

        let _ = server.await;
    }

    #[test]
    fn build_http_client_for_url_with_fallback_honors_explicit_host_rule_over_floor() {
        use crate::config::HostTimeoutRuleConfig;
        let mut internet = InternetOptions::default();
        internet.timeout = 10_000;
        internet.host_timeouts = vec![HostTimeoutRuleConfig {
            id: "r1".to_string(),
            pattern: "*.githubusercontent.com".to_string(),
            timeout_ms: 45_000,
            total_budget_ms: None,
            enabled: true,
            note: Some("GitHub downloads".to_string()),
        }];
        let proxy = ProxyOptions {
            proxy_type: 1,
            ..Default::default()
        };

        // Explicit rule wins over 300s fallback floor
        let (_, matched) = build_http_client_for_url_with_fallback(
            "https://objects.githubusercontent.com/releases/hibi.exe",
            &internet,
            &proxy,
            300_000,
        )
        .expect("client build succeeds");
        assert_eq!(matched.timeout_ms, 45_000);
        assert_eq!(
            matched.matched_rule_pattern.as_deref(),
            Some("*.githubusercontent.com")
        );

        // Unmatched host keeps the 300s fallback floor
        let (_, fallback) = build_http_client_for_url_with_fallback(
            "https://github.com/hibi-app/hibi/releases/download/v1/hibi.exe",
            &internet,
            &proxy,
            300_000,
        )
        .expect("client build succeeds");
        assert_eq!(fallback.timeout_ms, 300_000);
        assert!(fallback.matched_rule_pattern.is_none());
    }
}
