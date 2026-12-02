import { it, expect } from "vitest";
import { createSessionRegistry } from "../../src/application/sessions";
it("binds one-shot grants to sender documents and invalidates navigation", () => {
  let now = 1;
  const r = createSessionRegistry(() => now, {
    extensionId: "test",
  });
  const page = {
    kind: "document",
    tabId: 7,
    documentId: "top",
    url: "https://example.test/",
    revision: 0,
  } as const;
  const sender = {
    extensionId: "test",
    tabId: 20,
    documentId: "panel",
    frameId: 0,
    url: "chrome-extension://test/fallback.html",
  };
  const grant = r.issue(page, 20);
  expect(r.redeem(grant, { ...sender, tabId: page.tabId })).toBeNull();
  expect(r.redeem(grant, { ...sender, frameId: 2 })).toBeNull();
  const session = r.redeem(grant, sender)!;
  expect(session).toBeTruthy();
  expect(r.redeem(grant, sender)).toBeNull();
  expect(r.allows(session, { ...sender, documentId: "other" }, page)).toBe(
    false,
  );
  expect(
    r.allows(session, sender, {
      kind: "document",
      tabId: page.tabId,
      url: page.url,
      documentId: page.documentId,
      revision: page.revision,
    }),
  ).toBe(true);
  expect(r.allows(session, sender, { ...page, documentId: "other" })).toBe(
    false,
  );
  expect(r.hasPanelSession(20)).toBe(true);
  r.invalidateTab(7);
  expect(r.hasPanelSession(20)).toBe(false);
  expect(r.allows(session, sender, page)).toBe(false);
  const next = r.redeem(r.issue(page, 20), sender)!;
  now += 31 * 60_000;
  expect(r.hasPanelSession(20)).toBe(false);
  expect(r.get(next, sender)).toBeNull();
  const expired = r.issue(page, 20);
  now += 30001;
  expect(r.redeem(expired, sender)).toBeNull();
});

it("redeems restricted window grants only in the registered top-level window", () => {
  const r = createSessionRegistry(Date.now, {
    extensionId: "test",
  });
  const grant = r.issue(
    { kind: "metadata", tabId: 7, url: "chrome://version/", revision: 0 },
    20,
  );
  const sender = {
    extensionId: "test",
    tabId: 20,
    documentId: "window",
    frameId: 1,
    url: "chrome-extension://test/fallback.html",
  };
  expect(r.redeem(grant, sender)).toBeNull();
  expect(r.redeem(grant, { ...sender, frameId: 0, tabId: 21 })).toBeNull();
  expect(r.redeem(grant, { ...sender, frameId: 0 })).toBeTruthy();
});
