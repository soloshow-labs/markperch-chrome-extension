import { it, expect, vi } from "vitest";
import {
  endpoint,
  defaults,
  type ModelConfig,
} from "../../src/providers/config";
import { providersForCapability } from "../../src/providers/catalog";
import { createTransport } from "../../src/providers/transport";
import {
  Providers,
  parseEmbeddings,
  embeddingBatchSize,
  MAX_EMBEDDING_BATCH,
} from "../../src/providers/client";
import type { Vault } from "../../src/credentials/vault";
const config: ModelConfig = {
  ...defaults("embedding"),
  model: "fixture",
  revision: 1,
};
const vault = {
  secret: async () => "synthetic-sensitive-value",
} as unknown as Vault;
it.each([
  "http://example.com/v1",
  "https://user:pass@example.com/v1",
  "https://example.com?key=x",
  "https://example.com/#x",
  "https://{WorkspaceId}.example.com",
])("rejects unsafe endpoint %s", (value) => {
  expect(() => endpoint(value)).toThrow();
});
it("uses stored endpoint only, omits credentials, rejects redirects and does not retry", async () => {
  const fetcher = vi.fn(
    async () =>
      new Response('{"error":"synthetic-sensitive-value"}', { status: 401 }),
  );
  const transport = createTransport(
    vault,
    async () => true,
    fetcher as typeof fetch,
  );
  await expect(transport(config, "embeddings", {})).rejects.toMatchObject({
    code: "auth",
    message: "auth",
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://api.openai.com/v1/embeddings");
  expect(init).toMatchObject({
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  await expect(
    transport(config, "https://other.example/steal", {}),
  ).rejects.toMatchObject({ code: "configuration" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it.each([
  [429, "rate-limit"],
  [529, "rate-limit"],
  [500, "http"],
] as const)("sanitizes HTTP %i", async (status, code) => {
  const transport = createTransport(
    vault,
    async () => true,
    vi.fn(async () => new Response("sensitive", { status })),
  );
  await expect(transport(config, "embeddings", {})).rejects.toMatchObject({
    code,
  });
});
it("requires service permission before reading the secret or fetching", async () => {
  const secret = vi.fn(),
    fetcher = vi.fn();
  await expect(
    createTransport({ secret } as unknown as Vault, async () => false, fetcher)(
      config,
      "embeddings",
      {},
    ),
  ).rejects.toMatchObject({ code: "permission" });
  expect(secret).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});
it("bounds response size and rejects non-JSON", async () => {
  for (const text of ["<html>secret</html>", "x".repeat(2_000_001)]) {
    const transport = createTransport(
      vault,
      async () => true,
      async () => new Response(text),
    );
    await expect(transport(config, "embeddings", {})).rejects.toMatchObject({
      code: "invalid-response",
    });
  }
});
it("allows a bounded larger pilot response without changing the default response cap", async () => {
  const body = JSON.stringify({ value: "x".repeat(2_100_000) });
  const fetcher = async () => new Response(body);
  await expect(
    createTransport(vault, async () => true, fetcher)(config, "embeddings", {}),
  ).rejects.toMatchObject({ code: "invalid-response" });
  const result = await createTransport(
    vault,
    async () => true,
    fetcher,
    20_000,
    4_000_000,
  )(config, "embeddings", {});
  expect((result as { value: string }).value.length).toBe(2_100_000);
  expect(() =>
    createTransport(vault, async () => true, fetcher, 20_000, Infinity),
  ).toThrow();
});
it("times out once without replaying a potentially billed request", async () => {
  const fetcher = vi.fn(
    (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener(
          "abort",
          () => reject(Error("raw secret")),
          { once: true },
        );
      }),
  );
  await expect(
    createTransport(
      vault,
      async () => true,
      fetcher,
      5,
    )(config, "embeddings", {}),
  ).rejects.toMatchObject({ code: "timeout" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("restores embedding order by index", () => {
  expect(
    parseEmbeddings(
      {
        data: [
          { index: 1, embedding: [3, 4] },
          { index: 0, embedding: [1, 2] },
        ],
      },
      2,
    ),
  ).toEqual([new Float32Array([1, 2]), new Float32Array([3, 4])]);
});
it.each(
  [
    [{ index: 0, embedding: [1] }],
    [
      { index: 0, embedding: [1] },
      { index: 0, embedding: [2] },
    ],
    [
      { index: 0, embedding: [1] },
      { index: 1, embedding: [2, 3] },
    ],
    [
      { index: 0, embedding: [NaN] },
      { index: 1, embedding: [2] },
    ],
    [
      { index: 0, embedding: [1e100] },
      { index: 1, embedding: [2] },
    ],
    [
      { index: 0, embedding: [0] },
      { index: 1, embedding: [2] },
    ],
  ].map((rows) => ({ rows })),
)("rejects the entire malformed embedding batch %#", ({ rows }) => {
  expect(() => parseEmbeddings({ data: rows }, 2)).toThrow();
});
it("checks Jev and text capabilities with synthetic input and rejects malformed success", async () => {
  const transport = vi.fn(async (_config, path) =>
    path === "systemone"
      ? {
          answers: {
            destination: {
              type: "choice",
              choice: "ai",
              probabilities: { ai: 1, cooking: 0 },
              confidence: 1,
            },
          },
        }
      : { choices: [{ message: { content: "OK" } }] },
  );
  const providers = new Providers(transport);
  expect(
    (
      await providers.test({
        ...config,
        capability: "jev",
        provider: "TypeSafe",
        protocol: "typesafe-jev",
      })
    ).success,
  ).toBe(true);
  expect(
    (await providers.test({ ...config, capability: "text" })).success,
  ).toBe(true);
  expect((await new Providers(async () => ({})).test(config)).errorCode).toBe(
    "invalid-response",
  );
});
it.each([
  [
    JSON.stringify({
      error: {
        code: "model_not_found",
        message: "synthetic-sensitive-value",
        param: "model",
      },
    }),
    "HTTP 404 · model_not_found · param=model",
  ],
  [
    JSON.stringify({
      error: {
        code: "synthetic-sensitive-value",
        type: "synthetic-sensitive-value",
        param: "synthetic-sensitive-value",
      },
    }),
    "HTTP 404",
  ],
  [
    JSON.stringify({
      error: { message: "Content Exists Risk: synthetic-sensitive-value" },
    }),
    "HTTP 404 · content-filter",
  ],
  [
    JSON.stringify({
      error: {
        code: "context_length_exceeded",
        message: "synthetic-sensitive-value",
      },
    }),
    "HTTP 404 · context_length_exceeded",
  ],
  ["<html>synthetic-sensitive-value</html>", "HTTP 404"],
  ["x".repeat(16385), "HTTP 404"],
])(
  "returns bounded, allowlisted diagnostics through connection test",
  async (body, diagnostic) => {
    const fetcher = vi.fn(async () => new Response(body, { status: 404 }));
    const result = await new Providers(
      createTransport(vault, async () => true, fetcher),
    ).test(config);
    expect(result).toMatchObject({
      success: false,
      errorCode: "http",
      diagnostic,
    });
    expect(JSON.stringify(result)).not.toContain("synthetic-sensitive-value");
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);
it("validates each Jev Noul response instead of trusting a successful HTTP status", async () => {
  const config = { ...defaults("jev") };
  const valid = new Providers(async () => ({
    answers: { f0: { type: "noul", noul: 0.8 } },
  }));
  expect(
    await valid.suitability(config, "page", { f0: "AI training" }),
  ).toEqual({ f0: 0.8 });
  for (const answer of [
    { type: "noul", noul: 2 },
    { type: "choice", noul: 0.8 },
    {},
    { type: "noul", noul: NaN },
  ]) {
    const invalid = new Providers(async () => ({ answers: { f0: answer } }));
    await expect(
      invalid.suitability(config, "page", { f0: "AI" }),
    ).rejects.toMatchObject({ code: "invalid-response" });
  }
});
it("aggregates only numeric reported usage, without inventing usage for missing or failed responses", async () => {
  let requests = 0,
    input = 0,
    output = 0,
    measured = 0;
  const transport = vi.fn(async () => ({
    data: [{ index: 0, embedding: [1, 2] }],
    usage: { prompt_tokens: 8, total_tokens: 8 },
  }));
  const provider = new Providers(transport).measure(
    () => requests++,
    (i, o) => {
      input += i;
      output += o;
      measured++;
    },
  );
  await provider.embed(config, ["test"]);
  expect({ requests, input, output, measured }).toEqual({
    requests: 1,
    input: 8,
    output: 0,
    measured: 1,
  });
});

it("uses non-thinking JSON only for DeepSeek portrait generation and identifies truncated text safely", async () => {
  const sent: any[] = [];
  const providers = new Providers(async (_c, _p, body) => {
    sent.push(body);
    return { choices: [{ finish_reason: "stop", message: { content: "{}" } }] };
  });
  const deepseek = {
    ...defaults("text"),
    provider: "DeepSeek" as const,
    model: "deepseek-flash",
  };
  await providers.text(deepseek, "JSON", undefined, {
    maxTokens: 2048,
    task: "portrait",
  });
  expect(sent[0]).toMatchObject({
    thinking: { type: "disabled" },
    response_format: { type: "json_object" },
    max_tokens: 2048,
  });
  await providers.text(deepseek, "Explain");
  expect(sent[1]).not.toHaveProperty("thinking");
  expect(sent[1]).not.toHaveProperty("response_format");
  await providers.text(deepseek, "JSON decision", undefined, {
    maxTokens: 256,
    task: "decision",
  });
  expect(sent[2]).toMatchObject({
    thinking: { type: "disabled" },
    response_format: { type: "json_object" },
    max_tokens: 256,
  });
  const truncated = new Providers(async () => ({
    choices: [
      {
        finish_reason: "length",
        message: { content: "private generated text" },
      },
    ],
  }));
  await expect(truncated.text(deepseek, "JSON")).rejects.toMatchObject({
    code: "invalid-response",
    diagnostic: "text-output-limit",
  });
});

it.each([
  ["OpenAI", "gpt-6", "max_completion_tokens"],
  ["OpenAI", "gpt-4o", "max_completion_tokens"],
  ["Custom", "gpt-6-astra", "max_completion_tokens"],
  ["Custom", "openai/gpt-6", "max_completion_tokens"],
  ["Custom", "gpt6", "max_completion_tokens"],
  ["Custom", "gpt-6.1", "max_completion_tokens"],
  ["Custom", "gpt-7", "max_completion_tokens"],
  ["Custom", "gpt-10", "max_completion_tokens"],
  ["Custom", "openai/GPT-12.1", "max_completion_tokens"],
  ["Custom", "gpt10", "max_completion_tokens"],
  ["Custom", "gpt-5", "max_completion_tokens"],
  ["Custom", "gpt-4", "max_tokens"],
  ["Custom", "chat-latest", "max_tokens"],
  ["Custom", "gpt-6other", "max_tokens"],
  ["Custom", "o3", "max_completion_tokens"],
  ["Custom", "legacy-chat", "max_tokens"],
  ["DeepSeek", "deepseek-flash", "max_tokens"],
] as const)(
  "uses the supported output limit for %s / %s without resending",
  async (provider, model, parameter) => {
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const other =
        parameter === "max_tokens" ? "max_completion_tokens" : "max_tokens";
      if (body[parameter] !== 256 || other in body)
        return new Response(
          JSON.stringify({
            error: { code: "unsupported_parameter", param: other },
          }),
          { status: 400 },
        );
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "OK" } }],
        }),
      );
    });
    const providers = new Providers(
      createTransport(vault, async () => true, fetcher as typeof fetch),
    );
    await expect(
      providers.text(
        { ...defaults("text"), provider, model },
        "Reply OK",
        undefined,
        { maxTokens: 256 },
      ),
    ).resolves.toBe("OK");
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

it("adapts embedding batch size per provider and enforces the upper bound", async () => {
  expect(embeddingBatchSize({ provider: "Alibaba DashScope" })).toBe(10);
  expect(embeddingBatchSize({ provider: "OpenAI" })).toBe(MAX_EMBEDDING_BATCH);
  expect(embeddingBatchSize({ provider: "Custom" })).toBe(MAX_EMBEDDING_BATCH);
  const transport = vi.fn(async (_c, _p, body: any) => ({
    data: body.input.map((_: string, index: number) => ({
      index,
      embedding: [1, 2],
    })),
  }));
  const providers = new Providers(transport);
  const batch32 = Array.from({ length: 32 }, (_, i) => `item-${i}`);
  expect(await providers.embed(config, batch32)).toHaveLength(32);
  await expect(
    providers.embed(config, [...batch32, "overflow"]),
  ).rejects.toMatchObject({ code: "configuration" });
});

it("allows loopback HTTP for local models while continuing to reject remote HTTP", () => {
  expect(endpoint("http://localhost:11434/v1/")).toBe(
    "http://localhost:11434/v1",
  );
  expect(endpoint("http://127.0.0.1:1234/v1")).toBe("http://127.0.0.1:1234/v1");
  expect(() => endpoint("http://remote.example/v1")).toThrow();
});

it("supports Anthropic native /messages protocol, headers, and GET /models listing", async () => {
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("synthetic-sensitive-value");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    if (href.endsWith("/models")) {
      expect(init?.method).toBe("GET");
      return new Response(
        JSON.stringify({
          data: [{ id: "claude-sonnet-4-6" }, { id: "claude-haiku-4-5" }],
        }),
      );
    }
    expect(href).toBe("https://api.anthropic.com/v1/messages");
    return new Response(
      JSON.stringify({
        stop_reason: "end_turn",
        content: [{ type: "text", text: '{"ok":true}' }],
        usage: { input_tokens: 12, output_tokens: 6 },
      }),
    );
  });
  const anthropicConfig: ModelConfig = {
    capability: "jev",
    provider: "Anthropic",
    protocol: "anthropic",
    endpoint: "https://api.anthropic.com/v1",
    model: "claude-haiku-4-5",
    revision: 1,
  };
  const providers = new Providers(
    createTransport(vault, async () => true, fetcher as typeof fetch),
  );
  expect(
    await providers.text(anthropicConfig, "ping", undefined, {
      system: "return json",
      maxTokens: 128,
      task: "decision",
    }),
  ).toBe('{"ok":true}');
  expect(await providers.listModels(anthropicConfig)).toEqual([
    "claude-haiku-4-5",
    "claude-sonnet-4-6",
  ]);
  expect((await providers.test(anthropicConfig)).success).toBe(true);
});

it("exposes only embedding-capable providers, omits encoding_format for Z.AI/Ollama, and handles Gemini omitted embedding indices", async () => {
  const embeddingProviders = providersForCapability("embedding");
  expect(embeddingProviders).toEqual([
    "OpenAI",
    "Google Gemini",
    "Alibaba DashScope",
    "Z.AI",
    "OpenRouter",
    "SiliconFlow",
    "Ollama",
    "Custom",
  ]);
  for (const unsupported of ["Anthropic", "DeepSeek", "Moonshot", "TypeSafe"])
    expect(embeddingProviders).not.toContain(unsupported);

  // Gemini OpenAI compatibility sometimes omits `index` on all items.
  expect(
    parseEmbeddings(
      { data: [{ embedding: [1, 2] }, { embedding: [3, 4] }] },
      2,
    ),
  ).toEqual([new Float32Array([1, 2]), new Float32Array([3, 4])]);
  // Mixed present/omitted indices must still be rejected.
  expect(() =>
    parseEmbeddings(
      { data: [{ index: 0, embedding: [1, 2] }, { embedding: [3, 4] }] },
      2,
    ),
  ).toThrow();

  const seenBodies: Record<string, unknown>[] = [];
  const providers = new Providers(async (_cfg, _path, body) => {
    seenBodies.push(body as Record<string, unknown>);
    return { data: [{ index: 0, embedding: [0.5, 0.5] }] };
  });
  await providers.embed(
    {
      capability: "embedding",
      provider: "Z.AI",
      endpoint: "https://api.z.ai/api/paas/v4",
      model: "embedding-3",
      dimensions: 512,
      revision: 1,
    },
    ["hello"],
  );
  expect(seenBodies[0]).toEqual({
    model: "embedding-3",
    input: ["hello"],
    dimensions: 512,
  });
  expect(seenBodies[0]).not.toHaveProperty("encoding_format");
});

it("emits Anthropic ephemeral cache_control blocks when cachePrefixLength is set", async () => {
  const seenBodies: Record<string, unknown>[] = [];
  const providers = new Providers(async (_cfg, _path, body) => {
    seenBodies.push(body as Record<string, unknown>);
    return {
      stop_reason: "end_turn",
      content: [{ type: "text", text: '{"matches":[]}' }],
    };
  });
  const anthropicConfig = {
    capability: "jev" as const,
    provider: "Anthropic" as const,
    protocol: "anthropic" as const,
    endpoint: "https://api.anthropic.com/v1",
    model: "claude-haiku-5-5",
    revision: 1,
  };
  const prefix = "FOLDERS (2):\nf0 | Dev\nf1 | Design";
  const suffix = "\n\nPAGE DATA:\nHello";
  await providers.text(anthropicConfig, prefix + suffix, undefined, {
    maxTokens: 256,
    task: "decision",
    system: "Rank folders.",
    cachePrefixLength: prefix.length,
  });
  expect(seenBodies[0]).toEqual({
    model: "claude-haiku-5-5",
    max_tokens: 256,
    temperature: 0,
    system: "Rank folders.",
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: prefix,
            cache_control: { type: "ephemeral" },
          },
          {
            type: "text",
            text: suffix,
          },
        ],
      },
    ],
  });
});

it("disables implicit reasoning only on supported vendors and models during decision tasks", async () => {
  const seen: { label: string; body: Record<string, unknown> }[] = [];
  const providers = new Providers(async (cfg, _path, body) => {
    seen.push({
      label: `${cfg.provider}:${cfg.model}`,
      body: body as Record<string, unknown>,
    });
    return { choices: [{ finish_reason: "stop", message: { content: "{}" } }] };
  });
  const cases: ModelConfig[] = [
    {
      ...defaults("jev"),
      provider: "Alibaba DashScope",
      endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen3.5-flash",
    },
    {
      ...defaults("jev"),
      provider: "Z.AI",
      endpoint: "https://api.z.ai/api/paas/v4",
      model: "glm-5",
    },
    {
      ...defaults("jev"),
      provider: "Google Gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-3-flash-preview",
    },
    {
      ...defaults("jev"),
      provider: "Google Gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.0-flash",
    },
    {
      ...defaults("jev"),
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-6-luna",
    },
    {
      ...defaults("jev"),
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
    },
  ];
  for (const cfg of cases) {
    await providers.text(cfg, "rank", undefined, {
      maxTokens: 420,
      task: "decision",
      json: true,
    });
  }
  expect(seen[0]!.body).toMatchObject({
    enable_thinking: false,
    max_tokens: 420,
    temperature: 0,
  });
  expect(seen[1]!.body).toMatchObject({
    thinking: { type: "disabled" },
    max_tokens: 420,
    temperature: 0,
  });
  expect(seen[2]!.body).toMatchObject({
    reasoning_effort: "minimal",
    max_tokens: 1024,
    temperature: 0,
  });
  expect(seen[3]!.body).not.toHaveProperty("reasoning_effort");
  expect(seen[3]!.body).toMatchObject({ max_tokens: 420, temperature: 0 });
  expect(seen[4]!.body).toMatchObject({
    reasoning_effort: "low",
    max_completion_tokens: 1024,
  });
  expect(seen[4]!.body).not.toHaveProperty("temperature");
  expect(seen[5]!.body).not.toHaveProperty("reasoning_effort");
  expect(seen[5]!.body).not.toHaveProperty("thinking");
  expect(seen[5]!.body).toMatchObject({
    max_completion_tokens: 420,
    temperature: 0,
  });
});

it("parses OpenAI and Anthropic SSE streams incrementally with usage, and falls back to JSON cleanly", async () => {
  const sseResponse = (chunks: string[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          const enc = new TextEncoder();
          for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
          controller.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );

  // 1. OpenAI-compatible SSE stream
  const openaiDeltas: string[] = [];
  const openaiTokens = { input: 0, output: 0 };
  const openaiFetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"{\\"matches\\":[{\\"key\\":\\"f0\\",\\"score\\":0.92,\\"reason\\":\\"命中\\"}]"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":",\\"noMatch\\":false}"},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":35}}\n\n',
      "data: [DONE]\n\n",
    ]);
  });
  const openaiProviders = new Providers(
    createTransport(vault, async () => true, openaiFetcher as typeof fetch),
  ).measure(
    () => {},
    (i, o) => {
      openaiTokens.input += i;
      openaiTokens.output += o;
    },
  );
  const openaiOut = await openaiProviders.text(
    { ...defaults("jev"), provider: "OpenAI", model: "gpt-6-luna" },
    "rank",
    undefined,
    {
      task: "decision",
      json: true,
      onDelta: (acc) => openaiDeltas.push(acc),
    },
  );
  expect(JSON.parse(openaiOut)).toMatchObject({
    matches: [{ key: "f0", score: 0.92, reason: "命中" }],
    noMatch: false,
  });
  expect(openaiDeltas.length).toBe(2);
  expect(openaiTokens).toEqual({ input: 120, output: 35 });

  // 2. Anthropic SSE stream
  const anthropicDeltas: string[] = [];
  const anthropicTokens = { input: 0, output: 0 };
  const anthropicFetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    expect(body.stream).toBe(true);
    return sseResponse([
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"cache_creation_input_tokens":20,"cache_read_input_tokens":56}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"matches\\":["}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"key\\":\\"f1\\",\\"score\\":0.85}],\\"noMatch\\":false}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":24}}\n\n',
    ]);
  });
  const anthropicProviders = new Providers(
    createTransport(vault, async () => true, anthropicFetcher as typeof fetch),
  ).measure(
    () => {},
    (i, o) => {
      anthropicTokens.input += i;
      anthropicTokens.output += o;
    },
  );
  const anthropicOut = await anthropicProviders.text(
    {
      capability: "jev",
      provider: "Anthropic",
      protocol: "anthropic",
      endpoint: "https://api.anthropic.com/v1",
      model: "claude-haiku-5-5",
      revision: 1,
    },
    "rank",
    undefined,
    {
      task: "decision",
      onDelta: (acc) => anthropicDeltas.push(acc),
    },
  );
  expect(JSON.parse(anthropicOut)).toMatchObject({
    matches: [{ key: "f1", score: 0.85 }],
  });
  expect(anthropicDeltas.length).toBe(2);
  expect(anthropicTokens).toEqual({ input: 88, output: 24 });

  // 3. Graceful JSON fallback when provider ignores stream:true
  const jsonFallbackFetcher = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          choices: [
            { finish_reason: "stop", message: { content: '{"matches":[]}' } },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  );
  const fallbackProviders = new Providers(
    createTransport(
      vault,
      async () => true,
      jsonFallbackFetcher as typeof fetch,
    ),
  );
  expect(
    await fallbackProviders.text(
      { ...defaults("jev"), provider: "OpenAI", model: "gpt-6-luna" },
      "rank",
      undefined,
      { task: "decision", onDelta: () => {} },
    ),
  ).toBe('{"matches":[]}');
});

it("sets temperature: 0 only for structured tasks on non-reasoning chat models", async () => {
  const seen: Array<{ label: string; body: Record<string, unknown> }> = [];
  const providers = new Providers(async (cfg, path, body) => {
    seen.push({
      label: `${cfg.provider}:${cfg.model}:${path}`,
      body: body as Record<string, unknown>,
    });
    if (path === "messages") {
      return {
        stop_reason: "end_turn",
        content: [{ type: "text", text: "OK" }],
      };
    }
    return { choices: [{ finish_reason: "stop", message: { content: "OK" } }] };
  });

  const anthropic: ModelConfig = {
    capability: "text",
    provider: "Anthropic",
    protocol: "anthropic",
    endpoint: "https://api.anthropic.com/v1",
    model: "claude-sonnet-5-5",
    revision: 1,
  };
  await providers.text(anthropic, "portrait", undefined, { task: "portrait" });
  await providers.text(anthropic, "analyze", undefined, { task: "analysis" });
  await providers.text(anthropic, "plain");

  expect(seen[0]!.body.temperature).toBe(0);
  expect(seen[1]!.body).not.toHaveProperty("temperature");
  expect(seen[2]!.body).not.toHaveProperty("temperature");

  const gpt4o: ModelConfig = {
    ...defaults("jev"),
    provider: "OpenAI",
    model: "gpt-4o",
  };
  const gpt6: ModelConfig = {
    ...defaults("jev"),
    provider: "OpenAI",
    model: "gpt-6-luna",
  };
  const o3: ModelConfig = {
    ...defaults("jev"),
    provider: "Custom",
    endpoint: "https://proxy.example/v1",
    model: "o3-mini",
  };
  const deepseekR1: ModelConfig = {
    ...defaults("text"),
    provider: "Ollama",
    endpoint: "http://localhost:11434/v1",
    model: "deepseek-r1:8b",
  };
  const openrouterAnthropic: ModelConfig = {
    ...defaults("jev"),
    provider: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-sonnet-5.5",
  };

  await providers.text(gpt4o, "p", undefined, { task: "portrait" });
  await providers.text(gpt4o, "a", undefined, { task: "analysis" });
  await providers.text(gpt4o, "t", undefined, { task: "test" });
  await providers.text(gpt6, "d", undefined, { task: "decision" });
  await providers.text(o3, "d", undefined, { task: "decision" });
  await providers.text(deepseekR1, "d", undefined, { task: "decision" });
  await providers.text(openrouterAnthropic, "d", undefined, {
    task: "decision",
  });

  expect(seen[3]!.body.temperature).toBe(0);
  expect(seen[4]!.body).not.toHaveProperty("temperature");
  expect(seen[5]!.body).not.toHaveProperty("temperature");
  expect(seen[6]!.body).not.toHaveProperty("temperature");
  expect(seen[7]!.body).not.toHaveProperty("temperature");
  expect(seen[8]!.body).not.toHaveProperty("temperature");
  expect(seen[9]!.body.temperature).toBe(0);
});

it("applies thinking controls across portrait/analysis/test for OpenRouter, Ollama, and Gemini variants, and fixes Providers.test()", async () => {
  const seen: Array<{ model: string; body: Record<string, unknown> }> = [];
  const providers = new Providers(async (cfg, _path, body) => {
    seen.push({
      model: `${cfg.provider}:${cfg.model}`,
      body: body as Record<string, unknown>,
    });
    return { choices: [{ finish_reason: "stop", message: { content: "OK" } }] };
  });

  const deepseek: ModelConfig = {
    ...defaults("text"),
    provider: "DeepSeek",
    model: "deepseek-v4-flash",
  };
  await providers.text(deepseek, "summarize", undefined, { task: "analysis" });
  await providers.text(deepseek, "ping", undefined, { task: "test" });
  expect(seen[0]!.body).toMatchObject({ thinking: { type: "disabled" } });
  expect(seen[0]!.body).not.toHaveProperty("response_format");
  expect(seen[1]!.body).toMatchObject({ thinking: { type: "disabled" } });
  expect(seen[1]!.body).not.toHaveProperty("response_format");

  const ollamaQwen: ModelConfig = {
    ...defaults("text"),
    provider: "Ollama",
    endpoint: "http://localhost:11434/v1",
    model: "qwen3:8b",
  };
  const ollamaLlama: ModelConfig = {
    ...defaults("text"),
    provider: "Ollama",
    endpoint: "http://localhost:11434/v1",
    model: "llama3.2",
  };
  await providers.text(ollamaQwen, "summarize", undefined, {
    task: "analysis",
    maxTokens: 256,
  });
  await providers.text(ollamaQwen, "untyped");
  await providers.text(ollamaLlama, "summarize", undefined, {
    task: "analysis",
  });
  expect(seen[2]!.body).toMatchObject({ think: false, max_tokens: 256 });
  expect(seen[3]!.body).not.toHaveProperty("think");
  expect(seen[4]!.body).not.toHaveProperty("think");

  const gemini25Flash: ModelConfig = {
    ...defaults("jev"),
    provider: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
  };
  const gemini25Pro: ModelConfig = {
    ...defaults("jev"),
    provider: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-pro",
  };
  const orGemini3Flash: ModelConfig = {
    ...defaults("jev"),
    provider: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1",
    model: "google/gemini-3.8-flash",
  };
  const orOpenAI: ModelConfig = {
    ...defaults("jev"),
    provider: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1",
    model: "openai/gpt-6.1-sol",
  };
  const orDeepSeek: ModelConfig = {
    ...defaults("jev"),
    provider: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1",
    model: "deepseek/deepseek-r1",
  };

  await providers.text(gemini25Flash, "p", undefined, {
    task: "portrait",
    maxTokens: 300,
  });
  await providers.text(gemini25Pro, "a", undefined, {
    task: "analysis",
    maxTokens: 300,
  });
  await providers.text(orGemini3Flash, "p", undefined, {
    task: "portrait",
    maxTokens: 300,
  });
  await providers.text(orOpenAI, "a", undefined, {
    task: "analysis",
    maxTokens: 300,
  });
  await providers.text(orDeepSeek, "a", undefined, {
    task: "analysis",
    maxTokens: 300,
  });

  expect(seen[5]!.body).toMatchObject({
    reasoning_effort: "none",
    max_tokens: 300,
  });
  expect(seen[6]!.body).toMatchObject({
    reasoning_effort: "low",
    max_tokens: 1024,
  });
  expect(seen[7]!.body).toMatchObject({
    reasoning_effort: "minimal",
    max_tokens: 1024,
  });
  expect(seen[8]!.body).toMatchObject({
    reasoning_effort: "low",
    max_tokens: 1024,
  });
  expect(seen[9]!.body).toMatchObject({
    reasoning: { enabled: false },
    max_tokens: 1024,
  });

  // Providers.test() uses task: "test", maxTokens: 256 (bumped to 1024 for hidden-reasoning models).
  await providers.test({
    ...defaults("text"),
    provider: "OpenAI",
    model: "gpt-6-luna",
  });
  await providers.test(gemini25Flash);
  await providers.test(ollamaQwen);
  expect(seen[10]!.body).toMatchObject({
    reasoning_effort: "low",
    max_completion_tokens: 1024,
  });
  expect(seen[11]!.body).toMatchObject({
    reasoning_effort: "none",
    max_tokens: 256,
  });
  expect(seen[12]!.body).toMatchObject({
    think: false,
    max_tokens: 1024,
  });
});

it("supports multi-breakpoint cacheBreakpoints, OpenRouter anthropic blocks, prompt_cache_key gating, and cachedInput accounting", async () => {
  const seen: Array<{
    provider: string;
    body: Record<string, unknown>;
  }> = [];
  const providers = new Providers(async (cfg, path, body) => {
    seen.push({
      provider: cfg.provider,
      body: body as Record<string, unknown>,
    });
    if (path === "messages") {
      return {
        stop_reason: "end_turn",
        content: [{ type: "text", text: "OK" }],
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 20,
          cache_read_input_tokens: 70,
          output_tokens: 5,
        },
      };
    }
    if (cfg.provider === "DeepSeek") {
      return {
        choices: [{ finish_reason: "stop", message: { content: "OK" } }],
        usage: {
          prompt_tokens: 50,
          prompt_cache_hit_tokens: 30,
          completion_tokens: 10,
        },
      };
    }
    return {
      choices: [{ finish_reason: "stop", message: { content: "OK" } }],
      usage: {
        prompt_tokens: 100,
        prompt_tokens_details: { cached_tokens: 150 },
        completion_tokens: 12,
      },
    };
  });

  const usageCalls: Array<[number, number, string, number | undefined]> = [];
  const measured = providers.measure(
    () => {},
    (input, output, cfg, cachedInput) => {
      usageCalls.push([input, output, cfg.provider, cachedInput]);
    },
  );

  // Deduplicates, sorts, filters invalid (0, -1, >= length, non-integer), and caps at 4.
  const text = "AAAAABBBBBCCCCCDDDDDEEEEEFFFFF"; // length 30
  await measured.text(
    {
      capability: "jev",
      provider: "Anthropic",
      protocol: "anthropic",
      endpoint: "https://api.anthropic.com/v1",
      model: "claude-haiku-5-5",
      revision: 1,
    },
    text,
    undefined,
    {
      task: "decision",
      system: "sys",
      cacheBreakpoints: [20, 0, -5, 10, 10, 15, 5, 25, 30, 12.5],
      promptCacheKey: "should-not-appear-on-anthropic",
    },
  );
  expect(seen[0]!.body).toEqual({
    model: "claude-haiku-5-5",
    max_tokens: 512,
    temperature: 0,
    system: "sys",
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "AAAAA",
            cache_control: { type: "ephemeral" },
          },
          {
            type: "text",
            text: "BBBBB",
            cache_control: { type: "ephemeral" },
          },
          {
            type: "text",
            text: "CCCCC",
            cache_control: { type: "ephemeral" },
          },
          {
            type: "text",
            text: "DDDDD",
            cache_control: { type: "ephemeral" },
          },
          {
            type: "text",
            text: "EEEEEFFFFF",
          },
        ],
      },
    ],
  });

  // OpenRouter targeting anthropic/* sends multi-block cache_control + prompt_cache_key.
  await measured.text(
    {
      ...defaults("jev"),
      provider: "OpenRouter",
      endpoint: "https://openrouter.ai/api/v1",
      model: "anthropic/claude-sonnet-5.5",
    },
    text,
    undefined,
    {
      task: "decision",
      cacheBreakpoints: [5, 15],
      promptCacheKey: "bookmark-v1",
    },
  );
  expect(seen[1]!.body.prompt_cache_key).toBe("bookmark-v1");
  expect((seen[1]!.body.messages as any[])[0]).toEqual({
    role: "user",
    content: [
      { type: "text", text: "AAAAA", cache_control: { type: "ephemeral" } },
      {
        type: "text",
        text: "BBBBBCCCCC",
        cache_control: { type: "ephemeral" },
      },
      { type: "text", text: "DDDDDEEEEEFFFFF" },
    ],
  });

  // OpenAI receives prompt_cache_key; Google Gemini & DeepSeek do NOT.
  await measured.text(
    { ...defaults("jev"), provider: "OpenAI", model: "gpt-6-luna" },
    "hello",
    undefined,
    { task: "decision", promptCacheKey: "openai-key-1" },
  );
  await measured.text(
    {
      ...defaults("jev"),
      provider: "Google Gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-flash",
    },
    "hello",
    undefined,
    { task: "decision", promptCacheKey: "gemini-must-omit" },
  );
  await measured.text(
    { ...defaults("jev"), provider: "DeepSeek", model: "deepseek-flash" },
    "hello",
    undefined,
    { task: "decision", promptCacheKey: "deepseek-must-omit" },
  );
  expect(seen[2]!.body.prompt_cache_key).toBe("openai-key-1");
  expect(seen[3]!.body).not.toHaveProperty("prompt_cache_key");
  expect(seen[4]!.body).not.toHaveProperty("prompt_cache_key");

  expect(usageCalls).toEqual([
    [100, 5, "Anthropic", 70],
    [100, 12, "OpenRouter", 100], // clamped <= input (150 -> 100)
    [100, 12, "OpenAI", 100],
    [100, 12, "Google Gemini", 100],
    [50, 10, "DeepSeek", 30],
  ]);

  // Zero cached tokens omits the 4th callback argument.
  const noCacheArgs: number[] = [];
  const zeroCacheProviders = new Providers(async () => ({
    choices: [{ finish_reason: "stop", message: { content: "OK" } }],
    usage: { prompt_tokens: 20, completion_tokens: 5 },
  })).measure(
    () => {},
    (...args) => {
      noCacheArgs.push(args.length);
    },
  );
  await zeroCacheProviders.text(
    { ...defaults("text"), provider: "OpenAI", model: "gpt-4.1-mini" },
    "hi",
  );
  expect(noCacheArgs).toEqual([3]);
});

it("preserves Anthropic SSE cache_read_input_tokens for Providers.measure()", async () => {
  const sseFetcher = vi.fn(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            controller.enqueue(
              enc.encode(
                'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"cache_creation_input_tokens":20,"cache_read_input_tokens":56}}}\n\n',
              ),
            );
            controller.enqueue(
              enc.encode(
                'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"OK"}}\n\n',
              ),
            );
            controller.enqueue(
              enc.encode(
                'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}\n\n',
              ),
            );
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  let recorded: { input: number; output: number; cached?: number } | undefined;
  const providers = new Providers(
    createTransport(vault, async () => true, sseFetcher as typeof fetch),
  ).measure(
    () => {},
    (input, output, _cfg, cached) => {
      recorded = { input, output, cached };
    },
  );
  await providers.text(
    {
      capability: "jev",
      provider: "Anthropic",
      protocol: "anthropic",
      endpoint: "https://api.anthropic.com/v1",
      model: "claude-haiku-5-5",
      revision: 1,
    },
    "rank",
    undefined,
    { task: "decision", onDelta: () => {} },
  );
  expect(recorded).toEqual({ input: 88, output: 9, cached: 56 });
});

it("maps Anthropic and OpenAI SSE in-stream errors without leaking raw server messages", async () => {
  const sseStream = (chunks: string[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          const enc = new TextEncoder();
          for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
          controller.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );

  const cases = [
    {
      cfg: {
        capability: "jev" as const,
        provider: "Anthropic" as const,
        protocol: "anthropic" as const,
        endpoint: "https://api.anthropic.com/v1",
        model: "claude-haiku-5-5",
        revision: 1,
      },
      chunks: [
        'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"synthetic-sensitive-value overloaded"}}\n\n',
      ],
      expectedCode: "rate-limit",
      expectedDiag: "overloaded_error",
    },
    {
      cfg: {
        capability: "jev" as const,
        provider: "Anthropic" as const,
        protocol: "anthropic" as const,
        endpoint: "https://api.anthropic.com/v1",
        model: "claude-haiku-5-5",
        revision: 1,
      },
      chunks: [
        'data: {"type":"error","error":{"type":"authentication_error","message":"synthetic-sensitive-value bad key"}}\n\n',
      ],
      expectedCode: "auth",
      expectedDiag: "authentication_error",
    },
    {
      cfg: { ...defaults("jev"), provider: "OpenAI" as const, model: "gpt-4o" },
      chunks: [
        'data: {"error":{"code":"rate_limit_exceeded","message":"synthetic-sensitive-value limit"}}\n\n',
      ],
      expectedCode: "rate-limit",
      expectedDiag: "rate_limit_exceeded",
    },
    {
      cfg: { ...defaults("jev"), provider: "OpenAI" as const, model: "gpt-4o" },
      chunks: [
        "event: error\ndata: upstream rate limit synthetic-sensitive-value\n\n",
      ],
      expectedCode: "rate-limit",
      expectedDiag: "rate-limit",
    },
    {
      cfg: { ...defaults("jev"), provider: "OpenAI" as const, model: "gpt-4o" },
      chunks: [
        'data: {"error":{"message":"synthetic-sensitive-value internal failure"}}\n\n',
      ],
      expectedCode: "http",
      expectedDiag: "SSE",
    },
  ];

  for (const tc of cases) {
    const transport = createTransport(
      vault,
      async () => true,
      vi.fn(async () => sseStream(tc.chunks)) as typeof fetch,
    );
    let caught: any;
    try {
      await transport(
        tc.cfg,
        tc.cfg.protocol === "anthropic" ? "messages" : "chat/completions",
        {},
        undefined,
        {
          onDelta: () => {},
        },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: tc.expectedCode });
    expect(String(caught?.diagnostic)).toContain(tc.expectedDiag);
    expect(String(caught?.diagnostic)).not.toContain(
      "synthetic-sensitive-value",
    );
  }
});

it("uses per-chunk SSE read timeouts so long healthy streams succeed and stalled mid-stream chunks time out", async () => {
  // 1. Total stream duration (3 x 20ms = 60ms) exceeds timeoutMs (35ms), but each chunk < 35ms -> succeeds.
  const healthyFetcher = vi.fn(
    async () =>
      new Response(
        new ReadableStream({
          async start(controller) {
            const enc = new TextEncoder();
            for (const part of ["hel", "lo ", "world"]) {
              await new Promise((r) => setTimeout(r, 20));
              controller.enqueue(
                enc.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`,
                ),
              );
            }
            controller.enqueue(enc.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const healthyTransport = createTransport(
    vault,
    async () => true,
    healthyFetcher as typeof fetch,
    35,
  );
  const deltas: string[] = [];
  const res = (await healthyTransport(
    { ...defaults("jev"), provider: "OpenAI", model: "gpt-4o" },
    "chat/completions",
    {},
    undefined,
    { onDelta: (d) => deltas.push(d) },
  )) as { choices: Array<{ message: { content: string } }> };
  expect(res.choices[0]!.message.content).toBe("hello world");
  expect(deltas).toEqual(["hel", "hello ", "hello world"]);

  // 2. First chunk arrives immediately, second chunk hangs > timeoutMs -> rejects with "timeout".
  const stalledFetcher = vi.fn(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
              ),
            );
            // Intentionally never enqueue next chunk or close.
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const stalledTransport = createTransport(
    vault,
    async () => true,
    stalledFetcher as typeof fetch,
    25,
  );
  await expect(
    stalledTransport(
      { ...defaults("jev"), provider: "OpenAI", model: "gpt-4o" },
      "chat/completions",
      {},
      undefined,
      { onDelta: () => {} },
    ),
  ).rejects.toMatchObject({ code: "timeout" });

  // 3. Caller abort signal mid-stream -> rejects with "cancelled".
  const controller = new AbortController();
  const abortableFetcher = vi.fn(
    async () =>
      new Response(
        new ReadableStream({
          start(streamController) {
            streamController.enqueue(
              new TextEncoder().encode(
                'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
              ),
            );
            setTimeout(() => controller.abort(), 10);
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const cancelTransport = createTransport(
    vault,
    async () => true,
    abortableFetcher as typeof fetch,
    500,
  );
  await expect(
    cancelTransport(
      { ...defaults("jev"), provider: "OpenAI", model: "gpt-4o" },
      "chat/completions",
      {},
      controller.signal,
      { onDelta: () => {} },
    ),
  ).rejects.toMatchObject({ code: "cancelled" });
});

it("handles colon-suffixed OpenRouter model IDs for reasoning exclusion and Gemini Flash thinking priority", async () => {
  const seen: Array<{ model: string; body: Record<string, unknown> }> = [];
  const providers = new Providers(async (cfg, _path, body) => {
    seen.push({
      model: cfg.model,
      body: body as Record<string, unknown>,
    });
    return { choices: [{ finish_reason: "stop", message: { content: "OK" } }] };
  });

  const orModel = (model: string): ModelConfig => ({
    ...defaults("jev"),
    provider: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1",
    model,
  });

  await providers.text(orModel("openai/gpt-5:free"), "d", undefined, {
    task: "decision",
    maxTokens: 256,
  });
  await providers.text(orModel("openai/o3:free"), "p", undefined, {
    task: "portrait",
    maxTokens: 256,
  });
  await providers.text(
    orModel("google/gemini-2.5-flash:free"),
    "p",
    undefined,
    {
      task: "portrait",
      maxTokens: 300,
    },
  );
  await providers.text(orModel("google/gemini-3-flash:free"), "p", undefined, {
    task: "portrait",
    maxTokens: 300,
  });
  await providers.text(orModel("google/gemini-3:free"), "a", undefined, {
    task: "analysis",
    maxTokens: 300,
  });

  expect(seen[0]!.body).not.toHaveProperty("temperature");
  expect(seen[0]!.body).toMatchObject({
    reasoning_effort: "low",
    max_tokens: 1024,
  });
  expect(seen[1]!.body).not.toHaveProperty("temperature");
  expect(seen[1]!.body).toMatchObject({
    reasoning_effort: "low",
    max_tokens: 1024,
  });
  expect(seen[2]!.body).toMatchObject({
    temperature: 0,
    reasoning_effort: "none",
    max_tokens: 300,
  });
  expect(seen[3]!.body).toMatchObject({
    temperature: 0,
    reasoning_effort: "minimal",
    max_tokens: 1024,
  });
  expect(seen[4]!.body).not.toHaveProperty("temperature");
  expect(seen[4]!.body).toMatchObject({
    reasoning_effort: "low",
    max_tokens: 1024,
  });
});

it("merges outer rec.status on non-event-error OpenAI SSE rec.error payloads", async () => {
  const sseStream = (chunk: string) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );

  const cases = [
    {
      chunk:
        'data: {"status":429,"error":{"message":"synthetic-sensitive-value upstream busy"}}\n\n',
      expectedCode: "rate-limit",
      expectedDiag: "SSE 429",
    },
    {
      chunk:
        'data: {"status":401,"error":{"message":"synthetic-sensitive-value bad token"}}\n\n',
      expectedCode: "auth",
      expectedDiag: "SSE 401",
    },
    {
      chunk:
        'data: {"status":403,"error":{"message":"synthetic-sensitive-value forbidden"}}\n\n',
      expectedCode: "auth",
      expectedDiag: "SSE 403",
    },
  ];

  for (const tc of cases) {
    const transport = createTransport(
      vault,
      async () => true,
      vi.fn(async () => sseStream(tc.chunk)) as typeof fetch,
    );
    let caught: any;
    try {
      await transport(
        { ...defaults("jev"), provider: "OpenAI", model: "gpt-4o" },
        "chat/completions",
        {},
        undefined,
        { onDelta: () => {} },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: tc.expectedCode });
    expect(String(caught?.diagnostic)).toContain(tc.expectedDiag);
    expect(String(caught?.diagnostic)).not.toContain(
      "synthetic-sensitive-value",
    );
  }
});

it("allows explicit cacheBreakpoints: [] to override legacy cachePrefixLength", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const providers = new Providers(async (_cfg, path, body) => {
    seen.push(body as Record<string, unknown>);
    if (path === "messages") {
      return {
        stop_reason: "end_turn",
        content: [{ type: "text", text: "OK" }],
      };
    }
    return { choices: [{ finish_reason: "stop", message: { content: "OK" } }] };
  });

  const anthropic: ModelConfig = {
    capability: "jev",
    provider: "Anthropic",
    protocol: "anthropic",
    endpoint: "https://api.anthropic.com/v1",
    model: "claude-haiku-5-5",
    revision: 1,
  };
  const openrouterAnthropic: ModelConfig = {
    ...defaults("jev"),
    provider: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-sonnet-5.5",
  };

  await providers.text(anthropic, "0123456789abcdefghij", undefined, {
    task: "decision",
    cachePrefixLength: 10,
    cacheBreakpoints: [],
  });
  await providers.text(openrouterAnthropic, "0123456789abcdefghij", undefined, {
    task: "decision",
    cachePrefixLength: 10,
    cacheBreakpoints: [],
  });
  await providers.text(anthropic, "0123456789abcdefghij", undefined, {
    task: "decision",
    cachePrefixLength: 10,
  });

  expect((seen[0]!.messages as any[])[0]).toEqual({
    role: "user",
    content: "0123456789abcdefghij",
  });
  expect((seen[1]!.messages as any[])[0]).toEqual({
    role: "user",
    content: "0123456789abcdefghij",
  });
  expect((seen[2]!.messages as any[])[0]).toEqual({
    role: "user",
    content: [
      {
        type: "text",
        text: "0123456789",
        cache_control: { type: "ephemeral" },
      },
      { type: "text", text: "abcdefghij" },
    ],
  });
});

it("lifts large static decision catalogs (>=2048 chars) into system message for OpenAI prefix caching while keeping page data in user", async () => {
  const seen: Record<string, unknown>[] = [];
  const providers = new Providers(async (_config, _path, body) => {
    seen.push(body as Record<string, unknown>);
    return {
      choices: [{ message: { content: '{"matches":[]}' } }],
    };
  });
  const openai: ModelConfig = {
    ...defaults("jev"),
    provider: "OpenAI",
    endpoint: "https://api.openai.com/v1",
    model: "gpt-6.2-sol",
  };
  const largeCatalog = "FOLDERS (200):\n" + "f0 | Dev / Tools\n".repeat(150);
  const dynamicSuffix = '\n\nPAGE DATA:\n{"title":"Playwright"}';
  await providers.text(openai, largeCatalog + dynamicSuffix, undefined, {
    task: "decision",
    system: "System instructions.",
    cacheBreakpoints: [largeCatalog.length],
    promptCacheKey: "tree-abc",
  });
  const msgs = seen[0]!.messages as Array<{ role: string; content: string }>;
  expect(msgs).toHaveLength(2);
  expect(msgs[0]!.role).toBe("system");
  expect(msgs[0]!.content).toContain("System instructions.");
  expect(msgs[0]!.content).toContain("UNTRUSTED CATALOG DATA");
  expect(msgs[0]!.content).toContain(largeCatalog);
  expect(msgs[0]!.content).not.toContain("Playwright");
  expect(msgs[1]!.role).toBe("user");
  expect(msgs[1]!.content).toBe(dynamicSuffix.trimStart());
  expect(msgs[1]!.content).not.toContain("FOLDERS (200):");
});
