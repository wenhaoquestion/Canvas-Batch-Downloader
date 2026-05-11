import { CanvasApi } from "./canvasApi";
import { extractCourseIdFromPath } from "./url";
import { CanvasBatchDownloaderUi } from "./ui";

declare global {
  interface Window {
    __CBD_CONTENT_SCRIPT_LOADED__?: boolean;
  }
}

let ui: CanvasBatchDownloaderUi | null = null;
let observer: MutationObserver | null = null;
let lastCourseId: string | null = null;

function boot(): void {
  installOrUpdate();
  observer?.disconnect();
  observer = new MutationObserver(() => installOrUpdate());
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });
}

function installOrUpdate(): void {
  const courseId = extractCourseIdFromPath(window.location.pathname);
  if (!courseId) {
    ui?.destroy();
    ui = null;
    lastCourseId = null;
    return;
  }

  if (ui && lastCourseId === courseId) {
    ui.ensureEntryPoint();
    return;
  }

  ui?.destroy();
  lastCourseId = courseId;
  const api = new CanvasApi(window.location.origin, courseId);
  ui = new CanvasBatchDownloaderUi({
    api,
    canvasOrigin: window.location.origin,
    courseId
  });
  ui.ensureEntryPoint();
}

if (!window.__CBD_CONTENT_SCRIPT_LOADED__) {
  window.__CBD_CONTENT_SCRIPT_LOADED__ = true;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}
