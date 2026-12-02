// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mountAISettings } from "../../src/ui/settings";
import { mountRecommendationSettings } from "../../src/ui/recommendation-settings";
import {
  capabilities,
  defaults,
  type PublicConfig,
} from "../../src/providers/config";
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
async function fixture(
  options: {
    stored?: boolean;
    enabled?: boolean;
    permission?: boolean;
    failConfig?: boolean;
    failEnable?: boolean;
    delaySave?: boolean;
    settingsRead?: "pending" | "failed";
  } = {},
) {
  let configs: PublicConfig[] = capabilities.map((c) => ({
    ...defaults(c),
    hasCredential: options.stored ?? false,
  }));
  let permission = options.permission ?? true,
    failConfig = options.failConfig ?? false,
    failEnable = options.failEnable ?? false;
  let settings = {
    enabled: options.enabled ?? false,
    excludedOrigins: ["https://private.example"],
    ignoredFolderIds: [],
    revision: 1,
  };
  let releaseSave = () => {};
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    permissions: {
      request: vi.fn(async () => permission),
      contains: async () => permission,
    },
    runtime: {
      sendMessage: async (request: any) => {
        calls.push(request);
        if (
          request.type === "recommendation-settings-get" &&
          options.settingsRead === "pending"
        )
          return new Promise(() => {});
        if (
          request.type === "recommendation-settings-get" &&
          options.settingsRead === "failed"
        )
          throw Error("设置读取失败");
        if (request.type === "ai-save") {
          if (options.delaySave)
            await new Promise<void>((resolve) => {
              releaseSave = resolve;
            });
          if (failConfig) throw Error("服务信息保存失败");
          configs = configs.map((c) =>
            c.capability === request.config.capability
              ? {
                  ...c,
                  hasCredential: !request.config.clear,
                  model: request.config.model,
                  endpoint: request.config.endpoint,
                  revision: c.revision + 1,
                }
              : c,
          );
        }
        if (request.type === "recommendation-settings-set") {
          if (failEnable) throw Error("开关保存失败");
          expect(request.expectedRevision).toBe(settings.revision);
          settings = {
            ...settings,
            enabled: request.enabled,
            revision: settings.revision + 1,
          };
          return { ok: true, data: settings };
        }
        const data = ["ai-get", "ai-save"].includes(request.type)
          ? configs
          : request.type === "recommendation-settings-get"
            ? settings
            : request.type === "index-status"
              ? []
              : { learningEligible: 0 };
        return { ok: true, data };
      },
    },
  });
  const serviceRoot = document.createElement("div"),
    toggleRoot = document.createElement("div");
  document.body.append(serviceRoot, toggleRoot);
  const controller = mountRecommendationSettings(toggleRoot);
  mountAISettings(serviceRoot, undefined, controller);
  const key = document.querySelector<HTMLInputElement>('[name="jev-key"]')!;
  await vi.waitFor(() => expect(key.disabled).toBe(false));
  const button = document.querySelector<HTMLButtonElement>(
    '[data-capability="jev"] .primary',
  )!;
  const toggle = document.querySelector<HTMLInputElement>(
    "#recommendation-enabled",
  )!;
  if (!options.settingsRead)
    await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  const details = document.querySelector<HTMLDetailsElement>(
    "#recommendation-service",
  )!;
  return {
    key,
    button,
    toggle,
    details,
    calls,
    badge: toggleRoot.querySelector<HTMLElement>("h2 .status-badge")!,
    allowAccess: () => {
      permission = true;
    },
    retryConfig: () => {
      failConfig = false;
    },
    retryEnable: () => {
      failEnable = false;
    },
    continueSave: () => releaseSave(),
  };
}
function fillKey(f: Awaited<ReturnType<typeof fixture>>) {
  f.key.value = "synthetic-only";
  f.key.dispatchEvent(new Event("input"));
}
function paid(calls: any[]) {
  return calls.some((r) =>
    ["ai-test", "index-start", "recommendation-start"].includes(r.type),
  );
}
it("starts off with configuration hidden and no writes or model requests", async () => {
  const f = await fixture();
  expect(f.details.hidden).toBe(true);
  expect(f.toggle.checked).toBe(false);
  expect(
    f.calls.some((r) =>
      ["ai-save", "recommendation-settings-set"].includes(r.type),
    ),
  ).toBe(false);
  expect(paid(f.calls)).toBe(false);
});
it("shows setup after choosing enable, without persisting enabled before setup completes", async () => {
  const f = await fixture();
  f.toggle.click();
  expect(f.toggle.checked).toBe(true);
  expect(f.details.hidden).toBe(false);
  expect(f.details.open).toBe(true);
  expect(f.badge.dataset.tone).toBe("pending");
  expect(f.badge.textContent).toContain("待配置");
  expect(f.button.textContent).toBe("保存并开启");
  expect(f.calls.some((r) => r.type === "recommendation-settings-set")).toBe(
    false,
  );
});
it("cancels setup locally, hides configuration and discards the unsaved key", async () => {
  const f = await fixture();
  f.toggle.click();
  fillKey(f);
  document
    .querySelector<HTMLButtonElement>(
      '[data-capability="jev"] .actions button:nth-child(2)',
    )!
    .click();
  expect(f.details.hidden).toBe(true);
  expect(f.key.value).toBe("");
  expect(
    f.calls.some((r) =>
      ["ai-save", "recommendation-settings-set"].includes(r.type),
    ),
  ).toBe(false);
});
it("completes first setup in one save-and-enable action, preserving exclusions and avoiding model requests", async () => {
  const f = await fixture();
  f.toggle.click();
  fillKey(f);
  f.button.click();
  await vi.waitFor(() => expect(f.badge.dataset.tone).toBe("success"));
  expect(f.details.hidden).toBe(false);
  expect(f.details.open).toBe(false);
  expect(f.button.textContent).toBe("保存修改");
  expect(f.button.disabled).toBe(true);
  expect(chrome.permissions.request).toHaveBeenCalledWith({
    origins: ["https://api.openai.com/*"],
  });
  expect(
    f.calls
      .filter((r) =>
        ["ai-save", "recommendation-settings-set"].includes(r.type),
      )
      .map((r) => r.type),
  ).toEqual(["ai-save", "recommendation-settings-set"]);
  expect(
    f.calls.find((r) => r.type === "recommendation-settings-set")
      .excludedOrigins,
  ).toEqual(["https://private.example"]);
  expect(paid(f.calls)).toBe(false);
});
it("keeps a denied setup pending and retains the draft for a free retry", async () => {
  const f = await fixture({ permission: false });
  f.toggle.click();
  fillKey(f);
  f.button.click();
  await vi.waitFor(() => expect(f.key.disabled).toBe(false));
  expect(f.badge.textContent).toContain("待配置");
  expect(f.key.value).toBe("synthetic-only");
  expect(
    f.calls.some((r) =>
      ["ai-save", "recommendation-settings-set"].includes(r.type),
    ),
  ).toBe(false);
  f.allowAccess();
  f.button.click();
  await vi.waitFor(() => expect(f.badge.dataset.tone).toBe("success"));
  expect(paid(f.calls)).toBe(false);
});
it("keeps a failed service save pending and retries without reporting enabled", async () => {
  const f = await fixture({ failConfig: true });
  f.toggle.click();
  fillKey(f);
  f.button.click();
  await vi.waitFor(() => expect(f.key.disabled).toBe(false));
  expect(f.badge.dataset.tone).toBe("pending");
  expect(f.key.value).toBe("synthetic-only");
  expect(f.calls.some((r) => r.type === "recommendation-settings-set")).toBe(
    false,
  );
  f.retryConfig();
  f.button.click();
  await vi.waitFor(() => expect(f.badge.dataset.tone).toBe("success"));
});
it("retries activation after a partial failure without resaving service or incrementing its revision", async () => {
  const f = await fixture({ failEnable: true });
  f.toggle.click();
  fillKey(f);
  f.button.click();
  await vi.waitFor(() => expect(f.key.disabled).toBe(false));
  expect(f.badge.dataset.tone).toBe("pending");
  expect(f.button.disabled).toBe(false);
  f.retryEnable();
  f.button.click();
  await vi.waitFor(() => expect(f.badge.dataset.tone).toBe("success"));
  expect(f.calls.filter((r) => r.type === "ai-save")).toHaveLength(1);
});
it("reuses an existing service when re-enabling, without showing or resaving the key", async () => {
  const f = await fixture({ stored: true });
  expect(f.details.hidden).toBe(true);
  f.toggle.click();
  await vi.waitFor(() => expect(f.badge.dataset.tone).toBe("success"));
  expect(f.details.open).toBe(false);
  expect(f.calls.some((r) => r.type === "ai-save")).toBe(false);
});
it("allows key editing while on without changing the recommendation switch", async () => {
  const f = await fixture({ stored: true, enabled: true });
  expect(f.details.open).toBe(false);
  f.details.open = true;
  expect(f.key.disabled).toBe(false);
  expect(f.button.disabled).toBe(true);
  fillKey(f);
  f.button.click();
  await vi.waitFor(() => expect(f.key.disabled).toBe(false));
  expect(f.badge.dataset.tone).toBe("success");
  expect(f.button.disabled).toBe(true);
  expect(f.calls.some((r) => r.type === "recommendation-settings-set")).toBe(
    false,
  );
  expect(chrome.permissions.request).not.toHaveBeenCalled();
  expect(paid(f.calls)).toBe(false);
});
it("hides configuration when disabled, and keeps the stored service for the next enable", async () => {
  const f = await fixture({ stored: true, enabled: true });
  f.details.open = true;
  f.toggle.click();
  await vi.waitFor(() => expect(f.toggle.disabled).toBe(false));
  expect(f.details.hidden).toBe(true);
  expect(f.badge.dataset.tone).toBe("neutral");
  f.toggle.click();
  await vi.waitFor(() => expect(f.badge.dataset.tone).toBe("success"));
  expect(
    f.calls
      .filter((r) => r.type === "recommendation-settings-set")
      .map((r) => r.enabled),
  ).toEqual([false, true]);
  expect(f.calls.some((r) => r.type === "ai-save")).toBe(false);
});
it("never re-enables after the user cancels while service saving is in flight", async () => {
  const f = await fixture({ delaySave: true });
  f.toggle.click();
  fillKey(f);
  f.button.click();
  await vi.waitFor(() =>
    expect(f.calls.some((r) => r.type === "ai-save")).toBe(true),
  );
  f.toggle.click();
  expect(f.details.hidden).toBe(true);
  f.continueSave();
  await vi.waitFor(() => expect(f.key.disabled).toBe(false));
  expect(f.toggle.checked).toBe(false);
  expect(f.calls.some((r) => r.type === "recommendation-settings-set")).toBe(
    false,
  );
});
it("turns recommendation off and hides settings when its key is cleared", async () => {
  const f = await fixture({ stored: true, enabled: true });
  document
    .querySelector<HTMLButtonElement>(
      '[data-capability="jev"] details:last-child button',
    )!
    .click();
  await vi.waitFor(() => expect(f.details.hidden).toBe(true));
  expect(f.toggle.checked).toBe(false);
});
it.each(["pending", "failed"] as const)(
  "shows no configuration before AI settings are known: %s",
  async (settingsRead) => {
    const f = await fixture({ stored: true, settingsRead });
    expect(f.details.hidden).toBe(true);
    expect(f.toggle.disabled).toBe(true);
    expect(
      f.calls.some((r) =>
        ["ai-save", "recommendation-settings-set"].includes(r.type),
      ),
    ).toBe(false);
  },
);
