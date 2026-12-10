import { invoke, isTauriRuntime } from "@/lib/tauri";
import { recognizeImageWithTesseractWasm } from "@/lib/ocr/browserOcrEngine";
import type { OcrStructuredResult } from "@/lib/ocrWorkspace";
import type { TranslationOutput } from "@/types/hibi";
import type { ContinuousTranslationCache } from "@/lib/ocr/continuousOcrEngine";

export interface RunLiveOcrParams {
  imageDataUrl: string;
  imageWidth: number;
  imageHeight: number;
  ocrLangId: number;
  ocrLangCode: string;
  providerId: string;
  requirePinnedSha256?: boolean;
}

export interface LiveOcrRecognitionResult {
  text: string;
  providerLabel: string;
  elapsedMs: number;
}

/**
 * Executes real OCR against the selected provider (`native` OS engine, Google Lens,
 * OCR.Space, configured AI Vision OCR, or direct local Tesseract WASM in browser
 * runtime). Never uses fake or placeholder responses.
 */
export async function recognizeContinuousFrame(
  params: RunLiveOcrParams
): Promise<LiveOcrRecognitionResult> {
  const startedAt = performance.now();
  const safeW = Math.max(1, Math.round(params.imageWidth));
  const safeH = Math.max(1, Math.round(params.imageHeight));

  // In browser runtime, "native" runs directly on local warm Tesseract WASM
  // without round-tripping to the desktop-only /api/ocr/native endpoint.
  if (!isTauriRuntime() && (!params.providerId || params.providerId === "native")) {
    const wasmResult = await recognizeImageWithTesseractWasm(
      params.imageDataUrl,
      params.ocrLangCode || "eng",
      safeW,
      safeH,
      {
        providerId: "native",
        requirePinnedSha256: Boolean(params.requirePinnedSha256),
      }
    );
    return {
      text: wasmResult.text.replace(/\s*\n+\s*/g, " ").trim(),
      providerLabel: wasmResult.providerLabel || "Tesseract WASM",
      elapsedMs: Math.max(1, Math.round(wasmResult.elapsedMs || performance.now() - startedAt)),
    };
  }

  try {
    const res = await invoke<OcrStructuredResult>("ocr_recognize_image_structured", {
      imageBase64: params.imageDataUrl,
      mimeType: "image/png",
      ocrLangId: params.ocrLangId,
      providerId: params.providerId,
      imageWidth: safeW,
      imageHeight: safeH,
      __ocrSourceKind: "screen",
    });
    return {
      text: (res?.text ?? "").replace(/\s*\n+\s*/g, " ").trim(),
      providerLabel: res?.providerLabel || params.providerId,
      elapsedMs: Math.max(1, Math.round(res?.elapsedMs ?? performance.now() - startedAt)),
    };
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (!rawMsg.includes("__WEB_LOCAL_OCR_FALLBACK__")) {
      throw err instanceof Error ? err : new Error(rawMsg);
    }

    const wasmResult = await recognizeImageWithTesseractWasm(
      params.imageDataUrl,
      params.ocrLangCode || "eng",
      safeW,
      safeH,
      {
        providerId: params.providerId,
        requirePinnedSha256: Boolean(params.requirePinnedSha256),
      }
    );
    return {
      text: wasmResult.text.replace(/\s*\n+\s*/g, " ").trim(),
      providerLabel: wasmResult.providerLabel || "Tesseract WASM",
      elapsedMs: Math.max(1, Math.round(wasmResult.elapsedMs || performance.now() - startedAt)),
    };
  }
}

export interface RunLiveTranslationParams {
  sourceText: string;
  fromLangId: number;
  toLangId: number;
  serviceId: number;
  cache: ContinuousTranslationCache;
}

export interface LiveTranslationResult {
  translatedText: string;
  cached: boolean;
}

/**
 * Translates recognized on-screen text with LRU cache lookup so repeated
 * subtitles or game UI prompts resolve instantaneously without redundant requests.
 */
export async function translateContinuousText(
  params: RunLiveTranslationParams
): Promise<LiveTranslationResult> {
  const cleanSource = params.sourceText.trim();
  if (!cleanSource) {
    return { translatedText: "", cached: false };
  }

  const cachedHit = params.cache.get(cleanSource, params.toLangId, params.serviceId);
  if (cachedHit) {
    return { translatedText: cachedHit, cached: true };
  }

  const res = await invoke<TranslationOutput>("translate_text", {
    text: cleanSource,
    fromLang: params.fromLangId > 1 ? params.fromLangId : 1,
    toLang: params.toLangId,
    serviceId: params.serviceId,
  });

  if (res?.error) {
    throw new Error(res.error);
  }

  const translated = (res?.translation ?? "").trim();
  if (translated) {
    params.cache.set(cleanSource, params.toLangId, params.serviceId, translated);
  }

  return { translatedText: translated, cached: false };
}
