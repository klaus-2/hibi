import { useMemo, useState } from "react";
import {
  ArrowRight,
  GitBranch,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useI18n } from "@/lib/i18n/useI18n";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { ServiceBadgeIcon } from "@/components/services/ServiceDockBar";
import {
  RECOMMENDED_ROUTE_PRESETS,
  detectSourceLanguageCode,
  findPreferredServiceForPreset,
  langCodesMatch,
  normalizeLangCode,
  resolveEngineForSourceLanguage,
  sanitizeSourceLanguageRoutingConfig,
  upsertSourceLanguageRule,
  type SourceLanguageRoutingConfig,
} from "@/lib/routing/sourceLangRouting";
import type { LanguageInfo, ServiceMeta } from "@/types/hibi";

interface SourceLanguageRoutingPanelProps {
  config: SourceLanguageRoutingConfig;
  languages: readonly LanguageInfo[];
  translators: readonly ServiceMeta[];
  fallbackServiceId: number;
  onChangeConfig: (next: SourceLanguageRoutingConfig) => void;
  onToast?: (title: string, detail?: string, kind?: "info" | "success" | "error") => void;
}

export function SourceLanguageRoutingPanel({
  config,
  languages,
  translators,
  fallbackServiceId,
  onChangeConfig,
  onToast,
}: SourceLanguageRoutingPanelProps) {
  const { t } = useI18n();
  const safeConfig = useMemo(() => sanitizeSourceLanguageRoutingConfig(config), [config]);

  const selectableLanguages = useMemo(() => {
    const seen = new Set<string>();
    const out: { code: string; name: string }[] = [];
    for (const lang of languages) {
      if (lang.id <= 1 || !lang.code) continue;
      const norm = normalizeLangCode(lang.code);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push({ code: norm, name: lang.name });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [languages]);

  const langNameByCode = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of selectableLanguages) {
      map.set(item.code, item.name);
      const base = item.code.split("-")[0];
      if (!map.has(base)) map.set(base, item.name);
    }
    return map;
  }, [selectableLanguages]);

  const resolveLangLabel = (code: string): string => {
    const norm = normalizeLangCode(code);
    return (
      langNameByCode.get(norm) ??
      langNameByCode.get(norm.split("-")[0]) ??
      code.toUpperCase()
    );
  };

  const serviceById = useMemo(() => {
    const map = new Map<number, ServiceMeta>();
    for (const svc of translators) {
      map.set(svc.id, svc);
    }
    return map;
  }, [translators]);

  const defaultLangCode = useMemo(() => {
    const korean = selectableLanguages.find((l) => langCodesMatch(l.code, "ko"));
    return korean?.code ?? selectableLanguages[0]?.code ?? "ko";
  }, [selectableLanguages]);

  const [newLangCode, setNewLangCode] = useState<string>(defaultLangCode);
  const [newServiceId, setNewServiceId] = useState<string>(() =>
    String(translators[0]?.id ?? fallbackServiceId)
  );
  const [sampleInput, setSampleInput] = useState<string>(
    RECOMMENDED_ROUTE_PRESETS[0]?.sampleText ?? ""
  );

  const effectiveLangCode = selectableLanguages.some((l) => l.code === newLangCode)
    ? newLangCode
    : defaultLangCode;
  const effectiveServiceId = translators.some((s) => String(s.id) === newServiceId)
    ? newServiceId
    : String(translators[0]?.id ?? fallbackServiceId);

  const updateConfig = (patch: Partial<SourceLanguageRoutingConfig>) => {
    onChangeConfig(sanitizeSourceLanguageRoutingConfig({ ...safeConfig, ...patch }));
  };

  const handleAddRule = () => {
    const svcId = Number(effectiveServiceId);
    if (!effectiveLangCode || !Number.isFinite(svcId)) return;
    const nextRules = upsertSourceLanguageRule(safeConfig.rules, effectiveLangCode, svcId);
    updateConfig({ rules: nextRules });
    const langLabel = resolveLangLabel(effectiveLangCode);
    const svcName = serviceById.get(svcId)?.name ?? `#${svcId}`;
    onToast?.(
      t("source_routing.toast_rule_saved"),
      `${langLabel} → ${svcName}`,
      "success"
    );
  };

  const handleApplyPreset = (presetId: string) => {
    const preset = RECOMMENDED_ROUTE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const preferredSvc = findPreferredServiceForPreset(preset, translators) ?? translators[0];
    if (!preferredSvc) return;
    const nextRules = upsertSourceLanguageRule(
      safeConfig.rules,
      preset.sourceLangCode,
      preferredSvc.id
    );
    updateConfig({ enabled: true, rules: nextRules });
    setSampleInput(preset.sampleText);
    const langLabel = resolveLangLabel(preset.sourceLangCode);
    onToast?.(
      t("source_routing.toast_preset_applied"),
      `${langLabel} → ${preferredSvc.name}`,
      "success"
    );
  };

  const handleToggleRule = (ruleId: string, enabled: boolean) => {
    updateConfig({
      rules: safeConfig.rules.map((r) => (r.id === ruleId ? { ...r, enabled } : r)),
    });
  };

  const handleChangeRuleService = (ruleId: string, serviceId: number) => {
    updateConfig({
      rules: safeConfig.rules.map((r) => (r.id === ruleId ? { ...r, serviceId } : r)),
    });
  };

  const handleDeleteRule = (ruleId: string) => {
    updateConfig({
      rules: safeConfig.rules.filter((r) => r.id !== ruleId),
    });
  };

  const liveDetection = useMemo(
    () => detectSourceLanguageCode(sampleInput, 1, languages),
    [languages, sampleInput]
  );

  const liveMainRoute = useMemo(
    () =>
      resolveEngineForSourceLanguage({
        text: sampleInput,
        explicitFromLangId: 1,
        languages,
        availableTranslators: translators,
        config: safeConfig,
        surface: "main",
        fallbackServiceId,
      }),
    [fallbackServiceId, languages, safeConfig, sampleInput, translators]
  );

  const livePopupRoute = useMemo(
    () =>
      resolveEngineForSourceLanguage({
        text: sampleInput,
        explicitFromLangId: 1,
        languages,
        availableTranslators: translators,
        config: safeConfig,
        surface: "popup",
        fallbackServiceId,
      }),
    [fallbackServiceId, languages, safeConfig, sampleInput, translators]
  );

  const enabledRulesCount = safeConfig.rules.filter((r) => r.enabled).length;

  return (
    <div data-testid="source-routing-panel" className="space-y-4">
      {/* Header & Global Controls */}
      <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-[var(--hibi-accent-text)]" />
              <h2 className="text-sm font-semibold text-[var(--hibi-text)]">
                {t("source_routing.title")}
              </h2>
            </div>
            <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
              {t("source_routing.subtitle")}
            </p>
          </div>
          <Switch
            checked={safeConfig.enabled}
            onCheckedChange={(v) => updateConfig({ enabled: v })}
            aria-label={t("source_routing.enable_master")}
            data-testid="routing-master-toggle"
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[var(--hibi-border)] pt-3 text-xs">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[var(--hibi-text)]">
            <Switch
              checked={safeConfig.applyInMain}
              disabled={!safeConfig.enabled}
              onCheckedChange={(v) => updateConfig({ applyInMain: v })}
              aria-label={t("source_routing.apply_main")}
              data-testid="routing-scope-main"
            />
            <span>{t("source_routing.apply_main")}</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-2 text-[var(--hibi-text)]">
            <Switch
              checked={safeConfig.applyInPopup}
              disabled={!safeConfig.enabled}
              onCheckedChange={(v) => updateConfig({ applyInPopup: v })}
              aria-label={t("source_routing.apply_popup")}
              data-testid="routing-scope-popup"
            />
            <span>{t("source_routing.apply_popup")}</span>
          </label>

          <span className="ms-auto text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
            {t("source_routing.active_rules_count", { count: enabledRulesCount })}
          </span>
        </div>
      </div>

      {/* Recommended One-Click Presets */}
      <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
            <span>{t("source_routing.presets_title")}</span>
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {RECOMMENDED_ROUTE_PRESETS.map((preset) => {
            const matchedSvc = findPreferredServiceForPreset(preset, translators);
            const langLabel = resolveLangLabel(preset.sourceLangCode);
            const isConfigured = safeConfig.rules.some(
              (r) =>
                r.enabled &&
                langCodesMatch(r.sourceLangCode, preset.sourceLangCode) &&
                matchedSvc &&
                r.serviceId === matchedSvc.id
            );

            return (
              <div
                key={preset.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/45 px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--hibi-text)]">
                    <span className="truncate">{langLabel}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-[var(--hibi-text-muted)]" />
                    <span className="truncate text-[var(--hibi-accent-text)]">
                      {matchedSvc?.name ?? t("source_routing.engine_unavailable")}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                    {preset.sourceLangCode}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={isConfigured ? "accentSoft" : "secondary"}
                  disabled={!matchedSvc}
                  data-testid={`routing-preset-${preset.id}`}
                  onClick={() => handleApplyPreset(preset.id)}
                  className="h-7 shrink-0 text-[11px]"
                >
                  {isConfigured ? t("source_routing.preset_active") : t("source_routing.preset_apply")}
                </Button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Add Rule + Active Rules Table */}
      <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 space-y-3">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
          {t("source_routing.rules_heading")}
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[170px] flex-1 space-y-1">
            <label className="block text-[11px] text-[var(--hibi-text-muted)]">
              {t("source_routing.col_source_lang")}
            </label>
            <Select
              aria-label={t("source_routing.col_source_lang")}
              value={effectiveLangCode}
              onValueChange={setNewLangCode}
              options={selectableLanguages.map((l) => ({
                value: l.code,
                label: `${l.name} (${l.code})`,
              }))}
              className="h-8 w-full text-xs"
            />
          </div>

          <div className="min-w-[190px] flex-1 space-y-1">
            <label className="block text-[11px] text-[var(--hibi-text-muted)]">
              {t("source_routing.col_engine")}
            </label>
            <Select
              aria-label={t("source_routing.col_engine")}
              value={effectiveServiceId}
              onValueChange={setNewServiceId}
              options={translators.map((svc) => ({
                value: String(svc.id),
                label: svc.is_ai && svc.ai_model ? `${svc.name} (${svc.ai_model})` : svc.name,
              }))}
              className="h-8 w-full text-xs"
            />
          </div>

          <Button
            size="sm"
            variant="primary"
            data-testid="routing-add-rule-btn"
            onClick={handleAddRule}
            className="h-8 shrink-0 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("source_routing.add_rule")}</span>
          </Button>
        </div>

        {safeConfig.rules.length === 0 ? (
          <div
            data-testid="routing-empty-state"
            className="rounded-lg border border-dashed border-[var(--hibi-border)] px-3.5 py-5 text-center text-xs text-[var(--hibi-text-muted)]"
          >
            {t("source_routing.empty_rules")}
          </div>
        ) : (
          <div
            data-testid="routing-rules-list"
            className="divide-y divide-[var(--hibi-border)] rounded-lg border border-[var(--hibi-border)]"
          >
            {safeConfig.rules.map((rule) => {
              const langLabel = resolveLangLabel(rule.sourceLangCode);
              const targetSvc = serviceById.get(rule.serviceId);

              return (
                <div
                  key={rule.id}
                  data-testid={`routing-rule-row-${rule.sourceLangCode}`}
                  className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Switch
                      checked={rule.enabled}
                      onCheckedChange={(v) => handleToggleRule(rule.id, v)}
                      aria-label={langLabel}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--hibi-text)]">
                        <span className="truncate">{langLabel}</span>
                        <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                          {rule.sourceLangCode}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {targetSvc ? <ServiceBadgeIcon svc={targetSvc} size="sm" /> : null}
                    <Select
                      aria-label={t("source_routing.col_engine")}
                      value={String(rule.serviceId)}
                      onValueChange={(v) => handleChangeRuleService(rule.id, Number(v))}
                      options={translators.map((svc) => ({
                        value: String(svc.id),
                        label: svc.name,
                      }))}
                      className="h-7 w-44 text-[11.5px]"
                    />
                    <button
                      type="button"
                      title={t("common.delete")}
                      aria-label={t("common.delete")}
                      data-testid={`routing-delete-${rule.sourceLangCode}`}
                      onClick={() => handleDeleteRule(rule.id)}
                      className="cursor-pointer rounded-md p-1.5 text-[var(--hibi-text-muted)] transition-colors hover:bg-rose-500/12 hover:text-[var(--hibi-danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Live Route Tester */}
      <div
        data-testid="routing-live-tester"
        className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
            <Play className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
            <span>{t("source_routing.tester_title")}</span>
          </span>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {RECOMMENDED_ROUTE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                data-testid={`routing-sample-${p.sourceLangCode}`}
                onClick={() => setSampleInput(p.sampleText)}
                className="cursor-pointer rounded border border-[var(--hibi-border)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent)] hover:text-[var(--hibi-text)]"
              >
                {p.sourceLangCode}
              </button>
            ))}
          </div>
        </div>

        <input
          type="text"
          value={sampleInput}
          data-testid="routing-tester-input"
          onChange={(e) => setSampleInput(e.target.value)}
          placeholder={t("source_routing.tester_placeholder")}
          className="h-8.5 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
        />

        <div className="grid grid-cols-1 gap-2 pt-0.5 text-[11.5px] sm:grid-cols-3">
          <div className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/40 px-3 py-2">
            <div className="text-[10.5px] text-[var(--hibi-text-muted)]">
              {t("source_routing.tester_detected")}
            </div>
            <div
              data-testid="routing-tester-detected"
              className="mt-0.5 font-medium text-[var(--hibi-text)]"
            >
              {liveDetection.code
                ? `${resolveLangLabel(liveDetection.code)} (${liveDetection.code})`
                : t("source_routing.tester_unknown")}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/40 px-3 py-2">
            <div className="text-[10.5px] text-[var(--hibi-text-muted)]">
              {t("source_routing.tester_main_result")}
            </div>
            <div
              data-testid="routing-tester-main"
              className={`mt-0.5 font-medium ${
                liveMainRoute.matchedRule
                  ? "text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text)]"
              }`}
            >
              {liveMainRoute.serviceName ?? `#${liveMainRoute.serviceId}`}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/40 px-3 py-2">
            <div className="text-[10.5px] text-[var(--hibi-text-muted)]">
              {t("source_routing.tester_popup_result")}
            </div>
            <div
              data-testid="routing-tester-popup"
              className={`mt-0.5 font-medium ${
                livePopupRoute.matchedRule
                  ? "text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text)]"
              }`}
            >
              {livePopupRoute.serviceName ?? `#${livePopupRoute.serviceId}`}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
