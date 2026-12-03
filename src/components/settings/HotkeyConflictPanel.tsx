import { AlertTriangle, ArrowLeftRight, Lock, Replace, ShieldAlert, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";
import type {
  HotkeyAuditSummary,
  HotkeyConflictIssue,
  HotkeyRecordingGate,
  HotkeySuggestion,
} from "@/lib/settings/hotkeyConflicts";
import type { HotKeyField } from "@/types/hibi";

interface HotkeyConflictSummaryBannerProps {
  audit: HotkeyAuditSummary;
  onJumpToFirstConflict: () => void;
}

export function HotkeyConflictSummaryBanner({
  audit,
  onJumpToFirstConflict,
}: HotkeyConflictSummaryBannerProps) {
  const { t } = useI18n();
  if (audit.blockingErrorCount === 0 && audit.warningCount === 0) return null;

  const hasError = audit.blockingErrorCount > 0;
  const parts: string[] = [];
  if (audit.blockingErrorCount > 0) {
    parts.push(`${t("common.error")}: ${audit.blockingErrorCount}`);
  }
  if (audit.warningCount > 0) {
    parts.push(`${t("common.warning")}: ${audit.warningCount}`);
  }

  return (
    <div
      role="status"
      data-testid="hotkey-conflict-summary"
      data-blocking-errors={audit.blockingErrorCount}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs ${
        hasError
          ? "border-[var(--hibi-danger)]/45 bg-[var(--hibi-danger)]/10 text-[var(--hibi-text)]"
          : "border-[var(--hibi-warning)]/45 bg-[var(--hibi-warning)]/10 text-[var(--hibi-text)]"
      }`}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        {hasError ? (
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hibi-danger)]" />
        ) : (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hibi-warning)]" />
        )}
        <div className="min-w-0 space-y-0.5">
          <div className="font-semibold tabular-nums text-[var(--hibi-text)]">
            {parts.join(" · ")}
          </div>
          <p className="text-[11.5px] leading-relaxed text-[var(--hibi-text-muted)]">
            {hasError ? t("settings.hotkey_dup_desc") : t("settings.hotkey_warn_desc")}
          </p>
        </div>
      </div>

      <Button
        size="sm"
        variant="secondary"
        data-testid="hotkey-jump-conflict-btn"
        onClick={onJumpToFirstConflict}
      >
        {t("settings.hotkey_jump")}
      </Button>
    </div>
  );
}

interface HotkeyConflictModalNoticeProps {
  issues: readonly HotkeyConflictIssue[];
  gate: HotkeyRecordingGate;
  currentAssignedCode: number;
  suggestions: readonly HotkeySuggestion[];
  warningAcknowledged: boolean;
  blockedAttemptCount: number;
  onToggleWarningAcknowledge: (checked: boolean) => void;
  onReplace: () => void;
  onSwap: (conflictingField: HotKeyField) => void;
  onApplySuggestion: (code: number, display: string) => void;
}

export function HotkeyConflictModalNotice({
  issues,
  gate,
  currentAssignedCode,
  suggestions,
  warningAcknowledged,
  blockedAttemptCount,
  onToggleWarningAcknowledge,
  onReplace,
  onSwap,
  onApplySuggestion,
}: HotkeyConflictModalNoticeProps) {
  const { t } = useI18n();
  if (issues.length === 0) return null;

  const hasHardBlock = gate.hasHardBlock;
  const reassignableIssue = issues.find(
    (i) => i.kind === "duplicate" || i.kind === "double-tap-overlap"
  );
  const hasExternalHardBlock = issues.some(
    (i) => i.blocking && i.kind !== "duplicate" && i.kind !== "double-tap-overlap"
  );
  const canReplace = Boolean(reassignableIssue) && !hasExternalHardBlock;
  const canSwap =
    canReplace &&
    reassignableIssue?.conflictingFields.length === 1 &&
    currentAssignedCode !== 0;
  const swapTargetField = reassignableIssue?.conflictingFields[0];

  return (
    <div
      role="alert"
      aria-live={blockedAttemptCount > 0 ? "assertive" : "polite"}
      data-testid="hotkey-modal-conflict"
      data-conflict-severity={hasHardBlock ? "error" : "warning"}
      data-recording-blocked={gate.canCommit ? "false" : "true"}
      className={`space-y-2.5 rounded-xl border p-3 text-xs transition-shadow ${
        hasHardBlock
          ? "border-[var(--hibi-danger)]/55 bg-[var(--hibi-danger)]/10"
          : "border-[var(--hibi-warning)]/55 bg-[var(--hibi-warning)]/10"
      } ${
        blockedAttemptCount > 0 && !gate.canCommit
          ? hasHardBlock
            ? "ring-2 ring-[var(--hibi-danger)]/60"
            : "ring-2 ring-[var(--hibi-warning)]/60"
          : ""
      }`}
    >
      {!gate.canCommit ? (
        <div
          data-testid="hotkey-blocked-header"
          className={`flex items-center gap-1.5 text-[11.5px] font-semibold ${
            hasHardBlock ? "text-[var(--hibi-danger)]" : "text-[var(--hibi-warning)]"
          }`}
        >
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>{t("settings.hotkey_blocked_title")}</span>
        </div>
      ) : null}

      <div className="space-y-1.5">
        {issues.map((issue, idx) => (
          <div key={`${issue.kind}-${idx}`} className="flex items-start gap-2">
            {issue.severity === "error" ? (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--hibi-danger)]" />
            ) : (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--hibi-warning)]" />
            )}
            <div className="min-w-0 leading-snug">
              <span
                className={`font-semibold ${
                  issue.severity === "error"
                    ? "text-[var(--hibi-danger)]"
                    : "text-[var(--hibi-warning)]"
                }`}
              >
                {issue.severity === "error" ? `${t("common.error")}: ` : `${t("common.warning")}: `}
              </span>
              <span className="text-[var(--hibi-text)]">{issue.message}</span>
            </div>
          </div>
        ))}
      </div>

      {!gate.canCommit ? (
        <p className="text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
          {t("settings.hotkey_blocked_hint")}
        </p>
      ) : null}

      {gate.canOverrideWarning ? (
        <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--hibi-warning)]/35 bg-[var(--hibi-surface)]/70 px-2.5 py-2 text-[11.5px] text-[var(--hibi-text)]">
          <input
            type="checkbox"
            data-testid="hotkey-override-warning-checkbox"
            checked={warningAcknowledged}
            onChange={(e) => onToggleWarningAcknowledge(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--hibi-accent)]"
          />
          <span className="leading-snug">{t("settings.hotkey_override_warning")}</span>
        </label>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {canReplace ? (
          <Button
            size="sm"
            variant="secondary"
            data-testid="hotkey-resolve-replace"
            onClick={onReplace}
          >
            <Replace className="h-3.5 w-3.5" />
            <span>{t("settings.hotkey_replace")}</span>
          </Button>
        ) : null}

        {canSwap && swapTargetField ? (
          <Button
            size="sm"
            variant="secondary"
            data-testid="hotkey-resolve-swap"
            onClick={() => onSwap(swapTargetField)}
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span>{t("settings.hotkey_swap")}</span>
          </Button>
        ) : null}

        {suggestions.map((suggestion, idx) => (
          <Button
            key={suggestion.code}
            size="sm"
            variant="secondary"
            data-testid={idx === 0 ? "hotkey-resolve-suggest" : `hotkey-resolve-suggest-${idx}`}
            data-suggestion-code={suggestion.code}
            onClick={() => onApplySuggestion(suggestion.code, suggestion.display)}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{t("settings.hotkey_use_suggestion", { display: suggestion.display })}</span>
          </Button>
        ))}
      </div>
    </div>
  );
}
