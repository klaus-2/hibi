/**
 * Modular Kawaii Pop Chibi "Hibi" SVG builder.
 * Every pose shares the exact canonical Mochi silhouette, low-set kawaii eye geometry
 * (57% height, dual catchlights, wide spacing, 50% rose cheeks, micro mouth <= 1 eye),
 * warm dark plum ink (#2A2338), and optional white die-cut sticker halo + soft shadow.
 */

export const HIBI_COLORS = {
  mochiCream: "#FFFDF7",
  mochiShadow: "#EFE7DC",
  mochiShadowWarm: "#F3ECE1",
  earBlush: "#F9E2E8",
  plumInk: "#2A2338",
  cheekRose: "#FF8FAB",
  darkCanvas: "#12111A",
  darkSquircle: "#1B1926",
  lightCanvas: "#FFF9F5",
  translate: "#8B7CFF",
  translateSoft: "#DDD6FE",
  media: "#FF9F5A",
  mediaSoft: "#FEF08A",
  live: "#FF5C8A",
  liveSoft: "#FECDD3",
  water: "#38BDF8",
  waterSoft: "#BAE6FD",
  matcha: "#34D399",
  matchaSoft: "#A7F3D0",
};

export const MASCOT_POSES = [
  "idle",
  "wave",
  "peek",
  "translate",
  "media",
  "live",
  "water",
  "sleep",
  "confused",
  "celebrate",
];

// Canonical Mochi body path inside 256x256 viewBox (mirror-symmetric around x=128)
export const MOCHI_BODY_PATH =
  "M 107 77 Q 128 73 149 77 C 150 56 175 55 177 80 C 192 98 198 126 196 150 C 194 184 172 206 128 206 C 84 206 62 184 60 150 C 58 126 64 98 79 80 C 81 55 106 56 107 77 Z";

// Shorter torso path for "peek" pose peeking from a bottom HUD rim at y=184
export const MOCHI_PEEK_PATH =
  "M 107 83 Q 128 79 149 83 C 150 62 175 61 177 86 C 191 104 196 130 194 156 C 193 172 189 182 186 188 L 70 188 C 67 182 63 172 62 156 C 60 130 65 104 79 86 C 81 61 106 62 107 83 Z";

function renderSparkle(cx, cy, r, fill, stroke = HIBI_COLORS.plumInk) {
  const ir = (r * 0.34).toFixed(2);
  const d = `M ${cx} ${cy - r} Q ${cx + Number(ir)} ${cy - Number(ir)} ${cx + r} ${cy} Q ${cx + Number(ir)} ${cy + Number(ir)} ${cx} ${cy + r} Q ${cx - Number(ir)} ${cy + Number(ir)} ${cx - r} ${cy} Q ${cx - Number(ir)} ${cy - Number(ir)} ${cx} ${cy - r} Z`;
  return `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="2.6" stroke-linejoin="round" />`;
}

function renderStar(cx, cy, r, fill) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = (-Math.PI / 2) + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? r : r * 0.45;
    pts.push(`${(cx + Math.cos(a) * rad).toFixed(1)},${(cy + Math.sin(a) * rad).toFixed(1)}`);
  }
  return `<polygon points="${pts.join(" ")}" fill="${fill}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.4" stroke-linejoin="round" />`;
}

function renderEyeStar(cx, cy, r, fill) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = (-Math.PI / 2) + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? r : r * 0.46;
    pts.push(`${(cx + Math.cos(a) * rad).toFixed(1)},${(cy + Math.sin(a) * rad).toFixed(1)}`);
  }
  return `<polygon points="${pts.join(" ")}" fill="${fill}" />`;
}

function renderStandardEyes(cy = 144, gazeX = 0, gazeY = 0) {
  const lx = 98 + gazeX;
  const rx = 158 + gazeX;
  const ey = cy + gazeY;
  return `
    <g class="hibi-eyes">
      <ellipse cx="${lx}" cy="${ey}" rx="8.8" ry="10.6" fill="${HIBI_COLORS.plumInk}" />
      <circle cx="${(lx - 2.7).toFixed(1)}" cy="${(ey - 3.6).toFixed(1)}" r="3.2" fill="#FFFFFF" />
      <circle cx="${(lx + 2.8).toFixed(1)}" cy="${(ey + 4.1).toFixed(1)}" r="1.45" fill="#FFFFFF" opacity="0.95" />
      <ellipse cx="${rx}" cy="${ey}" rx="8.8" ry="10.6" fill="${HIBI_COLORS.plumInk}" />
      <circle cx="${(rx - 2.7).toFixed(1)}" cy="${(ey - 3.6).toFixed(1)}" r="3.2" fill="#FFFFFF" />
      <circle cx="${(rx + 2.8).toFixed(1)}" cy="${(ey + 4.1).toFixed(1)}" r="1.45" fill="#FFFFFF" opacity="0.95" />
    </g>
  `;
}

function renderLiveStarEyes(cy = 144) {
  return `
    <g class="hibi-eyes">
      <ellipse cx="98" cy="${cy}" rx="9.8" ry="11.4" fill="${HIBI_COLORS.plumInk}" />
      ${renderEyeStar(98, cy - 1, 6.2, HIBI_COLORS.mediaSoft)}
      <circle cx="94.5" cy="${cy - 5.2}" r="2.1" fill="#FFFFFF" />
      <ellipse cx="158" cy="${cy}" rx="9.8" ry="11.4" fill="${HIBI_COLORS.plumInk}" />
      ${renderEyeStar(158, cy - 1, 6.2, HIBI_COLORS.mediaSoft)}
      <circle cx="154.5" cy="${cy - 5.2}" r="2.1" fill="#FFFFFF" />
    </g>
  `;
}

function renderHappyArcEyes(cy = 143) {
  return `
    <g class="hibi-eyes" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="M 88 ${cy + 2} Q 98 ${cy - 10} 108 ${cy + 2}" />
      <path d="M 148 ${cy + 2} Q 158 ${cy - 10} 168 ${cy + 2}" />
    </g>
  `;
}

function renderSleepClosedEyes(cy = 145) {
  return `
    <g class="hibi-eyes" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.8" stroke-linecap="round" fill="none">
      <path d="M 89 ${cy - 1} Q 98 ${cy + 6} 107 ${cy - 1}" />
      <path d="M 149 ${cy - 1} Q 158 ${cy + 6} 167 ${cy - 1}" />
    </g>
  `;
}

function renderCheeks(cy = 158, opacity = 0.5) {
  return `
    <ellipse cx="77" cy="${cy}" rx="12.5" ry="7.2" fill="${HIBI_COLORS.cheekRose}" opacity="${opacity}" />
    <ellipse cx="179" cy="${cy}" rx="12.5" ry="7.2" fill="${HIBI_COLORS.cheekRose}" opacity="${opacity}" />
  `;
}

function renderMouth(variant = "w", cy = 152) {
  if (variant === "smile") {
    return `<path d="M 122 ${cy} Q 128 ${cy + 6} 134 ${cy}" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.3" stroke-linecap="round" />`;
  }
  if (variant === "open") {
    return `
      <path d="M 122 ${cy - 0.5} Q 128 ${cy + 8.5} 134 ${cy - 0.5} Z" fill="${HIBI_COLORS.live}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.8" stroke-linejoin="round" />
    `;
  }
  if (variant === "sleep") {
    return `<circle cx="128" cy="${cy + 1}" r="3.4" fill="${HIBI_COLORS.cheekRose}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.6" />`;
  }
  if (variant === "wavy") {
    return `<path d="M 121.5 ${cy + 1} Q 124.7 ${cy - 2} 128 ${cy + 1} Q 131.3 ${cy + 4} 134.5 ${cy + 1}" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.1" stroke-linecap="round" />`;
  }
  // Classic kawaii 'w' mouth (width 12px < single eye 17.6px)
  return `<path d="M 122 ${cy} Q 125 ${cy + 4.8} 128 ${cy + 1} Q 131 ${cy + 4.8} 134 ${cy}" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />`;
}

function renderEarBlush(offsetY = 0) {
  return `
    <ellipse cx="93" cy="${74 + offsetY}" rx="6.2" ry="6.8" transform="rotate(-14 93 ${74 + offsetY})" fill="${HIBI_COLORS.earBlush}" />
    <ellipse cx="163" cy="${74 + offsetY}" rx="6.2" ry="6.8" transform="rotate(14 163 ${74 + offsetY})" fill="${HIBI_COLORS.earBlush}" />
  `;
}

function renderBaseFeet(y = 204) {
  return `
    <ellipse cx="101" cy="${y}" rx="12" ry="7.2" fill="${HIBI_COLORS.mochiShadowWarm}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.5" />
    <ellipse cx="155" cy="${y}" rx="12" ry="7.2" fill="${HIBI_COLORS.mochiShadowWarm}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.5" />
  `;
}

function renderStubbyArms(mode = "rest") {
  if (mode === "rest") {
    return `
      <path d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.5" stroke-linecap="round" />
      <path d="M 183 166 C 171 162 163 170 168 178 C 173 184 184 181 186 174" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.5" stroke-linecap="round" />
    `;
  }
  if (mode === "wave") {
    return `
      <g class="hibi-arm-wave">
        <path d="M 67 148 C 44 134 39 112 52 106 C 63 101 73 116 74 135" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
        <ellipse cx="53" cy="113" rx="4.5" ry="4" fill="${HIBI_COLORS.earBlush}" opacity="0.7" />
      </g>
      <path d="M 183 166 C 171 162 163 170 168 178 C 173 184 184 181 186 174" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.5" stroke-linecap="round" />
    `;
  }
  if (mode === "celebrate") {
    return `
      <path d="M 68 134 C 46 116 42 93 56 89 C 66 86 76 101 75 119" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="6" stroke-linecap="round" />
      <path d="M 188 134 C 210 116 214 93 200 89 C 190 86 180 101 181 119" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="6" stroke-linecap="round" />
    `;
  }
  if (mode === "hug") {
    return `
      <path d="M 73 166 C 89 162 101 170 96 179 C 91 187 77 183 73 176" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.8" stroke-linecap="round" />
      <path d="M 183 166 C 167 162 155 170 160 179 C 165 187 179 183 183 176" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.8" stroke-linecap="round" />
    `;
  }
  return "";
}

function renderMochiShell(clipId, peek = false) {
  const bodyPath = peek ? MOCHI_PEEK_PATH : MOCHI_BODY_PATH;
  const shadowPath = peek
    ? "M 55 168 Q 128 180 201 168 L 201 196 L 55 196 Z"
    : "M 52 175 Q 128 193 204 175 L 204 214 L 52 214 Z";
  return `
    <path d="${bodyPath}" fill="${HIBI_COLORS.mochiCream}" />
    <g clip-path="url(#${clipId})">
      <path d="${shadowPath}" fill="${HIBI_COLORS.mochiShadow}" opacity="0.92" />
      <ellipse cx="98" cy="${peek ? 100 : 94}" rx="15" ry="7" transform="rotate(-20 98 ${peek ? 100 : 94})" fill="#FFFFFF" opacity="0.72" />
    </g>
    <path d="${bodyPath}" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round" />
  `;
}

/**
 * Generates clean inner SVG markup (silhouettes + accessories) and matching sticker halo paths.
 */
export function buildMascotSvg(pose = "idle", { sticker = false, idPrefix = `hibi-${pose}` } = {}) {
  const clipId = `${idPrefix}-clip`;
  const shadowId = `${idPrefix}-shadow`;

  const isPeek = pose === "peek";
  const bodyPath = isPeek ? MOCHI_PEEK_PATH : MOCHI_BODY_PATH;

  // Compute rotation/translate transform for expressive body poses
  let bodyTransform = "";
  if (pose === "confused") bodyTransform = 'transform="rotate(5.5 128 156)"';
  if (pose === "celebrate") bodyTransform = 'transform="translate(0 -9)"';

  // Outline halo silhouette elements duplicated behind main art when sticker=true
  let stickerBehind = "";
  let mainContent = "";

  // Ground shadow (suppressed for peek and white die-cut sticker halo so shadow never leaks outside border)
  const groundShadow =
    pose === "peek" || sticker
      ? ""
      : `<ellipse cx="128" cy="216" rx="${pose === "celebrate" ? 38 : 48}" ry="7.5" fill="${HIBI_COLORS.plumInk}" opacity="0.12" />`;

  if (pose === "idle") {
    const sprout = `
      <path d="M 128 74 Q 128 57 121 51" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.2" stroke-linecap="round" />
      <path d="M 127 56 C 115 44 103 49 109 61 C 114 68 124 63 127 56 Z" fill="${HIBI_COLORS.matcha}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.6" stroke-linejoin="round" />
      <path d="M 128 54 C 139 40 151 46 145 58 C 140 65 131 61 128 54 Z" fill="${HIBI_COLORS.matchaSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.6" stroke-linejoin="round" />
    `;
    const sparkles = `
      <g class="hibi-acc-float">
        ${renderSparkle(194, 84, 9.5, HIBI_COLORS.translateSoft)}
        ${renderSparkle(60, 96, 6.5, HIBI_COLORS.mediaSoft)}
      </g>
    `;
    stickerBehind = `
      <ellipse cx="101" cy="204" rx="12" ry="7.2" />
      <ellipse cx="155" cy="204" rx="12" ry="7.2" />
      <path d="${bodyPath}" />
      ${sprout}
      <circle cx="194" cy="84" r="5" />
      <circle cx="60" cy="96" r="4" />
    `;
    mainContent = `
      ${groundShadow}
      <g class="hibi-body-breathe">
        ${renderBaseFeet(204)}
        ${renderMochiShell(clipId)}
        ${renderEarBlush(0)}
        ${sprout}
        ${renderCheeks(158, 0.5)}
        ${renderStandardEyes(144)}
        ${renderMouth("w", 152)}
        ${renderStubbyArms("rest")}
      </g>
      ${sparkles}
    `;
  } else if (pose === "wave") {
    const leftArm = `
      <path d="M 67 148 C 44 134 39 112 52 106 C 63 101 73 116 74 135" />
    `;
    stickerBehind = `
      <ellipse cx="101" cy="204" rx="12" ry="7.2" />
      <ellipse cx="155" cy="204" rx="12" ry="7.2" />
      ${leftArm}
      <path d="${bodyPath}" />
    `;
    mainContent = `
      ${groundShadow}
      <g class="hibi-body-breathe">
        ${renderBaseFeet(204)}
        ${renderStubbyArms("wave")}
        ${renderMochiShell(clipId)}
        ${renderEarBlush(0)}
        ${renderCheeks(158, 0.52)}
        ${renderStandardEyes(144, -1.5, -0.5)}
        ${renderMouth("open", 152)}
      </g>
      <g class="hibi-acc-float">
        ${renderStar(51, 78, 10, HIBI_COLORS.mediaSoft)}
        ${renderSparkle(194, 92, 8.5, HIBI_COLORS.liveSoft)}
        <path d="M 38 96 Q 43 87 52 84" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" stroke-linecap="round" />
      </g>
    `;
  } else if (pose === "peek") {
    const ledgeRim = `
      <rect x="44" y="186" width="168" height="14" rx="7" fill="${HIBI_COLORS.translateSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.2" />
      <rect x="52" y="189" width="152" height="4" rx="2" fill="#FFFFFF" opacity="0.55" />
    `;
    const peekingPaws = `
      <g>
        <ellipse cx="88" cy="187" rx="13.5" ry="9" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.5" />
        <ellipse cx="88" cy="187.5" rx="6" ry="3.8" fill="${HIBI_COLORS.earBlush}" opacity="0.85" />
        <ellipse cx="168" cy="187" rx="13.5" ry="9" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.5" />
        <ellipse cx="168" cy="187.5" rx="6" ry="3.8" fill="${HIBI_COLORS.earBlush}" opacity="0.85" />
      </g>
    `;
    stickerBehind = `
      <path d="${bodyPath}" />
      <rect x="44" y="186" width="168" height="14" rx="7" />
      <ellipse cx="88" cy="187" rx="13.5" ry="9" />
      <ellipse cx="168" cy="187" rx="13.5" ry="9" />
    `;
    mainContent = `
      <g class="hibi-body-peek">
        ${renderMochiShell(clipId, true)}
        ${renderEarBlush(6)}
        ${renderCheeks(162, 0.5)}
        ${renderStandardEyes(148, 0, -1)}
        ${renderMouth("w", 156)}
      </g>
      ${ledgeRim}
      ${peekingPaws}
      <g class="hibi-acc-float">
        ${renderSparkle(194, 96, 8, HIBI_COLORS.translateSoft)}
      </g>
    `;
  } else if (pose === "translate") {
    // Round retro glasses centered neatly around the low-set eyes at cy=144 (never hiding catchlights!)
    const glasses = `
      <g fill="none" stroke="${HIBI_COLORS.translate}" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="98" cy="144" r="17.5" fill="#DDD6FE" fill-opacity="0.18" />
        <circle cx="158" cy="144" r="17.5" fill="#DDD6FE" fill-opacity="0.18" />
        <path d="M 115.5 144 Q 128 139 140.5 144" />
        <path d="M 80.5 142 L 66 138" />
        <path d="M 175.5 142 L 190 138" />
      </g>
      <g fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="2" opacity="0.88">
        <circle cx="98" cy="144" r="19" />
        <circle cx="158" cy="144" r="19" />
      </g>
    `;
    // Bright lavender magnifying lens held clearly outside right glasses rim
    const lens = `
      <g class="hibi-acc-lens">
        <line x1="206" y1="176" x2="219" y2="200" stroke="${HIBI_COLORS.plumInk}" stroke-width="9.5" stroke-linecap="round" />
        <line x1="206" y1="176" x2="219" y2="200" stroke="${HIBI_COLORS.translate}" stroke-width="4.5" stroke-linecap="round" />
        <circle cx="198" cy="162" r="15.5" fill="${HIBI_COLORS.translateSoft}" fill-opacity="0.9" stroke="${HIBI_COLORS.plumInk}" stroke-width="5" />
        <path d="M 190 155 Q 195 151 201 152" fill="none" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" />
      </g>
    `;
    // Mini translation badge 'あ→A' drawn with crisp vector strokes at top-left (generous padding)
    const miniTag = `
      <g class="hibi-acc-float">
        <rect x="26" y="68" width="52" height="28" rx="10" fill="${HIBI_COLORS.translate}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4" />
        <!-- crisp vector 'あ→A' -->
        <g stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none">
          <path d="M 35 77 L 46 76" />
          <path d="M 40 73 L 39 89" />
          <path d="M 44 80 C 41 89 33 90 34 84 C 35 79 46 79 47 85 C 47 88 44 90 41 90" />
          <path d="M 52 82 L 58 82 M 56 79 L 59 82 L 56 85" />
          <path d="M 62 88 L 66 76 L 70 88 M 63.5 84 L 68.5 84" />
        </g>
      </g>
    `;
    stickerBehind = `
      <ellipse cx="101" cy="204" rx="12" ry="7.2" />
      <ellipse cx="155" cy="204" rx="12" ry="7.2" />
      <path d="${bodyPath}" />
      <rect x="26" y="68" width="52" height="28" rx="10" />
      <circle cx="198" cy="162" r="15.5" />
      <line x1="206" y1="176" x2="219" y2="200" stroke-width="22" stroke-linecap="round" />
    `;
    mainContent = `
      ${groundShadow}
      <g class="hibi-body-breathe">
        ${renderBaseFeet(204)}
        ${renderMochiShell(clipId)}
        ${renderEarBlush(0)}
        ${renderCheeks(160, 0.45)}
        ${renderStandardEyes(144)}
        ${glasses}
        ${renderMouth("w", 154)}
        <path d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.5" stroke-linecap="round" />
        ${lens}
        <ellipse cx="188" cy="175" rx="9" ry="7.5" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.5" />
      </g>
      ${miniTag}
    `;
  } else if (pose === "media") {
    // Cozy over-ear headphones arching cleanly above ears
    const headbandBack = `
      <path d="M 56 128 C 52 44 204 44 200 128" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="14" stroke-linecap="round" />
      <path d="M 56 128 C 52 44 204 44 200 128" fill="none" stroke="${HIBI_COLORS.media}" stroke-width="7.5" stroke-linecap="round" />
    `;
    const earCups = `
      <g class="hibi-acc-phones">
        <rect x="44" y="118" width="24" height="46" rx="12" fill="${HIBI_COLORS.media}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.2" />
        <rect x="49" y="126" width="11" height="30" rx="5.5" fill="${HIBI_COLORS.mediaSoft}" />
        <rect x="188" y="118" width="24" height="46" rx="12" fill="${HIBI_COLORS.media}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.2" />
        <rect x="196" y="126" width="11" height="30" rx="5.5" fill="${HIBI_COLORS.mediaSoft}" />
      </g>
    `;
    // Crisp vector musical notes (eighth + beamed notes)
    const notes = `
      <g class="hibi-acc-notes">
        <g fill="${HIBI_COLORS.media}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round">
          <ellipse cx="46" cy="74" rx="5.8" ry="4.4" transform="rotate(-18 46 74)" />
          <path d="M 51 73 L 51 52 L 62 57" fill="none" stroke-width="3.6" />
          <ellipse cx="197" cy="72" rx="5.5" ry="4.2" transform="rotate(-18 197 72)" />
          <ellipse cx="212" cy="68" rx="5.5" ry="4.2" transform="rotate(-18 212 68)" />
          <path d="M 202 71 L 202 50 L 217 46 L 217 67" fill="none" stroke-width="3.6" />
        </g>
      </g>
    `;
    stickerBehind = `
      <path d="M 56 128 C 52 44 204 44 200 128" fill="none" stroke-width="18" />
      <rect x="44" y="118" width="24" height="46" rx="12" />
      <rect x="188" y="118" width="24" height="46" rx="12" />
      <ellipse cx="46" cy="74" rx="6" ry="5" />
      <path d="M 51 73 L 51 52 L 62 57" fill="none" stroke-width="14" />
      <ellipse cx="197" cy="72" rx="6" ry="5" />
      <ellipse cx="212" cy="68" rx="6" ry="5" />
      <path d="M 202 71 L 202 50 L 217 46 L 217 67" fill="none" stroke-width="14" />
      <ellipse cx="101" cy="204" rx="12" ry="7.2" />
      <ellipse cx="155" cy="204" rx="12" ry="7.2" />
      <path d="${bodyPath}" />
    `;
    mainContent = `
      ${groundShadow}
      <g class="hibi-body-grooving">
        ${headbandBack}
        ${renderBaseFeet(204)}
        ${renderMochiShell(clipId)}
        ${renderEarBlush(0)}
        ${earCups}
        ${renderCheeks(159, 0.5)}
        ${renderStandardEyes(144)}
        ${renderMouth("smile", 152)}
        ${renderStubbyArms("rest")}
      </g>
      ${notes}
    `;
  } else if (pose === "live") {
    // Penlight glowstick in right hand + twinkling star eyes + micro LIVE pill at top-right
    const penlight = `
      <g class="hibi-acc-penlight">
        <circle cx="204" cy="126" r="15" fill="${HIBI_COLORS.liveSoft}" opacity="0.65" />
        <rect x="194" y="122" width="12" height="32" rx="6" transform="rotate(18 200 138)" fill="${HIBI_COLORS.live}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.5" />
        <rect x="189" y="152" width="10" height="16" rx="4" transform="rotate(18 194 160)" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.2" />
        ${renderSparkle(216, 110, 6.5, HIBI_COLORS.mediaSoft)}
      </g>
    `;
    // Micro LIVE pill with red dot + crisp geometric L-I-V-E strokes
    const liveBadge = `
      <g class="hibi-acc-float">
        <rect x="166" y="42" width="56" height="24" rx="12" fill="${HIBI_COLORS.live}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.8" />
        <circle cx="177" cy="54" r="3.6" fill="#FFFFFF" />
        <g stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none">
          <path d="M 184 49.5 L 184 58.5 L 188.5 58.5" />
          <path d="M 192.5 49.5 L 192.5 58.5" />
          <path d="M 196.5 49.5 L 199.5 58.5 L 202.5 49.5" />
          <path d="M 211 49.5 L 206.5 49.5 L 206.5 58.5 L 211 58.5 M 206.5 54 L 210 54" />
        </g>
      </g>
    `;
    stickerBehind = `
      <ellipse cx="101" cy="204" rx="12" ry="7.2" />
      <ellipse cx="155" cy="204" rx="12" ry="7.2" />
      <path d="${bodyPath}" />
      <rect x="194" y="122" width="12" height="32" rx="6" transform="rotate(18 200 138)" />
      <rect x="189" y="152" width="10" height="16" rx="4" transform="rotate(18 194 160)" />
      <rect x="166" y="42" width="56" height="24" rx="12" />
    `;
    mainContent = `
      ${groundShadow}
      <g class="hibi-body-breathe">
        ${renderBaseFeet(204)}
        ${renderMochiShell(clipId)}
        ${renderEarBlush(0)}
        ${renderCheeks(159, 0.58)}
        ${renderLiveStarEyes(144)}
        ${renderMouth("open", 152)}
        <path d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.5" stroke-linecap="round" />
        ${penlight}
        <ellipse cx="186" cy="166" rx="9" ry="7.5" fill="${HIBI_COLORS.mochiCream}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.5" />
      </g>
      ${liveBadge}
    `;
  } else if (pose === "water") {
    // Hugging a cute Ramune soda cup cleanly tucked on tummy below mouth (y=163..205) so eyes/mouth remain 100% unobstructed
    const ramuneCup = `
      <g class="hibi-acc-cup">
        <!-- Striped straw -->
        <path d="M 142 164 L 151 140 L 160 137" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round" />
        <path d="M 142 164 L 151 140 L 160 137" fill="none" stroke="#FFFFFF" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round" />
        <path d="M 146 154 L 149 147" fill="none" stroke="${HIBI_COLORS.water}" stroke-width="4.2" />
        <!-- Cup rim & tapered body -->
        <path d="M 103 163 L 153 163 L 146 206 Q 128 210 110 206 Z" fill="${HIBI_COLORS.waterSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.8" stroke-linejoin="round" />
        <path d="M 107 177 Q 128 171 149 177 L 145 204 Q 128 208 111 204 Z" fill="${HIBI_COLORS.water}" />
        <rect x="100" y="160" width="56" height="8" rx="4" fill="#FFFFFF" stroke="${HIBI_COLORS.plumInk}" stroke-width="4.2" />
        <circle cx="120" cy="189" r="3" fill="#FFFFFF" opacity="0.8" />
        <circle cx="136" cy="195" r="2.2" fill="#FFFFFF" opacity="0.8" />
      </g>
    `;
    const droplets = `
      <g class="hibi-acc-float">
        <path d="M 52 106 C 52 106 43 118 43 124 A 9 9 0 0 0 61 124 C 61 118 52 106 52 106 Z" fill="${HIBI_COLORS.water}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.6" stroke-linejoin="round" />
        <circle cx="49" cy="122" r="2" fill="#FFFFFF" />
        <path d="M 204 94 C 204 94 197 104 197 109 A 7 7 0 0 0 211 109 C 211 104 204 94 204 94 Z" fill="${HIBI_COLORS.waterSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" stroke-linejoin="round" />
      </g>
    `;
    stickerBehind = `
      <ellipse cx="94" cy="204" rx="12" ry="7.2" />
      <ellipse cx="162" cy="204" rx="12" ry="7.2" />
      <path d="${bodyPath}" />
      <path d="M 52 106 C 52 106 43 118 43 124 A 9 9 0 0 0 61 124 C 61 118 52 106 52 106 Z" />
      <path d="M 204 94 C 204 94 197 104 197 109 A 7 7 0 0 0 211 109 C 211 104 204 94 204 94 Z" />
    `;
    mainContent = `
      ${groundShadow}
      <g class="hibi-body-breathe">
        <ellipse cx="94" cy="204" rx="12" ry="7.2" fill="${HIBI_COLORS.mochiShadowWarm}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.5" />
        <ellipse cx="162" cy="204" rx="12" ry="7.2" fill="${HIBI_COLORS.mochiShadowWarm}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.5" />
        ${renderMochiShell(clipId)}
        ${renderEarBlush(0)}
        ${renderCheeks(153, 0.5)}
        ${renderStandardEyes(140)}
        ${renderMouth("smile", 148)}
        ${ramuneCup}
        ${renderStubbyArms("hug")}
      </g>
      ${droplets}
    `;
  } else if (pose === "sleep") {
    const blanket = `
      <path d="M 56 164 Q 128 176 200 164 C 202 188 182 208 128 208 C 74 208 54 188 56 164 Z" fill="${HIBI_COLORS.translateSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="5.5" stroke-linejoin="round" />
      <path d="M 58 164 Q 128 176 198 164 L 198 174 Q 128 186 58 174 Z" fill="#FFFFFF" opacity="0.72" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.8" stroke-linejoin="round" />
      <circle cx="98" cy="190" r="4" fill="${HIBI_COLORS.translate}" opacity="0.4" />
      <circle cx="158" cy="190" r="4" fill="${HIBI_COLORS.translate}" opacity="0.4" />
    `;
    const sleepBubbleAndZzz = `
      <circle cx="143" cy="153" r="9.5" fill="${HIBI_COLORS.waterSoft}" fill-opacity="0.75" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.6" />
      <circle cx="140" cy="150" r="2.2" fill="#FFFFFF" />
      <g class="hibi-acc-zzz" stroke="${HIBI_COLORS.translate}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M 178 72 L 190 72 L 178 86 L 190 86" />
        <path d="M 197 56 L 207 56 L 197 67 L 207 67" stroke-width="3.1" />
      </g>
    `;
    stickerBehind = `
      <path d="${bodyPath}" />
      <path d="M 56 164 Q 128 176 200 164 C 202 188 182 208 128 208 C 74 208 54 188 56 164 Z" />
      <path d="M 178 72 L 190 72 L 178 86 L 190 86" fill="none" stroke-width="14" />
      <path d="M 197 56 L 207 56 L 197 67 L 207 67" fill="none" stroke-width="14" />
    `;
    mainContent = `
      ${groundShadow}
      <g class="hibi-body-sleep">
        ${renderMochiShell(clipId)}
        ${renderEarBlush(0)}
        ${renderCheeks(158, 0.56)}
        ${renderSleepClosedEyes(145)}
        ${renderMouth("sleep", 152)}
        ${blanket}
        ${sleepBubbleAndZzz}
      </g>
    `;
  } else if (pose === "confused") {
    // Manga sweat drop + tilted head + crisp vector lavender question mark '?'
    const sweatAndQuestion = `
      <path d="M 183 118 C 183 118 176 128 176 133 A 7 7 0 0 0 190 133 C 190 128 183 118 183 118 Z" fill="${HIBI_COLORS.water}" stroke="${HIBI_COLORS.plumInk}" stroke-width="3.2" />
      <circle cx="181" cy="132" r="1.8" fill="#FFFFFF" />
      <g class="hibi-acc-float">
        <path d="M 184 62 C 184 52 200 50 202 59 C 204 66 193 69 193 76" fill="none" stroke="${HIBI_COLORS.plumInk}" stroke-width="8.5" stroke-linecap="round" />
        <path d="M 184 62 C 184 52 200 50 202 59 C 204 66 193 69 193 76" fill="none" stroke="${HIBI_COLORS.translate}" stroke-width="4.4" stroke-linecap="round" />
        <circle cx="193" cy="87" r="3.4" fill="${HIBI_COLORS.translate}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2.6" />
      </g>
    `;
    stickerBehind = `
      <g ${bodyTransform}>
        <ellipse cx="101" cy="204" rx="12" ry="7.2" />
        <ellipse cx="155" cy="204" rx="12" ry="7.2" />
        <path d="${bodyPath}" />
        <path d="M 184 62 C 184 52 200 50 202 59 C 204 66 193 69 193 76" fill="none" stroke-width="18" />
        <circle cx="193" cy="87" r="5" />
      </g>
    `;
    mainContent = `
      ${groundShadow}
      <g class="hibi-body-tilt" ${bodyTransform}>
        ${renderBaseFeet(204)}
        ${renderMochiShell(clipId)}
        ${renderEarBlush(0)}
        ${renderCheeks(158, 0.45)}
        ${renderStandardEyes(144, 1.5, -1)}
        <!-- subtle tilted eyebrows -->
        <path d="M 91 129 L 105 132" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" stroke-linecap="round" />
        <path d="M 151 132 L 165 129" stroke="${HIBI_COLORS.plumInk}" stroke-width="3" stroke-linecap="round" />
        ${renderMouth("wavy", 153)}
        ${renderStubbyArms("rest")}
        ${sweatAndQuestion}
      </g>
    `;
  } else if (pose === "celebrate") {
    const confetti = `
      <g class="hibi-acc-confetti">
        <circle cx="48" cy="70" r="5" fill="${HIBI_COLORS.live}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2" />
        <circle cx="208" cy="76" r="4.5" fill="${HIBI_COLORS.water}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2" />
        <rect x="64" y="45" width="9" height="9" rx="2.5" transform="rotate(20 68 49)" fill="${HIBI_COLORS.mediaSoft}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2" />
        <rect x="182" y="46" width="9" height="9" rx="2.5" transform="rotate(-18 186 50)" fill="${HIBI_COLORS.matcha}" stroke="${HIBI_COLORS.plumInk}" stroke-width="2" />
        ${renderSparkle(128, 39, 8.5, HIBI_COLORS.translateSoft)}
        ${renderStar(210, 126, 8, HIBI_COLORS.liveSoft)}
        ${renderStar(44, 134, 7, HIBI_COLORS.mediaSoft)}
      </g>
    `;
    const raisedArms = `
      <path d="M 68 134 C 46 116 42 93 56 89 C 66 86 76 101 75 119" />
      <path d="M 188 134 C 210 116 214 93 200 89 C 190 86 180 101 181 119" />
    `;
    stickerBehind = `
      <g ${bodyTransform}>
        <ellipse cx="101" cy="204" rx="12" ry="7.2" />
        <ellipse cx="155" cy="204" rx="12" ry="7.2" />
        ${raisedArms}
        <path d="${bodyPath}" />
      </g>
    `;
    mainContent = `
      ${groundShadow}
      <g class="hibi-body-jump" ${bodyTransform}>
        ${renderBaseFeet(204)}
        ${renderStubbyArms("celebrate")}
        ${renderMochiShell(clipId)}
        ${renderEarBlush(0)}
        ${renderCheeks(157, 0.65)}
        ${renderHappyArcEyes(143)}
        ${renderMouth("open", 151)}
      </g>
      ${confetti}
    `;
  }

  const stickerLayer = sticker
    ? `<g fill="#FFFFFF" stroke="#FFFFFF" stroke-width="20" stroke-linecap="round" stroke-linejoin="round" filter="url(#${shadowId})">${stickerBehind}</g>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="none">
  <defs>
    <clipPath id="${clipId}">
      <path d="${bodyPath}" />
    </clipPath>
    <filter id="${shadowId}" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="5" stdDeviation="4.5" flood-color="#2A2338" flood-opacity="0.22" />
    </filter>
  </defs>
  ${stickerLayer}
  ${mainContent}
</svg>`;
}
