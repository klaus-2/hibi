import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  GitPullRequest,
  Lock,
  Play,
  Puzzle,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { checkPluginCompatibility } from "@/lib/plugins/pluginCrypto";
import {
  HIBI_PLUGIN_API_VERSION,
  getLocalizedPluginMeta,
  getLocalizedPluginPermissionMeta,
  type InstalledPluginRecord,
  type OfficialRegistryEntry,
  type PluginCategory,
  type PluginPackageBundle,
} from "@/lib/plugins/pluginTypes";
import { openExternalUrl } from "@/lib/tauri";
import { isSafeExternalHref } from "@/lib/githubUpdater";
import { PluginApprovalModal } from "@/components/plugins/PluginApprovalModal";
import { PluginSandboxRunnerModal } from "@/components/plugins/PluginSandboxRunnerModal";
import { PluginSideloadPanel } from "@/components/plugins/PluginSideloadPanel";
import { PluginDocsViewer } from "@/components/plugins/PluginDocsViewer";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

type PluginsSubTab = "store" | "installed" | "sideload" | "docs";

const CATEGORY_FILTER_OPTIONS: Array<{ id: "all" | PluginCategory; labelKey: string }> = [
  { id: "all", labelKey: "common.all" },
  { id: "translation", labelKey: "ui_plugins.cat_translation" },
  { id: "formatting", labelKey: "ui_plugins.cat_formatting" },
  { id: "language", labelKey: "ui_plugins.cat_language" },
  { id: "productivity", labelKey: "ui_plugins.cat_productivity" },
  { id: "developer", labelKey: "ui_plugins.cat_developer" },
  { id: "accessibility", labelKey: "ui_plugins.cat_accessibility" },
];

export function PluginsView() {
  const { t } = useI18n();
  const officialRegistry = useHibiStore((s) => s.officialRegistry);
  const registryLoading = useHibiStore((s) => s.registryLoading);
  const registryNote = useHibiStore((s) => s.registryNote);
  const refreshOfficialRegistry = useHibiStore((s) => s.refreshOfficialRegistry);
  const installedPlugins = useHibiStore((s) => s.installedPlugins);
  const pluginPolicy = useHibiStore((s) => s.pluginPolicy);
  const updatePluginPolicy = useHibiStore((s) => s.updatePluginPolicy);
  const openPluginInstallDialog = useHibiStore((s) => s.openPluginInstallDialog);
  const uninstallPlugin = useHibiStore((s) => s.uninstallPlugin);
  const togglePluginEnabled = useHibiStore((s) => s.togglePluginEnabled);
  const togglePluginPermission = useHibiStore((s) => s.togglePluginPermission);
  const updatePluginSetting = useHibiStore((s) => s.updatePluginSetting);
  const showToast = useHibiStore((s) => s.showToast);
  const pendingDroppedPluginFile = useHibiStore((s) => s.pendingDroppedPluginFile);

  const [subTab, setSubTab] = useState<PluginsSubTab>("store");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<"all" | PluginCategory>("all");
  const [expandedInstalledId, setExpandedInstalledId] = useState<string | null>(null);
  const [runnerPluginId, setRunnerPluginId] = useState<string | null>(null);
  const [sideloadDraft, setSideloadDraft] = useState<{
    bundle: PluginPackageBundle;
    nonce: number;
  } | null>(null);
  const [docsInitialSlug, setDocsInitialSlug] = useState<string | null>(null);

  useEffect(() => {
    void refreshOfficialRegistry({ syncGithub: false });
  }, [refreshOfficialRegistry]);

  useEffect(() => {
    if (pendingDroppedPluginFile) {
      setSubTab("sideload");
    }
  }, [pendingDroppedPluginFile]);

  const installedById = useMemo(() => {
    const map = new Map<string, InstalledPluginRecord>();
    for (const p of installedPlugins) map.set(p.id, p);
    return map;
  }, [installedPlugins]);

  const filteredStorePlugins = useMemo(() => {
    const q = search.trim().toLowerCase();
    return officialRegistry.plugins.filter((entry) => {
      if (category !== "all" && entry.manifest.category !== category) return false;
      if (!q) return true;
      const localized = getLocalizedPluginMeta(entry.manifest, t);
      return (
        localized.name.toLowerCase().includes(q) ||
        localized.description.toLowerCase().includes(q) ||
        entry.manifest.name.toLowerCase().includes(q) ||
        entry.manifest.id.toLowerCase().includes(q) ||
        entry.manifest.description.toLowerCase().includes(q) ||
        entry.manifest.tags.some((tag) => tag.toLowerCase().includes(q)) ||
        entry.manifest.author.name.toLowerCase().includes(q)
      );
    });
  }, [category, officialRegistry.plugins, search, t]);

  const activeRunnerPlugin = useMemo(
    () => (runnerPluginId ? installedPlugins.find((p) => p.id === runnerPluginId) ?? null : null),
    [installedPlugins, runnerPluginId]
  );

  const verifiedCount = installedPlugins.filter((p) => p.trustTier === "verified").length;
  const sideloadedCount = installedPlugins.filter((p) => p.trustTier === "sideloaded").length;

  const handleToggleRestrictedMode = () => {
    const next = !pluginPolicy.restrictedMode;
    updatePluginPolicy({ restrictedMode: next });
    showToast(
      next ? t("ui_plugins.modo_restrito_ativado") : t("ui_plugins.modo_restrito_desativado"),
      next
        ? t("ui_plugins.somente_plugins_verificados_oficiais_ed255")
        : t("ui_plugins.plugins_lado_a_lado_sideload_tambem_podem_"),
      next ? "info" : "success"
    );
  };

  const handleInstallStoreEntry = (entry: OfficialRegistryEntry) => {
    openPluginInstallDialog(
      {
        manifest: entry.manifest,
        code: entry.code,
        sampleInput: entry.sampleInput,
      },
      "official-store"
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--hibi-bg)]">
      {/* Top Header */}
      <header className="shrink-0 border-b border-[var(--hibi-border)] px-5 py-4">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2.5">
              <Puzzle className="h-5 w-5 shrink-0 text-[var(--hibi-accent-text)]" />
              <h1 className="text-base font-semibold tracking-tight text-[var(--hibi-text)]">
                {t("plugins.title")}
              </h1>
            </div>
            <p className="text-xs text-[var(--hibi-text-muted)]">
              {t("plugins.subtitle")} {t("ui_plugins.api_v")}{HIBI_PLUGIN_API_VERSION} ({verifiedCount}/{sideloadedCount})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={pluginPolicy.restrictedMode ? "accentSoft" : "secondary"}
              aria-pressed={pluginPolicy.restrictedMode}
              onClick={handleToggleRestrictedMode}
              data-testid="toggle-restricted-mode"
              className="whitespace-nowrap"
              title={t("ui_plugins.ed25519_restricted_mode")}
            >
              <Lock className="h-3.5 w-3.5" />
              <span>
                Ed25519: {pluginPolicy.restrictedMode ? t("common.active") : t("common.off")}
              </span>
            </Button>

            <Button
              size="sm"
              variant="secondary"
              disabled={registryLoading}
              onClick={() => void refreshOfficialRegistry({ syncGithub: true })}
              data-testid="refresh-plugin-registry"
              className="whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${registryLoading ? "animate-spin" : ""}`} />
              <span>{t("common.retry")}</span>
            </Button>
          </div>
        </div>

        {/* Sub-navigation Tabs */}
        <div className="mx-auto mt-3.5 flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div role="tablist" aria-label={t("plugins.title")} className="flex flex-wrap items-center gap-1.5">
            {(
              [
                {
                  id: "store" as const,
                  label: `${t("plugins.tab_store")} (${officialRegistry.plugins.length})`,
                  icon: ShieldCheck,
                },
                {
                  id: "installed" as const,
                  label: `${t("plugins.tab_installed")} (${installedPlugins.length})`,
                  icon: Settings2,
                },
                {
                  id: "sideload" as const,
                  label: t("plugins.tab_sideload"),
                  icon: Upload,
                },
                {
                  id: "docs" as const,
                  label: t("plugins.tab_docs"),
                  icon: BookOpen,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = subTab === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => setSubTab(tab.id)}
                  data-testid={`plugins-tab-${tab.id}`}
                  className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {registryNote ? (
            <span className="text-[11px] text-[var(--hibi-text-muted)]">{registryNote}</span>
          ) : null}
        </div>
      </header>

      {/* Scrollable Workspace Body */}
      <div className="hibi-scroll min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="mx-auto max-w-6xl">
          {/* 1. OFFICIAL STORE TAB */}
          {subTab === "store" ? (
            <div className="space-y-4">
              {/* Search & Category Filter Row */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative min-w-[240px] flex-1 max-w-md">
                  <Search className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("ui_plugins.buscar_plugin_oficial_por_nome_tag_autor_o")}
                    aria-label={t("ui_plugins.buscar_plugins_na_loja_oficial")}
                    className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] py-1.5 ps-9 pe-3 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/75 outline-none focus:border-[var(--hibi-accent)]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  {CATEGORY_FILTER_OPTIONS.map((opt) => {
                    const active = category === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setCategory(opt.id)}
                        className={`cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          active
                            ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                            : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        {t(opt.labelKey)}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Community PR Contribution Banner */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <GitPullRequest className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-semibold text-[var(--hibi-text)]">
                      {t("ui_plugins.envie_seu_plugin_para_a_loja_oficial_via_p")} </div>
                    <p className="text-[11.5px] text-[var(--hibi-text-muted)]">
                      {t("ui_plugins.todos_os_plugins_oficiais_sao_auditados_no")} </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setSubTab("docs")}>
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>{t("ui_plugins.ler_guia_de_pr")}</span>
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setSubTab("sideload")}>
                    <Upload className="h-3.5 w-3.5" />
                    <span>{t("ui_plugins.criar_gerar_pr")}</span>
                  </Button>
                </div>
              </div>

              {/* Official Verified Catalog Grid */}
              {filteredStorePlugins.length === 0 ? (
                <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-8 text-center text-xs text-[var(--hibi-text-muted)]">
                  {t("ui_plugins.nenhum_plugin_oficial_encontrado_para_este")} </div>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                  {filteredStorePlugins.map((entry) => {
                    const m = entry.manifest;
                    const localized = getLocalizedPluginMeta(m, t);
                    const installed = installedById.get(m.id);
                    const compat = checkPluginCompatibility(m);
                    return (
                      <article
                        key={m.id}
                        data-testid={`store-card-${m.id}`}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 transition-colors hover:border-[var(--hibi-border-strong)]"
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <h2 className="truncate text-sm font-semibold text-[var(--hibi-text)]">
                                {localized.name}
                              </h2>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
                                <span className="inline-flex items-center gap-1 font-medium text-emerald-400">
                                  <ShieldCheck className="h-3.5 w-3.5" />
                                  {t("ui_plugins.verificado_oficial")} </span>
                                <span>·</span>
                                <span className="font-mono">v{m.version}</span>
                                <span>·</span>
                                <span>{t(`ui_plugins.cat_${m.category}`)}</span>
                                {entry.prNumber ? (
                                  <>
                                    <span>·</span>
                                    <span className="font-mono">PR #{entry.prNumber}</span>
                                  </>
                                ) : null}
                              </div>
                            </div>
                          </div>

                          <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                            {localized.description}
                          </p>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10.5px] text-[var(--hibi-text-muted)]/90">
                            <span>{t("ui_plugins.por_autor", { author: m.author.name })}</span>
                            <span>·</span>
                            <span>{m.permissions.length} {t("ui_plugins.permissao_oes")}</span>
                            <span>·</span>
                            <span>API {m.apiVersion}</span>
                            <span>·</span>
                            <span className={compat.compatible ? "text-emerald-400" : "text-rose-400"}>
                              {compat.compatible ? t("ui_plugins.compativel") : t("ui_plugins.incompativel")}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hibi-border)] pt-3">
                          <div className="flex items-center gap-2">
                            {m.repository && isSafeExternalHref(m.repository) ? (
                              <button
                                type="button"
                                onClick={() => void openExternalUrl(m.repository ?? "")}
                                className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-accent-text)]"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>{t("ui_plugins.codigo_fonte")}</span>
                              </button>
                            ) : (
                              <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                                {m.id}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {installed ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => setRunnerPluginId(installed.id)}
                                  data-testid={`test-plugin-${m.id}`}
                                >
                                  <Play className="h-3.5 w-3.5" />
                                  <span>{t("services_mgr.btn_test")}</span>
                                </Button>
                                <span className="inline-flex items-center gap-1 px-2 text-xs font-medium text-emerald-400">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {t("ui_plugins.instalado")} </span>
                              </>
                            ) : (
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={!compat.compatible}
                                onClick={() => handleInstallStoreEntry(entry)}
                                data-testid={`install-plugin-${m.id}`}
                              >
                                <Download className="h-3.5 w-3.5" />
                                <span>{t("ui_plugins.instalar")}</span>
                              </Button>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          {/* 2. INSTALLED PLUGINS TAB */}
          {subTab === "installed" ? (
            <div className="space-y-3.5">
              {installedPlugins.length === 0 ? (
                <div className="space-y-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-8 text-center">
                  <p className="text-sm font-medium text-[var(--hibi-text)]">
                    {t("ui_plugins.nenhum_plugin_instalado_ainda")} </p>
                  <p className="mx-auto max-w-md text-xs text-[var(--hibi-text-muted)]">
                    {t("ui_plugins.instale_extensoes_verificadas_em_runtime_n")} </p>
                  <div className="flex justify-center gap-2 pt-1">
                    <Button size="sm" variant="primary" onClick={() => setSubTab("store")}>
                      {t("ui_plugins.explorar_loja_oficial")} </Button>
                    <Button size="sm" variant="secondary" onClick={() => setSubTab("sideload")}>
                      {t("ui_plugins.instalar_lado_a_lado")} </Button>
                  </div>
                </div>
              ) : (
                installedPlugins.map((plugin) => {
                  const localized = getLocalizedPluginMeta(plugin.manifest, t);
                  const isVerified = plugin.trustTier === "verified";
                  const blockedByRestricted = pluginPolicy.restrictedMode && !isVerified;
                  const expanded = expandedInstalledId === plugin.id;

                  return (
                    <article
                      key={plugin.id}
                      data-testid={`installed-card-${plugin.id}`}
                      className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                              {localized.name}
                            </h3>
                            <span className="font-mono text-[11px] text-[var(--hibi-text-muted)]">
                              v{plugin.manifest.version}
                            </span>
                            {isVerified ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                {t("ui_plugins.verificado_oficial")} </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400">
                                <ShieldAlert className="h-3.5 w-3.5" />
                                {t("ui_plugins.lado_a_lado_nao_verificado")} </span>
                            )}
                            {blockedByRestricted ? (
                              <span className="text-[11px] font-semibold text-rose-400">
                                {t("ui_plugins.bloqueado_pelo_modo_restrito")} </span>
                            ) : null}
                          </div>

                          <p className="text-xs text-[var(--hibi-text-muted)]">
                            {localized.description}
                          </p>

                          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                            <span>{plugin.id}</span>
                            <span>·</span>
                            <span>
                              {plugin.grantedPermissions.length}/{plugin.manifest.permissions.length}{" "}
                              {t("ui_plugins.permissoes_concedidas")} </span>
                            {typeof plugin.lastRunMs === "number" ? (
                              <>
                                <span>·</span>
                                <span>{t("ui_plugins.ultima_execucao")} {plugin.lastRunMs} ms</span>
                              </>
                            ) : null}
                            {plugin.lastError ? (
                              <>
                                <span>·</span>
                                <span className="text-rose-400">{t("ui_plugins.ultimo_erro")} {plugin.lastError}</span>
                              </>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            size="sm"
                            variant={plugin.enabled ? "accentSoft" : "secondary"}
                            aria-pressed={plugin.enabled}
                            onClick={() => togglePluginEnabled(plugin.id)}
                          >
                            {plugin.enabled ? t("i18n.active_badge") : t("ui_plugins.desativado")}
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setRunnerPluginId(plugin.id)}
                            data-testid={`sandbox-open-${plugin.id}`}
                          >
                            <Play className="h-3.5 w-3.5" />
                            <span>{t("ui_plugins.testar_no_sandbox")}</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setExpandedInstalledId(expanded ? null : plugin.id)
                            }
                            aria-expanded={expanded}
                            data-testid={`manage-perms-${plugin.id}`}
                          >
                            <Settings2 className="h-3.5 w-3.5" />
                            <span>{t("ui_plugins.permissoes")}</span>
                            {expanded ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={t("ui_plugins.desinstalar", { name: localized.name })}
                            title={t("ui_plugins.desinstalar_plugin")}
                            onClick={() => uninstallPlugin(plugin.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                          </Button>
                        </div>
                      </div>

                      {/* Expandable Permissions & Settings Control Panel */}
                      {expanded ? (
                        <div className="mt-4 grid grid-cols-1 gap-4 border-t border-[var(--hibi-border)] pt-3.5 lg:grid-cols-2">
                          <div className="space-y-2">
                            <h4 className="text-xs font-semibold text-[var(--hibi-text)]">
                              {t("ui_plugins.permissoes_granulares_revogaveis_em_runtim")} </h4>
                            <div className="divide-y divide-[var(--hibi-border)] rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
                              {plugin.manifest.permissions.map((perm) => {
                                const meta = getLocalizedPluginPermissionMeta(perm, t);
                                const granted = plugin.grantedPermissions.includes(perm);
                                return (
                                  <label
                                    key={perm}
                                    className="flex cursor-pointer items-start gap-2.5 px-3 py-2 text-xs"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={granted}
                                      onChange={() => togglePluginPermission(plugin.id, perm)}
                                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--hibi-accent)]"
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-medium text-[var(--hibi-text)]">
                                          {meta.label}
                                        </span>
                                        <span className="font-mono text-[10px] text-[var(--hibi-text-muted)]">
                                          {perm}
                                        </span>
                                      </div>
                                      <p className="text-[11px] text-[var(--hibi-text-muted)]">
                                        {meta.description}
                                      </p>
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          </div>

                          <div className="space-y-2">
                            <h4 className="text-xs font-semibold text-[var(--hibi-text)]">
                              {t("ui_plugins.configuracoes_do_plugin_integridade")} </h4>
                            {(plugin.manifest.contributes?.settings?.length ?? 0) > 0 ? (
                              <div className="space-y-2.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] p-3">
                                {plugin.manifest.contributes?.settings?.map((field) => {
                                  const val = plugin.settings[field.key] ?? field.defaultValue;
                                  return (
                                    <div key={field.key} className="space-y-1">
                                      <label className="block text-xs font-medium text-[var(--hibi-text)]">
                                        {field.label}
                                      </label>
                                      {field.type === "boolean" ? (
                                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--hibi-text-muted)]">
                                          <input
                                            type="checkbox"
                                            checked={Boolean(val)}
                                            onChange={(e) =>
                                              updatePluginSetting(
                                                plugin.id,
                                                field.key,
                                                e.target.checked
                                              )
                                            }
                                            className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
                                          />
                                          <span>{field.description ?? t("common.enabled")}</span>
                                        </label>
                                      ) : field.type === "number" ? (
                                        <input
                                          type="number"
                                          value={Number(val)}
                                          onChange={(e) =>
                                            updatePluginSetting(
                                              plugin.id,
                                              field.key,
                                              Number(e.target.value)
                                            )
                                          }
                                          className="w-full rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-1 text-xs text-[var(--hibi-text)]"
                                        />
                                      ) : (
                                        <input
                                          type="text"
                                          value={String(val)}
                                          onChange={(e) =>
                                            updatePluginSetting(
                                              plugin.id,
                                              field.key,
                                              e.target.value
                                            )
                                          }
                                          className="w-full rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-1 text-xs text-[var(--hibi-text)]"
                                        />
                                      )}
                                      {field.description && field.type !== "boolean" ? (
                                        <p className="text-[10.5px] text-[var(--hibi-text-muted)]">
                                          {field.description}
                                        </p>
                                      ) : null}
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] p-3 text-xs text-[var(--hibi-text-muted)]">
                                {t("ui_plugins.este_plugin_nao_possui_configuracoes_extra")} </div>
                            )}

                            <div className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] p-3 font-mono text-[10.5px] text-[var(--hibi-text-muted)] space-y-1">
                              <div className="truncate">
                                SHA-256: {plugin.lastVerification.computedSha256}
                              </div>
                              <div>
                                {t("ui_plugins.verificacao")} {plugin.lastVerification.summary}
                              </div>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </article>
                  );
                })
              )}
            </div>
          ) : null}

          {/* 3. SIDELOAD PANEL TAB */}
          {subTab === "sideload" ? (
            <PluginSideloadPanel
              externalDraft={sideloadDraft}
              onOpenScaffolder={() => {
                setDocsInitialSlug("scaffold");
                setSubTab("docs");
              }}
            />
          ) : null}

          {/* 4. DOCUMENTATION & SDK TAB */}
          {subTab === "docs" ? (
            <PluginDocsViewer
              initialSlug={docsInitialSlug}
              onOpenScaffoldInSideload={(bundle) => {
                setSideloadDraft({ bundle, nonce: Date.now() });
                setSubTab("sideload");
              }}
            />
          ) : null}
        </div>
      </div>

      {/* Modals */}
      <PluginApprovalModal />
      <PluginSandboxRunnerModal
        plugin={activeRunnerPlugin}
        onClose={() => setRunnerPluginId(null)}
      />
    </div>
  );
}
