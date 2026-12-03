//! Transparent cross-platform at-rest secret encryption for `Options.json`.
//!
//! All sensitive fields (`Advanced.OcrApiKey`, `Proxy.Password`,
//! `AiServices.services[*].apiKey`, and credential-bearing entries in
//! `AiServices.services[*].customHeaders`) are encrypted with domain-separated
//! per-scope authentication before writing to disk and transparently decrypted
//! in memory when loaded.
//!
//! Platform protection backends (never silently falls back to plaintext):
//! - **Windows**: Native Win32 DPAPI (`CryptProtectData` / `CryptUnprotectData`),
//!   current-user scope (`CRYPTPROTECT_UI_FORBIDDEN`), envelope `"dpapi:v1:<base64>"`.
//! - **macOS**: **Apple Keychain** 256-bit master key + HKDF-SHA256 per-scope subkey
//!   + **AES-256-GCM** (with 96-bit OS CSPRNG nonce & scope AAD), envelope `"enc:v1:<base64>"`.
//! - **Linux**: **Secret Service** (GNOME Keyring / KWallet via pure-Rust D-Bus) 256-bit
//!   master key + HKDF-SHA256 + **AES-256-GCM**, envelope `"enc:v1:<base64>"`.
//! - **Headless Unix / fallback (e.g. WSL, Sway, locked keyring)**: Hardened `0o600`
//!   owner-only keyfile (`.hibi.key.v1`, separate from `Options.json`) bound via HKDF to
//!   the local user UID + machine identity + **AES-256-GCM**, automatically migrated into
//!   the OS keyring if one later becomes available.
//!
//! Security invariants:
//! - Legacy plaintext secrets found on disk are loaded in memory and immediately
//!   auto-migrated to ciphertext on first load on ALL platforms.
//! - Sensitive key and plaintext buffers are wiped via volatile zeroization (`scrub_bytes`).
//! - Ciphertext envelopes (`dpapi:v1:...` or `enc:v1:...`) that cannot be decrypted
//!   (e.g. `Options.json` copied from another user/device/OS) are cleared in memory rather
//!   than crashing startup or leaking ciphertext strings over outbound HTTP headers.

use crate::config::Options;
use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::Engine;
use hkdf::Hkdf;
#[cfg(not(windows))]
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
#[cfg(not(windows))]
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::Path;
#[cfg(not(windows))]
use std::path::PathBuf;
use std::sync::atomic::{compiler_fence, Ordering};
#[cfg(not(windows))]
use std::sync::{Arc, Mutex};
use thiserror::Error;

/// Versioned envelope prefix identifying a Windows DPAPI-protected secret in `Options.json`.
pub const DPAPI_SECRET_PREFIX: &str = "dpapi:v1:";

/// Versioned envelope prefix identifying an AES-256-GCM AEAD-protected secret (macOS/Linux).
pub const AEAD_SECRET_PREFIX: &str = "enc:v1:";

const AEAD_NONCE_LEN: usize = 12;
const AEAD_TAG_LEN: usize = 16;
const MASTER_KEY_LEN: usize = 32;
const HKDF_SCOPE_SALT: &[u8] = b"hibi.options.enc.v1.hkdf.salt";
const HKDF_KEYFILE_INFO: &[u8] = b"hibi.options.keyfile.v1.host-user-binding";
const KEYFILE_NAME: &str = ".hibi.key.v1";

#[cfg(any(target_os = "macos", target_os = "linux"))]
const KEYRING_SERVICE_NAME: &str = "app.hibi.desktop";
#[cfg(any(target_os = "macos", target_os = "linux"))]
const KEYRING_ACCOUNT_NAME: &str = "options-master-key-v1";

/// Domain-separated entropy/AAD scope so ciphertext cannot be swapped across secret fields.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretScope {
    OcrApiKey,
    LibreTranslateApiKey,
    GoogleLensApiKey,
    ProxyPassword,
    AiApiKey,
    CustomHeader,
}

impl SecretScope {
    pub const fn entropy(self) -> &'static [u8] {
        match self {
            Self::OcrApiKey => b"hibi.options.dpapi.v1:advanced.ocr_api_key",
            Self::GoogleLensApiKey => b"hibi.options.dpapi.v1:advanced.google_lens_api_key",
            Self::LibreTranslateApiKey => b"hibi.options.dpapi.v1:advanced.libre_translate_api_key",
            Self::ProxyPassword => b"hibi.options.dpapi.v1:proxy.password",
            Self::AiApiKey => b"hibi.options.dpapi.v1:ai_services.api_key",
            Self::CustomHeader => b"hibi.options.dpapi.v1:ai_services.custom_header",
        }
    }
}

#[derive(Debug, Error)]
pub enum SecretStoreError {
    #[error("Windows DPAPI CryptProtectData failed (Win32 error {0})")]
    ProtectFailed(u32),
    #[error("Windows DPAPI CryptUnprotectData failed (Win32 error {0})")]
    UnprotectFailed(u32),
    #[error("AES-256-GCM encryption failed: {0}")]
    CryptoFailed(String),
    #[error("Failed to access local key vault: {0}")]
    KeyStoreFailed(String),
    #[error("Invalid secret envelope: {0}")]
    InvalidEnvelope(String),
    #[error("Decrypted content is not valid UTF-8")]
    InvalidUtf8,
    #[error("Cryptographic secret protection is unavailable on this platform")]
    Unavailable,
}

/// Non-secret status summary exposed to the frontend via `BootstrapPayload`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretStorageStatus {
    pub protected_at_rest: bool,
    pub backend: String,
    pub encrypted_field_count: usize,
    pub migrated_plaintext_count: usize,
    pub unreadable_count: usize,
}

impl Default for SecretStorageStatus {
    fn default() -> Self {
        let backend = if cfg!(windows) {
            "windows-dpapi"
        } else if cfg!(target_os = "macos") {
            "macos-keychain"
        } else if cfg!(target_os = "linux") {
            "linux-secret-service"
        } else {
            "local-keyfile-aes256gcm"
        };
        Self {
            protected_at_rest: true,
            backend: backend.to_string(),
            encrypted_field_count: 0,
            migrated_plaintext_count: 0,
            unreadable_count: 0,
        }
    }
}

/// Returns `true` when `value` carries the Windows DPAPI ciphertext envelope prefix.
pub fn is_dpapi_protected(value: &str) -> bool {
    value.trim().starts_with(DPAPI_SECRET_PREFIX)
}

/// Returns `true` when `value` carries the cross-platform AEAD ciphertext envelope prefix.
pub fn is_aead_protected(value: &str) -> bool {
    value.trim().starts_with(AEAD_SECRET_PREFIX)
}

/// Returns `true` when `value` carries ANY Hibi encrypted secret envelope (`dpapi:v1:` or `enc:v1:`).
pub fn is_protected_secret(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.starts_with(DPAPI_SECRET_PREFIX) || trimmed.starts_with(AEAD_SECRET_PREFIX)
}

/// Returns `true` when an HTTP custom header name typically carries credentials.
pub fn is_sensitive_header_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    const SENSITIVE_FRAGMENTS: &[&str] = &[
        "auth",
        "api-key",
        "apikey",
        "api_key",
        "x-key",
        "key",
        "token",
        "secret",
        "pass",
        "pwd",
        "cookie",
        "cred",
        "bearer",
        "signature",
        "private",
        "session",
    ];
    SENSITIVE_FRAGMENTS.iter().any(|frag| lower.contains(frag))
}

/// Returns `true` when a header value clearly resembles an API key or auth credential.
pub fn looks_like_secret_value(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return false;
    }
    if is_protected_secret(trimmed) {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("bearer ")
        || lower.starts_with("basic ")
        || lower.starts_with("token ")
        || lower.starts_with("apikey ")
        || lower.starts_with("api-key ")
    {
        return true;
    }
    const SECRET_PREFIXES: &[&str] = &[
        "sk-",
        "pk_",
        "rk_",
        "AIza",
        "ghp_",
        "gho_",
        "github_pat_",
        "xoxb-",
        "xoxp-",
        "hf_",
        "gsk_",
        "tvly-",
    ];
    SECRET_PREFIXES.iter().any(|p| trimmed.starts_with(p))
}

/// Returns `true` when a custom HTTP header should be encrypted at rest and redacted on export.
pub fn is_sensitive_custom_header(key: &str, value: &str) -> bool {
    !value.trim().is_empty() && (is_sensitive_header_name(key) || looks_like_secret_value(value))
}

/// Volatile memory wipe so sensitive bytes are not left behind on the heap or stack.
#[inline(never)]
pub fn scrub_bytes(buf: &mut [u8]) {
    for b in buf.iter_mut() {
        // SAFETY: `b` is a valid, aligned mutable reference inside `buf`.
        unsafe {
            std::ptr::write_volatile(b, 0u8);
        }
    }
    compiler_fence(Ordering::SeqCst);
}

/// Abstraction over platform secret encryption backends (Windows DPAPI, macOS Keychain
/// + AES-256-GCM, Linux Secret Service + AES-256-GCM, and hardened `0o600` local keyfile).
pub trait SecretCipher {
    fn is_available(&self) -> bool;
    fn backend_name(&self) -> &'static str;
    fn envelope_prefix(&self) -> &'static str {
        DPAPI_SECRET_PREFIX
    }
    fn protect(&self, plaintext: &[u8], scope: SecretScope) -> Result<Vec<u8>, SecretStoreError>;
    fn unprotect(&self, ciphertext: &[u8], scope: SecretScope) -> Result<Vec<u8>, SecretStoreError>;
}

/// Native Windows DPAPI cipher backed by `crypt32.dll` (`CryptProtectData` / `CryptUnprotectData`).
#[derive(Debug, Default, Clone, Copy)]
pub struct WindowsDpapiCipher;

#[cfg(windows)]
impl SecretCipher for WindowsDpapiCipher {
    fn is_available(&self) -> bool {
        true
    }

    fn backend_name(&self) -> &'static str {
        "windows-dpapi"
    }

    fn envelope_prefix(&self) -> &'static str {
        DPAPI_SECRET_PREFIX
    }

    fn protect(&self, plaintext: &[u8], scope: SecretScope) -> Result<Vec<u8>, SecretStoreError> {
        use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
        use windows_sys::Win32::Security::Cryptography::{
            CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        };

        let mut in_buf = plaintext.to_vec();
        let mut entropy_buf = scope.entropy().to_vec();

        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: u32::try_from(in_buf.len())
                .map_err(|_| SecretStoreError::InvalidEnvelope("segredo excede 4 GiB".into()))?,
            pbData: in_buf.as_mut_ptr(),
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy_buf.len() as u32,
            pbData: entropy_buf.as_mut_ptr(),
        };
        let mut out_blob = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };

        // SAFETY: `in_blob` and `entropy_blob` point to valid buffers alive for the call duration;
        // `out_blob` is allocated by DPAPI and freed via `LocalFree` below.
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                std::ptr::null(),
                &entropy_blob,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };

        scrub_bytes(&mut in_buf);

        if ok == 0 {
            // SAFETY: `GetLastError` is thread-local and safe to call after Win32 failure.
            let code = unsafe { GetLastError() };
            return Err(SecretStoreError::ProtectFailed(code));
        }

        if out_blob.pbData.is_null() {
            return Err(SecretStoreError::ProtectFailed(0));
        }

        // SAFETY: DPAPI guarantees `pbData` has `cbData` readable bytes until `LocalFree`.
        let ciphertext = unsafe {
            let slice = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize);
            let out = slice.to_vec();
            LocalFree(out_blob.pbData as _);
            out
        };

        Ok(ciphertext)
    }

    fn unprotect(&self, ciphertext: &[u8], scope: SecretScope) -> Result<Vec<u8>, SecretStoreError> {
        use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
        use windows_sys::Win32::Security::Cryptography::{
            CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        };

        let mut in_buf = ciphertext.to_vec();
        let mut entropy_buf = scope.entropy().to_vec();

        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: u32::try_from(in_buf.len())
                .map_err(|_| SecretStoreError::InvalidEnvelope("blob excede 4 GiB".into()))?,
            pbData: in_buf.as_mut_ptr(),
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy_buf.len() as u32,
            pbData: entropy_buf.as_mut_ptr(),
        };
        let mut out_blob = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };

        // SAFETY: `in_blob` and `entropy_blob` are valid for the duration of the call;
        // `out_blob` is scrubbed and freed via `LocalFree` before returning.
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                std::ptr::null_mut(),
                &entropy_blob,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };

        if ok == 0 {
            // SAFETY: `GetLastError` is thread-local and safe to call after Win32 failure.
            let code = unsafe { GetLastError() };
            return Err(SecretStoreError::UnprotectFailed(code));
        }

        if out_blob.pbData.is_null() {
            return Err(SecretStoreError::UnprotectFailed(0));
        }

        // SAFETY: `out_blob.pbData` is a writable Win32 heap allocation of `cbData` bytes;
        // we copy out the plaintext, immediately scrub the Win32 buffer, then call `LocalFree`.
        let plaintext = unsafe {
            let slice_mut =
                std::slice::from_raw_parts_mut(out_blob.pbData, out_blob.cbData as usize);
            let out = slice_mut.to_vec();
            scrub_bytes(slice_mut);
            LocalFree(out_blob.pbData as _);
            out
        };

        Ok(plaintext)
    }
}

#[cfg(not(windows))]
impl SecretCipher for WindowsDpapiCipher {
    fn is_available(&self) -> bool {
        false
    }

    fn backend_name(&self) -> &'static str {
        "unavailable"
    }

    fn protect(&self, _plaintext: &[u8], _scope: SecretScope) -> Result<Vec<u8>, SecretStoreError> {
        Err(SecretStoreError::Unavailable)
    }

    fn unprotect(
        &self,
        _ciphertext: &[u8],
        _scope: SecretScope,
    ) -> Result<Vec<u8>, SecretStoreError> {
        Err(SecretStoreError::Unavailable)
    }
}

/// Cross-platform authenticated encryption cipher using HKDF-SHA256 per-scope key derivation
/// + AES-256-GCM (96-bit CSPRNG nonce + scope AAD). Master key is zeroized on drop.
pub struct Aes256GcmCipher {
    master_key: [u8; MASTER_KEY_LEN],
    backend: &'static str,
}

impl Drop for Aes256GcmCipher {
    fn drop(&mut self) {
        scrub_bytes(&mut self.master_key);
    }
}

impl Aes256GcmCipher {
    pub fn new(master_key: [u8; MASTER_KEY_LEN], backend: &'static str) -> Self {
        Self {
            master_key,
            backend,
        }
    }

    fn derive_scope_key(&self, scope: SecretScope) -> Result<[u8; MASTER_KEY_LEN], SecretStoreError> {
        let hk = Hkdf::<Sha256>::new(Some(HKDF_SCOPE_SALT), &self.master_key);
        let mut subkey = [0u8; MASTER_KEY_LEN];
        hk.expand(scope.entropy(), &mut subkey)
            .map_err(|_| SecretStoreError::CryptoFailed("HKDF expand failed".into()))?;
        Ok(subkey)
    }
}

impl SecretCipher for Aes256GcmCipher {
    fn is_available(&self) -> bool {
        true
    }

    fn backend_name(&self) -> &'static str {
        self.backend
    }

    fn envelope_prefix(&self) -> &'static str {
        AEAD_SECRET_PREFIX
    }

    fn protect(&self, plaintext: &[u8], scope: SecretScope) -> Result<Vec<u8>, SecretStoreError> {
        let mut subkey = self.derive_scope_key(scope)?;
        let mut nonce_bytes = [0u8; AEAD_NONCE_LEN];
        getrandom::getrandom(&mut nonce_bytes).map_err(|e| {
            scrub_bytes(&mut subkey);
            SecretStoreError::CryptoFailed(format!("CSPRNG unavailable: {e}"))
        })?;

        let cipher = Aes256Gcm::new_from_slice(&subkey).map_err(|_| {
            scrub_bytes(&mut subkey);
            SecretStoreError::CryptoFailed("invalid key length".into())
        })?;
        let nonce = Nonce::from_slice(&nonce_bytes);
        let result = cipher.encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad: scope.entropy(),
            },
        );
        scrub_bytes(&mut subkey);

        let ct = result.map_err(|_| SecretStoreError::CryptoFailed("encryption failed".into()))?;
        let mut out = Vec::with_capacity(AEAD_NONCE_LEN + ct.len());
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    fn unprotect(&self, ciphertext: &[u8], scope: SecretScope) -> Result<Vec<u8>, SecretStoreError> {
        if ciphertext.len() < AEAD_NONCE_LEN + AEAD_TAG_LEN {
            return Err(SecretStoreError::InvalidEnvelope(
                "truncated AEAD blob".into(),
            ));
        }
        let (nonce_bytes, ct_and_tag) = ciphertext.split_at(AEAD_NONCE_LEN);
        let mut subkey = self.derive_scope_key(scope)?;
        let cipher = Aes256Gcm::new_from_slice(&subkey).map_err(|_| {
            scrub_bytes(&mut subkey);
            SecretStoreError::CryptoFailed("invalid key length".into())
        })?;
        let nonce = Nonce::from_slice(nonce_bytes);
        let result = cipher.decrypt(
            nonce,
            Payload {
                msg: ct_and_tag,
                aad: scope.entropy(),
            },
        );
        scrub_bytes(&mut subkey);

        result.map_err(|_| SecretStoreError::CryptoFailed("GCM authentication failed".into()))
    }
}

fn generate_random_master_key() -> Result<[u8; MASTER_KEY_LEN], SecretStoreError> {
    let mut key = [0u8; MASTER_KEY_LEN];
    getrandom::getrandom(&mut key)
        .map_err(|e| SecretStoreError::CryptoFailed(format!("CSPRNG unavailable: {e}")))?;
    Ok(key)
}

fn decode_master_key_b64(raw: &str) -> Result<[u8; MASTER_KEY_LEN], SecretStoreError> {
    let mut bytes = base64::engine::general_purpose::STANDARD
        .decode(raw.trim())
        .map_err(|_| SecretStoreError::KeyStoreFailed("malformed master key".into()))?;
    if bytes.len() != MASTER_KEY_LEN {
        scrub_bytes(&mut bytes);
        return Err(SecretStoreError::KeyStoreFailed(
            "invalid master key length".into(),
        ));
    }
    let mut key = [0u8; MASTER_KEY_LEN];
    key.copy_from_slice(&bytes);
    scrub_bytes(&mut bytes);
    Ok(key)
}

/// Computes a stable host + local-user fingerprint used as HKDF salt when deriving the
/// effective KEK from a local `0o600` fallback keyfile.
fn host_user_fingerprint(key_path: &Path) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"hibi.host_user.v1:");

    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let Ok(meta) = fs::metadata(key_path) {
            hasher.update(b"uid:");
            hasher.update(meta.uid().to_le_bytes());
        }
        for machine_id_path in ["/etc/machine-id", "/var/lib/dbus/machine-id"] {
            if let Ok(mid) = fs::read_to_string(machine_id_path) {
                let trimmed = mid.trim();
                if !trimmed.is_empty() {
                    hasher.update(b"mid:");
                    hasher.update(trimmed.as_bytes());
                    break;
                }
            }
        }
    }

    #[cfg(not(unix))]
    {
        let _ = key_path;
        if let Ok(computer) = std::env::var("COMPUTERNAME") {
            hasher.update(b"host:");
            hasher.update(computer.as_bytes());
        }
    }

    for var in ["USER", "LOGNAME", "USERNAME"] {
        if let Ok(val) = std::env::var(var) {
            if !val.trim().is_empty() {
                hasher.update(b"user:");
                hasher.update(val.trim().as_bytes());
                break;
            }
        }
    }

    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn bind_keyfile_key(raw_key: &[u8; MASTER_KEY_LEN], key_path: &Path) -> Result<[u8; MASTER_KEY_LEN], SecretStoreError> {
    let salt = host_user_fingerprint(key_path);
    let hk = Hkdf::<Sha256>::new(Some(&salt), raw_key);
    let mut bound = [0u8; MASTER_KEY_LEN];
    hk.expand(HKDF_KEYFILE_INFO, &mut bound)
        .map_err(|_| SecretStoreError::CryptoFailed("HKDF keyfile binding failed".into()))?;
    Ok(bound)
}

fn read_existing_keyfile_bound(key_path: &Path) -> Result<Option<[u8; MASTER_KEY_LEN]>, SecretStoreError> {
    if !key_path.exists() {
        return Ok(None);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Enforce strict 0600 owner-only permissions on existing keyfiles
        let _ = fs::set_permissions(key_path, fs::Permissions::from_mode(0o600));
    }
    let mut content = fs::read_to_string(key_path)
        .map_err(|e| SecretStoreError::KeyStoreFailed(e.to_string()))?;
    let mut raw_key = decode_master_key_b64(&content)?;
    // SAFETY: zeroing valid ASCII bytes in-place before dropping string
    unsafe {
        scrub_bytes(content.as_bytes_mut());
    }
    let bound = bind_keyfile_key(&raw_key, key_path);
    scrub_bytes(&mut raw_key);
    bound.map(Some)
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
fn securely_delete_file(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        let len = usize::try_from(meta.len()).unwrap_or(64).min(4096);
        if let Ok(mut f) = fs::OpenOptions::new().write(true).open(path) {
            let zeros = vec![0u8; len.max(64)];
            let _ = f.write_all(&zeros);
            let _ = f.sync_all();
        }
    }
    let _ = fs::remove_file(path);
}

/// Loads or atomically creates a `0o600` owner-only local keyfile in `data_dir`
/// and returns an `Aes256GcmCipher` bound to the current host + user.
pub fn resolve_keyfile_cipher(data_dir: &Path) -> Result<Aes256GcmCipher, SecretStoreError> {
    fs::create_dir_all(data_dir).map_err(|e| SecretStoreError::KeyStoreFailed(e.to_string()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(data_dir, fs::Permissions::from_mode(0o700));
    }

    let key_path = data_dir.join(KEYFILE_NAME);
    if let Some(bound_key) = read_existing_keyfile_bound(&key_path)? {
        return Ok(Aes256GcmCipher::new(bound_key, "local-keyfile-aes256gcm"));
    }

    let mut raw_key = generate_random_master_key()?;
    let mut encoded = base64::engine::general_purpose::STANDARD.encode(raw_key);

    let mut open_opts = fs::OpenOptions::new();
    open_opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open_opts.mode(0o600);
    }

    match open_opts.open(&key_path) {
        Ok(mut file) => {
            let write_res = file.write_all(encoded.as_bytes()).and_then(|_| file.sync_all());
            unsafe {
                scrub_bytes(encoded.as_bytes_mut());
            }
            if let Err(e) = write_res {
                scrub_bytes(&mut raw_key);
                let _ = fs::remove_file(&key_path);
                return Err(SecretStoreError::KeyStoreFailed(e.to_string()));
            }
            let bound = bind_keyfile_key(&raw_key, &key_path);
            scrub_bytes(&mut raw_key);
            Ok(Aes256GcmCipher::new(bound?, "local-keyfile-aes256gcm"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            unsafe {
                scrub_bytes(encoded.as_bytes_mut());
            }
            scrub_bytes(&mut raw_key);
            let bound_key = read_existing_keyfile_bound(&key_path)?.ok_or_else(|| {
                SecretStoreError::KeyStoreFailed("keyfile desapareceu durante leitura".into())
            })?;
            Ok(Aes256GcmCipher::new(bound_key, "local-keyfile-aes256gcm"))
        }
        Err(e) => {
            unsafe {
                scrub_bytes(encoded.as_bytes_mut());
            }
            scrub_bytes(&mut raw_key);
            Err(SecretStoreError::KeyStoreFailed(e.to_string()))
        }
    }
}

/// Decodes a base64 master key read back from an OS keyring, verifies exact byte equality
/// against `expected`, and immediately scrubs the readback string buffer.
#[allow(dead_code)]
fn verify_keyring_readback_b64(readback: &mut String, expected: &[u8; 32]) -> bool {
    let matches = decode_master_key_b64(readback)
        .map(|mut decoded| {
            let eq = decoded == *expected;
            scrub_bytes(&mut decoded);
            eq
        })
        .unwrap_or(false);
    unsafe {
        scrub_bytes(readback.as_bytes_mut());
    }
    matches
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
enum KeyringReadError {
    NoEntry,
    Unavailable,
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
trait KeyringSlot {
    fn get_password(&self) -> Result<String, KeyringReadError>;
    fn set_password(&self, secret: &str) -> Result<(), ()>;
    fn delete_credential(&self) -> Result<(), ()>;
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
struct OsKeyringSlot {
    entry: keyring::Entry,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl OsKeyringSlot {
    fn new(service: &str, account: &str) -> Option<Self> {
        keyring::Entry::new(service, account).ok().map(|entry| Self { entry })
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl KeyringSlot for OsKeyringSlot {
    fn get_password(&self) -> Result<String, KeyringReadError> {
        match self.entry.get_password() {
            Ok(secret) => Ok(secret),
            Err(keyring::Error::NoEntry) => Err(KeyringReadError::NoEntry),
            Err(_) => Err(KeyringReadError::Unavailable),
        }
    }

    fn set_password(&self, secret: &str) -> Result<(), ()> {
        self.entry.set_password(secret).map_err(|_| ())
    }

    fn delete_credential(&self) -> Result<(), ()> {
        self.entry.delete_credential().map_err(|_| ())
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
fn resolve_keyring_cipher_with_slot(
    data_dir: &Path,
    backend: &'static str,
    slot: &dyn KeyringSlot,
) -> Option<Aes256GcmCipher> {
    match slot.get_password() {
        Ok(mut stored_b64) => {
            let decoded = decode_master_key_b64(&stored_b64);
            unsafe {
                scrub_bytes(stored_b64.as_bytes_mut());
            }
            match decoded {
                Ok(key) => Some(Aes256GcmCipher::new(key, backend)),
                Err(_) => None,
            }
        }
        Err(KeyringReadError::NoEntry) => {
            // If a local keyfile already existed (e.g. headless first boot), migrate its bound
            // master key into the OS keyring so existing `Options.json` secrets stay decryptable!
            let key_path = data_dir.join(KEYFILE_NAME);
            let existing_key = read_existing_keyfile_bound(&key_path).ok().flatten();
            let migrated_from_file = existing_key.is_some();

            let mut key = match existing_key {
                Some(k) => k,
                None => generate_random_master_key().ok()?,
            };
            let mut b64 = base64::engine::general_purpose::STANDARD.encode(key);
            let stored = slot.set_password(&b64);
            unsafe {
                scrub_bytes(b64.as_bytes_mut());
            }
            if stored.is_err() {
                scrub_bytes(&mut key);
                return None;
            }
            // Mandatory round-trip read-back verification on BOTH fresh creation and migration:
            // catches ephemeral/headless Linux Secret Service backends or locked macOS Keychains
            // that accept set_password without persisting the identical 256-bit key.
            let readback_ok = match slot.get_password() {
                Ok(mut rb) => verify_keyring_readback_b64(&mut rb, &key),
                Err(_) => false,
            };
            if !readback_ok {
                let _ = slot.delete_credential();
                scrub_bytes(&mut key);
                return None;
            }
            if migrated_from_file {
                securely_delete_file(&key_path);
            }
            Some(Aes256GcmCipher::new(key, backend))
        }
        Err(KeyringReadError::Unavailable) => None,
    }
}

/// Attempts to load (or create / migrate from keyfile) the 256-bit master key in the
/// native OS keyring (Apple Keychain on macOS, Secret Service D-Bus on Linux).
/// Returns `None` if no OS keyring daemon is reachable or if a written key fails
/// round-trip read-back verification, so caller falls back cleanly to the hardened
/// `0o600` local keyfile (`local-keyfile-aes256gcm`).
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn try_resolve_os_keyring_cipher(data_dir: &Path) -> Option<Aes256GcmCipher> {
    let backend: &'static str = if cfg!(target_os = "macos") {
        "macos-keychain"
    } else {
        "linux-secret-service"
    };
    let slot = OsKeyringSlot::new(KEYRING_SERVICE_NAME, KEYRING_ACCOUNT_NAME)?;
    resolve_keyring_cipher_with_slot(data_dir, backend, &slot)
}

#[cfg(not(windows))]
static UNIX_CIPHER_CACHE: Lazy<Mutex<HashMap<PathBuf, Arc<Aes256GcmCipher>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

#[cfg(not(windows))]
fn resolve_unix_cipher(data_dir: &Path) -> Result<Arc<Aes256GcmCipher>, SecretStoreError> {
    let cache_key = fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    if let Ok(guard) = UNIX_CIPHER_CACHE.lock() {
        if let Some(cached) = guard.get(&cache_key) {
            return Ok(Arc::clone(cached));
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let cipher = match try_resolve_os_keyring_cipher(data_dir) {
        Some(c) => c,
        None => resolve_keyfile_cipher(data_dir)?,
    };

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let cipher = resolve_keyfile_cipher(data_dir)?;

    let arc = Arc::new(cipher);
    let final_key = fs::canonicalize(data_dir).unwrap_or(cache_key);
    if let Ok(mut guard) = UNIX_CIPHER_CACHE.lock() {
        guard.insert(final_key, Arc::clone(&arc));
    }
    Ok(arc)
}

#[cfg(not(windows))]
fn default_key_storage_dir() -> PathBuf {
    dirs_next::config_dir()
        .or_else(dirs_next::data_local_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("Hibi")
}

/// Returns the non-secret default status for the active platform cipher in `data_dir`.
pub fn default_secret_storage_status(data_dir: &Path) -> SecretStorageStatus {
    #[cfg(windows)]
    {
        let _ = data_dir;
        SecretStorageStatus {
            protected_at_rest: true,
            backend: "windows-dpapi".to_string(),
            encrypted_field_count: 0,
            migrated_plaintext_count: 0,
            unreadable_count: 0,
        }
    }
    #[cfg(not(windows))]
    {
        match resolve_unix_cipher(data_dir) {
            Ok(cipher) => SecretStorageStatus {
                protected_at_rest: cipher.is_available(),
                backend: cipher.backend_name().to_string(),
                encrypted_field_count: 0,
                migrated_plaintext_count: 0,
                unreadable_count: 0,
            },
            Err(_) => SecretStorageStatus {
                protected_at_rest: false,
                backend: "unavailable".to_string(),
                encrypted_field_count: 0,
                migrated_plaintext_count: 0,
                unreadable_count: 0,
            },
        }
    }
}

/// Protects a single secret string into the active cipher's versioned envelope
/// (`"dpapi:v1:<base64>"` on Windows or `"enc:v1:<base64>"` on macOS/Linux).
/// Empty strings remain empty; already-protected strings matching the active prefix
/// are returned as-is (idempotent).
pub fn protect_secret_value_with<C: SecretCipher>(
    cipher: &C,
    value: &str,
    scope: SecretScope,
) -> Result<String, SecretStoreError> {
    if value.is_empty() {
        return Ok(String::new());
    }
    let trimmed = value.trim();
    let prefix = cipher.envelope_prefix();
    if trimmed.starts_with(prefix) {
        return Ok(trimmed.to_string());
    }
    if is_protected_secret(trimmed) {
        return Err(SecretStoreError::InvalidEnvelope(
            "encrypted envelope from another platform cannot be re-encrypted".into(),
        ));
    }
    let encrypted = cipher.protect(value.as_bytes(), scope)?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(encrypted);
    Ok(format!("{prefix}{b64}"))
}

/// Unprotects a single secret string loaded from `Options.json`.
///
/// Returns `(plaintext_or_empty, was_plaintext_legacy, failed_to_decrypt)`.
pub fn unprotect_secret_value_with<C: SecretCipher>(
    cipher: &C,
    stored: &str,
    scope: SecretScope,
) -> (String, bool, bool) {
    if stored.is_empty() {
        return (String::new(), false, false);
    }
    let trimmed = stored.trim();
    let prefix = cipher.envelope_prefix();
    if let Some(b64_payload) = trimmed.strip_prefix(prefix) {
        let decoded = match base64::engine::general_purpose::STANDARD.decode(b64_payload.trim()) {
            Ok(bytes) if !bytes.is_empty() => bytes,
            _ => return (String::new(), false, true),
        };
        match cipher.unprotect(&decoded, scope) {
            Ok(mut bytes) => match String::from_utf8(bytes.clone()) {
                Ok(text) => {
                    scrub_bytes(&mut bytes);
                    (text, false, false)
                }
                Err(_) => {
                    scrub_bytes(&mut bytes);
                    (String::new(), false, true)
                }
            },
            Err(_) => (String::new(), false, true),
        }
    } else if is_protected_secret(trimmed) {
        // Foreign platform envelope (e.g., Windows dpapi:v1 copied to macOS/Linux or vice versa):
        // clear safely in memory so ciphertext is never leaked over HTTP or treated as plaintext.
        (String::new(), false, true)
    } else {
        // Legacy plaintext secret found on disk — keep in memory and flag for auto-migration.
        (stored.to_string(), true, false)
    }
}

/// Returns a cloned copy of `options` ready to serialize to `Options.json`, with all
/// non-empty secrets encrypted via `cipher`.
///
/// Strict no-plaintext invariant: if `cipher.is_available()` is `false` and `options`
/// contains any populated secret field, returns `Err(SecretStoreError::Unavailable)`
/// instead of silently writing plaintext to disk.
pub fn protect_options_for_disk_with<C: SecretCipher>(
    cipher: &C,
    options: &Options,
) -> Result<(Options, usize), SecretStoreError> {
    let mut disk = options.clone();
    if !cipher.is_available() {
        if count_secret_fields(options) > 0 {
            return Err(SecretStoreError::Unavailable);
        }
        return Ok((disk, 0));
    }

    let mut protected_count = 0usize;

    if !disk.advanced.ocr_api_key.is_empty() {
        disk.advanced.ocr_api_key = protect_secret_value_with(
            cipher,
            &disk.advanced.ocr_api_key,
            SecretScope::OcrApiKey,
        )?;
        protected_count += 1;
    }

    if !disk.advanced.libre_translate_api_key.is_empty() {
        disk.advanced.libre_translate_api_key = protect_secret_value_with(
            cipher,
            &disk.advanced.libre_translate_api_key,
            SecretScope::LibreTranslateApiKey,
        )?;
        protected_count += 1;
    }

    if !disk.advanced.google_lens_api_key.is_empty() {
        disk.advanced.google_lens_api_key = protect_secret_value_with(
            cipher,
            &disk.advanced.google_lens_api_key,
            SecretScope::GoogleLensApiKey,
        )?;
        protected_count += 1;
    }

    if !disk.proxy.password.is_empty() {
        disk.proxy.password = protect_secret_value_with(
            cipher,
            &disk.proxy.password,
            SecretScope::ProxyPassword,
        )?;
        protected_count += 1;
    }

    for svc in &mut disk.ai_services.services {
        if !svc.api_key.is_empty() {
            svc.api_key = protect_secret_value_with(cipher, &svc.api_key, SecretScope::AiApiKey)?;
            protected_count += 1;
        }
        for hdr in &mut svc.custom_headers {
            if is_sensitive_custom_header(&hdr.key, &hdr.value) {
                hdr.value = protect_secret_value_with(
                    cipher,
                    &hdr.value,
                    SecretScope::CustomHeader,
                )?;
                protected_count += 1;
            }
        }
    }

    Ok((disk, protected_count))
}

/// Decrypts all protected envelopes inside `options` in place after reading `Options.json`
/// and returns a non-secret `SecretStorageStatus` describing encryption state and any
/// legacy plaintext migration or unreadable blobs.
pub fn unprotect_options_in_place_with<C: SecretCipher>(
    cipher: &C,
    options: &mut Options,
) -> SecretStorageStatus {
    let mut encrypted_field_count = 0usize;
    let mut migrated_plaintext_count = 0usize;
    let mut unreadable_count = 0usize;

    let mut process = |field: &mut String, scope: SecretScope| {
        if field.is_empty() {
            return;
        }
        let (plain, was_plaintext, failed) = unprotect_secret_value_with(cipher, field, scope);
        *field = plain;
        if failed {
            unreadable_count += 1;
        } else if was_plaintext {
            migrated_plaintext_count += 1;
            if cipher.is_available() {
                encrypted_field_count += 1;
            }
        } else {
            encrypted_field_count += 1;
        }
    };

    process(&mut options.advanced.ocr_api_key, SecretScope::OcrApiKey);
    process(
        &mut options.advanced.libre_translate_api_key,
        SecretScope::LibreTranslateApiKey,
    );
    process(
        &mut options.advanced.google_lens_api_key,
        SecretScope::GoogleLensApiKey,
    );
    process(&mut options.proxy.password, SecretScope::ProxyPassword);

    for svc in &mut options.ai_services.services {
        process(&mut svc.api_key, SecretScope::AiApiKey);
        for hdr in &mut svc.custom_headers {
            if is_protected_secret(&hdr.value) || is_sensitive_custom_header(&hdr.key, &hdr.value) {
                process(&mut hdr.value, SecretScope::CustomHeader);
            }
        }
    }

    SecretStorageStatus {
        protected_at_rest: cipher.is_available(),
        backend: cipher.backend_name().to_string(),
        encrypted_field_count,
        migrated_plaintext_count,
        unreadable_count,
    }
}

/// Counts all currently populated secret fields in an in-memory `Options` struct.
pub fn count_secret_fields(options: &Options) -> usize {
    let mut count = 0usize;
    if !options.advanced.ocr_api_key.trim().is_empty() {
        count += 1;
    }
    if !options.advanced.libre_translate_api_key.trim().is_empty() {
        count += 1;
    }
    if !options.proxy.password.trim().is_empty() {
        count += 1;
    }
    for svc in &options.ai_services.services {
        if !svc.api_key.trim().is_empty() {
            count += 1;
        }
        for hdr in &svc.custom_headers {
            if is_sensitive_custom_header(&hdr.key, &hdr.value) {
                count += 1;
            }
        }
    }
    count
}

/// Protects `options` for disk using the active platform backend (Windows DPAPI on Windows,
/// Apple Keychain / Linux Secret Service / `0o600` local keyfile + AES-256-GCM on Unix).
pub fn protect_options_for_disk_in_dir(
    options: &Options,
    data_dir: &Path,
) -> Result<(Options, usize, &'static str), SecretStoreError> {
    #[cfg(windows)]
    {
        let _ = data_dir;
        let (disk, count) = protect_options_for_disk_with(&WindowsDpapiCipher, options)?;
        Ok((disk, count, WindowsDpapiCipher.backend_name()))
    }
    #[cfg(not(windows))]
    {
        let cipher = resolve_unix_cipher(data_dir)?;
        let (disk, count) = protect_options_for_disk_with(cipher.as_ref(), options)?;
        Ok((disk, count, cipher.backend_name()))
    }
}

/// Unprotects `options` in place using the active platform backend in `data_dir`.
pub fn unprotect_options_in_place_in_dir(
    options: &mut Options,
    data_dir: &Path,
) -> SecretStorageStatus {
    #[cfg(windows)]
    {
        let _ = data_dir;
        unprotect_options_in_place_with(&WindowsDpapiCipher, options)
    }
    #[cfg(not(windows))]
    {
        match resolve_unix_cipher(data_dir) {
            Ok(cipher) => unprotect_options_in_place_with(cipher.as_ref(), options),
            Err(_) => unprotect_options_in_place_with(&WindowsDpapiCipher, options),
        }
    }
}

/// Convenience wrapper using the active platform cipher (and default config dir on Unix).
pub fn protect_options_for_disk(options: &Options) -> Result<(Options, usize), SecretStoreError> {
    #[cfg(windows)]
    {
        protect_options_for_disk_with(&WindowsDpapiCipher, options)
    }
    #[cfg(not(windows))]
    {
        let dir = default_key_storage_dir();
        let (disk, count, _) = protect_options_for_disk_in_dir(options, &dir)?;
        Ok((disk, count))
    }
}

/// Convenience wrapper using the active platform cipher (and default config dir on Unix).
pub fn unprotect_options_in_place(options: &mut Options) -> SecretStorageStatus {
    #[cfg(windows)]
    {
        unprotect_options_in_place_with(&WindowsDpapiCipher, options)
    }
    #[cfg(not(windows))]
    {
        let dir = default_key_storage_dir();
        unprotect_options_in_place_in_dir(options, &dir)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_services::{AiCapability, AiCustomHeader, AiServiceConfig};

    struct UnavailableCipher;

    impl SecretCipher for UnavailableCipher {
        fn is_available(&self) -> bool {
            false
        }
        fn backend_name(&self) -> &'static str {
            "unavailable"
        }
        fn protect(
            &self,
            _plaintext: &[u8],
            _scope: SecretScope,
        ) -> Result<Vec<u8>, SecretStoreError> {
            Err(SecretStoreError::Unavailable)
        }
        fn unprotect(
            &self,
            _ciphertext: &[u8],
            _scope: SecretScope,
        ) -> Result<Vec<u8>, SecretStoreError> {
            Err(SecretStoreError::Unavailable)
        }
    }

    fn sample_options_with_secrets() -> Options {
        let mut opts = Options::default();
        opts.advanced.ocr_api_key = "ocr-live-key-999".to_string();
        opts.proxy.password = "proxy-p@ss-123".to_string();
        opts.ai_services.services.push(AiServiceConfig {
            id: "openai-1".to_string(),
            name: "OpenAI".to_string(),
            capability: AiCapability::Translation,
            api_key: "sk-proj-super-secret-value".to_string(),
            custom_headers: vec![
                AiCustomHeader {
                    key: "Authorization".to_string(),
                    value: "Bearer custom-token-abc".to_string(),
                },
                AiCustomHeader {
                    key: "X-Title".to_string(),
                    value: "Hibi Desktop".to_string(),
                },
            ],
            ..AiServiceConfig::default()
        });
        opts
    }

    #[test]
    fn aes256gcm_protects_all_secrets_with_random_nonces_and_never_leaves_plaintext() {
        let cipher = Aes256GcmCipher::new([0x42u8; 32], "macos-keychain");
        let opts = sample_options_with_secrets();
        let (disk, count) = protect_options_for_disk_with(&cipher, &opts).expect("protect");
        assert_eq!(count, 4);

        let json = serde_json::to_string_pretty(&disk).expect("serialize");
        assert!(!json.contains("ocr-live-key-999"));
        assert!(!json.contains("proxy-p@ss-123"));
        assert!(!json.contains("sk-proj-super-secret-value"));
        assert!(!json.contains("custom-token-abc"));
        assert!(json.contains("Hibi Desktop"));
        assert!(is_aead_protected(&disk.advanced.ocr_api_key));
        assert!(is_protected_secret(&disk.advanced.ocr_api_key));
        assert!(is_aead_protected(&disk.proxy.password));
        assert!(is_aead_protected(&disk.ai_services.services[0].api_key));
        assert!(is_aead_protected(
            &disk.ai_services.services[0].custom_headers[0].value
        ));
        assert!(!is_protected_secret(
            &disk.ai_services.services[0].custom_headers[1].value
        ));

        // Fresh encryption of the same plaintext produces a distinct random-nonce ciphertext
        let (disk_fresh, _) = protect_options_for_disk_with(&cipher, &opts).expect("protect 2");
        assert_ne!(disk.proxy.password, disk_fresh.proxy.password);

        // Idempotent: re-protecting already-encrypted copy does not double-encrypt
        let (disk_idem, count2) = protect_options_for_disk_with(&cipher, &disk).expect("idempotent");
        assert_eq!(count2, 4);
        assert_eq!(disk.proxy.password, disk_idem.proxy.password);

        // Roundtrip decrypt restores exact plaintext in memory
        let mut loaded = disk;
        let status = unprotect_options_in_place_with(&cipher, &mut loaded);
        assert!(status.protected_at_rest);
        assert_eq!(status.backend, "macos-keychain");
        assert_eq!(status.encrypted_field_count, 4);
        assert_eq!(status.migrated_plaintext_count, 0);
        assert_eq!(status.unreadable_count, 0);
        assert_eq!(loaded.advanced.ocr_api_key, "ocr-live-key-999");
        assert_eq!(loaded.proxy.password, "proxy-p@ss-123");
        assert_eq!(
            loaded.ai_services.services[0].api_key,
            "sk-proj-super-secret-value"
        );
        assert_eq!(
            loaded.ai_services.services[0].custom_headers[0].value,
            "Bearer custom-token-abc"
        );
        assert_eq!(
            loaded.ai_services.services[0].custom_headers[1].value,
            "Hibi Desktop"
        );
    }

    #[test]
    fn detects_legacy_plaintext_blocks_cross_scope_swap_and_clears_foreign_envelopes() {
        let cipher = Aes256GcmCipher::new([0x11u8; 32], "linux-secret-service");
        let mut legacy = sample_options_with_secrets();
        let status = unprotect_options_in_place_with(&cipher, &mut legacy);
        assert_eq!(status.migrated_plaintext_count, 4);
        assert_eq!(status.unreadable_count, 0);
        assert_eq!(legacy.proxy.password, "proxy-p@ss-123");

        // Cross-scope ciphertext swap must fail GCM AAD + HKDF subkey verification
        let (mut disk, _) = protect_options_for_disk_with(&cipher, &legacy).expect("protect");
        disk.proxy.password = disk.advanced.ocr_api_key.clone();
        // Foreign DPAPI envelope on Unix must be cleared safely (not treated as plaintext)
        disk.ai_services.services[0].api_key = "dpapi:v1:AQAAANCMnd8BFdER".to_string();

        let swap_status = unprotect_options_in_place_with(&cipher, &mut disk);
        assert_eq!(swap_status.unreadable_count, 2);
        assert!(disk.proxy.password.is_empty());
        assert!(disk.ai_services.services[0].api_key.is_empty());
        assert!(!is_protected_secret(&disk.proxy.password));
    }

    #[test]
    fn clears_unreadable_blobs_from_other_key_and_refuses_plaintext_downgrade() {
        let user_a = Aes256GcmCipher::new([0xAAu8; 32], "linux-secret-service");
        let user_b = Aes256GcmCipher::new([0xBBu8; 32], "linux-secret-service");
        let (mut disk_from_a, _) =
            protect_options_for_disk_with(&user_a, &sample_options_with_secrets())
                .expect("protect");

        let status = unprotect_options_in_place_with(&user_b, &mut disk_from_a);
        assert_eq!(status.unreadable_count, 4);
        assert!(disk_from_a.advanced.ocr_api_key.is_empty());
        assert!(disk_from_a.proxy.password.is_empty());
        assert!(disk_from_a.ai_services.services[0].api_key.is_empty());
        assert!(disk_from_a.ai_services.services[0].custom_headers[0]
            .value
            .is_empty());
        assert_eq!(
            disk_from_a.ai_services.services[0].custom_headers[1].value,
            "Hibi Desktop"
        );

        // Strict no-plaintext invariant: UnavailableCipher refuses saving populated secrets
        let err = protect_options_for_disk_with(&UnavailableCipher, &sample_options_with_secrets());
        assert!(matches!(err, Err(SecretStoreError::Unavailable)));

        // Non-secret options still save cleanly even when cipher is unavailable
        let ok = protect_options_for_disk_with(&UnavailableCipher, &Options::default());
        assert!(ok.is_ok());
    }

    #[test]
    fn keyfile_fallback_persists_bound_key_and_roundtrips_secrets() {
        let tmp = std::env::temp_dir().join(format!(
            "hibi-keyfile-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let cipher1 = resolve_keyfile_cipher(&tmp).expect("create keyfile cipher");
        assert_eq!(cipher1.backend_name(), "local-keyfile-aes256gcm");
        assert!(tmp.join(KEYFILE_NAME).exists());

        let (mut disk, count) =
            protect_options_for_disk_with(&cipher1, &sample_options_with_secrets())
                .expect("encrypt");
        assert_eq!(count, 4);
        assert!(is_aead_protected(&disk.proxy.password));

        // Reloading keyfile from same directory reproduces identical bound master key
        let cipher2 = resolve_keyfile_cipher(&tmp).expect("reload keyfile cipher");
        let status = unprotect_options_in_place_with(&cipher2, &mut disk);
        assert_eq!(status.unreadable_count, 0);
        assert_eq!(disk.proxy.password, "proxy-p@ss-123");
        assert_eq!(
            disk.ai_services.services[0].api_key,
            "sk-proj-super-secret-value"
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn scrub_bytes_zeros_entire_buffer() {
        let mut secret = b"top-secret-buffer".to_vec();
        scrub_bytes(&mut secret);
        assert!(secret.iter().all(|&b| b == 0));
    }

    #[test]
    fn keyring_readback_verification_matches_and_scrubs_buffer() {
        let expected = [0x42u8; 32];
        let mut matching = base64::engine::general_purpose::STANDARD.encode(expected);
        assert!(verify_keyring_readback_b64(&mut matching, &expected));
        assert!(matching.as_bytes().iter().all(|&b| b == 0));

        let mut wrong = base64::engine::general_purpose::STANDARD.encode([0x99u8; 32]);
        assert!(!verify_keyring_readback_b64(&mut wrong, &expected));
        assert!(wrong.as_bytes().iter().all(|&b| b == 0));

        let mut invalid = "not-valid-base64!!!".to_string();
        assert!(!verify_keyring_readback_b64(&mut invalid, &expected));
        assert!(invalid.as_bytes().iter().all(|&b| b == 0));
    }

    #[test]
    fn keyring_slot_state_machine_handles_migration_readback_failure_and_unavailable() {
        use std::sync::Mutex as StdMutex;

        enum MockMode {
            Normal,
            CorruptReadback,
            Unavailable,
        }

        struct MockKeyringSlot {
            mode: MockMode,
            stored: StdMutex<Option<String>>,
            deleted: StdMutex<bool>,
        }

        impl KeyringSlot for MockKeyringSlot {
            fn get_password(&self) -> Result<String, KeyringReadError> {
                match self.mode {
                    MockMode::Unavailable => Err(KeyringReadError::Unavailable),
                    MockMode::CorruptReadback => {
                        if self.stored.lock().unwrap().is_some() {
                            Ok(base64::engine::general_purpose::STANDARD.encode([0x11u8; 32]))
                        } else {
                            Err(KeyringReadError::NoEntry)
                        }
                    }
                    MockMode::Normal => match self.stored.lock().unwrap().clone() {
                        Some(v) => Ok(v),
                        None => Err(KeyringReadError::NoEntry),
                    },
                }
            }
            fn set_password(&self, secret: &str) -> Result<(), ()> {
                if matches!(self.mode, MockMode::Unavailable) {
                    return Err(());
                }
                *self.stored.lock().unwrap() = Some(secret.to_string());
                Ok(())
            }
            fn delete_credential(&self) -> Result<(), ()> {
                *self.stored.lock().unwrap() = None;
                *self.deleted.lock().unwrap() = true;
                Ok(())
            }
        }

        let tmp = std::env::temp_dir().join(format!(
            "hibi-keyring-sm-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));

        // 1. Seed a local keyfile + encrypted Options (simulates headless first boot)
        let kf_cipher = resolve_keyfile_cipher(&tmp).expect("seed keyfile");
        let (mut disk_opts, count) =
            protect_options_for_disk_with(&kf_cipher, &sample_options_with_secrets())
                .expect("encrypt with keyfile");
        assert_eq!(count, 4);
        assert!(tmp.join(KEYFILE_NAME).exists());

        // 2. Corrupt readback must abort migration, delete bad credential, and preserve keyfile
        let bad_slot = MockKeyringSlot {
            mode: MockMode::CorruptReadback,
            stored: StdMutex::new(None),
            deleted: StdMutex::new(false),
        };
        assert!(resolve_keyring_cipher_with_slot(&tmp, "linux-secret-service", &bad_slot).is_none());
        assert!(*bad_slot.deleted.lock().unwrap());
        assert!(tmp.join(KEYFILE_NAME).exists(), "keyfile must survive failed migration");

        // 3. Unavailable keyring returns None cleanly without touching keyfile
        let unavail_slot = MockKeyringSlot {
            mode: MockMode::Unavailable,
            stored: StdMutex::new(None),
            deleted: StdMutex::new(false),
        };
        assert!(resolve_keyring_cipher_with_slot(&tmp, "macos-keychain", &unavail_slot).is_none());
        assert!(tmp.join(KEYFILE_NAME).exists());

        // 4. Healthy keyring migrates bound keyfile key, verifies read-back, deletes keyfile,
        //    and decrypts pre-existing Options.json without losing a single secret!
        let good_slot = MockKeyringSlot {
            mode: MockMode::Normal,
            stored: StdMutex::new(None),
            deleted: StdMutex::new(false),
        };
        let migrated = resolve_keyring_cipher_with_slot(&tmp, "linux-secret-service", &good_slot)
            .expect("healthy migration");
        assert_eq!(migrated.backend_name(), "linux-secret-service");
        assert!(!tmp.join(KEYFILE_NAME).exists(), "migrated keyfile must be securely deleted");

        let status = unprotect_options_in_place_with(&migrated, &mut disk_opts);
        assert_eq!(status.unreadable_count, 0);
        assert_eq!(disk_opts.proxy.password, "proxy-p@ss-123");
        assert_eq!(
            disk_opts.ai_services.services[0].api_key,
            "sk-proj-super-secret-value"
        );

        // 5. Subsequent lookup loads the persisted key straight from the keyring
        let reloaded = resolve_keyring_cipher_with_slot(&tmp, "linux-secret-service", &good_slot)
            .expect("reload from keyring");
        let (mut disk2, _) = protect_options_for_disk_with(&migrated, &sample_options_with_secrets())
            .expect("re-encrypt");
        let status2 = unprotect_options_in_place_with(&reloaded, &mut disk2);
        assert_eq!(status2.unreadable_count, 0);
        assert_eq!(disk2.advanced.ocr_api_key, "ocr-live-key-999");

        let _ = fs::remove_dir_all(&tmp);
    }

    /// Live OS keyring roundtrip (Apple Keychain on macOS, Secret Service D-Bus on Linux)
    /// plus headless `0o600` keyfile fallback verification.
    ///
    /// Scoped to `#[cfg(any(target_os = "macos", target_os = "linux"))]` by design:
    /// - Windows does not use the Unix `keyring` crate; Windows encrypts directly with
    ///   native Win32 DPAPI (`native_windows_dpapi_roundtrip_and_scope_isolation` below).
    /// - The migration/readback state machine (`keyring_slot_state_machine_handles_*`)
    ///   runs on ALL hosts including Windows via the `KeyringSlot` trait.
    /// - Live macOS/Linux execution is enforced in CI via
    ///   `.github/workflows/cross-platform-rust-tests.yml` and `.github/workflows/release.yml`
    ///   with `HIBI_REQUIRE_LIVE_KEYRING=1` and `HIBI_REQUIRE_HEADLESS_FALLBACK=1`.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn native_os_keyring_live_runtime_roundtrip_and_readback() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let account = format!("hibi-ci-live-test-{}-{nanos}", std::process::id());
        let tmp = std::env::temp_dir().join(format!("hibi-live-keyring-{}-{nanos}", std::process::id()));
        let expected_backend = if cfg!(target_os = "macos") {
            "macos-keychain"
        } else {
            "linux-secret-service"
        };

        struct CleanupGuard<'a> {
            slot: Option<&'a OsKeyringSlot>,
            dir: &'a Path,
        }
        impl Drop for CleanupGuard<'_> {
            fn drop(&mut self) {
                if let Some(slot) = self.slot {
                    let _ = slot.delete_credential();
                }
                let _ = fs::remove_dir_all(self.dir);
            }
        }

        let slot_opt = OsKeyringSlot::new(KEYRING_SERVICE_NAME, &account);
        let _guard = CleanupGuard {
            slot: slot_opt.as_ref(),
            dir: &tmp,
        };

        let require_live = std::env::var("HIBI_REQUIRE_LIVE_KEYRING").ok().as_deref() == Some("1");
        let require_headless =
            std::env::var("HIBI_REQUIRE_HEADLESS_FALLBACK").ok().as_deref() == Some("1");

        let resolved = slot_opt
            .as_ref()
            .and_then(|slot| resolve_keyring_cipher_with_slot(&tmp, expected_backend, slot));

        match resolved {
            Some(cipher1) => {
                assert!(
                    !require_headless,
                    "Expected headless keyfile fallback when HIBI_REQUIRE_HEADLESS_FALLBACK=1"
                );
                assert_eq!(cipher1.backend_name(), expected_backend);

                let (mut disk, count) =
                    protect_options_for_disk_with(&cipher1, &sample_options_with_secrets())
                        .expect("encrypt via live OS keyring");
                assert_eq!(count, 4);
                assert!(is_aead_protected(&disk.proxy.password));
                assert!(!disk.proxy.password.contains("proxy-p@ss-123"));

                // Re-resolve a brand-new OsKeyringSlot to verify real OS persistence across lookups
                let slot2 = OsKeyringSlot::new(KEYRING_SERVICE_NAME, &account)
                    .expect("reopen isolated OS keyring entry");
                let cipher2 = resolve_keyring_cipher_with_slot(&tmp, expected_backend, &slot2)
                    .expect("read back persisted key from live OS keyring");
                assert_eq!(cipher2.backend_name(), expected_backend);

                let status = unprotect_options_in_place_with(&cipher2, &mut disk);
                assert!(status.protected_at_rest);
                assert_eq!(status.unreadable_count, 0);
                assert_eq!(disk.proxy.password, "proxy-p@ss-123");
                assert_eq!(disk.advanced.ocr_api_key, "ocr-live-key-999");
                assert_eq!(
                    disk.ai_services.services[0].api_key,
                    "sk-proj-super-secret-value"
                );
            }
            None => {
                assert!(
                    !require_live,
                    "Live OS keyring ({expected_backend}) was required by HIBI_REQUIRE_LIVE_KEYRING=1 but unavailable"
                );
                // Headless fallback path must still encrypt cleanly at rest (never plaintext!)
                let kf = resolve_keyfile_cipher(&tmp).expect("headless keyfile fallback");
                assert_eq!(kf.backend_name(), "local-keyfile-aes256gcm");
                let (mut disk, count) =
                    protect_options_for_disk_with(&kf, &sample_options_with_secrets())
                        .expect("encrypt via headless keyfile");
                assert_eq!(count, 4);
                assert!(is_aead_protected(&disk.proxy.password));
                let status = unprotect_options_in_place_with(&kf, &mut disk);
                assert_eq!(status.unreadable_count, 0);
                assert_eq!(disk.proxy.password, "proxy-p@ss-123");
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn native_windows_dpapi_roundtrip_and_scope_isolation() {
        let opts = sample_options_with_secrets();
        let (mut disk, count) = protect_options_for_disk(&opts).expect("DPAPI protect");
        assert_eq!(count, 4);
        assert!(is_dpapi_protected(&disk.proxy.password));
        assert!(!disk.proxy.password.contains("proxy-p@ss-123"));

        let status = unprotect_options_in_place(&mut disk);
        assert!(status.protected_at_rest);
        assert_eq!(status.backend, "windows-dpapi");
        assert_eq!(status.unreadable_count, 0);
        assert_eq!(disk.proxy.password, "proxy-p@ss-123");
        assert_eq!(disk.advanced.ocr_api_key, "ocr-live-key-999");
        assert_eq!(
            disk.ai_services.services[0].api_key,
            "sk-proj-super-secret-value"
        );
    }
}
