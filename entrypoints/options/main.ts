import { initializeLanguage } from "../../src/i18n";
import { t } from "../../src/i18n/index";
import "../../src/ui/styles/tokens.css";
import "../../src/ui/styles/base.css";
import "../../src/ui/styles/options.css";
import { rpc } from "../../src/ui/rpc";
import { icon, type IconName } from "../../src/ui/icons";
import {
  getTheme,
  initializeTheme,
  saveTheme,
  subscribeTheme,
  type ThemeMode,
} from "../../src/ui/theme";
import { createStatusBadge } from "../../src/ui/status-badge";
import type { LocalSettings } from "../../src/contracts/domain";
import { mountLanguageSettings } from "../../src/ui/language-settings";
import { mountAISettings } from "../../src/ui/settings";
import { mountRecommendationSettings } from "../../src/ui/recommendation-settings";
import { mountLearningScopeSettings } from "../../src/ui/learning-scope-settings";
import { mountProviderProfilesSettings } from "../../src/ui/provider-profiles-settings";
import { mountUsageSettings } from "../../src/ui/usage-settings";
import { mountBackupSettings } from "../../src/ui/backup-settings";

type OptionsTab = "ai" | "entry" | "privacy" | "data";

function mountThemeControl(root: HTMLElement) {
  const modes: { mode: ThemeMode; label: string; glyph: IconName }[] = [
    { mode: "system", label: t("跟随系统"), glyph: "monitor" },
    { mode: "light", label: t("浅色"), glyph: "sun" },
    { mode: "dark", label: t("深色"), glyph: "moon" },
  ];
  const buttons = new Map<ThemeMode, HTMLButtonElement>();
  for (const item of modes) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.append(icon(item.glyph, 13), document.createTextNode(item.label));
    btn.onclick = () => void saveTheme(item.mode);
    buttons.set(item.mode, btn);
    root.append(btn);
  }
  const sync = (active: ThemeMode) => {
    for (const [mode, btn] of buttons)
      btn.setAttribute("aria-pressed", String(mode === active));
  };
  sync(getTheme());
  const unsubscribe = subscribeTheme(sync);
  window.addEventListener("pagehide", unsubscribe, { once: true });
}

function setupWorkbenchNavigation() {
  const workbench = document.querySelector<HTMLElement>("#options-workbench");
  if (!workbench) return;
  const navIcons: Record<OptionsTab, IconName> = {
    ai: "sparkles",
    entry: "sliders",
    privacy: "shield",
    data: "database",
  };
  const navButtons = [
    ...workbench.querySelectorAll<HTMLButtonElement>("[data-nav-tab]"),
  ];
  const sections = [
    ...workbench.querySelectorAll<HTMLElement>("[data-section-tabs]"),
  ];
  const advanced =
    document.querySelector<HTMLDetailsElement>("#advanced-settings");
  const maintenance = document.querySelector<HTMLDetailsElement>(
    "#maintenance-settings",
  );
  for (const btn of navButtons) {
    const tab = btn.dataset.navTab as OptionsTab;
    if (navIcons[tab]) btn.prepend(icon(navIcons[tab], 15));
  }
  const validTabs: OptionsTab[] = ["ai", "entry", "privacy", "data"];
  function activate(tab: OptionsTab) {
    workbench!.dataset.tabMode = "tabs";
    workbench!.dataset.activeTab = tab;
    for (const btn of navButtons) {
      if (btn.dataset.navTab === tab) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    }
    for (const sec of sections) {
      const tabs = (sec.dataset.sectionTabs ?? "").split(/\s+/);
      sec.classList.toggle("is-tab-active", tabs.includes(tab));
    }
    if (tab === "privacy" && advanced) advanced.open = true;
    if (tab === "data" && maintenance) maintenance.open = true;
  }
  for (const btn of navButtons) {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.navTab as OptionsTab;
      if (!validTabs.includes(tab)) return;
      activate(tab);
      history.replaceState(null, "", `#${tab}`);
    });
  }
  const hash = location.hash.replace(/^#/, "") as OptionsTab;
  activate(validTabs.includes(hash) ? hash : "ai");
}

async function start() {
  await Promise.all([initializeLanguage(), initializeTheme()]);

  const themeRoot = document.querySelector<HTMLElement>("#theme-settings");
  if (themeRoot) mountThemeControl(themeRoot);

  setupWorkbenchNavigation();

  const enabled = document.querySelector<HTMLInputElement>("#enabled")!,
    hidden = document.querySelector<HTMLTextAreaElement>("#hidden")!,
    status = document.querySelector<HTMLElement>("#status")!;
  const switchStatus = createStatusBadge();
  switchStatus.set("neutral", t("读取中"));
  document.querySelector("#floating-status")!.append(switchStatus.element);
  const save = document.querySelector<HTMLButtonElement>("#save")!;

  const autoCloseInput = document.querySelector<HTMLInputElement>(
    "#auto-close-after-save",
  );
  const autoCloseFeedback = document.querySelector<HTMLElement>(
    "#auto-close-feedback",
  );
  const autoCloseStatusHost = document.querySelector("#auto-close-status");
  const autoCloseBadge = createStatusBadge();
  autoCloseBadge.set("neutral", t("读取中"));
  autoCloseStatusHost?.append(autoCloseBadge.element);

  const languageRoot =
    document.querySelector<HTMLElement>("#language-settings");
  if (languageRoot) mountLanguageSettings(languageRoot);
  const origins = ["http://*/*", "https://*/*"];
  let savedEnabled = false,
    savedHidden: string[] = [],
    savedAutoClose = true,
    entryLoaded = false,
    autoCloseBusy = false,
    granted = false,
    busy = false;
  function renderEntry(saveFailed = false) {
    const active = savedEnabled && granted;
    enabled.checked = active;
    if (saveFailed) {
      switchStatus.set("inactive", savedEnabled ? t("保存失败") : t("未开启"));
    } else {
      switchStatus.set(
        active ? "success" : savedEnabled ? "inactive" : "neutral",
        active ? t("已开启") : savedEnabled ? t("需授权") : t("未开启"),
      );
    }
    document.querySelector<HTMLElement>("#floating-sites")!.hidden = !active;
    document.querySelector("#permission")!.textContent = active
      ? t("已允许显示网页按钮，切回网页或刷新后生效。")
      : t("打开时会申请网站访问权限；工具栏收藏和快捷键可直接使用。");
  }
  function renderAutoClose(saveFailed = false) {
    if (!autoCloseInput) return;
    autoCloseInput.checked = savedAutoClose;
    if (saveFailed) {
      autoCloseBadge.set("inactive", t("保存失败"));
    } else {
      autoCloseBadge.set(
        savedAutoClose ? "success" : "neutral",
        savedAutoClose ? t("已开启") : t("未开启"),
      );
    }
  }
  async function load() {
    enabled.disabled = save.disabled = true;
    if (autoCloseInput) autoCloseInput.disabled = true;
    try {
      const settings = await rpc<LocalSettings>({ type: "settings-get" });
      const access = await chrome.permissions.contains({ origins });
      savedEnabled = settings.enabled;
      savedHidden = settings.hiddenOrigins;
      savedAutoClose = settings.autoCloseAfterSave !== false;
      entryLoaded = true;
      granted = access;
      hidden.value = settings.hiddenOrigins.join("\n");
      renderEntry();
      renderAutoClose();
      enabled.disabled = save.disabled = false;
      if (autoCloseInput) autoCloseInput.disabled = false;
      const tabsGranted = await chrome.permissions.contains({
        permissions: ["tabs"],
      });
      document.querySelector("#tabs-permission")!.textContent = tabsGranted
        ? t("已授权，可收藏受限页面。")
        : t("未授权，在受限页面点击工具栏可按需申请。");
      document.querySelector<HTMLButtonElement>("#revoke-tabs")!.hidden =
        !tabsGranted;
    } catch {
      switchStatus.set("inactive", t("读取失败"));
      autoCloseBadge.set("inactive", t("读取失败"));
      status.textContent = t("读取设置失败，请重新打开设置页重试。");
    }
  }
  document.querySelector("#shortcuts")!.addEventListener("click", () => {
    void chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  });
  async function persistEntry(
    target: boolean,
    sites: string[],
    permission = Promise.resolve(true),
    fromToggle = true,
  ) {
    if (busy) return;
    busy = true;
    enabled.disabled = save.disabled = hidden.disabled = true;
    if (fromToggle) switchStatus.set("pending", t("保存中"));
    let saveFailed = false;
    try {
      if (!(await permission)) {
        saveFailed = true;
        status.textContent = t(
          "未开启：需要允许网站访问权限。可再次打开开关重试。",
        );
        return;
      }
      if (target) granted = true;
      await rpc({
        type: "settings-set",
        enabled: target,
        hiddenOrigins: sites,
      });
      savedEnabled = target;
      savedHidden = [...sites];
      status.textContent = t("设置已保存，切回网页或刷新后生效。");
    } catch (error) {
      saveFailed = true;
      status.textContent =
        !fromToggle && error instanceof Error && error.message
          ? t(error.message)
          : t("操作未完成，已恢复原开关状态，请重试。");
    } finally {
      renderEntry(fromToggle && saveFailed);
      busy = false;
      enabled.disabled = save.disabled = hidden.disabled = false;
    }
  }
  autoCloseInput?.addEventListener("change", () => {
    if (autoCloseBusy || busy || !entryLoaded) {
      autoCloseInput.checked = savedAutoClose;
      return;
    }
    const target = autoCloseInput.checked;
    autoCloseBusy = true;
    autoCloseInput.disabled = true;
    if (autoCloseFeedback) autoCloseFeedback.textContent = "";
    autoCloseBadge.set("pending", t("保存中"));
    void rpc<LocalSettings>({
      type: "settings-set",
      enabled: savedEnabled,
      hiddenOrigins: savedHidden,
      autoCloseAfterSave: target,
    })
      .then((saved) => {
        savedAutoClose =
          typeof saved?.autoCloseAfterSave === "boolean"
            ? saved.autoCloseAfterSave
            : target;
        if (autoCloseFeedback)
          autoCloseFeedback.textContent = t("设置已保存。");
        renderAutoClose();
      })
      .catch(() => {
        if (autoCloseFeedback)
          autoCloseFeedback.textContent = t(
            "操作未完成，已恢复原开关状态，请重试。",
          );
        renderAutoClose(true);
      })
      .finally(() => {
        autoCloseBusy = false;
        autoCloseInput.disabled = false;
      });
  });
  enabled.addEventListener("change", () => {
    if (busy) return;
    const target = enabled.checked;
    // Request in the user gesture, before any await or persistence.
    let permission: Promise<boolean>;
    try {
      permission = target
        ? chrome.permissions.request({ origins })
        : Promise.resolve(true);
    } catch {
      permission = Promise.reject(new Error("permission"));
    }
    void persistEntry(target, savedHidden, permission);
  });
  save.addEventListener(
    "click",
    () =>
      void persistEntry(
        savedEnabled,
        hidden.value
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        Promise.resolve(true),
        false,
      ),
  );
  const permissionChanged = () => {
    void chrome.permissions
      .contains({ origins })
      .then((value) => {
        granted = value;
        if (!busy) renderEntry();
      })
      .catch(() => {});
  };
  chrome.permissions.onAdded?.addListener(permissionChanged);
  chrome.permissions.onRemoved?.addListener(permissionChanged);
  window.addEventListener(
    "pagehide",
    () => {
      chrome.permissions.onAdded?.removeListener(permissionChanged);
      chrome.permissions.onRemoved?.removeListener(permissionChanged);
    },
    { once: true },
  );
  void load();

  document.querySelector("#revoke-tabs")!.addEventListener("click", () => {
    void chrome.permissions
      .remove({ permissions: ["tabs"] })
      .then(() => load())
      .catch(() => {
        document.querySelector("#tabs-permission")!.textContent =
          t("权限撤回未完成，请重试。");
      });
  });

  const recommendation = mountRecommendationSettings(
    document.querySelector("#recommendation-settings")!,
    document.querySelector("#learning-settings")!,
  );
  mountAISettings(
    document.querySelector("#ai-settings")!,
    document.querySelector("#advanced-ai-settings")!,
    recommendation,
  );
  mountLearningScopeSettings(
    document.querySelector("#learning-scope-settings")!,
  );

  const profilesRoot = document.querySelector<HTMLElement>(
    "#provider-profiles-settings",
  );
  if (profilesRoot) mountProviderProfilesSettings(profilesRoot);

  const usageRoot = document.querySelector<HTMLElement>("#usage-settings");
  if (usageRoot) mountUsageSettings(usageRoot);

  const backupRoot = document.querySelector<HTMLElement>("#backup-settings");
  if (backupRoot) mountBackupSettings(backupRoot);

  const privacyOffHint =
    document.querySelector<HTMLElement>("#privacy-off-hint");
  const stopAIVisibility = recommendation.subscribe((view) => {
    const isOn = view.mode === "on";
    for (const id of ["#ai-extra-settings", "#ai-scope-settings"])
      document.querySelector<HTMLElement>(id)!.hidden = !isOn;
    if (privacyOffHint) privacyOffHint.hidden = isOn;
  });
  window.addEventListener("pagehide", stopAIVisibility, { once: true });
}
void start();
