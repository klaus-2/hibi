import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Eye, EyeOff, Maximize2, Minus, Plus, Scan, X } from "lucide-react";
import {
  clampZoom,
  computeViewportFitZoom,
  computeZoomAroundPoint,
  stepZoom,
  type OcrGeometrySource,
  type OcrLineBox,
  type ZoomMode,
} from "@/lib/ocrWorkspace";
import { useI18n } from "@/lib/i18n/useI18n";

export interface OcrImageCanvasProps {
  imageDataUrl: string;
  imageWidth: number;
  imageHeight: number;
  lines: OcrLineBox[];
  geometrySource?: OcrGeometrySource;
  activeLineId: string | null;
  selectedLineIds: ReadonlySet<string>;
  loading: boolean;
  onSelectBox: (line: OcrLineBox, multiSelect: boolean) => void;
  onClearSelection: () => void;
}

export function OcrImageCanvas({
  imageDataUrl,
  imageWidth,
  imageHeight,
  lines,
  geometrySource = "real",
  activeLineId,
  selectedLineIds,
  loading,
  onSelectBox,
  onClearSelection,
}: OcrImageCanvasProps) {
  const { t } = useI18n();
  const isSynthetic = geometrySource === "synthetic";
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 640, height: 480 });
  const [zoomMode, setZoomMode] = useState<ZoomMode>("fit");
  const [customZoom, setCustomZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [showBoxes, setShowBoxes] = useState(true);
  const [hoveredLineId, setHoveredLineId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const dragOriginRef = useRef<{
    clientX: number;
    clientY: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);

  // Measure viewport reliably via ResizeObserver so Fit mode always adapts cleanly
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset to clean Fit whenever a new capture image loads
  useEffect(() => {
    setZoomMode("fit");
    setPan({ x: 0, y: 0 });
  }, [imageDataUrl]);

  const fitZoom = computeViewportFitZoom(
    viewportSize.width,
    viewportSize.height,
    imageWidth,
    imageHeight,
    24
  );

  const effectiveZoom =
    zoomMode === "fit" ? fitZoom : zoomMode === "actual" ? 1 : clampZoom(customZoom);

  const applyFit = useCallback(() => {
    setZoomMode("fit");
    setPan({ x: 0, y: 0 });
  }, []);

  const applyActual = useCallback(() => {
    setZoomMode("actual");
    setCustomZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const applyStepZoom = useCallback(
    (direction: "in" | "out") => {
      const next = stepZoom(effectiveZoom, direction);
      setZoomMode("custom");
      setCustomZoom(next);
      if (next <= fitZoom + 0.02) {
        setPan({ x: 0, y: 0 });
      }
    },
    [effectiveZoom, fitZoom]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const pointerOffsetX = e.clientX - (rect.left + rect.width / 2);
      const pointerOffsetY = e.clientY - (rect.top + rect.height / 2);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextZoom = clampZoom(effectiveZoom * factor);
      const nextPan = computeZoomAroundPoint(
        effectiveZoom,
        nextZoom,
        pan.x,
        pan.y,
        pointerOffsetX,
        pointerOffsetY
      );
      setZoomMode("custom");
      setCustomZoom(nextZoom);
      setPan({ x: nextPan.panX, y: nextPan.panY });
    },
    [effectiveZoom, pan.x, pan.y]
  );

  const handlePointerDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      // Do not hijack clicks on OCR bounding box buttons
      if ((e.target as HTMLElement).closest("[data-ocr-box-btn='1']")) return;
      dragOriginRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        panX: pan.x,
        panY: pan.y,
        moved: false,
      };
      setDragging(true);
    },
    [pan.x, pan.y]
  );

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      const origin = dragOriginRef.current;
      if (!origin) return;
      const dx = e.clientX - origin.clientX;
      const dy = e.clientY - origin.clientY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        origin.moved = true;
      }
      setPan({ x: origin.panX + dx, y: origin.panY + dy });
    };
    const onUp = () => {
      dragOriginRef.current = null;
      setDragging(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging]);

  // Auto-pan gently if the active line box (e.g. from moving caret in textarea) is off-screen
  useEffect(() => {
    if (!activeLineId || zoomMode === "fit") return;
    const active = lines.find((l) => l.id === activeLineId);
    if (!active) return;

    const scaledW = imageWidth * effectiveZoom;
    const scaledH = imageHeight * effectiveZoom;
    const boxCenterX = (active.bbox.x + active.bbox.w / 2 - 0.5) * scaledW + pan.x;
    const boxCenterY = (active.bbox.y + active.bbox.h / 2 - 0.5) * scaledH + pan.y;
    const marginX = viewportSize.width * 0.36;
    const marginY = viewportSize.height * 0.36;

    if (Math.abs(boxCenterX) > marginX || Math.abs(boxCenterY) > marginY) {
      setPan({
        x: Math.round(-(active.bbox.x + active.bbox.w / 2 - 0.5) * scaledW),
        y: Math.round(-(active.bbox.y + active.bbox.h / 2 - 0.5) * scaledH),
      });
    }
  }, [activeLineId]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomPercent = Math.round(effectiveZoom * 100);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Compact Viewer Toolbar: Fit / Actual / Zoom / Boxes */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-2">
        <div className="flex items-center gap-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5">
          <button
            type="button"
            data-testid="ocr-zoom-fit"
            aria-pressed={zoomMode === "fit"}
            onClick={applyFit}
            title={t("ocr_ws.canvas_fit_title")}
            className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
              zoomMode === "fit"
                ? "bg-[var(--hibi-accent)] text-[var(--hibi-accent-fg)]"
                : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <Maximize2 className="h-3 w-3" />
            <span>{t("ocr_ws.canvas_fit")}</span>
          </button>
          <button
            type="button"
            data-testid="ocr-zoom-actual"
            aria-pressed={zoomMode === "actual"}
            onClick={applyActual}
            title={t("ocr_ws.canvas_actual_title")}
            className={`inline-flex h-7 cursor-pointer items-center rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 text-[11px] font-medium whitespace-nowrap tabular-nums transition-colors ${
              zoomMode === "actual"
                ? "bg-[var(--hibi-accent)] text-[var(--hibi-accent-fg)]"
                : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            }`}
          >
            100%
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="ocr-zoom-out"
            aria-label={t("ocr_ws.canvas_zoom_out")}
            onClick={() => applyStepZoom("out")}
            disabled={effectiveZoom <= 0.26}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] transition-colors hover:text-[var(--hibi-text)] disabled:opacity-40"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span
            data-testid="ocr-zoom-readout"
            className="w-12 text-center font-mono text-[11px] font-medium tabular-nums text-[var(--hibi-text)]"
          >
            {zoomPercent}%
          </span>
          <button
            type="button"
            data-testid="ocr-zoom-in"
            aria-label={t("ocr_ws.canvas_zoom_in")}
            onClick={() => applyStepZoom("in")}
            disabled={effectiveZoom >= 3.98}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] transition-colors hover:text-[var(--hibi-text)] disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {selectedLineIds.size > 0 ? (
            <button
              type="button"
              data-testid="ocr-clear-selection"
              onClick={onClearSelection}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-text-muted)] transition-colors hover:text-[var(--hibi-text)]"
            >
              <X className="h-3 w-3" />
              <span className="tabular-nums">
                {t("ocr_ws.canvas_clear_sel", { count: selectedLineIds.size })}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            data-testid="ocr-toggle-boxes"
            aria-pressed={showBoxes}
            onClick={() => setShowBoxes((v) => !v)}
            title={
              showBoxes
                ? isSynthetic
                  ? t("ocr_ws.canvas_hide_synthetic")
                  : t("ocr_ws.canvas_hide_boxes")
                : isSynthetic
                  ? t("ocr_ws.canvas_show_synthetic")
                  : t("ocr_ws.canvas_show_boxes")
            }
            className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
              showBoxes
                ? isSynthetic
                  ? "border-amber-400/50 bg-amber-500/12 text-amber-300"
                  : "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            }`}
          >
            {showBoxes ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            <span>
              {isSynthetic ? t("ocr_ws.canvas_boxes_synthetic") : t("ocr_ws.canvas_boxes")}
            </span>
          </button>
        </div>
      </div>

      {isSynthetic && lines.length > 0 ? (
        <div
          data-testid="ocr-synthetic-banner"
          role="note"
          className="flex items-center justify-between gap-2 border-b border-amber-400/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="truncate">{t("ocr_ws.canvas_synthetic_banner")}</span>
          </span>
          {showBoxes ? (
            <button
              type="button"
              onClick={() => setShowBoxes(false)}
              className="shrink-0 cursor-pointer font-medium text-amber-300 hover:underline"
            >
              {t("ocr_ws.canvas_hide")}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Interactive Zoom/Pan Canvas Surface */}
      <div
        ref={viewportRef}
        data-testid="ocr-canvas-viewport"
        data-zoom-mode={zoomMode}
        data-zoom-percent={zoomPercent}
        data-geometry-source={geometrySource}
        onWheel={handleWheel}
        onMouseDown={handlePointerDown}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("[data-ocr-box-btn='1']")) return;
          if (zoomMode === "fit") applyActual();
          else applyFit();
        }}
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--hibi-bg)] select-none ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        {imageDataUrl ? (
          <div
            data-testid="ocr-canvas-stage"
            style={{
              width: `${imageWidth}px`,
              height: `${imageHeight}px`,
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${effectiveZoom})`,
              transformOrigin: "center center",
            }}
            className="relative shrink-0 overflow-hidden rounded-lg border border-[var(--hibi-border)] shadow-[0_12px_36px_rgba(0,0,0,0.35)] will-change-transform"
          >
            <img
              src={imageDataUrl}
              alt={t("ocr_ws.canvas_img_alt")}
              draggable={false}
              referrerPolicy="no-referrer"
              className="pointer-events-none block h-full w-full select-none"
            />

            {/* Synchronized Clickable OCR Bounding Boxes */}
            {showBoxes ? (
              <div className="absolute inset-0">
                {lines.map((line) => {
                  const isActive = activeLineId === line.id;
                  const isMultiSelected = selectedLineIds.has(line.id);
                  const isHovered = hoveredLineId === line.id;

                  return (
                    <button
                      key={line.id}
                      type="button"
                      data-ocr-box-btn="1"
                      data-testid="ocr-box"
                      data-line-id={line.id}
                      data-line-index={line.lineIndex}
                      data-geometry-source={geometrySource}
                      data-active={isActive ? "true" : "false"}
                      data-selected={isMultiSelected ? "true" : "false"}
                      aria-label={
                        isSynthetic
                          ? t("ocr_ws.canvas_box_synthetic_aria", {
                              index: line.lineIndex + 1,
                              text: line.text,
                            })
                          : t("ocr_ws.canvas_box_aria", {
                              index: line.lineIndex + 1,
                              text: line.text,
                            })
                      }
                      aria-pressed={isActive || isMultiSelected}
                      title={
                        isSynthetic
                          ? t("ocr_ws.canvas_box_synthetic_title", {
                              index: line.lineIndex + 1,
                              text: line.text,
                            })
                          : `${line.lineIndex + 1}. ${line.text}`
                      }
                      onMouseEnter={() => setHoveredLineId(line.id)}
                      onMouseLeave={() =>
                        setHoveredLineId((cur) => (cur === line.id ? null : cur))
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectBox(line, e.shiftKey || e.ctrlKey || e.metaKey);
                      }}
                      style={{
                        left: `${line.bbox.x * 100}%`,
                        top: `${line.bbox.y * 100}%`,
                        width: `${line.bbox.w * 100}%`,
                        height: `${line.bbox.h * 100}%`,
                      }}
                      className={`group absolute cursor-pointer rounded-[4px] transition-colors focus-visible:outline-none ${
                        isSynthetic
                          ? isActive
                            ? "z-20 border-2 border-dashed border-amber-400 bg-amber-400/18 shadow-[0_0_0_2px_rgba(251,191,36,0.22)]"
                            : isMultiSelected
                              ? "z-10 border-2 border-dashed border-amber-400 bg-amber-400/14"
                              : isHovered
                                ? "z-10 border border-dashed border-amber-400 bg-amber-400/10"
                                : "z-0 border border-dashed border-amber-400/60 bg-amber-400/5"
                          : isActive
                            ? "z-20 border-2 border-[var(--hibi-accent)] bg-[rgba(79,110,247,0.18)] shadow-[0_0_0_2px_rgba(79,110,247,0.28)]"
                            : isMultiSelected
                              ? "z-10 border-2 border-[var(--hibi-accent)] bg-[rgba(79,110,247,0.14)]"
                              : isHovered
                                ? "z-10 border border-[var(--hibi-accent)] bg-[rgba(79,110,247,0.10)]"
                                : "z-0 border border-[rgba(79,110,247,0.48)] bg-[rgba(79,110,247,0.03)]"
                      }`}
                    >
                      {isActive || isMultiSelected || isHovered ? (
                        <span
                          className={`pointer-events-none absolute -top-5 left-0 inline-flex h-4 min-w-[18px] items-center justify-center rounded px-1 font-mono text-[10px] font-semibold tabular-nums shadow-sm ${
                            isSynthetic
                              ? "bg-amber-500 text-slate-950"
                              : "bg-[var(--hibi-accent)] text-white"
                          }`}
                        >
                          {isSynthetic ? `~${line.lineIndex + 1}` : line.lineIndex + 1}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* Clean Processing Scrim when Re-running OCR */}
            {loading ? (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/35 backdrop-blur-[1px]">
                <div className="flex items-center gap-2 rounded-lg border border-[var(--hibi-border-strong)] bg-[var(--hibi-elevated)] px-3.5 py-2 text-xs font-medium text-[var(--hibi-text)] shadow-lg">
                  <Scan className="h-4 w-4 animate-pulse text-[var(--hibi-accent-text)]" />
                  <span>{t("ocr_ws.canvas_recognizing")}</span>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 px-6 text-center text-xs text-[var(--hibi-text-muted)]">
            <Scan className="h-8 w-8 text-[var(--hibi-text-muted)] opacity-50" />
            <p className="font-medium text-[var(--hibi-text)]">{t("ocr_ws.canvas_empty_title")}</p>
            <p>{t("ocr_ws.canvas_empty_hint")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
