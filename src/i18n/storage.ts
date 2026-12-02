import { normalizeLanguage, type Language } from "./core";
export async function readLanguage(): Promise<Language> {
  try {
    return normalizeLanguage(
      (await chrome.storage.local.get("language")).language,
    );
  } catch {
    return "zh-CN";
  }
}
export async function saveLanguage(language: Language): Promise<void> {
  await chrome.storage.local.set({ language: normalizeLanguage(language) });
}
