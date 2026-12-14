import test from "node:test";
import assert from "node:assert/strict";
import { buildTransformPrompts, runLocalTextTransform } from "@/lib/textTransform";
import {
  DEFAULT_WRITING_HOTKEY_CODE,
  actionToRewriteStyle,
  clampRestoreDelayMs,
  computeDiffStats,
  computeWordDiff,
  executeWithClipboardPreservation,
  pushWritingHistory,
  type WritingHistoryEntry,
} from "./writingAssistantEngine";

test("DEFAULT_WRITING_HOTKEY_CODE encodes Ctrl+Alt+R (0x0352)", () => {
  assert.equal(DEFAULT_WRITING_HOTKEY_CODE, 0x0352);
  assert.equal(actionToRewriteStyle("translate"), null);
  assert.equal(actionToRewriteStyle("grammar"), "grammar");
  assert.equal(actionToRewriteStyle("technical"), "technical");
  assert.equal(clampRestoreDelayMs(10), 50);
  assert.equal(clampRestoreDelayMs(1500), 800);
});

test("textTransform grammar and technical styles produce distinct outputs and LLM prompts", () => {
  const grammarPrompt = buildTransformPrompts({
    text: "i dont think teh build works",
    mode: "rewrite",
    rewriteStyle: "grammar",
  });
  assert.ok(grammarPrompt.systemPrompt.includes("grammar, spelling, punctuation"));

  const techPrompt = buildTransformPrompts({
    text: "the app crashes and gets slow",
    mode: "rewrite",
    rewriteStyle: "technical",
  });
  assert.ok(techPrompt.systemPrompt.includes("TECHNICAL / ENGINEERING"));

  const fixedEn = runLocalTextTransform({
    text: "i dont think teh teh release will work untill we seperate it",
    mode: "rewrite",
    rewriteStyle: "grammar",
  });
  assert.ok(fixedEn.includes("I don't think the release will work until we separate it."));

  const fixedPt = runLocalTextTransform({
    text: "vc nao precisa revisar a aplicacao hj pq ja esta pronta",
    mode: "rewrite",
    rewriteStyle: "grammar",
  });
  assert.ok(fixedPt.includes("não"));
  assert.ok(fixedPt.includes("aplicação"));
  assert.ok(fixedPt.includes("porque"));

  const technical = runLocalTextTransform({
    text: "the app crashes right now and gets slow when it saves a bunch of things",
    mode: "rewrite",
    rewriteStyle: "technical",
  });
  assert.ok(technical.includes("terminates unexpectedly"));
  assert.ok(technical.includes("high-latency"));
  assert.ok(technical.includes("persists"));
});

test("computeWordDiff and computeDiffStats highlight word-level additions and removals", () => {
  const tokens = computeWordDiff(
    "i dont think teh build works",
    "I don't think the build works."
  );
  assert.ok(tokens.some((tok) => tok.kind === "removed" && tok.value.includes("teh")));
  assert.ok(tokens.some((tok) => tok.kind === "added" && tok.value.includes("the")));
  assert.ok(tokens.some((tok) => tok.kind === "equal" && tok.value.includes("think")));

  const stats = computeDiffStats(tokens);
  assert.ok(stats.addedWords >= 3);
  assert.ok(stats.removedWords >= 3);
  assert.ok(stats.changedPercent > 0 && stats.changedPercent <= 100);

  const identical = computeWordDiff("Same text.", "Same text.");
  assert.deepEqual(identical, [{ kind: "equal", value: "Same text." }]);
});

test("executeWithClipboardPreservation pastes text and restores previous clipboard safely", async () => {
  let clipboard = "original-clipboard-secret";
  let pasteCount = 0;
  let sleptMs = 0;

  const res = await executeWithClipboardPreservation(
    "Rewritten formal text.",
    { preserveClipboard: true, restoreDelayMs: 140 },
    {
      readClipboard: async () => clipboard,
      writeClipboard: async (val) => {
        clipboard = val;
        return true;
      },
      paste: async () => {
        pasteCount++;
        assert.equal(clipboard, "Rewritten formal text.");
      },
      sleep: async (ms) => {
        sleptMs = ms;
      },
    }
  );

  assert.equal(res.pasted, true);
  assert.equal(res.clipboardRestored, true);
  assert.equal(res.previousClipboardLength, "original-clipboard-secret".length);
  assert.equal(pasteCount, 1);
  assert.equal(sleptMs, 140);
  assert.equal(clipboard, "original-clipboard-secret");
});

test("executeWithClipboardPreservation does not overwrite if user copied new content during restore wait", async () => {
  let clipboard = "old-value";
  const res = await executeWithClipboardPreservation(
    "Pasted replacement",
    { preserveClipboard: true, restoreDelayMs: 120 },
    {
      readClipboard: async () => clipboard,
      writeClipboard: async (val) => {
        clipboard = val;
        return true;
      },
      paste: async () => {
        // Simulate user copying something else immediately after paste
        clipboard = "user-copied-newer-text";
      },
      sleep: async () => {},
    }
  );

  assert.equal(res.pasted, true);
  assert.equal(res.clipboardRestored, false);
  assert.equal(clipboard, "user-copied-newer-text");
});

test("pushWritingHistory prepends newest entry, deduplicates by id, and enforces cap", () => {
  let list: WritingHistoryEntry[] = [];
  for (let i = 1; i <= 4; i++) {
    list = pushWritingHistory(
      list,
      {
        id: `id-${i}`,
        timestamp: i * 1000,
        action: "formal",
        original: `orig-${i}`,
        result: `res-${i}`,
        engineLabel: "Hibi Local",
        latencyMs: 2,
        clipboardRestored: true,
        targetKind: "dom",
      },
      3
    );
  }
  assert.equal(list.length, 3);
  assert.equal(list[0].id, "id-4");
  assert.equal(list[2].id, "id-2");
});
