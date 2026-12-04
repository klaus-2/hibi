import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Clock,
  Copy,
  Keyboard,
  Languages,
  MousePointerClick,
  Palette,
  Power,
  ScanText,
  Settings,
  Volume2,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { invoke, listen } from "@/lib/tauri";
import { ACCENT_PRESETS, getLocalizedSurfacePresets } from "@/theme/hibiTheme";
import { HibiLogo } from "@/components/ui/HibiLogo";
import { HibiModuleIcon } from "@/components/mascot/HibiAssets";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/lib/i18n/useI18n";
import { oklchToHex } from "@/lib/utils";
import type { SurfaceMode, TranslationOutput } from "@/types/hibi";

export function TrayFlyoutWindow() {
  const { t } = useI18n();
  const surfacePresets = getLocalizedSurfacePresets(t);
  const options = useHibiStore((s) => s.options);
  const hibiTheme = useHibiStore((s) => s.hibiTheme);
  const updateHibiTheme = useHibiStore((s) => s.updateHibiTheme);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const mouseModeOn = useHibiStore((s) => s.mouseModeOn);
  const toggleMouseMode = useHibiStore((s) => s.toggleMouseMode);
  const showToast = useHibiStore((s) => s.showToast);

  const [quickText, setQuickText] = useState("");
  const [quickResult, setQuickResult] = useState("");
  const [busy, setBusy] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const quickInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        void invoke("hide_tray_flyout").catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Re-focus quick translate input and re-sync window height when the cached flyout is reopened.
  useEffect(() => {
    let unsub: (() => void) | null = null;
    void listen<boolean>("hibi://flyout-shown", () => {
      const el = contentRef.current;
      if (el) {
        const h = Math.ceil(el.getBoundingClientRect().height);
        if (h > 200) {
          void invoke("set_tray_flyout_height", { height: h }).catch(() => {});
        }
      }
      window.requestAnimationFrame(() => {
        quickInputRef.current?.focus();
        quickInputRef.current?.select();
      });
    }).then((fn) => {
      unsub = fn;
    });
    return () => {
      if (unsub) unsub();
    };
  }, []);

  // Automatically shrink/grow Tauri tray-flyout window to exact rendered content height.
  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastH = 0;
    const sync = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 200 && Math.abs(h - lastH) >= 2) {
        lastH = h;
        void invoke("set_tray_flyout_height", { height: h }).catch(() => {});
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mouseModeOn, quickResult]);

  const runQuickTranslate = async () => {
    if (!quickText.trim()) return;
    setBusy(true);
    try {
      const svcId = options?.General?.ActiveServices?.[0] ?? 1;
      const res = await invoke<TranslationOutput>("translate_text", {
        serviceId: svcId,
        text: quickText,
        fromLang: options?.General?.LanguageFrom ?? 1,
        toLang: options?.General?.LanguageTo ?? 17,
      });
      setQuickResult(res.translation || res.error || "");
    } catch (err: unknown) {
      setQuickResult(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openMainAt = (tab: string) => {
    void invoke("hide_tray_flyout").catch(() => {});
    void invoke("show_main_window_cmd", { tab }).catch(() => {});
  };

  const toggleHotkeys = async (val: boolean) => {
    if (!options) return;
    await saveOptions({
      ...options,
      HotKeys: { ...options.HotKeys, EnableHotKeys: val },
    });
  };

  const setMouseActionMode = async (mode: number) => {
    if (!options) return;
    await saveOptions({
      ...options,
      General: { ...options.General, MouseMode: mode },
    });
  };

  const canQuickTranslate = Boolean(quickText.trim()) && !busy;

  return (
    <div
      ref={contentRef}
      data-tray-flyout-root="true"
      className="hibi-floating-shell flex w-full flex-col gap-2.5 overflow-hidden p-3.5"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <HibiLogo size={24} />
          <div>
            <div className="flex items-center gap-1.5 text-sm font-semibold leading-none text-[var(--hibi-text)]">
              <span>hibi</span>
              <span lang="ja" className="text-[10px] opacity-40">
                日々
              </span>
              <span
                className={`h-2 w-2 rounded-full ${
                  mouseModeOn ? "bg-emerald-400" : "bg-[var(--hibi-accent-text)]"
                }`}
              />
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--hibi-text-muted)]">
              {mouseModeOn ? t("ui_windows.modo_mouse_ativo") : t("ui_windows.companion_ativo")}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-0.5">
          <Button
            size="icon"
            variant="ghost"
            title={t("windows.tray_open_hibi")}
            aria-label={t("windows.tray_open_hibi")}
            onClick={() => openMainAt("translate")}
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            title={t("theme.title")}
            aria-label={t("theme.title")}
            onClick={() => openMainAt("theme")}
          >
            <Palette className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            title={t("nav.settings")}
            aria-label={t("nav.settings")}
            onClick={() => openMainAt("settings")}
          >
            <Settings className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            title={t("windows.tray_quit")}
            aria-label={t("windows.tray_quit")}
            onClick={() => void invoke("exit_app").catch(() => {})}
          >
            <Power className="h-3.5 w-3.5 text-rose-400" />
          </Button>
        </div>
      </div>

      {/* Quick Translate Card */}
      <div className="flex flex-col gap-2 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3">
        <div className="flex items-center justify-between text-[11px] font-medium text-[var(--hibi-text-muted)]">
          <span className="flex items-center gap-1.5 text-[var(--hibi-text)]">
            <Languages className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
            {t("nav.translate")}
          </span>
          <button
            type="button"
            disabled={!canQuickTranslate}
            onClick={() => void runQuickTranslate()}
            className={`inline-flex h-6 items-center justify-center rounded-full px-3 text-[10.5px] font-semibold transition-colors ${
              canQuickTranslate
                ? "hibi-btn-primary cursor-pointer"
                : "cursor-not-allowed border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]/80"
            }`}
          >
            {busy ? "..." : t("translate.translate_action")}
          </button>
        </div>

        <textarea
          ref={quickInputRef}
          rows={2}
          value={quickText}
          onChange={(e) => setQuickText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void runQuickTranslate();
            }
          }}
          placeholder={t("windows.popup_placeholder")}
          className="hibi-scroll w-full resize-none rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-2 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/70 outline-none focus:border-[var(--hibi-accent)]"
        />

        {quickResult ? (
          <div className="flex items-start justify-between gap-2 rounded-xl border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] px-2.5 py-2 text-xs">
            <span className="hibi-scroll max-h-16 flex-1 text-[var(--hibi-text)]">
              {quickResult}
            </span>
            <div className="flex shrink-0 gap-0.5">
              <button
                type="button"
                title={t("translate.listen")}
                onClick={() =>
                  void invoke("listen_tts", {
                    serviceId: options?.General?.ActiveServices?.[0] ?? 1,
                    text: quickResult,
                    langId: options?.General?.LanguageTo ?? 17,
                    slower: false,
                  })
                }
                className="cursor-pointer rounded p-1 hover:bg-white/10"
              >
                <Volume2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                title={t("common.copy")}
                onClick={() => {
                  void invoke("set_clipboard", { text: quickResult });
                  showToast(t("common.copied"), quickResult, "success");
                }}
                className="cursor-pointer rounded p-1 hover:bg-white/10"
              >
                <Copy className="h-3 w-3" />
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Quick Controls Grid */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => {
            void invoke("hide_tray_flyout").catch(() => {});
            void invoke("open_screen_capture").catch(() => {});
          }}
          className="flex cursor-pointer items-center gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-2 text-left text-xs font-medium transition-colors hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)]"
        >
          <ScanText className="h-4 w-4 text-[var(--hibi-accent-text)]" />
          <span className="truncate">{t("nav.ocr_capture")}</span>
        </button>

        <button
          type="button"
          onClick={() => void toggleMouseMode()}
          className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors ${
            mouseModeOn
              ? "border-emerald-400/35 bg-emerald-500/15 text-[var(--hibi-text)]"
              : "border-[var(--hibi-border)] bg-[var(--hibi-surface)] hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)]"
          }`}
        >
          <span className="flex items-center gap-2">
            <MousePointerClick className="h-4 w-4 text-[var(--hibi-accent-text)]" />
            <span>{t("ui_windows.mouse")}</span>
          </span>
          <span className="text-[10px] font-semibold">
            {mouseModeOn ? t("common.on") : t("common.off")}
          </span>
        </button>

        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-2 text-xs font-medium">
          <span className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-[var(--hibi-accent-text)]" />
            <span>{t("settings.tabs.hotkeys")}</span>
          </span>
          <Switch
            aria-label={t("settings.tabs.hotkeys")}
            checked={options?.HotKeys?.EnableHotKeys !== false}
            onCheckedChange={(v) => void toggleHotkeys(v)}
          />
        </label>

        <button
          type="button"
          onClick={() => openMainAt("history")}
          className="flex cursor-pointer items-center gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-2 text-left text-xs font-medium transition-colors hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)]"
        >
          <Clock className="h-4 w-4 text-[var(--hibi-accent-text)]" />
          <span>{t("nav.history")}</span>
        </button>
      </div>

      {/* Mouse mode selector strip */}
      {mouseModeOn ? (
        <div className="flex items-center gap-1 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-1 text-[11px]">
          {(
            [
              [0, t("ui_windows.modo_icone")],
              [1, t("ui_windows.modo_traduzir")],
              [2, t("ui_windows.modo_traduzir_ler")],
            ] as const
          ).map(([m, lbl]) => (
            <button
              key={m}
              type="button"
              onClick={() => void setMouseActionMode(m)}
              className={`flex-1 cursor-pointer rounded-lg border py-1 font-medium transition-colors ${
                (options?.General?.MouseMode ?? 0) === m
                  ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                  : "border-transparent text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      ) : null}

      {/* Quick Theme Surface + Accents */}
      <div className="space-y-2 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-semibold text-[var(--hibi-text)]">{t("ui_windows.tema_instantaneo")}</span>
          <button
            type="button"
            onClick={() => openMainAt("theme")}
            className="cursor-pointer text-[10px] font-medium text-[var(--hibi-accent-text)] hover:underline"
          >
            {t("ui_windows.personalizar")} </button>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {surfacePresets.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-label={s.label}
              onClick={() => updateHibiTheme({ surface: s.id as SurfaceMode })}
              className={`cursor-pointer truncate rounded-lg border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                hibiTheme.surface === s.id
                  ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                  : "border-[var(--hibi-border)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {s.id === "cozy-dark" ? t("ui_themes.surface_cozy_short") : s.label}
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between pt-0.5">
          {ACCENT_PRESETS.map((a) => {
            const col = oklchToHex(0.68, a.chroma, a.hue);
            const active = Math.abs(hibiTheme.accentHue - a.hue) < 10;
            return (
              <button
                key={a.id}
                type="button"
                title={a.name}
                aria-label={a.name}
                onClick={() => updateHibiTheme({ accentHue: a.hue, accentChroma: a.chroma })}
                className={`h-4 w-4 cursor-pointer rounded-full border ${
                  active ? "border-white" : "border-transparent"
                }`}
                style={{ background: col }}
              />
            );
          })}
        </div>
      </div>

      {/* Future Companion Modules teaser */}
      <div className="flex items-center justify-between gap-1 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-1.5 text-[10px] text-[var(--hibi-text-muted)]">
        <span className="font-medium">{t("common.soon")}:</span>
        <span className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1"><HibiModuleIcon name="water" size={14} /> {t("ui_windows.agua")}</span>
          <span className="inline-flex items-center gap-1"><HibiModuleIcon name="media" size={14} /> {t("ui_windows.midia")}</span>
          <span className="inline-flex items-center gap-1"><HibiModuleIcon name="live" size={14} /> {t("ui_windows.lives")}</span>
          <span className="inline-flex items-center gap-1"><HibiModuleIcon name="manga-lens" size={14} /> {t("ui_windows.manga")}</span>
        </span>
      </div>
    </div>
  );
}
