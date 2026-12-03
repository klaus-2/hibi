import { useEffect, useMemo } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  GitBranch,
  Loader2,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type { Options, UpdateIntervalMinutes, UpdateOptions } from "@/types/hibi";
import { useHibiStore } from "@/store/useHibiStore";
import { openExternalUrl } from "@/lib/tauri";
import {
  APP_VERSION,
  UPDATE_INTERVAL_OPTIONS,
  formatBytes,
  formatReleaseDate,
  isValidGithubRepo,
  normalizeGithubRepo,
  normalizeUpdateOptions,
  resolveDisplayRelease,
} from "@/lib/githubUpdater";
import {
  OFFICIAL_RELEASE_KEY_FINGERPRINT,
  getActiveReleaseKeyId,
} from "@/lib/releaseSignature";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { ChangelogRenderer } from "@/components/updates/ChangelogRenderer";
import { useI18n } from "@/lib/i18n/useI18n";

interface UpdateSettingsSectionProps {
  draftUpdate: UpdateOptions;
  licenseText: string;
  onChangeUpdate: (updater: (u: Options["Update"]) => void) => void;
}

export function UpdateSettingsSection({
  draftUpdate,
  licenseText,
  onChangeUpdate,
}: UpdateSettingsSectionProps) {
  const { t, locale } = useI18n();
  const updateStatus = useHibiStore((s) => s.updateStatus);
  const releases = useHibiStore((s) => s.releases);
  const autoRestartSeconds = useHibiStore((s) => s.autoRestartSeconds);
  const checkForUpdates = useHibiStore((s) => s.checkForUpdates);
  const loadReleaseChangelog = useHibiStore((s) => s.loadReleaseChangelog);
  const downloadUpdate = useHibiStore((s) => s.downloadUpdate);
  const cancelUpdateDownload = useHibiStore((s) => s.cancelUpdateDownload);
  const installUpdate = useHibiStore((s) => s.installUpdate);
  const cancelAutoRestart = useHibiStore((s) => s.cancelAutoRestart);
  const openWhatsNew = useHibiStore((s) => s.openWhatsNew);

  const upd = useMemo(() => normalizeUpdateOptions(draftUpdate), [draftUpdate]);
  const repoInput = draftUpdate.GithubRepo ?? upd.GithubRepo;
  const repoValid = isValidGithubRepo(repoInput);
  const latestRelease = useMemo(
    () => (releases[0] ? resolveDisplayRelease(releases[0], t) : null),
    [releases, t]
  );

  useEffect(() => {
    void loadReleaseChangelog(upd.GithubRepo);
  }, [loadReleaseChangelog, upd.GithubRepo]);

  const statusTone =
    updateStatus.state === "available" || updateStatus.state === "ready"
      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]/60"
      : updateStatus.state === "error"
        ? "border-rose-500/30 bg-rose-500/8"
        : "border-[var(--hibi-border)] bg-[var(--hibi-surface)]";

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-base font-semibold tracking-tight text-[var(--hibi-text)]">
          {t("ui_updates.atualizacoes_novidades_hibi_v")}{APP_VERSION}
        </h2>
        <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
          {t("ui_updates.atualizacoes_automaticas_diretamente_via_g")} </p>
      </div>

      {/* Auto-restart countdown banner */}
      {autoRestartSeconds !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] px-4 py-3 text-xs">
          <div className="flex items-center gap-2 font-medium text-[var(--hibi-text)]">
            <RotateCw className="h-4 w-4 animate-spin text-[var(--hibi-accent-text)]" />
            <span>
              {t("ui_updates.nova_versao_pronta_para_instalar_reinician")}{" "}
              <strong>{autoRestartSeconds}s</strong>...
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={cancelAutoRestart}>
              {t("common.cancel")} </Button>
            <Button size="sm" variant="primary" onClick={() => void installUpdate(true)}>
              {t("ui_updates.reiniciar_agora")} </Button>
          </div>
        </div>
      ) : null}

      {/* Live GitHub Release Status & Actions Card */}
      <div className={`space-y-3 rounded-2xl border p-4 transition-colors ${statusTone}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-[var(--hibi-text)]">
                {updateStatus.state === "checking"
                  ? t("ui_updates.verificando_github_releases")
                  : updateStatus.state === "available"
                    ? t("ui_updates.nova_versao_disponivel_v", { latest_version: updateStatus.latest_version ?? "" })
                    : updateStatus.state === "downloading"
                      ? t("ui_updates.baixando_hibi_v", { latest_version: updateStatus.latest_version ?? "", progress_percent: updateStatus.progress_percent })
                      : updateStatus.state === "ready"
                        ? t("ui_updates.hibi_v_pronto_para_instalar", { latest_version: updateStatus.latest_version ?? "" })
                        : updateStatus.state === "installing"
                          ? t("ui_updates.aplicando_atualizacao_e_reiniciando")
                          : updateStatus.state === "error"
                            ? t("ui_updates.falha_ao_verificar_atualizacoes")
                            : t("ui_updates.hibi_v_esta_atualizado", { APP_VERSION: APP_VERSION })}
              </span>
              {updateStatus.state === "up_to_date" ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              ) : null}
              {updateStatus.ed25519_verified && updateStatus.sha256_verified ? (
                <span
                  title={
                    updateStatus.signature_key_id
                      ? t("ui_updates.assinatura_ed25519_confirmada", { signature_key_id: updateStatus.signature_key_id })
                      : t("ui_updates.assinatura_ed25519_sha_256_confirmada")
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400"
                >
                  <ShieldCheck className="h-3 w-3" />
                  {t("ui_updates.ed25519_sha_256_verificado")} </span>
              ) : updateStatus.sha256_verified ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                  <ShieldCheck className="h-3 w-3" />
                  {t("ui_updates.sha_256_verificado")} </span>
              ) : updateStatus.signature_status === "invalid" ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/12 px-1.5 py-0.5 text-[10px] font-medium text-rose-400">
                  <AlertTriangle className="h-3 w-3" />
                  {t("ui_updates.assinatura_ed25519_invalida")} </span>
              ) : null}
            </div>
            <p className="text-[11px] text-[var(--hibi-text-muted)]">
              {updateStatus.state === "error"
                ? updateStatus.error
                : updateStatus.asset_name &&
                    (updateStatus.state === "available" ||
                      updateStatus.state === "downloading" ||
                      updateStatus.state === "ready")
                  ? `${updateStatus.asset_name}${
                      updateStatus.asset_size > 0
                        ? ` · ${formatBytes(updateStatus.asset_size)}`
                        : ""
                    }`
                  : t("ui_updates.fonte_github_com", { v1: normalizeGithubRepo(repoInput) })}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={
                updateStatus.state === "checking" ||
                updateStatus.state === "downloading" ||
                !repoValid
              }
              onClick={() =>
                void checkForUpdates({
                  repo: repoInput,
                  includePrereleases: upd.IncludePrereleases,
                })
              }
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${updateStatus.state === "checking" ? "animate-spin" : ""}`}
              />
              <span>{t("ui_updates.verificar_agora")}</span>
            </Button>

            <Button
              size="sm"
              variant="secondary"
              onClick={() => openWhatsNew(repoValid ? repoInput : upd.GithubRepo)}
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
              <span>{t("ui_updates.novidades_what_s_new")}</span>
            </Button>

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
              <Button size="sm" variant="primary" disabled>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t("ui_updates.instalando")}</span>
              </Button>
            ) : null}
          </div>
        </div>

        {updateStatus.state === "downloading" ? (
          <div className="space-y-1 pt-1">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hibi-input-bg)]">
              <div
                className="h-full rounded-full bg-[var(--hibi-accent)] transition-all duration-200"
                style={{ width: `${Math.max(4, updateStatus.progress_percent)}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[10.5px] text-[var(--hibi-text-muted)]">
              <span>
                {formatBytes(updateStatus.downloaded_bytes)}
                {updateStatus.total_bytes > 0 ? ` / ${formatBytes(updateStatus.total_bytes)}` : ""}
              </span>
              <span>{updateStatus.progress_percent}%</span>
            </div>
          </div>
        ) : null}
      </div>

      {/* Automatic Updates Configuration */}
      <div className="divide-y divide-[var(--hibi-border)] rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        {/* 1. Automatic updates (checks for a newer update) OFF / ON */}
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--hibi-text)]">
              {t("ui_updates.atualizacoes_automaticas")} </div>
            <div className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              {t("ui_updates.verifica_periodicamente_no_github_se_exist")} </div>
          </div>
          <Switch
            aria-label={t("ui_updates.atualizacoes_automaticas")}
            checked={upd.CheckForUpdates}
            onCheckedChange={(v) =>
              onChangeUpdate((u) => {
                u.CheckForUpdates = v;
              })
            }
          />
        </div>

        {/* 2. Auto-check interval: 30 min / 1h / 6h / 24h */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--hibi-text)]">
              {t("ui_updates.frequencia_de_verificacao")} </div>
            <div className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              {t("ui_updates.define_o_intervalo_automatico_para_checar_")} </div>
          </div>
          <div className={upd.CheckForUpdates ? "" : "opacity-55"}>
            <SegmentedControl<string>
              aria-label={t("ui_updates.intervalo_de_verificacao_de_atualizacoes")}
              value={String(upd.CheckIntervalMinutes)}
              onValueChange={(val) => {
                const parsed = Number(val) as UpdateIntervalMinutes;
                onChangeUpdate((u) => {
                  u.CheckIntervalMinutes = parsed;
                });
              }}
              options={UPDATE_INTERVAL_OPTIONS.map((opt) => ({
                value: String(opt.value),
                label: opt.label,
              }))}
            />
          </div>
        </div>

        {/* 3. Download updates automatically OFF / ON */}
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--hibi-text)]">
              {t("ui_updates.baixar_atualizacoes_automaticamente")} </div>
            <div className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              {t("ui_updates.baixa_o_instalador_e_valida_o_checksum_sha")} </div>
          </div>
          <Switch
            aria-label={t("ui_updates.baixar_atualizacoes_automaticamente")}
            checked={upd.AutoDownload}
            onCheckedChange={(v) =>
              onChangeUpdate((u) => {
                u.AutoDownload = v;
              })
            }
          />
        </div>

        {/* 4. Restart automatically OFF / ON */}
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--hibi-text)]">
              {t("ui_updates.reiniciar_automaticamente")} </div>
            <div className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              {t("ui_updates.inicia_a_instalacao_e_reinicia_o_hibi_auto")} </div>
          </div>
          <Switch
            aria-label={t("ui_updates.reiniciar_automaticamente")}
            checked={upd.AutoRestart}
            onCheckedChange={(v) =>
              onChangeUpdate((u) => {
                u.AutoRestart = v;
              })
            }
          />
        </div>

        {/* 5. Include pre-releases */}
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--hibi-text)]">
              {t("ui_updates.incluir_pre_lancamentos_beta_rc")} </div>
            <div className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              {t("ui_updates.receba_versoes_de_teste_marcadas_como_pre_")} </div>
          </div>
          <Switch
            aria-label={t("ui_updates.incluir_pre_lancamentos")}
            checked={upd.IncludePrereleases}
            onCheckedChange={(v) =>
              onChangeUpdate((u) => {
                u.IncludePrereleases = v;
              })
            }
          />
        </div>

        {/* 5b. Require Ed25519 Release Signature (fail-closed) */}
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-[var(--hibi-text)]">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span>{t("ui_updates.exigir_assinatura_criptografica_ed25519")}</span>
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              {t("ui_updates.bloqueia_instaladores_sem_assinatura_ed255")} <code className="font-mono text-[10.5px]">{getActiveReleaseKeyId()}</code> ·{" "}
              <code className="font-mono text-[10.5px]">{OFFICIAL_RELEASE_KEY_FINGERPRINT}</code>).
            </div>
          </div>
          <Switch
            aria-label={t("ui_updates.exigir_assinatura_criptografica_ed25519")}
            checked={upd.RequireSignature !== false}
            onCheckedChange={(v) =>
              onChangeUpdate((u) => {
                u.RequireSignature = v;
              })
            }
          />
        </div>

        {/* 6. GitHub Repository Source */}
        <div className="space-y-2 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--hibi-text)]">
                <GitBranch className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                <span>{t("ui_updates.repositorio_github_de_releases")}</span>
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                {t("ui_images.formato")} <code className="font-mono">{t("ui_updates.dono_repositorio")}</code> {t("ui_updates.usado_para_verificar_versoes_baixar_instal")} </div>
            </div>
            <Button
              size="sm"
              variant="ghost"
              disabled={!repoValid}
              onClick={() =>
                void openExternalUrl(
                  `https://github.com/${normalizeGithubRepo(repoInput)}/releases`
                )
              }
            >
              <span>{t("ui_updates.abrir_releases")}</span>
              <ExternalLink className="h-3 w-3" />
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              aria-label={t("ui_updates.repositorio_github")}
              value={repoInput}
              onChange={(e) =>
                onChangeUpdate((u) => {
                  u.GithubRepo = e.target.value;
                })
              }
              placeholder="hibi-app/hibi"
              className="h-8 w-full max-w-sm rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            />
            {!repoValid ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-amber-400">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t("ui_updates.use_dono_repositorio")} </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* Inline Formatted What's New Preview */}
      {latestRelease ? (
        <div className="space-y-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] pb-2.5">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--hibi-text)]">
                <Sparkles className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                <span>{t("ui_updates.what_s_new")} {latestRelease.name}</span>
              </div>
              <div className="text-[11px] text-[var(--hibi-text-muted)]">
                <span className="font-mono">{latestRelease.tag_name}</span>
                {latestRelease.published_at
                  ? ` · ${formatReleaseDate(latestRelease.published_at, locale)}`
                  : ""}
              </div>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => openWhatsNew(repoValid ? repoInput : upd.GithubRepo)}
            >
              {t("ui_updates.ver_todas_as_versoes")} </Button>
          </div>

          <div className="hibi-scroll max-h-60 pr-1">
            <ChangelogRenderer markdown={latestRelease.body} compact />
          </div>
        </div>
      ) : null}

      {/* License Box */}
      <div className="hibi-scroll max-h-36 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--hibi-text-muted)]">
        {licenseText || "Hibi Desktop Companion"}
      </div>
    </div>
  );
}
