# Changelog

All notable changes to **Hibi** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/klaus-2/hibi/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/klaus-2/hibi/releases/tag/v1.0.1
[1.0.0]: https://github.com/klaus-2/hibi/releases/tag/v1.0.0
