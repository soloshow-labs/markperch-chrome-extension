// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { defaults } from "../../src/providers/config";
import { mountRecommendationSettings } from "../../src/ui/recommendation-settings";
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
it("shows local feedback counts and refreshes after clearing without invoking model or index actions", async () => {
  let cleared = false;
  const calls: string[] = [];
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (request: { type: string }) => {
        calls.push(request.type);
        if (request.type === "clear-preferences") cleared = true;
        return {
          ok: true,
          data:
            request.type === "recommendation-settings-get"
              ? { enabled: true, excludedOrigins: [], revision: 0 }
              : request.type === "preference-summary"
                ? {
                    scanned: 5,
                    valid: cleared ? 0 : 5,
                    learningEligible: cleared ? 0 : 2,
                    counts: {
                      manual: cleared ? 0 : 1,
                      corrected: cleared ? 0 : 1,
                      accepted: cleared ? 0 : 1,
                      retained: cleared ? 0 : 1,
                      unknown: cleared ? 0 : 1,
                    },
                  }
                : true,
        };
      },
    },
  });
  mountRecommendationSettings(document.body);
  await vi.waitFor(() =>
    expect(
      document.querySelector(".preference-summary")?.textContent,
    ).toContain("可参考的手选记录：2 条"),
  );
  expect(document.querySelector(".preference-summary")?.textContent).toContain(
    "不是准确率",
  );
  [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent === "清除学习记录")!
    .click();
  await vi.waitFor(() =>
    expect(
      document.querySelector(".preference-summary")?.textContent,
    ).toContain("可参考的手选记录：0 条"),
  );
  expect([...new Set(calls)].sort()).toEqual([
    "clear-preferences",
    "preference-summary",
    "recommendation-settings-get",
  ]);
});
it("automatically saves switches, restores failure and keeps unsaved exclusions separate", async () => {
  let rejectSave = true;
  const writes: any[] = [];
  vi.stubGlobal("chrome", {
    permissions: { contains: async () => true, request: async () => true },
    runtime: {
      sendMessage: async (r: {
        type: string;
        enabled?: boolean;
        excludedOrigins?: string[];
        expectedRevision?: number;
      }) => {
        if (r.type === "recommendation-settings-set") {
          writes.push(r);
          if (rejectSave) throw new Error("保存失败，请重试。");
          return {
            ok: true,
            data: {
              enabled: r.enabled,
              excludedOrigins: r.excludedOrigins,
              revision: 1,
            },
          };
        }
        return {
          ok: true,
          data:
            r.type === "recommendation-settings-get"
              ? {
                  enabled: false,
                  excludedOrigins: ["https://saved.example"],
                  revision: 0,
                }
              : r.type === "ai-get"
                ? [
                    {
                      capability: "jev",
                      hasCredential: true,
                      model: "jev",
                      endpoint: "https://api.example",
                    },
                  ]
                : { learningEligible: 0 },
        };
      },
    },
  });
  const controller = mountRecommendationSettings(document.body);
  controller.serviceChanged({
    ...defaults("jev"),
    hasCredential: true,
    model: "jev",
    endpoint: "https://api.example",
  });
  const badge = document.querySelector<HTMLElement>("h2 .status-badge")!;
  const input = document.querySelector<HTMLInputElement>(
    "#recommendation-enabled",
  )!;
  await vi.waitFor(() => expect(input.disabled).toBe(false));
  document.querySelector("textarea")!.value = "https://unsaved.example";
  input.click();
  await vi.waitFor(() => expect(input.disabled).toBe(false));
  expect(input.checked).toBe(false);
  expect(badge.dataset.tone).toBe("neutral");
  rejectSave = false;
  input.click();
  await vi.waitFor(() => expect(badge.dataset.tone).toBe("success"));
  expect(
    writes.every((w) => w.excludedOrigins.join() === "https://saved.example"),
  ).toBe(true);
  expect(document.querySelector("textarea")!.value).toBe(
    "https://unsaved.example",
  );
  expect(badge.querySelector("[aria-hidden=true]")).not.toBeNull();
  expect(document.body.textContent).not.toContain("保存推荐设置");
});

it("allows an unrelated settings revision and refuses a stale recommendation edit", async () => {
  let settings = {
    enabled: true,
    excludedOrigins: ["https://private.example"],
    revision: 1,
  };
  const sendMessage = vi.fn(
    async (request: { type: string; expectedRevision?: number }) => {
      if (request.type === "recommendation-settings-set") {
        expect(request.expectedRevision).toBe(settings.revision);
        settings = { ...settings, revision: settings.revision + 1 };
      }
      return { ok: true, data: settings };
    },
  );
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  mountRecommendationSettings(document.body);
  const strategy = document.querySelector<HTMLSelectElement>(
    "#recommendation-strategy",
  )!;
  await vi.waitFor(() => expect(strategy.disabled).toBe(false));
  settings = { ...settings, revision: 2 };
  const changeStrategy = () => {
    strategy.value = "thorough";
    strategy.dispatchEvent(new Event("change"));
  };
  changeStrategy();
  await vi.waitFor(() => expect(strategy.disabled).toBe(false));
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "recommendation-settings-set",
      expectedRevision: 2,
      excludedOrigins: ["https://private.example"],
    }),
  );
  sendMessage.mockClear();
  settings = {
    ...settings,
    excludedOrigins: ["https://private.example", "https://new.example"],
    revision: 4,
  };
  changeStrategy();
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("设置已改变"),
  );
  expect(sendMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "recommendation-settings-set" }),
  );
});
