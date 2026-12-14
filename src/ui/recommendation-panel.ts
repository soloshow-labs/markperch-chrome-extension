import { t } from "../i18n/index";
import { rpc } from "./rpc";
import { icon } from "./icons";
import { errorText } from "../providers/config";
import { formatSlotShortcut } from "./panel/keyboard";
import type {
  RecommendationPreview,
  RecommendationResult,
  RecommendationStage,
  SuggestedFolder,
} from "../recommendation/types";
import type { SaveFeedback } from "../contracts/domain";
type FolderView = { id: string; title: string; path: string };
export function mountRecommendations(
  root: HTMLElement,
  select: (folder: FolderView, automatic: boolean) => void,
  resetAutomatic: () => void = () => {},
  createSuggested?: (folder: SuggestedFolder) => void,
  onItemsChange?: (folderIds: readonly string[]) => void,
  onStateChange?: (active: boolean) => void,
) {
  let sessionId = "",
    requestId = "",
    attempt = 0,
    running = false,
    busy = false,
    hasResult = false,
    hasResultNote = false,
    hasAttempted = false,
    hasDetails = false,
    detailsOpen = false,
    previewSource: RecommendationPreview["source"] | null = null;
  let selectedId = "";
  let snapshot: SaveFeedback["recommendation"];
  let enabled = false,
    excluded = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let port: chrome.runtime.Port | undefined;
  let shownFolders: FolderView[] = [];
  function notifyItems(items: FolderView[]) {
    shownFolders = items;
    onItemsChange?.(items.map((f) => f.id));
  }
  function closePort() {
    if (!port) return;
    try {
      port.disconnect();
    } catch {
      /* Ignore already disconnected port. */
    }
    port = undefined;
  }
  const stageLabels: Record<RecommendationStage, string> = {
    extracting: "正在读取网页内容…你也可以直接搜索。",
    recalling: "正在初筛书签目录…你也可以直接搜索。",
    ranking: "正在比较候选目录…你也可以直接搜索。",
    verifying: "正在校验目录适配度…",
  };
  const header = document.createElement("div");
  header.className = "rec-header";
  const title = document.createElement("h2");
  title.append(icon("sparkles", 15), document.createTextNode(t("AI 推荐")));
  const headerActions = document.createElement("div");
  headerActions.className = "rec-header-actions";
  function makeButton(
    container: HTMLElement,
    label: string,
    action: () => void,
    className = "",
  ) {
    const b = document.createElement("button");
    b.type = "button";
    if (className) b.className = className;
    b.textContent = label;
    b.onclick = action;
    container.append(b);
    return b;
  }
  const start = makeButton(
    headerActions,
    t("推荐"),
    () => void run(false, true),
    "quiet",
  );
  const deep = makeButton(
    headerActions,
    t("深入分析"),
    () => void run(true, true),
    "quiet",
  );
  deep.title = t(
    "先在“AI 设置”中配置“AI 推荐”和“网页分析”。点击后会更仔细地分析网页，再推荐一次，可能额外收费。",
  );
  const detailsToggle = makeButton(
    headerActions,
    t("详情"),
    () => {
      if (!hasDetails) return;
      detailsOpen = !detailsOpen;
      syncDiagnostics();
    },
    "quiet",
  );
  detailsToggle.title = t("查看推荐详情");
  detailsToggle.setAttribute("aria-controls", "rec-diagnostics");
  detailsToggle.setAttribute("aria-expanded", "false");
  const stop = makeButton(
    headerActions,
    t("取消分析"),
    () => cancel(t("已取消分析，可继续手动选择；已发出的请求可能收费。"), true),
    "quiet",
  );
  header.append(title, headerActions);

  const state = document.createElement("p");
  state.setAttribute("aria-live", "polite");
  const skeleton = document.createElement("div");
  skeleton.className = "rec-skeleton-list";
  skeleton.setAttribute("aria-hidden", "true");
  skeleton.hidden = true;
  for (let i = 0; i < 2; i++) {
    const bar = document.createElement("div");
    bar.className = "rec-skeleton";
    skeleton.append(bar);
  }
  const rows = document.createElement("div");
  rows.className = "results recommendation-results";
  const actions = document.createElement("div");
  actions.className = "actions";
  const openSettings = makeButton(
    actions,
    t("AI 设置"),
    () => void chrome.runtime.openOptionsPage(),
  );
  const diagnostics = document.createElement("div");
  diagnostics.id = "rec-diagnostics";
  diagnostics.className = "recommendation-details";
  diagnostics.hidden = true;
  const diagnosticText = document.createElement("p");
  diagnostics.append(diagnosticText);

  root.append(header, state, actions, skeleton, rows, diagnostics);

  function syncStartLabel() {
    start.textContent = hasAttempted ? t("重试") : t("推荐");
    start.title = hasAttempted
      ? t("重新推荐（可能收费）")
      : t("推荐目录（可能收费）");
  }
  function syncDiagnostics() {
    const show = !running && hasDetails && detailsOpen;
    detailsToggle.hidden = running || !hasDetails;
    detailsToggle.setAttribute("aria-expanded", String(show));
    diagnostics.hidden = !show;
  }
  function controls() {
    const compact = (!enabled || excluded) && !running && !hasResult;
    root.classList.toggle("is-compact", compact);
    state.hidden = hasResult && !hasResultNote;
    skeleton.hidden = !running || previewSource !== null;
    syncStartLabel();
    start.disabled = deep.disabled = busy || running || !enabled || excluded;
    start.hidden = compact || running;
    deep.hidden = compact || running;
    stop.hidden = !running;
    actions.hidden = !compact;
    openSettings.hidden = !compact;
    syncDiagnostics();
  }
  function cancel(message?: string, clearUnconfirmed = false) {
    if (clearUnconfirmed) {
      resetAutomatic();
      rows.replaceChildren();
    }
    hasResult = false;
    hasResultNote = false;
    hasDetails = false;
    detailsOpen = false;
    diagnosticText.textContent = "";
    previewSource = null;
    snapshot = undefined;
    ++attempt;
    if (timer) clearTimeout(timer);
    closePort();
    if (sessionId && (running || requestId))
      void rpc({
        type: "recommendation-cancel",
        sessionId,
        ...(requestId ? { requestId } : {}),
      }).catch(() => {});
    requestId = "";
    running = false;
    if (message) state.textContent = message;
    notifyItems([]);
    controls();
  }
  function row(
    f: FolderView,
    badgeKind: "best" | "alt" | "local",
    badgeText: string,
    options: { reason?: string; score?: number; shortcut?: number } = {},
  ) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "result";
    b.dataset.folderId = f.id;
    b.classList.toggle("selected", selectedId === f.id);
    b.setAttribute("aria-pressed", String(selectedId === f.id));
    const copy = document.createElement("span");
    copy.className = "result-copy";
    const name = document.createElement("span");
    name.className = "name";
    const badge = document.createElement("span");
    badge.className = `rec-badge rec-badge--${badgeKind}`;
    badge.textContent = badgeText;
    const titleSpan = document.createElement("span");
    titleSpan.textContent = f.title;
    name.append(badge, titleSpan);
    const metaRight = document.createElement("span");
    metaRight.className = "rec-meta-right";
    if (
      typeof options.score === "number" &&
      Number.isFinite(options.score) &&
      options.score > 0
    ) {
      const pct = Math.min(100, Math.max(1, Math.round(options.score * 100)));
      const scoreEl = document.createElement("span");
      scoreEl.className = "rec-score";
      scoreEl.title = t("匹配度 {0}%", pct);
      const track = document.createElement("span");
      track.className = "rec-score-track";
      const fill = document.createElement("span");
      fill.className = "rec-score-fill";
      fill.style.width = `${pct}%`;
      track.append(fill);
      scoreEl.append(track, document.createTextNode(`${pct}%`));
      metaRight.append(scoreEl);
    }
    if (options.shortcut) {
      const label = formatSlotShortcut(options.shortcut);
      const kbd = document.createElement("kbd");
      kbd.className = "rec-kbd";
      kbd.textContent = label;
      kbd.title = t("快捷键 {0}", label);
      metaRight.append(kbd);
    }
    if (metaRight.childElementCount) name.append(metaRight);
    const path = document.createElement("span");
    path.className = "path";
    path.textContent = f.path;
    copy.append(name, path);
    if (options.reason) {
      const why = document.createElement("span");
      why.className = "reason";
      why.textContent = options.reason;
      copy.append(why);
    }
    b.append(copy);
    b.onclick = () => {
      if (!busy) select(f, false);
    };
    return b;
  }
  function renderPreview(preview: RecommendationPreview) {
    if (!running || !preview.folders.length) return;
    if (previewSource === "ai" && preview.source === "local") return;
    previewSource = preview.source;
    controls();
    rows.replaceChildren();
    const rendered: FolderView[] = [];
    if (preview.source === "local") {
      state.textContent = t("已先给出本地快选，AI 正在精排…");
      preview.folders.slice(0, 3).forEach((f, index) => {
        rendered.push(f);
        rows.append(
          row(f, "local", t("本地快选"), {
            shortcut: index + 1,
          }),
        );
      });
      notifyItems(rendered);
      return;
    }
    const previewFolders = preview.folders.slice(0, 4);
    const top = previewFolders[0];
    snapshot = top?.id
      ? {
          best: top.id,
          alternatives: previewFolders.slice(1, 4).map((f) => f.id),
          preferenceApplied: false,
        }
      : undefined;
    state.textContent = t("已流式返回首选，正在补全细节…");
    previewFolders.forEach((f, index) => {
      rendered.push(f);
      rows.append(
        row(
          f,
          index === 0 ? "best" : "alt",
          index === 0 ? t("首选") : t("备选"),
          {
            reason: preview.reasons?.[f.id],
            score: preview.scores?.[f.id],
            shortcut: index + 1,
          },
        ),
      );
    });
    notifyItems(rendered);
    const first = rendered[0];
    if (first && !busy) select(first, true);
  }
  function render(
    result: RecommendationResult,
    waitStartedAt: number,
    requestedAt: number,
  ) {
    previewSource = null;
    hasAttempted = true;
    snapshot =
      result.best && ["complete", "basic"].includes(result.status)
        ? {
            best: result.best,
            alternatives: result.alternatives.slice(0, 3),
            preferenceApplied: !!result.preference?.applied,
          }
        : undefined;
    running = false;
    hasResult = !!result.best && ["complete", "basic"].includes(result.status);
    hasResultNote =
      !!result.preference?.applied ||
      !!result.preference?.matchedExamples ||
      result.evidence?.mode === "metadata";
    rows.replaceChildren();
    const reasons = {
      excluded: t("此站点已排除，不读取或上传正文。请手动选择目录。"),
      disabled: t("请在“AI 设置”保存推荐服务配置，并开启 AI 推荐。"),
      stale: t("页面、目录或配置已变化，请重新推荐。"),
      interrupted: t(
        "上次推荐结果已不可用（缓存过期、请求中断或后台重启），未自动重发；重试可能再次计费。",
      ),
    };
    state.textContent = result.reason
      ? reasons[result.reason]
      : result.status === "incomplete"
        ? t(
            "AI 推荐未完成。{0}",
            result.errorCode
              ? t(errorText[result.errorCode])
              : t("可手动选择或重试。"),
          )
        : result.status === "no-match"
          ? t("没有找到足够适合的目录。可以深入分析，或手动选择、新建目录。")
          : t("推荐已就绪，请确认目录后收藏。");
    if (result.evidence?.mode === "metadata")
      state.textContent += t(" · 正文不可用，仅使用标题和网址");

    if (result.preference?.applied)
      state.textContent += t(" · 已参考多次收藏确认调整首选（本地）");
    else if (result.preference?.matchedExamples)
      state.textContent += t(" · 匹配到历史确认样例，保持原推荐顺序");
    renderRows(result);
    const details: string[] = [];
    if (result.evidence?.truncated) details.push(t("本次只读取了部分正文。"));
    if (result.status === "basic")
      details.push(
        t("本次未使用向量召回；推荐模型仍可能参考部分历史书签标题。"),
      );
    else if (result.status === "complete")
      details.push(
        t("本次已结合向量召回与部分历史书签标题，补充可能合适的目录。"),
      );
    if (result.usage?.measured)
      details.push(
        t(
          "模型用量 {0} tokens（计费单位）；{1}/{2} 次请求返回用量。",
          result.usage.input + result.usage.output,
          result.usage.measured,
          result.usage.requests,
        ),
      );
    if (result.timings.total) {
      const fmtSec = (ms: number) => (ms / 1000).toFixed(2);
      const wait = fmtSec(performance.now() - waitStartedAt);
      const preparation = requestedAt - waitStartedAt;
      details.push(
        preparation >= 10
          ? t(
              "面板等待 {0} 秒（含请求前准备 {1} 秒）。",
              wait,
              fmtSec(preparation),
            )
          : t("面板等待 {0} 秒。", wait),
      );
      const phases: string[] = [];
      const addPhase = (ms: number | undefined, label: string) => {
        if (typeof ms === "number" && Number.isFinite(ms) && ms >= 10)
          phases.push(t(label, fmtSec(ms)));
      };
      addPhase(result.timings.extraction, "提取 {0}s");
      addPhase(result.timings.prepare, "准备 {0}s");
      addPhase(result.timings.analysis, "分析 {0}s");
      addPhase(result.timings.semantic, "向量 {0}s");
      addPhase(result.timings.first, "初筛 {0}s");
      addPhase(result.timings.final, "精排 {0}s");
      addPhase(result.timings.verify, "校验 {0}s");
      details.push(
        phases.length
          ? t(
              "生成该结果耗时 {0} 秒（{1}）。",
              fmtSec(result.timings.total),
              phases.join(" · "),
            )
          : t(
              "生成该结果耗时 {0} 秒。",
              (result.timings.total / 1000).toFixed(1),
            ),
      );
    }
    diagnosticText.textContent = details.join(" ");
    hasDetails = details.length > 0;
    detailsOpen = false;
    controls();
  }
  function renderRows(result: RecommendationResult) {
    const byId = new Map(result.folders.map((f) => [f.id, f]));
    const rendered: FolderView[] = [];
    if (
      result.best &&
      (result.status === "complete" || result.status === "basic")
    ) {
      [result.best, ...result.alternatives].forEach((id, index) => {
        const f = byId.get(id);
        if (f) {
          rendered.push(f);
          rows.append(
            row(
              f,
              index === 0 ? "best" : "alt",
              index === 0 ? t("首选") : t("备选"),
              {
                reason: result.reasons?.[id],
                score: result.scores?.[id],
                shortcut: index < 4 ? index + 1 : undefined,
              },
            ),
          );
        }
      });
      notifyItems(rendered);
      const best = byId.get(result.best);
      if (best && !busy) select(best, true);
    } else {
      resetAutomatic();
      if (
        result.status === "no-match" &&
        result.suggestedFolder &&
        createSuggested
      ) {
        const sf = result.suggestedFolder;
        const suggest = document.createElement("button");
        suggest.type = "button";
        suggest.className = "result suggested-folder";
        const badgeIcon = document.createElement("span");
        badgeIcon.className = "folder-icon";
        badgeIcon.append(icon("folder-plus", 15));
        const copy = document.createElement("span"),
          name = document.createElement("span"),
          path = document.createElement("span");
        copy.className = "result-copy";
        name.className = "name";
        name.textContent = t("建议新建：{0}", sf.title);
        path.className = "path";
        path.textContent = t("位于 {0}", sf.parentPath);
        copy.append(name, path);
        suggest.append(badgeIcon, copy);
        suggest.onclick = () => {
          if (!busy) createSuggested(sf);
        };
        rows.append(suggest);
      }
      result.local.slice(0, 4).forEach((hit, index) => {
        const f = { id: hit.folderId, title: hit.title, path: hit.path };
        rendered.push(f);
        rows.append(
          row(f, "local", t("本地线索"), {
            shortcut: index < 4 ? index + 1 : undefined,
          }),
        );
      });
      notifyItems(rendered);
    }
  }
  async function run(
    deeper: boolean,
    retry: boolean,
    waitStartedAt = performance.now(),
  ) {
    if (running || busy || !enabled || excluded) return;
    hasAttempted = true;
    snapshot = undefined;
    resetAutomatic();
    const version = ++attempt,
      sid = sessionId;
    running = true;
    hasResult = false;
    hasResultNote = false;
    hasDetails = false;
    detailsOpen = false;
    diagnosticText.textContent = "";
    previewSource = null;
    notifyItems([]);
    controls();
    rows.replaceChildren();
    state.textContent = deeper
      ? t("正在进一步理解网页…你也可以手动选目录。")
      : t("正在推荐目录…你也可以直接搜索。");
    try {
      const requestedAt = performance.now();
      const response = await rpc<{
        requestId?: string;
        result?: RecommendationResult;
      }>({ type: "recommendation-start", sessionId: sid, deep: deeper, retry });
      if (version !== attempt) {
        if (response.requestId)
          void rpc({
            type: "recommendation-cancel",
            sessionId: sid,
            requestId: response.requestId,
          }).catch(() => {});
        return;
      }
      if (response.result) {
        render(response.result, waitStartedAt, requestedAt);
        return;
      }
      if (!response.requestId) throw Error(t("推荐未能启动，请重试。"));
      requestId = response.requestId;
      const poll = async () => {
        try {
          const data = await rpc<{
            result: RecommendationResult | null;
            stage?: RecommendationStage;
            preview?: RecommendationPreview;
          }>({
            type: "recommendation-poll",
            sessionId: sid,
            requestId,
          });
          if (version !== attempt) return;
          if (data.result) render(data.result, waitStartedAt, requestedAt);
          else {
            if (data.preview) renderPreview(data.preview);
            else if (!deeper && data.stage && previewSource === null)
              state.textContent = t(stageLabels[data.stage]);
            timer = setTimeout(() => void poll(), 500);
          }
        } catch (error) {
          if (version === attempt) {
            running = false;
            previewSource = null;
            snapshot = undefined;
            resetAutomatic();
            rows.replaceChildren();
            notifyItems([]);
            controls();
            state.textContent =
              error instanceof Error
                ? t(error.message)
                : t("请求中断，请重试。");
          }
        }
      };
      if (typeof chrome.runtime.connect === "function") {
        try {
          closePort();
          const stream = chrome.runtime.connect({ name: "markperch-rec" });
          port = stream;
          let settled = false;
          stream.onMessage.addListener((event: unknown) => {
            if (version !== attempt || !event || typeof event !== "object")
              return;
            const msg = event as
              | { type: "stage"; stage: RecommendationStage }
              | { type: "preview"; preview: RecommendationPreview }
              | { type: "result"; result: RecommendationResult };
            if (
              msg.type === "stage" &&
              !deeper &&
              previewSource === null &&
              msg.stage in stageLabels
            ) {
              state.textContent = t(stageLabels[msg.stage]);
            } else if (msg.type === "preview") {
              renderPreview(msg.preview);
            } else if (msg.type === "result") {
              settled = true;
              closePort();
              render(msg.result, waitStartedAt, requestedAt);
            }
          });
          stream.onDisconnect.addListener(() => {
            if (port === stream) port = undefined;
            if (!settled && version === attempt && running) void poll();
          });
          stream.postMessage({
            type: "subscribe",
            sessionId: sid,
            requestId,
          });
          return;
        } catch {
          closePort();
        }
      }
      await poll();
    } catch (error) {
      if (version === attempt) {
        running = false;
        previewSource = null;
        snapshot = undefined;
        resetAutomatic();
        rows.replaceChildren();
        notifyItems([]);
        controls();
        state.textContent =
          error instanceof Error ? t(error.message) : t("推荐未完成，请重试。");
      }
    }
  }
  const onPageHide = () => cancel();
  window.addEventListener("pagehide", onPageHide);
  controls();
  return {
    snapshot: () => (snapshot ? structuredClone(snapshot) : undefined),
    selectByIndex(index: number): boolean {
      const target = shownFolders[index];
      if (!target || busy) return false;
      select(target, false);
      return true;
    },
    async connect(
      sid: string,
      autoStartedAt?: number,
      prefetched?: { enabled: boolean; excluded: boolean },
      manualOnly = false,
    ) {
      window.removeEventListener("pagehide", onPageHide);
      window.addEventListener("pagehide", onPageHide);
      hasAttempted = false;
      cancel();
      sessionId = sid;
      rows.replaceChildren();
      const version = attempt;
      try {
        const settings =
          prefetched ??
          (await rpc<{
            enabled: boolean;
            excluded: boolean;
          } | null>({ type: "recommendation-state", sessionId }));
        if (version !== attempt) return;
        enabled = settings?.enabled ?? false;
        excluded = settings?.excluded ?? false;
        onStateChange?.(enabled && !excluded);
        controls();
        if (excluded) state.textContent = t("此站点已排除，保留手动收藏。");
        else if (!enabled)
          state.textContent = t("手动收藏免费可用；开启后可自动推荐目录。");
        else if (autoStartedAt !== undefined)
          await run(false, false, autoStartedAt);
        else if (manualOnly)
          state.textContent = t(
            "通过网页悬浮按钮打开，未自动调用 AI；点击「推荐」开始，或通过工具栏图标 / 快捷键打开以自动推荐。",
          );
        else state.textContent = t("可重新推荐，或继续保留当前目录。");
      } catch {
        if (version !== attempt) return;
        onStateChange?.(false);
        state.textContent = t("AI 设置暂不可用，手动收藏仍可使用。");
      }
    },
    setBusy(value: boolean) {
      busy = value;
      controls();
    },
    setSelected(id: string) {
      selectedId = id;
      for (const b of rows.querySelectorAll<HTMLButtonElement>("button")) {
        const selected = b.dataset.folderId === id;
        b.classList.toggle("selected", selected);
        b.setAttribute("aria-pressed", String(selected));
      }
    },
    invalidate() {
      resetAutomatic();
      rows.replaceChildren();
      cancel(t("目录或配置已变化，旧推荐已失效；可重新推荐。"));
    },
    close() {
      window.removeEventListener("pagehide", onPageHide);
      cancel();
    },
  };
}
