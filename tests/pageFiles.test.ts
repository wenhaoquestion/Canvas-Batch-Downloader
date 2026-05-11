import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasApi } from "../src/canvasApi";
import { fileNodesFromHtml, listLinkedCanvasPageFilesFromVisiblePage, listModulePageFiles } from "../src/pageFiles";

describe("page file links", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts Canvas file links from page HTML", () => {
    installDomParser();

    const files = fileNodesFromHtml(
      '<p><a href="/courses/74960/files/12345?wrap=1">Reading.pdf</a></p>',
      "Week 2",
      "74960",
      "https://canvas.ucsd.edu"
    );

    expect(files).toHaveLength(1);
    expect(files[0]?.displayName).toBe("Reading.pdf");
    expect(files[0]?.downloadUrl).toBe("https://canvas.ucsd.edu/files/12345/download?download_frd=1");
    expect(files[0]?.folderPath).toEqual(["Pages", "Week 2"]);
  });

  it("fetches linked Canvas pages from the visible current page", async () => {
    installDomParser();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response('<html><h1>Week 2</h1><a href="/courses/74960/files/999">Slides.pptx</a></html>', {
        status: 200,
        headers: { "content-type": "text/html" }
      })
    );

    const root = {
      querySelectorAll: () => [
        anchor("https://canvas.ucsd.edu/courses/74960/pages/week-2", "Week 2"),
        anchor("https://example.com/courses/74960/pages/not-canvas", "External"),
        anchor("#", "Week 3", {
          "data-api-endpoint": "https://canvas.ucsd.edu/api/v1/courses/74960/pages/week-3"
        })
      ]
    } as unknown as ParentNode;

    const files = await listLinkedCanvasPageFilesFromVisiblePage("74960", "https://canvas.ucsd.edu", root);

    expect(files).toHaveLength(1);
    expect(files[0]?.displayName).toBe("Slides.pptx");
  });

  it("extracts file links from Canvas Page module items", async () => {
    installDomParser();
    const api = {
      origin: "https://canvas.ucsd.edu",
      courseId: "74960",
      getAllPages: async (path: string) => {
        if (path.includes("/modules?")) {
          return [
            {
              id: 1,
              name: "Weekly Modules",
              items: [
                {
                  id: 10,
                  type: "Page",
                  title: "Week 2 | Travel and Trade, Black Death",
                  page_url: "week-2-travel-and-trade-black-death"
                }
              ]
            }
          ];
        }
        return [];
      },
      fetchJson: async (path: string) => {
        expect(path).toContain("/api/v1/courses/74960/pages/week-2-travel-and-trade-black-death");
        return {
          url: "week-2-travel-and-trade-black-death",
          title: "Week 2 | Travel and Trade, Black Death",
          body: '<p><a href="/courses/74960/files/777">Black Death.pdf</a></p>'
        };
      }
    } as unknown as CanvasApi;

    const files = await listModulePageFiles(api);

    expect(files).toHaveLength(1);
    expect(files[0]?.displayName).toBe("Black Death.pdf");
    expect(files[0]?.downloadUrl).toBe("https://canvas.ucsd.edu/files/777/download?download_frd=1");
    expect(files[0]?.folderPath).toEqual(["Pages", "Weekly Modules", "Week 2 | Travel and Trade, Black Death"]);
  });
});

function anchor(href: string, textContent: string, attrs: Record<string, string> = {}): HTMLAnchorElement {
  return {
    href,
    textContent,
    getAttribute: (name: string) => attrs[name] ?? (name === "href" ? href : null)
  } as unknown as HTMLAnchorElement;
}

function installDomParser(): void {
  class TestDomParser {
    parseFromString(html: string): Document {
      const anchors = [...html.matchAll(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gis)].map((match) =>
        anchor(`about:blank${match[1] ?? ""}`, stripTags(match[2] ?? ""), { href: match[1] ?? "" })
      );
      return {
        querySelectorAll: (selector: string) => (selector === "a[href]" ? anchors : []),
        querySelector: () => ({ textContent: stripTags(html.match(/<h1[^>]*>(.*?)<\/h1>/is)?.[1] ?? "") })
      } as unknown as Document;
    }
  }

  vi.stubGlobal("DOMParser", TestDomParser);
}

function stripTags(value: string): string {
  return value.replace(/<[^>]*>/g, "").trim();
}
