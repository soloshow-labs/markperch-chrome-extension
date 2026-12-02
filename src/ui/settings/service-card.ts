import { t } from "../../i18n/index";
import { getLanguage } from "../../i18n/core";
import { rpc } from "../rpc";
import { createStatusBadge } from "../status-badge";
import { PROFILES_CHANGED_EVENT } from "../provider-profiles-settings";
import { modelPresets } from "../../providers/models";
import {
  defaultProtocolFor,
  providerCatalog,
  providersForCapability,
} from "../../providers/catalog";
import type {
  RecommendationSettingsController,
  RecommendationView,
} from "../recommendation-settings";
import {
  defaults,
  endpoint,
  errorText,
  isLoopbackEndpoint,
  modelRevision,
  presets,
  resolveProtocol,
  type Capability,
  type ErrorCode,
  type Protocol,
  type Provider,
  type PublicConfig,
  type PublicProviderProfile,
} from "../../providers/config";
import type { RecommendationSettings } from "../../recommendation/types";
import type { IndexProgress } from "../../indexing/types";

export function referenceUpdating(
  job: IndexProgress | undefined,
  config: PublicConfig,
) {
  return (
    !!job &&
    !job.stale &&
    job.configRevision === modelRevision(config) &&
    (job.status === "pending" || job.status === "running")
  );
}

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

const names: Record<Capability, string> = {
  jev: "推荐服务",
  text: "网页分析",
  embedding: "参考收藏",
};

export interface ServiceCardState {
  isInitialized: () => boolean;
  isLoadFailed: () => boolean;
  getSemanticEnabled: () => boolean | null;
  setSemanticEnabled: (value: boolean | null) => void;
  isSemanticBusy: () => boolean;
  setSemanticBusy: (value: boolean) => void;
  isSemanticLoadFailed: () => boolean;
  getIndexJobs: () => IndexProgress[] | null;
  getSharedProfiles: () => PublicProviderProfile[];
  setSharedProfiles: (profiles: PublicProviderProfile[]) => void;
  getRecommendationView: () => RecommendationView;
  reloadSemantic: () => Promise<void>;
  isJevChatReady: () => boolean;
  refreshOtherCardsProfiles: (sourceCard: ServiceCardHandle) => void;
  notifyJevChanged: () => void;
}

export interface ServiceCardHandle {
  element: HTMLElement;
  apply: (config: PublicConfig) => void;
  syncBackendConfig: (config: PublicConfig) => void;
  current: () => PublicConfig | null;
  savedConfig: () => PublicConfig;
  isUnchanged: () => boolean;
  lock: () => void;
  reset: () => void;
  syncProfiles: () => void;
}

function profileSupportsCapability(
  profile: PublicProviderProfile,
  cap: Capability,
): boolean {
  if (!profile.hasCredential) return false;
  if (!providerCatalog[profile.provider]?.capabilities.includes(cap))
    return false;
  if (cap === "embedding") {
    return (
      profile.protocol !== "anthropic" && profile.protocol !== "typesafe-jev"
    );
  }
  if (cap === "text") {
    return profile.protocol !== "typesafe-jev";
  }
  return true;
}

function pickBestFetchedModel(
  list: readonly string[],
  cap: Capability,
): string {
  if (!list.length) return "";
  if (cap === "embedding") {
    return list.find((m) => /embed|bge|minilm|e5/i.test(m)) ?? list[0]!;
  }
  return list.find((m) => !/embed|bge-|rerank/i.test(m)) ?? list[0]!;
}

export function createServiceCard(options: {
  capability: Capability;
  root: HTMLElement;
  advancedRoot: HTMLElement;
  recommendation?: RecommendationSettingsController;
  state: ServiceCardState;
}): ServiceCardHandle {
  const {
    capability,
    root,
    advancedRoot,
    recommendation,
    state: coord,
  } = options;

  const card = node("section");
  card.className = "option-card";
  card.dataset.capability = capability;
  const heading = node("h2", t(names[capability]));
  heading.hidden = capability === "jev" && !!recommendation;
  if (capability !== "jev") {
    const optional = node("span", t("可选"));
    optional.className = "optional-badge";
    heading.append(optional);
  }
  const description = node(
    "p",
    capability === "jev"
      ? t(
          "用于收藏目录推荐，支持主流大模型（OpenAI / Claude / Gemini / DeepSeek / 通义千问 / 本地 Ollama 等）、TypeSafe Jev 及自定义服务。",
        )
      : capability === "text"
        ? t(
            "用于“深入分析”当前网页，以及根据已有收藏生成目录说明。仅点击对应按钮时调用，可能收费。",
          )
        : t(
            "比较当前网页和已有目录的相似度，补充候选目录，辅助 AI 选择。先更新参考资料，之后随推荐使用，可能收费。",
          ),
  );
  description.className = "muted";
  const serviceBody = node("details");
  serviceBody.className = "settings-details optional-service";
  serviceBody.id = `${capability}-service-settings`;
  const serviceSummary = node("summary");
  serviceBody.append(serviceSummary);
  const semanticToggle = node("input");
  semanticToggle.type = "checkbox";
  semanticToggle.id = "semantic-enabled";
  semanticToggle.setAttribute("aria-controls", serviceBody.id);
  const semanticLabel = node("label");
  semanticLabel.className = "check-row";
  const semanticLabelText = node("span", t(" 推荐时参考已有收藏"));
  semanticLabelText.className = "check-label";
  semanticLabel.append(semanticToggle, semanticLabelText);
  const semanticFeedback = node("p");
  semanticFeedback.setAttribute("role", "status");
  const semanticReload = node("button", t("重新读取检索开关"));
  semanticReload.hidden = true;
  semanticReload.addEventListener("click", () => void coord.reloadSemantic());
  semanticToggle.addEventListener("change", () => {
    if (coord.isSemanticBusy() || coord.getSemanticEnabled() === null) return;
    const target = semanticToggle.checked;
    let permission: Promise<boolean>;
    try {
      permission =
        target && saved.hasCredential && saved.model.trim()
          ? chrome.permissions.request({
              origins: [`${new URL(endpoint(saved.endpoint)).origin}/*`],
            })
          : Promise.resolve(true);
    } catch {
      permission = Promise.reject(new Error(t("服务地址无效，请修改后重试。")));
    }
    coord.setSemanticBusy(true);
    enabled();
    void permission
      .then(async (allowed) => {
        if (!allowed) throw Error(t("未开启：请允许访问此服务地址后重试。"));
        const settings = await rpc<RecommendationSettings>({
          type: "semantic-settings-set",
          enabled: target,
        });
        const nextSemanticEnabled = settings.semanticEnabled === true;
        coord.setSemanticEnabled(nextSemanticEnabled);
        if (nextSemanticEnabled !== target)
          throw Error(t("开关未保存，请重新读取后重试。"));
        semanticFeedback.textContent = "";
        if (target && !saved.hasCredential) serviceBody.open = true;
      })
      .catch((error) => {
        semanticFeedback.textContent =
          error instanceof Error ? t(error.message) : t("操作未完成，请重试。");
      })
      .finally(() => {
        coord.setSemanticBusy(false);
        enabled();
      });
  });

  const provider = node("select"),
    protocolSelect = node("select"),
    protocolLabel = node("label", t("接口协议")),
    profileSelect = node("select"),
    profileLabel = node("label", t("复用共享账号（可选）")),
    base = node("input"),
    model = node("input"),
    modelPicker = node("select"),
    fetchModelsButton = node("button", t("拉取模型")),
    customModelLabel = node("label", t("自定义模型名称")),
    dimensions = node("input"),
    dimensionsLabel = node("label", t("向量维度（可选，留空默认）")),
    secret = node("input"),
    shareKeyCheck = node("input"),
    shareKeyLabel = node("label");
  fetchModelsButton.type = "button";
  fetchModelsButton.className = "fetch-models";
  protocolSelect.name = `${capability}-protocol`;
  for (const [val, labelText] of [
    ["openai", t("OpenAI 兼容（/chat/completions）")],
    ...(capability !== "embedding"
      ? ([["anthropic", t("Anthropic 原生（/messages）")]] as const)
      : []),
    ...(capability === "jev"
      ? ([["typesafe-jev", t("TypeSafe Jev（/systemone）")]] as const)
      : []),
  ] as const) {
    const opt = node("option", labelText);
    opt.value = val;
    protocolSelect.append(opt);
  }
  protocolLabel.append(protocolSelect);
  profileSelect.name = `${capability}-profile`;
  profileLabel.append(profileSelect);
  dimensions.type = "number";
  dimensions.name = `${capability}-dimensions`;
  dimensions.min = "64";
  dimensions.max = "8192";
  dimensions.placeholder = t("例如 512 或 1024");
  dimensionsLabel.append(dimensions);
  shareKeyCheck.type = "checkbox";
  shareKeyCheck.name = `${capability}-share-key`;
  shareKeyLabel.className = "check-row share-key-row";
  const shareKeyText = node("span", t(" 保存为共享账号，供其他功能复用"));
  shareKeyText.className = "check-label muted";
  shareKeyLabel.append(shareKeyCheck, shareKeyText);

  modelPicker.name = `${capability}-model-preset`;
  customModelLabel.append(model);
  let fetchedModels: string[] = [];
  function effectiveProtocol(): Protocol {
    return provider.value === "Custom"
      ? (protocolSelect.value as Protocol)
      : defaultProtocolFor(provider.value as Provider);
  }
  function isLocalNoAuth(): boolean {
    const meta = providerCatalog[provider.value as Provider];
    return (
      isLoopbackEndpoint(base.value) &&
      (!meta?.requiresKey || (!secret.value && !saved.hasCredential))
    );
  }
  function syncProfilePicker() {
    const currentValue = profileSelect.value;
    profileSelect.replaceChildren();
    const own = node("option", t("本项独立填写 API Key"));
    own.value = "";
    profileSelect.append(own);
    const compatible = coord
      .getSharedProfiles()
      .filter((p) => profileSupportsCapability(p, capability));
    for (const p of compatible) {
      const opt = node(
        "option",
        `${p.name} (${p.provider === "Custom" ? t("自定义") : p.provider})`,
      );
      opt.value = p.id;
      profileSelect.append(opt);
    }
    profileLabel.hidden = compatible.length === 0;
    if (compatible.some((p) => p.id === currentValue))
      profileSelect.value = currentValue;
    else if (
      saved.profileId &&
      compatible.some((p) => p.id === saved.profileId)
    )
      profileSelect.value = saved.profileId;
    else profileSelect.value = "";
  }
  function syncModelPicker() {
    const presetsList = modelPresets(capability, provider.value as Provider);
    const merged = [...new Set([...presetsList, ...fetchedModels])];
    modelPicker.replaceChildren();
    for (const [value, text] of [
      ["", t("请选择模型")],
      ...merged.map((id) => [id, id]),
      ["__custom__", t("自定义模型")],
    ]) {
      const option = node("option", text);
      option.value = value!;
      modelPicker.append(option);
    }
    modelPicker.value = merged.includes(model.value)
      ? model.value
      : model.value
        ? "__custom__"
        : "";
    customModelLabel.hidden = modelPicker.value !== "__custom__";
    protocolLabel.hidden = provider.value !== "Custom";
  }
  for (const name of providersForCapability(capability)) {
    const option = node(
      "option",
      name === "Custom"
        ? t("自定义")
        : name === "Ollama"
          ? t("Ollama（本地）")
          : name,
    );
    option.value = name;
    provider.append(option);
  }
  base.type = "url";
  base.maxLength = 2048;
  model.maxLength = 256;
  model.placeholder = t("填写服务商提供的模型名称");
  secret.type = "password";
  secret.autocomplete = "new-password";
  secret.maxLength = 8192;
  secret.spellcheck = false;
  secret.setAttribute("autocapitalize", "off");
  provider.name = `${capability}-provider`;
  base.name = `${capability}-endpoint`;
  model.name = `${capability}-model`;
  secret.name = `${capability}-key`;
  let saved = defaults(capability),
    busy = false,
    protocolManuallyEdited = false,
    shareKeyManuallyToggled = false,
    ollamaDetectSeq = 0;
  let lastTest:
    { success: boolean; errorCode?: ErrorCode; checkedAt?: number } | undefined;
  let testing = false;
  const badge = createStatusBadge();
  if (!(capability === "jev" && recommendation)) heading.append(badge.element);
  const usageState = node("p");
  usageState.dataset.serviceStatus = capability;
  usageState.hidden = capability === "jev" && !!recommendation;
  usageState.setAttribute("role", "status");
  const state = node("p");
  state.setAttribute("role", "status");
  state.className = "muted";
  const testHistory = node("p");
  testHistory.className = "muted";
  testHistory.hidden = true;
  testHistory.dataset.connectionHistory = capability;
  state.id = `${capability}-feedback`;
  model.setAttribute("aria-describedby", state.id);
  modelPicker.setAttribute("aria-describedby", state.id);
  secret.setAttribute("aria-describedby", state.id);
  const isRecommendationService = capability === "jev" && !!recommendation;
  const save = node(
      "button",
      capability === "jev" ? t("保存服务信息") : t("保存配置"),
    ),
    cancel = node("button", t("取消")),
    test = node("button", t("测试连接（可能收费）")),
    clear = node("button", t("清除 API Key"));
  save.className = "primary";
  cancel.className = "quiet";
  clear.className = "danger-btn";

  function parsedDimensions(): number | undefined {
    const raw = dimensions.value.trim();
    if (!raw) return undefined;
    const num = Number(raw);
    return Number.isInteger(num) ? num : NaN;
  }
  function unchanged() {
    return (
      provider.value === saved.provider &&
      effectiveProtocol() === resolveProtocol(saved) &&
      base.value === saved.endpoint &&
      model.value === saved.model &&
      (profileSelect.value || undefined) === saved.profileId &&
      (capability !== "embedding" || parsedDimensions() === saved.dimensions) &&
      !secret.value
    );
  }
  function showUsageStatus() {
    const initialized = coord.isInitialized();
    const loadFailed = coord.isLoadFailed();
    const semanticEnabled = coord.getSemanticEnabled();
    const semanticBusy = coord.isSemanticBusy();
    const semanticLoadFailed = coord.isSemanticLoadFailed();
    const indexJobs = coord.getIndexJobs();

    const checkedAt = unchanged() ? lastTest?.checkedAt : undefined;
    testHistory.hidden = !checkedAt;
    testHistory.textContent = checkedAt
      ? t(
          "上次测试：{0}。仅代表当时结果，重开页面不会自动重测。",
          new Intl.DateTimeFormat(getLanguage() === "en" ? "en" : "zh-CN", {
            dateStyle: "short",
            timeStyle: "medium",
          }).format(new Date(checkedAt)),
        )
      : "";
    badge.element.title = testHistory.textContent;
    const prefix = t("当前状态：");
    let message: string;
    if (!initialized)
      message = loadFailed
        ? t("读取失败，请重新读取服务配置。")
        : t("正在读取…");
    else if (capability === "embedding" && semanticEnabled === null)
      message = semanticLoadFailed
        ? t("无法读取开关，请重试。")
        : t("正在读取检索开关…");
    else if (capability === "embedding" && !semanticEnabled)
      message = t(
        "未开启，推荐时不会使用向量召回（推荐模型仍可能参考部分历史书签标题）。已保存的配置和目录资料会保留。",
      );
    else if (!unchanged()) message = t("有未保存的修改，保存后生效。");
    else if (!saved.hasCredential || !saved.model.trim())
      message =
        capability === "jev"
          ? t("未配置。填写 API Key 后保存。")
          : t("未配置。填写模型名称和 API Key 后保存。");
    else if (lastTest && !lastTest.success)
      message = t(errorText[lastTest.errorCode ?? "network"]);
    else if (capability === "text")
      message = t(
        "已设置。仅在收藏面板点“深入分析”，或在目录说明页点击生成时使用；普通推荐不会调用此模型。",
      );
    else if (capability === "jev")
      message = t("服务信息已保存。是否自动推荐，请看下方“AI 推荐”开关。");
    else if (indexJobs === null)
      message = t("无法读取检索资料状态，请稍后重试。");
    else {
      const job = indexJobs.find((j) => j.id === "semantic");
      if (!job)
        message = t(
          "服务已设置。请点“更新参考资料”，完成后即可使用，不用先生成目录说明。",
        );
      else if (job.stale || job.configRevision !== modelRevision(saved))
        message = t(
          "参考资料需要更新。请点“更新参考资料”，不用重新填写 Key，也不用生成目录说明。",
        );
      else if (job.incompleteVectors)
        message = t(
          "上次只更新了一部分资料。请点“更新参考资料”继续，完成前不会用于推荐。",
        );
      else if (referenceUpdating(job, saved))
        message = t(
          "正在更新参考资料（{0}/{1} 个目录），完成前不会用于推荐。",
          job.cursor,
          job.total,
        );
      else if (job.status === "error" || job.status === "uncertain")
        message = t(
          "更新未完成，暂时不会用于推荐。请点“更新参考资料”重试，可能再次收费。",
        );
      else if (job.needsUpdate)
        message = t(
          "已有 {0} 个目录可供参考。部分资料有变化，可点“更新参考资料”补充；不会自动更新或收费。",
          job.usableVectors ?? 0,
        );
      else message = t("已准备好，推荐时会自动参考已有收藏，可能收费。");
    }
    if (!initialized)
      badge.set(
        loadFailed ? "inactive" : "neutral",
        loadFailed ? t("读取失败") : t("读取中"),
      );
    else if (capability === "embedding" && semanticEnabled === null)
      badge.set(
        semanticLoadFailed ? "inactive" : "neutral",
        semanticLoadFailed ? t("读取失败") : t("读取中"),
      );
    else if (capability === "embedding" && semanticBusy)
      badge.set("pending", t("保存中"));
    else if (capability === "embedding" && !semanticEnabled)
      badge.set("neutral", t("未开启"));
    else if (!unchanged()) badge.set("pending", t("待保存"));
    else if (!saved.hasCredential || !saved.model.trim())
      badge.set(
        capability === "embedding" ? "pending" : "inactive",
        capability === "embedding" ? t("待配置") : t("未配置"),
      );
    else if (testing) badge.set("pending", t("测试中"));
    else if (lastTest && !lastTest.success)
      badge.set("inactive", t("连接失败"));
    else if (capability === "text")
      badge.set(
        lastTest?.success ? "success" : "configured",
        lastTest?.success ? t("连接正常") : t("已配置 · 未测试"),
      );
    else if (capability === "jev") badge.set("configured", t("信息已保存"));
    else {
      const job = indexJobs?.find((j) => j.id === "semantic");
      if (referenceUpdating(job, saved)) badge.set("pending", t("更新中"));
      else if (
        job?.status === "ready" &&
        !job.incompleteVectors &&
        !job.stale &&
        job.configRevision === modelRevision(saved)
      )
        badge.set(
          "success",
          job.needsUpdate ? t("可用 · 待更新") : t("已就绪"),
        );
      else
        badge.set("pending", indexJobs === null ? t("状态未知") : t("待更新"));
    }
    const text = prefix + message;
    if (usageState.textContent !== text) usageState.textContent = text;
    usageState.hidden = capability === "jev" && !!recommendation;
  }

  function enabled() {
    const initialized = coord.isInitialized();
    const semanticEnabled = coord.getSemanticEnabled();
    const semanticBusy = coord.isSemanticBusy();
    const semanticLoadFailed = coord.isSemanticLoadFailed();
    const indexJobs = coord.getIndexJobs();
    const recommendationView = coord.getRecommendationView();

    showUsageStatus();
    serviceSummary.textContent =
      saved.hasCredential && saved.model.trim()
        ? t(
            "服务配置 · {0} · {1}",
            saved.provider === "Custom" ? t("自定义") : saved.provider,
            saved.model,
          )
        : capability === "text"
          ? t("设置网页分析")
          : t("设置参考收藏");
    if (capability === "text") {
      portraitHint.textContent = !initialized
        ? t("正在读取…")
        : saved.hasCredential && saved.model.trim()
          ? t("模型已设置。打开生成页面后，再点击生成才会调用模型。")
          : coord.isJevChatReady()
            ? t(
                "未单独配置；默认复用“AI 推荐”模型。打开生成页面后，再点击生成才会调用模型。",
              )
            : t("需要先配置“网页分析”的模型和 API Key，再来生成说明。");
    }
    if (capability === "embedding") {
      semanticToggle.checked = semanticEnabled === true;
      semanticToggle.disabled =
        semanticBusy || semanticEnabled === null || busy || !initialized;
      serviceBody.hidden = semanticEnabled !== true;
      const preparation = card.querySelector<HTMLElement>(".semantic-actions");
      if (preparation) preparation.hidden = semanticEnabled !== true;
      const update = card.querySelector<HTMLButtonElement>(
        "[data-semantic-update]",
      );
      if (update) {
        const job = indexJobs?.find((j) => j.id === "semantic");
        const running = referenceUpdating(job, saved);
        update.disabled = busy || semanticBusy || !initialized || running;
        update.textContent = running
          ? t("正在更新参考资料…")
          : t("更新参考资料（可能收费）");
      }
      semanticReload.hidden = !semanticLoadFailed;
    }
    const configuring =
      isRecommendationService && recommendationView.mode === "setup";
    const noChanges = saved.hasCredential && unchanged() && !configuring;
    cancel.hidden = !configuring;
    cancel.disabled = recommendationView.saving;
    test.hidden = configuring;
    advanced.hidden =
      isRecommendationService && (configuring || !saved.hasCredential);
    save.textContent = configuring
      ? t("保存并开启")
      : capability === "jev"
        ? saved.hasCredential
          ? t("保存修改")
          : t("保存服务信息")
        : t("保存配置");
    if (isRecommendationService)
      description.textContent = configuring
        ? t(
            "确认下面的服务商、模型和 API Key，再点“保存并开启”。保存不调用模型。",
          )
        : t("普通目录推荐使用此模型；保存配置不会调用模型。");
    save.disabled =
      busy ||
      !initialized ||
      (capability === "embedding" &&
        (semanticBusy || semanticEnabled !== true)) ||
      noChanges ||
      (isRecommendationService && recommendationView.saving);
    save.title = noChanges
      ? t("信息未修改，无需保存")
      : configuring
        ? t("保存服务信息并开启；此步不调用模型")
        : t("保存服务信息；不改变 AI 推荐开关");
    clear.disabled = busy || !initialized || !saved.hasCredential;
    test.disabled =
      busy || !initialized || !saved.hasCredential || !unchanged();
    const usingProfile = !!profileSelect.value;
    const localFree =
      isLoopbackEndpoint(base.value) &&
      !providerCatalog[provider.value as Provider]?.requiresKey;
    const canShare =
      !usingProfile &&
      !localFree &&
      provider.value !== "TypeSafe" &&
      effectiveProtocol() !== "typesafe-jev";
    keyLabel.hidden = usingProfile;
    shareKeyLabel.hidden = !canShare;
    if (!canShare) {
      shareKeyCheck.checked = false;
    } else if (!shareKeyManuallyToggled) {
      shareKeyCheck.checked =
        capability === "jev" &&
        !saved.hasCredential &&
        coord.getSharedProfiles().length === 0;
    }
    secret.placeholder = localFree
      ? t("本地服务可留空（如 Ollama）")
      : saved.hasCredential && !saved.profileId && !saved.noAuth
        ? t("已加密保存；输入新 Key 可替换，留空保留")
        : t("填写 API Key");
    fetchModelsButton.hidden =
      effectiveProtocol() === "typesafe-jev" ||
      !providerCatalog[provider.value as Provider]?.supportsModelList;
    fetchModelsButton.disabled = busy || !initialized || !base.value.trim();
    for (const field of [
      provider,
      protocolSelect,
      profileSelect,
      base,
      model,
      modelPicker,
      dimensions,
      secret,
      shareKeyCheck,
    ])
      field.disabled = busy || !initialized;
  }

  function resetDraft() {
    fetchedModels = [];
    protocolManuallyEdited = false;
    provider.value = saved.provider;
    protocolSelect.value = resolveProtocol(saved);
    base.value = saved.endpoint;
    model.value = saved.model;
    dimensions.value = saved.dimensions ? String(saved.dimensions) : "";
    syncProfilePicker();
    profileSelect.value = saved.profileId ?? "";
    syncModelPicker();
    secret.value = "";
    shareKeyManuallyToggled = false;
    shareKeyCheck.checked = false;
    state.textContent = "";
    enabled();
  }

  function apply(config: PublicConfig) {
    protocolManuallyEdited = false;
    shareKeyManuallyToggled = false;
    if (config.revision !== saved.revision || !config.hasCredential)
      lastTest = undefined;
    if (config.hasCredential && config.lastTest?.revision === config.revision)
      lastTest = config.lastTest;
    saved = config;
    provider.value = config.provider;
    protocolSelect.value = resolveProtocol(config);
    base.value = config.endpoint;
    model.value = config.model;
    dimensions.value = config.dimensions ? String(config.dimensions) : "";
    syncProfilePicker();
    profileSelect.value = config.profileId ?? "";
    const chosen = config.profileId
      ? coord.getSharedProfiles().find((p) => p.id === config.profileId)
      : undefined;
    if (
      chosen &&
      chosen.hasCredential &&
      !config.hasCredential &&
      chosen.endpoint !== config.endpoint
    ) {
      if (provider.value !== chosen.provider) {
        fetchedModels = [];
        provider.value = chosen.provider;
      }
      protocolSelect.value = chosen.protocol;
      base.value = chosen.endpoint;
    }
    syncModelPicker();
    secret.value = "";
    shareKeyCheck.checked = false;
    state.textContent = "";
    if (capability === "jev" && coord.isInitialized()) {
      recommendation?.serviceChanged(config);
      coord.notifyJevChanged();
    }
    enabled();
  }

  function syncBackendConfig(config: PublicConfig) {
    const prevSaved = saved;
    const prevProfileValue = profileSelect.value;
    const manualEmptyProfile =
      prevProfileValue === "" &&
      prevSaved.profileId !== undefined &&
      config.profileId === prevSaved.profileId;

    if (config.revision !== saved.revision || !config.hasCredential)
      lastTest = undefined;
    if (config.hasCredential && config.lastTest?.revision === config.revision)
      lastTest = config.lastTest;
    saved = config;
    syncProfilePicker();
    if (manualEmptyProfile) profileSelect.value = "";

    const chosen = config.profileId
      ? coord.getSharedProfiles().find((p) => p.id === config.profileId)
      : undefined;
    if (
      chosen &&
      chosen.hasCredential &&
      profileSelect.value === chosen.id &&
      ((!config.hasCredential && chosen.endpoint !== config.endpoint) ||
        base.value !== chosen.endpoint ||
        provider.value !== chosen.provider)
    ) {
      if (provider.value !== chosen.provider) {
        fetchedModels = [];
        provider.value = chosen.provider;
        protocolManuallyEdited = false;
        syncModelPicker();
      }
      if (!protocolManuallyEdited) protocolSelect.value = chosen.protocol;
      base.value = chosen.endpoint;
    }

    if (capability === "jev" && coord.isInitialized()) {
      recommendation?.serviceChanged(config);
      coord.notifyJevChanged();
    }
    enabled();
  }

  const handle: ServiceCardHandle = {
    element: card,
    apply,
    syncBackendConfig,
    lock: enabled,
    reset: resetDraft,
    isUnchanged: unchanged,
    syncProfiles: syncProfilePicker,
    current: () =>
      coord.isInitialized() && !busy && unchanged() && saved.hasCredential
        ? saved
        : null,
    savedConfig: () => saved,
  };

  profileSelect.addEventListener("change", () => {
    protocolManuallyEdited = false;
    const chosen = coord
      .getSharedProfiles()
      .find((p) => p.id === profileSelect.value);
    if (chosen) {
      fetchedModels = [];
      provider.value = chosen.provider;
      protocolSelect.value = chosen.protocol;
      base.value = chosen.endpoint;
      const preset = modelPresets(capability, chosen.provider)[0];
      if ((!saved.hasCredential || !model.value.trim()) && preset) {
        model.value = preset;
      }
      secret.value = "";
      syncModelPicker();
      state.textContent = t("已选择共享账号，无需重复填写 API Key。");
    } else {
      state.textContent = "";
    }
    enabled();
  });
  shareKeyCheck.addEventListener("change", () => {
    shareKeyManuallyToggled = true;
  });
  provider.addEventListener("change", () => {
    ollamaDetectSeq++;
    fetchedModels = [];
    profileSelect.value = "";
    protocolManuallyEdited = false;
    const nextProvider = provider.value as Provider;
    base.value = presets[nextProvider];
    protocolSelect.value = defaultProtocolFor(nextProvider);
    const preset = modelPresets(capability, nextProvider)[0];
    if ((!saved.hasCredential || !model.value.trim()) && preset) {
      model.value = preset;
    }
    syncModelPicker();
    secret.value = "";
    state.textContent =
      nextProvider === "Ollama"
        ? t(
            "已切换至本地 Ollama，API Key 可留空；点击“拉取模型”可自动读取本机已装模型。",
          )
        : providerCatalog[nextProvider]?.requiresKey
          ? t("服务商已修改，请填写对应的 API Key 后保存。")
          : t("已切换至本地服务，API Key 可留空。");
    enabled();
    // Auto-detect installed local Ollama models when localhost permission is already granted.
    if (
      nextProvider === "Ollama" &&
      typeof chrome !== "undefined" &&
      typeof chrome.permissions?.contains === "function"
    ) {
      const detectSeq = ollamaDetectSeq;
      const expectedBase = base.value;
      let normalized: string;
      let origin: string;
      try {
        normalized = endpoint(expectedBase);
        origin = new URL(normalized).origin;
      } catch {
        return;
      }
      void chrome.permissions
        .contains({ origins: [`${origin}/*`] })
        .then(async (allowed) => {
          if (
            !allowed ||
            busy ||
            detectSeq !== ollamaDetectSeq ||
            provider.value !== "Ollama" ||
            base.value !== expectedBase
          )
            return;
          const list = await rpc<string[]>({
            type: "ai-models-list",
            capability,
            provider: "Ollama",
            protocol: "openai",
            endpoint: normalized,
            noAuth: true,
          });
          if (
            busy ||
            detectSeq !== ollamaDetectSeq ||
            provider.value !== "Ollama" ||
            base.value !== expectedBase ||
            !Array.isArray(list) ||
            !list.length
          )
            return;
          fetchedModels = list;
          const chosen = pickBestFetchedModel(list, capability);
          if (
            chosen &&
            (!saved.hasCredential ||
              !model.value.trim() ||
              !list.includes(model.value))
          ) {
            model.value = chosen;
          }
          syncModelPicker();
          state.textContent = t(
            "已自动检测到本机 Ollama 模型：{0}。",
            model.value || chosen,
          );
          enabled();
        })
        .catch(() => {
          /* Local Ollama not running or unreachable; keep default preset cleanly. */
        });
    }
  });
  protocolSelect.addEventListener("change", () => {
    protocolManuallyEdited = !!profileSelect.value;
    state.textContent = "";
    enabled();
  });
  base.addEventListener("input", () => {
    fetchedModels = [];
    profileSelect.value = "";
    protocolManuallyEdited = false;
    secret.value = "";
    state.textContent = isLoopbackEndpoint(base.value)
      ? t("已识别本机服务地址，API Key 可留空。")
      : t("服务地址已修改，请重新填写 API Key 后保存。");
    enabled();
  });
  dimensions.addEventListener("input", () => {
    state.textContent = "";
    enabled();
  });
  fetchModelsButton.addEventListener("click", () => {
    if (busy || !coord.isInitialized()) return;
    const expectedProvider = provider.value;
    const expectedBase = base.value;
    let normalized: string;
    let origin: string;
    try {
      normalized = endpoint(expectedBase);
      origin = new URL(normalized).origin;
    } catch {
      state.textContent = t(errorText.configuration);
      return;
    }
    const permission = chrome.permissions.request({
      origins: [`${origin}/*`],
    });
    busy = true;
    enabled();
    state.textContent = t("正在拉取可用模型列表…");
    void permission
      .then(async (allowed) => {
        if (!allowed) {
          state.textContent = t(errorText.permission);
          return;
        }
        if (
          provider.value !== expectedProvider ||
          base.value !== expectedBase
        ) {
          return;
        }
        const list = await rpc<string[]>({
          type: "ai-models-list",
          capability,
          provider: provider.value as Provider,
          protocol: effectiveProtocol(),
          endpoint: normalized,
          ...(profileSelect.value ? { profileId: profileSelect.value } : {}),
          ...(isLocalNoAuth() ? { noAuth: true } : {}),
          ...(secret.value.trim() ? { secret: secret.value.trim() } : {}),
        });
        if (
          provider.value !== expectedProvider ||
          base.value !== expectedBase
        ) {
          return;
        }
        fetchedModels = list;
        const autoPicked =
          list.length > 0 &&
          (!model.value.trim() ||
            (!saved.hasCredential && !list.includes(model.value)))
            ? pickBestFetchedModel(list, capability)
            : "";
        if (autoPicked) model.value = autoPicked;
        syncModelPicker();
        state.textContent = list.length
          ? autoPicked
            ? t(
                "已拉取 {0} 个可用模型，并自动选中 {1}。",
                list.length,
                autoPicked,
              )
            : t("已拉取 {0} 个可用模型，可在下拉框中选择。", list.length)
          : t("未返回模型列表，可选择“自定义模型”手动填写。");
      })
      .catch((error) => {
        state.textContent =
          error instanceof Error
            ? t(error.message)
            : t("拉取模型列表失败，可手动填写自定义模型名称。");
      })
      .finally(() => {
        busy = false;
        enabled();
      });
  });
  modelPicker.addEventListener("change", () => {
    if (modelPicker.value && modelPicker.value !== "__custom__")
      model.value = modelPicker.value;
    else if (!modelPicker.value) model.value = "";
    customModelLabel.hidden = modelPicker.value !== "__custom__";
    model.removeAttribute("aria-invalid");
    modelPicker.removeAttribute("aria-invalid");
    state.textContent = "";
    enabled();
    if (!customModelLabel.hidden) model.focus();
  });
  for (const field of [secret, model])
    field.addEventListener("input", () => {
      field.removeAttribute("aria-invalid");
      if (field === model && modelPicker.value !== "__custom__")
        syncModelPicker();
      state.textContent = "";
      enabled();
    });

  async function persist(clearKey = false) {
    const initialized = coord.isInitialized();
    const semanticEnabled = coord.getSemanticEnabled();
    const semanticBusy = coord.isSemanticBusy();
    const recommendationView = coord.getRecommendationView();

    if (
      busy ||
      !initialized ||
      (capability === "embedding" && (semanticBusy || semanticEnabled !== true))
    )
      return;
    const activationId =
      isRecommendationService && recommendationView.mode === "setup"
        ? recommendationView.setupId
        : null;
    if (isRecommendationService && recommendationView.saving) return;
    if (
      !clearKey &&
      saved.hasCredential &&
      unchanged() &&
      activationId === null
    )
      return;
    if (!clearKey && !model.value.trim()) {
      if (capability !== "jev") serviceBody.open = true;
      modelPicker.value = "__custom__";
      customModelLabel.hidden = false;
      model.setAttribute("aria-invalid", "true");
      state.textContent = t("请先填写模型名称。");
      model.focus();
      return;
    }
    const dim = capability === "embedding" ? parsedDimensions() : undefined;
    if (
      !clearKey &&
      dim !== undefined &&
      (!Number.isInteger(dim) || dim < 64 || dim > 8192)
    ) {
      state.textContent = t("向量维度需为 64–8192 之间的整数，或留空。");
      dimensions.focus();
      return;
    }
    const noAuth = !clearKey && !profileSelect.value && isLocalNoAuth();
    const usingProfile = !clearKey && !!profileSelect.value;
    if (
      !clearKey &&
      !noAuth &&
      !usingProfile &&
      !secret.value &&
      (!saved.hasCredential ||
        saved.profileId ||
        saved.noAuth ||
        provider.value !== saved.provider ||
        base.value !== saved.endpoint)
    ) {
      secret.setAttribute("aria-invalid", "true");
      state.textContent = t("请先填写此服务的 API Key。");
      secret.focus();
      return;
    }
    const chosenProfileId = profileSelect.value || undefined;
    const proto = effectiveProtocol();
    const canShareProfile =
      !clearKey &&
      !noAuth &&
      !chosenProfileId &&
      provider.value !== "TypeSafe" &&
      proto !== "typesafe-jev";
    const shouldCreateSharedProfile =
      canShareProfile && shareKeyCheck.checked && !!secret.value.trim();
    const buildPayload = (profileId?: string) =>
      clearKey
        ? {
            capability,
            provider: saved.provider,
            protocol: resolveProtocol(saved),
            endpoint: saved.endpoint,
            model: saved.model,
            expectedRevision: saved.revision,
            clear: true,
          }
        : {
            capability,
            provider: provider.value as Provider,
            protocol: proto,
            endpoint: base.value,
            model: model.value,
            ...(profileId ? { profileId } : {}),
            ...(noAuth ? { noAuth: true } : {}),
            ...(dim !== undefined ? { dimensions: dim } : {}),
            expectedRevision: saved.revision,
            ...(!profileId && !noAuth && secret.value
              ? { secret: secret.value }
              : {}),
          };
    let permission: Promise<boolean>;
    try {
      permission =
        (activationId !== null ||
          (capability === "embedding" && semanticEnabled)) &&
        !clearKey
          ? chrome.permissions.request({
              origins: [`${new URL(endpoint(base.value)).origin}/*`],
            })
          : Promise.resolve(true);
    } catch {
      state.textContent = t(errorText.configuration);
      return;
    }
    busy = true;
    enabled();
    try {
      if (!(await permission))
        throw Error(
          t("未开启：请允许访问服务地址后重试，或关闭开关取消配置。"),
        );
      let linkedProfileId = chosenProfileId;
      if (shouldCreateSharedProfile) {
        const updatedProfiles = await rpc<PublicProviderProfile[]>({
          type: "ai-profile-save",
          profile: {
            name:
              provider.value === "Custom"
                ? new URL(endpoint(base.value)).hostname
                : provider.value,
            provider: provider.value as Provider,
            protocol: proto,
            endpoint: base.value,
            secret: secret.value.trim(),
          },
        });
        if (Array.isArray(updatedProfiles)) {
          coord.setSharedProfiles(updatedProfiles);
          linkedProfileId = updatedProfiles.find(
            (p) =>
              p.provider === provider.value &&
              p.endpoint === endpoint(base.value),
          )?.id;
          syncProfilePicker();
          coord.refreshOtherCardsProfiles(handle);
          window.dispatchEvent(
            new CustomEvent(PROFILES_CHANGED_EVENT, {
              detail: { source: "settings" },
            }),
          );
        }
      }
      if (
        clearKey ||
        !saved.hasCredential ||
        !unchanged() ||
        linkedProfileId !== saved.profileId
      ) {
        const configs = await rpc<PublicConfig[]>({
          type: "ai-save",
          config: buildPayload(linkedProfileId),
        });
        apply(configs.find((c) => c.capability === capability)!);
      }
      if (activationId !== null && !clearKey)
        await recommendation!.completeSetup(activationId);
      if (isRecommendationService && clearKey)
        await recommendation!.setEnabled(false);
      state.textContent = clearKey
        ? t("API Key 已清除。")
        : isRecommendationService
          ? t("服务信息已保存。")
          : t(
              "已保存，未发送模型请求。可直接使用；只有排查连接问题时才需要测试。",
            );
    } catch (error) {
      state.textContent =
        error instanceof Error ? t(error.message) : t("保存失败");
    } finally {
      busy = false;
      enabled();
    }
  }

  cancel.addEventListener("click", () => recommendation?.cancelSetup());
  save.addEventListener("click", () => void persist());
  clear.addEventListener("click", () => void persist(true));
  test.addEventListener("click", () => {
    if (busy || !unchanged()) return;
    let origin: string;
    try {
      origin = new URL(endpoint(saved.endpoint)).origin;
    } catch {
      state.textContent = t(errorText.configuration);
      return;
    }
    // Must run directly in the user gesture. Request only the chosen host.
    const permission = chrome.permissions.request({
      origins: [`${origin}/*`],
    });
    busy = true;
    testing = true;
    enabled();
    state.textContent = t("正在测试连接…");
    void permission
      .then(async (allowed) => {
        if (!allowed) {
          lastTest = { success: false, errorCode: "permission" };
          state.textContent = t(errorText.permission);
          return;
        }
        const result = await rpc<{
          success: boolean;
          errorCode?: ErrorCode;
          diagnostic?: string;
          checkedAt?: number;
        }>({ type: "ai-test", capability });
        lastTest = result;
        state.textContent = result.success
          ? t("连接正常。")
          : `${t(errorText[result.errorCode ?? "invalid-response"])}${result.diagnostic ? (getLanguage() === "en" ? ` (${result.diagnostic})` : `（${result.diagnostic}）`) : ""}`;
      })
      .catch(() => {
        lastTest = { success: false, errorCode: "network" };
        state.textContent = t("测试未完成，请重试。");
      })
      .finally(() => {
        testing = false;
        busy = false;
        enabled();
      });
  });

  const keyLabel = node("label", "API Key");
  keyLabel.append(secret);
  const fields = node("div");
  fields.className = "service-fields";
  fields.setAttribute("role", "group");
  fields.setAttribute("aria-label", t("{0}服务配置", t(names[capability])));
  const advanced = node("details");
  advanced.className = "settings-details compact";
  advanced.append(node("summary", t("API Key 管理")));
  const providerWrapper = node("label", t("服务商"));
  providerWrapper.append(provider);
  fields.append(providerWrapper, protocolLabel);
  const modelWrapper = node("label", t("模型名称"));
  modelWrapper.append(modelPicker);
  fields.append(modelWrapper, customModelLabel);
  const baseWrapper = node("label", t("服务地址（Base URL）"));
  baseWrapper.append(base);
  fields.append(baseWrapper);
  if (capability === "embedding") fields.append(dimensionsLabel);
  fields.append(profileLabel);
  const hint = node(
    "p",
    capability === "jev"
      ? t(
          "可直接切换主流模型或点击“拉取模型”获取最新列表，也支持自定义模型 ID 与本地 Ollama。",
        )
      : capability === "text"
        ? t(
            "选择模型或填写自定义名称，保存后生效；实际可用模型以服务商账户为准。",
          )
        : t(
            "选择比较内容相似度的模型（Embedding）。更换后需更新参考资料；保存配置不收费。",
          ),
  );
  hint.className = "muted";
  const privacy = node(
    "p",
    t(
      "API Key 仅在本机加密保存，不同步。留空保留原值；更换服务商或地址需重新填写。清除后此服务无法调用。",
    ),
  );
  privacy.className = "muted";
  fields.append(keyLabel, shareKeyLabel, hint);
  const clearActions = node("div");
  clearActions.className = "actions";
  clearActions.append(clear);
  advanced.append(privacy, clearActions);

  const portraitAction = node("details");
  portraitAction.className = "settings-details compact manual-service-action";
  const portraitSummary = node("summary", t("生成目录说明（可选）"));
  const portraitIntro = node(
    "p",
    t(
      "根据目录里的收藏标题和部分网页内容生成用途说明，使用上方模型，可能收费。不移动书签；可以跳过，不影响普通推荐或“参考收藏”。",
    ),
  );
  const portraitLink = node("a", t("打开生成页面"));
  portraitLink.href = "./portraits.html";
  portraitLink.target = "_blank";
  portraitLink.rel = "noopener";
  const portraitHint = node("p");
  portraitHint.className = "muted";
  portraitAction.append(
    portraitSummary,
    portraitIntro,
    portraitHint,
    portraitLink,
  );
  const actions = node("div");
  actions.className = "actions";
  actions.append(save, cancel, test, fetchModelsButton);
  card.append(heading, description);
  if (capability === "embedding") card.append(semanticLabel);
  card.append(usageState);
  const form = capability === "jev" ? card : serviceBody;
  form.append(fields, actions, state, testHistory, advanced);
  if (capability !== "jev") card.append(serviceBody);
  if (capability === "text") card.append(portraitAction);
  if (capability === "embedding") card.append(semanticFeedback, semanticReload);
  if (capability === "jev") root.prepend(card);
  else advancedRoot.append(card);
  apply(saved);

  return handle;
}
