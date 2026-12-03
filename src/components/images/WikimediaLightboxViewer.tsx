import { useEffect, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  ImageOff,
  Languages,
  Link2,
  Maximize2,
  Scale,
  SunMoon,
  User,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { WikimediaImageItem } from "@/lib/wikimedia/wikimediaTypes";
import { formatFileSize } from "@/lib/wikimedia/wikimediaCommons";
import { invoke, openExternalUrl } from "@/lib/tauri";
import { useHibiStore } from "@/store/useHibiStore";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

type ZoomMode = "fit" | "custom";

export function WikimediaLightboxViewer({
  items,
  activeIndex,
  onSelectIndex,
  onClose,
}: {
  items: WikimediaImageItem[];
  activeIndex: number | null;
  onSelectIndex: (index: number) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const showToast = useHibiStore((s) => s.showToast);
  const sendTextToMainTranslator = useHibiStore((s) => s.sendTextToMainTranslator);

  const item =
    activeIndex !== null && activeIndex >= 0 && activeIndex < items.length
      ? items[activeIndex]
      : null;

  const [zoomMode, setZoomMode] = useState<ZoomMode>("fit");
  const [zoomScale, setZoomScale] = useState(1);
  const [lightBackdrop, setLightBackdrop] = useState(false);
  const [copiedAttr, setCopiedAttr] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [imgSrc, setImgSrc] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);

  useEffect(() => {
    if (!item) return;
    setZoomMode("fit");
    setZoomScale(1);
    setLightBackdrop(item.isVectorOrTransparent);
    setCopiedAttr(false);
    setCopiedUrl(false);
    setImgSrc(item.viewerUrl);
    setImgFailed(false);
    setImgLoaded(false);
  }, [item]);

  useEffect(() => {
    if (activeIndex === null || !item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const isRtlDoc =
        typeof document !== "undefined" && document.documentElement.dir === "rtl";
      const prevKey = isRtlDoc ? "ArrowRight" : "ArrowLeft";
      const nextKey = isRtlDoc ? "ArrowLeft" : "ArrowRight";
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === prevKey && activeIndex > 0) {
        e.preventDefault();
        onSelectIndex(activeIndex - 1);
      } else if (e.key === nextKey && activeIndex < items.length - 1) {
        e.preventDefault();
        onSelectIndex(activeIndex + 1);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setZoomMode("custom");
        setZoomScale((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100));
      } else if (e.key === "-") {
        e.preventDefault();
        setZoomMode("custom");
        setZoomScale((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100));
      } else if (e.key === "0") {
        e.preventDefault();
        setZoomMode("fit");
        setZoomScale(1);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeIndex, item, items.length, onClose, onSelectIndex]);

  if (activeIndex === null || !item) return null;

  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex < items.length - 1;

  const handleCopyText = async (text: string, kind: "attribution" | "url") => {
    try {
      await invoke("set_clipboard", { text });
    } catch {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Ignore clipboard denial in headless contexts
      }
    }
    if (kind === "attribution") {
      setCopiedAttr(true);
      showToast(t("ui_images.atribuicao_copiada"), item.licenseShortName, "success");
      window.setTimeout(() => setCopiedAttr(false), 1800);
    } else {
      setCopiedUrl(true);
      showToast(t("ui_images.url_da_imagem_copiada"), item.title, "success");
      window.setTimeout(() => setCopiedUrl(false), 1800);
    }
  };

  const resolvedImgSrc = imgSrc || item.viewerUrl;

  const handleImageError = () => {
    if (resolvedImgSrc !== item.thumbUrl) {
      setImgSrc(item.thumbUrl);
      return;
    }
    if (resolvedImgSrc !== item.imageUrl) {
      setImgSrc(item.imageUrl);
      return;
    }
    setImgFailed(true);
  };

  const mimeShort = item.mime.replace(/^image\//i, "").replace("+xml", "").toUpperCase();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("ui_images.visualizador_de_imagem", { title: item.title })}
      data-testid="wikimedia-lightbox"
      className="fixed inset-0 z-[9400] flex flex-col bg-black/85 backdrop-blur-sm"
    >
      {/* Top Lightbox Toolbar */}
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-white/10 bg-[#0d0d12]/95 px-4 py-2.5 text-zinc-100">
        <div className="flex min-w-0 items-center gap-3">
          <span className="shrink-0 font-mono text-xs tabular-nums text-zinc-400">
            {activeIndex + 1} / {items.length}
          </span>
          <span aria-hidden="true" className="text-zinc-600">
            ·
          </span>
          <h2
            data-testid="lightbox-title"
            className="truncate text-sm font-semibold text-zinc-100"
          >
            {item.title}
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setZoomMode("custom");
              setZoomScale((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100));
            }}
            aria-label={t("ui_images.reduzir_zoom")}
            title={t("ui_images.reduzir_zoom_2")}
            className="cursor-pointer rounded-lg p-1.5 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="min-w-[48px] text-center font-mono text-xs tabular-nums text-zinc-300">
            {zoomMode === "fit" ? t("ui_images.ajust") : `${Math.round(zoomScale * 100)}%`}
          </span>
          <button
            type="button"
            onClick={() => {
              setZoomMode("custom");
              setZoomScale((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100));
            }}
            aria-label={t("ocr_ws.canvas_zoom_in")}
            title={t("ui_images.aumentar_zoom")}
            className="cursor-pointer rounded-lg p-1.5 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoomMode("fit");
              setZoomScale(1);
            }}
            aria-label={t("ui_images.ajustar_a_tela")}
            title={t("ui_images.ajustar_a_tela_0")}
            className="cursor-pointer rounded-lg px-2 py-1 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap"
          >
            <Maximize2 className="inline h-3.5 w-3.5 me-1" />
            <span>{t("ocr_ws.canvas_fit")}</span>
          </button>

          <span aria-hidden="true" className="mx-1 h-4 w-px bg-white/15" />

          <button
            type="button"
            onClick={() => setLightBackdrop((v) => !v)}
            aria-label={t("ui_images.alternar_fundo_claro_ou_escuro_da_imagem")}
            title={t("ui_images.alternar_fundo_claro_escuro_util_para_diag")}
            className={`cursor-pointer rounded-lg px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
              lightBackdrop
                ? "bg-white/15 text-white"
                : "text-zinc-300 hover:bg-white/10 hover:text-white"
            }`}
          >
            <SunMoon className="inline h-3.5 w-3.5 me-1" />
            <span>{lightBackdrop ? t("ui_images.fundo_claro") : t("ui_images.fundo_escuro")}</span>
          </button>

          <span aria-hidden="true" className="mx-1 h-4 w-px bg-white/15" />

          <button
            type="button"
            data-testid="lightbox-close-btn"
            onClick={onClose}
            aria-label={t("ui_images.fechar_visualizador")}
            title={t("ui_images.fechar_esc")}
            className="cursor-pointer rounded-lg bg-white/10 p-1.5 text-zinc-100 transition-colors hover:bg-white/20"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Split Body: High-Res Media Stage + Metadata / License / Attribution Inspector */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[1fr_360px]">
        {/* Left Media Stage */}
        <div
          className={`relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-6 ${
            lightBackdrop ? "bg-zinc-100" : "bg-[#09090d]"
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          {hasPrev ? (
            <button
              type="button"
              data-testid="lightbox-prev-btn"
              onClick={() => onSelectIndex(activeIndex - 1)}
              aria-label={t("ui_images.imagem_anterior")}
              title={t("ui_images.anterior")}
              className="fixed start-4 top-1/2 z-20 -translate-y-1/2 cursor-pointer rounded-full border border-white/15 bg-black/70 p-2.5 text-white transition-colors hover:bg-black/90"
            >
              <ChevronLeft className="h-5 w-5 rtl:scale-x-[-1]" />
            </button>
          ) : null}

          {hasNext ? (
            <button
              type="button"
              data-testid="lightbox-next-btn"
              onClick={() => onSelectIndex(activeIndex + 1)}
              aria-label={t("ui_images.proxima_imagem")}
              title={t("ui_images.proxima")}
              className="fixed end-4 top-1/2 z-20 -translate-y-1/2 cursor-pointer rounded-full border border-white/15 bg-black/70 p-2.5 text-white transition-colors hover:bg-black/90 lg:end-[376px]"
            >
              <ChevronRight className="h-5 w-5 rtl:scale-x-[-1]" />
            </button>
          ) : null}

          {imgFailed ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-white/15 bg-black/40 p-8 text-center text-zinc-300">
              <ImageOff className="h-7 w-7 opacity-75" />
              <p className="text-sm font-medium">{t("ui_images.nao_foi_possivel_carregar_a_previa_em_alta")}</p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void openExternalUrl(item.commonsUrl)}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>{t("ui_images.abrir_no_wikimedia_commons")}</span>
              </Button>
            </div>
          ) : (
            <img
              key={resolvedImgSrc}
              src={resolvedImgSrc}
              alt={item.title}
              referrerPolicy="no-referrer"
              onLoad={() => setImgLoaded(true)}
              onError={handleImageError}
              style={
                zoomMode === "custom"
                  ? {
                      transform: `scale(${zoomScale})`,
                      transformOrigin: "center center",
                    }
                  : undefined
              }
              className={`rounded-md shadow-2xl transition-opacity duration-200 ${
                zoomMode === "fit"
                  ? "max-h-full max-w-full object-contain"
                  : "max-h-[80vh] max-w-[80vw] object-contain"
              } ${imgLoaded ? "opacity-100" : "opacity-60"}`}
            />
          )}
        </div>

        {/* Right Attribution, License & Technical Inspector */}
        <aside className="hibi-scroll flex min-h-0 flex-col gap-4 overflow-y-auto border-t border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5 text-[var(--hibi-text)] lg:border-s lg:border-t-0">
          {/* Title & Kind Summary */}
          <div className="space-y-1.5">
            <h3 className="text-[15px] font-semibold leading-snug text-[var(--hibi-text)]">
              {item.title}
            </h3>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
              <span>{item.kind === "diagram" ? t("ui_images.diagrama") : t("ui_images.fotografia")}</span>
              <span aria-hidden="true">·</span>
              <span>{mimeShort}</span>
              {item.width > 0 && item.height > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {item.width} × {item.height} px
                  </span>
                </>
              ) : null}
              {item.sizeBytes > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{formatFileSize(item.sizeBytes)}</span>
                </>
              ) : null}
            </div>
          </div>

          {item.description ? (
            <p className="border-t border-[var(--hibi-border)] pt-3 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
              {item.description}
            </p>
          ) : null}

          {/* Attribution Block */}
          <section className="space-y-2 border-t border-[var(--hibi-border)] pt-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--hibi-text)]">
              <User className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
              <span>{t("ui_images.autor_atribuicao")}</span>
            </div>

            <div data-testid="lightbox-author" className="text-xs text-[var(--hibi-text)]">
              {item.authorUrl ? (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(item.authorUrl ?? item.commonsUrl)}
                  className="inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--hibi-accent-text)] hover:underline"
                >
                  <span>{item.author}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </button>
              ) : (
                <span className="font-medium">{item.author}</span>
              )}
            </div>

            <div
              data-testid="lightbox-attribution-text"
              className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--hibi-text-muted)] break-words"
            >
              {item.attributionText}
            </div>

            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="primary"
                data-testid="lightbox-copy-attribution"
                onClick={() => void handleCopyText(item.attributionText, "attribution")}
              >
                {copiedAttr ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedAttr ? t("ui_images.atribuicao_copiada_2") : t("ui_images.copiar_atribuicao")}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void handleCopyText(item.imageUrl, "url")}
              >
                {copiedUrl ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Link2 className="h-3.5 w-3.5" />
                )}
                <span>{copiedUrl ? t("ui_images.url_copiada") : t("ui_images.copiar_url")}</span>
              </Button>
            </div>
          </section>

          {/* License Section */}
          <section className="space-y-1.5 border-t border-[var(--hibi-border)] pt-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--hibi-text)]">
              <Scale className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
              <span>{t("ui_images.licenca")}</span>
            </div>

            <div data-testid="lightbox-license" className="text-xs font-medium text-[var(--hibi-text)]">
              {item.licenseShortName}
            </div>
            <p className="text-[11px] text-[var(--hibi-text-muted)]">
              {item.attributionRequired
                ? t("ui_images.atribuicao_recomendada_obrigatoria_conform")
                : t("ui_images.dominio_publico_ou_licenca_livre_sem_atrib")}
            </p>
            {item.licenseUrl ? (
              <button
                type="button"
                onClick={() => void openExternalUrl(item.licenseUrl ?? item.commonsUrl)}
                className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--hibi-accent-text)] hover:underline"
              >
                <span>{t("ui_images.ver_termos_oficiais_da_licenca")}</span>
                <ExternalLink className="h-3 w-3" />
              </button>
            ) : null}
          </section>

          {/* Technical Details */}
          <section className="space-y-1.5 border-t border-[var(--hibi-border)] pt-3.5 text-[11px]">
            <div className="text-xs font-semibold text-[var(--hibi-text)]">{t("ui_images.detalhes_do_arquivo")}</div>
            <dl className="grid grid-cols-[100px_1fr] gap-y-1 text-[var(--hibi-text-muted)]">
              <dt>{t("ui_images.arquivo")}</dt>
              <dd className="truncate font-mono text-[var(--hibi-text)]" title={item.pageTitle}>
                {item.pageTitle.replace(/^File:/i, "")}
              </dd>
              <dt>{t("ui_images.formato")}</dt>
              <dd className="font-mono text-[var(--hibi-text)]">{item.mime}</dd>
              {item.dateOriginal ? (
                <>
                  <dt>{t("ui_images.data")}</dt>
                  <dd className="font-mono tabular-nums text-[var(--hibi-text)]">
                    {item.dateOriginal}
                  </dd>
                </>
              ) : null}
              {item.categories.length > 0 ? (
                <>
                  <dt>{t("ui_images.categorias")}</dt>
                  <dd className="leading-snug text-[var(--hibi-text)]">
                    {item.categories.slice(0, 4).join(" · ")}
                  </dd>
                </>
              ) : null}
            </dl>
          </section>

          {/* Cross-App Actions */}
          <div className="mt-auto flex flex-col gap-2 border-t border-[var(--hibi-border)] pt-3.5">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="lightbox-translate-btn"
              onClick={() => {
                onClose();
                sendTextToMainTranslator({
                  text: item.description ? `${item.title}\n\n${item.description}` : item.title,
                });
              }}
              className="w-full justify-center"
            >
              <Languages className="h-3.5 w-3.5" />
              <span>{t("ui_images.traduzir_titulo_e_descricao_no_hibi")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void openExternalUrl(item.commonsUrl)}
              className="w-full justify-center"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>{t("ui_images.abrir_pagina_no_wikimedia_commons")}</span>
            </Button>
          </div>
        </aside>
      </div>
    </div>
  );
}
