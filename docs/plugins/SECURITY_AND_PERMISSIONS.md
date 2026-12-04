# Security, Sandbox Isolation & Permissions

Hibi treats third-party code as **untrusted by default** (a *zero-trust capability-based* model), combining multiple independent layers of defense.

## 1. Hardened Runtime Isolation (Web Worker Sandbox)

Every plugin executes off the main UI thread inside a **dedicated, ephemeral Web Worker**:

- **Zero access to the host DOM or UI**: `window`, `document`, `parent`, `top`, and the React tree are completely inaccessible.
- **Zero access to app secrets or storage**: `localStorage`, `sessionStorage`, `indexedDB`, cookies, and BYOK AI provider API keys never enter the Worker.
- **Preemptive removal of dangerous globals**: Before evaluating plugin code, the Worker bootstrap deletes and locks `importScripts`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `BroadcastChannel`, `Worker`, `SharedWorker`, and `caches`.
- **Prototype freezing**: `Object.prototype`, `Array.prototype`, `String.prototype`, and `Promise.prototype` are frozen with `Object.freeze` to neutralize prototype pollution attacks.
- **Forced timeout termination**: If a plugin enters an infinite loop or exceeds the CPU limit (default `3000 ms`), the host calls `worker.terminate()` immediately without freezing the app.
- **Payload and quota limits**: Bundles are capped at `512 KB`, output is capped at `256 KB`, and isolated plugin storage (`hibi.storage`) is capped at `1 MB` per plugin.

## 2. Pre-Execution Static Audit

Before installation and before every run, the static analyzer inspects source code and **immediately blocks** sandbox-escape patterns:
- `eval(...)`, `new Function(...)`, `constructor.constructor`
- `importScripts(...)`
- `__proto__`, `Object.setPrototypeOf`
- Direct references to `document.cookie`, `localStorage`, `sessionStorage`, `indexedDB`

## 3. Granular Permissions Table

| Permission | Risk | What It Authorizes | Revocable After Install? |
| :--- | :---: | :--- | :---: |
| `text.read` | Low | Read source/translated text when triggered. | Yes |
| `text.transform` | Low | Return transformed text automatically during translation preprocessing (`hooks: ["transform"]`) and on demand in the Translator or Sandbox Runner. | Yes |
| `command.register` | Low | Add commands to the Plugins menu and `Ctrl+K`. | Yes |
| `storage.local` | Low | Read/write inside the plugin's own isolated 1 MB vault. | Yes |
| `ui.toast` | Low | Display brief notifications in the UI. | Yes |
| `translation.preprocess` | Medium | Automatically process text before translation. | Yes |
| `translation.postprocess` | Medium | Automatically process results after translation. | Yes |
| `tts.preprocess` | Medium | Prepare text and suggest safe rate/pitch/volume overrides (`ttsOverrides`) before speech synthesis (`onTTS`). | Yes |
| `ocr.postprocess` | Medium | Clean and normalize OCR-recognized text before translating it (`onOCR`). | Yes |
| `clipboard.write` | Medium | Write text to the clipboard upon user action. | Yes |
| `network.fetch` | High | HTTPS requests strictly limited to domains in `allowedHosts` (completely blocks `http://`, `localhost`, private IPs, and wildcards `*`). | Yes |

## 4. Official Verified vs. Sideloaded Plugins

Inspired by **VS Code Workspace Trust**, Hibi cleanly separates two trust tiers:

- **Official Verified (`verified`)**:
  - Published via an audited Pull Request in the official repository (`registry/plugins/index.json`).
  - Code integrity verified with **SHA-256** (`manifest.integrity`).
  - Digital **Ed25519** signature verified against the official public key pinned in the app (`registry/plugins/public-key.pem`).
  - Changing even a single byte of code, permissions, or `allowedHosts` immediately invalidates the signature.
- **Sideloaded (`sideloaded`)**:
  - Installed locally by the user (`.hibi-plugin.json` file or in-app development editor).
  - Always visually labeled as **Sideloaded (Unverified)**.
  - **Restricted Mode**: Enabling **Restricted Mode (Verified Only)** at the top of the Plugins manager immediately blocks all sideloaded plugins until the restriction is disabled.
