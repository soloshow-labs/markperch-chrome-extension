import type { Fallbacks } from "../application/fallbacks";

export const POPUP_WIDTH = 460;
export const POPUP_HEIGHT = 720;
const RIGHT_MARGIN = 16;
const TOP_OFFSET = 56;

export type DisplayWorkArea = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type WindowBoundsAnchor = {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function hasNumericBounds(
  win: WindowBoundsAnchor | undefined,
): win is Required<WindowBoundsAnchor> {
  return (
    !!win &&
    typeof win.left === "number" &&
    typeof win.top === "number" &&
    typeof win.width === "number" &&
    typeof win.height === "number" &&
    Number.isFinite(win.left) &&
    Number.isFinite(win.top) &&
    Number.isFinite(win.width) &&
    Number.isFinite(win.height) &&
    win.width > 0 &&
    win.height > 0
  );
}

function pickDisplayWorkArea(
  anchor: Required<WindowBoundsAnchor>,
  workAreas: DisplayWorkArea[],
): DisplayWorkArea | undefined {
  if (workAreas.length === 0) return undefined;
  let bestArea: DisplayWorkArea | undefined;
  let bestOverlap = 0;
  for (const area of workAreas) {
    const overlapW = Math.max(
      0,
      Math.min(anchor.left + anchor.width, area.left + area.width) -
        Math.max(anchor.left, area.left),
    );
    const overlapH = Math.max(
      0,
      Math.min(anchor.top + anchor.height, area.top + area.height) -
        Math.max(anchor.top, area.top),
    );
    const overlap = overlapW * overlapH;
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestArea = area;
    }
  }
  if (bestArea) return bestArea;

  const anchorCenterX = anchor.left + anchor.width / 2;
  const anchorCenterY = anchor.top + anchor.height / 2;
  let nearest = workAreas[0]!;
  let minDist = Infinity;
  for (const area of workAreas) {
    const dx = area.left + area.width / 2 - anchorCenterX;
    const dy = area.top + area.height / 2 - anchorCenterY;
    const dist = dx * dx + dy * dy;
    if (dist < minDist) {
      minDist = dist;
      nearest = area;
    }
  }
  return nearest;
}

export function computeTopRightBounds(
  anchor: WindowBoundsAnchor | undefined,
  options?: { width?: number; height?: number; workAreas?: DisplayWorkArea[] },
): { left?: number; top?: number; width: number; height: number } {
  const width = options?.width ?? POPUP_WIDTH;
  const height = options?.height ?? POPUP_HEIGHT;
  if (!hasNumericBounds(anchor)) {
    return { width, height };
  }
  const idealLeft = anchor.left + anchor.width - width - RIGHT_MARGIN;
  const idealTop = anchor.top + TOP_OFFSET;
  const clampArea = options?.workAreas?.length
    ? pickDisplayWorkArea(anchor, options.workAreas)
    : undefined;
  const bounds = clampArea ?? anchor;
  const minLeft = bounds.left;
  const maxLeft = Math.max(bounds.left, bounds.left + bounds.width - width);
  const minTop = bounds.top;
  const maxTop = Math.max(bounds.top, bounds.top + bounds.height - height);
  return {
    left: Math.round(clamp(idealLeft, minLeft, maxLeft)),
    top: Math.round(clamp(idealTop, minTop, maxTop)),
    width,
    height,
  };
}

export type WindowManagerWindowsApi = {
  get: (
    windowId: number,
    queryOptions?: chrome.windows.QueryOptions,
  ) => Promise<chrome.windows.Window>;
  getCurrent: () => Promise<chrome.windows.Window>;
  getAll: (
    queryOptions?: chrome.windows.QueryOptions,
  ) => Promise<chrome.windows.Window[]>;
  getLastFocused: (
    queryOptions?: chrome.windows.QueryOptions,
  ) => Promise<chrome.windows.Window>;
  create: (
    createData?: chrome.windows.CreateData,
  ) => Promise<chrome.windows.Window | undefined>;
  update: (
    windowId: number,
    updateInfo: chrome.windows.UpdateInfo,
  ) => Promise<chrome.windows.Window>;
};

export type WindowManagerTabsApi = {
  reload: (tabId: number) => Promise<void>;
  update: (
    tabId: number,
    updateProperties: chrome.tabs.UpdateProperties,
  ) => Promise<chrome.tabs.Tab | undefined>;
};

export type WindowManagerDeps = {
  fallbacks: Pick<Fallbacks, "revision" | "bind" | "has" | "binding"> &
    Partial<Pick<Fallbacks, "bindings">>;
  windows: WindowManagerWindowsApi;
  tabs: WindowManagerTabsApi;
  getFallbackUrl: () => string;
  hasPanelSession: (tabId: number) => boolean;
  getDisplays?: () => Promise<DisplayWorkArea[]>;
  onBeforeRebind?: (windowTabId: number, previousSourceTabId: number) => void;
};

export type OpenWindowInput = {
  sourceTabId: number;
  sourceWindowId?: number;
  openedFromBrowser?: boolean;
  url?: string;
  page?: { documentId: string; revision: number };
};

export class WindowManager {
  private activeWindowId: number | null = null;
  private activeTabId: number | null = null;
  private readonly managedTabIds = new Set<number>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: WindowManagerDeps) {
    // Hydrate managed popup tab IDs from session storage across MV3 worker restarts.
    void this.deps.fallbacks
      .bindings?.()
      .then((list) => {
        for (const item of list) this.managedTabIds.add(item.windowTabId);
      })
      .catch(() => {});
  }

  isManagedTab(tabId: number): boolean {
    return this.managedTabIds.has(tabId);
  }

  onWindowRemoved(windowId: number): void {
    if (this.activeWindowId === windowId) {
      this.activeWindowId = null;
      this.activeTabId = null;
      this.managedTabIds.clear();
    }
  }

  onTabRemoved(tabId: number): void {
    this.managedTabIds.delete(tabId);
    if (this.activeTabId === tabId) {
      this.activeWindowId = null;
      this.activeTabId = null;
    }
  }

  openForTab(input: OpenWindowInput): Promise<void> {
    const run = this.queue.then(() => this.openForTabInternal(input));
    this.queue = run.catch(() => {});
    return run;
  }

  private async findExistingPopup(): Promise<{
    window: chrome.windows.Window;
    tab: chrome.tabs.Tab;
  } | null> {
    if (this.activeWindowId !== null) {
      try {
        const win = await this.deps.windows.get(this.activeWindowId, {
          populate: true,
        });
        const tabs = win?.tabs ?? [];
        const preferred =
          this.activeTabId !== null
            ? tabs.find((t) => t.id === this.activeTabId)
            : undefined;
        if (
          preferred?.id !== undefined &&
          (await this.deps.fallbacks.has(preferred.id))
        ) {
          this.managedTabIds.add(preferred.id);
          return { window: win, tab: preferred };
        }
        for (const tab of tabs) {
          if (tab.id !== undefined && (await this.deps.fallbacks.has(tab.id))) {
            this.activeTabId = tab.id;
            this.managedTabIds.add(tab.id);
            return { window: win, tab };
          }
        }
      } catch {
        /* Active popup window no longer exists. */
      }
      this.activeWindowId = null;
      this.activeTabId = null;
    }

    try {
      const popups = await this.deps.windows.getAll({
        populate: true,
        windowTypes: ["popup"],
      });
      for (const win of popups) {
        if (win.id === undefined) continue;
        for (const tab of win.tabs ?? []) {
          if (tab.id !== undefined && (await this.deps.fallbacks.has(tab.id))) {
            this.activeWindowId = win.id;
            this.activeTabId = tab.id;
            this.managedTabIds.add(tab.id);
            return { window: win, tab };
          }
        }
      }
    } catch {
      /* Ignore windows.getAll failure. */
    }
    return null;
  }

  private async resolveAnchorWindow(
    sourceWindowId?: number,
  ): Promise<chrome.windows.Window | undefined> {
    const usable = (win: chrome.windows.Window | undefined) =>
      !!win &&
      win.id !== this.activeWindowId &&
      win.type !== "popup" &&
      hasNumericBounds(win);

    try {
      const current = await this.deps.windows.getCurrent();
      if (usable(current)) return current;
    } catch {
      /* Fallback below. */
    }
    if (
      sourceWindowId !== undefined &&
      sourceWindowId !== this.activeWindowId
    ) {
      try {
        const sourceWin = await this.deps.windows.get(sourceWindowId);
        if (usable(sourceWin)) return sourceWin;
      } catch {
        /* Fallback below. */
      }
    }
    try {
      const lastFocused = await this.deps.windows.getLastFocused({
        windowTypes: ["normal"],
      });
      if (usable(lastFocused)) return lastFocused;
    } catch {
      /* Fallback to unpositioned popup. */
    }
    return undefined;
  }

  private async readDisplays(): Promise<DisplayWorkArea[]> {
    if (this.deps.getDisplays) {
      try {
        return await this.deps.getDisplays();
      } catch {
        return [];
      }
    }
    if (
      typeof chrome !== "undefined" &&
      typeof chrome.system?.display?.getInfo === "function"
    ) {
      try {
        const displays = await chrome.system.display.getInfo();
        return displays
          .map((d) => d.workArea)
          .filter(
            (w): w is DisplayWorkArea =>
              !!w &&
              typeof w.left === "number" &&
              typeof w.top === "number" &&
              typeof w.width === "number" &&
              typeof w.height === "number",
          );
      } catch {
        return [];
      }
    }
    return [];
  }

  private async focusWindow(win: chrome.windows.Window): Promise<void> {
    if (win.id === undefined) return;
    await this.deps.windows.update(win.id, {
      focused: true,
      ...(win.state === "minimized" ? { state: "normal" } : {}),
    });
  }

  private async openForTabInternal(input: OpenWindowInput): Promise<void> {
    const revision = await this.deps.fallbacks.revision(input.sourceTabId);
    const fallbackUrl = this.deps.getFallbackUrl();
    const existing = await this.findExistingPopup();

    if (existing && existing.tab.id !== undefined) {
      const popupTabId = existing.tab.id;
      const prevBinding = await this.deps.fallbacks.binding(popupTabId);
      const urlDrifted = (() => {
        if (typeof existing.tab.url !== "string" || !existing.tab.url.length)
          return false;
        try {
          const expected = new URL(fallbackUrl);
          const actual = new URL(existing.tab.url);
          return (
            actual.origin !== expected.origin ||
            actual.pathname !== expected.pathname ||
            actual.search.length > 0
          );
        } catch {
          return true;
        }
      })();

      const sameDocument = input.page
        ? prevBinding?.document?.documentId === input.page.documentId &&
          prevBinding.document.revision === input.page.revision
        : !prevBinding?.document;

      const sameBinding =
        prevBinding !== null &&
        prevBinding.sourceTabId === input.sourceTabId &&
        !!prevBinding.openedFromBrowser === !!input.openedFromBrowser &&
        prevBinding.revision === revision &&
        (prevBinding.url ?? undefined) === (input.url ?? undefined) &&
        sameDocument;

      if (sameBinding && !urlDrifted && this.deps.hasPanelSession(popupTabId)) {
        await this.focusWindow(existing.window);
        return;
      }

      this.deps.onBeforeRebind?.(popupTabId, prevBinding?.sourceTabId ?? -1);
      const bindRevision = input.page
        ? await this.deps.fallbacks.revision(input.sourceTabId)
        : revision;
      await this.deps.fallbacks.bind(
        popupTabId,
        input.sourceTabId,
        bindRevision,
        input.url,
        input.page && {
          documentId: input.page.documentId,
          revision: input.page.revision,
        },
        input.openedFromBrowser,
      );
      if (urlDrifted) {
        await this.deps.tabs.update(popupTabId, { url: fallbackUrl });
      } else {
        await this.deps.tabs.reload(popupTabId);
      }
      await this.focusWindow(existing.window);
      return;
    }

    const [anchor, workAreas] = await Promise.all([
      this.resolveAnchorWindow(input.sourceWindowId),
      this.readDisplays(),
    ]);
    const bounds = computeTopRightBounds(anchor, {
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
      workAreas,
    });

    let created: chrome.windows.Window | undefined;
    if (bounds.left !== undefined && bounds.top !== undefined) {
      try {
        created = await this.deps.windows.create({
          url: fallbackUrl,
          type: "popup",
          width: bounds.width,
          height: bounds.height,
          left: bounds.left,
          top: bounds.top,
        });
      } catch {
        created = await this.deps.windows.create({
          url: fallbackUrl,
          type: "popup",
          width: POPUP_WIDTH,
          height: POPUP_HEIGHT,
        });
      }
    } else {
      created = await this.deps.windows.create({
        url: fallbackUrl,
        type: "popup",
        width: POPUP_WIDTH,
        height: POPUP_HEIGHT,
      });
    }

    this.activeWindowId = created?.id ?? null;
    const targetTabId = created?.tabs?.[0]?.id;
    this.activeTabId = targetTabId ?? null;
    if (targetTabId !== undefined) {
      this.managedTabIds.add(targetTabId);
      const bindRevision = input.page
        ? await this.deps.fallbacks.revision(input.sourceTabId)
        : revision;
      await this.deps.fallbacks.bind(
        targetTabId,
        input.sourceTabId,
        bindRevision,
        input.url,
        input.page && {
          documentId: input.page.documentId,
          revision: input.page.revision,
        },
        input.openedFromBrowser,
      );
    }
  }
}
