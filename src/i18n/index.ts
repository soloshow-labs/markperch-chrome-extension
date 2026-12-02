import { registerMessages, setLanguage, t } from "./core";
import { readLanguage } from "./storage";
import { en } from "./en";
registerMessages(en);
export { t } from "./core";

export async function initializeLanguage() {
  const language = setLanguage(await readLanguage());
  document.documentElement.lang = language;
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]"))
    node.textContent = t(node.dataset.i18n!);
  for (const attribute of ["title", "placeholder", "aria-label"])
    for (const node of document.querySelectorAll<HTMLElement>(
      `[data-i18n-${attribute}]`,
    ))
      node.setAttribute(
        attribute,
        t(node.getAttribute(`data-i18n-${attribute}`)!),
      );
  return language;
}
