import type { Bookmark, TreeNode } from "../contracts/domain";
export interface BookmarkGateway {
  getTree(): Promise<TreeNode[]>;
  get(id: string): Promise<TreeNode | null>;
  getChildren?(parentId: string): Promise<TreeNode[]>;
  findExact(url: string): Promise<Bookmark[]>;
  create(input: {
    parentId: string;
    title: string;
    url?: string;
    index?: number;
  }): Promise<TreeNode>;
  update(
    id: string,
    changes: { title?: string; url?: string },
  ): Promise<Bookmark>;
  move(id: string, parentId: string, index?: number): Promise<Bookmark>;
  remove(id: string): Promise<void>;
}
export function asBookmark(n: TreeNode): Bookmark {
  if (n.url === undefined || n.parentId === undefined)
    throw new Error("Not a bookmark");
  return {
    id: n.id,
    parentId: n.parentId,
    title: n.title,
    url: n.url,
    index: n.index ?? 0,
  };
}
export const chromeGateway: BookmarkGateway = {
  getTree: () => chrome.bookmarks.getTree(),
  get: async (id) => {
    try {
      return (await chrome.bookmarks.get(id))[0] ?? null;
    } catch {
      return null;
    }
  },
  getChildren: async (parentId) => {
    try {
      return await chrome.bookmarks.getChildren(parentId);
    } catch {
      return [];
    }
  },
  findExact: async (url) =>
    (await chrome.bookmarks.search({ url }))
      .filter((n) => n.url === url)
      .map(asBookmark),
  create: (input) => chrome.bookmarks.create(input),
  update: async (id, changes) =>
    asBookmark(await chrome.bookmarks.update(id, changes)),
  move: async (id, parentId, index) =>
    asBookmark(
      await chrome.bookmarks.move(id, {
        parentId,
        ...(index === undefined ? {} : { index }),
      }),
    ),
  remove: (id) => chrome.bookmarks.remove(id),
};
export async function canAddTo(
  g: BookmarkGateway,
  id: string,
): Promise<boolean> {
  const seen = new Set<string>();
  let n = await g.get(id);
  if (!n || n.url !== undefined || n.parentId === undefined) return false;
  while (n) {
    if (seen.has(n.id) || n.unmodifiable || n.folderType === "managed")
      return false;
    seen.add(n.id);
    if (n.parentId === undefined) return true;
    n = await g.get(n.parentId);
  }
  return false;
}
