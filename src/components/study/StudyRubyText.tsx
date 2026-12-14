import { parseFuriganaMarkup } from "@/lib/study/readingGenerator";

export function StudyRubyText({
  word,
  furigana,
  className = "",
}: {
  word: string;
  furigana?: string;
  className?: string;
}) {
  const cleanFurigana = (furigana ?? "").trim();
  if (!cleanFurigana || !cleanFurigana.includes("[")) {
    return (
      <span dir="auto" className={className}>
        {word}
      </span>
    );
  }
  const segments = parseFuriganaMarkup(cleanFurigana);
  if (segments.length === 0) {
    return (
      <span dir="auto" className={className}>
        {word}
      </span>
    );
  }
  return (
    <span dir="auto" className={className}>
      {segments.map((seg, idx) =>
        seg.ruby ? (
          <ruby key={`${seg.base}-${idx}`} className="mx-0.5">
            {seg.base}
            <rt className="text-[0.46em] font-normal text-[var(--hibi-text-muted)]">
              {seg.ruby}
            </rt>
          </ruby>
        ) : (
          <span key={`${seg.base}-${idx}`}>{seg.base}</span>
        )
      )}
    </span>
  );
}

export function HighlightedSentence({
  sentence,
  word,
  className = "",
}: {
  sentence: string;
  word: string;
  className?: string;
}) {
  const cleanSentence = sentence.trim();
  const cleanWord = word.trim();
  if (!cleanSentence) return null;
  if (!cleanWord) {
    return (
      <p dir="auto" className={className}>
        {cleanSentence}
      </p>
    );
  }

  const escaped = cleanWord.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = cleanSentence.split(new RegExp(`(${escaped})`, "gi"));
  return (
    <p dir="auto" className={className}>
      {parts.map((part, idx) =>
        part.toLowerCase() === cleanWord.toLowerCase() ? (
          <strong
            key={`${part}-${idx}`}
            className="font-semibold text-[var(--hibi-accent-text)] underline decoration-[var(--hibi-accent)]/45 underline-offset-2"
          >
            {part}
          </strong>
        ) : (
          <span key={`${part}-${idx}`}>{part}</span>
        )
      )}
    </p>
  );
}
