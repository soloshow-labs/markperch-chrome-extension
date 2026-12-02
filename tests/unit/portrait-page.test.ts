// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fetchSnippet } from "../../src/portraits/page";
import { setLanguage } from "../../src/i18n/core";
function supportPublicAddressSpace(userAgent = "Chrome/151.0.0.0") {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  vi.stubGlobal(
    "Request",
    class extends Request {
      readonly targetAddressSpace: string | undefined;
      constructor(
        input: RequestInfo | URL,
        init?: RequestInit & { targetAddressSpace?: string },
      ) {
        super(input, init);
        this.targetAddressSpace = init?.targetAddressSpace;
      }
    },
  );
}
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setLanguage("zh-CN");
  document.body.replaceChildren();
});
it("extracts public HTML without executing scripts, copying forms, credentials or redirects", async () => {
  supportPublicAddressSpace(
    "Mozilla/5.0 HeadlessChrome/158.0.0.0 Safari/537.36",
  );
  vi.stubGlobal("AbortSignal", {
    any: (signals: AbortSignal[]) => signals[0],
    timeout: () => new AbortController().signal,
  });
  const fetcher = vi.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(
        '<title>Title</title><script>window.secret=1</script><input value="PRIVATE"><article><h1>Training</h1><p>Public text about training models.</p></article>',
        { headers: { "content-type": "text/html" } },
      ),
  );
  const page = await fetchSnippet(
    "Stored",
    "https://example.com/page",
    new AbortController().signal,
    async () => true,
    fetcher,
  );
  expect(page.available).toBe(true);
  expect(page.text).toContain("training models");
  expect(page.text).not.toContain("PRIVATE");
  expect(page.text).not.toContain("window.secret");
  expect(fetcher.mock.calls[0]![1]).toMatchObject({
    targetAddressSpace: "public",
    credentials: "omit",
    redirect: "manual",
    referrerPolicy: "no-referrer",
  });
});

it("extracts meta and og:description for SPA pages with minimal body", async () => {
  supportPublicAddressSpace();
  vi.stubGlobal("AbortSignal", {
    any: (signals: AbortSignal[]) => signals[0],
    timeout: () => new AbortController().signal,
  });
  const fetcher = vi.fn(
    async () =>
      new Response(
        '<html><head><title>Acme</title><meta property="og:description" content="Collaborative API design workbench for engineering teams."></head><body><div id="root"></div></body></html>',
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  );
  const page = await fetchSnippet(
    "Stored",
    "https://acme.example/",
    new AbortController().signal,
    async () => true,
    fetcher,
  );
  expect(page.available).toBe(true);
  expect(page.text).toContain("Collaborative API design workbench");
});

it("follows permitted public redirects safely and blocks private, unpermitted, or excessive redirects", async () => {
  supportPublicAddressSpace();
  vi.stubGlobal("AbortSignal", {
    any: (signals: AbortSignal[]) => signals[0],
    timeout: () => new AbortController().signal,
  });
  const fetcher = vi.fn(async (url: RequestInfo | URL) => {
    const href = String(url);
    if (href === "http://docs.example/guide")
      return new Response(null, {
        status: 301,
        headers: { location: "https://docs.example/guide/" },
      });
    if (href === "https://docs.example/guide/")
      return new Response(
        "<article><p>Redirected public guide content.</p></article>",
        {
          headers: { "content-type": "text/html" },
        },
      );
    if (href === "https://evil.example/start")
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1:8080/admin" },
      });
    if (href.startsWith("https://loop.example/"))
      return new Response(null, {
        status: 302,
        headers: { location: "https://loop.example/next" },
      });
    return new Response("", { status: 404 });
  });
  const ok = await fetchSnippet(
    "Guide",
    "http://docs.example/guide",
    new AbortController().signal,
    async (origin) => origin.endsWith("docs.example"),
    fetcher,
  );
  expect(ok.available).toBe(true);
  expect(ok.text).toContain("Redirected public guide");
  const blocked = await fetchSnippet(
    "Guide",
    "http://docs.example/guide",
    new AbortController().signal,
    async (origin) => origin === "http://docs.example",
    fetcher,
  );
  expect(blocked.available).toBe(false);
  expect(
    fetcher.mock.calls.filter(
      ([u]) => String(u) === "https://docs.example/guide/",
    ),
  ).toHaveLength(1);

  const blockedPrivate = await fetchSnippet(
    "Evil",
    "https://evil.example/start",
    new AbortController().signal,
    async () => true,
    fetcher,
  );
  expect(blockedPrivate.available).toBe(false);
  expect(
    fetcher.mock.calls.some(([u]) => String(u).includes("127.0.0.1")),
  ).toBe(false);

  const blockedLoop = await fetchSnippet(
    "Loop",
    "https://loop.example/1",
    new AbortController().signal,
    async () => true,
    fetcher,
  );
  expect(blockedLoop.available).toBe(false);
});

it.each([149, 150, 151])(
  "uses title evidence only when Chrome %d cannot guarantee the destination",
  async (major) => {
    if (major < 151) supportPublicAddressSpace();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      `Chrome/${major}.0.0.0`,
    );
    const fetcher = vi.fn();
    const page = await fetchSnippet(
      "Saved title",
      "https://docs.example/guide",
      new AbortController().signal,
      async () => true,
      fetcher,
    );
    expect(page).toEqual({ title: "Saved title", text: "", available: false });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

it("keeps generation disabled when a saved model has no API key", async () => {
  vi.resetModules();
  const html = readFileSync("entrypoints/portraits/index.html", "utf8");
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
  const { Vault } = await import("../../src/credentials/vault");
  const { defaults } = await import("../../src/providers/config");
  const config = { ...defaults("text"), model: "synthetic-model", revision: 1 };
  vi.spyOn(Vault.prototype, "config").mockResolvedValue(config);
  vi.spyOn(Vault.prototype, "list").mockResolvedValue([
    { ...config, hasCredential: false },
  ]);
  const fetcher = vi.fn(async () => {
    throw new Error("Network blocked in test");
  });
  vi.stubGlobal("fetch", fetcher);
  await import("../../entrypoints/portraits/main");
  await vi.waitFor(() =>
    expect(document.querySelector("#state")!.textContent).toContain(
      "选择模型、填写 API Key 并保存",
    ),
  );
  expect(document.querySelector<HTMLButtonElement>("#start")!.disabled).toBe(
    true,
  );
  document.querySelector<HTMLButtonElement>("#refresh")!.click();
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLButtonElement>("#start")!.disabled).toBe(
      true,
    ),
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it("imports per-page CSS modules in cascade order instead of the aggregate stylesheet (I1)", () => {
  const source = readFileSync("entrypoints/portraits/main.ts", "utf8");
  const tokensIdx = source.indexOf('../../src/ui/styles/tokens.css"');
  const baseIdx = source.indexOf('../../src/ui/styles/base.css"');
  const portraitsIdx = source.indexOf('../../src/ui/styles/portraits.css"');
  expect(tokensIdx).toBeGreaterThan(-1);
  expect(baseIdx).toBeGreaterThan(tokensIdx);
  expect(portraitsIdx).toBeGreaterThan(baseIdx);
  expect(source).not.toContain('../../src/ui/styles.css"');
  expect(source).not.toContain("panel.css");
  expect(source).not.toContain("options.css");
});

it("disables generation when independent text model config is missing (I2)", async () => {
  vi.resetModules();
  const html = readFileSync("entrypoints/portraits/index.html", "utf8");
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
  const { Vault } = await import("../../src/credentials/vault");
  vi.spyOn(Vault.prototype, "config").mockResolvedValue(undefined);
  vi.spyOn(Vault.prototype, "list").mockResolvedValue([]);
  await import("../../entrypoints/portraits/main");
  await vi.waitFor(() =>
    expect(document.querySelector("#state")!.textContent).toContain("网页分析"),
  );
  expect(document.querySelector<HTMLButtonElement>("#start")!.disabled).toBe(
    true,
  );
});

it("groups bookmarks once and passes neighborContext in snapshot(), shows all non-empty folders on first open, and omits empty portrait lines (I3, I4)", async () => {
  vi.resetModules();
  const { Database } = await import("../../src/storage/database");
  const { CredentialDatabase, Vault } =
    await import("../../src/credentials/vault");
  const { createWriteCoordinator } =
    await import("../../src/bookmarks/write-coordinator");
  const { modelRevision } = await import("../../src/providers/config");
  const evidence = await import("../../src/portraits/evidence");
  const db = new Database();
  const credentials = new CredentialDatabase();
  const vault = new Vault(credentials, createWriteCoordinator());
  try {
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://models.example/v1",
      model: "synthetic-text",
      secret: "synthetic-secret",
      expectedRevision: 0,
    });
    const config = (await vault.config("text"))!;
    const rev = modelRevision(config);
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
        title: "开发工具",
        path: "书签栏 / 开发工具",
        index: 0,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
      {
        id: "f2",
        parentId: "root",
        title: "设计灵感",
        path: "书签栏 / 设计灵感",
        index: 1,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
      {
        id: "f3",
        parentId: "root",
        title: "空目录",
        path: "书签栏 / 空目录",
        index: 2,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
    ];
    const bookmarks = [
      {
        id: "b1",
        parentId: "f1",
        title: "Vitest Docs",
        url: "https://vitest.dev/guide/",
        index: 0,
      },
      {
        id: "b2",
        parentId: "f2",
        title: "Figma UI Kit",
        url: "https://figma.com/community",
        index: 0,
      },
    ];
    await db.folders.bulkPut(folders);
    await db.bookmarks.bulkPut(bookmarks);
    await db.meta.put({ key: "treeRevision", value: 1 });
    const f2Input = await evidence.portraitInput(
      folders[2]!,
      folders,
      [bookmarks[1]!],
      [],
      rev,
      [],
      {
        bookmarksByFolder: new Map([
          ["f1", [bookmarks[0]!]],
          ["f2", [bookmarks[1]!]],
        ]),
      },
    );
    await db.portraits.put({
      folderId: "f2",
      sourceHash: f2Input.sourceHash,
      structuralHash: f2Input.structuralHash,
      neighborHash: f2Input.neighborHash,
      baselineBookmarkIds: f2Input.bookmarkIds,
      modelRevision: rev,
      status: "ready",
      step: 1,
      titleCount: 1,
      pagesRead: 1,
      pagesAvailable: 1,
      updatedAt: Date.now(),
      portrait: {
        purpose: "设计资源与界面灵感",
        includes: ["Figma 组件"],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
      usage: { requests: 1, measured: 1, input: 10, output: 5 },
    });

    vi.stubGlobal("chrome", {
      permissions: { contains: async () => true },
      storage: {
        local: {
          get: async () => ({
            language: "zh-CN",
            recommendationSettings: {
              enabled: true,
              semanticEnabled: false,
              excludedOrigins: [],
              ignoredFolderIds: [],
              revision: 1,
            },
          }),
        },
      },
    });
    const spy = vi.spyOn(evidence, "portraitInput");
    const html = readFileSync("entrypoints/portraits/index.html", "utf8");
    document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
    await import("../../entrypoints/portraits/main");

    await vi.waitFor(() =>
      expect(
        document.querySelectorAll("#results > details.portrait-card").length,
      ).toBe(2),
    );
    expect(spy).toHaveBeenCalledTimes(3);
    for (const call of spy.mock.calls) {
      const ctx = call[6];
      expect(ctx?.bookmarksByFolder?.get("f1")).toHaveLength(1);
      expect(ctx?.bookmarksByFolder?.get("f2")).toHaveLength(1);
    }
    const f1InputResult = await spy.mock.results.find(
      (_, i) => spy.mock.calls[i]![0].id === "f1",
    )!.value;
    expect(f1InputResult.neighbors.join("\n")).toContain(
      "设计灵感 [examples: Figma UI Kit]",
    );

    const cards = Array.from(
      document.querySelectorAll<HTMLDetailsElement>(
        "#results > details.portrait-card",
      ),
    );
    const f1Card = cards.find((c) => c.dataset.folderId === "f1")!;
    const f2Card = cards.find((c) => c.dataset.folderId === "f2")!;
    expect(f1Card.querySelector("summary")!.textContent).toContain("待生成");
    const f2Body = f2Card.querySelector(".portrait-body")!.textContent!;
    expect(f2Body).toContain("用途：设计资源与界面灵感");
    expect(f2Body).toContain("收录：Figma 组件");
    expect(f2Body).not.toContain("不收录：");
    expect(f2Body).not.toContain("相邻目录区别：");
    expect(f2Body).not.toContain("资料不足");
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    await db.delete();
    await credentials.delete();
  }
});

it("displays soft-stale badge under soft freshness, hard-invalidates under strict freshness, and persists manual edit hashes + portrait-notify (I5, I7)", async () => {
  vi.resetModules();
  const { Database } = await import("../../src/storage/database");
  const { CredentialDatabase, Vault } =
    await import("../../src/credentials/vault");
  const { createWriteCoordinator } =
    await import("../../src/bookmarks/write-coordinator");
  const { modelRevision } = await import("../../src/providers/config");
  const { portraitInput } = await import("../../src/portraits/evidence");
  const db = new Database();
  const credentials = new CredentialDatabase();
  const vault = new Vault(credentials, createWriteCoordinator());
  try {
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://models.example/v1",
      model: "synthetic-text",
      secret: "synthetic-secret",
      expectedRevision: 0,
    });
    const config = (await vault.config("text"))!;
    const rev = modelRevision(config);
    const folder = {
      id: "f1",
      parentId: "0",
      title: "工程",
      path: "书签栏 / 工程",
      index: 0,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    };
    const initialBookmarks = Array.from({ length: 10 }, (_, idx) => ({
      id: `b${idx + 1}`,
      parentId: "f1",
      title: `Article ${idx + 1}`,
      url: `https://example.com/${idx + 1}`,
      index: idx,
    }));
    const baselineInput = await portraitInput(
      folder,
      [folder],
      initialBookmarks,
      [],
      rev,
      [],
    );
    const updatedBookmarks = [
      ...initialBookmarks,
      {
        id: "b11",
        parentId: "f1",
        title: "Article 11",
        url: "https://example.com/11",
        index: 10,
      },
    ];
    await db.folders.put(folder);
    await db.bookmarks.bulkPut(updatedBookmarks);
    await db.meta.put({ key: "treeRevision", value: 2 });
    await db.portraits.put({
      folderId: "f1",
      sourceHash: baselineInput.sourceHash,
      structuralHash: baselineInput.structuralHash,
      baselineBookmarkIds: baselineInput.bookmarkIds,
      modelRevision: rev,
      status: "ready",
      step: 1,
      titleCount: 10,
      pagesRead: 10,
      pagesAvailable: 8,
      updatedAt: Date.now() - 1000,
      errorCode: "auth",
      errorReason: "text-output-limit",
      expansionSkipped: "no-new-content",
      portrait: {
        purpose: "软件工程文档",
        includes: ["架构"],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
      usage: { requests: 1, measured: 1, input: 100, output: 50 },
    });

    const settings: Record<string, unknown> = {
      enabled: true,
      semanticEnabled: false,
      excludedOrigins: [],
      ignoredFolderIds: [],
      revision: 1,
    };
    const sentMessages: unknown[] = [];
    vi.stubGlobal("chrome", {
      permissions: { contains: async () => true },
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
          sentMessages.push(msg);
          return { ok: true };
        },
      },
    });

    const html = readFileSync("entrypoints/portraits/index.html", "utf8");
    document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
    await import("../../entrypoints/portraits/main");

    await vi.waitFor(() =>
      expect(document.querySelector(".portrait-stale-badge")?.textContent).toBe(
        "略有变化 · 沿用中（可按需刷新）",
      ),
    );
    expect(
      document.querySelector(".portrait-card-title")!.textContent,
    ).toContain("已生成");
    expect(document.querySelector("#state")!.textContent).toContain(
      "说明可用 1 个，待生成或更新 0 个",
    );

    // Switch to strict mode and refresh: soft-stale becomes invalid
    settings.portraitFreshness = "strict";
    settings.revision = 2;
    document.querySelector<HTMLButtonElement>("#refresh")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector("#state")!.textContent).toContain(
        "说明可用 0 个，待生成或更新 1 个",
      ),
    );
    expect(document.querySelector(".portrait-stale-badge")).toBeNull();
    expect(
      document.querySelector(".portrait-card-title")!.textContent,
    ).toContain("待更新 / 未完成");

    // Switch back to soft mode, then manually edit and save
    settings.portraitFreshness = "soft";
    settings.revision = 3;
    document.querySelector<HTMLButtonElement>("#refresh")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector(".portrait-stale-badge")).not.toBeNull(),
    );

    const card = document.querySelector<HTMLDetailsElement>(
      "#results > details.portrait-card",
    )!;
    const editBtn = Array.from(card.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("编辑用途说明"),
    )!;
    editBtn.click();
    const textarea = card.querySelector<HTMLTextAreaElement>(
      ".portrait-edit-form textarea",
    )!;
    textarea.value = "更新后的工程实践目录";
    const saveBtn = Array.from(
      card.querySelectorAll<HTMLButtonElement>(".portrait-edit-form button"),
    ).find((b) => b.textContent === "保存说明")!;
    saveBtn.click();

    await vi.waitFor(() =>
      expect(document.querySelector(".portrait-stale-badge")).toBeNull(),
    );
    const saved = (await db.portraits.get("f1"))!;
    const currentInput = await portraitInput(
      folder,
      [folder],
      updatedBookmarks,
      [],
      rev,
      [],
    );
    expect(saved.status).toBe("ready");
    expect(saved.sourceHash).toBe(currentInput.sourceHash);
    expect(saved.structuralHash).toBe(currentInput.structuralHash);
    expect(saved.baselineBookmarkIds).toEqual(currentInput.bookmarkIds);
    expect(saved.titleCount).toBe(currentInput.titles.length);
    expect(saved.errorCode).toBeUndefined();
    expect(saved.errorReason).toBeUndefined();
    expect(saved.expansionSkipped).toBeUndefined();
    expect(sentMessages).toContainEqual({
      type: "portrait-notify",
      folderId: "f1",
    });

    // Manual edit also succeeds when chrome.runtime.sendMessage is absent
    vi.stubGlobal("chrome", {
      permissions: { contains: async () => true },
      storage: {
        local: {
          get: async () => ({
            language: "zh-CN",
            recommendationSettings: settings,
          }),
        },
      },
    });
    editBtn.click();
    textarea.value = "无 runtime 也能保存";
    saveBtn.click();
    await vi.waitFor(async () =>
      expect((await db.portraits.get("f1"))?.portrait?.purpose).toBe(
        "无 runtime 也能保存",
      ),
    );
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    await db.delete();
    await credentials.delete();
  }
});

it("displays conflict error on #refresh without disabling #start or showing setup prompt", async () => {
  vi.resetModules();
  const { Database } = await import("../../src/storage/database");
  const { CredentialDatabase, Vault } =
    await import("../../src/credentials/vault");
  const { createWriteCoordinator } =
    await import("../../src/bookmarks/write-coordinator");
  const evidence = await import("../../src/portraits/evidence");
  const db = new Database();
  const credentials = new CredentialDatabase();
  const vault = new Vault(credentials, createWriteCoordinator());
  try {
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://models.example/v1",
      model: "synthetic-text",
      secret: "synthetic-secret",
      expectedRevision: 0,
    });
    await db.folders.put({
      id: "f1",
      parentId: "0",
      title: "工程",
      path: "书签栏 / 工程",
      index: 0,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    });
    await db.bookmarks.put({
      id: "b1",
      parentId: "f1",
      title: "Doc",
      url: "https://example.com/doc",
      index: 0,
    });
    await db.meta.put({ key: "treeRevision", value: 1 });

    vi.stubGlobal("chrome", {
      permissions: { contains: async () => true },
      storage: {
        local: {
          get: async () => ({
            language: "zh-CN",
            recommendationSettings: {
              enabled: true,
              semanticEnabled: false,
              excludedOrigins: [],
              ignoredFolderIds: [],
              revision: 1,
            },
          }),
        },
      },
    });

    const originalPortraitInput = evidence.portraitInput;
    let calls = 0;
    let refreshEntered = false;
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((r) => {
      releaseRefresh = r;
    });
    vi.spyOn(evidence, "portraitInput").mockImplementation(async (...args) => {
      calls++;
      if (calls === 2) {
        refreshEntered = true;
        await refreshGate;
      }
      return originalPortraitInput(...args);
    });

    const html = readFileSync("entrypoints/portraits/index.html", "utf8");
    document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
    await import("../../entrypoints/portraits/main");

    const start = document.getElementById("start") as HTMLButtonElement;
    const refresh = document.getElementById("refresh") as HTMLButtonElement;
    const state = document.getElementById("state")!;
    await vi.waitFor(() => expect(start.disabled).toBe(false));

    refresh.click();
    await vi.waitFor(() => expect(refreshEntered).toBe(true));
    await db.meta.put({ key: "treeRevision", value: 2 });
    releaseRefresh();

    await vi.waitFor(() =>
      expect(state.textContent).toContain("配置已被其他窗口修改"),
    );
    expect(state.textContent).not.toContain("网页分析");
    expect(start.disabled).toBe(false);
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    await db.delete();
    await credentials.delete();
  }
});

it("excludes neighbor portrait purpose invalidated by excludedOrigins and falls back to filtered neighbor bookmarks", async () => {
  vi.resetModules();
  const { Database } = await import("../../src/storage/database");
  const { CredentialDatabase, Vault } =
    await import("../../src/credentials/vault");
  const { createWriteCoordinator } =
    await import("../../src/bookmarks/write-coordinator");
  const { modelRevision } = await import("../../src/providers/config");
  const evidence = await import("../../src/portraits/evidence");
  const db = new Database();
  const credentials = new CredentialDatabase();
  const vault = new Vault(credentials, createWriteCoordinator());
  try {
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://models.example/v1",
      model: "synthetic-text",
      secret: "synthetic-secret",
      expectedRevision: 0,
    });
    const config = (await vault.config("text"))!;
    const rev = modelRevision(config);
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
        title: "开发工具",
        path: "书签栏 / 开发工具",
        index: 0,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
      {
        id: "f2",
        parentId: "root",
        title: "混合邻目录",
        path: "书签栏 / 混合邻目录",
        index: 1,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
      {
        id: "f3",
        parentId: "root",
        title: "全排除邻目录",
        path: "书签栏 / 全排除邻目录",
        index: 2,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
    ];
    const bookmarks = [
      {
        id: "b1",
        parentId: "f1",
        title: "Vitest Docs",
        url: "https://vitest.dev/guide/",
        index: 0,
      },
      {
        id: "b2-secret",
        parentId: "f2",
        title: "SecretCorp Internal Spec",
        url: "https://secret.example/spec",
        index: 0,
      },
      {
        id: "b2-public",
        parentId: "f2",
        title: "Public Design Guide",
        url: "https://public.example/guide",
        index: 1,
      },
      {
        id: "b3-secret",
        parentId: "f3",
        title: "SecretCorp Finance Ledger",
        url: "https://secret.example/ledger",
        index: 0,
      },
    ];
    await db.folders.bulkPut(folders);
    await db.bookmarks.bulkPut(bookmarks);
    await db.meta.put({ key: "treeRevision", value: 1 });

    // Generate portraits for f2 and f3 BEFORE https://secret.example is excluded.
    const f2Old = await evidence.portraitInput(
      folders[2]!,
      folders,
      bookmarks.filter((b) => b.parentId === "f2"),
      [],
      rev,
      [],
    );
    const f3Old = await evidence.portraitInput(
      folders[3]!,
      folders,
      bookmarks.filter((b) => b.parentId === "f3"),
      [],
      rev,
      [],
    );
    await db.portraits.bulkPut([
      {
        folderId: "f2",
        sourceHash: f2Old.sourceHash,
        structuralHash: f2Old.structuralHash,
        baselineBookmarkIds: f2Old.bookmarkIds,
        modelRevision: rev,
        status: "ready",
        step: 1,
        titleCount: 2,
        pagesRead: 2,
        pagesAvailable: 2,
        updatedAt: Date.now(),
        portrait: {
          purpose: "SecretCorp 内部设计与公开文档",
          includes: ["SecretCorp"],
          excludes: [],
          distinctions: [],
          needsMore: false,
        },
        usage: { requests: 1, measured: 1, input: 10, output: 5 },
      },
      {
        folderId: "f3",
        sourceHash: f3Old.sourceHash,
        structuralHash: f3Old.structuralHash,
        baselineBookmarkIds: f3Old.bookmarkIds,
        modelRevision: rev,
        status: "ready",
        step: 1,
        titleCount: 1,
        pagesRead: 1,
        pagesAvailable: 1,
        updatedAt: Date.now(),
        portrait: {
          purpose: "SecretCorp 绝密财务账本",
          includes: ["SecretCorp"],
          excludes: [],
          distinctions: [],
          needsMore: false,
        },
        usage: { requests: 1, measured: 1, input: 10, output: 5 },
      },
    ]);

    // Now user adds https://secret.example to AI excludedOrigins.
    vi.stubGlobal("chrome", {
      permissions: { contains: async () => true },
      storage: {
        local: {
          get: async () => ({
            language: "zh-CN",
            recommendationSettings: {
              enabled: true,
              semanticEnabled: false,
              excludedOrigins: ["https://secret.example"],
              ignoredFolderIds: [],
              portraitFreshness: "soft",
              revision: 2,
            },
          }),
        },
      },
    });
    const spy = vi.spyOn(evidence, "portraitInput");
    const html = readFileSync("entrypoints/portraits/index.html", "utf8");
    document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
    await import("../../entrypoints/portraits/main");

    await vi.waitFor(() =>
      expect(
        document.querySelectorAll("#results > details.portrait-card").length,
      ).toBe(2),
    );
    const f1Idx = spy.mock.calls.findIndex((call) => call[0].id === "f1");
    expect(f1Idx).toBeGreaterThanOrEqual(0);

    const f1InputResult = await spy.mock.results[f1Idx]!.value;
    const neighborText = f1InputResult.neighbors.join("\n");
    expect(neighborText).not.toContain("SecretCorp");
    expect(neighborText).toContain(
      "混合邻目录 [examples: Public Design Guide]",
    );
    expect(neighborText).toContain("书签栏 / 全排除邻目录");
    expect(neighborText).not.toContain("全排除邻目录 [");
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    await db.delete();
    await credentials.delete();
  }
});

it("keeps batch-generated sibling portraits valid in strict mode from empty DB, and marks A stale when B bookmarks change", async () => {
  vi.resetModules();
  const { Database } = await import("../../src/storage/database");
  const { CredentialDatabase, Vault } =
    await import("../../src/credentials/vault");
  const { createWriteCoordinator } =
    await import("../../src/bookmarks/write-coordinator");
  const { resolveCurrentPortraits } = await import("../../src/portraits/store");
  const db = new Database();
  const credentials = new CredentialDatabase();
  const vault = new Vault(credentials, createWriteCoordinator());
  try {
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://models.example/v1",
      model: "synthetic-text",
      secret: "fixture-only",
      expectedRevision: 0,
    });
    const textCfg = (await vault.config("text"))!;
    const folders = [
      {
        id: "r",
        parentId: "0",
        title: "书签栏",
        path: "书签栏",
        index: 0,
        canAddChildren: true,
        canModifySelf: false,
        revision: 1,
      },
      {
        id: "fA",
        parentId: "r",
        title: "目录A",
        path: "书签栏 / 目录A",
        index: 0,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
      {
        id: "fB",
        parentId: "r",
        title: "目录B",
        path: "书签栏 / 目录B",
        index: 1,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
    ];
    const bookmarks = [
      {
        id: "ba1",
        parentId: "fA",
        title: "Alpha Docs",
        url: "https://alpha.example/docs",
        index: 0,
      },
      {
        id: "bb1",
        parentId: "fB",
        title: "Figma UI Kit",
        url: "https://design.example/figma",
        index: 0,
      },
    ];
    await db.folders.bulkPut(folders);
    await db.bookmarks.bulkPut(bookmarks);
    await db.meta.put({ key: "treeRevision", value: 1 });

    const promptsSeen: string[] = [];
    vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
      if (String(url).startsWith("https://models.example/")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        promptsSeen.push(JSON.stringify(body.messages));
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    purpose: `生成说明 #${promptsSeen.length}`,
                    includes: ["样本"],
                    excludes: [],
                    distinctions: [],
                    needsMore: false,
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 30 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("<html><title>Page</title><p>Body</p></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    });

    vi.stubGlobal("chrome", {
      permissions: {
        contains: async () => true,
        request: async () => true,
      },
      storage: {
        local: {
          get: async () => ({
            language: "zh-CN",
            recommendationSettings: {
              enabled: true,
              semanticEnabled: false,
              excludedOrigins: [],
              ignoredFolderIds: [],
              portraitFreshness: "strict",
              revision: 1,
            },
          }),
        },
      },
      runtime: { sendMessage: async () => ({ ok: true }) },
    });
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (
          _name: unknown,
          _opts: unknown,
          callback: (lock: { name: unknown }) => Promise<void>,
        ) => callback({ name: _name }),
      },
    });

    const html = readFileSync("entrypoints/portraits/index.html", "utf8");
    document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
    await import("../../entrypoints/portraits/main");

    // Empty DB in strict mode: both A and B are pending.
    await vi.waitFor(() =>
      expect(document.querySelector("#state")!.textContent).toContain(
        "说明可用 0 个，待生成或更新 2 个",
      ),
    );

    // Batch-generate both A and B from empty DB.
    document.querySelector<HTMLButtonElement>("#start")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector("#state")!.textContent).toContain(
        "本次完成 2 个目录",
      ),
    );
    expect(promptsSeen).toHaveLength(2);

    // Refreshing portrait page in strict mode MUST show 2/2 usable, 0 pending!
    document.querySelector<HTMLButtonElement>("#refresh")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector("#state")!.textContent).toContain(
        "说明可用 2 个，待生成或更新 0 个",
      ),
    );

    // Recommendation-side strict resolution MUST also return both A and B!
    const resolvedStrict = await resolveCurrentPortraits(
      db,
      textCfg,
      [],
      [],
      "strict",
    );
    expect(resolvedStrict.value.has("fA")).toBe(true);
    expect(resolvedStrict.value.has("fB")).toBe(true);

    // Mutate neighbor B's bookmark from "Figma UI Kit" to "年度税务申报指南".
    await db.bookmarks.put({
      id: "bb1",
      parentId: "fB",
      title: "年度税务申报指南",
      url: "https://tax.example/filing",
      index: 0,
    });
    await db.meta.put({ key: "treeRevision", value: 2 });
    document.querySelector<HTMLButtonElement>("#refresh")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector("#state")!.textContent).toContain(
        "说明可用 0 个，待生成或更新 2 个",
      ),
    );
    const fACard = document.querySelector<HTMLDetailsElement>(
      '#results > details.portrait-card[data-folder-id="fA"]',
    )!;
    expect(fACard.querySelector(".portrait-card-title")!.textContent).toContain(
      "待更新 / 未完成",
    );

    // Re-running batch regenerates A with updated neighbor evidence "年度税务申报指南".
    promptsSeen.length = 0;
    document.querySelector<HTMLButtonElement>("#start")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector("#state")!.textContent).toContain(
        "本次完成 2 个目录",
      ),
    );
    expect(
      promptsSeen.some((p) => p.includes("目录B [examples: 年度税务申报指南]")),
    ).toBe(true);
    expect(promptsSeen.some((p) => p.includes("Figma UI Kit"))).toBe(false);
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    vi.unstubAllGlobals();
    await db.delete();
    await credentials.delete();
  }
});
