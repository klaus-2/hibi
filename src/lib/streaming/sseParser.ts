import type { AiApiFormat } from "@/types/ai";
import {
  restoreGlossaryInTranslation,
  type GlossaryTranslationPlan,
} from "@/lib/glossary/glossaryEngine";

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
}

export interface ProviderStreamExtraction {
  delta: string;
  done: boolean;
  error?: string;
  /**
   * Optional complete text payload emitted by protocols such as OpenAI Responses
   * (`response.output_text.done` / `response.completed`) as a safety net when no
   * incremental deltas were emitted.
   */
  fullTextFallback?: string;
}

const STREAMABLE_AI_FORMATS: ReadonlySet<string> = new Set([
  "openai-chat",
  "perplexity",
  "azure-openai",
  "openai-responses",
  "openai-web-search",
  "anthropic",
  "gemini",
  "gemini-search",
  "ollama",
  "cohere",
]);

/**
 * Returns true when the given AI API format supports native token-by-token
 * streaming (SSE or NDJSON).
 */
export function supportsAiFormatStreaming(apiFormat: AiApiFormat | string): boolean {
  return STREAMABLE_AI_FORMATS.has(apiFormat);
}

/**
 * Incremental RFC 8895 Server-Sent Events (SSE) parser.
 *
 * Designed for arbitrary chunked network reads:
 * - Handles UTF-8 multi-byte code points split across Uint8Array chunks via
 *   `TextDecoder({ stream: true })`.
 * - Normalizes CRLF (`\r\n`), LF (`\n`), and bare CR (`\r`) line endings.
 * - Strips leading UTF-8 BOM (`\uFEFF`) on the first chunk.
 * - Supports multi-line `data:` fields, custom `event:` names, `id:`, and
 *   comment keep-alive lines starting with `:`.
 */
export class SseEventParser {
  private readonly decoder = new TextDecoder("utf-8");
  private lineBuffer = "";
  private eventName = "";
  private eventId: string | undefined = undefined;
  private dataLines: string[] = [];
  private sawFirstChunk = false;
  private trailingCr = false;

  public feedBytes(chunk: Uint8Array): SseEvent[] {
    if (chunk.byteLength === 0) return [];
    const text = this.decoder.decode(chunk, { stream: true });
    return this.feedText(text);
  }

  public feedText(chunk: string): SseEvent[] {
    if (!chunk) return [];
    let input = chunk;
    if (!this.sawFirstChunk) {
      this.sawFirstChunk = true;
      if (input.charCodeAt(0) === 0xfeff) {
        input = input.slice(1);
      }
    }
    if (this.trailingCr) {
      this.trailingCr = false;
      if (input.startsWith("\n")) {
        input = input.slice(1);
      }
    }

    const events: SseEvent[] = [];
    let start = 0;

    for (let i = 0; i < input.length; i++) {
      const ch = input.charCodeAt(i);
      if (ch === 0x0a || ch === 0x0d) {
        this.lineBuffer += input.slice(start, i);
        const evt = this.processLine(this.lineBuffer);
        this.lineBuffer = "";
        if (evt) events.push(evt);

        if (ch === 0x0d) {
          if (i + 1 < input.length) {
            if (input.charCodeAt(i + 1) === 0x0a) {
              i++;
            }
          } else {
            this.trailingCr = true;
          }
        }
        start = i + 1;
      }
    }

    if (start < input.length) {
      this.lineBuffer += input.slice(start);
    }

    return events;
  }

  public flush(): SseEvent[] {
    const events: SseEvent[] = [];
    const tail = this.decoder.decode();
    if (tail) {
      events.push(...this.feedText(tail));
    }
    if (this.lineBuffer.length > 0) {
      const evt = this.processLine(this.lineBuffer);
      this.lineBuffer = "";
      if (evt) events.push(evt);
    }
    const finalEvt = this.dispatchEvent();
    if (finalEvt) events.push(finalEvt);
    return events;
  }

  private processLine(line: string): SseEvent | null {
    if (line.length === 0) {
      return this.dispatchEvent();
    }
    // Comment / keep-alive line
    if (line.charCodeAt(0) === 0x3a) {
      return null;
    }

    const colonIdx = line.indexOf(":");
    let field: string;
    let value: string;
    if (colonIdx === -1) {
      field = line;
      value = "";
    } else {
      field = line.slice(0, colonIdx);
      value = line.slice(colonIdx + 1);
      if (value.startsWith(" ")) {
        value = value.slice(1);
      }
    }

    if (field === "data") {
      this.dataLines.push(value);
    } else if (field === "event") {
      this.eventName = value;
    } else if (field === "id" && !value.includes("\u0000")) {
      this.eventId = value;
    }
    return null;
  }

  private dispatchEvent(): SseEvent | null {
    if (this.dataLines.length === 0) {
      this.eventName = "";
      return null;
    }
    const evt: SseEvent = {
      event: this.eventName || "message",
      data: this.dataLines.join("\n"),
      ...(this.eventId !== undefined ? { id: this.eventId } : {}),
    };
    this.eventName = "";
    this.dataLines = [];
    return evt;
  }
}

/**
 * Incremental NDJSON (newline-delimited JSON) parser for providers such as Ollama.
 */
export class NdjsonLineParser {
  private readonly decoder = new TextDecoder("utf-8");
  private buffer = "";

  public feedBytes(chunk: Uint8Array): string[] {
    if (chunk.byteLength === 0) return [];
    return this.feedText(this.decoder.decode(chunk, { stream: true }));
  }

  public feedText(chunk: string): string[] {
    if (!chunk) return [];
    this.buffer += chunk;
    const lines: string[] = [];
    let nl = this.buffer.indexOf("\n");
    while (nl !== -1) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) lines.push(line);
      nl = this.buffer.indexOf("\n");
    }
    return lines;
  }

  public flush(): string[] {
    const out: string[] = [];
    const tail = this.decoder.decode();
    if (tail) out.push(...this.feedText(tail));
    const rem = this.buffer.trim();
    this.buffer = "";
    if (rem) out.push(rem);
    return out;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractNestedErrorMessage(obj: Record<string, unknown>): string | undefined {
  const err = obj.error;
  if (typeof err === "string" && err.trim()) return err.trim();
  const errObj = asRecord(err);
  if (errObj) {
    if (typeof errObj.message === "string" && errObj.message.trim()) {
      return errObj.message.trim();
    }
    if (typeof errObj.type === "string" && errObj.type.trim()) {
      return errObj.type.trim();
    }
  }
  return undefined;
}

/**
 * Extracts incremental text delta, completion status, and mid-stream error from a
 * single parsed SSE event or NDJSON line for any supported Hibi AI format.
 */
export function extractProviderStreamDelta(
  apiFormat: AiApiFormat | string,
  eventName: string,
  rawData: string
): ProviderStreamExtraction {
  const trimmed = rawData.trim();
  if (!trimmed) {
    return { delta: "", done: false };
  }
  if (trimmed === "[DONE]") {
    return { delta: "", done: true };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { delta: "", done: false };
  }

  const json = asRecord(parsed);
  if (!json) {
    return { delta: "", done: false };
  }

  const streamError = extractNestedErrorMessage(json);
  if (streamError) {
    return { delta: "", done: true, error: streamError };
  }

  if (apiFormat === "openai-chat" || apiFormat === "perplexity" || apiFormat === "azure-openai") {
    const choices = Array.isArray(json.choices) ? json.choices : [];
    const first = asRecord(choices[0]);
    if (!first) return { delta: "", done: false };

    const deltaObj = asRecord(first.delta);
    let deltaText = "";
    if (deltaObj) {
      if (typeof deltaObj.content === "string") {
        deltaText = deltaObj.content;
      } else if (Array.isArray(deltaObj.content)) {
        deltaText = deltaObj.content
          .map((part) => {
            const p = asRecord(part);
            return p && typeof p.text === "string" ? p.text : "";
          })
          .join("");
      }
    } else {
      // Some OpenAI-compatible proxies emit `message.content` even when streaming
      const msgObj = asRecord(first.message);
      if (msgObj && typeof msgObj.content === "string") {
        deltaText = msgObj.content;
      }
    }

    const finishReason = first.finish_reason;
    const done = typeof finishReason === "string" && finishReason.length > 0;
    return { delta: deltaText, done };
  }

  if (apiFormat === "openai-responses" || apiFormat === "openai-web-search") {
    const evType = typeof json.type === "string" ? json.type : eventName;
    if (evType === "response.output_text.delta") {
      return {
        delta: typeof json.delta === "string" ? json.delta : "",
        done: false,
      };
    }
    if (evType === "response.output_text.done") {
      return {
        delta: "",
        done: false,
        fullTextFallback: typeof json.text === "string" ? json.text : undefined,
      };
    }
    if (evType === "response.completed") {
      const respObj = asRecord(json.response);
      const outText =
        respObj && typeof respObj.output_text === "string" ? respObj.output_text : undefined;
      return { delta: "", done: true, fullTextFallback: outText };
    }
    if (evType === "response.failed" || evType === "error") {
      const respObj = asRecord(json.response);
      const errMsg =
        (respObj && extractNestedErrorMessage(respObj)) ||
        (typeof json.message === "string" ? json.message : "Stream failed");
      return { delta: "", done: true, error: errMsg };
    }
    return { delta: "", done: false };
  }

  if (apiFormat === "anthropic") {
    const evType = typeof json.type === "string" ? json.type : eventName;
    if (evType === "content_block_delta") {
      const deltaObj = asRecord(json.delta);
      if (deltaObj && deltaObj.type === "text_delta" && typeof deltaObj.text === "string") {
        return { delta: deltaObj.text, done: false };
      }
      return { delta: "", done: false };
    }
    if (evType === "message_stop") {
      return { delta: "", done: true };
    }
    if (evType === "error") {
      return {
        delta: "",
        done: true,
        error: extractNestedErrorMessage(json) || "Anthropic stream error",
      };
    }
    return { delta: "", done: false };
  }

  if (apiFormat === "gemini" || apiFormat === "gemini-search") {
    const candidates = Array.isArray(json.candidates) ? json.candidates : [];
    const first = asRecord(candidates[0]);
    if (!first) return { delta: "", done: false };
    const content = asRecord(first.content);
    const parts = content && Array.isArray(content.parts) ? content.parts : [];
    let deltaText = "";
    for (const part of parts) {
      const p = asRecord(part);
      if (!p) continue;
      // Skip thinking/thought parts if present so only the translation text streams
      if (p.thought === true) continue;
      if (typeof p.text === "string") {
        deltaText += p.text;
      }
    }
    const finishReason = first.finishReason;
    const done =
      typeof finishReason === "string" &&
      finishReason.length > 0 &&
      finishReason !== "FINISH_REASON_UNSPECIFIED";
    return { delta: deltaText, done };
  }

  if (apiFormat === "ollama") {
    const msg = asRecord(json.message);
    const deltaText =
      msg && typeof msg.content === "string"
        ? msg.content
        : typeof json.response === "string"
          ? json.response
          : "";
    const done = json.done === true;
    return { delta: deltaText, done };
  }

  if (apiFormat === "cohere") {
    const evType = typeof json.type === "string" ? json.type : eventName;
    if (evType === "content-delta") {
      const deltaObj = asRecord(json.delta);
      const msgObj = deltaObj ? asRecord(deltaObj.message) : null;
      const contentObj = msgObj ? asRecord(msgObj.content) : null;
      const text = contentObj && typeof contentObj.text === "string" ? contentObj.text : "";
      return { delta: text, done: false };
    }
    if (evType === "text-generation" && typeof json.text === "string") {
      return { delta: json.text, done: false };
    }
    if (evType === "message-end" || evType === "stream-end") {
      return { delta: "", done: true };
    }
    return { delta: "", done: false };
  }

  return { delta: "", done: false };
}

/**
 * Projects live streamed translation text when glossary sentinel masking
 * (`ZXQ001X`, `ZXQ002X`, ...) is active.
 *
 * Holds back only a trailing partial sentinel token (e.g. `"Use ZXQ001"` ->
 * displays `"Use "`) until the full sentinel arrives, then immediately restores
 * the real glossary term so raw sentinel tokens never flicker in the UI.
 */
export class StreamingGlossaryProjector {
  private readonly plan: GlossaryTranslationPlan | null;
  private readonly upperTokens: string[];
  private readonly maxTailWindow: number;
  private rawAccumulated = "";

  constructor(plan: GlossaryTranslationPlan | null) {
    this.plan = plan && plan.appliedCount > 0 && plan.matches.length > 0 ? plan : null;
    this.upperTokens = this.plan
      ? this.plan.matches.map((m) => m.token.toUpperCase()).filter(Boolean)
      : [];
    this.maxTailWindow = this.upperTokens.reduce((max, t) => Math.max(max, t.length), 0) + 4;
  }

  public push(delta: string): string {
    if (!delta) return this.preview();
    this.rawAccumulated += delta;
    return this.preview();
  }

  public preview(): string {
    if (!this.plan) return this.rawAccumulated;
    const safePrefix = this.sliceWithoutTrailingPartialSentinel(this.rawAccumulated);
    return restoreGlossaryInTranslation(safePrefix, this.plan);
  }

  public finish(finalRaw?: string): string {
    const source = finalRaw !== undefined ? finalRaw : this.rawAccumulated;
    if (!this.plan) return source;
    return restoreGlossaryInTranslation(source, this.plan);
  }

  private sliceWithoutTrailingPartialSentinel(text: string): string {
    if (this.upperTokens.length === 0 || text.length < 2) return text;
    const windowStart = Math.max(0, text.length - this.maxTailWindow);
    for (let i = windowStart; i < text.length; i++) {
      // Only start a sentinel candidate on a non-whitespace character
      if (/\s/.test(text[i])) continue;
      const tail = text.slice(i);
      const compact = tail.replace(/\s+/g, "").toUpperCase();
      if (compact.length < 2) continue;
      for (const token of this.upperTokens) {
        if (compact.length < token.length && token.startsWith(compact)) {
          return text.slice(0, i);
        }
      }
    }
    return text;
  }
}

export interface StreamTokenCoalescerOptions {
  /** Frame flush callback receiving the latest full text and accumulated delta since last flush. */
  onFlush: (text: string, deltaSinceFlush: string) => void;
  /** Interval fallback in ms when `requestAnimationFrame` is unavailable (default 24ms). */
  fallbackIntervalMs?: number;
}

/**
 * Coalesces high-frequency token streams to animation frames while flushing the
 * very first non-empty token synchronously (0ms TTFT overhead).
 */
export class StreamTokenCoalescer {
  private readonly onFlush: (text: string, deltaSinceFlush: string) => void;
  private readonly fallbackIntervalMs: number;
  private hasEmittedFirst = false;
  private latestText = "";
  private pendingDelta = "";
  private dirty = false;
  private rafId: number | null = null;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: StreamTokenCoalescerOptions) {
    this.onFlush = options.onFlush;
    this.fallbackIntervalMs = Math.max(8, options.fallbackIntervalMs ?? 24);
  }

  public push(fullText: string, delta: string): void {
    if (this.disposed) return;
    this.latestText = fullText;
    this.pendingDelta += delta;
    this.dirty = true;

    // Zero-latency first paint on first token arrival
    if (!this.hasEmittedFirst && fullText.length > 0) {
      this.hasEmittedFirst = true;
      this.flushNow();
      return;
    }

    this.scheduleFlush();
  }

  public flushNow(): void {
    if (this.disposed) return;
    this.clearPendingTimers();
    if (!this.dirty) return;
    const text = this.latestText;
    const delta = this.pendingDelta;
    this.pendingDelta = "";
    this.dirty = false;
    this.onFlush(text, delta);
  }

  public dispose(): void {
    this.disposed = true;
    this.clearPendingTimers();
    this.dirty = false;
    this.pendingDelta = "";
  }

  private scheduleFlush(): void {
    if (this.rafId !== null || this.timerId !== null) return;

    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function" &&
      typeof document !== "undefined" &&
      document.visibilityState !== "hidden"
    ) {
      this.rafId = window.requestAnimationFrame(() => {
        this.rafId = null;
        this.flushNow();
      });
    } else {
      this.timerId = setTimeout(() => {
        this.timerId = null;
        this.flushNow();
      }, this.fallbackIntervalMs);
    }
  }

  private clearPendingTimers(): void {
    if (this.rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }
}
