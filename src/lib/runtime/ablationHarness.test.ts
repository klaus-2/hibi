import test from "node:test";
import assert from "node:assert/strict";
import {
  ABLATION_CONDITIONS,
  PRE_REGISTERED_PRUNE_RULE,
  REPRESENTATIVE_TASKS,
  auditTranscriptLeaks,
  blindDiff,
  computeMedian,
  createBlindedBatch,
  evaluatePruneRule,
  summarizeCondition,
} from "./ablationHarness";

test("pre-registered tasks sum to 100 rubric points each and define 3 ablation conditions", () => {
  assert.equal(ABLATION_CONDITIONS.length, 3);
  assert.equal(PRE_REGISTERED_PRUNE_RULE.replicatesPerCondition, 3);
  assert.equal(PRE_REGISTERED_PRUNE_RULE.minMedianDeltaPoints, 2.0);

  for (const task of REPRESENTATIVE_TASKS) {
    const sum = task.rubric.reduce((acc, item) => acc + item.maxPoints, 0);
    assert.equal(sum, 100, `Task ${task.id} rubric must total 100 points, got ${sum}`);
    assert.ok(task.probeCommands.length >= 3, `Task ${task.id} must define automated stress probes`);
  }
});

test("blindDiff strips commit SHAs, author/date metadata, branch refs, and condition tags", () => {
  const raw = [
    "commit 1234567890abcdef1234567890abcdef12345678",
    "Author: Dev <dev@example.com>",
    "Date:   Thu Dec 10 12:00:00 2026 -0800",
    "diff --git a/src/foo.ts b/src/foo.ts",
    "index 1111111..2222222 100644",
    "+// Branch ablation/condition-A note from 1234567890abcdef1234567890abcdef12345678",
    "+export const answer = 42;",
  ].join("\n");

  const blinded = blindDiff(raw);
  assert.doesNotMatch(blinded, /1234567890abcdef1234567890abcdef12345678/);
  assert.doesNotMatch(blinded, /Author:/);
  assert.doesNotMatch(blinded, /Date:/);
  assert.doesNotMatch(blinded, /condition-A/i);
  assert.doesNotMatch(blinded, /ablation\//);
  assert.match(blinded, /index <redacted>\.\.<redacted>/);
  assert.match(blinded, /export const answer = 42;/);
});

test("createBlindedBatch deterministically anonymizes and maps candidate IDs back to conditions", () => {
  const batch = createBlindedBatch(
    [
      {
        condition: "A",
        replicate: 1,
        taskId: "task-rust-i18n-error-code",
        rawDiff: "commit aaaaaaa\n+const x = 1;",
        probeSummary: "4/4 probes passed",
      },
      {
        condition: "C",
        replicate: 1,
        taskId: "task-rust-i18n-error-code",
        rawDiff: "commit bbbbbbb\n+const x = 2;",
        probeSummary: "4/4 probes passed",
      },
    ],
    "seed-2026"
  );

  assert.equal(batch.candidates.length, 2);
  assert.deepEqual(
    batch.candidates.map((c) => c.candidateId),
    ["candidate-01", "candidate-02"]
  );
  const mappedConditions = Object.values(batch.unmaskKey)
    .map((m) => m.condition)
    .sort();
  assert.deepEqual(mappedConditions, ["A", "C"]);
});

test("auditTranscriptLeaks distinguishes opened vs system-prompt-only vs never-accessed and flags leaks", () => {
  const tracked = [
    "README.md",
    "CONTRIBUTING.md",
    "docs/ENGINEERING_NOTES.md",
    "brand-assets/BRAND_KIT.md",
  ];
  const allowedInConditionC = ["README.md", "CONTRIBUTING.md"];

  const audit = auditTranscriptLeaks(
    [
      { kind: "system_prompt", path: "README.md" },
      { kind: "file_read", path: "./CONTRIBUTING.md" },
      { kind: "file_read", path: "docs/ENGINEERING_NOTES.md" },
    ],
    tracked,
    allowedInConditionC
  );

  assert.equal(audit.statusByDoc["README.md"], "system-prompt-only");
  assert.equal(audit.statusByDoc["CONTRIBUTING.md"], "opened");
  assert.equal(audit.statusByDoc["docs/ENGINEERING_NOTES.md"], "opened");
  assert.equal(audit.statusByDoc["brand-assets/BRAND_KIT.md"], "never-accessed");
  assert.deepEqual(audit.leakedDocs, ["docs/ENGINEERING_NOTES.md"]);
  assert.equal(audit.hasLeaks, true);
});

test("evaluatePruneRule enforces the pre-registered >= 2.0 median point gain and non-inferior probe pass rate", () => {
  assert.equal(computeMedian([80, 92, 85]), 85);
  assert.equal(computeMedian([80, 90]), 85);

  const condA = summarizeCondition("A", 29028, [
    { condition: "A", replicate: 1, totalScore: 86, probesPassed: true },
    { condition: "A", replicate: 2, totalScore: 88, probesPassed: true },
    { condition: "A", replicate: 3, totalScore: 87, probesPassed: true },
  ]);
  const condC = summarizeCondition("C", 5700, [
    { condition: "C", replicate: 1, totalScore: 85, probesPassed: true },
    { condition: "C", replicate: 2, totalScore: 86, probesPassed: true },
    { condition: "C", replicate: 3, totalScore: 86, probesPassed: true },
  ]);
  const condB = summarizeCondition("B", 1929, [
    { condition: "B", replicate: 1, totalScore: 90, probesPassed: true },
    { condition: "B", replicate: 2, totalScore: 91, probesPassed: true },
    { condition: "B", replicate: 3, totalScore: 92, probesPassed: true },
  ]);

  // A (87) vs C (86) => +1.0 < 2.0 => PRUNE_LARGER
  const aVsC = evaluatePruneRule(condA, condC);
  assert.equal(aVsC.decision, "PRUNE_LARGER");
  assert.equal(aVsC.medianDelta, 1);

  // B (91) vs C (86) => +5.0 >= 2.0 with equal probe pass rate => KEEP_LARGER
  const bVsC = evaluatePruneRule(condB, condC);
  assert.equal(bVsC.decision, "KEEP_LARGER");
  assert.equal(bVsC.medianDelta, 5);
});
