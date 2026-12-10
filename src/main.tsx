import React, { Suspense, lazy, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { Direction } from "radix-ui";
import "@/index.css";
import { HibiStoreRuntime } from "@/store/HibiStoreRuntime";
import { useHibiStore } from "@/store/useHibiStore";
import { HibiTooltipProvider } from "@/components/ui/Tooltip";
import { RootErrorBoundary } from "@/components/system/RootErrorBoundary";
import { getWindowLabel, invoke } from "@/lib/tauri";
import { applyHibiThemeToDocument, readInitialHibiTheme } from "@/theme/hibiTheme";

// Window-level code splitting: secondary windows (screen-capture, about, options, popup,
// tray-flyout, etc.) load only their own minimal chunk instead of the entire MainWindow bundle.
const MainWindow = lazy(() =>
  import("@/windows/MainWindow").then((m) => ({ default: m.MainWindow }))
);
const TrayFlyoutWindow = lazy(() =>
  import("@/windows/TrayFlyoutWindow").then((m) => ({ default: m.TrayFlyoutWindow }))
);
const PopupWindow = lazy(() =>
  import("@/windows/PopupWindow").then((m) => ({ default: m.PopupWindow }))
);
const PopupIconsWindow = lazy(() =>
  import("@/windows/PopupIconsWindow").then((m) => ({ default: m.PopupIconsWindow }))
);
const ScreenCaptureWindow = lazy(() =>
  import("@/windows/ScreenCaptureWindow").then((m) => ({ default: m.ScreenCaptureWindow }))
);
const ContinuousOcrOverlayWindow = lazy(() =>
  import("@/windows/ContinuousOcrOverlayWindow").then((m) => ({
    default: m.ContinuousOcrOverlayWindow,
  }))
);
const OcrWorkspaceWindow = lazy(() =>
  import("@/windows/OcrWorkspaceWindow").then((m) => ({ default: m.OcrWorkspaceWindow }))
);
const StandaloneDialogWindow = lazy(() =>
  import("@/windows/StandaloneDialogWindows").then((m) => ({
    default: m.StandaloneDialogWindow,
  }))
);

// Synchronously apply active theme (from Rust initialization_script or localStorage cache)
// BEFORE React renders frame 0 so secondary windows never flash.
if (typeof document !== "undefined") {
  document.documentElement.dataset.window = getWindowLabel();
  applyHibiThemeToDocument(readInitialHibiTheme());
}

function WindowBootFallback({ label }: { label: string }) {
  if (label === "screen-capture" || label === "continuous-ocr") {
    return <div className="fixed inset-0 bg-transparent" aria-hidden="true" />;
  }
  return (
    <div
      className="hibi-shell flex h-full w-full items-center justify-center bg-[var(--hibi-bg)]"
      aria-hidden="true"
    />
  );
}

function HibiRoot() {
  const label = getWindowLabel();
  const dir = useHibiStore((s) => s.resolvedUiDirection);
  const [query, setQuery] = useState(() => window.location.search || "");

  useEffect(() => {
    document.documentElement.dataset.window = label;
  }, [label]);

  useEffect(() => {
    if (window.location.search) return;
    void invoke<string | null>("get_window_query", { label })
      .then((q) => {
        if (q) setQuery(q);
      })
      .catch(() => {});
  }, [label]);

  let content: React.ReactNode;
  if (label === "main") content = <MainWindow />;
  else if (label === "tray-flyout") content = <TrayFlyoutWindow />;
  else if (label === "popup") content = <PopupWindow initialQuery={query} />;
  else if (label === "popup-icons") content = <PopupIconsWindow initialQuery={query} />;
  else if (label === "screen-capture") content = <ScreenCaptureWindow />;
  else if (label === "continuous-ocr") content = <ContinuousOcrOverlayWindow />;
  else if (label === "ocr-workspace") content = <OcrWorkspaceWindow />;
  else content = <StandaloneDialogWindow kind={label} query={query} />;

  return (
    <Direction.DirectionProvider dir={dir}>
      <HibiTooltipProvider>
        <RootErrorBoundary windowLabel={label}>
          <Suspense fallback={<WindowBootFallback label={label} />}>{content}</Suspense>
        </RootErrorBoundary>
      </HibiTooltipProvider>
    </Direction.DirectionProvider>
  );
}

const initialWindowLabel = getWindowLabel();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <RootErrorBoundary windowLabel={initialWindowLabel}>
      <HibiStoreRuntime>
        <HibiRoot />
      </HibiStoreRuntime>
    </RootErrorBoundary>
  </React.StrictMode>
);
