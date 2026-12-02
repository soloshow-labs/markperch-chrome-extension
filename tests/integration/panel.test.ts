// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { mountPanel } from "../../src/ui/panel";
import { applyTheme } from "../../src/ui/theme";
let calls: any[];
const folder = { id: "f", title: "浏览器自动化", path: "AI / 浏览器自动化" };
beforeEach(() => {
  calls = [];
  document.body.replaceChildren();
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      sendMessage: async (request: any) => {
        calls.push(request);
        const data =
          request.type === "fallback-grant"
            ? { grant: "g", autoRecommend: true }
            : request.type === "redeem"
              ? { sessionId: "s" }
              : request.type === "init" || request.type === "refresh"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      url: "https://example.test",
                      revision: 0,
                    },
                    title: "Example",
                    existing: [],
                    recent: null,
                    recentFolders: [folder],
                    folderCount: 1,
                  }
                : request.type === "search"
                  ? [{ ...folder, folderId: folder.id }]
                  : request.type === "save"
                    ? { kind: "saved", operationId: request.input.operationId }
                    : null;
        return { ok: true, data };
      },
    },
  });
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("waits for the Recommend button after launcher open, refresh and reconnect", async () => {
  const original = chrome.runtime.sendMessage;
  vi.spyOn(chrome.runtime, "sendMessage").mockImplementation(
    async (request: any) => {
      if (request.type === "fallback-grant")
        return {
          ok: true,
          data: { grant: "g", autoRecommend: false, rebound: !!request.rebind },
        };
      if (request.type === "recommendation-state") {
        calls.push(request);
        return { ok: true, data: { enabled: true, excluded: false } };
      }
      return original(request);
    },
  );
  mountPanel(document.body);
  const waitForState = (count: number) =>
    vi.waitFor(() =>
      expect(
        calls.filter((r) => r.type === "recommendation-state"),
      ).toHaveLength(count),
    );
  const click = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === label)!
      .click();
  await waitForState(1);
  click("刷新");
  await waitForState(2);
  click("重新连接");
  await waitForState(3);
  expect(calls.some((r) => r.type === "recommendation-start")).toBe(false);
  click("推荐");
  await vi.waitFor(() =>
    expect(calls.filter((r) => r.type === "recommendation-start")).toHaveLength(
      1,
    ),
  );
});
it("keyboard selection and repeated or composing Enter cannot accidentally save", async () => {
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  const search = document.querySelector<HTMLInputElement>(".search")!;
  const row = document.querySelector<HTMLButtonElement>(".result")!;
  search.focus();
  search.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
  );
  expect(document.activeElement).toBe(row);
  const enter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  row.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(false);
  row.click(); // jsdom does not implement native keyboard button activation.
  expect(calls.filter((c) => c.type === "save")).toHaveLength(0);
  const title = document.querySelector<HTMLInputElement>("#title")!;
  title.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }),
  );
  title.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
  title.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  expect(calls.filter((c) => c.type === "save")).toHaveLength(0);
  title.dispatchEvent(
    new CompositionEvent("compositionend", { bubbles: true }),
  );
  title.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "save")).toHaveLength(1),
  );
});

it("requests tabs only from the authorization button and allows retry after denial", async () => {
  let allowed = false;
  let requests = 0;
  const original = chrome.runtime.sendMessage;
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      sendMessage: async (request: any) => {
        if (request.type === "fallback-grant" && !allowed)
          return { ok: true, data: { needsPermission: true } };
        return original(request);
      },
    },
    permissions: {
      request: async (permission: unknown) => {
        expect(permission).toEqual({ permissions: ["tabs"] });
        requests++;
        return allowed;
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".permission-card button")).not.toBeNull(),
  );
  expect(requests).toBe(0);
  const grant = document.querySelector<HTMLButtonElement>(
    ".permission-card button",
  )!;
  grant.click();
  await vi.waitFor(() =>
    expect(document.querySelector("[role=status]")?.textContent).toContain(
      "未获得权限",
    ),
  );
  expect(grant.disabled).toBe(false);
  expect(
    document.querySelector<HTMLButtonElement>(".footer .primary")!.disabled,
  ).toBe(true);
  allowed = true;
  grant.click();
  await vi.waitFor(() =>
    expect(document.querySelector(".permission-card")).toBeNull(),
  );
  await vi.waitFor(() =>
    expect(document.querySelector("[role=status]")?.textContent).toContain(
      "个可选目录",
    ),
  );
  expect(requests).toBe(2);
});

it("keeps the current destination with the final save action without auto-saving", async () => {
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  expect(document.querySelector(".results-heading")!.textContent).toBe(
    "最近使用",
  );
  document.querySelector<HTMLButtonElement>(".result")!.click();
  expect(document.querySelector(".footer .selection")!.textContent).toContain(
    folder.path,
  );
  expect(document.querySelector(".content .selection")).toBeNull();
  expect(
    document.querySelector<HTMLButtonElement>(".footer .primary")!.disabled,
  ).toBe(false);
  expect(
    document.querySelector(".header button")!.getAttribute("aria-label"),
  ).toBe("关闭收藏面板");
  expect(calls.some((r) => r.type === "save")).toBe(false);
});
it("names directory expand buttons so keyboard users know what they open", async () => {
  const original = chrome.runtime.sendMessage;
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      sendMessage: async (r: any) =>
        r.type === "children"
          ? (calls.push(r),
            {
              ok: true,
              data: { items: [{ ...folder, hasChildren: true }], more: false },
            })
          : original(r),
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent === "浏览目录树")!
    .click();
  await vi.waitFor(() =>
    expect(document.querySelector(".expand")).not.toBeNull(),
  );
  expect(document.querySelector(".expand")!.getAttribute("aria-label")).toBe(
    "展开 " + folder.path + " 的子目录",
  );
  expect(calls.some((r) => r.type === "save")).toBe(false);
});

it("supports breadcrumbs, Escape clear/close, title cleanup, and Ctrl+Enter save", async () => {
  const original = chrome.runtime.sendMessage;
  const childFolder = {
    id: "f-child",
    title: "Playwright",
    path: "AI / 浏览器自动化 / Playwright",
    hasChildren: false,
  };
  const closeSpy = vi.fn();
  vi.stubGlobal("close", closeSpy);
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      sendMessage: async (r: any) => {
        if (r.type === "init" || r.type === "refresh") {
          return {
            ok: true,
            data: {
              page: {
                kind: "document",
                tabId: 1,
                documentId: "d",
                url: "https://example.test",
                revision: 0,
              },
              title: "(5) Fast Testing Docs | ExampleSite",
              existing: [],
              recent: null,
              recentFolders: [folder],
              folderCount: 2,
              recommendationState: { enabled: false, excluded: false },
            },
          };
        }
        if (r.type === "children") {
          calls.push(r);
          return {
            ok: true,
            data: {
              items:
                r.parentId === null
                  ? [{ ...folder, hasChildren: true }]
                  : [childFolder],
              more: false,
            },
          };
        }
        return original(r);
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  // Disabled AI card renders in compact banner mode.
  expect(
    document
      .querySelector(".recommendation-card")!
      .classList.contains("is-compact"),
  ).toBe(true);
  // Title cleanup button appears for noisy title and cleans it locally.
  const cleanBtn =
    document.querySelector<HTMLButtonElement>(".title-clean-btn")!;
  expect(cleanBtn.hidden).toBe(false);
  cleanBtn.click();
  expect(document.querySelector<HTMLInputElement>("#title")!.value).toBe(
    "Fast Testing Docs",
  );
  // Browse tree shows breadcrumbs and lets user go up one level.
  [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent === "浏览目录树")!
    .click();
  await vi.waitFor(() =>
    expect(document.querySelector(".expand")).not.toBeNull(),
  );
  document.querySelector<HTMLButtonElement>(".expand")!.click();
  await vi.waitFor(() =>
    expect(document.querySelector(".breadcrumbs")!.textContent).toContain(
      "浏览器自动化",
    ),
  );
  document.querySelector<HTMLButtonElement>(".results .result")!.click();
  // Ctrl+Enter saves immediately.
  document.querySelector(".shell")!.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
    }),
  );
  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "save")).toHaveLength(1),
  );
  // Escape clears non-empty search first, then closes panel on second press.
  const search = document.querySelector<HTMLInputElement>(".search")!;
  search.focus();
  search.value = "abc";
  search.dispatchEvent(new Event("input"));
  search.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(search.value).toBe("");
  expect(closeSpy).not.toHaveBeenCalled();
  search.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(closeSpy).toHaveBeenCalledTimes(1);
});

it("toggles panel theme directly on first click and supports macOS Option+1 dead-key shortcut", async () => {
  applyTheme("system");
  const original = chrome.runtime.sendMessage;
  const altFolder = { id: "f2", title: "设计灵感", path: "设计 / 设计灵感" };
  vi.stubGlobal("chrome", {
    runtime: {
      ...chrome.runtime,
      sendMessage: async (r: any) => {
        if (r.type === "init") {
          return {
            ok: true,
            data: {
              page: {
                kind: "document",
                tabId: 1,
                documentId: "d",
                url: "https://example.test",
                revision: 0,
              },
              title: "Example",
              existing: [],
              recent: null,
              recentFolders: [folder],
              folderCount: 2,
              recommendationState: { enabled: true, excluded: false },
            },
          };
        }
        if (r.type === "recommendation-start") {
          return {
            ok: true,
            data: {
              result: {
                status: "complete",
                best: folder.id,
                alternatives: [altFolder.id],
                local: [],
                folders: [folder, altFolder],
                reasons: { [folder.id]: "匹配", [altFolder.id]: "备选" },
                scores: { [folder.id]: 0.9, [altFolder.id]: 0.75 },
                evidence: { mode: "content", truncated: false },
                timings: { total: 100 },
              },
            },
          };
        }
        return original(r);
      },
    },
    storage: { local: { set: vi.fn(async () => {}) } },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(
      document.querySelectorAll(".recommendation-results button.result"),
    ).toHaveLength(2),
  );
  // First click from light-resolved system flips directly to dark, second click flips back to light.
  const themeBtn =
    document.querySelector<HTMLButtonElement>(".panel-theme-btn")!;
  themeBtn.click();
  expect(document.documentElement.dataset.theme).toBe("dark");
  themeBtn.click();
  expect(document.documentElement.dataset.theme).toBe("light");
  // macOS Option+2 produces key="™" with code="Digit2", selecting the 2nd recommendation.
  document.querySelector(".shell")!.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "™",
      code: "Digit2",
      altKey: true,
      bubbles: true,
    }),
  );
  expect(document.querySelector(".selection")!.textContent).toContain(
    "设计灵感",
  );
  applyTheme("system");
});

it("offers one-click tracking URL cleanup and displays fuzzy duplicate bookmark notice", async () => {
  const dirtyUrl =
    "https://example.test/post?id=9&utm_source=newsletter&fbclid=abc#top";
  const cleanUrl = "https://example.test/post?id=9#top";
  const altFolder = { id: "f2", title: "设计灵感", path: "书签栏 / 设计灵感" };
  const original = chrome.runtime.sendMessage;
  vi.stubGlobal("chrome", {
    runtime: {
      ...chrome.runtime,
      sendMessage: async (r: any) => {
        if (r.type === "init") {
          return {
            ok: true,
            data: {
              page: {
                kind: "document",
                tabId: 1,
                documentId: "d",
                url: dirtyUrl,
                revision: 0,
              },
              title: "Clean Design Guide",
              existing: [],
              similarExisting: [
                {
                  id: "bm-1",
                  parentId: altFolder.id,
                  title: "Clean Design Guide",
                  url: "https://example.test/post?id=9",
                  path: altFolder.path,
                },
              ],
              recent: null,
              recentFolders: [folder],
              folderCount: 2,
            },
          };
        }
        return original(r);
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(
      document.querySelector(".similar-notice:not([hidden])"),
    ).not.toBeNull(),
  );
  // Clicking similar bookmark jumps selection to that folder.
  document.querySelector<HTMLButtonElement>(".similar-item")!.click();
  expect(document.querySelector(".selection")!.textContent).toContain(
    "设计灵感",
  );
  // Tracking URL clean button appears and toggles cleaned URL for saving.
  const urlBtn = document.querySelector<HTMLButtonElement>(".url-clean-btn")!;
  expect(urlBtn.hidden).toBe(false);
  urlBtn.click();
  expect(document.querySelector(".url")!.textContent).toBe(cleanUrl);
  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(calls.find((c) => c.type === "save")?.input.url).toBe(cleanUrl),
  );
});

it("supports pinning folders and two-step safe bookmark removal with one-click restore", async () => {
  const existingBm = {
    id: "bm-existing",
    parentId: folder.id,
    index: 0,
    title: "Saved Example",
    url: "https://example.test",
  };
  let pinned: any[] = [];
  const original = chrome.runtime.sendMessage;
  vi.stubGlobal("chrome", {
    runtime: {
      ...chrome.runtime,
      sendMessage: async (r: any) => {
        if (r.type === "init") {
          calls.push(r);
          return {
            ok: true,
            data: {
              page: {
                kind: "document",
                tabId: 1,
                documentId: "d",
                url: "https://example.test",
                revision: 0,
              },
              title: "Saved Example",
              existing: [{ ...existingBm, path: folder.path }],
              recent: null,
              pinnedFolders: pinned,
              recentFolders: [folder],
              folderCount: 1,
            },
          };
        }
        if (r.type === "edit") {
          calls.push(r);
          return {
            ok: true,
            data: { expected: existingBm, folder },
          };
        }
        if (r.type === "pin-folder") {
          calls.push(r);
          pinned = r.pinned ? [folder] : [];
          return { ok: true, data: pinned };
        }
        if (r.type === "remove-bookmark") {
          calls.push(r);
          return {
            ok: true,
            data: { kind: "removed", removalId: "rem-1", removed: existingBm },
          };
        }
        if (r.type === "restore-bookmark") {
          calls.push(r);
          return {
            ok: true,
            data: { kind: "restored", bookmark: existingBm },
          };
        }
        return original(r);
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLButtonElement>(".remove-bookmark-btn")!.hidden,
    ).toBe(false),
  );
  // Pin folder -> moves into .pinned-results and dedupes from recent.
  document.querySelector<HTMLButtonElement>(".pin-btn")!.click();
  await vi.waitFor(() =>
    expect(
      document.querySelectorAll(".pinned-results button.result"),
    ).toHaveLength(1),
  );
  // Two-step safe delete: 1st click arms, 2nd click removes & offers restore button.
  const removeBtn = document.querySelector<HTMLButtonElement>(
    ".remove-bookmark-btn",
  )!;
  removeBtn.click();
  expect(removeBtn.classList.contains("is-armed")).toBe(true);
  expect(calls.some((c) => c.type === "remove-bookmark")).toBe(false);
  removeBtn.click();
  await vi.waitFor(() =>
    expect(calls.some((c) => c.type === "remove-bookmark")).toBe(true),
  );
  await vi.waitFor(() =>
    expect(document.querySelector(".receipt")!.textContent).toContain(
      "恢复书签",
    ),
  );
  // Click Restore -> issues dedicated restore-bookmark bound to removalId.
  document.querySelector<HTMLButtonElement>(".receipt button")!.click();
  await vi.waitFor(() =>
    expect(
      calls.find((c) => c.type === "restore-bookmark")?.input,
    ).toMatchObject({
      removalId: "rem-1",
    }),
  );
});

it("shows 2.5s auto-close countdown toast after save, pauses on hover/focus, and closes at zero", async () => {
  vi.useFakeTimers();
  const closeSpy = vi.fn();
  vi.stubGlobal("close", closeSpy);
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  document.querySelector<HTMLButtonElement>(".result")!.click();
  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLElement>(".save-toast")!.hidden).toBe(
      false,
    ),
  );
  const toast = document.querySelector<HTMLElement>(".save-toast")!;
  const toastText = document.querySelector<HTMLElement>(".save-toast-text")!;
  const progress = document.querySelector<HTMLElement>(".save-toast-progress")!;
  expect(document.querySelector('[role="status"]')!.textContent).toBe(
    "已保存，可撤销最近操作",
  );
  expect(toastText.textContent).toContain("已保存 · 2.5 秒后自动关闭");
  expect(progress.style.transform).toBe("scaleX(1)");

  // Advance 1s -> 1.5s remaining.
  await vi.advanceTimersByTimeAsync(1000);
  expect(toastText.textContent).toContain("1.5 秒后自动关闭");
  expect(closeSpy).not.toHaveBeenCalled();

  // Hover pauses countdown across >2.5s.
  toast.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  expect(toast.classList.contains("is-paused")).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(closeSpy).not.toHaveBeenCalled();

  // Focus inside toast keeps it paused after mouseleave until focus leaves toast.
  const stayBtn = [...toast.querySelectorAll("button")].find(
    (b) => b.textContent === "保持打开",
  )!;
  stayBtn.focus();
  toast.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
  expect(toast.classList.contains("is-paused")).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(closeSpy).not.toHaveBeenCalled();

  toast.dispatchEvent(
    new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }),
  );
  expect(toast.classList.contains("is-paused")).toBe(false);

  // Remaining ~1.5s runs down and closes panel.
  await vi.advanceTimersByTimeAsync(1500);
  expect(closeSpy).toHaveBeenCalledTimes(1);
  expect(toast.hidden).toBe(true);
});

it("supports undo and keep-open actions in save toast and honors autoCloseAfterSave: false", async () => {
  vi.useFakeTimers();
  const closeSpy = vi.fn();
  vi.stubGlobal("close", closeSpy);
  let autoClose = true;
  const original = chrome.runtime.sendMessage;
  vi.stubGlobal("chrome", {
    runtime: {
      ...chrome.runtime,
      sendMessage: async (r: any) => {
        if (r.type === "undo") {
          calls.push(r);
          return { ok: true, data: "done" };
        }
        return original(r);
      },
    },
    storage: {
      local: {
        get: async () => ({ settings: { autoCloseAfterSave: autoClose } }),
      },
    },
  });

  // 1. Clicking 保持打开 cancels timer, reloads into edit/receipt mode, and never closes.
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  document.querySelector<HTMLButtonElement>(".result")!.click();
  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLElement>(".save-toast")!.hidden).toBe(
      false,
    ),
  );
  [...document.querySelectorAll<HTMLButtonElement>(".save-toast button")]
    .find((b) => b.textContent === "保持打开")!
    .click();
  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "init")).toHaveLength(2),
  );
  await vi.waitFor(() =>
    expect(document.querySelector(".receipt")!.textContent).toContain(
      "撤销最近保存",
    ),
  );
  expect(document.querySelector<HTMLElement>(".save-toast")!.hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(closeSpy).not.toHaveBeenCalled();

  // 2. Clicking 撤销 cancels timer and dispatches undo RPC.
  document.querySelector<HTMLButtonElement>(".result")!.click();
  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLElement>(".save-toast")!.hidden).toBe(
      false,
    ),
  );
  [...document.querySelectorAll<HTMLButtonElement>(".save-toast button")]
    .find((b) => b.textContent === "撤销")!
    .click();
  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "undo")).toHaveLength(1),
  );
  await vi.advanceTimersByTimeAsync(3000);
  expect(closeSpy).not.toHaveBeenCalled();

  // 3. When autoCloseAfterSave is false, no toast is shown and panel reloads immediately.
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  calls = [];
  autoClose = false;
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  document.querySelector<HTMLButtonElement>(".result")!.click();
  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "init")).toHaveLength(2),
  );
  expect(document.querySelector<HTMLElement>(".save-toast")!.hidden).toBe(true);
  expect(closeSpy).not.toHaveBeenCalled();
});

it("creates and selects a new folder on Enter without saving the bookmark", async () => {
  const original = chrome.runtime.sendMessage;
  const createdFolder = {
    id: "f-new",
    title: "新子目录",
    path: "AI / 浏览器自动化 / 新子目录",
  };
  vi.stubGlobal("chrome", {
    runtime: {
      ...chrome.runtime,
      sendMessage: async (r: any) => {
        if (r.type === "create-folder") {
          calls.push(r);
          return {
            ok: true,
            data: {
              kind: "created",
              operationId: r.input.operationId,
              folder: createdFolder,
            },
          };
        }
        return original(r);
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  document.querySelector<HTMLButtonElement>(".result")!.click();
  const details = document.querySelector<HTMLDetailsElement>(".new-folder")!;
  details.open = true;
  const newInput = details.querySelector<HTMLInputElement>("input")!;

  // Empty or composing or repeat Enter does nothing.
  newInput.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  newInput.value = "新子目录";
  newInput.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }),
  );
  newInput.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
    }),
  );
  expect(calls.filter((c) => c.type === "create-folder")).toHaveLength(0);

  // Plain Enter creates and selects the folder, without saving.
  newInput.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  await vi.waitFor(() =>
    expect(document.querySelector(".selection")!.textContent).toContain(
      "新子目录",
    ),
  );
  expect(calls.filter((c) => c.type === "create-folder")).toHaveLength(1);
  expect(calls.find((c) => c.type === "create-folder")?.input.title).toBe(
    "新子目录",
  );
  expect(calls.some((c) => c.type === "save")).toBe(false);
});

it("guards search input during IME composition and debounces search queries by 80ms", async () => {
  vi.useFakeTimers();
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  const search = document.querySelector<HTMLInputElement>(".search")!;

  // During IME composition, input fires zero search RPCs.
  search.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
  search.value = "zh";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(200);
  expect(calls.filter((c) => c.type === "search")).toHaveLength(0);

  // Commit composition and immediately type again within 80ms -> coalesced to 1 search.
  search.value = "浏览";
  search.dispatchEvent(
    new CompositionEvent("compositionend", { bubbles: true }),
  );
  await vi.advanceTimersByTimeAsync(40);
  expect(calls.filter((c) => c.type === "search")).toHaveLength(0);
  search.value = "浏览器";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(79);
  expect(calls.filter((c) => c.type === "search")).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "search")).toHaveLength(1),
  );
  expect(calls.find((c) => c.type === "search")!.query).toBe("浏览器");

  // Typing and pressing Enter before 80ms flushes search immediately and selects top hit.
  search.value = "自动化";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  search.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "search")).toHaveLength(2),
  );
  await vi.waitFor(() =>
    expect(document.querySelector(".selection")!.textContent).toContain(
      "浏览器自动化",
    ),
  );
});

it("lets user edit an existing similar bookmark directly via 编辑原书签 without creating a duplicate", async () => {
  const dirtyUrl =
    "https://example.test/post?id=9&utm_source=newsletter&fbclid=abc";
  const cleanedUrl = "https://example.test/post?id=9";
  const altFolder = { id: "f2", title: "设计灵感", path: "书签栏 / 设计灵感" };
  const similarBm = {
    id: "bm-similar",
    parentId: altFolder.id,
    title: "已存原标题",
    url: cleanedUrl,
    path: altFolder.path,
  };
  const original = chrome.runtime.sendMessage;
  vi.stubGlobal("chrome", {
    runtime: {
      ...chrome.runtime,
      sendMessage: async (r: any) => {
        if (r.type === "init") {
          calls.push(r);
          return {
            ok: true,
            data: {
              page: {
                kind: "document",
                tabId: 1,
                documentId: "d",
                url: dirtyUrl,
                revision: 0,
              },
              title: "Clean Design Guide",
              existing: [],
              similarExisting: [similarBm],
              recent: null,
              recentFolders: [folder],
              folderCount: 2,
            },
          };
        }
        if (r.type === "folder") {
          calls.push(r);
          return {
            ok: true,
            data: r.folderId === altFolder.id ? altFolder : null,
          };
        }
        return original(r);
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(
      document.querySelector(".similar-notice:not([hidden])"),
    ).not.toBeNull(),
  );
  const row = document.querySelector(".similar-row")!;
  expect(row.querySelector(".similar-item")).not.toBeNull();
  const editSimilarBtn =
    row.querySelector<HTMLButtonElement>(".similar-edit-btn")!;
  expect(editSimilarBtn.textContent).toBe("编辑原书签");

  editSimilarBtn.click();
  await vi.waitFor(() =>
    expect(document.querySelector(".footer .primary")!.textContent).toBe(
      "确认修改",
    ),
  );
  expect(document.querySelector<HTMLInputElement>("#title")!.value).toBe(
    "已存原标题",
  );
  expect(document.querySelector(".url")!.textContent).toBe(cleanedUrl);
  expect(document.querySelector(".selection")!.textContent).toContain(
    "设计灵感",
  );
  expect(
    document.querySelector<HTMLButtonElement>(".remove-bookmark-btn")!.hidden,
  ).toBe(true);
  expect(document.querySelector('[role="status"]')!.textContent).toBe(
    "已收藏：确认后修改这条书签",
  );

  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(calls.some((c) => c.type === "save")).toBe(true),
  );
  const saveCall = calls.find((c) => c.type === "save")!;
  expect(saveCall.input.target).toEqual({
    kind: "edit",
    expected: {
      id: "bm-similar",
      parentId: altFolder.id,
      title: "已存原标题",
      url: cleanedUrl,
    },
  });
  expect(saveCall.input.url).toBe(cleanedUrl);
  expect(saveCall.input.feedback.selection).toBe("existing");
});

it("awaits in-flight debounced search RPC on Enter instead of selecting a stale pre-search row", async () => {
  vi.useFakeTimers();
  const techFolder = { id: "f-tech", title: "Tech", path: "Root / Tech" };
  const targetHit = {
    folderId: "f-target",
    title: "Target",
    path: "Root / Target",
  };
  let resolveSearch!: (value: unknown) => void;
  const original = chrome.runtime.sendMessage;
  vi.stubGlobal("chrome", {
    runtime: {
      ...chrome.runtime,
      sendMessage: async (r: any) => {
        if (r.type === "init") {
          calls.push(r);
          return {
            ok: true,
            data: {
              page: {
                kind: "document",
                tabId: 1,
                documentId: "d",
                url: "https://example.test",
                revision: 0,
              },
              title: "Example",
              existing: [],
              recent: null,
              recentFolders: [techFolder],
              folderCount: 2,
            },
          };
        }
        if (r.type === "search") {
          calls.push(r);
          return new Promise((resolve) => {
            resolveSearch = resolve;
          });
        }
        return original(r);
      },
    },
  });

  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );

  const search = document.querySelector<HTMLInputElement>(".search")!;
  search.value = "target";
  search.dispatchEvent(new Event("input", { bubbles: true }));

  // Advance exactly 80ms so debounce fires and `find()` is in-flight (`searchTimer === undefined`).
  await vi.advanceTimersByTimeAsync(80);
  expect(calls.filter((c) => c.type === "search")).toHaveLength(1);

  // Press Enter while `search` RPC is still pending: must NOT select stale "Tech".
  search.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  await Promise.resolve();
  expect(document.querySelector(".selection strong")).toBeNull();

  // Resolve pending search RPC -> awaits completion and selects "Target".
  resolveSearch({ ok: true, data: [targetHit] });
  await vi.waitFor(() =>
    expect(document.querySelector(".selection strong")?.textContent).toBe(
      "Target",
    ),
  );
});

it("ignores slow out-of-order editSimilar folder RPC so earlier item cannot overwrite later selection", async () => {
  const folderA = { id: "fa", title: "Folder A", path: "书签栏 / Folder A" };
  const folderB = { id: "fb", title: "Folder B", path: "书签栏 / Folder B" };
  const itemA = {
    id: "bm-a",
    parentId: folderA.id,
    title: "Item A",
    url: "https://example.test/b",
    path: folderA.path,
  };
  const itemB = {
    id: "bm-b",
    parentId: folderB.id,
    title: "Item B",
    url: "https://example.test/b?utm_source=old",
    path: folderB.path,
  };
  let resolveFolderA!: (value: unknown) => void;
  const original = chrome.runtime.sendMessage;
  vi.stubGlobal("chrome", {
    runtime: {
      ...chrome.runtime,
      sendMessage: async (r: any) => {
        if (r.type === "init") {
          calls.push(r);
          return {
            ok: true,
            data: {
              page: {
                kind: "document",
                tabId: 1,
                documentId: "d",
                url: "https://example.test/b?utm_source=new",
                revision: 0,
              },
              title: "Page",
              existing: [],
              similarExisting: [itemA, itemB],
              recent: null,
              recentFolders: [folder],
              folderCount: 3,
            },
          };
        }
        if (r.type === "folder") {
          calls.push(r);
          if (r.folderId === folderA.id) {
            return new Promise((resolve) => {
              resolveFolderA = resolve;
            });
          }
          return { ok: true, data: folderB };
        }
        return original(r);
      },
    },
  });

  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelectorAll(".similar-edit-btn")).toHaveLength(2),
  );

  const editBtns =
    document.querySelectorAll<HTMLButtonElement>(".similar-edit-btn");
  editBtns[0]!.click(); // Slow A
  editBtns[1]!.click(); // Fast B

  await vi.waitFor(() =>
    expect(document.querySelector<HTMLInputElement>("#title")!.value).toBe(
      "Item B",
    ),
  );
  expect(document.querySelector(".selection")!.textContent).toContain(
    "Folder B",
  );

  // Late slow resolution for A must be ignored.
  resolveFolderA({ ok: true, data: folderA });
  await Promise.resolve();
  await Promise.resolve();

  expect(document.querySelector<HTMLInputElement>("#title")!.value).toBe(
    "Item B",
  );
  expect(document.querySelector(".selection")!.textContent).toContain(
    "Folder B",
  );

  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(calls.some((c) => c.type === "save")).toBe(true),
  );
  const saveCall = calls.find((c) => c.type === "save")!;
  expect(saveCall.input.url).toBe("https://example.test/b");
  expect(saveCall.input.target).toEqual({
    kind: "edit",
    expected: {
      id: "bm-b",
      parentId: folderB.id,
      title: "Item B",
      url: "https://example.test/b?utm_source=old",
    },
  });
});

it("does not start orphan auto-close toast or duplicate window.close when closed during pending save RPC", async () => {
  vi.useFakeTimers();
  const closeSpy = vi.fn();
  vi.stubGlobal("close", closeSpy);
  let resolveSave!: (value: unknown) => void;
  const original = chrome.runtime.sendMessage;
  vi.stubGlobal("chrome", {
    runtime: {
      ...chrome.runtime,
      sendMessage: async (r: any) => {
        if (r.type === "save") {
          calls.push(r);
          return new Promise((resolve) => {
            resolveSave = resolve;
          });
        }
        return original(r);
      },
    },
  });

  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  document.querySelector<HTMLButtonElement>(".result")!.click();
  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();

  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "save")).toHaveLength(1),
  );
  const opId = calls.find((c) => c.type === "save")!.input.operationId;

  // User closes panel while save RPC is still in-flight.
  document.querySelector<HTMLButtonElement>(".panel-close-btn")!.click();
  expect(closeSpy).toHaveBeenCalledTimes(1);

  // Save RPC resolves after cleanup -> must not start toast or call close() again.
  resolveSave({ ok: true, data: { kind: "saved", operationId: opId } });
  await Promise.resolve();
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(3000);

  expect(closeSpy).toHaveBeenCalledTimes(1);
  expect(document.querySelector<HTMLElement>(".save-toast")!.hidden).toBe(true);
});

it("hides edit button for uneditable similar URLs (#hash diff) and commits editable similar bookmark through real Mutations.save", async () => {
  const { Database } = await import("../../src/storage/database");
  const { Mutations } = await import("../../src/bookmarks/operations");
  const { asBookmark } = await import("../../src/bookmarks/gateway");
  const { createWriteCoordinator } =
    await import("../../src/bookmarks/write-coordinator");

  const db = new Database(`panel-similar-${crypto.randomUUID()}`);
  await db.open();
  try {
    const pageUrl = "https://example.test/post?utm_source=a#one";
    const hashMismatchBm = {
      id: "bm-hash",
      parentId: folder.id,
      title: "不同锚点书签",
      url: "https://example.test/post#two",
      index: 0,
      path: folder.path,
    };
    const trackingMismatchBm = {
      id: "bm-track",
      parentId: folder.id,
      title: "不同追踪参数书签",
      url: "https://example.test/post?utm_source=b#one",
      index: 1,
      path: folder.path,
    };

    const nodes = new Map<string, any>([
      ["0", { id: "0", title: "" }],
      ["1", { id: "1", parentId: "0", title: "Root" }],
      [folder.id, { id: folder.id, parentId: "1", title: folder.title }],
      [hashMismatchBm.id, { ...hashMismatchBm }],
      [trackingMismatchBm.id, { ...trackingMismatchBm }],
    ]);
    const mutations = new Mutations(
      db,
      {
        async getTree() {
          return [{ id: "0", title: "" }];
        },
        async get(id) {
          return nodes.get(id) ? structuredClone(nodes.get(id)) : null;
        },
        async findExact(url) {
          return [...nodes.values()]
            .filter((n) => n.url === url)
            .map(asBookmark);
        },
        async create(input) {
          const created = { id: "new-id", index: 0, ...input };
          nodes.set(created.id, created);
          return structuredClone(created);
        },
        async update(id, changes) {
          Object.assign(nodes.get(id), changes);
          return asBookmark(nodes.get(id));
        },
        async move(id, parentId) {
          nodes.get(id).parentId = parentId;
          return asBookmark(nodes.get(id));
        },
        async remove(id) {
          nodes.delete(id);
        },
      },
      createWriteCoordinator(),
      async () => true,
    );

    const original = chrome.runtime.sendMessage;
    let realSaveResult: any;
    vi.stubGlobal("chrome", {
      runtime: {
        ...chrome.runtime,
        sendMessage: async (r: any) => {
          if (r.type === "init") {
            calls.push(r);
            return {
              ok: true,
              data: {
                page: {
                  kind: "document",
                  tabId: 1,
                  documentId: "d",
                  url: pageUrl,
                  revision: 0,
                },
                title: "Current Page",
                existing: [],
                similarExisting: [hashMismatchBm, trackingMismatchBm],
                recent: null,
                recentFolders: [folder],
                folderCount: 1,
              },
            };
          }
          if (r.type === "folder") {
            return { ok: true, data: folder };
          }
          if (r.type === "save") {
            calls.push(r);
            realSaveResult = await mutations.save(r.input);
            return { ok: true, data: realSaveResult };
          }
          return original(r);
        },
      },
    });

    mountPanel(document.body);
    await vi.waitFor(() =>
      expect(document.querySelectorAll(".similar-row")).toHaveLength(2),
    );
    const rows = document.querySelectorAll(".similar-row");
    // /post#two vs /post?utm_source=a#one is uneditable -> no edit button
    expect(rows[0]!.querySelector(".similar-item")).not.toBeNull();
    expect(rows[0]!.querySelector(".similar-edit-btn")).toBeNull();
    // /post?utm_source=b#one vs /post?utm_source=a#one shares cleaned URL -> edit button shown
    const editBtn =
      rows[1]!.querySelector<HTMLButtonElement>(".similar-edit-btn")!;
    expect(editBtn).not.toBeNull();

    editBtn.click();
    await vi.waitFor(() =>
      expect(document.querySelector(".footer .primary")!.textContent).toBe(
        "确认修改",
      ),
    );
    expect(document.querySelector(".url")!.textContent).toBe(
      "https://example.test/post#one",
    );
    // Clean URL toggle must be locked/hidden so user cannot revert to un-saveable page URL
    expect(
      document.querySelector<HTMLButtonElement>(".url-clean-btn")!.hidden,
    ).toBe(true);

    document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
    await vi.waitFor(() => expect(realSaveResult).toBeDefined());
    expect(realSaveResult.kind).toBe("saved");
    expect(nodes.get(trackingMismatchBm.id).url).toBe(
      "https://example.test/post#one",
    );

    // Direct confirmation: editing hash-mismatched bookmark against Mutations.save fails with conflict
    const rejected = await mutations.save({
      operationId: "op-hash-conflict",
      sessionId: "s",
      page: {
        kind: "document",
        tabId: 1,
        documentId: "d",
        url: pageUrl,
        revision: 0,
      },
      folderId: folder.id,
      title: hashMismatchBm.title,
      url: "https://example.test/post#one",
      target: {
        kind: "edit",
        expected: {
          id: hashMismatchBm.id,
          parentId: hashMismatchBm.parentId,
          title: hashMismatchBm.title,
          url: hashMismatchBm.url,
        },
      },
      feedback: { version: 1, selection: "existing" },
    });
    expect(rejected.kind).toBe("conflict");
  } finally {
    db.close();
    await db.delete();
  }
});

it("handles document-level Escape, avoids clicking fallback folders on 0-match search Enter, shows floating-launcher hint, and re-renders remaining existing bookmarks after removal", async () => {
  const closeSpy = vi.fn();
  vi.stubGlobal("close", closeSpy);
  const original = chrome.runtime.sendMessage;
  let existingList = [
    {
      id: "bm-1",
      parentId: "f",
      title: "Copy One",
      url: "https://example.test/",
      index: 0,
      path: "Dev",
    },
    {
      id: "bm-2",
      parentId: "f",
      title: "Copy Two",
      url: "https://example.test/",
      index: 1,
      path: "Dev",
    },
  ];
  vi.spyOn(chrome.runtime, "sendMessage").mockImplementation(
    async (request: any) => {
      if (request.type === "fallback-grant") {
        return { ok: true, data: { grant: "g", autoRecommend: false } };
      }
      if (request.type === "init") {
        return {
          ok: true,
          data: {
            page: {
              kind: "document",
              tabId: 1,
              documentId: "d",
              url: "https://example.test/",
              revision: 0,
            },
            title: "Example",
            existing: existingList,
            recent: null,
            pinnedFolders: [
              {
                id: "pin-1",
                parentId: "1",
                title: "Pinned",
                path: "Pinned",
                index: 0,
                canAddChildren: true,
                canModifySelf: true,
                revision: 1,
              },
            ],
            recentFolders: [],
            folderCount: 1,
            recommendationState: { enabled: true, excluded: false },
          },
        };
      }
      if (request.type === "search") {
        return { ok: true, data: [] };
      }
      if (request.type === "edit") {
        const hit = existingList.find((b) => b.id === request.bookmarkId)!;
        return {
          ok: true,
          data: {
            expected: {
              id: hit.id,
              parentId: hit.parentId,
              title: hit.title,
              url: hit.url,
            },
            folder: {
              id: "f",
              parentId: "1",
              title: "Dev",
              path: "Dev",
              index: 0,
              canAddChildren: true,
              canModifySelf: true,
              revision: 1,
            },
          },
        };
      }
      if (request.type === "remove-bookmark") {
        const removed = existingList.find(
          (b) => b.id === request.input.expected.id,
        )!;
        existingList = existingList.filter((b) => b.id !== removed.id);
        return {
          ok: true,
          data: { kind: "removed", removalId: "rem-1", removed },
        };
      }
      return original(request);
    },
  );

  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-card p")!.textContent,
    ).toContain("通过网页悬浮按钮打开"),
  );

  // Enter on a 0-match search must NOT accidentally click the pinned fallback folder.
  const search = document.querySelector<HTMLInputElement>(".search")!;
  search.value = "no-such-folder";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  search.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  await vi.waitFor(() =>
    expect(document.querySelector(".results .empty")).not.toBeNull(),
  );
  expect(document.querySelector(".selection")!.textContent).toContain(
    "尚未选择目录",
  );

  // Removing 1 of 2 existing bookmarks transitions cleanly into editing the remaining copy.
  const existingBtns = [
    ...document.querySelectorAll<HTMLButtonElement>(".results button.result"),
  ].filter((b) => b.textContent?.includes("Copy One"));
  existingBtns[0]!.click();
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLButtonElement>(".remove-bookmark-btn")!.hidden,
    ).toBe(false),
  );
  const removeBtn = document.querySelector<HTMLButtonElement>(
    ".remove-bookmark-btn",
  )!;
  removeBtn.click();
  removeBtn.click();
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLInputElement>("#title")!.value).toBe(
      "Copy Two",
    ),
  );
  expect(document.querySelector(".footer .primary")!.textContent).toBe(
    "确认修改",
  );

  // Escape works even when focus is on document.body outside .shell.
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(closeSpy).toHaveBeenCalledTimes(1);
});
