import { useState } from "react";
import { ImageOff } from "lucide-react";
import type { WikimediaImageItem } from "@/lib/wikimedia/wikimediaTypes";
import { useI18n } from "@/lib/i18n/useI18n";

export function WikimediaImageCard({
  item,
  onSelect,
}: {
  item: WikimediaImageItem;
  onSelect: (item: WikimediaImageItem) => void;
}) {
  const { t } = useI18n();
  const [src, setSrc] = useState(item.thumbUrl);
  const [fallbackTried, setFallbackTried] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  const handleImageError = () => {
    if (!fallbackTried && item.imageUrl && item.imageUrl !== src) {
      setFallbackTried(true);
      setSrc(item.imageUrl);
      return;
    }
    setFailed(true);
  };

  const kindLabel = item.kind === "diagram" ? "Diagrama" : "Foto";
  const dimensionsLabel =
    item.width > 0 && item.height > 0 ? `${item.width}×${item.height}` : null;

  return (
    <article
      data-testid="wikimedia-image-card"
      data-media-kind={item.kind}
      className="group flex flex-col overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] transition-colors hover:border-[var(--hibi-border-strong)]"
    >
      <button
        type="button"
        onClick={() => onSelect(item)}
        aria-label={t("ui_images.visualizar_imagem", { title: item.title })}
        className="flex h-full w-full cursor-pointer flex-col text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--hibi-accent)] focus-visible:ring-inset"
      >
        {/* Media Stage */}
        <div
          className={`relative aspect-[4/3] w-full overflow-hidden border-b border-[var(--hibi-border)]/70 ${
            item.isVectorOrTransparent
              ? "bg-zinc-100/95 p-3"
              : "bg-[var(--hibi-bg)]"
          }`}
        >
          {!loaded && !failed ? (
            <div
              aria-hidden="true"
              className="absolute inset-0 animate-pulse bg-[var(--hibi-elevated)]/65"
            />
          ) : null}

          {failed ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[var(--hibi-elevated)]/60 p-4 text-center text-[var(--hibi-text-muted)]">
              <ImageOff className="h-5 w-5 opacity-70" />
              <span className="line-clamp-2 text-[11px] leading-snug">{item.title}</span>
            </div>
          ) : (
            <img
              src={src}
              alt={item.title}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onLoad={() => setLoaded(true)}
              onError={handleImageError}
              className={`h-full w-full transition-transform duration-200 will-change-transform group-hover:scale-[1.03] ${
                item.isVectorOrTransparent ? "object-contain" : "object-cover"
              } ${loaded ? "opacity-100" : "opacity-0"}`}
            />
          )}
        </div>

        {/* Clean Zero-Pill Editorial Caption */}
        <div className="flex flex-1 flex-col justify-between gap-1.5 px-3 py-2.5">
          <h3
            title={item.title}
            className="line-clamp-1 text-[13px] font-medium leading-snug text-[var(--hibi-text)]"
          >
            {item.title}
          </h3>

          <div className="space-y-0.5 text-[11px] leading-snug text-[var(--hibi-text-muted)]">
            <div className="flex items-center gap-1.5 truncate">
              <span className="truncate">{item.author}</span>
              <span aria-hidden="true" className="shrink-0">
                ·
              </span>
              <span className="shrink-0 font-medium text-[var(--hibi-text)]/85">
                {item.licenseShortName}
              </span>
            </div>

            <div className="flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums opacity-80">
              <span>{kindLabel}</span>
              {dimensionsLabel ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{dimensionsLabel}</span>
                </>
              ) : null}
            </div>
          </div>
        </div>
      </button>
    </article>
  );
}
