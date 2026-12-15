import type { AiServiceConfig, AiTtsOutput } from "@/types/ai";
import {
  type OcrStructuredResult,
  parseOcrSpaceOverlayBoxes,
  synthesizeLineBoxesFromPlainText,
} from "@/lib/ocrWorkspace";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  assertValidUrl,
  buildAuthHeaders,
  extractJsonPath,
  fetchWithTimeout,
  formatHttpError,
  mimeToExt,
} from "../core";
import type {
  AiProtocolAdapter,
  OcrAdapterInput,
  RequestContext,
  SttAdapterInput,
  TtsAdapterInput,
} from "../types";

export const OCR_MEDIA_FORMATS = [
  "mistral-ocr",
  "ocr-space",
  "deepgram",
  "assemblyai",
  "elevenlabs-stt",
  "elevenlabs-tts",
  "cartesia-tts",
] as const;

export async function runSpecializedOcr(
  service: AiServiceConfig,
  input: OcrAdapterInput,
  ctx?: RequestContext
): Promise<string> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const fmt = service.apiFormat;

  if (fmt === "mistral-ocr") {
    const url = baseUrl.endsWith("/ocr") ? baseUrl : `${baseUrl}/ocr`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          model: service.model || "mistral-ocr-latest",
          document: {
            type: "image_url",
            image_url: `data:${input.mimeType};base64,${input.cleanB64}`,
          },
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const pages = Array.isArray(json.pages) ? json.pages : [];
    return pages
      .map((p) =>
        p && typeof p === "object" && "markdown" in p
          ? String((p as Record<string, unknown>).markdown)
          : ""
      )
      .filter(Boolean)
      .join("\n\n")
      .trim();
  }

  if (fmt === "ocr-space") {
    const form = new URLSearchParams();
    form.set("apikey", service.apiKey.trim());
    form.set("base64Image", `data:${input.mimeType};base64,${input.cleanB64}`);
    form.set("language", input.langHint || "eng");
    form.set("OCREngine", "2");
    form.set("scale", "true");
    const resp = await fetchWithTimeout(
      baseUrl,
      {
        method: "POST",
        headers: buildAuthHeaders(service, {
          "Content-Type": "application/x-www-form-urlencoded",
        }),
        body: form.toString(),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    if (json.IsErroredOnProcessing === true) {
      throw new Error(
        String(
          json.ErrorMessage ??
            json.ErrorDetails ??
            translateNow("ui_errors.ai_ocr_space_error", undefined, "Erro no OCR.Space")
        )
      );
    }
    const results = Array.isArray(json.ParsedResults) ? json.ParsedResults : [];
    return results
      .map((r) =>
        r && typeof r === "object" ? String((r as Record<string, unknown>).ParsedText ?? "") : ""
      )
      .join("\n")
      .trim();
  }

  throw new Error(
    translateNow(
      "ui_errors.ai_unsupported_api_format",
      { fmt },
      "Formato de API não suportado para esta operação: {fmt}"
    )
  );
}

export async function runSpecializedOcrStructured(
  service: AiServiceConfig,
  input: OcrAdapterInput,
  ctx?: RequestContext
): Promise<OcrStructuredResult> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const fmt = service.apiFormat;

  if (fmt === "ocr-space") {
    const form = new URLSearchParams();
    form.set("apikey", service.apiKey.trim());
    form.set("base64Image", `data:${input.mimeType};base64,${input.cleanB64}`);
    form.set("language", input.langHint || "eng");
    form.set("OCREngine", "2");
    form.set("scale", "true");
    form.set("isOverlayRequired", "true");
    const resp = await fetchWithTimeout(
      baseUrl,
      {
        method: "POST",
        headers: buildAuthHeaders(service, {
          "Content-Type": "application/x-www-form-urlencoded",
        }),
        body: form.toString(),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    if (json.IsErroredOnProcessing === true) {
      throw new Error(
        String(
          json.ErrorMessage ??
            json.ErrorDetails ??
            translateNow("ui_errors.ai_ocr_space_error", undefined, "Erro no OCR.Space")
        )
      );
    }
    const parsed = parseOcrSpaceOverlayBoxes(json, input.imageWidth, input.imageHeight);
    return {
      ...parsed,
      providerId: `byok:${service.id}`,
      providerLabel: service.name || "OCR.Space",
      languageCode: input.langHint || "eng",
      imageWidth: input.imageWidth,
      imageHeight: input.imageHeight,
      elapsedMs: Math.max(1, Date.now() - input.startedAt),
      engineKind: "ocr-space",
    };
  }

  if (fmt === "mistral-ocr") {
    const plain = await runSpecializedOcr(service, input, ctx);
    const parsed = synthesizeLineBoxesFromPlainText(plain);
    return {
      ...parsed,
      providerId: `byok:${service.id}`,
      providerLabel: service.name || "Mistral OCR",
      languageCode: input.langHint || "auto",
      imageWidth: input.imageWidth,
      imageHeight: input.imageHeight,
      elapsedMs: Math.max(1, Date.now() - input.startedAt),
      engineKind: "mistral-ocr",
    };
  }

  throw new Error(
    translateNow(
      "ui_errors.ai_unsupported_api_format",
      { fmt },
      "Formato de API não suportado para esta operação: {fmt}"
    )
  );
}

export async function runSpecializedStt(
  service: AiServiceConfig,
  input: SttAdapterInput,
  ctx?: RequestContext
): Promise<string> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const fmt = service.apiFormat;

  if (fmt === "deepgram") {
    const endpoint = baseUrl.endsWith("/listen") ? baseUrl : `${baseUrl}/listen`;
    const params = new URLSearchParams();
    if (service.model.trim()) params.set("model", service.model.trim());
    params.set("smart_format", "true");
    if (input.shortLang) params.set("language", input.shortLang);
    const url = `${endpoint}?${params.toString()}`;

    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": input.mimeType || "audio/wav" }),
        body: input.audioBytes.slice().buffer,
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    return String(
      extractJsonPath(json, "results.channels.0.alternatives.0.transcript") ?? ""
    ).trim();
  }

  if (fmt === "assemblyai") {
    const uploadUrl = `${baseUrl}/upload`;
    const authHeaders = buildAuthHeaders({
      ...service,
      authMode: service.authMode === "none" ? "none" : "header-custom",
      authHeaderName: service.authHeaderName || "Authorization",
    });
    const upResp = await fetchWithTimeout(
      uploadUrl,
      {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/octet-stream" },
        body: input.audioBytes.slice().buffer,
      },
      timeoutMs,
      ctx
    );
    const upRaw = await upResp.text();
    if (!upResp.ok) throw new Error(formatHttpError(upResp.status, upRaw));
    const uploadJson = JSON.parse(upRaw) as Record<string, unknown>;
    const audioUrl = String(uploadJson.upload_url ?? "");
    if (!audioUrl) {
      throw new Error(
        translateNow(
          "ui_errors.ai_assemblyai_no_upload_url",
          undefined,
          "AssemblyAI não retornou upload_url."
        )
      );
    }

    const createResp = await fetchWithTimeout(
      `${baseUrl}/transcript`,
      {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          audio_url: audioUrl,
          ...(input.shortLang ? { language_code: input.shortLang } : {}),
        }),
      },
      timeoutMs,
      ctx
    );
    const createRaw = await createResp.text();
    if (!createResp.ok) throw new Error(formatHttpError(createResp.status, createRaw));
    const created = JSON.parse(createRaw) as Record<string, unknown>;
    if (created.status === "completed") {
      return String(created.text ?? "").trim();
    }
    const transcriptId = String(created.id ?? "");
    if (!transcriptId) {
      throw new Error(
        translateNow(
          "ui_errors.ai_assemblyai_no_transcript_id",
          undefined,
          "AssemblyAI não retornou ID da transcrição."
        )
      );
    }

    const pollDeadline = Date.now() + timeoutMs;
    while (Date.now() < pollDeadline) {
      const pollResp = await fetchWithTimeout(
        `${baseUrl}/transcript/${encodeURIComponent(transcriptId)}`,
        { method: "GET", headers: authHeaders },
        10000,
        ctx
      );
      const pollRaw = await pollResp.text();
      if (!pollResp.ok) throw new Error(formatHttpError(pollResp.status, pollRaw));
      const polled = JSON.parse(pollRaw) as Record<string, unknown>;
      if (polled.status === "completed") return String(polled.text ?? "").trim();
      if (polled.status === "error") {
        throw new Error(
          String(
            polled.error ??
              translateNow(
                "ui_errors.ai_assemblyai_error",
                undefined,
                "Erro na transcrição AssemblyAI."
              )
          )
        );
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(
      translateNow(
        "ui_errors.ai_assemblyai_timeout",
        undefined,
        "Tempo limite aguardando transcrição do AssemblyAI."
      )
    );
  }

  if (fmt === "elevenlabs-stt") {
    const url = baseUrl.endsWith("/speech-to-text") ? baseUrl : `${baseUrl}/speech-to-text`;
    const form = new FormData();
    const ext = mimeToExt(input.mimeType);
    const blob = new Blob([input.audioBytes.slice().buffer], {
      type: input.mimeType || "audio/wav",
    });
    form.append("file", blob, `speech.${ext}`);
    form.append("model_id", service.model || "scribe_v1");
    if (input.shortLang) form.append("language_code", input.shortLang);

    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service),
        body: form,
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    return String(json.text ?? "").trim();
  }

  throw new Error(
    translateNow("ui_errors.ai_unsupported_stt_format", { fmt }, "Formato STT não suportado: {fmt}")
  );
}

export async function runSpecializedTts(
  service: AiServiceConfig,
  input: TtsAdapterInput,
  ctx?: RequestContext
): Promise<AiTtsOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const fmt = service.apiFormat;

  if (fmt === "elevenlabs-tts") {
    const voiceId = encodeURIComponent(service.voice?.trim() || "21m00Tcm4TlvDq8ikWAM");
    const url = baseUrl.includes("/text-to-speech/")
      ? baseUrl
      : `${baseUrl}/text-to-speech/${voiceId}`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, {
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        }),
        body: JSON.stringify({
          text: input.cleanText,
          model_id: service.model || "eleven_multilingual_v2",
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
      },
      timeoutMs,
      ctx
    );
    if (!resp.ok) throw new Error(formatHttpError(resp.status, await resp.text()));
    return {
      audioBytes: new Uint8Array(await resp.arrayBuffer()),
      mimeType: resp.headers.get("content-type") || "audio/mpeg",
    };
  }

  if (fmt === "cartesia-tts") {
    const url = baseUrl.endsWith("/tts/bytes") ? baseUrl : `${baseUrl}/tts/bytes`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, {
          "Content-Type": "application/json",
          "Cartesia-Version": service.apiVersion?.trim() || "2024-06-10",
        }),
        body: JSON.stringify({
          model_id: service.model || "sonic-2",
          transcript: input.cleanText,
          voice: { mode: "id", id: service.voice?.trim() || "" },
          output_format: { container: "wav", encoding: "pcm_s16le", sample_rate: 24000 },
        }),
      },
      timeoutMs,
      ctx
    );
    if (!resp.ok) throw new Error(formatHttpError(resp.status, await resp.text()));
    return {
      audioBytes: new Uint8Array(await resp.arrayBuffer()),
      mimeType: "audio/wav",
    };
  }

  throw new Error(
    translateNow("ui_errors.ai_unsupported_tts_format", { fmt }, "Formato TTS não suportado: {fmt}")
  );
}

export const ocrMediaAdapter: AiProtocolAdapter = {
  id: "ocr-media",
  formats: OCR_MEDIA_FORMATS,
  runOcr: runSpecializedOcr,
  runOcrStructured: runSpecializedOcrStructured,
  runStt: runSpecializedStt,
  runTts: runSpecializedTts,
};
