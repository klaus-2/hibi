import {
  buildDocumentFromLines,
  clampBbox,
  type OcrStructuredResult,
  type OcrWorkspaceSession,
  type RawOcrLineInput,
} from "@/lib/ocrWorkspace";

export type OcrUiFixtureId = "en-release" | "pt-notice";

export interface OcrUiFixtureMeta {
  id: OcrUiFixtureId;
  label: string;
  ocrLangId: number;
  languageCode: string;
}

/**
 * Deterministic canvas UI fixtures for instant Workspace OCR exploration and testing.
 * These are NOT OCR outputs — they render synthetic documents with exact canvas text metrics
 * and are explicitly tagged with `engineKind: "ui-fixture"`.
 * Clicking "Re-executar" on any fixture runs real OCR (Tesseract WASM, WinRT, or BYOK).
 */
export const OCR_UI_FIXTURES: readonly OcrUiFixtureMeta[] = [
  { id: "en-release", label: "Demo EN", ocrLangId: 17, languageCode: "eng" },
  { id: "pt-notice", label: "Demo PT", ocrLangId: 44, languageCode: "por" },
];

interface FixtureSpec {
  id: OcrUiFixtureId;
  kicker: string;
  ocrLangId: number;
  languageCode: string;
  accent: string;
  lines: Array<{
    text: string;
    font: string;
    color: string;
    y: number;
    x: number;
    lineHeight: number;
    confidence: number;
  }>;
}

const FIXTURE_SPECS: Record<OcrUiFixtureId, FixtureSpec> = {
  "en-release": {
    id: "en-release",
    kicker: "UI FIXTURE · SANDBOX DEMO",
    ocrLangId: 17,
    languageCode: "eng",
    accent: "#4f6ef7",
    lines: [
      {
        text: "Hibi Vision Engine — Post-Capture OCR Guide",
        font: "600 28px 'Plus Jakarta Sans', system-ui, sans-serif",
        color: "#0f172a",
        x: 64,
        y: 132,
        lineHeight: 36,
        confidence: 1,
      },
      {
        text: "Click any highlighted bounding box to jump directly to its line.",
        font: "400 20px 'Plus Jakarta Sans', system-ui, sans-serif",
        color: "#334155",
        x: 64,
        y: 204,
        lineHeight: 28,
        confidence: 1,
      },
      {
        text: "Edit recognized text, switch OCR providers, or change the source language.",
        font: "400 20px 'Plus Jakarta Sans', system-ui, sans-serif",
        color: "#334155",
        x: 64,
        y: 264,
        lineHeight: 28,
        confidence: 1,
      },
      {
        text: "Listen with instant TTS, translate inline, or send directly to Main and Popup.",
        font: "400 20px 'Plus Jakarta Sans', system-ui, sans-serif",
        color: "#334155",
        x: 64,
        y: 324,
        lineHeight: 28,
        confidence: 1,
      },
      {
        text: "Click Re-run to test real Tesseract WASM OCR on this image.",
        font: "500 18px 'JetBrains Mono', monospace",
        color: "#1e40af",
        x: 64,
        y: 404,
        lineHeight: 26,
        confidence: 1,
      },
    ],
  },
  "pt-notice": {
    id: "pt-notice",
    kicker: "FIXTURE UI · SANDBOX DEMO",
    ocrLangId: 44,
    languageCode: "por",
    accent: "#0d9488",
    lines: [
      {
        text: "Resumo de Atualização do Motor de Tradução",
        font: "600 28px 'Plus Jakarta Sans', system-ui, sans-serif",
        color: "#0f172a",
        x: 64,
        y: 132,
        lineHeight: 36,
        confidence: 1,
      },
      {
        text: "A captura de tela agora abre o Workspace OCR editável automaticamente.",
        font: "400 20px 'Plus Jakarta Sans', system-ui, sans-serif",
        color: "#334155",
        x: 64,
        y: 204,
        lineHeight: 28,
        confidence: 1,
      },
      {
        text: "Cada bloco detectado na imagem permanece sincronizado com o texto.",
        font: "400 20px 'Plus Jakarta Sans', system-ui, sans-serif",
        color: "#334155",
        x: 64,
        y: 264,
        lineHeight: 28,
        confidence: 1,
      },
      {
        text: "Clique em Re-executar para rodar OCR real via Tesseract WASM nesta imagem.",
        font: "400 20px 'Plus Jakarta Sans', system-ui, sans-serif",
        color: "#334155",
        x: 64,
        y: 324,
        lineHeight: 28,
        confidence: 1,
      },
      {
        text: "Protocolo #HB-2026 · Abra ou cole qualquer imagem para OCR local real.",
        font: "500 18px 'JetBrains Mono', monospace",
        color: "#0f766e",
        x: 64,
        y: 404,
        lineHeight: 26,
        confidence: 1,
      },
    ],
  },
};

interface CachedFixtureCanvas {
  dataUrl: string;
  width: number;
  height: number;
  rawLines: RawOcrLineInput[];
  renderMs: number;
}

const FIXTURE_CANVAS_CACHE = new Map<OcrUiFixtureId, CachedFixtureCanvas>();

/**
 * Creates an instant UI sandbox session backed by a pre-rendered canvas fixture.
 * Explicitly sets `engineKind: "ui-fixture"` so the UI never misrepresents a fixture as OCR.
 */
export function createOcrUiFixtureSession(
  fixtureId: OcrUiFixtureId,
  providerId = "native"
): OcrWorkspaceSession {
  const spec = FIXTURE_SPECS[fixtureId];
  let cached = FIXTURE_CANVAS_CACHE.get(fixtureId);

  if (!cached) {
    const width = 960;
    const height = 520;
    const startedAt = performance.now();

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    const rawLines: RawOcrLineInput[] = [];

    if (ctx) {
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(0, 0, width, height);

      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(32, 28, width - 64, height - 56, 16);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = spec.accent;
      ctx.fillRect(64, 62, 52, 4);

      ctx.font = "600 12px 'JetBrains Mono', monospace";
      ctx.fillStyle = "#64748b";
      ctx.textBaseline = "top";
      ctx.fillText(spec.kicker, 128, 57);

      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(64, 96);
      ctx.lineTo(width - 64, 96);
      ctx.stroke();

      ctx.fillStyle = "#f1f5f9";
      ctx.beginPath();
      ctx.roundRect(52, 390, width - 104, 52, 10);
      ctx.fill();

      for (let i = 0; i < spec.lines.length; i += 1) {
        const ln = spec.lines[i];
        ctx.font = ln.font;
        ctx.fillStyle = ln.color;
        ctx.textBaseline = "top";
        ctx.fillText(ln.text, ln.x, ln.y);

        const metrics = ctx.measureText(ln.text);
        const measuredW = Math.min(width - ln.x - 48, Math.ceil(metrics.width));
        const padX = 6;
        const padY = 4;

        rawLines.push({
          id: `fixture-${fixtureId}-line-${i + 1}`,
          text: ln.text,
          bbox: clampBbox({
            x: (ln.x - padX) / width,
            y: (ln.y - padY) / height,
            w: (measuredW + padX * 2) / width,
            h: (ln.lineHeight + padY * 2) / height,
          }),
          confidence: ln.confidence,
        });
      }
    } else {
      for (let i = 0; i < spec.lines.length; i += 1) {
        const ln = spec.lines[i];
        rawLines.push({
          id: `fixture-${fixtureId}-line-${i + 1}`,
          text: ln.text,
          bbox: clampBbox({
            x: ln.x / width,
            y: ln.y / height,
            w: 0.8,
            h: ln.lineHeight / height,
          }),
          confidence: ln.confidence,
        });
      }
    }

    cached = {
      dataUrl: canvas.toDataURL("image/png"),
      width,
      height,
      rawLines,
      renderMs: Math.max(1, Math.round(performance.now() - startedAt)),
    };
    FIXTURE_CANVAS_CACHE.set(fixtureId, cached);
  }

  const built = buildDocumentFromLines(cached.rawLines);

  const initialResult: OcrStructuredResult = {
    text: built.text,
    lines: built.lines,
    providerId,
    providerLabel: "Fixture UI (Demo)",
    languageCode: spec.languageCode,
    imageWidth: cached.width,
    imageHeight: cached.height,
    elapsedMs: cached.renderMs,
    engineKind: "ui-fixture",
    geometrySource: "real",
  };

  return {
    id: `fixture-${fixtureId}-${Date.now()}`,
    imageDataUrl: cached.dataUrl,
    mimeType: "image/png",
    imageWidth: cached.width,
    imageHeight: cached.height,
    ocrLangId: spec.ocrLangId,
    providerId,
    sourceKind: "sample",
    sampleId: fixtureId,
    fileName: `${fixtureId}-fixture.png`,
    initialResult,
  };
}
