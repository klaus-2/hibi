export type VadSensitivity = "sensitive" | "balanced" | "strict";
export type LiveCaptionTheme = "cinema" | "glass" | "contrast";
export type LiveCaptionFontSize = "sm" | "md" | "lg";
export type LiveCaptionLayout = "dual" | "translated-only";
export type LiveAudioSourceMode = "system" | "mic" | "file" | "demo";
export type LiveCaptionExportMode = "dual" | "translated" | "source";

export interface VadPresetConfig {
  snrRatio: number;
  minRms: number;
  onsetFrames: number;
  hangoverMs: number;
  maxSegmentMs: number;
  minSegmentMs: number;
  preRollMs: number;
}

export const VAD_PRESETS: Record<VadSensitivity, VadPresetConfig> = {
  sensitive: {
    snrRatio: 2.05,
    minRms: 0.009,
    onsetFrames: 2,
    hangoverMs: 550,
    maxSegmentMs: 5500,
    minSegmentMs: 380,
    preRollMs: 260,
  },
  balanced: {
    snrRatio: 2.55,
    minRms: 0.015,
    onsetFrames: 3,
    hangoverMs: 650,
    maxSegmentMs: 6000,
    minSegmentMs: 450,
    preRollMs: 280,
  },
  strict: {
    snrRatio: 3.25,
    minRms: 0.024,
    onsetFrames: 4,
    hangoverMs: 750,
    maxSegmentMs: 6500,
    minSegmentMs: 520,
    preRollMs: 300,
  },
};

export interface FrameAudioMetrics {
  rms: number;
  peak: number;
  dbFs: number;
  zcr: number;
}

export interface VadFrameDecision {
  state: "silence" | "speech";
  isSpeechFrame: boolean;
  rms: number;
  peak: number;
  dbFs: number;
  zcr: number;
  noiseFloorRms: number;
  thresholdRms: number;
  flushedPcm: Float32Array | null;
  flushedDurationMs: number;
}

export interface DeepgramLiveTranscriptEvent {
  transcript: string;
  isFinal: boolean;
  speechFinal: boolean;
  confidence: number;
  startSec: number;
  durationSec: number;
}

export interface LiveCaptionSegment {
  id: string;
  startedAtMs: number;
  endedAtMs: number;
  sourceText: string;
  translatedText: string;
  isFinal: boolean;
  isTranslating: boolean;
  engineLabel: string;
  latencyMs: number | null;
  confidence?: number;
}

export interface LiveCaptionsSettings {
  vadSensitivity: VadSensitivity;
  captionTheme: LiveCaptionTheme;
  fontSize: LiveCaptionFontSize;
  layout: LiveCaptionLayout;
  barOpacity: number;
  autoScroll: boolean;
  showTimestamps: boolean;
  sttEngineId: string;
}

export const DEFAULT_LIVE_CAPTIONS_SETTINGS: LiveCaptionsSettings = {
  vadSensitivity: "balanced",
  captionTheme: "cinema",
  fontSize: "md",
  layout: "dual",
  barOpacity: 0.9,
  autoScroll: true,
  showTimestamps: true,
  sttEngineId: "auto",
};

const STORAGE_KEY = "hibi.live_captions.settings.v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Computes RMS energy, peak amplitude, dBFS, and zero-crossing rate (ZCR) for a
 * mono Float32 PCM frame.
 */
export function computeFrameMetrics(samples: Float32Array): FrameAudioMetrics {
  const len = samples.length;
  if (len === 0) {
    return { rms: 0, peak: 0, dbFs: -90, zcr: 0 };
  }

  let sumSq = 0;
  let peak = 0;
  let zeroCrossings = 0;
  let prev = samples[0];

  for (let i = 0; i < len; i++) {
    const v = samples[i];
    sumSq += v * v;
    const abs = v < 0 ? -v : v;
    if (abs > peak) peak = abs;
    if (i > 0 && ((prev >= 0 && v < 0) || (prev < 0 && v >= 0))) {
      zeroCrossings++;
    }
    prev = v;
  }

  const rms = Math.sqrt(sumSq / len);
  const dbFs = rms > 1e-6 ? Math.max(-90, Math.min(0, 20 * Math.log10(rms))) : -90;
  const zcr = len > 1 ? zeroCrossings / (len - 1) : 0;

  return { rms, peak, dbFs, zcr };
}

/**
 * Concatenates multiple Float32Array PCM chunks into one contiguous buffer.
 */
export function concatPcmChunks(chunks: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
  }
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

/**
 * Adaptive Voice Activity Detection (VAD) state machine with:
 * - EMA noise floor tracking during silence frames
 * - Spectral/ZCR guard against DC hum and harsh hiss
 * - Circular pre-roll buffer so initial consonants are never clipped
 * - Silence hangover debounce and max-duration streaming flush
 */
export class VadStateMachine {
  private readonly sampleRate: number;
  private config: VadPresetConfig;
  private noiseFloorRms = 0.008;
  private state: "silence" | "speech" = "silence";
  private consecutiveSpeechFrames = 0;
  private silenceElapsedMs = 0;
  private speechElapsedMs = 0;
  private preRollChunks: Float32Array[] = [];
  private preRollSamples = 0;
  private speechChunks: Float32Array[] = [];

  constructor(sampleRate: number, sensitivity: VadSensitivity = "balanced") {
    this.sampleRate = Math.max(8000, Math.round(sampleRate));
    this.config = { ...VAD_PRESETS[sensitivity] };
  }

  setSensitivity(sensitivity: VadSensitivity): void {
    this.config = { ...VAD_PRESETS[sensitivity] };
  }

  getState(): "silence" | "speech" {
    return this.state;
  }

  getNoiseFloorRms(): number {
    return this.noiseFloorRms;
  }

  reset(): void {
    this.noiseFloorRms = 0.008;
    this.state = "silence";
    this.consecutiveSpeechFrames = 0;
    this.silenceElapsedMs = 0;
    this.speechElapsedMs = 0;
    this.preRollChunks = [];
    this.preRollSamples = 0;
    this.speechChunks = [];
  }

  pushFrame(frame: Float32Array): VadFrameDecision {
    const metrics = computeFrameMetrics(frame);
    const frameMs = (frame.length / this.sampleRate) * 1000;
    const thresholdRms = Math.max(
      this.config.minRms,
      this.noiseFloorRms * this.config.snrRatio
    );

    // Speech band guard: avoid pure DC rumble (zcr < 0.003) and pure high-freq hiss (zcr > 0.58)
    const speechBandOk = metrics.zcr >= 0.003 && metrics.zcr <= 0.58;
    const isSpeechFrame = metrics.rms >= thresholdRms && speechBandOk;

    let flushedPcm: Float32Array | null = null;
    let flushedDurationMs = 0;

    if (this.state === "silence") {
      // Adapt noise floor smoothly while silent
      if (!isSpeechFrame) {
        this.noiseFloorRms = Math.max(
          0.003,
          Math.min(0.12, this.noiseFloorRms * 0.93 + metrics.rms * 0.07)
        );
      }

      this.pushPreRoll(frame);

      if (isSpeechFrame) {
        this.consecutiveSpeechFrames++;
        if (this.consecutiveSpeechFrames >= this.config.onsetFrames) {
          this.state = "speech";
          this.silenceElapsedMs = 0;
          this.speechChunks = [...this.preRollChunks];
          this.speechElapsedMs = (this.preRollSamples / this.sampleRate) * 1000;
          this.preRollChunks = [];
          this.preRollSamples = 0;
        }
      } else {
        this.consecutiveSpeechFrames = 0;
      }
    } else {
      // Currently inside an active speech utterance
      this.speechChunks.push(frame.slice());
      this.speechElapsedMs += frameMs;

      if (isSpeechFrame) {
        this.silenceElapsedMs = 0;
      } else {
        this.silenceElapsedMs += frameMs;
      }

      if (this.silenceElapsedMs >= this.config.hangoverMs) {
        // End of utterance detected
        if (this.speechElapsedMs >= this.config.minSegmentMs) {
          flushedPcm = concatPcmChunks(this.speechChunks);
          flushedDurationMs = Math.round(this.speechElapsedMs);
        }
        this.speechChunks = [];
        this.speechElapsedMs = 0;
        this.silenceElapsedMs = 0;
        this.consecutiveSpeechFrames = 0;
        this.state = "silence";
      } else if (this.speechElapsedMs >= this.config.maxSegmentMs) {
        // Continuous monologue flush: emit chunk for low-latency subtitles and keep listening
        flushedPcm = concatPcmChunks(this.speechChunks);
        flushedDurationMs = Math.round(this.speechElapsedMs);
        // Keep tiny tail overlap (last frame) for smooth continuity
        const tail = frame.slice();
        this.speechChunks = [tail];
        this.speechElapsedMs = frameMs;
        this.silenceElapsedMs = 0;
      }
    }

    return {
      state: this.state,
      isSpeechFrame,
      rms: metrics.rms,
      peak: metrics.peak,
      dbFs: metrics.dbFs,
      zcr: metrics.zcr,
      noiseFloorRms: this.noiseFloorRms,
      thresholdRms,
      flushedPcm,
      flushedDurationMs,
    };
  }

  /**
   * Flushes any buffered speech when capture stops so the final spoken words
   * are still transcribed.
   */
  flushNow(): { pcm: Float32Array; durationMs: number } | null {
    if (this.speechChunks.length === 0 || this.speechElapsedMs < this.config.minSegmentMs) {
      this.speechChunks = [];
      this.speechElapsedMs = 0;
      this.state = "silence";
      return null;
    }
    const pcm = concatPcmChunks(this.speechChunks);
    const durationMs = Math.round(this.speechElapsedMs);
    this.speechChunks = [];
    this.speechElapsedMs = 0;
    this.silenceElapsedMs = 0;
    this.consecutiveSpeechFrames = 0;
    this.state = "silence";
    return { pcm, durationMs };
  }

  private pushPreRoll(frame: Float32Array): void {
    const copy = frame.slice();
    this.preRollChunks.push(copy);
    this.preRollSamples += copy.length;
    const maxSamples = Math.round((this.config.preRollMs / 1000) * this.sampleRate);
    while (
      this.preRollChunks.length > 1 &&
      this.preRollSamples - this.preRollChunks[0].length >= maxSamples
    ) {
      const removed = this.preRollChunks.shift();
      if (removed) {
        this.preRollSamples -= removed.length;
      }
    }
  }
}

/**
 * Downsamples mono Float32 PCM ([-1, 1]) from any AudioContext sample rate
 * (e.g. 48kHz / 44.1kHz) to 16kHz signed 16-bit PCM using linear interpolation.
 */
export function downsampleFloat32To16kPcm16(
  samples: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16000
): Int16Array {
  if (samples.length === 0) return new Int16Array(0);
  const safeInputRate = Math.max(8000, Math.round(inputSampleRate));
  const safeTargetRate = Math.max(8000, Math.round(targetSampleRate));

  if (safeInputRate === safeTargetRate) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
    return out;
  }

  const ratio = safeInputRate / safeTargetRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Int16Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(samples.length - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const interpolated = samples[idx0] * (1 - frac) + samples[idx1] * frac;
    const clamped = Math.max(-1, Math.min(1, interpolated));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }

  return out;
}

/**
 * Wraps a mono 16-bit PCM Int16Array into a standards-compliant 44-byte RIFF/WAVE
 * binary payload suitable for Whisper, Groq, Gemini Audio, and Deepgram REST STT.
 */
export function encodePcm16ToWavBytes(
  pcm16: Int16Array,
  sampleRate = 16000
): Uint8Array {
  const safeRate = Math.max(8000, Math.round(sampleRate));
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = safeRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataByteLength = pcm16.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, safeRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < pcm16.length; i++) {
    view.setInt16(offset, pcm16[i], true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function encodeFloat32To16kWavBytes(
  samples: Float32Array,
  inputSampleRate: number
): Uint8Array {
  const pcm16 = downsampleFloat32To16kPcm16(samples, inputSampleRate, 16000);
  return encodePcm16ToWavBytes(pcm16, 16000);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/**
 * Converts a Deepgram REST base URL (e.g. `https://api.deepgram.com/v1`) into
 * a real-time WebSocket streaming endpoint configured for linear16 16kHz mono PCM.
 */
export function buildDeepgramLiveWsUrl(
  baseUrl: string,
  model: string,
  langCode: string
): string {
  const cleaned = (baseUrl || "https://api.deepgram.com/v1").trim().replace(/\/+$/, "");
  const wsBase = cleaned
    .replace(/^https:\/\//i, "wss://")
    .replace(/^http:\/\//i, "ws://");
  const endpoint = wsBase.endsWith("/listen") ? wsBase : `${wsBase}/listen`;

  const params = new URLSearchParams();
  params.set("model", (model || "nova-3").trim());
  params.set("encoding", "linear16");
  params.set("sample_rate", "16000");
  params.set("channels", "1");
  params.set("interim_results", "true");
  params.set("smart_format", "true");
  params.set("punctuate", "true");
  params.set("endpointing", "350");

  const normalizedLang = normalizeSttLanguage(langCode);
  if (normalizedLang) {
    params.set("language", normalizedLang);
  }

  return `${endpoint}?${params.toString()}`;
}

/**
 * Normalizes Hibi language codes (e.g. `auto`, `pt`, `zh-CN`, `ja`) to a short
 * STT language code accepted by Whisper, Deepgram, and Gemini Audio.
 */
export function normalizeSttLanguage(langCode: string): string {
  const raw = (langCode || "").trim().toLowerCase();
  if (!raw || raw === "auto") return "";
  if (raw === "zh-cn" || raw === "zh-tw") return "zh";
  return raw.split(/[-_]/)[0] ?? "";
}

/**
 * Safely parses a JSON text frame emitted by Deepgram's live WebSocket API.
 */
export function parseDeepgramLiveMessage(
  rawJson: string
): DeepgramLiveTranscriptEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.type !== "Results") return null;

  const channel = parsed.channel;
  if (!isRecord(channel)) return null;
  const alternatives = channel.alternatives;
  if (!Array.isArray(alternatives) || alternatives.length === 0) return null;
  const first = alternatives[0];
  if (!isRecord(first)) return null;

  const transcript = typeof first.transcript === "string" ? first.transcript.trim() : "";
  if (!transcript) return null;

  const confidence = typeof first.confidence === "number" ? first.confidence : 0;
  const isFinal = Boolean(parsed.is_final);
  const speechFinal = Boolean(parsed.speech_final);
  const startSec = typeof parsed.start === "number" ? parsed.start : 0;
  const durationSec = typeof parsed.duration === "number" ? parsed.duration : 0;

  return {
    transcript,
    isFinal,
    speechFinal,
    confidence,
    startSec,
    durationSec,
  };
}

/**
 * Inserts or updates a caption segment by ID while capping the rolling transcript
 * buffer for steady memory usage during multi-hour streams.
 */
export function upsertLiveCaptionSegment(
  segments: readonly LiveCaptionSegment[],
  incoming: LiveCaptionSegment,
  maxItems = 400
): LiveCaptionSegment[] {
  const idx = segments.findIndex((seg) => seg.id === incoming.id);
  let next: LiveCaptionSegment[];
  if (idx >= 0) {
    next = segments.slice();
    next[idx] = incoming;
  } else {
    next = [...segments, incoming];
  }
  if (next.length > maxItems) {
    return next.slice(next.length - maxItems);
  }
  return next;
}

function pad2(n: number): string {
  return String(Math.floor(Math.max(0, n))).padStart(2, "0");
}

function pad3(n: number): string {
  return String(Math.floor(Math.max(0, n))).padStart(3, "0");
}

export function formatTimestampSrt(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const mins = Math.floor((safe % 3_600_000) / 60_000);
  const secs = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)},${pad3(millis)}`;
}

export function formatTimestampVtt(ms: number): string {
  return formatTimestampSrt(ms).replace(",", ".");
}

export function formatTimestampShort(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const mins = Math.floor((safe % 3_600_000) / 60_000);
  const secs = Math.floor((safe % 60_000) / 1000);
  if (hours > 0) {
    return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)}`;
  }
  return `${pad2(mins)}:${pad2(secs)}`;
}

function formatCaptionBody(seg: LiveCaptionSegment, mode: LiveCaptionExportMode): string {
  const src = seg.sourceText.trim();
  const tr = seg.translatedText.trim();
  if (mode === "source") return src;
  if (mode === "translated") return tr || src;
  if (tr && src && tr !== src) return `${tr}\n${src}`;
  return tr || src;
}

export function exportCaptionsToSrt(
  segments: readonly LiveCaptionSegment[],
  mode: LiveCaptionExportMode = "dual"
): string {
  const blocks: string[] = [];
  let index = 1;
  for (const seg of segments) {
    const body = formatCaptionBody(seg, mode);
    if (!body) continue;
    const start = Math.max(0, seg.startedAtMs);
    const end = Math.max(start + 800, seg.endedAtMs);
    blocks.push(
      `${index}\n${formatTimestampSrt(start)} --> ${formatTimestampSrt(end)}\n${body}`
    );
    index++;
  }
  return blocks.join("\n\n");
}

export function exportCaptionsToVtt(
  segments: readonly LiveCaptionSegment[],
  mode: LiveCaptionExportMode = "dual"
): string {
  const blocks: string[] = ["WEBVTT"];
  for (const seg of segments) {
    const body = formatCaptionBody(seg, mode);
    if (!body) continue;
    const start = Math.max(0, seg.startedAtMs);
    const end = Math.max(start + 800, seg.endedAtMs);
    blocks.push(`${formatTimestampVtt(start)} --> ${formatTimestampVtt(end)}\n${body}`);
  }
  return blocks.join("\n\n");
}

export function exportCaptionsToTxt(
  segments: readonly LiveCaptionSegment[],
  mode: LiveCaptionExportMode = "dual"
): string {
  const lines: string[] = [];
  for (const seg of segments) {
    const body = formatCaptionBody(seg, mode);
    if (!body) continue;
    const stamp = formatTimestampShort(seg.startedAtMs);
    lines.push(`[${stamp}] ${body.replace(/\n/g, " | ")}`);
  }
  return lines.join("\n");
}

export function loadLiveCaptionsSettings(): LiveCaptionsSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LIVE_CAPTIONS_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_LIVE_CAPTIONS_SETTINGS };

    const vadSensitivity: VadSensitivity =
      parsed.vadSensitivity === "sensitive" ||
      parsed.vadSensitivity === "balanced" ||
      parsed.vadSensitivity === "strict"
        ? parsed.vadSensitivity
        : DEFAULT_LIVE_CAPTIONS_SETTINGS.vadSensitivity;

    const captionTheme: LiveCaptionTheme =
      parsed.captionTheme === "cinema" ||
      parsed.captionTheme === "glass" ||
      parsed.captionTheme === "contrast"
        ? parsed.captionTheme
        : DEFAULT_LIVE_CAPTIONS_SETTINGS.captionTheme;

    const fontSize: LiveCaptionFontSize =
      parsed.fontSize === "sm" || parsed.fontSize === "md" || parsed.fontSize === "lg"
        ? parsed.fontSize
        : DEFAULT_LIVE_CAPTIONS_SETTINGS.fontSize;

    const layout: LiveCaptionLayout =
      parsed.layout === "dual" || parsed.layout === "translated-only"
        ? parsed.layout
        : DEFAULT_LIVE_CAPTIONS_SETTINGS.layout;

    const barOpacity =
      typeof parsed.barOpacity === "number" && Number.isFinite(parsed.barOpacity)
        ? Math.max(0.45, Math.min(1, parsed.barOpacity))
        : DEFAULT_LIVE_CAPTIONS_SETTINGS.barOpacity;

    const autoScroll =
      typeof parsed.autoScroll === "boolean"
        ? parsed.autoScroll
        : DEFAULT_LIVE_CAPTIONS_SETTINGS.autoScroll;

    const showTimestamps =
      typeof parsed.showTimestamps === "boolean"
        ? parsed.showTimestamps
        : DEFAULT_LIVE_CAPTIONS_SETTINGS.showTimestamps;

    const sttEngineId =
      typeof parsed.sttEngineId === "string" && parsed.sttEngineId.trim().length > 0
        ? parsed.sttEngineId.trim()
        : DEFAULT_LIVE_CAPTIONS_SETTINGS.sttEngineId;

    return {
      vadSensitivity,
      captionTheme,
      fontSize,
      layout,
      barOpacity,
      autoScroll,
      showTimestamps,
      sttEngineId,
    };
  } catch {
    return { ...DEFAULT_LIVE_CAPTIONS_SETTINGS };
  }
}

export function saveLiveCaptionsSettings(settings: LiveCaptionsSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in private contexts
  }
}
