import { useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  SlidersHorizontal,
  Volume2,
  X,
} from "lucide-react";
import { useI18n } from "@/lib/i18n/useI18n";
import type { SingleWordAutoLookupState } from "@/lib/useSingleWordAutoLookup";
import { openExternalUrl } from "@/lib/tauri";
import { AddToStudyButton } from "@/components/study/AddToStudyButton";

interface SingleWordLookupCardProps {
  lookup: SingleWordAutoLookupState;
  compact?: boolean;
  variant?: "default" | "popup" | "popup-icons";
  contextSentence?: string;
  translationText?: string;
  sourceLangId?: number;
  sourceLangCode?: string;
  targetLangId?: number;
  targetLangCode?: string;
  serviceId?: number;
  onSpeakWord?: (word: string) => void;
  onCopyDefinition?: (text: string) => void;
  onOpenInDictionary?: (word: string, mode: "offline" | "online") => void;
  onConfigure?: () => void;
}

export function SingleWordLookupCard({
  lookup,
  compact = false,
  variant,
  contextSentence,
  translationText,
  sourceLangId,
  sourceLangCode,
  targetLangId,
  targetLangCode,
  serviceId,
  onSpeakWord,
  onCopyDefinition,
  onOpenInDictionary,
  onConfigure,
}: SingleWordLookupCardProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [copiedDef, setCopiedDef] = useState(false);

  if (!lookup.active || !lookup.word) {
    return null;
  }

  const resolvedVariant: "default" | "popup" | "popup-icons" =
    variant ?? (compact ? "popup" : "default");
  const isCompact = compact || resolvedVariant !== "default";
  const isPopupIcons = resolvedVariant === "popup-icons";

  const primaryOffline = lookup.offlineHits[0] ?? null;
  const extraOffline = lookup.offlineHits.slice(1);
  const effectiveMode: "offline" | "online" =
    lookup.source === "online" ? "online" : "offline";

  const copyableText = primaryOffline
    ? `${primaryOffline.entry.term}${primaryOffline.entry.reading ? ` (${primaryOffline.entry.reading})` : ""}: ${primaryOffline.entry.definition}`
    : lookup.onlineResult?.snippet.summary ?? "";

  const handleCopy = () => {
    if (!copyableText || !onCopyDefinition) return;
    onCopyDefinition(copyableText);
    setCopiedDef(true);
    window.setTimeout(() => setCopiedDef(false), 1400);
  };

  const sourceLabel =
    lookup.source === "offline"
      ? primaryOffline?.dictionaryName ?? t("word_lookup.default_offline_source")
      : lookup.onlineResult?.serviceName ?? lookup.onlineServiceName;

  const timingLabel =
    lookup.elapsedMs !== null
      ? lookup.elapsedMs < 1
        ? "<1 ms"
        : `${Math.round(lookup.elapsedMs)} ms`
      : null;

  const testId = isPopupIcons
    ? "popup-icons-single-word-lookup"
    : isCompact
      ? "popup-single-word-lookup"
      : "single-word-lookup-card";

  const containerClass = isPopupIcons
    ? "w-full select-text border-t border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/55 px-2.5 py-2 text-[11.5px]"
    : isCompact
      ? "mt-2 border-t border-[var(--hibi-border)] pt-2 text-[11.5px]"
      : "relative z-10 shrink-0 border-t border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/45 px-4 py-2.5 @[520px]:px-5";

  return (
    <section
      aria-label={t("word_lookup.section_aria", { word: lookup.word })}
      data-testid={testId}
      data-lookup-status={lookup.status}
      data-lookup-source={lookup.source ?? "none"}
      data-no-drag={isPopupIcons ? "true" : undefined}
      className={containerClass}
    >
      {/* Clean unboxed header row with typographic separators */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
          <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
          <span
            dir="auto"
            className="min-w-0 truncate text-[12.5px] font-semibold text-[var(--hibi-text)]"
          >
            {primaryOffline?.entry.term ?? lookup.word}
          </span>
          {primaryOffline?.entry.reading ? (
            <>
              <span aria-hidden="true" className="shrink-0 opacity-45">
                ·
              </span>
              <span className="min-w-0 truncate font-mono text-[10.5px]">
                {primaryOffline.entry.reading}
              </span>
            </>
          ) : null}
          {primaryOffline?.entry.partOfSpeech ? (
            <>
              <span aria-hidden="true" className="shrink-0 opacity-45">
                ·
              </span>
              <span className="shrink-0 italic">{primaryOffline.entry.partOfSpeech}</span>
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {onSpeakWord ? (
            <button
              type="button"
              onClick={() => onSpeakWord(lookup.word ?? "")}
              title={t("word_lookup.speak_title")}
              aria-label={t("word_lookup.speak_aria", { word: lookup.word })}
              className="cursor-pointer rounded-md p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            >
              <Volume2 className="h-3.5 w-3.5" />
            </button>
          ) : null}

          {copyableText && onCopyDefinition ? (
            <button
              type="button"
              onClick={handleCopy}
              title={t("word_lookup.copy_title")}
              aria-label={t("word_lookup.copy_aria")}
              className="cursor-pointer rounded-md p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            >
              {copiedDef ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          ) : null}

          <AddToStudyButton
            variant="icon"
            testId={isCompact ? "popup-word-add-study-btn" : "single-word-add-study-btn"}
            payload={{
              word: primaryOffline?.entry.term ?? lookup.word,
              translation:
                translationText?.trim() ||
                primaryOffline?.entry.definition ||
                lookup.onlineResult?.snippet.summary ||
                lookup.word,
              contextSentence:
                contextSentence?.trim() || primaryOffline?.entry.example || "",
              reading: primaryOffline?.entry.reading || undefined,
              partOfSpeech: primaryOffline?.entry.partOfSpeech || "",
              sourceLangId,
              sourceLangCode,
              targetLangId,
              targetLangCode,
              serviceId,
              origin: "word-lookup",
            }}
          />

          {onOpenInDictionary ? (
            <button
              type="button"
              data-testid="single-word-open-dict"
              onClick={() => onOpenInDictionary(lookup.word ?? "", effectiveMode)}
              title={t("word_lookup.open_dict_title")}
              className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--hibi-accent-text)] transition-colors hover:bg-[var(--hibi-accent-pill-bg)]"
            >
              <span>
                {isCompact ? t("word_lookup.open_dict_compact") : t("word_lookup.open_dict_full")}
              </span>
            </button>
          ) : null}

          {!isCompact && onConfigure ? (
            <button
              type="button"
              onClick={onConfigure}
              title={t("word_lookup.configure_title")}
              aria-label={t("word_lookup.configure_aria")}
              className="cursor-pointer rounded-md p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          ) : null}

          <button
            type="button"
            onClick={lookup.dismissCurrentWord}
            title={t("word_lookup.dismiss_title")}
            aria-label={t("word_lookup.dismiss_aria")}
            className="cursor-pointer rounded-md p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Body states: Loading / Found (Offline) / Found (Online) / Empty / Error */}
      <div className="mt-1.5">
        {lookup.status === "loading" ? (
          <div className="flex items-center gap-2 text-xs text-[var(--hibi-text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--hibi-accent-text)]" />
            <span>{t("word_lookup.loading_online", { service: lookup.onlineServiceName })}</span>
          </div>
        ) : lookup.status === "found" && primaryOffline ? (
          <div className="space-y-1.5">
            <p
              dir="auto"
              className={`leading-relaxed text-[var(--hibi-text)] ${
                isCompact ? "line-clamp-2 text-[11.5px]" : "text-[12.5px]"
              }`}
            >
              {primaryOffline.entry.definition}
            </p>

            {!isCompact && primaryOffline.entry.example ? (
              <p className="text-[11.5px] italic text-[var(--hibi-text-muted)]">
                “{primaryOffline.entry.example}”
              </p>
            ) : null}

            {primaryOffline.entry.synonyms.length > 0 ? (
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                <span className="font-medium text-[var(--hibi-text)]/80">
                  {t("word_lookup.synonyms_label")}
                </span>
                <span>{primaryOffline.entry.synonyms.slice(0, isCompact ? 3 : 6).join(" · ")}</span>
              </div>
            ) : null}

            {!isCompact && extraOffline.length > 0 ? (
              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => setExpanded((e) => !e)}
                  className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--hibi-accent-text)] hover:underline"
                >
                  {expanded ? (
                    <>
                      <ChevronUp className="h-3 w-3" />
                      <span>{t("word_lookup.hide_extra_entries")}</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="h-3 w-3" />
                      <span>{t("word_lookup.more_entries", { count: extraOffline.length })}</span>
                    </>
                  )}
                </button>
                {expanded ? (
                  <div className="mt-1.5 space-y-1.5 border-t border-[var(--hibi-border)]/70 pt-1.5">
                    {extraOffline.map((hit) => (
                      <div
                        key={`${hit.dictionaryId}-${hit.entry.rowIndex}`}
                        className="text-[11.5px] leading-snug"
                      >
                        <span className="font-semibold text-[var(--hibi-text)]">
                          {hit.entry.term}
                        </span>
                        {hit.entry.partOfSpeech ? (
                          <span className="ms-1.5 italic text-[var(--hibi-text-muted)]">
                            {hit.entry.partOfSpeech}
                          </span>
                        ) : null}
                        <span className="mx-1.5 text-[var(--hibi-text-muted)]">—</span>
                        <span className="text-[var(--hibi-text-muted)]">
                          {hit.entry.definition}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : lookup.status === "found" && lookup.onlineResult ? (
          (() => {
            const { snippet, externalLink, serviceName } = lookup.onlineResult;
            return (
              <div className="space-y-1">
                <p
                  dir="auto"
                  className={`leading-relaxed text-[var(--hibi-text)] ${
                    isCompact ? "line-clamp-3 text-[11.5px]" : "text-[12.5px]"
                  }`}
                >
                  {snippet.summary}
                </p>
                {!isCompact && externalLink ? (
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(externalLink)}
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--hibi-accent-text)] hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>{t("word_lookup.open_source", { service: serviceName })}</span>
                  </button>
                ) : null}
              </div>
            );
          })()
        ) : lookup.status === "empty" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--hibi-text-muted)]">
            <span>
              {lookup.config.sourceMode === "offline-only"
                ? t("word_lookup.empty_offline", { word: lookup.word })
                : t("word_lookup.empty_all", { word: lookup.word })}
            </span>
            {lookup.config.sourceMode === "offline-only" ? (
              <button
                type="button"
                onClick={lookup.lookupOnlineNow}
                className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--hibi-accent-text)] hover:underline"
              >
                <Globe className="h-3 w-3" />
                <span>{t("word_lookup.lookup_online_now")}</span>
              </button>
            ) : null}
          </div>
        ) : lookup.status === "error" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--hibi-text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-danger)]" />
              <span className="truncate">
                {lookup.errorMessage || t("word_lookup.error_fallback")}
              </span>
            </span>
            <button
              type="button"
              onClick={lookup.retryLookup}
              className="cursor-pointer text-[11px] font-medium text-[var(--hibi-accent-text)] hover:underline"
            >
              {t("word_lookup.retry_btn")}
            </button>
          </div>
        ) : null}
      </div>

      {(!isCompact || isPopupIcons) && lookup.status === "found" ? (
        <div className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-[var(--hibi-text-muted)]/75">
          <span className="truncate">{sourceLabel}</span>
          {timingLabel ? (
            <>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
              <span className="shrink-0 font-mono text-[10px] tabular-nums">{timingLabel}</span>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
