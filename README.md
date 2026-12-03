<!-- Improved compatibility of back to top link: See: https://github.com/othneildrew/Best-README-Template/pull/73 -->
<a id="readme-top"></a>

<!-- PROJECT SHIELDS -->
[![Contributors][contributors-shield]][contributors-url]
[![Forks][forks-shield]][forks-url]
[![Stargazers][stars-shield]][stars-url]
[![Issues][issues-shield]][issues-url]
[![MIT License][license-shield]][license-url]

<!-- PROJECT LOGO -->
<br />
<div align="center">
  <a href="https://github.com/hibi-app/hibi">
    <img src="assets/hibi/hibi_icon_256.png" alt="Hibi Logo" width="80" height="80">
  </a>

  <h3 align="center">Hibi (日々)</h3>

  <p align="center">
    A fast, cross-platform desktop translator with floating popups, Manga Vision screen &amp; PDF OCR, offline dictionaries, and a signed plugin ecosystem.
    <br />
    <a href="docs/ENGINEERING_NOTES.md"><strong>Explore the docs »</strong></a>
    <br />
    <br />
    <a href="#about-the-project">View Demo</a>
    &middot;
    <a href="https://github.com/hibi-app/hibi/issues/new?template=bug_report.yml">Report Bug</a>
    &middot;
    <a href="https://github.com/hibi-app/hibi/issues/new?template=feature_request.yml">Request Feature</a>
  </p>
</div>

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About The Project</a>
      <ul>
        <li><a href="#built-with">Built With</a></li>
      </ul>
    </li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#installation">Installation</a></li>
      </ul>
    </li>
    <li><a href="#usage">Usage</a></li>
    <li><a href="#roadmap">Roadmap</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
    <li><a href="#acknowledgments">Acknowledgments</a></li>
  </ol>
</details>

<!-- ABOUT THE PROJECT -->
## About The Project

[![Hibi Product Demo][product-screenshot]](promo/output/hibi-demo.gif)

**Hibi** is an open-source desktop translation workspace built with **Tauri 2 (Rust)** and **React 19**. Designed to stay lightweight, keyboard-first, and visually calm, Hibi lets you translate text from any window without breaking flow.

Key capabilities:
* **Multi-engine translation** — Compare and switch across 20+ built-in translation, dictionary, and search services (Google, DeepL, Microsoft, Papago, Reverso, LibreTranslate, Wikipedia, WordReference, and more) with automatic fallback and circuit-breaker health checks.
* **Floating popup & mouse mode** — Select text in any desktop app and translate immediately in a translucent floating card with one-click copy, back-translation, and instant speech playback.
* **Screen OCR & Manga Vision** — Capture any region of your screen, manga panel, game window, or multi-page PDF with bounding-box OCR overlays and instant translation.
* **Offline dictionaries & spellcheck** — Load local XDXF dictionaries for sub-millisecond single-word lookups even without an internet connection, alongside local spellcheck and virtual keyboard layouts.
* **Signed plugin ecosystem** — Extend Hibi with Ed25519-verified translator, OCR, TTS, and utility plugins governed by explicit permission manifests and an isolated runtime.
* **Native security & privacy** — API keys are stored in the OS keychain (Windows DPAPI, macOS Keychain, Linux Secret Service) with strict SSRF guards and owner-only config permissions.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Built With

* [![Tauri][Tauri-badge]][Tauri-url]
* [![Rust][Rust-badge]][Rust-url]
* [![React][React-badge]][React-url]
* [![TypeScript][TypeScript-badge]][TypeScript-url]
* [![Vite][Vite-badge]][Vite-url]
* [![Tailwind CSS][Tailwind-badge]][Tailwind-url]
* [![Bun][Bun-badge]][Bun-url]
* [![Remotion][Remotion-badge]][Remotion-url]

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- GETTING STARTED -->
## Getting Started

Follow these steps to run Hibi locally for development or build a native desktop binary.

### Prerequisites

* **Bun** (`>= 1.4.5`) — canonical package manager and script runner for this repository
  ```sh
  curl -fsSL https://bun.sh/install | bash
  ```
* **Rust toolchain** (`stable`) and **Tauri 2 system prerequisites** (required only for native desktop builds; see the [Tauri prerequisites guide](https://v2.tauri.app/start/prerequisites/))

### Installation

1. Clone the repository
   ```sh
   git clone https://github.com/hibi-app/hibi.git
   cd hibi
   ```
2. Install workspace dependencies
   ```sh
   bun install
   ```
3. Launch the web preview (browser + local translation proxy on port 3000)
   ```sh
   bun run dev
   ```
4. Or launch the full native Tauri desktop application
   ```sh
   bun run dev:tauri
   ```
5. Run the test suite and plugin registry validator
   ```sh
   bun run test
   bun run plugin:validate
   ```

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- USAGE EXAMPLES -->
## Usage

<div align="center">
  <img src="promo/output/hibi-popup-loop.gif" alt="Hibi Floating Translation Popup Demo" width="760">
</div>

<br />

* **Instant translation** — Type or paste into the dual-pane workspace, switch engines with keyboard shortcuts, toggle back-translation, or listen via native and online TTS.
* **Global hotkeys & mouse selection** — Highlight text in any application and trigger Hibi's floating popup or replace selection in place.
* **Screen capture & PDF OCR** — Open the OCR workspace to crop a live screen area or import images and PDFs with interactive speech-bubble overlays.
* **Build or publish a plugin** — Create custom translation engines, OCR providers, or tools using the TypeScript Plugin SDK and submit them via pull request.

_For architecture, security, and plugin authoring guides, see the documentation:_
* [Engineering Notes](docs/ENGINEERING_NOTES.md)
* [Plugin Platform Overview](docs/plugins/README.md)
* [Plugin Getting Started](docs/plugins/GETTING_STARTED.md)
* [Plugin SDK API Reference](docs/plugins/API_REFERENCE.md)
* [Plugin Security, Permissions & Ed25519 Signing](docs/plugins/SECURITY_AND_PERMISSIONS.md)
* [Publishing Plugins via Pull Request](docs/plugins/SUBMITTING_PR.md)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ROADMAP -->
## Roadmap

- [x] Cross-platform Tauri 2 + React 19 desktop core (Windows, macOS, Linux)
- [x] 20+ built-in translation, dictionary, and search services with health monitoring
- [x] Floating translation popup, mouse selection mode, and global hotkeys
- [x] Transparent screen OCR, Manga Vision overlays, and multi-page PDF translation
- [x] Offline XDXF dictionary indexing and single-word auto-lookup
- [x] Ed25519-signed community plugin registry and permission-scoped SDK
- [ ] Optional encrypted cloud sync for translation history and custom glossaries
- [ ] Expanded local ONNX / offline neural translation plugin packs
- [ ] Additional community themes and localized help guides

See the [open issues](https://github.com/hibi-app/hibi/issues) for a full list of proposed features and known issues.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTRIBUTING -->
## Contributing

Contributions are what make the open-source community an inspiring place to learn, build, and share. Any contributions you make are **greatly appreciated**.

Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.

1. Fork the Project
2. Create your Feature Branch (`git checkout -b feat/amazing-feature`)
3. Commit your Changes (`git commit -m 'feat: add amazing feature'`)
4. Push to the Branch (`git push origin feat/amazing-feature`)
5. Open a Pull Request

### Top contributors:

<a href="https://github.com/hibi-app/hibi/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=hibi-app/hibi" alt="contrib.rocks image" />
</a>

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- LICENSE -->
## License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for more information.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTACT -->
## Contact

* **Repository:** [https://github.com/hibi-app/hibi](https://github.com/hibi-app/hibi)
* **Questions & Ideas:** [GitHub Discussions](https://github.com/hibi-app/hibi/discussions)
* **Bug Reports & Feature Requests:** [GitHub Issues](https://github.com/hibi-app/hibi/issues)
* **Security Vulnerabilities:** See [`SECURITY.md`](SECURITY.md)
* **Support:** See [`SUPPORT.md`](SUPPORT.md)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ACKNOWLEDGMENTS -->
## Acknowledgments

* [Tauri](https://v2.tauri.app/) for fast, secure native desktop packaging
* [React](https://react.dev/) & [Vite](https://vite.dev/) for the UI runtime and build pipeline
* [Tailwind CSS](https://tailwindcss.com/) & [Lucide Icons](https://lucide.dev/) for styling and iconography
* [Tesseract.js](https://tesseract.projectnaptha.com/) & [PDF.js](https://mozilla.github.io/pdf.js/) for client-side OCR and document rendering
* [Best-README-Template](https://github.com/othneildrew/Best-README-Template) for the README layout

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- MARKDOWN LINKS & IMAGES -->
<!-- https://www.markdownguide.org/basic-syntax/#reference-style-links -->
[contributors-shield]: https://img.shields.io/github/contributors/hibi-app/hibi.svg?style=for-the-badge
[contributors-url]: https://github.com/hibi-app/hibi/graphs/contributors
[forks-shield]: https://img.shields.io/github/forks/hibi-app/hibi.svg?style=for-the-badge
[forks-url]: https://github.com/hibi-app/hibi/network/members
[stars-shield]: https://img.shields.io/github/stars/hibi-app/hibi.svg?style=for-the-badge
[stars-url]: https://github.com/hibi-app/hibi/stargazers
[issues-shield]: https://img.shields.io/github/issues/hibi-app/hibi.svg?style=for-the-badge
[issues-url]: https://github.com/hibi-app/hibi/issues
[license-shield]: https://img.shields.io/github/license/hibi-app/hibi.svg?style=for-the-badge
[license-url]: https://github.com/hibi-app/hibi/blob/main/LICENSE
[product-screenshot]: promo/output/hibi-demo.gif
[Tauri-badge]: https://img.shields.io/badge/Tauri%202-24C8D8?style=for-the-badge&logo=tauri&logoColor=white
[Tauri-url]: https://v2.tauri.app/
[Rust-badge]: https://img.shields.io/badge/Rust-000000?style=for-the-badge&logo=rust&logoColor=white
[Rust-url]: https://www.rust-lang.org/
[React-badge]: https://img.shields.io/badge/React%2019-20232A?style=for-the-badge&logo=react&logoColor=61DAFB
[React-url]: https://react.dev/
[TypeScript-badge]: https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white
[TypeScript-url]: https://www.typescriptlang.org/
[Vite-badge]: https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white
[Vite-url]: https://vite.dev/
[Tailwind-badge]: https://img.shields.io/badge/Tailwind%20CSS-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white
[Tailwind-url]: https://tailwindcss.com/
[Bun-badge]: https://img.shields.io/badge/Bun-000000?style=for-the-badge&logo=bun&logoColor=white
[Bun-url]: https://bun.sh/
[Remotion-badge]: https://img.shields.io/badge/Remotion-0B84F3?style=for-the-badge&logo=react&logoColor=white
[Remotion-url]: https://www.remotion.dev/
