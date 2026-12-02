import { canonicalUrlKey } from "../bookmarks/url-clean";
import type { Bookmark } from "../contracts/domain";

export type BadgeMatchKind = "exact" | "similar" | "none";

export type BadgeSyncDeps = {
  readTreeRevision: () => Promise<number>;
  readBookmarks: () => Promise<Bookmark[]>;
  findExactFallback?: (url: string) => Promise<Bookmark[]>;
  action?: Pick<
    typeof chrome.action,
    "setBadgeText" | "setBadgeBackgroundColor" | "setBadgeTextColor"
  >;
  queryTabs?: () => Promise<Array<Pick<chrome.tabs.Tab, "id" | "url">>>;
  isIgnoredTab?: (tabId: number) => boolean;
};

type SyncRecord = {
  url: string;
  revision: number;
  kind: BadgeMatchKind;
};

const HTTP_URL_RE = /^https?:\/\//i;

export class BadgeSync {
  private builtRevision: number | null = null;
  private dirty = true;
  private indexGeneration = 0;
  private index = new Map<string, Bookmark[]>();
  private building: {
    revision: number;
    generation: number;
    promise: Promise<Map<string, Bookmark[]>>;
  } | null = null;

  private readonly knownTabUrls = new Map<number, string>();
  private readonly lastSynced = new Map<number, SyncRecord>();
  private readonly tabSeq = new Map<number, number>();
  private readonly inflightTab = new Map<
    number,
    { url: string; revision: number | null; promise: Promise<void> }
  >();
  private readonly pendingRefreshes = new Set<{
    removed: Set<number>;
    updated: Set<number>;
  }>();

  constructor(private readonly deps: BadgeSyncDeps) {}

  invalidate(): void {
    this.indexGeneration++;
    this.dirty = true;
    this.building = null;
  }

  private async ensureIndex(): Promise<{
    revision: number;
    map: Map<string, Bookmark[]>;
  }> {
    const startGen = this.indexGeneration;
    const revision = await this.deps.readTreeRevision();
    if (
      !this.dirty &&
      this.builtRevision === revision &&
      this.indexGeneration === startGen
    ) {
      return { revision, map: this.index };
    }
    if (
      this.building &&
      this.building.generation === this.indexGeneration &&
      this.building.revision >= revision
    ) {
      const active = this.building;
      const map = await active.promise;
      return { revision: active.revision, map };
    }
    const buildGen = this.indexGeneration;
    const buildPromise = this.deps.readBookmarks().then((rows) => {
      const next = new Map<string, Bookmark[]>();
      for (const b of rows) {
        const key = canonicalUrlKey(b.url);
        if (!key) continue;
        const bucket = next.get(key);
        if (bucket) bucket.push(b);
        else next.set(key, [b]);
      }
      if (
        this.building?.promise === buildPromise &&
        this.indexGeneration === buildGen
      ) {
        this.index = next;
        this.builtRevision = revision;
        this.dirty = false;
        this.building = null;
      }
      return next;
    });
    if (
      !this.building ||
      this.building.generation !== buildGen ||
      revision > this.building.revision
    ) {
      this.building = { revision, generation: buildGen, promise: buildPromise };
    }
    try {
      const map = await buildPromise;
      return { revision, map };
    } catch (error) {
      if (this.building?.promise === buildPromise) {
        this.building = null;
      }
      throw error;
    }
  }

  private async lookup(
    url: string,
    key: string,
  ): Promise<{
    revision: number;
    exact: Bookmark[];
    similar: Bookmark[];
  }> {
    try {
      const { revision, map } = await this.ensureIndex();
      const bucket = map.get(key) ?? [];
      if (bucket.length === 0) {
        return { revision, exact: [], similar: [] };
      }
      const exact: Bookmark[] = [];
      const similar: Bookmark[] = [];
      for (const b of bucket) {
        if (b.url === url) exact.push(b);
        else similar.push(b);
      }
      return { revision, exact, similar };
    } catch {
      const exact =
        (await this.deps.findExactFallback?.(url).catch(() => [])) ?? [];
      return { revision: -1, exact, similar: [] };
    }
  }

  async findExactAndSimilar(
    url: string,
  ): Promise<{ exact: Bookmark[]; similar: Bookmark[] }> {
    const key = canonicalUrlKey(url);
    if (!key) return { exact: [], similar: [] };
    const { exact, similar } = await this.lookup(url, key);
    return { exact, similar };
  }

  async findSimilar(url: string, limit = 5): Promise<Bookmark[]> {
    const { similar } = await this.findExactAndSimilar(url);
    return similar.slice(0, limit);
  }

  private isTabStillValid(tabId: number, seq: number, url?: string): boolean {
    if (this.tabSeq.get(tabId) !== seq) return false;
    if (url !== undefined && this.knownTabUrls.get(tabId) !== url) return false;
    return true;
  }

  private async applyBadge(
    tabId: number,
    seq: number,
    url: string | undefined,
    kind: BadgeMatchKind,
    prevKind: BadgeMatchKind | undefined,
  ): Promise<boolean> {
    const action = this.deps.action;
    if (!action || typeof action.setBadgeText !== "function") return true;
    if (!this.isTabStillValid(tabId, seq, url)) return false;

    if (kind === "exact" || kind === "similar" || prevKind !== "none") {
      // Invalidate cached badge state before issuing async Chrome IPC so a
      // concurrent navigation to an unbookmarked page won't skip clearing.
      this.lastSynced.delete(tabId);
    }

    try {
      if (kind === "exact") {
        await action.setBadgeBackgroundColor({ tabId, color: "#059669" });
        if (!this.isTabStillValid(tabId, seq, url)) return false;
        await action
          .setBadgeTextColor?.({ tabId, color: "#ffffff" })
          .catch(() => {});
        if (!this.isTabStillValid(tabId, seq, url)) return false;
        await action.setBadgeText({ tabId, text: "✓" });
      } else if (kind === "similar") {
        await action.setBadgeBackgroundColor({ tabId, color: "#d97706" });
        if (!this.isTabStillValid(tabId, seq, url)) return false;
        await action
          .setBadgeTextColor?.({ tabId, color: "#ffffff" })
          .catch(() => {});
        if (!this.isTabStillValid(tabId, seq, url)) return false;
        await action.setBadgeText({ tabId, text: "~" });
      } else if (prevKind !== "none") {
        await action.setBadgeText({ tabId, text: "" });
      }
      return this.isTabStillValid(tabId, seq, url);
    } catch {
      /* Tab may have closed before badge update completed. */
      return false;
    }
  }

  syncTab(
    tabId: number,
    url?: string,
    options?: { force?: boolean },
  ): Promise<void> {
    if (this.deps.isIgnoredTab?.(tabId)) return Promise.resolve();
    if (url !== undefined) {
      this.knownTabUrls.set(tabId, url);
      for (const entry of this.pendingRefreshes) {
        entry.updated.add(tabId);
      }
    }
    const effectiveUrl = url ?? this.knownTabUrls.get(tabId);
    const force = options?.force === true;

    if (!force && effectiveUrl !== undefined) {
      const inflight = this.inflightTab.get(tabId);
      if (
        inflight &&
        inflight.url === effectiveUrl &&
        !this.dirty &&
        inflight.revision === this.builtRevision
      ) {
        return inflight.promise;
      }
    }

    const seq = (this.tabSeq.get(tabId) ?? 0) + 1;
    this.tabSeq.set(tabId, seq);

    const task = (async () => {
      const prev = this.lastSynced.get(tabId);
      if (!effectiveUrl || !HTTP_URL_RE.test(effectiveUrl)) {
        if (
          !force &&
          prev &&
          prev.url === (effectiveUrl ?? "") &&
          prev.kind === "none"
        ) {
          return;
        }
        const applied = await this.applyBadge(
          tabId,
          seq,
          effectiveUrl,
          "none",
          prev?.kind,
        );
        if (applied) {
          this.lastSynced.set(tabId, {
            url: effectiveUrl ?? "",
            revision: this.builtRevision ?? -1,
            kind: "none",
          });
        }
        return;
      }

      if (
        !force &&
        !this.dirty &&
        prev &&
        prev.url === effectiveUrl &&
        this.builtRevision !== null &&
        prev.revision === this.builtRevision
      ) {
        const revNow = await this.deps
          .readTreeRevision()
          .catch(() => this.builtRevision!);
        if (!this.isTabStillValid(tabId, seq, effectiveUrl)) return;
        if (revNow === prev.revision) return;
      }

      let revision: number;
      let exact: Bookmark[];
      let similar: Bookmark[];
      try {
        const { revision: idxRev, map } = await this.ensureIndex();
        if (!this.isTabStillValid(tabId, seq, effectiveUrl)) return;
        if (
          !force &&
          prev &&
          prev.url === effectiveUrl &&
          prev.revision === idxRev
        ) {
          return;
        }
        const key = canonicalUrlKey(effectiveUrl);
        const bucket = key ? (map.get(key) ?? []) : [];
        exact = [];
        similar = [];
        for (const b of bucket) {
          if (b.url === effectiveUrl) exact.push(b);
          else similar.push(b);
        }
        revision = idxRev;
      } catch {
        if (!this.isTabStillValid(tabId, seq, effectiveUrl)) return;
        exact =
          (await this.deps.findExactFallback?.(effectiveUrl).catch(() => [])) ??
          [];
        similar = [];
        revision = -1;
      }

      if (!this.isTabStillValid(tabId, seq, effectiveUrl)) return;
      const nextKind: BadgeMatchKind =
        exact.length > 0 ? "exact" : similar.length > 0 ? "similar" : "none";

      if (
        !force &&
        prev &&
        prev.url === effectiveUrl &&
        prev.revision === revision &&
        prev.kind === nextKind
      ) {
        return;
      }

      const applied = await this.applyBadge(
        tabId,
        seq,
        effectiveUrl,
        nextKind,
        prev?.kind,
      );
      if (applied) {
        this.lastSynced.set(tabId, {
          url: effectiveUrl,
          revision,
          kind: nextKind,
        });
      }
    })();

    const tracked = {
      url: effectiveUrl ?? "",
      revision: this.builtRevision,
      promise: task.finally(() => {
        if (this.inflightTab.get(tabId) === tracked) {
          this.inflightTab.delete(tabId);
        }
      }),
    };
    if (effectiveUrl !== undefined) {
      this.inflightTab.set(tabId, tracked);
    }
    return tracked.promise;
  }

  onTabUpdated(
    tabId: number,
    info: { url?: string; status?: string },
    tab?: { url?: string },
  ): void {
    if (this.deps.isIgnoredTab?.(tabId)) return;
    if (info.url) {
      void this.syncTab(tabId, info.url).catch(() => {});
    } else if (info.status === "loading") {
      // Chrome clears per-tab action badges on cross-document navigation (including same-URL reloads).
      // Invalidate cached sync state so `status === "complete"` restores the badge, and drop stale
      // `knownTabUrls` if the tab navigated to an unpermitted origin where `tab.url` is hidden.
      this.lastSynced.delete(tabId);
      if (!tab?.url) {
        this.knownTabUrls.delete(tabId);
        this.inflightTab.delete(tabId);
        this.tabSeq.set(tabId, (this.tabSeq.get(tabId) ?? 0) + 1);
      }
    } else if (info.status === "complete" && tab?.url) {
      const prev = this.lastSynced.get(tabId);
      const inflight = this.inflightTab.get(tabId);
      if (
        !this.dirty &&
        ((inflight && inflight.url === tab.url) ||
          (prev &&
            prev.url === tab.url &&
            prev.revision === this.builtRevision))
      ) {
        return;
      }
      void this.syncTab(tabId, tab.url).catch(() => {});
    }
  }

  onTabRemoved(tabId: number): void {
    this.knownTabUrls.delete(tabId);
    this.lastSynced.delete(tabId);
    this.tabSeq.delete(tabId);
    this.inflightTab.delete(tabId);
    for (const entry of this.pendingRefreshes) {
      entry.removed.add(tabId);
    }
  }

  async refreshTracked(): Promise<void> {
    let queriedTabs: Array<Pick<chrome.tabs.Tab, "id" | "url">> | null = null;
    const pending = {
      removed: new Set<number>(),
      updated: new Set<number>(),
    };
    if (this.deps.queryTabs) {
      this.pendingRefreshes.add(pending);
      try {
        queriedTabs = await this.deps.queryTabs();
      } catch {
        /* Ignore tab query errors. */
      } finally {
        this.pendingRefreshes.delete(pending);
      }
    }
    const targets = new Map<number, string>(this.knownTabUrls);
    if (queriedTabs) {
      const queriedById = new Map<number, string | undefined>();
      for (const tab of queriedTabs) {
        if (tab.id !== undefined) queriedById.set(tab.id, tab.url);
      }
      // Drop stale entries for tabs that closed or lost URL access (e.g. navigated to an unpermitted site).
      for (const tabId of [...targets.keys()]) {
        if (pending.updated.has(tabId)) continue;
        if (!queriedById.has(tabId) || !queriedById.get(tabId)) {
          targets.delete(tabId);
          this.knownTabUrls.delete(tabId);
        }
      }
      for (const tab of queriedTabs) {
        if (
          tab.id !== undefined &&
          tab.url &&
          !this.deps.isIgnoredTab?.(tab.id) &&
          !pending.removed.has(tab.id) &&
          !pending.updated.has(tab.id)
        ) {
          targets.set(tab.id, tab.url);
        }
      }
    }
    await Promise.all(
      [...targets].map(([tabId, url]) => this.syncTab(tabId, url)),
    );
  }
}
