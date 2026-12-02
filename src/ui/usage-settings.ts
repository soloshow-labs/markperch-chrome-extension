import { t } from "../i18n/index";
import { rpc } from "./rpc";
import { icon } from "./icons";
import type { usageSummary } from "../storage/database";

type UsageSummary = Awaited<ReturnType<typeof usageSummary>>;

function formatCompact(num: number): string {
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 10_000) return `${(num / 1_000).toFixed(1)}k`;
  return num.toLocaleString();
}

export function mountUsageSettings(root: HTMLElement) {
  const card = document.createElement("section");
  card.className = "option-card";
  const heading = document.createElement("h2");
  heading.textContent = t("本地用量统计");
  const desc = document.createElement("p");
  desc.className = "muted";
  desc.textContent = t(
    "仅在本地按日累计请求次数与服务端返回的 Token 数量，不上传任何页面或书签内容。",
  );

  const controls = document.createElement("div");
  controls.className = "actions";
  let days = 30;
  const btn7 = document.createElement("button");
  btn7.type = "button";
  btn7.className = "filter-pill";
  btn7.textContent = t("近 7 天");
  const btn30 = document.createElement("button");
  btn30.type = "button";
  btn30.className = "filter-pill";
  btn30.textContent = t("近 30 天");
  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.className = "quiet";
  refresh.append(icon("refresh", 14), document.createTextNode(t("刷新")));
  controls.append(btn7, btn30, refresh);

  const grid = document.createElement("div");
  grid.className = "usage-grid";
  const modelsWrap = document.createElement("div");
  modelsWrap.className = "usage-models";
  const status = document.createElement("p");
  status.className = "muted";
  status.setAttribute("role", "status");

  card.append(heading, desc, controls, grid, modelsWrap, status);
  root.append(card);

  function stat(label: string, value: string, sub?: string) {
    const box = document.createElement("div");
    box.className = "usage-stat";
    const l = document.createElement("div");
    l.className = "usage-stat-label";
    l.textContent = label;
    const v = document.createElement("div");
    v.className = "usage-stat-value";
    v.textContent = value;
    box.append(l, v);
    if (sub !== undefined) {
      const s = document.createElement("div");
      s.className = "usage-stat-sub";
      s.textContent = sub;
      box.append(s);
    }
    return box;
  }

  function syncRange() {
    btn7.setAttribute("aria-pressed", String(days === 7));
    btn30.setAttribute("aria-pressed", String(days === 30));
  }

  let loadSeq = 0;
  let disposed = false;

  async function load() {
    const seq = ++loadSeq;
    syncRange();
    refresh.disabled = true;
    status.textContent = "";
    try {
      const data = await rpc<UsageSummary>({
        type: "usage-summary-get",
        days,
      });
      if (disposed || seq !== loadSeq) return;
      const inputTokens = data.totals.inputTokens ?? 0;
      const outputTokens = data.totals.outputTokens ?? 0;
      const totalTokens = inputTokens + outputTokens;
      const cachedTokens = data.totals.cachedInputTokens ?? 0;
      const hitPct =
        inputTokens > 0 ? Math.min(100, (cachedTokens / inputTokens) * 100) : 0;
      const hitText = Number.isInteger(hitPct)
        ? String(hitPct)
        : hitPct.toFixed(1);
      grid.replaceChildren(
        stat(t("请求次数"), formatCompact(data.totals.requests)),
        stat(t("输入 Tokens"), formatCompact(inputTokens)),
        stat(t("输出 Tokens"), formatCompact(outputTokens)),
        stat(
          t("缓存命中 Tokens"),
          formatCompact(cachedTokens),
          t("命中率 {0}%", hitText),
        ),
        stat(t("合计 Tokens"), formatCompact(totalTokens)),
      );
      modelsWrap.replaceChildren();
      if (!data.models.length) {
        status.textContent = t("所选时间范围内暂无模型调用记录。");
      } else {
        const capLabels: Record<string, string> = {
          jev: t("AI 推荐"),
          text: t("网页分析"),
          embedding: t("参考收藏"),
        };
        for (const item of data.models
          .slice()
          .sort(
            (a, b) =>
              b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens),
          )
          .slice(0, 10)) {
          const row = document.createElement("div");
          row.className = "usage-model-row";
          const left = document.createElement("span");
          left.className = "usage-model-main";
          const cap = document.createElement("span");
          cap.className = "optional-badge";
          cap.textContent = capLabels[item.capability] ?? item.capability;
          const code = document.createElement("code");
          code.textContent = `${item.provider} / ${item.model}`;
          left.append(cap, code);
          const right = document.createElement("span");
          right.className = "muted";
          right.textContent = t(
            "{0} 次 · {1} tokens",
            item.requests,
            formatCompact(item.inputTokens + item.outputTokens),
          );
          row.append(left, right);
          modelsWrap.append(row);
        }
      }
    } catch {
      if (disposed || seq !== loadSeq) return;
      status.textContent = t("用量统计暂不可用。");
    } finally {
      if (!disposed && seq === loadSeq) refresh.disabled = false;
    }
  }

  btn7.onclick = () => {
    days = 7;
    void load();
  };
  btn30.onclick = () => {
    days = 30;
    void load();
  };
  refresh.onclick = () => void load();
  window.addEventListener(
    "pagehide",
    () => {
      disposed = true;
    },
    { once: true },
  );
  void load();
}
