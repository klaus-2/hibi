import { useEffect, useMemo, useRef, useState } from "react";
import { Database, Download, Plus, Search, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/lib/i18n/useI18n";
import {
  exportTranslationMemoryToTmx,
  parseTmxXml,
  translationMemoryStore,
  type TranslationMemoryEntry,
} from "@/lib/documents/translationMemory";

interface TranslationMemoryPopoverProps {
  enabled: boolean;
  autoApplyThreshold: number;
  sourceLangCode: string;
  targetLangCode: string;
  onToggleEnabled: (next: boolean) => void;
  onChangeThreshold: (next: number) => void;
  onNotify: (title: string, description?: string, tone?: "success" | "info" | "error") => void;
}

function triggerTmxDownload(xml: string, fileName: string): void {
  const blob = new Blob([xml], { type: "application/x-tmx+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function TranslationMemoryPopover({
  enabled,
  autoApplyThreshold,
  sourceLangCode,
  targetLangCode,
  onToggleEnabled,
  onChangeThreshold,
  onNotify,
}: TranslationMemoryPopoverProps) {
  const { t, formatNumber } = useI18n();
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [sourceDraft, setSourceDraft] = useState("");
  const [targetDraft, setTargetDraft] = useState("");
  const [query, setQuery] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return translationMemoryStore.subscribe(() => {
      setVersion((v) => v + 1);
    });
  }, []);

  const entries: readonly TranslationMemoryEntry[] = useMemo(() => {
    void version;
    return translationMemoryStore.getEntries();
  }, [version]);

  const stats = useMemo(() => {
    void version;
    return translationMemoryStore.getStats();
  }, [version]);

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries.slice(0, 40);
    return entries
      .filter(
        (e) =>
          e.sourceText.toLowerCase().includes(q) ||
          e.targetText.toLowerCase().includes(q) ||
          e.sourceLang.toLowerCase().includes(q) ||
          e.targetLang.toLowerCase().includes(q)
      )
      .slice(0, 40);
  }, [entries, query]);

  const handleAddEntry = () => {
    const src = sourceDraft.trim();
    const tgt = targetDraft.trim();
    if (!src || !tgt) return;
    translationMemoryStore.upsert({
      sourceLang: sourceLangCode,
      targetLang: targetLangCode,
      sourceText: src,
      targetText: tgt,
      originDoc: "manual",
    });
    setSourceDraft("");
    setTargetDraft("");
  };

  const handleExportTmx = () => {
    if (entries.length === 0) return;
    const xml = exportTranslationMemoryToTmx(entries);
    const stamp = new Date().toISOString().slice(0, 10);
    const fileName = `hibi_tm_${stamp}.tmx`;
    triggerTmxDownload(xml, fileName);
    onNotify(
      t("ui_documents.tm_exported_toast", { count: entries.length }),
      fileName,
      "success"
    );
  };

  const handleImportTmxFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseTmxXml(text, file.name);
      const count = translationMemoryStore.bulkUpsert(parsed.entries);
      onNotify(
        t("ui_documents.tm_imported_toast", { count }),
        file.name,
        "success"
      );
    } catch (err) {
      onNotify(
        t("ui_documents.tm_import_error"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-[min(94vw,420px)] p-3.5"
      trigger={
        <Button
          size="sm"
          variant={enabled && stats.totalEntries > 0 ? "accentSoft" : "ghost"}
          data-testid="documents-tm-trigger"
          aria-label={t("ui_documents.tm_title")}
          title={t("ui_documents.tm_title")}
        >
          <Database className="h-3.5 w-3.5" />
          <span className="whitespace-nowrap tabular-nums">
            {t("ui_documents.tm_btn")}
            {stats.totalEntries > 0 ? ` (${formatNumber(stats.totalEntries)})` : ""}
          </span>
        </Button>
      }
    >
      <div className="space-y-3" data-testid="documents-tm-panel">
        <input
          ref={fileRef}
          type="file"
          accept=".tmx,.xml"
          aria-label={t("ui_documents.tm_import_tmx")}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleImportTmxFile(file);
            e.currentTarget.value = "";
          }}
        />

        {/* Header + Enable Switch */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-[var(--hibi-text)]">
              {t("ui_documents.tm_title")}
            </h3>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
              {t("ui_documents.tm_subtitle")}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[10.5px] tabular-nums text-[var(--hibi-text-muted)]">
              <span>{t("ui_documents.tm_entries_count", { count: stats.totalEntries })}</span>
              <span aria-hidden="true">·</span>
              <span>{t("ui_documents.tm_reuses_count", { count: stats.totalReuses })}</span>
            </div>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={onToggleEnabled}
            aria-label={t("ui_documents.tm_enabled_aria")}
          />
        </div>

        {/* Fuzzy Auto-Apply Threshold */}
        <div className="space-y-1.5 border-t border-[var(--hibi-border)] pt-2.5">
          <div>
            <div className="text-[11px] font-medium text-[var(--hibi-text)]">
              {t("ui_documents.tm_threshold_label")}
            </div>
            <div className="text-[10.5px] text-[var(--hibi-text-muted)]">
              {t("ui_documents.tm_threshold_hint")}
            </div>
          </div>
          <SegmentedControl
            aria-label={t("ui_documents.tm_threshold_label")}
            value={String(autoApplyThreshold)}
            onValueChange={(v) => onChangeThreshold(Number(v))}
            options={[
              { value: "100", label: "100%" },
              { value: "90", label: "90%+" },
              { value: "85", label: "85%+" },
              { value: "80", label: "80%+" },
            ]}
            className="w-full justify-between"
          />
        </div>

        {/* TMX Import / Export / Clear Actions */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--hibi-border)] pt-2.5">
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              data-testid="tm-import-tmx-btn"
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="h-3 w-3" />
              <span>{t("ui_documents.tm_import_tmx")}</span>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={entries.length === 0}
              data-testid="tm-export-tmx-btn"
              onClick={handleExportTmx}
            >
              <Download className="h-3 w-3" />
              <span>{t("ui_documents.tm_export_tmx")}</span>
            </Button>
          </div>
          {entries.length > 0 ? (
            <button
              type="button"
              onClick={() => translationMemoryStore.clear()}
              className="cursor-pointer whitespace-nowrap px-1.5 py-1 text-[11px] text-[var(--hibi-text-muted)] transition-colors hover:text-rose-400"
            >
              {t("ui_documents.tm_clear_all")}
            </button>
          ) : null}
        </div>

        {/* Quick Manual TM Entry */}
        <div className="space-y-1.5 border-t border-[var(--hibi-border)] pt-2.5">
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              value={sourceDraft}
              onChange={(e) => setSourceDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAddEntry();
                }
              }}
              placeholder={t("ui_documents.tm_source_placeholder")}
              aria-label={t("ui_documents.tm_source_placeholder")}
              data-testid="tm-add-source-input"
              className="h-8 min-w-0 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
            />
            <input
              type="text"
              value={targetDraft}
              onChange={(e) => setTargetDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAddEntry();
                }
              }}
              placeholder={t("ui_documents.tm_target_placeholder")}
              aria-label={t("ui_documents.tm_target_placeholder")}
              data-testid="tm-add-target-input"
              className="h-8 min-w-0 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
              {sourceLangCode.toUpperCase()} → {targetLangCode.toUpperCase()}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={!sourceDraft.trim() || !targetDraft.trim()}
              data-testid="tm-add-entry-btn"
              onClick={handleAddEntry}
            >
              <Plus className="h-3 w-3" />
              <span>{t("common.add")}</span>
            </Button>
          </div>
        </div>

        {/* Search & Stored Entries */}
        {entries.length > 0 ? (
          <div className="space-y-2 border-t border-[var(--hibi-border)] pt-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("ui_documents.tm_search_placeholder")}
                aria-label={t("ui_documents.tm_search_placeholder")}
                className="h-7 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
              />
            </div>

            <div className="hibi-scroll max-h-48 divide-y divide-[var(--hibi-border)]/60">
              {filteredEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-start justify-between gap-2 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="truncate font-medium text-[var(--hibi-text)]">
                      {entry.sourceText}
                    </div>
                    <div className="truncate text-[var(--hibi-accent-text)]">
                      {entry.targetText}
                    </div>
                    <div className="font-mono text-[10px] tabular-nums text-[var(--hibi-text-muted)]">
                      {entry.sourceLang} → {entry.targetLang} · {entry.usageCount}x
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => translationMemoryStore.remove(entry.id)}
                    aria-label={`${t("common.remove")} ${entry.sourceText}`}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-rose-500/15 hover:text-rose-400"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="border-t border-[var(--hibi-border)] py-3 text-center text-[11px] text-[var(--hibi-text-muted)]">
            {t("ui_documents.tm_empty")}
          </p>
        )}
      </div>
    </Popover>
  );
}
