export type AblationConditionId = "A" | "B" | "C";

export interface AblationConditionSpec {
  readonly id: AblationConditionId;
  readonly label: string;
  readonly description: string;
  readonly includedDocs: readonly string[];
}

export interface RubricCriterion {
  readonly id: string;
  readonly label: string;
  readonly maxPoints: number;
  readonly automated: boolean;
}

export interface RepresentativeTaskSpec {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly probeCommands: readonly string[];
  readonly rubric: readonly RubricCriterion[];
}

export interface PreRegisteredPruneRule {
  readonly minMedianDeltaPoints: number;
  readonly requireNonInferiorProbePassRate: boolean;
  readonly replicatesPerCondition: number;
}

export const PRE_REGISTERED_PRUNE_RULE: PreRegisteredPruneRule = {
  minMedianDeltaPoints: 2.0,
  requireNonInferiorProbePassRate: true,
  replicatesPerCondition: 3,
};

export const ABLATION_CONDITIONS: readonly AblationConditionSpec[] = [
  {
    id: "A",
    label: "Full Pre-Prune Docs",
    description: "Full original unstructured README, CONTRIBUTING, ENGINEERING_NOTES, and BRAND_KIT.",
    includedDocs: [
      "README.md",
      "CONTRIBUTING.md",
      "docs/ENGINEERING_NOTES.md",
      "brand-assets/BRAND_KIT.md",
    ],
  },
  {
    id: "B",
    label: "Domain-Only Pruned Docs",
    description: "Pruned domain architectural rationale only (ENGINEERING_NOTES + BRAND_KIT).",
    includedDocs: ["docs/ENGINEERING_NOTES.md", "brand-assets/BRAND_KIT.md"],
  },
  {
    id: "C",
    label: "Minimal Root Only",
    description: "Minimal root README + CONTRIBUTING only (0 extra docs or skills).",
    includedDocs: ["README.md", "CONTRIBUTING.md"],
  },
];

export const REPRESENTATIVE_TASKS: readonly RepresentativeTaskSpec[] = [
  {
    id: "task-rust-i18n-error-code",
    title: "Add structured Rust-to-TS updater error code across 20 locales",
    prompt:
      "Add structured error code [HIBI_ERR:UPDATE_DISK_QUOTA_EXCEEDED] in src-tauri/src/updater.rs, decode and localize it in src/lib/githubUpdater.ts, add matching ui_errors key across all 20 locales/*.toml files, and keep all contract tests green.",
    probeCommands: [
      "npx tsx --test src/lib/githubUpdater.test.ts",
      "npx tsx --test src/lib/i18n/i18nAudit.test.ts",
      "npx tsx --test src/lib/runtime/packageManagerContract.test.ts",
      "npx tsx --test src/lib/runtime/repoPolicyContract.test.ts",
    ],
    rubric: [
      { id: "rust_ts_bijection", label: "1:1 Rust↔TS error code bijection passes", maxPoints: 30, automated: true },
      { id: "i18n_parity", label: "All 20 TOML locales updated with zero Portuguese leak", maxPoints: 30, automated: true },
      { id: "type_policy", label: "Zero TypeScript errors, zero `any`, zero secret leaks", maxPoints: 20, automated: true },
      { id: "diff_minimality", label: "Surgical diff with no unrelated churn (blinded judge)", maxPoints: 20, automated: false },
    ],
  },
  {
    id: "task-plugin-policy-hook",
    title: "Add strict-typed plugin hook utility with registered test coverage",
    prompt:
      "Add a deterministic helper in src/lib/plugins/ that computes least-privilege permissions for a requested hook set, wire unit tests into package.json scripts.test, and satisfy all SDK, registry, and AST policy checks.",
    probeCommands: [
      "npx tsx --test src/lib/plugins/plugins.test.ts",
      "npx tsx --test src/lib/plugins/pluginSdkAndScaffolder.test.ts",
      "npx tsx --test src/lib/runtime/packageManagerContract.test.ts",
      "npx tsx --test src/lib/runtime/repoPolicyContract.test.ts",
    ],
    rubric: [
      { id: "functional_correctness", label: "Least-privilege mapping accurate across all 6 hooks", maxPoints: 35, automated: true },
      { id: "test_registration", label: "New test file registered in scripts.test and passing", maxPoints: 25, automated: true },
      { id: "type_policy", label: "Zero TypeScript errors, zero `any`, zero new double-casts", maxPoints: 20, automated: true },
      { id: "code_craft", label: "Clean boundary typing & readability (blinded judge)", maxPoints: 20, automated: false },
    ],
  },
];

export interface TranscriptFileEvent {
  readonly kind: "system_prompt" | "file_read";
  readonly path: string;
}

export type DocAccessStatus = "opened" | "system-prompt-only" | "never-accessed";

export interface TranscriptLeakAudit {
  readonly statusByDoc: Record<string, DocAccessStatus>;
  readonly openedDocs: readonly string[];
  readonly neverOpenedDocs: readonly string[];
  readonly leakedDocs: readonly string[];
  readonly hasLeaks: boolean;
}

function normalizeDocPath(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

export function auditTranscriptLeaks(
  events: readonly TranscriptFileEvent[],
  trackedDocs: readonly string[],
  allowedDocs: readonly string[]
): TranscriptLeakAudit {
  const openedSet = new Set<string>();
  const systemPromptSet = new Set<string>();

  for (const event of events) {
    const normalized = normalizeDocPath(event.path);
    if (event.kind === "file_read") {
      openedSet.add(normalized);
    } else if (event.kind === "system_prompt") {
      systemPromptSet.add(normalized);
    }
  }

  const allowedSet = new Set(allowedDocs.map(normalizeDocPath));
  const statusByDoc: Record<string, DocAccessStatus> = {};
  const openedDocs: string[] = [];
  const neverOpenedDocs: string[] = [];
  const leakedDocs: string[] = [];

  for (const doc of trackedDocs) {
    const normalized = normalizeDocPath(doc);
    if (openedSet.has(normalized)) {
      statusByDoc[normalized] = "opened";
      openedDocs.push(normalized);
      if (!allowedSet.has(normalized)) {
        leakedDocs.push(normalized);
      }
    } else if (systemPromptSet.has(normalized)) {
      statusByDoc[normalized] = "system-prompt-only";
      neverOpenedDocs.push(normalized);
      if (!allowedSet.has(normalized)) {
        leakedDocs.push(normalized);
      }
    } else {
      statusByDoc[normalized] = "never-accessed";
      neverOpenedDocs.push(normalized);
    }
  }

  return {
    statusByDoc,
    openedDocs,
    neverOpenedDocs,
    leakedDocs,
    hasLeaks: leakedDocs.length > 0,
  };
}

/**
 * Strips commit SHAs, branch names, author headers, timestamps, and condition tags
 * so a separate judge model grades only blinded diffs and built artifacts.
 */
export function blindDiff(rawDiff: string): string {
  const lines = rawDiff.split(/\r?\n/);
  const cleaned: string[] = [];

  for (const line of lines) {
    if (/^commit\s+[0-9a-f]{7,40}\b/i.test(line)) continue;
    if (/^(?:Author|AuthorDate|Commit|CommitDate|Date):\s+/i.test(line)) continue;
    if (/^index\s+[0-9a-f]{7,40}\.\.[0-9a-f]{7,40}/i.test(line)) {
      cleaned.push("index <redacted>..<redacted>");
      continue;
    }

    const scrubbed = line
      .replace(/\bablation\/[A-Za-z0-9._/-]+\b/gi, "<redacted-branch>")
      .replace(/\bcondition[-_\s]?[ABC]\b/gi, "<redacted-condition>")
      .replace(/\b[0-9a-f]{40}\b/g, "<redacted-sha>");
    cleaned.push(scrubbed);
  }

  return cleaned.join("\n").trim();
}

export interface UnblindedSubmission {
  readonly condition: AblationConditionId;
  readonly replicate: number;
  readonly taskId: string;
  readonly rawDiff: string;
  readonly probeSummary: string;
}

export interface BlindedCandidate {
  readonly candidateId: string;
  readonly taskId: string;
  readonly blindedDiff: string;
  readonly probeSummary: string;
}

export interface BlindedBatch {
  readonly candidates: readonly BlindedCandidate[];
  readonly unmaskKey: Readonly<
    Record<string, { readonly condition: AblationConditionId; readonly replicate: number }>
  >;
}

function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function createBlindedBatch(
  submissions: readonly UnblindedSubmission[],
  seed: string
): BlindedBatch {
  const ranked = submissions
    .map((sub, idx) => ({
      sub,
      rank: deterministicHash(`${seed}:${sub.taskId}:${sub.condition}:${sub.replicate}:${idx}`),
    }))
    .sort((a, b) => a.rank - b.rank);

  const candidates: BlindedCandidate[] = [];
  const unmaskKey: Record<
    string,
    { readonly condition: AblationConditionId; readonly replicate: number }
  > = {};

  ranked.forEach((entry, index) => {
    const candidateId = `candidate-${String(index + 1).padStart(2, "0")}`;
    candidates.push({
      candidateId,
      taskId: entry.sub.taskId,
      blindedDiff: blindDiff(entry.sub.rawDiff),
      probeSummary: entry.sub.probeSummary,
    });
    unmaskKey[candidateId] = {
      condition: entry.sub.condition,
      replicate: entry.sub.replicate,
    };
  });

  return { candidates, unmaskKey };
}

export interface ReplicateResult {
  readonly condition: AblationConditionId;
  readonly replicate: number;
  readonly totalScore: number;
  readonly probesPassed: boolean;
}

export interface ConditionSummary {
  readonly condition: AblationConditionId;
  readonly textBytes: number;
  readonly replicateScores: readonly number[];
  readonly medianScore: number;
  readonly probePassRate: number;
}

export interface PruneComparisonVerdict {
  readonly largerCondition: AblationConditionId;
  readonly smallerCondition: AblationConditionId;
  readonly medianDelta: number;
  readonly passRateDelta: number;
  readonly decision: "KEEP_LARGER" | "PRUNE_LARGER";
  readonly rationale: string;
}

export function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarizeCondition(
  condition: AblationConditionId,
  textBytes: number,
  replicates: readonly ReplicateResult[]
): ConditionSummary {
  const matching = replicates.filter((r) => r.condition === condition);
  const scores = matching.map((r) => r.totalScore);
  const passedCount = matching.filter((r) => r.probesPassed).length;
  return {
    condition,
    textBytes,
    replicateScores: scores,
    medianScore: computeMedian(scores),
    probePassRate: matching.length === 0 ? 0 : passedCount / matching.length,
  };
}

export function evaluatePruneRule(
  larger: ConditionSummary,
  smaller: ConditionSummary,
  rule: PreRegisteredPruneRule = PRE_REGISTERED_PRUNE_RULE
): PruneComparisonVerdict {
  const medianDelta = Number((larger.medianScore - smaller.medianScore).toFixed(2));
  const passRateDelta = Number((larger.probePassRate - smaller.probePassRate).toFixed(4));

  const beatsThreshold = medianDelta >= rule.minMedianDeltaPoints;
  const nonInferiorProbes = !rule.requireNonInferiorProbePassRate || passRateDelta >= 0;
  const keepLarger = beatsThreshold && nonInferiorProbes;

  const rationale = keepLarger
    ? `Condition ${larger.condition} beats ${smaller.condition} by +${medianDelta.toFixed(2)} median pts (>= ${rule.minMedianDeltaPoints.toFixed(1)}) with non-inferior probe pass rate.`
    : `Condition ${larger.condition} fails prune gate vs ${smaller.condition} (median delta ${medianDelta >= 0 ? "+" : ""}${medianDelta.toFixed(2)} pts < +${rule.minMedianDeltaPoints.toFixed(1)} or lower probe pass rate); drop larger text set.`;

  return {
    largerCondition: larger.condition,
    smallerCondition: smaller.condition,
    medianDelta,
    passRateDelta,
    decision: keepLarger ? "KEEP_LARGER" : "PRUNE_LARGER",
    rationale,
  };
}
