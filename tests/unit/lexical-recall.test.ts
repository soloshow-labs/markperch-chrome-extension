import { it, expect } from "vitest";
import { lexicalRecall } from "../../src/search/lexical-recall";
import type { Hit } from "../../src/contracts/domain";
it("uses the stored hit rank and caps expanded queries at six distinct terms", async () => {
  const queries: string[] = [];
  const hit = (id: string, rank: number): Hit => ({
    folderId: id,
    title: id,
    path: id,
    source: "title",
    rank,
  });
  const actual = await lexicalRecall(
    "alpha beta gamma delta epsilon zeta eta",
    async (q) => {
      queries.push(q);
      return [hit("b", 5), hit("a", 1)];
    },
    async () => [hit("c", 0)],
  );
  expect(queries).toHaveLength(6);
  expect(queries).not.toContain("alpha beta gamma delta epsilon zeta eta");
  expect(actual.map((h) => h.folderId)).toEqual(["c", "a", "b"]);
  expect(actual.map((h) => h.rank)).toEqual([0, 1, 2]);
});

import { pageRecallQuery } from "../../src/search/page-query";
import { romanize } from "../../src/search/normalize";
import {
  buildTitleSnapshot,
  restoreTitleSearch,
} from "../../src/search/title-search";
import { createFolderSearch } from "../../src/search/folder-search";
import type { Folder } from "../../src/contracts/domain";

it.each(["description", "text"] as const)(
  "recalls an unfamiliar product from %s without using its own bookmark",
  async (field) => {
    const folders: Folder[] = [
      {
        id: "containers",
        parentId: "root",
        title: "Containers",
        path: "Engineering / Containers",
        index: 0,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
    ];
    const rows = [
      {
        id: "different-product",
        parentId: "containers",
        title: "container orchestration deployment",
        url: "https://historical.example/tool",
        index: 0,
      },
    ];
    const chunks = await buildTitleSnapshot(rows);
    const search = restoreTitleSearch([
      { id: "rows", generation: "test", rows },
      ...chunks.map((c) => ({
        id: c.key,
        generation: "test",
        exportKey: c.key,
        serialized: c.data,
      })),
    ]);
    const names = createFolderSearch(folders);
    const page = {
      title: "Acorn",
      [field]: "container orchestration deployment",
      headings: [],
      url: "https://acorn.example/",
    };
    const actual = await lexicalRecall(
      pageRecallQuery(page),
      async (q) => names(q, 20),
      async (q) => search(q, folders),
    );
    expect(actual[0]?.folderId).toBe("containers");
  },
);

it("does not spend bounded expansion slots on English function words", async () => {
  const queries: string[] = [];
  await lexicalRecall(
    "the and for with from this containers orchestration",
    async (q) => {
      queries.push(q);
      return [];
    },
    async () => [],
  );
  expect(queries).toEqual(["containers", "orchestration"]);
});

it("uses titlesBatch when provided and produces identical ranking to 3-arg fallback", async () => {
  const hit = (id: string, rank: number): Hit => ({
    folderId: id,
    title: id,
    path: id,
    source: "title",
    rank,
  });
  const folderMap: Record<string, Hit[]> = {
    rust: [hit("systems", 1)],
    async: [hit("concurrency", 0)],
  };
  const titleMap: Record<string, Hit[]> = {
    "rust async runtime": [hit("systems", 0)],
    rust: [hit("systems", 2), hit("cli", 1)],
    async: [hit("concurrency", 1)],
  };

  let singleTitleCalls = 0;
  const batchCalls: (readonly string[])[] = [];

  const batched = await lexicalRecall(
    "rust async runtime",
    async (q) => folderMap[q] ?? [],
    async () => {
      singleTitleCalls++;
      return [];
    },
    async (queries) => {
      batchCalls.push(queries);
      return queries.map((q) => titleMap[q] ?? []);
    },
  );

  const fallback = await lexicalRecall(
    "rust async runtime",
    async (q) => folderMap[q] ?? [],
    async (q) => titleMap[q] ?? [],
  );

  expect(singleTitleCalls).toBe(0);
  expect(batchCalls).toEqual([
    ["rust async runtime", "rust", "async", "runtime"],
  ]);
  expect(batched).toEqual(fallback);
});

it("handles stopword-only and whitespace-only queries cleanly without folder searches", async () => {
  const folderCalls: string[] = [];
  const titleCalls: string[] = [];
  const batchCalls: (readonly string[])[] = [];

  const stopOnly = await lexicalRecall(
    "the and for with a",
    async (q) => {
      folderCalls.push(q);
      return [];
    },
    async (q) => {
      titleCalls.push(q);
      return [];
    },
  );
  expect(stopOnly).toEqual([]);
  expect(folderCalls).toEqual([]);
  expect(titleCalls).toEqual(["the and for with a"]);

  const blank = await lexicalRecall(
    "   ",
    async (q) => {
      folderCalls.push(q);
      return [];
    },
    async (q) => {
      titleCalls.push(q);
      return [];
    },
    async (qs) => {
      batchCalls.push(qs);
      return [];
    },
  );
  expect(blank).toEqual([]);
  expect(folderCalls).toEqual([]);
  expect(batchCalls).toEqual([]);
});

it("deduplicates single-token queries so titles and titlesBatch are invoked once", async () => {
  const singleTitleCalls: string[] = [];
  const batchCalls: (readonly string[])[] = [];

  await lexicalRecall(
    "rust",
    async () => [],
    async (q) => {
      singleTitleCalls.push(q);
      return [];
    },
  );
  expect(singleTitleCalls).toEqual(["rust"]);

  await lexicalRecall(
    "Rust",
    async () => [],
    async () => [],
    async (qs) => {
      batchCalls.push(qs);
      return qs.map(() => []);
    },
  );
  expect(batchCalls).toEqual([["rust"]]);
});

it("normalizes CJK Compatibility Ideographs and preserves invisible-separated Han in romanize", () => {
  expect(romanize("\uF900")).toEqual(["qi", "q"]);
  expect(romanize("重\u200B庆")).toEqual(["zhong qing", "z q"]);
  expect(romanize("𠀀测试")).toEqual(["𠀀ceshi", "𠀀cs"]);
});

it("ignores pinyin subsequence noise and protects exact folder-name hits over generic title overlap", async () => {
  const actual = await lexicalRecall(
    "bullmq queue guide",
    async (token) =>
      token === "bullmq"
        ? [
            {
              folderId: "bullmq",
              title: "bullmq",
              path: "Engineering / MQ / bullmq",
              source: "name",
              rank: 1,
            },
            {
              folderId: "pinyin-false-positive",
              title: "状态管理",
              path: "Frontend / 状态管理",
              source: "pinyin",
              rank: 2,
            },
          ]
        : [
            {
              folderId: "pinyin-false-positive",
              title: "状态管理",
              path: "Frontend / 状态管理",
              source: "pinyin",
              rank: 1,
            },
          ],
    async (q) =>
      q === "queue" || q === "guide"
        ? [
            {
              folderId: "generic-titles",
              title: "Guides",
              path: "Reading / Guides",
              source: "title",
              rank: 1,
            },
          ]
        : [],
  );
  expect(actual.map((h) => h.folderId)).not.toContain("pinyin-false-positive");
  // Single rank-1 exact folder name match must rank cleanly ahead of a couple of generic title hits.
  expect(actual[0]?.folderId).toBe("bullmq");
});

it("honors a custom result limit on large bookmark trees", async () => {
  const manyHits: Hit[] = Array.from({ length: 30 }, (_, i) => ({
    folderId: `f-${i}`,
    title: `Folder ${i}`,
    path: `Root / Folder ${i}`,
    source: "title",
    rank: i,
  }));
  const defaultRes = await lexicalRecall(
    "rust",
    async () => [],
    async () => manyHits,
  );
  const wideRes = await lexicalRecall(
    "rust",
    async () => [],
    async () => manyHits,
    undefined,
    28,
  );
  expect(defaultRes).toHaveLength(20);
  expect(wideRes).toHaveLength(28);
});
