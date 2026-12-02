import { describe, it, expect } from "vitest";
import { flattenTree, folderCapabilities } from "../../src/bookmarks/mirror";
import { createFolderSearch } from "../../src/search/folder-search";
const tree = [
  {
    id: "root",
    title: "",
    children: [
      {
        id: "bar",
        parentId: "root",
        title: "书签栏",
        folderType: "bookmarks-bar",
        children: [
          { id: "a", parentId: "bar", title: "浏览器自动化" },
          { id: "b", parentId: "bar", title: "C++" },
          { id: "c", parentId: "bar", title: "C#" },
          {
            id: "managed",
            parentId: "bar",
            title: "管理",
            unmodifiable: "managed",
            children: [{ id: "child", parentId: "managed", title: "子目录" }],
          },
        ],
      },
    ],
  },
];
describe("folder capabilities and retrieval", () => {
  it("keeps bar and empty folders but excludes managed descendants", () => {
    const { folders } = flattenTree(tree, 1);
    expect(folders.find((f) => f.id === "bar")).toMatchObject({
      canAddChildren: true,
      canModifySelf: false,
    });
    expect(folders.find((f) => f.id === "child")?.canAddChildren).toBe(false);
    expect(folders.some((f) => f.id === "root")).toBe(false);
    expect(folderCapabilities(tree[0]!, []).canAddChildren).toBe(false);
  });
  it("preserves technical symbols and searches initials", () => {
    const search = createFolderSearch(flattenTree(tree, 1).folders);
    expect(search("llqzdh", 20)[0]?.folderId).toBe("a");
    expect(search("C++", 20)[0]?.folderId).toBe("b");
    expect(search("C#", 20)[0]?.folderId).toBe("c");
    expect(search("管理", 20)).toEqual([]);
  });
});
