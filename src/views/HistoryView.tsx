import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, ChevronDown, Copy, Download, Search, Star, Trash2, Volume2 } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { emit, invoke, listen, saveFilePathDialog } from "@/lib/tauri";
import { WEB_HISTORY_STORAGE_KEY, invalidateWebHistoryCache } from "@/lib/runtime/webEventBus";
import { HibiIllustrationAsset } from "@/components/mascot/HibiAssets";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { useI18n } from "@/lib/i18n/useI18n";
import type { ExportedHistoryPayload, HistoryEntry } from "@/types/hibi";

export function HistoryView() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const setActiveTab = useHibiStore((s) => s.setActiveTab);
  const showToast = useHibiStore((s) => s.showToast);
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [filter, setFilter] = useState("");
  const [favOnly, setFavOnly] = useState(Boolean(options?.Application?.HistoryFilterFavorites));
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [exportOpen, setExportOpen] = useState(false);

  useEffect(() => {
    void invoke<HistoryEntry[]>("get_history").then((list) => setEntries(list ?? []));
    const unsub = listen<HistoryEntry[]>("hibi://history-updated", (list) => {
      setEntries(list ?? []);
    });
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === WEB_HISTORY_STORAGE_KEY || ev.key === null) {
        invalidateWebHistoryCache();
        void invoke<HistoryEntry[]>("get_history").then((list) => setEntries(list ?? []));
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      void unsub.then((fn) => fn());
    };
  }, []);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const out: { idx: number; entry: HistoryEntry }[] = [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (favOnly && !entry[2]) continue;
      if (q) {
        const hitSrc = entry[0].toLowerCase().includes(q);
        const hitTr = entry[1].some((t) => t[3].toLowerCase().includes(q));
        if (!hitSrc && !hitTr) continue;
      }
      out.push({ idx: i, entry });
    }
    return out;
  }, [entries, favOnly, filter]);

  const handleExport = async (pluginName: string) => {
    setExportOpen(false);
    const slice = filtered.slice().reverse().map((x) => x.entry);
    const res = await invoke<ExportedHistoryPayload>("export_history", {
      pluginName,
      entries: slice,
    });
    const path = await saveFilePathDialog({
      title: t("ui_misc.exportar_historico", { pluginName: pluginName }),
      defaultPath: `Hibi-History.${res.extension}`,
      filters: [{ name: res.description || pluginName, extensions: [res.extension] }],
    }).catch(() => null);
    if (path) {
      showToast(t("ui_misc.exportado", { pluginName: pluginName }));
    } else {
      const blob = new Blob([res.content], { type: "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Hibi-History.${res.extension}`;
      a.click();
    }
  };

  return (
    <div className="flex h-full flex-col gap-2.5 p-3 sm:p-4">
      <div className="hibi-glass flex flex-wrap items-center gap-2 px-3 py-2">
        <div className="relative flex min-w-[160px] flex-1 items-center">
          <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("history.search_placeholder")}
            className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-3 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <Button
          size="sm"
          variant={favOnly ? "accentSoft" : "secondary"}
          onClick={() => setFavOnly((v) => !v)}
          title={t("history.favorites_only")}
        >
          <Star className={`h-3.5 w-3.5 ${favOnly ? "fill-amber-400 text-amber-400" : ""}`} />
          <span>{t("history.favorites")}</span>
        </Button>

        <Popover
          open={exportOpen}
          onOpenChange={setExportOpen}
          trigger={
            <Button size="sm" variant="secondary">
              <Download className="h-3.5 w-3.5" />
              <span>{t("common.export")}</span>
              <ChevronDown className="h-3 w-3" />
            </Button>
          }
          className="w-44"
        >
          <div className="space-y-1">
            {(boot?.history_plugins ?? []).map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => void handleExport(p.name)}
                className="block w-full rounded px-2.5 py-1.5 text-start text-xs hover:bg-[var(--hibi-accent-soft)]"
              >
                {p.name} (*.{p.name.toLowerCase()})
              </button>
            ))}
          </div>
        </Popover>

        <Button
          size="sm"
          variant="danger"
          onClick={async () => {
            const list = await invoke<HistoryEntry[]>("clear_history");
            setEntries(list ?? []);
            showToast(t("history.cleared_toast"));
          }}
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>{t("common.clear")}</span>
        </Button>
      </div>

      <div className="hibi-glass hibi-scroll min-h-0 flex-1 space-y-1.5 p-2.5">
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 py-8 text-center text-xs text-[var(--hibi-text-muted)]">
            <HibiIllustrationAsset name="no-history" width={220} className="max-w-full rounded-xl" />
            <span>{t("history.empty_hint")}</span>
          </div>
        ) : (
          filtered.map(({ idx, entry }) => {
            const [src, trs, fav] = entry;
            const isOpen = expanded[idx] ?? Boolean(options?.General?.ExpandHistoryItems);
            return (
              <div
                key={`${idx}-${src.slice(0, 18)}`}
                className="rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setExpanded((prev) => ({ ...prev, [idx]: !isOpen }))}
                    className="min-w-0 flex-1 text-start"
                  >
                    <div dir="auto" className="line-clamp-2 text-xs font-medium text-[var(--hibi-text)]">
                      {src}
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      title={t("history.open_in_translator")}
                      aria-label={t("history.open_in_translator")}
                      onClick={() => {
                        void emit("hibi://load-history-item", { entry });
                        setActiveTab("translate");
                      }}
                    >
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title={t("translate.listen")}
                      aria-label={t("translate.listen")}
                      onClick={() => {
                        const lang = trs[0]?.[1] ?? options?.General?.LanguageFrom ?? 17;
                        const svc = trs[0]?.[0] ?? 1;
                        void invoke("listen_tts", {
                          serviceId: svc,
                          text: src,
                          langId: lang,
                          slower: false,
                        });
                      }}
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title={t("translate.favorite")}
                      aria-label={t("translate.favorite")}
                      onClick={async () => {
                        const next = await invoke<HistoryEntry[]>("toggle_history_favorite", {
                          source: src,
                          favorite: !fav,
                        });
                        setEntries(next ?? []);
                      }}
                    >
                      <Star
                        className={`h-3.5 w-3.5 ${
                          fav ? "fill-amber-400 text-amber-400" : "text-[var(--hibi-text-muted)]"
                        }`}
                      />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title={t("common.delete")}
                      aria-label={t("common.delete")}
                      onClick={async () => {
                        const next = await invoke<HistoryEntry[]>("delete_history_item", {
                          index: idx,
                        });
                        setEntries(next ?? []);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {isOpen && trs.length > 0 ? (
                  <div className="mt-2 space-y-1.5 border-t border-[var(--hibi-border)] pt-2">
                    {trs.map(([svcId, , , tr], tIdx) => {
                      const svc = boot?.services.find((s) => s.id === svcId);
                      return (
                        <div
                          key={`${svcId}-${tIdx}`}
                          className="flex items-start justify-between gap-2 text-xs text-[var(--hibi-text-muted)]"
                        >
                          <span className="flex min-w-0 items-start gap-1.5">
                            {svc?.icon_data_url ? (
                              <img
                                src={svc.icon_data_url}
                                alt=""
                                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                              />
                            ) : null}
                            <span className="break-words text-[var(--hibi-text)]/90">{tr}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void invoke("set_clipboard", { text: tr })}
                            title={t("history.copy_translation")}
                            className="shrink-0 rounded p-1 hover:bg-[var(--hibi-accent-soft)] hover:text-[var(--hibi-text)]"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
