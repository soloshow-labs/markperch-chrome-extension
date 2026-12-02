import { ignoredFolderSet } from "../bookmarks/learning-scope";
import { normalizeSiteOrigin } from "./site-origin";
import { normalizeLanguage, type Language } from "../i18n/core";
import { normalizeTheme, type ThemeMode } from "../ui/theme";
import {
  capabilities,
  endpoint,
  protocols,
  providerIds,
  type Capability,
  type Protocol,
  type Provider,
  type PublicConfig,
} from "../providers/config";
import type { Portrait } from "../portraits/model";
import type { PortraitRecord } from "../portraits/store";
import type { Folder, LocalSettings } from "../contracts/domain";
import {
  DEFAULT_PORTRAIT_FRESHNESS,
  DEFAULT_SEMANTIC_SKIP_FOLDER_LIMIT,
  DEFAULT_SEMANTIC_TIMEOUT_MS,
  MAX_SEMANTIC_SKIP_FOLDER_LIMIT,
  MAX_SEMANTIC_TIMEOUT_MS,
  MIN_SEMANTIC_SKIP_FOLDER_LIMIT,
  MIN_SEMANTIC_TIMEOUT_MS,
  type PortraitFreshness,
  type RecommendationSettings,
  type RecommendationStrategy,
} from "../recommendation/types";

const BACKUP_VERSION = 2;
const MAX_BACKUP_CHARS = 5_000_000;
// UTF-8 needs at most three bytes per UTF-16 code unit, plus an optional BOM.
export const MAX_BACKUP_BYTES = MAX_BACKUP_CHARS * 3 + 3;

export type BackupRoutingItem = {
  capability: Capability;
  provider: Provider;
  protocol?: Protocol;
  endpoint: string;
  model: string;
  dimensions?: number;
  noAuth?: boolean;
};

export type BackupPortraitItem = {
  folderPath: string;
  sourceHash: string;
  neighborHash?: string;
  portrait: Portrait;
  updatedAt: number;
};

export type MarkPerchBackup = {
  kind: "markperch-backup";
  version: typeof BACKUP_VERSION;
  exportedAt: number;
  theme: ThemeMode;
  language: Language;
  entry: {
    hiddenOrigins: string[];
    pinnedFolderPaths: string[];
    autoCloseAfterSave?: boolean;
  };
  recommendation: {
    strategy: RecommendationStrategy;
    excludedOrigins: string[];
    ignoredFolderPaths: string[];
    unresolvedIgnoredCount: number;
    portraitFreshness?: PortraitFreshness;
    semanticSkipFolderLimit?: number;
    semanticTimeoutMs?: number;
  };
  routing: BackupRoutingItem[];
  portraits: BackupPortraitItem[];
};

const FORBIDDEN_SECRET_KEYS = new Set([
  "secret",
  "apiKey",
  "apikey",
  "api_key",
  "cipher",
  "ciphertext",
  "iv",
  "key",
  "token",
  "password",
  "authorization",
  "credential",
  "credentials",
  "profileId",
]);

/** Defensive runtime check guaranteeing no API key or cipher material ever leaks into exported JSON. */
export function assertBackupContainsNoSecrets(value: unknown): void {
  const stack: unknown[] = [value];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    for (const [k, v] of Object.entries(current as Record<string, unknown>)) {
      if (FORBIDDEN_SECRET_KEYS.has(k))
        throw new Error(`Backup payload must not contain field: ${k}`);
      if (v && typeof v === "object") stack.push(v);
    }
  }
}

function isValidSkipLimit(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_SEMANTIC_SKIP_FOLDER_LIMIT &&
    value <= MAX_SEMANTIC_SKIP_FOLDER_LIMIT
  );
}

function isValidTimeoutMs(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_SEMANTIC_TIMEOUT_MS &&
    value <= MAX_SEMANTIC_TIMEOUT_MS
  );
}

export function buildBackupPayload(input: {
  theme: ThemeMode;
  language: Language;
  entry: Pick<
    LocalSettings,
    "hiddenOrigins" | "pinnedFolderIds" | "autoCloseAfterSave"
  >;
  recommendation: Pick<
    RecommendationSettings,
    | "strategy"
    | "excludedOrigins"
    | "ignoredFolderIds"
    | "portraitFreshness"
    | "semanticSkipFolderLimit"
    | "semanticTimeoutMs"
  >;
  configs: readonly PublicConfig[];
  folders: readonly Folder[];
  portraits: readonly PortraitRecord[];
}): MarkPerchBackup {
  const folderById = new Map(input.folders.map((f) => [f.id, f.path]));
  const pinnedIds = [...new Set(input.entry.pinnedFolderIds ?? [])].slice(0, 8);
  const pinnedPaths = pinnedIds
    .map((id) => folderById.get(id) ?? "")
    .filter(Boolean);
  const ignoredIds = [...new Set(input.recommendation.ignoredFolderIds)];
  const ignoredPaths = [
    ...new Set(
      ignoredIds.map((id) => folderById.get(id) ?? "").filter(Boolean),
    ),
  ];
  const unresolvedIgnoredCount = ignoredIds.length - ignoredPaths.length;
  const routing: BackupRoutingItem[] = input.configs
    .filter(
      (c) =>
        (c.revision > 0 || c.hasCredential) &&
        c.endpoint.trim().length > 0 &&
        c.model.trim().length > 0,
    )
    .map((c) => ({
      capability: c.capability,
      provider: c.provider,
      ...(c.protocol ? { protocol: c.protocol } : {}),
      endpoint: c.endpoint,
      model: c.model,
      ...(typeof c.dimensions === "number" ? { dimensions: c.dimensions } : {}),
      ...(c.noAuth ? { noAuth: true } : {}),
    }));
  const ignoredSet = ignoredFolderSet([...input.folders], ignoredIds);
  const portraits: BackupPortraitItem[] = input.portraits
    .filter(
      (r) =>
        r.status === "ready" &&
        r.portrait &&
        !ignoredSet.has(r.folderId) &&
        folderById.has(r.folderId),
    )
    .map((r) => ({
      folderPath: folderById.get(r.folderId)!,
      sourceHash: r.sourceHash,
      ...(r.neighborHash ? { neighborHash: r.neighborHash } : {}),
      portrait: {
        purpose: r.portrait!.purpose,
        includes: [...r.portrait!.includes],
        excludes: [...r.portrait!.excludes],
        distinctions: [...r.portrait!.distinctions],
        needsMore: r.portrait!.needsMore,
      },
      updatedAt: r.updatedAt,
    }));
  const payload: MarkPerchBackup = {
    kind: "markperch-backup",
    version: BACKUP_VERSION,
    exportedAt: Date.now(),
    theme: normalizeTheme(input.theme),
    language: normalizeLanguage(input.language),
    entry: {
      hiddenOrigins: [...new Set(input.entry.hiddenOrigins)],
      pinnedFolderPaths: pinnedPaths,
      autoCloseAfterSave: input.entry.autoCloseAfterSave ?? true,
    },
    recommendation: {
      strategy:
        input.recommendation.strategy === "thorough" ? "thorough" : "fast",
      excludedOrigins: [...new Set(input.recommendation.excludedOrigins)],
      ignoredFolderPaths: ignoredPaths,
      unresolvedIgnoredCount,
      portraitFreshness:
        input.recommendation.portraitFreshness === "strict"
          ? "strict"
          : DEFAULT_PORTRAIT_FRESHNESS,
      semanticSkipFolderLimit: isValidSkipLimit(
        input.recommendation.semanticSkipFolderLimit,
      )
        ? input.recommendation.semanticSkipFolderLimit
        : DEFAULT_SEMANTIC_SKIP_FOLDER_LIMIT,
      semanticTimeoutMs: isValidTimeoutMs(
        input.recommendation.semanticTimeoutMs,
      )
        ? input.recommendation.semanticTimeoutMs
        : DEFAULT_SEMANTIC_TIMEOUT_MS,
    },
    routing,
    portraits,
  };
  assertBackupContainsNoSecrets(payload);
  return payload;
}

function isStringArray(value: unknown, max: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= max &&
    value.every((v) => typeof v === "string" && v.length <= 2048)
  );
}

function validPortrait(value: unknown): value is Portrait {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.purpose === "string" &&
    p.purpose.trim().length > 0 &&
    p.purpose.length <= 500 &&
    typeof p.needsMore === "boolean" &&
    isStringArray(p.includes, 10) &&
    isStringArray(p.excludes, 10) &&
    isStringArray(p.distinctions, 10)
  );
}

export function parseBackupPayload(rawText: string): MarkPerchBackup {
  if (rawText.length > MAX_BACKUP_CHARS) throw new Error("备份文件过大");
  let data: unknown;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error("备份文件不是有效的 JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("备份文件格式无效");
  const record = data as Record<string, unknown>;
  if (record.kind !== "markperch-backup" || record.version !== BACKUP_VERSION)
    throw new Error("不支持的备份文件版本");
  assertBackupContainsNoSecrets(record);

  const entry =
    record.entry && typeof record.entry === "object"
      ? (record.entry as Record<string, unknown>)
      : {};
  const rec =
    record.recommendation && typeof record.recommendation === "object"
      ? (record.recommendation as Record<string, unknown>)
      : {};
  const unresolvedIgnoredCount = rec.unresolvedIgnoredCount;
  const strategy = rec.strategy;
  if (
    !isStringArray(entry.hiddenOrigins, 500) ||
    !isStringArray(entry.pinnedFolderPaths, 8) ||
    (entry.autoCloseAfterSave !== undefined &&
      typeof entry.autoCloseAfterSave !== "boolean") ||
    !isStringArray(rec.ignoredFolderPaths, 5000) ||
    rec.ignoredFolderPaths.some((path) => !path) ||
    new Set(rec.ignoredFolderPaths).size !== rec.ignoredFolderPaths.length ||
    (strategy !== "fast" && strategy !== "thorough") ||
    (rec.portraitFreshness !== undefined &&
      rec.portraitFreshness !== "soft" &&
      rec.portraitFreshness !== "strict") ||
    (rec.semanticSkipFolderLimit !== undefined &&
      !isValidSkipLimit(rec.semanticSkipFolderLimit)) ||
    (rec.semanticTimeoutMs !== undefined &&
      !isValidTimeoutMs(rec.semanticTimeoutMs)) ||
    typeof record.exportedAt !== "number" ||
    !Number.isFinite(record.exportedAt) ||
    typeof unresolvedIgnoredCount !== "number" ||
    !Number.isSafeInteger(unresolvedIgnoredCount) ||
    unresolvedIgnoredCount < 0 ||
    unresolvedIgnoredCount + rec.ignoredFolderPaths.length > 5000
  )
    throw Error("备份文件格式无效");
  if (!isStringArray(rec.excludedOrigins, 500))
    throw Error("备份中的 AI 排除网站格式无效。");
  const hiddenOrigins = [
    ...new Set(entry.hiddenOrigins.map(normalizeSiteOrigin)),
  ];
  const excludedOrigins = [
    ...new Set(rec.excludedOrigins.map(normalizeSiteOrigin)),
  ];
  const autoCloseAfterSave =
    entry.autoCloseAfterSave === undefined ? true : entry.autoCloseAfterSave;
  const portraitFreshness: PortraitFreshness =
    rec.portraitFreshness === "strict" ? "strict" : DEFAULT_PORTRAIT_FRESHNESS;
  const semanticSkipFolderLimit =
    rec.semanticSkipFolderLimit === undefined
      ? DEFAULT_SEMANTIC_SKIP_FOLDER_LIMIT
      : rec.semanticSkipFolderLimit;
  const semanticTimeoutMs =
    rec.semanticTimeoutMs === undefined
      ? DEFAULT_SEMANTIC_TIMEOUT_MS
      : rec.semanticTimeoutMs;

  const routing: BackupRoutingItem[] = [];
  if (Array.isArray(record.routing)) {
    for (const item of record.routing.slice(0, 10)) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      if (
        !capabilities.includes(r.capability as Capability) ||
        !providerIds.includes(r.provider as Provider) ||
        typeof r.endpoint !== "string" ||
        typeof r.model !== "string" ||
        r.model.length > 256
      )
        continue;
      let normalizedEndpoint = "";
      if (r.endpoint) {
        try {
          normalizedEndpoint = endpoint(r.endpoint);
        } catch {
          continue;
        }
      }
      routing.push({
        capability: r.capability as Capability,
        provider: r.provider as Provider,
        ...(protocols.includes(r.protocol as Protocol)
          ? { protocol: r.protocol as Protocol }
          : {}),
        endpoint: normalizedEndpoint,
        model: r.model,
        ...(typeof r.dimensions === "number" &&
        Number.isInteger(r.dimensions) &&
        r.dimensions >= 64 &&
        r.dimensions <= 8192
          ? { dimensions: r.dimensions }
          : {}),
        ...(r.noAuth === true ? { noAuth: true } : {}),
      });
    }
  }

  const portraits: BackupPortraitItem[] = [];
  if (Array.isArray(record.portraits)) {
    for (const item of record.portraits.slice(0, 5000)) {
      if (!item || typeof item !== "object") continue;
      const p = item as Record<string, unknown>;
      if (
        typeof p.folderPath !== "string" ||
        p.folderPath.length === 0 ||
        p.folderPath.length > 2048 ||
        typeof p.sourceHash !== "string" ||
        p.sourceHash.length > 256 ||
        typeof p.updatedAt !== "number" ||
        !Number.isFinite(p.updatedAt) ||
        !validPortrait(p.portrait)
      )
        continue;
      portraits.push({
        folderPath: p.folderPath,
        sourceHash: p.sourceHash,
        ...(typeof p.neighborHash === "string" &&
        p.neighborHash.length > 0 &&
        p.neighborHash.length <= 256
          ? { neighborHash: p.neighborHash }
          : {}),
        portrait: {
          purpose: p.portrait.purpose.slice(0, 240),
          includes: p.portrait.includes.slice(0, 4).map((x) => x.slice(0, 100)),
          excludes: p.portrait.excludes.slice(0, 3).map((x) => x.slice(0, 100)),
          distinctions: p.portrait.distinctions
            .slice(0, 3)
            .map((x) => x.slice(0, 100)),
          needsMore: p.portrait.needsMore,
        },
        updatedAt: p.updatedAt,
      });
    }
  }

  return {
    kind: "markperch-backup",
    version: BACKUP_VERSION,
    exportedAt: record.exportedAt,
    theme: normalizeTheme(record.theme),
    language: normalizeLanguage(record.language),
    entry: {
      hiddenOrigins,
      pinnedFolderPaths: entry.pinnedFolderPaths,
      autoCloseAfterSave,
    },
    recommendation: {
      strategy,
      excludedOrigins,
      ignoredFolderPaths: rec.ignoredFolderPaths,
      unresolvedIgnoredCount,
      portraitFreshness,
      semanticSkipFolderLimit,
      semanticTimeoutMs,
    },
    routing,
    portraits,
  };
}

/**
 * Cross-profile safe folder resolution: Chrome bookmark IDs are only meaningful
 * inside the originating profile, so imported references must match a unique path.
 */
export function resolveUniqueFoldersByPath(
  folders: readonly Folder[],
  paths: readonly string[],
  options: { writableOnly?: boolean } = {},
): { matchedIds: string[]; unresolvedPaths: string[] } {
  const byPath = new Map<string, Folder[]>();
  for (const folder of folders) {
    if (options.writableOnly && !folder.canAddChildren) continue;
    const list = byPath.get(folder.path) ?? [];
    list.push(folder);
    byPath.set(folder.path, list);
  }
  const matchedIds: string[] = [];
  const unresolvedPaths: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const hits = byPath.get(path) ?? [];
    if (hits.length === 1) matchedIds.push(hits[0]!.id);
    else unresolvedPaths.push(path);
  }
  return { matchedIds, unresolvedPaths };
}

export function resolveUniquePortraitTargets(
  folders: readonly Folder[],
  portraits: readonly BackupPortraitItem[],
): {
  matched: { item: BackupPortraitItem; folder: Folder }[];
  unresolvedPaths: string[];
} {
  const byPath = new Map<string, Folder[]>();
  for (const folder of folders) {
    if (!folder.canAddChildren) continue;
    const list = byPath.get(folder.path) ?? [];
    list.push(folder);
    byPath.set(folder.path, list);
  }
  const matched: { item: BackupPortraitItem; folder: Folder }[] = [];
  const unresolvedPaths: string[] = [];
  const usedFolderIds = new Set<string>();
  for (const item of portraits) {
    const path = item.folderPath;
    const hits = byPath.get(path) ?? [];
    if (hits.length === 1 && !usedFolderIds.has(hits[0]!.id)) {
      usedFolderIds.add(hits[0]!.id);
      matched.push({ item, folder: hits[0]! });
    } else {
      unresolvedPaths.push(path);
    }
  }
  return { matched, unresolvedPaths };
}
