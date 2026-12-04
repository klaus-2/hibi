import { HIBI_COLORS, buildMascotSvg } from "./svg-mascot.mjs";

export const ONBOARDING_SCENES = [
  "step-1-welcome",
  "step-2-translate",
  "step-3-routine",
  "step-4-ready",
];

export const EMPTY_STATE_SCENES = ["no-lives", "no-history", "offline"];

export const STAMP_NAMES = [
  "hydrated-hero",
  "manga-owl",
  "vibe-master",
  "first-in-chat",
  "zen-focus",
  "hibi-founder",
];

function stripOuterSvg(svgText) {
  return svgText
    .replace(/^<svg[^>]*>/, "")
    .replace(/<\/svg>\s*$/, "");
}

function embedMascot(pose, x, y, scale, { sticker = false, idPrefix } = {}) {
  const inner = stripOuterSvg(buildMascotSvg(pose, { sticker, idPrefix }));
  return `<g transform="translate(${x} ${y}) scale(${scale})">${inner}</g>`;
}

/**
 * 4 Onboarding scenes (480x320px) + 1 GitHub Banner (1280x420px).
 */
export function buildOnboardingSvg(name) {
  if (name === "step-1-welcome") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" fill="none">
  <defs>
    <linearGradient id="ob1-bg" x1="0" y1="0" x2="480" y2="320" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#DDD6FE" />
      <stop offset="55%" stop-color="#FFF9F5" />
      <stop offset="100%" stop-color="#BAE6FD" />
    </linearGradient>
  </defs>
  <rect width="480" height="320" rx="28" fill="url(#ob1-bg)" />
  <!-- Kawaii Clouds -->
  <path d="M 48 92 C 48 77 72 72 80 84 C 92 74 114 82 112 96 C 122 98 122 114 108 114 L 54 114 C 42 114 40 96 48 92 Z" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" stroke-linejoin="round" />
  <path d="M 356 72 C 356 59 376 55 384 65 C 394 56 414 63 412 76 C 421 78 420 92 408 92 L 362 92 C 350 92 349 76 356 72 Z" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" stroke-linejoin="round" />

  <!-- Mini Desktop Card -->
  <rect x="74" y="138" width="332" height="148" rx="22" fill="#1B1926" stroke="${HIBI_COLORS.plumInk}" stroke-width="4" />
  <circle cx="96" cy="156" r="5" fill="${HIBI_COLORS.live}" />
  <circle cx="112" cy="156" r="5" fill="${HIBI_COLORS.mediaSoft}" />
  <circle cx="128" cy="156" r="5" fill="${HIBI_COLORS.matcha}" />
  <rect x="94" y="176" width="120" height="18" rx="9" fill="#2A263D" />
  <rect x="94" y="204" width="290" height="62" rx="14" fill="#252236" />

  <!-- Floating HUD Pill -->
  <rect x="130" y="180" width="220" height="64" rx="32" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4" />
  <circle cx="174" cy="212" r="14" fill="${HIBI_COLORS.translateSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.5" />
  <circle cx="218" cy="212" r="14" fill="${HIBI_COLORS.mediaSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.5" />
  <circle cx="262" cy="212" r="14" fill="${HIBI_COLORS.liveSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.5" />
  <circle cx="306" cy="212" r="14" fill="${HIBI_COLORS.waterSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.5" />

  <!-- Waving Hibi popping above HUD pill -->
  ${embedMascot("wave", 156, 20, 0.66, { sticker: true, idPrefix: "ob1-hibi" })}

  <!-- Japanese Welcome Chip -->
  <rect x="336" y="114" width="84" height="34" rx="17" fill="${HIBI_COLORS.live}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" />
  <text x="378" y="137" text-anchor="middle" font-family="'Yu Gothic', 'Meiryo', sans-serif" font-size="14" font-weight="800" fill="#FFFFFF">ようこそ!</text>
</svg>`;
  }

  if (name === "step-2-translate") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" fill="none">
  <defs>
    <linearGradient id="ob2-bg" x1="0" y1="0" x2="480" y2="320" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#EDE9FE" />
      <stop offset="100%" stop-color="#FFF9F5" />
    </linearGradient>
  </defs>
  <rect width="480" height="320" rx="28" fill="url(#ob2-bg)" />

  <!-- Open Manga Page Panels -->
  <rect x="44" y="42" width="234" height="242" rx="18" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="4" />
  <rect x="60" y="58" width="202" height="96" rx="10" fill="#F5F3FF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" />
  <rect x="60" y="166" width="96" height="102" rx="10" fill="#FDF2F8" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" />
  <rect x="166" y="166" width="96" height="102" rx="10" fill="#EFF6FF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" />

  <!-- Original Manga Speech Bubble (おはよう) -->
  <path d="M 86 72 C 74 72 68 82 68 94 C 68 106 75 114 88 114 L 106 114 L 102 126 L 118 114 L 154 114 C 166 114 174 106 174 94 C 174 82 166 72 154 72 Z" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" stroke-linejoin="round" />
  <text x="121" y="99" text-anchor="middle" font-family="'Yu Gothic', 'Meiryo', sans-serif" font-size="16" font-weight="700" fill="${HIBI_COLORS.plumInk}">おはよう!</text>

  <!-- Live OCR Dashed Lavender Selection Box + Arrow -->
  <rect x="180" y="72" width="128" height="58" rx="14" fill="${HIBI_COLORS.translateSoft}" fill-opacity="0.55" stroke="${HIBI_COLORS.translate}" stroke-width="3.2" stroke-dasharray="6 4" />
  <rect x="190" y="82" width="108" height="38" rx="12" fill="${HIBI_COLORS.translate}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" />
  <text x="244" y="106" text-anchor="middle" font-family="'Segoe UI', 'Yu Gothic', sans-serif" font-size="15" font-weight="800" fill="#FFFFFF">Bom dia!</text>

  <!-- Floating Hibi Translate -->
  ${embedMascot("translate", 272, 74, 0.8, { sticker: true, idPrefix: "ob2-hibi" })}
</svg>`;
  }

  if (name === "step-3-routine") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" fill="none">
  <defs>
    <linearGradient id="ob3-bg" x1="0" y1="0" x2="480" y2="320" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFF7ED" />
      <stop offset="50%" stop-color="#FFF9F5" />
      <stop offset="100%" stop-color="#E0F2FE" />
    </linearGradient>
  </defs>
  <rect width="480" height="320" rx="28" fill="url(#ob3-bg)" />

  <!-- Dotted Orbit Ring -->
  <ellipse cx="240" cy="170" rx="184" ry="102" stroke="${HIBI_COLORS.plumInk}" stroke-opacity="0.2" stroke-width="3" stroke-dasharray="7 7" />

  <!-- Media Card (Top Left) -->
  <rect x="30" y="38" width="144" height="68" rx="18" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.5" />
  <circle cx="62" cy="72" r="18" fill="${HIBI_COLORS.media}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" />
  <rect x="88" y="58" width="68" height="10" rx="5" fill="${HIBI_COLORS.plumInk}" opacity="0.82" />
  <rect x="88" y="76" width="48" height="8" rx="4" fill="${HIBI_COLORS.media}" />

  <!-- Live Card (Top Right) -->
  <rect x="306" y="38" width="144" height="68" rx="18" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.5" />
  <circle cx="338" cy="72" r="18" fill="${HIBI_COLORS.live}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" />
  <rect x="364" y="58" width="68" height="10" rx="5" fill="${HIBI_COLORS.plumInk}" opacity="0.82" />
  <rect x="364" y="76" width="52" height="8" rx="4" fill="${HIBI_COLORS.live}" />

  <!-- Water Card (Bottom Center-Right) -->
  <rect x="314" y="216" width="136" height="68" rx="18" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.5" />
  <circle cx="344" cy="250" r="18" fill="${HIBI_COLORS.water}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" />
  <rect x="370" y="236" width="60" height="10" rx="5" fill="${HIBI_COLORS.plumInk}" opacity="0.82" />
  <rect x="370" y="254" width="46" height="8" rx="4" fill="${HIBI_COLORS.water}" />

  <!-- Central Hibi Water/Happy -->
  ${embedMascot("water", 132, 74, 0.84, { sticker: true, idPrefix: "ob3-hibi" })}

  <!-- Matcha Check Badge -->
  <rect x="36" y="226" width="118" height="50" rx="25" fill="${HIBI_COLORS.matcha}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" />
  <text x="95" y="257" text-anchor="middle" font-family="'Segoe UI', sans-serif" font-size="14" font-weight="800" fill="${HIBI_COLORS.plumInk}">8 / 8 Copos!</text>
</svg>`;
  }

  // step-4-ready
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" fill="none">
  <defs>
    <linearGradient id="ob4-bg" x1="0" y1="0" x2="480" y2="320" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FCE7F3" />
      <stop offset="50%" stop-color="#FFF9F5" />
      <stop offset="100%" stop-color="#A7F3D0" />
    </linearGradient>
  </defs>
  <rect width="480" height="320" rx="28" fill="url(#ob4-bg)" />

  <!-- Hibi Celebrating Center -->
  ${embedMascot("celebrate", 142, 16, 0.78, { sticker: true, idPrefix: "ob4-hibi" })}

  <!-- Tactile Kawaii Keycaps Alt + Space -->
  <g transform="translate(86 226)">
    <rect x="0" y="6" width="84" height="50" rx="14" fill="${HIBI_COLORS.mochiShadow}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.5" />
    <rect x="0" y="0" width="84" height="44" rx="14" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.5" />
    <text x="42" y="28" text-anchor="middle" font-family="'Segoe UI', sans-serif" font-size="16" font-weight="800" fill="${HIBI_COLORS.plumInk}">Ctrl</text>

    <circle cx="106" cy="24" r="13" fill="${HIBI_COLORS.translate}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" />
    <path d="M 101 24 L 111 24 M 106 19 L 106 29" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" />

    <rect x="128" y="6" width="180" height="50" rx="14" fill="${HIBI_COLORS.translateSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.5" />
    <rect x="128" y="0" width="180" height="44" rx="14" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.5" />
    <text x="218" y="28" text-anchor="middle" font-family="'Segoe UI', sans-serif" font-size="16" font-weight="800" fill="${HIBI_COLORS.translate}">Q / Space</text>
  </g>
</svg>`;
}

/**
 * 3 Empty States (320x240px)
 */
export function buildEmptyStateSvg(name) {
  if (name === "no-lives") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240" fill="none">
  <rect width="320" height="240" rx="22" fill="#FFF5F7" />
  <!-- Retro Off TV -->
  <rect x="164" y="88" width="114" height="84" rx="18" fill="${HIBI_COLORS.liveSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4" />
  <rect x="176" y="100" width="72" height="56" rx="10" fill="#2A2338" />
  <line x1="184" y1="128" x2="240" y2="128" stroke="${HIBI_COLORS.live}" stroke-width="3" stroke-linecap="round" opacity="0.65" />
  <path d="M 206 88 L 190 64 M 234 88 L 250 64" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.5" stroke-linecap="round" />
  <circle cx="261" cy="116" r="5" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.5" />
  <circle cx="261" cy="134" r="5" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.5" />
  ${embedMascot("sleep", 16, 48, 0.68, { sticker: true, idPrefix: "emp-lives" })}
</svg>`;
  }
  if (name === "no-history") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240" fill="none">
  <rect width="320" height="240" rx="22" fill="#F5F3FF" />
  <!-- Blank Manga Page -->
  <rect x="176" y="52" width="104" height="136" rx="14" transform="rotate(6 228 120)" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="4" />
  <rect x="190" y="72" width="76" height="42" rx="8" transform="rotate(6 228 93)" fill="#F3ECE1" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.4" stroke-dasharray="5 4" />
  <line x1="192" y1="136" x2="254" y2="142" stroke="${HIBI_COLORS.translateSoft}" stroke-width="6" stroke-linecap="round" />
  <line x1="190" y1="154" x2="238" y2="159" stroke="${HIBI_COLORS.translateSoft}" stroke-width="6" stroke-linecap="round" />
  ${embedMascot("confused", 18, 42, 0.7, { sticker: true, idPrefix: "emp-hist" })}
</svg>`;
  }
  // offline
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240" fill="none">
  <rect width="320" height="240" rx="22" fill="#F0F9FF" />
  <!-- Cute Disconnected Cloud -->
  <path d="M 164 82 C 164 62 192 56 202 70 C 216 58 242 66 240 84 C 254 88 252 110 236 110 L 172 110 C 156 110 154 86 164 82 Z" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="4" stroke-linejoin="round" />
  <ellipse cx="192" cy="92" rx="3" ry="3.5" fill="${HIBI_COLORS.plumInk}" />
  <ellipse cx="216" cy="92" rx="3" ry="3.5" fill="${HIBI_COLORS.plumInk}" />
  <path d="M 200 98 Q 204 94 208 98" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.6" stroke-linecap="round" />
  <!-- Unplugged Cord -->
  <path d="M 192 128 C 192 152 232 146 236 164" stroke="${HIBI_COLORS.water}" stroke-width="5" stroke-linecap="round" fill="none" />
  <rect x="228" y="164" width="22" height="16" rx="5" fill="${HIBI_COLORS.waterSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" />
  <line x1="234" y1="180" x2="234" y2="188" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" stroke-linecap="round" />
  <line x1="244" y1="180" x2="244" y2="188" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" stroke-linecap="round" />
  ${embedMascot("confused", 14, 46, 0.68, { sticker: true, idPrefix: "emp-off" })}
</svg>`;
}

/**
 * 6 Collectible Japanese Hanko / Die-Cut Achievement Stamps (200x200px)
 */
export function buildStampSvg(name) {
  const configs = {
    "hydrated-hero": {
      ring: HIBI_COLORS.water,
      bg: HIBI_COLORS.waterSoft,
      pose: "water",
      title: "HYDRATED HERO",
      jp: "水分補給",
    },
    "manga-owl": {
      ring: HIBI_COLORS.translate,
      bg: HIBI_COLORS.translateSoft,
      pose: "translate",
      title: "MANGA OWL",
      jp: "漫画博士",
    },
    "vibe-master": {
      ring: HIBI_COLORS.media,
      bg: HIBI_COLORS.mediaSoft,
      pose: "media",
      title: "VIBE MASTER",
      jp: "音楽気分",
    },
    "first-in-chat": {
      ring: HIBI_COLORS.live,
      bg: HIBI_COLORS.liveSoft,
      pose: "live",
      title: "FIRST IN CHAT",
      jp: "最前列",
    },
    "zen-focus": {
      ring: HIBI_COLORS.matcha,
      bg: HIBI_COLORS.matchaSoft,
      pose: "sleep",
      title: "ZEN FOCUS",
      jp: "集中禅",
    },
    "hibi-founder": {
      ring: HIBI_COLORS.live,
      bg: "#FFF3F6",
      pose: "celebrate",
      title: "HIBI 日々",
      jp: "初代",
    },
  };
  const cfg = configs[name] || configs["hydrated-hero"];
  const textPathId = `stamp-arc-${name}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" fill="none">
  <defs>
    <path id="${textPathId}" d="M 33 100 A 67 67 0 1 1 167 100" />
    <clipPath id="stamp-clip-${name}">
      <circle cx="100" cy="100" r="59" />
    </clipPath>
    <filter id="stamp-shadow-${name}" x="-15%" y="-15%" width="130%" height="130%">
      <feDropShadow dx="0" dy="4" stdDeviation="4" flood-color="#2A2338" flood-opacity="0.18" />
    </filter>
  </defs>

  <!-- Die-cut stamp sticker base -->
  <circle cx="100" cy="100" r="90" fill="#FFFFFF" filter="url(#stamp-shadow-${name})" />
  <circle cx="100" cy="100" r="82" fill="${cfg.bg}" stroke="${cfg.ring}" stroke-width="5" />
  <circle cx="100" cy="100" r="59" fill="#FFFFFF" fill-opacity="0.55" stroke="${HIBI_COLORS.plumInk}" stroke-opacity="0.35" stroke-width="2" stroke-dasharray="3.5 4.5" />

  <g clip-path="url(#stamp-clip-${name})">
    ${embedMascot(cfg.pose, 37, 42, 0.49, { sticker: false, idPrefix: `stp-${name}` })}
  </g>

  <!-- Top curved stamp title in clean circular band (r=67, clear of both rings) -->
  <text font-family="'Segoe UI', 'Yu Gothic', 'Meiryo', sans-serif" font-size="10.5" font-weight="800" fill="${HIBI_COLORS.plumInk}" letter-spacing="1.4">
    <textPath href="#${textPathId}" startOffset="50%" text-anchor="middle">${cfg.title}</textPath>
  </text>

  <!-- Bottom Hanko Red/Coral Seal Pill -->
  <rect x="64" y="155" width="72" height="24" rx="12" fill="${cfg.ring}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.8" />
  <text x="100" y="171" text-anchor="middle" font-family="'Yu Gothic', 'Meiryo', sans-serif" font-size="11.5" font-weight="800" fill="#FFFFFF">${cfg.jp}</text>
</svg>`;
}

/**
 * GitHub README Social Banner (1280x420px)
 */
export function buildGithubBannerSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 420" fill="none">
  <defs>
    <linearGradient id="gh-bg" x1="0" y1="0" x2="1280" y2="420" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#19162B" />
      <stop offset="52%" stop-color="#12111A" />
      <stop offset="100%" stop-color="#1E182F" />
    </linearGradient>
    <radialGradient id="gh-glow-a" cx="25%" cy="22%" r="48%">
      <stop offset="0%" stop-color="#8B7CFF" stop-opacity="0.34" />
      <stop offset="100%" stop-color="#8B7CFF" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="gh-glow-b" cx="78%" cy="76%" r="52%">
      <stop offset="0%" stop-color="#FF5C8A" stop-opacity="0.24" />
      <stop offset="100%" stop-color="#FF5C8A" stop-opacity="0" />
    </radialGradient>
  </defs>

  <rect width="1280" height="420" rx="32" fill="url(#gh-bg)" />
  <rect width="1280" height="420" rx="32" fill="url(#gh-glow-a)" />
  <rect width="1280" height="420" rx="32" fill="url(#gh-glow-b)" />

  <!-- Subtle Japanese Grid Lines -->
  <g stroke="#FFFFFF" stroke-opacity="0.05" stroke-width="1">
    <line x1="0" y1="84" x2="1280" y2="84" />
    <line x1="0" y1="168" x2="1280" y2="168" />
    <line x1="0" y1="252" x2="1280" y2="252" />
    <line x1="0" y1="336" x2="1280" y2="336" />
    <line x1="320" y1="0" x2="320" y2="420" />
    <line x1="640" y1="0" x2="640" y2="420" />
    <line x1="960" y1="0" x2="960" y2="420" />
  </g>

  <!-- Left 2 Module Cards -->
  <g transform="translate(52 72)">
    <rect width="276" height="118" rx="24" fill="#1F1C33" stroke="#8B7CFF" stroke-opacity="0.55" stroke-width="2.5" />
    <circle cx="48" cy="59" r="24" fill="${HIBI_COLORS.translateSoft}" />
    <text x="48" y="66" text-anchor="middle" font-family="'Yu Gothic', sans-serif" font-size="22" font-weight="800" fill="${HIBI_COLORS.translate}">あ</text>
    <text x="88" y="54" font-family="'Segoe UI', sans-serif" font-size="18" font-weight="700" fill="#FFFDF7">Hibi Translate</text>
    <text x="88" y="78" font-family="'Segoe UI', sans-serif" font-size="13" fill="#CBD5E1">Manga Vision + Instant OCR</text>
  </g>

  <g transform="translate(52 224)">
    <rect width="276" height="118" rx="24" fill="#1F1C33" stroke="#FF9F5A" stroke-opacity="0.55" stroke-width="2.5" />
    <circle cx="48" cy="59" r="24" fill="${HIBI_COLORS.mediaSoft}" />
    <text x="48" y="66" text-anchor="middle" font-family="'Segoe UI', sans-serif" font-size="22" font-weight="800" fill="${HIBI_COLORS.media}">♪</text>
    <text x="88" y="54" font-family="'Segoe UI', sans-serif" font-size="18" font-weight="700" fill="#FFFDF7">Hibi Media</text>
    <text x="88" y="78" font-family="'Segoe UI', sans-serif" font-size="13" fill="#CBD5E1">Mini-HUD Flutuante</text>
  </g>

  <!-- Right 2 Module Cards -->
  <g transform="translate(952 72)">
    <rect width="276" height="118" rx="24" fill="#1F1C33" stroke="#FF5C8A" stroke-opacity="0.55" stroke-width="2.5" />
    <circle cx="48" cy="59" r="24" fill="${HIBI_COLORS.liveSoft}" />
    <text x="48" y="66" text-anchor="middle" font-family="'Segoe UI', sans-serif" font-size="22" font-weight="800" fill="${HIBI_COLORS.live}">★</text>
    <text x="88" y="54" font-family="'Segoe UI', sans-serif" font-size="18" font-weight="700" fill="#FFFDF7">Hibi Live</text>
    <text x="88" y="78" font-family="'Segoe UI', sans-serif" font-size="13" fill="#CBD5E1">Alertas de Streams ao Vivo</text>
  </g>

  <g transform="translate(952 224)">
    <rect width="276" height="118" rx="24" fill="#1F1C33" stroke="#38BDF8" stroke-opacity="0.55" stroke-width="2.5" />
    <circle cx="48" cy="59" r="24" fill="${HIBI_COLORS.waterSoft}" />
    <circle cx="48" cy="59" r="10" fill="${HIBI_COLORS.water}" />
    <text x="88" y="54" font-family="'Segoe UI', sans-serif" font-size="18" font-weight="700" fill="#FFFDF7">Hibi Water</text>
    <text x="88" y="78" font-family="'Segoe UI', sans-serif" font-size="13" fill="#CBD5E1">Metas Diárias de Hidratação</text>
  </g>

  <!-- Center Hero Showcase -->
  <circle cx="640" cy="184" r="142" fill="#8B7CFF" fill-opacity="0.14" stroke="#8B7CFF" stroke-opacity="0.3" stroke-width="2" />
  ${embedMascot("wave", 514, 34, 0.98, { sticker: true, idPrefix: "gh-hibi" })}

  <!-- Bottom Center Wordmark Pill -->
  <rect x="444" y="318" width="392" height="68" rx="34" fill="#1B1926" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="2" />
  <text x="582" y="362" text-anchor="middle" font-family="'Segoe UI', sans-serif" font-size="36" font-weight="900" letter-spacing="1" fill="#FFFDF7">hibi</text>
  <rect x="642" y="334" width="44" height="34" rx="9" fill="${HIBI_COLORS.live}" />
  <text x="664" y="357" text-anchor="middle" font-family="'Yu Gothic', 'Meiryo', sans-serif" font-size="16" font-weight="800" fill="#FFFFFF">日々</text>
  <text x="760" y="357" text-anchor="middle" font-family="'Segoe UI', sans-serif" font-size="13" font-weight="600" fill="#DDD6FE">DESKTOP COMPANION</text>
</svg>`;
}
