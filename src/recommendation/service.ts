import {
  loadConfirmedSamples,
  matchConfirmedSamples,
  applyConfirmedPreferences,
} from "./confirmed-preferences";
import {
  portraitModelRevision,
  resolveCurrentPortraits,
  resolvePortraitModelConfig,
} from "../portraits/store";
import type { Portrait } from "../portraits/model";
import {
  currentReferenceLibrary,
  rankReferenceFoldersForPage,
  referenceEvidenceForPage,
  referenceExamplesForPage,
} from "./reference-source";
import { lexicalRecall } from "../search/lexical-recall";
import { learningFolders } from "../bookmarks/learning-scope";
import { recordUsage, type Database } from "../storage/database";
import type { Vault } from "../credentials/vault";
import type { Providers } from "../providers/client";
import type { Indexer } from "../indexing/scheduler";
import type { Bookmark, Folder, Hit, PageKey } from "../contracts/domain";
import { ServiceError, modelRevision } from "../providers/config";
import { profileText } from "../search/title-search";
import { recommend } from "./orchestrator";
import {
  DEFAULT_PORTRAIT_FRESHNESS,
  excluded,
  type PageEvidence,
  type RecommendationPreview,
  type RecommendationResult,
  type RecommendationSettings,
  type RecommendationStage,
} from "./types";
export type RecommendationEvent =
  | { type: "stage"; stage: RecommendationStage }
  | { type: "preview"; preview: RecommendationPreview }
  | { type: "result"; result: RecommendationResult };
export type RecommendationCache = {
  read: (key: string) => Promise<RecommendationResult | null>;
  write: (key: string, result: RecommendationResult) => Promise<void>;
};
export type RecommendationPort = {
  settings: () => Promise<RecommendationSettings>;
  folders: () => Promise<Folder[]>;
  lexical: (query: string) => Promise<Hit[]>;
  extract: (page: PageKey) => Promise<PageEvidence>;
  verify: (page: PageKey) => Promise<boolean>;
  // Durable, bounded markers survive worker eviction without persisting page content.
  claim: (key: string, retry: boolean) => Promise<boolean>;
  // Optional bounded session cache for completed results (IDs/status only, never page text).
  cache?: RecommendationCache;
  language?: () => Promise<"zh-CN" | "en">;
};
type Task = {
  id: string;
  key: string;
  page: PageKey;
  owners: Set<string>;
  controller: AbortController;
  created: number;
  stage?: RecommendationStage;
  preview?: RecommendationPreview;
  listeners: Set<(event: RecommendationEvent) => void>;
  result?: RecommendationResult;
};
type PreparedContext = {
  key: string;
  profiles: Map<string, string>;
  folderPurposes: Map<string, string>;
  folderPortraits: Map<string, Portrait>;
  folderCounts: Map<string, number>;
  confirmedSamples: Awaited<ReturnType<typeof loadConfirmedSamples>>;
  domainFolders: Map<string, string[]>;
  referencesPromise: ReturnType<typeof currentReferenceLibrary>;
};
const MULTI_TOPIC_MEGA_SITES = new Set([
  "github.com",
  "zhihu.com",
  "youtube.com",
  "bilibili.com",
  "medium.com",
  "x.com",
  "twitter.com",
  "reddit.com",
  "juejin.cn",
  "csdn.net",
  "substack.com",
  "notion.so",
  "notion.site",
  "mp.weixin.qq.com",
  "weibo.com",
  "jianshu.com",
  "cnblogs.com",
  "stackoverflow.com",
  "wikipedia.org",
  "arxiv.org",
  "huggingface.co",
  "v2ex.com",
  "news.ycombinator.com",
]);

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isMultiTopicMegaSite(host: string): boolean {
  if (!host) return true;
  for (const domain of MULTI_TOPIC_MEGA_SITES) {
    if (host === domain || host.endsWith(`.${domain}`)) return true;
  }
  return false;
}
const incomplete = (
  reason?: RecommendationResult["reason"],
): RecommendationResult => ({
  status: "incomplete",
  best: null,
  alternatives: [],
  local: [],
  folders: [],
  timings: {},
  reason,
});
async function hash(value: string) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  ]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
export class RecommendationService {
  private tasks = new Map<string, Task>();
  // Serialize preparation only, never model calls. Rapid clicks share one task.
  private preparing: Promise<unknown> = Promise.resolve();
  private pendingStarts = new Set<{ owner: string; cancelled: boolean }>();
  private preparedCache?: {
    key: string;
    promise: Promise<PreparedContext>;
  };
  private generation = 0;
  private policyChanging = false;
  constructor(
    private db: Database,
    private vault: Vault,
    private providers: Providers,
    private indexer: Indexer,
    private port: RecommendationPort,
  ) {}
  async changePolicy<T>(write: () => Promise<T>): Promise<T> {
    this.policyChanging = true;
    this.invalidate();
    try {
      return await write();
    } finally {
      this.invalidate();
      this.policyChanging = false;
    }
  }
  private async stamp(captured?: RecommendationSettings) {
    const [metas, settings, configs] = await Promise.all([
      this.db.meta.bulkGet([
        "treeRevision",
        "preferenceRevision",
        "portraitRevision",
      ]),
      captured ?? this.port.settings(),
      this.vault.list(),
    ]);
    return JSON.stringify([
      metas[0]?.value ?? 0,
      metas[1]?.value ?? 0,
      metas[2]?.value ?? 0,
      settings,
      // Connection receipts describe a past test, not model inputs or credentials.
      configs.map(({ lastTest: _lastTest, ...config }) => config),
    ]);
  }
  private finishTask(task: Task, result: RecommendationResult) {
    if (task.result) return;
    task.result = result;
    for (const listener of task.listeners) listener({ type: "result", result });
    task.listeners.clear();
  }
  private reportStage(task: Task, stage: RecommendationStage) {
    if (task.result || task.stage === stage) return;
    task.stage = stage;
    for (const listener of task.listeners) listener({ type: "stage", stage });
  }
  private reportPreview(task: Task, preview: RecommendationPreview) {
    if (task.result) return;
    task.preview = preview;
    for (const listener of task.listeners)
      listener({ type: "preview", preview });
  }
  async start(owner: string, page: PageKey, deep: boolean, retry: boolean) {
    const pending = { owner, cancelled: false };
    this.pendingStarts.add(pending);
    const generation = this.generation;
    const next = this.preparing
      .catch(() => {})
      .then(() => this.prepare(owner, page, deep, retry, pending, generation))
      .finally(() => this.pendingStarts.delete(pending));
    this.preparing = next;
    return next;
  }
  private async prepare(
    owner: string,
    page: PageKey,
    deep: boolean,
    retry: boolean,
    pending: { cancelled: boolean },
    generation: number,
  ): Promise<{ requestId?: string; result?: RecommendationResult }> {
    const began = performance.now();
    const currentGeneration = () =>
      !this.policyChanging && generation === this.generation;
    if (pending.cancelled)
      return { result: { ...incomplete(), errorCode: "cancelled" } };
    if (!currentGeneration()) return { result: incomplete("stale") };
    const settings = await this.port.settings();
    const policy = JSON.stringify(settings);
    const checkPolicy = async () => {
      const current = await this.port.settings();
      return currentGeneration() && JSON.stringify(current) === policy;
    };
    if (!settings.enabled) return { result: incomplete("disabled") };
    if (excluded(page.url, settings.excludedOrigins))
      return { result: incomplete("excluded") };
    if (!(await this.port.verify(page))) return { result: incomplete("stale") };
    for (const [id, task] of this.tasks) {
      if (Date.now() - task.created > 5 * 60_000) {
        task.controller.abort();
        this.tasks.delete(id);
      }
    }
    if (this.tasks.size >= 24) {
      const done = [...this.tasks.values()].find((t) => t.result);
      if (done) this.tasks.delete(done.id);
      else throw new ServiceError("rate-limit");
    }
    const folders = learningFolders(
      await this.port.folders(),
      settings.ignoredFolderIds,
    );
    const stamp = await this.stamp(settings);
    if (!(await checkPolicy())) return { result: incomplete("stale") };
    const extractBegan = performance.now();
    const evidence = await this.port.extract(page);
    const extraction = performance.now() - extractBegan;
    if (
      stamp !== (await this.stamp()) ||
      !(await this.port.verify(page)) ||
      !currentGeneration()
    )
      return { result: incomplete("stale") };
    const key = await hash(JSON.stringify([page, stamp, deep, evidence]));
    const existing = [...this.tasks.values()].find(
      (t) =>
        t.key === key && !t.controller.signal.aborted && (!t.result || !retry),
    );
    if (pending.cancelled)
      return { result: { ...incomplete(), errorCode: "cancelled" } };
    if (existing) {
      existing.owners.add(owner);
      return { requestId: existing.id };
    }
    if (!retry && this.port.cache) {
      const cached = await this.port.cache.read(key).catch(() => null);
      if (cached && (await checkPolicy())) return { result: cached };
    }
    if (!(await checkPolicy())) return { result: incomplete("stale") };
    if (pending.cancelled)
      return { result: { ...incomplete(), errorCode: "cancelled" } };
    if (!(await this.port.claim(key, retry)))
      return { result: incomplete("interrupted") };
    if (pending.cancelled)
      return { result: { ...incomplete(), errorCode: "cancelled" } };
    if (!currentGeneration()) return { result: incomplete("stale") };
    const task: Task = {
      id: crypto.randomUUID(),
      key,
      page,
      owners: new Set([owner]),
      controller: new AbortController(),
      created: Date.now(),
      stage: "extracting",
      listeners: new Set(),
    };
    this.tasks.set(task.id, task);
    const deadline = setTimeout(() => {
      task.controller.abort();
      this.finishTask(task, { ...incomplete(), errorCode: "timeout" });
    }, 120_000);
    const check = async () => {
      if (task.controller.signal.aborted) throw new ServiceError("cancelled");
      if (stamp !== (await this.stamp()) || !(await this.port.verify(page)))
        throw new ServiceError("conflict");
    };
    const beforeDispatch = async () => {
      if (!(await checkPolicy())) throw new ServiceError("conflict");
    };
    // Keep rejection handlers attached even if the panel disappears during preparation.
    void this.run(
      task,
      folders,
      evidence,
      deep,
      settings,
      check,
      beforeDispatch,
    )
      .then(async (result) => {
        try {
          await check();
          result.timings.extraction = extraction;
          result.timings.total = performance.now() - began;
          if (
            this.port.cache &&
            (result.status === "complete" ||
              result.status === "basic" ||
              result.status === "no-match")
          )
            void this.port.cache.write(task.key, result).catch(() => {});
          this.finishTask(task, result);
        } catch {
          this.finishTask(task, incomplete("stale"));
        }
      })
      .catch(() => {
        this.finishTask(task, { ...incomplete(), errorCode: "storage" });
      })
      .finally(() => clearTimeout(deadline));
    return { requestId: task.id };
  }
  /**
   * Strictly local, zero-network prewarm triggered when opening the panel:
   * warms folder index, bookmark profiles, portraits, confirmed preferences, and TF-IDF reference library
   * while the popup window renders, without sending any external request or billing the user.
   */
  async prewarm(): Promise<void> {
    if (this.policyChanging) return;
    const settings = await this.port.settings();
    if (!settings.enabled) return;
    const folders = learningFolders(
      await this.port.folders(),
      settings.ignoredFolderIds,
    );
    const [jev, text, jobs, metas] = await Promise.all([
      this.vault.config("jev"),
      this.vault.config("text"),
      this.indexer.indexProgress(),
      this.db.meta.bulkGet([
        "treeRevision",
        "preferenceRevision",
        "portraitRevision",
      ]),
    ]);
    const prepared = await this.ensurePrepared(
      folders,
      settings,
      jev,
      text,
      jobs,
      metas,
    );
    await prepared.referencesPromise;
  }

  private ensurePrepared(
    folders: Folder[],
    settings: RecommendationSettings,
    jev: Awaited<ReturnType<Vault["config"]>>,
    text: Awaited<ReturnType<Vault["config"]>>,
    jobs: Awaited<ReturnType<Indexer["indexProgress"]>>,
    metas: Awaited<ReturnType<Database["meta"]["bulkGet"]>>,
  ): Promise<PreparedContext> {
    const allowed = new Set(folders.map((f) => f.id));
    const exclusionKey = JSON.stringify([...settings.excludedOrigins].sort());
    const ignoredKey = JSON.stringify(
      [...(settings.ignoredFolderIds ?? [])].sort(),
    );
    // Reuse prebuilt profiles when they match the current exclusion boundary.
    const local = jobs.find(
      (j) => j.id === "local" && j.status === "ready" && !j.stale,
    );
    const canReuseProfiles =
      !!local &&
      (!settings.excludedOrigins.length || local.excludedKey === exclusionKey);
    const portraitFreshness =
      settings.portraitFreshness ?? DEFAULT_PORTRAIT_FRESHNESS;
    const portraitModel = resolvePortraitModelConfig(text, jev);
    const preparedKey = JSON.stringify([
      metas[0]?.value ?? 0,
      metas[1]?.value ?? 0,
      metas[2]?.value ?? 0,
      canReuseProfiles ? local.generation : -1,
      portraitModelRevision(portraitModel),
      portraitFreshness,
      exclusionKey,
      ignoredKey,
      folders.map((f) => f.id),
    ]);
    if (this.preparedCache?.key === preparedKey) {
      return this.preparedCache.promise;
    }
    const buildPromise = (async (): Promise<PreparedContext> => {
      const profiles = new Map<string, string>();
      const domainFolders = new Map<string, string[]>();
      const folderCounts = new Map<string, number>();
      let loadedBookmarks: Bookmark[] = [];
      // Read IndexedDB bookmarks once and share across profiles, domain index, and reference library.
      const bookmarksPromise = this.db.bookmarks.toArray();
      const loadBookmarksAndProfiles = async () => {
        const [allBookmarks, prebuiltProfiles] = await Promise.all([
          bookmarksPromise,
          canReuseProfiles
            ? this.db.profiles
                .where("generation")
                .equals(local.generation)
                .toArray()
            : Promise.resolve(null),
        ]);
        loadedBookmarks = allBookmarks;
        const domainCounts = new Map<string, Map<string, number>>();
        const byFolder = new Map<string, typeof allBookmarks>();
        for (const b of allBookmarks) {
          if (
            !allowed.has(b.parentId) ||
            excluded(b.url, settings.excludedOrigins)
          )
            continue;
          folderCounts.set(b.parentId, (folderCounts.get(b.parentId) ?? 0) + 1);
          const host = hostOf(b.url);
          if (host && !isMultiTopicMegaSite(host)) {
            let counts = domainCounts.get(host);
            if (!counts) {
              counts = new Map();
              domainCounts.set(host, counts);
            }
            counts.set(b.parentId, (counts.get(b.parentId) ?? 0) + 1);
          }
          if (!prebuiltProfiles) {
            const list = byFolder.get(b.parentId) ?? [];
            if (list.length < 200) list.push(b);
            byFolder.set(b.parentId, list);
          }
        }
        for (const [host, counts] of domainCounts) {
          domainFolders.set(
            host,
            [...counts.entries()]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 3)
              .map(([id]) => id),
          );
        }
        if (prebuiltProfiles) {
          for (const p of prebuiltProfiles)
            if (allowed.has(p.folderId)) profiles.set(p.folderId, p.text);
        } else {
          for (const f of folders.filter((item) => item.canAddChildren))
            profiles.set(f.id, profileText(f, byFolder.get(f.id) ?? []));
        }
      };
      // Prepare reference library in parallel using the shared bookmarks snapshot.
      const referencesPromise = currentReferenceLibrary(
        this.db,
        folders,
        settings.excludedOrigins,
        settings.ignoredFolderIds,
        bookmarksPromise,
      );
      // Prevent unhandled rejection if caller aborts before awaiting referencesPromise.
      void referencesPromise.catch(() => {});
      const [, resolvedPortraits, confirmedSamples] = await Promise.all([
        loadBookmarksAndProfiles(),
        resolveCurrentPortraits(
          this.db,
          portraitModel,
          settings.excludedOrigins,
          settings.ignoredFolderIds,
          portraitFreshness,
        ),
        loadConfirmedSamples(this.db, folders, settings.excludedOrigins),
      ]);
      const {
        value: portraits,
        purposes: folderPurposes,
        details: folderPortraits,
      } = resolvedPortraits;
      for (const [id, textProfile] of portraits) profiles.set(id, textProfile);
      const staleProfileFolders = folders.filter(
        (f) =>
          f.canAddChildren &&
          !portraits.has(f.id) &&
          profiles.get(f.id)?.startsWith("用途："),
      );
      if (staleProfileFolders.length) {
        const staleIds = new Set(staleProfileFolders.map((f) => f.id));
        const byStaleFolder = new Map<string, Bookmark[]>();
        for (const b of loadedBookmarks) {
          if (
            !staleIds.has(b.parentId) ||
            excluded(b.url, settings.excludedOrigins)
          )
            continue;
          const list = byStaleFolder.get(b.parentId) ?? [];
          if (list.length < 200) list.push(b);
          byStaleFolder.set(b.parentId, list);
        }
        for (const f of staleProfileFolders)
          profiles.set(f.id, profileText(f, byStaleFolder.get(f.id) ?? []));
      }
      return {
        key: preparedKey,
        profiles,
        folderPurposes,
        folderPortraits,
        folderCounts,
        confirmedSamples,
        domainFolders,
        referencesPromise,
      };
    })();
    const entry = { key: preparedKey, promise: buildPromise };
    this.preparedCache = entry;
    void buildPromise.catch(() => {
      if (this.preparedCache === entry) this.preparedCache = undefined;
    });
    return buildPromise;
  }

  private async run(
    task: Task,
    folders: Folder[],
    evidence: PageEvidence,
    deep: boolean,
    settings: RecommendationSettings,
    check: () => Promise<void>,
    beforeDispatch: () => Promise<void>,
  ) {
    const prepareBegan = performance.now();
    const [jev, text, embedding, jobs, metas] = await Promise.all([
      this.vault.config("jev"),
      this.vault.config("text"),
      this.vault.config("embedding"),
      this.indexer.indexProgress(),
      this.db.meta.bulkGet([
        "treeRevision",
        "preferenceRevision",
        "portraitRevision",
      ]),
    ]);
    const prepared = await this.ensurePrepared(
      folders,
      settings,
      jev,
      text,
      jobs,
      metas,
    );
    const prepareMs = performance.now() - prepareBegan;
    const {
      profiles,
      folderPurposes,
      folderPortraits,
      folderCounts,
      confirmedSamples,
      domainFolders,
      referencesPromise,
    } = prepared;
    // Confirmation matching stays local and never adds model requests or prompt text.
    const preferenceEvidence = matchConfirmedSamples(
      confirmedSamples,
      evidence,
    );
    const matchedPreferenceIds = preferenceEvidence.matches
      .slice()
      .sort((a, b) => b.samples.length - a.samples.length)
      .map((m) => m.folderId);
    const pageHost = hostOf(evidence.url);
    const weakDomainIds =
      pageHost && !isMultiTopicMegaSite(pageHost)
        ? (domainFolders.get(pageHost) ?? [])
        : [];
    const quickLocalIds = [...matchedPreferenceIds, ...weakDomainIds];
    await check();
    const usage: NonNullable<RecommendationResult["usage"]> = {
      input: 0,
      output: 0,
      measured: 0,
      requests: 0,
    };
    const measured = this.providers.withDispatchCheck(beforeDispatch).measure(
      (cfg) => {
        usage.requests++;
        void recordUsage(this.db, {
          capability: cfg.capability,
          provider: cfg.provider,
          model: cfg.model,
          requests: 1,
          inputTokens: 0,
          outputTokens: 0,
        }).catch(() => {});
      },
      (input, output, cfg, cachedInput = 0) => {
        usage.input += input;
        usage.output += output;
        if (cachedInput > 0)
          usage.cachedInput = (usage.cachedInput ?? 0) + cachedInput;
        usage.measured++;
        void recordUsage(this.db, {
          capability: cfg.capability,
          provider: cfg.provider,
          model: cfg.model,
          requests: 0,
          inputTokens: input,
          outputTokens: output,
          ...(cachedInput > 0 ? { cachedInputTokens: cachedInput } : {}),
        }).catch(() => {});
      },
    );
    const language: "zh-CN" | "en" =
      (await this.port.language?.().catch(() => "zh-CN" as const)) ?? "zh-CN";
    return recommend(
      folders,
      evidence,
      deep,
      {
        policy: "bookmark",
        strategy: settings.strategy ?? "fast",
        semanticSkipFolderLimit: settings.semanticSkipFolderLimit,
        semanticTimeoutMs: settings.semanticTimeoutMs,
        language,
        providers: measured,
        jev,
        text,
        embedding: settings.semanticEnabled ? embedding : undefined,
        profiles,
        folderPurposes,
        folderPortraits,
        folderCounts,
        referenceExamples: async (ids, page, packed) =>
          referenceExamplesForPage(
            await referencesPromise,
            ids,
            page,
            undefined,
            packed,
          ),
        referenceEvidence: async (ids, page, packed) =>
          referenceEvidenceForPage(
            await referencesPromise,
            ids,
            page,
            profiles,
            undefined,
            folderPurposes,
            packed,
          ),
        referenceRank: async (page, limit, packed) =>
          rankReferenceFoldersForPage(
            await referencesPromise,
            page,
            limit,
            undefined,
            packed,
          ),
        preferences: matchedPreferenceIds,
        weakDomainIds,
        quickLocalIds,
        onStage: (stage) => this.reportStage(task, stage),
        onPreview: (preview) => this.reportPreview(task, preview),
        lexical: (q) =>
          lexicalRecall(
            q,
            (query) => this.port.lexical(query),
            (query) => this.indexer.searchTitles(query),
            (queries, limit) =>
              this.indexer.searchTitlesBatch(queries, limit, folders),
            folders.length > 150 ? 30 : 20,
          ),
        semanticReady:
          !!settings.semanticEnabled &&
          jobs.some(
            (j) =>
              j.id === "semantic" &&
              !j.stale &&
              !j.incompleteVectors &&
              j.status === "ready" &&
              !!embedding &&
              j.configRevision === modelRevision(embedding),
          ),
        semantic: async (v, revision) =>
          (await this.indexer.searchVectors(v, revision)).map(
            (h) => h.folderId,
          ),
        check,
      },
      task.controller.signal,
    ).then((result): RecommendationResult => ({
      ...applyConfirmedPreferences(result, preferenceEvidence),
      timings: {
        ...result.timings,
        prepare: prepareMs,
      },
      usage,
    }));
  }
  subscribe(
    owner: string,
    id: string,
    listener: (event: RecommendationEvent) => void,
  ): () => void {
    const task = this.tasks.get(id);
    if (!task || !task.owners.has(owner)) {
      listener({ type: "result", result: incomplete("interrupted") });
      return () => {};
    }
    if (task.result) {
      listener({ type: "result", result: task.result });
      return () => {};
    }
    if (task.stage) listener({ type: "stage", stage: task.stage });
    if (task.preview) listener({ type: "preview", preview: task.preview });
    task.listeners.add(listener);
    return () => {
      task.listeners.delete(listener);
    };
  }
  poll(owner: string, id: string) {
    const task = this.tasks.get(id);
    if (!task || !task.owners.has(owner))
      return { result: incomplete("interrupted") };
    return {
      result: task.result ?? null,
      stage: task.stage,
      preview: task.preview,
    };
  }
  cancel(owner: string, id?: string) {
    if (!id)
      for (const pending of this.pendingStarts)
        if (pending.owner === owner) pending.cancelled = true;
    for (const task of this.tasks.values()) {
      if (id && task.id !== id) continue;
      task.owners.delete(owner);
      if (!task.owners.size && !task.result) {
        task.controller.abort();
        this.finishTask(task, { ...incomplete(), errorCode: "cancelled" });
      }
    }
  }
  invalidate(tabId?: number) {
    if (tabId === undefined) {
      this.generation++;
      this.preparedCache = undefined;
    }
    for (const task of this.tasks.values())
      if (tabId === undefined || task.page.tabId === tabId) {
        task.controller.abort();
        this.finishTask(task, incomplete("stale"));
      }
  }
}
