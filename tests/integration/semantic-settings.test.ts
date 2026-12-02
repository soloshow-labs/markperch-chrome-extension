import { afterEach, expect, it, vi } from "vitest";
import { saveSemanticEnabled } from "../../src/settings/semantic";
import { recommendationSettings } from "../../src/recommendation/chrome-port";
import { parseRequest } from "../../src/contracts/messages";
import { recommendationDefaults } from "../../src/recommendation/types";
afterEach(() => vi.unstubAllGlobals());
it("defaults old saved configurations to off without discarding exclusions", async () => {
  const stored = {
    enabled: true,
    excludedOrigins: ["https://private.example"],
    ignoredFolderIds: ["private"],
    revision: 7,
  };
  vi.stubGlobal("chrome", {
    storage: {
      local: { get: async () => ({ recommendationSettings: stored }) },
    },
  });
  expect(await recommendationSettings()).toEqual({
    ...stored,
    semanticEnabled: false,
  });
});
it("persists only the semantic preference and revision, retaining all other policy", async () => {
  const previous = {
    ...recommendationDefaults,
    enabled: true,
    ignoredFolderIds: ["private"],
    excludedOrigins: ["https://private.example"],
    revision: 7,
  };
  const write = vi.fn(async () => {}),
    invalidate = vi.fn();
  await saveSemanticEnabled(
    { read: async () => previous, write, invalidate },
    true,
  );
  expect(write).toHaveBeenCalledWith({
    ...previous,
    semanticEnabled: true,
    revision: 8,
  });
  expect(invalidate).toHaveBeenCalledOnce();
  expect(write.mock.invocationCallOrder[0]).toBeLessThan(
    invalidate.mock.invocationCallOrder[0]!,
  );
});
it("leaves active tasks alone if preference persistence fails", async () => {
  const invalidate = vi.fn();
  await expect(
    saveSemanticEnabled(
      {
        read: async () => recommendationDefaults,
        write: async () => {
          throw Error("storage unavailable");
        },
        invalidate,
      },
      false,
    ),
  ).rejects.toThrow("storage unavailable");
  expect(invalidate).not.toHaveBeenCalled();
});
it("accepts only a boolean preference through the strict message contract", () => {
  expect(
    parseRequest({ type: "semantic-settings-set", enabled: true }),
  ).toEqual({ type: "semantic-settings-set", enabled: true });
  expect(
    parseRequest({ type: "semantic-settings-set", enabled: "true" }),
  ).toBeNull();
  expect(
    parseRequest({
      type: "semantic-settings-set",
      enabled: true,
      excludedOrigins: [],
    }),
  ).toBeNull();
});

it("preserves valid optional Wave 0 fields and sanitizes invalid ones without wiping core settings", async () => {
  const validStored = {
    enabled: true,
    excludedOrigins: ["https://private.example"],
    ignoredFolderIds: ["private"],
    portraitFreshness: "strict",
    semanticSkipFolderLimit: 64,
    semanticTimeoutMs: 1200,
    revision: 7,
  };
  vi.stubGlobal("chrome", {
    storage: {
      local: { get: async () => ({ recommendationSettings: validStored }) },
    },
  });
  expect(await recommendationSettings()).toEqual({
    ...validStored,
    semanticEnabled: false,
  });

  const corruptedOptional = {
    enabled: true,
    excludedOrigins: ["https://keep.example"],
    ignoredFolderIds: ["keep-folder"],
    portraitFreshness: "invalid",
    semanticSkipFolderLimit: 999,
    semanticTimeoutMs: 50,
    revision: 9,
  };
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => ({ recommendationSettings: corruptedOptional }),
      },
    },
  });
  expect(await recommendationSettings()).toEqual({
    enabled: true,
    semanticEnabled: false,
    excludedOrigins: ["https://keep.example"],
    ignoredFolderIds: ["keep-folder"],
    revision: 9,
  });
});

it("supports optional Wave 0 settings patch in saveSemanticEnabled", async () => {
  const previous = {
    ...recommendationDefaults,
    enabled: true,
    revision: 3,
  };
  const write = vi.fn(async () => {});
  const invalidate = vi.fn();
  await saveSemanticEnabled(
    { read: async () => previous, write, invalidate },
    true,
    {
      portraitFreshness: "strict",
      semanticSkipFolderLimit: 48,
      semanticTimeoutMs: 1500,
    },
  );
  expect(write).toHaveBeenCalledWith({
    ...previous,
    semanticEnabled: true,
    portraitFreshness: "strict",
    semanticSkipFolderLimit: 48,
    semanticTimeoutMs: 1500,
    revision: 4,
  });
  expect(invalidate).toHaveBeenCalledOnce();
});
