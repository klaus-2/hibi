import type { BubbleDetectionMode, MangaReadingDirection } from "@/lib/ocr/mangaOverlayEngine";
import type { NormalizedBbox } from "@/lib/ocrWorkspace";

export type SampleMangaSceneId = "jp-manga-rtl" | "jrpg-dark-dialogue";

export interface SampleSceneBubbleHint {
  bbox: NormalizedBbox;
  sourceText: string;
}

export interface SampleMangaSceneSpec {
  id: SampleMangaSceneId;
  width: number;
  height: number;
  ocrLangCode: string;
  sourceLangId: number;
  readingDirection: MangaReadingDirection;
  detectionMode: BubbleDetectionMode;
  bubbleHints: SampleSceneBubbleHint[];
}

export const SAMPLE_MANGA_SCENES: Readonly<Record<SampleMangaSceneId, SampleMangaSceneSpec>> = {
  "jp-manga-rtl": {
    id: "jp-manga-rtl",
    width: 840,
    height: 1120,
    ocrLangCode: "jpn",
    sourceLangId: 22,
    readingDirection: "rtl-manga",
    detectionMode: "light-bubbles",
    bubbleHints: [
      {
        bbox: { x: 0.66, y: 0.06, w: 0.24, h: 0.30 },
        sourceText: "待ってくれ！まだ終わっていないぞ！",
      },
      {
        bbox: { x: 0.11, y: 0.10, w: 0.25, h: 0.27 },
        sourceText: "静かにしろ。足音が近づいている…",
      },
      {
        bbox: { x: 0.61, y: 0.53, w: 0.28, h: 0.31 },
        sourceText: "この扉の先に、本当の答えがあるはずだ。",
      },
      {
        bbox: { x: 0.11, y: 0.58, w: 0.26, h: 0.27 },
        sourceText: "行こう、今すぐ！",
      },
    ],
  },
  "jrpg-dark-dialogue": {
    id: "jrpg-dark-dialogue",
    width: 960,
    height: 580,
    ocrLangCode: "eng",
    sourceLangId: 13,
    readingDirection: "ltr-comic",
    detectionMode: "dark-boxes",
    bubbleHints: [
      {
        bbox: { x: 0.07, y: 0.08, w: 0.45, h: 0.16 },
        sourceText: "AREA 04: SUNKEN OBSERVATORY",
      },
      {
        bbox: { x: 0.07, y: 0.66, w: 0.86, h: 0.26 },
        sourceText:
          "A cold wind sweeps across the ancient seal. Shall we unlock the gate before nightfall?",
      },
    ],
  },
};

function drawVerticalJapaneseColumns(
  ctx: CanvasRenderingContext2D,
  columns: readonly string[],
  centerX: number,
  centerY: number,
  fontSize: number
): void {
  const colSpacing = fontSize * 1.38;
  const charStep = fontSize * 1.16;
  const totalColsWidth = (columns.length - 1) * colSpacing;
  const rightStartX = centerX + totalColsWidth * 0.5;

  ctx.save();
  ctx.fillStyle = "#14121b";
  ctx.font = `700 ${fontSize}px "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (let colIdx = 0; colIdx < columns.length; colIdx += 1) {
    const chars = Array.from(columns[colIdx]);
    const colX = rightStartX - colIdx * colSpacing;
    const colH = (chars.length - 1) * charStep;
    const startY = centerY - colH * 0.5;

    for (let chIdx = 0; chIdx < chars.length; chIdx += 1) {
      const ch = chars[chIdx];
      const cy = startY + chIdx * charStep;
      if (ch === "…" || ch === "ー") {
        ctx.save();
        ctx.translate(colX, cy);
        ctx.rotate(Math.PI / 2);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      } else {
        ctx.fillText(ch, colX, cy);
      }
    }
  }
  ctx.restore();
}

function drawMangaHalftonePanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  toneBg: string,
  accentLine: string,
  seed: number
): void {
  ctx.save();
  ctx.fillStyle = toneBg;
  ctx.fillRect(x, y, w, h);

  // Subtle manga screentone dots
  ctx.fillStyle = "rgba(35, 32, 48, 0.14)";
  for (let dy = y + 10; dy < y + h - 8; dy += 12) {
    for (let dx = x + 10; dx < x + w - 8; dx += 12) {
      const r = ((dx + dy + seed * 17) % 5 === 0) ? 2.1 : 1.2;
      ctx.beginPath();
      ctx.arc(dx, dy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Dynamic manga speedlines near edges
  ctx.strokeStyle = accentLine;
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 16; i += 1) {
    const t = i / 15;
    ctx.beginPath();
    ctx.moveTo(x + w * t, y);
    ctx.lineTo(x + w * (0.5 + (t - 0.5) * 0.55), y + h * 0.24);
    ctx.stroke();
  }

  // Stylized silhouette backdrop for authentic comic composition
  ctx.fillStyle = "rgba(28, 25, 38, 0.26)";
  ctx.beginPath();
  ctx.arc(x + w * 0.5, y + h * 0.62, Math.min(w, h) * 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(x + w * 0.36, y + h * 0.72, w * 0.28, h * 0.28);

  // Crisp black manga panel frame
  ctx.strokeStyle = "#181622";
  ctx.lineWidth = 4;
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

function drawSpeechBubble(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  tailDir: "left" | "right"
): void {
  ctx.save();
  ctx.fillStyle = "#fcfbf7";
  ctx.strokeStyle = "#181622";
  ctx.lineWidth = 3.5;

  // Speech bubble tail
  ctx.beginPath();
  if (tailDir === "left") {
    ctx.moveTo(cx - rx * 0.55, cy + ry * 0.65);
    ctx.lineTo(cx - rx * 0.95, cy + ry * 1.05);
    ctx.lineTo(cx - rx * 0.15, cy + ry * 0.85);
  } else {
    ctx.moveTo(cx + rx * 0.55, cy + ry * 0.65);
    ctx.lineTo(cx + rx * 0.95, cy + ry * 1.05);
    ctx.lineTo(cx + rx * 0.15, cy + ry * 0.85);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Main ellipse body
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * Generates a crisp, high-DPI demo canvas representing either a 4-panel vertical-CJK
 * Japanese manga page (RTL reading order) or a dark-box JRPG dialogue scene.
 */
export function renderSampleMangaSceneToCanvas(
  sceneId: SampleMangaSceneId
): HTMLCanvasElement {
  const spec = SAMPLE_MANGA_SCENES[sceneId];
  const canvas = document.createElement("canvas");
  canvas.width = spec.width;
  canvas.height = spec.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  if (sceneId === "jp-manga-rtl") {
    // Classic warm-white manga page background
    ctx.fillStyle = "#f4f2ec";
    ctx.fillRect(0, 0, spec.width, spec.height);

    // 2x2 Panel Grid (Right-to-Left, Top-to-Bottom)
    const pad = 28;
    const gutter = 22;
    const pw = (spec.width - pad * 2 - gutter) / 2;
    const ph = (spec.height - pad * 2 - gutter) / 2;

    // Panel 1 (Top-Right)
    drawMangaHalftonePanel(ctx, pad + pw + gutter, pad, pw, ph, "#bfbdb5", "rgba(35,32,48,0.22)", 1);
    // Panel 2 (Top-Left)
    drawMangaHalftonePanel(ctx, pad, pad, pw, ph, "#b5b2aa", "rgba(35,32,48,0.18)", 2);
    // Panel 3 (Bottom-Right)
    drawMangaHalftonePanel(ctx, pad + pw + gutter, pad + ph + gutter, pw, ph, "#b7bcc8", "rgba(35,32,48,0.20)", 3);
    // Panel 4 (Bottom-Left)
    drawMangaHalftonePanel(ctx, pad, pad + ph + gutter, pw, ph, "#c6c2b8", "rgba(35,32,48,0.22)", 4);

    // Bubble 1 (Top-Right, RTL #1)
    drawSpeechBubble(ctx, 0.78 * spec.width, 0.21 * spec.height, 0.12 * spec.width, 0.15 * spec.height, "left");
    drawVerticalJapaneseColumns(
      ctx,
      ["待ってくれ！", "まだ終わって", "いないぞ！"],
      0.78 * spec.width,
      0.21 * spec.height,
      24
    );

    // Bubble 2 (Top-Left, RTL #2)
    drawSpeechBubble(ctx, 0.235 * spec.width, 0.235 * spec.height, 0.125 * spec.width, 0.135 * spec.height, "right");
    drawVerticalJapaneseColumns(
      ctx,
      ["静かにしろ。", "足音が近づ", "いている…"],
      0.235 * spec.width,
      0.235 * spec.height,
      23
    );

    // Bubble 3 (Bottom-Right, RTL #3)
    drawSpeechBubble(ctx, 0.75 * spec.width, 0.685 * spec.height, 0.14 * spec.width, 0.155 * spec.height, "left");
    drawVerticalJapaneseColumns(
      ctx,
      ["この扉の先に、", "本当の答えが", "あるはずだ。"],
      0.75 * spec.width,
      0.685 * spec.height,
      23
    );

    // Bubble 4 (Bottom-Left, RTL #4)
    drawSpeechBubble(ctx, 0.24 * spec.width, 0.715 * spec.height, 0.13 * spec.width, 0.135 * spec.height, "right");
    drawVerticalJapaneseColumns(
      ctx,
      ["行こう、", "今すぐ！"],
      0.24 * spec.width,
      0.715 * spec.height,
      27
    );

    return canvas;
  }

  // JRPG / Visual Novel dark translucent dialogue scene
  const bgGrad = ctx.createLinearGradient(0, 0, 0, spec.height);
  bgGrad.addColorStop(0, "#1c2841");
  bgGrad.addColorStop(0.52, "#354a6c");
  bgGrad.addColorStop(1, "#22293a");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, spec.width, spec.height);

  // Moon & ancient temple silhouette
  ctx.fillStyle = "rgba(226, 232, 240, 0.78)";
  ctx.beginPath();
  ctx.arc(spec.width * 0.76, spec.height * 0.24, 58, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#526586";
  ctx.fillRect(spec.width * 0.56, spec.height * 0.28, 38, 220);
  ctx.fillRect(spec.width * 0.84, spec.height * 0.28, 38, 220);
  ctx.fillRect(spec.width * 0.52, spec.height * 0.25, spec.width * 0.38, 28);

  // Dark Location HUD Box (Top-Left)
  ctx.fillStyle = "#161b29";
  ctx.strokeStyle = "#94a3b8";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(spec.width * 0.07, spec.height * 0.08, spec.width * 0.45, spec.height * 0.16, 12);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#f1f5f9";
  ctx.font = '700 19px "Plus Jakarta Sans", "Segoe UI", sans-serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("AREA 04: SUNKEN OBSERVATORY", spec.width * 0.095, spec.height * 0.16);

  // Dark RPG Dialogue Box (Bottom)
  ctx.fillStyle = "#141826";
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(spec.width * 0.07, spec.height * 0.66, spec.width * 0.86, spec.height * 0.26, 16);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#f8fafc";
  ctx.font = '600 26px "Plus Jakarta Sans", "Segoe UI", sans-serif';
  ctx.fillText("A cold wind sweeps across the ancient seal.", spec.width * 0.105, spec.height * 0.75);
  ctx.fillText("Shall we unlock the gate before nightfall?", spec.width * 0.105, spec.height * 0.835);

  return canvas;
}
