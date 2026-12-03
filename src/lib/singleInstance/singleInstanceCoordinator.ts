import {
  MAX_RECENT_ACTIVATIONS,
  parseSecondInstanceArgs,
  parseWebLaunchSearch,
  pushRecentActivation,
  type SingleInstanceEventPayload,
  type SingleInstanceRole,
  type SingleInstanceSource,
  type SingleInstanceStatus,
} from "@/lib/singleInstance/singleInstanceEngine";

const LOCK_NAME = "hibi.single-instance.primary.v1";
const CHANNEL_NAME = "hibi.single-instance.v1";
const STORAGE_FALLBACK_KEY = "hibi.single-instance.msg.v1";

type ChannelMessage =
  | {
      type: "SECOND_INSTANCE_HANDOFF";
      fromId: string;
      args: string[];
      cwd: string;
      timestampMs: number;
    }
  | {
      type: "HANDOFF_ACK";
      primaryId: string;
      targetId: string;
      sequence: number;
    }
  | {
      type: "STEP_DOWN";
      requestedById: string;
    }
  | {
      type: "PING";
      fromId: string;
    };

export interface CoordinatorCallbacks {
  onActivation: (payload: SingleInstanceEventPayload) => void;
  onStatusChange: (status: SingleInstanceStatus, handoffAcked: boolean) => void;
  shouldForwardArgs: () => boolean;
}

function createInstanceId(): string {
  const rand = Math.random().toString(16).slice(2, 8);
  const ts = (Date.now() & 0xffffff).toString(16);
  return `hibi-web-${ts}-${rand}`;
}

function hasWebLocksApi(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.locks !== "undefined" &&
    typeof navigator.locks.request === "function"
  );
}

/**
 * Browser-runtime Single Instance coordinator powered by the Web Locks API (`navigator.locks`)
 * + `BroadcastChannel` (with `localStorage` fallback).
 *
 * Guarantees deterministic primary election, crash-safe automatic failover when the primary tab
 * closes, cross-tab argument/deep-link handoff, and explicit primary takeover.
 */
class BrowserSingleInstanceCoordinator {
  private readonly instanceId: string = createInstanceId();
  private readonly startedAtMs: number = Date.now();
  private role: SingleInstanceRole = "primary";
  private sequence = 0;
  private activationsCount = 0;
  private recentActivations: SingleInstanceEventPayload[] = [];
  private pendingEvents: SingleInstanceEventPayload[] = [];
  private frontendReady = false;
  private handoffAcknowledged = false;
  private started = false;
  private startEpoch = 0;
  private pendingStopTimer: number | null = null;
  private stepDownTimer: number | null = null;
  private channel: BroadcastChannel | null = null;
  private releasePrimaryLock: (() => void) | null = null;
  private waitAbortController: AbortController | null = null;
  private storageListener: ((ev: StorageEvent) => void) | null = null;
  private hashChangeListener: (() => void) | null = null;
  private callbacks: CoordinatorCallbacks | null = null;

  public start(callbacks: CoordinatorCallbacks): void {
    this.callbacks = callbacks;
    if (this.pendingStopTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.pendingStopTimer);
      this.pendingStopTimer = null;
    }
    if (this.started || typeof window === "undefined") {
      this.notifyStatus();
      return;
    }
    this.started = true;
    const epoch = ++this.startEpoch;

    const launchArgs = parseWebLaunchSearch(window.location.search, window.location.hash);
    const launchCwd = window.location.pathname || "/";

    this.setupMessaging();
    void this.electRole(epoch, launchArgs, launchCwd);
  }

  public stop(): void {
    if (!this.started) return;
    if (typeof window === "undefined") {
      this.teardownNow();
      return;
    }
    if (this.pendingStopTimer !== null) {
      window.clearTimeout(this.pendingStopTimer);
    }
    // Defer teardown briefly so React StrictMode's synchronous unmount+remount cancels cleanly
    // without releasing and racing its own Web Lock.
    this.pendingStopTimer = window.setTimeout(() => {
      this.pendingStopTimer = null;
      this.teardownNow();
    }, 50);
  }

  private teardownNow(): void {
    if (!this.started) return;
    this.started = false;
    this.startEpoch += 1;
    if (this.stepDownTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.stepDownTimer);
      this.stepDownTimer = null;
    }
    this.waitAbortController?.abort();
    this.waitAbortController = null;
    this.releasePrimaryLock?.();
    this.releasePrimaryLock = null;
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    if (this.storageListener && typeof window !== "undefined") {
      window.removeEventListener("storage", this.storageListener);
      this.storageListener = null;
    }
    if (this.hashChangeListener && typeof window !== "undefined") {
      window.removeEventListener("hashchange", this.hashChangeListener);
      this.hashChangeListener = null;
    }
  }

  private setupMessaging(): void {
    if (typeof BroadcastChannel !== "undefined") {
      try {
        this.channel = new BroadcastChannel(CHANNEL_NAME);
        this.channel.onmessage = (ev: MessageEvent<unknown>) => {
          this.handleChannelMessage(ev.data);
        };
      } catch {
        this.channel = null;
      }
    }

    this.storageListener = (ev: StorageEvent) => {
      if (ev.key !== STORAGE_FALLBACK_KEY || !ev.newValue) return;
      try {
        const parsed: unknown = JSON.parse(ev.newValue);
        this.handleChannelMessage(parsed);
      } catch {
        // Ignore malformed cross-tab messages
      }
    };
    window.addEventListener("storage", this.storageListener);

    this.hashChangeListener = () => {
      const hashArgs = parseWebLaunchSearch("", window.location.hash);
      if (hashArgs.length === 0) return;
      const parsed = parseSecondInstanceArgs(hashArgs);
      if (!parsed.hasActionableIntent) return;
      this.pingPrimary(hashArgs);
    };
    window.addEventListener("hashchange", this.hashChangeListener);
  }

  private postMessage(msg: ChannelMessage): void {
    if (this.channel) {
      try {
        this.channel.postMessage(msg);
        return;
      } catch {
        // Fall through to storage broadcast
      }
    }
    try {
      window.localStorage.setItem(
        STORAGE_FALLBACK_KEY,
        JSON.stringify({ ...msg, _nonce: Math.random() })
      );
    } catch {
      // Ignore storage restrictions
    }
  }

  private handleChannelMessage(raw: unknown): void {
    if (!raw || typeof raw !== "object" || !("type" in raw)) return;
    const msg = raw as ChannelMessage;

    if (msg.type === "SECOND_INSTANCE_HANDOFF") {
      if (msg.fromId === this.instanceId || this.role !== "primary") return;
      const payload = this.recordAndDeliver(
        msg.args.length > 0 ? msg.args : ["--focus"],
        msg.cwd || "/",
        "browser-broadcast"
      );
      this.postMessage({
        type: "HANDOFF_ACK",
        primaryId: this.instanceId,
        targetId: msg.fromId,
        sequence: payload.sequence,
      });
      return;
    }

    if (msg.type === "HANDOFF_ACK") {
      if (msg.targetId === this.instanceId) {
        this.handoffAcknowledged = true;
        this.notifyStatus();
      }
      return;
    }

    if (msg.type === "STEP_DOWN") {
      if (msg.requestedById !== this.instanceId && this.role === "primary") {
        // Release the primary Web Lock so the requesting secondary tab takes leadership cleanly.
        this.role = "secondary";
        this.handoffAcknowledged = false;
        this.releasePrimaryLock?.();
        this.releasePrimaryLock = null;
        this.notifyStatus();
        const epoch = this.startEpoch;
        if (this.stepDownTimer !== null) {
          window.clearTimeout(this.stepDownTimer);
        }
        // Delay re-entering the failover queue briefly so the requesting tab acquires first.
        this.stepDownTimer = window.setTimeout(() => {
          this.stepDownTimer = null;
          if (this.started && epoch === this.startEpoch && this.role === "secondary") {
            void this.waitForPrimaryLockFailover(epoch);
          }
        }, 120);
      }
    }
  }

  private async electRole(
    epoch: number,
    launchArgs: string[],
    launchCwd: string
  ): Promise<void> {
    if (!hasWebLocksApi()) {
      if (!this.started || epoch !== this.startEpoch) return;
      this.role = "primary";
      this.handleColdStartArgs(launchArgs, launchCwd);
      this.notifyStatus();
      return;
    }

    let acquiredImmediately = false;
    await navigator.locks.request(LOCK_NAME, { mode: "exclusive", ifAvailable: true }, (lock) => {
      if (!lock || !this.started || epoch !== this.startEpoch) {
        return;
      }
      acquiredImmediately = true;
      this.role = "primary";
      this.handoffAcknowledged = false;
      this.handleColdStartArgs(launchArgs, launchCwd);
      this.notifyStatus();
      return new Promise<void>((resolve) => {
        this.releasePrimaryLock = resolve;
      });
    });

    if (!this.started || epoch !== this.startEpoch) return;

    if (!acquiredImmediately) {
      this.role = "secondary";
      this.handoffAcknowledged = false;
      this.notifyStatus();

      // Forward this tab's intent immediately to the active primary tab.
      this.postMessage({
        type: "SECOND_INSTANCE_HANDOFF",
        fromId: this.instanceId,
        args: launchArgs.length > 0 ? launchArgs : ["--focus"],
        cwd: launchCwd,
        timestampMs: Date.now(),
      });

      // Automatically promote this tab if the primary tab closes or steps down.
      void this.waitForPrimaryLockFailover(epoch);
    }
  }

  private async waitForPrimaryLockFailover(epoch: number): Promise<void> {
    if (!hasWebLocksApi() || !this.started || epoch !== this.startEpoch) return;
    this.waitAbortController?.abort();
    const controller = new AbortController();
    this.waitAbortController = controller;

    try {
      await navigator.locks.request(
        LOCK_NAME,
        { mode: "exclusive", signal: controller.signal },
        () => {
          if (!this.started || epoch !== this.startEpoch) return;
          this.role = "primary";
          this.handoffAcknowledged = false;
          this.notifyStatus();
          return new Promise<void>((resolve) => {
            this.releasePrimaryLock = resolve;
          });
        }
      );
    } catch {
      // Aborted intentionally during stop() or explicit takeover
    }
  }

  private handleColdStartArgs(launchArgs: string[], launchCwd: string): void {
    if (launchArgs.length === 0) return;
    const shouldForward = this.callbacks?.shouldForwardArgs() ?? true;
    if (!shouldForward) return;
    const parsed = parseSecondInstanceArgs(launchArgs);
    if (!parsed.hasActionableIntent) return;
    this.recordAndDeliver(launchArgs, launchCwd, "cold-start");
  }

  public async claimPrimaryRole(): Promise<void> {
    if (this.role === "primary") return;
    this.postMessage({ type: "STEP_DOWN", requestedById: this.instanceId });
    if (!hasWebLocksApi()) {
      this.role = "primary";
      this.handoffAcknowledged = false;
      this.notifyStatus();
    }
    // Wait briefly for the Web Lock failover queue to promote this tab
  }

  public pingPrimary(args: string[] = ["--focus"]): void {
    if (this.role === "primary") {
      this.dispatchArgs(args, window.location.pathname || "/", "ipc-dispatch");
      return;
    }
    this.postMessage({
      type: "SECOND_INSTANCE_HANDOFF",
      fromId: this.instanceId,
      args,
      cwd: typeof window !== "undefined" ? window.location.pathname || "/" : "/",
      timestampMs: Date.now(),
    });
  }

  public dispatchArgs(
    args: string[],
    cwd = "/",
    source: SingleInstanceSource = "ipc-dispatch"
  ): SingleInstanceEventPayload {
    return this.recordAndDeliver(args, cwd, source);
  }

  private recordAndDeliver(
    args: string[],
    cwd: string,
    source: SingleInstanceSource
  ): SingleInstanceEventPayload {
    const shouldForward = this.callbacks?.shouldForwardArgs() ?? true;
    const rawParsed = parseSecondInstanceArgs(args);
    const parsed = shouldForward
      ? rawParsed
      : {
          intent: { kind: "focus" as const },
          silent: rawParsed.silent,
          protocolUrl: null,
          hasActionableIntent: false,
        };

    this.sequence += 1;
    if (source !== "cold-start") {
      this.activationsCount += 1;
    }

    const payload: SingleInstanceEventPayload = {
      sequence: this.sequence,
      args: args.slice(0, 32),
      cwd,
      timestampMs: Date.now(),
      intent: parsed.intent,
      silent: parsed.silent,
      protocolUrl: parsed.protocolUrl,
      source,
    };

    this.recentActivations = pushRecentActivation(
      this.recentActivations,
      payload,
      MAX_RECENT_ACTIVATIONS
    );

    if (this.frontendReady) {
      this.callbacks?.onActivation(payload);
    } else {
      this.pendingEvents.push(payload);
    }

    this.notifyStatus();
    return payload;
  }

  public consumePending(): SingleInstanceEventPayload[] {
    this.frontendReady = true;
    const drained = this.pendingEvents.splice(0, this.pendingEvents.length);
    this.notifyStatus();
    return drained;
  }

  public clearHistory(): void {
    this.recentActivations = [];
    this.notifyStatus();
  }

  public getStatus(): SingleInstanceStatus {
    const transport = hasWebLocksApi()
      ? typeof BroadcastChannel !== "undefined"
        ? "Web Locks + BroadcastChannel"
        : "Web Locks + Storage"
      : "BroadcastChannel";
    return {
      enabled: true,
      role: this.role,
      runtime: transport,
      instanceId: this.instanceId,
      pid: 0,
      startedAtMs: this.startedAtMs,
      activationsCount: this.activationsCount,
      lastActivation: this.recentActivations[0] ?? null,
      recentActivations: this.recentActivations,
      pendingCount: this.pendingEvents.length,
      supportedSchemes: ["hibi://"],
      supportedFlags: [
        "--translate <texto>",
        "--from <lang>",
        "--to <lang>",
        "--dict <palavra>",
        "--tab <aba>",
        "--settings [0-8]",
        "--ocr",
        "--minimized",
      ],
    };
  }

  private notifyStatus(): void {
    this.callbacks?.onStatusChange(this.getStatus(), this.handoffAcknowledged);
  }
}

export const browserSingleInstanceCoordinator = new BrowserSingleInstanceCoordinator();
