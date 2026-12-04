import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { OcrStructuredResult } from "../../src/lib/ocrWorkspace";
import {
  mapOcrCodeToAppleVisionLangs,
  mapOcrCodeToTesseractLang,
  normalizeHostPlatform,
  parseMacOsVisionJsonToStructuredOcr,
  parseTesseractListLangs,
  parseTesseractTsvToStructuredOcr,
  type NativeSubsystemCapability,
} from "../../src/lib/platform/crossPlatform";

const execFileAsync = promisify(execFile);

/**
 * macOS Apple Vision (`VNRecognizeTextRequest`) Swift runner.
 * Reads image path & comma-separated BCP-47 languages strictly from environment variables.
 * Emits normalized bottom-left Vision bounding boxes + per-word boxes + real confidence scores.
 */
const SWIFT_MACOS_VISION_OCR = String.raw`
import Foundation
import Vision
import ImageIO

let env = ProcessInfo.processInfo.environment
guard let imgPath = env["HIBI_OCR_IMG"], !imgPath.isEmpty else {
    fputs("Missing HIBI_OCR_IMG\n", stderr)
    exit(2)
}
let url = URL(fileURLWithPath: imgPath)
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cgImg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
    fputs("Failed to decode image for Vision OCR\n", stderr)
    exit(3)
}

let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.usesLanguageCorrection = true

let rawLangs = (env["HIBI_OCR_LANGS"] ?? "")
    .split(separator: ",")
    .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }

if !rawLangs.isEmpty {
    req.recognitionLanguages = rawLangs
} else if #available(macOS 13.0, *) {
    req.automaticallyDetectsLanguage = true
}

let handler = VNImageRequestHandler(cgImage: cgImg, options: [:])
do {
    try handler.perform([req])
} catch {
    fputs("Vision perform error: \(error.localizedDescription)\n", stderr)
    exit(4)
}

var linesOut: [[String: Any]] = []
for obs in req.results ?? [] {
    guard let top = obs.topCandidates(1).first else { continue }
    let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { continue }
    let box = obs.boundingBox

    var wordsOut: [[String: Any]] = []
    let fullStr = top.string
    var searchStart = fullStr.startIndex
    for tokenSub in fullStr.split(whereSeparator: { $0.isWhitespace }) {
        let token = String(tokenSub)
        if let range = fullStr.range(of: token, range: searchStart..<fullStr.endIndex) {
            searchStart = range.upperBound
            if let rectObs = try? top.boundingBox(for: range) {
                let wb = rectObs.boundingBox
                wordsOut.append([
                    "text": token,
                    "x": Double(wb.origin.x),
                    "y": Double(wb.origin.y),
                    "w": Double(wb.size.width),
                    "h": Double(wb.size.height),
                    "confidence": Double(top.confidence)
                ])
            }
        }
    }

    linesOut.append([
        "text": text,
        "x": Double(box.origin.x),
        "y": Double(box.origin.y),
        "w": Double(box.size.width),
        "h": Double(box.size.height),
        "confidence": Double(top.confidence),
        "words": wordsOut
    ])
}

let payload: [String: Any] = [
    "width": cgImg.width,
    "height": cgImg.height,
    "coordinateOrigin": "bottom-left",
    "lines": linesOut
]

if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
   let str = String(data: data, encoding: .utf8) {
    print(str)
}
`;

interface TesseractDiscovery {
  available: boolean;
  version: string | null;
  languages: string[];
  elapsedMs: number;
}

let cachedTesseract: { data: TesseractDiscovery; fetchedAt: number } | null = null;
let cachedMacVision: { available: boolean; version: string | null; fetchedAt: number } | null = null;
const PROBE_TTL_MS = 30_000;

async function probeLinuxTesseract(forceRefresh = false): Promise<TesseractDiscovery> {
  if (!forceRefresh && cachedTesseract && Date.now() - cachedTesseract.fetchedAt < PROBE_TTL_MS) {
    return cachedTesseract.data;
  }
  const started = Date.now();
  try {
    const { stdout: verOut } = await execFileAsync("tesseract", ["--version"], {
      timeout: 3000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
    const firstLine = verOut.split(/\r?\n/)[0]?.trim() || "tesseract";
    let languages: string[] = [];
    try {
      const { stdout: langOut } = await execFileAsync("tesseract", ["--list-langs"], {
        timeout: 3000,
        maxBuffer: 256 * 1024,
        windowsHide: true,
      });
      languages = parseTesseractListLangs(langOut);
    } catch {
      languages = [];
    }
    const data: TesseractDiscovery = {
      available: true,
      version: firstLine,
      languages,
      elapsedMs: Math.max(1, Date.now() - started),
    };
    cachedTesseract = { data, fetchedAt: Date.now() };
    return data;
  } catch {
    const data: TesseractDiscovery = {
      available: false,
      version: null,
      languages: [],
      elapsedMs: Math.max(1, Date.now() - started),
    };
    cachedTesseract = { data, fetchedAt: Date.now() };
    return data;
  }
}

async function probeMacOsVision(
  forceRefresh = false
): Promise<{ available: boolean; version: string | null; elapsedMs: number }> {
  if (!forceRefresh && cachedMacVision && Date.now() - cachedMacVision.fetchedAt < PROBE_TTL_MS) {
    return {
      available: cachedMacVision.available,
      version: cachedMacVision.version,
      elapsedMs: 1,
    };
  }
  const started = Date.now();
  try {
    const { stdout } = await execFileAsync("/usr/bin/swift", ["--version"], {
      timeout: 4000,
      maxBuffer: 256 * 1024,
    });
    const ver = stdout.split(/\r?\n/)[0]?.trim() || "Apple Vision";
    cachedMacVision = { available: true, version: ver, fetchedAt: Date.now() };
    return { available: true, version: ver, elapsedMs: Math.max(1, Date.now() - started) };
  } catch {
    cachedMacVision = { available: false, version: null, fetchedAt: Date.now() };
    return { available: false, version: null, elapsedMs: Math.max(1, Date.now() - started) };
  }
}

export async function probeNativeOcrCapability(
  forceRefresh = false
): Promise<NativeSubsystemCapability> {
  const platform = normalizeHostPlatform(process.platform);

  if (platform === "macos") {
    const mac = await probeMacOsVision(forceRefresh);
    return {
      id: "ocr",
      engineId: mac.available ? "macos-vision" : "tesseract-wasm",
      engineLabel: mac.available ? "macOS Vision (VNRecognizeTextRequest)" : "Tesseract WASM (Fallback)",
      status: mac.available ? "available" : "fallback",
      nativeAvailable: mac.available,
      version: mac.version,
      latencyMs: mac.elapsedMs,
      detail: mac.available
        ? "Native Apple Vision ready (real bounding boxes + confidence + language detection)."
        : "Swift/Vision CLI unavailable on host — automatic fallback to Tesseract WASM.",
      installHint: mac.available ? undefined : "xcode-select --install",
    };
  }

  if (platform === "linux") {
    const tess = await probeLinuxTesseract(forceRefresh);
    const usableLangs = tess.languages.filter((l) => l !== "osd");
    return {
      id: "ocr",
      engineId: tess.available ? "linux-tesseract" : "tesseract-wasm",
      engineLabel: tess.available ? "Linux Tesseract OCR (TSV)" : "Tesseract WASM (Fallback)",
      status: tess.available ? "available" : "fallback",
      nativeAvailable: tess.available,
      version: tess.version,
      itemCount: usableLangs.length,
      languages: usableLangs.slice(0, 32),
      latencyMs: tess.elapsedMs,
      detail: tess.available
        ? `${tess.version ?? "tesseract"} · ${usableLangs.length} installed language pack(s).`
        : "tesseract binary not found on system — using offline Tesseract WASM in browser.",
      installHint: tess.available
        ? undefined
        : "sudo apt install tesseract-ocr tesseract-ocr-por tesseract-ocr-eng",
    };
  }

  if (platform === "windows") {
    return {
      id: "ocr",
      engineId: "winrt",
      engineLabel: "Windows WinRT OCR",
      status: "available",
      nativeAvailable: true,
      detail: "Native Windows.Media.Ocr.OcrEngine (WinRT) with Tesseract WASM fallback.",
    };
  }

  return {
    id: "ocr",
    engineId: "tesseract-wasm",
    engineLabel: "Tesseract WASM",
    status: "fallback",
    nativeAvailable: false,
    detail: "Offline OCR via WebAssembly in the browser.",
  };
}

/**
 * Safely writes `imageBytes` to a unique temp file inside `os.tmpdir()`, executes `fn(filePath)`,
 * and guarantees cleanup in `finally`.
 */
async function withTempImageFile<T>(
  imageBytes: Buffer,
  ext: string,
  fn: (tmpPath: string) => Promise<T>
): Promise<T> {
  const safeExt = /^[a-z0-9]{2,5}$/i.test(ext) ? ext.toLowerCase() : "png";
  const tmpDir = os.tmpdir();
  const fileName = `hibi-ocr-${process.pid}-${crypto.randomUUID()}.${safeExt}`;
  const tmpPath = path.resolve(tmpDir, fileName);
  if (!tmpPath.startsWith(path.resolve(tmpDir) + path.sep)) {
    throw new Error("Temporary path is outside the safe directory.");
  }
  await fs.writeFile(tmpPath, imageBytes);
  try {
    return await fn(tmpPath);
  } finally {
    await fs.unlink(tmpPath).catch(() => {});
  }
}

function extFromMime(mimeType: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("webp")) return "webp";
  if (m.includes("bmp")) return "bmp";
  return "png";
}

export async function recognizeImageNativeOs(params: {
  imageBytes: Buffer;
  mimeType: string;
  ocrLangCode: string;
  imageWidth: number;
  imageHeight: number;
}): Promise<OcrStructuredResult | null> {
  const platform = normalizeHostPlatform(process.platform);
  const started = Date.now();
  const ext = extFromMime(params.mimeType);

  if (platform === "macos") {
    const mac = await probeMacOsVision();
    if (!mac.available) return null;

    const visionLangs = mapOcrCodeToAppleVisionLangs(params.ocrLangCode);
    return withTempImageFile(params.imageBytes, ext, async (tmpPath) => {
      const { stdout } = await execFileAsync("/usr/bin/swift", ["-e", SWIFT_MACOS_VISION_OCR], {
        timeout: 20_000,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...process.env,
          HIBI_OCR_IMG: tmpPath,
          HIBI_OCR_LANGS: visionLangs.join(","),
        },
      });
      const trimmed = stdout.trim();
      if (!trimmed) {
        throw new Error("Apple Vision returned empty output.");
      }
      return parseMacOsVisionJsonToStructuredOcr(trimmed, {
        languageCode: params.ocrLangCode,
        imageWidth: params.imageWidth,
        imageHeight: params.imageHeight,
        elapsedMs: Date.now() - started,
        providerId: "native",
        providerLabel: "System (macOS Vision)",
      });
    });
  }

  if (platform === "linux") {
    const tess = await probeLinuxTesseract();
    if (!tess.available) return null;

    const tessLang = mapOcrCodeToTesseractLang(params.ocrLangCode, tess.languages);
    return withTempImageFile(params.imageBytes, ext, async (tmpPath) => {
      const { stdout } = await execFileAsync(
        "tesseract",
        [tmpPath, "stdout", "-l", tessLang, "--oem", "1", "--psm", "3", "tsv"],
        {
          timeout: 20_000,
          maxBuffer: 8 * 1024 * 1024,
        }
      );
      return parseTesseractTsvToStructuredOcr(stdout, {
        languageCode: params.ocrLangCode,
        imageWidth: params.imageWidth,
        imageHeight: params.imageHeight,
        elapsedMs: Date.now() - started,
        providerId: "native",
        providerLabel: `System (Tesseract ${tessLang})`,
      });
    });
  }

  return null;
}
