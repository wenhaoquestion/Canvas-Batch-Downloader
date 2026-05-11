import type { CanvasFile, CanvasFolder, FileNode, FolderNode } from "./types";

export function toFileNode(file: CanvasFile, folderPath: string[], source: FileNode["source"] = "files"): FileNode {
  const id = String(file.id);
  const originalFilename = file.filename ?? file.display_name ?? `file-${id}`;
  const displayName = file.display_name ?? file.filename ?? `File ${id}`;
  const contentType = file.content_type ?? file["content-type"] ?? null;
  const disabledReason = getFileDisabledReason(file);
  const downloadUrl = typeof file.url === "string" ? file.url : "";

  return {
    id,
    displayName,
    originalFilename,
    downloadUrl,
    size: typeof file.size === "number" && Number.isFinite(file.size) ? file.size : null,
    contentType,
    folderPath,
    source,
    selectable: Boolean(downloadUrl) && !disabledReason,
    ...(disabledReason ? { disabledReason } : {})
  };
}

export function getFileDisabledReason(file: CanvasFile): string | undefined {
  if (file.locked_for_user || file.locked) {
    return file.lock_explanation || "Locked for your Canvas account.";
  }
  if (file.hidden_for_user || file.hidden) {
    return file.lock_explanation || "Hidden for your Canvas account.";
  }
  if (!file.url) {
    return "Canvas did not provide a usable download URL.";
  }
  return undefined;
}

export function createFolderNode(folder: CanvasFolder, path: string[] = []): FolderNode {
  const folderName = folder.name ?? folder.full_name ?? String(folder.id);
  const nextPath = [...path, folderName];
  return {
    id: String(folder.id),
    name: folderName,
    path: nextPath,
    files: [],
    folders: []
  };
}

export function flattenFiles(folder: FolderNode): FileNode[] {
  return [...folder.files, ...folder.folders.flatMap((child) => flattenFiles(child))];
}

export function sortFolderTree(folder: FolderNode): FolderNode {
  folder.files.sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" }));
  folder.folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  for (const child of folder.folders) {
    sortFolderTree(child);
  }
  return folder;
}

export function createFlatFolderTree(files: FileNode[], rootName = "Course files"): FolderNode {
  return {
    id: "flat-root",
    name: rootName,
    path: [],
    files,
    folders: []
  };
}

export function dedupeFilesById(files: FileNode[]): FileNode[] {
  const seen = new Set<string>();
  const deduped: FileNode[] = [];
  for (const file of files) {
    const key = `${file.source}:${file.id}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(file);
  }
  return deduped;
}
