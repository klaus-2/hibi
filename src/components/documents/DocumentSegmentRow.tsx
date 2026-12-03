import { memo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  RefreshCw,
  SkipForward,
} from "lucide-react";
import { calculateSubtitleCps } from "@/lib/documents/subtitleFormat";
import type { DocumentSegment } from "@/types/documents";
import { translateNow } from "@/lib/i18n/useI18n";

interface DocumentSegmentRowProps {
  segment: DocumentSegment;
  disabled: boolean;
  onEdit: (segmentId: string, nextValue: string) => void;
  onRetranslate: (segmentId: string) => void;
  onCopy: (text: string) => void;
}

export const DocumentSegmentRow = memo(function DocumentSegmentRow({
  segment,
  disabled,
  onEdit,
  onRetranslate,
  onCopy,
}: DocumentSegmentRowProps) {
  const [copied, setCopied] = useState(false);

  const cpsTranslated =
    segment.subtitleMeta && segment.translatedText.trim()
      ? calculateSubtitleCps(
          segment.translatedText,
          segment.subtitleMeta.startMs,
          segment.subtitleMeta.endMs
        )
      : null;

  const cpsWarning = cpsTranslated !== null && cpsTranslated > 22;

  const handleCopy = () => {
    const val = segment.translatedText.trim() || segment.sourceText;
    if (!val) return;
    onCopy(val);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div
      data-segment-id={segment.id}
      className="grid grid-cols-1 border-b border-[var(--hibi-border)]/70 transition-colors hover:bg-[var(--hibi-elevated)]/35 md:grid-cols-2 md:divide-x md:divide-[var(--hibi-border)]/70"
    >
      {/* Source Column */}
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--hibi-text-muted)]">
          <span className="font-mono tabular-nums">
            #{segment.index + 1} · {segment.contextLabel}
          </span>
          {segment.subtitleMeta ? (
            <span className="font-mono tabular-nums opacity-80">
              {segment.subtitleMeta.cpsSource} CPS
            </span>
          ) : null}
        </div>
        <p
          className={`whitespace-pre-wrap break-words text-[13px] leading-[1.58] text-[var(--hibi-text)] ${
            segment.kind === "heading" ? "font-semibold" : "font-normal"
          }`}
        >
          {segment.sourceText}
        </p>
      </div>

      {/* Translation Column */}
      <div className="flex flex-col gap-1.5 bg-[var(--hibi-input-bg)]/30 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5">
            {segment.status === "translating" ? (
              <span className="inline-flex items-center gap-1 text-[var(--hibi-accent-text)]">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>{translateNow("translate.translating")}</span>
              </span>
            ) : segment.status === "done" ? (
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <CheckCircle2 className="h-3 w-3" />
                <span>{segment.edited ? translateNow("common.edited") : translateNow("ui_documents.traduzido")}</span>
              </span>
            ) : segment.status === "skipped" ? (
              <span className="inline-flex items-center gap-1 text-[var(--hibi-text-muted)]">
                <SkipForward className="h-3 w-3" />
                <span>{translateNow("ui_documents.mantido")}{segment.skipReason ?? translateNow("ui_documents.skipped_fallback")})</span>
              </span>
            ) : segment.status === "error" ? (
              <span className="inline-flex items-center gap-1 text-rose-400">
                <AlertTriangle className="h-3 w-3" />
                <span>{translateNow("ui_documents.erro_na_traducao")}</span>
              </span>
            ) : (
              <span className="text-[var(--hibi-text-muted)]">{translateNow("ui_documents.aguardando_traducao")}</span>
            )}

            {cpsTranslated !== null ? (
              <span
                title={
                  cpsWarning
                    ? translateNow("ui_documents.velocidade_de_leitura_acima_de_22_caracter")
                    : translateNow("ui_documents.caracteres_por_segundo_leitura_confortavel")
                }
                className={`font-mono tabular-nums ${
                  cpsWarning ? "font-medium text-amber-400" : "text-[var(--hibi-text-muted)]"
                }`}
              >
                · {cpsTranslated} CPS{cpsWarning ? translateNow("ui_documents.rapida") : ""}
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={disabled || segment.status === "translating"}
              onClick={() => onRetranslate(segment.id)}
              title={translateNow("ui_documents.re_traduzir_este_segmento")}
              aria-label={translateNow("ui_documents.re_traduzir_segmento", { v1: segment.index + 1 })}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3 w-3 ${segment.status === "translating" ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              disabled={!segment.translatedText.trim()}
              onClick={handleCopy}
              title={translateNow("ui_documents.copiar_traducao_do_segmento")}
              aria-label={translateNow("ui_documents.copiar_traducao_do_segmento_2", { v1: segment.index + 1 })}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {copied ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
          </div>
        </div>

        {segment.status === "error" && segment.error ? (
          <p className="text-[11px] text-rose-400">{segment.error}</p>
        ) : null}

        <textarea
          value={segment.translatedText}
          onChange={(e) => onEdit(segment.id, e.target.value)}
          disabled={segment.status === "translating"}
          rows={Math.min(8, Math.max(2, segment.sourceText.split("\n").length + (segment.sourceText.length > 90 ? 1 : 0)))}
          placeholder={
            segment.status === "translating"
              ? translateNow("ui_documents.traduzindo_segmento")
              : translateNow("ui_documents.a_traducao_aparecera_aqui_voce_tambem_pode")
          }
          aria-label={translateNow("ui_documents.traducao_do_segmento", { v1: segment.index + 1 })}
          className={`hibi-scroll w-full resize-y rounded-lg border border-transparent bg-transparent px-2 py-1 text-[13px] leading-[1.58] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/50 outline-none transition-colors focus:border-[var(--hibi-accent-pill-border)] focus:bg-[var(--hibi-surface)] ${
            segment.kind === "heading" ? "font-semibold" : "font-normal"
          }`}
        />
      </div>
    </div>
  );
});
