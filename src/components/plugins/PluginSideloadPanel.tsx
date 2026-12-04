import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  GitPullRequest,
  ShieldAlert,
  Upload,
  Wand2,
  XCircle,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import {
  SIDELOAD_STARTER_TEMPLATES,
  buildCommunityPrSubmissionJson,
  getLocalizedSideloadStarterLabel,
  inspectPluginBundle,
  type PreparedPluginInspection,
} from "@/lib/plugins/pluginManager";
import type { PluginPackageBundle } from "@/lib/plugins/pluginTypes";
import { computeIntegrityDigest } from "@/lib/plugins/pluginCrypto";
import { invoke } from "@/lib/tauri";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

function buildInitialManifestJson(templateIndex = 0): string {
  const tpl = SIDELOAD_STARTER_TEMPLATES[templateIndex] ?? SIDELOAD_STARTER_TEMPLATES[0];
  return JSON.stringify(
    {
      ...tpl.manifestDraft,
      integrity: "sha256-0000000000000000000000000000000000000000000000000000000000000000",
    },
    null,
    2
  );
}

export function PluginSideloadPanel({
  externalDraft,
  onOpenScaffolder,
}: {
  externalDraft?: { bundle: PluginPackageBundle; nonce: number } | null;
  onOpenScaffolder?: () => void;
} = {}) {
  const { t } = useI18n();
  const openPluginInstallDialog = useHibiStore((s) => s.openPluginInstallDialog);
  const officialRegistry = useHibiStore((s) => s.officialRegistry);
  const pluginPolicy = useHibiStore((s) => s.pluginPolicy);
  const showToast = useHibiStore((s) => s.showToast);
  const pendingDroppedPluginFile = useHibiStore((s) => s.pendingDroppedPluginFile);
  const clearPendingDroppedPluginFile = useHibiStore((s) => s.clearPendingDroppedPluginFile);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastDraftNonceRef = useRef<number | null>(null);
  const [manifestJson, setManifestJson] = useState<string>(() => buildInitialManifestJson(0));
  const [code, setCode] = useState<string>(() => SIDELOAD_STARTER_TEMPLATES[0].code);
  const [sampleInput, setSampleInput] = useState<string>(
    () => SIDELOAD_STARTER_TEMPLATES[0].sampleInput
  );
  const [inspection, setInspection] = useState<PreparedPluginInspection | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [prSnippet, setPrSnippet] = useState<string | null>(null);

  const loadTemplate = async (templateId: string) => {
    const tpl = SIDELOAD_STARTER_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    const integrity = await computeIntegrityDigest(tpl.code);
    const nextManifest = JSON.stringify({ ...tpl.manifestDraft, integrity }, null, 2);
    setManifestJson(nextManifest);
    setCode(tpl.code);
    setSampleInput(tpl.sampleInput);
    setParseError(null);
    setPrSnippet(null);

    const parsed: unknown = JSON.parse(nextManifest);
    const res = await inspectPluginBundle(
      { manifest: parsed, code: tpl.code, sampleInput: tpl.sampleInput },
      officialRegistry.publicKeySpkiBase64
    );
    setInspection(res);
  };

  const handleComputeShaAndInspect = async (openModalAfter = false) => {
    setParseError(null);
    let rawManifest: unknown;
    try {
      rawManifest = JSON.parse(manifestJson);
    } catch (err) {
      setParseError(
        t("ui_plugins.manifesto_json_invalido", {
          error: err instanceof Error ? err.message : String(err),
        })
      );
      setInspection(null);
      return;
    }

    if (!rawManifest || typeof rawManifest !== "object" || Array.isArray(rawManifest)) {
      setParseError(t("ui_plugins.manifest_must_be_object"));
      setInspection(null);
      return;
    }

    const integrity = await computeIntegrityDigest(code);
    const updatedManifest = {
      ...(rawManifest as Record<string, unknown>),
      integrity,
    };
    const formatted = JSON.stringify(updatedManifest, null, 2);
    setManifestJson(formatted);

    const res = await inspectPluginBundle(
      { manifest: updatedManifest, code, sampleInput },
      officialRegistry.publicKeySpkiBase64
    );
    setInspection(res);

    if (openModalAfter && res.valid && res.bundle) {
      openPluginInstallDialog(res.bundle, "sideload-editor");
    }
  };

  const handleFileImport = useCallback(
    async (file: File) => {
      setParseError(null);
      try {
        const text = await file.text();
        const parsed: unknown = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || !("manifest" in parsed) || !("code" in parsed)) {
          setParseError(t("ui_plugins.arquivo_pacote_json_invalido"));
          return;
        }
        const pkg = parsed as { manifest: unknown; code: unknown; sampleInput?: unknown };
        const nextCode = typeof pkg.code === "string" ? pkg.code : "";
        const nextSample =
          typeof pkg.sampleInput === "string"
            ? pkg.sampleInput
            : t("ui_plugins.imported_test_sample");
        setManifestJson(JSON.stringify(pkg.manifest, null, 2));
        setCode(nextCode);
        setSampleInput(nextSample);
        const res = await inspectPluginBundle(
          { manifest: pkg.manifest, code: nextCode, sampleInput: nextSample },
          officialRegistry.publicKeySpkiBase64
        );
        setInspection(res);
        if (res.valid && res.bundle) {
          openPluginInstallDialog(res.bundle, "sideload-file");
        }
      } catch (err: unknown) {
        setParseError(
          t("ui_plugins.erro_ao_ler_arquivo", {
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    },
    [officialRegistry.publicKeySpkiBase64, openPluginInstallDialog]
  );

  useEffect(() => {
    if (!pendingDroppedPluginFile) return;
    const { file } = pendingDroppedPluginFile;
    clearPendingDroppedPluginFile();
    void handleFileImport(file);
  }, [clearPendingDroppedPluginFile, handleFileImport, pendingDroppedPluginFile]);

  useEffect(() => {
    if (!externalDraft || lastDraftNonceRef.current === externalDraft.nonce) return;
    lastDraftNonceRef.current = externalDraft.nonce;
    const { bundle } = externalDraft;
    const nextSample =
      bundle.sampleInput ?? t("ui_plugins.scaffolder_test_sample");
    setManifestJson(JSON.stringify(bundle.manifest, null, 2));
    setCode(bundle.code);
    setSampleInput(nextSample);
    setParseError(null);
    setPrSnippet(null);
    void inspectPluginBundle(
      { manifest: bundle.manifest, code: bundle.code, sampleInput: nextSample },
      officialRegistry.publicKeySpkiBase64
    ).then((res) => setInspection(res));
  }, [externalDraft, officialRegistry.publicKeySpkiBase64]);

  const handleGeneratePrJson = async () => {
    await handleComputeShaAndInspect(false);
    try {
      const parsed: unknown = JSON.parse(manifestJson);
      const integrity = await computeIntegrityDigest(code);
      const updated = { ...(parsed as Record<string, unknown>), integrity };
      const res = await inspectPluginBundle(
        { manifest: updated, code, sampleInput },
        officialRegistry.publicKeySpkiBase64
      );
      setInspection(res);
      if (!res.bundle || !res.valid) {
        showToast(
          t("ui_plugins.corrija_os_erros_de_validacao_antes_de_ger"),
          res.manifestErrors[0] ?? t("ui_plugins.check_manifest_audit"),
          "error"
        );
        return;
      }
      const snippet = await buildCommunityPrSubmissionJson(res.bundle);
      setPrSnippet(snippet);
      showToast(
        t("ui_plugins.json_para_pull_request_gerado"),
        t("ui_plugins.adicione_a_entrada_em_registry_plugins_ind"),
        "success"
      );
    } catch (err) {
      setParseError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDownloadBundle = async () => {
    try {
      const parsed: unknown = JSON.parse(manifestJson);
      const integrity = await computeIntegrityDigest(code);
      const updated: Record<string, unknown> = {
        ...(parsed as Record<string, unknown>),
        integrity,
      };
      const payload = JSON.stringify({ manifest: updated, code, sampleInput }, null, 2);
      const id =
        typeof updated.id === "string" && updated.id.trim()
          ? updated.id.trim()
          : "meu-plugin.hibi";
      const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${id}.hibi-plugin.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      showToast(t("ui_plugins.manifesto_json_invalido_para_exportar"), undefined, "error");
    }
  };

  return (
    <div className="space-y-4">
      {/* Top action strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
            {t("ui_plugins.instalacao_lado_a_lado_sideload_preparador")} </h3>
          <p className="text-xs text-[var(--hibi-text-muted)]">
            {t("ui_plugins.desenvolva_audite_e_instale_plugins_localm")} <span className="font-mono">registry/plugins/index.json</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.hibi-plugin.json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFileImport(f);
              e.currentTarget.value = "";
            }}
          />
          <Button
            size="sm"
            variant="secondary"
            onClick={() => fileInputRef.current?.click()}
            className="whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{t("ui_plugins.importar_hibi_plugin_json")}</span>
          </Button>
          {onOpenScaffolder ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={onOpenScaffolder}
              data-testid="sideload-open-scaffolder-btn"
              className="whitespace-nowrap"
            >
              <Wand2 className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
              <span>{t("ui_plugins.gerar_projeto_scaffold")}</span>
            </Button>
          ) : null}
          {SIDELOAD_STARTER_TEMPLATES.map((tpl) => (
            <Button
              key={tpl.id}
              size="sm"
              variant="ghost"
              onClick={() => void loadTemplate(tpl.id)}
              data-testid={`load-template-${tpl.id}`}
              className="whitespace-nowrap"
            >
              <FileCode2 className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
              <span>{getLocalizedSideloadStarterLabel(tpl.id, tpl.label)}</span>
            </Button>
          ))}
        </div>
      </div>

      {pluginPolicy.restrictedMode ? (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <span>
            <strong>{t("ui_plugins.modo_restrito_esta_ativo")}</strong> {t("ui_plugins.voce_pode_editar_auditar_e_gerar_o_json_pa")} </span>
        </div>
      ) : null}

      {/* Dual editor: Manifest JSON + Plugin JS Source */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex flex-col space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="sideload-manifest-json"
              className="text-xs font-semibold text-[var(--hibi-text)]"
            >
              {t("ui_plugins.manifesto_hibi_plugin_manifest_v1")} </label>
            <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
              {t("ui_plugins.sha_256_calculado_automaticamente")} </span>
          </div>
          <textarea
            id="sideload-manifest-json"
            value={manifestJson}
            onChange={(e) => setManifestJson(e.target.value)}
            rows={15}
            spellCheck={false}
            className="hibi-scroll w-full rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div className="flex flex-col space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="sideload-plugin-code"
              className="text-xs font-semibold text-[var(--hibi-text)]"
            >
              {t("ui_plugins.codigo_do_plugin_javascript_isolado_em_wor")} </label>
            <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
              {t("ui_plugins.ontransform_onpreprocess_onpostprocess_onc")} </span>
          </div>
          <textarea
            id="sideload-plugin-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            rows={11}
            spellCheck={false}
            className="hibi-scroll w-full rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
          <label
            htmlFor="sideload-sample-input"
            className="pt-1 text-[11px] font-medium text-[var(--hibi-text-muted)]"
          >
            {t("ui_plugins.texto_de_exemplo_para_o_sandbox_runner")} </label>
          <input
            id="sideload-sample-input"
            type="text"
            value={sampleInput}
            onChange={(e) => setSampleInput(e.target.value)}
            className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>
      </div>

      {/* Action Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void handleComputeShaAndInspect(false)}
            data-testid="sideload-audit-btn"
          >
            <Wand2 className="h-3.5 w-3.5" />
            <span>{t("ui_plugins.auditar_calcular_sha_256")}</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void handleDownloadBundle()}>
            <Download className="h-3.5 w-3.5" />
            <span>{t("ui_plugins.exportar_hibi_plugin_json")}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void handleGeneratePrJson()}
            data-testid="sideload-generate-pr-btn"
          >
            <GitPullRequest className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
            <span>{t("ui_plugins.gerar_json_para_pr_da_loja")}</span>
          </Button>
        </div>

        <Button
          size="sm"
          variant="primary"
          disabled={pluginPolicy.restrictedMode}
          onClick={() => void handleComputeShaAndInspect(true)}
          data-testid="sideload-install-btn"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>{t("ui_plugins.revisar_instalar_lado_a_lado")}</span>
        </Button>
      </div>

      {/* Parse / Validation Results */}
      {parseError ? (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-300">
          {parseError}
        </div>
      ) : null}

      {inspection ? (
        <div
          data-testid="sideload-inspection-report"
          className="space-y-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              {inspection.valid ? (
                <>
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  <span className="text-emerald-400">
                    {t("ui_plugins.pacote_valido_e_pronto_para_instalar_lado_")} </span>
                </>
              ) : (
                <>
                  <XCircle className="h-4 w-4 text-rose-400" />
                  <span className="text-rose-400">{t("ui_plugins.foram_encontrados_problemas_no_pacote")}</span>
                </>
              )}
            </div>
            {inspection.verification ? (
              <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                {inspection.verification.trustTier === "verified"
                  ? t("ui_plugins.verificado_oficial")
                  : t("ui_plugins.lado_a_lado_nao_assinado")}
              </span>
            ) : null}
          </div>

          {inspection.manifestErrors.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-rose-300">
              {inspection.manifestErrors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          ) : null}

          {inspection.compatibility && !inspection.compatibility.compatible ? (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-rose-300">
              {inspection.compatibility.reasons.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          ) : null}

          {inspection.staticAudit.findings.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-amber-300">
              {inspection.staticAudit.findings.map((f, i) => (
                <li key={i}>
                  [{f.severity.toUpperCase()}] {f.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* PR JSON Preview */}
      {prSnippet ? (
        <div className="space-y-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-[var(--hibi-text)]">
                {t("ui_plugins.entrada_pronta_para_pull_request_registry_")} </h4>
              <p className="text-[11px] text-[var(--hibi-text-muted)]">
                {t("ui_plugins.cole_este_objeto_no_array")} <span className="font-mono">plugins</span>{t("ui_plugins.rode")}{" "}
                <span className="font-mono">{t("ui_plugins.node_scripts_validate_plugin_registry_mjs")}</span> {t("ui_plugins.e_abra_seu_pr_no_github")} </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void invoke("set_clipboard", { text: prSnippet }).catch(() => {});
                showToast(t("ui_plugins.json_do_pr_copiado"), undefined, "success");
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{t("ui_plugins.copiar_json")}</span>
            </Button>
          </div>
          <pre
            data-testid="pr-json-output"
            className="hibi-scroll max-h-60 overflow-auto rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--hibi-text)]"
          >
            {prSnippet}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
