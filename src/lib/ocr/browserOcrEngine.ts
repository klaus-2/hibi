import {
  buildDocumentFromLines,
  clampBbox,
  synthesizeLineBoxesFromPlainText,
  type OcrGeometrySource,
  type OcrStructuredResult,
  type OcrWordBox,
  type RawOcrLineInput,
} from "@/lib/ocrWorkspace";
import {
  HIBI_TESSDATA_CACHE_PATH,
  OcrStrictPinError,
  TESSERACT_ASSET_PATHS,
  ensureOcrModelReady,
  type OcrModelSource,
} from "@/lib/ocr/ocrModelStore";
import { translateNow } from "@/lib/i18n/i18nEngine";

export interface BrowserOcrProgress {
  status: string;
  progress: number;
  label: string;
  tessLang: string;
  modelSource?: OcrModelSource;
}

export interface BrowserOcrOptions {
  providerId?: string;
  requirePinnedSha256?: boolean;
  onProgress?: (info: BrowserOcrProgress) => void;
}

/**
 * Maps Hibi's `assets/ocr_languages.json` codes (including legacy OCR.Space 3-letter codes)
 * to official Tesseract 4/5 LSTM `.traineddata` language codes.
 */
export const HIBI_TO_TESSERACT_LANG_MAP: Readonly<Record<string, string>> = {
  ara: "ara",
  bul: "bul",
  chs: "chi_sim",
  chi_sim: "chi_sim",
  cht: "chi_tra",
  chi_tra: "chi_tra",
  hrv: "hrv",
  cze: "ces",
  ces: "ces",
  dan: "dan",
  dut: "nld",
  nld: "nld",
  eng: "eng",
  fin: "fin",
  fre: "fra",
  fra: "fra",
  ger: "deu",
  deu: "deu",
  gre: "ell",
  ell: "ell",
  hun: "hun",
  ita: "ita",
  jpn: "jpn",
  kor: "kor",
  nor: "nor",
  pol: "pol",
  por: "por",
  rus: "rus",
  spa: "spa",
  swe: "swe",
  tur: "tur",
  ukr: "ukr",
  vie: "vie",
  hin: "hin",
  tha: "tha",
  heb: "heb",
};

export function mapHibiLangToTesseractCode(ocrLangCode: string): string {
  const normalized = ocrLangCode.trim().toLowerCase();
  if (!normalized) return "eng";
  return HIBI_TO_TESSERACT_LANG_MAP[normalized] ?? "eng";
}

export function formatBrowserOcrProgress(
  status: string,
  progress: number,
  tessLang: string
): string {
  const pct = Math.max(0, Math.min(100, Math.round((Number.isFinite(progress) ? progress : 0) * 100)));
  const lower = status.toLowerCase();
  if (lower.includes("loading tesseract core")) {
    return translateNow(
      "ocr_ws.progress_wasm_core",
      { pct },
      `Loading local WASM core (${pct}%)...`
    );
  }
  if (lower.includes("loading language")) {
    return translateNow(
      "ocr_ws.progress_loading_model",
      { lang: tessLang, pct },
      `Loading OCR model "${tessLang}" (${pct}%)...`
    );
  }
  if (lower.includes("initializing")) {
    return translateNow(
      "ocr_ws.progress_init_engine",
      { lang: tessLang },
      `Initializing offline Tesseract engine (${tessLang})...`
    );
  }
  if (lower.includes("recognizing text")) {
    return translateNow(
      "ocr_ws.progress_recognizing",
      { lang: tessLang, pct },
      `Recognizing text (${tessLang}) · ${pct}%`
    );
  }
  return translateNow(
    "ocr_ws.progress_processing",
    { lang: tessLang, pct },
    `Processing local OCR (${tessLang}) · ${pct}%`
  );
}

/**
 * Builds the exact self-hosted `createWorker` options pointing to bundled local
 * worker, LSTM WASM cores, and shared IndexedDB cache path — zero external CDN hits.
 */
export function buildOfflineTesseractWorkerOptions(
  logger: (msg: { status?: string; progress?: number }) => void
): {
  workerPath: string;
  corePath: string;
  langPath: string;
  cachePath: string;
  workerBlobURL: boolean;
  logger: (msg: { status?: string; progress?: number }) => void;
} {
  return {
    workerPath: TESSERACT_ASSET_PATHS.workerPath,
    corePath: TESSERACT_ASSET_PATHS.corePath,
    langPath: TESSERACT_ASSET_PATHS.tessdataPath,
    cachePath: HIBI_TESSDATA_CACHE_PATH,
    workerBlobURL: false,
    logger,
  };
}

interface RawTessBbox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseTessBbox(raw: unknown): RawTessBbox | null {
  if (!isRecord(raw)) return null;
  const x0 = Number(raw.x0);
  const y0 = Number(raw.y0);
  const x1 = Number(raw.x1);
  const y1 = Number(raw.y1);
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) {
    return null;
  }
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

function normalizeConfidence(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0.75;
  // Tesseract reports confidence on [0..100]; normalize to [0..1]
  const normalized = num > 1 ? num / 100 : num;
  return Math.max(0.05, Math.min(1, Math.round(normalized * 1000) / 1000));
}

function parseTessWord(
  raw: unknown,
  idx: number,
  imgW: number,
  imgH: number
): OcrWordBox | null {
  if (!isRecord(raw)) return null;
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  if (!text) return null;
  const box = parseTessBbox(raw.bbox);
  if (!box) return null;
  return {
    id: `tess-word-${idx}`,
    text,
    confidence: normalizeConfidence(raw.confidence),
    bbox: clampBbox({
      x: box.x0 / imgW,
      y: box.y0 / imgH,
      w: (box.x1 - box.x0) / imgW,
      h: (box.y1 - box.y0) / imgH,
    }),
  };
}

function parseTessLine(
  raw: unknown,
  lineIdx: number,
  imgW: number,
  imgH: number
): RawOcrLineInput | null {
  if (!isRecord(raw)) return null;
  const text = typeof raw.text === "string" ? raw.text.replace(/\s+/g, " ").trim() : "";
  if (!text) return null;
  const box = parseTessBbox(raw.bbox);
  if (!box) return null;

  const words: OcrWordBox[] = [];
  if (Array.isArray(raw.words)) {
    for (let wIdx = 0; wIdx < raw.words.length; wIdx += 1) {
      const parsedWord = parseTessWord(raw.words[wIdx], lineIdx * 1000 + wIdx, imgW, imgH);
      if (parsedWord) words.push(parsedWord);
    }
  }

  return {
    id: `tess-line-${lineIdx + 1}`,
    text,
    confidence: normalizeConfidence(raw.confidence),
    bbox: clampBbox({
      x: box.x0 / imgW,
      y: box.y0 / imgH,
      w: (box.x1 - box.x0) / imgW,
      h: (box.y1 - box.y0) / imgH,
    }),
    words,
  };
}

/**
 * Pure parser converting a `tesseract.js` v5/v6/v7 `Page` payload into normalized
 * `RawOcrLineInput[]` with exact pixel-derived bounding boxes and confidence scores.
 */
export function parseTesseractPageToLines(
  page: unknown,
  imageWidth: number,
  imageHeight: number
): { lines: RawOcrLineInput[]; geometrySource: OcrGeometrySource } {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  const extracted: RawOcrLineInput[] = [];

  if (isRecord(page)) {
    // Primary path (tesseract.js v6/v7): blocks -> paragraphs -> lines
    if (Array.isArray(page.blocks)) {
      for (const block of page.blocks) {
        if (!isRecord(block) || !Array.isArray(block.paragraphs)) continue;
        for (const para of block.paragraphs) {
          if (!isRecord(para) || !Array.isArray(para.lines)) continue;
          for (const rawLine of para.lines) {
            const parsed = parseTessLine(rawLine, extracted.length, safeW, safeH);
            if (parsed) extracted.push(parsed);
          }
        }
      }
    }

    // Backwards-compatible path (tesseract.js v5 direct page.lines)
    if (extracted.length === 0 && Array.isArray(page.lines)) {
      for (const rawLine of page.lines) {
        const parsed = parseTessLine(rawLine, extracted.length, safeW, safeH);
        if (parsed) extracted.push(parsed);
      }
    }

    if (extracted.length > 0) {
      return { lines: extracted, geometrySource: "real" };
    }

    // Plain-text fallback only if Tesseract returned text without block geometry
    const plainText = typeof page.text === "string" ? page.text.trim() : "";
    if (plainText) {
      return synthesizeLineBoxesFromPlainText(plainText);
    }
  }

  return { lines: [], geometrySource: "real" };
}

/* -------------------------------------------------------------------------- */
/*  Real Offline-First Local WebAssembly OCR Runtime (tesseract.js Worker)    */
/* -------------------------------------------------------------------------- */

interface PreparedCanvasInput {
  source: HTMLCanvasElement | string;
  width: number;
  height: number;
}

/**
 * Prepares an image for higher LSTM accuracy when captures are small or low-DPI,
 * returning the exact pixel dimensions used by Tesseract so normalized [0..1]
 * bounding boxes align 1:1 with the original image.
 */
async function prepareImageForTesseract(
  imageDataUrl: string,
  fallbackW: number,
  fallbackH: number
): Promise<PreparedCanvasInput> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return { source: imageDataUrl, width: Math.max(1, fallbackW), height: Math.max(1, fallbackH) };
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () =>
      reject(
        new Error(
          translateNow("ocr_ws.err_decode_image", undefined, "Could not decode image for OCR.")
        )
      );
    el.src = imageDataUrl;
  });

  const naturalW = Math.max(1, img.naturalWidth || fallbackW || 1);
  const naturalH = Math.max(1, img.naturalHeight || fallbackH || 1);

  // Upscale tiny captures (< 640px) by up to 2x for crisper LSTM glyph segmentation;
  // cap oversized images at 2200px to keep WASM inference fast and memory-bounded.
  let scale = 1;
  const maxDim = Math.max(naturalW, naturalH);
  if (maxDim < 640) {
    scale = Math.min(2, 640 / maxDim);
  } else if (maxDim > 2200) {
    scale = 2200 / maxDim;
  }

  if (Math.abs(scale - 1) < 0.05) {
    return { source: imageDataUrl, width: naturalW, height: naturalH };
  }

  const targetW = Math.max(16, Math.round(naturalW * scale));
  const targetH = Math.max(16, Math.round(naturalH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { source: imageDataUrl, width: naturalW, height: naturalH };
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, targetW, targetH);
  return { source: canvas, width: targetW, height: targetH };
}

type TesseractWorkerInstance = Awaited<
  ReturnType<(typeof import("tesseract.js"))["createWorker"]>
>;

let activeWorker: TesseractWorkerInstance | null = null;
let activeWorkerLang: string | null = null;
let activeProgressCallback: ((info: BrowserOcrProgress) => void) | null = null;
let activeTessLangForLogger = "eng";
let workerQueue: Promise<void> = Promise.resolve();

async function ensureTesseractWorker(
  tessLang: string,
  requirePinnedSha256?: boolean
): Promise<{
  worker: TesseractWorkerInstance;
  modelSource: OcrModelSource;
}> {
  // Always hydrate & verify the language model in our local IndexedDB vault first:
  // - Bundled models (eng, por, spa) load 100% offline from `/tesseract/tessdata/` on first run
  // - Cached/imported models load instantaneously from IndexedDB
  // - Extra languages download once with streaming progress and stay offline forever
  const ensured = await ensureOcrModelReady(tessLang, {
    requirePinnedSha256,
    onProgress: (ev) => {
      if (!activeProgressCallback) return;
      activeProgressCallback({
        status: ev.stage === "downloading" ? "loading language traineddata" : ev.stage,
        progress: ev.progress,
        tessLang: ev.tessLang,
        label: ev.label,
      });
    },
  });

  if (activeWorker && activeWorkerLang === tessLang) {
    return { worker: activeWorker, modelSource: ensured.source };
  }

  // Fast-path: reuse warm WASM instance via `reinitialize` when switching languages!
  if (activeWorker && typeof activeWorker.reinitialize === "function") {
    try {
      activeTessLangForLogger = tessLang;
      await activeWorker.reinitialize(tessLang, 1);
      activeWorkerLang = tessLang;
      return { worker: activeWorker, modelSource: ensured.source };
    } catch {
      // Fall back to clean worker recreation if reinitialize fails
      await terminateBrowserOcrWorker();
    }
  } else if (activeWorker) {
    await terminateBrowserOcrWorker();
  }

  const tesseractModule = await import("tesseract.js");
  const createWorker =
    tesseractModule.createWorker ??
    (isRecord(tesseractModule.default) && typeof tesseractModule.default.createWorker === "function"
      ? (tesseractModule.default.createWorker as typeof tesseractModule.createWorker)
      : undefined);

  if (!createWorker) {
    throw new Error(
      translateNow(
        "ocr_ws.err_tesseract_unavailable",
        undefined,
        "tesseract.js module is unavailable in this environment."
      )
    );
  }

  activeTessLangForLogger = tessLang;
  const workerOptions = buildOfflineTesseractWorkerOptions((msg) => {
    if (!activeProgressCallback) return;
    const status = typeof msg.status === "string" ? msg.status : "recognizing text";
    const progress = typeof msg.progress === "number" ? msg.progress : 0;
    activeProgressCallback({
      status,
      progress,
      tessLang: activeTessLangForLogger,
      label: formatBrowserOcrProgress(status, progress, activeTessLangForLogger),
      modelSource: ensured.source,
    });
  });

  const worker = await createWorker(tessLang, 1, workerOptions);

  activeWorker = worker;
  activeWorkerLang = tessLang;
  return { worker, modelSource: ensured.source };
}

export async function terminateBrowserOcrWorker(): Promise<void> {
  if (!activeWorker) return;
  const worker = activeWorker;
  activeWorker = null;
  activeWorkerLang = null;
  try {
    await worker.terminate();
  } catch {
    // Ignore teardown failures
  }
}

function formatModelSourceSuffix(source: OcrModelSource): string {
  switch (source) {
    case "bundled":
      return translateNow("ocr_ws.source_bundled_offline", undefined, "Bundled offline");
    case "imported":
      return translateNow("ocr_ws.source_imported_offline", undefined, "Imported offline");
    case "cached":
    case "downloaded":
      return translateNow("ocr_ws.source_cached_offline", undefined, "Cached offline");
  }
}

/**
 * Executes real local OCR inside a dedicated self-hosted WebAssembly Web Worker (`tesseract.js`)
 * returning genuine recognized text, confidence scores, and pixel-accurate line/word boxes.
 * Works 100% offline from the very first run for pre-bundled languages (`eng`, `por`, `spa`)
 * and any cached or manually imported `.traineddata` language models.
 */
export async function recognizeImageWithTesseractWasm(
  imageDataUrl: string,
  hibiLangCode: string,
  imageWidth: number,
  imageHeight: number,
  opts?: BrowserOcrOptions
): Promise<OcrStructuredResult> {
  const tessLang = mapHibiLangToTesseractCode(hibiLangCode);
  const providerId = opts?.providerId ?? "native";

  // Serialize access to the shared WASM worker so rapid re-runs / language changes never race.
  const runJob = async (): Promise<OcrStructuredResult> => {
    const startedAt = performance.now();
    activeProgressCallback = opts?.onProgress ?? null;
    activeTessLangForLogger = tessLang;

    try {
      const prepared = await prepareImageForTesseract(imageDataUrl, imageWidth, imageHeight);
      const { worker, modelSource } = await ensureTesseractWorker(
        tessLang,
        opts?.requirePinnedSha256
      );
      const result = await worker.recognize(prepared.source, undefined, {
        text: true,
        blocks: true,
      });

      const parsed = parseTesseractPageToLines(result.data, prepared.width, prepared.height);
      const built = buildDocumentFromLines(parsed.lines);

      return {
        text: built.text,
        lines: built.lines,
        providerId,
        providerLabel: `Tesseract WASM (${tessLang} · ${formatModelSourceSuffix(modelSource)})`,
        languageCode: hibiLangCode || tessLang,
        imageWidth: Math.max(1, imageWidth || prepared.width),
        imageHeight: Math.max(1, imageHeight || prepared.height),
        elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
        engineKind: "tesseract-wasm",
        geometrySource: parsed.geometrySource,
      };
    } catch (err: unknown) {
      // Tear down potentially broken worker so subsequent attempts recover cleanly
      await terminateBrowserOcrWorker();
      if (err instanceof OcrStrictPinError) {
        throw err;
      }
      const detail = err instanceof Error ? err.message : String(err);
      if (detail.includes("Modelos Offline") || detail.includes("Idiomas prontos offline")) {
        throw new Error(detail);
      }
      throw new Error(
        `Local Tesseract WASM OCR engine failed (${tessLang}): ${detail}. ` +
          `Check available models in Offline Models or select an AI OCR provider in Settings → Services.`
      );
    } finally {
      activeProgressCallback = null;
    }
  };

  let resultPromise: Promise<OcrStructuredResult>;
  const chained = workerQueue.then(runJob, runJob);
  resultPromise = chained;
  workerQueue = chained.then(
    () => undefined,
    () => undefined
  );
  return resultPromise;
}
