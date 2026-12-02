import type { Folder, Hit, Recommendation } from "../contracts/domain";
import type { ErrorCode } from "../providers/config";
import { packPage } from "./evidence-packing";
export type RecommendationStage =
  "extracting" | "recalling" | "ranking" | "verifying";
export type RecommendationStrategy = "fast" | "thorough";
export type PortraitFreshness = "soft" | "strict";
export const DEFAULT_PORTRAIT_FRESHNESS: PortraitFreshness = "soft";
export const DEFAULT_SEMANTIC_SKIP_FOLDER_LIMIT = 32;
export const MIN_SEMANTIC_SKIP_FOLDER_LIMIT = 0;
export const MAX_SEMANTIC_SKIP_FOLDER_LIMIT = 350;
export const DEFAULT_SEMANTIC_TIMEOUT_MS = 800;
export const MIN_SEMANTIC_TIMEOUT_MS = 100;
export const MAX_SEMANTIC_TIMEOUT_MS = 5000;
export type RecommendationPreview = {
  source: "local" | "ai";
  folders: Pick<Folder, "id" | "title" | "path">[];
  reasons?: Record<string, string>;
  scores?: Record<string, number>;
};
export type SuggestedFolder = {
  parentId: string;
  parentPath: string;
  title: string;
};
export type PageEvidence = {
  title: string;
  url: string;
  description: string;
  headings: string[];
  tags?: string[];
  text: string;
  truncated: boolean;
  mode: "body" | "metadata";
};
export type RecommendationResult = Recommendation & {
  alternatives: string[];
  folders: Pick<Folder, "id" | "title" | "path">[];
  local: Hit[];
  reasons?: Record<string, string>;
  scores?: Record<string, number>;
  suggestedFolder?: SuggestedFolder;
  errorCode?: ErrorCode;
  reason?: "excluded" | "disabled" | "stale" | "interrupted";
  evidence?: Pick<PageEvidence, "mode" | "truncated">;
  timings: Record<string, number>;
  preference?: {
    matchedExamples: number;
    supportedFolders: number;
    applied: boolean;
  };
  usage?: {
    input: number;
    output: number;
    measured: number;
    requests: number;
    cachedInput?: number;
  };
};
export type RecommendationSettings = {
  enabled: boolean;
  excludedOrigins: string[];
  ignoredFolderIds?: string[];
  semanticEnabled?: boolean;
  strategy?: RecommendationStrategy;
  portraitFreshness?: PortraitFreshness;
  semanticSkipFolderLimit?: number;
  semanticTimeoutMs?: number;
  revision: number;
};
export const recommendationDefaults: RecommendationSettings = {
  enabled: false,
  semanticEnabled: false,
  strategy: "fast",
  excludedOrigins: [],
  ignoredFolderIds: [],
  portraitFreshness: DEFAULT_PORTRAIT_FRESHNESS,
  semanticSkipFolderLimit: DEFAULT_SEMANTIC_SKIP_FOLDER_LIMIT,
  semanticTimeoutMs: DEFAULT_SEMANTIC_TIMEOUT_MS,
  revision: 0,
};
export function excluded(url: string, origins: string[]) {
  try {
    return origins.includes(new URL(url).origin);
  } catch {
    return true;
  }
}
export function pageState(evidence: PageEvidence) {
  return JSON.stringify({
    title: evidence.title.slice(0, 512),
    // Query strings, fragments and userinfo can carry credentials. They are never sent.
    url: publicPageURL(evidence.url),
    description: evidence.description.slice(0, 512),
    headings: evidence.headings.slice(0, 12),
    ...(evidence.tags?.length ? { tags: evidence.tags.slice(0, 8) } : {}),
    text: evidence.text.slice(0, 6000),
  });
}
export function compactPageState(evidence: PageEvidence) {
  const packed = packPage(evidence);
  return JSON.stringify({
    title: packed.title,
    url: publicPageURL(evidence.url),
    ...(packed.description ? { description: packed.description } : {}),
    ...(evidence.tags?.length ? { tags: evidence.tags.slice(0, 8) } : {}),
    ...(packed.headings.length ? { headings: packed.headings } : {}),
    ...(packed.text ? { text: packed.text } : {}),
  });
}
export function publicPageURL(value: string) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol)
      ? `${url.origin}${url.pathname}`.slice(0, 1024)
      : "";
  } catch {
    return "";
  }
}
