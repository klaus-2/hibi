import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RequestCoalescer,
  buildTranslationCoalesceKey,
} from "./requestCoalescer";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolveFn: ((value: T) => void) | null = null;
  let rejectFn: ((err: unknown) => void) | null = null;
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return {
    promise,
    resolve: (value: T) => {
      resolveFn?.(value);
    },
    reject: (err: unknown) => {
      rejectFn?.(err);
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("RequestCoalescer — Singleflight In-Flight Translation Deduplication", () => {
  it("canonicalizes keys consistently while isolating different languages, glossaries, context windows, and bypass runs", () => {
    const k1 = buildTranslationCoalesceKey({
      serviceId: 1,
      fromLang: 17,
      toLang: 44,
      text: "  Hello\r\nworld  ",
    });
    const k2 = buildTranslationCoalesceKey({
      serviceId: 1,
      fromLang: 17,
      toLang: 44,
      text: "Hello\nworld",
    });
    assert.equal(k1, k2);

    const kDifferentService = buildTranslationCoalesceKey({
      serviceId: 2,
      fromLang: 17,
      toLang: 44,
      text: "Hello\nworld",
    });
    const kWithGlossary = buildTranslationCoalesceKey({
      serviceId: 1,
      fromLang: 17,
      toLang: 44,
      text: "Hello\nworld",
      glossaryFingerprint: "gl-abc",
    });
    const kWithContext = buildTranslationCoalesceKey({
      serviceId: 1,
      fromLang: 17,
      toLang: 44,
      text: "Hello\nworld",
      contextWindow: [{ source: "Prev", target: "Anterior" }],
    });
    const kBypass = buildTranslationCoalesceKey({
      serviceId: 1,
      fromLang: 17,
      toLang: 44,
      text: "Hello\nworld",
      bypassCache: true,
    });

    const unique = new Set([k1, kDifferentService, kWithGlossary, kWithContext, kBypass]);
    assert.equal(unique.size, 5);
  });

  it("coalesces concurrent identical requests into 1 upstream call and isolates returned objects", async () => {
    const coalescer = new RequestCoalescer<{ translation: string }>({
      cloneResult: (r) => ({ ...r }),
    });
    const deferred = createDeferred<{ translation: string }>();
    let upstreamCalls = 0;

    const key = buildTranslationCoalesceKey({
      serviceId: 1,
      fromLang: 17,
      toLang: 44,
      text: "Good morning",
    });

    const p1 = coalescer.run(key, () => {
      upstreamCalls += 1;
      return deferred.promise;
    });
    const p2 = coalescer.run(key, () => {
      upstreamCalls += 1;
      return deferred.promise;
    });
    const p3 = coalescer.run(key, () => {
      upstreamCalls += 1;
      return deferred.promise;
    });

    assert.equal(coalescer.size, 1);
    deferred.resolve({ translation: "Bom dia" });

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(upstreamCalls, 1);
    assert.equal(r1.translation, "Bom dia");
    assert.equal(r2.translation, "Bom dia");
    assert.equal(r3.translation, "Bom dia");
    assert.notEqual(r1, r2); // Cloned so mutations cannot cross-contaminate
    assert.equal(coalescer.size, 0);

    const stats = coalescer.getStats();
    assert.equal(stats.totalRequests, 3);
    assert.equal(stats.coalescedHits, 2);
  });

  it("isolates per-caller AbortSignal so aborting one waiter never cancels sibling waiters", async () => {
    const coalescer = new RequestCoalescer<string>({ abortGraceMs: 0 });
    const deferred = createDeferred<string>();
    let upstreamAborted = false;

    const ctrlA = new AbortController();
    const ctrlB = new AbortController();

    const pA = coalescer.run(
      "k-shared",
      ({ signal }) => {
        signal.addEventListener("abort", () => {
          upstreamAborted = true;
        });
        return deferred.promise;
      },
      { signal: ctrlA.signal }
    );
    const pB = coalescer.run("k-shared", () => deferred.promise, {
      signal: ctrlB.signal,
    });

    ctrlA.abort();
    await assert.rejects(pA, (err: unknown) => err instanceof DOMException && err.name === "AbortError");
    assert.equal(upstreamAborted, false);
    assert.equal(coalescer.has("k-shared"), true);

    deferred.resolve("Shared success");
    assert.equal(await pB, "Shared success");
    assert.equal(upstreamAborted, false);
    assert.equal(coalescer.size, 0);
  });

  it("aborts upstream when all waiters cancel and no rapid re-trigger arrives", async () => {
    const coalescer = new RequestCoalescer<string>({ abortGraceMs: 0 });
    let upstreamAborted = false;

    const ctrl = new AbortController();
    const p = coalescer.run(
      "k-cancel",
      ({ signal }) =>
        new Promise<string>((_res, rej) => {
          signal.addEventListener("abort", () => {
            upstreamAborted = true;
            rej(new DOMException("aborted", "AbortError"));
          });
        }),
      { signal: ctrl.signal }
    );

    ctrl.abort();
    await assert.rejects(p, (err: unknown) => err instanceof DOMException && err.name === "AbortError");
    assert.equal(upstreamAborted, true);
    assert.equal(coalescer.size, 0);
  });

  it("reclaims an in-flight request across rapid abort-then-redispatch within abortGraceMs", async () => {
    const coalescer = new RequestCoalescer<string>({ abortGraceMs: 40 });
    const deferred = createDeferred<string>();
    let upstreamCalls = 0;
    let upstreamAborted = false;

    const ctrl1 = new AbortController();
    const p1 = coalescer.run(
      "k-rapid",
      ({ signal }) => {
        upstreamCalls += 1;
        signal.addEventListener("abort", () => {
          upstreamAborted = true;
        });
        return deferred.promise;
      },
      { signal: ctrl1.signal }
    );

    // Simulate PopupWindow / TranslateView aborting previous controller then firing same text immediately
    ctrl1.abort();
    await assert.rejects(p1, (err: unknown) => err instanceof DOMException && err.name === "AbortError");

    const ctrl2 = new AbortController();
    const p2 = coalescer.run(
      "k-rapid",
      () => {
        upstreamCalls += 1;
        return Promise.resolve("should-not-run");
      },
      { signal: ctrl2.signal }
    );

    await sleep(60); // Past grace window — must NOT abort because waiter #2 reclaimed it!
    assert.equal(upstreamAborted, false);
    assert.equal(upstreamCalls, 1);

    deferred.resolve("Reclaimed translation");
    assert.equal(await p2, "Reclaimed translation");
    assert.equal(coalescer.getStats().reclaimedAfterAbort, 1);
  });

  it("fans out live streaming progress and catches up late-joining callers", async () => {
    const coalescer = new RequestCoalescer<string, { text: string; chunk: number }>();
    const deferred = createDeferred<string>();
    const emitter: { emit: ((p: { text: string; chunk: number }) => void) | null } = { emit: null };

    const seenA: string[] = [];
    const seenB: string[] = [];

    const pA = coalescer.run(
      "k-stream",
      ({ emitProgress }) => {
        emitter.emit = emitProgress;
        return deferred.promise;
      },
      { onProgress: (p) => seenA.push(p.text) }
    );

    // Wait a microtask so executor runs and captures emitProgress
    await Promise.resolve();
    emitter.emit?.({ text: "Olá", chunk: 1 });
    emitter.emit?.({ text: "Olá mundo", chunk: 2 });

    // Caller B joins mid-stream -> receives immediate catch-up + subsequent chunks
    const pB = coalescer.run("k-stream", () => deferred.promise, {
      onProgress: (p) => seenB.push(p.text),
    });

    emitter.emit?.({ text: "Olá mundo!", chunk: 3 });
    deferred.resolve("Olá mundo!");

    const [resA, resB] = await Promise.all([pA, pB]);
    assert.equal(resA, "Olá mundo!");
    assert.equal(resB, "Olá mundo!");
    assert.deepEqual(seenA, ["Olá", "Olá mundo", "Olá mundo!"]);
    assert.deepEqual(seenB, ["Olá mundo", "Olá mundo!"]);
  });

  it("evicts failed flights immediately so subsequent retries run fresh", async () => {
    const coalescer = new RequestCoalescer<string>();
    let attempts = 0;

    await assert.rejects(
      coalescer.run("k-retry", async () => {
        attempts += 1;
        throw new Error("Transient 503");
      }),
      /Transient 503/
    );
    assert.equal(coalescer.size, 0);

    const recovered = await coalescer.run("k-retry", async () => {
      attempts += 1;
      return "Recovered";
    });
    assert.equal(recovered, "Recovered");
    assert.equal(attempts, 2);
  });

  it("coalesces mixed non-streaming (PopupWindow) and streaming (TranslateView) callers sharing the same key", async () => {
    const coalescer = new RequestCoalescer<{ translation: string }, { text: string }>({
      abortGraceMs: 30,
      cloneResult: (out) => ({ ...out }),
    });
    const deferred = createDeferred<{ translation: string }>();
    let upstreamCalls = 0;
    const emitter: { emit: ((p: { text: string }) => void) | null } = { emit: null };

    const key = buildTranslationCoalesceKey({
      serviceId: 1,
      fromLang: 17,
      toLang: 44,
      text: "Coalesce across windows",
    });

    const streamChunks: string[] = [];

    // Caller 1: streaming TranslateView
    const pStream = coalescer.run(
      key,
      ({ emitProgress }) => {
        upstreamCalls += 1;
        emitter.emit = emitProgress;
        return deferred.promise;
      },
      { onProgress: (p) => streamChunks.push(p.text) }
    );

    // Caller 2: non-streaming invoke('translate_text') for identical key
    const pDirect = coalescer.run(key, () => {
      upstreamCalls += 1;
      return Promise.resolve({ translation: "should-not-run" });
    });

    emitter.emit?.({ text: "Coalescer" });
    emitter.emit?.({ text: "Coalescer entre janelas" });
    deferred.resolve({ translation: "Coalescer entre janelas" });

    const [resStream, resDirect] = await Promise.all([pStream, pDirect]);
    assert.equal(upstreamCalls, 1);
    assert.equal(resStream.translation, "Coalescer entre janelas");
    assert.equal(resDirect.translation, "Coalescer entre janelas");
    assert.notEqual(resStream, resDirect);
    assert.deepEqual(streamChunks, ["Coalescer", "Coalescer entre janelas"]);
    assert.equal(coalescer.getStats().coalescedHits, 1);
  });
});
