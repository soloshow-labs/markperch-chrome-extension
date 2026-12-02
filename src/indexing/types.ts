import { PORTRAIT_VERSION } from "../portraits/evidence";
import type { Bookmark } from "../contracts/domain";
import type { ErrorCode } from "../providers/config";
import type { PortraitFreshness } from "../recommendation/types";
export const PREVIOUS_INDEX_FORMAT = `flexsearch-0.8.212-segmenter-zh-prefix-${PORTRAIT_VERSION}`;
export const INDEX_FORMAT = `${PREVIOUS_INDEX_FORMAT}-scoped-portraits`;
export type IndexJob = {
  portraitFreshness?: PortraitFreshness;
  id: "local" | "semantic";
  generation: string;
  sourceRevision: number;
  portraitRevision: number;
  scopeRevision: number;
  format: string;
  configRevision: number;
  stage: "titles" | "profiles" | "publish" | "vectors";
  status: "pending" | "running" | "ready" | "error" | "uncertain";
  cursor: number;
  total: number;
  attemptId: string;
  leaseUntil: number;
  dimension: number;
  reused?: number;
  embedded?: number;
  excludedKey?: string;
  errorCode?: ErrorCode;
};
export type IndexProgress = IndexJob & {
  stale: boolean;
  needsUpdate?: boolean;
  usableVectors?: number;
  storedVectors?: number;
  incompleteVectors?: boolean;
};
export type IndexChunk = {
  id: string;
  generation: string;
  rows?: Bookmark[];
  exportKey?: string;
  serialized?: string;
};
export type FolderProfile = {
  id: string;
  generation: string;
  folderId: string;
  text: string;
};
export type FolderVector = {
  id: string;
  generation: string;
  folderId: string;
  values: Float32Array;
  sourceHash?: string;
};
