import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  DEFAULT_INTERNET_OPTIONS,
  internetOptionsToResiliencePolicy,
  normalizeInternetOptions,
  normalizeResiliencePolicy,
} from "./resilienceConfig";
import {
  CircuitBreakerRegistry,
  ResilientHttpError,
  RetryMetricsCollector,
  computeBackoffDelay,
  extractRetryAfterMs,
  isRetryableHttpStatus,
  isRetryableNetworkError,
  parseRetryAfterHeader,
  resilientFetch,
} from "./retryPolicy";
import {
  aggregateSystemHealth,
  buildAiHealthProbe,
  evaluateHealthStatus,
  isBlockedProbeHost,
  validateProbeUrl,
} from "./healthCheck";
import { probeAiServiceHealth } from "../aiEngine";
import type { AiServiceConfig } from "@/types/ai";

function makeAiService(overrides: Partial<AiServiceConfig> = {}): AiServiceConfig {
  return {
    id: "svc-test-1",
    numericId: 1001,
    name: "Test AI",
    provider: "openai",
    capability: "translation",
    apiFormat: "openai-chat",
    baseUrl: "http://127.0.0.1:9999/v1",
    apiKey: "sk-test-secret",
    authMode: "bearer",
    model: "gpt-4o-mini",
    enabled: true,
    customHeaders: [],
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
    ...overrides,
  };
}

describe("resilienceConfig normalization", () => {
  it("clamps out-of-range values and falls back to safe defaults", () => {
    const net = normalizeInternetOptions({
      Timeout: 999_999,
      MaxRetries: 42,
      BaseBackoffMs: 5,
      MaxBackoffMs: 500_000,
      JitterStrategy: "invalid" as unknown as "equal",
      MaxRetryAfterMs: 100,
      HealthCheckIntervalSec: 999 as unknown as 120,
    });

    assert.equal(net.Timeout, 120_000);
    assert.equal(net.MaxRetries, 5);
    assert.equal(net.BaseBackoffMs, 100);
    assert.equal(net.MaxBackoffMs, 30_000);
    assert.equal(net.JitterStrategy, DEFAULT_INTERNET_OPTIONS.JitterStrategy);
    assert.equal(net.MaxRetryAfterMs, 1_000);
    assert.equal(net.HealthCheckIntervalSec, 120);
  });

  it("maps InternetOptions to ResiliencePolicyConfig cleanly", () => {
    const policy = internetOptionsToResiliencePolicy({
      Timeout: 20_000,
      MaxRetries: 4,
      BaseBackoffMs: 400,
      MaxBackoffMs: 12_000,
      JitterStrategy: "decorrelated",
      RespectRetryAfter: true,
      MaxRetryAfterMs: 45_000,
      CircuitBreakerEnabled: false,
    });
    assert.equal(policy.timeoutMs, 20_000);
    assert.equal(policy.maxRetries, 4);
    assert.equal(policy.jitterStrategy, "decorrelated");
    assert.equal(policy.circuitBreakerEnabled, false);
  });

  it("ensures maxBackoffMs >= baseBackoffMs", () => {
    const p = normalizeResiliencePolicy({ baseBackoffMs: 5_000, maxBackoffMs: 1_000 });
    assert.equal(p.maxBackoffMs, 5_000);
  });
});

describe("RFC 9110 Retry-After & RateLimit header parsing", () => {
  it("parses delay-seconds (integer and fractional)", () => {
    assert.equal(parseRetryAfterHeader("5"), 5_000);
    assert.equal(parseRetryAfterHeader("0"), 0);
    assert.equal(parseRetryAfterHeader("1.5"), 1_500);
    assert.equal(parseRetryAfterHeader("  12  "), 12_000);
  });

  it("parses HTTP-date in future and past", () => {
    const now = Date.UTC(2026, 10, 30, 12, 0, 0);
    const futureDate = new Date(now + 15_000).toUTCString();
    const pastDate = new Date(now - 5_000).toUTCString();
    assert.equal(parseRetryAfterHeader(futureDate, now), 15_000);
    assert.equal(parseRetryAfterHeader(pastDate, now), 0);
  });

  it("rejects negative, NaN, and garbage values", () => {
    assert.equal(parseRetryAfterHeader("-5"), null);
    assert.equal(parseRetryAfterHeader("not-a-date"), null);
    assert.equal(parseRetryAfterHeader(""), null);
    assert.equal(parseRetryAfterHeader(null), null);
  });

  it("extracts Retry-After and fallback RateLimit headers in priority order", () => {
    const now = Date.UTC(2026, 10, 30, 12, 0, 0);

    const h1 = new Headers({ "Retry-After": "4", "x-ratelimit-reset-after": "9" });
    assert.equal(extractRetryAfterMs(h1, now), 4_000);

    const h2 = new Headers({ "x-ratelimit-reset-after": "2.5" });
    assert.equal(extractRetryAfterMs(h2, now), 2_500);

    const h3 = new Headers({ "retry-after-ms": "1800" });
    assert.equal(extractRetryAfterMs(h3, now), 1_800);

    const epochSec = Math.floor((now + 20_000) / 1000);
    const h4 = new Headers({ "x-ratelimit-reset": String(epochSec) });
    assert.equal(extractRetryAfterMs(h4, now), 20_000);
  });
});

describe("Backoff & Jitter calculations", () => {
  it("classifies retryable HTTP statuses and network errors properly", () => {
    for (const s of [408, 425, 429, 500, 502, 503, 504, 522]) {
      assert.equal(isRetryableHttpStatus(s), true, `Expected ${s} to be retryable`);
    }
    for (const s of [200, 400, 401, 403, 404, 422]) {
      assert.equal(isRetryableHttpStatus(s), false, `Expected ${s} NOT to be retryable`);
    }
    assert.equal(isRetryableNetworkError(new TypeError("fetch failed")), true);
    assert.equal(isRetryableNetworkError(new Error("ECONNRESET")), true);
    assert.equal(isRetryableNetworkError(new Error("Invalid JSON schema")), false);
  });

  it("computes equal, full, and decorrelated jitter within bounds", () => {
    // attempt 1 -> exp = 500; attempt 2 -> exp = 1000
    const equalLow = computeBackoffDelay({
      attempt: 2,
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      strategy: "equal",
      random: () => 0,
    });
    const equalHigh = computeBackoffDelay({
      attempt: 2,
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      strategy: "equal",
      random: () => 1,
    });
    assert.equal(equalLow.delayMs, 500);
    assert.equal(equalHigh.delayMs, 1000);
    assert.equal(equalLow.source, "backoff");

    const fullLow = computeBackoffDelay({
      attempt: 3,
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      strategy: "full",
      random: () => 0,
    });
    const fullHigh = computeBackoffDelay({
      attempt: 3,
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      strategy: "full",
      random: () => 0.999,
    });
    assert.equal(fullLow.delayMs, 0);
    assert.ok(fullHigh.delayMs > 1900 && fullHigh.delayMs <= 2000);

    const decorr = computeBackoffDelay({
      attempt: 2,
      baseDelayMs: 500,
      maxDelayMs: 5_000,
      strategy: "decorrelated",
      prevDelayMs: 800,
      random: () => 0.5,
    });
    assert.ok(decorr.delayMs >= 500 && decorr.delayMs <= 2400);
  });

  it("gives precedence to Retry-After when respectRetryAfter is true", () => {
    const res = computeBackoffDelay({
      attempt: 1,
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      strategy: "equal",
      retryAfterMs: 3_000,
      respectRetryAfter: true,
      random: () => 0.5,
    });
    assert.equal(res.source, "retry-after");
    assert.ok(res.delayMs >= 3_000 && res.delayMs <= 3_150);
  });
});

describe("resilientFetch & CircuitBreaker against real HTTP server", () => {
  const counters = new Map<string, number>();
  const server = http.createServer((req, res) => {
    const urlPath = req.url ?? "/";
    const count = (counters.get(urlPath) ?? 0) + 1;
    counters.set(urlPath, count);

    if (urlPath === "/flaky-503") {
      if (count <= 2) {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("Service Unavailable");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, count }));
      return;
    }

    if (urlPath === "/rate-limit-seconds") {
      if (count === 1) {
        res.writeHead(429, { "Retry-After": "0.1", "Content-Type": "text/plain" });
        res.end("Too Many Requests");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ recovered: true }));
      return;
    }

    if (urlPath === "/rate-limit-huge") {
      res.writeHead(429, { "Retry-After": "600", "Content-Type": "text/plain" });
      res.end("Quota exceeded");
      return;
    }

    if (urlPath === "/bad-request-400") {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("Bad Request");
      return;
    }

    if (urlPath === "/always-502") {
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end("Bad Gateway");
      return;
    }

    if (urlPath === "/cb-recover") {
      if (count <= 2) {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("Down");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ healthy: true }));
      return;
    }

    if (urlPath === "/ollama/api/tags") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ models: [] }));
      return;
    }

    if (urlPath === "/ai-auth-401/models") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid API key" }));
      return;
    }

    if (urlPath === "/ai-429/models") {
      res.writeHead(429, { "Retry-After": "30", "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Rate limited" }));
      return;
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  let baseUrl = "";
  const listening = new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  after(() => {
    server.close();
  });

  it("retries transient 503 responses and succeeds on attempt 3", async () => {
    await listening;
    counters.delete("/flaky-503");
    const metrics = new RetryMetricsCollector();
    const breaker = new CircuitBreakerRegistry();

    const result = await resilientFetch(`${baseUrl}/flaky-503`, undefined, {
      policy: {
        maxRetries: 3,
        baseBackoffMs: 50,
        maxBackoffMs: 200,
        jitterStrategy: "equal",
        timeoutMs: 3_000,
      },
      circuitKey: "test:flaky-503",
      circuitBreaker: breaker,
      metrics,
    });

    assert.equal(result.response.status, 200);
    assert.equal(result.attempts, 3);
    const snap = metrics.getSnapshot();
    assert.equal(snap.totalRequests, 1);
    assert.equal(snap.totalRetryAttempts, 2);
    assert.equal(snap.recoveredAfterRetryCount, 1);
    assert.equal(breaker.getSnapshot("test:flaky-503")?.state, "closed");
  });

  it("honors HTTP 429 Retry-After header and recovers", async () => {
    await listening;
    counters.delete("/rate-limit-seconds");
    const metrics = new RetryMetricsCollector();
    const breaker = new CircuitBreakerRegistry();
    const events: { retryAfterMs: number | null; source: string }[] = [];

    const result = await resilientFetch(`${baseUrl}/rate-limit-seconds`, undefined, {
      policy: {
        maxRetries: 2,
        baseBackoffMs: 50,
        maxBackoffMs: 200,
        respectRetryAfter: true,
        maxRetryAfterMs: 5_000,
      },
      circuitKey: "test:429-ok",
      circuitBreaker: breaker,
      metrics,
      onRetry: (ev) => {
        events.push({ retryAfterMs: ev.retryAfterMs, source: ev.source });
      },
    });

    assert.equal(result.response.status, 200);
    assert.equal(result.attempts, 2);
    assert.equal(result.retryAfterHonored, true);
    assert.equal(events.length, 1);
    assert.equal(events[0].source, "retry-after");
    assert.equal(events[0].retryAfterMs, 100);
    assert.equal(metrics.getSnapshot().retryAfterHonoredCount, 1);
  });

  it("fails fast on non-retryable 400 without retrying", async () => {
    await listening;
    counters.delete("/bad-request-400");
    const result = await resilientFetch(`${baseUrl}/bad-request-400`, undefined, {
      policy: { maxRetries: 3, baseBackoffMs: 50, maxBackoffMs: 200 },
      circuitBreaker: new CircuitBreakerRegistry(),
      metrics: new RetryMetricsCollector(),
    });
    assert.equal(result.response.status, 400);
    assert.equal(result.attempts, 1);
    assert.equal(counters.get("/bad-request-400"), 1);
  });

  it("fails fast when Retry-After exceeds maxRetryAfterMs cap", async () => {
    await listening;
    counters.delete("/rate-limit-huge");
    await assert.rejects(
      () =>
        resilientFetch(`${baseUrl}/rate-limit-huge`, undefined, {
          policy: {
            maxRetries: 3,
            respectRetryAfter: true,
            maxRetryAfterMs: 5_000,
          },
          circuitKey: "test:429-huge",
          circuitBreaker: new CircuitBreakerRegistry(),
          metrics: new RetryMetricsCollector(),
        }),
      (err: unknown) => {
        assert.ok(err instanceof ResilientHttpError);
        assert.equal(err.statusCode, 429);
        assert.equal(err.retryAfterMs, 600_000);
        assert.equal(err.attempts, 1);
        return true;
      }
    );
  });

  it("aborts immediately during backoff sleep when external AbortSignal fires", async () => {
    await listening;
    counters.delete("/always-502");
    const ctrl = new AbortController();
    const started = Date.now();

    const promise = resilientFetch(`${baseUrl}/always-502`, undefined, {
      signal: ctrl.signal,
      policy: {
        maxRetries: 3,
        baseBackoffMs: 4_000,
        maxBackoffMs: 8_000,
      },
      circuitBreaker: new CircuitBreakerRegistry(),
      metrics: new RetryMetricsCollector(),
      onRetry: () => {
        setTimeout(() => ctrl.abort(), 30);
      },
    });

    await assert.rejects(() => promise);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1_000, `Expected fast abort (<1000ms), got ${elapsed}ms`);
  });

  it("opens circuit breaker on threshold failures, blocks traffic, then recovers via half-open", async () => {
    await listening;
    counters.delete("/cb-recover");
    let virtualNow = 1_000_000;
    const breaker = new CircuitBreakerRegistry(() => virtualNow);
    const key = "test:cb-cycle";

    // Two failed attempts (threshold = 2, maxRetries = 0 each) -> opens circuit
    for (let i = 0; i < 2; i++) {
      const r = await resilientFetch(`${baseUrl}/cb-recover`, undefined, {
        now: () => virtualNow,
        policy: {
          maxRetries: 0,
          circuitBreakerEnabled: true,
          circuitFailureThreshold: 2,
          circuitCooldownMs: 1_000,
        },
        circuitKey: key,
        circuitBreaker: breaker,
        metrics: new RetryMetricsCollector(),
      });
      assert.equal(r.response.status, 503);
    }

    assert.equal(breaker.getSnapshot(key)?.state, "open");

    // Immediately rejected while circuit is open
    await assert.rejects(
      () =>
        resilientFetch(`${baseUrl}/cb-recover`, undefined, {
          now: () => virtualNow,
          policy: {
            maxRetries: 0,
            circuitBreakerEnabled: true,
            circuitFailureThreshold: 2,
            circuitCooldownMs: 1_000,
          },
          circuitKey: key,
          circuitBreaker: breaker,
          metrics: new RetryMetricsCollector(),
        }),
      (err: unknown) => {
        assert.ok(err instanceof ResilientHttpError);
        assert.equal(err.circuitOpen, true);
        assert.equal(err.attempts, 0);
        return true;
      }
    );

    // Advance virtual clock past cooldown -> half-open probe succeeds -> circuit closes
    virtualNow += 1_500;
    const recovered = await resilientFetch(`${baseUrl}/cb-recover`, undefined, {
      now: () => virtualNow,
      policy: {
        maxRetries: 0,
        circuitBreakerEnabled: true,
        circuitFailureThreshold: 2,
        circuitCooldownMs: 1_000,
      },
      circuitKey: key,
      circuitBreaker: breaker,
      metrics: new RetryMetricsCollector(),
    });
    assert.equal(recovered.response.status, 200);
    assert.equal(breaker.getSnapshot(key)?.state, "closed");
  });

  it("probes AI services with zero-token endpoints and reports healthy / 401 / 429 cooldown", async () => {
    await listening;
    const breaker = new CircuitBreakerRegistry();

    const ollamaReport = await probeAiServiceHealth(
      makeAiService({
        id: "ollama-local",
        name: "Ollama Local",
        apiFormat: "ollama",
        authMode: "none",
        apiKey: "",
        baseUrl: `${baseUrl}/ollama`,
      }),
      { circuitBreaker: breaker }
    );
    assert.equal(ollamaReport.status, "healthy");
    assert.equal(ollamaReport.httpStatus, 200);

    const authReport = await probeAiServiceHealth(
      makeAiService({
        id: "ai-401",
        name: "Bad Key AI",
        baseUrl: `${baseUrl}/ai-auth-401`,
      }),
      { circuitBreaker: breaker }
    );
    assert.equal(authReport.status, "unhealthy");
    assert.equal(authReport.httpStatus, 401);
    assert.match(authReport.message, /Autenticação rejeitada/i);

    const rateReport = await probeAiServiceHealth(
      makeAiService({
        id: "ai-429",
        name: "Limited AI",
        baseUrl: `${baseUrl}/ai-429`,
      }),
      {
        circuitBreaker: breaker,
        resilience: { maxRetryAfterMs: 5_000 },
      }
    );
    assert.equal(rateReport.status, "cooldown");
    assert.equal(rateReport.httpStatus, 429);
    assert.equal(rateReport.retryAfterMs, 30_000);
  });
});

describe("Health evaluation & SSRF probe URL guard", () => {
  it("blocks cloud metadata and link-local hosts", () => {
    assert.equal(isBlockedProbeHost("169.254.169.254", { allowLoopback: true }), true);
    assert.equal(isBlockedProbeHost("169.254.10.20", { allowLoopback: true }), true);
    assert.equal(isBlockedProbeHost("metadata.google.internal", { allowLoopback: true }), true);
    assert.equal(isBlockedProbeHost("metadata.goog", { allowLoopback: true }), true);
    assert.equal(isBlockedProbeHost("0.0.0.0", { allowLoopback: true }), true);
    assert.equal(isBlockedProbeHost("[fe80::1]", { allowLoopback: true }), true);

    assert.equal(isBlockedProbeHost("127.0.0.1", { allowLoopback: false }), true);
    assert.equal(isBlockedProbeHost("localhost", { allowLoopback: false }), true);
    assert.equal(isBlockedProbeHost("127.0.0.1", { allowLoopback: true }), false);
    assert.equal(isBlockedProbeHost("api.openai.com", { allowLoopback: false }), false);

    const blocked = validateProbeUrl("http://169.254.169.254/latest/meta-data/", {
      allowLoopback: true,
    });
    assert.equal(blocked.ok, false);
  });

  it("builds zero-token probes for ollama, openai, anthropic, gemini, and custom formats", () => {
    const ollama = buildAiHealthProbe(
      makeAiService({ apiFormat: "ollama", baseUrl: "http://127.0.0.1:11434" })
    );
    assert.equal(ollama.method, "GET");
    assert.equal(ollama.url, "http://127.0.0.1:11434/api/tags");

    const anthropic = buildAiHealthProbe(
      makeAiService({
        apiFormat: "anthropic",
        authMode: "x-api-key",
        baseUrl: "https://api.anthropic.com/v1",
      })
    );
    assert.equal(anthropic.url, "https://api.anthropic.com/v1/models");
    assert.equal(anthropic.headers["x-api-key"], "sk-test-secret");
    assert.ok(anthropic.headers["anthropic-version"]);

    const custom = buildAiHealthProbe(
      makeAiService({ apiFormat: "tavily", baseUrl: "https://api.tavily.com" })
    );
    assert.equal(custom.method, "HEAD");
    assert.deepEqual(custom.acceptedStatuses, [200, 204, 405]);
  });

  it("evaluates and aggregates health statuses accurately", () => {
    assert.equal(
      evaluateHealthStatus({ ok: true, latencyMs: 120, httpStatus: 200 }),
      "healthy"
    );
    assert.equal(
      evaluateHealthStatus({ ok: true, latencyMs: 3_100, httpStatus: 200 }),
      "degraded"
    );
    assert.equal(
      evaluateHealthStatus({ ok: false, latencyMs: 80, httpStatus: 429, retryAfterMs: 10_000 }),
      "cooldown"
    );
    assert.equal(
      evaluateHealthStatus({ ok: false, latencyMs: 80, httpStatus: 500, circuitState: "open" }),
      "cooldown"
    );
    assert.equal(
      evaluateHealthStatus({ ok: false, latencyMs: 80, httpStatus: 500 }),
      "unhealthy"
    );

    assert.equal(
      aggregateSystemHealth([
        { id: "a", label: "A", status: "healthy", detail: "ok" },
        { id: "b", label: "B", status: "degraded", detail: "slow" },
      ]),
      "degraded"
    );
    assert.equal(
      aggregateSystemHealth([
        { id: "a", label: "A", status: "healthy", detail: "ok" },
        { id: "b", label: "B", status: "unhealthy", detail: "down" },
      ]),
      "unhealthy"
    );
  });
});
