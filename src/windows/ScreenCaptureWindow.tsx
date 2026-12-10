import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Image as ImageIcon, Languages, Save, ScanEye, ScanText, X } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { emit, invoke, isTauriRuntime, listen, saveFilePathDialog, windowControls } from "@/lib/tauri";
import {
  createObjectUrlController,
  normalizeBinaryImageBytes,
  normalizeCapturedScreenMeta,
  type CapturedScreenMeta,
  type ObjectUrlController,
} from "@/lib/runtime/windowPerformance";
import { useI18n } from "@/lib/i18n/useI18n";
import type { VirtualScreenCapture } from "@/types/hibi";

interface SelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const HANDLES: { dir: string; left: string; top: string; cursor: string }[] = [
  { dir: "nw", left: "-4px", top: "-4px", cursor: "nwse-resize" },
  { dir: "n", left: "calc(50% - 3px)", top: "-4px", cursor: "ns-resize" },
  { dir: "ne", left: "calc(100% - 3px)", top: "-4px", cursor: "nesw-resize" },
  { dir: "e", left: "calc(100% - 3px)", top: "calc(50% - 3px)", cursor: "ew-resize" },
  { dir: "se", left: "calc(100% - 3px)", top: "calc(100% - 3px)", cursor: "nwse-resize" },
  { dir: "s", left: "calc(50% - 3px)", top: "calc(100% - 3px)", cursor: "ns-resize" },
  { dir: "sw", left: "-4px", top: "calc(100% - 3px)", cursor: "nesw-resize" },
  { dir: "w", left: "-4px", top: "calc(50% - 3px)", cursor: "ew-resize" },
];

export function ScreenCaptureWindow() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const saveOptions = useHibiStore((s) => s.saveOptions);

  const [cap, setCap] = useState<VirtualScreenCapture>({
    data_url: "",
    x: 0,
    y: 0,
    width: window.innerWidth || 1920,
    height: window.innerHeight || 1080,
  });
  const [sel, setSel] = useState<SelRect | null>(null);
  const [dragMode, setDragMode] = useState<"none" | "draw" | "move" | "resize">("none");
  const [busy, setBusy] = useState(false);
  const [ocrLangId, setOcrLangId] = useState<number>(options?.Ocr?.OcrLanguage ?? 17);
  const [captureMode, setCaptureMode] = useState<"standard" | "continuous">(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("mode") === "continuous" ? "continuous" : "standard";
  });

  const dragDirRef = useRef("");
  const dragStartRef = useRef({ x: 0, y: 0 });
  const origSelRef = useRef<SelRect | null>(null);
  const shownRef = useRef(false);
  const loadSeqRef = useRef(0);
  const objectUrlCtrlRef = useRef<ObjectUrlController | null>(null);
  if (!objectUrlCtrlRef.current) {
    objectUrlCtrlRef.current = createObjectUrlController();
  }

  useEffect(() => {
    if (typeof options?.Ocr?.OcrLanguage === "number") {
      setOcrLangId(options.Ocr.OcrLanguage);
    }
  }, [options?.Ocr?.OcrLanguage]);

  const ocrEntries = useMemo(() => {
    const map = boot?.ocr_languages ?? { "17": "eng" };
    return Object.keys(map)
      .map((k) => {
        const id = Number(k);
        const lang = boot?.languages.find((l) => l.id === id);
        return { id, code: map[k], name: lang?.name || map[k] || k };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [boot?.languages, boot?.ocr_languages]);

  const reveal = useCallback(() => {
    if (shownRef.current) return;
    shownRef.current = true;
    void invoke("reveal_window", { label: "screen-capture" }).catch(() => {});
    void windowControls.showSelf();
  }, []);

  const resetForStandby = useCallback(() => {
    shownRef.current = false;
    setSel(null);
    setDragMode("none");
    setBusy(false);
    objectUrlCtrlRef.current?.clear();
    setCap((prev) => (prev.data_url ? { ...prev, data_url: "" } : prev));
  }, []);

  // Zero-base64 binary frame loader with seamless legacy fallback
  const loadCapturedFrame = useCallback(
    async (pushedMeta?: CapturedScreenMeta | null) => {
      const mySeq = ++loadSeqRef.current;
      shownRef.current = false;
      setSel(null);
      setDragMode("none");
      setBusy(false);

      const safetyTimer = window.setTimeout(() => {
        if (loadSeqRef.current === mySeq) reveal();
      }, 160);

      try {
        let meta = pushedMeta ?? null;
        if (!meta && isTauriRuntime()) {
          const rawMeta = await invoke<unknown>("get_captured_screen_meta").catch(() => null);
          meta = normalizeCapturedScreenMeta(rawMeta);
        }
        if (meta?.mode === "continuous" || meta?.mode === "standard") {
          setCaptureMode(meta.mode);
        }

        if (meta && isTauriRuntime()) {
          const rawBytes = await invoke<unknown>("get_captured_screen_bytes").catch(() => null);
          const bytes = normalizeBinaryImageBytes(rawBytes);
          if (bytes && loadSeqRef.current === mySeq && objectUrlCtrlRef.current) {
            const blobUrl = objectUrlCtrlRef.current.replaceFromBytes(bytes, meta.mime);
            setCap({
              data_url: blobUrl,
              x: meta.x,
              y: meta.y,
              width: meta.width,
              height: meta.height,
            });
            window.clearTimeout(safetyTimer);
            return;
          }
        }

        const fetched = await invoke<VirtualScreenCapture | null>("get_captured_screen").catch(
          () => null
        );
        if (loadSeqRef.current !== mySeq) return;
        if (fetched) {
          objectUrlCtrlRef.current?.clear();
          setCap(fetched);
          if (!fetched.data_url) reveal();
        } else {
          reveal();
        }
      } catch {
        if (loadSeqRef.current === mySeq) reveal();
      } finally {
        window.clearTimeout(safetyTimer);
      }
    },
    [reveal]
  );

  // Initial mount: if pre-warmed silently in the background (?prewarm=1), remain hidden in standby
  // until Rust emits `hibi://screen-capture-ready`. Otherwise fetch immediately.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isPrewarm = params.get("prewarm") === "1";
    if (!isPrewarm) {
      void loadCapturedFrame(null);
    }

    let unsubReady: (() => void) | null = null;
    let unsubHidden: (() => void) | null = null;

    void listen<unknown>("hibi://screen-capture-ready", (payload) => {
      const meta = normalizeCapturedScreenMeta(payload);
      void loadCapturedFrame(meta);
    }).then((fn) => {
      unsubReady = fn;
    });

    void listen<string>("hibi://window-hidden", (hiddenLabel) => {
      if (!hiddenLabel || hiddenLabel === "screen-capture") {
        resetForStandby();
      }
    }).then((fn) => {
      unsubHidden = fn;
    });

    const urlCtrl = objectUrlCtrlRef.current;
    return () => {
      unsubReady?.();
      unsubHidden?.();
      urlCtrl?.clear();
    };
  }, [loadCapturedFrame, resetForStandby]);

  const toPhysical = useCallback(
    (r: SelRect) => {
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      const sx = (cap.width || vw) / vw;
      const sy = (cap.height || vh) / vh;
      return {
        x: Math.round(r.x * sx),
        y: Math.round(r.y * sy),
        width: Math.max(1, Math.round(r.w * sx)),
        height: Math.max(1, Math.round(r.h * sy)),
      };
    },
    [cap.height, cap.width]
  );

  const clampSel = (r: SelRect): SelRect => {
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const x = Math.max(0, Math.min(vw - 1, Math.round(r.x)));
    const y = Math.max(0, Math.min(vh - 1, Math.round(r.y)));
    const w = Math.max(1, Math.min(vw - x, Math.round(r.w)));
    const h = Math.max(1, Math.min(vh - y, Math.round(r.h)));
    return { x, y, w, h };
  };

  const doOpenWorkspace = useCallback(async () => {
    if (!sel || busy) return;
    setBusy(true);
    const pr = toPhysical(sel);
    try {
      await invoke("screen_capture_open_workspace", { ...pr, ocrLangId });
    } catch (err: unknown) {
      await emit("hibi://ocr-result", { text: "", error: String(err) }).catch(() => {});
      await windowControls.closeSelf("screen-capture", false).catch(() => {});
    } finally {
      setBusy(false);
    }
  }, [busy, ocrLangId, sel, toPhysical]);

  const doTranslate = useCallback(async () => {
    if (!sel || busy) return;
    setBusy(true);
    const pr = toPhysical(sel);
    try {
      await invoke("screen_capture_translate", { ...pr, ocrLangId });
    } catch (err: unknown) {
      await emit("hibi://ocr-result", { text: "", error: String(err) }).catch(() => {});
      await windowControls.closeSelf("screen-capture", false).catch(() => {});
    } finally {
      setBusy(false);
    }
  }, [busy, ocrLangId, sel, toPhysical]);

  const doPinContinuousRegion = useCallback(async () => {
    if (!sel || busy) return;
    setBusy(true);
    const pr = toPhysical(sel);
    try {
      await invoke("open_continuous_ocr_overlay", {
        x: cap.x + pr.x,
        y: cap.y + pr.y,
        width: pr.width,
        height: pr.height,
        ocrLangId,
      });
    } catch (err: unknown) {
      console.warn("[Hibi ScreenCapture] Failed to open continuous OCR overlay:", err);
      await emit("hibi://ocr-result", { text: "", error: String(err) }).catch(() => {});
    } finally {
      setBusy(false);
      await windowControls.closeSelf("screen-capture", false).catch(() => {});
    }
  }, [busy, cap.x, cap.y, ocrLangId, sel, toPhysical]);

  const doCopyText = useCallback(async () => {
    if (!sel || busy) return;
    setBusy(true);
    const pr = toPhysical(sel);
    try {
      const recognized = await invoke<string>("ocr_capture_region", { ...pr, ocrLangId });
      if (recognized) await invoke("set_clipboard", { text: recognized });
    } catch (err: unknown) {
      await emit("hibi://ocr-result", { text: "", error: String(err) }).catch(() => {});
    } finally {
      setBusy(false);
      await windowControls.closeSelf("screen-capture", false).catch(() => {});
    }
  }, [busy, ocrLangId, sel, toPhysical]);

  const doCopyImage = useCallback(async () => {
    if (!sel || busy) return;
    const pr = toPhysical(sel);
    await invoke("screen_capture_copy_image", pr).catch(() => {});
    await windowControls.closeSelf("screen-capture", false);
  }, [busy, sel, toPhysical]);

  const doSaveImage = useCallback(async () => {
    if (!sel || busy) return;
    const path = await saveFilePathDialog({
      title: t("ui_windows.salvar_captura"),
      defaultPath: options?.Ocr?.SaveImagePath || "hibi-capture.png",
      filters: [
        { name: "PNG (*.png)", extensions: ["png"] },
        { name: "JPEG (*.jpg;*.jpeg)", extensions: ["jpg", "jpeg"] },
        { name: "Bitmap (*.bmp)", extensions: ["bmp"] },
      ],
    }).catch(() => null);
    if (!path) return;
    const pr = toPhysical(sel);
    await invoke("screen_capture_save_image", { ...pr, path }).catch(() => {});
    await windowControls.closeSelf("screen-capture", false);
  }, [busy, options?.Ocr?.SaveImagePath, sel, t, toPhysical]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (dragMode === "none") return;
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      if (dragMode === "draw") {
        const cx = Math.max(0, Math.min(vw, e.clientX));
        const cy = Math.max(0, Math.min(vh, e.clientY));
        setSel({
          x: Math.min(dragStartRef.current.x, cx),
          y: Math.min(dragStartRef.current.y, cy),
          w: Math.max(1, Math.abs(cx - dragStartRef.current.x)),
          h: Math.max(1, Math.abs(cy - dragStartRef.current.y)),
        });
      } else if (dragMode === "move" && origSelRef.current) {
        const dx = e.clientX - dragStartRef.current.x;
        const dy = e.clientY - dragStartRef.current.y;
        setSel({
          x: Math.max(0, Math.min(vw - origSelRef.current.w, origSelRef.current.x + dx)),
          y: Math.max(0, Math.min(vh - origSelRef.current.h, origSelRef.current.y + dy)),
          w: origSelRef.current.w,
          h: origSelRef.current.h,
        });
      } else if (dragMode === "resize" && origSelRef.current) {
        let left = origSelRef.current.x;
        let top = origSelRef.current.y;
        let right = origSelRef.current.x + origSelRef.current.w;
        let bottom = origSelRef.current.y + origSelRef.current.h;
        const dx = e.clientX - dragStartRef.current.x;
        const dy = e.clientY - dragStartRef.current.y;
        if (dragDirRef.current.includes("w")) left += dx;
        if (dragDirRef.current.includes("e")) right += dx;
        if (dragDirRef.current.includes("n")) top += dy;
        if (dragDirRef.current.includes("s")) bottom += dy;
        setSel(
          clampSel({
            x: Math.min(left, right),
            y: Math.min(top, bottom),
            w: Math.max(1, Math.abs(right - left)),
            h: Math.max(1, Math.abs(bottom - top)),
          })
        );
      }
    };

    const onUp = (e: MouseEvent) => {
      if (dragMode === "none" || e.button !== 0) return;
      const prev = dragMode;
      setDragMode("none");
      setSel((cur) => {
        if (!cur || cur.w < 4 || cur.h < 4) return null;
        if (prev === "draw" && e.ctrlKey) {
          void doCopyImage();
        }
        return clampSel(cur);
      });
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [doCopyImage, dragMode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (e.key === "Escape") {
        e.preventDefault();
        void windowControls.closeSelf("screen-capture", false);
      } else if (e.key === "Enter" && sel) {
        e.preventDefault();
        if (captureMode === "continuous") {
          void doPinContinuousRegion();
        } else {
          void doOpenWorkspace();
        }
      } else if (e.key === "Delete" && sel) {
        e.preventDefault();
        setSel(null);
      } else if (e.ctrlKey && !e.shiftKey && k === "a") {
        e.preventDefault();
        setSel({ x: 0, y: 0, w: window.innerWidth || 1280, h: window.innerHeight || 720 });
      } else if (e.ctrlKey && !e.shiftKey && k === "c" && sel) {
        e.preventDefault();
        void doCopyImage();
      } else if (e.ctrlKey && e.shiftKey && k === "c" && sel) {
        e.preventDefault();
        void doCopyText();
      } else if (e.ctrlKey && !e.shiftKey && k === "s" && sel) {
        e.preventDefault();
        void doSaveImage();
      } else if (sel && ["arrowleft", "arrowright", "arrowup", "arrowdown"].includes(k)) {
        e.preventDefault();
        setSel((cur) => {
          if (!cur) return cur;
          const next = { ...cur };
          if (e.shiftKey) {
            if (k === "arrowleft") next.w = Math.max(4, next.w - 1);
            if (k === "arrowright") next.w += 1;
            if (k === "arrowup") next.h = Math.max(4, next.h - 1);
            if (k === "arrowdown") next.h += 1;
          } else {
            if (k === "arrowleft") next.x -= 1;
            if (k === "arrowright") next.x += 1;
            if (k === "arrowup") next.y -= 1;
            if (k === "arrowdown") next.y += 1;
          }
          return clampSel(next);
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [captureMode, doCopyImage, doCopyText, doOpenWorkspace, doPinContinuousRegion, doSaveImage, sel]);

  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const hasSel = Boolean(sel && sel.w >= 4 && sel.h >= 4);
  const pr = sel ? toPhysical(sel) : null;

  const tbLeft = sel ? Math.max(8, Math.min(vw - 360, sel.x + sel.w - 350)) : 8;
  const tbTop = sel
    ? sel.y + sel.h + 44 > vh
      ? Math.max(8, sel.y - 42)
      : sel.y + sel.h + 8
    : 8;

  return (
    <div
      onMouseDown={(e) => {
        if (e.button !== 0 || busy) return;
        const hEl = (e.target as HTMLElement).closest(".qt-sc-handle");
        if (hEl && sel) {
          setDragMode("resize");
          dragDirRef.current = hEl.getAttribute("data-dir") || "se";
          dragStartRef.current = { x: e.clientX, y: e.clientY };
          origSelRef.current = { ...sel };
        } else if (
          sel &&
          e.clientX >= sel.x &&
          e.clientX <= sel.x + sel.w &&
          e.clientY >= sel.y &&
          e.clientY <= sel.y + sel.h
        ) {
          setDragMode("move");
          dragStartRef.current = { x: e.clientX, y: e.clientY };
          origSelRef.current = { ...sel };
        } else {
          setDragMode("draw");
          dragStartRef.current = { x: e.clientX, y: e.clientY };
          setSel({ x: e.clientX, y: e.clientY, w: 1, h: 1 });
        }
      }}
      className={`qt-screen-capture fixed inset-0 overflow-hidden bg-black/90 select-none ${
        busy ? "cursor-wait" : "cursor-crosshair"
      }`}
    >
      {cap.data_url ? (
        <img
          src={cap.data_url}
          alt=""
          decoding="sync"
          onLoad={reveal}
          onError={reveal}
          className="qt-sc-img pointer-events-none fixed inset-0 h-full w-full select-none object-cover"
        />
      ) : null}

      {/* Top/Left/Right/Bottom masks creating bright selection window */}
      {!hasSel ? (
        <div className="qt-sc-mask pointer-events-none fixed inset-0 z-[2] bg-black/45" />
      ) : sel ? (
        <>
          <div
            className="qt-sc-mask pointer-events-none fixed z-[2] bg-black/45"
            style={{ left: 0, top: 0, width: vw, height: sel.y }}
          />
          <div
            className="qt-sc-mask pointer-events-none fixed z-[2] bg-black/45"
            style={{ left: 0, top: sel.y, width: sel.x, height: sel.h }}
          />
          <div
            className="qt-sc-mask pointer-events-none fixed z-[2] bg-black/45"
            style={{
              left: sel.x + sel.w,
              top: sel.y,
              width: Math.max(0, vw - sel.x - sel.w),
              height: sel.h,
            }}
          />
          <div
            className="qt-sc-mask pointer-events-none fixed z-[2] bg-black/45"
            style={{
              left: 0,
              top: sel.y + sel.h,
              width: vw,
              height: Math.max(0, vh - sel.y - sel.h),
            }}
          />
        </>
      ) : null}

      {/* Hint when no selection yet */}
      {!hasSel ? (
        <div
          data-testid="screen-capture-hint"
          className="hibi-glass-elevated pointer-events-none fixed left-1/2 top-6 z-20 -translate-x-1/2 px-4 py-2 text-xs font-medium text-[var(--hibi-text)] shadow-xl"
        >
          {captureMode === "continuous"
            ? t("continuous_ocr.overlay_select_hint")
            : t("windows.capture_hint")}
        </div>
      ) : null}

      {/* Selection cutout box + 8 handles */}
      {hasSel && sel ? (
        <div
          className="qt-screen-sel fixed z-[4] cursor-move border border-dashed border-white shadow-[0_0_0_1px_var(--hibi-accent),0_0_24px_rgba(0,0,0,0.6)]"
          style={{ left: sel.x, top: sel.y, width: sel.w, height: sel.h }}
        >
          {HANDLES.map((h) => (
            <div
              key={h.dir}
              data-dir={h.dir}
              className="qt-sc-handle absolute z-[6] h-[7px] w-[7px] border border-black bg-white"
              style={{ left: h.left, top: h.top, cursor: h.cursor }}
            />
          ))}
        </div>
      ) : null}

      {/* Physical dimension pill */}
      {hasSel && sel && pr ? (
        <div
          className="qt-sc-dims pointer-events-none fixed z-[7] rounded-md bg-black/80 px-2 py-0.5 font-mono text-[11px] text-white"
          style={{
            left: Math.min(vw - 100, sel.x + 2),
            top: sel.y >= 24 ? sel.y - 22 : sel.y + 4,
          }}
        >
          {pr.width} X {pr.height}
        </div>
      ) : null}

      {/* Floating glass OCR toolbar */}
      {hasSel && dragMode === "none" ? (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          style={{ left: tbLeft, top: tbTop }}
          className="qt-sc-toolbar hibi-glass-elevated fixed z-20 flex items-center gap-1 p-1 shadow-2xl"
        >
          <select
            aria-label={t("ocr_ws.language_aria")}
            value={ocrLangId}
            onChange={(e) => {
              const id = Number(e.target.value);
              setOcrLangId(id);
              if (options) {
                void saveOptions({
                  ...options,
                  Ocr: { ...options.Ocr, OcrLanguage: id },
                }).catch(() => {});
              }
            }}
            className="h-7 rounded-[calc(var(--hibi-radius-ctrl)-3px)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] outline-none"
          >
            {ocrEntries.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>

          {captureMode === "continuous" ? (
            <>
              <button
                type="button"
                data-testid="screen-capture-start-live-btn"
                onClick={() => void doPinContinuousRegion()}
                disabled={busy}
                title={t("continuous_ocr.pin_region_tooltip")}
                className="qt-sc-tbtn inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[calc(var(--hibi-radius-ctrl)-3px)] bg-[var(--hibi-accent)] px-2.5 text-xs font-medium text-[var(--hibi-accent-fg)] hover:brightness-110"
              >
                <ScanEye className="h-3.5 w-3.5" />
                <span>{t("continuous_ocr.start_live_btn")}</span>
              </button>

              <button
                type="button"
                onClick={() => void doOpenWorkspace()}
                disabled={busy}
                title={t("ui_windows.abrir_captura_no_workspace_ocr_editavel_en")}
                className="qt-sc-tbtn inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[calc(var(--hibi-radius-ctrl)-3px)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
              >
                <ScanText className="h-3.5 w-3.5" />
                <span>{t("ui_windows.workspace_ocr")}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void doOpenWorkspace()}
                disabled={busy}
                title={t("ui_windows.abrir_captura_no_workspace_ocr_editavel_en")}
                className="qt-sc-tbtn inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[calc(var(--hibi-radius-ctrl)-3px)] bg-[var(--hibi-accent)] px-2.5 text-xs font-medium text-[var(--hibi-accent-fg)] hover:brightness-110"
              >
                <ScanText className="h-3.5 w-3.5" />
                <span>{t("ui_windows.workspace_ocr")}</span>
              </button>

              <button
                type="button"
                onClick={() => void doTranslate()}
                disabled={busy}
                title={t("translate.translate_action")}
                className="qt-sc-tbtn inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[calc(var(--hibi-radius-ctrl)-3px)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
              >
                <Languages className="h-3.5 w-3.5" />
                <span>{t("translate.translate_action")}</span>
              </button>

              <button
                type="button"
                onClick={() => void doPinContinuousRegion()}
                disabled={busy}
                title={t("continuous_ocr.pin_region_tooltip")}
                className="qt-sc-tbtn inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[calc(var(--hibi-radius-ctrl)-3px)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
              >
                <ScanEye className="h-3.5 w-3.5" />
                <span>{t("continuous_ocr.pin_region_btn")}</span>
              </button>

              <button
                type="button"
                title={t("ui_windows.ctrl_shift_c", { v1: t("common.copy") })}
                onClick={() => void doCopyText()}
                disabled={busy}
                className="qt-sc-tbtn inline-flex h-7 items-center gap-1 rounded-[calc(var(--hibi-radius-ctrl)-3px)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                title={t("ui_windows.ctrl_c", { v1: t("common.copy") })}
                onClick={() => void doCopyImage()}
                className="qt-sc-tbtn inline-flex h-7 items-center gap-1 rounded-[calc(var(--hibi-radius-ctrl)-3px)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
              >
                <ImageIcon className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                title={t("ui_windows.ctrl_s", { v1: t("common.save") })}
                onClick={() => void doSaveImage()}
                className="qt-sc-tbtn inline-flex h-7 items-center gap-1 rounded-[calc(var(--hibi-radius-ctrl)-3px)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
              >
                <Save className="h-3.5 w-3.5" />
              </button>
            </>
          )}

          <button
            type="button"
            title={t("ui_windows.esc", { v1: t("common.close") })}
            onClick={() => void windowControls.closeSelf("screen-capture", false)}
            className="qt-sc-tbtn inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[calc(var(--hibi-radius-ctrl)-3px)] text-[var(--hibi-text-muted)] hover:bg-red-500/20 hover:text-red-300"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
