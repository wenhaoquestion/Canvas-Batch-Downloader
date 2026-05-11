import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasApi } from "../src/canvasApi";
import { extractCanvasFileId, moduleItemToFallbackFileNode, moduleItemToFileNode } from "../src/moduleFiles";
import { listModuleFiles } from "../src/moduleFiles";

describe("module files", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("maps module item paths and lock states", () => {
    const node = moduleItemToFileNode(
      { id: 1, name: "Week 1", position: 1 },
      {
        id: 2,
        type: "File",
        title: "Syllabus",
        content_id: 10,
        position: 3,
        content_details: { locked_for_user: true, lock_explanation: "Complete previous item" }
      },
      { id: 10, filename: "syllabus.pdf", url: "/files/10/download" }
    );

    expect(node.folderPath).toEqual(["Modules", "01 - Week 1"]);
    expect(node.displayName).toBe("03 - Syllabus");
    expect(node.selectable).toBe(false);
    expect(node.disabledReason).toBe("Complete previous item");
  });

  it("deduplicates repeated Canvas file ids", async () => {
    let fileFetches = 0;
    const api = {
      courseId: "course-1",
      getAllPages: async (path: string) => {
        if (path.includes("/modules?")) {
          return [
            {
              id: 1,
              name: "Week 1",
              position: 1,
              items: [
                { id: 10, type: "File", content_id: 50, title: "Slides", position: 1 },
                { id: 11, type: "File", content_id: 50, title: "Slides again", position: 2 }
              ]
            }
          ];
        }
        return [];
      },
      getFileById: async () => {
        fileFetches += 1;
        return { id: 50, filename: "slides.pdf", url: "/files/50/download" };
      }
    } as unknown as CanvasApi;

    const files = await listModuleFiles(api);

    expect(files).toHaveLength(1);
    expect(fileFetches).toBe(1);
  });

  it("falls back when module file metadata is forbidden", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const api = {
      origin: "https://canvas.ucsd.edu",
      courseId: "74489",
      getAllPages: async () => [
        {
          id: 1,
          name: "Course notes",
          position: 2,
          items: [{ id: 10, type: "File", content_id: 12345, title: "notes.pdf", position: 3 }]
        }
      ],
      getFileById: async () => {
        throw new Error("403");
      }
    } as unknown as CanvasApi;

    const files = await listModuleFiles(api);

    expect(files).toHaveLength(1);
    expect(files[0]?.downloadUrl).toBe("https://canvas.ucsd.edu/files/12345/download?download_frd=1");
    expect(files[0]?.selectable).toBe(true);
  });

  it("extracts file ids from visible Canvas module file links", () => {
    expect(extractCanvasFileId("https://canvas.ucsd.edu/courses/74489/files/12345?module_item_id=9", "74489", "https://canvas.ucsd.edu")).toBe(
      "12345"
    );
    expect(extractCanvasFileId("https://canvas.ucsd.edu/files/12345/download?download_frd=1", "74489", "https://canvas.ucsd.edu")).toBe(
      "12345"
    );
    expect(extractCanvasFileId("https://example.com/courses/74489/files/12345", "74489", "https://canvas.ucsd.edu")).toBeNull();
  });

  it("creates safe same-origin fallback download URLs from module items", () => {
    const node = moduleItemToFallbackFileNode(
      "https://canvas.ucsd.edu",
      { id: 1, name: "Course notes", position: 3 },
      { id: 2, type: "File", title: "lecture.pdf", content_id: 12345, position: 4, content_details: { size: 100 } }
    );

    expect(node.downloadUrl).toBe("https://canvas.ucsd.edu/files/12345/download?download_frd=1");
    expect(node.folderPath).toEqual(["Modules", "03 - Course notes"]);
    expect(node.selectable).toBe(true);
  });
});
