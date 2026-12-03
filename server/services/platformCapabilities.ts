import os from "node:os";
import {
  normalizeHostPlatform,
  type PlatformCapabilitiesSnapshot,
} from "../../src/lib/platform/crossPlatform";
import { probeNativeOcrCapability } from "./crossPlatformOcr";
import { probeNativeSpellcheckCapability } from "./crossPlatformSpellcheck";
import { probeNativeTtsCapability } from "./nativeVoices";

const CACHE_TTL_MS = 30_000;
let cachedSnapshot: { data: PlatformCapabilitiesSnapshot; fetchedAt: number } | null = null;

export async function getPlatformCapabilities(
  forceRefresh = false
): Promise<PlatformCapabilitiesSnapshot> {
  if (!forceRefresh && cachedSnapshot && Date.now() - cachedSnapshot.fetchedAt < CACHE_TTL_MS) {
    return cachedSnapshot.data;
  }

  const [ocr, tts, spellcheck] = await Promise.all([
    probeNativeOcrCapability(forceRefresh),
    probeNativeTtsCapability(forceRefresh),
    probeNativeSpellcheckCapability(forceRefresh),
  ]);

  const snapshot: PlatformCapabilitiesSnapshot = {
    platform: normalizeHostPlatform(process.platform),
    arch: process.arch,
    osRelease: os.release(),
    runtime: "node-server",
    checkedAt: new Date().toISOString(),
    ocr,
    tts,
    spellcheck,
  };

  cachedSnapshot = { data: snapshot, fetchedAt: Date.now() };
  return snapshot;
}
