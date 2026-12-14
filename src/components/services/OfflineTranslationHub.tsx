import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Cpu,
  Download,
  HardDrive,
  Loader2,
  Play,
  Radar,
  RefreshCw,
  ScanText,
  Search,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  WifiOff,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/lib/i18n/useI18n";
import { invoke } from "@/lib/tauri";
import {
  LOCAL_NMT_SERVICE_ID,
  translateLocalNmt,
  type LocalNmtTranslateResult,
} from "@/lib/nmt/localNmtEngine";
import {
  detectNmtHardwareCapabilities,
  importNmtPackFile,
  installNmtPack,
  listNmtPackStatuses,
  loadOfflineTranslationSettings,
  removeNmtPack,
  saveOfflineTranslationSettings,
  type NmtDownloadProgress,
  type NmtPackStatus,
  type OfflineTranslationSettings,
} from "@/lib/nmt/nmtModelStore";
import {
  CURATED_LOCAL_AI_PRESETS,
  buildAiServiceFromDiscoveredModel,
  buildAiServiceFromLocalPreset,
  type CuratedLocalAiPreset,
  type DiscoveredLocalModel,
  type LocalDiscoveryReport,
} from "@/lib/nmt/localRuntimeDiscovery";
import type { AiCapability, AiServiceConfig } from "@/types/ai";

type HubSubTab = "nmt" | "discovery" | "presets";
type PackFilter = "all" | "ready" | "available";

const SANDBOX_LANGS = [
  { code: "en", label: "EN" },
  { code: "pt", label: "PT" },
  { code: "es", label: "ES" },
  { code: "fr", label: "FR" },
  { code: "de", label: "DE" },
  { code: "it", label: "IT" },
  { code: "ja", label: "JA" },
  { code: "zh", label: "ZH" },
  { code: "ru", label: "RU" },
] as const;

export interface OfflineTranslationHubProps {
  existingAiServices: AiServiceConfig[];
  allocateNewServiceIds: () => { id: string; numericId: number };
  onActivateAiService: (service: AiServiceConfig) => Promise<void>;
  onSelectLocalNmtTranslator: () => Promise<void>;
  onToast: (title: string, detail?: string, variant?: "success" | "info" | "error") => void;
  initialSubTab?: HubSubTab;
}

export function OfflineTranslationHub({
  existingAiServices,
  allocateNewServiceIds,
  onActivateAiService,
  onSelectLocalNmtTranslator,
  onToast,
  initialSubTab = "nmt",
}: OfflineTranslationHubProps) {
  const { t, formatNumber } = useI18n();
  const [subTab, setSubTab] = useState<HubSubTab>(initialSubTab);
  const [packs, setPacks] = useState<NmtPackStatus[]>([]);
  const [loadingPacks, setLoadingPacks] = useState(true);
  const [packQuery, setPackQuery] = useState("");
  const [packFilter, setPackFilter] = useState<PackFilter>("all");
  const [installingPair, setInstallingPair] = useState<string | null>(null);
  const [installProgress, setInstallProgress] = useState<NmtDownloadProgress | null>(null);
  const [settings, setSettings] = useState<OfflineTranslationSettings>(() =>
    loadOfflineTranslationSettings()
  );

  // Local LLM Discovery state
  const [discovering, setDiscovering] = useState(false);
  const [discoveryReport, setDiscoveryReport] = useState<LocalDiscoveryReport | null>(null);
  const [customLocalUrl, setCustomLocalUrl] = useState("");
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [activatingId, setActivatingId] = useState<string | null>(null);

  // Instant Offline NMT Sandbox state
  const [sandboxFrom, setSandboxFrom] = useState("en");
  const [sandboxTo, setSandboxTo] = useState("pt");
  const [sandboxInput, setSandboxInput] = useState(
    "Good morning! Where is the train station? I need to translate this document without internet."
  );
  const [sandboxResult, setSandboxResult] = useState<LocalNmtTranslateResult | null>(null);
  const [sandboxRunning, setSandboxRunning] = useState(false);

  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  const hw = useMemo(() => detectNmtHardwareCapabilities(), []);

  const refreshPacks = useCallback(async () => {
    setLoadingPacks(true);
    try {
      const list = await listNmtPackStatuses();
      setPacks(list);
    } finally {
      setLoadingPacks(false);
    }
  }, []);

  useEffect(() => {
    void refreshPacks();
  }, [refreshPacks]);

  const readyCount = useMemo(() => packs.filter((p) => p.readyOffline).length, [packs]);
  const cachedTotalMb = useMemo(() => {
    const bytes = packs.reduce((sum, p) => sum + (p.sizeBytes ?? 0), 0);
    return bytes / (1024 * 1024);
  }, [packs]);

  const filteredPacks = useMemo(() => {
    const q = packQuery.trim().toLowerCase();
    return packs.filter((p) => {
      if (packFilter === "ready" && !p.readyOffline) return false;
      if (packFilter === "available" && p.readyOffline) return false;
      if (!q) return true;
      return (
        p.pairId.toLowerCase().includes(q) ||
        p.fromName.toLowerCase().includes(q) ||
        p.toName.toLowerCase().includes(q) ||
        p.family.toLowerCase().includes(q)
      );
    });
  }, [packs, packFilter, packQuery]);

  const updateSettings = (patch: Partial<OfflineTranslationSettings>) => {
    const merged: OfflineTranslationSettings = { ...settings, ...patch };
    saveOfflineTranslationSettings(merged);
    setSettings(merged);
  };

  const handleInstallPack = async (pairId: string) => {
    setInstallingPair(pairId);
    setInstallProgress({ pairId, stage: "checking", progress: 10 });
    try {
      await installNmtPack(pairId, {
        onProgress: (p) => setInstallProgress(p),
      });
      await refreshPacks();
      onToast(
        t("offline_hub.toast_pack_installed_title"),
        t("offline_hub.toast_pack_installed_detail", { pair: pairId.toUpperCase() }),
        "success"
      );
    } catch (err) {
      onToast(
        t("offline_hub.toast_pack_error_title"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    } finally {
      setInstallingPair(null);
      setInstallProgress(null);
    }
  };

  const handleRemovePack = async (pairId: string) => {
    try {
      await removeNmtPack(pairId);
      await refreshPacks();
      onToast(
        t("offline_hub.toast_pack_removed_title"),
        t("offline_hub.toast_pack_removed_detail", { pair: pairId.toUpperCase() }),
        "info"
      );
    } catch (err) {
      onToast(
        t("offline_hub.toast_pack_error_title"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  };

  const handleImportPackFile = async (file: File) => {
    try {
      const record = await importNmtPackFile(file);
      await refreshPacks();
      onToast(
        t("offline_hub.toast_pack_imported_title"),
        t("offline_hub.toast_pack_imported_detail", { pair: record.pairId.toUpperCase() }),
        "success"
      );
    } catch (err) {
      onToast(
        t("offline_hub.toast_pack_error_title"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  };

  const handleRunSandbox = async () => {
    if (!sandboxInput.trim()) return;
    setSandboxRunning(true);
    try {
      const res = await translateLocalNmt({
        text: sandboxInput,
        fromCode: sandboxFrom,
        toCode: sandboxTo,
      });
      setSandboxResult(res);
    } finally {
      setSandboxRunning(false);
    }
  };

  const handleDiscoverLocal = async () => {
    setDiscovering(true);
    setSubTab("discovery");
    try {
      const report = await invoke<LocalDiscoveryReport>("discover_local_ai_runtimes", {
        customUrl: customLocalUrl.trim() || undefined,
        timeoutMs: 1200,
      });
      setDiscoveryReport(report);
      if (report.reachableCount > 0) {
        onToast(
          t("offline_hub.toast_discovery_found_title"),
          t("offline_hub.toast_discovery_found_detail", {
            servers: report.reachableCount,
            models: report.totalModels,
          }),
          "success"
        );
      } else {
        onToast(
          t("offline_hub.toast_discovery_none_title"),
          t("offline_hub.toast_discovery_none_detail"),
          "info"
        );
      }
    } catch (err) {
      onToast(
        t("offline_hub.toast_discovery_error_title"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    } finally {
      setDiscovering(false);
    }
  };

  const handleCopyCommand = async (cmd: string) => {
    await invoke("set_clipboard", { text: cmd }).catch(() => {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        void navigator.clipboard.writeText(cmd).catch(() => {});
      }
    });
    setCopiedCmd(cmd);
    onToast(t("offline_hub.toast_cmd_copied"), cmd, "success");
    window.setTimeout(() => setCopiedCmd((prev) => (prev === cmd ? null : prev)), 1500);
  };

  const isPresetConfigured = (preset: CuratedLocalAiPreset): boolean => {
    const targetModel = preset.model.toLowerCase();
    return existingAiServices.some(
      (s) =>
        s.capability === preset.capability &&
        s.model.toLowerCase() === targetModel &&
        s.baseUrl.replace(/\/+$/, "").toLowerCase() === preset.baseUrl.replace(/\/+$/, "").toLowerCase()
    );
  };

  const handleActivatePreset = async (preset: CuratedLocalAiPreset) => {
    setActivatingId(preset.id);
    try {
      const existing = existingAiServices.find(
        (s) =>
          s.capability === preset.capability &&
          s.model.toLowerCase() === preset.model.toLowerCase() &&
          s.baseUrl.replace(/\/+$/, "").toLowerCase() === preset.baseUrl.replace(/\/+$/, "").toLowerCase()
      );
      if (existing) {
        await onActivateAiService({ ...existing, enabled: true });
      } else {
        const { id, numericId } = allocateNewServiceIds();
        const svc = buildAiServiceFromLocalPreset(preset, id, numericId);
        await onActivateAiService(svc);
      }
    } finally {
      setActivatingId(null);
    }
  };

  const handleActivateDiscovered = async (
    model: DiscoveredLocalModel,
    capability: AiCapability
  ) => {
    const key = `${model.runtime}:${model.id}:${capability}`;
    setActivatingId(key);
    try {
      const existing = existingAiServices.find(
        (s) =>
          s.capability === capability &&
          s.model.toLowerCase() === model.id.toLowerCase() &&
          s.baseUrl.replace(/\/+$/, "").toLowerCase() === model.baseUrl.replace(/\/+$/, "").toLowerCase()
      );
      if (existing) {
        await onActivateAiService({ ...existing, enabled: true });
      } else {
        const { id, numericId } = allocateNewServiceIds();
        const svc = buildAiServiceFromDiscoveredModel(model, capability, id, numericId);
        await onActivateAiService(svc);
      }
    } finally {
      setActivatingId(null);
    }
  };

  const allDiscoveredModels = useMemo(() => {
    if (!discoveryReport) return [];
    return discoveryReport.runtimes.flatMap((rt) => rt.models);
  }, [discoveryReport]);

  const hwBackendLabel =
    hw.recommendedBackend === "webgpu"
      ? "WebGPU"
      : hw.wasmSimd
        ? "WASM SIMD"
        : "WASM";

  return (
    <section
      data-testid="offline-translation-hub"
      className="overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
    >
      {/* Top Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--hibi-border)] p-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-500 shadow-[inset_0_0_0_1px_rgba(16,185,129,0.28)]">
            <Cpu className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <h3 className="text-[13.5px] font-semibold text-[var(--hibi-text)]">
                {t("offline_hub.title")}
              </h3>
              <span className="font-mono text-[11px] font-medium text-emerald-500">
                · {t("offline_hub.zero_network_tag")}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
              {t("offline_hub.subtitle")}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
              <span className="inline-flex items-center gap-1 font-mono text-[var(--hibi-text)]">
                <Zap className="h-3 w-3 text-emerald-500" />
                {hwBackendLabel}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t("offline_hub.stat_packs_ready", {
                  ready: readyCount,
                  total: packs.length || 16,
                })}
              </span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1">
                <HardDrive className="h-3 w-3 opacity-70" />
                {cachedTotalMb > 0
                  ? `${formatNumber(Number(cachedTotalMb.toFixed(1)))} MB`
                  : t("offline_hub.stat_bundled_ready")}
              </span>
              {discoveryReport ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      discoveryReport.reachableCount > 0
                        ? "font-medium text-emerald-500"
                        : "text-[var(--hibi-text-muted)]"
                    }
                  >
                    {t("offline_hub.stat_local_servers", {
                      count: discoveryReport.reachableCount,
                    })}
                  </span>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="use-offline-nmt-now-btn"
            onClick={() => void onSelectLocalNmtTranslator()}
          >
            <WifiOff className="h-3.5 w-3.5" />
            <span>{t("offline_hub.btn_use_nmt")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            data-testid="discover-local-ai-btn"
            disabled={discovering}
            onClick={() => void handleDiscoverLocal()}
          >
            {discovering ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Radar className="h-3.5 w-3.5" />
            )}
            <span>{t("offline_hub.btn_discover")}</span>
          </Button>
        </div>
      </div>

      {/* Offline Policy Switches */}
      <div className="grid grid-cols-1 divide-y divide-[var(--hibi-border)]/70 border-b border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/30 md:grid-cols-2 md:divide-x md:divide-y-0">
        <div className="flex items-center justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[var(--hibi-text)]">
              {t("offline_hub.toggle_offline_only")}
            </p>
            <p className="text-[11px] text-[var(--hibi-text-muted)]">
              {t("offline_hub.toggle_offline_only_hint")}
            </p>
          </div>
          <Switch
            checked={settings.offlineOnlyMode}
            onCheckedChange={(v) => updateSettings({ offlineOnlyMode: v })}
            aria-label={t("offline_hub.toggle_offline_only")}
            data-testid="toggle-offline-only"
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[var(--hibi-text)]">
              {t("offline_hub.toggle_auto_fallback")}
            </p>
            <p className="text-[11px] text-[var(--hibi-text-muted)]">
              {t("offline_hub.toggle_auto_fallback_hint")}
            </p>
          </div>
          <Switch
            checked={settings.autoOfflineFallback}
            onCheckedChange={(v) => updateSettings({ autoOfflineFallback: v })}
            aria-label={t("offline_hub.toggle_auto_fallback")}
            data-testid="toggle-auto-fallback"
          />
        </div>
      </div>

      {/* Segmented Sub-Tabs */}
      <div
        role="tablist"
        aria-label={t("offline_hub.subtabs_aria")}
        className="flex flex-wrap items-center gap-1 border-b border-[var(--hibi-border)] px-4 py-2"
      >
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "nmt"}
          data-testid="offline-tab-nmt"
          onClick={() => setSubTab("nmt")}
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] border px-2.5 py-1 text-xs font-medium transition-colors ${
            subTab === "nmt"
              ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
              : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
          }`}
        >
          <Cpu className="h-3.5 w-3.5" />
          <span>{t("offline_hub.tab_nmt")}</span>
          <span className="font-mono text-[10.5px] tabular-nums opacity-75">
            ({readyCount}/{packs.length || 16})
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={subTab === "discovery"}
          data-testid="offline-tab-discovery"
          onClick={() => setSubTab("discovery")}
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] border px-2.5 py-1 text-xs font-medium transition-colors ${
            subTab === "discovery"
              ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
              : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
          }`}
        >
          <Server className="h-3.5 w-3.5" />
          <span>{t("offline_hub.tab_discovery")}</span>
          {discoveryReport ? (
            <span className="font-mono text-[10.5px] tabular-nums opacity-75">
              ({discoveryReport.totalModels})
            </span>
          ) : null}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={subTab === "presets"}
          data-testid="offline-tab-presets"
          onClick={() => setSubTab("presets")}
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] border px-2.5 py-1 text-xs font-medium transition-colors ${
            subTab === "presets"
              ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
              : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>{t("offline_hub.tab_presets")}</span>
          <span className="font-mono text-[10.5px] tabular-nums opacity-75">
            ({CURATED_LOCAL_AI_PRESETS.length})
          </span>
        </button>
      </div>

      {/* SUB-TAB 1: Local NMT Model Vault + Instant Sandbox */}
      {subTab === "nmt" ? (
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative min-w-[200px] flex-1 max-w-xs">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
              <input
                type="text"
                value={packQuery}
                onChange={(e) => setPackQuery(e.target.value)}
                placeholder={t("offline_hub.search_packs_placeholder")}
                className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] ps-8 pe-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] p-0.5">
                {(["all", "ready", "available"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setPackFilter(f)}
                    className={`cursor-pointer rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      packFilter === f
                        ? "bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {f === "all"
                      ? t("offline_hub.filter_all")
                      : f === "ready"
                        ? t("offline_hub.filter_ready")
                        : t("offline_hub.filter_available")}
                  </button>
                ))}
              </div>

              <input
                ref={importFileInputRef}
                type="file"
                accept=".json,.onnx,.bin"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleImportPackFile(file);
                  }
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="nmt-import-pack-btn"
                onClick={() => importFileInputRef.current?.click()}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t("offline_hub.btn_import_pack")}</span>
              </Button>
            </div>
          </div>

          <div className="hibi-scroll max-h-64 divide-y divide-[var(--hibi-border)]/70 overflow-y-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/25">
            {loadingPacks ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--hibi-text-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t("offline_hub.loading_packs")}</span>
              </div>
            ) : filteredPacks.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--hibi-text-muted)]">
                {t("offline_hub.no_packs_match")}
              </div>
            ) : (
              filteredPacks.map((pack) => {
                const isInstalling = installingPair === pack.pairId;
                const progressPct = isInstalling
                  ? Math.min(100, Math.max(8, Math.round((installProgress?.progress ?? 0.2) * 100)))
                  : 0;
                const familyLabel =
                  pack.family === "bergamot-int8" ? "Bergamot INT8" : "MarianMT Q8_0";
                const statusLabel =
                  pack.source === "bundled"
                    ? t("offline_hub.status_bundled")
                    : pack.source === "imported"
                      ? t("offline_hub.status_imported")
                      : pack.source === "cached"
                        ? t("offline_hub.status_cached")
                        : t("offline_hub.status_ondemand");

                return (
                  <div
                    key={pack.pairId}
                    data-nmt-pack-row={pack.pairId}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-[var(--hibi-elevated)]/50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-mono text-[11.5px] font-semibold uppercase text-[var(--hibi-text)]">
                          {pack.from} → {pack.to}
                        </span>
                        <span className="font-medium text-[var(--hibi-text)]">
                          {pack.fromName} → {pack.toName}
                        </span>
                        <span
                          className={`text-[11px] font-medium ${
                            pack.readyOffline
                              ? "text-emerald-500"
                              : "text-[var(--hibi-text-muted)]"
                          }`}
                        >
                          · {statusLabel}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
                        <span className="font-mono">{familyLabel}</span>
                        <span>·</span>
                        <span>{formatNumber(pack.approxSizeMb)} MB</span>
                      </div>
                      {isInstalling ? (
                        <div className="mt-1.5 h-1.5 w-full max-w-[240px] overflow-hidden rounded-full bg-[var(--hibi-border)]">
                          <div
                            className="h-full rounded-full bg-emerald-500 transition-all duration-150"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {pack.cached ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          data-testid={`nmt-remove-${pack.pairId}`}
                          onClick={() => void handleRemovePack(pack.pairId)}
                          title={t("offline_hub.btn_remove_pack")}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      ) : pack.bundled ? (
                        <span className="inline-flex items-center gap-1 px-2 text-[11px] font-medium text-emerald-500">
                          <Check className="h-3.5 w-3.5" />
                          <span>{t("offline_hub.status_ready")}</span>
                        </span>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isInstalling}
                          data-testid={`nmt-install-${pack.pairId}`}
                          onClick={() => void handleInstallPack(pack.pairId)}
                        >
                          {isInstalling ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          <span>{t("offline_hub.btn_install_pack")}</span>
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Instant Offline NMT Sandbox */}
          <div
            data-testid="nmt-sandbox"
            className="space-y-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/30 p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                {t("offline_hub.sandbox_title")}
              </span>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label={t("offline_hub.sandbox_from_aria")}
                  value={sandboxFrom}
                  onChange={(e) => setSandboxFrom(e.target.value)}
                  className="h-7 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 font-mono text-[11px] text-[var(--hibi-text)] outline-none"
                >
                  {SANDBOX_LANGS.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-[var(--hibi-text-muted)]">→</span>
                <select
                  aria-label={t("offline_hub.sandbox_to_aria")}
                  value={sandboxTo}
                  onChange={(e) => setSandboxTo(e.target.value)}
                  className="h-7 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 font-mono text-[11px] text-[var(--hibi-text)] outline-none"
                >
                  {SANDBOX_LANGS.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                data-testid="nmt-sandbox-input"
                value={sandboxInput}
                onChange={(e) => setSandboxInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleRunSandbox();
                  }
                }}
                placeholder={t("offline_hub.sandbox_placeholder")}
                className="h-8 min-w-[200px] flex-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="nmt-sandbox-run"
                disabled={sandboxRunning || !sandboxInput.trim()}
                onClick={() => void handleRunSandbox()}
              >
                {sandboxRunning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                <span>{t("offline_hub.sandbox_run")}</span>
              </Button>
            </div>

            {sandboxResult ? (
              <div
                data-testid="nmt-sandbox-output"
                className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-xs text-[var(--hibi-text)]"
              >
                <p className="font-medium">{sandboxResult.translation}</p>
                <p className="mt-1 font-mono text-[10.5px] text-[var(--hibi-text-muted)] tabular-nums">
                  {sandboxResult.backendLabel} · {sandboxResult.latencyMs}ms ·{" "}
                  {sandboxResult.routeMode === "pivot-en"
                    ? t("offline_hub.route_pivot")
                    : t("offline_hub.route_direct")}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* SUB-TAB 2: Ollama & LM Studio Auto-Discovery */}
      {subTab === "discovery" ? (
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="url"
              value={customLocalUrl}
              onChange={(e) => setCustomLocalUrl(e.target.value)}
              placeholder={t("offline_hub.custom_local_url_placeholder")}
              className="h-8 min-w-[220px] flex-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={discovering}
              onClick={() => void handleDiscoverLocal()}
            >
              {discovering ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>{t("offline_hub.btn_rescan")}</span>
            </Button>
          </div>

          {discoveryReport ? (
            <div className="space-y-3">
              {/* Server Status Strip */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {discoveryReport.runtimes.map((rt) => (
                  <div
                    key={`${rt.runtime}-${rt.baseUrl}`}
                    data-local-runtime={rt.runtime}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/30 px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            rt.reachable ? "bg-emerald-500" : "bg-[var(--hibi-text-subtle)]/40"
                          }`}
                        />
                        <span className="font-semibold text-[var(--hibi-text)]">{rt.label}</span>
                        {rt.version ? (
                          <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                            v{rt.version}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--hibi-text-muted)]">
                        {rt.baseUrl}
                      </p>
                    </div>
                    <div className="shrink-0 text-end font-mono text-[11px] tabular-nums">
                      {rt.reachable ? (
                        <span className="text-emerald-500">
                          {rt.models.length} {t("offline_hub.models_short")} · {rt.latencyMs ?? 1}ms
                        </span>
                      ) : (
                        <span className="text-[var(--hibi-text-muted)]">
                          {t("offline_hub.server_offline")}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Discovered Models List */}
              {allDiscoveredModels.length > 0 ? (
                <div className="divide-y divide-[var(--hibi-border)]/70 overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/20">
                  {allDiscoveredModels.map((model) => {
                    const trKey = `${model.runtime}:${model.id}:translation`;
                    const ocrKey = `${model.runtime}:${model.id}:ocr`;
                    return (
                      <div
                        key={`${model.runtime}-${model.id}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="font-mono font-semibold text-[var(--hibi-text)]">
                              {model.id}
                            </span>
                            <span className="text-[11px] text-[var(--hibi-text-muted)]">
                              · {model.runtime === "ollama" ? "Ollama" : model.runtime === "lmstudio" ? "LM Studio" : "Local"}
                            </span>
                            {model.loadedInVram ? (
                              <span className="text-[11px] font-medium text-emerald-500">
                                · {t("offline_hub.in_vram")}
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
                            <span>
                              {model.supportsVision
                                ? t("offline_hub.cap_vision_ocr")
                                : t("offline_hub.cap_translation")}
                            </span>
                            {model.paramBadge ? (
                              <>
                                <span>·</span>
                                <span className="font-mono">{model.paramBadge}</span>
                              </>
                            ) : null}
                            {model.quantization ? (
                              <>
                                <span>·</span>
                                <span className="font-mono">{model.quantization}</span>
                              </>
                            ) : null}
                            {model.estimatedVramGb ? (
                              <>
                                <span>·</span>
                                <span className="font-mono">~{model.estimatedVramGb} GB VRAM</span>
                              </>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant={model.recommendedCapability === "translation" ? "primary" : "secondary"}
                            disabled={activatingId === trKey}
                            onClick={() => void handleActivateDiscovered(model, "translation")}
                          >
                            {activatingId === trKey ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            <span>{t("offline_hub.btn_use_for_translation")}</span>
                          </Button>
                          {model.supportsVision ? (
                            <Button
                              type="button"
                              size="sm"
                              variant={model.recommendedCapability === "ocr" ? "primary" : "secondary"}
                              disabled={activatingId === ocrKey}
                              onClick={() => void handleActivateDiscovered(model, "ocr")}
                            >
                              {activatingId === ocrKey ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <ScanText className="h-3.5 w-3.5" />
                              )}
                              <span>{t("offline_hub.btn_use_for_ocr")}</span>
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-3 rounded-xl border border-dashed border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/25 p-4 text-xs">
                  <p className="font-medium text-[var(--hibi-text)]">
                    {t("offline_hub.empty_discovery_title")}
                  </p>
                  <p className="text-[var(--hibi-text-muted)]">
                    {t("offline_hub.empty_discovery_desc")}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {["ollama pull translategemma:4b", "ollama pull qwen2.5vl:7b"].map((cmd) => (
                      <button
                        key={cmd}
                        type="button"
                        onClick={() => void handleCopyCommand(cmd)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--hibi-text)] hover:border-[var(--hibi-accent)]"
                      >
                        <Terminal className="h-3 w-3 text-[var(--hibi-accent-text)]" />
                        <span>{cmd}</span>
                        {copiedCmd === cmd ? (
                          <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3 opacity-60" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/20 p-4 text-xs">
              <div className="space-y-0.5">
                <p className="font-medium text-[var(--hibi-text)]">
                  {t("offline_hub.discovery_ready_title")}
                </p>
                <p className="text-[var(--hibi-text-muted)]">
                  {t("offline_hub.discovery_ready_desc")}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={discovering}
                onClick={() => void handleDiscoverLocal()}
              >
                <Radar className="h-3.5 w-3.5" />
                <span>{t("offline_hub.btn_discover")}</span>
              </Button>
            </div>
          )}
        </div>
      ) : null}

      {/* SUB-TAB 3: Curated Dec 2026 Local Presets */}
      {subTab === "presets" ? (
        <div className="grid grid-cols-1 gap-2.5 p-4 md:grid-cols-2">
          {CURATED_LOCAL_AI_PRESETS.map((preset) => {
            const configured = isPresetConfigured(preset);
            const busy = activatingId === preset.id;
            return (
              <div
                key={preset.id}
                data-local-preset-card={preset.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/25 p-3.5"
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-semibold text-[var(--hibi-text)]">
                        {preset.label}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
                        {preset.model} · {preset.vramHint} ·{" "}
                        {preset.capability === "ocr"
                          ? t("offline_hub.cap_vision_ocr")
                          : t("offline_hub.cap_translation")}
                      </p>
                    </div>
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-[var(--hibi-text-muted)]">
                    {t(preset.descriptionKey, undefined, preset.fallbackDescription)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {preset.pullCommand ? (
                    <button
                      type="button"
                      onClick={() => void handleCopyCommand(preset.pullCommand as string)}
                      title={preset.pullCommand}
                      className="inline-flex cursor-pointer items-center gap-1 font-mono text-[10.5px] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    >
                      <Terminal className="h-3 w-3 shrink-0" />
                      <span className="max-w-[240px] truncate">{preset.pullCommand}</span>
                      {copiedCmd === preset.pullCommand ? (
                        <Check className="h-3 w-3 text-emerald-500" />
                      ) : (
                        <Copy className="h-3 w-3 opacity-60" />
                      )}
                    </button>
                  ) : (
                    <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                      {preset.baseUrl}
                    </span>
                  )}

                  <Button
                    type="button"
                    size="sm"
                    variant={configured ? "secondary" : "primary"}
                    disabled={busy}
                    data-testid={`add-local-preset-${preset.id}`}
                    onClick={() => void handleActivatePreset(preset)}
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : configured ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {configured
                        ? t("offline_hub.btn_preset_active")
                        : t("offline_hub.btn_add_activate")}
                    </span>
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

export { LOCAL_NMT_SERVICE_ID };
