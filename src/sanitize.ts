const WINDOWS_RESERVED_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9"
]);

const UNSAFE_PATH_CHARS = /[\/\\:*?"<>|\u0000-\u001f\u007f]/g;
const MAX_SEGMENT_LENGTH = 120;

export function sanitizePathSegment(raw: unknown, fallback = "untitled"): string {
  return finalizeSegment(cleanSegment(raw), fallback, MAX_SEGMENT_LENGTH);
}

export function sanitizeFilename(raw: unknown, fallbackId?: string): string {
  const fallback = fallbackId ? `file-${sanitizePathSegment(fallbackId, "unknown")}` : "file";
  const value = String(raw ?? "").trim();
  const extension = getLikelyExtension(value);
  const cleaned = cleanSegment(value);

  if (cleaned.length <= MAX_SEGMENT_LENGTH) {
    return finalizeSegment(cleaned, fallback, MAX_SEGMENT_LENGTH);
  }

  let sanitized: string;
  if (extension && extension.length < MAX_SEGMENT_LENGTH - 1) {
    const basenameLimit = MAX_SEGMENT_LENGTH - extension.length;
    const basename = cleaned.slice(0, basenameLimit).replace(/[. ]+$/g, "").trim();
    sanitized = `${basename}${extension}`;
  } else {
    sanitized = cleaned.slice(0, MAX_SEGMENT_LENGTH).trim();
  }

  return finalizeSegment(sanitized, fallback, MAX_SEGMENT_LENGTH);
}

export function buildSafeDownloadPath(
  courseId: string,
  folderPath: string[],
  filename: string,
  preserveFolderStructure: boolean
): string {
  const safeCourse = sanitizePathSegment(courseId, "course");
  const safeFilename = sanitizeFilename(filename);
  const safeFolders = preserveFolderStructure ? folderPath.map((segment) => sanitizePathSegment(segment)).filter(Boolean) : [];
  const parts = ["CanvasBatchDownloader", safeCourse, ...safeFolders, safeFilename];
  return parts.join("/");
}

function getLikelyExtension(value: string): string {
  const match = value.match(/(\.[^.\s]{1,16})$/);
  UNSAFE_PATH_CHARS.lastIndex = 0;
  if (!match?.[1] || UNSAFE_PATH_CHARS.test(match[1])) {
    return "";
  }
  return match[1];
}

function isWindowsReservedName(segment: string): boolean {
  const stem = segment.split(".")[0]?.toUpperCase() ?? segment.toUpperCase();
  return WINDOWS_RESERVED_NAMES.has(stem);
}

function cleanSegment(raw: unknown): string {
  return String(raw ?? "")
    .replace(UNSAFE_PATH_CHARS, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function finalizeSegment(raw: string, fallback: string, maxLength: number): string {
  let segment = raw.replace(/^\.+$/, "");
  segment = segment.replace(/[. ]+$/g, "").trim();

  if (!segment) {
    segment = fallback;
  }

  if (isWindowsReservedName(segment)) {
    segment = `_${segment}`;
  }

  if (segment.length > maxLength) {
    segment = segment.slice(0, maxLength).trim();
  }

  if (!segment || segment === "." || segment === "..") {
    return fallback;
  }

  return segment;
}
