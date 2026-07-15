import { describe, expect, it } from "vitest";
import { mapConcurrent } from "../src/concurrency";

describe("mapConcurrent", () => {
  it("limits active work and preserves result order", async () => {
    let active = 0;
    let maxActive = 0;

    const results = await mapConcurrent([4, 3, 2, 1], 2, async (value) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await wait(value);
      active -= 1;
      return value * 10;
    });

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(results).toEqual([40, 30, 20, 10]);
  });
});

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}
