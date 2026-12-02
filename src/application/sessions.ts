import type { PageKey, PanelSender } from "../contracts/domain";
export function createSessionRegistry(
  now: () => number,
  identity: { extensionId: string },
  onSessionRevoked?: (sessionId: string) => void,
) {
  const grants = new Map<
    string,
    { page: PageKey; expires: number; fallbackTabId: number }
  >();
  const sessions = new Map<
    string,
    { page: PageKey; sender: PanelSender; expires: number }
  >();
  const equalSender = (a: PanelSender, b: PanelSender) =>
    a.extensionId === b.extensionId &&
    a.tabId === b.tabId &&
    a.documentId === b.documentId &&
    a.frameId === b.frameId &&
    a.url === b.url;
  function revoke(id: string) {
    sessions.delete(id);
    onSessionRevoked?.(id);
  }
  function sweep() {
    for (const [k, v] of grants) if (v.expires < now()) grants.delete(k);
    for (const [k, v] of sessions) if (v.expires < now()) revoke(k);
  }
  return {
    issue(page: PageKey, fallbackTabId: number) {
      sweep();
      const id = crypto.randomUUID();
      grants.set(id, {
        page: { ...page },
        expires: now() + 30000,
        fallbackTabId,
      });
      return id;
    },
    redeem(grant: string, sender: PanelSender) {
      sweep();
      const g = grants.get(grant);
      if (!g) return null;
      let url: URL;
      try {
        url = new URL(sender.url);
      } catch {
        return null;
      }
      if (
        sender.extensionId !== identity.extensionId ||
        url.protocol !== "chrome-extension:" ||
        url.hostname !== identity.extensionId ||
        url.pathname !== "/fallback.html" ||
        url.search ||
        sender.tabId !== g.fallbackTabId ||
        sender.frameId !== 0 ||
        !sender.documentId
      )
        return null;
      grants.delete(grant);
      const id = crypto.randomUUID();
      sessions.set(id, {
        page: g.page,
        sender: { ...sender },
        expires: now() + 30 * 60 * 1000,
      });
      return id;
    },
    get(id: string, sender: PanelSender) {
      sweep();
      const s = sessions.get(id);
      return s && equalSender(s.sender, sender) ? { ...s.page } : null;
    },
    allows(id: string, sender: PanelSender, page: PageKey) {
      const p = this.get(id, sender);
      return (
        !!p &&
        p.tabId === page.tabId &&
        p.url === page.url &&
        p.revision === page.revision &&
        (p.kind === "metadata"
          ? page.kind === "metadata"
          : page.kind === "document" && p.documentId === page.documentId)
      );
    },
    hasPanelSession(tabId: number) {
      sweep();
      return [...sessions.values()].some((s) => s.sender.tabId === tabId);
    },
    invalidateTab(tabId: number) {
      for (const [k, g] of grants)
        if (g.page.tabId === tabId || g.fallbackTabId === tabId)
          grants.delete(k);
      for (const [k, s] of sessions)
        if (s.page.tabId === tabId || s.sender.tabId === tabId) revoke(k);
    },
  };
}
