import { useState } from "react";
import { Check, GraduationCap } from "lucide-react";
import { useI18n } from "@/lib/i18n/useI18n";
import { useHibiStore } from "@/store/useHibiStore";
import { studyStore, useStudyCards } from "@/lib/study/studyStore";
import {
  searchStudyWikimediaImages,
  wikimediaItemToStudyImage,
} from "@/lib/study/studyMediaHelper";
import type { CreateStudyCardInput } from "@/lib/study/studyTypes";

interface AddToStudyButtonProps {
  payload: CreateStudyCardInput;
  variant?: "icon" | "compact" | "button";
  className?: string;
  testId?: string;
  onSaved?: (cardId: string) => void;
}

export function AddToStudyButton({
  payload,
  variant = "icon",
  className = "",
  testId,
  onSaved,
}: AddToStudyButtonProps) {
  const { t } = useI18n();
  const showToast = useHibiStore((s) => s.showToast);
  const cards = useStudyCards();
  const [justSaved, setJustSaved] = useState(false);

  const word = payload.word.trim();
  const existing = word
    ? cards.find(
        (c) =>
          c.word.trim().toLowerCase() === word.toLowerCase() &&
          (!payload.sourceLangCode ||
            !c.sourceLangCode ||
            c.sourceLangCode.toLowerCase() === payload.sourceLangCode.toLowerCase())
      )
    : undefined;

  const isSaved = Boolean(existing) || justSaved;

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!word) return;

    const { card, created } = studyStore.upsertCard(payload);
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 1800);

    showToast(
      created ? t("study.card_saved_toast") : t("study.card_updated_toast"),
      `${card.word}${card.reading ? ` · ${card.reading}` : ""}`,
      "success"
    );

    const ankiCfg = studyStore.getAnkiConfig();
    if (ankiCfg.autoFetchWikimedia && !card.image) {
      const imageQuery = card.word.length <= 40 ? card.word : card.translation.slice(0, 40);
      void searchStudyWikimediaImages(imageQuery, 1).then((items) => {
        if (items[0]) {
          studyStore.attachImage(card.id, wikimediaItemToStudyImage(items[0]));
        }
      });
    }

    onSaved?.(card.id);
  };

  const label = isSaved ? t("study.saved_in_study") : t("study.add_flashcard");

  if (variant === "icon") {
    return (
      <button
        type="button"
        data-testid={testId}
        disabled={!word}
        onClick={handleClick}
        title={label}
        aria-label={`${label}: ${word}`}
        aria-pressed={isSaved}
        className={`inline-flex cursor-pointer items-center justify-center rounded-md p-1 transition-colors disabled:opacity-40 ${
          isSaved
            ? "text-emerald-500 hover:bg-emerald-500/10"
            : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-accent-text)]"
        } ${className}`}
      >
        {isSaved ? <Check className="h-3.5 w-3.5" /> : <GraduationCap className="h-3.5 w-3.5" />}
      </button>
    );
  }

  if (variant === "compact") {
    return (
      <button
        type="button"
        data-testid={testId}
        disabled={!word}
        onClick={handleClick}
        title={label}
        aria-label={`${label}: ${word}`}
        aria-pressed={isSaved}
        className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border px-2 text-[11px] font-medium transition-colors disabled:opacity-40 ${
          isSaved
            ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-500"
            : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
        } ${className}`}
      >
        {isSaved ? <Check className="h-3 w-3 shrink-0" /> : <GraduationCap className="h-3 w-3 shrink-0" />}
        <span>{isSaved ? t("study.saved_short") : t("study.flashcard_short")}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      data-testid={testId}
      disabled={!word}
      onClick={handleClick}
      aria-pressed={isSaved}
      className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-40 ${
        isSaved
          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-500"
          : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text)] hover:border-[var(--hibi-accent-pill-border)] hover:text-[var(--hibi-accent-text)]"
      } ${className}`}
    >
      {isSaved ? <Check className="h-3.5 w-3.5 shrink-0" /> : <GraduationCap className="h-3.5 w-3.5 shrink-0" />}
      <span>{label}</span>
    </button>
  );
}
