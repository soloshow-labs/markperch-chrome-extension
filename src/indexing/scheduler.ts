import {
  currentPortraits,
  resolvePortraitModelConfig,
} from "../portraits/store";
import { ignoredFolderSet, learningFolders } from "../bookmarks/learning-scope";
import {
  normalizeVector,
  reusableVector,
  vectorSourceHash,
} from "./vector-reuse";
import {
  DEFAULT_PORTRAIT_FRESHNESS,
  excluded,
  type PortraitFreshness,
} from "../recommendation/types";
import type { Folder, Hit } from "../contracts/domain";
import { recordUsage, type Database } from "../storage/database";
import type { Vault } from "../credentials/vault";
import { embeddingBatchSize, type Providers } from "../providers/client";
import {
  ServiceError,
  codeOf,
  modelRevision,
  type ModelConfig,
} from "../providers/config";
import {
  INDEX_FORMAT,
  PREVIOUS_INDEX_FORMAT,
  type IndexJob,
  type IndexProgress,
  type IndexChunk,
  type FolderProfile,
} from "./types";
import {
  buildTitleSnapshot,
  restoreTitleSearch,
  profileText,
} from "../search/title-search";
export type TitleSearchHit = Hit;
type CachedVector = {
  folderId: string;
  sourceHash: string;
  dimension: number;
  unit: Float32Array;
};
const LEASE = 60_000;
/** Each batch claims and commits with short transactions; network work holds no IDB transaction. */
export class Indexer {
  private searchCache?: {
    generation: string;
    search: ReturnType<typeof restoreTitleSearch>;
  };
  private vectorCache?: {
    generation: string;
    storedCount: number;
    rows: CachedVector[];
  };
  private referenceCache?: {
    key: string;
    rows: CachedVector[];
  };
  private profileHashes?: { key: string; hashes: Map<string, string> };
  constructor(
    private db: Database,
    private vault: Vault,
    private providers: Providers,
    private now = Date.now,
    private checkpoint: (point: string) => Promise<void> = async () => {},
    private excludedOrigins: () => Promise<string[]> = async () => [],
    private ignoredFolderIds: () => Promise<string[]> = async () => [],
    private portraitFreshness: () => Promise<PortraitFreshness> = async () =>
      DEFAULT_PORTRAIT_FRESHNESS,
  ) {}
  private async revision(freshness?: PortraitFreshness) {
    const [tree, portraits, scope] = await this.db.meta.bulkGet([
      "treeRevision",
      "portraitRevision",
      "learningScopeRevision",
    ]);
    return {
      freshness: freshness ?? (await this.portraitFreshness()),
      tree: tree?.value ?? 0,
      portraits: portraits?.value ?? 0,
      scope: scope?.value ?? 0,
    };
  }
  private fresh(
    job: IndexJob | undefined,
    revision: {
      tree: number;
      portraits: number;
      scope: number;
      freshness: PortraitFreshness;
    },
  ) {
    return (
      job?.sourceRevision === revision.tree &&
      job?.portraitRevision === revision.portraits &&
      job?.scopeRevision === revision.scope &&
      (job.portraitFreshness ?? DEFAULT_PORTRAIT_FRESHNESS) ===
        revision.freshness &&
      job.format === INDEX_FORMAT
    );
  }
  private async vectorCoverage(job: IndexJob) {
    // Count through the generation index without loading the vector payloads.
    const storedVectors = await this.db.vectors
      .where("generation")
      .equals(`${job.generation}:${job.configRevision}`)
      .count();
    return {
      storedVectors,
      incompleteVectors:
        job.cursor !== job.total || storedVectors !== job.total,
    };
  }
  async ensureIndex() {
    const freshness = await this.portraitFreshness();
    await this.db.transaction(
      "rw",
      this.db.meta,
      this.db.indexJobs,
      this.db.bookmarks,
      async () => {
        const revision = await this.revision(freshness);
        const old = await this.db.indexJobs.get("local");
        if (this.fresh(old, revision)) return;
        await this.db.indexJobs.put({
          id: "local",
          generation: crypto.randomUUID(),
          portraitFreshness: revision.freshness,
          sourceRevision: revision.tree,
          portraitRevision: revision.portraits,
          scopeRevision: revision.scope,
          format: INDEX_FORMAT,
          configRevision: 0,
          stage: "titles",
          status: "pending",
          cursor: 0,
          total: await this.db.bookmarks.count(),
          attemptId: "",
          leaseUntil: 0,
          dimension: 0,
        });
      },
    );
  }
  async startSemantic(retry = false) {
    const freshness = await this.portraitFreshness();
    const config = await this.vault.config("embedding");
    if (!config) throw new ServiceError("configuration");
    await this.vault.secret(config);
    await this.db.transaction(
      "rw",
      this.db.meta,
      this.db.indexJobs,
      this.db.profiles,
      this.db.vectors,
      async () => {
        const local = await this.db.indexJobs.get("local");
        if (
          !local ||
          local.status !== "ready" ||
          !this.fresh(local, await this.revision(freshness))
        )
          throw new ServiceError("index-not-ready");
        const old = await this.db.indexJobs.get("semantic");
        if (
          old?.generation === local.generation &&
          old.configRevision === modelRevision(config)
        ) {
          if (old.status === "ready") {
            if (!(await this.vectorCoverage(old)).incompleteVectors) return;
            if (!retry) throw new ServiceError("index-incomplete");
            // Scan from the beginning; surviving rows are reused by sourceHash.
            // A health check alone never schedules paid repair.
            await this.db.indexJobs.put({
              ...old,
              status: "pending",
              cursor: 0,
              total: await this.db.profiles
                .where("generation")
                .equals(local.generation)
                .count(),
              dimension: 0,
              reused: 0,
              embedded: 0,
              leaseUntil: 0,
              attemptId: "",
              errorCode: undefined,
            });
            this.vectorCache = undefined;
            this.referenceCache = undefined;
            return;
          }
          if (
            old.status === "pending" ||
            (old.status === "running" && old.leaseUntil > this.now())
          )
            return;
          if (!retry) throw new ServiceError("conflict");
          await this.db.indexJobs.put({
            ...old,
            status: "pending",
            leaseUntil: 0,
            attemptId: "",
            errorCode: undefined,
          });
          this.vectorCache = undefined;
          this.referenceCache = undefined;
        } else {
          await this.db.indexJobs.put({
            ...local,
            id: "semantic",
            stage: "vectors",
            status: "pending",
            cursor: 0,
            configRevision: modelRevision(config),
            total: await this.db.profiles
              .where("generation")
              .equals(local.generation)
              .count(),
            attemptId: "",
            leaseUntil: 0,
            dimension: 0,
            reused: 0,
            embedded: 0,
          });
          this.vectorCache = undefined;
          this.referenceCache = undefined;
        }
      },
    );
  }
  async retryLocal() {
    await this.ensureIndex();
    await this.db.indexJobs
      .where("id")
      .equals("local")
      .modify((job) => {
        if (job.status === "error") {
          job.status = "pending";
          job.errorCode = undefined;
          job.leaseUntil = 0;
        }
      });
  }
  private async claim(id: IndexJob["id"]): Promise<IndexJob | null> {
    const freshness = await this.portraitFreshness();
    return this.db.transaction(
      "rw",
      this.db.meta,
      this.db.indexJobs,
      async () => {
        const job = await this.db.indexJobs.get(id);
        if (
          !job ||
          !this.fresh(job, await this.revision(freshness)) ||
          ["ready", "error", "uncertain"].includes(job.status)
        )
          return null;
        if (job.status === "running") {
          if (job.leaseUntil > this.now()) return null;
          if (id === "semantic") {
            await this.db.indexJobs.put({
              ...job,
              status: "uncertain",
              errorCode: "timeout",
            });
            return null; // A terminated request may have been charged. Require explicit retry.
          }
        }
        job.status = "running";
        job.attemptId = crypto.randomUUID();
        job.leaseUntil = this.now() + LEASE;
        await this.db.indexJobs.put(job);
        return job;
      },
    );
  }
  private async commit(
    job: IndexJob,
    write: () => Promise<void>,
    update: Partial<IndexJob>,
  ) {
    const freshness = await this.portraitFreshness();
    const committed = await this.db.transaction(
      "rw",
      [
        this.db.indexJobs,
        this.db.meta,
        this.db.indexChunks,
        this.db.profiles,
        this.db.vectors,
      ],
      async () => {
        const current = await this.db.indexJobs.get(job.id);
        if (
          !current ||
          current.attemptId !== job.attemptId ||
          current.generation !== job.generation ||
          !this.fresh(job, await this.revision(freshness))
        )
          return false;
        await write();
        await this.db.indexJobs.put({
          ...job,
          status: "pending",
          attemptId: "",
          leaseUntil: 0,
          ...update,
        });
        return true;
      },
    );
    if (committed) {
      if (job.id === "semantic") this.vectorCache = undefined;
      if (job.id === "semantic" || update.status === "ready")
        this.referenceCache = undefined;
    }
    return committed;
  }
  async runBatch(id: IndexJob["id"]): Promise<boolean> {
    const job = await this.claim(id);
    if (!job) return false;
    try {
      await this.checkpoint("after-claim");
      if (job.stage === "titles") {
        const rows = await this.db.bookmarks
          .orderBy("id")
          .offset(job.cursor)
          .limit(200)
          .toArray();
        await this.checkpoint("after-read");
        const done = job.cursor + rows.length >= job.total;
        const ignored = ignoredFolderSet(
          await this.db.folders.toArray(),
          await this.ignoredFolderIds(),
        );
        return await this.commit(
          job,
          async () => {
            await this.db.indexChunks.put({
              id: `${job.generation}:rows:${job.cursor}`,
              generation: job.generation,
              rows: rows.filter((b) => !ignored.has(b.parentId)),
            });
          },
          done
            ? {
                stage: "profiles",
                cursor: 0,
                total: await this.db.folders.count(),
              }
            : { cursor: job.cursor + rows.length },
        );
      }
      if (job.stage === "profiles") {
        const folders = await this.db.folders
          .orderBy("id")
          .offset(job.cursor)
          .limit(30)
          .toArray();
        const profiles: FolderProfile[] = [];
        const excludedSites = await this.excludedOrigins();
        const ignoredRoots = await this.ignoredFolderIds();
        const ignored = ignoredFolderSet(
          await this.db.folders.toArray(),
          ignoredRoots,
        );
        const [textCfg, jevCfg] = await Promise.all([
          this.vault.config("text"),
          this.vault.config("jev"),
        ]);
        const portraits = await currentPortraits(
          this.db,
          resolvePortraitModelConfig(textCfg, jevCfg),
          excludedSites,
          ignoredRoots,
          job.portraitFreshness,
        );
        for (const folder of folders)
          if (folder.canAddChildren && !ignored.has(folder.id)) {
            const bookmarks = await this.db.bookmarks
              .where("parentId")
              .equals(folder.id)
              .limit(200)
              .toArray();
            profiles.push({
              id: `${job.generation}:${folder.id}`,
              generation: job.generation,
              folderId: folder.id,
              text:
                portraits.get(folder.id) ??
                profileText(
                  folder,
                  bookmarks.filter((b) => !excluded(b.url, excludedSites)),
                ),
            });
          }
        return await this.commit(
          job,
          async () => {
            await this.db.profiles.bulkPut(profiles);
          },
          {
            excludedKey: JSON.stringify([...excludedSites].sort()),
            ...(job.cursor + folders.length >= job.total
              ? { stage: "publish", cursor: job.total }
              : { cursor: job.cursor + folders.length }),
          },
        );
      }
      if (job.stage === "publish") {
        const chunks = await this.db.indexChunks
          .where("generation")
          .equals(job.generation)
          .toArray();
        const exported = await buildTitleSnapshot(
          chunks.flatMap((c) => c.rows ?? []),
        );
        const snapshots: IndexChunk[] = exported.map((c) => ({
          id: `${job.generation}:export:${c.key}`,
          generation: job.generation,
          exportKey: c.key,
          serialized: c.data,
        }));
        const existing = new Set(
          (await this.db.folders.toArray())
            .filter((folder) => folder.canAddChildren)
            .map((folder) => folder.id),
        );
        await this.checkpoint("before-publish");
        return await this.commit(
          job,
          async () => {
            await this.db.indexChunks.bulkPut(snapshots);
            // Only derived generations are pruned; the credential database is separate.
            await this.db.indexChunks
              .where("generation")
              .notEqual(job.generation)
              .delete();
            await this.db.profiles
              .where("generation")
              .notEqual(job.generation)
              .delete();
            // Retain paid cache for ignored existing folders; it is never searched
            // or dispatched while ignored. Remove only genuinely deleted folders.
            await this.db.vectors
              .filter((v) => !existing.has(v.folderId))
              .delete();
          },
          { status: "ready" },
        );
      }
      const config = await this.vault.config("embedding");
      if (!config || modelRevision(config) !== job.configRevision)
        throw new ServiceError("configuration");
      const profiles = await this.db.profiles
        .where("generation")
        .equals(job.generation)
        .offset(job.cursor)
        .limit(embeddingBatchSize(config))
        .toArray();
      // Recheck exclusions at dispatch, even if a policy changed after profile publication.
      const excludedSites = await this.excludedOrigins();
      const ignoredRoots = await this.ignoredFolderIds();
      const ignored = ignoredFolderSet(
        await this.db.folders.toArray(),
        ignoredRoots,
      );
      // Never send an old generation's now-ignored profile, even during the
      // brief settings/meta transition. Do not silently advance its cursor.
      if (profiles.some((p) => ignored.has(p.folderId)))
        throw new ServiceError("conflict");
      if (excludedSites.length || ignoredRoots.length) {
        const [textCfg, jevCfg] = await Promise.all([
          this.vault.config("text"),
          this.vault.config("jev"),
        ]);
        const portraits = await currentPortraits(
          this.db,
          resolvePortraitModelConfig(textCfg, jevCfg),
          excludedSites,
          ignoredRoots,
          job.portraitFreshness,
        );
        for (const p of profiles) {
          const folder = await this.db.folders.get(p.folderId);
          if (!folder) throw new ServiceError("conflict");
          const bookmarks = await this.db.bookmarks
            .where("parentId")
            .equals(p.folderId)
            .limit(200)
            .toArray();
          p.text =
            portraits.get(folder.id) ??
            profileText(
              folder,
              bookmarks.filter((b) => !excluded(b.url, excludedSites)),
            );
        }
      }
      if (!this.fresh(job, await this.revision()))
        throw new ServiceError("conflict");
      const hashes = await Promise.all(
        profiles.map((p) => vectorSourceHash(p.text, config, excludedSites)),
      );
      const cached = profiles.length
        ? await this.db.vectors
            .where("folderId")
            .anyOf(profiles.map((p) => p.folderId))
            .toArray()
        : [];
      const reused = profiles.map((p, i) =>
        cached.find(
          (row) =>
            row.folderId === p.folderId && reusableVector(row, hashes[i]!),
        ),
      );
      const missing = profiles.flatMap((p, i) => (reused[i] ? [] : [p]));
      const scopeKey = (sites: string[], roots: string[]) =>
        JSON.stringify([[...sites].sort(), [...roots].sort()]);
      const expectedScope = scopeKey(excludedSites, ignoredRoots);
      const checkBatch = async () => {
        const [revision, latestConfig, currentJob] = await Promise.all([
          this.revision(),
          this.vault.config("embedding"),
          this.db.indexJobs.get(job.id),
        ]);
        if (latestConfig?.revision !== config.revision)
          throw new ServiceError("configuration");
        if (
          !this.fresh(job, revision) ||
          currentJob?.attemptId !== job.attemptId ||
          currentJob.status !== "running"
        )
          throw new ServiceError("conflict");
        // Settings are saved separately from the index revision. Read them last,
        // including when transport permission or credential retrieval took time.
        const [sites, roots] = await Promise.all([
          this.excludedOrigins(),
          this.ignoredFolderIds(),
        ]);
        if (scopeKey(sites, roots) !== expectedScope)
          throw new ServiceError("conflict");
      };
      let embedRequests = 0;
      let embedInput = 0;
      let embedOutput = 0;
      let embedCachedInput = 0;
      let freshVectors: Float32Array[] = [];
      if (missing.length) {
        const measured = this.providers.withDispatchCheck(checkBatch).measure(
          () => {
            embedRequests++;
          },
          (i, o, _cfg, cachedInput = 0) => {
            embedInput += i;
            embedOutput += o;
            embedCachedInput += cachedInput;
          },
        );
        try {
          freshVectors = await measured.embed(
            config,
            missing.map((p) => p.text),
          );
        } finally {
          if (embedRequests > 0)
            void recordUsage(this.db, {
              capability: "embedding",
              provider: config.provider,
              model: config.model,
              requests: embedRequests,
              inputTokens: embedInput,
              outputTokens: embedOutput,
              ...(embedCachedInput > 0
                ? { cachedInputTokens: embedCachedInput }
                : {}),
            }).catch(() => {});
        }
      }
      await checkBatch();
      const newById = new Map(
        missing.map((p, i) => [p.folderId, freshVectors[i]!]),
      );
      const vectors = profiles.map(
        (p, i) => reused[i]?.values ?? newById.get(p.folderId)!,
      );
      const dimension = vectors[0]?.length ?? job.dimension;
      if (
        (job.dimension && job.dimension !== dimension) ||
        vectors.some((vector) => vector.length !== dimension)
      )
        throw new ServiceError("invalid-response");
      await this.checkpoint("after-network");
      return await this.commit(
        job,
        async () => {
          // Keep one durable version per folder. Partial generations remain unsearchable.
          if (profiles.length)
            await this.db.vectors
              .where("folderId")
              .anyOf(profiles.map((p) => p.folderId))
              .delete();
          await this.db.vectors.bulkPut(
            profiles.map((p, i) => ({
              id: `${job.generation}:${job.configRevision}:${p.folderId}`,
              generation: `${job.generation}:${job.configRevision}`,
              folderId: p.folderId,
              values: vectors[i]!,
              sourceHash: hashes[i]!,
            })),
          );
        },
        {
          cursor: job.cursor + profiles.length,
          dimension,
          reused: (job.reused ?? 0) + profiles.length - missing.length,
          embedded: (job.embedded ?? 0) + missing.length,
          status:
            job.cursor + profiles.length >= job.total ? "ready" : "pending",
        },
      );
    } catch (error) {
      await this.commit(job, async () => {}, {
        status: "error",
        errorCode: codeOf(error),
      }).catch(() => {});
      return false;
    }
  }
  /** Only reuse rows whose exact inputs still match the current local snapshot.
   * A bookmark edit invalidates its folder, rather than disabling every folder.
   * This performs local hashing only; it never schedules a model request.
   */
  private async referenceRows(
    job: IndexJob,
    config: ModelConfig,
  ): Promise<CachedVector[]> {
    const revision = await this.revision();
    const local = await this.db.indexJobs.get("local");
    if (
      job.status !== "ready" ||
      // Paid vectors from the previous format are still safe when their input
      // hash matches a freshly rebuilt local profile below.
      (job.format !== INDEX_FORMAT && job.format !== PREVIOUS_INDEX_FORMAT) ||
      (job.portraitFreshness ?? DEFAULT_PORTRAIT_FRESHNESS) !==
        revision.freshness ||
      job.portraitRevision !== revision.portraits ||
      job.scopeRevision !== revision.scope ||
      job.configRevision !== modelRevision(config) ||
      !local ||
      local.status !== "ready" ||
      !this.fresh(local, revision)
    )
      return [];
    const coverage = await this.vectorCoverage(job);
    // Missing rows in an unchanged snapshot indicate corruption, not an edit.
    if (this.fresh(job, revision) && coverage.incompleteVectors) {
      this.vectorCache = undefined;
      this.referenceCache = undefined;
      return [];
    }
    const [exclusions, ignoredRoots] = await Promise.all([
      this.excludedOrigins(),
      this.ignoredFolderIds(),
    ]);
    const sortedExclusions = [...exclusions].sort();
    const sortedIgnored = [...ignoredRoots].sort();
    const refKey = JSON.stringify([
      job.generation,
      local.generation,
      revision.tree,
      revision.portraits,
      revision.scope,
      config.provider,
      config.endpoint,
      config.model,
      modelRevision(config),
      job.dimension,
      coverage.storedVectors,
      sortedExclusions,
      sortedIgnored,
    ]);
    if (this.referenceCache?.key === refKey) return this.referenceCache.rows;
    const generation = `${job.generation}:${job.configRevision}`;
    if (
      this.vectorCache?.generation !== generation ||
      this.vectorCache.storedCount !== coverage.storedVectors
    ) {
      const raw = await this.db.vectors
        .where("generation")
        .equals(generation)
        .toArray();
      const cachedRows: CachedVector[] = [];
      for (const row of raw) {
        if (!row.sourceHash) continue;
        const unit = normalizeVector(row.values);
        if (!unit) continue;
        cachedRows.push({
          folderId: row.folderId,
          sourceHash: row.sourceHash,
          dimension: row.values.length,
          unit,
        });
      }
      this.vectorCache = {
        generation,
        storedCount: raw.length,
        rows: cachedRows,
      };
    }
    const key = JSON.stringify([
      local.generation,
      config.provider,
      config.endpoint,
      config.model,
      modelRevision(config),
      sortedExclusions,
    ]);
    if (this.profileHashes?.key !== key) {
      const profiles = await this.db.profiles
        .where("generation")
        .equals(local.generation)
        .toArray();
      const hashes = new Map(
        await Promise.all(
          profiles.map(
            async (p) =>
              [
                p.folderId,
                await vectorSourceHash(p.text, config, exclusions),
              ] as const,
          ),
        ),
      );
      this.profileHashes = { key, hashes };
    }
    const hashes = this.profileHashes.hashes;
    const rows = this.vectorCache.rows;
    const allowed = new Set(
      learningFolders(await this.db.folders.toArray(), ignoredRoots)
        .filter((f) => f.canAddChildren)
        .map((f) => f.id),
    );
    const filtered = rows.filter((row) => {
      const hash = hashes.get(row.folderId);
      return (
        allowed.has(row.folderId) &&
        !!hash &&
        row.dimension === job.dimension &&
        row.sourceHash === hash
      );
    });
    this.referenceCache = { key: refKey, rows: filtered };
    return filtered;
  }
  async indexProgress(): Promise<IndexProgress[]> {
    const config = await this.vault.config("embedding");
    const revision = await this.revision();
    return Promise.all(
      (await this.db.indexJobs.toArray()).map(async (job) => {
        if (job.id === "local")
          return { ...job, stale: !this.fresh(job, revision) };
        const needsUpdate =
          !this.fresh(job, revision) ||
          !config ||
          job.configRevision !== modelRevision(config);
        const coverage =
          job.status === "ready" ? await this.vectorCoverage(job) : undefined;
        const rows = config ? await this.referenceRows(job, config) : [];
        return {
          ...job,
          ...coverage,
          needsUpdate,
          usableVectors: rows.length,
          incompleteVectors: !needsUpdate && coverage?.incompleteVectors,
          stale:
            job.status === "ready"
              ? !config ||
                (rows.length === 0 && job.total > 0) ||
                (needsUpdate && rows.length === 0)
              : needsUpdate,
        };
      }),
    );
  }
  async searchTitlesBatch(
    queries: readonly string[],
    limit = 20,
    preloadedFolders?: Folder[],
  ): Promise<Hit[][]> {
    if (queries.length === 0) return [];
    const job = await this.db.indexJobs.get("local");
    if (
      !job ||
      job.status !== "ready" ||
      !this.fresh(job, await this.revision())
    )
      return queries.map(() => []);
    if (this.searchCache?.generation !== job.generation) {
      const chunks = await this.db.indexChunks
        .where("generation")
        .equals(job.generation)
        .toArray();
      this.searchCache = {
        generation: job.generation,
        search: restoreTitleSearch(chunks),
      };
    }
    const folders =
      preloadedFolders !== undefined
        ? preloadedFolders.length === 0
          ? []
          : learningFolders(preloadedFolders, await this.ignoredFolderIds())
        : learningFolders(
            await this.db.folders.toArray(),
            await this.ignoredFolderIds(),
          );
    if (!this.fresh(job, await this.revision())) return queries.map(() => []);
    const clampedLimit = Math.max(0, Math.min(limit, 20));
    return queries.map((query) =>
      this.searchCache!.search(query.slice(0, 256), folders, clampedLimit),
    );
  }
  async searchTitles(query: string, limit = 20): Promise<Hit[]> {
    const [hits] = await this.searchTitlesBatch([query], limit);
    return hits ?? [];
  }
  async searchVectors(
    vector: Float32Array,
    configRevision: number,
    limit = 20,
  ) {
    const job = await this.db.indexJobs.get("semantic"),
      config = await this.vault.config("embedding");
    if (
      !job ||
      !config ||
      job.configRevision !== configRevision ||
      modelRevision(config) !== configRevision ||
      vector.length !== job.dimension
    )
      return [];
    const queryUnit = normalizeVector(vector);
    if (!queryUnit) return [];
    const revision = await this.revision();
    const rows = await this.referenceRows(job, config);
    const dim = queryUnit.length;
    const clampedLimit = Math.max(0, Math.min(limit, 20));
    const hits = rows
      .map((row) => {
        let dot = 0;
        const unit = row.unit;
        for (let i = 0; i < dim; i++) {
          dot += unit[i]! * queryUnit[i]!;
        }
        return {
          folderId: row.folderId,
          score: dot,
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, clampedLimit);
    const [current, currentConfig, currentJob] = await Promise.all([
      this.revision(),
      this.vault.config("embedding"),
      this.db.indexJobs.get("semantic"),
    ]);
    return currentJob?.generation === job.generation &&
      currentJob.status === "ready" &&
      current.tree === revision.tree &&
      current.portraits === revision.portraits &&
      current.scope === revision.scope &&
      current.freshness === revision.freshness &&
      currentConfig?.revision === config.revision
      ? hits
      : [];
  }
}
