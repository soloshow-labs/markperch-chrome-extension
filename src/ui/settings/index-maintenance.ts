import { t } from "../../i18n/index";
import { getLanguage } from "../../i18n/core";
import { rpc } from "../rpc";
import { errorText, type PublicConfig } from "../../providers/config";
import type { IndexProgress } from "../../indexing/types";
import { node } from "./service-card";

export interface IndexMaintenanceContext {
  root: HTMLElement;
  advancedRoot: HTMLElement;
  embeddingCardElement: HTMLElement;
  getEmbeddingConfig: () => PublicConfig | null;
  getSemanticEnabled: () => boolean | null;
  isSemanticBusy: () => boolean;
  onJobsChange: (jobs: IndexProgress[] | null) => void;
}

export interface IndexMaintenanceHandle {
  updateProgress: () => Promise<void>;
  onVisibilityChange: () => void;
  dispose: () => void;
}

export function mountIndexMaintenance(
  ctx: IndexMaintenanceContext,
): IndexMaintenanceHandle {
  const indexing = node("section");
  indexing.className = "maintenance-tool";
  indexing.append(
    node("h3", t("本地搜索")),
    node("p", t("目录搜索会自动更新，只有搜索异常时才需要修复。")),
  );
  const progress = node("p"),
    localState = node("p"),
    actionState = node("p"),
    local = node("button", t("修复本地搜索（免费）")),
    semantic = node("button", t("更新参考资料（可能收费）"));
  semantic.dataset.semanticUpdate = "";
  localState.setAttribute("role", "status");
  actionState.setAttribute("role", "status");
  progress.setAttribute("aria-live", "polite");
  progress.className = "index-progress";
  const warning = node(
    "p",
    t(
      "把目录路径、收藏标题和已有说明转换成供推荐比较的资料，保存在本机。使用本项 Embedding 模型，可能收费；不用先生成目录说明，不会移动或修改书签。更换模型可能需要全部重算。",
    ),
  );
  warning.className = "note";

  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function clearPoll() {
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
  }

  function schedulePoll(jobs: IndexProgress[] | null) {
    clearPoll();
    if (disposed || !ctx.root.isConnected || document.hidden) return;
    const active = jobs?.some(
      (j) =>
        (j.id === "local" && j.stale) ||
        (!j.stale && (j.status === "pending" || j.status === "running")),
    );
    if (active) pollTimer = setTimeout(() => void updateProgress(), 2000);
  }

  async function updateProgress() {
    clearPoll();
    try {
      const jobs = await rpc<IndexProgress[]>({
        type: "index-status",
      });
      if (disposed) return;
      ctx.onJobsChange(jobs);
      const labels = {
        titles: t("书签标题"),
        profiles: t("目录资料"),
        publish: t("保存搜索资料"),
        vectors: t("检索资料"),
      };
      const statuses = {
        pending: t("等待处理"),
        running: t("处理中"),
        ready: t("可用"),
        error: t("失败"),
        uncertain: t("中断，需确认重试"),
      };
      const colon = getLanguage() === "en" ? ": " : "：";
      progress.textContent =
        jobs
          .filter((j) => j.id === "local")
          .map(
            (j) =>
              `${j.id === "local" ? t("目录搜索") : t("相似内容检索")}${colon}${j.incompleteVectors ? t("资料不完整，未使用") : j.stale ? t("已过期") : statuses[j.status]} · ${j.incompleteVectors ? t("已完成 {0}/{1} 个目录；请手动更新，可能收费", j.storedVectors, j.total) : `${labels[j.stage]} ${j.cursor}/${j.total} ${j.stage === "titles" ? t("条书签") : t("个目录")}`}${j.id === "semantic" && j.reused !== undefined ? t(" · 沿用 {0}，新处理 {1}", j.reused, j.embedded ?? 0) : ""}${j.errorCode ? ` · ${t(errorText[j.errorCode])}` : ""}`,
          )
          .join("\n") || t("正在准备目录搜索…");
      schedulePoll(jobs);
    } catch {
      if (disposed) return;
      ctx.onJobsChange(null);
      progress.textContent = t("暂时无法读取搜索资料状态。");
    }
  }

  async function start(semanticIndex: boolean) {
    const feedback = semanticIndex ? actionState : localState;
    if (semanticIndex) semantic.disabled = true;
    else local.disabled = true;
    try {
      await rpc({ type: "index-start", semantic: semanticIndex, retry: true });
      feedback.textContent = t("已开始处理，可关闭设置页，稍后回来查看进度。");
    } catch (error) {
      feedback.textContent =
        error instanceof Error ? t(error.message) : t("未能开始");
    } finally {
      if (!semanticIndex) local.disabled = false;
      await updateProgress();
    }
  }

  local.addEventListener("click", () => void start(false));
  semantic.addEventListener("click", () => {
    if (!ctx.getSemanticEnabled() || ctx.isSemanticBusy()) {
      actionState.textContent = t("请先打开“推荐时参考已有收藏”。");
      return;
    }
    const config = ctx.getEmbeddingConfig();
    if (!config) {
      actionState.textContent = t(
        "请先填写本项的模型名称和 API Key，并保存配置。",
      );
      return;
    }
    const permission = chrome.permissions.request({
      origins: [`${new URL(config.endpoint).origin}/*`],
    });
    semantic.disabled = true;
    void permission
      .then((allowed) => {
        if (allowed) return start(true);
        actionState.textContent = t(errorText.permission);
        semantic.disabled = false;
      })
      .catch(() => {
        actionState.textContent = t("权限申请未完成。");
        semantic.disabled = false;
      });
  });

  const maintenanceActions = node("div");
  maintenanceActions.className = "actions";
  maintenanceActions.append(local);
  indexing.append(progress, maintenanceActions, localState);

  const semanticActions = node("div");
  semanticActions.className = "actions semantic-actions";
  semanticActions.hidden = ctx.getSemanticEnabled() !== true;
  semanticActions.append(semantic, warning, actionState);
  ctx.embeddingCardElement.append(semanticActions);
  (document.querySelector("#search-maintenance") ?? ctx.advancedRoot).append(
    indexing,
  );
  void updateProgress();

  return {
    updateProgress,
    onVisibilityChange() {
      if (!document.hidden && ctx.root.isConnected && !disposed)
        void updateProgress();
      else clearPoll();
    },
    dispose() {
      disposed = true;
      clearPoll();
    },
  };
}
