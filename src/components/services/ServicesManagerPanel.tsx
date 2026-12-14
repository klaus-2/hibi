import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Database,
  Download,
  FolderPlus,
  Globe,
  GripVertical,
  Languages,
  Loader2,
  Mail,
  Mic,
  Camera,
  Pencil,
  Plus,
  ScanText,
  Server,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  Wifi,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { formatHealthStatusLabel, type HealthStatus } from "@/lib/resilience/healthCheck";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { ModalDialog } from "@/components/ui/Dialog";
import { AiServiceEditorModal } from "@/components/services/AiServiceEditorModal";
import { ServiceBadgeIcon } from "@/components/services/ServiceDockBar";
import { OfflineTranslationHub, LOCAL_NMT_SERVICE_ID } from "@/components/services/OfflineTranslationHub";
import { VoiceSupportPanel } from "@/components/voices/VoiceSupportPanel";
import { invoke, pickDirectoryDialog } from "@/lib/tauri";
import { describeSecretStorageBackend } from "@/lib/secretStorage";
import {
  AI_CAPABILITIES,
  CAPABILITY_MAP,
  FORMAT_META_MAP,
  getPresetsForCapability,
} from "@/lib/aiCatalog";
import {
  allocateAiNumericId,
  buildUnifiedOrderedServiceIds,
  deleteAiServiceInOptions,
  exportAiServicesJson,
  generateAiServiceId,
  getActiveExclusiveService,
  importAiServicesJson,
  isExclusiveCapability,
  moveServiceToIndex,
  normalizeAiServicesConfig,
  reorderServiceInOrder,
  setActiveExclusiveService,
  toggleAiServiceInOptions,
  upsertAiServiceInOptions,
} from "@/lib/aiRouting";
import {
  CAP_DICTIONARY,
  CAP_TRANSLATE,
  type Options,
  type ServiceMeta,
} from "@/types/hibi";
import {
  DEFAULT_AI_SERVICES_CONFIG,
  type AiCapability,
  type AiPresetDefinition,
  type AiServiceConfig,
  type AiTestResult,
} from "@/types/ai";

import { useI18n } from "@/lib/i18n/useI18n";

type ManagerTab = "translation" | "web_search" | "ocr" | "stt" | "tts" | "all_ai";

const MANAGER_TABS: { id: ManagerTab; labelKey: string; icon: typeof Languages }[] = [
  { id: "translation", labelKey: "services_mgr.tab_translation", icon: Languages },
  { id: "web_search", labelKey: "services_mgr.tab_web_search", icon: Globe },
  { id: "ocr", labelKey: "services_mgr.tab_ocr", icon: ScanText },
  { id: "stt", labelKey: "services_mgr.tab_stt", icon: Mic },
  { id: "tts", labelKey: "services_mgr.tab_tts", icon: Volume2 },
  { id: "all_ai", labelKey: "services_mgr.tab_all_ai", icon: Sparkles },
];

function capLabelKey(cap: AiCapability): string {
  switch (cap) {
    case "translation":
      return "services_mgr.cap_translation_label";
    case "web_search":
      return "services_mgr.cap_web_search_label";
    case "ocr":
      return "services_mgr.cap_ocr_label";
    case "stt":
      return "services_mgr.cap_stt_label";
    case "tts":
      return "services_mgr.cap_tts_label";
  }
}

function capShortKey(cap: AiCapability): string {
  switch (cap) {
    case "translation":
      return "services_mgr.cap_translation_short";
    case "web_search":
      return "services_mgr.cap_web_search_short";
    case "ocr":
      return "services_mgr.cap_ocr_short";
    case "stt":
      return "services_mgr.cap_stt_short";
    case "tts":
      return "services_mgr.cap_tts_short";
  }
}

function capHintKey(cap: AiCapability): string {
  switch (cap) {
    case "translation":
      return "services_mgr.cap_translation_hint";
    case "web_search":
      return "services_mgr.cap_web_search_hint";
    case "ocr":
      return "services_mgr.cap_ocr_hint";
    case "stt":
      return "services_mgr.cap_stt_hint";
    case "tts":
      return "services_mgr.cap_tts_hint";
  }
}

function capFallbackKey(cap: AiCapability): string {
  switch (cap) {
    case "translation":
      return "services_mgr.cap_translation_fallback";
    case "web_search":
      return "services_mgr.cap_web_search_fallback";
    case "ocr":
      return "services_mgr.cap_ocr_fallback";
    case "stt":
      return "services_mgr.cap_stt_fallback";
    case "tts":
      return "services_mgr.cap_tts_fallback";
  }
}

type UnifiedServiceItem =
  | { kind: "native"; id: number; meta: ServiceMeta; enabled: boolean }
  | { kind: "ai"; id: number; config: AiServiceConfig; enabled: boolean };

const DOCK_PRIMARY_LIMIT = 5;

export interface ServicesManagerPanelProps {
  draft: Options;
  allServices: ServiceMeta[];
  onMutateOptions: (fn: (next: Options) => void) => void;
  onPersistAiOptions: (
    nextOptions: Options,
    toastTitle?: string,
    toastDetail?: string
  ) => Promise<void>;
  onToast: (title: string, detail?: string, variant?: "success" | "info" | "error") => void;
}

export function ServicesManagerPanel({
  draft,
  allServices,
  onMutateOptions,
  onPersistAiOptions,
  onToast,
}: ServicesManagerPanelProps) {
  const { t, formatNumber } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const setActiveAppTab = useHibiStore((s) => s.setActiveTab);
  const setDictionaryViewMode = useHibiStore((s) => s.setDictionaryViewMode);
  const offlineDictionaries = useHibiStore((s) => s.offlineDictionaries);
  const offlineIndexStats = useHibiStore((s) => s.offlineIndexStats);
  const servicesManagerTab = useHibiStore((s) => s.servicesManagerTab);
  const setServicesManagerTab = useHibiStore((s) => s.setServicesManagerTab);
  const providerHealthMap = useHibiStore((s) => s.providerHealthMap);
  const healthChecking = useHibiStore((s) => s.healthChecking);
  const runHealthChecks = useHibiStore((s) => s.runHealthChecks);

  const [activeTab, setActiveTab] = useState<ManagerTab>(() => servicesManagerTab ?? "translation");

  useEffect(() => {
    if (servicesManagerTab) {
      setActiveTab(servicesManagerTab);
      setServicesManagerTab(null);
    }
  }, [servicesManagerTab, setServicesManagerTab]);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingService, setEditingService] = useState<AiServiceConfig | null>(null);
  const [editorDefaultCap, setEditorDefaultCap] = useState<AiCapability>("translation");
  const [editorPreset, setEditorPreset] = useState<AiPresetDefinition | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AiServiceConfig | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testBadges, setTestBadges] = useState<Record<string, AiTestResult>>({});
  const [ltTesting, setLtTesting] = useState(false);
  const [ltTestResult, setLtTestResult] = useState<{
    ok: boolean;
    instanceUrl: string;
    languageCount: number;
    latencyMs: number;
    message: string;
  } | null>(null);
  const openEnginesConfigRef = useRef<HTMLElement | null>(null);

  // Import / Export modal state
  const [portModalOpen, setPortModalOpen] = useState(false);
  const [includeKeysOnExport, setIncludeKeysOnExport] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [copiedExport, setCopiedExport] = useState(false);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  const handleTestLibreTranslate = async () => {
    setLtTesting(true);
    setLtTestResult(null);
    try {
      const res = await invoke<{
        ok: boolean;
        instanceUrl: string;
        languageCount: number;
        latencyMs: number;
        message: string;
      }>("test_libretranslate_connection", {
        baseUrl: (draft.Advanced?.LibreTranslateUrl ?? "").trim(),
        apiKey: (draft.Advanced?.LibreTranslateApiKey ?? "").trim(),
      });
      setLtTestResult(res);
      onToast(
        res.ok
          ? t("services_mgr.lt_toast_ok")
          : t("services_mgr.lt_toast_fail"),
        res.message,
        res.ok ? "success" : "error"
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLtTestResult({
        ok: false,
        instanceUrl: (draft.Advanced?.LibreTranslateUrl ?? "").trim(),
        languageCount: 0,
        latencyMs: 0,
        message: msg,
      });
      onToast(t("services_mgr.lt_toast_fail"), msg, "error");
    } finally {
      setLtTesting(false);
    }
  };

  const aiConfig = useMemo(
    () => normalizeAiServicesConfig(draft.AiServices ?? DEFAULT_AI_SERVICES_CONFIG),
    [draft.AiServices]
  );

  const aiByCapability = useMemo(() => {
    const map: Record<AiCapability, AiServiceConfig[]> = {
      translation: [],
      web_search: [],
      ocr: [],
      stt: [],
      tts: [],
    };
    for (const s of aiConfig.services) {
      map[s.capability].push(s);
    }
    return map;
  }, [aiConfig.services]);

  const activeOcr = getActiveExclusiveService(aiConfig, "ocr");
  const activeStt = getActiveExclusiveService(aiConfig, "stt");
  const activeTts = getActiveExclusiveService(aiConfig, "tts");
  const activeTrCount = aiByCapability.translation.filter((s) => s.enabled).length;
  const activeWsCount = aiByCapability.web_search.filter((s) => s.enabled).length;

  const nativeTranslators = useMemo(
    () => allServices.filter((s) => !s.is_ai && (s.capabilities & CAP_TRANSLATE) !== 0),
    [allServices]
  );

  const nativeDictionaries = useMemo(
    () => allServices.filter((s) => !s.is_ai && (s.capabilities & CAP_DICTIONARY) !== 0),
    [allServices]
  );

  const unifiedTranslators = useMemo<UnifiedServiceItem[]>(() => {
    const map = new Map<number, UnifiedServiceItem>();
    for (const meta of nativeTranslators) {
      map.set(meta.id, {
        kind: "native",
        id: meta.id,
        meta,
        enabled: !draft.DisabledServices.includes(meta.id),
      });
    }
    for (const config of aiByCapability.translation) {
      map.set(config.numericId, {
        kind: "ai",
        id: config.numericId,
        config,
        enabled: config.enabled,
      });
    }
    const orderedIds = buildUnifiedOrderedServiceIds(draft.ServicesOrder, Array.from(map.keys()));
    const result: UnifiedServiceItem[] = [];
    for (const id of orderedIds) {
      const item = map.get(id);
      if (item) result.push(item);
    }
    return result;
  }, [nativeTranslators, aiByCapability.translation, draft.DisabledServices, draft.ServicesOrder]);

  const unifiedDictionaries = useMemo<UnifiedServiceItem[]>(() => {
    const map = new Map<number, UnifiedServiceItem>();
    for (const meta of nativeDictionaries) {
      map.set(meta.id, {
        kind: "native",
        id: meta.id,
        meta,
        enabled: !draft.DisabledDictionaries.includes(meta.id),
      });
    }
    for (const config of aiByCapability.web_search) {
      map.set(config.numericId, {
        kind: "ai",
        id: config.numericId,
        config,
        enabled: config.enabled,
      });
    }
    const orderedIds = buildUnifiedOrderedServiceIds(
      draft.DictionariesOrder,
      Array.from(map.keys())
    );
    const result: UnifiedServiceItem[] = [];
    for (const id of orderedIds) {
      const item = map.get(id);
      if (item) result.push(item);
    }
    return result;
  }, [
    nativeDictionaries,
    aiByCapability.web_search,
    draft.DisabledDictionaries,
    draft.DictionariesOrder,
  ]);

  const seedFullOrders = (base: Options): Options => ({
    ...base,
    ServicesOrder: buildUnifiedOrderedServiceIds(base.ServicesOrder ?? [], [
      ...nativeTranslators.map((s) => s.id),
      ...aiByCapability.translation.map((s) => s.numericId),
    ]),
    DictionariesOrder: buildUnifiedOrderedServiceIds(base.DictionariesOrder ?? [], [
      ...nativeDictionaries.map((s) => s.id),
      ...aiByCapability.web_search.map((s) => s.numericId),
    ]),
  });

  const openCreateModal = (cap?: AiCapability, preset?: AiPresetDefinition | null) => {
    const targetCap: AiCapability =
      cap ?? (activeTab === "all_ai" ? "translation" : activeTab);
    setEditingService(null);
    setEditorDefaultCap(targetCap);
    setEditorPreset(preset ?? null);
    setEditorOpen(true);
  };

  const openEditModal = (svc: AiServiceConfig) => {
    setEditingService(svc);
    setEditorDefaultCap(svc.capability);
    setEditorPreset(null);
    setEditorOpen(true);
  };

  const handleSaveService = async (svc: AiServiceConfig) => {
    const nextOptions = upsertAiServiceInOptions(seedFullOrders(draft), svc);
    const actionLabel = editingService
      ? t("services_mgr.toast_ai_updated")
      : t("services_mgr.toast_ai_added");
    await onPersistAiOptions(nextOptions, actionLabel, svc.name);
  };

  const handleToggleMulti = async (svc: AiServiceConfig, enabled: boolean) => {
    const nextOptions = toggleAiServiceInOptions(seedFullOrders(draft), svc.id, enabled);
    await onPersistAiOptions(
      nextOptions,
      enabled
        ? t("services_mgr.toast_service_enabled", { name: svc.name })
        : t("services_mgr.toast_service_disabled", { name: svc.name }),
      t(capShortKey(svc.capability), undefined, CAPABILITY_MAP[svc.capability].shortLabel)
    );
  };

  const handleToggleNative = async (kind: "tr" | "dict", serviceId: number, enabled: boolean) => {
    const base = seedFullOrders(draft);
    const nextOptions: Options =
      kind === "tr"
        ? {
            ...base,
            DisabledServices: enabled
              ? base.DisabledServices.filter((x) => x !== serviceId)
              : base.DisabledServices.includes(serviceId)
                ? base.DisabledServices
                : [...base.DisabledServices, serviceId],
          }
        : {
            ...base,
            DisabledDictionaries: enabled
              ? base.DisabledDictionaries.filter((x) => x !== serviceId)
              : base.DisabledDictionaries.includes(serviceId)
                ? base.DisabledDictionaries
                : [...base.DisabledDictionaries, serviceId],
          };
    await onPersistAiOptions(nextOptions);
  };

  const handleMoveUnified = async (kind: "tr" | "dict", serviceId: number, delta: -1 | 1) => {
    const list = kind === "tr" ? unifiedTranslators : unifiedDictionaries;
    const allIds = list.map((item) => item.id);
    const nextOrder = reorderServiceInOrder(
      kind === "tr" ? draft.ServicesOrder : draft.DictionariesOrder,
      allIds,
      serviceId,
      delta
    );
    const nextOptions: Options =
      kind === "tr"
        ? { ...draft, ServicesOrder: nextOrder }
        : { ...draft, DictionariesOrder: nextOrder };
    await onPersistAiOptions(nextOptions);
  };

  const handleDropUnified = async (kind: "tr" | "dict", draggedId: number, targetId: number) => {
    setDraggingId(null);
    setDragOverId(null);
    if (draggedId === targetId) return;
    const list = kind === "tr" ? unifiedTranslators : unifiedDictionaries;
    const allIds = list.map((item) => item.id);
    const nextOrder = moveServiceToIndex(
      kind === "tr" ? draft.ServicesOrder : draft.DictionariesOrder,
      allIds,
      draggedId,
      targetId
    );
    const nextOptions: Options =
      kind === "tr"
        ? { ...draft, ServicesOrder: nextOrder }
        : { ...draft, DictionariesOrder: nextOrder };
    await onPersistAiOptions(nextOptions);
  };

  const handleSelectExclusive = async (
    cap: "ocr" | "stt" | "tts",
    serviceId: string | null
  ) => {
    const nextAi = setActiveExclusiveService(aiConfig, cap, serviceId);
    const nextOptions: Options = {
      ...draft,
      AiServices: nextAi,
    };
    const chosenName = serviceId
      ? aiConfig.services.find((s) => s.id === serviceId)?.name ??
        t("services_mgr.ai_service_fallback")
      : t(capFallbackKey(cap), undefined, CAPABILITY_MAP[cap].nativeFallbackLabel);
    await onPersistAiOptions(
      nextOptions,
      t("services_mgr.toast_engine_updated", {
        cap: t(capShortKey(cap), undefined, CAPABILITY_MAP[cap].shortLabel),
      }),
      chosenName
    );
  };

  const handleDuplicate = async (svc: AiServiceConfig) => {
    const now = new Date().toISOString();
    const copy: AiServiceConfig = {
      ...structuredClone(svc),
      id: generateAiServiceId(),
      numericId: allocateAiNumericId(aiConfig.services),
      name: t("services_mgr.copy_suffix", { name: svc.name }),
      enabled: isExclusiveCapability(svc.capability) ? false : svc.enabled,
      createdAt: now,
      updatedAt: now,
    };
    const nextOptions = upsertAiServiceInOptions(seedFullOrders(draft), copy);
    await onPersistAiOptions(nextOptions, t("services_mgr.toast_duplicated"), copy.name);
  };

  const handleActivateLocalAiService = async (service: AiServiceConfig) => {
    let nextOptions = upsertAiServiceInOptions(seedFullOrders(draft), {
      ...service,
      enabled: true,
    });
    if (isExclusiveCapability(service.capability)) {
      const nextAi = setActiveExclusiveService(
        normalizeAiServicesConfig(nextOptions.AiServices),
        service.capability as "ocr" | "stt" | "tts",
        service.id
      );
      nextOptions = { ...nextOptions, AiServices: nextAi };
    } else if (service.capability === "translation") {
      nextOptions = {
        ...nextOptions,
        General: {
          ...nextOptions.General,
          ActiveServices: [service.numericId],
        },
      };
    }
    await onPersistAiOptions(
      nextOptions,
      t("offline_hub.toast_local_activated_title"),
      service.name
    );
  };

  const handleSelectLocalNmtTranslator = async () => {
    const base = seedFullOrders(draft);
    const nextDisabled = base.DisabledServices.filter((id) => id !== LOCAL_NMT_SERVICE_ID);
    const nextOrder = base.ServicesOrder.includes(LOCAL_NMT_SERVICE_ID)
      ? base.ServicesOrder
      : [LOCAL_NMT_SERVICE_ID, ...base.ServicesOrder];
    const nextOptions: Options = {
      ...base,
      DisabledServices: nextDisabled,
      ServicesOrder: nextOrder,
      General: {
        ...base.General,
        ActiveServices: [LOCAL_NMT_SERVICE_ID],
      },
    };
    await onPersistAiOptions(
      nextOptions,
      t("offline_hub.toast_nmt_selected_title"),
      t("offline_hub.toast_nmt_selected_detail")
    );
    setActiveAppTab("translate");
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const removedName = deleteTarget.name;
    const nextOptions = deleteAiServiceInOptions(draft, deleteTarget.id);
    setDeleteTarget(null);
    await onPersistAiOptions(nextOptions, t("services_mgr.toast_removed"), removedName);
  };

  const handleQuickTest = async (svc: AiServiceConfig) => {
    setTestingId(svc.id);
    try {
      const res = await invoke<AiTestResult>("test_ai_service", { service: svc });
      setTestBadges((prev) => ({ ...prev, [svc.id]: res }));
      onToast(
        res.ok
          ? t("services_mgr.toast_test_ok", { name: svc.name })
          : t("services_mgr.toast_test_fail", { name: svc.name }),
        res.ok ? `${res.latencyMs} ms` : res.message,
        res.ok ? "success" : "error"
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : t("services_mgr.error_test_service");
      setTestBadges((prev) => ({
        ...prev,
        [svc.id]: { ok: false, statusCode: null, latencyMs: 0, message: msg },
      }));
      onToast(t("services_mgr.toast_test_fail", { name: svc.name }), msg, "error");
    } finally {
      setTestingId(null);
    }
  };

  const exportJsonText = useMemo(
    () => exportAiServicesJson(aiConfig, includeKeysOnExport),
    [aiConfig, includeKeysOnExport]
  );

  const handleCopyExport = async () => {
    await invoke("set_clipboard", { text: exportJsonText }).catch(() => {});
    setCopiedExport(true);
    onToast(
      t("services_mgr.toast_json_copied"),
      includeKeysOnExport
        ? t("services_mgr.toast_json_with_keys")
        : t("services_mgr.toast_json_without_keys"),
      "success"
    );
    window.setTimeout(() => setCopiedExport(false), 1600);
  };

  const handleDownloadExport = () => {
    const blob = new Blob([exportJsonText], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `hibi-ai-services-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleImportSubmit = async () => {
    setImportError(null);
    try {
      const seeded = seedFullOrders(draft);
      const { config, importedCount } = importAiServicesJson(importText, aiConfig);
      const nextServicesOrder = [...seeded.ServicesOrder];
      const nextDictOrder = [...seeded.DictionariesOrder];
      for (const s of config.services) {
        if (s.capability === "translation" && !nextServicesOrder.includes(s.numericId)) {
          nextServicesOrder.push(s.numericId);
        } else if (s.capability === "web_search" && !nextDictOrder.includes(s.numericId)) {
          nextDictOrder.push(s.numericId);
        }
      }
      await onPersistAiOptions(
        {
          ...seeded,
          AiServices: config,
          ServicesOrder: nextServicesOrder,
          DictionariesOrder: nextDictOrder,
        },
        t("services_mgr.toast_imported_title"),
        t("services_mgr.toast_imported_detail", { count: importedCount })
      );
      setImportText("");
      setPortModalOpen(false);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : t("services_mgr.error_import_json"));
    }
  };

  const renderAiServiceRow = (svc: AiServiceConfig) => {
    const formatMeta = FORMAT_META_MAP[svc.apiFormat];
    const exclusive = isExclusiveCapability(svc.capability);
    const badge = testBadges[svc.id];
    const isTesting = testingId === svc.id;

    return (
      <div
        key={svc.id}
        data-ai-service-row={svc.id}
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-[var(--hibi-elevated)]/40"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {exclusive ? (
            <button
              type="button"
              role="radio"
              aria-checked={svc.enabled}
              aria-label={t("services_mgr.enable_service_aria", { name: svc.name })}
              onClick={() =>
                void handleSelectExclusive(
                  svc.capability as "ocr" | "stt" | "tts",
                  svc.enabled ? null : svc.id
                )
              }
              className={`flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors ${
                svc.enabled
                  ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent)]"
                  : "border-[var(--hibi-border-strong)] bg-transparent hover:border-[var(--hibi-accent-text)]"
              }`}
            >
              {svc.enabled ? <span className="h-1.5 w-1.5 rounded-full bg-white" /> : null}
            </button>
          ) : (
            <Switch
              checked={svc.enabled}
              onCheckedChange={(v) => void handleToggleMulti(svc, v)}
              aria-label={t("services_mgr.enable_service_aria", { name: svc.name })}
            />
          )}

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="truncate text-[13px] font-semibold text-[var(--hibi-text)]">
                {svc.name}
              </span>
              <span className="text-[11px] text-[var(--hibi-text-muted)]">
                {svc.provider || formatMeta?.shortLabel}
                {svc.model ? ` · ${svc.model}` : ""}
              </span>
              {svc.enabled ? (
                <span className="text-[11px] font-medium text-[var(--hibi-success)]">
                  · {t("services_mgr.status_active")}
                </span>
              ) : (
                <span className="text-[11px] text-[var(--hibi-text-muted)]">
                  · {t("services_mgr.status_inactive")}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--hibi-text-muted)]">
              <span className="font-mono">{formatMeta?.shortLabel ?? svc.apiFormat}</span>
              <span>·</span>
              <span className="truncate max-w-[260px] font-mono opacity-80">{svc.baseUrl}</span>
              {svc.voice ? (
                <>
                  <span>·</span>
                  <span className="font-mono">
                    {t("services_mgr.voice_badge", { voice: svc.voice })}
                  </span>
                </>
              ) : null}
              {badge ? (
                <>
                  <span>·</span>
                  <span
                    className={`font-mono tabular-nums ${
                      badge.ok ? "text-[var(--hibi-success)]" : "text-[var(--hibi-danger)]"
                    }`}
                  >
                    {badge.ok ? `OK ${badge.latencyMs}ms` : badge.message}
                  </span>
                </>
              ) : (() => {
                const health = providerHealthMap[`ai:${svc.id}`];
                if (!health) return null;
                const tone =
                  health.status === "healthy"
                    ? "text-emerald-500"
                    : health.status === "degraded" || health.status === "cooldown"
                      ? "text-amber-500"
                      : "text-rose-500";
                return (
                  <>
                    <span>·</span>
                    <span
                      data-service-health-badge={`ai:${svc.id}`}
                      title={health.message}
                      className={`inline-flex items-center gap-1 font-mono tabular-nums ${tone}`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-current" />
                      {health.latencyMs !== null
                        ? `${formatHealthStatusLabel(health.status)} ${health.latencyMs}ms`
                        : formatHealthStatusLabel(health.status)}
                    </span>
                  </>
                );
              })()}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isTesting}
            onClick={() => void handleQuickTest(svc)}
            title={t("services_mgr.test_connection")}
            aria-label={t("services_mgr.test_service_aria", { name: svc.name })}
          >
            {isTesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wifi className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">{t("services_mgr.btn_test")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => openEditModal(svc)}
            aria-label={t("services_mgr.edit_service_aria", { name: svc.name })}
          >
            <Pencil className="h-3.5 w-3.5" />
            <span>{t("services_mgr.btn_edit")}</span>
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            onClick={() => void handleDuplicate(svc)}
            title={t("services_mgr.duplicate_tooltip")}
            aria-label={t("services_mgr.duplicate_service_aria", { name: svc.name })}
          >
            <Copy className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            onClick={() => setDeleteTarget(svc)}
            title={t("services_mgr.remove_tooltip")}
            aria-label={t("services_mgr.remove_service_aria", { name: svc.name })}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    );
  };

  const renderExclusiveSection = (cap: "ocr" | "stt" | "tts") => {
    const capMeta = CAPABILITY_MAP[cap];
    const capLabel = t(capLabelKey(cap), undefined, capMeta.label);
    const capShort = t(capShortKey(cap), undefined, capMeta.shortLabel);
    const capHint = t(capHintKey(cap), undefined, capMeta.exclusivityHint);
    const capFallback = t(capFallbackKey(cap), undefined, capMeta.nativeFallbackLabel);
    const items = aiByCapability[cap];
    const activeService = getActiveExclusiveService(aiConfig, cap);
    const presets = getPresetsForCapability(cap, t).slice(0, 4);

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[13px] font-semibold text-[var(--hibi-text)]">
              {t("services_mgr.active_engine_heading", { cap: capLabel })}
            </h2>
            <p className="text-xs text-[var(--hibi-text-muted)]">{capHint}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="primary"
            onClick={() => openCreateModal(cap)}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("services_mgr.add_cap_ai", { cap: capShort })}</span>
          </Button>
        </div>

        <div
          role="radiogroup"
          aria-label={t("services_mgr.select_engine_aria", { cap: capLabel })}
          className="divide-y divide-[var(--hibi-border)] overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
        >
          {/* Native Built-in Default Option */}
          <div
            onClick={() => void handleSelectExclusive(cap, null)}
            className={`flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition-colors ${
              activeService === null
                ? "bg-[var(--hibi-accent-pill-bg)]/45"
                : "hover:bg-[var(--hibi-elevated)]/40"
            }`}
          >
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                role="radio"
                aria-checked={activeService === null}
                aria-label={capFallback}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleSelectExclusive(cap, null);
                }}
                className={`flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors ${
                  activeService === null
                    ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent)]"
                    : "border-[var(--hibi-border-strong)] bg-transparent"
                }`}
              >
                {activeService === null ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-white" />
                ) : null}
              </button>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[var(--hibi-text)]">
                  {capFallback}
                </div>
                <p className="text-[11px] text-[var(--hibi-text-muted)]">
                  {t("services_mgr.native_fallback_desc")}
                </p>
              </div>
            </div>
            {activeService === null ? (
              <span className="shrink-0 text-[11px] font-medium text-[var(--hibi-success)]">
                {t("services_mgr.status_active")}
              </span>
            ) : null}
          </div>

          {/* Configured AI Services for this exclusive capability */}
          {items.map((svc) => renderAiServiceRow(svc))}
        </div>

        {items.length === 0 ? (
          <div className="space-y-2.5 rounded-2xl border border-dashed border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)]/60 p-4">
            <div className="text-xs font-medium text-[var(--hibi-text)]">
              {t("services_mgr.preset_starter_heading", { cap: capLabel })}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => openCreateModal(cap, preset)}
                  className="flex cursor-pointer flex-col items-start rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-2 text-left transition-colors hover:border-[var(--hibi-accent-pill-border)] hover:bg-[var(--hibi-elevated)]"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--hibi-text)]">
                      {preset.label}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--hibi-accent-text)]">
                      {t("services_mgr.configure_arrow")}
                    </span>
                  </div>
                  <span className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                    {preset.description}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-[var(--hibi-text)]">
            {t("services_mgr.title")}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
            {t("services_mgr.subtitle")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="services-check-health-btn"
            disabled={healthChecking}
            onClick={() => {
              const primaryNativeIds = (
                activeTab === "web_search" ? unifiedDictionaries : unifiedTranslators
              )
                .filter((item): item is Extract<typeof item, { kind: "native" }> => item.kind === "native" && item.enabled)
                .slice(0, DOCK_PRIMARY_LIMIT)
                .map((item) => item.id);
              const nativeServiceIds = Array.from(
                new Set([
                  ...primaryNativeIds,
                  ...(draft.General.ActiveServices ?? []),
                  ...(draft.General.ActiveDictionaryServices ?? []),
                ])
              ).filter((id) => id > 0 && id < 1000);
              void runHealthChecks({ nativeServiceIds });
            }}
          >
            {healthChecking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Activity className="h-3.5 w-3.5" />
            )}
            <span>
              {healthChecking
                ? t("services_mgr.checking_health")
                : t("services_mgr.check_health")}
            </span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              setImportError(null);
              setPortModalOpen(true);
            }}
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t("services_mgr.import_export")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            onClick={() => openCreateModal()}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("services_mgr.new_ai_service")}</span>
          </Button>
        </div>
      </div>

      {/* Quiet Unboxed Active Routing Summary */}
      <div
        data-ai-routing-summary="true"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-[var(--hibi-border)] py-2.5 text-[11.5px] text-[var(--hibi-text-muted)] tabular-nums"
      >
        <span>
          {t("services_mgr.summary_ai_translation")}{" "}
          <strong className="font-semibold text-[var(--hibi-text)]">
            {t("services_mgr.active_count", { count: activeTrCount })}
          </strong>
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {t("services_mgr.summary_ai_search")}{" "}
          <strong className="font-semibold text-[var(--hibi-text)]">
            {t("services_mgr.active_count", { count: activeWsCount })}
          </strong>
        </span>
        <span aria-hidden="true">·</span>
        <span>
          OCR:{" "}
          <strong className="font-semibold text-[var(--hibi-text)]">
            {activeOcr ? activeOcr.name : t("services_mgr.badge_native")}
          </strong>
        </span>
        <span aria-hidden="true">·</span>
        <span>
          STT:{" "}
          <strong className="font-semibold text-[var(--hibi-text)]">
            {activeStt ? activeStt.name : t("services_mgr.badge_native")}
          </strong>
        </span>
        <span aria-hidden="true">·</span>
        <span>
          TTS:{" "}
          <strong className="font-semibold text-[var(--hibi-text)]">
            {activeTts ? activeTts.name : t("services_mgr.badge_native")}
          </strong>
        </span>
        <span aria-hidden="true">·</span>
        {(() => {
          const secretCopy = describeSecretStorageBackend(boot?.secret_storage, t);
          return (
            <span
              data-testid="services-secret-notice"
              className="inline-flex items-center gap-1"
              title={secretCopy.title}
            >
              <Shield className="h-3 w-3 text-[var(--hibi-accent-text)]" />
              <span>
                {t("services_mgr.summary_keys")}{" "}
                <strong className="font-semibold text-[var(--hibi-text)]">
                  {secretCopy.shortLabel}
                </strong>
              </span>
            </span>
          );
        })()}
      </div>

      {/* Capability Filter Tabs */}
      <div
        role="tablist"
        aria-label={t("services_mgr.tabs_aria")}
        className="flex flex-wrap items-center gap-1 border-b border-[var(--hibi-border)] pb-2.5"
      >
        {MANAGER_TABS.map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          const count =
            tab.id === "all_ai"
              ? aiConfig.services.length
              : aiByCapability[tab.id].length;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => {
                setActiveTab(tab.id);
                setDraggingId(null);
                setDragOverId(null);
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] border px-3 py-1.5 text-xs font-medium transition-colors ${
                selected
                  ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                  : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{t(tab.labelKey)}</span>
              {count > 0 ? (
                <span className="font-mono text-[10.5px] tabular-nums opacity-75">
                  ({count})
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Tabs 1 & 2: Unified Reorderable Native + AI Lists */}
      {activeTab === "translation" || activeTab === "web_search"
        ? (() => {
            const isTranslation = activeTab === "translation";
            const kind: "tr" | "dict" = isTranslation ? "tr" : "dict";
            const items = isTranslation ? unifiedTranslators : unifiedDictionaries;
            const aiItemsCount = isTranslation
              ? aiByCapability.translation.length
              : aiByCapability.web_search.length;
            const totalEnabled = items.filter((item) => item.enabled).length;
            let enabledSeen = 0;
            let boundaryRendered = false;

            return (
              <div className="space-y-4">
                {isTranslation ? (
                  <OfflineTranslationHub
                    existingAiServices={aiConfig.services}
                    allocateNewServiceIds={() => ({
                      id: generateAiServiceId(),
                      numericId: allocateAiNumericId(aiConfig.services),
                    })}
                    onActivateAiService={handleActivateLocalAiService}
                    onSelectLocalNmtTranslator={handleSelectLocalNmtTranslator}
                    onToast={onToast}
                  />
                ) : null}

                <section className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-[13px] font-semibold text-[var(--hibi-text)]">
                        {isTranslation
                          ? t("services_mgr.translators_heading")
                          : t("services_mgr.dictionaries_heading")}
                      </h2>
                      <p className="text-xs text-[var(--hibi-text-muted)]">
                        {t("services_mgr.dock_order_hint", { limit: DOCK_PRIMARY_LIMIT })}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!isTranslation ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={async () => {
                            const picked = await pickDirectoryDialog(
                              t("services_mgr.pick_offline_dir")
                            );
                            if (picked) {
                              onMutateOptions((d) => {
                                d.OfflineDictionaries.push({ Path: picked, Enabled: true });
                              });
                            }
                          }}
                        >
                          <FolderPlus className="h-3.5 w-3.5" />
                          <span>{t("services_mgr.offline_folder")}</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          openCreateModal(isTranslation ? "translation" : "web_search")
                        }
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>
                          {isTranslation
                            ? t("services_mgr.add_ai_translator")
                            : t("services_mgr.add_ai_search")}
                        </span>
                      </Button>
                    </div>
                  </div>

                  <div
                    data-unified-service-list={kind}
                    className="divide-y divide-[var(--hibi-border)]/70 overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
                  >
                    {items.map((item, idx) => {
                      if (item.enabled) enabledSeen += 1;
                      const showBoundaryAfter =
                        !boundaryRendered &&
                        item.enabled &&
                        enabledSeen === DOCK_PRIMARY_LIMIT &&
                        totalEnabled > DOCK_PRIMARY_LIMIT &&
                        idx < items.length - 1;
                      if (showBoundaryAfter) boundaryRendered = true;

                      const isFirst = idx === 0;
                      const isLast = idx === items.length - 1;
                      const isDragTarget = dragOverId === item.id && draggingId !== item.id;
                      const displayName =
                        item.kind === "native" ? item.meta.name : item.config.name;
                      const aiBadge = item.kind === "ai" ? testBadges[item.config.id] : undefined;
                      const isTesting = item.kind === "ai" && testingId === item.config.id;
                      const formatMeta =
                        item.kind === "ai" ? FORMAT_META_MAP[item.config.apiFormat] : undefined;

                      return (
                        <div key={`${kind}-${item.kind}-${item.id}`}>
                          <div
                            draggable
                            onDragStart={(e) => {
                              setDraggingId(item.id);
                              e.dataTransfer.effectAllowed = "move";
                              e.dataTransfer.setData("text/plain", String(item.id));
                            }}
                            onDragOver={(e) => {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = "move";
                              if (dragOverId !== item.id) setDragOverId(item.id);
                            }}
                            onDragLeave={() => {
                              if (dragOverId === item.id) setDragOverId(null);
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              const raw = e.dataTransfer.getData("text/plain");
                              const sourceId = draggingId ?? Number(raw);
                              if (Number.isFinite(sourceId)) {
                                void handleDropUnified(kind, sourceId, item.id);
                              }
                            }}
                            onDragEnd={() => {
                              setDraggingId(null);
                              setDragOverId(null);
                            }}
                            data-service-row-id={item.id}
                            data-ai-service-row={item.kind === "ai" ? item.config.id : undefined}
                            className={`flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 transition-colors ${
                              isDragTarget
                                ? "border-t-2 border-t-[var(--hibi-accent)] bg-[var(--hibi-accent-pill-bg)]/35"
                                : draggingId === item.id
                                  ? "opacity-55"
                                  : "hover:bg-[var(--hibi-elevated)]/35"
                            }`}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <span
                                aria-hidden="true"
                                title={t("services_mgr.drag_to_reorder")}
                                className="cursor-grab text-[var(--hibi-text-muted)]/60 hover:text-[var(--hibi-text-muted)] active:cursor-grabbing"
                              >
                                <GripVertical className="h-3.5 w-3.5" />
                              </span>

                              <span className="w-4 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]/80">
                                {idx + 1}
                              </span>

                              <Switch
                                checked={item.enabled}
                                onCheckedChange={(checked) => {
                                  if (item.kind === "native") {
                                    void handleToggleNative(kind, item.id, checked);
                                  } else {
                                    void handleToggleMulti(item.config, checked);
                                  }
                                }}
                                aria-label={t("services_mgr.enable_service_aria", { name: displayName })}
                              />

                              {item.kind === "native" ? (
                                <ServiceBadgeIcon svc={item.meta} size="sm" />
                              ) : (
                                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]">
                                  <Sparkles className="h-3 w-3" />
                                </span>
                              )}

                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span
                                    className={`truncate text-[13px] font-medium ${
                                      item.enabled
                                        ? "text-[var(--hibi-text)]"
                                        : "text-[var(--hibi-text-muted)] line-through decoration-[var(--hibi-text-muted)]/40"
                                    }`}
                                  >
                                    {displayName}
                                  </span>
                                  {item.kind === "native" ? (
                                    <span className="text-[11px] text-[var(--hibi-text-muted)]">
                                      {t("services_mgr.badge_native")}
                                    </span>
                                  ) : (
                                    <span className="text-[11px] text-[var(--hibi-text-muted)]">
                                      {item.config.provider || formatMeta?.shortLabel}
                                      {item.config.model ? ` · ${item.config.model}` : ""}
                                    </span>
                                  )}
                                  {!item.enabled ? (
                                    <span className="text-[11px] text-[var(--hibi-text-muted)]">
                                      · {t("services_mgr.status_hidden")}
                                    </span>
                                  ) : null}
                                  {(() => {
                                    const healthKey =
                                      item.kind === "native"
                                        ? `native:${item.id}`
                                        : `ai:${item.config.id}`;
                                    const health = providerHealthMap[healthKey];
                                    if (!health) return null;
                                    const healthStatus: HealthStatus = health.status;
                                    const dotColor =
                                      healthStatus === "healthy"
                                        ? "bg-emerald-500 text-emerald-500"
                                        : healthStatus === "degraded" || healthStatus === "cooldown"
                                          ? "bg-amber-500 text-amber-500"
                                          : healthStatus === "unhealthy"
                                            ? "bg-rose-500 text-rose-500"
                                            : "bg-zinc-400 text-[var(--hibi-text-muted)]";
                                    const [bgCls, textCls] = dotColor.split(" ");
                                    return (
                                      <span
                                        data-service-health-badge={healthKey}
                                        title={health.message}
                                        className={`inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums ${textCls}`}
                                      >
                                        <span className={`h-1.5 w-1.5 rounded-full ${bgCls}`} />
                                        {health.latencyMs !== null
                                          ? `${health.latencyMs}ms`
                                          : formatHealthStatusLabel(healthStatus)}
                                      </span>
                                    );
                                  })()}
                                </div>

                                {item.kind === "ai" ? (
                                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                                    <span className="font-mono">
                                      {formatMeta?.shortLabel ?? item.config.apiFormat}
                                    </span>
                                    <span>·</span>
                                    <span className="max-w-[240px] truncate font-mono opacity-80">
                                      {item.config.baseUrl}
                                    </span>
                                    {aiBadge ? (
                                      <>
                                        <span>·</span>
                                        <span
                                          className={`font-mono tabular-nums ${
                                            aiBadge.ok
                                              ? "text-[var(--hibi-success)]"
                                              : "text-[var(--hibi-danger)]"
                                          }`}
                                        >
                                          {aiBadge.ok
                                            ? `OK ${aiBadge.latencyMs}ms`
                                            : aiBadge.message}
                                        </span>
                                      </>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              {item.kind === "ai" ? (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={isTesting}
                                    onClick={() => void handleQuickTest(item.config)}
                                    title={t("services_mgr.test_connection")}
                                    aria-label={t("services_mgr.test_service_aria", { name: displayName })}
                                  >
                                    {isTesting ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Wifi className="h-3.5 w-3.5" />
                                    )}
                                    <span className="hidden sm:inline">{t("services_mgr.btn_test")}</span>
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => openEditModal(item.config)}
                                    aria-label={t("services_mgr.edit_service_aria", { name: displayName })}
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                    <span>{t("services_mgr.btn_edit")}</span>
                                  </Button>
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    onClick={() => void handleDuplicate(item.config)}
                                    title={t("services_mgr.duplicate_tooltip")}
                                    aria-label={t("services_mgr.duplicate_service_aria", { name: displayName })}
                                  >
                                    <Copy className="h-3.5 w-3.5" />
                                  </Button>
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    onClick={() => setDeleteTarget(item.config)}
                                    title={t("services_mgr.remove_tooltip")}
                                    aria-label={t("services_mgr.remove_service_aria", { name: displayName })}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                  <span
                                    aria-hidden="true"
                                    className="mx-0.5 h-4 w-px bg-[var(--hibi-border)]"
                                  />
                                </>
                              ) : item.id === 32 || item.id === 33 ? (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => {
                                      openEnginesConfigRef.current?.scrollIntoView({
                                        behavior: "smooth",
                                        block: "center",
                                      });
                                    }}
                                    title={t("services_mgr.configure_service_aria", { name: displayName })}
                                    aria-label={t("services_mgr.configure_service_aria", { name: displayName })}
                                  >
                                    <SlidersHorizontal className="h-3.5 w-3.5" />
                                    <span className="hidden sm:inline">{t("services_mgr.btn_configure")}</span>
                                  </Button>
                                  <span
                                    aria-hidden="true"
                                    className="mx-0.5 h-4 w-px bg-[var(--hibi-border)]"
                                  />
                                </>
                              ) : null}

                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                disabled={isFirst}
                                onClick={() => void handleMoveUnified(kind, item.id, -1)}
                                title={t("services_mgr.move_up_aria", { name: displayName })}
                                aria-label={t("services_mgr.move_up_aria", { name: displayName })}
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                disabled={isLast}
                                onClick={() => void handleMoveUnified(kind, item.id, 1)}
                                title={t("services_mgr.move_down_aria", { name: displayName })}
                                aria-label={t("services_mgr.move_down_aria", { name: displayName })}
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </div>

                          {showBoundaryAfter ? (
                            <div
                              data-dock-boundary={kind}
                              className="flex items-center justify-between gap-2 border-t border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/45 px-4 py-1.5 text-[10.5px] font-medium text-[var(--hibi-text-muted)]"
                            >
                              <span>
                                {t("services_mgr.dock_boundary_above", { limit: DOCK_PRIMARY_LIMIT })}
                              </span>
                              <span>{t("services_mgr.dock_boundary_below")}</span>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </section>

                {aiItemsCount === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)]/55 px-4 py-3">
                    <p className="text-xs text-[var(--hibi-text-muted)]">
                      {isTranslation
                        ? t("services_mgr.empty_ai_translators")
                        : t("services_mgr.empty_ai_search")}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => openCreateModal(isTranslation ? "translation" : "web_search")}
                    >
                      {isTranslation ? (
                        <Sparkles className="h-3.5 w-3.5" />
                      ) : (
                        <Globe className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {isTranslation
                          ? t("services_mgr.cta_first_ai_translator")
                          : t("services_mgr.cta_first_ai_search")}
                      </span>
                    </Button>
                  </div>
                ) : null}

                {isTranslation ? (
                  <section
                    ref={openEnginesConfigRef}
                    data-testid="open-translators-config"
                    className="space-y-2.5 pb-14"
                  >
                    <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                      {t("services_mgr.open_engines_section")}
                    </div>

                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                      {/* LibreTranslate self-hosted / mirror config */}
                      <div className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2.5">
                              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]">
                                <Server className="h-4 w-4" />
                              </span>
                              <div>
                                <p className="text-[13px] font-semibold text-[var(--hibi-text)]">
                                  {t("services_mgr.lt_title")}
                                </p>
                                <p className="text-[11px] text-[var(--hibi-text-muted)]">
                                  {t("services_mgr.lt_subtitle")}
                                </p>
                              </div>
                            </div>
                          </div>

                          <div className="space-y-2.5">
                            <label className="block space-y-1">
                              <span className="text-[11.5px] font-medium text-[var(--hibi-text-muted)]">
                                {t("services_mgr.lt_url_label")}
                              </span>
                              <input
                                type="url"
                                data-testid="libretranslate-url-input"
                                value={draft.Advanced?.LibreTranslateUrl ?? ""}
                                onChange={(e) =>
                                  onMutateOptions((d) => {
                                    d.Advanced.LibreTranslateUrl = e.target.value;
                                  })
                                }
                                placeholder={t("services_mgr.lt_url_placeholder")}
                                className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                              />
                            </label>

                            <label className="block space-y-1">
                              <span className="text-[11.5px] font-medium text-[var(--hibi-text-muted)]">
                                {t("services_mgr.lt_key_label")}
                              </span>
                              <input
                                type="password"
                                autoComplete="off"
                                data-testid="libretranslate-apikey-input"
                                value={draft.Advanced?.LibreTranslateApiKey ?? ""}
                                onChange={(e) =>
                                  onMutateOptions((d) => {
                                    d.Advanced.LibreTranslateApiKey = e.target.value;
                                  })
                                }
                                placeholder={t("services_mgr.lt_key_placeholder")}
                                className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                              />
                            </label>
                          </div>
                        </div>

                        <div className="space-y-2 pt-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-[11px] text-[var(--hibi-text-subtle)]">
                              {t("services_mgr.lt_no_fallback_note")}
                            </p>
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              data-testid="libretranslate-test-btn"
                              disabled={ltTesting}
                              onClick={() => void handleTestLibreTranslate()}
                            >
                              {ltTesting ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Wifi className="h-3.5 w-3.5" />
                              )}
                              <span>{t("services_mgr.test_connection")}</span>
                            </Button>
                          </div>

                          {ltTestResult ? (
                            <div
                              data-testid="libretranslate-test-result"
                              className={`rounded-lg border px-3 py-2 text-[11.5px] ${
                                ltTestResult.ok
                                  ? "border-[var(--hibi-success)]/35 bg-[var(--hibi-success)]/10 text-[var(--hibi-success)]"
                                  : "border-[var(--hibi-danger)]/35 bg-[var(--hibi-danger)]/10 text-[var(--hibi-danger)]"
                              }`}
                            >
                              <span className="font-medium">{ltTestResult.message}</span>
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {/* MyMemory free quota / contact email config */}
                      <div className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
                        <div className="space-y-3">
                          <div className="flex items-center gap-2.5">
                            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]">
                              <Mail className="h-4 w-4" />
                            </span>
                            <div>
                              <p className="text-[13px] font-semibold text-[var(--hibi-text)]">
                                {t("services_mgr.mm_title")}
                              </p>
                              <p className="text-[11px] text-[var(--hibi-text-muted)]">
                                {t("services_mgr.mm_subtitle")}
                              </p>
                            </div>
                          </div>

                          <label className="block space-y-1">
                            <span className="text-[11.5px] font-medium text-[var(--hibi-text-muted)]">
                              {t("services_mgr.mm_email_label")}
                            </span>
                            <input
                              type="email"
                              data-testid="mymemory-email-input"
                              value={draft.Advanced?.MyMemoryEmail ?? ""}
                              onChange={(e) =>
                                onMutateOptions((d) => {
                                  d.Advanced.MyMemoryEmail = e.target.value;
                                })
                              }
                              placeholder={t("services_mgr.mm_email_placeholder")}
                              className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-3 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                            />
                          </label>
                        </div>

                        <p className="text-[11px] leading-relaxed text-[var(--hibi-text-subtle)]">
                          {t("services_mgr.mm_quota_note")}
                        </p>
                      </div>

                      {/* Google Lens optional credential (stored DPAPI-encrypted in-app) */}
                      <div className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
                        <div className="space-y-3">
                          <div className="flex items-center gap-2.5">
                            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]">
                              <Camera className="h-4 w-4" />
                            </span>
                            <div>
                              <p className="text-[13px] font-semibold text-[var(--hibi-text)]">
                                {t("services_mgr.lens_title")}
                              </p>
                              <p className="text-[11px] text-[var(--hibi-text-muted)]">
                                {t("services_mgr.lens_subtitle")}
                              </p>
                            </div>
                          </div>

                          <label className="block space-y-1">
                            <span className="text-[11.5px] font-medium text-[var(--hibi-text-muted)]">
                              {t("services_mgr.lens_key_label")}
                            </span>
                            <input
                              type="password"
                              autoComplete="off"
                              data-testid="google-lens-api-key-input"
                              value={draft.Advanced?.GoogleLensApiKey ?? ""}
                              onChange={(e) =>
                                onMutateOptions((d) => {
                                  d.Advanced.GoogleLensApiKey = e.target.value;
                                })
                              }
                              placeholder={t("services_mgr.lens_key_placeholder")}
                              className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                            />
                          </label>
                        </div>

                        <p className="text-[11px] leading-relaxed text-[var(--hibi-text-subtle)]">
                          {t("services_mgr.lens_note")}
                        </p>
                      </div>
                    </div>
                  </section>
                ) : null}

                {!isTranslation ? (
                  <section className="space-y-2">
                    <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                      {t("services_mgr.offline_csv_section")}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]">
                          <Database className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[13px] font-medium text-[var(--hibi-text)]">
                            {t("services_mgr.offline_csv_title")}
                          </p>
                          <p className="text-xs tabular-nums text-[var(--hibi-text-muted)]">
                            {t("services_mgr.offline_csv_stats", {
                              files: formatNumber(offlineDictionaries.length),
                              entries: formatNumber(offlineIndexStats.totalEntries),
                            })}
                          </p>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setDictionaryViewMode("offline");
                          setActiveAppTab("dictionary");
                        }}
                      >
                        <Database className="h-3.5 w-3.5" />
                        <span>{t("services_mgr.manage_offline_csv")}</span>
                      </Button>
                    </div>
                  </section>
                ) : null}

                {!isTranslation && draft.OfflineDictionaries.length > 0 ? (
                  <section className="space-y-2">
                    <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                      {t("services_mgr.offline_xdxf_section")}
                    </div>
                    <div className="divide-y divide-[var(--hibi-border)]/70 overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
                      {draft.OfflineDictionaries.map((od, idx) => (
                        <div
                          key={`off-${idx}`}
                          className="flex min-h-[44px] items-center justify-between gap-2 px-4 py-2 text-xs hover:bg-[var(--hibi-elevated)]/35"
                        >
                          <label className="flex min-w-0 items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={od.Enabled !== false}
                              onChange={(e) =>
                                onMutateOptions((d) => {
                                  d.OfflineDictionaries[idx].Enabled = e.target.checked;
                                })
                              }
                              className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
                            />
                            <span className="truncate font-mono text-[11px] text-[var(--hibi-text)]">
                              {od.Path}
                            </span>
                          </label>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            onClick={() =>
                              onMutateOptions((d) => {
                                d.OfflineDictionaries.splice(idx, 1);
                              })
                            }
                            aria-label={t("services_mgr.remove_offline_dict_aria")}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}
              </div>
            );
          })()
        : null}

      {/* Tabs 3, 4, 5: Exclusive Capabilities (OCR, STT, TTS) */}
      {activeTab === "ocr" ? renderExclusiveSection("ocr") : null}
      {activeTab === "stt" ? renderExclusiveSection("stt") : null}
      {activeTab === "tts" ? (
        <div className="space-y-5">
          <VoiceSupportPanel />
          {renderExclusiveSection("tts")}
        </div>
      ) : null}

      {/* Tab 6: Unified Inventory of All Configured AI Services */}
      {activeTab === "all_ai" ? (
        <div className="space-y-4">
          {aiConfig.services.length === 0 ? (
            <div className="space-y-3 rounded-2xl border border-dashed border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)]/55 p-6 text-center">
              <Sparkles className="mx-auto h-6 w-6 text-[var(--hibi-accent-text)]" />
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-[var(--hibi-text)]">
                  {t("services_mgr.empty_all_ai_title")}
                </h2>
                <p className="mx-auto max-w-md text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                  {t("services_mgr.empty_all_ai_desc")}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {AI_CAPABILITIES.map((cap) => (
                  <Button
                    key={cap.id}
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => openCreateModal(cap.id)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{t(capShortKey(cap.id), undefined, cap.shortLabel)}</span>
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            AI_CAPABILITIES.map((cap) => {
              const list = aiByCapability[cap.id];
              if (list.length === 0) return null;
              return (
                <section key={cap.id} className="space-y-2">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-accent-text)]">
                      {t(capLabelKey(cap.id), undefined, cap.label)} ·{" "}
                      {cap.exclusive
                        ? t("services_mgr.mode_exclusive_tag")
                        : t("services_mgr.mode_multi_tag")}
                    </span>
                    <button
                      type="button"
                      onClick={() => openCreateModal(cap.id)}
                      className="cursor-pointer text-[11px] font-medium text-[var(--hibi-accent-text)] hover:underline"
                    >
                      {t("services_mgr.inline_add")}
                    </button>
                  </div>
                  <div className="divide-y divide-[var(--hibi-border)] overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
                    {list.map((svc) => renderAiServiceRow(svc))}
                  </div>
                </section>
              );
            })
          )}
        </div>
      ) : null}

      {/* Create / Edit AI Service Modal */}
      <AiServiceEditorModal
        open={editorOpen}
        onOpenChange={setEditorOpen}
        initialService={editingService}
        defaultCapability={editorDefaultCap}
        initialPreset={editorPreset}
        existingServices={aiConfig.services}
        onSave={handleSaveService}
      />

      {/* Delete Confirmation Modal */}
      <ModalDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(v) => {
          if (!v) setDeleteTarget(null);
        }}
        title={t("services_mgr.delete_modal_title")}
      >
        <div className="space-y-4 text-xs text-[var(--hibi-text-muted)]">
          <p className="leading-relaxed">
            {deleteTarget && isExclusiveCapability(deleteTarget.capability) && deleteTarget.enabled
              ? t("services_mgr.delete_modal_confirm_exclusive", {
                  name: deleteTarget.name,
                  fallback: t(
                    capFallbackKey(deleteTarget.capability),
                    undefined,
                    CAPABILITY_MAP[deleteTarget.capability].nativeFallbackLabel
                  ),
                })
              : t("services_mgr.delete_modal_confirm", {
                  name: deleteTarget?.name ?? "",
                })}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setDeleteTarget(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={() => void handleConfirmDelete()}
              className="bg-rose-600 hover:bg-rose-500"
            >
              {t("services_mgr.btn_remove")}
            </Button>
          </div>
        </div>
      </ModalDialog>

      {/* Import / Export JSON Modal */}
      <ModalDialog
        open={portModalOpen}
        onOpenChange={setPortModalOpen}
        title={t("services_mgr.port_modal_title")}
        className="w-[min(94vw,620px)]"
      >
        <div className="space-y-4">
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--hibi-text)]">
                {t("services_mgr.export_heading")}
              </span>
              <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--hibi-text-muted)]">
                <span>{t("services_mgr.include_api_keys")}</span>
                <Switch
                  checked={includeKeysOnExport}
                  onCheckedChange={setIncludeKeysOnExport}
                  aria-label={t("services_mgr.include_api_keys_aria")}
                />
              </label>
            </div>
            <textarea
              readOnly
              rows={6}
              value={exportJsonText}
              aria-label={t("services_mgr.export_textarea_aria")}
              className="hibi-scroll w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 font-mono text-[11px] text-[var(--hibi-text)] outline-none"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--hibi-text-muted)]">
                {includeKeysOnExport
                  ? t("services_mgr.export_keys_warning")
                  : t("services_mgr.export_keys_safe")}
              </span>
              <div className="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="secondary" onClick={() => void handleCopyExport()}>
                  {copiedExport ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedExport ? t("services_mgr.btn_copied") : t("services_mgr.btn_copy")}</span>
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={handleDownloadExport}>
                  <Download className="h-3.5 w-3.5" />
                  <span>{t("services_mgr.btn_download_json")}</span>
                </Button>
              </div>
            </div>
          </section>

          <section className="space-y-2.5 border-t border-[var(--hibi-border)] pt-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--hibi-text)]">
                {t("services_mgr.import_heading")}
              </span>
              <input
                ref={importFileRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    const txt = await file.text();
                    setImportText(txt);
                    setImportError(null);
                  }
                  e.currentTarget.value = "";
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => importFileRef.current?.click()}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t("services_mgr.btn_load_file")}</span>
              </Button>
            </div>
            <textarea
              rows={5}
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                setImportError(null);
              }}
              placeholder={t("services_mgr.import_placeholder")}
              aria-label={t("services_mgr.import_textarea_aria")}
              className="hibi-scroll w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 font-mono text-[11px] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
            />
            {importError ? (
              <p role="alert" className="text-[11px] font-medium text-[var(--hibi-danger)]">
                {importError}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setPortModalOpen(false)}>
                {t("common.close")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={!importText.trim()}
                onClick={() => void handleImportSubmit()}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t("services_mgr.btn_import_services")}</span>
              </Button>
            </div>
          </section>
        </div>
      </ModalDialog>
    </div>
  );
}
