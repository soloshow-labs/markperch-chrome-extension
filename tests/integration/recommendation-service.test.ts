import { it, expect, vi } from "vitest";
import { createSessionRegistry } from "../../src/application/sessions";
import { indexHarness } from "../helpers/index-harness";
import { usageSummary } from "../../src/storage/database";
import {
  RecommendationService,
  type RecommendationPort,
} from "../../src/recommendation/service";
import { Providers } from "../../src/providers/client";
import { createTransport } from "../../src/providers/transport";
import { resolveCurrentPortraits } from "../../src/portraits/store";
import { portraitInput } from "../../src/portraits/evidence";
import type { PageKey } from "../../src/contracts/domain";
import { recommendationDefaults } from "../../src/recommendation/types";
const page: PageKey = {
  kind: "document",
  tabId: 1,
  documentId: "doc",
  revision: 1,
  url: "https://example.test/one",
};
async function fixture() {
  const h = await indexHarness();
  await h.refresh();
  await h.finish();
  await h.vault.save({
    capability: "jev",
    provider: "TypeSafe",
    endpoint: "https://models.example/v1",
    model: "fixture",
    expectedRevision: 0,
    secret: "fixture-only",
  });
  let settings = { ...recommendationDefaults, enabled: true };
  let valid = true;
  const markers = new Set<string>();
  const transport = vi.fn(async (_c, path, body: any, _signal?: AbortSignal) =>
    path === "embeddings"
      ? {
          data: body.input.map((_: string, index: number) => ({
            index,
            embedding: [1, 0.5],
          })),
        }
      : path === "chat/completions"
        ? {
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    matches: [{ key: "f0", score: 0.9, reason: "匹配" }],
                    noMatch: false,
                  }),
                },
              },
            ],
          }
        : {
            answers: Object.fromEntries(
              Object.entries(body.questions).map(([key, q]: [string, any]) => {
                if (q.type === "noul")
                  return [key, { type: "noul", noul: 0.9 }];
                const keys = Object.keys(q.criteria);
                return [
                  key,
                  {
                    type: "choice",
                    choice: keys[1],
                    confidence: 1,
                    probabilities: Object.fromEntries(
                      keys.map((k, i) => [k, i === 1 ? 1 : 0]),
                    ),
                  },
                ];
              }),
            ),
          },
  );
  const providers = new Providers(transport);
  const port: RecommendationPort = {
    settings: async () => settings,
    folders: () => h.db.folders.toArray(),
    lexical: async () => [],
    verify: async () => valid,
    extract: vi.fn(async () => ({
      title: "Playwright",
      url: page.url,
      description: "",
      headings: [],
      text: "Browser automation",
      truncated: false,
      mode: "body" as const,
    })),
    claim: async (key, retry) => {
      if (markers.has(key) && !retry) return false;
      markers.add(key);
      return true;
    },
  };
  let service = new RecommendationService(
    h.db,
    h.vault,
    providers,
    h.indexer,
    port,
  );
  return {
    ...h,
    transport,
    port,
    get service() {
      return service;
    },
    settings: (s: typeof settings) => {
      settings = s;
    },
    invalidatePage() {
      valid = false;
    },
    restart() {
      service = new RecommendationService(
        h.db,
        h.vault,
        providers,
        h.indexer,
        port,
      );
    },
    async result(id: string, owner = "owner") {
      await vi.waitFor(() =>
        expect(service.poll(owner, id).result).not.toBeNull(),
      );
      return service.poll(owner, id).result!;
    },
  };
}
it("deduplicates concurrent clicks, checks owners, and never replays after worker loss without explicit retry", async () => {
  const h = await fixture();
  try {
    const [a, b] = await Promise.all([
      h.service.start("owner", page, false, false),
      h.service.start("owner", page, false, false),
    ]);
    expect(a.requestId).toBe(b.requestId);
    expect(h.service.poll("foreign", a.requestId!).result?.reason).toBe(
      "interrupted",
    );
    expect((await h.result(a.requestId!)).best).not.toBeNull();
    const calls = h.transport.mock.calls.length;
    h.restart();
    expect(
      (await h.service.start("owner", page, false, false)).result?.reason,
    ).toBe("interrupted");
    expect(h.transport).toHaveBeenCalledTimes(calls);
    const retry = await h.service.start("owner", page, false, true);
    await h.result(retry.requestId!);
    expect(h.transport.mock.calls.length).toBeGreaterThan(calls);
  } finally {
    h.service.invalidate();
    h.close();
  }
});
it("does not extract or transmit data for excluded or disabled sites", async () => {
  const h = await fixture();
  try {
    h.settings({
      ...recommendationDefaults,
      enabled: true,
      excludedOrigins: ["https://example.test"],
    });
    expect(
      (await h.service.start("owner", page, true, false)).result?.reason,
    ).toBe("excluded");
    h.settings(recommendationDefaults);
    expect(
      (await h.service.start("owner", page, false, false)).result?.reason,
    ).toBe("disabled");
    expect(h.port.extract).not.toHaveBeenCalled();
    expect(h.transport).not.toHaveBeenCalled();
  } finally {
    h.close();
  }
});
it("revoking the rebound popup session cancels preparation before model dispatch", async () => {
  const h = await fixture();
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const extract = h.port.extract;
    h.port.extract = vi.fn(async (page) => {
      await gate;
      return extract(page);
    });
    const registry = createSessionRegistry(
      Date.now,
      { extensionId: "test" },
      (sid) => h.service.cancel(sid),
    );
    const sid = registry.redeem(registry.issue(page, 20), {
      extensionId: "test",
      tabId: 20,
      documentId: "popup",
      frameId: 0,
      url: "chrome-extension://test/fallback.html",
    })!;
    const start = h.service.start(sid, page, false, false);
    await vi.waitFor(() => expect(h.port.extract).toHaveBeenCalled());
    registry.invalidateTab(20);
    release();
    expect((await start).result?.errorCode).toBe("cancelled");
    expect(h.transport).not.toHaveBeenCalled();
  } finally {
    h.close();
  }
});
it("aborts in-flight analysis when the popup rebinds before the next model request", async () => {
  const h = await fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await h.vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://models.example/v1",
      model: "analysis",
      expectedRevision: 0,
      secret: "fixture-only",
    });
    h.transport.mockImplementationOnce(async () => {
      await gate;
      return {
        choices: [{ finish_reason: "stop", message: { content: "summary" } }],
      };
    });
    const registry = createSessionRegistry(
      Date.now,
      { extensionId: "test" },
      (sid) => h.service.cancel(sid),
    );
    const sid = registry.redeem(registry.issue(page, 20), {
      extensionId: "test",
      tabId: 20,
      documentId: "popup",
      frameId: 0,
      url: "chrome-extension://test/fallback.html",
    })!;
    const { requestId } = await h.service.start(sid, page, true, false);
    const event = vi.fn();
    h.service.subscribe(sid, requestId!, event);
    await vi.waitFor(() => expect(h.transport).toHaveBeenCalledTimes(1));
    const signal = h.transport.mock.calls[0]![3]!;
    registry.invalidateTab(20);
    expect(signal.aborted).toBe(true);
    expect(event).toHaveBeenCalledWith({
      type: "result",
      result: expect.objectContaining({ errorCode: "cancelled" }),
    });
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.transport).toHaveBeenCalledTimes(1);
  } finally {
    release();
    h.close();
  }
});
it.each(["treeRevision", "preferenceRevision"])(
  "discards a result after %s changes during a request",
  async (key) => {
    const h = await fixture();
    try {
      const original = h.transport.getMockImplementation()!;
      h.transport.mockImplementation(async (...args) => {
        const result = await original(...args);
        await h.db.meta.put({ key, value: 99 });
        return result;
      });
      const start = await h.service.start("owner", page, false, false);
      expect((await h.result(start.requestId!)).best).toBeNull();
    } finally {
      h.service.invalidate();
      h.close();
    }
  },
);
it("uses active confirmations locally without adding provider requests or prompt evidence", async () => {
  const h = await fixture();
  try {
    for (const [id, status, url, title] of [
      ["active", "active", "https://public.test/", "Playwright active-example"],
      [
        "revoked",
        "revoked",
        "https://public.test/",
        "Playwright revoked-secret",
      ],
      [
        "excluded",
        "active",
        "https://private.test/",
        "Playwright excluded-secret",
      ],
    ] as const) {
      await h.db.preferenceEvents.put({
        operationId: id,
        status,
        updatedAt: 1,
      });
      await h.db.operations.put({
        id,
        intent: { ...h.input, feedback: { version: 1, selection: "manual" } },
        phase: "applied",
        before: null,
        after: { id, parentId: "bar", title, url, index: 0 },
        steps: [],
        createdAt: 1,
        updatedAt: 1,
      });
      await h.db.bookmarks.put({
        id,
        parentId: "bar",
        title,
        url,
        index: 0,
      });
    }
    h.settings({
      ...recommendationDefaults,
      enabled: true,
      excludedOrigins: ["https://private.test"],
    });
    const start = await h.service.start("owner", page, false, false);
    const result = await h.result(start.requestId!);
    expect(result.preference?.matchedExamples).toBe(1);
    expect(result.preference?.applied).toBe(false);
    const bodies = JSON.stringify(h.transport.mock.calls.map((c) => c[2]));
    expect(bodies).not.toContain("excluded-secret");
    const calls = h.transport.mock.calls.length;
    await h.db.preferenceEvents.update("active", { status: "revoked" });
    await h.db.meta.put({ key: "preferenceRevision", value: 1 });
    const cleared = await h.service.start("owner", page, false, false);
    expect(
      (await h.result(cleared.requestId!)).preference?.matchedExamples,
    ).toBe(0);
    // Bookmark titles may still be ordinary directory evidence. Clearing only
    // confirmations must leave the provider payload and request count unchanged.
    expect(h.transport.mock.calls.length).toBe(calls * 2);
    expect(
      JSON.stringify(h.transport.mock.calls.slice(calls).map((c) => c[2])),
    ).toBe(bodies);
  } finally {
    h.service.invalidate();
    h.close();
  }
});
it("invalidates request identity when confirmed preference revision changes", async () => {
  const h = await fixture();
  try {
    const first = await h.service.start("owner", page, false, false);
    await h.result(first.requestId!);
    await h.db.meta.put({ key: "preferenceRevision", value: 1 });
    const second = await h.service.start("owner", page, false, false);
    expect(second.requestId).not.toBe(first.requestId);
    await h.result(second.requestId!);
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("never sends ignored folders, cached profiles or reference titles to decision models", async () => {
  const h = await fixture();
  try {
    h.settings({
      ...recommendationDefaults,
      enabled: true,
      ignoredFolderIds: ["folder"],
    });
    h.port.lexical = async () => [
      {
        folderId: "folder",
        title: "ignored",
        path: "ignored",
        rank: 0,
        source: "title",
      },
    ];
    const start = await h.service.start("owner", page, false, false);
    const result = await h.result(start.requestId!);
    expect([
      result.best,
      ...result.alternatives,
      ...result.local.map((x) => x.folderId),
    ]).not.toContain("folder");
    const bodies = JSON.stringify(h.transport.mock.calls.map((c) => c[2]));
    expect(bodies).not.toContain("浏览器自动化 Playwright 教程");
    expect(result.folders.map((f) => f.id)).not.toContain("folder");
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it.each(["off", "legacy", "on", "stale", "incomplete", "wrong-model"])(
  "gates actual query-embedding calls for %s preference/readiness",
  async (mode) => {
    const h = await fixture();
    try {
      await h.configure();
      await h.vault.save({
        capability: "jev",
        provider: "OpenAI",
        protocol: "openai",
        endpoint: "https://models.example/v1",
        model: "gpt-6-luna",
        expectedRevision: 1,
        secret: "fixture-only",
      });
      const config = (await h.vault.config("embedding"))!;
      vi.spyOn(h.indexer, "indexProgress").mockResolvedValue([
        {
          id: "semantic",
          status: "ready",
          stale: mode === "stale",
          incompleteVectors: mode === "incomplete",
          configRevision:
            mode === "wrong-model" ? config.revision - 1 : config.revision,
        } as any,
      ]);
      vi.spyOn(h.indexer, "searchVectors").mockResolvedValue([]);
      h.settings({
        ...recommendationDefaults,
        enabled: true,
        semanticSkipFolderLimit: 0,
        ...(mode === "legacy"
          ? { semanticEnabled: undefined }
          : { semanticEnabled: mode !== "off" }),
      });
      const start = await h.service.start("owner", page, false, false);
      await h.result(start.requestId!);
      expect(
        h.transport.mock.calls.filter((call) => call[1] === "embeddings"),
      ).toHaveLength(mode === "on" ? 1 : 0);
    } finally {
      h.service.invalidate();
      h.close();
    }
  },
);

it("uses reference retrieval in a real recommendation after a bookmark edit and key-only rotation", async () => {
  const h = await fixture();
  try {
    await h.configure();
    await h.vault.save({
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://models.example/v1",
      model: "gpt-6-luna",
      expectedRevision: 1,
      secret: "fixture-only",
    });
    await h.indexer.startSemantic();
    while (await h.indexer.runBatch("semantic")) {}
    const builds = h.calls;
    await h.g.create({
      parentId: "folder",
      title: "New bookmark",
      url: "https://new.example/page",
    });
    await h.refresh();
    await h.finish();
    const config = (await h.vault.config("embedding"))!;
    await h.vault.save({
      ...config,
      expectedRevision: config.revision,
      secret: "synthetic-rotated-key",
    });
    h.settings({
      ...recommendationDefaults,
      enabled: true,
      semanticEnabled: true,
      semanticSkipFolderLimit: 0,
    });
    const start = await h.service.start("owner", page, false, false);
    const result = await h.result(start.requestId!);
    expect(result.status).toBe("complete");
    const queries = h.transport.mock.calls.filter(
      (call) => call[1] === "embeddings",
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]![0]).toMatchObject({ revision: 2, contentRevision: 1 });
    expect(h.calls).toBe(builds);
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("does not invalidate in-flight or cached recommendations when a connection receipt changes", async () => {
  const h = await fixture();
  try {
    const config = (await h.vault.config("jev"))!;
    const original = h.transport.getMockImplementation()!;
    h.transport.mockImplementationOnce(async (model, path, body) => {
      await h.vault.recordConnectionTest(config, { success: true });
      return original(model, path, body);
    });
    const first = await h.service.start("owner", page, false, false);
    expect((await h.result(first.requestId!)).status).toBe("basic");
    const calls = h.transport.mock.calls.length;
    await h.vault.recordConnectionTest(config, {
      success: false,
      errorCode: "auth",
    });
    const reused = await h.service.start("other-owner", page, false, false);
    expect(reused.requestId).toBe(first.requestId);
    expect(h.transport).toHaveBeenCalledTimes(calls);
    h.restart();
    const restored = await h.service.start("new-owner", page, false, false);
    expect(restored.result?.reason).toBe("interrupted");
    expect(h.transport).toHaveBeenCalledTimes(calls);
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("serves completed recommendations from session cache after worker restart without re-billing, while keeping interrupted tasks un-replayed", async () => {
  const h = await fixture();
  const store = new Map<string, any>();
  h.port.cache = {
    read: async (k) => store.get(k) ?? null,
    write: async (k, v) => {
      store.set(k, v);
    },
  };
  try {
    const events: string[] = [];
    const first = await h.service.start("owner", page, false, false);
    const unsub = h.service.subscribe("owner", first.requestId!, (event) => {
      events.push(event.type === "stage" ? `stage:${event.stage}` : "result");
    });
    const completed = await h.result(first.requestId!);
    unsub();
    expect(completed.status).toBe("basic");
    expect(events.at(-1)).toBe("result");
    const calls = h.transport.mock.calls.length;
    h.restart();
    const cached = await h.service.start("owner", page, false, false);
    expect(cached.result?.best).toBe(completed.best);
    expect(cached.result?.status).toBe("basic");
    expect(h.transport).toHaveBeenCalledTimes(calls);
    // An explicit retry still runs a fresh recommendation.
    const retried = await h.service.start("owner", page, false, true);
    await h.result(retried.requestId!);
    expect(h.transport.mock.calls.length).toBeGreaterThan(calls);
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("emits instant same-domain local preview and reuses in-memory prepared cache across pages", async () => {
  const h = await fixture();
  try {
    await h.vault.save({
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://models.example/v1",
      model: "gpt-6-luna",
      expectedRevision: 1,
      secret: "fixture-only",
    });
    h.transport.mockImplementation((async () => ({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              matches: [{ key: "f0", score: 0.9, reason: "匹配" }],
              noMatch: false,
            }),
          },
        },
      ],
    })) as any);
    await h.db.bookmarks.put({
      id: "same-host-bm",
      parentId: "folder",
      title: "Prior Example Doc",
      url: "https://example.test/prior",
      index: 9,
    });
    await h.db.meta.put({ key: "treeRevision", value: 2 });

    const bookmarksSpy = vi.spyOn(h.db.bookmarks, "toArray");
    const previews: string[] = [];
    const first = await h.service.start("owner", page, false, false);
    const unsub = h.service.subscribe("owner", first.requestId!, (event) => {
      if (event.type === "preview")
        previews.push(
          `${event.preview.source}:${event.preview.folders.map((f) => f.id).join(",")}`,
        );
    });
    await h.result(first.requestId!);
    unsub();
    expect(previews.some((p) => p.startsWith("local:folder"))).toBe(true);
    const scansAfterFirst = bookmarksSpy.mock.calls.length;
    expect(scansAfterFirst).toBeGreaterThan(0);

    // Second different page under the exact same revision reuses preparedCache with 0 extra bookmark table scans.
    const page2: PageKey = {
      ...page,
      revision: 2,
      url: "https://example.test/two",
    };
    const second = await h.service.start("owner", page2, false, false);
    await h.result(second.requestId!);
    expect(bookmarksSpy.mock.calls.length).toBe(scansAfterFirst);
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("aborts delayed embedding at semanticTimeoutMs in fast mode while preserving usage accounting when response settles", async () => {
  const h = await fixture();
  try {
    await h.configure();
    await h.vault.save({
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://models.example/v1",
      model: "gpt-6-luna",
      expectedRevision: 1,
      secret: "fixture-only",
    });
    const embCfg = (await h.vault.config("embedding"))!;
    vi.spyOn(h.indexer, "indexProgress").mockResolvedValue([
      {
        id: "semantic",
        status: "ready",
        stale: false,
        incompleteVectors: false,
        configRevision: embCfg.revision,
      } as any,
    ]);
    vi.spyOn(h.indexer, "searchVectors").mockResolvedValue([]);
    let resolveLateEmbed!: () => void;
    let embedSignal: AbortSignal | undefined;
    const lateEmbedDone = new Promise<void>((r) => {
      resolveLateEmbed = r;
    });
    h.transport.mockImplementation((async (
      _cfg: any,
      path: string,
      _body: any,
      sig?: AbortSignal,
    ) => {
      if (path === "embeddings") {
        embedSignal = sig;
        await new Promise((r) => setTimeout(r, 480));
        setTimeout(resolveLateEmbed, 20);
        return {
          data: [{ index: 0, embedding: [1, 0.5] }],
          usage: { prompt_tokens: 77 },
        };
      }
      return {
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                matches: [{ key: "f0", score: 0.9, reason: "匹配" }],
                noMatch: false,
              }),
            },
          },
        ],
        usage: { prompt_tokens: 150, completion_tokens: 30 },
      };
    }) as any);
    h.settings({
      ...recommendationDefaults,
      enabled: true,
      semanticEnabled: true,
      strategy: "fast",
      semanticSkipFolderLimit: 0,
      semanticTimeoutMs: 350,
    });

    const start = await h.service.start("owner", page, false, false);
    const result = await h.result(start.requestId!);
    expect(result.status).toBe("basic");
    expect(embedSignal?.aborted).toBe(true);
    await lateEmbedDone;
    await vi.waitFor(async () => {
      const summary = await usageSummary(h.db, 30);
      const embRow = summary.models.find((m) => m.capability === "embedding");
      expect(embRow).toMatchObject({
        capability: "embedding",
        requests: 1,
        inputTokens: 77,
        outputTokens: 0,
      });
    });
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("keeps Anthropic cached static prefix byte-identical after a real mirror bookmark save invalidates a folder portrait", async () => {
  const h = await fixture();
  try {
    await h.vault.save({
      capability: "jev",
      provider: "Anthropic",
      protocol: "anthropic",
      endpoint: "https://models.example/v1",
      model: "claude-sonnet-4-6",
      expectedRevision: 1,
      secret: "fixture-only",
    });
    await h.vault.save({
      capability: "text",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://models.example/v1",
      model: "gpt-5.4-mini",
      expectedRevision: 0,
      secret: "fixture-only",
    });
    // Seed a valid portrait matching the current mirror folder/bookmarks fingerprint.
    const foldersBefore = await h.db.folders.toArray();
    const bookmarksBefore = await h.db.bookmarks.toArray();
    const targetFolder = foldersBefore.find((f) => f.id === "folder")!;
    const initialInput = await portraitInput(
      targetFolder,
      foldersBefore,
      bookmarksBefore.filter((b) => b.parentId === targetFolder.id),
      [],
      1,
      [],
    );
    await h.db.portraits.put({
      folderId: targetFolder.id,
      sourceHash: initialInput.sourceHash,
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: initialInput.titles.length,
      pagesRead: 0,
      pagesAvailable: 0,
      updatedAt: Date.now(),
      usage: { requests: 1, measured: 1, input: 100, output: 40 },
      portrait: {
        purpose: "浏览器自动化工具与文档",
        includes: ["Playwright"],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
    });
    await h.db.meta.put({ key: "portraitRevision", value: 1 });

    const anthropicRequests: any[] = [];
    h.transport.mockImplementation((async (
      _cfg: any,
      _path: string,
      body: any,
    ) => {
      anthropicRequests.push(structuredClone(body));
      return {
        stop_reason: "end_turn",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              matches: [{ key: "f0", score: 0.92, reason: "命中目录" }],
            }),
          },
        ],
        usage: {
          input_tokens: 100,
          cache_read_input_tokens: 200,
          output_tokens: 20,
        },
      };
    }) as any);

    // 1. First recommendation while portrait is valid (FOLDER PURPOSES present in dynamic block).
    const r1 = await h.service.start("owner", page, false, false);
    await h.result(r1.requestId!);
    expect(anthropicRequests).toHaveLength(1);
    const firstCachedBlock = anthropicRequests[0].messages[0].content[0];
    const firstDynamicBlock = anthropicRequests[0].messages[0].content[1];
    expect(firstCachedBlock.cache_control).toEqual({ type: "ephemeral" });
    expect(firstDynamicBlock.text).toContain("FOLDER PURPOSES:");
    expect(firstDynamicBlock.text).toContain("浏览器自动化工具与文档");

    // 2. Real bookmark save through gateway + mirror refresh -> invalidates the folder's portrait fingerprint!
    await h.g.create({
      parentId: targetFolder.id,
      title: "Brand New Saved Bookmark",
      url: "https://new-save.example/doc",
    });
    await h.refresh();
    await h.finish();

    // 3. Second recommendation after mirror update: portrait drops from dynamic block,
    // while Anthropic's cached system & user[0] prefix remain 100% byte-identical!
    const page2: PageKey = {
      ...page,
      revision: 2,
      url: "https://example.test/two",
    };
    const r2 = await h.service.start("owner", page2, false, false);
    await h.result(r2.requestId!);
    expect(anthropicRequests).toHaveLength(2);
    const secondCachedBlock = anthropicRequests[1].messages[0].content[0];
    const secondDynamicBlock = anthropicRequests[1].messages[0].content[1];
    expect(secondDynamicBlock.text).not.toContain("浏览器自动化工具与文档");
    expect(anthropicRequests[1].system).toEqual(anthropicRequests[0].system);
    expect(secondCachedBlock).toEqual(firstCachedBlock);
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("checks the captured exclusion policy again before extracting page data", async () => {
  const h = await fixture();
  try {
    const folders = h.port.folders;
    h.port.folders = async () => {
      h.settings({
        ...recommendationDefaults,
        enabled: true,
        excludedOrigins: [new URL(page.url).origin],
        revision: 1,
      });
      return folders();
    };
    expect(
      (await h.service.start("owner", page, false, false)).result?.reason,
    ).toBe("stale");
    expect(h.port.extract).not.toHaveBeenCalled();
    expect(h.transport).not.toHaveBeenCalled();
  } finally {
    h.close();
  }
});

it("blocks starts during a policy write and checks again at the real transport boundary", async () => {
  const h = await fixture();
  let enterPermission!: () => void;
  let releasePermission!: (allowed: boolean) => void;
  const startedPermission = new Promise<void>((resolve) => {
    enterPermission = resolve;
  });
  const permission = new Promise<boolean>((resolve) => {
    releasePermission = resolve;
  });
  const fetcher = vi.fn<typeof fetch>();
  const service = new RecommendationService(
    h.db,
    h.vault,
    new Providers(
      createTransport(
        h.vault,
        () => {
          enterPermission();
          return permission;
        },
        fetcher,
      ),
    ),
    h.indexer,
    h.port,
  );
  try {
    const initial = await service.start("owner", page, false, false);
    expect(initial.requestId).toBeTruthy();
    await startedPermission;
    await service.changePolicy(async () => {
      expect(
        (await service.start("another-owner", page, true, false)).result
          ?.reason,
      ).toBe("stale");
      h.settings({
        ...recommendationDefaults,
        enabled: true,
        excludedOrigins: [new URL(page.url).origin],
        revision: 1,
      });
      releasePermission(true);
    });
    expect(service.poll("owner", initial.requestId!).result?.reason).toBe(
      "stale",
    );
    expect(
      (await service.start("owner", page, true, true)).result?.reason,
    ).toBe("excluded");
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    releasePermission(false);
    service.invalidate();
    h.close();
  }
});

it("checks the persisted policy after permission resolution even without a cancellation signal", async () => {
  const h = await fixture();
  let sentToPermission!: () => void;
  let continueToTransport!: (allowed: boolean) => void;
  const entered = new Promise<void>((resolve) => {
    sentToPermission = resolve;
  });
  const permission = new Promise<boolean>((resolve) => {
    continueToTransport = resolve;
  });
  const fetcher = vi.fn<typeof fetch>();
  const transport = createTransport(
    h.vault,
    () => {
      sentToPermission();
      return permission;
    },
    fetcher,
  );
  const service = new RecommendationService(
    h.db,
    h.vault,
    new Providers(transport),
    h.indexer,
    h.port,
  );
  try {
    const initial = await service.start("owner", page, false, false);
    expect(initial.requestId).toBeTruthy();
    await entered;
    h.settings({
      ...recommendationDefaults,
      enabled: true,
      excludedOrigins: [new URL(page.url).origin],
      revision: 1,
    });
    continueToTransport(true);
    await vi.waitFor(() =>
      expect(service.poll("owner", initial.requestId!).result?.reason).toBe(
        "stale",
      ),
    );
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    continueToTransport(false);
    service.invalidate();
    h.close();
  }
});

it("blocks mega-sites (including subdomains) from weak domain recall while surfacing vertical sites and confirmed preferences on >32 folders", async () => {
  const h = await fixture();
  try {
    for (let i = 0; i < 36; i++) {
      h.nodes.set(`extra-${i}`, {
        id: `extra-${i}`,
        parentId: "bar",
        title: `Extra-${i}`,
      });
    }
    h.nodes.set("vertical-dir", {
      id: "vertical-dir",
      parentId: "bar",
      title: "BrowserTesting",
    });
    h.nodes.set("pref-dir", {
      id: "pref-dir",
      parentId: "bar",
      title: "AutomationNotes",
    });
    h.nodes.set("mega-bm", {
      id: "mega-bm",
      parentId: "folder",
      title: "Gist Snippet",
      url: "https://gist.github.com/user/123",
    });
    h.nodes.set("wechat-bm", {
      id: "wechat-bm",
      parentId: "folder",
      title: "WeChat Article",
      url: "https://mp.weixin.qq.com/s/abc",
    });
    h.nodes.set("vertical-bm", {
      id: "vertical-bm",
      parentId: "vertical-dir",
      title: "Playwright Selectors API",
      url: "https://www.playwright.dev/docs/selectors",
    });
    await h.refresh();
    await h.finish();
    await h.vault.save({
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://models.example/v1",
      model: "gpt-6-luna",
      expectedRevision: 1,
      secret: "fixture-only",
    });

    const seenPrompts: string[] = [];
    h.transport.mockImplementation((async (
      _cfg: any,
      _p: string,
      body: any,
    ) => {
      const userMsg = body.messages?.find((m: any) => m.role === "user");
      seenPrompts.push(
        typeof userMsg?.content === "string"
          ? userMsg.content
          : JSON.stringify(userMsg?.content),
      );
      return {
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                matches: [{ key: "f0", score: 0.9, reason: "匹配" }],
                noMatch: false,
              }),
            },
          },
        ],
      };
    }) as any);

    // 1. Mega-site subdomain (gist.github.com, mp.weixin.qq.com) must NOT inject weakDomainIds or local preview.
    const megaPage: PageKey = {
      ...page,
      documentId: "mega-doc",
      url: "https://gist.github.com/other/999",
    };
    h.port.extract = vi.fn(async (p) => ({
      title: "Completely Unrelated FooBarBaz",
      url: p.url,
      description: "",
      headings: [],
      text: "Random xyzzy quux content",
      truncated: false,
      mode: "body" as const,
    }));
    const megaPreviews: string[] = [];
    const megaStart = await h.service.start("owner", megaPage, false, false);
    h.service.subscribe("owner", megaStart.requestId!, (ev) => {
      if (ev.type === "preview" && ev.preview.source === "local")
        megaPreviews.push(...ev.preview.folders.map((f) => f.id));
    });
    await h.result(megaStart.requestId!);
    expect(megaPreviews).toEqual([]);
    expect(seenPrompts[0]).not.toContain("Gist Snippet");

    const wechatPage: PageKey = {
      ...page,
      documentId: "wx-doc",
      url: "https://mp.weixin.qq.com/s/xyz",
    };
    const wxStart = await h.service.start("owner", wechatPage, false, false);
    await h.result(wxStart.requestId!);
    expect(seenPrompts[1]).not.toContain("WeChat Article");

    // 2. Vertical site (playwright.dev matching www.playwright.dev) + confirmed preference inject CANDIDATE DETAILS.
    h.nodes.set("pref-bm", {
      id: "pref-bm",
      parentId: "pref-dir",
      title: "Playwright Assertions Reference",
      url: "https://notes.test/pw-assertions",
    });
    await h.refresh();
    await h.finish();
    await h.db.operations.put({
      id: "pref-op",
      intent: {
        ...h.input,
        folderId: "pref-dir",
        title: "Playwright Assertions Reference",
        url: "https://notes.test/pw-assertions",
        feedback: { version: 1, selection: "manual" },
      },
      phase: "applied",
      before: null,
      after: {
        id: "pref-bm",
        parentId: "pref-dir",
        title: "Playwright Assertions Reference",
        url: "https://notes.test/pw-assertions",
        index: 0,
      },
      steps: [],
      createdAt: 1,
      updatedAt: 1,
    });
    await h.db.preferenceEvents.put({
      operationId: "pref-op",
      status: "active",
      updatedAt: 1,
    });
    await h.db.meta.put({ key: "preferenceRevision", value: 2 });

    const verticalPage: PageKey = {
      ...page,
      documentId: "vert-doc",
      url: "https://playwright.dev/docs/test-assertions",
    };
    h.port.extract = vi.fn(async (p) => ({
      title: "Playwright Assertions Guide",
      url: p.url,
      description: "",
      headings: [],
      text: "Testing assertions",
      truncated: false,
      mode: "body" as const,
    }));
    const vertPreviews: string[] = [];
    const vertStart = await h.service.start(
      "owner",
      verticalPage,
      false,
      false,
    );
    h.service.subscribe("owner", vertStart.requestId!, (ev) => {
      if (ev.type === "preview" && ev.preview.source === "local")
        vertPreviews.push(...ev.preview.folders.map((f) => f.id));
    });
    await h.result(vertStart.requestId!);
    expect(vertPreviews).toContain("vertical-dir");
    expect(vertPreviews).toContain("pref-dir");
    expect(seenPrompts[2]).toContain("Playwright Selectors API");
    expect(seenPrompts[2]).toContain("Playwright Assertions Reference");
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("accumulates cachedInput into result.usage and database usageSummary only when > 0", async () => {
  const h = await fixture();
  try {
    await h.vault.save({
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://models.example/v1",
      model: "gpt-6-luna",
      expectedRevision: 1,
      secret: "fixture-only",
    });
    h.transport.mockResolvedValueOnce({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              matches: [{ key: "f0", score: 0.9, reason: "匹配" }],
            }),
          },
        },
      ],
      usage: {
        prompt_tokens: 300,
        completion_tokens: 25,
        prompt_tokens_details: { cached_tokens: 0 },
      },
    } as any);
    const r0 = await h.service.start("owner", page, false, false);
    const res0 = await h.result(r0.requestId!);
    expect(res0.usage?.cachedInput).toBeUndefined();
    const sum0 = await usageSummary(h.db, 30);
    expect(sum0.models[0]?.cachedInputTokens).toBeUndefined();

    h.transport.mockResolvedValueOnce({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              matches: [{ key: "f0", score: 0.9, reason: "匹配" }],
            }),
          },
        },
      ],
      usage: {
        prompt_tokens: 300,
        completion_tokens: 25,
        prompt_tokens_details: { cached_tokens: 180 },
      },
    } as any);
    const page2: PageKey = { ...page, url: "https://example.test/cached" };
    const r1 = await h.service.start("owner", page2, false, false);
    const res1 = await h.result(r1.requestId!);
    expect(res1.usage?.cachedInput).toBe(180);
    await vi.waitFor(async () => {
      const sum1 = await usageSummary(h.db, 30);
      expect(sum1.models[0]?.cachedInputTokens).toBe(180);
    });
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("invalidates preparedCache and enforces portraitFreshness when switching between soft and strict", async () => {
  const h = await fixture();
  try {
    await h.vault.save({
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://models.example/v1",
      model: "gpt-6-luna",
      expectedRevision: 1,
      secret: "fixture-only",
    });
    await h.vault.save({
      capability: "text",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://models.example/v1",
      model: "gpt-5.4-mini",
      expectedRevision: 0,
      secret: "fixture-only",
    });
    for (let i = 1; i <= 6; i++) {
      await h.g.create({
        parentId: "folder",
        title: `Bookmark ${i}`,
        url: `https://bm.example/${i}`,
      });
    }
    await h.refresh();
    await h.finish();
    const folders = await h.db.folders.toArray();
    const bookmarks = await h.db.bookmarks.toArray();
    const targetFolder = folders.find((f) => f.id === "folder")!;
    const input = await portraitInput(
      targetFolder,
      folders,
      bookmarks.filter((b) => b.parentId === "folder"),
      [],
      1,
      [],
    );
    await h.db.portraits.put({
      folderId: "folder",
      sourceHash: input.sourceHash,
      structuralHash: input.structuralHash,
      baselineBookmarkIds: input.bookmarkIds,
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: input.titles.length,
      pagesRead: 0,
      pagesAvailable: 0,
      updatedAt: Date.now(),
      usage: { requests: 1, measured: 1, input: 100, output: 40 },
      portrait: {
        purpose: "软过期沿用目录用途",
        includes: ["Playwright"],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
    });
    await h.db.meta.put({ key: "portraitRevision", value: 1 });
    // Add 1 bookmark (diff=1 < 5 and < ceil(7 * 0.2)=2) -> soft-stale!
    await h.g.create({
      parentId: "folder",
      title: "Extra 7",
      url: "https://bm.example/7",
    });
    await h.refresh();
    await h.finish();

    const prompts: string[] = [];
    h.transport.mockImplementation((async (_c: any, _p: string, body: any) => {
      prompts.push(JSON.stringify(body.messages));
      return {
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                matches: [{ key: "f0", score: 0.9, reason: "匹配" }],
              }),
            },
          },
        ],
      };
    }) as any);

    const textCfg = (await h.vault.config("text"))!;
    const softCheck = await resolveCurrentPortraits(
      h.db,
      textCfg,
      [],
      [],
      "soft",
    );
    const strictCheck = await resolveCurrentPortraits(
      h.db,
      textCfg,
      [],
      [],
      "strict",
    );
    expect(softCheck.purposes.get("folder")).toBe("软过期沿用目录用途");
    expect(strictCheck.purposes.get("folder")).toBeUndefined();

    const portraitsSpy = vi.spyOn(h.db.portraits, "toArray");
    h.settings({
      ...recommendationDefaults,
      enabled: true,
      portraitFreshness: "soft",
      revision: 1,
    });
    const softRun = await h.service.start("owner", page, false, false);
    await h.result(softRun.requestId!);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("软过期沿用目录用途");
    expect(portraitsSpy).toHaveBeenCalledTimes(1);

    h.settings({
      ...recommendationDefaults,
      enabled: true,
      portraitFreshness: "strict",
      revision: 2,
    });
    const strictRun = await h.service.start("owner", page, false, false);
    const strictRes = await h.result(strictRun.requestId!);
    expect(strictRes.status).toBe("basic");
    expect(portraitsSpy).toHaveBeenCalledTimes(2);
    expect(prompts).toHaveLength(2);
    const strictAfter = await resolveCurrentPortraits(
      h.db,
      textCfg,
      [],
      [],
      "strict",
    );
    expect(portraitsSpy).toHaveBeenCalledTimes(2);
    expect(strictAfter.purposes.get("folder")).toBeUndefined();
    expect(await h.port.settings()).toMatchObject({
      portraitFreshness: "strict",
    });
    expect(prompts[1]).not.toContain("软过期沿用目录用途");
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("prewarm warms local prepared context with zero network calls and shares a single bookmarks read with start", async () => {
  const h = await fixture();
  try {
    const bookmarksSpy = vi.spyOn(h.db.bookmarks, "toArray");

    // Disabled recommendations must not touch IndexedDB or network during prewarm.
    h.settings({ ...recommendationDefaults, enabled: false });
    await h.service.prewarm();
    expect(bookmarksSpy).not.toHaveBeenCalled();
    expect(h.transport).not.toHaveBeenCalled();

    // Enabled recommendations warm local cache with a single bookmarks read and zero network calls.
    h.settings({ ...recommendationDefaults, enabled: true });
    await h.service.prewarm();
    expect(bookmarksSpy).toHaveBeenCalledTimes(1);
    expect(h.transport).not.toHaveBeenCalled();

    // Subsequent recommendation start reuses the prewarmed context without re-reading bookmarks.
    const started = await h.service.start("owner", page, false, false);
    const result = await h.result(started.requestId!);
    expect(result.best).not.toBeNull();
    expect(bookmarksSpy).toHaveBeenCalledTimes(1);
    expect(result.timings.prepare).toBeGreaterThanOrEqual(0);
  } finally {
    h.service.invalidate();
    h.close();
  }
});

it("enforces semanticTimeoutMs in TypeSafe Jev fast mode instead of hanging on a stalled embedding call", async () => {
  const h = await fixture();
  try {
    // Seed 260 folders (> 255 TypeSafe Jev single-call cap) so TypeSafe Jev enters semantic recall.
    const extraFolders = Array.from({ length: 260 }, (_, i) => ({
      id: `tf-${i}`,
      parentId: "bar",
      title: `Topic ${i}`,
      path: `书签栏 / Topic ${i}`,
      index: i + 1,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    }));
    await h.db.folders.bulkPut(extraFolders);
    await h.db.meta.put({ key: "treeRevision", value: 2 });
    await h.configure();
    const embCfg = (await h.vault.config("embedding"))!;
    vi.spyOn(h.indexer, "indexProgress").mockResolvedValue([
      {
        id: "semantic",
        status: "ready",
        stale: false,
        incompleteVectors: false,
        configRevision: embCfg.revision,
      } as any,
    ]);
    vi.spyOn(h.indexer, "searchVectors").mockResolvedValue([]);
    let embedSignal: AbortSignal | undefined;
    const baseImpl = h.transport.getMockImplementation()!;
    h.transport.mockImplementation((async (
      cfg: any,
      path: string,
      body: any,
      sig?: AbortSignal,
    ) => {
      if (path === "embeddings") {
        embedSignal = sig;
        return new Promise((_resolve, reject) => {
          sig?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        });
      }
      return baseImpl(cfg, path, body, sig);
    }) as any);

    h.settings({
      ...recommendationDefaults,
      enabled: true,
      strategy: "fast",
      semanticEnabled: true,
      semanticSkipFolderLimit: 0,
      semanticTimeoutMs: 120,
    });

    const startedAt = Date.now();
    const started = await h.service.start("owner", page, false, false);
    const res = await h.result(started.requestId!);
    const elapsed = Date.now() - startedAt;

    expect(res.status).toBe("basic");
    expect(res.best).not.toBeNull();
    expect(embedSignal?.aborted).toBe(true);
    expect(elapsed).toBeLessThan(2000);
  } finally {
    h.service.invalidate();
    h.close();
  }
});
