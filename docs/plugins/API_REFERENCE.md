# Plugin API Reference (v1.2.0)

The Hibi plugin API follows strict **Semantic Versioning (SemVer)**. Changes within the `1.x` line are strictly backward-compatible. Breaking changes only occur in a new major version (`2.0.0`).

## 1. Manifest Contract (`hibi.plugin.manifest/v1`)

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `manifestVersion` | `"hibi.plugin.manifest/v1"` | Yes | Fixed manifest schema version. |
| `id` | `string` | Yes | Unique lowercase identifier (`^[a-z0-9][a-z0-9.-]{2,63}$`), e.g. `author.my-plugin`. |
| `name` | `string` | Yes | Display name shown in the Store and manager (2–64 characters). |
| `version` | `string` | Yes | Strict SemVer version (`1.0.0`). |
| `apiVersion` | `string` | Yes | Supported API SemVer range (`^1.0.0`, `>=1.1.0 <2.0.0`). |
| `engines.hibi` | `string` | Yes | Supported Hibi app SemVer range (`>=1.0.0 <2.0.0`). |
| `description` | `string` | Yes | Clear description between 8 and 280 characters. |
| `author` | `{ name, github?, url? }` | Yes | Maintainer metadata (`url` must use `https://`). |
| `license` | `string` | Yes | SPDX license identifier (`MIT`, `Apache-2.0`, `GPL-3.0`, etc.). |
| `category` | `PluginCategory` | Yes | `translation`, `productivity`, `formatting`, `language`, `developer`, or `accessibility`. |
| `permissions` | `PluginPermission[]` | Yes | Explicit list of required permissions. |
| `allowedHosts` | `string[]` | Conditional | Required when `network.fetch` is requested. Public HTTPS hostnames only (no `*`, no local/private IPs). |
| `integrity` | `string` | Yes | Exact SHA-256 hash of `code` (`sha256-<64 hex>`). |
| `signature` | `string` | Official | Base64 Ed25519 signature applied by the official Hibi key upon PR merge. |

## 2. Exported Module Hooks (`module.exports`)

Your JavaScript bundle may export one or more of the 6 official entry points (synchronous or `async`), typed directly by `src/lib/plugins/sdk/hibi-plugin-sdk.d.ts` (imported by Hibi's own runtime):

- `module.exports.onTransform(ctx, hibi)` — Runs **automatically during translation preprocessing** (right after `onPreProcess`, for enabled plugins declaring `contributes.hooks: ["transform"]` that did not already run `onPreProcess` in the same cycle) **and also on demand** from the Translator's **Plugins** menu or the Sandbox Runner. Requires `text.transform`. For **strictly manual** actions, use `onCommand` (`command.register`) without declaring `"transform"` in `contributes.hooks`.
- `module.exports.onPreProcess(ctx, hibi)` — Runs automatically **before** sending source text to the translation engine. Requires `translation.preprocess`.
- `module.exports.onPostProcess(ctx, hibi)` — Runs automatically **after** receiving the translation result. Requires `translation.postprocess`.
- `module.exports.onCommand(ctx, hibi)` — Runs on demand from a command registered in the Command Palette (`Ctrl+K`) or the Translator's **Plugins** menu. Requires `command.register`.
- `module.exports.onTTS(ctx, hibi)` — Runs automatically **before** speech synthesis (TTS), allowing acronym/abbreviation expansion and safe `ttsOverrides` (`rate`, `pitch`, `volume`) adjustments clamped by the host. Requires `tts.preprocess`.
- `module.exports.onOCR(ctx, hibi)` — Runs automatically **after** optical character recognition (OCR), enabling line-break de-hyphenation and capture noise cleanup. Requires `ocr.postprocess`.

> **Automatic translation pipeline order:** `onPreProcess` → automatic `onTransform` (only enabled plugins with `hooks: ["transform"]` + `text.transform` that did not already run `onPreProcess`, unless `includeTransform: false`) → translation engine (including secondary comparison engines) → `onPostProcess`.

### Read-Only `ctx` Object
```ts
interface HibiPluginContext {
  readonly action: "transform" | "preprocess" | "postprocess" | "command" | "tts" | "ocr";
  readonly commandId?: string;
  readonly text: string;
  readonly translatedText?: string;
  readonly sourceLang?: string;
  readonly targetLang?: string;
  readonly settings?: Readonly<Record<string, string | boolean | number>>;
  readonly tts?: Readonly<{
    voiceId?: string | null;
    langCode?: string;
    rate?: number;
    pitch?: number;
    volume?: number;
    slot?: "source" | "translation";
  }>;
  readonly ocr?: Readonly<{
    ocrLangCode?: string;
    providerId?: string;
    confidence?: number;
    imageWidth?: number;
    imageHeight?: number;
    lineCount?: number;
    sourceKind?: "screen" | "upload" | "paste" | "drop" | "sample";
  }>;
}
```

### Expected Return Value
You may return a plain `string` (used as `outputText`) or a structured object:
```ts
interface HibiPluginResult {
  outputText?: string;
  summary?: string;
  metadata?: Record<string, string | number | boolean>;
  /** Applied only in the onTTS hook; clamped by the host (rate/pitch 0.5–2.0, volume 0–1). */
  ttsOverrides?: {
    rate?: number;
    pitch?: number;
    volume?: number;
  };
}
```

## 3. Frozen `hibi` Namespace (`HibiPluginApiV1`)

- `hibi.apiVersion`: exact active API version string (`"1.2.0"`).
- `hibi.plugin`: frozen metadata (`id`, `version`, `trustTier`, `grantedPermissions`).
- `hibi.log.info(msg)` / `hibi.log.warn(msg)`: writes structured logs visible in the sandbox audit panel.
- `hibi.storage.get(k)` / `set(k, v)` / `remove(k)` / `keys()`: isolated 1 MB key-value vault scoped exclusively to the plugin (requires `storage.local`).
- `hibi.ui.notify(title, detail?)`: shows a subtle UI notification (requires `ui.toast`).
- `hibi.clipboard.writeText(text)`: copies formatted text to the clipboard (requires `clipboard.write`).
- `hibi.net.fetchJson(url, init?)`: HTTPS JSON request strictly restricted to hostnames listed in `allowedHosts` (requires `network.fetch`).

## 4. Compatibility & Deprecation Policy

- Plugins declaring `apiVersion: "^1.0.0"` remain compatible without changes across the entire `1.x` series.
- If a plugin requires a newer API version than the one installed in Hibi (e.g. `^2.0.0`), the manager blocks installation preemptively and displays the exact incompatibility reason.
