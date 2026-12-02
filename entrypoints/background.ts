import { defineBackground } from "wxt/utils/define-background";
import {
  Fallbacks,
  shouldInvalidateOnLoading,
} from "../src/application/fallbacks";
import { createLauncherRegistration } from "../src/application/launcher-registration";
import { createSessionRegistry } from "../src/application/sessions";
import { BadgeSync } from "../src/background/badge-sync";
import { createAiHandler } from "../src/background/handlers/ai";
import { createPanelHandler } from "../src/background/handlers/panel";
import { createPortraitsBackupHandler } from "../src/background/handlers/portraits-backup";
import {
  createSenderGuards,
  createSettingsHandler,
  type DocumentPage,
  type HandlerContext,
} from "../src/background/handlers/settings";
import { WindowManager } from "../src/background/window-manager";
import { chromeGateway } from "../src/bookmarks/gateway";
import { Mirror } from "../src/bookmarks/mirror";
import {
  maybePruneHistoryOnStartup,
  Mutations,
  type RemovedBookmarkRecord,
} from "../src/bookmarks/operations";
import { createWriteCoordinator } from "../src/bookmarks/write-coordinator";
import type { Folder, PageKey } from "../src/contracts/domain";
import {
  parseRequest,
  type Reply,
  type Request,
} from "../src/contracts/messages";
import { CredentialDatabase, Vault } from "../src/credentials/vault";
import { readLanguage } from "../src/i18n/storage";
import { Indexer } from "../src/indexing/scheduler";
import { Providers } from "../src/providers/client";
import { createTransport } from "../src/providers/transport";
import {
  claimRecommendation,
  extractCurrentPage,
  readRecommendationCache,
  recommendationSettings,
  writeRecommendationCache,
} from "../src/recommendation/chrome-port";
import { RecommendationService } from "../src/recommendation/service";
import {
  DEFAULT_PORTRAIT_FRESHNESS,
  excluded,
} from "../src/recommendation/types";
import { createFolderSearch } from "../src/search/folder-search";
import { getSettings, setSettings } from "../src/settings/local";
import { Database } from "../src/storage/database";
import { readTheme } from "../src/ui/theme";

export default defineBackground({
  type: "module",
  main() {
    const db = new Database();
    const mirror = new Mirror(db, chromeGateway);
    const serial = createWriteCoordinator();
    const vault = new Vault(new CredentialDatabase(), serial);
    const providers = new Providers(
      createTransport(vault, (origin) =>
        chrome.permissions.contains({ origins: [`${origin}/*`] }),
      ),
    );
    const indexer = new Indexer(
      db,
      vault,
      providers,
      Date.now,
      async () => {},
      async () => (await recommendationSettings()).excludedOrigins,
      async () => (await recommendationSettings()).ignoredFolderIds ?? [],
      async () =>
        (await recommendationSettings()).portraitFreshness ??
        DEFAULT_PORTRAIT_FRESHNESS,
    );

    const extractedCache = new Map<
      string,
      {
        time: number;
        promise: Promise<Awaited<ReturnType<typeof extractCurrentPage>>>;
      }
    >();
    const extractCacheKey = (page: PageKey) =>
      `${page.kind}:${page.tabId}:${page.kind === "document" ? page.documentId : ""}:${page.url}:${page.revision}`;
    function clearExtractedCache(tabId?: number) {
      const now = Date.now();
      for (const [key, entry] of extractedCache) {
        if (
          tabId === undefined ||
          key.includes(`:${tabId}:`) ||
          now - entry.time > 5_000
        ) {
          extractedCache.delete(key);
        }
      }
    }
    function cachedExtract(page: PageKey) {
      const now = Date.now();
      const key = extractCacheKey(page);
      const hit = extractedCache.get(key);
      if (hit && now - hit.time < 5_000) return hit.promise;
      for (const [k, entry] of extractedCache) {
        if (now - entry.time >= 5_000) extractedCache.delete(k);
      }
      const promise = extractCurrentPage(page).catch((error) => {
        if (extractedCache.get(key)?.promise === promise)
          extractedCache.delete(key);
        throw error;
      });
      extractedCache.set(key, { time: now, promise });
      return promise;
    }
    function prewarmExtract(page: PageKey) {
      void (async () => {
        try {
          const settings = await recommendationSettings();
          if (!settings.enabled || excluded(page.url, settings.excludedOrigins))
            return;
          await Promise.allSettled([
            cachedExtract(page),
            recommendations.prewarm(),
          ]);
        } catch {
          /* Prewarm is best-effort and must never fail popup opening. */
        }
      })();
    }

    let searchFolders: Folder[] | undefined;
    let search: ReturnType<typeof createFolderSearch> = () => [];
    async function folders() {
      const list = await mirror.folders();
      // Bookmark-only updates do not invalidate prepared folder names or pinyin.
      if (list !== searchFolders) {
        search = createFolderSearch(list);
        searchFolders = list;
      }
      return list;
    }

    const recommendations = new RecommendationService(
      db,
      vault,
      providers,
      indexer,
      {
        settings: recommendationSettings,
        folders,
        lexical: async (query) => {
          await folders();
          return search(query, 20);
        },
        extract: cachedExtract,
        verify: validatePage,
        claim: claimRecommendation,
        cache: {
          read: readRecommendationCache,
          write: writeRecommendationCache,
        },
        language: readLanguage,
      },
    );

    const writeRecommendationSettings = (
      settings: Awaited<ReturnType<typeof recommendationSettings>>,
    ) =>
      recommendations.changePolicy(async () => {
        clearExtractedCache();
        const previous = await recommendationSettings();
        await chrome.storage.local.set({ recommendationSettings: settings });
        if (
          (previous.portraitFreshness ?? DEFAULT_PORTRAIT_FRESHNESS) !==
          (settings.portraitFreshness ?? DEFAULT_PORTRAIT_FRESHNESS)
        ) {
          await indexer.ensureIndex().catch(() => {});
          void pumpIndexes();
        }
      });

    let indexing = false;
    let indexRerunRequested = false;
    async function pumpIndexes() {
      if (indexing) {
        indexRerunRequested = true;
        return;
      }
      indexing = true;
      let failed = false;
      let shouldRerunNow = false;
      try {
        indexRerunRequested = false;
        await chrome.alarms.create("markperch-index", { delayInMinutes: 0.5 });
        await mirror.refresh();
        await indexer.ensureIndex();
        const until = Date.now() + 1500;
        while (Date.now() < until && (await indexer.runBatch("local"))) {}
        await indexer.runBatch("semantic");
      } catch {
        failed = true;
        /* Manual collection remains usable if derived storage is unavailable. */
      } finally {
        const pending = await indexer.indexProgress().catch(() => []);
        const localJob = pending.find((j) => j.id === "local");
        const needsLocal =
          indexRerunRequested || !localJob || localJob.stale === true;
        const hasActiveWork =
          needsLocal ||
          pending.some(
            (j) => !j.stale && ["pending", "running"].includes(j.status),
          );
        if (hasActiveWork) {
          await chrome.alarms
            .create("markperch-index", {
              delayInMinutes: 0.5,
            })
            .catch(() => {});
          if (
            !failed &&
            (needsLocal ||
              pending.some((j) => !j.stale && j.status === "pending"))
          ) {
            shouldRerunNow = true;
          }
        } else {
          await chrome.alarms.clear("markperch-index").catch(() => {});
        }
        indexing = false;
        if (shouldRerunNow) setTimeout(() => void pumpIndexes(), 0);
      }
    }

    const registry = createSessionRegistry(
      Date.now,
      {
        extensionId: chrome.runtime.id,
      },
      (sid) => recommendations.cancel(sid),
    );
    const fallbacks = new Fallbacks({
      read: async () =>
        (await chrome.storage.session.get("fallbackState")).fallbackState,
      write: async (state) => {
        await chrome.storage.session.set({ fallbackState: state });
      },
    });
    const removedBookmarks = new Map<string, RemovedBookmarkRecord>();
    function clearRemovedBookmarks(tabId?: number) {
      for (const [id, rec] of removedBookmarks) {
        if (tabId === undefined || rec.tabId === tabId)
          removedBookmarks.delete(id);
      }
    }

    let windowManager!: WindowManager;
    const fallbackUrl = chrome.runtime.getURL("/fallback.html");
    const isPopupTab = (tabId: number, url?: string) =>
      windowManager?.isManagedTab(tabId) ||
      Boolean(url && url.startsWith(fallbackUrl));

    const badgeSync = new BadgeSync({
      readTreeRevision: async () =>
        (await db.meta.get("treeRevision"))?.value ?? 0,
      readBookmarks: () => db.bookmarks.toArray(),
      findExactFallback: (url) => chromeGateway.findExact(url),
      action: chrome.action,
      queryTabs: () => chrome.tabs.query({}),
      isIgnoredTab: (tabId) => windowManager?.isManagedTab(tabId) ?? false,
    });

    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    function changed() {
      recommendations.invalidate();
      mirror.invalidate();
      badgeSync.invalidate();
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        void mirror
          .refresh()
          .then(() => {
            badgeSync.invalidate();
            void pumpIndexes();
            void badgeSync.refreshTracked().catch(() => {});
            return chrome.runtime
              .sendMessage({ type: "tree-changed" })
              .catch(() => {});
          })
          .catch(() => {});
      }, 120);
    }

    async function validatePage(page: PageKey) {
      try {
        if (page.kind === "document") {
          const state = await chrome.tabs.sendMessage(
            page.tabId,
            { type: "page-state" },
            { documentId: page.documentId },
          );
          return state?.url === page.url && state?.revision === page.revision;
        }
        const tab = await chrome.tabs.get(page.tabId);
        return (
          tab.url === page.url &&
          (await fallbacks.revision(page.tabId)) === page.revision
        );
      } catch {
        return false;
      }
    }

    async function documentPage(
      tabId: number,
      documentId: string,
    ): Promise<DocumentPage> {
      const state = await chrome.tabs.sendMessage(
        tabId,
        { type: "page-state" },
        { documentId },
      );
      if (
        typeof state?.url !== "string" ||
        !/^https?:\/\//.test(state.url) ||
        !Number.isSafeInteger(state.revision)
      ) {
        throw Error("页面已改变");
      }
      return {
        kind: "document",
        tabId,
        documentId,
        url: state.url,
        revision: state.revision,
      };
    }

    async function captureTabDocument(
      tabId: number,
    ): Promise<DocumentPage | undefined> {
      try {
        const [injection] = await chrome.scripting.executeScript({
          target: { tabId },
          files: ["content-scripts/content.js"],
        });
        if (injection?.documentId) {
          return await documentPage(tabId, injection.documentId);
        }
      } catch {
        // Restricted pages use tab metadata.
      }
      return undefined;
    }

    const guards = createSenderGuards({
      extensionId: chrome.runtime.id,
      getUrl: (path) => chrome.runtime.getURL(path),
    });

    const ctx: HandlerContext = {
      db,
      mirror,
      serial,
      vault,
      providers,
      indexer,
      recommendations,
      registry,
      fallbacks,
      gateway: chromeGateway,
      folders,
      searchFolders: (query, limit) => search(query, limit),
      pumpIndexes,
      changed,
      notifyInvalidated: () => {
        void chrome.runtime
          .sendMessage({ type: "recommendation-invalidated" })
          .catch(() => {});
      },
      readRecSettings: recommendationSettings,
      writeRecSettings: writeRecommendationSettings,
      readLocalSettings: getSettings,
      writeLocalSettings: setSettings,
      readLanguage,
      readTheme,
      validatePage,
      documentPage,
      getTab: (tabId) => chrome.tabs.get(tabId),
      rebindSourceTab: async (tabId) => {
        const page = await captureTabDocument(tabId);
        const tab = await chrome.tabs.get(tabId);
        if (page) return { url: page.url, status: tab.status, page };
        return { url: tab.url, status: tab.status };
      },
      onSettingsChanged: () => syncLauncher(),
      openWindow: (tabId, openedFromBrowser, url, page, sourceWindowId) =>
        windowManager.openForTab({
          sourceTabId: tabId,
          openedFromBrowser,
          sourceWindowId,
          url,
          page: page && {
            documentId: page.documentId,
            revision: page.revision,
          },
        }),
      prewarmExtract,
      syncTabBadge: (tabId, url) => badgeSync.syncTab(tabId, url),
      findSimilarBookmarks: (url) => badgeSync.findSimilar(url),
      createMutations: (verify) =>
        new Mutations(
          db,
          chromeGateway,
          serial,
          verify,
          changed,
          undefined,
          removedBookmarks,
        ),
      trustedPage: guards.trustedPage,
      actor: guards.actor,
      topContent: guards.topContent,
    };

    const settingsHandler = createSettingsHandler(ctx);
    const aiHandler = createAiHandler(ctx);
    const panelHandler = createPanelHandler(ctx);
    const portraitsBackupHandler = createPortraitsBackupHandler(ctx);

    windowManager = new WindowManager({
      fallbacks,
      windows: chrome.windows,
      tabs: chrome.tabs,
      getFallbackUrl: () => chrome.runtime.getURL("/fallback.html"),
      hasPanelSession: registry.hasPanelSession,
      onBeforeRebind: (popupTabId) => {
        registry.invalidateTab(popupTabId);
        panelHandler.clearVerifyCache(popupTabId);
      },
    });

    async function open(tab: chrome.tabs.Tab) {
      if (tab.id === undefined) return;
      if (windowManager.isManagedTab(tab.id) || (await fallbacks.has(tab.id))) {
        if (tab.windowId !== undefined) {
          await chrome.windows
            .update(tab.windowId, { focused: true })
            .catch(() => {});
        }
        return;
      }
      if (tab.url) void badgeSync.syncTab(tab.id, tab.url).catch(() => {});
      const page = await captureTabDocument(tab.id);
      if (page) prewarmExtract(page);
      await ctx.openWindow(
        tab.id,
        true,
        page?.url ?? tab.url,
        page,
        tab.windowId,
      );
    }

    const registerLauncher = createLauncherRegistration(
      chrome.permissions,
      chrome.scripting,
      {
        isEnabled: async () => (await getSettings()).enabled,
        requireGlobalHost: true,
      },
    );
    function syncLauncher() {
      void registerLauncher().catch(() => {
        console.warn(
          "MarkPerch: launcher registration failed; retry on permission change or extension reload.",
        );
      });
    }

    function handle(
      request: Request,
      sender: chrome.runtime.MessageSender,
    ): Promise<unknown> {
      switch (request.type) {
        case "settings-get":
        case "settings-set":
        case "launcher-config":
        case "hide-origin":
        case "position":
        case "recommendation-settings-get":
        case "recommendation-settings-set":
        case "semantic-settings-set":
        case "learning-scope-get":
        case "learning-scope-set":
        case "preference-summary":
        case "clear-preferences":
          return settingsHandler(request, sender);

        case "ai-get":
        case "ai-save":
        case "ai-test":
        case "ai-profiles-get":
        case "ai-profile-save":
        case "ai-profile-delete":
        case "ai-models-list":
        case "usage-summary-get":
        case "index-status":
        case "index-start":
        case "title-search":
        case "recommendation-state":
        case "recommendation-start":
        case "recommendation-poll":
        case "recommendation-cancel":
          return aiHandler(request, sender);

        case "open-panel":
        case "fallback-grant":
        case "redeem":
        case "init":
        case "refresh":
        case "recent-folders":
        case "search":
        case "children":
        case "folder":
        case "edit":
        case "pin-folder":
        case "save":
        case "create-folder":
        case "undo":
        case "remove-bookmark":
        case "restore-bookmark":
          return panelHandler.handle(request, sender);

        case "portrait-notify":
        case "backup-export-snapshot":
        case "backup-apply-portraits":
          return portraitsBackupHandler(request, sender);

        default: {
          const _: never = request;
          void _;
          throw Error("不支持的操作");
        }
      }
    }

    // Register synchronously before any database or permission initialization.
    chrome.runtime.onConnect.addListener((port) => {
      if (port.name !== "markperch-rec") return;
      let unsubscribe: (() => void) | undefined;
      port.onMessage.addListener((msg: unknown) => {
        if (
          !msg ||
          typeof msg !== "object" ||
          (msg as { type?: unknown }).type !== "subscribe"
        )
          return;
        const { sessionId, requestId } = msg as {
          sessionId?: unknown;
          requestId?: unknown;
        };
        if (typeof sessionId !== "string" || typeof requestId !== "string")
          return;
        const who = port.sender ? guards.actor(port.sender) : null;
        if (!who || !registry.get(sessionId, who)) {
          port.disconnect();
          return;
        }
        unsubscribe?.();
        unsubscribe = recommendations.subscribe(
          sessionId,
          requestId,
          (event) => {
            try {
              port.postMessage(event);
            } catch {
              unsubscribe?.();
              unsubscribe = undefined;
            }
          },
        );
      });
      port.onDisconnect.addListener(() => {
        unsubscribe?.();
        unsubscribe = undefined;
      });
    });

    chrome.runtime.onMessage.addListener((raw, sender, respond) => {
      const request = parseRequest(raw);
      if (!request) return false;
      void handle(request, sender)
        .then((data) => respond({ ok: true, data } satisfies Reply))
        .catch((error) => {
          const message = error instanceof Error ? error.message : "";
          const safe =
            /^(AI 设置：|未授权|会话失效|会话存储不可用|页面已改变|页面已关闭|设置已改变|目录已改变|目录已不存在|请通过|请在|书签已改变|不支持)/.test(
              message,
            )
              ? message
              : "操作未完成，请刷新或重新打开面板";
          respond({ ok: false, error: safe } satisfies Reply);
        });
      return true;
    });

    chrome.action.onClicked.addListener(
      (tab) => void open(tab).catch(() => {}),
    );
    chrome.commands.onCommand.addListener((command) => {
      if (command === "open-panel")
        void chrome.tabs
          .query({ active: true, currentWindow: true })
          .then(([tab]) => tab && open(tab))
          .catch(() => {});
    });
    chrome.bookmarks.onCreated.addListener(changed);
    chrome.bookmarks.onRemoved.addListener(changed);
    chrome.bookmarks.onChanged.addListener(changed);
    chrome.bookmarks.onMoved.addListener(changed);
    chrome.bookmarks.onChildrenReordered.addListener(changed);
    chrome.bookmarks.onImportEnded.addListener(changed);

    function updateWindowBindings(tabId: number, removed = false) {
      void fallbacks
        .changed(tabId, removed)
        .then((windows) =>
          Promise.allSettled(windows.map((id) => chrome.tabs.remove(id))),
        )
        .catch(() => {});
    }

    function invalidateSourceTab(tabId: number) {
      clearExtractedCache(tabId);
      clearRemovedBookmarks(tabId);
      panelHandler.clearVerifyCache(tabId);
      updateWindowBindings(tabId);
      registry.invalidateTab(tabId);
      recommendations.invalidate(tabId);
    }

    chrome.windows?.onRemoved?.addListener((windowId) => {
      windowManager.onWindowRemoved(windowId);
    });
    chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
      if (isPopupTab(tabId, info.url ?? tab?.url)) return;
      if (info.url) {
        invalidateSourceTab(tabId);
      } else if (info.status === "loading") {
        void shouldInvalidateOnLoading(fallbacks, tabId, tab?.url, validatePage)
          .then((shouldInvalidate) => {
            if (shouldInvalidate) invalidateSourceTab(tabId);
          })
          .catch(() => invalidateSourceTab(tabId));
      }
      badgeSync.onTabUpdated(tabId, info, tab);
    });
    chrome.tabs.onActivated?.addListener(({ tabId }) => {
      if (windowManager.isManagedTab(tabId)) return;
      void chrome.tabs
        .get(tabId)
        .then((tab) => {
          if (tab?.url && !isPopupTab(tabId, tab.url)) {
            void badgeSync.syncTab(tabId, tab.url).catch(() => {});
          }
        })
        .catch(() => {});
    });
    chrome.tabs.onRemoved.addListener((tabId) => {
      clearExtractedCache(tabId);
      clearRemovedBookmarks(tabId);
      panelHandler.clearVerifyCache(tabId);
      badgeSync.onTabRemoved(tabId);
      registry.invalidateTab(tabId);
      recommendations.invalidate(tabId);
      updateWindowBindings(tabId, true);
      windowManager.onTabRemoved(tabId);
    });

    chrome.permissions.onAdded.addListener(syncLauncher);
    chrome.permissions.onRemoved.addListener(syncLauncher);
    chrome.runtime.onInstalled.addListener((details) => {
      syncLauncher();
      if (details.reason === "install") {
        void chrome.runtime.openOptionsPage().catch(() => {});
      }
    });
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === "markperch-index") void pumpIndexes();
    });
    chrome.runtime.onStartup.addListener(() => {
      void pumpIndexes();
      void maybePruneHistoryOnStartup(db, serial).catch(() => {});
    });

    void pumpIndexes();
    void maybePruneHistoryOnStartup(db, serial).catch(() => {});
    void chrome.storage.local
      .setAccessLevel({
        accessLevel: "TRUSTED_CONTEXTS",
      })
      .catch(() => {});
    syncLauncher();
  },
});
