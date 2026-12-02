import type { Database } from "../storage/database";
import {
  modelRevision,
  resolveProtocol,
  type ModelConfig,
} from "../providers/config";
import { ignoredFolderSet } from "../bookmarks/learning-scope";
import type { PortraitFreshness } from "../recommendation/types";
import {
  computeStructuralHash,
  portraitInput,
  type PortraitInput,
} from "./evidence";
import { portraitText, type Portrait } from "./model";
export { computeStructuralHash } from "./evidence";

/**
 * Resolves the effective model config for folder descriptions:
 * prefers an explicit "text" model; otherwise reuses a Chat LLM configured under "jev"
 * (never TypeSafe Jev, which cannot generate text descriptions).
 */
export function resolvePortraitModelConfig(
  textConfig: ModelConfig | undefined,
  jevConfig: ModelConfig | undefined,
): ModelConfig | undefined {
  if (textConfig && textConfig.model.trim()) return textConfig;
  if (
    jevConfig &&
    jevConfig.model.trim() &&
    resolveProtocol(jevConfig) !== "typesafe-jev"
  ) {
    return jevConfig;
  }
  return undefined;
}

/**
 * Namespaces portrait modelRevision so switching between a reused "jev" model
 * and an independent "text" model with the same numeric revision never collides.
 */
export function portraitModelRevision(config: ModelConfig | undefined): number {
  if (!config || !config.model.trim()) return 0;
  const rev = modelRevision(config);
  if (rev <= 0) return 0;
  return config.capability === "jev" ? -rev : rev;
}
export type PortraitRecord = {
  folderId: string;
  sourceHash: string;
  structuralHash?: string;
  neighborHash?: string;
  baselineBookmarkIds?: string[];
  modelRevision: number;
  promptVersion?: string;
  expansionSkipped?: "no-new-content";
  status: "reading" | "requesting" | "expanding" | "ready" | "error";
  draft?: Portrait;
  portrait?: Portrait;
  step: 1 | 2;
  pagesRead: number;
  pagesAvailable: number;
  titleCount: number;
  updatedAt: number;
  errorCode?: string;
  errorReason?: string;
  usage: {
    requests: number;
    measured: number;
    input: number;
    output: number;
    cachedInput?: number;
  };
};
export async function publishPortrait(db: Database, record: PortraitRecord) {
  await db.transaction("rw", db.portraits, db.meta, async () => {
    await db.portraits.put(record);
    await db.meta.put({
      key: "portraitRevision",
      value: ((await db.meta.get("portraitRevision"))?.value ?? 0) + 1,
    });
  });
}
export type ResolvedPortraits = {
  value: Map<string, string>;
  purposes: Map<string, string>;
  details: Map<string, Portrait>;
  softStale: Set<string>;
};
function exactInputMatch(
  record: Pick<PortraitRecord, "sourceHash" | "neighborHash">,
  input: Pick<PortraitInput, "sourceHash" | "neighborHash">,
): boolean {
  if (!input.sourceHash || record.sourceHash !== input.sourceHash) return false;
  return (
    (record.neighborHash ?? undefined) === (input.neighborHash ?? undefined)
  );
}
export function isPortraitSoftStale(
  record: Pick<
    PortraitRecord,
    | "status"
    | "portrait"
    | "modelRevision"
    | "sourceHash"
    | "structuralHash"
    | "neighborHash"
    | "baselineBookmarkIds"
  >,
  input: Pick<
    PortraitInput,
    | "sourceHash"
    | "structuralHash"
    | "neighborHash"
    | "bookmarkIds"
    | "hasPrivacyExclusions"
  >,
  expectedModelRevision: number,
  freshness: PortraitFreshness = "soft",
): boolean {
  if (freshness !== "soft") return false;
  if (
    record.status !== "ready" ||
    !record.portrait ||
    record.modelRevision !== expectedModelRevision
  )
    return false;
  if (!input.sourceHash || exactInputMatch(record, input)) return false;
  if (
    !record.structuralHash ||
    !input.structuralHash ||
    record.structuralHash !== input.structuralHash
  )
    return false;
  if (
    !Array.isArray(record.baselineBookmarkIds) ||
    record.baselineBookmarkIds.length === 0 ||
    !Array.isArray(input.bookmarkIds) ||
    input.bookmarkIds.length === 0
  )
    return false;
  // A removed source or changed neighbor sample may now be excluded. Its
  // previously generated text must not be sent again under the current scope.
  if (input.hasPrivacyExclusions && record.neighborHash !== input.neighborHash)
    return false;
  const baseline = new Set(record.baselineBookmarkIds);
  const current = new Set(input.bookmarkIds);
  let diff = 0;
  for (const id of current) if (!baseline.has(id)) diff++;
  for (const id of baseline) {
    if (current.has(id)) continue;
    if (input.hasPrivacyExclusions) return false;
    diff++;
  }
  return diff < 5 && diff < Math.ceil(record.baselineBookmarkIds.length * 0.2);
}
export function evaluatePortraitUsability(
  record:
    | Pick<
        PortraitRecord,
        | "status"
        | "portrait"
        | "modelRevision"
        | "sourceHash"
        | "structuralHash"
        | "neighborHash"
        | "baselineBookmarkIds"
      >
    | undefined,
  input: Pick<
    PortraitInput,
    | "sourceHash"
    | "structuralHash"
    | "neighborHash"
    | "bookmarkIds"
    | "hasPrivacyExclusions"
  >,
  expectedModelRevision: number,
  freshness: PortraitFreshness = "soft",
): { exactValid: boolean; softStale: boolean; usable: boolean } {
  const exactValid =
    !!record &&
    record.status === "ready" &&
    !!record.portrait &&
    record.modelRevision === expectedModelRevision &&
    exactInputMatch(record, input);
  const softStale =
    !exactValid &&
    !!record &&
    isPortraitSoftStale(record, input, expectedModelRevision, freshness);
  return { exactValid, softStale, usable: exactValid || softStale };
}
const cache = new WeakMap<Database, { key: string; data: ResolvedPortraits }>();
const inflight = new WeakMap<
  Database,
  { key: string; promise: Promise<ResolvedPortraits> }
>();
async function resolvePortraits(
  db: Database,
  config: ModelConfig | undefined,
  exclusions: string[],
  ignoredFolderIds: string[] = [],
  freshness: PortraitFreshness = "soft",
): Promise<ResolvedPortraits> {
  if (!config)
    return {
      value: new Map<string, string>(),
      purposes: new Map<string, string>(),
      details: new Map<string, Portrait>(),
      softStale: new Set<string>(),
    };
  const expectedModelRev = portraitModelRevision(config);
  if (!expectedModelRev)
    return {
      value: new Map<string, string>(),
      purposes: new Map<string, string>(),
      details: new Map<string, Portrait>(),
      softStale: new Set<string>(),
    };
  const [treeMeta, portraitMeta] = await db.meta.bulkGet([
    "treeRevision",
    "portraitRevision",
  ]);
  const key = JSON.stringify([
    treeMeta?.value,
    portraitMeta?.value,
    expectedModelRev,
    [...exclusions].sort(),
    [...ignoredFolderIds].sort(),
    freshness,
  ]);
  const old = cache.get(db);
  if (old?.key === key) return old.data;
  const pending = inflight.get(db);
  if (pending?.key === key) return pending.promise;

  const task = (async (): Promise<ResolvedPortraits> => {
    const records = await db.portraits.toArray();
    if (!records.length) {
      const empty: ResolvedPortraits = {
        value: new Map<string, string>(),
        purposes: new Map<string, string>(),
        details: new Map<string, Portrait>(),
        softStale: new Set<string>(),
      };
      cache.set(db, { key, data: empty });
      return empty;
    }
    const [folders, bookmarks] = await Promise.all([
      db.folders.toArray(),
      db.bookmarks.toArray(),
    ]);
    const folderById = new Map(folders.map((f) => [f.id, f]));
    const byFolder = new Map<string, typeof bookmarks>();
    const ignored = ignoredFolderSet(folders, ignoredFolderIds);
    for (const b of bookmarks) {
      const list = byFolder.get(b.parentId) ?? [];
      list.push(b);
      byFolder.set(b.parentId, list);
    }
    const value = new Map<string, string>();
    const purposes = new Map<string, string>();
    const details = new Map<string, Portrait>();
    const softStale = new Set<string>();
    const eligible = records.filter((r) => {
      const folder = folderById.get(r.folderId);
      return (
        !!folder?.canAddChildren &&
        !ignored.has(r.folderId) &&
        r.status === "ready" &&
        !!r.portrait &&
        r.modelRevision === expectedModelRev
      );
    });
    const neighborContext = {
      bookmarksByFolder: byFolder,
    };
    const checked = await Promise.all(
      eligible.map(async (r) => ({
        record: r,
        input: await portraitInput(
          folderById.get(r.folderId)!,
          folders,
          byFolder.get(r.folderId) ?? [],
          exclusions,
          expectedModelRev,
          ignoredFolderIds,
          neighborContext,
        ),
      })),
    );
    for (const { record, input } of checked) {
      const state = evaluatePortraitUsability(
        record,
        input,
        expectedModelRev,
        freshness,
      );
      if (state.usable) {
        value.set(record.folderId, portraitText(record.portrait!));
        purposes.set(record.folderId, record.portrait!.purpose);
        details.set(record.folderId, record.portrait!);
        if (state.softStale) softStale.add(record.folderId);
      }
    }
    const data: ResolvedPortraits = { value, purposes, details, softStale };
    cache.set(db, { key, data });
    return data;
  })();

  inflight.set(db, { key, promise: task });
  try {
    return await task;
  } finally {
    if (inflight.get(db)?.promise === task) inflight.delete(db);
  }
}
/** Resolve text profiles, purposes, and structured portraits in one single pass. */
export async function resolveCurrentPortraits(
  db: Database,
  config: ModelConfig | undefined,
  exclusions: string[],
  ignoredFolderIds: string[] = [],
  freshness: PortraitFreshness = "soft",
): Promise<ResolvedPortraits> {
  return resolvePortraits(db, config, exclusions, ignoredFolderIds, freshness);
}
/** Revalidate fingerprints after tree/config/privacy changes; never trust a stale generated scope. */
export async function currentPortraits(
  db: Database,
  config: ModelConfig | undefined,
  exclusions: string[],
  ignoredFolderIds: string[] = [],
  freshness: PortraitFreshness = "soft",
): Promise<Map<string, string>> {
  return (
    await resolvePortraits(db, config, exclusions, ignoredFolderIds, freshness)
  ).value;
}
export async function currentPortraitPurposes(
  db: Database,
  config: ModelConfig | undefined,
  exclusions: string[],
  ignoredFolderIds: string[] = [],
  freshness: PortraitFreshness = "soft",
): Promise<Map<string, string>> {
  return (
    await resolvePortraits(db, config, exclusions, ignoredFolderIds, freshness)
  ).purposes;
}
export async function currentPortraitDetails(
  db: Database,
  config: ModelConfig | undefined,
  exclusions: string[],
  ignoredFolderIds: string[] = [],
  freshness: PortraitFreshness = "soft",
): Promise<Map<string, Portrait>> {
  return (
    await resolvePortraits(db, config, exclusions, ignoredFolderIds, freshness)
  ).details;
}
