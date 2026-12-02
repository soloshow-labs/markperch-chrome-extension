import { t } from "../i18n/index";
import { rpc } from "./rpc";
import { createStatusBadge } from "./status-badge";
import { endpoint, type PublicConfig } from "../providers/config";
import {
  DEFAULT_PORTRAIT_FRESHNESS,
  DEFAULT_SEMANTIC_SKIP_FOLDER_LIMIT,
  DEFAULT_SEMANTIC_TIMEOUT_MS,
  MAX_SEMANTIC_SKIP_FOLDER_LIMIT,
  MAX_SEMANTIC_TIMEOUT_MS,
  MIN_SEMANTIC_SKIP_FOLDER_LIMIT,
  MIN_SEMANTIC_TIMEOUT_MS,
  type PortraitFreshness,
  type RecommendationSettings,
  type RecommendationStrategy,
} from "../recommendation/types";
import type { PreferenceSummary } from "../recommendation/confirmed-preferences";
export type RecommendationView = {
  mode: "loading" | "off" | "setup" | "on" | "error";
  setupId: number;
  saving: boolean;
};
export interface RecommendationSettingsController {
  setEnabled(target: boolean): Promise<void>;
  completeSetup(setupId: number): Promise<void>;
  cancelSetup(): void;
  serviceChanged(config: PublicConfig): void;
  attachService(root: HTMLElement): void;
  subscribe(listener: (view: RecommendationView) => void): () => void;
}
export function mountRecommendationSettings(
  root: HTMLElement,
  advancedRoot?: HTMLElement,
): RecommendationSettingsController {
  const section = document.createElement("section");
  section.className = "option-card";
  const heading = document.createElement("h2");
  heading.textContent = t("AI 推荐");
  const disclosure = document.createElement("p");
  disclosure.textContent = t(
    "开启后，打开收藏面板时会自动推荐目录，可能收费。手动收藏免费，保存前由你确认。",
  );
  const dataDetails = document.createElement("details");
  dataDetails.className = "settings-details compact";
  const dataSummary = document.createElement("summary");
  dataSummary.textContent = t("发送内容与费用");
  const dataText = document.createElement("p");
  dataText.className = "muted";
  dataText.textContent = t(
    "会发送当前页标题、去掉参数的网址、简介和部分正文，以及相关目录路径、收藏标题和目录用途说明。不读取输入框，不保存完整正文。推荐、深入分析和测试连接可能收费；点“确认收藏”保存书签时，不会再调用 AI。配置中收起或展开的箭头，只控制显示，不会关闭功能。",
  );
  dataDetails.append(dataSummary, dataText);
  const label = document.createElement("label"),
    enabled = document.createElement("input");
  enabled.type = "checkbox";
  enabled.id = "recommendation-enabled";
  enabled.disabled = true;
  const switchStatus = createStatusBadge();
  switchStatus.set("neutral", t("读取中"));
  heading.append(switchStatus.element);
  label.className = "check-row";
  const switchLabel = document.createElement("span");
  switchLabel.className = "check-label";
  switchLabel.textContent = t(" 打开收藏面板时，自动推荐目录");
  label.append(enabled, switchLabel);
  const excludeLabel = document.createElement("label");
  excludeLabel.textContent = t("每行填写一个网站地址");
  const excludes = document.createElement("textarea");
  excludes.setAttribute("aria-label", t("不使用 AI 的网站"));
  excludes.placeholder = "https://example.com";
  excludes.disabled = true;
  const note = document.createElement("p");
  note.className = "muted";
  note.textContent = t(
    "打开这些网站时，不会调用 AI，仍可手动收藏。每行填一个网站，点击“保存排除网站”生效。修改后，“参考收藏”需要更新参考资料；已发送的数据无法撤回。",
  );
  let savedEnabled = false,
    savedStrategy: RecommendationStrategy = "fast",
    savedPortraitFreshness: PortraitFreshness = DEFAULT_PORTRAIT_FRESHNESS,
    savedSkipLimit = DEFAULT_SEMANTIC_SKIP_FOLDER_LIMIT,
    savedTimeoutMs = DEFAULT_SEMANTIC_TIMEOUT_MS,
    savedOrigins: string[] = [],
    savedRevision = 0,
    initialized = false,
    saving = false,
    setup = false,
    intent = false,
    loadFailed = false,
    setupId = 0;
  const strategyLabel = document.createElement("label");
  strategyLabel.className = "strategy-row";
  strategyLabel.textContent = t("推荐速度策略");
  const strategySelect = document.createElement("select");
  strategySelect.id = "recommendation-strategy";
  strategySelect.disabled = true;
  strategySelect.append(
    new Option(t("极速优先（推荐 · 单次精排，低延迟）"), "fast"),
    new Option(t("全量扫描（大目录多轮深度比较）"), "thorough"),
  );
  strategyLabel.append(strategySelect);
  strategyLabel.hidden = true;

  const policyDetails = document.createElement("details");
  policyDetails.id = "recommendation-advanced-policy";
  policyDetails.className = "settings-details compact";
  policyDetails.hidden = true;
  const policySummary = document.createElement("summary");
  policySummary.textContent = t("高级推荐策略");
  const policyMeta = document.createElement("span");
  policyMeta.className = "settings-summary-meta";
  policySummary.append(policyMeta);

  const freshnessLabel = document.createElement("label");
  freshnessLabel.textContent = t("目录说明失效策略");
  const freshnessSelect = document.createElement("select");
  freshnessSelect.id = "portrait-freshness";
  freshnessSelect.disabled = true;
  freshnessSelect.append(
    new Option(t("软过期（推荐 · 少量书签变动仍沿用旧说明）"), "soft"),
    new Option(t("严格刷新（目录或书签变化即失效）"), "strict"),
  );
  freshnessSelect.value = savedPortraitFreshness;
  freshnessLabel.append(freshnessSelect);

  const skipLimitLabel = document.createElement("label");
  skipLimitLabel.textContent = t("跳过向量召回的目录数上限（0–350）");
  const skipLimitInput = document.createElement("input");
  skipLimitInput.id = "semantic-skip-folder-limit";
  skipLimitInput.type = "number";
  skipLimitInput.min = String(MIN_SEMANTIC_SKIP_FOLDER_LIMIT);
  skipLimitInput.max = String(MAX_SEMANTIC_SKIP_FOLDER_LIMIT);
  skipLimitInput.step = "1";
  skipLimitInput.value = String(savedSkipLimit);
  skipLimitInput.disabled = true;
  skipLimitLabel.append(skipLimitInput);
  const skipLimitNote = document.createElement("p");
  skipLimitNote.className = "muted";
  skipLimitNote.textContent = t(
    "Fast 模式下，可用目录数不超过此阈值时跳过向量请求；设 0 表示始终启用，默认 32。",
  );

  const timeoutLabel = document.createElement("label");
  timeoutLabel.textContent = t("Fast 模式向量等待上限（毫秒，100–5000）");
  const timeoutInput = document.createElement("input");
  timeoutInput.id = "semantic-timeout-ms";
  timeoutInput.type = "number";
  timeoutInput.min = String(MIN_SEMANTIC_TIMEOUT_MS);
  timeoutInput.max = String(MAX_SEMANTIC_TIMEOUT_MS);
  timeoutInput.step = "50";
  timeoutInput.value = String(savedTimeoutMs);
  timeoutInput.disabled = true;
  timeoutLabel.append(timeoutInput);
  const timeoutNote = document.createElement("p");
  timeoutNote.className = "muted";
  timeoutNote.textContent = t(
    "超过此时间未返回即放弃等待向量召回，避免拖慢推荐，默认 800。",
  );

  const savePolicyBtn = document.createElement("button");
  savePolicyBtn.type = "button";
  savePolicyBtn.id = "save-recommendation-policy";
  savePolicyBtn.className = "primary";
  savePolicyBtn.textContent = t("保存高级策略");
  savePolicyBtn.disabled = true;
  const policyActions = document.createElement("div");
  policyActions.className = "actions";
  policyActions.append(savePolicyBtn);
  const policyStatus = document.createElement("p");
  policyStatus.setAttribute("role", "status");
  policyStatus.className = "muted";

  policyDetails.append(
    policySummary,
    strategyLabel,
    freshnessLabel,
    skipLimitLabel,
    skipLimitNote,
    timeoutLabel,
    timeoutNote,
    policyActions,
    policyStatus,
  );

  function policyDirty() {
    return (
      freshnessSelect.value !== savedPortraitFreshness ||
      skipLimitInput.value.trim() !== String(savedSkipLimit) ||
      timeoutInput.value.trim() !== String(savedTimeoutMs)
    );
  }
  let service: PublicConfig | undefined;
  let serviceKnown = false;
  const listeners = new Set<(view: RecommendationView) => void>();
  const serviceDetails = document.createElement("details");
  serviceDetails.id = "recommendation-service";
  serviceDetails.className = "settings-details recommendation-service";
  serviceDetails.hidden = true;
  const serviceSummary = document.createElement("summary");
  serviceDetails.append(serviceSummary);
  enabled.setAttribute("aria-controls", serviceDetails.id);
  let lastMode: RecommendationView["mode"] = "loading";
  function serviceReady() {
    return !!service?.hasCredential && !!service.model.trim();
  }
  function view(): RecommendationView {
    return {
      mode: !initialized
        ? loadFailed
          ? "error"
          : "loading"
        : setup
          ? "setup"
          : savedEnabled
            ? "on"
            : "off",
      setupId,
      saving,
    };
  }
  function render() {
    const value = view();
    enabled.checked = intent;
    enabled.disabled = !initialized || saving;
    if (saving)
      switchStatus.set(
        "pending",
        intent === savedEnabled
          ? t("保存中")
          : intent
            ? t("正在开启")
            : t("正在关闭"),
      );
    else if (value.mode === "setup") switchStatus.set("pending", t("待配置"));
    else if (value.mode === "on") switchStatus.set("success", t("已开启"));
    else if (value.mode === "loading") switchStatus.set("neutral", t("读取中"));
    else if (value.mode === "error")
      switchStatus.set("inactive", t("读取失败"));
    else switchStatus.set("neutral", t("未开启"));
    const showing = value.mode === "setup" || value.mode === "on";
    serviceDetails.hidden = !showing;
    serviceSummary.textContent =
      value.mode === "setup"
        ? t("完成 AI 推荐配置")
        : serviceReady()
          ? t(
              "服务配置 · {0} · {1}",
              service!.provider === "Custom" ? t("自定义") : service!.provider,
              service!.model,
            )
          : t("服务配置");
    if (value.mode !== lastMode) serviceDetails.open = value.mode === "setup";
    strategyLabel.hidden = value.mode !== "on";
    strategySelect.value = savedStrategy;
    strategySelect.disabled = !initialized || saving;
    policyDetails.hidden = value.mode !== "on";
    freshnessSelect.disabled =
      skipLimitInput.disabled =
      timeoutInput.disabled =
      savePolicyBtn.disabled =
        !initialized || saving;
    policyMeta.textContent = policyDirty()
      ? t("有未保存的修改")
      : savedStrategy === "thorough"
        ? savedPortraitFreshness === "strict"
          ? t(
              "全量 · 严格刷新 · {0} 目录 · {1}ms",
              savedSkipLimit,
              savedTimeoutMs,
            )
          : t(
              "全量 · 软过期 · {0} 目录 · {1}ms",
              savedSkipLimit,
              savedTimeoutMs,
            )
        : savedPortraitFreshness === "strict"
          ? t("严格刷新 · {0} 目录 · {1}ms", savedSkipLimit, savedTimeoutMs)
          : t("软过期 · {0} 目录 · {1}ms", savedSkipLimit, savedTimeoutMs);
    dataDetails.hidden = !showing;
    exclusions.hidden = value.mode !== "on";
    excludeCount.textContent =
      excludes.value.trim() !== savedOrigins.join("\n")
        ? t("有未保存的修改")
        : t("已排除 {0} 个网站", savedOrigins.length);
    lastMode = value.mode;
    for (const listener of listeners) listener(value);
  }
  function beginSetup() {
    intent = true;
    setup = true;
    setupId++;
    status.textContent = t("完成配置后才会启用。");
    render();
    serviceDetails.querySelector<HTMLInputElement>('[name="jev-key"]')?.focus();
  }
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "danger-btn";
  clear.textContent = t("清除学习记录");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const feedbackStats = document.createElement("p");
  feedbackStats.setAttribute("role", "status");
  feedbackStats.className = "preference-summary";
  const refreshStats = document.createElement("button");
  refreshStats.type = "button";
  refreshStats.textContent = t("刷新记录数量");
  let statsRevision = 0;
  async function readStats() {
    const revision = ++statsRevision;
    refreshStats.disabled = true;
    try {
      const s = await rpc<PreferenceSummary>({ type: "preference-summary" });
      if (revision !== statsRevision) return;
      feedbackStats.textContent = t(
        "可参考的手选记录：{0} 条。这是记录数量，不是准确率。",
        s.learningEligible,
      );
    } catch {
      if (revision === statsRevision)
        feedbackStats.textContent = t("本地学习统计读取失败，可点击刷新重试。");
    } finally {
      if (revision === statsRevision) refreshStats.disabled = false;
    }
  }
  refreshStats.onclick = () => void readStats();
  const exclusions = document.createElement("details");
  exclusions.className = "settings-details settings-group";
  const excludeSummary = document.createElement("summary");
  excludeSummary.textContent = t("排除网站");
  const excludeCount = document.createElement("span");
  excludeCount.className = "settings-summary-meta";
  excludeSummary.append(excludeCount);
  const exclusionsStatus = document.createElement("p");
  exclusionsStatus.setAttribute("role", "status");
  const saveExclusions = document.createElement("button");
  saveExclusions.type = "button";
  saveExclusions.className = "primary";
  saveExclusions.textContent = t("保存排除网站");
  saveExclusions.disabled = true;
  const exclusionsActions = document.createElement("div");
  exclusionsActions.className = "actions";
  exclusionsActions.append(saveExclusions);
  exclusions.append(
    excludeSummary,
    excludeLabel,
    excludes,
    note,
    exclusionsActions,
    exclusionsStatus,
  );
  section.append(
    heading,
    disclosure,
    label,
    status,
    serviceDetails,
    policyDetails,
    dataDetails,
    exclusions,
  );
  root.append(section);
  (document.querySelector("#ai-site-settings") ?? section).append(exclusions);
  const learning = document.createElement("details");
  learning.className = "settings-details compact";
  const learningSummary = document.createElement("summary");
  learningSummary.textContent = t("收藏记录");
  const learningNote = document.createElement("p");
  learningNote.className = "muted";
  learningNote.textContent = t(
    "记住你手动选过的目录，帮助以后推荐，不额外收费。清除记录不会删除书签。",
  );
  const learningStatus = document.createElement("p");
  learningStatus.setAttribute("role", "status");
  const learningActions = document.createElement("div");
  learningActions.className = "actions";
  learningActions.append(refreshStats, clear);
  learning.append(
    learningSummary,
    learningNote,
    feedbackStats,
    learningActions,
    learningStatus,
  );
  (advancedRoot ?? root).append(learning);
  void readStats();
  const loaded = rpc<RecommendationSettings>({
    type: "recommendation-settings-get",
  })
    .then((settings) => {
      savedEnabled = settings.enabled;
      savedStrategy = settings.strategy ?? "fast";
      savedPortraitFreshness =
        settings.portraitFreshness ?? DEFAULT_PORTRAIT_FRESHNESS;
      savedSkipLimit =
        settings.semanticSkipFolderLimit ?? DEFAULT_SEMANTIC_SKIP_FOLDER_LIMIT;
      savedTimeoutMs =
        settings.semanticTimeoutMs ?? DEFAULT_SEMANTIC_TIMEOUT_MS;
      savedOrigins = settings.excludedOrigins;
      savedRevision = settings.revision;
      intent = savedEnabled;
      if (savedEnabled && serviceKnown && !serviceReady()) setup = true;
      excludes.value = savedOrigins.join("\n");
      freshnessSelect.value = savedPortraitFreshness;
      skipLimitInput.value = String(savedSkipLimit);
      timeoutInput.value = String(savedTimeoutMs);
      initialized = true;
      excludes.disabled = saveExclusions.disabled = false;
      render();
    })
    .catch(() => {
      loadFailed = true;
      status.textContent = t("设置读取失败，请重新打开设置页。");
      render();
    });
  type PolicyPatch = {
    strategy?: RecommendationStrategy;
    portraitFreshness?: PortraitFreshness;
    semanticSkipFolderLimit?: number;
    semanticTimeoutMs?: number;
  };
  async function persist(
    target: boolean,
    origins: string[],
    permission?: Promise<boolean>,
    patch?: PolicyPatch,
  ) {
    if (saving) throw Error(t("正在保存，请稍后重试。"));
    const savingExclusions = origins !== savedOrigins;
    const savingPolicy =
      patch?.portraitFreshness !== undefined ||
      patch?.semanticSkipFolderLimit !== undefined ||
      patch?.semanticTimeoutMs !== undefined;
    saving = true;
    enabled.disabled =
      excludes.disabled =
      saveExclusions.disabled =
      strategySelect.disabled =
      freshnessSelect.disabled =
      skipLimitInput.disabled =
      timeoutInput.disabled =
      savePolicyBtn.disabled =
        true;
    render();
    try {
      if (target && !savedEnabled) {
        if (permission && !(await permission))
          throw Error(t("未开启：请允许访问推荐服务地址后重试。"));
        const configs = await rpc<PublicConfig[]>({ type: "ai-get" });
        const service = configs.find((c) => c.capability === "jev");
        if (!service?.hasCredential || !service.model.trim()) {
          setup = true;
          throw Error(t("请完成服务配置后再开启。"));
        }
        const granted = await chrome.permissions.contains({
          origins: [`${new URL(endpoint(service.endpoint)).origin}/*`],
        });
        if (!granted)
          throw Error(t("请重新开启 AI 推荐，并按提示允许访问服务地址。"));
      }
      const current = await rpc<RecommendationSettings>({
        type: "recommendation-settings-get",
      });
      if (
        current.revision !== savedRevision &&
        (current.enabled !== savedEnabled ||
          (current.strategy ?? "fast") !== savedStrategy ||
          (current.portraitFreshness ?? DEFAULT_PORTRAIT_FRESHNESS) !==
            savedPortraitFreshness ||
          (current.semanticSkipFolderLimit ??
            DEFAULT_SEMANTIC_SKIP_FOLDER_LIMIT) !== savedSkipLimit ||
          (current.semanticTimeoutMs ?? DEFAULT_SEMANTIC_TIMEOUT_MS) !==
            savedTimeoutMs ||
          JSON.stringify(current.excludedOrigins) !==
            JSON.stringify(savedOrigins))
      )
        throw Error(t("设置已改变，请刷新设置页后重试。"));
      const saved = await rpc<RecommendationSettings>({
        type: "recommendation-settings-set",
        expectedRevision: current.revision,
        enabled: target,
        ...(patch?.strategy ? { strategy: patch.strategy } : {}),
        ...(patch?.portraitFreshness !== undefined
          ? { portraitFreshness: patch.portraitFreshness }
          : {}),
        ...(patch?.semanticSkipFolderLimit !== undefined
          ? { semanticSkipFolderLimit: patch.semanticSkipFolderLimit }
          : {}),
        ...(patch?.semanticTimeoutMs !== undefined
          ? { semanticTimeoutMs: patch.semanticTimeoutMs }
          : {}),
        excludedOrigins: origins,
      });
      savedEnabled = saved.enabled;
      savedStrategy = saved.strategy ?? "fast";
      savedPortraitFreshness =
        saved.portraitFreshness ??
        patch?.portraitFreshness ??
        savedPortraitFreshness;
      savedSkipLimit =
        saved.semanticSkipFolderLimit ??
        patch?.semanticSkipFolderLimit ??
        savedSkipLimit;
      savedTimeoutMs =
        saved.semanticTimeoutMs ?? patch?.semanticTimeoutMs ?? savedTimeoutMs;
      savedOrigins = saved.excludedOrigins;
      savedRevision = saved.revision;
      if (savingExclusions) excludes.value = savedOrigins.join("\n");
      if (savingPolicy) {
        freshnessSelect.value = savedPortraitFreshness;
        skipLimitInput.value = String(savedSkipLimit);
        timeoutInput.value = String(savedTimeoutMs);
      }
      intent = savedEnabled;
      setup = false;
      setupId++;
      status.textContent = "";
    } catch (error) {
      intent = savedEnabled || setup;
      if (!savingExclusions && !savingPolicy) {
        status.textContent =
          error instanceof Error
            ? t(error.message)
            : t("保存失败，已恢复原设置。");
      }
      throw error;
    } finally {
      saving = false;
      excludes.disabled =
        saveExclusions.disabled =
        strategySelect.disabled =
        freshnessSelect.disabled =
        skipLimitInput.disabled =
        timeoutInput.disabled =
        savePolicyBtn.disabled =
          false;
      render();
    }
  }
  function cancelSetup() {
    if (saving) return;
    intent = false;
    if (savedEnabled) {
      void persist(false, savedOrigins).catch(() => {});
      return;
    }
    setup = false;
    setupId++;
    status.textContent = "";
    render();
  }
  enabled.addEventListener("change", () => {
    if (!initialized || saving) return;
    const target = enabled.checked;
    intent = target;
    if (!target && !savedEnabled) {
      cancelSetup();
      return;
    }
    if (target && !serviceReady()) {
      beginSetup();
      return;
    }
    let permission: Promise<boolean> | undefined;
    if (target && !savedEnabled) {
      try {
        permission = chrome.permissions.request({
          origins: [`${new URL(endpoint(service!.endpoint)).origin}/*`],
        });
      } catch {
        intent = savedEnabled;
        status.textContent = t("服务地址无效，请重新配置。");
        render();
        return;
      }
    }
    void persist(target, savedOrigins, permission).catch(() => {});
  });
  strategySelect.addEventListener("change", () => {
    if (!initialized || saving) return;
    const next = strategySelect.value as RecommendationStrategy;
    void persist(savedEnabled, savedOrigins, undefined, {
      strategy: next,
    }).catch(() => {});
  });
  for (const field of [freshnessSelect, skipLimitInput, timeoutInput]) {
    field.addEventListener("input", () => {
      field.removeAttribute("aria-invalid");
      policyStatus.textContent = "";
      render();
    });
    field.addEventListener("change", () => {
      field.removeAttribute("aria-invalid");
      policyStatus.textContent = "";
      render();
    });
  }
  savePolicyBtn.addEventListener("click", () => {
    if (!initialized || saving) return;
    skipLimitInput.removeAttribute("aria-invalid");
    timeoutInput.removeAttribute("aria-invalid");
    policyStatus.textContent = "";
    const skipRaw = skipLimitInput.value.trim();
    const skipNum = /^-?\d+$/.test(skipRaw) ? Number(skipRaw) : NaN;
    if (
      !Number.isInteger(skipNum) ||
      skipNum < MIN_SEMANTIC_SKIP_FOLDER_LIMIT ||
      skipNum > MAX_SEMANTIC_SKIP_FOLDER_LIMIT
    ) {
      skipLimitInput.setAttribute("aria-invalid", "true");
      policyStatus.textContent = t(
        "跳过向量召回的目录数上限需为 0–350 之间的整数。",
      );
      skipLimitInput.focus();
      return;
    }
    const timeoutRaw = timeoutInput.value.trim();
    const timeoutNum = /^-?\d+$/.test(timeoutRaw) ? Number(timeoutRaw) : NaN;
    if (
      !Number.isInteger(timeoutNum) ||
      timeoutNum < MIN_SEMANTIC_TIMEOUT_MS ||
      timeoutNum > MAX_SEMANTIC_TIMEOUT_MS
    ) {
      timeoutInput.setAttribute("aria-invalid", "true");
      policyStatus.textContent = t(
        "Fast 模式向量等待上限需为 100–5000 之间的整数（毫秒）。",
      );
      timeoutInput.focus();
      return;
    }
    const freshness: PortraitFreshness =
      freshnessSelect.value === "strict" ? "strict" : "soft";
    void persist(savedEnabled, savedOrigins, undefined, {
      portraitFreshness: freshness,
      semanticSkipFolderLimit: skipNum,
      semanticTimeoutMs: timeoutNum,
    })
      .then(() => {
        policyStatus.textContent = t("高级策略已保存。");
      })
      .catch((error) => {
        policyStatus.textContent =
          error instanceof Error ? t(error.message) : t("保存失败，请重试。");
      });
  });
  excludes.addEventListener("input", () => {
    exclusionsStatus.textContent = "";
    render();
  });
  saveExclusions.onclick = () => {
    const origins = excludes.value
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    void persist(savedEnabled, origins)
      .then(() => {
        exclusionsStatus.textContent = t("排除网站已保存。");
        void readStats();
      })
      .catch((error) => {
        exclusionsStatus.textContent =
          error instanceof Error ? t(error.message) : t("保存失败，请重试。");
      });
  };
  clear.onclick = () => {
    clear.disabled = true;
    void rpc({ type: "clear-preferences" })
      .then(() => {
        learningStatus.textContent = t(
          "学习记录已停用，书签未改动。之后的手动选择会重新积累记录。",
        );
        void readStats();
      })
      .catch(() => {
        learningStatus.textContent = t("未能清除，请重试。");
      })
      .finally(() => {
        clear.disabled = false;
      });
  };
  render();
  return {
    cancelSetup,
    attachService(root) {
      serviceDetails.append(root);
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(view());
      return () => {
        listeners.delete(listener);
      };
    },
    serviceChanged(config) {
      if (config.capability !== "jev") return;
      service = config;
      serviceKnown = true;
      if (savedEnabled && !serviceReady()) {
        setup = true;
        intent = true;
      }
      render();
    },
    async completeSetup(id) {
      await loaded;
      if (!initialized) throw Error(t("推荐设置读取失败，请重新打开设置页。"));
      if (!setup || !intent || id !== setupId)
        throw Error(t("服务信息已保存，开启操作已取消。"));
      if (saving) throw Error(t("正在保存，请稍后重试。"));
      await persist(true, savedOrigins);
    },
    async setEnabled(target: boolean) {
      await loaded;
      if (!initialized) throw Error(t("推荐设置读取失败，请重新打开设置页。"));
      if (saving) throw Error(t("推荐设置正在保存，请稍后重试。"));
      if (target !== savedEnabled) await persist(target, savedOrigins);
      else if (!target) {
        intent = false;
        setup = false;
        setupId++;
        render();
      }
    },
  };
}
