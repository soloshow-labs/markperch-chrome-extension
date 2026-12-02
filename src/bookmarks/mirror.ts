import type { TreeNode, Folder, Bookmark } from "../contracts/domain";
import type { Database } from "../storage/database";
import type { BookmarkGateway } from "./gateway";
import { asBookmark } from "./gateway";
export function folderCapabilities(node: TreeNode, ancestors: TreeNode[]) {
  const root = node.parentId === undefined;
  const managed = [node, ...ancestors].some(
    (n) => !!n.unmodifiable || n.folderType === "managed",
  );
  return {
    canAddChildren: node.url === undefined && !root && !managed,
    canModifySelf: !root && !managed && !node.folderType,
  };
}
export function flattenTree(tree: TreeNode[], revision: number) {
  const folders: Folder[] = [],
    bookmarks: Bookmark[] = [];
  const seen = new Set<string>();
  const stack = tree.map((node) => ({
    node,
    ancestors: [] as TreeNode[],
    path: [] as string[],
  }));
  while (stack.length) {
    const { node, ancestors, path } = stack.pop()!;
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    if (node.url !== undefined) {
      bookmarks.push(asBookmark(node));
      continue;
    }
    const next = node.parentId === undefined ? path : [...path, node.title];
    if (node.parentId !== undefined)
      folders.push({
        id: node.id,
        parentId: node.parentId,
        title: node.title,
        path: next.join(" / "),
        index: node.index ?? 0,
        ...folderCapabilities(node, ancestors),
        revision,
      });
    for (const child of node.children ?? [])
      stack.push({ node: child, ancestors: [...ancestors, node], path: next });
  }
  return { folders, bookmarks };
}
export class Mirror {
  private dirty = 1;
  private published = 0;
  private active?: Promise<void>;
  private cachedFolders?: Folder[];
  constructor(
    private db: Database,
    private gateway: BookmarkGateway,
  ) {}
  invalidate() {
    this.dirty++;
  }
  async refresh(): Promise<void> {
    if (this.active) return this.active;
    this.active = this.run().finally(() => {
      this.active = undefined;
    });
    return this.active;
  }
  private async run() {
    // Bounded reconciliation; changes arriving mid-read leave the mirror dirty for the next pass.
    for (let i = 0; i < 3 && this.published !== this.dirty; i++) {
      const version = this.dirty;
      const tree = await this.gateway.getTree();
      const data = flattenTree(tree, 0);
      const foldersChanged = await this.db.transaction(
        "rw",
        this.db.folders,
        this.db.bookmarks,
        this.db.meta,
        async () => {
          const revision =
            ((await this.db.meta.get("treeRevision"))?.value ?? 0) + 1;
          const nextFolders = data.folders.map((f) => ({ ...f, revision }));
          const oldFolders = new Map(
            (await this.db.folders.toArray()).map((f) => [f.id, f]),
          );
          const oldBookmarks = new Map(
            (await this.db.bookmarks.toArray()).map((b) => [b.id, b]),
          );
          const updated = nextFolders.filter((f) => {
            const old = oldFolders.get(f.id);
            oldFolders.delete(f.id);
            return (
              !old ||
              old.title !== f.title ||
              old.path !== f.path ||
              old.parentId !== f.parentId ||
              old.index !== f.index ||
              old.canAddChildren !== f.canAddChildren ||
              old.canModifySelf !== f.canModifySelf
            );
          });
          const changedBookmarks = data.bookmarks.filter((b) => {
            const old = oldBookmarks.get(b.id);
            oldBookmarks.delete(b.id);
            return (
              !old ||
              old.title !== b.title ||
              old.url !== b.url ||
              old.parentId !== b.parentId ||
              old.index !== b.index
            );
          });
          await this.db.folders.bulkDelete([...oldFolders.keys()]);
          await this.db.bookmarks.bulkDelete([...oldBookmarks.keys()]);
          await this.db.folders.bulkPut(updated);
          await this.db.bookmarks.bulkPut(changedBookmarks);
          if (
            updated.length ||
            oldFolders.size ||
            changedBookmarks.length ||
            oldBookmarks.size ||
            revision === 1
          )
            await this.db.meta.put({ key: "treeRevision", value: revision });
          return updated.length > 0 || oldFolders.size > 0;
        },
      );
      if (foldersChanged) this.cachedFolders = undefined;
      this.published = version;
    }
  }
  async folders() {
    try {
      await this.refresh();
      if (this.cachedFolders) return this.cachedFolders;
      const snap = this.published;
      const rows = await this.db.folders.toArray();
      if (this.published === snap && this.dirty === snap) {
        this.cachedFolders = rows;
      }
      return rows;
    } catch {
      // Browsing remains available when local persistence fails; writes still require a journal.
      return flattenTree(await this.gateway.getTree(), -1).folders;
    }
  }
  get pending() {
    return this.dirty !== this.published;
  }
}
