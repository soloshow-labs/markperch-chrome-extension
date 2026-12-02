import { afterEach, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { errorText } from "../../src/providers/config";
import { en } from "../../src/i18n/en";
import {
  defaultLanguage,
  getLanguage,
  normalizeLanguage,
  registerMessages,
  setLanguage,
  t,
  translateError,
} from "../../src/i18n/core";
import { readLanguage, saveLanguage } from "../../src/i18n/storage";

registerMessages(en);
afterEach(() => {
  setLanguage(defaultLanguage);
  vi.unstubAllGlobals();
});
it("defaults to Chinese for absent, old or unsupported language preferences", async () => {
  for (const language of [undefined, null, "fr", "en-US", { value: "en" }]) {
    vi.stubGlobal("chrome", {
      storage: { local: { get: async () => ({ language }) } },
    });
    expect(await readLanguage()).toBe("zh-CN");
  }
  expect(normalizeLanguage("en")).toBe("en");
  expect(t("确认收藏")).toBe("确认收藏");
  expect(translateError("AI 设置：网络不可用")).toBe("AI 设置：网络不可用");
});
it("keeps user content and replacement braces unchanged in English messages", () => {
  setLanguage("en");
  expect(t("最近保存：{0}", "确认收藏 {1} <img src=x>")).toBe(
    "Last saved: 确认收藏 {1} <img src=x>",
  );
  expect(t("Unknown provider response")).toBe("Unknown provider response");
  expect(
    translateError("AI 设置：请求超时，未自动重试；服务端可能已计费。"),
  ).toBe(
    "AI settings: Request timed out without automatic retry. The service may have charged it.",
  );
});
it("preserves every interpolation slot and contains no Chinese in English translations", () => {
  const slots = (text: string) =>
    [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();
  for (const [key, value] of Object.entries(en)) {
    expect(value, key).not.toMatch(/[\u3400-\u9fff]/u);
    expect(slots(value), key).toEqual(slots(key));
  }
});
it("persists only the language preference without touching settings or credentials", async () => {
  const stored = {
    settings: { enabled: false },
    credentials: "fixture",
    language: "zh-CN",
  };
  const set = vi.fn(async (patch) => Object.assign(stored, patch));
  vi.stubGlobal("chrome", {
    storage: { local: { set, get: async () => stored } },
  });
  await saveLanguage("en");
  expect(set).toHaveBeenCalledExactlyOnceWith({ language: "en" });
  expect(stored.settings).toEqual({ enabled: false });
  expect(stored.credentials).toBe("fixture");
  expect(await readLanguage()).toBe("en");
  expect(getLanguage()).toBe("zh-CN"); // Applying is explicit, after persistence.
});
it("falls back to Chinese when local preference storage cannot be read", async () => {
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => {
          throw Error("unavailable");
        },
      },
    },
  });
  expect(await readLanguage()).toBe("zh-CN");
});

it("provides English for every literal UI message, thrown error, HTML translation attribute and owned service error", () => {
  const messages = new Map<string, string>();
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (path.endsWith(".ts") && !path.endsWith("/i18n/en.ts")) {
        for (const match of readFileSync(path, "utf8").matchAll(
          /\b(?:t|Error)\s*\(\s*("(?:[^"\\]|\\.)*")/g,
        ))
          messages.set(JSON.parse(match[1]!), path);
      } else if (path.endsWith(".html")) {
        for (const match of readFileSync(path, "utf8").matchAll(
          /data-i18n(?:-[\w-]+)?="([^"]*)"/g,
        ))
          messages.set(match[1]!, path);
      }
    }
  };
  walk("src");
  walk("entrypoints");
  for (const message of Object.values(errorText))
    messages.set(message, "service error");
  const missing = [...messages].filter(
    ([key]) => /[\u3400-\u9fff]/u.test(key) && !Object.hasOwn(en, key),
  );
  expect(missing).toEqual([]);
});
