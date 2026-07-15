import { afterEach, describe, expect, it, vi } from "vitest";
import { DownloadQueue } from "../src/downloadQueue";
import type { DownloadProgressMessage } from "../src/types";

describe("DownloadQueue", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, "chrome");
  });

  it("reports progress and opens the completed file folder when requested", async () => {
    const messages: DownloadProgressMessage[] = [];
    const show = vi.fn();
    const onFinished = vi.fn();

    globalThis.chrome = {
      downloads: {
        download: (_options: chrome.downloads.DownloadOptions, callback: (downloadId: number) => void) => callback(41),
        cancel: vi.fn(),
        search: vi.fn(async () => []),
        show
      },
      runtime: {},
      tabs: {
        sendMessage: (_tabId: number, message: DownloadProgressMessage, callback: () => void) => {
          messages.push(message);
          callback();
        }
      }
    } as unknown as typeof chrome;

    const queue = new DownloadQueue({
      batchId: "batch-1",
      tabId: 7,
      courseId: "4821",
      files: [
        {
          id: "11",
          displayName: "Week 1.pdf",
          originalFilename: "Week 1.pdf",
          downloadUrl: "https://canvas.example/files/11/download",
          folderPath: ["Week 1"]
        }
      ],
      preserveFolderStructure: true,
      openFolderWhenComplete: true,
      onFinished
    });

    queue.start();
    await Promise.resolve();
    await Promise.resolve();
    queue.handleDownloadChanged({ id: 41, state: { current: "complete" } });
    await Promise.resolve();
    await Promise.resolve();

    expect(show).toHaveBeenCalledWith(41);
    expect(onFinished).toHaveBeenCalledWith("batch-1");
    expect(messages.at(-1)?.payload).toMatchObject({
      status: "completed",
      folderOpened: true,
      counts: { completed: 1, total: 1 }
    });
  });

  it("cancels a download that starts while the batch is being canceled", async () => {
    const messages: DownloadProgressMessage[] = [];
    const cancel = vi.fn();
    const onFinished = vi.fn();
    let resolveDownload: ((downloadId: number) => void) | null = null;

    globalThis.chrome = {
      downloads: {
        download: (_options: chrome.downloads.DownloadOptions, callback: (downloadId: number) => void) => {
          resolveDownload = callback;
        },
        cancel,
        search: vi.fn(async () => []),
        show: vi.fn()
      },
      runtime: {},
      tabs: {
        sendMessage: (_tabId: number, message: DownloadProgressMessage, callback: () => void) => {
          messages.push(message);
          callback();
        }
      }
    } as unknown as typeof chrome;

    const queue = new DownloadQueue({
      batchId: "batch-cancel",
      tabId: 7,
      courseId: "4821",
      files: [
        {
          id: "12",
          displayName: "Week 2.pdf",
          originalFilename: "Week 2.pdf",
          downloadUrl: "https://canvas.example/files/12/download",
          folderPath: []
        }
      ],
      preserveFolderStructure: true,
      openFolderWhenComplete: false,
      onFinished
    });

    queue.start();
    queue.cancel();
    const finishStartingDownload = resolveDownload as ((downloadId: number) => void) | null;
    expect(finishStartingDownload).not.toBeNull();
    finishStartingDownload?.(42);
    await Promise.resolve();
    await Promise.resolve();

    expect(cancel).toHaveBeenCalledWith(42, expect.any(Function));
    expect(onFinished).toHaveBeenCalledWith("batch-cancel");
    expect(messages.at(-1)?.payload.counts.canceled).toBe(1);
  });
});
