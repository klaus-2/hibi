import { useHibiStore } from "@/store/useHibiStore";
import { OcrWorkspace } from "@/components/ocr/OcrWorkspace";
import { useI18n } from "@/lib/i18n/useI18n";

export function OcrWorkspaceOverlay() {
  const { t } = useI18n();
  const open = useHibiStore((s) => s.ocrWorkspaceOpen);
  const session = useHibiStore((s) => s.ocrWorkspaceSession);
  const closeOcrWorkspace = useHibiStore((s) => s.closeOcrWorkspace);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("ui_misc.workspace_de_ocr_editavel")}
      data-testid="ocr-workspace-dialog"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/65 p-3 sm:p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeOcrWorkspace();
      }}
    >
      <div className="flex h-[min(860px,92vh)] w-[min(1320px,96vw)] flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)] shadow-[0_24px_64px_rgba(0,0,0,0.55)]">
        <OcrWorkspace
          mode="modal"
          initialSession={session}
          onClose={closeOcrWorkspace}
        />
      </div>
    </div>
  );
}
