import { afterEach, it, expect, vi } from "vitest";
import { parseRequest } from "../../src/contracts/messages";
import { getSettings } from "../../src/settings/local";
import {
  applyRecommendation,
  shouldSubmit,
} from "../../src/application/selection";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";

afterEach(() => vi.unstubAllGlobals());
it("rejects malformed edit snapshots and oversized inputs", () => {
  expect(
    parseRequest({
      type: "save",
      input: {
        operationId: "a",
        sessionId: "s",
        page: {
          kind: "metadata",
          tabId: 1,
          url: "https://example.test",
          revision: 0,
        },
        folderId: "f",
        title: "t",
        url: "https://example.test",
        target: { kind: "edit" },
        feedback: { version: 1, selection: "manual" },
      },
    }),
  ).toBeNull();
  expect(
    parseRequest({ type: "search", sessionId: "s", query: "x".repeat(257) }),
  ).toBeNull();
  expect(
    parseRequest({ type: "settings-get", endpoint: "https://evil.test" }),
  ).toBeNull();
});
it("does not submit IME composition, held Enter or directory search", () => {
  for (const [composing, isComposing, repeat, search] of [
    [true, false, false, false],
    [false, true, false, false],
    [false, false, true, false],
    [false, false, false, true],
  ])
    expect(
      shouldSubmit(
        { key: "Enter", isComposing: !!isComposing, repeat: !!repeat },
        !!composing,
        !!search,
      ),
    ).toBe(false);
  expect(
    shouldSubmit(
      { key: "Enter", isComposing: false, repeat: false },
      false,
      false,
    ),
  ).toBe(true);
  const manual = { folderId: "mine", origin: "manual" } as const;
  expect(
    applyRecommendation(manual, { status: "complete", best: "other" }),
  ).toBe(manual);
});
it("serializes writes across callers and survives a rejected job", async () => {
  const serial = createWriteCoordinator();
  const order: string[] = [];
  const first = serial(async () => {
    order.push("a");
    await Promise.resolve();
    order.push("b");
    throw Error("failed");
  }).catch(() => {});
  const second = serial(async () => {
    order.push("c");
  });
  await Promise.all([first, second]);
  expect(order).toEqual(["a", "b", "c"]);
});

it("validates Wave 0 settings fields, new RPC variants, and conditional request byte limits", async () => {
  expect(
    parseRequest({
      type: "settings-set",
      enabled: true,
      hiddenOrigins: [],
      autoCloseAfterSave: false,
    }),
  ).toEqual({
    type: "settings-set",
    enabled: true,
    hiddenOrigins: [],
    autoCloseAfterSave: false,
  });
  expect(
    parseRequest({
      type: "settings-set",
      enabled: true,
      hiddenOrigins: [],
      autoCloseAfterSave: "false",
    }),
  ).toBeNull();

  expect(
    parseRequest({
      type: "semantic-settings-set",
      enabled: true,
      portraitFreshness: "strict",
      semanticSkipFolderLimit: 350,
      semanticTimeoutMs: 5000,
    }),
  ).toEqual({
    type: "semantic-settings-set",
    enabled: true,
    portraitFreshness: "strict",
    semanticSkipFolderLimit: 350,
    semanticTimeoutMs: 5000,
  });
  expect(
    parseRequest({
      type: "semantic-settings-set",
      enabled: true,
      semanticSkipFolderLimit: 351,
    }),
  ).toBeNull();
  expect(
    parseRequest({
      type: "recommendation-settings-set",
      expectedRevision: 1,
      enabled: true,
      excludedOrigins: [],
      portraitFreshness: "soft",
      semanticSkipFolderLimit: 0,
      semanticTimeoutMs: 100,
    }),
  ).toEqual({
    type: "recommendation-settings-set",
    expectedRevision: 1,
    enabled: true,
    excludedOrigins: [],
    portraitFreshness: "soft",
    semanticSkipFolderLimit: 0,
    semanticTimeoutMs: 100,
  });
  expect(
    parseRequest({
      type: "recommendation-settings-set",
      expectedRevision: 1,
      enabled: true,
      excludedOrigins: [],
      semanticTimeoutMs: 99,
    }),
  ).toBeNull();
  expect(
    parseRequest({
      type: "recommendation-settings-set",
      expectedRevision: 1,
      enabled: true,
      excludedOrigins: [],
      semanticTimeoutMs: 5001,
    }),
  ).toBeNull();
  expect(
    parseRequest({
      type: "recommendation-settings-set",
      expectedRevision: 1,
      enabled: true,
      excludedOrigins: [],
      semanticSkipFolderLimit: 12.5,
    }),
  ).toBeNull();

  expect(parseRequest({ type: "portrait-notify" })).toEqual({
    type: "portrait-notify",
  });
  expect(parseRequest({ type: "portrait-notify", folderId: "f1" })).toEqual({
    type: "portrait-notify",
    folderId: "f1",
  });
  expect(parseRequest({ type: "backup-export-snapshot" })).toEqual({
    type: "backup-export-snapshot",
  });

  const largePortraits = Array.from({ length: 350 }, (_, i) => ({
    folderPath: `书签栏 / 目录-${i}-${"a".repeat(220)}`,
    sourceHash: `hash-${i}`,
    portrait: {
      purpose: `用于整理第 ${i} 类开发与工程参考资料`,
      includes: ["Docs", "Guides"],
      excludes: [],
      distinctions: [],
      needsMore: false,
    },
    updatedAt: 1700000000000 + i,
  }));
  const largePayload = {
    type: "backup-apply-portraits",
    portraits: largePortraits,
  };
  expect(JSON.stringify(largePayload).length).toBeGreaterThan(100_000);
  expect(parseRequest(largePayload)).toEqual(largePayload);

  expect(
    parseRequest({
      type: "settings-set",
      enabled: true,
      hiddenOrigins: Array.from(
        { length: 100 },
        (_, i) => `https://site-${i}-${"x".repeat(700)}.example`,
      ),
    }),
  ).toBeNull();

  vi.stubGlobal("chrome", {
    storage: {
      local: { get: async () => ({ settings: { enabled: true } }) },
    },
  });
  expect((await getSettings()).autoCloseAfterSave).toBe(true);

  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => ({
          settings: { enabled: true, autoCloseAfterSave: false },
        }),
      },
    },
  });
  expect((await getSettings()).autoCloseAfterSave).toBe(false);
});
