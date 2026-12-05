import { useMemo, useState } from "react";
import {
  Check,
  Code2,
  Crosshair,
  KeyRound,
  Monitor,
  Pencil,
  Plus,
  Search,
  Shield,
  ShieldBan,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  POPUP_BLOCKLIST_PRESETS,
  addBlocklistRule,
  applyPresetPack,
  countPresetPackMatches,
  evaluatePopupTriggers,
  removePresetPack,
  type BlocklistPresetId,
} from "@/lib/popup/blocklistEngine";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/lib/i18n/useI18n";
import type { ExceptionRule, ExceptionsOptions } from "@/types/hibi";

export interface PopupBlocklistPanelProps {
  exceptions: ExceptionsOptions;
  useSmartDetection: boolean;
  onChangeExceptions: (next: ExceptionsOptions) => void;
  onChangeSmartDetection: (enabled: boolean) => void;
  onOpenRuleEditor: (edit: { idx: number; prog: string; cls: string }) => void;
  onToast: (title: string, detail?: string, variant?: "success" | "info" | "error") => void;
  pageResetButton?: React.ReactNode;
}

const PRESET_ICONS: Record<BlocklistPresetId, typeof KeyRound> = {
  "password-managers": KeyRound,
  terminals: Terminal,
  ides: Code2,
  "remote-desktop": Monitor,
};

const QUICK_TEST_SAMPLES = ["1password.exe", "wt.exe", "keepassxc.exe", "chrome.exe"] as const;

export function PopupBlocklistPanel({
  exceptions,
  useSmartDetection,
  onChangeExceptions,
  onChangeSmartDetection,
  onOpenRuleEditor,
  onToast,
  pageResetButton,
}: PopupBlocklistPanelProps) {
  const { t } = useI18n();
  const [quickExe, setQuickExe] = useState("");
  const [quickCls, setQuickCls] = useState("");
  const [filterQuery, setFilterQuery] = useState("");
  const [testExe, setTestExe] = useState("1password.exe");
  const [testCls, setTestCls] = useState("");

  const isBlocklistMode = exceptions.DisabledMode !== false;
  const blockCtrlCC = exceptions.BlockCtrlCC !== false;
  const blockMouseSelection = exceptions.BlockMouseSelection !== false;
  const activeRules = isBlocklistMode ? exceptions.Disabled : exceptions.Enabled;

  const updateActiveList = (nextList: ExceptionRule[]) => {
    if (isBlocklistMode) {
      onChangeExceptions({ ...exceptions, Disabled: nextList });
    } else {
      onChangeExceptions({ ...exceptions, Enabled: nextList });
    }
  };

  const filteredRules = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return activeRules
      .map((rule, index) => ({ rule, index }))
      .filter(({ rule }) => {
        if (!q) return true;
        return (
          rule[0].toLowerCase().includes(q) ||
          rule[1].toLowerCase().includes(q)
        );
      });
  }, [activeRules, filterQuery]);

  const testDecision = useMemo(
    () => evaluatePopupTriggers(testExe, testCls, exceptions),
    [exceptions, testCls, testExe]
  );

  const handleQuickAdd = () => {
    const res = addBlocklistRule(activeRules, quickExe, quickCls);
    if (!res.added) {
      onToast(t("popup_blocklist.duplicate_or_empty"), "", "info");
      return;
    }
    updateActiveList(res.rules);
    setQuickExe("");
    setQuickCls("");
    onToast(t("popup_blocklist.rule_added"), quickExe.trim() || quickCls.trim(), "success");
  };

  const handleTogglePreset = (packId: BlocklistPresetId, allActive: boolean) => {
    if (allActive) {
      const res = removePresetPack(activeRules, packId);
      updateActiveList(res.rules);
      onToast(
        t("popup_blocklist.preset_removed_title"),
        t("popup_blocklist.preset_count_detail", { count: res.removedCount }),
        "info"
      );
    } else {
      const res = applyPresetPack(activeRules, packId);
      updateActiveList(res.rules);
      onToast(
        t("popup_blocklist.preset_applied_title"),
        t("popup_blocklist.preset_count_detail", { count: res.addedCount }),
        "success"
      );
    }
  };

  return (
    <div data-testid="popup-blocklist-panel" className="space-y-4 pb-16">
      {/* Header + Mode Switcher */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-base font-semibold tracking-tight text-[var(--hibi-text)]">
            {t("popup_blocklist.title")}
          </h3>
          <p className="text-xs text-[var(--hibi-text-muted)]">
            {t("popup_blocklist.subtitle")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pageResetButton}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => onOpenRuleEditor({ idx: -1, prog: "", cls: "" })}
          >
            <Crosshair className="h-3.5 w-3.5" />
            <span>{t("popup_blocklist.inspect_window_btn")}</span>
          </Button>
        </div>
      </div>

      {/* Mode Selection: Blocklist vs Allowlist */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <button
          type="button"
          data-testid="blocklist-mode-disabled"
          aria-pressed={isBlocklistMode}
          onClick={() => onChangeExceptions({ ...exceptions, DisabledMode: true })}
          className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-start transition-colors ${
            isBlocklistMode
              ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]/55"
              : "border-[var(--hibi-border)] bg-[var(--hibi-surface)] hover:border-[var(--hibi-border-strong)]"
          }`}
        >
          <ShieldBan
            className={`mt-0.5 h-4 w-4 shrink-0 ${
              isBlocklistMode ? "text-[var(--hibi-accent-text)]" : "text-[var(--hibi-text-muted)]"
            }`}
          />
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-semibold text-[var(--hibi-text)]">
              {t("popup_blocklist.mode_blocklist_title")}
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
              {t("popup_blocklist.mode_blocklist_desc")}
            </p>
          </div>
        </button>

        <button
          type="button"
          data-testid="blocklist-mode-enabled"
          aria-pressed={!isBlocklistMode}
          onClick={() => onChangeExceptions({ ...exceptions, DisabledMode: false })}
          className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-start transition-colors ${
            !isBlocklistMode
              ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]/55"
              : "border-[var(--hibi-border)] bg-[var(--hibi-surface)] hover:border-[var(--hibi-border-strong)]"
          }`}
        >
          <ShieldCheck
            className={`mt-0.5 h-4 w-4 shrink-0 ${
              !isBlocklistMode ? "text-[var(--hibi-accent-text)]" : "text-[var(--hibi-text-muted)]"
            }`}
          />
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-semibold text-[var(--hibi-text)]">
              {t("popup_blocklist.mode_allowlist_title")}
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
              {t("popup_blocklist.mode_allowlist_desc")}
            </p>
          </div>
        </button>
      </div>

      {/* Trigger Scope Controls */}
      <div className="divide-y divide-[var(--hibi-border)] overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-[var(--hibi-text)]">
              {t("popup_blocklist.scope_ctrl_cc_label")}
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              {t("popup_blocklist.scope_ctrl_cc_desc")}
            </p>
          </div>
          <Switch
            aria-label={t("popup_blocklist.scope_ctrl_cc_label")}
            checked={blockCtrlCC}
            onCheckedChange={(v) => onChangeExceptions({ ...exceptions, BlockCtrlCC: v })}
          />
        </div>

        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-[var(--hibi-text)]">
              {t("popup_blocklist.scope_mouse_label")}
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              {t("popup_blocklist.scope_mouse_desc")}
            </p>
          </div>
          <Switch
            aria-label={t("popup_blocklist.scope_mouse_label")}
            checked={blockMouseSelection}
            onCheckedChange={(v) => onChangeExceptions({ ...exceptions, BlockMouseSelection: v })}
          />
        </div>

        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-[var(--hibi-text)]">
              {t("ui_settings.habilitar_deteccao_inteligente")}
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              {t("popup_blocklist.smart_detection_desc")}
            </p>
          </div>
          <Switch
            aria-label={t("ui_settings.habilitar_deteccao_inteligente")}
            checked={useSmartDetection}
            onCheckedChange={onChangeSmartDetection}
          />
        </div>
      </div>

      {/* One-Click Curated Protection Packs (shown in Blocklist Mode) */}
      {isBlocklistMode ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-[var(--hibi-text)]">
              {t("popup_blocklist.presets_heading")}
            </h4>
            <span className="text-[11px] text-[var(--hibi-text-muted)]">
              {t("popup_blocklist.presets_hint")}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {POPUP_BLOCKLIST_PRESETS.map((pack) => {
              const Icon = PRESET_ICONS[pack.id];
              const counts = countPresetPackMatches(activeRules, pack.id);
              const allActive = counts.active === counts.total && counts.total > 0;
              return (
                <div
                  key={pack.id}
                  data-testid={`blocklist-preset-${pack.id}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--hibi-text)]">
                        {t(pack.titleKey)}
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                        {t(pack.descKey)}
                      </p>
                      <div className="mt-1 font-mono text-[10.5px] tabular-nums text-[var(--hibi-text-muted)]">
                        {counts.active}/{counts.total} {t("popup_blocklist.active_rules_unit")}
                      </div>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={allActive ? "secondary" : "primary"}
                    data-testid={`blocklist-preset-btn-${pack.id}`}
                    onClick={() => handleTogglePreset(pack.id, allActive)}
                  >
                    {allActive ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        <span>{t("popup_blocklist.preset_remove")}</span>
                      </>
                    ) : (
                      <span>{t("popup_blocklist.preset_apply")}</span>
                    )}
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Quick Add Rule + Searchable List */}
      <div className="overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        <div className="space-y-2.5 border-b border-[var(--hibi-border)] bg-[var(--hibi-bg)]/45 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={quickExe}
              data-testid="blocklist-add-exe-input"
              onChange={(e) => setQuickExe(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleQuickAdd();
              }}
              placeholder={t("popup_blocklist.add_exe_placeholder")}
              aria-label={t("popup_blocklist.add_exe_placeholder")}
              className="h-8 min-w-[180px] flex-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/75 outline-none focus:border-[var(--hibi-accent)]"
            />
            <input
              type="text"
              value={quickCls}
              data-testid="blocklist-add-cls-input"
              onChange={(e) => setQuickCls(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleQuickAdd();
              }}
              placeholder={t("popup_blocklist.add_cls_placeholder")}
              aria-label={t("popup_blocklist.add_cls_placeholder")}
              className="h-8 min-w-[160px] flex-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/75 outline-none focus:border-[var(--hibi-accent)]"
            />
            <Button
              type="button"
              size="sm"
              variant="primary"
              data-testid="blocklist-add-btn"
              onClick={handleQuickAdd}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t("common.add")}</span>
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex min-w-[200px] flex-1 items-center sm:max-w-xs">
              <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder={t("popup_blocklist.filter_placeholder")}
                aria-label={t("popup_blocklist.filter_placeholder")}
                className="h-7 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-7 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/75 outline-none focus:border-[var(--hibi-accent)]"
              />
              {filterQuery ? (
                <button
                  type="button"
                  aria-label={t("common.clear")}
                  onClick={() => setFilterQuery("")}
                  className="absolute end-2 cursor-pointer text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            <span className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
              {t("popup_blocklist.total_rules_count", { count: activeRules.length })}
            </span>
          </div>
        </div>

        <div className="max-h-64 divide-y divide-[var(--hibi-border)] overflow-y-auto hibi-scroll">
          {filteredRules.length === 0 ? (
            <div className="p-6 text-center text-xs text-[var(--hibi-text-muted)]">
              {t("popup_blocklist.empty_list")}
            </div>
          ) : (
            filteredRules.map(({ rule, index }) => (
              <div
                key={`${rule[0]}-${rule[1]}-${index}`}
                className="flex min-h-[40px] items-center justify-between gap-2 px-4 py-2 text-xs hover:bg-[var(--hibi-elevated)]/40"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 font-mono">
                  <span className="font-medium text-[var(--hibi-text)]">
                    {rule[0] || t("ui_settings.todos_wildcard")}
                  </span>
                  <span aria-hidden="true" className="text-[var(--hibi-text-muted)]">
                    ·
                  </span>
                  <span className="text-[11px] text-[var(--hibi-text-muted)]">
                    {rule[1] || t("ui_settings.todas_as_classes_wildcard")}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("ui_settings.editar_excecao")}
                    onClick={() => onOpenRuleEditor({ idx: index, prog: rule[0], cls: rule[1] })}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("common.remove")}
                    onClick={() => {
                      const next = activeRules.filter((_, i) => i !== index);
                      updateActiveList(next);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Live Rule Tester */}
      <div
        data-testid="blocklist-rule-tester"
        className="space-y-2.5 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-[var(--hibi-accent-text)]" />
            <span className="text-xs font-semibold text-[var(--hibi-text)]">
              {t("popup_blocklist.tester_title")}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {QUICK_TEST_SAMPLES.map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => {
                  setTestExe(sample);
                  setTestCls("");
                }}
                className="cursor-pointer rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
              >
                {sample}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input
            type="text"
            value={testExe}
            data-testid="blocklist-test-exe-input"
            onChange={(e) => setTestExe(e.target.value)}
            placeholder="1password.exe"
            aria-label={t("popup_blocklist.tester_exe_aria")}
            className="h-8 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
          <input
            type="text"
            value={testCls}
            onChange={(e) => setTestCls(e.target.value)}
            placeholder={t("popup_blocklist.tester_cls_placeholder")}
            aria-label={t("popup_blocklist.tester_cls_placeholder")}
            className="h-8 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div
          data-testid="blocklist-test-result"
          className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[var(--hibi-border)] pt-2.5 text-xs"
        >
          <span className="inline-flex items-center gap-1.5">
            <span className="text-[var(--hibi-text-muted)]">Ctrl+C+C:</span>
            <strong
              data-testid="blocklist-verdict-ctrlcc"
              className={testDecision.ctrlCCAllowed ? "text-emerald-400" : "text-rose-400"}
            >
              {testDecision.ctrlCCAllowed
                ? t("popup_blocklist.verdict_allowed")
                : t("popup_blocklist.verdict_blocked")}
            </strong>
          </span>

          <span className="inline-flex items-center gap-1.5">
            <span className="text-[var(--hibi-text-muted)]">{t("popup_blocklist.mouse_trigger_label")}:</span>
            <strong
              data-testid="blocklist-verdict-mouse"
              className={testDecision.mouseSelectionAllowed ? "text-emerald-400" : "text-rose-400"}
            >
              {testDecision.mouseSelectionAllowed
                ? t("popup_blocklist.verdict_allowed")
                : t("popup_blocklist.verdict_blocked")}
            </strong>
          </span>

          {testDecision.matchedRule ? (
            <span className="font-mono text-[11px] text-[var(--hibi-text-muted)]">
              {t("popup_blocklist.matched_rule_label")}:{" "}
              {testDecision.matchedRule[0] || "*"}
              {testDecision.matchedRule[1] ? ` (${testDecision.matchedRule[1]})` : ""}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
