// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { mountAISettings } from "../../src/ui/settings";
import { mountRecommendationSettings } from "../../src/ui/recommendation-settings";
import { defaults, type PublicConfig } from "../../src/providers/config";
import type { IndexProgress } from "../../src/indexing/types";

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
async function fixture(
  options: {
    credential?: boolean;
    semanticEnabled?: boolean;
    semanticSaveFail?: boolean;
    semanticReadFail?: boolean;
    jobs?: IndexProgress[];
    indexError?: boolean;
  } = {},
) {
  const html = readFileSync("entrypoints/options/index.html", "utf8");
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
  let configs: PublicConfig[] = ["jev", "text", "embedding"].map((c) => ({
    ...defaults(c as "jev" | "text" | "embedding"),
    model: c === "jev" ? "jev-1.13.0" : `saved-${c}`,
    revision: 7,
    hasCredential: options.credential ?? true,
  }));
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    permissions: { request: vi.fn(async () => true) },
    runtime: {
      sendMessage: async (request: any) => {
        calls.push(request);
        let data: unknown;
        if (request.type === "ai-get") data = configs;
        else if (request.type === "ai-save") {
          configs = configs.map((c) =>
            c.capability === request.config.capability
              ? {
                  ...c,
                  model: request.config.model,
                  endpoint: request.config.endpoint,
                  revision: 8,
                  hasCredential: !request.config.clear,
                }
              : c,
          );
          data = configs;
        } else if (request.type === "semantic-settings-set") {
          if (options.semanticSaveFail) throw Error("fixture save failed");
          options.semanticEnabled = request.enabled;
          data = { semanticEnabled: request.enabled };
        } else if (request.type === "recommendation-settings-set") {
          data = {
            enabled: request.enabled,
            excludedOrigins: request.excludedOrigins,
            revision: 4,
          };
        } else if (request.type === "recommendation-settings-get") {
          if (options.semanticReadFail) throw Error("fixture read failed");
          data = {
            enabled: true,
            semanticEnabled: options.semanticEnabled ?? true,
            excludedOrigins: ["https://private.example"],
            ignoredFolderIds: ["private-folder"],
            revision: 3,
          };
        } else if (request.type === "index-status") {
          if (options.indexError) throw new Error("fixture index read failure");
          data = options.jobs ?? [];
        } else if (request.type === "preference-summary")
          data = {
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
          };
        else data = true;
        return { ok: true, data };
      },
    },
  });
  const recommendation = mountRecommendationSettings(
    document.querySelector("#recommendation-settings")!,
    document.querySelector("#learning-settings")!,
  );
  mountAISettings(
    document.querySelector("#ai-settings")!,
    document.querySelector("#advanced-ai-settings")!,
    recommendation,
  );
  const stop = recommendation.subscribe((view) => {
    document.querySelector<HTMLElement>("#ai-extra-settings")!.hidden =
      view.mode !== "on";
  });
  window.addEventListener("pagehide", stop, { once: true });
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLInputElement>('[name="jev-key"]')!.disabled,
    ).toBe(false),
  );
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLInputElement>("#recommendation-enabled")!
        .disabled,
    ).toBe(false),
  );
  return calls;
}
it("groups optional services beside AI recommendation while keeping maintenance folded without paid work", async () => {
  const calls = await fixture();
  expect(
    document.querySelector<HTMLDetailsElement>("#advanced-settings")!.open,
  ).toBe(false);
  expect(
    document.querySelector('[data-capability="jev"]')!.closest("details")?.id,
  ).toBe("recommendation-service");
  for (const capability of ["text", "embedding"]) {
    expect(
      document
        .querySelector(`[data-capability="${capability}"]`)!
        .closest("#ai-extra-settings"),
    ).not.toBeNull();
    expect(
      document
        .querySelector(`[data-capability="${capability}"]`)!
        .closest("#advanced-settings"),
    ).toBeNull();
    expect(
      document.querySelector<HTMLInputElement>(`[name="${capability}-model"]`)!
        .value,
    ).toBe(`saved-${capability}`);
  }
  expect(document.body.textContent).not.toContain("测试本地标题召回");
  document.querySelector<HTMLDetailsElement>("#advanced-settings")!.open = true;
  expect(
    calls.some((r) =>
      ["ai-save", "ai-test", "index-start", "recommendation-start"].includes(
        r.type,
      ),
    ),
  ).toBe(false);
});
it("retains existing site exclusions when saving the visible AI toggle", async () => {
  const calls = await fixture();
  document.querySelector<HTMLInputElement>("#recommendation-enabled")!.click();
  await vi.waitFor(() =>
    expect(calls.find((r) => r.type === "recommendation-settings-set")).toEqual(
      {
        type: "recommendation-settings-set",
        expectedRevision: 3,
        enabled: false,
        excludedOrigins: ["https://private.example"],
      },
    ),
  );
  expect(
    document.querySelector<HTMLDetailsElement>("#advanced-settings")!.open,
  ).toBe(false);
});
it("saves only a replacement key while keeping the model, provider, endpoint and key together", async () => {
  const calls = await fixture();
  const card = document.querySelector<HTMLElement>('[data-capability="jev"]')!;
  const key = card.querySelector<HTMLInputElement>('[name="jev-key"]')!;
  expect(card.querySelector<HTMLDetailsElement>("details")!.open).toBe(false);
  key.value = "fixture-replacement-key";
  key.dispatchEvent(new Event("input"));
  card.querySelector<HTMLButtonElement>("button")!.click();
  await vi.waitFor(() =>
    expect(calls.find((r) => r.type === "ai-save")?.config).toMatchObject({
      capability: "jev",
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      model: "jev-1.13.0",
      expectedRevision: 7,
      secret: "fixture-replacement-key",
    }),
  );
  await vi.waitFor(() => expect(key.value).toBe(""));
  expect(
    document.querySelector<HTMLInputElement>('[name="text-model"]')!.value,
  ).toBe("saved-text");
});

function semanticJob(overrides: Partial<IndexProgress> = {}): IndexProgress {
  return {
    id: "semantic",
    generation: "fixture",
    sourceRevision: 1,
    portraitRevision: 0,
    scopeRevision: 0,
    format: "fixture",
    configRevision: 7,
    stage: "vectors",
    status: "ready",
    cursor: 1,
    total: 1,
    attemptId: "",
    leaseUntil: 0,
    dimension: 3,
    stale: false,
    ...overrides,
  };
}
it.each([
  { name: "unconfigured", options: { credential: false }, expected: "未配置" },
  { name: "not built", options: {}, expected: "请点“更新参考资料”" },
  {
    name: "ready",
    options: { jobs: [semanticJob()] },
    expected: "推荐时会自动参考已有收藏，可能收费",
  },
  {
    name: "partly updated",
    options: { jobs: [semanticJob({ needsUpdate: true, usableVectors: 3 })] },
    expected: "已有 3 个目录可供参考",
  },
  {
    name: "stale",
    options: { jobs: [semanticJob({ stale: true })] },
    expected: "参考资料需要更新",
  },
  {
    name: "new configuration",
    options: { jobs: [semanticJob({ configRevision: 6 })] },
    expected: "参考资料需要更新",
  },
  {
    name: "incomplete",
    options: { jobs: [semanticJob({ incompleteVectors: true })] },
    expected: "上次只更新了一部分资料",
  },
  {
    name: "running",
    options: { jobs: [semanticJob({ status: "running" })] },
    expected: "正在更新参考资料（1/1 个目录），完成前不会用于推荐",
  },
  {
    name: "failed",
    options: { jobs: [semanticJob({ status: "error" })] },
    expected: "更新未完成，暂时不会用于推荐",
  },
  {
    name: "unknown",
    options: { indexError: true },
    expected: "无法读取检索资料状态",
  },
])(
  "reports $name semantic state without issuing a model call",
  async ({ options, expected }) => {
    const calls = await fixture(options);
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-service-status="embedding"]')!
          .textContent,
      ).toContain(expected),
    );
    expect(
      calls.every(
        (r) =>
          ![
            "ai-test",
            "index-start",
            "recommendation-start",
            "ai-save",
          ].includes(r.type),
      ),
    ).toBe(true);
  },
);
it("keeps text service manual and invalidates semantic readiness after saving a new model", async () => {
  const calls = await fixture({ jobs: [semanticJob()] });
  expect(
    document.querySelector('[data-service-status="text"]')!.textContent,
  ).toContain("仅在收藏面板点“深入分析”");
  const card = document.querySelector<HTMLElement>(
    '[data-capability="embedding"]',
  )!;
  const model = card.querySelector<HTMLInputElement>(
    '[name="embedding-model"]',
  )!;
  model.value = "changed-model";
  model.dispatchEvent(new Event("input"));
  expect(card.querySelector("[data-service-status]")!.textContent).toContain(
    "有未保存的修改",
  );
  card.querySelector<HTMLButtonElement>("button")!.click();
  await vi.waitFor(() =>
    expect(card.querySelector("[data-service-status]")!.textContent).toContain(
      "参考资料需要更新",
    ),
  );
  expect(calls.filter((r) => r.type === "ai-save")).toHaveLength(1);
  expect(
    calls.some((r) =>
      ["ai-test", "index-start", "recommendation-start"].includes(r.type),
    ),
  ).toBe(false);
});

it("opens required model fields for an unconfigured service and blocks incomplete saves locally", async () => {
  const calls = await fixture({ credential: false });
  const card = document.querySelector<HTMLElement>('[data-capability="text"]')!;
  expect(
    card.querySelector<HTMLDetailsElement>(".optional-service")!.open,
  ).toBe(false);
  card.querySelector<HTMLDetailsElement>(".optional-service")!.open = true;
  expect(card.querySelector(".service-fields")!.tagName).toBe("DIV");
  expect(card.querySelector(".service-fields details")).toBeNull();
  const model = card.querySelector<HTMLInputElement>('[name="text-model"]')!;
  model.value = "";
  model.dispatchEvent(new Event("input"));
  card.querySelector<HTMLButtonElement>("button")!.click();
  expect(card.textContent).toContain("请先填写模型名称");
  model.value = "synthetic-model";
  model.dispatchEvent(new Event("input"));
  card.querySelector<HTMLButtonElement>("button")!.click();
  expect(card.textContent).toContain("请先填写此服务的 API Key");
  expect(
    calls.some((r) => ["ai-save", "ai-test", "index-start"].includes(r.type)),
  ).toBe(false);
});

it("keeps unchanged settings from invalidating a ready semantic index", async () => {
  const calls = await fixture({ jobs: [semanticJob()] });
  const card = document.querySelector<HTMLElement>(
    '[data-capability="embedding"]',
  )!;
  const save = card.querySelector<HTMLButtonElement>("button")!;
  expect(save.disabled).toBe(true);
  save.dispatchEvent(new MouseEvent("click"));
  expect(calls.some((r) => r.type === "ai-save")).toBe(false);
  const model = card.querySelector<HTMLInputElement>(
    '[name="embedding-model"]',
  )!;
  model.value = "draft-model";
  model.dispatchEvent(new Event("input"));
  expect(card.querySelector("[data-service-status]")!.textContent).toContain(
    "未保存",
  );
  expect(save.disabled).toBe(false);
  model.value = "saved-embedding";
  model.dispatchEvent(new Event("input"));
  expect(save.disabled).toBe(true);
  expect(card.querySelector("[data-service-status]")!.textContent).toContain(
    "已准备好",
  );
  expect(
    calls.some((r) => ["ai-save", "ai-test", "index-start"].includes(r.type)),
  ).toBe(false);
});
it("keeps required model fields before saving and semantic updates beside their configuration", async () => {
  const calls = await fixture({ credential: false });
  const card = document.querySelector<HTMLElement>(
    '[data-capability="embedding"]',
  )!;
  const model = card.querySelector<HTMLInputElement>(
    '[name="embedding-model"]',
  )!;
  const save = card.querySelector<HTMLButtonElement>("button")!;
  expect(
    model.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
  const update = [...card.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "更新参考资料（可能收费）",
  )!;
  expect(update).toBeDefined();
  update.click();
  expect(card.textContent).toContain("请先填写本项的模型名称和 API Key");
  expect(calls.some((r) => ["ai-test", "index-start"].includes(r.type))).toBe(
    false,
  );
  expect(chrome.permissions.request).not.toHaveBeenCalled();
});
it("distinguishes configured manual services from unavailable optional retrieval", async () => {
  await fixture();
  expect(
    document.querySelector('[data-capability="jev"] .status-badge'),
  ).toBeNull();
  expect(
    document.querySelector('[data-capability="text"] .status-badge')
      ?.textContent,
  ).toContain("已配置 · 未测试");
  expect(
    document
      .querySelector('[data-capability="embedding"] .status-badge')
      ?.getAttribute("data-tone"),
  ).toBe("pending");
  expect(document.querySelectorAll(".optional-badge")).toHaveLength(2);
});
it("shows configured retrieval as ready only with current complete vectors", async () => {
  const ready = {
    id: "semantic",
    status: "ready",
    configRevision: 7,
    stale: false,
    incompleteVectors: false,
  } as unknown as IndexProgress;
  await fixture({ jobs: [ready] });
  await vi.waitFor(() =>
    expect(
      document
        .querySelector('[data-capability="embedding"] .status-badge')
        ?.getAttribute("data-tone"),
    ).toBe("success"),
  );
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  await fixture({ jobs: [{ ...ready, stale: true }] });
  expect(
    document
      .querySelector('[data-capability="embedding"] .status-badge')
      ?.getAttribute("data-tone"),
  ).toBe("pending");
});

it("keeps an off optional service hidden even with ready vectors, and preserves it through off/on without model calls", async () => {
  const calls = await fixture({
    semanticEnabled: false,
    jobs: [semanticJob()],
  });
  const toggle = document.querySelector<HTMLInputElement>("#semantic-enabled")!;
  const body = document.querySelector<HTMLElement>(
    "#embedding-service-settings",
  )!;
  const badge = document.querySelector<HTMLElement>(
    '[data-capability="embedding"] .status-badge',
  )!;
  expect(toggle.checked).toBe(false);
  expect(body.hidden).toBe(true);
  expect(badge.textContent).toContain("未开启");
  toggle.click();
  await vi.waitFor(() => expect(badge.textContent).toContain("已就绪"));
  expect(body.hidden).toBe(false);
  toggle.click();
  await vi.waitFor(() => expect(badge.textContent).toContain("未开启"));
  expect(body.hidden).toBe(true);
  expect(
    document.querySelector<HTMLInputElement>('[name="embedding-model"]')!.value,
  ).toBe("saved-embedding");
  expect(
    calls
      .filter((r) => r.type === "semantic-settings-set")
      .map((r) => r.enabled),
  ).toEqual([true, false]);
  expect(
    calls.some((r) =>
      ["ai-save", "ai-test", "index-start", "recommendation-start"].includes(
        r.type,
      ),
    ),
  ).toBe(false);
});
it("restores the semantic switch and keeps configuration hidden after persistence failure", async () => {
  await fixture({
    semanticEnabled: false,
    semanticSaveFail: true,
    jobs: [semanticJob()],
  });
  const toggle = document.querySelector<HTMLInputElement>("#semantic-enabled")!;
  toggle.click();
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("fixture save failed"),
  );
  expect(toggle.checked).toBe(false);
  expect(
    document.querySelector<HTMLElement>("#embedding-service-settings")!.hidden,
  ).toBe(true);
});
it("enables only the optional preference before configuration, without building or testing", async () => {
  const calls = await fixture({ semanticEnabled: false, credential: false });
  document.querySelector<HTMLInputElement>("#semantic-enabled")!.click();
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-capability="embedding"] .status-badge')!
        .textContent,
    ).toContain("待配置"),
  );
  expect(
    document.querySelector<HTMLDetailsElement>("#embedding-service-settings")!
      .open,
  ).toBe(true);
  expect(
    calls.some((r) =>
      ["ai-save", "ai-test", "index-start", "recommendation-start"].includes(
        r.type,
      ),
    ),
  ).toBe(false);
});
it("groups AI exclusions together and keeps repair and record tools under maintenance", async () => {
  await fixture();
  expect(
    document
      .querySelector('[aria-label="不使用 AI 的网站"]')!
      .closest("#ai-scope-settings"),
  ).not.toBeNull();
  expect(
    document
      .querySelector("#learning-scope-settings")!
      .closest("#ai-scope-settings"),
  ).not.toBeNull();
  expect(
    document
      .querySelector("#search-maintenance")!
      .closest("#maintenance-settings"),
  ).not.toBeNull();
  expect(
    document
      .querySelector("#learning-settings")!
      .closest("#maintenance-settings"),
  ).not.toBeNull();
  expect(
    document.querySelector<HTMLDetailsElement>("#maintenance-settings")!.open,
  ).toBe(false);
});

it.each(["jev", "text", "embedding"])(
  "keeps %s service identity and credential in one uninterrupted form before save",
  async (capability) => {
    const calls = await fixture();
    const card = document.querySelector<HTMLElement>(
      `[data-capability="${capability}"]`,
    )!;
    const fields = card.querySelector<HTMLElement>(".service-fields")!;
    expect(
      [
        ...fields.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
          "select,input",
        ),
      ].map((f) => f.name),
    ).toEqual([
      `${capability}-provider`,
      `${capability}-protocol`,
      `${capability}-model-preset`,
      `${capability}-model`,
      `${capability}-endpoint`,
      ...(capability === "embedding" ? [`${capability}-dimensions`] : []),
      `${capability}-profile`,
      `${capability}-key`,
      `${capability}-share-key`,
    ]);
    expect(fields.querySelector("details")).toBeNull();
    const key = fields.querySelector<HTMLInputElement>(
      `[name="${capability}-key"]`,
    )!;
    expect(key.type).toBe("password");
    expect(key.value).toBe("");
    const save = card.querySelector<HTMLButtonElement>(".primary")!;
    expect(
      key.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      calls.some((r) =>
        ["ai-save", "ai-test", "index-start", "recommendation-start"].includes(
          r.type,
        ),
      ),
    ).toBe(false);
  },
);
it("groups folder-description generation with its text model and keeps reference updates with embedding", async () => {
  const calls = await fixture();
  expect(
    document.querySelector("#recommendation-service > summary")!.textContent,
  ).toContain("OpenAI · jev-1.13.0");
  const card = document.querySelector<HTMLElement>('[data-capability="text"]')!;
  const details = card.querySelector<HTMLDetailsElement>(".optional-service")!;
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")!.textContent).toContain(
    "OpenAI · saved-text",
  );
  expect(card.querySelector<HTMLElement>("[data-service-status]")!.hidden).toBe(
    false,
  );
  expect(card.textContent).toContain("普通推荐不会调用此模型");
  expect(card.querySelector(".status-badge")!.getAttribute("data-tone")).toBe(
    "configured",
  );
  const generator = card.querySelector('a[href="./portraits.html"]');
  expect(generator).not.toBeNull();
  expect(generator!.closest(".optional-service")).toBeNull();
  const reference = document.querySelector('[data-capability="embedding"]')!;
  expect(reference.querySelector('a[href="./portraits.html"]')).toBeNull();
  expect(reference.querySelector("[data-semantic-update]")).not.toBeNull();
  expect(card.querySelector("[data-semantic-update]")).toBeNull();
  expect(
    card.querySelector(".manual-service-action summary")!.textContent,
  ).toContain("生成目录说明（可选）");
  expect(document.querySelectorAll('a[href="./portraits.html"]')).toHaveLength(
    1,
  );
  expect(
    calls.some((r) =>
      ["ai-save", "ai-test", "index-start", "recommendation-start"].includes(
        r.type,
      ),
    ),
  ).toBe(false);
});
it("marks missing text configuration clearly without implying automatic enablement", async () => {
  const calls = await fixture({ credential: false });
  const card = document.querySelector<HTMLElement>('[data-capability="text"]')!;
  expect(card.querySelector(".status-badge")!.getAttribute("data-tone")).toBe(
    "inactive",
  );
  expect(card.querySelector(".status-badge")!.textContent).toContain("未配置");
  expect(
    document.querySelector('[data-capability="text"] .manual-service-action')!
      .textContent,
  ).toContain("先配置“网页分析”");
  expect(
    calls.some((r) =>
      ["ai-save", "ai-test", "index-start", "recommendation-start"].includes(
        r.type,
      ),
    ),
  ).toBe(false);
});

it("uses peer headings for AI services and removes the extra scope disclosure", async () => {
  const calls = await fixture();
  const heading = document.querySelector("#recommendation-settings h2")!;
  for (const capability of ["text", "embedding"]) {
    const title = document.querySelector(
      `[data-capability="${capability}"] > h2`,
    );
    expect(title).not.toBeNull();
    expect(title!.tagName).toBe(heading.tagName);
  }
  expect(document.querySelector("#ai-scope-settings")!.tagName).toBe("DIV");
  const sites = document
    .querySelector('[aria-label="不使用 AI 的网站"]')!
    .closest("details")!;
  expect(sites.classList.contains("settings-group")).toBe(true);
  const before = calls.length;
  sites.open = true;
  sites.open = false;
  expect(calls).toHaveLength(before);
  expect(sites.querySelector("summary")!.textContent).toContain(
    "已排除 1 个网站",
  );
});

it("keeps an existing reference update visible and prevents starting it again without generating descriptions", async () => {
  const calls = await fixture({
    jobs: [semanticJob({ status: "running", cursor: 4, total: 10 })],
  });
  const card = document.querySelector('[data-capability="embedding"]')!;
  const update = card.querySelector<HTMLButtonElement>(
    "[data-semantic-update]",
  )!;
  expect(update).not.toBeNull();
  expect(update.disabled).toBe(true);
  expect(update.textContent).toContain("正在更新参考资料");
  expect(card.querySelector("[data-service-status]")!.textContent).toContain(
    "4/10",
  );
  expect(card.querySelector(".manual-service-action")).toBeNull();
  expect(
    document.querySelector('[data-capability="text"] .manual-service-action')!
      .textContent,
  ).toContain("可以跳过");
  expect(
    calls.some((r) =>
      ["index-start", "ai-save", "ai-test", "recommendation-start"].includes(
        r.type,
      ),
    ),
  ).toBe(false);
});

it.each([
  { status: "pending" as const, stale: true },
  { status: "running" as const, stale: true },
  { status: "pending" as const, configRevision: 6 },
  { status: "running" as const, configRevision: 6 },
])(
  "allows manual restart of an invalidated reference job: %j",
  async (change) => {
    const calls = await fixture({ jobs: [semanticJob(change)] });
    const card = document.querySelector('[data-capability="embedding"]')!;
    const update = card.querySelector<HTMLButtonElement>(
      "[data-semantic-update]",
    )!;
    expect(update.disabled).toBe(false);
    expect(card.querySelector(".status-badge")!.textContent).toContain(
      "待更新",
    );
    expect(card.querySelector("[data-service-status]")!.textContent).toContain(
      "参考资料需要更新",
    );
    expect(calls.some((r) => r.type === "index-start")).toBe(false);
    update.click();
    await vi.waitFor(() =>
      expect(calls.filter((r) => r.type === "index-start")).toEqual([
        { type: "index-start", semantic: true, retry: true },
      ]),
    );
    expect(
      calls.some((r) =>
        ["ai-test", "ai-save", "recommendation-start"].includes(r.type),
      ),
    ).toBe(false);
  },
);

it("uses neutral tone for disabled optional embedding service and separates privacy/data tabs", async () => {
  await fixture({ semanticEnabled: false, jobs: [semanticJob()] });
  const badge = document.querySelector<HTMLElement>(
    '[data-capability="embedding"] .status-badge',
  )!;
  expect(badge.textContent).toContain("未开启");
  expect(badge.dataset.tone).toBe("neutral");

  const privacySection = document.querySelector<HTMLElement>(
    '[data-section-tabs="privacy"]',
  )!;
  const dataSection = document.querySelector<HTMLElement>(
    '[data-section-tabs="data"]',
  )!;
  expect(privacySection).not.toBeNull();
  expect(dataSection).not.toBeNull();
  expect(
    document.querySelector('[data-section-tabs="privacy data"]'),
  ).toBeNull();
  expect(privacySection.querySelector("#advanced-settings")).not.toBeNull();
  expect(privacySection.querySelector("#maintenance-settings")).toBeNull();
  expect(dataSection.querySelector("#maintenance-settings")).not.toBeNull();
  expect(dataSection.querySelector("#usage-backup-section")).not.toBeNull();
});

it("wires advanced recommendation policy inside collapsed details with local validation and omits untouched fields on toggle", async () => {
  const html = readFileSync("entrypoints/options/index.html", "utf8");
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
  let recSettings: any = {
    enabled: true,
    semanticEnabled: true,
    excludedOrigins: ["https://private.example"],
    ignoredFolderIds: ["private-folder"],
    revision: 3,
  };
  const configs: PublicConfig[] = ["jev", "text", "embedding"].map((c) => ({
    ...defaults(c as "jev" | "text" | "embedding"),
    model: c === "jev" ? "jev-1.13.0" : `saved-${c}`,
    revision: 7,
    hasCredential: true,
  }));
  const calls: any[] = [];
  vi.stubGlobal("chrome", {
    permissions: { request: vi.fn(async () => true) },
    runtime: {
      sendMessage: async (request: any) => {
        calls.push(request);
        if (request.type === "ai-get") return { ok: true, data: configs };
        if (request.type === "recommendation-settings-get")
          return { ok: true, data: recSettings };
        if (request.type === "recommendation-settings-set") {
          recSettings = {
            ...recSettings,
            enabled: request.enabled,
            excludedOrigins: request.excludedOrigins,
            ...(request.portraitFreshness !== undefined
              ? { portraitFreshness: request.portraitFreshness }
              : {}),
            ...(request.semanticSkipFolderLimit !== undefined
              ? { semanticSkipFolderLimit: request.semanticSkipFolderLimit }
              : {}),
            ...(request.semanticTimeoutMs !== undefined
              ? { semanticTimeoutMs: request.semanticTimeoutMs }
              : {}),
            revision: recSettings.revision + 1,
          };
          return { ok: true, data: recSettings };
        }
        if (request.type === "index-status") return { ok: true, data: [] };
        return { ok: true, data: { learningEligible: 0 } };
      },
    },
  });
  const recommendation = mountRecommendationSettings(
    document.querySelector("#recommendation-settings")!,
    document.querySelector("#learning-settings")!,
  );
  mountAISettings(
    document.querySelector("#ai-settings")!,
    document.querySelector("#advanced-ai-settings")!,
    recommendation,
  );
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLInputElement>("#recommendation-enabled")!
        .disabled,
    ).toBe(false),
  );
  const policyDetails = document.querySelector<HTMLDetailsElement>(
    "#recommendation-advanced-policy",
  )!;
  expect(policyDetails.hidden).toBe(false);
  expect(policyDetails.open).toBe(false);

  const freshness = document.querySelector<HTMLSelectElement>(
    "#portrait-freshness",
  )!;
  const skipLimit = document.querySelector<HTMLInputElement>(
    "#semantic-skip-folder-limit",
  )!;
  const timeoutMs = document.querySelector<HTMLInputElement>(
    "#semantic-timeout-ms",
  )!;
  const savePolicy = document.querySelector<HTMLButtonElement>(
    "#save-recommendation-policy",
  )!;

  expect(freshness.value).toBe("soft");
  expect(skipLimit.value).toBe("32");
  expect(timeoutMs.value).toBe("800");

  // Invalid integer bounds must fail locally without RPC.
  skipLimit.value = "351";
  skipLimit.dispatchEvent(new Event("input"));
  savePolicy.click();
  expect(skipLimit.getAttribute("aria-invalid")).toBe("true");
  expect(policyDetails.textContent).toContain("0–350");
  expect(calls.some((r) => r.type === "recommendation-settings-set")).toBe(
    false,
  );

  skipLimit.value = "48";
  skipLimit.dispatchEvent(new Event("input"));
  timeoutMs.value = "50";
  timeoutMs.dispatchEvent(new Event("input"));
  savePolicy.click();
  expect(timeoutMs.getAttribute("aria-invalid")).toBe("true");
  expect(policyDetails.textContent).toContain("100–5000");
  expect(calls.some((r) => r.type === "recommendation-settings-set")).toBe(
    false,
  );

  // Valid update saves all 3 advanced policy fields.
  freshness.value = "strict";
  freshness.dispatchEvent(new Event("change"));
  timeoutMs.value = "1200";
  timeoutMs.dispatchEvent(new Event("input"));
  savePolicy.click();
  await vi.waitFor(() =>
    expect(calls.find((r) => r.type === "recommendation-settings-set")).toEqual(
      {
        type: "recommendation-settings-set",
        expectedRevision: 3,
        enabled: true,
        excludedOrigins: ["https://private.example"],
        portraitFreshness: "strict",
        semanticSkipFolderLimit: 48,
        semanticTimeoutMs: 1200,
      },
    ),
  );

  // Turning AI recommendation off hides advanced policy and omits untouched policy fields.
  document.querySelector<HTMLInputElement>("#recommendation-enabled")!.click();
  await vi.waitFor(() =>
    expect(
      calls.filter((r) => r.type === "recommendation-settings-set"),
    ).toHaveLength(2),
  );
  const toggleWrite = calls.filter(
    (r) => r.type === "recommendation-settings-set",
  )[1]!;
  expect(toggleWrite).toEqual({
    type: "recommendation-settings-set",
    expectedRevision: 4,
    enabled: false,
    excludedOrigins: ["https://private.example"],
  });
  expect(policyDetails.hidden).toBe(true);
});
