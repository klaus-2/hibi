import type { HibiNavTab } from "@/types/hibi";

export type FileDropCategory =
  | "image"
  | "document"
  | "plain_text"
  | "dictionary_csv"
  | "dictionary_xdxf"
  | "batch_structured"
  | "plugin_bundle"
  | "layout_profiles"
  | "batch_json"
  | "json_generic"
  | "audio"
  | "locale_toml"
  | "encrypted_backup"
  | "unsupported";

export type DropTargetActionId =
  | "ocr"
  | "translate_text"
  | "translate_audio"
  | "documents"
  | "batch"
  | "dictionary_csv"
  | "plugin_sideload"
  | "layout_profiles"
  | "locale_toml"
  | "encrypted_backup";

export type JsonContentKind = "plugin_bundle" | "layout_profiles" | "batch_json";

export interface DroppedFileDescriptor {
  id: string;
  name: string;
  size: number;
  type: string;
  extension: string;
  category: FileDropCategory;
  relativePath?: string;
}

export interface FileValidationIssue {
  fileName: string;
  code: "empty" | "too_large" | "unsupported" | "too_many_files";
  reason: string;
}

export interface FileValidationResult {
  accepted: DroppedFileDescriptor[];
  rejected: FileValidationIssue[];
  ignoredSystemCount: number;
}

export interface DropContext {
  activeTab: HibiNavTab;
  ocrWorkspaceOpen?: boolean;
  csvModalOpen?: boolean;
  batchHasItems?: boolean;
}

export interface DropTargetOption {
  id: DropTargetActionId;
  label: string;
  description: string;
  fileIds: string[];
  recommended?: boolean;
}

export interface FileDropPlan {
  accepted: DroppedFileDescriptor[];
  rejected: FileValidationIssue[];
  targets: DropTargetOption[];
  primaryTarget: DropTargetOption | null;
  needsChooser: boolean;
  summaryLine: string;
}

export interface DragItemPreviewHint {
  kind: string;
  type: string;
}

export interface DragPreviewSummary {
  itemCount: number;
  headline: string;
  detail: string;
  suggestedTarget: DropTargetActionId | null;
  dockTargets: DropTargetActionId[];
}
