import type { CanvasApi } from "./canvasApi";
import { extractCanvasFileId } from "./moduleFiles";
import type { CanvasModule, CanvasModuleItem, CanvasPage, FileNode } from "./types";
import { isSafeCanvasDownloadUrl } from "./url";

const MAX_LINKED_PAGE_FETCHES = 40;

export async function listPageFiles(api: CanvasApi, signal?: AbortSignal): Promise<FileNode[]> {
  const pages = await api.getAllPages<CanvasPage>(
    `/api/v1/courses/${encodeURIComponent(api.courseId)}/pages?per_page=100&sort=title&order=asc`,
    { signal }
  );

  const files: FileNode[] = [];
  for (const page of pages) {
    if (!page.url) {
      continue;
    }

    const detail = await api.fetchJson<CanvasPage>(
      `/api/v1/courses/${encodeURIComponent(api.courseId)}/pages/${encodeURIComponent(page.url)}`,
      { signal }
    );
    files.push(...fileNodesFromHtml(detail.body ?? "", detail.title ?? page.title ?? page.url, api.courseId, api.origin));
  }

  return dedupeByDownloadUrl(files);
}

export async function listModulePageFiles(api: CanvasApi, signal?: AbortSignal): Promise<FileNode[]> {
  const modules = await api.getAllPages<CanvasModule>(
    `/api/v1/courses/${encodeURIComponent(api.courseId)}/modules?include[]=items&include[]=content_details&per_page=100`,
    { signal }
  );

  const files: FileNode[] = [];
  for (const module of modules) {
    const moduleItems =
      Array.isArray(module.items) && module.items.length > 0
        ? module.items
        : await api.getAllPages<CanvasModuleItem>(
            `/api/v1/courses/${encodeURIComponent(api.courseId)}/modules/${encodeURIComponent(String(module.id))}/items?include[]=content_details&per_page=100`,
            { signal }
          );

    for (const item of moduleItems) {
      if (!isPageModuleItem(item)) {
        continue;
      }

      const page = await getPageFromModuleItem(api, item, signal);
      if (!page?.body) {
        continue;
      }

      const pageTitle = page.title ?? item.title ?? page.url ?? `Page ${item.id}`;
      const pageFiles = fileNodesFromHtml(page.body, pageTitle, api.courseId, api.origin).map((file) => ({
        ...file,
        folderPath: ["Pages", module.name ?? `Module ${module.id}`, pageTitle]
      }));
      files.push(...pageFiles);
    }
  }

  return dedupeByDownloadUrl(files);
}

export function listVisiblePageFilesFromPage(courseId: string, origin: string, root: ParentNode = document): FileNode[] {
  const title = currentPageTitle();
  const anchors = Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]"));
  return dedupeByDownloadUrl(anchorsToFileNodes(anchors, title, courseId, origin));
}

export async function listLinkedCanvasPageFilesFromVisiblePage(
  courseId: string,
  origin: string,
  root: ParentNode = document,
  signal?: AbortSignal
): Promise<FileNode[]> {
  const pageUrls = visibleCanvasPageUrls(courseId, origin, root).slice(0, MAX_LINKED_PAGE_FETCHES);
  const files: FileNode[] = [];

  for (const pageUrl of pageUrls) {
    try {
      const requestInit: RequestInit = {
        credentials: "include",
        method: "GET",
        headers: {
          Accept: "text/html"
        }
      };
      if (signal) {
        requestInit.signal = signal;
      }

      const response = await fetch(pageUrl, requestInit);

      if (!response.ok) {
        continue;
      }

      const html = await response.text();
      const title = titleFromHtml(html) || pageTitleFromUrl(pageUrl);
      files.push(...fileNodesFromHtml(html, title, courseId, origin));
    } catch {
      continue;
    }
  }

  return dedupeByDownloadUrl(files);
}

export function fileNodesFromHtml(html: string, pageTitle: string, courseId: string, origin: string): FileNode[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const anchors = Array.from(doc.querySelectorAll<HTMLAnchorElement>("a[href]"));
  return anchorsToFileNodes(anchors, pageTitle, courseId, origin);
}

function anchorsToFileNodes(anchors: HTMLAnchorElement[], pageTitle: string, courseId: string, origin: string): FileNode[] {
  const files: FileNode[] = [];

  for (const anchor of anchors) {
    const fileId = extractCanvasFileId(candidateHref(anchor), courseId, origin) ?? extractCanvasFileId(anchor.href, courseId, origin);
    if (!fileId) {
      continue;
    }

    const displayName = cleanText(anchor.textContent) || cleanText(anchor.getAttribute("title")) || `File ${fileId}`;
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
      folderPath: ["Pages", pageTitle],
      source: "pages",
      selectable: true
    });
  }

  return dedupeByDownloadUrl(files);
}

function visibleCanvasPageUrls(courseId: string, origin: string, root: ParentNode): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  const anchors = Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]"));
  const baseOrigin = new URL(origin).origin;
  const pagePatterns = [
    new RegExp(`^/courses/${escapeRegExp(courseId)}/pages/[^/?#]+`),
    new RegExp(`^/courses/${escapeRegExp(courseId)}/wiki/[^/?#]+`)
  ];

  for (const anchor of anchors) {
    for (const candidate of pageUrlCandidates(anchor, courseId, origin)) {
      let url: URL;
      try {
        url = new URL(candidate, origin);
      } catch {
        continue;
      }
      if (url.origin !== baseOrigin || !pagePatterns.some((pattern) => pattern.test(url.pathname)) || seen.has(url.toString())) {
        continue;
      }
      seen.add(url.toString());
      urls.push(url.toString());
    }
  }

  return urls;
}

function titleFromHtml(html: string): string {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    return cleanText(doc.querySelector("h1, .page-title, title")?.textContent);
  } catch {
    return "";
  }
}

function currentPageTitle(): string {
  const title =
    document.querySelector<HTMLElement>(".page-title, .header-bar h1, #content h1, h1")?.textContent ??
    document.title ??
    "Current page";
  return cleanText(title) || "Current page";
}

function pageTitleFromUrl(pageUrl: string): string {
  try {
    const url = new URL(pageUrl);
    const slug = decodeURIComponent(url.pathname.split("/").filter(Boolean).at(-1) ?? "");
    return slug.replace(/[-_]+/g, " ") || "Linked page";
  } catch {
    return "Linked page";
  }
}

function isPageModuleItem(item: CanvasModuleItem): boolean {
  const type = (item.type ?? "").toLowerCase();
  return type === "page" || type === "wikipage" || Boolean(item.page_url);
}

async function getPageFromModuleItem(api: CanvasApi, item: CanvasModuleItem, signal?: AbortSignal): Promise<CanvasPage | null> {
  const endpoint = item.url ?? apiEndpointFromPageSlug(api.courseId, item.page_url);
  if (endpoint) {
    try {
      const page = await api.fetchJson<CanvasPage>(endpoint, { signal });
      if (page.body) {
        return page;
      }
    } catch {
      // Fall through to page_url/html_url-derived endpoint.
    }
  }

  const slug = item.page_url ?? pageSlugFromUrl(item.html_url, api.courseId, api.origin);
  if (!slug) {
    return null;
  }

  const fallbackEndpoint = apiEndpointFromPageSlug(api.courseId, slug);
  if (!fallbackEndpoint) {
    return null;
  }

  try {
    return await api.fetchJson<CanvasPage>(fallbackEndpoint, { signal });
  } catch {
    return null;
  }
}

function apiEndpointFromPageSlug(courseId: string, slug: string | undefined): string | null {
  if (!slug) {
    return null;
  }
  return `/api/v1/courses/${encodeURIComponent(courseId)}/pages/${encodeURIComponent(slug)}`;
}

function pageSlugFromUrl(value: string | undefined, courseId: string, origin: string): string | null {
  if (!value) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return null;
  }

  if (url.origin !== new URL(origin).origin) {
    return null;
  }

  const pattern = new RegExp(`^/courses/${escapeRegExp(courseId)}/(?:pages|wiki)/([^/?#]+)`);
  const match = url.pathname.match(pattern);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function candidateHref(anchor: HTMLAnchorElement): string {
  return anchor.getAttribute("href") || anchor.href;
}

function pageUrlCandidates(anchor: HTMLAnchorElement, courseId: string, origin: string): string[] {
  const candidates = [
    anchor.getAttribute("href"),
    anchor.href,
    anchor.getAttribute("data-html-url"),
    canvasPageUrlFromApiEndpoint(anchor.getAttribute("data-api-endpoint"), courseId, origin)
  ];
  return candidates.filter((candidate): candidate is string => Boolean(candidate));
}

function canvasPageUrlFromApiEndpoint(endpoint: string | null, courseId: string, origin: string): string | null {
  if (!endpoint) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(endpoint, origin);
  } catch {
    return null;
  }

  const pattern = new RegExp(`/api/v1/courses/${escapeRegExp(courseId)}/pages/([^/?#]+)$`);
  const match = url.pathname.match(pattern);
  if (!match?.[1]) {
    return null;
  }

  return `${new URL(origin).origin}/courses/${encodeURIComponent(courseId)}/pages/${match[1]}`;
}

function dedupeByDownloadUrl(files: FileNode[]): FileNode[] {
  const seen = new Set<string>();
  const deduped: FileNode[] = [];
  for (const file of files) {
    if (seen.has(file.downloadUrl)) {
      continue;
    }
    seen.add(file.downloadUrl);
    deduped.push(file);
  }
  return deduped;
}

function cleanText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
