# Hibi (日々) — Brand Direction

Tactile Japanese minimalism (*Chiikawa*, *Sumikko Gurashi*, modern *Sanrio*) paired with crisp desktop legibility.

All canonical palette tokens, pose unions, and SVG geometry invariants (Plum Ink `#2A2338`, zero pure `#000000`, `256x256` viewBox, 10 poses + 20px die-cut stickers) live in `react/src/palette.ts`, `react/src/types.ts`, `react/src/HibiChibi.tsx`, and are enforced by the root contract test suite.

## Usage in React

```tsx
import { HibiChibi } from "../brand-assets/react/src";

export function FloatingHudMascot() {
  return <HibiChibi state="peek" size={96} sticker interactive />;
}
```

## Standalone Package Setup

`brand-assets/` is intentionally excluded from the root workspace so visual build tools stay isolated:

```bash
cd brand-assets
bun install
bun run typecheck
bun run build:assets
bun run build:animated
bun run showcase
```
