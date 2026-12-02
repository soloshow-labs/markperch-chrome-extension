import { t } from "../../i18n/index";
import { icon } from "../icons";
import {
  cleanTrackingUrl,
  editableSimilarBookmarkUrl,
} from "../../bookmarks/url-clean";
import type { Bookmark } from "../../contracts/domain";

export type SimilarBookmark = Bookmark & { path: string };
export type ExistingBookmark = Bookmark & { path: string };

export type PageCardDeps = {
  onDirty: () => void;
  onJumpSimilar: (item: SimilarBookmark) => void;
  onEditSimilar: (item: SimilarBookmark) => void;
  onEditExisting: (bookmarkId: string) => void;
};

/** Local heuristic cleanup for noisy browser tab titles (zero network calls). */
export function cleanBookmarkTitle(raw: string): string {
  let cleaned = raw.replace(/\s+/g, " ").trim();
  // Remove leading unread counters such as "(3) ", "[12] ", "• ".
  cleaned = cleaned.replace(/^(?:\(\d+\+?\)|\[\d+\+?\]|•|·)\s+/u, "");
  // Remove "GitHub - owner/repo: " style wrapper while keeping the informative description.
  const gh = cleaned.match(/^GitHub\s*[-–—]\s*([^:]+):\s*(.+)$/i);
  if (gh && gh[2]!.trim().length >= 6)
    return `${gh[1]!.trim()} — ${gh[2]!.trim()}`;
  // Strip trailing brand/site suffixes when the leading title is already clear.
  const parts = cleaned.split(/\s+(?:\||—|–|::|-)\s+/);
  if (parts.length >= 2) {
    const lead = parts[0]!.trim();
    const tail = parts[parts.length - 1]!.trim();
    if (lead.length >= 8 && tail.length <= 32)
      cleaned = parts.slice(0, -1).join(" - ").trim();
  }
  return cleaned || raw.trim();
}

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

export function createPageCard(deps: PageCardDeps) {
  let pageUrl = "";
  let saveUrl = "";
  let urlToggleLocked = false;

  const card = el("div", "page-card");
  const cardHead = el("div", "page-card-head");
  const label = el("label", "", "");
  const title = el("input");
  label.htmlFor = "title";
  label.append(icon("edit", 12), document.createTextNode(t("网页标题")));

  const cleanTitleButton = button(
    "",
    () => {
      const next = cleanBookmarkTitle(title.value);
      if (next !== title.value) {
        title.value = next;
        deps.onDirty();
        syncCleanButton();
        title.focus();
      }
    },
    "title-clean-btn",
  );
  cleanTitleButton.append(
    icon("wand", 12),
    document.createTextNode(t("精简标题")),
  );
  cleanTitleButton.hidden = true;
  cardHead.append(label, cleanTitleButton);

  title.id = "title";
  title.maxLength = 4096;
  title.setAttribute("aria-label", t("网页标题"));
  title.addEventListener("input", () => {
    deps.onDirty();
    syncCleanButton();
  });

  function syncCleanButton() {
    const cleaned = cleanBookmarkTitle(title.value);
    cleanTitleButton.hidden =
      !title.value.trim() || cleaned === title.value.trim();
  }

  const urlRow = el("div", "url-row");
  const url = el("div", "url");
  const cleanUrlButton = button(
    "",
    () => {
      if (!pageUrl || urlToggleLocked) return;
      const { cleaned, removedParams } = cleanTrackingUrl(pageUrl);
      if (!removedParams.length) return;
      saveUrl = saveUrl === cleaned ? pageUrl : cleaned;
      deps.onDirty();
      syncUrlBar();
    },
    "url-clean-btn",
  );
  cleanUrlButton.hidden = true;

  function syncUrlBar() {
    if (!pageUrl) {
      url.textContent = "";
      url.title = "";
      cleanUrlButton.hidden = true;
      return;
    }
    const activeUrl = saveUrl || pageUrl;
    const { cleaned, removedParams } = cleanTrackingUrl(pageUrl);
    url.textContent = activeUrl;
    url.title = activeUrl;
    if (!removedParams.length || urlToggleLocked) {
      cleanUrlButton.hidden = true;
      return;
    }
    const isCleaned = activeUrl === cleaned;
    cleanUrlButton.hidden = false;
    cleanUrlButton.classList.toggle("is-active", isCleaned);
    cleanUrlButton.replaceChildren(
      icon("wand", 11),
      document.createTextNode(
        isCleaned
          ? t("已清理 {0} 项 · 恢复", removedParams.length)
          : t("清理追踪参数"),
      ),
    );
    cleanUrlButton.title = isCleaned
      ? t("点击恢复原始网址")
      : t("移除追踪参数：{0}", removedParams.join(", "));
  }

  urlRow.append(url, cleanUrlButton);
  card.append(cardHead, title, urlRow);

  const similarNotice = el("div", "similar-notice");
  similarNotice.hidden = true;
  const existing = el("div", "results");

  function renderSimilar(items: readonly SimilarBookmark[]) {
    similarNotice.replaceChildren();
    if (!items.length) {
      similarNotice.hidden = true;
      return;
    }
    const heading = el("div", "similar-notice-head");
    heading.append(
      el("span", "similar-badge", t("疑似已收藏")),
      el(
        "span",
        "muted",
        t("以下书签与当前页面仅追踪参数或锚点不同，点击可定位其目录："),
      ),
    );
    similarNotice.append(heading);
    for (const item of items.slice(0, 3)) {
      const row = el("div", "similar-row");
      const displayPath = item.path === "目录已改变" ? t(item.path) : item.path;
      const jump = button(
        `${item.title} · ${displayPath}`,
        () => deps.onJumpSimilar(item),
        "similar-item",
      );
      jump.title = item.url;
      row.append(jump);
      if (editableSimilarBookmarkUrl(pageUrl, item.url) !== null) {
        const editBtn = button(
          t("编辑原书签"),
          () => deps.onEditSimilar(item),
          "similar-edit-btn",
        );
        row.append(editBtn);
      }
      similarNotice.append(row);
    }
    similarNotice.hidden = false;
  }

  function renderExisting(items: readonly ExistingBookmark[]) {
    existing.replaceChildren();
    for (const item of items) {
      const displayPath = item.path === "目录已改变" ? t(item.path) : item.path;
      existing.append(
        button(
          `${item.title} · ${displayPath}`,
          () => deps.onEditExisting(item.id),
          "result",
        ),
      );
    }
  }

  function setPage(
    nextPageUrl: string,
    nextSaveUrl = nextPageUrl,
    lockUrlToggle = false,
  ) {
    pageUrl = nextPageUrl;
    saveUrl = nextSaveUrl;
    urlToggleLocked = lockUrlToggle;
    syncUrlBar();
  }

  return {
    card,
    title,
    similarNotice,
    existing,
    getTitle: () => title.value,
    setTitle(value: string) {
      title.value = value;
      syncCleanButton();
    },
    focusTitle: () => title.focus(),
    getSaveUrl: () => saveUrl,
    setPage,
    syncCleanButton,
    syncUrlBar,
    renderSimilar,
    renderExisting,
  };
}
