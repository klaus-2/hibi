import { useRef, useState } from "react";
import {
  Check,
  Columns2,
  Download,
  LayoutPanelTop,
  Plus,
  RotateCcw,
  Rows2,
  Trash2,
  Upload,
} from "lucide-react";
import { useHibiStore, selectOrderedTranslators } from "@/store/useHibiStore";
import {
  BUILT_IN_LAYOUT_PROFILES,
  SERVICE_SELECTOR_STYLE_META,
  getLocalizedLayoutProfileDesc,
  getLocalizedLayoutProfileName,
  getLocalizedSelectorStyleMeta,
  serializeProfilesExport,
} from "@/lib/layout/layoutPresets";
import type {
  PaneOrientation,
  ServiceSelectorPosition,
  ServiceSelectorStyle,
  SidebarMode,
  SplitRatio,
  WorkspaceLayoutConfig,
} from "@/lib/layout/layoutTypes";
import { ServiceDockBar } from "@/components/services/ServiceDockBar";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import type { ServiceMeta } from "@/types/hibi";
import { useI18n } from "@/lib/i18n/useI18n";

const FALLBACK_PREVIEW_SERVICES: ServiceMeta[] = [
  {
    id: 101,
    folder_name: "google",
    name: "Google",
    info: "Google Translate",
    capabilities: 1,
    icon_data_url: null,
    supported_languages: [],
    is_ai: false,
  },
  {
    id: 102,
    folder_name: "deepl",
    name: "DeepL",
    info: "DeepL Translator",
    capabilities: 1,
    icon_data_url: null,
    supported_languages: [],
    is_ai: false,
  },
  {
    id: 103,
    folder_name: "gemini",
    name: "Gemini",
    info: "Gemini AI",
    capabilities: 1,
    icon_data_url: null,
    supported_languages: [],
    is_ai: true,
    ai_model: "2.5-flash",
  },
  {
    id: 104,
    folder_name: "claude",
    name: "Claude",
    info: "Claude AI",
    capabilities: 1,
    icon_data_url: null,
    supported_languages: [],
    is_ai: true,
    ai_model: "sonnet",
  },
  {
    id: 105,
    folder_name: "bing",
    name: "Bing",
    info: "Microsoft Translator",
    capabilities: 1,
    icon_data_url: null,
    supported_languages: [],
    is_ai: false,
  },
  {
    id: 106,
    folder_name: "yandex",
    name: "Yandex",
    info: "Yandex Translate",
    capabilities: 1,
    icon_data_url: null,
    supported_languages: [],
    is_ai: false,
  },
];

function LayoutWireframePreview({ config }: { config: WorkspaceLayoutConfig }) {
  const isStacked = config.orientation === "stacked";
  const ratioCols =
    config.splitRatio === "60-40"
      ? "grid-cols-[3fr_2fr]"
      : config.splitRatio === "40-60"
        ? "grid-cols-[2fr_3fr]"
        : "grid-cols-2";
  const ratioRows =
    config.splitRatio === "60-40"
      ? "grid-rows-[3fr_2fr]"
      : config.splitRatio === "40-60"
        ? "grid-rows-[2fr_3fr]"
        : "grid-rows-2";

  return (
    <div className="flex h-20 w-full flex-col overflow-hidden rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
      {/* Top sidebar when sidebarMode === "top-bar" */}
      {config.sidebarMode === "top-bar" ? (
        <div className="flex h-2.5 items-center gap-1 border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-1.5">
          <span className="h-1 w-3 rounded-full bg-[var(--hibi-accent)]" />
          <span className="h-1 w-2.5 rounded-full bg-[var(--hibi-text-muted)]/40" />
          <span className="h-1 w-2.5 rounded-full bg-[var(--hibi-text-muted)]/40" />
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {/* Left rail when sidebarMode === "rail" */}
        {config.sidebarMode === "rail" ? (
          <div className="flex w-3.5 shrink-0 flex-col items-center gap-1 border-e border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] py-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--hibi-accent)]" />
            <span className="h-1 w-1 rounded-full bg-[var(--hibi-text-muted)]/45" />
            <span className="h-1 w-1 rounded-full bg-[var(--hibi-text-muted)]/45" />
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col gap-1 p-1.5">
          {/* Toolbar */}
          {config.toolbarVisible ? (
            <div className="flex h-2 items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                <span className="h-1.5 w-6 rounded-sm bg-[var(--hibi-surface)] border border-[var(--hibi-border)]" />
                <span className="h-1.5 w-6 rounded-sm bg-[var(--hibi-surface)] border border-[var(--hibi-border)]" />
              </div>
              <span className="h-1.5 w-4 rounded-full bg-[var(--hibi-accent)]" />
            </div>
          ) : null}

          {/* Top Service Selector */}
          {config.serviceSelectorVisible && config.serviceSelectorPosition === "top" ? (
            <div className="flex h-2 items-center gap-1">
              <span className="h-1.5 w-5 rounded-sm bg-[var(--hibi-accent)]/60" />
              <span className="h-1.5 w-4 rounded-sm bg-[var(--hibi-surface)]" />
              <span className="h-1.5 w-4 rounded-sm bg-[var(--hibi-surface)]" />
            </div>
          ) : null}

          {/* Main Panes */}
          <div
            className={`grid min-h-0 flex-1 gap-1 ${
              isStacked ? `grid-cols-1 ${ratioRows}` : `${ratioCols} grid-rows-1`
            }`}
          >
            <div className="rounded border border-[var(--hibi-border)] bg-[var(--hibi-surface)]" />
            <div className="rounded border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/70" />
          </div>

          {/* Bottom Service Selector */}
          {config.serviceSelectorVisible && config.serviceSelectorPosition === "bottom" ? (
            <div className="flex h-2 items-center justify-center gap-1">
              <span className="h-1.5 w-5 rounded-sm bg-[var(--hibi-accent)]/65" />
              <span className="h-1.5 w-4 rounded-sm bg-[var(--hibi-surface)]" />
              <span className="h-1.5 w-4 rounded-sm bg-[var(--hibi-surface)]" />
            </div>
          ) : null}

          {/* Status Bar */}
          {config.statusBarVisible ? (
            <div className="flex h-1.5 items-center justify-between border-t border-[var(--hibi-border)] pt-0.5">
              <span className="h-1 w-8 rounded-full bg-[var(--hibi-text-muted)]/35" />
              <span className="h-1 w-5 rounded-full bg-[var(--hibi-text-muted)]/35" />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function LayoutStudioPanel() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const layoutConfig = useHibiStore((s) => s.layoutConfig);
  const activeLayoutProfileId = useHibiStore((s) => s.activeLayoutProfileId);
  const customLayoutProfiles = useHibiStore((s) => s.customLayoutProfiles);
  const applyLayoutPreset = useHibiStore((s) => s.applyLayoutPreset);
  const updateLayoutConfig = useHibiStore((s) => s.updateLayoutConfig);
  const saveCustomLayoutProfile = useHibiStore((s) => s.saveCustomLayoutProfile);
  const deleteCustomLayoutProfile = useHibiStore((s) => s.deleteCustomLayoutProfile);
  const importLayoutProfilesJson = useHibiStore((s) => s.importLayoutProfilesJson);
  const resetLayoutToDefault = useHibiStore((s) => s.resetLayoutToDefault);
  const showToast = useHibiStore((s) => s.showToast);
  const openSettingsAt = useHibiStore((s) => s.openSettingsAt);

  const realTranslators = selectOrderedTranslators(boot, options);
  const previewServices =
    realTranslators.length > 0 ? realTranslators : FALLBACK_PREVIEW_SERVICES;
  const [previewServiceId, setPreviewServiceId] = useState<number>(
    previewServices[0]?.id ?? 101
  );

  const [newProfileName, setNewProfileName] = useState("");
  const [newProfileDesc, setNewProfileDesc] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSaveCustomProfile = () => {
    const clean = newProfileName.trim();
    if (!clean) {
      showToast(t("ui_layout.informe_um_nome_para_o_perfil"), undefined, "error");
      return;
    }
    try {
      const created = saveCustomLayoutProfile(clean, newProfileDesc);
      setNewProfileName("");
      setNewProfileDesc("");
      showToast(t("ui_layout.perfil_salvo", { name: created.name }), t("ui_layout.disponivel_no_seletor_rapido"), "success");
    } catch (err) {
      showToast(
        t("ui_layout.nao_foi_possivel_salvar_perfil"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  };

  const handleExportProfiles = () => {
    const json = serializeProfilesExport(
      customLayoutProfiles,
      activeLayoutProfileId,
      layoutConfig
    );
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "hibi-layout-profiles.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(t("ui_layout.perfis_de_layout_exportados_json"), undefined, "info");
  };

  const handleImportProfiles = async (file: File) => {
    try {
      const text = await file.text();
      const added = importLayoutProfilesJson(text);
      showToast(
        t("ui_layout.perfis_importados_com_sucesso"),
        added > 0 ? t("ui_layout.perfil_is_adicionado_s", { added: added }) : t("ui_layout.configuracao_ativa_aplicada"),
        "success"
      );
    } catch (err) {
      showToast(
        t("ui_layout.falha_ao_importar_json"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  };

  const allProfiles = [...BUILT_IN_LAYOUT_PROFILES, ...customLayoutProfiles];
  const activeProfile = allProfiles.find((p) => p.id === activeLayoutProfileId);
  const activeStyleMeta = SERVICE_SELECTOR_STYLE_META.find(
    (s) => s.id === layoutConfig.serviceSelectorStyle
  );

  return (
    <div className="space-y-5" data-testid="layout-studio-panel">
      {/* Top Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--hibi-text)]">
            <LayoutPanelTop className="h-4 w-4 text-[var(--hibi-accent-text)]" />
            <span>
              {t("ui_layout.perfil_ativo")}{" "}
              {activeProfile ? getLocalizedLayoutProfileName(activeProfile) : t("ui_layout.personalizado")}
            </span>
          </div>
          <div className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
            {layoutConfig.orientation === "stacked" ? t("ui_layout.empilhado_swing") : t("ui_layout.lado_a_lado")} ·{" "}
            {layoutConfig.splitRatio.replace("-", "/")} {t("ui_layout.seletor")}{" "}
            {activeStyleMeta
              ? getLocalizedSelectorStyleMeta(activeStyleMeta).shortLabel
              : layoutConfig.serviceSelectorStyle}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportProfiles(f);
              e.target.value = "";
            }}
          />
          <Button
            size="sm"
            variant="secondary"
            className="whitespace-nowrap"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{t("ui_layout.importar_json")}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="whitespace-nowrap"
            onClick={handleExportProfiles}
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t("ui_layout.exportar_json")}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="whitespace-nowrap"
            onClick={() => {
              resetLayoutToDefault();
              showToast(t("ui_layout.layout_restaurado_studio_split"), undefined, "info");
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{t("ui_layout.padrao")}</span>
          </Button>
        </div>
      </div>

      {/* 6 Built-in Layout Presets Grid */}
      <section className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--hibi-text)]">
              {t("ui_layout.presets_de_layout_ui_swing")} </h2>
            <p className="text-xs text-[var(--hibi-text-muted)]">
              {t("ui_layout.alterne_instantaneamente_entre_layouts_cla")} </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-[var(--hibi-text-muted)]">
            {BUILT_IN_LAYOUT_PROFILES.length} {t("ui_layout.nativos")} {customLayoutProfiles.length} {t("ui_layout.personalizados")}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {BUILT_IN_LAYOUT_PROFILES.map((preset) => {
            const active = activeLayoutProfileId === preset.id;
            const presetName = getLocalizedLayoutProfileName(preset);
            const presetDesc = getLocalizedLayoutProfileDesc(preset);
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`studio-preset-${preset.id}`}
                onClick={() => {
                  applyLayoutPreset(preset.id);
                  showToast(t("ui_layout.preset_aplicado", { name: presetName }), undefined, "success");
                }}
                className={`flex cursor-pointer flex-col gap-2.5 rounded-xl border p-3 text-start transition-colors ${
                  active
                    ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]"
                    : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)]"
                }`}
              >
                <LayoutWireframePreview config={preset.config} />
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                    {presetName}
                  </span>
                  {active ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                  ) : null}
                </div>
                <p className="line-clamp-2 text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
                  {presetDesc}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Chrome Visibility + Workspace Geometry */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Visibility Switches */}
        <section className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5 xl:col-span-6">
          <h3 className="mb-3 text-[13.5px] font-semibold text-[var(--hibi-text)]">
            {t("ui_layout.visibilidade_de_barras_toolbar_status_bar")} </h3>
          <div className="divide-y divide-[var(--hibi-border)]/70">
            <div className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[var(--hibi-text)]">
                  {t("ui_layout.barra_de_ferramentas_superior_toolbar")} </div>
                <div className="text-[11px] text-[var(--hibi-text-muted)]">
                  {t("ui_layout.seletores_de_idioma_historico_ocr_comparar")} </div>
              </div>
              <Switch
                checked={layoutConfig.toolbarVisible}
                onCheckedChange={(v) => updateLayoutConfig({ toolbarVisible: v })}
                aria-label={t("ui_layout.visibilidade_da_barra_de_ferramentas")}
              />
            </div>

            <div className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[var(--hibi-text)]">
                  {t("ui_layout.barra_de_status_inferior_status_bar")} </div>
                <div className="text-[11px] text-[var(--hibi-text-muted)]">
                  {t("ui_layout.exibe_perfil_ativo_motor_par_de_idiomas_e_")} </div>
              </div>
              <Switch
                checked={layoutConfig.statusBarVisible}
                onCheckedChange={(v) => updateLayoutConfig({ statusBarVisible: v })}
                aria-label={t("ui_layout.visibilidade_da_barra_de_status")}
              />
            </div>

            <div className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[var(--hibi-text)]">
                  {t("ui_layout.barra_seletora_de_servicos")} </div>
                <div className="text-[11px] text-[var(--hibi-text-muted)]">
                  {t("ui_layout.troca_rapida_entre_tradutores_nativos_e_mo")} </div>
              </div>
              <Switch
                checked={layoutConfig.serviceSelectorVisible}
                onCheckedChange={(v) => updateLayoutConfig({ serviceSelectorVisible: v })}
                aria-label={t("ui_layout.visibilidade_do_seletor_de_servicos")}
              />
            </div>

            <div className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[var(--hibi-text)]">
                  {t("ui_layout.cabecalhos_compactos_nos_paineis")} </div>
                <div className="text-[11px] text-[var(--hibi-text-muted)]">
                  {t("ui_layout.reduz_o_espacamento_interno_para_caber_mai")} </div>
              </div>
              <Switch
                checked={layoutConfig.compactPaneHeaders}
                onCheckedChange={(v) => updateLayoutConfig({ compactPaneHeaders: v })}
                aria-label={t("ui_layout.cabecalhos_compactos")}
              />
            </div>

            <div className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[var(--hibi-text)]">
                  {t("ui_layout.dicas_de_atalhos_de_teclado")} </div>
                <div className="text-[11px] text-[var(--hibi-text-muted)]">
                  {t("ui_layout.exibe_teclas_rapidas_ctrl_enter_ctrl_1_9_n")} </div>
              </div>
              <Switch
                checked={layoutConfig.showKeyboardHints}
                onCheckedChange={(v) => updateLayoutConfig({ showKeyboardHints: v })}
                aria-label={t("ui_layout.exibir_dicas_de_atalhos")}
              />
            </div>
          </div>
        </section>

        {/* Geometry & Navigation Controls */}
        <section className="space-y-4 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5 xl:col-span-6">
          <h3 className="text-[13.5px] font-semibold text-[var(--hibi-text)]">
            {t("ui_layout.geometria_dos_paineis_navegacao")} </h3>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[var(--hibi-text-muted)]">
              {t("ui_layout.orientacao_origem_traducao")} </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: "side-by-side", label: t("ui_layout.lado_a_lado"), icon: Columns2 },
                  { id: "stacked", label: t("ui_layout.empilhado_swing"), icon: Rows2 },
                ] as ReadonlyArray<{
                  id: PaneOrientation;
                  label: string;
                  icon: typeof Columns2;
                }>
              ).map((opt) => {
                const Icon = opt.icon;
                const active = layoutConfig.orientation === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateLayoutConfig({ orientation: opt.id })}
                    className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                      active
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[var(--hibi-text-muted)]">
              {t("ui_layout.proporcao_da_divisao")} </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["50-50", "50 / 50"],
                  ["60-40", "60 / 40"],
                  ["40-60", "40 / 60"],
                ] as ReadonlyArray<[SplitRatio, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => updateLayoutConfig({ splitRatio: id })}
                  className={`cursor-pointer rounded-xl border px-3 py-2 font-mono text-xs font-medium tabular-nums transition-colors ${
                    layoutConfig.splitRatio === id
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[var(--hibi-text-muted)]">
                {t("ui_layout.posicao_dos_servicos")} </div>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ["bottom", "Inferior"],
                    ["top", "Superior"],
                  ] as ReadonlyArray<[ServiceSelectorPosition, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => updateLayoutConfig({ serviceSelectorPosition: id })}
                    className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      layoutConfig.serviceSelectorPosition === id
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[var(--hibi-text-muted)]">
                {t("ui_layout.barra_de_navegacao")} </div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    ["rail", "Lateral"],
                    ["top-bar", "Topo"],
                    ["hidden", "Oculta"],
                  ] as ReadonlyArray<[SidebarMode, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => updateLayoutConfig({ sidebarMode: id })}
                    className={`cursor-pointer rounded-lg border px-2 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                      layoutConfig.sidebarMode === id
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* 5 Service Selector Styles Interactive Showcase */}
      <section className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13.5px] font-semibold text-[var(--hibi-text)]">
              {t("ui_layout.estilos_do_seletor_de_servico")}{SERVICE_SELECTOR_STYLE_META.length} {t("ui_layout.estilos")} </h3>
            <p className="text-xs text-[var(--hibi-text-muted)]">
              {t("ui_layout.escolha_o_formato_visual_para_trocar_entre")} </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          {SERVICE_SELECTOR_STYLE_META.map((rawSt) => {
            const st = getLocalizedSelectorStyleMeta(rawSt);
            const active = layoutConfig.serviceSelectorStyle === st.id;
            return (
              <button
                key={st.id}
                type="button"
                data-testid={`studio-service-style-${st.id}`}
                onClick={() =>
                  updateLayoutConfig({
                    serviceSelectorStyle: st.id as ServiceSelectorStyle,
                    serviceSelectorVisible: true,
                  })
                }
                className={`flex cursor-pointer flex-col gap-1 rounded-xl border p-3 text-start transition-colors ${
                  active
                    ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]"
                    : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] hover:border-[var(--hibi-border-strong)]"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[var(--hibi-text)]">
                    {st.label}
                  </span>
                  {active ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                  ) : null}
                </div>
                <p className="text-[11px] leading-snug text-[var(--hibi-text-muted)]">
                  {st.description}
                </p>
              </button>
            );
          })}
        </div>

        {/* Live Interactive Component Preview */}
        <div className="mt-4 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-4 py-3">
          <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--hibi-text-muted)]">
            <span>{t("ui_layout.preview_interativo_ao_vivo")}</span>
            <span className="font-mono">{layoutConfig.serviceSelectorStyle}</span>
          </div>
          <ServiceDockBar
            services={previewServices}
            activeServiceId={previewServiceId}
            onSelect={(svc) => setPreviewServiceId(svc.id)}
            onManageServices={() => openSettingsAt(2)}
            styleVariant={layoutConfig.serviceSelectorStyle}
            position={layoutConfig.serviceSelectorPosition}
            showShortcuts={layoutConfig.showKeyboardHints}
          />
        </div>
      </section>

      {/* Custom User Profiles Manager */}
      <section className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:p-5">
        <h3 className="text-[13.5px] font-semibold text-[var(--hibi-text)]">
          {t("ui_layout.meus_perfis_personalizados")} </h3>
        <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
          {t("ui_layout.salve_a_combinacao_atual_de_orientacao_bar")} </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="text"
            data-testid="custom-profile-name-input"
            value={newProfileName}
            onChange={(e) => setNewProfileName(e.target.value)}
            placeholder={t("ui_layout.nome_do_perfil_ex_meu_swing_pro")}
            className="h-9 min-w-[200px] flex-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
          <input
            type="text"
            value={newProfileDesc}
            onChange={(e) => setNewProfileDesc(e.target.value)}
            placeholder={t("ui_layout.descricao_opcional")}
            className="h-9 min-w-[200px] flex-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
          <Button
            size="sm"
            variant="primary"
            data-testid="save-custom-profile-btn"
            className="h-9 whitespace-nowrap"
            onClick={handleSaveCustomProfile}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("ui_layout.salvar_perfil")}</span>
          </Button>
        </div>

        {customLayoutProfiles.length > 0 ? (
          <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {customLayoutProfiles.map((prof) => {
              const active = activeLayoutProfileId === prof.id;
              return (
                <div
                  key={prof.id}
                  data-testid={`custom-profile-card-${prof.id}`}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 ${
                    active
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      applyLayoutPreset(prof.id);
                      showToast(t("ui_layout.perfil_aplicado", { name: prof.name }), undefined, "success");
                    }}
                    className="min-w-0 flex-1 cursor-pointer text-start"
                  >
                    <div className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                      {prof.name}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--hibi-text-muted)]">
                      {prof.config.orientation === "stacked" ? t("ui_layout.empilhado") : t("ui_layout.lado_a_lado")} ·{" "}
                      {prof.config.serviceSelectorStyle}
                    </div>
                  </button>
                  <button
                    type="button"
                    aria-label={t("ui_layout.excluir_perfil", { name: prof.name })}
                    onClick={() => {
                      deleteCustomLayoutProfile(prof.id);
                      showToast(t("ui_layout.perfil_removido", { name: prof.name }), undefined, "info");
                    }}
                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--hibi-text-muted)] hover:bg-rose-500/15 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : null}
      </section>
    </div>
  );
}
