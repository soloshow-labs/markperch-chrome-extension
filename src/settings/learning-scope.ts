import type { Database } from "../storage/database";
import type { Folder } from "../contracts/domain";
import type { RecommendationSettings } from "../recommendation/types";

export type LearningScopePorts = {
  read: () => Promise<RecommendationSettings>;
  write: (settings: RecommendationSettings) => Promise<void>;
  folders: () => Promise<Folder[]>;
  invalidate: () => void;
};

/** Caller serializes all settings writes. Never schedule paid work here. */
export async function saveIgnoredFolders(
  db: Database,
  ports: LearningScopePorts,
  ids: string[],
  expectedRevision: number,
) {
  const previous = await ports.read();
  if (previous.revision !== expectedRevision)
    throw Error("设置已改变，请重新加载目录设置。");
  const available = new Set((await ports.folders()).map((f) => f.id));
  const oldRoots = new Set(previous.ignoredFolderIds ?? []);
  const roots = [...new Set(ids)].sort();
  if (roots.some((id) => !available.has(id) && !oldRoots.has(id)))
    throw Error("目录已不存在，请重新加载目录设置。");
  if (
    JSON.stringify(roots) ===
    JSON.stringify([...(previous.ignoredFolderIds ?? [])].sort())
  )
    return;
  ports.invalidate();
  // Fence both sides of the Chrome storage update: batches created during that
  // transition must not publish or resume paid work. Failure stays conservative.
  const fence = () =>
    db.transaction("rw", db.meta, async () => {
      await db.meta.put({
        key: "learningScopeRevision",
        value: ((await db.meta.get("learningScopeRevision"))?.value ?? 0) + 1,
      });
    });
  await fence();
  try {
    await ports.write({
      ...previous,
      ignoredFolderIds: roots,
      revision: previous.revision + 1,
    });
  } finally {
    await fence();
  }
}
