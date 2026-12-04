import {
  decodeLensOverlayServerResponse,
  encodeLensOverlayServerRequest,
  lensResponseToOcrStructuredResult,
} from "../../src/lib/ocr/googleLensProto";
import {
  OCR_MAX_IMAGE_BASE64_CHARS,
  type OcrStructuredResult,
} from "../../src/lib/ocrWorkspace";
import {
  resilientFetch,
  type FetchLike,
} from "../../src/lib/resilience/retryPolicy";
import type { ResiliencePolicyConfig } from "../../src/lib/resilience/resilienceConfig";

const CHROMIUM_LENS_UPLOAD_ENDPOINT = "https://lensfrontend-pa.googleapis.com/v1/crupload";

const CHROMIUM_LENS_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface GoogleLensOcrRequest {
  imageBase64: string;
  imageWidth?: number;
  imageHeight?: number;
  languageCode?: string;
  region?: string;
  /** In-app configured Google Lens API key (takes precedence over the dev-time env fallback). */
  apiKey?: string;
  resilience?: Partial<ResiliencePolicyConfig>;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  now?: () => number;
}

export function stripImageDataUriPrefix(raw: string): string {
  const trimmed = (raw || "").trim();
  const commaIdx = trimmed.indexOf(",");
  if (trimmed.startsWith("data:") && commaIdx > 0) {
    return trimmed.slice(commaIdx + 1).trim();
  }
  return trimmed;
}

/**
 * Reads image width & height directly from PNG, JPEG, or WebP binary headers
 * when caller did not provide explicit pixel dimensions.
 */
export function sniffImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG: 89 50 4E 47 0D 0A 1A 0A ... IHDR width@16, height@20
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    const w = view.getUint32(16, false);
    const h = view.getUint32(20, false);
    if (w > 0 && h > 0 && w <= 32768 && h <= 32768) return { width: w, height: h };
  }

  // JPEG: FF D8 ... SOF0..SOF2
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const h = view.getUint16(offset + 5, false);
        const w = view.getUint16(offset + 7, false);
        if (w > 0 && h > 0) return { width: w, height: h };
        break;
      }
      const segLen = view.getUint16(offset + 2, false);
      if (segLen < 2) break;
      offset += 2 + segLen;
    }
  }

  // WebP: RIFF....WEBP VP8X / VP8L / VP8
  if (
    bytes.byteLength >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    // VP8X
    if (bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x58) {
      const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (w > 0 && h > 0) return { width: w, height: h };
    }
  }

  return null;
}

function mapOcrCodeToLocale(rawCode?: string): { language: string; region: string } {
  const c = (rawCode ?? "en").trim().toLowerCase();
  const map: Record<string, { language: string; region: string }> = {
    eng: { language: "en-US", region: "US" },
    en: { language: "en-US", region: "US" },
    por: { language: "pt-BR", region: "BR" },
    pt: { language: "pt-BR", region: "BR" },
    spa: { language: "es-ES", region: "ES" },
    es: { language: "es-ES", region: "ES" },
    jpn: { language: "ja-JP", region: "JP" },
    ja: { language: "ja-JP", region: "JP" },
    kor: { language: "ko-KR", region: "KR" },
    ko: { language: "ko-KR", region: "KR" },
    chs: { language: "zh-CN", region: "CN" },
    cht: { language: "zh-TW", region: "TW" },
    fre: { language: "fr-FR", region: "FR" },
    fra: { language: "fr-FR", region: "FR" },
    ger: { language: "de-DE", region: "DE" },
    deu: { language: "de-DE", region: "DE" },
    ita: { language: "it-IT", region: "IT" },
    rus: { language: "ru-RU", region: "RU" },
  };
  return map[c] ?? { language: "en-US", region: "US" };
}

/**
 * Runs OCR via Chromium's Google Lens Overlay binary protobuf protocol
 * (`lensfrontend-pa.googleapis.com/v1/crupload`), paced via `RequestPacer("google-lens")`
 * and retried with RFC 9110 `Retry-After` backoff.
 */
export async function runGoogleLensProtoOcr(
  req: GoogleLensOcrRequest
): Promise<OcrStructuredResult> {
  const now = req.now ?? (() => Date.now());
  const started = now();
  const rawBase64 = stripImageDataUriPrefix(req.imageBase64);
  if (!rawBase64 || rawBase64.length > OCR_MAX_IMAGE_BASE64_CHARS) {
    throw new Error("Invalid image or exceeds size limit for Google Lens OCR.");
  }

  const imageBytes = new Uint8Array(Buffer.from(rawBase64, "base64"));
  if (imageBytes.byteLength < 16) {
    throw new Error("Image payload is too small or corrupted.");
  }

  const sniffed = sniffImageDimensions(imageBytes);
  const imageWidth =
    typeof req.imageWidth === "number" && Number.isFinite(req.imageWidth) && req.imageWidth > 0
      ? Math.round(req.imageWidth)
      : sniffed?.width ?? 1000;
  const imageHeight =
    typeof req.imageHeight === "number" && Number.isFinite(req.imageHeight) && req.imageHeight > 0
      ? Math.round(req.imageHeight)
      : sniffed?.height ?? 1000;

  const locale = mapOcrCodeToLocale(req.languageCode);
  const protoPayload = encodeLensOverlayServerRequest({
    imageBytes,
    imageWidth,
    imageHeight,
    language: locale.language,
    region: req.region || locale.region,
    timeZone: "UTC",
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/x-protobuf",
    Accept: "application/x-protobuf",
    "User-Agent": CHROMIUM_LENS_USER_AGENT,
    "Accept-Language": `${locale.language},en;q=0.9`,
  };
  const optionalApiKey = (req.apiKey ?? process.env.GOOGLE_LENS_API_KEY ?? "").trim();
  if (optionalApiKey) {
    headers["X-Goog-Api-Key"] = optionalApiKey;
  }

  const fetched = await resilientFetch(
    CHROMIUM_LENS_UPLOAD_ENDPOINT,
    {
      method: "POST",
      headers,
      body: Buffer.from(protoPayload),
    },
    {
      fetchImpl: req.fetchImpl,
      signal: req.signal,
      now,
      policy: {
        timeoutMs: 18_000,
        maxRetries: 2,
        baseBackoffMs: 500,
        maxBackoffMs: 8_000,
        ...(req.resilience ?? {}),
      },
      circuitKey: "ocr:google-lens",
      pacerKey: "google-lens",
    }
  );

  const respBuf = new Uint8Array(await fetched.response.arrayBuffer());
  if (!fetched.response.ok) {
    if (fetched.response.status === 401 || fetched.response.status === 403) {
      throw new Error(
        `Google Lens (Chromium Proto) rejected credentials/session (HTTP ${fetched.response.status}). Configure a Google Lens API key in Settings > Services, or use Tesseract WASM / a BYOK provider.`
      );
    }
    if (fetched.response.status === 429) {
      throw new Error(
        "Google Lens (Chromium Proto) reached the request rate limit (HTTP 429). Please try again shortly."
      );
    }
    throw new Error(`Google Lens (Chromium Proto) returned HTTP ${fetched.response.status}.`);
  }

  const decoded = decodeLensOverlayServerResponse(respBuf);
  if (decoded.errorType !== null && decoded.errorType !== 0) {
    throw new Error(
      `Google Lens (Chromium Proto) returned LensOverlayServerError (code ${decoded.errorType}).`
    );
  }

  return lensResponseToOcrStructuredResult(decoded, {
    imageWidth,
    imageHeight,
    languageCode: req.languageCode || locale.language,
    elapsedMs: Math.max(1, now() - started),
    providerId: "google-lens",
    providerLabel: "Google Lens (Chromium Proto)",
  });
}
