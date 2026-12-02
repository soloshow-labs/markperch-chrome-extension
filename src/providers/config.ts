import {
  capabilities,
  defaultProtocolFor,
  protocols,
  providerCatalog,
  providerIds,
  type Capability,
  type Protocol,
  type Provider,
} from "./catalog";

export { capabilities, protocols, providerIds };
export type { Capability, Protocol, Provider };

export const presets = Object.fromEntries(
  providerIds.map((id) => [id, providerCatalog[id].endpoint]),
) as Record<Provider, string>;

export type ModelConfig = {
  capability: Capability;
  provider: Provider;
  protocol?: Protocol;
  endpoint: string;
  model: string;
  profileId?: string;
  noAuth?: boolean;
  dimensions?: number;
  revision: number;
  /** Model identity revision; credential-only edits do not invalidate paid data. */
  contentRevision?: number;
};

export function resolveProtocol(
  config: Pick<ModelConfig, "provider" | "protocol">,
): Protocol {
  return config.protocol ?? defaultProtocolFor(config.provider);
}

export function modelRevision(config: ModelConfig): number {
  return config.contentRevision ?? config.revision;
}

export type ConnectionTest = {
  revision: number;
  checkedAt: number;
  success: boolean;
  errorCode?: ErrorCode;
};

export type PublicConfig = ModelConfig & {
  hasCredential: boolean;
  lastTest?: ConnectionTest;
};

export type ConfigInput = Omit<ModelConfig, "revision" | "contentRevision"> & {
  expectedRevision: number;
  secret?: string;
  clear?: boolean;
};

export type ProviderProfile = {
  id: string;
  name: string;
  provider: Provider;
  protocol: Protocol;
  endpoint: string;
  noAuth?: boolean;
  updatedAt: number;
};

export type PublicProviderProfile = ProviderProfile & {
  hasCredential: boolean;
};

export type ProviderProfileInput = {
  id?: string;
  name: string;
  provider: Provider;
  protocol?: Protocol;
  endpoint: string;
  noAuth?: boolean;
  secret?: string;
  clear?: boolean;
};

export type ErrorCode =
  | "context-budget"
  | "index-not-ready"
  | "index-incomplete"
  | "configuration"
  | "credentials"
  | "conflict"
  | "permission"
  | "auth"
  | "rate-limit"
  | "timeout"
  | "cancelled"
  | "network"
  | "http"
  | "invalid-response"
  | "storage";

export class ServiceError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly diagnostic?: string,
  ) {
    super(code);
  }
}

export const errorText: Record<ErrorCode, string> = {
  "context-budget":
    "页面或单个目录信息超过推荐预算，未跳过任何目录；请缩短过长目录路径或手动选择。",
  "index-not-ready": "本地索引尚未就绪，请等待或重试本地索引后再构建语义索引。",
  "index-incomplete":
    "语义向量不完整，尚未启用。请点击构建 / 重试语义索引继续；会复用可用向量，仅补算缺失或变化的内容，可能计费。",
  configuration:
    "请检查 Base URL 和模型名；公网仅支持 HTTPS 地址，本机仅支持 localhost / 127.0.0.1。",
  credentials:
    "凭据不可用，请清除后重新填写；若多块配置同时失效，先清除全部 Key。",
  conflict: "配置已被其他窗口修改，请重新加载设置。",
  permission: "请先授予此服务地址的访问权限。",
  auth: "认证失败，请检查 API Key 和对应服务区域。",
  "rate-limit": "服务限流或额度不足，请检查账户后手动重试。",
  timeout: "请求超时，未自动重试；服务端可能已计费。",
  cancelled: "请求已取消，服务端可能已处理。",
  network: "网络请求失败，未自动重试；请检查地址与网络。",
  http: "服务拒绝请求，请检查模型、协议和账户能力。",
  "invalid-response": "服务返回的数据不符合此能力的格式，未使用该结果。",
  storage: "本地存储不可用；未保存配置或索引，请重试。",
};

export function codeOf(error: unknown): ErrorCode {
  return error instanceof ServiceError ? error.code : "storage";
}

export function isLoopbackEndpoint(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === "localhost" ||
        url.hostname === "127.0.0.1" ||
        url.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

export function endpoint(value: string): string {
  try {
    const url = new URL(value.trim());
    const allowedProtocol =
      url.protocol === "https:" ||
      (url.protocol === "http:" && isLoopbackEndpoint(url.href));
    if (
      !allowedProtocol ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      /[{}]/.test(value) ||
      url.pathname.includes("%")
    )
      throw Error();
    return url.href.replace(/\/+$/, "");
  } catch {
    throw new ServiceError("configuration");
  }
}

export function defaults(capability: Capability): PublicConfig {
  return {
    capability,
    provider: "OpenAI",
    protocol: "openai",
    endpoint: presets.OpenAI,
    model: capability === "jev" ? "gpt-6-luna" : "",
    revision: 0,
    hasCredential: false,
  };
}
