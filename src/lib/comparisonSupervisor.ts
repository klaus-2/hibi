import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  computeBackTranslationFidelity,
  type BackTranslationFidelity,
  type ConsensusCandidate,
} from "@/lib/comparisonIntelligence";

export type ComparisonCardStatus = "IDLE" | "LOADING" | "SUCCESS" | "FAILURE";

export type ComparisonErrorKind = "timeout" | "network" | "provider" | "aborted";

export type ConsensusSynthesisMethod =
  | "llm"
  | "mbr_sentence_fusion"
  | "mbr_medoid"
  | "single";

export interface ComparisonConsensusState {
  generation: number;
  status: ComparisonCardStatus;
  streaming: boolean;
  text: string;
  engineLabel: string;
  isAi: boolean;
  method: ConsensusSynthesisMethod | null;
  candidateCount: number;
  contributors: string[];
  agreementPercent: number | null;
  latencyMs: number | null;
  error: string | null;
}

export interface ComparisonConsensusRequest {
  sourceText: string;
  sourceLangName: string;
  targetLangName: string;
  candidates: ConsensusCandidate[];
  generation: number;
}

export interface ComparisonConsensusResponse {
  text: string;
  engineLabel: string;
  isAi: boolean;
  method: ConsensusSynthesisMethod;
  contributors: string[];
  agreementPercent: number;
}

export type ComparisonConsensusExecutor = (
  req: ComparisonConsensusRequest,
  signal: AbortSignal,
  onProgress?: (progress: ComparisonStreamProgress) => void
) => Promise<ComparisonConsensusResponse>;

export interface ComparisonBackTranslationState {
  targetKey: string;
  serviceId: number;
  serviceName: string;
  generation: number;
  status: ComparisonCardStatus;
  streaming: boolean;
  translatedInput: string;
  backTranslation: string;
  backTargetLang: number;
  latencyMs: number | null;
  error: string | null;
  fidelity: BackTranslationFidelity | null;
}

export interface RunBackTranslationParams {
  targetKey: string;
  serviceId: number;
  serviceName: string;
  translatedText: string;
  originalSourceText: string;
  fromLang: number;
  toLang: number;
}

export const DEFAULT_COMPARISON_TIMEOUT_MS = 30_000;

export interface ComparisonProviderDescriptor {
  id: number;
  name: string;
  isAi: boolean;
  modelLabel?: string | null;
}

export interface ComparisonProviderRequest {
  serviceId: number;
  text: string;
  fromLang: number;
  toLang: number;
  generation: number;
}

export interface ComparisonProviderResponse {
  translation: string;
  sourceLanguage?: number;
  targetLanguage?: number;
  data?: string;
  serviceLink?: string;
  error?: string | null;
}

export interface ComparisonStreamProgress {
  text: string;
  delta: string;
  ttftMs: number | null;
  chunkCount?: number;
}

export type ComparisonExecutor = (
  req: ComparisonProviderRequest,
  signal: AbortSignal,
  onProgress?: (progress: ComparisonStreamProgress) => void
) => Promise<ComparisonProviderResponse>;

export interface ComparisonCardState {
  serviceId: number;
  serviceName: string;
  isAi: boolean;
  modelLabel: string | null;
  generation: number;
  status: ComparisonCardStatus;
  streaming: boolean;
  translation: string;
  detectedSourceLang: number;
  serviceLink: string;
  data: string;
  error: string | null;
  errorKind: ComparisonErrorKind | null;
  startedAt: number | null;
  ttftMs: number | null;
  latencyMs: number | null;
  retryCount: number;
  timedOut: boolean;
}

export interface ComparisonSnapshot {
  generation: number;
  sourceText: string;
  fromLang: number;
  toLang: number;
  cards: ComparisonCardState[];
  running: boolean;
  summary: {
    total: number;
    loading: number;
    success: number;
    failure: number;
    idle: number;
    fastestServiceId: number | null;
  };
  consensus: ComparisonConsensusState;
  backTranslations: Record<string, ComparisonBackTranslationState>;
}

export interface DispatchComparisonParams {
  text: string;
  fromLang: number;
  toLang: number;
  providers: ComparisonProviderDescriptor[];
}

type SnapshotListener = (snapshot: ComparisonSnapshot) => void;

function buildSummary(cards: ComparisonCardState[]): ComparisonSnapshot["summary"] {
  let loading = 0;
  let success = 0;
  let failure = 0;
  let idle = 0;
  let fastestServiceId: number | null = null;
  let fastestLatency = Number.POSITIVE_INFINITY;

  for (const c of cards) {
    if (c.status === "LOADING") loading++;
    else if (c.status === "SUCCESS") {
      success++;
      if (c.latencyMs !== null && c.latencyMs < fastestLatency) {
        fastestLatency = c.latencyMs;
        fastestServiceId = c.serviceId;
      }
    } else if (c.status === "FAILURE") failure++;
    else idle++;
  }

  return {
    total: cards.length,
    loading,
    success,
    failure,
    idle,
    fastestServiceId: success >= 2 ? fastestServiceId : null,
  };
}

function classifyError(message: string, timedOut: boolean): ComparisonErrorKind {
  if (timedOut) return "timeout";
  if (/abort|cancel/i.test(message)) return "aborted";
  if (/network|fetch|timeout|econn|dns|offline|failed to fetch/i.test(message)) {
    return "network";
  }
  return "provider";
}

function createIdleCard(
  provider: ComparisonProviderDescriptor,
  generation: number
): ComparisonCardState {
  return {
    serviceId: provider.id,
    serviceName: provider.name,
    isAi: provider.isAi,
    modelLabel: provider.modelLabel ?? null,
    generation,
    status: "IDLE",
    streaming: false,
    translation: "",
    detectedSourceLang: 0,
    serviceLink: "",
    data: "",
    error: null,
    errorKind: null,
    startedAt: null,
    ttftMs: null,
    latencyMs: null,
    retryCount: 0,
    timedOut: false,
  };
}

function createIdleConsensus(generation: number): ComparisonConsensusState {
  return {
    generation,
    status: "IDLE",
    streaming: false,
    text: "",
    engineLabel: "",
    isAi: false,
    method: null,
    candidateCount: 0,
    contributors: [],
    agreementPercent: null,
    latencyMs: null,
    error: null,
  };
}

/**
 * Structured-concurrency SupervisorScope for parallel multi-provider translation.
 *
 * Guarantees:
 * 1. Supervisor isolation: N secondary providers execute concurrently; a failure or
 *    timeout in one provider NEVER cancels or corrupts sibling providers.
 * 2. Strict per-provider timeout (default 30,000 ms) with clean timer & AbortController cleanup.
 * 3. Monotonic `generation` fencing: any late response from an older generation is
 *    unconditionally dropped and can never overwrite a newer request.
 */
export class ComparisonSupervisor {
  private readonly executor: ComparisonExecutor;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  private generation = 0;
  private sourceText = "";
  private fromLang = 1;
  private toLang = 44;
  private cards: ComparisonCardState[] = [];
  private consensus: ComparisonConsensusState = createIdleConsensus(0);
  private backTranslations = new Map<string, ComparisonBackTranslationState>();
  private scopeController: AbortController | null = null;
  private childControllers = new Map<number, AbortController>();
  private consensusController: AbortController | null = null;
  private backTranslationControllers = new Map<string, AbortController>();
  private listeners = new Set<SnapshotListener>();

  constructor(options: {
    executor: ComparisonExecutor;
    timeoutMs?: number;
    now?: () => number;
  }) {
    this.executor = options.executor;
    this.timeoutMs = Math.max(10, options.timeoutMs ?? DEFAULT_COMPARISON_TIMEOUT_MS);
    this.now = options.now ?? (() => Date.now());
  }

  public subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): ComparisonSnapshot {
    const clonedCards = this.cards.map((c) => ({ ...c }));
    const summary = buildSummary(clonedCards);
    const clonedBackTranslations: Record<string, ComparisonBackTranslationState> = {};
    for (const [k, v] of this.backTranslations.entries()) {
      clonedBackTranslations[k] = {
        ...v,
        fidelity: v.fidelity
          ? {
              ...v.fidelity,
              spans: v.fidelity.spans.map((s) => ({ ...s })),
            }
          : null,
      };
    }
    return {
      generation: this.generation,
      sourceText: this.sourceText,
      fromLang: this.fromLang,
      toLang: this.toLang,
      cards: clonedCards,
      running: summary.loading > 0,
      summary,
      consensus: {
        ...this.consensus,
        contributors: [...this.consensus.contributors],
      },
      backTranslations: clonedBackTranslations,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private abortAuxiliaryTasks(): void {
    if (this.consensusController) {
      this.consensusController.abort();
      this.consensusController = null;
    }
    for (const ctrl of this.backTranslationControllers.values()) {
      ctrl.abort();
    }
    this.backTranslationControllers.clear();
  }

  private abortCurrentScope(): void {
    for (const ctrl of this.childControllers.values()) {
      ctrl.abort();
    }
    this.childControllers.clear();
    this.abortAuxiliaryTasks();
    if (this.scopeController) {
      this.scopeController.abort();
      this.scopeController = null;
    }
  }

  /**
   * Synchronizes the visible secondary provider list without discarding already
   * translated cards that remain selected.
   */
  public syncProviders(providers: ComparisonProviderDescriptor[]): void {
    const existingById = new Map(this.cards.map((c) => [c.serviceId, c]));
    const nextIds = new Set(providers.map((p) => p.id));

    // Abort any removed provider's in-flight child task cleanly
    for (const [sid, ctrl] of this.childControllers.entries()) {
      if (!nextIds.has(sid)) {
        ctrl.abort();
        this.childControllers.delete(sid);
      }
    }

    this.cards = providers.map((p) => {
      const prev = existingById.get(p.id);
      if (prev) {
        return {
          ...prev,
          serviceName: p.name,
          isAi: p.isAi,
          modelLabel: p.modelLabel ?? null,
        };
      }
      return createIdleCard(p, this.generation);
    });
    this.emit();
  }

  /**
   * Cancels all in-flight tasks, bumps generation, and resets cards to IDLE.
   */
  public clear(providers?: ComparisonProviderDescriptor[]): void {
    this.generation++;
    this.abortCurrentScope();
    this.sourceText = "";
    this.consensus = createIdleConsensus(this.generation);
    this.backTranslations.clear();
    if (providers) {
      this.cards = providers.map((p) => createIdleCard(p, this.generation));
    } else {
      this.cards = this.cards.map((c) =>
        createIdleCard(
          {
            id: c.serviceId,
            name: c.serviceName,
            isAi: c.isAi,
            modelLabel: c.modelLabel,
          },
          this.generation
        )
      );
    }
    this.emit();
  }

  /**
   * Cancels in-flight providers while preserving any cards that already succeeded.
   */
  public cancelInFlight(): void {
    this.generation++;
    this.abortCurrentScope();
    this.cards = this.cards.map((c) =>
      c.status === "LOADING"
        ? {
            ...c,
            generation: this.generation,
            status: "IDLE",
            streaming: false,
            startedAt: null,
            ttftMs: null,
            error: null,
            errorKind: null,
            timedOut: false,
          }
        : c
    );
    this.emit();
  }

  /**
   * Dispatches a brand-new generation across all N secondary providers inside
   * a fresh supervisorScope. Any previous generation is aborted & invalidated.
   */
  public async dispatch(params: DispatchComparisonParams): Promise<ComparisonSnapshot> {
    const cleanText = params.text.trim();
    this.generation++;
    const activeGen = this.generation;
    this.abortCurrentScope();

    this.sourceText = params.text;
    this.fromLang = params.fromLang;
    this.toLang = params.toLang;
    this.consensus = createIdleConsensus(activeGen);
    this.backTranslations.clear();

    if (!cleanText || params.providers.length === 0) {
      this.cards = params.providers.map((p) => createIdleCard(p, activeGen));
      this.emit();
      return this.getSnapshot();
    }

    const parentController = new AbortController();
    this.scopeController = parentController;
    const startTs = this.now();

    this.cards = params.providers.map((p) => ({
      serviceId: p.id,
      serviceName: p.name,
      isAi: p.isAi,
      modelLabel: p.modelLabel ?? null,
      generation: activeGen,
      status: "LOADING",
      streaming: false,
      translation: "",
      detectedSourceLang: 0,
      serviceLink: "",
      data: "",
      error: null,
      errorKind: null,
      startedAt: startTs,
      ttftMs: null,
      latencyMs: null,
      retryCount: 0,
      timedOut: false,
    }));
    this.emit();

    // True supervisorScope: every provider runs in an isolated child task via Promise.allSettled.
    await Promise.allSettled(
      params.providers.map((provider) =>
        this.runSupervisedChild({
          provider,
          generation: activeGen,
          parentSignal: parentController.signal,
          text: params.text,
          fromLang: params.fromLang,
          toLang: params.toLang,
          retryCount: 0,
        })
      )
    );

    return this.getSnapshot();
  }

  /**
   * Retries a single secondary provider inside the current generation without
   * affecting sibling cards. Invalidated automatically if a newer dispatch begins.
   */
  public async retryProvider(serviceId: number): Promise<ComparisonSnapshot> {
    if (!this.sourceText.trim()) return this.getSnapshot();
    const targetCard = this.cards.find((c) => c.serviceId === serviceId);
    if (!targetCard) return this.getSnapshot();

    const activeGen = this.generation;
    if (!this.scopeController || this.scopeController.signal.aborted) {
      this.scopeController = new AbortController();
    }

    // Abort only this specific provider's previous child controller if running
    const prevChild = this.childControllers.get(serviceId);
    if (prevChild) {
      prevChild.abort();
      this.childControllers.delete(serviceId);
    }

    const nextRetry = targetCard.retryCount + 1;
    const startTs = this.now();
    this.patchCard(serviceId, activeGen, {
      status: "LOADING",
      streaming: false,
      translation: "",
      error: null,
      errorKind: null,
      timedOut: false,
      startedAt: startTs,
      ttftMs: null,
      latencyMs: null,
      retryCount: nextRetry,
    });

    await this.runSupervisedChild({
      provider: {
        id: targetCard.serviceId,
        name: targetCard.serviceName,
        isAi: targetCard.isAi,
        modelLabel: targetCard.modelLabel,
      },
      generation: activeGen,
      parentSignal: this.scopeController.signal,
      text: this.sourceText,
      fromLang: this.fromLang,
      toLang: this.toLang,
      retryCount: nextRetry,
    });

    return this.getSnapshot();
  }

  /**
   * Runs a Best-of-N consensus synthesis across all available provider translations,
   * strictly fenced to the current generation so newer translations immediately cancel it.
   */
  public async synthesizeConsensus(params: {
    executor: ComparisonConsensusExecutor;
    sourceText: string;
    sourceLangName: string;
    targetLangName: string;
    candidates: ConsensusCandidate[];
  }): Promise<ComparisonConsensusState> {
    const validCandidates = params.candidates.filter((c) => c.text.trim().length > 0);
    const activeGen = this.generation;

    if (this.consensusController) {
      this.consensusController.abort();
      this.consensusController = null;
    }

    if (!params.sourceText.trim() || validCandidates.length < 2) {
      this.consensus = createIdleConsensus(activeGen);
      this.emit();
      return this.getSnapshot().consensus;
    }

    const controller = new AbortController();
    this.consensusController = controller;
    const startedAt = this.now();
    let timedOut = false;
    let settled = false;

    this.consensus = {
      generation: activeGen,
      status: "LOADING",
      streaming: false,
      text: "",
      engineLabel: "",
      isAi: false,
      method: null,
      candidateCount: validCandidates.length,
      contributors: [],
      agreementPercent: null,
      latencyMs: null,
      error: null,
    };
    this.emit();

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort();
        const sec = Math.round(this.timeoutMs / 1000);
        reject(
          new Error(
            translateNow(
              "ui_translate.comparison_timeout",
              { seconds: sec },
              `Request timed out (${sec}s)`
            )
          )
        );
      }, this.timeoutMs);
    });

    const handleProgress = (progress: ComparisonStreamProgress) => {
      if (settled || activeGen !== this.generation || controller.signal.aborted) {
        return;
      }
      this.consensus = {
        ...this.consensus,
        generation: activeGen,
        status: "LOADING",
        streaming: true,
        text: progress.text,
      };
      this.emit();
    };

    try {
      const execPromise = Promise.resolve().then(() =>
        params.executor(
          {
            sourceText: params.sourceText,
            sourceLangName: params.sourceLangName,
            targetLangName: params.targetLangName,
            candidates: validCandidates,
            generation: activeGen,
          },
          controller.signal,
          handleProgress
        )
      );
      execPromise.catch(() => {});

      const response = await Promise.race([execPromise, timeoutPromise]);
      if (settled || activeGen !== this.generation || controller.signal.aborted) {
        return this.getSnapshot().consensus;
      }
      settled = true;

      const cleanText = response.text.trim();
      const latencyMs = Math.max(1, Math.round(this.now() - startedAt));
      if (!cleanText) {
        this.consensus = {
          ...this.consensus,
          generation: activeGen,
          status: "FAILURE",
          streaming: false,
          text: "",
          latencyMs,
          error: translateNow(
            "ui_translate.comparison_empty_response",
            undefined,
            "The provider returned an empty response."
          ),
        };
        this.emit();
        return this.getSnapshot().consensus;
      }

      this.consensus = {
        generation: activeGen,
        status: "SUCCESS",
        streaming: false,
        text: cleanText,
        engineLabel: response.engineLabel,
        isAi: response.isAi,
        method: response.method,
        candidateCount: validCandidates.length,
        contributors: [...response.contributors],
        agreementPercent: response.agreementPercent,
        latencyMs,
        error: null,
      };
      this.emit();
    } catch (err) {
      if (settled || activeGen !== this.generation) {
        return this.getSnapshot().consensus;
      }
      if (!timedOut && controller.signal.aborted) {
        return this.getSnapshot().consensus;
      }
      settled = true;
      const latencyMs = Math.max(1, Math.round(this.now() - startedAt));
      const message = err instanceof Error ? err.message : String(err);
      this.consensus = {
        ...this.consensus,
        generation: activeGen,
        status: "FAILURE",
        streaming: false,
        latencyMs,
        error: message || "Consensus synthesis failed.",
      };
      this.emit();
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
      if (this.consensusController === controller) {
        this.consensusController = null;
      }
    }

    return this.getSnapshot().consensus;
  }

  public clearConsensus(): void {
    if (this.consensusController) {
      this.consensusController.abort();
      this.consensusController = null;
    }
    this.consensus = createIdleConsensus(this.generation);
    this.dismissBackTranslation("consensus");
    this.emit();
  }

  /**
   * Translates a specific card, consensus result, or primary output back to the
   * original source language in isolation, computing lexical/semantic fidelity drift.
   */
  public async runBackTranslation(
    params: RunBackTranslationParams
  ): Promise<ComparisonBackTranslationState> {
    const activeGen = this.generation;
    const cleanTranslated = params.translatedText.trim();
    const prevCtrl = this.backTranslationControllers.get(params.targetKey);
    if (prevCtrl) {
      prevCtrl.abort();
      this.backTranslationControllers.delete(params.targetKey);
    }

    if (!cleanTranslated) {
      this.backTranslations.delete(params.targetKey);
      this.emit();
      return {
        targetKey: params.targetKey,
        serviceId: params.serviceId,
        serviceName: params.serviceName,
        generation: activeGen,
        status: "IDLE",
        streaming: false,
        translatedInput: "",
        backTranslation: "",
        backTargetLang: params.toLang,
        latencyMs: null,
        error: null,
        fidelity: null,
      };
    }

    const controller = new AbortController();
    this.backTranslationControllers.set(params.targetKey, controller);
    const startedAt = this.now();
    let timedOut = false;
    let settled = false;

    const initialState: ComparisonBackTranslationState = {
      targetKey: params.targetKey,
      serviceId: params.serviceId,
      serviceName: params.serviceName,
      generation: activeGen,
      status: "LOADING",
      streaming: false,
      translatedInput: cleanTranslated,
      backTranslation: "",
      backTargetLang: params.toLang,
      latencyMs: null,
      error: null,
      fidelity: null,
    };
    this.backTranslations.set(params.targetKey, initialState);
    this.emit();

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort();
        const sec = Math.round(this.timeoutMs / 1000);
        reject(
          new Error(
            translateNow(
              "ui_translate.comparison_timeout",
              { seconds: sec },
              `Request timed out (${sec}s)`
            )
          )
        );
      }, this.timeoutMs);
    });

    const handleProgress = (progress: ComparisonStreamProgress) => {
      if (settled || activeGen !== this.generation || controller.signal.aborted) {
        return;
      }
      const cur = this.backTranslations.get(params.targetKey);
      if (!cur) return;
      this.backTranslations.set(params.targetKey, {
        ...cur,
        streaming: true,
        backTranslation: progress.text,
      });
      this.emit();
    };

    try {
      const execPromise = Promise.resolve().then(() =>
        this.executor(
          {
            serviceId: params.serviceId,
            text: cleanTranslated,
            fromLang: params.fromLang,
            toLang: params.toLang,
            generation: activeGen,
          },
          controller.signal,
          handleProgress
        )
      );
      execPromise.catch(() => {});

      const response = await Promise.race([execPromise, timeoutPromise]);
      if (settled || activeGen !== this.generation || controller.signal.aborted) {
        return this.backTranslations.get(params.targetKey) ?? initialState;
      }
      settled = true;

      const latencyMs = Math.max(1, Math.round(this.now() - startedAt));
      const cleanBack = (response.translation ?? "").trim();

      if ((response.error && !cleanBack) || !cleanBack) {
        const errMsg =
          response.error ||
          translateNow(
            "ui_translate.comparison_empty_response",
            undefined,
            "The provider returned an empty response."
          );
        const failState: ComparisonBackTranslationState = {
          ...initialState,
          status: "FAILURE",
          streaming: false,
          latencyMs,
          error: errMsg,
        };
        this.backTranslations.set(params.targetKey, failState);
        this.emit();
        return failState;
      }

      const fidelity = computeBackTranslationFidelity(params.originalSourceText, cleanBack);
      const doneState: ComparisonBackTranslationState = {
        ...initialState,
        status: "SUCCESS",
        streaming: false,
        backTranslation: cleanBack,
        latencyMs,
        error: null,
        fidelity,
      };
      this.backTranslations.set(params.targetKey, doneState);
      this.emit();
      return doneState;
    } catch (err) {
      if (settled || activeGen !== this.generation) {
        return this.backTranslations.get(params.targetKey) ?? initialState;
      }
      if (!timedOut && controller.signal.aborted) {
        return this.backTranslations.get(params.targetKey) ?? initialState;
      }
      settled = true;
      const latencyMs = Math.max(1, Math.round(this.now() - startedAt));
      const message = err instanceof Error ? err.message : String(err);
      const failState: ComparisonBackTranslationState = {
        ...initialState,
        status: "FAILURE",
        streaming: false,
        latencyMs,
        error: message || "Back-translation failed.",
      };
      this.backTranslations.set(params.targetKey, failState);
      this.emit();
      return failState;
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
      if (this.backTranslationControllers.get(params.targetKey) === controller) {
        this.backTranslationControllers.delete(params.targetKey);
      }
    }
  }

  public dismissBackTranslation(targetKey: string): void {
    const ctrl = this.backTranslationControllers.get(targetKey);
    if (ctrl) {
      ctrl.abort();
      this.backTranslationControllers.delete(targetKey);
    }
    if (this.backTranslations.delete(targetKey)) {
      this.emit();
    }
  }

  public dispose(): void {
    this.generation++;
    this.abortCurrentScope();
    this.listeners.clear();
  }

  private patchCard(
    serviceId: number,
    expectedGeneration: number,
    patch: Partial<ComparisonCardState>
  ): boolean {
    // Generation fence: late updates from stale requests are unconditionally dropped.
    if (expectedGeneration !== this.generation) {
      return false;
    }
    const idx = this.cards.findIndex((c) => c.serviceId === serviceId);
    if (idx < 0) return false;
    this.cards[idx] = { ...this.cards[idx], ...patch, generation: expectedGeneration };
    this.emit();
    return true;
  }

  private async runSupervisedChild(args: {
    provider: ComparisonProviderDescriptor;
    generation: number;
    parentSignal: AbortSignal;
    text: string;
    fromLang: number;
    toLang: number;
    retryCount: number;
  }): Promise<void> {
    const { provider, generation, parentSignal, text, fromLang, toLang, retryCount } = args;
    const childController = new AbortController();
    this.childControllers.set(provider.id, childController);

    const startedAt = this.now();
    const maxWallClockMs = Math.max(this.timeoutMs * 4, 120_000);
    let firstTokenMs: number | null = null;
    let timedOut = false;
    let settled = false;

    const onParentAbort = () => {
      childController.abort();
    };
    if (parentSignal.aborted) {
      childController.abort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    let rejectTimeout: ((err: Error) => void) | null = null;

    const armIdleTimeout = () => {
      if (settled || timedOut || childController.signal.aborted) return;
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      const elapsed = Math.max(0, this.now() - startedAt);
      const remainingCap = Math.max(10, maxWallClockMs - elapsed);
      const nextDelay = Math.min(this.timeoutMs, remainingCap);
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        childController.abort();
        const sec = Math.round(this.timeoutMs / 1000);
        rejectTimeout?.(
          new Error(
            translateNow(
              "ui_translate.comparison_timeout",
              { seconds: sec },
              `Request timed out (${sec}s)`
            )
          )
        );
      }, nextDelay);
    };

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      rejectTimeout = reject;
      armIdleTimeout();
    });

    const abortPromise = new Promise<never>((_resolve, reject) => {
      const onAbort = () => {
        if (!timedOut) {
          reject(new DOMException("Cancelled by newer generation.", "AbortError"));
        }
      };
      if (childController.signal.aborted) {
        onAbort();
      } else {
        childController.signal.addEventListener("abort", onAbort, { once: true });
      }
    });

    const handleProgress = (progress: ComparisonStreamProgress) => {
      if (settled || generation !== this.generation || childController.signal.aborted) {
        return;
      }
      if (firstTokenMs === null) {
        firstTokenMs =
          progress.ttftMs !== null && Number.isFinite(progress.ttftMs)
            ? Math.max(1, Math.round(progress.ttftMs))
            : Math.max(1, Math.round(this.now() - startedAt));
      }
      // Refresh per-chunk idle timeout while tokens are actively flowing
      armIdleTimeout();
      this.patchCard(provider.id, generation, {
        translation: progress.text,
        streaming: true,
        ttftMs: firstTokenMs,
      });
    };

    try {
      const execPromise = Promise.resolve().then(() =>
        this.executor(
          {
            serviceId: provider.id,
            text,
            fromLang,
            toLang,
            generation,
          },
          childController.signal,
          handleProgress
        )
      );

      // Attach a no-op rejection handler on execPromise in case timeout/abort wins the race
      execPromise.catch(() => {});

      const response = await Promise.race([execPromise, timeoutPromise, abortPromise]);
      if (settled || generation !== this.generation || childController.signal.aborted) {
        return;
      }
      settled = true;

      const latencyMs = Math.max(1, Math.round(this.now() - startedAt));
      const cleanTranslation = (response.translation ?? "").trim();

      if (response.error && !cleanTranslation) {
        this.patchCard(provider.id, generation, {
          status: "FAILURE",
          streaming: false,
          translation: "",
          error: response.error,
          errorKind: classifyError(response.error, false),
          ttftMs: firstTokenMs,
          latencyMs,
          timedOut: false,
          retryCount,
        });
        return;
      }

      if (!cleanTranslation) {
        this.patchCard(provider.id, generation, {
          status: "FAILURE",
          streaming: false,
          translation: "",
          error: translateNow(
            "ui_translate.comparison_empty_response",
            undefined,
            "The provider returned an empty response."
          ),
          errorKind: "provider",
          ttftMs: firstTokenMs,
          latencyMs,
          timedOut: false,
          retryCount,
        });
        return;
      }

      this.patchCard(provider.id, generation, {
        status: "SUCCESS",
        streaming: false,
        translation: response.translation,
        detectedSourceLang: response.sourceLanguage ?? 0,
        serviceLink: response.serviceLink ?? "",
        data: response.data ?? "",
        error: null,
        errorKind: null,
        ttftMs: firstTokenMs,
        latencyMs,
        timedOut: false,
        retryCount,
      });
    } catch (err) {
      if (settled || generation !== this.generation) {
        return;
      }
      // If aborted due to a newer generation/cancel (not timeout), silently discard
      if (!timedOut && (parentSignal.aborted || childController.signal.aborted)) {
        return;
      }
      settled = true;
      const latencyMs = Math.max(1, Math.round(this.now() - startedAt));
      const rawMsg = err instanceof Error ? err.message : String(err);
      const sec = Math.round(this.timeoutMs / 1000);
      const message = timedOut ? `Tempo limite excedido (${sec}s)` : rawMsg || "Falha ao traduzir.";

      this.patchCard(provider.id, generation, {
        status: "FAILURE",
        streaming: false,
        translation: "",
        error: message,
        errorKind: classifyError(message, timedOut),
        ttftMs: firstTokenMs,
        latencyMs,
        timedOut,
        retryCount,
      });
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
      parentSignal.removeEventListener("abort", onParentAbort);
      if (this.childControllers.get(provider.id) === childController) {
        this.childControllers.delete(provider.id);
      }
    }
  }
}

/* ------------------------------------------- Pure Word-Level Diff Engine */

export interface DiffSpan {
  text: string;
  changed: boolean;
}

/**
 * Computes a fast, allocation-light word-level LCS diff between a baseline
 * (primary engine translation) and a candidate (secondary provider translation)
 * so differences stand out cleanly without HTML injection.
 */
export function computeTranslationDiff(baseline: string, candidate: string): DiffSpan[] {
  const cleanBase = baseline.trim();
  const cleanCand = candidate.trim();
  if (!cleanCand) return [];
  if (!cleanBase || cleanBase.toLowerCase() === cleanCand.toLowerCase()) {
    return [{ text: candidate, changed: false }];
  }

  const baseTokens = cleanBase
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/^[.,;:!?()"'«»[\]]+|[.,;:!?()"'«»[\]]+$/g, ""))
    .filter(Boolean);

  // Split candidate preserving exact whitespace so original formatting is untouched
  const rawParts = candidate.split(/(\s+)/);
  const candWords: { partIdx: number; norm: string }[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    if (!part || /^\s+$/.test(part)) continue;
    const norm = part
      .toLowerCase()
      .replace(/^[.,;:!?()"'«»[\]]+|[.,;:!?()"'«»[\]]+$/g, "");
    candWords.push({ partIdx: i, norm });
  }

  // Cap O(m*n) LCS for extremely long texts (> 260 words) by falling back to token-set check
  const matchedPartIndices = new Set<number>();
  if (baseTokens.length * candWords.length <= 65_000) {
    const m = baseTokens.length;
    const n = candWords.length;
    const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (baseTokens[i] === candWords[j].norm) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (baseTokens[i] === candWords[j].norm) {
        matchedPartIndices.add(candWords[j].partIdx);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i++;
      } else {
        j++;
      }
    }
  } else {
    const baseSet = new Set(baseTokens);
    for (const w of candWords) {
      if (baseSet.has(w.norm)) matchedPartIndices.add(w.partIdx);
    }
  }

  // Coalesce adjacent spans of identical `changed` status for clean DOM rendering
  const spans: DiffSpan[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    if (!part) continue;
    const isSpace = /^\s+$/.test(part);
    const changed = isSpace ? false : !matchedPartIndices.has(i);
    const prev = spans[spans.length - 1];
    if (prev && prev.changed === changed) {
      prev.text += part;
    } else {
      spans.push({ text: part, changed });
    }
  }
  return spans;
}

export function formatLatencyMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
