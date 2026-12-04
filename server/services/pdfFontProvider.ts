import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resilientFetch, type FetchLike } from "../../src/lib/resilience/retryPolicy";

export const PDF_FONT_IDS = [
  "latin-regular",
  "latin-bold",
  "latin-italic",
  "cjk-jp",
  "cjk-sc",
  "cjk-kr",
  "arabic",
  "hebrew",
  "thai",
  "devanagari",
] as const;

export type PdfFontId = (typeof PDF_FONT_IDS)[number];

interface FontSourceSpec {
  id: PdfFontId;
  cacheFileName: string;
  localCandidates: readonly string[];
  remoteUrl?: string;
}

const FONT_SOURCE_SPECS: Readonly<Record<PdfFontId, FontSourceSpec>> = {
  "latin-regular": {
    id: "latin-regular",
    cacheFileName: "NotoSans-Regular.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosans/NotoSans%5Bwdth%2Cwght%5D.ttf",
  },
  "latin-bold": {
    id: "latin-bold",
    cacheFileName: "NotoSans-Bold.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosans/NotoSans%5Bwdth%2Cwght%5D.ttf",
  },
  "latin-italic": {
    id: "latin-italic",
    cacheFileName: "NotoSans-Italic.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSans-Italic.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosans/NotoSans-Italic%5Bwdth%2Cwght%5D.ttf",
  },
  "cjk-jp": {
    id: "cjk-jp",
    cacheFileName: "NotoSansJP-wght.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSansJP-Regular.ttf",
      "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansjp/NotoSansJP%5Bwght%5D.ttf",
  },
  "cjk-sc": {
    id: "cjk-sc",
    cacheFileName: "NotoSansSC-wght.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf",
  },
  "cjk-kr": {
    id: "cjk-kr",
    cacheFileName: "NotoSansKR-wght.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSansKR-Regular.ttf",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanskr/NotoSansKR%5Bwght%5D.ttf",
  },
  arabic: {
    id: "arabic",
    cacheFileName: "NotoSansArabic-Regular.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf",
      "/usr/share/fonts/truetype/noto/NotoNaskhArabic-Regular.ttf",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansarabic/NotoSansArabic%5Bwdth%2Cwght%5D.ttf",
  },
  hebrew: {
    id: "hebrew",
    cacheFileName: "NotoSansHebrew-Regular.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSansHebrew-Regular.ttf",
      "/usr/share/fonts/truetype/noto/NotoRashiHebrew-Regular.ttf",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanshebrew/NotoSansHebrew%5Bwdth%2Cwght%5D.ttf",
  },
  thai: {
    id: "thai",
    cacheFileName: "NotoSansThai-Regular.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSansThai-Regular.ttf",
      "/usr/share/fonts/truetype/noto/NotoLoopedThai-Regular.ttf",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansthai/NotoSansThai%5Bwdth%2Cwght%5D.ttf",
  },
  devanagari: {
    id: "devanagari",
    cacheFileName: "NotoSansDevanagari-Regular.ttf",
    localCandidates: [
      "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf",
    ],
    remoteUrl: "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansdevanagari/NotoSansDevanagari%5Bwdth%2Cwght%5D.ttf",
  },
};

const MAX_FONT_BYTES = 26 * 1024 * 1024;
const FONT_CACHE_DIR = path.join(os.tmpdir(), "hibi-pdf-fonts");

const memoryCache = new Map<PdfFontId, Uint8Array>();
const inFlightLoads = new Map<PdfFontId, Promise<Uint8Array | null>>();

export function isPdfFontId(value: string): value is PdfFontId {
  return (PDF_FONT_IDS as readonly string[]).includes(value);
}

/**
 * Validates that a binary payload starts with a TrueType (`00 01 00 00` or `true`) header
 * compatible with `@pdf-lib/fontkit` subsetting.
 */
export function isTrueTypeFontBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_FONT_BYTES) return false;
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];
  const isSfntTtf = b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00;
  const isAppleTrue = b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65; // 'true'
  return isSfntTtf || isAppleTrue;
}

function readValidTtfFromDisk(filePath: string): Uint8Array | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 12 || stat.size > MAX_FONT_BYTES) return null;
    const buf = fs.readFileSync(filePath);
    const arr = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    return isTrueTypeFontBytes(arr) ? new Uint8Array(arr) : null;
  } catch {
    return null;
  }
}

function writeCacheSafely(cachePath: string, bytes: Uint8Array): void {
  try {
    fs.mkdirSync(FONT_CACHE_DIR, { recursive: true });
    const resolved = path.resolve(cachePath);
    if (!resolved.startsWith(path.resolve(FONT_CACHE_DIR) + path.sep)) return;
    const tmpPath = `${resolved}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, bytes);
    fs.renameSync(tmpPath, resolved);
  } catch {
    // Non-fatal: memory cache still serves the font
  }
}

export async function resolveServerPdfFontBytes(
  fontId: PdfFontId,
  options: {
    assetsDir?: string;
    fetchImpl?: FetchLike;
    allowRemoteFetch?: boolean;
  } = {}
): Promise<Uint8Array | null> {
  const cachedMem = memoryCache.get(fontId);
  if (cachedMem) return cachedMem;

  const existingPromise = inFlightLoads.get(fontId);
  if (existingPromise) return existingPromise;

  const spec = FONT_SOURCE_SPECS[fontId];

  const loadPromise = (async (): Promise<Uint8Array | null> => {
    try {
      // 1. Optional bundled assets/fonts/<file>
      if (options.assetsDir) {
        const fontsBase = path.resolve(options.assetsDir, "fonts");
        const candidate = path.resolve(fontsBase, spec.cacheFileName);
        if (candidate.startsWith(fontsBase + path.sep)) {
          const bundled = readValidTtfFromDisk(candidate);
          if (bundled) {
            memoryCache.set(fontId, bundled);
            return bundled;
          }
        }
      }

      // 2. Local system TrueType fonts (instant & 100% offline)
      for (const localPath of spec.localCandidates) {
        const local = readValidTtfFromDisk(localPath);
        if (local) {
          memoryCache.set(fontId, local);
          return local;
        }
      }

      // 3. Previously fetched temp disk cache
      const diskCachePath = path.join(FONT_CACHE_DIR, spec.cacheFileName);
      const fromDiskCache = readValidTtfFromDisk(diskCachePath);
      if (fromDiskCache) {
        memoryCache.set(fontId, fromDiskCache);
        return fromDiskCache;
      }

      // 4. Pinned official Google Fonts TrueType fetch (single-flight + cached to disk)
      if (options.allowRemoteFetch === false || !spec.remoteUrl) {
        return null;
      }

      const fetched = await resilientFetch(
        spec.remoteUrl,
        {
          method: "GET",
          headers: { Accept: "application/octet-stream, font/ttf, */*" },
        },
        {
          fetchImpl: options.fetchImpl,
          policy: {
            timeoutMs: 25_000,
            maxRetries: 1,
            baseBackoffMs: 500,
            maxBackoffMs: 2_000,
            circuitBreakerEnabled: false,
          },
          pacerKey: "google-fonts-ttf",
        }
      );

      if (!fetched.response.ok) return null;
      const arrBuf = await fetched.response.arrayBuffer();
      const downloaded = new Uint8Array(arrBuf);
      if (!isTrueTypeFontBytes(downloaded)) return null;

      memoryCache.set(fontId, downloaded);
      writeCacheSafely(diskCachePath, downloaded);
      return downloaded;
    } catch {
      return null;
    } finally {
      inFlightLoads.delete(fontId);
    }
  })();

  inFlightLoads.set(fontId, loadPromise);
  return loadPromise;
}
