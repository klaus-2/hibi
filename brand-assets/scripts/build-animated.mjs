import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { buildMascotSvg } from "./svg-mascot.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const HF_DIR = path.join(ROOT, "hyperframes");
const EXPORT_ANIM_DIR = path.join(ROOT, "export", "animated");
const PLUGIN_CLI = "C:\\Users\\Administrator\\.agents\\skills\\hyperframes\\scripts\\plugin-cli.mjs";
const CLI_VERSION = "0.9.91";

const TARGET_POSES = ["idle", "peek", "water", "media"];

function writeHyperFramesComposition() {
  const svgs = {};
  for (const pose of TARGET_POSES) {
    // Prepare clean SVGs keyed by pose+sticker; stamp id="hibi-svg" on root svg
    for (const sticker of [true, false]) {
      const key = `${pose}_${sticker ? "sticker" : "plain"}`;
      const raw = buildMascotSvg(pose, { sticker, idPrefix: `hf-${key}` });
      svgs[key] = raw.replace("<svg ", '<svg id="hibi-svg" ');
    }
  }

  const variablesSchema = JSON.stringify([
    {
      id: "pose",
      type: "enum",
      label: "Pose",
      default: "idle",
      options: [
        { value: "idle", label: "Idle" },
        { value: "peek", label: "Peek" },
        { value: "water", label: "Water" },
        { value: "media", label: "Media" },
      ],
    },
    {
      id: "sticker",
      type: "boolean",
      label: "Die-Cut Sticker",
      default: true,
    },
  ]);

  const html = `<!doctype html>
<html
  lang="en"
  data-resolution="square"
  data-composition-variables='${variablesSchema}'
>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=256, height=256" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      * {
        margin: 0;
        padding: 0;
        box-sizing: border-box;
      }
      html,
      body {
        margin: 0;
        width: 256px;
        height: 256px;
        overflow: hidden;
        background: transparent;
      }
      #root {
        position: relative;
        width: 256px;
        height: 256px;
        background: transparent;
      }
      #mascot-stage {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      #hibi-svg {
        width: 256px;
        height: 256px;
        display: block;
      }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-composition-id="main"
      data-start="0"
      data-duration="2.4"
      data-fps="15"
      data-width="256"
      data-height="256"
    >
      <div id="mascot-stage" class="clip" data-start="0" data-duration="2.4" data-track-index="0"></div>
    </div>
    <script>
      const MASCOT_SVGS = ${JSON.stringify(svgs)};
      const vars =
        window.__hyperframes && typeof window.__hyperframes.getVariables === "function"
          ? window.__hyperframes.getVariables()
          : { pose: "idle", sticker: true };
      const pose = MASCOT_SVGS[vars.pose + "_" + (vars.sticker === false ? "plain" : "sticker")]
        ? vars.pose
        : "idle";
      const key = pose + "_" + (vars.sticker === false ? "plain" : "sticker");

      const stage = document.getElementById("mascot-stage");
      stage.innerHTML = MASCOT_SVGS[key];

      const tl = gsap.timeline({ paused: true });

      const blinkOriginY = pose === "peek" ? 148 : pose === "water" ? 140 : 144;
      const bodyEl =
        pose === "peek"
          ? ".hibi-body-peek"
          : pose === "media"
            ? ".hibi-body-grooving"
            : ".hibi-body-breathe";

      if (pose === "media") {
        tl.fromTo(
          bodyEl,
          { rotation: -2.2, y: 0, scaleX: 1.01, scaleY: 0.99, svgOrigin: "128 204" },
          { rotation: 0, y: -5, scaleX: 0.985, scaleY: 1.02, duration: 0.6, ease: "sine.inOut", svgOrigin: "128 204" },
          0
        )
          .to(bodyEl, { rotation: 2.2, y: 0, scaleX: 1.01, scaleY: 0.99, duration: 0.6, ease: "sine.inOut" }, 0.6)
          .to(bodyEl, { rotation: 0, y: -4, scaleX: 0.985, scaleY: 1.02, duration: 0.6, ease: "sine.inOut" }, 1.2)
          .to(bodyEl, { rotation: -2.2, y: 0, scaleX: 1.01, scaleY: 0.99, duration: 0.6, ease: "sine.inOut" }, 1.8);

        tl.fromTo(
          ".hibi-acc-notes",
          { y: 2, rotation: -3, svgOrigin: "128 65" },
          { y: -6, rotation: 3, duration: 1.2, ease: "sine.inOut", svgOrigin: "128 65" },
          0
        ).to(".hibi-acc-notes", { y: 2, rotation: -3, duration: 1.2, ease: "sine.inOut" }, 1.2);
      } else if (pose === "peek") {
        tl.fromTo(
          bodyEl,
          { y: 2, scaleX: 1.015, scaleY: 0.985, svgOrigin: "128 188" },
          { y: -5, scaleX: 0.985, scaleY: 1.02, duration: 1.2, ease: "sine.inOut", svgOrigin: "128 188" },
          0
        ).to(bodyEl, { y: 2, scaleX: 1.015, scaleY: 0.985, duration: 1.2, ease: "sine.inOut" }, 1.2);
      } else {
        tl.fromTo(
          bodyEl,
          { scaleX: 1, scaleY: 1, y: 0, svgOrigin: "128 204" },
          { scaleX: 1.03, scaleY: 0.965, y: 1.5, duration: 1.2, ease: "sine.inOut", svgOrigin: "128 204" },
          0
        ).to(bodyEl, { scaleX: 1, scaleY: 1, y: 0, duration: 1.2, ease: "sine.inOut" }, 1.2);
      }

      if (pose === "water") {
        tl.fromTo(
          ".hibi-acc-cup",
          { rotation: -2, svgOrigin: "128 186" },
          { rotation: 2.5, duration: 1.2, ease: "sine.inOut", svgOrigin: "128 186" },
          0
        ).to(".hibi-acc-cup", { rotation: -2, duration: 1.2, ease: "sine.inOut" }, 1.2);
      }

      if (document.querySelector(".hibi-acc-float")) {
        tl.fromTo(
          ".hibi-acc-float",
          { y: 0 },
          { y: -5, duration: 1.2, ease: "sine.inOut" },
          0
        ).to(".hibi-acc-float", { y: 0, duration: 1.2, ease: "sine.inOut" }, 1.2);
      }

      // Natural double blink inside loop (0.65s and 0.92s)
      const eyeOrigin = "128 " + blinkOriginY;
      tl.fromTo(".hibi-eyes", { scaleY: 1, svgOrigin: eyeOrigin }, { scaleY: 0.1, duration: 0.08, ease: "power2.in", svgOrigin: eyeOrigin }, 0.65)
        .to(".hibi-eyes", { scaleY: 1, duration: 0.09, ease: "power2.out" }, 0.73)
        .to(".hibi-eyes", { scaleY: 0.1, duration: 0.07, ease: "power2.in" }, 0.92)
        .to(".hibi-eyes", { scaleY: 1, duration: 0.09, ease: "power2.out" }, 0.99);

      window.__timelines["main"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
`;

  fs.writeFileSync(path.join(HF_DIR, "index.html"), html, "utf8");

  const motionSpec = {
    duration: 2.4,
    assertions: [
      { kind: "staysInFrame", selector: "#hibi-svg" },
      { kind: "keepsMoving", withinSelector: "#mascot-stage" },
    ],
  };
  fs.writeFileSync(path.join(HF_DIR, "index.motion.json"), `${JSON.stringify(motionSpec, null, 2)}\n`, "utf8");
}

function runHf(args) {
  const res = spawnSync(
    process.execPath,
    [PLUGIN_CLI, "--cli-version", CLI_VERSION, ...args],
    {
      cwd: HF_DIR,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  if (res.status !== 0) {
    throw new Error(`HyperFrames command failed (${args.join(" ")}):\n${res.stdout}\n${res.stderr}`);
  }
  return res.stdout;
}

async function hasTransparentCorner(imagePath) {
  const { data, info } = await sharp(imagePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // Check top-left (0,0) alpha channel across image buffer
  const alpha = data[3];
  return { width: info.width, height: info.height, topLeftAlpha: alpha };
}

async function main() {
  fs.mkdirSync(EXPORT_ANIM_DIR, { recursive: true });
  writeHyperFramesComposition();
  console.log("Wrote HyperFrames composition + motion spec in", HF_DIR);

  // 1. Validate with HyperFrames check --json --no-contrast
  const checkRaw = runHf(["check", "--json", "--no-contrast"]);
  const checkJson = JSON.parse(checkRaw);
  if (!checkJson.ok || checkJson.browserSkipped) {
    throw new Error(`HyperFrames check failed: ${checkRaw}`);
  }
  console.log("HyperFrames check passed (ok=true, browserSkipped=false)");

  // 2. Capture verification snapshots at 0.2, 0.8, 1.5, 2.1
  runHf(["snapshot", "--at", "0.2,0.8,1.5,2.1"]);

  // 3. Render transparent WebM + GIF for idle, peek, water, media
  const report = [];
  for (const pose of TARGET_POSES) {
    const vars = JSON.stringify({ pose, sticker: true });
    const webmOut = path.join(EXPORT_ANIM_DIR, `hibi-${pose}.webm`);
    const gifOut = path.join(EXPORT_ANIM_DIR, `hibi-${pose}.gif`);

    runHf([
      "render",
      "--format",
      "webm",
      "--fps",
      "30",
      "--quality",
      "delivery",
      "--variables",
      vars,
      "-o",
      webmOut,
    ]);

    // Try native HyperFrames gif first
    runHf([
      "render",
      "--format",
      "gif",
      "--fps",
      "15",
      "--gif-loop",
      "0",
      "--quality",
      "delivery",
      "--variables",
      vars,
      "-o",
      gifOut,
    ]);

    const corner = await hasTransparentCorner(gifOut);
    if (corner.topLeftAlpha !== 0) {
      // Fall back to HyperFrames RGBA png-sequence + ffmpeg palettegen(reserve_transparent=1)
      const seqDir = path.join(HF_DIR, ".tmp_png_seq_" + pose);
      fs.rmSync(seqDir, { recursive: true, force: true });
      runHf([
        "render",
        "--format",
        "png-sequence",
        "--fps",
        "15",
        "--variables",
        vars,
        "-o",
        seqDir,
      ]);
      const pngs = fs
        .readdirSync(seqDir)
        .filter((f) => f.endsWith(".png"))
        .sort();
      if (pngs.length === 0) {
        throw new Error(`HyperFrames png-sequence produced 0 frames for ${pose}`);
      }
      // Build sequential pattern or concat from sorted files
      const firstName = pngs[0];
      const digits = (firstName.match(/\d+/) || ["0001"])[0].length;
      const prefix = firstName.replace(/\d+\.png$/, "");
      const pattern = path.join(seqDir, `${prefix}%0${digits}d.png`);
      const palettePath = path.join(seqDir, "palette.png");
      execFileSync("ffmpeg", [
        "-y",
        "-framerate",
        "15",
        "-i",
        pattern,
        "-vf",
        "palettegen=reserve_transparent=1:stats_mode=diff",
        palettePath,
      ]);
      execFileSync("ffmpeg", [
        "-y",
        "-framerate",
        "15",
        "-i",
        pattern,
        "-i",
        palettePath,
        "-lavfi",
        "paletteuse=alpha_threshold=128:dither=bayer:bayer_scale=5",
        "-loop",
        "0",
        gifOut,
      ]);
      fs.rmSync(seqDir, { recursive: true, force: true });
    }

    const gifCornerAfter = await hasTransparentCorner(gifOut);
    const probeJson = execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "stream=width,height", "-show_entries", "format=duration", "-of", "json", gifOut],
      { encoding: "utf8" }
    );
    report.push({
      pose,
      gifBytes: fs.statSync(gifOut).size,
      webmBytes: fs.statSync(webmOut).size,
      gifTopLeftAlpha: gifCornerAfter.topLeftAlpha,
      probe: JSON.parse(probeJson),
    });
  }

  console.log("HyperFrames animated exports summary:", JSON.stringify(report, null, 2));
}

await main();
