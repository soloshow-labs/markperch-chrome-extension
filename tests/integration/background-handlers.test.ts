import { afterEach, describe, expect, it, vi } from "vitest";
import { Fallbacks } from "../../src/application/fallbacks";
import { createSessionRegistry } from "../../src/application/sessions";
import { createAiHandler } from "../../src/background/handlers/ai";
import { createPanelHandler } from "../../src/background/handlers/panel";
import { createPortraitsBackupHandler } from "../../src/background/handlers/portraits-backup";
import {
  createSenderGuards,
  createSettingsHandler,
  type HandlerContext,
} from "../../src/background/handlers/settings";
import { asBookmark, type BookmarkGateway } from "../../src/bookmarks/gateway";
import { Mirror } from "../../src/bookmarks/mirror";
import { Mutations } from "../../src/bookmarks/operations";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
import {
  defaults,
  type Bookmark,
  type LocalSettings,
  type PageKey,
  type TreeNode,
} from "../../src/contracts/domain";
import { parseRequest } from "../../src/contracts/messages";
import { CredentialDatabase, Vault } from "../../src/credentials/vault";
import { Indexer } from "../../src/indexing/scheduler";
import { portraitInput } from "../../src/portraits/evidence";
import {
  isPortraitSoftStale,
  resolveCurrentPortraits,
  type PortraitRecord,
} from "../../src/portraits/store";
import { Providers } from "../../src/providers/client";
import { ServiceError } from "../../src/providers/config";
import { createFolderSearch } from "../../src/search/folder-search";
import {
  buildBackupPayload,
  parseBackupPayload,
} from "../../src/settings/backup";
import { RecommendationService } from "../../src/recommendation/service";
import {
  recommendationDefaults,
  type RecommendationSettings,
} from "../../src/recommendation/types";
import { Database } from "../../src/storage/database";

const EXT_ID = "test-ext-id";
const optionsSender = (): chrome.runtime.MessageSender => ({
  id: EXT_ID,
  frameId: 0,
  url: `chrome-extension://${EXT_ID}/options.html`,
});
const portraitsSender = (): chrome.runtime.MessageSender => ({
  id: EXT_ID,
  frameId: 0,
  url: `chrome-extension://${EXT_ID}/portraits.html`,
});
const fallbackSender = (tabId = 200): chrome.runtime.MessageSender => ({
  id: EXT_ID,
  frameId: 0,
  documentId: "fallback-doc",
  tab: { id: tabId } as chrome.tabs.Tab,
  url: `chrome-extension://${EXT_ID}/fallback.html`,
});
const contentSender = (
  tabId = 10,
  url = "https://example.test/article",
  documentId = "page-doc",
): chrome.runtime.MessageSender => ({
  id: EXT_ID,
  frameId: 0,
  documentId,
  tab: { id: tabId, windowId: 1, url } as chrome.tabs.Tab,
  url,
});

async function createHarness(options?: {
  now?: () => number;
  validatePage?: (page: PageKey) => Promise<boolean>;
}) {
  const db = new Database(`bg-handlers-${crypto.randomUUID()}`);
  const credDb = new CredentialDatabase(`bg-creds-${crypto.randomUUID()}`);
  await db.open();
  await credDb.open();

  const nodes = new Map<string, TreeNode>([
    ["root", { id: "root", title: "" }],
    [
      "bar",
      {
        id: "bar",
        parentId: "root",
        title: "书签栏",
        folderType: "bookmarks-bar",
      },
    ],
    ["f1", { id: "f1", parentId: "bar", title: "AI 工具", index: 0 }],
    ["f2", { id: "f2", parentId: "bar", title: "私人财务", index: 1 }],
  ]);

  const gateway: BookmarkGateway = {
    async getTree() {
      const root = structuredClone(nodes.get("root")!);
      const walk = (n: TreeNode) => {
        n.children = [...nodes.values()]
          .filter((x) => x.parentId === n.id)
          .map((x) => structuredClone(x));
        n.children.forEach(walk);
      };
      walk(root);
      return [root];
    },
    async get(id) {
      return structuredClone(nodes.get(id) ?? null);
    },
    async findExact(url) {
      return [...nodes.values()].filter((x) => x.url === url).map(asBookmark);
    },
    async create(input) {
      const n = { id: `bm-${crypto.randomUUID()}`, index: 0, ...input };
      nodes.set(n.id, n);
      return structuredClone(n);
    },
    async update(id, changes) {
      const n = nodes.get(id)!;
      Object.assign(n, changes);
      return asBookmark(n);
    },
    async move(id, parentId) {
      const n = nodes.get(id)!;
      n.parentId = parentId;
      return asBookmark(n);
    },
    async remove(id) {
      nodes.delete(id);
    },
  };

  const mirror = new Mirror(db, gateway);
  const serial = createWriteCoordinator();
  const vault = new Vault(credDb, serial);
  const providers = new Providers(async () => ({
    choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
    usage: {
      prompt_tokens: 12,
      completion_tokens: 4,
      prompt_tokens_details: { cached_tokens: 8 },
    },
  }));
  const indexer = new Indexer(db, vault, providers);

  let localSettings: LocalSettings = { ...defaults };
  let recSettings: RecommendationSettings = { ...recommendationDefaults };
  let fallbackState: unknown;

  const registry = createSessionRegistry(Date.now, { extensionId: EXT_ID });
  const fallbacks = new Fallbacks({
    read: async () => structuredClone(fallbackState),
    write: async (s) => {
      fallbackState = structuredClone(s);
    },
  });

  const validatePageSpy = vi.fn(options?.validatePage ?? (async () => true));
  const prewarmSpy = vi.fn();
  const openWindowSpy = vi.fn(async () => {});
  const pumpSpy = vi.fn(async () => {});
  const notifySpy = vi.fn();
  const findSimilarSpy = vi.fn(async (): Promise<Bookmark[]> => []);
  const createMutationsSpy = vi.fn(
    (verify: (sid: string, key?: PageKey) => Promise<boolean>) =>
      new Mutations(db, gateway, serial, verify, () => {}),
  );

  let folderSearch = createFolderSearch([]);
  const folders = async () => {
    const list = await mirror.folders();
    folderSearch = createFolderSearch(list);
    return list;
  };

  const recommendations = new RecommendationService(
    db,
    vault,
    providers,
    indexer,
    {
      settings: async () => recSettings,
      folders,
      lexical: async (q) => {
        await folders();
        return folderSearch(q, 20);
      },
      extract: async (p) => ({
        title: p.url,
        url: p.url,
        description: "",
        headings: [],
        text: "",
        truncated: false,
        mode: "metadata",
      }),
      verify: validatePageSpy,
      claim: async () => true,
      cache: { read: async () => null, write: async () => {} },
      language: async () => "zh-CN",
    },
  );
  const invalidateRecSpy = vi.spyOn(recommendations, "invalidate");

  const guards = createSenderGuards({
    extensionId: EXT_ID,
    getUrl: (path) => `chrome-extension://${EXT_ID}${path}`,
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
    gateway,
    folders,
    searchFolders: (q, limit) => folderSearch(q, limit),
    pumpIndexes: pumpSpy,
    changed: () => {},
    notifyInvalidated: notifySpy,
    readRecSettings: async () => structuredClone(recSettings),
    writeRecSettings: async (s) => {
      recSettings = structuredClone(s);
    },
    readLocalSettings: async () => structuredClone(localSettings),
    writeLocalSettings: async (s) => {
      localSettings = structuredClone(s);
    },
    readLanguage: async () => "zh-CN",
    readTheme: async () => "light",
    validatePage: validatePageSpy,
    documentPage: async (tabId, documentId) => ({
      kind: "document",
      tabId,
      documentId,
      url: "https://example.test/article",
      revision: 0,
    }),
    getTab: async () => ({
      url: "https://example.test/article",
      status: "complete",
      title: "Example Article",
    }),
    openWindow: openWindowSpy,
    prewarmExtract: prewarmSpy,
    syncTabBadge: async () => {},
    findSimilarBookmarks: findSimilarSpy,
    createMutations: createMutationsSpy,
    trustedPage: guards.trustedPage,
    actor: guards.actor,
    topContent: guards.topContent,
    now: options?.now,
  };

  const settingsHandler = createSettingsHandler(ctx);
  const aiHandler = createAiHandler(ctx);
  const panelHandler = createPanelHandler(ctx);
  const portraitsBackupHandler = createPortraitsBackupHandler(ctx);

  async function cleanup() {
    db.close();
    credDb.close();
    await db.delete();
    await credDb.delete();
  }

  return {
    db,
    nodes,
    ctx,
    settingsHandler,
    aiHandler,
    panelHandler,
    portraitsBackupHandler,
    validatePageSpy,
    prewarmSpy,
    openWindowSpy,
    pumpSpy,
    notifySpy,
    findSimilarSpy,
    createMutationsSpy,
    invalidateRecSpy,
    cleanup,
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()!();
  }
  vi.unstubAllGlobals();
});

describe("Background handlers integration", () => {
  it("preserves omitted Wave 0 settings fields across settings-set, semantic-settings-set, and recommendation-settings-set", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    // 1. settings-set: set autoCloseAfterSave: false, then omit it -> must stay false.
    const s1 = (await h.settingsHandler(
      {
        type: "settings-set",
        enabled: true,
        hiddenOrigins: ["https://a.test/page"],
        autoCloseAfterSave: false,
      },
      optionsSender(),
    )) as LocalSettings;
    expect(s1.autoCloseAfterSave).toBe(false);
    expect(s1.hiddenOrigins).toEqual(["https://a.test"]);

    const s2 = (await h.settingsHandler(
      {
        type: "settings-set",
        enabled: true,
        hiddenOrigins: [],
      },
      optionsSender(),
    )) as LocalSettings;
    expect(s2.autoCloseAfterSave).toBe(false);

    // 2. semantic-settings-set: forward optional fields and preserve when omitted.
    const rec1 = (await h.settingsHandler(
      {
        type: "semantic-settings-set",
        enabled: true,
        portraitFreshness: "strict",
        semanticSkipFolderLimit: 64,
        semanticTimeoutMs: 1200,
      },
      optionsSender(),
    )) as RecommendationSettings;
    expect(rec1).toMatchObject({
      semanticEnabled: true,
      portraitFreshness: "strict",
      semanticSkipFolderLimit: 64,
      semanticTimeoutMs: 1200,
      revision: 1,
    });

    const rec2 = (await h.settingsHandler(
      {
        type: "semantic-settings-set",
        enabled: false,
      },
      optionsSender(),
    )) as RecommendationSettings;
    expect(rec2).toMatchObject({
      semanticEnabled: false,
      portraitFreshness: "strict",
      semanticSkipFolderLimit: 64,
      semanticTimeoutMs: 1200,
      revision: 2,
    });

    // 3. recommendation-settings-set: preserve omitted Wave 0 fields and bump treeRevision on origin change.
    const rec3 = (await h.settingsHandler(
      {
        type: "recommendation-settings-set",
        expectedRevision: 2,
        enabled: true,
        excludedOrigins: ["https://private.test/x"],
      },
      optionsSender(),
    )) as RecommendationSettings;
    expect(rec3).toMatchObject({
      enabled: true,
      portraitFreshness: "strict",
      semanticSkipFolderLimit: 64,
      semanticTimeoutMs: 1200,
      excludedOrigins: ["https://private.test"],
      revision: 3,
    });
    expect((await h.db.meta.get("treeRevision"))?.value).toBe(1);
    expect(h.notifySpy).toHaveBeenCalled();
  });

  it("rejects opens from a disabled launcher or a hidden site", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);
    for (const settings of [
      { ...defaults, enabled: false },
      { ...defaults, hiddenOrigins: ["https://example.test"] },
    ]) {
      await h.ctx.writeLocalSettings(settings);
      await expect(
        h.panelHandler.handle({ type: "open-panel" }, contentSender()),
      ).rejects.toThrow("未授权");
    }
    expect(h.openWindowSpy).not.toHaveBeenCalled();
    expect(h.prewarmSpy).not.toHaveBeenCalled();
  });

  it("uses short-TTL search verification cache, invalidates on tab change, and constructs Mutations lazily", async () => {
    let clock = 10_000;
    const h = await createHarness({ now: () => clock });
    cleanups.push(h.cleanup);

    await h.panelHandler.handle({ type: "open-panel" }, contentSender(10));
    expect(h.prewarmSpy).toHaveBeenCalledTimes(1);
    expect(h.openWindowSpy).toHaveBeenCalledWith(
      10,
      true,
      "https://example.test/article",
      expect.anything(),
      1,
    );

    await h.ctx.fallbacks.bind(
      200,
      10,
      0,
      "https://example.test/article",
      {
        documentId: "page-doc",
        revision: 0,
      },
      true,
    );
    const { grant, autoRecommend } = (await h.panelHandler.handle(
      { type: "fallback-grant" },
      fallbackSender(200),
    )) as { grant: string; autoRecommend: boolean };
    expect(autoRecommend).toBe(true);
    const { sessionId } = (await h.panelHandler.handle(
      { type: "redeem", grant },
      fallbackSender(200),
    )) as { sessionId: string };

    h.validatePageSpy.mockClear();

    // Consecutive searches within 1500ms only call validatePage once, and never instantiate Mutations!
    await h.panelHandler.handle(
      { type: "search", sessionId, query: "AI" },
      fallbackSender(200),
    );
    clock += 500;
    await h.panelHandler.handle(
      { type: "search", sessionId, query: "工具" },
      fallbackSender(200),
    );
    expect(h.validatePageSpy).toHaveBeenCalledTimes(1);
    expect(h.createMutationsSpy).not.toHaveBeenCalled();

    // Read-only RPCs (children, folder, recent-folders) never instantiate Mutations either.
    await h.panelHandler.handle(
      { type: "children", sessionId, parentId: null, offset: 0 },
      fallbackSender(200),
    );
    await h.panelHandler.handle(
      { type: "folder", sessionId, folderId: "f1" },
      fallbackSender(200),
    );
    await h.panelHandler.handle(
      { type: "recent-folders", sessionId },
      fallbackSender(200),
    );
    expect(h.createMutationsSpy).not.toHaveBeenCalled();

    // Cache expires after TTL or clears immediately on clearVerifyCache(tabId)
    expect(h.validatePageSpy).toHaveBeenCalledTimes(4);
    clock += 1600;
    await h.panelHandler.handle(
      { type: "search", sessionId, query: "财务" },
      fallbackSender(200),
    );
    expect(h.validatePageSpy).toHaveBeenCalledTimes(5);

    h.panelHandler.clearVerifyCache(10);
    await h.panelHandler.handle(
      { type: "search", sessionId, query: "AI" },
      fallbackSender(200),
    );
    expect(h.validatePageSpy).toHaveBeenCalledTimes(6);

    // init uses O(1) findSimilarBookmarks instead of db.bookmarks scan, and recovers pending saves lazily.
    const initRes = (await h.panelHandler.handle(
      { type: "init", sessionId },
      fallbackSender(200),
    )) as { folderCount: number };
    expect(initRes.folderCount).toBe(3);
    expect(h.findSimilarSpy).toHaveBeenCalledWith(
      "https://example.test/article",
    );
    expect(h.createMutationsSpy).toHaveBeenCalledTimes(1);

    // Write RPC (create-folder) performs live uncached validation and instantiates Mutations.
    const callsBeforeWrite = h.validatePageSpy.mock.calls.length;
    await h.panelHandler.handle(
      {
        type: "create-folder",
        input: {
          operationId: "cf-1",
          sessionId,
          parentId: "bar",
          title: "新目录",
        },
      },
      fallbackSender(200),
    );
    expect(h.validatePageSpy.mock.calls.length).toBeGreaterThan(
      callsBeforeWrite,
    );
    expect(h.createMutationsSpy).toHaveBeenCalledTimes(2);
  });

  it("recovers stale source-tab bindings on explicit fallback-grant rebind while preserving security boundaries", async () => {
    let tabState: { url?: string; status?: string; title?: string } = {
      url: "https://example.test/old?utm=1",
      status: "complete",
      title: "Old",
    };
    let tabClosed = false;
    let captureResult: {
      url?: string;
      page?: {
        kind: "document";
        tabId: number;
        documentId: string;
        url: string;
        revision: number;
      };
    } = {
      url: "https://example.test/new",
      page: {
        kind: "document",
        tabId: 10,
        documentId: "doc-new",
        url: "https://example.test/new",
        revision: 0,
      },
    };

    const h = await createHarness();
    cleanups.push(h.cleanup);
    h.ctx.getTab = async () => {
      if (tabClosed) throw Error("No tab");
      return tabState;
    };
    h.ctx.rebindSourceTab = async () => captureResult;

    // Request schema accepts optional boolean rebind.
    expect(parseRequest({ type: "fallback-grant", rebind: true })).toEqual({
      type: "fallback-grant",
      rebind: true,
    });
    expect(parseRequest({ type: "fallback-grant" })).toEqual({
      type: "fallback-grant",
    });

    await h.ctx.fallbacks.bind(
      200,
      10,
      0,
      "https://example.test/old?utm=1",
      {
        documentId: "doc-old",
        revision: 0,
      },
      true,
    );
    const initialGrant = (await h.panelHandler.handle(
      { type: "fallback-grant" },
      fallbackSender(200),
    )) as { grant: string; rebound?: boolean; autoRecommend: boolean };
    expect(initialGrant.autoRecommend).toBe(true);
    expect(initialGrant.rebound).toBeUndefined();
    const { sessionId: oldSid } = (await h.panelHandler.handle(
      { type: "redeem", grant: initialGrant.grant },
      fallbackSender(200),
    )) as { sessionId: string };

    // Simulate source tab navigating / replaceState to a new URL.
    tabState = {
      url: "https://example.test/new",
      status: "loading",
      title: "New",
    };

    // Normal fallback-grant without rebind still fails strictly.
    await expect(
      h.panelHandler.handle({ type: "fallback-grant" }, fallbackSender(200)),
    ).rejects.toThrow("页面已改变");

    // Explicit rebind recovers the authorized source tab, invalidates old session, and marks rebound: true.
    h.prewarmSpy.mockClear();
    const recovered = (await h.panelHandler.handle(
      { type: "fallback-grant", rebind: true },
      fallbackSender(200),
    )) as { grant: string; rebound?: boolean; autoRecommend: boolean };
    expect(recovered.autoRecommend).toBe(true);
    expect(recovered.grant).toBeTruthy();
    expect(recovered.rebound).toBe(true);
    expect(h.prewarmSpy).toHaveBeenCalledWith(captureResult.page);
    expect(h.ctx.registry.hasPanelSession(200)).toBe(false);
    await expect(
      h.panelHandler.handle(
        { type: "init", sessionId: oldSid },
        fallbackSender(200),
      ),
    ).rejects.toThrow("会话失效");

    // Rebinding when page did NOT change omits rebound so panel keeps unsaved draft.
    const samePage = (await h.panelHandler.handle(
      { type: "fallback-grant", rebind: true },
      fallbackSender(200),
    )) as { grant: string; rebound?: boolean };
    expect(samePage.grant).toBeTruthy();
    expect(samePage.rebound).toBeUndefined();

    // Mid-transition loading with no capturable document rejects without erasing existing binding.
    captureResult = { url: "https://example.test/new" };
    tabState = { url: "https://example.test/new", status: "loading" };
    await expect(
      h.panelHandler.handle(
        { type: "fallback-grant", rebind: true },
        fallbackSender(200),
      ),
    ).rejects.toThrow("页面已改变");
    expect(await h.ctx.fallbacks.binding(200)).toMatchObject({
      sourceTabId: 10,
      document: { documentId: "doc-new", revision: 0 },
    });

    // Unbound popup window is still rejected even with rebind: true.
    await expect(
      h.panelHandler.handle(
        { type: "fallback-grant", rebind: true },
        fallbackSender(299),
      ),
    ).rejects.toThrow("工具栏");

    // Closed source tab is rejected cleanly.
    tabClosed = true;
    await expect(
      h.panelHandler.handle(
        { type: "fallback-grant", rebind: true },
        fallbackSender(200),
      ),
    ).rejects.toThrow("页面已关闭");
  });

  it("forwards cachedInputTokens > 0 in ai-test usage logging", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    await h.aiHandler(
      {
        type: "ai-save",
        config: {
          capability: "jev",
          provider: "OpenAI",
          protocol: "openai",
          endpoint: "https://api.openai.com/v1",
          model: "gpt-5.4-mini",
          secret: "sk-test",
          expectedRevision: 0,
        },
      },
      optionsSender(),
    );

    await h.aiHandler({ type: "ai-test", capability: "jev" }, optionsSender());
    await vi.waitFor(async () => {
      const summary = (await h.aiHandler(
        { type: "usage-summary-get", days: 7 },
        optionsSender(),
      )) as { totals: { cachedInputTokens?: number } };
      expect(summary.totals.cachedInputTokens).toBe(8);
    });
  });

  it("handles portrait-notify, backup-export-snapshot, and backup-apply-portraits with exact frozen contracts", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    // Reject unauthorized senders
    await expect(
      h.portraitsBackupHandler({ type: "portrait-notify" }, contentSender()),
    ).rejects.toThrow("未授权的页面");
    await expect(
      h.portraitsBackupHandler(
        { type: "backup-export-snapshot" },
        portraitsSender(),
      ),
    ).rejects.toThrow("请在扩展设置页操作");

    // portrait-notify allows /portraits.html and /options.html
    expect(
      await h.portraitsBackupHandler(
        { type: "portrait-notify", folderId: "f1" },
        portraitsSender(),
      ),
    ).toEqual({ ok: true });
    expect(
      await h.portraitsBackupHandler(
        { type: "portrait-notify" },
        optionsSender(),
      ),
    ).toEqual({ ok: true });
    expect(h.invalidateRecSpy).toHaveBeenCalled();
    expect(h.pumpSpy).toHaveBeenCalled();
    expect(h.notifySpy).toHaveBeenCalled();

    // Configure text model (modelRevision = 1) and seed a bookmark + ignored folder
    await h.aiHandler(
      {
        type: "ai-save",
        config: {
          capability: "text",
          provider: "OpenAI",
          protocol: "openai",
          endpoint: "https://api.openai.com/v1",
          model: "gpt-5.4-mini",
          secret: "sk-text",
          expectedRevision: 0,
        },
      },
      optionsSender(),
    );
    for (let i = 1; i <= 6; i++) {
      h.nodes.set(`bm-${i}`, {
        id: `bm-${i}`,
        parentId: "f1",
        title: `Tool ${i}`,
        url: `https://tool-${i}.dev/`,
        index: i - 1,
      });
    }
    h.ctx.mirror.invalidate();
    await h.ctx.mirror.refresh();
    await h.settingsHandler(
      {
        type: "learning-scope-set",
        ignoredFolderIds: ["f2"],
        expectedRevision: 0,
      },
      optionsSender(),
    );

    const folders = await h.ctx.folders();
    const f1 = folders.find((f) => f.id === "f1")!;
    const allBm1 = await h.db.bookmarks.toArray();
    const bm1 = allBm1.filter((b) => b.parentId === "f1");
    const bmMap1 = new Map([["f1", bm1]]);
    const validInput = await portraitInput(f1, folders, bm1, [], 1, ["f2"], {
      bookmarksByFolder: bmMap1,
    });

    // Apply portraits: 1 verified (f1), 1 ignored (f2 skipped), 1 missing path
    const applyRes = await h.portraitsBackupHandler(
      {
        type: "backup-apply-portraits",
        portraits: [
          {
            folderPath: "书签栏 / AI 工具",
            sourceHash: validInput.sourceHash,
            ...(validInput.neighborHash
              ? { neighborHash: validInput.neighborHash }
              : {}),
            updatedAt: 500,
            portrait: {
              purpose: "自动化与 AI 工具",
              includes: ["Playwright"],
              excludes: [],
              distinctions: [],
              needsMore: false,
            },
          },
          {
            folderPath: "书签栏 / 私人财务",
            sourceHash: "ignored-hash",
            updatedAt: 500,
            portrait: {
              purpose: "应被跳过",
              includes: [],
              excludes: [],
              distinctions: [],
              needsMore: false,
            },
          },
          {
            folderPath: "书签栏 / 不存在",
            sourceHash: "missing",
            updatedAt: 500,
            portrait: {
              purpose: "找不到目录",
              includes: [],
              excludes: [],
              distinctions: [],
              needsMore: false,
            },
          },
        ],
      },
      optionsSender(),
    );
    expect(applyRes).toEqual({
      activePortraits: 1,
      portraitsNeedingReview: 0,
      preservedPortraits: 0,
      unresolvedPaths: ["书签栏 / 不存在"],
    });

    // Verify structuralHash and baselineBookmarkIds were populated for soft-staleness!
    const storedF1 = await h.db.portraits.get("f1");
    expect(storedF1?.structuralHash).toBe(validInput.structuralHash);
    expect(storedF1?.baselineBookmarkIds).toEqual(validInput.bookmarkIds);
    expect(await h.db.portraits.get("f2")).toBeUndefined();

    // Add 1 bookmark to f1 (1/6 < 20%) -> should be soft-stale, NOT hard-invalidated!
    h.nodes.set("bm-7", {
      id: "bm-7",
      parentId: "f1",
      title: "Vitest",
      url: "https://vitest.dev/",
      index: 6,
    });
    h.ctx.mirror.invalidate();
    await h.ctx.mirror.refresh();
    const bmAfter1 = (await h.db.bookmarks.toArray()).filter(
      (b) => b.parentId === "f1",
    );
    const afterAddInput = await portraitInput(
      f1,
      folders,
      bmAfter1,
      [],
      1,
      ["f2"],
      { bookmarksByFolder: new Map([["f1", bmAfter1]]) },
    );
    expect(isPortraitSoftStale(storedF1!, afterAddInput, 1, "soft")).toBe(true);
    const resolved = await resolveCurrentPortraits(
      h.db,
      (await h.ctx.vault.config("text")) ?? undefined,
      [],
      ["f2"],
      "soft",
    );
    expect(resolved.softStale.has("f1")).toBe(true);
    expect(resolved.purposes.get("f1")).toBe("自动化与 AI 工具");

    // Re-applying a stale portrait does NOT overwrite a valid local portrait when hash matches,
    // and applying stale hash when local is not valid marks it imported-needs-review (modelRevision: 0).
    await h.db.portraits.delete("f1");
    const staleRes = await h.portraitsBackupHandler(
      {
        type: "backup-apply-portraits",
        portraits: [
          {
            folderPath: "书签栏 / AI 工具",
            sourceHash: "stale-hash",
            updatedAt: 100,
            portrait: {
              purpose: "过期说明",
              includes: [],
              excludes: [],
              distinctions: [],
              needsMore: false,
            },
          },
        ],
      },
      optionsSender(),
    );
    expect(staleRes).toEqual({
      activePortraits: 0,
      portraitsNeedingReview: 1,
      preservedPortraits: 0,
      unresolvedPaths: [],
    });
    const staleStored = await h.db.portraits.get("f1");
    expect(staleStored?.sourceHash).toBe("imported-needs-review");
    expect(staleStored?.modelRevision).toBe(0);

    // backup-export-snapshot returns exact { folders, portraits }
    const snapshot = (await h.portraitsBackupHandler(
      { type: "backup-export-snapshot" },
      optionsSender(),
    )) as { folders: unknown[]; portraits: unknown[] };
    expect(Object.keys(snapshot).sort()).toEqual(["folders", "portraits"]);
    expect(snapshot.folders.length).toBeGreaterThanOrEqual(2);
    expect(snapshot.portraits).toHaveLength(1);

    // Valid local portrait is preserved when stale or older backup portrait is applied
    await h.db.portraits.put({
      folderId: "f1",
      sourceHash: afterAddInput.sourceHash,
      structuralHash: afterAddInput.structuralHash,
      neighborHash: afterAddInput.neighborHash,
      baselineBookmarkIds: afterAddInput.bookmarkIds,
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: 2,
      pagesRead: 0,
      pagesAvailable: 0,
      portrait: {
        purpose: "本机最新说明",
        includes: ["Playwright", "Vitest"],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
      updatedAt: 9999,
      usage: { requests: 0, measured: 0, input: 0, output: 0 },
    });
    const preserveRes = await h.portraitsBackupHandler(
      {
        type: "backup-apply-portraits",
        portraits: [
          {
            folderPath: "书签栏 / AI 工具",
            sourceHash: afterAddInput.sourceHash,
            ...(afterAddInput.neighborHash
              ? { neighborHash: afterAddInput.neighborHash }
              : {}),
            updatedAt: 5000,
            portrait: {
              purpose: "较旧导入说明",
              includes: [],
              excludes: [],
              distinctions: [],
              needsMore: false,
            },
          },
        ],
      },
      optionsSender(),
    );
    expect(preserveRes).toEqual({
      activePortraits: 0,
      portraitsNeedingReview: 0,
      preservedPortraits: 1,
      unresolvedPaths: [],
    });
    expect((await h.db.portraits.get("f1"))?.portrait?.purpose).toBe(
      "本机最新说明",
    );

    // Empty portraits array fast-path
    expect(
      await h.portraitsBackupHandler(
        { type: "backup-apply-portraits", portraits: [] },
        optionsSender(),
      ),
    ).toEqual({
      activePortraits: 0,
      portraitsNeedingReview: 0,
      preservedPortraits: 0,
      unresolvedPaths: [],
    });
  });

  it("handles launcher-config, hide-origin, and position serialized updates", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    await expect(
      h.settingsHandler({ type: "launcher-config" }, optionsSender()),
    ).rejects.toThrow("未授权的页面");

    const cfg1 = await h.settingsHandler(
      { type: "launcher-config" },
      contentSender(10, "https://app.example/docs"),
    );
    expect(cfg1).toMatchObject({ enabled: true });

    const cfg2 = await h.settingsHandler(
      { type: "position", x: 0.25, y: 0.75 },
      contentSender(10, "https://app.example/docs"),
    );
    expect(cfg2).toMatchObject({ position: { x: 0.25, y: 0.75 } });

    const cfg3 = await h.settingsHandler(
      { type: "hide-origin" },
      contentSender(10, "https://app.example/docs"),
    );
    expect(cfg3).toMatchObject({ enabled: false });
  });

  it("wraps async rejections inside aiHandler try/catch (including ai-models-list) with AI 设置： prefix", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    vi.spyOn(h.ctx.providers, "listModels").mockRejectedValueOnce(
      new ServiceError("invalid-response"),
    );
    await expect(
      h.aiHandler(
        {
          type: "ai-models-list",
          capability: "text",
          provider: "OpenAI",
          protocol: "openai",
          endpoint: "https://api.openai.com/v1",
          secret: "sk-test",
        },
        optionsSender(),
      ),
    ).rejects.toThrow(/^AI 设置：/);

    vi.spyOn(h.ctx.vault, "list").mockRejectedValueOnce(
      new ServiceError("storage"),
    );
    await expect(
      h.aiHandler({ type: "ai-get" }, optionsSender()),
    ).rejects.toThrow(/^AI 设置：/);
  });

  it("preserves soft-valid local portraits on stale backup import under soft freshness, respects strict mode, and upgrades on verified backup", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    await h.aiHandler(
      {
        type: "ai-save",
        config: {
          capability: "text",
          provider: "OpenAI",
          protocol: "openai",
          endpoint: "https://api.openai.com/v1",
          model: "gpt-5.4-mini",
          secret: "sk-text",
          expectedRevision: 0,
        },
      },
      optionsSender(),
    );

    // Seed 10 bookmarks in f1 so adding 1 bookmark stays soft-stale (1/10 = 10% < 20% and < 5).
    for (let i = 1; i <= 10; i++) {
      h.nodes.set(`bm-${i}`, {
        id: `bm-${i}`,
        parentId: "f1",
        title: `AI Tool ${i}`,
        url: `https://aitool-${i}.example/`,
        index: i - 1,
      });
    }
    h.ctx.mirror.invalidate();
    await h.ctx.mirror.refresh();

    const folders = await h.ctx.folders();
    const f1 = folders.find((f) => f.id === "f1")!;
    const bm1Base = (await h.db.bookmarks.toArray()).filter(
      (b) => b.parentId === "f1",
    );
    const baseInput = await portraitInput(f1, folders, bm1Base, [], 1, [], {
      bookmarksByFolder: new Map([["f1", bm1Base]]),
    });
    await h.db.portraits.put({
      folderId: "f1",
      sourceHash: baseInput.sourceHash,
      structuralHash: baseInput.structuralHash,
      neighborHash: baseInput.neighborHash,
      baselineBookmarkIds: baseInput.bookmarkIds,
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: 10,
      pagesRead: 10,
      pagesAvailable: 10,
      portrait: {
        purpose: "本机仍在使用的软过期画像",
        includes: ["AI 工具"],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
      updatedAt: 5000,
      usage: { requests: 1, measured: 1, input: 100, output: 50 },
    });

    // Add 11th bookmark -> local portrait is now soft-stale, still active under default soft mode.
    h.nodes.set("bm-11", {
      id: "bm-11",
      parentId: "f1",
      title: "AI Tool 11",
      url: "https://aitool-11.example/",
      index: 10,
    });
    h.ctx.mirror.invalidate();
    await h.ctx.mirror.refresh();
    const bm1After = (await h.db.bookmarks.toArray()).filter(
      (b) => b.parentId === "f1",
    );
    const afterAddInput = await portraitInput(
      f1,
      folders,
      bm1After,
      [],
      1,
      [],
      { bookmarksByFolder: new Map([["f1", bm1After]]) },
    );
    expect(afterAddInput.sourceHash).not.toBe(baseInput.sourceHash);

    // 1. Default soft freshness: stale backup portrait MUST preserve active soft-stale local portrait.
    const softRes = await h.portraitsBackupHandler(
      {
        type: "backup-apply-portraits",
        portraits: [
          {
            folderPath: "书签栏 / AI 工具",
            sourceHash: "unrelated-old-backup-hash",
            updatedAt: 9999,
            portrait: {
              purpose: "旧备份待确认画像",
              includes: [],
              excludes: [],
              distinctions: [],
              needsMore: false,
            },
          },
        ],
      },
      optionsSender(),
    );
    expect(softRes).toEqual({
      activePortraits: 0,
      portraitsNeedingReview: 0,
      preservedPortraits: 1,
      unresolvedPaths: [],
    });
    const textCfg = (await h.ctx.vault.config("text")) ?? undefined;
    const resolvedAfterSoft = await resolveCurrentPortraits(
      h.db,
      textCfg,
      [],
      [],
      "soft",
    );
    expect(resolvedAfterSoft.purposes.get("f1")).toBe(
      "本机仍在使用的软过期画像",
    );
    expect(resolvedAfterSoft.softStale.has("f1")).toBe(true);

    // 2. Verified backup matching current 11-bookmark exact hash upgrades the soft-stale local portrait.
    const upgradeRes = await h.portraitsBackupHandler(
      {
        type: "backup-apply-portraits",
        portraits: [
          {
            folderPath: "书签栏 / AI 工具",
            sourceHash: afterAddInput.sourceHash,
            ...(afterAddInput.neighborHash
              ? { neighborHash: afterAddInput.neighborHash }
              : {}),
            updatedAt: 4000,
            portrait: {
              purpose: "精确匹配的备份画像",
              includes: ["AI 工具"],
              excludes: [],
              distinctions: [],
              needsMore: false,
            },
          },
        ],
      },
      optionsSender(),
    );
    expect(upgradeRes).toEqual({
      activePortraits: 1,
      portraitsNeedingReview: 0,
      preservedPortraits: 0,
      unresolvedPaths: [],
    });
    expect((await h.db.portraits.get("f1"))?.portrait?.purpose).toBe(
      "精确匹配的备份画像",
    );

    // 3. Under strict freshness, soft-stale local portrait is NOT active -> stale backup replaces it as needs-review.
    await h.db.portraits.put({
      folderId: "f1",
      sourceHash: baseInput.sourceHash,
      structuralHash: baseInput.structuralHash,
      baselineBookmarkIds: baseInput.bookmarkIds,
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: 10,
      pagesRead: 10,
      pagesAvailable: 10,
      portrait: {
        purpose: "严格模式下已过期画像",
        includes: [],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
      updatedAt: 5000,
      usage: { requests: 1, measured: 1, input: 100, output: 50 },
    });
    await h.settingsHandler(
      {
        type: "semantic-settings-set",
        enabled: false,
        portraitFreshness: "strict",
      },
      optionsSender(),
    );
    const strictRes = await h.portraitsBackupHandler(
      {
        type: "backup-apply-portraits",
        portraits: [
          {
            folderPath: "书签栏 / AI 工具",
            sourceHash: "unrelated-old-backup-hash",
            updatedAt: 100,
            portrait: {
              purpose: "旧备份待确认画像",
              includes: [],
              excludes: [],
              distinctions: [],
              needsMore: false,
            },
          },
        ],
      },
      optionsSender(),
    );
    expect(strictRes).toEqual({
      activePortraits: 0,
      portraitsNeedingReview: 1,
      preservedPortraits: 0,
      unresolvedPaths: [],
    });
    expect((await h.db.portraits.get("f1"))?.sourceHash).toBe(
      "imported-needs-review",
    );
  });

  it("preserves neighborHash through backup export/parse/RPC and rejects stale or neighborHash-less backups in strict mode", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);
    await h.aiHandler(
      {
        type: "ai-save",
        config: {
          capability: "text",
          provider: "OpenAI",
          protocol: "openai",
          endpoint: "https://api.openai.com/v1",
          model: "gpt-5.4-mini",
          secret: "sk-text",
          expectedRevision: 0,
        },
      },
      optionsSender(),
    );
    await h.settingsHandler(
      {
        type: "semantic-settings-set",
        enabled: false,
        portraitFreshness: "strict",
      },
      optionsSender(),
    );
    h.nodes.set("bm-f1", {
      id: "bm-f1",
      parentId: "f1",
      title: "Playwright Docs",
      url: "https://playwright.dev/docs",
      index: 0,
    });
    h.nodes.set("bm-f2", {
      id: "bm-f2",
      parentId: "f2",
      title: "Figma Design System",
      url: "https://figma.example/system",
      index: 0,
    });
    h.ctx.mirror.invalidate();
    await h.ctx.mirror.refresh();

    const folders = await h.ctx.folders();
    const f1 = folders.find((f) => f.id === "f1")!;
    const f2 = folders.find((f) => f.id === "f2")!;
    const allBm = await h.db.bookmarks.toArray();
    const byFolder = new Map<string, Bookmark[]>();
    for (const b of allBm) {
      const list = byFolder.get(b.parentId);
      if (list) list.push(b);
      else byFolder.set(b.parentId, [b]);
    }
    const input1 = await portraitInput(
      f1,
      folders,
      byFolder.get("f1") ?? [],
      [],
      1,
      [],
      { bookmarksByFolder: byFolder },
    );
    const input2 = await portraitInput(
      f2,
      folders,
      byFolder.get("f2") ?? [],
      [],
      1,
      [],
      { bookmarksByFolder: byFolder },
    );
    expect(input1.neighborHash).toBeTruthy();
    expect(input2.neighborHash).toBeTruthy();

    await h.db.portraits.bulkPut([
      {
        folderId: "f1",
        sourceHash: input1.sourceHash,
        structuralHash: input1.structuralHash,
        neighborHash: input1.neighborHash,
        baselineBookmarkIds: input1.bookmarkIds,
        modelRevision: 1,
        status: "ready",
        step: 1,
        titleCount: 1,
        pagesRead: 1,
        pagesAvailable: 1,
        portrait: {
          purpose: "AI 自动化工具",
          includes: ["Playwright"],
          excludes: [],
          distinctions: ["不含设计系统"],
          needsMore: false,
        },
        updatedAt: 2000,
        usage: { requests: 1, measured: 1, input: 100, output: 40 },
      },
      {
        folderId: "f2",
        sourceHash: input2.sourceHash,
        structuralHash: input2.structuralHash,
        neighborHash: input2.neighborHash,
        baselineBookmarkIds: input2.bookmarkIds,
        modelRevision: 1,
        status: "ready",
        step: 1,
        titleCount: 1,
        pagesRead: 1,
        pagesAvailable: 1,
        portrait: {
          purpose: "设计资源",
          includes: ["Figma"],
          excludes: [],
          distinctions: [],
          needsMore: false,
        },
        updatedAt: 2000,
        usage: { requests: 1, measured: 1, input: 100, output: 40 },
      },
    ]);
    await h.db.meta.put({ key: "portraitRevision", value: 1 });
    const textCfg = (await h.ctx.vault.config("text"))!;

    // 1. Export valid portraits -> clear -> round-trip parse + RPC validation -> import: both stay active in strict mode.
    const snapValid = (await h.portraitsBackupHandler(
      { type: "backup-export-snapshot" },
      optionsSender(),
    )) as { folders: typeof folders; portraits: PortraitRecord[] };
    const exportedValid = buildBackupPayload({
      theme: "light",
      language: "zh-CN",
      entry: { hiddenOrigins: [], pinnedFolderIds: [] },
      recommendation: {
        strategy: "fast",
        excludedOrigins: [],
        ignoredFolderIds: [],
        portraitFreshness: "strict",
      },
      configs: await h.ctx.vault.list(),
      folders: snapValid.folders,
      portraits: snapValid.portraits,
    });
    const reparsedValid = parseBackupPayload(JSON.stringify(exportedValid));
    expect(reparsedValid.portraits).toHaveLength(2);
    expect(reparsedValid.portraits.every((p) => Boolean(p.neighborHash))).toBe(
      true,
    );
    const rpcValid = parseRequest({
      type: "backup-apply-portraits",
      portraits: reparsedValid.portraits,
    });
    expect(rpcValid).not.toBeNull();

    await h.db.portraits.clear();
    await h.db.meta.put({ key: "portraitRevision", value: 2 });
    const applyValid = await h.portraitsBackupHandler(
      rpcValid as Parameters<typeof h.portraitsBackupHandler>[0],
      optionsSender(),
    );
    expect(applyValid).toEqual({
      activePortraits: 2,
      portraitsNeedingReview: 0,
      preservedPortraits: 0,
      unresolvedPaths: [],
    });
    const strictValid = await resolveCurrentPortraits(
      h.db,
      textCfg,
      [],
      [],
      "strict",
    );
    expect(strictValid.value.has("f1")).toBe(true);
    expect(strictValid.value.has("f2")).toBe(true);

    // 2. Mutate f2's bookmark so f1's portrait becomes stale in strict mode (only neighbor evidence changed).
    h.nodes.set("bm-f2", {
      id: "bm-f2",
      parentId: "f2",
      title: "年度税务申报指南",
      url: "https://tax.example/filing",
      index: 0,
    });
    h.ctx.mirror.invalidate();
    await h.ctx.mirror.refresh();
    const strictBeforeExport = await resolveCurrentPortraits(
      h.db,
      textCfg,
      [],
      [],
      "strict",
    );
    expect(strictBeforeExport.value.has("f1")).toBe(false);
    expect(strictBeforeExport.value.has("f2")).toBe(false);

    // Export those stale portraits -> clear -> re-import: NEITHER may be re-accepted as active!
    const snapStale = (await h.portraitsBackupHandler(
      { type: "backup-export-snapshot" },
      optionsSender(),
    )) as { folders: typeof folders; portraits: PortraitRecord[] };
    const exportedStale = buildBackupPayload({
      theme: "light",
      language: "zh-CN",
      entry: { hiddenOrigins: [], pinnedFolderIds: [] },
      recommendation: {
        strategy: "fast",
        excludedOrigins: [],
        ignoredFolderIds: [],
        portraitFreshness: "strict",
      },
      configs: await h.ctx.vault.list(),
      folders: snapStale.folders,
      portraits: snapStale.portraits,
    });
    const reparsedStale = parseBackupPayload(JSON.stringify(exportedStale));
    await h.db.portraits.clear();
    await h.db.meta.put({ key: "portraitRevision", value: 3 });
    const applyStale = await h.portraitsBackupHandler(
      {
        type: "backup-apply-portraits",
        portraits: reparsedStale.portraits,
      },
      optionsSender(),
    );
    expect(applyStale).toEqual({
      activePortraits: 0,
      portraitsNeedingReview: 2,
      preservedPortraits: 0,
      unresolvedPaths: [],
    });
    const strictAfterStaleImport = await resolveCurrentPortraits(
      h.db,
      textCfg,
      [],
      [],
      "strict",
    );
    expect(strictAfterStaleImport.value.size).toBe(0);

    // 3. Legacy backup omitting neighborHash on a folder with neighbors is NOT accepted as active.
    await h.db.portraits.clear();
    await h.db.meta.put({ key: "portraitRevision", value: 4 });
    const applyLegacy = await h.portraitsBackupHandler(
      {
        type: "backup-apply-portraits",
        portraits: [
          {
            folderPath: "书签栏 / AI 工具",
            sourceHash: input1.sourceHash,
            updatedAt: 3000,
            portrait: {
              purpose: "无 neighborHash 的旧备份说明",
              includes: ["Playwright"],
              excludes: [],
              distinctions: [],
              needsMore: false,
            },
          },
        ],
      },
      optionsSender(),
    );
    expect(applyLegacy).toEqual({
      activePortraits: 0,
      portraitsNeedingReview: 1,
      preservedPortraits: 0,
      unresolvedPaths: [],
    });
    const strictAfterLegacy = await resolveCurrentPortraits(
      h.db,
      textCfg,
      [],
      [],
      "strict",
    );
    expect(strictAfterLegacy.value.size).toBe(0);
  });
});
