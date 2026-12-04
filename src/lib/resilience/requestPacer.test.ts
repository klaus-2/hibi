import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RequestPacer, resolvePaceBucketKey } from "./requestPacer";
import { resilientFetch } from "./retryPolicy";

describe("RequestPacer (per-service throttling)", () => {
  it("resolves logical pace buckets from circuit keys and URLs", () => {
    assert.equal(resolvePaceBucketKey("native:1"), "google");
    assert.equal(resolvePaceBucketKey("native:5"), "bing");
    assert.equal(resolvePaceBucketKey("native:10"), "google");
    assert.equal(resolvePaceBucketKey("native:12"), "promt");
    assert.equal(resolvePaceBucketKey("native:14"), "wikipedia");
    assert.equal(resolvePaceBucketKey("native:22"), "reverso");
    assert.equal(resolvePaceBucketKey("native:30"), "papago");
    assert.equal(resolvePaceBucketKey("native:31"), "deepl");
    assert.equal(resolvePaceBucketKey("ocr:google-lens"), "google-lens");
    assert.equal(
      resolvePaceBucketKey(undefined, "https://lensfrontend-pa.googleapis.com/v1/crupload"),
      "google-lens"
    );
    assert.equal(
      resolvePaceBucketKey(undefined, "https://www2.deepl.com/jsonrpc"),
      "deepl"
    );
  });

  it("enforces minIntervalMs spacing and tracks wait telemetry", async () => {
    let clock = 1_000;
    const sleeps: number[] = [];
    const pacer = new RequestPacer({
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      profiles: {
        deepl: { minIntervalMs: 400, maxConcurrent: 2, burstCapacity: 2, refillPerSec: 10 },
      },
    });

    const l1 = await pacer.acquire("deepl");
    assert.equal(l1.waitedMs, 0);
    l1.release();

    const l2 = await pacer.acquire("deepl");
    assert.equal(l2.waitedMs, 400);
    l2.release();

    assert.deepEqual(sleeps, [400]);
    const snap = pacer.getSnapshot("deepl");
    assert.ok(snap);
    assert.equal(snap.totalRequests, 2);
    assert.equal(snap.totalThrottled, 1);
    assert.equal(snap.totalWaitMs, 400);
    assert.equal(snap.inFlight, 0);
  });

  it("enforces maxConcurrent FIFO queue and isolates unrelated services", async () => {
    let clock = 5_000;
    const pacer = new RequestPacer({
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      profiles: {
        deepl: { minIntervalMs: 0, maxConcurrent: 1, burstCapacity: 5, refillPerSec: 20 },
        bing: { minIntervalMs: 0, maxConcurrent: 2, burstCapacity: 5, refillPerSec: 20 },
      },
    });

    const first = await pacer.acquire("deepl");
    let secondResolved = false;
    const secondPromise = pacer.acquire("deepl").then((lease) => {
      secondResolved = true;
      return lease;
    });

    // Unrelated service ("bing") acquires immediately while "deepl" is saturated
    const bingLease = await pacer.acquire("bing");
    assert.equal(bingLease.waitedMs, 0);
    bingLease.release();

    await Promise.resolve();
    assert.equal(secondResolved, false);
    assert.equal(pacer.getSnapshot("deepl")?.queued, 1);

    first.release();
    const second = await secondPromise;
    assert.equal(secondResolved, true);
    second.release();
    assert.equal(pacer.getSnapshot("deepl")?.inFlight, 0);
  });

  it("applies dynamic Retry-After penalties via resilientFetch integration", async () => {
    let clock = 10_000;
    const sleeps: number[] = [];
    const pacer = new RequestPacer({
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      profiles: {
        deepl: { minIntervalMs: 100, maxConcurrent: 2, burstCapacity: 3, refillPerSec: 10 },
      },
    });

    let call = 0;
    const fetchImpl: typeof fetch = async () => {
      call += 1;
      if (call === 1) {
        return new Response("rate limited", {
          status: 429,
          headers: { "Retry-After": "2" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const result = await resilientFetch(
      "https://www2.deepl.com/jsonrpc",
      { method: "POST", body: "{}" },
      {
        fetchImpl,
        pacer,
        pacerKey: "deepl",
        now: () => clock,
        random: () => 0,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
        policy: { maxRetries: 2, circuitBreakerEnabled: false },
      }
    );

    assert.equal(result.response.status, 200);
    assert.equal(result.attempts, 2);
    assert.equal(result.retryAfterHonored, true);
    assert.ok(sleeps.some((ms) => ms >= 2000));
  });

  it("aborts cleanly when AbortSignal fires while queued", async () => {
    const pacer = new RequestPacer({
      profiles: {
        google: { minIntervalMs: 0, maxConcurrent: 1, burstCapacity: 2, refillPerSec: 10 },
      },
    });
    const holder = await pacer.acquire("google");
    const ac = new AbortController();
    const waiting = pacer.acquire("google", { signal: ac.signal });
    ac.abort();
    await assert.rejects(waiting, (err: unknown) => err instanceof DOMException && err.name === "AbortError");
    holder.release();
    assert.equal(pacer.getSnapshot("google")?.queued, 0);
  });
});
