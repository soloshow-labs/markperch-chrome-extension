// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyTheme,
  getTheme,
  initializeTheme,
  nextTheme,
  normalizeTheme,
  resolvedTheme,
  saveTheme,
  subscribeTheme,
  type ThemeMode,
} from "../../src/ui/theme";
import { mountLauncher } from "../../src/page/launcher";

type MediaChangeListener = () => void;

function createMockMatchMedia(initialDark: boolean) {
  let matches = initialDark;
  const listeners = new Set<MediaChangeListener>();
  const mql = {
    media: "(prefers-color-scheme: dark)",
    get matches() {
      return matches;
    },
    addEventListener: vi.fn((event: string, listener: MediaChangeListener) => {
      if (event === "change") listeners.add(listener);
    }),
    removeEventListener: vi.fn(
      (event: string, listener: MediaChangeListener) => {
        if (event === "change") listeners.delete(listener);
      },
    ),
  };
  const matchMedia = vi.fn(() => mql);
  return {
    matchMedia,
    mql,
    listenerCount: () => listeners.size,
    setDark(next: boolean) {
      matches = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  applyTheme("system");
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-resolved-theme");
  document.documentElement.style.colorScheme = "";
  for (const el of document.querySelectorAll('[data-markperch="launcher"]')) {
    el.remove();
  }
});

describe("theme.ts", () => {
  it("normalizes, resolves, and cycles themes cleanly", () => {
    expect(normalizeTheme("dark")).toBe("dark");
    expect(normalizeTheme("light")).toBe("light");
    expect(normalizeTheme("system")).toBe("system");
    expect(normalizeTheme("sepia")).toBe("system");
    expect(normalizeTheme(null)).toBe("system");

    const media = createMockMatchMedia(true);
    vi.stubGlobal("matchMedia", media.matchMedia);
    expect(resolvedTheme("dark")).toBe("dark");
    expect(resolvedTheme("light")).toBe("light");
    expect(resolvedTheme("system")).toBe("dark");
    expect(nextTheme("system")).toBe("light");
    expect(nextTheme("light")).toBe("dark");
    expect(nextTheme("dark")).toBe("light");

    media.setDark(false);
    expect(resolvedTheme("system")).toBe("light");
    expect(nextTheme("system")).toBe("dark");
  });

  it("applyTheme updates dataset.theme, dataset.resolvedTheme, colorScheme, and notifies subscribers", () => {
    const media = createMockMatchMedia(true);
    vi.stubGlobal("matchMedia", media.matchMedia);

    const seen: ThemeMode[] = [];
    const unsubscribe = subscribeTheme((mode) => seen.push(mode));

    applyTheme("dark");
    expect(getTheme()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.resolvedTheme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");

    applyTheme("light");
    expect(getTheme()).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.resolvedTheme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");

    applyTheme("system");
    expect(getTheme()).toBe("system");
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.documentElement.dataset.resolvedTheme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("light dark");

    media.setDark(false);
    applyTheme("system");
    expect(document.documentElement.dataset.resolvedTheme).toBe("light");

    unsubscribe();
    applyTheme("dark");
    expect(seen).toEqual(["dark", "light", "system", "system"]);
  });

  it("saveTheme applies DOM state even if chrome.storage.local.set rejects", async () => {
    const setMock = vi.fn(async () => {
      throw new Error("storage unavailable");
    });
    vi.stubGlobal("chrome", {
      storage: { local: { set: setMock } },
    });

    const result = await saveTheme("dark");
    expect(result).toBe("dark");
    expect(setMock).toHaveBeenCalledWith({ theme: "dark" });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.resolvedTheme).toBe("dark");
  });

  it("initializeTheme syncs startup theme, reacts to matchMedia & storage changes, and deduplicates listeners", async () => {
    const media = createMockMatchMedia(false);
    vi.stubGlobal("matchMedia", media.matchMedia);

    type StorageListener = (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => void;
    const storageListeners = new Set<StorageListener>();
    let storedTheme: unknown = "system";

    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ theme: storedTheme })),
          set: vi.fn(async () => {}),
        },
        onChanged: {
          addListener: vi.fn((fn: StorageListener) => storageListeners.add(fn)),
          removeListener: vi.fn((fn: StorageListener) =>
            storageListeners.delete(fn),
          ),
        },
      },
    });

    const seen: ThemeMode[] = [];
    const unsub = subscribeTheme((mode) => seen.push(mode));

    await initializeTheme();
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.documentElement.dataset.resolvedTheme).toBe("light");
    expect(media.listenerCount()).toBe(1);
    expect(storageListeners.size).toBe(1);

    // OS switches to dark while in system mode
    media.setDark(true);
    expect(document.documentElement.dataset.resolvedTheme).toBe("dark");
    expect(seen.at(-1)).toBe("system");

    // Storage changes to explicit light -> OS changes should no longer override
    for (const fn of storageListeners) {
      fn({ theme: { newValue: "light" } }, "local");
    }
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.resolvedTheme).toBe("light");

    media.setDark(false);
    media.setDark(true);
    expect(document.documentElement.dataset.resolvedTheme).toBe("light");

    // Non-local storage area or unrelated key should be ignored
    for (const fn of storageListeners) {
      fn({ theme: { newValue: "dark" } }, "sync");
      fn({ language: { newValue: "en" } }, "local");
    }
    expect(document.documentElement.dataset.resolvedTheme).toBe("light");

    // Re-initializing deduplicates previous watchers
    storedTheme = "system";
    await initializeTheme();
    expect(media.listenerCount()).toBe(1);
    expect(storageListeners.size).toBe(1);
    expect(document.documentElement.dataset.resolvedTheme).toBe("dark");

    unsub();
  });

  it("ignores stale initializeTheme() resolution when a newer call completes first", async () => {
    const media = createMockMatchMedia(false);
    vi.stubGlobal("matchMedia", media.matchMedia);

    type StorageListener = (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => void;
    const storageListeners = new Set<StorageListener>();

    let resolveFirst!: (value: { theme: ThemeMode }) => void;
    let resolveSecond!: (value: { theme: ThemeMode }) => void;
    let callCount = 0;

    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(() => {
            callCount += 1;
            if (callCount === 1) {
              return new Promise<{ theme: ThemeMode }>((resolve) => {
                resolveFirst = resolve;
              });
            }
            return new Promise<{ theme: ThemeMode }>((resolve) => {
              resolveSecond = resolve;
            });
          }),
        },
        onChanged: {
          addListener: vi.fn((fn: StorageListener) => storageListeners.add(fn)),
          removeListener: vi.fn((fn: StorageListener) =>
            storageListeners.delete(fn),
          ),
        },
      },
    });

    const seen: ThemeMode[] = [];
    const unsub = subscribeTheme((mode) => seen.push(mode));

    const firstInit = initializeTheme();
    const secondInit = initializeTheme();

    resolveSecond({ theme: "dark" });
    expect(await secondInit).toBe("dark");
    expect(getTheme()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.resolvedTheme).toBe("dark");

    resolveFirst({ theme: "light" });
    expect(await firstInit).toBe("dark");
    expect(getTheme()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.resolvedTheme).toBe("dark");
    expect(seen).toEqual(["dark"]);
    expect(media.listenerCount()).toBe(1);
    expect(storageListeners.size).toBe(1);

    unsub();
  });

  it("skips theme mutation and watcher registration if pagehide fires while readTheme is pending", async () => {
    const media = createMockMatchMedia(false);
    vi.stubGlobal("matchMedia", media.matchMedia);

    type StorageListener = (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => void;
    const storageListeners = new Set<StorageListener>();

    let resolveRead!: (value: { theme: ThemeMode }) => void;
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(
            () =>
              new Promise<{ theme: ThemeMode }>((resolve) => {
                resolveRead = resolve;
              }),
          ),
        },
        onChanged: {
          addListener: vi.fn((fn: StorageListener) => storageListeners.add(fn)),
          removeListener: vi.fn((fn: StorageListener) =>
            storageListeners.delete(fn),
          ),
        },
      },
    });

    applyTheme("light");
    const seen: ThemeMode[] = [];
    const unsub = subscribeTheme((mode) => seen.push(mode));

    const pendingInit = initializeTheme();
    window.dispatchEvent(new Event("pagehide"));

    resolveRead({ theme: "dark" });
    expect(await pendingInit).toBe("light");

    expect(getTheme()).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.resolvedTheme).toBe("light");
    expect(seen).toEqual([]);
    expect(media.listenerCount()).toBe(0);
    expect(storageListeners.size).toBe(0);

    unsub();
  });

  it("handles window.matchMedia returning undefined without throwing", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => undefined as unknown as MediaQueryList),
    );
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ theme: "system" })),
        },
      },
    });

    expect(resolvedTheme("system")).toBe("light");
    await expect(initializeTheme()).resolves.toBe("system");
    expect(document.documentElement.dataset.resolvedTheme).toBe("light");
  });
});

describe("launcher.ts theme & isolation", () => {
  it("tracks data-resolved-theme across RPC and matchMedia changes, deduplicating on remount", async () => {
    const media = createMockMatchMedia(false);
    vi.stubGlobal("matchMedia", media.matchMedia);

    let configReply = {
      enabled: true,
      position: { x: 1, y: 0.5 },
      language: "zh-CN",
      theme: "system" as ThemeMode,
    };

    vi.stubGlobal("chrome", {
      runtime: {
        id: "ext-id",
        onMessage: { addListener: vi.fn() },
        sendMessage: vi.fn(async (msg: { type: string }) => {
          if (msg.type === "launcher-config") {
            return { ok: true, data: configReply };
          }
          return { ok: true, data: {} };
        }),
      },
    });

    const shadowStyles: string[] = [];
    const origAttachShadow = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
      this: Element,
      init: ShadowRootInit,
    ) {
      const shadow = origAttachShadow.call(this, init);
      const origAppend = shadow.append.bind(shadow);
      shadow.append = (...nodes: (Node | string)[]) => {
        for (const node of nodes) {
          if (node instanceof HTMLStyleElement) {
            shadowStyles.push(node.textContent ?? "");
          }
        }
        return origAppend(...nodes);
      };
      return shadow;
    });

    mountLauncher();
    await vi.waitFor(() => {
      const host = document.querySelector<HTMLElement>(
        '[data-markperch="launcher"]',
      );
      expect(host).not.toBeNull();
      expect(host!.dataset.resolvedTheme).toBe("light");
    });

    const host1 = document.querySelector<HTMLElement>(
      '[data-markperch="launcher"]',
    )!;
    expect(host1.dataset.theme).toBeUndefined();
    expect(media.listenerCount()).toBe(1);

    // OS switches to dark while launcher is in system mode
    media.setDark(true);
    expect(host1.dataset.resolvedTheme).toBe("dark");

    // Remounting replaces previous matchMedia listener cleanly and applies explicit light
    host1.remove();
    configReply = { ...configReply, theme: "light" };
    mountLauncher();
    await vi.waitFor(() => {
      const host2 = document.querySelector<HTMLElement>(
        '[data-markperch="launcher"]',
      );
      expect(host2?.dataset.theme).toBe("light");
      expect(host2?.dataset.resolvedTheme).toBe("light");
    });
    expect(media.listenerCount()).toBe(1);

    // OS switches while explicit light -> stays light
    media.setDark(false);
    media.setDark(true);
    const host2 = document.querySelector<HTMLElement>(
      '[data-markperch="launcher"]',
    )!;
    expect(host2.dataset.resolvedTheme).toBe("light");

    // Shadow style uses unified :host([data-resolved-theme="dark"]) without duplicate rules
    expect(shadowStyles.length).toBeGreaterThan(0);
    for (const css of shadowStyles) {
      expect(css).toContain(':host([data-resolved-theme="dark"])');
      expect(css).not.toContain("@media (prefers-color-scheme:dark)");
      expect(css).not.toContain(':host([data-theme="dark"])');
    }
  });

  it("keeps launcher.ts isolated from forbidden heavy modules", () => {
    const source = readRepoFile("src/page/launcher.ts");
    const forbidden = [
      /from\s+["'].*ui\/theme/,
      /from\s+["'].*shared\/text/,
      /from\s+["']valibot["']/,
      /from\s+["']dexie["']/,
      /from\s+["'].*i18n\/(?:en|index)/,
    ];
    for (const pattern of forbidden) {
      expect(source).not.toMatch(pattern);
    }
  });
});

describe("CSS module split & design tokens", () => {
  it("tokens.css uses a single :root[data-resolved-theme='dark'] block", () => {
    const tokens = readRepoFile("src/ui/styles/tokens.css");
    const darkMatches = tokens.match(/:root\[data-resolved-theme="dark"\]/g);
    expect(darkMatches).toHaveLength(1);
    expect(tokens).not.toContain("@media (prefers-color-scheme: dark)");
    expect(tokens).not.toContain(':root[data-theme="dark"]');
  });

  it("styles.css imports the 5 split CSS modules in cascade order", () => {
    const aggregator = readRepoFile("src/ui/styles.css")
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim());
    expect(aggregator).toEqual([
      '@import "./styles/tokens.css";',
      '@import "./styles/base.css";',
      '@import "./styles/panel.css";',
      '@import "./styles/options.css";',
      '@import "./styles/portraits.css";',
    ]);
  });

  it("base.css holds shared primitives with .filter-pill after button", () => {
    const base = readRepoFile("src/ui/styles/base.css");
    for (const selector of [
      ".options",
      ".option-card",
      ".actions",
      ".note",
      ".settings-details",
      ".filter-pills",
      ".filter-pill",
      ".status-badge",
      ".optional-badge",
    ]) {
      expect(base).toContain(selector);
    }
    expect(base.indexOf("button {")).toBeLessThan(
      base.indexOf(".filter-pill {"),
    );
  });

  it("panel.css fixes .result .reason color and includes Track G layout/toast styles", () => {
    const panel = readRepoFile("src/ui/styles/panel.css");
    const reasonBlock = panel.match(/\.result \.reason\s*\{[^}]+\}/)?.[0] ?? "";
    expect(reasonBlock).toContain("color: var(--text-secondary)");
    expect(reasonBlock).not.toContain("var(--accent)");
    for (const selector of [
      ".rec-header-actions",
      ".similar-row",
      ".similar-edit-btn",
      ".selection-label",
      ".selection-path",
      ".btn-kbd",
      ".save-toast",
      ".save-toast-progress",
      ".save-toast.is-paused",
    ]) {
      expect(panel).toContain(selector);
    }
  });

  it("options.css removes cross-tab display:none hacks and includes profile/usage styles", () => {
    const options = readRepoFile("src/ui/styles/options.css");
    expect(options).not.toContain('[data-active-tab="privacy"]');
    expect(options).not.toContain('[data-active-tab="data"]');
    expect(options).toContain(
      '.options-workbench[data-tab-mode="tabs"] .options-section:not(.is-tab-active)',
    );
    expect(options).toContain(
      '.options-workbench[data-tab-mode="tabs"] #ai-scope-settings',
    );
    for (const selector of [
      ".profile-row-actions",
      ".profile-edit-form",
      ".profile-delete-confirm",
      ".profile-delete-affected",
      ".danger-btn",
      ".usage-stat-sub",
    ]) {
      expect(options).toContain(selector);
    }
  });

  it("portraits.css includes .portrait-card-title and amber .portrait-stale-badge", () => {
    const portraits = readRepoFile("src/ui/styles/portraits.css");
    expect(portraits).toContain(".portrait-card-title");
    expect(portraits).toContain(".portrait-stale-badge");
    expect(portraits).toContain("var(--tone-pending-bg)");
    expect(portraits).toContain("var(--tone-pending-fg)");
    expect(portraits).toContain("var(--tone-pending-border)");
  });
});
