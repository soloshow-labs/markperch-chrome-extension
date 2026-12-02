import { expect, it, vi } from "vitest";
import type { Folder } from "../../src/contracts/domain";
import {
  defaults,
  presets,
  ServiceError,
  type ModelConfig,
} from "../../src/providers/config";
import * as evidencePacking from "../../src/recommendation/evidence-packing";
import {
  recommend,
  type RecommendationDependencies,
} from "../../src/recommendation/orchestrator";
import {
  extractPartialDecision,
  formatStaticCatalog,
} from "../../src/recommendation/decision-llm";
import type {
  PageEvidence,
  RecommendationPreview,
} from "../../src/recommendation/types";
const evidence: PageEvidence = {
  title: "模型训练",
  url: "https://example.test/train",
  description: "",
  headings: ["Training"],
  text: "Learn model training",
  truncated: false,
  mode: "body",
};
const folders = (count: number): Folder[] =>
  Array.from({ length: count }, (_, i) => ({
    id: String(i),
    parentId: "root",
    title: `分类${i}`,
    path: `AI / 分类${i}`,
    canAddChildren: true,
    canModifySelf: true,
    index: i,
    revision: 1,
  }));
function fixture(count = 600) {
  const visited = new Set<string>();
  let active = 0,
    maximum = 0;
  const choice = vi.fn(
    async (_config, _state, criteria: Record<string, string>) => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      const keys = Object.keys(criteria);
      expect(keys.length).toBeLessThanOrEqual(255);
      for (const description of Object.values(criteria)) {
        const id = description.match(/分类(\d+)/)?.[1];
        if (id) visited.add(id);
      }
      active--;
      return {
        choice: keys[1]!,
        confidence: 1,
        probabilities: Object.fromEntries(
          keys.map((k, i) => [k, i === 1 ? 1 : 0]),
        ),
      };
    },
  );
  const deps: RecommendationDependencies = {
    jev: {
      ...defaults("jev"),
      provider: "TypeSafe",
      protocol: "typesafe-jev",
      endpoint: presets.TypeSafe,
      model: "jev-latest",
    },
    embedding: { ...defaults("embedding") },
    text: { ...defaults("text") },
    profiles: new Map(),
    preferences: [],
    semanticReady: true,
    providers: {
      choice,
      suitability: vi.fn(async (_c, _s, candidates) =>
        Object.fromEntries(Object.keys(candidates).map((k) => [k, 0.9])),
      ),
      text: vi.fn(async () => "Training page"),
      embed: vi.fn(async () => [new Float32Array([1, 2])]),
    },
    lexical: vi.fn(async () => [
      {
        folderId: "0",
        title: "分类0",
        path: "AI / 分类0",
        rank: 0,
        source: "title" as const,
      },
    ]),
    semantic: vi.fn(async () => ["1"]),
    check: vi.fn(async () => {}),
  };
  return {
    deps,
    visited,
    maximum: () => maximum,
    run: (deep = false, signal = new AbortController().signal) =>
      recommend(folders(count), evidence, deep, deps, signal),
  };
}
it("covers 600 folders with bounded concurrent baseline and never pads zero-probability alternatives", async () => {
  const h = fixture();
  const result = await h.run();
  expect(h.visited.size).toBe(600);
  expect(h.maximum()).toBeLessThanOrEqual(5);
  expect(result.status).toBe("complete");
  expect(result.best).not.toBeNull();
  expect(result.alternatives).toEqual([]);
  expect(h.deps.providers.text).not.toHaveBeenCalled();
});
it("compresses long page text during screening, emits progress stages, and uses structured folderPurposes", async () => {
  const h = fixture(160);
  const stages: string[] = [];
  h.deps.onStage = (stage) => stages.push(stage);
  h.deps.folderPurposes = new Map([["0", "Structured English purpose"]]);
  const longEvidence: PageEvidence = {
    ...evidence,
    text: "Machine learning training workflow and evaluation guide. ".repeat(
      120,
    ),
  };
  const result = await recommend(
    folders(160),
    longEvidence,
    false,
    h.deps,
    new AbortController().signal,
  );
  expect(result.status).toBe("complete");
  expect(stages).toEqual(["recalling", "ranking", "verifying"]);
  const firstCall = vi.mocked(h.deps.providers.choice).mock.calls[0]!;
  // Compact screening state stays well below raw 6000-char payload so 160 folders fit in 1 group.
  expect(firstCall[1].length).toBeLessThan(2000);
  expect(JSON.stringify(firstCall[2])).toContain("Structured English purpose");
});
it("query embedding starts before baseline finishes", async () => {
  const h = fixture();
  h.deps.providers.embed = vi.fn(async () => {
    expect(h.visited.size).toBeLessThan(600);
    return [new Float32Array([1, 2])];
  });
  await h.run();
  expect(h.deps.providers.embed).toHaveBeenCalledTimes(1);
});
it("uses sanitized page identity for local recall without an extra provider request", async () => {
  const h = fixture(3);
  await recommend(
    folders(3),
    {
      ...evidence,
      title: "Flow",
      headings: [],
      url: "https://user:secret@labs.google/fx/tools/flow?key=private#fragment",
    },
    false,
    h.deps,
    new AbortController().signal,
  );
  const query = vi.mocked(h.deps.lexical).mock.calls[0]![0];
  expect(query).toContain("https://labs.google/fx/tools/flow");
  expect(query).not.toMatch(/secret|private|fragment/);
  expect(h.deps.providers.text).not.toHaveBeenCalled();
  // Direct-final Jev on <=48 folders covers all candidates without needing an embedding call.
  expect(h.deps.providers.embed).not.toHaveBeenCalled();
});
it("uses the shared reference projection only for bounded finalists", async () => {
  const h = fixture(3);
  const reference = vi.fn(
    (ids: string[]) =>
      new Map(ids.map((id) => [id, `分类${id} · shared-reference-evidence`])),
  );
  h.deps.referenceEvidence = reference;
  await h.run();
  expect(reference).toHaveBeenCalledTimes(1);
  expect(reference.mock.calls[0]![0].length).toBeLessThanOrEqual(64);
  expect(vi.mocked(h.deps.providers.suitability).mock.calls[0]?.[2]).toEqual(
    expect.objectContaining({
      f0: expect.stringContaining("shared-reference-evidence"),
    }),
  );
});

it.each([undefined, "bookmark"] as const)(
  "uses independent suitability to reject unrelated folders under %s policy",
  async (policy) => {
    const h = fixture(3);
    h.deps.policy = policy;
    h.deps.providers.suitability = vi.fn(async (_c, _s, candidates) =>
      Object.fromEntries(Object.keys(candidates).map((k) => [k, 0.1])),
    );
    const result = await h.run();
    expect(result.status).toBe("no-match");
    expect(result.best).toBeNull();
  },
);
it("keeps successful Jev results when only embedding fails", async () => {
  const h = fixture(60);
  h.deps.providers.embed = vi.fn(async () => {
    throw new ServiceError("timeout");
  });
  const result = await h.run();
  expect(result.status).toBe("basic");
  expect(result.best).not.toBeNull();
});
it("retains local evidence without automatically selecting it when Jev fails", async () => {
  const h = fixture(3);
  h.deps.providers.choice = vi.fn(async () => {
    throw new ServiceError("auth");
  });
  const result = await h.run();
  expect(result.status).toBe("incomplete");
  expect(result.best).toBeNull();
  expect(result.local).toHaveLength(1);
  expect(result.errorCode).toBe("auth");
  expect(h.deps.providers.text).not.toHaveBeenCalled();
});
it("calls the text model only for explicit deep analysis and drops changed versions", async () => {
  const h = fixture(3);
  await h.run(true);
  expect(h.deps.providers.text).toHaveBeenCalledTimes(1);
  h.deps.check = async () => {
    throw new ServiceError("conflict");
  };
  expect((await h.run()).best).toBeNull();
});
it("cancellation prevents any new model call", async () => {
  const h = fixture();
  const abort = new AbortController();
  abort.abort();
  const result = await h.run(false, abort.signal);
  expect(result.errorCode).toBe("cancelled");
  expect(h.deps.providers.choice).not.toHaveBeenCalled();
  expect(h.deps.providers.embed).not.toHaveBeenCalled();
});

it("uses single-shot Chat LLM decision with reasons, scores and injection filtering for mainstream providers", async () => {
  const text = vi.fn(async () =>
    JSON.stringify({
      matches: [
        { key: "f2", score: 0.91, reason: "直接对应模型训练目录" },
        { key: "f0", score: 0.75, reason: "可作为备选学习资料" },
        { key: "injected-raw-id", score: 0.99, reason: "should be ignored" },
        { key: "f1", score: 0.3, reason: "below threshold" },
      ],
      noMatch: false,
      suggestedFolder: null,
    }),
  );
  const h = fixture(12);
  h.deps.jev = {
    ...defaults("jev"),
    provider: "DeepSeek",
    protocol: "openai",
    endpoint: presets.DeepSeek,
    model: "deepseek-flash",
  };
  h.deps.providers.text = text;
  const result = await h.run();
  expect(result.status).toBe("basic");
  expect(result.best).toBe("2");
  expect(result.alternatives).toEqual(["0"]);
  expect(result.reasons).toEqual({
    "2": "直接对应模型训练目录",
    "0": "可作为备选学习资料",
  });
  expect(result.scores).toEqual({ "2": 0.91, "0": 0.75 });
  expect(text).toHaveBeenCalledTimes(1);
  expect(h.deps.providers.choice).not.toHaveBeenCalled();
  expect(h.deps.providers.suitability).not.toHaveBeenCalled();
});

it("returns suggestedFolder when Chat LLM reports no-match", async () => {
  const h = fixture(5);
  h.deps.jev = { ...defaults("jev") };
  h.deps.providers.text = vi.fn(async () =>
    JSON.stringify({
      matches: [],
      noMatch: true,
      suggestedFolder: { parentKey: "f1", title: "小模型训练" },
    }),
  );
  const result = await h.run();
  expect(result.status).toBe("no-match");
  expect(result.best).toBeNull();
  expect(result.suggestedFolder).toEqual({
    parentId: "1",
    parentPath: "AI / 分类1",
    title: "小模型训练",
  });
});

it("accepts suggestedFolder.name alias from Chat LLM responses", async () => {
  const h = fixture(5);
  h.deps.jev = { ...defaults("jev") };
  h.deps.providers.text = vi.fn(async () =>
    JSON.stringify({
      matches: [],
      noMatch: true,
      suggestedFolder: { parentKey: "f1", name: "美食与烘焙" },
    }),
  );
  const result = await h.run();
  expect(result.status).toBe("no-match");
  expect(result.suggestedFolder).toEqual({
    parentId: "1",
    parentPath: "AI / 分类1",
    title: "美食与烘焙",
  });
});

it("runs fast shortlist first on >350 folders for non-caching endpoints and falls back to coarse scan on low confidence", async () => {
  let step = 0;
  const text = vi.fn(async (_c, prompt: string) => {
    step++;
    if (step === 1) {
      // Fast shortlist returns low confidence (< 0.72), triggering coarse fallback.
      return JSON.stringify({
        matches: [{ key: "f0", score: 0.55, reason: "弱匹配" }],
        noMatch: false,
      });
    }
    if (prompt.includes("FOLDERS (180)") || prompt.includes("FOLDERS (60)")) {
      return JSON.stringify({ keys: ["f0", "f1"] });
    }
    return JSON.stringify({
      matches: [{ key: "f0", score: 0.9, reason: "精排确认命中" }],
      noMatch: false,
    });
  });
  const h = fixture(420);
  h.deps.jev = {
    ...defaults("jev"),
    provider: "Ollama",
    endpoint: "http://localhost:11434/v1",
    model: "qwen2.5:7b",
  };
  h.deps.strategy = "fast";
  h.deps.providers.text = text;
  h.deps.lexical = vi.fn(async () =>
    Array.from({ length: 10 }, (_, i) => ({
      folderId: String(i),
      title: `分类${i}`,
      path: `AI / 分类${i}`,
      rank: i,
      source: "title" as const,
    })),
  );
  const result = await h.run();
  expect(result.status).toBe("complete");
  expect(result.best).not.toBeNull();
  // 1 fast shortlist + 3 coarse groups (180+180+60) + 1 final decision = 5 calls.
  expect(text).toHaveBeenCalledTimes(5);
});

it("places static folder catalog before dynamic page data with byte-identical cache prefix across pages", async () => {
  const captured: { prompt: string; cachePrefixLength?: number }[] = [];
  const h = fixture(8);
  h.deps.jev = { ...defaults("jev") };
  h.deps.providers.text = vi.fn(async (_c, prompt: string, _s, opts) => {
    captured.push({ prompt, cachePrefixLength: opts?.cachePrefixLength });
    return JSON.stringify({
      matches: [{ key: "f0", score: 0.88, reason: "匹配" }],
      noMatch: false,
      suggestedFolder: null,
    });
  });
  await h.run();
  await recommend(
    folders(8),
    {
      ...evidence,
      title: "Completely Different Second Webpage",
      url: "https://example.test/databases",
      text: "Brand new article content about databases.",
    },
    false,
    h.deps,
    new AbortController().signal,
  );
  expect(captured).toHaveLength(2);
  const [first, second] = captured;
  expect(first!.prompt.startsWith("FOLDERS (8):")).toBe(true);
  expect(first!.prompt.indexOf("FOLDERS (8):")).toBeLessThan(
    first!.prompt.indexOf("PAGE DATA"),
  );
  expect(first!.cachePrefixLength).toBeGreaterThan(20);
  expect(first!.cachePrefixLength).toBe(second!.cachePrefixLength);
  expect(first!.prompt.slice(0, first!.cachePrefixLength)).toBe(
    second!.prompt.slice(0, second!.cachePrefixLength),
  );
});

it("extracts completed partial matches mid-stream, emits instant local + AI previews, and bounds slow embeddings in fast mode", async () => {
  const list = folders(5);
  const mid =
    '{"matches":[{"key":"f3","score":0.92,"reason":"主题直接吻合"},{"key":"f1","score":0.7';
  const partial = extractPartialDecision(mid, list);
  expect(partial).toEqual({
    source: "ai",
    folders: [{ id: "3", title: "分类3", path: "AI / 分类3" }],
    reasons: { "3": "主题直接吻合" },
    scores: { "3": 0.92 },
  });

  const previews: RecommendationPreview[] = [];
  const h = fixture(8);
  h.deps.jev = { ...defaults("jev") };
  h.deps.semanticSkipFolderLimit = 0;
  h.deps.semanticTimeoutMs = 350;
  h.deps.quickLocalIds = ["4"];
  h.deps.onPreview = (p) => previews.push(p);
  let embedSignal: AbortSignal | undefined;
  // Simulate a sluggish embedding API (1500ms) — fast mode must abort at semanticTimeoutMs instead of stalling.
  h.deps.providers.embed = vi.fn(
    (_c, _t, sig) =>
      new Promise<Float32Array[]>((resolve) => {
        embedSignal = sig;
        setTimeout(() => resolve([new Float32Array([1, 2])]), 1500);
      }),
  );
  h.deps.providers.text = vi.fn(async (_c, _p, _s, opts) => {
    opts?.onDelta?.(mid);
    return JSON.stringify({
      matches: [
        { key: "f3", score: 0.92, reason: "主题直接吻合" },
        { key: "f1", score: 0.78, reason: "相关备选" },
      ],
      noMatch: false,
      suggestedFolder: null,
    });
  });

  const began = performance.now();
  const result = await h.run();
  const elapsed = performance.now() - began;
  expect(elapsed).toBeLessThan(1000);
  expect(embedSignal?.aborted).toBe(true);
  expect(result.status).toBe("basic");
  expect(result.best).toBe("3");
  expect(previews.map((p) => p.source)).toEqual(["local", "ai"]);
  expect(previews[0]!.folders.map((f) => f.id)).toEqual(["4", "0"]);
  expect(previews[1]!.folders.map((f) => f.id)).toEqual(["3"]);
});

it("hierarchically reduces >64 coarse candidates on 1,981 folders without dropping tail groups or local recall", async () => {
  const h = fixture(1981);
  h.deps.jev = { ...defaults("jev") };
  h.deps.strategy = "thorough";
  h.deps.lexical = vi.fn(async () => [
    {
      folderId: "1980",
      title: "分类1980",
      path: "AI / 分类1980",
      rank: 0,
      source: "title" as const,
    },
  ]);
  let finalPromptSeen = "";
  h.deps.providers.text = vi.fn(async (_c, prompt: string, _s, opts) => {
    const lines = prompt.split("\n").filter((l) => /^f\d+\s*\|/.test(l));
    const targetLine = lines.find((l) => l.includes("AI / 分类1980"));
    const targetKey = targetLine?.match(/^(f\d+)/)?.[1];
    if (opts?.system?.includes('{"keys"')) {
      // Coarse & reduction rounds: always pick up to 6 keys including 分类1980 whenever present.
      const keys = lines.slice(0, 6).map((l) => l.match(/^(f\d+)/)![1]!);
      if (targetKey && !keys.includes(targetKey))
        keys[keys.length - 1] = targetKey;
      return JSON.stringify({ keys });
    }
    finalPromptSeen = prompt;
    expect(targetKey).toBeDefined();
    return JSON.stringify({
      matches: [{ key: targetKey!, score: 0.95, reason: "尾部目录精准命中" }],
      noMatch: false,
      suggestedFolder: null,
    });
  });

  const result = await h.run();
  expect(result.status).toBe("complete");
  expect(result.best).toBe("1980");
  expect(finalPromptSeen).toContain("AI / 分类1980");
});

it("formats nested folders as a lossless > tree catalog and trims examples only for portraited folders", async () => {
  const nested: Folder[] = [
    {
      id: "l1",
      parentId: "root",
      title: "开发与工程",
      path: "书签栏 / 开发与工程",
      canAddChildren: true,
      canModifySelf: true,
      index: 0,
      revision: 1,
    },
    {
      id: "l2",
      parentId: "l1",
      title: "浏览器自动化",
      path: "书签栏 / 开发与工程 / 浏览器自动化",
      canAddChildren: true,
      canModifySelf: true,
      index: 0,
      revision: 1,
    },
    {
      id: "l3",
      parentId: "l2",
      title: "Playwright",
      path: "书签栏 / 开发与工程 / 浏览器自动化 / Playwright",
      canAddChildren: true,
      canModifySelf: true,
      index: 0,
      revision: 1,
    },
  ];
  const catalog = formatStaticCatalog(nested);
  const lines = catalog.split("\n");
  expect(lines).toEqual([
    "f0 | 书签栏 / 开发与工程",
    "f1 | > 浏览器自动化",
    "f2 | >> Playwright",
  ]);
  // Verify lossless full-path reconstruction from the compact tree representation.
  const stack: string[] = [];
  const reconstructed = new Map<string, string>();
  for (const line of lines) {
    const [, key, body] = line.match(/^(f\d+)\s*\|\s*([^|]+)/)!;
    const depthMatch = body!.trim().match(/^(>+)\s+(.+)$/);
    const depth = depthMatch ? depthMatch[1]!.length : 0;
    const label = depthMatch ? depthMatch[2]!.trim() : body!.trim();
    stack.length = depth;
    const full = depth === 0 ? label : `${stack[depth - 1]} / ${label}`;
    stack[depth] = full;
    reconstructed.set(key!, full);
  }
  nested.forEach((f, i) => expect(reconstructed.get(`f${i}`)).toBe(f.path));

  // Verify purpose-aware dynamic examples: portraited folder gets 2 titles; un-portraited retains 3.
  let seenPrompt = "";
  const h = fixture(3);
  h.deps.jev = { ...defaults("jev") };
  h.deps.folderPurposes = new Map([["l2", "自动化测试与爬虫工具"]]);
  h.deps.referenceEvidence = () =>
    new Map([
      [
        "l1",
        JSON.stringify({
          historicalExamples: [
            { title: "One" },
            { title: "Two" },
            { title: "Three" },
          ],
        }),
      ],
      [
        "l2",
        JSON.stringify({
          historicalExamples: [
            { title: "Alpha" },
            { title: "Beta" },
            { title: "Gamma" },
          ],
        }),
      ],
    ]);
  h.deps.providers.text = vi.fn(async (_c, prompt: string) => {
    seenPrompt = prompt;
    return JSON.stringify({
      matches: [{ key: "f1", score: 0.92, reason: "命中自动化目录" }],
    });
  });
  const res = await recommend(
    nested,
    evidence,
    false,
    h.deps,
    new AbortController().signal,
  );
  expect(res.best).toBe("l2");
  expect(seenPrompt).toContain("f0: One; Two; Three");
  expect(seenPrompt).toContain("f1: Alpha; Beta");
  expect(seenPrompt).not.toContain("Gamma");
});

it("skips redundant coarse Jev round and unused embedding on <=48 folders while verifying all top-8 candidates without dropping alternatives", async () => {
  const h = fixture(20);
  h.deps.providers.embed = vi.fn(
    () => new Promise<Float32Array[]>(() => {}), // Would hang forever if awaited!
  );
  h.deps.providers.choice = vi.fn(async (_c, _s, criteria) => {
    const keys = Object.keys(criteria).filter((k) => k !== "none");
    return {
      choice: keys[0]!,
      confidence: 0.9,
      probabilities: Object.fromEntries([
        ["none", 0.01],
        [keys[0]!, 0.72],
        [keys[1]!, 0.18],
        [keys[2]!, 0.06],
        [keys[3]!, 0.02],
        [keys[4]!, 0.004], // < 1% tail that passes suitability -> kept as alternative!
        [keys[5]!, 0.003],
        [keys[6]!, 0.002],
        [keys[7]!, 0.001],
      ]),
    };
  });
  h.deps.providers.suitability = vi.fn(async (_c, _s, candidates) =>
    Object.fromEntries(
      Object.keys(candidates).map((k) => [
        k,
        k === "f0" || k === "f4" ? 0.91 : 0.2,
      ]),
    ),
  );
  const result = await h.run();
  expect(result.status).toBe("basic");
  // Single direct choice call + single suitability call, zero unused embedding calls!
  expect(h.deps.providers.choice).toHaveBeenCalledTimes(1);
  expect(h.deps.providers.suitability).toHaveBeenCalledTimes(1);
  expect(h.deps.providers.embed).not.toHaveBeenCalled();
  // Both primary (0) and low-probability valid alternative (4) are returned in ONE suitability call.
  expect(result.best).toBe("0");
  expect(result.alternatives).toEqual(["4"]);
});

it("keeps static catalog 100% cache-stable across leaf saves AND empty-parent 0->1 first saves, moves EMPTY CONTAINERS and details to dynamic suffix, covers all <=32 folders, and wakes cross-lingual examples", async () => {
  const tree: Folder[] = [
    {
      id: "g-dev",
      parentId: "root",
      title: "开发与工程",
      path: "书签栏 / 开发与工程",
      canAddChildren: true,
      canModifySelf: true,
      index: 0,
      revision: 1,
    },
    {
      id: "auto",
      parentId: "g-dev",
      title: "浏览器自动化",
      path: "书签栏 / 开发与工程 / 浏览器自动化",
      canAddChildren: true,
      canModifySelf: true,
      index: 0,
      revision: 1,
    },
    {
      id: "empty-leaf",
      parentId: "g-dev",
      title: "性能调优",
      path: "书签栏 / 开发与工程 / 性能调优",
      canAddChildren: true,
      canModifySelf: true,
      index: 1,
      revision: 1,
    },
    ...Array.from({ length: 34 }, (_, i) => ({
      id: `extra-${i}`,
      parentId: "g-dev",
      title: `其他目录${i}`,
      path: `书签栏 / 开发与工程 / 其他目录${i}`,
      canAddChildren: true,
      canModifySelf: true,
      index: i + 2,
      revision: 1,
    })),
  ];

  const portraits = new Map([
    [
      "auto",
      {
        purpose: "端到端测试与无头浏览器工具",
        includes: ["Playwright", "Puppeteer", "CDP"],
        distinctions: ["不含普通浏览器插件"],
      },
    ],
  ]);
  const countsInitial = new Map([
    ["g-dev", 0],
    ["auto", 15],
    ["empty-leaf", 0],
  ]);
  const countsAfterLeafSave = new Map([
    ["g-dev", 0],
    ["auto", 16],
    ["empty-leaf", 0],
  ]);
  const countsAfterGroupFirstSave = new Map([
    ["g-dev", 1], // 0 -> 1 first bookmark in empty parent container!
    ["auto", 16],
    ["empty-leaf", 0],
  ]);
  const catalog = formatStaticCatalog(tree.slice(0, 3));
  expect(catalog.split("\n")).toEqual([
    "f0 | 书签栏 / 开发与工程",
    "f1 | > 浏览器自动化",
    "f2 | > 性能调优",
  ]);

  const capturedPrompts: string[] = [];
  const capturedPrefixes: string[] = [];
  let capturedSystem = "";
  const h = fixture(3);
  h.deps.jev = { ...defaults("jev") };
  h.deps.folderPortraits = portraits;
  h.deps.folderCounts = countsInitial;
  h.deps.lexical = vi.fn(async () => []);
  h.deps.semanticReady = false;
  h.deps.referenceRank = vi.fn(async () => ["auto"]);
  const refEvidence = vi.fn((ids: string[]) => {
    const map = new Map<string, string>();
    if (ids.includes("auto"))
      map.set(
        "auto",
        JSON.stringify({
          historicalExamples: [
            { title: "Playwright E2E Testing" },
            { title: "Puppeteer Headless API" },
            { title: "CDP Protocol Docs" },
          ],
        }),
      );
    return map;
  });
  h.deps.referenceEvidence = refEvidence;
  h.deps.providers.text = vi.fn(async (_c, prompt: string, _s, opts) => {
    capturedPrompts.push(prompt);
    capturedPrefixes.push(prompt.slice(0, opts?.cachePrefixLength ?? 0));
    capturedSystem = opts?.system ?? "";
    return JSON.stringify({
      matches: [{ key: "f1", score: 0.94, reason: "命中自动化测试目录" }],
    });
  });

  const queryPage = {
    ...evidence,
    title: "Playwright Runner for Headless Chrome",
    tags: ["playwright", "e2e"],
    text: "Reliable cross-browser testing.",
  };

  // Run 1: initial counts (g-dev=0, auto=15)
  const result = await recommend(
    tree,
    queryPage,
    false,
    h.deps,
    new AbortController().signal,
  );
  // Run 2: after leaf bookmark save (auto 15->16)
  h.deps.folderCounts = countsAfterLeafSave;
  await recommend(tree, queryPage, false, h.deps, new AbortController().signal);
  // Run 3: after empty parent first bookmark save (g-dev 0->1)
  h.deps.folderCounts = countsAfterGroupFirstSave;
  await recommend(tree, queryPage, false, h.deps, new AbortController().signal);

  expect(result.best).toBe("auto");
  expect(refEvidence).toHaveBeenCalledWith(["auto"], expect.any(Object));
  // Static cache prefix stays 100% byte-identical across BOTH leaf saves AND empty-parent 0->1 saves!
  expect(capturedPrefixes[0]).toBe(capturedPrefixes[1]);
  expect(capturedPrefixes[0]).toBe(capturedPrefixes[2]);
  // Dynamic section reflects EMPTY CONTAINERS (f0) when g-dev=0, and omits f0 once g-dev=1!
  expect(capturedPrompts[0]).toContain(
    "FOLDER PURPOSES:\nf1: 端到端测试与无头浏览器工具",
  );
  expect(capturedPrompts[0]).toContain("EMPTY CONTAINERS: f0");
  expect(capturedPrompts[2]).not.toContain("EMPTY CONTAINERS:");
  expect(capturedPrompts[1]).toContain(
    "f1 (16): Playwright E2E Testing; Puppeteer Headless API | scope: Playwright, Puppeteer, CDP | vs: 不含普通浏览器插件",
  );
  expect(capturedPrompts[1]).not.toContain("CDP Protocol Docs");
  expect(capturedPrompts[1]).toContain('"tags":["playwright","e2e"]');
  expect(capturedSystem).toContain("EMPTY CONTAINERS");
  expect(capturedSystem).not.toMatch(/sparse|uncertain/);

  // For 25 (<=32) folders, ALL folders receive historical examples even when recall is empty.
  const ref25 = vi.fn((_ids: string[]) => new Map<string, string>());
  h.deps.referenceRank = vi.fn(async () => []);
  h.deps.referenceEvidence = ref25;
  await recommend(
    tree.slice(0, 25),
    evidence,
    false,
    h.deps,
    new AbortController().signal,
  );
  expect(ref25.mock.calls[0]![0]).toHaveLength(25);
});

it("falls back to char-bounded coarse groups when 350 deep folders would exceed the 96,000-char client input cap", async () => {
  const deepPrefix = "书签栏 / 深度嵌套工作空间归档分类目录 / ".repeat(4);
  const deepFolders: Folder[] = Array.from({ length: 350 }, (_, i) => ({
    id: `deep-${i}`,
    parentId: `orphan-parent-${i}`,
    title: `超长主题子目录名称编号_${i}_${"说明".repeat(25)}`,
    path: `${deepPrefix}超长主题子目录名称编号_${i}`,
    canAddChildren: true,
    canModifySelf: true,
    index: i,
    revision: 1,
  }));
  const portraits = new Map(
    deepFolders.map((f) => [
      f.id,
      {
        purpose: `用于收藏与${f.title}相关的深度工程实践、架构分析与长期参考文档资料合集`,
        includes: ["架构", "实践", "工具"],
        distinctions: ["不含临时草稿"],
      },
    ]),
  );
  const promptLengths: number[] = [];
  const h = fixture(3);
  h.deps.jev = { ...defaults("jev") };
  h.deps.strategy = "thorough";
  h.deps.folderPortraits = portraits;
  h.deps.providers.text = vi.fn(async (_c, prompt: string, _s, opts) => {
    promptLengths.push(prompt.length);
    // Enforce the exact client.ts 96,000-char hard limit!
    expect(prompt.length).toBeLessThanOrEqual(96_000);
    if (opts?.system?.includes('{"keys"'))
      return JSON.stringify({ keys: ["f0"] });
    return JSON.stringify({
      matches: [{ key: "f0", score: 0.9, reason: "分组精排命中" }],
    });
  });

  const result = await recommend(
    deepFolders,
    evidence,
    false,
    h.deps,
    new AbortController().signal,
  );
  expect(result.status).toBe("complete");
  expect(result.best).toBe("deep-0");
  // Must have grouped into multiple safe prompts rather than failing with 0 calls > 96,000 chars.
  expect(promptLengths.length).toBeGreaterThanOrEqual(2);
});

it("prevents Case B candidate detail starvation via group round-robin, recalled intersection, priority charBudget, and index-ordered output", async () => {
  const h = fixture(1050);
  h.deps.jev = { ...defaults("jev") };
  h.deps.strategy = "thorough";
  h.deps.lexical = vi.fn(async () => [
    {
      folderId: "1001",
      title: "分类1001",
      path: "AI / 分类1001",
      rank: 0,
      source: "title" as const,
    },
  ]);
  h.deps.folderCounts = new Map([
    ["1000", 12],
    ["1001", 9],
  ]);
  h.deps.referenceExamples = (ids) =>
    new Map(
      ids.map((id) => [
        id,
        id === "1000"
          ? ["TailGroupTop1Example"]
          : id === "1001"
            ? ["RecalledIntersectionExample"]
            : [`Ex-${id}`],
      ]),
    );
  let finalPrompt = "";
  h.deps.providers.text = vi.fn(async (_c, prompt: string, _s, opts) => {
    const lines = prompt.split("\n").filter((l) => /^f\d+\s*\|/.test(l));
    if (opts?.system?.includes('{"keys"')) {
      const has1000 = lines.find((l) => l.includes("AI / 分类1000"));
      const has1001 = lines.find((l) => l.includes("AI / 分类1001"));
      if (has1000 || has1001) {
        const picked = [
          has1000?.match(/^(f\d+)/)?.[1],
          has1001?.match(/^(f\d+)/)?.[1],
          ...lines.slice(0, 4).map((l) => l.match(/^(f\d+)/)![1]!),
        ].filter((k): k is string => Boolean(k));
        return JSON.stringify({ keys: picked });
      }
      return JSON.stringify({
        keys: lines.slice(0, 6).map((l) => l.match(/^(f\d+)/)![1]!),
      });
    }
    finalPrompt = prompt;
    const key1000 = lines
      .find((l) => l.includes("AI / 分类1000"))
      ?.match(/^(f\d+)/)?.[1];
    return JSON.stringify({
      matches: [{ key: key1000!, score: 0.91, reason: "尾组首位命中" }],
    });
  });

  const result = await h.run();
  expect(result.best).toBe("1000");
  expect(finalPrompt).toContain("TailGroupTop1Example");
  expect(finalPrompt).toContain("RecalledIntersectionExample");
  const detailsSection = finalPrompt
    .split("CANDIDATE DETAILS:\n")[1]!
    .split("\n\nPAGE DATA")[0]!;
  const emittedIndices = detailsSection
    .split("\n")
    .map((line) => Number(line.match(/^f(\d+)/)?.[1]));
  expect(emittedIndices).toEqual([...emittedIndices].sort((a, b) => a - b));
});

it("routes >150-folder hierarchical trees via adaptive branch frontier without sending the full tree for Chat (fast + thorough) and TypeSafe Jev", async () => {
  // Build a realistic 253-folder hierarchical bookmark tree: root + 12 branches * 20 leaves
  const tree: Folder[] = [
    {
      id: "root",
      parentId: "0",
      title: "书签栏",
      path: "书签栏",
      canAddChildren: true,
      canModifySelf: false,
      index: 0,
      revision: 1,
    },
  ];
  for (let b = 0; b < 12; b++) {
    tree.push({
      id: `branch-${b}`,
      parentId: "root",
      title: `大类${b}`,
      path: `书签栏 / 大类${b}`,
      canAddChildren: true,
      canModifySelf: true,
      index: b,
      revision: 1,
    });
    for (let l = 0; l < 20; l++) {
      tree.push({
        id: `leaf-${b}-${l}`,
        parentId: `branch-${b}`,
        title: `子目录${b}_${l}`,
        path: `书签栏 / 大类${b} / 子目录${b}_${l}`,
        canAddChildren: true,
        canModifySelf: true,
        index: l,
        revision: 1,
      });
    }
  }
  const sixRecalledHits = Array.from({ length: 8 }, (_, i) => ({
    folderId: `leaf-0-${i}`,
    title: `子目录0_${i}`,
    path: `书签栏 / 大类0 / 子目录0_${i}`,
    rank: i,
    source: "title" as const,
  }));

  // 1. Chat fast (1-step direct match): sends Top-40 shortlist + 12-branch skeleton, NEVER full 253 folders!
  const hFastDirect = fixture(1);
  hFastDirect.deps.jev = { ...defaults("jev"), provider: "OpenAI" };
  hFastDirect.deps.strategy = "fast";
  hFastDirect.deps.lexical = vi.fn(async () => sixRecalledHits);
  let fastDirectPrompt = "";
  hFastDirect.deps.providers.text = vi.fn(async (_c, prompt: string) => {
    fastDirectPrompt = prompt;
    return JSON.stringify({
      mode: "match",
      matches: [{ key: "f0", score: 0.94, reason: "候选精准命中" }],
    });
  });
  const resFastDirect = await recommend(
    tree,
    evidence,
    false,
    hFastDirect.deps,
    new AbortController().signal,
  );
  expect(resFastDirect.best).toBe("leaf-0-0");
  expect(hFastDirect.deps.providers.text).toHaveBeenCalledTimes(1);
  expect(fastDirectPrompt).toContain("BRANCH SKELETON (12):");
  expect(fastDirectPrompt).toContain("SHORTLIST CANDIDATES (");
  expect(fastDirectPrompt).not.toContain("FOLDERS (253):");

  // 2. Chat fast (2-step branch escape): model asks to expand branch 7 -> Step 2 ranks ONLY branch 7 (+ supplements)
  const hFastEscape = fixture(1);
  hFastEscape.deps.jev = { ...defaults("jev"), provider: "OpenAI" };
  hFastEscape.deps.strategy = "fast";
  hFastEscape.deps.lexical = vi.fn(async () => sixRecalledHits);
  const escapePrompts: string[] = [];
  hFastEscape.deps.providers.text = vi.fn(async (_c, prompt: string) => {
    escapePrompts.push(prompt);
    if (escapePrompts.length === 1) {
      return JSON.stringify({ mode: "expand", branches: ["b7"] });
    }
    const targetLine = prompt
      .split("\n")
      .find((line) => line.includes("子目录7_12"));
    const targetKey = targetLine?.match(/^(f\d+)/)?.[1] ?? "f0";
    return JSON.stringify({
      matches: [{ key: targetKey, score: 0.93, reason: "展开分支精准命中" }],
    });
  });
  const resFastEscape = await recommend(
    tree,
    evidence,
    false,
    hFastEscape.deps,
    new AbortController().signal,
  );
  expect(resFastEscape.best).toBe("leaf-7-12");
  expect(hFastEscape.deps.providers.text).toHaveBeenCalledTimes(2);
  expect(escapePrompts[0]).toContain("BRANCH SKELETON (12):");
  expect(escapePrompts[1]).toContain("子目录7_12");
  expect(escapePrompts[1]).not.toContain("子目录11_19");

  // 3. Chat thorough: fixed 2-stage adaptive tree routing (Step 1 branches -> Step 2 expanded branch subtree)
  const hThorough = fixture(1);
  hThorough.deps.jev = { ...defaults("jev"), provider: "OpenAI" };
  hThorough.deps.strategy = "thorough";
  const thoroughPrompts: string[] = [];
  hThorough.deps.providers.text = vi.fn(async (_c, prompt: string) => {
    thoroughPrompts.push(prompt);
    if (thoroughPrompts.length === 1) {
      return JSON.stringify({ branches: ["b9"] });
    }
    const targetLine = prompt
      .split("\n")
      .find((line) => line.includes("子目录9_5"));
    const targetKey = targetLine?.match(/^(f\d+)/)?.[1] ?? "f0";
    return JSON.stringify({
      matches: [{ key: targetKey, score: 0.91, reason: "两步骨架命中" }],
    });
  });
  const resThorough = await recommend(
    tree,
    evidence,
    false,
    hThorough.deps,
    new AbortController().signal,
  );
  expect(resThorough.best).toBe("leaf-9-5");
  expect(hThorough.deps.providers.text).toHaveBeenCalledTimes(2);
  expect(thoroughPrompts[0]).toContain("BRANCHES (12):");
  expect(thoroughPrompts[1]).toContain("子目录9_5");
  expect(thoroughPrompts[1]).not.toContain("子目录2_0");

  // 4. TypeSafe Jev: 2-stage adaptive tree routing (ONLY 2 choice calls + 1 suitability, NEVER full 253 folders!)
  const hJev = fixture(1);
  hJev.deps.semanticReady = false;
  hJev.deps.lexical = vi.fn(async () => sixRecalledHits);
  const jevCriteriaSizes: number[] = [];
  hJev.deps.providers.choice = vi.fn(
    async (_c, _s, criteria: Record<string, string>) => {
      const keys = Object.keys(criteria);
      jevCriteriaSizes.push(keys.length);
      if (jevCriteriaSizes.length === 1) {
        // Step 1: 12 branches + none = 13 options
        expect(criteria.b6).toContain("大类6");
        return {
          choice: "b6",
          confidence: 0.92,
          probabilities: Object.fromEntries(
            keys.map((k) => [k, k === "b6" ? 0.92 : 0]),
          ),
        };
      }
      // Step 2: expanded branch 6 (~21 folders) + local supplements (<= 40 total, NOT 253!)
      const targetKey =
        Object.entries(criteria).find(([, desc]) =>
          desc.includes("子目录6_14"),
        )?.[0] ?? keys[1]!;
      return {
        choice: targetKey,
        confidence: 0.95,
        probabilities: Object.fromEntries(
          keys.map((k) => [k, k === targetKey ? 0.95 : 0]),
        ),
      };
    },
  );
  const resJev = await recommend(
    tree,
    evidence,
    false,
    hJev.deps,
    new AbortController().signal,
  );
  expect(resJev.best).toBe("leaf-6-14");
  expect(hJev.deps.providers.choice).toHaveBeenCalledTimes(2);
  expect(jevCriteriaSizes[0]).toBe(13);
  expect(jevCriteriaSizes[1]).toBeLessThan(50);

  // 5. Small/medium tree (<=150): 1-step single-shot directly
  const hSmall = fixture(100);
  hSmall.deps.jev = { ...defaults("jev"), provider: "OpenAI" };
  let smallPrompt = "";
  hSmall.deps.providers.text = vi.fn(async (_c, prompt: string) => {
    smallPrompt = prompt;
    return JSON.stringify({
      matches: [{ key: "f42", score: 0.9, reason: "小树单步命中" }],
    });
  });
  const resSmall = await hSmall.run();
  expect(resSmall.best).toBe("42");
  expect(hSmall.deps.providers.text).toHaveBeenCalledTimes(1);
  expect(smallPrompt).toContain("FOLDERS (100):");
});

it("gates SSE delta parsing on newly added '}' and accepts prebuiltKeyToFolder", async () => {
  const list = folders(4);
  const prebuilt = new Map(list.map((f, i) => [`f${i}`, f]));
  expect(
    extractPartialDecision(
      '{"matches":[{"key":"f2","score":0.85,"reason":"ok"}]}',
      list,
      prebuilt,
    )?.folders.map((f) => f.id),
  ).toEqual(["2"]);

  const previews: RecommendationPreview[] = [];
  const h = fixture(4);
  h.deps.jev = { ...defaults("jev") };
  h.deps.onPreview = (p) => previews.push(p);
  h.deps.providers.text = vi.fn(async (_c, _p, _s, opts) => {
    const chunks = [
      '{"matches":[{"key":"f1"',
      ',"score":0.88,"reason":"流式命中"',
      "}",
      ',{"key":"f0","score":0.74,"reason":"备选"',
      "}]}",
    ];
    let acc = "";
    for (const chunk of chunks) {
      acc += chunk;
      opts?.onDelta?.(acc);
    }
    return acc;
  });

  const result = await h.run();
  expect(result.best).toBe("1");
  expect(previews.filter((p) => p.source === "ai")).toHaveLength(2);
  expect(previews.filter((p) => p.source === "ai")[0]!.folders[0]!.id).toBe(
    "1",
  );
  expect(
    previews.filter((p) => p.source === "ai")[1]!.folders.map((f) => f.id),
  ).toEqual(["1", "0"]);
});

it("emits double cacheBreakpoints, deterministic promptCacheKey, calibrated 0.65 anchors, and packs page once", async () => {
  const h = fixture(10);
  h.deps.jev = { ...defaults("jev") };
  h.deps.folderPurposes = new Map([["0", "深度学习模型训练与调优"]]);
  h.deps.referenceRank = vi.fn(async () => ["0"]);
  h.deps.referenceExamples = vi.fn(() => new Map([["0", ["Example Title"]]]));
  const describedPage: PageEvidence = {
    ...evidence,
    description: "Model training guide",
  };
  const packSpy = vi.spyOn(evidencePacking, "packPage");
  const seenOpts: any[] = [];
  h.deps.providers.text = vi.fn(async (_c, _p, _s, opts) => {
    seenOpts.push(opts);
    return JSON.stringify({
      matches: [
        { key: "f0", score: 0.65, reason: "边界阈值命中" },
        { key: "f1", score: 0.64, reason: "低于阈值应剔除" },
      ],
    });
  });

  try {
    const res1 = await recommend(
      folders(10),
      describedPage,
      false,
      h.deps,
      new AbortController().signal,
    );
    expect(packSpy).toHaveBeenCalledTimes(1);
    expect(res1.best).toBe("0");
    expect(res1.alternatives).toEqual([]);
    expect(seenOpts[0].cacheBreakpoints).toHaveLength(2);
    expect(seenOpts[0].cacheBreakpoints[0]).toBe(seenOpts[0].cachePrefixLength);
    expect(seenOpts[0].cacheBreakpoints[1]).toBeGreaterThan(
      seenOpts[0].cacheBreakpoints[0],
    );
    expect(seenOpts[0].promptCacheKey).toMatch(/^tree-[0-9a-f]{16}$/);
    expect(seenOpts[0].system).toContain(">= 0.85");
    expect(seenOpts[0].system).toContain("0.65-0.84");
    expect(seenOpts[0].system).toContain("< 0.50");

    // Without folderPurposes, only 1 breakpoint is sent while promptCacheKey remains identical.
    h.deps.folderPurposes = undefined;
    await recommend(
      folders(10),
      describedPage,
      false,
      h.deps,
      new AbortController().signal,
    );
    expect(seenOpts[1].cacheBreakpoints).toEqual([
      seenOpts[1].cachePrefixLength,
    ]);
    expect(seenOpts[1].promptCacheKey).toBe(seenOpts[0].promptCacheKey);
  } finally {
    packSpy.mockRestore();
  }
});

it("respects semanticSkipFolderLimit and aborts child AbortSignal cleanly on semanticTimeoutMs", async () => {
  // 1. 32 folders in fast mode skips embedding under default limit 32.
  const h32 = fixture(32);
  h32.deps.jev = { ...defaults("jev") };
  h32.deps.providers.text = vi.fn(async () =>
    JSON.stringify({ matches: [{ key: "f0", score: 0.9, reason: "ok" }] }),
  );
  const res32 = await h32.run();
  expect(res32.status).toBe("basic");
  expect(h32.deps.providers.embed).not.toHaveBeenCalled();

  // 2. 33 folders in fast mode runs embedding and succeeds.
  const h33 = fixture(33);
  h33.deps.jev = { ...defaults("jev") };
  h33.deps.providers.text = vi.fn(async () =>
    JSON.stringify({ matches: [{ key: "f0", score: 0.9, reason: "ok" }] }),
  );
  const res33 = await h33.run();
  expect(res33.status).toBe("complete");
  expect(h33.deps.providers.embed).toHaveBeenCalledTimes(1);

  // 3. Slow embedding aborts child signal at semanticTimeoutMs without aborting parent signal.
  const parent = new AbortController();
  const removeSpy = vi.spyOn(parent.signal, "removeEventListener");
  const hTimeout = fixture(40);
  hTimeout.deps.jev = { ...defaults("jev") };
  hTimeout.deps.semanticTimeoutMs = 120;
  let childSignal: AbortSignal | undefined;
  hTimeout.deps.providers.embed = vi.fn(
    (_c, _t, sig) =>
      new Promise<Float32Array[]>((_resolve, reject) => {
        childSignal = sig;
        sig?.addEventListener(
          "abort",
          () => reject(new ServiceError("cancelled")),
          { once: true },
        );
      }),
  );
  hTimeout.deps.providers.text = vi.fn(async () =>
    JSON.stringify({ matches: [{ key: "f0", score: 0.9, reason: "ok" }] }),
  );
  const resTimeout = await hTimeout.run(false, parent.signal);
  expect(resTimeout.status).toBe("basic");
  expect(childSignal?.aborted).toBe(true);
  expect(parent.signal.aborted).toBe(false);
  expect(removeSpy).toHaveBeenCalled();
  removeSpy.mockRestore();
});

it("uses single-step expanded body for deep=true when Chat LLM has no independent text model, and two-step analysis when independent", async () => {
  const longBody = "Transformer attention scaling law benchmark. ".repeat(75);
  const longPage: PageEvidence = {
    ...evidence,
    text: longBody,
  };

  // Case 1: Same model as jev -> 1 LLM call with expanded ~3,000-char body.
  const hSame = fixture(5);
  const chatCfg: ModelConfig = {
    ...defaults("jev"),
    provider: "OpenAI",
    protocol: "openai",
    endpoint: "https://models.example/v1",
    model: "gpt-6",
  };
  hSame.deps.jev = chatCfg;
  hSame.deps.text = { ...chatCfg, capability: "text" };
  let samePrompt = "";
  hSame.deps.providers.text = vi.fn(async (_c, prompt: string) => {
    samePrompt = prompt;
    return JSON.stringify({
      matches: [{ key: "f0", score: 0.9, reason: "深度匹配" }],
    });
  });
  const resSame = await recommend(
    folders(5),
    longPage,
    true,
    hSame.deps,
    new AbortController().signal,
  );
  expect(resSame.best).toBe("0");
  expect(hSame.deps.providers.text).toHaveBeenCalledTimes(1);
  expect(samePrompt.length).toBeGreaterThan(2200);
  expect(samePrompt).not.toContain("PAGE ANALYSIS:");

  // Case 2: Independent text model -> 2 LLM calls (first with task: "analysis", maxTokens: 512).
  const hIndep = fixture(5);
  hIndep.deps.jev = chatCfg;
  hIndep.deps.text = {
    ...defaults("text"),
    provider: "OpenAI",
    protocol: "openai",
    endpoint: "https://models.example/v1",
    model: "gpt-5-mini",
  };
  const calls: { opts: any; prompt: string }[] = [];
  hIndep.deps.providers.text = vi.fn(async (_c, prompt: string, _s, opts) => {
    calls.push({ opts, prompt });
    if (calls.length === 1) return "Summary of transformer scaling benchmark.";
    return JSON.stringify({
      matches: [{ key: "f0", score: 0.9, reason: "分析命中" }],
    });
  });
  const resIndep = await recommend(
    folders(5),
    longPage,
    true,
    hIndep.deps,
    new AbortController().signal,
  );
  expect(resIndep.best).toBe("0");
  expect(calls).toHaveLength(2);
  expect(calls[0]!.opts).toMatchObject({ task: "analysis", maxTokens: 512 });
  expect(calls[1]!.prompt).toContain(
    "PAGE ANALYSIS:\nSummary of transformer scaling benchmark.",
  );
});

it("surfaces preferences and weakDomainIds in CANDIDATE DETAILS via referenceExamples on >32 folders with zero prompt bias", async () => {
  const h = fixture(40);
  h.deps.jev = { ...defaults("jev") };
  h.deps.lexical = vi.fn(async () => []);
  h.deps.semanticReady = false;
  h.deps.preferences = ["38"];
  h.deps.weakDomainIds = ["39"];
  h.deps.referenceExamples = vi.fn(
    (ids: string[]) =>
      new Map<string, readonly string[]>(
        ids.map((id) => [
          id,
          id === "38"
            ? ["PrefExampleTitle"]
            : id === "39"
              ? ["DomainExampleTitle"]
              : [`Other-${id}`],
        ]),
      ),
  );
  let seenPrompt = "";
  let seenSystem = "";
  h.deps.providers.text = vi.fn(async (_c, prompt: string, _s, opts) => {
    seenPrompt = prompt;
    seenSystem = opts?.system ?? "";
    return JSON.stringify({
      matches: [{ key: "f39", score: 0.89, reason: "目录内容吻合" }],
    });
  });

  const res = await h.run();
  expect(res.best).toBe("39");
  expect(seenPrompt).toContain("f38: PrefExampleTitle");
  expect(seenPrompt).toContain("f39: DomainExampleTitle");
  expect(seenSystem).not.toMatch(/preference|domain|weakDomain/i);
});

it("skips redundant suitability and lazy referenceExamples in fast Jev mode when confident, but still verifies low-confidence or thorough runs", async () => {
  const longPage: PageEvidence = {
    ...evidence,
    text: "Deep learning compiler optimization and GPU kernel scheduling. ".repeat(
      95,
    ),
  };

  // 1. Confident fast Jev: skips suitability, uses compact screeningState, never calls lazy referenceExamples.
  const hFast = fixture(12);
  hFast.deps.strategy = "fast";
  const examplesSpy = vi.fn(() => new Map<string, readonly string[]>());
  hFast.deps.referenceExamples = examplesSpy;
  hFast.deps.providers.choice = vi.fn(
    async (_c, _state, criteria: Record<string, string>) => {
      const keys = Object.keys(criteria);
      return {
        choice: keys[1]!,
        confidence: 0.92,
        probabilities: Object.fromEntries(
          keys.map((k, i) => [
            k,
            i === 1 ? 0.88 : i === 2 ? 0.08 : i === 3 ? 0.01 : 0,
          ]),
        ),
      };
    },
  );
  const fastRes = await recommend(
    folders(12),
    longPage,
    false,
    hFast.deps,
    new AbortController().signal,
  );
  expect(fastRes.best).toBe("0");
  expect(fastRes.alternatives).toEqual(["1", "2"]);
  expect(hFast.deps.providers.choice).toHaveBeenCalledTimes(1);
  expect(hFast.deps.providers.suitability).not.toHaveBeenCalled();
  expect(examplesSpy).not.toHaveBeenCalled();
  expect(
    vi.mocked(hFast.deps.providers.choice).mock.calls[0]![1].length,
  ).toBeLessThan(2000);
  expect(fastRes.timings.final).toBeGreaterThanOrEqual(0);
  expect(fastRes.timings.verify).toBeUndefined();

  // 2. Ambiguous fast Jev (high `none` probability): falls back to suitability safety net.
  const hAmbig = fixture(12);
  hAmbig.deps.strategy = "fast";
  hAmbig.deps.providers.choice = vi.fn(
    async (_c, _state, criteria: Record<string, string>) => {
      const keys = Object.keys(criteria);
      return {
        choice: keys[1]!,
        confidence: 0.4,
        probabilities: Object.fromEntries(
          keys.map((k, i) => [k, i === 0 ? 0.4 : i === 1 ? 0.6 : 0]),
        ),
      };
    },
  );
  hAmbig.deps.providers.suitability = vi.fn(async (_c, _s, candidates) =>
    Object.fromEntries(Object.keys(candidates).map((k) => [k, 0.2])),
  );
  const ambigRes = await recommend(
    folders(12),
    longPage,
    false,
    hAmbig.deps,
    new AbortController().signal,
  );
  expect(hAmbig.deps.providers.suitability).toHaveBeenCalledTimes(1);
  expect(ambigRes.status).toBe("no-match");
  expect(ambigRes.timings.verify).toBeGreaterThanOrEqual(0);

  // 3. Thorough Jev: always runs suitability even when confident.
  const hThorough = fixture(12);
  hThorough.deps.strategy = "thorough";
  const thoroughRes = await recommend(
    folders(12),
    longPage,
    false,
    hThorough.deps,
    new AbortController().signal,
  );
  expect(thoroughRes.best).toBe("0");
  expect(hThorough.deps.providers.suitability).toHaveBeenCalledTimes(1);
  expect(thoroughRes.timings.verify).toBeGreaterThanOrEqual(0);
});
