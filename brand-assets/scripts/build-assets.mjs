import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import { MASCOT_POSES } from "./svg-mascot.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SVG_DIR = path.join(ROOT, "svg");
const EXPORT_DIR = path.join(ROOT, "export");

const RESVG_FONT_OPTS = {
  loadSystemFonts: true,
  fontDirs: ["C:\\Windows\\Fonts"],
  defaultFontFamily: "Yu Gothic",
};

/**
 * Renders an SVG string to an exact square/sized RGBA PNG buffer via @resvg/resvg-js + sharp.
 */
export async function renderSvgToPngBuffer(svgText, width, height = width, { kernel = "lanczos3" } = {}) {
  // Render at high base resolution for crisp edges, then resize to exact target if small/large
  const resvg = new Resvg(svgText, {
    fitTo: { mode: "width", value: Math.max(width, 256) },
    font: RESVG_FONT_OPTS,
  });
  const basePng = resvg.render().asPng();
  if (width >= 256 && height === width) {
    return await sharp(basePng)
      .resize(width, height, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel })
      .png({ compressionLevel: 9 })
      .toBuffer();
  }
  return await sharp(basePng)
    .resize(width, height, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/**
 * Dedicated pixel-crisp rasterizer for 16..64px System Tray icons directly at target raster dimensions.
 */
async function renderTrayPngBuffer(svgText, size) {
  const resvg = new Resvg(svgText, {
    fitTo: { mode: "width", value: size },
    font: RESVG_FONT_OPTS,
  });
  return Buffer.from(resvg.render().asPng());
}

/**
 * Native Windows ICO encoder wrapping multiple PNG frames (Vista+ multi-res ICO format).
 */
function encodeMultiResIco(entries) {
  const count = entries.length;
  const headerSize = 6 + count * 16;
  let offset = headerSize;
  const dirBuffers = [];
  const dataBuffers = [];

  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 means 256)
    dir.writeUInt8(size >= 256 ? 0 : size, 1); // height
    dir.writeUInt8(0, 2); // color palette count
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(png.length, 8); // bytes
    dir.writeUInt32LE(offset, 12); // image offset
    dirBuffers.push(dir);
    dataBuffers.push(png);
    offset += png.length;
  }

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  return Buffer.concat([header, ...dirBuffers, ...dataBuffers]);
}

function writeOut(relPath, buffer) {
  const dest = path.join(EXPORT_DIR, relPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buffer);
}

async function main() {
  // 1. App icons: multi-res ICO + PNGs (16, 24, 32, 48, 64, 128, 256, 512, 1024)
  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const pngSizes = [16, 32, 48, 64, 128, 256, 512, 1024];

  for (const variant of ["light", "dark"]) {
    const svgName = variant === "light" ? "hibi-icon.svg" : "hibi-icon-dark.svg";
    const prefix = variant === "light" ? "hibi" : "hibi-dark";
    const svgText = fs.readFileSync(path.join(SVG_DIR, "icons/app", svgName), "utf8");

    const icoEntries = [];
    for (const sz of icoSizes) {
      const buf = await renderSvgToPngBuffer(svgText, sz);
      icoEntries.push({ size: sz, png: buf });
      if (pngSizes.includes(sz)) {
        writeOut(`app-icon/png/${prefix}-${sz}.png`, buf);
      }
    }
    for (const sz of [512, 1024]) {
      const buf = await renderSvgToPngBuffer(svgText, sz);
      writeOut(`app-icon/png/${prefix}-${sz}.png`, buf);
    }
    writeOut(`app-icon/${prefix}.ico`, encodeMultiResIco(icoEntries));
  }

  // 2. System Tray PNGs (16, 24, 32, 64)
  const traySizes = [16, 24, 32, 64];
  for (const variant of ["light", "dark", "live", "water", "translate"]) {
    const svgText = fs.readFileSync(path.join(SVG_DIR, "icons/tray", `tray-${variant}.svg`), "utf8");
    for (const sz of traySizes) {
      const buf = await renderTrayPngBuffer(svgText, sz);
      writeOut(`tray/tray-${variant}-${sz}.png`, buf);
    }
  }

  // 3. Mascot transparent PNGs (256 & 512) normal & die-cut sticker
  for (const pose of MASCOT_POSES) {
    for (const suffix of ["", "-sticker"]) {
      const svgText = fs.readFileSync(path.join(SVG_DIR, "mascot", `hibi-${pose}${suffix}.svg`), "utf8");
      for (const sz of [256, 512]) {
        const buf = await renderSvgToPngBuffer(svgText, sz);
        writeOut(`mascot/hibi-${pose}${suffix}-${sz}.png`, buf);
      }
    }
  }

  // 4. GitHub README Banner at 2x retina resolution (2560x840)
  const bannerSvg = fs.readFileSync(path.join(SVG_DIR, "illustrations/banner-github.svg"), "utf8");
  const bannerResvg = new Resvg(bannerSvg, {
    fitTo: { mode: "width", value: 2560 },
    font: RESVG_FONT_OPTS,
  });
  writeOut("banners/github-banner.png", Buffer.from(bannerResvg.render().asPng()));

  console.log("Exported Hibi ICO, PNG, Tray, Mascot, and 2x Banner assets to", EXPORT_DIR);
}

if (path.resolve(process.argv[1] || "") === path.resolve(fileURLToPath(import.meta.url))) {
  await main();
}
