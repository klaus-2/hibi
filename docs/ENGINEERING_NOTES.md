# Hibi — Engineering Architecture Notes & Boundaries

This document records deliberate engineering boundaries so audits, contributors, and CI contracts share one authoritative source of truth.

## 1. `src/**/*.ts`, `src/**/*.tsx` & `brand-assets` i18n Boundary & AST Ratchet

- All rendered React UI (`src/**/*.tsx`), the shared mascot React library imported by Hibi (`brand-assets/react/src/**/*.tsx`), and strict zero-leak runtime modules (`aiEngine.ts`, `aiRouting.ts`, `fileDropClassifier.ts`, `githubUpdater.ts`, `pluginCrypto.ts`, `secretStorage.ts`, `settingsSearchIndex.ts`, all store slices under `src/store/slices/*.ts`, and `src/components/ocr/ocrMediaInput.ts`) enforce **zero** hardcoded Portuguese literals outside `t(...)` / `translateNow(...)`. Offline fallback release notes (`getLocalFallbackReleases` / `resolveDisplayRelease`) and release dates (`formatReleaseDate`) are localized dynamically across all 20 locales.
- Remaining accented literals across **100% of `src/**/*.ts`** (both `src/lib/**/*.ts` and non-lib `.ts` modules such as `src/modules/registry.ts`, `src/theme/hibiTheme.ts`, `src/components/mascot/hibiMascotAssets.ts`, and `src/components/ocr/OcrUiFixtures.ts`) are explicitly separated into 4 unambiguous categories in `SRC_LIB_ACCENTED_LITERAL_MANIFEST` (`src/lib/i18n/i18nAudit.test.ts`):
  1. **`i18n-fallback-catalog`** (translated at runtime): static `pt-BR` default descriptors paired with active localized getters verified across `en`, `ja`, and `he` (`aiCatalog.ts`, `layoutPresets.ts`, `pluginTypes.ts`, `hotkeyConflicts.ts`, `settingsPageDefaults.ts`, `textTransform.ts`, `webRuntime.ts`, `modules/registry.ts`, `theme/hibiTheme.ts`, `components/mascot/hibiMascotAssets.ts`).
  2. **`functional-linguistic-data`** (must never be localized): Portuguese spellcheck stopwords/rules (`spellcheck.ts`), Unicode Latin diacritic regexes (`translationEngine.ts`), native language & TTS voice names (`ocrModelStore.ts`, `voiceCatalog.ts`), bundled cultural CSV fixtures (`offlineDictStorage.ts`), synthetic Portuguese OCR demo fixture (`OcrUiFixtures.ts`), and starter plugin templates (`pluginScaffolder.ts`).
  3. **`runtime-diagnostic-default`**: internal engine/protocol diagnostics and fallback metadata.
  4. **`ui-copy-untranslated`**: accepted untranslated UI copy debt — **enforced at `0` files** so UI debt is never disguised under diagnostic categories.
- The 33 ASCII provider/model preset labels in `aiCatalog.ts` (e.g., `"OpenAI"`, `"DeepSeek"`, `"Ollama"`) are brand proper nouns identical across every locale and intentionally unkeyed.
- `brand-assets/showcase/` is an isolated internal Brand Studio demo app and intentionally excluded from the Hibi app TSX i18n scan.

## 2. Rust × i18n Error-Code Boundary

- Rust backend commands (`src-tauri/src/*.rs`) remain independent of frontend TOML catalogs so backend logs stay self-contained and compile-time simple.
- User-visible Rust errors that surface directly in the UI cross the IPC boundary using a structured machine-readable prefix `[HIBI_ERR:<CODE>] <fallback log text>`, decoded and localized on the frontend:
  - 100% of user-reachable errors in `src-tauri/src/updater.rs` emit one of 50 `[HIBI_ERR:UPDATE_*]` codes (including `[HIBI_ERR:UPDATE_DOWNLOAD_CANCELLED]`, `[HIBI_ERR:UPDATE_DOWNLOAD_FAILED]`, `[HIBI_ERR:UPDATE_HTTP_STATUS]`, GitHub API/network errors, temp-dir/disk I/O errors, redirect allowlist enforcement, SHA-256 & Ed25519 signature verification, and installer launch).
  - `src/lib/githubUpdater.ts` (`RUST_UPDATER_ERROR_CODES` / `localizeRustUpdaterError` / `parseRustUpdaterErrorCode` / `isRustUpdaterCancelledError`) decodes every code (plus legacy unprefixed strings), extracts structured parameters, and translates them via `ui_errors.update_*` across all 20 locales, enforced by a 1:1 Rust↔TS bijection contract test in `src/lib/runtime/packageManagerContract.test.ts`.

## 3. Cross-Platform Secret Storage & Live Keyring Testing

- **Windows** encrypts secrets directly via native **Win32 DPAPI** (`CryptProtectData` / `CryptUnprotectData`), not the Unix `keyring` crate. Locally on Windows hosts and in Windows CI, `cargo test --lib secret_store::tests` executes:
  - `native_windows_dpapi_roundtrip_and_scope_isolation` (live Win32 DPAPI roundtrip), and
  - `keyring_slot_state_machine_handles_migration_readback_failure_and_unavailable` (cross-platform `KeyringSlot` migration & readback state machine).
- **macOS & Linux** use native OS keyrings (Apple Keychain / Secret Service D-Bus) with an automatic hardened `0o600` keyfile fallback. Therefore, `native_os_keyring_live_runtime_roundtrip_and_readback` is scoped with `#[cfg(any(target_os = "macos", target_os = "linux"))]` by design.
- Live execution on all three operating systems is enforced in CI by `.github/workflows/cross-platform-rust-tests.yml` and as a release gate in `.github/workflows/release.yml` (`HIBI_REQUIRE_LIVE_KEYRING=1` and `HIBI_REQUIRE_HEADLESS_FALLBACK=1`).

## 4. `brand-assets/` Standalone Package Boundary

- `brand-assets/` is an **independent standalone package** with its own `package.json`, `.npmrc` (`package-lock=false`), and isolated `node_modules/` (containing visual-pipeline dependencies such as `sharp`, `@resvg/resvg-js`, and its own Showcase Vite config).
- It is intentionally **not** a Bun workspace member of the root `package.json` so root installs and app builds stay lean.
- To install or run brand pipeline scripts, run separately inside `brand-assets/`:
  ```bash
  cd brand-assets
  bun install
  bun run typecheck
  ```
- `src/lib/runtime/packageManagerContract.test.ts` pins the same Bun `packageManager`, forbids competing lockfiles across the whole repo, and verifies that whenever `brand-assets/node_modules` is present on disk, every declared dependency resolves cleanly inside it.

## 5. Test Runner Strategy (`bun run test` → `tsx --test` over `node:test`)

- `bun run test` intentionally invokes `tsx --test` over Node's built-in `node:test` + `node:assert/strict` runner across all 46 TypeScript test suites.
- Keeping `node:test` via `tsx --test` (instead of rewriting all 46 test files to `bun:test`) preserves full dual compatibility across Bun and Node `>=22`, honors `tsconfig.json` path aliases and extensionless TypeScript imports uniformly, and avoids high-risk runner migration churn for negligible runtime gain.
- `src/lib/runtime/packageManagerContract.test.ts` verifies that 100% of `*.test.ts` files under `src/` and `server/` remain wired into `package.json`'s `scripts.test`.
