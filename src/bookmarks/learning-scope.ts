import type { Folder } from "../contracts/domain";

/** Folder IDs survive renames/moves. Resolve descendants from the current tree,
 * including future children, without interpreting ambiguous folder names. */
export function ignoredFolderSet(folders: Folder[], roots: readonly string[]) {
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    const ids = children.get(folder.parentId) ?? [];
    ids.push(folder.id);
    children.set(folder.parentId, ids);
  }
  const ignored = new Set<string>();
  const pending = [...roots];
  while (pending.length) {
    const id = pending.pop()!;
    if (ignored.has(id)) continue;
    ignored.add(id);
    pending.push(...(children.get(id) ?? []));
  }
  return ignored;
}

export function learningFolders(
  folders: Folder[],
  roots: readonly string[] = [],
) {
  const ignored = ignoredFolderSet(folders, roots);
  return folders.filter((folder) => !ignored.has(folder.id));
}
