import { formatFileSize } from "./format";
import { createFlatFolderTree, flattenFiles } from "./fileModel";
import { listModuleFiles, listModulesWithItems, listVisibleModuleFilesFromPage } from "./moduleFiles";
import {
  listLinkedCanvasPageFilesFromVisiblePage,
  listModulePageFiles,
  listPageFiles,
  listVisiblePageFilesFromPage
} from "./pageFiles";
import type { CanvasApi } from "./canvasApi";
import type {
  CanvasModule,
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

type LoadProgress = {
  completed: number;
  total: number;
  label: string;
};

type DownloadPhase = "idle" | "starting" | "running" | "canceling" | "complete";
type DownloadCounts = DownloadProgressMessage["payload"]["counts"];
type ActiveDownload = NonNullable<DownloadProgressMessage["payload"]["active"]>;

type DownloadViewState = {
  batchId: string | null;
  phase: DownloadPhase;
  counts: DownloadCounts;
  active: ActiveDownload | null;
  bytes: DownloadProgressMessage["payload"]["bytes"];
  recent: string[];
  folderOpened: boolean;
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
  openFolderWhenComplete: boolean;
  loading: boolean;
  loadProgress: LoadProgress | null;
  status: string;
  error: string | null;
  download: DownloadViewState;
};

type ScrollPosition = {
  top: number;
  left: number;
};

type FocusState = {
  key: string;
  start: number | null;
  end: number | null;
};

type LoadResult<T> = {
  value: T | null;
  warnings: string[];
};

type IconName =
  | "activity"
  | "check"
  | "chevron-down"
  | "chevron-right"
  | "close"
  | "download"
  | "file"
  | "folder"
  | "refresh"
  | "search"
  | "warning"
  | "x";

const EMPTY_COUNTS: DownloadCounts = {
  queued: 0,
  started: 0,
  completed: 0,
  failed: 0,
  canceled: 0,
  total: 0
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
  private renderFrame: number | null = null;
  private interactionCleanup: (() => void) | null = null;
  private readonly folderFileCache = new Map<string, FileNode[]>();
  private readonly searchIndex = new Map<string, string>();
  private readonly state: RenderState = {
    tree: null,
    files: [],
    selectedIds: new Set(),
    expandedFolders: new Set(["root"]),
    searchTerm: "",
    preserveFolderStructure: true,
    includeModules: false,
    includePages: true,
    openFolderWhenComplete: false,
    loading: false,
    loadProgress: null,
    status: "Ready to discover course files.",
    error: null,
    download: {
      batchId: null,
      phase: "idle",
      counts: { ...EMPTY_COUNTS },
      active: null,
      bytes: { received: 0, total: 0, speedBytesPerSecond: 0 },
      recent: [],
      folderOpened: false
    }
  };

  constructor(options: UiOptions) {
    this.api = options.api;
    this.courseId = options.courseId;
    this.canvasOrigin = options.canvasOrigin;
    this.state.includeModules = isLikelyModulesPage();
    chrome.runtime.onMessage.addListener(this.handleRuntimeMessage);
  }

  ensureEntryPoint(): void {
    if (!document.body || document.querySelector(".cbd-entry-button")) {
      return;
    }

    this.entryButton = document.createElement("button");
    this.entryButton.type = "button";
    this.entryButton.className = "cbd-entry-button";
    this.entryButton.append(svgIcon("download"), textSpan("Batch download files"));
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
    window.addEventListener("resize", this.handleViewportResize);

    this.render();
    this.dialog.focus();
    if (!this.state.tree) {
      void this.loadFiles();
    }
  }

  private closeModal(): void {
    if (isDownloadActive(this.state.download.phase) && this.state.download.batchId) {
      chrome.runtime.sendMessage({ type: "CBD_CANCEL_DOWNLOADS", payload: { batchId: this.state.download.batchId } });
    }
    this.abortController?.abort();
    this.interactionCleanup?.();
    this.interactionCleanup = null;
    if (this.renderFrame !== null) {
      cancelAnimationFrame(this.renderFrame);
      this.renderFrame = null;
    }
    this.modalRoot?.remove();
    this.modalRoot = null;
    this.dialog = null;
    document.removeEventListener("keydown", this.handleDocumentKeydown);
    window.removeEventListener("resize", this.handleViewportResize);
    this.previouslyFocused?.focus();
  }

  private async loadFiles(): Promise<void> {
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;
    const { signal } = controller;
    this.state.loading = true;
    this.state.error = null;

    const visibleModuleFiles = listVisibleModuleFilesFromPage(this.courseId, this.canvasOrigin, document);
    const visiblePageFiles = listVisiblePageFilesFromPage(this.courseId, this.canvasOrigin, document);
    if (visibleModuleFiles.length > 0 && !this.state.includeModules) {
      this.state.includeModules = true;
    }

    const includeModules = this.state.includeModules;
    const includePages = this.state.includePages;
    const retainedCourseFiles = this.state.files.filter((file) => file.source === "files");
    let immediateFiles = retainedCourseFiles;
    if (includeModules) {
      immediateFiles = mergeFiles(immediateFiles, visibleModuleFiles);
    }
    if (includePages) {
      immediateFiles = mergeFiles(immediateFiles, visiblePageFiles);
    }
    this.setFiles(immediateFiles);
    this.state.tree = this.state.tree ?? createFlatFolderTree(retainedCourseFiles);

    const totalStages = 1 + (includeModules || includePages ? 1 : 0) + (includeModules ? 1 : 0) + (includePages ? 2 : 0);
    this.state.loadProgress = { completed: 0, total: totalStages, label: "Scanning visible course links" };
    this.state.status = this.state.files.length > 0 ? `${this.state.files.length} files available while Canvas is scanned.` : this.loadingStatus();
    this.render();

    const warnings: string[] = [];
    const courseFilesPromise = resolveLoadResult(this.api.crawlFilesWithFallback(signal), "Canvas course Files API was unavailable.");
    const modulesPromise: Promise<LoadResult<CanvasModule[]>> =
      includeModules || includePages
        ? resolveLoadResult(listModulesWithItems(this.api, signal), "Canvas Modules API was unavailable.")
        : emptyLoadResult<CanvasModule[]>(null);
    const moduleFilesPromise: Promise<LoadResult<FileNode[]>> = includeModules
      ? modulesPromise.then((result) =>
          result.value
            ? resolveLoadResult(listModuleFiles(this.api, signal, result.value), "Canvas Modules API was unavailable.")
            : emptyLoadResult<FileNode[]>([])
        )
      : emptyLoadResult<FileNode[]>([]);
    const modulePageFilesPromise: Promise<LoadResult<FileNode[]>> = includePages
      ? modulesPromise.then((result) =>
          result.value
            ? resolveLoadResult(listModulePageFiles(this.api, signal, result.value), "Canvas module pages were unavailable.")
            : emptyLoadResult<FileNode[]>([])
        )
      : emptyLoadResult<FileNode[]>([]);
    const pageFilesPromise: Promise<LoadResult<FileNode[]>> = includePages
      ? resolveLoadResult(listPageFiles(this.api, signal), "Canvas Pages API was unavailable.")
      : emptyLoadResult<FileNode[]>([]);

    const stages: Promise<unknown>[] = [
      this.trackLoadStage(signal, courseFilesPromise, "Loading course folders", warnings, (tree) => {
        if (!tree) {
          return;
        }
        this.state.tree = tree;
        this.state.expandedFolders.add(tree.id);
        for (const child of tree.folders) {
          this.state.expandedFolders.add(child.id);
        }
        const linkedFiles = this.state.files.filter((file) => file.source !== "files");
        this.setFiles(mergeFiles(flattenFiles(tree), linkedFiles));
      })
    ];

    if (includeModules || includePages) {
      stages.push(this.trackLoadStage(signal, modulesPromise, "Reading module structure", warnings));
    }
    if (includeModules) {
      stages.push(
        this.trackLoadStage(signal, moduleFilesPromise, "Resolving module files", warnings, (files) => {
          this.setFiles(mergeFiles(this.state.files, files ?? []));
          if ((files ?? []).filter((file) => file.source === "modules").length === 0) {
            this.setFiles(mergeFiles(this.state.files, visibleModuleFiles));
          }
        })
      );
    }
    if (includePages) {
      stages.push(
        this.trackLoadStage(signal, modulePageFilesPromise, "Scanning module pages", warnings, (files) => {
          this.setFiles(mergeFiles(this.state.files, files ?? []));
        }),
        this.trackLoadStage(signal, pageFilesPromise, "Scanning course pages", warnings, (files) => {
          this.setFiles(mergeFiles(this.state.files, files ?? []));
        })
      );
    }

    await Promise.all(stages);
    if (!this.isActiveLoad(signal)) {
      return;
    }

    if (includePages && this.state.files.filter((file) => file.source === "pages").length === 0) {
      if (this.state.loadProgress) {
        this.state.loadProgress.total += 1;
      }
      const linkedPagePromise = resolveLoadResult(
        listLinkedCanvasPageFilesFromVisiblePage(this.courseId, this.canvasOrigin, document, signal),
        "Visible Canvas page links could not be scanned."
      );
      await this.trackLoadStage(signal, linkedPagePromise, "Checking linked visible pages", warnings, (files) => {
        this.setFiles(mergeFiles(this.state.files, files ?? []));
      });
    }
    if (!this.isActiveLoad(signal)) {
      return;
    }

    this.state.selectedIds = new Set(
      [...this.state.selectedIds].filter((id) => this.state.files.some((file) => file.id === id && file.selectable))
    );
    this.state.loading = false;
    this.state.loadProgress = null;
    const uniqueWarnings = [...new Set(warnings)];
    if (this.state.files.length > 0) {
      this.state.error = null;
      const warningSuffix = uniqueWarnings.length > 0 ? " Some Canvas sources were unavailable; accessible links are still shown." : "";
      this.state.status = `${this.state.files.length} file${this.state.files.length === 1 ? "" : "s"} ready.${warningSuffix}`;
    } else {
      this.state.status = "No files were discovered.";
      this.state.error = uniqueWarnings[0] ?? "No downloadable course files were found.";
    }
    this.render();
  }

  private async trackLoadStage<T>(
    signal: AbortSignal,
    promise: Promise<LoadResult<T>>,
    label: string,
    warnings: string[],
    apply?: (value: T | null) => void
  ): Promise<LoadResult<T>> {
    const result = await promise;
    if (!this.isActiveLoad(signal)) {
      return result;
    }
    warnings.push(...result.warnings);
    apply?.(result.value);
    if (this.state.loadProgress) {
      this.state.loadProgress.completed = Math.min(this.state.loadProgress.total, this.state.loadProgress.completed + 1);
      this.state.loadProgress.label = label;
    }
    this.state.status = this.state.files.length > 0 ? `${this.state.files.length} files found so far.` : this.loadingStatus();
    this.render();
    return result;
  }

  private setFiles(files: FileNode[]): void {
    this.state.files = files;
    this.searchIndex.clear();
    for (const file of files) {
      this.searchIndex.set(file.id, `${file.displayName} ${file.originalFilename} ${file.folderPath.join(" ")}`.toLowerCase());
    }
  }

  private render(): void {
    if (!this.dialog) {
      return;
    }

    const bodyScrollPosition = getBodyScrollPosition(this.dialog);
    const focusState = captureFocusState(this.dialog);
    this.folderFileCache.clear();
    this.dialog.replaceChildren();
    this.dialog.append(this.renderHeader(), this.renderToolbar(), this.renderWorkspace(), this.renderFooter(), this.renderResizeHandle());
    restoreBodyScrollPosition(this.dialog, bodyScrollPosition);
    restoreFocusState(this.dialog, focusState);
  }

  private scheduleRender(): void {
    if (this.renderFrame !== null) {
      return;
    }
    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = null;
      this.render();
    });
  }

  private renderHeader(): HTMLElement {
    const header = document.createElement("header");
    header.className = "cbd-dialog-header";
    header.addEventListener("pointerdown", (event) => this.startDragging(event));

    const titleWrap = document.createElement("div");
    titleWrap.className = "cbd-title-wrap";
    const brand = document.createElement("span");
    brand.className = "cbd-brand-mark";
    brand.append(svgIcon("download"));
    const title = document.createElement("h2");
    title.id = "cbd-dialog-title";
    title.textContent = "Canvas Batch Downloader";
    const divider = document.createElement("span");
    divider.className = "cbd-title-divider";
    const subtitle = document.createElement("p");
    subtitle.textContent = `Course ${this.courseId}`;
    titleWrap.append(brand, title, divider, subtitle);

    const grip = document.createElement("span");
    grip.className = "cbd-drag-grip";
    grip.setAttribute("aria-hidden", "true");

    const close = iconButton("close", "Close", () => this.closeModal());
    close.dataset.cbdNoDrag = "true";

    header.append(titleWrap, grip, close);
    return header;
  }

  private renderToolbar(): HTMLElement {
    const toolbar = document.createElement("div");
    toolbar.className = "cbd-toolbar";

    const searchWrap = document.createElement("label");
    searchWrap.className = "cbd-search-wrap";
    searchWrap.append(svgIcon("search"));
    const search = document.createElement("input");
    search.className = "cbd-search";
    search.type = "search";
    search.placeholder = "Search files and folders...";
    search.value = this.state.searchTerm;
    search.setAttribute("aria-label", "Search files and folders");
    search.dataset.cbdFocus = "search";
    search.addEventListener("input", () => {
      this.state.searchTerm = search.value;
      this.scheduleRender();
    });
    searchWrap.append(search);

    const selectionActions = document.createElement("div");
    selectionActions.className = "cbd-toolbar-actions";
    const selectAll = button("Select all", () => this.selectFiles(this.visibleSelectableFiles()), "plain", "check");
    const clear = button(
      "Clear",
      () => {
        this.state.selectedIds.clear();
        this.render();
      },
      "plain",
      "x"
    );
    selectionActions.append(selectAll, clear);

    const toggles = document.createElement("div");
    toggles.className = "cbd-toolbar-toggles";
    const preserve = labeledSwitch("Preserve folders", this.state.preserveFolderStructure, (checked) => {
      this.state.preserveFolderStructure = checked;
    });
    const modules = labeledSwitch("Modules", this.state.includeModules, (checked) => {
      this.state.includeModules = checked;
      void this.loadFiles();
    });
    const pages = labeledSwitch("Pages", this.state.includePages, (checked) => {
      this.state.includePages = checked;
      void this.loadFiles();
    });
    toggles.append(preserve, modules, pages);

    toolbar.append(searchWrap, selectionActions, toggles);
    return toolbar;
  }

  private renderWorkspace(): HTMLElement {
    const workspace = document.createElement("main");
    workspace.className = "cbd-workspace";

    const filePane = document.createElement("section");
    filePane.className = "cbd-file-pane";
    filePane.setAttribute("aria-label", "Course files");
    filePane.append(this.renderBody(), this.renderStatus());

    workspace.append(filePane, this.renderDownloadProgress());
    return workspace;
  }

  private renderStatus(): HTMLElement {
    const status = document.createElement("div");
    status.className = "cbd-status";
    status.setAttribute("aria-live", "polite");

    const selected = this.selectedFiles();
    const totalSize = selected.reduce((sum, file) => sum + (file.size ?? 0), 0);
    const summary = document.createElement("span");
    summary.className = "cbd-status-summary";
    summary.textContent = `${selected.length} selected · ${formatFileSize(totalSize)}`;
    const detail = document.createElement("span");
    detail.className = "cbd-status-detail";
    detail.textContent = this.state.status;
    status.append(summary, detail);

    if (this.state.loadProgress) {
      const progress = document.createElement("div");
      progress.className = "cbd-load-progress";
      progress.setAttribute("role", "progressbar");
      progress.setAttribute("aria-label", this.state.loadProgress.label);
      progress.setAttribute("aria-valuemin", "0");
      progress.setAttribute("aria-valuemax", String(this.state.loadProgress.total));
      progress.setAttribute("aria-valuenow", String(this.state.loadProgress.completed));
      const fill = document.createElement("span");
      fill.style.width = `${(this.state.loadProgress.completed / Math.max(this.state.loadProgress.total, 1)) * 100}%`;
      progress.append(fill);
      status.append(progress);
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

    const header = document.createElement("div");
    header.className = "cbd-list-header cbd-list-grid";
    const selectAll = document.createElement("input");
    selectAll.type = "checkbox";
    selectAll.className = "cbd-checkbox";
    const selectable = this.visibleSelectableFiles();
    selectAll.checked = selectable.length > 0 && selectable.every((file) => this.state.selectedIds.has(file.id));
    selectAll.indeterminate = selectable.some((file) => this.state.selectedIds.has(file.id)) && !selectAll.checked;
    selectAll.disabled = selectable.length === 0;
    selectAll.setAttribute("aria-label", "Select all visible files");
    selectAll.addEventListener("change", () => {
      if (selectAll.checked) {
        this.selectFiles(selectable);
      } else {
        for (const file of selectable) {
          this.state.selectedIds.delete(file.id);
        }
        this.render();
      }
    });
    header.append(selectAll, textSpan("Name"), textSpan("Path"), textSpan("Size"), textSpan("Type"));
    body.append(header);

    const rows = document.createElement("div");
    rows.className = "cbd-list-rows";
    if (this.state.files.length === 0 && this.state.loading) {
      rows.append(this.renderSkeleton());
    } else if (!this.state.tree || this.state.files.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cbd-empty";
      empty.append(svgIcon("search"), textSpan("No downloadable course files were found."));
      rows.append(empty);
    } else {
      const renderedRoot = this.renderFolder(this.state.tree, true, 0);
      if (renderedRoot.childElementCount > 0) {
        rows.append(renderedRoot);
      }
      this.appendSourceSection(rows, "Module file references", "modules");
      this.appendSourceSection(rows, "Page file links", "pages");
    }
    body.append(rows);
    return body;
  }

  private renderSkeleton(): HTMLElement {
    const skeleton = document.createElement("div");
    skeleton.className = "cbd-skeleton";
    for (let index = 0; index < 7; index += 1) {
      const row = document.createElement("div");
      row.className = "cbd-skeleton-row";
      row.style.setProperty("--cbd-skeleton-delay", `${index * 55}ms`);
      row.append(document.createElement("span"), document.createElement("span"), document.createElement("span"));
      skeleton.append(row);
    }
    return skeleton;
  }

  private appendSourceSection(root: HTMLElement, headingText: string, source: FileNode["source"]): void {
    const files = this.filteredFiles().filter((file) => file.source === source);
    if (files.length === 0) {
      return;
    }
    const section = document.createElement("section");
    section.className = "cbd-source-section";
    const heading = document.createElement("h3");
    heading.textContent = headingText;
    section.append(heading, ...files.map((file) => this.renderFile(file, 0)));
    root.append(section);
  }

  private renderFolder(folder: FolderNode, isRoot = false, depth = 0): HTMLElement {
    const section = document.createElement("section");
    section.className = "cbd-folder";

    const folderFiles = this.filesInFolder(folder).filter((file) => file.source === "files");
    const visibleFolderFiles = folderFiles.filter((file) => this.matchesSearch(file));
    if (!isRoot && visibleFolderFiles.length === 0) {
      return section;
    }

    const row = document.createElement("div");
    row.className = "cbd-folder-row cbd-list-grid";
    const expanded = this.state.expandedFolders.has(folder.id) || this.state.searchTerm.trim().length > 0;
    const selectable = visibleFolderFiles.filter((file) => file.selectable);

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "cbd-checkbox";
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

    const name = document.createElement("div");
    name.className = "cbd-name-cell cbd-folder-name";
    name.style.setProperty("--cbd-depth", String(depth));
    const toggle = iconButton(expanded ? "chevron-down" : "chevron-right", expanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`, () => {
      if (expanded) {
        this.state.expandedFolders.delete(folder.id);
      } else {
        this.state.expandedFolders.add(folder.id);
      }
      this.render();
    });
    toggle.classList.add("cbd-folder-toggle");
    name.append(toggle, svgIcon("folder"), textSpan(isRoot ? "Course files" : folder.name));

    const path = textSpan(isRoot ? "/" : `/${folder.path.join("/")}`, "cbd-path-cell");
    const count = textSpan(`${selectable.length} file${selectable.length === 1 ? "" : "s"}`, "cbd-size-cell");
    const type = textSpan("Folder", "cbd-type-cell");
    row.append(checkbox, name, path, count, type);
    section.append(row);

    if (expanded) {
      const children = document.createElement("div");
      children.className = "cbd-folder-children";
      for (const child of folder.folders) {
        const rendered = this.renderFolder(child, false, depth + 1);
        if (rendered.childElementCount > 0) {
          children.append(rendered);
        }
      }
      for (const file of folder.files.filter((candidate) => this.matchesSearch(candidate))) {
        children.append(this.renderFile(file, depth + 1));
      }
      section.append(children);
    }

    return section;
  }

  private renderFile(file: FileNode, depth: number): HTMLElement {
    const row = document.createElement("div");
    row.className = "cbd-file-row cbd-list-grid";
    if (!file.selectable) {
      row.classList.add("cbd-file-row--disabled");
      if (file.disabledReason) {
        row.title = file.disabledReason;
      }
    }
    if (this.state.download.active?.fileId === file.id) {
      row.classList.add("cbd-file-row--active");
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

    const name = document.createElement("div");
    name.className = "cbd-name-cell cbd-file-name";
    name.style.setProperty("--cbd-depth", String(depth));
    if (this.state.download.active?.fileId === file.id) {
      name.append(svgIcon("activity"));
    } else {
      name.append(svgIcon("file"));
    }
    name.append(textSpan(file.displayName));

    const path = textSpan(file.folderPath.length > 0 ? `/${file.folderPath.join("/")}` : "/Course root", "cbd-path-cell");
    const size = textSpan(formatFileSize(file.size), "cbd-size-cell");
    const type = textSpan(friendlyFileType(file), "cbd-type-cell");
    if (!file.selectable && file.disabledReason) {
      name.append(textSpan(file.disabledReason, "cbd-disabled-reason"));
    }
    row.append(checkbox, name, path, size, type);
    return row;
  }

  private renderDownloadProgress(): HTMLElement {
    const panel = document.createElement("aside");
    panel.className = "cbd-progress-panel";
    panel.setAttribute("aria-label", "Download progress");

    const heading = document.createElement("h3");
    heading.textContent = "Download Progress";
    const percent = calculateDownloadPercent(this.state.download.counts, this.state.download.active);
    const ring = document.createElement("div");
    ring.className = "cbd-progress-ring";
    ring.style.setProperty("--cbd-progress", `${percent * 3.6}deg`);
    ring.setAttribute("role", "progressbar");
    ring.setAttribute("aria-valuemin", "0");
    ring.setAttribute("aria-valuemax", "100");
    ring.setAttribute("aria-valuenow", String(percent));
    const ringInner = document.createElement("span");
    ringInner.textContent = `${percent}%`;
    ring.append(ringInner);

    const handled = handledDownloads(this.state.download.counts);
    const summary = document.createElement("p");
    summary.className = "cbd-progress-summary";
    if (this.state.download.phase === "idle") {
      summary.textContent = `${this.selectedFiles().length} files ready`;
    } else if (this.state.download.phase === "complete") {
      summary.textContent = `${handled} of ${this.state.download.counts.total} processed`;
    } else {
      summary.textContent = `${handled} of ${this.state.download.counts.total} complete`;
    }

    const overview = document.createElement("div");
    overview.className = "cbd-progress-overview";
    overview.append(ring, summary);

    const metrics = document.createElement("div");
    metrics.className = "cbd-progress-metrics";
    metrics.append(
      progressMetric("check", this.state.download.counts.completed, "Completed", "success"),
      progressMetric("activity", this.state.download.counts.queued, "Queued", "warning"),
      progressMetric("warning", this.state.download.counts.failed, "Failed", "danger")
    );

    const current = document.createElement("div");
    current.className = "cbd-current-download";
    if (this.state.download.active) {
      const active = this.state.download.active;
      const activePercent = calculateActivePercent(active);
      current.append(textSpan("Currently downloading", "cbd-current-label"), textSpan(active.fileName, "cbd-current-name"));
      const bar = document.createElement("div");
      bar.className = "cbd-current-bar";
      const fill = document.createElement("span");
      fill.style.width = `${activePercent}%`;
      bar.append(fill);
      const transfer = document.createElement("div");
      transfer.className = "cbd-current-transfer";
      transfer.append(
        textSpan(`${formatFileSize(active.bytesReceived)} of ${formatFileSize(active.totalBytes)}`),
        textSpan(formatTransferSpeed(active.speedBytesPerSecond))
      );
      current.append(bar, transfer);
    } else {
      current.append(
        textSpan(this.state.download.phase === "complete" ? "Batch complete" : "Choose files to begin", "cbd-current-label"),
        textSpan(this.state.download.recent.at(-1) ?? "Progress and transfer speed will appear here.", "cbd-current-empty")
      );
    }

    const activity = document.createElement("div");
    activity.className = "cbd-recent-activity";
    const activityTitle = document.createElement("h4");
    activityTitle.textContent = "Recent activity";
    activity.append(activityTitle);
    const recentItems = this.state.download.recent.slice(-4).reverse();
    if (recentItems.length === 0) {
      activity.append(textSpan("No downloads started yet.", "cbd-activity-empty"));
    } else {
      for (const line of recentItems) {
        const item = document.createElement("p");
        item.append(svgIcon(line.includes("failed") ? "warning" : line.includes("completed") ? "check" : "activity"), textSpan(line));
        activity.append(item);
      }
    }

    const openFolder = labeledCheckbox("Open folder when finished", this.state.openFolderWhenComplete, (checked) => {
      this.state.openFolderWhenComplete = checked;
    });
    openFolder.classList.add("cbd-open-folder");
    openFolder.querySelector("input")!.disabled = isDownloadActive(this.state.download.phase);
    if (this.state.download.folderOpened) {
      openFolder.append(textSpan("Opened", "cbd-opened-note"));
    }

    panel.append(heading, overview, metrics, current, activity, openFolder);
    return panel;
  }

  private renderFooter(): HTMLElement {
    const footer = document.createElement("footer");
    footer.className = "cbd-footer";

    const reload = button("Reload", () => void this.loadFiles(), "plain", "refresh");
    reload.disabled = this.state.loading || isDownloadActive(this.state.download.phase);

    const actions = document.createElement("div");
    actions.className = "cbd-footer-actions";
    const cancel = button(
      isDownloadActive(this.state.download.phase) ? "Cancel downloads" : "Cancel",
      () => (isDownloadActive(this.state.download.phase) ? void this.cancelDownloads() : this.closeModal()),
      "secondary"
    );
    const selectedCount = this.selectedFiles().length;
    const download = button(
      selectedCount > 0 ? `Download ${selectedCount} file${selectedCount === 1 ? "" : "s"}` : "Download selected",
      () => void this.downloadSelected(),
      "primary",
      "download"
    );
    download.disabled = selectedCount === 0 || isDownloadActive(this.state.download.phase);

    actions.append(cancel, download);
    footer.append(reload, actions);
    return footer;
  }

  private renderResizeHandle(): HTMLElement {
    const handle = document.createElement("div");
    handle.className = "cbd-resize-handle";
    handle.tabIndex = 0;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-label", "Resize download window");
    handle.addEventListener("pointerdown", (event) => this.startResizing(event));
    handle.addEventListener("keydown", (event) => this.resizeWithKeyboard(event));
    return handle;
  }

  private async downloadSelected(): Promise<void> {
    const files: DownloadableFile[] = this.selectedFiles().map((file) => ({
      id: file.id,
      displayName: file.displayName,
      originalFilename: file.originalFilename,
      downloadUrl: file.downloadUrl,
      folderPath: file.folderPath
    }));
    if (files.length === 0) {
      return;
    }

    this.state.error = null;
    this.state.download = {
      batchId: null,
      phase: "starting",
      counts: { ...EMPTY_COUNTS, queued: files.length, total: files.length },
      active: null,
      bytes: { received: 0, total: 0, speedBytesPerSecond: 0 },
      recent: [`Queued ${files.length} download${files.length === 1 ? "" : "s"}.`],
      folderOpened: false
    };
    this.state.status = `Starting ${files.length} downloads.`;
    this.render();

    const message: ContentToBackgroundMessage = {
      type: "CBD_START_DOWNLOADS",
      payload: {
        courseId: this.courseId,
        canvasOrigin: this.canvasOrigin,
        files,
        preserveFolderStructure: this.state.preserveFolderStructure,
        openFolderWhenComplete: this.state.openFolderWhenComplete
      }
    };
    const response = (await chrome.runtime.sendMessage(message)) as DownloadStartResponse;

    if (!response.ok || !response.batchId) {
      this.state.download.phase = "idle";
      this.state.error = response.error ?? "Could not start downloads.";
      this.render();
      return;
    }

    this.state.download.batchId = response.batchId;
    this.state.download.phase = "running";
    this.render();
  }

  private async cancelDownloads(): Promise<void> {
    const batchId = this.state.download.batchId;
    if (!batchId) {
      return;
    }
    this.state.download.phase = "canceling";
    this.state.status = "Canceling active downloads...";
    this.render();
    await chrome.runtime.sendMessage({ type: "CBD_CANCEL_DOWNLOADS", payload: { batchId } } satisfies ContentToBackgroundMessage);
  }

  private handleRuntimeMessage = (message: DownloadProgressMessage): void => {
    if (message.type !== "CBD_DOWNLOAD_PROGRESS") {
      return;
    }
    if (this.state.download.batchId && message.payload.batchId !== this.state.download.batchId) {
      return;
    }

    const { counts, status, fileName, error, active, bytes, folderOpened } = message.payload;
    this.state.download.batchId = message.payload.batchId;
    this.state.download.counts = counts;
    this.state.download.active = active ?? null;
    this.state.download.bytes = bytes;
    this.state.download.folderOpened = folderOpened;
    if (status !== "progress") {
      this.state.download.recent.push(progressLine(status, counts, fileName, error));
      this.state.download.recent = this.state.download.recent.slice(-12);
    }

    const handled = handledDownloads(counts);
    if (counts.total > 0 && handled >= counts.total) {
      this.state.download.phase = "complete";
      this.state.download.active = null;
      this.state.status = `${counts.completed} completed, ${counts.failed} failed, ${counts.canceled} canceled.`;
    } else if (this.state.download.phase !== "canceling") {
      this.state.download.phase = "running";
      this.state.status = `${counts.completed} completed · ${counts.queued} queued · ${Math.max(0, counts.started - handled)} active.`;
    }

    this.scheduleRender();
  };

  private startDragging(event: PointerEvent): void {
    if (event.button !== 0 || !this.dialog || (event.target as HTMLElement).closest("[data-cbd-no-drag='true']")) {
      return;
    }
    event.preventDefault();
    const dialog = this.dialog;
    const rect = this.anchorDialogToPixels();
    const startX = event.clientX;
    const startY = event.clientY;
    dialog.classList.add("cbd-dialog--interacting");

    const move = (moveEvent: PointerEvent): void => {
      const next = clampDialogRect(
        { left: rect.left + moveEvent.clientX - startX, top: rect.top + moveEvent.clientY - startY, width: rect.width, height: rect.height },
        window.innerWidth,
        window.innerHeight
      );
      dialog.style.left = `${next.left}px`;
      dialog.style.top = `${next.top}px`;
    };
    this.bindPointerInteraction(move);
  }

  private startResizing(event: PointerEvent): void {
    if (event.button !== 0 || !this.dialog) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const dialog = this.dialog;
    const rect = this.anchorDialogToPixels();
    const startX = event.clientX;
    const startY = event.clientY;
    dialog.classList.add("cbd-dialog--interacting");

    const move = (moveEvent: PointerEvent): void => {
      const next = clampDialogRect(
        { left: rect.left, top: rect.top, width: rect.width + moveEvent.clientX - startX, height: rect.height + moveEvent.clientY - startY },
        window.innerWidth,
        window.innerHeight
      );
      dialog.style.width = `${next.width}px`;
      dialog.style.height = `${next.height}px`;
      dialog.style.left = `${next.left}px`;
      dialog.style.top = `${next.top}px`;
    };
    this.bindPointerInteraction(move);
  }

  private bindPointerInteraction(move: (event: PointerEvent) => void): void {
    this.interactionCleanup?.();
    const stop = (): void => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", stop);
      document.removeEventListener("pointercancel", stop);
      this.dialog?.classList.remove("cbd-dialog--interacting");
      this.interactionCleanup = null;
    };
    this.interactionCleanup = stop;
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", stop, { once: true });
    document.addEventListener("pointercancel", stop, { once: true });
  }

  private resizeWithKeyboard(event: KeyboardEvent): void {
    if (!this.dialog || !["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(event.key)) {
      return;
    }
    event.preventDefault();
    const step = event.shiftKey ? 32 : 12;
    const rect = this.anchorDialogToPixels();
    const widthDelta = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
    const heightDelta = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
    const next = clampDialogRect(
      { left: rect.left, top: rect.top, width: rect.width + widthDelta, height: rect.height + heightDelta },
      window.innerWidth,
      window.innerHeight
    );
    this.dialog.style.width = `${next.width}px`;
    this.dialog.style.height = `${next.height}px`;
    this.dialog.style.left = `${next.left}px`;
    this.dialog.style.top = `${next.top}px`;
  }

  private anchorDialogToPixels(): DOMRect {
    const dialog = this.dialog;
    if (!dialog) {
      return new DOMRect();
    }
    const rect = dialog.getBoundingClientRect();
    dialog.style.animation = "none";
    dialog.style.transform = "none";
    dialog.style.left = `${rect.left}px`;
    dialog.style.top = `${rect.top}px`;
    dialog.style.width = `${rect.width}px`;
    dialog.style.height = `${rect.height}px`;
    return rect;
  }

  private handleViewportResize = (): void => {
    if (!this.dialog || !this.dialog.style.left) {
      return;
    }
    const rect = this.dialog.getBoundingClientRect();
    const next = clampDialogRect(rect, window.innerWidth, window.innerHeight);
    this.dialog.style.left = `${next.left}px`;
    this.dialog.style.top = `${next.top}px`;
    this.dialog.style.width = `${next.width}px`;
    this.dialog.style.height = `${next.height}px`;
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

  private filesInFolder(folder: FolderNode): FileNode[] {
    const cached = this.folderFileCache.get(folder.id);
    if (cached) {
      return cached;
    }
    const files = flattenFiles(folder);
    this.folderFileCache.set(folder.id, files);
    return files;
  }

  private loadingStatus(): string {
    const sources = ["folders"];
    if (this.state.includeModules) {
      sources.push("modules");
    }
    if (this.state.includePages) {
      sources.push("page links");
    }
    return `Loading ${sources.join(", ")}...`;
  }

  private isActiveLoad(signal: AbortSignal): boolean {
    return this.abortController?.signal === signal && !signal.aborted;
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
    return !term || (this.searchIndex.get(file.id) ?? "").includes(term);
  }
}

function button(
  label: string,
  onClick: () => void,
  variant: "primary" | "secondary" | "plain" = "plain",
  iconName?: IconName
): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = `cbd-button cbd-button--${variant}`;
  if (iconName) {
    element.append(svgIcon(iconName));
  }
  element.append(textSpan(label));
  element.addEventListener("click", onClick);
  return element;
}

function iconButton(iconName: IconName, label: string, onClick: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "cbd-icon-button";
  element.setAttribute("aria-label", label);
  element.title = label;
  element.append(svgIcon(iconName));
  element.addEventListener("click", onClick);
  return element;
}

function labeledSwitch(label: string, checked: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
  const wrapper = document.createElement("label");
  wrapper.className = "cbd-switch";
  const text = textSpan(label);
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  const track = document.createElement("span");
  track.className = "cbd-switch-track";
  track.setAttribute("aria-hidden", "true");
  wrapper.append(text, input, track);
  return wrapper;
}

function labeledCheckbox(label: string, checked: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
  const wrapper = document.createElement("label");
  wrapper.className = "cbd-toggle";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  wrapper.append(input, textSpan(label));
  return wrapper;
}

function progressMetric(iconName: IconName, value: number, label: string, tone: string): HTMLElement {
  const metric = document.createElement("div");
  metric.className = `cbd-progress-metric cbd-progress-metric--${tone}`;
  metric.append(svgIcon(iconName));
  const copy = document.createElement("span");
  copy.append(textSpan(String(value), "cbd-metric-value"), textSpan(label, "cbd-metric-label"));
  metric.append(copy);
  return metric;
}

function textSpan(text: string, className?: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.textContent = text;
  if (className) {
    span.className = className;
  }
  return span;
}

function svgIcon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("cbd-icon");
  const definitions: Record<IconName, string[]> = {
    activity: ["M4 17h3v3H4z", "M10.5 11h3v9h-3z", "M17 5h3v15h-3z"],
    check: ["M20 6 9 17l-5-5"],
    "chevron-down": ["m6 9 6 6 6-6"],
    "chevron-right": ["m9 18 6-6-6-6"],
    close: ["M18 6 6 18", "m6 6 12 12"],
    download: ["M12 3v12", "m7 10 5 5 5-5", "M5 21h14"],
    file: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6", "M8 13h8", "M8 17h6"],
    folder: ["M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
    refresh: ["M20 6v5h-5", "M4 18v-5h5", "M18.5 9A7 7 0 0 0 6 6.5L4 11", "M5.5 15A7 7 0 0 0 18 17.5l2-4.5"],
    search: ["m21 21-4.35-4.35", "M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0"],
    warning: ["M12 9v4", "M12 17h.01", "M10.3 3.7 2.4 18a2 2 0 0 0 1.75 3h15.7a2 2 0 0 0 1.75-3L13.7 3.7a2 2 0 0 0-3.4 0z"],
    x: ["M18 6 6 18", "m6 6 12 12"]
  };
  for (const data of definitions[name]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", data);
    svg.append(path);
  }
  return svg;
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")
  ).filter((element) => !element.hasAttribute("disabled") && !element.getAttribute("aria-hidden"));
}

function captureFocusState(dialog: HTMLElement): FocusState | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLInputElement) || !dialog.contains(active) || !active.dataset.cbdFocus) {
    return null;
  }
  return {
    key: active.dataset.cbdFocus,
    start: active.selectionStart,
    end: active.selectionEnd
  };
}

function restoreFocusState(dialog: HTMLElement, focus: FocusState | null): void {
  if (!focus) {
    return;
  }
  const input = dialog.querySelector<HTMLInputElement>(`[data-cbd-focus='${focus.key}']`);
  if (!input) {
    return;
  }
  input.focus();
  if (focus.start !== null && focus.end !== null) {
    input.setSelectionRange(focus.start, focus.end);
  }
}

function emptyLoadResult<T>(value: T | null): Promise<LoadResult<T>> {
  return Promise.resolve({ value, warnings: [] });
}

async function resolveLoadResult<T>(promise: Promise<T>, fallbackWarning: string): Promise<LoadResult<T>> {
  try {
    return { value: await promise, warnings: [] };
  } catch (error) {
    return { value: null, warnings: [error instanceof Error ? error.message : fallbackWarning] };
  }
}

function progressLine(
  status: DownloadProgressMessage["payload"]["status"],
  counts: DownloadProgressMessage["payload"]["counts"],
  fileName?: string,
  error?: string
): string {
  const prefix = fileName ? `${fileName}: ` : "";
  if (status === "failed") {
    return `${prefix}failed — ${error ?? "download interrupted"}.`;
  }
  if (status === "completed") {
    return `${prefix}completed (${counts.completed}/${counts.total}).`;
  }
  if (status === "started") {
    return `${prefix}started.`;
  }
  if (status === "canceled") {
    return `${prefix}canceled.`;
  }
  return `Queued ${counts.total} download${counts.total === 1 ? "" : "s"}.`;
}

function mergeFiles(files: FileNode[], additionalFiles: FileNode[]): FileNode[] {
  const byId = new Map(files.map((file) => [file.id, file]));
  for (const file of additionalFiles) {
    if (!byId.has(file.id)) {
      byId.set(file.id, file);
    }
  }
  return [...byId.values()];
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

function friendlyFileType(file: FileNode): string {
  const extension = file.originalFilename.split(".").at(-1);
  if (extension && extension !== file.originalFilename && extension.length <= 7) {
    return extension.toUpperCase();
  }
  const contentType = file.contentType?.split("/").at(-1);
  return contentType ? contentType.toUpperCase() : "FILE";
}

function handledDownloads(counts: DownloadCounts): number {
  return counts.completed + counts.failed + counts.canceled;
}

function isDownloadActive(phase: DownloadPhase): boolean {
  return phase === "starting" || phase === "running" || phase === "canceling";
}

function calculateActivePercent(active: ActiveDownload): number {
  if (active.totalBytes <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((active.bytesReceived / active.totalBytes) * 100)));
}

export function calculateDownloadPercent(counts: DownloadCounts, active: ActiveDownload | null): number {
  if (counts.total <= 0) {
    return 0;
  }
  const handled = handledDownloads(counts);
  const activeCount = Math.max(0, counts.started - handled);
  const activeFraction = active ? calculateActivePercent(active) / 100 : 0;
  const completedUnits = Math.min(counts.total, handled + activeCount * activeFraction);
  return Math.max(0, Math.min(100, Math.round((completedUnits / counts.total) * 100)));
}

export function formatTransferSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return "Waiting for data";
  }
  return `${formatFileSize(bytesPerSecond)}/s`;
}

type DialogRect = { left: number; top: number; width: number; height: number };

export function clampDialogRect(rect: DialogRect, viewportWidth: number, viewportHeight: number): DialogRect {
  const margin = Math.min(12, Math.max(0, Math.min(viewportWidth, viewportHeight) / 20));
  const maxWidth = Math.max(1, viewportWidth - margin * 2);
  const maxHeight = Math.max(1, viewportHeight - margin * 2);
  const minWidth = Math.min(520, maxWidth);
  const minHeight = Math.min(440, maxHeight);
  const width = Math.max(minWidth, Math.min(rect.width, maxWidth));
  const height = Math.max(minHeight, Math.min(rect.height, maxHeight));
  const left = Math.max(margin, Math.min(rect.left, viewportWidth - width - margin));
  const top = Math.max(margin, Math.min(rect.top, viewportHeight - height - margin));
  return { left, top, width, height };
}

export function getBodyScrollPosition(dialog: HTMLElement): ScrollPosition | null {
  const body = dialog.querySelector<HTMLElement>(".cbd-body");
  if (!body) {
    return null;
  }
  return { top: body.scrollTop, left: body.scrollLeft };
}

export function restoreBodyScrollPosition(dialog: HTMLElement, position: ScrollPosition | null): void {
  if (!position) {
    return;
  }
  const body = dialog.querySelector<HTMLElement>(".cbd-body");
  if (!body) {
    return;
  }
  body.scrollTop = position.top;
  body.scrollLeft = position.left;
}
