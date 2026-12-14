import {
  AlertCircle,
  ArrowRight,
  BookMarked,
  FileText,
  Languages,
  Layers,
  Mic,
  Palette,
  Puzzle,
  ScanText,
  ShieldCheck,
} from "lucide-react";
import { ModalDialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { formatDropBytes, getCategoryLabel } from "@/lib/fileDrop/fileDropClassifier";
import type { DropTargetActionId, DropTargetOption, FileDropPlan } from "@/lib/fileDrop/fileDropTypes";
import { useI18n } from "@/lib/i18n/useI18n";

export interface FileDropChooserModalProps {
  plan: FileDropPlan | null;
  onSelectTarget: (option: DropTargetOption) => void;
  onCancel: () => void;
}

const OPTION_ICONS: Record<DropTargetActionId, typeof FileText> = {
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

export function FileDropChooserModal({
  plan,
  onSelectTarget,
  onCancel,
}: FileDropChooserModalProps) {
  const { t } = useI18n();
  const open = plan !== null && plan.targets.length > 0;
  const shownFiles = plan ? plan.accepted.slice(0, 5) : [];
  const hiddenCount = plan ? Math.max(0, plan.accepted.length - shownFiles.length) : 0;

  return (
    <ModalDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCancel();
      }}
      title={t("ui_file_drop.escolher_destino_para_os_arquivos")}
      className="w-[min(94vw,500px)]"
    >
      {plan ? (
        <div data-testid="file-drop-chooser-modal" className="space-y-4">
          {/* Compact file summary list */}
          <div className="space-y-1.5 border-b border-[var(--hibi-border)] pb-3">
            {plan.accepted.length > 1 ? (
              <p className="text-xs text-[var(--hibi-text-muted)]">{plan.summaryLine}</p>
            ) : null}
            <ul className="space-y-1">
              {shownFiles.map((file) => (
                <li
                  key={file.id}
                  className="flex items-center justify-between gap-3 text-xs text-[var(--hibi-text)]"
                >
                  <span className="min-w-0 truncate font-medium">
                    {file.relativePath || file.name}
                  </span>
                  <span className="shrink-0 text-[11px] text-[var(--hibi-text-muted)]">
                    {getCategoryLabel(file.category, t)} · {formatDropBytes(file.size)}
                  </span>
                </li>
              ))}
              {hiddenCount > 0 ? (
                <li className="text-[11px] text-[var(--hibi-text-muted)]">
                  + {hiddenCount} {t("ui_file_drop.outro_s_arquivo_s")} </li>
              ) : null}
            </ul>
          </div>

          {plan.rejected.length > 0 ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <div className="min-w-0 flex-1">
                {plan.rejected.length === 1
                  ? `${plan.rejected[0].fileName}: ${plan.rejected[0].reason}`
                  : t("ui_file_drop.arquivo_s_ignorado_s_por_formato_ou_limite", { v1: plan.rejected.length })}
              </div>
            </div>
          ) : null}

          {/* Destination actions */}
          <div className="space-y-2">
            {plan.targets.map((option) => {
              const Icon = OPTION_ICONS[option.id];
              return (
                <button
                  key={option.id}
                  type="button"
                  data-testid={`drop-choice-${option.id}`}
                  onClick={() => onSelectTarget(option)}
                  className={`flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-3 text-start transition-colors ${
                    option.recommended
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]/55 hover:border-[var(--hibi-accent)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/45 hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)]"
                  }`}
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-accent-text)]">
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="text-sm font-medium text-[var(--hibi-text)]">
                        {option.label}
                      </span>
                      {option.recommended ? (
                        <span className="text-[11px] font-medium text-[var(--hibi-accent-text)]">
                          {t("ui_file_drop.recomendado")} </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
                      {option.description}
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-[var(--hibi-text-muted)]" />
                </button>
              );
            })}
          </div>

          <div className="flex justify-end pt-1">
            <Button size="sm" variant="ghost" onClick={onCancel}>
              {t("common.cancel")} </Button>
          </div>
        </div>
      ) : null}
    </ModalDialog>
  );
}
