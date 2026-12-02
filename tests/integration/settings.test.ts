// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import { setLanguage } from "../../src/i18n/core";
import { mountAISettings } from "../../src/ui/settings";
import { mountRecommendationSettings } from "../../src/ui/recommendation-settings";
import {
  mountProviderProfilesSettings,
  PROFILES_CHANGED_EVENT,
} from "../../src/ui/provider-profiles-settings";
import {
  capabilities,
  codeOf,
  defaults,
  errorText,
  type PublicConfig,
  type PublicProviderProfile,
} from "../../src/providers/config";
import { CredentialDatabase, Vault } from "../../src/credentials/vault";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
afterEach(() => {
  vi.useRealTimers();
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  setLanguage("zh-CN");
  vi.unstubAllGlobals();
});
it("prefills providers, masks credentials, and never calls a model after permission denial", async () => {
  let configs: PublicConfig[] = capabilities.map(defaults);
  const calls: any[] = [];
  const permission = vi.fn(async () => false);
  vi.stubGlobal("chrome", {
    permissions: { request: permission },
    runtime: {
      sendMessage: async (r: any) => {
        calls.push(r);
        if (r.type === "ai-save") {
          configs = configs.map((c) =>
            c.capability === r.config.capability
              ? {
                  capability: c.capability,
                  provider: r.config.provider,
                  endpoint: r.config.endpoint,
                  model: r.config.model,
                  revision: c.revision + 1,
                  hasCredential: !r.config.clear,
                }
              : c,
          );
        }
        return { ok: true, data: r.type === "index-status" ? [] : configs };
      },
    },
  });
  mountAISettings(document.body);
  const card = document.querySelector<HTMLElement>('[data-capability="text"]')!;
  const select = card.querySelector("select")!,
    model = card.querySelector<HTMLInputElement>('[name="text-model"]')!,
    key = card.querySelector<HTMLInputElement>("[type=password]")!;
  expect(select.disabled).toBe(true);
  await vi.waitFor(() => expect(select.disabled).toBe(false));
  select.value = "DeepSeek";
  select.dispatchEvent(new Event("change"));
  expect(
    card.querySelector<HTMLInputElement>('[name="text-endpoint"]')!.value,
  ).toBe("https://api.deepseek.com");
  model.value = "fixture-model";
  key.value = "fixture-key";
  key.dispatchEvent(new Event("input"));
  card.querySelector<HTMLButtonElement>("button")!.click();
  await vi.waitFor(() => expect(key.value).toBe(""));
  const test = [...card.querySelectorAll("button")].find((b) =>
    b.textContent?.startsWith("测试连接"),
  )!;
  await vi.waitFor(() => expect(test.disabled).toBe(false));
  test.click();
  await vi.waitFor(() =>
    expect(permission).toHaveBeenCalledWith({
      origins: ["https://api.deepseek.com/*"],
    }),
  );
  await vi.waitFor(() => expect(card.textContent).toContain("请先授予"));
  expect(calls.some((r) => r.type === "ai-test")).toBe(false);
  const endpoint = card.querySelector<HTMLInputElement>(
    '[name="text-endpoint"]',
  )!;
  endpoint.value = "https://different.example/v1";
  endpoint.dispatchEvent(new Event("input"));
  expect(test.disabled).toBe(true);
});

it("selects a page-understanding preset, preserves saved custom models, and saves only on click", async () => {
  let configs = capabilities.map((capability) => ({
    ...defaults(capability),
    model: capability === "text" ? "my-private-model" : "",
    hasCredential: true,
  }));
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (request: any) => {
        calls.push(request);
        if (request.type === "ai-save")
          configs = configs.map((c) =>
            c.capability === request.config.capability
              ? { ...c, ...request.config, revision: c.revision + 1 }
              : c,
          );
        return {
          ok: true,
          data:
            request.type === "index-status"
              ? []
              : request.type === "recommendation-settings-get"
                ? { semanticEnabled: true }
                : configs,
        };
      },
    },
  });
  mountAISettings(document.body);
  const model = document.querySelector<HTMLInputElement>(
    '[name="text-model"]',
  )!;
  await vi.waitFor(() => expect(model.disabled).toBe(false));
  const picker = document.querySelector<HTMLSelectElement>(
    '[name="text-model-preset"]',
  )!;
  expect(picker).not.toBeNull();
  expect(model.value).toBe("my-private-model");
  expect(model.closest("label")!.hidden).toBe(false);
  expect([...picker.options].map((o) => o.value)).toEqual(
    expect.arrayContaining([
      "gpt-6-luna",
      "gpt-6.2-sol",
      "gpt-6-sol",
      "gpt-6.1-sol",
    ]),
  );
  picker.value = "gpt-6.1-sol";
  picker.dispatchEvent(new Event("change"));
  expect(model.value).toBe("gpt-6.1-sol");
  expect(model.closest("label")!.hidden).toBe(true);
  expect(calls.some((c) => c.type === "ai-save" || c.type === "ai-test")).toBe(
    false,
  );
  const card = model.closest("section")!;
  [...card.querySelectorAll("button")]
    .find((b) => b.textContent === "保存配置")!
    .click();
  await vi.waitFor(() =>
    expect(calls.find((c) => c.type === "ai-save")?.config).toMatchObject({
      model: "gpt-6.1-sol",
      provider: "OpenAI",
    }),
  );
  expect(calls.find((c) => c.type === "ai-save").config).not.toHaveProperty(
    "secret",
  );
  picker.value = "__custom__";
  picker.dispatchEvent(new Event("change"));
  expect(model.closest("label")!.hidden).toBe(false);
  expect(model.value).toBe("gpt-6.1-sol");
  model.value = "gpt-6-luna";
  model.dispatchEvent(new Event("input"));
  expect(picker.value).toBe("__custom__");
  expect(model.closest("label")!.hidden).toBe(false);
});

it("filters embedding presets by provider without replacing an existing model or invoking an API", async () => {
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (request: any) => {
        calls.push(request);
        return {
          ok: true,
          data:
            request.type === "ai-get"
              ? capabilities.map((c) => ({
                  ...defaults(c),
                  model: c === "embedding" ? "text-embedding-3-small" : "",
                  hasCredential: true,
                }))
              : request.type === "recommendation-settings-get"
                ? { semanticEnabled: true }
                : [],
        };
      },
    },
  });
  mountAISettings(document.body);
  const model = document.querySelector<HTMLInputElement>(
    '[name="embedding-model"]',
  )!;
  await vi.waitFor(() => expect(model.disabled).toBe(false));
  const picker = document.querySelector<HTMLSelectElement>(
    '[name="embedding-model-preset"]',
  )!;
  expect(picker).not.toBeNull();
  expect(picker.value).toBe("text-embedding-3-small");
  expect([...picker.options].map((o) => o.value)).toContain(
    "text-embedding-3-large",
  );
  expect([...picker.options].map((o) => o.value)).not.toContain("gpt-6.1-sol");
  const provider = document.querySelector<HTMLSelectElement>(
    '[name="embedding-provider"]',
  )!;
  const embeddingProviders = [...provider.options].map((o) => o.value);
  expect(embeddingProviders).not.toContain("DeepSeek");
  expect(embeddingProviders).not.toContain("Anthropic");
  expect(embeddingProviders).not.toContain("Moonshot");
  expect(embeddingProviders).not.toContain("TypeSafe");
  provider.value = "Alibaba DashScope";
  provider.dispatchEvent(new Event("change"));
  expect([...picker.options].map((o) => o.value)).toContain(
    "text-embedding-v4",
  );
  expect([...picker.options].map((o) => o.value)).not.toContain(
    "text-embedding-3-large",
  );
  expect(model.value).toBe("text-embedding-3-small");
  expect(model.closest("label")!.hidden).toBe(false);
  provider.value = "Custom";
  provider.dispatchEvent(new Event("change"));
  expect(
    [...picker.options].filter((o) => o.value && o.value !== "__custom__"),
  ).toHaveLength(0);
  expect(calls.some((c) => c.type === "ai-save" || c.type === "ai-test")).toBe(
    false,
  );
});

it("shows a failed connection as unavailable through index refreshes and restores it only after a successful test", async () => {
  let success = false;
  vi.stubGlobal("chrome", {
    permissions: { request: async () => true },
    runtime: {
      sendMessage: async (r: any) => ({
        ok: true,
        data:
          r.type === "ai-get"
            ? capabilities.map((c) => ({
                ...defaults(c),
                model: "synthetic-model",
                hasCredential: true,
                revision: 1,
              }))
            : r.type === "index-status"
              ? []
              : r.type === "ai-test"
                ? { success, errorCode: success ? undefined : "auth" }
                : { semanticEnabled: false },
      }),
    },
  });
  mountAISettings(document.body);
  const card = document.querySelector('[data-capability="text"]')!;
  const button = [...card.querySelectorAll("button")].find((b) =>
    b.textContent?.startsWith("测试连接"),
  )!;
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  const badge = card.querySelector<HTMLElement>(".status-badge")!;
  expect(badge.dataset.tone).toBe("configured");
  button.click();
  await vi.waitFor(() => expect(card.textContent).toContain("认证失败"));
  expect(badge.dataset.tone).toBe("inactive");
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  // A scheduled index refresh must not overwrite the failed result.
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(2100);
  expect(badge.dataset.tone).toBe("inactive");
  vi.useRealTimers();
  success = true;
  button.click();
  await vi.waitFor(() => expect(card.textContent).toContain("连接正常"));
  expect(badge.dataset.tone).toBe("success");
});

it.each(["zh-CN", "en"])(
  "restores saved connection success and failure in %s without testing on load",
  async (language) => {
    setLanguage(language);
    const checkedAt = Date.UTC(2026, 9, 21, 1, 2);
    let receipt: any = { revision: 4, checkedAt, success: true };
    const calls: any[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (request: any) => {
          calls.push(request);
          return {
            ok: true,
            data:
              request.type === "ai-get"
                ? capabilities.map((c) => ({
                    ...defaults(c),
                    model: "synthetic-model",
                    hasCredential: true,
                    revision: 4,
                    ...(c === "text" ? { lastTest: receipt } : {}),
                  }))
                : request.type === "index-status"
                  ? []
                  : { semanticEnabled: false },
          };
        },
      },
    });
    const mount = async () => {
      window.dispatchEvent(new Event("pagehide"));
      document.body.replaceChildren();
      mountAISettings(document.body);
      await vi.waitFor(() =>
        expect(
          document.querySelector<HTMLInputElement>('[name="text-model"]')!
            .disabled,
        ).toBe(false),
      );
      return document.querySelector('[data-capability="text"]')!;
    };
    let card = await mount();
    expect(card.querySelector<HTMLElement>(".status-badge")!.dataset.tone).toBe(
      "success",
    );
    expect(card.textContent).toContain(
      language === "en" ? "Connection OK" : "连接正常",
    );
    expect(card.textContent).toContain(
      language === "en" ? "Last tested:" : "上次测试：",
    );
    const model = card.querySelector<HTMLInputElement>('[name="text-model"]')!;
    model.value = "unsaved-model";
    model.dispatchEvent(new Event("input"));
    expect(
      card.querySelector<HTMLElement>('[data-connection-history="text"]')!
        .hidden,
    ).toBe(true);
    expect(card.querySelector<HTMLElement>(".status-badge")!.dataset.tone).toBe(
      "pending",
    );
    receipt = { revision: 4, checkedAt, success: false, errorCode: "auth" };
    card = await mount();
    expect(card.querySelector<HTMLElement>(".status-badge")!.dataset.tone).toBe(
      "inactive",
    );
    expect(card.textContent).toContain(
      language === "en" ? "Authentication failed" : "认证失败",
    );
    receipt = { revision: 3, checkedAt, success: true };
    card = await mount();
    expect(card.querySelector<HTMLElement>(".status-badge")!.dataset.tone).toBe(
      "configured",
    );
    expect(card.textContent).toContain(
      language === "en" ? "Configured · Not tested" : "已配置 · 未测试",
    );
    expect(card.textContent).not.toContain(
      language === "en" ? "Last tested:" : "上次测试：",
    );
    expect(
      calls.some((r) =>
        ["ai-test", "ai-save", "index-start", "recommendation-start"].includes(
          r.type,
        ),
      ),
    ).toBe(false);
  },
);

it("stops polling index-status when all jobs are idle and polls while a job is running", async () => {
  vi.useFakeTimers();
  let statusCalls = 0;
  let running = true;
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (request: any) => {
        if (request.type === "index-status") {
          statusCalls++;
          return {
            ok: true,
            data: [
              {
                id: "local",
                generation: "g",
                sourceRevision: 1,
                format: "f",
                configRevision: 0,
                stage: "profiles",
                status: running ? "running" : "ready",
                cursor: 1,
                total: 2,
                attemptId: "",
                leaseUntil: 0,
                dimension: 0,
                stale: false,
              },
            ],
          };
        }
        return {
          ok: true,
          data:
            request.type === "ai-get"
              ? capabilities.map(defaults)
              : { semanticEnabled: false },
        };
      },
    },
  });
  mountAISettings(document.body);
  await vi.advanceTimersByTimeAsync(10);
  expect(statusCalls).toBe(1);
  await vi.advanceTimersByTimeAsync(2100);
  expect(statusCalls).toBe(2);
  running = false;
  await vi.advanceTimersByTimeAsync(2100);
  expect(statusCalls).toBe(3);
  await vi.advanceTimersByTimeAsync(6000);
  expect(statusCalls).toBe(3);
});

it("allows switching AI recommendation across mainstream vendors, fetching live models, and saving local Ollama without a key", async () => {
  const calls: any[] = [];
  let configs = capabilities.map(defaults);
  vi.stubGlobal("chrome", {
    permissions: { request: vi.fn(async () => true) },
    runtime: {
      sendMessage: async (request: any) => {
        calls.push(request);
        if (request.type === "ai-models-list")
          return { ok: true, data: ["deepseek-flash", "deepseek-v4-pro"] };
        if (request.type === "ai-save") {
          configs = configs.map((c) =>
            c.capability === request.config.capability
              ? {
                  ...c,
                  ...request.config,
                  revision: c.revision + 1,
                  hasCredential: !request.config.clear,
                }
              : c,
          );
          return { ok: true, data: configs };
        }
        return {
          ok: true,
          data:
            request.type === "ai-get"
              ? configs
              : request.type === "ai-profiles-get"
                ? []
                : request.type === "index-status"
                  ? []
                  : { semanticEnabled: false },
        };
      },
    },
  });
  mountAISettings(document.body);
  const card = document.querySelector<HTMLElement>('[data-capability="jev"]')!;
  const provider = card.querySelector<HTMLSelectElement>(
    '[name="jev-provider"]',
  )!;
  await vi.waitFor(() => expect(provider.disabled).toBe(false));
  expect([...provider.options].map((o) => o.value)).toEqual(
    expect.arrayContaining([
      "OpenAI",
      "Anthropic",
      "Google Gemini",
      "DeepSeek",
      "Alibaba DashScope",
      "Ollama",
      "TypeSafe",
      "Custom",
    ]),
  );
  provider.value = "DeepSeek";
  provider.dispatchEvent(new Event("change"));
  const fetchBtn = card.querySelector<HTMLButtonElement>(".fetch-models")!;
  fetchBtn.click();
  await vi.waitFor(() =>
    expect(calls.some((c) => c.type === "ai-models-list")).toBe(true),
  );
  const picker = card.querySelector<HTMLSelectElement>(
    '[name="jev-model-preset"]',
  )!;
  await vi.waitFor(() =>
    expect([...picker.options].map((o) => o.value)).toContain(
      "deepseek-v4-pro",
    ),
  );
  // Switch to local Ollama and save with blank API key.
  provider.value = "Ollama";
  provider.dispatchEvent(new Event("change"));
  picker.value = "qwen2.5:7b";
  picker.dispatchEvent(new Event("change"));
  card.querySelector<HTMLButtonElement>(".primary")!.click();
  await vi.waitFor(() =>
    expect(calls.find((c) => c.type === "ai-save")?.config).toMatchObject({
      capability: "jev",
      provider: "Ollama",
      endpoint: "http://localhost:11434/v1",
      model: "qwen2.5:7b",
      noAuth: true,
    }),
  );
});

it("dispatches PROFILES_CHANGED_EVENT when saving a shared provider account from a model card", async () => {
  const configs: PublicConfig[] = capabilities.map(defaults);
  const profiles: any[] = [];
  const onProfilesChanged = vi.fn();
  window.addEventListener(PROFILES_CHANGED_EVENT, onProfilesChanged);
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (r: any) => {
        if (r.type === "ai-profiles-list") return { ok: true, data: profiles };
        if (r.type === "ai-profile-save") {
          const saved = {
            id: "prof-openai",
            name: r.profile.name,
            provider: r.profile.provider,
            protocol: r.profile.protocol,
            endpoint: r.profile.endpoint,
            noAuth: !!r.profile.noAuth,
            hasCredential: !!r.profile.secret,
            updatedAt: 1,
          };
          profiles.push(saved);
          return { ok: true, data: [...profiles] };
        }
        if (r.type === "ai-save") {
          return {
            ok: true,
            data: configs.map((c) =>
              c.capability === r.config.capability
                ? {
                    ...c,
                    provider: r.config.provider,
                    endpoint: r.config.endpoint,
                    model: r.config.model,
                    profileId: r.config.profileId,
                    hasCredential: true,
                    revision: c.revision + 1,
                  }
                : c,
            ),
          };
        }
        return { ok: true, data: r.type === "index-status" ? [] : configs };
      },
    },
  });
  try {
    mountAISettings(document.body);
    const card = document.querySelector<HTMLElement>(
      '[data-capability="text"]',
    )!;
    const model = card.querySelector<HTMLInputElement>('[name="text-model"]')!;
    const key = card.querySelector<HTMLInputElement>('[name="text-key"]')!;
    const share = card.querySelector<HTMLInputElement>(
      '[name="text-share-key"]',
    )!;
    await vi.waitFor(() => expect(key.disabled).toBe(false));
    model.value = "gpt-6-luna";
    model.dispatchEvent(new Event("input"));
    key.value = "sk-shared-demo";
    key.dispatchEvent(new Event("input"));
    share.checked = true;
    share.dispatchEvent(new Event("change"));
    card.querySelector<HTMLButtonElement>(".primary")!.click();
    await vi.waitFor(() => expect(onProfilesChanged).toHaveBeenCalledTimes(1));
  } finally {
    window.removeEventListener(PROFILES_CHANGED_EVENT, onProfilesChanged);
  }
});

it("edits shared profiles inline (omitting blank secret) and confirms 2-step delete with affected capabilities while refreshing settings cards", async () => {
  let profiles: PublicProviderProfile[] = [
    {
      id: "prof-1",
      name: "OpenAI 主号",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      noAuth: false,
      hasCredential: true,
      updatedAt: 100,
    },
    {
      id: "prof-local",
      name: "本机 Ollama",
      provider: "Ollama",
      protocol: "openai",
      endpoint: "http://localhost:11434/v1",
      noAuth: true,
      hasCredential: true,
      updatedAt: 90,
    },
  ];
  let configs: PublicConfig[] = capabilities.map((c) =>
    c === "text"
      ? {
          ...defaults("text"),
          provider: "OpenAI",
          endpoint: "https://api.openai.com/v1",
          model: "gpt-6-luna",
          profileId: "prof-1",
          hasCredential: true,
          revision: 3,
        }
      : defaults(c),
  );
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (r: any) => {
        calls.push(r);
        if (r.type === "ai-profiles-get")
          return { ok: true, data: [...profiles] };
        if (r.type === "ai-get") return { ok: true, data: [...configs] };
        if (r.type === "ai-profile-save") {
          profiles = profiles.map((p) =>
            p.id === r.profile.id
              ? {
                  ...p,
                  name: r.profile.name,
                  protocol: r.profile.protocol ?? p.protocol,
                  endpoint: r.profile.endpoint,
                  noAuth: !!r.profile.noAuth,
                  updatedAt: p.updatedAt + 1,
                }
              : p,
          );
          return { ok: true, data: [...profiles] };
        }
        if (r.type === "ai-profile-delete") {
          profiles = profiles.filter((p) => p.id !== r.id);
          configs = configs.map((c) =>
            c.profileId === r.id
              ? {
                  ...c,
                  profileId: undefined,
                  hasCredential: false,
                  revision: c.revision + 1,
                }
              : c,
          );
          return { ok: true, data: [...profiles] };
        }
        if (r.type === "index-status") return { ok: true, data: [] };
        return { ok: true, data: { semanticEnabled: false } };
      },
    },
  });

  const aiRoot = document.createElement("div");
  const profilesRoot = document.createElement("div");
  document.body.append(aiRoot, profilesRoot);
  mountAISettings(aiRoot);
  mountProviderProfilesSettings(profilesRoot);

  await vi.waitFor(() =>
    expect(profilesRoot.querySelectorAll(".profile-row")).toHaveLength(2),
  );
  await vi.waitFor(() =>
    expect(
      aiRoot.querySelector<HTMLSelectElement>('[name="text-profile"]')!.value,
    ).toBe("prof-1"),
  );

  // 1. Inline edit first profile: validate non-empty name, then rename without secret.
  profilesRoot
    .querySelectorAll(".profile-row")[0]!
    .querySelector<HTMLButtonElement>(
      ".profile-row-actions button:first-child",
    )!
    .click();
  const editForm = profilesRoot.querySelector(".profile-edit-form")!;
  expect(editForm).not.toBeNull();
  const nameInput = editForm.querySelector<HTMLInputElement>("input")!;
  nameInput.value = "   ";
  editForm.querySelector<HTMLButtonElement>("button.primary")!.click();
  expect(profilesRoot.textContent).toContain("请先填写账号名称");
  expect(calls.some((c) => c.type === "ai-profile-save")).toBe(false);

  nameInput.value = "OpenAI 团队账号";
  editForm.querySelector<HTMLButtonElement>("button.primary")!.click();
  await vi.waitFor(() =>
    expect(calls.some((c) => c.type === "ai-profile-save")).toBe(true),
  );
  const saveCall = calls.find((c) => c.type === "ai-profile-save")!;
  expect(saveCall.profile).toEqual({
    id: "prof-1",
    name: "OpenAI 团队账号",
    provider: "OpenAI",
    protocol: "openai",
    endpoint: "https://api.openai.com/v1",
  });
  expect(saveCall.profile).not.toHaveProperty("secret");
  expect(saveCall.profile).not.toHaveProperty("noAuth");

  // Loopback keyless profile preserves noAuth: true on edit without secret.
  profilesRoot
    .querySelectorAll(".profile-row")[1]!
    .querySelector<HTMLButtonElement>(
      ".profile-row-actions button:first-child",
    )!
    .click();
  const localForm = profilesRoot.querySelector(".profile-edit-form")!;
  localForm.querySelector<HTMLInputElement>("input")!.value = "本机 Ollama 2";
  localForm.querySelector<HTMLButtonElement>("button.primary")!.click();
  await vi.waitFor(() =>
    expect(calls.filter((c) => c.type === "ai-profile-save")).toHaveLength(2),
  );
  expect(
    calls.filter((c) => c.type === "ai-profile-save")[1]!.profile,
  ).toMatchObject({
    id: "prof-local",
    name: "本机 Ollama 2",
    noAuth: true,
  });

  // 2. Two-step delete confirmation shows affected capabilities and refreshes ai-get on confirm.
  profilesRoot
    .querySelectorAll(".profile-row")[0]!
    .querySelector<HTMLButtonElement>(".profile-row-actions button:last-child")!
    .click();
  expect(calls.some((c) => c.type === "ai-profile-delete")).toBe(false);
  await vi.waitFor(() =>
    expect(
      profilesRoot.querySelector(".profile-delete-affected")?.textContent,
    ).toContain("网页分析"),
  );
  profilesRoot.querySelector<HTMLButtonElement>("button.danger-btn")!.click();
  await vi.waitFor(() =>
    expect(calls.some((c) => c.type === "ai-profile-delete")).toBe(true),
  );
  await vi.waitFor(() =>
    expect(
      aiRoot
        .querySelector('[data-capability="text"] .status-badge')!
        .getAttribute("data-tone"),
    ).toBe("inactive"),
  );
  expect(
    aiRoot.querySelector<HTMLSelectElement>('[name="text-profile"]')!.value,
  ).toBe("");
});

async function withRealVault(
  run: (ctx: { vault: Vault; calls: any[] }) => Promise<void>,
) {
  const db = new CredentialDatabase(`settings-vault-${crypto.randomUUID()}`);
  const vault = new Vault(db, createWriteCoordinator());
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    permissions: { request: async () => true },
    runtime: {
      sendMessage: async (r: any) => {
        calls.push(r);
        try {
          switch (r.type) {
            case "ai-get":
              return { ok: true, data: await vault.list() };
            case "ai-profiles-get":
              return { ok: true, data: await vault.listProfiles() };
            case "ai-profile-save":
              await vault.saveProfile(r.profile);
              return { ok: true, data: await vault.listProfiles() };
            case "ai-profile-delete":
              await vault.deleteProfile(r.id);
              return { ok: true, data: await vault.listProfiles() };
            case "ai-save":
              await vault.save(r.config);
              return { ok: true, data: await vault.list() };
            case "index-status":
              return { ok: true, data: [] };
            default:
              return { ok: true, data: { semanticEnabled: false } };
          }
        } catch (error) {
          return { ok: false, error: errorText[codeOf(error)] };
        }
      },
    },
  });
  try {
    await run({ vault, calls });
  } finally {
    db.close();
    await db.delete();
  }
}

it("syncs revision on a dirty capability card after its shared profile is deleted so saving with a new key succeeds", async () => {
  await withRealVault(async ({ vault }) => {
    const p1 = await vault.saveProfile({
      name: "Shared OpenAI",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      secret: "sk-shared-1",
    });
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-6-luna",
      profileId: p1.id,
      expectedRevision: 0,
    });

    const aiRoot = document.createElement("div");
    const profilesRoot = document.createElement("div");
    document.body.append(aiRoot, profilesRoot);
    mountAISettings(aiRoot);
    mountProviderProfilesSettings(profilesRoot);

    const textCard = aiRoot.querySelector<HTMLElement>(
      '[data-capability="text"]',
    )!;
    const textModel = textCard.querySelector<HTMLInputElement>(
      '[name="text-model"]',
    )!;
    const textProfile = textCard.querySelector<HTMLSelectElement>(
      '[name="text-profile"]',
    )!;
    const textKey =
      textCard.querySelector<HTMLInputElement>('[name="text-key"]')!;
    const textSave =
      textCard.querySelector<HTMLButtonElement>("button.primary")!;

    await vi.waitFor(() => expect(textProfile.value).toBe(p1.id));
    await vi.waitFor(() =>
      expect(profilesRoot.querySelectorAll(".profile-row")).toHaveLength(1),
    );

    // Dirty the bound capability card before deleting the shared profile.
    textModel.value = "gpt-6.2-sol";
    textModel.dispatchEvent(new Event("input"));
    expect(
      textCard.querySelector<HTMLElement>(".status-badge")!.dataset.tone,
    ).toBe("pending");

    // Delete p1 via 2-step confirmation.
    profilesRoot
      .querySelector<HTMLButtonElement>(
        ".profile-row-actions button:last-child",
      )!
      .click();
    await vi.waitFor(() =>
      expect(profilesRoot.querySelector("button.danger-btn")).not.toBeNull(),
    );
    profilesRoot.querySelector<HTMLButtonElement>("button.danger-btn")!.click();

    // Profile selector clears and card remains dirty with updated backend revision.
    await vi.waitFor(() => expect(textProfile.value).toBe(""));
    expect(textModel.value).toBe("gpt-6.2-sol");
    expect(textKey.closest("label")!.hidden).toBe(false);

    // Enter replacement API key and save — must not hit revision conflict.
    textKey.value = "sk-replacement-key";
    textKey.dispatchEvent(new Event("input"));
    textSave.click();

    await vi.waitFor(() =>
      expect(textCard.querySelector("#text-feedback")!.textContent).toContain(
        "已保存",
      ),
    );
    const savedText = (await vault.list()).find(
      (c) => c.capability === "text",
    )!;
    expect(savedText.revision).toBe(3);
    expect(savedText.model).toBe("gpt-6.2-sol");
    expect(savedText.profileId).toBeUndefined();
    expect(savedText.hasCredential).toBe(true);
    const stored = await vault.config("text");
    expect(await vault.secret(stored!)).toBe("sk-replacement-key");
  });
});

it("syncs bound capability card Base URL when editing a shared profile so clicking Save succeeds without dropdown re-selection", async () => {
  await withRealVault(async ({ vault }) => {
    const p2 = await vault.saveProfile({
      name: "Proxy OpenAI",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      secret: "sk-old-proxy",
    });
    await vault.save({
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-6-luna",
      profileId: p2.id,
      expectedRevision: 0,
    });

    const aiRoot = document.createElement("div");
    const profilesRoot = document.createElement("div");
    document.body.append(aiRoot, profilesRoot);
    mountAISettings(aiRoot);
    mountProviderProfilesSettings(profilesRoot);

    const jevCard = aiRoot.querySelector<HTMLElement>(
      '[data-capability="jev"]',
    )!;
    const jevProfile = jevCard.querySelector<HTMLSelectElement>(
      '[name="jev-profile"]',
    )!;
    const jevEndpoint = jevCard.querySelector<HTMLInputElement>(
      '[name="jev-endpoint"]',
    )!;
    const jevSave = jevCard.querySelector<HTMLButtonElement>("button.primary")!;

    await vi.waitFor(() => expect(jevProfile.value).toBe(p2.id));
    expect(jevEndpoint.value).toBe("https://api.openai.com/v1");
    await vi.waitFor(() =>
      expect(profilesRoot.querySelectorAll(".profile-row")).toHaveLength(1),
    );

    // Edit p2's Base URL + secret in the profiles pool.
    profilesRoot
      .querySelector<HTMLButtonElement>(
        ".profile-row-actions button:first-child",
      )!
      .click();
    const editForm = profilesRoot.querySelector(".profile-edit-form")!;
    const inputs = editForm.querySelectorAll<HTMLInputElement>("input");
    inputs[1]!.value = "https://proxy.example.com/v1";
    inputs[1]!.dispatchEvent(new Event("input"));
    inputs[2]!.value = "sk-new-proxy";
    inputs[2]!.dispatchEvent(new Event("input"));
    editForm.querySelector<HTMLButtonElement>("button.primary")!.click();

    // Bound jev card automatically syncs Base URL and enables Save.
    await vi.waitFor(() =>
      expect(jevEndpoint.value).toBe("https://proxy.example.com/v1"),
    );
    expect(jevProfile.value).toBe(p2.id);
    expect(jevSave.disabled).toBe(false);
    expect(
      jevCard.querySelector<HTMLElement>(".status-badge")!.dataset.tone,
    ).toBe("pending");

    // Click Save directly on jev card without re-selecting dropdown.
    jevSave.click();
    await vi.waitFor(() =>
      expect(jevCard.querySelector("#jev-feedback")!.textContent).toContain(
        "已保存",
      ),
    );
    const savedJev = (await vault.list()).find((c) => c.capability === "jev")!;
    expect(savedJev.endpoint).toBe("https://proxy.example.com/v1");
    expect(savedJev.profileId).toBe(p2.id);
    expect(savedJev.hasCredential).toBe(true);
    expect(savedJev.revision).toBe(2);
    const stored = await vault.config("jev");
    expect(await vault.secret(stored!)).toBe("sk-new-proxy");
  });
});

it("preserves concurrent inline edit input on Profile B after saving Profile A and defers external profile re-renders until edit closes", async () => {
  let profiles: PublicProviderProfile[] = [
    {
      id: "prof-a",
      name: "Profile A",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      noAuth: false,
      hasCredential: true,
      updatedAt: 200,
    },
    {
      id: "prof-b",
      name: "Profile B",
      provider: "DeepSeek",
      protocol: "openai",
      endpoint: "https://api.deepseek.com",
      noAuth: false,
      hasCredential: true,
      updatedAt: 100,
    },
  ];
  let profileGetCalls = 0;
  let resolveExternalGet:
    ((value: { ok: true; data: PublicProviderProfile[] }) => void) | null =
    null;

  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (r: any) => {
        if (r.type === "ai-profiles-get") {
          profileGetCalls++;
          if (profileGetCalls === 1) return { ok: true, data: [...profiles] };
          return new Promise((resolve) => {
            resolveExternalGet = resolve;
          });
        }
        if (r.type === "ai-get")
          return { ok: true, data: capabilities.map(defaults) };
        if (r.type === "ai-profile-save") {
          profiles = profiles.map((p) =>
            p.id === r.profile.id ? { ...p, name: r.profile.name } : p,
          );
          return { ok: true, data: [...profiles] };
        }
        return { ok: true, data: [] };
      },
    },
  });

  const profilesRoot = document.createElement("div");
  document.body.append(profilesRoot);
  mountProviderProfilesSettings(profilesRoot);

  await vi.waitFor(() =>
    expect(profilesRoot.querySelectorAll(".profile-row")).toHaveLength(2),
  );
  expect(profileGetCalls).toBe(1);

  // Edit Profile A and save.
  profilesRoot
    .querySelectorAll(".profile-row")[0]!
    .querySelector<HTMLButtonElement>(
      ".profile-row-actions button:first-child",
    )!
    .click();
  const editA = profilesRoot.querySelector(".profile-edit-form")!;
  editA.querySelector<HTMLInputElement>("input")!.value = "Profile A Updated";
  editA.querySelector<HTMLButtonElement>("button.primary")!.click();

  await vi.waitFor(() =>
    expect(profilesRoot.textContent).toContain("Profile A Updated"),
  );
  // Self-triggered PROFILES_CHANGED_EVENT must not issue another ai-profiles-get.
  expect(profileGetCalls).toBe(1);

  // Immediately open Profile B edit and type into its name input.
  profilesRoot
    .querySelectorAll(".profile-row")[1]!
    .querySelector<HTMLButtonElement>(
      ".profile-row-actions button:first-child",
    )!
    .click();
  const inputB = profilesRoot.querySelector<HTMLInputElement>(
    ".profile-edit-form input",
  )!;
  inputB.value = "User Typed B";
  inputB.dispatchEvent(new Event("input"));

  // Simulate external PROFILES_CHANGED_EVENT (e.g. from settings card) adding Profile C.
  const profileC: PublicProviderProfile = {
    id: "prof-c",
    name: "Profile C",
    provider: "OpenAI",
    protocol: "openai",
    endpoint: "https://api.openai.com/v1",
    noAuth: false,
    hasCredential: true,
    updatedAt: 300,
  };
  window.dispatchEvent(
    new CustomEvent(PROFILES_CHANGED_EVENT, { detail: { source: "settings" } }),
  );
  await vi.waitFor(() => expect(resolveExternalGet).not.toBeNull());
  resolveExternalGet!({ ok: true, data: [profileC, ...profiles] });
  await new Promise((resolve) => setTimeout(resolve, 0));

  // Open edit form DOM and typed text must remain intact while editingId !== null.
  expect(
    profilesRoot.querySelector<HTMLInputElement>(".profile-edit-form input"),
  ).toBe(inputB);
  expect(inputB.value).toBe("User Typed B");

  // Closing the edit form renders the deferred external update.
  profilesRoot
    .querySelector<HTMLButtonElement>(".profile-edit-form button.quiet")!
    .click();
  expect(profilesRoot.querySelectorAll(".profile-row")).toHaveLength(3);
  expect(profilesRoot.textContent).toContain("Profile C");
});

it("syncs bound capability card Base URL across repeated profile Base URL edits before saving the card", async () => {
  await withRealVault(async ({ vault }) => {
    const p2 = await vault.saveProfile({
      name: "Proxy OpenAI",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      secret: "sk-old-proxy",
    });
    await vault.save({
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-6-luna",
      profileId: p2.id,
      expectedRevision: 0,
    });

    const aiRoot = document.createElement("div");
    const profilesRoot = document.createElement("div");
    document.body.append(aiRoot, profilesRoot);
    mountAISettings(aiRoot);
    mountProviderProfilesSettings(profilesRoot);

    const jevCard = aiRoot.querySelector<HTMLElement>(
      '[data-capability="jev"]',
    )!;
    const jevProfile = jevCard.querySelector<HTMLSelectElement>(
      '[name="jev-profile"]',
    )!;
    const jevEndpoint = jevCard.querySelector<HTMLInputElement>(
      '[name="jev-endpoint"]',
    )!;
    const jevSave = jevCard.querySelector<HTMLButtonElement>("button.primary")!;

    await vi.waitFor(() => expect(jevProfile.value).toBe(p2.id));
    await vi.waitFor(() =>
      expect(profilesRoot.querySelectorAll(".profile-row")).toHaveLength(1),
    );

    const editProfileUrl = async (nextUrl: string, nextSecret: string) => {
      profilesRoot
        .querySelector<HTMLButtonElement>(
          ".profile-row-actions button:first-child",
        )!
        .click();
      const editForm = profilesRoot.querySelector(".profile-edit-form")!;
      const inputs = editForm.querySelectorAll<HTMLInputElement>("input");
      inputs[1]!.value = nextUrl;
      inputs[1]!.dispatchEvent(new Event("input"));
      inputs[2]!.value = nextSecret;
      inputs[2]!.dispatchEvent(new Event("input"));
      editForm.querySelector<HTMLButtonElement>("button.primary")!.click();
      await vi.waitFor(() => expect(jevEndpoint.value).toBe(nextUrl));
    };

    // Edit p2 Base URL twice before clicking Save on jev card.
    await editProfileUrl("https://proxy1.example.com/v1", "sk-proxy-1");
    expect(jevSave.disabled).toBe(false);
    await editProfileUrl("https://proxy2.example.com/v1", "sk-proxy-2");

    expect(jevEndpoint.value).toBe("https://proxy2.example.com/v1");
    expect(jevProfile.value).toBe(p2.id);
    expect(jevSave.disabled).toBe(false);
    expect(
      jevCard.querySelector<HTMLElement>(".status-badge")!.dataset.tone,
    ).toBe("pending");

    jevSave.click();
    await vi.waitFor(() =>
      expect(jevCard.querySelector("#jev-feedback")!.textContent).toContain(
        "已保存",
      ),
    );
    const savedJev = (await vault.list()).find((c) => c.capability === "jev")!;
    expect(savedJev.endpoint).toBe("https://proxy2.example.com/v1");
    expect(savedJev.profileId).toBe(p2.id);
    expect(savedJev.hasCredential).toBe(true);
    expect(savedJev.revision).toBe(2);
    const stored = await vault.config("jev");
    expect(await vault.secret(stored!)).toBe("sk-proxy-2");
  });
});

it("binds jev to a loopback noAuth Ollama profile, enables AI Recommendation, and syncs Base URL edits cleanly", async () => {
  const db = new CredentialDatabase(`ollama-rec-${crypto.randomUUID()}`);
  const vault = new Vault(db, createWriteCoordinator());
  let recSettings = {
    enabled: false,
    strategy: "fast" as const,
    excludedOrigins: [] as string[],
    revision: 1,
  };
  vi.stubGlobal("chrome", {
    permissions: {
      request: async () => true,
      contains: async () => true,
    },
    runtime: {
      sendMessage: async (r: any) => {
        try {
          switch (r.type) {
            case "ai-get":
              return { ok: true, data: await vault.list() };
            case "ai-profiles-get":
              return { ok: true, data: await vault.listProfiles() };
            case "ai-profile-save":
              await vault.saveProfile(r.profile);
              return { ok: true, data: await vault.listProfiles() };
            case "ai-profile-delete":
              await vault.deleteProfile(r.id);
              return { ok: true, data: await vault.listProfiles() };
            case "ai-save":
              await vault.save(r.config);
              return { ok: true, data: await vault.list() };
            case "recommendation-settings-get":
              return { ok: true, data: { ...recSettings } };
            case "recommendation-settings-set":
              recSettings = {
                ...recSettings,
                enabled: r.enabled,
                excludedOrigins:
                  r.excludedOrigins ?? recSettings.excludedOrigins,
                revision: recSettings.revision + 1,
              };
              return { ok: true, data: { ...recSettings } };
            case "preference-summary":
              return { ok: true, data: { learningEligible: 0 } };
            case "index-status":
              return { ok: true, data: [] };
            default:
              return { ok: true, data: { semanticEnabled: false } };
          }
        } catch (error) {
          return { ok: false, error: errorText[codeOf(error)] };
        }
      },
    },
  });

  try {
    const pOllama = await vault.saveProfile({
      name: "Local Ollama",
      provider: "Ollama",
      protocol: "openai",
      endpoint: "http://localhost:11434/v1",
      noAuth: true,
    });

    const recRoot = document.createElement("div");
    const aiRoot = document.createElement("div");
    const profilesRoot = document.createElement("div");
    document.body.append(recRoot, aiRoot, profilesRoot);

    const rec = mountRecommendationSettings(recRoot);
    mountAISettings(aiRoot, undefined, rec);
    mountProviderProfilesSettings(profilesRoot);

    const jevCard = aiRoot.querySelector<HTMLElement>(
      '[data-capability="jev"]',
    )!;
    const jevProfile = jevCard.querySelector<HTMLSelectElement>(
      '[name="jev-profile"]',
    )!;
    const jevEndpoint = jevCard.querySelector<HTMLInputElement>(
      '[name="jev-endpoint"]',
    )!;
    const jevPicker = jevCard.querySelector<HTMLSelectElement>(
      '[name="jev-model-preset"]',
    )!;
    const jevSave = jevCard.querySelector<HTMLButtonElement>("button.primary")!;
    const recToggle = recRoot.querySelector<HTMLInputElement>(
      "#recommendation-enabled",
    )!;

    await vi.waitFor(() => expect(recToggle.disabled).toBe(false));
    await vi.waitFor(() =>
      expect([...jevProfile.options].map((o) => o.value)).toContain(pOllama.id),
    );
    await vi.waitFor(() =>
      expect(profilesRoot.querySelectorAll(".profile-row")).toHaveLength(1),
    );

    // Bind jev to loopback noAuth Ollama profile and save.
    jevProfile.value = pOllama.id;
    jevProfile.dispatchEvent(new Event("change"));
    jevPicker.value = "qwen2.5:7b";
    jevPicker.dispatchEvent(new Event("change"));
    jevSave.click();

    await vi.waitFor(() =>
      expect(jevCard.querySelector("#jev-feedback")!.textContent).toContain(
        "已保存",
      ),
    );
    const savedJev = (await vault.list()).find((c) => c.capability === "jev")!;
    expect(savedJev.hasCredential).toBe(true);
    expect(savedJev.profileId).toBe(pOllama.id);
    expect(jevSave.disabled).toBe(true);

    // Enable AI Recommendation — must succeed without "请完成服务配置后再开启。".
    recToggle.checked = true;
    recToggle.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(recSettings.enabled).toBe(true));
    const recBadge = recRoot.querySelector<HTMLElement>(".status-badge")!;
    expect(recBadge.dataset.tone).toBe("success");
    expect(recBadge.textContent).toContain("已开启");
    expect(recRoot.textContent).not.toContain("请完成服务配置后再开启");

    // Edit Ollama profile Base URL from localhost to 127.0.0.1 -> jev auto-syncs and saves cleanly.
    profilesRoot
      .querySelector<HTMLButtonElement>(
        ".profile-row-actions button:first-child",
      )!
      .click();
    const editForm = profilesRoot.querySelector(".profile-edit-form")!;
    const inputs = editForm.querySelectorAll<HTMLInputElement>("input");
    inputs[1]!.value = "http://127.0.0.1:11434/v1";
    inputs[1]!.dispatchEvent(new Event("input"));
    editForm.querySelector<HTMLButtonElement>("button.primary")!.click();

    await vi.waitFor(() =>
      expect(jevEndpoint.value).toBe("http://127.0.0.1:11434/v1"),
    );
    expect(jevSave.disabled).toBe(false);
    jevSave.click();
    await vi.waitFor(() =>
      expect(jevCard.querySelector("#jev-feedback")!.textContent).toContain(
        "已保存",
      ),
    );
    const updatedJev = (await vault.list()).find(
      (c) => c.capability === "jev",
    )!;
    expect(updatedJev.endpoint).toBe("http://127.0.0.1:11434/v1");
    expect(updatedJev.hasCredential).toBe(true);
    expect(await vault.secret((await vault.config("jev"))!)).toBe("");
  } finally {
    db.close();
    await db.delete();
  }
});

it("discards stale out-of-order PROFILES_CHANGED_EVENT responses in settings", async () => {
  const p1: PublicProviderProfile = {
    id: "p1",
    name: "Profile 1",
    provider: "OpenAI",
    protocol: "openai",
    endpoint: "https://api.openai.com/v1",
    noAuth: false,
    hasCredential: true,
    updatedAt: 100,
  };
  const p2: PublicProviderProfile = {
    id: "p2",
    name: "Profile 2",
    provider: "OpenAI",
    protocol: "openai",
    endpoint: "https://proxy.example.com/v1",
    noAuth: false,
    hasCredential: true,
    updatedAt: 200,
  };

  let profilesGetCall = 0;
  let aiGetCall = 0;
  const deferredProfiles: Array<
    (v: { ok: true; data: PublicProviderProfile[] }) => void
  > = [];
  const deferredConfigs: Array<
    (v: { ok: true; data: PublicConfig[] }) => void
  > = [];

  const configWith = (profileId: string, endpointUrl: string): PublicConfig[] =>
    capabilities.map((c) =>
      c === "jev"
        ? {
            ...defaults("jev"),
            endpoint: endpointUrl,
            model: "gpt-6-luna",
            profileId,
            hasCredential: true,
            revision: 2,
          }
        : defaults(c),
    );

  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (r: any) => {
        if (r.type === "ai-profiles-get") {
          profilesGetCall++;
          if (profilesGetCall === 1) return { ok: true, data: [p1] };
          return new Promise((resolve) => {
            deferredProfiles.push(resolve);
          });
        }
        if (r.type === "ai-get") {
          aiGetCall++;
          if (aiGetCall === 1)
            return {
              ok: true,
              data: configWith(p1.id, "https://api.openai.com/v1"),
            };
          return new Promise((resolve) => {
            deferredConfigs.push(resolve);
          });
        }
        if (r.type === "index-status") return { ok: true, data: [] };
        return { ok: true, data: { semanticEnabled: false } };
      },
    },
  });

  const aiRoot = document.createElement("div");
  document.body.append(aiRoot);
  mountAISettings(aiRoot);

  const jevProfile = aiRoot.querySelector<HTMLSelectElement>(
    '[name="jev-profile"]',
  )!;
  await vi.waitFor(() => expect(jevProfile.value).toBe("p1"));

  // Dispatch two overlapping PROFILES_CHANGED_EVENT updates.
  window.dispatchEvent(
    new CustomEvent(PROFILES_CHANGED_EVENT, { detail: { source: "profiles" } }),
  );
  window.dispatchEvent(
    new CustomEvent(PROFILES_CHANGED_EVENT, { detail: { source: "profiles" } }),
  );
  await vi.waitFor(() => {
    expect(deferredProfiles).toHaveLength(2);
    expect(deferredConfigs).toHaveLength(2);
  });

  // Resolve the second (newer) response first.
  deferredProfiles[1]!({ ok: true, data: [p1, p2] });
  deferredConfigs[1]!({
    ok: true,
    data: configWith(p2.id, "https://proxy.example.com/v1"),
  });
  await vi.waitFor(() =>
    expect([...jevProfile.options].map((o) => o.value)).toEqual([
      "",
      "p1",
      "p2",
    ]),
  );
  expect(jevProfile.value).toBe("p2");

  // Resolve the first (stale) response afterwards — must be discarded.
  deferredProfiles[0]!({ ok: true, data: [p1] });
  deferredConfigs[0]!({
    ok: true,
    data: configWith(p1.id, "https://api.openai.com/v1"),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect([...jevProfile.options].map((o) => o.value)).toEqual(["", "p1", "p2"]);
  expect(jevProfile.value).toBe("p2");
});

it("does not overwrite newer PROFILES_CHANGED_EVENT state when initial load() resolves slowly", async () => {
  const p1: PublicProviderProfile = {
    id: "p1",
    name: "Profile 1",
    provider: "OpenAI",
    protocol: "openai",
    endpoint: "https://api.openai.com/v1",
    noAuth: false,
    hasCredential: true,
    updatedAt: 100,
  };
  const p2: PublicProviderProfile = {
    id: "p2",
    name: "Profile 2",
    provider: "OpenAI",
    protocol: "openai",
    endpoint: "https://proxy.example.com/v1",
    noAuth: false,
    hasCredential: true,
    updatedAt: 200,
  };

  let profilesGetCall = 0;
  let aiGetCall = 0;
  const deferredLoadProfiles: Array<
    (v: { ok: true; data: PublicProviderProfile[] }) => void
  > = [];
  const deferredLoadConfigs: Array<
    (v: { ok: true; data: PublicConfig[] }) => void
  > = [];

  const configWith = (profileId: string, endpointUrl: string): PublicConfig[] =>
    capabilities.map((c) =>
      c === "jev"
        ? {
            ...defaults("jev"),
            endpoint: endpointUrl,
            model: "gpt-6-luna",
            profileId,
            hasCredential: true,
            revision: 2,
          }
        : defaults(c),
    );

  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (r: any) => {
        if (r.type === "ai-profiles-get") {
          profilesGetCall++;
          if (profilesGetCall === 1) {
            return new Promise((resolve) => {
              deferredLoadProfiles.push(resolve);
            });
          }
          return { ok: true, data: [p1, p2] };
        }
        if (r.type === "ai-get") {
          aiGetCall++;
          if (aiGetCall === 1) {
            return new Promise((resolve) => {
              deferredLoadConfigs.push(resolve);
            });
          }
          return {
            ok: true,
            data: configWith(p2.id, "https://proxy.example.com/v1"),
          };
        }
        if (r.type === "index-status") return { ok: true, data: [] };
        return { ok: true, data: { semanticEnabled: false } };
      },
    },
  });

  const aiRoot = document.createElement("div");
  document.body.append(aiRoot);
  mountAISettings(aiRoot);

  const jevProfile = aiRoot.querySelector<HTMLSelectElement>(
    '[name="jev-profile"]',
  )!;
  await vi.waitFor(() => {
    expect(deferredLoadProfiles).toHaveLength(1);
    expect(deferredLoadConfigs).toHaveLength(1);
  });

  // Fast PROFILES_CHANGED_EVENT resolves before initial load() settles.
  window.dispatchEvent(
    new CustomEvent(PROFILES_CHANGED_EVENT, { detail: { source: "profiles" } }),
  );
  await vi.waitFor(() =>
    expect([...jevProfile.options].map((o) => o.value)).toEqual([
      "",
      "p1",
      "p2",
    ]),
  );

  // Now the stale initial load() resolves — it must trigger a fresh reload rather than reverting to [p1].
  deferredLoadProfiles[0]!({ ok: true, data: [p1] });
  deferredLoadConfigs[0]!({
    ok: true,
    data: configWith(p1.id, "https://api.openai.com/v1"),
  });

  await vi.waitFor(() => expect(profilesGetCall).toBeGreaterThanOrEqual(3));
  await vi.waitFor(() => expect(jevProfile.value).toBe("p2"));
  expect([...jevProfile.options].map((o) => o.value)).toEqual(["", "p1", "p2"]);
});

it("auto-selects recommended default model on first-time provider or shared-profile switch without overwriting saved models", async () => {
  const configs: PublicConfig[] = capabilities.map(defaults);
  const sharedDeepSeek = {
    id: "prof-ds",
    name: "DeepSeek Shared",
    provider: "DeepSeek" as const,
    protocol: "openai" as const,
    endpoint: "https://api.deepseek.com",
    hasCredential: true,
    updatedAt: 1,
  };
  vi.stubGlobal("chrome", {
    permissions: { request: async () => true },
    runtime: {
      sendMessage: async (r: any) => {
        if (r.type === "ai-get") return { ok: true, data: configs };
        if (r.type === "ai-profiles-get")
          return { ok: true, data: [sharedDeepSeek] };
        if (r.type === "index-status") return { ok: true, data: [] };
        return { ok: true, data: { semanticEnabled: false } };
      },
    },
  });
  mountAISettings(document.body);

  const jevCard = document.querySelector<HTMLElement>(
    '[data-capability="jev"]',
  )!;
  const jevProvider = jevCard.querySelector<HTMLSelectElement>(
    '[name="jev-provider"]',
  )!;
  const jevModel =
    jevCard.querySelector<HTMLInputElement>('[name="jev-model"]')!;
  const jevPicker = jevCard.querySelector<HTMLSelectElement>(
    '[name="jev-model-preset"]',
  )!;
  await vi.waitFor(() => expect(jevProvider.disabled).toBe(false));
  // Starts on OpenAI default preset.
  expect(jevModel.value).toBe("gpt-6-luna");
  // Switching to DeepSeek during first-time setup auto-picks DeepSeek's default preset instead of keeping gpt-6-luna.
  jevProvider.value = "DeepSeek";
  jevProvider.dispatchEvent(new Event("change"));
  expect(jevModel.value).toBe("deepseek-flash");
  expect(jevPicker.value).toBe("deepseek-flash");
  // Switching to Anthropic auto-picks Claude default preset.
  jevProvider.value = "Anthropic";
  jevProvider.dispatchEvent(new Event("change"));
  expect(jevModel.value).toBe("claude-haiku-5-5");

  // Picking a shared DeepSeek profile on unconfigured text card auto-fills its default text model too.
  const textCard = document.querySelector<HTMLElement>(
    '[data-capability="text"]',
  )!;
  const textProfile = textCard.querySelector<HTMLSelectElement>(
    '[name="text-profile"]',
  )!;
  const textModel = textCard.querySelector<HTMLInputElement>(
    '[name="text-model"]',
  )!;
  textProfile.value = "prof-ds";
  textProfile.dispatchEvent(new Event("change"));
  expect(textModel.value).toBe("deepseek-flash");
});

it("defaults share-account checked for first-time cloud jev, filters Custom profiles by protocol, auto-detects Ollama models, and folds strategy under advanced policy", async () => {
  const configs: PublicConfig[] = capabilities.map(defaults);
  const profiles: any[] = [];
  vi.stubGlobal("chrome", {
    permissions: {
      request: async () => true,
      contains: async (opts: { origins?: string[] }) =>
        opts.origins?.[0] === "http://localhost:11434/*",
    },
    runtime: {
      sendMessage: async (r: any) => {
        if (r.type === "ai-get") return { ok: true, data: configs };
        if (r.type === "ai-profiles-get") return { ok: true, data: profiles };
        if (r.type === "ai-models-list") {
          return {
            ok: true,
            data: ["nomic-embed-text", "llama3.2:latest", "qwen3:8b"],
          };
        }
        if (r.type === "recommendation-settings-get") {
          return {
            ok: true,
            data: {
              enabled: true,
              strategy: "fast",
              excludedOrigins: [],
              revision: 1,
            },
          };
        }
        if (r.type === "preference-summary") {
          return {
            ok: true,
            data: {
              scanned: 0,
              valid: 0,
              learningEligible: 0,
              counts: {
                manual: 0,
                corrected: 0,
                accepted: 0,
                retained: 0,
                unknown: 0,
              },
            },
          };
        }
        if (r.type === "index-status") return { ok: true, data: [] };
        return { ok: true, data: { semanticEnabled: false } };
      },
    },
  });

  const recRoot = document.createElement("div");
  const aiRoot = document.createElement("div");
  document.body.append(recRoot, aiRoot);
  const rec = mountRecommendationSettings(recRoot);
  mountAISettings(aiRoot, undefined, rec);

  // Strategy selector lives inside the folded #recommendation-advanced-policy details.
  const policyDetails = recRoot.querySelector<HTMLDetailsElement>(
    "#recommendation-advanced-policy",
  )!;
  expect(policyDetails.open).toBe(false);
  expect(
    policyDetails.querySelector("#recommendation-strategy"),
  ).not.toBeNull();

  const jevCard = document.querySelector<HTMLElement>(
    '[data-capability="jev"]',
  )!;
  const shareCheck = jevCard.querySelector<HTMLInputElement>(
    '[name="jev-share-key"]',
  )!;
  const jevProvider = jevCard.querySelector<HTMLSelectElement>(
    '[name="jev-provider"]',
  )!;
  const jevModel =
    jevCard.querySelector<HTMLInputElement>('[name="jev-model"]')!;
  await vi.waitFor(() => expect(jevProvider.disabled).toBe(false));

  // First-time cloud setup with empty shared pool defaults share-account checkbox to checked.
  expect(shareCheck.checked).toBe(true);
  expect(shareCheck.closest("label")!.hidden).toBe(false);

  // Switching to TypeSafe hides and unchecks share-account (single-capability provider).
  jevProvider.value = "TypeSafe";
  jevProvider.dispatchEvent(new Event("change"));
  expect(shareCheck.closest("label")!.hidden).toBe(true);
  expect(shareCheck.checked).toBe(false);

  // Switching to Ollama with localhost permission auto-detects installed models and skips embed-only models.
  jevProvider.value = "Ollama";
  jevProvider.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(jevModel.value).toBe("llama3.2:latest"));

  // Custom shared profiles are filtered by protocol across capabilities.
  profiles.push(
    {
      id: "c-openai",
      name: "Proxy OpenAI",
      provider: "Custom",
      protocol: "openai",
      endpoint: "https://proxy.example/v1",
      hasCredential: true,
      updatedAt: 1,
    },
    {
      id: "c-anth",
      name: "Proxy Claude",
      provider: "Custom",
      protocol: "anthropic",
      endpoint: "https://claude-proxy.example/v1",
      hasCredential: true,
      updatedAt: 2,
    },
    {
      id: "c-jev",
      name: "Proxy Jev",
      provider: "Custom",
      protocol: "typesafe-jev",
      endpoint: "https://jev-proxy.example/v1",
      hasCredential: true,
      updatedAt: 3,
    },
  );
  window.dispatchEvent(
    new CustomEvent(PROFILES_CHANGED_EVENT, { detail: { source: "profiles" } }),
  );
  const textProfiles = document.querySelector<HTMLSelectElement>(
    '[name="text-profile"]',
  )!;
  const embedProfiles = document.querySelector<HTMLSelectElement>(
    '[name="embedding-profile"]',
  )!;
  await vi.waitFor(() =>
    expect([...embedProfiles.options].map((o) => o.value)).toEqual([
      "",
      "c-openai",
    ]),
  );
  expect([...textProfiles.options].map((o) => o.value)).toEqual([
    "",
    "c-openai",
    "c-anth",
  ]);
});
