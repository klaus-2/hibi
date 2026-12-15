export type {
  AiContextWindowPair,
  AiProtocolAdapter,
  AiStreamCallbacks,
  AiStreamDeltaInfo,
  AiStreamResult,
  FetchLike,
  LlmCallInput,
  LlmCallOutput,
  OcrAdapterInput,
  RequestContext,
  StreamProviderHttpSpec,
  SttAdapterInput,
  TtsAdapterInput,
  WebSearchAdapterInput,
} from "./types";

export {
  appendQueryKeyIfNeeded,
  assertValidUrl,
  base64ToBytes,
  buildAuthHeaders,
  buildDefaultTranslationSystemPrompt,
  buildReadOnlyContextPromptBlock,
  buildWebSearchHtml,
  bytesToBase64,
  extractDomain,
  extractJsonPath,
  fetchJsonWithTimeout,
  fetchWithTimeout,
  formatHttpError,
  getFetch,
  htmlEscape,
  mimeToExt,
  pcm16ToWav,
  renderJsonTemplate,
  renderMarkdownLiteToHtml,
  safeHref,
  stripTrailingSlash,
} from "./core";

export {
  executeStreamingRequest,
  readChunkWithIdleTimeout,
  supportsAiStreaming,
  type ExecuteStreamingOptions,
} from "./streaming";

export {
  OPENAI_FORMATS,
  buildOpenAiStreamRequest,
  callOpenAiLlm,
  extractOpenAiChatContent,
  extractOpenAiNonStreamFallback,
  extractOpenAiResponsesText,
  fetchOpenAiModels,
  openaiAdapter,
  runOpenAiTts,
  runOpenAiWhisperStt,
} from "./adapters/openai";

export {
  GEMINI_FORMATS,
  buildGeminiStreamRequest,
  callGeminiLlm,
  extractGeminiGrounding,
  extractGeminiText,
  fetchGeminiModels,
  geminiAdapter,
  runGeminiAudioStt,
  runGeminiOrGoogleTts,
  runGoogleVisionOcr,
  runGoogleVisionOcrStructured,
} from "./adapters/gemini";

export {
  ANTHROPIC_FORMATS,
  anthropicAdapter,
  buildAnthropicStreamRequest,
  callAnthropicLlm,
  extractAnthropicText,
  fetchAnthropicModels,
} from "./adapters/anthropic";

export {
  AZURE_FORMATS,
  azureAdapter,
  buildAzureOpenAiStreamRequest,
  callAzureOpenAiLlm,
  runAzureSpeechStt,
  runAzureSpeechTts,
  runAzureVisionOcr,
  runAzureVisionOcrStructured,
} from "./adapters/azure";

export {
  DEEPL_FORMATS,
  buildDeepLAuthHeaders,
  callDeepLTranslate,
  deeplAdapter,
  fetchDeepLUsage,
  isDeepLApiService,
  normalizeDeepLLanguageCode,
  resolveDeepLEndpoint,
  type DeepLTranslationResult,
  type DeepLUsageSnapshot,
} from "./adapters/deepl";

export {
  COHERE_FORMATS,
  OLLAMA_FORMATS,
  buildCohereStreamRequest,
  buildOllamaStreamRequest,
  callCohereLlm,
  callOllamaLlm,
  cohereAdapter,
  extractCohereNonStreamFallback,
  extractOllamaNonStreamFallback,
  fetchOllamaModels,
  ollamaAdapter,
} from "./adapters/ollamaCohere";

export {
  DEDICATED_WEB_SEARCH_FORMATS,
  runDedicatedWebSearch,
  webSearchAdapter,
} from "./adapters/webSearch";

export {
  OCR_MEDIA_FORMATS,
  ocrMediaAdapter,
  runSpecializedOcr,
  runSpecializedOcrStructured,
  runSpecializedStt,
  runSpecializedTts,
} from "./adapters/ocrMedia";

export {
  CUSTOM_HTTP_FORMATS,
  customHttpAdapter,
  runCustomHttpText,
  runCustomHttpTts,
} from "./adapters/customHttp";

export {
  buildStreamProviderRequest,
  callLlmProvider,
  extractNonStreamJsonFallback,
  fetchAiModels,
  runAiConsensusSynthesis,
  runAiOcr,
  runAiOcrStructured,
  runAiStt,
  runAiTextTransform,
  runAiTranslation,
  runAiTranslationStream,
  runAiTts,
  runAiWebSearch,
  type ConsensusSynthesisRequest,
} from "./runners";

export { probeAiServiceHealth, testAiService } from "./health";
