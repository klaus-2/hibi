import { useEffect, useState, type FormEvent } from "react";
import {
  Crosshair,
  Eye,
  EyeOff,
  Layers,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { useI18n } from "@/lib/i18n/useI18n";
import {
  MAX_ROIS_PER_PROFILE,
  ROI_ROLE_DEFAULT_PRIORITY,
  getDefaultColorForRoiRole,
  type AppWindowTarget,
  type ContinuousOcrAppProfile,
  type ContinuousOcrRoi,
  type MultiRoiTemplateId,
  type OcrRoiRole,
} from "@/lib/ocr/continuousOcrEngine";
import { normalizeExecutableName } from "@/lib/popup/blocklistEngine";

const ROI_ROLES: ReadonlyArray<OcrRoiRole> = [
  "speaker",
  "dialogue",
  "objective",
  "hud",
  "custom",
];

const QUICK_SIMULATE_WINDOWS: ReadonlyArray<{
  label: string;
  target: AppWindowTarget;
}> = [
  {
    label: "GenshinImpact.exe",
    target: {
      executable: "GenshinImpact.exe",
      className: "UnityWndClass",
      windowTitle: "Genshin Impact",
    },
  },
  {
    label: "Persona5R.exe",
    target: {
      executable: "Persona5R.exe",
      className: "P5RWindow",
      windowTitle: "Persona 5 Royal",
    },
  },
];

export interface ContinuousOcrProfilesPanelProps {
  rois: ReadonlyArray<ContinuousOcrRoi>;
  selectedRoiId: string | null;
  profiles: ReadonlyArray<ContinuousOcrAppProfile>;
  activeProfileId: string | null;
  autoSwitchProfiles: boolean;
  detectedWindow: AppWindowTarget;
  simulatedWindow: AppWindowTarget | null;
  onClose: () => void;
  onSelectRoi: (roiId: string) => void;
  onAddRoi: () => void;
  onApplyTemplate: (templateId: MultiRoiTemplateId) => void;
  onUpdateRoi: (roiId: string, patch: Partial<ContinuousOcrRoi>) => void;
  onDeleteRoi: (roiId: string) => void;
  onToggleAutoSwitch: (enabled: boolean) => void;
  onDetectActiveWindow: () => Promise<AppWindowTarget | null>;
  onSimulateWindow: (target: AppWindowTarget | null) => void;
  onSaveProfile: (draft: {
    id?: string;
    name: string;
    executable: string;
    className: string;
    windowTitlePattern?: string;
    autoSwitch: boolean;
  }) => boolean;
  onApplyProfile: (profile: ContinuousOcrAppProfile) => void;
  onDeleteProfile: (profileId: string) => void;
}

export function ContinuousOcrProfilesPanel({
  rois,
  selectedRoiId,
  profiles,
  activeProfileId,
  autoSwitchProfiles,
  detectedWindow,
  simulatedWindow,
  onClose,
  onSelectRoi,
  onAddRoi,
  onApplyTemplate,
  onUpdateRoi,
  onDeleteRoi,
  onToggleAutoSwitch,
  onDetectActiveWindow,
  onSimulateWindow,
  onSaveProfile,
  onApplyProfile,
  onDeleteProfile,
}: ContinuousOcrProfilesPanelProps) {
  const { t } = useI18n();

  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [executable, setExecutable] = useState("");
  const [className, setClassName] = useState("");
  const [windowTitlePattern, setWindowTitlePattern] = useState("");
  const [profileAutoSwitch, setProfileAutoSwitch] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);

  const [simExe, setSimExe] = useState(simulatedWindow?.executable ?? "");
  const [simCls, setSimCls] = useState(simulatedWindow?.className ?? "");
  const [simTitle, setSimTitle] = useState(simulatedWindow?.windowTitle ?? "");

  useEffect(() => {
    setSimExe(simulatedWindow?.executable ?? "");
    setSimCls(simulatedWindow?.className ?? "");
    setSimTitle(simulatedWindow?.windowTitle ?? "");
  }, [simulatedWindow]);

  const effectiveWindow: AppWindowTarget = simulatedWindow ?? detectedWindow;
  const hasEffectiveWindow = Boolean(
    effectiveWindow.executable.trim() ||
      effectiveWindow.className.trim() ||
      (effectiveWindow.windowTitle ?? "").trim()
  );

  const getRoleLabel = (role: OcrRoiRole): string => {
    switch (role) {
      case "speaker":
        return t("continuous_ocr.roi_role_speaker");
      case "dialogue":
        return t("continuous_ocr.roi_role_dialogue");
      case "objective":
        return t("continuous_ocr.roi_role_objective");
      case "hud":
        return t("continuous_ocr.roi_role_hud");
      default:
        return t("continuous_ocr.roi_role_custom");
    }
  };

  const handleCaptureWindowClick = async () => {
    setDetecting(true);
    try {
      const info = await onDetectActiveWindow();
      if (info) {
        if (info.executable) setExecutable(info.executable);
        if (info.className) setClassName(info.className);
        if (info.windowTitle && !windowTitlePattern) {
          setWindowTitlePattern(info.windowTitle);
        }
        if (!name.trim()) {
          setName(info.windowTitle || info.executable || info.className || "");
        }
      }
    } finally {
      setDetecting(false);
    }
  };

  const handleEditProfile = (profile: ContinuousOcrAppProfile) => {
    setEditingProfileId(profile.id);
    setName(profile.name);
    setExecutable(profile.executable);
    setClassName(profile.className);
    setWindowTitlePattern(profile.windowTitlePattern ?? "");
    setProfileAutoSwitch(profile.autoSwitch);
    setFormError(null);
    onApplyProfile(profile);
  };

  const handleSubmitProfile = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleanExe = normalizeExecutableName(executable);
    const cleanCls = className.trim();
    const cleanTitle = windowTitlePattern.trim();
    const cleanName = name.trim() || cleanExe || cleanCls || cleanTitle;

    if (rois.length === 0 || (!cleanExe && !cleanCls && !cleanTitle)) {
      setFormError(t("continuous_ocr.profile_validation_error"));
      return;
    }

    const ok = onSaveProfile({
      id: editingProfileId ?? undefined,
      name: cleanName,
      executable: cleanExe,
      className: cleanCls,
      windowTitlePattern: cleanTitle || undefined,
      autoSwitch: profileAutoSwitch,
    });

    if (ok) {
      setFormError(null);
      setEditingProfileId(null);
      setName("");
      setExecutable("");
      setClassName("");
      setWindowTitlePattern("");
      setProfileAutoSwitch(true);
    }
  };

  const handleApplySimulatedWindow = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const next: AppWindowTarget = {
      executable: normalizeExecutableName(simExe),
      className: simCls.trim(),
      windowTitle: simTitle.trim(),
    };
    if (!next.executable && !next.className && !next.windowTitle) {
      onSimulateWindow(null);
      return;
    }
    onSimulateWindow(next);
  };

  return (
    <div
      data-testid="continuous-profiles-panel"
      onMouseDown={(e) => e.stopPropagation()}
      className="hibi-glass-elevated absolute bottom-4 end-4 top-16 z-40 flex w-[392px] max-w-[calc(100vw-24px)] flex-col overflow-hidden text-xs shadow-2xl"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--hibi-border)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Layers className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
          <span className="truncate font-semibold text-[var(--hibi-text)]">
            {t("continuous_ocr.profiles_panel_title")}
          </span>
        </div>
        <button
          type="button"
          data-testid="continuous-profiles-close-btn"
          aria-label={t("common.close")}
          onClick={onClose}
          className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-white/10 hover:text-[var(--hibi-text)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
        {/* 1. Active Window & Auto-Switch */}
        <section className="space-y-2 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[var(--hibi-text)]">
              {t("continuous_ocr.active_window_label")}
            </span>
            <button
              type="button"
              data-testid="continuous-detect-window-btn"
              disabled={detecting}
              onClick={() => void handleCaptureWindowClick()}
              className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] font-medium text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-accent-soft)] disabled:opacity-50"
            >
              <Crosshair className="h-3 w-3 text-[var(--hibi-accent-text)]" />
              <span>{t("continuous_ocr.capture_active_window_btn")}</span>
            </button>
          </div>

          <div
            data-testid="continuous-active-window-readout"
            className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--hibi-text-muted)]"
          >
            {hasEffectiveWindow ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[var(--hibi-text)]">
                {effectiveWindow.executable ? (
                  <span className="font-semibold text-[var(--hibi-accent-text)]">
                    {effectiveWindow.executable}
                  </span>
                ) : null}
                {effectiveWindow.className ? (
                  <span className="text-[var(--hibi-text-muted)]">
                    {effectiveWindow.className}
                  </span>
                ) : null}
                {effectiveWindow.windowTitle ? (
                  <span className="truncate text-[var(--hibi-text-muted)]">
                    {effectiveWindow.windowTitle}
                  </span>
                ) : null}
              </div>
            ) : (
              <span>{t("continuous_ocr.active_window_none")}</span>
            )}
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-2 pt-0.5">
            <span className="text-[11px] text-[var(--hibi-text)]">
              {t("continuous_ocr.auto_switch_label")}
            </span>
            <input
              type="checkbox"
              data-testid="continuous-auto-switch-toggle"
              checked={autoSwitchProfiles}
              onChange={(e) => onToggleAutoSwitch(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
            />
          </label>

          {/* Compact Active Window Switch Tester */}
          <form
            onSubmit={handleApplySimulatedWindow}
            className="mt-1.5 space-y-1.5 border-t border-[var(--hibi-border)] pt-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--hibi-text-muted)]">
                {t("continuous_ocr.window_tester_title")}
              </span>
              {simulatedWindow ? (
                <button
                  type="button"
                  data-testid="continuous-sim-window-clear"
                  onClick={() => onSimulateWindow(null)}
                  className="cursor-pointer text-[10px] text-[var(--hibi-accent-text)] hover:underline"
                >
                  {t("continuous_ocr.window_tester_reset_btn")}
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-1">
              {QUICK_SIMULATE_WINDOWS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  data-testid={`continuous-sim-chip-${preset.label}`}
                  onClick={() => {
                    setSimExe(preset.target.executable);
                    setSimCls(preset.target.className);
                    setSimTitle(preset.target.windowTitle ?? "");
                    onSimulateWindow(preset.target);
                  }}
                  className="cursor-pointer rounded border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent-border)] hover:text-[var(--hibi-text)]"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                data-testid="continuous-test-window-exe"
                aria-label={t("continuous_ocr.profile_exe_label")}
                value={simExe}
                onChange={(e) => setSimExe(e.target.value)}
                placeholder={t("continuous_ocr.profile_exe_placeholder")}
                className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
              />
              <input
                type="text"
                data-testid="continuous-test-window-cls"
                aria-label={t("continuous_ocr.profile_class_label")}
                value={simCls}
                onChange={(e) => setSimCls(e.target.value)}
                placeholder={t("continuous_ocr.profile_class_placeholder")}
                className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                data-testid="continuous-test-window-title"
                aria-label={t("continuous_ocr.profile_title_label")}
                value={simTitle}
                onChange={(e) => setSimTitle(e.target.value)}
                placeholder={t("continuous_ocr.profile_title_placeholder")}
                className="h-7 min-w-0 flex-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
              />
              <button
                type="submit"
                data-testid="continuous-sim-window-apply"
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] px-2.5 text-[11px] font-medium text-[var(--hibi-accent-text)] hover:brightness-110"
              >
                <Wand2 className="h-3 w-3" />
                <span>{t("continuous_ocr.window_tester_apply_btn")}</span>
              </button>
            </div>
          </form>
        </section>

        {/* 2. Multi-ROI Editor */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[var(--hibi-text)]">
              {t("continuous_ocr.regions_section_title", {
                count: String(rois.length),
                max: String(MAX_ROIS_PER_PROFILE),
              })}
            </span>
            <button
              type="button"
              data-testid="continuous-add-roi-btn"
              disabled={rois.length >= MAX_ROIS_PER_PROFILE}
              onClick={onAddRoi}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] font-medium text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-accent-soft)] disabled:opacity-40"
            >
              <Plus className="h-3 w-3" />
              <span>{t("continuous_ocr.add_region_btn")}</span>
            </button>
          </div>

          {/* 1-Click Multi-ROI Templates */}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              data-testid="continuous-template-rpg-btn"
              onClick={() => onApplyTemplate("rpg-dialogue")}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] px-2 text-[11px] font-medium text-[var(--hibi-accent-text)] transition-colors hover:brightness-110"
            >
              <Sparkles className="h-3 w-3" />
              <span>{t("continuous_ocr.template_rpg_btn")}</span>
            </button>
            <button
              type="button"
              data-testid="continuous-template-sub-obj-btn"
              onClick={() => onApplyTemplate("subtitles-objective")}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] font-medium text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-accent-soft)]"
            >
              <Layers className="h-3 w-3" />
              <span>{t("continuous_ocr.template_sub_obj_btn")}</span>
            </button>
          </div>

          <div className="space-y-1.5">
            {rois.map((roi, idx) => {
              const isSelected = roi.id === selectedRoiId;
              return (
                <div
                  key={roi.id}
                  data-testid={`continuous-roi-row-${idx}`}
                  onClick={() => onSelectRoi(roi.id)}
                  className={`flex items-center gap-1.5 rounded-lg border p-1.5 transition-colors ${
                    isSelected
                      ? "border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)]/50"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: roi.colorHex }}
                  />

                  <input
                    type="text"
                    aria-label={t("continuous_ocr.roi_label_placeholder")}
                    value={roi.label}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onUpdateRoi(roi.id, { label: e.target.value })}
                    placeholder={t("continuous_ocr.roi_label_placeholder")}
                    className="h-6 min-w-0 flex-1 rounded border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-1.5 text-[11px] text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                  />

                  <select
                    aria-label={getRoleLabel(roi.role)}
                    value={roi.role}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => {
                      const nextRole = e.target.value as OcrRoiRole;
                      onUpdateRoi(roi.id, {
                        role: nextRole,
                        colorHex: getDefaultColorForRoiRole(nextRole, idx),
                        priority: ROI_ROLE_DEFAULT_PRIORITY[nextRole],
                      });
                    }}
                    className="h-6 w-[108px] shrink-0 rounded border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-1 text-[10px] text-[var(--hibi-text)] outline-none"
                  >
                    {ROI_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {getRoleLabel(r)}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    aria-label={t("continuous_ocr.roi_toggle_enabled")}
                    title={t("continuous_ocr.roi_toggle_enabled")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateRoi(roi.id, { enabled: !roi.enabled });
                    }}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-white/10 hover:text-[var(--hibi-text)]"
                  >
                    {roi.enabled ? (
                      <Eye className="h-3.5 w-3.5" />
                    ) : (
                      <EyeOff className="h-3.5 w-3.5 opacity-50" />
                    )}
                  </button>

                  <button
                    type="button"
                    aria-label={t("continuous_ocr.roi_delete_btn")}
                    title={t("continuous_ocr.roi_delete_btn")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteRoi(roi.id);
                    }}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-rose-500/20 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* 3. Save / Update App Profile Form */}
        <form
          onSubmit={handleSubmitProfile}
          className="space-y-2 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-2.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--hibi-text)]">
              {t("continuous_ocr.profile_form_title")}
            </span>
            {editingProfileId ? (
              <button
                type="button"
                onClick={() => {
                  setEditingProfileId(null);
                  setName("");
                  setExecutable("");
                  setClassName("");
                  setWindowTitlePattern("");
                  setFormError(null);
                }}
                className="cursor-pointer text-[10px] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              >
                {t("common.cancel")}
              </button>
            ) : null}
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-[var(--hibi-text-muted)]">
              {t("continuous_ocr.profile_name_label")}
            </span>
            <input
              type="text"
              data-testid="continuous-profile-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("continuous_ocr.profile_name_placeholder")}
              className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
            />
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-[var(--hibi-text-muted)]">
                {t("continuous_ocr.profile_exe_label")}
              </span>
              <input
                type="text"
                data-testid="continuous-profile-exe-input"
                value={executable}
                onChange={(e) => setExecutable(e.target.value)}
                placeholder={t("continuous_ocr.profile_exe_placeholder")}
                className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-[var(--hibi-text-muted)]">
                {t("continuous_ocr.profile_class_label")}
              </span>
              <input
                type="text"
                data-testid="continuous-profile-class-input"
                value={className}
                onChange={(e) => setClassName(e.target.value)}
                placeholder={t("continuous_ocr.profile_class_placeholder")}
                className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-[var(--hibi-text-muted)]">
              {t("continuous_ocr.profile_title_label")}
            </span>
            <input
              type="text"
              data-testid="continuous-profile-title-input"
              value={windowTitlePattern}
              onChange={(e) => setWindowTitlePattern(e.target.value)}
              placeholder={t("continuous_ocr.profile_title_placeholder")}
              className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
            />
          </label>

          {formError ? (
            <p role="alert" className="text-[11px] text-rose-300">
              {formError}
            </p>
          ) : null}

          <button
            type="submit"
            data-testid="continuous-profile-save-btn"
            className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[var(--hibi-accent)] px-3 text-xs font-semibold text-[var(--hibi-accent-fg)] transition-all hover:brightness-110"
          >
            <Save className="h-3.5 w-3.5" />
            <span>
              {editingProfileId
                ? t("continuous_ocr.profile_update_btn")
                : t("continuous_ocr.profile_save_btn")}
            </span>
          </button>
        </form>

        {/* 4. Saved App Profiles List */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--hibi-text)]">
              {t("continuous_ocr.saved_profiles_badge", {
                count: String(profiles.length),
              })}
            </span>
          </div>

          {profiles.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[var(--hibi-border)] px-3 py-4 text-center text-[11px] text-[var(--hibi-text-muted)]">
              {t("continuous_ocr.saved_profiles_empty")}
            </p>
          ) : (
            <div className="space-y-2">
              {profiles.map((profile) => {
                const isActive = profile.id === activeProfileId;
                return (
                  <div
                    key={profile.id}
                    data-testid={`continuous-saved-profile-${profile.id}`}
                    className={`rounded-lg border p-2.5 transition-colors ${
                      isActive
                        ? "border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)]/40"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-semibold text-[var(--hibi-text)]">
                            {profile.name}
                          </span>
                          {isActive ? (
                            <span
                              data-testid="continuous-active-profile-pill"
                              className="rounded bg-[var(--hibi-accent)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--hibi-accent-fg)]"
                            >
                              {t("continuous_ocr.active_profile_label")}
                            </span>
                          ) : null}
                          {profile.autoSwitch ? (
                            <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                              {t("continuous_ocr.profile_auto_badge")}
                            </span>
                          ) : null}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-[var(--hibi-text-muted)]">
                          {profile.executable ? <span>{profile.executable}</span> : null}
                          {profile.className ? <span>{profile.className}</span> : null}
                          {profile.windowTitlePattern ? (
                            <span>“{profile.windowTitlePattern}”</span>
                          ) : null}
                        </div>

                        <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-[var(--hibi-text-muted)]">
                          <div className="flex items-center gap-1">
                            {profile.rois.map((r) => (
                              <span
                                key={r.id}
                                title={r.label}
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: r.colorHex }}
                              />
                            ))}
                          </div>
                          <span>
                            {t("continuous_ocr.profile_regions_count", {
                              count: String(profile.rois.length),
                            })}
                          </span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onApplyProfile(profile)}
                          className="h-6 cursor-pointer rounded border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[10px] font-medium text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
                        >
                          {t("continuous_ocr.profile_apply_btn")}
                        </button>
                        <button
                          type="button"
                          aria-label={t("continuous_ocr.profile_edit_btn")}
                          title={t("continuous_ocr.profile_edit_btn")}
                          onClick={() => handleEditProfile(profile)}
                          className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-white/10 hover:text-[var(--hibi-text)]"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={t("continuous_ocr.profile_delete_btn")}
                          title={t("continuous_ocr.profile_delete_btn")}
                          onClick={() => onDeleteProfile(profile.id)}
                          className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-rose-500/20 hover:text-rose-300"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
