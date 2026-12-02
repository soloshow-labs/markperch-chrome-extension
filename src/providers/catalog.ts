export const capabilities = ["jev", "text", "embedding"] as const;
export type Capability = (typeof capabilities)[number];

export const protocols = ["openai", "anthropic", "typesafe-jev"] as const;
export type Protocol = (typeof protocols)[number];

export const providerIds = [
  "OpenAI",
  "Anthropic",
  "Google Gemini",
  "DeepSeek",
  "Alibaba DashScope",
  "Z.AI",
  "Moonshot",
  "OpenRouter",
  "SiliconFlow",
  "Ollama",
  "TypeSafe",
  "Custom",
] as const;
export type Provider = (typeof providerIds)[number];

export type ProviderMeta = {
  id: Provider;
  endpoint: string;
  protocol: Protocol;
  capabilities: readonly Capability[];
  requiresKey: boolean;
  supportsModelList: boolean;
  embeddingBatchLimit?: number;
  models: Partial<Record<Capability, readonly string[]>>;
};

const openaiTextPresets = [
  "gpt-6-luna",
  "gpt-6.1-terra",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6-sol",
  "gpt-6.1-sol",
] as const;

const openaiRecommendPresets = [
  "gpt-6-luna",
  "gpt-6.1-terra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
] as const;

const openaiEmbeddingPresets = [
  "text-embedding-3-small",
  "text-embedding-3-large",
] as const;

/** Authoritative catalog of built-in providers, endpoints, protocols and verified model presets. */
export const providerCatalog: Record<Provider, ProviderMeta> = {
  OpenAI: {
    id: "OpenAI",
    endpoint: "https://api.openai.com/v1",
    protocol: "openai",
    capabilities: ["jev", "text", "embedding"],
    requiresKey: true,
    supportsModelList: true,
    models: {
      jev: openaiRecommendPresets,
      text: openaiTextPresets,
      embedding: openaiEmbeddingPresets,
    },
  },
  Anthropic: {
    id: "Anthropic",
    endpoint: "https://api.anthropic.com/v1",
    protocol: "anthropic",
    capabilities: ["jev", "text"],
    requiresKey: true,
    supportsModelList: true,
    models: {
      jev: [
        "claude-haiku-5-5",
        "claude-sonnet-5-5",
        "claude-haiku-4-5",
        "claude-sonnet-4-6",
      ],
      text: [
        "claude-sonnet-5-5",
        "claude-haiku-5-5",
        "claude-opus-5-5",
        "claude-sonnet-4-6",
        "claude-haiku-4-5",
      ],
    },
  },
  "Google Gemini": {
    id: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
    protocol: "openai",
    capabilities: ["jev", "text", "embedding"],
    requiresKey: true,
    supportsModelList: true,
    models: {
      jev: ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-carbon"],
      text: ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-4-carbon"],
      embedding: ["gemini-embedding-001"],
    },
  },
  DeepSeek: {
    id: "DeepSeek",
    endpoint: "https://api.deepseek.com",
    protocol: "openai",
    capabilities: ["jev", "text"],
    requiresKey: true,
    supportsModelList: true,
    models: {
      jev: ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-pro"],
      text: ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-pro"],
    },
  },
  "Alibaba DashScope": {
    id: "Alibaba DashScope",
    endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    protocol: "openai",
    capabilities: ["jev", "text", "embedding"],
    requiresKey: true,
    supportsModelList: true,
    embeddingBatchLimit: 10,
    models: {
      jev: ["qwen-plus", "qwen-turbo", "qwen-max", "qwen3.7-plus"],
      text: ["qwen-plus", "qwen-turbo", "qwen-max", "qwen3.7-plus"],
      embedding: ["text-embedding-v4", "text-embedding-v3"],
    },
  },
  "Z.AI": {
    id: "Z.AI",
    endpoint: "https://api.z.ai/api/paas/v4",
    protocol: "openai",
    capabilities: ["jev", "text", "embedding"],
    requiresKey: true,
    supportsModelList: false,
    models: {
      jev: ["glm-5.3-flash", "glm-5", "glm-4.5-air", "glm-4.5"],
      text: ["glm-5.3-flash", "glm-5", "glm-4.5-air", "glm-4.5"],
      embedding: ["embedding-3"],
    },
  },
  Moonshot: {
    id: "Moonshot",
    endpoint: "https://api.moonshot.ai/v1",
    protocol: "openai",
    capabilities: ["jev", "text"],
    requiresKey: true,
    supportsModelList: true,
    models: {
      jev: ["kimi-k3.1-pro-highspeed", "kimi-k3.1-pro", "kimi-k3"],
      text: ["kimi-k3.1-pro-highspeed", "kimi-k3.1-pro", "kimi-k3"],
    },
  },
  OpenRouter: {
    id: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1",
    protocol: "openai",
    capabilities: ["jev", "text", "embedding"],
    requiresKey: true,
    supportsModelList: true,
    models: {
      jev: [
        "openai/gpt-6.1-sol",
        "anthropic/claude-haiku-4.5",
        "anthropic/claude-sonnet-5.5",
        "google/gemini-3.8-flash",
      ],
      text: [
        "openai/gpt-6.2-sol",
        "anthropic/claude-sonnet-5.5",
        "google/gemini-3.8-flash",
        "anthropic/claude-haiku-4.5",
      ],
      embedding: [
        "openai/text-embedding-3-small",
        "openai/text-embedding-3-large",
      ],
    },
  },
  SiliconFlow: {
    id: "SiliconFlow",
    endpoint: "https://api.siliconflow.cn/v1",
    protocol: "openai",
    capabilities: ["jev", "text", "embedding"],
    requiresKey: true,
    supportsModelList: true,
    models: {
      jev: [
        "deepseek-ai/DeepSeek-V3",
        "Qwen/Qwen2.5-72B-Instruct",
        "Qwen/Qwen2.5-7B-Instruct",
      ],
      text: [
        "deepseek-ai/DeepSeek-V3",
        "Qwen/Qwen2.5-72B-Instruct",
        "Qwen/Qwen2.5-7B-Instruct",
      ],
      embedding: [
        "BAAI/bge-m3",
        "Qwen/Qwen3-Embedding-8B",
        "BAAI/bge-large-zh-v1.5",
      ],
    },
  },
  Ollama: {
    id: "Ollama",
    endpoint: "http://localhost:11434/v1",
    protocol: "openai",
    capabilities: ["jev", "text", "embedding"],
    requiresKey: false,
    supportsModelList: true,
    models: {
      jev: ["qwen3:8b", "qwen2.5:7b", "llama3.2"],
      text: ["qwen3:8b", "qwen2.5:7b", "llama3.2"],
      embedding: ["bge-m3", "nomic-embed-text", "mxbai-embed-large"],
    },
  },
  TypeSafe: {
    id: "TypeSafe",
    endpoint: "https://api.typesafe.ai/v1",
    protocol: "typesafe-jev",
    capabilities: ["jev"],
    requiresKey: true,
    supportsModelList: false,
    models: {
      jev: ["jev-latest"],
    },
  },
  Custom: {
    id: "Custom",
    endpoint: "",
    protocol: "openai",
    capabilities: ["jev", "text", "embedding"],
    requiresKey: true,
    supportsModelList: true,
    models: {},
  },
};

export function providersForCapability(capability: Capability): Provider[] {
  return providerIds.filter((id) =>
    providerCatalog[id].capabilities.includes(capability),
  );
}

export function defaultProtocolFor(provider: Provider): Protocol {
  return providerCatalog[provider].protocol;
}
