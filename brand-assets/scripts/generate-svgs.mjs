import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MASCOT_POSES, buildMascotSvg } from "./svg-mascot.mjs";
import {
  MODULE_ICON_NAMES,
  buildAppIconSvg,
  buildLogoSvg,
  buildModuleIconSvg,
  buildTrayIconSvg,
} from "./svg-icons.mjs";
import {
  EMPTY_STATE_SCENES,
  ONBOARDING_SCENES,
  STAMP_NAMES,
  buildEmptyStateSvg,
  buildGithubBannerSvg,
  buildOnboardingSvg,
  buildStampSvg,
} from "./svg-scenes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SVG_ROOT = path.resolve(__dirname, "../svg");

function writeSvg(relPath, content) {
  const full = path.join(SVG_ROOT, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${content.trim()}\n`, "utf8");
}

let count = 0;

// 1. 10 Mascot poses (clean + die-cut sticker)
for (const pose of MASCOT_POSES) {
  writeSvg(`mascot/hibi-${pose}.svg`, buildMascotSvg(pose, { sticker: false }));
  writeSvg(`mascot/hibi-${pose}-sticker.svg`, buildMascotSvg(pose, { sticker: true }));
  count += 2;
}

// 2. App icons (light & dark)
writeSvg("icons/app/hibi-icon.svg", buildAppIconSvg("light"));
writeSvg("icons/app/hibi-icon-dark.svg", buildAppIconSvg("dark"));
count += 2;

// 3. System Tray icons (5 variants tuned for 16x16 & 32x32)
for (const trayVar of ["light", "dark", "live", "water", "translate"]) {
  writeSvg(`icons/tray/tray-${trayVar}.svg`, buildTrayIconSvg(trayVar));
  count += 1;
}

// 4. 10 Module icons (Duotone Kawaii Rounded)
for (const modName of MODULE_ICON_NAMES) {
  writeSvg(`icons/modules/${modName}.svg`, buildModuleIconSvg(modName));
  count += 1;
}

// 5. Wordmark & logos
for (const logoVar of [
  "horizontal-light",
  "horizontal-dark",
  "vertical-light",
  "vertical-dark",
  "readme-badge",
]) {
  writeSvg(`logo/hibi-${logoVar === "readme-badge" ? "readme-badge" : `logo-${logoVar}`}.svg`, buildLogoSvg(logoVar));
  count += 1;
}

// 6. 4 Onboarding illustrations
for (const scene of ONBOARDING_SCENES) {
  writeSvg(`illustrations/onboarding/${scene}.svg`, buildOnboardingSvg(scene));
  count += 1;
}

// 7. 3 Empty state illustrations
for (const empty of EMPTY_STATE_SCENES) {
  writeSvg(`illustrations/empty/${empty}.svg`, buildEmptyStateSvg(empty));
  count += 1;
}

// 8. 6 Hanko / Die-cut Stamps
for (const stamp of STAMP_NAMES) {
  writeSvg(`stamps/${stamp}.svg`, buildStampSvg(stamp));
  count += 1;
}

// 9. GitHub README Banner
writeSvg("illustrations/banner-github.svg", buildGithubBannerSvg());
count += 1;

console.log(`Generated ${count} Hibi Kawaii Pop SVGs in ${SVG_ROOT}`);
