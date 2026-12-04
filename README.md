<div align="center">

<img src="brand-assets/export/app-icon/png/hibi-128.png" alt="Hibi App Icon" width="84" height="84" />

# hibi · 日々

**Fast, private, open-source desktop translator built with Tauri 2, Rust, and React 19.**

Translate across 20+ engines and BYOK AI side by side, trigger an instant borderless popup from any app, capture screen & manga OCR, translate full PDF/DOCX/SRT documents, query offline XDXF dictionaries in under 1 ms, and extend workflows with Ed25519-signed plugins.

[![License: MIT](https://img.shields.io/badge/License-MIT-7363F8.svg?style=flat-square)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Native%20Core-DEA584?style=flat-square&logo=rust&logoColor=13111B)](https://www.rust-lang.org/)
[![React 19](https://img.shields.io/badge/React-19%20+%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=13111B)](https://react.dev/)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20·%20macOS%20·%20Linux-1D1A2A?style=flat-square)](#getting-started)
[![Locales](https://img.shields.io/badge/UI%20Locales-20%20+%20Native%20RTL-34D399?style=flat-square)](#solid-surfaces--20-locales)

<p align="center">
  <a href="#core-capabilities">Capabilities</a> ·
  <a href="#instant-floating-popup">Floating Popup</a> ·
  <a href="#solid-surfaces--20-locales">Design System</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#getting-started">Getting Started</a> ·
  <a href="#interactive-product-tour--promo-studio">Product Tour</a> ·
  <a href="#architecture">Architecture</a>
</p>

<br />

<img src="promo/output/hibi-demo.gif" alt="Hibi 5-scene product tour showing Dual-Pane & Comparison Deck, Floating Popup, Screen OCR & Document Studio, Offline XDXF & Signed Plugins, and 4 Solid Surfaces" width="900" />

</div>

---

## Core Capabilities

### Dual-Pane Workspace & Parallel Comparison Deck
- **20+ Translation Services** — Google Translate, DeepL, Microsoft/Bing, Yandex, Baidu, Naver Papago, Reverso, Promt, MyMemory, LibreTranslate, Babylon, Multitran, WordReference, Oxford Learner's, Urban Dictionary, Wikipedia, and more.
- **Parallel Comparison Deck (`Ctrl + M`)** — Query multiple providers simultaneously with per-card latency metrics, diff highlighting, one-click promotion, TTS playback, and copy actions.
- **BYOK AI Suite & Extra Output Studio** — Bring your own API keys for OpenAI, Anthropic Claude, Google Gemini, OpenRouter, Groq, or local Ollama / LM Studio endpoints. Built-in **Summarize (`Ctrl + Shift + S`)** and **Rewrite (`Ctrl + Shift + R`)** workflows with customizable styles.

### Instant Floating Popup
Trigger Hibi from your browser, IDE, PDF reader, or terminal without stealing window focus.

<div align="center">
  <img src="promo/output/hibi-popup-loop.gif" alt="Hibi Instant Floating Popup triggered with Ctrl+C+C switching from Google to DeepL with embedded offline dictionary lookup" width="760" />
</div>

- **Global Hook (`Ctrl + C + C`) & Mouse Selection Mode** — Pop up beside your cursor with configurable modes (action strip, instant popup, or popup + audio).
- **Live Engine Switching** — Flip between Google, DeepL, Microsoft, Papago, and 17+ engines inside the borderless popup.
- **Embedded Offline Single-Word Lookup** — Inspect headwords, phonetic readings, and definitions inline alongside neural TTS and one-click clipboard copy.

### Screen OCR, Manga Vision & Document Studio
- **Screen Region & Manga OCR** — Capture any region of your display with built-in Tesseract, Google Lens protobuf, or BYOK AI Vision engines, including vertical CJK detection and inline translated overlays.
- **Document & Batch Translation (`Ctrl + Shift + D` / `Ctrl + Shift + T`)** — Translate **PDF**, **DOCX**, **SRT**, and **VTT** files while preserving document layout, tables, subtitle timecodes, and embedded Unicode fonts (CJK, Arabic, Hebrew, Cyrillic).
- **Global File Drop** — Drag and drop documents, subtitle batches, CSV/XDXF dictionaries, audio files, or plugin bundles directly onto the window.

### Offline XDXF Dictionaries, Voice & Visual Context
- **Sub-Millisecond Local Dictionaries (`Ctrl + D`)** — Index local **XDXF** and custom **CSV** dictionaries with zero network dependency.
- **Voice Input & Neural TTS** — Speech-to-text capture and native/neural text-to-speech voice catalog management.
- **Wikimedia Visual Dictionary (`Ctrl + I`)** — Disambiguate unfamiliar concrete nouns with Wikimedia Commons visual context.

### Ed25519 Signed Plugin Sandbox & Native Security
- **Zero-Trust Plugin Runtime** — Extend translation transforms, annotations, and glossaries with sandboxed plugins and explicit permission gates (`transform:text`, `annotate`, `dict`).
- **Cryptographic Registry Verification** — Official plugins are validated and signed with Ed25519 keys (`bun run plugin:validate`, `bun run plugin:sign`).
- **OS Keychain Secret Storage** — API keys and credentials are stored in native OS secure storage rather than plaintext config files.
- **Signed Auto-Updates** — GitHub Releases updater with cryptographic signature verification and in-app release notes.

---

## Solid Surfaces & 20 Locales

Hibi follows a **zero-blur, solid-surface architecture** with crisp `1px` hairline borders, OKLCH AA-calibrated accents (contrast ≥ 4.5:1), `Plus Jakarta Sans` UI typography, and `JetBrains Mono` tabular figures.

| Surface Preset | Canvas | Sidebar | Elevated Card | Character |
| :--- | :--- | :--- | :--- | :--- |
| **Cozy Dark** *(default)* | `#13111B` | `#181523` | `#1D1A2A` | Warm dusk-velvet plum for long reading sessions |
| **OLED** | `#000000` | `#050507` | `#0B0B10` | True pixel-off black with precision obsidian elevation |
| **Graphite** | `#181A20` | `#14161B` | `#21242C` | Architectural neutral carbon-slate |
| **Light** | `#FAF8FC` | `#F3F0F8` | `#FFFFFF` | Clean daylight paper with crisp ink contrast |

- **Layout Studio** — Switch between Vertical Icon Rail, Top Navigation Strip, or Zen (hidden rail) modes, plus toggleable toolbar and status bar.
- **20 UI Locales + Native RTL** — Automated 100% key parity across `ar`, `de`, `en`, `es`, `fr`, `he`, `hi`, `it`, `ja`, `ko`, `nl`, `pl`, `pt-BR`, `ru`, `sv`, `tr`, `uk`, `vi`, `zh-CN`, and `zh-TW`, with native RTL mirroring for Arabic and Hebrew.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + K` | Open Command Palette (navigation, themes, layouts, product tour, plugin commands) |
| `Ctrl + C + C` | Translate current selection in the borderless Floating Popup |
| `Ctrl + M` | Toggle Parallel Comparison Deck |
| `Ctrl + Shift + S` | Summarize in Extra Output Studio |
| `Ctrl + Shift + R` | Rewrite in Extra Output Studio |
| `Ctrl + Shift + D` | Open Document Translator (PDF / DOCX / SRT / VTT) |
| `Ctrl + Shift + T` | Open Batch Translation Queue |
| `Ctrl + D` | Open Dictionary (Offline XDXF / CSV & Online) |
| `Ctrl + I` | Open Visual Dictionary (Wikimedia Commons) |
| `Ctrl + H` | Open Translation History |
| `Ctrl + O` | Open Settings |
| `Ctrl + Shift + L` | Toggle Workspace Toolbar |
| `Ctrl + Shift + B` | Toggle Workspace Status Bar |

---

## Getting Started

Hibi uses **Bun** as its primary JavaScript runtime/package manager alongside **Rust** for the Tauri 2 native desktop host.

### Prerequisites
- [Bun](https://bun.sh/) (recommended) or Node.js `>= 22.0.0`
- [Rust & Cargo](https://rustup.rs/) + [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) (for native desktop builds)

### Run in Development

```bash
# 1. Install dependencies
bun install

# 2. Run the web + local Express proxy server (http://localhost:3000)
bun run dev

# 3. Or run the full native Tauri 2 desktop app
bun run tauri dev
```

### Verification & Utility Scripts

```bash
bun run typecheck          # Strict TypeScript check (tsc --noEmit)
bun run build              # Production typecheck + Vite bundle
bun run test               # Full unit & contract test suite (50+ suites, including i18n audit)
bun run plugin:new         # Scaffold a new Hibi plugin
bun run plugin:validate    # Validate plugin registry schema and Ed25519 key sync
bun run ocr:sync-assets    # Sync local Tesseract OCR language/runtime assets
```

---

## Interactive Product Tour & Promo Studio

Hibi ships with both an **in-app 60 fps Remotion Product Tour** and **Hyperframes promo compositions**, aligned to the same solid-surface design tokens:

- **In-App Remotion Product Tour (`60 fps`, `960×540`, 5 chapters)**
  - Open anytime via **`Ctrl + K` → Product Tour**, the **Onboarding welcome screen**, or the **Product Tour** link in the workspace status bar.
  - Features an interactive **5-chapter jump rail** (`Dual-Pane & Comparison Deck`, `Instant Floating Popup`, `Screen OCR & Documents`, `Offline XDXF & Signed Plugins`, `Solid Surfaces & 20 Locales`) and a **live 4-surface preview switcher** (`Cozy Dark`, `OLED`, `Graphite`, `Light`) that updates the Remotion composition in real time.
  - Source: `src/lib/tour/productTourEngine.ts` + `src/components/tour/HibiProductTourComposition.tsx`.
- **Hyperframes Promo Compositions (`1920×1080` & `960×540`)**
  - `promo/hyperframes/` — 5-scene product tour (`scene-hero`, `scene-popup`, `scene-manga`, `scene-ecosystem`, `scene-outro`) rendered to `promo/output/hibi-demo.gif` and `promo/output/hibi-midnight-hero.mp4`.
  - `promo/popup-loop/` — 6-second seamless floating popup showcase rendered to `promo/output/hibi-popup-loop.gif` and `promo/output/hibi-popup-loop.mp4`.

---

## Architecture

```text
hibi/
├── src/
│   ├── components/
│   │   ├── tour/            # 60 fps Remotion Product Tour composition
│   │   ├── mascot/          # Product Tour & Motion Studio modal + Framer Motion mascot rig
│   │   ├── translate/       # Parallel Comparison Deck, Extra Output Studio, Single-Word Card
│   │   ├── ocr/             # Screen OCR Workspace Overlay & Floating Popup preview
│   │   └── effects/         # Command Palette (Ctrl + K)
│   ├── views/               # Translate, Documents, Batch, Dictionary, Images, History, Plugins, Themes, Settings, Onboarding
│   ├── lib/
│   │   ├── tour/            # Pure product tour engine + unit tests
│   │   ├── documents/       # PDF/DOCX/SRT/VTT translator + embedded Unicode font layout
│   │   ├── ocr/             # Tesseract, Google Lens protobuf, OCR model store
│   │   ├── offlineDict/     # Sub-ms XDXF & CSV local dictionary index
│   │   ├── plugins/         # Ed25519 signing, sandbox executor, SDK & scaffolder
│   │   ├── i18n/            # 20-locale TOML engine, RTL engine, strict i18n audit suite
│   │   └── resilience/      # Host timeouts, request pacer, provider health checks
│   ├── store/               # Modular Zustand slices (core, theme, ui, plugins, updates, layout)
│   └── theme/               # OKLCH AA solid-surface palette generator (Cozy Dark, OLED, Graphite, Light)
├── src-tauri/               # Native Rust backend (global hooks, clipboard, tray, OS keychain, updater)
├── server/                  # Local Express dev proxy & provider adapters
├── locales/                 # 20 synchronized TOML locale files
├── promo/                   # Hyperframes 5-scene promo & popup loop sources + rendered GIF/MP4 outputs
└── docs/                    # Engineering notes & plugin developer documentation
```

---

## Documentation

- [Engineering Notes](docs/ENGINEERING_NOTES.md)
- [Plugin System Overview](docs/plugins/README.md)
- [Plugin Getting Started](docs/plugins/GETTING_STARTED.md)
- [Plugin API Reference](docs/plugins/API_REFERENCE.md)
- [Plugin Security & Permissions](docs/plugins/SECURITY_AND_PERMISSIONS.md)
- [Submitting a Plugin PR](docs/plugins/SUBMITTING_PR.md)
- [Brand Kit](brand-assets/BRAND_KIT.md)
- [Changelog](CHANGELOG.md)

---

## Contributing, Security & License

- **Contributing** — Read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.
- **Security** — Report vulnerabilities responsibly via [SECURITY.md](SECURITY.md).
- **Support** — See [SUPPORT.md](SUPPORT.md) for troubleshooting and community channels.
- **License** — Released under the [MIT License](LICENSE).
