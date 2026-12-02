import { expect, it } from "vitest";
import {
  assertBackupContainsNoSecrets,
  buildBackupPayload,
  parseBackupPayload,
  resolveUniqueFoldersByPath,
  resolveUniquePortraitTargets,
} from "../../src/settings/backup";
import { cleanBookmarkTitle } from "../../src/ui/panel";
import { portraitPrompt } from "../../src/portraits/model";
import type { PublicConfig } from "../../src/providers/config";
import type { PortraitRecord } from "../../src/portraits/store";

it("exports and parses a credential-free backup payload and guarantees zero secret fields", () => {
  const configs: PublicConfig[] = [
    {
      capability: "jev",
      provider: "OpenAI",
      protocol: "openai",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-6-luna",
      revision: 3,
      hasCredential: true,
      profileId: "profile-secret-ref",
    },
    {
      capability: "embedding",
      provider: "Ollama",
      protocol: "openai",
      endpoint: "http://localhost:11434/v1",
      model: "bge-m3",
      dimensions: 1024,
      noAuth: true,
      revision: 1,
      hasCredential: true,
    },
  ];
  const portraits: PortraitRecord[] = [
    {
      folderId: "f1",
      sourceHash: "hash-1",
      neighborHash: "nhash-1",
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: 5,
      pagesRead: 3,
      pagesAvailable: 2,
      updatedAt: 1700000000000,
      usage: { requests: 1, measured: 1, input: 100, output: 50 },
      portrait: {
        purpose: "前端调试工具与文档",
        includes: ["DevTools", "性能分析"],
        excludes: [],
        distinctions: ["不含后端运维"],
        needsMore: false,
      },
    },
    {
      folderId: "f2",
      sourceHash: "hash-2",
      modelRevision: 1,
      status: "error",
      step: 1,
      titleCount: 2,
      pagesRead: 0,
      pagesAvailable: 0,
      updatedAt: 1700000000000,
      usage: { requests: 1, measured: 0, input: 0, output: 0 },
    },
  ];
  const exported = buildBackupPayload({
    theme: "dark",
    language: "en",
    entry: {
      hiddenOrigins: ["https://mail.example"],
      pinnedFolderIds: ["f1"],
    },
    recommendation: {
      strategy: "thorough",
      excludedOrigins: ["https://bank.example"],
      ignoredFolderIds: ["f-ignored"],
    },
    configs,
    folders: [
      {
        id: "f1",
        parentId: "1",
        title: "调试工具",
        path: "开发 / 调试工具",
        index: 0,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
      {
        id: "f-ignored",
        parentId: "1",
        title: "私人财务",
        path: "书签栏 / 私人财务",
        index: 1,
        canAddChildren: true,
        canModifySelf: true,
        revision: 1,
      },
    ],
    portraits,
  });

  const serialized = JSON.stringify(exported);
  expect(serialized).not.toContain("profile-secret-ref");
  expect(serialized).not.toContain("hasCredential");
  expect(exported.portraits).toHaveLength(1);
  expect(exported.portraits[0]!.folderPath).toBe("开发 / 调试工具");
  expect(exported.portraits[0]!.neighborHash).toBe("nhash-1");
  expect(exported.version).toBe(2);
  expect(exported.entry).not.toHaveProperty("pinnedFolderIds");
  expect(exported.entry.pinnedFolderPaths).toEqual(["开发 / 调试工具"]);
  expect(exported.recommendation).not.toHaveProperty("ignoredFolderIds");
  expect(exported.recommendation.unresolvedIgnoredCount).toBe(0);
  expect(exported.portraits[0]).not.toHaveProperty("folderId");
  expect(exported.recommendation.ignoredFolderPaths).toEqual([
    "书签栏 / 私人财务",
  ]);

  const reparsed = parseBackupPayload(serialized);
  expect(reparsed).toEqual(exported);

  expect(() =>
    assertBackupContainsNoSecrets({
      kind: "markperch-backup",
      nested: { secret: "sk-live" },
    }),
  ).toThrow(/secret/);
  expect(() =>
    parseBackupPayload(
      JSON.stringify({
        ...exported,
        routing: [{ ...exported.routing[0], apiKey: "sk-leaked" }],
      }),
    ),
  ).toThrow(/apiKey/);
});

it("cleans noisy browser tab titles locally without network calls", () => {
  expect(cleanBookmarkTitle("(3) Pull Requests · org/repo - GitHub")).toBe(
    "Pull Requests · org/repo",
  );
  expect(
    cleanBookmarkTitle("GitHub - vercel/next.js: The React Framework"),
  ).toBe("vercel/next.js — The React Framework");
  expect(cleanBookmarkTitle("Vite Build Guide | Vite")).toBe(
    "Vite Build Guide",
  );
  expect(cleanBookmarkTitle("Short")).toBe("Short");
});

it("adapts folder portrait prompt language to the active UI language", () => {
  const input = {
    folder: {
      id: "f1",
      parentId: "1",
      title: "Tools",
      path: "Dev / Tools",
      index: 0,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    },
    titles: [
      {
        id: "b1",
        parentId: "f1",
        index: 0,
        title: "Vite",
        url: "https://vite.dev",
      },
    ],
    neighbors: [],
    sourceHash: "h",
  };
  expect(portraitPrompt(input, [], undefined, "zh-CN")).toContain(
    "Use Chinese descriptions",
  );
  expect(portraitPrompt(input, [], undefined, "en")).toContain(
    "Use concise English descriptions",
  );
});

it("resolves imported folders strictly by unique path across profiles and never collides on raw IDs", () => {
  const targetFolders = [
    {
      id: "12",
      parentId: "1",
      title: "无关目录",
      path: "书签栏 / 无关目录",
      index: 0,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    },
    {
      id: "99",
      parentId: "1",
      title: "私人财务",
      path: "书签栏 / 私人财务",
      index: 1,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    },
    {
      id: "dup-a",
      parentId: "1",
      title: "同名目录",
      path: "书签栏 / 同名目录",
      index: 2,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    },
    {
      id: "dup-b",
      parentId: "1",
      title: "同名目录",
      path: "书签栏 / 同名目录",
      index: 3,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    },
  ];
  const resolved = resolveUniqueFoldersByPath(targetFolders, [
    "书签栏 / 私人财务",
    "书签栏 / 同名目录",
    "书签栏 / 不存在",
  ]);
  expect(resolved.matchedIds).toEqual(["99"]);
  expect(resolved.unresolvedPaths).toEqual([
    "书签栏 / 同名目录",
    "书签栏 / 不存在",
  ]);

  const portraitRes = resolveUniquePortraitTargets(targetFolders, [
    {
      folderPath: "书签栏 / 私人财务",
      sourceHash: "h1",
      portrait: {
        purpose: "个人账单",
        includes: [],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
      updatedAt: 1,
    },
    {
      folderPath: "书签栏 / 同名目录",
      sourceHash: "h2",
      portrait: {
        purpose: "歧义路径",
        includes: [],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
      updatedAt: 1,
    },
  ]);
  expect(portraitRes.matched.map((m) => m.folder.id)).toEqual(["99"]);
  expect(portraitRes.unresolvedPaths).toEqual(["书签栏 / 同名目录"]);
});

it("exports, parses, defaults, and validates the four optional Wave 0 preference fields", () => {
  const exported = buildBackupPayload({
    theme: "light",
    language: "zh-CN",
    entry: {
      hiddenOrigins: [],
      pinnedFolderIds: [],
      autoCloseAfterSave: false,
    },
    recommendation: {
      strategy: "fast",
      excludedOrigins: [],
      ignoredFolderIds: [],
      portraitFreshness: "strict",
      semanticSkipFolderLimit: 64,
      semanticTimeoutMs: 1200,
    },
    configs: [],
    folders: [],
    portraits: [],
  });
  expect(exported.entry.autoCloseAfterSave).toBe(false);
  expect(exported.recommendation.portraitFreshness).toBe("strict");
  expect(exported.recommendation.semanticSkipFolderLimit).toBe(64);
  expect(exported.recommendation.semanticTimeoutMs).toBe(1200);
  expect(parseBackupPayload(JSON.stringify(exported))).toEqual(exported);

  const legacyV2 = {
    kind: "markperch-backup",
    version: 2,
    exportedAt: 1700000000000,
    theme: "dark",
    language: "en",
    entry: {
      hiddenOrigins: [],
      pinnedFolderPaths: [],
    },
    recommendation: {
      strategy: "fast",
      excludedOrigins: [],
      ignoredFolderPaths: [],
      unresolvedIgnoredCount: 0,
    },
    routing: [],
    portraits: [],
  };
  const parsedLegacy = parseBackupPayload(JSON.stringify(legacyV2));
  expect(parsedLegacy.entry.autoCloseAfterSave).toBe(true);
  expect(parsedLegacy.recommendation.portraitFreshness).toBe("soft");
  expect(parsedLegacy.recommendation.semanticSkipFolderLimit).toBe(32);
  expect(parsedLegacy.recommendation.semanticTimeoutMs).toBe(800);

  for (const mutation of [
    (p: typeof legacyV2) => ({
      ...p,
      entry: { ...p.entry, autoCloseAfterSave: "yes" },
    }),
    (p: typeof legacyV2) => ({
      ...p,
      recommendation: { ...p.recommendation, portraitFreshness: "hard" },
    }),
    (p: typeof legacyV2) => ({
      ...p,
      recommendation: { ...p.recommendation, semanticSkipFolderLimit: -1 },
    }),
    (p: typeof legacyV2) => ({
      ...p,
      recommendation: { ...p.recommendation, semanticSkipFolderLimit: 351 },
    }),
    (p: typeof legacyV2) => ({
      ...p,
      recommendation: { ...p.recommendation, semanticSkipFolderLimit: 32.5 },
    }),
    (p: typeof legacyV2) => ({
      ...p,
      recommendation: { ...p.recommendation, semanticTimeoutMs: 99 },
    }),
    (p: typeof legacyV2) => ({
      ...p,
      recommendation: { ...p.recommendation, semanticTimeoutMs: 5001 },
    }),
    (p: typeof legacyV2) => ({
      ...p,
      recommendation: { ...p.recommendation, semanticTimeoutMs: 800.5 },
    }),
  ]) {
    expect(() =>
      parseBackupPayload(JSON.stringify(mutation(legacyV2))),
    ).toThrow("备份文件格式无效");
  }
});

it("excludes ignored and orphaned portraits from export, normalizes routing endpoints and hiddenOrigins, and blocks ciphertext", () => {
  const folders = [
    {
      id: "visible",
      parentId: "1",
      title: "公开",
      path: "书签栏 / 公开",
      index: 0,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    },
    {
      id: "private",
      parentId: "1",
      title: "私密",
      path: "书签栏 / 私密",
      index: 1,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    },
    {
      id: "private-child",
      parentId: "private",
      title: "子目录",
      path: "书签栏 / 私密 / 子目录",
      index: 0,
      canAddChildren: true,
      canModifySelf: true,
      revision: 1,
    },
  ];
  const mkPortrait = (folderId: string, purpose: string): PortraitRecord => ({
    folderId,
    sourceHash: `h-${folderId}`,
    modelRevision: 1,
    status: "ready",
    step: 1,
    titleCount: 2,
    pagesRead: 0,
    pagesAvailable: 0,
    updatedAt: 100,
    usage: { requests: 1, measured: 1, input: 10, output: 5 },
    portrait: {
      purpose,
      includes: [],
      excludes: [],
      distinctions: [],
      needsMore: false,
    },
  });

  const exported = buildBackupPayload({
    theme: "light",
    language: "zh-CN",
    entry: { hiddenOrigins: ["https://mail.example"], pinnedFolderIds: [] },
    recommendation: {
      strategy: "fast",
      excludedOrigins: [],
      ignoredFolderIds: ["private"],
    },
    configs: [],
    folders,
    portraits: [
      mkPortrait("visible", "可见用途"),
      mkPortrait("private", "私密父目录"),
      mkPortrait("private-child", "私密子目录"),
      mkPortrait("deleted-folder", "已删除孤儿"),
    ],
  });
  expect(exported.portraits.map((p) => p.folderPath)).toEqual([
    "书签栏 / 公开",
  ]);

  // Trailing slash on endpoint is normalized and empty folderPath portraits are dropped.
  const parsed = parseBackupPayload(
    JSON.stringify({
      ...exported,
      entry: {
        ...exported.entry,
        hiddenOrigins: ["https://Mail.Example/path?q=1"],
      },
      routing: [
        {
          capability: "jev",
          provider: "OpenAI",
          protocol: "openai",
          endpoint: "https://api.openai.com/v1/",
          model: "gpt-4.1",
        },
      ],
      portraits: [
        ...exported.portraits,
        {
          folderPath: "",
          sourceHash: "orphan",
          portrait: exported.portraits[0]!.portrait,
          updatedAt: 100,
        },
      ],
    }),
  );
  expect(parsed.entry.hiddenOrigins).toEqual(["https://mail.example"]);
  expect(parsed.routing[0]!.endpoint).toBe("https://api.openai.com/v1");
  expect(parsed.portraits).toHaveLength(1);

  // Invalid hiddenOrigins and forbidden ciphertext keys are rejected.
  expect(() =>
    parseBackupPayload(
      JSON.stringify({
        ...exported,
        entry: { ...exported.entry, hiddenOrigins: ["javascript:alert(1)"] },
      }),
    ),
  ).toThrow();
  expect(() =>
    assertBackupContainsNoSecrets({ nested: { ciphertext: "abc" } }),
  ).toThrow(/ciphertext/);
});
