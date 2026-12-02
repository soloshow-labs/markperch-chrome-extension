import { execFile } from "node:child_process";
import dns from "node:dns";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import tls from "node:tls";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Folder } from "../../src/contracts/domain";
import { extractPage } from "../../src/page/extract";
import { publicURL } from "../../src/portraits/evidence";
import { decideWithChatLLM } from "../../src/recommendation/decision-llm";
import { packPage } from "../../src/recommendation/evidence-packing";
import { expandShortlistNeighborhood } from "../../src/recommendation/fusion";
import { compactPageState } from "../../src/recommendation/types";
import { defaults } from "../../src/providers/config";
// @ts-expect-error ESM helper script without .d.ts
import * as evalCollect from "../../scripts/eval-real-collect.mjs";
// @ts-expect-error ESM helper script without .d.ts
import { lookupPublicAddress } from "../../scripts/lib/public-web-fetch.mjs";
// @ts-expect-error ESM helper script without .d.ts
import * as evalRun from "../../scripts/eval-real-run.mjs";

const {
  buildCaseRecord,
  buildSkippedDeadRecord,
  fetchAndExtract,
  fetchWithPublicRedirects,
} = evalCollect;
const {
  buildEvalShortlist,
  folderEmbedText,
  pageEmbedText,
  planEmbeddingUpdates,
  resolveEmbedCredentials,
} = evalRun;

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(process.cwd());
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), "markperch-eval-test-"));
  tempDirs.push(dir);
  return dir;
}

function cleanEvalEnv(overrides: Record<string, string>) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("EVAL_")) env[k] = v;
  }
  return { ...env, ...overrides };
}

type CapturedReq = {
  method: string;
  url: string;
  authorization: string | undefined;
  body: unknown;
};

async function startMockOpenAIServer() {
  const requests: CapturedReq[] = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let body: unknown = null;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      body = rawBody;
    }
    requests.push({
      method: req.method ?? "GET",
      url: req.url ?? "",
      authorization: req.headers.authorization,
      body,
    });
    res.setHeader("Content-Type", "application/json");
    if (req.url?.endsWith("/embeddings")) {
      const inputs = Array.isArray((body as { input?: unknown })?.input)
        ? ((body as { input: unknown[] }).input as unknown[])
        : [1];
      res.end(
        JSON.stringify({
          data: inputs.map((_, index) => ({
            index,
            embedding: [0.6, 0.8, 0, 0],
          })),
          usage: { prompt_tokens: inputs.length * 4 },
        }),
      );
      return;
    }
    if (req.url?.endsWith("/chat/completions")) {
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  matches: [{ key: "f0", score: 0.92, reason: "mock match" }],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 60, completion_tokens: 15 },
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: "not found" } }));
  });
  await new Promise<void>((resolveListen) =>
    server.listen(0, "127.0.0.1", () => resolveListen()),
  );
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

function tinyDataset({
  folderPath = "书签栏 / 数据库",
  pageTitle = "PostgreSQL Schema Guide",
} = {}) {
  return {
    schemaVersion: 1,
    folders: [
      {
        id: "f1",
        parentId: "0",
        title: "书签栏",
        path: "书签栏",
        index: 0,
        canAddChildren: true,
        canModifySelf: false,
        revision: 1,
      },
      {
        id: "f2",
        parentId: "f1",
        title: folderPath.split(" / ").at(-1) ?? "数据库",
        path: folderPath,
        index: 0,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
    ],
    bookmarks: [
      {
        id: "b1",
        parentId: "f2",
        index: 0,
        title: "Postgres Reference",
        url: "https://postgres.example.org/ref",
      },
      {
        id: "b2",
        parentId: "f2",
        index: 1,
        title: pageTitle,
        url: "https://postgres.example.org/migrations",
      },
    ],
    cases: [
      {
        id: "real-b2",
        bookmark: {
          id: "b2",
          parentId: "f2",
          title: pageTitle,
          url: "https://postgres.example.org/migrations",
          canonicalUrl: "https://postgres.example.org/migrations",
        },
        expectedFolderId: "f2",
        expectedFolderPath: folderPath,
        topCategory: "数据库",
        holdoutBucket: "multi",
        fetchStatus: "http-200",
        extractQuality: "rich",
        fetchLatencyMs: 50,
        page: {
          title: pageTitle,
          url: "https://postgres.example.org/migrations",
          description: "Zero-downtime PostgreSQL schema migrations.",
          headings: ["Schema Migrations"],
          text: "PostgreSQL schema migrations and transactional DDL guide for production teams.".repeat(
            4,
          ),
          truncated: false,
          mode: "body",
        },
      },
    ],
    skippedDead: [],
  };
}

describe("eval-real-run security, offline dry-run, vector cache, and shortlist parity", () => {
  it("never reuses chat API key for an independent embedding endpoint", () => {
    expect(
      resolveEmbedCredentials({
        endpoint: "https://api.openai.com/v1",
        apiKey: "sk-chat-secret",
        rawEmbedEndpoint: "http://127.0.0.1:11434/v1",
        explicitEmbedKey: "",
      }),
    ).toEqual({
      embedEndpoint: "http://127.0.0.1:11434/v1",
      embedApiKey: "",
    });

    expect(
      resolveEmbedCredentials({
        endpoint: "https://gateway.example.com/chat/v1",
        apiKey: "sk-chat-secret",
        rawEmbedEndpoint: "https://gateway.example.com/embed/v1",
        explicitEmbedKey: "",
      }),
    ).toEqual({
      embedEndpoint: "https://gateway.example.com/embed/v1",
      embedApiKey: "",
    });

    expect(
      resolveEmbedCredentials({
        endpoint: "https://api.openai.com/v1",
        apiKey: "sk-chat-secret",
        rawEmbedEndpoint: "",
        explicitEmbedKey: "",
      }),
    ).toEqual({
      embedEndpoint: "https://api.openai.com/v1",
      embedApiKey: "sk-chat-secret",
    });

    expect(
      resolveEmbedCredentials({
        endpoint: "https://api.openai.com/v1",
        apiKey: "sk-chat-secret",
        rawEmbedEndpoint: "https://api.openai.com/v1/",
        explicitEmbedKey: "",
      }),
    ).toEqual({
      embedEndpoint: "https://api.openai.com/v1/",
      embedApiKey: "sk-chat-secret",
    });

    expect(
      resolveEmbedCredentials({
        endpoint: "https://api.openai.com/v1",
        apiKey: "sk-chat-secret",
        rawEmbedEndpoint: "https://embed.example.com/v1",
        explicitEmbedKey: "sk-embed-dedicated",
      }),
    ).toEqual({
      embedEndpoint: "https://embed.example.com/v1",
      embedApiKey: "sk-embed-dedicated",
    });
  });

  it.each([
    ["scripts/eval-accuracy.mjs"],
    [
      "scripts/eval-real-run.mjs",
      "--dataset",
      "scripts/fixtures/eval-public-real.json",
      "--env",
      "/dev/null",
    ],
  ])(
    "rejects sensitive endpoint components before %s generates a report",
    async (...args) => {
      const result = execFileAsync(process.execPath, args, {
        cwd: REPO_ROOT,
        env: cleanEvalEnv({
          EVAL_ENDPOINT: "https://models.example/v1?token=fixture-marker",
          EVAL_MODEL: "fixture",
        }),
      });
      await expect(result).rejects.toMatchObject({
        stdout: "",
        stderr: expect.stringContaining("configuration"),
      });
      await expect(result).rejects.toMatchObject({
        stderr: expect.not.stringContaining("fixture-marker"),
      });
    },
  );

  it("sends zero network requests in --dry-run even when EVAL_EMBED_MODEL and EVAL_EMBED_ENDPOINT are set", async () => {
    const dir = await makeTempDir();
    const mock = await startMockOpenAIServer();
    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          "scripts/eval-real-run.mjs",
          "--dataset",
          "scripts/fixtures/eval-public-real.json",
          "--env",
          join(dir, "missing.env"),
          "--cache-dir",
          join(dir, "cache"),
          "--dry-run",
          "--limit",
          "1",
        ],
        {
          cwd: REPO_ROOT,
          env: cleanEvalEnv({
            EVAL_ENDPOINT: mock.endpoint,
            EVAL_MODEL: "mock-chat",
            EVAL_API_KEY: "sk-chat-secret",
            EVAL_EMBED_ENDPOINT: mock.endpoint,
            EVAL_EMBED_MODEL: "mock-embed",
          }),
        },
      );
      const report = JSON.parse(stdout);
      expect(report.dryRun).toBe(true);
      expect(report.prompt.embedModel).toBeUndefined();
      expect(mock.requests).toHaveLength(0);
    } finally {
      await mock.close();
    }
  }, 30_000);

  it("does not leak chat Authorization header to a separate embedding endpoint and re-embeds when content changes with identical counts", async () => {
    const dir = await makeTempDir();
    const datasetPath = join(dir, "dataset.json");
    const cacheDir = join(dir, "cache");
    const missingEnv = join(dir, "missing.env");
    await writeFile(datasetPath, JSON.stringify(tinyDataset()), "utf8");

    const chatServer = await startMockOpenAIServer();
    const embedServer = await startMockOpenAIServer();
    try {
      const env = cleanEvalEnv({
        EVAL_ENDPOINT: chatServer.endpoint,
        EVAL_MODEL: "mock-chat",
        EVAL_API_KEY: "sk-chat-only-secret",
        EVAL_EMBED_ENDPOINT: embedServer.endpoint,
        EVAL_EMBED_MODEL: "mock-embed",
        EVAL_EMBED_API_KEY: "",
      });
      const args = [
        "scripts/eval-real-run.mjs",
        "--dataset",
        datasetPath,
        "--env",
        missingEnv,
        "--cache-dir",
        cacheDir,
        "--limit",
        "1",
      ];

      // Run 1: cold cache embeds folders + page without leaking chat key to embedServer
      await execFileAsync(process.execPath, args, { cwd: REPO_ROOT, env });
      expect(chatServer.requests.length).toBeGreaterThanOrEqual(1);
      expect(chatServer.requests[0]?.authorization).toBe(
        "Bearer sk-chat-only-secret",
      );
      expect(embedServer.requests.length).toBeGreaterThanOrEqual(2);
      for (const req of embedServer.requests) {
        expect(req.authorization).toBeUndefined();
      }

      // Run 2: identical dataset -> 0 embedding requests (full cache hit)
      const countAfterRun1 = embedServer.requests.length;
      await execFileAsync(process.execPath, args, { cwd: REPO_ROOT, env });
      expect(embedServer.requests.length).toBe(countAfterRun1);

      // Run 3: keep folder & bookmark counts identical, mutate folder path + page title -> must re-embed both
      await writeFile(
        datasetPath,
        JSON.stringify(
          tinyDataset({
            folderPath: "书签栏 / 关系型数据库运维",
            pageTitle: "PostgreSQL Zero-Downtime Locking",
          }),
        ),
        "utf8",
      );
      await execFileAsync(process.execPath, args, { cwd: REPO_ROOT, env });
      const run3EmbedReqs = embedServer.requests.slice(countAfterRun1);
      expect(run3EmbedReqs.length).toBe(2);
      for (const req of run3EmbedReqs) {
        expect(req.authorization).toBeUndefined();
      }
    } finally {
      await chatServer.close();
      await embedServer.close();
    }
  }, 30_000);

  it("invalidates cached vectors on content changes or legacy unhashed array entries", () => {
    const profiles = new Map([
      ["f1", "书签栏 / 数据库"],
      ["f2", "书签栏 / 前端"],
    ]);
    const folders = [
      { id: "f1", path: "书签栏 / 数据库" },
      { id: "f2", path: "书签栏 / 前端" },
    ];
    const items1 = folders.map((f) => ({
      id: f.id,
      text: folderEmbedText(f, profiles),
    }));
    const cache: Record<string, unknown> = {};

    const first = planEmbeddingUpdates(items1, cache, "text-embedding-3-small");
    expect(first.missing.map((m: { id: string }) => m.id)).toEqual([
      "f1",
      "f2",
    ]);
    for (const m of first.missing) {
      cache[m.id] = { hash: m.hash, vec: [1, 0] };
    }

    // Legacy plain array format without hash is invalidated
    cache.f2 = [1, 0];
    // Mutate f1 text while keeping item count identical
    profiles.set("f1", "书签栏 / 数据库迁移");
    const items2 = folders.map((f) => ({
      id: f.id,
      text: folderEmbedText(f, profiles),
    }));
    const second = planEmbeddingUpdates(
      items2,
      cache,
      "text-embedding-3-small",
    );
    expect(second.missing.map((m: { id: string }) => m.id)).toEqual([
      "f1",
      "f2",
    ]);

    // Verify page text helper includes title and updates cache plan on title edit
    const caseA = tinyDataset({ pageTitle: "Title A" }).cases[0]!;
    const caseB = tinyDataset({ pageTitle: "Title B" }).cases[0]!;
    const pageCache: Record<string, unknown> = {};
    const p1 = planEmbeddingUpdates(
      [{ id: caseA.id, text: pageEmbedText(caseA) }],
      pageCache,
      "mock-embed",
    );
    pageCache[caseA.id] = { hash: p1.missing[0].hash, vec: [0, 1] };
    const p2 = planEmbeddingUpdates(
      [{ id: caseB.id, text: pageEmbedText(caseB) }],
      pageCache,
      "mock-embed",
    );
    expect(p2.missing).toHaveLength(1);
  });

  it("matches production decideWithChatLLM <6 pre-expansion gate on large trees", async () => {
    const folders: Folder[] = [
      {
        id: "root",
        parentId: "0",
        title: "书签栏",
        path: "书签栏",
        index: 0,
        canAddChildren: true,
        canModifySelf: false,
        revision: 1,
      },
    ];
    for (let i = 1; i <= 400; i++) {
      const group = `g${Math.ceil(i / 10)}`;
      if (i <= 40) {
        folders.push({
          id: `g${i}`,
          parentId: "root",
          title: `Group ${i}`,
          path: `书签栏 / Group ${i}`,
          index: i,
          canAddChildren: true,
          canModifySelf: true,
          revision: 1,
        });
      }
      folders.push({
        id: `leaf-${i}`,
        parentId: group,
        title: `Topic ${i}`,
        path: `书签栏 / Group ${Math.ceil(i / 10)} / Topic ${i}`,
        index: i,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      });
    }
    const folderCounts = new Map(folders.map((f) => [f.id, 3]));
    const fiveRecalled = ["leaf-1", "leaf-2", "leaf-3", "leaf-4", "leaf-5"];
    const sixRecalled = [...fiveRecalled, "leaf-6"];

    // Eval helper checks < 6 BEFORE expanding neighbors
    const evalFive = buildEvalShortlist({
      baseRecalled: fiveRecalled,
      folders,
      folderCounts,
      effectiveSingleShotLimit: 350,
      strategy: "fast",
      expandShortlistNeighborhood,
    });
    expect(evalFive.under6).toBe(true);
    expect(evalFive.expanded).toBe(false);
    expect(evalFive.fused48).toEqual(fiveRecalled);

    const evalSix = buildEvalShortlist({
      baseRecalled: sixRecalled,
      folders,
      folderCounts,
      effectiveSingleShotLimit: 350,
      strategy: "fast",
      expandShortlistNeighborhood,
    });
    expect(evalSix.under6).toBe(false);
    expect(evalSix.expanded).toBe(true);
    expect(evalSix.fused48.length).toBeGreaterThan(6);

    // Confirm production decideWithChatLLM follows the exact same 5-vs-6 split
    const page = {
      title: "Topic 1 Documentation",
      url: "https://docs.example.org/topic-1",
      description: "Reference documentation.",
      headings: ["Overview"],
      text: "Topic 1 reference documentation.",
      truncated: false,
      mode: "body" as const,
    };
    const runDecision = async (localIds: string[]) => {
      let twoStageRouteCalls = 0;
      let totalCalls = 0;
      await decideWithChatLLM({
        folders,
        evidence: page,
        packed: packPage(page),
        compactState: compactPageState(page),
        config: {
          ...defaults("jev"),
          provider: "Ollama",
          protocol: "openai",
          endpoint: "http://127.0.0.1:11434/v1",
          model: "qwen2.5:7b",
          revision: 1,
        },
        providers: {
          text: async (_cfg, _prompt, _s, reqOpts) => {
            totalCalls++;
            if (reqOpts?.system?.includes('{"branches"')) {
              twoStageRouteCalls++;
              return JSON.stringify({ branches: ["b0", "b1"] });
            }
            if (reqOpts?.maxTokens === 256) {
              twoStageRouteCalls++;
              return JSON.stringify({ keys: ["f0"] });
            }
            return JSON.stringify({
              mode: "match",
              matches: [{ key: "f0", score: 0.9, reason: "match" }],
            });
          },
        } as Parameters<typeof decideWithChatLLM>[0]["providers"],
        profiles: new Map(folders.map((f) => [f.id, f.path])),
        folderCounts,
        localIds,
        referenceIds: [],
        semanticIds: [],
        preferences: [],
        strategy: "fast",
        language: "en",
        concurrency: 2,
        check: async () => {},
        signal: new AbortController().signal,
      });
      return { twoStageRouteCalls, totalCalls };
    };

    const prodFive = await runDecision(fiveRecalled);
    expect(prodFive.twoStageRouteCalls).toBeGreaterThan(0);
    expect(prodFive.totalCalls).toBe(2);

    const prodSix = await runDecision(sixRecalled);
    expect(prodSix.twoStageRouteCalls).toBe(0);
    expect(prodSix.totalCalls).toBe(1);
  });
});

describe("eval-real-collect redirect validation and resume label refresh", () => {
  it("uses the checked resolver on the collector's default TLS socket", async () => {
    const socket = vi.spyOn(tls, "connect").mockImplementation(() => {
      throw new Error("Offline socket stub");
    });
    try {
      await expect(
        fetchWithPublicRedirects("https://docs.example/", publicURL),
      ).rejects.toThrow();
      expect(socket).toHaveBeenCalledWith(
        expect.objectContaining({
          host: "docs.example",
          servername: "docs.example",
          lookup: lookupPublicAddress,
        }),
      );
    } finally {
      socket.mockRestore();
    }
  });
  it("passes only public DNS results to the socket and rejects private-only answers", async () => {
    const answers = [
      { address: "10.0.0.1", family: 4 },
      { address: "127.0.0.1", family: 4 },
      { address: "169.254.1.1", family: 4 },
      { address: "fc00::1", family: 6 },
      { address: "::ffff:192.168.1.1", family: 6 },
      { address: "2002:a00:1::1", family: 6 },
      { address: "64:ff9b::a00:1", family: 6 },
    ];
    const dnsForSocket: {
      lookup(
        host: string,
        opts: dns.LookupAllOptions,
        callback: (
          error: NodeJS.ErrnoException | null,
          records: dns.LookupAddress[],
        ) => void,
      ): void;
    } = dns;
    const lookup = vi.spyOn(dnsForSocket, "lookup");
    const resolved = (all: boolean) =>
      new Promise((resolve, reject) => {
        lookupPublicAddress(
          "docs.example",
          { all },
          (error: Error | null, result: unknown) =>
            error ? reject(error) : resolve(result),
        );
      });
    try {
      lookup.mockImplementation((_host, opts, callback) => {
        expect(opts).toMatchObject({ all: true });
        callback(null, answers);
      });
      await expect(resolved(true)).rejects.toThrow("No public destination");
      const publicRecords = [
        { address: "8.8.8.8", family: 4 },
        { address: "2606:4700::1111", family: 6 },
      ];
      answers.push(...publicRecords);
      expect(await resolved(true)).toEqual(publicRecords);
      expect(await resolved(false)).toBe(publicRecords[0]!.address);
      expect(lookup).toHaveBeenCalledTimes(3);
    } finally {
      lookup.mockRestore();
    }
  });
  it("blocks redirects to loopback and link-local/private targets before fetching the redirect target", async () => {
    const visited: string[] = [];
    const redirectToLoopback = async (
      url: string,
      init?: RequestInit,
    ): Promise<Response> => {
      visited.push(url);
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1:8080/internal-admin" },
      });
    };

    const nav = await fetchWithPublicRedirects(
      "https://public.example.org/start",
      publicURL,
      { fetcher: redirectToLoopback },
    );
    expect(nav.ok).toBe(false);
    expect(nav.blocked).toBe(true);
    expect(nav.reason).toBe("blocked-redirect");
    expect(visited).toEqual(["https://public.example.org/start"]);

    // Multi-hop: public -> public -> metadata IP must stop before hitting 169.254.169.254
    const multiVisited: string[] = [];
    const multiHop = async (url: string): Promise<Response> => {
      multiVisited.push(url);
      if (url === "https://public.example.org/a") {
        return new Response(null, {
          status: 301,
          headers: { location: "https://docs.example.org/b" },
        });
      }
      if (url === "https://docs.example.org/b") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        });
      }
      throw new Error(`Unexpected fetch to ${url}`);
    };
    const res = await fetchAndExtract(
      {
        id: "b1",
        parentId: "f1",
        parentPath: "书签栏 / Docs",
        title: "Docs",
        url: "https://public.example.org/a",
      },
      extractPage,
      5000,
      publicURL,
      multiHop,
    );
    expect(res.ok).toBe(false);
    expect(res.dead).toBe(true);
    expect(res.fetchStatus).toBe("blocked-redirect");
    expect(multiVisited).toEqual([
      "https://public.example.org/a",
      "https://docs.example.org/b",
    ]);
  });

  it("follows safe public relative redirects and extracts HTML from the final public page", async () => {
    const visited: string[] = [];
    const safeRedirect = async (
      url: string,
      init?: RequestInit,
    ): Promise<Response> => {
      visited.push(url);
      expect(init?.redirect).toBe("manual");
      if (url === "https://public.example.org/old") {
        return new Response(null, {
          status: 301,
          headers: { location: "/docs/final" },
        });
      }
      return new Response(
        `<!doctype html><html><head><title>Final Public Docs</title></head><body><main><h1>Final Public Docs</h1><p>${"Clean documentation body content for bookmark extraction. ".repeat(6)}</p></main></body></html>`,
        {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      );
    };

    const res = await fetchAndExtract(
      {
        id: "b1",
        parentId: "f1",
        parentPath: "书签栏 / Docs",
        title: "Old Bookmark Title",
        url: "https://public.example.org/old",
      },
      (doc: Document) => extractPage(doc),
      5000,
      publicURL,
      safeRedirect,
    );
    expect(visited).toEqual([
      "https://public.example.org/old",
      "https://public.example.org/docs/final",
    ]);
    expect(res.ok).toBe(true);
    expect(res.fetchStatus).toBe("http-200");
    expect(res.evidence.title).toBe("Final Public Docs");
    expect(res.extractQuality).toBe("rich");

    // Cap redirect loops so runaway public redirects cannot loop forever
    const loopNav = await fetchWithPublicRedirects(
      "https://public.example.org/loop-0",
      publicURL,
      {
        maxRedirects: 2,
        fetcher: async (url: string) => {
          const n = Number(url.split("-").at(-1) ?? 0);
          return new Response(null, {
            status: 302,
            headers: { location: `/loop-${n + 1}` },
          });
        },
      },
    );
    expect(loopNav.ok).toBe(false);
    expect(loopNav.blocked).toBe(true);
    expect(loopNav.reason).toBe("too-many-redirects");
  });

  it("refreshes expected folder labels when resuming after a bookmark moves from Folder A to Folder B", async () => {
    const movedBm = {
      id: "b9",
      parentId: "f_b",
      parentPath: "书签栏 / 分类B",
      title: "Moved Page",
      url: "https://docs.example.org/moved",
      canonicalUrl: "https://docs.example.org/moved",
      holdoutBucket: "single",
    };
    const oldCachedCase = {
      id: "real-b1",
      bookmark: {
        id: "b1",
        parentId: "f_a",
        title: "Moved Page",
        url: "https://docs.example.org/moved",
        canonicalUrl: "https://docs.example.org/moved",
      },
      expectedFolderId: "f_a",
      expectedFolderPath: "书签栏 / 分类A",
      topCategory: "分类A",
      holdoutBucket: "multi",
      fetchStatus: "http-200",
      extractQuality: "rich",
      fetchLatencyMs: 120,
      page: {
        title: "Cached Extracted Title",
        url: "https://docs.example.org/moved",
        description: "Cached page summary",
        headings: ["Guide"],
        text: "Cached body text",
        truncated: false,
        mode: "body",
      },
    };
    const rebuilt = buildCaseRecord(movedBm, oldCachedCase);
    expect(rebuilt.id).toBe("real-b9");
    expect(rebuilt.bookmark.parentId).toBe("f_b");
    expect(rebuilt.expectedFolderId).toBe("f_b");
    expect(rebuilt.expectedFolderPath).toBe("书签栏 / 分类B");
    expect(rebuilt.topCategory).toBe("分类B");
    expect(rebuilt.holdoutBucket).toBe("single");
    expect(rebuilt.page.title).toBe("Cached Extracted Title");

    const deadRebuilt = buildSkippedDeadRecord(movedBm, {
      skippedDead: true,
      id: "b1",
      url: movedBm.url,
      folderPath: "书签栏 / 分类A",
      fetchStatus: "http-404",
    });
    expect(deadRebuilt).toEqual({
      id: "b9",
      url: movedBm.url,
      folderPath: "书签栏 / 分类B",
      fetchStatus: "http-404",
    });

    // End-to-end CLI resume test: bookmark moved from Folder A -> Folder B in Chrome HTML export
    const dir = await makeTempDir();
    const htmlPath = join(dir, "bookmarks.html");
    const outputPath = join(dir, "collected.json");
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>书签栏</H3>
  <DL><p>
    <DT><H3>分类A</H3>
    <DL><p></DL><p>
    <DT><H3>分类B</H3>
    <DL><p>
      <DT><A HREF="https://docs.example.org/moved">Moved Page</A>
    </DL><p>
  </DL><p>
</DL><p>`;
    await writeFile(htmlPath, html, "utf8");
    await writeFile(
      outputPath,
      JSON.stringify({
        cases: [oldCachedCase],
        skippedDead: [],
      }),
      "utf8",
    );

    await execFileAsync(
      process.execPath,
      [
        "scripts/eval-real-collect.mjs",
        "--input",
        htmlPath,
        "--output",
        outputPath,
        "--count",
        "1",
      ],
      { cwd: REPO_ROOT },
    );

    const collected = JSON.parse(await readFile(outputPath, "utf8"));
    expect(collected.bookmarks).toHaveLength(1);
    expect(collected.cases).toHaveLength(1);
    expect(collected.cases[0].expectedFolderPath).toBe("书签栏 / 分类B");
    expect(collected.cases[0].expectedFolderId).toBe(
      collected.bookmarks[0].parentId,
    );
    expect(collected.cases[0].bookmark.parentId).toBe(
      collected.bookmarks[0].parentId,
    );
    expect(collected.cases[0].page.title).toBe("Cached Extracted Title");
  }, 30_000);
});
