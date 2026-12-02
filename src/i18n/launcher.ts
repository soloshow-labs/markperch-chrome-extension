// Keep the always-on content script independent of the full settings catalog.
import { registerMessages } from "./core";
registerMessages({
  "收藏当前页面（Alt+Shift+M）；拖动调整位置，松手后靠右":
    "Bookmark this page (Alt+Shift+M); drag to move, release to dock right",
  打开归签收藏面板: "Open MarkPerch bookmarks",
  在此网站隐藏悬浮按钮: "Hide the floating button on this site",
  归签收藏面板: "MarkPerch bookmarks",
  请重新打开归签: "Please reopen MarkPerch",
  "已保存，点击打开收藏面板可撤销": "Saved. Open the bookmark panel to undo",
  "暂时无法隐藏，请重试": "Could not hide the button. Try again",
});
export { t } from "./core";
