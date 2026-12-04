import { HIBI_COLORS, MOCHI_BODY_PATH } from "./svg-mascot.mjs";

export const MODULE_ICON_NAMES = [
  "translate",
  "manga-lens",
  "media",
  "live",
  "water",
  "hud",
  "plugins",
  "settings",
  "shortcuts",
  "theme",
];

/**
 * Generates macOS/Windows 11 style App Icons (256x256 squircle + kawaii Chibi face closeup).
 */
export function buildAppIconSvg(variant = "light") {
  const isDark = variant === "dark";
  const bgFill = isDark ? "url(#app-dark-bg)" : "url(#app-light-bg)";
  const borderStroke = isDark ? "#8B7CFF" : "#FFFFFF";
  const borderOpacity = isDark ? "0.42" : "0.85";

  // Centered closeup Chibi face inside squircle
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="none">
  <defs>
    <linearGradient id="app-light-bg" x1="20" y1="16" x2="236" y2="240" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#DDD6FE" />
      <stop offset="52%" stop-color="#FFF5F8" />
      <stop offset="100%" stop-color="#BAE6FD" />
    </linearGradient>
    <linearGradient id="app-dark-bg" x1="20" y1="16" x2="236" y2="240" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#27223B" />
      <stop offset="55%" stop-color="#1B1926" />
      <stop offset="100%" stop-color="#12111A" />
    </linearGradient>
    <radialGradient id="app-halo" cx="50%" cy="46%" r="48%">
      <stop offset="0%" stop-color="#8B7CFF" stop-opacity="${isDark ? "0.35" : "0.18"}" />
      <stop offset="100%" stop-color="#8B7CFF" stop-opacity="0" />
    </radialGradient>
    <clipPath id="app-mochi-clip">
      <path d="M 107 77 Q 128 73 149 77 C 150 56 175 55 177 80 C 192 98 198 126 196 150 C 194 184 172 206 128 206 C 84 206 62 184 60 150 C 58 126 64 98 79 80 C 81 55 106 56 107 77 Z" />
    </clipPath>
    <filter id="app-chibi-shadow" x="-15%" y="-15%" width="130%" height="130%">
      <feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#2A2338" flood-opacity="${isDark ? "0.45" : "0.14"}" />
    </filter>
  </defs>

  <!-- Modern Squircle Container -->
  <rect x="14" y="14" width="228" height="228" rx="56" fill="${bgFill}" />
  <rect x="14" y="14" width="228" height="228" rx="56" fill="url(#app-halo)" />
  <rect x="16" y="16" width="224" height="224" rx="54" stroke="${borderStroke}" stroke-opacity="${borderOpacity}" stroke-width="4" />

  <!-- Subtle kawaii top sheen -->
  <path d="M 52 28 L 204 28 C 216 28 225 36 226 48 C 190 38 140 34 40 48 C 40 36 45 28 52 28 Z" fill="#FFFFFF" opacity="${isDark ? "0.08" : "0.52"}" />

  <!-- Large Kawaii Hibi Mochi Portrait -->
  <g transform="translate(128 134) scale(1.26) translate(-128 -134)" filter="url(#app-chibi-shadow)">
    ${
      isDark
        ? `<path d="${MOCHI_BODY_PATH}" fill="#FFFDF7" stroke="#DDD6FE" stroke-width="11" stroke-linejoin="round" opacity="0.25" />`
        : ""
    }
    <path d="${MOCHI_BODY_PATH}" fill="${HIBI_COLORS.mochiCream}" />
    <g clip-path="url(#app-mochi-clip)">
      <path d="M 52 175 Q 128 193 204 175 L 204 214 L 52 214 Z" fill="${HIBI_COLORS.mochiShadow}" opacity="0.92" />
      <ellipse cx="98" cy="94" rx="15" ry="7" transform="rotate(-20 98 94)" fill="#FFFFFF" opacity="0.72" />
    </g>
    <path d="${MOCHI_BODY_PATH}" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round" />

    <!-- Ears -->
    <ellipse cx="93" cy="74" rx="6.2" ry="6.8" transform="rotate(-14 93 74)" fill="${HIBI_COLORS.earBlush}" />
    <ellipse cx="163" cy="74" rx="6.2" ry="6.8" transform="rotate(14 163 74)" fill="${HIBI_COLORS.earBlush}" />

    <!-- Cheeks (50% rosy) -->
    <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill="${HIBI_COLORS.cheekRose}" opacity="0.54" />
    <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill="${HIBI_COLORS.cheekRose}" opacity="0.54" />

    <!-- Low-set Eyes (57% height) with dual white catchlights -->
    <ellipse cx="98" cy="144" rx="9" ry="10.8" fill="${HIBI_COLORS.plumInk}" />
    <circle cx="95.1" cy="140.2" r="3.3" fill="#FFFFFF" />
    <circle cx="101" cy="148.2" r="1.5" fill="#FFFFFF" />
    <ellipse cx="158" cy="144" rx="9" ry="10.8" fill="${HIBI_COLORS.plumInk}" />
    <circle cx="155.1" cy="140.2" r="3.3" fill="#FFFFFF" />
    <circle cx="161" cy="148.2" r="1.5" fill="#FFFFFF" />

    <!-- Micro 'w' mouth narrower than eye -->
    <path d="M 122 152 Q 125 157 128 153 Q 131 157 134 152" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" />
  </g>

  <!-- Tiny Lavender Sparkle -->
  <path d="M 206 44 Q 208.5 52 216 54.5 Q 208.5 57 206 65 Q 203.5 57 196 54.5 Q 203.5 52 206 44 Z" fill="${isDark ? "#DDD6FE" : "#8B7CFF"}" opacity="0.92" />
</svg>`;
}

/**
 * Pixel-grid-snapped 32x32 System Tray icons designed explicitly to stay crisp at 16x16px.
 * Zero 1px details; uses bold silhouette + knocked-out wide-set eyes.
 */
export function buildTrayIconSvg(variant = "light") {
  const isDarkInk = variant === "dark";
  const fg = isDarkInk ? HIBI_COLORS.plumInk : "#FFFFFF";

  // Crisp silhouette in 32x32 grid with bold knocked-out oval eyes
  // Notice: bottom-right notch cut away via mask if badge exists
  const hasBadge = variant === "live" || variant === "water" || variant === "translate";
  let badge = "";
  if (variant === "live") {
    badge = `<circle cx="25" cy="25" r="5" fill="${HIBI_COLORS.live}" />`;
  } else if (variant === "water") {
    badge = `<path d="M 25 19 C 25 19 20.5 24 20.5 26.8 A 4.5 4.5 0 0 0 29.5 26.8 C 29.5 24 25 19 25 19 Z" fill="${HIBI_COLORS.water}" />`;
  } else if (variant === "translate") {
    badge = `<path d="M 25 18.5 Q 26.4 23.6 31.5 25 Q 26.4 26.4 25 31.5 Q 23.6 26.4 18.5 25 Q 23.6 23.6 25 18.5 Z" fill="${HIBI_COLORS.translate}" />`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">
  <defs>
    <mask id="tray-mask-${variant}">
      <rect x="0" y="0" width="32" height="32" fill="black" />
      <!-- Iconic Hibi rounded-ear mochi head silhouette (fills ~82% of frame) -->
      <path d="M 11.5 7.5 Q 16 6.8 20.5 7.5 C 21.2 2.4 26.4 2.4 26.6 8.6 C 28.8 12.2 29.5 16.4 29.2 19.8 C 28.8 26.4 24.4 29.5 16 29.5 C 7.6 29.5 3.2 26.4 2.8 19.8 C 2.5 16.4 3.2 12.2 5.4 8.6 C 5.6 2.4 10.8 2.4 11.5 7.5 Z" fill="white" />
      <!-- Wide-set oval cutout eyes (below midline y=19, radius 2.2x2.8 -> >=1px at 16px) -->
      <ellipse cx="10.8" cy="19.5" rx="2.2" ry="2.8" fill="black" />
      <ellipse cx="21.2" cy="19.5" rx="2.2" ry="2.8" fill="black" />
      ${hasBadge ? `<circle cx="25" cy="25" r="7" fill="black" />` : ""}
    </mask>
  </defs>
  <rect x="0" y="0" width="32" height="32" fill="${fg}" mask="url(#tray-mask-${variant})" />
  ${badge}
</svg>`;
}

/**
 * Duotone Kawaii Rounded module/UI icons on 48x48 grid (sharp at both 24px and 48px).
 */
export function buildModuleIconSvg(name = "translate") {
  const stroke = HIBI_COLORS.plumInk;
  const sw = "3.2";

  const bodies = {
    translate: `
      <path d="M 7 11 C 7 7.7 9.7 5 13 5 L 35 5 C 38.3 5 41 7.7 41 11 L 41 27 C 41 30.3 38.3 33 35 33 L 19 33 L 10 41 L 12 33 C 9 32.4 7 30 7 27 Z" fill="${HIBI_COLORS.translateSoft}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
      <!-- Bold vector 'あ' centered in bubble -->
      <g stroke="${HIBI_COLORS.translate}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M 18 14 L 30 13" />
        <path d="M 23.5 10.5 L 22.5 27.5" />
        <path d="M 28.5 18 C 25.5 27.5 16.5 28 17.5 21.5 C 18.5 16 30.5 16.5 31 23 C 31.3 26.5 28 28.5 24.5 28" />
      </g>
    `,
    "manga-lens": `
      <rect x="6" y="7" width="32" height="32" rx="9" fill="${HIBI_COLORS.translateSoft}" fill-opacity="0.72" stroke="${stroke}" stroke-width="${sw}" />
      <path d="M 12 16 L 12 13 L 15 13 M 29 13 L 32 13 L 32 16 M 12 30 L 12 33 L 15 33" stroke="${HIBI_COLORS.translate}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
      <circle cx="23" cy="23" r="8.5" fill="#FFFFFF" fill-opacity="0.85" stroke="${stroke}" stroke-width="${sw}" />
      <path d="M 29.5 29.5 L 39 39" stroke="${stroke}" stroke-width="5.2" stroke-linecap="round" />
      <path d="M 29.5 29.5 L 39 39" stroke="${HIBI_COLORS.translate}" stroke-width="2.4" stroke-linecap="round" />
      <path d="M 38 7 Q 39 10.5 42.5 11.5 Q 39 12.5 38 16 Q 37 12.5 33.5 11.5 Q 37 10.5 38 7 Z" fill="${HIBI_COLORS.translate}" />
    `,
    media: `
      <path d="M 10 26 C 10 15 38 15 38 26" fill="none" stroke="${stroke}" stroke-width="3.6" stroke-linecap="round" />
      <rect x="6" y="23" width="9" height="15" rx="4.5" fill="${HIBI_COLORS.media}" stroke="${stroke}" stroke-width="${sw}" />
      <rect x="33" y="23" width="9" height="15" rx="4.5" fill="${HIBI_COLORS.media}" stroke="${stroke}" stroke-width="${sw}" />
      <circle cx="24" cy="29" r="9.5" fill="${HIBI_COLORS.mediaSoft}" stroke="${stroke}" stroke-width="2.8" />
      <ellipse cx="22.5" cy="31.5" rx="2.7" ry="2" transform="rotate(-18 22.5 31.5)" fill="${stroke}" />
      <path d="M 24.8 31 L 24.8 23.5 L 29 25" stroke="${stroke}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none" />
    `,
    live: `
      <rect x="7" y="13" width="34" height="26" rx="8" fill="${HIBI_COLORS.liveSoft}" stroke="${stroke}" stroke-width="${sw}" />
      <path d="M 18 13 L 14 7 M 30 13 L 34 7" stroke="${stroke}" stroke-width="3" stroke-linecap="round" />
      <path d="M 24 19.5 L 26.2 24 L 31 24.7 L 27.5 28.1 L 28.3 32.9 L 24 30.6 L 19.7 32.9 L 20.5 28.1 L 17 24.7 L 21.8 24 Z" fill="${HIBI_COLORS.live}" stroke="${stroke}" stroke-width="2.4" stroke-linejoin="round" />
      <circle cx="38" cy="11" r="4.5" fill="${HIBI_COLORS.live}" stroke="${stroke}" stroke-width="2.4" />
    `,
    water: `
      <path d="M 13 13 L 35 13 L 32 39 Q 24 42 16 39 Z" fill="${HIBI_COLORS.waterSoft}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
      <path d="M 14.8 24 Q 24 20.5 33.2 24 L 31.4 38.2 Q 24 40.5 16.6 38.2 Z" fill="${HIBI_COLORS.water}" />
      <path d="M 27 13 L 31 6 L 36 6" fill="none" stroke="${stroke}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
      <circle cx="20.5" cy="30" r="1.8" fill="${stroke}" />
      <circle cx="27.5" cy="30" r="1.8" fill="${stroke}" />
      <path d="M 22.2 32.8 Q 24 34.8 25.8 32.8" stroke="${stroke}" stroke-width="2" stroke-linecap="round" fill="none" />
    `,
    hud: `
      <rect x="5" y="16" width="38" height="22" rx="11" fill="${HIBI_COLORS.translateSoft}" stroke="${stroke}" stroke-width="${sw}" />
      <!-- Tiny peeking mochi head at top of HUD pill -->
      <path d="M 18 16 C 17 10 20 7.5 21.5 11 Q 24 10 26.5 11 C 28 7.5 31 10 30 16 Z" fill="${HIBI_COLORS.mochiCream}" stroke="${stroke}" stroke-width="2.8" stroke-linejoin="round" />
      <circle cx="15" cy="27" r="3.5" fill="${HIBI_COLORS.translate}" />
      <circle cx="24" cy="27" r="3.5" fill="${HIBI_COLORS.live}" />
      <circle cx="33" cy="27" r="3.5" fill="${HIBI_COLORS.water}" />
    `,
    plugins: `
      <path d="M 12 15 L 18 15 A 4 4 0 0 1 26 15 L 33 15 L 33 22 A 4 4 0 0 1 33 30 L 33 37 L 12 37 Z" fill="${HIBI_COLORS.matchaSoft}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
      <circle cx="22.5" cy="26" r="4.5" fill="${HIBI_COLORS.matcha}" stroke="${stroke}" stroke-width="2.5" />
    `,
    settings: `
      <path d="M 24 8 L 28 11 L 34 10 L 36 15 L 40 19 L 38 24 L 40 29 L 36 33 L 34 38 L 28 37 L 24 40 L 20 37 L 14 38 L 12 33 L 8 29 L 10 24 L 8 19 L 12 15 L 14 10 L 20 11 Z" fill="${HIBI_COLORS.translateSoft}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
      <circle cx="24" cy="24" r="7" fill="${HIBI_COLORS.mochiCream}" stroke="${stroke}" stroke-width="${sw}" />
      <circle cx="24" cy="24" r="2.6" fill="${HIBI_COLORS.translate}" />
    `,
    shortcuts: `
      <rect x="7" y="13" width="34" height="27" rx="8" fill="${HIBI_COLORS.mochiShadow}" stroke="${stroke}" stroke-width="${sw}" />
      <rect x="10" y="9" width="28" height="23" rx="6.5" fill="${HIBI_COLORS.mochiCream}" stroke="${stroke}" stroke-width="${sw}" />
      <path d="M 24 14.5 Q 25.4 19 29.5 20.5 Q 25.4 22 24 26.5 Q 22.6 22 18.5 20.5 Q 22.6 19 24 14.5 Z" fill="${HIBI_COLORS.translate}" stroke="${stroke}" stroke-width="1.8" stroke-linejoin="round" />
    `,
    theme: `
      <circle cx="21" cy="26" r="13" fill="${HIBI_COLORS.translateSoft}" stroke="${stroke}" stroke-width="${sw}" />
      <path d="M 24 16 C 18 16 14 21 15 27 C 16 32 21 35 27 33 C 22 32 20 27 21 22 C 21.8 18.5 23 17 24 16 Z" fill="${HIBI_COLORS.translate}" stroke="${stroke}" stroke-width="2.4" stroke-linejoin="round" />
      <circle cx="35" cy="14" r="6" fill="${HIBI_COLORS.mediaSoft}" stroke="${stroke}" stroke-width="2.8" />
    `,
  };

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  ${bodies[name] || bodies.translate}
</svg>`;
}

/**
 * Pure vector geometric rounded "hibi" logotype + "日々" hanko seal strokes so Japanese
 * characters render crisply with zero broken glyphs everywhere.
 */
function renderHibiWordmarkPaths(inkColor) {
  return `
    <!-- Rounded pop lowercase "hibi" -->
    <g stroke="${inkColor}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <!-- h -->
      <path d="M 10 12 L 10 56" />
      <path d="M 10 34 C 12 24 28 24 28 36 L 28 56" />
      <!-- i -->
      <path d="M 44 29 L 44 56" />
      <!-- b -->
      <path d="M 62 12 L 62 56" />
      <path d="M 62 34 C 66 24 84 26 84 41 C 84 55 66 58 62 49" />
      <!-- i -->
      <path d="M 100 29 L 100 56" />
    </g>
    <!-- Cute sakura & ramune pastel dots on the two i's -->
    <circle cx="44" cy="14" r="5.2" fill="${HIBI_COLORS.live}" stroke="${inkColor}" stroke-width="2.4" />
    <circle cx="100" cy="14" r="5.2" fill="${HIBI_COLORS.water}" stroke="${inkColor}" stroke-width="2.4" />
  `;
}

function renderHankoSeal(x, y, size = 34) {
  const s = size / 34;
  return `
    <g transform="translate(${x} ${y}) scale(${s})">
      <rect x="0" y="0" width="34" height="34" rx="9" fill="${HIBI_COLORS.live}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.4" />
      <!-- crisp vector 日々 inside hanko stamp -->
      <g stroke="#FFFFFF" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <!-- upper 日 -->
        <rect x="7" y="5.5" width="20" height="10" rx="2" />
        <line x1="7" y1="10.5" x2="27" y2="10.5" />
        <!-- lower 々 (cursive repeater mark) -->
        <path d="M 13 19 L 10 25" />
        <path d="M 12.5 21.5 L 22.5 21 L 17.5 29" />
        <path d="M 15.5 25 L 21 29.5" />
      </g>
    </g>
  `;
}

export function buildLogoSvg(variant = "horizontal-light") {
  const isDark = variant.endsWith("-dark");
  const isVertical = variant.startsWith("vertical");
  const isBadge = variant === "readme-badge";
  const inkColor = isDark || isBadge ? "#FFFDF7" : HIBI_COLORS.plumInk;

  if (isBadge) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 76" fill="none">
  <rect x="2" y="2" width="276" height="72" rx="24" fill="${HIBI_COLORS.darkSquircle}" stroke="#8B7CFF" stroke-opacity="0.45" stroke-width="3" />
  <g transform="translate(10 10) scale(0.22)">
    <rect x="14" y="14" width="228" height="228" rx="56" fill="${HIBI_COLORS.translateSoft}" />
    <path d="${MOCHI_BODY_PATH}" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="8" stroke-linejoin="round" />
    <ellipse cx="77" cy="158" rx="13" ry="8" fill="${HIBI_COLORS.cheekRose}" opacity="0.55" />
    <ellipse cx="179" cy="158" rx="13" ry="8" fill="${HIBI_COLORS.cheekRose}" opacity="0.55" />
    <ellipse cx="98" cy="144" rx="10" ry="12" fill="${HIBI_COLORS.plumInk}" />
    <circle cx="95" cy="140" r="3.6" fill="#FFFFFF" />
    <ellipse cx="158" cy="144" rx="10" ry="12" fill="${HIBI_COLORS.plumInk}" />
    <circle cx="155" cy="140" r="3.6" fill="#FFFFFF" />
    <path d="M 121 152 Q 124.5 157 128 153 Q 131.5 157 135 152" stroke="${HIBI_COLORS.plumInk}" stroke-width="4" stroke-linecap="round" fill="none" />
  </g>
  <g transform="translate(80 6)">${renderHibiWordmarkPaths(inkColor)}</g>
  ${renderHankoSeal(214, 21, 34)}
</svg>`;
  }

  if (isVertical) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 220" fill="none">
  <g transform="translate(46 10) scale(0.5)">
    <rect x="14" y="14" width="228" height="228" rx="56" fill="${isDark ? HIBI_COLORS.darkSquircle : HIBI_COLORS.translateSoft}" stroke="${isDark ? "#8B7CFF" : "#FFFFFF"}" stroke-width="6" />
    <path d="${MOCHI_BODY_PATH}" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="7" stroke-linejoin="round" />
    <ellipse cx="93" cy="74" rx="6.2" ry="6.8" transform="rotate(-14 93 74)" fill="${HIBI_COLORS.earBlush}" />
    <ellipse cx="163" cy="74" rx="6.2" ry="6.8" transform="rotate(14 163 74)" fill="${HIBI_COLORS.earBlush}" />
    <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill="${HIBI_COLORS.cheekRose}" opacity="0.52" />
    <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill="${HIBI_COLORS.cheekRose}" opacity="0.52" />
    <ellipse cx="98" cy="144" rx="9" ry="10.8" fill="${HIBI_COLORS.plumInk}" />
    <circle cx="95" cy="140" r="3.2" fill="#FFFFFF" />
    <circle cx="101" cy="148" r="1.4" fill="#FFFFFF" />
    <ellipse cx="158" cy="144" rx="9" ry="10.8" fill="${HIBI_COLORS.plumInk}" />
    <circle cx="155" cy="140" r="3.2" fill="#FFFFFF" />
    <circle cx="161" cy="148" r="1.4" fill="#FFFFFF" />
    <path d="M 122 152 Q 125 157 128 153 Q 131 157 134 152" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.5" stroke-linecap="round" fill="none" />
  </g>
  <g transform="translate(24 142)">${renderHibiWordmarkPaths(inkColor)}</g>
  ${renderHankoSeal(148, 160, 32)}
</svg>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 96" fill="none">
  <g transform="translate(10 10) scale(0.296)">
    <rect x="14" y="14" width="228" height="228" rx="56" fill="${isDark ? HIBI_COLORS.darkSquircle : HIBI_COLORS.translateSoft}" stroke="${isDark ? "#8B7CFF" : HIBI_COLORS.plumInk}" stroke-width="8" />
    <path d="${MOCHI_BODY_PATH}" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="7.5" stroke-linejoin="round" />
    <ellipse cx="93" cy="74" rx="6.2" ry="6.8" transform="rotate(-14 93 74)" fill="${HIBI_COLORS.earBlush}" />
    <ellipse cx="163" cy="74" rx="6.2" ry="6.8" transform="rotate(14 163 74)" fill="${HIBI_COLORS.earBlush}" />
    <ellipse cx="77" cy="158" rx="12.5" ry="7.2" fill="${HIBI_COLORS.cheekRose}" opacity="0.52" />
    <ellipse cx="179" cy="158" rx="12.5" ry="7.2" fill="${HIBI_COLORS.cheekRose}" opacity="0.52" />
    <ellipse cx="98" cy="144" rx="9" ry="10.8" fill="${HIBI_COLORS.plumInk}" />
    <circle cx="95" cy="140" r="3.2" fill="#FFFFFF" />
    <circle cx="101" cy="148" r="1.4" fill="#FFFFFF" />
    <ellipse cx="158" cy="144" rx="9" ry="10.8" fill="${HIBI_COLORS.plumInk}" />
    <circle cx="155" cy="140" r="3.2" fill="#FFFFFF" />
    <circle cx="161" cy="148" r="1.4" fill="#FFFFFF" />
    <path d="M 122 152 Q 125 157 128 153 Q 131 157 134 152" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.6" stroke-linecap="round" fill="none" />
  </g>
  <g transform="translate(102 15)">${renderHibiWordmarkPaths(inkColor)}</g>
  ${renderHankoSeal(236, 30, 36)}
</svg>`;
}
