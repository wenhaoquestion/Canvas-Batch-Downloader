export type CanvasFile = {
  id: string | number;
  folder_id?: string | number;
  display_name?: string;
  filename?: string;
  "content-type"?: string;
  content_type?: string;
  url?: string;
  size?: number;
  locked?: boolean;
  hidden?: boolean;
  locked_for_user?: boolean;
  hidden_for_user?: boolean;
  lock_explanation?: string | null;
};

export type CanvasFolder = {
  id: string | number;
  name?: string;
  full_name?: string;
  parent_folder_id?: string | number | null;
};

export type CanvasModule = {
  id: string | number;
  name?: string;
  position?: number;
  items?: CanvasModuleItem[];
};

export type CanvasModuleItem = {
  id: string | number;
  title?: string;
  type?: string;
  content_id?: string | number;
  position?: number;
  page_url?: string;
  url?: string;
  html_url?: string;
  content_details?: {
    locked_for_user?: boolean;
    lock_explanation?: string;
    hidden?: boolean;
    hidden_for_user?: boolean;
    unavailable?: boolean;
    size?: number;
    content_type?: string;
  };
};

export type CanvasPage = {
  page_id?: string | number;
  url: string;
  title?: string;
  body?: string;
  html_url?: string;
};

export type FileSource = "files" | "modules" | "pages";

export type FileNode = {
  id: string;
  displayName: string;
  originalFilename: string;
  downloadUrl: string;
  size: number | null;
  contentType: string | null;
  folderPath: string[];
  source: FileSource;
  selectable: boolean;
  disabledReason?: string;
};

export type FolderNode = {
  id: string;
  name: string;
  path: string[];
  files: FileNode[];
  folders: FolderNode[];
};

export type CanvasApiErrorData = {
  status?: number;
  message: string;
  url: string;
  retryable: boolean;
};

export class CanvasApiError extends Error {
  readonly status: number | undefined;
  readonly url: string;
  readonly retryable: boolean;

  constructor(data: CanvasApiErrorData) {
    super(data.message);
    this.name = "CanvasApiError";
    this.status = data.status;
    this.url = data.url;
    this.retryable = data.retryable;
  }
}

export type DownloadableFile = {
  id: string;
  displayName: string;
  originalFilename: string;
  downloadUrl: string;
  folderPath: string[];
};

export type DownloadStartMessage = {
  type: "CBD_START_DOWNLOADS";
  payload: {
    courseId: string;
    canvasOrigin: string;
    files: DownloadableFile[];
    preserveFolderStructure: boolean;
    openFolderWhenComplete: boolean;
  };
};

export type DownloadCancelMessage = {
  type: "CBD_CANCEL_DOWNLOADS";
  payload: {
    batchId: string;
  };
};

export type ContentToBackgroundMessage = DownloadStartMessage | DownloadCancelMessage;

export type DownloadProgressStatus =
  | "queued"
  | "started"
  | "progress"
  | "completed"
  | "failed"
  | "canceled";

export type DownloadProgressMessage = {
  type: "CBD_DOWNLOAD_PROGRESS";
  payload: {
    batchId: string;
    fileId?: string;
    fileName?: string;
    status: DownloadProgressStatus;
    error?: string;
    active?: {
      fileId: string;
      fileName: string;
      bytesReceived: number;
      totalBytes: number;
      speedBytesPerSecond: number;
    };
    bytes: {
      received: number;
      total: number;
      speedBytesPerSecond: number;
    };
    folderOpened: boolean;
    counts: {
      queued: number;
      started: number;
      completed: number;
      failed: number;
      canceled: number;
      total: number;
    };
  };
};

export type DownloadStartResponse = {
  ok: boolean;
  batchId?: string;
  error?: string;
};
