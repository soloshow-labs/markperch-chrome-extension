import { asBookmark } from "../../bookmarks/gateway";
import { snapshot, type Folder, type PageKey } from "../../contracts/domain";
import type { Request } from "../../contracts/messages";
import { excluded } from "../../recommendation/types";
import { requireSession, type HandlerContext } from "./settings";

export type PanelRequest = Extract<
  Request,
  {
    type:
      | "open-panel"
      | "fallback-grant"
      | "redeem"
      | "init"
      | "refresh"
      | "recent-folders"
      | "search"
      | "children"
      | "folder"
      | "edit"
      | "pin-folder"
      | "save"
      | "create-folder"
      | "undo"
      | "remove-bookmark"
      | "restore-bookmark";
  }
>;

const VERIFY_CACHE_TTL_MS = 1500;
const VERIFY_CACHE_MAX_ENTRIES = 64;

function pageCacheKey(sid: string, page: PageKey): string {
  return `${sid}:${page.kind}:${page.tabId}:${page.kind === "document" ? page.documentId : ""}:${page.url}:${page.revision}`;
}

export function createPanelHandler(ctx: HandlerContext) {
  const now = ctx.now ?? Date.now;
  const searchVerifyCache = new Map<
    string,
    { time: number; tabId: number; fallbackTabId: number }
  >();

  function clearVerifyCache(tabId?: number): void {
    if (tabId === undefined) {
      searchVerifyCache.clear();
      return;
    }
    for (const [key, entry] of searchVerifyCache) {
      if (entry.tabId === tabId || entry.fallbackTabId === tabId) {
        searchVerifyCache.delete(key);
      }
    }
  }

  async function verifySearchPage(
    sid: string,
    page: PageKey,
    fallbackTabId: number,
  ): Promise<boolean> {
    const key = pageCacheKey(sid, page);
    const currentNow = now();
    const cached = searchVerifyCache.get(key);
    if (cached && currentNow - cached.time < VERIFY_CACHE_TTL_MS) {
      // Touch entry to preserve recency order.
      searchVerifyCache.delete(key);
      searchVerifyCache.set(key, cached);
      return true;
    }

    const ok = await ctx.validatePage(page);
    if (!ok) {
      searchVerifyCache.delete(key);
      return false;
    }

    for (const [k, entry] of searchVerifyCache) {
      if (currentNow - entry.time >= VERIFY_CACHE_TTL_MS) {
        searchVerifyCache.delete(k);
      }
    }
    while (searchVerifyCache.size >= VERIFY_CACHE_MAX_ENTRIES) {
      const oldestKey = searchVerifyCache.keys().next().value;
      if (oldestKey === undefined) break;
      searchVerifyCache.delete(oldestKey);
    }
    searchVerifyCache.set(key, {
      time: currentNow,
      tabId: page.tabId,
      fallbackTabId,
    });
    return true;
  }

  async function handle(
    request: PanelRequest,
    sender: chrome.runtime.MessageSender,
  ): Promise<unknown> {
    if (request.type === "open-panel") {
      if (!ctx.topContent(sender)) throw Error("未授权的页面");
      const settings = await ctx.readLocalSettings();
      if (
        !settings.enabled ||
        settings.hiddenOrigins.includes(new URL(sender.url!).origin)
      )
        throw Error("未授权的页面");
      const page = await ctx.documentPage(sender.tab!.id!, sender.documentId!);
      ctx.prewarmExtract?.(page);
      await ctx.openWindow(
        page.tabId,
        true,
        page.url,
        page,
        sender.tab?.windowId,
      );
      return true;
    }
    if (request.type === "fallback-grant") {
      if (
        !ctx.trustedPage(sender, "/fallback.html") ||
        sender.tab?.id === undefined
      ) {
        throw Error("未授权的窗口");
      }
      let rebound = false;
      if (request.rebind && ctx.rebindSourceTab) {
        const existing = await ctx.fallbacks.binding(sender.tab.id);
        if (existing) {
          const tab = await ctx.getTab(existing.sourceTabId).catch(() => {
            throw Error("页面已关闭，请通过原页面工具栏重新打开收藏面板");
          });
          const captured = await ctx
            .rebindSourceTab(existing.sourceTabId)
            .catch(() => {
              throw Error("页面已关闭，请通过原页面工具栏重新打开收藏面板");
            });
          const effectiveStatus = captured.status ?? tab.status;
          if (!captured.page && effectiveStatus === "loading") {
            throw Error("页面已改变，请通过原页面工具栏重新打开收藏面板");
          }
          if (captured.page && !(await ctx.validatePage(captured.page))) {
            throw Error("页面已改变，请重新打开面板");
          }
          const nextUrl = captured.page?.url ?? captured.url ?? tab.url;
          const nextDoc = captured.page
            ? {
                documentId: captured.page.documentId,
                revision: captured.page.revision,
              }
            : undefined;
          const currentRev = await ctx.fallbacks.revision(existing.sourceTabId);
          const sameDoc = nextDoc
            ? existing.document?.documentId === nextDoc.documentId &&
              existing.document.revision === nextDoc.revision
            : !existing.document;
          rebound =
            existing.revision !== currentRev ||
            (existing.url ?? undefined) !== (nextUrl ?? undefined) ||
            !sameDoc;
          const updated = await ctx.fallbacks.bindIfSameSource(
            sender.tab.id,
            existing.sourceTabId,
            currentRev,
            nextUrl,
            nextDoc,
            existing.openedFromBrowser,
          );
          if (!updated) {
            throw Error("页面已改变，请通过原页面工具栏重新打开收藏面板");
          }
          ctx.registry.invalidateTab(sender.tab.id);
          clearVerifyCache(sender.tab.id);
          if (captured.page && existing.openedFromBrowser)
            ctx.prewarmExtract(captured.page);
        }
      }
      const result = await ctx.fallbacks.resolve(sender.tab.id, (id) =>
        ctx.getTab(id),
      );
      if (result.kind === "permission") return { needsPermission: true };
      if (!(await ctx.validatePage(result.page)))
        throw Error("页面已改变，请重新打开面板");
      return {
        grant: ctx.registry.issue(result.page, sender.tab.id),
        autoRecommend: result.openedFromBrowser === true,
        ...(rebound ? { rebound: true } : {}),
      };
    }
    if (request.type === "redeem") {
      const who = ctx.actor(sender);
      const session = who && ctx.registry.redeem(request.grant, who);
      if (!session) throw Error("会话失效，请重新打开面板");
      return { sessionId: session };
    }

    const rawSid =
      "sessionId" in request ? request.sessionId : request.input.sessionId;
    const { sid, who, page, verify } = requireSession(ctx, rawSid, sender);

    if (request.type === "search") {
      if (!(await verifySearchPage(sid, page, who.tabId))) {
        throw Error("页面已改变，请重新打开面板");
      }
      await ctx.folders();
      return ctx.searchFolders(request.query, 20);
    }

    if (!(await verify(sid))) throw Error("页面已改变，请重新打开面板");

    switch (request.type) {
      case "save":
        return ctx.createMutations(verify).save(request.input);
      case "create-folder":
        return ctx.createMutations(verify).createFolder(request.input);
      case "undo":
        return ctx.createMutations(verify).undo({
          sessionId: sid,
          saveOperationId: request.saveOperationId,
        });
      case "remove-bookmark":
        return ctx.createMutations(verify).removeBookmark(request.input);
      case "restore-bookmark":
        return ctx.createMutations(verify).restoreBookmark(request.input);

      case "pin-folder": {
        const list = await ctx.folders();
        const target = list.find(
          (f) => f.id === request.folderId && f.canAddChildren,
        );
        if (request.pinned && !target) throw Error("目录已改变，请刷新");
        const nextPins = await ctx.serial(async () => {
          const current = await ctx.readLocalSettings();
          const existingPins = current.pinnedFolderIds ?? [];
          const pins = request.pinned
            ? [
                request.folderId,
                ...existingPins.filter((id) => id !== request.folderId),
              ].slice(0, 8)
            : existingPins.filter((id) => id !== request.folderId);
          await ctx.writeLocalSettings({ ...current, pinnedFolderIds: pins });
          return pins;
        });
        return nextPins
          .map((id) => list.find((f) => f.id === id && f.canAddChildren))
          .filter((f): f is Folder => !!f);
      }

      case "children": {
        const list = await ctx.folders();
        const ids = new Set(list.map((f) => f.id));
        const children = list
          .filter(
            (f) =>
              f.canAddChildren &&
              (request.parentId === null
                ? !ids.has(f.parentId)
                : f.parentId === request.parentId),
          )
          .sort((a, b) => a.index - b.index);
        return {
          items: children
            .slice(request.offset, request.offset + 50)
            .map((f) => ({
              ...f,
              hasChildren: list.some(
                (child) => child.parentId === f.id && child.canAddChildren,
              ),
            })),
          more: children.length > request.offset + 50,
        };
      }

      case "folder": {
        const list = await ctx.folders();
        return (
          list.find((f) => f.id === request.folderId && f.canAddChildren) ??
          null
        );
      }

      case "edit": {
        const list = await ctx.folders();
        const n = await ctx.gateway.get(request.bookmarkId);
        if (!n?.url || n.url !== page.url) throw Error("书签已改变，请刷新");
        return {
          expected: snapshot(asBookmark(n)),
          folder: list.find((f) => f.id === n.parentId) ?? null,
        };
      }

      case "recent-folders":
      case "init":
      case "refresh": {
        if (request.type === "refresh") ctx.mirror.invalidate();
        const list = await ctx.folders();
        if (request.type !== "recent-folders") {
          await ctx
            .createMutations(verify)
            .recoverPendingSaves(page.url)
            .catch(() => {});
        }
        const history = await ctx.db.operations
          .orderBy("updatedAt")
          .reverse()
          .limit(20)
          .toArray()
          .catch(() => []);
        const recent = history.find((o) => o.phase === "applied") ?? null;
        const recentFolders: Folder[] = [];
        for (const op of history) {
          const f = list.find(
            (x) => x.id === op.intent.folderId && x.canAddChildren,
          );
          if (f && !recentFolders.some((x) => x.id === f.id))
            recentFolders.push(f);
          if (recentFolders.length === 5) break;
        }
        if (request.type === "recent-folders") return recentFolders;

        const [tab, existing, similar, recSettings, localSettings] =
          await Promise.all([
            ctx.getTab(page.tabId),
            ctx.gateway.findExact(page.url),
            ctx.findSimilarBookmarks(page.url),
            ctx.readRecSettings(),
            ctx.readLocalSettings(),
          ]);
        void ctx.syncTabBadge(page.tabId, page.url).catch(() => {});
        const pinnedFolders = (localSettings.pinnedFolderIds ?? [])
          .map((id) => list.find((f) => f.id === id && f.canAddChildren))
          .filter((f): f is Folder => !!f);
        return {
          page,
          title: tab.title ?? page.url,
          existing: existing.map((b) => ({
            ...b,
            path: list.find((f) => f.id === b.parentId)?.path ?? "目录已改变",
          })),
          similarExisting: similar.map((b) => ({
            ...b,
            path: list.find((f) => f.id === b.parentId)?.path ?? "目录已改变",
          })),
          recent: recent ? { id: recent.id, title: recent.after?.title } : null,
          pinnedFolders,
          recentFolders,
          folderCount: list.filter((f) => f.canAddChildren).length,
          recommendationState: {
            enabled: recSettings.enabled,
            excluded: excluded(page.url, recSettings.excludedOrigins),
          },
        };
      }
    }
  }

  return { handle, clearVerifyCache };
}
