import * as v from "valibot";
import type { PageKey } from "../contracts/domain";
import type {
  PageEvidence,
  RecommendationResult,
  RecommendationSettings,
} from "./types";
import {
  MAX_SEMANTIC_SKIP_FOLDER_LIMIT,
  MAX_SEMANTIC_TIMEOUT_MS,
  MIN_SEMANTIC_SKIP_FOLDER_LIMIT,
  MIN_SEMANTIC_TIMEOUT_MS,
  recommendationDefaults,
} from "./types";
const short = v.pipe(v.string(), v.maxLength(512));
const evidenceSchema = v.strictObject({
  title: short,
  url: v.pipe(v.string(), v.maxLength(32768)),
  description: short,
  headings: v.pipe(
    v.array(v.pipe(v.string(), v.maxLength(160))),
    v.maxLength(12),
  ),
  tags: v.optional(
    v.pipe(v.array(v.pipe(v.string(), v.maxLength(48))), v.maxLength(8)),
  ),
  text: v.pipe(v.string(), v.maxLength(6000)),
  truncated: v.boolean(),
  mode: v.picklist(["body", "metadata"]),
});
export async function recommendationSettings(): Promise<RecommendationSettings> {
  const value = (await chrome.storage.local.get("recommendationSettings"))
    .recommendationSettings;
  const parsed = v.safeParse(
    v.object({
      enabled: v.boolean(),
      semanticEnabled: v.optional(v.boolean(), false),
      strategy: v.optional(v.picklist(["fast", "thorough"])),
      excludedOrigins: v.array(v.string()),
      ignoredFolderIds: v.optional(v.array(v.string()), []),
      portraitFreshness: v.optional(v.unknown()),
      semanticSkipFolderLimit: v.optional(v.unknown()),
      semanticTimeoutMs: v.optional(v.unknown()),
      revision: v.number(),
    }),
    value,
  );
  if (!parsed.success) return { ...recommendationDefaults };
  const output: RecommendationSettings = {
    enabled: parsed.output.enabled,
    semanticEnabled: parsed.output.semanticEnabled,
    ...(parsed.output.strategy ? { strategy: parsed.output.strategy } : {}),
    excludedOrigins: parsed.output.excludedOrigins,
    ignoredFolderIds: parsed.output.ignoredFolderIds,
    revision: parsed.output.revision,
  };
  if (
    parsed.output.portraitFreshness === "soft" ||
    parsed.output.portraitFreshness === "strict"
  ) {
    output.portraitFreshness = parsed.output.portraitFreshness;
  }
  if (
    typeof parsed.output.semanticSkipFolderLimit === "number" &&
    Number.isInteger(parsed.output.semanticSkipFolderLimit) &&
    parsed.output.semanticSkipFolderLimit >= MIN_SEMANTIC_SKIP_FOLDER_LIMIT &&
    parsed.output.semanticSkipFolderLimit <= MAX_SEMANTIC_SKIP_FOLDER_LIMIT
  ) {
    output.semanticSkipFolderLimit = parsed.output.semanticSkipFolderLimit;
  }
  if (
    typeof parsed.output.semanticTimeoutMs === "number" &&
    Number.isInteger(parsed.output.semanticTimeoutMs) &&
    parsed.output.semanticTimeoutMs >= MIN_SEMANTIC_TIMEOUT_MS &&
    parsed.output.semanticTimeoutMs <= MAX_SEMANTIC_TIMEOUT_MS
  ) {
    output.semanticTimeoutMs = parsed.output.semanticTimeoutMs;
  }
  return output;
}
export async function extractCurrentPage(page: PageKey): Promise<PageEvidence> {
  if (page.kind === "document") {
    const read = async () => {
      const value: unknown = await chrome.tabs.sendMessage(
        page.tabId,
        { type: "extract-page" },
        { documentId: page.documentId },
      );
      const parsed = v.safeParse(evidenceSchema, value);
      return parsed.success && parsed.output.url === page.url
        ? parsed.output
        : null;
    };
    try {
      const reused = await read();
      if (reused) return reused;
    } catch {
      /* Extractor is not yet loaded in this document; inject once below. */
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId: page.tabId, documentIds: [page.documentId] },
        files: ["content-scripts/extractor.js"],
      });
      const extracted = await read();
      if (extracted) return extracted;
    } catch {
      /* Restricted document or unavailable host grant: metadata only. */
    }
  }
  const tab = await chrome.tabs.get(page.tabId);
  return {
    title: (tab.title ?? "").slice(0, 512),
    url: page.url,
    description: "",
    headings: [],
    text: "",
    truncated: false,
    mode: "metadata",
  };
}
export async function claimRecommendation(key: string, retry: boolean) {
  const now = Date.now();
  const raw = (await chrome.storage.session.get("recommendationClaims"))
    .recommendationClaims as { key: string; time: number }[] | undefined;
  const rows = (raw ?? []).filter((r) => now - r.time < 30 * 60_000).slice(-99);
  if (!retry && rows.some((r) => r.key === key)) return false;
  await chrome.storage.session.set({
    recommendationClaims: [
      ...rows.filter((r) => r.key !== key),
      { key, time: now },
    ],
  });
  return true;
}
type CachedEntry = { key: string; time: number; result: RecommendationResult };
const CACHE_TTL_MS = 30 * 60_000;
const CACHE_LIMIT = 30;
/** Bounded session-only cache of completed results (folder IDs & metadata only, never page text). */
export async function readRecommendationCache(
  key: string,
): Promise<RecommendationResult | null> {
  const now = Date.now();
  const raw = (await chrome.storage.session.get("recommendationCache"))
    .recommendationCache as CachedEntry[] | undefined;
  const hit = (raw ?? []).find(
    (entry) => entry.key === key && now - entry.time < CACHE_TTL_MS,
  );
  return hit ? hit.result : null;
}
export async function writeRecommendationCache(
  key: string,
  result: RecommendationResult,
): Promise<void> {
  const now = Date.now();
  const raw = (await chrome.storage.session.get("recommendationCache"))
    .recommendationCache as CachedEntry[] | undefined;
  const kept = (raw ?? [])
    .filter((entry) => entry.key !== key && now - entry.time < CACHE_TTL_MS)
    .slice(-(CACHE_LIMIT - 1));
  await chrome.storage.session.set({
    recommendationCache: [...kept, { key, time: now, result }],
  });
}
