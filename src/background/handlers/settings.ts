import type { Fallbacks } from "../../application/fallbacks";
import type { createSessionRegistry } from "../../application/sessions";
import type { BookmarkGateway } from "../../bookmarks/gateway";
import { learningFolders } from "../../bookmarks/learning-scope";
import type { Mirror } from "../../bookmarks/mirror";
import type { Mutations } from "../../bookmarks/operations";
import type { WriteCoordinator } from "../../bookmarks/write-coordinator";
import type {
  Bookmark,
  Folder,
  Hit,
  LocalSettings,
  PageKey,
  PanelSender,
} from "../../contracts/domain";
import type { Request } from "../../contracts/messages";
import type { Vault } from "../../credentials/vault";
import type { Language } from "../../i18n/core";
import type { Indexer } from "../../indexing/scheduler";
import type { Providers } from "../../providers/client";
import { confirmedPreferenceSummary } from "../../recommendation/confirmed-preferences";
import type { RecommendationService } from "../../recommendation/service";
import type { RecommendationSettings } from "../../recommendation/types";
import { saveIgnoredFolders } from "../../settings/learning-scope";
import { saveSemanticEnabled } from "../../settings/semantic";
import { normalizeSiteOrigin } from "../../settings/site-origin";
import type { Database } from "../../storage/database";
import type { ThemeMode } from "../../ui/theme";

export type DocumentPage = Extract<PageKey, { kind: "document" }>;
export type PageVerify = (sessionId: string, key?: PageKey) => Promise<boolean>;

export interface HandlerContext {
  db: Database;
  mirror: Mirror;
  serial: WriteCoordinator;
  vault: Vault;
  providers: Providers;
  indexer: Indexer;
  recommendations: RecommendationService;
  registry: ReturnType<typeof createSessionRegistry>;
  fallbacks: Fallbacks;
  gateway: BookmarkGateway;

  folders: () => Promise<Folder[]>;
  searchFolders: (query: string, limit: number) => Hit[];
  pumpIndexes: () => Promise<void>;
  changed: () => void;
  notifyInvalidated: () => void;

  readRecSettings: () => Promise<RecommendationSettings>;
  writeRecSettings: (settings: RecommendationSettings) => Promise<void>;
  readLocalSettings: () => Promise<LocalSettings>;
  writeLocalSettings: (settings: LocalSettings) => Promise<void>;
  readLanguage: () => Promise<Language>;
  readTheme: () => Promise<ThemeMode>;

  validatePage: (page: PageKey) => Promise<boolean>;
  documentPage: (tabId: number, documentId: string) => Promise<DocumentPage>;
  getTab: (
    tabId: number,
  ) => Promise<{ url?: string; status?: string; title?: string }>;
  rebindSourceTab?: (
    tabId: number,
  ) => Promise<{ url?: string; status?: string; page?: DocumentPage }>;
  onSettingsChanged?: () => void;
  openWindow: (
    tabId: number,
    openedFromBrowser: boolean,
    url?: string,
    page?: DocumentPage,
    sourceWindowId?: number,
  ) => Promise<void>;
  prewarmExtract: (page: PageKey) => void;
  syncTabBadge: (tabId: number, url?: string) => Promise<void>;
  findSimilarBookmarks: (url: string) => Promise<Bookmark[]>;
  createMutations: (verify: PageVerify) => Mutations;

  trustedPage: (sender: chrome.runtime.MessageSender, path: string) => boolean;
  actor: (sender: chrome.runtime.MessageSender) => PanelSender | null;
  topContent: (sender: chrome.runtime.MessageSender) => boolean;
  now?: () => number;
}

export function createSenderGuards(identity: {
  extensionId: string;
  getUrl: (path: string) => string;
}) {
  const trustedPage = (
    sender: chrome.runtime.MessageSender,
    path: string,
  ): boolean => {
    if (
      sender.id !== identity.extensionId ||
      sender.frameId !== 0 ||
      !sender.url
    ) {
      return false;
    }
    const expected = new URL(identity.getUrl(path));
    try {
      const actual = new URL(sender.url);
      return (
        actual.origin === expected.origin &&
        actual.pathname === expected.pathname &&
        !actual.search
      );
    } catch {
      return false;
    }
  };

  const actor = (s: chrome.runtime.MessageSender): PanelSender | null =>
    s.id &&
    s.tab?.id !== undefined &&
    s.documentId &&
    s.frameId !== undefined &&
    s.url
      ? {
          extensionId: s.id,
          tabId: s.tab.id,
          documentId: s.documentId,
          frameId: s.frameId,
          url: s.url,
        }
      : null;

  const topContent = (s: chrome.runtime.MessageSender): boolean =>
    s.id === identity.extensionId &&
    s.frameId === 0 &&
    s.tab?.id !== undefined &&
    Boolean(s.documentId) &&
    /^https?:\/\//.test(s.url ?? "");

  return { trustedPage, actor, topContent };
}

export function requireSession(
  ctx: Pick<HandlerContext, "actor" | "registry" | "validatePage">,
  sessionId: string,
  sender: chrome.runtime.MessageSender,
): {
  sid: string;
  who: PanelSender;
  page: PageKey;
  verify: PageVerify;
} {
  const who = ctx.actor(sender);
  const page = who ? ctx.registry.get(sessionId, who) : null;
  if (!who || !page) {
    throw Error("会话失效，请重新打开面板");
  }
  const verify: PageVerify = async (sid: string, key?: PageKey) =>
    (await ctx.validatePage(page)) &&
    !!ctx.registry.get(sid, who) &&
    (!key || ctx.registry.allows(sid, who, key));
  return { sid: sessionId, who, page, verify };
}

export type SettingsRequest = Extract<
  Request,
  {
    type:
      | "settings-get"
      | "settings-set"
      | "launcher-config"
      | "hide-origin"
      | "position"
      | "recommendation-settings-get"
      | "recommendation-settings-set"
      | "semantic-settings-set"
      | "learning-scope-get"
      | "learning-scope-set"
      | "preference-summary"
      | "clear-preferences";
  }
>;

export function createSettingsHandler(ctx: HandlerContext) {
  return async function handleSettings(
    request: SettingsRequest,
    sender: chrome.runtime.MessageSender,
  ): Promise<unknown> {
    switch (request.type) {
      case "launcher-config":
      case "hide-origin":
      case "position": {
        if (!ctx.topContent(sender)) throw Error("未授权的页面");
        const origin = new URL(sender.url!).origin;
        const settings =
          request.type === "launcher-config"
            ? await ctx.readLocalSettings()
            : await ctx.serial(async () => {
                const previous = await ctx.readLocalSettings();
                const next: LocalSettings =
                  request.type === "hide-origin"
                    ? {
                        ...previous,
                        hiddenOrigins: [
                          ...new Set([...previous.hiddenOrigins, origin]),
                        ],
                      }
                    : {
                        ...previous,
                        position: { x: request.x, y: request.y },
                      };
                await ctx.writeLocalSettings(next);
                return next;
              });
        return {
          enabled: settings.enabled && !settings.hiddenOrigins.includes(origin),
          position: settings.position,
          language: await ctx.readLanguage(),
          theme: await ctx.readTheme(),
        };
      }

      case "settings-get": {
        if (!ctx.trustedPage(sender, "/options.html"))
          throw Error("请在扩展设置页操作");
        return ctx.readLocalSettings();
      }

      case "settings-set": {
        if (!ctx.trustedPage(sender, "/options.html"))
          throw Error("请在扩展设置页操作");
        return ctx.serial(async () => {
          const previous = await ctx.readLocalSettings();
          const origins = [
            ...new Set(request.hiddenOrigins.map(normalizeSiteOrigin)),
          ];
          await ctx.writeLocalSettings({
            ...previous,
            enabled: request.enabled,
            hiddenOrigins: origins,
            ...(request.pinnedFolderIds
              ? { pinnedFolderIds: request.pinnedFolderIds }
              : {}),
            ...(request.autoCloseAfterSave !== undefined
              ? { autoCloseAfterSave: request.autoCloseAfterSave }
              : {}),
          });
          ctx.onSettingsChanged?.();
          return ctx.readLocalSettings();
        });
      }

      case "recommendation-settings-get": {
        if (!ctx.trustedPage(sender, "/options.html"))
          throw Error("请在扩展设置页操作");
        return ctx.readRecSettings();
      }

      case "semantic-settings-set": {
        if (!ctx.trustedPage(sender, "/options.html"))
          throw Error("请在扩展设置页操作");
        await ctx.serial(() =>
          saveSemanticEnabled(
            {
              read: ctx.readRecSettings,
              write: ctx.writeRecSettings,
              invalidate: () => ctx.recommendations.invalidate(),
            },
            request.enabled,
            {
              ...(request.portraitFreshness !== undefined
                ? { portraitFreshness: request.portraitFreshness }
                : {}),
              ...(request.semanticSkipFolderLimit !== undefined
                ? { semanticSkipFolderLimit: request.semanticSkipFolderLimit }
                : {}),
              ...(request.semanticTimeoutMs !== undefined
                ? { semanticTimeoutMs: request.semanticTimeoutMs }
                : {}),
            },
          ),
        );
        ctx.notifyInvalidated();
        return ctx.readRecSettings();
      }

      case "recommendation-settings-set": {
        if (!ctx.trustedPage(sender, "/options.html"))
          throw Error("请在扩展设置页操作");
        const saved = await ctx.serial(async () => {
          const origins = [
            ...new Set(request.excludedOrigins.map(normalizeSiteOrigin)),
          ];
          const previous = await ctx.readRecSettings();
          if (previous.revision !== request.expectedRevision)
            throw Error("设置已改变，请刷新设置页后重试。");
          const next: RecommendationSettings = {
            ...previous,
            enabled: request.enabled,
            ...(request.strategy ? { strategy: request.strategy } : {}),
            ...(request.portraitFreshness !== undefined
              ? { portraitFreshness: request.portraitFreshness }
              : {}),
            ...(request.semanticSkipFolderLimit !== undefined
              ? { semanticSkipFolderLimit: request.semanticSkipFolderLimit }
              : {}),
            ...(request.semanticTimeoutMs !== undefined
              ? { semanticTimeoutMs: request.semanticTimeoutMs }
              : {}),
            excludedOrigins: origins,
            revision: previous.revision + 1,
          };
          await ctx.writeRecSettings(next);
          if (
            JSON.stringify([...origins].sort()) !==
            JSON.stringify([...previous.excludedOrigins].sort())
          ) {
            await ctx.db.transaction("rw", ctx.db.meta, async () => {
              await ctx.db.meta.put({
                key: "treeRevision",
                value:
                  ((await ctx.db.meta.get("treeRevision"))?.value ?? 0) + 1,
              });
            });
            void ctx.pumpIndexes();
          }
          return next;
        });
        ctx.notifyInvalidated();
        return saved;
      }

      case "learning-scope-get": {
        if (!ctx.trustedPage(sender, "/options.html"))
          throw Error("请在扩展设置页操作");
        return {
          folders: await ctx.folders(),
          settings: await ctx.readRecSettings(),
        };
      }

      case "learning-scope-set": {
        if (!ctx.trustedPage(sender, "/options.html"))
          throw Error("请在扩展设置页操作");
        await ctx.serial(() =>
          saveIgnoredFolders(
            ctx.db,
            {
              read: ctx.readRecSettings,
              write: ctx.writeRecSettings,
              folders: ctx.folders,
              invalidate: () => ctx.recommendations.invalidate(),
            },
            request.ignoredFolderIds,
            request.expectedRevision,
          ),
        );
        void ctx.pumpIndexes();
        ctx.notifyInvalidated();
        return {
          folders: await ctx.folders(),
          settings: await ctx.readRecSettings(),
        };
      }

      case "preference-summary": {
        if (!ctx.trustedPage(sender, "/options.html"))
          throw Error("请在扩展设置页操作");
        await ctx.mirror.refresh();
        const rec = await ctx.readRecSettings();
        return confirmedPreferenceSummary(
          ctx.db,
          learningFolders(await ctx.db.folders.toArray(), rec.ignoredFolderIds),
          rec.excludedOrigins,
        );
      }

      case "clear-preferences": {
        if (!ctx.trustedPage(sender, "/options.html"))
          throw Error("请在扩展设置页操作");
        ctx.recommendations.invalidate();
        await ctx.db.transaction(
          "rw",
          ctx.db.preferenceEvents,
          ctx.db.meta,
          async () => {
            await ctx.db.preferenceEvents
              .toCollection()
              .modify({ status: "revoked" });
            await ctx.db.meta.put({
              key: "preferenceRevision",
              value:
                ((await ctx.db.meta.get("preferenceRevision"))?.value ?? 0) + 1,
            });
          },
        );
        ctx.notifyInvalidated();
        return true;
      }
    }
  };
}
