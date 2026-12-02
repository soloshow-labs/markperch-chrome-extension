import { t } from "../../i18n/index";
import { icon } from "../icons";
import { formatConfirmShortcut, isMacPlatform } from "./keyboard";

export type FooterBarDeps = {
  onSave: () => void;
  onRemoveClick: () => void;
  onUndo: (operationId: string) => void;
  onStayOpen: (operationId: string, title: string) => void;
  onRestoreRemoved: (removalId: string) => void;
  onAutoCloseTimeout: () => void;
};

const TOAST_DURATION_MS = 2500;
const TOAST_TICK_MS = 100;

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

export function createFooterBar(deps: FooterBarDeps) {
  const mac = isMacPlatform();
  const confirmShortcut = formatConfirmShortcut(mac);

  const footer = el("footer", "footer");
  const selection = el("div", "selection");
  selection.setAttribute("aria-live", "polite");

  const status = el("div", "status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const footerActions = el("div", "footer-actions");
  const saveWrap = el("div", "save-btn-wrap");
  const save = button(t("确认收藏"), deps.onSave, "primary");
  const saveKbd = el("kbd", "btn-kbd", confirmShortcut);
  saveKbd.setAttribute("aria-hidden", "true");
  saveWrap.append(save, saveKbd);
  const removeBtn = button("", deps.onRemoveClick, "remove-bookmark-btn");
  removeBtn.hidden = true;

  function setSaveLabel(label: string) {
    save.textContent = label;
    save.title = `${label} (${confirmShortcut})`;
    save.setAttribute(
      "aria-keyshortcuts",
      mac ? "Meta+Enter" : "Control+Enter",
    );
  }

  function setRemoveArmed(armed: boolean) {
    removeBtn.classList.toggle("is-armed", armed);
    removeBtn.replaceChildren(
      icon("trash", 14),
      document.createTextNode(armed ? t("再次点击确认移除") : t("移除书签")),
    );
  }

  setSaveLabel(t("确认收藏"));
  setRemoveArmed(false);
  footerActions.append(saveWrap, removeBtn);

  const receipt = el("div", "receipt");

  const toast = el("div", "save-toast");
  toast.hidden = true;
  const toastIcon = el("span", "save-toast-icon");
  toastIcon.setAttribute("aria-hidden", "true");
  toastIcon.append(icon("check", 13));
  const toastText = el("span", "save-toast-text");
  const toastActions = el("div", "save-toast-actions");
  let activeOperationId = "";
  let activeTitle = "";
  let disposed = false;
  const undoBtn = button(
    t("撤销"),
    () => {
      if (disposed) return;
      const opId = activeOperationId;
      cancelToast();
      if (opId) deps.onUndo(opId);
    },
    "save-toast-btn is-undo",
  );
  const stayBtn = button(
    t("保持打开"),
    () => {
      if (disposed) return;
      const opId = activeOperationId;
      const savedTitle = activeTitle;
      cancelToast();
      deps.onStayOpen(opId, savedTitle);
    },
    "save-toast-btn is-stay",
  );
  toastActions.append(undoBtn, stayBtn);
  const toastProgress = el("div", "save-toast-progress");
  toastProgress.setAttribute("aria-hidden", "true");
  toast.append(toastIcon, toastText, toastActions, toastProgress);

  let toastTimer: ReturnType<typeof setInterval> | undefined;
  let toastRemainingMs = TOAST_DURATION_MS;
  let toastLastTick = 0;
  let toastHovered = false;
  let toastFocused = false;
  let toastPaused = false;
  let toastWasConnected = false;

  function syncToastDisplay() {
    const clamped = Math.max(0, toastRemainingMs);
    const sec = (clamped / 1000).toFixed(1);
    toastText.textContent = t("已保存 · {0} 秒后自动关闭", sec);
    const ratio = Math.max(0, Math.min(1, clamped / TOAST_DURATION_MS));
    toastProgress.style.transform = `scaleX(${ratio})`;
  }

  function updateToastPaused() {
    if (toastTimer === undefined) return;
    const nextPaused = toastHovered || toastFocused;
    if (nextPaused === toastPaused) return;
    const now = Date.now();
    if (nextPaused) {
      toastRemainingMs = Math.max(0, toastRemainingMs - (now - toastLastTick));
      toastPaused = true;
      toast.classList.add("is-paused");
      syncToastDisplay();
    } else {
      toastPaused = false;
      toastLastTick = now;
      toast.classList.remove("is-paused");
    }
  }

  toast.addEventListener("mouseenter", () => {
    toastHovered = true;
    updateToastPaused();
  });
  toast.addEventListener("mouseleave", () => {
    toastHovered = false;
    updateToastPaused();
  });
  toast.addEventListener("focusin", () => {
    toastFocused = true;
    updateToastPaused();
  });
  toast.addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    toastFocused =
      next instanceof Node
        ? toast.contains(next)
        : toast.contains(document.activeElement);
    updateToastPaused();
  });

  function cancelToast() {
    if (toastTimer !== undefined) {
      clearInterval(toastTimer);
      toastTimer = undefined;
    }
    toastHovered = false;
    toastFocused = false;
    toastPaused = false;
    toastWasConnected = false;
    activeOperationId = "";
    activeTitle = "";
    toast.classList.remove("is-paused");
    toast.hidden = true;
  }

  function startAutoCloseToast(operationId: string, savedTitle: string) {
    if (disposed) return;
    cancelToast();
    receipt.replaceChildren();
    activeOperationId = operationId;
    activeTitle = savedTitle;
    toastRemainingMs = TOAST_DURATION_MS;
    toastLastTick = Date.now();
    toastWasConnected = toast.isConnected;
    toast.hidden = false;
    syncToastDisplay();
    toastTimer = setInterval(() => {
      if (disposed || (toastWasConnected && !toast.isConnected)) {
        cancelToast();
        return;
      }
      if (toast.isConnected) toastWasConnected = true;
      if (toastPaused) return;
      const now = Date.now();
      toastRemainingMs = Math.max(0, toastRemainingMs - (now - toastLastTick));
      toastLastTick = now;
      syncToastDisplay();
      if (toastRemainingMs <= 0) {
        cancelToast();
        if (!disposed) deps.onAutoCloseTimeout();
      }
    }, TOAST_TICK_MS);
  }

  function dispose() {
    disposed = true;
    cancelToast();
  }

  function setSelected(folder: { title: string; path: string }) {
    selection.replaceChildren(
      el("span", "selection-label muted", t("保存到")),
      el("strong", "", folder.title),
      el("span", "selection-path muted", folder.path),
    );
  }

  function clearSelection(text = t("尚未选择目录")) {
    selection.replaceChildren(
      el("span", "selection-label muted", t("保存到")),
      el("span", "selection-path", text),
    );
  }

  clearSelection();
  footer.append(selection, status, footerActions, receipt, toast);

  return {
    footer,
    selection,
    status,
    save,
    saveKbd,
    removeBtn,
    receipt,
    toast,
    message(text: string, error = false) {
      status.textContent = text;
      status.classList.toggle("error", error);
    },
    setSelected,
    clearSelection,
    setSaveLabel,
    setSaveDisabled(disabled: boolean) {
      save.disabled = disabled;
    },
    setRemoveVisible(visible: boolean) {
      removeBtn.hidden = !visible;
    },
    setRemoveArmed,
    showReceipt(recent: { id: string; title?: string } | null) {
      receipt.replaceChildren();
      if (!recent) return;
      receipt.append(
        el("div", "muted", t("最近保存：{0}", recent.title ?? t("书签"))),
        button(t("撤销最近保存"), () => deps.onUndo(recent.id), "receipt-btn"),
      );
    },
    showRemovedReceipt(removedTitle: string, removalId: string) {
      receipt.replaceChildren(
        el("div", "muted", t("已移除：{0}", removedTitle)),
        button(
          t("恢复书签"),
          () => deps.onRestoreRemoved(removalId),
          "receipt-btn",
        ),
      );
    },
    clearReceipt() {
      receipt.replaceChildren();
    },
    startAutoCloseToast,
    cancelToast,
    dispose,
  };
}
