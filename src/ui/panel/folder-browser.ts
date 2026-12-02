import { t } from "../../i18n/index";
import { rpc } from "../rpc";
import { icon } from "../icons";
import type { Folder, Hit } from "../../contracts/domain";

export type FolderOption = { id: string; title: string; path: string };

export type BrowserView =
  | { kind: "recent" }
  | { kind: "search" }
  | { kind: "tree"; parentId: string | null; count: number };

export type FolderBrowserDeps = {
  getSessionId: () => string;
  isBusy: () => boolean;
  getSelectedId: () => string | null;
  getRecentFolders: () => Folder[];
  setRecentFolders: (folders: Folder[]) => void;
  getPinnedFolders: () => Folder[];
  setPinnedFolders: (folders: Folder[]) => void;
  getRecommendedIds: () => ReadonlySet<string>;
  onSelectFolder: (folder: FolderOption) => void;
  onCreateFolder: (title: string) => Promise<void>;
  onReload: () => void;
  onRetryConnect: () => void;
  onNewTitleInput: () => void;
  onSearchInput?: () => void;
  onError: (error: unknown) => void;
};

const SEARCH_DEBOUNCE_MS = 80;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
) {
  const n = document.createElement(tag);
  n.className = className;
  n.textContent = text;
  return n;
}

function button(text: string, action: () => void, className = "") {
  const b = el("button", className, text);
  b.type = "button";
  b.addEventListener("click", action);
  return b;
}

export function createFolderBrowser(deps: FolderBrowserDeps) {
  let queryId = 0;
  let pinSeq = 0;
  let treeTrail: { id: string; title: string }[] = [];
  let view: BrowserView = { kind: "recent" };
  let searchComposing = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let activeFindPromise: Promise<void> | undefined;
  let disposed = false;

  function clearSearchTimer() {
    if (searchTimer !== undefined) {
      clearTimeout(searchTimer);
      searchTimer = undefined;
    }
  }

  const searchWrap = el("div", "search-wrap");
  const search = el("input", "search");
  search.placeholder = t("搜索目录、路径或拼音…");
  search.setAttribute("aria-label", t("搜索目录"));
  search.maxLength = 256;

  const searchClear = button(
    "",
    () => clearSearch(true),
    "quiet icon-btn search-clear",
  );
  searchClear.append(icon("x", 14));
  searchClear.setAttribute("aria-label", t("清空搜索"));
  searchClear.title = t("清空搜索");
  searchClear.hidden = true;

  function syncSearchClear() {
    searchClear.hidden = !search.value.length;
  }

  searchWrap.append(icon("search", 15, "search-icon"), search, searchClear);

  const tools = el("div", "toolbar");
  const breadcrumbs = el("nav", "breadcrumbs");
  const pinnedHeading = el("h2", "pinned-heading", t("置顶目录"));
  const pinnedList = el("div", "results pinned-results");
  const resultHeading = el("h2", "results-heading", t("最近使用"));
  const results = el("div", "results");

  breadcrumbs.setAttribute("aria-label", t("目录路径"));
  breadcrumbs.hidden = true;
  pinnedHeading.hidden = true;
  pinnedList.hidden = true;
  resultHeading.hidden = true;

  const retry = button(t("重新连接"), deps.onRetryConnect, "toolbar-retry-btn");
  retry.hidden = true;

  tools.append(
    button(t("浏览目录树"), () => {
      treeTrail = [];
      void browse(null);
    }),
    button(t("刷新"), deps.onReload, "quiet"),
    retry,
  );

  const newFolder = el("details", "new-folder");
  const newTitle = el("input");
  newTitle.placeholder = t("新目录名称");
  newTitle.setAttribute("aria-label", t("新目录名称"));
  newTitle.maxLength = 4096;
  newTitle.addEventListener("input", () => deps.onNewTitleInput());
  newFolder.append(
    el("summary", "", t("＋ 在所选目录中新建")),
    newTitle,
    button(t("创建并选中"), () => void deps.onCreateFolder(newTitle.value)),
  );

  function pinnedIdSet() {
    return new Set(deps.getPinnedFolders().map((f) => f.id));
  }

  function resultRow(f: FolderOption) {
    const b = button("", () => deps.onSelectFolder(f), "result");
    b.dataset.folderId = f.id;
    const isSelected = deps.getSelectedId() === f.id;
    b.classList.toggle("selected", isSelected);
    b.setAttribute("aria-pressed", String(isSelected));
    const folderBadge = el("span", "folder-icon");
    folderBadge.append(icon("folder", 15));
    const copy = el("span", "result-copy");
    copy.append(el("span", "name", f.title), el("span", "path", f.path));
    b.append(folderBadge, copy);
    return b;
  }

  function pinToggleButton(f: FolderOption) {
    const pinnedIds = pinnedIdSet();
    const isPinned = pinnedIds.has(f.id);
    const pin = button(
      "",
      () => void togglePin(f.id, !pinnedIdSet().has(f.id)),
      isPinned ? "quiet icon-btn pin-btn is-pinned" : "quiet icon-btn pin-btn",
    );
    pin.dataset.pinFolderId = f.id;
    pin.dataset.pinFolderTitle = f.title;
    pin.setAttribute("aria-pressed", String(isPinned));
    const label = isPinned
      ? t("取消置顶 {0}", f.title)
      : t("置顶目录 {0}", f.title);
    pin.setAttribute("aria-label", label);
    pin.title = label;
    pin.append(icon("pin", 13));
    return pin;
  }

  function folderRow(f: FolderOption) {
    const wrap = el("div", "folder-row");
    wrap.append(resultRow(f), pinToggleButton(f));
    return wrap;
  }

  function syncPinButtons() {
    const pinnedIds = pinnedIdSet();
    for (const container of [pinnedList, results]) {
      for (const btn of container.querySelectorAll<HTMLButtonElement>(
        "button.pin-btn",
      )) {
        const id = btn.dataset.pinFolderId ?? "";
        const title = btn.dataset.pinFolderTitle ?? "";
        const isPinned = pinnedIds.has(id);
        btn.classList.toggle("is-pinned", isPinned);
        btn.setAttribute("aria-pressed", String(isPinned));
        const label = isPinned
          ? t("取消置顶 {0}", title)
          : t("置顶目录 {0}", title);
        btn.setAttribute("aria-label", label);
        btn.title = label;
      }
    }
  }

  function renderPinned() {
    const pinnedFolders = deps.getPinnedFolders();
    const show = view.kind === "recent" && pinnedFolders.length > 0;
    pinnedHeading.hidden = !show;
    pinnedList.hidden = !show;
    pinnedList.replaceChildren(...(show ? pinnedFolders.map(folderRow) : []));
  }

  async function togglePin(folderId: string, pinned: boolean) {
    const sessionId = deps.getSessionId();
    if (disposed || deps.isBusy() || !sessionId) return;
    const req = ++pinSeq;
    try {
      const updated = await rpc<Folder[]>({
        type: "pin-folder",
        sessionId,
        folderId,
        pinned,
      });
      if (disposed || req !== pinSeq || deps.getSessionId() !== sessionId)
        return;
      deps.setPinnedFolders(updated ?? []);
      renderPinned();
      syncPinButtons();
      if (view.kind === "recent") showRecent();
    } catch (error) {
      if (!disposed && req === pinSeq) deps.onError(error);
    }
  }

  function renderBreadcrumbs() {
    if (view.kind !== "tree") {
      breadcrumbs.hidden = true;
      breadcrumbs.replaceChildren();
      return;
    }
    breadcrumbs.hidden = false;
    breadcrumbs.replaceChildren();
    const rootCrumb = button(
      t("根目录"),
      () => {
        treeTrail = [];
        void browse(null);
      },
      treeTrail.length ? "crumb-btn" : "crumb-btn is-current",
    );
    breadcrumbs.append(rootCrumb);
    treeTrail.forEach((node, idx) => {
      breadcrumbs.append(el("span", "crumb-sep", "/"));
      const isLast = idx === treeTrail.length - 1;
      breadcrumbs.append(
        button(
          node.title,
          () => {
            treeTrail = treeTrail.slice(0, idx + 1);
            void browse(node.id);
          },
          isLast ? "crumb-btn is-current" : "crumb-btn",
        ),
      );
    });
  }

  function showRecent() {
    breadcrumbs.hidden = true;
    renderPinned();
    const allRecent = deps.getRecentFolders();
    const recommendedIds = deps.getRecommendedIds();
    const pinnedIds = pinnedIdSet();
    const deduped = allRecent.filter(
      (f) => !recommendedIds.has(f.id) && !pinnedIds.has(f.id),
    );
    resultHeading.textContent = t("最近使用");
    resultHeading.hidden = !deduped.length;
    results.replaceChildren(...deduped.map(folderRow));
    if (!allRecent.length && !recommendedIds.size && !pinnedIds.size)
      results.append(el("div", "empty", t("输入关键词，或浏览现有目录树")));
  }

  async function refreshRecent() {
    clearSearchTimer();
    view = { kind: "recent" };
    const request = ++queryId;
    const sessionId = deps.getSessionId();
    if (!sessionId || disposed) return;
    try {
      const folders = await rpc<Folder[]>({
        type: "recent-folders",
        sessionId,
      });
      if (disposed || request !== queryId) return;
      deps.setRecentFolders(folders);
      showRecent();
    } catch (error) {
      if (!disposed && request === queryId) deps.onError(error);
    }
  }

  function find(): Promise<void> {
    const run = (async () => {
      const request = ++queryId;
      const sessionId = deps.getSessionId();
      if (!sessionId || disposed) return;
      const q = search.value.trim();
      if (!q) {
        await refreshRecent();
        return;
      }
      view = { kind: "search" };
      breadcrumbs.hidden = true;
      renderPinned();
      try {
        const hits = await rpc<Hit[]>({ type: "search", sessionId, query: q });
        if (disposed || request !== queryId) return;
        resultHeading.textContent = t("搜索结果");
        resultHeading.hidden = false;
        results.replaceChildren(
          ...hits.map((f) =>
            folderRow({ id: f.folderId, title: f.title, path: f.path }),
          ),
        );
        if (!hits.length)
          results.append(el("div", "empty", t("没有匹配目录，试试路径或拼音")));
      } catch (error) {
        if (!disposed && request === queryId) deps.onError(error);
      }
    })().finally(() => {
      if (activeFindPromise === run) activeFindPromise = undefined;
    });
    activeFindPromise = run;
    return run;
  }

  async function browse(parentId: string | null, count = 50) {
    clearSearchTimer();
    const request = ++queryId;
    const sessionId = deps.getSessionId();
    if (!sessionId || disposed) return;
    view = { kind: "tree", parentId, count };
    search.value = "";
    syncSearchClear();
    renderBreadcrumbs();
    renderPinned();
    try {
      // Rebuild all visible pages so inserts/deletes cannot shift page boundaries.
      const items: (Folder & { hasChildren: boolean })[] = [];
      let more = false;
      for (let offset = 0; offset < count; offset += 50) {
        const data = await rpc<{
          items: (Folder & { hasChildren: boolean })[];
          more: boolean;
        }>({ type: "children", sessionId, parentId, offset });
        if (disposed || request !== queryId) return;
        items.push(...data.items);
        more = data.more;
        if (!more) break;
      }
      resultHeading.textContent = t("目录列表");
      resultHeading.hidden = false;
      results.replaceChildren();
      if (parentId !== null) {
        const backTarget =
          treeTrail.length > 1 ? treeTrail[treeTrail.length - 2]!.id : null;
        const backBtn = button(
          "",
          () => {
            treeTrail = treeTrail.slice(0, -1);
            void browse(backTarget);
          },
          "quiet",
        );
        backBtn.append(
          icon("chevron-left", 14),
          document.createTextNode(
            treeTrail.length > 1 ? t("返回上一级") : t("返回顶层"),
          ),
        );
        results.append(backBtn);
      }
      for (const f of items) {
        const row = el("div", "tree-row");
        row.append(resultRow(f), pinToggleButton(f));
        if (f.hasChildren) {
          const expand = button(
            "",
            () => {
              treeTrail = [...treeTrail, { id: f.id, title: f.title }];
              void browse(f.id);
            },
            "expand",
          );
          expand.append(icon("chevron-right", 15));
          expand.setAttribute("aria-label", t("展开 {0} 的子目录", f.path));
          expand.title = t("浏览子目录");
          row.append(expand);
        }
        results.append(row);
      }
      if (!items.length)
        results.append(el("div", "empty", t("此目录下没有其他可选目录")));
      if (more)
        results.append(
          button(
            t("显示更多"),
            () => void browse(parentId, count + 50),
            "quiet",
          ),
        );
      breadcrumbs.scrollIntoView?.({ block: "nearest" });
    } catch (error) {
      if (!disposed && request === queryId) deps.onError(error);
    }
  }

  function scheduleSearch() {
    clearSearchTimer();
    if (!search.value.trim()) {
      void find();
      return;
    }
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      void find();
    }, SEARCH_DEBOUNCE_MS);
  }

  search.addEventListener("compositionstart", () => {
    searchComposing = true;
    clearSearchTimer();
  });
  search.addEventListener("compositionend", () => {
    searchComposing = false;
    syncSearchClear();
    scheduleSearch();
  });
  search.addEventListener("input", (event) => {
    syncSearchClear();
    deps.onSearchInput?.();
    if (searchComposing || (event as InputEvent).isComposing) return;
    scheduleSearch();
  });

  function clearSearch(focus = false) {
    clearSearchTimer();
    search.value = "";
    syncSearchClear();
    void find();
    if (focus) search.focus();
  }

  async function activateTopSearchResult(
    fallbackRows: HTMLButtonElement[] = [],
  ) {
    if (disposed) return;
    const hadQuery = Boolean(search.value.trim());
    if (searchTimer !== undefined) {
      clearSearchTimer();
      await find();
    } else {
      while (activeFindPromise && !disposed) {
        await activeFindPromise;
      }
    }
    if (disposed) return;
    if (hadQuery && !search.value.trim()) return;
    const searchRows = [
      ...results.querySelectorAll<HTMLButtonElement>("button.result"),
    ];
    const target = hadQuery
      ? searchRows[0]
      : (searchRows[0] ?? fallbackRows[0]);
    target?.click();
  }

  function syncSelection(selectedId: string | null) {
    for (const container of [pinnedList, results]) {
      for (const row of container.querySelectorAll<HTMLButtonElement>(
        "button.result",
      )) {
        const isMatch =
          selectedId !== null && row.dataset.folderId === selectedId;
        row.classList.toggle("selected", isMatch);
        row.setAttribute("aria-pressed", String(isMatch));
      }
    }
  }

  function resetForReload() {
    clearSearchTimer();
    ++queryId;
    treeTrail = [];
    view = { kind: "recent" };
    search.value = "";
    syncSearchClear();
  }

  function handleTreeChanged() {
    if (view.kind === "tree") void browse(view.parentId, view.count);
    else if (view.kind === "search") void find();
    else void refreshRecent();
  }

  function dispose() {
    disposed = true;
    clearSearchTimer();
    ++queryId;
  }

  return {
    searchWrap,
    search,
    tools,
    retry,
    breadcrumbs,
    pinnedHeading,
    pinnedList,
    resultHeading,
    results,
    newFolder,
    newTitle,
    getView: () => view,
    resetForReload,
    syncSelection,
    showRecent,
    refreshRecent,
    find,
    browse,
    clearSearch,
    activateTopSearchResult,
    focusSearch: () => search.focus(),
    openNewFolderWithTitle(title: string) {
      newTitle.value = title;
      newFolder.open = true;
    },
    clearNewFolderInput() {
      newTitle.value = "";
      newFolder.open = false;
    },
    setRetryHidden(hidden: boolean) {
      retry.hidden = hidden;
    },
    handleTreeChanged,
    dispose,
  };
}
