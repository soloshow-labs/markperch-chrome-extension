import { expect, it, vi } from "vitest";
import { indexHarness } from "../helpers/index-harness";
import * as evidencePacking from "../../src/recommendation/evidence-packing";
import {
  currentReferenceLibrary,
  rankReferenceFoldersForPage,
  referenceEvidenceForPage,
  referenceExamplesForPage,
} from "../../src/recommendation/reference-source";
it("reuses an unchanged library and refreshes after privacy or tree changes", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    const folders = await h.db.folders.toArray();
    const first = await currentReferenceLibrary(h.db, folders, []);
    expect(first.inventory.records).toBe(1);
    expect(await currentReferenceLibrary(h.db, folders, [])).toBe(first);
    expect(
      (await currentReferenceLibrary(h.db, folders, ["https://example.test"]))
        .inventory.records,
    ).toBe(0);
    h.nodes.get("b1")!.title = "changed title";
    await h.refresh();
    expect(
      await currentReferenceLibrary(h.db, await h.db.folders.toArray(), []),
    ).not.toBe(first);
  } finally {
    h.close();
  }
});
it("provider projection excludes the current project and does not import page caches implicitly", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    const lib = await currentReferenceLibrary(
      h.db,
      await h.db.folders.toArray(),
      [],
    );
    const refs = referenceEvidenceForPage(
      lib,
      ["folder"],
      {
        title: "Playwright",
        url: "https://example.test/one",
        description: "",
        headings: [],
        text: "",
        mode: "metadata",
        truncated: false,
      },
      new Map(),
    );
    expect(JSON.parse(refs.get("folder")!).historicalExamples).toEqual([]);
    expect(lib.inventory.described).toBe(0);
  } finally {
    h.close();
  }
});

it("drops ignored folder references immediately and restores them without importing remote caches", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    const folders = await h.db.folders.toArray();
    expect(
      (await currentReferenceLibrary(h.db, folders, [], ["bar"])).inventory
        .records,
    ).toBe(0);
    expect(
      (await currentReferenceLibrary(h.db, folders, [], [])).inventory.records,
    ).toBe(1);
  } finally {
    h.close();
  }
});

it("returns structured titles via referenceExamplesForPage, excludes the current project, and forwards precomputed PackedPage", async () => {
  const h = await indexHarness();
  try {
    h.nodes.set("b2", {
      id: "b2",
      parentId: "folder",
      title: "Puppeteer Headless Guide",
      url: "https://puppeteer.example/guide",
    });
    await h.refresh();
    const lib = await currentReferenceLibrary(
      h.db,
      await h.db.folders.toArray(),
      [],
    );
    const queryPage = {
      title: "Playwright",
      url: "https://example.test/one",
      description: "Browser automation",
      headings: [],
      text: "",
      mode: "metadata" as const,
      truncated: false,
    };
    const packed = evidencePacking.packPage(queryPage);
    const packSpy = vi.spyOn(evidencePacking, "packPage");
    try {
      const ranked = rankReferenceFoldersForPage(
        lib,
        queryPage,
        15,
        undefined,
        packed,
      );
      const examples = referenceExamplesForPage(
        lib,
        ["folder"],
        queryPage,
        undefined,
        packed,
      );
      expect(packSpy).not.toHaveBeenCalled();
      expect(ranked).toEqual([]);
      expect(examples.get("folder")).toEqual(["Puppeteer Headless Guide"]);
    } finally {
      packSpy.mockRestore();
    }
  } finally {
    h.close();
  }
});
