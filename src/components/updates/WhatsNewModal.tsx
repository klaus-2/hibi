import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { openExternalUrl } from "@/lib/tauri";
import {
  APP_VERSION,
  formatBytes,
  formatReleaseDate,
  isNewerVersion,
  isSafeExternalHref,
  normalizeUpdateOptions,
  resolveDisplayRelease,
} from "@/lib/githubUpdater";
import { ModalDialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { ChangelogRenderer } from "@/components/updates/ChangelogRenderer";
import { useI18n } from "@/lib/i18n/useI18n";

export function WhatsNewModal() {
  const { t, locale } = useI18n();
  const open = useHibiStore((s) => s.whatsNewOpen);
  const closeWhatsNew = useHibiStore((s) => s.closeWhatsNew);
  const options = useHibiStore((s) => s.options);
  const updateStatus = useHibiStore((s) => s.updateStatus);
  const releases = useHibiStore((s) => s.releases);
  const releasesLoading = useHibiStore((s) => s.releasesLoading);
  const releasesError = useHibiStore((s) => s.releasesError);
  const autoRestartSeconds = useHibiStore((s) => s.autoRestartSeconds);
  const checkForUpdates = useHibiStore((s) => s.checkForUpdates);
  const downloadUpdate = useHibiStore((s) => s.downloadUpdate);
  const cancelUpdateDownload = useHibiStore((s) => s.cancelUpdateDownload);
  const installUpdate = useHibiStore((s) => s.installUpdate);
  const cancelAutoRestart = useHibiStore((s) => s.cancelAutoRestart);

  const [selectedTag, setSelectedTag] = useState<string>("");

  const updOpts = useMemo(() => normalizeUpdateOptions(options?.Update), [options?.Update]);

  useEffect(() => {
    if (open && releases.length > 0) {
      setSelectedTag(releases[0].tag_name);
    }
  }, [open, releases[0]?.tag_name]);

  const displayReleases = useMemo(
    () => releases.map((rel) => resolveDisplayRelease(rel, t)),
    [releases, t]
  );

  const activeRelease = useMemo(
    () => displayReleases.find((r) => r.tag_name === selectedTag) ?? displayReleases[0] ?? null,
    [displayReleases, selectedTag]
  );

  const hasUpdate =
    updateStatus.state === "available" ||
    updateStatus.state === "downloading" ||
    updateStatus.state === "ready" ||
    updateStatus.state === "installing";

  const viewingLatestUpdate =
    Boolean(activeRelease) &&
    Boolean(updateStatus.latest_version) &&
    activeRelease?.version === updateStatus.latest_version &&
    isNewerVersion(activeRelease.version, APP_VERSION);

  return (
    <ModalDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeWhatsNew();
      }}
      title={t("ui_updates.novidades_atualizacoes_what_s_new")}
      className="flex max-h-[86vh] w-[min(94vw,760px)] flex-col overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
      {/* Auto-restart countdown banner */}
      {autoRestartSeconds !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2 font-medium text-[var(--hibi-text)]">
            <RotateCw className="h-3.5 w-3.5 animate-spin text-[var(--hibi-accent-text)]" />
            <span>
              {t("ui_updates.atualizacao_pronta_reiniciando_automaticam")}{" "}
              <strong>{autoRestartSeconds}s</strong>...
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="ghost" onClick={cancelAutoRestart}>
              {t("common.cancel")} </Button>
            <Button size="sm" variant="primary" onClick={() => void installUpdate(true)}>
              {t("ui_updates.reiniciar_agora")} </Button>
          </div>
        </div>
      ) : null}

      {/* Top status bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]">
            <Sparkles className="h-4 w-4" />
          </span>
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--hibi-text)]">
              <span>Hibi v{APP_VERSION}</span>
              <span className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--hibi-text-muted)]">
                github.com/{updOpts.GithubRepo}
              </span>
            </div>
            <p className="text-[11px] text-[var(--hibi-text-muted)]">
              {updateStatus.state === "checking"
                ? t("ui_updates.consultando_github_releases")
                : updateStatus.state === "available"
                  ? t("ui_updates.nova_versao_v_disponivel_para_download", { latest_version: updateStatus.latest_version ?? "" })
                  : updateStatus.state === "downloading"
                    ? t("ui_updates.baixando_v", { latest_version: updateStatus.latest_version ?? "", progress_percent: updateStatus.progress_percent })
                    : updateStatus.state === "ready"
                      ? t("ui_updates.v_baixada_e_pronta_para_instalar", { latest_version: updateStatus.latest_version ?? "" })
                      : updateStatus.state === "installing"
                        ? t("ui_updates.instalando_atualizacao_e_preparando_reinic")
                        : updateStatus.state === "error"
                          ? updateStatus.error || t("ui_updates.nao_foi_possivel_consultar_github")
                          : t("ui_updates.voce_esta_na_versao_mais_recente_publicada")}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={updateStatus.state === "checking" || updateStatus.state === "downloading"}
            onClick={() => void checkForUpdates()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${updateStatus.state === "checking" ? "animate-spin" : ""}`}
            />
            <span>{t("ui_updates.verificar_agora")}</span>
          </Button>
        </div>
      </div>

      {/* Download / Install Action Strip when a newer version is active */}
      {hasUpdate ? (
        <div className="border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[var(--hibi-text)]">
                <span>
                  {updateStatus.release_name || `Hibi v${updateStatus.latest_version}`}
                </span>
                {updateStatus.ed25519_verified && updateStatus.sha256_verified ? (
                  <span
                    title={
                      updateStatus.signature_key_id
                        ? `Ed25519 (${updateStatus.signature_key_id})`
                        : t("ui_updates.ed25519_sha_256")
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400"
                  >
                    <ShieldCheck className="h-3 w-3" />
                    {t("ui_updates.ed25519_sha_256_verificado")} </span>
                ) : updateStatus.sha256_verified ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                    <ShieldCheck className="h-3 w-3" />
                    {t("ui_updates.sha_256_verificado")} </span>
                ) : null}
              </div>
              {updateStatus.state === "downloading" ? (
                <div className="space-y-1">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hibi-input-bg)]">
                    <div
                      className="h-full rounded-full bg-[var(--hibi-accent)] transition-all duration-200"
                      style={{ width: `${Math.max(4, updateStatus.progress_percent)}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10.5px] text-[var(--hibi-text-muted)]">
                    <span>
                      {formatBytes(updateStatus.downloaded_bytes)}
                      {updateStatus.total_bytes > 0
                        ? ` / ${formatBytes(updateStatus.total_bytes)}`
                        : ""}
                    </span>
                    <span>{updateStatus.progress_percent}%</span>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-[var(--hibi-text-muted)]">
                  {updateStatus.asset_name
                    ? `${updateStatus.asset_name}${
                        updateStatus.asset_size > 0
                          ? ` · ${formatBytes(updateStatus.asset_size)}`
                          : ""
                      }`
                    : t("ui_updates.instalador_disponivel_na_pagina_da_release")}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {updateStatus.state === "available" ? (
                <Button size="sm" variant="primary" onClick={() => void downloadUpdate()}>
                  <Download className="h-3.5 w-3.5" />
                  <span>{t("ui_updates.baixar_atualizacao")}</span>
                </Button>
              ) : null}

              {updateStatus.state === "downloading" ? (
                <Button size="sm" variant="secondary" onClick={() => void cancelUpdateDownload()}>
                  <X className="h-3.5 w-3.5" />
                  <span>{t("common.cancel")}</span>
                </Button>
              ) : null}

              {updateStatus.state === "ready" ? (
                <Button size="sm" variant="primary" onClick={() => void installUpdate(false)}>
                  <RotateCw className="h-3.5 w-3.5" />
                  <span>{t("ui_updates.instalar_e_reiniciar")}</span>
                </Button>
              ) : null}

              {updateStatus.state === "installing" ? (
                <Button size="sm" variant="secondary" disabled>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{t("ui_updates.instalando")}</span>
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* Main Two-Column Changelog Explorer */}
      <div className="grid min-h-0 flex-1 grid-cols-1 sm:grid-cols-[200px_1fr]">
        {/* Release Version List */}
        <aside className="hibi-scroll max-h-40 border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)]/60 p-2.5 sm:max-h-[420px] sm:border-b-0 sm:border-r">
          <div className="mb-2 flex items-center justify-between px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
            <span>{t("ui_updates.versoes")}</span>
            {releasesLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
          </div>
          <div className="space-y-1">
            {displayReleases.map((rel) => {
              const selected = rel.tag_name === activeRelease?.tag_name;
              const isCurrent = rel.version === APP_VERSION;
              const isNewer = isNewerVersion(rel.version, APP_VERSION);
              return (
                <button
                  key={rel.tag_name}
                  type="button"
                  onClick={() => setSelectedTag(rel.tag_name)}
                  className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                    selected
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                      : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold">
                      <Tag className="h-3 w-3 opacity-75" />
                      {rel.tag_name}
                    </span>
                    {isNewer ? (
                      <span className="rounded bg-[var(--hibi-accent)] px-1.5 py-0.5 text-[9px] font-semibold text-white">
                        {t("ui_updates.nova")} </span>
                    ) : isCurrent ? (
                      <span className="rounded border border-emerald-500/35 bg-emerald-500/12 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-400">
                        {t("ui_updates.atual")} </span>
                    ) : rel.prerelease ? (
                      <span className="rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[9px] font-semibold text-amber-400">
                        Beta
                      </span>
                    ) : null}
                  </div>
                  {rel.published_at ? (
                    <span className="text-[10px] opacity-75">
                      {formatReleaseDate(rel.published_at, locale)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </aside>

        {/* Selected Release Formatted Notes */}
        <section className="hibi-scroll max-h-[420px] p-5">
          {releasesError ? (
            <div className="mb-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
              {t("ui_updates.exibindo_notas_locais")} {releasesError}
            </div>
          ) : null}

          {activeRelease ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--hibi-border)] pb-3">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                    {activeRelease.name}
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--hibi-text-muted)]">
                    <span className="font-mono">{activeRelease.tag_name}</span>
                    {activeRelease.published_at ? (
                      <span>· {formatReleaseDate(activeRelease.published_at, locale)}</span>
                    ) : null}
                    {activeRelease.author_login ? (
                      <span>{t("ui_updates.por")}{activeRelease.author_login}</span>
                    ) : null}
                    {activeRelease.version === APP_VERSION ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400">
                        <CheckCircle2 className="h-3 w-3" />
                        {t("ui_updates.instalada_neste_computador")} </span>
                    ) : null}
                  </div>
                </div>

                {activeRelease.html_url && isSafeExternalHref(activeRelease.html_url) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void openExternalUrl(activeRelease.html_url)}
                  >
                    <span>{t("ui_updates.ver_no_github")}</span>
                    <ExternalLink className="h-3 w-3" />
                  </Button>
                ) : null}
              </div>

              <ChangelogRenderer markdown={activeRelease.body} />

              {viewingLatestUpdate && updateStatus.state === "available" ? (
                <div className="flex items-center justify-end border-t border-[var(--hibi-border)] pt-3">
                  <Button size="sm" variant="primary" onClick={() => void downloadUpdate()}>
                    <Download className="h-3.5 w-3.5" />
                    <span>{t("ui_updates.baixar_v")}{activeRelease.version}</span>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-[var(--hibi-text-muted)]">
              {t("ui_updates.nenhuma_release_carregada_ainda")} </p>
          )}
        </section>
      </div>
      </div>
    </ModalDialog>
  );
}
