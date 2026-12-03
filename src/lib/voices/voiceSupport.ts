import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  FALLBACK_BUILTIN_VOICES,
  buildVoiceDescriptor,
  dedupeAndSortVoices,
  normalizeBcp47Locale,
  parseRustNativeVoicesResponse,
  resolveBestVoiceForLanguage,
} from "./voiceCatalog";
import type {
  NativeVoiceDescriptor,
  NativeVoiceSpeakResult,
  NativeVoiceStatus,
  ServerVoicesResponse,
  VoiceDiscoveryInfo,
  VoicePreferences,
  VoiceSpeakHandle,
  VoiceSpeakRequest,
  VoiceSupportProvider,
} from "./voiceTypes";

interface TauriBridgeWindow {
  __TAURI_INTERNALS__?: { mock?: boolean };
  __TAURI__?: {
    core?: { invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
    event?: {
      listen?: <T>(
        event: string,
        cb: (ev: { event: string; payload: T }) => void
      ) => Promise<UnlistenFn>;
    };
  };
}

function getTauriBridgeWindow(): TauriBridgeWindow | null {
  if (typeof window === "undefined") return null;
  return window as unknown as TauriBridgeWindow;
}

function isRealTauriBridge(): boolean {
  const w = getTauriBridgeWindow();
  return Boolean(w?.__TAURI_INTERNALS__ && !w.__TAURI_INTERNALS__.mock);
}

function hasNativeTauriBridge(): boolean {
  const w = getTauriBridgeWindow();
  if (!w) return false;
  if (w.__TAURI_INTERNALS__ && !w.__TAURI_INTERNALS__.mock) return true;
  return typeof w.__TAURI__?.core?.invoke === "function";
}

async function invokeNativeTauri<T>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (isRealTauriBridge()) {
    return tauriInvoke<T>(cmd, args);
  }
  const mockInvoke = getTauriBridgeWindow()?.__TAURI__?.core?.invoke;
  if (mockInvoke) {
    return mockInvoke<T>(cmd, args);
  }
  throw new Error("Tauri native bridge unavailable");
}

async function listenNativeTauri<T>(
  event: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (isRealTauriBridge()) {
    return tauriListen<T>(event, (ev) => handler(ev.payload));
  }
  const mockListen = getTauriBridgeWindow()?.__TAURI__?.event?.listen;
  if (mockListen) {
    return mockListen<T>(event, (ev) => handler(ev.payload));
  }
  return () => {};
}

function isNativeOsOrigin(origin: NativeVoiceDescriptor["origin"]): boolean {
  return origin === "os-windows" || origin === "os-macos" || origin === "os-linux";
}

const DEFAULT_DISCOVERY_INFO: VoiceDiscoveryInfo = {
  engine: "VoiceSupport",
  backend: "builtin",
  nativeDiscovered: false,
  oneCoreCount: 0,
  sapi5Count: 0,
  elapsedMs: 0,
};

/**
 * Maps browser SpeechSynthesisVoice objects to canonical NativeVoiceDescriptor entries.
 */
function readWebSpeechVoices(): {
  descriptors: NativeVoiceDescriptor[];
  rawById: Map<string, SpeechSynthesisVoice>;
} {
  const rawById = new Map<string, SpeechSynthesisVoice>();
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return { descriptors: [], rawById };
  }
  const rawList = window.speechSynthesis.getVoices();
  const descriptors: NativeVoiceDescriptor[] = [];

  for (const voice of rawList) {
    const id = (voice.voiceURI || voice.name || "").trim();
    if (!id) continue;
    rawById.set(id, voice);
    descriptors.push(
      buildVoiceDescriptor({
        id,
        name: voice.name || id,
        locale: voice.lang || "en-US",
        localService: Boolean(voice.localService),
        isDefault: Boolean(voice.default),
        origin: "web-speech",
        category: "web-speech",
        providerLabel: voice.localService ? "Navegador / SO (Local)" : "Navegador (Neural)",
      })
    );
  }
  return { descriptors, rawById };
}

/**
 * Waits briefly for Chromium/Safari async `voiceschanged` if getVoices() starts empty.
 */
async function waitForWebSpeechVoices(timeoutMs = 600): Promise<void> {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  if (window.speechSynthesis.getVoices().length > 0) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.speechSynthesis.removeEventListener("voiceschanged", done);
      resolve();
    };
    window.speechSynthesis.addEventListener("voiceschanged", done);
    window.setTimeout(done, timeoutMs);
  });
}

/**
 * Subtle pleasant Web Audio confirmation chime fallback when running in a headless
 * browser environment where speechSynthesis has no system TTS backend attached.
 */
function playSoftAuditionFallback(
  pitchMultiplier: number,
  volume: number,
  onEnd?: () => void
): () => void {
  let stopped = false;
  let timer: number | null = null;
  let ctx: AudioContext | null = null;

  try {
    const AudioCtx =
      typeof window !== "undefined"
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (AudioCtx && volume > 0) {
      ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      const baseHz = Math.max(220, Math.min(880, 440 * pitchMultiplier));
      osc.frequency.setValueAtTime(baseHz, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(baseHz * 1.18, ctx.currentTime + 0.16);
      gain.gain.setValueAtTime(Math.min(0.08, volume * 0.08), ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.29);
    }
  } catch {
    // AudioContext blocked or unavailable in headless browser — still complete cleanly.
  }

  timer = window.setTimeout(() => {
    if (stopped) return;
    if (ctx) void ctx.close().catch(() => {});
    onEnd?.();
  }, 320);

  return () => {
    stopped = true;
    if (timer !== null) window.clearTimeout(timer);
    if (ctx) void ctx.close().catch(() => {});
  };
}

class HibiVoiceSupport implements VoiceSupportProvider {
  readonly providerId = "hibi-voice-support";
  readonly label = "Hibi VoiceSupport (Rust SAPI + Web Speech)";

  private cachedVoices: NativeVoiceDescriptor[] = [];
  private rawWebVoices = new Map<string, SpeechSynthesisVoice>();
  private lastSourceLabel = "VoiceSupport";
  private discoveryInfo: VoiceDiscoveryInfo = { ...DEFAULT_DISCOVERY_INFO };
  private activeStopFn: (() => void) | null = null;
  private activeNativeVoiceId: string | null = null;

  isSupported(): boolean {
    return typeof window !== "undefined";
  }

  getSourceLabel(): string {
    return this.lastSourceLabel;
  }

  getDiscoveryInfo(): VoiceDiscoveryInfo {
    return { ...this.discoveryInfo };
  }

  getLocalStatus(): NativeVoiceStatus {
    return {
      isSpeaking: this.activeStopFn !== null,
      activeVoiceId: this.activeNativeVoiceId,
      backend: this.discoveryInfo.backend,
      cachedCount: this.cachedVoices.length,
    };
  }

  async listVoices(options?: { forceRefresh?: boolean }): Promise<NativeVoiceDescriptor[]> {
    if (!options?.forceRefresh && this.cachedVoices.length > 0) {
      return this.cachedVoices;
    }

    await waitForWebSpeechVoices(500);
    const web = readWebSpeechVoices();
    this.rawWebVoices = web.rawById;

    // 1. Desktop Tauri runtime: prefer zero-subprocess Rust COM SAPI / OneCore / OS discovery
    if (hasNativeTauriBridge()) {
      try {
        const raw = await invokeNativeTauri<unknown>("list_native_voices", {
          forceRefresh: Boolean(options?.forceRefresh),
        });
        const rustPayload = parseRustNativeVoicesResponse(raw);
        if (rustPayload && rustPayload.voices.length > 0) {
          const merged = dedupeAndSortVoices([...rustPayload.voices, ...web.descriptors]);
          this.discoveryInfo = {
            engine: rustPayload.engine,
            backend: rustPayload.backend ?? "rust-sapi-com",
            nativeDiscovered: rustPayload.nativeDiscovered,
            oneCoreCount: rustPayload.oneCoreCount ?? 0,
            sapi5Count: rustPayload.sapi5Count ?? 0,
            elapsedMs: rustPayload.elapsedMs ?? 0,
          };
          this.lastSourceLabel =
            web.descriptors.length > 0
              ? `${rustPayload.engine} + Web Speech`
              : rustPayload.engine;
          this.cachedVoices = merged;
          return merged;
        }
      } catch {
        // Fall through to HTTP / Web Speech discovery if Rust bridge fails
      }
    }

    // 2. Web / server fallback: query Express `/api/voices` host OS discovery
    let serverPayload: ServerVoicesResponse | null = null;
    try {
      const qs = options?.forceRefresh ? "?refresh=1" : "";
      const res = await fetch(`/api/voices${qs}`);
      if (res.ok) {
        const raw: unknown = await res.json();
        serverPayload = parseRustNativeVoicesResponse(raw);
      }
    } catch {
      // Offline or static runtime without Express server
    }

    const serverVoices = serverPayload?.voices ?? [];
    const serverEngine = serverPayload?.engine ?? "";
    const serverNative = Boolean(serverPayload?.nativeDiscovered);

    let merged: NativeVoiceDescriptor[];
    if (web.descriptors.length > 0 && serverNative) {
      merged = dedupeAndSortVoices([...serverVoices, ...web.descriptors]);
      this.lastSourceLabel = `${serverEngine} + Web Speech`;
      this.discoveryInfo = {
        engine: serverEngine || "SO Nativo",
        backend: serverPayload?.backend ?? "server-os",
        nativeDiscovered: true,
        oneCoreCount: serverPayload?.oneCoreCount ?? 0,
        sapi5Count: serverPayload?.sapi5Count ?? 0,
        elapsedMs: serverPayload?.elapsedMs ?? 0,
      };
    } else if (web.descriptors.length > 0) {
      merged = dedupeAndSortVoices(web.descriptors);
      this.lastSourceLabel = "Web Speech / SO Nativo";
      this.discoveryInfo = {
        engine: "Web Speech API",
        backend: "web-speech",
        nativeDiscovered: true,
        oneCoreCount: 0,
        sapi5Count: 0,
        elapsedMs: serverPayload?.elapsedMs ?? 0,
      };
    } else if (serverVoices.length > 0) {
      merged = dedupeAndSortVoices(serverVoices);
      this.lastSourceLabel = serverEngine || "VoiceSupport Local";
      this.discoveryInfo = {
        engine: serverEngine || "VoiceSupport Local",
        backend: serverPayload?.backend ?? (serverNative ? "server-os" : "builtin"),
        nativeDiscovered: serverNative,
        oneCoreCount: serverPayload?.oneCoreCount ?? 0,
        sapi5Count: serverPayload?.sapi5Count ?? 0,
        elapsedMs: serverPayload?.elapsedMs ?? 0,
      };
    } else {
      merged = dedupeAndSortVoices(FALLBACK_BUILTIN_VOICES);
      this.lastSourceLabel = "VoiceSupport Local";
      this.discoveryInfo = { ...DEFAULT_DISCOVERY_INFO };
    }

    this.cachedVoices = merged;
    return merged;
  }

  async speakWithPreferences(
    request: Omit<VoiceSpeakRequest, "rate" | "pitch" | "volume"> & {
      prefs: VoicePreferences;
    }
  ): Promise<VoiceSpeakHandle> {
    const voices = await this.listVoices();
    const resolved = resolveBestVoiceForLanguage(
      voices,
      request.langCode,
      request.prefs,
      request.voiceId
    );
    const baseRate = request.prefs.rate;
    const rate = request.slower ? Math.max(0.5, Number((baseRate * 0.78).toFixed(2))) : baseRate;

    return this.speak({
      text: request.text,
      langCode: resolved?.locale || request.langCode,
      voiceId: resolved?.id ?? request.voiceId,
      rate,
      pitch: request.prefs.pitch,
      volume: request.prefs.volume,
      onEnd: request.onEnd,
      onError: request.onError,
    });
  }

  async speak(request: VoiceSpeakRequest): Promise<VoiceSpeakHandle> {
    this.stop();

    const text = request.text.trim();
    if (!text) {
      request.onEnd?.();
      return { voice: null, engine: "simulated", stop: () => {} };
    }

    const voices = await this.listVoices();
    const targetVoice =
      (request.voiceId ? voices.find((v) => v.id === request.voiceId) : null) ??
      voices[0] ??
      null;

    const rate = Math.min(2.0, Math.max(0.5, request.rate ?? 1.0));
    const pitch = Math.min(2.0, Math.max(0.5, request.pitch ?? 1.0));
    const volume = Math.min(1.0, Math.max(0.0, request.volume ?? 1.0));

    const hasWebSpeechVoices =
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      window.speechSynthesis.getVoices().length > 0;

    // 1. Desktop Tauri runtime: route OS native voices (SAPI 5 / OneCore / AVSpeech / eSpeak) directly to Rust
    const shouldUseRustNative =
      hasNativeTauriBridge() &&
      ((targetVoice !== null && isNativeOsOrigin(targetVoice.origin)) || !hasWebSpeechVoices);

    if (shouldUseRustNative) {
      let finished = false;
      let unlisten: UnlistenFn | null = null;

      const cleanup = () => {
        if (unlisten) {
          const fn = unlisten;
          unlisten = null;
          fn();
        }
      };

      const finish = () => {
        if (finished) return;
        finished = true;
        cleanup();
        if (this.activeStopFn === stopHandle) {
          this.activeStopFn = null;
        }
        this.activeNativeVoiceId = null;
        request.onEnd?.();
      };

      const stopHandle = () => {
        finished = true;
        cleanup();
        this.activeNativeVoiceId = null;
        void invokeNativeTauri("stop_native_voice").catch(() => {});
      };

      try {
        unlisten = await listenNativeTauri<unknown>("hibi://native-voice-ended", () => {
          finish();
        });
        const res = await invokeNativeTauri<NativeVoiceSpeakResult>("speak_native_voice", {
          request: {
            text,
            voiceId: targetVoice?.id ?? request.voiceId ?? null,
            langCode: targetVoice?.locale ?? request.langCode ?? null,
            rate,
            pitch,
            volume,
          },
        });
        if (res && res.spoken) {
          this.activeNativeVoiceId = res.voiceId ?? targetVoice?.id ?? null;
          this.activeStopFn = stopHandle;
          return {
            voice: targetVoice,
            engine: "rust-sapi",
            stop: stopHandle,
          };
        }
        cleanup();
      } catch {
        cleanup();
        // Fall through to server OS audio / Web Speech / soft audition chime
      }
    }

    // 1b. Web / server mode: synthesize real host OS WAV (macOS `say` / Linux `espeak-ng`)
    const shouldTryServerOsAudio =
      !hasNativeTauriBridge() &&
      typeof window !== "undefined" &&
      ((targetVoice !== null &&
        (targetVoice.origin === "os-macos" || targetVoice.origin === "os-linux")) ||
        !hasWebSpeechVoices);

    if (shouldTryServerOsAudio) {
      const controller = new AbortController();
      try {
        const resp = await fetch("/api/voices/speak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            voiceId: targetVoice?.id ?? request.voiceId ?? undefined,
            langCode: targetVoice?.locale ?? request.langCode ?? undefined,
            rate,
            pitch,
            volume,
          }),
          signal: controller.signal,
        });
        if (resp.ok && (resp.headers.get("content-type") ?? "").includes("audio/")) {
          const blob = await resp.blob();
          const objectUrl = URL.createObjectURL(blob);
          const audio = new Audio(objectUrl);
          audio.volume = volume;

          let finished = false;
          const cleanupUrl = () => {
            URL.revokeObjectURL(objectUrl);
          };
          const finish = () => {
            if (finished) return;
            finished = true;
            cleanupUrl();
            if (this.activeStopFn === stopHandle) {
              this.activeStopFn = null;
            }
            this.activeNativeVoiceId = null;
            request.onEnd?.();
          };
          const stopHandle = () => {
            finished = true;
            controller.abort();
            audio.pause();
            audio.src = "";
            cleanupUrl();
            this.activeNativeVoiceId = null;
          };

          audio.onended = finish;
          audio.onerror = finish;
          this.activeNativeVoiceId = targetVoice?.id ?? null;
          this.activeStopFn = stopHandle;
          await audio.play();
          return {
            voice: targetVoice,
            engine: "os-audio",
            stop: stopHandle,
          };
        }
      } catch {
        // Server OS TTS unavailable or autoplay blocked — fall through to Web Speech / soft chime
      }
    }

    // 2. Browser Web Speech API
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      const rawWeb =
        (targetVoice ? this.rawWebVoices.get(targetVoice.id) : undefined) ??
        (targetVoice
          ? window.speechSynthesis
              .getVoices()
              .find(
                (v) =>
                  v.voiceURI === targetVoice.id ||
                  v.name === targetVoice.name ||
                  normalizeBcp47Locale(v.lang) === targetVoice.locale
              )
          : undefined);

      // Only invoke real Web Speech if browser actually exposes at least one usable voice
      if (rawWeb || window.speechSynthesis.getVoices().length > 0) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        if (rawWeb) {
          utter.voice = rawWeb;
          utter.lang = rawWeb.lang;
        } else if (request.langCode && request.langCode !== "auto") {
          utter.lang = normalizeBcp47Locale(request.langCode);
        }
        utter.rate = rate;
        utter.pitch = pitch;
        utter.volume = volume;

        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          if (this.activeStopFn === stopHandle) {
            this.activeStopFn = null;
          }
          this.activeNativeVoiceId = null;
          request.onEnd?.();
        };

        utter.onend = finish;
        utter.onerror = (ev) => {
          if (finished) return;
          finished = true;
          if (this.activeStopFn === stopHandle) {
            this.activeStopFn = null;
          }
          this.activeNativeVoiceId = null;
          // "canceled" / "interrupted" are normal stop transitions
          if (ev.error === "canceled" || ev.error === "interrupted") {
            request.onEnd?.();
          } else {
            request.onError?.(`Native speech synthesis failed (${ev.error}).`);
          }
        };

        const stopHandle = () => {
          finished = true;
          this.activeNativeVoiceId = null;
          window.speechSynthesis.cancel();
        };

        this.activeNativeVoiceId = targetVoice?.id ?? null;
        this.activeStopFn = stopHandle;
        window.speechSynthesis.speak(utter);

        return {
          voice: targetVoice,
          engine: "web-speech",
          stop: stopHandle,
        };
      }
    }

    // 3. Headless / no-Web-Speech-voices graceful audition fallback
    this.activeNativeVoiceId = targetVoice?.id ?? null;
    const stopFallback = playSoftAuditionFallback(pitch, volume, () => {
      if (this.activeStopFn === stopFallback) {
        this.activeStopFn = null;
      }
      this.activeNativeVoiceId = null;
      request.onEnd?.();
    });
    this.activeStopFn = stopFallback;

    return {
      voice: targetVoice,
      engine: "simulated",
      stop: stopFallback,
    };
  }

  stop(): void {
    this.activeNativeVoiceId = null;
    if (this.activeStopFn) {
      const fn = this.activeStopFn;
      this.activeStopFn = null;
      fn();
    }
    if (hasNativeTauriBridge()) {
      void invokeNativeTauri("stop_native_voice").catch(() => {});
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  onVoicesChanged(listener: () => void): () => void {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return () => {};
    }
    const handler = () => {
      this.cachedVoices = [];
      listener();
    };
    window.speechSynthesis.addEventListener("voiceschanged", handler);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", handler);
    };
  }
}

export const voiceSupport = new HibiVoiceSupport();
