// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mountPanel } from "../../src/ui/panel";
const a = { id: "a", title: "原目录", path: "书签栏 / 原目录" };
const b = { id: "b", title: "手选目录", path: "书签栏 / 手选目录" };
const bookmark = {
  id: "bookmark",
  parentId: "a",
  title: "原标题",
  url: "https://example.test/",
};
function fixture(existing = false) {
  document.body.replaceChildren();
  let listener: (event: unknown, sender: unknown) => void;
  let folders = [a, b];
  let handler: ((r: any) => Promise<any>) | undefined;
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: {
        addListener(fn: typeof listener) {
          listener = fn;
        },
      },
      async sendMessage(r: any) {
        calls.push(r);
        if (handler) {
          const response = await handler(r);
          if (response !== undefined) return response;
        }
        const data =
          r.type === "fallback-grant"
            ? { grant: "g" }
            : r.type === "redeem"
              ? { sessionId: "s" }
              : r.type === "init" || r.type === "refresh"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      revision: 0,
                      url: bookmark.url,
                    },
                    title: "页面标题",
                    existing: existing ? [bookmark] : [],
                    recent: null,
                    recentFolders: folders,
                    folderCount: folders.length,
                  }
                : r.type === "edit"
                  ? { expected: bookmark, folder: a }
                  : r.type === "folder"
                    ? (folders.find((f) => f.id === r.folderId) ?? null)
                    : r.type === "recent-folders"
                      ? folders
                      : r.type === "children"
                        ? {
                            items: folders.map((f) => ({
                              ...f,
                              hasChildren: true,
                            })),
                            more: false,
                          }
                        : r.type === "search"
                          ? [{ ...b, folderId: b.id }]
                          : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  return {
    calls,
    change(next: typeof folders) {
      folders = next;
    },
    emit() {
      listener({ type: "tree-changed" }, { id: "test" });
    },
    intercept(fn: typeof handler) {
      handler = fn;
    },
  };
}
function click(text: string) {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((b) => b.textContent?.includes(text));
  expect(button).toBeDefined();
  button!.click();
}
const selection = () => document.querySelector(".selection")!.textContent;
const save = () =>
  document.querySelector<HTMLButtonElement>(".footer .primary")!;
const rows = () =>
  [...document.querySelectorAll(".tree-row .name")].map((n) => n.textContent);
afterEach(() => vi.unstubAllGlobals());

it.each(["missing", "lookup-error"])(
  "reconnect does not replace a lost manual choice with the original folder: %s",
  async (failure) => {
    const h = fixture(true);
    await vi.waitFor(() => expect(selection()).toContain(a.title));
    click(b.title);
    const title = document.querySelector<HTMLInputElement>("#title")!;
    title.value = "未保存的标题";
    h.change([a]);
    if (failure === "lookup-error")
      h.intercept(async (r) =>
        r.type === "folder" ? { ok: false, error: "目录读取失败" } : undefined,
      );
    click("重新连接");
    await vi.waitFor(() =>
      expect(h.calls.filter((r) => r.type === "folder")).toHaveLength(1),
    );
    await vi.waitFor(() => expect(save().disabled).toBe(true));
    expect(document.querySelector(".selection strong")).toBeNull();
    expect(title.value).toBe("未保存的标题");
    expect(h.calls.filter((r) => r.type === "edit")).toHaveLength(1);
    expect(h.calls.some((r) => r.type === "save")).toBe(false);
  },
);

it("refreshes recent folders without discarding the draft", async () => {
  const h = fixture();
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  click(b.title);
  const title = document.querySelector<HTMLInputElement>("#title")!;
  title.value = "草稿";
  h.change([{ ...b, title: "新名称", path: "新路径 / 新名称" }]);
  h.emit();
  await vi.waitFor(() => expect(selection()).toContain("新路径"));
  await vi.waitFor(() =>
    expect(document.querySelector(".result .name")?.textContent).toBe("新名称"),
  );
  expect(document.querySelectorAll(".result")).toHaveLength(1);
  expect(title.value).toBe("草稿");
  expect(
    h.calls.filter((r) => r.type === "init" || r.type === "refresh"),
  ).toHaveLength(1);
});

it("refreshes the current tree branch and ignores a late tree response after search", async () => {
  const h = fixture();
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  click("浏览目录树");
  await vi.waitFor(() => expect(rows()).toEqual([a.title, b.title]));
  document.querySelector<HTMLButtonElement>(".expand")!.click();
  await vi.waitFor(() =>
    expect(h.calls.filter((r) => r.type === "children").at(-1)?.parentId).toBe(
      "a",
    ),
  );
  h.change([{ ...b, title: "更名" }]);
  h.emit();
  await vi.waitFor(() => expect(rows()).toEqual(["更名"]));
  expect(h.calls.filter((r) => r.type === "children").at(-1)?.parentId).toBe(
    "a",
  );
  let resolve!: (value: any) => void;
  h.intercept(async (r) =>
    r.type === "children"
      ? new Promise((done) => {
          resolve = done;
        })
      : undefined,
  );
  h.emit();
  await vi.waitFor(() => expect(resolve).toBeDefined());
  const search = document.querySelector<HTMLInputElement>(".search")!;
  search.value = "手选";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() =>
    expect(document.querySelector(".result .name")?.textContent).toBe(b.title),
  );
  resolve({ ok: true, data: { items: [a], more: false } });
  await new Promise((done) => setTimeout(done, 0));
  expect(document.querySelector(".result .name")?.textContent).toBe(b.title);
  expect(rows()).toEqual([]);
});

it("refreshes every visible tree page after directory insertion", async () => {
  const h = fixture();
  let items = Array.from({ length: 60 }, (_, i) => ({
    ...a,
    id: `f-${i}`,
    title: `目录-${i}`,
    hasChildren: false,
  }));
  h.intercept(async (r) =>
    r.type === "children"
      ? {
          ok: true,
          data: {
            items: items.slice(r.offset, r.offset + 50),
            more: items.length > r.offset + 50,
          },
        }
      : undefined,
  );
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  click("浏览目录树");
  await vi.waitFor(() => expect(rows()).toHaveLength(50));
  click("显示更多");
  await vi.waitFor(() => expect(rows()).toHaveLength(60));
  items = [
    { ...a, id: "inserted", title: "新增目录", hasChildren: false },
    ...items,
  ];
  h.emit();
  await vi.waitFor(() => expect(rows()).toHaveLength(61));
  expect(rows()).toEqual(items.map((f) => f.title));
});

it("keeps the latest selection metadata when change notifications overlap", async () => {
  const h = fixture();
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  click(b.title);
  const pending: ((value: unknown) => void)[] = [];
  h.intercept(async (r) =>
    r.type === "folder"
      ? new Promise((resolve) => pending.push(resolve))
      : undefined,
  );
  h.emit();
  h.emit();
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[0]!({ ok: true, data: { ...b, title: "过时名称" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  pending[1]!({ ok: true, data: { ...b, title: "最新名称" } });
  await vi.waitFor(() => expect(selection()).toContain("最新名称"));
});

it("reconnect sends rebind: true and resets stale draft when the backend reports rebound: true", async () => {
  const h = fixture();
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  click(b.title);
  const title = document.querySelector<HTMLInputElement>("#title")!;
  title.value = "旧页面未保存标题";
  expect(save().disabled).toBe(false);

  h.intercept(async (r) => {
    if (r.type === "fallback-grant" && r.rebind === true) {
      return { ok: true, data: { grant: "g-rebound", rebound: true } };
    }
    if (r.type === "redeem" && r.grant === "g-rebound") {
      return { ok: true, data: { sessionId: "s-rebound" } };
    }
    if (r.type === "init" && r.sessionId === "s-rebound") {
      return {
        ok: true,
        data: {
          page: {
            kind: "document",
            tabId: 1,
            documentId: "d-new",
            revision: 0,
            url: "https://example.test/next",
          },
          title: "新页面标题",
          existing: [],
          recent: null,
          recentFolders: [a, b],
          folderCount: 2,
        },
      };
    }
    return undefined;
  });

  click("重新连接");

  await vi.waitFor(() => expect(title.value).toBe("新页面标题"));
  expect(
    h.calls.some((r) => r.type === "fallback-grant" && r.rebind === true),
  ).toBe(true);
  expect(save().disabled).toBe(true);
  expect(document.querySelector(".selection strong")).toBeNull();
});
