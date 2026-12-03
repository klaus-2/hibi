import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { invoke, windowControls } from "@/lib/tauri";
import { APP_VERSION } from "@/lib/githubUpdater";
import { Titlebar } from "@/components/ui/Titlebar";
import { HibiLogo } from "@/components/ui/HibiLogo";
import { HibiStampAsset } from "@/components/mascot/HibiAssets";
import { Button } from "@/components/ui/Button";
import { WhatsNewModal } from "@/components/updates/WhatsNewModal";
import { SettingsView } from "@/views/SettingsView";
import { DictionaryView } from "@/views/DictionaryView";
import { HistoryView } from "@/views/HistoryView";
import { KeyboardView } from "@/views/KeyboardView";
import { useI18n } from "@/lib/i18n/useI18n";
import type { UpdateCheckResult } from "@/types/hibi";

export function StandaloneDialogWindow({
  kind,
  query,
}: {
  kind: string;
  query: string;
}) {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const params = new URLSearchParams(query.startsWith("?") ? query : "?" + query);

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
        {kind === "options" ? <SettingsView onClose={closeSelf} /> : null}
        {kind === "languages" ? <SettingsView onClose={closeSelf} initialPage={3} /> : null}
        {kind === "dictionary" ? <DictionaryView initialWord={params.get("word") || ""} /> : null}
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
      </main>

      {kind === "options" || kind === "about" ? <WhatsNewModal /> : null}
    </div>
  );
}

function AboutContent({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const openWhatsNew = useHibiStore((s) => s.openWhatsNew);
  const [updStatus, setUpdStatus] = useState(() => t("common.loading"));

  useEffect(() => {
    invoke<UpdateCheckResult>("check_updates")
      .then((res) => {
        setUpdStatus(
          res.update_available
            ? t("titlebar.update_available", { version: res.latest_version })
            : `Hibi v${APP_VERSION}`
        );
      })
      .catch(() => setUpdStatus(`Hibi v${APP_VERSION}`));
  }, [t]);

  return (
    <div className="flex h-full flex-col items-center gap-3 p-5 text-center">
      <div className="flex items-center gap-3">
        <HibiLogo size={52} />
        <HibiStampAsset name="hibi-founder" size={52} />
      </div>
      <div>
        <h1 className="text-lg font-semibold text-[var(--hibi-text)]">Hibi</h1>
        <p className="text-xs text-[var(--hibi-text-muted)]">
          v{APP_VERSION} {t("ui_windows.tauri_2_rust_react_19")} </p>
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
