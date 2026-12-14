/**
 * Singleflight in-flight request coalescer (deduplication) with:
 * - Reference-counted per-caller AbortSignal isolation (aborting 1 waiter never kills siblings)
 * - Short abort-grace reclaim window for rapid abort-then-redispatch UI triggers (TranslateView / PopupWindow)
 * - Live streaming progress multicast + catch-up replay for callers joining mid-stream
 * - Guaranteed cleanup on resolve, reject, or upstream cancellation
 */

export interface TranslationCoalesceContextPair {
  source: string;
  target: string;
}

export interface TranslationCoalesceKeyInput {
  serviceId: number;
  fromLang: number;
  toLang: number;
  text: string;
  glossaryFingerprint?: string;
  contextWindow?: readonly TranslationCoalesceContextPair[];
  bypassCache?: boolean;
  /** Optional extra discriminator (e.g. offline failover routing or endpoint domain). */
  extraScope?: string;
}

export interface RequestCoalescerRunOptions<TProgress = unknown> {
  signal?: AbortSignal;
  onProgress?: (progress: TProgress) => void;
}

export interface RequestCoalescerExecutorContext<TProgress = unknown> {
  /** Shared internal signal — aborted only when all waiters abort and the grace window expires. */
  signal: AbortSignal;
  /** Broadcasts a live streaming progress update to all current waiters and caches it for late joiners. */
  emitProgress: (progress: TProgress) => void;
}

export interface RequestCoalescerOptions<TResult> {
  /**
   * Milliseconds to keep an upstream request alive after the last waiter aborts,
   * allowing a rapid re-trigger of the same key (e.g. double-click or PopupWindow + TranslateView)
   * to reclaim the live in-flight request instead of wasting quota. Defaults to 0.
   */
  abortGraceMs?: number;
  /**
   * Optional shallow/deep clone function so each coalesced waiter receives an isolated copy.
   */
  cloneResult?: (value: TResult) => TResult;
}

export interface RequestCoalescerStats {
  inFlightCount: number;
  totalRequests: number;
  coalescedHits: number;
  abortedWaiters: number;
  reclaimedAfterAbort: number;
}

interface ActiveFlight<TResult, TProgress> {
  key: string;
  controller: AbortController;
  promise: Promise<TResult>;
  settled: boolean;
  activeWaiters: number;
  abortTimer: ReturnType<typeof setTimeout> | null;
  progressListeners: Set<(progress: TProgress) => void>;
  hasLastProgress: boolean;
  lastProgress: TProgress | undefined;
}

function createAbortError(message = "Translation request aborted."): DOMException {
  return new DOMException(message, "AbortError");
}

function normalizeCoalesceText(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

/**
 * Produces a deterministic canonical deduplication key for a translation request.
 * Normalizes line endings & surrounding whitespace identically to `buildTranslationCacheKey`
 * while preserving isolation across glossary fingerprints, AI context windows, and force-bypass runs.
 */
export function buildTranslationCoalesceKey(input: TranslationCoalesceKeyInput): string {
  const mode = input.bypassCache ? "fresh" : "std";
  const normalizedText = normalizeCoalesceText(input.text);
  const glossary = input.glossaryFingerprint ? `|g:${input.glossaryFingerprint}` : "";
  const extra = input.extraScope ? `|x:${input.extraScope}` : "";

  let contextPart = "";
  if (input.contextWindow && input.contextWindow.length > 0) {
    const serializedCtx = input.contextWindow
      .map((pair) => `${pair.source.trim()}=>${pair.target.trim()}`)
      .join("\u001f");
    contextPart = `|c:${serializedCtx}`;
  }

  return `${mode}|${input.serviceId}|${input.fromLang}|${input.toLang}${glossary}${extra}${contextPart}|${normalizedText}`;
}

export class RequestCoalescer<TResult, TProgress = never> {
  private readonly flights = new Map<string, ActiveFlight<TResult, TProgress>>();
  private readonly abortGraceMs: number;
  private readonly cloneResult?: (value: TResult) => TResult;

  private totalRequests = 0;
  private coalescedHits = 0;
  private abortedWaiters = 0;
  private reclaimedAfterAbort = 0;

  constructor(options: RequestCoalescerOptions<TResult> = {}) {
    this.abortGraceMs = Math.max(0, options.abortGraceMs ?? 0);
    this.cloneResult = options.cloneResult;
  }

  /** Returns whether `key` currently has an active in-flight execution. */
  public has(key: string): boolean {
    return this.flights.has(key);
  }

  /** Number of distinct upstream executions currently in flight. */
  public get size(): number {
    return this.flights.size;
  }

  public getStats(): RequestCoalescerStats {
    return {
      inFlightCount: this.flights.size,
      totalRequests: this.totalRequests,
      coalescedHits: this.coalescedHits,
      abortedWaiters: this.abortedWaiters,
      reclaimedAfterAbort: this.reclaimedAfterAbort,
    };
  }

  public resetStats(): void {
    this.totalRequests = 0;
    this.coalescedHits = 0;
    this.abortedWaiters = 0;
    this.reclaimedAfterAbort = 0;
  }

  /**
   * Cancels and clears all active in-flight entries (primarily for tests / teardown).
   */
  public clearAll(): void {
    for (const flight of this.flights.values()) {
      if (flight.abortTimer !== null) {
        clearTimeout(flight.abortTimer);
        flight.abortTimer = null;
      }
      flight.settled = true;
      flight.progressListeners.clear();
      flight.controller.abort();
    }
    this.flights.clear();
  }

  /**
   * Executes `executor` once per distinct `key` while any matching request is in flight,
   * sharing the same Promise and live progress stream across all concurrent callers.
   */
  public run(
    key: string,
    executor: (ctx: RequestCoalescerExecutorContext<TProgress>) => Promise<TResult>,
    options: RequestCoalescerRunOptions<TProgress> = {}
  ): Promise<TResult> {
    if (options.signal?.aborted) {
      this.abortedWaiters += 1;
      return Promise.reject(createAbortError());
    }

    this.totalRequests += 1;

    let flight = this.flights.get(key);
    if (flight && !flight.settled && !flight.controller.signal.aborted) {
      this.coalescedHits += 1;
      if (flight.abortTimer !== null) {
        clearTimeout(flight.abortTimer);
        flight.abortTimer = null;
        this.reclaimedAfterAbort += 1;
      }
    } else {
      flight = this.createFlight(key, executor);
    }

    return this.attachWaiter(flight, options);
  }

  private createFlight(
    key: string,
    executor: (ctx: RequestCoalescerExecutorContext<TProgress>) => Promise<TResult>
  ): ActiveFlight<TResult, TProgress> {
    const controller = new AbortController();
    const progressListeners = new Set<(progress: TProgress) => void>();

    let flightRef: ActiveFlight<TResult, TProgress> | null = null;
    let settled = false;
    let hasLastProgress = false;
    let lastProgress: TProgress | undefined = undefined;

    const emitProgress = (progress: TProgress) => {
      if (settled || controller.signal.aborted) return;
      hasLastProgress = true;
      lastProgress = progress;
      if (flightRef) {
        flightRef.hasLastProgress = true;
        flightRef.lastProgress = progress;
      }
      for (const listener of progressListeners) {
        try {
          listener(progress);
        } catch {
          // Never let a single subscriber error break sibling waiters
        }
      }
    };

    const cleanup = () => {
      settled = true;
      if (!flightRef) return;
      flightRef.settled = true;
      if (flightRef.abortTimer !== null) {
        clearTimeout(flightRef.abortTimer);
        flightRef.abortTimer = null;
      }
      flightRef.progressListeners.clear();
      if (this.flights.get(key) === flightRef) {
        this.flights.delete(key);
      }
    };

    let execPromise: Promise<TResult>;
    try {
      execPromise = Promise.resolve(executor({ signal: controller.signal, emitProgress }));
    } catch (err) {
      execPromise = Promise.reject(err);
    }

    const rawPromise = execPromise.finally(cleanup);

    // Prevent unhandledRejection noise when all waiters individually abort before upstream rejects
    rawPromise.catch(() => {});

    const flight: ActiveFlight<TResult, TProgress> = {
      key,
      controller,
      promise: rawPromise,
      settled,
      activeWaiters: 0,
      abortTimer: null,
      progressListeners,
      hasLastProgress,
      lastProgress,
    };
    flightRef = flight;

    this.flights.set(key, flight);
    return flight;
  }

  private attachWaiter(
    flight: ActiveFlight<TResult, TProgress>,
    options: RequestCoalescerRunOptions<TProgress>
  ): Promise<TResult> {
    flight.activeWaiters += 1;

    const { signal, onProgress } = options;
    if (onProgress) {
      flight.progressListeners.add(onProgress);
      // Immediately catch up late-joining streaming waiters with the latest accumulated progress
      if (flight.hasLastProgress && flight.lastProgress !== undefined) {
        try {
          onProgress(flight.lastProgress);
        } catch {
          // Ignore subscriber errors during catch-up
        }
      }
    }

    return new Promise<TResult>((resolve, reject) => {
      let waiterDone = false;

      const detachWaiter = (wasAborted: boolean) => {
        if (waiterDone) return;
        waiterDone = true;

        if (onProgress) {
          flight.progressListeners.delete(onProgress);
        }
        if (signal) {
          signal.removeEventListener("abort", onCallerAbort);
        }

        flight.activeWaiters = Math.max(0, flight.activeWaiters - 1);

        if (wasAborted && !flight.settled && flight.activeWaiters === 0) {
          const triggerUpstreamAbort = () => {
            flight.abortTimer = null;
            if (flight.settled || flight.activeWaiters > 0) return;
            flight.settled = true;
            flight.progressListeners.clear();
            if (this.flights.get(flight.key) === flight) {
              this.flights.delete(flight.key);
            }
            flight.controller.abort();
          };

          if (this.abortGraceMs > 0) {
            if (flight.abortTimer !== null) {
              clearTimeout(flight.abortTimer);
            }
            flight.abortTimer = setTimeout(triggerUpstreamAbort, this.abortGraceMs);
          } else {
            triggerUpstreamAbort();
          }
        }
      };

      const onCallerAbort = () => {
        this.abortedWaiters += 1;
        detachWaiter(true);
        reject(createAbortError());
      };

      if (signal) {
        if (signal.aborted) {
          onCallerAbort();
          return;
        }
        signal.addEventListener("abort", onCallerAbort, { once: true });
      }

      flight.promise.then(
        (result) => {
          if (waiterDone) return;
          detachWaiter(false);
          resolve(this.cloneResult ? this.cloneResult(result) : result);
        },
        (err: unknown) => {
          if (waiterDone) return;
          detachWaiter(false);
          reject(err);
        }
      );
    });
  }
}
