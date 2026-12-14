import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  ArrowRightLeft,
  Briefcase,
  Check,
  CheckCheck,
  ClipboardCheck,
  Code2,
  Copy,
  History,
  Languages,
  MessageCircle,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Undo2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import { invoke, isTauriRuntime } from "@/lib/tauri";
import { CAP_TRANSLATE } from "@/types/hibi";
import {
  WRITING_ACTION_ORDER,
  computeDiffStats,
  computeWordDiff,
  loadWritingAssistantSettings,
  loadWritingHistory,
  pushWritingHistory,
  saveWritingAssistantSettings,
  saveWritingHistory,
  type WritingAction,
  type WritingAssistantSettings,
  type WritingHistoryEntry,
} from "@/lib/writing/writingAssistantEngine";
import {
  WRITING_SAMPLE_PRESETS,
  applyInPlaceDomReplacement,
  type ActiveSelectionTarget,
} from "@/lib/writing/writingAssistantDom";
import { runWritingAction } from "@/lib/writing/writingAssistantRunner";

export interface WritingAssistantSeed {
  text: string;
  target: ActiveSelectionTarget | null;
  fromSystemHotkey: boolean;
  nonce: number;
}

const ACTION_ICONS: Record<WritingAction, ComponentType<{ className?: string }>> = {
  translate: Languages,
  grammar: CheckCheck,
  formal: Briefcase,
  casual: MessageCircle,
  technical: Code2,
  concise: Minimize2,
};

export function WritingAssistantOverlay() {
  const { t } = useI18n();
  const open = useHibiStore((s) => s.writingAssistantOpen);
  const seed = useHibiStore((s) => s.writingAssistantSeed);
  const closeWritingAssistant = useHibiStore((s) => s.closeWritingAssistant);
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const showToast = useHibiStore((s) => s.showToast);

  const [settings, setSettings] = useState<WritingAssistantSettings>(() =>
    loadWritingAssistantSettings()
  );
  const [action, setAction] = useState<WritingAction>(() => settings.defaultAction);
  const [sourceText, setSourceText] = useState<string>("");
  const [resultText, setResultText] = useState<string>("");
  const [engineLabel, setEngineLabel] = useState<string>("");
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [historyOpen, setHistoryOpen] = useState<boolean>(false);
  const [history, setHistory] = useState<WritingHistoryEntry[]>(() => loadWritingHistory());
  const [lastUndoAvailable, setLastUndoAvailable] = useState<boolean>(false);

  const activeTargetRef = useRef<ActiveSelectionTarget | null>(null);
  const fromSystemHotkeyRef = useRef<boolean>(false);
  const undoFnRef = useRef<(() => boolean) | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sourceAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const translationServiceId = useMemo(() => {
    const active = options?.General?.ActiveServices ?? [];
    if (active.length > 0) return active[0];
    const first = (boot?.services ?? []).find((s) => (s.capabilities & CAP_TRANSLATE) !== 0);
    return first?.id ?? 1;
  }, [boot?.services, options?.General?.ActiveServices]);

  const updateSettings = useCallback((patch: Partial<WritingAssistantSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveWritingAssistantSettings(next);
      return next;
    });
  }, []);

  const executeTransform = useCallback(
    async (nextAction: WritingAction, textToTransform: string, targetLangOverride?: number) => {
      const clean = textToTransform.trim();
      if (!clean) {
        setResultText("");
        setEngineLabel("");
        setLatencyMs(null);
        setErrorMsg(null);
        return;
      }

      if (abortRef.current) {
        abortRef.current.abort();
      }
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setIsProcessing(true);
      setErrorMsg(null);

      try {
        const res = await runWritingAction({
          action: nextAction,
          text: clean,
          fromLangId: 1,
          toLangId: targetLangOverride ?? settings.translateTargetLangId,
          translationServiceId,
          aiServices: options?.AiServices?.services ?? [],
          signal: ctrl.signal,
          onStreamProgress: (partial, ttftMs) => {
            if (ctrl.signal.aborted) return;
            setResultText(partial);
            setLatencyMs(ttftMs);
          },
        });
        if (ctrl.signal.aborted) return;
        setResultText(res.output);
        setEngineLabel(res.engineLabel);
        setLatencyMs(res.latencyMs);
      } catch (err: unknown) {
        if (ctrl.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
      } finally {
        if (abortRef.current === ctrl) {
          setIsProcessing(false);
        }
      }
    },
    [options?.AiServices?.services, settings.translateTargetLangId, translationServiceId]
  );

  // Hydrate whenever overlay opens with a fresh seed
  useEffect(() => {
    if (!open) {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      return;
    }

    const freshSettings = loadWritingAssistantSettings();
    setSettings(freshSettings);
    setAction(freshSettings.defaultAction);
    setErrorMsg(null);
    setCopied(false);

    activeTargetRef.current = seed?.target ?? null;
    fromSystemHotkeyRef.current = Boolean(seed?.fromSystemHotkey);

    const initialText = seed?.text ?? "";
    setSourceText(initialText);
    if (initialText.trim()) {
      void executeTransform(freshSettings.defaultAction, initialText, freshSettings.translateTargetLangId);
    } else {
      setResultText("");
      setEngineLabel("");
      setLatencyMs(null);
      window.setTimeout(() => sourceAreaRef.current?.focus(), 40);
    }
  }, [executeTransform, open, seed]);

  const handleSelectAction = useCallback(
    (nextAction: WritingAction) => {
      setAction(nextAction);
      updateSettings({ defaultAction: nextAction });
      if (sourceText.trim()) {
        void executeTransform(nextAction, sourceText);
      }
    },
    [executeTransform, sourceText, updateSettings]
  );

  const handleLoadSample = useCallback(
    (presetIndex: number) => {
      const preset = WRITING_SAMPLE_PRESETS[presetIndex];
      if (!preset) return;
      activeTargetRef.current = null;
      fromSystemHotkeyRef.current = false;
      setSourceText(preset.text);
      setAction(preset.defaultAction);
      void executeTransform(preset.defaultAction, preset.text);
    },
    [executeTransform]
  );

  const recordHistory = useCallback(
    (entry: Omit<WritingHistoryEntry, "id" | "timestamp">) => {
      const nextEntry: WritingHistoryEntry = {
        ...entry,
        id: `wa-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
      };
      setHistory((prev) => {
        const updated = pushWritingHistory(prev, nextEntry, 25);
        saveWritingHistory(updated);
        return updated;
      });
    },
    []
  );

  const handleApplyInPlace = useCallback(async () => {
    const finalOutput = resultText.trim();
    if (!finalOutput) return;

    const target = activeTargetRef.current;

    // 1. Live DOM <textarea>/<input>/contenteditable selection -> zero-clipboard direct replace!
    if (target && (target.kind === "input" || target.kind === "contenteditable")) {
      const domRes = applyInPlaceDomReplacement(target, finalOutput);
      if (domRes.replaced) {
        undoFnRef.current = domRes.undoHandle;
        setLastUndoAvailable(Boolean(domRes.undoHandle));
        recordHistory({
          action,
          original: sourceText.trim(),
          result: finalOutput,
          engineLabel: engineLabel || "Local",
          latencyMs: latencyMs ?? 0,
          clipboardRestored: true,
          targetKind: "dom",
        });
        showToast(
          t("writing_assistant.toast_replaced_dom"),
          t("writing_assistant.toast_clipboard_preserved"),
          "success"
        );
        closeWritingAssistant();
        return;
      }
    }

    // 2. Desktop Tauri external app replacement -> paste + restore previous clipboard!
    if (isTauriRuntime() || fromSystemHotkeyRef.current) {
      const restored = await invoke<boolean>("replace_selection", {
        text: finalOutput,
        hideLabel: "main",
        preserveClipboard: settings.preserveClipboard,
        restoreDelayMs: settings.restoreDelayMs,
      }).catch(() => false);

      recordHistory({
        action,
        original: sourceText.trim(),
        result: finalOutput,
        engineLabel: engineLabel || "Local",
        latencyMs: latencyMs ?? 0,
        clipboardRestored: Boolean(restored),
        targetKind: "system",
      });
      showToast(
        t("writing_assistant.toast_replaced_system"),
        settings.preserveClipboard
          ? t("writing_assistant.toast_clipboard_preserved")
          : "",
        "success"
      );
      closeWritingAssistant();
      return;
    }

    // 3. Standalone sandbox mode inside overlay -> replace inside source box + keep Undo!
    const prevSource = sourceText;
    setSourceText(finalOutput);
    undoFnRef.current = () => {
      setSourceText(prevSource);
      return true;
    };
    setLastUndoAvailable(true);
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(finalOutput).catch(() => {});
    }
    recordHistory({
      action,
      original: prevSource.trim(),
      result: finalOutput,
      engineLabel: engineLabel || "Local",
      latencyMs: latencyMs ?? 0,
      clipboardRestored: settings.preserveClipboard,
      targetKind: "clipboard",
    });
    showToast(
      t("writing_assistant.toast_replaced_sandbox"),
      t("writing_assistant.toast_ready_to_paste"),
      "success"
    );
  }, [
    action,
    closeWritingAssistant,
    engineLabel,
    latencyMs,
    recordHistory,
    resultText,
    settings.preserveClipboard,
    settings.restoreDelayMs,
    showToast,
    sourceText,
    t,
  ]);

  const handleUndoLast = useCallback(() => {
    const fn = undoFnRef.current;
    if (!fn) return;
    if (fn()) {
      undoFnRef.current = null;
      setLastUndoAvailable(false);
      showToast(t("writing_assistant.toast_undone"), "", "info");
    }
  }, [showToast, t]);

  const handleCopyResult = useCallback(async () => {
    const clean = resultText.trim();
    if (!clean) return;
    try {
      await navigator.clipboard.writeText(clean);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      showToast(t("writing_assistant.copy_failed"), "", "error");
    }
  }, [resultText, showToast, t]);

  // Keyboard shortcuts inside overlay: Esc closes, Ctrl+Enter applies, 1-6 picks action
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeWritingAssistant();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        void handleApplyInPlace();
        return;
      }
      const activeTag = document.activeElement?.tagName.toLowerCase();
      if (activeTag !== "textarea" && activeTag !== "input" && activeTag !== "select") {
        const num = Number(e.key);
        if (num >= 1 && num <= WRITING_ACTION_ORDER.length) {
          e.preventDefault();
          handleSelectAction(WRITING_ACTION_ORDER[num - 1]);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [closeWritingAssistant, handleApplyInPlace, handleSelectAction, open]);

  const showDiffActive = settings.showWordDiff && action !== "translate";
  const diffTokens = useMemo(
    () => (showDiffActive ? computeWordDiff(sourceText, resultText) : []),
    [resultText, showDiffActive, sourceText]
  );
  const diffStats = useMemo(() => computeDiffStats(diffTokens), [diffTokens]);

  if (!open) return null;

  const targetBadgeLabel =
    activeTargetRef.current?.kind === "input" ||
    activeTargetRef.current?.kind === "contenteditable"
      ? t("writing_assistant.target_dom")
      : fromSystemHotkeyRef.current || isTauriRuntime()
        ? t("writing_assistant.target_system")
        : t("writing_assistant.target_sandbox");

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("writing_assistant.title")}
      data-testid="writing-assistant-overlay"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeWritingAssistant();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)] text-[var(--hibi-text)] shadow-2xl">
        {/* Compact Top Bar */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[var(--hibi-border)] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-7 w-7 items-center justify-center rounded-lg"
              style={{
                background: "var(--hibi-accent-pill-bg)",
                color: "var(--hibi-accent-text)",
              }}
            >
              <Wand2 className="h-4 w-4" />
            </span>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold tracking-tight text-[var(--hibi-text)]">
                {t("writing_assistant.title")}
              </h2>
              <kbd className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--hibi-text-muted)]">
                Ctrl+Alt+R
              </kbd>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {/* Quick-Bar vs Instant Execution Mode */}
            <div className="flex items-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] p-0.5">
              {(["quick-bar", "instant"] as const).map((mode) => {
                const active = settings.executionMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateSettings({ executionMode: mode })}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors"
                    style={
                      active
                        ? {
                            background: "var(--hibi-surface)",
                            color: "var(--hibi-text)",
                          }
                        : { color: "var(--hibi-text-muted)" }
                    }
                  >
                    {mode === "instant" ? (
                      <Zap className="h-3 w-3 text-amber-400" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    <span>
                      {mode === "instant"
                        ? t("writing_assistant.mode_instant")
                        : t("writing_assistant.mode_quickbar")}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Preserve & Restore Clipboard Toggle */}
            <button
              type="button"
              onClick={() =>
                updateSettings({ preserveClipboard: !settings.preserveClipboard })
              }
              aria-pressed={settings.preserveClipboard}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors"
              style={
                settings.preserveClipboard
                  ? {
                      borderColor: "rgba(52, 211, 153, 0.4)",
                      background: "rgba(52, 211, 153, 0.12)",
                      color: "#34D399",
                    }
                  : {
                      borderColor: "var(--hibi-border)",
                      background: "var(--hibi-surface-2)",
                      color: "var(--hibi-text-muted)",
                    }
              }
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{t("writing_assistant.preserve_clipboard")}</span>
            </button>

            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-1 text-[11px] font-medium text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            >
              <History className="h-3.5 w-3.5" />
              <span className="tabular-nums">{history.length}</span>
            </button>

            <button
              type="button"
              onClick={closeWritingAssistant}
              aria-label={t("common.close")}
              className="rounded-lg p-1.5 text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface-2)] hover:text-[var(--hibi-text)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Action Selector Bar (6 Modes + Inline Target Language for Translate) */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {WRITING_ACTION_ORDER.map((act, idx) => {
              const Icon = ACTION_ICONS[act];
              const selected = action === act;
              return (
                <button
                  key={act}
                  type="button"
                  data-testid={`writing-action-${act}`}
                  onClick={() => handleSelectAction(act)}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors"
                  style={
                    selected
                      ? {
                          background: "var(--hibi-accent)",
                          borderColor: "var(--hibi-accent)",
                          color: "#FFFFFF",
                        }
                      : {
                          background: "var(--hibi-surface)",
                          borderColor: "var(--hibi-border)",
                          color: "var(--hibi-text)",
                        }
                  }
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{t(`writing_assistant.action_${act}`)}</span>
                  <span className="ml-0.5 text-[10px] opacity-65">{idx + 1}</span>
                </button>
              );
            })}
          </div>

          {action === "translate" && (
            <div className="flex items-center gap-1.5 text-xs">
              <ArrowRightLeft className="h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
              <select
                aria-label={t("writing_assistant.target_lang")}
                value={settings.translateTargetLangId}
                onChange={(e) => {
                  const nextLang = Number(e.target.value);
                  updateSettings({ translateTargetLangId: nextLang });
                  if (sourceText.trim()) {
                    void executeTransform("translate", sourceText, nextLang);
                  }
                }}
                className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2.5 py-1 text-xs font-medium text-[var(--hibi-text)] outline-none"
              >
                {(boot?.languages ?? [])
                  .filter((l) => l.id > 1)
                  .map((lang) => (
                    <option
                      key={lang.id}
                      value={lang.id}
                      className="bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
                    >
                      {lang.name}
                    </option>
                  ))}
              </select>
            </div>
          )}
        </div>

        {/* Main 2-Column Workspace: Original vs Result / Inline Diff */}
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--hibi-border)] overflow-y-auto md:grid-cols-2 md:divide-x md:divide-y-0">
          {/* Left: Source Selection / Live Sandbox */}
          <div className="flex flex-col p-4">
            <div className="mb-2 flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[var(--hibi-text)]">
                {t("writing_assistant.source_label")}
              </span>
              <span className="rounded-md bg-[var(--hibi-surface-2)] px-2 py-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                {targetBadgeLabel}
              </span>
            </div>

            <textarea
              ref={sourceAreaRef}
              data-testid="writing-source-textarea"
              value={sourceText}
              onChange={(e) => setSourceText(e.target.value)}
              placeholder={t("writing_assistant.source_placeholder")}
              rows={7}
              className="hibi-scroll min-h-[170px] w-full flex-1 resize-none rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)] p-3 text-sm leading-relaxed text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
            />

            {/* Quick Run & Sandbox Presets */}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {WRITING_SAMPLE_PRESETS.map((preset, idx) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleLoadSample(idx)}
                    className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-1 text-[11px] font-medium text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
                  >
                    {t(`writing_assistant.sample_${preset.id}`)}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={!sourceText.trim() || isProcessing}
                onClick={() => void executeTransform(action, sourceText)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2.5 py-1 text-xs font-medium text-[var(--hibi-text)] hover:bg-[var(--hibi-surface-3)] disabled:opacity-45"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isProcessing ? "animate-spin" : ""}`} />
                <span>{t("writing_assistant.run_btn")}</span>
              </button>
            </div>
          </div>

          {/* Right: Live Result & Word-Level Diff */}
          <div className="flex flex-col p-4">
            <div className="mb-2 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[var(--hibi-text)]">
                  {t("writing_assistant.result_label")}
                </span>
                {engineLabel && (
                  <span className="text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
                    {engineLabel}
                    {latencyMs !== null ? ` · ${latencyMs}ms` : ""}
                  </span>
                )}
              </div>

              {action !== "translate" && (
                <div className="flex items-center gap-2">
                  {resultText.trim() && showDiffActive && (
                    <span className="text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                      <span className="text-emerald-400">+{diffStats.addedWords}</span>{" "}
                      <span className="text-rose-400">-{diffStats.removedWords}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => updateSettings({ showWordDiff: !settings.showWordDiff })}
                    className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  >
                    {settings.showWordDiff
                      ? t("writing_assistant.view_diff")
                      : t("writing_assistant.view_clean")}
                  </button>
                </div>
              )}
            </div>

            {errorMsg && (
              <div className="mb-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}

            <div
              data-testid="writing-result-preview"
              className="hibi-scroll min-h-[170px] flex-1 overflow-y-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)] p-3 text-sm leading-relaxed text-[var(--hibi-text)]"
            >
              {!resultText.trim() ? (
                <p className="text-xs text-[var(--hibi-text-muted)]">
                  {isProcessing
                    ? t("writing_assistant.processing")
                    : t("writing_assistant.result_placeholder")}
                </p>
              ) : showDiffActive ? (
                <p className="whitespace-pre-wrap break-words">
                  {diffTokens.map((tok, i) => {
                    if (tok.kind === "removed") {
                      return (
                        <del
                          key={i}
                          className="rounded bg-rose-500/15 px-0.5 text-rose-300 line-through decoration-rose-400/70"
                        >
                          {tok.value}
                        </del>
                      );
                    }
                    if (tok.kind === "added") {
                      return (
                        <ins
                          key={i}
                          className="rounded bg-emerald-500/18 px-0.5 font-medium text-emerald-300 no-underline"
                        >
                          {tok.value}
                        </ins>
                      );
                    }
                    return <span key={i}>{tok.value}</span>;
                  })}
                </p>
              ) : (
                <p className="whitespace-pre-wrap break-words">{resultText}</p>
              )}
            </div>

            {/* Action Footer */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!resultText.trim()}
                  onClick={() => void handleCopyResult()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--hibi-text)] hover:bg-[var(--hibi-surface-3)] disabled:opacity-45"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copied ? t("writing_assistant.copied") : t("writing_assistant.copy_btn")}</span>
                </button>

                {lastUndoAvailable && (
                  <button
                    type="button"
                    onClick={handleUndoLast}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--hibi-text)] hover:bg-[var(--hibi-surface-3)]"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                    <span>{t("writing_assistant.undo_btn")}</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                data-testid="writing-apply-replace-btn"
                disabled={!resultText.trim() || isProcessing}
                onClick={() => void handleApplyInPlace()}
                className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45"
                style={{ background: "var(--hibi-accent)" }}
              >
                <ClipboardCheck className="h-4 w-4" />
                <span>{t("writing_assistant.replace_btn")}</span>
                <kbd className="rounded bg-black/25 px-1.5 py-0.5 font-mono text-[10px]">
                  Ctrl+Enter
                </kbd>
              </button>
            </div>
          </div>
        </div>

        {/* Collapsible Recent Replacements History Strip */}
        {historyOpen && (
          <div className="shrink-0 border-t border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-4 py-3">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-[var(--hibi-text)]">
                {t("writing_assistant.history_title")}
              </span>
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setHistory([]);
                    saveWritingHistory([]);
                  }}
                  className="text-[11px] text-[var(--hibi-text-muted)] hover:text-rose-400"
                >
                  {t("writing_assistant.clear_history")}
                </button>
              )}
            </div>
            {history.length === 0 ? (
              <p className="text-xs text-[var(--hibi-text-muted)]">
                {t("writing_assistant.history_empty")}
              </p>
            ) : (
              <div className="grid max-h-36 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                {history.slice(0, 6).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[10px] text-[var(--hibi-text-muted)]">
                        <span className="font-semibold text-[var(--hibi-accent-text)]">
                          {t(`writing_assistant.action_${item.action}`)}
                        </span>
                        <span>· {item.engineLabel}</span>
                        {item.clipboardRestored && (
                          <span className="text-emerald-400">
                            · {t("writing_assistant.clipboard_safe_short")}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[var(--hibi-text)]">{item.result}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSourceText(item.original);
                        setResultText(item.result);
                        setAction(item.action);
                      }}
                      className="shrink-0 rounded border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-0.5 text-[10px] font-medium text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    >
                      {t("writing_assistant.restore_btn")}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
