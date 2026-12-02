import type { Database } from "../storage/database";
import type { Bookmark, Folder } from "../contracts/domain";
import { learningFolders } from "../bookmarks/learning-scope";
import type { PageEvidence } from "./types";
import { excluded } from "./types";
import {
  createReferenceLibrary,
  referenceCriterion,
  referenceProject,
  type PackedPage,
} from "./reference-library";

const cache = new WeakMap<
  Database,
  { key: string; library: ReturnType<typeof createReferenceLibrary> }
>();

/** The current snapshot supplies titles only. Raw evaluation/page caches are not imported implicitly. */
export async function currentReferenceLibrary(
  db: Database,
  folders: Folder[],
  excludedOrigins: string[],
  ignoredFolderIds: string[] = [],
  preloadedBookmarks?: Promise<Bookmark[]> | Bookmark[],
) {
  const revision = (await db.meta.get("treeRevision"))?.value ?? 0;
  const writable = learningFolders(folders, ignoredFolderIds).filter(
    (f) => f.canAddChildren,
  );
  const key = JSON.stringify([
    revision,
    [...excludedOrigins].sort(),
    writable.map((f) => [f.id, f.path]),
  ]);
  const old = cache.get(db);
  if (old?.key === key) return old.library;
  const bookmarks = preloadedBookmarks
    ? await preloadedBookmarks
    : await db.bookmarks.toArray();
  const allowed = new Set(writable.map((f) => f.id));
  const records = bookmarks.flatMap((b) => {
    const project = referenceProject(b.url);
    return project &&
      allowed.has(b.parentId) &&
      !excluded(b.url, excludedOrigins)
      ? [{ id: b.id, folderId: b.parentId, project, title: b.title }]
      : [];
  });
  const library = createReferenceLibrary(writable, records, [], {
    cohort: `bookmark-tree-${revision}`,
  });
  // A caller's version check discards its result if the tree changes in flight.
  cache.set(db, { key, library });
  return library;
}

/** Structured example titles for Chat LLM candidate details without JSON round-trips. */
export function referenceExamplesForPage(
  library: ReturnType<typeof createReferenceLibrary>,
  ids: string[],
  page: PageEvidence,
  excludedProjects?: ReadonlySet<string>,
  packed?: PackedPage,
): Map<string, string[]> {
  const project = referenceProject(page.url);
  const blocked = new Set(excludedProjects);
  if (project) blocked.add(project);
  return new Map(
    library
      .select(ids, page, blocked, packed)
      .map((reference) => [
        reference.folderId,
        reference.selected.map((e) => e.title.slice(0, 180)),
      ]),
  );
}

/** Used by production and fixed replays; it accepts no reference answers. */
export function referenceEvidenceForPage(
  library: ReturnType<typeof createReferenceLibrary>,
  ids: string[],
  page: PageEvidence,
  profiles: ReadonlyMap<string, string>,
  excludedProjects?: ReadonlySet<string>,
  folderPurposes?: ReadonlyMap<string, string>,
  packed?: PackedPage,
) {
  const project = referenceProject(page.url);
  const blocked = new Set(excludedProjects);
  if (project) blocked.add(project);
  return new Map(
    library.select(ids, page, blocked, packed).map((reference) => {
      const explicitPurpose = folderPurposes?.get(reference.folderId);
      const profile = profiles.get(reference.folderId);
      const purpose =
        explicitPurpose ??
        (profile?.startsWith("用途：")
          ? profile.split("\n")[0]!.slice(3)
          : undefined);
      return [reference.folderId, referenceCriterion(reference, purpose)];
    }),
  );
}

/** Zero-network cross-lingual folder ranking by historical bookmark title TF-IDF. */
export function rankReferenceFoldersForPage(
  library: ReturnType<typeof createReferenceLibrary>,
  page: PageEvidence,
  limit = 15,
  excludedProjects?: ReadonlySet<string>,
  packed?: PackedPage,
): string[] {
  const project = referenceProject(page.url);
  const blocked = new Set(excludedProjects);
  if (project) blocked.add(project);
  return library.rankFolders(page, limit, blocked, packed);
}
