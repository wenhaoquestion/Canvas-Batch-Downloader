import { afterEach, describe, expect, it, vi } from "vitest";
import { CanvasApi } from "../src/canvasApi";
import { flattenFiles } from "../src/fileModel";

describe("CanvasApi pagination", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("follows same-origin rel=next links until exhausted", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse([{ id: 1 }], '<https://canvas.example/api/v1/files?page=2>; rel="next"'))
      .mockResolvedValueOnce(jsonResponse([{ id: 2 }]));

    const api = new CanvasApi("https://canvas.example", "course-1");
    await expect(api.getAllPages("/api/v1/files?page=1")).resolves.toEqual([{ id: 1 }, { id: 2 }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects cross-origin rel=next links", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse([{ id: 1 }], '<https://evil.example/api/v1/files?page=2>; rel="next"')
    );

    const api = new CanvasApi("https://canvas.example", "course-1");
    await expect(api.getAllPages("/api/v1/files?page=1")).rejects.toThrow("same-origin");
  });
});

describe("CanvasApi folder tree building", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("builds a recursive folder tree with file paths", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v1/courses/course-1/folders/root")) {
        return jsonResponse({ id: "root", name: "Root" });
      }
      if (url.includes("/api/v1/folders/root/files")) {
        return jsonResponse([{ id: 1, filename: "root.pdf", url: "https://canvas.example/files/1/download" }]);
      }
      if (url.includes("/api/v1/folders/root/folders")) {
        return jsonResponse([{ id: "week-1", name: "Week 1" }]);
      }
      if (url.includes("/api/v1/folders/week-1/files")) {
        return jsonResponse([{ id: 2, filename: "slides.pdf", url: "https://canvas.example/files/2/download" }]);
      }
      if (url.includes("/api/v1/folders/week-1/folders")) {
        return jsonResponse([]);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const api = new CanvasApi("https://canvas.example", "course-1");
    const tree = await api.crawlFolderTree();
    const files = flattenFiles(tree);

    expect(files.map((file) => file.displayName)).toEqual(["root.pdf", "slides.pdf"]);
    expect(files.find((file) => file.displayName === "slides.pdf")?.folderPath).toEqual(["Week 1"]);
  });
});

function jsonResponse(body: unknown, link?: string): Response {
  const headers = new Headers({ "content-type": "application/json" });
  if (link) {
    headers.set("Link", link);
  }
  return new Response(JSON.stringify(body), {
    status: 200,
    headers
  });
}
