import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";
import type {
  AiApiFormat,
  AiCapability,
  AiCustomHttpConfig,
  AiFormatMeta,
  AiPresetDefinition,
  AiServiceConfig,
} from "@/types/ai";

export interface CapabilityMeta {
  id: AiCapability;
  label: string;
  shortLabel: string;
  description: string;
  exclusive: boolean;
  exclusivityHint: string;
  nativeFallbackLabel: string;
}

export const AI_CAPABILITIES: CapabilityMeta[] = [
  {
    id: "translation",
    label: "Tradução",
    shortLabel: "Tradução",
    description: "Adiciona motores de IA ao Tradutor e ao Popup ao lado de Google, DeepL e demais.",
    exclusive: false,
    exclusivityHint: "Múltiplos serviços podem ficar ativos simultaneamente.",
    nativeFallbackLabel: "Motores nativos sempre disponíveis",
  },
  {
    id: "web_search",
    label: "Pesquisa & Dicionário",
    shortLabel: "Pesquisa & Dict",
    description: "Pesquisa web com IA, citações e dicionário inteligente contextual na aba Dicionário.",
    exclusive: false,
    exclusivityHint: "Múltiplos serviços podem ficar ativos simultaneamente.",
    nativeFallbackLabel: "Dicionários nativos sempre disponíveis",
  },
  {
    id: "ocr",
    label: "OCR / Visão",
    shortLabel: "OCR / Visão",
    description: "Reconhecimento de texto em capturas de tela e imagens usando modelos multimodais ou APIs de visão.",
    exclusive: true,
    exclusivityHint: "Apenas 1 serviço pode ficar ativo por vez (substitui o OCR padrão enquanto ativo).",
    nativeFallbackLabel: "Padrão Nativo (Windows WinRT / OCR.Space)",
  },
  {
    id: "stt",
    label: "Voz para Texto (STT)",
    shortLabel: "Voz (STT)",
    description: "Transcrição de voz do microfone para texto usando Whisper, Deepgram, Gemini, ElevenLabs e outros.",
    exclusive: true,
    exclusivityHint: "Apenas 1 serviço pode ficar ativo por vez (substitui a entrada de voz nativa enquanto ativo).",
    nativeFallbackLabel: "Padrão Nativo (Reconhecimento do Sistema)",
  },
  {
    id: "tts",
    label: "Texto para Voz (TTS)",
    shortLabel: "Áudio (TTS)",
    description: "Síntese de voz natural para ler originais e traduções em voz alta.",
    exclusive: true,
    exclusivityHint: "Apenas 1 serviço pode ficar ativo por vez (substitui o áudio padrão enquanto ativo).",
    nativeFallbackLabel: "Padrão Nativo (Áudio do Motor Atual)",
  },
];

export const CAPABILITY_MAP: Record<AiCapability, CapabilityMeta> = Object.fromEntries(
  AI_CAPABILITIES.map((c) => [c.id, c])
) as Record<AiCapability, CapabilityMeta>;

export function getLocalizedCapability(
  cap: AiCapability,
  t: ActiveTranslatorFn = translateNow
): CapabilityMeta {
  const base = CAPABILITY_MAP[cap];
  switch (cap) {
    case "translation":
      return {
        ...base,
        label: t("services_mgr.cap_translation_label", undefined, base.label),
        shortLabel: t("services_mgr.cap_translation_short", undefined, base.shortLabel),
        description: t("ui_ai_catalog.cap_translation_desc", undefined, base.description),
        exclusivityHint: t("services_mgr.cap_translation_hint", undefined, base.exclusivityHint),
        nativeFallbackLabel: t(
          "services_mgr.cap_translation_fallback",
          undefined,
          base.nativeFallbackLabel
        ),
      };
    case "web_search":
      return {
        ...base,
        label: t("services_mgr.cap_web_search_label", undefined, base.label),
        shortLabel: t("services_mgr.cap_web_search_short", undefined, base.shortLabel),
        description: t("ui_ai_catalog.cap_web_search_desc", undefined, base.description),
        exclusivityHint: t("services_mgr.cap_web_search_hint", undefined, base.exclusivityHint),
        nativeFallbackLabel: t(
          "services_mgr.cap_web_search_fallback",
          undefined,
          base.nativeFallbackLabel
        ),
      };
    case "ocr":
      return {
        ...base,
        label: t("services_mgr.cap_ocr_label", undefined, base.label),
        shortLabel: t("services_mgr.cap_ocr_short", undefined, base.shortLabel),
        description: t("ui_ai_catalog.cap_ocr_desc", undefined, base.description),
        exclusivityHint: t("services_mgr.cap_ocr_hint", undefined, base.exclusivityHint),
        nativeFallbackLabel: t("services_mgr.cap_ocr_fallback", undefined, base.nativeFallbackLabel),
      };
    case "stt":
      return {
        ...base,
        label: t("services_mgr.cap_stt_label", undefined, base.label),
        shortLabel: t("services_mgr.cap_stt_short", undefined, base.shortLabel),
        description: t("ui_ai_catalog.cap_stt_desc", undefined, base.description),
        exclusivityHint: t("services_mgr.cap_stt_hint", undefined, base.exclusivityHint),
        nativeFallbackLabel: t("services_mgr.cap_stt_fallback", undefined, base.nativeFallbackLabel),
      };
    case "tts":
      return {
        ...base,
        label: t("services_mgr.cap_tts_label", undefined, base.label),
        shortLabel: t("services_mgr.cap_tts_short", undefined, base.shortLabel),
        description: t("ui_ai_catalog.cap_tts_desc", undefined, base.description),
        exclusivityHint: t("services_mgr.cap_tts_hint", undefined, base.exclusivityHint),
        nativeFallbackLabel: t("services_mgr.cap_tts_fallback", undefined, base.nativeFallbackLabel),
      };
  }
}

export function getLocalizedCapabilities(
  t: ActiveTranslatorFn = translateNow
): CapabilityMeta[] {
  return AI_CAPABILITIES.map((c) => getLocalizedCapability(c.id, t));
}

export const AI_API_FORMATS: AiFormatMeta[] = [
  // LLM / Multimodal
  {
    id: "openai-chat",
    label: "OpenAI Chat Completions (Compatível)",
    shortLabel: "OpenAI Chat",
    capabilities: ["translation", "web_search", "ocr"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsSystemPrompt: true,
    supportsModelFetch: true,
    hint: "Compatível com OpenAI, OpenRouter, DeepSeek, Groq, Mistral, Together, Fireworks, xAI, LM Studio e vLLM.",
  },
  {
    id: "openai-responses",
    label: "OpenAI Responses API",
    shortLabel: "OpenAI Responses",
    capabilities: ["translation", "web_search", "ocr"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsSystemPrompt: true,
    supportsModelFetch: true,
    hint: "Formato /v1/responses com suporte nativo a texto e imagens.",
  },
  {
    id: "anthropic",
    label: "Anthropic Messages API (Claude)",
    shortLabel: "Anthropic",
    capabilities: ["translation", "web_search", "ocr"],
    defaultAuthMode: "x-api-key",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsSystemPrompt: true,
    supportsModelFetch: true,
    hint: "Endpoint /v1/messages com cabeçalho x-api-key e visão nativa.",
  },
  {
    id: "gemini",
    label: "Google Gemini REST API",
    shortLabel: "Gemini",
    capabilities: ["translation", "web_search", "ocr"],
    defaultAuthMode: "x-api-key",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsSystemPrompt: true,
    supportsModelFetch: true,
    hint: "Endpoint generateContent direto com suporte multimodal de texto e imagem.",
  },
  {
    id: "azure-openai",
    label: "Azure OpenAI Service",
    shortLabel: "Azure OpenAI",
    capabilities: ["translation", "web_search", "ocr"],
    defaultAuthMode: "api-key",
    defaultBaseUrl: "https://SEU-RECURSO.openai.azure.com",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsSystemPrompt: true,
    hint: "Informe o nome do deployment no campo Modelo e a api-version (ex: 2024-10-21).",
  },
  {
    id: "ollama",
    label: "Ollama Native API (Local / Remoto)",
    shortLabel: "Ollama",
    capabilities: ["translation", "web_search", "ocr"],
    defaultAuthMode: "none",
    defaultBaseUrl: "http://localhost:11434",
    requiresModel: true,
    requiresKeyByDefault: false,
    supportsSystemPrompt: true,
    supportsModelFetch: true,
    hint: "Executa modelos locais via /api/chat (inclui modelos de visão como llava, qwen2.5vl, gemma3).",
  },
  {
    id: "cohere",
    label: "Cohere v2 Chat API",
    shortLabel: "Cohere",
    capabilities: ["translation", "web_search"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://api.cohere.com/v2",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsSystemPrompt: true,
    hint: "Endpoint /v2/chat com modelos Command R / Command A.",
  },

  // Web Search & Grounded Search
  {
    id: "tavily",
    label: "Tavily AI Search API",
    shortLabel: "Tavily",
    capabilities: ["web_search"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://api.tavily.com",
    requiresModel: false,
    requiresKeyByDefault: true,
    supportsSearchOptions: true,
    hint: "Busca web otimizada para IA com resposta sintetizada e fontes verificadas.",
  },
  {
    id: "perplexity",
    label: "Perplexity Sonar Search API",
    shortLabel: "Perplexity",
    capabilities: ["web_search", "translation"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://api.perplexity.ai",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsSystemPrompt: true,
    hint: "Modelos Sonar com pesquisa web em tempo real e lista de citações.",
  },
  {
    id: "brave-search",
    label: "Brave Search API",
    shortLabel: "Brave Search",
    capabilities: ["web_search"],
    defaultAuthMode: "subscription-token",
    defaultBaseUrl: "https://api.search.brave.com/res/v1",
    requiresModel: false,
    requiresKeyByDefault: true,
    supportsSearchOptions: true,
    hint: "Índice web independente via cabeçalho X-Subscription-Token.",
  },
  {
    id: "serper",
    label: "Serper.dev (Google Search API)",
    shortLabel: "Serper",
    capabilities: ["web_search"],
    defaultAuthMode: "x-api-key",
    defaultBaseUrl: "https://google.serper.dev",
    requiresModel: false,
    requiresKeyByDefault: true,
    supportsSearchOptions: true,
    hint: "Resultados orgânicos, Knowledge Graph e Answer Box do Google em JSON.",
  },
  {
    id: "exa",
    label: "Exa AI Neural Search",
    shortLabel: "Exa AI",
    capabilities: ["web_search"],
    defaultAuthMode: "x-api-key",
    defaultBaseUrl: "https://api.exa.ai",
    requiresModel: false,
    requiresKeyByDefault: true,
    supportsSearchOptions: true,
    hint: "Pesquisa semântica neural com extração de trechos e resumo.",
  },
  {
    id: "jina-search",
    label: "Jina AI Search (s.jina.ai)",
    shortLabel: "Jina Search",
    capabilities: ["web_search"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://s.jina.ai",
    requiresModel: false,
    requiresKeyByDefault: false,
    supportsSearchOptions: true,
    hint: "Busca web estruturada em Markdown/JSON (chave opcional para maior cota).",
  },
  {
    id: "searxng",
    label: "SearXNG JSON API (Self-Hosted)",
    shortLabel: "SearXNG",
    capabilities: ["web_search"],
    defaultAuthMode: "none",
    defaultBaseUrl: "http://localhost:8080",
    requiresModel: false,
    requiresKeyByDefault: false,
    supportsSearchOptions: true,
    hint: "Instância própria de meta-busca SearXNG com formato JSON ativado.",
  },
  {
    id: "gemini-search",
    label: "Gemini + Google Search Grounding",
    shortLabel: "Gemini Search",
    capabilities: ["web_search"],
    defaultAuthMode: "x-api-key",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsSystemPrompt: true,
    supportsModelFetch: true,
    hint: "Ativa a ferramenta google_search no Gemini e retorna resposta + citações reais.",
  },
  {
    id: "openai-web-search",
    label: "OpenAI Responses + Web Search",
    shortLabel: "OpenAI Search",
    capabilities: ["web_search"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsSystemPrompt: true,
    supportsModelFetch: true,
    hint: "Usa /v1/responses com tool web_search_preview e extrai citações de URL.",
  },

  // Dedicated Vision / OCR
  {
    id: "mistral-ocr",
    label: "Mistral OCR API",
    shortLabel: "Mistral OCR",
    capabilities: ["ocr"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    hint: "Endpoint dedicado /v1/ocr com modelo mistral-ocr-latest.",
  },
  {
    id: "google-vision",
    label: "Google Cloud Vision OCR",
    shortLabel: "Google Vision",
    capabilities: ["ocr"],
    defaultAuthMode: "query-key",
    defaultBaseUrl: "https://vision.googleapis.com/v1",
    requiresModel: false,
    requiresKeyByDefault: true,
    hint: "DOCUMENT_TEXT_DETECTION de alta precisão para documentos e mangás.",
  },
  {
    id: "azure-vision",
    label: "Azure AI Vision Read API",
    shortLabel: "Azure Vision",
    capabilities: ["ocr"],
    defaultAuthMode: "ocp-apim-key",
    defaultBaseUrl: "https://SEU-RECURSO.cognitiveservices.azure.com",
    requiresModel: false,
    requiresKeyByDefault: true,
    hint: "Azure Computer Vision Image Analysis 4.0 (features=read).",
  },
  {
    id: "ocr-space",
    label: "OCR.Space REST API (BYOK)",
    shortLabel: "OCR.Space",
    capabilities: ["ocr"],
    defaultAuthMode: "api-key",
    defaultBaseUrl: "https://api.ocr.space/parse/image",
    requiresModel: false,
    requiresKeyByDefault: true,
    hint: "Chave própria OCR.Space (Engine 2) com suporte multilíngue.",
  },

  // Speech-to-Text (STT)
  {
    id: "openai-whisper",
    label: "OpenAI Whisper / Audio Transcriptions",
    shortLabel: "Whisper API",
    capabilities: ["stt"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    hint: "Compatível com OpenAI Whisper, Groq Whisper, Fireworks, Together e servidores Whisper locais.",
  },
  {
    id: "deepgram",
    label: "Deepgram Nova Listen API",
    shortLabel: "Deepgram",
    capabilities: ["stt"],
    defaultAuthMode: "token",
    defaultBaseUrl: "https://api.deepgram.com/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    hint: "Transcrição ultrarrápida via /v1/listen com modelos nova-3 / nova-2.",
  },
  {
    id: "assemblyai",
    label: "AssemblyAI Transcription API",
    shortLabel: "AssemblyAI",
    capabilities: ["stt"],
    defaultAuthMode: "header-custom",
    defaultBaseUrl: "https://api.assemblyai.com/v2",
    requiresModel: false,
    requiresKeyByDefault: true,
    hint: "Faz upload do áudio em /v2/upload e aguarda a transcrição em /v2/transcript.",
  },
  {
    id: "gemini-audio",
    label: "Google Gemini Audio STT",
    shortLabel: "Gemini Audio",
    capabilities: ["stt"],
    defaultAuthMode: "x-api-key",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsModelFetch: true,
    hint: "Envia áudio inline para modelos Gemini Flash/Pro para transcrição fiel.",
  },
  {
    id: "elevenlabs-stt",
    label: "ElevenLabs Scribe STT",
    shortLabel: "ElevenLabs STT",
    capabilities: ["stt"],
    defaultAuthMode: "xi-api-key",
    defaultBaseUrl: "https://api.elevenlabs.io/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    hint: "Endpoint /v1/speech-to-text com modelo scribe_v1.",
  },
  {
    id: "azure-speech-stt",
    label: "Azure AI Speech STT",
    shortLabel: "Azure STT",
    capabilities: ["stt"],
    defaultAuthMode: "ocp-apim-key",
    defaultBaseUrl: "https://brazilsouth.stt.speech.microsoft.com",
    requiresModel: false,
    requiresKeyByDefault: true,
    hint: "Reconhecimento de fala curto via REST API do Azure Speech.",
  },

  // Text-to-Speech (TTS)
  {
    id: "openai-tts",
    label: "OpenAI Audio Speech (Compatível)",
    shortLabel: "OpenAI TTS",
    capabilities: ["tts"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsVoice: true,
    hint: "Compatível com OpenAI (/v1/audio/speech), Kokoro-FastAPI, OpenedAI-Speech e LocalAI.",
  },
  {
    id: "elevenlabs-tts",
    label: "ElevenLabs Text-to-Speech",
    shortLabel: "ElevenLabs TTS",
    capabilities: ["tts"],
    defaultAuthMode: "xi-api-key",
    defaultBaseUrl: "https://api.elevenlabs.io/v1",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsVoice: true,
    hint: "Informe o Voice ID no campo Voz (ex: 21m00Tcm4TlvDq8ikWAM) e o modelo (eleven_multilingual_v2).",
  },
  {
    id: "gemini-tts",
    label: "Google Gemini Native TTS",
    shortLabel: "Gemini TTS",
    capabilities: ["tts"],
    defaultAuthMode: "x-api-key",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsVoice: true,
    hint: "Usa modelos Gemini TTS com saída de áudio WAV gerada automaticamente.",
  },
  {
    id: "google-cloud-tts",
    label: "Google Cloud Text-to-Speech",
    shortLabel: "Google Cloud TTS",
    capabilities: ["tts"],
    defaultAuthMode: "query-key",
    defaultBaseUrl: "https://texttospeech.googleapis.com/v1",
    requiresModel: false,
    requiresKeyByDefault: true,
    supportsVoice: true,
    hint: "Endpoint /v1/text:synthesize com vozes Neural2, Studio ou Chirp.",
  },
  {
    id: "azure-speech-tts",
    label: "Azure AI Speech Neural TTS",
    shortLabel: "Azure TTS",
    capabilities: ["tts"],
    defaultAuthMode: "ocp-apim-key",
    defaultBaseUrl: "https://brazilsouth.tts.speech.microsoft.com",
    requiresModel: false,
    requiresKeyByDefault: true,
    supportsVoice: true,
    hint: "Vozes neurais SSML do Azure (ex: pt-BR-FranciscaNeural, en-US-JennyNeural).",
  },
  {
    id: "cartesia-tts",
    label: "Cartesia Sonic TTS",
    shortLabel: "Cartesia TTS",
    capabilities: ["tts"],
    defaultAuthMode: "x-api-key",
    defaultBaseUrl: "https://api.cartesia.ai",
    requiresModel: true,
    requiresKeyByDefault: true,
    supportsVoice: true,
    hint: "Síntese de baixíssima latência via /tts/bytes.",
  },

  // Custom HTTP
  {
    id: "custom-http",
    label: "HTTP / JSON Personalizado (Qualquer API)",
    shortLabel: "Custom HTTP",
    capabilities: ["translation", "web_search", "ocr", "stt", "tts"],
    defaultAuthMode: "bearer",
    defaultBaseUrl: "https://seu-endpoint.exemplo/v1/run",
    requiresModel: false,
    requiresKeyByDefault: false,
    supportsSystemPrompt: true,
    hint: "Configure método, template JSON com placeholders ({{text}}, {{image_base64}}, {{audio_base64}}, {{query}}) e caminho da resposta.",
  },
];

export const FORMAT_META_MAP: Record<AiApiFormat, AiFormatMeta> = Object.fromEntries(
  AI_API_FORMATS.map((f) => [f.id, f])
) as Record<AiApiFormat, AiFormatMeta>;

function localizeFormatLabel(
  id: AiApiFormat,
  fallback: string,
  t: ActiveTranslatorFn
): string {
  switch (id) {
    case "openai-chat":
      return t("ui_ai_catalog.fmt_openai_chat_label", undefined, fallback);
    case "ollama":
      return t("ui_ai_catalog.fmt_ollama_label", undefined, fallback);
    case "openai-tts":
      return t("ui_ai_catalog.fmt_openai_tts_label", undefined, fallback);
    case "custom-http":
      return t("ui_ai_catalog.fmt_custom_http_label", undefined, fallback);
    default:
      return fallback;
  }
}

function localizeFormatHint(
  id: AiApiFormat,
  fallback: string,
  t: ActiveTranslatorFn
): string {
  switch (id) {
    case "openai-chat":
      return t("ui_ai_catalog.fmt_openai_chat_hint", undefined, fallback);
    case "openai-responses":
      return t("ui_ai_catalog.fmt_openai_responses_hint", undefined, fallback);
    case "anthropic":
      return t("ui_ai_catalog.fmt_anthropic_hint", undefined, fallback);
    case "gemini":
      return t("ui_ai_catalog.fmt_gemini_hint", undefined, fallback);
    case "azure-openai":
      return t("ui_ai_catalog.fmt_azure_openai_hint", undefined, fallback);
    case "ollama":
      return t("ui_ai_catalog.fmt_ollama_hint", undefined, fallback);
    case "cohere":
      return t("ui_ai_catalog.fmt_cohere_hint", undefined, fallback);
    case "tavily":
      return t("ui_ai_catalog.fmt_tavily_hint", undefined, fallback);
    case "perplexity":
      return t("ui_ai_catalog.fmt_perplexity_hint", undefined, fallback);
    case "brave-search":
      return t("ui_ai_catalog.fmt_brave_search_hint", undefined, fallback);
    case "serper":
      return t("ui_ai_catalog.fmt_serper_hint", undefined, fallback);
    case "exa":
      return t("ui_ai_catalog.fmt_exa_hint", undefined, fallback);
    case "jina-search":
      return t("ui_ai_catalog.fmt_jina_search_hint", undefined, fallback);
    case "searxng":
      return t("ui_ai_catalog.fmt_searxng_hint", undefined, fallback);
    case "gemini-search":
      return t("ui_ai_catalog.fmt_gemini_search_hint", undefined, fallback);
    case "openai-web-search":
      return t("ui_ai_catalog.fmt_openai_web_search_hint", undefined, fallback);
    case "mistral-ocr":
      return t("ui_ai_catalog.fmt_mistral_ocr_hint", undefined, fallback);
    case "google-vision":
      return t("ui_ai_catalog.fmt_google_vision_hint", undefined, fallback);
    case "azure-vision":
      return t("ui_ai_catalog.fmt_azure_vision_hint", undefined, fallback);
    case "ocr-space":
      return t("ui_ai_catalog.fmt_ocr_space_hint", undefined, fallback);
    case "openai-whisper":
      return t("ui_ai_catalog.fmt_openai_whisper_hint", undefined, fallback);
    case "deepgram":
      return t("ui_ai_catalog.fmt_deepgram_hint", undefined, fallback);
    case "assemblyai":
      return t("ui_ai_catalog.fmt_assemblyai_hint", undefined, fallback);
    case "gemini-audio":
      return t("ui_ai_catalog.fmt_gemini_audio_hint", undefined, fallback);
    case "elevenlabs-stt":
      return t("ui_ai_catalog.fmt_elevenlabs_stt_hint", undefined, fallback);
    case "azure-speech-stt":
      return t("ui_ai_catalog.fmt_azure_speech_stt_hint", undefined, fallback);
    case "openai-tts":
      return t("ui_ai_catalog.fmt_openai_tts_hint", undefined, fallback);
    case "elevenlabs-tts":
      return t("ui_ai_catalog.fmt_elevenlabs_tts_hint", undefined, fallback);
    case "gemini-tts":
      return t("ui_ai_catalog.fmt_gemini_tts_hint", undefined, fallback);
    case "google-cloud-tts":
      return t("ui_ai_catalog.fmt_google_cloud_tts_hint", undefined, fallback);
    case "azure-speech-tts":
      return t("ui_ai_catalog.fmt_azure_speech_tts_hint", undefined, fallback);
    case "cartesia-tts":
      return t("ui_ai_catalog.fmt_cartesia_tts_hint", undefined, fallback);
    case "custom-http":
      return t("ui_ai_catalog.fmt_custom_http_hint", undefined, fallback);
  }
}

export function getLocalizedApiFormat(
  id: AiApiFormat,
  t: ActiveTranslatorFn = translateNow
): AiFormatMeta {
  const base = FORMAT_META_MAP[id];
  return {
    ...base,
    label: localizeFormatLabel(id, base.label, t),
    hint: localizeFormatHint(id, base.hint, t),
  };
}

export function getLocalizedApiFormats(
  t: ActiveTranslatorFn = translateNow
): AiFormatMeta[] {
  return AI_API_FORMATS.map((f) => getLocalizedApiFormat(f.id, t));
}

export function getFormatsForCapability(
  cap: AiCapability,
  t: ActiveTranslatorFn = translateNow
): AiFormatMeta[] {
  return AI_API_FORMATS.filter((f) => f.capabilities.includes(cap)).map((f) =>
    getLocalizedApiFormat(f.id, t)
  );
}

export const AI_PRESETS: AiPresetDefinition[] = [
  // Translation presets
  {
    id: "preset-openai-tr",
    label: "OpenAI (GPT-4o mini)",
    provider: "OpenAI",
    description: "Tradução natural e contextual via Chat Completions.",
    capability: "translation",
    apiFormat: "openai-chat",
    baseUrl: "https://api.openai.com/v1",
    authMode: "bearer",
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "sk-...",
  },
  {
    id: "preset-anthropic-tr",
    label: "Anthropic Claude",
    provider: "Anthropic",
    description: "Nuance literária e fidelidade idiomática com Claude.",
    capability: "translation",
    apiFormat: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    authMode: "x-api-key",
    defaultModel: "claude-sonnet-4-20250514",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "sk-ant-...",
  },
  {
    id: "preset-gemini-tr",
    label: "Google Gemini",
    provider: "Google",
    description: "Rápido e multilíngue via Gemini REST API.",
    capability: "translation",
    apiFormat: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    authMode: "x-api-key",
    defaultModel: "gemini-2.5-flash",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "AIza...",
  },
  {
    id: "preset-openrouter-tr",
    label: "OpenRouter",
    provider: "OpenRouter",
    description: "Acesso a centenas de modelos com uma única chave BYOK.",
    capability: "translation",
    apiFormat: "openai-chat",
    baseUrl: "https://openrouter.ai/api/v1",
    authMode: "bearer",
    defaultModel: "openai/gpt-4o-mini",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "sk-or-...",
  },
  {
    id: "preset-deepseek-tr",
    label: "DeepSeek",
    provider: "DeepSeek",
    description: "Excelente custo-benefício em idiomas asiáticos e ocidentais.",
    capability: "translation",
    apiFormat: "openai-chat",
    baseUrl: "https://api.deepseek.com/v1",
    authMode: "bearer",
    defaultModel: "deepseek-chat",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "sk-...",
  },
  {
    id: "preset-groq-tr",
    label: "Groq (Llama ultra-rápido)",
    provider: "Groq",
    description: "Inferência instantânea compatível com OpenAI.",
    capability: "translation",
    apiFormat: "openai-chat",
    baseUrl: "https://api.groq.com/openai/v1",
    authMode: "bearer",
    defaultModel: "llama-3.3-70b-versatile",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "gsk_...",
  },
  {
    id: "preset-ollama-translategemma-tr",
    label: "TranslateGemma 4B (Ollama)",
    provider: "Ollama",
    description: "Dedicated open-weights offline translation model via local Ollama.",
    capability: "translation",
    apiFormat: "ollama",
    baseUrl: "http://localhost:11434",
    authMode: "none",
    defaultModel: "translategemma:4b",
    requiresKey: false,
    supportsModelFetch: true,
  },
  {
    id: "preset-lmstudio-translategemma-tr",
    label: "TranslateGemma 4B (LM Studio)",
    provider: "LM Studio",
    description: "Local TranslateGemma GGUF/MLX running on LM Studio OpenAI server.",
    capability: "translation",
    apiFormat: "openai-chat",
    baseUrl: "http://localhost:1234/v1",
    authMode: "none",
    defaultModel: "translategemma-4b-it",
    requiresKey: false,
    supportsModelFetch: true,
  },
  {
    id: "preset-ollama-tr",
    label: "Ollama (Local / Privado)",
    provider: "Ollama",
    description: "Tradução 100% offline rodando no seu computador.",
    capability: "translation",
    apiFormat: "ollama",
    baseUrl: "http://localhost:11434",
    authMode: "none",
    defaultModel: "qwen2.5:7b",
    requiresKey: false,
    supportsModelFetch: true,
  },
  {
    id: "preset-lmstudio-tr",
    label: "LM Studio (Local OpenAI)",
    provider: "LM Studio",
    description: "Servidor local compatível com OpenAI em localhost:1234.",
    capability: "translation",
    apiFormat: "openai-chat",
    baseUrl: "http://localhost:1234/v1",
    authMode: "none",
    defaultModel: "local-model",
    requiresKey: false,
    supportsModelFetch: true,
  },
  {
    id: "preset-azure-openai-tr",
    label: "Azure OpenAI",
    provider: "Azure",
    description: "Endpoint corporativo Azure OpenAI com api-version.",
    capability: "translation",
    apiFormat: "azure-openai",
    baseUrl: "https://SEU-RECURSO.openai.azure.com",
    authMode: "api-key",
    defaultModel: "gpt-4o-mini",
    apiVersion: "2024-10-21",
    requiresKey: true,
  },

  // Web Search & AI Dictionary presets
  {
    id: "preset-tavily-ws",
    label: "Tavily AI Search",
    provider: "Tavily",
    description: "Pesquisa web em tempo real com resumo e links de fontes.",
    capability: "web_search",
    apiFormat: "tavily",
    baseUrl: "https://api.tavily.com",
    authMode: "bearer",
    defaultModel: "",
    requiresKey: true,
    placeholderKey: "tvly-...",
  },
  {
    id: "preset-perplexity-ws",
    label: "Perplexity Sonar",
    provider: "Perplexity",
    description: "Pesquisa web sintetizada por IA com citações numeradas.",
    capability: "web_search",
    apiFormat: "perplexity",
    baseUrl: "https://api.perplexity.ai",
    authMode: "bearer",
    defaultModel: "sonar",
    requiresKey: true,
    placeholderKey: "pplx-...",
  },
  {
    id: "preset-gemini-search-ws",
    label: "Gemini + Google Search",
    provider: "Google",
    description: "Gemini com Google Search grounding e citações da web.",
    capability: "web_search",
    apiFormat: "gemini-search",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    authMode: "x-api-key",
    defaultModel: "gemini-2.5-flash",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "AIza...",
  },
  {
    id: "preset-brave-ws",
    label: "Brave Search API",
    provider: "Brave",
    description: "Pesquisa web direta pelo índice independente do Brave.",
    capability: "web_search",
    apiFormat: "brave-search",
    baseUrl: "https://api.search.brave.com/res/v1",
    authMode: "subscription-token",
    defaultModel: "",
    requiresKey: true,
    placeholderKey: "BSA...",
  },
  {
    id: "preset-serper-ws",
    label: "Serper (Google Search)",
    provider: "Serper",
    description: "Busca Google com Knowledge Graph e resultados orgânicos.",
    capability: "web_search",
    apiFormat: "serper",
    baseUrl: "https://google.serper.dev",
    authMode: "x-api-key",
    defaultModel: "",
    requiresKey: true,
  },
  {
    id: "preset-exa-ws",
    label: "Exa AI Search",
    provider: "Exa",
    description: "Pesquisa neural semântica para termos técnicos e artigos.",
    capability: "web_search",
    apiFormat: "exa",
    baseUrl: "https://api.exa.ai",
    authMode: "x-api-key",
    defaultModel: "",
    requiresKey: true,
  },
  {
    id: "preset-openai-search-ws",
    label: "OpenAI Web Search",
    provider: "OpenAI",
    description: "Responses API com ferramenta web_search_preview.",
    capability: "web_search",
    apiFormat: "openai-web-search",
    baseUrl: "https://api.openai.com/v1",
    authMode: "bearer",
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
    supportsModelFetch: true,
  },
  {
    id: "preset-searxng-ws",
    label: "SearXNG (Self-Hosted)",
    provider: "SearXNG",
    description: "Meta-busca privada hospedada por você (sem API key).",
    capability: "web_search",
    apiFormat: "searxng",
    baseUrl: "http://localhost:8080",
    authMode: "none",
    defaultModel: "",
    requiresKey: false,
  },
  {
    id: "preset-ai-dict-openai",
    label: "Dicionário IA (OpenAI / Compat.)",
    provider: "OpenAI",
    description: "Definições ricas, pronúncia, exemplos e etimologia por LLM.",
    capability: "web_search",
    apiFormat: "openai-chat",
    baseUrl: "https://api.openai.com/v1",
    authMode: "bearer",
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
    supportsModelFetch: true,
  },

  // OCR / Vision presets
  {
    id: "preset-gemini-ocr",
    label: "Gemini Vision OCR",
    provider: "Google",
    description: "Excelente leitura de mangás, PDFs, jogos e texto vertical.",
    capability: "ocr",
    apiFormat: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    authMode: "x-api-key",
    defaultModel: "gemini-2.5-flash",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "AIza...",
  },
  {
    id: "preset-openai-ocr",
    label: "OpenAI Vision (GPT-4o)",
    provider: "OpenAI",
    description: "Reconhecimento multimodal de imagens com preservação de layout.",
    capability: "ocr",
    apiFormat: "openai-chat",
    baseUrl: "https://api.openai.com/v1",
    authMode: "bearer",
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "sk-...",
  },
  {
    id: "preset-anthropic-ocr",
    label: "Claude Vision OCR",
    provider: "Anthropic",
    description: "Leitura precisa de texto denso e manuscrito via Claude.",
    capability: "ocr",
    apiFormat: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    authMode: "x-api-key",
    defaultModel: "claude-sonnet-4-20250514",
    requiresKey: true,
    supportsModelFetch: true,
    placeholderKey: "sk-ant-...",
  },
  {
    id: "preset-mistral-ocr",
    label: "Mistral OCR",
    provider: "Mistral",
    description: "API dedicada de OCR de documentos em alta velocidade.",
    capability: "ocr",
    apiFormat: "mistral-ocr",
    baseUrl: "https://api.mistral.ai/v1",
    authMode: "bearer",
    defaultModel: "mistral-ocr-latest",
    requiresKey: true,
  },
  {
    id: "preset-ollama-ocr",
    label: "Ollama Vision (Local)",
    provider: "Ollama",
    description: "OCR 100% local com qwen2.5vl, gemma3 ou llava.",
    capability: "ocr",
    apiFormat: "ollama",
    baseUrl: "http://localhost:11434",
    authMode: "none",
    defaultModel: "qwen2.5vl:7b",
    requiresKey: false,
    supportsModelFetch: true,
  },
  {
    id: "preset-lmstudio-qwenvl-ocr",
    label: "Qwen2.5-VL 7B OCR (LM Studio)",
    provider: "LM Studio",
    description: "Local Vision OCR with Qwen2.5-VL on LM Studio without cloud uploads.",
    capability: "ocr",
    apiFormat: "openai-chat",
    baseUrl: "http://localhost:1234/v1",
    authMode: "none",
    defaultModel: "qwen2.5-vl-7b-instruct",
    requiresKey: false,
    supportsModelFetch: true,
  },
  {
    id: "preset-google-vision-ocr",
    label: "Google Cloud Vision",
    provider: "Google Cloud",
    description: "API dedicada DOCUMENT_TEXT_DETECTION.",
    capability: "ocr",
    apiFormat: "google-vision",
    baseUrl: "https://vision.googleapis.com/v1",
    authMode: "query-key",
    defaultModel: "",
    requiresKey: true,
  },

  // STT presets
  {
    id: "preset-openai-whisper",
    label: "OpenAI Whisper",
    provider: "OpenAI",
    description: "Transcrição multilíngue via /v1/audio/transcriptions.",
    capability: "stt",
    apiFormat: "openai-whisper",
    baseUrl: "https://api.openai.com/v1",
    authMode: "bearer",
    defaultModel: "gpt-4o-mini-transcribe",
    requiresKey: true,
    placeholderKey: "sk-...",
  },
  {
    id: "preset-groq-whisper",
    label: "Groq Whisper Turbo",
    provider: "Groq",
    description: "Whisper Large v3 Turbo em milissegundos.",
    capability: "stt",
    apiFormat: "openai-whisper",
    baseUrl: "https://api.groq.com/openai/v1",
    authMode: "bearer",
    defaultModel: "whisper-large-v3-turbo",
    requiresKey: true,
    placeholderKey: "gsk_...",
  },
  {
    id: "preset-deepgram-stt",
    label: "Deepgram Nova-3",
    provider: "Deepgram",
    description: "STT em tempo real com alta precisão em português e inglês.",
    capability: "stt",
    apiFormat: "deepgram",
    baseUrl: "https://api.deepgram.com/v1",
    authMode: "token",
    defaultModel: "nova-3",
    requiresKey: true,
  },
  {
    id: "preset-gemini-stt",
    label: "Gemini Audio STT",
    provider: "Google",
    description: "Transcrição direta por áudio multimodal no Gemini.",
    capability: "stt",
    apiFormat: "gemini-audio",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    authMode: "x-api-key",
    defaultModel: "gemini-2.5-flash",
    requiresKey: true,
  },
  {
    id: "preset-elevenlabs-stt",
    label: "ElevenLabs Scribe",
    provider: "ElevenLabs",
    description: "Transcrição de estúdio via ElevenLabs Scribe v1.",
    capability: "stt",
    apiFormat: "elevenlabs-stt",
    baseUrl: "https://api.elevenlabs.io/v1",
    authMode: "xi-api-key",
    defaultModel: "scribe_v1",
    requiresKey: true,
  },
  {
    id: "preset-local-whisper",
    label: "Whisper Local (Faster-Whisper)",
    provider: "Local",
    description: "Servidor local compatível com /v1/audio/transcriptions.",
    capability: "stt",
    apiFormat: "openai-whisper",
    baseUrl: "http://localhost:8000/v1",
    authMode: "none",
    defaultModel: "whisper-1",
    requiresKey: false,
  },

  // TTS presets
  {
    id: "preset-openai-tts",
    label: "OpenAI TTS (gpt-4o-mini-tts)",
    provider: "OpenAI",
    description: "Vozes expressivas e naturais em MP3/WAV.",
    capability: "tts",
    apiFormat: "openai-tts",
    baseUrl: "https://api.openai.com/v1",
    authMode: "bearer",
    defaultModel: "gpt-4o-mini-tts",
    defaultVoice: "alloy",
    requiresKey: true,
    placeholderKey: "sk-...",
  },
  {
    id: "preset-elevenlabs-tts",
    label: "ElevenLabs TTS",
    provider: "ElevenLabs",
    description: "Síntese de voz ultrarrealista multilíngue.",
    capability: "tts",
    apiFormat: "elevenlabs-tts",
    baseUrl: "https://api.elevenlabs.io/v1",
    authMode: "xi-api-key",
    defaultModel: "eleven_multilingual_v2",
    defaultVoice: "21m00Tcm4TlvDq8ikWAM",
    requiresKey: true,
  },
  {
    id: "preset-gemini-tts",
    label: "Gemini Native TTS",
    provider: "Google",
    description: "Síntese de voz nativa pelo Gemini (Kore, Puck, Aoede...).",
    capability: "tts",
    apiFormat: "gemini-tts",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    authMode: "x-api-key",
    defaultModel: "gemini-2.5-flash-preview-tts",
    defaultVoice: "Kore",
    requiresKey: true,
  },
  {
    id: "preset-google-cloud-tts",
    label: "Google Cloud TTS",
    provider: "Google Cloud",
    description: "Vozes Neural2 / WaveNet do Google Cloud.",
    capability: "tts",
    apiFormat: "google-cloud-tts",
    baseUrl: "https://texttospeech.googleapis.com/v1",
    authMode: "query-key",
    defaultModel: "",
    defaultVoice: "pt-BR-Neural2-A",
    requiresKey: true,
  },
  {
    id: "preset-azure-tts",
    label: "Azure Neural TTS",
    provider: "Azure",
    description: "Vozes neurais SSML do Azure Cognitive Services.",
    capability: "tts",
    apiFormat: "azure-speech-tts",
    baseUrl: "https://brazilsouth.tts.speech.microsoft.com",
    authMode: "ocp-apim-key",
    defaultModel: "",
    defaultVoice: "pt-BR-FranciscaNeural",
    requiresKey: true,
  },
  {
    id: "preset-cartesia-tts",
    label: "Cartesia Sonic",
    provider: "Cartesia",
    description: "Voz em tempo real de baixíssima latência.",
    capability: "tts",
    apiFormat: "cartesia-tts",
    baseUrl: "https://api.cartesia.ai",
    authMode: "x-api-key",
    defaultModel: "sonic-2",
    defaultVoice: "a0e99841-438c-4a64-b679-ae501e7d6091",
    requiresKey: true,
  },
  {
    id: "preset-kokoro-local-tts",
    label: "Kokoro-FastAPI (Local TTS)",
    provider: "Local",
    description: "TTS offline local compatível com OpenAI /v1/audio/speech.",
    capability: "tts",
    apiFormat: "openai-tts",
    baseUrl: "http://localhost:8880/v1",
    authMode: "none",
    defaultModel: "kokoro",
    defaultVoice: "af_bella",
    requiresKey: false,
  },
];

function localizePresetLabel(
  id: string,
  fallback: string,
  t: ActiveTranslatorFn
): string {
  switch (id) {
    case "preset-groq-tr":
      return t("ui_ai_catalog.preset_groq_tr_label", undefined, fallback);
    case "preset-ollama-tr":
      return t("ui_ai_catalog.preset_ollama_tr_label", undefined, fallback);
    case "preset-ai-dict-openai":
      return t("ui_ai_catalog.preset_ai_dict_openai_label", undefined, fallback);
    case "preset-local-whisper":
      return t("ui_ai_catalog.preset_local_whisper_label", undefined, fallback);
    default:
      return fallback;
  }
}

function localizePresetDescription(
  id: string,
  fallback: string,
  t: ActiveTranslatorFn
): string {
  switch (id) {
    case "preset-openai-tr":
      return t("ui_ai_catalog.preset_openai_tr_desc", undefined, fallback);
    case "preset-anthropic-tr":
      return t("ui_ai_catalog.preset_anthropic_tr_desc", undefined, fallback);
    case "preset-gemini-tr":
      return t("ui_ai_catalog.preset_gemini_tr_desc", undefined, fallback);
    case "preset-openrouter-tr":
      return t("ui_ai_catalog.preset_openrouter_tr_desc", undefined, fallback);
    case "preset-deepseek-tr":
      return t("ui_ai_catalog.preset_deepseek_tr_desc", undefined, fallback);
    case "preset-groq-tr":
      return t("ui_ai_catalog.preset_groq_tr_desc", undefined, fallback);
    case "preset-ollama-translategemma-tr":
      return t("ui_ai_catalog.preset_ollama_translategemma_tr_desc", undefined, fallback);
    case "preset-lmstudio-translategemma-tr":
      return t("ui_ai_catalog.preset_lmstudio_translategemma_tr_desc", undefined, fallback);
    case "preset-ollama-tr":
      return t("ui_ai_catalog.preset_ollama_tr_desc", undefined, fallback);
    case "preset-lmstudio-tr":
      return t("ui_ai_catalog.preset_lmstudio_tr_desc", undefined, fallback);
    case "preset-azure-openai-tr":
      return t("ui_ai_catalog.preset_azure_openai_tr_desc", undefined, fallback);
    case "preset-tavily-ws":
      return t("ui_ai_catalog.preset_tavily_ws_desc", undefined, fallback);
    case "preset-perplexity-ws":
      return t("ui_ai_catalog.preset_perplexity_ws_desc", undefined, fallback);
    case "preset-gemini-search-ws":
      return t("ui_ai_catalog.preset_gemini_search_ws_desc", undefined, fallback);
    case "preset-brave-ws":
      return t("ui_ai_catalog.preset_brave_ws_desc", undefined, fallback);
    case "preset-serper-ws":
      return t("ui_ai_catalog.preset_serper_ws_desc", undefined, fallback);
    case "preset-exa-ws":
      return t("ui_ai_catalog.preset_exa_ws_desc", undefined, fallback);
    case "preset-openai-search-ws":
      return t("ui_ai_catalog.preset_openai_search_ws_desc", undefined, fallback);
    case "preset-searxng-ws":
      return t("ui_ai_catalog.preset_searxng_ws_desc", undefined, fallback);
    case "preset-ai-dict-openai":
      return t("ui_ai_catalog.preset_ai_dict_openai_desc", undefined, fallback);
    case "preset-gemini-ocr":
      return t("ui_ai_catalog.preset_gemini_ocr_desc", undefined, fallback);
    case "preset-openai-ocr":
      return t("ui_ai_catalog.preset_openai_ocr_desc", undefined, fallback);
    case "preset-anthropic-ocr":
      return t("ui_ai_catalog.preset_anthropic_ocr_desc", undefined, fallback);
    case "preset-mistral-ocr":
      return t("ui_ai_catalog.preset_mistral_ocr_desc", undefined, fallback);
    case "preset-ollama-ocr":
      return t("ui_ai_catalog.preset_ollama_ocr_desc", undefined, fallback);
    case "preset-lmstudio-qwenvl-ocr":
      return t("ui_ai_catalog.preset_lmstudio_qwenvl_ocr_desc", undefined, fallback);
    case "preset-google-vision-ocr":
      return t("ui_ai_catalog.preset_google_vision_ocr_desc", undefined, fallback);
    case "preset-openai-whisper":
      return t("ui_ai_catalog.preset_openai_whisper_desc", undefined, fallback);
    case "preset-groq-whisper":
      return t("ui_ai_catalog.preset_groq_whisper_desc", undefined, fallback);
    case "preset-deepgram-stt":
      return t("ui_ai_catalog.preset_deepgram_stt_desc", undefined, fallback);
    case "preset-gemini-stt":
      return t("ui_ai_catalog.preset_gemini_stt_desc", undefined, fallback);
    case "preset-elevenlabs-stt":
      return t("ui_ai_catalog.preset_elevenlabs_stt_desc", undefined, fallback);
    case "preset-local-whisper":
      return t("ui_ai_catalog.preset_local_whisper_desc", undefined, fallback);
    case "preset-openai-tts":
      return t("ui_ai_catalog.preset_openai_tts_desc", undefined, fallback);
    case "preset-elevenlabs-tts":
      return t("ui_ai_catalog.preset_elevenlabs_tts_desc", undefined, fallback);
    case "preset-gemini-tts":
      return t("ui_ai_catalog.preset_gemini_tts_desc", undefined, fallback);
    case "preset-google-cloud-tts":
      return t("ui_ai_catalog.preset_google_cloud_tts_desc", undefined, fallback);
    case "preset-azure-tts":
      return t("ui_ai_catalog.preset_azure_tts_desc", undefined, fallback);
    case "preset-cartesia-tts":
      return t("ui_ai_catalog.preset_cartesia_tts_desc", undefined, fallback);
    case "preset-kokoro-local-tts":
      return t("ui_ai_catalog.preset_kokoro_local_tts_desc", undefined, fallback);
    default:
      return fallback;
  }
}

export function localizePreset(
  preset: AiPresetDefinition,
  t: ActiveTranslatorFn = translateNow
): AiPresetDefinition {
  return {
    ...preset,
    label: localizePresetLabel(preset.id, preset.label, t),
    description: localizePresetDescription(preset.id, preset.description, t),
  };
}

export function getLocalizedPresets(
  t: ActiveTranslatorFn = translateNow
): AiPresetDefinition[] {
  return AI_PRESETS.map((p) => localizePreset(p, t));
}

export function getPresetsForCapability(
  cap: AiCapability,
  t: ActiveTranslatorFn = translateNow
): AiPresetDefinition[] {
  return AI_PRESETS.filter((p) => p.capability === cap).map((p) => localizePreset(p, t));
}

export function defaultCustomHttpForCapability(cap: AiCapability): AiCustomHttpConfig {
  switch (cap) {
    case "translation":
      return {
        method: "POST",
        contentType: "application/json",
        bodyTemplate: JSON.stringify(
          {
            model: "{{model}}",
            messages: [
              { role: "system", content: "{{prompt}}" },
              { role: "user", content: "{{text}}" },
            ],
          },
          null,
          2
        ),
        responsePath: "choices.0.message.content",
        responseType: "json-text",
      };
    case "web_search":
      return {
        method: "POST",
        contentType: "application/json",
        bodyTemplate: JSON.stringify({ query: "{{query}}", max_results: 5 }, null, 2),
        responsePath: "answer",
        responseType: "json-text",
      };
    case "ocr":
      return {
        method: "POST",
        contentType: "application/json",
        bodyTemplate: JSON.stringify(
          {
            model: "{{model}}",
            prompt: "{{prompt}}",
            image: "{{image_base64}}",
          },
          null,
          2
        ),
        responsePath: "text",
        responseType: "json-text",
      };
    case "stt":
      return {
        method: "POST",
        contentType: "application/json",
        bodyTemplate: JSON.stringify(
          {
            model: "{{model}}",
            audio_base64: "{{audio_base64}}",
            language: "{{language}}",
          },
          null,
          2
        ),
        responsePath: "text",
        responseType: "json-text",
      };
    case "tts":
      return {
        method: "POST",
        contentType: "application/json",
        bodyTemplate: JSON.stringify(
          {
            model: "{{model}}",
            voice: "{{voice}}",
            input: "{{text}}",
          },
          null,
          2
        ),
        responsePath: "",
        responseType: "binary-audio",
      };
  }
}

export function createDraftFromPreset(
  preset: AiPresetDefinition,
  id: string,
  numericId: number
): AiServiceConfig {
  const now = new Date().toISOString();
  return {
    id,
    numericId,
    name: preset.label,
    provider: preset.provider,
    capability: preset.capability,
    apiFormat: preset.apiFormat,
    enabled: true,
    baseUrl: preset.baseUrl,
    apiKey: "",
    authMode: preset.authMode,
    authHeaderName: preset.authHeaderName,
    model: preset.defaultModel,
    apiVersion: preset.apiVersion,
    systemPrompt: "",
    temperature: preset.capability === "translation" ? 0.2 : 0.4,
    maxTokens: 2048,
    timeoutMs: 30000,
    voice: preset.defaultVoice,
    speechSpeed: 1.0,
    audioFormat: "mp3",
    searchDepth: "basic",
    maxResults: 5,
    customHeaders: [],
    customHttp:
      preset.apiFormat === "custom-http"
        ? defaultCustomHttpForCapability(preset.capability)
        : undefined,
    createdAt: now,
    updatedAt: now,
  };
}

export function createBlankAiService(
  capability: AiCapability,
  id: string,
  numericId: number
): AiServiceConfig {
  const formats = getFormatsForCapability(capability);
  const firstFormat = formats[0] ?? FORMAT_META_MAP["custom-http"];
  const now = new Date().toISOString();
  return {
    id,
    numericId,
    name: "",
    provider: firstFormat.shortLabel,
    capability,
    apiFormat: firstFormat.id,
    enabled: true,
    baseUrl: firstFormat.defaultBaseUrl,
    apiKey: "",
    authMode: firstFormat.defaultAuthMode,
    model: "",
    systemPrompt: "",
    temperature: capability === "translation" ? 0.2 : 0.4,
    maxTokens: 2048,
    timeoutMs: 30000,
    voice: capability === "tts" ? "alloy" : undefined,
    speechSpeed: 1.0,
    audioFormat: "mp3",
    searchDepth: "basic",
    maxResults: 5,
    customHeaders: [],
    customHttp:
      firstFormat.id === "custom-http" ? defaultCustomHttpForCapability(capability) : undefined,
    createdAt: now,
    updatedAt: now,
  };
}
