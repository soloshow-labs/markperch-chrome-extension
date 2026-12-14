import { t } from "../i18n/index";
import { mountRecommendations } from "./recommendation-panel";
import { rpc } from "./rpc";
import { icon } from "./icons";
import {
  getTheme,
  nextTheme,
  resolvedTheme,
  saveTheme,
  subscribeTheme,
} from "./theme";
import type {
  PageKey,
  Bookmark,
  BookmarkSnapshot,
  Folder,
  SaveInput,
  SaveFeedback,
  SaveResult,
  CreateFolderResult,
  RemoveBookmarkResult,
  RestoreBookmarkResult,
} from "../contracts/domain";
import { editableSimilarBookmarkUrl } from "../bookmarks/url-clean";
import { createPageCard, type SimilarBookmark } from "./panel/page-card";
import { createFolderBrowser } from "./panel/folder-browser";
import { createFooterBar } from "./panel/footer-bar";
import { attachPanelKeyboard } from "./panel/keyboard";

export { cleanBookmarkTitle } from "./panel/page-card";

type Initial = {
  page: PageKey;
  title: string;
  existing: (Bookmark & { path: string })[];
  similarExisting?: SimilarBookmark[];
  recent: { id: string; title?: string } | null;
  pinnedFolders?: Folder[];
  recentFolders: Folder[];
  folderCount: number;
  recommendationState?: { enabled: boolean; excluded: boolean };
  autoCloseAfterSave?: boolean;
};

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

export function mountPanel(root: HTMLElement) {
  let sessionId = "",
    initial: Initial | null = null,
    selected: { id: string; title: string; path: string } | null = null,
    expected: BookmarkSnapshot | null = null;
  let manuallySelected = false;
  let selectionOrigin: SaveFeedback["selection"] = "existing";
  let pendingFeedback: SaveFeedback | undefined;
  let recommendedIds = new Set<string>();
  let pinnedFolders: Folder[] = [];
  let removeConfirmArmed = false;
  let removeConfirmTimer: ReturnType<typeof setTimeout> | undefined;
  let busy = false,
    reloadVersion = 0,
    selectionQueryId = 0,
    selectionActionVersion = 0,
    operationId = crypto.randomUUID(),
    folderOperationId = crypto.randomUUID();
  let aiActive = false;
  let allowAutoRecommend = false;
  let idleFolderCountShown = false;
  let storageAutoCloseOverride: boolean | undefined;
  let pendingSavedBookmark: {
    operationId: string;
    bookmarkId: string;
    parentId: string;
    title: string;
    url: string;
    path: string;
  } | null = null;

  async function readAutoCloseAfterSave(): Promise<boolean> {
    if (typeof storageAutoCloseOverride === "boolean") {
      return storageAutoCloseOverride;
    }
    if (typeof initial?.autoCloseAfterSave === "boolean") {
      return initial.autoCloseAfterSave;
    }
    try {
      const stored = await chrome.storage?.local?.get?.("settings");
      const val = (
        stored?.settings as { autoCloseAfterSave?: unknown } | undefined
      )?.autoCloseAfterSave;
      if (typeof val === "boolean") return val;
    } catch {
      /* Ignore missing or restricted storage in tests/non-trusted contexts. */
    }
    return true;
  }

  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName !== "local" || !("settings" in changes)) return;
    const next = (
      changes.settings?.newValue as { autoCloseAfterSave?: unknown } | undefined
    )?.autoCloseAfterSave;
    storageAutoCloseOverride = typeof next === "boolean" ? next : true;
    if (initial && typeof initial.autoCloseAfterSave === "boolean") {
      initial.autoCloseAfterSave = storageAutoCloseOverride;
    }
  };
  chrome.storage?.onChanged?.addListener?.(onStorageChanged);

  const shell = el("div", "shell is-fallback"),
    header = el("header", "header"),
    brand = el("div", "brand"),
    brandMark = el("span", "brand-mark");
  brandMark.setAttribute("aria-hidden", "true");
  brandMark.append(icon("bookmark", 13));
  brand.append(
    brandMark,
    document.createTextNode("MarkPerch"),
    el("small", "", t("归签")),
  );

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (removeConfirmTimer) {
      clearTimeout(removeConfirmTimer);
      removeConfirmTimer = undefined;
    }
    footerBar.dispose();
    folderBrowser.dispose();
    keyboardDispose();
    stopThemeSub();
    chrome.storage?.onChanged?.removeListener?.(onStorageChanged);
    chrome.runtime?.onMessage?.removeListener?.(onRuntimeMessage);
    recommendation.close();
  };
  const close = () => {
    cleanup();
    window.close();
  };

  const headerActions = el("div", "header-actions");
  // Keep closeButton first in DOM so `.header button` always targets close; CSS order places it right-most.
  const closeButton = button("", close, "quiet icon-btn panel-close-btn");
  closeButton.append(icon("x", 16));
  closeButton.setAttribute("aria-label", t("关闭收藏面板"));
  closeButton.title = `${t("关闭收藏面板")} (Esc)`;
  const themeButton = button(
    "",
    () => void saveTheme(nextTheme(getTheme())),
    "quiet icon-btn panel-theme-btn",
  );
  function renderThemeButton() {
    const effective = resolvedTheme(getTheme());
    themeButton.replaceChildren(
      icon(effective === "dark" ? "moon" : "sun", 15),
    );
    const label =
      effective === "dark"
        ? t("主题：深色（点击切换）")
        : t("主题：浅色（点击切换）");
    themeButton.title = label;
    themeButton.setAttribute("aria-label", label);
  }
  renderThemeButton();
  const stopThemeSub = subscribeTheme(renderThemeButton);
  const settingsButton = button(
    "",
    () => void chrome.runtime.openOptionsPage?.(),
    "quiet icon-btn panel-settings-btn",
  );
  settingsButton.append(icon("settings", 15));
  settingsButton.setAttribute("aria-label", t("打开归签设置"));
  settingsButton.title = t("打开归签设置");
  headerActions.append(closeButton, themeButton, settingsButton);
  header.append(brand, headerActions);

  const content = el("section", "content");
  const inner = el("div", "content-inner");
  inner.append(el("h1", "sr-only", t("选择收藏目录")));

  function message(text: string, error = false) {
    idleFolderCountShown = false;
    footerBar.message(text, error);
  }

  function showIdleFolderCount(active: boolean) {
    if (!initial) return;
    idleFolderCountShown = true;
    footerBar.message(
      active
        ? t("{0} 个可选目录", initial.folderCount)
        : t("{0} 个可选目录 · 本地收藏无需模型配置", initial.folderCount),
    );
  }

  function absorbPendingSave() {
    if (!pendingSavedBookmark) return;
    const saved = pendingSavedBookmark;
    pendingSavedBookmark = null;
    footerBar.cancelToast();
    expected = Object.freeze({
      id: saved.bookmarkId,
      parentId: saved.parentId,
      title: saved.title,
      url: saved.url,
    });
    if (initial) {
      const idx = initial.existing.findIndex(
        (item) => item.id === saved.bookmarkId,
      );
      const updatedItem = {
        id: saved.bookmarkId,
        parentId: saved.parentId,
        title: saved.title,
        url: saved.url,
        index: idx >= 0 ? initial.existing[idx]!.index : 0,
        path: saved.path,
      };
      if (idx >= 0) initial.existing[idx] = updatedItem;
      else if (saved.url === initial.page.url)
        initial.existing.push(updatedItem);
      footerBar.setRemoveVisible(saved.url === initial.page.url);
    }
    footerBar.setSaveLabel(t("确认修改"));
    footerBar.showReceipt({ id: saved.operationId, title: saved.title });
  }

  function dirty() {
    absorbPendingSave();
    operationId = crypto.randomUUID();
    pendingFeedback = undefined;
  }

  function showError(error: unknown) {
    folderBrowser.setRetryHidden(false);
    message(error instanceof Error ? t(error.message) : t("操作未完成"), true);
  }

  const pageCard = createPageCard({
    onDirty: dirty,
    onJumpSimilar: (item) => {
      if (!item.parentId) return;
      const folderTitle = item.path.split(" / ").pop() ?? item.path;
      choose({
        id: item.parentId,
        title: folderTitle,
        path: item.path,
      });
    },
    onEditSimilar: (item) => void editSimilar(item),
    onEditExisting: (bookmarkId) => void edit(bookmarkId),
  });

  const folderBrowser = createFolderBrowser({
    getSessionId: () => sessionId,
    isBusy: () => busy,
    getSelectedId: () => selected?.id ?? null,
    getRecentFolders: () => initial?.recentFolders ?? [],
    setRecentFolders: (folders) => {
      if (initial) initial.recentFolders = folders;
    },
    getPinnedFolders: () => pinnedFolders,
    setPinnedFolders: (folders) => {
      pinnedFolders = folders;
    },
    getRecommendedIds: () => recommendedIds,
    onSelectFolder: (f) => choose(f),
    onCreateFolder: (titleText) => createFolder(titleText),
    onReload: () => void reload({ force: true, autoRecommend: true }),
    onRetryConnect: () => void connect(true),
    onNewTitleInput: () => {
      absorbPendingSave();
      folderOperationId = crypto.randomUUID();
    },
    onSearchInput: () => absorbPendingSave(),
    onError: showError,
  });

  const ai = el("section", "recommendation-card");
  const recommendation = mountRecommendations(
    ai,
    (folder, automatic) => {
      if (
        busy ||
        (automatic &&
          (manuallySelected || expected || initial?.existing.length))
      )
        return;
      choose(folder, !automatic);
    },
    () => {
      if (!manuallySelected && !expected) clearSelection();
    },
    (sf) => {
      if (busy) return;
      choose({ id: sf.parentId, title: sf.parentPath, path: sf.parentPath });
      folderBrowser.openNewFolderWithTitle(sf.title);
      void createFolder(sf.title);
    },
    (ids) => {
      recommendedIds = new Set(ids);
      if (folderBrowser.getView().kind === "recent" && initial)
        folderBrowser.showRecent();
    },
    (active) => {
      aiActive = active;
      if (
        idleFolderCountShown &&
        initial &&
        !initial.existing.length &&
        !expected
      ) {
        showIdleFolderCount(active);
      }
    },
  );

  inner.append(
    pageCard.card,
    pageCard.similarNotice,
    pageCard.existing,
    ai,
    folderBrowser.searchWrap,
    folderBrowser.tools,
    folderBrowser.breadcrumbs,
    folderBrowser.pinnedHeading,
    folderBrowser.pinnedList,
    folderBrowser.resultHeading,
    folderBrowser.results,
    folderBrowser.newFolder,
  );
  content.append(inner);

  const footerBar = createFooterBar({
    onSave: () => void saveCurrent(),
    onRemoveClick: () => void handleRemoveClick(),
    onUndo: (opId) => void undo(opId),
    onStayOpen: (opId, savedTitle) => {
      pendingSavedBookmark = null;
      void (async () => {
        const ok = await reload();
        if (cleanedUp || !ok) return;
        footerBar.showReceipt({ id: opId, title: savedTitle });
        message(t("已保存，可撤销最近操作"));
      })();
    },
    onRestoreRemoved: (removalId) => void restoreRemoved(removalId),
    onAutoCloseTimeout: close,
  });

  function disarmRemove() {
    removeConfirmArmed = false;
    if (removeConfirmTimer) {
      clearTimeout(removeConfirmTimer);
      removeConfirmTimer = undefined;
    }
    footerBar.setRemoveArmed(false);
  }

  shell.append(header, content, footerBar.footer);
  root.append(shell);

  function choose(
    f: { id: string; title: string; path: string },
    manual = true,
  ) {
    if (manual) manuallySelected = true;
    selectionOrigin = manual ? "manual" : "automatic";
    ++selectionQueryId;
    ++selectionActionVersion;
    selected = f;
    recommendation.setSelected(f.id);
    folderBrowser.syncSelection(f.id);
    folderOperationId = crypto.randomUUID();
    dirty();
    footerBar.setSelected(f);
    footerBar.setSaveDisabled(busy || !initial);
  }

  function clearSelection(text = t("尚未选择目录")) {
    ++selectionQueryId;
    ++selectionActionVersion;
    selected = null;
    recommendation.setSelected("");
    folderBrowser.syncSelection(null);
    footerBar.setSaveDisabled(true);
    footerBar.clearSelection(text);
  }

  function loading(value: boolean) {
    busy = value;
    for (const field of shell.querySelectorAll<
      HTMLInputElement | HTMLButtonElement
    >("input,button"))
      field.disabled = value;
    closeButton.disabled = false;
    themeButton.disabled = false;
    settingsButton.disabled = false;
    footerBar.setSaveDisabled(value || !selected || !initial);
    recommendation.setBusy(value);
  }

  async function edit(bookmarkId: string) {
    if (cleanedUp || !sessionId) return;
    pendingSavedBookmark = null;
    footerBar.cancelToast();
    const version = reloadVersion;
    const actionVersion = ++selectionActionVersion;
    try {
      const record = await rpc<{
        expected: BookmarkSnapshot;
        folder: Folder | null;
      }>({ type: "edit", sessionId, bookmarkId });
      if (
        cleanedUp ||
        version !== reloadVersion ||
        actionVersion !== selectionActionVersion
      ) {
        return;
      }
      expected = Object.freeze(record.expected);
      disarmRemove();
      footerBar.setRemoveVisible(
        !initial || record.expected.url === initial.page.url,
      );
      pageCard.setTitle(record.expected.title);
      if (initial) {
        pageCard.setPage(initial.page.url, record.expected.url);
      }
      dirty();
      if (record.folder) {
        choose(record.folder, false);
        selectionOrigin = "existing";
      }
      footerBar.setSaveLabel(t("确认修改"));
      message(t("已收藏：确认后修改这条书签"));
    } catch (error) {
      if (
        !cleanedUp &&
        version === reloadVersion &&
        actionVersion === selectionActionVersion
      ) {
        showError(error);
      }
    }
  }

  async function editSimilar(item: SimilarBookmark) {
    if (cleanedUp || busy || !sessionId || !initial) return;
    const alignedUrl = editableSimilarBookmarkUrl(initial.page.url, item.url);
    if (!alignedUrl) return;
    pendingSavedBookmark = null;
    footerBar.cancelToast();
    const version = reloadVersion;
    const actionVersion = ++selectionActionVersion;
    let resolvedFolder: Folder | null = null;
    if (item.parentId) {
      try {
        resolvedFolder = await rpc<Folder | null>({
          type: "folder",
          sessionId,
          folderId: item.parentId,
        });
      } catch {
        resolvedFolder = null;
      }
    }
    if (
      cleanedUp ||
      version !== reloadVersion ||
      actionVersion !== selectionActionVersion ||
      !initial
    ) {
      return;
    }
    const folderTarget =
      resolvedFolder ??
      (item.parentId
        ? {
            id: item.parentId,
            title: item.path.split(" / ").pop() ?? item.path,
            path: item.path,
          }
        : null);
    expected = Object.freeze({
      id: item.id,
      parentId: item.parentId,
      title: item.title,
      url: item.url,
    });
    disarmRemove();
    footerBar.setRemoveVisible(item.url === initial.page.url);
    pageCard.setTitle(item.title);
    pageCard.setPage(
      initial.page.url,
      alignedUrl,
      item.url !== initial.page.url,
    );
    dirty();
    if (folderTarget) {
      choose(folderTarget, false);
      selectionOrigin = "existing";
    }
    footerBar.setSaveLabel(t("确认修改"));
    message(t("已收藏：确认后修改这条书签"));
  }

  async function reload({
    preserve = false,
    force = false,
    autoRecommend = false,
    waitStartedAt = performance.now(),
  } = {}): Promise<boolean> {
    if (cleanedUp || !sessionId) return false;
    pendingSavedBookmark = null;
    footerBar.cancelToast();
    const version = ++reloadVersion;
    ++selectionActionVersion;
    const draft =
      preserve && initial
        ? {
            page: initial.page,
            selected,
            expected,
            title: pageCard.getTitle(),
            saveUrl: pageCard.getSaveUrl(),
            operationId,
            selectionOrigin,
            manuallySelected,
            pendingFeedback,
          }
        : null;
    recommendation.close();
    folderBrowser.resetForReload();
    loading(true);
    try {
      initial = await rpc<Initial>({
        type: force ? "refresh" : "init",
        sessionId,
      });
      if (cleanedUp || version !== reloadVersion) return false;
      folderBrowser.setRetryHidden(true);
      pageCard.setTitle(initial.title);
      pageCard.setPage(initial.page.url, initial.page.url);
      selected = null;
      expected = null;
      disarmRemove();
      footerBar.setRemoveVisible(false);
      pinnedFolders = initial.pinnedFolders ?? [];
      const restoring = Boolean(
        draft && JSON.stringify(draft.page) === JSON.stringify(initial.page),
      );
      if (!restoring) manuallySelected = false;
      footerBar.clearSelection();
      pageCard.renderExisting([]);
      const similarList = initial.similarExisting ?? [];
      pageCard.renderSimilar(!initial.existing.length ? similarList : []);
      footerBar.setSaveLabel(t("确认收藏"));
      dirty();
      aiActive = Boolean(
        initial.recommendationState?.enabled &&
        !initial.recommendationState?.excluded,
      );
      if (initial.existing.length === 1 && !restoring) {
        await edit(initial.existing[0]!.id);
        if (cleanedUp || version !== reloadVersion) return false;
      } else if (initial.existing.length > 1) {
        message(t("存在多条收藏，请先选择要修改的记录"));
        pageCard.renderExisting(initial.existing);
      } else {
        showIdleFolderCount(aiActive);
      }
      if (draft && restoring) {
        clearSelection();
        pageCard.setTitle(draft.title);
        pageCard.setPage(
          initial.page.url,
          draft.saveUrl,
          Boolean(draft.expected && draft.expected.url !== initial.page.url),
        );
        expected = draft.expected;
        footerBar.setRemoveVisible(
          Boolean(expected && expected.url === initial.page.url),
        );
        operationId = draft.operationId;
        if (expected) footerBar.setSaveLabel(t("确认修改"));
        if (draft.selected) {
          const current = await rpc<Folder | null>({
            type: "folder",
            sessionId,
            folderId: draft.selected.id,
          });
          if (cleanedUp || version !== reloadVersion) return false;
          if (current) {
            choose(current);
            operationId = draft.operationId;
          } else {
            clearSelection(t("原目录已不可用，请重新选择"));
            message(t("原目录已不可用，请重新选择"), true);
          }
        }
        selectionOrigin = draft.selectionOrigin;
        manuallySelected = draft.manuallySelected;
        pendingFeedback = draft.pendingFeedback;
      }
      folderBrowser.showRecent();
      footerBar.showReceipt(initial.recent);
      loading(false);
      if (!document.activeElement || document.activeElement === document.body)
        folderBrowser.focusSearch();
      void recommendation.connect(
        sessionId,
        allowAutoRecommend && autoRecommend ? waitStartedAt : undefined,
        initial.recommendationState,
        !allowAutoRecommend,
      );
      return true;
    } catch (error) {
      if (!cleanedUp && version === reloadVersion) showError(error);
      return false;
    } finally {
      if (!cleanedUp && version === reloadVersion) loading(false);
    }
  }

  async function saveCurrent() {
    if (cleanedUp || busy || !selected || !initial) return;
    absorbPendingSave();
    if (initial.existing.length > 1 && !expected) {
      message(t("请先选择要修改的已有书签"), true);
      return;
    }
    // Freeze with the operation ID: a retry must not change journal intent.
    const shownRecommendation = recommendation.snapshot();
    pendingFeedback ??= {
      version: 1,
      selection: selectionOrigin,
      ...(shownRecommendation ? { recommendation: shownRecommendation } : {}),
    };
    recommendation.close();
    loading(true);
    try {
      const savedTitle = pageCard.getTitle();
      const savedFolderPath = selected.path;
      const input: SaveInput = {
        operationId,
        sessionId,
        page: initial.page,
        folderId: selected.id,
        title: savedTitle,
        url: pageCard.getSaveUrl() || initial.page.url,
        target: expected ? { kind: "edit", expected } : { kind: "create" },
        feedback: pendingFeedback,
      };
      const result = await rpc<SaveResult>({ type: "save", input });
      if (cleanedUp) return;
      if (result.kind === "saved") {
        const autoClose = await readAutoCloseAfterSave();
        if (cleanedUp) return;
        if (autoClose) {
          pendingSavedBookmark = {
            operationId: result.operationId,
            bookmarkId: result.bookmarkId,
            parentId: input.folderId,
            title: input.title,
            url: input.url,
            path: savedFolderPath,
          };
          message(t("已保存，可撤销最近操作"));
          footerBar.startAutoCloseToast(result.operationId, savedTitle);
        } else {
          footerBar.showReceipt({ id: result.operationId, title: savedTitle });
          message(t("已保存，可撤销最近操作"));
          const ok = await reload();
          if (cleanedUp || !ok) return;
          message(t("已保存，可撤销最近操作"));
        }
      } else
        message(
          result.kind === "uncertain"
            ? t("结果待核对：请在 Chrome 书签中确认，切勿反复创建。")
            : result.kind === "conflict"
              ? t("书签已变化或已存在，请刷新后重新确认。")
              : result.kind === "invalid-target"
                ? t("目标目录已不存在或不可写，请重新选择。")
                : t("保存未完成，请刷新后重试。"),
          true,
        );
    } catch (error) {
      if (!cleanedUp) showError(error);
    } finally {
      if (!cleanedUp) loading(false);
    }
  }

  async function createFolder(titleText = folderBrowser.newTitle.value) {
    if (cleanedUp || busy) return;
    absorbPendingSave();
    const trimmed = titleText.trim();
    if (!trimmed) return;
    if (!selected) {
      message(t("请先选择父目录"), true);
      return;
    }
    loading(true);
    try {
      const result = await rpc<CreateFolderResult>({
        type: "create-folder",
        input: {
          operationId: folderOperationId,
          sessionId,
          parentId: selected.id,
          title: trimmed,
        },
      });
      if (cleanedUp) return;
      if (result.kind === "created") {
        choose(result.folder);
        folderBrowser.clearNewFolderInput();
        folderOperationId = crypto.randomUUID();
        message(t("目录已创建，确认收藏后才保存网页"));
      } else
        message(
          result.kind === "uncertain"
            ? t("创建结果待核对，请刷新目录树查看。")
            : t("未创建：请检查父目录或是否已有同名目录。"),
          true,
        );
    } catch (error) {
      if (!cleanedUp) showError(error);
    } finally {
      if (!cleanedUp) loading(false);
    }
  }

  async function undo(saveOperationId: string) {
    if (cleanedUp || busy) return;
    pendingSavedBookmark = null;
    footerBar.cancelToast();
    loading(true);
    try {
      const result = await rpc<string>({
        type: "undo",
        sessionId,
        saveOperationId,
      });
      if (cleanedUp) return;
      message(
        result === "done"
          ? t("已撤销收藏")
          : result === "conflict"
            ? t("书签已被修改，未覆盖外部变更。")
            : result === "uncertain"
              ? t("撤销结果待核对，暂不重复执行。")
              : t("当前无法撤销"),
        result !== "done",
      );
      if (result === "done") {
        const ok = await reload();
        if (cleanedUp || !ok) return;
        message(t("已撤销收藏"));
      }
    } catch (error) {
      if (!cleanedUp) showError(error);
    } finally {
      if (!cleanedUp) loading(false);
    }
  }

  async function restoreRemoved(removalId: string) {
    if (cleanedUp || busy || !initial) return;
    pendingSavedBookmark = null;
    loading(true);
    try {
      const result = await rpc<RestoreBookmarkResult>({
        type: "restore-bookmark",
        input: {
          sessionId,
          page: initial.page,
          removalId,
        },
      });
      if (cleanedUp) return;
      if (result.kind === "restored") {
        const ok = await reload();
        if (cleanedUp || !ok) return;
        message(t("已恢复书签"));
      } else if (result.kind === "invalid-target") {
        message(t("目标目录已不存在或不可写，请重新选择。"), true);
      } else if (result.kind === "stale-page") {
        message(t("页面已改变，请重新打开面板"), true);
      } else {
        message(t("恢复未完成，请刷新后重试。"), true);
      }
    } catch (error) {
      if (!cleanedUp) showError(error);
    } finally {
      if (!cleanedUp) loading(false);
    }
  }

  async function handleRemoveClick() {
    if (cleanedUp || busy || !expected || !initial) return;
    pendingSavedBookmark = null;
    footerBar.cancelToast();
    if (!removeConfirmArmed) {
      removeConfirmArmed = true;
      footerBar.setRemoveArmed(true);
      removeConfirmTimer = setTimeout(disarmRemove, 4000);
      return;
    }
    const targetExpected = expected;
    disarmRemove();
    loading(true);
    try {
      const result = await rpc<RemoveBookmarkResult>({
        type: "remove-bookmark",
        input: {
          sessionId,
          page: initial.page,
          expected: targetExpected,
        },
      });
      if (cleanedUp) return;
      if (result.kind === "removed") {
        expected = null;
        footerBar.setRemoveVisible(false);
        initial.existing = initial.existing.filter(
          (item) => item.id !== result.removed.id,
        );
        dirty();
        footerBar.showRemovedReceipt(result.removed.title, result.removalId);
        if (initial.existing.length === 1) {
          pageCard.renderExisting([]);
          await edit(initial.existing[0]!.id);
          if (cleanedUp) return;
          message(t("已移除书签，可立即恢复"));
        } else if (initial.existing.length > 1) {
          pageCard.renderExisting(initial.existing);
          footerBar.setSaveLabel(t("确认修改"));
          message(t("已移除书签，可立即恢复"));
        } else {
          pageCard.renderExisting([]);
          footerBar.setSaveLabel(t("确认收藏"));
          message(t("已移除书签，可立即恢复"));
        }
      } else {
        message(
          result.kind === "conflict"
            ? t("书签已被外部修改或已删除，请刷新后查看。")
            : result.kind === "stale-page"
              ? t("页面已改变，请重新打开面板")
              : t("移除未完成，请刷新后重试。"),
          true,
        );
      }
    } catch (error) {
      if (!cleanedUp) showError(error);
    } finally {
      if (!cleanedUp) loading(false);
    }
  }

  const keyboardDispose = attachPanelKeyboard({
    shell,
    searchInput: folderBrowser.search,
    newTitleInput: folderBrowser.newTitle,
    aiRoot: ai,
    pinnedList: folderBrowser.pinnedList,
    results: folderBrowser.results,
    onClose: close,
    onSave: () => void saveCurrent(),
    onCreateFolder: () => void createFolder(),
    onClearSearch: () => folderBrowser.clearSearch(),
    onSearchEnter: () => {
      const fallbackRows = [
        ...ai.querySelectorAll<HTMLButtonElement>(
          ".recommendation-results button.result:not(.suggested-folder)",
        ),
        ...folderBrowser.pinnedList.querySelectorAll<HTMLButtonElement>(
          "button.result",
        ),
      ];
      void folderBrowser.activateTopSearchResult(fallbackRows);
    },
    onSelectRecommendationSlot: (index) => recommendation.selectByIndex(index),
  });

  async function start(grant: string, rebound: boolean, waitStartedAt: number) {
    if (cleanedUp) return;
    try {
      const auth = await rpc<{ sessionId: string }>({ type: "redeem", grant });
      if (cleanedUp) return;
      sessionId = auth.sessionId;
      if (rebound) {
        initial = null;
        expected = null;
        manuallySelected = false;
        pendingFeedback = undefined;
        recommendedIds = new Set();
        operationId = crypto.randomUUID();
        folderOperationId = crypto.randomUUID();
        disarmRemove();
        footerBar.setRemoveVisible(false);
        clearSelection();
        recommendation.invalidate();
      }
      await reload({
        preserve: !rebound && initial !== null,
        autoRecommend: rebound || initial === null,
        waitStartedAt,
      });
    } catch (error) {
      if (cleanedUp) return;
      loading(false);
      showError(error);
    }
  }

  async function connect(rebind = false, waitStartedAt = performance.now()) {
    if (cleanedUp) return;
    message(t("连接收藏页面…"));
    loading(true);
    for (let attempt = 0; attempt < 4; attempt++) {
      if (cleanedUp) return;
      try {
        const auth = await rpc<{
          grant?: string;
          needsPermission?: boolean;
          rebound?: boolean;
          autoRecommend?: boolean;
        }>(
          rebind
            ? { type: "fallback-grant", rebind: true }
            : { type: "fallback-grant" },
        );
        if (cleanedUp) return;
        if (auth.needsPermission) {
          loading(true);
          message(t("此页面需要额外授权，才能读取标题和网址。"));
          const info = el("div", "permission-card");
          info.append(
            el("h2", "", t("允许收藏受限页面")),
            el(
              "p",
              "",
              t(
                "Chrome 需要标签页权限才能提供此页面的标题和网址。该权限可以读取所有标签页的标题和网址；归签仅在你主动收藏时使用，不读取正文。",
              ),
            ),
          );
          const grant = button(
            t("授权并继续"),
            () => {
              grant.disabled = true;
              // Must be called directly from the button's user gesture, before any await.
              void chrome.permissions
                .request({ permissions: ["tabs"] })
                .then(async (allowed) => {
                  if (cleanedUp) return;
                  if (allowed) {
                    info.remove();
                    await connect(rebind);
                  } else {
                    message(
                      t(
                        "未获得权限，暂时无法收藏此页面。你可以重新授权，或继续收藏普通网页。",
                      ),
                    );
                    grant.disabled = false;
                  }
                })
                .catch(() => {
                  if (cleanedUp) return;
                  message(t("授权未完成，请重试。"), true);
                  grant.disabled = false;
                });
            },
            "primary",
          );
          info.append(grant);
          inner.querySelector(".permission-card")?.remove();
          inner.prepend(info);
          footerBar.setSaveDisabled(true);
          return;
        }
        if (!auth.grant) throw Error(t("会话未建立"));
        allowAutoRecommend = auth.autoRecommend === true;
        await start(auth.grant, auth.rebound === true, waitStartedAt);
        return;
      } catch (error) {
        if (cleanedUp) return;
        if (attempt === 3) {
          loading(false);
          showError(error);
        } else {
          await new Promise((resolve) => setTimeout(resolve, 150));
          if (cleanedUp) return;
        }
      }
    }
  }

  const onRuntimeMessage = (
    event: { type?: string } | undefined,
    sender: chrome.runtime.MessageSender,
  ) => {
    if (cleanedUp) return false;
    if (
      sender.id === chrome.runtime.id &&
      event?.type === "recommendation-invalidated" &&
      sessionId
    ) {
      recommendation.invalidate();
      void recommendation.connect(
        sessionId,
        undefined,
        undefined,
        !allowAutoRecommend,
      );
    }
    if (
      sender.id === chrome.runtime.id &&
      event?.type === "tree-changed" &&
      sessionId
    ) {
      recommendation.invalidate();
      const previous = selected;
      const selectionRequest = ++selectionQueryId;
      if (previous)
        void rpc<Folder | null>({
          type: "folder",
          sessionId,
          folderId: previous.id,
        })
          .then((folder) => {
            if (
              cleanedUp ||
              selectionRequest !== selectionQueryId ||
              selected !== previous
            )
              return;
            if (!folder) {
              selected = null;
              footerBar.setSaveDisabled(true);
              footerBar.clearSelection(t("原目录已不可用，请重新选择"));
            } else {
              selected = folder;
              footerBar.setSelected(folder);
            }
          })
          .catch(() => {});
      folderBrowser.handleTreeChanged();
    }
    return false;
  };
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  window.addEventListener("pagehide", cleanup, { once: true });

  footerBar.setSaveDisabled(true);
  // The first automatic request includes navigation and popup initialization.
  void connect(false, 0);
}
