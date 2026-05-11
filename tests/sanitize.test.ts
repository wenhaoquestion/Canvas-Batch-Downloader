import { describe, expect, it } from "vitest";
import { buildSafeDownloadPath, sanitizeFilename, sanitizePathSegment } from "../src/sanitize";

describe("sanitizePathSegment", () => {
  it("removes unsafe path characters", () => {
    expect(sanitizePathSegment('a/b\\c:*?"<>|')).toBe("a-b-c-------");
  });

  it("prevents dot traversal and reserved names", () => {
    expect(sanitizePathSegment("..")).toBe("untitled");
    expect(sanitizePathSegment("CON")).toBe("_CON");
  });
});

describe("sanitizeFilename", () => {
  it("uses a fallback for empty filenames", () => {
    expect(sanitizeFilename("", "12")).toBe("file-12");
  });

  it("preserves extensions when trimming long filenames", () => {
    const result = sanitizeFilename(`${"a".repeat(160)}.pdf`);
    expect(result.endsWith(".pdf")).toBe(true);
    expect(result.length).toBeLessThanOrEqual(120);
  });
});

describe("buildSafeDownloadPath", () => {
  it("keeps paths under CanvasBatchDownloader", () => {
    const result = buildSafeDownloadPath("../course", ["../../bad"], "../x.pdf", true);
    expect(result.startsWith("CanvasBatchDownloader/")).toBe(true);
    expect(result).not.toContain("/../");
    expect(result).not.toMatch(/^\//);
  });
});
