import type { AiServiceConfig } from "@/types/ai";
import { runAiStt } from "@/lib/aiEngine";
import {
  VadStateMachine,
  buildDeepgramLiveWsUrl,
  downsampleFloat32To16kPcm16,
  encodeFloat32To16kWavBytes,
  parseDeepgramLiveMessage,
  type VadSensitivity,
} from "./liveCaptionsEngine";

export interface LiveAudioTelemetry {
  rms: number;
  dbFs: number;
  thresholdRms: number;
  noiseFloorRms: number;
  vadState: "silence" | "speech";
  bars: number[];
  isTranscribing: boolean;
}

export interface LiveTranscriptEmission {
  segmentId: string;
  text: string;
  isFinal: boolean;
  startedAtMs: number;
  endedAtMs: number;
  engineLabel: string;
  confidence?: number;
}

export interface LivePipelineCallbacks {
  onTelemetry: (telemetry: LiveAudioTelemetry) => void;
  onTranscript: (emission: LiveTranscriptEmission) => void;
  onError: (message: string) => void;
  onStreamEnded: () => void;
}

export interface LiveDemoUtterance {
  text: string;
  durationMs: number;
  pauseAfterMs: number;
}

export interface LiveDemoScene {
  id: "jp-stream" | "en-meeting";
  fromLang: string;
  utterances: LiveDemoUtterance[];
}

export const LIVE_CAPTION_DEMO_SCENES: Record<LiveDemoScene["id"], LiveDemoScene> = {
  "jp-stream": {
    id: "jp-stream",
    fromLang: "ja",
    utterances: [
      {
        text: "みなさんこんばんは、今夜のライブ配信へようこそ！",
        durationMs: 1850,
        pauseAfterMs: 750,
      },
      {
        text: "今日は新しいアクションRPGのボス戦に挑戦してみます。",
        durationMs: 2100,
        pauseAfterMs: 800,
      },
      {
        text: "あっ、敵の攻撃パターンが第二形態に変わりましたね！",
        durationMs: 2000,
        pauseAfterMs: 750,
      },
      {
        text: "タイミングを合わせて回避すれば反撃のチャンスがあります。",
        durationMs: 2250,
        pauseAfterMs: 850,
      },
      {
        text: "やった！ギリギリでノーダメージクリアできました！",
        durationMs: 1950,
        pauseAfterMs: 900,
      },
    ],
  },
  "en-meeting": {
    id: "en-meeting",
    fromLang: "en",
    utterances: [
      {
        text: "Welcome everyone, let us review the real-time latency numbers for this release.",
        durationMs: 2100,
        pauseAfterMs: 750,
      },
      {
        text: "Voice activity detection filters out background music before sending speech chunks.",
        durationMs: 2200,
        pauseAfterMs: 800,
      },
      {
        text: "Streaming translation now renders the first tokens in roughly two hundred milliseconds.",
        durationMs: 2300,
        pauseAfterMs: 800,
      },
      {
        text: "You can pop out the dual subtitle bar on top of any video player or game window.",
        durationMs: 2150,
        pauseAfterMs: 900,
      },
    ],
  },
};

interface BrowserSpeechRecognitionAlternative {
  transcript?: string;
  confidence?: number;
}

interface BrowserSpeechRecognitionResult {
  isFinal?: boolean;
  length: number;
  [index: number]: BrowserSpeechRecognitionAlternative | undefined;
}

interface BrowserSpeechRecognitionEvent {
  resultIndex?: number;
  results?: {
    length: number;
    [index: number]: BrowserSpeechRecognitionResult | undefined;
  };
}

interface BrowserSpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognitionInstance;

function getAudioContextConstructor(): (new () => AudioContext) | null {
  const std: unknown = Reflect.get(globalThis, "AudioContext");
  if (typeof std === "function") {
    return std as new () => AudioContext;
  }
  const webkit: unknown = Reflect.get(globalThis, "webkitAudioContext");
  if (typeof webkit === "function") {
    return webkit as new () => AudioContext;
  }
  return null;
}

export function getSpeechRecognitionConstructor(): BrowserSpeechRecognitionCtor | null {
  const std: unknown = Reflect.get(globalThis, "SpeechRecognition");
  if (typeof std === "function") {
    return std as BrowserSpeechRecognitionCtor;
  }
  const webkit: unknown = Reflect.get(globalThis, "webkitSpeechRecognition");
  if (typeof webkit === "function") {
    return webkit as BrowserSpeechRecognitionCtor;
  }
  return null;
}

export function isSpeechRecognitionAvailable(): boolean {
  return getSpeechRecognitionConstructor() !== null;
}

export function isDisplayAudioCaptureAvailable(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices !== "undefined" &&
    typeof navigator.mediaDevices.getDisplayMedia === "function"
  );
}

/**
 * Captures system, browser tab, or window audio loopback via `getDisplayMedia`.
 * Returns a MediaStream guaranteed to contain at least one live audio track.
 */
export async function captureSystemAudioStream(): Promise<MediaStream> {
  if (!isDisplayAudioCaptureAvailable()) {
    throw new Error("SYSTEM_AUDIO_UNSUPPORTED");
  }

  const rawStream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

  const audioTracks = rawStream.getAudioTracks();
  if (audioTracks.length === 0) {
    for (const track of rawStream.getTracks()) {
      track.stop();
    }
    throw new Error("SYSTEM_AUDIO_NO_AUDIO_TRACK");
  }

  // Stop unused video tracks once audio loopback is acquired to keep GPU/CPU overhead minimal
  for (const videoTrack of rawStream.getVideoTracks()) {
    videoTrack.stop();
  }

  return new MediaStream(audioTracks);
}

/**
 * Captures live microphone audio with speech-friendly constraints.
 */
export async function captureMicrophoneStream(): Promise<MediaStream> {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.mediaDevices === "undefined" ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    throw new Error("MIC_AUDIO_UNSUPPORTED");
  }

  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
}

function buildSpectrumBars(analyser: AnalyserNode, barCount: number): number[] {
  const bins = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(bins);
  const out: number[] = [];
  const usableBins = Math.max(barCount, Math.floor(bins.length * 0.55));
  const step = Math.max(1, Math.floor(usableBins / barCount));
  for (let i = 0; i < barCount; i++) {
    let sum = 0;
    const start = i * step;
    for (let j = 0; j < step && start + j < bins.length; j++) {
      sum += bins[start + j];
    }
    out.push(Math.min(1, sum / (step * 255)));
  }
  return out;
}

function mapSpeechLang(langCode: string): string {
  const code = (langCode || "").trim().toLowerCase();
  if (!code || code === "auto") return "en-US";
  const map: Record<string, string> = {
    en: "en-US",
    pt: "pt-BR",
    ja: "ja-JP",
    es: "es-ES",
    fr: "fr-FR",
    de: "de-DE",
    it: "it-IT",
    ko: "ko-KR",
    zh: "zh-CN",
    "zh-cn": "zh-CN",
    "zh-tw": "zh-TW",
    ru: "ru-RU",
  };
  return map[code] ?? code;
}

export interface LiveAudioPipelineOptions {
  stream: MediaStream;
  sttService: AiServiceConfig | null;
  useBrowserSpeech: boolean;
  fromLang: string;
  sensitivity: VadSensitivity;
  callbacks: LivePipelineCallbacks;
}

/**
 * Coordinates Web Audio VAD, Deepgram Live WebSocket streaming, chunked
 * Whisper/Gemini/ElevenLabs/Azure STT via `runAiStt`, and Web Speech API fallback.
 */
export class LiveAudioPipeline {
  private readonly options: LiveAudioPipelineOptions;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private vad: VadStateMachine | null = null;
  private deepgramWs: WebSocket | null = null;
  private speechRec: BrowserSpeechRecognitionInstance | null = null;
  private abortController = new AbortController();
  private sessionStartMs = 0;
  private running = false;
  private inFlightSttCount = 0;
  private sttChain: Promise<void> = Promise.resolve();
  private deepgramCurrentSegmentId: string | null = null;
  private deepgramSegmentStartMs = 0;
  private speechSegmentSeq = 0;
  private chunkSeq = 0;
  private lastTelemetryAt = 0;

  constructor(options: LiveAudioPipelineOptions) {
    this.options = options;
  }

  setSensitivity(sensitivity: VadSensitivity): void {
    this.vad?.setSensitivity(sensitivity);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.sessionStartMs = Date.now();
    this.abortController = new AbortController();

    const AudioCtxCtor = getAudioContextConstructor();
    if (!AudioCtxCtor) {
      this.options.callbacks.onError("WEB_AUDIO_UNSUPPORTED");
      this.stop();
      return;
    }

    const ctx = new AudioCtxCtor();
    this.audioCtx = ctx;
    if (ctx.state === "suspended") {
      void ctx.resume();
    }

    const source = ctx.createMediaStreamSource(this.options.stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;

    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    this.sourceNode = source;
    this.analyser = analyser;
    this.processor = processor;
    this.silentGain = silentGain;
    this.vad = new VadStateMachine(ctx.sampleRate, this.options.sensitivity);

    source.connect(analyser);
    analyser.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);

    // Watch for user clicking browser's "Stop sharing" button
    for (const track of this.options.stream.getAudioTracks()) {
      track.addEventListener("ended", this.handleTrackEnded);
    }

    const service = this.options.sttService;
    const useDeepgramLive =
      Boolean(service) &&
      service?.apiFormat === "deepgram" &&
      Boolean(service.apiKey.trim());

    if (useDeepgramLive && service) {
      this.openDeepgramSocket(service);
    } else if (this.options.useBrowserSpeech) {
      this.startBrowserSpeech();
    }

    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (!this.running || !this.vad || !this.analyser || !this.audioCtx) return;
      const input = event.inputBuffer.getChannelData(0);
      const decision = this.vad.pushFrame(input);

      // Stream PCM16 frames directly to Deepgram WebSocket when connected
      if (
        this.deepgramWs &&
        this.deepgramWs.readyState === WebSocket.OPEN &&
        (decision.state === "speech" || decision.isSpeechFrame)
      ) {
        const pcm16 = downsampleFloat32To16kPcm16(input, this.audioCtx.sampleRate, 16000);
        this.deepgramWs.send(pcm16.buffer);
      }

      // Chunked VAD-triggered STT for Whisper / Groq / Gemini / ElevenLabs / Azure / REST
      if (decision.flushedPcm && service && !useDeepgramLive) {
        this.enqueueChunkStt(
          service,
          decision.flushedPcm,
          this.audioCtx.sampleRate,
          decision.flushedDurationMs
        );
      }

      const now = performance.now();
      if (now - this.lastTelemetryAt >= 45) {
        this.lastTelemetryAt = now;
        this.options.callbacks.onTelemetry({
          rms: decision.rms,
          dbFs: decision.dbFs,
          thresholdRms: decision.thresholdRms,
          noiseFloorRms: decision.noiseFloorRms,
          vadState: decision.state,
          bars: buildSpectrumBars(this.analyser, 28),
          isTranscribing: this.inFlightSttCount > 0,
        });
      }
    };
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;

    // Flush trailing speech segment if using chunked STT
    const service = this.options.sttService;
    const useDeepgramLive =
      Boolean(service) &&
      service?.apiFormat === "deepgram" &&
      Boolean(service.apiKey.trim());

    if (this.vad && this.audioCtx && service && !useDeepgramLive) {
      const tail = this.vad.flushNow();
      if (tail) {
        this.enqueueChunkStt(service, tail.pcm, this.audioCtx.sampleRate, tail.durationMs);
      }
    }

    this.abortController.abort();

    for (const track of this.options.stream.getTracks()) {
      track.removeEventListener("ended", this.handleTrackEnded);
      track.stop();
    }

    if (this.deepgramWs) {
      try {
        if (this.deepgramWs.readyState === WebSocket.OPEN) {
          this.deepgramWs.send(JSON.stringify({ type: "CloseStream" }));
        }
        this.deepgramWs.close();
      } catch {
        // Ignore close errors
      }
      this.deepgramWs = null;
    }

    if (this.speechRec) {
      try {
        this.speechRec.onend = null;
        this.speechRec.stop();
      } catch {
        // Ignore stop errors
      }
      this.speechRec = null;
    }

    if (this.processor) {
      this.processor.onaudioprocess = null;
      this.processor.disconnect();
      this.processor = null;
    }
    this.analyser?.disconnect();
    this.sourceNode?.disconnect();
    this.silentGain?.disconnect();
    this.analyser = null;
    this.sourceNode = null;
    this.silentGain = null;

    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
  }

  private readonly handleTrackEnded = (): void => {
    this.stop();
    this.options.callbacks.onStreamEnded();
  };

  private openDeepgramSocket(service: AiServiceConfig): void {
    const wsUrl = buildDeepgramLiveWsUrl(
      service.baseUrl,
      service.model,
      this.options.fromLang
    );
    try {
      const ws = new WebSocket(wsUrl, ["token", service.apiKey.trim()]);
      this.deepgramWs = ws;

      ws.onmessage = (event: MessageEvent) => {
        if (!this.running || typeof event.data !== "string") return;
        const parsed = parseDeepgramLiveMessage(event.data);
        if (!parsed) return;

        const elapsedMs = Math.max(0, Date.now() - this.sessionStartMs);
        if (!this.deepgramCurrentSegmentId) {
          this.chunkSeq++;
          this.deepgramCurrentSegmentId = `dg-${this.chunkSeq}`;
          this.deepgramSegmentStartMs = Math.max(
            0,
            elapsedMs - Math.round(parsed.durationSec * 1000)
          );
        }

        const segId = this.deepgramCurrentSegmentId;
        const isFinal = parsed.isFinal || parsed.speechFinal;

        this.options.callbacks.onTranscript({
          segmentId: segId,
          text: parsed.transcript,
          isFinal,
          startedAtMs: this.deepgramSegmentStartMs,
          endedAtMs: Math.max(this.deepgramSegmentStartMs + 700, elapsedMs),
          engineLabel: `${service.name} (WS)`,
          confidence: parsed.confidence,
        });

        if (isFinal) {
          this.deepgramCurrentSegmentId = null;
        }
      };

      ws.onerror = () => {
        if (!this.running) return;
        this.options.callbacks.onError("DEEPGRAM_WS_ERROR");
      };
    } catch {
      this.options.callbacks.onError("DEEPGRAM_WS_ERROR");
    }
  }

  private startBrowserSpeech(): void {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      this.options.callbacks.onError("BROWSER_SPEECH_UNSUPPORTED");
      return;
    }

    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = mapSpeechLang(this.options.fromLang);

    rec.onresult = (event: BrowserSpeechRecognitionEvent) => {
      if (!this.running || !event.results) return;
      const startIndex = event.resultIndex ?? 0;
      for (let i = startIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (!res || res.length === 0) continue;
        const alt = res[0];
        const text = (alt?.transcript ?? "").trim();
        if (!text) continue;
        const nowOffset = Math.max(0, Date.now() - this.sessionStartMs);
        const segId = `wsr-${this.speechSegmentSeq}-${i}`;
        this.options.callbacks.onTranscript({
          segmentId: segId,
          text,
          isFinal: Boolean(res.isFinal),
          startedAtMs: Math.max(0, nowOffset - 1600),
          endedAtMs: nowOffset,
          engineLabel: "Web Speech",
          confidence: alt?.confidence,
        });
      }
    };

    rec.onerror = (event: { error?: string }) => {
      if (!this.running) return;
      if (event.error === "no-speech" || event.error === "aborted") return;
      this.options.callbacks.onError(event.error ?? "BROWSER_SPEECH_ERROR");
    };

    rec.onend = () => {
      if (!this.running) return;
      // Auto-restart continuous browser recognition cleanly across pauses
      this.speechSegmentSeq++;
      try {
        rec.start();
      } catch {
        // Ignore rapid restart race
      }
    };

    this.speechRec = rec;
    try {
      rec.start();
    } catch {
      this.options.callbacks.onError("BROWSER_SPEECH_ERROR");
    }
  }

  private enqueueChunkStt(
    service: AiServiceConfig,
    pcm: Float32Array,
    sampleRate: number,
    durationMs: number
  ): void {
    const endOffset = Math.max(0, Date.now() - this.sessionStartMs);
    const startOffset = Math.max(0, endOffset - durationMs);
    const wavBytes = encodeFloat32To16kWavBytes(pcm, sampleRate);
    this.chunkSeq++;
    const segId = `stt-${this.chunkSeq}`;

    this.inFlightSttCount++;
    this.sttChain = this.sttChain
      .then(async () => {
        if (this.abortController.signal.aborted) return;
        const transcript = await runAiStt(
          service,
          wavBytes,
          "audio/wav",
          this.options.fromLang,
          { signal: this.abortController.signal }
        );
        const cleaned = transcript.trim();
        if (!cleaned) return;

        this.options.callbacks.onTranscript({
          segmentId: segId,
          text: cleaned,
          isFinal: true,
          startedAtMs: startOffset,
          endedAtMs: Math.max(startOffset + 800, endOffset),
          engineLabel: service.name,
        });
      })
      .catch((err: unknown) => {
        if (this.abortController.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.options.callbacks.onError(msg);
      })
      .finally(() => {
        this.inFlightSttCount = Math.max(0, this.inFlightSttCount - 1);
      });
  }
}

/**
 * Interactive built-in Live Stream / Game / Meeting Demo runner that drives the
 * real VadStateMachine with synthetic speech-envelope waveforms and emits
 * realistic progressive interim -> final transcripts for Hibi's SSE translator.
 */
export class LiveDemoCaptionRunner {
  private readonly scene: LiveDemoScene;
  private readonly callbacks: LivePipelineCallbacks;
  private readonly vad: VadStateMachine;
  private running = false;
  private timers: number[] = [];
  private meterTimer: number | null = null;
  private speakingActive = false;
  private sessionStartMs = 0;
  private phase = 0;

  constructor(
    sceneId: LiveDemoScene["id"],
    sensitivity: VadSensitivity,
    callbacks: LivePipelineCallbacks
  ) {
    this.scene = LIVE_CAPTION_DEMO_SCENES[sceneId];
    this.callbacks = callbacks;
    this.vad = new VadStateMachine(16000, sensitivity);
  }

  setSensitivity(sensitivity: VadSensitivity): void {
    this.vad.setSensitivity(sensitivity);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.sessionStartMs = Date.now();
    this.vad.reset();

    // 20fps realistic VAD signal envelope loop
    this.meterTimer = window.setInterval(() => {
      if (!this.running) return;
      this.phase += 0.35;
      const frame = new Float32Array(512);
      const amp = this.speakingActive
        ? 0.14 + Math.abs(Math.sin(this.phase * 1.7)) * 0.14
        : 0.004;
      for (let i = 0; i < frame.length; i++) {
        const formant =
          Math.sin(i * 0.18 + this.phase) * 0.6 +
          Math.sin(i * 0.41 + this.phase * 1.9) * 0.4;
        frame[i] = formant * amp;
      }
      const decision = this.vad.pushFrame(frame);
      const bars: number[] = [];
      for (let b = 0; b < 28; b++) {
        const bell = Math.sin((b / 27) * Math.PI);
        const mod = 0.55 + 0.45 * Math.abs(Math.sin(this.phase * 1.3 + b * 0.45));
        bars.push(
          this.speakingActive
            ? Math.min(1, bell * mod * 0.92)
            : Math.min(0.12, 0.03 + 0.04 * Math.abs(Math.sin(this.phase + b)))
        );
      }

      this.callbacks.onTelemetry({
        rms: decision.rms,
        dbFs: decision.dbFs,
        thresholdRms: decision.thresholdRms,
        noiseFloorRms: decision.noiseFloorRms,
        vadState: this.speakingActive ? "speech" : "silence",
        bars,
        isTranscribing: this.speakingActive,
      });
    }, 55);

    this.scheduleUtterance(0);
  }

  stop(): void {
    this.running = false;
    this.speakingActive = false;
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    for (const id of this.timers) {
      window.clearTimeout(id);
    }
    this.timers = [];
  }

  private scheduleUtterance(index: number): void {
    if (!this.running) return;
    if (index >= this.scene.utterances.length) {
      const doneTimer = window.setTimeout(() => {
        if (!this.running) return;
        this.speakingActive = false;
        this.callbacks.onStreamEnded();
      }, 900);
      this.timers.push(doneTimer);
      return;
    }

    const utt = this.scene.utterances[index];
    const segId = `demo-${this.scene.id}-${index + 1}`;
    const startOffset = Math.max(0, Date.now() - this.sessionStartMs);
    this.speakingActive = true;

    // Emit realistic 2-stage progressive interim caption before final commit
    const halfCut = Math.max(4, Math.floor(utt.text.length * 0.52));
    const interimText = utt.text.slice(0, halfCut).trim();

    const interimTimer = window.setTimeout(() => {
      if (!this.running) return;
      this.callbacks.onTranscript({
        segmentId: segId,
        text: interimText,
        isFinal: false,
        startedAtMs: startOffset,
        endedAtMs: startOffset + Math.round(utt.durationMs * 0.55),
        engineLabel: "Demo Stream",
        confidence: 0.94,
      });
    }, 380);
    this.timers.push(interimTimer);

    const finalTimer = window.setTimeout(() => {
      if (!this.running) return;
      this.speakingActive = false;
      this.callbacks.onTranscript({
        segmentId: segId,
        text: utt.text,
        isFinal: true,
        startedAtMs: startOffset,
        endedAtMs: startOffset + utt.durationMs,
        engineLabel: "Demo Stream",
        confidence: 0.98,
      });

      const nextTimer = window.setTimeout(() => {
        this.scheduleUtterance(index + 1);
      }, utt.pauseAfterMs);
      this.timers.push(nextTimer);
    }, utt.durationMs);
    this.timers.push(finalTimer);
  }
}

interface DocumentPipApi {
  requestWindow: (options: { width: number; height: number }) => Promise<Window>;
}

function getDocumentPipApi(): DocumentPipApi | null {
  const api: unknown = Reflect.get(globalThis, "documentPictureInPicture");
  if (typeof api === "object" && api !== null) {
    const req: unknown = Reflect.get(api, "requestWindow");
    if (typeof req === "function") {
      return api as DocumentPipApi;
    }
  }
  return null;
}

export function isDocumentPipSupported(): boolean {
  return getDocumentPipApi() !== null;
}

/**
 * Opens an always-on-top Document Picture-in-Picture floating dual-subtitle bar
 * that stays pinned over YouTube, Twitch, Zoom, or borderless games.
 */
export async function openFloatingSubtitlePipWindow(): Promise<Window | null> {
  const api = getDocumentPipApi();
  if (!api) return null;
  const pipWin = await api.requestWindow({ width: 720, height: 150 });
  pipWin.document.title = "Hibi Live Captions";
  pipWin.document.body.style.margin = "0";
  pipWin.document.body.style.background = "#090a0f";
  pipWin.document.body.style.color = "#f8fafc";
  pipWin.document.body.style.fontFamily =
    "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  pipWin.document.body.style.overflow = "hidden";
  return pipWin;
}
