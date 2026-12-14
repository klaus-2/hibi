import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  GraduationCap,
  Image as ImageIcon,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useI18n } from "@/lib/i18n/useI18n";
import { useHibiStore } from "@/store/useHibiStore";
import { Button } from "@/components/ui/Button";
import { HighlightedSentence, StudyRubyText } from "@/components/study/StudyRubyText";
import { studyStore, useAnkiConfig, useStudyCards } from "@/lib/study/studyStore";
import {
  computeStudyStats,
  isCardDue,
  previewFsrsIntervals,
  sortReviewQueue,
} from "@/lib/study/fsrsScheduler";
import {
  generateReadingForWord,
  readingSystemLabelKey,
} from "@/lib/study/readingGenerator";
import {
  probeAnkiConnect,
  syncCardToAnkiConnect,
  syncDeckToAnkiConnect,
} from "@/lib/study/ankiConnectClient";
import { buildApkgPackage, exportCardsToAnkiTsv } from "@/lib/study/apkgExporter";
import {
  createHibiAnkiTransport,
  enrichCardWithMediaBytes,
  searchStudyWikimediaImages,
  speakStudyCard,
  wikimediaItemToStudyImage,
} from "@/lib/study/studyMediaHelper";
import type {
  AnkiBatchSyncResult,
  AnkiConnectProbeResult,
  FsrsRating,
  StudyFlashcard,
} from "@/lib/study/studyTypes";
import type { WikimediaImageItem } from "@/lib/wikimedia/wikimediaTypes";

type StudySectionTab = "review" | "deck" | "anki";
type DeckFilterMode = "all" | "due" | "new" | "mastered";

function downloadBlobFile(bytes: Uint8Array | string, filename: string, mimeType: string): void {
  let blob: Blob;
  if (typeof bytes === "string") {
    blob = new Blob([bytes], { type: mimeType });
  } else {
    const ab = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(ab).set(bytes);
    blob = new Blob([ab], { type: mimeType });
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function StudyView() {
  const { t, formatNumber } = useI18n();
  const showToast = useHibiStore((s) => s.showToast);
  const openImagesWithQuery = useHibiStore((s) => s.openImageSearchWithQuery);
  const cards = useStudyCards();
  const ankiConfig = useAnkiConfig();

  const [section, setSection] = useState<StudySectionTab>("review");
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [practiceAll, setPracticeAll] = useState(false);
  const [practiceIndex, setPracticeIndex] = useState(0);
  const [showAnswer, setShowAnswer] = useState(false);
  const [sessionReviewed, setSessionReviewed] = useState(0);

  // Deck filter & editor state
  const [searchQuery, setSearchQuery] = useState("");
  const [deckFilter, setDeckFilter] = useState<DeckFilterMode>("all");
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);

  // Editor form state
  const [editWord, setEditWord] = useState("");
  const [editReading, setEditReading] = useState("");
  const [editFurigana, setEditFurigana] = useState("");
  const [editSentence, setEditSentence] = useState("");
  const [editTranslation, setEditTranslation] = useState("");
  const [editPartOfSpeech, setEditPartOfSpeech] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editSourceLangCode, setEditSourceLangCode] = useState("ja");
  const [formError, setFormError] = useState<string | null>(null);

  // Inline Wikimedia image picker inside card editor
  const [wikiQuery, setWikiQuery] = useState("");
  const [wikiResults, setWikiResults] = useState<WikimediaImageItem[]>([]);
  const [wikiLoading, setWikiLoading] = useState(false);
  const [wikiSearched, setWikiSearched] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  // AnkiConnect & Export state
  const [probeResult, setProbeResult] = useState<AnkiConnectProbeResult | null>(null);
  const [probingAnki, setProbingAnki] = useState(false);
  const [syncingAnki, setSyncingAnki] = useState(false);
  const [syncingCardId, setSyncingCardId] = useState<string | null>(null);
  const [lastSyncResult, setLastSyncResult] = useState<AnkiBatchSyncResult | null>(null);
  const [exportingApkg, setExportingApkg] = useState(false);

  const stats = useMemo(() => computeStudyStats(cards, nowTs), [cards, nowTs]);
  const dueQueue = useMemo(() => sortReviewQueue(cards, nowTs), [cards, nowTs]);

  const activeReviewCard: StudyFlashcard | null = useMemo(() => {
    if (practiceAll) {
      if (cards.length === 0) return null;
      return cards[practiceIndex % cards.length] ?? null;
    }
    return dueQueue[0] ?? null;
  }, [cards, dueQueue, practiceAll, practiceIndex]);

  const intervalPreviews = useMemo(() => {
    if (!activeReviewCard) return null;
    return previewFsrsIntervals(activeReviewCard.fsrs, nowTs);
  }, [activeReviewCard, nowTs]);

  const filteredCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cards.filter((c) => {
      if (deckFilter === "due" && !isCardDue(c, nowTs)) return false;
      if (deckFilter === "new" && c.fsrs.status !== "new") return false;
      if (deckFilter === "mastered" && !(c.fsrs.status === "review" && c.fsrs.scheduledDays >= 7)) {
        return false;
      }
      if (!q) return true;
      return (
        c.word.toLowerCase().includes(q) ||
        c.reading.toLowerCase().includes(q) ||
        c.translation.toLowerCase().includes(q) ||
        c.contextSentence.toLowerCase().includes(q) ||
        c.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [cards, deckFilter, nowTs, searchQuery]);

  const selectedCard = useMemo(() => {
    if (creatingNew) return null;
    if (selectedCardId) {
      const found = cards.find((c) => c.id === selectedCardId);
      if (found) return found;
    }
    return filteredCards[0] ?? cards[0] ?? null;
  }, [cards, creatingNew, filteredCards, selectedCardId]);

  // Sync editor form when selected card changes
  useEffect(() => {
    if (creatingNew) return;
    if (!selectedCard) {
      setEditWord("");
      setEditReading("");
      setEditFurigana("");
      setEditSentence("");
      setEditTranslation("");
      setEditPartOfSpeech("");
      setEditNotes("");
      setEditTags("");
      setWikiQuery("");
      setWikiResults([]);
      setFormError(null);
      return;
    }
    setEditWord(selectedCard.word);
    setEditReading(selectedCard.reading);
    setEditFurigana(selectedCard.furigana);
    setEditSentence(selectedCard.contextSentence);
    setEditTranslation(selectedCard.translation);
    setEditPartOfSpeech(selectedCard.partOfSpeech);
    setEditNotes(selectedCard.notes);
    setEditTags(selectedCard.tags.join(", "));
    setEditSourceLangCode(selectedCard.sourceLangCode || "en");
    setWikiQuery(selectedCard.word);
    setWikiResults([]);
    setWikiSearched(false);
    setFormError(null);
  }, [creatingNew, selectedCard]);

  const handleRateCard = useCallback(
    (rating: FsrsRating) => {
      if (!activeReviewCard) return;
      const ts = Date.now();
      studyStore.reviewCard(activeReviewCard.id, rating, ts);
      setNowTs(ts);
      setShowAnswer(false);
      setSessionReviewed((n) => n + 1);
      if (practiceAll) {
        setPracticeIndex((i) => i + 1);
      }
    },
    [activeReviewCard, practiceAll]
  );

  // Keyboard shortcuts during Review tab (Space/Enter to flip, 1-4 to rate)
  useEffect(() => {
    if (section !== "review" || !activeReviewCard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === "Space" || e.key === "Enter") {
        if (!showAnswer) {
          e.preventDefault();
          setShowAnswer(true);
        }
        return;
      }
      if (showAnswer && (e.key === "1" || e.key === "2" || e.key === "3" || e.key === "4")) {
        e.preventDefault();
        handleRateCard(Number(e.key) as FsrsRating);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeReviewCard, handleRateCard, section, showAnswer]);

  const handleStartNewCard = () => {
    setSection("deck");
    setCreatingNew(true);
    setSelectedCardId(null);
    setEditWord("");
    setEditReading("");
    setEditFurigana("");
    setEditSentence("");
    setEditTranslation("");
    setEditPartOfSpeech("");
    setEditNotes("");
    setEditTags("");
    setEditSourceLangCode("ja");
    setWikiQuery("");
    setWikiResults([]);
    setFormError(null);
  };

  const handleAutoGenerateReading = () => {
    const cleanWord = editWord.trim();
    if (!cleanWord) return;
    const info = generateReadingForWord({
      word: cleanWord,
      langCode: editSourceLangCode,
    });
    if (info.display) {
      setEditReading(info.display);
    }
    if (info.furigana) {
      setEditFurigana(info.furigana);
    }
    if (!info.display) {
      showToast(t("study.reading_not_detected"), cleanWord, "info");
    }
  };

  const handleSaveCardForm = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanWord = editWord.trim();
    const cleanTranslation = editTranslation.trim();
    if (!cleanWord) {
      setFormError(t("study.error_word_required"));
      return;
    }
    if (!cleanTranslation) {
      setFormError(t("study.error_translation_required"));
      return;
    }
    setFormError(null);

    const parsedTags = editTags
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (creatingNew || !selectedCard) {
      const { card } = studyStore.upsertCard({
        word: cleanWord,
        reading: editReading.trim() || undefined,
        furigana: editFurigana.trim() || undefined,
        contextSentence: editSentence.trim(),
        translation: cleanTranslation,
        partOfSpeech: editPartOfSpeech.trim(),
        notes: editNotes.trim(),
        sourceLangCode: editSourceLangCode,
        tags: parsedTags,
        origin: "manual",
      });
      setCreatingNew(false);
      setSelectedCardId(card.id);
      setNowTs(Date.now());
      showToast(t("study.card_saved_toast"), card.word, "success");
    } else {
      const readingInfo = generateReadingForWord({
        word: cleanWord,
        langCode: editSourceLangCode,
        dictionaryReading: editReading.trim() || undefined,
      });
      studyStore.updateCard(selectedCard.id, {
        word: cleanWord,
        reading: editReading.trim() || readingInfo.display,
        readingSystem: readingInfo.system,
        furigana: editFurigana.trim() || readingInfo.furigana || "",
        contextSentence: editSentence.trim(),
        translation: cleanTranslation,
        partOfSpeech: editPartOfSpeech.trim(),
        notes: editNotes.trim(),
        sourceLangCode: editSourceLangCode,
        tags: parsedTags,
      });
      showToast(t("study.card_updated_toast"), cleanWord, "success");
    }
  };

  const handleSearchWikimedia = async () => {
    const q = (wikiQuery || editWord).trim();
    if (!q) return;
    setWikiLoading(true);
    setWikiSearched(true);
    try {
      const items = await searchStudyWikimediaImages(q, 6);
      setWikiResults(items);
    } finally {
      setWikiLoading(false);
    }
  };

  const handleAttachWikimediaItem = (item: WikimediaImageItem) => {
    if (!selectedCard) return;
    const attachment = wikimediaItemToStudyImage(item);
    studyStore.attachImage(selectedCard.id, attachment);
    setBrokenImages((prev) => ({ ...prev, [selectedCard.id]: false }));
    showToast(t("study.image_attached_toast"), item.title, "success");
  };

  const handleProbeAnki = async () => {
    setProbingAnki(true);
    try {
      const res = await probeAnkiConnect({
        url: ankiConfig.url,
        apiKey: ankiConfig.apiKey,
        transport: createHibiAnkiTransport(),
      });
      setProbeResult(res);
      if (res.reachable) {
        showToast(
          t("study.anki_connected_toast"),
          `AnkiConnect v${res.version ?? 6} · ${res.decks.length} ${t("study.decks_unit")}`,
          "success"
        );
      } else {
        showToast(t("study.anki_unreachable_toast"), res.error ?? "", "error");
      }
    } finally {
      setProbingAnki(false);
    }
  };

  const handleSyncSingleCard = async (card: StudyFlashcard) => {
    setSyncingCardId(card.id);
    try {
      const enriched = await enrichCardWithMediaBytes(card, {
        includeImage: ankiConfig.includeImage,
      });
      const res = await syncCardToAnkiConnect({
        card: enriched,
        config: ankiConfig,
        transport: createHibiAnkiTransport(),
      });
      if (res.ok) {
        studyStore.markSyncedToAnki(card.id, res.noteId);
        showToast(
          res.duplicate ? t("study.anki_duplicate_toast") : t("study.anki_card_synced_toast"),
          card.word,
          "success"
        );
      } else {
        showToast(t("study.anki_sync_failed_toast"), res.error ?? "", "error");
      }
    } finally {
      setSyncingCardId(null);
    }
  };

  const handleSyncAllToAnki = async () => {
    if (cards.length === 0) return;
    setSyncingAnki(true);
    try {
      const enrichedCards = await Promise.all(
        cards.map((c) => enrichCardWithMediaBytes(c, { includeImage: ankiConfig.includeImage }))
      );
      const report = await syncDeckToAnkiConnect({
        cards: enrichedCards,
        config: ankiConfig,
        transport: createHibiAnkiTransport(),
      });
      setLastSyncResult(report);
      for (const item of report.items) {
        if (item.ok) {
          studyStore.markSyncedToAnki(item.cardId, item.noteId);
        }
      }
      if (report.failed === 0) {
        showToast(
          t("study.anki_batch_done_toast"),
          t("study.anki_batch_summary", {
            synced: report.synced,
            duplicates: report.duplicates,
          }),
          "success"
        );
      } else {
        showToast(
          t("study.anki_sync_failed_toast"),
          t("study.anki_batch_errors", { failed: report.failed }),
          "error"
        );
      }
    } finally {
      setSyncingAnki(false);
    }
  };

  const handleExportApkg = async () => {
    if (cards.length === 0) {
      showToast(t("study.empty_deck_title"), "", "info");
      return;
    }
    setExportingApkg(true);
    try {
      const enrichedCards = ankiConfig.includeImage
        ? await Promise.all(
            cards.map((c) => enrichCardWithMediaBytes(c, { includeImage: true }))
          )
        : cards;
      const pkg = await buildApkgPackage({
        cards: enrichedCards,
        deckName: ankiConfig.deckName,
      });
      downloadBlobFile(pkg.bytes, pkg.filename, "application/octet-stream");
      showToast(
        t("study.apkg_exported_toast"),
        `${pkg.filename} · ${pkg.cardCount} ${t("study.cards_unit")}`,
        "success"
      );
    } catch (err: unknown) {
      showToast(
        t("common.error"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    } finally {
      setExportingApkg(false);
    }
  };

  const handleExportTsv = () => {
    if (cards.length === 0) return;
    const tsv = exportCardsToAnkiTsv(cards, ankiConfig.deckName);
    downloadBlobFile(tsv, "hibi-study-anki.tsv", "text/tab-separated-values;charset=utf-8");
    showToast(t("study.tsv_exported_toast"), "hibi-study-anki.tsv", "success");
  };

  return (
    <div
      data-testid="study-view"
      className="flex h-full flex-col gap-3 overflow-hidden p-3 sm:p-4"
    >
      {/* Clean Workspace Header (Top Bar Contract: title — segmented nav — primary actions) */}
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <GraduationCap className="h-5 w-5 shrink-0 text-[var(--hibi-accent-text)]" />
          <h1 className="truncate text-base font-semibold tracking-tight text-[var(--hibi-text)]">
            {t("study.title")}
          </h1>
        </div>

        {/* Interactive Segmented Tabs */}
        <div
          role="tablist"
          aria-label={t("study.sections_aria")}
          className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/60 p-1"
        >
          {(
            [
              { id: "review", label: t("study.tab_review"), icon: Sparkles },
              { id: "deck", label: t("study.tab_deck"), icon: Layers },
              { id: "anki", label: t("study.tab_anki"), icon: Send },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = section === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`study-tab-${tab.id}`}
                onClick={() => setSection(tab.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Right Primary Actions */}
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="study-new-card-btn"
            onClick={handleStartNewCard}
            className="whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("study.new_card")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            data-testid="study-header-export-apkg"
            disabled={exportingApkg || cards.length === 0}
            onClick={() => void handleExportApkg()}
            className="whitespace-nowrap"
          >
            {exportingApkg ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>{t("study.export_apkg")}</span>
          </Button>
        </div>
      </header>

      {/* Quiet Tabular KPI Strip (Single-Elevation Hairline Grid, Zero Pill Clutter) */}
      <section
        aria-label={t("study.stats_aria")}
        data-testid="study-kpi-strip"
        className="grid grid-cols-2 divide-y divide-[var(--hibi-border)] rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] sm:grid-cols-4 sm:divide-x sm:divide-y-0"
      >
        <div className="px-4 py-2.5">
          <div className="text-[11px] text-[var(--hibi-text-muted)]">{t("study.kpi_due_today")}</div>
          <div
            data-testid="study-kpi-due"
            className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[var(--hibi-accent-text)]"
          >
            {formatNumber(stats.dueNow)}
          </div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-[11px] text-[var(--hibi-text-muted)]">{t("study.kpi_total_cards")}</div>
          <div
            data-testid="study-kpi-total"
            className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[var(--hibi-text)]"
          >
            {formatNumber(stats.total)}
          </div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-[11px] text-[var(--hibi-text-muted)]">{t("study.kpi_retention")}</div>
          <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[var(--hibi-text)]">
            {stats.averageRetention}%
          </div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-[11px] text-[var(--hibi-text-muted)]">{t("study.kpi_synced_anki")}</div>
          <div className="mt-0.5 flex items-baseline gap-2 font-mono text-lg font-semibold tabular-nums text-[var(--hibi-text)]">
            <span>
              {formatNumber(stats.syncedCount)}/{formatNumber(stats.total)}
            </span>
            <span className="font-sans text-[11px] font-normal text-[var(--hibi-text-muted)]">
              {probeResult?.reachable
                ? t("study.anki_online_short")
                : t("study.anki_offline_short")}
            </span>
          </div>
        </div>
      </section>

      {/* Main Content Viewport */}
      <div className="hibi-scroll min-h-0 flex-1 overflow-y-auto">
        {section === "review" ? (
          <div
            data-testid="study-review-stage"
            className="mx-auto flex h-full max-w-2xl flex-col justify-center py-2"
          >
            {cards.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-10 text-center">
                <GraduationCap className="h-8 w-8 text-[var(--hibi-text-muted)]" />
                <div className="max-w-md space-y-1">
                  <h2 className="text-base font-semibold text-[var(--hibi-text)]">
                    {t("study.empty_deck_title")}
                  </h2>
                  <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                    {t("study.empty_deck_desc")}
                  </p>
                </div>
                <Button type="button" size="sm" variant="primary" onClick={handleStartNewCard}>
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t("study.new_card")}</span>
                </Button>
              </div>
            ) : !activeReviewCard ? (
              <div
                data-testid="study-session-complete"
                className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-10 text-center"
              >
                <CheckCircle2 className="h-8 w-8 text-emerald-500" />
                <div className="max-w-md space-y-1">
                  <h2 className="text-base font-semibold text-[var(--hibi-text)]">
                    {t("study.session_complete_title")}
                  </h2>
                  <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                    {t("study.session_complete_desc", {
                      count: stats.reviewedToday + sessionReviewed,
                    })}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    data-testid="study-practice-all-btn"
                    onClick={() => {
                      setPracticeAll(true);
                      setPracticeIndex(0);
                      setShowAnswer(false);
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>{t("study.practice_all_cards")}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setSection("anki")}
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>{t("study.open_anki_sync")}</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-6">
                {/* Quiet Metadata Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--hibi-text-muted)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>{activeReviewCard.deckName}</span>
                    {activeReviewCard.readingSystem !== "none" ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{t(readingSystemLabelKey(activeReviewCard.readingSystem))}</span>
                      </>
                    ) : null}
                    {activeReviewCard.partOfSpeech ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="italic">{activeReviewCard.partOfSpeech}</span>
                      </>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span>
                      {practiceAll
                        ? `${(practiceIndex % cards.length) + 1} / ${cards.length}`
                        : t("study.remaining_due", { count: dueQueue.length })}
                    </span>
                    <button
                      type="button"
                      onClick={() => speakStudyCard(activeReviewCard)}
                      title={t("study.listen_tts")}
                      aria-label={t("study.listen_tts")}
                      data-testid="study-review-listen-btn"
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--hibi-border)] px-2 py-1 font-sans text-[11px] text-[var(--hibi-text)] transition-colors hover:border-[var(--hibi-accent-pill-border)] hover:text-[var(--hibi-accent-text)]"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      <span>{t("study.listen_tts")}</span>
                    </button>
                  </div>
                </div>

                {/* Front Face */}
                <div className="flex flex-col items-center gap-3 py-4 text-center">
                  <div
                    data-testid="study-review-word"
                    className="text-3xl font-semibold tracking-tight text-[var(--hibi-text)] sm:text-4xl"
                  >
                    <StudyRubyText
                      word={activeReviewCard.word}
                      furigana={activeReviewCard.furigana}
                    />
                  </div>

                  {activeReviewCard.reading ? (
                    <div
                      data-testid="study-review-reading"
                      className="font-mono text-sm text-[var(--hibi-text-muted)]"
                    >
                      {activeReviewCard.reading}
                    </div>
                  ) : null}

                  {activeReviewCard.contextSentence ? (
                    <HighlightedSentence
                      sentence={activeReviewCard.contextSentence}
                      word={activeReviewCard.word}
                      className="max-w-xl text-sm leading-relaxed text-[var(--hibi-text)]/90"
                    />
                  ) : null}

                  {activeReviewCard.image?.thumbUrl && !brokenImages[activeReviewCard.id] ? (
                    <figure className="mt-2 overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
                      <img
                        src={activeReviewCard.image.thumbUrl}
                        alt={activeReviewCard.image.title || activeReviewCard.word}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenImages((prev) => ({
                            ...prev,
                            [activeReviewCard.id]: true,
                          }))
                        }
                        className="max-h-44 w-auto object-cover"
                      />
                    </figure>
                  ) : null}
                </div>

                {/* Divider & Back Face */}
                {showAnswer ? (
                  <div
                    data-testid="study-review-answer"
                    className="space-y-4 border-t border-[var(--hibi-border)] pt-5"
                  >
                    <div className="space-y-1.5 text-center">
                      <div className="text-xl font-semibold text-[var(--hibi-text)]">
                        {activeReviewCard.translation}
                      </div>
                      {activeReviewCard.notes ? (
                        <p className="mx-auto max-w-lg text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                          {activeReviewCard.notes}
                        </p>
                      ) : null}
                    </div>

                    {/* FSRS-5 4-Grade Rating Bar */}
                    {intervalPreviews ? (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {(
                          [
                            {
                              rating: 1 as FsrsRating,
                              label: t("study.rate_again"),
                              shortcut: "1",
                              tone: "hover:border-rose-500/50 hover:text-rose-500",
                            },
                            {
                              rating: 2 as FsrsRating,
                              label: t("study.rate_hard"),
                              shortcut: "2",
                              tone: "hover:border-amber-500/50 hover:text-amber-500",
                            },
                            {
                              rating: 3 as FsrsRating,
                              label: t("study.rate_good"),
                              shortcut: "3",
                              tone: "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]/50 text-[var(--hibi-accent-text)]",
                            },
                            {
                              rating: 4 as FsrsRating,
                              label: t("study.rate_easy"),
                              shortcut: "4",
                              tone: "hover:border-emerald-500/50 hover:text-emerald-500",
                            },
                          ] as const
                        ).map((item) => (
                          <button
                            key={item.rating}
                            type="button"
                            data-testid={`study-rate-${item.rating}`}
                            onClick={() => handleRateCard(item.rating)}
                            className={`flex cursor-pointer flex-col items-center gap-0.5 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-2.5 text-xs font-medium text-[var(--hibi-text)] transition-colors ${item.tone}`}
                          >
                            <span className="flex items-center gap-1.5">
                              <span className="font-mono text-[10px] opacity-60">
                                {item.shortcut}
                              </span>
                              <span>{item.label}</span>
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                              {intervalPreviews[item.rating].label}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {/* Quiet Card Utility Footer */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[var(--hibi-text-muted)]">
                      <span>{t("study.shortcuts_hint")}</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCardId(activeReviewCard.id);
                            setCreatingNew(false);
                            setSection("deck");
                          }}
                          className="cursor-pointer font-medium text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)] hover:underline"
                        >
                          {t("study.edit_card")}
                        </button>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          disabled={syncingCardId === activeReviewCard.id}
                          onClick={() => void handleSyncSingleCard(activeReviewCard)}
                          className="inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--hibi-accent-text)] hover:underline disabled:opacity-50"
                        >
                          {syncingCardId === activeReviewCard.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Send className="h-3 w-3" />
                          )}
                          <span>{t("study.send_to_anki")}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 border-t border-[var(--hibi-border)] pt-5">
                    <Button
                      type="button"
                      size="md"
                      variant="primary"
                      data-testid="study-show-answer-btn"
                      onClick={() => setShowAnswer(true)}
                      className="min-w-[220px]"
                    >
                      <span>{t("study.show_answer")}</span>
                    </Button>
                    <span className="text-[11px] text-[var(--hibi-text-muted)]">
                      {t("study.space_to_reveal")}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : section === "deck" ? (
          <div
            data-testid="study-deck-workspace"
            className="grid h-full min-h-[480px] grid-cols-1 items-stretch gap-3 lg:grid-cols-12"
          >
            {/* Left Column: Searchable Deck List */}
            <section className="flex min-h-0 flex-col gap-2.5 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3.5 lg:col-span-5">
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t("study.search_cards_placeholder")}
                  aria-label={t("study.search_cards_placeholder")}
                  className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-7 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label={t("common.clear")}
                    className="absolute end-2 cursor-pointer text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "all", label: t("study.filter_all") },
                    { id: "due", label: t("study.filter_due") },
                    { id: "new", label: t("study.filter_new") },
                    { id: "mastered", label: t("study.filter_mastered") },
                  ] as const
                ).map((f) => {
                  const active = deckFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setDeckFilter(f.id)}
                      className={`cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        active
                          ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                          : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>

              <div className="hibi-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto pe-0.5">
                {filteredCards.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-xs text-[var(--hibi-text-muted)]">
                    <BookOpen className="h-5 w-5 opacity-60" />
                    <span>{t("study.no_cards_match")}</span>
                  </div>
                ) : (
                  filteredCards.map((card) => {
                    const isSelected = !creatingNew && selectedCard?.id === card.id;
                    const due = isCardDue(card, nowTs);
                    return (
                      <button
                        key={card.id}
                        type="button"
                        data-testid={`study-deck-card-${card.id}`}
                        onClick={() => {
                          setCreatingNew(false);
                          setSelectedCardId(card.id);
                        }}
                        className={`flex w-full cursor-pointer items-start justify-between gap-2.5 rounded-xl border p-2.5 text-start transition-colors ${
                          isSelected
                            ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]/35"
                            : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/60 hover:border-[var(--hibi-border-strong)]"
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-baseline gap-1.5">
                            <span
                              dir="auto"
                              className="truncate text-sm font-semibold text-[var(--hibi-text)]"
                            >
                              {card.word}
                            </span>
                            {card.reading ? (
                              <span className="truncate font-mono text-[11px] text-[var(--hibi-text-muted)]">
                                {card.reading}
                              </span>
                            ) : null}
                          </div>
                          <div className="truncate text-xs text-[var(--hibi-text-muted)]">
                            {card.translation}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--hibi-text-muted)]/80">
                            <span>{due ? t("study.status_due") : t("study.status_scheduled")}</span>
                            {card.image ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{t("study.has_image")}</span>
                              </>
                            ) : null}
                            {card.ankiNoteId !== null ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-emerald-500">{t("study.synced_label")}</span>
                              </>
                            ) : null}
                          </div>
                        </div>

                        {card.image?.thumbUrl && !brokenImages[card.id] ? (
                          <img
                            src={card.image.thumbUrl}
                            alt={card.word}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenImages((prev) => ({ ...prev, [card.id]: true }))
                            }
                            className="h-11 w-11 shrink-0 rounded-lg border border-[var(--hibi-border)] object-cover"
                          />
                        ) : null}
                      </button>
                    );
                  })
                )}
              </div>
            </section>

            {/* Right Column: Rich Card Editor + Wikimedia Commons Image Picker */}
            <section className="flex min-h-0 flex-col gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] pb-2.5">
                <h2 className="text-sm font-semibold text-[var(--hibi-text)]">
                  {creatingNew ? t("study.create_card_heading") : t("study.edit_card_heading")}
                </h2>
                {selectedCard && !creatingNew ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => speakStudyCard(selectedCard)}
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      <span>{t("study.listen_tts")}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={syncingCardId === selectedCard.id}
                      onClick={() => void handleSyncSingleCard(selectedCard)}
                    >
                      {syncingCardId === selectedCard.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      <span>{t("study.send_to_anki")}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      aria-label={t("study.delete_card")}
                      onClick={() => {
                        studyStore.deleteCard(selectedCard.id);
                        setSelectedCardId(null);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ) : null}
              </div>

              <form onSubmit={handleSaveCardForm} className="hibi-scroll min-h-0 flex-1 space-y-3 overflow-y-auto pe-0.5">
                {formError ? (
                  <div className="flex items-center gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{formError}</span>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  <label className="space-y-1 sm:col-span-8">
                    <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                      {t("study.field_word")}
                    </span>
                    <input
                      type="text"
                      dir="auto"
                      data-testid="study-editor-word"
                      value={editWord}
                      onChange={(e) => setEditWord(e.target.value)}
                      placeholder={t("study.placeholder_word")}
                      className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-sm font-medium text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  </label>
                  <label className="space-y-1 sm:col-span-4">
                    <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                      {t("study.field_source_lang")}
                    </span>
                    <select
                      value={editSourceLangCode}
                      onChange={(e) => setEditSourceLangCode(e.target.value)}
                      className="h-9 w-full cursor-pointer rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    >
                      <option value="ja">Japanese (ja)</option>
                      <option value="en">English (en)</option>
                      <option value="zh">Chinese (zh)</option>
                      <option value="ko">Korean (ko)</option>
                      <option value="pt">Portuguese (pt)</option>
                      <option value="es">Spanish (es)</option>
                      <option value="fr">French (fr)</option>
                      <option value="de">German (de)</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="study-editor-reading"
                        className="text-[11px] font-medium text-[var(--hibi-text-muted)]"
                      >
                        {t("study.field_reading")}
                      </label>
                      <button
                        type="button"
                        data-testid="study-auto-reading-btn"
                        onClick={handleAutoGenerateReading}
                        className="cursor-pointer text-[11px] font-medium text-[var(--hibi-accent-text)] hover:underline"
                      >
                        {t("study.auto_generate_reading")}
                      </button>
                    </div>
                    <input
                      id="study-editor-reading"
                      type="text"
                      value={editReading}
                      onChange={(e) => setEditReading(e.target.value)}
                      placeholder={t("study.placeholder_reading")}
                      className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  </div>
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                      {t("study.field_furigana")}
                    </span>
                    <input
                      type="text"
                      value={editFurigana}
                      onChange={(e) => setEditFurigana(e.target.value)}
                      placeholder="桜[さくら]"
                      className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                    {t("study.field_translation")}
                  </span>
                  <input
                    type="text"
                    dir="auto"
                    data-testid="study-editor-translation"
                    value={editTranslation}
                    onChange={(e) => setEditTranslation(e.target.value)}
                    placeholder={t("study.placeholder_translation")}
                    className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                    {t("study.field_sentence")}
                  </span>
                  <textarea
                    rows={2}
                    dir="auto"
                    data-testid="study-editor-sentence"
                    value={editSentence}
                    onChange={(e) => setEditSentence(e.target.value)}
                    placeholder={t("study.placeholder_sentence")}
                    className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />
                </label>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                      {t("study.field_notes")}
                    </span>
                    <input
                      type="text"
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      placeholder={t("study.placeholder_notes")}
                      className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                      {t("study.field_tags")}
                    </span>
                    <input
                      type="text"
                      value={editTags}
                      onChange={(e) => setEditTags(e.target.value)}
                      placeholder="jlpt, anime, vocab"
                      className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  </label>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button
                    type="submit"
                    size="sm"
                    variant="primary"
                    data-testid="study-editor-save-btn"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{t("study.save_card")}</span>
                  </Button>
                </div>

                {/* Inline Wikimedia Commons Image Picker */}
                {selectedCard && !creatingNew ? (
                  <div className="space-y-2.5 border-t border-[var(--hibi-border)] pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--hibi-text)]">
                        {t("study.wikimedia_section_title")}
                      </span>
                      <button
                        type="button"
                        onClick={() => openImagesWithQuery(wikiQuery || selectedCard.word)}
                        className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--hibi-accent-text)] hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>{t("study.open_full_image_search")}</span>
                      </button>
                    </div>

                    {selectedCard.image ? (
                      <div className="flex items-center gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5">
                        {!brokenImages[selectedCard.id] ? (
                          <img
                            src={selectedCard.image.thumbUrl}
                            alt={selectedCard.image.title}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenImages((prev) => ({
                                ...prev,
                                [selectedCard.id]: true,
                              }))
                            }
                            className="h-14 w-20 shrink-0 rounded-lg object-cover"
                          />
                        ) : (
                          <div className="flex h-14 w-20 shrink-0 items-center justify-center rounded-lg bg-[var(--hibi-elevated)] text-[var(--hibi-text-muted)]">
                            <ImageIcon className="h-5 w-5" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1 text-xs">
                          <div className="truncate font-medium text-[var(--hibi-text)]">
                            {selectedCard.image.title}
                          </div>
                          {selectedCard.image.license ? (
                            <div className="truncate text-[11px] text-[var(--hibi-text-muted)]">
                              {selectedCard.image.license}
                            </div>
                          ) : null}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => studyStore.attachImage(selectedCard.id, null)}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ) : null}

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={wikiQuery}
                        onChange={(e) => setWikiQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleSearchWikimedia();
                          }
                        }}
                        placeholder={t("study.wikimedia_search_placeholder")}
                        className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        data-testid="study-wikimedia-search-btn"
                        disabled={wikiLoading}
                        onClick={() => void handleSearchWikimedia()}
                        className="whitespace-nowrap"
                      >
                        {wikiLoading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ImageIcon className="h-3.5 w-3.5" />
                        )}
                        <span>{t("study.fetch_wikimedia_btn")}</span>
                      </Button>
                    </div>

                    {wikiResults.length > 0 ? (
                      <div
                        data-testid="study-wikimedia-picker-grid"
                        className="grid grid-cols-3 gap-2"
                      >
                        {wikiResults.map((item) => (
                          <button
                            key={item.pageId}
                            type="button"
                            onClick={() => handleAttachWikimediaItem(item)}
                            title={item.title}
                            className="group overflow-hidden rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-start transition-colors hover:border-[var(--hibi-accent)]"
                          >
                            <div className="aspect-[4/3] w-full overflow-hidden bg-[var(--hibi-bg)]">
                              <img
                                src={item.thumbUrl}
                                alt={item.title}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-105"
                              />
                            </div>
                            <div className="truncate px-1.5 py-1 text-[10.5px] text-[var(--hibi-text-muted)]">
                              {item.title}
                            </div>
                          </button>
                        ))}
                      </div>
                    ) : wikiSearched && !wikiLoading ? (
                      <p className="text-[11px] text-[var(--hibi-text-muted)]">
                        {t("study.wikimedia_empty")}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </form>
            </section>
          </div>
        ) : (
          /* Tab 3: AnkiConnect & Offline .apkg / .tsv Export */
          <div
            data-testid="study-anki-panel"
            className="grid grid-cols-1 items-stretch gap-3 lg:grid-cols-2"
          >
            {/* Left: AnkiConnect Real-Time Sync */}
            <section className="flex flex-col justify-between gap-4 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5">
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--hibi-text)]">
                      {t("study.ankiconnect_title")}
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
                      {t("study.ankiconnect_desc")}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="study-anki-probe-btn"
                    disabled={probingAnki}
                    onClick={() => void handleProbeAnki()}
                    className="whitespace-nowrap"
                  >
                    {probingAnki ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>{t("study.test_connection")}</span>
                  </Button>
                </div>

                {probeResult ? (
                  <div
                    data-testid="study-anki-probe-status"
                    className={`rounded-xl border px-3 py-2.5 text-xs ${
                      probeResult.reachable
                        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                        : "border-amber-500/35 bg-amber-500/10 text-[var(--hibi-text)]"
                    }`}
                  >
                    {probeResult.reachable ? (
                      <div className="flex items-center gap-2 font-medium">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>
                          {t("study.anki_connected_detail", {
                            version: probeResult.version ?? 6,
                            decks: probeResult.decks.length,
                            ms: probeResult.latencyMs,
                          })}
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5 font-medium">
                          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                          <span>{t("study.anki_offline_hint_title")}</span>
                        </div>
                        <p className="text-[11px] text-[var(--hibi-text-muted)]">
                          {t("study.anki_offline_hint_desc")}
                        </p>
                      </div>
                    )}
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                      {t("study.ankiconnect_url")}
                    </span>
                    <input
                      type="text"
                      value={ankiConfig.url}
                      onChange={(e) => studyStore.updateAnkiConfig({ url: e.target.value })}
                      className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                      {t("study.anki_deck_name")}
                    </span>
                    <input
                      type="text"
                      list="hibi-anki-decks-datalist"
                      value={ankiConfig.deckName}
                      onChange={(e) => studyStore.updateAnkiConfig({ deckName: e.target.value })}
                      className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                    <datalist id="hibi-anki-decks-datalist">
                      {(probeResult?.decks ?? []).map((d) => (
                        <option key={d} value={d} />
                      ))}
                    </datalist>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                      {t("study.anki_model_name")}
                    </span>
                    <input
                      type="text"
                      list="hibi-anki-models-datalist"
                      value={ankiConfig.modelName}
                      onChange={(e) => studyStore.updateAnkiConfig({ modelName: e.target.value })}
                      className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                    <datalist id="hibi-anki-models-datalist">
                      {(probeResult?.models ?? []).map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                      {t("study.ankiconnect_api_key")}
                    </span>
                    <input
                      type="password"
                      value={ankiConfig.apiKey}
                      onChange={(e) => studyStore.updateAnkiConfig({ apiKey: e.target.value })}
                      placeholder={t("study.optional_label")}
                      className="h-9 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  </label>
                </div>

                <div className="space-y-2 border-t border-[var(--hibi-border)] pt-3 text-xs">
                  <label className="flex cursor-pointer items-center gap-2 text-[var(--hibi-text)]">
                    <input
                      type="checkbox"
                      checked={ankiConfig.includeAudio}
                      onChange={(e) =>
                        studyStore.updateAnkiConfig({ includeAudio: e.target.checked })
                      }
                      className="accent-[var(--hibi-accent)]"
                    />
                    <span>{t("study.opt_include_audio")}</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-[var(--hibi-text)]">
                    <input
                      type="checkbox"
                      checked={ankiConfig.includeImage}
                      onChange={(e) =>
                        studyStore.updateAnkiConfig({ includeImage: e.target.checked })
                      }
                      className="accent-[var(--hibi-accent)]"
                    />
                    <span>{t("study.opt_include_image")}</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-[var(--hibi-text)]">
                    <input
                      type="checkbox"
                      checked={ankiConfig.autoFetchWikimedia}
                      onChange={(e) =>
                        studyStore.updateAnkiConfig({ autoFetchWikimedia: e.target.checked })
                      }
                      className="accent-[var(--hibi-accent)]"
                    />
                    <span>{t("study.opt_auto_wikimedia")}</span>
                  </label>
                </div>

                {lastSyncResult ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--hibi-text-muted)] tabular-nums">
                    <span>
                      {t("study.anki_batch_summary", {
                        synced: lastSyncResult.synced,
                        duplicates: lastSyncResult.duplicates,
                      })}
                    </span>
                    {lastSyncResult.failed > 0 ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-rose-500">
                          {t("study.anki_batch_errors", { failed: lastSyncResult.failed })}
                        </span>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <Button
                type="button"
                size="md"
                variant="primary"
                data-testid="study-sync-all-anki-btn"
                disabled={syncingAnki || cards.length === 0}
                onClick={() => void handleSyncAllToAnki()}
                className="w-full"
              >
                {syncingAnki ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                <span>
                  {t("study.sync_deck_action", { count: cards.length })}
                </span>
              </Button>
            </section>

            {/* Right: Genuine .apkg Package & TSV Export */}
            <section className="flex flex-col justify-between gap-4 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5">
              <div className="space-y-3">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--hibi-text)]">
                    {t("study.apkg_title")}
                  </h2>
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                    {t("study.apkg_desc")}
                  </p>
                </div>

                <dl className="divide-y divide-[var(--hibi-border)] rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/60 text-xs">
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <dt className="text-[var(--hibi-text-muted)]">{t("study.apkg_format_label")}</dt>
                    <dd className="font-mono text-[var(--hibi-text)]">Anki 2.1 (.apkg / SQLite3)</dd>
                  </div>
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <dt className="text-[var(--hibi-text-muted)]">{t("study.apkg_fields_label")}</dt>
                    <dd className="text-end text-[var(--hibi-text)]">
                      {t("study.apkg_fields_value")}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <dt className="text-[var(--hibi-text-muted)]">{t("study.apkg_cards_ready")}</dt>
                    <dd className="font-mono tabular-nums text-[var(--hibi-text)]">
                      {formatNumber(cards.length)}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  size="md"
                  variant="primary"
                  data-testid="study-export-apkg-btn"
                  disabled={exportingApkg || cards.length === 0}
                  onClick={() => void handleExportApkg()}
                  className="w-full"
                >
                  {exportingApkg ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  <span>{t("study.download_apkg_btn")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="study-export-tsv-btn"
                  disabled={cards.length === 0}
                  onClick={handleExportTsv}
                  className="w-full"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  <span>{t("study.download_tsv_btn")}</span>
                </Button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
