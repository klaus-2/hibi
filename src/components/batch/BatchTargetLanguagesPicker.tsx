import { useMemo, useState } from "react";
import { Check, Plus, Search, X } from "lucide-react";
import { Popover } from "@/components/ui/Popover";
import { useI18n } from "@/lib/i18n/useI18n";
import type { LanguageInfo } from "@/types/hibi";

interface BatchTargetLanguagesPickerProps {
  allLanguages: readonly LanguageInfo[];
  selectedIds: readonly number[];
  maxTargets?: number;
  disabled?: boolean;
  onChange: (nextIds: number[]) => void;
}

export function BatchTargetLanguagesPicker({
  allLanguages,
  selectedIds,
  maxTargets = 6,
  disabled = false,
  onChange,
}: BatchTargetLanguagesPickerProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const langById = useMemo(
    () => new Map<number, LanguageInfo>(allLanguages.map((l) => [l.id, l])),
    [allLanguages]
  );

  const selectedLanguages = useMemo(
    () =>
      selectedIds
        .map((id) => langById.get(id))
        .filter((l): l is LanguageInfo => Boolean(l)),
    [langById, selectedIds]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allLanguages;
    return allLanguages.filter(
      (l) => l.name.toLowerCase().includes(q) || l.code.toLowerCase().includes(q)
    );
  }, [allLanguages, query]);

  const toggleLanguage = (id: number) => {
    if (selectedIds.includes(id)) {
      if (selectedIds.length <= 1) return; // Always keep at least 1 target language
      onChange(selectedIds.filter((x) => x !== id));
      return;
    }
    if (selectedIds.length >= maxTargets) return;
    onChange([...selectedIds, id]);
  };

  return (
    <div
      data-testid="batch-target-langs"
      className="flex flex-wrap items-center gap-1.5"
    >
      {selectedLanguages.map((lang) => (
        <span
          key={lang.id}
          data-testid={`batch-target-chip-${lang.code}`}
          className="inline-flex h-8 items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2.5 text-xs font-medium text-[var(--hibi-text)]"
        >
          <span>{lang.name}</span>
          <span className="font-mono text-[10px] uppercase text-[var(--hibi-text-muted)]">
            {lang.code}
          </span>
          {selectedLanguages.length > 1 && !disabled ? (
            <button
              type="button"
              aria-label={`${t("common.remove")} ${lang.name}`}
              onClick={() => toggleLanguage(lang.id)}
              className="ms-0.5 flex h-4 w-4 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] transition-colors hover:bg-white/[0.08] hover:text-[var(--hibi-text)]"
            >
              <X className="h-3 w-3" />
            </button>
          ) : null}
        </span>
      ))}

      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
        align="start"
        className="w-[260px] p-2.5"
        trigger={
          <button
            type="button"
            disabled={disabled || selectedIds.length >= maxTargets}
            data-testid="batch-add-lang-btn"
            title={t("batch.add_lang", { count: selectedIds.length, max: maxTargets })}
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-[var(--hibi-radius-ctrl)] border border-dashed border-[var(--hibi-border-strong)] bg-transparent px-2.5 text-xs font-medium text-[var(--hibi-accent-text)] transition-colors hover:border-[var(--hibi-accent)] hover:bg-[var(--hibi-accent-pill-bg)]/40 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("batch.add_lang", { count: selectedIds.length, max: maxTargets })}</span>
          </button>
        }
      >
        <div className="space-y-2">
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]"
            />
            <input
              type="text"
              role="searchbox"
              value={query}
              data-testid="batch-lang-search-input"
              aria-label={t("batch.search_lang_placeholder")}
              placeholder={t("batch.search_lang_placeholder")}
              onChange={(e) => setQuery(e.target.value)}
              className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            />
          </div>

          <div className="hibi-scroll max-h-[240px] space-y-0.5 pe-0.5">
            {filtered.map((lang) => {
              const checked = selectedIds.includes(lang.id);
              const atLimit = !checked && selectedIds.length >= maxTargets;
              return (
                <button
                  key={lang.id}
                  type="button"
                  disabled={atLimit}
                  data-testid={`batch-lang-option-${lang.code}`}
                  onClick={() => toggleLanguage(lang.id)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-start text-xs transition-colors ${
                    checked
                      ? "bg-[var(--hibi-accent-pill-bg)]/70 font-medium text-[var(--hibi-text)]"
                      : "text-[var(--hibi-text-muted)] hover:bg-white/[0.04] hover:text-[var(--hibi-text)]"
                  } disabled:cursor-not-allowed disabled:opacity-40`}
                >
                  <span className="truncate">{lang.name}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span className="font-mono text-[10px] uppercase opacity-70">
                      {lang.code}
                    </span>
                    {checked ? (
                      <Check className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </Popover>
    </div>
  );
}
