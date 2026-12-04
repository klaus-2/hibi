import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { Direction } from "radix-ui";
import "@/index.css";
import { HibiStoreRuntime } from "@/store/HibiStoreRuntime";
import { useHibiStore } from "@/store/useHibiStore";
import { HibiTooltipProvider } from "@/components/ui/Tooltip";
import { getWindowLabel, invoke } from "@/lib/tauri";
import { applyHibiThemeToDocument, readInitialHibiTheme } from "@/theme/hibiTheme";
import { MainWindow } from "@/windows/MainWindow";
import { TrayFlyoutWindow } from "@/windows/TrayFlyoutWindow";
import { PopupWindow } from "@/windows/PopupWindow";
import { PopupIconsWindow } from "@/windows/PopupIconsWindow";
import { ScreenCaptureWindow } from "@/windows/ScreenCaptureWindow";
import { OcrWorkspaceWindow } from "@/windows/OcrWorkspaceWindow";
import { StandaloneDialogWindow } from "@/windows/StandaloneDialogWindows";

// Synchronously apply active theme (from Rust initialization_script or localStorage cache)
// BEFORE React renders frame 0 so secondary windows (popup, popup-icons, tray-flyout) never flash.
if (typeof document !== "undefined") {
  document.documentElement.dataset.window = getWindowLabel();
  applyHibiThemeToDocument(readInitialHibiTheme());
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
  else if (label === "ocr-workspace") content = <OcrWorkspaceWindow />;
  else content = <StandaloneDialogWindow kind={label} query={query} />;

  return (
    <Direction.DirectionProvider dir={dir}>
      <HibiTooltipProvider>{content}</HibiTooltipProvider>
    </Direction.DirectionProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <HibiStoreRuntime>
      <HibiRoot />
    </HibiStoreRuntime>
  </React.StrictMode>
);
