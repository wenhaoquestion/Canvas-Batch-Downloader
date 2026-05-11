import { describe, expect, it } from "vitest";
import { formatFileSize } from "../src/format";

describe("formatFileSize", () => {
  it("formats bytes", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(1024)).toBe("1 KB");
    expect(formatFileSize(1536)).toBe("1.5 KB");
  });

  it("handles unknown sizes", () => {
    expect(formatFileSize(null)).toBe("Unknown size");
    expect(formatFileSize(-1)).toBe("Unknown size");
  });
});
