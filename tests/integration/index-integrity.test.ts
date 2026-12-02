import { expect, it, vi } from "vitest";
import { indexHarness } from "../helpers/index-harness";
import { INDEX_FORMAT, PREVIOUS_INDEX_FORMAT } from "../../src/indexing/types";

async function ready() {
  const h = await indexHarness();
  await h.refresh();
  await h.finish();
  await h.configure();
  await h.indexer.startSemantic();
  while (await h.indexer.runBatch("semantic")) {}
  return h;
}

it("rebuilds legacy profiles locally and reuses only vectors whose inputs remain in scope", async () => {
  const h = await indexHarness();
  try {
    h.nodes.set("private", {
      id: "private",
      parentId: "bar",
      title: "Private",
    });
    await h.ignoreFolders(["private"]);
    await h.refresh();
    await h.finish();
    await h.configure();
    await h.indexer.startSemantic();
    while (await h.indexer.runBatch("semantic")) {}
    const calls = h.calls;
    // Persisted state from the previous version: a ready folder profile still
    // contains the title of a bookmark that now belongs to the excluded subtree.
    await h.db.bookmarks.update("b1", { parentId: "private" });
    await h.db.indexJobs
      .toCollection()
      .modify({ format: PREVIOUS_INDEX_FORMAT });
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
    await h.indexer.ensureIndex();
    await h.finish();
    expect((await h.db.indexJobs.get("local"))?.format).toBe(INDEX_FORMAT);
    expect(
      (await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1)).map(
        (row) => row.folderId,
      ),
    ).toEqual(["bar"]);
    expect(h.calls).toBe(calls);
    const sent: string[] = [];
    h.setTransport(async (body) => {
      sent.push(...body.input);
      return {
        data: body.input.map((_: string, index: number) => ({
          index,
          embedding: [1, 0.5],
        })),
      };
    });
    await h.indexer.startSemantic(true);
    while (await h.indexer.runBatch("semantic")) {}
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain("Playwright");
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      reused: 1,
      embedded: 1,
      status: "ready",
    });
  } finally {
    h.close();
  }
});

it("does not advertise ready semantics when its persisted vectors are missing, including after warming the cache", async () => {
  const h = await ready();
  try {
    const calls = h.calls;
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).not.toEqual([]);
    const rows = await h.db.vectors.toArray();
    await h.db.vectors.delete(rows[0]!.id);
    const progress = (await h.indexer.indexProgress()).find(
      (j) => j.id === "semantic",
    );
    expect(progress?.stale).toBe(true);
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    expect(h.calls).toBe(calls);
    expect((await h.db.indexJobs.get("semantic"))?.status).toBe("ready");
  } finally {
    h.close();
  }
});

it("repairs missing vectors only after explicit retry and reuses the surviving paid vectors", async () => {
  const h = await ready();
  try {
    const rows = await h.db.vectors.toArray();
    const calls = h.calls;
    await h.db.vectors.delete(rows[0]!.id);
    await expect(h.indexer.startSemantic()).rejects.toMatchObject({
      code: "index-incomplete",
    });
    expect(h.calls).toBe(calls);
    await h.indexer.startSemantic(true);
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      status: "pending",
      cursor: 0,
    });
    const input: string[] = [];
    h.setTransport(async (body) => {
      input.push(...body.input);
      return {
        data: body.input.map((_: string, index: number) => ({
          index,
          embedding: [1, 0.5],
        })),
      };
    });
    while (await h.indexer.runBatch("semantic")) {}
    expect(input).toHaveLength(1);
    expect(await h.db.vectors.count()).toBe(rows.length);
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      status: "ready",
      embedded: 1,
      reused: rows.length - 1,
    });
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic")?.stale,
    ).toBe(false);
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).not.toEqual([]);
  } finally {
    h.close();
  }
});

it("a local rebuild keeps unchanged folders usable and excludes the changed folder", async () => {
  const h = await ready();
  try {
    const rows = await h.db.vectors.toArray();
    const calls = h.calls;
    h.nodes.get("b1")!.title = "changed bookmark title";
    await h.refresh();
    await h.finish();
    expect(await h.db.vectors.toArray()).toEqual(rows);
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic"),
    ).toMatchObject({ stale: false, needsUpdate: true, usableVectors: 1 });
    expect(
      (await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1)).map(
        (h) => h.folderId,
      ),
    ).toEqual(["bar"]);
    expect(h.calls).toBe(calls);
  } finally {
    h.close();
  }
});

it("does not count rows from another generation as coverage, even when the total row count matches", async () => {
  const h = await ready();
  try {
    const calls = h.calls;
    const rows = await h.db.vectors.toArray();
    for (const row of rows)
      await h.db.vectors.put({ ...row, generation: "obsolete:1" });
    expect(await h.db.vectors.count()).toBe(rows.length);
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic"),
    ).toMatchObject({ stale: true, incompleteVectors: true, storedVectors: 0 });
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    expect(h.calls).toBe(calls);
  } finally {
    h.close();
  }
});

it("keeps an intact ready index unchanged on an explicit retry", async () => {
  const h = await ready();
  try {
    const calls = h.calls;
    const job = await h.db.indexJobs.get("semantic");
    await h.indexer.startSemantic(true);
    expect(await h.db.indexJobs.get("semantic")).toEqual(job);
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic"),
    ).toMatchObject({
      stale: false,
      incompleteVectors: false,
      storedVectors: job!.total,
    });
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    expect(h.calls).toBe(calls);
  } finally {
    h.close();
  }
});

it("normalizes cosine scores regardless of magnitude, handles 1536-dim vectors, and rejects zero/non-finite queries", async () => {
  const h = await ready();
  try {
    const dim = 1536;
    const vecFolder = new Float32Array(dim);
    vecFolder[0] = 3;
    vecFolder[1] = 4;
    const vecBar = new Float32Array(dim);
    vecBar[1] = 10;

    await h.db.indexJobs.update("semantic", { dimension: dim });
    const rows = await h.db.vectors.toArray();
    for (const row of rows) {
      await h.db.vectors.put({
        ...row,
        values: row.folderId === "folder" ? vecFolder : vecBar,
      });
    }

    const querySmall = new Float32Array(dim);
    querySmall[0] = 0.3;
    querySmall[1] = 0.4;
    const queryLarge = new Float32Array(dim);
    queryLarge[0] = 300;
    queryLarge[1] = 400;

    const hitsSmall = await h.indexer.searchVectors(querySmall, 1);
    const hitsLarge = await h.indexer.searchVectors(queryLarge, 1);
    expect(hitsSmall[0]?.folderId).toBe("folder");
    expect(hitsSmall[0]?.score).toBeCloseTo(1, 5);
    expect(hitsLarge[0]?.score).toBeCloseTo(hitsSmall[0]!.score, 5);

    expect(await h.indexer.searchVectors(new Float32Array(dim), 1)).toEqual([]);
    const nanQuery = new Float32Array(dim);
    nanQuery[0] = NaN;
    expect(await h.indexer.searchVectors(nanQuery, 1)).toEqual([]);
  } finally {
    h.close();
  }
});

it("caches referenceRows across repeated calls and invalidates on scope, origin, portrait, config, or vector deletions", async () => {
  const h = await ready();
  try {
    let excluded: string[] = [];
    const { Indexer } = await import("../../src/indexing/scheduler");
    const { Providers } = await import("../../src/providers/client");
    let ignored: string[] = [];
    const customIndexer = new Indexer(
      h.db,
      h.vault,
      new Providers(async () => ({})),
      Date.now,
      async () => {},
      async () => excluded,
      async () => ignored,
    );

    const profilesSpy = vi.spyOn(h.db.profiles, "where");
    const foldersSpy = vi.spyOn(h.db.folders, "toArray");

    await customIndexer.searchVectors(new Float32Array([1, 0.5]), 1);
    const profilesAfterWarm = profilesSpy.mock.calls.length;
    const foldersAfterWarm = foldersSpy.mock.calls.length;

    await customIndexer.indexProgress();
    await customIndexer.searchVectors(new Float32Array([1, 0.5]), 1);
    expect(profilesSpy.mock.calls.length).toBe(profilesAfterWarm);
    expect(foldersSpy.mock.calls.length).toBe(foldersAfterWarm);

    // ignoredFolderIds change invalidates immediately
    ignored = ["folder"];
    const afterIgnore = await customIndexer.searchVectors(
      new Float32Array([1, 0.5]),
      1,
    );
    expect(afterIgnore.map((x) => x.folderId)).toEqual(["bar"]);
    ignored = [];

    // excludedOrigins change invalidates immediately
    excluded = ["https://example.test"];
    await customIndexer.searchVectors(new Float32Array([1, 0.5]), 1);
    expect(profilesSpy.mock.calls.length).toBeGreaterThan(profilesAfterWarm);
    excluded = [];

    // portraitRevision bump invalidates
    await h.db.meta.put({ key: "portraitRevision", value: 1 });
    expect(
      await customIndexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
    await h.db.meta.put({ key: "portraitRevision", value: 0 });
    expect(
      await customIndexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).not.toEqual([]);

    // direct vector deletion invalidates
    const firstRow = (await h.db.vectors.toArray())[0]!;
    await h.db.vectors.delete(firstRow.id);
    expect(
      await customIndexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);

    // configRevision change invalidates
    await h.db.vectors.put(firstRow);
    expect(
      await customIndexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).not.toEqual([]);
    await h.configure("different-model");
    expect(
      await customIndexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
  } finally {
    h.close();
  }
});
