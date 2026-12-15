import type { AiServiceConfig, AiTestResult } from "@/types/ai";
import {
  ResilientHttpError,
  extractRetryAfterMs,
  resilientFetch,
  sharedCircuitBreaker,
} from "@/lib/resilience/retryPolicy";
import { resolveTimeoutForUrl } from "@/lib/resilience/hostTimeout";
import {
  buildAiHealthProbe,
  evaluateHealthStatus,
  validateProbeUrl,
  type ServiceHealthReport,
} from "@/lib/resilience/healthCheck";
import { translateNow } from "@/lib/i18n/i18nEngine";
import { getFetch, pcm16ToWav } from "./core";
import {
  runAiOcr,
  runAiStt,
  runAiTranslation,
  runAiTts,
  runAiWebSearch,
} from "./runners";
import type { RequestContext } from "./types";

export async function testAiService(
  service: AiServiceConfig,
  ctx?: RequestContext
): Promise<AiTestResult> {
  const start = Date.now();
  try {
    if (service.capability === "translation") {
      const sample = await runAiTranslation(service, "Hello", "English", "Portuguese", ctx);
      return {
        ok: true,
        statusCode: 200,
        latencyMs: Date.now() - start,
        message: translateNow(
          "ui_errors.ai_test_conn_ok",
          undefined,
          "Conexão validada com sucesso."
        ),
        detail: translateNow(
          "ui_errors.ai_test_response_sample",
          { sample: sample.slice(0, 80) },
          'Resposta: "{sample}"'
        ),
      };
    }

    if (service.capability === "web_search") {
      const res = await runAiWebSearch(service, "Hibi", "Portuguese", ctx);
      return {
        ok: true,
        statusCode: 200,
        latencyMs: Date.now() - start,
        message: translateNow(
          "ui_errors.ai_test_search_ok",
          undefined,
          "Pesquisa/Dicionário validado com sucesso."
        ),
        detail:
          res.sources.length > 0
            ? translateNow(
                "ui_errors.ai_test_sources_returned",
                { count: res.sources.length },
                "{count} fontes retornadas."
              )
            : res.answer.slice(0, 80),
      };
    }

    if (service.capability === "tts") {
      const res = await runAiTts(service, "Hi", "en-US", false, ctx);
      return {
        ok: true,
        statusCode: 200,
        latencyMs: Date.now() - start,
        message: translateNow(
          "ui_errors.ai_test_tts_ok",
          undefined,
          "Áudio sintetizado com sucesso."
        ),
        detail: `${res.audioBytes.byteLength} bytes (${res.mimeType})`,
      };
    }

    if (service.capability === "ocr") {
      // 1x1 transparent PNG pixel for lightweight vision endpoint check
      const tinyPng =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
      await runAiOcr(service, tinyPng, "image/png", "eng", ctx);
      return {
        ok: true,
        statusCode: 200,
        latencyMs: Date.now() - start,
        message: translateNow(
          "ui_errors.ai_test_ocr_ok",
          undefined,
          "Endpoint de Visão / OCR respondeu corretamente."
        ),
      };
    }

    // STT: synthesize a minimal 0.1s silent WAV buffer to test real STT transcription endpoint
    const silentPcm = new Uint8Array(3200);
    const silentWav = pcm16ToWav(silentPcm, 16000, 1);
    await runAiStt(service, silentWav, "audio/wav", "en-US", ctx);
    return {
      ok: true,
      statusCode: 200,
      latencyMs: Date.now() - start,
      message: translateNow(
        "ui_errors.ai_test_stt_ok",
        undefined,
        "Endpoint de Voz (STT) respondeu corretamente."
      ),
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const codeMatch = msg.match(/\((\d{3})\)|HTTP (\d{3})/);
    const statusCode =
      err instanceof ResilientHttpError
        ? err.statusCode
        : codeMatch
          ? Number(codeMatch[1] || codeMatch[2])
          : null;
    return {
      ok: false,
      statusCode,
      latencyMs: Date.now() - start,
      message: msg,
      attempts: err instanceof ResilientHttpError ? err.attempts : 1,
      retryAfterMs: err instanceof ResilientHttpError ? err.retryAfterMs : null,
    };
  }
}

/**
 * Lightweight zero-token health probe for any BYOK AI service.
 * Verifies connectivity, latency, HTTP auth status, RFC 9110 Retry-After cooldown,
 * and updates the shared circuit breaker state.
 */
export async function probeAiServiceHealth(
  service: AiServiceConfig,
  ctx?: RequestContext & { allowLoopback?: boolean }
): Promise<ServiceHealthReport> {
  const serviceKey = `ai:${service.id}`;
  const breaker = ctx?.circuitBreaker ?? sharedCircuitBreaker;
  const checkedAt = new Date().toISOString();
  const started = Date.now();

  const urlCheck = validateProbeUrl(service.baseUrl, {
    allowLoopback: ctx?.allowLoopback ?? true,
  });
  if (!urlCheck.ok) {
    const prevSnap = breaker.getSnapshot(serviceKey);
    return {
      serviceKey,
      serviceId: service.numericId,
      aiServiceId: service.id,
      label: service.name,
      kind: "ai",
      status: "unhealthy",
      latencyMs: null,
      httpStatus: null,
      checkedAt,
      lastSuccessAt:
        prevSnap && prevSnap.lastSuccessAt !== null
          ? new Date(prevSnap.lastSuccessAt).toISOString()
          : null,
      consecutiveFailures: 1,
      retryAfterMs: null,
      retryAfterUntil: null,
      circuitState: prevSnap?.state ?? "closed",
      attempts: 0,
      message: urlCheck.reason,
    };
  }

  const probe = buildAiHealthProbe(service);
  const probeFallbackMs = Math.min(service.timeoutMs ?? 8000, 8000);
  const resolvedProbeTimeout = resolveTimeoutForUrl(
    probe.url,
    ctx?.resilience?.hostTimeouts,
    probeFallbackMs
  );
  const timeoutMs = Math.min(resolvedProbeTimeout.timeoutMs, 15_000);
  const probeHostRules = resolvedProbeTimeout.matchedRule
    ? [{ ...resolvedProbeTimeout.matchedRule, timeoutMs }]
    : [];

  try {
    const res = await resilientFetch(
      probe.url,
      {
        method: probe.method,
        headers: probe.headers,
      },
      {
        fetchImpl: getFetch(ctx),
        signal: ctx?.signal,
        policy: {
          ...(ctx?.resilience ?? {}),
          timeoutMs,
          hostTimeouts: probeHostRules,
          maxRetries: Math.min(ctx?.resilience?.maxRetries ?? 1, 1),
          circuitBreakerEnabled: ctx?.resilience?.circuitBreakerEnabled ?? true,
        },
        circuitKey: serviceKey,
        circuitBreaker: breaker,
      }
    );

    const latencyMs = Math.max(1, Date.now() - started);
    const status = res.response.status;
    const retryAfterMs = extractRetryAfterMs(res.response.headers);
    const accepted = res.response.ok || probe.acceptedStatuses.includes(status);

    try {
      await res.response.body?.cancel();
    } catch {
      // ignore
    }

    if (accepted) {
      breaker.recordSuccess(serviceKey, status);
    } else if (status === 429 || status >= 500) {
      breaker.recordFailure(serviceKey, {
        errorMessage: `HTTP ${status}`,
        statusCode: status,
        retryAfterMs,
        threshold: 3,
        cooldownMs: 25_000,
      });
    }

    const snap = breaker.getSnapshot(serviceKey);
    const healthStatus = evaluateHealthStatus({
      ok: accepted,
      latencyMs,
      httpStatus: status,
      retryAfterMs,
      circuitState: snap?.state ?? "closed",
      consecutiveFailures: snap?.consecutiveFailures ?? 0,
    });

    let message = `${probe.probeLabel} · HTTP ${status}`;
    if (status === 401 || status === 403) {
      message = translateNow(
        "ui_errors.ai_health_auth_rejected",
        { status },
        "Autenticação rejeitada (HTTP {status}) — verifique sua API Key"
      );
    } else if (status === 429) {
      const waitSec =
        retryAfterMs !== null ? ` (Retry-After ${Math.ceil(retryAfterMs / 1000)}s)` : "";
      message = translateNow(
        "ui_errors.ai_health_rate_limited",
        { wait: waitSec },
        "Rate limit ativo (HTTP 429){wait}"
      );
    } else if (accepted) {
      message = translateNow(
        "ui_errors.ai_health_online",
        { probe: probe.probeLabel },
        "Online ({probe})"
      );
    }

    return {
      serviceKey,
      serviceId: service.numericId,
      aiServiceId: service.id,
      label: service.name,
      kind: "ai",
      status: healthStatus,
      latencyMs,
      httpStatus: status,
      checkedAt,
      lastSuccessAt: snap?.lastSuccessAt
        ? new Date(snap.lastSuccessAt).toISOString()
        : accepted
          ? checkedAt
          : null,
      consecutiveFailures: snap?.consecutiveFailures ?? (accepted ? 0 : 1),
      retryAfterMs,
      retryAfterUntil: snap?.retryAfterUntil ?? (retryAfterMs ? Date.now() + retryAfterMs : null),
      circuitState: snap?.state ?? "closed",
      attempts: res.attempts,
      message,
      detail: service.model ? `${service.provider} · ${service.model}` : service.provider,
    };
  } catch (err: unknown) {
    const latencyMs = Math.max(1, Date.now() - started);
    const snap = breaker.getSnapshot(serviceKey);
    const statusCode = err instanceof ResilientHttpError ? err.statusCode : null;
    const retryAfterMs = err instanceof ResilientHttpError ? err.retryAfterMs : null;
    const circuitState =
      snap?.state ?? (err instanceof ResilientHttpError && err.circuitOpen ? "open" : "closed");
    const healthStatus = evaluateHealthStatus({
      ok: false,
      latencyMs,
      httpStatus: statusCode,
      retryAfterMs,
      circuitState,
      consecutiveFailures: snap?.consecutiveFailures ?? 1,
    });

    return {
      serviceKey,
      serviceId: service.numericId,
      aiServiceId: service.id,
      label: service.name,
      kind: "ai",
      status: healthStatus,
      latencyMs,
      httpStatus: statusCode,
      checkedAt,
      lastSuccessAt: snap?.lastSuccessAt ? new Date(snap.lastSuccessAt).toISOString() : null,
      consecutiveFailures: snap?.consecutiveFailures ?? 1,
      retryAfterMs,
      retryAfterUntil: snap?.retryAfterUntil ?? (retryAfterMs ? Date.now() + retryAfterMs : null),
      circuitState,
      attempts: err instanceof ResilientHttpError ? err.attempts : 1,
      message: err instanceof Error ? err.message : String(err),
      detail: service.model ? `${service.provider} · ${service.model}` : service.provider,
    };
  }
}
