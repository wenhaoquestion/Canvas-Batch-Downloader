import { describe, expect, it } from "vitest";
import {
  calculateDownloadPercent,
  clampDialogRect,
  formatTransferSpeed,
  getBodyScrollPosition,
  restoreBodyScrollPosition
} from "../src/ui";

describe("ui scroll restoration", () => {
  it("preserves the file list scroll position across dialog rerenders", () => {
    const body = { scrollLeft: 12, scrollTop: 380 };
    const dialog = fakeDialog(body);

    const position = getBodyScrollPosition(dialog);

    body.scrollLeft = 0;
    body.scrollTop = 0;
    restoreBodyScrollPosition(dialog, position);

    expect(body.scrollLeft).toBe(12);
    expect(body.scrollTop).toBe(380);
  });

  it("ignores missing file list bodies", () => {
    const dialog = fakeDialog(null);

    expect(getBodyScrollPosition(dialog)).toBeNull();
    expect(() => restoreBodyScrollPosition(dialog, { left: 0, top: 100 })).not.toThrow();
  });
});

describe("ui download progress", () => {
  it("combines completed files with the active file fraction", () => {
    const percent = calculateDownloadPercent(
      { queued: 7, started: 3, completed: 2, failed: 0, canceled: 0, total: 10 },
      { fileId: "3", fileName: "week-3.pdf", bytesReceived: 50, totalBytes: 100, speedBytesPerSecond: 20 }
    );

    expect(percent).toBe(25);
  });

  it("reaches 100 percent when every item is handled", () => {
    const percent = calculateDownloadPercent(
      { queued: 0, started: 5, completed: 4, failed: 1, canceled: 0, total: 5 },
      null
    );

    expect(percent).toBe(100);
  });

  it("formats measured transfer speed and the waiting state", () => {
    expect(formatTransferSpeed(1_572_864)).toBe("1.5 MB/s");
    expect(formatTransferSpeed(0)).toBe("Waiting for data");
  });
});

describe("ui dialog geometry", () => {
  it("keeps a moved and resized dialog inside the viewport", () => {
    expect(clampDialogRect({ left: -40, top: 900, width: 1400, height: 100 }, 1200, 800)).toEqual({
      left: 12,
      top: 348,
      width: 1176,
      height: 440
    });
  });

  it("adapts minimum dimensions to very small viewports", () => {
    expect(clampDialogRect({ left: 0, top: 0, width: 200, height: 180 }, 360, 320)).toEqual({
      left: 12,
      top: 12,
      width: 336,
      height: 296
    });
  });
});

function fakeDialog(body: { scrollLeft: number; scrollTop: number } | null): HTMLElement {
  return {
    querySelector: (selector: string) => (selector === ".cbd-body" ? body : null)
  } as unknown as HTMLElement;
}
