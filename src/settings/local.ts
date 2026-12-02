import { defaults, type LocalSettings } from "../contracts/domain";
export async function getSettings(): Promise<LocalSettings> {
  const raw = (await chrome.storage.local.get("settings")).settings as
    Partial<LocalSettings> | undefined;
  return {
    ...defaults,
    ...raw,
    hiddenOrigins: Array.isArray(raw?.hiddenOrigins) ? raw.hiddenOrigins : [],
    pinnedFolderIds: Array.isArray(raw?.pinnedFolderIds)
      ? [
          ...new Set(
            raw.pinnedFolderIds.filter(
              (item): item is string =>
                typeof item === "string" && item.trim().length > 0,
            ),
          ),
        ].slice(0, 8)
      : [],
    position: raw?.position ?? defaults.position,
    autoCloseAfterSave:
      typeof raw?.autoCloseAfterSave === "boolean"
        ? raw.autoCloseAfterSave
        : defaults.autoCloseAfterSave,
  };
}
export async function setSettings(settings: LocalSettings) {
  await chrome.storage.local.set({ settings });
}
