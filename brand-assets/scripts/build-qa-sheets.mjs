import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import { HIBI_COLORS, MASCOT_POSES } from "./svg-mascot.mjs";
import { MODULE_ICON_NAMES } from "./svg-icons.mjs";
import { EMPTY_STATE_SCENES, ONBOARDING_SCENES, STAMP_NAMES } from "./svg-scenes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SVG_DIR = path.join(ROOT, "svg");
const EXPORT_DIR = path.join(ROOT, "export");
const QA_DIR = path.join(ROOT, "qa");

const FONT_OPTS = {
  loadSystemFonts: true,
  fontDirs: ["C:\\Windows\\Fonts"],
  defaultFontFamily: "Yu Gothic",
};

function renderSvg(svgPath, width) {
  const txt = fs.readFileSync(svgPath, "utf8");
  const r = new Resvg(txt, { fitTo: { mode: "width", value: width }, font: FONT_OPTS });
  return Buffer.from(r.render().asPng());
}

function escapeXml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function makeTextBannerSvg(width, height, text, bg, fg, sub = "") {
  const safeText = escapeXml(text);
  const safeSub = escapeXml(sub);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" fill="${bg}" rx="10" />
    <text x="16" y="26" font-family="'Segoe UI', 'Yu Gothic', sans-serif" font-size="16" font-weight="800" fill="${fg}">${safeText}</text>
    ${safeSub ? `<text x="16" y="44" font-family="'Segoe UI', sans-serif" font-size="12" fill="${fg}" opacity="0.72">${safeSub}</text>` : ""}
  </svg>`;
  return Buffer.from(new Resvg(svg, { font: FONT_OPTS }).render().asPng());
}

async function buildMascotGrid({ sticker, bgHex, fgHex, title, outName }) {
  const cols = 5;
  const cellW = 240;
  const cellH = 276;
  const headerH = 64;
  const width = cols * cellW + 40;
  const height = headerH + 2 * cellH + 30;

  const bgBuf = await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: bgHex,
    },
  })
    .png()
    .toBuffer();

  const composites = [];
  composites.push({
    input: makeTextBannerSvg(width - 40, 50, title, bgHex, fgHex, "Canonical Mochi Silhouette • Eyes @ 57% height • Dual Catchlights"),
    top: 12,
    left: 20,
  });

  for (let i = 0; i < MASCOT_POSES.length; i++) {
    const pose = MASCOT_POSES[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = 20 + col * cellW;
    const y = headerH + row * cellH;

    const suffix = sticker ? "-sticker" : "";
    const pngBuf = fs.readFileSync(path.join(EXPORT_DIR, "mascot", `hibi-${pose}${suffix}-256.png`));
    const thumb = await sharp(pngBuf).resize(200, 200).png().toBuffer();

    // Subtle card frame
    const cardSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cellW - 12}" height="${cellH - 12}">
      <rect x="1" y="1" width="${cellW - 14}" height="${cellH - 14}" rx="18" fill="${sticker ? "#1B1926" : "#FFFFFF"}" stroke="${HIBI_COLORS.translate}" stroke-opacity="0.3" stroke-width="2" />
      <text x="${(cellW - 12) / 2}" y="${cellH - 30}" text-anchor="middle" font-family="'Segoe UI', sans-serif" font-size="14" font-weight="800" fill="${fgHex}">${pose.toUpperCase()}</text>
    </svg>`;
    const cardBuf = Buffer.from(new Resvg(cardSvg, { font: FONT_OPTS }).render().asPng());

    composites.push({ input: cardBuf, top: y + 6, left: x + 6 });
    composites.push({ input: thumb, top: y + 14, left: x + 20 });
  }

  await sharp(bgBuf).composite(composites).png().toFile(path.join(QA_DIR, outName));
}

async function buildIconsAndTraySheet() {
  const width = 1280;
  const height = 980;
  const base = await sharp({
    create: { width, height, channels: 4, background: "#F5F2FB" },
  })
    .png()
    .toBuffer();

  const composites = [];

  // Header
  composites.push({
    input: makeTextBannerSvg(1240, 52, "QA 03 — App Icons (Light/Dark), System Tray 16px & 8x Nearest, 10 Module Icons, Logos", "#1B1926", "#FFFDF7"),
    top: 16,
    left: 20,
  });

  // App icons row (256, 64, 32 Light + Dark)
  const darkBandSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="310"><rect width="600" height="310" rx="22" fill="#12111A" /><text x="20" y="30" font-family="'Segoe UI', sans-serif" font-size="14" font-weight="800" fill="#FFFDF7">App Icon (Dark Variant + Contrast)</text></svg>`;
  const lightBandSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="310"><rect width="600" height="310" rx="22" fill="#FFF9F5" stroke="#DDD6FE" stroke-width="2" /><text x="20" y="30" font-family="'Segoe UI', sans-serif" font-size="14" font-weight="800" fill="#2A2338">App Icon (Light Variant — 256 / 64 / 32px)</text></svg>`;
  composites.push({ input: Buffer.from(new Resvg(lightBandSvg, { font: FONT_OPTS }).render().asPng()), top: 82, left: 20 });
  composites.push({ input: Buffer.from(new Resvg(darkBandSvg, { font: FONT_OPTS }).render().asPng()), top: 82, left: 660 });

  for (const [idx, sz] of [256, 64, 32].entries()) {
    const xOff = idx === 0 ? 40 : idx === 1 ? 330 : 420;
    const yOff = 128 + (256 - sz) / 2;
    composites.push({ input: fs.readFileSync(path.join(EXPORT_DIR, "app-icon/png", `hibi-${sz}.png`)), top: Math.round(yOff), left: xOff });
    composites.push({ input: fs.readFileSync(path.join(EXPORT_DIR, "app-icon/png", `hibi-dark-${sz}.png`)), top: Math.round(yOff), left: 640 + xOff });
  }

  // Tray section: real 16x16 on dark/light taskbar + 8x nearest-neighbor zoom (128x128)
  const trayPanelSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="240">
    <rect width="1240" height="240" rx="22" fill="#161421" />
    <rect x="20" y="42" width="250" height="36" rx="10" fill="#0D1017" stroke="#334155" />
    <text x="32" y="65" font-family="'Segoe UI', sans-serif" font-size="12" fill="#94A3B8">Win Dark 16px:</text>
    <rect x="290" y="42" width="220" height="36" rx="10" fill="#EEF2F8" stroke="#CBD5E1" />
    <text x="302" y="65" font-family="'Segoe UI', sans-serif" font-size="12" fill="#334155">Win Light 16px:</text>
    <text x="20" y="26" font-family="'Segoe UI', sans-serif" font-size="14" font-weight="800" fill="#FFFDF7">System Tray (Real 16x16px + 8x Nearest-Neighbor Inspection)</text>
  </svg>`;
  composites.push({ input: Buffer.from(new Resvg(trayPanelSvg, { font: FONT_OPTS }).render().asPng()), top: 410, left: 20 });

  const trayVars = ["light", "dark", "live", "water", "translate"];
  for (let i = 0; i < trayVars.length; i++) {
    const tv = trayVars[i];
    const p16 = fs.readFileSync(path.join(EXPORT_DIR, "tray", `tray-${tv}-16.png`));
    // Real 16x16 on simulated taskbars
    if (tv !== "dark") {
      composites.push({ input: p16, top: 462, left: 150 + i * 24 });
    } else {
      composites.push({ input: p16, top: 462, left: 425 });
    }
    // 8x nearest-neighbor zoom (128x128)
    const zoomed = await sharp(p16).resize(128, 128, { kernel: "nearest" }).png().toBuffer();
    if (tv === "dark") {
      const whitePlate = Buffer.from(
        new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"><rect width="144" height="144" rx="16" fill="#FFF9F5"/></svg>', { font: FONT_OPTS })
          .render()
          .asPng()
      );
      composites.push({ input: whitePlate, top: 498, left: 40 + i * 235 });
    }
    composites.push({ input: zoomed, top: 506, left: 48 + i * 235 });
  }

  // 10 Module Icons + Logos row
  const modBoxSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="290"><rect width="1240" height="290" rx="22" fill="#FFFFFF" stroke="#DDD6FE" stroke-width="2" /><text x="20" y="30" font-family="'Segoe UI', sans-serif" font-size="14" font-weight="800" fill="#2A2338">10 Duotone Kawaii Module Icons + Wordmarks</text></svg>`;
  composites.push({ input: Buffer.from(new Resvg(modBoxSvg, { font: FONT_OPTS }).render().asPng()), top: 668, left: 20 });

  for (let i = 0; i < MODULE_ICON_NAMES.length; i++) {
    const name = MODULE_ICON_NAMES[i];
    const buf = renderSvg(path.join(SVG_DIR, "icons/modules", `${name}.svg`), 64);
    composites.push({ input: buf, top: 722, left: 44 + i * 118 });
  }

  const hLight = renderSvg(path.join(SVG_DIR, "logo/hibi-logo-horizontal-light.svg"), 260);
  const badge = renderSvg(path.join(SVG_DIR, "logo/hibi-readme-badge.svg"), 240);
  const vLight = renderSvg(path.join(SVG_DIR, "logo/hibi-logo-vertical-light.svg"), 118);
  composites.push({ input: hLight, top: 830, left: 48 });
  composites.push({ input: badge, top: 838, left: 360 });
  composites.push({ input: vLight, top: 816, left: 660 });

  await sharp(base).composite(composites).png().toFile(path.join(QA_DIR, "qa-icons-and-tray.png"));
}

async function buildScenesAndStampsSheet() {
  const width = 1320;
  const height = 1320;
  const base = await sharp({
    create: { width, height, channels: 4, background: "#FFF9F5" },
  })
    .png()
    .toBuffer();

  const composites = [];
  composites.push({
    input: makeTextBannerSvg(1280, 50, "QA 04 — Onboarding (4), Empty States (3), Hanko Stamps (6), GitHub Banner", "#1B1926", "#FFFDF7"),
    top: 14,
    left: 20,
  });

  // 4 Onboarding scenes across top row
  for (let i = 0; i < ONBOARDING_SCENES.length; i++) {
    const buf = renderSvg(path.join(SVG_DIR, "illustrations/onboarding", `${ONBOARDING_SCENES[i]}.svg`), 308);
    composites.push({ input: buf, top: 78, left: 20 + i * 322 });
  }

  // 3 Empty states across second row
  for (let i = 0; i < EMPTY_STATE_SCENES.length; i++) {
    const buf = renderSvg(path.join(SVG_DIR, "illustrations/empty", `${EMPTY_STATE_SCENES[i]}.svg`), 308);
    composites.push({ input: buf, top: 300, left: 20 + i * 330 });
  }

  // 6 Hanko stamps row
  for (let i = 0; i < STAMP_NAMES.length; i++) {
    const buf = renderSvg(path.join(SVG_DIR, "stamps", `${STAMP_NAMES[i]}.svg`), 196);
    composites.push({ input: buf, top: 552, left: 26 + i * 214 });
  }

  // GitHub Banner at bottom
  const banner = await sharp(path.join(EXPORT_DIR, "banners/github-banner.png")).resize(1240, 407).png().toBuffer();
  composites.push({ input: banner, top: 790, left: 40 });

  await sharp(base).composite(composites).png().toFile(path.join(QA_DIR, "qa-scenes-and-stamps.png"));
}

async function buildAnimatedStrip() {
  const poses = ["idle", "peek", "water", "media"];
  const width = 1100;
  const height = 340;
  const base = await sharp({
    create: { width, height, channels: 4, background: "#1B1926" },
  })
    .png()
    .toBuffer();

  const composites = [];
  composites.push({
    input: makeTextBannerSvg(1060, 48, "HyperFrames Transparent Animated GIF Audit (Frame 0 + Mid-Loop)", "#12111A", "#FFFDF7"),
    top: 14,
    left: 20,
  });

  for (let i = 0; i < poses.length; i++) {
    const gifPath = path.join(EXPORT_DIR, "animated", `hibi-${poses[i]}.gif`);
    if (!fs.existsSync(gifPath)) continue;
    const frame0 = await sharp(gifPath, { page: 0 }).resize(220, 220).png().toBuffer();
    const frameMid = await sharp(gifPath, { page: 18 }).resize(220, 220).png().toBuffer();
    composites.push({ input: frame0, top: 84, left: 24 + i * 265 });
    composites.push({ input: await sharp(frameMid).resize(110, 110).png().toBuffer(), top: 200, left: 145 + i * 265 });
  }

  await sharp(base).composite(composites).png().toFile(path.join(QA_DIR, "qa-animated-strip.png"));
}

async function main() {
  fs.mkdirSync(QA_DIR, { recursive: true });
  await buildMascotGrid({
    sticker: false,
    bgHex: HIBI_COLORS.lightCanvas,
    fgHex: HIBI_COLORS.plumInk,
    title: "QA 01 — Chibi Hibi (10 Poses Light Mode)",
    outName: "qa-mascot-light.png",
  });
  await buildMascotGrid({
    sticker: true,
    bgHex: HIBI_COLORS.darkCanvas,
    fgHex: "#FFFDF7",
    title: "QA 02 — Chibi Hibi Die-Cut Stickers (10 Poses Dark #12111A)",
    outName: "qa-mascot-dark.png",
  });
  await buildIconsAndTraySheet();
  await buildScenesAndStampsSheet();
  await buildAnimatedStrip();
  console.log("Generated QA contact sheets in", QA_DIR);
}

await main();
