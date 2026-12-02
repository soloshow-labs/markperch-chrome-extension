import { getLanguage, normalizeLanguage } from "../i18n/core";
import { t } from "../i18n";
import { saveLanguage } from "../i18n/storage";

export function mountLanguageSettings(
  root: HTMLElement,
  reload: () => void = () => location.reload(),
) {
  const row = document.createElement("div");
  row.className = "language-settings";
  const label = document.createElement("label");
  label.htmlFor = "interface-language";
  label.textContent = t("界面语言");
  const select = document.createElement("select");
  select.id = "interface-language";
  select.append(new Option("简体中文", "zh-CN"), new Option("English", "en"));
  select.value = getLanguage();
  const apply = document.createElement("button");
  apply.type = "button";
  apply.className = "primary";
  apply.textContent = t("应用并刷新");
  apply.disabled = true;
  const hint = document.createElement("p");
  hint.className = "muted";
  hint.textContent = t(
    "切换语言会刷新本页；请先保存其他修改。已打开的收藏面板重新打开后生效。",
  );
  hint.id = "language-hint";
  hint.hidden = true;
  select.setAttribute("aria-describedby", hint.id);
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  select.onchange = () => {
    const changed = select.value !== getLanguage();
    apply.disabled = !changed;
    hint.hidden = !changed;
    status.textContent = "";
  };
  apply.onclick = async () => {
    const selected = normalizeLanguage(select.value);
    if (selected === getLanguage()) return;
    apply.disabled = select.disabled = true;
    try {
      await saveLanguage(selected);
      reload();
    } catch {
      hint.hidden = true;
      status.textContent = t("语言未保存，请重试。");
      apply.disabled = false;
      select.disabled = false;
    }
  };
  row.append(label, select, apply);
  root.append(row, hint, status);
}
