import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  Globe,
  ListTree,
  Plus,
  RotateCcw,
  Save,
  Search,
  Upload,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import {
  DEFAULT_REFERENCE_LOCALE,
  extractPlaceholders,
} from "@/lib/i18n/i18nEngine";
import {
  isValidLocaleCode,
  parseTomlLocale,
  serializeTomlLocale,
} from "@/lib/i18n/tomlCodec";
import type { LocaleDirection, ParsedTomlLocale } from "@/lib/i18n/i18nTypes";
import { Button } from "@/components/ui/Button";

type EditorMode = "visual" | "toml";
type KeyFilter = "all" | "missing" | "modified" | "warnings";

interface LanguageEditorPanelProps {
  onToast?: (msg: string, detail?: string, variant?: "success" | "info" | "error") => void;
}

export function LanguageEditorPanel({ onToast }: LanguageEditorPanelProps) {
  const {
    t,
    locale: activeUiLocale,
    dir,
    directionPreference,
    setDirectionPreference,
  } = useI18n();
  const uiLocales = useHibiStore((s) => s.uiLocales);
  const uiCoverageMap = useHibiStore((s) => s.uiCoverageMap);
  const setActiveUiLocale = useHibiStore((s) => s.setActiveUiLocale);
  const updateUiLocaleKey = useHibiStore((s) => s.updateUiLocaleKey);
  const saveRawTomlLocale = useHibiStore((s) => s.saveRawTomlLocale);
  const createCustomUiLocale = useHibiStore((s) => s.createCustomUiLocale);
  const resetUiLocaleToDefault = useHibiStore((s) => s.resetUiLocaleToDefault);
  const syncUiLocalesFromServer = useHibiStore((s) => s.syncUiLocalesFromServer);

  const [selectedCode, setSelectedCode] = useState<string>(activeUiLocale);
  const [langSearch, setLangSearch] = useState("");
  const [keySearch, setKeySearch] = useState("");
  const [keyFilter, setKeyFilter] = useState<KeyFilter>("all");
  const [sectionFilter, setSectionFilter] = useState<string>("all");
  const [editorMode, setEditorMode] = useState<EditorMode>("visual");

  // Raw TOML editor draft
  const [tomlDraft, setTomlDraft] = useState("");
  const [tomlDirty, setTomlDirty] = useState(false);

  // Create new custom locale inline form
  const [newLocaleOpen, setNewLocaleOpen] = useState(false);
  const [newCode, setNewCode] = useState("");
  const [newName, setNewName] = useState("");
  const [newNativeName, setNewNativeName] = useState("");
  const [newDirection, setNewDirection] = useState<LocaleDirection>("ltr");
  const [newAuthor, setNewAuthor] = useState("Hibi Community");
  const [newLocaleError, setNewLocaleError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void syncUiLocalesFromServer();
  }, [syncUiLocalesFromServer]);

  // Keep selectedCode valid if a custom locale was deleted
  const selectedLocale: ParsedTomlLocale | undefined =
    uiLocales[selectedCode] ?? uiLocales[activeUiLocale] ?? uiLocales[DEFAULT_REFERENCE_LOCALE];

  const effectiveSelectedCode = selectedLocale?.meta.code ?? DEFAULT_REFERENCE_LOCALE;
  const referenceLocale = uiLocales[DEFAULT_REFERENCE_LOCALE] ?? selectedLocale;
  const selectedCoverage = uiCoverageMap[effectiveSelectedCode];

  // Sync TOML draft when switching selected locale or when visual edits update rawToml
  useEffect(() => {
    if (!selectedLocale) return;
    if (!tomlDirty) {
      setTomlDraft(
        serializeTomlLocale(selectedLocale.meta, selectedLocale.messages)
      );
    }
  }, [selectedLocale, tomlDirty]);

  const sortedLocales = useMemo(() => {
    const all = Object.values(uiLocales);
    return all.sort((a, b) => {
      if (a.meta.code === DEFAULT_REFERENCE_LOCALE) return -1;
      if (b.meta.code === DEFAULT_REFERENCE_LOCALE) return 1;
      if (a.meta.code === "en") return -1;
      if (b.meta.code === "en") return 1;
      return a.meta.name.localeCompare(b.meta.name);
    });
  }, [uiLocales]);

  const filteredLocales = useMemo(() => {
    const q = langSearch.trim().toLowerCase();
    if (!q) return sortedLocales;
    return sortedLocales.filter(
      (loc) =>
        loc.meta.code.toLowerCase().includes(q) ||
        loc.meta.name.toLowerCase().includes(q) ||
        loc.meta.nativeName.toLowerCase().includes(q)
    );
  }, [sortedLocales, langSearch]);

  const overallStats = useMemo(() => {
    const reports = Object.values(uiCoverageMap);
    const count = reports.length;
    const avg =
      count === 0
        ? 100
        : Math.round(
            (reports.reduce((acc, r) => acc + r.percent, 0) / count) * 10
          ) / 10;
    const totalRefKeys = referenceLocale
      ? Object.keys(referenceLocale.messages).length
      : 0;
    const totalWarnings = reports.reduce(
      (acc, r) => acc + r.placeholderMismatches.length,
      0
    );
    return { count, avg, totalRefKeys, totalWarnings };
  }, [uiCoverageMap, referenceLocale]);

  const mismatchByKey = useMemo(() => {
    const map = new Map<string, { missing: string[]; extra: string[] }>();
    if (!selectedCoverage) return map;
    for (const m of selectedCoverage.placeholderMismatches) {
      map.set(m.key, { missing: m.missing, extra: m.extra });
    }
    return map;
  }, [selectedCoverage]);

  const allReferenceKeys = useMemo(() => {
    if (!referenceLocale) return [];
    const keys = new Set<string>(Object.keys(referenceLocale.messages));
    if (selectedLocale) {
      for (const k of Object.keys(selectedLocale.messages)) {
        keys.add(k);
      }
    }
    return Array.from(keys).sort((a, b) => a.localeCompare(b));
  }, [referenceLocale, selectedLocale]);

  const availableSections = useMemo(() => {
    const set = new Set<string>();
    for (const k of allReferenceKeys) {
      set.add(k.includes(".") ? k.slice(0, k.indexOf(".")) : "common");
    }
    return Array.from(set).sort();
  }, [allReferenceKeys]);

  const filteredKeys = useMemo(() => {
    const q = keySearch.trim().toLowerCase();
    const refMsgs = referenceLocale?.messages ?? {};
    const targetMsgs = selectedLocale?.messages ?? {};

    return allReferenceKeys.filter((key) => {
      const section = key.includes(".") ? key.slice(0, key.indexOf(".")) : "common";
      if (sectionFilter !== "all" && section !== sectionFilter) return false;

      const targetVal = targetMsgs[key] ?? "";
      const refVal = refMsgs[key] ?? "";

      if (keyFilter === "missing" && targetVal.trim().length > 0) return false;
      if (keyFilter === "warnings" && !mismatchByKey.has(key)) return false;
      if (keyFilter === "modified" && !selectedLocale?.isModified) return false;

      if (q) {
        const hay = `${key} ${refVal} ${targetVal}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    allReferenceKeys,
    keySearch,
    keyFilter,
    sectionFilter,
    referenceLocale,
    selectedLocale,
    mismatchByKey,
  ]);

  // Live validation of raw TOML buffer
  const tomlValidation = useMemo(() => {
    if (editorMode !== "toml") return { ok: true as const, keyCount: 0 };
    try {
      const parsed = parseTomlLocale(tomlDraft, {
        fallbackCode: effectiveSelectedCode,
      });
      return {
        ok: true as const,
        keyCount: Object.keys(parsed.messages).length,
        code: parsed.meta.code,
      };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [editorMode, tomlDraft, effectiveSelectedCode]);

  const handleSelectLocale = (code: string) => {
    setSelectedCode(code);
    setTomlDirty(false);
    setSectionFilter("all");
  };

  const handleActivateLocale = (code: string) => {
    setActiveUiLocale(code);
    const meta = uiLocales[code]?.meta;
    onToast?.(
      `${meta?.nativeName ?? code} (${code})`,
      meta?.direction === "rtl" ? t("i18n.ui_updated_rtl_toast") : t("i18n.ui_updated_toast"),
      "success"
    );
  };

  const handleExportToml = () => {
    if (!selectedLocale) return;
    const content = serializeTomlLocale(selectedLocale.meta, selectedLocale.messages);
    const blob = new Blob([content], { type: "application/toml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${selectedLocale.meta.code}.toml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onToast?.(t("ui_i18n_editor.exportado_toml", { code: selectedLocale.meta.code }), undefined, "info");
  };

  const handleImportTomlFile = async (file: File) => {
    try {
      const raw = await file.text();
      const fallbackCode = file.name.replace(/\.toml$/i, "");
      const parsed = parseTomlLocale(raw, { fallbackCode });
      await saveRawTomlLocale(parsed.meta.code, raw);
      setSelectedCode(parsed.meta.code);
      setTomlDirty(false);
      onToast?.(
        t("ui_i18n_editor.importado", { nativeName: parsed.meta.nativeName, code: parsed.meta.code }),
        t("ui_i18n_editor.chaves_carregadas", { v1: Object.keys(parsed.messages).length }),
        "success"
      );
    } catch (err) {
      onToast?.(
        t("ui_i18n_editor.falha_ao_importar_toml"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  };

  const handleSaveRawToml = async () => {
    if (!tomlValidation.ok) return;
    try {
      const saved = await saveRawTomlLocale(effectiveSelectedCode, tomlDraft);
      setSelectedCode(saved.meta.code);
      setTomlDirty(false);
      onToast?.(
        t("ui_i18n_editor.toml_salvo", { code: saved.meta.code }),
        t("ui_i18n_editor.chaves_count", { count: Object.keys(saved.messages).length }),
        "success"
      );
    } catch (err) {
      onToast?.(
        t("ui_i18n_editor.erro_ao_salvar_toml"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  };

  const handleCreateCustomLocale = async () => {
    setNewLocaleError(null);
    const trimmedCode = newCode.trim();
    if (!isValidLocaleCode(trimmedCode)) {
      setNewLocaleError(t("ui_i18n_editor.codigo_bcp47_invalido"));
      return;
    }
    if (!newName.trim()) {
      setNewLocaleError(t("ui_i18n_editor.informe_nome_idioma"));
      return;
    }
    try {
      const created = await createCustomUiLocale({
        code: trimmedCode,
        name: newName.trim(),
        nativeName: newNativeName.trim() || newName.trim(),
        direction: newDirection,
        author: newAuthor.trim() || "Hibi User",
      });
      setSelectedCode(created.meta.code);
      setTomlDirty(false);
      setKeyFilter("all");
      setNewLocaleOpen(false);
      setNewCode("");
      setNewName("");
      setNewNativeName("");
      setNewDirection("ltr");
      onToast?.(
        t("ui_i18n_editor.idioma_criado", { nativeName: created.meta.nativeName, code: created.meta.code }),
        t("ui_i18n_editor.0_cobertura_inicial_pronto_para_traduzir"),
        "success"
      );
    } catch (err) {
      setNewLocaleError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleResetSelected = async () => {
    if (!selectedLocale) return;
    const code = selectedLocale.meta.code;
    await resetUiLocaleToDefault(code);
    setTomlDirty(false);
    if (!selectedLocale.isBuiltIn) {
      setSelectedCode(DEFAULT_REFERENCE_LOCALE);
    }
    onToast?.(
      selectedLocale.isBuiltIn
        ? t("ui_i18n_editor.idioma_restaurado_para_o_toml_padrao", { code: code })
        : t("ui_i18n_editor.idioma_personalizado_removido", { code: code }),
      undefined,
      "info"
    );
  };

  const activeMeta = uiLocales[activeUiLocale]?.meta;

  return (
    <div className="space-y-4" data-hibi-i18n-editor="true">
      {/* Top Header & KPI Telemetry Strip (zero pills — crisp tabular metadata) */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-tight text-[var(--hibi-text)]">
            {t("i18n.title")}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
            {t("i18n.subtitle")}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".toml,text/plain"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportTomlFile(file);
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
            <span>{t("i18n.import_toml")}</span>
          </Button>
          <Button
            size="sm"
            variant="primary"
            className="whitespace-nowrap"
            onClick={() => {
              setNewLocaleError(null);
              setNewLocaleOpen((v) => !v);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("i18n.new_locale")}</span>
          </Button>
        </div>
      </div>

      {/* Summary Metric Strip */}
      <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3 sm:grid-cols-4">
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("i18n.active_language")}
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5 truncate text-sm font-semibold text-[var(--hibi-text)]">
            <span className="truncate">{activeMeta?.nativeName ?? activeUiLocale}</span>
            <span className="font-mono text-[11px] font-normal text-[var(--hibi-text-muted)]">
              {activeUiLocale}
            </span>
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            TOML
          </div>
          <div
            data-hibi-i18n-locale-count={overallStats.count}
            className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[var(--hibi-text)]"
          >
            {overallStats.count}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("i18n.average_coverage")}
          </div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-emerald-400">
            {overallStats.avg.toFixed(1)}%
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("i18n.reference_keys")}
          </div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[var(--hibi-text)]">
            {overallStats.totalRefKeys}
            {overallStats.totalWarnings > 0 ? (
              <span className="ms-2 text-[11px] font-medium text-amber-400">
                · {overallStats.totalWarnings} {t("ui_i18n_editor.avisos")}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* Document Direction Control (Real HTML dir="ltr" / dir="rtl") */}
      <div
        data-testid="rtl-direction-control"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--hibi-text)]">
            <span>{t("settings.direction_title")}</span>
            <code
              dir="ltr"
              data-testid="active-dir-indicator"
              className="rounded border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--hibi-accent-text)]"
            >
              dir=&quot;{dir}&quot;
            </code>
          </div>
          <p dir="auto" className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
            {t("settings.direction_auto")} · {t("settings.direction_ltr")} · {t("settings.direction_rtl")}
          </p>
        </div>

        <div
          role="group"
          aria-label={t("settings.direction_title")}
          className="inline-flex shrink-0 items-center gap-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5 text-xs"
        >
          {(
            [
              {
                id: "auto",
                label: `${t("settings.direction_auto")} (${(activeMeta?.direction ?? "ltr").toUpperCase()})`,
              },
              { id: "ltr", label: "LTR" },
              { id: "rtl", label: "RTL" },
            ] as const
          ).map((opt) => {
            const active = directionPreference === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`dir-pref-${opt.id}`}
                aria-pressed={active}
                onClick={() => {
                  setDirectionPreference(opt.id);
                  onToast?.(
                    opt.label,
                    `HTML dir="${opt.id === "auto" ? activeMeta?.direction ?? "ltr" : opt.id}"`,
                    "info"
                  );
                }}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-[11.5px] font-medium whitespace-nowrap transition-colors ${
                  active
                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Inline New Custom Locale Form */}
      {newLocaleOpen ? (
        <div
          data-hibi-new-locale-form="true"
          className="rounded-xl border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-surface)] p-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--hibi-text)]">
              {t("ui_i18n_editor.criar_novo_idioma_toml")} </h3>
            <button
              type="button"
              onClick={() => setNewLocaleOpen(false)}
              className="rounded p-1 text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
              aria-label={t("common.close")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="space-y-1 text-xs">
              <span className="text-[var(--hibi-text-muted)]">{t("ui_i18n_editor.codigo_bcp_47")}</span>
              <input
                type="text"
                dir="ltr"
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                placeholder={t("ui_i18n_editor.ex_bcp47_placeholder")}
                className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-[var(--hibi-text-muted)]">{t("ui_i18n_editor.nome_en")}</span>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Esperanto"
                className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-[var(--hibi-text-muted)]">{t("ui_i18n_editor.nome_nativo")}</span>
              <input
                type="text"
                value={newNativeName}
                onChange={(e) => setNewNativeName(e.target.value)}
                placeholder="Esperanto"
                className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-[var(--hibi-text-muted)]">{t("ui_i18n_editor.direcao")}</span>
              <select
                value={newDirection}
                onChange={(e) =>
                  setNewDirection(e.target.value === "rtl" ? "rtl" : "ltr")
                }
                className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              >
                <option value="ltr">{t("ui_i18n_editor.ltr_esquerda_direita")}</option>
                <option value="rtl">{t("ui_i18n_editor.rtl_direita_esquerda")}</option>
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-[var(--hibi-text-muted)]">{t("ui_i18n_editor.autor")}</span>
              <input
                type="text"
                value={newAuthor}
                onChange={(e) => setNewAuthor(e.target.value)}
                placeholder={t("ui_i18n_editor.seu_nome")}
                className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </label>
          </div>
          {newLocaleError ? (
            <p className="mt-2 text-xs text-rose-400">{newLocaleError}</p>
          ) : null}
          <div className="mt-3 flex justify-end gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setNewLocaleOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button size="sm" variant="primary" onClick={() => void handleCreateCustomLocale()}>
              {t("ui_i18n_editor.criar_arquivo_toml")} </Button>
          </div>
        </div>
      ) : null}

      {/* Main Split Workspace: Left 19-Language Directory + Right Dual-Mode Editor */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[270px_minmax(0,1fr)]">
        {/* Left Directory of all 19+ TOML Locales */}
        <section
          aria-label={t("ui_i18n_editor.catalogo_de_idiomas_toml")}
          className="flex max-h-[620px] flex-col overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
        >
          <div className="border-b border-[var(--hibi-border)] p-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
              <input
                type="text"
                value={langSearch}
                onChange={(e) => setLangSearch(e.target.value)}
                placeholder={t("i18n.search_languages")}
                className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </div>
          </div>

          <div className="flex-1 divide-y divide-[var(--hibi-border)]/60 overflow-y-auto">
            {filteredLocales.map((loc) => {
              const cov = uiCoverageMap[loc.meta.code];
              const pct = cov?.percent ?? 0;
              const missing = cov?.missingKeys.length ?? 0;
              const isSelected = loc.meta.code === effectiveSelectedCode;
              const isActive = loc.meta.code === activeUiLocale;

              return (
                <button
                  key={loc.meta.code}
                  type="button"
                  data-hibi-locale-item={loc.meta.code}
                  onClick={() => handleSelectLocale(loc.meta.code)}
                  className={`flex w-full cursor-pointer flex-col gap-1.5 px-3 py-2.5 text-start transition-colors ${
                    isSelected
                      ? "bg-[var(--hibi-accent-pill-bg)]/70"
                      : "hover:bg-[var(--hibi-elevated)]/60"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 truncate text-[12.5px] font-semibold text-[var(--hibi-text)]">
                        <span className="truncate">{loc.meta.nativeName}</span>
                        {isActive ? (
                          <span className="shrink-0 text-[10px] font-semibold text-[var(--hibi-accent-text)]">
                            · {t("i18n.active_badge")}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
                        <span className="font-mono">{loc.meta.code}</span>
                        <span>·</span>
                        <span className="truncate">{loc.meta.name}</span>
                        {loc.meta.direction === "rtl" ? (
                          <span className="font-mono text-[10px] font-semibold text-amber-400">
                            · RTL
                          </span>
                        ) : null}
                        {loc.isModified ? (
                          <span className="text-[10px] text-[var(--hibi-accent-text)]">
                            · {t("common.edited")}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="shrink-0 text-end font-mono tabular-nums">
                      <div
                        className={`text-xs font-semibold ${
                          pct >= 100
                            ? "text-emerald-400"
                            : pct >= 70
                              ? "text-amber-400"
                              : "text-rose-400"
                        }`}
                      >
                        {pct.toFixed(pct === 100 ? 0 : 1)}%
                      </div>
                      <div className="text-[10px] text-[var(--hibi-text-muted)]">
                        {t("i18n.missing_count", { count: missing })}
                      </div>
                    </div>
                  </div>

                  {/* Ultra-clean 3px coverage bar */}
                  <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--hibi-border)]">
                    <div
                      className={`h-full rounded-full transition-all ${
                        pct >= 100
                          ? "bg-emerald-500"
                          : pct >= 70
                            ? "bg-amber-500"
                            : "bg-rose-500"
                      }`}
                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Right Editor Pane */}
        {selectedLocale ? (
          <section className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
            {/* Selected Locale Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hibi-border)] px-4 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Globe className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                  <h3 className="truncate text-[14px] font-semibold text-[var(--hibi-text)]">
                    {selectedLocale.meta.nativeName}
                  </h3>
                  <span className="font-mono text-xs text-[var(--hibi-text-muted)]">
                    {selectedLocale.meta.code}.toml
                  </span>
                  <span className="text-xs text-[var(--hibi-text-muted)]">
                    · {selectedLocale.meta.direction.toUpperCase()}
                  </span>
                </div>
                <div
                  data-hibi-selected-coverage={selectedCoverage?.percent ?? 0}
                  className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--hibi-text-muted)] tabular-nums"
                >
                  <span>
                    {t("i18n.keys_progress", {
                      translated: selectedCoverage?.translatedKeys ?? 0,
                      total: selectedCoverage?.totalKeys ?? 0,
                    })}
                  </span>
                  <span>·</span>
                  <span
                    className={
                      (selectedCoverage?.percent ?? 0) >= 100
                        ? "font-semibold text-emerald-400"
                        : "font-semibold text-amber-400"
                    }
                  >
                    {(selectedCoverage?.percent ?? 0).toFixed(1)}%
                  </span>
                  {(selectedCoverage?.placeholderMismatches.length ?? 0) > 0 ? (
                    <>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1 font-medium text-amber-400">
                        <AlertTriangle className="h-3 w-3" />
                        {selectedCoverage?.placeholderMismatches.length} {t("ui_i18n_editor.aviso_s_de_variavel")} </span>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {effectiveSelectedCode === activeUiLocale ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled
                    className="whitespace-nowrap opacity-80"
                  >
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span>{t("i18n.active_badge")}</span>
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="primary"
                    data-hibi-activate-locale={effectiveSelectedCode}
                    className="whitespace-nowrap"
                    onClick={() => handleActivateLocale(effectiveSelectedCode)}
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{t("i18n.use_language")}</span>
                  </Button>
                )}

                <Button
                  size="sm"
                  variant="secondary"
                  className="whitespace-nowrap"
                  onClick={handleExportToml}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{t("i18n.export_toml")}</span>
                </Button>

                {selectedLocale.isModified || !selectedLocale.isBuiltIn ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="whitespace-nowrap"
                    onClick={() => void handleResetSelected()}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>
                      {selectedLocale.isBuiltIn ? t("i18n.reset_default") : t("common.delete")}
                    </span>
                  </Button>
                ) : null}
              </div>
            </div>

            {/* Section Coverage Strip + Mode Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/35 px-4 py-2">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setEditorMode("visual")}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    editorMode === "visual"
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <ListTree className="h-3.5 w-3.5" />
                  <span>{t("i18n.tab_visual")}</span>
                </button>
                <button
                  type="button"
                  data-hibi-i18n-tab-toml="true"
                  onClick={() => {
                    setEditorMode("toml");
                    setTomlDraft(
                      serializeTomlLocale(selectedLocale.meta, selectedLocale.messages)
                    );
                    setTomlDirty(false);
                  }}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    editorMode === "toml"
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  <span>{t("i18n.tab_toml")}</span>
                </button>
              </div>

              {/* Per-section live coverage jump buttons */}
              {selectedCoverage ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                  <button
                    type="button"
                    onClick={() => setSectionFilter("all")}
                    className={`cursor-pointer rounded px-1.5 py-0.5 transition-colors ${
                      sectionFilter === "all"
                        ? "bg-[var(--hibi-surface)] font-semibold text-[var(--hibi-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {t("ui_i18n_editor.all")}{selectedCoverage.translatedKeys}/{selectedCoverage.totalKeys})
                  </button>
                  {selectedCoverage.sections.map((sec) => (
                    <button
                      key={sec.section}
                      type="button"
                      onClick={() => {
                        setEditorMode("visual");
                        setSectionFilter(sec.section);
                      }}
                      className={`cursor-pointer rounded px-1.5 py-0.5 font-mono transition-colors ${
                        sectionFilter === sec.section
                          ? "bg-[var(--hibi-surface)] font-semibold text-[var(--hibi-accent-text)]"
                          : sec.missing > 0
                            ? "text-amber-400 hover:bg-[var(--hibi-surface)]"
                            : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {sec.section} {sec.translated}/{sec.total}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Editor Body */}
            {editorMode === "visual" ? (
              <div className="flex flex-1 flex-col overflow-hidden">
                {/* Key Search & Filter Toolbar */}
                <div className="flex flex-wrap items-center gap-2 border-b border-[var(--hibi-border)] px-4 py-2.5">
                  <div className="relative min-w-[200px] flex-1">
                    <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
                    <input
                      type="text"
                      value={keySearch}
                      onChange={(e) => setKeySearch(e.target.value)}
                      placeholder={t("i18n.search_keys")}
                      className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  </div>

                  <div className="flex items-center gap-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5 text-[11px]">
                    {(
                      [
                        ["all", t("i18n.filter_all")],
                        ["missing", t("i18n.filter_missing")],
                        ["warnings", t("i18n.filter_warnings")],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setKeyFilter(id)}
                        className={`cursor-pointer rounded px-2 py-1 font-medium whitespace-nowrap transition-colors ${
                          keyFilter === id
                            ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                            : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <select
                    aria-label={t("ui_i18n_editor.section")}
                    value={sectionFilter}
                    onChange={(e) => setSectionFilter(e.target.value)}
                    className="h-8 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  >
                    <option value="all">{t("i18n.all_sections")}</option>
                    {availableSections.map((sec) => (
                      <option key={sec} value={sec}>
                        [{sec}]
                      </option>
                    ))}
                  </select>
                </div>

                {/* Key Rows */}
                <div className="max-h-[440px] flex-1 divide-y divide-[var(--hibi-border)]/60 overflow-y-auto">
                  {filteredKeys.length === 0 ? (
                    <div className="px-4 py-10 text-center text-xs text-[var(--hibi-text-muted)]">
                      {t("palette.no_results")}
                    </div>
                  ) : (
                    filteredKeys.map((key) => {
                      const refText = referenceLocale?.messages[key] ?? "";
                      const curVal = selectedLocale.messages[key] ?? "";
                      const isMissing = curVal.trim().length === 0;
                      const mismatch = mismatchByKey.get(key);
                      const expectedVars = extractPlaceholders(refText);

                      return (
                        <div
                          key={key}
                          className="grid grid-cols-1 gap-2 px-4 py-2.5 hover:bg-white/[0.015] md:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] md:items-start"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <code
                                dir="ltr"
                                className="font-mono text-[11.5px] font-medium text-[var(--hibi-accent-text)]"
                              >
                                {key}
                              </code>
                              {isMissing ? (
                                <span className="text-[10.5px] font-medium text-rose-400">
                                  · {t("i18n.filter_missing")}
                                </span>
                              ) : null}
                              {expectedVars.length > 0 ? (
                                <span
                                  dir="ltr"
                                  className="font-mono text-[10px] text-[var(--hibi-text-muted)]"
                                >
                                  · {expectedVars.map((v) => `{${v}}`).join(" ")}
                                </span>
                              ) : null}
                            </div>
                            <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                              <bdi dir="ltr">{refText}</bdi>
                            </p>
                          </div>

                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                dir={selectedLocale.meta.direction}
                                data-hibi-key-input={key}
                                value={curVal}
                                placeholder={refText}
                                onChange={(e) => {
                                  updateUiLocaleKey(
                                    effectiveSelectedCode,
                                    key,
                                    e.target.value
                                  );
                                }}
                                className={`h-8 w-full rounded-[var(--hibi-radius-ctrl)] border bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none transition-colors focus:border-[var(--hibi-accent)] ${
                                  mismatch
                                    ? "border-amber-500/80"
                                    : isMissing
                                      ? "border-rose-500/60"
                                      : "border-[var(--hibi-border)]"
                                }`}
                              />
                              {curVal !== refText && refText ? (
                                <button
                                  type="button"
                                  title={t("ui_i18n_editor.copiar_texto_de_referencia")}
                                  onClick={() =>
                                    updateUiLocaleKey(
                                      effectiveSelectedCode,
                                      key,
                                      refText
                                    )
                                  }
                                  className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                </button>
                              ) : null}
                            </div>

                            {mismatch ? (
                              <div className="flex items-center gap-1 text-[11px] text-amber-400">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>
                                  {mismatch.missing.length > 0
                                    ? t("ui_i18n_editor.variaveis_ausentes", { v1: mismatch.missing.map((v) => `{${v}}`).join(", ") })
                                    : ""}
                                  {mismatch.missing.length > 0 && mismatch.extra.length > 0
                                    ? " · "
                                    : ""}
                                  {mismatch.extra.length > 0
                                    ? t("ui_i18n_editor.variaveis_extras", { v1: mismatch.extra.map((v) => `{${v}}`).join(", ") })
                                    : ""}
                                </span>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            ) : (
              /* Raw TOML Source Editor */
              <div className="flex flex-1 flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <FileCode2 className="h-4 w-4 text-[var(--hibi-accent-text)]" />
                    {tomlValidation.ok ? (
                      <span className="font-medium text-emerald-400 tabular-nums">
                        {t("ui_i18n_editor.toml_v1_0_valido")} {tomlValidation.keyCount} {t("ui_i18n_editor.chaves")}
                      </span>
                    ) : (
                      <span className="font-medium text-rose-400">
                        {tomlValidation.error}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="whitespace-nowrap"
                      onClick={() => {
                        void navigator.clipboard.writeText(tomlDraft);
                        onToast?.(t("ui_i18n_editor.toml_copiado"), undefined, "info");
                      }}
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>{t("common.copy")} TOML</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!tomlValidation.ok || !tomlDirty}
                      className="whitespace-nowrap"
                      onClick={() => void handleSaveRawToml()}
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>{t("i18n.save_toml")}</span>
                    </Button>
                  </div>
                </div>

                <textarea
                  dir="ltr"
                  data-hibi-toml-textarea="true"
                  spellCheck={false}
                  value={tomlDraft}
                  onChange={(e) => {
                    setTomlDraft(e.target.value);
                    setTomlDirty(true);
                  }}
                  className="h-[400px] w-full resize-none rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3 font-mono text-[12px] leading-relaxed text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                />
              </div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}
