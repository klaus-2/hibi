# How to Submit a Pull Request (PR) to the Hibi Official Store

Any community developer can publish a plugin to the **Hibi Official Store** by opening a Pull Request against the official repository. After security review, Ed25519 signing by maintainers, and merge into `main`, your plugin appears automatically in the app's Official Store in upcoming releases (and on catalog sync).

## Step 1 — Prepare and Test Your Plugin Locally

1. Create your manifest (`hibi.plugin.manifest/v1`) and JavaScript bundle following the [Getting Started](./GETTING_STARTED.md) guide.
2. Test the package inside Hibi via **Plugins → Sideload** and verify that:
   - The static audit reports **0 blocks**.
   - SemVer compatibility (`apiVersion` and `engines.hibi`) is green.
   - The plugin executes in under `500 ms` in the Sandbox Runner and handles revoked permissions gracefully without crashing.

## Step 2 — Compute the SHA-256 Integrity Hash

Generate the exact digest of the `code` field (UTF-8) and place it in `manifest.integrity`:

```bash
node -e '
const fs = require("node:fs");
const crypto = require("node:crypto");
const code = fs.readFileSync("./my-plugin.js", "utf8");
console.log("sha256-" + crypto.createHash("sha256").update(code, "utf8").digest("hex"));
'
```

> **Important**: Do not manually populate `manifest.signature` in your PR. The cryptographic **Ed25519** signature is applied exclusively by Hibi maintainers after security review when merging.

## Step 3 — Add Your Entry to `registry/plugins/index.json`

1. **Fork** the Hibi repository and create a dedicated branch:
   ```bash
   git checkout -b plugin/your-handle-my-plugin
   ```
2. Add your plugin object to the `plugins` array in `registry/plugins/index.json` following the official schema in `registry/plugins/schema.json`:
   - `registryChannel`: `"official"`
   - `addedInVersion`: next planned release version (e.g. `"1.1.0"`)
   - `updatedAt`: ISO-8601 UTC timestamp
   - `sampleInput`: short, representative sample for the Store's Sandbox Test Runner
   - `manifest` and `code`

## Step 4 — Validate Locally with the Official CI Script

Before opening the PR, run the repository's official validator:

```bash
npm run plugin:validate
# equivalent to: node scripts/validate-plugin-registry.mjs --check-key-sync
```

This script automatically checks:
- `hibi.plugin.manifest/v1` schema and `id` uniqueness
- SemVer compatibility, valid permissions, and SSRF protection on `allowedHosts`
- Exact `sha256-...` hash match and official public key synchronization
- Size limit (`<= 512 KB`) and static security audit rules

## Step 5 — Open the Pull Request on GitHub

In your PR description, include:
- **Plugin goal** and real-world use case in Hibi.
- **Justification for every requested permission** (especially `network.fetch`, `clipboard.write`, or automatic hooks).
- **Local test evidence** (output obtained in the Sandbox Runner).

## What Happens After Opening the PR?

1. The automated `.github/workflows/validate-plugin-registry.yml` workflow validates the PR in GitHub Actions (schema, SHA-256 integrity, SSRF rules, static audit, and public key sync).
2. A maintainer reviews the source code, permissions, and sandbox behavior.
3. Upon approval, the automated `.github/workflows/sign-plugin-registry.yml` workflow (triggered automatically on merge to `main` or on demand by a maintainer via `workflow_dispatch`) runs `scripts/sign-plugin-registry.mjs preflight` + `sign` with the **Ed25519** private key (stored solely in GitHub Actions secrets), validates with `--require-signatures --check-key-sync`, and publishes the signatures (or opens a signed PR when the branch is protected).
4. In the next Hibi release — and for users who click **Refresh catalog** in the Official Store — the plugin appears automatically with the **Official Verified** badge.
