import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { useHibiStore } from "@/store/useHibiStore";
import {
  classifyFileDescriptor,
  getTargetMeta,
  inspectJsonContentKind,
  resolveDropPlan,
  resolveFilesForExplicitTarget,
  summarizeDragDataTransfer,
  validateDroppedFiles,
} from "@/lib/fileDrop/fileDropClassifier";
import {
  extractFilesFromDataTransfer,
  hasFileDragPayload,
  type ExtractedDropFile,
} from "@/lib/fileDrop/dataTransferReader";
import type {
  DragItemPreviewHint,
  DragPreviewSummary,
  DropTargetActionId,
  DropTargetOption,
  FileDropPlan,
  JsonContentKind,
} from "@/lib/fileDrop/fileDropTypes";
import { fileToOcrSession } from "@/components/ocr/ocrMediaInput";
import { resolveInitialOcrProviderId } from "@/lib/ocrWorkspace";
import { inspectPluginBundle } from "@/lib/plugins/pluginManager";
import { getLocalizedPluginMeta } from "@/lib/plugins/pluginTypes";
import { isValidLocaleCode, parseTomlLocale } from "@/lib/i18n/tomlCodec";
import { isTauriRuntime } from "@/lib/tauri";
import { FileDropOverlay } from "@/components/fileDrop/FileDropOverlay";
import { FileDropChooserModal } from "@/components/fileDrop/FileDropChooserModal";
import { useI18n } from "@/lib/i18n/useI18n";

const MAX_JSON_SNIFF_BYTES = 2 * 1024 * 1024; // 2 MB cap for JSON structure inspection
const MAX_QUICK_TRANSLATE_CHARS = 20_000;

export const HIBI_FILE_DROP_CONSUMED_EVENT = "hibi:file-drop-consumed";

export function notifyFileDropConsumed(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(HIBI_FILE_DROP_CONSUMED_EVENT));
  }
}

function readDragItemHints(dt: DataTransfer | null): DragItemPreviewHint[] {
  if (!dt) return [];
  const hints: DragItemPreviewHint[] = [];
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      hints.push({ kind: item.kind, type: item.type || "" });
    }
  } else if (dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const file = dt.files[i];
      hints.push({ kind: "file", type: file.type || "" });
    }
  }
  return hints;
}

interface PendingChooserState {
  plan: FileDropPlan;
  fileById: Map<string, File>;
}

export function GlobalFileDropController() {
  const { t } = useI18n();
  const [dragVisible, setDragVisible] = useState(false);
  const [preview, setPreview] = useState<DragPreviewSummary>(() =>
    summarizeDragDataTransfer([], { activeTab: "translate" }, t)
  );
  const [hoveredTarget, setHoveredTarget] = useState<DropTargetActionId | null>(null);
  const [chooserState, setChooserState] = useState<PendingChooserState | null>(null);

  const dragDepthRef = useRef(0);
  const dragVisibleRef = useRef(false);

  const resetDragState = useCallback(() => {
    dragDepthRef.current = 0;
    if (dragVisibleRef.current) {
      dragVisibleRef.current = false;
      setDragVisible(false);
    }
    setHoveredTarget(null);
  }, []);

  const executeTarget = useCallback(
    async (
      targetId: DropTargetActionId,
      files: File[],
      rejectedCount: number
    ): Promise<void> => {
      const store = useHibiStore.getState();
      const firstFile = files[0];
      if (!firstFile) {
        store.showToast(
          t("ui_file_drop.nenhum_arquivo_compativel"),
          t("ui_file_drop.nenhum_arquivo_solto_e_compativel_com", {
            label: getTargetMeta(targetId, t).label,
          }),
          "error"
        );
        return;
      }

      const rejectedSuffix =
        rejectedCount > 0
          ? t("ui_file_drop.ignored_files_suffix", { count: rejectedCount })
          : "";

      try {
        switch (targetId) {
          case "ocr": {
            const ocrLangId = store.options?.Ocr?.OcrLanguage ?? 17;
            const providerId = resolveInitialOcrProviderId(store.options);
            const session = await fileToOcrSession(firstFile, ocrLangId, providerId, "upload");
            store.openOcrWorkspace(session);
            store.showToast(
              t("ui_file_drop.imagem_aberta_no_ocr_workspace"),
              `${firstFile.name}${rejectedSuffix}`,
              "success"
            );
            return;
          }

          case "translate_text": {
            const rawText = await firstFile.text();
            const clean = rawText.trim();
            if (!clean) {
              store.showToast(
                t("ui_file_drop.arquivo_vazio"),
                t("ui_file_drop.arquivo_nao_contem_texto", { name: firstFile.name }),
                "error"
              );
              return;
            }
            if (clean.length > MAX_QUICK_TRANSLATE_CHARS) {
              store.queueDroppedDocument(firstFile);
              store.showToast(
                t("ui_file_drop.texto_extenso_aberto_em_documentos"),
                t("ui_file_drop.arquivo_enviado_por_segmentos", {
                  name: firstFile.name,
                  count: clean.length.toLocaleString(),
                }),
                "info"
              );
              return;
            }
            store.sendTextToMainTranslator({ text: clean });
            store.showToast(
              t("ui_file_drop.arquivo_carregado_no_tradutor"),
              `${firstFile.name}${rejectedSuffix}`,
              "success"
            );
            return;
          }

          case "translate_audio": {
            store.queueDroppedAudioFile(firstFile);
            store.showToast(
              t("ui_file_drop.audio_enviado_para_transcricao"),
              `${firstFile.name}${rejectedSuffix}`,
              "info"
            );
            return;
          }

          case "documents": {
            store.queueDroppedDocument(firstFile);
            if (files.length > 1 || rejectedCount > 0) {
              store.showToast(
                t("ui_file_drop.documento_carregado"),
                `${firstFile.name}${files.length > 1 ? ` (${t("ui_file_drop.primeiro_documento_da_selecao")})` : ""}${rejectedSuffix}`,
                "success"
              );
            }
            return;
          }

          case "batch": {
            store.queueDroppedBatchFiles(files);
            if (rejectedCount > 0) {
              store.showToast(
                t("ui_file_drop.arquivos_enviados_para_lote"),
                `${t("ui_file_drop.n_arquivos_importados", { count: files.length })}${rejectedSuffix}`,
                "info"
              );
            }
            return;
          }

          case "dictionary_csv": {
            store.queueDroppedDictionaryCsv(firstFile);
            store.showToast(
              t("ui_file_drop.csv_aberto_no_dicionario_offline"),
              `${t("ui_file_drop.revise_colunas_e_importe", { name: firstFile.name })}${rejectedSuffix}`,
              "success"
            );
            return;
          }

          case "plugin_sideload": {
            const raw = await firstFile.text();
            try {
              const parsed: unknown = JSON.parse(raw);
              if (
                parsed &&
                typeof parsed === "object" &&
                !Array.isArray(parsed) &&
                "manifest" in parsed &&
                "code" in parsed &&
                typeof (parsed as { code?: unknown }).code === "string"
              ) {
                const pkg = parsed as {
                  manifest: unknown;
                  code: string;
                  sampleInput?: unknown;
                };
                const inspection = await inspectPluginBundle(
                  {
                    manifest: pkg.manifest,
                    code: pkg.code,
                    sampleInput: typeof pkg.sampleInput === "string" ? pkg.sampleInput : "",
                  },
                  store.officialRegistry.publicKeySpkiBase64
                );
                if (inspection.valid && inspection.bundle) {
                  store.setActiveTab("plugins");
                  store.openPluginInstallDialog(inspection.bundle, "sideload-file");
                  store.showToast(
                    t("ui_file_drop.pacote_de_plugin_auditado"),
                    t("ui_file_drop.revise_permissoes_para_instalar", {
                      name: getLocalizedPluginMeta(inspection.bundle.manifest, t).name,
                    }),
                    "success"
                  );
                  return;
                }
              }
            } catch {
              // Fall through to Plugins sideload panel so user can inspect/fix the error
            }
            store.queueDroppedPluginFile(firstFile);
            return;
          }

          case "layout_profiles": {
            const raw = await firstFile.text();
            const count = store.importLayoutProfilesJson(raw);
            if (count > 0) {
              store.openLayoutStudio();
              store.showToast(
                t("ui_file_drop.perfis_de_layout_importados", { count }),
                firstFile.name,
                "success"
              );
            } else {
              store.showToast(
                t("ui_file_drop.nenhum_perfil_de_layout_encontrado"),
                t("ui_file_drop.arquivo_sem_perfis_validos", { name: firstFile.name }),
                "error"
              );
            }
            return;
          }

          case "locale_toml": {
            const raw = await firstFile.text();
            const baseName = firstFile.name.replace(/\.toml$/i, "").trim();
            const parsed = parseTomlLocale(raw, { fallbackCode: baseName || "custom" });
            const resolvedCode = isValidLocaleCode(parsed.meta.code)
              ? parsed.meta.code
              : isValidLocaleCode(baseName)
                ? baseName
                : null;
            if (!resolvedCode) {
              store.showToast(
                t("ui_file_drop.codigo_de_idioma_invalido"),
                t("ui_file_drop.use_nome_arquivo_toml"),
                "error"
              );
              return;
            }
            await store.saveRawTomlLocale(resolvedCode, raw);
            store.setActiveUiLocale(resolvedCode);
            store.showToast(
              t("ui_file_drop.idioma_importado", { code: resolvedCode }),
              t("ui_file_drop.chaves_carregadas_de", {
                count: Object.keys(parsed.messages).length,
                name: firstFile.name,
              }),
              "success"
            );
            return;
          }

          case "encrypted_backup": {
            store.queueDroppedBackupFile(firstFile);
            store.showToast(
              t("ui_file_drop.backup_opened_in_settings"),
              `${firstFile.name}${rejectedSuffix}`,
              "info"
            );
            return;
          }
        }
      } catch (err: unknown) {
        store.showToast(
          t("ui_file_drop.falha_ao_abrir_arquivo_solto"),
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [t]
  );

  const processExtractedEntries = useCallback(
    async (
      entries: ExtractedDropFile[],
      explicitTarget: DropTargetActionId | null
    ): Promise<void> => {
      const store = useHibiStore.getState();

      if (entries.length === 0) {
        store.showToast(t("ui_file_drop.nenhum_arquivo_detectado"), t("ui_file_drop.solte_um_arquivo_valido_do_seu_dispositivo"), "info");
        return;
      }

      const fileById = new Map<string, File>();
      const rawInputs: Array<{
        id: string;
        name: string;
        size: number;
        type: string;
        relativePath?: string;
        resolvedJsonKind?: JsonContentKind;
      }> = [];

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const id = `drop-${i}-${entry.file.name}`;
        fileById.set(id, entry.file);

        const initialCategory = classifyFileDescriptor({
          name: entry.file.name,
          type: entry.file.type,
          size: entry.file.size,
        });

        let resolvedJsonKind: JsonContentKind | undefined;
        if (
          initialCategory === "json_generic" &&
          entry.file.size > 0 &&
          entry.file.size <= MAX_JSON_SNIFF_BYTES
        ) {
          try {
            const rawJson = await entry.file.text();
            resolvedJsonKind = inspectJsonContentKind(rawJson, entry.file.name);
          } catch {
            resolvedJsonKind = "batch_json";
          }
        }

        rawInputs.push({
          id,
          name: entry.file.name,
          size: entry.file.size,
          type: entry.file.type,
          relativePath: entry.relativePath,
          resolvedJsonKind,
        });
      }

      const validation = validateDroppedFiles(rawInputs, t);

      if (validation.accepted.length === 0) {
        const firstIssue = validation.rejected[0];
        store.showToast(
          firstIssue ? t("ui_file_drop.nao_foi_possivel_abrir", { fileName: firstIssue.fileName }) : t("ui_file_drop.arquivo_nao_suportado"),
          firstIssue
            ? firstIssue.reason
            : t("ui_file_drop.solte_imagens_docx_pdf_srt_vtt_txt_csv_jso"),
          "error"
        );
        return;
      }

      // If user explicitly targeted a dock destination on the overlay
      if (explicitTarget) {
        const compatible = resolveFilesForExplicitTarget(validation.accepted, explicitTarget);
        const compatibleFiles = compatible
          .map((d) => fileById.get(d.id))
          .filter((f): f is File => f !== undefined);

        if (compatibleFiles.length === 0) {
          store.showToast(
            t("ui_file_drop.formato_incompativel_com", {
              label: getTargetMeta(explicitTarget, t).label,
            }),
            t("ui_file_drop.solte_fora_dos_botoes_para_deixar_o_hibi_e"),
            "error"
          );
          return;
        }
        await executeTarget(explicitTarget, compatibleFiles, validation.rejected.length);
        return;
      }

      const plan = resolveDropPlan(
        validation.accepted,
        validation.rejected,
        {
          activeTab: store.activeTab,
          ocrWorkspaceOpen: store.ocrWorkspaceOpen,
        },
        t
      );

      if (plan.needsChooser && plan.targets.length > 1) {
        setChooserState({ plan, fileById });
        return;
      }

      if (plan.primaryTarget) {
        const targetFiles = plan.primaryTarget.fileIds
          .map((id) => fileById.get(id))
          .filter((f): f is File => f !== undefined);
        await executeTarget(plan.primaryTarget.id, targetFiles, validation.rejected.length);
      }
    },
    [executeTarget, t]
  );

  const handleOverlayDrop = useCallback(
    (e: ReactDragEvent<HTMLDivElement>, explicitTarget: DropTargetActionId | null) => {
      const extractPromise = extractFilesFromDataTransfer(e.dataTransfer);
      resetDragState();
      void extractPromise.then((extracted) => {
        if (extracted.truncated) {
          useHibiStore
            .getState()
            .showToast(t("ui_file_drop.pasta_extensa_truncada"), t("ui_file_drop.foram_lidos_os_primeiros_60_arquivos"), "info");
        }
        return processExtractedEntries(extracted.entries, explicitTarget);
      });
    },
    [processExtractedEntries, resetDragState, t]
  );

  const handleChooserSelect = useCallback(
    (option: DropTargetOption) => {
      if (!chooserState) return;
      const files = option.fileIds
        .map((id) => chooserState.fileById.get(id))
        .filter((f): f is File => f !== undefined);
      const rejectedCount = chooserState.plan.rejected.length;
      setChooserState(null);
      void executeTarget(option.id, files, rejectedCount);
    },
    [chooserState, executeTarget]
  );

  // Window-level drag/drop lifecycle listeners (zero flicker, prevents browser file navigation)
  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!hasFileDragPayload(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      if (!dragVisibleRef.current) {
        dragVisibleRef.current = true;
        const store = useHibiStore.getState();
        const hints = readDragItemHints(e.dataTransfer);
        setPreview(
          summarizeDragDataTransfer(
            hints,
            {
              activeTab: store.activeTab,
              ocrWorkspaceOpen: store.ocrWorkspaceOpen,
            },
            t
          )
        );
        setDragVisible(true);
      }
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasFileDragPayload(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "copy";
      }
      if (!dragVisibleRef.current) {
        dragVisibleRef.current = true;
        const store = useHibiStore.getState();
        const hints = readDragItemHints(e.dataTransfer);
        setPreview(
          summarizeDragDataTransfer(
            hints,
            {
              activeTab: store.activeTab,
              ocrWorkspaceOpen: store.ocrWorkspaceOpen,
            },
            t
          )
        );
        setDragVisible(true);
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (dragDepthRef.current <= 0 && !dragVisibleRef.current) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      const leftViewport =
        e.relatedTarget === null &&
        (e.clientX <= 0 ||
          e.clientY <= 0 ||
          e.clientX >= window.innerWidth ||
          e.clientY >= window.innerHeight);
      if (dragDepthRef.current === 0 || leftViewport) {
        resetDragState();
      }
    };

    const onWindowDrop = (e: DragEvent) => {
      if (!hasFileDragPayload(e.dataTransfer)) return;
      const alreadyPrevented = e.defaultPrevented;
      e.preventDefault();
      resetDragState();
      if (alreadyPrevented) return;
      void extractFilesFromDataTransfer(e.dataTransfer).then((extracted) =>
        processExtractedEntries(extracted.entries, null)
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dragVisibleRef.current) {
        e.preventDefault();
        e.stopPropagation();
        resetDragState();
      }
    };

    const onBlur = () => {
      resetDragState();
    };

    const onConsumed = () => {
      resetDragState();
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onWindowDrop);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener(HIBI_FILE_DROP_CONSUMED_EVENT, onConsumed);

    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onWindowDrop);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener(HIBI_FILE_DROP_CONSUMED_EVENT, onConsumed);
    };
  }, [processExtractedEntries, resetDragState, t]);

  // Optional Tauri v2 native window drag-drop hover feedback bridge
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    let active = true;

    void import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        if (!active) return;
        const win = getCurrentWindow();
        if (typeof win.onDragDropEvent !== "function") return;
        unlisten = await win.onDragDropEvent((event) => {
          if (!active) return;
          const payload = event.payload;
          if (payload.type === "enter") {
            const store = useHibiStore.getState();
            const count = Array.isArray(payload.paths) ? payload.paths.length : 1;
            const hints: DragItemPreviewHint[] = Array.from({ length: count }, () => ({
              kind: "file",
              type: "",
            }));
            setPreview(
              summarizeDragDataTransfer(
                hints,
                {
                  activeTab: store.activeTab,
                  ocrWorkspaceOpen: store.ocrWorkspaceOpen,
                },
                t
              )
            );
            dragVisibleRef.current = true;
            setDragVisible(true);
          } else if (payload.type === "leave" || payload.type === "drop") {
            resetDragState();
          }
        });
      })
      .catch(() => {
        // Ignore when running outside Tauri desktop runtime
      });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [resetDragState, t]);

  return (
    <>
      <FileDropOverlay
        visible={dragVisible}
        preview={preview}
        hoveredTarget={hoveredTarget}
        onHoverTargetChange={setHoveredTarget}
        onDropOnOverlay={handleOverlayDrop}
      />
      <FileDropChooserModal
        plan={chooserState?.plan ?? null}
        onSelectTarget={handleChooserSelect}
        onCancel={() => setChooserState(null)}
      />
    </>
  );
}
