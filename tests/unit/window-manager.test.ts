import { describe, expect, it, vi } from "vitest";
import { Fallbacks } from "../../src/application/fallbacks";
import { createSessionRegistry } from "../../src/application/sessions";
import {
  POPUP_HEIGHT,
  POPUP_WIDTH,
  WindowManager,
  computeTopRightBounds,
} from "../../src/background/window-manager";

function createFallbacks() {
  let state: unknown;
  const store = {
    read: async () => structuredClone(state),
    write: async (value: unknown) => {
      state = structuredClone(value);
    },
  };
  return { store, fallbacks: new Fallbacks(store) };
}

describe("computeTopRightBounds", () => {
  it("positions popup near top-right of primary 1920x1080 window", () => {
    expect(
      computeTopRightBounds({ left: 0, top: 0, width: 1920, height: 1080 }),
    ).toEqual({
      left: 1920 - POPUP_WIDTH - 16,
      top: 56,
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
    });
  });

  it("clamps bottom edge on short laptop screens", () => {
    const bounds = computeTopRightBounds({
      left: -8,
      top: -8,
      width: 1382,
      height: 744,
    });
    expect(bounds.top).toBe(-8 + 744 - POPUP_HEIGHT);
    expect(bounds.top! + bounds.height).toBe(-8 + 744);
  });

  it("preserves negative left-monitor and positive right-monitor coordinates", () => {
    const leftMonitor = computeTopRightBounds({
      left: -1920,
      top: 0,
      width: 1920,
      height: 1080,
    });
    expect(leftMonitor.left).toBe(-476);
    expect(leftMonitor.top).toBe(56);

    const rightMonitor = computeTopRightBounds({
      left: 1920,
      top: 0,
      width: 1920,
      height: 1080,
    });
    expect(rightMonitor.left).toBe(1920 + 1920 - POPUP_WIDTH - 16);
    expect(rightMonitor.top).toBe(56);
  });

  it("handles narrow windows and optional display workAreas clamping", () => {
    expect(
      computeTopRightBounds({ left: 100, top: 40, width: 360, height: 800 }),
    ).toEqual({
      left: 100,
      top: 96,
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
    });

    expect(
      computeTopRightBounds(
        { left: 100, top: 40, width: 360, height: 800 },
        {
          workAreas: [{ left: 0, top: 0, width: 1920, height: 1080 }],
        },
      ),
    ).toEqual({
      left: 0,
      top: 96,
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
    });
  });

  it("falls back to unpositioned dimensions when anchor bounds are missing", () => {
    expect(computeTopRightBounds(undefined)).toEqual({
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
    });
    expect(computeTopRightBounds({ left: 0, width: 0, height: 800 })).toEqual({
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
    });
  });
});

function makeTab(id: number, windowId: number, url: string): chrome.tabs.Tab {
  return {
    id,
    windowId,
    url,
    index: 0,
    pinned: false,
    highlighted: true,
    active: true,
    incognito: false,
    selected: true,
    discarded: false,
    autoDiscardable: true,
    frozen: false,
    lastAccessed: 0,
    groupId: -1,
  };
}

describe("WindowManager", () => {
  const FALLBACK_URL = "chrome-extension://ext/fallback.html";

  function createEnv() {
    const { store, fallbacks } = createFallbacks();
    let nextWindowId = 100;
    let nextTabId = 200;
    const windows = new Map<number, chrome.windows.Window>();
    const normalWin: chrome.windows.Window = {
      id: 1,
      type: "normal",
      focused: true,
      alwaysOnTop: false,
      incognito: false,
      left: 0,
      top: 0,
      width: 1440,
      height: 900,
      state: "normal",
    };
    windows.set(1, normalWin);

    const createSpy = vi.fn(async (opts?: chrome.windows.CreateData) => {
      const id = nextWindowId++;
      const tabId = nextTabId++;
      const win: chrome.windows.Window = {
        id,
        type: "popup",
        focused: true,
        alwaysOnTop: false,
        incognito: false,
        left: opts?.left,
        top: opts?.top,
        width: opts?.width,
        height: opts?.height,
        state: "normal",
        tabs: [
          makeTab(
            tabId,
            id,
            typeof opts?.url === "string" ? opts.url : FALLBACK_URL,
          ),
        ],
      };
      windows.set(id, win);
      return win;
    });
    const updateSpy = vi.fn(
      async (id: number, info: chrome.windows.UpdateInfo) => {
        const win = windows.get(id);
        if (!win) throw Error("missing window");
        Object.assign(win, info);
        return win;
      },
    );
    const reloadSpy = vi.fn(async () => {});
    const tabUpdateSpy = vi.fn(
      async (tabId: number, _props: chrome.tabs.UpdateProperties) => {
        for (const win of windows.values()) {
          const tab = win.tabs?.find((t) => t.id === tabId);
          if (tab) {
            tab.url = FALLBACK_URL;
            return tab;
          }
        }
        return undefined;
      },
    );

    const windowsApi = {
      get: vi.fn(async (id: number) => {
        const win = windows.get(id);
        if (!win) throw Error("missing");
        return win;
      }),
      getCurrent: vi.fn(async () => normalWin),
      getAll: vi.fn(async () =>
        [...windows.values()].filter((w) => w.type === "popup"),
      ),
      getLastFocused: vi.fn(async () => normalWin),
      create: createSpy,
      update: updateSpy,
    };
    const tabsApi = { reload: reloadSpy, update: tabUpdateSpy };
    const onBeforeRebind = vi.fn();

    const makeManager = () =>
      new WindowManager({
        fallbacks,
        windows: windowsApi,
        tabs: tabsApi,
        getFallbackUrl: () => FALLBACK_URL,
        hasPanelSession: () => true,
        onBeforeRebind,
      });

    return {
      store,
      fallbacks,
      windows,
      normalWin,
      windowsApi,
      tabsApi,
      createSpy,
      updateSpy,
      reloadSpy,
      tabUpdateSpy,
      onBeforeRebind,
      makeManager,
    };
  }

  it("opens once with top-right bounds, focuses without reload on same page, and rebinds+reloads on different tab", async () => {
    const env = createEnv();
    const manager = env.makeManager();

    await manager.openForTab({
      sourceTabId: 10,
      sourceWindowId: 1,
      url: "https://a.test/",
      page: { documentId: "doc-a", revision: 1 },
    });

    expect(env.createSpy).toHaveBeenCalledTimes(1);
    expect(env.createSpy.mock.calls[0]![0]).toMatchObject({
      url: FALLBACK_URL,
      type: "popup",
      left: 1440 - POPUP_WIDTH - 16,
      top: 56,
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
    });
    expect(manager.isManagedTab(200)).toBe(true);
    expect(await env.fallbacks.has(200)).toBe(true);

    // Same tab + same documentId + same revision while minimized -> restores & focuses without reload.
    env.windows.get(100)!.state = "minimized";
    await manager.openForTab({
      sourceTabId: 10,
      sourceWindowId: 1,
      url: "https://a.test/",
      page: { documentId: "doc-a", revision: 1 },
    });
    expect(env.createSpy).toHaveBeenCalledTimes(1);
    expect(env.reloadSpy).not.toHaveBeenCalled();
    expect(env.onBeforeRebind).not.toHaveBeenCalled();
    expect(env.updateSpy).toHaveBeenCalledWith(100, {
      focused: true,
      state: "normal",
    });

    // Different tab -> calls onBeforeRebind, rebinds Fallbacks, reloads popup tab, focuses window.
    await manager.openForTab({
      sourceTabId: 11,
      sourceWindowId: 1,
      url: "https://b.test/",
      page: { documentId: "doc-b", revision: 0 },
    });
    expect(env.createSpy).toHaveBeenCalledTimes(1);
    expect(env.onBeforeRebind).toHaveBeenCalledWith(200, 10);
    expect(env.reloadSpy).toHaveBeenCalledWith(200);
    expect(await env.fallbacks.binding(200)).toEqual({
      sourceTabId: 11,
      revision: 0,
      url: "https://b.test/",
      document: { documentId: "doc-b", revision: 0 },
    });
  });

  it("rebinds a reused panel when its opening moves between browser and web UI", async () => {
    const env = createEnv();
    const manager = env.makeManager();
    const input = { sourceTabId: 10, url: "https://a.test/" };
    await manager.openForTab({ ...input, openedFromBrowser: true });
    expect((await env.fallbacks.binding(200))?.openedFromBrowser).toBe(true);
    await manager.openForTab(input);
    expect(
      (await env.fallbacks.binding(200))?.openedFromBrowser,
    ).toBeUndefined();
    await manager.openForTab({ ...input, openedFromBrowser: true });
    expect((await env.fallbacks.binding(200))?.openedFromBrowser).toBe(true);
    expect(env.createSpy).toHaveBeenCalledTimes(1);
    expect(env.reloadSpy).toHaveBeenCalledTimes(2);
  });

  it("serializes concurrent openForTab calls to prevent double windows", async () => {
    const env = createEnv();
    const manager = env.makeManager();

    await Promise.all([
      manager.openForTab({
        sourceTabId: 10,
        url: "https://a.test/",
        page: { documentId: "d1", revision: 0 },
      }),
      manager.openForTab({
        sourceTabId: 10,
        url: "https://a.test/",
        page: { documentId: "d1", revision: 0 },
      }),
    ]);

    expect(env.createSpy).toHaveBeenCalledTimes(1);
    expect(env.updateSpy).toHaveBeenCalledWith(100, { focused: true });
  });

  it("recovers existing bound popup across worker restarts and ignores unbound fallback.html popups", async () => {
    const env = createEnv();
    // Pre-existing unbound fallback.html popup (e.g. opened directly by URL).
    env.windows.set(99, {
      id: 99,
      type: "popup",
      focused: false,
      alwaysOnTop: false,
      incognito: false,
      state: "normal",
      tabs: [makeTab(999, 99, FALLBACK_URL)],
    });

    const firstManager = env.makeManager();
    await firstManager.openForTab({
      sourceTabId: 10,
      url: "https://a.test/",
    });
    // Should NOT reuse unbound popup 99; creates popup 100.
    expect(env.createSpy).toHaveBeenCalledTimes(1);

    // Simulate worker restart with a fresh Fallbacks + WindowManager reading same session store.
    const restartedFallbacks = new Fallbacks(env.store);
    const restartedManager = new WindowManager({
      fallbacks: restartedFallbacks,
      windows: env.windowsApi,
      tabs: env.tabsApi,
      getFallbackUrl: () => FALLBACK_URL,
      hasPanelSession: () => false,
      onBeforeRebind: env.onBeforeRebind,
    });

    await restartedManager.openForTab({
      sourceTabId: 10,
      url: "https://a.test/",
    });
    expect(env.createSpy).toHaveBeenCalledTimes(1);
    expect(env.reloadSpy).toHaveBeenCalledWith(200);
    expect(restartedManager.isManagedTab(200)).toBe(true);
    expect(env.updateSpy).toHaveBeenCalledWith(100, { focused: true });
  });

  it("falls back to unpositioned window creation if positioned create throws", async () => {
    const env = createEnv();
    const impl = env.createSpy.getMockImplementation()!;
    env.createSpy.mockImplementationOnce(async () => {
      throw Error("Invalid bounds");
    });
    env.createSpy.mockImplementationOnce(impl);

    const manager = env.makeManager();
    await manager.openForTab({ sourceTabId: 10, url: "https://a.test/" });

    expect(env.createSpy).toHaveBeenCalledTimes(2);
    expect(env.createSpy.mock.calls[1]![0]).toEqual({
      url: FALLBACK_URL,
      type: "popup",
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
    });
  });

  it("updates drifted popup URL on rebind and clears managed state on window/tab removal", async () => {
    const env = createEnv();
    const manager = env.makeManager();

    await manager.openForTab({ sourceTabId: 10, url: "https://a.test/" });
    // Simulate popup navigating to an unexpected URL
    env.windows.get(100)!.tabs![0]!.url = "https://other.invalid/";

    await manager.openForTab({ sourceTabId: 10, url: "https://a.test/" });
    expect(env.tabUpdateSpy).toHaveBeenCalledWith(200, { url: FALLBACK_URL });
    expect(env.reloadSpy).not.toHaveBeenCalled();

    manager.onWindowRemoved(100);
    expect(manager.isManagedTab(200)).toBe(false);
  });

  it("preserves active session before 30m TTL and reloads popup to re-handshake after expiry", async () => {
    const env = createEnv();
    let clock = 1_000_000;
    const onRevoked = vi.fn();
    const registry = createSessionRegistry(
      () => clock,
      { extensionId: "ext" },
      onRevoked,
    );
    const manager = new WindowManager({
      fallbacks: env.fallbacks,
      windows: env.windowsApi,
      tabs: env.tabsApi,
      getFallbackUrl: () => FALLBACK_URL,
      hasPanelSession: registry.hasPanelSession,
      onBeforeRebind: (popupTabId) => {
        registry.invalidateTab(popupTabId);
      },
    });
    const page = {
      kind: "document" as const,
      tabId: 10,
      documentId: "doc-a",
      url: "https://a.test/",
      revision: 1,
    };
    const panelSender = {
      extensionId: "ext",
      tabId: 200,
      documentId: "popup-doc-1",
      frameId: 0,
      url: FALLBACK_URL,
    };

    await manager.openForTab({
      sourceTabId: 10,
      sourceWindowId: 1,
      url: page.url,
      page: { documentId: page.documentId, revision: page.revision },
    });
    const sessionId = registry.redeem(registry.issue(page, 200), panelSender)!;
    expect(sessionId).toBeTruthy();

    // Minute 29: session still valid -> focuses window without reload, preserving draft.
    clock += 29 * 60 * 1000;
    await manager.openForTab({
      sourceTabId: 10,
      sourceWindowId: 1,
      url: page.url,
      page: { documentId: page.documentId, revision: page.revision },
    });
    expect(env.reloadSpy).not.toHaveBeenCalled();
    expect(env.updateSpy).toHaveBeenCalledWith(100, { focused: true });
    expect(registry.allows(sessionId, panelSender, page)).toBe(true);

    // Minute 31: session expired -> reloads popup for fresh handshake and notifies revocation.
    clock += 2 * 60 * 1000;
    await manager.openForTab({
      sourceTabId: 10,
      sourceWindowId: 1,
      url: page.url,
      page: { documentId: page.documentId, revision: page.revision },
    });
    expect(onRevoked).toHaveBeenCalledWith(sessionId);
    expect(env.reloadSpy).toHaveBeenCalledTimes(1);
    expect(env.reloadSpy).toHaveBeenCalledWith(200);
    expect(registry.allows(sessionId, panelSender, page)).toBe(false);
  });

  it("uses current tab revision for document bindings if revision bumps during popup creation, while keeping metadata bindings strict", async () => {
    const env = createEnv();
    const baseCreate = env.createSpy.getMockImplementation()!;
    let sourceToBump = 10;
    env.createSpy.mockImplementation(async (opts) => {
      await env.fallbacks.changed(sourceToBump);
      return baseCreate(opts);
    });
    const manager = env.makeManager();

    // Document-bound open: revision bump during windows.create does not leave a stale binding
    // (real navigations are still caught by live documentId validation).
    await manager.openForTab({
      sourceTabId: 10,
      sourceWindowId: 1,
      url: "https://a.test/",
      page: { documentId: "doc-a", revision: 0 },
    });
    expect(
      await env.fallbacks.resolve(200, async () => ({
        url: "https://a.test/",
        status: "loading",
      })),
    ).toMatchObject({
      kind: "ready",
      page: { kind: "document", tabId: 10, documentId: "doc-a" },
    });

    // Metadata-bound open: revision bump during windows.create still rejects resolve.
    manager.onWindowRemoved(100);
    await env.fallbacks.unbind(200);
    sourceToBump = 11;
    await manager.openForTab({
      sourceTabId: 11,
      sourceWindowId: 1,
      url: "chrome://version/",
    });
    await expect(
      env.fallbacks.resolve(201, async () => ({
        url: "chrome://version/",
        status: "complete",
      })),
    ).rejects.toThrow("页面已改变");
  });
});
