import Dexie from "dexie";
import { it, expect } from "vitest";
import { Database, pruneHistoryTables } from "../../src/storage/database";
it("upgrades a phase-one database without losing bookmark journals or preferences", async () => {
  const name = `upgrade-${crypto.randomUUID()}`;
  const old = new Dexie(name);
  old.version(1).stores({
    folders: "&id,parentId",
    bookmarks: "&id,parentId,url",
    operations: "&id,phase,updatedAt",
    undoOperations: "&id,&saveOperationId,phase,updatedAt",
    folderOperations: "&id,phase,updatedAt",
    preferenceEvents: "&operationId,status",
    meta: "&key",
  });
  await old
    .table("operations")
    .put({ id: "old-save", phase: "uncertain", updatedAt: 1 });
  await old
    .table("preferenceEvents")
    .put({ operationId: "old-save", status: "suspended" });
  old.close();
  const current = new Database(name);
  try {
    await current.open();
    expect((await current.operations.get("old-save"))?.phase).toBe("uncertain");
    expect((await current.preferenceEvents.get("old-save"))?.status).toBe(
      "suspended",
    );
    expect(await current.indexJobs.count()).toBe(0);
  } finally {
    current.close();
  }
});

it("waits for a blocking old connection without discarding its data", async () => {
  const name = `blocked-upgrade-${crypto.randomUUID()}`;
  const old = new Dexie(name);
  old.version(1).stores({
    folders: "&id,parentId",
    bookmarks: "&id,parentId,url",
    operations: "&id,phase,updatedAt",
    undoOperations: "&id,&saveOperationId,phase,updatedAt",
    folderOperations: "&id,phase,updatedAt",
    preferenceEvents: "&operationId,status",
    meta: "&key",
  });
  await old
    .table("operations")
    .put({ id: "retained", phase: "uncertain", updatedAt: 1 });
  old.on("versionchange", () => false);
  const current = new Database(name);
  let blocked = false;
  current.on("blocked", () => {
    blocked = true;
    return false;
  });
  const opening = current.open();
  try {
    for (let n = 0; n < 50 && !blocked; n++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    expect(blocked).toBe(true);
    expect((await old.table("operations").get("retained")).phase).toBe(
      "uncertain",
    );
    old.close();
    await opening;
    expect((await current.operations.get("retained"))?.phase).toBe("uncertain");
  } finally {
    old.close();
    await opening.catch(() => {});
    current.close();
  }
});

it("prunes excess terminal history tables, cascades preferenceEvents, and protects non-terminal or undo-referenced rows", async () => {
  const name = `prune-history-${crypto.randomUUID()}`;
  const db = new Database(name);
  try {
    const baseIntent = {
      operationId: "op",
      page: {
        kind: "metadata" as const,
        tabId: 1,
        url: "https://example.test",
        revision: 0,
      },
      folderId: "f1",
      title: "Example",
      url: "https://example.test",
      target: { kind: "create" as const },
      feedback: { version: 1 as const, selection: "manual" as const },
    };

    // 4 terminal operations (timestamps 10, 20, 30, 40) + 1 active-undo-referenced (ts 5) + 2 non-terminal (ts 1, 2)
    await db.operations.bulkPut([
      {
        id: "op-term-1",
        intent: { ...baseIntent, operationId: "op-term-1" },
        phase: "applied",
        before: null,
        after: null,
        steps: [],
        createdAt: 10,
        updatedAt: 10,
      },
      {
        id: "op-term-2",
        intent: { ...baseIntent, operationId: "op-term-2" },
        phase: "undone",
        before: null,
        after: null,
        steps: [],
        createdAt: 20,
        updatedAt: 20,
      },
      {
        id: "op-term-3",
        intent: { ...baseIntent, operationId: "op-term-3" },
        phase: "failed",
        before: null,
        after: null,
        steps: [],
        createdAt: 30,
        updatedAt: 30,
      },
      {
        id: "op-term-4",
        intent: { ...baseIntent, operationId: "op-term-4" },
        phase: "applied",
        before: null,
        after: null,
        steps: [],
        createdAt: 40,
        updatedAt: 40,
      },
      {
        id: "op-protected-by-undo",
        intent: { ...baseIntent, operationId: "op-protected-by-undo" },
        phase: "applied",
        before: null,
        after: null,
        steps: [],
        createdAt: 5,
        updatedAt: 5,
      },
      {
        id: "op-prepared",
        intent: { ...baseIntent, operationId: "op-prepared" },
        phase: "prepared",
        before: null,
        after: null,
        steps: [],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "op-uncertain",
        intent: { ...baseIntent, operationId: "op-uncertain" },
        phase: "uncertain",
        before: null,
        after: null,
        steps: [],
        createdAt: 2,
        updatedAt: 2,
      },
    ]);

    await db.preferenceEvents.bulkPut([
      { operationId: "op-term-1", status: "active", updatedAt: 10 },
      { operationId: "op-term-2", status: "revoked", updatedAt: 20 },
      { operationId: "op-term-3", status: "active", updatedAt: 30 },
      { operationId: "op-term-4", status: "active", updatedAt: 40 },
      {
        operationId: "op-protected-by-undo",
        status: "suspended",
        updatedAt: 5,
      },
      { operationId: "op-uncertain", status: "suspended", updatedAt: 2 },
    ]);

    const expectedBookmark = {
      id: "b1",
      parentId: "f1",
      title: "Example",
      url: "https://example.test",
      index: 0,
    };
    await db.undoOperations.bulkPut([
      {
        id: "undo-done-1",
        saveOperationId: "op-term-1",
        phase: "done",
        expected: expectedBookmark,
        restore: null,
        steps: [],
        createdAt: 10,
        updatedAt: 10,
      },
      {
        id: "undo-conflict-2",
        saveOperationId: "op-term-2",
        phase: "conflict",
        expected: expectedBookmark,
        restore: null,
        steps: [],
        createdAt: 20,
        updatedAt: 20,
      },
      {
        id: "undo-failed-3",
        saveOperationId: "op-term-3",
        phase: "failed",
        expected: expectedBookmark,
        restore: null,
        steps: [],
        createdAt: 30,
        updatedAt: 30,
      },
      {
        id: "undo-active-applying",
        saveOperationId: "op-protected-by-undo",
        phase: "applying",
        expected: expectedBookmark,
        restore: null,
        steps: [],
        createdAt: 5,
        updatedAt: 5,
      },
    ]);

    await db.folderOperations.bulkPut([
      {
        id: "fol-applied-1",
        intent: { operationId: "fol-applied-1", parentId: "1", title: "A" },
        phase: "applied",
        folderId: "f-a",
        createdAt: 10,
        updatedAt: 10,
      },
      {
        id: "fol-failed-2",
        intent: { operationId: "fol-failed-2", parentId: "1", title: "B" },
        phase: "failed",
        folderId: null,
        createdAt: 20,
        updatedAt: 20,
      },
      {
        id: "fol-applied-3",
        intent: { operationId: "fol-applied-3", parentId: "1", title: "C" },
        phase: "applied",
        folderId: "f-c",
        createdAt: 30,
        updatedAt: 30,
      },
      {
        id: "fol-issuing",
        intent: { operationId: "fol-issuing", parentId: "1", title: "D" },
        phase: "issuing",
        folderId: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);

    const pruned = await pruneHistoryTables(db, 2);
    expect(pruned).toEqual({
      operations: 2,
      undoOperations: 1,
      folderOperations: 1,
    });

    const remainingOps = (await db.operations.toArray())
      .map((r) => r.id)
      .sort();
    expect(remainingOps).toEqual([
      "op-prepared",
      "op-protected-by-undo",
      "op-term-3",
      "op-term-4",
      "op-uncertain",
    ]);

    const remainingPrefs = (await db.preferenceEvents.toArray())
      .map((r) => r.operationId)
      .sort();
    expect(remainingPrefs).toEqual([
      "op-protected-by-undo",
      "op-term-3",
      "op-term-4",
      "op-uncertain",
    ]);

    const remainingUndos = (await db.undoOperations.toArray())
      .map((r) => r.id)
      .sort();
    expect(remainingUndos).toEqual([
      "undo-active-applying",
      "undo-conflict-2",
      "undo-failed-3",
    ]);

    const remainingFolders = (await db.folderOperations.toArray())
      .map((r) => r.id)
      .sort();
    expect(remainingFolders).toEqual([
      "fol-applied-3",
      "fol-failed-2",
      "fol-issuing",
    ]);

    const nanPruned = await pruneHistoryTables(db, Number.NaN);
    expect(nanPruned).toEqual({
      operations: 0,
      undoOperations: 0,
      folderOperations: 0,
    });
    expect(await db.operations.count()).toBe(5);
  } finally {
    db.close();
    await db.delete();
  }
});
