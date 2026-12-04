import { Command, Download, Minus, Pin, RotateCw, Square, X } from "lucide-react";
import { HibiLogo } from "@/components/ui/HibiLogo";
import { Keycap, isMacPlatform } from "@/components/ui/Keycap";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import { windowControls } from "@/lib/tauri";

interface TitlebarProps {
  windowLabel: string;
  title?: string;
  sizable?: boolean;
  onOpenPalette?: () => void;
  alwaysOnTop?: boolean;
  onToggleAlwaysOnTop?: () => void;
  showQuickMeta?: boolean;
}

export function Titlebar({
  windowLabel,
  title = "Hibi",
  sizable = true,
  onOpenPalette,
  alwaysOnTop = false,
  onToggleAlwaysOnTop,
  showQuickMeta = true,
}: TitlebarProps) {
  const { t } = useI18n();
  const mouseModeOn = useHibiStore((s) => s.mouseModeOn);
  const toggleMouseMode = useHibiStore((s) => s.toggleMouseMode);
  const updateStatus = useHibiStore((s) => s.updateStatus);
  const autoRestartSeconds = useHibiStore((s) => s.autoRestartSeconds);
  const openWhatsNew = useHibiStore((s) => s.openWhatsNew);
  const minimizeToTrayOnMinimize = useHibiStore((s) =>
    Boolean(s.options?.General?.MinimizeToTrayOnMinimize)
  );
  const minimizeToTrayOnClose = useHibiStore(
    (s) => s.options?.General?.MinimizeToTrayOnClose !== false
  );
  const isMac = isMacPlatform();
  const isMainBrand = title.toLowerCase() === "hibi";
  const showUpdateBadge =
    showQuickMeta &&
    (updateStatus.state === "available" ||
      updateStatus.state === "downloading" ||
      updateStatus.state === "ready");

  const onDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.detail !== 1) return;
    if ((e.target as HTMLElement).closest("button")) return;
    void windowControls.startDrag();
  };

  return (
    <header
      onMouseDown={onDragStart}
      onDoubleClick={() => {
        if (sizable) void windowControls.toggleMaximize();
      }}
      className="relative z-20 flex h-11 shrink-0 select-none items-center justify-between border-b border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-3.5"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <HibiLogo size={22} />
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate text-[14px] font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
            {isMainBrand ? "hibi" : title}
          </span>
          {isMainBrand ? (
            <span
              lang="ja"
              className="text-[11px] font-medium tracking-wider text-[var(--hibi-text)] opacity-40"
            >
              日々
            </span>
          ) : null}
        </div>

        {showQuickMeta && mouseModeOn ? (
          <button
            type="button"
            onClick={() => void toggleMouseMode()}
            className="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-400/25 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20 sm:inline-flex"
            title={t("titlebar.mouse_mode_tooltip")}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            {t("titlebar.mouse_mode_on")}
          </button>
        ) : null}

        {showUpdateBadge ? (
          <button
            type="button"
            onClick={() => openWhatsNew()}
            className="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--hibi-accent-text)] transition-colors hover:opacity-90 sm:inline-flex"
            title={t("titlebar.update_tooltip")}
          >
            {updateStatus.state === "ready" ? (
              <RotateCw className="h-3 w-3" />
            ) : (
              <Download className="h-3 w-3" />
            )}
            <span>
              {autoRestartSeconds !== null
                ? t("titlebar.update_restarting", { seconds: autoRestartSeconds })
                : updateStatus.state === "downloading"
                  ? t("titlebar.update_downloading", { percent: updateStatus.progress_percent })
                  : updateStatus.state === "ready"
                    ? t("titlebar.update_install", { version: updateStatus.latest_version ?? "" })
                    : t("titlebar.update_available", { version: updateStatus.latest_version ?? "" })}
            </span>
          </button>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5">
        {onOpenPalette ? (
          <button
            type="button"
            dir="ltr"
            onClick={onOpenPalette}
            title={isMac ? t("titlebar.palette_tooltip_mac") : t("titlebar.palette_tooltip_win")}
            aria-label={t("titlebar.open_palette_aria")}
            className="hidden h-7 cursor-pointer items-center gap-1 rounded-full border border-transparent px-1.5 text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-border)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] sm:inline-flex"
          >
            {isMac ? (
              <Keycap className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px]">
                <Command className="h-2.5 w-2.5" />
                <span>K</span>
              </Keycap>
            ) : (
              <>
                <Keycap className="px-1.5 py-0.5 text-[10px]">Ctrl</Keycap>
                <Keycap className="px-1.5 py-0.5 text-[10px]">K</Keycap>
              </>
            )}
          </button>
        ) : null}

        {onToggleAlwaysOnTop ? (
          <button
            type="button"
            onClick={onToggleAlwaysOnTop}
            title={t("titlebar.always_on_top")}
            aria-label={t("titlebar.always_on_top")}
            className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors ${
              alwaysOnTop
                ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <Pin className="h-3.5 w-3.5" />
          </button>
        ) : null}

        {sizable ? (
          <div className="ms-0.5 flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => void windowControls.minimize(minimizeToTrayOnMinimize)}
              title={t("titlebar.minimize")}
              aria-label={t("titlebar.minimize_aria")}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void windowControls.toggleMaximize()}
              title={t("titlebar.maximize")}
              aria-label={t("titlebar.maximize_aria")}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            >
              <Square className="h-3 w-3" />
            </button>
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => void windowControls.closeSelf(windowLabel, minimizeToTrayOnClose)}
          title={t("common.close")}
          aria-label={t("titlebar.close_aria")}
          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-rose-500/80 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
