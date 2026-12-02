import {
  hasExcessPrunableHistory,
  pruneHistoryTables,
  type Database,
} from "../storage/database";
import type { BookmarkGateway } from "./gateway";
import { asBookmark, canAddTo } from "./gateway";
import { folderCapabilities } from "./mirror";
import { canonicalUrlKey, isAllowedBookmarkUrl } from "./url-clean";
import type { WriteCoordinator } from "./write-coordinator";
import {
  sameBookmark,
  type Bookmark,
  type SaveInput,
  type SaveResult,
  type SaveOperation,
  type UndoInput,
  type UndoResult,
  type UndoOperation,
  type CreateFolderInput,
  type CreateFolderResult,
  type FolderOperation,
  type RemoveBookmarkInput,
  type RemoveBookmarkResult,
  type RestoreBookmarkInput,
  type RestoreBookmarkResult,
  type TreeNode,
  type PageKey,
} from "../contracts/domain";

export type RemovedBookmarkRecord = {
  sessionId: string;
  tabId: number;
  bookmark: Bookmark;
  restored?: Bookmark;
};

export const HISTORY_PRUNE_INTERVAL = 25;
export const HISTORY_PRUNE_META_KEY = "historyPruneCounter";

/**
 * Checks persisted write counter and history table counts on MV3 service worker
 * startup so accumulated history still gets pruned across frequent worker sleeps.
 */
export async function maybePruneHistoryOnStartup(
  db: Database,
  serial: WriteCoordinator,
  keepLimit = 500,
): Promise<boolean> {
  return serial(async () => {
    try {
      const [counter, hasExcess] = await Promise.all([
        db.meta.get(HISTORY_PRUNE_META_KEY),
        hasExcessPrunableHistory(db, keepLimit),
      ]);
      if ((counter?.value ?? 0) < HISTORY_PRUNE_INTERVAL && !hasExcess) {
        return false;
      }
      await pruneHistoryTables(db, keepLimit);
      await db.meta.put({ key: HISTORY_PRUNE_META_KEY, value: 0 });
      return true;
    } catch {
      return false;
    }
  });
}

function findChildren(
  nodes: TreeNode[],
  folderId: string,
): TreeNode[] | undefined {
  for (const node of nodes) {
    if (node.id === folderId) return node.children ?? [];
    if (node.children) {
      const found = findChildren(node.children, folderId);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

type Verify = (sessionId: string, page?: PageKey) => Promise<boolean>;
type Checkpoint = (name: string) => Promise<void>;
const noop = async () => {};
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** One shared coordinator serializes ALL extension mutations; journals outlive the worker. */
export class Mutations {
  constructor(
    private db: Database,
    private g: BookmarkGateway,
    private serial: WriteCoordinator,
    private verify: Verify,
    private changed: () => void = () => {},
    private checkpoint: Checkpoint = noop,
    private removedRecords: Map<string, RemovedBookmarkRecord> = new Map(),
  ) {}
  private async childrenOf(parentId: string): Promise<TreeNode[] | undefined> {
    if (this.g.getChildren) return await this.g.getChildren(parentId);
    return findChildren(await this.g.getTree(), parentId);
  }
  private async bumpHistoryPruneCounter(): Promise<number> {
    const next =
      ((await this.db.meta.get(HISTORY_PRUNE_META_KEY))?.value ?? 0) + 1;
    await this.db.meta.put({ key: HISTORY_PRUNE_META_KEY, value: next });
    return next;
  }
  private async maybePruneHistory(count?: number) {
    try {
      const current = count ?? (await this.bumpHistoryPruneCounter());
      if (current < HISTORY_PRUNE_INTERVAL) return;
      await pruneHistoryTables(this.db);
      await this.db.meta.put({ key: HISTORY_PRUNE_META_KEY, value: 0 });
    } catch {
      /* Counter stays >= threshold so the next mutation or worker startup retries. */
    }
  }
  private async bookmark(id: string) {
    const n = await this.g.get(id);
    return n?.url !== undefined ? asBookmark(n) : null;
  }
  private async putSave(op: SaveOperation) {
    op.updatedAt = Date.now();
    await this.db.operations.put(op);
  }
  private async putUndo(op: UndoOperation) {
    op.updatedAt = Date.now();
    await this.db.undoOperations.put(op);
  }
  save(input: SaveInput): Promise<SaveResult> {
    return this.serial(async () => {
      const result = (
        kind: Exclude<SaveResult["kind"], "saved">,
      ): SaveResult => ({ kind, operationId: input.operationId });
      if (!(await this.verify(input.sessionId, input.page)))
        return result("stale-page");
      if (
        !isAllowedBookmarkUrl(input.url, input.page.url) ||
        (input.target.kind === "edit" &&
          !isAllowedBookmarkUrl(input.url, input.target.expected.url))
      )
        return result("conflict");
      const { sessionId: _, ...intent } = input;
      const prior = await this.db.operations.get(input.operationId);
      if (prior) {
        if (canonical(prior.intent) !== canonical(intent))
          return result("conflict");
        return this.recoverSave(prior);
      }
      const unfinished = await this.db.operations
        .where("phase")
        .anyOf("prepared", "uncertain")
        .toArray();
      const inputCanonical = canonicalUrlKey(input.url);
      for (const op of unfinished.filter((o) => {
        if (o.intent.url === input.url) return true;
        const opCanonical = canonicalUrlKey(o.intent.url);
        if (inputCanonical !== null && opCanonical === inputCanonical)
          return true;
        return (
          input.target.kind === "edit" &&
          o.intent.target.kind === "edit" &&
          o.intent.target.expected.id === input.target.expected.id
        );
      })) {
        const recovered = await this.recoverSave(op);
        if (recovered.kind !== "saved" && recovered.kind !== "failed")
          return result("uncertain");
      }
      if (!(await canAddTo(this.g, input.folderId)))
        return result("invalid-target");
      let before: Bookmark | null = null;
      if (input.target.kind === "edit") {
        before = await this.bookmark(input.target.expected.id);
        if (!sameBookmark(before, input.target.expected))
          return result("conflict");
        const undo = await this.db.undoOperations
          .where("saveOperationId")
          .anyOf(
            (await this.db.operations.toArray())
              .filter((o) => o.after?.id === before?.id)
              .map((o) => o.id),
          )
          .toArray();
        if (undo.some((o) => !["done", "failed", "conflict"].includes(o.phase)))
          return result("uncertain");
      } else if ((await this.g.findExact(input.url)).length)
        return result("conflict");
      const op: SaveOperation = {
        id: input.operationId,
        intent,
        phase: "prepared",
        before,
        after: before,
        steps: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      try {
        await this.putSave(op);
      } catch {
        return result("failed");
      }
      let current = before;
      const step = async (
        kind: "create" | "update" | "move",
        run: () => Promise<Bookmark>,
      ) => {
        if (!(await this.verify(input.sessionId, input.page)))
          throw new Error("Stale page");
        if (current && !sameBookmark(await this.bookmark(current.id), current))
          throw new Error("External change");
        const record = {
          kind,
          phase: "issued" as "issued" | "confirmed",
          before: current,
          after: null as Bookmark | null,
        };
        op.steps.push(record);
        await this.putSave(op);
        current = await run();
        this.changed();
        await this.checkpoint(`after-${kind}`);
        record.after = current;
        record.phase = "confirmed";
        op.after = current;
        await this.putSave(op);
      };
      try {
        if (input.target.kind === "create")
          await step("create", async () =>
            asBookmark(
              await this.g.create({
                parentId: input.folderId,
                title: input.title,
                url: input.url,
              }),
            ),
          );
        else {
          if (current!.title !== input.title || current!.url !== input.url)
            await step("update", () =>
              this.g.update(current!.id, {
                title: input.title,
                url: input.url,
              }),
            );
          if (current!.parentId !== input.folderId)
            await step("move", () => this.g.move(current!.id, input.folderId));
        }
        if (!current || !sameBookmark(await this.bookmark(current.id), current))
          throw new Error("External change");
        await this.checkpoint("before-save-commit");
        op.after = current;
        op.phase = "applied";
        let pendingPruneCount = 0;
        await this.db.transaction(
          "rw",
          this.db.operations,
          this.db.preferenceEvents,
          this.db.meta,
          async () => {
            await this.putSave(op);
            await this.db.preferenceEvents.put({
              operationId: op.id,
              status: "active",
              updatedAt: Date.now(),
            });
            await this.bumpPreferenceRevision();
            pendingPruneCount = await this.bumpHistoryPruneCounter();
          },
        );
        await this.maybePruneHistory(pendingPruneCount);
        return { kind: "saved", operationId: op.id, bookmarkId: current.id };
      } catch {
        op.phase = op.steps.length ? "uncertain" : "failed";
        await this.putSave(op).catch(() => {});
        return result(op.phase);
      }
    });
  }
  /** Finalize acknowledged saves only; never replay Chrome writes or pending undo. */
  recoverPendingSaves(url: string): Promise<void> {
    return this.serial(async () => {
      const pending = await this.db.operations
        .where("phase")
        .anyOf("prepared", "uncertain")
        .toArray();
      for (const op of pending) {
        if (isAllowedBookmarkUrl(op.intent.url, url))
          await this.recoverSave(op);
      }
    });
  }
  private async recoverSave(op: SaveOperation): Promise<SaveResult> {
    const fail = (kind: "conflict" | "uncertain" | "failed"): SaveResult => ({
      kind,
      operationId: op.id,
    });
    const undo = await this.db.undoOperations
      .where("saveOperationId")
      .equals(op.id)
      .first();
    if (undo && !["failed", "conflict"].includes(undo.phase))
      return fail(undo.phase === "done" ? "conflict" : "uncertain");
    if (op.phase === "undone") return fail("conflict");
    if (op.phase === "failed") return fail("failed");
    if (op.phase === "prepared" && op.steps.length === 0) {
      op.phase = "failed";
      await this.putSave(op).catch(() => {});
      return fail("failed");
    }
    if (op.phase === "applied" && op.after)
      return { kind: "saved", operationId: op.id, bookmarkId: op.after.id };
    // No speculative replays: only a fully acknowledged desired state can finish the journal.
    const a = op.after;
    if (
      a &&
      op.steps.length > 0 &&
      op.steps.every((s) => s.phase === "confirmed") &&
      a.title === op.intent.title &&
      a.url === op.intent.url &&
      a.parentId === op.intent.folderId &&
      sameBookmark(await this.bookmark(a.id), a)
    ) {
      op.phase = "applied";
      let pendingPruneCount = 0;
      await this.db.transaction(
        "rw",
        this.db.operations,
        this.db.preferenceEvents,
        this.db.meta,
        async () => {
          await this.putSave(op);
          await this.db.preferenceEvents.put({
            operationId: op.id,
            status: "active",
            updatedAt: Date.now(),
          });
          await this.bumpPreferenceRevision();
          pendingPruneCount = await this.bumpHistoryPruneCounter();
        },
      );
      await this.maybePruneHistory(pendingPruneCount);
      return { kind: "saved", operationId: op.id, bookmarkId: a.id };
    }
    return fail("uncertain");
  }
  recoverOperation(id: string): Promise<SaveResult> {
    return this.serial(async () => {
      const op = await this.db.operations.get(id);
      return op ? this.recoverSave(op) : { kind: "failed", operationId: id };
    });
  }
  createFolder(input: CreateFolderInput): Promise<CreateFolderResult> {
    return this.serial(async () => {
      const fail = (
        kind: "conflict" | "invalid-target" | "uncertain" | "failed",
      ): CreateFolderResult => ({ kind, operationId: input.operationId });
      if (!(await this.verify(input.sessionId))) return fail("failed");
      const { sessionId: _, ...intent } = input;
      const prior = await this.db.folderOperations.get(input.operationId);
      if (prior) {
        if (canonical(prior.intent) !== canonical(intent))
          return fail("conflict");
        return this.recoverFolder(prior);
      }
      if (!input.title.trim()) return fail("failed");
      if (!(await canAddTo(this.g, input.parentId)))
        return fail("invalid-target");
      const pending = await this.db.folderOperations
        .where("phase")
        .anyOf("prepared", "issuing", "uncertain")
        .toArray();
      for (const p of pending) {
        if (
          p.intent.parentId !== input.parentId ||
          p.intent.title !== input.title
        )
          continue;
        if (p.phase === "prepared") {
          p.phase = "failed";
          p.updatedAt = Date.now();
          await this.db.folderOperations.put(p).catch(() => {});
          continue;
        }
        return fail("uncertain");
      }
      const siblings = (await this.childrenOf(input.parentId)) ?? [];
      if (siblings.some((n) => n.url === undefined && n.title === input.title))
        return fail("conflict");
      const op: FolderOperation = {
        id: input.operationId,
        intent,
        phase: "prepared",
        folderId: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      try {
        await this.db.folderOperations.put(op);
        op.phase = "issuing";
        op.updatedAt = Date.now();
        await this.db.folderOperations.put(op);
      } catch {
        op.phase = "failed";
        op.updatedAt = Date.now();
        await this.db.folderOperations.put(op).catch(() => {});
        return fail("failed");
      }
      try {
        const created = await this.g.create({
          parentId: input.parentId,
          title: input.title,
        });
        this.changed();
        await this.checkpoint("after-folder-create");
        op.folderId = created.id;
        op.phase = "applied";
        let pendingPruneCount = 0;
        await this.db.transaction(
          "rw",
          this.db.folderOperations,
          this.db.meta,
          async () => {
            await this.db.folderOperations.put(op);
            pendingPruneCount = await this.bumpHistoryPruneCounter();
          },
        );
        await this.maybePruneHistory(pendingPruneCount);
        return this.recoverFolder(op);
      } catch {
        op.phase = "uncertain";
        await this.db.folderOperations.put(op).catch(() => {});
        return fail("uncertain");
      }
    });
  }
  private async recoverFolder(
    op: FolderOperation,
  ): Promise<CreateFolderResult> {
    if (op.phase === "applied" && op.folderId) {
      const node = await this.g.get(op.folderId);
      if (!node || node.url !== undefined || node.parentId === undefined) {
        return { kind: "conflict", operationId: op.id };
      }
      const ancestors: TreeNode[] = [];
      const seen = new Set<string>([node.id]);
      let parentId: string | undefined = node.parentId;
      while (parentId !== undefined) {
        if (seen.has(parentId)) {
          return { kind: "conflict", operationId: op.id };
        }
        seen.add(parentId);
        const parent = await this.g.get(parentId);
        if (!parent || parent.url !== undefined) {
          return { kind: "conflict", operationId: op.id };
        }
        ancestors.push(parent);
        parentId = parent.parentId;
      }
      const path = [
        ...ancestors
          .filter((a) => a.parentId !== undefined)
          .reverse()
          .map((a) => a.title),
        node.title,
      ].join(" / ");
      return {
        kind: "created",
        operationId: op.id,
        folder: {
          id: node.id,
          parentId: node.parentId,
          title: node.title,
          path,
          index: node.index ?? 0,
          ...folderCapabilities(node, ancestors),
          revision: 0,
        },
      };
    }
    if (op.phase === "prepared") {
      op.phase = "failed";
      op.updatedAt = Date.now();
      await this.db.folderOperations.put(op).catch(() => {});
      return { kind: "failed", operationId: op.id };
    }
    return {
      kind: op.phase === "failed" ? "failed" : "uncertain",
      operationId: op.id,
    };
  }
  recoverFolderOperation(id: string): Promise<CreateFolderResult> {
    return this.serial(async () => {
      const op = await this.db.folderOperations.get(id);
      return op ? this.recoverFolder(op) : { kind: "failed", operationId: id };
    });
  }
  undo(input: UndoInput): Promise<UndoResult> {
    return this.serial(async () => {
      if (!(await this.verify(input.sessionId))) return "unavailable";
      const prior = await this.db.undoOperations
        .where("saveOperationId")
        .equals(input.saveOperationId)
        .first();
      if (prior) return this.recoverUndoRecord(prior);
      const save = await this.db.operations.get(input.saveOperationId);
      if (!save?.after || save.phase !== "applied") return "unavailable";
      if (!sameBookmark(await this.bookmark(save.after.id), save.after))
        return "conflict";
      if (save.before && !(await canAddTo(this.g, save.before.parentId)))
        return "conflict";
      const op: UndoOperation = {
        id: crypto.randomUUID(),
        saveOperationId: save.id,
        phase: "prepared",
        expected: save.after,
        restore: save.before,
        steps: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      try {
        await this.db.transaction(
          "rw",
          this.db.undoOperations,
          this.db.preferenceEvents,
          this.db.meta,
          async () => {
            await this.putUndo(op);
            await this.db.preferenceEvents.update(save.id, {
              status: "suspended",
              updatedAt: Date.now(),
            });
            await this.bumpPreferenceRevision();
          },
        );
        await this.checkpoint("after-undo-prepared");
        return await this.executeUndo(op);
      } catch {
        return "uncertain";
      }
    });
  }
  private async executeUndo(op: UndoOperation): Promise<UndoResult> {
    let current: Bookmark | null = op.steps.at(-1)?.after ?? op.expected;
    if (!sameBookmark(await this.bookmark(op.expected.id), current))
      return this.abortUndo(op);
    if (op.restore && !(await canAddTo(this.g, op.restore.parentId)))
      return this.abortUndo(op);
    const step = async (
      kind: "update" | "move" | "remove",
      run: () => Promise<Bookmark | null>,
    ) => {
      if (!sameBookmark(await this.bookmark(op.expected.id), current))
        throw new Error("Conflict");
      const record = {
        kind,
        phase: "issued" as "issued" | "confirmed",
        before: current,
        after: null as Bookmark | null,
      };
      op.steps.push(record);
      op.phase = "applying";
      await this.putUndo(op);
      current = await run();
      this.changed();
      await this.checkpoint("after-inverse-api");
      record.after = current;
      record.phase = "confirmed";
      await this.putUndo(op);
      await this.checkpoint("after-step-confirmed");
    };
    try {
      if (!op.restore)
        await step("remove", async () => {
          await this.g.remove(op.expected.id);
          return null;
        });
      else {
        if (
          current!.title !== op.restore.title ||
          current!.url !== op.restore.url
        )
          await step("update", () =>
            this.g.update(op.expected.id, {
              title: op.restore!.title,
              url: op.restore!.url,
            }),
          );
        if (current!.parentId !== op.restore.parentId) {
          // Index is a best-effort hint; omit stale sibling offsets rather than failing restoration.
          await step("move", () =>
            this.g.move(op.expected.id, op.restore!.parentId),
          );
        }
      }
      if (!sameBookmark(await this.bookmark(op.expected.id), op.restore))
        throw new Error("Conflict");
      await this.checkpoint("before-undo-commit");
      return await this.finishUndo(op);
    } catch {
      op.phase = "uncertain";
      await this.putUndo(op).catch(() => {});
      return "uncertain";
    }
  }
  private async bumpPreferenceRevision() {
    await this.db.meta.put({
      key: "preferenceRevision",
      value: ((await this.db.meta.get("preferenceRevision"))?.value ?? 0) + 1,
    });
  }
  private async abortUndo(op: UndoOperation): Promise<UndoResult> {
    op.phase = op.steps.length ? "uncertain" : "conflict";
    await this.putUndo(op);
    // Restore learning only when no inverse call was issued AND the original save is still valid.
    if (
      !op.steps.length &&
      sameBookmark(await this.bookmark(op.expected.id), op.expected)
    )
      await this.db.transaction(
        "rw",
        this.db.preferenceEvents,
        this.db.meta,
        async () => {
          await this.db.preferenceEvents.update(op.saveOperationId, {
            status: "active",
            updatedAt: Date.now(),
          });
          await this.bumpPreferenceRevision();
        },
      );
    return op.phase;
  }
  private async finishUndo(op: UndoOperation): Promise<UndoResult> {
    op.phase = "done";
    let pendingPruneCount = 0;
    await this.db.transaction(
      "rw",
      this.db.undoOperations,
      this.db.operations,
      this.db.preferenceEvents,
      this.db.meta,
      async () => {
        await this.putUndo(op);
        await this.db.operations.update(op.saveOperationId, {
          phase: "undone",
          updatedAt: Date.now(),
        });
        await this.db.preferenceEvents.update(op.saveOperationId, {
          status: "revoked",
          updatedAt: Date.now(),
        });
        await this.bumpPreferenceRevision();
        pendingPruneCount = await this.bumpHistoryPruneCounter();
      },
    );
    await this.maybePruneHistory(pendingPruneCount);
    return "done";
  }
  private async recoverUndoRecord(op: UndoOperation): Promise<UndoResult> {
    if (op.phase === "done") return "done";
    if (op.phase === "conflict" || op.phase === "failed") return op.phase;
    if (op.steps.some((s) => s.phase === "issued")) return "uncertain";
    if (
      op.steps.length &&
      sameBookmark(await this.bookmark(op.expected.id), op.restore)
    )
      return this.finishUndo(op);
    if (op.phase === "prepared" && !op.steps.length)
      return this.executeUndo(op);
    return "uncertain";
  }
  recoverUndo(id: string): Promise<UndoResult> {
    return this.serial(async () => {
      const op = await this.db.undoOperations.get(id);
      return op ? this.recoverUndoRecord(op) : "unavailable";
    });
  }
  removeBookmark(input: RemoveBookmarkInput): Promise<RemoveBookmarkResult> {
    return this.serial(async () => {
      if (!(await this.verify(input.sessionId, input.page)))
        return { kind: "stale-page" };
      if (input.expected.url !== input.page.url) return { kind: "conflict" };
      const before = await this.bookmark(input.expected.id);
      if (!sameBookmark(before, input.expected) || !before)
        return { kind: "conflict" };
      try {
        await this.g.remove(before.id);
        const removalId = crypto.randomUUID();
        this.removedRecords.set(removalId, {
          sessionId: input.sessionId,
          tabId: input.page.tabId,
          bookmark: before,
        });
        while (this.removedRecords.size > 50) {
          const oldest = this.removedRecords.keys().next().value;
          if (!oldest) break;
          this.removedRecords.delete(oldest);
        }
        this.changed();
        return { kind: "removed", removalId, removed: before };
      } catch {
        return { kind: "failed" };
      }
    });
  }
  restoreBookmark(input: RestoreBookmarkInput): Promise<RestoreBookmarkResult> {
    return this.serial(async () => {
      if (!(await this.verify(input.sessionId, input.page)))
        return { kind: "stale-page" };
      const record = this.removedRecords.get(input.removalId);
      if (
        !record ||
        record.sessionId !== input.sessionId ||
        record.bookmark.url !== input.page.url
      )
        return { kind: "conflict" };
      if (record.restored)
        return { kind: "restored", bookmark: record.restored };
      if (!(await canAddTo(this.g, record.bookmark.parentId)))
        return { kind: "invalid-target" };
      try {
        const count = (await this.childrenOf(record.bookmark.parentId))?.length;
        const safeIndex =
          count === undefined
            ? undefined
            : Math.max(0, Math.min(record.bookmark.index, count));
        const created = asBookmark(
          await this.g.create({
            parentId: record.bookmark.parentId,
            title: record.bookmark.title,
            url: record.bookmark.url,
            ...(safeIndex === undefined ? {} : { index: safeIndex }),
          }),
        );
        record.restored = created;
        this.changed();
        return { kind: "restored", bookmark: created };
      } catch {
        return { kind: "failed" };
      }
    });
  }
}
