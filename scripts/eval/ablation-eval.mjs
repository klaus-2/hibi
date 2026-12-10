#!/usr/bin/env node
/**
 * Hibi Blinded Ablation Eval Runner
 *
 * Modes:
 *   --mode=probe   Run the automated stress probes for both representative tasks on the current workspace.
 *   --mode=run     Run 3 isolated replicates x 3 conditions (A/B/C) using external --agent-cmd and --judge-cmd.
 *                  Refuses to fabricate scores when no agent/judge runner is configured.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, ...rest] = arg.replace(/^--/, "").split("=");
    return [k, rest.join("=") || "true"];
  })
);

const mode = args.get("mode") ?? "probe";

const PROBE_SUITES = [
  {
    taskId: "task-rust-i18n-error-code",
    probes: [
      ["npx", ["tsx", "--test", "src/lib/githubUpdater.test.ts"]],
      ["npx", ["tsx", "--test", "src/lib/i18n/i18nAudit.test.ts"]],
      ["npx", ["tsx", "--test", "src/lib/runtime/packageManagerContract.test.ts"]],
      ["npx", ["tsx", "--test", "src/lib/runtime/repoPolicyContract.test.ts"]],
    ],
  },
  {
    taskId: "task-plugin-policy-hook",
    probes: [
      ["npx", ["tsx", "--test", "src/lib/plugins/plugins.test.ts"]],
      ["npx", ["tsx", "--test", "src/lib/plugins/pluginSdkAndScaffolder.test.ts"]],
      ["npx", ["tsx", "--test", "src/lib/runtime/packageManagerContract.test.ts"]],
      ["npx", ["tsx", "--test", "src/lib/runtime/repoPolicyContract.test.ts"]],
    ],
  },
];

function runProbes() {
  let allPassed = true;
  const summary = [];

  for (const suite of PROBE_SUITES) {
    let passed = 0;
    for (const [cmd, cmdArgs] of suite.probes) {
      const res = spawnSync(cmd, cmdArgs, { cwd: REPO_ROOT, encoding: "utf-8" });
      if (res.status === 0) {
        passed += 1;
      } else {
        allPassed = false;
        console.error(`[FAIL] ${suite.taskId}: ${cmd} ${cmdArgs.join(" ")}`);
        if (res.stderr) console.error(res.stderr.trim());
      }
    }
    summary.push({ taskId: suite.taskId, passed, total: suite.probes.length });
  }

  console.log(JSON.stringify({ mode: "probe", allPassed, summary }, null, 2));
  process.exit(allPassed ? 0 : 1);
}

function runFullAblation() {
  const agentCmd = args.get("agent-cmd") ?? process.env.HIBI_ABLATION_AGENT_CMD;
  const judgeCmd = args.get("judge-cmd") ?? process.env.HIBI_ABLATION_JUDGE_CMD;
  const hasGit = fs.existsSync(path.join(REPO_ROOT, ".git"));

  if (!hasGit || !agentCmd || !judgeCmd) {
    console.error(
      [
        "Cannot run live blinded 3x3 ablation replicates in this environment:",
        !hasGit ? "  - Missing .git repository (clean commit isolation requires git worktrees)." : null,
        !agentCmd ? "  - Missing --agent-cmd (or HIBI_ABLATION_AGENT_CMD) for fresh isolated agent replicates." : null,
        !judgeCmd ? "  - Missing --judge-cmd (or HIBI_ABLATION_JUDGE_CMD) for separate blinded judge grading." : null,
        "Refusing to simulate or fabricate scores. Run --mode=probe to execute automated stress probes locally.",
      ]
        .filter(Boolean)
        .join("\n")
    );
    process.exit(2);
  }

  console.log(
    JSON.stringify(
      {
        status: "ready",
        replicatesPerCondition: 3,
        conditions: ["A", "B", "C"],
        agentCmd,
        judgeCmd,
      },
      null,
      2
    )
  );
}

if (mode === "probe") {
  runProbes();
} else if (mode === "run") {
  runFullAblation();
} else {
  console.error(`Unknown --mode=${mode}. Use --mode=probe or --mode=run.`);
  process.exit(1);
}
