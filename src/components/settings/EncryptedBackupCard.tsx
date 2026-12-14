import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  FileKey2,
  KeyRound,
  LayoutGrid,
  Lock,
  Palette,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  BookMarked,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";
import { useHibiStore } from "@/store/useHibiStore";
import { glossaryStore } from "@/lib/glossary/glossaryStore";
import { translationCache } from "@/lib/cache/translationCache";
import {
  resolveActiveSourceLanguageRouting,
  saveStoredSourceLanguageRouting,
} from "@/lib/routing/sourceLangRouting";
import {
  ALL_HIBI_BACKUP_SECTIONS,
  HIBI_BACKUP_FILE_EXTENSION,
  HIBI_BACKUP_STANDARD_MIN_PASSPHRASE_LENGTH,
  HIBI_BACKUP_VAULT_MIN_PASSPHRASE_LENGTH,
  HibiBackupError,
  type HibiBackupHistoryEntry,
  type HibiBackupInspectResult,
  type HibiBackupPayloadV1,
  type HibiBackupRestoreStrategy,
  type HibiBackupSectionId,
  type HibiBackupSecretsMode,
} from "@/lib/backup/backupTypes";
import {
  decryptEncryptedBackupFile,
  encryptBackupPayload,
  evaluatePassphraseStrength,
  generateStrongPassphrase,
} from "@/lib/backup/backupCrypto";
import {
  applyBackupPayload,
  buildBackupFileName,
  clearBackupHistory,
  collectBackupPayload,
  countCurrentActiveSecrets,
  loadBackupHistory,
  recordBackupHistoryEntry,
  type RestoreBackupSummary,
} from "@/lib/backup/backupSnapshot";
import type { ToastVariant } from "@/store/types";

export interface EncryptedBackupCardProps {
  onToast: (msg: string, detail?: string, variant?: ToastVariant) => void;
  onOptionsRestored?: () => void;
}

type BackupCardTab = "export" | "import";

const SECTION_ICONS: Record<HibiBackupSectionId, typeof Sliders> = {
  settings: Sliders,
  glossaries: BookMarked,
  translationMemory: Database,
  themes: Palette,
  aiProfiles: Sparkles,
  layouts: LayoutGrid,
};

function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerFileDownload(bytes: Uint8Array, fileName: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}

export function EncryptedBackupCard({
  onToast,
  onOptionsRestored,
}: EncryptedBackupCardProps) {
  const { t, locale, formatNumber } = useI18n();

  const formatTimestamp = useCallback(
    (iso: string, dateStyle: "short" | "medium" = "medium"): string => {
      try {
        return new Intl.DateTimeFormat(locale, {
          dateStyle,
          timeStyle: "short",
        }).format(new Date(iso));
      } catch {
        return iso;
      }
    },
    [locale]
  );

  const options = useHibiStore((s) => s.options);
  const boot = useHibiStore((s) => s.boot);
  const hibiTheme = useHibiStore((s) => s.hibiTheme);
  const layoutConfig = useHibiStore((s) => s.layoutConfig);
  const customLayoutProfiles = useHibiStore((s) => s.customLayoutProfiles);
  const activeUiLocale = useHibiStore((s) => s.activeUiLocale);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const updateHibiTheme = useHibiStore((s) => s.updateHibiTheme);
  const restoreLayoutState = useHibiStore((s) => s.restoreLayoutState);
  const setActiveUiLocale = useHibiStore((s) => s.setActiveUiLocale);
  const pendingDroppedBackupFile = useHibiStore((s) => s.pendingDroppedBackupFile);
  const clearPendingDroppedBackupFile = useHibiStore((s) => s.clearPendingDroppedBackupFile);

  const [activeTab, setActiveTab] = useState<BackupCardTab>("export");
  const [selectedExportSections, setSelectedExportSections] = useState<Set<HibiBackupSectionId>>(
    () => new Set(ALL_HIBI_BACKUP_SECTIONS)
  );
  const [secretsMode, setSecretsMode] = useState<HibiBackupSecretsMode>("redacted");
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [exportConfirm, setExportConfirm] = useState("");
  const [showExportPassphrase, setShowExportPassphrase] = useState(false);
  const [generatedPassphraseCopied, setGeneratedPassphraseCopied] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [lastExportMeta, setLastExportMeta] = useState<{
    fileName: string;
    byteSize: number;
    fingerprintHex: string;
    secretsMode: HibiBackupSecretsMode;
  } | null>(null);

  // Import state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importDragActive, setImportDragActive] = useState(false);
  const [importFileName, setImportFileName] = useState<string>("");
  const [importFileBytes, setImportFileBytes] = useState<Uint8Array | null>(null);
  const [importInspection, setImportInspection] = useState<HibiBackupInspectResult | null>(null);
  const [importPassphrase, setImportPassphrase] = useState("");
  const [showImportPassphrase, setShowImportPassphrase] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [decryptedPayload, setDecryptedPayload] = useState<HibiBackupPayloadV1 | null>(null);
  const [selectedRestoreSections, setSelectedRestoreSections] = useState<Set<HibiBackupSectionId>>(
    () => new Set()
  );
  const [restoreStrategy, setRestoreStrategy] = useState<HibiBackupRestoreStrategy>("merge");
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [lastRestoreSummary, setLastRestoreSummary] = useState<RestoreBackupSummary | null>(null);

  const [history, setHistory] = useState<HibiBackupHistoryEntry[]>(() => loadBackupHistory());
  const [liveSnapshotVersion, setLiveSnapshotVersion] = useState(0);

  // Keep live counts synchronized when glossary or translation cache mutates
  useEffect(() => {
    const unsubGlossary = glossaryStore.subscribe(() => setLiveSnapshotVersion((v) => v + 1));
    const unsubCache = translationCache.subscribe(() => setLiveSnapshotVersion((v) => v + 1));
    return () => {
      unsubGlossary();
      unsubCache();
    };
  }, []);

  const liveCounts = useMemo(() => {
    void liveSnapshotVersion;
    const glossaryCount = glossaryStore.getConfig().entries.length;
    const tmStats = translationCache.getStats();
    const aiProfilesCount = options?.AiServices?.services?.length ?? 0;
    const activeSecretsCount = countCurrentActiveSecrets(options);
    const settingsGroupsCount = options ? Object.keys(options).length : 0;
    return {
      settingsGroupsCount,
      glossaryCount,
      tmEntriesCount: tmStats.entriesCount,
      aiProfilesCount,
      activeSecretsCount,
      layoutProfilesCount: customLayoutProfiles.length,
    };
  }, [options, customLayoutProfiles.length, liveSnapshotVersion]);

  const passphraseStrength = useMemo(
    () => evaluatePassphraseStrength(exportPassphrase),
    [exportPassphrase]
  );

  const requiredMinLength =
    secretsMode === "encrypted-vault"
      ? HIBI_BACKUP_VAULT_MIN_PASSPHRASE_LENGTH
      : HIBI_BACKUP_STANDARD_MIN_PASSPHRASE_LENGTH;

  const exportPassphraseValid =
    secretsMode === "encrypted-vault"
      ? passphraseStrength.meetsVaultMin
      : passphraseStrength.meetsStandardMin;
  const exportConfirmMatches =
    exportConfirm.length > 0 && exportPassphrase === exportConfirm;

  const canExport =
    !exportBusy &&
    selectedExportSections.size > 0 &&
    exportPassphraseValid &&
    exportConfirmMatches;

  const getSectionLabel = useCallback(
    (sectionId: HibiBackupSectionId): string => {
      switch (sectionId) {
        case "settings":
          return t("encrypted_backup.sec_settings", undefined, "Settings");
        case "glossaries":
          return t("encrypted_backup.sec_glossaries", undefined, "Glossaries");
        case "translationMemory":
          return t("encrypted_backup.sec_tm", undefined, "Translation Memory");
        case "themes":
          return t("encrypted_backup.sec_themes", undefined, "Themes");
        case "aiProfiles":
          return t("encrypted_backup.sec_ai_profiles", undefined, "AI Profiles");
        case "layouts":
          return t("encrypted_backup.sec_layouts", undefined, "Layouts");
      }
    },
    [t]
  );

  const getSectionCountText = useCallback(
    (sectionId: HibiBackupSectionId): string => {
      switch (sectionId) {
        case "settings":
          return t("encrypted_backup.count_groups", {
            count: formatNumber(liveCounts.settingsGroupsCount),
          });
        case "glossaries":
          return t("encrypted_backup.count_terms", {
            count: formatNumber(liveCounts.glossaryCount),
          });
        case "translationMemory":
          return t("encrypted_backup.count_entries", {
            count: formatNumber(liveCounts.tmEntriesCount),
          });
        case "themes":
          return hibiTheme.surface;
        case "aiProfiles":
          return t("encrypted_backup.count_profiles", {
            count: formatNumber(liveCounts.aiProfilesCount),
          });
        case "layouts":
          return t("encrypted_backup.count_profiles", {
            count: formatNumber(liveCounts.layoutProfilesCount),
          });
      }
    },
    [t, formatNumber, liveCounts, hibiTheme.surface]
  );

  const mapBackupError = useCallback(
    (err: unknown): string => {
      if (err instanceof HibiBackupError) {
        switch (err.code) {
          case "INVALID_FORMAT":
            return t(
              "encrypted_backup.err_invalid_format",
              undefined,
              "This file is not a valid .hibi-backup archive."
            );
          case "UNSUPPORTED_VERSION":
            return t(
              "encrypted_backup.err_unsupported_version",
              undefined,
              "This backup archive was created with an unsupported version."
            );
          case "UNSAFE_KDF_PARAMS":
            return t(
              "encrypted_backup.err_unsafe_kdf",
              undefined,
              "Backup encryption parameters do not meet security requirements."
            );
          case "PAYLOAD_TOO_LARGE":
            return t(
              "encrypted_backup.err_too_large",
              undefined,
              "Backup file exceeds the maximum allowed size."
            );
          case "PASSPHRASE_TOO_SHORT":
            return t("encrypted_backup.err_passphrase_short", {
              min: requiredMinLength,
            });
          case "WRONG_PASSPHRASE_OR_TAMPERED":
            return t(
              "encrypted_backup.err_wrong_passphrase",
              undefined,
              "Incorrect passphrase or the backup file has been modified."
            );
          case "CHECKSUM_MISMATCH":
            return t(
              "encrypted_backup.err_checksum_mismatch",
              undefined,
              "Backup integrity checksum mismatch."
            );
          case "CORRUPT_PAYLOAD":
            return t(
              "encrypted_backup.err_corrupt_payload",
              undefined,
              "The decrypted backup payload is corrupted."
            );
          case "CRYPTO_UNAVAILABLE":
            return t(
              "encrypted_backup.err_crypto_unavailable",
              undefined,
              "Web Crypto API is unavailable in this environment."
            );
        }
      }
      return err instanceof Error ? err.message : String(err);
    },
    [t, requiredMinLength]
  );

  const loadImportFile = useCallback(
    async (file: File) => {
      setImportError(null);
      setDecryptedPayload(null);
      setLastRestoreSummary(null);
      setImportPassphrase("");
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const inspection = await import("@/lib/backup/backupCrypto").then((m) =>
          m.inspectEncryptedBackupFile(bytes)
        );
        setImportFileName(file.name);
        setImportFileBytes(bytes);
        setImportInspection(inspection);
        setSelectedRestoreSections(new Set(inspection.headerMeta.sections));
        setActiveTab("import");
      } catch (err: unknown) {
        setImportFileName(file.name);
        setImportFileBytes(null);
        setImportInspection(null);
        setImportError(mapBackupError(err));
      }
    },
    [mapBackupError]
  );

  // Consume any .hibi-backup file dropped onto the global window
  useEffect(() => {
    if (!pendingDroppedBackupFile) return;
    const file = pendingDroppedBackupFile.file;
    clearPendingDroppedBackupFile();
    void loadImportFile(file);
  }, [pendingDroppedBackupFile, clearPendingDroppedBackupFile, loadImportFile]);

  const toggleExportSection = (sectionId: HibiBackupSectionId) => {
    setSelectedExportSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) {
        next.delete(sectionId);
      } else {
        next.add(sectionId);
      }
      return next;
    });
  };

  const toggleRestoreSection = (sectionId: HibiBackupSectionId) => {
    setSelectedRestoreSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) {
        next.delete(sectionId);
      } else {
        next.add(sectionId);
      }
      return next;
    });
  };

  const handleGeneratePassphrase = () => {
    const generated = generateStrongPassphrase(5, 4);
    setExportPassphrase(generated);
    setExportConfirm(generated);
    setShowExportPassphrase(true);
    setGeneratedPassphraseCopied(false);
  };

  const handleCopyGeneratedPassphrase = async () => {
    if (!exportPassphrase) return;
    try {
      await navigator.clipboard.writeText(exportPassphrase);
      setGeneratedPassphraseCopied(true);
      window.setTimeout(() => setGeneratedPassphraseCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleExportBackup = async () => {
    if (!canExport) return;
    setExportBusy(true);
    try {
      const selectedList = ALL_HIBI_BACKUP_SECTIONS.filter((sec) =>
        selectedExportSections.has(sec)
      );
      const payload = collectBackupPayload(
        {
          options,
          hibiTheme,
          glossaryConfig: glossaryStore.getConfig(),
          translationMemory: translationCache.exportSnapshot(),
          sourceLanguageRouting: resolveActiveSourceLanguageRouting(
            options?.SourceLanguageRoutes
          ),
          uiLocale: activeUiLocale,
          layouts: {
            activeConfig: layoutConfig,
            customProfiles: customLayoutProfiles,
          },
          appVersion: boot?.options?.Update?.LastSeenVersion || "1.0.0",
        },
        {
          sections: selectedList,
          secretsMode,
        }
      );

      const encrypted = await encryptBackupPayload(payload, exportPassphrase);
      const fileName = buildBackupFileName();
      triggerFileDownload(encrypted.bytes, fileName);

      const updatedHistory = recordBackupHistoryEntry({
        direction: "export",
        fileName,
        timestamp: payload.exportedAt,
        sections: selectedList,
        secretsMode,
        byteSize: encrypted.bytes.byteLength,
        fingerprintHex: encrypted.fingerprintHex,
      });
      setHistory(updatedHistory);
      setLastExportMeta({
        fileName,
        byteSize: encrypted.bytes.byteLength,
        fingerprintHex: encrypted.fingerprintHex,
        secretsMode,
      });
      // Immediately wipe passphrase strings from React state after export
      setExportPassphrase("");
      setExportConfirm("");
      setShowExportPassphrase(false);

      onToast(
        t("encrypted_backup.toast_export_success", undefined, "Encrypted backup exported"),
        `${fileName} (${formatCompactBytes(encrypted.bytes.byteLength)})`,
        "success"
      );
    } catch (err: unknown) {
      onToast(
        t("encrypted_backup.toast_export_error", undefined, "Failed to export backup"),
        mapBackupError(err),
        "error"
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleImportFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      void loadImportFile(file);
    }
  };

  const handleImportDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setImportDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void loadImportFile(file);
    }
  };

  const handleUnlockBackup = async () => {
    if (!importFileBytes || !importPassphrase) return;
    setImportBusy(true);
    setImportError(null);
    try {
      const { payload } = await decryptEncryptedBackupFile(importFileBytes, importPassphrase);
      setDecryptedPayload(payload);
      const presentSections = ALL_HIBI_BACKUP_SECTIONS.filter(
        (sec) => payload.sections[sec] !== undefined
      );
      setSelectedRestoreSections(new Set(presentSections));
      setImportPassphrase("");
      setShowImportPassphrase(false);
    } catch (err: unknown) {
      setDecryptedPayload(null);
      setImportError(mapBackupError(err));
    } finally {
      setImportBusy(false);
    }
  };

  const handleRestoreSelected = async () => {
    if (!decryptedPayload || selectedRestoreSections.size === 0 || !importInspection) return;
    setRestoreBusy(true);
    setImportError(null);
    try {
      const sectionsToRestore = ALL_HIBI_BACKUP_SECTIONS.filter((sec) =>
        selectedRestoreSections.has(sec)
      );
      const summary = await applyBackupPayload(
        decryptedPayload,
        {
          currentOptions: options,
          saveOptions,
          applyTheme: async (themeCfg) => {
            updateHibiTheme(themeCfg);
          },
          restoreGlossary: (cfg, strategy) => glossaryStore.restoreConfig(cfg, strategy),
          restoreTranslationMemory: (tm, strategy) =>
            translationCache.restoreSnapshot(tm, strategy),
          restoreLayouts: (layouts, strategy) => restoreLayoutState(layouts, strategy),
          saveSourceLanguageRouting: (cfg) => {
            saveStoredSourceLanguageRouting(cfg);
          },
          setUiLocale: (code) => {
            setActiveUiLocale(code);
          },
        },
        {
          sections: sectionsToRestore,
          strategy: restoreStrategy,
        }
      );

      const updatedHistory = recordBackupHistoryEntry({
        direction: "import",
        fileName: importFileName || `backup${HIBI_BACKUP_FILE_EXTENSION}`,
        timestamp: new Date().toISOString(),
        sections: summary.restoredSections,
        secretsMode: decryptedPayload.secretsMode,
        byteSize: importInspection.fileBytes,
        fingerprintHex: importInspection.fingerprintHex,
      });
      setHistory(updatedHistory);
      setLastRestoreSummary(summary);
      // Drop decrypted payload from state immediately after restoring
      setDecryptedPayload(null);
      setImportFileBytes(null);
      setImportInspection(null);
      onOptionsRestored?.();

      onToast(
        t("encrypted_backup.toast_restore_success", undefined, "Encrypted backup restored"),
        t("encrypted_backup.toast_restore_detail", {
          count: summary.restoredSections.length,
        }),
        "success"
      );
    } catch (err: unknown) {
      setImportError(mapBackupError(err));
      onToast(
        t("encrypted_backup.toast_restore_error", undefined, "Failed to restore backup"),
        mapBackupError(err),
        "error"
      );
    } finally {
      setRestoreBusy(false);
    }
  };

  const resetImportFlow = () => {
    setImportFileName("");
    setImportFileBytes(null);
    setImportInspection(null);
    setImportPassphrase("");
    setShowImportPassphrase(false);
    setImportError(null);
    setDecryptedPayload(null);
    setSelectedRestoreSections(new Set());
  };

  const handleClearHistory = () => {
    clearBackupHistory();
    setHistory([]);
  };

  const strengthLabel = useMemo(() => {
    switch (passphraseStrength.level) {
      case "empty":
        return "";
      case "weak":
        return t("encrypted_backup.strength_weak", undefined, "Weak");
      case "fair":
        return t("encrypted_backup.strength_fair", undefined, "Fair");
      case "strong":
        return t("encrypted_backup.strength_strong", undefined, "Strong");
      case "excellent":
        return t("encrypted_backup.strength_excellent", undefined, "Excellent");
    }
  }, [passphraseStrength.level, t]);

  const strengthBarClass =
    passphraseStrength.level === "excellent"
      ? "bg-emerald-500"
      : passphraseStrength.level === "strong"
        ? "bg-teal-500"
        : passphraseStrength.level === "fair"
          ? "bg-amber-500"
          : "bg-rose-500";

  return (
    <section
      data-testid="encrypted-backup-card"
      className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 shadow-sm"
    >
      {/* Card Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--hibi-border)] pb-3.5">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]">
            <ShieldCheck className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold tracking-[-0.01em] text-[var(--hibi-text)]">
                {t("encrypted_backup.title", undefined, "Encrypted Backup & Sync (.hibi-backup)")}
              </h3>
              <span className="font-mono text-[10px] font-medium text-[var(--hibi-text-muted)]">
                AES-256-GCM · PBKDF2-600k
              </span>
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
              {t(
                "encrypted_backup.subtitle",
                undefined,
                "Export and restore settings, glossaries, translation memory, themes, AI profiles (without leaking plaintext keys), and layouts in a single password-protected file."
              )}
            </p>
          </div>
        </div>

        {/* Mode Switcher */}
        <div
          role="tablist"
          aria-label={t("encrypted_backup.mode_tabs_aria", undefined, "Backup mode")}
          className="inline-flex shrink-0 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/70 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "export"}
            data-testid="backup-tab-export"
            onClick={() => setActiveTab("export")}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "export"
                ? "bg-[var(--hibi-surface)] text-[var(--hibi-text)] shadow-xs"
                : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t("encrypted_backup.tab_export", undefined, "Export")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "import"}
            data-testid="backup-tab-import"
            onClick={() => setActiveTab("import")}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "import"
                ? "bg-[var(--hibi-surface)] text-[var(--hibi-text)] shadow-xs"
                : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{t("encrypted_backup.tab_import", undefined, "Import & Restore")}</span>
          </button>
        </div>
      </div>

      {/* EXPORT TAB */}
      {activeTab === "export" ? (
        <div className="mt-4 space-y-4">
          {/* 6-domain selection grid */}
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--hibi-text)]">
                {t("encrypted_backup.sections_heading", undefined, "Included Data")}
              </span>
              <span className="text-[11px] text-[var(--hibi-text-muted)]">
                {t("encrypted_backup.selected_count", {
                  selected: selectedExportSections.size,
                  total: ALL_HIBI_BACKUP_SECTIONS.length,
                })}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {ALL_HIBI_BACKUP_SECTIONS.map((sectionId) => {
                const Icon = SECTION_ICONS[sectionId];
                const checked = selectedExportSections.has(sectionId);
                return (
                  <button
                    key={sectionId}
                    type="button"
                    data-testid={`backup-export-section-${sectionId}`}
                    aria-pressed={checked}
                    onClick={() => toggleExportSection(sectionId)}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-start transition-colors ${
                      checked
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]/45 text-[var(--hibi-text)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/40 text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)]"
                    }`}
                  >
                    <div
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
                        checked
                          ? "border-[var(--hibi-accent)] bg-[var(--hibi-surface)] text-[var(--hibi-accent-text)]"
                          : "border-[var(--hibi-border)] bg-[var(--hibi-surface)]/60 text-[var(--hibi-text-muted)]"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium">{getSectionLabel(sectionId)}</div>
                      <div className="truncate text-[11px] text-[var(--hibi-text-muted)]">
                        {getSectionCountText(sectionId)}
                      </div>
                    </div>
                    <div
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        checked
                          ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent)] text-white"
                          : "border-[var(--hibi-border-strong)] bg-transparent"
                      }`}
                    >
                      {checked ? <Check className="h-3 w-3" /> : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* AI Keys Protection Policy */}
          <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/45 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--hibi-text)]">
                <KeyRound className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                <span>
                  {t(
                    "encrypted_backup.secrets_policy_title",
                    undefined,
                    "AI Keys & Credentials Protection"
                  )}
                </span>
              </div>
              <span className="text-[11px] text-[var(--hibi-text-muted)]">
                {t("encrypted_backup.active_secrets_count", {
                  count: formatNumber(liveCounts.activeSecretsCount),
                })}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                data-testid="backup-secrets-redacted"
                aria-pressed={secretsMode === "redacted"}
                onClick={() => setSecretsMode("redacted")}
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-start transition-colors ${
                  secretsMode === "redacted"
                    ? "border-[var(--hibi-accent)] bg-[var(--hibi-surface)]"
                    : "border-[var(--hibi-border)] bg-transparent hover:border-[var(--hibi-border-strong)]"
                }`}
              >
                <Shield className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--hibi-text)]">
                    {t(
                      "encrypted_backup.secrets_redacted_label",
                      undefined,
                      "Strip API keys (Recommended)"
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-[var(--hibi-text-muted)]">
                    {t(
                      "encrypted_backup.secrets_redacted_desc",
                      undefined,
                      "Exports AI models, prompts, and endpoints with zero keys. Local keys on the target device stay intact."
                    )}
                  </p>
                </div>
              </button>

              <button
                type="button"
                data-testid="backup-secrets-vault"
                aria-pressed={secretsMode === "encrypted-vault"}
                onClick={() => setSecretsMode("encrypted-vault")}
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-start transition-colors ${
                  secretsMode === "encrypted-vault"
                    ? "border-[var(--hibi-accent)] bg-[var(--hibi-surface)]"
                    : "border-[var(--hibi-border)] bg-transparent hover:border-[var(--hibi-border-strong)]"
                }`}
              >
                <FileKey2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--hibi-text)]">
                    {t(
                      "encrypted_backup.secrets_vault_label",
                      undefined,
                      "Include keys inside encrypted vault"
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-[var(--hibi-text-muted)]">
                    {t(
                      "encrypted_backup.secrets_vault_desc",
                      undefined,
                      "Keys are sealed strictly inside AES-256-GCM ciphertext (never in plaintext). Requires 10+ character passphrase."
                    )}
                  </p>
                </div>
              </button>
            </div>
          </div>

          {/* Passphrase Inputs */}
          <div className="space-y-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/35 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="hibi-backup-export-passphrase"
                className="flex items-center gap-1.5 text-xs font-semibold text-[var(--hibi-text)]"
              >
                <Lock className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                <span>{t("encrypted_backup.passphrase_label", undefined, "Encryption Passphrase")}</span>
              </label>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="backup-generate-passphrase"
                  onClick={handleGeneratePassphrase}
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>{t("encrypted_backup.generate_passphrase", undefined, "Generate Strong")}</span>
                </Button>
                {exportPassphrase ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void handleCopyGeneratedPassphrase()}
                  >
                    {generatedPassphraseCopied ? (
                      <Check className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>
                      {generatedPassphraseCopied
                        ? t("encrypted_backup.copied", undefined, "Copied")
                        : t("encrypted_backup.copy", undefined, "Copy")}
                    </span>
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="relative">
                <input
                  id="hibi-backup-export-passphrase"
                  data-testid="backup-export-passphrase"
                  type={showExportPassphrase ? "text" : "password"}
                  autoComplete="new-password"
                  value={exportPassphrase}
                  onChange={(e) => setExportPassphrase(e.target.value)}
                  placeholder={t("encrypted_backup.passphrase_placeholder", {
                    min: requiredMinLength,
                  })}
                  className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] py-2 ps-3 pe-9 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] focus:border-[var(--hibi-accent)] focus:outline-none"
                />
                <button
                  type="button"
                  aria-label={t("encrypted_backup.toggle_visibility", undefined, "Show or hide passphrase")}
                  onClick={() => setShowExportPassphrase((v) => !v)}
                  className="absolute inset-y-0 end-0 flex cursor-pointer items-center px-2.5 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  {showExportPassphrase ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              <input
                data-testid="backup-export-confirm"
                type={showExportPassphrase ? "text" : "password"}
                autoComplete="new-password"
                value={exportConfirm}
                onChange={(e) => setExportConfirm(e.target.value)}
                placeholder={t("encrypted_backup.confirm_placeholder", undefined, "Confirm passphrase")}
                className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-2 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] focus:border-[var(--hibi-accent)] focus:outline-none"
              />
            </div>

            {/* Strength Bar & Validation Hint */}
            {exportPassphrase.length > 0 ? (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hibi-border)]/70">
                  <div
                    className={`h-full transition-all duration-200 ${strengthBarClass}`}
                    style={{ width: `${Math.max(10, passphraseStrength.score)}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-[var(--hibi-text-muted)]">
                    {t("encrypted_backup.strength_summary", {
                      level: strengthLabel,
                      bits: formatNumber(passphraseStrength.estimatedBits),
                    })}
                  </span>
                  {exportConfirm.length > 0 && !exportConfirmMatches ? (
                    <span className="text-rose-400">
                      {t("encrypted_backup.passphrase_mismatch", undefined, "Passphrases do not match")}
                    </span>
                  ) : !exportPassphraseValid ? (
                    <span className="text-amber-400">
                      {t("encrypted_backup.err_passphrase_short", { min: requiredMinLength })}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>

          {/* Export Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-[var(--hibi-text-muted)]">
              {t(
                "encrypted_backup.zero_recovery_note",
                undefined,
                "Hibi never stores your passphrase. Keep it safe to decrypt this archive later."
              )}
            </p>
            <Button
              type="button"
              size="sm"
              variant="primary"
              data-testid="backup-export-submit"
              disabled={!canExport}
              onClick={() => void handleExportBackup()}
            >
              <Download className="h-3.5 w-3.5" />
              <span>
                {exportBusy
                  ? t("encrypted_backup.encrypting", undefined, "Encrypting...")
                  : t("encrypted_backup.export_btn", undefined, "Export .hibi-backup")}
              </span>
            </Button>
          </div>

          {lastExportMeta ? (
            <div
              data-testid="backup-export-success-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3 py-2 text-xs text-[var(--hibi-text)]"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                <span className="font-medium">{lastExportMeta.fileName}</span>
                <span className="text-[var(--hibi-text-muted)]">
                  ({formatCompactBytes(lastExportMeta.byteSize)})
                </span>
              </div>
              <span className="font-mono text-[11px] text-[var(--hibi-text-muted)]">
                SHA-256: {lastExportMeta.fingerprintHex.slice(0, 14)}
              </span>
            </div>
          ) : null}
        </div>
      ) : (
        /* IMPORT & RESTORE TAB */
        <div className="mt-4 space-y-4">
          <input
            ref={fileInputRef}
            data-testid="backup-import-file-input"
            type="file"
            accept=".hibi-backup,application/json"
            onChange={handleImportFileChange}
            className="hidden"
          />

          {/* Dropzone when no file inspected yet */}
          {!importInspection ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setImportDragActive(true);
              }}
              onDragLeave={() => setImportDragActive(false)}
              onDrop={handleImportDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors ${
                importDragActive
                  ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent-pill-bg)]/45"
                  : "border-[var(--hibi-border-strong)] bg-[var(--hibi-input-bg)]/40 hover:border-[var(--hibi-accent)]"
              }`}
            >
              <Upload className="mb-2 h-5 w-5 text-[var(--hibi-accent-text)]" />
              <div className="text-xs font-medium text-[var(--hibi-text)]">
                {t(
                  "encrypted_backup.dropzone_title",
                  undefined,
                  "Select or drop a .hibi-backup file"
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
                {t(
                  "encrypted_backup.dropzone_subtitle",
                  undefined,
                  "Inspect archive contents and verify AES-256-GCM integrity before restoring."
                )}
              </p>
            </div>
          ) : null}

          {/* Error Banner */}
          {importError ? (
            <div
              role="alert"
              data-testid="backup-import-error"
              className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/12 px-3 py-2.5 text-xs text-[var(--hibi-text)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
              <span className="min-w-0 flex-1">{importError}</span>
            </div>
          ) : null}

          {/* Pre-Decryption Authenticated Header Preview + Passphrase Unlock */}
          {importInspection && !decryptedPayload ? (
            <div
              data-testid="backup-import-preview"
              className="space-y-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/45 p-3.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--hibi-border)] pb-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                    <span className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                      {importFileName}
                    </span>
                    <span className="text-[11px] text-[var(--hibi-text-muted)]">
                      ({formatCompactBytes(importInspection.fileBytes)})
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--hibi-text-muted)]">
                    <span>
                      {formatTimestamp(importInspection.headerMeta.createdAt, "medium")}
                    </span>
                    <span className="font-mono">
                      PBKDF2 {formatNumber(importInspection.kdfIterations)} · AES-256-GCM
                    </span>
                    <span>
                      {importInspection.headerMeta.secretsMode === "encrypted-vault"
                        ? t("encrypted_backup.badge_vault", undefined, "Encrypted Vault Keys")
                        : t("encrypted_backup.badge_redacted", undefined, "Keys Redacted")}
                    </span>
                  </div>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={resetImportFlow}>
                  {t("encrypted_backup.change_file", undefined, "Change File")}
                </Button>
              </div>

              {/* Header sections preview */}
              <div className="flex flex-wrap gap-1.5">
                {importInspection.headerMeta.sections.map((sec) => (
                  <span
                    key={sec}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 py-0.5 text-[11px] text-[var(--hibi-text)]"
                  >
                    {getSectionLabel(sec)}
                  </span>
                ))}
              </div>

              {/* Unlock form */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <div className="relative min-w-[200px] flex-1">
                  <input
                    data-testid="backup-import-passphrase"
                    type={showImportPassphrase ? "text" : "password"}
                    autoComplete="current-password"
                    value={importPassphrase}
                    onChange={(e) => setImportPassphrase(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && importPassphrase && !importBusy) {
                        void handleUnlockBackup();
                      }
                    }}
                    placeholder={t(
                      "encrypted_backup.unlock_placeholder",
                      undefined,
                      "Enter backup passphrase to decrypt"
                    )}
                    className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] py-2 ps-3 pe-9 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] focus:border-[var(--hibi-accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={t("encrypted_backup.toggle_visibility", undefined, "Show or hide passphrase")}
                    onClick={() => setShowImportPassphrase((v) => !v)}
                    className="absolute inset-y-0 end-0 flex cursor-pointer items-center px-2.5 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  >
                    {showImportPassphrase ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  data-testid="backup-import-unlock"
                  disabled={!importPassphrase || importBusy}
                  onClick={() => void handleUnlockBackup()}
                >
                  <Unlock className="h-3.5 w-3.5" />
                  <span>
                    {importBusy
                      ? t("encrypted_backup.decrypting", undefined, "Decrypting...")
                      : t("encrypted_backup.unlock_btn", undefined, "Decrypt & Inspect")}
                  </span>
                </Button>
              </div>
            </div>
          ) : null}

          {/* Decrypted Selective Restore Inspector */}
          {decryptedPayload && importInspection ? (
            <div
              data-testid="backup-restore-inspector"
              className="space-y-3.5 rounded-xl border border-emerald-500/35 bg-[var(--hibi-input-bg)]/40 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] pb-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--hibi-text)]">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-500" />
                  <span>
                    {t(
                      "encrypted_backup.verified_banner",
                      undefined,
                      "Archive decrypted and SHA-256 integrity verified"
                    )}
                  </span>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={resetImportFlow}>
                  {t("common.cancel", undefined, "Cancel")}
                </Button>
              </div>

              {/* Selectable decrypted sections */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {ALL_HIBI_BACKUP_SECTIONS.filter(
                  (sec) => decryptedPayload.sections[sec] !== undefined
                ).map((sectionId) => {
                  const Icon = SECTION_ICONS[sectionId];
                  const checked = selectedRestoreSections.has(sectionId);
                  let detail = "";
                  if (sectionId === "settings") {
                    detail = t("encrypted_backup.count_groups", {
                      count: formatNumber(
                        Object.keys(decryptedPayload.sections.settings?.options ?? {}).length
                      ),
                    });
                  } else if (sectionId === "glossaries") {
                    detail = t("encrypted_backup.count_terms", {
                      count: formatNumber(decryptedPayload.sections.glossaries?.entries.length ?? 0),
                    });
                  } else if (sectionId === "translationMemory") {
                    detail = t("encrypted_backup.count_entries", {
                      count: formatNumber(
                        decryptedPayload.sections.translationMemory?.state.entries.length ?? 0
                      ),
                    });
                  } else if (sectionId === "themes") {
                    detail = decryptedPayload.sections.themes?.surface ?? "";
                  } else if (sectionId === "aiProfiles") {
                    detail = t("encrypted_backup.count_profiles", {
                      count: formatNumber(
                        decryptedPayload.sections.aiProfiles?.aiServices.services.length ?? 0
                      ),
                    });
                  } else if (sectionId === "layouts") {
                    detail = t("encrypted_backup.count_profiles", {
                      count: formatNumber(
                        decryptedPayload.sections.layouts?.customProfiles.length ?? 0
                      ),
                    });
                  }

                  return (
                    <button
                      key={sectionId}
                      type="button"
                      data-testid={`backup-restore-section-${sectionId}`}
                      aria-pressed={checked}
                      onClick={() => toggleRestoreSection(sectionId)}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-start transition-colors ${
                        checked
                          ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
                          : "border-[var(--hibi-border)] bg-transparent text-[var(--hibi-text-muted)]"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium">
                          {getSectionLabel(sectionId)}
                        </div>
                        <div className="truncate text-[11px] text-[var(--hibi-text-muted)]">
                          {detail}
                        </div>
                      </div>
                      <div
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                          checked
                            ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent)] text-white"
                            : "border-[var(--hibi-border-strong)]"
                        }`}
                      >
                        {checked ? <Check className="h-3 w-3" /> : null}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Conflict strategy selector */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-[var(--hibi-text)]">
                    {t("encrypted_backup.conflict_strategy", undefined, "Restore mode:")}
                  </span>
                  <div className="inline-flex rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-0.5">
                    <button
                      type="button"
                      data-testid="backup-strategy-merge"
                      onClick={() => setRestoreStrategy("merge")}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        restoreStrategy === "merge"
                          ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                          : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {t("encrypted_backup.strategy_merge", undefined, "Merge (Keep existing)")}
                    </button>
                    <button
                      type="button"
                      data-testid="backup-strategy-replace"
                      onClick={() => setRestoreStrategy("replace")}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        restoreStrategy === "replace"
                          ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                          : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {t("encrypted_backup.strategy_replace", undefined, "Replace")}
                    </button>
                  </div>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  data-testid="backup-restore-submit"
                  disabled={selectedRestoreSections.size === 0 || restoreBusy}
                  onClick={() => void handleRestoreSelected()}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>
                    {restoreBusy
                      ? t("encrypted_backup.restoring", undefined, "Restoring...")
                      : t("encrypted_backup.restore_btn", undefined, "Restore Selected")}
                  </span>
                </Button>
              </div>

              {decryptedPayload.secretsMode === "redacted" ? (
                <p className="flex items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  <span>
                    {t(
                      "encrypted_backup.redacted_restore_note",
                      undefined,
                      "This archive has redacted API keys; any existing local keys for matching AI profiles will be preserved."
                    )}
                  </span>
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Post-Restore Summary */}
          {lastRestoreSummary ? (
            <div
              data-testid="backup-restore-success-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3 py-2.5 text-xs text-[var(--hibi-text)]"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                <span>
                  {t("encrypted_backup.restore_done_summary", {
                    sections: formatNumber(lastRestoreSummary.restoredSections.length),
                    glossaries: formatNumber(lastRestoreSummary.glossaryCount),
                    tm: formatNumber(lastRestoreSummary.translationMemoryCount),
                  })}
                </span>
              </div>
              {lastRestoreSummary.preservedLocalSecretsCount > 0 ? (
                <span className="text-[11px] text-[var(--hibi-text-muted)]">
                  {t("encrypted_backup.preserved_local_keys", {
                    count: formatNumber(lastRestoreSummary.preservedLocalSecretsCount),
                  })}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {/* Non-Sensitive Recent Sync Activity */}
      {history.length > 0 ? (
        <div className="mt-4 border-t border-[var(--hibi-border)] pt-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[var(--hibi-text-muted)]">
              {t("encrypted_backup.recent_activity", undefined, "Recent Backup Activity")}
            </span>
            <button
              type="button"
              onClick={handleClearHistory}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            >
              <Trash2 className="h-3 w-3" />
              <span>{t("encrypted_backup.clear_history", undefined, "Clear")}</span>
            </button>
          </div>
          <ul className="space-y-1.5">
            {history.slice(0, 3).map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--hibi-border)]/70 bg-[var(--hibi-input-bg)]/30 px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {entry.direction === "export" ? (
                    <Download className="h-3 w-3 shrink-0 text-[var(--hibi-accent-text)]" />
                  ) : (
                    <Upload className="h-3 w-3 shrink-0 text-emerald-500" />
                  )}
                  <span className="truncate font-medium text-[var(--hibi-text)]">
                    {entry.fileName}
                  </span>
                  <span className="text-[var(--hibi-text-muted)]">
                    ({formatCompactBytes(entry.byteSize)})
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[var(--hibi-text-muted)]">
                  <span>
                    {formatTimestamp(entry.timestamp, "short")}
                  </span>
                  <span className="font-mono text-[10px]">
                    {entry.fingerprintHex.slice(0, 8)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
