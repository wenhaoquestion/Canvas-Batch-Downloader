import { describe, expect, it } from "vitest";
import { createFlatFolderTree, flattenFiles, getFileDisabledReason, toFileNode } from "../src/fileModel";

describe("file accessibility", () => {
  it("marks locked and hidden files as disabled", () => {
    expect(getFileDisabledReason({ id: 1, url: "/files/1", locked_for_user: true })).toContain("Locked");
    expect(getFileDisabledReason({ id: 2, url: "/files/2", hidden: true })).toContain("Hidden");
  });

  it("requires a URL", () => {
    const node = toFileNode({ id: 1, filename: "a.pdf" }, []);
    expect(node.selectable).toBe(false);
  });
});

describe("folder tree helpers", () => {
  it("flattens folder trees", () => {
    const file = toFileNode({ id: 1, filename: "a.pdf", url: "/files/1" }, []);
    const tree = createFlatFolderTree([file]);
    expect(flattenFiles(tree)).toHaveLength(1);
  });
});
