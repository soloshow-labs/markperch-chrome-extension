import { portraitInput } from "../../src/portraits/evidence";
import { it, expect } from "vitest";
import { indexHarness } from "../helpers/index-harness";
import Dexie from "dexie";
import { Database } from "../../src/storage/database";

type Harness = Awaited<ReturnType<typeof indexHarness>>;
it("upgrades the vector index without deleting a user's existing paid vectors", async () => {
  const name = `legacy-vectors-${crypto.randomUUID()}`;
  const old = new Dexie(name);
  old.version(3).stores({
    folders: "&id,parentId",
    bookmarks: "&id,parentId,url",
    operations: "&id,phase,updatedAt",
    undoOperations: "&id,&saveOperationId,phase,updatedAt",
    folderOperations: "&id,phase,updatedAt",
    preferenceEvents: "&operationId,status",
    meta: "&key",
    indexJobs: "&id",
    indexChunks: "&id,generation",
    profiles: "&id,generation",
    vectors: "&id,generation",
    portraits: "&folderId,status",
  });
  await old.table("vectors").put({
    id: "paid",
    generation: "legacy:1",
    folderId: "a",
    values: new Float32Array([1, 0.5]),
  });
  old.close();
  const db = new Database(name);
  try {
    await db.open();
    const rows = await db.vectors.where("folderId").equals("a").toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.values).toEqual(new Float32Array([1, 0.5]));
    expect(rows[0]!.sourceHash).toBeUndefined();
  } finally {
    db.close();
  }
});
async function semantic(h: Harness) {
  await h.indexer.startSemantic(true);
  for (let i = 0; i < 100 && (await h.indexer.runBatch("semantic")); i++) {}
}
async function ready(h: Harness) {
  await h.refresh();
  await h.finish();
  await h.configure();
  await semantic(h);
}

it("reuses exact inputs after restart and recomputes only a renamed folder, without automatic payment", async () => {
  const h = await indexHarness();
  try {
    await ready(h);
    const total = (await h.db.indexJobs.get("semantic"))!.total;
    const calls = h.calls;
    h.nodes.get("folder")!.title = "新目录名称";
    await h.refresh();
    await h.finish();
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    expect(h.calls).toBe(calls);
    expect(
      (await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1)).map(
        (h) => h.folderId,
      ),
    ).toEqual(["bar"]);
    await h.restart();
    await h.refresh();
    await h.finish();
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
    await semantic(h);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("新目录名称");
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      status: "ready",
      embedded: 1,
      reused: total - 1,
    });
    expect(await h.db.vectors.count()).toBe(total);
    await semantic(h);
    expect(sent).toHaveLength(1);
  } finally {
    h.close();
  }
});

it("removes deleted folders and reuses unchanged survivors with zero requests", async () => {
  const h = await indexHarness();
  try {
    await ready(h);
    const calls = h.calls;
    h.nodes.delete("folder");
    h.nodes.delete("b1");
    await h.refresh();
    await h.finish();
    expect(await h.db.vectors.where("folderId").equals("folder").count()).toBe(
      0,
    );
    expect(
      (await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1)).map(
        (h) => h.folderId,
      ),
    ).toEqual(["bar"]);
    await semantic(h);
    expect(h.calls).toBe(calls);
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      status: "ready",
      embedded: 0,
    });
  } finally {
    h.close();
  }
});

it("recomputes source and destination after a bookmark move, preserving other folders", async () => {
  const h = await indexHarness();
  try {
    h.nodes.set("destination", {
      id: "destination",
      parentId: "bar",
      title: "目标",
    });
    await ready(h);
    h.nodes.get("b1")!.parentId = "destination";
    await h.refresh();
    await h.finish();
    await semantic(h);
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      status: "ready",
      embedded: 2,
    });
  } finally {
    h.close();
  }
});

it("does not infer signatures for legacy vectors or reuse across provider configuration changes", async () => {
  const h = await indexHarness();
  try {
    await ready(h);
    const total = (await h.db.indexJobs.get("semantic"))!.total;
    await h.db.vectors.toCollection().modify((v) => {
      delete v.sourceHash;
    });
    await h.db.meta.put({ key: "portraitRevision", value: 1 });
    await h.indexer.ensureIndex();
    await h.finish();
    await semantic(h);
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      embedded: total,
      reused: 0,
    });
    await h.configure("different-model");
    await semantic(h);
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      embedded: total,
      reused: 0,
    });
  } finally {
    h.close();
  }
});

it("reuses vectors when a local rebuild changes no embedding text", async () => {
  const h = await indexHarness();
  try {
    await ready(h);
    const calls = h.calls;
    await h.db.meta.put({ key: "portraitRevision", value: 1 });
    await h.indexer.ensureIndex();
    await h.finish();
    await semantic(h);
    expect(h.calls).toBe(calls);
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      status: "ready",
      embedded: 0,
    });
  } finally {
    h.close();
  }
});

it("rejects a changed source during a paid delta and keeps the generation unavailable", async () => {
  const h = await indexHarness();
  try {
    await ready(h);
    h.nodes.get("folder")!.title = "first rename";
    await h.refresh();
    await h.finish();
    h.setTransport(async (body) => {
      h.nodes.get("folder")!.title = "second rename";
      await h.refresh();
      return {
        data: body.input.map((_: string, index: number) => ({
          index,
          embedding: [1, 0.5],
        })),
      };
    });
    await h.indexer.startSemantic();
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic")?.stale,
    ).toBe(true);
  } finally {
    h.close();
  }
});

it("keeps unchanged reference folders usable after a bookmark is added, without automatic embedding", async () => {
  const h = await indexHarness();
  try {
    await ready(h);
    const calls = h.calls;
    await h.g.create({
      parentId: "folder",
      title: "New unrelated title",
      url: "https://new.example/page",
    });
    await h.refresh();
    await h.finish();
    const hits = await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1);
    expect(hits.map((h) => h.folderId)).toEqual(["bar"]);
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic"),
    ).toMatchObject({ stale: false, needsUpdate: true, usableVectors: 1 });
    expect(h.calls).toBe(calls);
    await semantic(h);
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      embedded: 1,
      reused: 1,
    });
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic"),
    ).toMatchObject({ stale: false, needsUpdate: false, usableVectors: 2 });
  } finally {
    h.close();
  }
});

it("keeps paid vectors usable and makes no embedding request when only a key is rotated, including legacy configurations", async () => {
  const h = await indexHarness();
  try {
    await ready(h);
    const original = (await h.vault.config("embedding"))!;
    // Existing installations have no separate content revision yet.
    await h.credentials.configs.put({
      capability: original.capability,
      provider: original.provider,
      endpoint: original.endpoint,
      model: original.model,
      revision: original.revision,
    });
    const rows = await h.db.vectors.toArray(),
      calls = h.calls;
    await h.vault.save({
      ...original,
      expectedRevision: original.revision,
      secret: "synthetic-replacement-only",
    });
    const updated = (await h.vault.config("embedding"))!;
    expect(updated.revision).toBe(2);
    expect(await h.vault.secret(updated)).toBe("synthetic-replacement-only");
    await expect(h.vault.secret(original)).rejects.toMatchObject({
      code: "credentials",
    });
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toHaveLength(2);
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic")?.stale,
    ).toBe(false);
    await semantic(h);
    expect(await h.db.vectors.toArray()).toEqual(rows);
    expect(h.calls).toBe(calls);
    h.nodes.get("b1")!.title = "Changed title after key rotation";
    await h.refresh();
    await h.finish();
    await semantic(h);
    expect(await h.db.indexJobs.get("semantic")).toMatchObject({
      embedded: 1,
      reused: 1,
    });
  } finally {
    h.close();
  }
});

it("stops a pending job after a bookmark change and permits explicit restart against current data", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.finish();
    await h.configure();
    await h.indexer.startSemantic();
    const old = (await h.db.indexJobs.get("semantic"))!;
    await h.g.create({
      parentId: "folder",
      title: "Changed bookmark",
      url: "https://new.example/page",
    });
    await h.refresh();
    await h.finish();
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic"),
    ).toMatchObject({ status: "pending", stale: true });
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    expect(h.calls).toBe(0);
    await h.indexer.startSemantic(true);
    const restarted = (await h.db.indexJobs.get("semantic"))!;
    expect(restarted.generation).not.toBe(old.generation);
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic"),
    ).toMatchObject({ status: "pending", stale: false });
    expect(h.calls).toBe(0);
    while (await h.indexer.runBatch("semantic")) {}
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "semantic"),
    ).toMatchObject({ status: "ready", stale: false });
    expect(h.calls).toBe(1);
  } finally {
    h.close();
  }
});

it("invalidates warmed referenceCache after portrait publication and local rebuild", async () => {
  const h = await indexHarness();
  try {
    await ready(h);
    const warmed = await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1);
    expect(warmed.length).toBeGreaterThan(0);

    await h.db.portraits.put({
      folderId: "folder",
      sourceHash: "h",
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: 1,
      pagesRead: 0,
      pagesAvailable: 0,
      updatedAt: Date.now(),
      usage: { requests: 1, measured: 1, input: 10, output: 5 },
      portrait: {
        purpose: "已发布画像",
        includes: [],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
    });
    await h.db.meta.put({ key: "portraitRevision", value: 1 });
    await h.indexer.ensureIndex();
    await h.finish();
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
  } finally {
    h.close();
  }
});

it("skips corrupted zero/NaN vector rows without emitting NaN scores while keeping storedCount accurate", async () => {
  const h = await indexHarness();
  try {
    await ready(h);
    const rows = await h.db.vectors.toArray();
    const bad = rows.find((r) => r.folderId === "folder")!;
    await h.db.vectors.put({
      ...bad,
      values: new Float32Array([0, 0]),
    });

    const hits = await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1);
    expect(hits.map((x) => x.folderId)).toEqual(["bar"]);
    expect(Number.isFinite(hits[0]!.score)).toBe(true);

    const progress = (await h.indexer.indexProgress()).find(
      (j) => j.id === "semantic",
    );
    expect(progress?.storedVectors).toBe(rows.length);
    expect(progress?.incompleteVectors).toBe(false);
    expect(progress?.usableVectors).toBe(1);
  } finally {
    h.close();
  }
});

it("drops soft-stale portrait vectors when strict freshness is selected and embeds current bookmark text on explicit rebuild", async () => {
  let freshness: "soft" | "strict" = "soft";
  const excludedOrigins = ["https://excluded.test"];
  const h = await indexHarness({ freshness: () => freshness, excludedOrigins });
  try {
    await h.refresh();
    await h.vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://example.test/v1",
      model: "text",
      secret: "fixture",
      expectedRevision: 0,
    });
    const folder = (await h.db.folders.get("folder"))!;
    const original = await portraitInput(
      folder,
      await h.db.folders.toArray(),
      await h.db.bookmarks.toArray(),
      excludedOrigins,
      1,
    );
    await h.db.portraits.put({
      folderId: folder.id,
      sourceHash: original.sourceHash,
      structuralHash: original.structuralHash,
      baselineBookmarkIds: original.bookmarkIds,
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: 1,
      pagesRead: 0,
      pagesAvailable: 0,
      updatedAt: 1,
      usage: { requests: 0, measured: 0, input: 0, output: 0 },
      portrait: {
        purpose: "OLD-PORTRAIT",
        includes: [],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
    });
    h.nodes.get("b1")!.title = "CURRENT-BOOKMARK";
    await h.refresh();
    await h.finish();
    await h.configure();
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
    await semantic(h);
    expect(sent.join(" ")).toContain("OLD-PORTRAIT");
    sent.length = 0;
    freshness = "strict";
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
    await h.indexer.ensureIndex();
    await h.finish();
    expect(
      (await h.db.profiles.filter((p) => p.folderId === "folder").first())
        ?.text,
    ).toContain("CURRENT-BOOKMARK");
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    expect(sent).toEqual([]);
    await semantic(h);
    expect(sent.join(" ")).toContain("CURRENT-BOOKMARK");
    expect(sent.join(" ")).not.toContain("OLD-PORTRAIT");
  } finally {
    h.close();
  }
});
