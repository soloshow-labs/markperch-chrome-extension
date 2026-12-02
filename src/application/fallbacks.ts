import * as v from "valibot";
import type { PageKey } from "../contracts/domain";

export type DocumentBinding = { documentId: string; revision: number };
export type Binding = {
  sourceTabId: number;
  revision: number;
  url?: string;
  document?: DocumentBinding;
  openedFromBrowser?: boolean;
};
type State = {
  revisions: Record<string, number>;
  windows: Record<string, Binding>;
};
type Store = {
  read(): Promise<unknown>;
  write(state: State): Promise<void>;
};
/** Session storage survives worker retirement but never survives a browser session. */
export class Fallbacks {
  private state: State = { revisions: {}, windows: {} };
  private queue: Promise<unknown> = Promise.resolve();
  private ready: Promise<void>;
  constructor(private store: Store) {
    this.ready = store.read().then((saved) => {
      if (saved === undefined) return;
      const integer = v.pipe(v.number(), v.integer(), v.minValue(0));
      const result = v.safeParse(
        v.strictObject({
          revisions: v.record(v.string(), integer),
          windows: v.record(
            v.string(),
            v.strictObject({
              sourceTabId: integer,
              revision: integer,
              openedFromBrowser: v.optional(v.boolean()),
              url: v.optional(v.string()),
              document: v.optional(
                v.strictObject({
                  documentId: v.string(),
                  revision: integer,
                }),
              ),
            }),
          ),
        }),
        saved,
      );
      if (!result.success) throw Error("会话存储不可用，请重新打开浏览器");
      this.state = result.output;
    });
    // Prevent eager constructor reads from emitting unhandled rejections if Chrome
    // tears down the service worker (e.g. `Error: No SW`) before any method runs.
    this.ready.catch(() => {});
  }
  private run<T>(job: () => Promise<T>): Promise<T> {
    const task = this.queue.then(() => this.ready).then(job);
    this.queue = task.catch(() => {});
    return task;
  }
  revision(tabId: number) {
    return this.run(async () => this.state.revisions[tabId] ?? 0);
  }
  has(windowTabId: number): Promise<boolean> {
    return this.run(async () =>
      Object.hasOwn(this.state.windows, String(windowTabId)),
    );
  }
  binding(windowTabId: number): Promise<Binding | null> {
    return this.run(async () => {
      const b = this.state.windows[windowTabId];
      if (!b) return null;
      return {
        ...b,
        ...(b.document ? { document: { ...b.document } } : {}),
      };
    });
  }
  bindings(): Promise<Array<{ windowTabId: number } & Binding>> {
    return this.run(async () =>
      Object.entries(this.state.windows).map(([id, b]) => ({
        windowTabId: Number(id),
        ...b,
        ...(b.document ? { document: { ...b.document } } : {}),
      })),
    );
  }
  unbind(windowTabId: number): Promise<void> {
    return this.run(async () => {
      if (!Object.hasOwn(this.state.windows, String(windowTabId))) return;
      delete this.state.windows[windowTabId];
      await this.store.write(this.state);
    });
  }
  bind(
    windowTabId: number,
    sourceTabId: number,
    revision: number,
    url?: string,
    document?: DocumentBinding,
    openedFromBrowser = false,
  ) {
    return this.run(async () => {
      this.state.windows[windowTabId] = {
        sourceTabId,
        revision,
        ...(url ? { url } : {}),
        ...(document ? { document } : {}),
        ...(openedFromBrowser ? { openedFromBrowser: true } : {}),
      };
      await this.store.write(this.state);
    });
  }
  bindIfSameSource(
    windowTabId: number,
    expectedSourceTabId: number,
    revision: number,
    url?: string,
    document?: DocumentBinding,
    openedFromBrowser = false,
  ): Promise<boolean> {
    return this.run(async () => {
      const current = this.state.windows[windowTabId];
      if (!current || current.sourceTabId !== expectedSourceTabId) return false;
      this.state.windows[windowTabId] = {
        sourceTabId: expectedSourceTabId,
        revision,
        ...(url ? { url } : {}),
        ...(document ? { document } : {}),
        ...(openedFromBrowser ? { openedFromBrowser: true } : {}),
      };
      await this.store.write(this.state);
      return true;
    });
  }
  changed(tabId: number, removed = false) {
    return this.run(async () => {
      this.state.revisions[tabId] = (this.state.revisions[tabId] ?? 0) + 1;
      const close: number[] = [];
      if (removed) {
        delete this.state.revisions[tabId];
        delete this.state.windows[tabId];
      }
      for (const [id, binding] of Object.entries(this.state.windows)) {
        if (binding.sourceTabId !== tabId) continue;
        if (removed || binding.document) close.push(Number(id));
        if (removed || binding.document) delete this.state.windows[id];
      }
      await this.store.write(this.state);
      return close;
    });
  }
  resolve(
    windowTabId: number,
    getTab: (id: number) => Promise<{ url?: string; status?: string }>,
  ): Promise<
    | { kind: "permission" }
    | { kind: "ready"; page: PageKey; openedFromBrowser?: boolean }
  > {
    return this.run(async () => {
      const b = this.state.windows[windowTabId];
      if (!b) throw Error("请通过原页面工具栏重新打开收藏面板");
      const tab = await getTab(b.sourceTabId).catch(() => {
        throw Error("页面已关闭，请通过原页面工具栏重新打开收藏面板");
      });
      const loadingMetadata = !b.document && tab.status === "loading";
      if (
        (this.state.revisions[b.sourceTabId] ?? 0) !== b.revision ||
        loadingMetadata ||
        (b.url && tab.url && b.url !== tab.url)
      )
        throw Error("页面已改变，请通过原页面工具栏重新打开收藏面板");
      if (b.document && b.url)
        return {
          kind: "ready",
          ...(b.openedFromBrowser ? { openedFromBrowser: true } : {}),
          page: {
            kind: "document",
            tabId: b.sourceTabId,
            url: b.url,
            ...b.document,
          },
        };
      if (!tab.url) return { kind: "permission" };
      b.url = tab.url;
      await this.store.write(this.state);
      return {
        kind: "ready",
        ...(b.openedFromBrowser ? { openedFromBrowser: true } : {}),
        page: {
          kind: "metadata",
          tabId: b.sourceTabId,
          url: tab.url,
          revision: b.revision,
        },
      };
    });
  }
}

/**
 * Decide whether a `chrome.tabs.onUpdated` event that only reports
 * `status === "loading"` (without a URL change) should invalidate active state
 * for `tabId`. For document-bound popups whose bound `documentId`, `url`, and
 * content-script `revision` are all still alive, skip invalidation so slow
 * sub-resources do not cause false "page changed" errors.
 */
export async function shouldInvalidateOnLoading(
  fallbacks: Pick<Fallbacks, "bindings">,
  tabId: number,
  tabUrl: string | undefined,
  validatePage: (page: PageKey) => Promise<boolean>,
): Promise<boolean> {
  const all = await fallbacks.bindings();
  // Never treat a managed popup window tab itself as a navigating source tab.
  if (all.some((b) => b.windowTabId === tabId)) return false;
  const active = all.filter((b) => b.sourceTabId === tabId);
  if (active.length === 0) return true;
  let staleDetected = false;
  for (const b of active) {
    if (!b.document || !b.url) return true;
    if (tabUrl && tabUrl !== b.url) return true;
    const alive = await validatePage({
      kind: "document",
      tabId,
      url: b.url,
      ...b.document,
    });
    if (!alive) {
      staleDetected = true;
      break;
    }
  }
  if (!staleDetected) return false;
  // Re-check bindings after async validatePage so a slow check for an old document
  // cannot tear down a newer popup binding created on this tab in the meantime.
  const latest = (await fallbacks.bindings()).filter(
    (b) => b.sourceTabId === tabId,
  );
  if (
    latest.length > 0 &&
    latest.every((b) => {
      if (!b.document || !b.url) return false;
      return !active.some(
        (prev) =>
          prev.windowTabId === b.windowTabId &&
          prev.document?.documentId === b.document?.documentId &&
          prev.document?.revision === b.document?.revision,
      );
    })
  ) {
    return false;
  }
  return true;
}
