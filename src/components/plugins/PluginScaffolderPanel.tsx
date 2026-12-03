import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  FolderTree,
  Play,
  Terminal,
  Wand2,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import {
  ALL_PLUGIN_HOOKS,
  type PluginCategory,
  type PluginHookName,
  type PluginPackageBundle,
} from "@/lib/plugins/pluginTypes";
import {
  DEFAULT_PLUGIN_SCAFFOLD_OPTIONS,
  deriveLeastPrivilegePermissions,
  exportScaffoldToZipBlob,
  generatePluginScaffold,
  type PluginScaffoldLanguage,
  type PluginScaffoldOptions,
  type ScaffoldedPluginProject,
} from "@/lib/plugins/pluginScaffolder";
import { Button } from "@/components/ui/Button";
import { invoke } from "@/lib/tauri";
import { useI18n } from "@/lib/i18n/useI18n";

const HOOK_META: Record<
  PluginHookName,
  { fnName: string; shortLabelKey: string; hintKey: string }
> = {
  transform: {
    fnName: "onTransform",
    shortLabelKey: "ui_plugins.hook_transform_label",
    hintKey: "ui_plugins.hook_transform_hint",
  },
  preprocess: {
    fnName: "onPreProcess",
    shortLabelKey: "ui_plugins.hook_preprocess_label",
    hintKey: "ui_plugins.hook_preprocess_hint",
  },
  postprocess: {
    fnName: "onPostProcess",
    shortLabelKey: "ui_plugins.hook_postprocess_label",
    hintKey: "ui_plugins.hook_postprocess_hint",
  },
  command: {
    fnName: "onCommand",
    shortLabelKey: "ui_plugins.hook_command_label",
    hintKey: "ui_plugins.hook_command_hint",
  },
  tts: {
    fnName: "onTTS",
    shortLabelKey: "ui_plugins.hook_tts_label",
    hintKey: "ui_plugins.hook_tts_hint",
  },
  ocr: {
    fnName: "onOCR",
    shortLabelKey: "ui_plugins.hook_ocr_label",
    hintKey: "ui_plugins.hook_ocr_hint",
  },
};

const CATEGORY_OPTIONS: PluginCategory[] = [
  "translation",
  "formatting",
  "language",
  "productivity",
  "developer",
  "accessibility",
];

export function PluginScaffolderPanel({
  sdkTypes,
  onOpenInSideload,
}: {
  sdkTypes: string;
  onOpenInSideload?: (bundle: PluginPackageBundle) => void;
}) {
  const { t } = useI18n();
  const showToast = useHibiStore((s) => s.showToast);

  const [options, setOptions] = useState<PluginScaffoldOptions>(() => ({
    ...DEFAULT_PLUGIN_SCAFFOLD_OPTIONS,
  }));
  const [project, setProject] = useState<ScaffoldedPluginProject | null>(null);
  const [activeFilePath, setActiveFilePath] = useState<string>("src/index.ts");
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  const derivedPermissions = useMemo(
    () => deriveLeastPrivilegePermissions(options),
    [options]
  );

  useEffect(() => {
    let cancelled = false;
    void generatePluginScaffold(options, sdkTypes).then((generated) => {
      if (cancelled) return;
      setProject(generated);
      setActiveFilePath((prev) =>
        generated.files.some((f) => f.path === prev)
          ? prev
          : (generated.files.find((f) => f.path.startsWith("src/"))?.path ??
            generated.files[0]?.path ??
            "")
      );
    });
    return () => {
      cancelled = true;
    };
  }, [options, sdkTypes]);

  const activeFile = useMemo(
    () => project?.files.find((f) => f.path === activeFilePath) ?? project?.files[0] ?? null,
    [activeFilePath, project]
  );

  const toggleHook = (hook: PluginHookName) => {
    setOptions((prev) => {
      const exists = prev.hooks.includes(hook);
      if (exists && prev.hooks.length === 1) {
        return prev;
      }
      const nextHooks = exists
        ? prev.hooks.filter((h) => h !== hook)
        : [...prev.hooks, hook];
      return { ...prev, hooks: nextHooks };
    });
  };

  const setLanguage = (language: PluginScaffoldLanguage) => {
    setOptions((prev) => ({ ...prev, language }));
  };

  const handleDownloadZip = async () => {
    if (!project || downloadingZip) return;
    setDownloadingZip(true);
    try {
      const blob = await exportScaffoldToZipBlob(project);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${project.folderName}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(
        t("ui_plugins.projeto_de_plugin_baixado_zip"),
        t("ui_plugins.arquivos_incluindo_sdk_d_ts_e_testes_unita", { v1: project.files.length }),
        "success"
      );
    } catch (err) {
      showToast(
        t("ui_plugins.falha_ao_gerar_arquivo_zip"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleCopyCli = () => {
    if (!project) return;
    void invoke("set_clipboard", { text: project.cliCommand }).catch(() => {});
    setCopiedCli(true);
    showToast(t("ui_plugins.comando_cli_copiado"), undefined, "success");
    window.setTimeout(() => setCopiedCli(false), 1800);
  };

  const handleLoadInSideload = () => {
    if (!project || !onOpenInSideload) return;
    onOpenInSideload(project.bundle);
    showToast(
      t("ui_plugins.projeto_carregado_no_editor_sideload"),
      t("ui_plugins.manifesto_sha_256_e_codigo_de_prontos_para", { pluginId: project.pluginId }),
      "success"
    );
  };

  return (
    <div data-testid="plugin-scaffolder-panel" className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--hibi-border)] pb-3">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--hibi-text)]">
            <Wand2 className="h-4 w-4 text-[var(--hibi-accent-text)]" />
            <span>{t("ui_plugins.gerador_de_projeto_de_plugin_scaffolding")}</span>
          </h3>
          <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
            {t("ui_plugins.gere_um_repositorio_inicial_completo_com_s")} <code className="font-mono text-[11px]">.d.ts</code>{t("ui_plugins.manifesto_sha_256_permissoes_minimas_autom")} <code className="font-mono text-[11px]">node:test</code>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenInSideload ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={!project}
              onClick={handleLoadInSideload}
              data-testid="scaffold-open-sideload-btn"
            >
              <Play className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
              <span>{t("ui_plugins.carregar_no_editor_sideload")}</span>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="primary"
            disabled={!project || downloadingZip}
            onClick={() => void handleDownloadZip()}
            data-testid="scaffold-download-zip-btn"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{downloadingZip ? t("ui_plugins.compactando") : t("ui_plugins.baixar_projeto_zip")}</span>
          </Button>
        </div>
      </div>

      {/* Metadata & Language Form */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor="scaffold-plugin-id"
            className="block text-[11px] font-medium text-[var(--hibi-text-muted)]"
          >
            {t("ui_plugins.id_do_plugin_reverse_dns")} </label>
          <input
            id="scaffold-plugin-id"
            data-testid="scaffold-input-id"
            type="text"
            value={options.id}
            onChange={(e) => setOptions((p) => ({ ...p, id: e.target.value }))}
            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="scaffold-plugin-name"
            className="block text-[11px] font-medium text-[var(--hibi-text-muted)]"
          >
            {t("ui_plugins.nome_exibido")} </label>
          <input
            id="scaffold-plugin-name"
            data-testid="scaffold-input-name"
            type="text"
            value={options.name}
            onChange={(e) => setOptions((p) => ({ ...p, name: e.target.value }))}
            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div className="space-y-1 md:col-span-2">
          <label
            htmlFor="scaffold-plugin-desc"
            className="block text-[11px] font-medium text-[var(--hibi-text-muted)]"
          >
            {t("ui_plugins.descricao")} </label>
          <input
            id="scaffold-plugin-desc"
            type="text"
            value={options.description}
            onChange={(e) => setOptions((p) => ({ ...p, description: e.target.value }))}
            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="scaffold-plugin-author"
            className="block text-[11px] font-medium text-[var(--hibi-text-muted)]"
          >
            {t("ui_plugins.autor_organizacao")} </label>
          <input
            id="scaffold-plugin-author"
            type="text"
            value={options.authorName}
            onChange={(e) => setOptions((p) => ({ ...p, authorName: e.target.value }))}
            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label
              htmlFor="scaffold-plugin-category"
              className="block text-[11px] font-medium text-[var(--hibi-text-muted)]"
            >
              {t("ui_plugins.categoria")} </label>
            <select
              id="scaffold-plugin-category"
              value={options.category}
              onChange={(e) =>
                setOptions((p) => ({ ...p, category: e.target.value as PluginCategory }))
              }
              className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            >
              {CATEGORY_OPTIONS.map((cat) => (
                <option key={cat} value={cat}>
                  {t(`ui_plugins.cat_${cat}`)}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--hibi-text-muted)]">
              {t("ui_plugins.linguagem")} </span>
            <div className="grid h-8 grid-cols-2 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5">
              <button
                type="button"
                data-testid="scaffold-lang-ts"
                onClick={() => setLanguage("typescript")}
                className={`cursor-pointer rounded-md text-xs font-medium transition-colors ${
                  options.language === "typescript"
                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                TypeScript
              </button>
              <button
                type="button"
                data-testid="scaffold-lang-js"
                onClick={() => setLanguage("javascript")}
                className={`cursor-pointer rounded-md text-xs font-medium transition-colors ${
                  options.language === "javascript"
                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                JavaScript
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Hooks selector */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
            {t("ui_plugins.ganchos_de_ciclo_de_vida")}{options.hooks.length}/6)
          </span>
          <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
            {t("ui_plugins.permissoes_derivadas")} {derivedPermissions.join(", ")}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {ALL_PLUGIN_HOOKS.map((hook) => {
            const active = options.hooks.includes(hook);
            const meta = HOOK_META[hook];
            return (
              <button
                key={hook}
                type="button"
                data-testid={`scaffold-hook-${hook}`}
                aria-pressed={active}
                onClick={() => toggleHook(hook)}
                className={`flex cursor-pointer flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                  active
                    ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                    : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-mono text-[11.5px] font-semibold">{meta.fnName}</span>
                  <span className="text-[10.5px] opacity-80">{t(meta.shortLabelKey)}</span>
                </div>
                <span className="text-[10.5px] leading-snug opacity-75">{t(meta.hintKey)}</span>
              </button>
            );
          })}
        </div>

        {/* Optional capabilities */}
        <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-[var(--hibi-text-muted)]">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={Boolean(options.includeToast)}
              onChange={(e) => setOptions((p) => ({ ...p, includeToast: e.target.checked }))}
              className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
            />
            <span>
              {t("ui_plugins.notificacoes")}<code className="font-mono text-[11px]">ui.toast</code>)
            </span>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={Boolean(options.includeStorage)}
              onChange={(e) => setOptions((p) => ({ ...p, includeStorage: e.target.checked }))}
              className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
            />
            <span>
              {t("ui_plugins.cofre_isolado")}<code className="font-mono text-[11px]">storage.local</code>)
            </span>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={Boolean(options.includeClipboard)}
              onChange={(e) => setOptions((p) => ({ ...p, includeClipboard: e.target.checked }))}
              className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
            />
            <span>
              {t("ui_plugins.clipboard")}<code className="font-mono text-[11px]">clipboard.write</code>)
            </span>
          </label>
        </div>
      </div>

      {/* CLI Command Bar */}
      {project ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-[var(--hibi-text)]">
            <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
            <code data-testid="scaffold-cli-command" className="truncate">
              {project.cliCommand}
            </code>
          </div>
          <Button size="sm" variant="ghost" onClick={handleCopyCli} className="shrink-0">
            {copiedCli ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copiedCli ? t("services_mgr.btn_copied") : t("ui_plugins.copiar_cli")}</span>
          </Button>
        </div>
      ) : null}

      {/* File Tree + Live Code Preview */}
      {project && activeFile ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[210px_1fr]">
          <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2">
            <div className="mb-1.5 flex items-center gap-1.5 px-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
              <FolderTree className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
              <span className="truncate">{project.folderName}/</span>
            </div>
            <div className="space-y-0.5">
              {project.files.map((file) => {
                const isSelected = file.path === activeFile.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    data-testid={`scaffold-file-${file.path}`}
                    onClick={() => setActiveFilePath(file.path)}
                    className={`flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left font-mono text-[11px] transition-colors ${
                      isSelected
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {file.path.endsWith(".ts") || file.path.endsWith(".js") ? (
                      <Code2 className="h-3 w-3 shrink-0" />
                    ) : (
                      <FileCode2 className="h-3 w-3 shrink-0" />
                    )}
                    <span className="truncate">{file.path}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex min-w-0 flex-col rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--hibi-border)] px-3 py-1.5">
              <span className="truncate font-mono text-[11px] font-medium text-[var(--hibi-text)]">
                {activeFile.path}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void invoke("set_clipboard", { text: activeFile.content }).catch(() => {});
                  showToast(t("ui_plugins.arquivo_copiado"), activeFile.path, "success");
                }}
              >
                <Copy className="h-3 w-3" />
                <span>{t("ui_plugins.copiar_arquivo")}</span>
              </Button>
            </div>
            <pre
              data-testid="scaffold-file-preview"
              className="hibi-scroll max-h-72 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-[var(--hibi-text)]"
            >
              <code>{activeFile.content}</code>
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}
