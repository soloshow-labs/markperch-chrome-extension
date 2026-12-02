import type { PortraitRecord } from "../portraits/store";
import type {
  IndexJob,
  IndexChunk,
  FolderProfile,
  FolderVector,
} from "../indexing/types";
import type { Capability } from "../providers/config";
import Dexie, { type EntityTable } from "dexie";
import type {
  Folder,
  Bookmark,
  SaveOperation,
  UndoOperation,
  FolderOperation,
  PreferenceEvent,
} from "../contracts/domain";

export type UsageLogRecord = {
  id: string;
  day: string;
  capability: Capability;
  provider: string;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  updatedAt: number;
};

export class Database extends Dexie {
  portraits!: EntityTable<PortraitRecord, "folderId">;
  folders!: EntityTable<Folder, "id">;
  bookmarks!: EntityTable<Bookmark, "id">;
  operations!: EntityTable<SaveOperation, "id">;
  undoOperations!: EntityTable<UndoOperation, "id">;
  folderOperations!: EntityTable<FolderOperation, "id">;
  preferenceEvents!: EntityTable<PreferenceEvent, "operationId">;
  meta!: EntityTable<{ key: string; value: number }, "key">;
  indexJobs!: EntityTable<IndexJob, "id">;
  indexChunks!: EntityTable<IndexChunk, "id">;
  profiles!: EntityTable<FolderProfile, "id">;
  vectors!: EntityTable<FolderVector, "id">;
  usageLogs!: EntityTable<UsageLogRecord, "id">;

  constructor(name = "markperch") {
    super(name);
    this.version(5).stores({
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
      vectors: "&id,generation,folderId",
      portraits: "&folderId,status",
      usageLogs: "&id,day,capability",
    });
    this.on("versionchange", () => this.close());
  }
}

export async function recordUsage(
  db: Database,
  entry: {
    capability: Capability;
    provider: string;
    model: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
  },
) {
  if (
    entry.requests <= 0 &&
    entry.inputTokens <= 0 &&
    entry.outputTokens <= 0 &&
    (entry.cachedInputTokens ?? 0) <= 0
  )
    return;
  const day = new Date().toISOString().slice(0, 10);
  const id = `${day}:${entry.capability}:${entry.provider}:${entry.model}`;
  await db.transaction("rw", db.usageLogs, async () => {
    const existing = await db.usageLogs.get(id);
    const cachedInputTokens =
      (existing?.cachedInputTokens ?? 0) + (entry.cachedInputTokens ?? 0);
    await db.usageLogs.put({
      id,
      day,
      capability: entry.capability,
      provider: entry.provider,
      model: entry.model,
      requests: (existing?.requests ?? 0) + entry.requests,
      inputTokens: (existing?.inputTokens ?? 0) + entry.inputTokens,
      outputTokens: (existing?.outputTokens ?? 0) + entry.outputTokens,
      ...(cachedInputTokens > 0 ? { cachedInputTokens } : {}),
      updatedAt: Date.now(),
    });
  });
}

export async function usageSummary(db: Database, days = 30) {
  const cutoff = new Date(Date.now() - Math.max(1, days) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const rows = await db.usageLogs.where("day").aboveOrEqual(cutoff).toArray();
  const totals: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
  } = { requests: 0, inputTokens: 0, outputTokens: 0 };
  let totalCachedInput = 0;
  const byModel = new Map<
    string,
    {
      capability: Capability;
      provider: string;
      model: string;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      cachedInputTokens?: number;
    }
  >();
  for (const row of rows) {
    totals.requests += row.requests;
    totals.inputTokens += row.inputTokens;
    totals.outputTokens += row.outputTokens;
    const rowCached = row.cachedInputTokens ?? 0;
    totalCachedInput += rowCached;
    const key = `${row.capability}:${row.provider}:${row.model}`;
    const prev = byModel.get(key);
    const modelCached = (prev?.cachedInputTokens ?? 0) + rowCached;
    byModel.set(key, {
      capability: row.capability,
      provider: row.provider,
      model: row.model,
      requests: (prev?.requests ?? 0) + row.requests,
      inputTokens: (prev?.inputTokens ?? 0) + row.inputTokens,
      outputTokens: (prev?.outputTokens ?? 0) + row.outputTokens,
      ...(modelCached > 0 ? { cachedInputTokens: modelCached } : {}),
    });
  }
  if (totalCachedInput > 0) totals.cachedInputTokens = totalCachedInput;
  return {
    days,
    totals,
    models: [...byModel.values()].sort((a, b) => b.requests - a.requests),
  };
}

const TERMINAL_SAVE_PHASES = new Set<SaveOperation["phase"]>([
  "applied",
  "undone",
  "failed",
]);
const TERMINAL_UNDO_PHASES = new Set<UndoOperation["phase"]>([
  "done",
  "conflict",
  "failed",
]);
const TERMINAL_FOLDER_PHASES = new Set<FolderOperation["phase"]>([
  "applied",
  "failed",
]);

/**
 * Checks via indexed phase queries whether any history table actually has
 * prunable terminal rows exceeding `keepLimit`, avoiding repeated full-table
 * scans on worker startup when only protected (non-terminal / undo-referenced)
 * rows push total row count over the limit.
 */
export async function hasExcessPrunableHistory(
  db: Database,
  keepLimit = 500,
): Promise<boolean> {
  const limit = Number.isNaN(keepLimit)
    ? 500
    : Math.max(0, Math.floor(keepLimit));
  const [terminalOpCount, terminalUndoCount, terminalFolderCount] =
    await Promise.all([
      db.operations
        .where("phase")
        .anyOf([...TERMINAL_SAVE_PHASES])
        .count(),
      db.undoOperations
        .where("phase")
        .anyOf([...TERMINAL_UNDO_PHASES])
        .count(),
      db.folderOperations
        .where("phase")
        .anyOf([...TERMINAL_FOLDER_PHASES])
        .count(),
    ]);
  if (terminalUndoCount > limit || terminalFolderCount > limit) return true;
  if (terminalOpCount <= limit) return false;
  const activeUndos = await db.undoOperations
    .where("phase")
    .noneOf([...TERMINAL_UNDO_PHASES])
    .toArray();
  if (activeUndos.length === 0) return true;
  const protectedIds = [...new Set(activeUndos.map((u) => u.saveOperationId))];
  const protectedOps = await db.operations.bulkGet(protectedIds);
  const protectedTerminalCount = protectedOps.filter(
    (op) => op && TERMINAL_SAVE_PHASES.has(op.phase),
  ).length;
  return terminalOpCount - protectedTerminalCount > limit;
}

/**
 * Prunes excess terminal history rows while keeping the newest `keepLimit`
 * completed records per table, protecting all non-terminal recovery rows and
 * `operations` referenced by active `undoOperations`, and cascading deleted
 * `operations` IDs to `preferenceEvents`.
 */
export async function pruneHistoryTables(
  db: Database,
  keepLimit = 500,
): Promise<{
  operations: number;
  undoOperations: number;
  folderOperations: number;
}> {
  const limit = Number.isNaN(keepLimit)
    ? 500
    : Math.max(0, Math.floor(keepLimit));
  return db.transaction(
    "rw",
    db.operations,
    db.undoOperations,
    db.folderOperations,
    db.preferenceEvents,
    async () => {
      const [opRows, undoRows, folderRows] = await Promise.all([
        db.operations.toArray(),
        db.undoOperations.toArray(),
        db.folderOperations.toArray(),
      ]);

      const protectedOpIds = new Set(
        undoRows
          .filter((u) => !TERMINAL_UNDO_PHASES.has(u.phase))
          .map((u) => u.saveOperationId),
      );

      const prunedOpIds = opRows
        .filter(
          (op) =>
            TERMINAL_SAVE_PHASES.has(op.phase) && !protectedOpIds.has(op.id),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(limit)
        .map((op) => op.id);

      const prunedUndoIds = undoRows
        .filter((u) => TERMINAL_UNDO_PHASES.has(u.phase))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(limit)
        .map((u) => u.id);

      const prunedFolderIds = folderRows
        .filter((f) => TERMINAL_FOLDER_PHASES.has(f.phase))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(limit)
        .map((f) => f.id);

      if (prunedOpIds.length > 0) {
        await db.operations.bulkDelete(prunedOpIds);
        await db.preferenceEvents.bulkDelete(prunedOpIds);
      }
      if (prunedUndoIds.length > 0) {
        await db.undoOperations.bulkDelete(prunedUndoIds);
      }
      if (prunedFolderIds.length > 0) {
        await db.folderOperations.bulkDelete(prunedFolderIds);
      }

      return {
        operations: prunedOpIds.length,
        undoOperations: prunedUndoIds.length,
        folderOperations: prunedFolderIds.length,
      };
    },
  );
}
