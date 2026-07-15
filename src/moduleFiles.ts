import { mapConcurrent } from "./concurrency";
import { toFileNode } from "./fileModel";
import type { CanvasApi } from "./canvasApi";
import type { CanvasFile, CanvasModule, CanvasModuleItem, FileNode } from "./types";
import { isSafeCanvasDownloadUrl } from "./url";

const MODULE_SCAN_CONCURRENCY = 4;

export async function listModulesWithItems(api: CanvasApi, signal?: AbortSignal): Promise<CanvasModule[]> {
  const modules = await api.getAllPages<CanvasModule>(
    `/api/v1/courses/${encodeURIComponent(api.courseId)}/modules?include[]=items&include[]=content_details&per_page=100`,
    { signal }
  );

  return mapConcurrent(modules, MODULE_SCAN_CONCURRENCY, async (module) => {
    if (Array.isArray(module.items) && module.items.length > 0) {
      return module;
    }

    const items = await api.getAllPages<CanvasModuleItem>(
      `/api/v1/courses/${encodeURIComponent(api.courseId)}/modules/${encodeURIComponent(String(module.id))}/items?include[]=content_details&per_page=100`,
      { signal }
    );
    return {
      ...module,
      items
    };
  });
}

export async function listModuleFiles(api: CanvasApi, signal?: AbortSignal, modules?: CanvasModule[]): Promise<FileNode[]> {
  const modulesWithItems = modules ?? (await listModulesWithItems(api, signal));
  const seenFileIds = new Set<string>();
  const fileRefs: Array<{ fileId: string; item: CanvasModuleItem; module: CanvasModule }> = [];

  for (const module of modulesWithItems) {
    for (const item of module.items ?? []) {
      if (item.type !== "File" || item.content_id === undefined || item.content_id === null) {
        continue;
      }

      const fileId = String(item.content_id);
      if (seenFileIds.has(fileId)) {
        continue;
      }
      seenFileIds.add(fileId);
      fileRefs.push({ fileId, item, module });
    }
  }

  return mapConcurrent(fileRefs, MODULE_SCAN_CONCURRENCY, async ({ fileId, item, module }) => {
    try {
      const file = await api.getFileById(fileId, signal);
      return moduleItemToFileNode(module, item, file);
    } catch {
      return moduleItemToFallbackFileNode(api.origin, module, item);
    }
  });
}

export function moduleItemToFileNode(module: CanvasModule, item: CanvasModuleItem, file: CanvasFile): FileNode {
  const modulePosition = module.position ?? 0;
  const itemPosition = item.position ?? 0;
  const moduleName = module.name ?? `Module ${module.id}`;
  const itemTitle = item.title ?? file.display_name ?? file.filename ?? `File ${file.id}`;
  const folderPath = ["Modules", `${padPosition(modulePosition)} - ${moduleName}`];
  const node = toFileNode(file, folderPath, "modules");

  const details = item.content_details;
  const moduleDisabled =
    details?.locked_for_user || details?.hidden_for_user || details?.hidden || details?.unavailable
      ? details.lock_explanation || "Unavailable from Modules for your Canvas account."
      : undefined;

  return {
    ...node,
    displayName: `${padPosition(itemPosition)} - ${itemTitle}`,
    originalFilename: node.originalFilename,
    selectable: node.selectable && !moduleDisabled,
    ...(moduleDisabled ? { disabledReason: moduleDisabled } : {})
  };
}

export function moduleItemToFallbackFileNode(origin: string, module: CanvasModule, item: CanvasModuleItem): FileNode {
  const fileId = String(item.content_id ?? item.id);
  const modulePosition = module.position ?? 0;
  const itemPosition = item.position ?? 0;
  const moduleName = module.name ?? `Module ${module.id}`;
  const itemTitle = item.title ?? `File ${fileId}`;
  const disabledReason = getModuleItemDisabledReason(item);
  const downloadUrl = `${new URL(origin).origin}/files/${encodeURIComponent(fileId)}/download?download_frd=1`;

  return {
    id: fileId,
    displayName: `${padPosition(itemPosition)} - ${itemTitle}`,
    originalFilename: itemTitle,
    downloadUrl,
    size: typeof item.content_details?.size === "number" ? item.content_details.size : null,
    contentType: item.content_details?.content_type ?? null,
    folderPath: ["Modules", `${padPosition(modulePosition)} - ${moduleName}`],
    source: "modules",
    selectable: !disabledReason,
    ...(disabledReason ? { disabledReason } : {})
  };
}

export function listVisibleModuleFilesFromPage(courseId: string, origin: string, root: ParentNode = document): FileNode[] {
  const seen = new Set<string>();
  const files: FileNode[] = [];
  const anchors = Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]"));

  for (const anchor of anchors) {
    const href = anchor.href;
    const fileId = extractCanvasFileId(href, courseId, origin);
    if (!fileId || seen.has(fileId)) {
      continue;
    }
    seen.add(fileId);

    const displayName = cleanText(anchor.textContent) || `File ${fileId}`;
    const downloadUrl = `${new URL(origin).origin}/files/${encodeURIComponent(fileId)}/download?download_frd=1`;
    if (!isSafeCanvasDownloadUrl(downloadUrl, origin)) {
      continue;
    }

    files.push({
      id: fileId,
      displayName,
      originalFilename: displayName,
      downloadUrl,
      size: null,
      contentType: null,
      folderPath: ["Modules", findVisibleModuleName(anchor)],
      source: "modules",
      selectable: true
    });
  }

  return files;
}

export function extractCanvasFileId(href: string, courseId: string, origin: string): string | null {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }

  if (url.origin !== new URL(origin).origin) {
    return null;
  }

  const courseFilePattern = new RegExp(`^/courses/${escapeRegExp(courseId)}/files/([^/?#]+)`);
  const courseMatch = url.pathname.match(courseFilePattern);
  if (courseMatch?.[1]) {
    return decodeURIComponent(courseMatch[1]);
  }

  const directMatch = url.pathname.match(/^\/files\/([^/?#]+)(?:\/download)?/);
  if (directMatch?.[1]) {
    return decodeURIComponent(directMatch[1]);
  }

  return null;
}

function getModuleItemDisabledReason(item: CanvasModuleItem): string | undefined {
  const details = item.content_details;
  if (details?.locked_for_user || details?.hidden_for_user || details?.hidden || details?.unavailable) {
    return details.lock_explanation || "Unavailable from Modules for your Canvas account.";
  }
  return undefined;
}

function padPosition(position: number): string {
  return String(position).padStart(2, "0");
}

function findVisibleModuleName(anchor: HTMLAnchorElement): string {
  const module = anchor.closest(".context_module, .ig-list, [data-module-id]");
  const heading = module?.querySelector<HTMLElement>(".ig-header-title, .ig-header .name, .context_module_name, h2, h3");
  return cleanText(heading?.textContent) || "Visible module links";
}

function cleanText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
