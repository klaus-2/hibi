<div align="center">

<img src="brand-assets/export/app-icon/png/hibi-128.png" alt="Hibi App Icon" width="84" height="84" />

# hibi · 日々

**Fast, private, open-source desktop translator built with Tauri 2, Rust, and React 19.**

Translate across 20+ engines and BYOK AI side by side, trigger an instant borderless popup from any app, capture screen & manga OCR, translate full PDF/DOCX/SRT/VTT documents, query offline XDXF dictionaries in under 1 ms, and extend workflows with Ed25519-signed plugins.

[![License: MIT](https://img.shields.io/badge/License-MIT-7363F8.svg?style=flat-square)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Native%20Core-DEA584?style=flat-square&logo=rust&logoColor=13111B)](https://www.rust-lang.org/)
[![React 19](https://img.shields.io/badge/React-19%20+%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=13111B)](https://react.dev/)

<br />

<img src="promo/output/hibi-demo.gif" alt="Hibi 5-scene product tour" width="900" />

</div>

---

## Highlights

- **Multi-Engine & BYOK AI Workspace**: 20+ translation/dictionary services, parallel Comparison Deck (`Ctrl + M`), and BYOK providers (OpenAI, Anthropic, Gemini, OpenRouter, Groq, Ollama/LM Studio) with Summarize and Rewrite flows.
- **Instant Floating Popup**: Global selection hook (`Ctrl + C + C`) with live engine switching, embedded offline dictionary lookup, and neural TTS without stealing focus.

<div align="center">
  <img src="promo/output/hibi-popup-loop.gif" alt="Hibi Instant Floating Popup" width="760" />
</div>

- **Screen OCR & Document Studio**: Tesseract, Google Lens, and AI Vision capture (including continuous live OCR), plus layout-preserving PDF, DOCX, SRT, and VTT translation with embedded Unicode fonts and cost estimation.
- **Offline Dictionaries, Voice & Visual Context**: Sub-millisecond local XDXF/CSV dictionary index, voice input/TTS catalog, and Wikimedia Commons visual disambiguation.
- **Hardened Security & Signed Plugins**: Isolated Web Worker plugin sandbox with granular permissions, Ed25519-signed official registry, OS keychain secret storage (Windows DPAPI, macOS Keychain, Linux Secret Service), and signed auto-updates.
- **Solid Surfaces & 20 Locales**: Zero-blur solid surfaces (**Graphite** default, Cozy Dark, OLED, Light), OKLCH AA accents, and 20 synchronized UI locales with native RTL support (`ar`, `he`).

## Getting Started

Requires **Bun** (pinned in `package.json`) or Node.js `>= 22`, plus **Rust & Cargo** for native Tauri 2 desktop builds.

```bash
bun install
bun run dev        # Web preview + Express proxy (http://localhost:3000)
bun run dev:tauri  # Full native Tauri 2 desktop app
```

All verification commands (`lint`, `test`, `build`, `plugin:validate`, `plugin:new`, `ocr:sync-assets`) are defined in `package.json`.

## Documentation & Community

- [Engineering Decisions](docs/ENGINEERING_NOTES.md) · [Plugin Docs](docs/plugins/README.md) · [Brand Direction](brand-assets/BRAND_KIT.md) · [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) · [Support](SUPPORT.md) · [MIT License](LICENSE)
