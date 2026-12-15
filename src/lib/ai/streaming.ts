import type { AiServiceConfig } from "@/types/ai";
import { ResilientHttpError } from "@/lib/resilience/retryPolicy";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  NdjsonLineParser,
  SseEventParser,
  extractProviderStreamDelta,
  supportsAiFormatStreaming,
} from "@/lib/streaming/sseParser";
import { fetchWithTimeout, formatHttpError } from "./core";
import type {
  AiStreamCallbacks,
  AiStreamResult,
  RequestContext,
  StreamProviderHttpSpec,
} from "./types";

export function supportsAiStreaming(service: AiServiceConfig): boolean {
  return supportsAiFormatStreaming(service.apiFormat);
}

export async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
  signal?: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal?.aborted) {
    throw new DOMException("Request cancelled.", "AbortError");
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;

  const racePromises: Promise<ReadableStreamReadResult<Uint8Array>>[] = [reader.read()];

  if (idleTimeoutMs > 0) {
    racePromises.push(
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(
            new ResilientHttpError({
              message: `Stream stalled after ${Math.max(1, Math.round(idleTimeoutMs / 1000))}s without data.`,
              retryable: true,
              timedOut: true,
            })
          );
        }, idleTimeoutMs);
      })
    );
  }

  if (signal) {
    racePromises.push(
      new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          void reader.cancel().catch(() => {});
          reject(new DOMException("Request cancelled.", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      })
    );
  }

  try {
    return await Promise.race(racePromises);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export interface ExecuteStreamingOptions {
  service: AiServiceConfig;
  spec: StreamProviderHttpSpec;
  callbacks: AiStreamCallbacks;
  extractNonStreamFallback: (apiFormat: string, json: Record<string, unknown>) => string;
  startedAt?: number;
  ctx?: RequestContext;
}

/**
 * Shared token-by-token streaming executor (SSE + NDJSON) with handshake retries,
 * circuit breaker, AbortSignal propagation, mid-stream idle timeout, and transparent
 * non-stream JSON fallback.
 */
export async function executeStreamingRequest({
  service,
  spec,
  callbacks,
  extractNonStreamFallback,
  startedAt = Date.now(),
  ctx,
}: ExecuteStreamingOptions): Promise<AiStreamResult> {
  const timeoutMs = Math.max(2_000, service.timeoutMs ?? 30_000);
  const resp = await fetchWithTimeout(
    spec.url,
    {
      method: "POST",
      headers: spec.headers,
      body: spec.body,
    },
    timeoutMs,
    ctx
  );

  if (!resp.ok) {
    const errRaw = await resp.text();
    throw new Error(formatHttpError(resp.status, errRaw));
  }

  const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
  const isNonStreamJson =
    spec.wireFormat === "sse" &&
    contentType.includes("application/json") &&
    !contentType.includes("text/event-stream");

  if (isNonStreamJson || !resp.body) {
    const raw = await resp.text();
    let extracted = "";
    try {
      const json = JSON.parse(raw) as Record<string, unknown>;
      extracted = extractNonStreamFallback(service.apiFormat, json);
    } catch {
      extracted = raw.trim();
    }
    if (!extracted) {
      throw new Error(
        translateNow(
          "ui_errors.ai_empty_translation",
          undefined,
          "O provedor retornou uma tradução vazia."
        )
      );
    }
    const elapsedMs = Math.max(1, Date.now() - startedAt);
    callbacks.onDelta({
      delta: extracted,
      accumulated: extracted,
      ttftMs: elapsedMs,
      chunkCount: 1,
    });
    return {
      text: extracted,
      ttftMs: elapsedMs,
      elapsedMs,
      chunkCount: 1,
      streamed: false,
    };
  }

  const reader = resp.body.getReader();
  const idleTimeoutMs = Math.max(10_000, timeoutMs);
  let accumulated = "";
  let fullTextFallback = "";
  let ttftMs: number | null = null;
  let chunkCount = 0;

  const emitDelta = (delta: string) => {
    if (!delta) return;
    if (ttftMs === null) {
      ttftMs = Math.max(1, Date.now() - startedAt);
    }
    chunkCount += 1;
    accumulated += delta;
    callbacks.onDelta({
      delta,
      accumulated,
      ttftMs,
      chunkCount,
    });
  };

  try {
    if (spec.wireFormat === "ndjson") {
      const parser = new NdjsonLineParser();
      let streamDone = false;
      while (!streamDone) {
        const { done, value } = await readChunkWithIdleTimeout(reader, idleTimeoutMs, ctx?.signal);
        const lines = done ? parser.flush() : value ? parser.feedBytes(value) : [];
        for (const line of lines) {
          const ext = extractProviderStreamDelta(service.apiFormat, "message", line);
          if (ext.error) throw new Error(ext.error);
          if (ext.delta) emitDelta(ext.delta);
          if (ext.fullTextFallback && !fullTextFallback) {
            fullTextFallback = ext.fullTextFallback;
          }
          if (ext.done) {
            streamDone = true;
            break;
          }
        }
        if (done) break;
      }
    } else {
      const parser = new SseEventParser();
      let streamDone = false;
      while (!streamDone) {
        const { done, value } = await readChunkWithIdleTimeout(reader, idleTimeoutMs, ctx?.signal);
        const events = done ? parser.flush() : value ? parser.feedBytes(value) : [];
        for (const ev of events) {
          const ext = extractProviderStreamDelta(service.apiFormat, ev.event, ev.data);
          if (ext.error) throw new Error(ext.error);
          if (ext.delta) emitDelta(ext.delta);
          if (ext.fullTextFallback && !fullTextFallback) {
            fullTextFallback = ext.fullTextFallback;
          }
          if (ext.done) {
            streamDone = true;
            break;
          }
        }
        if (done) break;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore already-closed reader
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors
    }
  }

  let finalText = accumulated.trim();
  if (!finalText && fullTextFallback.trim()) {
    finalText = fullTextFallback.trim();
    emitDelta(finalText);
  }

  if (!finalText) {
    throw new Error(
      translateNow(
        "ui_errors.ai_empty_translation",
        undefined,
        "O provedor retornou uma tradução vazia."
      )
    );
  }

  return {
    text: finalText,
    ttftMs,
    elapsedMs: Math.max(1, Date.now() - startedAt),
    chunkCount,
    streamed: chunkCount > 0,
  };
}
