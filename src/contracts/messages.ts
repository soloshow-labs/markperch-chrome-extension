import * as v from "valibot";
import { capabilities, protocols, providerIds } from "../providers/config";
import {
  MAX_SEMANTIC_SKIP_FOLDER_LIMIT,
  MAX_SEMANTIC_TIMEOUT_MS,
  MIN_SEMANTIC_SKIP_FOLDER_LIMIT,
  MIN_SEMANTIC_TIMEOUT_MS,
} from "../recommendation/types";
const capability = v.picklist(capabilities);
const protocol = v.picklist(protocols);
const provider = v.picklist(providerIds);
const id = v.pipe(v.string(), v.minLength(1), v.maxLength(256));
const text = v.pipe(v.string(), v.maxLength(4096));
const url = v.pipe(v.string(), v.minLength(1), v.maxLength(32768));
const int = v.pipe(v.number(), v.integer(), v.minValue(0));
const portraitFreshness = v.picklist(["soft", "strict"]);
const semanticSkipFolderLimit = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(MIN_SEMANTIC_SKIP_FOLDER_LIMIT),
  v.maxValue(MAX_SEMANTIC_SKIP_FOLDER_LIMIT),
);
const semanticTimeoutMs = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(MIN_SEMANTIC_TIMEOUT_MS),
  v.maxValue(MAX_SEMANTIC_TIMEOUT_MS),
);
const backupPortraitStringList = v.pipe(
  v.array(v.pipe(v.string(), v.maxLength(2048))),
  v.maxLength(10),
);
const backupPortraitSchema = v.strictObject({
  purpose: v.pipe(
    v.string(),
    v.maxLength(500),
    v.check((s) => s.trim().length > 0),
  ),
  includes: backupPortraitStringList,
  excludes: backupPortraitStringList,
  distinctions: backupPortraitStringList,
  needsMore: v.boolean(),
});
const backupPortraitItem = v.strictObject({
  folderPath: v.pipe(v.string(), v.maxLength(2048)),
  sourceHash: v.pipe(v.string(), v.maxLength(256)),
  neighborHash: v.optional(v.pipe(v.string(), v.maxLength(256))),
  portrait: backupPortraitSchema,
  updatedAt: v.pipe(
    v.number(),
    v.check((n) => Number.isFinite(n)),
  ),
});
const page = v.variant("kind", [
  v.strictObject({
    kind: v.literal("document"),
    tabId: int,
    documentId: id,
    url,
    revision: int,
  }),
  v.strictObject({
    kind: v.literal("metadata"),
    tabId: int,
    url,
    revision: int,
  }),
]);
const expected = v.strictObject({ id, parentId: id, title: text, url });
const save = v.strictObject({
  operationId: id,
  sessionId: id,
  page,
  folderId: id,
  title: text,
  url,
  target: v.variant("kind", [
    v.strictObject({ kind: v.literal("create") }),
    v.strictObject({ kind: v.literal("edit"), expected }),
  ]),
  feedback: v.strictObject({
    version: v.literal(1),
    selection: v.picklist(["manual", "automatic", "existing"]),
    recommendation: v.optional(
      v.strictObject({
        best: id,
        alternatives: v.pipe(v.array(id), v.maxLength(3)),
        preferenceApplied: v.boolean(),
      }),
    ),
  }),
});
export const requestSchema = v.variant("type", [
  v.strictObject({ type: v.literal("learning-scope-get") }),
  v.strictObject({
    type: v.literal("learning-scope-set"),
    ignoredFolderIds: v.pipe(v.array(id), v.maxLength(5000)),
    expectedRevision: int,
  }),
  v.strictObject({ type: v.literal("recommendation-settings-get") }),
  v.strictObject({
    type: v.literal("semantic-settings-set"),
    enabled: v.boolean(),
    portraitFreshness: v.optional(portraitFreshness),
    semanticSkipFolderLimit: v.optional(semanticSkipFolderLimit),
    semanticTimeoutMs: v.optional(semanticTimeoutMs),
  }),
  v.strictObject({
    type: v.literal("recommendation-settings-set"),
    expectedRevision: int,
    enabled: v.boolean(),
    strategy: v.optional(v.picklist(["fast", "thorough"])),
    excludedOrigins: v.pipe(
      v.array(v.pipe(v.string(), v.maxLength(2048))),
      v.maxLength(500),
    ),
    portraitFreshness: v.optional(portraitFreshness),
    semanticSkipFolderLimit: v.optional(semanticSkipFolderLimit),
    semanticTimeoutMs: v.optional(semanticTimeoutMs),
  }),
  v.strictObject({ type: v.literal("clear-preferences") }),
  v.strictObject({ type: v.literal("preference-summary") }),
  v.strictObject({ type: v.literal("recommendation-state"), sessionId: id }),
  v.strictObject({
    type: v.literal("recommendation-start"),
    sessionId: id,
    deep: v.boolean(),
    retry: v.boolean(),
  }),
  v.strictObject({
    type: v.literal("recommendation-poll"),
    sessionId: id,
    requestId: id,
  }),
  v.strictObject({
    type: v.literal("recommendation-cancel"),
    sessionId: id,
    requestId: v.optional(id),
  }),

  v.strictObject({ type: v.literal("ai-get") }),
  v.strictObject({
    type: v.literal("ai-save"),
    config: v.strictObject({
      capability,
      provider,
      protocol: v.optional(protocol),
      endpoint: v.pipe(v.string(), v.maxLength(2048)),
      model: v.pipe(v.string(), v.maxLength(256)),
      profileId: v.optional(id),
      noAuth: v.optional(v.boolean()),
      dimensions: v.optional(
        v.pipe(v.number(), v.integer(), v.minValue(64), v.maxValue(8192)),
      ),
      expectedRevision: int,
      secret: v.optional(v.pipe(v.string(), v.maxLength(8192))),
      clear: v.optional(v.boolean()),
    }),
  }),
  v.strictObject({ type: v.literal("ai-test"), capability }),
  v.strictObject({ type: v.literal("ai-profiles-get") }),
  v.strictObject({
    type: v.literal("ai-profile-save"),
    profile: v.strictObject({
      id: v.optional(id),
      name: v.pipe(v.string(), v.minLength(1), v.maxLength(80)),
      provider,
      protocol: v.optional(protocol),
      endpoint: v.pipe(v.string(), v.maxLength(2048)),
      noAuth: v.optional(v.boolean()),
      secret: v.optional(v.pipe(v.string(), v.maxLength(8192))),
      clear: v.optional(v.boolean()),
    }),
  }),
  v.strictObject({ type: v.literal("ai-profile-delete"), id }),
  v.strictObject({
    type: v.literal("ai-models-list"),
    capability,
    provider,
    protocol: v.optional(protocol),
    endpoint: v.pipe(v.string(), v.maxLength(2048)),
    profileId: v.optional(id),
    noAuth: v.optional(v.boolean()),
    secret: v.optional(v.pipe(v.string(), v.maxLength(8192))),
  }),
  v.strictObject({
    type: v.literal("usage-summary-get"),
    days: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(365)),
    ),
  }),
  v.strictObject({ type: v.literal("index-status") }),
  v.strictObject({
    type: v.literal("index-start"),
    semantic: v.boolean(),
    retry: v.boolean(),
  }),
  v.strictObject({
    type: v.literal("title-search"),
    query: v.pipe(v.string(), v.maxLength(256)),
  }),

  v.strictObject({ type: v.literal("open-panel") }),
  v.strictObject({
    type: v.literal("fallback-grant"),
    rebind: v.optional(v.boolean()),
  }),
  v.strictObject({ type: v.literal("redeem"), grant: id }),
  v.strictObject({ type: v.literal("launcher-config") }),
  v.strictObject({ type: v.literal("hide-origin") }),
  v.strictObject({ type: v.literal("settings-get") }),
  v.strictObject({
    type: v.literal("settings-set"),
    enabled: v.boolean(),
    hiddenOrigins: v.pipe(
      v.array(v.pipe(v.string(), v.maxLength(2048))),
      v.maxLength(500),
    ),
    pinnedFolderIds: v.optional(v.pipe(v.array(id), v.maxLength(8))),
    autoCloseAfterSave: v.optional(v.boolean()),
  }),
  v.strictObject({
    type: v.literal("position"),
    x: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
    y: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  }),
  v.strictObject({ type: v.literal("init"), sessionId: id }),
  v.strictObject({ type: v.literal("recent-folders"), sessionId: id }),
  v.strictObject({
    type: v.literal("search"),
    sessionId: id,
    query: v.pipe(v.string(), v.maxLength(256)),
  }),
  v.strictObject({
    type: v.literal("children"),
    sessionId: id,
    parentId: v.nullable(id),
    offset: int,
  }),
  v.strictObject({ type: v.literal("folder"), sessionId: id, folderId: id }),
  v.strictObject({ type: v.literal("edit"), sessionId: id, bookmarkId: id }),
  v.strictObject({ type: v.literal("save"), input: save }),
  v.strictObject({
    type: v.literal("create-folder"),
    input: v.strictObject({
      operationId: id,
      sessionId: id,
      parentId: id,
      title: v.pipe(text, v.minLength(1)),
    }),
  }),
  v.strictObject({
    type: v.literal("undo"),
    sessionId: id,
    saveOperationId: id,
  }),
  v.strictObject({
    type: v.literal("remove-bookmark"),
    input: v.strictObject({
      sessionId: id,
      page,
      expected,
    }),
  }),
  v.strictObject({
    type: v.literal("restore-bookmark"),
    input: v.strictObject({
      sessionId: id,
      page,
      removalId: id,
    }),
  }),
  v.strictObject({
    type: v.literal("pin-folder"),
    sessionId: id,
    folderId: id,
    pinned: v.boolean(),
  }),
  v.strictObject({ type: v.literal("refresh"), sessionId: id }),
  v.strictObject({
    type: v.literal("portrait-notify"),
    folderId: v.optional(id),
  }),
  v.strictObject({ type: v.literal("backup-export-snapshot") }),
  v.strictObject({
    type: v.literal("backup-apply-portraits"),
    portraits: v.pipe(v.array(backupPortraitItem), v.maxLength(5000)),
  }),
]);
export type Request = v.InferOutput<typeof requestSchema>;
export type Reply<T = unknown> =
  { ok: true; data: T } | { ok: false; error: string };
export function parseRequest(value: unknown): Request | null {
  try {
    const maxBytes =
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (value as { type?: unknown }).type === "backup-apply-portraits"
        ? 5_500_000
        : 65_536;
    if (JSON.stringify(value).length > maxBytes) return null;
    const result = v.safeParse(requestSchema, value);
    return result.success ? result.output : null;
  } catch {
    return null;
  }
}
