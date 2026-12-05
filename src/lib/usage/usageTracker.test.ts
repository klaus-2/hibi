import test from "node:test";
import assert from "node:assert/strict";
import {
  createEmptyUsageLedger,
  estimateTokensFromText,
  maskApiKeyHint,
  normalizeQuotaConfig,
  recordUsageInLedger,
  summarizeUsageLedger,
} from "./usageTracker";

test("usageTracker — tracks daily and monthly chars/tokens per native engine and BYOK key", () => {
  let ledger = createEmptyUsageLedger();
  const day1 = new Date("2026-12-04T10:00:00Z");
  const day2 = new Date("2026-12-05T14:00:00Z");

  const r1 = recordUsageInLedger(
    ledger,
    {
      providerKey: "native:1",
      providerName: "Google Translate",
      kind: "native",
      capability: "translate",
      inputChars: 400,
      outputChars: 420,
    },
    day1
  );
  ledger = r1.nextLedger;

  const r2 = recordUsageInLedger(
    ledger,
    {
      providerKey: "byok:openai-1",
      providerName: "OpenAI GPT-4o mini",
      kind: "byok",
      capability: "translate",
      inputChars: 1200,
      outputChars: 1100,
      inputTokens: 320,
      outputTokens: 280,
      tokenEstimated: false,
      model: "gpt-4o-mini",
      keyHint: maskApiKeyHint("sk-proj-1234567890abcd"),
    },
    day2
  );
  ledger = r2.nextLedger;

  const summary = summarizeUsageLedger(ledger, { now: day2 });
  assert.equal(summary.charsToday, 1200);
  assert.equal(summary.charsMonth, 1600);
  assert.equal(summary.byokTokensMonth, 600);
  assert.equal(summary.requestsToday, 1);
  assert.equal(summary.requestsMonth, 2);
  assert.equal(summary.dailyTrend.length, 7);

  const byokRow = summary.rows.find((r) => r.providerKey === "byok:openai-1");
  assert.ok(byokRow);
  assert.equal(byokRow.keyHint, "••••abcd");
  assert.equal(byokRow.today.inputTokens, 320);
  assert.equal(byokRow.today.outputTokens, 280);
});

test("usageTracker — evaluates quota warning and exceeded alerts without duplicate spam", () => {
  let ledger = createEmptyUsageLedger();
  ledger = {
    ...ledger,
    quotas: {
      "byok:claude": normalizeQuotaConfig({
        dailyCharLimit: 1000,
        monthlyCharLimit: 5000,
        warnAtPercent: 80,
      }),
    },
  };

  const now = new Date("2026-12-04T15:00:00Z");

  const step1 = recordUsageInLedger(
    ledger,
    {
      providerKey: "byok:claude",
      providerName: "Anthropic Claude",
      kind: "byok",
      capability: "translate",
      inputChars: 850,
    },
    now
  );
  ledger = step1.nextLedger;
  assert.equal(step1.triggeredAlerts.length, 1);
  assert.equal(step1.triggeredAlerts[0]?.severity, "warning");
  assert.equal(step1.triggeredAlerts[0]?.percent, 85);

  // Another small call still in warning zone should NOT re-fire the same warning alert
  const step2 = recordUsageInLedger(
    ledger,
    {
      providerKey: "byok:claude",
      providerName: "Anthropic Claude",
      kind: "byok",
      capability: "translate",
      inputChars: 50,
    },
    now
  );
  ledger = step2.nextLedger;
  assert.equal(step2.triggeredAlerts.length, 0);

  // Crossing 100% fires the exceeded alert once
  const step3 = recordUsageInLedger(
    ledger,
    {
      providerKey: "byok:claude",
      providerName: "Anthropic Claude",
      kind: "byok",
      capability: "translate",
      inputChars: 150,
    },
    now
  );
  ledger = step3.nextLedger;
  assert.equal(step3.triggeredAlerts.length, 1);
  assert.equal(step3.triggeredAlerts[0]?.severity, "exceeded");

  const summary = summarizeUsageLedger(ledger, { now });
  assert.equal(summary.exceededCount, 1);
  assert.equal(summary.activeAlerts.length, 1);
});

test("usageTracker — CJK-aware token estimation and protected secret masking", () => {
  assert.ok(estimateTokensFromText("こんにちは世界") >= 5);
  assert.equal(estimateTokensFromText("hello world!"), 3);
  assert.equal(maskApiKeyHint("__HIBI_PROTECTED__secret"), undefined);
  assert.equal(maskApiKeyHint("sk-live-9876"), "••••9876");
});
