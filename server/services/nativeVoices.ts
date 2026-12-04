import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  FALLBACK_BUILTIN_VOICES,
  dedupeAndSortVoices,
  parseEspeakNgVoices,
  parseMacOsSayVoices,
  parseWindowsSapiVoices,
} from "../../src/lib/voices/voiceCatalog";
import type {
  NativeVoiceDescriptor,
  ServerVoicesResponse,
  VoiceDiscoveryBackend,
} from "../../src/lib/voices/voiceTypes";
import {
  buildLinuxEspeakArgs,
  buildMacOsSayArgs,
  normalizeHostPlatform,
  type NativeSubsystemCapability,
} from "../../src/lib/platform/crossPlatform";

const execFileAsync = promisify(execFile);

interface CachedDiscovery {
  response: ServerVoicesResponse;
  ts: number;
}

let cached: CachedDiscovery | null = null;
const CACHE_TTL_MS = 30_000;

async function safeExec(cmd: string, args: string[], timeoutMs = 4500): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

/**
 * Web-server fallback for Windows (when running Express outside Tauri desktop).
 * In Tauri desktop, real SAPI 5 + OneCore discovery runs in-process in Rust COM
 * (`src-tauri/src/native_voices.rs`) with zero PowerShell overhead.
 */
async function discoverWindowsVoicesWebFallback(): Promise<NativeVoiceDescriptor[]> {
  const psScript = [
    "$list = @();",
    "foreach ($entry in @(",
    "  @{ Path='HKLM:\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices\\Tokens'; Cat='onecore' },",
    "  @{ Path='HKLM:\\SOFTWARE\\Microsoft\\Speech\\Voices\\Tokens'; Cat='sapi5' }",
    ")) {",
    "  if (Test-Path $entry.Path) {",
    "    Get-ChildItem $entry.Path -ErrorAction SilentlyContinue | ForEach-Object {",
    "      $a = Get-ItemProperty (Join-Path $_.PSPath 'Attributes') -ErrorAction SilentlyContinue;",
    "      $name = if ($a -and $a.Name) { $a.Name } else { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).'(default)' };",
    "      if ($name) {",
    "        $list += [PSCustomObject]@{ Id=$_.Name; Name=$name; Language=$a.Language; Gender=$a.Gender; Vendor=$a.Vendor; Age=$a.Age; Category=$entry.Cat }",
    "      }",
    "    }",
    "  }",
    "}",
    "$list | ConvertTo-Json -Compress",
  ].join(" ");
  const stdout = await safeExec("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    psScript,
  ]);
  if (!stdout) return [];
  return parseWindowsSapiVoices(stdout);
}

async function discoverMacOsVoices(): Promise<NativeVoiceDescriptor[]> {
  const stdout = await safeExec("say", ["-v", "?"]);
  if (!stdout) return [];
  return parseMacOsSayVoices(stdout);
}

async function discoverLinuxVoices(): Promise<{
  voices: NativeVoiceDescriptor[];
  binary: "espeak-ng" | "espeak" | null;
}> {
  const espeakNg = await safeExec("espeak-ng", ["--voices"]);
  if (espeakNg) {
    const parsed = parseEspeakNgVoices(espeakNg);
    if (parsed.length > 0) return { voices: parsed, binary: "espeak-ng" };
  }
  const espeak = await safeExec("espeak", ["--voices"]);
  if (espeak) {
    const parsed = parseEspeakNgVoices(espeak);
    if (parsed.length > 0) return { voices: parsed, binary: "espeak" };
  }
  return { voices: [], binary: null };
}

/**
 * Discovers real OS voices in web-server mode (Windows SAPI/OneCore, macOS `say`, or Linux `espeak-ng`).
 * On Tauri desktop, discovery runs natively inside Rust (`src-tauri/src/native_voices.rs`).
 */
export async function discoverHostOsVoices(forceRefresh = false): Promise<ServerVoicesResponse> {
  if (!forceRefresh && cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.response;
  }

  const started = performance.now();
  const platform = process.platform;
  let discovered: NativeVoiceDescriptor[] = [];
  let engine = "VoiceSupport Built-in";
  let backend: VoiceDiscoveryBackend = "builtin";

  if (platform === "win32") {
    discovered = await discoverWindowsVoicesWebFallback();
    if (discovered.length > 0) {
      engine = "Windows SAPI 5 / OneCore (Web Host)";
      backend = "server-os";
    }
  } else if (platform === "darwin") {
    discovered = await discoverMacOsVoices();
    if (discovered.length > 0) {
      engine = "macOS AVSpeech (say)";
      backend = "server-os";
    }
  } else {
    const linux = await discoverLinuxVoices();
    discovered = linux.voices;
    if (discovered.length > 0) {
      engine = linux.binary === "espeak" ? "Linux eSpeak" : "Linux eSpeak-NG";
      backend = "server-os";
    }
  }

  const nativeDiscovered = discovered.length > 0;
  const finalVoices = nativeDiscovered
    ? dedupeAndSortVoices(discovered)
    : dedupeAndSortVoices(FALLBACK_BUILTIN_VOICES);

  const oneCoreCount = finalVoices.filter((v) => v.category === "onecore").length;
  const sapi5Count = finalVoices.filter((v) => v.category === "sapi5").length;

  const response: ServerVoicesResponse = {
    platform,
    engine,
    backend,
    nativeDiscovered,
    oneCoreCount,
    sapi5Count,
    elapsedMs: Math.max(0, Math.round(performance.now() - started)),
    voices: finalVoices,
  };

  cached = { response, ts: Date.now() };
  return response;
}

export interface NativeVoiceSynthesizeOptions {
  text: string;
  voiceId?: string | null;
  voiceName?: string | null;
  langCode?: string | null;
  rate?: number;
  pitch?: number;
  volume?: number;
}

export interface NativeVoiceSynthesizeResult {
  wav: Buffer;
  engine: string;
}

/**
 * Synthesizes real host OS audio (`audio/wav`) on macOS (`say -o`) or Linux (`espeak-ng --stdout` / `espeak --stdout`),
 * enabling web-mode playback of native OS voices with rate, pitch, and volume control.
 */
export async function synthesizeNativeVoiceWav(
  opts: NativeVoiceSynthesizeOptions
): Promise<NativeVoiceSynthesizeResult | null> {
  const cleanText = opts.text.trim();
  if (!cleanText) return null;

  const platform = normalizeHostPlatform(process.platform);

  if (platform === "macos") {
    const tmpDir = os.tmpdir();
    const tmpWav = path.resolve(tmpDir, `hibi-say-${process.pid}-${crypto.randomUUID()}.wav`);
    if (!tmpWav.startsWith(path.resolve(tmpDir) + path.sep)) {
      throw new Error("Invalid temporary audio path.");
    }

    const voiceName =
      opts.voiceName?.trim() ||
      (opts.voiceId?.startsWith("macos:") ? opts.voiceId.split(":")[1] : undefined) ||
      null;

    const args = buildMacOsSayArgs({
      text: cleanText,
      voiceName,
      rate: opts.rate,
      pitch: opts.pitch,
      volume: opts.volume,
      outputWavPath: tmpWav,
    });

    try {
      await execFileAsync("say", args, {
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const wav = await fs.readFile(tmpWav);
      if (wav.byteLength > 44) {
        return { wav, engine: "macOS say" };
      }
      return null;
    } catch {
      return null;
    } finally {
      await fs.unlink(tmpWav).catch(() => {});
    }
  }

  if (platform === "linux") {
    const args = buildLinuxEspeakArgs({
      text: cleanText,
      voiceId: opts.voiceId,
      langCode: opts.langCode,
      rate: opts.rate,
      pitch: opts.pitch,
      volume: opts.volume,
      stdoutWav: true,
    });

    for (const bin of ["espeak-ng", "espeak"] as const) {
      try {
        const { stdout } = await execFileAsync(bin, args, {
          timeout: 15_000,
          maxBuffer: 12 * 1024 * 1024,
          encoding: "buffer",
        });
        if (Buffer.isBuffer(stdout) && stdout.byteLength > 44) {
          return {
            wav: stdout,
            engine: bin === "espeak-ng" ? "Linux eSpeak-NG" : "Linux eSpeak",
          };
        }
      } catch {
        // Try next binary
      }
    }
    return null;
  }

  return null;
}

export async function probeNativeTtsCapability(
  forceRefresh = false
): Promise<NativeSubsystemCapability> {
  const platform = normalizeHostPlatform(process.platform);
  const discovery = await discoverHostOsVoices(forceRefresh);

  if (platform === "macos") {
    return {
      id: "tts",
      engineId: discovery.nativeDiscovered ? "macos-say" : "web-speech",
      engineLabel: discovery.nativeDiscovered ? "macOS AVSpeech / say" : "Web Speech API (Fallback)",
      status: discovery.nativeDiscovered ? "available" : "fallback",
      nativeAvailable: discovery.nativeDiscovered,
      itemCount: discovery.nativeDiscovered ? discovery.voices.length : 0,
      latencyMs: discovery.elapsedMs ?? 0,
      detail: discovery.nativeDiscovered
        ? `${discovery.voices.length} native macOS voice(s) available via say.`
        : "say command unavailable — using browser Web Speech API.",
    };
  }

  if (platform === "linux") {
    return {
      id: "tts",
      engineId: discovery.nativeDiscovered ? "linux-espeak" : "web-speech",
      engineLabel: discovery.nativeDiscovered ? discovery.engine : "Web Speech API (Fallback)",
      status: discovery.nativeDiscovered ? "available" : "fallback",
      nativeAvailable: discovery.nativeDiscovered,
      itemCount: discovery.nativeDiscovered ? discovery.voices.length : 0,
      latencyMs: discovery.elapsedMs ?? 0,
      detail: discovery.nativeDiscovered
        ? `${discovery.engine} active · ${discovery.voices.length} offline voice(s).`
        : "espeak-ng/espeak not found on system — using Web Speech API / fallback audio synthesis.",
      installHint: discovery.nativeDiscovered ? undefined : "sudo apt install espeak-ng",
    };
  }

  if (platform === "windows") {
    return {
      id: "tts",
      engineId: discovery.nativeDiscovered ? "windows-sapi-onecore" : "web-speech",
      engineLabel: discovery.nativeDiscovered ? "Windows SAPI 5 + OneCore" : "Web Speech API",
      status: discovery.nativeDiscovered ? "available" : "fallback",
      nativeAvailable: discovery.nativeDiscovered,
      itemCount: discovery.nativeDiscovered ? discovery.voices.length : 0,
      latencyMs: discovery.elapsedMs ?? 0,
      detail: discovery.nativeDiscovered
        ? `${discovery.voices.length} voice(s) (${discovery.oneCoreCount ?? 0} OneCore + ${discovery.sapi5Count ?? 0} SAPI5).`
        : "Using browser Web Speech API.",
    };
  }

  return {
    id: "tts",
    engineId: "web-speech",
    engineLabel: "Web Speech API",
    status: "fallback",
    nativeAvailable: false,
    detail: "Synthesis via Web Speech API.",
  };
}
