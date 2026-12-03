export type AiCapability = "translation" | "web_search" | "ocr" | "stt" | "tts";

export type AiApiFormat =
  // LLM / Multimodal (Translation, AI Dictionary, Vision OCR)
  | "openai-chat"
  | "openai-responses"
  | "anthropic"
  | "gemini"
  | "azure-openai"
  | "ollama"
  | "cohere"
  // Dedicated Web Search & Grounded AI Search
  | "tavily"
  | "perplexity"
  | "brave-search"
  | "serper"
  | "exa"
  | "jina-search"
  | "searxng"
  | "gemini-search"
  | "openai-web-search"
  // Dedicated Vision / OCR APIs
  | "mistral-ocr"
  | "google-vision"
  | "azure-vision"
  | "ocr-space"
  // Speech-to-Text (STT)
  | "openai-whisper"
  | "deepgram"
  | "assemblyai"
  | "gemini-audio"
  | "elevenlabs-stt"
  | "azure-speech-stt"
  // Text-to-Speech (TTS)
  | "openai-tts"
  | "elevenlabs-tts"
  | "gemini-tts"
  | "google-cloud-tts"
  | "azure-speech-tts"
  | "cartesia-tts"
  // Universal Custom HTTP Adapter
  | "custom-http";

export type AiAuthMode =
  | "bearer"
  | "x-api-key"
  | "api-key"
  | "query-key"
  | "token"
  | "xi-api-key"
  | "subscription-token"
  | "ocp-apim-key"
  | "header-custom"
  | "basic"
  | "none";

export interface AiCustomHeader {
  key: string;
  value: string;
}

export type CustomHttpResponseType =
  | "json-text"
  | "raw-text"
  | "binary-audio"
  | "json-audio-base64";

export interface AiCustomHttpConfig {
  method: "POST" | "GET";
  contentType: string;
  bodyTemplate: string;
  responsePath: string;
  responseType: CustomHttpResponseType;
}

export interface AiServiceConfig {
  id: string;
  /** Numeric ID >= 10001 used to integrate seamlessly with native Hibi ServicesOrder / History */
  numericId: number;
  name: string;
  provider: string;
  capability: AiCapability;
  apiFormat: AiApiFormat;
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  authMode: AiAuthMode;
  authHeaderName?: string;
  model: string;
  apiVersion?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  // TTS / STT options
  voice?: string;
  speechSpeed?: number;
  audioFormat?: "mp3" | "wav" | "opus" | "aac" | "flac";
  // Web Search options
  searchDepth?: "basic" | "advanced";
  maxResults?: number;
  // Extensibility
  customHeaders: AiCustomHeader[];
  customHttp?: AiCustomHttpConfig;
  createdAt: string;
  updatedAt: string;
}

export interface AiServicesConfig {
  services: AiServiceConfig[];
  /** Exclusive active AI service ID for OCR (null = use built-in WinRT / OCR.Space) */
  activeOcrServiceId: string | null;
  /** Exclusive active AI service ID for STT (null = use built-in system speech) */
  activeSttServiceId: string | null;
  /** Exclusive active AI service ID for TTS (null = use built-in service TTS) */
  activeTtsServiceId: string | null;
}

export const DEFAULT_AI_SERVICES_CONFIG: AiServicesConfig = {
  services: [],
  activeOcrServiceId: null,
  activeSttServiceId: null,
  activeTtsServiceId: null,
};

export const AI_SERVICE_ID_BASE = 10000;

export interface AiTestResult {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  message: string;
  detail?: string;
  attempts?: number;
  retryAfterMs?: number | null;
  retryAfterHonored?: boolean;
}

export interface AiWebSearchSource {
  title: string;
  url: string;
  snippet: string;
  domain?: string;
}

export interface AiWebSearchOutput {
  answer: string;
  sources: AiWebSearchSource[];
  html: string;
  serviceLink: string;
}

export interface AiTtsOutput {
  audioBytes: Uint8Array;
  mimeType: string;
}

export interface AiValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

export interface AiPresetDefinition {
  id: string;
  label: string;
  provider: string;
  description: string;
  capability: AiCapability;
  apiFormat: AiApiFormat;
  baseUrl: string;
  authMode: AiAuthMode;
  authHeaderName?: string;
  defaultModel: string;
  defaultVoice?: string;
  apiVersion?: string;
  requiresKey: boolean;
  supportsModelFetch?: boolean;
  placeholderModel?: string;
  placeholderKey?: string;
  docsUrl?: string;
}

export interface AiFormatMeta {
  id: AiApiFormat;
  label: string;
  shortLabel: string;
  capabilities: AiCapability[];
  defaultAuthMode: AiAuthMode;
  defaultBaseUrl: string;
  requiresModel: boolean;
  requiresKeyByDefault: boolean;
  supportsVoice?: boolean;
  supportsSearchOptions?: boolean;
  supportsSystemPrompt?: boolean;
  supportsModelFetch?: boolean;
  hint: string;
}
