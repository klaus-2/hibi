import { useState } from "react";
import {
  Check,
  Columns2,
  Eye,
  EyeOff,
  LayoutPanelTop,
  Rows2,
  SlidersHorizontal,
} from "lucide-react";
import { Popover } from "@/components/ui/Popover";
import { Button } from "@/components/ui/Button";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import {
  BUILT_IN_LAYOUT_PROFILES,
  SERVICE_SELECTOR_STYLE_META,
  getLocalizedLayoutProfileName,
  getLocalizedSelectorStyleMeta,
} from "@/lib/layout/layoutPresets";

interface LayoutQuickMenuProps {
  compactLabel?: boolean;
}

export function LayoutQuickMenu({ compactLabel = false }: LayoutQuickMenuProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const layoutConfig = useHibiStore((s) => s.layoutConfig);
  const activeLayoutProfileId = useHibiStore((s) => s.activeLayoutProfileId);
  const customLayoutProfiles = useHibiStore((s) => s.customLayoutProfiles);
  const applyLayoutPreset = useHibiStore((s) => s.applyLayoutPreset);
  const updateLayoutConfig = useHibiStore((s) => s.updateLayoutConfig);
  const toggleToolbarVisible = useHibiStore((s) => s.toggleToolbarVisible);
  const toggleStatusBarVisible = useHibiStore((s) => s.toggleStatusBarVisible);
  const toggleServiceSelectorVisible = useHibiStore(
    (s) => s.toggleServiceSelectorVisible
  );
  const setServiceSelectorStyle = useHibiStore((s) => s.setServiceSelectorStyle);
  const openLayoutStudio = useHibiStore((s) => s.openLayoutStudio);

  const allProfiles = [...BUILT_IN_LAYOUT_PROFILES, ...customLayoutProfiles];
  const activeProfile = allProfiles.find((p) => p.id === activeLayoutProfileId);
  const activeProfileName = activeProfile
    ? getLocalizedLayoutProfileName(activeProfile)
    : "Layout";

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      trigger={
        <Button
          size={compactLabel ? "sm" : "icon"}
          variant="ghost"
          data-testid="layout-quick-trigger"
          title={`${t("translate.layout_and_profiles")} (${activeProfileName})`}
          aria-label={t("translate.layout_and_profiles")}
          className={compactLabel ? "h-7 gap-1.5 rounded-lg px-2.5 text-[11px]" : ""}
        >
          <LayoutPanelTop className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
          {compactLabel ? (
            <span className="whitespace-nowrap">
              {activeProfileName}
            </span>
          ) : null}
        </Button>
      }
      className="w-72 p-2.5"
    >
      <div className="space-y-3" data-testid="layout-quick-menu">
        {/* Built-in & Custom Presets */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] font-semibold text-[var(--hibi-text)]">
            <span>{t("theme.layout_title")}</span>
            <span className="font-mono text-[10px] font-normal text-[var(--hibi-text-muted)]">
              {activeProfileName}
            </span>
          </div>
          <div className="hibi-scroll grid max-h-44 grid-cols-1 gap-0.5 overflow-y-auto">
            {allProfiles.map((prof) => {
              const active = prof.id === activeLayoutProfileId;
              return (
                <button
                  key={prof.id}
                  type="button"
                  data-testid={`quick-preset-${prof.id}`}
                  onClick={() => {
                    applyLayoutPreset(prof.id);
                    setOpen(false);
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-start text-xs transition-colors ${
                    active
                      ? "bg-[var(--hibi-accent-pill-bg)] font-medium text-[var(--hibi-text)]"
                      : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <span className="truncate">
                    {getLocalizedLayoutProfileName(prof)}
                    {!prof.isBuiltIn ? (
                      <span className="ms-1.5 text-[10px] opacity-65">{t("ui_layout.seu")}</span>
                    ) : null}
                  </span>
                  {active ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        {/* Orientation + Visibility Quick Toggles */}
        <div className="space-y-1.5 border-t border-[var(--hibi-border)] pt-2">
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => updateLayoutConfig({ orientation: "side-by-side" })}
              className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                layoutConfig.orientation === "side-by-side"
                  ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                  : "border-[var(--hibi-border)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
              <span>{t("ui_layout.lado_a_lado")}</span>
            </button>
            <button
              type="button"
              onClick={() => updateLayoutConfig({ orientation: "stacked" })}
              className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                layoutConfig.orientation === "stacked"
                  ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                  : "border-[var(--hibi-border)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              <Rows2 className="h-3.5 w-3.5" />
              <span>{t("ui_layout.empilhado")}</span>
            </button>
          </div>

          <div className="space-y-1 pt-0.5 text-xs">
            <button
              type="button"
              data-testid="quick-toggle-toolbar"
              onClick={toggleToolbarVisible}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-start text-[var(--hibi-text)] hover:bg-[var(--hibi-elevated)]"
            >
              <span className="flex items-center gap-2">
                {layoutConfig.toolbarVisible ? (
                  <Eye className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
                )}
                <span>{t("ui_layout.barra_de_ferramentas")}</span>
              </span>
              <span className="font-mono text-[10px] text-[var(--hibi-text-muted)]">
                {layoutConfig.toolbarVisible ? t("common.on") : t("common.off")}
              </span>
            </button>

            <button
              type="button"
              data-testid="quick-toggle-statusbar"
              onClick={toggleStatusBarVisible}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-start text-[var(--hibi-text)] hover:bg-[var(--hibi-elevated)]"
            >
              <span className="flex items-center gap-2">
                {layoutConfig.statusBarVisible ? (
                  <Eye className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
                )}
                <span>{t("ui_layout.barra_de_status")}</span>
              </span>
              <span className="font-mono text-[10px] text-[var(--hibi-text-muted)]">
                {layoutConfig.statusBarVisible ? t("common.on") : t("common.off")}
              </span>
            </button>

            <button
              type="button"
              data-testid="quick-toggle-services"
              onClick={toggleServiceSelectorVisible}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-start text-[var(--hibi-text)] hover:bg-[var(--hibi-elevated)]"
            >
              <span className="flex items-center gap-2">
                {layoutConfig.serviceSelectorVisible ? (
                  <Eye className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
                )}
                <span>{t("ui_layout.seletor_de_servicos")}</span>
              </span>
              <span className="font-mono text-[10px] text-[var(--hibi-text-muted)]">
                {layoutConfig.serviceSelectorVisible ? t("common.on") : t("common.off")}
              </span>
            </button>
          </div>
        </div>

        {/* Service Selector Style Switcher */}
        <div className="border-t border-[var(--hibi-border)] pt-2">
          <div className="mb-1.5 px-1 text-[11px] font-semibold text-[var(--hibi-text)]">
            {t("ui_layout.estilo_do_seletor_de_servico")} </div>
          <div className="flex flex-wrap gap-1">
            {SERVICE_SELECTOR_STYLE_META.map((rawSt) => {
              const st = getLocalizedSelectorStyleMeta(rawSt);
              const active =
                layoutConfig.serviceSelectorVisible &&
                layoutConfig.serviceSelectorStyle === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  data-testid={`quick-service-style-${st.id}`}
                  onClick={() => setServiceSelectorStyle(st.id)}
                  className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    active
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "border-[var(--hibi-border)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  {st.shortLabel}
                </button>
              );
            })}
          </div>
        </div>

        {/* Jump to Full Layout Studio */}
        <div className="border-t border-[var(--hibi-border)] pt-2">
          <button
            type="button"
            data-testid="quick-open-layout-studio"
            onClick={() => {
              setOpen(false);
              openLayoutStudio();
            }}
            className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--hibi-accent-text)] hover:bg-[var(--hibi-accent-pill-bg)]"
          >
            <span className="flex items-center gap-1.5">
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>{t("palette.cmd_layout_studio")}</span>
            </span>
            <span>→</span>
          </button>
        </div>
      </div>
    </Popover>
  );
}
