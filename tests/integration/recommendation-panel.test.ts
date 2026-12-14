// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mountPanel } from "../../src/ui/panel";
import { feedbackKind } from "../../src/recommendation/save-feedback";
const manual = { id: "m", title: "手选目录", path: "书签栏 / 手选目录" };
const ai = { id: "a", title: "AI目录", path: "书签栏 / AI目录" };
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
async function fixture(
  existing = false,
  preference = false,
  diagnostics = false,
  successfulSave = false,
  autoCloseAfterSave?: boolean,
) {
  const calls: any[] = [];
  let ready = false;
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      openOptionsPage: vi.fn(),
      sendMessage: async (r: any) => {
        calls.push(r);
        const data =
          r.type === "fallback-grant"
            ? { grant: "g", autoRecommend: true }
            : r.type === "redeem"
              ? { sessionId: "s" }
              : r.type === "init" || r.type === "refresh"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      revision: 0,
                      url: "https://example.test/",
                    },
                    title: "title",
                    existing: existing
                      ? [
                          {
                            id: "b",
                            parentId: "m",
                            title: "old",
                            url: "https://example.test/",
                          },
                        ]
                      : [],
                    recent: null,
                    recentFolders: [manual],
                    folderCount: 2,
                    ...(typeof autoCloseAfterSave === "boolean"
                      ? { autoCloseAfterSave }
                      : {}),
                  }
                : r.type === "edit"
                  ? {
                      expected: {
                        id: "b",
                        parentId: "m",
                        title: "old",
                        url: "https://example.test/",
                      },
                      folder: manual,
                    }
                  : r.type === "recommendation-state"
                    ? { enabled: true, excluded: false }
                    : r.type === "recommendation-start"
                      ? { requestId: "r" }
                      : r.type === "recommendation-poll"
                        ? {
                            result: ready
                              ? {
                                  status: "complete",
                                  best: "a",
                                  alternatives: [],
                                  folders: [ai],
                                  local: [],
                                  timings: diagnostics ? { total: 1500 } : {},
                                  ...(diagnostics
                                    ? {
                                        usage: {
                                          input: 100,
                                          output: 5,
                                          requests: 2,
                                          measured: 2,
                                        },
                                      }
                                    : {}),
                                  ...(preference
                                    ? {
                                        preference: {
                                          matchedExamples: 2,
                                          supportedFolders: 1,
                                          applied: true,
                                        },
                                      }
                                    : {}),
                                }
                              : null,
                          }
                        : r.type === "save"
                          ? {
                              kind: successfulSave ? "saved" : "failed",
                              operationId: r.input.operationId,
                            }
                          : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(calls.some((c) => c.type === "recommendation-poll")).toBe(true),
  );
  return {
    calls,
    finish() {
      ready = true;
    },
  };
}
it("keeps manual selection while a late AI recommendation updates the list", async () => {
  const h = await fixture();
  [...document.querySelectorAll<HTMLButtonElement>(".result")]
    .find((b) => b.textContent?.includes("手选目录"))!
    .click();
  h.finish();
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-results")?.textContent,
    ).toContain("AI目录"),
  );
  expect(document.querySelector(".selection")?.textContent).toContain(
    "手选目录",
  );
  expect(h.calls.some((c) => c.type === "save")).toBe(false);
  expect(h.calls.filter((c) => c.type === "recommendation-start")).toHaveLength(
    1,
  );
});
it("automatically selects the best only for a new bookmark without manual selection", async () => {
  const h = await fixture();
  h.finish();
  await vi.waitFor(() =>
    expect(document.querySelector(".selection")?.textContent).toContain(
      "AI目录",
    ),
  );
  expect(h.calls.some((c) => c.type === "save")).toBe(false);
});
it("explains a local preference adjustment without automatically saving", async () => {
  const h = await fixture(false, true);
  h.finish();
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-card")?.textContent,
    ).toContain("已参考多次收藏确认调整首选（本地）"),
  );
  expect(document.querySelector(".selection")?.textContent).toContain("AI目录");
  expect(h.calls.some((c) => c.type === "save")).toBe(false);
});
it("preserves the original folder in edit mode despite late AI results", async () => {
  const h = await fixture(true);
  h.finish();
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-results")?.textContent,
    ).toContain("AI目录"),
  );
  expect(document.querySelector(".selection")?.textContent).toContain(
    "手选目录",
  );
});
it("cancel stops polling and repeated deep clicks cannot create duplicate requests", async () => {
  const h = await fixture();
  const deep = [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".recommendation-card button",
    ),
  ].find((b) => b.textContent === "深入分析")!;
  deep.click();
  deep.click();
  expect(h.calls.filter((c) => c.type === "recommendation-start")).toHaveLength(
    1,
  );
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".recommendation-card button",
    ),
  ]
    .find((b) => b.textContent === "取消分析")!
    .click();
  h.finish();
  await new Promise((resolve) => setTimeout(resolve, 550));
  expect(document.querySelector(".selection")?.textContent).not.toContain(
    "AI目录",
  );
  expect(h.calls.some((c) => c.type === "recommendation-cancel")).toBe(true);
});

it.each(["automatic", "same", "different", "existing"] as const)(
  "records %s selection provenance only when saving",
  async (mode) => {
    const h = await fixture(mode === "existing", true);
    h.finish();
    await vi.waitFor(() =>
      expect(
        document.querySelector(".recommendation-results")?.textContent,
      ).toContain("AI目录"),
    );
    if (mode === "different")
      [...document.querySelectorAll<HTMLButtonElement>(".result")]
        .find((b) => b.textContent?.includes("手选目录"))!
        .click();
    if (mode === "same")
      document
        .querySelector<HTMLButtonElement>(".recommendation-results .result")!
        .click();
    expect(h.calls.some((c) => c.type === "save")).toBe(false);
    const button =
      document.querySelector<HTMLButtonElement>(".footer .primary")!;
    button.click();
    await vi.waitFor(() =>
      expect(h.calls.filter((c) => c.type === "save")).toHaveLength(1),
    );
    const first = h.calls.find((c) => c.type === "save").input;
    expect(first.feedback).toMatchObject({
      version: 1,
      selection:
        mode === "automatic"
          ? "automatic"
          : mode === "existing"
            ? "existing"
            : "manual",
      recommendation: { best: "a", alternatives: [], preferenceApplied: true },
    });
    expect(feedbackKind(first)).toBe(
      mode === "different"
        ? "corrected"
        : mode === "existing"
          ? "retained"
          : "accepted",
    );
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    button.click();
    await vi.waitFor(() =>
      expect(h.calls.filter((c) => c.type === "save")).toHaveLength(2),
    );
    // Closing/cancelling the recommendation on save cannot mutate retry intent.
    expect(h.calls.filter((c) => c.type === "save")[1].input).toEqual(first);
  },
);

it("does not call a manual choice before a result arrives a correction", async () => {
  const h = await fixture();
  [...document.querySelectorAll<HTMLButtonElement>(".result")]
    .find((b) => b.textContent?.includes("手选目录"))!
    .click();
  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(h.calls.filter((c) => c.type === "save")).toHaveLength(1),
  );
  const input = h.calls.find((c) => c.type === "save").input;
  expect(input.feedback).toEqual({ version: 1, selection: "manual" });
  expect(feedbackKind(input)).toBe("manual");
});

it("keeps technical usage details folded without changing the recommendation or starting another request", async () => {
  const h = await fixture(false, false, true);
  h.finish();
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-results")?.textContent,
    ).toContain("AI目录"),
  );
  const detailsToggle = [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".rec-header-actions button",
    ),
  ].find((b) => b.textContent === "详情")!;
  expect(detailsToggle).toBeDefined();
  expect(detailsToggle.hidden).toBe(false);
  expect(detailsToggle.getAttribute("aria-expanded")).toBe("false");
  const detail = document.querySelector<HTMLElement>("#rec-diagnostics")!;
  expect(detail.hidden).toBe(true);
  expect(detail.textContent).toContain("105 tokens");
  expect(detail.textContent).toContain("1.5 秒");
  const state = document.querySelector(
    '.recommendation-card [aria-live="polite"]',
  )!;
  expect(state.textContent).not.toContain("tokens");
  detailsToggle.click();
  expect(detail.hidden).toBe(false);
  expect(detailsToggle.getAttribute("aria-expanded")).toBe("true");
  expect(h.calls.filter((c) => c.type === "recommendation-start")).toHaveLength(
    1,
  );
  expect(h.calls.some((c) => c.type === "save")).toBe(false);
});

it("puts the two service requirements next to deep analysis and labels paid retries", async () => {
  const h = await fixture();
  const deep = [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".rec-header-actions button",
    ),
  ].find((b) => b.textContent === "深入分析")!;
  expect(deep).toBeDefined();
  expect(deep.title).toContain("配置“AI 推荐”和“网页分析”");
  h.finish();
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-results")!.textContent,
    ).toContain("AI目录"),
  );
  const retryBtn = [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".rec-header-actions button",
    ),
  ].find((b) => b.textContent === "重试")!;
  expect(retryBtn).toBeDefined();
  expect(retryBtn.title).toBe("重新推荐（可能收费）");
  expect(h.calls.filter((c) => c.type === "recommendation-start")).toHaveLength(
    1,
  );
});

it("folds retry controls after success while keeping important result notes visible", async () => {
  const h = await fixture(false, false);
  h.finish();
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-results")!.textContent,
    ).toContain("AI目录"),
  );
  const card = document.querySelector(".recommendation-card")!;
  expect(card.querySelectorAll("details")).toHaveLength(0);
  const headerActions = card.querySelector(".rec-header .rec-header-actions")!;
  const labels = [
    ...headerActions.querySelectorAll<HTMLButtonElement>(
      "button:not([hidden])",
    ),
  ].map((b) => b.textContent);
  expect(labels).toContain("重试");
  expect(labels).toContain("深入分析");
  expect(card.querySelector<HTMLElement>('[aria-live="polite"]')!.hidden).toBe(
    true,
  );
  expect(h.calls.filter((c) => c.type === "recommendation-start")).toHaveLength(
    1,
  );
});

it("streams stage updates and final results via Port without polling when chrome.runtime.connect is available", async () => {
  let now = 100;
  vi.stubGlobal("performance", { now: () => now });
  const calls: any[] = [];
  let push!: (event: unknown) => void;
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      connect: vi.fn(() => ({
        onMessage: {
          addListener(fn: typeof push) {
            push = fn;
          },
        },
        onDisconnect: { addListener() {} },
        postMessage: vi.fn(),
        disconnect: vi.fn(),
      })),
      sendMessage: async (r: any) => {
        calls.push(r);
        if (r.type === "init") now += 1460;
        const data =
          r.type === "fallback-grant"
            ? { grant: "g", autoRecommend: true }
            : r.type === "redeem"
              ? { sessionId: "s" }
              : r.type === "init"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      revision: 0,
                      url: "https://example.test/",
                    },
                    title: "title",
                    existing: [],
                    recent: null,
                    recentFolders: [manual],
                    folderCount: 2,
                    recommendationState: { enabled: true, excluded: false },
                  }
                : r.type === "recommendation-start"
                  ? { requestId: "r-port" }
                  : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() => expect(push).toBeDefined());
  // Prefetched recommendationState skips the extra recommendation-state IPC.
  expect(calls.some((c) => c.type === "recommendation-state")).toBe(false);
  expect(calls.some((c) => c.type === "recommendation-poll")).toBe(false);
  push({ type: "stage", stage: "ranking" });
  expect(document.querySelector(".recommendation-card")!.textContent).toContain(
    "正在比较候选目录",
  );
  now += 840;
  push({
    type: "result",
    result: {
      status: "complete",
      best: "a",
      alternatives: [],
      folders: [ai],
      local: [],
      timings: { total: 840, first: 330, final: 490 },
    },
  });
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-results")!.textContent,
    ).toContain("AI目录"),
  );
  expect(calls.some((c) => c.type === "recommendation-poll")).toBe(false);
  const detail = document.querySelector("#rec-diagnostics")!;
  expect(detail.textContent).toContain("面板等待 2.40 秒");
  expect(detail.textContent).toContain("请求前准备 1.56 秒");
  expect(detail.textContent).toContain("生成该结果耗时 0.84 秒");
});

it("deduplicates AI recommendations from recent folders, renders reason/score, and supports Alt+1 shortcut", async () => {
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      sendMessage: async (r: any) => {
        calls.push(r);
        if (r.type === "fallback-grant")
          return { ok: true, data: { grant: "g", autoRecommend: true } };
        if (r.type === "redeem") return { ok: true, data: { sessionId: "s" } };
        if (r.type === "init") {
          return {
            ok: true,
            data: {
              page: {
                kind: "document",
                tabId: 1,
                documentId: "d",
                revision: 0,
                url: "https://example.test/",
              },
              title: "title",
              existing: [],
              recent: null,
              recentFolders: [ai, manual],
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
                best: ai.id,
                alternatives: [],
                folders: [ai],
                reasons: { [ai.id]: "主题与目录高度吻合" },
                scores: { [ai.id]: 0.93 },
                local: [],
                timings: { total: 300 },
              },
            },
          };
        }
        return { ok: true, data: null };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-results")!.textContent,
    ).toContain("主题与目录高度吻合"),
  );
  expect(
    document.querySelector(".recommendation-results")!.textContent,
  ).toContain("93%");
  // `ai` is deduplicated out of the recent list, leaving only `manual`.
  const recentRows = [
    ...document.querySelectorAll(
      ".content > .content-inner > .results:not(.recommendation-results) .result",
    ),
  ];
  expect(recentRows).toHaveLength(1);
  expect(recentRows[0]!.textContent).toContain("手选目录");
  // Clicking manual then pressing Alt+1 selects AI recommendation slot #1.
  (recentRows[0] as HTMLButtonElement).click();
  expect(document.querySelector(".selection")!.textContent).toContain(
    "手选目录",
  );
  document
    .querySelector(".shell")!
    .dispatchEvent(
      new KeyboardEvent("keydown", { key: "1", altKey: true, bubbles: true }),
    );
  expect(document.querySelector(".selection")!.textContent).toContain("AI目录");
});

it("renders instant local quick-pick preview without auto-selecting, then upgrades seamlessly on streamed AI preview", async () => {
  let push!: (event: unknown) => void;
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      connect: vi.fn(() => ({
        onMessage: {
          addListener(fn: typeof push) {
            push = fn;
          },
        },
        onDisconnect: { addListener() {} },
        postMessage: vi.fn(),
        disconnect: vi.fn(),
      })),
      sendMessage: async (r: any) => {
        const data =
          r.type === "fallback-grant"
            ? { grant: "g", autoRecommend: true }
            : r.type === "redeem"
              ? { sessionId: "s" }
              : r.type === "init"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      revision: 0,
                      url: "https://example.test/",
                    },
                    title: "title",
                    existing: [],
                    recent: null,
                    recentFolders: [],
                    folderCount: 2,
                    recommendationState: { enabled: true, excluded: false },
                  }
                : r.type === "recommendation-start"
                  ? { requestId: "r-stream" }
                  : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() => expect(push).toBeDefined());

  // 1. Local quick-pick arrives first: renders badge, hides skeleton, does NOT auto-select.
  push({
    type: "preview",
    preview: { source: "local", folders: [manual] },
  });
  expect(
    document.querySelector(".recommendation-results")!.textContent,
  ).toContain("本地快选");
  expect(document.querySelector(".recommendation-card")!.textContent).toContain(
    "已先给出本地快选",
  );
  expect(
    document.querySelector<HTMLElement>(".rec-skeleton-list")!.hidden,
  ).toBe(true);
  expect(document.querySelector(".selection")!.textContent).toContain(
    "尚未选择目录",
  );

  // 2. Streamed AI preview arrives: upgrades rows and auto-selects top choice.
  push({
    type: "preview",
    preview: {
      source: "ai",
      folders: [ai],
      reasons: { [ai.id]: "流式首选匹配" },
      scores: { [ai.id]: 0.91 },
    },
  });
  expect(
    document.querySelector(".recommendation-results")!.textContent,
  ).toContain("流式首选匹配");
  expect(document.querySelector(".selection")!.textContent).toContain("AI目录");

  // 3. Final result settles cleanly and hides streaming notice.
  push({
    type: "result",
    result: {
      status: "complete",
      best: ai.id,
      alternatives: [manual.id],
      folders: [ai, manual],
      reasons: { [ai.id]: "流式首选匹配", [manual.id]: "备选目录" },
      scores: { [ai.id]: 0.91, [manual.id]: 0.74 },
      local: [],
      timings: { total: 480 },
    },
  });
  expect(
    document.querySelector(".recommendation-results")!.textContent,
  ).toContain("备选目录");
  const detailParagraphs = [
    ...document.querySelectorAll(".recommendation-details p"),
  ].map((p) => p.textContent ?? "");
  expect(detailParagraphs.join("\n")).toContain(
    "本次已结合向量召回与部分历史书签标题",
  );
  // Also verify basic status clearly explains vector recall vs. sample bookmark titles.
  push({
    type: "result",
    result: {
      status: "basic",
      best: ai.id,
      alternatives: [],
      folders: [ai],
      local: [],
      timings: { total: 300 },
    },
  });
  expect(
    [...document.querySelectorAll(".recommendation-details p")]
      .map((p) => p.textContent ?? "")
      .join("\n"),
  ).toContain("本次未使用向量召回；推荐模型仍可能参考部分历史书签标题。");
});

it("clears automatic streamed preview selection on final no-match or incomplete, while keeping manual choices", async () => {
  let push!: (event: unknown) => void;
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      connect: vi.fn(() => ({
        onMessage: {
          addListener(fn: typeof push) {
            push = fn;
          },
        },
        onDisconnect: { addListener() {} },
        postMessage: vi.fn(),
        disconnect: vi.fn(),
      })),
      sendMessage: async (r: any) => {
        calls.push(r);
        const data =
          r.type === "fallback-grant"
            ? { grant: "g", autoRecommend: true }
            : r.type === "redeem"
              ? { sessionId: "s" }
              : r.type === "init"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      revision: 0,
                      url: "https://example.test/",
                    },
                    title: "title",
                    existing: [],
                    recent: null,
                    recentFolders: [manual],
                    folderCount: 2,
                    recommendationState: { enabled: true, excluded: false },
                  }
                : r.type === "recommendation-start"
                  ? { requestId: "r-nomatch" }
                  : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() => expect(push).toBeDefined());

  // Streamed AI preview auto-selects AI目录.
  push({
    type: "preview",
    preview: {
      source: "ai",
      folders: [ai],
      reasons: { [ai.id]: "流式候选" },
      scores: { [ai.id]: 0.85 },
    },
  });
  expect(document.querySelector(".selection")!.textContent).toContain("AI目录");

  // Final result returns no-match -> unconfirmed automatic selection must be cleared!
  push({
    type: "result",
    result: {
      status: "no-match",
      best: null,
      alternatives: [],
      folders: [],
      local: [],
      timings: { total: 400 },
    },
  });
  expect(document.querySelector(".selection")!.textContent).toContain(
    "尚未选择目录",
  );
  const saveBtn =
    document.querySelector<HTMLButtonElement>(".footer .primary")!;
  expect(saveBtn.disabled).toBe(true);
  saveBtn.click();
  expect(calls.some((c) => c.type === "save")).toBe(false);

  // Now manually pick a folder, re-trigger recommendation, and receive incomplete -> manual choice stays!
  [...document.querySelectorAll<HTMLButtonElement>(".result")]
    .find((b) => b.textContent?.includes("手选目录"))!
    .click();
  expect(document.querySelector(".selection")!.textContent).toContain(
    "手选目录",
  );
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".rec-header-actions button",
    ),
  ]
    .find((b) => b.textContent === "重试")!
    .click();
  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "recommendation-start")).toHaveLength(
      2,
    ),
  );
  push({
    type: "result",
    result: {
      status: "incomplete",
      best: null,
      alternatives: [],
      folders: [],
      local: [],
      errorCode: "timeout",
      timings: { total: 500 },
    },
  });
  expect(document.querySelector(".selection")!.textContent).toContain(
    "手选目录",
  );
});

it("clears automatic streamed preview selection on user cancel or stream/poll disconnect", async () => {
  let push!: (event: unknown) => void;
  let disconnect!: () => void;
  let failPoll = false;
  const calls: any[] = [];
  const connectMock = vi.fn(() => ({
    onMessage: {
      addListener(fn: typeof push) {
        push = fn;
      },
    },
    onDisconnect: {
      addListener(fn: typeof disconnect) {
        disconnect = fn;
      },
    },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  }));
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      connect: connectMock,
      sendMessage: async (r: any) => {
        calls.push(r);
        if (r.type === "recommendation-poll" && failPoll)
          throw new Error("端口已断开");
        const data =
          r.type === "fallback-grant"
            ? { grant: "g", autoRecommend: true }
            : r.type === "redeem"
              ? { sessionId: "s" }
              : r.type === "init"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      revision: 0,
                      url: "https://example.test/",
                    },
                    title: "title",
                    existing: [],
                    recent: null,
                    recentFolders: [manual],
                    folderCount: 2,
                    recommendationState: { enabled: true, excluded: false },
                  }
                : r.type === "recommendation-start"
                  ? { requestId: "r-cancel" }
                  : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() => expect(push).toBeDefined());

  // 1. Streamed AI preview selects AI目录; clicking 取消分析 must clear it and disable Save.
  push({
    type: "preview",
    preview: {
      source: "ai",
      folders: [ai],
      reasons: { [ai.id]: "流式候选" },
      scores: { [ai.id]: 0.89 },
    },
  });
  expect(document.querySelector(".selection")!.textContent).toContain("AI目录");
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".recommendation-card button",
    ),
  ]
    .find((b) => b.textContent === "取消分析")!
    .click();
  expect(document.querySelector(".selection")!.textContent).toContain(
    "尚未选择目录",
  );
  const saveBtn =
    document.querySelector<HTMLButtonElement>(".footer .primary")!;
  expect(saveBtn.disabled).toBe(true);

  // 2. Restart, receive streamed AI preview, then simulate port disconnect + failed fallback poll.
  failPoll = true;
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".rec-header-actions button",
    ),
  ]
    .find((b) => b.textContent === "重试")!
    .click();
  await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(2));
  push({
    type: "preview",
    preview: {
      source: "ai",
      folders: [ai],
      reasons: { [ai.id]: "断线前流式候选" },
      scores: { [ai.id]: 0.9 },
    },
  });
  expect(document.querySelector(".selection")!.textContent).toContain("AI目录");
  disconnect();
  await vi.waitFor(() =>
    expect(document.querySelector(".selection")!.textContent).toContain(
      "尚未选择目录",
    ),
  );
  expect(saveBtn.disabled).toBe(true);
});

it("does not restart AI when the trusted panel refreshes after saving a bookmark", async () => {
  const h = await fixture(false, false, false, true, false);
  [...document.querySelectorAll<HTMLButtonElement>(".result")]
    .find((b) => b.textContent?.includes("手选目录"))!
    .click();
  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="status"]')!.textContent).toContain(
      "已保存",
    ),
  );
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-card")?.textContent,
    ).toContain("可重新推荐，或继续保留当前目录。"),
  );
  expect(h.calls.filter((c) => c.type === "init")).toHaveLength(2);
  expect(h.calls.filter((c) => c.type === "recommendation-start")).toHaveLength(
    1,
  );
});

it.each(["accepted", "corrected"] as const)(
  "records streaming AI preview snapshot synchronously on early %s save before final result",
  async (mode) => {
    let push!: (event: unknown) => void;
    const calls: any[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        id: "test",
        onMessage: { addListener() {} },
        connect: vi.fn(() => ({
          onMessage: {
            addListener(fn: typeof push) {
              push = fn;
            },
          },
          onDisconnect: { addListener() {} },
          postMessage: vi.fn(),
          disconnect: vi.fn(),
        })),
        sendMessage: async (r: any) => {
          calls.push(r);
          const data =
            r.type === "fallback-grant"
              ? { grant: "g", autoRecommend: true }
              : r.type === "redeem"
                ? { sessionId: "s" }
                : r.type === "init"
                  ? {
                      page: {
                        kind: "document",
                        tabId: 1,
                        documentId: "d",
                        revision: 0,
                        url: "https://example.test/",
                      },
                      title: "title",
                      existing: [],
                      recent: null,
                      recentFolders: [manual],
                      folderCount: 2,
                      recommendationState: { enabled: true, excluded: false },
                    }
                  : r.type === "recommendation-start"
                    ? { requestId: "r-early" }
                    : r.type === "save"
                      ? { kind: "saved", operationId: r.input.operationId }
                      : null;
          return { ok: true, data };
        },
      },
    });
    mountPanel(document.body);
    await vi.waitFor(() => expect(push).toBeDefined());

    // Local preview alone must NOT populate snapshot.
    push({
      type: "preview",
      preview: { source: "local", folders: [manual] },
    });

    // Streamed AI preview populates snapshot synchronously before final result arrives.
    push({
      type: "preview",
      preview: {
        source: "ai",
        folders: [ai, manual],
        reasons: { [ai.id]: "流式首选" },
        scores: { [ai.id]: 0.92 },
      },
    });
    expect(document.querySelector(".selection")!.textContent).toContain(
      "AI目录",
    );

    if (mode === "corrected") {
      [...document.querySelectorAll<HTMLButtonElement>(".results .result")]
        .find((b) => b.textContent?.includes("手选目录"))!
        .click();
    }

    document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
    await vi.waitFor(() =>
      expect(calls.some((c) => c.type === "save")).toBe(true),
    );
    const savedInput = calls.find((c) => c.type === "save").input;
    expect(savedInput.feedback).toMatchObject({
      version: 1,
      selection: mode === "accepted" ? "automatic" : "manual",
      recommendation: {
        best: ai.id,
        alternatives: [manual.id],
        preferenceApplied: false,
      },
    });
    expect(feedbackKind(savedInput)).toBe(mode);
  },
);

it("clears streaming preview snapshot on poll error and ignores local preview snapshot", async () => {
  let push!: (event: unknown) => void;
  let disconnect!: () => void;
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      connect: vi.fn(() => ({
        onMessage: {
          addListener(fn: typeof push) {
            push = fn;
          },
        },
        onDisconnect: {
          addListener(fn: typeof disconnect) {
            disconnect = fn;
          },
        },
        postMessage: vi.fn(),
        disconnect: vi.fn(),
      })),
      sendMessage: async (r: any) => {
        calls.push(r);
        if (r.type === "recommendation-poll") throw new Error("连接断开");
        const data =
          r.type === "fallback-grant"
            ? { grant: "g", autoRecommend: true }
            : r.type === "redeem"
              ? { sessionId: "s" }
              : r.type === "init"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      revision: 0,
                      url: "https://example.test/",
                    },
                    title: "title",
                    existing: [],
                    recent: null,
                    recentFolders: [manual],
                    folderCount: 2,
                    recommendationState: { enabled: true, excluded: false },
                  }
                : r.type === "recommendation-start"
                  ? { requestId: "r-err" }
                  : r.type === "save"
                    ? { kind: "saved", operationId: r.input.operationId }
                    : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() => expect(push).toBeDefined());

  // 1. Local preview does not set snapshot.
  push({ type: "preview", preview: { source: "local", folders: [manual] } });
  // 2. AI preview sets snapshot, then stream disconnects and poll fails -> snapshot cleared.
  push({ type: "preview", preview: { source: "ai", folders: [ai] } });
  disconnect();
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-card")!.textContent,
    ).toContain("连接断开"),
  );

  // Manual selection and save after failure should record plain "manual" (no stale AI snapshot).
  [...document.querySelectorAll<HTMLButtonElement>(".results .result")]
    .find((b) => b.textContent?.includes("手选目录"))!
    .click();
  document.querySelector<HTMLButtonElement>(".footer .primary")!.click();
  await vi.waitFor(() =>
    expect(calls.some((c) => c.type === "save")).toBe(true),
  );
  const input = calls.find((c) => c.type === "save").input;
  expect(input.feedback).toEqual({ version: 1, selection: "manual" });
  expect(feedbackKind(input)).toBe("manual");
});

it("hides local-only hint in status bar when AI recommendation is active and restores it when inactive", async () => {
  let state = { enabled: true, excluded: false };
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      sendMessage: async (r: any) => {
        const data =
          r.type === "fallback-grant"
            ? { grant: "g", autoRecommend: true }
            : r.type === "redeem"
              ? { sessionId: "s" }
              : r.type === "init"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      revision: 0,
                      url: "https://example.test/",
                    },
                    title: "title",
                    existing: [],
                    recent: null,
                    recentFolders: [manual],
                    folderCount: 5,
                  }
                : r.type === "recommendation-state"
                  ? state
                  : r.type === "recommendation-start"
                    ? { requestId: "r-idle" }
                    : r.type === "recommendation-poll"
                      ? { result: null }
                      : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector('[role="status"]')!.textContent).toBe(
      "5 个可选目录",
    ),
  );
  expect(document.querySelector('[role="status"]')!.textContent).not.toContain(
    "本地收藏无需模型配置",
  );

  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  state = { enabled: false, excluded: false };
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(document.querySelector('[role="status"]')!.textContent).toBe(
      "5 个可选目录 · 本地收藏无需模型配置",
    ),
  );
});

it.each([
  { platform: "MacIntel", slot1: "⌥1", confirm: "⌘↵" },
  { platform: "Win32", slot1: "Alt+1", confirm: "Ctrl+↵" },
])(
  "renders platform-appropriate shortcut badges for $platform without altering save button text",
  async ({ platform, slot1, confirm }) => {
    vi.stubGlobal("navigator", { platform, userAgent: platform });
    vi.stubGlobal("chrome", {
      runtime: {
        id: "test",
        onMessage: { addListener() {} },
        sendMessage: async (r: any) => {
          const data =
            r.type === "fallback-grant"
              ? { grant: "g", autoRecommend: true }
              : r.type === "redeem"
                ? { sessionId: "s" }
                : r.type === "init"
                  ? {
                      page: {
                        kind: "document",
                        tabId: 1,
                        documentId: "d",
                        revision: 0,
                        url: "https://example.test/",
                      },
                      title: "title",
                      existing: [],
                      recent: null,
                      recentFolders: [manual],
                      folderCount: 2,
                      recommendationState: { enabled: true, excluded: false },
                    }
                  : r.type === "recommendation-start"
                    ? {
                        result: {
                          status: "complete",
                          best: ai.id,
                          alternatives: [manual.id],
                          folders: [ai, manual],
                          local: [],
                          timings: { total: 120 },
                        },
                      }
                    : null;
          return { ok: true, data };
        },
      },
    });
    mountPanel(document.body);
    await vi.waitFor(() =>
      expect(document.querySelectorAll(".rec-kbd").length).toBeGreaterThan(0),
    );
    expect(document.querySelector(".rec-kbd")!.textContent).toBe(slot1);
    expect(document.querySelector(".btn-kbd")!.textContent).toBe(confirm);
    expect(document.querySelector(".footer .primary")!.textContent).toBe(
      "确认收藏",
    );
  },
);

it("renders phase timing breakdown inside diagnostics when sub-stage timings are present", async () => {
  let now = 0;
  vi.stubGlobal("performance", { now: () => now });
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: { addListener() {} },
      openOptionsPage: vi.fn(),
      sendMessage: async (r: any) => {
        if (r.type === "recommendation-start") now += r.retry ? 1200 : 80;
        const data =
          r.type === "fallback-grant"
            ? { grant: "g", autoRecommend: true }
            : r.type === "redeem"
              ? { sessionId: "s" }
              : r.type === "init"
                ? {
                    page: {
                      kind: "document",
                      tabId: 1,
                      documentId: "d",
                      revision: 0,
                      url: "https://example.test/",
                    },
                    title: "title",
                    existing: [],
                    recent: null,
                    recentFolders: [manual],
                    folderCount: 2,
                    recommendationState: { enabled: true, excluded: false },
                  }
                : r.type === "recommendation-start"
                  ? {
                      result: {
                        status: "basic",
                        best: ai.id,
                        alternatives: [],
                        folders: [ai],
                        local: [],
                        timings: {
                          total: 920,
                          extraction: 45,
                          prepare: 18,
                          first: 430,
                          final: 410,
                        },
                        usage: {
                          input: 9800,
                          output: 1200,
                          requests: 2,
                          measured: 2,
                        },
                      },
                    }
                  : null;
        return { ok: true, data };
      },
    },
  });
  mountPanel(document.body);
  await vi.waitFor(() =>
    expect(
      document.querySelector(".recommendation-results")?.textContent,
    ).toContain("AI目录"),
  );
  const detail = document.querySelector<HTMLElement>("#rec-diagnostics")!;
  // An immediate response can reuse a previous result with its original timings.
  expect(detail.textContent).toContain("面板等待 0.08 秒");
  expect(detail.textContent).toContain("生成该结果耗时 0.92 秒");
  expect(detail.textContent).toContain("提取 0.04s");
  expect(detail.textContent).toContain("准备 0.02s");
  expect(detail.textContent).toContain("初筛 0.43s");
  expect(detail.textContent).toContain("精排 0.41s");
  expect(detail.textContent).not.toContain("校验");

  now += 10000;
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".rec-header-actions button",
    ),
  ]
    .find((button) => button.textContent === "重试")!
    .click();
  await vi.waitFor(() =>
    expect(detail.textContent).toContain("面板等待 1.20 秒"),
  );
  expect(detail.textContent).not.toContain("请求前准备");
});
