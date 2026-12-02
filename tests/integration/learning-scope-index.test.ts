import { expect, it } from "vitest";
import { indexHarness } from "../helpers/index-harness";
async function semantic(h: Awaited<ReturnType<typeof indexHarness>>) {
  await h.indexer.startSemantic(true);
  for (let i = 0; i < 100 && (await h.indexer.runBatch("semantic")); i++) {}
}
it("excludes descendants from titles/profiles/embedding; preserves paid cache and reuses it when restored", async () => {
  const h = await indexHarness();
  try {
    h.nodes.set("child", {
      id: "child",
      parentId: "folder",
      title: "Private child",
    });
    h.nodes.set("private", {
      id: "private",
      parentId: "child",
      title: "private-child-secret",
      url: "https://private.example/one",
    });
    await h.refresh();
    await h.finish();
    await h.configure();
    await semantic(h);
    const vectorsBefore = await h.db.vectors.count();
    const callsBefore = h.calls;
    await h.ignoreFolders(["folder"]);
    expect(await h.indexer.searchTitles("Playwright")).toEqual([]);
    expect(
      await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1),
    ).toEqual([]);
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    await h.refresh();
    await h.finish();
    expect(h.calls).toBe(callsBefore);
    const local = (await h.db.indexJobs.get("local"))!;
    expect(
      (
        await h.db.profiles
          .where("generation")
          .equals(local.generation)
          .toArray()
      ).map((p) => p.folderId),
    ).not.toContain("child");
    const chunks = await h.db.indexChunks
      .where("generation")
      .equals(local.generation)
      .toArray();
    expect(JSON.stringify(chunks)).not.toContain("private-child-secret");
    expect(await h.db.vectors.count()).toBe(vectorsBefore);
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
    expect(sent).toEqual([]);
    expect(
      (await h.indexer.searchVectors(new Float32Array([1, 0.5]), 1)).map(
        (x) => x.folderId,
      ),
    ).not.toContain("folder");
    await h.ignoreFolders([]);
    await h.restart();
    await h.refresh();
    await h.finish();
    await semantic(h);
    expect(sent).toEqual([]);
    expect(
      (await h.indexer.searchTitles("Playwright")).map((x) => x.folderId),
    ).toContain("folder");
  } finally {
    h.close();
  }
});
it("does not send a paid batch when scope changes after it was claimed", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.finish();
    await h.configure();
    await h.indexer.startSemantic();
    h.setCheckpoint(async (point) => {
      if (point === "after-claim") await h.ignoreFolders(["folder"]);
    });
    expect(await h.indexer.runBatch("semantic")).toBe(false);
    expect(h.calls).toBe(0);
  } finally {
    h.close();
  }
});
