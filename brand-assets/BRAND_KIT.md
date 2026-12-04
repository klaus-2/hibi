# Hibi (日々) — Brand Bible & Kawaii Pop Design System

> **Hibi (日々 — "day by day")** is an ultra-lightweight desktop companion and micro-HUD for PC that floats above any window, manga reader, or game — bringing together instant translation + live OCR, a mini media player, livestream notifications, and hydration reminders without requiring Alt+Tab.

---

## 1. Kawaii Pop Visual Architecture

Direct inspirations: tactile Japanese minimalism (*Chiikawa*, *Sumikko Gurashi*, modern *Sanrio*) paired with the crisp legibility of contemporary desktop interfaces.

### Official Palette

| Token | Hex | Usage |
|---|---|---|
| **Mochi Cream** | `#FFFDF7` | Base body of the Hibi mascot |
| **Mochi Shadow** | `#EFE7DC` | Soft inner shading at the base of the mochi body |
| **Ear Blush** | `#F9E2E8` | Soft inner tint of the rounded ears |
| **Plum Ink** | `#2A2338` | Outlines, eyes, and mouth (**never** use pure `#000000`) |
| **Cheek Rose** | `#FF8FAB` (`50%`) | Soft oval blush cheeks beneath the outer edge of the eyes |
| **Dark Canvas** | `#12111A` | Deep nocturnal UI background |
| **Light Canvas** | `#FFF9F5` | Warm light UI background |
| **Dark Squircle** | `#1B1926` | Background of the dark app icon variant |

#### Core 4-Module Palette

| Module | Primary Color | Soft Pastel Tone | Meaning |
|---|---|---|---|
| **Hibi Translate (Manga Vision)** | `#8B7CFF` (Lavender Pop) | `#DDD6FE` | Instant translation and live manga bubble OCR |
| **Hibi Media** | `#FF9F5A` (Peach Pop) | `#FEF08A` (Yuzu) | Floating mini music player |
| **Hibi Live** | `#FF5C8A` (Strawberry / Sakura) | `#FECDD3` | Subtle livestream go-live notifier |
| **Hibi Water** | `#38BDF8` (Ramune Soda) | `#BAE6FD` | Hydration goals and reminders |
| **Success / Matcha** | `#34D399` | `#A7F3D0` | Confirmations, streaks, and completed goals |

---

## 2. Chibi Mascot Geometry Bible ("Hibi")

The canonical mascot `viewBox` is `0 0 256 256` with at least `24px` margin on all sides to accommodate the white **Die-Cut Sticker** outline (`stroke-width: 20`) and drop shadow without clipping.

1. **Unified Mochi Silhouette**: plump, symmetrical bean/drop body (`x: 56..200`, `y: 66..206`), two short rounded ears on top, and tiny chubby paws.
2. **Eyes Below Midline (`54%–60%`)**: positioned at `y = 143` (~58% of body height), wide-set (`cx = 98` and `cx = 158`), `#2A2338` ovals (`rx = 8.5, ry = 10.5`).
3. **Mandatory Dual Catchlights**: each eye carries **two white highlights** (`#FFFFFF`) — a primary highlight in the upper-left corner and a micro-sparkle in the lower-right corner.
4. **Symmetrical Blush Cheeks**: rosy ovals (`#FF8FAB` at `50%` opacity) tucked right below the outer corners of the eyes (`cx = 76` / `180`, `cy = 156`).
5. **Minimalist Mouth**: gentle `w` curve or `◡` arc centered at `x = 128`, total width `<= 13px` (**always narrower than a single eye**).
6. **Uniform Cozy Stroke**: `#2A2338` stroke (`stroke-width="6.5"`, `stroke-linecap="round"`, `stroke-linejoin="round"`).
7. **Die-Cut Sticker**: duplicated outer silhouette + accessories behind the character with a thick `#FFFFFF` stroke (`20px`) and soft drop shadow, ensuring clean contrast over dark themes or manga pages.

---

## 3. Guide to the 10 Poses (`state`)

- `idle` — Squash-and-stretch breathing + kawaii sprout/sparkle + periodic double blink.
- `wave` — Welcome / onboarding with raised paw and floating stars.
- `peek` — **Signature HUD Pose**: peeking up from below with both paws resting on the top edge of the floating pill.
- `translate` — Retro round lavender glasses + gleaming magnifying glass held in paw + mini `あ→A` badge.
- `media` — Peach/yuzu over-ear headphones fitted on the sides + floating musical notes `♪ ♫`.
- `live` — Starry `★` sparkling eyes + waving sakura penlight + `LIVE` micro-badge.
- `water` — Hugging a blue ramune glass with a striped straw + sparkling droplets.
- `sleep` — Wrapped in a pastel lavender blanket + happy closed eyes + `zZz` bubble.
- `confused` — Slightly tilted head (`+6°`), manga sweat drop, and lavender `?`.
- `celebrate` — Joyful jump with `^ ^` arc eyes, rosy cheeks, and pastel confetti.

---

## 4. Workspace Structure & Import Guide

```text
brand-assets/
├── BRAND_KIT.md
├── package.json
├── tsconfig.json
├── svg/
│   ├── mascot/                   # 10 clean poses + 10 -sticker.svg variants
│   ├── icons/app/                # hibi-icon.svg, hibi-icon-dark.svg
│   ├── icons/tray/               # tray-{light,dark,live,water,translate}.svg (32x32 pixel-crisp)
│   ├── icons/modules/            # 10 Duotone Kawaii Rounded icons (48x48)
│   ├── logo/                     # Horizontal, vertical (light/dark), and README badge
│   ├── illustrations/onboarding/ # 4 scenes (480x320)
│   ├── illustrations/empty/      # 3 empty states (320x240)
│   ├── illustrations/            # banner-github.svg (1280x420)
│   └── stamps/                   # 6 collectible Hanko / Die-cut stamps
├── export/
│   ├── app-icon/                 # hibi.ico, hibi-dark.ico, png/ (16..1024px)
│   ├── tray/                     # 16, 24, 32, 64px PNGs
│   ├── mascot/                   # Transparent 256px and 512px PNGs (normal and sticker)
│   ├── banners/                  # github-banner.png (2560x840)
│   └── animated/                 # Transparent GIFs and WebMs rendered via HyperFrames
├── react/src/                    # Plug-and-play animated React/TS component library
├── hyperframes/                  # Parameterized HyperFrames composition for animated stickers
├── scripts/                      # SVG, ICO/PNG, HyperFrames, and QA generators
└── showcase/                     # Interactive Vite + React studio ("Hibi Brand Studio")
```

### Importing `<HibiChibi />` in the Hibi App (React / TypeScript)

```tsx
import { HibiChibi } from "../brand-assets/react/src";

export function FloatingHudMascot() {
  return <HibiChibi state="peek" size={96} sticker interactive />;
}
```

### Standalone Installation & Available Scripts (inside `brand-assets/`)

> **Standalone package (outside the root workspace):** `brand-assets/` has its own `package.json`, `.npmrc` (`package-lock=false`), and isolated `node_modules/` with visual generation dependencies (`sharp`, `@resvg/resvg-js`, Showcase `vite`). It is **not** part of a root Bun workspace — install its dependencies separately inside this folder:
>
> ```bash
> cd brand-assets
> bun install
> ```

- `bun run typecheck` — validates the entire React library and Showcase with strict TypeScript.
- `bun run build:assets` — regenerates all SVGs and exports `.ico`, `.png`, and `2x` banner assets.
- `bun run build:animated` — runs `hyperframes check` and renders the 4 animated stickers (`.webm` + transparent `.gif`).
- `bun run showcase` — launches the interactive **Hibi Brand Studio** in the browser.
