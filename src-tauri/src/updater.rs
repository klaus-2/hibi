use crate::config::{InternetOptions, ProxyOptions, UpdateOptions};
use crate::resilience::{
    execute_resilient_request, execute_resilient_stream, CancelToken, ResilienceContext,
    ResiliencePolicyConfig,
};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_url_with_fallback;
use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_GITHUB_REPO: &str = "klaus-2/hibi";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsInstallMode {
    CurrentUser,
    PerMachine,
}

impl WindowsInstallMode {
    pub fn as_str(self) -> &'static str {
        match self {
            WindowsInstallMode::CurrentUser => "current_user",
            WindowsInstallMode::PerMachine => "per_machine",
        }
    }
}

pub fn detect_windows_install_mode() -> WindowsInstallMode {
    match std::env::current_exe() {
        Ok(exe) => windows_install_mode_for_path(&exe),
        Err(_) => WindowsInstallMode::CurrentUser,
    }
}

pub fn windows_install_mode_for_path(exe: &Path) -> WindowsInstallMode {
    let mut current = exe.parent();
    while let Some(dir) = current {
        let name = dir
            .file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase());
        if matches!(
            name.as_deref(),
            Some("program files") | Some("program files (x86)")
        ) {
            return WindowsInstallMode::PerMachine;
        }
        current = dir.parent();
    }
    WindowsInstallMode::CurrentUser
}

pub fn updates_temp_dir() -> PathBuf {
    std::env::temp_dir().join("hibi-updates")
}

pub fn strip_windows_verbatim_prefix_str(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        if rest.len() >= 4 && rest[..4].eq_ignore_ascii_case(r"UNC\") {
            return format!(r"\\{}", &rest[4..]);
        }
        return rest.to_string();
    }
    raw.to_string()
}

pub fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    PathBuf::from(strip_windows_verbatim_prefix_str(&path.to_string_lossy()))
}

pub fn install_error_json_path_in(base_dir: &Path) -> PathBuf {
    base_dir.join("hibi-update-error.json")
}

pub fn install_error_log_path_in(base_dir: &Path) -> PathBuf {
    base_dir.join("hibi-update-error.log")
}

pub fn install_trace_log_path_in(base_dir: &Path) -> PathBuf {
    base_dir.join("hibi-update-trace.log")
}

pub fn install_msi_log_path_in(base_dir: &Path) -> PathBuf {
    base_dir.join("hibi-msi-install.log")
}

pub fn install_error_json_path() -> PathBuf {
    install_error_json_path_in(&updates_temp_dir())
}

pub fn install_error_log_path() -> PathBuf {
    install_error_log_path_in(&updates_temp_dir())
}

pub fn install_trace_log_path() -> PathBuf {
    install_trace_log_path_in(&updates_temp_dir())
}

pub fn install_msi_log_path() -> PathBuf {
    install_msi_log_path_in(&updates_temp_dir())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstallErrorRecord {
    pub code: String,
    #[serde(default)]
    pub exit_code: Option<i32>,
    pub message: String,
    #[serde(default)]
    pub installer_path: Option<String>,
    #[serde(default)]
    pub trace_log_path: Option<String>,
    #[serde(default)]
    pub msi_log_path: Option<String>,
    #[serde(default)]
    pub install_mode: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub target_version: Option<String>,
    #[serde(default)]
    pub timestamp: Option<String>,
}

pub fn parse_install_error_payload(raw: &str, base_dir: &Path) -> Option<InstallErrorRecord> {
    let trimmed = raw.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Ok(mut parsed) = serde_json::from_str::<InstallErrorRecord>(trimmed) {
        if parsed.code.trim().is_empty() {
            parsed.code = "UPDATE_INSTALLER_EXIT_FAILED".to_string();
        }
        if parsed.message.trim().is_empty() {
            parsed.message = match parsed.exit_code {
                Some(code) => format!("installer exited with code {code}"),
                None => "installer failed".to_string(),
            };
        }
        return Some(parsed);
    }

    let mut installer_path: Option<String> = None;
    let mut exit_code: Option<i32> = None;
    for part in trimmed.split(';') {
        let seg = part.trim();
        if let Some(val) = seg.strip_prefix("installer=") {
            let v = val.trim();
            if !v.is_empty() {
                installer_path = Some(strip_windows_verbatim_prefix_str(v));
            }
        } else if let Some(val) = seg.strip_prefix("exit=") {
            if let Ok(code) = val.trim().parse::<i32>() {
                exit_code = Some(code);
            }
        }
    }

    let code = match exit_code {
        Some(1223) | Some(1602) => "UPDATE_INSTALL_ELEVATION_CANCELLED",
        Some(-1) => "UPDATE_INSTALLER_NOT_STARTED",
        _ => "UPDATE_INSTALLER_EXIT_FAILED",
    };

    let trace_path = install_trace_log_path_in(base_dir);
    let msi_path = install_msi_log_path_in(base_dir);

    Some(InstallErrorRecord {
        code: code.to_string(),
        exit_code,
        message: trimmed.to_string(),
        installer_path,
        trace_log_path: trace_path
            .exists()
            .then(|| strip_windows_verbatim_prefix(&trace_path).to_string_lossy().to_string()),
        msi_log_path: msi_path
            .exists()
            .then(|| strip_windows_verbatim_prefix(&msi_path).to_string_lossy().to_string()),
        install_mode: None,
        kind: None,
        target_version: None,
        timestamp: None,
    })
}

pub fn clear_pending_install_error_in(base_dir: &Path) {
    let _ = fs::remove_file(install_error_json_path_in(base_dir));
    let _ = fs::remove_file(install_error_log_path_in(base_dir));
}

pub fn clear_pending_install_error() {
    clear_pending_install_error_in(&updates_temp_dir());
}

pub fn read_pending_install_error_in(
    base_dir: &Path,
    current_version: &str,
) -> Option<InstallErrorRecord> {
    let json_path = install_error_json_path_in(base_dir);
    let legacy_path = install_error_log_path_in(base_dir);
    let raw = fs::read_to_string(&json_path)
        .ok()
        .or_else(|| fs::read_to_string(&legacy_path).ok())?;
    let record = parse_install_error_payload(&raw, base_dir)?;
    if let Some(target_ver) = record.target_version.as_deref() {
        if !target_ver.trim().is_empty()
            && compare_semver(current_version, target_ver) != Ordering::Less
        {
            clear_pending_install_error_in(base_dir);
            return None;
        }
    }
    Some(record)
}

pub fn read_pending_install_error() -> Option<InstallErrorRecord> {
    read_pending_install_error_in(&updates_temp_dir(), APP_VERSION)
}
const LEGACY_GITHUB_REPO_ALIASES: &[(&str, &str)] = &[
    ("hibi-app/hibi", DEFAULT_GITHUB_REPO),
    ("hibi-translator/hibi", DEFAULT_GITHUB_REPO),
];

pub fn migrate_legacy_github_repo(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    LEGACY_GITHUB_REPO_ALIASES
        .iter()
        .find(|(legacy, _)| legacy.eq_ignore_ascii_case(trimmed))
        .map(|(_, canonical)| *canonical)
}
pub const ERR_UPDATE_DOWNLOAD_CANCELLED: &str =
    "[HIBI_ERR:UPDATE_DOWNLOAD_CANCELLED] Download cancelled by user.";
pub const ERR_UPDATE_DOWNLOAD_FAILED_PREFIX: &str = "[HIBI_ERR:UPDATE_DOWNLOAD_FAILED]";
pub const ERR_UPDATE_HTTP_STATUS_PREFIX: &str = "[HIBI_ERR:UPDATE_HTTP_STATUS]";
pub const ERR_UPDATE_GITHUB_CONNECT_FAILED_PREFIX: &str = "[HIBI_ERR:UPDATE_GITHUB_CONNECT_FAILED]";
pub const ERR_UPDATE_REPO_NOT_FOUND_PREFIX: &str = "[HIBI_ERR:UPDATE_REPO_NOT_FOUND]";
pub const ERR_UPDATE_RATE_LIMITED: &str =
    "[HIBI_ERR:UPDATE_RATE_LIMITED] GitHub API rate limit reached. Try again in a few minutes.";
pub const ERR_UPDATE_GITHUB_API_HTTP_PREFIX: &str = "[HIBI_ERR:UPDATE_GITHUB_API_HTTP]";
pub const ERR_UPDATE_GITHUB_API_INVALID_RESPONSE_PREFIX: &str =
    "[HIBI_ERR:UPDATE_GITHUB_API_INVALID_RESPONSE]";
pub const ERR_UPDATE_NO_CHECK_YET: &str =
    "[HIBI_ERR:UPDATE_NO_CHECK_YET] No update check has been performed yet.";
pub const ERR_UPDATE_ALREADY_LATEST: &str =
    "[HIBI_ERR:UPDATE_ALREADY_LATEST] Hibi is already on the latest version.";
pub const ERR_UPDATE_NO_COMPATIBLE_INSTALLER: &str =
    "[HIBI_ERR:UPDATE_NO_COMPATIBLE_INSTALLER] This release does not contain a compatible Windows installer on a trusted GitHub domain.";
pub const ERR_UPDATE_INVALID_ASSET_NAME: &str =
    "[HIBI_ERR:UPDATE_INVALID_ASSET_NAME] Invalid installer file name.";
pub const ERR_UPDATE_TEMP_DIR_FAILED_PREFIX: &str = "[HIBI_ERR:UPDATE_TEMP_DIR_FAILED]";
pub const ERR_UPDATE_PATH_OUTSIDE_DIR: &str =
    "[HIBI_ERR:UPDATE_PATH_OUTSIDE_DIR] Target path is outside the allowed directory.";
pub const ERR_UPDATE_REDIRECT_BLOCKED: &str =
    "[HIBI_ERR:UPDATE_REDIRECT_BLOCKED] Redirect blocked: download host is outside the trusted GitHub allowlist.";
pub const ERR_UPDATE_TEMP_FILE_FAILED_PREFIX: &str = "[HIBI_ERR:UPDATE_TEMP_FILE_FAILED]";
pub const ERR_UPDATE_DOWNLOAD_INTERRUPTED_PREFIX: &str = "[HIBI_ERR:UPDATE_DOWNLOAD_INTERRUPTED]";
pub const ERR_UPDATE_WRITE_INSTALLER_FAILED_PREFIX: &str =
    "[HIBI_ERR:UPDATE_WRITE_INSTALLER_FAILED]";
pub const ERR_UPDATE_FLUSH_INSTALLER_FAILED_PREFIX: &str =
    "[HIBI_ERR:UPDATE_FLUSH_INSTALLER_FAILED]";
pub const ERR_UPDATE_FILE_INCOMPLETE: &str =
    "[HIBI_ERR:UPDATE_FILE_INCOMPLETE] The downloaded file is incomplete or corrupted.";
pub const ERR_UPDATE_SHA256_MISMATCH: &str =
    "[HIBI_ERR:UPDATE_SHA256_MISMATCH] SHA-256 integrity verification failed. Download discarded.";
pub const ERR_UPDATE_SIGNATURE_URL_UNTRUSTED: &str =
    "[HIBI_ERR:UPDATE_SIGNATURE_URL_UNTRUSTED] Ed25519 signature URL is outside trusted GitHub hosts.";
pub const ERR_UPDATE_SIGNATURE_DOWNLOAD_FAILED_PREFIX: &str =
    "[HIBI_ERR:UPDATE_SIGNATURE_DOWNLOAD_FAILED]";
pub const ERR_UPDATE_SIGNATURE_HTTP_STATUS_PREFIX: &str = "[HIBI_ERR:UPDATE_SIGNATURE_HTTP_STATUS]";
pub const ERR_UPDATE_SIGNATURE_MANIFEST_INVALID_PREFIX: &str =
    "[HIBI_ERR:UPDATE_SIGNATURE_MANIFEST_INVALID]";
pub const ERR_UPDATE_CHECKSUM_MISSING_ENTRY: &str =
    "[HIBI_ERR:UPDATE_CHECKSUM_MISSING_ENTRY] SHA256SUMS.txt does not contain a valid hash for this installer.";
pub const ERR_UPDATE_SIGNATURE_MISSING_CHECKSUMS: &str =
    "[HIBI_ERR:UPDATE_SIGNATURE_MISSING_CHECKSUMS] Could not verify SHA256SUMS.txt.sig without a valid SHA256SUMS.txt.";
pub const ERR_UPDATE_SIGNATURE_REQUIRED_MISSING: &str =
    "[HIBI_ERR:UPDATE_SIGNATURE_REQUIRED_MISSING] Required Ed25519 cryptographic signature is missing from this release. Download discarded for security.";
pub const ERR_UPDATE_SAVE_INSTALLER_FAILED_PREFIX: &str = "[HIBI_ERR:UPDATE_SAVE_INSTALLER_FAILED]";
pub const ERR_UPDATE_INSTALLER_NOT_FOUND: &str =
    "[HIBI_ERR:UPDATE_INSTALLER_NOT_FOUND] Installer file not found on disk.";
pub const ERR_UPDATE_INSTALLER_INVALID_PATH_PREFIX: &str =
    "[HIBI_ERR:UPDATE_INSTALLER_INVALID_PATH]";
pub const ERR_UPDATE_INSTALLER_OUTSIDE_TEMP: &str =
    "[HIBI_ERR:UPDATE_INSTALLER_OUTSIDE_TEMP] Refused: installer is outside the temporary updates directory.";
pub const ERR_UPDATE_INSTALLER_UNSUPPORTED_FORMAT_PREFIX: &str =
    "[HIBI_ERR:UPDATE_INSTALLER_UNSUPPORTED_FORMAT]";
pub const ERR_UPDATE_INSTALL_SCRIPT_FAILED_PREFIX: &str = "[HIBI_ERR:UPDATE_INSTALL_SCRIPT_FAILED]";
pub const ERR_UPDATE_LAUNCH_INSTALLER_FAILED_PREFIX: &str =
    "[HIBI_ERR:UPDATE_LAUNCH_INSTALLER_FAILED]";
pub const ERR_UPDATE_INSTALL_ELEVATION_CANCELLED: &str =
    "[HIBI_ERR:UPDATE_INSTALL_ELEVATION_CANCELLED] Administrator permission (UAC) was cancelled or declined. Run the downloaded installer manually.";
pub const ERR_UPDATE_INSTALLER_NOT_STARTED_PREFIX: &str =
    "[HIBI_ERR:UPDATE_INSTALLER_NOT_STARTED]";
pub const ERR_UPDATE_INSTALLER_EXIT_FAILED_PREFIX: &str =
    "[HIBI_ERR:UPDATE_INSTALLER_EXIT_FAILED]";
pub const ERR_UPDATE_WINDOWS_ONLY: &str =
    "[HIBI_ERR:UPDATE_WINDOWS_ONLY] Native automatic installation is only available on Windows.";
pub const ERR_UPDATE_SIGNATURE_INVALID_B64_PREFIX: &str =
    "[HIBI_ERR:UPDATE_SIGNATURE_INVALID_B64]";
pub const ERR_UPDATE_SIGNATURE_INVALID_LEN: &str =
    "[HIBI_ERR:UPDATE_SIGNATURE_INVALID_LEN] Invalid Ed25519 signature length (expected 64 bytes).";
pub const ERR_UPDATE_SIGNATURE_MALFORMED_PREFIX: &str = "[HIBI_ERR:UPDATE_SIGNATURE_MALFORMED]";
pub const ERR_UPDATE_SIGNATURE_VERIFY_FAILED: &str =
    "[HIBI_ERR:UPDATE_SIGNATURE_VERIFY_FAILED] Ed25519 cryptographic verification failed (invalid signature).";
pub const ERR_UPDATE_MANIFEST_UNSUPPORTED_SCHEMA_PREFIX: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_UNSUPPORTED_SCHEMA]";
pub const ERR_UPDATE_MANIFEST_UNSUPPORTED_ALG_PREFIX: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_UNSUPPORTED_ALG]";
pub const ERR_UPDATE_MANIFEST_NO_ARTIFACTS: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_NO_ARTIFACTS] Signature manifest contains no artifacts.";
pub const ERR_UPDATE_MANIFEST_REPO_MISMATCH_PREFIX: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_REPO_MISMATCH]";
pub const ERR_UPDATE_MANIFEST_VERSION_MISMATCH_PREFIX: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_VERSION_MISMATCH]";
pub const ERR_UPDATE_MANIFEST_UNTRUSTED_KEY_PREFIX: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_UNTRUSTED_KEY]";
pub const ERR_UPDATE_MANIFEST_SUMS_MISMATCH: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_SUMS_MISMATCH] SHA256SUMS.txt digest does not match the Ed25519-signed manifest.";
pub const ERR_UPDATE_MANIFEST_ARTIFACT_MISSING_PREFIX: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_ARTIFACT_MISSING]";
pub const ERR_UPDATE_MANIFEST_SIZE_MISMATCH_PREFIX: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_SIZE_MISMATCH]";
pub const ERR_UPDATE_MANIFEST_SHA256_MISMATCH: &str =
    "[HIBI_ERR:UPDATE_MANIFEST_SHA256_MISMATCH] Installer SHA-256 does not match the Ed25519-signed manifest.";

pub const RELEASE_SIGNATURE_SCHEMA: &str = "hibi.release.sig/v1";
pub const RELEASE_MANIFEST_FILENAME: &str = "HIBI-RELEASE-SIGNATURES.json";
pub const SHA256SUMS_SIG_FILENAME: &str = "SHA256SUMS.txt.sig";
pub const OFFICIAL_RELEASE_KEY_ID: &str = "hibi-release-ed25519-2026";
pub const OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64: &str =
    "MCowBQYDK2VwAyEAFg9ARxccddufXDtxujH8PfdoxiI0VNMQK7bMlYwufuI=";

const ED25519_SPKI_DER_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

const ALLOWED_DOWNLOAD_HOSTS: &[&str] = &[
    "github.com",
    "api.github.com",
    "objects.githubusercontent.com",
    "github-releases.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubReleaseAsset {
    pub name: String,
    pub download_url: String,
    pub size: u64,
    pub content_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubReleaseEntry {
    pub version: String,
    pub tag_name: String,
    pub name: String,
    pub body: String,
    pub html_url: String,
    pub published_at: String,
    pub prerelease: bool,
    pub author_login: String,
    pub installer_asset: Option<GitHubReleaseAsset>,
    pub checksum_asset: Option<GitHubReleaseAsset>,
    pub signature_asset: Option<GitHubReleaseAsset>,
    pub assets: Vec<GitHubReleaseAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub download_url: String,
    pub release_url: String,
    pub release_name: String,
    pub changelog: String,
    pub published_at: String,
    pub prerelease: bool,
    pub asset_name: String,
    pub asset_size: u64,
    pub checksum_url: Option<String>,
    pub signature_url: Option<String>,
    pub repo: String,
    pub raw_response: String,
    pub update_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateStatus {
    pub state: String,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_name: Option<String>,
    pub changelog: Option<String>,
    pub release_url: Option<String>,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size: u64,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub progress_percent: u8,
    pub downloaded_path: Option<String>,
    pub sha256_verified: bool,
    pub ed25519_verified: bool,
    pub signature_key_id: Option<String>,
    pub signature_status: String,
    pub error: Option<String>,
    #[serde(default)]
    pub last_install_error: Option<InstallErrorRecord>,
    pub last_checked_at: Option<String>,
    pub auto_restart_pending: bool,
}

impl Default for AppUpdateStatus {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            current_version: APP_VERSION.to_string(),
            latest_version: None,
            release_name: None,
            changelog: None,
            release_url: None,
            published_at: None,
            asset_name: None,
            asset_size: 0,
            downloaded_bytes: 0,
            total_bytes: 0,
            progress_percent: 0,
            downloaded_path: None,
            sha256_verified: false,
            ed25519_verified: false,
            signature_key_id: None,
            signature_status: "unverified".to_string(),
            error: None,
            last_install_error: None,
            last_checked_at: None,
            auto_restart_pending: false,
        }
    }
}

pub struct UpdaterRuntime {
    pub status: Mutex<AppUpdateStatus>,
    pub latest_check: Mutex<Option<UpdateCheckResult>>,
    pub cached_releases: Mutex<Vec<GitHubReleaseEntry>>,
    pub cancel_download: AtomicBool,
    pub cancel_token: Mutex<CancelToken>,
    pub config_notify: Notify,
}

impl UpdaterRuntime {
    pub fn new() -> Self {
        Self {
            status: Mutex::new(AppUpdateStatus::default()),
            latest_check: Mutex::new(None),
            cached_releases: Mutex::new(Vec::new()),
            cancel_download: AtomicBool::new(false),
            cancel_token: Mutex::new(CancelToken::new()),
            config_notify: Notify::new(),
        }
    }

    pub fn begin_download_cancel_token(&self) -> CancelToken {
        self.cancel_download.store(false, AtomicOrdering::SeqCst);
        let fresh = CancelToken::new();
        if let Ok(mut guard) = self.cancel_token.lock() {
            *guard = fresh.clone();
        }
        fresh
    }

    pub fn request_cancel_download(&self) {
        self.cancel_download.store(true, AtomicOrdering::SeqCst);
        if let Ok(guard) = self.cancel_token.lock() {
            guard.cancel();
        }
    }

    pub fn snapshot(&self) -> AppUpdateStatus {
        self.status
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn update_with_sink<F, E>(&self, mutator: F, mut emit: E) -> AppUpdateStatus
    where
        F: FnOnce(&mut AppUpdateStatus),
        E: FnMut(&AppUpdateStatus),
    {
        let next = if let Ok(mut guard) = self.status.lock() {
            mutator(&mut guard);
            guard.clone()
        } else {
            AppUpdateStatus::default()
        };
        emit(&next);
        next
    }

    pub fn update_and_emit<F>(&self, app: &AppHandle, mutator: F) -> AppUpdateStatus
    where
        F: FnOnce(&mut AppUpdateStatus),
    {
        self.update_with_sink(mutator, |next| {
            let _ = app.emit("hibi://update-status", next);
        })
    }
}

pub fn sanitize_interval_minutes(raw: u32) -> u32 {
    match raw {
        30 | 60 | 360 | 1440 => raw,
        _ => 60,
    }
}

pub fn is_valid_github_repo(slug: &str) -> bool {
    let trimmed = slug.trim();
    if trimmed.is_empty() || trimmed.contains("..") {
        return false;
    }
    let mut parts = trimmed.split('/');
    let (Some(owner), Some(repo), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    if owner.is_empty() || repo.is_empty() || owner == "." || repo == "." {
        return false;
    }
    let valid_part = |p: &str| {
        p.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
    };
    valid_part(owner) && valid_part(repo)
}

pub fn normalize_github_repo(raw: &str) -> String {
    let mut cleaned = raw.trim().to_string();
    let lower = cleaned.to_ascii_lowercase();
    if lower.starts_with("https://github.com/") {
        cleaned = cleaned["https://github.com/".len()..].to_string();
    } else if lower.starts_with("http://github.com/") {
        cleaned = cleaned["http://github.com/".len()..].to_string();
    }
    if cleaned.to_ascii_lowercase().ends_with(".git") {
        cleaned.truncate(cleaned.len().saturating_sub(4));
    }
    let cleaned = cleaned.trim_matches('/');
    let segs: Vec<&str> = cleaned.split('/').filter(|s| !s.is_empty()).collect();
    if segs.len() >= 2 {
        let candidate = format!("{}/{}", segs[0], segs[1]);
        if is_valid_github_repo(&candidate) {
            if let Some(canonical) = migrate_legacy_github_repo(&candidate) {
                return canonical.to_string();
            }
            return candidate;
        }
    }
    DEFAULT_GITHUB_REPO.to_string()
}

pub fn is_allowed_github_download_url(raw_url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(raw_url.trim()) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let low = host.to_ascii_lowercase();
    ALLOWED_DOWNLOAD_HOSTS.iter().any(|h| *h == low)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSemver {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub prerelease: Vec<String>,
}

pub fn parse_semver(raw: &str) -> Option<ParsedSemver> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    if stripped.is_empty() {
        return None;
    }
    let without_build = stripped.split('+').next().unwrap_or(stripped);
    let (core, pre_str) = match without_build.split_once('-') {
        Some((c, p)) => (c, p),
        None => (without_build, ""),
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return None;
    }
    let mut nums = Vec::with_capacity(parts.len());
    for p in parts {
        if p.is_empty() || !p.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        nums.push(p.parse::<u64>().ok()?);
    }
    let prerelease = if pre_str.is_empty() {
        Vec::new()
    } else {
        pre_str
            .split('.')
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect()
    };
    Some(ParsedSemver {
        major: *nums.first().unwrap_or(&0),
        minor: *nums.get(1).unwrap_or(&0),
        patch: *nums.get(2).unwrap_or(&0),
        prerelease,
    })
}

pub fn compare_semver(a: &str, b: &str) -> Ordering {
    let (Some(pa), Some(pb)) = (parse_semver(a), parse_semver(b)) else {
        return a.trim().cmp(b.trim());
    };
    match pa.major.cmp(&pb.major) {
        Ordering::Equal => {}
        ord => return ord,
    }
    match pa.minor.cmp(&pb.minor) {
        Ordering::Equal => {}
        ord => return ord,
    }
    match pa.patch.cmp(&pb.patch) {
        Ordering::Equal => {}
        ord => return ord,
    }
    match (pa.prerelease.is_empty(), pb.prerelease.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => {
            let max_len = pa.prerelease.len().max(pb.prerelease.len());
            for i in 0..max_len {
                match (pa.prerelease.get(i), pb.prerelease.get(i)) {
                    (None, Some(_)) => return Ordering::Less,
                    (Some(_), None) => return Ordering::Greater,
                    (Some(sa), Some(sb)) => {
                        if sa == sb {
                            continue;
                        }
                        let na = sa.parse::<u64>().ok();
                        let nb = sb.parse::<u64>().ok();
                        let ord = match (na, nb) {
                            (Some(va), Some(vb)) => va.cmp(&vb),
                            (Some(_), None) => Ordering::Less,
                            (None, Some(_)) => Ordering::Greater,
                            (None, None) => sa.cmp(sb),
                        };
                        if ord != Ordering::Equal {
                            return ord;
                        }
                    }
                    (None, None) => break,
                }
            }
            Ordering::Equal
        }
    }
}

pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    compare_semver(candidate, current) == Ordering::Greater
}

fn score_windows_installer(asset: &GitHubReleaseAsset, mode: WindowsInstallMode) -> i32 {
    if !is_allowed_github_download_url(&asset.download_url) {
        return -1;
    }
    let name = asset.name.to_ascii_lowercase();
    if name.ends_with(".sig")
        || name.ends_with(".sha256")
        || name.ends_with(".txt")
        || name.ends_with(".json")
        || name.ends_with(".dmg")
        || name.ends_with(".appimage")
        || name.ends_with(".deb")
        || name.ends_with(".rpm")
        || name.ends_with(".tar.gz")
    {
        return -1;
    }

    let is_setup_exe =
        name.ends_with("-setup.exe") || (name.ends_with(".exe") && name.contains("setup"));
    let is_msi = name.ends_with(".msi");
    let is_zip = name.ends_with(".zip")
        && (name.contains("win") || name.contains("x64") || name.contains("hibi"));

    let mut score = match mode {
        WindowsInstallMode::PerMachine => {
            if is_msi {
                100
            } else if is_setup_exe {
                90
            } else if name.ends_with(".exe") {
                75
            } else if is_zip {
                40
            } else {
                return -1;
            }
        }
        WindowsInstallMode::CurrentUser => {
            if is_setup_exe {
                100
            } else if is_msi {
                90
            } else if name.ends_with(".exe") {
                75
            } else if is_zip {
                40
            } else {
                return -1;
            }
        }
    };

    if cfg!(target_arch = "aarch64") {
        if name.contains("arm64") || name.contains("aarch64") {
            score += 12;
        }
    } else if name.contains("x64") || name.contains("x86_64") || name.contains("amd64") {
        score += 12;
    } else if name.contains("arm64") {
        score -= 8;
    } else if name.contains("x86") || name.contains("i686") {
        score -= 4;
    }
    score
}

pub fn select_windows_installer_asset(
    assets: &[GitHubReleaseAsset],
    mode: WindowsInstallMode,
) -> Option<GitHubReleaseAsset> {
    assets
        .iter()
        .filter_map(|a| {
            let sc = score_windows_installer(a, mode);
            if sc >= 0 {
                Some((sc, a.clone()))
            } else {
                None
            }
        })
        .max_by_key(|(sc, _)| *sc)
        .map(|(_, a)| a)
}

pub fn find_checksum_asset(
    assets: &[GitHubReleaseAsset],
    installer_name: Option<&str>,
) -> Option<GitHubReleaseAsset> {
    let valid: Vec<&GitHubReleaseAsset> = assets
        .iter()
        .filter(|a| is_allowed_github_download_url(&a.download_url))
        .collect();
    if let Some(inst) = installer_name {
        let exact_name = format!("{}.sha256", inst.to_ascii_lowercase());
        if let Some(found) = valid
            .iter()
            .find(|a| a.name.to_ascii_lowercase() == exact_name)
        {
            return Some((*found).clone());
        }
    }
    valid
        .into_iter()
        .find(|a| {
            let low = a.name.to_ascii_lowercase();
            low == "sha256sums.txt"
                || low == "sha256sums"
                || low == "checksums.txt"
                || low.ends_with(".sha256")
        })
        .cloned()
}

pub fn parse_sha256_sums(text: &str, target_file: &str) -> Option<String> {
    let target_low = target_file.trim().to_ascii_lowercase();
    let non_empty_lines: Vec<&str> = text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect();

    for line in &non_empty_lines {
        let mut parts = line.split_whitespace();
        if let (Some(hash), Some(file_part)) = (parts.next(), parts.next()) {
            if hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()) {
                let fname = file_part
                    .trim_start_matches('*')
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or(file_part)
                    .to_ascii_lowercase();
                if fname == target_low {
                    return Some(hash.to_ascii_lowercase());
                }
            }
        }
    }
    if non_empty_lines.len() == 1 {
        let only = non_empty_lines[0];
        if only.len() == 64 && only.chars().all(|c| c.is_ascii_hexdigit()) {
            return Some(only.to_ascii_lowercase());
        }
    }
    None
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseArtifactSignature {
    pub name: String,
    pub size: u64,
    pub sha256: String,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseSignatureManifest {
    pub schema_version: String,
    pub algorithm: String,
    pub key_id: String,
    #[serde(default)]
    pub public_key_fingerprint: Option<String>,
    pub repo: String,
    pub tag: String,
    pub version: String,
    pub published_at: String,
    #[serde(default)]
    pub sha256_sums_file: Option<String>,
    pub sha256_sums_hash: String,
    #[serde(default)]
    pub sha256_sums_signature: Option<String>,
    pub artifacts: Vec<ReleaseArtifactSignature>,
    pub manifest_signature: String,
}

pub fn find_signature_asset(assets: &[GitHubReleaseAsset]) -> Option<GitHubReleaseAsset> {
    let valid: Vec<&GitHubReleaseAsset> = assets
        .iter()
        .filter(|a| is_allowed_github_download_url(&a.download_url))
        .collect();
    if let Some(manifest) = valid
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case(RELEASE_MANIFEST_FILENAME))
    {
        return Some((*manifest).clone());
    }
    valid
        .into_iter()
        .find(|a| a.name.eq_ignore_ascii_case(SHA256SUMS_SIG_FILENAME))
        .cloned()
}

pub fn decode_ed25519_spki_base64(spki_b64: &str) -> Result<VerifyingKey, String> {
    let clean: String = spki_b64.chars().filter(|c| !c.is_whitespace()).collect();
    let der = base64::engine::general_purpose::STANDARD
        .decode(&clean)
        .map_err(|e| format!("Invalid Ed25519 public key (Base64): {e}"))?;
    if der.len() != 44 || der[..12] != ED25519_SPKI_DER_PREFIX {
        return Err("Invalid Ed25519 public key SPKI DER format.".to_string());
    }
    let raw: [u8; 32] = der[12..44]
        .try_into()
        .map_err(|_| "Invalid Ed25519 public key length.".to_string())?;
    VerifyingKey::from_bytes(&raw)
        .map_err(|e| format!("Invalid Ed25519 public key: {e}"))
}

pub fn pinned_release_public_key_for(key_id: &str) -> Option<VerifyingKey> {
    if let Some(custom_b64) = option_env!("HIBI_RELEASE_PUBLIC_KEY_SPKI_B64") {
        let trimmed = custom_b64.trim();
        if !trimmed.is_empty() {
            let custom_id = option_env!("HIBI_RELEASE_KEY_ID")
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(OFFICIAL_RELEASE_KEY_ID);
            if key_id == custom_id {
                return decode_ed25519_spki_base64(trimmed).ok();
            }
        }
    }
    if key_id == OFFICIAL_RELEASE_KEY_ID {
        return decode_ed25519_spki_base64(OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64).ok();
    }
    None
}

pub fn active_default_release_key() -> Option<(String, VerifyingKey)> {
    if let Some(custom_b64) = option_env!("HIBI_RELEASE_PUBLIC_KEY_SPKI_B64") {
        let trimmed = custom_b64.trim();
        if !trimmed.is_empty() {
            let custom_id = option_env!("HIBI_RELEASE_KEY_ID")
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(OFFICIAL_RELEASE_KEY_ID);
            if let Ok(vk) = decode_ed25519_spki_base64(trimmed) {
                return Some((custom_id.to_string(), vk));
            }
        }
    }
    decode_ed25519_spki_base64(OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64)
        .ok()
        .map(|vk| (OFFICIAL_RELEASE_KEY_ID.to_string(), vk))
}

pub fn build_canonical_artifact_payload(
    key_id: &str,
    repo: &str,
    tag: &str,
    version: &str,
    name: &str,
    size: u64,
    sha256: &str,
) -> String {
    format!(
        "HIBI-ARTIFACT-SIG-V1\nkey_id={}\nrepo={}\ntag={}\nversion={}\nname={}\nsize={}\nsha256={}",
        key_id.trim(),
        repo.trim(),
        tag.trim(),
        version.trim(),
        name.trim(),
        size,
        sha256.trim().to_ascii_lowercase()
    )
}

pub fn build_canonical_manifest_payload(manifest: &ReleaseSignatureManifest) -> String {
    let mut sorted: Vec<&ReleaseArtifactSignature> = manifest.artifacts.iter().collect();
    sorted.sort_by(|a, b| a.name.cmp(&b.name));
    let mut lines = vec![
        "HIBI-RELEASE-SIG-V1".to_string(),
        format!("key_id={}", manifest.key_id.trim()),
        format!("repo={}", manifest.repo.trim()),
        format!("tag={}", manifest.tag.trim()),
        format!("version={}", manifest.version.trim()),
        format!("published_at={}", manifest.published_at.trim()),
        format!(
            "sha256sums_sha256={}",
            manifest.sha256_sums_hash.trim().to_ascii_lowercase()
        ),
    ];
    for art in sorted {
        lines.push(format!(
            "file={}|{}|{}",
            art.name.trim(),
            art.size,
            art.sha256.trim().to_ascii_lowercase()
        ));
    }
    lines.join("\n")
}

pub fn verify_ed25519_bytes(
    message: &[u8],
    signature_b64: &str,
    verifying_key: &VerifyingKey,
) -> Result<(), String> {
    let clean: String = signature_b64
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let sig_bytes = base64::engine::general_purpose::STANDARD
        .decode(&clean)
        .map_err(|e| {
            format!("{ERR_UPDATE_SIGNATURE_INVALID_B64_PREFIX} Invalid Ed25519 signature (Base64): {e}")
        })?;
    if sig_bytes.len() != 64 {
        return Err(ERR_UPDATE_SIGNATURE_INVALID_LEN.to_string());
    }
    let sig = Signature::from_slice(&sig_bytes).map_err(|e| {
        format!("{ERR_UPDATE_SIGNATURE_MALFORMED_PREFIX} Malformed Ed25519 signature: {e}")
    })?;
    verifying_key
        .verify_strict(message, &sig)
        .map_err(|_| ERR_UPDATE_SIGNATURE_VERIFY_FAILED.to_string())
}

pub fn verify_release_manifest_and_artifact<F>(
    manifest: &ReleaseSignatureManifest,
    artifact_name: &str,
    actual_sha256: &str,
    actual_size: u64,
    expected_repo: &str,
    expected_version: &str,
    downloaded_sums_bytes: Option<&[u8]>,
    key_lookup: F,
) -> Result<String, String>
where
    F: Fn(&str) -> Option<VerifyingKey>,
{
    if manifest.schema_version != RELEASE_SIGNATURE_SCHEMA {
        return Err(format!(
            "{ERR_UPDATE_MANIFEST_UNSUPPORTED_SCHEMA_PREFIX} Unsupported signature manifest schema version: '{}'.",
            manifest.schema_version
        ));
    }
    if manifest.algorithm != "Ed25519" {
        return Err(format!(
            "{ERR_UPDATE_MANIFEST_UNSUPPORTED_ALG_PREFIX} Unsupported signature algorithm: '{}'.",
            manifest.algorithm
        ));
    }
    if manifest.artifacts.is_empty() {
        return Err(ERR_UPDATE_MANIFEST_NO_ARTIFACTS.to_string());
    }
    if !manifest.repo.eq_ignore_ascii_case(expected_repo.trim()) {
        return Err(format!(
            "{ERR_UPDATE_MANIFEST_REPO_MISMATCH_PREFIX} Signed repository ('{}') does not match expected ('{}').",
            manifest.repo, expected_repo
        ));
    }
    let norm_manifest_ver = manifest
        .version
        .trim()
        .strip_prefix('v')
        .or_else(|| manifest.version.trim().strip_prefix('V'))
        .unwrap_or(manifest.version.trim());
    let norm_expected_ver = expected_version
        .trim()
        .strip_prefix('v')
        .or_else(|| expected_version.trim().strip_prefix('V'))
        .unwrap_or(expected_version.trim());
    if norm_manifest_ver != norm_expected_ver {
        return Err(format!(
            "{ERR_UPDATE_MANIFEST_VERSION_MISMATCH_PREFIX} Signed version ('{}') does not match expected version ('{}'). Possible downgrade attempt.",
            manifest.version, expected_version
        ));
    }

    let verifying_key = key_lookup(&manifest.key_id).ok_or_else(|| {
        format!(
            "{ERR_UPDATE_MANIFEST_UNTRUSTED_KEY_PREFIX} Ed25519 key '{}' is not recognized or trusted by Hibi's pinned key list.",
            manifest.key_id
        )
    })?;

    let canonical_manifest = build_canonical_manifest_payload(manifest);
    verify_ed25519_bytes(
        canonical_manifest.as_bytes(),
        &manifest.manifest_signature,
        &verifying_key,
    )?;

    if let Some(sums_bytes) = downloaded_sums_bytes {
        let mut h = Sha256::new();
        h.update(sums_bytes);
        let sums_hex = format!("{:x}", h.finalize());
        if !sums_hex.eq_ignore_ascii_case(manifest.sha256_sums_hash.trim()) {
            return Err(ERR_UPDATE_MANIFEST_SUMS_MISMATCH.to_string());
        }
        if let Some(sums_sig) = manifest.sha256_sums_signature.as_deref() {
            verify_ed25519_bytes(sums_bytes, sums_sig, &verifying_key)?;
        }
    }

    let entry = manifest
        .artifacts
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case(artifact_name.trim()))
        .ok_or_else(|| {
            format!(
                "{ERR_UPDATE_MANIFEST_ARTIFACT_MISSING_PREFIX} Installer '{}' is missing from the Ed25519-signed manifest.",
                artifact_name
            )
        })?;

    if entry.size != actual_size {
        return Err(format!(
            "{ERR_UPDATE_MANIFEST_SIZE_MISMATCH_PREFIX} Installer size does not match signed manifest ({actual_size} vs {}).",
            entry.size
        ));
    }
    if !entry.sha256.eq_ignore_ascii_case(actual_sha256.trim()) {
        return Err(ERR_UPDATE_MANIFEST_SHA256_MISMATCH.to_string());
    }

    let canonical_artifact = build_canonical_artifact_payload(
        &manifest.key_id,
        &manifest.repo,
        &manifest.tag,
        &manifest.version,
        &entry.name,
        entry.size,
        &entry.sha256,
    );
    verify_ed25519_bytes(
        canonical_artifact.as_bytes(),
        &entry.signature,
        &verifying_key,
    )?;

    Ok(manifest.key_id.clone())
}

#[derive(Debug, Deserialize)]
struct RawGhAuthor {
    login: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawGhAsset {
    name: Option<String>,
    browser_download_url: Option<String>,
    size: Option<u64>,
    content_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawGhRelease {
    tag_name: Option<String>,
    name: Option<String>,
    body: Option<String>,
    html_url: Option<String>,
    published_at: Option<String>,
    prerelease: Option<bool>,
    draft: Option<bool>,
    author: Option<RawGhAuthor>,
    assets: Option<Vec<RawGhAsset>>,
}

fn now_iso_utc() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{secs}")
}

pub async fn fetch_github_releases(
    repo: &str,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<Vec<GitHubReleaseEntry>, String> {
    let clean_repo = normalize_github_repo(repo);
    let url = format!("https://api.github.com/repos/{clean_repo}/releases?per_page=10");
    let fallback_timeout = internet.timeout.max(15_000);
    let (client, _) = build_http_client_for_url_with_fallback(
        &url,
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
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", format!("Hibi/{APP_VERSION}"))
        .header("X-GitHub-Api-Version", "2022-11-28");
    let resp = execute_resilient_request(
        &client,
        req,
        &resilience,
        "updater:github",
        Some("github"),
    )
    .await
    .map_err(|e| format!("{ERR_UPDATE_GITHUB_CONNECT_FAILED_PREFIX} Failed to connect to GitHub: {e}"))?;

    let status = resp.status;
    if status == 404 {
        return Err(format!(
            "{ERR_UPDATE_REPO_NOT_FOUND_PREFIX} GitHub repository '{clean_repo}' not found or has no published releases."
        ));
    }
    if status == 403 {
        return Err(ERR_UPDATE_RATE_LIMITED.to_string());
    }
    if !resp.is_success() {
        return Err(format!(
            "{ERR_UPDATE_GITHUB_API_HTTP_PREFIX} GitHub API returned HTTP {status}"
        ));
    }

    let raw_list: Vec<RawGhRelease> = serde_json::from_slice(&resp.bytes).map_err(|e| {
        format!("{ERR_UPDATE_GITHUB_API_INVALID_RESPONSE_PREFIX} Invalid GitHub API response: {e}")
    })?;

    let mut releases = Vec::new();
    for raw in raw_list {
        if raw.draft.unwrap_or(false) {
            continue;
        }
        let Some(tag_name) = raw.tag_name.map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
        else {
            continue;
        };
        let version = tag_name
            .strip_prefix('v')
            .or_else(|| tag_name.strip_prefix('V'))
            .unwrap_or(&tag_name)
            .to_string();
        let name = raw
            .name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| format!("Hibi {tag_name}"));
        let body = raw.body.unwrap_or_default().trim().to_string();
        let html_url = raw
            .html_url
            .unwrap_or_else(|| format!("https://github.com/{clean_repo}/releases/tag/{tag_name}"));
        let published_at = raw.published_at.unwrap_or_default();
        let prerelease = raw.prerelease.unwrap_or(false);
        let author_login = raw
            .author
            .and_then(|a| a.login)
            .unwrap_or_else(|| "hibi-bot".to_string());

        let mut assets = Vec::new();
        for a in raw.assets.unwrap_or_default() {
            let (Some(a_name), Some(dl_url)) = (a.name, a.browser_download_url) else {
                continue;
            };
            if a_name.trim().is_empty() || dl_url.trim().is_empty() {
                continue;
            }
            assets.push(GitHubReleaseAsset {
                name: a_name.trim().to_string(),
                download_url: dl_url.trim().to_string(),
                size: a.size.unwrap_or(0),
                content_type: a
                    .content_type
                    .unwrap_or_else(|| "application/octet-stream".to_string()),
            });
        }

        let installer_asset = select_windows_installer_asset(&assets, detect_windows_install_mode());
        let checksum_asset =
            find_checksum_asset(&assets, installer_asset.as_ref().map(|a| a.name.as_str()));
        let signature_asset = find_signature_asset(&assets);

        releases.push(GitHubReleaseEntry {
            version,
            tag_name,
            name,
            body,
            html_url,
            published_at,
            prerelease,
            author_login,
            installer_asset,
            checksum_asset,
            signature_asset,
            assets,
        });
    }

    releases.sort_by(|a, b| compare_semver(&b.version, &a.version));
    Ok(releases)
}

pub async fn check_github_updates(
    app: &AppHandle,
    runtime: &UpdaterRuntime,
    update_opts: &UpdateOptions,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<UpdateCheckResult, String> {
    let repo = normalize_github_repo(&update_opts.github_repo);
    runtime.update_and_emit(app, |st| {
        st.state = "checking".to_string();
        st.error = None;
    });

    let releases = match fetch_github_releases(&repo, internet, proxy, health).await {
        Ok(list) => list,
        Err(err) => {
            runtime.update_and_emit(app, |st| {
                st.state = "error".to_string();
                st.error = Some(err.clone());
                st.last_checked_at = Some(now_iso_utc());
            });
            return Err(err);
        }
    };

    if let Ok(mut guard) = runtime.cached_releases.lock() {
        *guard = releases.clone();
    }

    let latest = releases
        .iter()
        .find(|rel| update_opts.include_prereleases || !rel.prerelease);

    let checked_at = now_iso_utc();
    let result = match latest {
        Some(rel) => {
            let available = is_newer_version(&rel.version, APP_VERSION);
            UpdateCheckResult {
                current_version: APP_VERSION.to_string(),
                latest_version: rel.version.clone(),
                download_url: rel
                    .installer_asset
                    .as_ref()
                    .map(|a| a.download_url.clone())
                    .unwrap_or_else(|| rel.html_url.clone()),
                release_url: rel.html_url.clone(),
                release_name: rel.name.clone(),
                changelog: rel.body.clone(),
                published_at: rel.published_at.clone(),
                prerelease: rel.prerelease,
                asset_name: rel
                    .installer_asset
                    .as_ref()
                    .map(|a| a.name.clone())
                    .unwrap_or_default(),
                asset_size: rel.installer_asset.as_ref().map(|a| a.size).unwrap_or(0),
                checksum_url: rel.checksum_asset.as_ref().map(|a| a.download_url.clone()),
                signature_url: rel.signature_asset.as_ref().map(|a| a.download_url.clone()),
                repo: repo.clone(),
                raw_response: String::new(),
                update_available: available,
            }
        }
        None => UpdateCheckResult {
            current_version: APP_VERSION.to_string(),
            latest_version: APP_VERSION.to_string(),
            download_url: format!("https://github.com/{repo}/releases"),
            release_url: format!("https://github.com/{repo}/releases"),
            release_name: format!("Hibi v{APP_VERSION}"),
            changelog: String::new(),
            published_at: String::new(),
            prerelease: false,
            asset_name: String::new(),
            asset_size: 0,
            checksum_url: None,
            signature_url: None,
            repo: repo.clone(),
            raw_response: String::new(),
            update_available: false,
        },
    };

    if let Ok(mut guard) = runtime.latest_check.lock() {
        *guard = Some(result.clone());
    }

    runtime.update_and_emit(app, |st| {
        st.current_version = APP_VERSION.to_string();
        st.latest_version = Some(result.latest_version.clone());
        st.release_name = Some(result.release_name.clone());
        st.changelog = Some(result.changelog.clone());
        st.release_url = Some(result.release_url.clone());
        st.published_at = Some(result.published_at.clone());
        st.asset_name = if result.asset_name.is_empty() {
            None
        } else {
            Some(result.asset_name.clone())
        };
        st.asset_size = result.asset_size;
        st.last_checked_at = Some(checked_at);
        st.error = None;
        if result.update_available {
            let already_ready = st.state == "ready"
                && st
                    .downloaded_path
                    .as_ref()
                    .map(|p| Path::new(p).exists())
                    .unwrap_or(false);
            if !already_ready {
                st.state = "available".to_string();
                st.downloaded_bytes = 0;
                st.total_bytes = result.asset_size;
                st.progress_percent = 0;
                st.downloaded_path = None;
                st.sha256_verified = false;
                st.ed25519_verified = false;
                st.signature_key_id = None;
                st.signature_status = if result.signature_url.is_some() {
                    "unverified".to_string()
                } else {
                    "missing".to_string()
                };
            }
        } else {
            st.state = "up_to_date".to_string();
        }
    });

    Ok(result)
}

fn sanitize_path_component(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    cleaned.trim_matches('.').to_string()
}

async fn download_update_installer_with_hooks<E, K>(
    runtime: &UpdaterRuntime,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
    require_signature: bool,
    base_dir: &Path,
    url_allowed: fn(&str) -> bool,
    key_lookup: K,
    default_release_key: Option<(String, VerifyingKey)>,
    mut on_status: E,
) -> Result<AppUpdateStatus, String>
where
    E: FnMut(&AppUpdateStatus),
    K: Fn(&str) -> Option<VerifyingKey>,
{
    let check = runtime
        .latest_check
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| ERR_UPDATE_NO_CHECK_YET.to_string())?;

    if !check.update_available {
        return Err(ERR_UPDATE_ALREADY_LATEST.to_string());
    }
    if check.asset_name.is_empty() || !url_allowed(&check.download_url) {
        return Err(ERR_UPDATE_NO_COMPATIBLE_INSTALLER.to_string());
    }

    let cancel_token = runtime.begin_download_cancel_token();

    let safe_ver = sanitize_path_component(&check.latest_version);
    let safe_file = sanitize_path_component(&check.asset_name);
    if safe_ver.is_empty() || safe_file.is_empty() {
        return Err(ERR_UPDATE_INVALID_ASSET_NAME.to_string());
    }

    let ver_dir = base_dir.join(format!("v{safe_ver}"));
    fs::create_dir_all(&ver_dir).map_err(|e| {
        format!("{ERR_UPDATE_TEMP_DIR_FAILED_PREFIX} Failed to prepare temporary directory: {e}")
    })?;

    let target_path = ver_dir.join(&safe_file);
    let partial_path = ver_dir.join(format!("{safe_file}.part"));
    if !target_path.starts_with(base_dir) || !partial_path.starts_with(base_dir) {
        return Err(ERR_UPDATE_PATH_OUTSIDE_DIR.to_string());
    }

    runtime.update_with_sink(
        |st| {
            st.state = "downloading".to_string();
            st.error = None;
            st.downloaded_bytes = 0;
            st.total_bytes = check.asset_size;
            st.progress_percent = 0;
            st.sha256_verified = false;
            st.ed25519_verified = false;
            st.signature_key_id = None;
            st.signature_status = "unverified".to_string();
        },
        &mut on_status,
    );

    let (client, _) = build_http_client_for_url_with_fallback(
        &check.download_url,
        internet,
        proxy,
        internet.timeout.max(300_000),
    )
    .map_err(|e| e.to_string())?;
    let resilience = ResilienceContext::from_internet(internet, Arc::clone(health));
    let dl_req = client
        .get(&check.download_url)
        .header("User-Agent", format!("Hibi/{APP_VERSION}"));
    let mut stream = execute_resilient_stream(
        &client,
        dl_req,
        &resilience,
        "updater:download",
        Some("github"),
        Some(300_000),
        Some(&cancel_token),
    )
    .await
    .map_err(|e| {
        if e.is_cancelled() {
            runtime.update_with_sink(
                |st| {
                    st.state = "available".to_string();
                    st.downloaded_bytes = 0;
                    st.progress_percent = 0;
                    st.error = None;
                },
                &mut on_status,
            );
            return ERR_UPDATE_DOWNLOAD_CANCELLED.to_string();
        }
        let msg = format!("{ERR_UPDATE_DOWNLOAD_FAILED_PREFIX} Error downloading update: {e}");
        runtime.update_with_sink(
            |st| {
                st.state = "error".to_string();
                st.error = Some(msg.clone());
            },
            &mut on_status,
        );
        msg
    })?;

    if !stream.is_success() {
        let msg = format!("{ERR_UPDATE_HTTP_STATUS_PREFIX} Download failed with HTTP {}", stream.status);
        runtime.update_with_sink(
            |st| {
                st.state = "error".to_string();
                st.error = Some(msg.clone());
            },
            &mut on_status,
        );
        return Err(msg);
    }

    if !url_allowed(&stream.final_url) {
        let msg = ERR_UPDATE_REDIRECT_BLOCKED.to_string();
        runtime.update_with_sink(
            |st| {
                st.state = "error".to_string();
                st.error = Some(msg.clone());
            },
            &mut on_status,
        );
        return Err(msg);
    }

    let total_bytes = stream.response.content_length().unwrap_or(check.asset_size);
    let mut file = File::create(&partial_path).map_err(|e| {
        format!("{ERR_UPDATE_TEMP_FILE_FAILED_PREFIX} Failed to create temporary file: {e}")
    })?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_reported_pct: u8 = 0;

    loop {
        let next_chunk = tokio::select! {
            biased;
            _ = cancel_token.cancelled() => {
                drop(file);
                let _ = fs::remove_file(&partial_path);
                runtime.update_with_sink(
                    |st| {
                        st.state = "available".to_string();
                        st.downloaded_bytes = 0;
                        st.progress_percent = 0;
                        st.error = None;
                    },
                    &mut on_status,
                );
                return Err(ERR_UPDATE_DOWNLOAD_CANCELLED.to_string());
            }
            res = stream.response.chunk() => match res {
                Ok(chunk) => chunk,
                Err(e) => {
                    drop(file);
                    let _ = fs::remove_file(&partial_path);
                    let msg = format!("{ERR_UPDATE_DOWNLOAD_INTERRUPTED_PREFIX} Interrupted during download: {e}");
                    runtime.update_with_sink(
                        |st| {
                            st.state = "error".to_string();
                            st.error = Some(msg.clone());
                        },
                        &mut on_status,
                    );
                    return Err(msg);
                }
            },
        };

        let Some(chunk) = next_chunk else {
            break;
        };

        if cancel_token.is_cancelled() || runtime.cancel_download.load(AtomicOrdering::SeqCst) {
            drop(file);
            let _ = fs::remove_file(&partial_path);
            runtime.update_with_sink(
                |st| {
                    st.state = "available".to_string();
                    st.downloaded_bytes = 0;
                    st.progress_percent = 0;
                    st.error = None;
                },
                &mut on_status,
            );
            return Err(ERR_UPDATE_DOWNLOAD_CANCELLED.to_string());
        }

        if let Err(e) = file.write_all(&chunk) {
            drop(file);
            let _ = fs::remove_file(&partial_path);
            let msg = format!("{ERR_UPDATE_WRITE_INSTALLER_FAILED_PREFIX} Failed to write installer: {e}");
            runtime.update_with_sink(
                |st| {
                    st.state = "error".to_string();
                    st.error = Some(msg.clone());
                },
                &mut on_status,
            );
            return Err(msg);
        }
        hasher.update(&chunk);
        downloaded = downloaded.saturating_add(chunk.len() as u64);

        let pct: u8 = if total_bytes > 0 {
            ((downloaded.saturating_mul(100)) / total_bytes).min(100) as u8
        } else {
            0
        };
        if pct >= last_reported_pct.saturating_add(2) || downloaded == total_bytes {
            last_reported_pct = pct;
            runtime.update_with_sink(
                |st| {
                    st.state = "downloading".to_string();
                    st.downloaded_bytes = downloaded;
                    st.total_bytes = total_bytes;
                    st.progress_percent = pct;
                },
                &mut on_status,
            );
        }
    }

    drop(stream);

    file.flush().map_err(|e| {
        format!("{ERR_UPDATE_FLUSH_INSTALLER_FAILED_PREFIX} Failed to finish writing installer: {e}")
    })?;
    drop(file);

    if downloaded == 0 || (check.asset_size > 0 && downloaded != check.asset_size) {
        let _ = fs::remove_file(&partial_path);
        let msg = ERR_UPDATE_FILE_INCOMPLETE.to_string();
        runtime.update_with_sink(
            |st| {
                st.state = "error".to_string();
                st.error = Some(msg.clone());
            },
            &mut on_status,
        );
        return Err(msg);
    }

    let computed_sha256 = format!("{:x}", hasher.finalize());
    let mut sha_verified = false;
    let mut downloaded_sums_bytes: Option<Vec<u8>> = None;

    if let Some(checksum_url) = check.checksum_url.as_ref() {
        if url_allowed(checksum_url) {
            let sum_req = client
                .get(checksum_url)
                .header("User-Agent", format!("Hibi/{APP_VERSION}"));
            if let Ok(sum_resp) = execute_resilient_request(
                &client,
                sum_req,
                &resilience,
                "updater:github",
                Some("github"),
            )
            .await
            {
                if sum_resp.is_success() && url_allowed(&sum_resp.final_url) {
                    let sum_bytes = sum_resp.bytes;
                    let sum_text = String::from_utf8_lossy(&sum_bytes);
                    if let Some(expected_hash) = parse_sha256_sums(&sum_text, &check.asset_name) {
                        if expected_hash != computed_sha256 {
                            let _ = fs::remove_file(&partial_path);
                            let msg = ERR_UPDATE_SHA256_MISMATCH.to_string();
                            runtime.update_with_sink(
                                |st| {
                                    st.state = "error".to_string();
                                    st.signature_status = "invalid".to_string();
                                    st.error = Some(msg.clone());
                                },
                                &mut on_status,
                            );
                            return Err(msg);
                        }
                        sha_verified = true;
                    }
                    downloaded_sums_bytes = Some(sum_bytes);
                }
            }
        }
    }

    let mut ed25519_verified = false;
    let mut verified_key_id: Option<String> = None;
    let mut signature_status = "missing".to_string();

    if let Some(sig_url) = check.signature_url.as_ref() {
        if !url_allowed(sig_url) {
            let _ = fs::remove_file(&partial_path);
            let msg = ERR_UPDATE_SIGNATURE_URL_UNTRUSTED.to_string();
            runtime.update_with_sink(
                |st| {
                    st.state = "error".to_string();
                    st.signature_status = "invalid".to_string();
                    st.error = Some(msg.clone());
                },
                &mut on_status,
            );
            return Err(msg);
        }

        let sig_req = client
            .get(sig_url)
            .header("User-Agent", format!("Hibi/{APP_VERSION}"));
        let sig_resp = execute_resilient_request(
            &client,
            sig_req,
            &resilience,
            "updater:github",
            Some("github"),
        )
        .await
        .map_err(|e| {
            let _ = fs::remove_file(&partial_path);
            let msg = format!("{ERR_UPDATE_SIGNATURE_DOWNLOAD_FAILED_PREFIX} Failed to download release Ed25519 signature: {e}");
            runtime.update_with_sink(
                |st| {
                    st.state = "error".to_string();
                    st.signature_status = "invalid".to_string();
                    st.error = Some(msg.clone());
                },
                &mut on_status,
            );
            msg
        })?;

        if !sig_resp.is_success() || !url_allowed(&sig_resp.final_url) {
            let _ = fs::remove_file(&partial_path);
            let msg = format!(
                "{ERR_UPDATE_SIGNATURE_HTTP_STATUS_PREFIX} Could not download Ed25519 signature file (HTTP {}).",
                sig_resp.status
            );
            runtime.update_with_sink(
                |st| {
                    st.state = "error".to_string();
                    st.signature_status = "invalid".to_string();
                    st.error = Some(msg.clone());
                },
                &mut on_status,
            );
            return Err(msg);
        }

        let sig_body = sig_resp.text_lossy();

        let is_manifest_json = sig_url
            .to_ascii_lowercase()
            .ends_with(".json");

        if is_manifest_json {
            let manifest: ReleaseSignatureManifest = serde_json::from_str(&sig_body).map_err(|e| {
                let _ = fs::remove_file(&partial_path);
                let msg = format!("{ERR_UPDATE_SIGNATURE_MANIFEST_INVALID_PREFIX} Invalid HIBI-RELEASE-SIGNATURES.json manifest: {e}");
                runtime.update_with_sink(
                    |st| {
                        st.state = "error".to_string();
                        st.signature_status = "invalid".to_string();
                        st.error = Some(msg.clone());
                    },
                    &mut on_status,
                );
                msg
            })?;

            match verify_release_manifest_and_artifact(
                &manifest,
                &check.asset_name,
                &computed_sha256,
                downloaded,
                &check.repo,
                &check.latest_version,
                downloaded_sums_bytes.as_deref(),
                key_lookup,
            ) {
                Ok(key_id) => {
                    ed25519_verified = true;
                    sha_verified = true;
                    verified_key_id = Some(key_id);
                    signature_status = "verified".to_string();
                }
                Err(reason) => {
                    let _ = fs::remove_file(&partial_path);
                    runtime.update_with_sink(
                        |st| {
                            st.state = "error".to_string();
                            st.sha256_verified = false;
                            st.ed25519_verified = false;
                            st.signature_status = "invalid".to_string();
                            st.error = Some(reason.clone());
                        },
                        &mut on_status,
                    );
                    return Err(reason);
                }
            }
        } else if let (Some(sums_bytes), Some((key_id, vk))) =
            (downloaded_sums_bytes.as_deref(), default_release_key)
        {
            if !sha_verified {
                let _ = fs::remove_file(&partial_path);
                let msg = ERR_UPDATE_CHECKSUM_MISSING_ENTRY.to_string();
                runtime.update_with_sink(
                    |st| {
                        st.state = "error".to_string();
                        st.signature_status = "invalid".to_string();
                        st.error = Some(msg.clone());
                    },
                    &mut on_status,
                );
                return Err(msg);
            }
            if let Err(reason) = verify_ed25519_bytes(sums_bytes, &sig_body, &vk) {
                let _ = fs::remove_file(&partial_path);
                runtime.update_with_sink(
                    |st| {
                        st.state = "error".to_string();
                        st.sha256_verified = false;
                        st.ed25519_verified = false;
                        st.signature_status = "invalid".to_string();
                        st.error = Some(reason.clone());
                    },
                    &mut on_status,
                );
                return Err(reason);
            }
            ed25519_verified = true;
            verified_key_id = Some(key_id);
            signature_status = "verified".to_string();
        } else {
            let _ = fs::remove_file(&partial_path);
            let msg = ERR_UPDATE_SIGNATURE_MISSING_CHECKSUMS.to_string();
            runtime.update_with_sink(
                |st| {
                    st.state = "error".to_string();
                    st.signature_status = "invalid".to_string();
                    st.error = Some(msg.clone());
                },
                &mut on_status,
            );
            return Err(msg);
        }
    }

    if require_signature && !ed25519_verified {
        let _ = fs::remove_file(&partial_path);
        let msg = ERR_UPDATE_SIGNATURE_REQUIRED_MISSING.to_string();
        runtime.update_with_sink(
            |st| {
                st.state = "error".to_string();
                st.sha256_verified = sha_verified;
                st.ed25519_verified = false;
                st.signature_key_id = None;
                st.signature_status = "missing".to_string();
                st.error = Some(msg.clone());
            },
            &mut on_status,
        );
        return Err(msg);
    }

    if target_path.exists() {
        let _ = fs::remove_file(&target_path);
    }
    fs::rename(&partial_path, &target_path).map_err(|e| {
        format!("{ERR_UPDATE_SAVE_INSTALLER_FAILED_PREFIX} Failed to save verified installer: {e}")
    })?;

    let final_path_str = target_path.to_string_lossy().to_string();
    let updated = runtime.update_with_sink(
        |st| {
            st.state = "ready".to_string();
            st.downloaded_bytes = downloaded;
            st.total_bytes = total_bytes.max(downloaded);
            st.progress_percent = 100;
            st.downloaded_path = Some(final_path_str.clone());
            st.sha256_verified = sha_verified;
            st.ed25519_verified = ed25519_verified;
            st.signature_key_id = verified_key_id.clone();
            st.signature_status = signature_status.clone();
            st.error = None;
        },
        &mut on_status,
    );

    Ok(updated)
}

pub async fn download_update_installer(
    app: &AppHandle,
    runtime: &UpdaterRuntime,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
    require_signature: bool,
) -> Result<AppUpdateStatus, String> {
    let base_dir = std::env::temp_dir().join("hibi-updates");
    download_update_installer_with_hooks(
        runtime,
        internet,
        proxy,
        health,
        require_signature,
        &base_dir,
        is_allowed_github_download_url,
        pinned_release_public_key_for,
        active_default_release_key(),
        |next| {
            let _ = app.emit("hibi://update-status", next);
        },
    )
    .await
}

pub fn build_windows_update_helper_script() -> &'static str {
    r#"param(
  [int]$AppPid = 0,
  [string]$InstallerPath = '',
  [string]$RelaunchExe = '',
  [string]$Kind = '',
  [int]$SilentMode = 0,
  [string]$InstallMode = 'current_user',
  [string]$TargetVersion = '',
  [string]$ErrorLog = '',
  [string]$TraceLog = '',
  [string]$MsiLog = ''
)
$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Trace([string]$Step, [string]$Detail) {
  if (-not $TraceLog) { return }
  try {
    $ts = [DateTime]::UtcNow.ToString('o')
    $line = "[$ts] [$Step] $Detail" + [Environment]::NewLine
    [System.IO.File]::AppendAllText($TraceLog, $line, $utf8NoBom)
  } catch {}
}

function Format-QuotedArg([string]$Value) {
  if ($null -eq $Value) { return '""' }
  return '"' + ($Value -replace '"', '""') + '"'
}

function Write-InstallError([string]$Code, [int]$ExitCode, [string]$Message) {
  if (-not $ErrorLog) { return }
  try {
    $payload = [ordered]@{
      code = $Code
      exitCode = $ExitCode
      message = $Message
      installerPath = if ($InstallerPath) { $InstallerPath } else { $null }
      traceLogPath = if ($TraceLog) { $TraceLog } else { $null }
      msiLogPath = if ($Kind -eq 'msi' -and $MsiLog) { $MsiLog } else { $null }
      installMode = $InstallMode
      kind = $Kind
      targetVersion = if ($TargetVersion) { $TargetVersion } else { $null }
      timestamp = [DateTime]::UtcNow.ToString('o')
    }
    $json = $payload | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($ErrorLog, $json, $utf8NoBom)
    Write-Trace 'error_recorded' ("code={0}; exit={1}; msg={2}" -f $Code, $ExitCode, $Message)
  } catch {
    Write-Trace 'error_record_failed' $_.Exception.Message
  }
}

function Test-IsElevationCancelled([object]$Exception) {
  $cur = $Exception
  while ($null -ne $cur) {
    if ($cur -is [System.ComponentModel.Win32Exception]) {
      if ($cur.NativeErrorCode -eq 1223) { return $true }
    }
    if ($cur.Message -and (
      $cur.Message -match '\b1223\b' -or
      $cur.Message -match 'canceled by the user' -or
      $cur.Message -match 'cancelled by the user' -or
      $cur.Message -match 'cancelada pelo usu'
    )) {
      return $true
    }
    $cur = $cur.InnerException
  }
  return $false
}

Write-Trace 'start' ("pid={0}; kind={1}; mode={2}; silent={3}; target={4}; installer={5}; relaunch={6}" -f $AppPid, $Kind, $InstallMode, $SilentMode, $TargetVersion, $InstallerPath, $RelaunchExe)

try {
  if ($AppPid -gt 0) {
    $running = Get-Process -Id $AppPid -ErrorAction SilentlyContinue
    if ($running) {
      Write-Trace 'wait_pid' ("waiting for pid={0}" -f $AppPid)
      try {
        Wait-Process -Id $AppPid -Timeout 20 -ErrorAction Stop
        Write-Trace 'wait_pid_done' 'app exited cleanly'
      } catch {
        Write-Trace 'wait_pid_timeout' $_.Exception.Message
      }
    } else {
      Write-Trace 'wait_pid_skip' 'app already exited'
    }
  }

  Start-Sleep -Milliseconds 800

  if (-not $InstallerPath -or -not (Test-Path -LiteralPath $InstallerPath)) {
    Write-InstallError 'UPDATE_INSTALLER_NOT_STARTED' -1 ("Installer file not found: {0}" -f $InstallerPath)
  } elseif ($Kind -eq 'msi') {
    $msiexec = Join-Path $env:SystemRoot 'System32\msiexec.exe'
    if (-not (Test-Path -LiteralPath $msiexec)) { $msiexec = 'msiexec.exe' }
    $argParts = @('/i', (Format-QuotedArg $InstallerPath))
    if ($MsiLog) {
      $argParts += '/L*v'
      $argParts += (Format-QuotedArg $MsiLog)
    }
    if ($SilentMode -eq 1) {
      $argParts += '/passive'
      $argParts += '/norestart'
    }
    $argLine = $argParts -join ' '
    Write-Trace 'launch_msi' ("exe={0}; runas=true; args={1}" -f $msiexec, $argLine)
    $proc = $null
    $errorHandled = $false
    try {
      $proc = Start-Process -FilePath $msiexec -ArgumentList $argLine -Verb RunAs -Wait -PassThru
    } catch {
      $errorHandled = $true
      if (Test-IsElevationCancelled $_.Exception) {
        Write-InstallError 'UPDATE_INSTALL_ELEVATION_CANCELLED' 1223 $_.Exception.Message
      } else {
        Write-InstallError 'UPDATE_INSTALLER_NOT_STARTED' -1 $_.Exception.Message
      }
    }
    if (-not $errorHandled) {
      if ($null -eq $proc) {
        Write-InstallError 'UPDATE_INSTALLER_NOT_STARTED' -1 'msiexec process handle was null'
      } else {
        $exitCode = [int]$proc.ExitCode
        Write-Trace 'msi_exit' ("exit={0}" -f $exitCode)
        if ($exitCode -eq 0 -or $exitCode -eq 1641 -or $exitCode -eq 3010) {
          Write-Trace 'msi_success' ("exit={0}" -f $exitCode)
        } elseif ($exitCode -eq 1602 -or $exitCode -eq 1223) {
          Write-InstallError 'UPDATE_INSTALL_ELEVATION_CANCELLED' $exitCode ("MSI installation cancelled by user (exit={0})" -f $exitCode)
        } else {
          Write-InstallError 'UPDATE_INSTALLER_EXIT_FAILED' $exitCode ("msiexec exited with code {0}" -f $exitCode)
        }
      }
    }
  } elseif ($Kind -eq 'exe') {
    $useRunAs = ($InstallMode -eq 'per_machine')
    Write-Trace 'launch_exe' ("installer={0}; runas={1}; silent={2}" -f $InstallerPath, $useRunAs, $SilentMode)
    $proc = $null
    $errorHandled = $false
    try {
      $spParams = @{
        FilePath = $InstallerPath
        Wait = $true
        PassThru = $true
      }
      if ($SilentMode -eq 1) { $spParams['ArgumentList'] = '/S' }
      if ($useRunAs) { $spParams['Verb'] = 'RunAs' }
      $proc = Start-Process @spParams
    } catch {
      $errorHandled = $true
      if (Test-IsElevationCancelled $_.Exception) {
        Write-InstallError 'UPDATE_INSTALL_ELEVATION_CANCELLED' 1223 $_.Exception.Message
      } else {
        Write-InstallError 'UPDATE_INSTALLER_NOT_STARTED' -1 $_.Exception.Message
      }
    }
    if (-not $errorHandled) {
      if ($null -eq $proc) {
        Write-InstallError 'UPDATE_INSTALLER_NOT_STARTED' -1 'installer process handle was null'
      } else {
        $exitCode = [int]$proc.ExitCode
        Write-Trace 'exe_exit' ("exit={0}" -f $exitCode)
        if ($exitCode -eq 0 -or $exitCode -eq 1641 -or $exitCode -eq 3010) {
          Write-Trace 'exe_success' ("exit={0}" -f $exitCode)
        } elseif ($exitCode -eq 1223 -or $exitCode -eq 1602) {
          Write-InstallError 'UPDATE_INSTALL_ELEVATION_CANCELLED' $exitCode ("Installer cancelled by user (exit={0})" -f $exitCode)
        } else {
          Write-InstallError 'UPDATE_INSTALLER_EXIT_FAILED' $exitCode ("installer exited with code {0}" -f $exitCode)
        }
      }
    }
  } elseif ($Kind -eq 'zip') {
    $targetDir = Split-Path -Parent $RelaunchExe
    Write-Trace 'launch_zip' ("dest={0}" -f $targetDir)
    if (-not $targetDir -or -not (Test-Path -LiteralPath $targetDir)) {
      Write-InstallError 'UPDATE_INSTALLER_NOT_STARTED' -1 ("Target directory not found: {0}" -f $targetDir)
    } else {
      try {
        Expand-Archive -LiteralPath $InstallerPath -DestinationPath $targetDir -Force
        Write-Trace 'zip_success' 'archive extracted'
      } catch {
        Write-InstallError 'UPDATE_INSTALLER_EXIT_FAILED' -1 $_.Exception.Message
      }
    }
  } else {
    Write-InstallError 'UPDATE_INSTALLER_NOT_STARTED' -1 ("Unsupported installer kind: {0}" -f $Kind)
  }
} catch {
  Write-InstallError 'UPDATE_INSTALLER_EXIT_FAILED' -1 $_.Exception.Message
} finally {
  Start-Sleep -Milliseconds 500
  if ($RelaunchExe -and (Test-Path -LiteralPath $RelaunchExe)) {
    try {
      Write-Trace 'relaunch' $RelaunchExe
      Start-Process -FilePath $RelaunchExe
      Write-Trace 'relaunch_ok' 'started'
    } catch {
      Write-Trace 'relaunch_failed' $_.Exception.Message
    }
  } else {
    Write-Trace 'relaunch_skip' ("missing={0}" -f $RelaunchExe)
  }
  Write-Trace 'done' 'helper finished'
}
"#
}

#[cfg(target_os = "windows")]
fn resolve_windows_powershell_exe() -> PathBuf {
    if let Some(sys_root) = std::env::var_os("SystemRoot") {
        let candidate = PathBuf::from(sys_root)
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if candidate.exists() {
            return candidate;
        }
    }
    PathBuf::from("powershell.exe")
}

pub fn reveal_update_artifact(target_path: &Path) -> Result<(), String> {
    if !target_path.exists() {
        return Err(ERR_UPDATE_INSTALLER_NOT_FOUND.to_string());
    }
    let base_dir = updates_temp_dir();
    let canonical_base = fs::canonicalize(&base_dir).unwrap_or(base_dir);
    let canonical_target = fs::canonicalize(target_path).map_err(|e| {
        format!("{ERR_UPDATE_INSTALLER_INVALID_PATH_PREFIX} Invalid update artifact path: {e}")
    })?;
    if !canonical_target.starts_with(&canonical_base) {
        return Err(ERR_UPDATE_INSTALLER_OUTSIDE_TEMP.to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let clean_target = strip_windows_verbatim_prefix(&canonical_target);
        let escaped = clean_target.to_string_lossy().replace('"', "");
        let raw_select = format!("/select,\"{escaped}\"");
        std::process::Command::new("explorer.exe")
            .raw_arg(raw_select)
            .spawn()
            .map_err(|e| {
                format!("{ERR_UPDATE_LAUNCH_INSTALLER_FAILED_PREFIX} Failed to reveal update file: {e}")
            })?;
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = canonical_target;
        Err(ERR_UPDATE_WINDOWS_ONLY.to_string())
    }
}

pub fn launch_installer_and_relaunch(
    installer_path: &Path,
    silent: bool,
    target_version: Option<&str>,
) -> Result<(), String> {
    if !installer_path.exists() {
        return Err(ERR_UPDATE_INSTALLER_NOT_FOUND.to_string());
    }
    let base_dir = updates_temp_dir();
    let canonical_base = fs::canonicalize(&base_dir).unwrap_or(base_dir);
    let canonical_inst = fs::canonicalize(installer_path).map_err(|e| {
        format!("{ERR_UPDATE_INSTALLER_INVALID_PATH_PREFIX} Invalid installer path: {e}")
    })?;
    if !canonical_inst.starts_with(&canonical_base) {
        return Err(ERR_UPDATE_INSTALLER_OUTSIDE_TEMP.to_string());
    }

    let ext = canonical_inst
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "exe" && ext != "msi" && ext != "zip" {
        return Err(format!(
            "{ERR_UPDATE_INSTALLER_UNSUPPORTED_FORMAT_PREFIX} Unsupported installer format: .{ext}"
        ));
    }

    let clean_base = strip_windows_verbatim_prefix(&canonical_base);
    let clean_inst = strip_windows_verbatim_prefix(&canonical_inst);
    let current_exe = strip_windows_verbatim_prefix(
        &std::env::current_exe().unwrap_or_else(|_| PathBuf::from("hibi.exe")),
    );
    let current_pid = std::process::id();
    let install_mode = windows_install_mode_for_path(&current_exe);

    clear_pending_install_error_in(&clean_base);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let helper_path = clean_base.join("hibi_apply_update.ps1");
        let error_json_path = install_error_json_path_in(&clean_base);
        let trace_log_path = install_trace_log_path_in(&clean_base);
        let msi_log_path = install_msi_log_path_in(&clean_base);
        let target_ver = target_version.unwrap_or("").trim();

        fs::write(&helper_path, build_windows_update_helper_script()).map_err(|e| {
            format!("{ERR_UPDATE_INSTALL_SCRIPT_FAILED_PREFIX} Failed to prepare install script: {e}")
        })?;

        let pre_spawn_trace = format!(
            "[{}] [rust_spawn] pid={}; mode={}; kind={}; silent={}; target={}; helper={}; installer={}\n",
            now_iso_utc(),
            current_pid,
            install_mode.as_str(),
            ext,
            if silent { "1" } else { "0" },
            target_ver,
            helper_path.display(),
            clean_inst.display()
        );
        let _ = fs::write(&trace_log_path, pre_spawn_trace);

        let ps_exe = resolve_windows_powershell_exe();
        std::process::Command::new(ps_exe)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
            ])
            .arg(&helper_path)
            .args(["-AppPid", &current_pid.to_string(), "-InstallerPath"])
            .arg(&clean_inst)
            .arg("-RelaunchExe")
            .arg(&current_exe)
            .args([
                "-Kind",
                &ext,
                "-SilentMode",
                if silent { "1" } else { "0" },
                "-InstallMode",
                install_mode.as_str(),
                "-TargetVersion",
                target_ver,
            ])
            .arg("-ErrorLog")
            .arg(&error_json_path)
            .arg("-TraceLog")
            .arg(&trace_log_path)
            .arg("-MsiLog")
            .arg(&msi_log_path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| {
                format!("{ERR_UPDATE_LAUNCH_INSTALLER_FAILED_PREFIX} Failed to launch Hibi installer: {e}")
            })?;

        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (
            clean_base,
            clean_inst,
            current_exe,
            current_pid,
            install_mode,
            silent,
            target_version,
        );
        Err(ERR_UPDATE_WINDOWS_ONLY.to_string())
    }
}

pub fn spawn_background_updater(
    app: AppHandle,
    runtime: Arc<UpdaterRuntime>,
    health: Arc<SystemHealthManager>,
    get_options: Arc<dyn Fn() -> (UpdateOptions, InternetOptions, ProxyOptions) + Send + Sync>,
) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(12)).await;

        loop {
            let (upd_opts, internet, proxy) = get_options();
            let interval_mins = sanitize_interval_minutes(upd_opts.check_interval_minutes);

            if upd_opts.check_for_updates {
                if let Ok(res) =
                    check_github_updates(&app, &runtime, &upd_opts, &internet, &proxy, &health)
                        .await
                {
                    if res.update_available && upd_opts.auto_download && !res.asset_name.is_empty()
                    {
                        if let Ok(dl_status) = download_update_installer(
                            &app,
                            &runtime,
                            &internet,
                            &proxy,
                            &health,
                            upd_opts.require_signature,
                        )
                        .await
                        {
                            if dl_status.state == "ready" && upd_opts.auto_restart {
                                runtime.update_and_emit(&app, |st| {
                                    st.auto_restart_pending = true;
                                });
                            }
                        }
                    }
                }
            }

            let sleep_dur = std::time::Duration::from_secs(u64::from(interval_mins) * 60);
            tokio::select! {
                _ = tokio::time::sleep(sleep_dur) => {}
                _ = runtime.config_notify.notified() => {
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn install_mode_follows_the_location_of_the_running_executable() {
        let per_machine = PathBuf::from("C:")
            .join("Program Files")
            .join("Hibi")
            .join("hibi.exe");
        let per_machine_x86 = PathBuf::from("C:")
            .join("Program Files (x86)")
            .join("Hibi")
            .join("hibi.exe");
        let current_user = PathBuf::from("home")
            .join("klaus")
            .join("AppData")
            .join("Local")
            .join("Hibi")
            .join("hibi.exe");
        let portable = PathBuf::from("opt").join("Hibi").join("hibi.exe");

        assert_eq!(
            windows_install_mode_for_path(&per_machine),
            WindowsInstallMode::PerMachine
        );
        assert_eq!(
            windows_install_mode_for_path(&per_machine_x86),
            WindowsInstallMode::PerMachine
        );
        assert_eq!(
            windows_install_mode_for_path(&current_user),
            WindowsInstallMode::CurrentUser
        );
        assert_eq!(
            windows_install_mode_for_path(&portable),
            WindowsInstallMode::CurrentUser
        );
    }

    #[test]
    fn installer_asset_follows_the_install_mode() {
        let assets = vec![
            GitHubReleaseAsset {
                name: "Hibi_1.2.0_x64-setup.exe".to_string(),
                download_url:
                    "https://github.com/klaus-2/hibi/releases/download/v1.2.0/Hibi_1.2.0_x64-setup.exe"
                        .to_string(),
                size: 10,
                content_type: "application/octet-stream".to_string(),
            },
            GitHubReleaseAsset {
                name: "Hibi_1.2.0_x64_en-US.msi".to_string(),
                download_url:
                    "https://github.com/klaus-2/hibi/releases/download/v1.2.0/Hibi_1.2.0_x64_en-US.msi"
                        .to_string(),
                size: 10,
                content_type: "application/octet-stream".to_string(),
            },
        ];

        assert_eq!(
            select_windows_installer_asset(&assets, WindowsInstallMode::CurrentUser)
                .map(|a| a.name)
                .as_deref(),
            Some("Hibi_1.2.0_x64-setup.exe"),
            "a current-user install must be updated with the NSIS installer"
        );
        assert_eq!(
            select_windows_installer_asset(&assets, WindowsInstallMode::PerMachine)
                .map(|a| a.name)
                .as_deref(),
            Some("Hibi_1.2.0_x64_en-US.msi"),
            "a per-machine install must be updated with the MSI, otherwise the NSIS installer tears down the MSI installation"
        );
    }

    #[test]
    fn semver_ordering_handles_stable_and_prerelease() {
        assert_eq!(compare_semver("1.0.0", "v1.0.0"), Ordering::Equal);
        assert!(is_newer_version("1.0.1", "1.0.0"));
        assert!(is_newer_version("2.0.0", "1.99.0"));
        assert!(is_newer_version("1.2.0", "1.2.0-beta.1"));
        assert!(is_newer_version("1.2.0-beta.10", "1.2.0-beta.2"));
        assert!(!is_newer_version("1.2.0-beta.1", "1.2.0"));
    }

    #[test]
    fn legacy_repository_slugs_are_migrated_to_the_canonical_repository() {
        assert_eq!(
            migrate_legacy_github_repo("hibi-app/hibi"),
            Some(DEFAULT_GITHUB_REPO)
        );
        assert_eq!(
            migrate_legacy_github_repo("hibi-translator/hibi"),
            Some(DEFAULT_GITHUB_REPO)
        );
        assert_eq!(
            migrate_legacy_github_repo("  HIBI-APP/HIBI  "),
            Some(DEFAULT_GITHUB_REPO)
        );
        assert_eq!(migrate_legacy_github_repo("someone/their-hibi"), None);

        assert_eq!(
            normalize_github_repo("hibi-app/hibi"),
            DEFAULT_GITHUB_REPO,
            "a persisted legacy slug must never reach the GitHub API"
        );
        assert_eq!(
            normalize_github_repo("https://github.com/hibi-app/hibi.git"),
            DEFAULT_GITHUB_REPO
        );
        assert_eq!(
            normalize_github_repo("someone/their-hibi"),
            "someone/their-hibi",
            "a custom repository must be preserved"
        );
    }

    #[test]
    fn download_url_allowlist_blocks_untrusted_hosts_and_http() {
        assert!(is_allowed_github_download_url(
            "https://github.com/klaus-2/hibi/releases/download/v1.1.0/Hibi_1.1.0_x64-setup.exe"
        ));
        assert!(is_allowed_github_download_url(
            "https://objects.githubusercontent.com/github-production-release-asset/test.exe"
        ));
        assert!(!is_allowed_github_download_url(
            "http://github.com/klaus-2/hibi/releases/download/v1.1.0/Hibi.exe"
        ));
        assert!(!is_allowed_github_download_url(
            "https://127.0.0.1/Hibi_1.1.0_x64-setup.exe"
        ));
        assert!(!is_allowed_github_download_url(
            "https://evil.example.com/Hibi.exe"
        ));
    }

    #[test]
    fn repo_slug_validation_rejects_traversal() {
        assert!(is_valid_github_repo("klaus-2/hibi"));
        assert!(!is_valid_github_repo("../secret/repo"));
        assert!(!is_valid_github_repo("owner/repo?foo=1"));
        assert_eq!(
            normalize_github_repo("https://github.com/acme/hibi-win.git"),
            "acme/hibi-win"
        );
    }

    #[test]
    fn parses_sha256sums_correctly() {
        let hash = "a".repeat(64);
        let content = format!("{hash}  Hibi_1.1.0_x64-setup.exe\n");
        assert_eq!(
            parse_sha256_sums(&content, "Hibi_1.1.0_x64-setup.exe"),
            Some(hash)
        );
    }

    #[test]
    fn decodes_pinned_ed25519_spki_public_key() {
        let vk = decode_ed25519_spki_base64(OFFICIAL_RELEASE_PUBLIC_KEY_SPKI_B64);
        assert!(vk.is_ok(), "pinned SPKI Ed25519 key must decode cleanly");
        assert!(pinned_release_public_key_for(OFFICIAL_RELEASE_KEY_ID).is_some());
        assert!(pinned_release_public_key_for("untrusted-key-id").is_none());
    }

    fn build_signed_test_manifest(
        signing_key: &SigningKey,
        repo: &str,
        tag: &str,
        version: &str,
        artifact_name: &str,
        artifact_size: u64,
        artifact_sha256: &str,
    ) -> (ReleaseSignatureManifest, Vec<u8>) {
        let sums = format!("{artifact_sha256}  {artifact_name}\n");
        let sums_bytes = sums.into_bytes();
        let mut h = Sha256::new();
        h.update(&sums_bytes);
        let sums_hash = format!("{:x}", h.finalize());
        let sums_sig = base64::engine::general_purpose::STANDARD
            .encode(signing_key.sign(&sums_bytes).to_bytes());

        let art_payload = build_canonical_artifact_payload(
            OFFICIAL_RELEASE_KEY_ID,
            repo,
            tag,
            version,
            artifact_name,
            artifact_size,
            artifact_sha256,
        );
        let art_sig = base64::engine::general_purpose::STANDARD
            .encode(signing_key.sign(art_payload.as_bytes()).to_bytes());

        let mut manifest = ReleaseSignatureManifest {
            schema_version: RELEASE_SIGNATURE_SCHEMA.to_string(),
            algorithm: "Ed25519".to_string(),
            key_id: OFFICIAL_RELEASE_KEY_ID.to_string(),
            public_key_fingerprint: None,
            repo: repo.to_string(),
            tag: tag.to_string(),
            version: version.to_string(),
            published_at: "2026-11-30T16:00:00Z".to_string(),
            sha256_sums_file: Some("SHA256SUMS.txt".to_string()),
            sha256_sums_hash: sums_hash,
            sha256_sums_signature: Some(sums_sig),
            artifacts: vec![ReleaseArtifactSignature {
                name: artifact_name.to_string(),
                size: artifact_size,
                sha256: artifact_sha256.to_string(),
                signature: art_sig,
            }],
            manifest_signature: String::new(),
        };
        let manifest_payload = build_canonical_manifest_payload(&manifest);
        manifest.manifest_signature = base64::engine::general_purpose::STANDARD
            .encode(signing_key.sign(manifest_payload.as_bytes()).to_bytes());
        (manifest, sums_bytes)
    }

    #[test]
    fn ed25519_verifies_canonical_release_manifest_and_rejects_tampering() {
        let signing_key = SigningKey::from_bytes(&[7u8; 32]);
        let verifying_key = signing_key.verifying_key();
        let artifact_sha = "b".repeat(64);
        let (manifest, sums_bytes) = build_signed_test_manifest(
            &signing_key,
            "klaus-2/hibi",
            "v1.2.0",
            "1.2.0",
            "Hibi_1.2.0_x64-setup.exe",
            14_250_000,
            &artifact_sha,
        );

        let lookup = |kid: &str| {
            if kid == OFFICIAL_RELEASE_KEY_ID {
                Some(verifying_key)
            } else {
                None
            }
        };

        let ok = verify_release_manifest_and_artifact(
            &manifest,
            "Hibi_1.2.0_x64-setup.exe",
            &artifact_sha,
            14_250_000,
            "klaus-2/hibi",
            "1.2.0",
            Some(&sums_bytes),
            lookup,
        );
        assert_eq!(ok.as_deref(), Ok(OFFICIAL_RELEASE_KEY_ID));

        let bad_sha = "c".repeat(64);
        assert!(verify_release_manifest_and_artifact(
            &manifest,
            "Hibi_1.2.0_x64-setup.exe",
            &bad_sha,
            14_250_000,
            "klaus-2/hibi",
            "1.2.0",
            Some(&sums_bytes),
            lookup,
        )
        .is_err());

        assert!(verify_release_manifest_and_artifact(
            &manifest,
            "Hibi_1.2.0_x64-setup.exe",
            &artifact_sha,
            14_250_000,
            "klaus-2/hibi",
            "1.3.0",
            Some(&sums_bytes),
            lookup,
        )
        .is_err());

        assert!(verify_release_manifest_and_artifact(
            &manifest,
            "Hibi_1.2.0_x64-setup.exe",
            &artifact_sha,
            14_250_000,
            "evil/hibi",
            "1.2.0",
            Some(&sums_bytes),
            lookup,
        )
        .is_err());

        let other_vk = SigningKey::from_bytes(&[9u8; 32]).verifying_key();
        assert!(verify_release_manifest_and_artifact(
            &manifest,
            "Hibi_1.2.0_x64-setup.exe",
            &artifact_sha,
            14_250_000,
            "klaus-2/hibi",
            "1.2.0",
            Some(&sums_bytes),
            |_| Some(other_vk),
        )
        .is_err());

        let mut tampered_sums = sums_bytes.clone();
        tampered_sums[0] ^= 0x01;
        assert!(verify_release_manifest_and_artifact(
            &manifest,
            "Hibi_1.2.0_x64-setup.exe",
            &artifact_sha,
            14_250_000,
            "klaus-2/hibi",
            "1.2.0",
            Some(&tampered_sums),
            lookup,
        )
        .is_err());
    }

    enum MockUpdaterReply {
        Fixed {
            status: u16,
            headers: Vec<(String, String)>,
            body: Vec<u8>,
        },
        Chunked {
            status: u16,
            chunks: Vec<Vec<u8>>,
            delay_between_chunks_ms: u64,
        },
    }

    async fn spawn_updater_mock_server<F>(max_requests: usize, handler: F) -> (String, Arc<std::sync::atomic::AtomicU32>)
    where
        F: Fn(&str, u32) -> MockUpdaterReply + Send + Sync + 'static,
    {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let hits = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let hits_clone = Arc::clone(&hits);

        tokio::spawn(async move {
            for _ in 0..max_requests {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let hit_no = hits_clone.fetch_add(1, AtomicOrdering::SeqCst) + 1;
                let mut buf = vec![0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req_text = String::from_utf8_lossy(&buf[..n]);
                let req_path = req_text
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/");

                match handler(req_path, hit_no) {
                    MockUpdaterReply::Fixed {
                        status,
                        headers,
                        body,
                    } => {
                        let mut head = format!("HTTP/1.1 {status} TEST\r\n");
                        for (k, v) in headers {
                            head.push_str(&format!("{k}: {v}\r\n"));
                        }
                        head.push_str(&format!(
                            "Content-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        ));
                        let _ = socket.write_all(head.as_bytes()).await;
                        let _ = socket.write_all(&body).await;
                        let _ = socket.flush().await;
                    }
                    MockUpdaterReply::Chunked {
                        status,
                        chunks,
                        delay_between_chunks_ms,
                    } => {
                        let head = format!(
                            "HTTP/1.1 {status} TEST\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                        );
                        let _ = socket.write_all(head.as_bytes()).await;
                        let _ = socket.flush().await;
                        for (idx, chunk) in chunks.into_iter().enumerate() {
                            if idx > 0 && delay_between_chunks_ms > 0 {
                                tokio::time::sleep(std::time::Duration::from_millis(
                                    delay_between_chunks_ms,
                                ))
                                .await;
                            }
                            let size_line = format!("{:x}\r\n", chunk.len());
                            if socket.write_all(size_line.as_bytes()).await.is_err()
                                || socket.write_all(&chunk).await.is_err()
                                || socket.write_all(b"\r\n").await.is_err()
                            {
                                break;
                            }
                            let _ = socket.flush().await;
                        }
                        let _ = socket.write_all(b"0\r\n\r\n").await;
                        let _ = socket.flush().await;
                    }
                }
            }
        });

        (format!("http://{addr}"), hits)
    }

    fn allow_loopback_releases_url(raw: &str) -> bool {
        raw.starts_with("http://127.0.0.1:") && !raw.contains("/untrusted/")
    }

    fn make_temp_updates_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!("hibi-upd-test-{tag}-{}-{nanos}", std::process::id()))
    }

    fn make_test_internet_options() -> InternetOptions {
        let mut opts = InternetOptions::default();
        opts.max_retries = 2;
        opts.base_backoff_ms = 50;
        opts.max_backoff_ms = 120;
        opts
    }

    fn seed_update_check(
        runtime: &UpdaterRuntime,
        download_url: String,
        asset_size: u64,
        checksum_url: Option<String>,
        signature_url: Option<String>,
    ) {
        *runtime.latest_check.lock().unwrap() = Some(UpdateCheckResult {
            current_version: "1.0.0".to_string(),
            latest_version: "1.2.0".to_string(),
            download_url,
            release_url: "https://github.com/klaus-2/hibi/releases/tag/v1.2.0".to_string(),
            release_name: "v1.2.0".to_string(),
            changelog: String::new(),
            published_at: "2026-11-30T16:00:00Z".to_string(),
            prerelease: false,
            asset_name: "Hibi_1.2.0_x64-setup.exe".to_string(),
            asset_size,
            checksum_url,
            signature_url,
            repo: "klaus-2/hibi".to_string(),
            raw_response: String::new(),
            update_available: true,
        });
    }

    #[tokio::test]
    async fn download_installer_retries_503_streams_chunked_verifies_sha256_and_ed25519_and_writes_final_file() {
        let installer_chunks = vec![
            b"MZ-HIBI-CHUNK-1-".to_vec(),
            b"PAYLOAD-CHUNK-2-".to_vec(),
            b"VERIFIED-END".to_vec(),
        ];
        let full_payload: Vec<u8> = installer_chunks.iter().flatten().copied().collect();
        let mut h = Sha256::new();
        h.update(&full_payload);
        let artifact_sha = format!("{:x}", h.finalize());

        let signing_key = SigningKey::from_bytes(&[11u8; 32]);
        let verifying_key = signing_key.verifying_key();
        let (manifest, sums_bytes) = build_signed_test_manifest(
            &signing_key,
            "klaus-2/hibi",
            "v1.2.0",
            "1.2.0",
            "Hibi_1.2.0_x64-setup.exe",
            full_payload.len() as u64,
            &artifact_sha,
        );
        let manifest_bytes = serde_json::to_vec(&manifest).expect("serialize manifest");

        let installer_hits = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let ih_clone = Arc::clone(&installer_hits);
        let chunks_clone = installer_chunks.clone();
        let sums_clone = sums_bytes.clone();
        let manifest_clone = manifest_bytes.clone();

        let (base_url, total_hits) = spawn_updater_mock_server(4, move |path, _| match path {
            "/releases/Hibi_1.2.0_x64-setup.exe" => {
                let n = ih_clone.fetch_add(1, AtomicOrdering::SeqCst);
                if n == 0 {
                    MockUpdaterReply::Fixed {
                        status: 503,
                        headers: vec![],
                        body: b"cdn blip".to_vec(),
                    }
                } else {
                    MockUpdaterReply::Chunked {
                        status: 200,
                        chunks: chunks_clone.clone(),
                        delay_between_chunks_ms: 0,
                    }
                }
            }
            "/releases/SHA256SUMS.txt" => MockUpdaterReply::Fixed {
                status: 200,
                headers: vec![],
                body: sums_clone.clone(),
            },
            "/releases/HIBI-RELEASE-SIGNATURES.json" => MockUpdaterReply::Fixed {
                status: 200,
                headers: vec![],
                body: manifest_clone.clone(),
            },
            _ => MockUpdaterReply::Fixed {
                status: 404,
                headers: vec![],
                body: b"not found".to_vec(),
            },
        })
        .await;

        let runtime = UpdaterRuntime::new();
        seed_update_check(
            &runtime,
            format!("{base_url}/releases/Hibi_1.2.0_x64-setup.exe"),
            full_payload.len() as u64,
            Some(format!("{base_url}/releases/SHA256SUMS.txt")),
            Some(format!("{base_url}/releases/HIBI-RELEASE-SIGNATURES.json")),
        );

        let health = Arc::new(SystemHealthManager::new());
        health.pacer().set_profile(
            "github",
            crate::resilience::ServicePaceProfile {
                min_interval_ms: 0,
                max_concurrent: 1,
                burst_capacity: 10,
                refill_per_sec: 100.0,
            },
        );

        let tmp = make_temp_updates_dir("happy");
        let mut emitted_states: Vec<String> = Vec::new();
        let status = download_update_installer_with_hooks(
            &runtime,
            &make_test_internet_options(),
            &ProxyOptions::default(),
            &health,
            true,
            &tmp,
            allow_loopback_releases_url,
            |kid| {
                if kid == OFFICIAL_RELEASE_KEY_ID {
                    Some(verifying_key)
                } else {
                    None
                }
            },
            Some((OFFICIAL_RELEASE_KEY_ID.to_string(), verifying_key)),
            |st| emitted_states.push(st.state.clone()),
        )
        .await
        .expect("end-to-end installer download + Ed25519 verification should succeed");

        assert_eq!(status.state, "ready");
        assert_eq!(status.progress_percent, 100);
        assert_eq!(status.downloaded_bytes, full_payload.len() as u64);
        assert!(status.sha256_verified);
        assert!(status.ed25519_verified);
        assert_eq!(status.signature_status, "verified");
        assert_eq!(
            status.signature_key_id.as_deref(),
            Some(OFFICIAL_RELEASE_KEY_ID)
        );
        assert_eq!(installer_hits.load(AtomicOrdering::SeqCst), 2);
        assert_eq!(total_hits.load(AtomicOrdering::SeqCst), 4);
        assert_eq!(emitted_states.first().map(String::as_str), Some("downloading"));
        assert_eq!(emitted_states.last().map(String::as_str), Some("ready"));

        let final_path = PathBuf::from(status.downloaded_path.expect("downloaded path"));
        assert_eq!(fs::read(&final_path).expect("read final installer"), full_payload);
        assert!(!final_path.with_extension("exe.part").exists());

        let m = health.metrics_snapshot();
        assert_eq!(m.recovered_after_retry_count, 1);
        let github_pacer = health
            .pacer()
            .list_snapshots()
            .into_iter()
            .find(|s| s.service_key == "github")
            .expect("github pacer snapshot");
        assert_eq!(github_pacer.in_flight, 0);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn download_installer_discards_partial_file_on_sha256_mismatch() {
        let payload = b"legit-size-but-tampered-bytes".to_vec();
        let wrong_sums = format!("{}  Hibi_1.2.0_x64-setup.exe\n", "0".repeat(64)).into_bytes();
        let payload_clone = payload.clone();
        let sums_clone = wrong_sums.clone();

        let (base_url, _) = spawn_updater_mock_server(2, move |path, _| match path {
            "/releases/Hibi_1.2.0_x64-setup.exe" => MockUpdaterReply::Fixed {
                status: 200,
                headers: vec![],
                body: payload_clone.clone(),
            },
            "/releases/SHA256SUMS.txt" => MockUpdaterReply::Fixed {
                status: 200,
                headers: vec![],
                body: sums_clone.clone(),
            },
            _ => MockUpdaterReply::Fixed {
                status: 404,
                headers: vec![],
                body: vec![],
            },
        })
        .await;

        let runtime = UpdaterRuntime::new();
        seed_update_check(
            &runtime,
            format!("{base_url}/releases/Hibi_1.2.0_x64-setup.exe"),
            payload.len() as u64,
            Some(format!("{base_url}/releases/SHA256SUMS.txt")),
            None,
        );
        let health = Arc::new(SystemHealthManager::new());
        let tmp = make_temp_updates_dir("badsha");

        let err = download_update_installer_with_hooks(
            &runtime,
            &make_test_internet_options(),
            &ProxyOptions::default(),
            &health,
            false,
            &tmp,
            allow_loopback_releases_url,
            |_| None,
            None,
            |_| {},
        )
        .await
        .expect_err("must reject SHA-256 mismatch");
        assert!(err.contains("SHA-256"));
        assert_eq!(runtime.snapshot().state, "error");
        assert_eq!(runtime.snapshot().signature_status, "invalid");
        assert!(!tmp.join("v1.2.0/Hibi_1.2.0_x64-setup.exe").exists());
        assert!(!tmp.join("v1.2.0/Hibi_1.2.0_x64-setup.exe.part").exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn download_installer_rejects_missing_signature_when_require_signature_true() {
        let payload = b"unsigned-release-binary-payload".to_vec();
        let mut h = Sha256::new();
        h.update(&payload);
        let sha = format!("{:x}", h.finalize());
        let sums = format!("{sha}  Hibi_1.2.0_x64-setup.exe\n").into_bytes();
        let payload_clone = payload.clone();
        let sums_clone = sums.clone();

        let (base_url, _) = spawn_updater_mock_server(2, move |path, _| match path {
            "/releases/Hibi_1.2.0_x64-setup.exe" => MockUpdaterReply::Fixed {
                status: 200,
                headers: vec![],
                body: payload_clone.clone(),
            },
            "/releases/SHA256SUMS.txt" => MockUpdaterReply::Fixed {
                status: 200,
                headers: vec![],
                body: sums_clone.clone(),
            },
            _ => MockUpdaterReply::Fixed {
                status: 404,
                headers: vec![],
                body: vec![],
            },
        })
        .await;

        let runtime = UpdaterRuntime::new();
        seed_update_check(
            &runtime,
            format!("{base_url}/releases/Hibi_1.2.0_x64-setup.exe"),
            payload.len() as u64,
            Some(format!("{base_url}/releases/SHA256SUMS.txt")),
            None,
        );
        let health = Arc::new(SystemHealthManager::new());
        let tmp = make_temp_updates_dir("nosig");

        let err = download_update_installer_with_hooks(
            &runtime,
            &make_test_internet_options(),
            &ProxyOptions::default(),
            &health,
            true,
            &tmp,
            allow_loopback_releases_url,
            |_| None,
            None,
            |_| {},
        )
        .await
        .expect_err("must reject missing Ed25519 signature when required");
        assert!(err.contains("Ed25519"));
        let snap = runtime.snapshot();
        assert_eq!(snap.state, "error");
        assert_eq!(snap.signature_status, "missing");
        assert!(snap.sha256_verified);
        assert!(!snap.ed25519_verified);
        assert!(!tmp.join("v1.2.0/Hibi_1.2.0_x64-setup.exe").exists());
        assert!(!tmp.join("v1.2.0/Hibi_1.2.0_x64-setup.exe.part").exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn download_installer_blocks_untrusted_redirect_before_writing_disk() {
        let (base_url, _) = spawn_updater_mock_server(2, move |path, _| match path {
            "/releases/Hibi_1.2.0_x64-setup.exe" => MockUpdaterReply::Fixed {
                status: 302,
                headers: vec![("Location".to_string(), "/untrusted/evil.exe".to_string())],
                body: vec![],
            },
            _ => MockUpdaterReply::Fixed {
                status: 200,
                headers: vec![],
                body: b"evil-binary".to_vec(),
            },
        })
        .await;

        let runtime = UpdaterRuntime::new();
        seed_update_check(
            &runtime,
            format!("{base_url}/releases/Hibi_1.2.0_x64-setup.exe"),
            11,
            None,
            None,
        );
        let health = Arc::new(SystemHealthManager::new());
        let tmp = make_temp_updates_dir("redir");

        let err = download_update_installer_with_hooks(
            &runtime,
            &make_test_internet_options(),
            &ProxyOptions::default(),
            &health,
            false,
            &tmp,
            allow_loopback_releases_url,
            |_| None,
            None,
            |_| {},
        )
        .await
        .expect_err("must block redirect to untrusted location");
        assert!(err.contains("[HIBI_ERR:UPDATE_REDIRECT_BLOCKED]"));
        assert!(err.contains("Redirect blocked"));
        assert_eq!(runtime.snapshot().state, "error");
        assert!(!tmp.join("v1.2.0/Hibi_1.2.0_x64-setup.exe").exists());
        assert!(!tmp.join("v1.2.0/Hibi_1.2.0_x64-setup.exe.part").exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn download_installer_cancels_mid_stream_and_cleans_up_partial_file() {
        let chunk1 = vec![b'A'; 64];
        let chunk2 = vec![b'B'; 64];
        let total = (chunk1.len() + chunk2.len()) as u64;
        let c1 = chunk1.clone();
        let c2 = chunk2.clone();

        let (base_url, _) = spawn_updater_mock_server(1, move |_, _| MockUpdaterReply::Chunked {
            status: 200,
            chunks: vec![c1.clone(), c2.clone()],
            delay_between_chunks_ms: 25,
        })
        .await;

        let runtime = UpdaterRuntime::new();
        seed_update_check(
            &runtime,
            format!("{base_url}/releases/Hibi_1.2.0_x64-setup.exe"),
            total,
            None,
            None,
        );
        let health = Arc::new(SystemHealthManager::new());
        let tmp = make_temp_updates_dir("cancel");

        let err = download_update_installer_with_hooks(
            &runtime,
            &make_test_internet_options(),
            &ProxyOptions::default(),
            &health,
            false,
            &tmp,
            allow_loopback_releases_url,
            |_| None,
            None,
            |st| {
                if st.state == "downloading" && st.downloaded_bytes > 0 {
                    runtime.request_cancel_download();
                }
            },
        )
        .await
        .expect_err("mid-stream cancellation must abort download");
        assert!(err.contains("[HIBI_ERR:UPDATE_DOWNLOAD_CANCELLED]"));
        assert!(err.contains("cancelled"));
        let snap = runtime.snapshot();
        assert_eq!(snap.state, "available");
        assert_eq!(snap.downloaded_bytes, 0);
        assert!(!tmp.join("v1.2.0/Hibi_1.2.0_x64-setup.exe").exists());
        assert!(!tmp.join("v1.2.0/Hibi_1.2.0_x64-setup.exe.part").exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn download_installer_fails_closed_on_truncated_size_mismatch_and_http_404() {
        let (trunc_url, _) = spawn_updater_mock_server(1, move |_, _| MockUpdaterReply::Fixed {
            status: 200,
            headers: vec![],
            body: b"short".to_vec(),
        })
        .await;
        let runtime_a = UpdaterRuntime::new();
        seed_update_check(
            &runtime_a,
            format!("{trunc_url}/releases/Hibi_1.2.0_x64-setup.exe"),
            100,
            None,
            None,
        );
        let tmp_a = make_temp_updates_dir("trunc");
        let err_a = download_update_installer_with_hooks(
            &runtime_a,
            &make_test_internet_options(),
            &ProxyOptions::default(),
            &Arc::new(SystemHealthManager::new()),
            false,
            &tmp_a,
            allow_loopback_releases_url,
            |_| None,
            None,
            |_| {},
        )
        .await
        .expect_err("must reject truncated download");
        assert!(err_a.contains("[HIBI_ERR:UPDATE_FILE_INCOMPLETE]"));
        assert!(err_a.contains("incomplete"));
        assert!(!tmp_a.join("v1.2.0/Hibi_1.2.0_x64-setup.exe.part").exists());
        let _ = fs::remove_dir_all(&tmp_a);

        let (not_found_url, hits_b) =
            spawn_updater_mock_server(2, move |_, _| MockUpdaterReply::Fixed {
                status: 404,
                headers: vec![],
                body: b"not found".to_vec(),
            })
            .await;
        let runtime_b = UpdaterRuntime::new();
        seed_update_check(
            &runtime_b,
            format!("{not_found_url}/releases/Hibi_1.2.0_x64-setup.exe"),
            100,
            None,
            None,
        );
        let tmp_b = make_temp_updates_dir("404");
        let err_b = download_update_installer_with_hooks(
            &runtime_b,
            &make_test_internet_options(),
            &ProxyOptions::default(),
            &Arc::new(SystemHealthManager::new()),
            false,
            &tmp_b,
            allow_loopback_releases_url,
            |_| None,
            None,
            |_| {},
        )
        .await
        .expect_err("must fail on HTTP 404");
        assert!(err_b.contains(ERR_UPDATE_HTTP_STATUS_PREFIX));
        assert!(err_b.contains("404"));
        assert_eq!(hits_b.load(AtomicOrdering::SeqCst), 1);
        assert_eq!(runtime_b.snapshot().state, "error");
        let _ = fs::remove_dir_all(&tmp_b);
    }

    #[test]
    fn strips_windows_verbatim_and_unc_prefixes_cleanly() {
        assert_eq!(
            strip_windows_verbatim_prefix_str(
                r"\\?\C:\Users\Administrator\AppData\Local\Temp\hibi-updates\Hibi.msi"
            ),
            r"C:\Users\Administrator\AppData\Local\Temp\hibi-updates\Hibi.msi"
        );
        assert_eq!(
            strip_windows_verbatim_prefix_str(r"\\?\UNC\server\share\Hibi.msi"),
            r"\\server\share\Hibi.msi"
        );
        assert_eq!(
            strip_windows_verbatim_prefix_str(r"C:\Program Files\Hibi\hibi.exe"),
            r"C:\Program Files\Hibi\hibi.exe"
        );
        assert_eq!(
            strip_windows_verbatim_prefix_str("/tmp/hibi-updates/hibi.msi"),
            "/tmp/hibi-updates/hibi.msi"
        );
    }

    #[test]
    fn windows_helper_script_traces_steps_uses_stop_error_policy_and_never_maps_null_proc_to_zero() {
        let script = build_windows_update_helper_script();
        assert!(script.contains("$ErrorActionPreference = 'Stop'"));
        assert!(!script.contains("$ErrorActionPreference = 'SilentlyContinue'"));
        assert!(script.contains("Write-Trace"));
        assert!(script.contains("/L*v"));
        assert!(script.contains("-Verb RunAs"));
        assert!(script.contains("UPDATE_INSTALL_ELEVATION_CANCELLED"));
        assert!(script.contains("UPDATE_INSTALLER_NOT_STARTED"));
        assert!(script.contains("UPDATE_INSTALLER_EXIT_FAILED"));
        assert!(script.contains("$null -eq $proc"));
        assert!(script.is_ascii());
    }

    #[test]
    fn pending_install_error_persists_across_reads_and_auto_clears_after_upgrade() {
        let tmp = make_temp_updates_dir("errpersist");
        fs::create_dir_all(&tmp).expect("create temp dir");

        let json_payload = format!(
            "\u{feff}{}",
            serde_json::to_string(&InstallErrorRecord {
                code: "UPDATE_INSTALL_ELEVATION_CANCELLED".to_string(),
                exit_code: Some(1223),
                message: "The operation was canceled by the user".to_string(),
                installer_path: Some(r"C:\Temp\hibi-updates\v1.0.4\Hibi_1.0.4_x64_en-US.msi".to_string()),
                trace_log_path: Some(r"C:\Temp\hibi-updates\hibi-update-trace.log".to_string()),
                msi_log_path: Some(r"C:\Temp\hibi-updates\hibi-msi-install.log".to_string()),
                install_mode: Some("per_machine".to_string()),
                kind: Some("msi".to_string()),
                target_version: Some("1.0.4".to_string()),
                timestamp: Some("2026-12-04T17:09:01Z".to_string()),
            })
            .expect("serialize")
        );
        fs::write(install_error_json_path_in(&tmp), json_payload).expect("write error json");

        let first = read_pending_install_error_in(&tmp, "1.0.3").expect("first read");
        assert_eq!(first.code, "UPDATE_INSTALL_ELEVATION_CANCELLED");
        assert_eq!(first.exit_code, Some(1223));

        let second = read_pending_install_error_in(&tmp, "1.0.3")
            .expect("second read must still return persisted error");
        assert_eq!(second, first);

        assert_eq!(read_pending_install_error_in(&tmp, "1.0.4"), None);
        assert!(!install_error_json_path_in(&tmp).exists());

        fs::write(
            install_error_log_path_in(&tmp),
            r"installer=\\?\C:\Temp\hibi-updates\v1.0.4\Hibi_1.0.4_x64_en-US.msi; exit=1603",
        )
        .expect("write legacy log");
        let legacy = read_pending_install_error_in(&tmp, "1.0.3").expect("legacy read");
        assert_eq!(legacy.code, "UPDATE_INSTALLER_EXIT_FAILED");
        assert_eq!(legacy.exit_code, Some(1603));
        assert_eq!(
            legacy.installer_path.as_deref(),
            Some(r"C:\Temp\hibi-updates\v1.0.4\Hibi_1.0.4_x64_en-US.msi")
        );

        clear_pending_install_error_in(&tmp);
        assert_eq!(read_pending_install_error_in(&tmp, "1.0.3"), None);

        let _ = fs::remove_dir_all(&tmp);
    }
}
