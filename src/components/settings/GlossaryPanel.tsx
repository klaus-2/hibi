import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  BookMarked,
  Download,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useI18n } from "@/lib/i18n/useI18n";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import {
  exportGlossaryToCsv,
  importGlossaryFromText,
  prepareGlossaryForText,
  type GlossaryEntry,
  type GlossaryEntryMode,
} from "@/lib/glossary/glossaryEngine";
import { glossaryStore } from "@/lib/glossary/glossaryStore";
import type { LanguageInfo } from "@/types/hibi";

interface GlossaryPanelProps {
  languages: readonly LanguageInfo[];
  onToast?: (title: string, detail?: string, kind?: "info" | "success" | "error") => void;
}

export function GlossaryPanel({ languages, onToast }: GlossaryPanelProps) {
  const { t, formatNumber } = useI18n();
  const [tick, setTick] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [mode, setMode] = useState<GlossaryEntryMode>("replace");
  const [fromLang, setFromLang] = useState<number>(0);
  const [toLang, setToLang] = useState<number>(0);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [previewText, setPreviewText] = useState("Please deploy Hibi API with this Pull Request.");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return glossaryStore.subscribe(() => setTick((n) => n + 1));
  }, []);

  const config = useMemo(() => {
    void tick;
    return glossaryStore.getConfig();
  }, [tick]);

  const activeCount = useMemo(
    () => config.entries.filter((e) => e.enabled).length,
    [config.entries]
  );

  const selectableLanguages = useMemo(() => {
    return languages
      .filter((l) => l.id > 1 && l.name)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [languages]);

  const langOptions = useMemo(
    () => [
      { value: "0", label: t("glossary.any_language") },
      ...selectableLanguages.map((l) => ({ value: String(l.id), label: l.name })),
    ],
    [selectableLanguages, t]
  );

  const langLabelById = useMemo(() => {
    const map = new Map<number, string>();
    for (const l of selectableLanguages) {
      map.set(l.id, l.code ? l.code.toUpperCase() : l.name);
    }
    return map;
  }, [selectableLanguages]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return config.entries;
    return config.entries.filter(
      (e) =>
        e.source.toLowerCase().includes(q) ||
        e.target.toLowerCase().includes(q)
    );
  }, [config.entries, searchQuery]);

  const previewPlan = useMemo(
    () =>
      prepareGlossaryForText(previewText, config, {
        fromLang: 0,
        toLang: 0,
      }),
    [config, previewText]
  );

  const resetForm = () => {
    setEditingId(null);
    setSource("");
    setTarget("");
    setMode("replace");
    setFromLang(0);
    setToLang(0);
    setCaseSensitive(false);
    setWholeWord(true);
    setFormError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSource = source.trim();
    const cleanTarget = target.trim();

    if (!cleanSource) {
      setFormError(t("glossary.error_source_required"));
      return;
    }
    if (mode === "replace" && !cleanTarget) {
      setFormError(t("glossary.error_target_required"));
      return;
    }

    glossaryStore.upsertEntry({
      ...(editingId ? { id: editingId } : {}),
      source: cleanSource,
      target: mode === "preserve" ? "" : cleanTarget,
      mode,
      fromLang,
      toLang,
      caseSensitive,
      wholeWord,
      enabled: true,
    });

    onToast?.(
      editingId ? t("glossary.toast_updated") : t("glossary.toast_added"),
      mode === "preserve"
        ? `${cleanSource} · ${t("glossary.mode_preserve")}`
        : `${cleanSource} → ${cleanTarget}`,
      "success"
    );
    resetForm();
  };

  const handleStartEdit = (entry: GlossaryEntry) => {
    setEditingId(entry.id);
    setSource(entry.source);
    setTarget(entry.target);
    setMode(entry.mode);
    setFromLang(entry.fromLang);
    setToLang(entry.toLang);
    setCaseSensitive(entry.caseSensitive);
    setWholeWord(entry.wholeWord);
    setFormError(null);
  };

  const handleDelete = (entry: GlossaryEntry) => {
    glossaryStore.deleteEntry(entry.id);
    if (editingId === entry.id) resetForm();
    onToast?.(t("glossary.toast_deleted"), entry.source, "info");
  };

  const handleApplyPreset = (presetId: string) => {
    const res = glossaryStore.applyStarterPreset(presetId);
    if (res.count > 0) {
      onToast?.(
        t("glossary.toast_preset_applied"),
        t("glossary.toast_imported_detail", { count: res.count }),
        "success"
      );
    }
  };

  const handleExportCsv = () => {
    if (config.entries.length === 0) return;
    const csv = exportGlossaryToCsv(config.entries);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "hibi-glossary.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onToast?.(
      t("glossary.toast_exported"),
      t("glossary.toast_imported_detail", { count: config.entries.length }),
      "success"
    );
  };

  const handleImportFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = importGlossaryFromText(text);
      if (parsed.length === 0) {
        onToast?.(t("glossary.toast_import_empty"), file.name, "error");
        return;
      }
      glossaryStore.importEntries(parsed);
      onToast?.(
        t("glossary.toast_imported"),
        t("glossary.toast_imported_detail", { count: parsed.length }),
        "success"
      );
    } catch {
      onToast?.(t("glossary.toast_import_empty"), file.name, "error");
    }
  };

  const formatLangScope = (entry: GlossaryEntry): string => {
    if (entry.fromLang === 0 && entry.toLang === 0) return t("glossary.scope_all");
    const fromLabel =
      entry.fromLang === 0 ? "*" : (langLabelById.get(entry.fromLang) ?? `#${entry.fromLang}`);
    const toLabel =
      entry.toLang === 0 ? "*" : (langLabelById.get(entry.toLang) ?? `#${entry.toLang}`);
    return `${fromLabel} → ${toLabel}`;
  };

  return (
    <div data-testid="glossary-panel" className="space-y-4">
      {/* Header & Master Toggle */}
      <section className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <BookMarked className="h-4 w-4 text-[var(--hibi-accent-text)]" />
              <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                {t("glossary.title")}
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
              {t("glossary.subtitle")}
            </p>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-0.5 text-xs text-[var(--hibi-text-muted)] tabular-nums">
              <span>{t("glossary.active_count", { count: formatNumber(activeCount) })}</span>
              <span aria-hidden="true">·</span>
              <span>{t("glossary.total_count", { count: formatNumber(config.entries.length) })}</span>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.tsv,.txt,.json"
              onChange={(e) => void handleImportFile(e)}
              className="hidden"
            />
            <Button
              size="sm"
              variant="secondary"
              data-testid="glossary-import-btn"
              onClick={() => fileInputRef.current?.click()}
              className="whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{t("glossary.import_btn")}</span>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-testid="glossary-export-btn"
              disabled={config.entries.length === 0}
              onClick={handleExportCsv}
              className="whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t("glossary.export_btn")}</span>
            </Button>
            <div className="pl-1">
              <Switch
                data-testid="glossary-master-switch"
                aria-label={t("glossary.enable_toggle")}
                checked={config.enabled}
                onCheckedChange={(checked) => glossaryStore.setEnabled(checked)}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Add / Edit Term Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-[var(--hibi-text)]">
            {editingId ? t("glossary.form_edit_title") : t("glossary.form_add_title")}
          </h4>
          <div
            role="group"
            aria-label={t("glossary.mode_label")}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] p-0.5"
          >
            <button
              type="button"
              data-testid="glossary-mode-replace"
              aria-pressed={mode === "replace"}
              onClick={() => {
                setMode("replace");
                setFormError(null);
              }}
              className={`cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                mode === "replace"
                  ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {t("glossary.mode_replace")}
            </button>
            <button
              type="button"
              data-testid="glossary-mode-preserve"
              aria-pressed={mode === "preserve"}
              onClick={() => {
                setMode("preserve");
                setFormError(null);
              }}
              className={`cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                mode === "preserve"
                  ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {t("glossary.mode_preserve")}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--hibi-text-muted)]">
              {t("glossary.source_label")}
            </span>
            <input
              type="text"
              data-testid="glossary-source-input"
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder={t("glossary.source_placeholder")}
              className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
            />
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--hibi-text-muted)]">
              {t("glossary.target_label")}
            </span>
            <input
              type="text"
              data-testid="glossary-target-input"
              value={mode === "preserve" ? "" : target}
              disabled={mode === "preserve"}
              onChange={(e) => {
                setTarget(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder={
                mode === "preserve"
                  ? t("glossary.target_preserve_placeholder")
                  : t("glossary.target_placeholder")
              }
              className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)] disabled:cursor-not-allowed disabled:opacity-55"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label={t("glossary.from_lang_label")}
              value={String(fromLang)}
              onValueChange={(v) => setFromLang(Number(v))}
              options={langOptions}
              className="h-7 max-w-[155px] rounded-lg text-[11px]"
            />
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-text-muted)]" />
            <Select
              aria-label={t("glossary.to_lang_label")}
              value={String(toLang)}
              onValueChange={(v) => setToLang(Number(v))}
              options={langOptions}
              className="h-7 max-w-[155px] rounded-lg text-[11px]"
            />

            <label className="ml-1 inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)] select-none">
              <input
                type="checkbox"
                checked={wholeWord}
                onChange={(e) => setWholeWord(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[var(--hibi-border)] accent-[var(--hibi-accent)]"
              />
              <span>{t("glossary.whole_word")}</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)] select-none">
              <input
                type="checkbox"
                checked={caseSensitive}
                onChange={(e) => setCaseSensitive(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[var(--hibi-border)] accent-[var(--hibi-accent)]"
              />
              <span>{t("glossary.case_sensitive")}</span>
            </label>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {editingId ? (
              <Button type="button" size="sm" variant="ghost" onClick={resetForm}>
                {t("common.cancel")}
              </Button>
            ) : null}
            <Button
              type="submit"
              size="sm"
              variant="primary"
              data-testid="glossary-submit-btn"
              className="whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{editingId ? t("glossary.save_changes") : t("glossary.add_term")}</span>
            </Button>
          </div>
        </div>

        {formError ? (
          <p
            role="alert"
            data-testid="glossary-form-error"
            className="text-xs font-medium text-[var(--hibi-danger)]"
          >
            {formError}
          </p>
        ) : null}
      </form>

      {/* Terms List / Empty State */}
      <section className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
            <input
              type="text"
              data-testid="glossary-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("glossary.search_placeholder")}
              className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] pl-8 pr-7 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label={t("common.clear")}
                onClick={() => setSearchQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              data-testid="glossary-preset-tech"
              onClick={() => handleApplyPreset("tech_dev")}
              className="whitespace-nowrap text-[11px]"
            >
              <Sparkles className="h-3 w-3" />
              <span>{t("glossary.preset_tech")}</span>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-testid="glossary-preset-brand"
              onClick={() => handleApplyPreset("product_brand")}
              className="whitespace-nowrap text-[11px]"
            >
              <span>{t("glossary.preset_brand")}</span>
            </Button>
          </div>
        </div>

        {config.entries.length === 0 ? (
          <div
            data-testid="glossary-empty-state"
            className="rounded-lg border border-dashed border-[var(--hibi-border)] px-4 py-6 text-center space-y-1.5"
          >
            <p className="text-xs font-medium text-[var(--hibi-text)]">
              {t("glossary.empty_title")}
            </p>
            <p className="mx-auto max-w-md text-[11.5px] leading-relaxed text-[var(--hibi-text-muted)]">
              {t("glossary.empty_desc")}
            </p>
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="py-5 text-center text-xs text-[var(--hibi-text-muted)]">
            {t("glossary.no_matches")}
          </div>
        ) : (
          <div
            data-testid="glossary-entries-list"
            className="divide-y divide-[var(--hibi-border)]/70 border-t border-[var(--hibi-border)]/70"
          >
            {filteredEntries.map((entry) => (
              <div
                key={entry.id}
                data-testid="glossary-entry-row"
                className={`flex flex-wrap items-center justify-between gap-2 py-2 text-xs transition-opacity ${
                  entry.enabled ? "opacity-100" : "opacity-55"
                }`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-medium text-[var(--hibi-text)]">{entry.source}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-[var(--hibi-text-muted)]" />
                    {entry.mode === "preserve" ? (
                      <span className="text-[var(--hibi-accent-text)]">
                        {t("glossary.preserve_badge")}
                      </span>
                    ) : (
                      <span className="font-medium text-[var(--hibi-text)]">{entry.target}</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--hibi-text-muted)]">
                    <span>{formatLangScope(entry)}</span>
                    {entry.wholeWord ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{t("glossary.whole_word")}</span>
                      </>
                    ) : null}
                    {entry.caseSensitive ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{t("glossary.case_sensitive")}</span>
                      </>
                    ) : null}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    aria-label={t("glossary.toggle_term_aria", { term: entry.source })}
                    checked={entry.enabled}
                    onCheckedChange={(checked) => glossaryStore.toggleEntry(entry.id, checked)}
                  />
                  <button
                    type="button"
                    aria-label={t("glossary.edit_term_aria", { term: entry.source })}
                    title={t("glossary.edit_term_aria", { term: entry.source })}
                    onClick={() => handleStartEdit(entry)}
                    className="cursor-pointer rounded-lg p-1.5 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("glossary.delete_term_aria", { term: entry.source })}
                    title={t("glossary.delete_term_aria", { term: entry.source })}
                    onClick={() => handleDelete(entry)}
                    className="cursor-pointer rounded-lg p-1.5 text-[var(--hibi-text-muted)] transition-colors hover:bg-rose-500/15 hover:text-[var(--hibi-danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Live Preview Tester */}
      <section className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-[var(--hibi-text)]">
            {t("glossary.preview_title")}
          </h4>
          <span
            data-testid="glossary-preview-count"
            className="text-[11px] text-[var(--hibi-text-muted)] tabular-nums"
          >
            {previewPlan.appliedCount > 0
              ? t("glossary.applied_badge", { count: formatNumber(previewPlan.appliedCount) })
              : t("glossary.preview_none")}
          </span>
        </div>

        <input
          type="text"
          data-testid="glossary-preview-input"
          value={previewText}
          onChange={(e) => setPreviewText(e.target.value)}
          placeholder={t("glossary.preview_placeholder")}
          className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
        />

        {previewPlan.matches.length > 0 ? (
          <div
            data-testid="glossary-preview-matches"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--hibi-text-muted)]"
          >
            {previewPlan.matches.map((m, idx) => (
              <span key={`${m.entryId}-${idx}`} className="inline-flex items-center gap-1">
                <span className="font-medium text-[var(--hibi-text)]">{m.sourceMatched}</span>
                <span>→</span>
                <span className="text-[var(--hibi-accent-text)]">
                  {m.mode === "preserve"
                    ? `${m.replacement} (${t("glossary.preserve_short")})`
                    : m.replacement}
                </span>
              </span>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}
