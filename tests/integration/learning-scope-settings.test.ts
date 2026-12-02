// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mountLearningScopeSettings } from "../../src/ui/learning-scope-settings";
import { parseRequest } from "../../src/contracts/messages";
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
it("searches full paths, inherits ignored subfolders and saves only IDs without starting any paid work", async () => {
  const folders = [
    { id: "parent", parentId: "root", path: "书签栏 / 私人" },
    { id: "child", parentId: "parent", path: "书签栏 / 私人 / 子目录" },
    { id: "other", parentId: "root", path: "书签栏 / 公共" },
  ];
  const calls: any[] = [];
  let settings = {
    enabled: true,
    excludedOrigins: [],
    ignoredFolderIds: [] as string[],
    revision: 4,
  };
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (request: any) => {
        calls.push(request);
        if (request.type === "learning-scope-set")
          settings = {
            ...settings,
            ignoredFolderIds: request.ignoredFolderIds,
            revision: 5,
          };
        return { ok: true, data: { folders, settings } };
      },
    },
  });
  mountLearningScopeSettings(document.body);
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLInputElement>('input[type="search"]')!
        .disabled,
    ).toBe(false),
  );
  const disclosure = document.querySelector<HTMLDetailsElement>(
    "details.learning-scope",
  );
  expect(disclosure).not.toBeNull();
  expect(disclosure!.classList.contains("settings-group")).toBe(true);
  expect(disclosure!.open).toBe(false);
  disclosure!.open = true;
  document.querySelector<HTMLInputElement>('input[value="parent"]')!.click();
  expect(disclosure!.querySelector("summary")!.textContent).toContain(
    "已选 1 个目录",
  );
  expect(
    document.querySelector<HTMLInputElement>('input[value="child"]')!.disabled,
  ).toBe(true);
  const search = document.querySelector<HTMLInputElement>(
    'input[type="search"]',
  )!;
  search.value = "子目录";
  search.dispatchEvent(new Event("input"));
  expect(document.querySelectorAll(".scope-folder-list label")).toHaveLength(1);
  [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent === "保存排除目录")!
    .click();
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("排除目录已保存"),
  );
  expect(calls.map((c) => c.type)).toEqual([
    "learning-scope-get",
    "learning-scope-set",
  ]);
  expect(calls[1]).toEqual({
    type: "learning-scope-set",
    ignoredFolderIds: ["parent"],
    expectedRevision: 4,
  });
  expect(parseRequest(calls[1])).not.toBeNull();
  expect(parseRequest({ ...calls[1], ignoredFolderIds: [""] })).toBeNull();
});
