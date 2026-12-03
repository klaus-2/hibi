# Security Policy

## Supported Versions

Security fixes are released for the latest minor version of Hibi.

| Version | Supported          |
| ------- | ------------------ |
| 1.x     | :white_check_mark: |
| < 1.0   | :x:                |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, report them privately using [GitHub Security Advisories](https://github.com/hibi-app/hibi/security/advisories/new).

When submitting a report, please include:

- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Affected version(s), operating system, and runtime mode (Tauri desktop vs. web preview).
- Any suggested remediation if known.

### Response Timeline

- **Acknowledgment**: Within 3 business days.
- **Triage & initial assessment**: Within 7 business days.
- **Coordinated disclosure**: We will work with you to verify a fix and agree on a disclosure date before publishing release notes or advisories.

## Security Scope & Architecture

Areas of particular security sensitivity in Hibi include:

- **Credential & secret storage** (`src-tauri/src/secret_store.rs`): OS-backed protection via Windows DPAPI, macOS Keychain, and Linux Secret Service, plus `0o600` private file permissions for encrypted config stores.
- **Plugin runtime & signing** (`docs/plugins/SECURITY_AND_PERMISSIONS.md`): Ed25519 signature verification, manifest permission enforcement, and host/network isolation.
- **Network & SSRF defenses**: Allowlisted translation/dictionary endpoints, proxy handling, and local server bindings.
- **Desktop IPC & Tauri capabilities** (`src-tauri/capabilities/default.json`): Scoped window permissions and event channels (`hibi://`).
