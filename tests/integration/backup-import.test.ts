// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { Database } from "../../src/storage/database";
import { CredentialDatabase, Vault } from "../../src/credentials/vault";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
import { mountBackupSettings } from "../../src/ui/backup-settings";
import {
  buildBackupPayload,
  resolveUniquePortraitTargets,
  type BackupPortraitItem,
} from "../../src/settings/backup";
import { ignoredFolderSet } from "../../src/bookmarks/learning-scope";
import { portraitInput } from "../../src/portraits/evidence";
import { currentPortraits } from "../../src/portraits/store";
import { buildPortrait } from "../../src/portraits/builder";
import { Providers } from "../../src/providers/client";
import {
  defaults,
  modelRevision,
  type PublicConfig,
} from "../../src/providers/config";
import type { Bookmark, Folder } from "../../src/contracts/domain";

afterEach(async () => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  const db = new Database();
  db.close();
  await db.delete();
});

async function applyPortraitsAgainstDb(
  db: Database,
  portraits: BackupPortraitItem[],
  ignoredFolderIds: string[],
  excludedOrigins: string[],
  configs: PublicConfig[],
) {
  const [allFolders, allBookmarks, existingPortraitRows] = await Promise.all([
    db.folders.toArray(),
    db.bookmarks.toArray(),
    db.portraits.toArray(),
  ]);
  const existingPortraits = new Map(
    existingPortraitRows.map((row) => [row.folderId, row]),
  );
  const ignoredSet = ignoredFolderSet(allFolders, ignoredFolderIds);
  const byFolder = new Map<string, Bookmark[]>();
  for (const b of allBookmarks) {
    const list = byFolder.get(b.parentId) ?? [];
    list.push(b);
    byFolder.set(b.parentId, list);
  }
  const textConfig = configs.find((c) => c.capability === "text");
  const textRev =
    textConfig && textConfig.model.trim() ? modelRevision(textConfig) : 0;
  const { matched, unresolvedPaths } = resolveUniquePortraitTargets(
    allFolders,
    portraits,
  );
  let activePortraits = 0;
  let portraitsNeedingReview = 0;
  let preservedPortraits = 0;
  for (const { item, folder } of matched) {
    if (ignoredSet.has(folder.id)) continue;
    const localInput = await portraitInput(
      folder,
      allFolders,
      byFolder.get(folder.id) ?? [],
      excludedOrigins,
      textRev,
      ignoredFolderIds,
      { bookmarksByFolder: byFolder },
    );
    const verified =
      textRev > 0 &&
      item.sourceHash === localInput.sourceHash &&
      (!localInput.neighborHash ||
        item.neighborHash === localInput.neighborHash);
    const existing = existingPortraits.get(folder.id);
    const localValid =
      !!existing &&
      existing.status === "ready" &&
      !!existing.portrait &&
      textRev > 0 &&
      existing.modelRevision === textRev &&
      existing.sourceHash === localInput.sourceHash &&
      (!localInput.neighborHash ||
        existing.neighborHash === localInput.neighborHash);
    if (localValid && (!verified || item.updatedAt <= existing.updatedAt)) {
      preservedPortraits++;
      continue;
    }
    await db.portraits.put({
      folderId: folder.id,
      sourceHash: verified ? localInput.sourceHash : "imported-needs-review",
      ...(verified && localInput.structuralHash
        ? { structuralHash: localInput.structuralHash }
        : {}),
      ...(verified && localInput.neighborHash
        ? { neighborHash: localInput.neighborHash }
        : {}),
      ...(verified && localInput.bookmarkIds
        ? { baselineBookmarkIds: localInput.bookmarkIds }
        : {}),
      modelRevision: verified ? textRev : 0,
      status: "ready",
      step: 1,
      titleCount: localInput.titles.length,
      pagesRead: 0,
      pagesAvailable: 0,
      portrait: item.portrait,
      updatedAt: item.updatedAt,
      usage: { requests: 0, measured: 0, input: 0, output: 0 },
    });
    if (verified) activePortraits++;
    else portraitsNeedingReview++;
  }
  return {
    activePortraits,
    portraitsNeedingReview,
    preservedPortraits,
    unresolvedPaths,
  };
}

async function importFile(root: HTMLElement, payload: unknown) {
  const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
  const text = JSON.stringify(payload);
  const file = { text: async () => text } as unknown as File;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change"));
  await vi.waitFor(() =>
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      "已导入备份",
    ),
  );
  return root.querySelector('[role="status"]')!.textContent!;
}

it("prevents cross-profile folder ID collisions, restores routing with key warnings, and validates portrait fingerprints", async () => {
  const db = new Database();
  const unrelatedTarget: Folder = {
    id: "12", // Collides with source ignored/portrait folder ID!
    parentId: "1",
    title: "开发资料",
    path: "书签栏 / 开发资料",
    index: 0,
    canAddChildren: true,
    canModifySelf: true,
    revision: 1,
  };
  const financeTarget: Folder = {
    id: "99",
    parentId: "1",
    title: "私人财务",
    path: "书签栏 / 私人财务",
    index: 1,
    canAddChildren: true,
    canModifySelf: true,
    revision: 1,
  };
  const toolsTarget: Folder = {
    id: "50",
    parentId: "1",
    title: "AI 工具",
    path: "书签栏 / AI 工具",
    index: 2,
    canAddChildren: true,
    canModifySelf: true,
    revision: 1,
  };
  const toolsBookmark: Bookmark = {
    id: "bm-50",
    parentId: "50",
    title: "Playwright",
    url: "https://playwright.dev/",
    index: 0,
  };
  const targetFolders = [unrelatedTarget, financeTarget, toolsTarget];
  await db.folders.bulkPut(targetFolders);
  await db.bookmarks.put(toolsBookmark);
  await db.meta.put({ key: "treeRevision", value: 1 });

  // Compute an exact matching hash for toolsTarget (simulating same-profile round-trip with text model rev 1).
  const exactInput = await portraitInput(
    toolsTarget,
    targetFolders,
    [toolsBookmark],
    [],
    1,
    [financeTarget.id],
    { bookmarksByFolder: new Map([[toolsTarget.id, [toolsBookmark]]]) },
  );

  // Build backup where source IDs collide with target ID "12"!
  const backup = buildBackupPayload({
    theme: "light",
    language: "zh-CN",
    entry: { hiddenOrigins: [], pinnedFolderIds: ["src-tools"] },
    recommendation: {
      strategy: "fast",
      excludedOrigins: [],
      ignoredFolderIds: ["12", "missing-id"],
    },
    configs: [
      {
        capability: "jev",
        provider: "DeepSeek",
        protocol: "openai",
        endpoint: "https://api.deepseek.com/v1",
        model: "deepseek-flash",
        revision: 2,
        hasCredential: true,
      },
      {
        capability: "text",
        provider: "OpenAI",
        protocol: "openai",
        endpoint: "https://api.openai.com/v1",
        model: "gpt-6.2-sol",
        revision: 1,
        hasCredential: true,
      },
      {
        capability: "embedding",
        provider: "Ollama",
        protocol: "openai",
        endpoint: "http://localhost:11434/v1",
        model: "bge-m3",
        dimensions: 512,
        noAuth: true,
        revision: 1,
        hasCredential: true,
      },
    ],
    folders: [
      { ...financeTarget, id: "12" }, // Source ID 12 was 私人财务!
      { ...toolsTarget, id: "src-tools" },
      { ...unrelatedTarget, id: "src-other" },
      {
        id: "missing-id",
        parentId: "1",
        title: "不存在的目录",
        path: "书签栏 / 不存在的目录",
        index: 9,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
    ],
    portraits: [
      {
        folderId: "src-tools",
        sourceHash: exactInput.sourceHash,
        neighborHash: exactInput.neighborHash,
        modelRevision: 1,
        status: "ready",
        step: 1,
        titleCount: 1,
        pagesRead: 0,
        pagesAvailable: 0,
        updatedAt: 100,
        usage: { requests: 0, measured: 0, input: 0, output: 0 },
        portrait: {
          purpose: "自动化与 AI 工具",
          includes: ["Playwright"],
          excludes: [],
          distinctions: [],
          needsMore: false,
        },
      },
      {
        // Stale hash on unrelatedTarget -> must be stored as needing review, NOT active!
        folderId: "src-other",
        sourceHash: "stale-hash-from-other-profile",
        modelRevision: 1,
        status: "ready",
        step: 1,
        titleCount: 1,
        pagesRead: 0,
        pagesAvailable: 0,
        updatedAt: 100,
        usage: { requests: 0, measured: 0, input: 0, output: 0 },
        portrait: {
          purpose: "旧配置开发资料",
          includes: [],
          excludes: [],
          distinctions: [],
          needsMore: false,
        },
      },
    ],
  });

  const rpcCalls: any[] = [];
  let configs: PublicConfig[] = [
    {
      ...defaults("jev"),
      revision: 0,
      hasCredential: false,
    },
    {
      ...defaults("text"),
      revision: 1,
      model: "gpt-6.2-sol",
      hasCredential: true,
    },
    { ...defaults("embedding"), revision: 0, hasCredential: false },
  ];
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
      onChanged: { addListener() {}, removeListener() {} },
    },
    runtime: {
      sendMessage: async (req: any) => {
        rpcCalls.push(req);
        if (req.type === "learning-scope-get")
          return {
            ok: true,
            data: {
              folders: targetFolders,
              settings: {
                enabled: true,
                excludedOrigins: [],
                ignoredFolderIds: [],
                revision: 1,
              },
            },
          };
        if (req.type === "settings-get")
          return {
            ok: true,
            data: {
              enabled: false,
              hiddenOrigins: [],
              pinnedFolderIds: [],
              position: { x: 1, y: 0.5 },
            },
          };
        if (req.type === "recommendation-settings-get")
          return {
            ok: true,
            data: {
              enabled: true,
              strategy: "fast",
              excludedOrigins: [],
              ignoredFolderIds: [],
              revision: 2,
            },
          };
        if (req.type === "ai-get") return { ok: true, data: configs };
        if (req.type === "ai-save") {
          const c = req.config;
          const prev = configs.find((x) => x.capability === c.capability)!;
          const next: PublicConfig = {
            capability: c.capability,
            provider: c.provider,
            protocol: c.protocol ?? "openai",
            endpoint: c.endpoint,
            model: c.model,
            ...(c.dimensions ? { dimensions: c.dimensions } : {}),
            ...(c.noAuth ? { noAuth: true } : {}),
            revision: prev.revision + 1,
            hasCredential: !!c.noAuth,
          };
          configs = configs.map((x) =>
            x.capability === c.capability ? next : x,
          );
          return { ok: true, data: configs };
        }
        if (req.type === "backup-apply-portraits") {
          const scopeSet = rpcCalls.find(
            (r) => r.type === "learning-scope-set",
          );
          const recSet = rpcCalls.find(
            (r) => r.type === "recommendation-settings-set",
          );
          return {
            ok: true,
            data: await applyPortraitsAgainstDb(
              db,
              req.portraits,
              scopeSet?.ignoredFolderIds ?? [],
              recSet?.excludedOrigins ?? [],
              configs,
            ),
          };
        }
        return { ok: true, data: true };
      },
    },
  });

  const root = document.createElement("div");
  document.body.append(root);
  mountBackupSettings(root);
  const statusText = await importFile(root, backup);

  // [P1-1] Cross-profile ignored folder resolved strictly by path -> 99 (私人财务), NOT 12 (开发资料)!
  const scopeSet = rpcCalls.find((r) => r.type === "learning-scope-set");
  expect(scopeSet.ignoredFolderIds).toEqual(["99"]);
  expect(statusText).toContain("1 个排除目录未能按路径唯一匹配");

  // Pinned folder also resolved by path -> 50 (AI 工具).
  const settingsSet = rpcCalls.find((r) => r.type === "settings-set");
  expect(settingsSet.pinnedFolderIds).toEqual(["50"]);

  // [P2-3] Routing restored via ai-save (DeepSeek jev + Ollama embedding; identical text skipped).
  const aiSaves = rpcCalls.filter((r) => r.type === "ai-save");
  expect(aiSaves.map((r) => r.config.capability)).toEqual(["jev", "embedding"]);
  expect(aiSaves[0]!.config).toMatchObject({
    provider: "DeepSeek",
    model: "deepseek-flash",
  });
  expect(aiSaves[1]!.config).toMatchObject({
    provider: "Ollama",
    model: "bge-m3",
    dimensions: 512,
    noAuth: true,
  });
  // Since restored jev (DeepSeek) lacks a credential, recommendation enabled is safely turned off & user warned.
  const recSet = rpcCalls.find((r) => r.type === "recommendation-settings-set");
  expect(recSet.enabled).toBe(false);
  expect(statusText).toContain("恢复 3 项模型路由");
  expect(statusText).toContain("1 项模型路由需补填 API Key");

  // [P2-2] Matching portrait gets modelRevision=1 and immediately participates in currentPortraits()!
  const textCfg = configs.find((c) => c.capability === "text")!;
  const active = await currentPortraits(db, textCfg, [], ["99"]);
  expect(active.get("50")).toContain("自动化与 AI 工具");
  // Stale portrait does NOT falsely participate in recommendations, and buildPortrait does NOT skip it!
  expect(active.has("12")).toBe(false);
  expect(statusText).toContain("生效 1 条目录说明");
  expect(statusText).toContain(
    "1 条目录说明因目录内容或模型变化需在“目录说明”页确认",
  );

  const staleRecord = await db.portraits.get("12");
  expect(staleRecord?.modelRevision).toBe(0);
  expect(staleRecord?.sourceHash).toBe("imported-needs-review");
  const mockTransport = vi.fn(async () => ({
    choices: [
      {
        message: {
          content: JSON.stringify({
            purpose: "新生成开发资料说明",
            includes: [],
            excludes: [],
            distinctions: [],
            needsMore: false,
          }),
        },
        finish_reason: "stop",
      },
    ],
  }));
  const staleInput = await portraitInput(
    unrelatedTarget,
    targetFolders,
    [],
    [],
    1,
    ["99"],
  );
  await buildPortrait(
    db,
    new Providers(mockTransport),
    textCfg,
    staleInput,
    {
      read: async (t) => ({ title: t, text: "", available: false }),
      check: async () => {},
    },
    new AbortController().signal,
  );
  expect(mockTransport).toHaveBeenCalledTimes(1);
  db.close();
});

it("protects local exclusions, active credentialed routes, and valid local portraits when imported data is stale", async () => {
  const db = new Database();
  const toolsTarget: Folder = {
    id: "50",
    parentId: "1",
    title: "AI 工具",
    path: "书签栏 / AI 工具",
    index: 0,
    canAddChildren: true,
    canModifySelf: true,
    revision: 1,
  };
  const secretFolder: Folder = {
    id: "77",
    parentId: "1",
    title: "私密财务",
    path: "书签栏 / 私密财务",
    index: 1,
    canAddChildren: true,
    canModifySelf: true,
    revision: 1,
  };
  const bm: Bookmark = {
    id: "bm-50",
    parentId: "50",
    title: "Playwright",
    url: "https://playwright.dev/",
    index: 0,
  };
  const targetFolders = [toolsTarget, secretFolder];
  await db.folders.bulkPut(targetFolders);
  await db.bookmarks.put(bm);
  await db.meta.put({ key: "treeRevision", value: 1 });

  const localInput = await portraitInput(
    toolsTarget,
    targetFolders,
    [bm],
    [],
    1,
    [secretFolder.id],
  );
  // Seed a newer, valid local portrait that must NOT be overwritten by a stale/older backup portrait.
  await db.portraits.put({
    folderId: "50",
    sourceHash: localInput.sourceHash,
    modelRevision: 1,
    status: "ready",
    step: 1,
    titleCount: 1,
    pagesRead: 0,
    pagesAvailable: 0,
    updatedAt: 9999,
    usage: { requests: 1, measured: 1, input: 100, output: 50 },
    portrait: {
      purpose: "本机最新有效画像",
      includes: ["Playwright"],
      excludes: [],
      distinctions: [],
      needsMore: false,
    },
  });

  // 1. Export from a completely unconfigured profile must NOT emit default placeholder routes.
  const freshExport = buildBackupPayload({
    theme: "light",
    language: "zh-CN",
    entry: { hiddenOrigins: [] },
    recommendation: {
      strategy: "fast",
      excludedOrigins: [],
      ignoredFolderIds: [],
    },
    configs: [
      { ...defaults("jev"), revision: 0, hasCredential: false },
      { ...defaults("text"), revision: 0, hasCredential: false },
      { ...defaults("embedding"), revision: 0, hasCredential: false },
    ],
    folders: targetFolders,
    portraits: [],
  });
  expect(freshExport.routing).toEqual([]);
  expect(freshExport.recommendation.ignoredFolderPaths).toEqual([]);

  const backup = {
    kind: "markperch-backup",
    version: 2,
    exportedAt: 5000,
    theme: "light",
    language: "zh-CN",
    entry: { hiddenOrigins: [], pinnedFolderPaths: [] },
    recommendation: {
      strategy: "fast",
      excludedOrigins: [],
      ignoredFolderPaths: ["书签栏 / 源配置专有目录"],
      unresolvedIgnoredCount: 0,
    },
    routing: [
      {
        capability: "jev",
        provider: defaults("jev").provider,
        protocol: "openai",
        endpoint: defaults("jev").endpoint,
        model: defaults("jev").model,
      },
      {
        capability: "text",
        provider: "Anthropic",
        protocol: "anthropic",
        endpoint: "https://api.anthropic.com/v1",
        model: "claude-sonnet-4-6",
      },
    ],
    portraits: [
      {
        folderPath: "书签栏 / AI 工具",
        sourceHash: "stale-hash",
        updatedAt: 100,
        portrait: {
          purpose: "过期的旧画像",
          includes: [],
          excludes: [],
          distinctions: [],
          needsMore: false,
        },
      },
    ],
  };

  const rpcCalls: any[] = [];
  const workingConfigs: PublicConfig[] = [
    {
      capability: "jev",
      provider: "DeepSeek",
      protocol: "openai",
      endpoint: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      revision: 3,
      hasCredential: true,
    },
    {
      capability: "text",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-5.4-mini",
      revision: 1,
      hasCredential: true,
    },
    { ...defaults("embedding"), revision: 0, hasCredential: false },
  ];
  vi.stubGlobal("chrome", {
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {}, removeListener() {} },
    },
    runtime: {
      sendMessage: async (req: any) => {
        rpcCalls.push(req);
        if (req.type === "learning-scope-get")
          return {
            ok: true,
            data: {
              folders: targetFolders,
              settings: {
                enabled: true,
                excludedOrigins: [],
                ignoredFolderIds: [secretFolder.id],
                revision: 2,
              },
            },
          };
        if (req.type === "settings-get")
          return {
            ok: true,
            data: {
              enabled: true,
              hiddenOrigins: [],
              pinnedFolderIds: [],
              position: { x: 1, y: 0.5 },
            },
          };
        if (req.type === "recommendation-settings-get")
          return {
            ok: true,
            data: {
              enabled: true,
              strategy: "fast",
              excludedOrigins: [],
              ignoredFolderIds: [secretFolder.id],
              revision: 2,
            },
          };
        if (req.type === "ai-get") return { ok: true, data: workingConfigs };
        if (req.type === "backup-apply-portraits") {
          return {
            ok: true,
            data: await applyPortraitsAgainstDb(
              db,
              req.portraits,
              [secretFolder.id],
              [],
              workingConfigs,
            ),
          };
        }
        return { ok: true, data: true };
      },
    },
  });

  const root = document.createElement("div");
  document.body.append(root);
  mountBackupSettings(root);
  const statusText = await importFile(root, backup);

  // A path without a match cannot clear the local exclusion rule.
  expect(rpcCalls.some((r) => r.type === "learning-scope-set")).toBe(false);
  // Neither imported route may overwrite working keys.
  expect(rpcCalls.some((r) => r.type === "ai-save")).toBe(false);
  // Active recommendation enabled state stays true because DeepSeek key was preserved.
  expect(
    rpcCalls.find((r) => r.type === "recommendation-settings-set")?.enabled,
  ).toBe(true);
  // Valid local portrait must NOT be overwritten by the stale imported portrait.
  const storedPortrait = await db.portraits.get("50");
  expect(storedPortrait?.portrait?.purpose).toBe("本机最新有效画像");
  expect(storedPortrait?.modelRevision).toBe(1);
  expect(statusText).toContain("保留了本机 1 条较新且有效的目录说明");
  db.close();
});

it("preserves local exclusions on partial ignored paths and preserves working Vault keys against new configured backups", async () => {
  const db = new Database();
  const credDb = new CredentialDatabase(`backup-vault-${crypto.randomUUID()}`);
  const vault = new Vault(credDb, createWriteCoordinator());
  try {
    // Seed a real encrypted OpenAI API key in Vault for jev.
    await vault.save({
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-5.4-mini",
      secret: "live-openai-secret-token",
      expectedRevision: 0,
    });
    const pubFolder: Folder = {
      id: "10",
      parentId: "1",
      title: "公开工具",
      path: "书签栏 / 公开工具",
      index: 0,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    };
    const privateFolder: Folder = {
      id: "77",
      parentId: "1",
      title: "私人账单",
      path: "书签栏 / 私人账单",
      index: 1,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    };
    const targetFolders = [pubFolder, privateFolder];
    await db.folders.bulkPut(targetFolders);

    // Export a NEW backup whose source had 2 ignoredFolderIds, but only 1 had a known folder path
    // (simulating a missing/orphaned folder ID in source) AND a NEW configured DeepSeek route.
    const partialBackup = buildBackupPayload({
      theme: "light",
      language: "zh-CN",
      entry: { hiddenOrigins: [] },
      recommendation: {
        strategy: "fast",
        excludedOrigins: [],
        ignoredFolderIds: ["src-pub", "src-orphan-no-path"],
      },
      configs: [
        {
          capability: "jev",
          provider: "DeepSeek",
          protocol: "openai",
          endpoint: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
          revision: 2,
          hasCredential: true,
        },
        {
          capability: "embedding",
          provider: "Ollama",
          protocol: "openai",
          endpoint: "http://127.0.0.1:11434/v1",
          model: "bge-m3",
          noAuth: true,
          revision: 1,
          hasCredential: true,
        },
      ],
      folders: [{ ...pubFolder, id: "src-pub" }],
      portraits: [],
    });
    expect(partialBackup.recommendation.ignoredFolderPaths).toEqual([
      "书签栏 / 公开工具",
    ]);
    expect(partialBackup.recommendation.unresolvedIgnoredCount).toBe(1);

    const rpcCalls: any[] = [];
    vi.stubGlobal("chrome", {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener() {}, removeListener() {} },
      },
      runtime: {
        sendMessage: async (req: any) => {
          rpcCalls.push(req);
          if (req.type === "learning-scope-get")
            return {
              ok: true,
              data: {
                folders: targetFolders,
                settings: {
                  enabled: true,
                  excludedOrigins: [],
                  ignoredFolderIds: [privateFolder.id],
                  revision: 3,
                },
              },
            };
          if (req.type === "settings-get")
            return {
              ok: true,
              data: {
                enabled: true,
                hiddenOrigins: [],
                pinnedFolderIds: [],
                position: { x: 1, y: 0.5 },
              },
            };
          if (req.type === "recommendation-settings-get")
            return {
              ok: true,
              data: {
                enabled: true,
                strategy: "fast",
                excludedOrigins: [],
                ignoredFolderIds: [privateFolder.id],
                revision: 3,
              },
            };
          if (req.type === "ai-get")
            return { ok: true, data: await vault.list() };
          if (req.type === "ai-save") {
            await vault.save(req.config);
            return { ok: true, data: await vault.list() };
          }
          return { ok: true, data: true };
        },
      },
    });

    const root = document.createElement("div");
    document.body.append(root);
    mountBackupSettings(root);
    const statusText = await importFile(root, partialBackup);

    // [P1-1] Partial path list must preserve existing local privateFolder (77) AND warn of missing exclusion!
    const scopeSet = rpcCalls.find((r) => r.type === "learning-scope-set");
    expect(scopeSet.ignoredFolderIds).toEqual(["77", "10"]);
    expect(statusText).toContain("1 个排除目录未能按路径唯一匹配");

    // [P1-2] New configured DeepSeek backup must NOT overwrite working OpenAI route or delete its Vault key!
    const activeJev = (await vault.config("jev"))!;
    expect(activeJev.provider).toBe("OpenAI");
    expect(activeJev.model).toBe("gpt-5.4-mini");
    expect(await vault.secret(activeJev)).toBe("live-openai-secret-token");
    // Unconfigured embedding WAS safely restored without affecting working jev!
    expect((await vault.config("embedding"))?.provider).toBe("Ollama");
    // AI recommendation remains enabled because the working OpenAI key was preserved!
    expect(
      rpcCalls.find((r) => r.type === "recommendation-settings-set")?.enabled,
    ).toBe(true);
    expect(statusText).toContain("保留了本机 1 项已配置凭据的模型路由");
  } finally {
    db.close();
    credDb.close();
    await credDb.delete();
  }
});

function backupWithExclusions(excludedOrigins: unknown) {
  return {
    kind: "markperch-backup",
    version: 2,
    exportedAt: 1,
    entry: { hiddenOrigins: [], pinnedFolderPaths: [] },
    recommendation: {
      strategy: "fast",
      ignoredFolderPaths: [],
      unresolvedIgnoredCount: 0,
      excludedOrigins,
    },
  };
}

it.each([
  ["empty exclusions", { excludedOrigins: [] }, ["https://private.example"]],
  [
    "valid exclusions",
    { excludedOrigins: ["https://other.example/page"] },
    ["https://private.example", "https://other.example"],
  ],
])(
  "preserves local AI exclusions when a backup has %s",
  async (_, recommendation, expected) => {
    const settings = {
      enabled: true,
      excludedOrigins: ["https://private.example"],
      ignoredFolderIds: ["private-folder"],
      revision: 4,
    };
    const sendMessage = vi.fn(async (request: { type: string }) => ({
      ok: true,
      data:
        request.type === "learning-scope-get"
          ? { folders: [], settings }
          : request.type === "recommendation-settings-get"
            ? settings
            : request.type === "ai-get"
              ? [{ ...defaults("jev"), hasCredential: true }]
              : request.type === "settings-get"
                ? { enabled: true, hiddenOrigins: [] }
                : true,
    }));
    vi.stubGlobal("chrome", {
      storage: { local: { set: vi.fn(async () => {}) } },
      runtime: { sendMessage },
    });
    mountBackupSettings(document.body);
    await importFile(
      document.body,
      backupWithExclusions(recommendation.excludedOrigins),
    );
    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "learning-scope-set" }),
    );
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "recommendation-settings-set",
        expectedRevision: 4,
        enabled: true,
        excludedOrigins: expected,
      }),
    );
  },
);

it("checks the selected backup size before reading the file", async () => {
  mountBackupSettings(document.body);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const read = vi.fn();
  Object.defineProperty(input, "files", {
    value: [{ size: 20_000_000, text: read }],
  });
  input.dispatchEvent(new Event("change"));
  expect(document.querySelector('[role="status"]')?.textContent).toBe(
    "备份文件过大",
  );
  expect(read).not.toHaveBeenCalled();
});

it.each([
  { label: "missing exclusions", payload: backupWithExclusions(undefined) },
  { label: "non-list exclusions", payload: backupWithExclusions(null) },
  {
    label: "non-string exclusions",
    payload: backupWithExclusions(["https://valid.example", 42]),
  },
  {
    label: "unsupported origins",
    payload: backupWithExclusions(["file:///tmp/private"]),
  },
  { label: "version 1", payload: { ...backupWithExclusions([]), version: 1 } },
])("rejects $label before writing anything", async ({ payload }) => {
  const set = vi.fn();
  const sendMessage = vi.fn();
  vi.stubGlobal("chrome", {
    storage: { local: { set } },
    runtime: { sendMessage },
  });
  mountBackupSettings(document.body);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", {
    value: [
      {
        text: async () => JSON.stringify(payload),
      },
    ],
  });
  input.dispatchEvent(new Event("change"));
  await vi.waitFor(() =>
    expect(document.querySelector('[role="status"]')?.textContent).toMatch(
      /格式无效|不支持/,
    ),
  );
  expect(set).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
});

it("rejects an over-limit merged exclusion list before importing settings", async () => {
  const set = vi.fn();
  const sendMessage = vi.fn(async () => ({
    ok: true,
    data: {
      folders: [],
      settings: {
        enabled: true,
        revision: 1,
        excludedOrigins: Array.from(
          { length: 500 },
          (_, i) => `https://local-${i}.example`,
        ),
      },
    },
  }));
  vi.stubGlobal("chrome", {
    storage: { local: { set } },
    runtime: { sendMessage },
  });
  mountBackupSettings(document.body);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", {
    value: [
      {
        text: async () =>
          JSON.stringify(backupWithExclusions(["https://imported.example"])),
      },
    ],
  });
  input.dispatchEvent(new Event("change"));
  await vi.waitFor(() =>
    expect(document.querySelector('[role="status"]')?.textContent).toContain(
      "超过 500 个",
    ),
  );
  expect(set).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
    type: "learning-scope-get",
  });
});

it("imports legacy v2 backup payloads missing Wave 0 optional preferences without failing", async () => {
  const sendMessage = vi.fn(async (request: { type: string }) => ({
    ok: true,
    data:
      request.type === "learning-scope-get"
        ? {
            folders: [],
            settings: { enabled: true, excludedOrigins: [], revision: 1 },
          }
        : request.type === "recommendation-settings-get"
          ? { enabled: true, excludedOrigins: [], revision: 1 }
          : request.type === "ai-get"
            ? [{ ...defaults("jev"), hasCredential: true }]
            : request.type === "settings-get"
              ? { enabled: true, hiddenOrigins: [] }
              : true,
  }));
  vi.stubGlobal("chrome", {
    storage: { local: { set: vi.fn(async () => {}) } },
    runtime: { sendMessage },
  });
  mountBackupSettings(document.body);
  const statusText = await importFile(
    document.body,
    backupWithExclusions(["https://legacy.example"]),
  );
  expect(statusText).toContain("已导入备份");
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "settings-set",
      autoCloseAfterSave: true,
    }),
  );
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "recommendation-settings-set",
      excludedOrigins: ["https://legacy.example"],
      portraitFreshness: "soft",
      semanticSkipFolderLimit: 32,
      semanticTimeoutMs: 800,
    }),
  );
});

it("exports backup via backup-export-snapshot RPC and imports all 4 Wave 0 preferences with backup-apply-portraits order", async () => {
  const folder: Folder = {
    id: "f-dev",
    parentId: "1",
    title: "工程",
    path: "书签栏 / 工程",
    index: 0,
    canAddChildren: true,
    canModifySelf: true,
    revision: 1,
  };
  const calls: any[] = [];
  let exportedBlob: Blob | undefined;
  const createObjectURL = vi.fn((blob: Blob) => {
    exportedBlob = blob;
    return "blob:markperch-test";
  });
  const revokeObjectURL = vi.fn();
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  const origCreateElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    const el = origCreateElement(tag);
    if (tag === "a") {
      vi.spyOn(el as HTMLAnchorElement, "click").mockImplementation(() => {});
    }
    return el;
  }) as typeof document.createElement);

  vi.stubGlobal("chrome", {
    storage: {
      local: { get: async () => ({}), set: vi.fn(async () => {}) },
      onChanged: { addListener() {}, removeListener() {} },
    },
    runtime: {
      sendMessage: async (req: any) => {
        calls.push(req);
        if (req.type === "settings-get")
          return {
            ok: true,
            data: {
              enabled: true,
              hiddenOrigins: [],
              pinnedFolderIds: [folder.id],
              autoCloseAfterSave: false,
            },
          };
        if (req.type === "recommendation-settings-get")
          return {
            ok: true,
            data: {
              enabled: true,
              strategy: "thorough",
              excludedOrigins: ["https://skip.example"],
              ignoredFolderIds: [],
              portraitFreshness: "strict",
              semanticSkipFolderLimit: 80,
              semanticTimeoutMs: 1500,
              revision: 5,
            },
          };
        if (req.type === "learning-scope-get")
          return {
            ok: true,
            data: {
              folders: [folder],
              settings: {
                enabled: true,
                excludedOrigins: [],
                ignoredFolderIds: [],
                revision: 2,
              },
            },
          };
        if (req.type === "ai-get")
          return {
            ok: true,
            data: [{ ...defaults("jev"), hasCredential: true }],
          };
        if (req.type === "backup-export-snapshot")
          return {
            ok: true,
            data: {
              folders: [folder],
              portraits: [
                {
                  folderId: folder.id,
                  sourceHash: "hash-dev",
                  modelRevision: 1,
                  status: "ready",
                  step: 1,
                  titleCount: 2,
                  pagesRead: 0,
                  pagesAvailable: 0,
                  updatedAt: 500,
                  usage: { requests: 0, measured: 0, input: 0, output: 0 },
                  portrait: {
                    purpose: "软件工程与文档",
                    includes: ["TypeScript"],
                    excludes: [],
                    distinctions: [],
                    needsMore: false,
                  },
                },
              ],
            },
          };
        if (req.type === "backup-apply-portraits")
          return {
            ok: true,
            data: {
              activePortraits: 1,
              portraitsNeedingReview: 0,
              preservedPortraits: 0,
              unresolvedPaths: [],
            },
          };
        return { ok: true, data: true };
      },
    },
  });

  try {
    const root = document.createElement("div");
    document.body.append(root);
    mountBackupSettings(root);

    const exportBtn = root.querySelectorAll<HTMLButtonElement>("button")[0]!;
    exportBtn.click();
    await vi.waitFor(() => expect(exportedBlob).toBeDefined());
    expect(calls.some((c) => c.type === "backup-export-snapshot")).toBe(true);
    const exportedJson = JSON.parse(await exportedBlob!.text());
    expect(exportedJson.entry.autoCloseAfterSave).toBe(false);
    expect(exportedJson.recommendation).toMatchObject({
      portraitFreshness: "strict",
      semanticSkipFolderLimit: 80,
      semanticTimeoutMs: 1500,
    });
    expect(exportedJson.portraits).toHaveLength(1);

    calls.length = 0;
    const statusText = await importFile(root, exportedJson);
    expect(statusText).toContain("生效 1 条目录说明");
    expect(calls.find((c) => c.type === "settings-set")).toMatchObject({
      autoCloseAfterSave: false,
    });
    expect(
      calls.find((c) => c.type === "recommendation-settings-set"),
    ).toMatchObject({
      strategy: "thorough",
      portraitFreshness: "strict",
      semanticSkipFolderLimit: 80,
      semanticTimeoutMs: 1500,
    });
    const recIdx = calls.findIndex(
      (c) => c.type === "recommendation-settings-set",
    );
    const applyIdx = calls.findIndex(
      (c) => c.type === "backup-apply-portraits",
    );
    expect(recIdx).toBeGreaterThan(-1);
    expect(applyIdx).toBeGreaterThan(recIdx);
  } finally {
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    vi.restoreAllMocks();
  }
});
