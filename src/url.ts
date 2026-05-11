export function extractCourseIdFromPath(pathname: string): string | null {
  const match = pathname.match(/(?:^|\/)courses\/([^/?#]+)/i);
  if (!match?.[1]) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function isCanvasCourseUrl(url: string, expectedCourseId?: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const courseId = extractCourseIdFromPath(parsed.pathname);
    if (!courseId) {
      return false;
    }
    return expectedCourseId === undefined || courseId === expectedCourseId;
  } catch {
    return false;
  }
}

export function sameOriginUrl(pathOrUrl: string, origin: string): URL {
  const base = new URL(origin);
  const url = new URL(pathOrUrl, base);
  if (url.origin !== base.origin) {
    throw new Error("URL must be same-origin with Canvas.");
  }
  return url;
}

export function isSafeCanvasDownloadUrl(url: string, canvasOrigin: string): boolean {
  try {
    const parsed = new URL(url, canvasOrigin);
    const origin = new URL(canvasOrigin);
    return parsed.origin === origin.origin && (parsed.protocol === "https:" || parsed.protocol === "http:");
  } catch {
    return false;
  }
}
