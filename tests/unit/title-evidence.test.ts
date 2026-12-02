import { it, expect } from "vitest";
import {
  buildTitleSnapshot,
  restoreTitleSearch,
  profileText,
} from "../../src/search/title-search";
import type { Folder, Bookmark } from "../../src/contracts/domain";
const folder: Folder = {
  id: "a",
  parentId: "bar",
  path: "AI / 浏览器",
  title: "浏览器",
  index: 0,
  revision: 1,
  canAddChildren: true,
  canModifySelf: true,
};
it("Chinese and multi-token title evidence survives export/import and deduplicates URLs", async () => {
  const rows: Bookmark[] = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    parentId: "a",
    index: 0,
    title: "浏览器自动化 Playwright 入门",
    url: "https://same.example/",
  }));
  rows.push({
    id: "b",
    parentId: "b",
    index: 0,
    title: "浏览器自动化 Playwright",
    url: "https://other.example/",
  });
  const snapshots = await buildTitleSnapshot(rows);
  const search = restoreTitleSearch([
    { id: "rows", generation: "g", rows },
    ...snapshots.map((s) => ({
      id: s.key,
      generation: "g",
      exportKey: s.key,
      serialized: s.data,
    })),
  ]);
  expect(
    search("浏览器 Playwright", [folder, { ...folder, id: "b" }]).map(
      (h) => h.folderId,
    ),
  ).toEqual(["a", "b"]);
  expect(search("浏览器", [{ ...folder, canAddChildren: false }])).toEqual([]);
});
it("profiles bound size, diversify samples and never include URLs", () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({
    id: String(i),
    parentId: "a",
    index: 0,
    title: `标题${i}`.repeat(100),
    url: `https://${i % 3}.example/secret?q=private-${i}`,
  }));
  const text = profileText(folder, rows);
  expect(text.length).toBeLessThanOrEqual(1800);
  expect(text).not.toContain("https://");
  expect(text).not.toContain("private-");
  expect(text.split("；")).toHaveLength(30);
});
