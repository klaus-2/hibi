import { useMemo } from "react";
import { useHibiStore } from "@/store/useHibiStore";
import { PopupWindow } from "@/windows/PopupWindow";
import { useI18n } from "@/lib/i18n/useI18n";

/**
 * Interactive floating Pop-out Translator preview used when running inside
 * the web preview runtime (in Tauri desktop, `open_popup_at_cursor` launches
 * the native OS popup window instead).
 */
export function FloatingPopupPreview() {
  const { t } = useI18n();
  const floatingPopupText = useHibiStore((s) => s.floatingPopupText);
  const floatingPopupReverse = useHibiStore((s) => s.floatingPopupReverse);
  const closeFloatingPopup = useHibiStore((s) => s.closeFloatingPopup);

  const initialQuery = useMemo(() => {
    if (!floatingPopupText) return "";
    const params = new URLSearchParams();
    params.set("text", floatingPopupText);
    if (floatingPopupReverse) params.set("reverse", "1");
    return `?${params.toString()}`;
  }, [floatingPopupReverse, floatingPopupText]);

  if (!floatingPopupText) return null;

  return (
    <div
      role="dialog"
      aria-label={t("ui_misc.janela_popup_do_tradutor")}
      data-testid="floating-popup-preview"
      className="fixed bottom-6 right-6 z-[110] flex h-[288px] w-[min(476px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-bg)] shadow-[0_22px_54px_rgba(0,0,0,0.52)]"
    >
      <PopupWindow
        key={initialQuery}
        initialQuery={initialQuery}
        onRequestClose={closeFloatingPopup}
      />
    </div>
  );
}
