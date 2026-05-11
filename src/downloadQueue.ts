import { buildSafeDownloadPath } from "./sanitize";
import type { DownloadProgressMessage, DownloadProgressStatus, DownloadableFile } from "./types";

type QueueItem = {
  file: DownloadableFile;
  filename: string;
};

type QueueOptions = {
  batchId: string;
  tabId: number;
  courseId: string;
  files: DownloadableFile[];
  preserveFolderStructure: boolean;
  concurrency?: number;
  onFinished?: (batchId: string) => void;
};

type Counts = DownloadProgressMessage["payload"]["counts"];

export class DownloadQueue {
  readonly batchId: string;
  private readonly tabId: number;
  private readonly queue: QueueItem[];
  private readonly concurrency: number;
  private readonly counts: Counts;
  private readonly onFinished: ((batchId: string) => void) | undefined;
  private readonly activeDownloadIds = new Map<number, QueueItem>();
  private readonly pendingResolvers = new Map<number, (status: DownloadProgressStatus, error?: string) => void>();
  private running = 0;
  private cursor = 0;
  private canceled = false;
  private started = false;

  constructor(options: QueueOptions) {
    this.batchId = options.batchId;
    this.tabId = options.tabId;
    this.concurrency = Math.max(1, Math.min(options.concurrency ?? 2, 3));
    this.queue = options.files.map((file) => ({
      file,
      filename: buildSafeDownloadPath(options.courseId, file.folderPath, file.originalFilename || file.displayName, options.preserveFolderStructure)
    }));
    this.counts = {
      queued: this.queue.length,
      started: 0,
      completed: 0,
      failed: 0,
      canceled: 0,
      total: this.queue.length
    };
    this.onFinished = options.onFinished;
  }

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.emit("queued");
    this.pump();
  }

  cancel(): void {
    this.canceled = true;
    const remaining = this.queue.length - this.cursor;
    if (remaining > 0) {
      this.counts.queued = Math.max(0, this.counts.queued - remaining);
      this.counts.canceled += remaining;
    }
    for (const downloadId of this.activeDownloadIds.keys()) {
      chrome.downloads.cancel(downloadId, () => {
        void chrome.runtime.lastError;
      });
    }
    this.emit("canceled");
    this.maybeFinish();
  }

  handleDownloadChanged(delta: chrome.downloads.DownloadDelta): void {
    if (!delta.id || !delta.state?.current) {
      return;
    }
    const item = this.activeDownloadIds.get(delta.id);
    if (!item) {
      return;
    }

    if (delta.state.current === "complete") {
      this.activeDownloadIds.delete(delta.id);
      this.pendingResolvers.get(delta.id)?.("completed");
      this.pendingResolvers.delete(delta.id);
    }

    if (delta.state.current === "interrupted") {
      const error = delta.error?.current ? downloadInterruptReason(delta.error.current) : "Download was interrupted.";
      this.activeDownloadIds.delete(delta.id);
      this.pendingResolvers.get(delta.id)?.(this.canceled ? "canceled" : "failed", error);
      this.pendingResolvers.delete(delta.id);
    }
  }

  private pump(): void {
    while (!this.canceled && this.running < this.concurrency && this.cursor < this.queue.length) {
      const item = this.queue[this.cursor];
      this.cursor += 1;
      if (item) {
        this.running += 1;
        void this.download(item).finally(() => {
          this.running -= 1;
          this.pump();
        });
      }
    }
  }

  private async download(item: QueueItem): Promise<void> {
    if (this.canceled) {
      this.mark("canceled", item);
      return;
    }

    this.counts.queued = Math.max(0, this.counts.queued - 1);
    this.counts.started += 1;
    this.emit("started", item);

    try {
      const downloadId = await startDownload(item.file.downloadUrl, item.filename);
      this.activeDownloadIds.set(downloadId, item);
      const result = await this.waitForCompletion(downloadId);
      this.mark(result.status, item, result.error);
    } catch (error) {
      this.mark("failed", item, error instanceof Error ? error.message : "Unable to start download.");
    }
  }

  private waitForCompletion(downloadId: number): Promise<{ status: DownloadProgressStatus; error?: string }> {
    return new Promise((resolve) => {
      this.pendingResolvers.set(downloadId, (status, error) => resolve(error ? { status, error } : { status }));
    });
  }

  private mark(status: DownloadProgressStatus, item: QueueItem, error?: string): void {
    if (status === "completed") {
      this.counts.completed += 1;
    } else if (status === "failed") {
      this.counts.failed += 1;
    } else if (status === "canceled") {
      this.counts.canceled += 1;
    }
    this.emit(status, item, error);
    this.maybeFinish();
  }

  private emit(status: DownloadProgressStatus, item?: QueueItem, error?: string): void {
    const message: DownloadProgressMessage = {
      type: "CBD_DOWNLOAD_PROGRESS",
      payload: {
        batchId: this.batchId,
        ...(item ? { fileId: item.file.id, fileName: item.file.displayName } : {}),
        status,
        ...(error ? { error } : {}),
        counts: { ...this.counts }
      }
    };
    chrome.tabs.sendMessage(this.tabId, message, () => {
      void chrome.runtime.lastError;
    });
  }

  private maybeFinish(): void {
    if (this.counts.completed + this.counts.failed + this.counts.canceled >= this.counts.total) {
      this.onFinished?.(this.batchId);
    }
  }
}

function startDownload(url: string, filename: string): Promise<number> {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url,
        filename,
        conflictAction: "uniquify",
        saveAs: false
      },
      (downloadId) => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        if (typeof downloadId !== "number") {
          reject(new Error("Chrome did not return a download id."));
          return;
        }
        resolve(downloadId);
      }
    );
  });
}

function downloadInterruptReason(reason: string): string {
  return reason.replace(/^USER_/, "").replace(/_/g, " ").toLowerCase();
}
