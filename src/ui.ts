import { formatFileSize } from "./format";
import { createFlatFolderTree, flattenFiles } from "./fileModel";
import { listModuleFiles, listVisibleModuleFilesFromPage } from "./moduleFiles";
import {
  listLinkedCanvasPageFilesFromVisiblePage,
  listModulePageFiles,
  listPageFiles,
  listVisiblePageFilesFromPage
} from "./pageFiles";
import type { CanvasApi } from "./canvasApi";
import type {
  ContentToBackgroundMessage,
  DownloadableFile,
  DownloadProgressMessage,
  DownloadStartResponse,
  FileNode,
  FolderNode
} from "./types";

type UiOptions = {
  api: CanvasApi;
  courseId: string;
  canvasOrigin: string;
};

type RenderState = {
  tree: FolderNode | null;
  files: FileNode[];
  selectedIds: Set<string>;
  expandedFolders: Set<string>;
  searchTerm: string;
  preserveFolderStructure: boolean;
  includeModules: boolean;
  includePages: boolean;
  loading: boolean;
  status: string;
  error: string | null;
  batchId: string | null;
  downloadLog: string[];
};

export class CanvasBatchDownloaderUi {
  private readonly api: CanvasApi;
  private readonly courseId: string;
  private readonly canvasOrigin: string;
  private entryButton: HTMLButtonElement | null = null;
  private modalRoot: HTMLDivElement | null = null;
  private dialog: HTMLDivElement | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private abortController: AbortController | null = null;
  private readonly state: RenderState = {
    tree: null,
    files: [],
    selectedIds: new Set(),
    expandedFolders: new Set(["root"]),
    searchTerm: "",
    preserveFolderStructure: true,
    includeModules: false,
    includePages: true,
    loading: false,
    status: "Ready.",
    error: null,
    batchId: null,
    downloadLog: []
  };

  constructor(options: UiOptions) {
    this.api = options.api;
    this.courseId = options.courseId;
    this.canvasOrigin = options.canvasOrigin;
    this.state.includeModules = isLikelyModulesPage();
    this.state.includePages = true;
    chrome.runtime.onMessage.addListener(this.handleRuntimeMessage);
  }

  ensureEntryPoint(): void {
    if (!document.body || document.querySelector(".cbd-entry-button")) {
      return;
    }

    this.entryButton = document.createElement("button");
    this.entryButton.type = "button";
    this.entryButton.className = "cbd-entry-button";
    this.entryButton.textContent = "Batch Download Files";
    this.entryButton.addEventListener("click", () => this.openModal());

    const headerTarget =
      document.querySelector("#content .header-bar") ??
      document.querySelector("#content h1")?.parentElement ??
      document.querySelector("main") ??
      document.querySelector("#content");

    if (headerTarget instanceof HTMLElement) {
      const wrapper = document.createElement("div");
      wrapper.className = "cbd-entry-wrapper";
      wrapper.append(this.entryButton);
      headerTarget.prepend(wrapper);
    } else {
      this.entryButton.classList.add("cbd-entry-button--fixed");
      document.body.append(this.entryButton);
    }
  }

  destroy(): void {
    chrome.runtime.onMessage.removeListener(this.handleRuntimeMessage);
    this.abortController?.abort();
    this.entryButton?.closest(".cbd-entry-wrapper")?.remove();
    this.entryButton?.remove();
    this.closeModal();
  }

  private openModal(): void {
    if (this.modalRoot) {
      return;
    }

    this.previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.modalRoot = document.createElement("div");
    this.modalRoot.className = "cbd-modal-root";
    this.modalRoot.addEventListener("click", (event) => {
      if (event.target === this.modalRoot) {
        this.closeModal();
      }
    });

    this.dialog = document.createElement("div");
    this.dialog.className = "cbd-dialog";
    this.dialog.setAttribute("role", "dialog");
    this.dialog.setAttribute("aria-modal", "true");
    this.dialog.setAttribute("aria-labelledby", "cbd-dialog-title");
    this.dialog.tabIndex = -1;
    this.modalRoot.append(this.dialog);
    document.body.append(this.modalRoot);
    document.addEventListener("keydown", this.handleDocumentKeydown);

    this.render();
    this.dialog.focus();
    if (!this.state.tree) {
      void this.loadFiles();
    }
  }

  private closeModal(): void {
    if (this.state.batchId) {
      chrome.runtime.sendMessage({ type: "CBD_CANCEL_DOWNLOADS", payload: { batchId: this.state.batchId } });
    }
    this.abortController?.abort();
    this.modalRoot?.remove();
    this.modalRoot = null;
    this.dialog = null;
    document.removeEventListener("keydown", this.handleDocumentKeydown);
    this.previouslyFocused?.focus();
  }

  private async loadFiles(): Promise<void> {
    this.abortController?.abort();
    this.abortController = new AbortController();
    this.state.loading = true;
    this.state.status = "Loading folders and files...";
    this.state.error = null;
    this.render();

    const warnings: string[] = [];
    let tree: FolderNode = createFlatFolderTree([]);
    let files: FileNode[] = [];
    const visibleModuleFiles = listVisibleModuleFilesFromPage(this.courseId, this.canvasOrigin, document);
    const visiblePageFiles = listVisiblePageFilesFromPage(this.courseId, this.canvasOrigin, document);
    if (visibleModuleFiles.length > 0 && !this.state.includeModules) {
      this.state.includeModules = true;
    }

    try {
      tree = await this.api.crawlFilesWithFallback(this.abortController.signal);
      files = flattenFiles(tree);
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : "Canvas course Files API was unavailable.");
      if (!this.state.includeModules) {
        this.state.error = warnings[0] ?? "Canvas course Files API was unavailable.";
      }
    }

    if (this.state.includeModules) {
      this.state.status = "Loading module file references...";
      this.render();
      try {
        files = mergeFiles(files, await listModuleFiles(this.api, this.abortController.signal));
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : "Canvas Modules API was unavailable.");
      }

      if (files.filter((file) => file.source === "modules").length === 0) {
        if (visibleModuleFiles.length > 0) {
          files = mergeFiles(files, visibleModuleFiles);
          warnings.push("Loaded visible module file links because Canvas APIs did not expose course files.");
        }
      }
    }

    if (this.state.includePages) {
      this.state.status = "Loading page file links...";
      this.render();
      try {
        files = mergeFiles(files, await listModulePageFiles(this.api, this.abortController.signal));
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : "Canvas module pages were unavailable.");
      }

      try {
        files = mergeFiles(files, await listPageFiles(this.api, this.abortController.signal));
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : "Canvas Pages API was unavailable.");
      }

      files = mergeFiles(files, visiblePageFiles);

      if (files.filter((file) => file.source === "pages").length === 0) {
        try {
          files = mergeFiles(
            files,
            await listLinkedCanvasPageFilesFromVisiblePage(this.courseId, this.canvasOrigin, document, this.abortController.signal)
          );
        } catch (error) {
          warnings.push(error instanceof Error ? error.message : "Visible Canvas page links could not be scanned.");
        }
      }
    }

    this.state.tree = tree;
    this.state.files = files;
    this.state.expandedFolders.add(tree.id);
    this.state.selectedIds = new Set([...this.state.selectedIds].filter((id) => files.some((file) => file.id === id && file.selectable)));

    if (files.length > 0) {
      this.state.error = null;
      const warningSuffix = warnings.length > 0 ? " Some Canvas file APIs were unavailable, so module links were used where possible." : "";
      this.state.status = `${files.length} file${files.length === 1 ? "" : "s"} found.${warningSuffix}`;
    } else {
      this.state.status = "File loading failed.";
      this.state.error = warnings[0] ?? "No downloadable course files were found.";
    }

    this.state.loading = false;
    this.render();
  }

  private render(): void {
    if (!this.dialog) {
      return;
    }

    this.dialog.replaceChildren();
    this.dialog.append(this.renderHeader(), this.renderToolbar(), this.renderStatus(), this.renderBody(), this.renderFooter());
  }

  private renderHeader(): HTMLElement {
    const header = document.createElement("div");
    header.className = "cbd-dialog-header";

    const titleWrap = document.createElement("div");
    const title = document.createElement("h2");
    title.id = "cbd-dialog-title";
    title.textContent = "Canvas Batch Downloader";
    const subtitle = document.createElement("p");
    subtitle.textContent = `Course ${this.courseId}`;
    titleWrap.append(title, subtitle);

    const close = document.createElement("button");
    close.type = "button";
    close.className = "cbd-icon-button";
    close.setAttribute("aria-label", "Close");
    close.textContent = "×";
    close.addEventListener("click", () => this.closeModal());

    header.append(titleWrap, close);
    return header;
  }

  private renderToolbar(): HTMLElement {
    const toolbar = document.createElement("div");
    toolbar.className = "cbd-toolbar";

    const search = document.createElement("input");
    search.className = "cbd-search";
    search.type = "search";
    search.placeholder = "Search files or folders";
    search.value = this.state.searchTerm;
    search.setAttribute("aria-label", "Search files or folders");
    search.addEventListener("input", () => {
      this.state.searchTerm = search.value;
      this.render();
    });

    const selectAll = button("Select all", () => this.selectFiles(this.visibleSelectableFiles()));
    const deselectAll = button("Deselect all", () => {
      this.state.selectedIds.clear();
      this.render();
    });
    const selectVisible = button("Select visible", () => this.selectFiles(this.visibleSelectableFiles()));

    const preserve = labeledCheckbox("Preserve folders", this.state.preserveFolderStructure, (checked) => {
      this.state.preserveFolderStructure = checked;
      this.render();
    });

    const modules = labeledCheckbox("Include Modules", this.state.includeModules, (checked) => {
      this.state.includeModules = checked;
      void this.loadFiles();
    });

    const pages = labeledCheckbox("Include Pages", this.state.includePages, (checked) => {
      this.state.includePages = checked;
      void this.loadFiles();
    });

    toolbar.append(search, selectAll, deselectAll, selectVisible, preserve, modules, pages);
    return toolbar;
  }

  private renderStatus(): HTMLElement {
    const status = document.createElement("div");
    status.className = "cbd-status";

    const selected = this.selectedFiles();
    const totalSize = selected.reduce((sum, file) => sum + (file.size ?? 0), 0);
    const summary = document.createElement("span");
    summary.textContent = `${this.state.status} ${selected.length} selected, approx. ${formatFileSize(totalSize)}.`;
    status.append(summary);

    if (this.state.loading) {
      const progress = document.createElement("span");
      progress.className = "cbd-spinner";
      progress.setAttribute("aria-label", "Loading");
      status.prepend(progress);
    }

    if (this.state.error) {
      const error = document.createElement("div");
      error.className = "cbd-error";
      error.textContent = this.state.error;
      status.append(error);
    }

    return status;
  }

  private renderBody(): HTMLElement {
    const body = document.createElement("div");
    body.className = "cbd-body";

    if (this.state.loading && !this.state.tree) {
      const loading = document.createElement("div");
      loading.className = "cbd-empty";
      loading.textContent = "Loading Canvas files...";
      body.append(loading);
      return body;
    }

    if (!this.state.tree || this.state.files.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cbd-empty";
      empty.textContent = "No downloadable course files were found.";
      body.append(empty);
      return body;
    }

    body.append(this.renderFolder(this.state.tree, true));
    const moduleFiles = this.filteredFiles().filter((file) => file.source === "modules");
    if (moduleFiles.length > 0) {
      const modules = document.createElement("section");
      modules.className = "cbd-module-section";
      const heading = document.createElement("h3");
      heading.textContent = "Module file references";
      modules.append(heading, ...moduleFiles.map((file) => this.renderFile(file)));
      body.append(modules);
    }

    const pageFiles = this.filteredFiles().filter((file) => file.source === "pages");
    if (pageFiles.length > 0) {
      const pages = document.createElement("section");
      pages.className = "cbd-module-section";
      const heading = document.createElement("h3");
      heading.textContent = "Page file links";
      pages.append(heading, ...pageFiles.map((file) => this.renderFile(file)));
      body.append(pages);
    }

    return body;
  }

  private renderFolder(folder: FolderNode, isRoot = false): HTMLElement {
    const section = document.createElement("section");
    section.className = "cbd-folder";

    const folderFiles = flattenFiles(folder).filter((file) => file.source === "files");
    const visibleFolderFiles = folderFiles.filter((file) => this.matchesSearch(file));
    if (!isRoot && visibleFolderFiles.length === 0) {
      return section;
    }

    const row = document.createElement("div");
    row.className = "cbd-folder-row";

    const expanded = this.state.expandedFolders.has(folder.id);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "cbd-folder-toggle";
    toggle.setAttribute("aria-label", expanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`);
    toggle.textContent = expanded ? "▾" : "▸";
    toggle.addEventListener("click", () => {
      if (expanded) {
        this.state.expandedFolders.delete(folder.id);
      } else {
        this.state.expandedFolders.add(folder.id);
      }
      this.render();
    });

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "cbd-checkbox";
    const selectable = visibleFolderFiles.filter((file) => file.selectable);
    checkbox.checked = selectable.length > 0 && selectable.every((file) => this.state.selectedIds.has(file.id));
    checkbox.indeterminate = selectable.some((file) => this.state.selectedIds.has(file.id)) && !checkbox.checked;
    checkbox.disabled = selectable.length === 0;
    checkbox.setAttribute("aria-label", `Select files in ${folder.name}`);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        this.selectFiles(selectable);
      } else {
        for (const file of selectable) {
          this.state.selectedIds.delete(file.id);
        }
        this.render();
      }
    });

    const name = document.createElement("span");
    name.className = "cbd-folder-name";
    name.textContent = isRoot ? "Course files" : folder.name;

    const count = document.createElement("span");
    count.className = "cbd-count";
    const selectedCount = selectable.filter((file) => this.state.selectedIds.has(file.id)).length;
    count.textContent = `${selectedCount}/${selectable.length} selected`;

    row.append(toggle, checkbox, name, count);
    section.append(row);

    if (expanded) {
      const children = document.createElement("div");
      children.className = "cbd-folder-children";
      for (const child of folder.folders) {
        const rendered = this.renderFolder(child);
        if (rendered.childElementCount > 0) {
          children.append(rendered);
        }
      }
      for (const file of folder.files.filter((candidate) => this.matchesSearch(candidate))) {
        children.append(this.renderFile(file));
      }
      section.append(children);
    }

    return section;
  }

  private renderFile(file: FileNode): HTMLElement {
    const row = document.createElement("div");
    row.className = "cbd-file-row";
    if (!file.selectable) {
      row.classList.add("cbd-file-row--disabled");
      if (file.disabledReason) {
        row.title = file.disabledReason;
      }
    }

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "cbd-checkbox";
    checkbox.checked = this.state.selectedIds.has(file.id);
    checkbox.disabled = !file.selectable;
    checkbox.setAttribute("aria-label", `Select ${file.displayName}`);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        this.state.selectedIds.add(file.id);
      } else {
        this.state.selectedIds.delete(file.id);
      }
      this.render();
    });

    const main = document.createElement("div");
    main.className = "cbd-file-main";
    const name = document.createElement("span");
    name.className = "cbd-file-name";
    name.textContent = file.displayName;
    const path = document.createElement("span");
    path.className = "cbd-file-path";
    path.textContent = file.folderPath.length > 0 ? file.folderPath.join(" / ") : "Course root";
    main.append(name, path);

    const meta = document.createElement("div");
    meta.className = "cbd-file-meta";
    const size = document.createElement("span");
    size.textContent = formatFileSize(file.size);
    const contentType = document.createElement("span");
    contentType.textContent = file.contentType ?? "Unknown type";
    meta.append(size, contentType);

    if (!file.selectable && file.disabledReason) {
      const reason = document.createElement("span");
      reason.className = "cbd-disabled-reason";
      reason.textContent = file.disabledReason;
      meta.append(reason);
    }

    row.append(checkbox, main, meta);
    return row;
  }

  private renderFooter(): HTMLElement {
    const footer = document.createElement("div");
    footer.className = "cbd-footer";

    const log = document.createElement("div");
    log.className = "cbd-download-log";
    log.setAttribute("aria-live", "polite");
    log.textContent = this.state.downloadLog.slice(-3).join(" ");

    const actions = document.createElement("div");
    actions.className = "cbd-footer-actions";

    const reload = button("Reload", () => void this.loadFiles());
    reload.disabled = this.state.loading;

    const cancel = button("Cancel", () => this.closeModal(), "secondary");
    const download = button("Download selected", () => void this.downloadSelected(), "primary");
    download.disabled = this.selectedFiles().length === 0 || Boolean(this.state.batchId);

    actions.append(reload, cancel, download);
    footer.append(log, actions);
    return footer;
  }

  private async downloadSelected(): Promise<void> {
    const files: DownloadableFile[] = this.selectedFiles().map((file) => ({
      id: file.id,
      displayName: file.displayName,
      originalFilename: file.originalFilename,
      downloadUrl: file.downloadUrl,
      folderPath: file.folderPath
    }));

    const message: ContentToBackgroundMessage = {
      type: "CBD_START_DOWNLOADS",
      payload: {
        courseId: this.courseId,
        canvasOrigin: this.canvasOrigin,
        files,
        preserveFolderStructure: this.state.preserveFolderStructure
      }
    };
    const response = (await chrome.runtime.sendMessage(message)) as DownloadStartResponse;

    if (!response.ok || !response.batchId) {
      this.state.error = response.error ?? "Could not start downloads.";
      this.render();
      return;
    }

    this.state.batchId = response.batchId;
    this.state.downloadLog = [`Queued ${files.length} download${files.length === 1 ? "" : "s"}.`];
    this.render();
  }

  private handleRuntimeMessage = (message: DownloadProgressMessage): void => {
    if (message.type !== "CBD_DOWNLOAD_PROGRESS") {
      return;
    }
    if (this.state.batchId && message.payload.batchId !== this.state.batchId) {
      return;
    }

    const { counts, status, fileName, error } = message.payload;
    this.state.downloadLog.push(progressLine(status, counts, fileName, error));
    this.state.status = `${counts.completed}/${counts.total} completed, ${counts.failed} failed, ${counts.canceled} canceled.`;

    if (counts.completed + counts.failed + counts.canceled >= counts.total) {
      this.state.batchId = null;
    }

    this.render();
  };

  private handleDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      this.closeModal();
      return;
    }
    if (event.key !== "Tab" || !this.dialog) {
      return;
    }

    const focusable = getFocusableElements(this.dialog);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  private filteredFiles(): FileNode[] {
    return this.state.files.filter((file) => this.matchesSearch(file));
  }

  private visibleSelectableFiles(): FileNode[] {
    return this.filteredFiles().filter((file) => file.selectable);
  }

  private selectedFiles(): FileNode[] {
    return this.state.files.filter((file) => this.state.selectedIds.has(file.id) && file.selectable);
  }

  private selectFiles(files: FileNode[]): void {
    for (const file of files) {
      if (file.selectable) {
        this.state.selectedIds.add(file.id);
      }
    }
    this.render();
  }

  private matchesSearch(file: FileNode): boolean {
    const term = this.state.searchTerm.trim().toLowerCase();
    if (!term) {
      return true;
    }
    const haystack = `${file.displayName} ${file.originalFilename} ${file.folderPath.join(" ")}`.toLowerCase();
    return haystack.includes(term);
  }
}

function button(label: string, onClick: () => void, variant: "primary" | "secondary" | "plain" = "plain"): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = `cbd-button cbd-button--${variant}`;
  element.textContent = label;
  element.addEventListener("click", onClick);
  return element;
}

function labeledCheckbox(label: string, checked: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
  const wrapper = document.createElement("label");
  wrapper.className = "cbd-toggle";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  const text = document.createElement("span");
  text.textContent = label;
  wrapper.append(input, text);
  return wrapper;
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")
  ).filter((element) => !element.hasAttribute("disabled") && !element.getAttribute("aria-hidden"));
}

function progressLine(
  status: DownloadProgressMessage["payload"]["status"],
  counts: DownloadProgressMessage["payload"]["counts"],
  fileName?: string,
  error?: string
): string {
  const prefix = fileName ? `${fileName}: ` : "";
  if (status === "failed") {
    return `${prefix}${error ?? "Download failed."}`;
  }
  if (status === "completed") {
    return `${prefix}completed (${counts.completed}/${counts.total}).`;
  }
  if (status === "started") {
    return `${prefix}started.`;
  }
  if (status === "canceled") {
    return "Downloads canceled.";
  }
  return `Queued ${counts.total} download${counts.total === 1 ? "" : "s"}.`;
}

function mergeFiles(files: FileNode[], moduleFiles: FileNode[]): FileNode[] {
  const existing = new Set(files.map((file) => file.id));
  return [...files, ...moduleFiles.filter((file) => !existing.has(file.id))];
}

function isLikelyModulesPage(): boolean {
  if (/(?:^|\/)modules(?:\/|$)/i.test(window.location.pathname)) {
    return true;
  }

  if (document.querySelector(".context_module, [data-module-id], .ig-list")) {
    return true;
  }

  const breadcrumb = document.querySelector("#breadcrumbs, .ic-app-crumbs, nav[aria-label='breadcrumbs']");
  return /\bmodules\b/i.test(breadcrumb?.textContent ?? "");
}
