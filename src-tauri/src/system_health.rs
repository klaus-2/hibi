use crate::ai_services::{AiAuthMode, AiServiceConfig};
use crate::config::{InternetOptions, Options, ProxyOptions};
use crate::js_runtime::ServiceMeta;
use crate::resilience::{
    extract_retry_after_ms, resolve_timeout_for_url, CircuitGateDecision, HostLatencySnapshotDto,
    HostTimeoutTracker, RequestPacer, RequestPacerSnapshotDto,
};
use crate::token_fetcher::{build_http_client_for_internet, BingAuthHealthSummaryDto};
use crate::updater::APP_VERSION;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DEGRADED_LATENCY_MS: u64 = 2_500;
const BASE_BYPASS_COOLDOWN_MS: u64 = 60_000;
const MAX_BYPASS_COOLDOWN_MS: u64 = 300_000;
const GOOGLE_FREE_FAILURE_THRESHOLD: u32 = 2;
const CIRCUIT_FAILURE_THRESHOLD: u32 = 3;
const CIRCUIT_OPEN_MS: u64 = 30_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubsystemHealthDto {
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CircuitEntrySnapshotDto {
    pub key: String,
    pub state: String,
    pub consecutive_failures: u32,
    pub opened_at: Option<u64>,
    pub next_attempt_at: Option<u64>,
    pub last_error: Option<String>,
    pub last_status: Option<u16>,
    pub last_success_at: Option<u64>,
    pub last_failure_at: Option<u64>,
    pub retry_after_until: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RetryMetricsSnapshotDto {
    pub total_requests: u64,
    pub retried_requests: u64,
    pub total_retry_attempts: u64,
    pub retry_after_honored_count: u64,
    pub circuit_rejected_count: u64,
    pub recovered_after_retry_count: u64,
    pub exhausted_failure_count: u64,
    pub pacer_throttled_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceHealthReportDto {
    pub service_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service_id: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ai_service_id: Option<String>,
    pub label: String,
    pub kind: String,
    pub status: String,
    pub latency_ms: Option<u64>,
    pub http_status: Option<u16>,
    pub checked_at: String,
    pub last_success_at: Option<String>,
    pub consecutive_failures: u32,
    pub retry_after_ms: Option<u64>,
    pub retry_after_until: Option<u64>,
    pub circuit_state: String,
    pub attempts: u32,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleFreeMirrorSnapshotDto {
    pub id: String,
    pub host: String,
    pub status: String,
    pub latency_ms: Option<u64>,
    pub http_status: Option<u16>,
    pub consecutive_failures: u32,
    pub bypassed_until: Option<u64>,
    pub last_checked_at: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleFreeHealthSnapshotDto {
    pub status: String,
    pub bypass_active: bool,
    pub bypass_reason: Option<String>,
    pub bypass_until: Option<u64>,
    pub active_mirror_host: Option<String>,
    pub last_probe_at: Option<String>,
    pub last_latency_ms: Option<u64>,
    pub mirrors: Vec<GoogleFreeMirrorSnapshotDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemHealthSnapshotDto {
    pub status: String,
    pub version: String,
    pub checked_at: String,
    pub uptime_sec: u64,
    pub server_latency_ms: u64,
    pub runtime: String,
    pub subsystems: Vec<SubsystemHealthDto>,
    pub circuits: Vec<CircuitEntrySnapshotDto>,
    pub retry_metrics: RetryMetricsSnapshotDto,
    pub providers: Vec<ServiceHealthReportDto>,
    pub google_free: GoogleFreeHealthSnapshotDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bing_auth: Option<BingAuthHealthSummaryDto>,
    pub host_timeouts: Vec<HostLatencySnapshotDto>,
    pub pacer: Vec<RequestPacerSnapshotDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthProbeResponseDto {
    pub snapshot: SystemHealthSnapshotDto,
    pub probed: Vec<ServiceHealthReportDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleFreeActionResponseDto {
    pub ok: bool,
    pub google_free: GoogleFreeHealthSnapshotDto,
}

#[derive(Debug, Clone)]
pub struct GoogleFreeBypassDecision {
    pub bypass: bool,
    pub reason: Option<String>,
    pub until: Option<u64>,
    pub recommended_host: Option<String>,
}

#[derive(Debug, Clone)]
pub struct GoogleFreeResponseVerdict {
    pub ok: bool,
    pub is_captcha_or_blocked: bool,
    pub reason: String,
}

/// Inspects a raw response from Google Translate's free endpoints to detect silent soft-blocks
/// (CAPTCHA walls, `sorry/index`, HTTP 429/503/403, or empty/non-JSON payloads), even on HTTP 200.
pub fn inspect_google_free_response(
    status: u16,
    content_type: &str,
    body: &str,
) -> GoogleFreeResponseVerdict {
    let trimmed = body.trim();
    let lower_ct = content_type.to_ascii_lowercase();

    if status == 429 || status == 503 {
        return GoogleFreeResponseVerdict {
            ok: false,
            is_captcha_or_blocked: true,
            reason: format!("Google free endpoint rate-limited requests (HTTP {status})."),
        };
    }

    if !(200..300).contains(&status) {
        return GoogleFreeResponseVerdict {
            ok: false,
            is_captcha_or_blocked: status == 403,
            reason: format!("Google free endpoint returned HTTP {status}."),
        };
    }

    let head = trimmed
        .chars()
        .take(1_500)
        .collect::<String>()
        .to_ascii_lowercase();
    if lower_ct.contains("text/html")
        || head.starts_with("<!doctype")
        || head.starts_with("<html")
        || head.contains("sorry/index")
        || head.contains("unusual traffic")
        || head.contains("recaptcha")
        || head.contains("detected unusual")
    {
        return GoogleFreeResponseVerdict {
            ok: false,
            is_captcha_or_blocked: true,
            reason: "Google free endpoint returned a verification/CAPTCHA page (bypass enabled)."
                .to_string(),
        };
    }

    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if let Some(arr) = val.as_array() {
            // Format 1: translate_a/single -> [[[translated, source, ...], ...], ...]
            if let Some(first_arr) = arr.first().and_then(|v| v.as_array()) {
                let mut combined = String::new();
                for item in first_arr {
                    if let Some(seg) = item
                        .as_array()
                        .and_then(|inner| inner.first())
                        .and_then(|s| s.as_str())
                    {
                        combined.push_str(seg);
                    }
                }
                if !combined.trim().is_empty() {
                    return GoogleFreeResponseVerdict {
                        ok: true,
                        is_captcha_or_blocked: false,
                        reason: "OK".to_string(),
                    };
                }
                if first_arr
                    .first()
                    .and_then(|s| s.as_str())
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false)
                {
                    return GoogleFreeResponseVerdict {
                        ok: true,
                        is_captcha_or_blocked: false,
                        reason: "OK".to_string(),
                    };
                }
            }
            // Format 2: clients5.google.com/translate_a/t -> ["translated"]
            if arr
                .first()
                .and_then(|s| s.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
            {
                return GoogleFreeResponseVerdict {
                    ok: true,
                    is_captcha_or_blocked: false,
                    reason: "OK".to_string(),
                };
            }
        }
        return GoogleFreeResponseVerdict {
            ok: false,
            is_captcha_or_blocked: false,
            reason: "Google free endpoint JSON response does not contain a valid translation.".to_string(),
        };
    }

    GoogleFreeResponseVerdict {
        ok: false,
        is_captcha_or_blocked: false,
        reason: "Google free endpoint response is not valid JSON.".to_string(),
    }
}

#[derive(Debug, Clone)]
struct GoogleFreeState {
    preferred_domain: String,
    bypass_until: u64,
    bypass_reason: Option<String>,
    active_mirror_host: Option<String>,
    last_probe_at: Option<String>,
    last_latency_ms: Option<u64>,
    mirrors: Vec<GoogleFreeMirrorSnapshotDto>,
}

impl Default for GoogleFreeState {
    fn default() -> Self {
        Self {
            preferred_domain: "com".to_string(),
            bypass_until: 0,
            bypass_reason: None,
            active_mirror_host: Some("translate.googleapis.com".to_string()),
            last_probe_at: None,
            last_latency_ms: None,
            mirrors: vec![
                GoogleFreeMirrorSnapshotDto {
                    id: "googleapis".to_string(),
                    host: "translate.googleapis.com".to_string(),
                    status: "unknown".to_string(),
                    latency_ms: None,
                    http_status: None,
                    consecutive_failures: 0,
                    bypassed_until: None,
                    last_checked_at: None,
                    last_error: None,
                },
                GoogleFreeMirrorSnapshotDto {
                    id: "google-primary".to_string(),
                    host: "translate.google.com".to_string(),
                    status: "unknown".to_string(),
                    latency_ms: None,
                    http_status: None,
                    consecutive_failures: 0,
                    bypassed_until: None,
                    last_checked_at: None,
                    last_error: None,
                },
                GoogleFreeMirrorSnapshotDto {
                    id: "clients5".to_string(),
                    host: "clients5.google.com".to_string(),
                    status: "unknown".to_string(),
                    latency_ms: None,
                    http_status: None,
                    consecutive_failures: 0,
                    bypassed_until: None,
                    last_checked_at: None,
                    last_error: None,
                },
            ],
        }
    }
}

pub struct SystemHealthManager {
    started_at: Instant,
    circuits: Mutex<BTreeMap<String, CircuitEntrySnapshotDto>>,
    half_open_in_flight: Mutex<HashSet<String>>,
    metrics: Mutex<RetryMetricsSnapshotDto>,
    providers: Mutex<BTreeMap<String, ServiceHealthReportDto>>,
    google_free: Mutex<GoogleFreeState>,
    pacer: RequestPacer,
    host_tracker: HostTimeoutTracker,
}

impl Default for SystemHealthManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemHealthManager {
    pub fn new() -> Self {
        Self {
            started_at: Instant::now(),
            circuits: Mutex::new(BTreeMap::new()),
            half_open_in_flight: Mutex::new(HashSet::new()),
            metrics: Mutex::new(RetryMetricsSnapshotDto::default()),
            providers: Mutex::new(BTreeMap::new()),
            google_free: Mutex::new(GoogleFreeState::default()),
            pacer: RequestPacer::new(),
            host_tracker: HostTimeoutTracker::new(),
        }
    }

    pub fn pacer(&self) -> &RequestPacer {
        &self.pacer
    }

    pub fn host_tracker(&self) -> &HostTimeoutTracker {
        &self.host_tracker
    }

    pub fn metrics_snapshot(&self) -> RetryMetricsSnapshotDto {
        self.metrics
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn record_request_start(&self) {
        if let Ok(mut m) = self.metrics.lock() {
            m.total_requests = m.total_requests.saturating_add(1);
        }
    }

    pub fn record_pacer_throttled(&self) {
        if let Ok(mut m) = self.metrics.lock() {
            m.pacer_throttled_count = m.pacer_throttled_count.saturating_add(1);
        }
    }

    pub fn record_retry_attempt(&self, used_retry_after: bool) {
        if let Ok(mut m) = self.metrics.lock() {
            m.total_retry_attempts = m.total_retry_attempts.saturating_add(1);
            if used_retry_after {
                m.retry_after_honored_count = m.retry_after_honored_count.saturating_add(1);
            }
        }
    }

    pub fn record_retried_request(&self, recovered: bool) {
        if let Ok(mut m) = self.metrics.lock() {
            m.retried_requests = m.retried_requests.saturating_add(1);
            if recovered {
                m.recovered_after_retry_count = m.recovered_after_retry_count.saturating_add(1);
            }
        }
    }

    pub fn record_exhausted_failure(&self) {
        if let Ok(mut m) = self.metrics.lock() {
            m.exhausted_failure_count = m.exhausted_failure_count.saturating_add(1);
        }
    }

    pub fn record_circuit_rejected(&self) {
        if let Ok(mut m) = self.metrics.lock() {
            m.circuit_rejected_count = m.circuit_rejected_count.saturating_add(1);
        }
    }

    pub fn can_request_circuit(&self, key: &str) -> CircuitGateDecision {
        let now = now_unix_ms();
        let mut circuits = self.circuits.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = circuits.get_mut(key) else {
            return CircuitGateDecision {
                allowed: true,
                state: "closed".to_string(),
                retry_after_ms: None,
            };
        };

        if let Some(ra_until) = entry.retry_after_until {
            if now < ra_until {
                return CircuitGateDecision {
                    allowed: false,
                    state: "open".to_string(),
                    retry_after_ms: Some(ra_until.saturating_sub(now)),
                };
            }
        }

        if entry.state == "open" {
            if let Some(next_at) = entry.next_attempt_at {
                if now < next_at {
                    return CircuitGateDecision {
                        allowed: false,
                        state: "open".to_string(),
                        retry_after_ms: Some(next_at.saturating_sub(now)),
                    };
                }
            }
            // Cooldown elapsed -> allow a single half-open probe
            entry.state = "half-open".to_string();
            entry.retry_after_until = None;
            let mut in_flight = self
                .half_open_in_flight
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            in_flight.insert(key.to_string());
            return CircuitGateDecision {
                allowed: true,
                state: "half-open".to_string(),
                retry_after_ms: None,
            };
        }

        if entry.state == "half-open" {
            let in_flight = self
                .half_open_in_flight
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if in_flight.contains(key) {
                return CircuitGateDecision {
                    allowed: false,
                    state: "half-open".to_string(),
                    retry_after_ms: Some(1_000),
                };
            }
        }

        CircuitGateDecision {
            allowed: true,
            state: entry.state.clone(),
            retry_after_ms: None,
        }
    }

    pub fn record_circuit_success(&self, key: &str, status_code: u16) {
        let now = now_unix_ms();
        if let Ok(mut in_flight) = self.half_open_in_flight.lock() {
            in_flight.remove(key);
        }
        let mut guard = self.circuits.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard
            .entry(key.to_string())
            .or_insert_with(|| CircuitEntrySnapshotDto {
                key: key.to_string(),
                state: "closed".to_string(),
                consecutive_failures: 0,
                opened_at: None,
                next_attempt_at: None,
                last_error: None,
                last_status: None,
                last_success_at: None,
                last_failure_at: None,
                retry_after_until: None,
            });
        entry.state = "closed".to_string();
        entry.consecutive_failures = 0;
        entry.opened_at = None;
        entry.next_attempt_at = None;
        entry.retry_after_until = None;
        entry.last_error = None;
        entry.last_status = Some(status_code);
        entry.last_success_at = Some(now);
    }

    pub fn record_circuit_failure(
        &self,
        key: &str,
        error_message: String,
        status_code: Option<u16>,
        retry_after_ms: Option<u64>,
        threshold: u32,
        cooldown_ms: u64,
    ) {
        let now = now_unix_ms();
        if let Ok(mut in_flight) = self.half_open_in_flight.lock() {
            in_flight.remove(key);
        }
        let mut guard = self.circuits.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard
            .entry(key.to_string())
            .or_insert_with(|| CircuitEntrySnapshotDto {
                key: key.to_string(),
                state: "closed".to_string(),
                consecutive_failures: 0,
                opened_at: None,
                next_attempt_at: None,
                last_error: None,
                last_status: None,
                last_success_at: None,
                last_failure_at: None,
                retry_after_until: None,
            });
        let was_half_open = entry.state == "half-open";
        entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
        entry.last_error = Some(error_message);
        entry.last_status = status_code;
        entry.last_failure_at = Some(now);

        if let Some(ra) = retry_after_ms.filter(|&v| v > 0) {
            entry.retry_after_until = Some(now.saturating_add(ra));
        }

        if was_half_open
            || entry.consecutive_failures >= threshold.max(1)
            || retry_after_ms.unwrap_or(0) >= 5_000
        {
            entry.state = "open".to_string();
            entry.opened_at = Some(now);
            let effective_cooldown = match retry_after_ms.filter(|&v| v > 0) {
                Some(ra) => ra.max(cooldown_ms.min(5_000)),
                None => cooldown_ms,
            };
            entry.next_attempt_at = Some(now.saturating_add(effective_cooldown));
        }
    }

    pub fn record_probe_outcome(
        &self,
        key: &str,
        ok: bool,
        http_status: Option<u16>,
        error: Option<String>,
        retry_after_ms: Option<u64>,
    ) -> CircuitEntrySnapshotDto {
        let now = now_unix_ms();
        if let Ok(mut m) = self.metrics.lock() {
            m.total_requests += 1;
            if !ok {
                m.exhausted_failure_count += 1;
            }
            if retry_after_ms.unwrap_or(0) > 0 {
                m.retry_after_honored_count += 1;
            }
        }
        let mut guard = self.circuits.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard
            .entry(key.to_string())
            .or_insert_with(|| CircuitEntrySnapshotDto {
                key: key.to_string(),
                state: "closed".to_string(),
                consecutive_failures: 0,
                opened_at: None,
                next_attempt_at: None,
                last_error: None,
                last_status: None,
                last_success_at: None,
                last_failure_at: None,
                retry_after_until: None,
            });
        entry.last_status = http_status;
        if ok {
            entry.state = "closed".to_string();
            entry.consecutive_failures = 0;
            entry.opened_at = None;
            entry.next_attempt_at = None;
            entry.last_error = None;
            entry.last_success_at = Some(now);
            entry.retry_after_until = None;
        } else {
            entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
            entry.last_failure_at = Some(now);
            entry.last_error = error;
            if let Some(ra) = retry_after_ms.filter(|&v| v > 0) {
                entry.retry_after_until = Some(now.saturating_add(ra));
            }
            if entry.consecutive_failures >= CIRCUIT_FAILURE_THRESHOLD
                || http_status == Some(429)
            {
                entry.state = "open".to_string();
                entry.opened_at = Some(now);
                entry.next_attempt_at = Some(
                    now.saturating_add(retry_after_ms.unwrap_or(CIRCUIT_OPEN_MS).max(CIRCUIT_OPEN_MS)),
                );
            }
        }
        entry.clone()
    }

    pub fn clear_google_free_bypass(&self) {
        if let Ok(mut g) = self.google_free.lock() {
            g.bypass_until = 0;
            g.bypass_reason = None;
            for m in &mut g.mirrors {
                m.bypassed_until = None;
                m.consecutive_failures = 0;
                if m.status == "bypassed" {
                    m.status = "unknown".to_string();
                }
            }
        }
    }

    pub fn set_preferred_google_domain(&self, preferred_domain: &str) {
        if let Ok(mut g) = self.google_free.lock() {
            Self::ensure_google_mirrors_locked(&mut g, preferred_domain);
        }
    }

    pub fn reset_circuits(&self, key: Option<&str>) {
        let clean_key = key.map(str::trim).filter(|s| !s.is_empty());
        if let Ok(mut guard) = self.circuits.lock() {
            if let Some(k) = clean_key {
                guard.remove(k);
            } else {
                guard.clear();
            }
        }
        if let Ok(mut in_flight) = self.half_open_in_flight.lock() {
            if let Some(k) = clean_key {
                in_flight.remove(k);
            } else {
                in_flight.clear();
            }
        }
        self.pacer.reset(clean_key);
        if clean_key.is_none() || clean_key == Some("native:1") {
            self.clear_google_free_bypass();
        }
        if let Ok(mut prov) = self.providers.lock() {
            if let Some(k) = clean_key {
                prov.remove(k);
            } else {
                for rep in prov.values_mut() {
                    rep.circuit_state = "closed".to_string();
                    rep.retry_after_ms = None;
                    rep.retry_after_until = None;
                    if rep.status == "cooldown" {
                        rep.status = "unknown".to_string();
                    }
                }
            }
        }
    }

    fn ensure_google_mirrors_locked(guard: &mut GoogleFreeState, preferred_domain: &str) {
        let dom = sanitize_google_domain(preferred_domain);
        guard.preferred_domain = dom.clone();
        let primary_host = format!("translate.google.{dom}");
        if let Some(m) = guard.mirrors.iter_mut().find(|m| m.id == "google-primary") {
            if m.host != primary_host {
                m.host = primary_host;
                m.status = "unknown".to_string();
                m.bypassed_until = None;
                m.consecutive_failures = 0;
            }
        }
    }

    /// Evaluates whether Google Translate's free endpoints should currently be bypassed in favor
    /// of Bing/Microsoft Translator, or returns the healthiest available Google mirror host.
    pub fn should_bypass_google_free(&self, preferred_domain: &str) -> GoogleFreeBypassDecision {
        let now = now_unix_ms();
        let mut guard = self.google_free.lock().unwrap_or_else(|e| e.into_inner());
        Self::ensure_google_mirrors_locked(&mut guard, preferred_domain);

        if guard.bypass_until > now {
            return GoogleFreeBypassDecision {
                bypass: true,
                reason: guard
                    .bypass_reason
                    .clone()
                    .or_else(|| Some("Manual or automatic bypass active.".to_string())),
                until: Some(guard.bypass_until),
                recommended_host: None,
            };
        }

        let mut available: Vec<&GoogleFreeMirrorSnapshotDto> = guard
            .mirrors
            .iter()
            .filter(|m| m.bypassed_until.unwrap_or(0) <= now)
            .collect();

        if !available.is_empty() {
            available.sort_by(|a, b| {
                let rank = |s: &str| match s {
                    "healthy" => 0u8,
                    "unknown" => 1,
                    "degraded" => 2,
                    _ => 3,
                };
                rank(&a.status)
                    .cmp(&rank(&b.status))
                    .then_with(|| a.latency_ms.unwrap_or(9_999).cmp(&b.latency_ms.unwrap_or(9_999)))
            });
            return GoogleFreeBypassDecision {
                bypass: false,
                reason: None,
                until: None,
                recommended_host: Some(available[0].host.clone()),
            };
        }

        let soonest_until = guard
            .mirrors
            .iter()
            .filter_map(|m| m.bypassed_until)
            .filter(|&u| u > now)
            .min();
        let reason = guard
            .mirrors
            .iter()
            .find_map(|m| m.last_error.clone())
            .or_else(|| guard.bypass_reason.clone())
            .unwrap_or_else(|| "All Google free endpoints are in cooldown.".to_string());

        GoogleFreeBypassDecision {
            bypass: true,
            reason: Some(reason),
            until: soonest_until,
            recommended_host: None,
        }
    }

    pub fn record_google_free_success(&self, host: &str, latency_ms: u64, http_status: u16) {
        let clean = host.trim().to_ascii_lowercase();
        if clean.is_empty() {
            return;
        }
        let checked_at = iso_now_utc();
        let mut guard = self.google_free.lock().unwrap_or_else(|e| e.into_inner());
        let latency = latency_ms.max(1);
        if let Some(mirror) = guard
            .mirrors
            .iter_mut()
            .find(|m| m.host.eq_ignore_ascii_case(&clean))
        {
            mirror.consecutive_failures = 0;
            mirror.bypassed_until = None;
            mirror.last_error = None;
            mirror.http_status = Some(http_status);
            mirror.latency_ms = Some(latency);
            mirror.last_checked_at = Some(checked_at);
            mirror.status = if latency >= DEGRADED_LATENCY_MS {
                "degraded".to_string()
            } else {
                "healthy".to_string()
            };
        }
        guard.active_mirror_host = Some(clean);
        guard.last_latency_ms = Some(latency);
        guard.bypass_until = 0;
        guard.bypass_reason = None;
    }

    pub fn record_google_free_failure(
        &self,
        host: &str,
        reason: &str,
        http_status: Option<u16>,
        is_captcha_or_rate_limit: bool,
        retry_after_ms: Option<u64>,
    ) {
        let clean = host.trim().to_ascii_lowercase();
        let now = now_unix_ms();
        let checked_at = iso_now_utc();
        let mut guard = self.google_free.lock().unwrap_or_else(|e| e.into_inner());

        // Find exact host mirror, or default to primary mirror if a custom Google TLD was used
        let target_idx = guard
            .mirrors
            .iter()
            .position(|m| m.host.eq_ignore_ascii_case(&clean))
            .or_else(|| {
                if clean.starts_with("translate.google.") {
                    guard.mirrors.iter().position(|m| m.id == "google-primary")
                } else {
                    None
                }
            });

        if let Some(idx) = target_idx {
            let mirror = &mut guard.mirrors[idx];
            mirror.consecutive_failures = mirror.consecutive_failures.saturating_add(1);
            mirror.http_status = http_status;
            mirror.last_error = Some(reason.to_string());
            mirror.last_checked_at = Some(checked_at);

            let should_bypass_mirror = is_captcha_or_rate_limit
                || mirror.consecutive_failures >= GOOGLE_FREE_FAILURE_THRESHOLD;

            if should_bypass_mirror {
                let shift = mirror.consecutive_failures.saturating_sub(1).min(4);
                let escalating = BASE_BYPASS_COOLDOWN_MS
                    .saturating_mul(1u64 << shift)
                    .min(MAX_BYPASS_COOLDOWN_MS);
                let cooldown_ms = match retry_after_ms.filter(|&ms| ms > 0) {
                    Some(ra) => ra.clamp(5_000, MAX_BYPASS_COOLDOWN_MS),
                    None => escalating,
                };
                mirror.bypassed_until = Some(now.saturating_add(cooldown_ms));
                mirror.status = "bypassed".to_string();
            } else {
                mirror.status = "degraded".to_string();
            }
        }

        // If all mirrors are currently bypassed, escalate global bypass window
        let all_bypassed = !guard.mirrors.is_empty()
            && guard
                .mirrors
                .iter()
                .all(|m| m.bypassed_until.unwrap_or(0) > now);
        if all_bypassed {
            if let Some(soonest) = guard
                .mirrors
                .iter()
                .filter_map(|m| m.bypassed_until)
                .min()
            {
                guard.bypass_until = guard.bypass_until.max(soonest);
                guard.bypass_reason = Some(reason.to_string());
            }
        }
    }

    pub fn google_free_snapshot(&self) -> GoogleFreeHealthSnapshotDto {
        let now = now_unix_ms();
        let domain = self
            .google_free
            .lock()
            .map(|g| g.preferred_domain.clone())
            .unwrap_or_else(|_| "com".to_string());
        let decision = self.should_bypass_google_free(&domain);
        let guard = self.google_free.lock().unwrap_or_else(|e| e.into_inner());
        let mirrors: Vec<GoogleFreeMirrorSnapshotDto> = guard
            .mirrors
            .iter()
            .map(|m| {
                let mut snap = m.clone();
                let still_bypassed = snap.bypassed_until.unwrap_or(0) > now;
                if !still_bypassed {
                    snap.bypassed_until = None;
                    if snap.status == "bypassed" {
                        snap.status = "degraded".to_string();
                    }
                }
                snap
            })
            .collect();

        let active_mirror = decision
            .recommended_host
            .as_deref()
            .and_then(|host| mirrors.iter().find(|m| m.host.eq_ignore_ascii_case(host)));

        let status = if decision.bypass {
            "bypassed".to_string()
        } else if active_mirror.map(|m| m.status.as_str()) == Some("healthy") {
            "healthy".to_string()
        } else if mirrors
            .iter()
            .any(|m| m.status == "degraded" || m.status == "bypassed")
        {
            "degraded".to_string()
        } else {
            "unknown".to_string()
        };

        GoogleFreeHealthSnapshotDto {
            status,
            bypass_active: decision.bypass,
            bypass_reason: if decision.bypass {
                decision.reason
            } else {
                None
            },
            bypass_until: if decision.bypass {
                decision.until
            } else {
                None
            },
            active_mirror_host: decision.recommended_host.or_else(|| guard.active_mirror_host.clone()),
            last_probe_at: guard.last_probe_at.clone(),
            last_latency_ms: active_mirror
                .and_then(|m| m.latency_ms)
                .or(guard.last_latency_ms),
            mirrors,
        }
    }

    pub fn build_snapshot(
        &self,
        service_count: usize,
        language_count: usize,
        assets_ok: bool,
        server_latency_ms: u64,
        bing_auth: Option<BingAuthHealthSummaryDto>,
    ) -> SystemHealthSnapshotDto {
        let subsystems = vec![
            SubsystemHealthDto {
                id: "rust-core".to_string(),
                label: "Native Rust Engine (Tauri)".to_string(),
                status: "healthy".to_string(),
                detail: format!("Native execution without Express · v{APP_VERSION}"),
                latency_ms: Some(server_latency_ms.max(1)),
            },
            SubsystemHealthDto {
                id: "assets".to_string(),
                label: "Assets & Legacy Services".to_string(),
                status: if assets_ok && service_count > 0 {
                    "healthy".to_string()
                } else {
                    "degraded".to_string()
                },
                detail: format!("{service_count} services · {language_count} languages loaded"),
                latency_ms: None,
            },
            SubsystemHealthDto {
                id: "plugins".to_string(),
                label: "Plugin Registry & Ed25519".to_string(),
                status: "healthy".to_string(),
                detail: "Ed25519/SHA-256 cryptographic verification active in Rust".to_string(),
                latency_ms: None,
            },
        ];

        let now_ms = now_unix_ms();
        let circuits: Vec<CircuitEntrySnapshotDto> = self
            .circuits
            .lock()
            .map(|g| {
                g.values()
                    .map(|c| {
                        let mut snap = c.clone();
                        let ra_active = snap
                            .retry_after_until
                            .map(|u| u > now_ms)
                            .unwrap_or(false);
                        if !ra_active {
                            snap.retry_after_until = None;
                        }
                        if snap.state == "open"
                            && !ra_active
                            && snap
                                .next_attempt_at
                                .map(|n| now_ms >= n)
                                .unwrap_or(false)
                        {
                            snap.state = "half-open".to_string();
                        }
                        snap
                    })
                    .collect()
            })
            .unwrap_or_default();
        let retry_metrics = self
            .metrics
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let providers: Vec<ServiceHealthReportDto> = self
            .providers
            .lock()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();

        let status = aggregate_health(&subsystems, &providers);

        SystemHealthSnapshotDto {
            status,
            version: APP_VERSION.to_string(),
            checked_at: iso_now_utc(),
            uptime_sec: self.started_at.elapsed().as_secs(),
            server_latency_ms: server_latency_ms.max(1),
            runtime: "tauri-rust".to_string(),
            subsystems,
            circuits,
            retry_metrics,
            providers,
            google_free: self.google_free_snapshot(),
            bing_auth,
            host_timeouts: self.host_tracker.list_snapshots(),
            pacer: self.pacer.list_snapshots(),
        }
    }
}

fn aggregate_health(
    subsystems: &[SubsystemHealthDto],
    providers: &[ServiceHealthReportDto],
) -> String {
    if subsystems.iter().any(|s| s.status == "unhealthy") {
        return "unhealthy".to_string();
    }
    let sub_degraded = subsystems
        .iter()
        .any(|s| s.status == "degraded" || s.status == "cooldown");
    let prov_issue = providers
        .iter()
        .any(|p| matches!(p.status.as_str(), "unhealthy" | "degraded" | "cooldown"));
    if sub_degraded || prov_issue {
        "degraded".to_string()
    } else {
        "healthy".to_string()
    }
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn format_unix_ms_iso_utc(ms: u64) -> String {
    let secs = ms / 1_000;
    let millis = ms % 1_000;
    // Civil date conversion (Howard Hinnant algorithm) — zero chrono crate needed
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}.{millis:03}Z")
}

pub(crate) fn iso_now_utc() -> String {
    format_unix_ms_iso_utc(now_unix_ms())
}

/// Blocks cloud metadata endpoints, link-local ranges, and (unless `allow_loopback` is true)
/// local loopback addresses to prevent SSRF during outbound provider probes.
pub fn is_blocked_probe_host(host: &str, allow_loopback: bool) -> bool {
    let h = host
        .trim()
        .to_ascii_lowercase()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    if h.is_empty() {
        return true;
    }
    if matches!(
        h.as_str(),
        "169.254.169.254"
            | "metadata.google.internal"
            | "metadata.goog"
            | "100.100.100.200"
            | "0.0.0.0"
            | "::"
    ) {
        return true;
    }
    if h.starts_with("169.254.") || h.starts_with("fe80:") || h.starts_with("::ffff:169.254.") {
        return true;
    }
    let is_loopback =
        h == "localhost" || h.ends_with(".localhost") || h == "::1" || h.starts_with("127.");
    if is_loopback && !allow_loopback {
        return true;
    }
    false
}

pub fn validate_probe_url(raw_url: &str, allow_loopback: bool) -> Result<String, String> {
    let parsed = reqwest::Url::parse(raw_url.trim())
        .map_err(|_| "Invalid probe URL (use http:// or https://).".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// or https:// schemes are allowed.".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL has no valid hostname.".to_string())?;
    if is_blocked_probe_host(host, allow_loopback) {
        return Err(format!(
            "Target blocked by SSRF security policy ({host})."
        ));
    }
    Ok(parsed.to_string())
}

fn sanitize_google_domain(raw: &str) -> String {
    let cleaned = raw.trim().to_ascii_lowercase();
    let valid = !cleaned.is_empty()
        && cleaned.len() <= 6
        && cleaned
            .chars()
            .all(|c| c.is_ascii_lowercase() || c == '.')
        && !cleaned.starts_with('.')
        && !cleaned.ends_with('.')
        && !cleaned.contains("..");
    if valid {
        cleaned
    } else {
        "com".to_string()
    }
}

fn native_service_probe_url(
    service_id: i32,
    domain: &str,
    libretranslate_url: Option<&str>,
) -> Option<String> {
    let d = sanitize_google_domain(domain);
    match service_id {
        // 1: Google Translate
        1 => Some(
            "https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=hello"
                .to_string(),
        ),
        // 5: Microsoft Translator (Bing)
        5 => Some("https://www.bing.com/translator".to_string()),
        // 10: Google Search
        10 => Some(format!("https://www.google.{d}/")),
        // 11: Yandex Translate
        11 => Some("https://translate.yandex.com/".to_string()),
        // 12: PROMT.One (Online-Translator)
        12 => Some("https://www.online-translator.com/".to_string()),
        // 13: Babylon Translation
        13 => Some("https://translation.babylon-software.com/".to_string()),
        // 14: Wikipedia
        14 => Some(
            "https://en.wikipedia.org/w/api.php?action=query&meta=siteinfo&format=json".to_string(),
        ),
        // 17: Multitran
        17 => Some("https://www.multitran.com/".to_string()),
        // 18: ImTranslator
        18 => Some("https://imtranslator.net/".to_string()),
        // 19: WordReference
        19 => Some("https://www.wordreference.com/".to_string()),
        // 20: Babylon Dictionary
        20 => Some("https://dictionary.babylon-software.com/".to_string()),
        // 22: Reverso
        22 => Some("https://dictionary.reverso.net/".to_string()),
        // 24: Urban Dictionary
        24 => Some("https://www.urbandictionary.com/".to_string()),
        // 25: ABBYY Lingvo Live
        25 => Some("https://www.lingvolive.com/".to_string()),
        // 26: Youdao
        26 => Some("https://fanyi.youdao.com/".to_string()),
        // 28: Baidu Translate
        28 => Some("https://fanyi.baidu.com/".to_string()),
        // 29: Oxford Learner's Dictionary
        29 => Some("https://www.oxfordlearnersdictionaries.com/".to_string()),
        // 30: Naver Papago
        30 => Some("https://papago.naver.com/".to_string()),
        // 31: DeepL
        31 => Some("https://www2.deepl.com/jsonrpc".to_string()),
        // 32: MyMemory
        32 => Some("https://api.mymemory.translated.net/get?q=hello&langpair=en|pt".to_string()),
        // 33: LibreTranslate (custom validated URL or first public mirror)
        33 => {
            let custom_base = libretranslate_url
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .and_then(|raw| crate::libretranslate::validate_libretranslate_base_url(raw).ok());
            let base = custom_base.unwrap_or_else(|| {
                crate::libretranslate::DEFAULT_LIBRETRANSLATE_PUBLIC_MIRRORS[0].to_string()
            });
            Some(format!("{base}/languages"))
        }
        // Fail closed: unknown service IDs must never silently probe Google
        _ => None,
    }
}

fn build_ai_probe_target(svc: &AiServiceConfig) -> (String, bool) {
    let base = svc.base_url.trim().trim_end_matches('/');
    let provider_l = svc.provider.to_ascii_lowercase();
    let is_local = matches!(
        provider_l.as_str(),
        "ollama" | "lm-studio" | "lmstudio" | "openai-compatible" | "custom-http"
    ) || base.contains("localhost")
        || base.contains("127.0.0.1");

    let url = if provider_l == "ollama" {
        format!("{base}/api/tags")
    } else if base.ends_with("/v1") {
        format!("{base}/models")
    } else if base.contains("generativelanguage.googleapis.com") {
        if base.ends_with("/models") {
            base.to_string()
        } else {
            format!("{base}/models")
        }
    } else {
        base.to_string()
    };
    (url, is_local)
}

fn classify_status(ok: bool, latency_ms: Option<u64>, http_status: Option<u16>, circuit_state: &str) -> String {
    if circuit_state == "open" || http_status == Some(429) {
        return "cooldown".to_string();
    }
    if !ok {
        return "unhealthy".to_string();
    }
    if latency_ms.unwrap_or(0) >= DEGRADED_LATENCY_MS || circuit_state == "half-open" {
        return "degraded".to_string();
    }
    "healthy".to_string()
}

pub async fn probe_google_free_action(
    manager: &SystemHealthManager,
    action: &str,
    preferred_domain: &str,
    duration_sec: u64,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
) -> Result<GoogleFreeActionResponseDto, String> {
    let now = now_unix_ms();
    manager.set_preferred_google_domain(preferred_domain);
    match action {
        "bypass" => {
            let dur_ms = (duration_sec.clamp(15, 300)) * 1000;
            if let Ok(mut g) = manager.google_free.lock() {
                g.bypass_until = now.saturating_add(dur_ms);
                g.bypass_reason = Some("Manual bypass enabled by user.".to_string());
            }
            return Ok(GoogleFreeActionResponseDto {
                ok: true,
                google_free: manager.google_free_snapshot(),
            });
        }
        "clear-bypass" => {
            manager.clear_google_free_bypass();
            return Ok(GoogleFreeActionResponseDto {
                ok: true,
                google_free: manager.google_free_snapshot(),
            });
        }
        _ => {}
    }

    let domain = sanitize_google_domain(preferred_domain);
    let mirrors_spec = vec![
        (
            "googleapis",
            "translate.googleapis.com".to_string(),
            "https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=hello".to_string(),
        ),
        (
            "google-primary",
            format!("translate.google.{domain}"),
            format!("https://translate.google.{domain}/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=hello"),
        ),
        (
            "clients5",
            "clients5.google.com".to_string(),
            "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=pt&q=hello".to_string(),
        ),
    ];

    let client =
        build_http_client_for_internet(internet, proxy, None).map_err(|e| e.to_string())?;
    let mut updated_mirrors: Vec<GoogleFreeMirrorSnapshotDto> = Vec::with_capacity(mirrors_spec.len());
    let mut active_host: Option<String> = None;
    let mut best_latency: Option<u64> = None;
    let mut all_blocked = true;
    let mut last_block_reason: Option<String> = None;

    for (id, host, url) in mirrors_spec {
        let resolved_to = resolve_timeout_for_url(&url, &internet.host_timeouts, 7_000);
        let mirror_timeout_ms = resolved_to.timeout_ms.clamp(2_000, 30_000);
        let started = Instant::now();
        let checked_at = iso_now_utc();
        match client
            .get(&url)
            .timeout(Duration::from_millis(mirror_timeout_ms))
            .header(
                "User-Agent",
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
            )
            .send()
            .await
        {
            Ok(resp) => {
                let status = resp.status().as_u16();
                let ct = resp
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let body = resp.text().await.unwrap_or_default();
                let latency = started.elapsed().as_millis().max(1) as u64;
                manager.host_tracker().record(
                    &url,
                    latency,
                    false,
                    mirror_timeout_ms,
                    resolved_to.matched_rule_pattern.as_deref(),
                );
                let verdict = inspect_google_free_response(status, &ct, &body);

                if verdict.ok {
                    all_blocked = false;
                    if active_host.is_none() {
                        active_host = Some(host.clone());
                        best_latency = Some(latency);
                    }
                    updated_mirrors.push(GoogleFreeMirrorSnapshotDto {
                        id: id.to_string(),
                        host,
                        status: if latency >= DEGRADED_LATENCY_MS {
                            "degraded".to_string()
                        } else {
                            "healthy".to_string()
                        },
                        latency_ms: Some(latency),
                        http_status: Some(status),
                        consecutive_failures: 0,
                        bypassed_until: None,
                        last_checked_at: Some(checked_at),
                        last_error: None,
                    });
                } else {
                    let err_msg = verdict.reason;
                    last_block_reason = Some(err_msg.clone());
                    updated_mirrors.push(GoogleFreeMirrorSnapshotDto {
                        id: id.to_string(),
                        host,
                        status: "bypassed".to_string(),
                        latency_ms: Some(latency),
                        http_status: Some(status),
                        consecutive_failures: 1,
                        bypassed_until: Some(now.saturating_add(BASE_BYPASS_COOLDOWN_MS)),
                        last_checked_at: Some(checked_at),
                        last_error: Some(err_msg),
                    });
                }
            }
            Err(err) => {
                let latency = started.elapsed().as_millis().max(1) as u64;
                manager.host_tracker().record(
                    &url,
                    latency,
                    err.is_timeout(),
                    mirror_timeout_ms,
                    resolved_to.matched_rule_pattern.as_deref(),
                );
                let err_msg = format!("Falha de rede: {err}");
                last_block_reason = Some(err_msg.clone());
                updated_mirrors.push(GoogleFreeMirrorSnapshotDto {
                    id: id.to_string(),
                    host,
                    status: "degraded".to_string(),
                    latency_ms: None,
                    http_status: None,
                    consecutive_failures: 1,
                    bypassed_until: None,
                    last_checked_at: Some(checked_at),
                    last_error: Some(err_msg),
                });
            }
        }
    }

    if let Ok(mut g) = manager.google_free.lock() {
        g.mirrors = updated_mirrors;
        g.last_probe_at = Some(iso_now_utc());
        g.last_latency_ms = best_latency;
        if let Some(host) = active_host {
            g.active_mirror_host = Some(host);
            g.bypass_until = 0;
            g.bypass_reason = None;
        } else if all_blocked {
            g.bypass_until = now.saturating_add(BASE_BYPASS_COOLDOWN_MS.min(MAX_BYPASS_COOLDOWN_MS));
            g.bypass_reason = last_block_reason
                .or_else(|| Some("Todos os mirrors do Google Free falharam no probe.".to_string()));
        }
    }

    Ok(GoogleFreeActionResponseDto {
        ok: true,
        google_free: manager.google_free_snapshot(),
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn run_health_checks(
    manager: &SystemHealthManager,
    options: &Options,
    service_metas: &[ServiceMeta],
    language_count: usize,
    assets_ok: bool,
    native_service_ids: Option<Vec<i32>>,
    ai_service_ids: Option<Vec<String>>,
    bing_auth: Option<BingAuthHealthSummaryDto>,
) -> Result<HealthProbeResponseDto, String> {
    let started = Instant::now();
    let timeout_ms = options.internet.timeout.clamp(3_000, 12_000);
    let client = build_http_client_for_internet(&options.internet, &options.proxy, None)
        .map_err(|e| e.to_string())?;
    let preferred_domain = if options.advanced.preferred_domain.trim().is_empty() {
        "com".to_string()
    } else {
        options.advanced.preferred_domain.clone()
    };

    let target_native_ids: Vec<i32> = match native_service_ids {
        Some(ids) => ids,
        None => {
            let mut set: Vec<i32> = Vec::new();
            for id in options
                .general
                .active_services
                .iter()
                .chain(options.general.active_dictionary_services.iter())
            {
                if *id > 0 && *id < crate::ai_services::AI_SERVICE_ID_BASE && !set.contains(id) {
                    set.push(*id);
                }
            }
            set
        }
    };

    let target_ai_services: Vec<AiServiceConfig> = match ai_service_ids {
        Some(ids) => options
            .ai_services
            .services
            .iter()
            .filter(|s| ids.contains(&s.id))
            .cloned()
            .collect(),
        None => options
            .ai_services
            .services
            .iter()
            .filter(|s| s.enabled)
            .cloned()
            .collect(),
    };

    let mut probed: Vec<ServiceHealthReportDto> = Vec::new();

    for sid in target_native_ids {
        let meta = service_metas.iter().find(|m| m.id == sid);
        let label = meta
            .map(|m| m.name.clone())
            .unwrap_or_else(|| format!("Service #{sid}"));
        let detail = meta.map(|m| m.folder_name.clone());
        let key = format!("native:{sid}");
        let custom_lt = options.advanced.libre_translate_url.trim();
        let allow_local_probe = sid == 33 && !custom_lt.is_empty();
        let url = native_service_probe_url(
            sid,
            &preferred_domain,
            if custom_lt.is_empty() { None } else { Some(custom_lt) },
        );
        let p_started = Instant::now();
        let checked_at = iso_now_utc();

        let report = match url.and_then(|u| validate_probe_url(&u, allow_local_probe).ok()) {
            Some(valid_url) => {
                let host_to = resolve_timeout_for_url(
                    &valid_url,
                    &options.internet.host_timeouts,
                    timeout_ms,
                )
                .timeout_ms
                .clamp(2_000, 15_000);
                match client
                    .get(&valid_url)
                    .timeout(Duration::from_millis(host_to))
                    .send()
                    .await
                {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    let latency = p_started.elapsed().as_millis().max(1) as u64;
                    let ok = status < 400 || status == 405;
                    let retry_after_ms = extract_retry_after_ms(resp.headers(), now_unix_ms());
                    let circ = manager.record_probe_outcome(
                        &key,
                        ok,
                        Some(status),
                        if ok { None } else { Some(format!("HTTP {status}")) },
                        retry_after_ms,
                    );
                    let st = classify_status(ok, Some(latency), Some(status), &circ.state);
                    ServiceHealthReportDto {
                        service_key: key.clone(),
                        service_id: Some(sid),
                        ai_service_id: None,
                        label,
                        kind: "native".to_string(),
                        status: st,
                        latency_ms: Some(latency),
                        http_status: Some(status),
                        checked_at: checked_at.clone(),
                        last_success_at: if ok { Some(checked_at) } else { None },
                        consecutive_failures: circ.consecutive_failures,
                        retry_after_ms,
                        retry_after_until: circ.retry_after_until,
                        circuit_state: circ.state,
                        attempts: 1,
                        message: if ok {
                            format!("Reachable (HTTP {status} · {latency} ms)")
                        } else {
                            format!("Provider responded HTTP {status}")
                        },
                        detail,
                    }
                }
                Err(err) => {
                    let msg = format!("Connection error: {err}");
                    let circ = manager.record_probe_outcome(&key, false, None, Some(msg.clone()), None);
                    ServiceHealthReportDto {
                        service_key: key.clone(),
                        service_id: Some(sid),
                        ai_service_id: None,
                        label,
                        kind: "native".to_string(),
                        status: classify_status(false, None, None, &circ.state),
                        latency_ms: None,
                        http_status: None,
                        checked_at,
                        last_success_at: None,
                        consecutive_failures: circ.consecutive_failures,
                        retry_after_ms: None,
                        retry_after_until: circ.retry_after_until,
                        circuit_state: circ.state,
                        attempts: 1,
                        message: msg,
                        detail,
                    }
                }
                }
            }
            None => ServiceHealthReportDto {
                service_key: key.clone(),
                service_id: Some(sid),
                ai_service_id: None,
                label,
                kind: "native".to_string(),
                status: "unhealthy".to_string(),
                latency_ms: None,
                http_status: None,
                checked_at,
                last_success_at: None,
                consecutive_failures: 1,
                retry_after_ms: None,
                retry_after_until: None,
                circuit_state: "closed".to_string(),
                attempts: 0,
                message: "Verification URL unavailable or blocked.".to_string(),
                detail,
            },
        };
        if let Ok(mut g) = manager.providers.lock() {
            g.insert(key, report.clone());
        }
        probed.push(report);
    }

    for svc in target_ai_services {
        let key = format!("ai:{}", svc.id);
        let detail = if svc.model.trim().is_empty() {
            Some(svc.provider.clone())
        } else {
            Some(format!("{} · {}", svc.provider, svc.model))
        };
        let (probe_url, allow_loopback) = build_ai_probe_target(&svc);
        let p_started = Instant::now();
        let checked_at = iso_now_utc();

        let report = match validate_probe_url(&probe_url, allow_loopback) {
            Ok(valid_url) => {
                let host_to = resolve_timeout_for_url(
                    &valid_url,
                    &options.internet.host_timeouts,
                    timeout_ms,
                )
                .timeout_ms
                .clamp(2_000, 30_000);
                let mut req = client.get(&valid_url).timeout(Duration::from_millis(host_to));
                if !svc.api_key.trim().is_empty() {
                    match svc.auth_mode {
                        AiAuthMode::Bearer => {
                            req = req.header("Authorization", format!("Bearer {}", svc.api_key.trim()));
                        }
                        AiAuthMode::XApiKey => {
                            req = req.header("x-api-key", svc.api_key.trim());
                        }
                        AiAuthMode::ApiKey => {
                            req = req.header("api-key", svc.api_key.trim());
                        }
                        _ => {}
                    }
                }
                match req.send().await {
                    Ok(resp) => {
                        let status = resp.status().as_u16();
                        let latency = p_started.elapsed().as_millis().max(1) as u64;
                        let ok = status < 400 || status == 405;
                        let retry_after_ms = extract_retry_after_ms(resp.headers(), now_unix_ms());
                        let circ = manager.record_probe_outcome(
                            &key,
                            ok,
                            Some(status),
                            if ok { None } else { Some(format!("HTTP {status}")) },
                            retry_after_ms,
                        );
                        ServiceHealthReportDto {
                            service_key: key.clone(),
                            service_id: None,
                            ai_service_id: Some(svc.id.clone()),
                            label: svc.name.clone(),
                            kind: "ai".to_string(),
                            status: classify_status(ok, Some(latency), Some(status), &circ.state),
                            latency_ms: Some(latency),
                            http_status: Some(status),
                            checked_at: checked_at.clone(),
                            last_success_at: if ok { Some(checked_at) } else { None },
                            consecutive_failures: circ.consecutive_failures,
                            retry_after_ms,
                            retry_after_until: circ.retry_after_until,
                            circuit_state: circ.state,
                            attempts: 1,
                            message: if ok {
                                format!("AI endpoint reachable (HTTP {status} · {latency} ms)")
                            } else {
                                format!("AI endpoint returned HTTP {status}")
                            },
                            detail,
                        }
                    }
                    Err(err) => {
                        let msg = format!("AI provider network error: {err}");
                        let circ =
                            manager.record_probe_outcome(&key, false, None, Some(msg.clone()), None);
                        ServiceHealthReportDto {
                            service_key: key.clone(),
                            service_id: None,
                            ai_service_id: Some(svc.id.clone()),
                            label: svc.name.clone(),
                            kind: "ai".to_string(),
                            status: classify_status(false, None, None, &circ.state),
                            latency_ms: None,
                            http_status: None,
                            checked_at,
                            last_success_at: None,
                            consecutive_failures: circ.consecutive_failures,
                            retry_after_ms: None,
                            retry_after_until: circ.retry_after_until,
                            circuit_state: circ.state,
                            attempts: 1,
                            message: msg,
                            detail,
                        }
                    }
                }
            }
            Err(reason) => ServiceHealthReportDto {
                service_key: key.clone(),
                service_id: None,
                ai_service_id: Some(svc.id.clone()),
                label: svc.name.clone(),
                kind: "ai".to_string(),
                status: "unhealthy".to_string(),
                latency_ms: None,
                http_status: None,
                checked_at,
                last_success_at: None,
                consecutive_failures: 1,
                retry_after_ms: None,
                retry_after_until: None,
                circuit_state: "closed".to_string(),
                attempts: 0,
                message: reason,
                detail,
            },
        };
        if let Ok(mut g) = manager.providers.lock() {
            g.insert(key, report.clone());
        }
        probed.push(report);
    }

    let elapsed = started.elapsed().as_millis().max(1) as u64;
    let snapshot = manager.build_snapshot(
        service_metas.len(),
        language_count,
        assets_ok,
        elapsed,
        bing_auth,
    );

    Ok(HealthProbeResponseDto { snapshot, probed })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_ssrf_metadata_and_loopback_hosts() {
        assert!(is_blocked_probe_host("169.254.169.254", true));
        assert!(is_blocked_probe_host("metadata.google.internal", true));
        assert!(is_blocked_probe_host("127.0.0.1", false));
        assert!(!is_blocked_probe_host("127.0.0.1", true));
        assert!(!is_blocked_probe_host("api.openai.com", false));
    }

    #[test]
    fn builds_tauri_rust_health_snapshot() {
        let mgr = SystemHealthManager::new();
        mgr.host_tracker()
            .record("https://api.openai.com/v1/chat/completions", 240, false, 30_000, Some("api.openai.com"));
        let snap = mgr.build_snapshot(19, 76, true, 4, None);
        assert_eq!(snap.runtime, "tauri-rust");
        assert_eq!(snap.status, "healthy");
        assert!(!snap.subsystems.is_empty());
        assert_eq!(snap.host_timeouts.len(), 1);
        assert_eq!(snap.host_timeouts[0].host_key, "api.openai.com");
        assert_eq!(snap.host_timeouts[0].last_applied_timeout_ms, 30_000);
        assert!(snap.host_timeouts[0].last_seen_at.ends_with('Z'));
    }

    #[test]
    fn inspects_google_free_responses_for_captcha_and_valid_json() {
        let ok = inspect_google_free_response(
            200,
            "application/json",
            r#"[[["Olá","Hello",null,null,1]],null,"en"]"#,
        );
        assert!(ok.ok);
        assert!(!ok.is_captcha_or_blocked);

        let captcha = inspect_google_free_response(
            200,
            "text/html; charset=utf-8",
            "<!DOCTYPE html><html><body>sorry/index unusual traffic</body></html>",
        );
        assert!(!captcha.ok);
        assert!(captcha.is_captcha_or_blocked);

        let rl = inspect_google_free_response(429, "text/plain", "Too Many Requests");
        assert!(!rl.ok);
        assert!(rl.is_captcha_or_blocked);
    }

    #[test]
    fn google_free_fails_over_mirrors_then_activates_bypass() {
        let mgr = SystemHealthManager::new();
        assert!(!mgr.should_bypass_google_free("com").bypass);

        // Blocking primary mirror fails over to remaining healthy/unknown mirrors
        mgr.record_google_free_failure(
            "translate.googleapis.com",
            "CAPTCHA detected",
            Some(429),
            true,
            None,
        );
        let after_one = mgr.should_bypass_google_free("com");
        assert!(!after_one.bypass);
        assert_ne!(
            after_one.recommended_host.as_deref(),
            Some("translate.googleapis.com")
        );

        // Blocking remaining mirrors activates global Google→Bing bypass
        mgr.record_google_free_failure(
            "translate.google.com",
            "CAPTCHA detected",
            Some(429),
            true,
            None,
        );
        mgr.record_google_free_failure(
            "clients5.google.com",
            "CAPTCHA detected",
            Some(429),
            true,
            None,
        );
        let after_all = mgr.should_bypass_google_free("com");
        assert!(after_all.bypass);
        assert!(after_all.until.is_some());
        assert!(mgr.google_free_snapshot().bypass_active);

        // Success on any mirror clears bypass cleanly
        mgr.record_google_free_success("translate.googleapis.com", 120, 200);
        let recovered = mgr.should_bypass_google_free("com");
        assert!(!recovered.bypass);
        assert_eq!(
            recovered.recommended_host.as_deref(),
            Some("translate.googleapis.com")
        );
    }

    #[test]
    fn reset_circuits_clears_google_free_bypass_and_tracks_preferred_domain() {
        let mgr = SystemHealthManager::new();
        mgr.set_preferred_google_domain("com.br");
        assert!(mgr
            .google_free_snapshot()
            .mirrors
            .iter()
            .any(|m| m.host == "translate.google.com.br"));

        for host in [
            "translate.googleapis.com",
            "translate.google.com.br",
            "clients5.google.com",
        ] {
            mgr.record_google_free_failure(host, "429", Some(429), true, None);
        }
        assert!(mgr.should_bypass_google_free("com.br").bypass);

        // Resetting an unrelated service keeps Google bypass intact
        mgr.reset_circuits(Some("native:5"));
        assert!(mgr.should_bypass_google_free("com.br").bypass);

        // Resetting native:1 clears Google bypass
        mgr.reset_circuits(Some("native:1"));
        assert!(!mgr.should_bypass_google_free("com.br").bypass);
    }

    #[test]
    fn native_service_probe_url_covers_all_21_services_and_fails_closed_for_unknown() {
        let expected_hosts: &[(i32, &str)] = &[
            (1, "translate.googleapis.com"),
            (5, "www.bing.com"),
            (10, "www.google.com.br"),
            (11, "translate.yandex.com"),
            (12, "www.online-translator.com"),
            (13, "translation.babylon-software.com"),
            (14, "en.wikipedia.org"),
            (17, "www.multitran.com"),
            (18, "imtranslator.net"),
            (19, "www.wordreference.com"),
            (20, "dictionary.babylon-software.com"),
            (22, "dictionary.reverso.net"),
            (24, "www.urbandictionary.com"),
            (25, "www.lingvolive.com"),
            (26, "fanyi.youdao.com"),
            (28, "fanyi.baidu.com"),
            (29, "www.oxfordlearnersdictionaries.com"),
            (30, "papago.naver.com"),
            (31, "www2.deepl.com"),
            (32, "api.mymemory.translated.net"),
        ];

        for (sid, expected_host) in expected_hosts {
            let url = native_service_probe_url(*sid, "com.br", None)
                .unwrap_or_else(|| panic!("Missing probe URL for service #{sid}"));
            let parsed = reqwest::Url::parse(&url)
                .unwrap_or_else(|e| panic!("Invalid probe URL for service #{sid}: {e}"));
            assert_eq!(
                parsed.host_str(),
                Some(*expected_host),
                "Wrong probe host for service #{sid}"
            );
        }

        // Service 33 (LibreTranslate) respects custom validated URL and falls back to public mirror
        let lt_default = native_service_probe_url(33, "com", None).expect("LT default probe");
        assert!(lt_default.ends_with("/languages"));
        let lt_custom = native_service_probe_url(33, "com", Some("https://lt.example.org"))
            .expect("LT custom probe");
        assert_eq!(lt_custom, "https://lt.example.org/languages");

        // Unknown service IDs must fail closed (None), never fall back to Google
        assert_eq!(native_service_probe_url(999, "com", None), None);
        assert_eq!(native_service_probe_url(2, "com", None), None);
    }
}
