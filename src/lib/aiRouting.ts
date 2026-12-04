import {
  AI_SERVICE_ID_BASE,
  DEFAULT_AI_SERVICES_CONFIG,
  type AiCapability,
  type AiServiceConfig,
  type AiServicesConfig,
  type AiValidationResult,
} from "@/types/ai";
import { FORMAT_META_MAP } from "@/lib/aiCatalog";
import {
  mergeImportedCustomHeaders,
  sanitizeCustomHeadersForExport,
} from "@/lib/secretStorage";
import { translateNow } from "@/lib/i18n/i18nEngine";
import { CAP_DICTIONARY, CAP_TRANSLATE, type Options, type ServiceMeta } from "@/types/hibi";

export function isExclusiveCapability(capability: AiCapability): boolean {
  return capability === "ocr" || capability === "stt" || capability === "tts";
}

export function normalizeAiServicesConfig(
  raw: Partial<AiServicesConfig> | null | undefined
): AiServicesConfig {
  const services = Array.isArray(raw?.services) ? raw.services : [];
  let activeOcrServiceId = raw?.activeOcrServiceId ?? null;
  let activeSttServiceId = raw?.activeSttServiceId ?? null;
  let activeTtsServiceId = raw?.activeTtsServiceId ?? null;

  // Ensure active exclusive IDs reference an existing enabled service of matching capability
  const resolveExclusive = (cap: "ocr" | "stt" | "tts", current: string | null): string | null => {
    if (current && services.some((s) => s.id === current && s.capability === cap && s.enabled)) {
      return current;
    }
    const firstEnabled = services.find((s) => s.capability === cap && s.enabled);
    return firstEnabled ? firstEnabled.id : null;
  };

  activeOcrServiceId = resolveExclusive("ocr", activeOcrServiceId);
  activeSttServiceId = resolveExclusive("stt", activeSttServiceId);
  activeTtsServiceId = resolveExclusive("tts", activeTtsServiceId);

  // Enforce exclusivity invariant on service.enabled flags for ocr / stt / tts
  const normalizedServices = services.map((svc) => {
    if (svc.capability === "ocr") {
      return { ...svc, enabled: svc.id === activeOcrServiceId };
    }
    if (svc.capability === "stt") {
      return { ...svc, enabled: svc.id === activeSttServiceId };
    }
    if (svc.capability === "tts") {
      return { ...svc, enabled: svc.id === activeTtsServiceId };
    }
    return svc;
  });

  return {
    services: normalizedServices,
    activeOcrServiceId,
    activeSttServiceId,
    activeTtsServiceId,
  };
}

export function allocateAiNumericId(services: AiServiceConfig[]): number {
  let maxId = AI_SERVICE_ID_BASE;
  for (const s of services) {
    if (typeof s.numericId === "number" && s.numericId > maxId) {
      maxId = s.numericId;
    }
  }
  return maxId + 1;
}

export function generateAiServiceId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `ai_${Date.now().toString(36)}_${rand}`;
}

export function getActiveExclusiveService(
  config: AiServicesConfig | null | undefined,
  capability: "ocr" | "stt" | "tts"
): AiServiceConfig | null {
  if (!config) return null;
  const activeId =
    capability === "ocr"
      ? config.activeOcrServiceId
      : capability === "stt"
        ? config.activeSttServiceId
        : config.activeTtsServiceId;
  if (!activeId) return null;
  return (
    config.services.find((s) => s.id === activeId && s.capability === capability && s.enabled) ??
    null
  );
}

export function setActiveExclusiveService(
  config: AiServicesConfig,
  capability: "ocr" | "stt" | "tts",
  serviceId: string | null
): AiServicesConfig {
  const targetExists =
    serviceId !== null &&
    config.services.some((s) => s.id === serviceId && s.capability === capability);
  const resolvedId = targetExists ? serviceId : null;

  const nextServices = config.services.map((s) => {
    if (s.capability !== capability) return s;
    return { ...s, enabled: s.id === resolvedId };
  });

  return {
    ...config,
    services: nextServices,
    activeOcrServiceId: capability === "ocr" ? resolvedId : config.activeOcrServiceId,
    activeSttServiceId: capability === "stt" ? resolvedId : config.activeSttServiceId,
    activeTtsServiceId: capability === "tts" ? resolvedId : config.activeTtsServiceId,
  };
}

export function toggleAiServiceInOptions(
  options: Options,
  serviceId: string,
  enabled: boolean
): Options {
  const base = normalizeAiServicesConfig(options.AiServices ?? DEFAULT_AI_SERVICES_CONFIG);
  const target = base.services.find((s) => s.id === serviceId);
  if (!target) return options;

  let nextAi: AiServicesConfig;
  if (target.capability === "ocr" || target.capability === "stt" || target.capability === "tts") {
    nextAi = setActiveExclusiveService(base, target.capability, enabled ? target.id : null);
  } else {
    nextAi = {
      ...base,
      services: base.services.map((s) =>
        s.id === serviceId ? { ...s, enabled, updatedAt: new Date().toISOString() } : s
      ),
    };
  }

  let nextServicesOrder = [...(options.ServicesOrder ?? [])];
  let nextDictionariesOrder = [...(options.DictionariesOrder ?? [])];
  let nextDisabledServices = [...(options.DisabledServices ?? [])];
  let nextDisabledDictionaries = [...(options.DisabledDictionaries ?? [])];

  if (target.capability === "translation") {
    if (enabled) {
      if (!nextServicesOrder.includes(target.numericId)) {
        nextServicesOrder.push(target.numericId);
      }
      nextDisabledServices = nextDisabledServices.filter((id) => id !== target.numericId);
    }
  } else if (target.capability === "web_search") {
    if (enabled) {
      if (!nextDictionariesOrder.includes(target.numericId)) {
        nextDictionariesOrder.push(target.numericId);
      }
      nextDisabledDictionaries = nextDisabledDictionaries.filter((id) => id !== target.numericId);
    }
  }

  return {
    ...options,
    AiServices: nextAi,
    ServicesOrder: nextServicesOrder,
    DictionariesOrder: nextDictionariesOrder,
    DisabledServices: nextDisabledServices,
    DisabledDictionaries: nextDisabledDictionaries,
  };
}

export function upsertAiServiceInOptions(options: Options, service: AiServiceConfig): Options {
  const base = normalizeAiServicesConfig(options.AiServices ?? DEFAULT_AI_SERVICES_CONFIG);
  const now = new Date().toISOString();
  const existsIdx = base.services.findIndex((s) => s.id === service.id);
  const numericId =
    existsIdx >= 0
      ? base.services[existsIdx].numericId
      : service.numericId > AI_SERVICE_ID_BASE
        ? service.numericId
        : allocateAiNumericId(base.services);

  const normalizedEntry: AiServiceConfig = {
    ...service,
    numericId,
    name: service.name.trim(),
    baseUrl: service.baseUrl.trim(),
    model: service.model.trim(),
    updatedAt: now,
    createdAt: existsIdx >= 0 ? base.services[existsIdx].createdAt : service.createdAt || now,
  };

  const servicesList =
    existsIdx >= 0
      ? base.services.map((s, idx) => (idx === existsIdx ? normalizedEntry : s))
      : [...base.services, normalizedEntry];

  let nextAi: AiServicesConfig = {
    ...base,
    services: servicesList,
  };

  if (
    normalizedEntry.capability === "ocr" ||
    normalizedEntry.capability === "stt" ||
    normalizedEntry.capability === "tts"
  ) {
    if (normalizedEntry.enabled) {
      nextAi = setActiveExclusiveService(nextAi, normalizedEntry.capability, normalizedEntry.id);
    } else {
      const currentActive =
        normalizedEntry.capability === "ocr"
          ? nextAi.activeOcrServiceId
          : normalizedEntry.capability === "stt"
            ? nextAi.activeSttServiceId
            : nextAi.activeTtsServiceId;
      if (currentActive === normalizedEntry.id) {
        nextAi = setActiveExclusiveService(nextAi, normalizedEntry.capability, null);
      }
    }
  }

  const nextServicesOrder = [...(options.ServicesOrder ?? [])];
  const nextDictionariesOrder = [...(options.DictionariesOrder ?? [])];

  if (normalizedEntry.capability === "translation") {
    if (!nextServicesOrder.includes(numericId)) nextServicesOrder.push(numericId);
  } else {
    const idx = nextServicesOrder.indexOf(numericId);
    if (idx >= 0) nextServicesOrder.splice(idx, 1);
  }

  if (normalizedEntry.capability === "web_search") {
    if (!nextDictionariesOrder.includes(numericId)) nextDictionariesOrder.push(numericId);
  } else {
    const idx = nextDictionariesOrder.indexOf(numericId);
    if (idx >= 0) nextDictionariesOrder.splice(idx, 1);
  }

  return {
    ...options,
    AiServices: normalizeAiServicesConfig(nextAi),
    ServicesOrder: nextServicesOrder,
    DictionariesOrder: nextDictionariesOrder,
  };
}

export function deleteAiServiceInOptions(options: Options, serviceId: string): Options {
  const base = normalizeAiServicesConfig(options.AiServices ?? DEFAULT_AI_SERVICES_CONFIG);
  const target = base.services.find((s) => s.id === serviceId);
  if (!target) return options;

  const remaining = base.services.filter((s) => s.id !== serviceId);
  const nextAi = normalizeAiServicesConfig({
    services: remaining,
    activeOcrServiceId: base.activeOcrServiceId === serviceId ? null : base.activeOcrServiceId,
    activeSttServiceId: base.activeSttServiceId === serviceId ? null : base.activeSttServiceId,
    activeTtsServiceId: base.activeTtsServiceId === serviceId ? null : base.activeTtsServiceId,
  });

  const numId = target.numericId;
  const nextActiveServices = (options.General.ActiveServices ?? []).filter((id) => id !== numId);
  const nextActiveDicts = (options.General.ActiveDictionaryServices ?? []).filter(
    (id) => id !== numId
  );

  return {
    ...options,
    AiServices: nextAi,
    ServicesOrder: (options.ServicesOrder ?? []).filter((id) => id !== numId),
    DictionariesOrder: (options.DictionariesOrder ?? []).filter((id) => id !== numId),
    DisabledServices: (options.DisabledServices ?? []).filter((id) => id !== numId),
    DisabledDictionaries: (options.DisabledDictionaries ?? []).filter((id) => id !== numId),
    General: {
      ...options.General,
      ActiveServices: nextActiveServices.length > 0 ? nextActiveServices : [1],
      ActiveDictionaryServices: nextActiveDicts.length > 0 ? nextActiveDicts : [10],
    },
  };
}

/**
 * Converts enabled AI translation & web_search services into Hibi ServiceMeta entries
 * so they appear seamlessly alongside native translators and dictionaries.
 */
export function aiServicesToServiceMetas(
  config: AiServicesConfig | null | undefined,
  languageCount = 76
): ServiceMeta[] {
  if (!config) return [];
  const allSupported = new Array<boolean>(Math.max(languageCount, 76)).fill(true);
  const metas: ServiceMeta[] = [];

  for (const svc of config.services) {
    if (!svc.enabled) continue;
    if (svc.capability !== "translation" && svc.capability !== "web_search") continue;
    const formatMeta = FORMAT_META_MAP[svc.apiFormat];
    const caps = svc.capability === "translation" ? CAP_TRANSLATE : CAP_DICTIONARY;
    metas.push({
      id: svc.numericId,
      folder_name: `ai:${svc.id}`,
      name: svc.name,
      info: `${svc.provider || formatMeta?.shortLabel || "IA"} · ${svc.model || formatMeta?.shortLabel || svc.apiFormat}`,
      capabilities: caps,
      icon_data_url: null,
      supported_languages: allSupported,
      is_ai: true,
      ai_service_id: svc.id,
      ai_provider: svc.provider,
      ai_model: svc.model,
      ai_format: svc.apiFormat,
    });
  }
  return metas;
}

/**
 * Splits an already-ordered list of enabled services (native + AI) into
 * the primary visible dock items and the "+ Mais" overflow menu.
 * Strictly respects the user's service order without force-promoting AI services.
 */
export function partitionDockServices(
  orderedServices: ServiceMeta[],
  activeServiceId: number,
  maxPrimary = 5
): { primary: ServiceMeta[]; overflow: ServiceMeta[] } {
  const limit = Math.max(1, maxPrimary);
  if (orderedServices.length <= limit) {
    return { primary: orderedServices, overflow: [] };
  }

  const primary = orderedServices.slice(0, limit);
  const active = orderedServices.find((s) => s.id === activeServiceId);
  if (active && !primary.some((s) => s.id === active.id)) {
    primary.push(active);
  }
  const primaryIds = new Set(primary.map((s) => s.id));
  const overflow = orderedServices.filter((s) => !primaryIds.has(s.id));
  return { primary, overflow };
}

/**
 * Builds a complete deterministic ordering of all service IDs (native + AI)
 * for a capability, preserving existing positions and appending unseen IDs at the end.
 */
export function buildUnifiedOrderedServiceIds(
  existingOrder: number[],
  allCapabilityIds: number[]
): number[] {
  const validSet = new Set(allCapabilityIds);
  const result: number[] = [];
  const seen = new Set<number>();

  for (const id of existingOrder) {
    if (validSet.has(id) && !seen.has(id)) {
      result.push(id);
      seen.add(id);
    }
  }
  for (const id of allCapabilityIds) {
    if (!seen.has(id)) {
      result.push(id);
      seen.add(id);
    }
  }
  return result;
}

/**
 * Moves a service (native or AI) up (-1) or down (+1) in the unified order array.
 */
export function reorderServiceInOrder(
  existingOrder: number[],
  allCapabilityIds: number[],
  serviceId: number,
  delta: -1 | 1
): number[] {
  const ordered = buildUnifiedOrderedServiceIds(existingOrder, allCapabilityIds);
  const idx = ordered.indexOf(serviceId);
  const targetIdx = idx + delta;
  if (idx < 0 || targetIdx < 0 || targetIdx >= ordered.length) {
    return ordered;
  }
  const next = [...ordered];
  const tmp = next[targetIdx];
  next[targetIdx] = next[idx];
  next[idx] = tmp;
  return next;
}

/**
 * Moves a service (native or AI) to an explicit target index (used by drag-and-drop).
 */
export function moveServiceToIndex(
  existingOrder: number[],
  allCapabilityIds: number[],
  serviceId: number,
  targetServiceId: number
): number[] {
  const ordered = buildUnifiedOrderedServiceIds(existingOrder, allCapabilityIds);
  const fromIdx = ordered.indexOf(serviceId);
  const toIdx = ordered.indexOf(targetServiceId);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
    return ordered;
  }
  const next = [...ordered];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

export function isValidHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateAiService(service: AiServiceConfig): AiValidationResult {
  const errors: Record<string, string> = {};
  const formatMeta = FORMAT_META_MAP[service.apiFormat];

  if (!service.name.trim()) {
    errors.name = translateNow(
      "ui_errors.ai_routing_name_required",
      undefined,
      "Informe um nome para identificar o serviço."
    );
  } else if (service.name.trim().length > 64) {
    errors.name = translateNow(
      "ui_errors.ai_routing_name_too_long",
      undefined,
      "O nome deve ter no máximo 64 caracteres."
    );
  }

  if (!isValidHttpUrl(service.baseUrl)) {
    errors.baseUrl = translateNow(
      "ui_errors.ai_routing_invalid_url",
      undefined,
      "Informe uma URL válida iniciando com http:// ou https://."
    );
  }

  if (service.authMode !== "none" && formatMeta?.requiresKeyByDefault && !service.apiKey.trim()) {
    errors.apiKey = translateNow(
      "ui_errors.ai_routing_api_key_required",
      undefined,
      "Informe sua API Key (BYOK) ou altere a autenticação para Nenhuma."
    );
  }

  if (service.authMode === "header-custom" && !service.authHeaderName?.trim()) {
    errors.authHeaderName = translateNow(
      "ui_errors.ai_routing_auth_header_required",
      undefined,
      "Informe o nome do cabeçalho de autenticação."
    );
  }

  if (formatMeta?.requiresModel && !service.model.trim()) {
    errors.model = translateNow(
      "ui_errors.ai_routing_model_required",
      undefined,
      "Informe o nome do modelo ou deployment."
    );
  }

  if (service.apiFormat === "custom-http") {
    const cfg = service.customHttp;
    if (!cfg) {
      errors.customHttp = translateNow(
        "ui_errors.ai_routing_custom_http_required",
        undefined,
        "Configure os parâmetros do endpoint personalizado."
      );
    } else if (cfg.method === "POST" && cfg.contentType.includes("json") && cfg.bodyTemplate.trim()) {
      // Check that template becomes valid JSON when placeholders are substituted with dummy strings
      const sample = cfg.bodyTemplate.replace(/\{\{[a-zA-Z0-9_]+\}\}/g, "sample");
      try {
        JSON.parse(sample);
      } catch {
        errors.bodyTemplate = translateNow(
          "ui_errors.ai_routing_invalid_body_json",
          undefined,
          "O template do corpo precisa ser um JSON válido."
        );
      }
    }
  }

  if (service.temperature !== undefined && (service.temperature < 0 || service.temperature > 2)) {
    errors.temperature = translateNow(
      "ui_errors.ai_routing_temperature_range",
      undefined,
      "A temperatura deve estar entre 0 e 2."
    );
  }

  if (service.speechSpeed !== undefined && (service.speechSpeed < 0.25 || service.speechSpeed > 4)) {
    errors.speechSpeed = translateNow(
      "ui_errors.ai_routing_speech_speed_range",
      undefined,
      "A velocidade deve estar entre 0.25x e 4.0x."
    );
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export interface ExportedAiServicesBundle {
  version: 1;
  exportedAt: string;
  keysIncluded: boolean;
  config: AiServicesConfig;
}

export function exportAiServicesJson(
  config: AiServicesConfig,
  includeApiKeys = false
): string {
  const sanitized: AiServicesConfig = {
    ...config,
    services: config.services.map((s) => ({
      ...s,
      apiKey: includeApiKeys ? s.apiKey : "",
      customHeaders: sanitizeCustomHeadersForExport(s.customHeaders ?? [], includeApiKeys),
    })),
  };
  const bundle: ExportedAiServicesBundle = {
    version: 1,
    exportedAt: new Date().toISOString(),
    keysIncluded: includeApiKeys,
    config: sanitized,
  };
  return JSON.stringify(bundle, null, 2);
}

export function importAiServicesJson(
  rawJson: string,
  existing: AiServicesConfig
): { config: AiServicesConfig; importedCount: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error(
      translateNow(
        "ui_errors.ai_routing_import_invalid_json",
        undefined,
        "JSON inválido. Verifique o conteúdo colado."
      )
    );
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error(
      translateNow(
        "ui_errors.ai_routing_import_invalid_format",
        undefined,
        "Formato de arquivo de serviços IA inválido."
      )
    );
  }

  const record = parsed as Record<string, unknown>;
  const rawServices: unknown =
    record.config && typeof record.config === "object"
      ? (record.config as Record<string, unknown>).services
      : record.services;

  if (!Array.isArray(rawServices)) {
    throw new Error(
      translateNow(
        "ui_errors.ai_routing_import_no_services_list",
        undefined,
        "Nenhuma lista de serviços encontrada no JSON."
      )
    );
  }

  let nextServices = [...existing.services];
  let importedCount = 0;

  for (const item of rawServices) {
    if (!item || typeof item !== "object") continue;
    const cand = item as Partial<AiServiceConfig>;
    if (!cand.name || !cand.capability || !cand.apiFormat || !cand.baseUrl) continue;
    if (!FORMAT_META_MAP[cand.apiFormat]) continue;
    if (!isValidHttpUrl(cand.baseUrl)) continue;

    const existingMatch = nextServices.find((s) => s.id === cand.id);
    const id = existingMatch ? existingMatch.id : cand.id || generateAiServiceId();
    const numericId = existingMatch
      ? existingMatch.numericId
      : allocateAiNumericId(nextServices);

    const merged: AiServiceConfig = {
      id,
      numericId,
      name: String(cand.name).trim(),
      provider: String(cand.provider || FORMAT_META_MAP[cand.apiFormat].shortLabel),
      capability: cand.capability,
      apiFormat: cand.apiFormat,
      enabled: Boolean(cand.enabled),
      baseUrl: String(cand.baseUrl).trim(),
      // Preserve existing API key if imported file redacted keys
      apiKey: cand.apiKey ? String(cand.apiKey) : existingMatch?.apiKey ?? "",
      authMode: cand.authMode ?? FORMAT_META_MAP[cand.apiFormat].defaultAuthMode,
      authHeaderName: cand.authHeaderName,
      model: String(cand.model ?? ""),
      apiVersion: cand.apiVersion,
      systemPrompt: cand.systemPrompt,
      temperature: typeof cand.temperature === "number" ? cand.temperature : 0.2,
      maxTokens: typeof cand.maxTokens === "number" ? cand.maxTokens : 2048,
      timeoutMs: typeof cand.timeoutMs === "number" ? cand.timeoutMs : 30000,
      voice: cand.voice,
      speechSpeed: typeof cand.speechSpeed === "number" ? cand.speechSpeed : 1.0,
      audioFormat: cand.audioFormat ?? "mp3",
      searchDepth: cand.searchDepth ?? "basic",
      maxResults: typeof cand.maxResults === "number" ? cand.maxResults : 5,
      customHeaders: Array.isArray(cand.customHeaders)
        ? mergeImportedCustomHeaders(cand.customHeaders, existingMatch?.customHeaders ?? [])
        : [],
      customHttp: cand.customHttp,
      createdAt: existingMatch?.createdAt ?? cand.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    if (existingMatch) {
      nextServices = nextServices.map((s) => (s.id === id ? merged : s));
    } else {
      nextServices.push(merged);
    }
    importedCount++;
  }

  if (importedCount === 0) {
    throw new Error(
      translateNow(
        "ui_errors.ai_routing_import_no_valid_services",
        undefined,
        "Nenhum serviço válido foi encontrado para importação."
      )
    );
  }

  return {
    config: normalizeAiServicesConfig({
      ...existing,
      services: nextServices,
    }),
    importedCount,
  };
}
