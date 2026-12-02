export type PageKey =
  | {
      kind: "document";
      tabId: number;
      documentId: string;
      url: string;
      revision: number;
    }
  | { kind: "metadata"; tabId: number; url: string; revision: number };
export type TreeNode = {
  id: string;
  parentId?: string;
  title: string;
  url?: string;
  index?: number;
  unmodifiable?: string;
  folderType?: string;
  children?: TreeNode[];
};
export type Folder = {
  id: string;
  parentId: string;
  title: string;
  path: string;
  index: number;
  canAddChildren: boolean;
  canModifySelf: boolean;
  revision: number;
};
export type Bookmark = {
  id: string;
  parentId: string;
  title: string;
  url: string;
  index: number;
};
export type BookmarkSnapshot = Pick<
  Bookmark,
  "id" | "parentId" | "title" | "url"
>;
export type Hit = {
  folderId: string;
  title: string;
  path: string;
  rank: number;
  source: "name" | "path" | "pinyin" | "title";
};
export type Selection = {
  folderId: string | null;
  origin: "none" | "manual" | "ai";
};
export type Recommendation = {
  status: "complete" | "basic" | "incomplete" | "no-match";
  best: string | null;
};
export type SaveFeedback = {
  version: 1;
  selection: "manual" | "automatic" | "existing";
  recommendation?: {
    best: string;
    alternatives: string[];
    preferenceApplied: boolean;
  };
};
export type SaveInput = {
  operationId: string;
  sessionId: string;
  page: PageKey;
  folderId: string;
  title: string;
  url: string;
  target: { kind: "create" } | { kind: "edit"; expected: BookmarkSnapshot };
  feedback: SaveFeedback;
};
export type SaveIntent = Omit<SaveInput, "sessionId" | "feedback"> & {
  feedback?: SaveFeedback;
};
export type SaveResult =
  | { kind: "saved"; operationId: string; bookmarkId: string }
  | {
      kind:
        "conflict" | "invalid-target" | "stale-page" | "uncertain" | "failed";
      operationId: string;
    };
export type WriteStep = {
  kind: "create" | "update" | "move" | "remove";
  phase: "issued" | "confirmed";
  before: Bookmark | null;
  after: Bookmark | null;
};
export type SaveOperation = {
  id: string;
  intent: SaveIntent;
  phase: "prepared" | "applied" | "uncertain" | "undone" | "failed";
  before: Bookmark | null;
  after: Bookmark | null;
  steps: WriteStep[];
  createdAt: number;
  updatedAt: number;
};
export type UndoInput = { sessionId: string; saveOperationId: string };
export type UndoResult =
  "done" | "conflict" | "unavailable" | "uncertain" | "failed";
export type RemoveBookmarkInput = {
  sessionId: string;
  page: PageKey;
  expected: BookmarkSnapshot;
};
export type RemoveBookmarkResult =
  | { kind: "removed"; removalId: string; removed: Bookmark }
  | { kind: "conflict" | "stale-page" | "failed" };
export type RestoreBookmarkInput = {
  sessionId: string;
  page: PageKey;
  removalId: string;
};
export type RestoreBookmarkResult =
  | { kind: "restored"; bookmark: Bookmark }
  | { kind: "conflict" | "invalid-target" | "stale-page" | "failed" };
export type UndoOperation = {
  id: string;
  saveOperationId: string;
  phase: "prepared" | "applying" | "uncertain" | "done" | "conflict" | "failed";
  expected: Bookmark;
  restore: Bookmark | null;
  steps: WriteStep[];
  createdAt: number;
  updatedAt: number;
};
export type PreferenceEvent = {
  operationId: string;
  status: "active" | "suspended" | "revoked";
  updatedAt: number;
};
export type CreateFolderInput = {
  operationId: string;
  sessionId: string;
  parentId: string;
  title: string;
};
export type CreateFolderResult =
  | { kind: "created"; operationId: string; folder: Folder }
  | {
      kind: "conflict" | "invalid-target" | "uncertain" | "failed";
      operationId: string;
    };
export type FolderOperation = {
  id: string;
  intent: Omit<CreateFolderInput, "sessionId">;
  phase: "prepared" | "issuing" | "applied" | "uncertain" | "failed";
  folderId: string | null;
  createdAt: number;
  updatedAt: number;
};
export type PanelSender = {
  extensionId: string;
  tabId: number;
  documentId: string;
  frameId: number;
  url: string;
};
export type LocalSettings = {
  enabled: boolean;
  hiddenOrigins: string[];
  pinnedFolderIds?: string[];
  position: { x: number; y: number };
  autoCloseAfterSave?: boolean;
};
export const defaults: LocalSettings = {
  enabled: true,
  hiddenOrigins: [],
  pinnedFolderIds: [],
  position: { x: 1, y: 0.55 },
  autoCloseAfterSave: true,
};
export function snapshot(b: Bookmark): BookmarkSnapshot {
  return { id: b.id, parentId: b.parentId, title: b.title, url: b.url };
}
export function sameBookmark(
  a: BookmarkSnapshot | null,
  b: BookmarkSnapshot | null,
): boolean {
  return a === null || b === null
    ? a === b
    : a.id === b.id &&
        a.parentId === b.parentId &&
        a.title === b.title &&
        a.url === b.url;
}
