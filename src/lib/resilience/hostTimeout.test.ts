import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  HOST_TIMEOUT_PRESETS,
  HostTimeoutTracker,
  MAX_HOST_TIMEOUT_MS,
  MAX_HOST_TIMEOUT_RULES,
  MIN_HOST_TIMEOUT_MS,
  extractHostAndPort,
  formatHostMatchTypeLabel,
  normalizeHostTimeoutRules,
  resolveTimeoutForUrl,
  validateHostPattern,
  type HostTimeoutRule,
} from "./hostTimeout";
import {
  internetOptionsToResiliencePolicy,
  normalizeInternetOptions,
  normalizeResiliencePolicy,
} from "./resilienceConfig";
import {
  CircuitBreakerRegistry,
  ResilientHttpError,
  RetryMetricsCollector,
  resilientFetch,
} from "./retryPolicy";

/* -------------------------------------------------------------------------- */
/*  1. Pattern Validation & Normalization (ReDoS-Safe)                        */
/* -------------------------------------------------------------------------- */

test("validateHostPattern accepts exact host, host:port, IPv6, wildcard subdomain, and full URLs", () => {
  const exact = validateHostPattern("API.OpenAI.COM.");
  assert.equal(exact.ok, true);
  if (exact.ok) {
    assert.equal(exact.pattern, "api.openai.com");
    assert.equal(exact.matchType, "exact-host");
  }

  const withPort = validateHostPattern("localhost:11434");
  assert.equal(withPort.ok, true);
  if (withPort.ok) {
    assert.equal(withPort.pattern, "localhost:11434");
    assert.equal(withPort.matchType, "exact-host-port");
  }

  const ipv6Port = validateHostPattern("[::1]:11434");
  assert.equal(ipv6Port.ok, true);
  if (ipv6Port.ok) {
    assert.equal(ipv6Port.pattern, "[::1]:11434");
    assert.equal(ipv6Port.matchType, "exact-host-port");
  }

  const wildcard = validateHostPattern("*.GoogleAPIs.com");
  assert.equal(wildcard.ok, true);
  if (wildcard.ok) {
    assert.equal(wildcard.pattern, "*.googleapis.com");
    assert.equal(wildcard.matchType, "wildcard-subdomain");
  }

  const pastedUrl = validateHostPattern("https://api.anthropic.com/v1/messages?foo=1");
  assert.equal(pastedUrl.ok, true);
  if (pastedUrl.ok) {
    assert.equal(pastedUrl.pattern, "api.anthropic.com");
    assert.equal(pastedUrl.matchType, "exact-host");
  }

  const pastedLocalUrl = validateHostPattern("http://127.0.0.1:1234/v1/chat/completions");
  assert.equal(pastedLocalUrl.ok, true);
  if (pastedLocalUrl.ok) {
    assert.equal(pastedLocalUrl.pattern, "127.0.0.1:1234");
    assert.equal(pastedLocalUrl.matchType, "exact-host-port");
  }
});

test("validateHostPattern rejects unsafe, malformed, or overly broad patterns", () => {
  const invalidCases = [
    "",
    "   ",
    "*",
    "*.com",
    "*.localhost",
    "*.*.openai.com",
    "api.*.openai.com",
    "*.127.0.0.1",
    "*.openai.com:443",
    "api.openai.com/v1/chat",
    "user:pass@api.openai.com",
    "api.openai.com:0",
    "api.openai.com:70000",
    "api.openai.com:abc",
    "host with spaces.com",
  ];

  for (const input of invalidCases) {
    const res = validateHostPattern(input);
    assert.equal(res.ok, false, `Expected "${input}" to be rejected`);
  }
});

/* -------------------------------------------------------------------------- */
/*  2. Deterministic Precedence Resolution                                    */
/* -------------------------------------------------------------------------- */

test("resolveTimeoutForUrl enforces precedence: host:port > exact host > longest wildcard > fallback", () => {
  const rules: HostTimeoutRule[] = [
    { id: "r1", pattern: "*.openai.com", timeoutMs: 25_000, enabled: true },
    { id: "r2", pattern: "*.api.openai.com", timeoutMs: 35_000, enabled: true },
    { id: "r3", pattern: "v2.api.openai.com", timeoutMs: 45_000, enabled: true },
    { id: "r4", pattern: "v2.api.openai.com:8443", timeoutMs: 90_000, enabled: true },
    { id: "r5", pattern: "disabled.openai.com", timeoutMs: 5_000, enabled: false },
  ];

  const matchPort = resolveTimeoutForUrl("https://v2.api.openai.com:8443/v1/chat", rules, 15_000);
  assert.equal(matchPort.source, "host-rule");
  assert.equal(matchPort.matchType, "exact-host-port");
  assert.equal(matchPort.timeoutMs, 90_000);
  assert.equal(matchPort.matchedRule?.id, "r4");

  const matchExact = resolveTimeoutForUrl("https://v2.api.openai.com/v1/chat", rules, 15_000);
  assert.equal(matchExact.matchType, "exact-host");
  assert.equal(matchExact.timeoutMs, 45_000);
  assert.equal(matchExact.matchedRule?.id, "r3");

  const matchLongestWildcard = resolveTimeoutForUrl("https://eu.api.openai.com/v1", rules, 15_000);
  assert.equal(matchLongestWildcard.matchType, "wildcard-subdomain");
  assert.equal(matchLongestWildcard.timeoutMs, 35_000);
  assert.equal(matchLongestWildcard.matchedRule?.id, "r2");

  const matchShorterWildcard = resolveTimeoutForUrl("https://chat.openai.com/api", rules, 15_000);
  assert.equal(matchShorterWildcard.matchType, "wildcard-subdomain");
  assert.equal(matchShorterWildcard.timeoutMs, 25_000);
  assert.equal(matchShorterWildcard.matchedRule?.id, "r1");

  // Disabled rule should be skipped, falling through to *.openai.com
  const disabledFallback = resolveTimeoutForUrl("https://disabled.openai.com/x", rules, 15_000);
  assert.equal(disabledFallback.matchedRule?.id, "r1");
  assert.equal(disabledFallback.timeoutMs, 25_000);

  // Bare apex domain and suffix-spoofed domain must NEVER match *.openai.com
  const apex = resolveTimeoutForUrl("https://openai.com/", rules, 15_000);
  assert.equal(apex.source, "fallback");
  assert.equal(apex.timeoutMs, 15_000);

  const spoofed = resolveTimeoutForUrl("https://evilopenai.com/", rules, 15_000);
  assert.equal(spoofed.source, "fallback");
  assert.equal(spoofed.timeoutMs, 15_000);
});

test("normalizeHostTimeoutRules clamps bounds, deduplicates, and caps rule count", () => {
  const many = Array.from({ length: MAX_HOST_TIMEOUT_RULES + 15 }, (_, i) => ({
    id: `r-${i}`,
    pattern: `host-${i}.example.com`,
    timeoutMs: i === 0 ? 50 : i === 1 ? 999_999 : 12_000,
    enabled: true,
  }));

  const normalized = normalizeHostTimeoutRules([
    ...many,
    { id: "dup", pattern: "HOST-0.EXAMPLE.COM", timeoutMs: 22_000, enabled: true },
    { id: "bad", pattern: "*.com", timeoutMs: 5_000, enabled: true },
  ]);

  assert.equal(normalized.length, MAX_HOST_TIMEOUT_RULES);
  assert.equal(normalized[0].timeoutMs, MIN_HOST_TIMEOUT_MS);
  assert.equal(normalized[1].timeoutMs, MAX_HOST_TIMEOUT_MS);

  // Config bridge preserves normalized hostTimeouts end-to-end
  const internet = normalizeInternetOptions({
    Timeout: 12_000,
    HostTimeouts: [
      { id: "ollama", pattern: "http://localhost:11434/api/chat", timeoutMs: 60_000, enabled: true },
    ],
  });
  assert.equal(internet.HostTimeouts.length, 1);
  assert.equal(internet.HostTimeouts[0].pattern, "localhost:11434");

  const policy = internetOptionsToResiliencePolicy(internet);
  assert.equal(policy.hostTimeouts.length, 1);
  assert.equal(policy.hostTimeouts[0].timeoutMs, 60_000);
  assert.equal(normalizeResiliencePolicy(policy).hostTimeouts[0].pattern, "localhost:11434");

  // All built-in presets must validate cleanly
  for (const preset of HOST_TIMEOUT_PRESETS) {
    assert.equal(validateHostPattern(preset.pattern).ok, true);
  }
  assert.equal(formatHostMatchTypeLabel("exact-host-port"), "Host:Port");
  assert.equal(extractHostAndPort("https://api.deepl.com/v2/translate")?.displayHost, "api.deepl.com");
});

/* -------------------------------------------------------------------------- */
/*  3. Per-Host Latency & Timeout Telemetry Tracker                           */
/* -------------------------------------------------------------------------- */

test("HostTimeoutTracker tracks p95 latency, timeout count, and enforces bounded host LRU", () => {
  const tracker = new HostTimeoutTracker();
  tracker.record({
    urlOrHost: "https://api.openai.com/v1/chat?secret=should-never-be-stored",
    latencyMs: 200,
    timedOut: false,
    appliedTimeoutMs: 30_000,
    rulePattern: "api.openai.com",
    nowMs: 1_000,
  });
  tracker.record({
    urlOrHost: "https://api.openai.com/v1/models",
    latencyMs: 1_200,
    timedOut: true,
    appliedTimeoutMs: 30_000,
    rulePattern: "api.openai.com",
    nowMs: 2_000,
  });

  const snaps = tracker.listSnapshots();
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].hostKey, "api.openai.com");
  assert.equal(snaps[0].requests, 2);
  assert.equal(snaps[0].timeouts, 1);
  assert.equal(snaps[0].avgLatencyMs, 700);
  assert.equal(snaps[0].p95LatencyMs, 1_200);
  assert.equal(snaps[0].lastRulePattern, "api.openai.com");

  // Bounded LRU cap (100 hosts)
  for (let i = 0; i < 120; i += 1) {
    tracker.record({
      urlOrHost: `https://svc-${i}.example.net/v1`,
      latencyMs: 100 + i,
      timedOut: false,
      appliedTimeoutMs: 15_000,
      rulePattern: null,
    });
  }
  assert.ok(tracker.listSnapshots().length <= 100);
});

/* -------------------------------------------------------------------------- */
/*  4. Real HTTP Server Integration with resilientFetch                       */
/* -------------------------------------------------------------------------- */

test("resilientFetch applies per-host timeout override against a real local HTTP server", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/slow") {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        }
      }, 1_400);
      return;
    }
    if (req.url === "/medium") {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        }
      }, 300);
      return;
    }
    res.writeHead(200);
    res.end("ok");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const hostRulePattern = `127.0.0.1:${port}`;
  const tracker = new HostTimeoutTracker();

  try {
    // Case A: Global timeout is generous (15s), but host rule sets tight 1s timeout -> times out cleanly
    await assert.rejects(
      async () => {
        await resilientFetch(
          `http://${hostRulePattern}/slow`,
          { method: "GET" },
          {
            policy: {
              timeoutMs: 15_000,
              maxRetries: 0,
              hostTimeouts: [
                {
                  id: "local-tight",
                  pattern: hostRulePattern,
                  timeoutMs: 1_000,
                  enabled: true,
                },
              ],
            },
            circuitBreaker: new CircuitBreakerRegistry(),
            metrics: new RetryMetricsCollector(),
            hostTracker: tracker,
          }
        );
      },
      (err: unknown) => {
        assert.ok(err instanceof ResilientHttpError);
        assert.equal(err.timedOut, true);
        assert.match(err.message, new RegExp(hostRulePattern.replace(".", "\\.")));
        assert.match(err.message, /regra/);
        return true;
      }
    );

    // Case B: Global timeout is tight (1s), but host rule grants 5s -> /medium succeeds with metadata
    const okRes = await resilientFetch(
      `http://${hostRulePattern}/medium`,
      { method: "GET" },
      {
        policy: {
          timeoutMs: 1_000,
          maxRetries: 0,
          hostTimeouts: [
            {
              id: "local-generous",
              pattern: hostRulePattern,
              timeoutMs: 5_000,
              enabled: true,
            },
          ],
        },
        circuitBreaker: new CircuitBreakerRegistry(),
        metrics: new RetryMetricsCollector(),
        hostTracker: tracker,
      }
    );

    assert.equal(okRes.response.status, 200);
    assert.equal(okRes.appliedTimeoutMs, 5_000);
    assert.equal(okRes.matchedHostRule, hostRulePattern);
    await okRes.response.body?.cancel();

    const hostSnap = tracker.listSnapshots().find((s) => s.hostKey === hostRulePattern);
    assert.ok(hostSnap);
    assert.equal(hostSnap.requests, 2);
    assert.equal(hostSnap.timeouts, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("resilientFetch reports wildcard matchedHostRule and appliedTimeoutMs via custom fetchImpl", async () => {
  const result = await resilientFetch(
    "https://translate.googleapis.com/translate_a/single?client=gtx",
    { method: "GET" },
    {
      fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      policy: {
        timeoutMs: 15_000,
        maxRetries: 0,
        hostTimeouts: [
          { id: "g", pattern: "*.googleapis.com", timeoutMs: 8_000, enabled: true },
        ],
      },
      circuitBreaker: new CircuitBreakerRegistry(),
      metrics: new RetryMetricsCollector(),
      hostTracker: new HostTimeoutTracker(),
    }
  );

  assert.equal(result.response.status, 200);
  assert.equal(result.appliedTimeoutMs, 8_000);
  assert.equal(result.matchedHostRule, "*.googleapis.com");
});
