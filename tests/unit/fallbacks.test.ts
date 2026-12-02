import { expect, it, vi } from "vitest";
import {
  Fallbacks,
  shouldInvalidateOnLoading,
} from "../../src/application/fallbacks";
function harness() {
  let data: unknown;
  const store = {
    read: async () => structuredClone(data),
    write: async (value: unknown) => {
      data = structuredClone(value);
    },
  };
  return { store, service: new Fallbacks(store) };
}
it("requires permission before metadata access, then binds the source across worker restart", async () => {
  const h = harness();
  await h.service.bind(20, 10, 0);
  expect(await h.service.resolve(20, async () => ({}))).toEqual({
    kind: "permission",
  });
  const ready = await h.service.resolve(20, async () => ({
    url: "chrome://version/",
    status: "complete",
  }));
  expect(ready).toMatchObject({
    kind: "ready",
    page: { tabId: 10, url: "chrome://version/", revision: 0 },
  });
  const restarted = new Fallbacks(h.store);
  expect(
    await restarted.resolve(20, async () => ({ url: "chrome://version/" })),
  ).toEqual(ready);
  await expect(
    restarted.resolve(21, async () => ({ url: "chrome://version/" })),
  ).rejects.toThrow("工具栏");
});
it("rejects same-URL navigation during permission prompts and after worker restart", async () => {
  const h = harness();
  await h.service.bind(20, 10, 0);
  await h.service.changed(10);
  const restarted = new Fallbacks(h.store);
  await expect(
    restarted.resolve(20, async () => ({ url: "chrome://version/" })),
  ).rejects.toThrow("页面已改变");
});
it("rejects removed sources and does not authorize copied window URLs", async () => {
  const h = harness();
  await h.service.bind(20, 10, 0, "chrome://version/");
  await h.service.changed(10, true);
  await expect(
    h.service.resolve(20, async () => ({ url: "chrome://version/" })),
  ).rejects.toThrow("工具栏");
});
it("rejects a changed known URL even when no navigation event was observed", async () => {
  const h = harness();
  await h.service.bind(20, 10, 0, "chrome://version/");
  await expect(
    h.service.resolve(20, async () => ({ url: "chrome://settings/" })),
  ).rejects.toThrow("页面已改变");
});

it("keeps the native window bound to its source document across worker restart", async () => {
  const { service, store } = harness();
  const url = "https://example.test/";
  await service.bind(20, 10, 0, url, { documentId: "source", revision: 4 });
  const restarted = new Fallbacks(store);
  const getTab = async () => ({ url, status: "complete" });
  expect(await restarted.resolve(20, getTab)).toEqual({
    kind: "ready",
    page: {
      kind: "document",
      tabId: 10,
      documentId: "source",
      url,
      revision: 4,
    },
  });
  expect(await restarted.changed(10)).toEqual([20]);
  await expect(restarted.resolve(20, getTab)).rejects.toThrow("工具栏");
});

it("exposes has, binding, bindings, unbind helpers and isolates rebinding across source tabs", async () => {
  const { service, store } = harness();
  expect(await service.has(20)).toBe(false);
  expect(await service.binding(20)).toBeNull();
  expect(await service.bindings()).toEqual([]);

  await service.bind(20, 10, 0, "https://one.test/", {
    documentId: "doc-1",
    revision: 1,
  });
  expect(await service.has(20)).toBe(true);
  expect(await service.binding(20)).toEqual({
    sourceTabId: 10,
    revision: 0,
    url: "https://one.test/",
    document: { documentId: "doc-1", revision: 1 },
  });
  expect(await service.bindings()).toHaveLength(1);

  // Rebind popup tab 20 from sourceTab 10 to sourceTab 11
  await service.bind(20, 11, 2, "https://two.test/", {
    documentId: "doc-2",
    revision: 0,
  });
  // Closing old sourceTab 10 must NOT unbind or close popup tab 20
  expect(await service.changed(10, true)).toEqual([]);
  expect(await service.has(20)).toBe(true);

  const restarted = new Fallbacks(store);
  expect(await restarted.binding(20)).toEqual({
    sourceTabId: 11,
    revision: 2,
    url: "https://two.test/",
    document: { documentId: "doc-2", revision: 0 },
  });

  // Navigating sourceTab 11 closes & unbinds popup tab 20
  expect(await restarted.changed(11)).toEqual([20]);
  expect(await restarted.has(20)).toBe(false);

  await restarted.bind(21, 12, 0, "https://three.test/");
  await restarted.unbind(21);
  expect(await restarted.has(21)).toBe(false);
});

it("allows document-bound pages while tab.status is loading, while keeping metadata loading and URL checks strict", async () => {
  const { service } = harness();
  const url = "https://github.com/org/repo?utm_source=ext";
  await service.bind(20, 10, 0, url, { documentId: "doc-1", revision: 0 });

  expect(
    await service.resolve(20, async () => ({ url, status: "loading" })),
  ).toEqual({
    kind: "ready",
    page: {
      kind: "document",
      tabId: 10,
      documentId: "doc-1",
      url,
      revision: 0,
    },
  });

  await expect(
    service.resolve(20, async () => ({
      url: "https://github.com/org/other",
      status: "loading",
    })),
  ).rejects.toThrow("页面已改变");

  await service.bind(21, 11, 0, "chrome://version/");
  await expect(
    service.resolve(21, async () => ({
      url: "chrome://version/",
      status: "loading",
    })),
  ).rejects.toThrow("页面已改变");
  expect(
    await service.resolve(21, async () => ({
      url: "chrome://version/",
      status: "complete",
    })),
  ).toMatchObject({
    kind: "ready",
    page: { kind: "metadata", tabId: 11, url: "chrome://version/" },
  });
});

it("shouldInvalidateOnLoading skips invalidation only when every bound document for the tab is still alive", async () => {
  const { service } = harness();
  const validate = vi.fn(async () => true);

  // No active bindings -> invalidate caches as usual.
  expect(
    await shouldInvalidateOnLoading(service, 10, "https://a.test/", validate),
  ).toBe(true);
  expect(validate).not.toHaveBeenCalled();

  // Active document binding with matching URL and live documentId -> skip invalidation.
  await service.bind(20, 10, 0, "https://a.test/", {
    documentId: "doc-a",
    revision: 2,
  });
  expect(
    await shouldInvalidateOnLoading(service, 10, "https://a.test/", validate),
  ).toBe(false);
  expect(validate).toHaveBeenCalledWith({
    kind: "document",
    tabId: 10,
    url: "https://a.test/",
    documentId: "doc-a",
    revision: 2,
  });

  // Tab URL diverged -> invalidate even without relying on document ping.
  expect(
    await shouldInvalidateOnLoading(service, 10, "https://b.test/", validate),
  ).toBe(true);

  // F5 reload destroyed old documentId -> validatePage returns false -> invalidate.
  validate.mockResolvedValueOnce(false);
  expect(
    await shouldInvalidateOnLoading(service, 10, "https://a.test/", validate),
  ).toBe(true);

  // Metadata binding (no documentId) -> always invalidate on loading.
  await service.bind(21, 11, 0, "chrome://version/");
  expect(
    await shouldInvalidateOnLoading(service, 11, "chrome://version/", validate),
  ).toBe(true);
});

it("does not emit unhandledRejection when eager store.read rejects, while still failing subsequent calls", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const failing = new Fallbacks({
      read: async () => {
        throw new Error("No SW");
      },
      write: async () => {},
    });
    // Wait a macrotask so any unhandled rejection would have surfaced.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(unhandled).toEqual([]);
    await expect(
      failing.resolve(20, async () => ({ url: "https://a.test/" })),
    ).rejects.toThrow("No SW");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

it("bindIfSameSource prevents cross-tab clobbering, changed(removed) closes metadata popups, and shouldInvalidateOnLoading ignores popup tab and stale checks", async () => {
  const { service } = harness();
  await service.bind(20, 10, 0, "https://one.test/", {
    documentId: "doc-old",
    revision: 0,
  });

  // Cross-tab CAS must fail when popup was already rebound to sourceTab 11.
  await service.bind(20, 11, 0, "https://two.test/", {
    documentId: "doc-new",
    revision: 0,
  });
  expect(
    await service.bindIfSameSource(20, 10, 1, "https://one.test/", {
      documentId: "doc-old-2",
      revision: 0,
    }),
  ).toBe(false);
  expect((await service.binding(20))?.sourceTabId).toBe(11);

  // shouldInvalidateOnLoading must immediately return false for popup windowTabId itself.
  const validate = vi.fn(async () => false);
  expect(
    await shouldInvalidateOnLoading(
      service,
      20,
      "chrome-extension://id/fallback.html",
      validate,
    ),
  ).toBe(false);
  expect(validate).not.toHaveBeenCalled();

  // If a newer binding replaces doc-new while validatePage is mid-flight, stale false must not invalidate.
  let releaseValidate!: (ok: boolean) => void;
  const slowValidate = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        releaseValidate = resolve;
      }),
  );
  const pendingCheck = shouldInvalidateOnLoading(
    service,
    11,
    "https://two.test/",
    slowValidate,
  );
  await vi.waitFor(() => expect(slowValidate).toHaveBeenCalledTimes(1));
  await service.bind(20, 11, 1, "https://two.test/", {
    documentId: "doc-newer",
    revision: 0,
  });
  releaseValidate(false);
  expect(await pendingCheck).toBe(false);

  // Closing a metadata-bound source tab must return its popup tab ID to close.
  await service.bind(30, 12, 0, "chrome://version/");
  expect(await service.changed(12, true)).toEqual([30]);
});
