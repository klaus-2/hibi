# Contributing to Hibi

By participating, you agree to uphold the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to Contribute

- **Bugs & features**: Use the [Bug Report](https://github.com/klaus-2/hibi/issues/new?template=bug_report.yml) or [Feature Request](https://github.com/klaus-2/hibi/issues/new?template=feature_request.yml) forms.
- **Community plugins**: Follow the [Plugin Publishing Guide](docs/plugins/SUBMITTING_PR.md).
- **Code, docs, or locales**: Fork, branch from `main`, and open a focused PR.

## Local Setup

Requires **Bun** (pinned in `package.json`) and **Rust** (`stable`) for `src-tauri/`.

```sh
bun install
bun run dev        # Web preview + proxy on http://localhost:3000
bun run dev:tauri  # Native Tauri 2 desktop app
```

## Pull Request Norms

CI mechanically enforces typechecking, zero `any`/directive suppressions, secret hygiene, unit/contract tests, plugin registry validation, and production builds (`bun run lint`, `bun run test`, `bun run plugin:validate`, `bun run build`, plus `cargo test --manifest-path src-tauri/Cargo.toml` for Rust changes).

- Keep each PR focused on a single concern and reference related issues (`Fixes #123`).
- Prefer Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`).
- Attach before/after screenshots or a short recording for UI changes.

See [Engineering Decisions](docs/ENGINEERING_NOTES.md) for non-obvious architectural rationale.
