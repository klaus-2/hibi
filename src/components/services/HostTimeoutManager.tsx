import { useMemo, useState, type FormEvent } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Plus,
  Search,
  Timer,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { useHibiStore } from "@/store/useHibiStore";
import {
  HOST_TIMEOUT_PRESETS,
  MAX_HOST_TIMEOUT_RULES,
  formatHostMatchTypeLabel,
  getLocalizedHostTimeoutPresetNote,
  resolveTimeoutForUrl,
  validateHostPattern,
  type HostTimeoutPreset,
  type HostTimeoutRule,
} from "@/lib/resilience/hostTimeout";
import { translateNow } from "@/lib/i18n/i18nEngine";
import { useI18n } from "@/lib/i18n/useI18n";

export interface HostTimeoutManagerProps {
  rules: HostTimeoutRule[];
  fallbackTimeoutMs: number;
  onChange: (nextRules: HostTimeoutRule[]) => void;
}

const TIMEOUT_SECONDS_OPTIONS = [2, 5, 8, 10, 12, 15, 20, 30, 45, 60, 90, 120, 180] as const;

function buildTimeoutSelectOptions(currentMs?: number): { value: string; label: string }[] {
  const secSet = new Set<number>(TIMEOUT_SECONDS_OPTIONS);
  if (typeof currentMs === "number" && Number.isFinite(currentMs)) {
    const curSec = Math.max(1, Math.min(180, Math.round(currentMs / 1000)));
    secSet.add(curSec);
  }
  return Array.from(secSet)
    .sort((a, b) => a - b)
    .map((sec) => ({
      value: String(sec * 1000),
      label:
        sec >= 60 && sec % 60 === 0
          ? translateNow("ui_services.timeout_min_sec", { min: sec / 60, sec }, `${sec / 60} min (${sec}s)`)
          : `${sec}s`,
    }));
}

function formatTimeoutShort(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  return `${sec}s`;
}

export function HostTimeoutManager({
  rules,
  fallbackTimeoutMs,
  onChange,
}: HostTimeoutManagerProps) {
  const { t } = useI18n();
  const systemHealth = useHibiStore((s) => s.systemHealth);

  const [patternInput, setPatternInput] = useState("");
  const [timeoutMsInput, setTimeoutMsInput] = useState("30000");
  const [noteInput, setNoteInput] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [testUrlInput, setTestUrlInput] = useState("");

  const enabledCount = useMemo(
    () => rules.filter((r) => r.enabled).length,
    [rules]
  );

  const existingPatterns = useMemo(
    () => new Set(rules.map((r) => r.pattern)),
    [rules]
  );

  const availablePresets = useMemo(
    () => HOST_TIMEOUT_PRESETS.filter((p) => !existingPatterns.has(p.pattern)),
    [existingPatterns]
  );

  const defaultSelectOptions = useMemo(() => buildTimeoutSelectOptions(), [t]);

  const liveResolution = useMemo(() => {
    const trimmed = testUrlInput.trim();
    if (!trimmed) return null;
    return resolveTimeoutForUrl(trimmed, rules, fallbackTimeoutMs);
  }, [testUrlInput, rules, fallbackTimeoutMs]);

  const observedHosts = useMemo(
    () => (systemHealth?.hostTimeouts ?? []).slice(0, 6),
    [systemHealth?.hostTimeouts]
  );

  const upsertRule = (pattern: string, timeoutMs: number, note?: string): void => {
    const existingIdx = rules.findIndex((r) => r.pattern === pattern);
    if (existingIdx >= 0) {
      const next = rules.map((r, i) =>
        i === existingIdx
          ? {
              ...r,
              timeoutMs,
              enabled: true,
              ...(note ? { note } : r.note ? { note: r.note } : {}),
            }
          : r
      );
      onChange(next);
      return;
    }

    if (rules.length >= MAX_HOST_TIMEOUT_RULES) {
      setValidationError(t("ui_services.limite_maximo_regras_host", { max: MAX_HOST_TIMEOUT_RULES }));
      return;
    }

    const newRule: HostTimeoutRule = {
      id: `ht-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      pattern,
      timeoutMs,
      enabled: true,
      ...(note ? { note } : {}),
    };
    onChange([...rules, newRule]);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const validation = validateHostPattern(patternInput);
    if (!validation.ok) {
      setValidationError(validation.reason);
      return;
    }
    const parsedTimeout = Number(timeoutMsInput);
    const timeoutMs = Number.isFinite(parsedTimeout) ? parsedTimeout : 30_000;
    const cleanNote = noteInput.trim().slice(0, 80) || undefined;

    setValidationError(null);
    upsertRule(validation.pattern, timeoutMs, cleanNote);
    setPatternInput("");
    setNoteInput("");
  };

  const handleAddPreset = (preset: HostTimeoutPreset): void => {
    setValidationError(null);
    upsertRule(
      preset.pattern,
      preset.timeoutMs,
      getLocalizedHostTimeoutPresetNote(preset.pattern, preset.note)
    );
  };

  const handleToggleRule = (id: string, enabled: boolean): void => {
    onChange(rules.map((r) => (r.id === id ? { ...r, enabled } : r)));
  };

  const handleChangeRuleTimeout = (id: string, nextMs: number): void => {
    if (!Number.isFinite(nextMs)) return;
    onChange(rules.map((r) => (r.id === id ? { ...r, timeoutMs: nextMs } : r)));
  };

  const handleRemoveRule = (id: string): void => {
    onChange(rules.filter((r) => r.id !== id));
  };

  return (
    <section
      data-testid="host-timeout-manager"
      className="space-y-3.5 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--hibi-accent)]/12 text-[var(--hibi-accent)]">
            <Timer className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-[13px] font-semibold text-[var(--hibi-text)]">
              {t("ui_services.timeout_por_host")} </h3>
            <p className="text-[11px] text-[var(--hibi-text-muted)]">
              {t("ui_services.substitui_o_timeout_global")}{formatTimeoutShort(fallbackTimeoutMs)}{t("ui_services.para_hosts_especificos_precedencia_host_po")} </p>
          </div>
        </div>
        <span className="text-[11px] font-medium tabular-nums text-[var(--hibi-text-muted)]">
          {enabledCount}/{rules.length} {rules.length === 1 ? t("ui_services.regra_ativa") : t("ui_services.regras_ativas")}
        </span>
      </div>

      {/* Add-rule form */}
      <form onSubmit={handleSubmit} className="space-y-2">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.5fr)_130px_minmax(0,1fr)_auto]">
          <input
            type="text"
            dir="ltr"
            aria-label={t("ui_services.host_ou_padrao")}
            data-testid="host-timeout-pattern-input"
            value={patternInput}
            onChange={(e) => {
              setPatternInput(e.target.value);
              if (validationError) setValidationError(null);
            }}
            placeholder={t("ui_services.api_openai_com_googleapis_com_ou_localhost")}
            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-2.5 font-mono text-[12px] text-[var(--hibi-text)] outline-none transition-colors placeholder:font-sans placeholder:text-[var(--hibi-text-muted)]/70 focus:border-[var(--hibi-accent)]"
          />
          <Select
            aria-label={t("ui_services.timeout_do_host")}
            value={timeoutMsInput}
            onValueChange={(v: string) => setTimeoutMsInput(v)}
            options={defaultSelectOptions}
            className="h-8 text-[12px]"
          />
          <input
            type="text"
            aria-label={t("ui_services.nota_opcional")}
            data-testid="host-timeout-note-input"
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            maxLength={80}
            placeholder={t("ui_services.nota_opcional_2")}
            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-2.5 text-[12px] text-[var(--hibi-text)] outline-none transition-colors placeholder:text-[var(--hibi-text-muted)]/70 focus:border-[var(--hibi-accent)]"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            data-testid="host-timeout-add-btn"
            className="h-8 gap-1 px-3"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("common.add")} </Button>
        </div>

        {validationError ? (
          <div
            role="alert"
            data-testid="host-timeout-error"
            className="flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/8 px-2.5 py-1.5 text-[11px] text-rose-500"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{validationError}</span>
          </div>
        ) : null}
      </form>

      {/* Quick-add presets */}
      {availablePresets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[var(--hibi-text-muted)]">{t("ui_services.sugestoes_rapidas")}</span>
          {availablePresets.map((preset) => (
            <button
              key={preset.pattern}
              type="button"
              data-testid={`host-timeout-preset-${preset.pattern}`}
              onClick={() => handleAddPreset(preset)}
              title={getLocalizedHostTimeoutPresetNote(preset.pattern, preset.note)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-2 py-1 text-[11px] text-[var(--hibi-text)] transition-colors hover:border-[var(--hibi-accent)]/60 hover:text-[var(--hibi-accent)]"
            >
              <Plus className="h-3 w-3 opacity-65" />
              <span className="font-mono">{preset.pattern}</span>
              <span className="tabular-nums text-[var(--hibi-text-muted)]">
                {formatTimeoutShort(preset.timeoutMs)}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {/* Configured rules list */}
      {rules.length === 0 ? (
        <div
          data-testid="host-timeout-empty"
          className="rounded-xl border border-dashed border-[var(--hibi-border)] bg-[var(--hibi-bg)]/40 px-3.5 py-3 text-[11.5px] text-[var(--hibi-text-muted)]"
        >
          {t("ui_services.nenhuma_regra_especifica_cadastrada_todas_")}{" "}
          <span className="font-semibold tabular-nums text-[var(--hibi-text)]">
            {formatTimeoutShort(fallbackTimeoutMs)}
          </span>
          .
        </div>
      ) : (
        <div
          data-testid="host-timeout-rules-list"
          className="divide-y divide-[var(--hibi-border)] overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/45"
        >
          {rules.map((rule) => {
            const validated = validateHostPattern(rule.pattern);
            const matchTypeLabel = validated.ok
              ? formatHostMatchTypeLabel(validated.matchType)
              : t("ui_services.rule_fallback");
            const rowOptions = buildTimeoutSelectOptions(rule.timeoutMs);
            return (
              <div
                key={rule.id}
                data-testid={`host-timeout-row-${rule.pattern}`}
                className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <Switch
                    checked={rule.enabled}
                    onCheckedChange={(checked) => handleToggleRule(rule.id, checked)}
                    aria-label={t("ui_services.ativar_regra", { pattern: rule.pattern })}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`truncate font-mono text-[12px] font-medium ${
                          rule.enabled
                            ? "text-[var(--hibi-text)]"
                            : "text-[var(--hibi-text-muted)] line-through"
                        }`}
                      >
                        {rule.pattern}
                      </span>
                      <span className="text-[10.5px] text-[var(--hibi-text-muted)]">
                        {matchTypeLabel}
                      </span>
                    </div>
                    {rule.note ? (
                      <p className="truncate text-[11px] text-[var(--hibi-text-muted)]">
                        {getLocalizedHostTimeoutPresetNote(rule.pattern, rule.note)}
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="w-[116px]">
                    <Select
                      aria-label={t("ui_services.timeout_para", { pattern: rule.pattern })}
                      value={String(rule.timeoutMs)}
                      onValueChange={(v: string) => handleChangeRuleTimeout(rule.id, Number(v))}
                      options={rowOptions}
                      className="h-7 text-[11.5px]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveRule(rule.id)}
                    aria-label={t("ui_services.remover_regra", { pattern: rule.pattern })}
                    data-testid={`host-timeout-remove-${rule.pattern}`}
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--hibi-text-muted)] transition-colors hover:bg-rose-500/10 hover:text-rose-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Live URL resolution tester */}
      <div
        data-testid="host-timeout-tester"
        className="space-y-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/60 p-3"
      >
        <div dir="ltr" className="relative flex items-center">
          <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
          <input
            type="text"
            dir="ltr"
            aria-label={t("ui_services.testar_resolucao_de_url_ou_host")}
            data-testid="host-timeout-test-input"
            value={testUrlInput}
            onChange={(e) => setTestUrlInput(e.target.value)}
            placeholder={t("ui_services.simular_url_ou_host_ex_https_translate_goo")}
            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] ps-8 pe-3 font-mono text-[11.5px] text-[var(--hibi-text)] outline-none transition-colors placeholder:font-sans placeholder:text-[var(--hibi-text-muted)]/70 focus:border-[var(--hibi-accent)]"
          />
        </div>

        {liveResolution ? (
          <div
            data-testid="host-timeout-test-result"
            className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
          >
            {liveResolution.host ? (
              <>
                <div className="flex flex-wrap items-center gap-1.5 text-[var(--hibi-text)]">
                  <CheckCircle2
                    className={`h-3.5 w-3.5 shrink-0 ${
                      liveResolution.source === "host-rule"
                        ? "text-emerald-500"
                        : "text-[var(--hibi-text-muted)]"
                    }`}
                  />
                  <span className="font-mono">{liveResolution.host}</span>
                  <span className="text-[var(--hibi-text-muted)]">→</span>
                  <span className="font-semibold tabular-nums text-[var(--hibi-accent)]">
                    {formatTimeoutShort(liveResolution.timeoutMs)}
                  </span>
                </div>
                <span className="text-[11px] text-[var(--hibi-text-muted)]">
                  {liveResolution.matchedRule
                    ? t("ui_services.regra", { v1: formatHostMatchTypeLabel(liveResolution.matchType), pattern: liveResolution.matchedRule.pattern })
                    : t("ui_services.fallback_timeout_global")}
                </span>
              </>
            ) : (
              <span className="text-[var(--hibi-text-muted)]">
                {t("ui_services.informe_uma_url_http_s_ou_nome_de_host_val")} </span>
            )}
          </div>
        ) : null}
      </div>

      {/* Observed host latency & timeout stats from active session */}
      {observedHosts.length > 0 ? (
        <div
          data-testid="host-timeout-observed"
          className="space-y-1.5 border-t border-[var(--hibi-border)] pt-3"
        >
          <p className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("ui_services.latencia_observada_por_host_nesta_sessao")} </p>
          <div className="divide-y divide-[var(--hibi-border)] rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/40">
            {observedHosts.map((item) => {
              const hasRule = existingPatterns.has(item.hostKey);
              const suggestedMs = Math.min(
                180_000,
                Math.max(15_000, Math.ceil((item.p95LatencyMs * 2.5) / 5_000) * 5_000)
              );
              return (
                <div
                  key={item.hostKey}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11px]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-mono text-[var(--hibi-text)]">
                      {item.hostKey}
                    </span>
                    <span className="tabular-nums text-[var(--hibi-text-muted)]">
                      p95 {item.p95LatencyMs}ms · {item.requests} req
                    </span>
                    {item.timeouts > 0 ? (
                      <span className="font-medium tabular-nums text-amber-500">
                        {item.timeouts}{" "}
                        {item.timeouts === 1
                          ? t("ui_services.timeout_singular")
                          : t("ui_services.timeout_plural")}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums text-[var(--hibi-text-muted)]">
                      {t("ui_services.aplicado_prefix")} {formatTimeoutShort(item.lastAppliedTimeoutMs)}
                    </span>
                    {!hasRule ? (
                      <button
                        type="button"
                        onClick={() =>
                          upsertRule(
                            item.hostKey,
                            suggestedMs,
                            t("ui_services.criado_via_latencia_p95", { ms: item.p95LatencyMs })
                          )
                        }
                        className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--hibi-text)] transition-colors hover:border-[var(--hibi-accent)] hover:text-[var(--hibi-accent)]"
                      >
                        {t("ui_services.criar_regra")}{formatTimeoutShort(suggestedMs)})
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}
