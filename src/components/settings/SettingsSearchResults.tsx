import { ChevronRight, Search, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { KeycapCombo } from "@/components/ui/Keycap";
import { useI18n } from "@/lib/i18n/useI18n";
import {
  getSettingsSampleSearches,
  type SettingsSearchMatch,
} from "@/lib/settings/settingsSearchIndex";

interface SettingsSearchResultsProps {
  query: string;
  matches: readonly SettingsSearchMatch[];
  selectedIndex: number;
  onHoverIndex: (index: number) => void;
  onSelectMatch: (match: SettingsSearchMatch) => void;
  onQuickQuery: (nextQuery: string) => void;
  onClear: () => void;
}

export function SettingsSearchResults({
  query,
  matches,
  selectedIndex,
  onHoverIndex,
  onSelectMatch,
  onQuickQuery,
  onClear,
}: SettingsSearchResultsProps) {
  const { t } = useI18n();
  const sampleSearches = getSettingsSampleSearches(t);
  const uniquePages = new Set(matches.map((m) => m.item.page)).size;

  return (
    <div data-testid="settings-search-results" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
            {t("common.search")}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)] tabular-nums">
            {matches.length === 0
              ? t("settings.search_no_results", { query })
              : `${matches.length} (${uniquePages})`}
          </p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          data-testid="settings-search-clear-btn"
          onClick={onClear}
        >
          <X className="h-3.5 w-3.5" />
          <span>{t("settings.search_clear")}</span>
        </Button>
      </div>

      {matches.length === 0 ? (
        <div
          data-testid="settings-search-empty"
          className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-6 py-10 text-center"
        >
          <Search className="h-7 w-7 text-[var(--hibi-text-muted)]/60" />
          <div className="space-y-1">
            <div className="text-sm font-medium text-[var(--hibi-text)]">
              {t("settings.search_no_results", { query })}
            </div>
            <p className="max-w-md text-xs leading-relaxed text-[var(--hibi-text-muted)]">
              {t("settings.search_placeholder")}
            </p>
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5">
            {sampleSearches.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => onQuickQuery(term)}
                className="cursor-pointer rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-1 text-xs font-medium text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent)] hover:text-[var(--hibi-text)]"
              >
                {term}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div
          role="listbox"
          aria-label={t("ui_misc.resultados_da_busca_nas_configuracoes")}
          className="divide-y divide-[var(--hibi-border)] overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
        >
          {matches.map((match, idx) => {
            const active = idx === selectedIndex;
            return (
              <button
                key={`${match.item.id}-${match.item.label}-${idx}`}
                type="button"
                role="option"
                aria-selected={active}
                data-testid={`settings-search-item-${match.item.id}`}
                onMouseEnter={() => onHoverIndex(idx)}
                onClick={() => onSelectMatch(match)}
                className={`flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-3 text-start transition-colors ${
                  active
                    ? "bg-[var(--hibi-accent-pill-bg)]/65"
                    : "hover:bg-white/[0.025]"
                }`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-[var(--hibi-accent-text)]">
                    <span>{match.item.pageTitle}</span>
                    <span className="text-[var(--hibi-text-muted)]/60">·</span>
                    <span className="text-[var(--hibi-text-muted)]">{match.item.section}</span>
                  </div>
                  <div className="truncate text-[13.5px] font-medium text-[var(--hibi-text)]">
                    {match.item.label}
                  </div>
                  <p className="line-clamp-1 text-[11.5px] text-[var(--hibi-text-muted)]">
                    {match.item.description}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2.5">
                  {match.hotkeyDisplay ? (
                    <KeycapCombo combo={match.hotkeyDisplay} />
                  ) : null}
                  <ChevronRight className="h-4 w-4 text-[var(--hibi-text-muted)] rtl:rotate-180" />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
