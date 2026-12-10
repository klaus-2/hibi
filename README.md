<div align="center">

<img src="brand-assets/export/mascot/hibi-wave-sticker-512.png" alt="Hibi Mascot" width="112" height="112" />&nbsp;&nbsp;<img src="brand-assets/export/app-icon/png/hibi-128.png" alt="Hibi App Icon" width="88" height="88" />

# hibi · 日々

**Fast, private, open-source desktop translator built with Tauri 2, Rust, and React 19.**

Translate across 20+ engines and BYOK AI side by side, summon an instant borderless popup from any app, capture screen & manga OCR, translate full PDF/DOCX/SRT/VTT documents, query offline XDXF dictionaries in under 1 ms, and extend workflows with Ed25519-signed plugins.

[![License: MIT](https://img.shields.io/badge/License-MIT-7363F8.svg?style=flat-square)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Native%20Core-DEA584?style=flat-square&logo=rust&logoColor=13111B)](https://www.rust-lang.org/)
[![React 19](https://img.shields.io/badge/React-19%20+%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=13111B)](https://react.dev/)

<br />

<img src="promo/output/hibi-demo.gif" alt="Hibi Light Theme Real Interface Motion Showcase with Hibi Mascot" width="900" />

<sub>Real Light-theme interface captured live in English and choreographed with Remotion &amp; Hyperframes motion techniques · <a href="promo/output/hibi-light-hero.mp4">Watch full 720p MP4</a></sub>

</div>

---

## Instant Floating Popup

Select text inside any desktop app—browser, PDF reader, IDE, or chat—and press `Ctrl + C + C` to summon Hibi without stealing window focus. Switch engines live (`Google`, `Microsoft`, `DeepL`, and more), pick `Original` / `Natural` / `Formal` / `Short` tones, listen with neural TTS, or replace text inline.

<div align="center">
  <img src="promo/output/hibi-popup-loop.gif" alt="Hibi Instant Floating Popup in Light Theme with Hibi Peek Mascot" width="780" />
  <br />
  <sub>Real Light-theme floating popup switching live from Google to Microsoft · <a href="promo/output/hibi-popup-loop.mp4">Watch MP4</a></sub>
</div>

---

## Real Interface Showcase (Light Theme · English)

Every screenshot below is captured directly from the running Hibi application in its solid **Light (Daylight Paper)** surface (`#FAF8FC`):

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="promo/output/screens/01-translate-compare.png" alt="Dual-Pane Translate and Parallel Comparison Deck" />
      <p align="center"><strong>Dual-Pane Translate &amp; Comparison Deck (<code>Ctrl + M</code>)</strong><br /><sub>Live language detection, sub-200 ms parallel racing across engines, and word-level diff highlights.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="promo/output/screens/03-ocr-workspace.png" alt="Interactive Screen Capture and OCR Workspace" />
      <p align="center"><strong>Screen Capture &amp; OCR Vision (<code>Ctrl + Shift + O</code>)</strong><br /><sub>Interactive bounding boxes, offline Tesseract WASM packs, Google Lens, and AI Vision with inline translation.</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="promo/output/screens/04-documents-studio.png" alt="Document and Subtitle Translation Studio" />
      <p align="center"><strong>Document &amp; Subtitle Studio (<code>Ctrl + Shift + D</code>)</strong><br /><sub>Layout-preserving PDF, DOCX, SRT, and VTT translation with live timecodes, reading-speed CPS metrics, and export.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="promo/output/screens/05-dictionary-offline.png" alt="Sub-Millisecond Offline XDXF and CSV Dictionary" />
      <p align="center"><strong>Offline XDXF &amp; CSV Dictionaries (<code>0.5 ms</code>)</strong><br /><sub>100% local in-memory dictionary index with phonetic guides, synonyms, and instant offline lookup.</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="promo/output/screens/08-visual-images.png" alt="Wikimedia Commons Visual Context Dictionary" />
      <p align="center"><strong>Visual Context &amp; Disambiguation</strong><br /><sub>Wikimedia Commons photo and diagram lookup to disambiguate concrete nouns, landmarks, and idioms.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="promo/output/screens/06-plugins-store.png" alt="Ed25519 Signed Official Plugin Store" />
      <p align="center"><strong>Ed25519-Signed Official Plugin Store</strong><br /><sub>Cryptographically verified runtime plugins isolated in sandboxed Web Workers with granular permissions.</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="promo/output/screens/09-command-palette.png" alt="Keyboard-First Command Palette" />
      <p align="center"><strong>Command Palette (<code>Ctrl + K</code>)</strong><br /><sub>Keyboard-first navigation across translator modes, summarize/rewrite flows, batch tools, and studio tabs.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="promo/output/screens/07-theme-studio.png" alt="Hibi Theme Studio with Light Daylight Paper Active" />
      <p align="center"><strong>Hibi Theme Studio &amp; Solid Surfaces</strong><br /><sub>Zero-blur solid surfaces (<strong>Graphite</strong> default, Cozy Dark, OLED, and <strong>Light</strong> Daylight Paper) with OKLCH AA accents.</sub></p>
    </td>
  </tr>
</table>

---

## Core Capabilities

- **Multi-Engine & BYOK AI Workspace**: 20+ translation and dictionary services, parallel Comparison Deck (`Ctrl + M`), and BYOK providers (OpenAI, Anthropic, Gemini, OpenRouter, Groq, Ollama/LM Studio) with Summarize and Rewrite flows.
- **Instant Floating Popup**: Global selection hook (`Ctrl + C + C`) with live engine switching, embedded offline dictionary lookup, tone rewrites, and neural TTS without stealing focus.
- **Screen OCR & Document Studio**: Offline Tesseract, Google Lens, and AI Vision capture (including continuous live OCR), plus layout-preserving PDF, DOCX, SRT, and VTT translation with embedded Unicode fonts and pre-translation cost estimates.
- **Offline Dictionaries, Voice & Visual Context**: Sub-millisecond local XDXF/CSV dictionary index, voice input & TTS catalog, and Wikimedia Commons visual disambiguation.
- **Hardened Security & Signed Plugins**: Isolated Web Worker plugin sandbox with granular permissions, Ed25519-signed official registry, OS keychain secret storage (Windows DPAPI, macOS Keychain, Linux Secret Service), and signed auto-updates.
- **Solid Surfaces & 20 Locales**: Zero-blur solid surfaces (**Graphite** default, Cozy Dark, OLED, Light), OKLCH AA accents, and 20 synchronized UI locales with native RTL support (`ar`, `he`).

## Motion Showcase Sources (Remotion & Hyperframes)

The Light-theme product demos above are built directly from real captured application frames and official Hibi mascot stickers:

- [6-Chapter Light-Theme Motion Composition (Hyperframes)](promo/hyperframes/index.html)
- [Floating Popup Motion Loop (Hyperframes)](promo/popup-loop/index.html)
- [Remotion Composition Spec (TypeScript)](promo/remotion/HibiLightShowcaseRemotion.tsx)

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
