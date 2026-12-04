# Hibi Plugin Platform

Welcome to the official documentation for building, testing locally, and publishing plugins to the **Hibi Official Store**.

The Hibi plugin system is designed around four pillars:

1. **Hot-Install at Runtime**: Users can install, enable, configure, revoke permissions, or remove plugins immediately without restarting the app.
2. **Hardened Sandbox Isolation**: Every plugin runs inside a **dedicated, hardened Web Worker** with zero access to the DOM, cookies, `localStorage`, BYOK API credentials, or the host window, backed by forced timeout termination against infinite loops.
3. **Granular Permissions & SemVer Compatibility**: Inspired by modern browser extensions and VS Code, each plugin declares the exact capabilities it requires (`text.transform`, `storage.local`, `network.fetch`, etc.) along with its supported Hibi and API version ranges.
4. **Official Verified vs. Sideloaded**: Plugins approved for the Official Store are cryptographically signed with **Ed25519 + SHA-256**. Locally installed plugins are clearly marked as **Sideloaded** and can be blocked at any time via **Restricted Mode**.

## Documentation Index

- **[Getting Started](./GETTING_STARTED.md)** — Create your first plugin, test it in the built-in Sandbox, and sideload it locally in the app.
- **[API Reference v1](./API_REFERENCE.md)** — `hibi.plugin.manifest/v1` schema, lifecycle hooks, `hibi.*` namespace, and versioning guarantees.
- **[Security & Permissions](./SECURITY_AND_PERMISSIONS.md)** — Isolated Worker architecture, full permissions table, static audit rules, and Ed25519 verification.
- **[Submitting a PR to the Official Store](./SUBMITTING_PR.md)** — How to open a Pull Request in the official repository so your plugin ships in the Hibi Store in upcoming releases.

## Current Contract Versions

- **Manifest Schema**: `hibi.plugin.manifest/v1`
- **Plugin Runtime API**: `1.2.0` (backward-compatible with all `^1.0.0` plugins)
- **Minimum Hibi Version**: `1.0.0`
- **TypeScript Definitions (SDK)**: `src/lib/plugins/sdk/hibi-plugin-sdk.d.ts`
