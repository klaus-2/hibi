import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ComparisonSupervisor,
  DEFAULT_COMPARISON_TIMEOUT_MS,
  computeTranslationDiff,
  formatLatencyMs,
  type ComparisonProviderDescriptor,
} from "@/lib/comparisonSupervisor";

const PROVIDERS: ComparisonProviderDescriptor[] = [
  { id: 5, name: "Microsoft", isAi: false },
  { id: 30, name: "Papago", isAi: false },
  { id: 28, name: "DeepL", isAi: false },
  { id: 10001, name: "Claude Sonnet", isAi: true, modelLabel: "claude-sonnet-4" },
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("comparisonSupervisor — parallel fan-out & supervisorScope isolation", () => {
  it("translates 1 text simultaneously across N secondary providers with LOADING -> SUCCESS transitions", async () => {
    let activeConcurrent = 0;
    let peakConcurrent = 0;
    const seenLoadingSnapshots: number[] = [];

    const supervisor = new ComparisonSupervisor({
      timeoutMs: DEFAULT_COMPARISON_TIMEOUT_MS,
      executor: async (req) => {
        activeConcurrent++;
        peakConcurrent = Math.max(peakConcurrent, activeConcurrent);
        await delay(25);
        activeConcurrent--;
        return {
          translation: `[${req.serviceId}] ${req.text}`,
          sourceLanguage: 17,
          targetLanguage: req.toLang,
        };
      },
    });

    const unsub = supervisor.subscribe((snap) => {
      if (snap.summary.loading > 0) {
        seenLoadingSnapshots.push(snap.summary.loading);
      }
    });

    const finalSnap = await supervisor.dispatch({
      text: "Hello parallel world",
      fromLang: 17,
      toLang: 44,
      providers: PROVIDERS,
    });
    unsub();

    assert.equal(peakConcurrent, 4, "all 4 secondary providers should run simultaneously");
    assert.ok(seenLoadingSnapshots.includes(4), "should emit initial LOADING state for all 4 cards");
    assert.equal(finalSnap.generation, 1);
    assert.equal(finalSnap.running, false);
    assert.equal(finalSnap.summary.success, 4);
    assert.equal(finalSnap.summary.failure, 0);
    for (const card of finalSnap.cards) {
      assert.equal(card.status, "SUCCESS");
      assert.equal(card.translation, `[${card.serviceId}] Hello parallel world`);
      assert.ok(card.latencyMs !== null && card.latencyMs >= 1);
    }
    assert.ok(finalSnap.summary.fastestServiceId !== null);
  });

  it("isolates provider failures via supervisorScope so siblings complete unaffected", async () => {
    const supervisor = new ComparisonSupervisor({
      timeoutMs: 2000,
      executor: async (req) => {
        if (req.serviceId === 30) {
          throw new Error("HTTP 503 Service Unavailable");
        }
        if (req.serviceId === 28) {
          return { translation: "", error: "Quota exceeded" };
        }
        await delay(20);
        return { translation: `OK-${req.serviceId}` };
      },
    });

    const snap = await supervisor.dispatch({
      text: "Resilience check",
      fromLang: 17,
      toLang: 44,
      providers: PROVIDERS,
    });

    assert.equal(snap.summary.success, 2);
    assert.equal(snap.summary.failure, 2);

    const ms = snap.cards.find((c) => c.serviceId === 5);
    const papago = snap.cards.find((c) => c.serviceId === 30);
    const deepl = snap.cards.find((c) => c.serviceId === 28);
    const ai = snap.cards.find((c) => c.serviceId === 10001);

    assert.equal(ms?.status, "SUCCESS");
    assert.equal(ms?.translation, "OK-5");
    assert.equal(ai?.status, "SUCCESS");
    assert.equal(ai?.translation, "OK-10001");

    assert.equal(papago?.status, "FAILURE");
    assert.match(papago?.error ?? "", /503/);
    assert.equal(deepl?.status, "FAILURE");
    assert.match(deepl?.error ?? "", /Quota/);
  });

  it("enforces per-provider timeout, aborts stalled child signal, and leaves fast siblings intact", async () => {
    let stalledSignalAborted = false;

    const supervisor = new ComparisonSupervisor({
      timeoutMs: 300,
      executor: async (req, signal) => {
        if (req.serviceId === 30) {
          signal.addEventListener("abort", () => {
            stalledSignalAborted = true;
          });
          await delay(1200); // stalls well past timeout
          return { translation: "SHOULD_NEVER_LAND" };
        }
        await delay(5);
        return { translation: `FAST-${req.serviceId}` };
      },
    });

    const snap = await supervisor.dispatch({
      text: "Timeout test",
      fromLang: 17,
      toLang: 44,
      providers: PROVIDERS.slice(0, 3),
    });

    const papago = snap.cards.find((c) => c.serviceId === 30);
    const ms = snap.cards.find((c) => c.serviceId === 5);
    const deepl = snap.cards.find((c) => c.serviceId === 28);

    assert.equal(stalledSignalAborted, true);
    assert.equal(papago?.status, "FAILURE");
    assert.equal(papago?.timedOut, true);
    assert.equal(papago?.errorKind, "timeout");
    assert.equal(ms?.status, "SUCCESS");
    assert.equal(deepl?.status, "SUCCESS");
  });

  it("strictly invalidates stale generations so a late response NEVER overwrites a newer request", async () => {
    const abortedSignals: number[] = [];

    const supervisor = new ComparisonSupervisor({
      timeoutMs: 2000,
      executor: async (req, signal) => {
        signal.addEventListener("abort", () => {
          abortedSignals.push(req.generation);
        });
        if (req.generation === 1) {
          // Very slow generation 1 — resolves long AFTER generation 2 completes!
          await delay(130);
          return { translation: `STALE_GEN1_${req.serviceId}` };
        }
        await delay(15);
        return { translation: `FRESH_GEN2_${req.serviceId}` };
      },
    });

    // Fire generation 1 (slow) without awaiting
    const gen1Promise = supervisor.dispatch({
      text: "First query",
      fromLang: 17,
      toLang: 44,
      providers: PROVIDERS.slice(0, 2),
    });

    await delay(20);

    // Fire generation 2 (fast) — must abort gen 1 and fence its late resolution
    const gen2Snap = await supervisor.dispatch({
      text: "Second query",
      fromLang: 17,
      toLang: 44,
      providers: PROVIDERS.slice(0, 2),
    });

    // Wait for gen 1 promise and extra buffer to prove late result cannot overwrite
    await gen1Promise;
    await delay(150);

    const latest = supervisor.getSnapshot();
    assert.equal(gen2Snap.generation, 2);
    assert.equal(latest.generation, 2);
    assert.ok(abortedSignals.includes(1), "generation 1 child signals should be aborted");
    for (const card of latest.cards) {
      assert.equal(card.status, "SUCCESS");
      assert.equal(card.generation, 2);
      assert.equal(card.translation, `FRESH_GEN2_${card.serviceId}`);
    }
  });

  it("retries a single failed card in isolation without re-invoking successful sibling providers", async () => {
    const callCounts = new Map<number, number>();
    let failPapagoOnce = true;

    const supervisor = new ComparisonSupervisor({
      timeoutMs: 1000,
      executor: async (req) => {
        callCounts.set(req.serviceId, (callCounts.get(req.serviceId) ?? 0) + 1);
        if (req.serviceId === 30 && failPapagoOnce) {
          failPapagoOnce = false;
          throw new Error("Temporary glitch");
        }
        return { translation: `RESULT-${req.serviceId}` };
      },
    });

    await supervisor.dispatch({
      text: "Retry test",
      fromLang: 17,
      toLang: 44,
      providers: PROVIDERS.slice(0, 3),
    });

    assert.equal(supervisor.getSnapshot().cards.find((c) => c.serviceId === 30)?.status, "FAILURE");

    const afterRetry = await supervisor.retryProvider(30);
    const papago = afterRetry.cards.find((c) => c.serviceId === 30);

    assert.equal(papago?.status, "SUCCESS");
    assert.equal(papago?.translation, "RESULT-30");
    assert.equal(papago?.retryCount, 1);
    // Siblings were NEVER re-invoked!
    assert.equal(callCounts.get(5), 1);
    assert.equal(callCounts.get(28), 1);
    assert.equal(callCounts.get(30), 2);
  });

  it("computes word-level translation diffs and formats latencies cleanly", () => {
    const spans = computeTranslationDiff(
      "Bom dia, como vai o tradutor hoje?",
      "Bom dia, como está o motor hoje?"
    );
    const changedWords = spans
      .filter((s) => s.changed)
      .map((s) => s.text.trim())
      .filter(Boolean);
    assert.deepEqual(changedWords, ["está", "motor"]);

    assert.equal(formatLatencyMs(245), "245 ms");
    assert.equal(formatLatencyMs(1420), "1.4s");
    assert.equal(DEFAULT_COMPARISON_TIMEOUT_MS, 30_000);
  });
});
