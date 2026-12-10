# Engineering Design Decisions

All enforceable boundaries (i18n AST ratchets, 53-code Rust↔TS updater error bijection, TypeScript strictness, secret hygiene, Bun lockfile parity, and cross-platform keyring CI gates) are verified automatically by `bun run test` and `.github/workflows/`.

This file records only the irreducible **why** behind non-obvious architectural choices:

1. **Rust stays independent of frontend TOML locales**: Backend commands emit `[HIBI_ERR:<CODE>]` prefixes so Rust logs remain self-contained without coupling Cargo builds to frontend locale catalogs.
2. **Unlocalized proper nouns & internal showcase**: Provider brand names in `src/lib/aiCatalog.ts` stay untranslated across locales by design; `brand-assets/showcase/` is an internal demo app outside Hibi's i18n scope.
3. **`brand-assets/` is intentionally not a root workspace member**: Keeping visual pipeline dependencies (`sharp`, `@resvg/resvg-js`) isolated keeps root installs and production app builds lean.
4. **Test runner stays on `tsx --test` (`node:test`)**: Preserves dual Node `>=22` and Bun compatibility with `tsconfig.json` path aliases without runner-migration churn.
