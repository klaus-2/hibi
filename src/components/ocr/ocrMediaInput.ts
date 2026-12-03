import type { OcrWorkspaceSession } from "@/lib/ocrWorkspace";
import { translateNow } from "@/lib/i18n/i18nEngine";

export function readImageDimensions(
  dataUrl: string
): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || 960,
        height: img.naturalHeight || 540,
      });
    };
    img.onerror = () => resolve({ width: 960, height: 540 });
    img.src = dataUrl;
  });
}

export function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(
        new Error(
          translateNow("ui_errors.ocr_read_image_failed", undefined, "Falha ao ler arquivo de imagem.")
        )
      );
    reader.readAsDataURL(file);
  });
}

export async function fileToOcrSession(
  file: File,
  ocrLangId: number,
  providerId: string,
  sourceKind: "upload" | "paste"
): Promise<OcrWorkspaceSession> {
  const dataUrl = await fileToDataUrl(file);
  const dims = await readImageDimensions(dataUrl);
  return {
    id: `${sourceKind}-${Date.now()}`,
    imageDataUrl: dataUrl,
    mimeType: file.type || "image/png",
    imageWidth: dims.width,
    imageHeight: dims.height,
    ocrLangId,
    providerId,
    sourceKind,
    fileName: file.name || "captura.png",
    initialResult: null,
  };
}

/**
 * Captures a real single screen/window frame via browser Screen Capture API
 * (`navigator.mediaDevices.getDisplayMedia`) so web users can run real screen OCR.
 */
export async function captureBrowserScreenSession(
  ocrLangId: number,
  providerId: string
): Promise<OcrWorkspaceSession> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error(
      translateNow(
        "ui_errors.ocr_browser_capture_unavailable",
        undefined,
        "Captura de tela do navegador indisponível neste ambiente. Cole uma imagem (Ctrl+V) ou selecione um arquivo."
      )
    );
  }
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: 1 },
    audio: false,
  });
  try {
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    const width = Math.max(1, video.videoWidth || 1280);
    const height = Math.max(1, video.videoHeight || 720);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(video, 0, 0, width, height);
    }
    const dataUrl = canvas.toDataURL("image/png");
    return {
      id: `capture-${Date.now()}`,
      imageDataUrl: dataUrl,
      mimeType: "image/png",
      imageWidth: width,
      imageHeight: height,
      ocrLangId,
      providerId,
      sourceKind: "capture",
      fileName: "screen-capture.png",
      initialResult: null,
    };
  } finally {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  }
}
