import { useEffect } from "react";
import { windowControls } from "@/lib/tauri";
import { Titlebar } from "@/components/ui/Titlebar";
import { OcrWorkspace } from "@/components/ocr/OcrWorkspace";
import { useI18n } from "@/lib/i18n/useI18n";

export function OcrWorkspaceWindow() {
  const { t } = useI18n();

  useEffect(() => {
    void windowControls.showSelf();
  }, []);

  return (
    <div className="hibi-shell flex h-full w-full flex-col overflow-hidden">
      <Titlebar
        windowLabel="ocr-workspace"
        title={t("ui_windows.hibi", { v1: t("nav.ocr_capture") })}
        sizable
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <OcrWorkspace
          mode="window"
          onClose={() => void windowControls.closeSelf("ocr-workspace", false)}
        />
      </div>
    </div>
  );
}
