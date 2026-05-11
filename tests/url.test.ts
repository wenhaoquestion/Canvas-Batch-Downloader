import { describe, expect, it } from "vitest";
import { extractCourseIdFromPath, isSafeCanvasDownloadUrl } from "../src/url";

describe("course id extraction", () => {
  it("extracts ids from common Canvas paths", () => {
    expect(extractCourseIdFromPath("/courses/123")).toBe("123");
    expect(extractCourseIdFromPath("/courses/abc-123/files")).toBe("abc-123");
    expect(extractCourseIdFromPath("/courses/42/modules")).toBe("42");
  });

  it("returns null outside course pages", () => {
    expect(extractCourseIdFromPath("/accounts/1")).toBeNull();
  });
});

describe("download URL validation", () => {
  it("allows same-origin Canvas URLs", () => {
    expect(isSafeCanvasDownloadUrl("https://canvas.example.edu/files/1/download", "https://canvas.example.edu")).toBe(true);
    expect(isSafeCanvasDownloadUrl("/files/1/download", "https://canvas.example.edu")).toBe(true);
  });

  it("rejects external URLs", () => {
    expect(isSafeCanvasDownloadUrl("https://evil.example/file", "https://canvas.example.edu")).toBe(false);
    expect(isSafeCanvasDownloadUrl("javascript:alert(1)", "https://canvas.example.edu")).toBe(false);
  });
});
