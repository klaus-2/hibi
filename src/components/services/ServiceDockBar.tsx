import { useMemo, useState } from "react";
import { Check, ChevronDown, Cpu, Plus, Sparkles } from "lucide-react";
import { Popover } from "@/components/ui/Popover";
import { partitionDockServices } from "@/lib/aiRouting";
import { useI18n } from "@/lib/i18n/useI18n";
import type { ServiceSelectorPosition, ServiceSelectorStyle } from "@/lib/layout/layoutTypes";
import { LOCAL_NMT_SERVICE_ID } from "@/lib/nmt/localNmtEngine";
import type { ServiceMeta } from "@/types/hibi";

export function ServiceBadgeIcon({
  svc,
  size = "sm",
}: {
  svc?: ServiceMeta;
  size?: "sm" | "md";
}) {
  const dim = size === "md" ? "h-5 w-5 rounded-[6px]" : "h-4 w-4 rounded-[5px]";
  const imgDim = size === "md" ? "h-3.5 w-3.5" : "h-3 w-3";
  if (!svc) return null;
  if (svc.id === LOCAL_NMT_SERVICE_ID) {
    return (
      <span
        className={`inline-flex ${dim} shrink-0 items-center justify-center bg-emerald-500/15 text-emerald-500 shadow-[inset_0_0_0_1px_rgba(16,185,129,0.3)]`}
      >
        <Cpu className="h-3 w-3" />
      </span>
    );
  }
  return (
    <span
      className={`inline-flex ${dim} shrink-0 items-center justify-center bg-white/95 shadow-[inset_0_0_0_1px_rgba(15,15,24,0.08)]`}
    >
      {svc.icon_data_url ? (
        <img src={svc.icon_data_url} alt="" className={`${imgDim} object-contain`} />
      ) : svc.is_ai ? (
        <Sparkles className="h-3 w-3 text-[#6E5EF6]" />
      ) : (
        <span className="text-[10px] font-bold text-[#2A2338]">
          {svc.name.slice(0, 1).toUpperCase()}
        </span>
      )}
    </span>
  );
}

interface ServiceDockBarProps {
  id?: string;
  services: ServiceMeta[];
  activeServiceId: number;
  onSelect: (svc: ServiceMeta) => void;
  onManageServices: () => void;
  maxPrimary?: number;
  showShortcuts?: boolean;
  overflowHeading?: string;
  moreAriaSubject?: string;
  manageLabel?: string;
  styleVariant?: ServiceSelectorStyle;
  position?: ServiceSelectorPosition;
}

export function ServiceDockBar({
  id,
  services,
  activeServiceId,
  onSelect,
  onManageServices,
  maxPrimary = 5,
  showShortcuts = false,
  overflowHeading,
  moreAriaSubject,
  manageLabel,
  styleVariant = "dock",
  position = "bottom",
}: ServiceDockBarProps) {
  const { t } = useI18n();
  const resolvedOverflowHeading = overflowHeading ?? t("ui_services.outros_motores");
  const resolvedMoreAriaSubject = moreAriaSubject ?? t("ui_services.servicos_subject");
  const resolvedManageLabel = manageLabel ?? t("ui_services.gerenciar_e_reordenar_servicos");
  const [moreOpen, setMoreOpen] = useState(false);

  const effectiveMax = styleVariant === "icons-only" ? Math.max(maxPrimary, 8) : maxPrimary;
  const { primary, overflow } = useMemo(
    () => partitionDockServices(services, activeServiceId, effectiveMax),
    [activeServiceId, effectiveMax, services]
  );

  const activeService = useMemo(
    () => services.find((s) => s.id === activeServiceId) ?? services[0],
    [activeServiceId, services]
  );

  if (services.length === 0) return null;

  const handlePick = (svc: ServiceMeta) => {
    setMoreOpen(false);
    onSelect(svc);
  };

  const spacingClass =
    position === "top"
      ? "pb-2"
      : "pt-2.5 @[520px]:pt-3";

  // 1. Compact Dropdown Style
  if (styleVariant === "dropdown") {
    return (
      <div
        data-service-selector-style="dropdown"
        className={`flex shrink-0 items-center justify-between gap-2 ${spacingClass}`}
      >
        <div id={id} className="flex items-center gap-2">
          <Popover
            open={moreOpen}
            onOpenChange={setMoreOpen}
            align="start"
            trigger={
              <button
                type="button"
                aria-label={t("ui_services.selecionar_servico_de_traducao")}
                className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 text-xs font-medium text-[var(--hibi-text)] transition-colors hover:border-[var(--hibi-accent-pill-border)] hover:bg-[var(--hibi-elevated)]"
              >
                <ServiceBadgeIcon svc={activeService} />
                <span className="max-w-[180px] truncate">{activeService?.name}</span>
                {activeService?.is_ai && activeService.ai_model ? (
                  <span className="hidden font-mono text-[10px] text-[var(--hibi-text-muted)] sm:inline">
                    · {activeService.ai_model}
                  </span>
                ) : null}
                <ChevronDown className="h-3.5 w-3.5 opacity-70" />
              </button>
            }
            className="w-64 p-1.5"
          >
            <div className="mb-1 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
              {resolvedOverflowHeading} ({services.length})
            </div>
            <div className="hibi-scroll grid max-h-64 grid-cols-1 gap-0.5 overflow-y-auto">
              {services.map((svc, idx) => {
                const active = svc.id === activeServiceId;
                return (
                  <button
                    key={svc.id}
                    type="button"
                    onClick={() => handlePick(svc)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-left text-xs transition-colors ${
                      active
                        ? "bg-[var(--hibi-accent-pill-bg)] font-medium text-[var(--hibi-text)]"
                        : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ServiceBadgeIcon svc={svc} />
                      <span className="truncate">{svc.name}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {showShortcuts && idx < 9 ? (
                        <span className="font-mono text-[10px] opacity-60">Ctrl+{idx + 1}</span>
                      ) : null}
                      {active ? (
                        <Check className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-1 border-t border-[var(--hibi-border)] pt-1">
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onManageServices();
                }}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--hibi-accent-text)] hover:bg-[var(--hibi-accent-pill-bg)]"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>{resolvedManageLabel}</span>
              </button>
            </div>
          </Popover>
        </div>

        <span className="hidden text-[11px] text-[var(--hibi-text-muted)] tabular-nums sm:inline">
          {services.length} {t("ui_services.motores_disponiveis")} </span>
      </div>
    );
  }

  // 2. Classic Java Swing JTabbedPane Style
  if (styleVariant === "swing-tabs") {
    return (
      <div
        data-service-selector-style="swing-tabs"
        className={`flex shrink-0 items-end justify-between border-b border-[var(--hibi-border)] ${
          position === "top" ? "mb-2" : "mt-2 border-b-0 border-t pt-0"
        }`}
      >
        <div
          id={id}
          role="tablist"
          aria-label={t("ui_services.motores_de_traducao")}
          className="hibi-no-scrollbar flex min-w-0 flex-1 items-end overflow-x-auto"
        >
          {primary.map((svc) => {
            const active = svc.id === activeServiceId;
            const ordIdx = services.findIndex((t) => t.id === svc.id);
            const shortcutSuffix =
              showShortcuts && ordIdx >= 0 && ordIdx < 9 ? ` (Ctrl+${ordIdx + 1})` : "";
            return (
              <button
                key={svc.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={`${svc.name}${shortcutSuffix}`}
                onClick={() => handlePick(svc)}
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 border-r border-[var(--hibi-border)] px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  active
                    ? position === "top"
                      ? "border-t-2 border-t-[var(--hibi-accent)] bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
                      : "border-b-2 border-b-[var(--hibi-accent)] bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
                    : "bg-[var(--hibi-input-bg)]/55 text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <ServiceBadgeIcon svc={svc} />
                <span>{svc.name}</span>
              </button>
            );
          })}
        </div>

        {overflow.length > 0 ? (
          <div className="shrink-0 pl-1">
            <Popover
              open={moreOpen}
              onOpenChange={setMoreOpen}
              align="end"
              trigger={
                <button
                  type="button"
                  aria-label={t("ui_services.mais_n_subject", { count: overflow.length, subject: resolvedMoreAriaSubject })}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 px-2.5 text-xs font-medium text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                >
                  <span>+{overflow.length}</span>
                  <ChevronDown className="h-3 w-3 opacity-70" />
                </button>
              }
              className="w-60 p-1.5"
            >
              <div className="mb-1 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                {resolvedOverflowHeading}
              </div>
              <div className="hibi-scroll grid max-h-60 grid-cols-1 gap-0.5 overflow-y-auto">
                {overflow.map((svc) => {
                  const active = svc.id === activeServiceId;
                  return (
                    <button
                      key={svc.id}
                      type="button"
                      onClick={() => handlePick(svc)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-left text-xs transition-colors ${
                        active
                          ? "bg-[var(--hibi-accent-pill-bg)] font-medium text-[var(--hibi-text)]"
                          : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <ServiceBadgeIcon svc={svc} />
                        <span className="truncate">{svc.name}</span>
                      </span>
                      {active ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1 border-t border-[var(--hibi-border)] pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onManageServices();
                  }}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--hibi-accent-text)] hover:bg-[var(--hibi-accent-pill-bg)]"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>{resolvedManageLabel}</span>
                </button>
              </div>
            </Popover>
          </div>
        ) : null}
      </div>
    );
  }

  // 3. Contiguous High-Density Segmented Strip
  if (styleVariant === "segmented") {
    return (
      <div
        data-service-selector-style="segmented"
        className={`flex shrink-0 justify-start ${spacingClass}`}
      >
        <div
          id={id}
          className="inline-flex max-w-full min-w-0 items-center divide-x divide-[var(--hibi-border)] overflow-hidden rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
        >
          <div className="hibi-no-scrollbar flex min-w-0 flex-1 items-center divide-x divide-[var(--hibi-border)] overflow-x-auto">
            {primary.map((svc) => {
              const active = svc.id === activeServiceId;
              const ordIdx = services.findIndex((t) => t.id === svc.id);
              const shortcutSuffix =
                showShortcuts && ordIdx >= 0 && ordIdx < 9 ? ` (Ctrl+${ordIdx + 1})` : "";
              return (
                <button
                  key={svc.id}
                  type="button"
                  title={`${svc.name}${shortcutSuffix}`}
                  onClick={() => handlePick(svc)}
                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    active
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <ServiceBadgeIcon svc={svc} />
                  <span>{svc.name}</span>
                </button>
              );
            })}
          </div>

          {overflow.length > 0 ? (
            <Popover
              open={moreOpen}
              onOpenChange={setMoreOpen}
              align="end"
              trigger={
                <button
                  type="button"
                  aria-label={t("ui_services.mais_n_subject", { count: overflow.length, subject: resolvedMoreAriaSubject })}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                >
                  <span>+{overflow.length}</span>
                  <ChevronDown className="h-3 w-3 opacity-70" />
                </button>
              }
              className="w-60 p-1.5"
            >
              <div className="mb-1 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                {resolvedOverflowHeading}
              </div>
              <div className="hibi-scroll grid max-h-60 grid-cols-1 gap-0.5 overflow-y-auto">
                {overflow.map((svc) => {
                  const active = svc.id === activeServiceId;
                  return (
                    <button
                      key={svc.id}
                      type="button"
                      onClick={() => handlePick(svc)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-left text-xs transition-colors ${
                        active
                          ? "bg-[var(--hibi-accent-pill-bg)] font-medium text-[var(--hibi-text)]"
                          : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <ServiceBadgeIcon svc={svc} />
                        <span className="truncate">{svc.name}</span>
                      </span>
                      {active ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1 border-t border-[var(--hibi-border)] pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onManageServices();
                  }}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--hibi-accent-text)] hover:bg-[var(--hibi-accent-pill-bg)]"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>{resolvedManageLabel}</span>
                </button>
              </div>
            </Popover>
          ) : null}
        </div>
      </div>
    );
  }

  // 4. Ultra-Compact Icons-Only Strip
  if (styleVariant === "icons-only") {
    return (
      <div
        data-service-selector-style="icons-only"
        className={`flex shrink-0 items-center justify-between gap-2 ${spacingClass}`}
      >
        <div
          id={id}
          className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-1"
        >
          <div className="hibi-no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {primary.map((svc) => {
              const active = svc.id === activeServiceId;
              const ordIdx = services.findIndex((t) => t.id === svc.id);
              const shortcutSuffix =
                showShortcuts && ordIdx >= 0 && ordIdx < 9 ? ` (Ctrl+${ordIdx + 1})` : "";
              return (
                <button
                  key={svc.id}
                  type="button"
                  title={`${svc.name}${shortcutSuffix}`}
                  aria-label={svc.name}
                  aria-pressed={active}
                  onClick={() => handlePick(svc)}
                  className={`inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors ${
                    active
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]"
                      : "border-transparent hover:bg-[var(--hibi-elevated)]"
                  }`}
                >
                  <ServiceBadgeIcon svc={svc} size="md" />
                </button>
              );
            })}
          </div>

          {overflow.length > 0 ? (
            <div className="shrink-0 border-s border-[var(--hibi-border)] ps-1">
              <Popover
                open={moreOpen}
                onOpenChange={setMoreOpen}
                align="end"
                trigger={
                  <button
                    type="button"
                    aria-label={t("ui_services.mais_n_subject", { count: overflow.length, subject: resolvedMoreAriaSubject })}
                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-0.5 rounded-lg px-2 text-xs font-medium text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  >
                    <span dir="ltr">+{overflow.length}</span>
                  </button>
                }
                className="w-60 p-1.5"
              >
                <div className="mb-1 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                  {resolvedOverflowHeading}
                </div>
                <div className="hibi-scroll grid max-h-60 grid-cols-1 gap-0.5 overflow-y-auto">
                  {overflow.map((svc) => {
                    const active = svc.id === activeServiceId;
                    return (
                      <button
                        key={svc.id}
                        type="button"
                        onClick={() => handlePick(svc)}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-start text-xs transition-colors ${
                          active
                            ? "bg-[var(--hibi-accent-pill-bg)] font-medium text-[var(--hibi-text)]"
                            : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <ServiceBadgeIcon svc={svc} />
                          <span className="truncate">{svc.name}</span>
                        </span>
                        {active ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1 border-t border-[var(--hibi-border)] pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      onManageServices();
                    }}
                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-start text-[11px] font-medium text-[var(--hibi-accent-text)] hover:bg-[var(--hibi-accent-pill-bg)]"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span>{resolvedManageLabel}</span>
                  </button>
                </div>
              </Popover>
            </div>
          ) : null}
        </div>

        <span className="truncate text-[11px] font-medium text-[var(--hibi-text-muted)]">
          {activeService?.name}
        </span>
      </div>
    );
  }

  // 5. Default Floating Dock Style ("dock")
  return (
    <div
      data-service-selector-style="dock"
      className={`flex shrink-0 justify-center ${spacingClass}`}
    >
      <div
        id={id}
        className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-1"
      >
        <div className="hibi-no-scrollbar hibi-dock-fade flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pe-3 @[520px]:pe-0">
          {primary.map((svc) => {
            const active = svc.id === activeServiceId;
            const ordIdx = services.findIndex((t) => t.id === svc.id);
            const shortcutSuffix =
              showShortcuts && ordIdx >= 0 && ordIdx < 9 ? ` (Ctrl+${ordIdx + 1})` : "";
            return (
              <button
                key={svc.id}
                type="button"
                title={`${svc.name}${shortcutSuffix}`}
                onClick={() => handlePick(svc)}
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                    : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                }`}
              >
                <ServiceBadgeIcon svc={svc} />
                <span>{svc.name}</span>
              </button>
            );
          })}
        </div>

        {overflow.length > 0 ? (
          <div className="shrink-0 border-s border-[var(--hibi-border)] ps-1">
            <Popover
              open={moreOpen}
              onOpenChange={setMoreOpen}
              align="end"
              trigger={
                <button
                  type="button"
                  aria-label={t("translate.more_translators", { count: overflow.length })}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-transparent px-2 py-1.5 text-xs font-medium text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                >
                  <span dir="ltr">+{overflow.length}</span>
                  <span className="hidden @[440px]:inline sm:inline">{t("common.more")}</span>
                  <ChevronDown className="h-3 w-3 opacity-70" />
                </button>
              }
              className="w-60 p-1.5"
            >
              <div className="mb-1 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                {resolvedOverflowHeading}
              </div>
              <div className="hibi-scroll grid max-h-60 grid-cols-1 gap-0.5 overflow-y-auto">
                {overflow.map((svc) => {
                  const active = svc.id === activeServiceId;
                  return (
                    <button
                      key={svc.id}
                      type="button"
                      onClick={() => handlePick(svc)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-start text-xs transition-colors ${
                        active
                          ? "bg-[var(--hibi-accent-pill-bg)] font-medium text-[var(--hibi-text)]"
                          : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <ServiceBadgeIcon svc={svc} />
                        <span className="truncate">{svc.name}</span>
                      </span>
                      {active ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1 border-t border-[var(--hibi-border)] pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onManageServices();
                  }}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-start text-[11px] font-medium text-[var(--hibi-accent-text)] hover:bg-[var(--hibi-accent-pill-bg)]"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>{resolvedManageLabel}</span>
                </button>
              </div>
            </Popover>
          </div>
        ) : null}
      </div>
    </div>
  );
}
