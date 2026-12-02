// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { defaults } from "../../src/providers/config";
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.resetModules();
});
it("automatically saves floating-button changes and restores the saved state after failure", async () => {
  document.body.innerHTML = readFileSync(
    "entrypoints/options/index.html",
    "utf8",
  ).match(/<body>([\s\S]*)<\/body>/)![1]!;
  let fail = true;
  const calls: string[] = [];
  vi.stubGlobal("chrome", {
    permissions: { contains: async () => true, request: async () => true },
    runtime: {
      sendMessage: async (r: { type: string }) => {
        calls.push(r.type);
        if (r.type === "settings-set" && fail) throw new Error("offline");
        const data =
          r.type === "settings-get"
            ? { enabled: false, hiddenOrigins: [] }
            : r.type === "ai-get"
              ? [defaults("jev"), defaults("text"), defaults("embedding")]
              : r.type === "recommendation-settings-get"
                ? { enabled: false, excludedOrigins: [] }
                : r.type === "learning-scope-get"
                  ? { folders: [], settings: { ignoredFolderIds: [] } }
                  : r.type === "index-status"
                    ? []
                    : { learningEligible: 0 };
        return { ok: true, data };
      },
    },
  });
  await import("../../entrypoints/options/main");
  const input = document.querySelector<HTMLInputElement>("#enabled")!;
  const save = document.querySelector<HTMLButtonElement>("#save")!;
  const badge = document.querySelector<HTMLElement>(
    "#floating-status .status-badge",
  )!;
  await vi.waitFor(() => expect(input.disabled).toBe(false));
  expect(badge.dataset.tone).toBe("neutral");
  input.click();
  expect(badge.textContent).toContain("保存中");
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  expect(badge.dataset.tone).toBe("inactive");
  expect(input.checked).toBe(false);
  fail = false;
  input.click();
  await vi.waitFor(() => expect(badge.dataset.tone).toBe("success"));
  expect(
    calls.some((t) =>
      ["ai-test", "index-start", "recommendation-start"].includes(t),
    ),
  ).toBe(false);
});

it.each(["denied", "rejected", "allowed", "revoked"])(
  "keeps floating-button status truthful when permission is %s",
  async (mode) => {
    document.body.innerHTML = readFileSync(
      "entrypoints/options/index.html",
      "utf8",
    ).match(/<body>([\s\S]*)<\/body>/)![1]!;
    const calls: any[] = [];
    let granted = false;
    const request = vi.fn(async () => {
      if (mode === "rejected") throw Error("permission error");
      granted = mode === "allowed";
      return granted;
    });
    vi.stubGlobal("chrome", {
      permissions: { contains: async () => granted, request },
      runtime: {
        sendMessage: async (r: any) => {
          calls.push(r);
          const data =
            r.type === "settings-get"
              ? {
                  enabled: mode === "revoked",
                  hiddenOrigins: ["https://hidden.example"],
                }
              : r.type === "ai-get"
                ? [defaults("jev"), defaults("text"), defaults("embedding")]
                : r.type === "recommendation-settings-get"
                  ? { enabled: false, excludedOrigins: [] }
                  : r.type === "index-status"
                    ? []
                    : r.type === "learning-scope-get"
                      ? { folders: [], settings: { ignoredFolderIds: [] } }
                      : { learningEligible: 0 };
          return { ok: true, data };
        },
      },
    });
    await import("../../entrypoints/options/main");
    const toggle = document.querySelector<HTMLInputElement>("#enabled")!;
    const badge = document.querySelector<HTMLElement>(
      "#floating-status .status-badge",
    )!;
    const sites = document.querySelector<HTMLElement>("#floating-sites")!;
    await vi.waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(false);
    expect(badge.dataset.tone).toBe(
      mode === "revoked" ? "inactive" : "neutral",
    );
    expect(sites.hidden).toBe(true);
    if (mode === "revoked") {
      expect(badge.textContent).toContain("需授权");
      expect(calls.some((r) => r.type === "settings-set")).toBe(false);
      return;
    }
    toggle.click();
    expect(request).toHaveBeenCalledWith({
      origins: ["http://*/*", "https://*/*"],
    });
    await vi.waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(mode === "allowed");
    expect(badge.dataset.tone).toBe(
      mode === "allowed" ? "success" : "inactive",
    );
    expect(sites.hidden).toBe(mode !== "allowed");
    const writes = calls.filter((r) => r.type === "settings-set");
    expect(writes).toHaveLength(mode === "allowed" ? 1 : 0);
    if (mode === "allowed")
      expect(writes[0]).toEqual({
        type: "settings-set",
        enabled: true,
        hiddenOrigins: ["https://hidden.example"],
      });
    expect(
      calls.some((r) =>
        ["ai-test", "index-start", "recommendation-start"].includes(r.type),
      ),
    ).toBe(false);
  },
);

it("wires autoCloseAfterSave with neutral off-state badge and isolates privacy/data tabs", async () => {
  document.body.innerHTML = readFileSync(
    "entrypoints/options/index.html",
    "utf8",
  ).match(/<body>([\s\S]*)<\/body>/)![1]!;
  let failSave = false;
  let storedAutoClose = true;
  const writes: any[] = [];
  vi.stubGlobal("chrome", {
    permissions: { contains: async () => true, request: async () => true },
    runtime: {
      sendMessage: async (r: any) => {
        if (r.type === "settings-set") {
          writes.push(r);
          if (failSave) throw new Error("save failed");
          storedAutoClose = r.autoCloseAfterSave ?? storedAutoClose;
          return {
            ok: true,
            data: {
              enabled: r.enabled,
              hiddenOrigins: r.hiddenOrigins,
              autoCloseAfterSave: storedAutoClose,
            },
          };
        }
        const data =
          r.type === "settings-get"
            ? { enabled: false, hiddenOrigins: [] }
            : r.type === "ai-get"
              ? [defaults("jev"), defaults("text"), defaults("embedding")]
              : r.type === "recommendation-settings-get"
                ? { enabled: false, excludedOrigins: [] }
                : r.type === "learning-scope-get"
                  ? { folders: [], settings: { ignoredFolderIds: [] } }
                  : r.type === "index-status"
                    ? []
                    : { learningEligible: 0 };
        return { ok: true, data };
      },
    },
  });
  await import("../../entrypoints/options/main");
  const autoClose = document.querySelector<HTMLInputElement>(
    "#auto-close-after-save",
  )!;
  const autoCloseBadge = document.querySelector<HTMLElement>(
    "#auto-close-status .status-badge",
  )!;
  await vi.waitFor(() => expect(autoClose.disabled).toBe(false));
  expect(autoClose.checked).toBe(true);
  expect(autoCloseBadge.dataset.tone).toBe("success");

  autoClose.click();
  await vi.waitFor(() => expect(autoClose.disabled).toBe(false));
  expect(writes[0]).toEqual({
    type: "settings-set",
    enabled: false,
    hiddenOrigins: [],
    autoCloseAfterSave: false,
  });
  expect(autoClose.checked).toBe(false);
  expect(autoCloseBadge.dataset.tone).toBe("neutral");
  expect(autoCloseBadge.textContent).toContain("未开启");

  failSave = true;
  autoClose.click();
  await vi.waitFor(() => expect(autoClose.disabled).toBe(false));
  expect(autoClose.checked).toBe(false);
  expect(autoCloseBadge.dataset.tone).toBe("inactive");

  const privacyBtn = document.querySelector<HTMLButtonElement>(
    '[data-nav-tab="privacy"]',
  )!;
  const dataBtn = document.querySelector<HTMLButtonElement>(
    '[data-nav-tab="data"]',
  )!;
  const privacySection = document.querySelector<HTMLElement>(
    '[data-section-tabs="privacy"]',
  )!;
  const dataSection = document.querySelector<HTMLElement>(
    '[data-section-tabs="data"]',
  )!;
  const advanced =
    document.querySelector<HTMLDetailsElement>("#advanced-settings")!;
  const maintenance = document.querySelector<HTMLDetailsElement>(
    "#maintenance-settings",
  )!;

  privacyBtn.click();
  expect(privacySection.classList.contains("is-tab-active")).toBe(true);
  expect(dataSection.classList.contains("is-tab-active")).toBe(false);
  expect(advanced.open).toBe(true);
  expect(maintenance.open).toBe(false);

  dataBtn.click();
  expect(dataSection.classList.contains("is-tab-active")).toBe(true);
  expect(privacySection.classList.contains("is-tab-active")).toBe(false);
  expect(maintenance.open).toBe(true);
});
