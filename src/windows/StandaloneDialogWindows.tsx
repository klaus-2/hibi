import { Suspense, lazy, useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { invoke, listen, windowControls } from "@/lib/tauri";
import { APP_VERSION } from "@/lib/githubUpdater";
import { Titlebar } from "@/components/ui/Titlebar";
import { HibiLogo } from "@/components/ui/HibiLogo";
import { HibiStampAsset } from "@/components/mascot/HibiAssets";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

const SettingsView = lazy(() =>
  import("@/views/SettingsView").then((m) => ({ default: m.SettingsView }))
);
const DictionaryView = lazy(() =>
  import("@/views/DictionaryView").then((m) => ({ default: m.DictionaryView }))
);
const HistoryView = lazy(() =>
  import("@/views/HistoryView").then((m) => ({ default: m.HistoryView }))
);
const KeyboardView = lazy(() =>
  import("@/views/KeyboardView").then((m) => ({ default: m.KeyboardView }))
);
const WhatsNewModal = lazy(() =>
  import("@/components/updates/WhatsNewModal").then((m) => ({ default: m.WhatsNewModal }))
);

function DialogPaneFallback() {
  return <div className="h-full w-full bg-[var(--hibi-bg)]" aria-hidden="true" />;
}

export function StandaloneDialogWindow({
  kind,
  query,
}: {
  kind: string;
  query: string;
}) {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const whatsNewOpen = useHibiStore((s) => s.whatsNewOpen);
  const [liveQuery, setLiveQuery] = useState(query);

  useEffect(() => {
    setLiveQuery(query);
  }, [query]);

  // Keep pooled standalone dialog windows synchronized when reopened with a fresh query
  useEffect(() => {
    let unsub: (() => void) | null = null;
    void listen<string>("hibi://window-query", (nextQuery) => {
      setLiveQuery(typeof nextQuery === "string" ? nextQuery : "");
    }).then((fn) => {
      unsub = fn;
    });
    return () => {
      unsub?.();
    };
  }, []);

  // Reveal deferred-visible dialog window immediately after initial layout paint
  // (skipped when silently pre-warmed in background with ?prewarm=1).
  useEffect(() => {
    const isPrewarm = new URLSearchParams(window.location.search).get("prewarm") === "1";
    if (isPrewarm) return;
    let cancelled = false;
    const raf1 = window.requestAnimationFrame(() => {
      if (cancelled) return;
      void invoke("reveal_window", { label: kind }).catch(() => {});
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
    };
  }, [kind]);

  const params = new URLSearchParams(
    liveQuery.startsWith("?") ? liveQuery : "?" + liveQuery
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        void windowControls.closeSelf(kind, false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [kind]);

  const titles: Record<string, string> = {
    options: `Hibi — ${t("nav.settings")}`,
    dictionary: `Hibi — ${t("nav.dictionary")}`,
    history: `Hibi — ${t("nav.history")}`,
    keyboard: `Hibi — ${t("nav.keyboard")}`,
    about: "Hibi",
    languages: `Hibi — ${t("settings.tabs.languages")}`,
    info: params.get("title") || "Hibi",
  };

  const closeSelf = () => void windowControls.closeSelf(kind, false);

  return (
    <div className="hibi-shell relative flex h-full w-full flex-col overflow-hidden">
      <Titlebar
        windowLabel={kind}
        title={titles[kind] ?? "Hibi"}
        sizable={kind === "options" || kind === "dictionary" || kind === "history"}
        showQuickMeta={false}
      />

      <main className="min-h-0 flex-1 overflow-hidden">
        <Suspense fallback={<DialogPaneFallback />}>
          {kind === "options" ? <SettingsView onClose={closeSelf} /> : null}
          {kind === "languages" ? <SettingsView onClose={closeSelf} initialPage={3} /> : null}
          {kind === "dictionary" ? (
            <DictionaryView initialWord={params.get("word") || ""} />
          ) : null}
          {kind === "history" ? <HistoryView /> : null}
          {kind === "keyboard" ? <KeyboardView onClose={closeSelf} /> : null}
          {kind === "about" ? <AboutContent onClose={closeSelf} /> : null}
          {kind === "info" ? (
            <div className="flex h-full flex-col gap-3 p-4">
              <div className="hibi-glass hibi-scroll flex-1 whitespace-pre-wrap p-3 text-xs leading-relaxed">
                {params.get("text") || boot?.locale?.help_text || "Hibi Desktop Companion"}
              </div>
              <div className="flex justify-end">
                <Button size="sm" variant="primary" onClick={closeSelf}>
                  OK
                </Button>
              </div>
            </div>
          ) : null}
        </Suspense>
      </main>

      {(kind === "options" || kind === "about") && whatsNewOpen ? (
        <Suspense fallback={null}>
          <WhatsNewModal />
        </Suspense>
      ) : null}
    </div>
  );
}

function AboutContent({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const updateStatus = useHibiStore((s) => s.updateStatus);
  const refreshUpdateStatus = useHibiStore((s) => s.refreshUpdateStatus);
  const openWhatsNew = useHibiStore((s) => s.openWhatsNew);

  // Read fast cached updater state from Rust/memory instead of blocking mount on a live GitHub fetch
  useEffect(() => {
    void refreshUpdateStatus();
  }, [refreshUpdateStatus]);

  const updStatus =
    (updateStatus.state === "available" || updateStatus.state === "ready") &&
    updateStatus.latest_version
      ? t("titlebar.update_available", { version: updateStatus.latest_version })
      : `Hibi v${APP_VERSION}`;

  return (
    <div className="flex h-full flex-col items-center gap-3 p-5 text-center">
      <div className="flex items-center gap-3">
        <HibiLogo size={52} />
        <HibiStampAsset name="hibi-founder" size={52} />
      </div>
      <div>
        <h1 className="text-lg font-semibold text-[var(--hibi-text)]">Hibi</h1>
        <p className="text-xs text-[var(--hibi-text-muted)]">
          v{APP_VERSION} {t("ui_windows.tauri_2_rust_react_19")}{" "}
        </p>
      </div>
      <div className="hibi-glass hibi-scroll w-full flex-1 whitespace-pre-wrap p-3 text-left text-[11px] text-[var(--hibi-text-muted)]">
        {boot?.license_text || t("ui_windows.about_tagline")}
      </div>
      <div className="flex w-full flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-[var(--hibi-text-muted)]">{updStatus}</span>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => openWhatsNew()}>
            <Sparkles className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
            <span>{t("palette.cmd_whats_new")}</span>
          </Button>
          <Button size="sm" variant="primary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      </div>
    </div>
  );
}
