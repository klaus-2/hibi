use crate::config::{HostTimeoutRuleConfig, InternetOptions};
use crate::system_health::SystemHealthManager;
use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use thiserror::Error;
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore};

const MAX_REASONABLE_RETRY_AFTER_MS: u64 = 24 * 60 * 60 * 1000;
const MIN_HOST_TIMEOUT_MS: u64 = 1_000;
const MAX_HOST_TIMEOUT_MS: u64 = 180_000;
const MAX_HOST_BUDGET_MS: u64 = 300_000;
const MAX_TRACKED_HOSTS: usize = 100;
const MAX_LATENCY_SAMPLES: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JitterStrategy {
    Equal,
    Full,
    Decorrelated,
}

impl Default for JitterStrategy {
    fn default() -> Self {
        Self::Equal
    }
}

impl JitterStrategy {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "full" => Self::Full,
            "decorrelated" => Self::Decorrelated,
            _ => Self::Equal,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Equal => "equal",
            Self::Full => "full",
            Self::Decorrelated => "decorrelated",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResiliencePolicyConfig {
    pub timeout_ms: u64,
    pub host_timeouts: Vec<HostTimeoutRuleConfig>,
    pub max_retries: u32,
    pub base_backoff_ms: u64,
    pub max_backoff_ms: u64,
    pub jitter_strategy: JitterStrategy,
    pub respect_retry_after: bool,
    pub max_retry_after_ms: u64,
    pub circuit_breaker_enabled: bool,
    pub circuit_failure_threshold: u32,
    pub circuit_cooldown_ms: u64,
}

impl Default for ResiliencePolicyConfig {
    fn default() -> Self {
        Self {
            timeout_ms: 15_000,
            host_timeouts: Vec::new(),
            max_retries: 2,
            base_backoff_ms: 500,
            max_backoff_ms: 8_000,
            jitter_strategy: JitterStrategy::Equal,
            respect_retry_after: true,
            max_retry_after_ms: 15_000,
            circuit_breaker_enabled: true,
            circuit_failure_threshold: 3,
            circuit_cooldown_ms: 25_000,
        }
    }
}

impl ResiliencePolicyConfig {
    pub fn normalized(mut self) -> Self {
        self.timeout_ms = self.timeout_ms.clamp(1_000, 120_000);
        self.max_retries = self.max_retries.min(5);
        self.base_backoff_ms = self.base_backoff_ms.clamp(50, 10_000);
        self.max_backoff_ms = self.max_backoff_ms.clamp(200, 60_000).max(self.base_backoff_ms);
        self.max_retry_after_ms = self.max_retry_after_ms.min(60_000);
        self.circuit_failure_threshold = self.circuit_failure_threshold.clamp(1, 10);
        self.circuit_cooldown_ms = self.circuit_cooldown_ms.clamp(1_000, 120_000);
        self
    }

    pub fn from_internet_options(internet: &InternetOptions) -> Self {
        Self {
            timeout_ms: internet.timeout,
            host_timeouts: internet.host_timeouts.clone(),
            max_retries: internet.max_retries,
            base_backoff_ms: internet.base_backoff_ms,
            max_backoff_ms: internet.max_backoff_ms,
            jitter_strategy: JitterStrategy::parse(&internet.jitter_strategy),
            respect_retry_after: internet.respect_retry_after,
            max_retry_after_ms: internet.max_retry_after_ms,
            circuit_breaker_enabled: internet.circuit_breaker_enabled,
            circuit_failure_threshold: 3,
            circuit_cooldown_ms: 25_000,
        }
        .normalized()
    }

    pub fn with_fallback_timeout(mut self, timeout_ms: u64) -> Self {
        self.timeout_ms = timeout_ms.clamp(1_000, 120_000);
        self
    }
}

#[derive(Clone)]
pub struct ResilienceContext {
    pub policy: ResiliencePolicyConfig,
    pub health: Arc<SystemHealthManager>,
}

impl ResilienceContext {
    pub fn from_internet(internet: &InternetOptions, health: Arc<SystemHealthManager>) -> Self {
        Self {
            policy: ResiliencePolicyConfig::from_internet_options(internet),
            health,
        }
    }

    pub fn for_ai(
        internet: &InternetOptions,
        svc_timeout_ms: Option<u64>,
        capability_default_ms: u64,
        health: Arc<SystemHealthManager>,
    ) -> Self {
        let fallback_timeout = svc_timeout_ms
            .unwrap_or_else(|| capability_default_ms.max(internet.timeout))
            .clamp(2_000, 120_000);
        Self {
            policy: ResiliencePolicyConfig::from_internet_options(internet)
                .with_fallback_timeout(fallback_timeout),
            health,
        }
    }

    pub fn standalone() -> Self {
        Self {
            policy: ResiliencePolicyConfig::default(),
            health: Arc::new(SystemHealthManager::new()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CircuitGateDecision {
    pub allowed: bool,
    pub state: String,
    pub retry_after_ms: Option<u64>,
}

#[derive(Debug, Default)]
struct CancelTokenInner {
    cancelled: AtomicBool,
    notify: Notify,
}

/// Cooperative, cloneable cancellation token for in-flight resilient operations
/// (pacer waits, HTTP handshakes, retry backoff sleeps, and streaming reads).
#[derive(Debug, Clone, Default)]
pub struct CancelToken {
    inner: Arc<CancelTokenInner>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    /// Marks the token as cancelled and immediately wakes all awaiting tasks.
    pub fn cancel(&self) {
        self.inner.cancelled.store(true, Ordering::SeqCst);
        self.inner.notify.notify_waiters();
    }

    /// Returns `true` if cancellation has been requested.
    pub fn is_cancelled(&self) -> bool {
        self.inner.cancelled.load(Ordering::SeqCst)
    }

    /// Resolves immediately if already cancelled, or as soon as `cancel()` is called.
    /// Race-free: enables the `Notify` waiter before re-checking the atomic flag.
    pub async fn cancelled(&self) {
        if self.is_cancelled() {
            return;
        }
        let notified = self.inner.notify.notified();
        tokio::pin!(notified);
        let _ = notified.as_mut().enable();
        if self.is_cancelled() {
            return;
        }
        notified.await;
    }
}

async fn wait_for_cancel(cancel: Option<&CancelToken>) {
    match cancel {
        Some(token) => token.cancelled().await,
        None => std::future::pending::<()>().await,
    }
}

#[derive(Debug, Error)]
pub enum ResilientHttpError {
    #[error("{message}")]
    CircuitOpen {
        message: String,
        state: String,
        retry_after_ms: Option<u64>,
    },
    #[error("{message}")]
    RetryAfterExceeded {
        status: u16,
        retry_after_ms: u64,
        message: String,
        body_text: String,
        attempts: u32,
    },
    #[error("{message}")]
    Network {
        message: String,
        timed_out: bool,
        retryable: bool,
        attempts: u32,
    },
    #[error("Failed to build HTTP request: {0}")]
    RequestBuild(String),
    #[error("Request cancelled by user.")]
    Cancelled { attempts: u32 },
}

impl ResilientHttpError {
    pub fn status_code(&self) -> Option<u16> {
        match self {
            Self::CircuitOpen { .. } => Some(503),
            Self::RetryAfterExceeded { status, .. } => Some(*status),
            Self::Network { .. } | Self::RequestBuild(_) | Self::Cancelled { .. } => None,
        }
    }

    pub fn is_circuit_open(&self) -> bool {
        matches!(self, Self::CircuitOpen { .. })
    }

    pub fn is_timed_out(&self) -> bool {
        matches!(self, Self::Network { timed_out: true, .. })
    }

    pub fn is_cancelled(&self) -> bool {
        matches!(self, Self::Cancelled { .. })
    }
}

#[derive(Debug, Clone)]
pub struct ResilientResponse {
    pub status: u16,
    pub final_url: String,
    pub headers: HeaderMap,
    pub bytes: Vec<u8>,
    pub attempts: u32,
    pub total_elapsed_ms: u64,
    pub retry_after_honored: bool,
    pub retry_delays_ms: Vec<u64>,
    pub applied_timeout_ms: u64,
    pub matched_host_rule: Option<String>,
    pub pacer_wait_ms: u64,
}

/// Streaming response returned by `execute_resilient_stream` for large downloads
/// (e.g. GitHub update installers) that need circuit-breaker, pacer, and retry
/// protection without buffering the full payload in memory.
pub struct ResilientStreamResponse {
    pub status: u16,
    pub final_url: String,
    pub headers: HeaderMap,
    pub response: reqwest::Response,
    pub attempts: u32,
    pub retry_after_honored: bool,
    pub retry_delays_ms: Vec<u64>,
    pub applied_timeout_ms: u64,
    pub matched_host_rule: Option<String>,
    pub pacer_wait_ms: u64,
    _lease: PacerLease,
}

impl ResilientStreamResponse {
    pub fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

impl ResilientResponse {
    pub fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn text_lossy(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }

    pub fn content_type(&self) -> String {
        self.headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string()
    }
}

pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/* -------------------------------------------------------------------------- */
/*  Lock-Free Fast Xorshift64* PRNG for Jitter (Zero External Crates)         */
/* -------------------------------------------------------------------------- */

static JITTER_RNG_STATE: AtomicU64 = AtomicU64::new(0);

fn next_jitter_unit() -> f64 {
    let mut cur = JITTER_RNG_STATE.load(Ordering::Relaxed);
    if cur == 0 {
        let seed = now_unix_ms()
            .wrapping_mul(0x9E37_79B9_7F4A_7C15)
            ^ (std::process::id() as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9)
            ^ 0x94D0_49BB_1331_11EB;
        let init = if seed == 0 { 0xA076_1D64_78BD_642F } else { seed };
        let _ = JITTER_RNG_STATE.compare_exchange(0, init, Ordering::Relaxed, Ordering::Relaxed);
        cur = JITTER_RNG_STATE.load(Ordering::Relaxed);
    }

    loop {
        let mut x = cur;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        let next = if x == 0 { 0xA076_1D64_78BD_642F } else { x };
        match JITTER_RNG_STATE.compare_exchange_weak(
            cur,
            next,
            Ordering::Relaxed,
            Ordering::Relaxed,
        ) {
            Ok(_) => {
                let out = next.wrapping_mul(0x2545_F491_4F6C_DD1D);
                // Top 53 bits -> uniform double in [0.0, 1.0)
                let mantissa = out >> 11;
                return (mantissa as f64) * (1.0 / ((1u64 << 53) as f64));
            }
            Err(actual) => cur = actual,
        }
    }
}

/* -------------------------------------------------------------------------- */
/*  RFC 9110 Retry-After & RateLimit-Reset Header Parsing (Pure Rust)         */
/* -------------------------------------------------------------------------- */

fn parse_month_abbr(s: &str) -> Option<u32> {
    match s.to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

/// Howard Hinnant's civil-from-days inverse: days since 1970-01-01.
fn days_from_civil(year: i64, month: u32, day: u32) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + (doe as i64) - 719_468)
}

fn parse_hms(hms: &str) -> Option<(u32, u32, u32)> {
    let mut parts = hms.split(':');
    let h: u32 = parts.next()?.parse().ok()?;
    let m: u32 = parts.next()?.parse().ok()?;
    let s: u32 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || h > 23 || m > 59 || s > 60 {
        return None;
    }
    Some((h, m, s.min(59)))
}

/// Parses RFC 9110 §5.6.7 HTTP-date formats:
/// - IMF-fixdate: `Wed, 21 Oct 2026 07:28:00 GMT`
/// - RFC 850:     `Sunday, 06-Nov-94 08:49:37 GMT`
/// - asctime:     `Sun Nov  6 08:49:37 1994`
pub fn parse_http_date_unix_ms(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    // 1. IMF-fixdate or RFC 850 (both contain a comma after day-name)
    if let Some((_, rest)) = trimmed.split_once(',') {
        let tokens: Vec<&str> = rest.split_whitespace().collect();
        // IMF-fixdate: ["21", "Oct", "2026", "07:28:00", "GMT"]
        if tokens.len() >= 4 && !tokens[0].contains('-') {
            let day: u32 = tokens[0].parse().ok()?;
            let month = parse_month_abbr(tokens[1])?;
            let year: i64 = tokens[2].parse().ok()?;
            let (h, m, s) = parse_hms(tokens[3])?;
            let days = days_from_civil(year, month, day)?;
            let secs = days
                .checked_mul(86_400)?
                .checked_add((h as i64) * 3_600 + (m as i64) * 60 + (s as i64))?;
            return if secs <= 0 { Some(0) } else { Some((secs as u64).saturating_mul(1000)) };
        }
        // RFC 850: ["06-Nov-94", "08:49:37", "GMT"]
        if tokens.len() >= 2 && tokens[0].contains('-') {
            let dparts: Vec<&str> = tokens[0].split('-').collect();
            if dparts.len() == 3 {
                let day: u32 = dparts[0].parse().ok()?;
                let month = parse_month_abbr(dparts[1])?;
                let raw_year: i64 = dparts[2].parse().ok()?;
                let year = if raw_year < 100 {
                    if raw_year >= 70 { 1900 + raw_year } else { 2000 + raw_year }
                } else {
                    raw_year
                };
                let (h, m, s) = parse_hms(tokens[1])?;
                let days = days_from_civil(year, month, day)?;
                let secs = days
                    .checked_mul(86_400)?
                    .checked_add((h as i64) * 3_600 + (m as i64) * 60 + (s as i64))?;
                return if secs <= 0 { Some(0) } else { Some((secs as u64).saturating_mul(1000)) };
            }
        }
        return None;
    }

    // 2. asctime: ["Sun", "Nov", "6", "08:49:37", "1994"]
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.len() == 5 {
        let month = parse_month_abbr(tokens[1])?;
        let day: u32 = tokens[2].parse().ok()?;
        let (h, m, s) = parse_hms(tokens[3])?;
        let year: i64 = tokens[4].parse().ok()?;
        let days = days_from_civil(year, month, day)?;
        let secs = days
            .checked_mul(86_400)?
            .checked_add((h as i64) * 3_600 + (m as i64) * 60 + (s as i64))?;
        return if secs <= 0 { Some(0) } else { Some((secs as u64).saturating_mul(1000)) };
    }

    None
}

fn is_unsigned_decimal(s: &str) -> bool {
    if s.is_empty() {
        return false;
    }
    let mut seen_dot = false;
    let mut digits_before = 0usize;
    let mut digits_after = 0usize;
    for b in s.bytes() {
        if b.is_ascii_digit() {
            if seen_dot {
                digits_after += 1;
            } else {
                digits_before += 1;
            }
        } else if b == b'.' && !seen_dot {
            seen_dot = true;
        } else {
            return false;
        }
    }
    digits_before > 0 && (!seen_dot || digits_after > 0)
}

/// Parses an RFC 9110 §10.2.3 `Retry-After` header value into a delay in milliseconds.
/// Supports delay-seconds (integer/decimal) and HTTP-date (IMF-fixdate / RFC 850 / asctime).
pub fn parse_retry_after_header(raw_header: &str, now_ms: u64) -> Option<u64> {
    let trimmed = raw_header.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return None;
    }

    if is_unsigned_decimal(trimmed) {
        let seconds: f64 = trimmed.parse().ok()?;
        if !seconds.is_finite() || seconds < 0.0 {
            return None;
        }
        let ms = (seconds * 1000.0).round();
        let capped = if ms >= (MAX_REASONABLE_RETRY_AFTER_MS as f64) {
            MAX_REASONABLE_RETRY_AFTER_MS
        } else {
            ms.max(0.0) as u64
        };
        return Some(capped);
    }

    if let Some(target_ms) = parse_http_date_unix_ms(trimmed) {
        if target_ms <= now_ms {
            return Some(0);
        }
        return Some((target_ms - now_ms).min(MAX_REASONABLE_RETRY_AFTER_MS));
    }

    None
}

/// Extracts retry delay in ms from `Retry-After` or rate-limit reset headers
/// (`x-ratelimit-reset-after`, `ratelimit-reset`, `retry-after-ms`, `x-ratelimit-reset`).
pub fn extract_retry_after_ms(headers: &HeaderMap, now_ms: u64) -> Option<u64> {
    if let Some(raw) = headers.get("retry-after").and_then(|v| v.to_str().ok()) {
        if let Some(ms) = parse_retry_after_header(raw, now_ms) {
            return Some(ms);
        }
    }

    for key in ["x-ratelimit-reset-after", "ratelimit-reset", "retry-after-ms"] {
        let Some(raw) = headers.get(key).and_then(|v| v.to_str().ok()) else {
            continue;
        };
        let trimmed = raw.trim();
        if !is_unsigned_decimal(trimmed) {
            continue;
        }
        let Ok(val) = trimmed.parse::<f64>() else {
            continue;
        };
        if !val.is_finite() || val < 0.0 {
            continue;
        }
        if key == "retry-after-ms" {
            let ms = val.round();
            let capped = if ms >= (MAX_REASONABLE_RETRY_AFTER_MS as f64) {
                MAX_REASONABLE_RETRY_AFTER_MS
            } else {
                ms.max(0.0) as u64
            };
            return Some(capped);
        }
        if val >= 1_000_000_000.0 {
            let target_f = (val * 1000.0).round();
            if !target_f.is_finite() || target_f > (u64::MAX as f64) {
                return Some(MAX_REASONABLE_RETRY_AFTER_MS);
            }
            let target_ms = target_f as u64;
            return Some(target_ms.saturating_sub(now_ms).min(MAX_REASONABLE_RETRY_AFTER_MS));
        }
        let ms = (val * 1000.0).round();
        let capped = if ms >= (MAX_REASONABLE_RETRY_AFTER_MS as f64) {
            MAX_REASONABLE_RETRY_AFTER_MS
        } else {
            ms.max(0.0) as u64
        };
        return Some(capped);
    }

    if let Some(raw) = headers.get("x-ratelimit-reset").and_then(|v| v.to_str().ok()) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && trimmed.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(epoch_sec) = trimmed.parse::<u64>() {
                if epoch_sec >= 1_000_000_000 {
                    let target_ms = epoch_sec.saturating_mul(1000);
                    return Some(target_ms.saturating_sub(now_ms).min(MAX_REASONABLE_RETRY_AFTER_MS));
                }
            }
        }
    }

    None
}

/* -------------------------------------------------------------------------- */
/*  Transient HTTP Status & Reqwest Error Classification                      */
/* -------------------------------------------------------------------------- */

pub fn is_retryable_http_status(status: u16) -> bool {
    if matches!(
        status,
        400 | 401 | 402 | 403 | 404 | 405 | 406 | 409 | 410 | 411 | 413 | 414 | 415 | 422 | 451
    ) {
        return false;
    }
    matches!(
        status,
        408 | 425 | 429 | 500 | 502 | 503 | 504 | 520 | 521 | 522 | 523 | 524
    ) || (500..=599).contains(&status)
}

pub fn is_retryable_reqwest_error(err: &reqwest::Error) -> bool {
    if err.is_builder() || err.is_redirect() {
        return false;
    }
    if err.is_timeout() || err.is_connect() || err.is_body() {
        return true;
    }
    // Walk full std::error::Error::source chain because reqwest 0.12 Display only
    // formats the top-level URL message while hyper/IO reset/EOF causes live in source().
    let mut chain = err.to_string().to_ascii_lowercase();
    let mut current: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(err);
    while let Some(src) = current {
        chain.push(' ');
        chain.push_str(&src.to_string().to_ascii_lowercase());
        current = src.source();
    }
    chain.contains("timed out")
        || chain.contains("timeout")
        || chain.contains("connection reset")
        || chain.contains("connection refused")
        || chain.contains("connection closed")
        || chain.contains("incomplete message")
        || chain.contains("broken pipe")
        || chain.contains("unexpected eof")
        || chain.contains("unexpected end of file")
        || chain.contains("early eof")
        || chain.contains("dns")
        || chain.contains("temporarily unavailable")
        || chain.contains("hyper::error")
}

/* -------------------------------------------------------------------------- */
/*  Exponential Backoff with Equal / Full / Decorrelated Jitter               */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackoffSource {
    RetryAfter,
    Backoff,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ComputedBackoff {
    pub delay_ms: u64,
    pub source: BackoffSource,
}

pub fn compute_backoff_delay_ms(
    attempt: u32,
    prev_delay_ms: u64,
    retry_after_ms: Option<u64>,
    policy: &ResiliencePolicyConfig,
    rand_unit: f64,
) -> ComputedBackoff {
    let rand = rand_unit.clamp(0.0, 1.0);
    let base = policy.base_backoff_ms.max(50);
    let cap = policy.max_backoff_ms.max(base);
    let shift = attempt.saturating_sub(1).min(16);
    let exp = base.saturating_mul(1u64 << shift).min(cap);

    if policy.respect_retry_after {
        if let Some(ra) = retry_after_ms {
            let anti_sync_jitter = if ra > 0 { (rand * 150.0).round() as u64 } else { 0 };
            return ComputedBackoff {
                delay_ms: ra.saturating_add(anti_sync_jitter),
                source: BackoffSource::RetryAfter,
            };
        }
    }

    let delay = match policy.jitter_strategy {
        JitterStrategy::Full => (rand * (exp as f64)).round() as u64,
        JitterStrategy::Decorrelated => {
            let prev = prev_delay_ms.max(base);
            let upper = prev.saturating_mul(3).min(cap);
            let span = upper.saturating_sub(base) as f64;
            base.saturating_add((rand * span).round() as u64)
        }
        JitterStrategy::Equal => {
            let half = (exp as f64) / 2.0;
            (half + rand * half).round() as u64
        }
    };

    ComputedBackoff {
        delay_ms: delay.min(cap),
        source: BackoffSource::Backoff,
    }
}

/* -------------------------------------------------------------------------- */
/*  Per-Host Timeout Resolution & Bounded Latency Telemetry                   */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHostPort {
    pub host: String,
    pub port: Option<u16>,
    pub display_host: String,
}

pub fn extract_host_and_port(url_or_host: &str) -> Option<ParsedHostPort> {
    let trimmed = url_or_host.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower_prefix = trimmed
        .as_bytes()
        .get(..trimmed.len().min(8))
        .map(|b| String::from_utf8_lossy(b).to_ascii_lowercase())
        .unwrap_or_default();
    let has_scheme =
        lower_prefix.starts_with("http://") || lower_prefix.starts_with("https://");
    let candidate = if has_scheme {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = reqwest::Url::parse(&candidate).ok()?;
    let raw_host = parsed.host_str()?.to_ascii_lowercase();
    let host_clean = raw_host.trim_end_matches('.').to_string();
    if host_clean.is_empty() {
        return None;
    }
    let normalized_host = if host_clean.contains(':') && !host_clean.starts_with('[') {
        format!("[{host_clean}]")
    } else {
        host_clean
    };
    let port = if let Some(explicit) = parsed.port() {
        Some(explicit)
    } else if has_scheme {
        match parsed.scheme() {
            "https" => Some(443),
            "http" => Some(80),
            _ => None,
        }
    } else {
        None
    };

    let has_non_default_port = match (parsed.scheme(), port) {
        ("https", Some(443)) | ("http", Some(80)) => false,
        (_, Some(_)) => true,
        _ => false,
    };
    let display_host = match (has_non_default_port, port) {
        (true, Some(p)) => format!("{normalized_host}:{p}"),
        _ => normalized_host.clone(),
    };

    Some(ParsedHostPort {
        host: normalized_host,
        port,
        display_host,
    })
}

enum PatternKind<'a> {
    ExactHostPort { host: &'a str, port: u16 },
    ExactHost { host: &'a str },
    WildcardSubdomain { suffix: &'a str },
}

fn classify_pattern(pattern: &str) -> Option<PatternKind<'_>> {
    if let Some(suffix) = pattern.strip_prefix("*.") {
        if !suffix.is_empty() && suffix.contains('.') {
            return Some(PatternKind::WildcardSubdomain { suffix });
        }
        return None;
    }
    if pattern.starts_with('[') {
        let close = pattern.find(']')?;
        let ipv6 = &pattern[..=close];
        let rest = &pattern[close + 1..];
        if rest.is_empty() {
            return Some(PatternKind::ExactHost { host: ipv6 });
        }
        let port = rest.strip_prefix(':')?.parse::<u16>().ok()?;
        return Some(PatternKind::ExactHostPort { host: ipv6, port });
    }
    if let Some((host, port_str)) = pattern.split_once(':') {
        if let Ok(port) = port_str.parse::<u16>() {
            return Some(PatternKind::ExactHostPort { host, port });
        }
    }
    Some(PatternKind::ExactHost { host: pattern })
}

#[derive(Debug, Clone)]
pub struct ResolvedHostTimeout {
    pub host: String,
    pub port: Option<u16>,
    pub timeout_ms: u64,
    pub total_budget_ms: Option<u64>,
    pub matched_rule_pattern: Option<String>,
}

pub fn resolve_timeout_for_url(
    url_or_host: &str,
    rules: &[HostTimeoutRuleConfig],
    fallback_timeout_ms: u64,
) -> ResolvedHostTimeout {
    let safe_fallback = fallback_timeout_ms.clamp(MIN_HOST_TIMEOUT_MS, MAX_HOST_TIMEOUT_MS);
    let Some(target) = extract_host_and_port(url_or_host) else {
        return ResolvedHostTimeout {
            host: String::new(),
            port: None,
            timeout_ms: safe_fallback,
            total_budget_ms: None,
            matched_rule_pattern: None,
        };
    };

    if rules.is_empty() {
        return ResolvedHostTimeout {
            host: target.display_host,
            port: target.port,
            timeout_ms: safe_fallback,
            total_budget_ms: None,
            matched_rule_pattern: None,
        };
    }

    let mut best_rule: Option<&HostTimeoutRuleConfig> = None;
    let mut best_score: i64 = -1;

    for rule in rules {
        if !rule.enabled {
            continue;
        }
        let pat = rule.pattern.trim().to_ascii_lowercase();
        let Some(kind) = classify_pattern(&pat) else {
            continue;
        };
        let score = match kind {
            PatternKind::ExactHostPort { host, port } => {
                if host == target.host && target.port == Some(port) {
                    Some(4_000 + pat.len() as i64)
                } else {
                    None
                }
            }
            PatternKind::ExactHost { host } => {
                if host == target.host {
                    Some(3_000 + pat.len() as i64)
                } else {
                    None
                }
            }
            PatternKind::WildcardSubdomain { suffix } => {
                if !target.host.starts_with('[')
                    && target.host.len() > suffix.len() + 1
                    && target.host.ends_with(suffix)
                    && target.host.as_bytes()[target.host.len() - suffix.len() - 1] == b'.'
                {
                    Some(2_000 + suffix.len() as i64)
                } else {
                    None
                }
            }
        };
        if let Some(s) = score {
            if s > best_score {
                best_score = s;
                best_rule = Some(rule);
            }
        }
    }

    if let Some(rule) = best_rule {
        let timeout_ms = rule.timeout_ms.clamp(MIN_HOST_TIMEOUT_MS, MAX_HOST_TIMEOUT_MS);
        let total_budget_ms = rule
            .total_budget_ms
            .map(|b| b.clamp(timeout_ms, MAX_HOST_BUDGET_MS));
        return ResolvedHostTimeout {
            host: target.display_host,
            port: target.port,
            timeout_ms,
            total_budget_ms,
            matched_rule_pattern: Some(rule.pattern.trim().to_ascii_lowercase()),
        };
    }

    ResolvedHostTimeout {
        host: target.display_host,
        port: target.port,
        timeout_ms: safe_fallback,
        total_budget_ms: None,
        matched_rule_pattern: None,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostLatencySnapshotDto {
    pub host_key: String,
    pub requests: u64,
    pub timeouts: u64,
    pub avg_latency_ms: u64,
    pub p95_latency_ms: u64,
    pub last_applied_timeout_ms: u64,
    pub last_rule_pattern: Option<String>,
    pub last_seen_at: String,
}

#[derive(Debug, Clone)]
struct HostTelemetryRecord {
    host_key: String,
    requests: u64,
    timeouts: u64,
    samples: VecDeque<u64>,
    last_applied_timeout_ms: u64,
    last_rule_pattern: Option<String>,
    last_seen_at_ms: u64,
}

pub struct HostTimeoutTracker {
    records: Mutex<HashMap<String, HostTelemetryRecord>>,
}

impl Default for HostTimeoutTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl HostTimeoutTracker {
    pub fn new() -> Self {
        Self {
            records: Mutex::new(HashMap::new()),
        }
    }

    pub fn record(
        &self,
        url_or_host: &str,
        latency_ms: u64,
        timed_out: bool,
        applied_timeout_ms: u64,
        rule_pattern: Option<&str>,
    ) {
        let Some(parsed) = extract_host_and_port(url_or_host) else {
            return;
        };
        let key = parsed.display_host;
        let now = now_unix_ms();

        let mut guard = self.records.lock().unwrap_or_else(|e| e.into_inner());
        if !guard.contains_key(&key) && guard.len() >= MAX_TRACKED_HOSTS {
            if let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, rec)| rec.last_seen_at_ms)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest_key);
            }
        }

        let rec = guard
            .entry(key.clone())
            .or_insert_with(|| HostTelemetryRecord {
                host_key: key,
                requests: 0,
                timeouts: 0,
                samples: VecDeque::with_capacity(MAX_LATENCY_SAMPLES),
                last_applied_timeout_ms: applied_timeout_ms,
                last_rule_pattern: rule_pattern.map(String::from),
                last_seen_at_ms: now,
            });

        rec.requests = rec.requests.saturating_add(1);
        if timed_out {
            rec.timeouts = rec.timeouts.saturating_add(1);
        }
        rec.samples.push_back(latency_ms);
        if rec.samples.len() > MAX_LATENCY_SAMPLES {
            rec.samples.pop_front();
        }
        rec.last_applied_timeout_ms = applied_timeout_ms;
        rec.last_rule_pattern = rule_pattern.map(String::from);
        rec.last_seen_at_ms = now;
    }

    pub fn list_snapshots(&self) -> Vec<HostLatencySnapshotDto> {
        let guard = self.records.lock().unwrap_or_else(|e| e.into_inner());
        let mut out: Vec<HostLatencySnapshotDto> = guard
            .values()
            .map(|rec| {
                let mut sorted: Vec<u64> = rec.samples.iter().copied().collect();
                sorted.sort_unstable();
                let avg = if sorted.is_empty() {
                    0
                } else {
                    sorted.iter().sum::<u64>() / (sorted.len() as u64)
                };
                let p95 = if sorted.is_empty() {
                    0
                } else {
                    let idx = ((sorted.len() as f64) * 0.95).floor() as usize;
                    sorted[idx.min(sorted.len() - 1)]
                };
                HostLatencySnapshotDto {
                    host_key: rec.host_key.clone(),
                    requests: rec.requests,
                    timeouts: rec.timeouts,
                    avg_latency_ms: avg,
                    p95_latency_ms: p95,
                    last_applied_timeout_ms: rec.last_applied_timeout_ms,
                    last_rule_pattern: rec.last_rule_pattern.clone(),
                    last_seen_at: crate::system_health::format_unix_ms_iso_utc(rec.last_seen_at_ms),
                }
            })
            .collect();
        out.sort_by(|a, b| {
            b.timeouts
                .cmp(&a.timeouts)
                .then_with(|| b.p95_latency_ms.cmp(&a.p95_latency_ms))
        });
        out
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.records.lock() {
            guard.clear();
        }
    }
}

/* -------------------------------------------------------------------------- */
/*  Native Rust Per-Service RequestPacer (Lock-Safe Async + RAII Semaphore)   */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServicePaceProfile {
    pub min_interval_ms: u64,
    pub max_concurrent: usize,
    pub burst_capacity: u32,
    pub refill_per_sec: f64,
}

impl ServicePaceProfile {
    pub fn normalized(self) -> Self {
        Self {
            min_interval_ms: self.min_interval_ms.min(30_000),
            max_concurrent: self.max_concurrent.clamp(1, 32),
            burst_capacity: self.burst_capacity.clamp(1, 64),
            refill_per_sec: if self.refill_per_sec.is_finite() && self.refill_per_sec > 0.0 {
                self.refill_per_sec.clamp(0.1, 100.0)
            } else {
                1.0
            },
        }
    }
}

pub fn default_profile_for_bucket(bucket_key: &str) -> ServicePaceProfile {
    match bucket_key {
        "google" => ServicePaceProfile {
            min_interval_ms: 180,
            max_concurrent: 3,
            burst_capacity: 4,
            refill_per_sec: 4.0,
        },
        "bing" => ServicePaceProfile {
            min_interval_ms: 220,
            max_concurrent: 3,
            burst_capacity: 4,
            refill_per_sec: 3.5,
        },
        "deepl" => ServicePaceProfile {
            min_interval_ms: 450,
            max_concurrent: 2,
            burst_capacity: 2,
            refill_per_sec: 1.8,
        },
        "mymemory" => ServicePaceProfile {
            min_interval_ms: 280,
            max_concurrent: 2,
            burst_capacity: 3,
            refill_per_sec: 3.0,
        },
        "libretranslate" => ServicePaceProfile {
            min_interval_ms: 220,
            max_concurrent: 3,
            burst_capacity: 4,
            refill_per_sec: 4.0,
        },
        "google-lens" => ServicePaceProfile {
            min_interval_ms: 400,
            max_concurrent: 2,
            burst_capacity: 2,
            refill_per_sec: 2.0,
        },
        "yandex" => ServicePaceProfile {
            min_interval_ms: 250,
            max_concurrent: 2,
            burst_capacity: 3,
            refill_per_sec: 3.0,
        },
        "baidu" => ServicePaceProfile {
            min_interval_ms: 300,
            max_concurrent: 2,
            burst_capacity: 2,
            refill_per_sec: 2.0,
        },
        "wikimedia" => ServicePaceProfile {
            min_interval_ms: 150,
            max_concurrent: 4,
            burst_capacity: 6,
            refill_per_sec: 5.0,
        },
        "github" => ServicePaceProfile {
            min_interval_ms: 120,
            max_concurrent: 4,
            burst_capacity: 6,
            refill_per_sec: 5.0,
        },
        "ocr-space" => ServicePaceProfile {
            min_interval_ms: 350,
            max_concurrent: 2,
            burst_capacity: 2,
            refill_per_sec: 2.0,
        },
        k if k.starts_with("ai:") || k.starts_with("byok:") || k == "byok" => ServicePaceProfile {
            min_interval_ms: 80,
            max_concurrent: 6,
            burst_capacity: 8,
            refill_per_sec: 10.0,
        },
        _ => ServicePaceProfile {
            min_interval_ms: 120,
            max_concurrent: 4,
            burst_capacity: 5,
            refill_per_sec: 6.0,
        },
    }
}

/// Resolves a logical pacing bucket key from a circuitKey or URL hostname
/// matching `src/lib/resilience/requestPacer.ts::resolvePaceBucketKey`.
pub fn resolve_pace_bucket_key(hint: Option<&str>, url: Option<&str>) -> String {
    let lower_hint = hint.unwrap_or("").trim().to_ascii_lowercase();
    if !lower_hint.is_empty() {
        if lower_hint == "native:1"
            || lower_hint == "native:10"
            || lower_hint.contains("google-free")
            || lower_hint == "google"
        {
            return "google".to_string();
        }
        if lower_hint == "native:5" || lower_hint.contains("bing") {
            return "bing".to_string();
        }
        if lower_hint == "native:31" || lower_hint.contains("deepl") {
            return "deepl".to_string();
        }
        if lower_hint == "native:32" || lower_hint.contains("mymemory") {
            return "mymemory".to_string();
        }
        if lower_hint == "native:33" || lower_hint.contains("libretranslate") {
            return "libretranslate".to_string();
        }
        if lower_hint.contains("lens") {
            return "google-lens".to_string();
        }
        if lower_hint == "native:11" || lower_hint.contains("yandex") {
            return "yandex".to_string();
        }
        if lower_hint == "native:28" || lower_hint.contains("baidu") {
            return "baidu".to_string();
        }
        if lower_hint == "native:14" || lower_hint.contains("wikipedia") {
            return "wikipedia".to_string();
        }
        if lower_hint == "native:30"
            || lower_hint.contains("papago")
            || lower_hint.contains("naver")
        {
            return "papago".to_string();
        }
        if lower_hint == "native:22" || lower_hint.contains("reverso") {
            return "reverso".to_string();
        }
        if lower_hint == "native:12" || lower_hint.contains("promt") {
            return "promt".to_string();
        }
        if lower_hint.contains("wikimedia") {
            return "wikimedia".to_string();
        }
        if lower_hint.starts_with("ai:") || lower_hint.starts_with("byok:") {
            return lower_hint;
        }
        return lower_hint;
    }

    if let Some(raw_url) = url {
        if let Ok(parsed) = reqwest::Url::parse(raw_url) {
            if let Some(host) = parsed.host_str() {
                let h = host.to_ascii_lowercase();
                if h.contains("lensfrontend") || h.contains("lens.google") {
                    return "google-lens".to_string();
                }
                if h.contains("translate.google") || h.contains("clients5.google") {
                    return "google".to_string();
                }
                if h.contains("bing.com")
                    || h.contains("microsofttranslator.com")
                    || h.contains("edge.microsoft.com")
                {
                    return "bing".to_string();
                }
                if h.contains("deepl.com") {
                    return "deepl".to_string();
                }
                if h.contains("mymemory.translated.net") {
                    return "mymemory".to_string();
                }
                if h.contains("libretranslate.")
                    || h.contains("translate.fedilab.app")
                    || h.contains("lt.vern.cc")
                    || h.contains("translate.terraprint.co")
                {
                    return "libretranslate".to_string();
                }
                if h.contains("yandex.") {
                    return "yandex".to_string();
                }
                if h.contains("baidu.com") {
                    return "baidu".to_string();
                }
                if h.contains("wikimedia.org") {
                    return "wikimedia".to_string();
                }
                if h.contains("github.com") || h.contains("githubusercontent.com") {
                    return "github".to_string();
                }
                if h.contains("ocr.space") {
                    return "ocr-space".to_string();
                }
                return format!("host:{h}");
            }
        }
    }

    "default".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestPacerSnapshotDto {
    pub service_key: String,
    pub min_interval_ms: u64,
    pub max_concurrent: usize,
    pub in_flight: usize,
    pub queued: usize,
    pub total_requests: u64,
    pub total_throttled: u64,
    pub total_wait_ms: u64,
    pub cooldown_until: Option<u64>,
    pub last_dispatch_at: Option<u64>,
}

struct TokenBucketSchedule {
    profile: ServicePaceProfile,
    tokens: f64,
    last_refill_ms: u64,
    last_dispatch_ms: Option<u64>,
    next_dispatch_ms: u64,
    cooldown_until_ms: u64,
    total_requests: u64,
    total_throttled: u64,
    total_wait_ms: u64,
}

struct BucketEntry {
    semaphore: Arc<Semaphore>,
    queued: AtomicUsize,
    scheduler: Mutex<TokenBucketSchedule>,
}

struct QueuedGuard<'a>(&'a AtomicUsize);

impl<'a> QueuedGuard<'a> {
    fn new(counter: &'a AtomicUsize) -> Self {
        counter.fetch_add(1, Ordering::Relaxed);
        Self(counter)
    }
}

impl Drop for QueuedGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

/// RAII lease acquired from `RequestPacer`. Dropping this lease automatically
/// releases the concurrency permit back to the bucket semaphore.
pub struct PacerLease {
    _permit: OwnedSemaphorePermit,
    pub service_key: String,
    pub waited_ms: u64,
    pub throttled: bool,
}

pub struct RequestPacer {
    buckets: Mutex<HashMap<String, Arc<BucketEntry>>>,
    custom_profiles: Mutex<HashMap<String, ServicePaceProfile>>,
}

impl Default for RequestPacer {
    fn default() -> Self {
        Self::new()
    }
}

impl RequestPacer {
    pub fn new() -> Self {
        Self {
            buckets: Mutex::new(HashMap::new()),
            custom_profiles: Mutex::new(HashMap::new()),
        }
    }

    pub fn set_profile(&self, service_key: &str, profile: ServicePaceProfile) {
        let key = resolve_pace_bucket_key(Some(service_key), None);
        let norm = profile.normalized();
        if let Ok(mut profiles) = self.custom_profiles.lock() {
            profiles.insert(key.clone(), norm);
        }
        // Replace existing bucket so semaphore capacity & profile stay in sync
        if let Ok(mut buckets) = self.buckets.lock() {
            buckets.remove(&key);
        }
    }

    pub fn get_profile(&self, service_key: &str) -> ServicePaceProfile {
        let key = resolve_pace_bucket_key(Some(service_key), None);
        if let Ok(profiles) = self.custom_profiles.lock() {
            if let Some(p) = profiles.get(&key) {
                return *p;
            }
        }
        default_profile_for_bucket(&key)
    }

    fn get_or_create_bucket(&self, key: &str, now_ms: u64) -> Arc<BucketEntry> {
        let mut buckets = self.buckets.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = buckets.get(key) {
            return Arc::clone(existing);
        }
        let profile = self.get_profile(key);
        let entry = Arc::new(BucketEntry {
            semaphore: Arc::new(Semaphore::new(profile.max_concurrent)),
            queued: AtomicUsize::new(0),
            scheduler: Mutex::new(TokenBucketSchedule {
                profile,
                tokens: profile.burst_capacity as f64,
                last_refill_ms: now_ms,
                last_dispatch_ms: None,
                next_dispatch_ms: 0,
                cooldown_until_ms: 0,
                total_requests: 0,
                total_throttled: 0,
                total_wait_ms: 0,
            }),
        });
        buckets.insert(key.to_string(), Arc::clone(&entry));
        entry
    }

    /// Applies a dynamic server-driven cooldown penalty (e.g. HTTP 429 / Retry-After)
    /// so sibling callers targeting the same service wait cleanly before dispatching.
    pub fn penalize(&self, service_key: &str, delay_ms: u64) {
        if delay_ms == 0 {
            return;
        }
        let key = resolve_pace_bucket_key(Some(service_key), None);
        let now_ms = now_unix_ms();
        let capped = delay_ms.min(120_000);
        let entry = self.get_or_create_bucket(&key, now_ms);
        let mut sched = entry.scheduler.lock().unwrap_or_else(|e| e.into_inner());
        sched.cooldown_until_ms = sched.cooldown_until_ms.max(now_ms.saturating_add(capped));
        sched.tokens = 0.0;
        sched.last_refill_ms = now_ms;
    }

    /// Acquires a paced execution lease for `service_key`.
    /// Never holds any `std::sync::MutexGuard` across `.await`.
    pub async fn acquire(&self, service_key: &str) -> PacerLease {
        let key = resolve_pace_bucket_key(Some(service_key), None);
        let entry = self.get_or_create_bucket(&key, now_unix_ms());
        let acquire_started = Instant::now();

        // 1. Concurrency gate (non-blocking fast path, then async semaphore await)
        let (permit, concurrency_waited) = match Arc::clone(&entry.semaphore).try_acquire_owned() {
            Ok(p) => (p, false),
            Err(_) => {
                let _queued_guard = QueuedGuard::new(&entry.queued);
                // Semaphore is never closed while BucketEntry lives
                let p = Arc::clone(&entry.semaphore)
                    .acquire_owned()
                    .await
                    .expect("RequestPacer semaphore closed unexpectedly");
                (p, true)
            }
        };

        // 2. Reserve exact dispatch slot under short synchronous lock (dropped before sleep)
        let (wait_ms, throttled) = {
            let mut sched = entry.scheduler.lock().unwrap_or_else(|e| e.into_inner());
            let now_ms = now_unix_ms();

            // Guard against backward clock jumps (NTP adjustments)
            if now_ms < sched.last_refill_ms {
                sched.last_refill_ms = now_ms;
            }
            if sched.next_dispatch_ms > now_ms.saturating_add(120_000) {
                sched.next_dispatch_ms = now_ms;
            }
            if sched.cooldown_until_ms > now_ms.saturating_add(120_000) {
                sched.cooldown_until_ms = now_ms;
            }

            // Refill token bucket up to current time
            if now_ms > sched.last_refill_ms {
                let elapsed_sec = ((now_ms - sched.last_refill_ms) as f64) / 1000.0;
                let gained = elapsed_sec * sched.profile.refill_per_sec;
                sched.tokens = (sched.tokens + gained).min(sched.profile.burst_capacity as f64);
                sched.last_refill_ms = now_ms;
            }

            // Compute earliest permissible dispatch timestamp
            let mut earliest_ms = now_ms
                .max(sched.cooldown_until_ms)
                .max(sched.next_dispatch_ms);

            // Check token availability at `earliest_ms`
            let projected_tokens = if earliest_ms > sched.last_refill_ms {
                let extra_sec = ((earliest_ms - sched.last_refill_ms) as f64) / 1000.0;
                (sched.tokens + extra_sec * sched.profile.refill_per_sec)
                    .min(sched.profile.burst_capacity as f64)
            } else {
                sched.tokens
            };

            if projected_tokens < 1.0 {
                let deficit = 1.0 - projected_tokens;
                let token_wait = ((deficit / sched.profile.refill_per_sec) * 1000.0).ceil() as u64;
                earliest_ms = earliest_ms.saturating_add(token_wait.max(1));
                sched.tokens = 0.0;
            } else {
                sched.tokens = (projected_tokens - 1.0).max(0.0);
            }

            sched.last_refill_ms = earliest_ms;
            sched.last_dispatch_ms = Some(earliest_ms);
            sched.next_dispatch_ms = earliest_ms.saturating_add(sched.profile.min_interval_ms);

            let wait_ms = earliest_ms.saturating_sub(now_ms);
            let throttled = concurrency_waited || wait_ms > 0;
            sched.total_requests = sched.total_requests.saturating_add(1);
            if throttled {
                sched.total_throttled = sched.total_throttled.saturating_add(1);
                let concurrency_elapsed = acquire_started.elapsed().as_millis() as u64;
                let recorded_wait = wait_ms.saturating_add(concurrency_elapsed).max(1);
                sched.total_wait_ms = sched.total_wait_ms.saturating_add(recorded_wait);
            }

            (wait_ms, throttled)
        };

        // 3. Sleep asynchronously outside all locks if slot is in the future
        if wait_ms > 0 {
            let _queued_guard = QueuedGuard::new(&entry.queued);
            tokio::time::sleep(Duration::from_millis(wait_ms)).await;
        }

        let total_waited = if throttled {
            (acquire_started.elapsed().as_millis() as u64).max(wait_ms).max(1)
        } else {
            0
        };

        PacerLease {
            _permit: permit,
            service_key: key,
            waited_ms: total_waited,
            throttled,
        }
    }

    pub fn list_snapshots(&self) -> Vec<RequestPacerSnapshotDto> {
        let now_ms = now_unix_ms();
        let entries: Vec<(String, Arc<BucketEntry>)> = {
            let guard = self.buckets.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .iter()
                .map(|(k, v)| (k.clone(), Arc::clone(v)))
                .collect()
        };

        let mut out: Vec<RequestPacerSnapshotDto> = entries
            .into_iter()
            .map(|(key, entry)| {
                let sched = entry.scheduler.lock().unwrap_or_else(|e| e.into_inner());
                let in_flight = sched
                    .profile
                    .max_concurrent
                    .saturating_sub(entry.semaphore.available_permits());
                RequestPacerSnapshotDto {
                    service_key: key,
                    min_interval_ms: sched.profile.min_interval_ms,
                    max_concurrent: sched.profile.max_concurrent,
                    in_flight,
                    queued: entry.queued.load(Ordering::Relaxed),
                    total_requests: sched.total_requests,
                    total_throttled: sched.total_throttled,
                    total_wait_ms: sched.total_wait_ms,
                    cooldown_until: if sched.cooldown_until_ms > now_ms {
                        Some(sched.cooldown_until_ms)
                    } else {
                        None
                    },
                    last_dispatch_at: sched.last_dispatch_ms,
                }
            })
            .collect();
        out.sort_by(|a, b| b.total_requests.cmp(&a.total_requests));
        out
    }

    pub fn reset(&self, service_key: Option<&str>) {
        if let Ok(mut buckets) = self.buckets.lock() {
            match service_key.map(str::trim).filter(|s| !s.is_empty()) {
                Some(k) => {
                    let resolved = resolve_pace_bucket_key(Some(k), None);
                    buckets.remove(&normalize_bucket_key(k));
                    buckets.remove(&resolved);
                }
                None => buckets.clear(),
            }
        }
    }
}

fn normalize_bucket_key(raw: &str) -> String {
    let k = raw.trim().to_ascii_lowercase();
    if k.is_empty() {
        "default".to_string()
    } else {
        k
    }
}

/* -------------------------------------------------------------------------- */
/*  Core Native Rust Resilient HTTP Execution Engine                          */
/* -------------------------------------------------------------------------- */

/// Executes an HTTP request through the full desktop resilience pipeline:
/// 1. Per-host timeout resolution (`HostTimeouts` rules > fallback timeout)
/// 2. Per-provider circuit breaker gate (fails fast & increments `circuit_rejected_count`)
/// 3. Per-service `RequestPacer` (concurrency + min-interval + token bucket + 429 cooldown;
///    increments `pacer_throttled_count` whenever a request is paced)
/// 4. Per-attempt timeout & total budget fencing
/// 5. RFC 9110 `Retry-After` (delta-seconds + HTTP-date) & RateLimit header parsing
/// 6. Exponential backoff with Equal / Full / Decorrelated jitter
/// 7. Live metrics & circuit state updates inside `SystemHealthManager`
pub async fn execute_resilient_request(
    client: &reqwest::Client,
    builder: reqwest::RequestBuilder,
    resilience: &ResilienceContext,
    circuit_key: &str,
    pacer_hint: Option<&str>,
) -> Result<ResilientResponse, ResilientHttpError> {
    let policy = resilience.policy.clone().normalized();
    let health = &resilience.health;

    let base_req = builder
        .build()
        .map_err(|e| ResilientHttpError::RequestBuild(e.to_string()))?;
    let url_str = base_req.url().as_str().to_string();

    let resolved_timeout =
        resolve_timeout_for_url(&url_str, &policy.host_timeouts, policy.timeout_ms);
    let effective_timeout_ms = resolved_timeout.timeout_ms;
    let matched_host_rule = resolved_timeout.matched_rule_pattern.clone();

    let pacer_key = resolve_pace_bucket_key(
        pacer_hint.or_else(|| {
            if circuit_key.is_empty() {
                None
            } else {
                Some(circuit_key)
            }
        }),
        Some(&url_str),
    );

    let total_budget_ms = resolved_timeout
        .total_budget_ms
        .unwrap_or_else(|| {
            effective_timeout_ms
                .saturating_mul((policy.max_retries as u64).saturating_add(1))
                .saturating_add(policy.max_backoff_ms.saturating_mul(policy.max_retries as u64))
        })
        .max(effective_timeout_ms);

    let started = Instant::now();
    health.record_request_start();

    // 1. Circuit breaker gate
    if policy.circuit_breaker_enabled && !circuit_key.is_empty() {
        let gate = health.can_request_circuit(circuit_key);
        if !gate.allowed {
            health.record_circuit_rejected();
            let wait_label = gate
                .retry_after_ms
                .filter(|&ms| ms > 0)
                .map(|ms| {
                    let sec = ((ms as f64) / 1000.0).ceil().max(1.0) as u64;
                    format!(" Aguarde ~{sec}s ou resete o circuito.")
                })
                .unwrap_or_default();
            return Err(ResilientHttpError::CircuitOpen {
                message: format!(
                    "Service temporarily paused (circuit breaker {}).{wait_label}",
                    gate.state
                ),
                state: gate.state,
                retry_after_ms: gate.retry_after_ms,
            });
        }
    }

    let mut attempt: u32 = 0;
    let mut prev_delay_ms = policy.base_backoff_ms;
    let mut retry_after_honored = false;
    let mut total_pacer_wait_ms: u64 = 0;
    let mut retry_delays_ms: Vec<u64> = Vec::new();
    let mut fallback_req_once = Some(base_req);

    loop {
        attempt = attempt.saturating_add(1);

        // Clone request for this attempt (fallback to taking base_req once for non-cloneable bodies)
        let (mut attempt_req, can_retry_request) = if let Some(ref template) = fallback_req_once {
            match template.try_clone() {
                Some(cloned) => (cloned, true),
                None => (
                    fallback_req_once
                        .take()
                        .expect("template verified Some"),
                    false,
                ),
            }
        } else {
            return Err(ResilientHttpError::RequestBuild(
                "Request body is not cloneable for retry.".to_string(),
            ));
        };

        // 2. Acquire RequestPacer slot (increments pacer_throttled_count when delayed)
        let lease = health.pacer().acquire(&pacer_key).await;
        if lease.throttled {
            total_pacer_wait_ms = total_pacer_wait_ms.saturating_add(lease.waited_ms);
            health.record_pacer_throttled();
        }

        let attempt_started = Instant::now();
        let elapsed_ms = started.elapsed().as_millis() as u64;
        let remaining_budget = total_budget_ms.saturating_sub(elapsed_ms);
        let attempt_timeout_ms = effective_timeout_ms.min(remaining_budget).max(1_000);
        *attempt_req.timeout_mut() = Some(Duration::from_millis(attempt_timeout_ms));

        // 3. Execute HTTP attempt while holding concurrency lease, then release lease immediately
        let send_outcome = client.execute(attempt_req).await;

        match send_outcome {
            Ok(resp) => {
                let status = resp.status().as_u16();
                let final_url = resp.url().as_str().to_string();
                let headers = resp.headers().clone();

                // Happy path: 2xx
                if (200..300).contains(&status) {
                    let body_res = resp.bytes().await;
                    drop(lease);

                    match body_res {
                        Ok(bytes) => {
                            let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                            if !resolved_timeout.host.is_empty() {
                                health.host_tracker().record(
                                    &resolved_timeout.host,
                                    attempt_latency,
                                    false,
                                    attempt_timeout_ms,
                                    matched_host_rule.as_deref(),
                                );
                            }
                            if policy.circuit_breaker_enabled && !circuit_key.is_empty() {
                                health.record_circuit_success(circuit_key, status);
                            }
                            if attempt > 1 {
                                health.record_retried_request(true);
                            }
                            return Ok(ResilientResponse {
                                status,
                                final_url,
                                headers,
                                bytes: bytes.to_vec(),
                                attempts: attempt,
                                total_elapsed_ms: started.elapsed().as_millis() as u64,
                                retry_after_honored,
                                retry_delays_ms,
                                applied_timeout_ms: effective_timeout_ms,
                                matched_host_rule,
                                pacer_wait_ms: total_pacer_wait_ms,
                            });
                        }
                        Err(body_err) => {
                            let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                            let timed_out = body_err.is_timeout();
                            if !resolved_timeout.host.is_empty() {
                                health.host_tracker().record(
                                    &resolved_timeout.host,
                                    attempt_latency,
                                    timed_out,
                                    attempt_timeout_ms,
                                    matched_host_rule.as_deref(),
                                );
                            }
                            let retryable = can_retry_request && is_retryable_reqwest_error(&body_err);
                            if retryable && attempt <= policy.max_retries {
                                let computed = compute_backoff_delay_ms(
                                    attempt,
                                    prev_delay_ms,
                                    None,
                                    &policy,
                                    next_jitter_unit(),
                                );
                                let budget_left = total_budget_ms
                                    .saturating_sub(started.elapsed().as_millis() as u64);
                                if computed.delay_ms.saturating_add(500) <= budget_left {
                                    prev_delay_ms = computed.delay_ms;
                                    retry_delays_ms.push(computed.delay_ms);
                                    health.record_retry_attempt(false);
                                    tokio::time::sleep(Duration::from_millis(computed.delay_ms))
                                        .await;
                                    continue;
                                }
                            }
                            let msg = format_network_error(
                                &body_err,
                                attempt_timeout_ms,
                                &resolved_timeout.host,
                                matched_host_rule.as_deref(),
                            );
                            if policy.circuit_breaker_enabled && !circuit_key.is_empty() && retryable {
                                health.record_circuit_failure(
                                    circuit_key,
                                    msg.clone(),
                                    None,
                                    None,
                                    policy.circuit_failure_threshold,
                                    policy.circuit_cooldown_ms,
                                );
                            }
                            if attempt > 1 {
                                health.record_retried_request(false);
                            }
                            health.record_exhausted_failure();
                            return Err(ResilientHttpError::Network {
                                message: msg,
                                timed_out,
                                retryable,
                                attempts: attempt,
                            });
                        }
                    }
                }

                // Non-2xx status
                let retry_after_ms = extract_retry_after_ms(&headers, now_unix_ms());
                let retryable_status = is_retryable_http_status(status);

                // Propagate server-mandated Retry-After cooldown to RequestPacer
                if (status == 429 || status == 503) && retry_after_ms.unwrap_or(0) > 0 {
                    health
                        .pacer()
                        .penalize(&pacer_key, retry_after_ms.unwrap_or(0));
                }

                // Non-retryable HTTP status (e.g. 400, 401, 403, 404, 422): read body and return directly
                if !retryable_status {
                    let bytes = resp.bytes().await.unwrap_or_default().to_vec();
                    drop(lease);
                    let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                    if !resolved_timeout.host.is_empty() {
                        health.host_tracker().record(
                            &resolved_timeout.host,
                            attempt_latency,
                            false,
                            attempt_timeout_ms,
                            matched_host_rule.as_deref(),
                        );
                    }
                    return Ok(ResilientResponse {
                        status,
                        final_url,
                        headers,
                        bytes,
                        attempts: attempt,
                        total_elapsed_ms: started.elapsed().as_millis() as u64,
                        retry_after_honored,
                        retry_delays_ms,
                        applied_timeout_ms: effective_timeout_ms,
                        matched_host_rule,
                        pacer_wait_ms: total_pacer_wait_ms,
                    });
                }

                // Fail fast if server requested Retry-After longer than inline wait cap
                if policy.respect_retry_after {
                    if let Some(ra_ms) = retry_after_ms {
                        if ra_ms > policy.max_retry_after_ms {
                            let body_text = resp.text().await.unwrap_or_default();
                            drop(lease);
                            let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                            if !resolved_timeout.host.is_empty() {
                                health.host_tracker().record(
                                    &resolved_timeout.host,
                                    attempt_latency,
                                    false,
                                    attempt_timeout_ms,
                                    matched_host_rule.as_deref(),
                                );
                            }
                            let wait_sec = ((ra_ms as f64) / 1000.0).ceil().max(1.0) as u64;
                            if policy.circuit_breaker_enabled && !circuit_key.is_empty() {
                                health.record_circuit_failure(
                                    circuit_key,
                                    format!("HTTP {status} (Retry-After {wait_sec}s)"),
                                    Some(status),
                                    Some(ra_ms),
                                    policy.circuit_failure_threshold,
                                    policy.circuit_cooldown_ms,
                                );
                            }
                            if attempt > 1 {
                                health.record_retried_request(false);
                            }
                            health.record_exhausted_failure();
                            return Err(ResilientHttpError::RetryAfterExceeded {
                                status,
                                retry_after_ms: ra_ms,
                                message: format!(
                                    "Rate limit reached ({status}). Provider requested waiting {wait_sec}s (Retry-After)."
                                ),
                                body_text,
                                attempts: attempt,
                            });
                        }
                    }
                }

                // Retryable HTTP status & retries remaining within budget
                if can_retry_request && attempt <= policy.max_retries {
                    let computed = compute_backoff_delay_ms(
                        attempt,
                        prev_delay_ms,
                        retry_after_ms,
                        &policy,
                        next_jitter_unit(),
                    );
                    let budget_left =
                        total_budget_ms.saturating_sub(started.elapsed().as_millis() as u64);
                    if computed.delay_ms.saturating_add(500) <= budget_left {
                        // Drop response & concurrency lease BEFORE sleeping
                        drop(resp);
                        drop(lease);
                        let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                        if !resolved_timeout.host.is_empty() {
                            health.host_tracker().record(
                                &resolved_timeout.host,
                                attempt_latency,
                                false,
                                attempt_timeout_ms,
                                matched_host_rule.as_deref(),
                            );
                        }
                        prev_delay_ms = computed.delay_ms;
                        retry_delays_ms.push(computed.delay_ms);
                        let used_ra = computed.source == BackoffSource::RetryAfter;
                        if used_ra {
                            retry_after_honored = true;
                        }
                        health.record_retry_attempt(used_ra);
                        if computed.delay_ms > 0 {
                            tokio::time::sleep(Duration::from_millis(computed.delay_ms)).await;
                        }
                        continue;
                    }
                }

                // Retries exhausted on retryable HTTP status: return final response so caller formats exact provider error
                let bytes = resp.bytes().await.unwrap_or_default().to_vec();
                drop(lease);
                let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                if !resolved_timeout.host.is_empty() {
                    health.host_tracker().record(
                        &resolved_timeout.host,
                        attempt_latency,
                        false,
                        attempt_timeout_ms,
                        matched_host_rule.as_deref(),
                    );
                }
                if policy.circuit_breaker_enabled && !circuit_key.is_empty() {
                    health.record_circuit_failure(
                        circuit_key,
                        format!("HTTP {status}"),
                        Some(status),
                        retry_after_ms,
                        policy.circuit_failure_threshold,
                        policy.circuit_cooldown_ms,
                    );
                }
                if attempt > 1 {
                    health.record_retried_request(false);
                }
                health.record_exhausted_failure();
                return Ok(ResilientResponse {
                    status,
                    final_url,
                    headers,
                    bytes,
                    attempts: attempt,
                    total_elapsed_ms: started.elapsed().as_millis() as u64,
                    retry_after_honored,
                    retry_delays_ms,
                    applied_timeout_ms: effective_timeout_ms,
                    matched_host_rule,
                    pacer_wait_ms: total_pacer_wait_ms,
                });
            }
            Err(err) => {
                drop(lease);
                let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                let timed_out = err.is_timeout();
                if !resolved_timeout.host.is_empty() {
                    health.host_tracker().record(
                        &resolved_timeout.host,
                        attempt_latency,
                        timed_out,
                        attempt_timeout_ms,
                        matched_host_rule.as_deref(),
                    );
                }

                let retryable = can_retry_request && is_retryable_reqwest_error(&err);
                if retryable && attempt <= policy.max_retries {
                    let computed = compute_backoff_delay_ms(
                        attempt,
                        prev_delay_ms,
                        None,
                        &policy,
                        next_jitter_unit(),
                    );
                    let budget_left =
                        total_budget_ms.saturating_sub(started.elapsed().as_millis() as u64);
                    if computed.delay_ms.saturating_add(500) <= budget_left {
                        prev_delay_ms = computed.delay_ms;
                        retry_delays_ms.push(computed.delay_ms);
                        health.record_retry_attempt(false);
                        if computed.delay_ms > 0 {
                            tokio::time::sleep(Duration::from_millis(computed.delay_ms)).await;
                        }
                        continue;
                    }
                }

                let msg = format_network_error(
                    &err,
                    attempt_timeout_ms,
                    &resolved_timeout.host,
                    matched_host_rule.as_deref(),
                );
                if policy.circuit_breaker_enabled && !circuit_key.is_empty() && retryable {
                    health.record_circuit_failure(
                        circuit_key,
                        msg.clone(),
                        None,
                        None,
                        policy.circuit_failure_threshold,
                        policy.circuit_cooldown_ms,
                    );
                }
                if attempt > 1 {
                    health.record_retried_request(false);
                }
                health.record_exhausted_failure();
                return Err(ResilientHttpError::Network {
                    message: msg,
                    timed_out,
                    retryable,
                    attempts: attempt,
                });
            }
        }
    }
}

/// Streaming variant of `execute_resilient_request` for chunked downloads (such as release
/// installers). Retries transient connect/5xx/429 responses using the circuit breaker,
/// `RequestPacer`, `Retry-After`, and jittered exponential backoff, honors cooperative
/// cancellation via `CancelToken` across pacer waits, in-flight handshakes, and backoff sleeps,
/// and hands the live `reqwest::Response` stream back to the caller once response headers arrive.
pub async fn execute_resilient_stream(
    client: &reqwest::Client,
    builder: reqwest::RequestBuilder,
    resilience: &ResilienceContext,
    circuit_key: &str,
    pacer_hint: Option<&str>,
    stream_timeout_ms: Option<u64>,
    cancel: Option<&CancelToken>,
) -> Result<ResilientStreamResponse, ResilientHttpError> {
    if cancel.is_some_and(CancelToken::is_cancelled) {
        return Err(ResilientHttpError::Cancelled { attempts: 0 });
    }

    let policy = resilience.policy.clone().normalized();
    let health = &resilience.health;

    let base_req = builder
        .build()
        .map_err(|e| ResilientHttpError::RequestBuild(e.to_string()))?;
    let url_str = base_req.url().as_str().to_string();

    let resolved_timeout =
        resolve_timeout_for_url(&url_str, &policy.host_timeouts, policy.timeout_ms);
    let effective_timeout_ms = match stream_timeout_ms {
        Some(ms) => resolved_timeout.timeout_ms.max(ms).clamp(MIN_HOST_TIMEOUT_MS, MAX_HOST_BUDGET_MS),
        None => resolved_timeout.timeout_ms,
    };
    let matched_host_rule = resolved_timeout.matched_rule_pattern.clone();

    let pacer_key = resolve_pace_bucket_key(
        pacer_hint.or_else(|| {
            if circuit_key.is_empty() {
                None
            } else {
                Some(circuit_key)
            }
        }),
        Some(&url_str),
    );

    let total_budget_ms = resolved_timeout
        .total_budget_ms
        .unwrap_or_else(|| {
            effective_timeout_ms
                .saturating_mul((policy.max_retries as u64).saturating_add(1))
                .saturating_add(policy.max_backoff_ms.saturating_mul(policy.max_retries as u64))
        })
        .max(effective_timeout_ms);

    let started = Instant::now();
    health.record_request_start();

    if policy.circuit_breaker_enabled && !circuit_key.is_empty() {
        let gate = health.can_request_circuit(circuit_key);
        if !gate.allowed {
            health.record_circuit_rejected();
            let wait_label = gate
                .retry_after_ms
                .filter(|&ms| ms > 0)
                .map(|ms| {
                    let sec = ((ms as f64) / 1000.0).ceil().max(1.0) as u64;
                    format!(" Aguarde ~{sec}s ou resete o circuito.")
                })
                .unwrap_or_default();
            return Err(ResilientHttpError::CircuitOpen {
                message: format!(
                    "Service temporarily paused (circuit breaker {}).{wait_label}",
                    gate.state
                ),
                state: gate.state,
                retry_after_ms: gate.retry_after_ms,
            });
        }
    }

    let mut attempt: u32 = 0;
    let mut prev_delay_ms = policy.base_backoff_ms;
    let mut retry_after_honored = false;
    let mut retry_delays_ms: Vec<u64> = Vec::new();
    let mut total_pacer_wait_ms: u64 = 0;
    let mut fallback_req_once = Some(base_req);

    loop {
        if cancel.is_some_and(CancelToken::is_cancelled) {
            return Err(ResilientHttpError::Cancelled { attempts: attempt });
        }

        attempt = attempt.saturating_add(1);

        let (mut attempt_req, can_retry_request) = if let Some(ref template) = fallback_req_once {
            match template.try_clone() {
                Some(cloned) => (cloned, true),
                None => (
                    fallback_req_once
                        .take()
                        .expect("template verified Some"),
                    false,
                ),
            }
        } else {
            return Err(ResilientHttpError::RequestBuild(
                "Request body is not cloneable for retry.".to_string(),
            ));
        };

        let lease = tokio::select! {
            biased;
            _ = wait_for_cancel(cancel) => {
                return Err(ResilientHttpError::Cancelled {
                    attempts: attempt.saturating_sub(1),
                });
            }
            lease = health.pacer().acquire(&pacer_key) => lease,
        };
        if lease.throttled {
            total_pacer_wait_ms = total_pacer_wait_ms.saturating_add(lease.waited_ms);
            health.record_pacer_throttled();
        }

        let attempt_started = Instant::now();
        let elapsed_ms = started.elapsed().as_millis() as u64;
        let remaining_budget = total_budget_ms.saturating_sub(elapsed_ms);
        let attempt_timeout_ms = effective_timeout_ms.min(remaining_budget).max(1_000);
        *attempt_req.timeout_mut() = Some(Duration::from_millis(attempt_timeout_ms));

        let exec_result = tokio::select! {
            biased;
            _ = wait_for_cancel(cancel) => {
                drop(lease);
                return Err(ResilientHttpError::Cancelled { attempts: attempt });
            }
            res = client.execute(attempt_req) => res,
        };

        match exec_result {
            Ok(resp) => {
                let status = resp.status().as_u16();
                let final_url = resp.url().as_str().to_string();
                let headers = resp.headers().clone();

                if (200..300).contains(&status) {
                    let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                    if !resolved_timeout.host.is_empty() {
                        health.host_tracker().record(
                            &resolved_timeout.host,
                            attempt_latency,
                            false,
                            attempt_timeout_ms,
                            matched_host_rule.as_deref(),
                        );
                    }
                    if policy.circuit_breaker_enabled && !circuit_key.is_empty() {
                        health.record_circuit_success(circuit_key, status);
                    }
                    if attempt > 1 {
                        health.record_retried_request(true);
                    }
                    return Ok(ResilientStreamResponse {
                        status,
                        final_url,
                        headers,
                        response: resp,
                        attempts: attempt,
                        retry_after_honored,
                        retry_delays_ms,
                        applied_timeout_ms: effective_timeout_ms,
                        matched_host_rule,
                        pacer_wait_ms: total_pacer_wait_ms,
                        _lease: lease,
                    });
                }

                let retry_after_ms = extract_retry_after_ms(&headers, now_unix_ms());
                let retryable_status = is_retryable_http_status(status);

                if (status == 429 || status == 503) && retry_after_ms.unwrap_or(0) > 0 {
                    health
                        .pacer()
                        .penalize(&pacer_key, retry_after_ms.unwrap_or(0));
                }

                if !retryable_status {
                    let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                    if !resolved_timeout.host.is_empty() {
                        health.host_tracker().record(
                            &resolved_timeout.host,
                            attempt_latency,
                            false,
                            attempt_timeout_ms,
                            matched_host_rule.as_deref(),
                        );
                    }
                    return Ok(ResilientStreamResponse {
                        status,
                        final_url,
                        headers,
                        response: resp,
                        attempts: attempt,
                        retry_after_honored,
                        retry_delays_ms,
                        applied_timeout_ms: effective_timeout_ms,
                        matched_host_rule,
                        pacer_wait_ms: total_pacer_wait_ms,
                        _lease: lease,
                    });
                }

                if policy.respect_retry_after {
                    if let Some(ra_ms) = retry_after_ms {
                        if ra_ms > policy.max_retry_after_ms {
                            let body_text = resp.text().await.unwrap_or_default();
                            drop(lease);
                            let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                            if !resolved_timeout.host.is_empty() {
                                health.host_tracker().record(
                                    &resolved_timeout.host,
                                    attempt_latency,
                                    false,
                                    attempt_timeout_ms,
                                    matched_host_rule.as_deref(),
                                );
                            }
                            let wait_sec = ((ra_ms as f64) / 1000.0).ceil().max(1.0) as u64;
                            if policy.circuit_breaker_enabled && !circuit_key.is_empty() {
                                health.record_circuit_failure(
                                    circuit_key,
                                    format!("HTTP {status} (Retry-After {wait_sec}s)"),
                                    Some(status),
                                    Some(ra_ms),
                                    policy.circuit_failure_threshold,
                                    policy.circuit_cooldown_ms,
                                );
                            }
                            if attempt > 1 {
                                health.record_retried_request(false);
                            }
                            health.record_exhausted_failure();
                            return Err(ResilientHttpError::RetryAfterExceeded {
                                status,
                                retry_after_ms: ra_ms,
                                message: format!(
                                    "Rate limit reached ({status}). Provider requested waiting {wait_sec}s (Retry-After)."
                                ),
                                body_text,
                                attempts: attempt,
                            });
                        }
                    }
                }

                if can_retry_request && attempt <= policy.max_retries {
                    let computed = compute_backoff_delay_ms(
                        attempt,
                        prev_delay_ms,
                        retry_after_ms,
                        &policy,
                        next_jitter_unit(),
                    );
                    let budget_left =
                        total_budget_ms.saturating_sub(started.elapsed().as_millis() as u64);
                    if computed.delay_ms.saturating_add(500) <= budget_left {
                        drop(resp);
                        drop(lease);
                        let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                        if !resolved_timeout.host.is_empty() {
                            health.host_tracker().record(
                                &resolved_timeout.host,
                                attempt_latency,
                                false,
                                attempt_timeout_ms,
                                matched_host_rule.as_deref(),
                            );
                        }
                        prev_delay_ms = computed.delay_ms;
                        retry_delays_ms.push(computed.delay_ms);
                        let used_ra = computed.source == BackoffSource::RetryAfter;
                        if used_ra {
                            retry_after_honored = true;
                        }
                        health.record_retry_attempt(used_ra);
                        if computed.delay_ms > 0 {
                            tokio::select! {
                                biased;
                                _ = wait_for_cancel(cancel) => {
                                    return Err(ResilientHttpError::Cancelled { attempts: attempt });
                                }
                                _ = tokio::time::sleep(Duration::from_millis(computed.delay_ms)) => {}
                            }
                        }
                        continue;
                    }
                }

                let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                if !resolved_timeout.host.is_empty() {
                    health.host_tracker().record(
                        &resolved_timeout.host,
                        attempt_latency,
                        false,
                        attempt_timeout_ms,
                        matched_host_rule.as_deref(),
                    );
                }
                if policy.circuit_breaker_enabled && !circuit_key.is_empty() {
                    health.record_circuit_failure(
                        circuit_key,
                        format!("HTTP {status}"),
                        Some(status),
                        retry_after_ms,
                        policy.circuit_failure_threshold,
                        policy.circuit_cooldown_ms,
                    );
                }
                if attempt > 1 {
                    health.record_retried_request(false);
                }
                health.record_exhausted_failure();
                return Ok(ResilientStreamResponse {
                    status,
                    final_url,
                    headers,
                    response: resp,
                    attempts: attempt,
                    retry_after_honored,
                    retry_delays_ms,
                    applied_timeout_ms: effective_timeout_ms,
                    matched_host_rule,
                    pacer_wait_ms: total_pacer_wait_ms,
                    _lease: lease,
                });
            }
            Err(err) => {
                drop(lease);
                let attempt_latency = attempt_started.elapsed().as_millis().max(1) as u64;
                let timed_out = err.is_timeout();
                if !resolved_timeout.host.is_empty() {
                    health.host_tracker().record(
                        &resolved_timeout.host,
                        attempt_latency,
                        timed_out,
                        attempt_timeout_ms,
                        matched_host_rule.as_deref(),
                    );
                }

                let retryable = can_retry_request && is_retryable_reqwest_error(&err);
                if retryable && attempt <= policy.max_retries {
                    let computed = compute_backoff_delay_ms(
                        attempt,
                        prev_delay_ms,
                        None,
                        &policy,
                        next_jitter_unit(),
                    );
                    let budget_left =
                        total_budget_ms.saturating_sub(started.elapsed().as_millis() as u64);
                    if computed.delay_ms.saturating_add(500) <= budget_left {
                        prev_delay_ms = computed.delay_ms;
                        retry_delays_ms.push(computed.delay_ms);
                        health.record_retry_attempt(false);
                        if computed.delay_ms > 0 {
                            tokio::select! {
                                biased;
                                _ = wait_for_cancel(cancel) => {
                                    return Err(ResilientHttpError::Cancelled { attempts: attempt });
                                }
                                _ = tokio::time::sleep(Duration::from_millis(computed.delay_ms)) => {}
                            }
                        }
                        continue;
                    }
                }

                let msg = format_network_error(
                    &err,
                    attempt_timeout_ms,
                    &resolved_timeout.host,
                    matched_host_rule.as_deref(),
                );
                if policy.circuit_breaker_enabled && !circuit_key.is_empty() && retryable {
                    health.record_circuit_failure(
                        circuit_key,
                        msg.clone(),
                        None,
                        None,
                        policy.circuit_failure_threshold,
                        policy.circuit_cooldown_ms,
                    );
                }
                if attempt > 1 {
                    health.record_retried_request(false);
                }
                health.record_exhausted_failure();
                return Err(ResilientHttpError::Network {
                    message: msg,
                    timed_out,
                    retryable,
                    attempts: attempt,
                });
            }
        }
    }
}

fn format_network_error(
    err: &reqwest::Error,
    timeout_ms: u64,
    host_label: &str,
    matched_rule: Option<&str>,
) -> String {
    if err.is_timeout() {
        let sec = ((timeout_ms as f64) / 1000.0).round().max(1.0) as u64;
        if !host_label.is_empty() {
            if let Some(rule) = matched_rule {
                return format!("Request timed out for {host_label} ({sec}s · rule {rule}).");
            }
            return format!("Request timed out for {host_label} ({sec}s).");
        }
        return format!("Request timed out ({sec}s).");
    }
    format!("Provider connection failed: {err}")
}

/* -------------------------------------------------------------------------- */
/*  Unit & Integration Tests                                                  */
/* -------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::{HeaderName, HeaderValue};
    use std::sync::atomic::AtomicU32;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn parses_rfc9110_retry_after_seconds_and_http_dates() {
        // Fixed reference: Wed, 21 Oct 2026 07:28:00 GMT
        let base_ms = parse_http_date_unix_ms("Wed, 21 Oct 2026 07:28:00 GMT").expect("imf date");
        assert!(base_ms > 1_700_000_000_000);

        assert_eq!(parse_retry_after_header("3", base_ms), Some(3_000));
        assert_eq!(parse_retry_after_header("1.5", base_ms), Some(1_500));
        assert_eq!(parse_retry_after_header("0", base_ms), Some(0));
        assert_eq!(parse_retry_after_header("-5", base_ms), None);
        assert_eq!(parse_retry_after_header("not-a-date", base_ms), None);

        // 120 seconds in the future via IMF-fixdate
        assert_eq!(
            parse_retry_after_header("Wed, 21 Oct 2026 07:30:00 GMT", base_ms),
            Some(120_000)
        );
        // Past date clamps to 0
        assert_eq!(
            parse_retry_after_header("Wed, 21 Oct 2026 07:27:00 GMT", base_ms),
            Some(0)
        );
        // asctime format
        assert!(parse_http_date_unix_ms("Sun Nov  6 08:49:37 2026").is_some());
        // RFC 850 format
        assert!(parse_http_date_unix_ms("Sunday, 06-Nov-26 08:49:37 GMT").is_some());
    }

    #[test]
    fn extracts_ratelimit_reset_headers_in_priority_order() {
        let now_ms = 1_800_000_000_000u64;
        let mut h = HeaderMap::new();
        h.insert(
            HeaderName::from_static("x-ratelimit-reset-after"),
            HeaderValue::from_static("4.2"),
        );
        assert_eq!(extract_retry_after_ms(&h, now_ms), Some(4_200));

        // Retry-After takes precedence over x-ratelimit-reset-after
        h.insert(
            HeaderName::from_static("retry-after"),
            HeaderValue::from_static("2"),
        );
        assert_eq!(extract_retry_after_ms(&h, now_ms), Some(2_000));

        // Unix epoch seconds in x-ratelimit-reset
        let mut h2 = HeaderMap::new();
        let target_sec = (now_ms / 1000) + 15;
        h2.insert(
            HeaderName::from_static("x-ratelimit-reset"),
            HeaderValue::from_str(&target_sec.to_string()).unwrap(),
        );
        assert_eq!(extract_retry_after_ms(&h2, now_ms), Some(15_000));
    }

    #[test]
    fn computes_equal_full_decorrelated_and_retry_after_backoff() {
        let mut policy = ResiliencePolicyConfig {
            base_backoff_ms: 500,
            max_backoff_ms: 4_000,
            jitter_strategy: JitterStrategy::Equal,
            respect_retry_after: true,
            ..Default::default()
        };

        // Equal jitter: attempt 1 -> exp=500, half=250 -> rand=0 => 250, rand=1 => 500
        assert_eq!(
            compute_backoff_delay_ms(1, 500, None, &policy, 0.0).delay_ms,
            250
        );
        assert_eq!(
            compute_backoff_delay_ms(1, 500, None, &policy, 1.0).delay_ms,
            500
        );

        // Full jitter: attempt 2 -> exp=1000 -> rand=0.5 => 500
        policy.jitter_strategy = JitterStrategy::Full;
        assert_eq!(
            compute_backoff_delay_ms(2, 500, None, &policy, 0.5).delay_ms,
            500
        );

        // Decorrelated jitter: prev=500 -> upper=min(4000, 1500)=1500 -> rand=1.0 => 1500
        policy.jitter_strategy = JitterStrategy::Decorrelated;
        assert_eq!(
            compute_backoff_delay_ms(2, 500, None, &policy, 1.0).delay_ms,
            1_500
        );

        // Retry-After priority with anti-sync jitter
        let ra = compute_backoff_delay_ms(1, 500, Some(2_000), &policy, 0.5);
        assert_eq!(ra.source, BackoffSource::RetryAfter);
        assert_eq!(ra.delay_ms, 2_075);
    }

    #[test]
    fn resolves_host_timeout_precedence_deterministically() {
        let rules = vec![
            HostTimeoutRuleConfig {
                id: "1".into(),
                pattern: "*.openai.com".into(),
                timeout_ms: 20_000,
                total_budget_ms: None,
                enabled: true,
                note: None,
            },
            HostTimeoutRuleConfig {
                id: "2".into(),
                pattern: "api.openai.com".into(),
                timeout_ms: 30_000,
                total_budget_ms: Some(90_000),
                enabled: true,
                note: None,
            },
            HostTimeoutRuleConfig {
                id: "3".into(),
                pattern: "localhost:11434".into(),
                timeout_ms: 60_000,
                total_budget_ms: None,
                enabled: true,
                note: None,
            },
        ];

        let exact_port = resolve_timeout_for_url("http://localhost:11434/api/chat", &rules, 15_000);
        assert_eq!(exact_port.timeout_ms, 60_000);
        assert_eq!(
            exact_port.matched_rule_pattern.as_deref(),
            Some("localhost:11434")
        );

        let exact_host =
            resolve_timeout_for_url("https://api.openai.com/v1/chat/completions", &rules, 15_000);
        assert_eq!(exact_host.timeout_ms, 30_000);
        assert_eq!(exact_host.total_budget_ms, Some(90_000));

        let wildcard =
            resolve_timeout_for_url("https://files.openai.com/v1/upload", &rules, 15_000);
        assert_eq!(wildcard.timeout_ms, 20_000);

        // Bare domain & spoofing must NOT match "*.openai.com"
        let spoof = resolve_timeout_for_url("https://evilopenai.com/v1", &rules, 15_000);
        assert_eq!(spoof.timeout_ms, 15_000);
        assert!(spoof.matched_rule_pattern.is_none());
    }

    async fn spawn_sequence_server(
        responses: Vec<(u16, Vec<(&'static str, &'static str)>, &'static str)>,
    ) -> (String, Arc<AtomicU32>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let hits = Arc::new(AtomicU32::new(0));
        let hits_clone = Arc::clone(&hits);

        tokio::spawn(async move {
            for (status, hdrs, body) in responses {
                if let Ok((mut socket, _)) = listener.accept().await {
                    hits_clone.fetch_add(1, Ordering::SeqCst);
                    let mut buf = vec![0u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    let mut raw = format!("HTTP/1.1 {status} TEST\r\n");
                    for (k, v) in hdrs {
                        raw.push_str(&format!("{k}: {v}\r\n"));
                    }
                    raw.push_str(&format!(
                        "Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    ));
                    let _ = socket.write_all(raw.as_bytes()).await;
                }
            }
        });

        (format!("http://{addr}"), hits)
    }

    #[tokio::test]
    async fn retries_429_with_retry_after_and_records_recovery_metrics() {
        let (base_url, hits) = spawn_sequence_server(vec![
            (429, vec![("Retry-After", "0")], r#"{"error":"rate limited"}"#),
            (200, vec![("Content-Type", "application/json")], r#"{"ok":true}"#),
        ])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "ai:test-retry",
            ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 4,
                burst_capacity: 10,
                refill_per_sec: 50.0,
            },
        );
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 2,
                base_backoff_ms: 50,
                max_backoff_ms: 200,
                respect_retry_after: true,
                max_retry_after_ms: 5_000,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();
        let res = execute_resilient_request(
            &client,
            client.get(&base_url),
            &ctx,
            "ai:test-retry",
            Some("ai:test-retry"),
        )
        .await
        .expect("should recover on attempt 2");

        assert_eq!(res.status, 200);
        assert_eq!(res.attempts, 2);
        assert!(res.retry_after_honored);
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        let m = health.metrics_snapshot();
        assert_eq!(m.total_requests, 1);
        assert_eq!(m.retried_requests, 1);
        assert_eq!(m.total_retry_attempts, 1);
        assert_eq!(m.retry_after_honored_count, 1);
        assert_eq!(m.recovered_after_retry_count, 1);
        assert_eq!(m.exhausted_failure_count, 0);
    }

    #[tokio::test]
    async fn request_pacer_throttles_burst_and_increments_pacer_throttled_count() {
        let (base_url, hits) = spawn_sequence_server(vec![
            (200, vec![], "ok1"),
            (200, vec![], "ok2"),
        ])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "native:1",
            ServicePaceProfile {
                min_interval_ms: 40,
                max_concurrent: 2,
                burst_capacity: 2,
                refill_per_sec: 10.0,
            },
        );
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 0,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        // Dispatch two back-to-back requests to the same bucket -> second MUST be paced
        let r1 = execute_resilient_request(
            &client,
            client.get(&base_url),
            &ctx,
            "native:1",
            Some("native:1"),
        )
        .await
        .expect("r1 ok");
        let r2 = execute_resilient_request(
            &client,
            client.get(&base_url),
            &ctx,
            "native:1",
            Some("native:1"),
        )
        .await
        .expect("r2 ok");

        assert_eq!(r1.status, 200);
        assert_eq!(r2.status, 200);
        assert!(r2.pacer_wait_ms > 0, "second burst request must be paced");
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        let m = health.metrics_snapshot();
        assert_eq!(m.total_requests, 2);
        assert!(
            m.pacer_throttled_count >= 1,
            "pacer_throttled_count must be incremented when RequestPacer delays a request"
        );
    }

    #[tokio::test]
    async fn circuit_breaker_opens_after_threshold_and_rejects_fast() {
        let (base_url, hits) = spawn_sequence_server(vec![
            (503, vec![], "unavailable"),
            (503, vec![], "unavailable"),
        ])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "ai:flaky",
            ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 4,
                burst_capacity: 10,
                refill_per_sec: 50.0,
            },
        );
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 0,
                circuit_breaker_enabled: true,
                circuit_failure_threshold: 2,
                circuit_cooldown_ms: 30_000,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        // Two failures open the circuit
        let _ = execute_resilient_request(&client, client.get(&base_url), &ctx, "ai:flaky", None)
            .await
            .expect("returns 503 response");
        let _ = execute_resilient_request(&client, client.get(&base_url), &ctx, "ai:flaky", None)
            .await
            .expect("returns 503 response");
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        // Third call is rejected immediately by open circuit without hitting server
        let third =
            execute_resilient_request(&client, client.get(&base_url), &ctx, "ai:flaky", None).await;
        assert!(matches!(third, Err(ResilientHttpError::CircuitOpen { .. })));
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        let m = health.metrics_snapshot();
        assert_eq!(m.circuit_rejected_count, 1);
        assert_eq!(m.exhausted_failure_count, 2);
    }

    #[tokio::test]
    async fn fails_fast_when_retry_after_exceeds_inline_cap() {
        let (base_url, hits) = spawn_sequence_server(vec![(
            429,
            vec![("Retry-After", "120")],
            "slow down",
        )])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 3,
                respect_retry_after: true,
                max_retry_after_ms: 5_000,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let err = execute_resilient_request(&client, client.get(&base_url), &ctx, "ai:capped", None)
            .await
            .expect_err("must fail fast when Retry-After > max_retry_after_ms");
        assert!(matches!(
            err,
            ResilientHttpError::RetryAfterExceeded {
                status: 429,
                retry_after_ms: 120_000,
                ..
            }
        ));
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn does_not_retry_non_retryable_4xx_statuses() {
        let (base_url, hits) =
            spawn_sequence_server(vec![(401, vec![], r#"{"error":"unauthorized"}"#)]).await;

        let health = Arc::new(SystemHealthManager::new());
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 3,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let res = execute_resilient_request(&client, client.get(&base_url), &ctx, "ai:auth", None)
            .await
            .expect("returns 401 directly");
        assert_eq!(res.status, 401);
        assert_eq!(res.attempts, 1);
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    enum MockStreamAction {
        DropConnection,
        HoldUntil {
            arrived: Arc<Notify>,
            release: Arc<Notify>,
        },
        Fixed {
            status: u16,
            headers: Vec<(&'static str, &'static str)>,
            body: &'static str,
        },
        Chunked {
            status: u16,
            headers: Vec<(&'static str, &'static str)>,
            chunks: Vec<&'static str>,
        },
    }

    fn parse_http_request_target(raw_request: &[u8]) -> String {
        let first_line = String::from_utf8_lossy(raw_request)
            .lines()
            .next()
            .unwrap_or("")
            .to_string();
        first_line
            .split_whitespace()
            .nth(1)
            .unwrap_or("/")
            .to_string()
    }

    async fn spawn_stream_sequence_server_with_paths(
        actions: Vec<MockStreamAction>,
        on_hit: Option<Arc<Notify>>,
    ) -> (String, Arc<AtomicU32>, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let hits = Arc::new(AtomicU32::new(0));
        let hits_clone = Arc::clone(&hits);
        let paths = Arc::new(Mutex::new(Vec::<String>::new()));
        let paths_clone = Arc::clone(&paths);

        tokio::spawn(async move {
            for action in actions {
                if let Ok((mut socket, _)) = listener.accept().await {
                    hits_clone.fetch_add(1, Ordering::SeqCst);
                    let mut buf = vec![0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let target_path = parse_http_request_target(&buf[..n]);
                    if let Ok(mut guard) = paths_clone.lock() {
                        guard.push(target_path);
                    }
                    match action {
                        MockStreamAction::DropConnection => {
                            drop(socket);
                        }
                        MockStreamAction::HoldUntil { arrived, release } => {
                            arrived.notify_one();
                            release.notified().await;
                            drop(socket);
                        }
                        MockStreamAction::Fixed {
                            status,
                            headers,
                            body,
                        } => {
                            let mut raw = format!("HTTP/1.1 {status} TEST\r\n");
                            for (k, v) in headers {
                                raw.push_str(&format!("{k}: {v}\r\n"));
                            }
                            raw.push_str(&format!(
                                "Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            ));
                            let _ = socket.write_all(raw.as_bytes()).await;
                            let _ = socket.flush().await;
                        }
                        MockStreamAction::Chunked {
                            status,
                            headers,
                            chunks,
                        } => {
                            let mut head = format!("HTTP/1.1 {status} TEST\r\n");
                            for (k, v) in headers {
                                head.push_str(&format!("{k}: {v}\r\n"));
                            }
                            head.push_str("Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
                            let _ = socket.write_all(head.as_bytes()).await;
                            let _ = socket.flush().await;
                            for part in chunks {
                                let frame = format!("{:x}\r\n{}\r\n", part.len(), part);
                                let _ = socket.write_all(frame.as_bytes()).await;
                                let _ = socket.flush().await;
                            }
                            let _ = socket.write_all(b"0\r\n\r\n").await;
                            let _ = socket.flush().await;
                        }
                    }
                    if let Some(ref notify) = on_hit {
                        notify.notify_one();
                    }
                }
            }
        });

        (format!("http://{addr}"), hits, paths)
    }

    async fn spawn_stream_sequence_server(
        actions: Vec<MockStreamAction>,
    ) -> (String, Arc<AtomicU32>) {
        let (base_url, hits, _) = spawn_stream_sequence_server_with_paths(actions, None).await;
        (base_url, hits)
    }

    #[tokio::test]
    async fn stream_retries_429_and_503_then_streams_chunked_body_with_recovery_metrics() {
        let (base_url, hits) = spawn_stream_sequence_server(vec![
            MockStreamAction::Fixed {
                status: 429,
                headers: vec![("Retry-After", "0")],
                body: "rate limited",
            },
            MockStreamAction::Fixed {
                status: 503,
                headers: vec![],
                body: "temporarily unavailable",
            },
            MockStreamAction::Chunked {
                status: 200,
                headers: vec![("Content-Type", "application/octet-stream")],
                chunks: vec!["hibi-installer-", "part-2-", "verified-eof"],
            },
        ])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "github",
            ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 4,
                burst_capacity: 10,
                refill_per_sec: 50.0,
            },
        );
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 3,
                base_backoff_ms: 50,
                max_backoff_ms: 150,
                respect_retry_after: true,
                max_retry_after_ms: 5_000,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let mut stream = execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:download",
            Some("github"),
            Some(120_000),
            None,
        )
        .await
        .expect("stream should recover on attempt 3");

        assert!(stream.is_success());
        assert_eq!(stream.status, 200);
        assert_eq!(stream.attempts, 3);
        assert!(stream.retry_after_honored);
        assert_eq!(stream.retry_delays_ms.len(), 2);
        assert_eq!(stream.applied_timeout_ms, 120_000);
        assert_eq!(hits.load(Ordering::SeqCst), 3);

        let mut downloaded = Vec::new();
        while let Some(chunk) = stream.response.chunk().await.expect("read chunk") {
            downloaded.extend_from_slice(&chunk);
        }
        assert_eq!(
            String::from_utf8(downloaded).expect("utf8 stream"),
            "hibi-installer-part-2-verified-eof"
        );

        let m = health.metrics_snapshot();
        assert_eq!(m.total_requests, 1);
        assert_eq!(m.retried_requests, 1);
        assert_eq!(m.total_retry_attempts, 2);
        assert_eq!(m.retry_after_honored_count, 1);
        assert_eq!(m.recovered_after_retry_count, 1);
        assert_eq!(m.exhausted_failure_count, 0);

        let hosts = health.host_tracker().list_snapshots();
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].requests, 3);
    }

    #[tokio::test]
    async fn stream_holds_pacer_concurrency_lease_until_drop_and_paces_bursts() {
        let (base_url, hits) = spawn_stream_sequence_server(vec![
            MockStreamAction::Chunked {
                status: 200,
                headers: vec![],
                chunks: vec!["stream-1"],
            },
            MockStreamAction::Chunked {
                status: 200,
                headers: vec![],
                chunks: vec!["stream-2"],
            },
        ])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "github",
            ServicePaceProfile {
                min_interval_ms: 40,
                max_concurrent: 1,
                burst_capacity: 2,
                refill_per_sec: 10.0,
            },
        );
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 0,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let stream1 = execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:lease",
            Some("github"),
            None,
            None,
        )
        .await
        .expect("stream1 ok");
        assert!(stream1.is_success());

        // While ResilientStreamResponse is alive, its RAII PacerLease holds the concurrency slot
        let active_snap = health
            .pacer()
            .list_snapshots()
            .into_iter()
            .find(|s| s.service_key == "github")
            .expect("github pacer snapshot");
        assert_eq!(active_snap.in_flight, 1);

        // Dropping stream1 releases the semaphore permit immediately
        drop(stream1);
        let released_snap = health
            .pacer()
            .list_snapshots()
            .into_iter()
            .find(|s| s.service_key == "github")
            .expect("github pacer snapshot after drop");
        assert_eq!(released_snap.in_flight, 0);

        // Immediate second stream request must be paced by min_interval_ms
        let stream2 = execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:lease",
            Some("github"),
            None,
            None,
        )
        .await
        .expect("stream2 ok");
        assert!(stream2.is_success());
        assert!(
            stream2.pacer_wait_ms > 0,
            "second stream burst must be paced by RequestPacer"
        );
        drop(stream2);
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        let m = health.metrics_snapshot();
        assert_eq!(m.total_requests, 2);
        assert!(m.pacer_throttled_count >= 1);
    }

    #[tokio::test]
    async fn stream_circuit_breaker_opens_after_exhausted_5xx_and_rejects_fast() {
        let (base_url, hits) = spawn_stream_sequence_server(vec![
            MockStreamAction::Fixed {
                status: 503,
                headers: vec![],
                body: "mirror down",
            },
            MockStreamAction::Fixed {
                status: 503,
                headers: vec![],
                body: "mirror down",
            },
        ])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "updater:flaky",
            ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 4,
                burst_capacity: 10,
                refill_per_sec: 50.0,
            },
        );
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 0,
                circuit_breaker_enabled: true,
                circuit_failure_threshold: 2,
                circuit_cooldown_ms: 30_000,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let s1 = execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:flaky",
            None,
            None,
            None,
        )
        .await
        .expect("returns 503 stream response");
        assert_eq!(s1.status, 503);
        assert!(!s1.is_success());
        drop(s1);

        let s2 = execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:flaky",
            None,
            None,
            None,
        )
        .await
        .expect("returns 503 stream response");
        assert_eq!(s2.status, 503);
        drop(s2);
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        // Third stream call must be rejected fast by open circuit without hitting server
        let third = execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:flaky",
            None,
            None,
            None,
        )
        .await;
        assert!(matches!(third, Err(ResilientHttpError::CircuitOpen { .. })));
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        let m = health.metrics_snapshot();
        assert_eq!(m.circuit_rejected_count, 1);
        assert_eq!(m.exhausted_failure_count, 2);
    }

    #[tokio::test]
    async fn stream_fails_fast_when_retry_after_exceeds_inline_cap() {
        let (base_url, hits) = spawn_stream_sequence_server(vec![MockStreamAction::Fixed {
            status: 429,
            headers: vec![("Retry-After", "120")],
            body: "download rate limited",
        }])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 3,
                respect_retry_after: true,
                max_retry_after_ms: 5_000,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let err = match execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:capped",
            None,
            None,
            None,
        )
        .await
        {
            Ok(_) => panic!("must fail fast when Retry-After > max_retry_after_ms"),
            Err(e) => e,
        };
        assert!(matches!(
            err,
            ResilientHttpError::RetryAfterExceeded {
                status: 429,
                retry_after_ms: 120_000,
                attempts: 1,
                ..
            }
        ));
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(health.metrics_snapshot().exhausted_failure_count, 1);
        assert_eq!(health.host_tracker().list_snapshots()[0].requests, 1);
    }

    #[tokio::test]
    async fn stream_does_not_retry_non_retryable_4xx_and_applies_stream_timeout_override() {
        let (base_url, hits) = spawn_stream_sequence_server(vec![MockStreamAction::Fixed {
            status: 404,
            headers: vec![],
            body: "asset missing",
        }])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                timeout_ms: 15_000,
                max_retries: 3,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let stream = execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:missing",
            None,
            Some(180_000),
            None,
        )
        .await
        .expect("returns 404 stream directly");
        assert_eq!(stream.status, 404);
        assert!(!stream.is_success());
        assert_eq!(stream.attempts, 1);
        assert_eq!(stream.applied_timeout_ms, 180_000);
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(health.metrics_snapshot().exhausted_failure_count, 0);
        assert_eq!(health.host_tracker().list_snapshots()[0].requests, 1);
    }

    #[tokio::test]
    async fn stream_retries_transient_connection_drop_and_recovers() {
        let (base_url, hits) = spawn_stream_sequence_server(vec![
            MockStreamAction::DropConnection,
            MockStreamAction::Chunked {
                status: 200,
                headers: vec![("Content-Type", "application/octet-stream")],
                chunks: vec!["recovered-", "payload"],
            },
        ])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "updater:eof",
            ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 4,
                burst_capacity: 10,
                refill_per_sec: 50.0,
            },
        );
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 2,
                base_backoff_ms: 50,
                max_backoff_ms: 150,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let mut stream = execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:eof",
            None,
            None,
            None,
        )
        .await
        .expect("should retry dropped connection and recover on attempt 2");

        assert!(stream.is_success());
        assert_eq!(stream.attempts, 2);
        assert_eq!(stream.retry_delays_ms.len(), 1);
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        let mut body = Vec::new();
        while let Some(chunk) = stream.response.chunk().await.expect("read chunk") {
            body.extend_from_slice(&chunk);
        }
        assert_eq!(String::from_utf8(body).expect("utf8"), "recovered-payload");

        let m = health.metrics_snapshot();
        assert_eq!(m.retried_requests, 1);
        assert_eq!(m.total_retry_attempts, 1);
        assert_eq!(m.recovered_after_retry_count, 1);
        assert_eq!(m.exhausted_failure_count, 0);
    }

    #[tokio::test]
    async fn stream_cancel_token_aborts_before_first_attempt_without_network_or_circuit_penalty() {
        let (base_url, hits) = spawn_stream_sequence_server(vec![MockStreamAction::Fixed {
            status: 200,
            headers: vec![],
            body: "never reached",
        }])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 3,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();
        let cancel = CancelToken::new();
        cancel.cancel();

        let err = match execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:pre-cancel",
            None,
            None,
            Some(&cancel),
        )
        .await
        {
            Ok(_) => panic!("pre-cancelled stream must abort immediately"),
            Err(e) => e,
        };

        assert!(err.is_cancelled());
        assert!(matches!(err, ResilientHttpError::Cancelled { attempts: 0 }));
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        let m = health.metrics_snapshot();
        assert_eq!(m.total_requests, 0);
        assert_eq!(m.exhausted_failure_count, 0);
        assert!(health.can_request_circuit("updater:pre-cancel").allowed);
    }

    #[tokio::test]
    async fn stream_cancel_token_aborts_during_pacer_wait_and_releases_queue_slot() {
        let (base_url, hits) = spawn_stream_sequence_server(vec![MockStreamAction::Fixed {
            status: 200,
            headers: vec![],
            body: "should not dispatch",
        }])
        .await;

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "updater:cancel-pacer",
            ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 1,
                burst_capacity: 4,
                refill_per_sec: 10.0,
            },
        );
        // Occupy the single concurrency slot so the stream blocks inside RequestPacer::acquire
        let held_lease = health.pacer().acquire("updater:cancel-pacer").await;

        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 2,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();
        let cancel = CancelToken::new();
        let cancel_trigger = cancel.clone();
        let health_for_task = Arc::clone(&health);

        let cancel_handle = tokio::spawn(async move {
            for _ in 0..40 {
                let is_queued = health_for_task
                    .pacer()
                    .list_snapshots()
                    .into_iter()
                    .find(|s| s.service_key == "updater:cancel-pacer")
                    .is_some_and(|s| s.queued >= 1);
                if is_queued {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            cancel_trigger.cancel();
        });

        let started = Instant::now();
        let err = match execute_resilient_stream(
            &client,
            client.get(&base_url),
            &ctx,
            "updater:cancel-pacer",
            Some("updater:cancel-pacer"),
            None,
            Some(&cancel),
        )
        .await
        {
            Ok(_) => panic!("stream waiting on pacer must abort on cancel"),
            Err(e) => e,
        };
        let _ = cancel_handle.await;

        assert!(err.is_cancelled());
        assert!(matches!(err, ResilientHttpError::Cancelled { attempts: 0 }));
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        drop(held_lease);
        let snap = health
            .pacer()
            .list_snapshots()
            .into_iter()
            .find(|s| s.service_key == "updater:cancel-pacer")
            .expect("pacer snapshot");
        assert_eq!(snap.in_flight, 0);
        assert_eq!(snap.queued, 0);
    }

    #[tokio::test]
    async fn stream_cancel_token_aborts_during_retry_backoff_and_in_flight_handshake() {
        // Case A: Cancel during a long Retry-After backoff sleep (5s) -> wakes immediately
        let first_hit = Arc::new(Notify::new());
        let (backoff_url, backoff_hits, _) = spawn_stream_sequence_server_with_paths(
            vec![
                MockStreamAction::Fixed {
                    status: 503,
                    headers: vec![("Retry-After", "5")],
                    body: "retry later",
                },
                MockStreamAction::Fixed {
                    status: 200,
                    headers: vec![],
                    body: "must never reach attempt 2",
                },
            ],
            Some(Arc::clone(&first_hit)),
        )
        .await;

        let health_a = Arc::new(SystemHealthManager::new());
        health_a.pacer().set_profile(
            "updater:cancel-backoff",
            ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 4,
                burst_capacity: 10,
                refill_per_sec: 50.0,
            },
        );
        let ctx_a = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 2,
                respect_retry_after: true,
                max_retry_after_ms: 10_000,
                circuit_breaker_enabled: true,
                circuit_failure_threshold: 1,
                ..Default::default()
            },
            health: Arc::clone(&health_a),
        };
        let client = reqwest::Client::new();
        let cancel_a = CancelToken::new();
        let cancel_a_trigger = cancel_a.clone();
        let first_hit_wait = Arc::clone(&first_hit);
        let trigger_a = tokio::spawn(async move {
            first_hit_wait.notified().await;
            tokio::time::sleep(Duration::from_millis(35)).await;
            cancel_a_trigger.cancel();
        });

        let started_a = Instant::now();
        let err_a = match execute_resilient_stream(
            &client,
            client.get(&backoff_url),
            &ctx_a,
            "updater:cancel-backoff",
            Some("updater:cancel-backoff"),
            None,
            Some(&cancel_a),
        )
        .await
        {
            Ok(_) => panic!("stream sleeping in backoff must abort on cancel"),
            Err(e) => e,
        };
        let _ = trigger_a.await;

        assert!(err_a.is_cancelled());
        assert!(matches!(err_a, ResilientHttpError::Cancelled { attempts: 1 }));
        assert!(
            started_a.elapsed() < Duration::from_secs(2),
            "cancel during 5s backoff must abort immediately, took {:?}",
            started_a.elapsed()
        );
        assert_eq!(backoff_hits.load(Ordering::SeqCst), 1);
        assert_eq!(health_a.metrics_snapshot().exhausted_failure_count, 0);
        assert!(health_a.can_request_circuit("updater:cancel-backoff").allowed);
        let snap_a = health_a
            .pacer()
            .list_snapshots()
            .into_iter()
            .find(|s| s.service_key == "updater:cancel-backoff")
            .expect("backoff pacer snapshot");
        assert_eq!(snap_a.in_flight, 0);

        // Case B: Cancel while an in-flight HTTP request is stalled before headers arrive
        let arrived = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let (stalled_url, stalled_hits, _) = spawn_stream_sequence_server_with_paths(
            vec![MockStreamAction::HoldUntil {
                arrived: Arc::clone(&arrived),
                release: Arc::clone(&release),
            }],
            None,
        )
        .await;

        let health_b = Arc::new(SystemHealthManager::new());
        health_b.pacer().set_profile(
            "updater:cancel-inflight",
            ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 2,
                burst_capacity: 10,
                refill_per_sec: 50.0,
            },
        );
        let ctx_b = ResilienceContext {
            policy: ResiliencePolicyConfig {
                timeout_ms: 30_000,
                max_retries: 2,
                circuit_breaker_enabled: true,
                circuit_failure_threshold: 1,
                ..Default::default()
            },
            health: Arc::clone(&health_b),
        };
        let cancel_b = CancelToken::new();
        let cancel_b_trigger = cancel_b.clone();
        let arrived_wait = Arc::clone(&arrived);
        let trigger_b = tokio::spawn(async move {
            arrived_wait.notified().await;
            cancel_b_trigger.cancel();
        });

        let started_b = Instant::now();
        let err_b = match execute_resilient_stream(
            &client,
            client.get(&stalled_url),
            &ctx_b,
            "updater:cancel-inflight",
            Some("updater:cancel-inflight"),
            Some(30_000),
            Some(&cancel_b),
        )
        .await
        {
            Ok(_) => panic!("stalled in-flight stream must abort on cancel"),
            Err(e) => e,
        };
        release.notify_one();
        let _ = trigger_b.await;

        assert!(err_b.is_cancelled());
        assert!(matches!(err_b, ResilientHttpError::Cancelled { attempts: 1 }));
        assert!(started_b.elapsed() < Duration::from_secs(2));
        assert_eq!(stalled_hits.load(Ordering::SeqCst), 1);
        assert_eq!(health_b.metrics_snapshot().exhausted_failure_count, 0);
        assert!(health_b.can_request_circuit("updater:cancel-inflight").allowed);
        let snap_b = health_b
            .pacer()
            .list_snapshots()
            .into_iter()
            .find(|s| s.service_key == "updater:cancel-inflight")
            .expect("inflight pacer snapshot");
        assert_eq!(snap_b.in_flight, 0);
    }

    #[tokio::test]
    async fn request_updates_final_url_after_3xx_redirect_chain_and_retries() {
        // Case A: Multi-hop redirect chain (302 -> 307 -> 200) updates ResilientResponse.final_url
        let (base_url, hits, paths) = spawn_stream_sequence_server_with_paths(
            vec![
                MockStreamAction::Fixed {
                    status: 302,
                    headers: vec![("Location", "/hop-2")],
                    body: "",
                },
                MockStreamAction::Fixed {
                    status: 307,
                    headers: vec![("Location", "/final/resource.json")],
                    body: "",
                },
                MockStreamAction::Fixed {
                    status: 200,
                    headers: vec![("Content-Type", "application/json")],
                    body: r#"{"ok":true}"#,
                },
            ],
            None,
        )
        .await;

        let health = Arc::new(SystemHealthManager::new());
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 2,
                base_backoff_ms: 50,
                max_backoff_ms: 150,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let res = execute_resilient_request(
            &client,
            client.get(format!("{base_url}/start")),
            &ctx,
            "resilience:redir-chain",
            None,
        )
        .await
        .expect("redirect chain should resolve to 200");

        assert_eq!(res.status, 200);
        assert_eq!(res.attempts, 1);
        assert_eq!(res.final_url, format!("{base_url}/final/resource.json"));
        assert_eq!(res.text_lossy(), r#"{"ok":true}"#);
        assert_eq!(hits.load(Ordering::SeqCst), 3);
        assert_eq!(
            *paths.lock().unwrap(),
            vec!["/start", "/hop-2", "/final/resource.json"]
        );

        // Case B: Retry after 503 followed by 301 redirect reports the post-redirect final_url
        let (retry_base, retry_hits, retry_paths) = spawn_stream_sequence_server_with_paths(
            vec![
                MockStreamAction::Fixed {
                    status: 503,
                    headers: vec![],
                    body: "transient outage",
                },
                MockStreamAction::Fixed {
                    status: 301,
                    headers: vec![("Location", "/cdn/v2/payload.json")],
                    body: "",
                },
                MockStreamAction::Fixed {
                    status: 200,
                    headers: vec![("Content-Type", "application/json")],
                    body: r#"{"recovered":true}"#,
                },
            ],
            None,
        )
        .await;

        let res2 = execute_resilient_request(
            &client,
            client.get(format!("{retry_base}/retry-start")),
            &ctx,
            "resilience:redir-retry",
            None,
        )
        .await
        .expect("retry + redirect should resolve to 200");

        assert_eq!(res2.status, 200);
        assert_eq!(res2.attempts, 2);
        assert_eq!(res2.final_url, format!("{retry_base}/cdn/v2/payload.json"));
        assert_eq!(retry_hits.load(Ordering::SeqCst), 3);
        assert_eq!(
            *retry_paths.lock().unwrap(),
            vec!["/retry-start", "/retry-start", "/cdn/v2/payload.json"]
        );
    }

    #[tokio::test]
    async fn stream_updates_final_url_after_3xx_redirect_and_streams_body() {
        let (base_url, hits, paths) = spawn_stream_sequence_server_with_paths(
            vec![
                MockStreamAction::Fixed {
                    status: 503,
                    headers: vec![],
                    body: "edge warming up",
                },
                MockStreamAction::Fixed {
                    status: 302,
                    headers: vec![("Location", "/objects/cdn/Hibi.exe")],
                    body: "",
                },
                MockStreamAction::Fixed {
                    status: 308,
                    headers: vec![("Location", "/objects/cdn/v2/Hibi.exe")],
                    body: "",
                },
                MockStreamAction::Chunked {
                    status: 200,
                    headers: vec![("Content-Type", "application/octet-stream")],
                    chunks: vec!["stream-", "after-", "redirect"],
                },
            ],
            None,
        )
        .await;

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "updater:redir-stream",
            ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 4,
                burst_capacity: 10,
                refill_per_sec: 50.0,
            },
        );
        let ctx = ResilienceContext {
            policy: ResiliencePolicyConfig {
                max_retries: 2,
                base_backoff_ms: 50,
                max_backoff_ms: 150,
                ..Default::default()
            },
            health: Arc::clone(&health),
        };
        let client = reqwest::Client::new();

        let mut stream = execute_resilient_stream(
            &client,
            client.get(format!("{base_url}/releases/download/v1.2.0/Hibi.exe")),
            &ctx,
            "updater:redir-stream",
            Some("updater:redir-stream"),
            Some(60_000),
            None,
        )
        .await
        .expect("stream retry + 302/308 redirect chain should resolve to 200");

        assert!(stream.is_success());
        assert_eq!(stream.status, 200);
        assert_eq!(stream.attempts, 2);
        assert_eq!(
            stream.final_url,
            format!("{base_url}/objects/cdn/v2/Hibi.exe")
        );
        assert_eq!(hits.load(Ordering::SeqCst), 4);
        assert_eq!(
            *paths.lock().unwrap(),
            vec![
                "/releases/download/v1.2.0/Hibi.exe",
                "/releases/download/v1.2.0/Hibi.exe",
                "/objects/cdn/Hibi.exe",
                "/objects/cdn/v2/Hibi.exe",
            ]
        );

        let mut body = Vec::new();
        while let Some(chunk) = stream.response.chunk().await.expect("read chunk") {
            body.extend_from_slice(&chunk);
        }
        assert_eq!(
            String::from_utf8(body).expect("utf8"),
            "stream-after-redirect"
        );
    }
}
