// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Database,
  recordUsage,
  usageSummary,
} from "../../src/storage/database";
import { Providers } from "../../src/providers/client";
import { defaults } from "../../src/providers/config";
import { buildPortrait } from "../../src/portraits/builder";
import { mountUsageSettings } from "../../src/ui/usage-settings";
import { indexHarness } from "../helpers/index-harness";

describe("local usage tracking across all model capabilities", () => {
  it("records portrait generation usage under text capability", async () => {
    const db = new Database(`portrait-usage-${crypto.randomUUID()}`);
    try {
      const providers = new Providers(async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                purpose: "前端工程参考资料",
                includes: ["TypeScript"],
                excludes: [],
                distinctions: [],
                needsMore: false,
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 320, completion_tokens: 80 },
      }));
      const config = {
        ...defaults("text"),
        provider: "OpenAI" as const,
        model: "gpt-6.2-sol",
        revision: 1,
      };
      await buildPortrait(
        db,
        providers,
        config,
        {
          folder: {
            id: "f1",
            parentId: "1",
            title: "前端",
            path: "书签栏 / 前端",
            index: 0,
            canAddChildren: true,
            canModifySelf: true,
            revision: 1,
          },
          titles: [
            {
              id: "b1",
              parentId: "f1",
              index: 0,
              title: "TS Handbook",
              url: "https://docs.example/ts",
            },
          ],
          sourceHash: "hash-1",
          neighbors: [],
        },
        {
          read: async (title, url) => ({
            title,
            url,
            available: true,
            text: "TypeScript documentation",
          }),
          check: async () => {},
        },
        new AbortController().signal,
      );
      const summary = await usageSummary(db, 30);
      expect(summary.totals).toEqual({
        requests: 1,
        inputTokens: 320,
        outputTokens: 80,
      });
      expect(summary.models).toEqual([
        {
          capability: "text",
          provider: "OpenAI",
          model: "gpt-6.2-sol",
          requests: 1,
          inputTokens: 320,
          outputTokens: 80,
        },
      ]);
    } finally {
      db.close();
      await db.delete();
    }
  });

  it("records semantic embedding indexing usage under embedding capability", async () => {
    const h = await indexHarness();
    try {
      h.setTransport(async (body) => ({
        data: body.input.map((_: string, index: number) => ({
          index,
          embedding: [1, 0.5],
        })),
        usage: { prompt_tokens: 64 },
      }));
      await h.refresh();
      await h.finish();
      await h.configure("text-embedding-3-small");
      await h.indexer.startSemantic(true);
      for (let n = 0; n < 20 && (await h.indexer.runBatch("semantic")); n++) {}
      const summary = await usageSummary(h.db, 30);
      expect(
        summary.models.some(
          (m) =>
            m.capability === "embedding" &&
            m.model === "text-embedding-3-small" &&
            m.requests >= 1 &&
            m.inputTokens >= 64,
        ),
      ).toBe(true);
    } finally {
      h.close();
    }
  });

  it("passes model config to Providers.measure callbacks", async () => {
    const seenReqs: string[] = [];
    const seenUsage: [number, number, string][] = [];
    const providers = new Providers(async () => ({
      data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }],
      usage: { prompt_tokens: 45 },
    }));
    const measured = providers.measure(
      (cfg) => seenReqs.push(`${cfg.capability}:${cfg.model}`),
      (i, o, cfg) => seenUsage.push([i, o, `${cfg.capability}:${cfg.model}`]),
    );
    await measured.embed(
      {
        ...defaults("embedding"),
        provider: "OpenAI",
        model: "text-embedding-3-small",
      },
      ["hello"],
    );
    expect(seenReqs).toEqual(["embedding:text-embedding-3-small"]);
    expect(seenUsage).toEqual([[45, 0, "embedding:text-embedding-3-small"]]);
  });

  it("accumulates cachedInputTokens across legacy and cached rows while omitting zero totals", async () => {
    const db = new Database(`cached-usage-${crypto.randomUUID()}`);
    try {
      const today = new Date().toISOString().slice(0, 10);
      await db.usageLogs.put({
        id: `${today}:text:Anthropic:claude-sonnet-4-6`,
        day: today,
        capability: "text",
        provider: "Anthropic",
        model: "claude-sonnet-4-6",
        requests: 1,
        inputTokens: 500,
        outputTokens: 100,
        updatedAt: Date.now() - 1000,
      });

      await recordUsage(db, {
        capability: "text",
        provider: "Anthropic",
        model: "claude-sonnet-4-6",
        requests: 2,
        inputTokens: 1000,
        outputTokens: 200,
        cachedInputTokens: 600,
      });
      await recordUsage(db, {
        capability: "jev",
        provider: "OpenAI",
        model: "gpt-5.4-mini",
        requests: 1,
        inputTokens: 300,
        outputTokens: 50,
        cachedInputTokens: 0,
      });

      const summary = await usageSummary(db, 30);
      expect(summary.totals).toEqual({
        requests: 4,
        inputTokens: 1800,
        outputTokens: 350,
        cachedInputTokens: 600,
      });
      expect(summary.models).toEqual([
        {
          capability: "text",
          provider: "Anthropic",
          model: "claude-sonnet-4-6",
          requests: 3,
          inputTokens: 1500,
          outputTokens: 300,
          cachedInputTokens: 600,
        },
        {
          capability: "jev",
          provider: "OpenAI",
          model: "gpt-5.4-mini",
          requests: 1,
          inputTokens: 300,
          outputTokens: 50,
        },
      ]);
      expect(Object.hasOwn(summary.models[1]!, "cachedInputTokens")).toBe(
        false,
      );
    } finally {
      db.close();
      await db.delete();
    }
  });
});

describe("usage settings dashboard UI", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("renders cached input tokens KPI card with hit rate percentage and safe 0% fallback", async () => {
    let payload: any = {
      days: 30,
      totals: {
        requests: 5,
        inputTokens: 1500,
        outputTokens: 300,
        cachedInputTokens: 500,
      },
      models: [],
    };
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async () => ({ ok: true, data: payload }),
      },
    });

    const root = document.createElement("div");
    document.body.append(root);
    mountUsageSettings(root);

    await vi.waitFor(() =>
      expect(root.querySelectorAll(".usage-stat")).toHaveLength(5),
    );
    const stats = [...root.querySelectorAll(".usage-stat")];
    const cachedCard = stats.find((el) =>
      el.textContent?.includes("缓存命中 Tokens"),
    )!;
    expect(cachedCard).toBeDefined();
    expect(cachedCard.querySelector(".usage-stat-value")!.textContent).toBe(
      "500",
    );
    expect(cachedCard.querySelector(".usage-stat-sub")!.textContent).toBe(
      "命中率 33.3%",
    );

    payload = {
      days: 7,
      totals: {
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
      },
      models: [],
    };
    root.querySelector<HTMLButtonElement>(".filter-pill")!.click();
    await vi.waitFor(() =>
      expect(
        root
          .querySelectorAll(".usage-stat")[3]!
          .querySelector(".usage-stat-sub")!.textContent,
      ).toBe("命中率 0%"),
    );
    expect(
      root
        .querySelectorAll(".usage-stat")[3]!
        .querySelector(".usage-stat-value")!.textContent,
    ).toBe("0");
  });

  it("ignores stale out-of-order usage-summary-get responses when switching periods quickly", async () => {
    let resolve7d: ((value: any) => void) | null = null;
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (request: any) => {
          if (request.type === "usage-summary-get" && request.days === 7) {
            return new Promise((resolve) => {
              resolve7d = resolve;
            });
          }
          return {
            ok: true,
            data: {
              days: request.days ?? 30,
              totals: {
                requests: request.days === 30 ? 42 : 30,
                inputTokens: 1000,
                outputTokens: 200,
                cachedInputTokens: 250,
              },
              models: [],
            },
          };
        },
      },
    });

    const root = document.createElement("div");
    document.body.append(root);
    mountUsageSettings(root);

    const pills = root.querySelectorAll<HTMLButtonElement>(".filter-pill");
    const btn7 = pills[0]!;
    const btn30 = pills[1]!;

    await vi.waitFor(() =>
      expect(root.querySelectorAll(".usage-stat")).toHaveLength(5),
    );

    // Click 7d (slow), then immediately click 30d (fast).
    btn7.click();
    await vi.waitFor(() => expect(resolve7d).not.toBeNull());
    btn30.click();

    await vi.waitFor(() =>
      expect(root.querySelector(".usage-stat-value")!.textContent).toBe("42"),
    );
    expect(btn30.getAttribute("aria-pressed")).toBe("true");

    // Stale 7d response arrives after 30d has rendered and must be ignored.
    resolve7d!({
      ok: true,
      data: {
        days: 7,
        totals: {
          requests: 7,
          inputTokens: 100,
          outputTokens: 20,
          cachedInputTokens: 10,
        },
        models: [],
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(btn30.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector(".usage-stat-value")!.textContent).toBe("42");
  });
});
