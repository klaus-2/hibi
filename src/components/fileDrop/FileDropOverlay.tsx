import type { DragEvent } from "react";
import {
  BookMarked,
  FileText,
  FolderUp,
  Languages,
  Layers,
  Mic,
  Palette,
  Puzzle,
  ScanText,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { getTargetMeta } from "@/lib/fileDrop/fileDropClassifier";
import type { DragPreviewSummary, DropTargetActionId } from "@/lib/fileDrop/fileDropTypes";
import { useI18n } from "@/lib/i18n/useI18n";

export interface FileDropOverlayProps {
  visible: boolean;
  preview: DragPreviewSummary;
  hoveredTarget: DropTargetActionId | null;
  onHoverTargetChange: (target: DropTargetActionId | null) => void;
  onDropOnOverlay: (e: DragEvent<HTMLDivElement>, explicitTarget: DropTargetActionId | null) => void;
}

const TARGET_ICONS: Record<DropTargetActionId, typeof Upload> = {
  ocr: ScanText,
  translate_text: Languages,
  translate_audio: Mic,
  documents: FileText,
  batch: Layers,
  dictionary_csv: BookMarked,
  plugin_sideload: Puzzle,
  layout_profiles: Palette,
  locale_toml: Languages,
  encrypted_backup: ShieldCheck,
};

const DOCK_SHORT_LABEL_KEYS: Record<DropTargetActionId, string> = {
  translate_text: "ui_file_drop.dock_tradutor",
  ocr: "ui_file_drop.dock_ocr",
  documents: "ui_file_drop.dock_documentos",
  batch: "ui_file_drop.dock_lote",
  dictionary_csv: "ui_file_drop.dock_dicionario_csv",
  plugin_sideload: "ui_file_drop.dock_plugin",
  translate_audio: "ui_file_drop.dock_audio_stt",
  layout_profiles: "ui_file_drop.dock_layout",
  locale_toml: "ui_file_drop.dock_idioma_toml",
  encrypted_backup: "ui_file_drop.dock_encrypted_backup",
};

export function FileDropOverlay({
  visible,
  preview,
  hoveredTarget,
  onHoverTargetChange,
  onDropOnOverlay,
}: FileDropOverlayProps) {
  const { t } = useI18n();
  if (!visible) return null;

  const activeTarget = hoveredTarget ?? preview.suggestedTarget;
  const HeroIcon = activeTarget ? TARGET_ICONS[activeTarget] : FolderUp;
  const hoveredMeta = hoveredTarget ? getTargetMeta(hoveredTarget, t) : null;

  const headline = hoveredMeta
    ? t("ui_file_drop.drop_into_target", { label: hoveredMeta.label })
    : preview.headline;
  const detail = hoveredMeta ? hoveredMeta.description : preview.detail;

  return (
    <div
      data-testid="global-file-drop-overlay"
      role="region"
      aria-label={t("ui_file_drop.area_de_soltura_de_arquivos")}
      aria-live="polite"
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDropOnOverlay(e, null);
      }}
      className="fixed inset-0 z-[9700] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[4px] transition-[opacity,transform] duration-150"
    >
      <div
        onDragEnter={() => onHoverTargetChange(null)}
        className="w-[min(92vw,580px)] rounded-2xl border-2 border-dashed border-[var(--hibi-accent)] bg-[var(--hibi-surface)] p-6 shadow-2xl"
      >
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]">
            <HeroIcon className="h-6 w-6" />
          </div>

          <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--hibi-text)]">
            {headline}
          </h2>
          <p className="mt-1 max-w-md text-xs leading-relaxed text-[var(--hibi-text-muted)]">
            {detail}
          </p>
        </div>

        {/* Direct destination override dock */}
        <div className="mt-5 border-t border-[var(--hibi-border)] pt-4">
          <p className="mb-2.5 text-center text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("ui_file_drop.ou_solte_diretamente_em_um_destino")} </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {preview.dockTargets.map((targetId) => {
              const Icon = TARGET_ICONS[targetId];
              const isHovered = hoveredTarget === targetId;
              const isSuggested = !hoveredTarget && preview.suggestedTarget === targetId;
              return (
                <div
                  key={targetId}
                  data-testid={`drop-dock-${targetId}`}
                  onDragEnter={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onHoverTargetChange(targetId);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = "copy";
                    if (hoveredTarget !== targetId) {
                      onHoverTargetChange(targetId);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onDropOnOverlay(e, targetId);
                  }}
                  className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium transition-colors ${
                    isHovered
                      ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                      : isSuggested
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-elevated)] text-[var(--hibi-text)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/60 text-[var(--hibi-text-muted)]"
                  }`}
                >
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isHovered || isSuggested ? "text-[var(--hibi-accent-text)]" : ""
                    }`}
                  />
                  <span className="truncate">{t(DOCK_SHORT_LABEL_KEYS[targetId])}</span>
                </div>
              );
            })}
          </div>
        </div>

        <p className="mt-4 text-center text-[11px] text-[var(--hibi-text-muted)]">
          {t("ui_file_drop.solte_fora_dos_botoes_para_roteamento_inte")} </p>
      </div>
    </div>
  );
}
