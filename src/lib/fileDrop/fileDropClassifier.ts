import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";
import type {
  DragItemPreviewHint,
  DragPreviewSummary,
  DropContext,
  DropTargetActionId,
  DropTargetOption,
  FileDropCategory,
  FileDropPlan,
  FileValidationIssue,
  FileValidationResult,
  DroppedFileDescriptor,
  JsonContentKind,
} from "./fileDropTypes";

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_DROPPED_FILES = 50;
const SHORT_TEXT_THRESHOLD_BYTES = 16 * 1024; // 16 KB

const SYSTEM_JUNK_NAMES = new Set([
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
  ".spotlight-v100",
  ".trashes",
]);

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "tif", "tiff"]);
const DOCUMENT_EXTS = new Set(["pdf", "docx", "doc", "rtf", "odt", "epub", "xlsx", "srt", "vtt", "ass", "ssa", "md", "markdown", "html", "htm", "xml"]);
const PLAIN_TEXT_EXTS = new Set(["txt", "text", "log"]);
const CSV_EXTS = new Set(["csv", "tsv"]);
const BATCH_STRUCTURED_EXTS = new Set(["properties", "po", "pot", "xliff", "xlf", "yaml", "yml", "arb", "strings"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "flac", "webm", "aac", "opus"]);

export interface RawFileCandidate {
  id: string;
  name: string;
  size: number;
  type: string;
  relativePath?: string;
  resolvedJsonKind?: JsonContentKind;
}

export interface TargetMeta {
  id: DropTargetActionId;
  label: string;
  description: string;
}

export function getTargetMeta(
  id: DropTargetActionId,
  t: ActiveTranslatorFn = translateNow
): TargetMeta {
  switch (id) {
    case "ocr":
      return {
        id,
        label: t("ui_file_drop.target_ocr_label", undefined, "Extrair texto com OCR"),
        description: t(
          "ui_file_drop.target_ocr_desc",
          undefined,
          "Abrir no Workspace OCR para reconhecer e traduzir texto da imagem."
        ),
      };
    case "translate_text":
      return {
        id,
        label: t("ui_file_drop.target_translate_text_label", undefined, "Traduzir no Tradutor"),
        description: t(
          "ui_file_drop.target_translate_text_desc",
          undefined,
          "Carregar o conteúdo diretamente no editor principal de tradução."
        ),
      };
    case "translate_audio":
      return {
        id,
        label: t(
          "ui_file_drop.target_translate_audio_label",
          undefined,
          "Transcrever & Traduzir Áudio"
        ),
        description: t(
          "ui_file_drop.target_translate_audio_desc",
          undefined,
          "Enviar áudio para reconhecimento de fala (STT) e tradução."
        ),
      };
    case "documents":
      return {
        id,
        label: t("ui_file_drop.target_documents_label", undefined, "Traduzir Documento"),
        description: t(
          "ui_file_drop.target_documents_desc",
          undefined,
          "Abrir no tradutor de documentos preservando estrutura e legendas."
        ),
      };
    case "batch":
      return {
        id,
        label: t("ui_file_drop.target_batch_label", undefined, "Adicionar à Tradução em Lote"),
        description: t(
          "ui_file_drop.target_batch_desc",
          undefined,
          "Importar arquivos ou chaves i18n na fila de tradução em lote."
        ),
      };
    case "dictionary_csv":
      return {
        id,
        label: t("ui_file_drop.target_dictionary_csv_label", undefined, "Importar Glossário CSV"),
        description: t(
          "ui_file_drop.target_dictionary_csv_desc",
          undefined,
          "Importar termos e traduções para o dicionário/glossário personalizado."
        ),
      };
    case "plugin_sideload":
      return {
        id,
        label: t(
          "ui_file_drop.target_plugin_sideload_label",
          undefined,
          "Instalar Plugin (.hibi-plugin.json)"
        ),
        description: t(
          "ui_file_drop.target_plugin_sideload_desc",
          undefined,
          "Inspecionar e instalar pacote de plugin no gerenciador de extensões."
        ),
      };
    case "layout_profiles":
      return {
        id,
        label: t("ui_file_drop.target_layout_profiles_label", undefined, "Importar Perfis de Layout"),
        description: t(
          "ui_file_drop.target_layout_profiles_desc",
          undefined,
          "Importar configurações de layout e workspaces salvos."
        ),
      };
    case "locale_toml":
      return {
        id,
        label: t(
          "ui_file_drop.target_locale_toml_label",
          undefined,
          "Importar Idioma de Interface (.toml)"
        ),
        description: t(
          "ui_file_drop.target_locale_toml_desc",
          undefined,
          "Carregar pacote de tradução da interface no Editor de Idiomas."
        ),
      };
    case "encrypted_backup":
      return {
        id,
        label: t(
          "ui_file_drop.target_encrypted_backup_label",
          undefined,
          "Restore Encrypted Backup (.hibi-backup)"
        ),
        description: t(
          "ui_file_drop.target_encrypted_backup_desc",
          undefined,
          "Open the encrypted backup archive in Settings to decrypt and restore."
        ),
      };
  }
}

export function getCategoryLabel(
  category: FileDropCategory,
  t: ActiveTranslatorFn = translateNow
): string {
  switch (category) {
    case "image":
      return t("ui_file_drop.cat_image", undefined, "Imagem");
    case "document":
      return t("ui_file_drop.cat_document", undefined, "Documento");
    case "plain_text":
      return t("ui_file_drop.cat_plain_text", undefined, "Texto");
    case "dictionary_csv":
      return t("ui_file_drop.cat_dictionary_csv", undefined, "CSV / Glossário");
    case "dictionary_xdxf":
      return t("ui_file_drop.cat_dictionary_xdxf", undefined, "XDXF Dictionary");
    case "batch_structured":
      return t("ui_file_drop.cat_batch_structured", undefined, "Chaves i18n");
    case "plugin_bundle":
      return t("ui_file_drop.cat_plugin_bundle", undefined, "Plugin Hibi");
    case "layout_profiles":
      return t("ui_file_drop.cat_layout_profiles", undefined, "Perfis de Layout");
    case "batch_json":
      return t("ui_file_drop.cat_batch_json", undefined, "JSON (Lote)");
    case "json_generic":
      return "JSON";
    case "audio":
      return t("ui_file_drop.cat_audio", undefined, "Áudio");
    case "locale_toml":
      return t("ui_file_drop.cat_locale_toml", undefined, "Idioma TOML");
    case "encrypted_backup":
      return t("ui_file_drop.cat_encrypted_backup", undefined, "Encrypted Backup");
    default:
      return t("ui_file_drop.cat_unsupported", undefined, "Não suportado");
  }
}

export function formatDropBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function normalizeFileExtension(fileName: string): string {
  const base = fileName.replace(/\\/g, "/").split("/").pop() ?? "";
  const trimmed = base.trim();
  if (!trimmed) return "";
  const dotIdx = trimmed.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) return "";
  return trimmed.slice(dotIdx + 1).toLowerCase();
}

export function classifyFileDescriptor(input: {
  name: string;
  type: string;
  size: number;
  resolvedJsonKind?: JsonContentKind;
}): FileDropCategory {
  const lowerName = input.name.trim().toLowerCase();
  const ext = normalizeFileExtension(lowerName);
  const mime = (input.type || "").trim().toLowerCase();

  if (lowerName.endsWith(".hibi-backup")) {
    return "encrypted_backup";
  }
  if (lowerName.endsWith(".hibi-plugin.json")) {
    return "plugin_bundle";
  }
  if (ext === "json" || mime === "application/json") {
    return input.resolvedJsonKind ?? "json_generic";
  }
  if (ext === "toml") return "locale_toml";
  if (IMAGE_EXTS.has(ext) || mime.startsWith("image/")) return "image";
  if (AUDIO_EXTS.has(ext) || mime.startsWith("audio/")) return "audio";
  if (
    lowerName.endsWith(".xdxf") ||
    lowerName.endsWith(".xdxf.gz") ||
    lowerName.endsWith(".xdxf.dz") ||
    lowerName.endsWith(".xdxf.zip") ||
    lowerName.endsWith(".dsl") ||
    lowerName.endsWith(".dsl.dz") ||
    lowerName.endsWith(".dsl.gz") ||
    ext === "dz" ||
    ext === "ifo" ||
    ext === "idx" ||
    ext === "dict" ||
    ext === "syn"
  ) {
    return "dictionary_xdxf";
  }
  if (CSV_EXTS.has(ext) || mime === "text/csv" || mime === "text/tab-separated-values") {
    return "dictionary_csv";
  }
  if (DOCUMENT_EXTS.has(ext) || mime === "application/pdf") return "document";
  if (BATCH_STRUCTURED_EXTS.has(ext)) return "batch_structured";
  if (PLAIN_TEXT_EXTS.has(ext) || mime === "text/plain") return "plain_text";
  return "unsupported";
}

export function inspectJsonContentKind(rawText: string, fileName?: string): JsonContentKind {
  const lowerName = (fileName ?? "").trim().toLowerCase();
  if (lowerName.endsWith(".hibi-plugin.json")) {
    return "plugin_bundle";
  }
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      if (
        rec.manifest &&
        typeof rec.manifest === "object" &&
        typeof rec.code === "string"
      ) {
        return "plugin_bundle";
      }
      if (
        rec.schema === "hibi.layout.profiles/v1" ||
        (Array.isArray(rec.profiles) &&
          rec.profiles.some(
            (p) =>
              p &&
              typeof p === "object" &&
              "config" in (p as Record<string, unknown>) &&
              "name" in (p as Record<string, unknown>)
          ))
      ) {
        return "layout_profiles";
      }
    }
  } catch {
    // Fall back to batch_json when not valid structured plugin/layout JSON
  }
  return "batch_json";
}

export function validateDroppedFiles(
  candidates: RawFileCandidate[],
  t: ActiveTranslatorFn = translateNow
): FileValidationResult {
  const accepted: DroppedFileDescriptor[] = [];
  const rejected: FileValidationIssue[] = [];
  let ignoredSystemCount = 0;

  for (const item of candidates) {
    const baseName = item.name.replace(/\\/g, "/").split("/").pop() ?? item.name;
    if (SYSTEM_JUNK_NAMES.has(baseName.trim().toLowerCase())) {
      ignoredSystemCount += 1;
      continue;
    }

    if (accepted.length >= MAX_DROPPED_FILES) {
      rejected.push({
        fileName: item.name,
        code: "too_many_files",
        reason: t(
          "ui_file_drop.err_too_many_files",
          { max: MAX_DROPPED_FILES },
          `Limite máximo de ${MAX_DROPPED_FILES} arquivos por vez excedido.`
        ),
      });
      continue;
    }

    if (item.size <= 0) {
      rejected.push({
        fileName: item.name,
        code: "empty",
        reason: t("ui_file_drop.err_empty_file", undefined, "Arquivo vazio (0 B)."),
      });
      continue;
    }

    if (item.size > MAX_FILE_SIZE_BYTES) {
      const limit = formatDropBytes(MAX_FILE_SIZE_BYTES);
      rejected.push({
        fileName: item.name,
        code: "too_large",
        reason: t(
          "ui_file_drop.err_too_large",
          { limit },
          `Arquivo excede o limite de ${limit}.`
        ),
      });
      continue;
    }

    const category = classifyFileDescriptor(item);
    if (category === "unsupported") {
      rejected.push({
        fileName: item.name,
        code: "unsupported",
        reason: t(
          "ui_file_drop.err_unsupported_format",
          undefined,
          "Formato de arquivo não suportado pelo Hibi."
        ),
      });
      continue;
    }

    accepted.push({
      id: item.id,
      name: item.name,
      size: item.size,
      type: item.type,
      extension: normalizeFileExtension(item.name),
      category,
      relativePath: item.relativePath,
    });
  }

  return { accepted, rejected, ignoredSystemCount };
}

export function resolveFilesForExplicitTarget(
  accepted: DroppedFileDescriptor[],
  targetId: DropTargetActionId
): DroppedFileDescriptor[] {
  return accepted.filter((file) => {
    switch (targetId) {
      case "ocr":
        return file.category === "image";
      case "translate_text":
        return file.category === "plain_text";
      case "translate_audio":
        return file.category === "audio";
      case "documents":
        return file.category === "document" || file.category === "plain_text";
      case "batch":
        return (
          file.category === "batch_json" ||
          file.category === "json_generic" ||
          file.category === "batch_structured" ||
          file.category === "dictionary_csv" ||
          file.category === "plain_text"
        );
      case "dictionary_csv":
        return file.category === "dictionary_csv" || file.category === "dictionary_xdxf";
      case "plugin_sideload":
        return file.category === "plugin_bundle";
      case "layout_profiles":
        return file.category === "layout_profiles";
      case "locale_toml":
        return file.category === "locale_toml";
      case "encrypted_backup":
        return file.category === "encrypted_backup";
      default:
        return false;
    }
  });
}

function makeTargetOption(
  id: DropTargetActionId,
  fileIds: string[],
  recommended: boolean | undefined,
  t: ActiveTranslatorFn
): DropTargetOption {
  const meta = getTargetMeta(id, t);
  return {
    id,
    label: meta.label,
    description: meta.description,
    fileIds,
    recommended,
  };
}

function isBatchEligibleCategory(cat: FileDropCategory): boolean {
  return (
    cat === "batch_json" ||
    cat === "json_generic" ||
    cat === "batch_structured" ||
    cat === "dictionary_csv" ||
    cat === "plain_text"
  );
}

export function resolveDropPlan(
  accepted: DroppedFileDescriptor[],
  rejected: FileValidationIssue[],
  context: DropContext,
  t: ActiveTranslatorFn = translateNow
): FileDropPlan {
  if (accepted.length === 0) {
    return {
      accepted,
      rejected,
      targets: [],
      primaryTarget: null,
      needsChooser: false,
      summaryLine:
        rejected.length > 0
          ? t(
              "ui_file_drop.summary_rejected",
              { count: rejected.length },
              `${rejected.length} arquivo(s) rejeitado(s).`
            )
          : t(
              "ui_file_drop.summary_none_compatible",
              undefined,
              "Nenhum arquivo compatível detectado."
            ),
    };
  }

  const allIds = accepted.map((f) => f.id);
  const categories = new Set(accepted.map((f) => f.category));

  // Single-category fast routes
  if (categories.size === 1) {
    const only = accepted[0].category;
    if (only === "image") {
      const opt = makeTargetOption("ocr", allIds, true, t);
      return {
        accepted,
        rejected,
        targets: [opt],
        primaryTarget: opt,
        needsChooser: false,
        summaryLine: t(
          "ui_file_drop.summary_images_ready",
          { count: accepted.length },
          `${accepted.length} imagem(ns) pronta(s) para OCR.`
        ),
      };
    }
    if (only === "audio") {
      const opt = makeTargetOption("translate_audio", allIds, true, t);
      return {
        accepted,
        rejected,
        targets: [opt],
        primaryTarget: opt,
        needsChooser: false,
        summaryLine: t(
          "ui_file_drop.summary_audio_ready",
          { count: accepted.length },
          `${accepted.length} áudio(s) pronto(s) para transcrição.`
        ),
      };
    }
    if (only === "document") {
      const opt = makeTargetOption("documents", allIds, true, t);
      return {
        accepted,
        rejected,
        targets: [opt],
        primaryTarget: opt,
        needsChooser: false,
        summaryLine: t(
          "ui_file_drop.summary_docs_ready",
          { count: accepted.length },
          `${accepted.length} documento(s) pronto(s) para tradução.`
        ),
      };
    }
    if (only === "plugin_bundle") {
      const opt = makeTargetOption("plugin_sideload", allIds, true, t);
      return {
        accepted,
        rejected,
        targets: [opt],
        primaryTarget: opt,
        needsChooser: false,
        summaryLine: t(
          "ui_file_drop.summary_plugin_detected",
          undefined,
          "Pacote de plugin Hibi detectado."
        ),
      };
    }
    if (only === "layout_profiles") {
      const opt = makeTargetOption("layout_profiles", allIds, true, t);
      return {
        accepted,
        rejected,
        targets: [opt],
        primaryTarget: opt,
        needsChooser: false,
        summaryLine: t(
          "ui_file_drop.summary_layouts_detected",
          undefined,
          "Perfis de layout Hibi detectados."
        ),
      };
    }
    if (only === "locale_toml") {
      const opt = makeTargetOption("locale_toml", allIds, true, t);
      return {
        accepted,
        rejected,
        targets: [opt],
        primaryTarget: opt,
        needsChooser: false,
        summaryLine: t(
          "ui_file_drop.summary_locale_toml_detected",
          undefined,
          "Arquivo de idioma TOML detectado."
        ),
      };
    }
    if (only === "encrypted_backup") {
      const opt = makeTargetOption("encrypted_backup", allIds, true, t);
      return {
        accepted,
        rejected,
        targets: [opt],
        primaryTarget: opt,
        needsChooser: false,
        summaryLine: t(
          "ui_file_drop.summary_encrypted_backup_detected",
          undefined,
          "Encrypted .hibi-backup archive detected."
        ),
      };
    }
    if (only === "batch_json" || only === "json_generic" || only === "batch_structured") {
      const opt = makeTargetOption("batch", allIds, true, t);
      return {
        accepted,
        rejected,
        targets: [opt],
        primaryTarget: opt,
        needsChooser: false,
        summaryLine: t(
          "ui_file_drop.summary_structured_batch",
          { count: accepted.length },
          `${accepted.length} arquivo(s) estruturado(s) para tradução em lote.`
        ),
      };
    }
    if (only === "dictionary_xdxf") {
      const opt = makeTargetOption("dictionary_csv", allIds, true, t);
      return {
        accepted,
        rejected,
        targets: [opt],
        primaryTarget: opt,
        needsChooser: false,
        summaryLine: t(
          "ui_file_drop.summary_xdxf_ready",
          undefined,
          "XDXF offline dictionary ready to import."
        ),
      };
    }
    if (only === "dictionary_csv") {
      if (context.activeTab === "dictionary" || context.csvModalOpen) {
        const opt = makeTargetOption("dictionary_csv", allIds, true, t);
        return {
          accepted,
          rejected,
          targets: [opt],
          primaryTarget: opt,
          needsChooser: false,
          summaryLine: t(
            "ui_file_drop.summary_csv_glossary_ready",
            undefined,
            "Glossário CSV pronto para importação."
          ),
        };
      }
      if (context.activeTab === "batch") {
        const opt = makeTargetOption("batch", allIds, true, t);
        return {
          accepted,
          rejected,
          targets: [opt],
          primaryTarget: opt,
          needsChooser: false,
          summaryLine: t(
            "ui_file_drop.summary_csv_batch_ready",
            undefined,
            "CSV pronto para tradução em lote."
          ),
        };
      }
      const dictOpt = makeTargetOption("dictionary_csv", allIds, true, t);
      const batchOpt = makeTargetOption("batch", allIds, false, t);
      return {
        accepted,
        rejected,
        targets: [dictOpt, batchOpt],
        primaryTarget: dictOpt,
        needsChooser: true,
        summaryLine: t(
          "ui_file_drop.summary_csv_choose",
          undefined,
          "Escolha importar o CSV como glossário ou traduzir em lote."
        ),
      };
    }
    if (only === "plain_text") {
      if (accepted.length > 1 || context.activeTab === "batch") {
        const opt = makeTargetOption("batch", allIds, true, t);
        return {
          accepted,
          rejected,
          targets: [opt],
          primaryTarget: opt,
          needsChooser: false,
          summaryLine: t(
            "ui_file_drop.summary_text_batch",
            { count: accepted.length },
            `${accepted.length} arquivo(s) de texto para tradução em lote.`
          ),
        };
      }
      const single = accepted[0];
      if (single.size <= SHORT_TEXT_THRESHOLD_BYTES && context.activeTab !== "documents") {
        const opt = makeTargetOption("translate_text", allIds, true, t);
        return {
          accepted,
          rejected,
          targets: [opt],
          primaryTarget: opt,
          needsChooser: false,
          summaryLine: t(
            "ui_file_drop.summary_text_quick_ready",
            { name: single.name },
            `${single.name} pronto para tradução rápida.`
          ),
        };
      }
      const docsOpt = makeTargetOption("documents", allIds, true, t);
      const textOpt = makeTargetOption("translate_text", allIds, false, t);
      const batchOpt = makeTargetOption("batch", allIds, false, t);
      const size = formatDropBytes(single.size);
      return {
        accepted,
        rejected,
        targets: [docsOpt, textOpt, batchOpt],
        primaryTarget: docsOpt,
        needsChooser: true,
        summaryLine: t(
          "ui_file_drop.summary_text_choose",
          { name: single.name, size },
          `${single.name} (${size}) pode ser traduzido como documento ou texto.`
        ),
      };
    }
  }

  // Multi-file homogeneous batch bundle (e.g. batch_json + plain_text)
  if (accepted.every((f) => isBatchEligibleCategory(f.category))) {
    const opt = makeTargetOption("batch", allIds, true, t);
    return {
      accepted,
      rejected,
      targets: [opt],
      primaryTarget: opt,
      needsChooser: false,
      summaryLine: t(
        "ui_file_drop.summary_bundle_batch",
        { count: accepted.length },
        `${accepted.length} arquivos prontos para tradução em lote.`
      ),
    };
  }

  // Mixed categories -> build ordered chooser targets
  const candidateOrder: DropTargetActionId[] = [
    "ocr",
    "documents",
    "translate_audio",
    "dictionary_csv",
    "batch",
    "translate_text",
    "plugin_sideload",
    "layout_profiles",
    "locale_toml",
    "encrypted_backup",
  ];
  const targets: DropTargetOption[] = [];
  for (const targetId of candidateOrder) {
    const matched = resolveFilesForExplicitTarget(accepted, targetId);
    if (matched.length === 0) continue;
    // Skip redundant secondary targets when a stricter primary already covers exact same files
    if (
      targetId === "batch" &&
      targets.some((item) => item.id === "dictionary_csv" && item.fileIds.length === matched.length)
    ) {
      continue;
    }
    if (
      targetId === "translate_text" &&
      targets.some((item) => item.id === "documents" && item.fileIds.length === matched.length)
    ) {
      continue;
    }
    targets.push(
      makeTargetOption(
        targetId,
        matched.map((f) => f.id),
        targets.length === 0,
        t
      )
    );
  }

  return {
    accepted,
    rejected,
    targets,
    primaryTarget: targets[0] ?? null,
    needsChooser: targets.length > 1,
    summaryLine: t(
      "ui_file_drop.summary_mixed_files",
      { count: accepted.length },
      `${accepted.length} arquivos de tipos mistos detectados.`
    ),
  };
}

export function summarizeDragDataTransfer(
  items: DragItemPreviewHint[],
  context: DropContext,
  t: ActiveTranslatorFn = translateNow
): DragPreviewSummary {
  const fileItems = items.filter((item) => item.kind === "file");
  const count = Math.max(1, fileItems.length || items.length);
  const mimes = fileItems.map((i) => (i.type || "").toLowerCase());

  const hasImage = mimes.some((m) => m.startsWith("image/"));
  const hasAudio = mimes.some((m) => m.startsWith("audio/"));
  const hasCsv = mimes.some((m) => m === "text/csv" || m === "text/tab-separated-values");
  const hasPdf = mimes.some((m) => m === "application/pdf");
  const hasJson = mimes.some((m) => m === "application/json");
  const hasPlain = mimes.some((m) => m === "text/plain");

  const dockTargets: DropTargetActionId[] = ["translate_text", "ocr", "documents", "batch"];

  if (hasImage && !hasPdf && !hasAudio) {
    return {
      itemCount: count,
      headline: t("ui_file_drop.drag_ocr_headline", undefined, "Solte para extrair texto com OCR"),
      detail: t(
        "ui_file_drop.drag_ocr_detail",
        undefined,
        "Imagens são enviadas diretamente para o Workspace OCR."
      ),
      suggestedTarget: "ocr",
      dockTargets,
    };
  }
  if (hasAudio && !hasImage) {
    return {
      itemCount: count,
      headline: t("ui_file_drop.drag_audio_headline", undefined, "Solte para transcrever áudio"),
      detail: t(
        "ui_file_drop.drag_audio_detail",
        undefined,
        "Reconhecimento de voz (STT) e tradução automática."
      ),
      suggestedTarget: "translate_audio",
      dockTargets,
    };
  }
  if (hasCsv) {
    const target: DropTargetActionId =
      context.activeTab === "batch" ? "batch" : "dictionary_csv";
    return {
      itemCount: count,
      headline:
        target === "dictionary_csv"
          ? t(
              "ui_file_drop.drag_csv_glossary_headline",
              undefined,
              "Solte para importar Glossário CSV"
            )
          : t("ui_file_drop.drag_csv_batch_headline", undefined, "Solte para traduzir CSV em lote"),
      detail: t(
        "ui_file_drop.drag_csv_detail",
        undefined,
        "Compatível com glossário personalizado e fila em lote."
      ),
      suggestedTarget: target,
      dockTargets,
    };
  }
  if (hasPdf) {
    return {
      itemCount: count,
      headline: t("ui_file_drop.drag_doc_headline", undefined, "Solte para traduzir documento"),
      detail: t(
        "ui_file_drop.drag_doc_detail",
        undefined,
        "Preserva estrutura, parágrafos e formatação."
      ),
      suggestedTarget: "documents",
      dockTargets,
    };
  }
  if (hasJson) {
    return {
      itemCount: count,
      headline: t(
        "ui_file_drop.drag_json_headline",
        undefined,
        "Solte para importar JSON ou traduzir em lote"
      ),
      detail: t(
        "ui_file_drop.drag_json_detail",
        undefined,
        "Detecta automaticamente plugins, layouts e arquivos i18n."
      ),
      suggestedTarget: "batch",
      dockTargets,
    };
  }
  if (hasPlain) {
    const target: DropTargetActionId =
      count > 1 || context.activeTab === "batch"
        ? "batch"
        : context.activeTab === "documents"
          ? "documents"
          : "translate_text";
    return {
      itemCount: count,
      headline:
        target === "batch"
          ? t(
              "ui_file_drop.drag_text_batch_headline",
              undefined,
              "Solte para adicionar à tradução em lote"
            )
          : t("ui_file_drop.drag_text_headline", undefined, "Solte para traduzir texto"),
      detail: t(
        "ui_file_drop.drag_text_detail",
        undefined,
        "Arquivos de texto são carregados instantaneamente."
      ),
      suggestedTarget: target,
      dockTargets,
    };
  }

  // Fallback by active tab when browser hides MIME types during dragover
  const tabTarget: DropTargetActionId =
    context.activeTab === "documents"
      ? "documents"
      : context.activeTab === "batch"
        ? "batch"
        : context.activeTab === "dictionary"
          ? "dictionary_csv"
          : context.ocrWorkspaceOpen
            ? "ocr"
            : "translate_text";

  return {
    itemCount: count,
    headline: t(
      "ui_file_drop.drag_generic_headline",
      undefined,
      "Solte os arquivos para abrir no Hibi"
    ),
    detail: t(
      "ui_file_drop.drag_generic_detail",
      undefined,
      "Detectamos imagens (OCR), documentos, legendas, áudios, CSV e JSON."
    ),
    suggestedTarget: tabTarget,
    dockTargets,
  };
}
