import { memo, useCallback } from "react";
import {
  ArrowUpRight,
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Star,
  Trash2,
  Volume2,
} from "lucide-react";
import {
  buildGlossaryInputFromHistory,
  formatHistoryPreview,
} from "@/lib/history/historyHelpers";
import { Button } from "@/components/ui/Button";
import { AddToStudyButton } from "@/components/study/AddToStudyButton";
import { translateNow } from "@/lib/i18n/useI18n";
import type {
  HistoryEntry,
  HistoryTranslation,
  LanguageInfo,
  ServiceMeta,
} from "@/types/hibi";

interface HistoryEntryCardProps {
  idx: number;
  entry: HistoryEntry;
  visibleTranslations: readonly HistoryTranslation[];
  itemKey: string;
  virtualIndex: number;
  totalCount: number;
  isOpen: boolean;
  serviceById: ReadonlyMap<number, ServiceMeta>;
  langById: ReadonlyMap<number, LanguageInfo>;
  activeCopiedKey: string | null;
  activeSavedGlossaryKey: string | null;
  onMeasureRow: (itemKey: string, index: number, node: HTMLElement | null) => void;
  onToggleExpand: (idx: number, nextOpen: boolean) => void;
  onOpenInTranslator: (entry: HistoryEntry) => void;
  onListenSource: (entry: HistoryEntry) => void;
  onToggleFavorite: (source: string, nextFavorite: boolean) => void;
  onDeleteItem: (idx: number) => void;
  onCopyTranslation: (rowKey: string, text: string) => void;
  onSaveToGlossary: (rowKey: string, src: string, translation: HistoryTranslation) => void;
}

export const HistoryEntryCard = memo(function HistoryEntryCard({
  idx,
  entry,
  visibleTranslations,
  itemKey,
  virtualIndex,
  totalCount,
  isOpen,
  serviceById,
  langById,
  activeCopiedKey,
  activeSavedGlossaryKey,
  onMeasureRow,
  onToggleExpand,
  onOpenInTranslator,
  onListenSource,
  onToggleFavorite,
  onDeleteItem,
  onCopyTranslation,
  onSaveToGlossary,
}: HistoryEntryCardProps) {
  const [src, trs, fav] = entry;
  const preview = formatHistoryPreview(src, 28);
  const firstTr = visibleTranslations[0] ?? trs[0];
  const firstSvc = firstTr ? serviceById.get(firstTr[0]) : undefined;
  const fromLangName = firstTr ? langById.get(firstTr[1])?.name : undefined;
  const toLangName = firstTr ? langById.get(firstTr[2])?.name : undefined;
  const extraCount = Math.max(0, visibleTranslations.length - 1);

  const attachRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      onMeasureRow(itemKey, virtualIndex, node);
    },
    [itemKey, onMeasureRow, virtualIndex]
  );

  return (
    <div
      ref={attachRowRef}
      role="listitem"
      aria-setsize={totalCount}
      aria-posinset={virtualIndex + 1}
      className={virtualIndex < totalCount - 1 ? "pb-1.5" : undefined}
    >
      <div
        data-testid="history-item"
        className="rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 transition-colors hover:border-[var(--hibi-border-strong)]"
      >
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => onToggleExpand(idx, !isOpen)}
            className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-start"
          >
            <span className="mt-0.5 shrink-0 text-[var(--hibi-text-muted)]">
              {isOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </span>
            <span className="min-w-0 flex-1 space-y-0.5">
              <span
                dir="auto"
                className="block line-clamp-2 text-xs font-medium text-[var(--hibi-text)]"
              >
                {src}
              </span>
              {!isOpen && firstTr ? (
                <span className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                  {fromLangName && toLangName ? (
                    <span>
                      {fromLangName} → {toLangName}
                    </span>
                  ) : null}
                  {fromLangName && toLangName && firstSvc ? (
                    <span aria-hidden="true">·</span>
                  ) : null}
                  {firstSvc ? <span>{firstSvc.name}</span> : null}
                  {extraCount > 0 ? <span>+{extraCount}</span> : null}
                </span>
              ) : null}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {firstTr ? (
              <AddToStudyButton
                variant="icon"
                testId={`history-add-study-${idx}`}
                payload={{
                  word:
                    src.trim().split(/\s+/).length <= 5
                      ? src.trim()
                      : src.trim().slice(0, 64),
                  contextSentence: src.trim(),
                  translation: firstTr[3],
                  sourceLangId: firstTr[1],
                  sourceLangCode: langById.get(firstTr[1])?.code ?? "",
                  sourceLangName: fromLangName ?? "",
                  targetLangId: firstTr[2],
                  targetLangCode: langById.get(firstTr[2])?.code ?? "",
                  targetLangName: toLangName ?? "",
                  serviceId: firstTr[0],
                  origin: "history",
                }}
              />
            ) : null}
            <Button
              size="icon"
              variant="ghost"
              title={translateNow("history.open_in_translator")}
              aria-label={`${translateNow("history.open_in_translator")}: ${preview}`}
              onClick={() => onOpenInTranslator(entry)}
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              title={translateNow("translate.listen")}
              aria-label={`${translateNow("translate.listen")}: ${preview}`}
              onClick={() => onListenSource(entry)}
            >
              <Volume2 className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              title={translateNow("translate.favorite")}
              aria-label={`${translateNow("translate.favorite")}: ${preview}`}
              aria-pressed={fav}
              onClick={() => onToggleFavorite(src, !fav)}
            >
              <Star
                className={`h-3.5 w-3.5 ${
                  fav ? "fill-amber-400 text-amber-400" : "text-[var(--hibi-text-muted)]"
                }`}
              />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              title={translateNow("common.delete")}
              aria-label={`${translateNow("common.delete")}: ${preview}`}
              onClick={() => onDeleteItem(idx)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {isOpen && visibleTranslations.length > 0 ? (
          <div className="mt-2 space-y-1.5 border-t border-[var(--hibi-border)] pt-2">
            {visibleTranslations.map((translation, tIdx) => {
              const [svcId, fromId, toId, tr] = translation;
              const svc = serviceById.get(svcId);
              const fromLang = langById.get(fromId)?.name;
              const toLang = langById.get(toId)?.name;
              const rowKey = `${idx}-${svcId}-${tIdx}`;
              const isCopied = activeCopiedKey === rowKey;
              const isSavedToGlossary = activeSavedGlossaryKey === rowKey;
              const canPromoteToGlossary =
                buildGlossaryInputFromHistory(src, translation) !== null;
              const rowLabel = svc?.name ?? `#${svcId}`;

              return (
                <div
                  key={rowKey}
                  className="flex items-start justify-between gap-2 text-xs text-[var(--hibi-text-muted)]"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-1.5">
                    {svc?.icon_data_url ? (
                      <img
                        src={svc.icon_data_url}
                        alt=""
                        className="mt-0.5 h-3.5 w-3.5 shrink-0"
                      />
                    ) : null}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--hibi-text-muted)]">
                        <span className="font-medium text-[var(--hibi-text)]/75">
                          {rowLabel}
                        </span>
                        {fromLang && toLang ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {fromLang} → {toLang}
                            </span>
                          </>
                        ) : null}
                      </div>
                      <div
                        dir="auto"
                        className="break-words text-xs text-[var(--hibi-text)]/95"
                      >
                        {tr}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <AddToStudyButton
                      variant="icon"
                      testId={`history-row-add-study-${rowKey}`}
                      payload={{
                        word:
                          src.trim().split(/\s+/).length <= 5
                            ? src.trim()
                            : src.trim().slice(0, 64),
                        contextSentence: src.trim(),
                        translation: tr,
                        sourceLangId: fromId,
                        sourceLangCode: langById.get(fromId)?.code ?? "",
                        sourceLangName: fromLang ?? "",
                        targetLangId: toId,
                        targetLangCode: langById.get(toId)?.code ?? "",
                        targetLangName: toLang ?? "",
                        serviceId: svcId,
                        origin: "history",
                      }}
                    />
                    {canPromoteToGlossary ? (
                      <button
                        type="button"
                        onClick={() => onSaveToGlossary(rowKey, src, translation)}
                        title={translateNow("history.save_to_glossary")}
                        aria-label={`${translateNow("history.save_to_glossary")} (${rowLabel})`}
                        className="shrink-0 cursor-pointer rounded p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-accent-soft)] hover:text-[var(--hibi-accent)]"
                      >
                        {isSavedToGlossary ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <BookMarked className="h-3.5 w-3.5" />
                        )}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => onCopyTranslation(rowKey, tr)}
                      title={translateNow("history.copy_translation")}
                      aria-label={`${translateNow("history.copy_translation")} (${rowLabel})`}
                      className="shrink-0 cursor-pointer rounded p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-accent-soft)] hover:text-[var(--hibi-text)]"
                    >
                      {isCopied ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
});
