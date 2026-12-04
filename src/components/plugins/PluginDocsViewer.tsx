import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Code2, Copy, Download, FileText, Search, Wand2, X } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import type { PluginDocsBundle, PluginPackageBundle } from "@/lib/plugins/pluginTypes";
import {
  formatBytesCompact,
  getLocalizedPluginDocMeta,
  resolveInternalDocLink,
  searchPluginDocs,
} from "@/lib/plugins/pluginDocsCatalog";
import {
  getInitialEmbeddedPluginDocs,
  loadPluginDocsBundle,
} from "@/lib/plugins/pluginDocsLoader";
import { ChangelogRenderer } from "@/components/updates/ChangelogRenderer";
import { PluginScaffolderPanel } from "@/components/plugins/PluginScaffolderPanel";
import { Button } from "@/components/ui/Button";
import { invoke } from "@/lib/tauri";
import { useI18n } from "@/lib/i18n/useI18n";

const SOURCE_LABEL_KEYS: Record<PluginDocsBundle["source"], string> = {
  "embedded-binary": "ui_plugins.source_embedded_binary",
  "embedded-bundle": "ui_plugins.source_embedded_bundle",
  "server-fs": "ui_plugins.source_server_fs",
};

export function PluginDocsViewer({
  initialSlug,
  onOpenScaffoldInSideload,
}: {
  initialSlug?: string | null;
  onOpenScaffoldInSideload?: (bundle: PluginPackageBundle) => void;
} = {}) {
  const { t } = useI18n();
  const showToast = useHibiStore((s) => s.showToast);
  const readerRef = useRef<HTMLElement | null>(null);

  const [bundle, setBundle] = useState<PluginDocsBundle>(() => getInitialEmbeddedPluginDocs());
  const [selectedSlug, setSelectedSlug] = useState<string>(
    () => initialSlug || (getInitialEmbeddedPluginDocs().docs[0]?.slug ?? "overview")
  );
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    if (initialSlug) {
      setSelectedSlug(initialSlug);
    }
  }, [initialSlug]);

  useEffect(() => {
    let cancelled = false;
    void loadPluginDocsBundle().then((loaded) => {
      if (cancelled) return;
      setBundle(loaded);
      setSelectedSlug((prev) => {
        if (prev === "sdk-types" || prev === "scaffold") return prev;
        return loaded.docs.some((d) => d.slug === prev)
          ? prev
          : (loaded.docs[0]?.slug ?? "overview");
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const searchHits = useMemo(
    () => searchPluginDocs(bundle.docs, searchQuery),
    [bundle.docs, searchQuery]
  );

  const isSearching = searchQuery.trim().length > 0;
  const displayedDocs = useMemo(() => {
    if (!isSearching) return bundle.docs;
    const hitBySlug = new Map(searchHits.map((h) => [h.slug, h]));
    return bundle.docs
      .filter((d) => hitBySlug.has(d.slug))
      .sort((a, b) => (hitBySlug.get(b.slug)?.matchCount ?? 0) - (hitBySlug.get(a.slug)?.matchCount ?? 0));
  }, [bundle.docs, isSearching, searchHits]);

  const snippetBySlug = useMemo(
    () => new Map(searchHits.map((h) => [h.slug, h])),
    [searchHits]
  );

  const activeDoc = bundle.docs.find((d) => d.slug === selectedSlug) ?? null;

  const selectDocument = (slug: string) => {
    setSelectedSlug(slug);
    readerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleInternalLinkClick = (href: string) => {
    const targetSlug = resolveInternalDocLink(href, bundle.docs);
    if (targetSlug) {
      selectDocument(targetSlug);
    }
  };

  const handleDownloadSdk = () => {
    if (!bundle.sdkTypes) return;
    const blob = new Blob([bundle.sdkTypes], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "hibi-plugin-sdk.d.ts";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      data-testid="plugin-docs-viewer"
      className="grid min-h-[520px] grid-cols-1 gap-4 lg:grid-cols-[270px_1fr]"
    >
      {/* Documentation sidebar */}
      <aside className="flex flex-col gap-2.5 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3">
        <div className="flex items-baseline justify-between gap-2 px-1">
          <span className="whitespace-nowrap text-[10.5px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
            {t("ui_plugins.guias")}{bundle.docs.length})
          </span>
          <span
            data-testid="plugin-docs-source"
            className="truncate font-mono text-[10px] text-[var(--hibi-text-muted)] tabular-nums"
            title={`${t(SOURCE_LABEL_KEYS[bundle.source])} · ${formatBytesCompact(bundle.totalBytes)}`}
          >
            {t(SOURCE_LABEL_KEYS[bundle.source])}
          </span>
        </div>

        {/* Instant offline full-text search */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("ui_plugins.buscar_nos_guias_offline")}
            aria-label={t("ui_plugins.buscar_na_documentacao_de_plugins")}
            data-testid="plugin-docs-search"
            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] pl-8 pr-7 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/70 outline-none focus:border-[var(--hibi-accent-pill-border)]"
          />
          {isSearching ? (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label={t("settings.search_clear")}
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        <div className="space-y-1">
          {displayedDocs.length === 0 ? (
            <p className="px-2 py-4 text-center text-[11px] text-[var(--hibi-text-muted)]">
              {t("ui_plugins.nenhum_trecho_encontrado_para")}{searchQuery.trim()}&rdquo;.
            </p>
          ) : (
            displayedDocs.map((doc) => {
              const active = selectedSlug === doc.slug;
              const hit = isSearching ? snippetBySlug.get(doc.slug) : undefined;
              return (
                <button
                  key={doc.slug}
                  type="button"
                  data-testid={`plugin-doc-tab-${doc.slug}`}
                  onClick={() => selectDocument(doc.slug)}
                  className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                    active
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                      : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5 text-xs font-medium">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                      <span className="truncate">{getLocalizedPluginDocMeta(doc).title}</span>
                    </span>
                    {hit ? (
                      <span className="shrink-0 font-mono text-[10px] text-[var(--hibi-accent-text)] tabular-nums">
                        {hit.matchCount}×
                      </span>
                    ) : null}
                  </div>
                  <span className="block truncate font-mono text-[10px] opacity-75">
                    docs/plugins/{doc.fileName}
                  </span>
                  {hit ? (
                    <span className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug opacity-80">
                      {hit.snippet}
                    </span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>

        <div className="mt-auto space-y-1 border-t border-[var(--hibi-border)] pt-2">
          <button
            type="button"
            data-testid="plugin-doc-tab-scaffold"
            onClick={() => selectDocument("scaffold")}
            className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
              selectedSlug === "scaffold"
                ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <Wand2 className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
              <span>{t("ui_plugins.gerador_de_projeto_scaffold")}</span>
            </div>
            <span className="font-mono text-[10px] opacity-75">
              {t("ui_plugins.ts_js_6_hooks_zip_cli")} </span>
          </button>

          <button
            type="button"
            data-testid="plugin-doc-tab-sdk-types"
            onClick={() => selectDocument("sdk-types")}
            className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
              selectedSlug === "sdk-types"
                ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <Code2 className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
              <span>{t("ui_plugins.sdk_typescript_d_ts")}</span>
            </div>
            <span className="font-mono text-[10px] opacity-75">
              {t("ui_plugins.hibi_plugin_sdk_d_ts_v")}{bundle.apiVersion}
            </span>
          </button>
        </div>
      </aside>

      {/* Active document content */}
      <article
        ref={readerRef}
        data-testid="plugin-doc-reader"
        className="hibi-scroll max-h-[68vh] overflow-y-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-5"
      >
        {selectedSlug === "scaffold" ? (
          <PluginScaffolderPanel
            sdkTypes={bundle.sdkTypes}
            onOpenInSideload={onOpenScaffoldInSideload}
          />
        ) : selectedSlug === "sdk-types" ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] pb-3">
              <div>
                <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
                  {t("ui_plugins.contrato_typescript_oficial")} <code className="font-mono text-xs">hibi-plugin-sdk.d.ts</code>)
                </h3>
                <p className="text-xs text-[var(--hibi-text-muted)]">
                  {t("ui_plugins.api_estavel_e_versionada_v")}{bundle.apiVersion}{t("ui_plugins.embutida_para_autocompletar_e_tipagem_estr")} </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    void invoke("set_clipboard", { text: bundle.sdkTypes }).catch(() => {});
                    showToast(t("ui_plugins.definicoes_ts_copiadas"), undefined, "success");
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>{t("ui_plugins.copiar_sdk")}</span>
                </Button>
                <Button size="sm" variant="primary" onClick={handleDownloadSdk}>
                  <Download className="h-3.5 w-3.5" />
                  <span>{t("ui_plugins.baixar_d_ts")}</span>
                </Button>
              </div>
            </div>
            <pre className="hibi-scroll overflow-x-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-4 font-mono text-[11.5px] leading-relaxed text-[var(--hibi-text)]">
              <code>{bundle.sdkTypes || t("ui_plugins.sdk_definitions_unavailable")}</code>
            </pre>
          </div>
        ) : activeDoc ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--hibi-border)] pb-3">
              <div className="min-w-0 flex-1">
                <h3
                  data-testid="plugin-doc-active-title"
                  className="text-sm font-semibold text-[var(--hibi-text)]"
                >
                  {getLocalizedPluginDocMeta(activeDoc).title}
                </h3>
                <p className="text-xs text-[var(--hibi-text-muted)]">
                  {getLocalizedPluginDocMeta(activeDoc).summary}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--hibi-text-muted)]">
                  <FileText className="h-3.5 w-3.5" />
                  docs/plugins/{activeDoc.fileName}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="plugin-doc-copy-md"
                  onClick={() => {
                    void invoke("set_clipboard", { text: activeDoc.content }).catch(() => {});
                    showToast(t("ui_plugins.markdown_copiado"), activeDoc.fileName, "success");
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>{t("ui_plugins.copiar_md")}</span>
                </Button>
              </div>
            </div>
            <ChangelogRenderer
              markdown={activeDoc.content}
              onInternalLinkClick={handleInternalLinkClick}
            />
          </div>
        ) : null}
      </article>
    </div>
  );
}
