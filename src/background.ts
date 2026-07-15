import { DownloadQueue } from "./downloadQueue";
import { isSafeCanvasDownloadUrl, isCanvasCourseUrl } from "./url";
import type { ContentToBackgroundMessage, DownloadStartResponse } from "./types";

const activeQueues = new Map<string, DownloadQueue>();

chrome.runtime.onMessage.addListener((message: ContentToBackgroundMessage, sender, sendResponse) => {
  void handleMessage(message, sender)
    .then((response) => sendResponse(response))
    .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : "Unexpected extension error." }));
  return true;
});

chrome.downloads.onChanged.addListener((delta) => {
  for (const queue of activeQueues.values()) {
    queue.handleDownloadChanged(delta);
  }
});

chrome.action.onClicked.addListener((tab) => {
  void enableOnCustomCanvasDomain(tab);
});

async function handleMessage(message: ContentToBackgroundMessage, sender: chrome.runtime.MessageSender): Promise<DownloadStartResponse> {
  if (message.type === "CBD_CANCEL_DOWNLOADS") {
    const queue = activeQueues.get(message.payload.batchId);
    queue?.cancel();
    return { ok: true, batchId: message.payload.batchId };
  }

  if (message.type !== "CBD_START_DOWNLOADS") {
    return { ok: false, error: "Unsupported message type." };
  }

  const validation = validateStartMessage(message, sender);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  const batchId = crypto.randomUUID();
  const queue = new DownloadQueue({
    batchId,
    tabId: validation.tabId,
    courseId: message.payload.courseId,
    files: message.payload.files,
    preserveFolderStructure: message.payload.preserveFolderStructure,
    openFolderWhenComplete: message.payload.openFolderWhenComplete,
    concurrency: 3,
    onFinished: (completedBatchId) => activeQueues.delete(completedBatchId)
  });
  activeQueues.set(batchId, queue);
  queue.start();
  return { ok: true, batchId };
}

function validateStartMessage(
  message: Extract<ContentToBackgroundMessage, { type: "CBD_START_DOWNLOADS" }>,
  sender: chrome.runtime.MessageSender
): { ok: true; tabId: number } | { ok: false; error: string } {
  const tabUrl = sender.tab?.url;
  const tabId = sender.tab?.id;
  const payload = message.payload;

  if (typeof tabId !== "number" || !tabUrl) {
    return { ok: false, error: "Downloads must be started from a Canvas tab." };
  }

  let parsedTab: URL;
  let parsedOrigin: URL;
  try {
    parsedTab = new URL(tabUrl);
    parsedOrigin = new URL(payload.canvasOrigin);
  } catch {
    return { ok: false, error: "Invalid Canvas tab URL." };
  }

  if (parsedTab.origin !== parsedOrigin.origin) {
    return { ok: false, error: "Canvas origin does not match the current tab." };
  }

  if (!isCanvasCourseUrl(tabUrl, payload.courseId)) {
    return { ok: false, error: "Downloads must be started from the matching Canvas course page." };
  }

  if (!Array.isArray(payload.files) || payload.files.length === 0) {
    return { ok: false, error: "No files were selected." };
  }

  for (const file of payload.files) {
    if (!file.id || !file.displayName || !file.downloadUrl || !Array.isArray(file.folderPath)) {
      return { ok: false, error: "Malformed file selection." };
    }
    if (!isSafeCanvasDownloadUrl(file.downloadUrl, payload.canvasOrigin)) {
      return { ok: false, error: `Rejected non-Canvas download URL for ${file.displayName}.` };
    }
  }

  return { ok: true, tabId };
}

async function enableOnCustomCanvasDomain(tab: chrome.tabs.Tab): Promise<void> {
  if (!tab.id || !tab.url || !isCanvasCourseUrl(tab.url)) {
    return;
  }

  const tabUrl = new URL(tab.url);
  const originPattern = `${tabUrl.origin}/*`;
  const alreadyAllowed = await containsPermission(originPattern);
  if (!alreadyAllowed) {
    const granted = await requestPermission(originPattern);
    if (!granted) {
      return;
    }
  }

  await chrome.scripting.insertCSS({
    target: { tabId: tab.id },
    files: ["styles.css"]
  });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["content.js"]
  });
}

function containsPermission(origin: string): Promise<boolean> {
  return chrome.permissions.contains({ origins: [origin] });
}

function requestPermission(origin: string): Promise<boolean> {
  return chrome.permissions.request({ origins: [origin] });
}
