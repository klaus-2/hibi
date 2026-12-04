export type VoiceGender = "female" | "male" | "neutral" | "unknown";

export type VoiceOrigin =
  | "web-speech"
  | "os-windows"
  | "os-macos"
  | "os-linux"
  | "os-builtin";

export type VoiceQuality = "neural" | "enhanced" | "standard";

export type VoiceCategory =
  | "onecore"
  | "sapi5"
  | "avspeech"
  | "espeak"
  | "web-speech"
  | "builtin";

export type VoiceDiscoveryBackend =
  | "rust-sapi-com"
  | "rust-macos-say"
  | "rust-linux-espeak"
  | "server-os"
  | "web-speech"
  | "builtin";

/**
 * Canonical cross-platform descriptor exposed by VoiceSupport.
 * Maps Rust Windows OneCore/SAPI5 COM, macOS AVSpeech, Linux eSpeak-NG,
 * and Browser Web Speech API into one strictly typed model.
 */
export interface NativeVoiceDescriptor {
  id: string;
  name: string;
  locale: string;
  language: string;
  region: string | null;
  gender: VoiceGender;
  localService: boolean;
  isDefault: boolean;
  origin: VoiceOrigin;
  quality: VoiceQuality;
  providerLabel: string;
  category?: VoiceCategory;
  vendor?: string;
  age?: string;
}

export interface VoicePreferences {
  /** Global fallback native voice ID; null = automatic best match per language. */
  defaultVoiceId: string | null;
  /** Per-language or per-locale voice override (e.g. "pt-BR" or "pt" -> voice.id). */
  voiceByLanguage: Record<string, string>;
  /** Preferred voice gender when auto-resolving a voice without an explicit override. */
  preferredGender: VoiceGender | "any";
  /** Speech rate multiplier (0.5 .. 2.0, default 1.0). */
  rate: number;
  /** Pitch multiplier (0.5 .. 2.0, default 1.0). */
  pitch: number;
  /** Output volume (0.0 .. 1.0, default 1.0). */
  volume: number;
  /** Prefer local offline OS voices over remote cloud voices during auto-resolution. */
  preferLocalOffline: boolean;
  /** Match the spoken text's language automatically before falling back to defaultVoiceId. */
  autoMatchLanguage: boolean;
}

export interface VoiceFilterState {
  query: string;
  locale: string;
  gender: VoiceGender | "all";
  localOnly: boolean;
}

export interface VoiceSpeakRequest {
  text: string;
  langCode?: string;
  voiceId?: string | null;
  slower?: boolean;
  rate?: number;
  pitch?: number;
  volume?: number;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

export interface VoiceSpeakHandle {
  voice: NativeVoiceDescriptor | null;
  engine: "rust-sapi" | "web-speech" | "os-audio" | "simulated";
  stop: () => void;
}

export interface NativeVoiceSpeakResult {
  spoken: boolean;
  voiceId: string | null;
  voiceName: string | null;
  engine: string;
}

export interface NativeVoiceStatus {
  isSpeaking: boolean;
  activeVoiceId: string | null;
  backend: string;
  cachedCount: number;
}

export interface VoiceDiscoveryInfo {
  engine: string;
  backend: VoiceDiscoveryBackend;
  nativeDiscovered: boolean;
  oneCoreCount: number;
  sapi5Count: number;
  elapsedMs: number;
}

/**
 * Core VoiceSupport provider contract (inspired by desktop VoiceSupport APIs).
 */
export interface VoiceSupportProvider {
  readonly providerId: string;
  readonly label: string;
  isSupported(): boolean;
  listVoices(options?: { forceRefresh?: boolean }): Promise<NativeVoiceDescriptor[]>;
  speak(request: VoiceSpeakRequest): Promise<VoiceSpeakHandle>;
  stop(): void;
  onVoicesChanged?(listener: () => void): () => void;
}

export interface ServerVoicesResponse {
  platform: string;
  engine: string;
  backend?: VoiceDiscoveryBackend;
  nativeDiscovered: boolean;
  oneCoreCount?: number;
  sapi5Count?: number;
  elapsedMs?: number;
  voices: NativeVoiceDescriptor[];
}
