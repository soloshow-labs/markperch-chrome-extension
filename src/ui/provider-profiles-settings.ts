import { t } from "../i18n/index";
import { getLanguage } from "../i18n/core";
import { rpc } from "./rpc";
import { icon } from "./icons";
import {
  defaultProtocolFor,
  providerCatalog,
  providerIds,
} from "../providers/catalog";
import {
  endpoint,
  isLoopbackEndpoint,
  type Capability,
  type Protocol,
  type Provider,
  type PublicConfig,
  type PublicProviderProfile,
} from "../providers/config";

export const PROFILES_CHANGED_EVENT = "markperch-profiles-changed";

const capabilityLabels: Record<Capability, string> = {
  jev: "推荐服务",
  text: "网页分析",
  embedding: "参考收藏",
};

export function mountProviderProfilesSettings(root: HTMLElement) {
  const card = document.createElement("section");
  card.className = "option-card";
  const heading = document.createElement("h2");
  heading.textContent = t("服务商账号池");
  const desc = document.createElement("p");
  desc.className = "muted";
  desc.textContent = t(
    "在这里统一维护常用厂商的加密 API Key，供“AI 推荐”、“网页分析”和“参考收藏”复用，无需重复填写。",
  );

  const list = document.createElement("div");
  list.className = "profile-list";
  const emptyHint = document.createElement("p");
  emptyHint.className = "muted";
  emptyHint.textContent = t(
    "尚未保存共享账号。也可在各模型卡片中勾选“保存为共享账号”。",
  );

  const addDetails = document.createElement("details");
  addDetails.className = "settings-details compact";
  const addSummary = document.createElement("summary");
  addSummary.textContent = t("＋ 添加共享服务商账号");

  const form = document.createElement("div");
  form.className = "service-fields";
  const providerSelect = document.createElement("select");
  for (const id of providerIds) {
    if (id === "TypeSafe") continue;
    providerSelect.append(
      new Option(
        id === "Custom"
          ? t("自定义")
          : id === "Ollama"
            ? t("Ollama（本地）")
            : id,
        id,
      ),
    );
  }
  const protocolSelect = document.createElement("select");
  protocolSelect.append(
    new Option(t("OpenAI 兼容（/chat/completions）"), "openai"),
    new Option(t("Anthropic 原生（/messages）"), "anthropic"),
  );
  const nameInput = document.createElement("input");
  nameInput.maxLength = 80;
  nameInput.placeholder = t("例如：OpenAI 主账号");
  const endpointInput = document.createElement("input");
  endpointInput.maxLength = 2048;
  endpointInput.placeholder = "https://api.openai.com/v1";
  const secretInput = document.createElement("input");
  secretInput.type = "password";
  secretInput.autocomplete = "new-password";
  secretInput.maxLength = 8192;
  secretInput.placeholder = t("填写 API Key");

  function labeled(text: string, control: HTMLElement) {
    const label = document.createElement("label");
    label.textContent = text;
    label.append(control);
    return label;
  }

  const providerLabel = labeled(t("服务商"), providerSelect);
  const protocolLabel = labeled(t("接口协议"), protocolSelect);
  const nameLabel = labeled(t("账号名称"), nameInput);
  const endpointLabel = labeled(t("Base URL"), endpointInput);
  const secretLabel = labeled(t("API Key"), secretInput);
  form.append(
    providerLabel,
    protocolLabel,
    nameLabel,
    endpointLabel,
    secretLabel,
  );

  const actions = document.createElement("div");
  actions.className = "actions";
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "primary";
  saveBtn.textContent = t("保存共享账号");
  actions.append(saveBtn);

  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.className = "muted";

  addDetails.append(addSummary, form, actions);
  card.append(heading, desc, list, emptyHint, addDetails, status);
  root.append(card);

  let profiles: PublicProviderProfile[] = [];
  let configs: PublicConfig[] = [];
  let editingId: string | null = null;
  let confirmingDeleteId: string | null = null;
  let editRequestSeq = 0;
  let confirmRequestSeq = 0;
  let loadSeq = 0;
  let configRefreshSeq = 0;
  let disposed = false;

  function syncForm() {
    const p = providerSelect.value as Provider;
    const meta = providerCatalog[p];
    protocolLabel.hidden = p !== "Custom";
    if (p !== "Custom") protocolSelect.value = defaultProtocolFor(p);
    endpointInput.value = meta?.endpoint ?? "";
    if (!nameInput.value.trim())
      nameInput.placeholder =
        p === "Custom" ? t("自定义服务商") : `${p} ${t("账号")}`;
    const localFree =
      !meta?.requiresKey && isLoopbackEndpoint(endpointInput.value);
    secretInput.placeholder = localFree
      ? t("本地服务可留空（如 Ollama）")
      : t("填写 API Key");
  }
  providerSelect.onchange = syncForm;
  syncForm();

  function renderEditForm(profile: PublicProviderProfile): HTMLElement {
    const editForm = document.createElement("div");
    editForm.className = "profile-edit-form";

    const fields = document.createElement("div");
    fields.className = "service-fields";

    const editName = document.createElement("input");
    editName.maxLength = 80;
    editName.value = profile.name;
    editName.placeholder = t("填写账号名称");

    const editProtocol = document.createElement("select");
    editProtocol.append(
      new Option(t("OpenAI 兼容（/chat/completions）"), "openai"),
      new Option(t("Anthropic 原生（/messages）"), "anthropic"),
    );
    editProtocol.value = profile.protocol;
    const editProtocolLabel = labeled(t("接口协议"), editProtocol);
    editProtocolLabel.hidden = profile.provider !== "Custom";

    const editEndpoint = document.createElement("input");
    editEndpoint.maxLength = 2048;
    editEndpoint.value = profile.endpoint;
    editEndpoint.placeholder = "https://api.openai.com/v1";

    const editSecret = document.createElement("input");
    editSecret.type = "password";
    editSecret.autocomplete = "new-password";
    editSecret.maxLength = 8192;
    editSecret.value = "";

    const boundConfigs = configs.filter((c) => c.profileId === profile.id);
    const editHint = document.createElement("p");
    editHint.className = "muted";
    editHint.hidden = true;

    function syncEditHints() {
      const rawUrl = editEndpoint.value.trim();
      const localFree =
        !providerCatalog[profile.provider]?.requiresKey &&
        isLoopbackEndpoint(rawUrl);
      const endpointChanged = rawUrl !== profile.endpoint;
      editSecret.placeholder = localFree
        ? t("本地服务可留空（如 Ollama）")
        : profile.hasCredential && !profile.noAuth && !endpointChanged
          ? t("已加密保存；输入新 Key 可替换，留空保留")
          : t("填写 API Key");
      if (endpointChanged && boundConfigs.length > 0) {
        const names = boundConfigs
          .map((c) => t(capabilityLabels[c.capability]))
          .join(getLanguage() === "en" ? ", " : "、");
        editHint.textContent = t(
          "修改 Base URL 后，已绑定的功能（{0}）需在上方模型卡片重新保存以同步新地址。",
          names,
        );
        editHint.hidden = false;
      } else {
        editHint.textContent = "";
        editHint.hidden = true;
      }
    }
    editEndpoint.addEventListener("input", syncEditHints);
    syncEditHints();

    fields.append(
      labeled(t("账号名称"), editName),
      editProtocolLabel,
      labeled(t("Base URL"), editEndpoint),
      labeled(t("API Key"), editSecret),
    );

    const editActions = document.createElement("div");
    editActions.className = "actions";
    const saveEditBtn = document.createElement("button");
    saveEditBtn.type = "button";
    saveEditBtn.className = "primary";
    saveEditBtn.textContent = t("保存修改");
    const cancelEditBtn = document.createElement("button");
    cancelEditBtn.type = "button";
    cancelEditBtn.className = "quiet";
    cancelEditBtn.textContent = t("取消");
    editActions.append(saveEditBtn, cancelEditBtn);

    cancelEditBtn.onclick = () => {
      editingId = null;
      status.textContent = "";
      render();
    };

    saveEditBtn.onclick = async () => {
      status.textContent = "";
      const nextName = editName.value.trim();
      if (!nextName) {
        status.textContent = t("请先填写账号名称。");
        editName.focus();
        return;
      }
      let normalizedEndpoint: string;
      try {
        normalizedEndpoint = endpoint(editEndpoint.value.trim());
      } catch {
        status.textContent = t(
          "请检查 Base URL（公网仅支持 HTTPS，本地支持 http://localhost）。",
        );
        editEndpoint.focus();
        return;
      }
      const endpointChanged = normalizedEndpoint !== profile.endpoint;
      const localFree =
        !providerCatalog[profile.provider]?.requiresKey &&
        isLoopbackEndpoint(normalizedEndpoint);
      const nextSecret = editSecret.value.trim();
      const preserveExistingCredential =
        !nextSecret &&
        !endpointChanged &&
        profile.hasCredential &&
        !profile.noAuth;
      const keepLoopbackKeyless =
        !nextSecret &&
        localFree &&
        (profile.noAuth || endpointChanged || !profile.hasCredential);
      if (!nextSecret && !preserveExistingCredential && !keepLoopbackKeyless) {
        status.textContent = t("请先填写此账号的 API Key。");
        editSecret.focus();
        return;
      }
      saveEditBtn.disabled = cancelEditBtn.disabled = true;
      try {
        const next = await rpc<PublicProviderProfile[]>({
          type: "ai-profile-save",
          profile: {
            id: profile.id,
            name: nextName,
            provider: profile.provider,
            protocol:
              profile.provider === "Custom"
                ? (editProtocol.value as Protocol)
                : defaultProtocolFor(profile.provider),
            endpoint: normalizedEndpoint,
            ...(nextSecret
              ? { secret: nextSecret }
              : keepLoopbackKeyless
                ? { noAuth: true }
                : {}),
          },
        });
        if (disposed) return;
        editingId = null;
        ++loadSeq;
        if (Array.isArray(next)) profiles = next;
        render();
        status.textContent = t("共享账号已加密保存。");
        window.dispatchEvent(
          new CustomEvent(PROFILES_CHANGED_EVENT, {
            detail: { source: "profiles" },
          }),
        );
      } catch (error) {
        saveEditBtn.disabled = cancelEditBtn.disabled = false;
        status.textContent =
          error instanceof Error ? t(error.message) : t("保存失败，请重试。");
      }
    };

    editForm.append(fields, editHint, editActions);
    return editForm;
  }

  function renderDeleteConfirm(profile: PublicProviderProfile): HTMLElement {
    const confirmBox = document.createElement("div");
    confirmBox.className = "profile-delete-confirm";

    const affected = configs.filter((c) => c.profileId === profile.id);
    const msg = document.createElement("p");
    msg.textContent =
      affected.length > 0
        ? t("将解除以下功能的共享密钥绑定（保留模型与地址配置）：")
        : t("确定删除此共享账号？");
    confirmBox.append(msg);

    if (affected.length > 0) {
      const affectedList = document.createElement("div");
      affectedList.className = "profile-delete-affected";
      for (const cfg of affected) {
        const badge = document.createElement("span");
        badge.className = "optional-badge";
        badge.textContent = t(capabilityLabels[cfg.capability]);
        affectedList.append(badge);
      }
      confirmBox.append(affectedList);
    }

    const confirmActions = document.createElement("div");
    confirmActions.className = "actions";
    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "danger-btn";
    confirmBtn.textContent = t("确认删除");
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "quiet";
    cancelBtn.textContent = t("取消");
    confirmActions.append(confirmBtn, cancelBtn);

    cancelBtn.onclick = () => {
      confirmingDeleteId = null;
      status.textContent = "";
      render();
    };

    confirmBtn.onclick = async () => {
      confirmBtn.disabled = cancelBtn.disabled = true;
      status.textContent = "";
      try {
        const next = await rpc<PublicProviderProfile[]>({
          type: "ai-profile-delete",
          id: profile.id,
        });
        if (disposed) return;
        confirmingDeleteId = null;
        ++loadSeq;
        if (Array.isArray(next)) profiles = next;
        configs = configs.map((c) =>
          c.profileId === profile.id
            ? { ...c, profileId: undefined, hasCredential: false }
            : c,
        );
        render();
        status.textContent = t("已删除共享账号。");
        window.dispatchEvent(
          new CustomEvent(PROFILES_CHANGED_EVENT, {
            detail: { source: "profiles" },
          }),
        );
      } catch (error) {
        confirmBtn.disabled = cancelBtn.disabled = false;
        status.textContent =
          error instanceof Error ? t(error.message) : t("删除失败，请重试。");
      }
    };

    confirmBox.append(confirmActions);
    return confirmBox;
  }

  function render(nextProfiles?: PublicProviderProfile[]) {
    if (nextProfiles !== undefined) {
      profiles = Array.isArray(nextProfiles) ? nextProfiles : [];
    }
    list.replaceChildren();
    emptyHint.hidden = profiles.length > 0;
    for (const profile of profiles) {
      const row = document.createElement("div");
      row.className = "profile-row";
      const meta = document.createElement("div");
      meta.className = "profile-row-meta";
      const title = document.createElement("strong");
      title.textContent = profile.name;
      const sub = document.createElement("span");
      sub.className = "muted";
      sub.textContent = `${profile.provider === "Custom" ? t("自定义") : profile.provider} · ${profile.endpoint}${profile.noAuth ? ` · ${t("免密钥")}` : ""}`;
      meta.append(title, sub);

      const rowActions = document.createElement("div");
      rowActions.className = "profile-row-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "quiet";
      editBtn.append(
        icon("edit", 14),
        document.createTextNode(t("编辑 / 更换 Key")),
      );
      editBtn.onclick = async () => {
        status.textContent = "";
        confirmingDeleteId = null;
        if (editingId === profile.id) {
          editingId = null;
          render();
          return;
        }
        editingId = profile.id;
        const seq = ++editRequestSeq;
        render();
        try {
          const latestConfigs = await rpc<PublicConfig[]>({ type: "ai-get" });
          if (
            !disposed &&
            seq === editRequestSeq &&
            editingId === profile.id &&
            Array.isArray(latestConfigs)
          ) {
            const prevBound = configs
              .filter((c) => c.profileId === profile.id)
              .map((c) => c.capability)
              .join(",");
            const nextBound = latestConfigs
              .filter((c) => c.profileId === profile.id)
              .map((c) => c.capability)
              .join(",");
            configs = latestConfigs;
            if (prevBound !== nextBound) render();
          }
        } catch {
          /* Keep existing local configs if optional ai-get fails. */
        }
      };

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "quiet profile-remove-btn";
      removeBtn.append(icon("trash", 14), document.createTextNode(t("删除")));
      removeBtn.onclick = async () => {
        status.textContent = "";
        editingId = null;
        if (confirmingDeleteId === profile.id) {
          confirmingDeleteId = null;
          render();
          return;
        }
        confirmingDeleteId = profile.id;
        const seq = ++confirmRequestSeq;
        render();
        try {
          const latestConfigs = await rpc<PublicConfig[]>({ type: "ai-get" });
          if (
            seq === confirmRequestSeq &&
            confirmingDeleteId === profile.id &&
            Array.isArray(latestConfigs)
          ) {
            configs = latestConfigs;
            render();
          }
        } catch {
          /* Keep existing local configs if optional ai-get fails. */
        }
      };

      rowActions.append(editBtn, removeBtn);
      row.append(meta, rowActions);

      if (editingId === profile.id) row.append(renderEditForm(profile));
      else if (confirmingDeleteId === profile.id)
        row.append(renderDeleteConfirm(profile));

      list.append(row);
    }
  }

  async function load() {
    const seq = ++loadSeq;
    try {
      const [loadedProfiles, loadedConfigs] = await Promise.all([
        rpc<PublicProviderProfile[]>({ type: "ai-profiles-get" }),
        rpc<PublicConfig[]>({ type: "ai-get" }).catch(
          () => [] as PublicConfig[],
        ),
      ]);
      if (disposed || seq !== loadSeq) return;
      if (Array.isArray(loadedConfigs)) configs = loadedConfigs;
      if (Array.isArray(loadedProfiles)) {
        if (editingId !== null || confirmingDeleteId !== null) {
          profiles = loadedProfiles;
        } else {
          render(loadedProfiles);
        }
      }
    } catch {
      /* Ignore when optional RPC is absent in isolated tests. */
    }
  }

  saveBtn.onclick = async () => {
    status.textContent = "";
    const p = providerSelect.value as Provider;
    const rawEndpoint = endpointInput.value.trim();
    let normalizedEndpoint: string;
    try {
      normalizedEndpoint = endpoint(rawEndpoint);
    } catch {
      status.textContent = t(
        "请检查 Base URL（公网仅支持 HTTPS，本地支持 http://localhost）。",
      );
      return;
    }
    const localFree =
      !providerCatalog[p]?.requiresKey &&
      isLoopbackEndpoint(normalizedEndpoint);
    const secret = secretInput.value.trim();
    if (!localFree && !secret) {
      status.textContent = t("请先填写此账号的 API Key。");
      return;
    }
    const name =
      nameInput.value.trim() || (p === "Custom" ? t("自定义账号") : p);
    saveBtn.disabled = true;
    try {
      const next = await rpc<PublicProviderProfile[]>({
        type: "ai-profile-save",
        profile: {
          name,
          provider: p,
          protocol:
            p === "Custom"
              ? (protocolSelect.value as Protocol)
              : defaultProtocolFor(p),
          endpoint: normalizedEndpoint,
          ...(localFree && !secret ? { noAuth: true } : { secret }),
        },
      });
      nameInput.value = "";
      secretInput.value = "";
      addDetails.open = false;
      ++loadSeq;
      render(next);
      status.textContent = t("共享账号已加密保存。");
      window.dispatchEvent(
        new CustomEvent(PROFILES_CHANGED_EVENT, {
          detail: { source: "profiles" },
        }),
      );
    } catch (error) {
      status.textContent =
        error instanceof Error ? t(error.message) : t("保存失败，请重试。");
    } finally {
      saveBtn.disabled = false;
    }
  };

  const onProfilesChanged = (event: Event) => {
    if (disposed) return;
    const source = (event as CustomEvent<{ source?: string }>).detail?.source;
    if (source === "profiles") {
      const cfgSeq = ++configRefreshSeq;
      void rpc<PublicConfig[]>({ type: "ai-get" })
        .then((loadedConfigs) => {
          if (
            !disposed &&
            cfgSeq === configRefreshSeq &&
            Array.isArray(loadedConfigs)
          ) {
            configs = loadedConfigs;
          }
        })
        .catch(() => {});
      return;
    }
    void load();
  };
  window.addEventListener(PROFILES_CHANGED_EVENT, onProfilesChanged);
  window.addEventListener(
    "pagehide",
    () => {
      disposed = true;
      window.removeEventListener(PROFILES_CHANGED_EVENT, onProfilesChanged);
    },
    { once: true },
  );
  void load();
}
