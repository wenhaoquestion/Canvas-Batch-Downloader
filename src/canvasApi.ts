import { mapConcurrent } from "./concurrency";
import { toFileNode, sortFolderTree, createFlatFolderTree } from "./fileModel";
import { parseLinkHeader } from "./pagination";
import { sameOriginUrl } from "./url";
import type { CanvasFile, CanvasFolder, FileNode, FolderNode } from "./types";
import { CanvasApiError } from "./types";

type FetchJsonOptions = {
  signal?: AbortSignal | undefined;
  maxRetries?: number | undefined;
};

const DEFAULT_MAX_RETRIES = 5;
const BASE_BACKOFF_MS = 450;
const FOLDER_CRAWL_CONCURRENCY = 4;

export class CanvasApi {
  readonly origin: string;
  readonly courseId: string;

  constructor(origin: string, courseId: string) {
    this.origin = new URL(origin).origin;
    this.courseId = courseId;
  }

  async fetchJson<T = unknown>(pathOrUrl: string, options: FetchJsonOptions = {}): Promise<T> {
    const url = sameOriginUrl(pathOrUrl, this.origin);
    const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    let attempt = 0;

    while (true) {
      try {
        const response = await fetch(url.toString(), requestInit(options.signal));

        if (!response.ok) {
          const retryable = response.status === 429 || (response.status >= 500 && response.status <= 599);
          if (retryable && attempt < maxRetries) {
            await waitForBackoff(attempt, response, options.signal);
            attempt += 1;
            continue;
          }
          throw this.errorFromResponse(response, retryable);
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().includes("application/json")) {
          throw new CanvasApiError({
            status: response.status,
            message: "Canvas returned a non-JSON response.",
            url: redactUrl(url.toString()),
            retryable: false
          });
        }

        return (await parseJsonResponse(response)) as T;
      } catch (error) {
        if (error instanceof CanvasApiError) {
          throw error;
        }
        if (isAbortError(error)) {
          throw new CanvasApiError({
            message: "Request was canceled.",
            url: redactUrl(url.toString()),
            retryable: false
          });
        }
        if (attempt < maxRetries) {
          await waitForBackoff(attempt, undefined, options.signal);
          attempt += 1;
          continue;
        }
        throw new CanvasApiError({
          message: "Network error while contacting Canvas.",
          url: redactUrl(url.toString()),
          retryable: true
        });
      }
    }
  }

  async getAllPages<T = unknown>(pathOrUrl: string, options: FetchJsonOptions = {}): Promise<T[]> {
    const results: T[] = [];
    let nextUrl: string | null = sameOriginUrl(pathOrUrl, this.origin).toString();

    while (nextUrl) {
      const response = await this.fetchPage(nextUrl, options);
      if (!Array.isArray(response.data)) {
        throw new CanvasApiError({
          status: response.status,
          message: "Canvas returned malformed paginated data.",
          url: redactUrl(nextUrl),
          retryable: false
        });
      }
      results.push(...(response.data as T[]));

      const links = parseLinkHeader(response.linkHeader);
      if (links.next) {
        const candidate = sameOriginUrl(links.next, this.origin).toString();
        nextUrl = candidate;
      } else {
        nextUrl = null;
      }
    }

    return results;
  }

  async getRootFolder(signal?: AbortSignal): Promise<CanvasFolder> {
    return this.fetchJson<CanvasFolder>(`/api/v1/courses/${encodeURIComponent(this.courseId)}/folders/root`, { signal });
  }

  async listFolderFiles(folderId: string | number, signal?: AbortSignal): Promise<CanvasFile[]> {
    return this.getAllPages<CanvasFile>(
      `/api/v1/folders/${encodeURIComponent(String(folderId))}/files?per_page=100&sort=name&order=asc`,
      { signal }
    );
  }

  async listChildFolders(folderId: string | number, signal?: AbortSignal): Promise<CanvasFolder[]> {
    return this.getAllPages<CanvasFolder>(`/api/v1/folders/${encodeURIComponent(String(folderId))}/folders?per_page=100`, {
      signal
    });
  }

  async crawlFolderTree(signal?: AbortSignal): Promise<FolderNode> {
    const rootFolder = await this.getRootFolder(signal);
    const rootName = rootFolder.name ?? rootFolder.full_name ?? "Course files";
    const root: FolderNode = {
      id: String(rootFolder.id),
      name: rootName,
      path: [],
      files: [],
      folders: []
    };

    await this.populateFolder(root, rootFolder.id, [], signal);
    return sortFolderTree(root);
  }

  async listCourseFilesFlat(signal?: AbortSignal): Promise<FileNode[]> {
    const files = await this.getAllPages<CanvasFile>(
      `/api/v1/courses/${encodeURIComponent(this.courseId)}/files?per_page=100&sort=name&order=asc`,
      { signal }
    );
    return files.map((file) => toFileNode(file, [], "files"));
  }

  async crawlFilesWithFallback(signal?: AbortSignal): Promise<FolderNode> {
    try {
      const tree = await this.crawlFolderTree(signal);
      if (countTreeFiles(tree) > 0 || tree.folders.length > 0) {
        return tree;
      }
    } catch {
      // Some courses expose module-linked files while denying the Files API.
      // Keep this silent so expected Canvas permissions do not appear as extension errors.
    }

    const files = await this.listCourseFilesFlat(signal);
    return createFlatFolderTree(files);
  }

  async getFileById(fileId: string | number, signal?: AbortSignal): Promise<CanvasFile> {
    return this.fetchJson<CanvasFile>(
      `/api/v1/courses/${encodeURIComponent(this.courseId)}/files/${encodeURIComponent(String(fileId))}`,
      { signal }
    );
  }

  private async populateFolder(node: FolderNode, folderId: string | number, folderPath: string[], signal?: AbortSignal): Promise<void> {
    const [files, folders] = await Promise.all([this.listFolderFiles(folderId, signal), this.listChildFolders(folderId, signal)]);

    node.files = files.map((file) => toFileNode(file, folderPath, "files"));

    const childFolders = folders.map((folder) => {
      const name = folder.name ?? folder.full_name ?? String(folder.id);
      const childPath = [...folderPath, name];
      const childNode: FolderNode = {
        id: String(folder.id),
        name,
        path: childPath,
        files: [],
        folders: []
      };
      return { folder, childNode, childPath };
    });

    node.folders = childFolders.map(({ childNode }) => childNode);
    await mapConcurrent(childFolders, FOLDER_CRAWL_CONCURRENCY, ({ folder, childNode, childPath }) =>
      this.populateFolder(childNode, folder.id, childPath, signal)
    );
  }

  private async fetchPage(pathOrUrl: string, options: FetchJsonOptions): Promise<{ data: unknown; linkHeader: string | null; status: number }> {
    const url = sameOriginUrl(pathOrUrl, this.origin);
    const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    let attempt = 0;

    while (true) {
      try {
        const response = await fetch(url.toString(), requestInit(options.signal));

        if (!response.ok) {
          const retryable = response.status === 429 || (response.status >= 500 && response.status <= 599);
          if (retryable && attempt < maxRetries) {
            await waitForBackoff(attempt, response, options.signal);
            attempt += 1;
            continue;
          }
          throw this.errorFromResponse(response, retryable);
        }

        const data = await parseJsonResponse(response);
        return {
          data,
          linkHeader: getHeaderCaseInsensitive(response.headers, "link"),
          status: response.status
        };
      } catch (error) {
        if (error instanceof CanvasApiError) {
          throw error;
        }
        if (isAbortError(error)) {
          throw new CanvasApiError({
            message: "Request was canceled.",
            url: redactUrl(url.toString()),
            retryable: false
          });
        }
        if (attempt < maxRetries) {
          await waitForBackoff(attempt, undefined, options.signal);
          attempt += 1;
          continue;
        }
        throw new CanvasApiError({
          message: "Network error while contacting Canvas.",
          url: redactUrl(url.toString()),
          retryable: true
        });
      }
    }
  }

  private errorFromResponse(response: Response, retryable: boolean): CanvasApiError {
    let message = `Canvas API request failed with status ${response.status}.`;
    if (response.status === 401) {
      message = "Canvas returned 401. Log in to Canvas and try again.";
    } else if (response.status === 403) {
      message = "Canvas returned 403. Your account may not have access to these files.";
    } else if (response.status === 404) {
      message = "Canvas returned 404. The course or file endpoint was not found.";
    } else if (response.status === 429) {
      message = "Canvas is rate limiting requests. Wait a moment and retry.";
    }
    return new CanvasApiError({
      status: response.status,
      message,
      url: redactUrl(response.url),
      retryable
    });
  }
}

function countTreeFiles(folder: FolderNode): number {
  return folder.files.length + folder.folders.reduce((count, child) => count + countTreeFiles(child), 0);
}

function waitForBackoff(attempt: number, response?: Response, signal?: AbortSignal): Promise<void> {
  const retryAfter = response?.headers.get("retry-after");
  const retryAfterMs = retryAfter ? Number(retryAfter) * 1000 : 0;
  const exponential = BASE_BACKOFF_MS * 2 ** attempt;
  const jitter = Math.floor(Math.random() * 250);
  const delay = Math.max(retryAfterMs || 0, exponential + jitter);

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = globalThis.setTimeout(resolve, delay);
    signal?.addEventListener(
      "abort",
      () => {
        globalThis.clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true }
    );
  });
}

function getHeaderCaseInsensitive(headers: Headers, name: string): string | null {
  const direct = headers.get(name);
  if (direct) {
    return direct;
  }
  const lower = name.toLowerCase();
  let found: string | null = null;
  headers.forEach((value, headerName) => {
    if (headerName.toLowerCase() === lower) {
      found = value;
    }
  });
  return found;
}

function requestInit(signal?: AbortSignal): RequestInit {
  const init: RequestInit = {
    credentials: "include",
    method: "GET",
    headers: {
      Accept: "application/json"
    }
  };
  if (signal) {
    init.signal = signal;
  }
  return init;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

async function parseJsonResponse(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new CanvasApiError({
      status: response.status,
      message: "Canvas returned malformed JSON.",
      url: redactUrl(response.url),
      retryable: false
    });
  }
}

function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.forEach((_value, key) => {
      if (/token|access|auth|session|key/i.test(key)) {
        parsed.searchParams.set(key, "[redacted]");
      }
    });
    return parsed.toString();
  } catch {
    return "[invalid url]";
  }
}
