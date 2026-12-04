import { AlertTriangle, FileText, FolderOpen, X } from "lucide-react";
import type { InstallErrorRecord } from "@/types/hibi";
import {
  extractArtifactFileName,
  isElevationCancelledInstallError,
  localizeInstallErrorRecord,
} from "@/lib/githubUpdater";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import { Button } from "@/components/ui/Button";

interface InstallErrorBannerProps {
  record: InstallErrorRecord;
  compact?: boolean;
}

export function InstallErrorBanner({ record, compact = false }: InstallErrorBannerProps) {
  const { t } = useI18n();
  const dismissInstallError = useHibiStore((s) => s.dismissInstallError);
  const revealUpdateArtifact = useHibiStore((s) => s.revealUpdateArtifact);

  const elevationCancelled = isElevationCancelledInstallError(record);
  const localizedMessage = localizeInstallErrorRecord(record, t);
  const installerFileName = extractArtifactFileName(record.installerPath);
  const logTargetPath = record.msiLogPath ?? record.traceLogPath ?? null;

  return (
    <div
      role="alert"
      data-testid="update-install-error-banner"
      className={
        compact
          ? "space-y-2 border-b border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs"
          : "space-y-2.5 rounded-2xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs"
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-rose-500/35 bg-rose-500/15 text-rose-400">
            <AlertTriangle className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-[var(--hibi-text)]">
                {t("ui_updates.install_error_banner_title")}
              </span>
              {typeof record.exitCode === "number" ? (
                <span className="rounded border border-rose-500/35 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-rose-300">
                  {t("ui_updates.install_error_exit_code", { code: record.exitCode })}
                </span>
              ) : null}
              {record.targetVersion ? (
                <span className="rounded border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--hibi-text-muted)]">
                  v{record.targetVersion}
                </span>
              ) : null}
            </div>
            <p className="text-[11.5px] leading-relaxed text-[var(--hibi-text)]">
              {localizedMessage}
            </p>
            {elevationCancelled ? (
              <p className="text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
                {t("ui_updates.install_error_elevation_hint")}
              </p>
            ) : null}
            {installerFileName ? (
              <p className="truncate font-mono text-[10.5px] text-[var(--hibi-text-muted)]" title={record.installerPath ?? undefined}>
                {installerFileName}
              </p>
            ) : null}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void dismissInstallError()}
          aria-label={t("ui_updates.install_error_dismiss")}
          className="shrink-0 cursor-pointer rounded-lg p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-white/10 hover:text-[var(--hibi-text)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 ps-8">
        {record.installerPath ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void revealUpdateArtifact(record.installerPath ?? "")}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>{t("ui_updates.install_error_open_installer")}</span>
          </Button>
        ) : null}
        {logTargetPath ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void revealUpdateArtifact(logTargetPath)}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{t("ui_updates.install_error_open_log")}</span>
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => void dismissInstallError()}>
          <span>{t("ui_updates.install_error_dismiss")}</span>
        </Button>
      </div>
    </div>
  );
}
