// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { initializeLanguage } from "../../src/i18n";
import { setLanguage } from "../../src/i18n/core";
import { mountLanguageSettings } from "../../src/ui/language-settings";
import { mountPanel } from "../../src/ui/panel";

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  document.documentElement.lang = "zh-CN";
  setLanguage("zh-CN");
  vi.unstubAllGlobals();
});
it("translates annotated static UI and accessibility labels while leaving unmarked user text alone", async () => {
  document.body.innerHTML =
    '<h1 data-i18n="归签设置">归签设置</h1><input data-i18n-aria-label="网页标题"><p id="user">归签设置</p>';
  vi.stubGlobal("chrome", {
    storage: { local: { get: async () => ({ language: "en" }) } },
  });
  await initializeLanguage();
  expect(document.documentElement.lang).toBe("en");
  expect(document.querySelector("h1")!.textContent).toBe("MarkPerch settings");
  expect(document.querySelector("input")!.getAttribute("aria-label")).toBe(
    "Page title",
  );
  expect(document.querySelector("#user")!.textContent).toBe("归签设置");
});
it("applies a language only after a successful save and allows retry after failure", async () => {
  let fail = true;
  const set = vi.fn(async () => {
    if (fail) throw Error("storage");
  });
  const reload = vi.fn();
  vi.stubGlobal("chrome", { storage: { local: { set } } });
  mountLanguageSettings(document.body, reload);
  const select = document.querySelector("select")!;
  const apply = document.querySelector("button")!;
  expect(select.value).toBe("zh-CN");
  expect(apply.disabled).toBe(true);
  select.value = "en";
  select.dispatchEvent(new Event("change"));
  expect(set).not.toHaveBeenCalled();
  apply.click();
  await vi.waitFor(() => expect(apply.disabled).toBe(false));
  expect(reload).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("语言未保存");
  fail = false;
  apply.click();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(set).toHaveBeenLastCalledWith({ language: "en" });
});
it("saves a bookmark in English while preserving Chinese page and folder data", async () => {
  setLanguage("en");
  const folder = { id: "f", title: "AI 推荐", path: "书签栏 / AI 推荐" };
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      sendMessage: async (request: any) => {
        calls.push(request);
        const data =
          request.type === "fallback-grant"
            ? { grant: "g" }
            : request.type === "redeem"
              ? { sessionId: "s" }
              : request.type === "init" || request.type === "refresh"
                ? {
                    page: {
                      kind: "metadata",
                      tabId: 1,
                      url: "https://example.test/",
                      revision: 0,
                    },
                    title: "网页标题",
                    existing: [],
                    recent: null,
                    recentFolders: [folder],
                    folderCount: 1,
                  }
                : request.type === "save"
                  ? { kind: "saved", operationId: request.input.operationId }
                  : request.type === "recommendation-state"
                    ? { enabled: false, excluded: false }
                    : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector(".result")).not.toBeNull(),
  );
  expect(document.querySelector("h1")!.textContent).toBe(
    "Choose a bookmark folder",
  );
  expect(document.querySelector<HTMLInputElement>("#title")!.value).toBe(
    "网页标题",
  );
  expect(document.querySelector(".result .name")!.textContent).toBe("AI 推荐");
  document.querySelector<HTMLButtonElement>(".result")!.click();
  const save = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Save bookmark",
  )!;
  save.click();
  await vi.waitFor(() =>
    expect(calls.some((r) => r.type === "save")).toBe(true),
  );
  const sent = calls.find((r) => r.type === "save").input;
  expect(sent.title).toBe("网页标题");
  expect(sent.folderId).toBe("f");
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      "Saved. You can undo this action.",
    ),
  );
  expect(
    calls.some(
      (r) => r.type === "recommendation-start" || r.type === "ai-test",
    ),
  ).toBe(false);
});
