// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { indexHarness } from "../helpers/index-harness";
import { setLanguage } from "../../src/i18n/core";
import { mountAISettings } from "../../src/ui/settings";
import { Database } from "../../src/storage/database";
import { CredentialDatabase, Vault } from "../../src/credentials/vault";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
import { Providers } from "../../src/providers/client";
import { createTransport } from "../../src/providers/transport";
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  vi.useRealTimers();
  setLanguage("zh-CN");
  vi.unstubAllGlobals();
});
it.each(["zh-CN", "en"])(
  "shows live progress in %s and requests only the model host without a paid test",
  async (language) => {
    vi.resetModules();
    const h = await indexHarness();
    const db = new Database(),
      credentials = new CredentialDatabase();
    const vault = new Vault(credentials, createWriteCoordinator());
    try {
      await h.refresh();
      await db.folders.bulkPut(await h.db.folders.toArray());
      await db.bookmarks.bulkPut(await h.db.bookmarks.toArray());
      await db.meta.bulkPut(await h.db.meta.toArray());
      await vault.save({
        capability: "text",
        provider: "OpenAI",
        endpoint: "https://models.example/v1",
        model: "synthetic-text",
        secret: "synthetic-only-not-real",
        expectedRevision: 0,
      });
      let granted = false;
      let failModel = false;
      const calls: string[] = [];
      let releaseModel!: () => void;
      const modelWait = new Promise<void>((resolve) => {
        releaseModel = resolve;
      });
      const fetcher = vi.fn(async (url: any, init: any) => {
        expect(String(url)).toBe("https://models.example/v1/chat/completions");
        const body = JSON.parse(init.body);
        const isTest = JSON.stringify(body).includes("Reply with the word OK.");
        calls.push(isTest ? "connection-test" : "generation");
        if (!isTest) {
          if (failModel) return new Response("{}", { status: 401 });
          await modelWait;
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: isTest
                    ? "OK"
                    : JSON.stringify({
                        purpose: "测试目录用途",
                        includes: ["测试内容"],
                        excludes: [],
                        distinctions: [],
                        needsMore: true,
                      }),
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });
      vi.stubGlobal("fetch", fetcher);
      const permissions = {
        contains: vi.fn(
          async (r: any) =>
            granted && r.origins[0] === "https://models.example/*",
        ),
        request: vi.fn(async (r: any) => {
          expect(r.origins).toEqual(["https://models.example/*"]);
          return granted;
        }),
      };
      const providers = new Providers(
        createTransport(vault, async () => granted),
      );
      const settings = {
        enabled: true,
        semanticEnabled: false,
        excludedOrigins: [],
        ignoredFolderIds: [],
        revision: 1,
      };
      const sentRequests: unknown[] = [];
      vi.stubGlobal("chrome", {
        permissions,
        storage: {
          local: {
            get: async () => ({
              language,
              recommendationSettings: settings,
            }),
          },
        },
        runtime: {
          sendMessage: async (r: any) => {
            sentRequests.push(r);
            return {
              ok: true,
              data:
                r.type === "ai-get"
                  ? await vault.list()
                  : r.type === "index-status"
                    ? []
                    : r.type === "ai-test"
                      ? await providers.test(
                          (await vault.config(r.capability))!,
                        )
                      : settings,
            };
          },
        },
      });
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: {
          request: async (_name: any, _opts: any, callback: any) =>
            callback({ name: _name }),
        },
      });
      const html = readFileSync("entrypoints/portraits/index.html", "utf8");
      document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
      await import("../../entrypoints/portraits/main");
      const start = document.getElementById("start") as HTMLButtonElement;
      const state = document.getElementById("state")!;
      await vi.waitFor(() =>
        expect(start.disabled, state.textContent ?? "").toBe(false),
      );
      expect(
        document.querySelectorAll("#results > details.portrait-card").length,
      ).toBe(1);
      start.click();
      await vi.waitFor(() =>
        expect(state.textContent).toContain(
          language === "en" ? "Allow access" : "请先授予此服务地址的访问权限",
        ),
      );
      expect(fetcher).toHaveBeenCalledTimes(0);
      expect(permissions.request).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(start.disabled).toBe(false));
      granted = true;
      expect(fetcher).toHaveBeenCalledTimes(0);
      start.click();
      const progress = document.getElementById("progress")!;
      const timing = document.getElementById("timing")!;
      await vi.waitFor(() =>
        expect(progress.textContent).toContain(
          language === "en" ? "Waiting for the model" : "等待模型返回",
        ),
      );
      expect(timing.textContent).toContain(
        language === "en" ? "Completed 0/1" : "已完成 0/1",
      );
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 2500);
      await vi.waitFor(
        () =>
          expect(timing.textContent).toMatch(
            language === "en" ? /Elapsed [2-9] s/ : /已用 [2-9] 秒/,
          ),
        { timeout: 3000 },
      );
      (document.getElementById("refresh") as HTMLButtonElement).click();
      await vi.waitFor(() =>
        expect(progress.textContent).toContain(
          language === "en" ? "Waiting for the model" : "等待模型返回",
        ),
      );
      expect(start.disabled).toBe(true);
      releaseModel();
      await vi.waitFor(() =>
        expect(state.textContent).toContain(
          language === "en" ? "Finished 1 folder" : "本次完成 1 个目录",
        ),
      );
      expect(timing.textContent).toContain(
        language === "en" ? "Completed 1/1" : "已完成 1/1",
      );
      expect(progress.textContent).toBe("");
      vi.useRealTimers();
      const settledTiming = timing.textContent;
      await new Promise((resolve) => setTimeout(resolve, 1100));
      expect(timing.textContent).toBe(settledTiming);
      expect(calls).toEqual(["generation"]);
      const summary = document.querySelector("#results > details > summary")!;
      expect(summary.textContent).toContain(
        language === "en" ? "Generated · Review needed" : "已生成 · 需确认",
      );
      expect(summary.textContent).toContain(
        language === "en" ? "Page bodies 0/1" : "正文 0/1",
      );
      expect(document.getElementById("results")!.textContent).toContain(
        language === "en" ? "No usable page body" : "未读到可用正文",
      );
      expect(document.getElementById("results")!.textContent).not.toContain(
        "资料不足",
      );
      expect(document.getElementById("results")!.textContent).not.toContain(
        language === "en" ? "Excludes:" : "不收录：",
      );
      expect(document.getElementById("results")!.textContent).not.toContain(
        language === "en"
          ? "Differences from nearby folders:"
          : "相邻目录区别：",
      );
      expect(sentRequests).toContainEqual({ type: "portrait-notify" });
      expect((await db.portraits.toArray())[0]!.status).toBe("ready");
      const root = document.createElement("div");
      document.body.append(root);
      setLanguage(language);
      mountAISettings(root);
      const card = root.querySelector('[data-capability="text"]')!;
      const test = [...card.querySelectorAll("button")].find((b) =>
        b.textContent?.startsWith(
          language === "en" ? "Test connection" : "测试连接",
        ),
      )!;
      await vi.waitFor(() => expect(test.disabled).toBe(false));
      test.click();
      await vi.waitFor(() =>
        expect(card.textContent).toContain(
          language === "en" ? "Connection OK" : "连接正常",
        ),
      );
      expect(calls).toEqual(["generation", "connection-test"]);
      expect(permissions.request).toHaveBeenCalledTimes(3);
      await db.portraits.clear();
      failModel = true;
      start.click();
      await vi.waitFor(() =>
        expect(state.textContent).toContain(
          language === "en" ? "Authentication failed" : "认证失败",
        ),
      );
      expect(timing.textContent).toContain(
        language === "en" ? "Completed 0/1" : "已完成 0/1",
      );
      expect(progress.hidden).toBe(true);
      (document.getElementById("refresh") as HTMLButtonElement).click();
      await vi.waitFor(() =>
        expect(document.getElementById("results")!.textContent).toContain(
          language === "en" ? "Authentication failed" : "认证失败",
        ),
      );
      expect(document.getElementById("results")!.textContent).not.toContain(
        "：auth",
      );
    } finally {
      window.dispatchEvent(new Event("pagehide"));
      await db.delete();
      await credentials.delete();
      h.close();
    }
  },
);

it("incrementally patches cards during batch generation without resetting open state, skips soft-stale folders in batch, and refreshes on single-folder regen", async () => {
  vi.resetModules();
  const db = new Database();
  const credentials = new CredentialDatabase();
  const vault = new Vault(credentials, createWriteCoordinator());
  try {
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://models.example/v1",
      model: "synthetic-text",
      secret: "synthetic-only-not-real",
      expectedRevision: 0,
    });
    const folders = [
      {
        id: "root",
        parentId: "0",
        title: "书签栏",
        path: "书签栏",
        index: 0,
        canAddChildren: false,
        canModifySelf: false,
        revision: 1,
      },
      {
        id: "f1",
        parentId: "root",
        title: "目录一",
        path: "书签栏 / 目录一",
        index: 0,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
      {
        id: "f2",
        parentId: "root",
        title: "目录二",
        path: "书签栏 / 目录二",
        index: 1,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
    ];
    const f1Bookmarks = Array.from({ length: 10 }, (_, idx) => ({
      id: `b1-${idx}`,
      parentId: "f1",
      title: `Doc ${idx}`,
      url: `https://example.test/doc-${idx}`,
      index: idx,
    }));
    const f2Bookmarks = [
      {
        id: "b2-1",
        parentId: "f2",
        title: "Guide 1",
        url: "https://example.test/guide-1",
        index: 0,
      },
    ];
    await db.folders.bulkPut(folders);
    await db.bookmarks.bulkPut([...f1Bookmarks, ...f2Bookmarks]);
    await db.meta.put({ key: "treeRevision", value: 1 });

    let modelCalls = 0;
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const secondGate = new Promise<void>((r) => {
      releaseSecond = r;
    });
    const fetcher = vi.fn(async (url: any, init: any) => {
      if (!String(url).startsWith("https://models.example/")) {
        return new Response("", { status: 404 });
      }
      modelCalls++;
      const callIndex = modelCalls;
      if (callIndex === 1) await firstGate;
      else if (callIndex === 2) await secondGate;
      const bodyText = String(init.body);
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  purpose: bodyText.includes("目录一") ? "用途一" : "用途二",
                  includes: ["技术资料"],
                  excludes: [],
                  distinctions: [],
                  needsMore: false,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 6 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetcher);

    const sentRequests: unknown[] = [];
    const settings = {
      enabled: true,
      semanticEnabled: false,
      excludedOrigins: [],
      ignoredFolderIds: [],
      revision: 1,
    };
    vi.stubGlobal("chrome", {
      permissions: {
        contains: async (r: any) => r.origins[0] === "https://models.example/*",
        request: async () => true,
      },
      storage: {
        local: {
          get: async () => ({
            language: "zh-CN",
            recommendationSettings: settings,
          }),
        },
      },
      runtime: {
        sendMessage: async (msg: unknown) => {
          sentRequests.push(msg);
          return { ok: true };
        },
      },
    });
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (_name: any, _opts: any, callback: any) =>
          callback({ name: _name }),
      },
    });

    const html = readFileSync("entrypoints/portraits/index.html", "utf8");
    document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
    await import("../../entrypoints/portraits/main");

    const start = document.getElementById("start") as HTMLButtonElement;
    const state = document.getElementById("state")!;
    const results = document.getElementById("results")!;
    await vi.waitFor(() =>
      expect(start.disabled, state.textContent ?? "").toBe(false),
    );

    const cards = Array.from(
      results.querySelectorAll<HTMLDetailsElement>("details.portrait-card"),
    );
    expect(cards).toHaveLength(2);
    const card1Before = cards.find((c) => c.dataset.folderId === "f1")!;
    const card2Before = cards.find((c) => c.dataset.folderId === "f2")!;
    card2Before.open = true;

    const replaceSpy = vi.spyOn(results, "replaceChildren");
    start.click();

    await vi.waitFor(() => expect(modelCalls).toBe(1));
    releaseFirst();

    await vi.waitFor(() =>
      expect(
        card1Before.querySelector(".portrait-card-title")!.textContent,
      ).toContain("已生成"),
    );
    // Card 2 DOM node and open state stayed untouched while card 1 updated incrementally
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(
      results.querySelector('details.portrait-card[data-folder-id="f2"]'),
    ).toBe(card2Before);
    expect(card2Before.open).toBe(true);

    await vi.waitFor(() => expect(modelCalls).toBe(2));
    releaseSecond();

    await vi.waitFor(() =>
      expect(state.textContent).toContain("本次完成 2 个目录"),
    );
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(card2Before.open).toBe(true);
    expect(sentRequests).toContainEqual({ type: "portrait-notify" });

    // Add 1 bookmark to 10-bookmark f1 -> soft-stale in default "soft" mode
    await db.bookmarks.put({
      id: "b1-extra",
      parentId: "f1",
      title: "Extra Doc",
      url: "https://example.test/extra",
      index: 10,
    });
    await db.meta.put({ key: "treeRevision", value: 2 });
    (document.getElementById("refresh") as HTMLButtonElement).click();

    await vi.waitFor(() =>
      expect(
        card1Before.querySelector(".portrait-stale-badge")?.textContent,
      ).toBe("略有变化 · 沿用中（可按需刷新）"),
    );

    // Batch run skips soft-stale folder f1 in "soft" mode
    const callsBeforeBatch = modelCalls;
    start.click();
    await vi.waitFor(() =>
      expect(state.textContent).toContain("本次完成 0 个目录"),
    );
    expect(modelCalls).toBe(callsBeforeBatch);

    // Single-folder regenerate refreshes soft-stale folder f1 on demand and notifies with folderId
    card1Before
      .querySelector<HTMLButtonElement>(".portrait-regen-btn")!
      .click();
    await vi.waitFor(() =>
      expect(state.textContent).toContain(
        "已重新生成“书签栏 / 目录一”的目录说明",
      ),
    );
    expect(modelCalls).toBe(callsBeforeBatch + 1);
    expect(card1Before.querySelector(".portrait-stale-badge")).toBeNull();
    expect(sentRequests).toContainEqual({
      type: "portrait-notify",
      folderId: "f1",
    });
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    await db.delete();
    await credentials.delete();
  }
});

it("keeps completed card and usage intact when mid-run #refresh snapshot resolves after updateBatchCard (I6b)", async () => {
  vi.resetModules();
  const db = new Database();
  const credentials = new CredentialDatabase();
  const vault = new Vault(credentials, createWriteCoordinator());
  try {
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://models.example/v1",
      model: "synthetic-text",
      secret: "synthetic-only-not-real",
      expectedRevision: 0,
    });
    const folder = {
      id: "f1",
      parentId: "0",
      title: "A",
      path: "书签栏 / A",
      index: 0,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    };
    const bookmark = {
      id: "b1",
      parentId: "f1",
      title: "Doc A",
      url: "https://example.test/a",
      index: 0,
    };
    await db.folders.put(folder);
    await db.bookmarks.put(bookmark);
    await db.meta.put({ key: "treeRevision", value: 1 });

    let releaseModel!: () => void;
    const modelGate = new Promise<void>((r) => {
      releaseModel = r;
    });
    let modelEntered = false;
    const fetcher = vi.fn(async (url: any) => {
      if (!String(url).startsWith("https://models.example/")) {
        return new Response("", { status: 404 });
      }
      modelEntered = true;
      await modelGate;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  purpose: "FreshPurpose",
                  includes: ["核心资料"],
                  excludes: [],
                  distinctions: [],
                  needsMore: false,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 15, completion_tokens: 7 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetcher);

    const evidence = await import("../../src/portraits/evidence");
    const originalPortraitInput = evidence.portraitInput;
    let portraitCalls = 0;
    let refreshEntered = false;
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((r) => {
      releaseRefresh = r;
    });
    vi.spyOn(evidence, "portraitInput").mockImplementation(async (...args) => {
      portraitCalls++;
      if (portraitCalls === 3) {
        refreshEntered = true;
        await refreshGate;
      }
      return originalPortraitInput(...args);
    });

    let storageGets = 0;
    vi.stubGlobal("chrome", {
      permissions: {
        contains: async (r: any) => r.origins[0] === "https://models.example/*",
        request: async () => true,
      },
      storage: {
        local: {
          get: async () => {
            storageGets++;
            return {
              language: "zh-CN",
              recommendationSettings: {
                enabled: true,
                semanticEnabled: false,
                excludedOrigins: [],
                ignoredFolderIds: [],
                revision: 1,
              },
            };
          },
        },
      },
      runtime: {
        sendMessage: async () => ({ ok: true }),
      },
    });
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (_name: any, _opts: any, callback: any) =>
          callback({ name: _name }),
      },
    });

    const html = readFileSync("entrypoints/portraits/index.html", "utf8");
    document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
    await import("../../entrypoints/portraits/main");

    const start = document.getElementById("start") as HTMLButtonElement;
    const refresh = document.getElementById("refresh") as HTMLButtonElement;
    const state = document.getElementById("state")!;
    const usage = document.getElementById("usage")!;
    const results = document.getElementById("results")!;

    await vi.waitFor(() => expect(start.disabled).toBe(false));
    expect(portraitCalls).toBe(1);

    start.click();
    await vi.waitFor(() => expect(modelEntered).toBe(true));
    expect(portraitCalls).toBe(2);

    // Trigger #refresh mid-run; snapshot reads "requesting" then blocks on portraitInput call #3
    refresh.click();
    await vi.waitFor(() => expect(refreshEntered).toBe(true));

    // Complete buildPortrait + updateBatchCard + run() while #refresh snapshot is still pending
    releaseModel();
    await vi.waitFor(() =>
      expect(state.textContent).toContain("本次完成 1 个目录"),
    );
    expect(
      results.querySelector(".portrait-card-title")!.textContent,
    ).toContain("已生成");
    expect(usage.textContent).toContain("输入 15 / 输出 7");

    // Now let the stale #refresh snapshot finish and verify it re-reads fresh records
    const getsBeforeRelease = storageGets;
    releaseRefresh();
    await vi.waitFor(() =>
      expect(storageGets).toBeGreaterThan(getsBeforeRelease),
    );
    await new Promise((r) => setTimeout(r, 50));

    expect(
      results.querySelector(".portrait-card-title")!.textContent,
    ).toContain("已生成");
    expect(
      results.querySelector(".portrait-card-title")!.textContent,
    ).not.toContain("待更新 / 未完成");
    expect(results.querySelector(".portrait-body")!.textContent).toContain(
      "FreshPurpose",
    );
    expect(usage.textContent).toContain("输入 15 / 输出 7");
    expect(state.textContent).toContain("本次完成 1 个目录");
    expect(start.disabled).toBe(false);
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    await db.delete();
    await credentials.delete();
  }
});
