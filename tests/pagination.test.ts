import { describe, expect, it } from "vitest";
import { parseLinkHeader } from "../src/pagination";

describe("parseLinkHeader", () => {
  it("parses Canvas pagination links", () => {
    const parsed = parseLinkHeader(
      '<https://canvas.example/api/v1/files?page=2>; rel="next", <https://canvas.example/api/v1/files?page=1>; rel="prev", <https://canvas.example/api/v1/files?page=9>; rel="last"'
    );
    expect(parsed.next).toBe("https://canvas.example/api/v1/files?page=2");
    expect(parsed.prev).toBe("https://canvas.example/api/v1/files?page=1");
    expect(parsed.last).toBe("https://canvas.example/api/v1/files?page=9");
  });

  it("tolerates whitespace and unquoted rel values", () => {
    const parsed = parseLinkHeader(' <https://canvas.example/first> ; rel=first , <https://canvas.example/next> ; rel = "next" ');
    expect(parsed.first).toBe("https://canvas.example/first");
    expect(parsed.next).toBe("https://canvas.example/next");
  });

  it("returns an empty object for missing headers", () => {
    expect(parseLinkHeader(null)).toEqual({});
  });
});
