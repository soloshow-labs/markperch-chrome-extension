import { createWriteCoordinator } from "../bookmarks/write-coordinator";
type Permissions = Pick<typeof chrome.permissions, "getAll">;
type Scripts = Pick<
  typeof chrome.scripting,
  | "getRegisteredContentScripts"
  | "registerContentScripts"
  | "updateContentScripts"
  | "unregisterContentScripts"
>;
const GLOBAL_HOST_PATTERNS = new Set([
  "http://*/*",
  "https://*/*",
  "<all_urls>",
]);

/** Serialize the entire read/modify sequence, not just its final write. */
export function createLauncherRegistration(
  permissions: Permissions,
  scripts: Scripts,
  options?: {
    isEnabled?: () => Promise<boolean>;
    requireGlobalHost?: boolean;
  },
) {
  const serialize = createWriteCoordinator();
  return () =>
    serialize(async () => {
      const enabled = options?.isEnabled ? await options.isEnabled() : true;
      const granted = await permissions.getAll();
      const rawOrigins = (granted.origins ?? []).filter((o) =>
        /^https?:/.test(o),
      );
      const origins = options?.requireGlobalHost
        ? rawOrigins.filter((o) => GLOBAL_HOST_PATTERNS.has(o))
        : rawOrigins;
      const registered = await scripts.getRegisteredContentScripts({
        ids: ["markperch-launcher"],
      });
      if (!enabled || !origins.length) {
        if (registered.length)
          await scripts.unregisterContentScripts({
            ids: ["markperch-launcher"],
          });
        return;
      }
      const config: chrome.scripting.RegisteredContentScript = {
        id: "markperch-launcher",
        matches: origins,
        js: ["content-scripts/content.js"],
        runAt: "document_idle",
        persistAcrossSessions: true,
      };
      if (registered.length) await scripts.updateContentScripts([config]);
      else await scripts.registerContentScripts([config]);
    });
}
