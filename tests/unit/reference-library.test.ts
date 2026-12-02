import { expect, it, vi } from "vitest";
import * as evidencePacking from "../../src/recommendation/evidence-packing";
import {
  createReferenceLibrary,
  referenceCriterion,
  referenceProject,
  type ReferenceRecord,
} from "../../src/recommendation/reference-library";
const folders = [
  { id: "drawing", path: "开发 / 图表资源" },
  { id: "dashboard", path: "数据库 / 数据看板" },
];
const page = {
  title: "图表绘制工具",
  description: "编辑与绘制图表",
  headings: [],
  text: "",
};
const records: ReferenceRecord[] = [
  {
    id: "editor",
    folderId: "drawing",
    project: "editor-project",
    title: "图表绘制工具和编辑器",
  },
  {
    id: "editor-duplicate",
    folderId: "drawing",
    project: "editor-project",
    title: "图表绘制工具 文档",
  },
  {
    id: "chart",
    folderId: "drawing",
    project: "chart-project",
    title: "图表绘制图表编辑",
  },
  {
    id: "knowledge",
    folderId: "drawing",
    project: "knowledge-project",
    title: "设计知识与艺术学习资料",
  },
  {
    id: "superset",
    folderId: "dashboard",
    project: "superset-project",
    title: "数据库查询与数据分析看板",
  },
];
it("keeps nearest examples and a different existing use, with independent project provenance", () => {
  const lib = createReferenceLibrary(folders, records, [], { cohort: "c" });
  const selected = lib.select(["drawing"], page)[0]!;
  expect(selected.projects).toBe(3);
  expect(
    selected.selected.filter((r) => r.selection === "nearest"),
  ).toHaveLength(2);
  expect(selected.selected.find((r) => r.selection === "coverage")?.id).toBe(
    "knowledge",
  );
  expect(new Set(selected.selected.map((r) => r.project)).size).toBe(3);
  expect(
    selected.selected.every(
      (r) => r.source === "bookmark-title" && r.excerpt === "",
    ),
  ).toBe(true);
});
it("uses only matching training cache and never uses query-only or foreign-cohort text", () => {
  const snippets = [
    {
      id: "editor",
      project: "editor-project",
      cohort: "c",
      role: "query" as const,
      description: "query-secret",
      text: "",
    },
    {
      id: "chart",
      project: "chart-project",
      cohort: "other",
      role: "training" as const,
      description: "foreign-secret",
      text: "",
    },
    {
      id: "knowledge",
      project: "wrong-project",
      cohort: "c",
      role: "training" as const,
      description: "wrong-secret",
      text: "",
    },
    {
      id: "superset",
      project: "superset-project",
      cohort: "c",
      role: "training" as const,
      description: "按数据库查询制作分析看板",
      text: "",
    },
  ];
  const lib = createReferenceLibrary(folders, records, snippets, {
    cohort: "c",
  });
  expect(lib.inventory.described).toBe(1);
  const output = lib.select(["drawing", "dashboard"], page);
  expect(JSON.stringify(output)).not.toMatch(
    /query-secret|foreign-secret|wrong-secret/,
  );
  expect(output[1]!.selected[0]?.source).toBe("cached-description");
});
it("blocks entire held-out projects during construction and the current project during selection", () => {
  const lib = createReferenceLibrary(folders, records, [], {
    cohort: "c",
    excludedProjects: new Set(["editor-project"]),
  });
  const selected = lib.select(
    ["drawing"],
    page,
    new Set(["chart-project"]),
  )[0]!;
  expect(selected.projects).toBe(1);
  expect(selected.selected.map((r) => r.id)).toEqual(["knowledge"]);
});
it("preserves exact filing paths without inventing exclusions or exporting identities", () => {
  const lib = createReferenceLibrary(folders, records, [], { cohort: "c" });
  const reference = lib.select(["drawing"], page)[0]!;
  const data = JSON.parse(referenceCriterion(reference, "推测的目录用途"));
  expect(data.path).toBe(folders[0]!.path);
  expect(data.purposeSource).toBe("unverified model interpretation");
  expect(data.excludes).toBeUndefined();
  expect(JSON.stringify(data)).not.toContain("editor-project");
  expect(data.historicalExamples[0].id).toBeUndefined();
  expect(data.historicalExamples[0].project).toBeUndefined();
  expect(
    JSON.parse(referenceCriterion({ ...reference, describedProjects: 100 }))
      .evidence,
  ).toBe("titles-only");
});
it("retains explicit multiple filing labels while rejecting conflicting identities and duplicates", () => {
  expect(
    createReferenceLibrary(
      folders,
      [records[0]!, { ...records[0]!, folderId: "dashboard" }],
      [],
      { cohort: "c" },
    ).inventory.records,
  ).toBe(2);
  expect(() =>
    createReferenceLibrary(folders, [records[0]!, records[0]!], [], {
      cohort: "c",
    }),
  ).toThrow();
  expect(() =>
    createReferenceLibrary(
      folders,
      [
        records[0]!,
        { ...records[0]!, folderId: "dashboard", project: "wrong" },
      ],
      [],
      { cohort: "c" },
    ),
  ).toThrow();
  expect(() =>
    createReferenceLibrary(folders, [{ ...records[0]!, project: "" }], [], {
      cohort: "c",
    }),
  ).toThrow();
});
it("reports missing evidence and validates candidate identities", () => {
  const lib = createReferenceLibrary(folders, [], [], { cohort: "c" });
  expect(
    JSON.parse(referenceCriterion(lib.select(["drawing"], page)[0]!)).evidence,
  ).toBe("no-examples");
  expect(() => lib.select(["unknown"], page)).toThrow();
  expect(() => lib.select(["drawing", "drawing"], page)).toThrow();
});
it("canonicalizes repository variants and tracking without creating hostname categories", () => {
  expect(
    referenceProject("https://github.com/owner/repo/tree/main?utm_source=x"),
  ).toBe(referenceProject("https://github.com/owner/repo#readme"));
  expect(referenceProject("https://site.test/a?utm_source=x#part")).toBe(
    "https://site.test/a",
  );
  expect(referenceProject("https://site.test/a")).not.toBe(
    referenceProject("https://site.test/b"),
  );
  expect(referenceProject("https://site.test/a?item=2")).not.toBe(
    referenceProject("https://site.test/a?item=1"),
  );
  expect(referenceProject("https://username:password@site.test/")).toBeNull();
});

it("retains multiple existing uses when the query has no lexical match", () => {
  const library = createReferenceLibrary(folders, records, [], { cohort: "c" });
  const selected = library.select(["drawing"], {
    title: "Untranslated product brand",
    description: "",
    headings: [],
    text: "",
  })[0]!;
  expect(selected.selected).toHaveLength(3);
  expect(selected.selected.every((e) => e.selection === "coverage")).toBe(true);
  expect(new Set(selected.selected.map((e) => e.project)).size).toBe(3);
});

it("preserves available body facts alongside a generic description in the provider projection", () => {
  const library = createReferenceLibrary(
    folders,
    records,
    [
      {
        id: "superset",
        project: "superset-project",
        cohort: "c",
        role: "training",
        description: "Data visualization platform.",
        text: "It supports database connections and SQL queries for business intelligence dashboards.",
      },
    ],
    { cohort: "c" },
  );
  const evidence = library.select(["dashboard"], page)[0]!;
  const example = JSON.parse(referenceCriterion(evidence))
    .historicalExamples[0];
  expect(example.excerpt).toContain("Data visualization platform");
  expect(example.excerpt).toContain("SQL queries");
  expect(example.source).toBe("cached-description-and-body");
  expect(example.excerpt.length).toBeLessThanOrEqual(260);
});

it("ranks Chinese folders via English historical bookmark titles with zero network calls", () => {
  const bilingualFolders = [
    { id: "auto", path: "书签栏 / 开发 / 浏览器自动化" },
    { id: "bi", path: "书签栏 / 数据 / 商业看板" },
  ];
  const bilingualRecords: ReferenceRecord[] = [
    {
      id: "pw",
      folderId: "auto",
      project: "github:microsoft/playwright",
      title: "Playwright - Fast and reliable end-to-end browser testing",
    },
    {
      id: "pup",
      folderId: "auto",
      project: "github:puppeteer/puppeteer",
      title: "Puppeteer Headless Chrome Node.js API",
    },
    {
      id: "sup",
      folderId: "bi",
      project: "github:apache/superset",
      title: "Apache Superset Data Exploration and BI Dashboards",
    },
  ];
  const lib = createReferenceLibrary(bilingualFolders, bilingualRecords, [], {
    cohort: "c",
  });
  const ranked = lib.rankFolders(
    {
      title: "Headless Chromium End-to-End Test Runner",
      description: "Automated browser testing built on Playwright",
      headings: ["E2E Testing"],
      tags: ["playwright", "browser"],
      text: "",
    },
    5,
  );
  expect(ranked[0]).toBe("auto");
  // Excluding the matching project suppresses self-leakage cleanly.
  expect(
    lib.rankFolders(
      {
        title: "Apache Superset",
        description: "BI Dashboards",
        headings: [],
        text: "",
      },
      5,
      new Set(["github:apache/superset"]),
    ),
  ).toEqual([]);
});

it("reuses a precomputed PackedPage across rankFolders and select without redundant packPage calls", () => {
  const lib = createReferenceLibrary(folders, records, [], { cohort: "c" });
  const prepacked = evidencePacking.packPage(page);
  const packSpy = vi.spyOn(evidencePacking, "packPage");
  try {
    const ranked = lib.rankFolders(page, 5, new Set(), prepacked);
    const selected = lib.select(["drawing"], page, new Set(), prepacked);
    expect(packSpy).not.toHaveBeenCalled();
    expect(ranked).toEqual(lib.rankFolders(page, 5));
    expect(selected).toEqual(lib.select(["drawing"], page));
  } finally {
    packSpy.mockRestore();
  }
});

it("strips expanded tracking parameters and filters shared TOPIC_STOPWORDS", () => {
  expect(
    referenceProject(
      "https://site.test/doc?b=2&spm=1001.2014&vd_source=abc&gbraid=xyz&igshid=123&a=1#frag",
    ),
  ).toBe("https://site.test/doc?a=1&b=2");
  const stopLib = createReferenceLibrary(
    folders,
    [
      {
        id: "stop-only",
        folderId: "drawing",
        project: "stop-project",
        title: "AI LLM 工具 文档 指南",
      },
    ],
    [],
    { cohort: "c" },
  );
  expect(
    stopLib.rankFolders({
      title: "AI LLM 工具 文档",
      description: "开源 免费 指南",
      headings: [],
      text: "",
    }),
  ).toEqual([]);
});

it("ranks empty folders by folder-name TF-IDF, exact leaf matches, and contiguous CJK compounds", () => {
  const emptyFolders = [
    { id: "pinecone", path: "书签栏 / 数据库 / 向量数据库 / Pinecone" },
    { id: "faka", path: "书签栏 / 好玩的项目 / 发卡系统" },
    { id: "avatar", path: "书签栏 / AI / AI视频 / 数字人" },
    { id: "subtitles", path: "书签栏 / 视频 / 字幕" },
    { id: "mac-ftp", path: "书签栏 / mac / macFTP工具" },
    { id: "go-lang", path: "书签栏 / 编程语言 / go" },
  ];
  const lib = createReferenceLibrary(emptyFolders, [], [], { cohort: "empty" });
  expect(
    lib.rankFolders({
      title: "ForkLift 4 - Dual Pane File Manager and FTP Client for macOS",
      description: "Fast SFTP and FTP client for Mac.",
      headings: [],
      text: "",
    })[0],
  ).toBe("mac-ftp");
  expect(
    lib.rankFolders({
      title: "The trusted AI knowledge company | Pinecone",
      description: "Vector database platform",
      headings: [],
      text: "Long unrelated boilerplate ".repeat(30),
    })[0],
  ).toBe("pinecone");
  expect(
    lib.rankFolders({
      title: "个人发卡源码与二次元发卡系统",
      description: "",
      headings: [],
      text: "",
    })[0],
  ).toBe("faka");
  expect(
    lib.rankFolders({
      title: "一站式AI数字人视频合成系统",
      description: "",
      headings: [],
      text: "",
    })[0],
  ).toBe("avatar");
  expect(
    lib.rankFolders({
      title: "给视频加上好看的双语字幕教程",
      description: "",
      headings: [],
      text: "",
    })[0],
  ).toBe("subtitles");
  // Short 2-char ASCII leaf "go" must not false-match "google".
  expect(
    lib.rankFolders({
      title: "Google Cloud Platform Console",
      description: "",
      headings: [],
      text: "",
    }),
  ).not.toContain("go-lang");
});
