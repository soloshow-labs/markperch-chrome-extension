import { describe, it, expect, vi } from "vitest";
import { harness } from "../helpers/harness";
import { snapshot } from "../../src/contracts/domain";
import { asBookmark } from "../../src/bookmarks/gateway";
import {
  HISTORY_PRUNE_INTERVAL,
  HISTORY_PRUNE_META_KEY,
  maybePruneHistoryOnStartup,
  Mutations,
} from "../../src/bookmarks/operations";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
describe("journaled bookmark mutations", () => {
  it("deduplicates concurrent requests and rejects reused IDs with a different intent", async () => {
    const h = await harness();
    try {
      const [a, b] = await Promise.all([
        h.service.save(h.input),
        h.service.save(h.input),
      ]);
      expect(a).toEqual(b);
      expect(a.kind).toBe("saved");
      expect(h.creates).toBe(1);
      expect(
        (await h.service.save({ ...h.input, title: "different" })).kind,
      ).toBe("conflict");
    } finally {
      h.close();
    }
  });
  it("does not replay a create after Chrome succeeded but the journal did not", async () => {
    const h = await harness();
    try {
      h.failAt("after-create");
      expect((await h.service.save(h.input)).kind).toBe("uncertain");
      await h.restart();
      expect((await h.service.recoverOperation("save-1")).kind).toBe(
        "uncertain",
      );
      expect(h.creates).toBe(1);
    } finally {
      h.close();
    }
  });
  it("rejects external edits made after the panel snapshot", async () => {
    const h = await harness();
    try {
      const saved = await h.service.save(h.input);
      if (saved.kind !== "saved") throw Error("save failed");
      const expected = snapshot(asBookmark(h.nodes.get(saved.bookmarkId)!));
      h.nodes.get(saved.bookmarkId)!.title = "外部修改";
      const writes = h.writes;
      expect(
        (
          await h.service.save({
            ...h.input,
            operationId: "edit",
            title: "旧表单",
            target: { kind: "edit", expected },
          })
        ).kind,
      ).toBe("conflict");
      expect(h.writes).toBe(writes);
    } finally {
      h.close();
    }
  });
  it("deduplicates folder creation before and after restart", async () => {
    const h = await harness();
    try {
      const [a, b] = await Promise.all([
        h.service.createFolder(h.folderInput),
        h.service.createFolder(h.folderInput),
      ]);
      expect(a.kind).toBe("created");
      expect(a).toEqual(b);
      await h.restart();
      expect(await h.service.createFolder(h.folderInput)).toEqual(a);
      expect(h.creates).toBe(1);
      expect(
        (await h.service.createFolder({ ...h.folderInput, title: "other" }))
          .kind,
      ).toBe("conflict");
    } finally {
      h.close();
    }
  });
  it("does not infer uncertain folder ownership from a matching name", async () => {
    const h = await harness();
    try {
      h.failAt("after-folder-create");
      expect((await h.service.createFolder(h.folderInput)).kind).toBe(
        "uncertain",
      );
      await h.restart();
      expect((await h.service.createFolder(h.folderInput)).kind).toBe(
        "uncertain",
      );
      expect(h.creates).toBe(1);
    } finally {
      h.close();
    }
  });
  it("revokes preferences atomically and makes undo repeatable", async () => {
    const h = await harness();
    try {
      await h.service.save(h.input);
      expect(
        await h.db.preferenceEvents.where("status").equals("active").count(),
      ).toBe(1);
      const undo = { sessionId: "valid", saveOperationId: "save-1" };
      expect(await h.service.undo(undo)).toBe("done");
      expect(await h.service.undo(undo)).toBe("done");
      expect(h.inverse).toBe(1);
      expect((await h.db.operations.get("save-1"))?.phase).toBe("undone");
      expect(
        await h.db.preferenceEvents.where("status").equals("active").count(),
      ).toBe(0);
      expect((await h.db.preferenceEvents.get("save-1"))?.status).toBe(
        "revoked",
      );
    } finally {
      h.close();
    }
  });
  it("leaves uncertain undo learning suspended without repeating removal", async () => {
    const h = await harness();
    try {
      await h.service.save(h.input);
      h.failAt("after-inverse-api");
      expect(
        await h.service.undo({ sessionId: "valid", saveOperationId: "save-1" }),
      ).toBe("uncertain");
      await h.restart();
      const undo = (await h.db.undoOperations.toArray())[0]!;
      expect(await h.service.recoverUndo(undo.id)).toBe("uncertain");
      expect(h.inverse).toBe(1);
      expect((await h.db.preferenceEvents.get("save-1"))?.status).toBe(
        "suspended",
      );
      expect((await h.service.recoverOperation("save-1")).kind).toBe(
        "uncertain",
      );
    } finally {
      h.close();
    }
  });
  for (const point of ["after-step-confirmed", "before-undo-commit"])
    it(`finishes acknowledged undo after ${point}`, async () => {
      const h = await harness();
      try {
        await h.service.save(h.input);
        h.failAt(point);
        expect(
          await h.service.undo({
            sessionId: "valid",
            saveOperationId: "save-1",
          }),
        ).toBe("uncertain");
        await h.restart();
        expect(
          await h.service.recoverUndo(
            (await h.db.undoOperations.toArray())[0]!.id,
          ),
        ).toBe("done");
        expect(h.inverse).toBe(1);
      } finally {
        h.close();
      }
    });
  it("does not undo an external edit", async () => {
    const h = await harness();
    try {
      const saved = await h.service.save(h.input);
      if (saved.kind !== "saved") throw Error("save failed");
      h.nodes.get(saved.bookmarkId)!.title = "外部修改";
      expect(
        await h.service.undo({ sessionId: "valid", saveOperationId: "save-1" }),
      ).toBe("conflict");
      expect(h.nodes.has(saved.bookmarkId)).toBe(true);
    } finally {
      h.close();
    }
  });
});

it("refuses a save URL that differs from its authorized page", async () => {
  const h = await harness();
  try {
    expect(
      (await h.service.save({ ...h.input, url: "https://other.test/" })).kind,
    ).toBe("conflict");
    expect(h.writes).toBe(0);
  } finally {
    h.close();
  }
});

it("keeps a partial edit uncertain without replaying its completed update", async () => {
  const h = await harness();
  try {
    const saved = await h.service.save(h.input);
    if (saved.kind !== "saved") throw Error("save failed");
    const expected = snapshot(asBookmark(h.nodes.get(saved.bookmarkId)!));
    h.failAt("after-update");
    const edit = {
      ...h.input,
      operationId: "edit-2",
      title: "New title",
      folderId: "bar",
      target: { kind: "edit" as const, expected },
    };
    expect((await h.service.save(edit)).kind).toBe("uncertain");
    const writes = h.writes;
    await h.restart();
    expect((await h.service.save(edit)).kind).toBe("uncertain");
    expect(h.writes).toBe(writes);
    expect(h.nodes.get(saved.bookmarkId)?.parentId).toBe("folder");
  } finally {
    h.close();
  }
});

it("undoes a moved and renamed bookmark and respects a deleted original parent", async () => {
  const h = await harness();
  try {
    const saved = await h.service.save(h.input);
    if (saved.kind !== "saved") throw Error("save failed");
    const expected = snapshot(asBookmark(h.nodes.get(saved.bookmarkId)!));
    const edit = {
      ...h.input,
      operationId: "edit-2",
      title: "New title",
      folderId: "bar",
      target: { kind: "edit" as const, expected },
    };
    expect((await h.service.save(edit)).kind).toBe("saved");
    expect(
      await h.service.undo({ sessionId: "valid", saveOperationId: "edit-2" }),
    ).toBe("done");
    expect(snapshot(asBookmark(h.nodes.get(saved.bookmarkId)!))).toEqual(
      expected,
    );
    expect(
      (await h.service.save({ ...edit, operationId: "edit-3" })).kind,
    ).toBe("saved");
    h.nodes.delete("folder");
    const writes = h.writes;
    expect(
      await h.service.undo({ sessionId: "valid", saveOperationId: "edit-3" }),
    ).toBe("conflict");
    expect(h.writes).toBe(writes);
  } finally {
    h.close();
  }
});

it("finalizes acknowledged saves after restart without replaying writes", async () => {
  const h = await harness();
  try {
    h.failAt("before-save-commit");
    expect((await h.service.save(h.input)).kind).toBe("uncertain");
    await h.restart();
    await h.service.recoverPendingSaves(h.input.url);
    const op = (await h.db.operations.get(h.input.operationId))!;
    expect(op.phase).toBe("applied");
    expect((await h.db.preferenceEvents.get(op.id))?.status).toBe("active");
    expect(h.writes).toBe(1);
    expect(
      (
        await h.service.save({
          ...h.input,
          operationId: "new-panel",
          title: "新标题",
          target: { kind: "edit", expected: snapshot(op.after!) },
        })
      ).kind,
    ).toBe("saved");
    expect(h.creates).toBe(1);
  } finally {
    h.close();
  }
});

it("recovers a conflicting acknowledged journal before a fresh save", async () => {
  const h = await harness();
  try {
    h.failAt("before-save-commit");
    await h.service.save(h.input);
    await h.restart();
    const op = (await h.db.operations.get(h.input.operationId))!;
    expect(
      (
        await h.service.save({
          ...h.input,
          operationId: "fresh-edit",
          target: { kind: "edit", expected: snapshot(op.after!) },
        })
      ).kind,
    ).toBe("saved");
    expect(h.writes).toBe(1);
    expect((await h.db.operations.get(op.id))?.phase).toBe("applied");
  } finally {
    h.close();
  }
});

it("recovery keeps unacknowledged writes blocked even with a new operation ID", async () => {
  const h = await harness();
  try {
    h.failAt("after-create");
    await h.service.save(h.input);
    await h.restart();
    await h.service.recoverPendingSaves(h.input.url);
    expect(
      (await h.service.save({ ...h.input, operationId: "new-panel" })).kind,
    ).toBe("uncertain");
    expect(h.writes).toBe(1);
    expect(
      await h.db.preferenceEvents.get(h.input.operationId),
    ).toBeUndefined();
  } finally {
    h.close();
  }
});

it("recovery refuses external changes to an acknowledged save", async () => {
  const h = await harness();
  try {
    h.failAt("before-save-commit");
    await h.service.save(h.input);
    const op = (await h.db.operations.get(h.input.operationId))!;
    h.nodes.get(op.after!.id)!.title = "其他程序修改";
    await h.restart();
    await h.service.recoverPendingSaves(h.input.url);
    expect((await h.db.operations.get(op.id))?.phase).toBe("uncertain");
    expect(h.writes).toBe(1);
  } finally {
    h.close();
  }
});

it("pending save recovery never resumes undo or reactivates suspended preferences", async () => {
  const h = await harness();
  try {
    h.failAt("before-save-commit");
    await h.service.save(h.input);
    const op = (await h.db.operations.get(h.input.operationId))!;
    await h.db.undoOperations.put({
      id: "undo-pending",
      saveOperationId: op.id,
      phase: "prepared",
      expected: op.after!,
      restore: null,
      steps: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await h.db.preferenceEvents.put({
      operationId: op.id,
      status: "suspended",
      updatedAt: Date.now(),
    });
    await h.restart();
    await h.service.recoverPendingSaves(h.input.url);
    expect((await h.db.operations.get(op.id))?.phase).toBe("uncertain");
    expect((await h.db.preferenceEvents.get(op.id))?.status).toBe("suspended");
    expect((await h.db.undoOperations.get("undo-pending"))?.phase).toBe(
      "prepared",
    );
    expect(h.writes).toBe(1);
  } finally {
    h.close();
  }
});

it("allows saving the tracking-parameter-cleaned URL variant while rejecting arbitrary URLs", async () => {
  const h = await harness();
  try {
    const dirtyPage = {
      ...h.input.page,
      url: "https://example.test/post?id=42&utm_source=feed&fbclid=xyz#s1",
    };
    const spoofed = await h.service.save({
      ...h.input,
      operationId: "save-spoofed",
      page: dirtyPage,
      url: "https://evil.example/post?id=42",
    });
    expect(spoofed.kind).toBe("conflict");
    const cleaned = await h.service.save({
      ...h.input,
      operationId: "save-cleaned",
      page: dirtyPage,
      url: "https://example.test/post?id=42#s1",
    });
    expect(cleaned.kind).toBe("saved");
    if (cleaned.kind !== "saved") throw Error("expected saved");
    expect(h.nodes.get(cleaned.bookmarkId)?.url).toBe(
      "https://example.test/post?id=42#s1",
    );
  } finally {
    h.close();
  }
});

it("safely removes an unchanged bookmark and rejects removal after external modification", async () => {
  const h = await harness();
  try {
    const saved = await h.service.save(h.input);
    if (saved.kind !== "saved") throw Error("save failed");
    const snap = snapshot(asBookmark(h.nodes.get(saved.bookmarkId)!));
    // External title edit causes removeBookmark to return conflict without deleting.
    h.nodes.get(saved.bookmarkId)!.title = "Externally Edited";
    const conflicted = await h.service.removeBookmark({
      sessionId: "valid",
      page: h.input.page,
      expected: snap,
    });
    expect(conflicted.kind).toBe("conflict");
    expect(h.nodes.has(saved.bookmarkId)).toBe(true);
    // Matching live snapshot removes cleanly.
    const freshSnap = snapshot(asBookmark(h.nodes.get(saved.bookmarkId)!));
    const removed = await h.service.removeBookmark({
      sessionId: "valid",
      page: h.input.page,
      expected: freshSnap,
    });
    expect(removed.kind).toBe("removed");
    expect(h.nodes.has(saved.bookmarkId)).toBe(false);
  } finally {
    h.close();
  }
});

it("restores a removed duplicate bookmark to its original folder and index even while another copy exists", async () => {
  const h = await harness();
  try {
    // Seed two duplicate bookmarks with the exact same URL plus a leading sibling at index 0.
    h.nodes.set("sibling-0", {
      id: "sibling-0",
      parentId: "folder",
      title: "Other Bookmark",
      url: "https://other.test/",
      index: 0,
    });
    h.nodes.set("dup-1", {
      id: "dup-1",
      parentId: "folder",
      title: "First Copy",
      url: h.input.page.url,
      index: 1,
    });
    h.nodes.set("dup-2", {
      id: "dup-2",
      parentId: "bar",
      title: "Second Copy",
      url: h.input.page.url,
      index: 0,
    });
    const removed = await h.service.removeBookmark({
      sessionId: "valid",
      page: h.input.page,
      expected: snapshot(asBookmark(h.nodes.get("dup-1")!)),
    });
    expect(removed.kind).toBe("removed");
    if (removed.kind !== "removed") throw Error("expected removed");
    expect(h.nodes.has("dup-1")).toBe(false);
    expect(h.nodes.has("dup-2")).toBe(true);

    // Restoring succeeds despite dup-2 sharing the exact URL, and preserves parentId + index.
    const restored = await h.service.restoreBookmark({
      sessionId: "valid",
      page: h.input.page,
      removalId: removed.removalId,
    });
    expect(restored.kind).toBe("restored");
    if (restored.kind !== "restored") throw Error("expected restored");
    expect(restored.bookmark).toMatchObject({
      parentId: "folder",
      title: "First Copy",
      url: h.input.page.url,
      index: 1,
    });
    // Repeat click is idempotent and does not create a third copy.
    const createsAfterFirst = h.creates;
    const second = await h.service.restoreBookmark({
      sessionId: "valid",
      page: h.input.page,
      removalId: removed.removalId,
    });
    expect(second).toEqual(restored);
    expect(h.creates).toBe(createsAfterFirst);
    // Foreign session cannot restore this removal record.
    expect(
      (
        await h.service.restoreBookmark({
          sessionId: "other-session",
          page: h.input.page,
          removalId: removed.removalId,
        })
      ).kind,
    ).toBe("conflict");
  } finally {
    h.close();
  }
});

it("avoids getTree() across createFolder, recoverFolderOperation, and restoreBookmark when gateway provides getChildren", async () => {
  const h = await harness();
  try {
    h.g.getChildren = async (parentId) =>
      [...h.nodes.values()]
        .filter((n) => n.parentId === parentId)
        .map((n) => structuredClone(n));
    const getTreeSpy = vi.spyOn(h.g, "getTree");

    // Bookmark with same title in parent does not block folder creation
    h.nodes.set("same-title-bm", {
      id: "same-title-bm",
      parentId: "bar",
      title: "新目录",
      url: "https://example.test/same-title",
      index: 0,
    });
    const created = await h.service.createFolder(h.folderInput);
    expect(created.kind).toBe("created");
    if (created.kind !== "created") throw Error("expected created");
    expect(created.folder).toMatchObject({
      parentId: "bar",
      title: "新目录",
      path: "书签栏 / 新目录",
      canAddChildren: true,
      canModifySelf: true,
    });

    // Duplicate folder name in same parent returns conflict without getTree
    const dup = await h.service.createFolder({
      ...h.folderInput,
      operationId: "folder-dup",
    });
    expect(dup.kind).toBe("conflict");

    // recoverFolderOperation returns created while intact, and conflict if externally removed
    expect(
      (await h.service.recoverFolderOperation(h.folderInput.operationId)).kind,
    ).toBe("created");
    h.nodes.delete(created.folder.id);
    expect(
      (await h.service.recoverFolderOperation(h.folderInput.operationId)).kind,
    ).toBe("conflict");

    // restoreBookmark uses getChildren for index clamping without getTree
    const saved = await h.service.save(h.input);
    if (saved.kind !== "saved") throw Error("save failed");
    const removed = await h.service.removeBookmark({
      sessionId: "valid",
      page: h.input.page,
      expected: snapshot(asBookmark(h.nodes.get(saved.bookmarkId)!)),
    });
    if (removed.kind !== "removed") throw Error("remove failed");
    const restored = await h.service.restoreBookmark({
      sessionId: "valid",
      page: h.input.page,
      removalId: removed.removalId,
    });
    expect(restored.kind).toBe("restored");
    expect(getTreeSpy).not.toHaveBeenCalled();
  } finally {
    h.close();
  }
});

it("infrequently prunes terminal history tables every HISTORY_PRUNE_INTERVAL committed mutations across Mutations instances", async () => {
  const h = await harness();
  try {
    const now = Date.now();
    // Seed 505 terminal operations + preferenceEvents, plus 1 active-undo protected operation
    const ops = Array.from({ length: 505 }, (_, i) => ({
      id: `seed-op-${i}`,
      intent: {
        operationId: `seed-op-${i}`,
        page: h.input.page,
        folderId: "folder",
        title: `Title ${i}`,
        url: `https://seed.test/${i}`,
        target: { kind: "create" as const },
        feedback: { version: 1 as const, selection: "manual" as const },
      },
      phase: "applied" as const,
      before: null,
      after: null,
      steps: [],
      createdAt: now - 10_000 + i,
      updatedAt: now - 10_000 + i,
    }));
    await h.db.operations.bulkPut([
      ...ops,
      {
        ...ops[0]!,
        id: "protected-op",
        updatedAt: 1,
      },
    ]);
    await h.db.preferenceEvents.bulkPut([
      ...ops.map((o) => ({
        operationId: o.id,
        status: "active" as const,
        updatedAt: o.updatedAt,
      })),
      { operationId: "protected-op", status: "active", updatedAt: 1 },
    ]);
    await h.db.undoOperations.put({
      id: "active-undo",
      saveOperationId: "protected-op",
      phase: "prepared",
      expected: {
        id: "b-prot",
        parentId: "folder",
        title: "P",
        url: "https://seed.test/p",
        index: 0,
      },
      restore: null,
      steps: [],
      createdAt: 1,
      updatedAt: 1,
    });

    const serial = createWriteCoordinator();
    for (let i = 0; i < HISTORY_PRUNE_INTERVAL - 1; i++) {
      const m = new Mutations(h.db, h.g, serial, async () => true);
      const res = await m.save({
        ...h.input,
        operationId: `live-${i}`,
        page: { ...h.input.page, url: `https://live.test/${i}` },
        url: `https://live.test/${i}`,
      });
      expect(res.kind).toBe("saved");
    }
    // Not pruned before interval
    expect(await h.db.operations.count()).toBeGreaterThan(500);

    // 25th save on a fresh Mutations instance sharing the same db triggers pruning
    const finalM = new Mutations(h.db, h.g, serial, async () => true);
    const finalRes = await finalM.save({
      ...h.input,
      operationId: `live-final`,
      page: { ...h.input.page, url: `https://live.test/final` },
      url: `https://live.test/final`,
    });
    expect(finalRes.kind).toBe("saved");

    // 500 newest terminal rows + 1 protected row remain
    expect(await h.db.operations.count()).toBe(501);
    expect(await h.db.operations.get("protected-op")).toBeDefined();
    expect(await h.db.operations.get("seed-op-0")).toBeUndefined();
    expect(await h.db.preferenceEvents.get("seed-op-0")).toBeUndefined();
    expect(await h.db.preferenceEvents.get("protected-op")).toBeDefined();
  } finally {
    h.close();
  }
});

it("persists history prune progress across MV3 worker restarts (fresh Database instances) and prunes bloated history on startup", async () => {
  const { Database } = await import("../../src/storage/database");
  const h = await harness();
  const dbName = h.db.name;
  try {
    const now = Date.now();
    const ops = Array.from({ length: 505 }, (_, i) => ({
      id: `restart-seed-${i}`,
      intent: {
        operationId: `restart-seed-${i}`,
        page: h.input.page,
        folderId: "folder",
        title: `Seed ${i}`,
        url: `https://restart-seed.test/${i}`,
        target: { kind: "create" as const },
        feedback: { version: 1 as const, selection: "manual" as const },
      },
      phase: "applied" as const,
      before: null,
      after: null,
      steps: [],
      createdAt: now - 10_000 + i,
      updatedAt: now - 10_000 + i,
    }));
    await h.db.operations.bulkPut(ops);
    await h.db.preferenceEvents.bulkPut(
      ops.map((o) => ({
        operationId: o.id,
        status: "active" as const,
        updatedAt: o.updatedAt,
      })),
    );
    h.db.close();

    // Simulate 5 separate MV3 service-worker lifecycles of 5 saves each (5 * 5 = 25).
    const serial = createWriteCoordinator();
    for (let session = 0; session < 5; session++) {
      const freshDb = new Database(dbName);
      await freshDb.open();
      try {
        for (let step = 0; step < 5; step++) {
          const idx = session * 5 + step;
          const m = new Mutations(freshDb, h.g, serial, async () => true);
          const res = await m.save({
            ...h.input,
            operationId: `sw-op-${idx}`,
            page: { ...h.input.page, url: `https://sw-live.test/${idx}` },
            url: `https://sw-live.test/${idx}`,
          });
          expect(res.kind).toBe("saved");
        }
        if (session < 4) {
          // Persisted counter tracks progress across worker restarts without pruning early.
          expect((await freshDb.meta.get(HISTORY_PRUNE_META_KEY))?.value).toBe(
            (session + 1) * 5,
          );
          expect(await freshDb.operations.count()).toBeGreaterThan(500);
        } else {
          // 25th save across restarts triggers prune and resets persisted counter.
          expect(await freshDb.operations.count()).toBe(500);
          expect((await freshDb.meta.get(HISTORY_PRUNE_META_KEY))?.value).toBe(
            0,
          );
          expect(
            await freshDb.operations.get("restart-seed-0"),
          ).toBeUndefined();
        }
      } finally {
        freshDb.close();
      }
    }

    // Startup check prunes legacy accumulated history even when counter is 0.
    const startupDb = new Database(dbName);
    await startupDb.open();
    try {
      await startupDb.operations.bulkPut(ops.slice(0, 10));
      expect(await startupDb.operations.count()).toBe(510);
      expect(await maybePruneHistoryOnStartup(startupDb, serial)).toBe(true);
      expect(await startupDb.operations.count()).toBe(500);
      // Subsequent startup check is a no-op once tables are within limit and counter is 0.
      expect(await maybePruneHistoryOnStartup(startupDb, serial)).toBe(false);

      // 500 applied + 1 uncertain = 501 total rows, but only 500 prunable terminal rows:
      // repeated startup checks must return false without full-table pruning.
      await startupDb.operations.put({
        ...ops[0]!,
        id: "protected-uncertain-op",
        phase: "uncertain",
        updatedAt: 999999,
      });
      expect(await startupDb.operations.count()).toBe(501);
      expect(await maybePruneHistoryOnStartup(startupDb, serial, 500)).toBe(
        false,
      );
      expect(await maybePruneHistoryOnStartup(startupDb, serial, 500)).toBe(
        false,
      );
      expect(await startupDb.operations.count()).toBe(501);

      // 505 applied + 1 uncertain -> first startup prunes 5 applied, second is a no-op.
      await startupDb.operations.bulkPut(
        Array.from({ length: 5 }, (_, i) => ({
          ...ops[0]!,
          id: `extra-applied-${i}`,
          phase: "applied" as const,
          updatedAt: i + 1,
        })),
      );
      expect(await startupDb.operations.count()).toBe(506);
      expect(await maybePruneHistoryOnStartup(startupDb, serial, 500)).toBe(
        true,
      );
      expect(await startupDb.operations.count()).toBe(501);
      expect(await maybePruneHistoryOnStartup(startupDb, serial, 500)).toBe(
        false,
      );

      // Undo-protected applied row: 500 unreferenced applied + 1 applied referenced by
      // an active undo (501 terminal rows total) -> startup check returns false.
      await startupDb.operations.delete("protected-uncertain-op");
      await startupDb.operations.put({
        ...ops[0]!,
        id: "undo-protected-applied",
        phase: "applied",
        updatedAt: 50,
      });
      await startupDb.undoOperations.put({
        id: "active-undo-1",
        saveOperationId: "undo-protected-applied",
        expected: {
          id: "bm-undo",
          parentId: "1",
          index: 0,
          title: "Undo Protected",
          url: "https://example.test/undo",
        },
        restore: null,
        phase: "prepared",
        steps: [],
        createdAt: 1000,
        updatedAt: 1000,
      });
      expect(await startupDb.operations.count()).toBe(501);
      expect(await maybePruneHistoryOnStartup(startupDb, serial, 500)).toBe(
        false,
      );
    } finally {
      startupDb.close();
    }
  } finally {
    const cleanupDb = new Database(dbName);
    await cleanupDb.delete();
  }
}, 15_000);
