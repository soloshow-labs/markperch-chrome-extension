import { expect, it } from "vitest";
import { indexHarness } from "../helpers/index-harness";
import { learningFolders } from "../../src/bookmarks/learning-scope";
import {
  applyConfirmedPreferences,
  loadConfirmedSamples,
  matchConfirmedSamples,
  confirmedPreferenceSummary,
} from "../../src/recommendation/confirmed-preferences";
import type {
  Bookmark,
  PreferenceEvent,
  SaveOperation,
} from "../../src/contracts/domain";

it("reads only active, acknowledged saves that still match the current bookmark", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    const folders = await h.db.folders.toArray();
    for (const id of [
      "valid",
      "revoked",
      "suspended",
      "uncertain",
      "moved",
      "renamed",
      "deleted",
      "excluded",
      "readonly",
      "missing-folder",
    ]) {
      const bookmark: Bookmark = {
        id,
        parentId: "folder",
        title: `Playwright ${id}`,
        url: `https://public.test/${id}`,
        index: 0,
      };
      if (id === "excluded") bookmark.url = "https://excluded.test/private";
      if (id === "readonly") bookmark.parentId = "bar";
      if (id === "missing-folder") bookmark.parentId = "absent";
      await h.db.operations.put({
        id,
        intent: { ...h.input, feedback: { version: 1, selection: "manual" } },
        phase: id === "uncertain" ? "uncertain" : "applied",
        before: null,
        after: bookmark,
        steps: [],
        createdAt: 1,
        updatedAt: 1,
      } satisfies SaveOperation);
      await h.db.preferenceEvents.put({
        operationId: id,
        status: id === "revoked" || id === "suspended" ? id : "active",
        updatedAt: 1,
      } satisfies PreferenceEvent);
      if (id !== "deleted")
        await h.db.bookmarks.put({
          ...bookmark,
          ...(id === "moved" ? { parentId: "bar" } : {}),
          ...(id === "renamed" ? { title: "changed" } : {}),
        });
    }
    const writable = folders.map((f) => ({
      ...f,
      title: "Renamed folder",
      canAddChildren: f.id === "folder",
    }));
    expect(
      (
        await loadConfirmedSamples(h.db, writable, ["https://excluded.test"])
      ).map((s) => s.id),
    ).toEqual(["valid"]);
    expect(
      await loadConfirmedSamples(h.db, learningFolders(writable, ["folder"]), [
        "https://excluded.test",
      ]),
    ).toEqual([]);
    await h.db.preferenceEvents.update("valid", { status: "revoked" });
    expect(
      await loadConfirmedSamples(h.db, writable, ["https://excluded.test"]),
    ).toEqual([]);
  } finally {
    h.close();
  }
});

it("learns only after a real confirmed save and stops using it after undo", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    expect(
      await h.service.save({
        ...h.input,
        feedback: { version: 1, selection: "manual" },
      }),
    ).toMatchObject({ kind: "saved" });
    await h.refresh();
    expect(
      await loadConfirmedSamples(h.db, await h.db.folders.toArray(), []),
    ).toHaveLength(1);
    expect(
      await h.service.undo({
        sessionId: "valid",
        saveOperationId: h.input.operationId,
      }),
    ).toBe("done");
    await h.refresh();
    expect(
      await loadConfirmedSamples(h.db, await h.db.folders.toArray(), []),
    ).toEqual([]);
  } finally {
    h.close();
  }
});

it("counts accepted, retained and unknown records without treating them as learning votes", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    for (const [id, feedback] of [
      ["manual", { version: 1, selection: "manual" }],
      [
        "corrected",
        {
          version: 1,
          selection: "manual",
          recommendation: {
            best: "bar",
            alternatives: ["folder"],
            preferenceApplied: false,
          },
        },
      ],
      [
        "accepted",
        {
          version: 1,
          selection: "automatic",
          recommendation: {
            best: "folder",
            alternatives: [],
            preferenceApplied: true,
          },
        },
      ],
      ["retained", { version: 1, selection: "existing" }],
      ["unknown", undefined],
    ] as const) {
      const bookmark: Bookmark = {
        id,
        parentId: "folder",
        title: `Playwright ${id}`,
        url: `https://public.test/${id}`,
        index: 0,
      };
      await h.db.bookmarks.put(bookmark);
      const intent = {
        ...h.input,
        folderId: "folder",
        feedback: structuredClone(feedback) as
          import("../../src/contracts/domain").SaveFeedback | undefined,
      };
      await h.db.operations.put({
        id,
        intent,
        phase: "applied",
        before: null,
        after: bookmark,
        steps: [],
        createdAt: 1,
        updatedAt: 1,
      });
      await h.db.preferenceEvents.put({
        operationId: id,
        status: "active",
        updatedAt: 1,
      });
    }
    const folders = await h.db.folders.toArray();
    expect(
      (await loadConfirmedSamples(h.db, folders, [])).map((s) => s.id).sort(),
    ).toEqual(["corrected", "manual"]);
    expect(await confirmedPreferenceSummary(h.db, folders, [])).toEqual({
      scanned: 5,
      valid: 5,
      learningEligible: 2,
      counts: { manual: 1, corrected: 1, accepted: 1, retained: 1, unknown: 1 },
    });
    await h.db.preferenceEvents.toCollection().modify({ status: "revoked" });
    expect(await confirmedPreferenceSummary(h.db, folders, [])).toMatchObject({
      scanned: 5,
      valid: 0,
      learningEligible: 0,
    });
  } finally {
    h.close();
  }
});

it("deduplicates confirmed bookmarks differing only by expanded tracking params across load and match", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    for (const [id, url, title] of [
      [
        "t1",
        "https://docs.test/playwright?spm=1001&vd_source=x",
        "Playwright Tracing",
      ],
      [
        "t2",
        "https://docs.test/playwright?gbraid=abc&igshid=def",
        "Playwright Inspector",
      ],
    ] as const) {
      const bookmark: Bookmark = {
        id,
        parentId: "folder",
        title,
        url,
        index: 0,
      };
      await h.db.bookmarks.put(bookmark);
      await h.db.operations.put({
        id,
        intent: { ...h.input, folderId: "folder", url, title },
        phase: "applied",
        before: null,
        after: bookmark,
        steps: [],
        createdAt: 1,
        updatedAt: 1,
      });
      await h.db.preferenceEvents.put({
        operationId: id,
        status: "active",
        updatedAt: 1,
      });
    }
    const folders = await h.db.folders.toArray();
    const samples = await loadConfirmedSamples(h.db, folders, []);
    const evidence = matchConfirmedSamples(samples, {
      title: "Playwright Tracing Guide",
      url: "https://other.test/page",
      description: "",
      headings: [],
      text: "",
      mode: "metadata",
      truncated: false,
    });
    expect(evidence.matches).toHaveLength(1);
    expect(evidence.matches[0]?.samples).toHaveLength(1);
    const ranked = applyConfirmedPreferences(
      {
        status: "complete",
        best: "bar",
        alternatives: ["folder"],
        folders: [],
        local: [],
        timings: {},
      },
      evidence,
    );
    expect(ranked.best).toBe("bar");
    expect(ranked.preference?.applied).toBe(false);
  } finally {
    h.close();
  }
});
