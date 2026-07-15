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
  openFolderWhenComplete: boolean;
  concurrency?: number;
  onFinished?: (batchId: string) => void;
};

type Counts = DownloadProgressMessage["payload"]["counts"];
type ActiveProgress = NonNullable<DownloadProgressMessage["payload"]["active"]>;

type TransferSample = {
  item: QueueItem;
  bytesReceived: number;
  totalBytes: number;
  speedBytesPerSecond: number;
  sampledAt: number;
};

const PROGRESS_POLL_INTERVAL_MS = 500;

export class DownloadQueue {
  readonly batchId: string;
  private readonly tabId: number;
  private readonly queue: QueueItem[];
  private readonly concurrency: number;
  private readonly counts: Counts;
  private readonly openFolderWhenComplete: boolean;
  private readonly onFinished: ((batchId: string) => void) | undefined;
  private readonly activeDownloadIds = new Map<number, QueueItem>();
  private readonly transferSamples = new Map<number, TransferSample>();
  private readonly pendingResolvers = new Map<number, (status: DownloadProgressStatus, error?: string) => void>();
  private running = 0;
  private cursor = 0;
  private canceled = false;
  private started = false;
  private folderOpened = false;
  private lastCompletedDownloadId: number | null = null;
  private progressTimer: number | null = null;
  private finishedBytesReceived = 0;
  private finishedTotalBytes = 0;

  constructor(options: QueueOptions) {
    this.batchId = options.batchId;
    this.tabId = options.tabId;
    this.concurrency = Math.max(1, Math.min(options.concurrency ?? 3, 4));
    this.openFolderWhenComplete = options.openFolderWhenComplete;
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
    if (this.canceled) {
      return;
    }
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
    if (typeof delta.id !== "number" || !delta.state?.current) {
      return;
    }
    const item = this.activeDownloadIds.get(delta.id);
    if (!item) {
      return;
    }

    if (delta.state.current === "complete") {
      this.lastCompletedDownloadId = delta.id;
      this.finishTransferSample(delta.id, true);
      this.activeDownloadIds.delete(delta.id);
      this.pendingResolvers.get(delta.id)?.("completed");
      this.pendingResolvers.delete(delta.id);
    }

    if (delta.state.current === "interrupted") {
      const error = delta.error?.current ? downloadInterruptReason(delta.error.current) : "Download was interrupted.";
      this.finishTransferSample(delta.id, false);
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
      if (this.canceled) {
        chrome.downloads.cancel(downloadId, () => {
          void chrome.runtime.lastError;
        });
        this.mark("canceled", item);
        return;
      }
      this.activeDownloadIds.set(downloadId, item);
      this.transferSamples.set(downloadId, {
        item,
        bytesReceived: 0,
        totalBytes: 0,
        speedBytesPerSecond: 0,
        sampledAt: performance.now()
      });
      const completion = this.waitForCompletion(downloadId);
      this.startProgressPolling();
      const result = await completion;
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

    if (this.isFinished() && this.openFolderWhenComplete && this.lastCompletedDownloadId !== null && !this.folderOpened) {
      chrome.downloads.show(this.lastCompletedDownloadId);
      this.folderOpened = true;
    }

    this.emit(status, item, error);
    this.maybeFinish();
  }

  private startProgressPolling(): void {
    if (this.progressTimer !== null) {
      return;
    }

    const poll = async (): Promise<void> => {
      this.progressTimer = null;
      if (this.activeDownloadIds.size === 0) {
        return;
      }

      await this.pollActiveDownloads();
      if (this.activeDownloadIds.size > 0) {
        this.progressTimer = globalThis.setTimeout(() => void poll(), PROGRESS_POLL_INTERVAL_MS);
      }
    };

    this.progressTimer = globalThis.setTimeout(() => void poll(), 0);
  }

  private async pollActiveDownloads(): Promise<void> {
    const now = performance.now();
    const ids = [...this.activeDownloadIds.keys()];
    const results = await Promise.allSettled(ids.map((id) => chrome.downloads.search({ id })));

    results.forEach((result, index) => {
      const id = ids[index];
      if (id === undefined || result.status !== "fulfilled") {
        return;
      }
      const download = result.value[0];
      const sample = this.transferSamples.get(id);
      if (!download || !sample) {
        return;
      }

      const elapsedSeconds = Math.max((now - sample.sampledAt) / 1000, 0.001);
      const receivedDelta = Math.max(0, download.bytesReceived - sample.bytesReceived);
      sample.speedBytesPerSecond = receivedDelta / elapsedSeconds;
      sample.bytesReceived = Math.max(0, download.bytesReceived);
      sample.totalBytes = Math.max(0, download.totalBytes);
      sample.sampledAt = now;
    });

    this.emit("progress");
  }

  private finishTransferSample(downloadId: number, completed: boolean): void {
    const sample = this.transferSamples.get(downloadId);
    if (!sample) {
      return;
    }
    const received = completed && sample.totalBytes > 0 ? sample.totalBytes : sample.bytesReceived;
    this.finishedBytesReceived += received;
    this.finishedTotalBytes += sample.totalBytes;
    this.transferSamples.delete(downloadId);
  }

  private emit(status: DownloadProgressStatus, item?: QueueItem, error?: string): void {
    const active = this.activeProgress();
    const message: DownloadProgressMessage = {
      type: "CBD_DOWNLOAD_PROGRESS",
      payload: {
        batchId: this.batchId,
        ...(item ? { fileId: item.file.id, fileName: item.file.displayName } : {}),
        status,
        ...(error ? { error } : {}),
        ...(active ? { active } : {}),
        bytes: this.aggregateBytes(),
        folderOpened: this.folderOpened,
        counts: { ...this.counts }
      }
    };
    chrome.tabs.sendMessage(this.tabId, message, () => {
      void chrome.runtime.lastError;
    });
  }

  private activeProgress(): ActiveProgress | null {
    const samples = [...this.transferSamples.values()];
    if (samples.length === 0) {
      return null;
    }
    const sample = samples.reduce((mostActive, candidate) =>
      candidate.bytesReceived > mostActive.bytesReceived ? candidate : mostActive
    );
    return {
      fileId: sample.item.file.id,
      fileName: sample.item.file.displayName,
      bytesReceived: sample.bytesReceived,
      totalBytes: sample.totalBytes,
      speedBytesPerSecond: sample.speedBytesPerSecond
    };
  }

  private aggregateBytes(): DownloadProgressMessage["payload"]["bytes"] {
    let received = this.finishedBytesReceived;
    let total = this.finishedTotalBytes;
    let speedBytesPerSecond = 0;
    for (const sample of this.transferSamples.values()) {
      received += sample.bytesReceived;
      total += sample.totalBytes;
      speedBytesPerSecond += sample.speedBytesPerSecond;
    }
    return { received, total, speedBytesPerSecond };
  }

  private isFinished(): boolean {
    return this.counts.completed + this.counts.failed + this.counts.canceled >= this.counts.total;
  }

  private maybeFinish(): void {
    if (!this.isFinished()) {
      return;
    }
    if (this.progressTimer !== null) {
      globalThis.clearTimeout(this.progressTimer);
      this.progressTimer = null;
    }
    this.onFinished?.(this.batchId);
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
