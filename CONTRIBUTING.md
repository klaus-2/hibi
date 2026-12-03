# Contributing to Hibi

Thank you for considering contributing to **Hibi**! We welcome bug reports, feature proposals, translations, documentation improvements, plugins, and code pull requests.

Please note that this project follows a [Code of Conduct](CODE_OF_CONDUCT.md). By participating, you agree to uphold it.

## Ways to Contribute

- **Report bugs** using the [Bug Report form](https://github.com/hibi-app/hibi/issues/new?template=bug_report.yml).
- **Suggest enhancements** using the [Feature Request form](https://github.com/hibi-app/hibi/issues/new?template=feature_request.yml).
- **Submit a community plugin** following the [Plugin Publishing Guide](docs/plugins/SUBMITTING_PR.md).
- **Improve code, docs, or locales** via a pull request.

## Development Setup

### Prerequisites

- **Bun** (`>= 1.4.5`) — canonical package manager for this workspace (`bun.lock` is the single lockfile; do not commit `package-lock.json`, `yarn.lock`, or `pnpm-lock.yaml`).
- **Rust** (`stable`) + [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for native desktop development and Rust tests.

### Local Workflow

1. Fork the repository and clone your fork:
   ```sh
   git clone https://github.com/<your-username>/hibi.git
   cd hibi
   ```
2. Install dependencies:
   ```sh
   bun install
   ```
3. Run the web preview or native desktop app:
   ```sh
   bun run dev        # Web preview + proxy on http://localhost:3000
   bun run dev:tauri  # Full native Tauri 2 desktop app
   ```
4. Create a focused branch from `main`:
   ```sh
   git checkout -b feat/short-description
   ```

## Quality & Verification Checklist

Before opening a pull request, run the relevant checks locally:

```sh
bun run lint             # TypeScript typecheck
bun run test             # Frontend & runtime unit tests
bun run build            # Production Vite bundle
bun run plugin:validate  # Plugin registry schema & signature checks
```

If your changes touch `src-tauri/`:

```sh
cargo test --manifest-path src-tauri/Cargo.toml
```

## Coding Guidelines

- **TypeScript**: Prefer explicit types and interfaces; avoid `any`, blind casts, and `@ts-ignore`.
- **Styling**: Use Tailwind CSS utility classes and semantic tokens; keep light and dark themes readable.
- **Security**: Never commit API keys, tokens, or secrets. Respect SSRF guards, plugin permission manifests, and OS keychain storage (`secret_store.rs`).
- **Commits**: Use concise, descriptive messages (Conventional Commits style such as `feat:`, `fix:`, `docs:`, `refactor:`, `test:` is preferred).

## Pull Request Process

1. Keep pull requests focused on a single concern.
2. Reference related issues in the PR description (e.g., `Fixes #123`).
3. Include screenshots or recordings for UI changes.
4. Ensure all CI checks pass before requesting final review.

For architecture details, see [Engineering Notes](docs/ENGINEERING_NOTES.md).
