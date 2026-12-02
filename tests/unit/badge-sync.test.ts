import { describe, expect, it, vi } from "vitest";
import { BadgeSync } from "../../src/background/badge-sync";
import type { Bookmark } from "../../src/contracts/domain";

function createActionMock() {
  const texts: Array<{ tabId?: number; text: string }> = [];
  const colors: Array<{
    tabId?: number;
    color: string | [number, number, number, number];
  }> = [];
  const action = {
    setBadgeText: vi.fn(async (details: chrome.action.BadgeTextDetails) => {
      texts.push({ tabId: details.tabId, text: details.text ?? "" });
    }),
    setBadgeBackgroundColor: vi.fn(
      async (details: chrome.action.BadgeColorDetails) => {
        colors.push({ tabId: details.tabId, color: details.color });
      },
    ),
    setBadgeTextColor: vi.fn(async () => {}),
  };
  return { action, texts, colors };
}

function makeBookmark(id: string, url: string, title = "BM"): Bookmark {
  return { id, parentId: "folder-1", title, url, index: 0 };
}

describe("BadgeSync", () => {
  it("lazily builds the map once per treeRevision, coalesces concurrent builds, and rebuilds only when revision advances", async () => {
    let revision = 1;
    let bookmarks: Bookmark[] = [
      makeBookmark("1", "https://example.test/docs?utm_source=x"),
    ];
    let resolveBookmarks!: (rows: Bookmark[]) => void;
    const readBookmarks = vi.fn(
      () =>
        new Promise<Bookmark[]>((resolve) => {
          resolveBookmarks = resolve;
        }),
    );
    const { action, texts } = createActionMock();
    const sync = new BadgeSync({
      readTreeRevision: async () => revision,
      readBookmarks,
      action,
    });

    // Two concurrent sync calls before index is built should coalesce readBookmarks into 1 call.
    const p1 = sync.syncTab(10, "https://example.test/docs");
    const p2 = sync.syncTab(11, "https://example.test/docs?utm_source=x");
    await vi.waitFor(() => expect(readBookmarks).toHaveBeenCalledTimes(1));
    resolveBookmarks(bookmarks);
    await Promise.all([p1, p2]);

    expect(texts).toEqual([
      { tabId: 10, text: "~" },
      { tabId: 11, text: "✓" },
    ]);

    // Subsequent syncs at same revision reuse the cached map without calling readBookmarks again.
    await sync.syncTab(12, "https://example.test/other");
    expect(readBookmarks).toHaveBeenCalledTimes(1);

    // Advancing treeRevision triggers a single rebuild.
    revision = 2;
    bookmarks = [makeBookmark("1", "https://example.test/docs")];
    const readBookmarks2 = vi.fn(async () => bookmarks);
    // Replace via another sync instance? Instead re-verify using a mutable mock:
    readBookmarks.mockImplementation(async () => bookmarks);
    await sync.syncTab(10, "https://example.test/docs");
    expect(readBookmarks).toHaveBeenCalledTimes(2);
    expect(texts.at(-1)).toEqual({ tabId: 10, text: "✓" });
    void readBookmarks2;
  });

  it("partitions exact, canonical-similar, unbookmarked, and non-HTTP(S) URLs and exposes findSimilar", async () => {
    const { action, texts, colors } = createActionMock();
    const sync = new BadgeSync({
      readTreeRevision: async () => 1,
      readBookmarks: async () => [
        makeBookmark("b1", "https://docs.test/guide?utm_medium=nav"),
        makeBookmark("b2", "https://docs.test/guide#intro"),
        makeBookmark("b3", "chrome://bookmarks/"),
      ],
      action,
    });

    await sync.syncTab(1, "https://docs.test/guide?utm_medium=nav");
    await sync.syncTab(2, "https://docs.test/guide/");
    await sync.syncTab(3, "https://unbookmarked.test/");
    await sync.syncTab(4, "chrome://settings/");

    expect(texts).toEqual([
      { tabId: 1, text: "✓" },
      { tabId: 2, text: "~" },
      { tabId: 3, text: "" },
      { tabId: 4, text: "" },
    ]);
    expect(colors).toEqual([
      { tabId: 1, color: "#059669" },
      { tabId: 2, color: "#d97706" },
    ]);

    const similar = await sync.findSimilar("https://docs.test/guide");
    expect(similar.map((b) => b.id)).toEqual(["b1", "b2"]);
    expect(await sync.findSimilar("chrome://bookmarks/")).toEqual([]);
  });

  it("deduplicates tabs.onUpdated across info.url and status=complete and handles SPA pushState transitions", async () => {
    const readBookmarks = vi.fn(async () => [
      makeBookmark("b1", "https://spa.test/saved"),
    ]);
    const { action, texts } = createActionMock();
    const sync = new BadgeSync({
      readTreeRevision: async () => 1,
      readBookmarks,
      action,
    });

    // info.url followed by status === "complete" with same URL should only update badge once.
    sync.onTabUpdated(5, { status: "loading", url: "https://spa.test/saved" });
    sync.onTabUpdated(
      5,
      { status: "complete" },
      { url: "https://spa.test/saved" },
    );
    await vi.waitFor(() => expect(texts).toHaveLength(1));
    // Give microtasks a chance to flush; no duplicate update should occur.
    await new Promise((r) => setTimeout(r, 10));
    expect(texts).toEqual([{ tabId: 5, text: "✓" }]);
    expect(readBookmarks).toHaveBeenCalledTimes(1);

    // Repeat status=complete after completion is also deduplicated.
    sync.onTabUpdated(
      5,
      { status: "complete" },
      { url: "https://spa.test/saved" },
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(texts).toHaveLength(1);

    // SPA pushState to an unbookmarked route clears the badge.
    sync.onTabUpdated(5, { url: "https://spa.test/other" });
    await vi.waitFor(() => expect(texts).toHaveLength(2));
    expect(texts[1]).toEqual({ tabId: 5, text: "" });
  });

  it("cancels stale in-flight updates when tab is closed or navigated mid-flight", async () => {
    let resolveRead!: (rows: Bookmark[]) => void;
    const readBookmarks = vi.fn(
      () =>
        new Promise<Bookmark[]>((resolve) => {
          resolveRead = resolve;
        }),
    );
    const { action, texts } = createActionMock();
    const sync = new BadgeSync({
      readTreeRevision: async () => 1,
      readBookmarks,
      action,
    });

    const pClose = sync.syncTab(7, "https://saved.test/");
    const pNav = sync.syncTab(8, "https://saved.test/");
    await vi.waitFor(() => expect(readBookmarks).toHaveBeenCalledTimes(1));

    // Close tab 7 and navigate tab 8 before readBookmarks resolves.
    sync.onTabRemoved(7);
    const pNavNew = sync.syncTab(8, "https://other.test/");

    resolveRead([makeBookmark("b1", "https://saved.test/")]);
    await Promise.all([pClose, pNav, pNavNew]);

    // Tab 7 must never receive a badge write; tab 8 must only receive the new URL's "" badge.
    expect(texts).toEqual([{ tabId: 8, text: "" }]);
  });

  it("falls back to findExactFallback when DB bookmark reading fails", async () => {
    const { action, texts } = createActionMock();
    const sync = new BadgeSync({
      readTreeRevision: async () => {
        throw Error("IDB unavailable");
      },
      readBookmarks: async () => [],
      findExactFallback: async (url) =>
        url === "https://fallback.test/"
          ? [makeBookmark("fb", "https://fallback.test/")]
          : [],
      action,
    });

    await sync.syncTab(1, "https://fallback.test/");
    expect(texts).toEqual([{ tabId: 1, text: "✓" }]);
  });

  it("clears badge when mid-flight applyBadge is cancelled by navigation to an unbookmarked URL", async () => {
    const texts: Array<{ tabId?: number; text: string }> = [];
    let releaseSavedBadge!: () => void;
    let savedBadgeInflight!: () => void;
    const savedBadgeStarted = new Promise<void>((resolve) => {
      savedBadgeInflight = resolve;
    });

    const action = {
      setBadgeText: vi.fn(async (details: chrome.action.BadgeTextDetails) => {
        texts.push({ tabId: details.tabId, text: details.text ?? "" });
        if (details.text === "✓") {
          savedBadgeInflight();
          await new Promise<void>((resolve) => {
            releaseSavedBadge = resolve;
          });
        }
      }),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
    };

    const sync = new BadgeSync({
      readTreeRevision: async () => 1,
      readBookmarks: async () => [makeBookmark("b1", "https://saved.test/")],
      action,
    });

    // Step 1: initial unbookmarked page sets lastSynced.kind = "none".
    await sync.syncTab(1, "https://page0.test/");
    expect(texts.at(-1)).toEqual({ tabId: 1, text: "" });

    // Step 2: navigate to saved.test; hold setBadgeText("✓") in-flight.
    const pSaved = sync.syncTab(1, "https://saved.test/");
    await savedBadgeStarted;

    // Step 3: navigate to unbookmarked page2 while "✓" IPC is still pending.
    const pPage2 = sync.syncTab(1, "https://page2.test/");
    await pPage2;

    releaseSavedBadge();
    await pSaved;

    // Final badge text written to tab 1 must be "" (not stuck at "✓").
    expect(texts.at(-1)).toEqual({ tabId: 1, text: "" });
  });

  it("does not resurrect a tab closed via onTabRemoved while refreshTracked queryTabs is pending", async () => {
    let resolveQuery!: (
      tabs: Array<Pick<chrome.tabs.Tab, "id" | "url">>,
    ) => void;
    const queryTabs = vi.fn(
      () =>
        new Promise<Array<Pick<chrome.tabs.Tab, "id" | "url">>>((resolve) => {
          resolveQuery = resolve;
        }),
    );
    const { action, texts } = createActionMock();
    const sync = new BadgeSync({
      readTreeRevision: async () => 1,
      readBookmarks: async () => [makeBookmark("b1", "https://saved.test/")],
      queryTabs,
      action,
    });

    // Seed tab 1 in knownTabUrls first, then clear recorded writes before refreshTracked.
    await sync.syncTab(1, "https://saved.test/");
    texts.length = 0;

    const pRefresh = sync.refreshTracked();
    await vi.waitFor(() => expect(queryTabs).toHaveBeenCalledTimes(1));

    // Close tab 1 while queryTabs() is awaiting.
    sync.onTabRemoved(1);

    // queryTabs() resolves with stale snapshot still containing tab 1.
    resolveQuery([
      { id: 1, url: "https://saved.test/" },
      { id: 2, url: "https://other.test/" },
    ]);
    await pRefresh;

    // Closed tab 1 must not receive any badge write; only live tab 2 is synced.
    expect(texts).toEqual([{ tabId: 2, text: "" }]);
  });

  it("does not overwrite a newer onTabUpdated URL with a stale queryTabs snapshot in refreshTracked", async () => {
    let resolveQuery!: (
      tabs: Array<Pick<chrome.tabs.Tab, "id" | "url">>,
    ) => void;
    const queryTabs = vi.fn(
      () =>
        new Promise<Array<Pick<chrome.tabs.Tab, "id" | "url">>>((resolve) => {
          resolveQuery = resolve;
        }),
    );
    const { action, texts } = createActionMock();
    const sync = new BadgeSync({
      readTreeRevision: async () => 1,
      readBookmarks: async () => [makeBookmark("b1", "https://saved.test/")],
      queryTabs,
      action,
    });

    // Seed tab 1 with a bookmarked URL ("✓").
    await sync.syncTab(1, "https://saved.test/");
    expect(texts).toEqual([{ tabId: 1, text: "✓" }]);
    texts.length = 0;

    // Start refreshTracked() and pause while queryTabs() is awaiting.
    const pRefresh = sync.refreshTracked();
    await vi.waitFor(() => expect(queryTabs).toHaveBeenCalledTimes(1));

    // Navigate tab 1 to an unbookmarked URL before queryTabs() resolves.
    sync.onTabUpdated(1, { url: "https://unbookmarked.test/" });
    await vi.waitFor(() => expect(texts).toEqual([{ tabId: 1, text: "" }]));

    // Resolve queryTabs() with the stale pre-navigation snapshot.
    resolveQuery([{ id: 1, url: "https://saved.test/" }]);
    await pRefresh;

    // Badge must remain "" (never reverted to "✓") and knownTabUrls must retain the new URL.
    expect(texts).toEqual([{ tabId: 1, text: "" }]);
    await sync.syncTab(1, undefined, { force: true });
    expect(texts.at(-1)).toEqual({ tabId: 1, text: "" });
  });

  it("restores badge after same-URL reload and clears stale knownTabUrls when navigating to unpermitted tabs", async () => {
    const { action, texts } = createActionMock();
    let queriedTabs: Array<Pick<chrome.tabs.Tab, "id" | "url">> = [
      { id: 1, url: "https://saved.test/" },
    ];
    const sync = new BadgeSync({
      readTreeRevision: async () => 1,
      readBookmarks: async () => [makeBookmark("b1", "https://saved.test/")],
      queryTabs: async () => queriedTabs,
      action,
    });

    await sync.syncTab(1, "https://saved.test/");
    expect(texts).toEqual([{ tabId: 1, text: "✓" }]);

    // F5 reload clears Chrome's per-tab badge on loading; status=complete must re-apply "✓".
    sync.onTabUpdated(1, { status: "loading" }, { url: "https://saved.test/" });
    sync.onTabUpdated(
      1,
      { status: "complete" },
      { url: "https://saved.test/" },
    );
    await vi.waitFor(() => expect(texts).toHaveLength(2));
    expect(texts[1]).toEqual({ tabId: 1, text: "✓" });

    // Navigating tab 1 to an unpermitted URL (tab.url omitted) drops knownTabUrls
    // so a subsequent refreshTracked() never paints stale "✓" onto the unrelated page.
    texts.length = 0;
    sync.onTabUpdated(1, { status: "loading" }, {});
    queriedTabs = [{ id: 1 }];
    await sync.refreshTracked();
    expect(texts).toEqual([]);
  });

  it("does not cache stale bookmarks when invalidate() fires while ensureIndex is mid-read", async () => {
    let resolveFirst!: (rows: Bookmark[]) => void;
    let call = 0;
    const readBookmarks = vi.fn(() => {
      call++;
      if (call === 1) {
        return new Promise<Bookmark[]>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve([makeBookmark("b1", "https://new.test/")]);
    });
    const { action, texts } = createActionMock();
    const sync = new BadgeSync({
      readTreeRevision: async () => 1,
      readBookmarks,
      action,
    });

    const p1 = sync.syncTab(1, "https://new.test/");
    await vi.waitFor(() => expect(readBookmarks).toHaveBeenCalledTimes(1));
    sync.invalidate();
    resolveFirst([]);
    await p1;

    await sync.syncTab(1, "https://new.test/", { force: true });
    expect(readBookmarks).toHaveBeenCalledTimes(2);
    expect(texts.at(-1)).toEqual({ tabId: 1, text: "✓" });
  });
});
