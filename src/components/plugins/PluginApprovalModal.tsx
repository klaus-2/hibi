import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Globe,
  Loader2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { inspectPluginBundle, type PreparedPluginInspection } from "@/lib/plugins/pluginManager";
import {
  HIBI_HOST_APP_VERSION,
  HIBI_PLUGIN_API_VERSION,
  getLocalizedPluginMeta,
  getLocalizedPluginPermissionMeta,
  type PermissionRiskLevel,
  type PluginPermission,
} from "@/lib/plugins/pluginTypes";
import { ModalDialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

const RISK_LABEL_KEYS: Record<PermissionRiskLevel, string> = {
  low: "ui_plugins.risco_baixo",
  medium: "ui_plugins.risco_medio",
  high: "ui_plugins.risco_alto",
};

const RISK_TEXT_CLASS: Record<PermissionRiskLevel, string> = {
  low: "text-emerald-400",
  medium: "text-amber-400",
  high: "text-rose-400",
};

export function PluginApprovalModal() {
  const { t } = useI18n();
  const pending = useHibiStore((s) => s.pendingPluginInstall);
  const closeDialog = useHibiStore((s) => s.closePluginInstallDialog);
  const confirmInstallPlugin = useHibiStore((s) => s.confirmInstallPlugin);
  const officialRegistry = useHibiStore((s) => s.officialRegistry);
  const pluginPolicy = useHibiStore((s) => s.pluginPolicy);

  const [inspection, setInspection] = useState<PreparedPluginInspection | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [selectedPerms, setSelectedPerms] = useState<Set<PluginPermission>>(new Set());
  const [installing, setInstalling] = useState(false);
  const [ackSideload, setAckSideload] = useState(false);

  useEffect(() => {
    if (!pending) {
      setInspection(null);
      setAckSideload(false);
      return;
    }
    let cancelled = false;
    setInspecting(true);
    setAckSideload(false);
    setSelectedPerms(new Set(pending.bundle.manifest.permissions));

    void inspectPluginBundle(pending.bundle, officialRegistry.publicKeySpkiBase64)
      .then((res) => {
        if (!cancelled) {
          setInspection(res);
          setInspecting(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setInspection(null);
          setInspecting(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [officialRegistry.publicKeySpkiBase64, pending]);

  if (!pending) return null;

  const manifest = pending.bundle.manifest;
  const localizedManifest = getLocalizedPluginMeta(manifest, t);
  const verification = inspection?.verification ?? null;
  const compatibility = inspection?.compatibility ?? null;
  const staticAudit = inspection?.staticAudit ?? null;
  const isVerified = verification?.trustTier === "verified";
  const blockedByRestrictedMode = pluginPolicy.restrictedMode && !isVerified;

  const canInstall =
    !inspecting &&
    !installing &&
    Boolean(inspection?.valid) &&
    !blockedByRestrictedMode &&
    (isVerified || ackSideload);

  const togglePermission = (perm: PluginPermission) => {
    setSelectedPerms((prev) => {
      const next = new Set(prev);
      if (next.has(perm)) next.delete(perm);
      else next.add(perm);
      return next;
    });
  };

  const handleInstall = async () => {
    if (!canInstall) return;
    setInstalling(true);
    try {
      await confirmInstallPlugin(pending.bundle, pending.source, Array.from(selectedPerms));
    } finally {
      setInstalling(false);
    }
  };

  return (
    <ModalDialog
      open={Boolean(pending)}
      onOpenChange={(next) => {
        if (!next && !installing) closeDialog();
      }}
      title={t("ui_plugins.revisar_permissoes_verificacao_do_plugin")}
      className="flex max-h-[88vh] w-[min(94vw,640px)] flex-col overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="hibi-scroll min-h-0 flex-1 space-y-4 pr-1">
          {/* Header summary */}
          <div className="flex items-start justify-between gap-3 border-b border-[var(--hibi-border)] pb-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                  {localizedManifest.name}
                </h3>
                <span className="font-mono text-[11px] text-[var(--hibi-text-muted)]">
                  v{manifest.version}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                {localizedManifest.description}
              </p>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                <span>{manifest.id}</span>
                <span>·</span>
                <span>{t("ui_plugins.por_autor", { author: manifest.author.name })}</span>
                <span>·</span>
                <span>{manifest.license}</span>
              </div>
            </div>
          </div>

          {inspecting ? (
            <div className="flex items-center gap-2.5 py-6 text-xs text-[var(--hibi-text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--hibi-accent-text)]" />
              <span>{t("ui_plugins.verificando_integridade_sha_256_assinatura")}</span>
            </div>
          ) : (
            <>
              {/* Cryptographic Trust & Compatibility Status */}
              <div className="space-y-2.5 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3.5">
                <div className="flex items-start gap-2.5">
                  {isVerified ? (
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  )}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                      <span className={isVerified ? "text-emerald-400" : "text-amber-400"}>
                        {isVerified
                          ? t("ui_plugins.verificado_oficial_ed25519_sha_256")
                          : t("ui_plugins.lado_a_lado_nao_verificado_sideload")}
                      </span>
                      {verification?.keyId ? (
                        <span className="font-mono text-[10px] font-normal text-[var(--hibi-text-muted)]">
                          {t("ui_plugins.chave")} {verification.keyId}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[11.5px] leading-relaxed text-[var(--hibi-text-muted)]">
                      {verification?.summary ?? t("ui_plugins.verificacao_criptografica_concluida")}
                    </p>
                    {verification ? (
                      <div className="truncate font-mono text-[10px] text-[var(--hibi-text-muted)]/85">
                        SHA-256: {verification.computedSha256}
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 border-t border-[var(--hibi-border)] pt-2.5 text-[11px] sm:grid-cols-2">
                  <div className="flex items-center gap-1.5">
                    {compatibility?.compatible ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    )}
                    <span className="text-[var(--hibi-text-muted)]">
                      Hibi {HIBI_HOST_APP_VERSION} ({manifest.engines.hibi}{t("ui_plugins.api")}{" "}
                      {HIBI_PLUGIN_API_VERSION} ({manifest.apiVersion})
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {staticAudit?.safeToRun ? (
                      <Lock className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    )}
                    <span className="text-[var(--hibi-text-muted)]">
                      {staticAudit?.safeToRun
                        ? t("ui_plugins.worker_isolado_auditoria_estatica_aprovada")
                        : t("ui_plugins.bloqueado_pela_auditoria_estatica_de_segur")}
                    </span>
                  </div>
                </div>
              </div>

              {/* Blocking Errors / Warnings */}
              {compatibility && !compatibility.compatible ? (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-300">
                  <div className="font-semibold">{t("ui_plugins.incompativel_com_esta_versao_do_hibi")}</div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px]">
                    {compatibility.reasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {staticAudit && staticAudit.findings.length > 0 ? (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>{t("ui_plugins.achados_da_auditoria_estatica")}</span>
                  </div>
                  <ul className="mt-1 space-y-1 text-[11px]">
                    {staticAudit.findings.map((f, idx) => (
                      <li key={idx}>
                        <span className="font-mono uppercase">[{f.severity}]</span> {f.message}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {blockedByRestrictedMode ? (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-300">
                  <strong>{t("ui_plugins.modo_restrito_ativo")}</strong> {t("ui_plugins.somente_plugins_assinados_da_loja_oficial_")} </div>
              ) : null}

              {/* Granular Permissions Selection (VS Code / Browser Extension Style) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-[var(--hibi-text)]">
                    {t("ui_plugins.permissoes_solicitadas")}{selectedPerms.size}/{manifest.permissions.length})
                  </h4>
                  <span className="text-[11px] text-[var(--hibi-text-muted)]">
                    {t("ui_plugins.voce_pode_revogar_qualquer_permissao_depoi")} </span>
                </div>

                {manifest.permissions.length === 0 ? (
                  <p className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-2.5 text-xs text-[var(--hibi-text-muted)]">
                    {t("ui_plugins.este_plugin_nao_solicita_nenhuma_permissao")} </p>
                ) : (
                  <div className="divide-y divide-[var(--hibi-border)] overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
                    {manifest.permissions.map((perm) => {
                      const meta = getLocalizedPluginPermissionMeta(perm, t);
                      const checked = selectedPerms.has(perm);
                      return (
                        <label
                          key={perm}
                          className="flex cursor-pointer items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-[var(--hibi-elevated)]/60"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePermission(perm)}
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--hibi-accent)]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-medium text-[var(--hibi-text)]">
                                {meta.label}
                              </span>
                              <span
                                className={`font-mono text-[10px] font-medium ${RISK_TEXT_CLASS[meta.risk]}`}
                              >
                                {t(RISK_LABEL_KEYS[meta.risk])} · {perm}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                              {meta.description}
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}

                {manifest.allowedHosts && manifest.allowedHosts.length > 0 ? (
                  <div className="flex items-start gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3.5 py-2.5 text-[11px]">
                    <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                    <div className="min-w-0">
                      <span className="font-medium text-[var(--hibi-text)]">
                        {t("ui_plugins.dominios_https_permitidos")}{" "}
                      </span>
                      <span className="font-mono text-[var(--hibi-text-muted)]">
                        {manifest.allowedHosts.join(", ")}
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Explicit Sideload Trust Confirmation */}
              {!isVerified && !blockedByRestrictedMode ? (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                  <input
                    type="checkbox"
                    checked={ackSideload}
                    onChange={(e) => setAckSideload(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-amber-400"
                  />
                  <span>
                    {t("ui_plugins.entendo_que_este_e_um_plugin")} <strong>{t("ui_plugins.lado_a_lado_nao_assinado")}</strong> {t("ui_plugins.fora_da_loja_oficial_ele_ainda_sera_execut")} </span>
                </label>
              ) : null}
            </>
          )}
        </div>

        {/* Footer actions */}
        <div className="mt-4 flex items-center justify-end gap-2 border-t border-[var(--hibi-border)] pt-3">
          <Button variant="secondary" size="sm" disabled={installing} onClick={closeDialog}>
            {t("common.cancel")} </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!canInstall}
            onClick={() => void handleInstall()}
            data-testid="confirm-install-plugin"
          >
            {installing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            <span>{t("ui_plugins.aprovar_e_instalar")}</span>
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
}
