/**
 * Local LLM Server Auto-Discovery (Ollama & LM Studio) + Curated Dec 2026 Presets
 * (TranslateGemma, Qwen2.5-VL OCR, Gemma 3 Multimodal, Qwen 3).
 *
 * Pure isomorphic module usable from Express (`server.ts`), browser, and tests.
 */

import type { AiApiFormat, AiCapability, AiServiceConfig } from "@/types/ai";

export type LocalRuntimeKind = "ollama" | "lmstudio" | "custom";

export interface DiscoveredLocalModel {
  id: string;
  runtime: LocalRuntimeKind;
  baseUrl: string;
  apiFormat: AiApiFormat;
  sizeBytes: number | null;
  paramBadge: string | null;
  quantization: string | null;
  family: string | null;
  loadedInVram: boolean;
  supportsVision: boolean;
  isTranslationSpecialist: boolean;
  recommendedCapability: "translation" | "ocr";
  estimatedVramGb: number | null;
}

export interface LocalRuntimeProbeResult {
  runtime: LocalRuntimeKind;
  label: string;
  baseUrl: string;
  apiFormat: AiApiFormat;
  reachable: boolean;
  latencyMs: number | null;
  version: string | null;
  models: DiscoveredLocalModel[];
  error: string | null;
}

export interface LocalDiscoveryReport {
  checkedAt: string;
  runtimes: LocalRuntimeProbeResult[];
  totalModels: number;
  reachableCount: number;
}

export interface CuratedLocalAiPreset {
  id: string;
  label: string;
  runtime: "ollama" | "lmstudio";
  provider: string;
  capability: "translation" | "ocr";
  apiFormat: AiApiFormat;
  baseUrl: string;
  model: string;
  paramBadge: string;
  vramHint: string;
  pullCommand: string | null;
  descriptionKey: string;
  fallbackDescription: string;
  systemPrompt?: string;
}

export const CURATED_LOCAL_AI_PRESETS: readonly CuratedLocalAiPreset[] = [
  {
    id: "local-ollama-translategemma-4b",
    label: "TranslateGemma 4B (Ollama)",
    runtime: "ollama",
    provider: "Ollama",
    capability: "translation",
    apiFormat: "ollama",
    baseUrl: "http://localhost:11434",
    model: "translategemma:4b",
    paramBadge: "4B",
    vramHint: "~3.3 GB VRAM",
    pullCommand: "ollama pull translategemma:4b",
    descriptionKey: "offline_hub.preset_translategemma_4b_desc",
    fallbackDescription:
      "Google open-weights dedicated translation model running 100% locally via Ollama.",
  },
  {
    id: "local-ollama-translategemma-12b",
    label: "TranslateGemma 12B (Ollama)",
    runtime: "ollama",
    provider: "Ollama",
    capability: "translation",
    apiFormat: "ollama",
    baseUrl: "http://localhost:11434",
    model: "translategemma:12b",
    paramBadge: "12B",
    vramHint: "~8.1 GB VRAM",
    pullCommand: "ollama pull translategemma:12b",
    descriptionKey: "offline_hub.preset_translategemma_12b_desc",
    fallbackDescription:
      "High-fidelity literary and technical offline translation with TranslateGemma 12B.",
  },
  {
    id: "local-lmstudio-translategemma-4b",
    label: "TranslateGemma 4B (LM Studio)",
    runtime: "lmstudio",
    provider: "LM Studio",
    capability: "translation",
    apiFormat: "openai-chat",
    baseUrl: "http://localhost:1234/v1",
    model: "translategemma-4b-it",
    paramBadge: "4B",
    vramHint: "~3.5 GB VRAM",
    pullCommand: null,
    descriptionKey: "offline_hub.preset_lmstudio_tg_desc",
    fallbackDescription:
      "Run TranslateGemma GGUF/MLX locally through LM Studio OpenAI-compatible server.",
  },
  {
    id: "local-ollama-qwen25vl-ocr",
    label: "Qwen2.5-VL 7B OCR (Ollama)",
    runtime: "ollama",
    provider: "Ollama",
    capability: "ocr",
    apiFormat: "ollama",
    baseUrl: "http://localhost:11434",
    model: "qwen2.5vl:7b",
    paramBadge: "7B VL",
    vramHint: "~6.0 GB VRAM",
    pullCommand: "ollama pull qwen2.5vl:7b",
    descriptionKey: "offline_hub.preset_qwen_vl_ollama_desc",
    fallbackDescription:
      "Offline multimodal vision OCR tuned for manga, vertical CJK, documents, and UI screenshots.",
  },
  {
    id: "local-lmstudio-qwen25vl-ocr",
    label: "Qwen2.5-VL 7B OCR (LM Studio)",
    runtime: "lmstudio",
    provider: "LM Studio",
    capability: "ocr",
    apiFormat: "openai-chat",
    baseUrl: "http://localhost:1234/v1",
    model: "qwen2.5-vl-7b-instruct",
    paramBadge: "7B VL",
    vramHint: "~6.0 GB VRAM",
    pullCommand: null,
    descriptionKey: "offline_hub.preset_qwen_vl_lmstudio_desc",
    fallbackDescription:
      "Multimodal Vision OCR in LM Studio with zero cloud uploads and full layout accuracy.",
  },
  {
    id: "local-ollama-gemma3-4b",
    label: "Gemma 3 4B (Ollama)",
    runtime: "ollama",
    provider: "Ollama",
    capability: "translation",
    apiFormat: "ollama",
    baseUrl: "http://localhost:11434",
    model: "gemma3:4b",
    paramBadge: "4B",
    vramHint: "~3.3 GB VRAM",
    pullCommand: "ollama pull gemma3:4b",
    descriptionKey: "offline_hub.preset_gemma3_desc",
    fallbackDescription:
      "Fast multilingual Gemma 3 local model with low memory footprint for translation and rewrites.",
  },
  {
    id: "local-ollama-qwen3-8b",
    label: "Qwen 3 8B (Ollama)",
    runtime: "ollama",
    provider: "Ollama",
    capability: "translation",
    apiFormat: "ollama",
    baseUrl: "http://localhost:11434",
    model: "qwen3:8b",
    paramBadge: "8B",
    vramHint: "~5.2 GB VRAM",
    pullCommand: "ollama pull qwen3:8b",
    descriptionKey: "offline_hub.preset_qwen3_desc",
    fallbackDescription:
      "Strong CJK and European multilingual reasoning for nuanced offline translations.",
  },
];

const VISION_PATTERNS = [
  /qwen\d*(?:\.\d+)?-?vl/i,
  /llava/i,
  /minicpm-?v/i,
  /pixtral/i,
  /moondream/i,
  /internvl/i,
  /vision/i,
  /ocr/i,
  /florence/i,
  /bakllava/i,
  /smolvlm/i,
];

const TRANSLATION_SPECIALIST_PATTERNS = [
  /translategemma/i,
  /nllb/i,
  /madlad/i,
  /tower/i,
  /alma/i,
  /aya/i,
  /marian/i,
  /bergamot/i,
];

export function extractModelParamBadge(modelId: string): string | null {
  const match = modelId.match(/(?:^|[:\-_/@])(\d+(?:\.\d+)?)\s*([bm])(?:$|[:\-_/@])/i);
  if (!match) return null;
  return `${match[1]}${match[2].toUpperCase()}`;
}

export function classifyLocalModel(params: {
  id: string;
  runtime: LocalRuntimeKind;
  baseUrl: string;
  apiFormat: AiApiFormat;
  sizeBytes?: number | null;
  quantization?: string | null;
  family?: string | null;
  loadedInVram?: boolean;
}): DiscoveredLocalModel {
  const id = params.id.trim();
  const supportsVision = VISION_PATTERNS.some((re) => re.test(id));
  const isTranslationSpecialist = TRANSLATION_SPECIALIST_PATTERNS.some((re) => re.test(id));
  const paramBadge = extractModelParamBadge(id);
  const sizeBytes =
    typeof params.sizeBytes === "number" && Number.isFinite(params.sizeBytes) && params.sizeBytes > 0
      ? params.sizeBytes
      : null;

  let estimatedVramGb: number | null = null;
  if (sizeBytes) {
    estimatedVramGb = Math.round(((sizeBytes / (1024 * 1024 * 1024)) * 1.18) * 10) / 10;
  } else if (paramBadge) {
    const num = parseFloat(paramBadge);
    if (Number.isFinite(num)) {
      estimatedVramGb = Math.round(num * 0.72 * 10) / 10;
    }
  }

  return {
    id,
    runtime: params.runtime,
    baseUrl: params.baseUrl,
    apiFormat: params.apiFormat,
    sizeBytes,
    paramBadge,
    quantization: params.quantization ?? null,
    family: params.family ?? null,
    loadedInVram: Boolean(params.loadedInVram),
    supportsVision,
    isTranslationSpecialist,
    recommendedCapability: supportsVision ? "ocr" : "translation",
    estimatedVramGb,
  };
}

export function isLoopbackLocalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<{ ok: boolean; status: number; json: unknown; latencyMs: number }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(300, timeoutMs));
  const startedAt = Date.now();
  try {
    const resp = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (!resp.ok) {
      return { ok: false, status: resp.status, json: null, latencyMs };
    }
    const json: unknown = await resp.json().catch(() => null);
    return { ok: true, status: resp.status, json, latencyMs };
  } finally {
    clearTimeout(timer);
  }
}

async function probeOllama(
  baseUrl: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<LocalRuntimeProbeResult> {
  const normalized = baseUrl.replace(/\/+$/, "");
  try {
    const tagsRes = await fetchJsonWithTimeout(`${normalized}/api/tags`, timeoutMs, fetchImpl);
    if (!tagsRes.ok || !tagsRes.json || typeof tagsRes.json !== "object") {
      return {
        runtime: "ollama",
        label: "Ollama",
        baseUrl: normalized,
        apiFormat: "ollama",
        reachable: false,
        latencyMs: tagsRes.latencyMs,
        version: null,
        models: [],
        error: `HTTP ${tagsRes.status}`,
      };
    }

    // Optional parallel queries for running VRAM models & version
    const [psRes, verRes] = await Promise.all([
      fetchJsonWithTimeout(`${normalized}/api/ps`, Math.min(timeoutMs, 900), fetchImpl).catch(
        () => null
      ),
      fetchJsonWithTimeout(`${normalized}/api/version`, Math.min(timeoutMs, 900), fetchImpl).catch(
        () => null
      ),
    ]);

    const loadedSet = new Set<string>();
    if (psRes?.ok && psRes.json && typeof psRes.json === "object") {
      const psModels = (psRes.json as { models?: unknown }).models;
      if (Array.isArray(psModels)) {
        for (const item of psModels) {
          if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
            loadedSet.add((item as { name: string }).name);
          }
        }
      }
    }

    const version =
      verRes?.ok && verRes.json && typeof verRes.json === "object"
        ? typeof (verRes.json as { version?: unknown }).version === "string"
          ? (verRes.json as { version: string }).version
          : null
        : null;

    const rawModels = Array.isArray((tagsRes.json as { models?: unknown }).models)
      ? ((tagsRes.json as { models: unknown[] }).models as Record<string, unknown>[])
      : [];

    const models: DiscoveredLocalModel[] = [];
    for (const item of rawModels) {
      if (!item || typeof item !== "object") continue;
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (!name) continue;
      const details =
        item.details && typeof item.details === "object"
          ? (item.details as Record<string, unknown>)
          : null;
      const sizeBytes = typeof item.size === "number" ? item.size : null;
      const quantization =
        details && typeof details.quantization_level === "string"
          ? details.quantization_level
          : null;
      const family = details && typeof details.family === "string" ? details.family : null;
      models.push(
        classifyLocalModel({
          id: name,
          runtime: "ollama",
          baseUrl: normalized,
          apiFormat: "ollama",
          sizeBytes,
          quantization,
          family,
          loadedInVram: loadedSet.has(name),
        })
      );
    }

    return {
      runtime: "ollama",
      label: "Ollama",
      baseUrl: normalized,
      apiFormat: "ollama",
      reachable: true,
      latencyMs: tagsRes.latencyMs,
      version,
      models,
      error: null,
    };
  } catch (err) {
    return {
      runtime: "ollama",
      label: "Ollama",
      baseUrl: normalized,
      apiFormat: "ollama",
      reachable: false,
      latencyMs: null,
      version: null,
      models: [],
      error: err instanceof Error ? err.message : "Offline",
    };
  }
}

async function probeOpenAiCompatibleLocal(
  runtime: "lmstudio" | "custom",
  label: string,
  baseUrl: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<LocalRuntimeProbeResult> {
  const normalized = baseUrl.replace(/\/+$/, "");
  const modelsUrl = normalized.endsWith("/models") ? normalized : `${normalized}/models`;
  try {
    const res = await fetchJsonWithTimeout(modelsUrl, timeoutMs, fetchImpl);
    if (!res.ok || !res.json || typeof res.json !== "object") {
      return {
        runtime,
        label,
        baseUrl: normalized,
        apiFormat: "openai-chat",
        reachable: false,
        latencyMs: res.latencyMs,
        version: null,
        models: [],
        error: `HTTP ${res.status}`,
      };
    }

    const rawData = Array.isArray((res.json as { data?: unknown }).data)
      ? ((res.json as { data: unknown[] }).data as Record<string, unknown>[])
      : [];

    const models: DiscoveredLocalModel[] = [];
    for (const item of rawData) {
      if (!item || typeof item !== "object") continue;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      if (!id) continue;
      const quant = typeof item.quantization === "string" ? item.quantization : null;
      const arch = typeof item.arch === "string" ? item.arch : null;
      const state = typeof item.state === "string" ? item.state : "";
      models.push(
        classifyLocalModel({
          id,
          runtime,
          baseUrl: normalized,
          apiFormat: "openai-chat",
          sizeBytes: null,
          quantization: quant,
          family: arch,
          loadedInVram: state.toLowerCase() === "loaded",
        })
      );
    }

    return {
      runtime,
      label,
      baseUrl: normalized,
      apiFormat: "openai-chat",
      reachable: true,
      latencyMs: res.latencyMs,
      version: null,
      models,
      error: null,
    };
  } catch (err) {
    return {
      runtime,
      label,
      baseUrl: normalized,
      apiFormat: "openai-chat",
      reachable: false,
      latencyMs: null,
      version: null,
      models: [],
      error: err instanceof Error ? err.message : "Offline",
    };
  }
}

export async function discoverLocalAiRuntimes(options?: {
  ollamaUrl?: string;
  lmStudioUrl?: string;
  customUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<LocalDiscoveryReport> {
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = Math.max(400, Math.min(4000, options?.timeoutMs ?? 1200));
  const ollamaUrl = (options?.ollamaUrl?.trim() || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const lmStudioUrl = (options?.lmStudioUrl?.trim() || "http://127.0.0.1:1234/v1").replace(
    /\/+$/,
    ""
  );
  const customUrl = options?.customUrl?.trim() || "";

  const tasks: Promise<LocalRuntimeProbeResult>[] = [
    probeOllama(ollamaUrl, timeoutMs, fetchImpl),
    probeOpenAiCompatibleLocal("lmstudio", "LM Studio", lmStudioUrl, timeoutMs, fetchImpl),
  ];

  if (customUrl && isLoopbackLocalUrl(customUrl)) {
    tasks.push(
      probeOpenAiCompatibleLocal("custom", "Local OpenAI Server", customUrl, timeoutMs, fetchImpl)
    );
  }

  const runtimes = await Promise.all(tasks);
  const totalModels = runtimes.reduce((acc, r) => acc + r.models.length, 0);
  const reachableCount = runtimes.filter((r) => r.reachable).length;

  return {
    checkedAt: new Date().toISOString(),
    runtimes,
    totalModels,
    reachableCount,
  };
}

export function buildAiServiceFromLocalPreset(
  preset: CuratedLocalAiPreset,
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
    authMode: "none",
    model: preset.model,
    temperature: preset.capability === "translation" ? 0.1 : 0.0,
    maxTokens: 2048,
    timeoutMs: 45_000,
    customHeaders: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function buildAiServiceFromDiscoveredModel(
  model: DiscoveredLocalModel,
  capability: AiCapability,
  id: string,
  numericId: number
): AiServiceConfig {
  const now = new Date().toISOString();
  const provider =
    model.runtime === "ollama"
      ? "Ollama"
      : model.runtime === "lmstudio"
        ? "LM Studio"
        : "Local LLM";
  const shortModel = model.id.length > 36 ? `${model.id.slice(0, 33)}...` : model.id;
  return {
    id,
    numericId,
    name: `${provider} · ${shortModel}`,
    provider,
    capability,
    apiFormat: model.apiFormat,
    enabled: true,
    baseUrl: model.baseUrl,
    apiKey: "",
    authMode: "none",
    model: model.id,
    temperature: capability === "translation" ? 0.1 : 0.0,
    maxTokens: 2048,
    timeoutMs: 45_000,
    customHeaders: [],
    createdAt: now,
    updatedAt: now,
  };
}
