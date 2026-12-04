const MAX_FOLDER_DEPTH = 4;
const MAX_TRAVERSED_FILES = 60;
const ENTRY_READ_TIMEOUT_MS = 1500;

interface FileSystemFileEntryLike extends FileSystemEntry {
  readonly isFile: true;
  file: (
    successCallback: (file: File) => void,
    errorCallback?: (err: unknown) => void
  ) => void;
}

interface FileSystemDirectoryReaderLike {
  readEntries: (
    successCallback: (entries: FileSystemEntry[]) => void,
    errorCallback?: (err: unknown) => void
  ) => void;
}

interface FileSystemDirectoryEntryLike extends FileSystemEntry {
  readonly isDirectory: true;
  createReader: () => FileSystemDirectoryReaderLike;
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntryLike {
  return entry.isFile && "file" in entry && typeof (entry as { file?: unknown }).file === "function";
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntryLike {
  return (
    entry.isDirectory &&
    "createReader" in entry &&
    typeof (entry as { createReader?: unknown }).createReader === "function"
  );
}

export interface ExtractedDropFile {
  file: File;
  relativePath?: string;
}

export interface DataTransferExtractResult {
  entries: ExtractedDropFile[];
  fromFolders: boolean;
  truncated: boolean;
}

export function hasFileDragPayload(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  if (dt.types) {
    for (let i = 0; i < dt.types.length; i++) {
      if (dt.types[i] === "Files") return true;
    }
  }
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      if (dt.items[i].kind === "file") return true;
    }
  }
  return Boolean(dt.files && dt.files.length > 0);
}

function readFileEntry(entry: FileSystemFileEntryLike): Promise<File | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: File | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), ENTRY_READ_TIMEOUT_MS);
    try {
      entry.file(
        (file) => finish(file),
        () => finish(null)
      );
    } catch {
      finish(null);
    }
  });
}

function readAllDirectoryEntries(
  dirEntry: FileSystemDirectoryEntryLike
): Promise<FileSystemEntry[]> {
  return new Promise((resolve) => {
    let settled = false;
    const collected: FileSystemEntry[] = [];
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(collected);
    };
    const timer = window.setTimeout(finish, ENTRY_READ_TIMEOUT_MS);

    try {
      const reader = dirEntry.createReader();
      const readBatch = () => {
        reader.readEntries(
          (batch) => {
            if (!batch || batch.length === 0) {
              finish();
              return;
            }
            collected.push(...batch);
            if (collected.length >= MAX_TRAVERSED_FILES * 2) {
              finish();
              return;
            }
            readBatch();
          },
          () => finish()
        );
      };
      readBatch();
    } catch {
      finish();
    }
  });
}

async function traverseEntry(
  entry: FileSystemEntry,
  depth: number,
  out: ExtractedDropFile[],
  state: { fromFolders: boolean; truncated: boolean }
): Promise<void> {
  if (out.length >= MAX_TRAVERSED_FILES) {
    state.truncated = true;
    return;
  }

  if (isFileEntry(entry)) {
    const file = await readFileEntry(entry);
    if (file) {
      out.push({
        file,
        relativePath: entry.fullPath ? entry.fullPath.replace(/^\/+/, "") : file.name,
      });
    }
    return;
  }

  if (isDirectoryEntry(entry)) {
    state.fromFolders = true;
    if (depth >= MAX_FOLDER_DEPTH) {
      state.truncated = true;
      return;
    }
    const children = await readAllDirectoryEntries(entry);
    for (const child of children) {
      if (out.length >= MAX_TRAVERSED_FILES) {
        state.truncated = true;
        break;
      }
      await traverseEntry(child, depth + 1, out, state);
    }
  }
}

export async function extractFilesFromDataTransfer(
  dt: DataTransfer | null | undefined
): Promise<DataTransferExtractResult> {
  if (!dt) {
    return { entries: [], fromFolders: false, truncated: false };
  }

  // Capture both FileList and FileSystemEntry snapshots synchronously BEFORE any await,
  // because browsers clear DataTransfer contents immediately after the drop event finishes.
  const syncFiles = Array.from(dt.files ?? []);
  const syncFsEntries: FileSystemEntry[] = [];
  let hasDirectory = false;

  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item.kind !== "file") continue;
      if (typeof item.webkitGetAsEntry === "function") {
        try {
          const entry = item.webkitGetAsEntry();
          if (entry) {
            syncFsEntries.push(entry);
            if (entry.isDirectory) {
              hasDirectory = true;
            }
          }
        } catch {
          // Ignore webkitGetAsEntry errors and use syncFiles
        }
      }
    }
  }

  // Fast path: regular files (no folders) -> use synchronous FileList directly for zero-latency reliability
  if (!hasDirectory && syncFiles.length > 0) {
    const capped = syncFiles.slice(0, MAX_TRAVERSED_FILES);
    return {
      entries: capped.map((file) => ({ file, relativePath: file.name })),
      fromFolders: false,
      truncated: syncFiles.length > MAX_TRAVERSED_FILES,
    };
  }

  // Folder traversal path: recursively flatten directories up to safe depth/file caps
  if (syncFsEntries.length > 0) {
    const state = { fromFolders: false, truncated: false };
    const out: ExtractedDropFile[] = [];
    for (const entry of syncFsEntries) {
      await traverseEntry(entry, 0, out, state);
    }
    if (out.length > 0) {
      return { entries: out, fromFolders: state.fromFolders, truncated: state.truncated };
    }
  }

  const capped = syncFiles.slice(0, MAX_TRAVERSED_FILES);
  return {
    entries: capped.map((file) => ({ file, relativePath: file.name })),
    fromFolders: false,
    truncated: syncFiles.length > MAX_TRAVERSED_FILES,
  };
}
