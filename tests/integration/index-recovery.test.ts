import { it, expect, vi } from "vitest";
import { indexHarness } from "../helpers/index-harness";
import { Indexer } from "../../src/indexing/scheduler";
import { Providers } from "../../src/providers/client";
import { createTransport } from "../../src/providers/transport";
it("publishes complete title snapshots, restores after restart, and does not call cloud", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.indexer.runBatch("local");
    expect(await h.indexer.searchTitles("浏览器")).toEqual([]);
    await h.restart();
    await h.refresh();
    await h.finish();
    expect((await h.indexer.searchTitles("浏览器"))[0]?.folderId).toBe(
      "folder",
    );
    const generation = (await h.db.indexJobs.get("local"))!.generation;
    await h.restart();
    await h.refresh();
    expect((await h.indexer.searchTitles("Playwright"))[0]?.folderId).toBe(
      "folder",
    );
    expect((await h.db.indexJobs.get("local"))!.generation).toBe(generation);
    expect(h.calls).toBe(0);
  } finally {
    h.close();
  }
});
it("discards an old generation changed immediately before publication", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    h.setCheckpoint(async (point) => {
      if (point !== "before-publish") return;
      h.setCheckpoint(async () => {});
      h.nodes.get("folder")!.title = "改名后的目录";
      await h.refresh();
    });
    await h.finish();
    expect(await h.indexer.searchTitles("浏览器")).toEqual([]);
    await h.finish();
    expect((await h.indexer.searchTitles("浏览器"))[0]?.path).toContain(
      "改名后的目录",
    );
    h.nodes.delete("folder");
    h.nodes.delete("b1");
    await h.refresh();
    expect(await h.indexer.searchTitles("浏览器")).toEqual([]);
    await h.finish();
    expect(await h.indexer.searchTitles("浏览器")).toEqual([]);
  } finally {
    h.close();
  }
});
it("a newer source invalidates a batch after reading without publishing partial data", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    h.setCheckpoint(async (point) => {
      if (point !== "after-read") return;
      h.setCheckpoint(async () => {});
      h.nodes.get("b1")!.title = "向量数据库";
      await h.refresh();
    });
    await h.indexer.runBatch("local");
    await h.finish();
    expect(await h.indexer.searchTitles("浏览器")).toEqual([]);
    expect((await h.indexer.searchTitles("向量"))[0]?.folderId).toBe("folder");
  } finally {
    h.close();
  }
});
it("resumes local expired leases but never automatically retries an issued cloud batch", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.db.indexJobs.update("local", {
      status: "running",
      attemptId: "retired",
      leaseUntil: Date.now() + 50_000,
    });
    await h.restart();
    await h.finish();
    await h.configure();
    await h.indexer.startSemantic();
    await h.db.indexJobs.update("semantic", {
      status: "running",
      attemptId: "retired",
      leaseUntil: Date.now(),
    });
    await h.restart();
    await h.indexer.runBatch("semantic");
    expect((await h.db.indexJobs.get("semantic"))?.status).toBe("uncertain");
    expect(h.calls).toBe(0);
    await h.indexer.startSemantic(true);
    await h.indexer.runBatch("semantic");
    expect((await h.db.indexJobs.get("semantic"))?.status).toBe("ready");
    expect(h.calls).toBe(1);
  } finally {
    h.close();
  }
});
it("does not publish vectors from a changed provider configuration", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.finish();
    await h.configure();
    await h.indexer.startSemantic();
    h.setTransport(async (body) => {
      await h.configure("different-model");
      return {
        data: body.input.map((_: string, index: number) => ({
          index,
          embedding: [1, 2],
        })),
      };
    });
    await h.indexer.runBatch("semantic");
    expect(await h.db.vectors.count()).toBe(0);
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic")?.stale,
    ).toBe(true);
    expect(await h.indexer.searchVectors(new Float32Array([1, 2]), 1)).toEqual(
      [],
    );
  } finally {
    h.close();
  }
});
it("rejects malformed batches atomically while manual and title queries remain usable", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.finish();
    await h.configure();
    await h.indexer.startSemantic();
    h.setTransport(async () => ({
      data: [
        { index: 0, embedding: [1] },
        { index: 0, embedding: [1] },
      ],
    }));
    await h.indexer.runBatch("semantic");
    expect(await h.db.vectors.count()).toBe(0);
    expect((await h.db.indexJobs.get("semantic"))?.errorCode).toBe(
      "invalid-response",
    );
    expect(await h.indexer.searchTitles("浏览器")).toHaveLength(1);
    await h.indexer.runBatch("semantic");
    expect(h.calls).toBe(1);
  } finally {
    h.close();
  }
});
it("recovers after a storage failure without activating a partial generation", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    h.setCheckpoint(async (point) => {
      if (point === "before-publish")
        throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    await h.finish();
    expect((await h.db.indexJobs.get("local"))?.status).toBe("error");
    expect(await h.indexer.searchTitles("浏览器")).toEqual([]);
    h.setCheckpoint(async () => {});
    await h.restart();
    await h.indexer.retryLocal();
    await h.finish();
    expect(await h.indexer.searchTitles("浏览器")).toHaveLength(1);
  } finally {
    h.close();
  }
});

it("rejects dimensional drift across batches and preserves the last committed cursor", async () => {
  const h = await indexHarness();
  try {
    for (let n = 0; n < 34; n++)
      h.nodes.set(`folder-${n}`, {
        id: `folder-${n}`,
        parentId: "bar",
        title: `分类${n}`,
      });
    await h.refresh();
    await h.finish();
    await h.configure();
    await h.indexer.startSemantic();
    await h.indexer.runBatch("semantic");
    expect((await h.db.indexJobs.get("semantic"))?.cursor).toBe(32);
    h.setTransport(async (body) => ({
      data: body.input.map((_: string, index: number) => ({
        index,
        embedding: [1, 2, 3],
      })),
    }));
    await h.indexer.runBatch("semantic");
    expect((await h.db.indexJobs.get("semantic"))?.errorCode).toBe(
      "invalid-response",
    );
    expect(await h.db.vectors.count()).toBe(32);
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
  } finally {
    h.close();
  }
});

it("shares a lease between concurrent runners and excludes stale vectors after configuration changes", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.finish();
    await h.configure();
    await h.indexer.startSemantic();
    await Promise.all([
      h.indexer.runBatch("semantic"),
      h.indexer.runBatch("semantic"),
    ]);
    expect(h.calls).toBe(1);
    expect(
      (await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1)).length,
    ).toBeGreaterThan(0);
    await h.configure("different-model");
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
  } finally {
    h.close();
  }
});
it("filters newly excluded site titles at semantic dispatch even when stored profiles predate exclusion", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.finish();
    await h.configure();
    const sent: string[] = [];
    const providers = new Providers(async (_c, _p, body: any) => {
      sent.push(...body.input);
      return {
        data: body.input.map((_: string, index: number) => ({
          index,
          embedding: [1, 2],
        })),
      };
    });
    const indexer = new Indexer(
      h.db,
      h.vault,
      providers,
      Date.now,
      async () => {},
      async () => ["https://example.test"],
    );
    await indexer.startSemantic();
    await indexer.runBatch("semantic");
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.join(" ")).not.toContain("Playwright");
    expect(sent.join(" ")).toContain("目录：");
  } finally {
    h.close();
  }
});

it.each(["site", "folder", "tree"])(
  "rechecks the %s boundary after permission lookup and allows an explicit fresh index",
  async (change) => {
    const h = await indexHarness();
    try {
      await h.refresh();
      await h.finish();
      await h.configure();
      let sites: string[] = [];
      let folders: string[] = [];
      const treeRevision = (await h.db.meta.get("treeRevision"))!.value;
      const permission = vi
        .fn(async () => true)
        .mockImplementationOnce(async () => {
          if (change === "site") sites = ["https://example.test"];
          if (change === "folder") folders = ["folder"];
          if (change === "tree")
            await h.db.meta.put({
              key: "treeRevision",
              value: treeRevision + 1,
            });
          return true;
        });
      const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
        const { input } = JSON.parse(String(init?.body)) as { input: string[] };
        return Response.json({
          data: input.map((_, index) => ({ index, embedding: [1, 2] })),
        });
      });
      const indexer = new Indexer(
        h.db,
        h.vault,
        new Providers(createTransport(h.vault, permission, fetcher)),
        Date.now,
        async () => {},
        async () => sites,
        async () => folders,
      );
      await indexer.startSemantic();
      expect(await indexer.runBatch("semantic")).toBe(false);
      expect(permission).toHaveBeenCalledOnce();
      expect(fetcher).not.toHaveBeenCalled();
      expect(await h.db.vectors.count()).toBe(0);

      await h.db.meta.put({ key: "treeRevision", value: treeRevision + 1 });
      await indexer.ensureIndex();
      while (await indexer.runBatch("local")) {}
      await indexer.startSemantic(true);
      expect(await indexer.runBatch("semantic")).toBe(true);
      expect(fetcher).toHaveBeenCalledOnce();
      const payload = String(fetcher.mock.calls[0]![1]!.body);
      expect(payload.includes("Playwright")).toBe(change === "tree");
      expect((await h.db.indexJobs.get("semantic"))?.status).toBe("ready");
    } finally {
      h.close();
    }
  },
);

it("invalidates derived indexes on portrait publication without replaying paid embedding automatically", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.finish();
    await h.configure();
    await h.indexer.startSemantic();
    await h.indexer.runBatch("semantic");
    const calls = h.calls;
    await h.db.meta.put({ key: "portraitRevision", value: 1 });
    expect((await h.indexer.indexProgress()).every((j) => j.stale)).toBe(true);
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
    await h.indexer.ensureIndex();
    await h.finish();
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    expect(h.calls).toBe(calls);
    expect((await h.db.indexJobs.get("local"))?.portraitRevision).toBe(1);
  } finally {
    h.close();
  }
});

it("executes searchTitlesBatch in query order, honors preloadedFolders, ignored folders, limit=0, and stale fallback", async () => {
  const h = await indexHarness();
  try {
    expect(await h.indexer.searchTitlesBatch([])).toEqual([]);
    expect(await h.indexer.searchTitlesBatch(["浏览器", "Playwright"])).toEqual(
      [[], []],
    );

    await h.refresh();
    await h.finish();

    const batch = await h.indexer.searchTitlesBatch([
      "浏览器",
      "Playwright",
      "不存在的关键词",
    ]);
    expect(batch).toHaveLength(3);
    expect(batch[0]![0]?.folderId).toBe("folder");
    expect(batch[1]![0]?.folderId).toBe("folder");
    expect(batch[2]).toEqual([]);

    expect(await h.indexer.searchTitlesBatch(["浏览器"], 0)).toEqual([[]]);

    const preloaded = await h.db.folders.toArray();
    const foldersSpy = vi.spyOn(h.db.folders, "toArray");
    const preloadedHits = await h.indexer.searchTitlesBatch(
      ["浏览器", "Playwright"],
      20,
      preloaded,
    );
    expect(foldersSpy).not.toHaveBeenCalled();
    expect(preloadedHits[0]![0]?.folderId).toBe("folder");

    expect(await h.indexer.searchTitlesBatch(["浏览器"], 20, [])).toEqual([[]]);
    expect(foldersSpy).not.toHaveBeenCalled();

    await h.ignoreFolders(["folder"]);
    expect(
      await h.indexer.searchTitlesBatch(["浏览器"], 20, preloaded),
    ).toEqual([[]]);
  } finally {
    h.close();
  }
});
