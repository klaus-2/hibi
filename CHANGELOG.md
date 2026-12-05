# Changelog

All notable changes to **Hibi** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-12-05

### Added
- Modern live dictionary engine across Rust (`modern_dictionary.rs`) and Express (`dictionaryEngine.ts`) routing defunct legacy dictionary services through Urban Dictionary, Free Dictionary API, Wiktionary, and Wikipedia with full resilience pipeline integration (exponential backoff, jitter, RFC 9110 `Retry-After`, per-provider circuit breakers, `RequestPacer`, and per-host timeouts).
- Full test runner coverage for `server/services/dictionaryEngine.test.ts` and `src/lib/popup/popupBehavior.test.ts` in `package.json` `scripts.test`.

### Fixed
- Replaced hardcoded synthetic `hibi:bus:hibi://` `CustomEvent` dispatches in `src/lib/webRuntime.ts` with a shared typed web event bus (`src/lib/runtime/webEventBus.ts`) used by both `tauri.ts` and `webRuntime.ts`.
- Restored the canonical `packageManager` (`bun@1.4.5`) pin in root `package.json` and synchronized all version manifests (`package.json`, `Cargo.toml`, `tauri.conf.json`, `APP_VERSION`, and `HIBI_HOST_APP_VERSION`) to `1.1.0`.

## [1.0.6] - 2026-12-04

### Changed
- Published so the automatic update can be exercised against a per-machine installation: it downloads the matching MSI, requests elevation, upgrades in place and relaunches the app.

## [1.0.5] - 2026-12-04

### Fixed
- The automatic update launches the installer through the absolute Windows Installer path with an explicit elevation request, and records every step in a trace log, so an update that cannot run explains itself instead of closing the app silently.
- A failed update is reported in the app with a localized message and the installer exit code, and the Windows Installer log is kept for inspection.
- The `packageManager` field is back in `package.json`, pinning the Bun version used by the release pipeline.

## [1.0.4] - 2026-12-04

### Changed
- The automatic update is verified against a per-machine installation: it downloads the MSI that matches how Hibi was installed, upgrades it in place and relaunches the app.

## [1.0.3] - 2026-12-04

### Fixed
- The install-mode detection no longer assumes Windows path separators, which blocked the Linux and macOS installers of the previous build.

## [1.0.2] - 2026-12-04

### Fixed
- The auto-updater now downloads the installer that matches how Hibi was installed. A per-machine installation (MSI, `C:\Program Files`) is updated with the MSI, and a current-user installation (NSIS) keeps using the NSIS installer. The NSIS installer always removes a previous MSI installation, so updating a per-machine install with it left the machine without a usable app.
- A failed installer run is no longer swallowed. The installer's exit code is recorded and shown in the update panel the next time Hibi starts.

## [1.0.1] - 2026-12-04

### Fixed
- The official plugin registry, the HTTP User-Agents and the About dialog now point at the real project repository (`klaus-2/hibi`) instead of the non-existent `hibi-app` organisation and the `hibi-plugins` repository that never existed. The registry is embedded in the binary, so the catalogue was re-signed with the official Ed25519 key.
- The Express server now identifies itself with the same repository URL as the Rust backend for the MyMemory, LibreTranslate, Wikimedia and dictionary services.

## [1.0.0] - 2026-12-02

### Added
- Cross-platform desktop translator built with **Tauri 2 (Rust)** and **React 19** supporting Windows, macOS, and Linux.
- 20+ built-in translation, dictionary, and search services with adaptive timeouts, retry backoff, and circuit-breaker health monitoring.
- Translucent floating translation popup, mouse selection mode, global hotkeys, and system tray integration.
- Screen capture OCR, Manga Vision transparent overlays, and multi-page PDF translation workspace.
- Offline XDXF dictionary indexing with single-word auto-lookup, spellcheck integration, and virtual keyboard layouts.
- Ed25519-signed community plugin ecosystem with manifest permissions, SDK APIs, and registry validation workflows.
- OS-backed secret storage (Windows DPAPI, macOS Keychain, Linux Secret Service) and owner-only config file permissions.
- 34 localized interface languages and customizable Cozy Dark, Light, and accent themes.

[Unreleased]: https://github.com/klaus-2/hibi/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/klaus-2/hibi/releases/tag/v1.1.0
[1.0.6]: https://github.com/klaus-2/hibi/releases/tag/v1.0.6
[1.0.5]: https://github.com/klaus-2/hibi/releases/tag/v1.0.5
[1.0.4]: https://github.com/klaus-2/hibi/releases/tag/v1.0.4
[1.0.3]: https://github.com/klaus-2/hibi/releases/tag/v1.0.3
[1.0.2]: https://github.com/klaus-2/hibi/releases/tag/v1.0.2
[1.0.1]: https://github.com/klaus-2/hibi/releases/tag/v1.0.1
[1.0.0]: https://github.com/klaus-2/hibi/releases/tag/v1.0.0
