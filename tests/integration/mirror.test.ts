import { it, expect } from "vitest";
import { folderCapabilities, Mirror } from "../../src/bookmarks/mirror";
import { harness } from "../helpers/harness";
it("reconciles events during initial read, moves and deleted subtrees", async () => {
  const h = await harness();
  try {
    const original = h.g.getTree;
    const mirror = new Mirror(h.db, h.g);
    let first = true;
    h.g.getTree = async () => {
      const tree = await original();
      if (first) {
        first = false;
        h.nodes.get("folder")!.title = "改名";
        mirror.invalidate();
      }
      return tree;
    };
    await mirror.refresh();
    expect((await h.db.folders.get("folder"))?.path).toBe("书签栏 / 改名");
    h.nodes.set("leaf", { id: "leaf", parentId: "folder", title: "后代" });
    mirror.invalidate();
    await mirror.refresh();
    h.nodes.get("folder")!.title = "再次改名";
    mirror.invalidate();
    await mirror.refresh();
    expect((await h.db.folders.get("leaf"))?.path).toContain("再次改名");
    h.nodes.delete("folder");
    h.nodes.delete("leaf");
    mirror.invalidate();
    await mirror.refresh();
    expect(await h.db.folders.get("leaf")).toBeUndefined();
  } finally {
    h.close();
  }
});

it("reuses prepared folder input across queries and bookmark-only changes", async () => {
  const h = await harness();
  try {
    const mirror = new Mirror(h.db, h.g);
    const first = await mirror.folders();
    expect(await mirror.folders()).toBe(first);
    await h.g.create({
      parentId: "folder",
      title: "New page",
      url: "https://example.test/cache",
    });
    mirror.invalidate();
    expect(await mirror.folders()).toBe(first);
    h.nodes.get("folder")!.title = "Changed folder";
    mirror.invalidate();
    const updated = await mirror.folders();
    expect(updated).not.toBe(first);
    expect(updated.find((f) => f.id === "folder")?.title).toBe(
      "Changed folder",
    );
  } finally {
    h.close();
  }
});

it("marks managed and unmodifiable folders and their descendants non-writable via folderCapabilities", () => {
  const root = { id: "root", title: "" };
  const managed = {
    id: "m",
    parentId: "root",
    title: "Managed",
    folderType: "managed" as const,
  };
  const child = { id: "c", parentId: "m", title: "Child" };
  expect(folderCapabilities(managed, [root])).toEqual({
    canAddChildren: false,
    canModifySelf: false,
  });
  expect(folderCapabilities(child, [managed, root])).toEqual({
    canAddChildren: false,
    canModifySelf: false,
  });
});
