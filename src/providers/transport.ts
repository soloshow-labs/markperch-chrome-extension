import {
  endpoint,
  resolveProtocol,
  ServiceError,
  type ModelConfig,
} from "./config";
import type { Vault } from "../credentials/vault";

export type TransportOptions = {
  method?: "POST" | "GET";
  secretOverride?: string;
  beforeDispatch?: () => Promise<void>;
  /** Optional SSE text delta callback; when provided and the server returns text/event-stream, deltas stream incrementally. */
  onDelta?: (accumulatedText: string) => void;
};

export type Transport = (
  config: ModelConfig,
  path: string,
  body: unknown,
  signal?: AbortSignal,
  options?: TransportOptions,
) => Promise<unknown>;

const ALLOWED_PATHS = new Set([
  "chat/completions",
  "embeddings",
  "systemone",
  "messages",
  "models",
]);

export function createTransport(
  vault: Vault,
  allowed: (origin: string) => Promise<boolean>,
  fetcher: typeof fetch = fetch,
  timeoutMs = 20000,
  maxResponseBytes = 2_000_000,
): Transport {
  if (
    !Number.isSafeInteger(maxResponseBytes) ||
    maxResponseBytes < 1 ||
    maxResponseBytes > 4_000_000
  )
    throw new ServiceError("configuration");
  return async (config, path, body, signal, options) => {
    const base = endpoint(config.endpoint);
    if (!ALLOWED_PATHS.has(path)) throw new ServiceError("configuration");
    if (!(await allowed(new URL(base).origin)))
      throw new ServiceError("permission");
    const secret =
      options?.secretOverride !== undefined
        ? options.secretOverride
        : await vault.secret(config);
    const protocol = resolveProtocol(config);
    const method = options?.method ?? "POST";
    const headers: Record<string, string> = {};
    if (method === "POST") headers["Content-Type"] = "application/json";
    if (protocol === "anthropic") {
      if (secret) headers["x-api-key"] = secret;
      headers["anthropic-version"] = "2023-06-01";
      headers["anthropic-dangerous-direct-browser-access"] = "true";
    } else if (secret) {
      headers.Authorization = `Bearer ${secret}`;
    }
    const fetchController = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => {
      fetchController.abort();
    };
    if (signal) {
      if (signal.aborted) fetchController.abort();
      else signal.addEventListener("abort", onCallerAbort, { once: true });
    }
    let initialTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(
      () => {
        timedOut = true;
        fetchController.abort();
      },
      timeoutMs,
    );
    const clearInitialTimer = () => {
      if (initialTimer !== undefined) {
        clearTimeout(initialTimer);
        initialTimer = undefined;
      }
    };
    try {
      if (options?.beforeDispatch) await options.beforeDispatch();
      if (fetchController.signal.aborted)
        throw new DOMException("Aborted", "AbortError");
      const response = await fetcher(`${base}/${path}`, {
        method,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers,
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        signal: fetchController.signal,
      });
      if (!response.ok) {
        const diagnostic = await httpDiagnostic(response);
        throw new ServiceError(
          response.status === 401 || response.status === 403
            ? "auth"
            : response.status === 429 || response.status === 529
              ? "rate-limit"
              : "http",
          diagnostic,
        );
      }
      if (!response.body) throw new ServiceError("invalid-response");
      const contentType = response.headers.get("content-type") ?? "";
      const isSSE =
        !!options?.onDelta && /text\/event-stream/i.test(contentType);
      const reader = response.body.getReader();
      if (isSSE) {
        clearInitialTimer();
        const readChunkWithTimeout = async () => {
          if (fetchController.signal.aborted)
            throw new DOMException("Aborted", "AbortError");
          let chunkTimer: ReturnType<typeof setTimeout> | undefined;
          let onAbort: (() => void) | undefined;
          try {
            return await Promise.race([
              reader.read(),
              new Promise<never>((_, reject) => {
                onAbort = () =>
                  reject(new DOMException("Aborted", "AbortError"));
                fetchController.signal.addEventListener("abort", onAbort, {
                  once: true,
                });
                chunkTimer = setTimeout(() => {
                  timedOut = true;
                  fetchController.abort();
                }, timeoutMs);
              }),
            ]);
          } finally {
            if (chunkTimer !== undefined) clearTimeout(chunkTimer);
            if (onAbort)
              fetchController.signal.removeEventListener("abort", onAbort);
          }
        };
        const decoder = new TextDecoder();
        let buffer = "";
        let length = 0;
        let accumulated = "";
        let finishReason: string | null = null;
        let usage: Record<string, unknown> | undefined;
        let anthropicInput = 0;
        let anthropicCacheCreation = 0;
        let anthropicCacheRead = 0;
        let anthropicOutput = 0;
        let sseEvent = "";
        const safeInt = (val: unknown) =>
          typeof val === "number" && Number.isSafeInteger(val) && val >= 0
            ? val
            : 0;
        const processLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line) {
            sseEvent = "";
            return;
          }
          if (line.startsWith(":")) return;
          if (line.startsWith("event:")) {
            sseEvent = line.slice(6).trim().toLowerCase();
            return;
          }
          if (!line.startsWith("data:")) return;
          const currentEvent = sseEvent;
          sseEvent = "";
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") return;
          let evt: unknown;
          try {
            evt = JSON.parse(payload);
          } catch {
            if (currentEvent === "error") throw sseServiceError(payload);
            return;
          }
          if (!evt || typeof evt !== "object") {
            if (currentEvent === "error") throw sseServiceError(evt);
            return;
          }
          const rec = evt as Record<string, unknown>;
          const mergeOuterStatus = (rawError: unknown): unknown =>
            rawError && typeof rawError === "object" && !Array.isArray(rawError)
              ? typeof rec.status === "number" &&
                !("status" in (rawError as Record<string, unknown>))
                ? {
                    status: rec.status,
                    ...(rawError as Record<string, unknown>),
                  }
                : rawError
              : typeof rawError === "string" && typeof rec.status === "number"
                ? { status: rec.status, message: rawError }
                : rawError;
          if (currentEvent === "error" || rec.type === "error") {
            throw sseServiceError(mergeOuterStatus(rec.error ?? rec));
          }
          if (
            rec.error !== undefined &&
            rec.error !== null &&
            rec.error !== false
          ) {
            throw sseServiceError(mergeOuterStatus(rec.error));
          }
          if (protocol === "anthropic") {
            if (
              rec.type === "message_start" &&
              rec.message &&
              typeof rec.message === "object"
            ) {
              const msgUsage = (rec.message as Record<string, unknown>).usage;
              if (msgUsage && typeof msgUsage === "object") {
                const u = msgUsage as Record<string, unknown>;
                anthropicInput = safeInt(u.input_tokens);
                anthropicCacheCreation = safeInt(u.cache_creation_input_tokens);
                anthropicCacheRead = safeInt(u.cache_read_input_tokens);
              }
            } else if (
              rec.type === "content_block_delta" &&
              rec.delta &&
              typeof rec.delta === "object"
            ) {
              const delta = rec.delta as Record<string, unknown>;
              if (
                delta.type === "text_delta" &&
                typeof delta.text === "string"
              ) {
                accumulated += delta.text;
                options.onDelta?.(accumulated);
              }
            } else if (rec.type === "message_delta") {
              if (rec.delta && typeof rec.delta === "object") {
                const sr = (rec.delta as Record<string, unknown>).stop_reason;
                if (typeof sr === "string") finishReason = sr;
              }
              if (rec.usage && typeof rec.usage === "object") {
                const u = rec.usage as Record<string, unknown>;
                if (
                  typeof u.input_tokens === "number" &&
                  Number.isSafeInteger(u.input_tokens) &&
                  u.input_tokens >= 0
                )
                  anthropicInput = u.input_tokens;
                if (
                  typeof u.cache_creation_input_tokens === "number" &&
                  Number.isSafeInteger(u.cache_creation_input_tokens) &&
                  u.cache_creation_input_tokens >= 0
                )
                  anthropicCacheCreation = u.cache_creation_input_tokens;
                if (
                  typeof u.cache_read_input_tokens === "number" &&
                  Number.isSafeInteger(u.cache_read_input_tokens) &&
                  u.cache_read_input_tokens >= 0
                )
                  anthropicCacheRead = u.cache_read_input_tokens;
                if (
                  typeof u.output_tokens === "number" &&
                  Number.isSafeInteger(u.output_tokens) &&
                  u.output_tokens >= 0
                )
                  anthropicOutput = u.output_tokens;
              }
            }
            return;
          }
          if (rec.usage && typeof rec.usage === "object")
            usage = rec.usage as Record<string, unknown>;
          const choices = Array.isArray(rec.choices) ? rec.choices : [];
          const first =
            choices[0] && typeof choices[0] === "object"
              ? (choices[0] as Record<string, unknown>)
              : undefined;
          if (first) {
            if (typeof first.finish_reason === "string")
              finishReason = first.finish_reason;
            const delta =
              first.delta && typeof first.delta === "object"
                ? (first.delta as Record<string, unknown>)
                : undefined;
            if (delta && typeof delta.content === "string" && delta.content) {
              accumulated += delta.content;
              options.onDelta?.(accumulated);
            }
          }
        };
        try {
          for (;;) {
            const { value, done } = await readChunkWithTimeout();
            if (done) break;
            length += value.byteLength;
            if (length > maxResponseBytes)
              throw new ServiceError("invalid-response");
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? "";
            for (const line of lines) processLine(line);
          }
          buffer += decoder.decode();
          if (buffer.trim()) processLine(buffer);
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        if (protocol === "anthropic") {
          const hasAnthropicUsage =
            anthropicInput > 0 ||
            anthropicCacheCreation > 0 ||
            anthropicCacheRead > 0 ||
            anthropicOutput > 0;
          return {
            stop_reason: finishReason ?? "end_turn",
            content: [{ type: "text", text: accumulated }],
            ...(hasAnthropicUsage
              ? {
                  usage: {
                    input_tokens: anthropicInput,
                    ...(anthropicCacheCreation
                      ? { cache_creation_input_tokens: anthropicCacheCreation }
                      : {}),
                    ...(anthropicCacheRead
                      ? { cache_read_input_tokens: anthropicCacheRead }
                      : {}),
                    output_tokens: anthropicOutput,
                  },
                }
              : {}),
          };
        }
        return {
          choices: [
            {
              finish_reason: finishReason ?? "stop",
              message: { content: accumulated },
            },
          ],
          ...(usage ? { usage } : {}),
        };
      }
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > maxResponseBytes)
            throw new ServiceError("invalid-response");
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      try {
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
      } catch {
        throw new ServiceError("invalid-response");
      }
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(
        signal?.aborted ? "cancelled" : timedOut ? "timeout" : "network",
      );
    } finally {
      clearInitialTimer();
      signal?.removeEventListener("abort", onCallerAbort);
    }
  };
}

const DIAGNOSTIC_CODES = new Set([
  "invalid_api_key",
  "authentication_error",
  "insufficient_quota",
  "rate_limit_exceeded",
  "rate_limit_error",
  "overloaded_error",
  "model_not_found",
  "not_found_error",
  "invalid_request_error",
  "content_filter",
  "content_policy_violation",
  "context_length_exceeded",
  "unsupported_parameter",
  "unsupported_value",
  "invalid_value",
  "account_deactivated",
  "billing_hard_limit_reached",
  "unsupported_country_region_territory",
  "server_error",
  "api_error",
  "permission_denied",
  "permission_error",
]);

const DIAGNOSTIC_PARAMS = new Set([
  "model",
  "input",
  "encoding_format",
  "dimensions",
  "max_tokens",
  "max_completion_tokens",
  "response_format",
]);

const AUTH_ERROR_CODES = new Set([
  "invalid_api_key",
  "authentication_error",
  "permission_denied",
  "permission_error",
  "account_deactivated",
]);

const RATE_LIMIT_ERROR_CODES = new Set([
  "insufficient_quota",
  "rate_limit_exceeded",
  "rate_limit_error",
  "overloaded_error",
  "billing_hard_limit_reached",
]);

function extractAllowlistedErrorDetails(
  error: unknown,
  classifyRateLimitAndAuthMessages: boolean,
): {
  status?: number;
  code?: string;
  tag?: string;
  param?: string;
} {
  if (typeof error === "string") {
    return {
      tag: classifyMessageTag(error, classifyRateLimitAndAuthMessages),
    };
  }
  if (!error || typeof error !== "object") return {};
  const rec = error as Record<string, unknown>;
  const rawStatus =
    typeof rec.status === "number"
      ? rec.status
      : typeof rec.code === "number"
        ? rec.code
        : undefined;
  const status =
    rawStatus !== undefined &&
    Number.isInteger(rawStatus) &&
    rawStatus >= 400 &&
    rawStatus <= 599
      ? rawStatus
      : undefined;
  const code =
    typeof rec.code === "string" && DIAGNOSTIC_CODES.has(rec.code)
      ? rec.code
      : typeof rec.type === "string" && DIAGNOSTIC_CODES.has(rec.type)
        ? rec.type
        : undefined;
  const tag =
    typeof rec.message === "string"
      ? classifyMessageTag(rec.message, classifyRateLimitAndAuthMessages)
      : undefined;
  const param =
    typeof rec.param === "string" && DIAGNOSTIC_PARAMS.has(rec.param)
      ? rec.param
      : undefined;
  return { status, code, tag, param };
}

function classifyMessageTag(
  message: string,
  classifyRateLimitAndAuthMessages: boolean,
): string | undefined {
  if (
    /content (?:exists risk|filter)|sensitive content|content policy/i.test(
      message,
    )
  )
    return "content-filter";
  if (/insufficient balance/i.test(message)) return "insufficient-balance";
  if (/context length|maximum context/i.test(message)) return "context-length";
  if (classifyRateLimitAndAuthMessages) {
    if (/rate.?limit|overloaded|too many requests|quota/i.test(message))
      return "rate-limit";
    if (
      /invalid.?api.?key|authentication|unauthorized|permission/i.test(message)
    )
      return "auth-error";
  }
  return undefined;
}

function sseServiceError(rawError: unknown): ServiceError {
  const { status, code, tag, param } = extractAllowlistedErrorDetails(
    rawError,
    true,
  );
  const parts = [status !== undefined ? `SSE ${status}` : "SSE"];
  if (code) parts.push(code);
  if (tag) parts.push(tag);
  if (param) parts.push(`param=${param}`);
  const errorCode =
    status === 401 ||
    status === 403 ||
    (code !== undefined && AUTH_ERROR_CODES.has(code)) ||
    tag === "auth-error"
      ? "auth"
      : status === 429 ||
          status === 529 ||
          (code !== undefined && RATE_LIMIT_ERROR_CODES.has(code)) ||
          tag === "insufficient-balance" ||
          tag === "rate-limit"
        ? "rate-limit"
        : "http";
  return new ServiceError(errorCode, parts.join(" · "));
}

// Never surface server messages: they may echo credentials or private input.
async function httpDiagnostic(response: Response): Promise<string> {
  const parts = [`HTTP ${response.status}`];
  const reader = response.body?.getReader();
  if (!reader) return parts.join(" · ");
  try {
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 16_384) return parts.join(" · ");
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const error = JSON.parse(new TextDecoder().decode(bytes))?.error;
    const { code, tag, param } = extractAllowlistedErrorDetails(error, false);
    if (code) parts.push(code);
    if (tag) parts.push(tag);
    if (param) parts.push(`param=${param}`);
  } catch {
    /* Preserve the HTTP status even for non-JSON or interrupted bodies. */
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return parts.join(" · ");
}
