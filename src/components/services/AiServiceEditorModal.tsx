import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Languages,
  Loader2,
  Mic,
  Plus,
  RefreshCw,
  ScanText,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
  Wifi,
} from "lucide-react";
import { ModalDialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { Select } from "@/components/ui/Select";
import { invoke } from "@/lib/tauri";
import {
  AI_CAPABILITIES,
  FORMAT_META_MAP,
  createBlankAiService,
  createDraftFromPreset,
  defaultCustomHttpForCapability,
  getFormatsForCapability,
  getLocalizedApiFormat,
  getLocalizedCapability,
  getPresetsForCapability,
} from "@/lib/aiCatalog";
import {
  allocateAiNumericId,
  generateAiServiceId,
  isExclusiveCapability,
  validateAiService,
} from "@/lib/aiRouting";
import { useI18n } from "@/lib/i18n/useI18n";
import type {
  AiApiFormat,
  AiAuthMode,
  AiCapability,
  AiPresetDefinition,
  AiServiceConfig,
  AiTestResult,
  CustomHttpResponseType,
} from "@/types/ai";

const AUDIO_FORMAT_OPTIONS: { value: NonNullable<AiServiceConfig["audioFormat"]>; label: string }[] = [
  { value: "mp3", label: "MP3" },
  { value: "wav", label: "WAV" },
  { value: "opus", label: "Opus" },
  { value: "aac", label: "AAC" },
  { value: "flac", label: "FLAC" },
];

const CAPABILITY_ICON_MAP: Record<AiCapability, typeof Languages> = {
  translation: Languages,
  web_search: Globe,
  ocr: ScanText,
  stt: Mic,
  tts: Volume2,
};

const TEMPLATE_HINTS: Record<AiCapability, string> = {
  translation: "{{text}}, {{source_lang}}, {{target_lang}}, {{model}}, {{prompt}}",
  web_search: "{{query}}, {{target_lang}}, {{model}}, {{prompt}}",
  ocr: "{{image_base64}}, {{mime_type}}, {{language}}, {{model}}, {{prompt}}",
  stt: "{{audio_base64}}, {{mime_type}}, {{language}}, {{model}}",
  tts: "{{text}}, {{voice}}, {{language}}, {{speed}}, {{model}}",
};

export interface AiServiceEditorModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialService: AiServiceConfig | null;
  defaultCapability: AiCapability;
  initialPreset?: AiPresetDefinition | null;
  existingServices: AiServiceConfig[];
  onSave: (service: AiServiceConfig) => Promise<void> | void;
}

export function AiServiceEditorModal({
  open,
  onOpenChange,
  initialService,
  defaultCapability,
  initialPreset = null,
  existingServices,
  onSave,
}: AiServiceEditorModalProps) {
  const { t } = useI18n();
  const isEditing = Boolean(initialService);

  const authModeOptions = useMemo<{ value: AiAuthMode; label: string }[]>(
    () => [
      { value: "bearer", label: "Authorization: Bearer <key>" },
      { value: "x-api-key", label: t("ui_services.header_x_api_key_x_goog_api_key") },
      { value: "api-key", label: t("ui_services.header_api_key_azure") },
      { value: "query-key", label: "Query ?key=<key> (Google Cloud)" },
      { value: "token", label: "Authorization: Token <key> (Deepgram)" },
      { value: "xi-api-key", label: t("ui_services.header_xi_api_key_elevenlabs") },
      { value: "subscription-token", label: t("ui_services.header_x_subscription_token_brave") },
      { value: "ocp-apim-key", label: t("ui_services.header_ocp_apim_subscription_key_azure") },
      { value: "header-custom", label: t("ai_editor.auth_custom_header") },
      { value: "basic", label: "Authorization: Basic <base64>" },
      { value: "none", label: t("ai_editor.auth_none") },
    ],
    [t]
  );

  const customResponseTypes = useMemo<{ value: CustomHttpResponseType; label: string }[]>(
    () => [
      { value: "json-text", label: t("ai_editor.resp_json_text") },
      { value: "raw-text", label: t("ai_editor.resp_raw_text") },
      { value: "binary-audio", label: t("ai_editor.resp_binary_audio") },
      { value: "json-audio-base64", label: t("ai_editor.resp_json_audio") },
    ],
    [t]
  );

  const [draft, setDraft] = useState<AiServiceConfig>(() =>
    initialService
      ? structuredClone(initialService)
      : initialPreset
        ? createDraftFromPreset(
            initialPreset,
            generateAiServiceId(),
            allocateAiNumericId(existingServices)
          )
        : createBlankAiService(
            defaultCapability,
            generateAiServiceId(),
            allocateAiNumericId(existingServices)
          )
  );

  const [showKey, setShowKey] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiTestResult | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(
    initialPreset?.id ?? null
  );

  useEffect(() => {
    if (!open) return;
    if (initialService) {
      setDraft(structuredClone(initialService));
      setSelectedPresetId(null);
      setAdvancedOpen(
        Boolean(
          initialService.systemPrompt?.trim() ||
            initialService.apiVersion?.trim() ||
            initialService.customHeaders.length > 0
        )
      );
    } else if (initialPreset) {
      setDraft(
        createDraftFromPreset(
          initialPreset,
          generateAiServiceId(),
          allocateAiNumericId(existingServices)
        )
      );
      setSelectedPresetId(initialPreset.id);
      setAdvancedOpen(false);
    } else {
      setDraft(
        createBlankAiService(
          defaultCapability,
          generateAiServiceId(),
          allocateAiNumericId(existingServices)
        )
      );
      setSelectedPresetId(null);
      setAdvancedOpen(false);
    }
    setShowKey(false);
    setErrors({});
    setTestResult(null);
    setFetchedModels([]);
    setModelsError(null);
  }, [open, initialService, initialPreset, defaultCapability, existingServices]);

  const capabilityMeta = useMemo(
    () => getLocalizedCapability(draft.capability, t),
    [draft.capability, t]
  );
  const formatOptions = useMemo(
    () => getFormatsForCapability(draft.capability, t),
    [draft.capability, t]
  );
  const formatMeta = useMemo(
    () => getLocalizedApiFormat(draft.apiFormat, t),
    [draft.apiFormat, t]
  );
  const presetsForCapability = useMemo(
    () => getPresetsForCapability(draft.capability, t),
    [draft.capability, t]
  );

  const updateDraft = (patch: Partial<AiServiceConfig>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setTestResult(null);
  };

  const handleCapabilityChange = (nextCap: AiCapability) => {
    if (nextCap === draft.capability) return;
    const formats = getFormatsForCapability(nextCap);
    const keepFormat = formats.some((f) => f.id === draft.apiFormat);
    const nextFormat = keepFormat ? draft.apiFormat : (formats[0]?.id ?? "custom-http");
    const nextMeta = FORMAT_META_MAP[nextFormat];

    setDraft((prev) => ({
      ...prev,
      capability: nextCap,
      apiFormat: nextFormat,
      baseUrl: keepFormat ? prev.baseUrl : nextMeta.defaultBaseUrl,
      authMode: keepFormat ? prev.authMode : nextMeta.defaultAuthMode,
      voice: nextCap === "tts" ? prev.voice || "alloy" : prev.voice,
      customHttp:
        nextFormat === "custom-http"
          ? defaultCustomHttpForCapability(nextCap)
          : prev.customHttp,
    }));
    setSelectedPresetId(null);
    setErrors({});
    setTestResult(null);
    setFetchedModels([]);
    setModelsError(null);
  };

  const handleFormatChange = (nextFmt: AiApiFormat) => {
    const meta = FORMAT_META_MAP[nextFmt];
    if (!meta) return;
    setDraft((prev) => ({
      ...prev,
      apiFormat: nextFmt,
      provider: prev.provider.trim() ? prev.provider : meta.shortLabel,
      baseUrl: meta.defaultBaseUrl || prev.baseUrl,
      authMode: meta.defaultAuthMode,
      customHttp:
        nextFmt === "custom-http"
          ? prev.customHttp ?? defaultCustomHttpForCapability(prev.capability)
          : undefined,
    }));
    setSelectedPresetId(null);
    setErrors((prev) => {
      const next = { ...prev };
      delete next.apiFormat;
      delete next.baseUrl;
      delete next.model;
      return next;
    });
    setTestResult(null);
    setFetchedModels([]);
    setModelsError(null);
  };

  const applyPreset = (preset: AiPresetDefinition) => {
    const next = createDraftFromPreset(preset, draft.id, draft.numericId);
    setDraft((prev) => ({
      ...next,
      apiKey: prev.apiKey,
      enabled: prev.enabled,
      createdAt: prev.createdAt,
    }));
    setSelectedPresetId(preset.id);
    setErrors({});
    setTestResult(null);
    setFetchedModels([]);
    setModelsError(null);
  };

  const handleFetchModels = async () => {
    setModelsError(null);
    setFetchingModels(true);
    try {
      const list = await invoke<string[]>("fetch_ai_models", { service: draft });
      const clean = (list ?? []).filter((m) => typeof m === "string" && m.trim().length > 0);
      setFetchedModels(clean);
      if (clean.length === 0) {
        setModelsError(t("ai_editor.models_empty_err"));
      }
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : t("ai_editor.models_fetch_err"));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestConnection = async () => {
    const validation = validateAiService(draft);
    setErrors(validation.errors);
    if (!validation.valid) {
      setTestResult({
        ok: false,
        statusCode: null,
        latencyMs: 0,
        message: t("ai_editor.fix_fields_err"),
      });
      return;
    }

    setTesting(true);
    setTestResult(null);
    try {
      const res = await invoke<AiTestResult>("test_ai_service", { service: draft });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        statusCode: null,
        latencyMs: 0,
        message: err instanceof Error ? err.message : t("ai_editor.connect_err"),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const validation = validateAiService(draft);
    setErrors(validation.errors);
    if (!validation.valid) return;
    setSaving(true);
    try {
      await onSave({
        ...draft,
        name: draft.name.trim(),
        provider: draft.provider.trim() || formatMeta.shortLabel,
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        customHeaders: draft.customHeaders.filter((h) => h.key.trim().length > 0),
        updatedAt: new Date().toISOString(),
      });
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  const addCustomHeader = () => {
    updateDraft({
      customHeaders: [...draft.customHeaders, { key: "", value: "" }],
    });
  };

  const updateCustomHeader = (index: number, field: "key" | "value", value: string) => {
    const next = draft.customHeaders.map((h, i) =>
      i === index ? { ...h, [field]: value } : h
    );
    updateDraft({ customHeaders: next });
  };

  const removeCustomHeader = (index: number) => {
    updateDraft({
      customHeaders: draft.customHeaders.filter((_, i) => i !== index),
    });
  };

  const customHttp = draft.customHttp ?? defaultCustomHttpForCapability(draft.capability);

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title={
        isEditing
          ? t("ai_editor.title_edit", { name: draft.name || t("ai_editor.default_service_name") })
          : t("ai_editor.title_new")
      }
      className="flex max-h-[90vh] w-[min(95vw,780px)] flex-col overflow-hidden"
    >
      <div className="hibi-scroll -mx-5 min-h-0 flex-1 space-y-5 overflow-y-auto px-5 pb-5">
        {/* Capability Selector */}
        <section className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
            {t("ai_editor.capability_section")}
          </div>
          <div
            role="tablist"
            aria-label={t("ai_editor.capability_aria")}
            className="grid grid-cols-2 gap-1.5 sm:grid-cols-5"
          >
            {AI_CAPABILITIES.map((cap) => {
              const Icon = CAPABILITY_ICON_MAP[cap.id];
              const active = draft.capability === cap.id;
              return (
                <button
                  key={cap.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleCapabilityChange(cap.id)}
                  className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] border px-2.5 py-2 text-xs font-medium transition-colors ${
                    active
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {t(`services_mgr.cap_${cap.id}_short`, undefined, cap.shortLabel)}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="text-[11.5px] leading-relaxed text-[var(--hibi-text-muted)]">
            <span className="font-semibold text-[var(--hibi-text)]">
              {isExclusiveCapability(draft.capability)
                ? t("ai_editor.mode_exclusive")
                : t("ai_editor.mode_multi")}
            </span>{" "}
            {t(`services_mgr.cap_${draft.capability}_hint`, undefined, capabilityMeta.exclusivityHint)}
          </p>
        </section>

        {/* Quick Presets (shown when creating new service) */}
        {!isEditing && presetsForCapability.length > 0 ? (
          <section className="space-y-2 border-t border-[var(--hibi-border)] pt-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
                {t("ai_editor.presets_heading", { count: presetsForCapability.length })}
              </span>
              <span className="text-[11px] text-[var(--hibi-text-muted)]">
                {t("ai_editor.presets_hint")}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {presetsForCapability.map((preset) => {
                const selected = selectedPresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className={`flex cursor-pointer flex-col items-start rounded-[var(--hibi-radius-ctrl)] border px-3 py-2 text-left transition-colors ${
                      selected
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-surface)] hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)]"
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                        {preset.label}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-[var(--hibi-text-muted)]">
                        {preset.requiresKey ? "BYOK" : t("ai_editor.badge_local")}
                      </span>
                    </div>
                    <span className="mt-0.5 line-clamp-1 text-[11px] text-[var(--hibi-text-muted)]">
                      {preset.description}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* Core Identity & API Format */}
        <section className="space-y-3.5 border-t border-[var(--hibi-border)] pt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("ai_editor.field_name")} htmlFor="ai-svc-name" error={errors.name} required>
              <input
                id="ai-svc-name"
                type="text"
                value={draft.name}
                onChange={(e) => {
                  updateDraft({ name: e.target.value });
                  if (errors.name) setErrors((p) => ({ ...p, name: "" }));
                }}
                placeholder={t("ai_editor.field_name_placeholder")}
                className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
              />
            </Field>

            <Field label={t("ai_editor.field_provider")} htmlFor="ai-svc-provider">
              <input
                id="ai-svc-provider"
                type="text"
                value={draft.provider}
                onChange={(e) => updateDraft({ provider: e.target.value })}
                placeholder={t("ui_services.openai_anthropic_google_ollama")}
                className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("ai_editor.field_format")} htmlFor="ai-svc-format" hint={formatMeta?.hint}>
              <Select
                aria-label={t("ai_editor.field_format")}
                value={draft.apiFormat}
                onValueChange={(v) => handleFormatChange(v as AiApiFormat)}
                options={formatOptions.map((f) => ({ value: f.id, label: f.label }))}
                className="h-9 w-full text-xs"
              />
            </Field>

            <Field label={t("ai_editor.field_auth")} htmlFor="ai-svc-auth">
              <Select
                aria-label={t("ai_editor.field_auth_aria")}
                value={draft.authMode}
                onValueChange={(v) => {
                  const nextAuth = v as AiAuthMode;
                  updateDraft({ authMode: nextAuth });
                  if (errors.apiKey) setErrors((p) => ({ ...p, apiKey: "" }));
                }}
                options={authModeOptions}
                className="h-9 w-full text-xs"
              />
            </Field>
          </div>

          {draft.authMode === "header-custom" ? (
            <Field
              label={t("ai_editor.field_auth_header")}
              htmlFor="ai-svc-auth-header"
              error={errors.authHeaderName}
              required
            >
              <input
                id="ai-svc-auth-header"
                type="text"
                value={draft.authHeaderName ?? ""}
                onChange={(e) => updateDraft({ authHeaderName: e.target.value })}
                placeholder={t("ai_editor.field_auth_header_placeholder")}
                className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </Field>
          ) : null}

          <Field label={t("ai_editor.field_base_url")} htmlFor="ai-svc-url" error={errors.baseUrl} required>
            <input
              id="ai-svc-url"
              type="url"
              value={draft.baseUrl}
              onChange={(e) => {
                updateDraft({ baseUrl: e.target.value });
                if (errors.baseUrl) setErrors((p) => ({ ...p, baseUrl: "" }));
              }}
              placeholder={formatMeta?.defaultBaseUrl || "https://api.example.com/v1"}
              spellCheck={false}
              className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
            />
          </Field>

          {draft.authMode !== "none" ? (
            <Field
              label={t("ai_editor.field_api_key")}
              htmlFor="ai-svc-key"
              error={errors.apiKey}
              required={formatMeta?.requiresKeyByDefault}
              hint={t("ai_editor.field_api_key_hint")}
            >
              <div className="relative flex items-center">
                <KeyRound className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
                <input
                  id="ai-svc-key"
                  type={showKey ? "text" : "password"}
                  value={draft.apiKey}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => {
                    updateDraft({ apiKey: e.target.value });
                    if (errors.apiKey) setErrors((p) => ({ ...p, apiKey: "" }));
                  }}
                  placeholder={t("ai_editor.field_api_key_placeholder")}
                  className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] pl-9 pr-10 font-mono text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  aria-label={showKey ? t("ai_editor.hide_key_aria") : t("ai_editor.show_key_aria")}
                  className="absolute right-2 cursor-pointer rounded p-1 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </Field>
          ) : null}

          {/* Model + Live Model Fetch */}
          {(formatMeta?.requiresModel || formatMeta?.supportsModelFetch || draft.apiFormat === "custom-http") ? (
            <Field
              label={t("ai_editor.field_model")}
              htmlFor="ai-svc-model"
              error={errors.model}
              required={formatMeta?.requiresModel}
            >
              <div className="flex items-center gap-2">
                <input
                  id="ai-svc-model"
                  type="text"
                  value={draft.model}
                  spellCheck={false}
                  onChange={(e) => {
                    updateDraft({ model: e.target.value });
                    if (errors.model) setErrors((p) => ({ ...p, model: "" }));
                  }}
                  placeholder={t("ai_editor.field_model_placeholder")}
                  className="h-9 min-w-0 flex-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
                />
                {formatMeta?.supportsModelFetch ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={fetchingModels}
                    onClick={() => void handleFetchModels()}
                    className="h-9 shrink-0"
                  >
                    {fetchingModels ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>{t("ai_editor.fetch_models_btn")}</span>
                  </Button>
                ) : null}
              </div>

              {modelsError ? (
                <p className="mt-1 text-[11px] text-[var(--hibi-danger)]">{modelsError}</p>
              ) : null}

              {fetchedModels.length > 0 ? (
                <div className="mt-2 space-y-1">
                  <div className="text-[10.5px] text-[var(--hibi-text-muted)] tabular-nums">
                    {t("ai_editor.models_available_hint", { count: fetchedModels.length })}
                  </div>
                  <div className="hibi-scroll flex max-h-28 flex-wrap gap-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-2">
                    {fetchedModels.slice(0, 60).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => updateDraft({ model: m })}
                        className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
                          draft.model === m
                            ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                            : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </Field>
          ) : null}

          {/* Capability-specific fields: TTS */}
          {draft.capability === "tts" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label={t("ai_editor.field_voice")} htmlFor="ai-svc-voice">
                <input
                  id="ai-svc-voice"
                  type="text"
                  value={draft.voice ?? ""}
                  onChange={(e) => updateDraft({ voice: e.target.value })}
                  placeholder="alloy, Kore, pt-BR-FranciscaNeural..."
                  className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                />
              </Field>
              <Field
                label={t("ai_editor.field_speed")}
                htmlFor="ai-svc-speed"
                error={errors.speechSpeed}
              >
                <input
                  id="ai-svc-speed"
                  type="number"
                  step="0.05"
                  min="0.25"
                  max="4"
                  value={draft.speechSpeed ?? 1}
                  onChange={(e) => updateDraft({ speechSpeed: Number(e.target.value) || 1 })}
                  className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                />
              </Field>
              <Field label={t("ai_editor.field_audio_format")} htmlFor="ai-svc-audio-fmt">
                <Select
                  aria-label={t("ai_editor.field_audio_format")}
                  value={draft.audioFormat ?? "mp3"}
                  onValueChange={(v) =>
                    updateDraft({ audioFormat: v as NonNullable<AiServiceConfig["audioFormat"]> })
                  }
                  options={AUDIO_FORMAT_OPTIONS}
                  className="h-9 w-full text-xs"
                />
              </Field>
            </div>
          ) : null}

          {/* Capability-specific fields: Web Search */}
          {draft.capability === "web_search" && formatMeta?.supportsSearchOptions ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t("ai_editor.field_search_depth")} htmlFor="ai-svc-depth">
                <Select
                  aria-label={t("ai_editor.field_search_depth")}
                  value={draft.searchDepth ?? "basic"}
                  onValueChange={(v) => updateDraft({ searchDepth: v as "basic" | "advanced" })}
                  options={[
                    { value: "basic", label: t("ai_editor.depth_basic") },
                    { value: "advanced", label: t("ai_editor.depth_advanced") },
                  ]}
                  className="h-9 w-full text-xs"
                />
              </Field>
              <Field label={t("ai_editor.field_max_sources")} htmlFor="ai-svc-max-res">
                <input
                  id="ai-svc-max-res"
                  type="number"
                  min="1"
                  max="20"
                  value={draft.maxResults ?? 5}
                  onChange={(e) =>
                    updateDraft({
                      maxResults: Math.max(1, Math.min(20, Number(e.target.value) || 5)),
                    })
                  }
                  className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                />
              </Field>
            </div>
          ) : null}

          {/* Custom HTTP Configuration */}
          {draft.apiFormat === "custom-http" ? (
            <div className="space-y-3 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--hibi-text)]">
                  {t("ai_editor.custom_http_title")}
                </span>
                <span className="font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                  {t("ai_editor.custom_http_vars", { vars: TEMPLATE_HINTS[draft.capability] })}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label={t("ai_editor.field_http_method")} htmlFor="ai-custom-method">
                  <Select
                    aria-label={t("ai_editor.field_http_method")}
                    value={customHttp.method}
                    onValueChange={(v) =>
                      updateDraft({
                        customHttp: { ...customHttp, method: v as "POST" | "GET" },
                      })
                    }
                    options={[
                      { value: "POST", label: "POST" },
                      { value: "GET", label: "GET" },
                    ]}
                    className="h-9 w-full text-xs"
                  />
                </Field>
                <Field label="Content-Type" htmlFor="ai-custom-ct">
                  <input
                    id="ai-custom-ct"
                    type="text"
                    value={customHttp.contentType}
                    onChange={(e) =>
                      updateDraft({
                        customHttp: { ...customHttp, contentType: e.target.value },
                      })
                    }
                    className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />
                </Field>
                <Field label={t("ai_editor.field_response_type")} htmlFor="ai-custom-resp-type">
                  <Select
                    aria-label={t("ai_editor.field_response_type")}
                    value={customHttp.responseType}
                    onValueChange={(v) =>
                      updateDraft({
                        customHttp: {
                          ...customHttp,
                          responseType: v as CustomHttpResponseType,
                        },
                      })
                    }
                    options={customResponseTypes}
                    className="h-9 w-full text-xs"
                  />
                </Field>
              </div>

              {customHttp.responseType === "json-text" ||
              customHttp.responseType === "json-audio-base64" ? (
                <Field
                  label={t("ai_editor.field_json_path")}
                  htmlFor="ai-custom-resp-path"
                  hint={t("ai_editor.field_json_path_hint")}
                >
                  <input
                    id="ai-custom-resp-path"
                    type="text"
                    value={customHttp.responsePath}
                    onChange={(e) =>
                      updateDraft({
                        customHttp: { ...customHttp, responsePath: e.target.value },
                      })
                    }
                    placeholder="choices.0.message.content"
                    className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />
                </Field>
              ) : null}

              {customHttp.method === "POST" ? (
                <Field
                  label={t("ai_editor.field_body_template")}
                  htmlFor="ai-custom-body"
                  error={errors.bodyTemplate}
                >
                  <textarea
                    id="ai-custom-body"
                    rows={5}
                    value={customHttp.bodyTemplate}
                    spellCheck={false}
                    onChange={(e) => {
                      updateDraft({
                        customHttp: { ...customHttp, bodyTemplate: e.target.value },
                      });
                      if (errors.bodyTemplate) setErrors((p) => ({ ...p, bodyTemplate: "" }));
                    }}
                    className="hibi-scroll w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />
                </Field>
              ) : null}
            </div>
          ) : null}

          {/* Activation Switch */}
          <div className="flex items-center justify-between gap-4 border-t border-[var(--hibi-border)] pt-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--hibi-text)]">
                {isExclusiveCapability(draft.capability)
                  ? t("ai_editor.enable_exclusive_title", {
                      label: t(
                        `services_mgr.cap_${draft.capability}_short`,
                        undefined,
                        capabilityMeta.shortLabel
                      ),
                    })
                  : t("ai_editor.enable_multi_title")}
              </div>
              <p className="text-[11px] text-[var(--hibi-text-muted)]">
                {isExclusiveCapability(draft.capability)
                  ? t("ai_editor.enable_exclusive_desc")
                  : t("ai_editor.enable_multi_desc")}
              </p>
            </div>
            <Switch
              checked={draft.enabled}
              onCheckedChange={(v) => updateDraft({ enabled: v })}
              aria-label={t("ai_editor.enable_service_aria")}
            />
          </div>
        </section>

        {/* Collapsible Advanced Section */}
        <section className="border-t border-[var(--hibi-border)] pt-3">
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            aria-expanded={advancedOpen}
            className="flex w-full cursor-pointer items-center justify-between py-1 text-left text-xs font-semibold text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
          >
            <span className="flex items-center gap-1.5">
              {advancedOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              <span>{t("ai_editor.advanced_toggle")}</span>
            </span>
            {draft.customHeaders.length > 0 ? (
              <span className="font-mono text-[10.5px] tabular-nums text-[var(--hibi-accent-text)]">
                {t("ai_editor.headers_count", { count: draft.customHeaders.length })}
              </span>
            ) : null}
          </button>

          {advancedOpen ? (
            <div className="mt-3 space-y-3.5">
              {formatMeta?.supportsSystemPrompt || draft.apiFormat === "custom-http" ? (
                <Field
                  label={t("ai_editor.field_system_prompt")}
                  htmlFor="ai-svc-prompt"
                  hint={t("ai_editor.field_system_prompt_hint")}
                >
                  <textarea
                    id="ai-svc-prompt"
                    rows={3}
                    value={draft.systemPrompt ?? ""}
                    onChange={(e) => updateDraft({ systemPrompt: e.target.value })}
                    placeholder={t("ai_editor.field_system_prompt_placeholder")}
                    className="hibi-scroll w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
                  />
                </Field>
              ) : null}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label={t("ai_editor.field_temperature")} htmlFor="ai-svc-temp" error={errors.temperature}>
                  <input
                    id="ai-svc-temp"
                    type="number"
                    step="0.1"
                    min="0"
                    max="2"
                    value={draft.temperature ?? 0.2}
                    onChange={(e) => updateDraft({ temperature: Number(e.target.value) })}
                    className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />
                </Field>
                <Field label={t("ui_services.max_tokens")} htmlFor="ai-svc-max-tokens">
                  <input
                    id="ai-svc-max-tokens"
                    type="number"
                    min="64"
                    max="32768"
                    value={draft.maxTokens ?? 2048}
                    onChange={(e) => updateDraft({ maxTokens: Number(e.target.value) || 2048 })}
                    className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />
                </Field>
                <Field label={t("ui_services.timeout_ms")} htmlFor="ai-svc-timeout">
                  <input
                    id="ai-svc-timeout"
                    type="number"
                    min="3000"
                    max="180000"
                    step="1000"
                    value={draft.timeoutMs ?? 30000}
                    onChange={(e) => updateDraft({ timeoutMs: Number(e.target.value) || 30000 })}
                    className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />
                </Field>
                <Field label={t("ui_services.api_version")} htmlFor="ai-svc-version">
                  <input
                    id="ai-svc-version"
                    type="text"
                    value={draft.apiVersion ?? ""}
                    onChange={(e) => updateDraft({ apiVersion: e.target.value })}
                    placeholder="2024-10-21"
                    className="h-9 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />
                </Field>
              </div>

              {/* Custom HTTP Headers */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-[var(--hibi-text)]">
                    {t("ai_editor.headers_heading")}
                  </span>
                  <Button type="button" size="sm" variant="ghost" onClick={addCustomHeader}>
                    <Plus className="h-3.5 w-3.5" />
                    <span>{t("ai_editor.add_header_btn")}</span>
                  </Button>
                </div>
                {draft.customHeaders.length === 0 ? (
                  <p className="text-[11px] text-[var(--hibi-text-muted)]">
                    {t("ai_editor.headers_empty_hint")}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {draft.customHeaders.map((hdr, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={hdr.key}
                          onChange={(e) => updateCustomHeader(idx, "key", e.target.value)}
                          placeholder={t("ai_editor.header_key_placeholder")}
                          aria-label={t("ai_editor.header_key_aria", { index: idx + 1 })}
                          className="h-8 min-w-0 flex-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                        />
                        <input
                          type="text"
                          value={hdr.value}
                          onChange={(e) => updateCustomHeader(idx, "value", e.target.value)}
                          placeholder={t("ai_editor.header_val_placeholder")}
                          aria-label={t("ai_editor.header_val_aria", { index: idx + 1 })}
                          className="h-8 min-w-0 flex-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          onClick={() => removeCustomHeader(idx)}
                          aria-label={t("ai_editor.header_remove_aria", { index: idx + 1 })}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </section>
      </div>

      {/* Live Connection Test Diagnostic + Sticky Action Footer */}
      <div className="-mx-5 -mb-5 shrink-0 border-t border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-5 py-3.5">
        {testResult ? (
          <div
            role={testResult.ok ? "status" : "alert"}
            className={`mb-3 flex items-start gap-2.5 rounded-[var(--hibi-radius-ctrl)] border px-3 py-2 text-xs ${
              testResult.ok
                ? "border-emerald-500/35 bg-emerald-500/10 text-[var(--hibi-text)]"
                : "border-rose-500/35 bg-rose-500/10 text-[var(--hibi-text)]"
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hibi-success)]" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hibi-danger)]" />
            )}
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-medium">
                <span>{testResult.message}</span>
                <span className="font-mono text-[10.5px] tabular-nums text-[var(--hibi-text-muted)]">
                  {testResult.statusCode ? t("ui_services.http", { statusCode: testResult.statusCode }) : ""}
                  {testResult.latencyMs} ms
                </span>
              </div>
              {testResult.detail ? (
                <p className="truncate font-mono text-[11px] text-[var(--hibi-text-muted)]">
                  {testResult.detail}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
            <span>{t("ai_editor.local_byok_note")}</span>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={testing || saving}
              onClick={() => void handleTestConnection()}
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wifi className="h-3.5 w-3.5" />
              )}
              <span>{t("ai_editor.test_connection_btn")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>
                {isEditing ? t("ai_editor.save_changes_btn") : t("ai_editor.save_service_btn")}
              </span>
            </Button>
          </div>
        </div>
      </div>
    </ModalDialog>
  );
}

function Field({
  label,
  htmlFor,
  error,
  hint,
  required,
  children,
}: {
  label: string;
  htmlFor: string;
  error?: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label
        htmlFor={htmlFor}
        className="block text-[11.5px] font-medium text-[var(--hibi-text)]"
      >
        {label}
        {required ? <span className="ml-0.5 text-[var(--hibi-danger)]">*</span> : null}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-[11px] font-medium text-[var(--hibi-danger)]">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[11px] leading-snug text-[var(--hibi-text-muted)]">{hint}</p>
      ) : null}
    </div>
  );
}
