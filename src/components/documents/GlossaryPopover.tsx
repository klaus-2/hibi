import { useState } from "react";
import { BookMarked, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/lib/i18n/useI18n";
import type { GlossaryTerm } from "@/types/documents";

interface GlossaryPopoverProps {
  terms: GlossaryTerm[];
  onChange: (next: GlossaryTerm[]) => void;
}

export function GlossaryPopover({ terms, onChange }: GlossaryPopoverProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);

  const handleAdd = () => {
    const cleanSource = source.trim();
    if (!cleanSource) return;
    const cleanTarget = target.trim() || cleanSource;
    const exists = terms.some(
      (item) =>
        item.source.toLowerCase() === cleanSource.toLowerCase() &&
        item.caseSensitive === caseSensitive
    );
    if (exists) {
      setSource("");
      setTarget("");
      return;
    }
    const next: GlossaryTerm = {
      id: `gloss-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      source: cleanSource,
      target: cleanTarget,
      caseSensitive,
    };
    onChange([...terms, next]);
    setSource("");
    setTarget("");
  };

  const handleRemove = (id: string) => {
    onChange(terms.filter((item) => item.id !== id));
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-[min(92vw,360px)] p-3.5"
      trigger={
        <Button
          size="sm"
          variant={terms.length > 0 ? "accentSoft" : "ghost"}
          aria-label={t("documents.glossary_title")}
          title={t("documents.glossary_title")}
        >
          <BookMarked className="h-3.5 w-3.5" />
          <span className="whitespace-nowrap">
            {t("documents.glossary_btn")}
            {terms.length > 0 ? ` (${terms.length})` : ""}
          </span>
        </Button>
      }
    >
      <div className="space-y-3">
        <div>
          <h3 className="text-xs font-semibold text-[var(--hibi-text)]">
            {t("documents.glossary_title")}
          </h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
            {t("documents.glossary_subtitle")}
          </p>
        </div>

        <div className="space-y-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5">
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAdd();
                }
              }}
              placeholder={t("documents.glossary_source_placeholder")}
              aria-label={t("documents.glossary_source_placeholder")}
              className="h-8 min-w-0 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
            />
            <input
              type="text"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAdd();
                }
              }}
              placeholder={t("documents.glossary_target_placeholder")}
              aria-label={t("documents.glossary_target_placeholder")}
              className="h-8 min-w-0 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--hibi-text-muted)]">
              <Switch
                checked={caseSensitive}
                onCheckedChange={setCaseSensitive}
                aria-label={t("documents.glossary_case_sensitive")}
              />
              <span>{t("documents.glossary_case_sensitive")}</span>
            </label>
            <Button
              size="sm"
              variant="secondary"
              disabled={!source.trim()}
              onClick={handleAdd}
            >
              <Plus className="h-3 w-3" />
              <span>{t("common.add")}</span>
            </Button>
          </div>
        </div>

        {terms.length === 0 ? (
          <p className="py-2 text-center text-[11px] text-[var(--hibi-text-muted)]">
            {t("documents.glossary_empty")}
          </p>
        ) : (
          <div className="hibi-scroll max-h-44 space-y-1">
            {terms.map((term) => (
              <div
                key={term.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-[var(--hibi-text)]">{term.source}</span>
                  <span className="mx-1.5 text-[var(--hibi-text-muted)]">→</span>
                  <span className="text-[var(--hibi-accent-text)]">{term.target}</span>
                  {term.caseSensitive ? (
                    <span className="ms-1.5 font-mono text-[10px] text-[var(--hibi-text-muted)]">
                      Aa
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => handleRemove(term.id)}
                  aria-label={`${t("common.remove")} ${term.source}`}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-rose-500/15 hover:text-rose-400"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Popover>
  );
}
