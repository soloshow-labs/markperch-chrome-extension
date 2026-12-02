import { it, expect, vi } from "vitest";
import { Database, usageSummary } from "../../src/storage/database";
import { Providers } from "../../src/providers/client";
import { defaults, ServiceError } from "../../src/providers/config";
import { createTransport } from "../../src/providers/transport";
import { CredentialDatabase, Vault } from "../../src/credentials/vault";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
import {
  representatives,
  portraitInput,
  publicURL,
  computeStructuralHash,
} from "../../src/portraits/evidence";
import {
  parsePortrait,
  portraitPrompt,
  portraitSystemPrompt,
  portraitDataPrompt,
  portraitText,
  type Portrait,
} from "../../src/portraits/model";
import { buildPortrait } from "../../src/portraits/builder";
import {
  currentPortraits,
  currentPortraitPurposes,
  currentPortraitDetails,
  resolveCurrentPortraits,
  resolvePortraitModelConfig,
  portraitModelRevision,
  isPortraitSoftStale,
  type PortraitRecord,
} from "../../src/portraits/store";
import type { Folder, Bookmark } from "../../src/contracts/domain";
const folder: Folder = {
  id: "f",
  parentId: "r",
  path: "AI / Tools",
  title: "Tools",
  index: 0,
  revision: 1,
  canAddChildren: true,
  canModifySelf: true,
};
const rows: Bookmark[] = Array.from({ length: 40 }, (_, i) => ({
  id: String(i),
  parentId: "f",
  index: i,
  title: `收藏 ${i} ${["图像", "音频", "自动化", "检索"][i % 4]}`,
  url: `https://example.com/${i}`,
}));
const result: Portrait = {
  purpose: "AI 工具",
  includes: ["工具"],
  excludes: [],
  distinctions: [],
  needsMore: false,
};
const config = { ...defaults("text"), revision: 1, model: "synthetic" };
it("does not prepare an ignored portrait or disclose ignored neighboring folder names", async () => {
  const ignoredNeighbor = {
    ...folder,
    id: "private",
    title: "private-neighbor-secret",
    path: "private-neighbor-secret",
  };
  await expect(
    portraitInput(folder, [folder], rows, [], 1, ["r"]),
  ).rejects.toThrow();
  const input = await portraitInput(
    folder,
    [folder, ignoredNeighbor],
    rows,
    [],
    1,
    ["private"],
  );
  expect(input.neighbors).toEqual([]);
  expect(input.sourceHash).toBe(
    (await portraitInput(folder, [folder], rows, [], 1)).sourceHash,
  );
});
it("samples 30 unique bookmarks including many on one multi-topic host", () => {
  const sample = representatives([
    ...rows,
    { ...rows[0]!, id: "duplicate", url: rows[0]!.url + "#fragment" },
  ]);
  expect(sample).toHaveLength(30);
  expect(new Set(sample.map((x) => x.title)).size).toBe(30);
  expect(sample).toEqual(representatives(rows));
});
it.each([
  "http://localhost/",
  "http://127.1/",
  "http://office.internal./",
  "http://printer.local./",
  "http://localhost./",
  "http://printer.home.arpa/",
  "http://192.0.2.25/",
  "http://2130706433/",
  "http://169.254.169.254/",
  "http://100.64.0.1/",
  "http://192.168.1.1/",
  "http://[::1]/",
  "file:///etc/passwd",
  "https://u:p@example.com/",
])("does not fetch private or credential URLs: %s", (url) =>
  expect(publicURL(url)).toBeUndefined(),
);
it("fingerprints relevant source, neighbor, configuration and exclusion changes", async () => {
  const base = await portraitInput(folder, [folder], rows, [], 1);
  expect(base.sourceHash).toBe(
    (await portraitInput(folder, [folder], [...rows].reverse(), [], 1))
      .sourceHash,
  );
  for (const value of [
    await portraitInput({ ...folder, path: "Other" }, [folder], rows, [], 1),
    await portraitInput(folder, [folder], rows.slice(1), [], 1),
    await portraitInput(folder, [folder], rows, [], 2),
    await portraitInput(folder, [folder], rows, ["https://example.com"], 1),
    await portraitInput(
      folder,
      [folder, { ...folder, id: "n", path: "Neighbor" }],
      rows,
      [],
      1,
    ),
  ])
    expect(value.sourceHash).not.toBe(base.sourceHash);
});
it("validates bounded structured output and fits maximal evidence in model input", async () => {
  expect(parsePortrait(JSON.stringify(result))).toEqual(result);
  expect(
    parsePortrait(JSON.stringify({ ...result, purpose: "x".repeat(241) }))
      .purpose,
  ).toHaveLength(240);
  expect(() =>
    parsePortrait(JSON.stringify({ ...result, needsMore: "false" })),
  ).toThrow();
  const input = await portraitInput(folder, [folder], rows, [], 1);
  const text = portraitPrompt(
    input,
    rows.slice(0, 10).map(() => ({
      title: "x".repeat(100),
      text: "x".repeat(450),
      available: true,
    })),
    result,
  );
  expect(text.length).toBeLessThan(16000);
  expect(text).not.toContain("https://example.com");
});
it("reads 10 first, expands to 20 only when uncertain, checkpoints calls and caches final scope", async () => {
  const db = new Database(`portrait-${crypto.randomUUID()}`);
  const input = await portraitInput(folder, [folder], rows, [], 1);
  const read = vi.fn(async () => ({
    title: "Page",
    text: "Content",
    available: true,
  }));
  let calls = 0;
  const providers = new Providers(async (_c, _p, body) => {
    const stored = await db.portraits.get(folder.id);
    expect(stored?.status).toBe("requesting");
    expect(body).toMatchObject({ max_completion_tokens: 2048 });
    expect(body).not.toHaveProperty("max_tokens");
    calls++;
    return {
      choices: [
        {
          message: {
            content: JSON.stringify({ ...result, needsMore: calls === 1 }),
          },
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 50 },
    };
  });
  try {
    const record = await buildPortrait(
      db,
      providers,
      config,
      input,
      { read, check: async () => {} },
      new AbortController().signal,
    );
    expect(read).toHaveBeenCalledTimes(20);
    expect(calls).toBe(2);
    expect(record.status).toBe("ready");
    expect(record.pagesRead).toBe(20);
    expect(record.usage).toEqual({
      input: 200,
      output: 100,
      requests: 2,
      measured: 2,
    });
    await buildPortrait(
      db,
      providers,
      config,
      input,
      { read, check: async () => {} },
      new AbortController().signal,
    );
    expect(calls).toBe(2);
    await db.folders.put(folder);
    await db.bookmarks.bulkPut(rows);
    await db.meta.put({ key: "treeRevision", value: 1 });
    expect((await currentPortraits(db, config, [])).get("f")).toContain(
      "AI 工具",
    );
    expect(
      (
        await currentPortraits(
          db,
          { ...config, revision: 2, contentRevision: 1 },
          [],
        )
      ).get("f"),
    ).toContain("AI 工具");
    await db.bookmarks.update("0", { title: "New topic" });
    await db.meta.put({ key: "treeRevision", value: 2 });
    const softResolved = await resolveCurrentPortraits(db, config, []);
    expect(softResolved.value.get("f")).toContain("AI 工具");
    expect(softResolved.softStale.has("f")).toBe(true);
    expect((await currentPortraits(db, config, [], [], "strict")).size).toBe(0);
    expect(
      (await resolveCurrentPortraits(db, config, [], [], "strict")).softStale
        .size,
    ).toBe(0);
  } finally {
    db.close();
  }
});
it("does not automatically retry paid failures and resumes expansion without repeating the first model call", async () => {
  const db = new Database(`portrait-retry-${crypto.randomUUID()}`);
  let calls = 0;
  const providers = new Providers(async () => {
    calls++;
    if (calls === 2) throw Error("timeout");
    return {
      choices: [
        {
          message: {
            content: JSON.stringify({ ...result, needsMore: calls === 1 }),
          },
        },
      ],
    };
  });
  const input = await portraitInput(folder, [folder], rows, [], 1);
  const ports = {
    read: async () => ({
      title: "Page",
      text: "New readable evidence",
      available: true,
    }),
    check: async () => {},
  };
  try {
    await expect(
      buildPortrait(
        db,
        providers,
        config,
        input,
        ports,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(calls).toBe(2);
    expect((await db.portraits.get("f"))?.draft?.needsMore).toBe(true);
    const done = await buildPortrait(
      db,
      providers,
      config,
      input,
      ports,
      new AbortController().signal,
    );
    expect(calls).toBe(3);
    expect(done.pagesRead).toBe(20);
    expect(done.pagesAvailable).toBe(20);
  } finally {
    db.close();
  }
});
it("stops before a model request when source validation fails", async () => {
  const db = new Database(`portrait-conflict-${crypto.randomUUID()}`),
    transport = vi.fn();
  try {
    await expect(
      buildPortrait(
        db,
        new Providers(transport),
        config,
        await portraitInput(folder, [folder], rows, [], 1),
        {
          read: vi.fn(),
          check: async () => {
            throw Error("changed");
          },
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});

it("rechecks the portrait revision after permission lookup and sends only current evidence on retry", async () => {
  const db = new Database(`portrait-boundary-${crypto.randomUUID()}`);
  const credentials = new CredentialDatabase(
    `portrait-vault-${crypto.randomUUID()}`,
  );
  const vault = new Vault(credentials, createWriteCoordinator());
  try {
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      model: "synthetic",
      endpoint: "https://models.example/v1",
      expectedRevision: 0,
      secret: "synthetic-only",
    });
    const model = (await vault.config("text"))!;
    let revision = 1;
    let excluded: string[] = [];
    const permission = vi
      .fn(async () => true)
      .mockImplementationOnce(async () => {
        excluded = ["https://example.com"];
        revision++;
        return true;
      });
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify(result) } }],
      }),
    );
    const providers = new Providers(
      createTransport(vault, permission, fetcher),
    );
    const bookmarks = [
      ...rows,
      {
        ...rows[0]!,
        id: "allowed",
        title: "Allowed sample",
        url: "https://allowed.test/article",
      },
    ];
    const generate = async () => {
      const expectedRevision = revision;
      const input = await portraitInput(
        folder,
        [folder],
        bookmarks,
        excluded,
        model.revision,
      );
      return buildPortrait(
        db,
        providers,
        model,
        input,
        {
          read: async (title) => ({ title, available: false, text: "" }),
          check: async () => {
            if (expectedRevision !== revision)
              throw new ServiceError("conflict");
          },
        },
        new AbortController().signal,
      );
    };
    await expect(generate()).rejects.toMatchObject({ code: "conflict" });
    expect(permission).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(generate()).resolves.toMatchObject({ status: "ready" });
    expect(fetcher).toHaveBeenCalledOnce();
    const payload = String(fetcher.mock.calls[0]![1]!.body);
    expect(payload).toContain("Allowed sample");
    expect(payload).not.toContain(rows[0]!.title);
  } finally {
    credentials.close();
    db.close();
  }
});

it("reports page reads, each model wait and saving without adding requests", async () => {
  const db = new Database(`progress-${crypto.randomUUID()}`);
  try {
    const events: any[] = [];
    let requests = 0;
    const providers = new Providers(async () => {
      requests++;
      return {
        choices: [
          {
            message: {
              content: JSON.stringify({ ...result, needsMore: requests === 1 }),
            },
          },
        ],
      };
    });
    const input = await portraitInput(folder, [folder], rows, [], 1);
    await buildPortrait(
      db,
      providers,
      config,
      input,
      {
        check: async () => {},
        read: async (title, url) => ({
          title,
          url,
          text: title,
          available: true,
        }),
        onProgress: (event: any) => events.push(event),
      },
      new AbortController().signal,
    );
    expect(requests).toBe(2);
    expect(
      events.filter((e) => e.stage === "requesting").map((e) => e.step),
    ).toEqual([1, 2]);
    for (const step of [1, 2])
      expect(
        events
          .filter((e) => e.stage === "reading" && e.step === step)
          .map((e) => e.completed),
      ).toEqual(Array.from({ length: 11 }, (_, i) => i));
    expect(events.at(-1)).toMatchObject({ stage: "saving", step: 2 });
    expect((await db.portraits.get(folder.id))?.status).toBe("ready");
    events.length = 0;
    await buildPortrait(
      db,
      providers,
      config,
      input,
      {
        check: async () => {},
        read: async () => {
          throw Error("cached");
        },
        onProgress: (event: any) => events.push(event),
      },
      new AbortController().signal,
    );
    expect(events).toEqual([]);
    expect(requests).toBe(2);
  } finally {
    db.close();
  }
});

it.each(["none", "first-only", "empty-body"])(
  "keeps the draft without a second model request when expansion adds no usable body: %s",
  async (mode) => {
    const db = new Database(`missing-content-${crypto.randomUUID()}`);
    try {
      const input = await portraitInput(
        folder,
        [folder],
        rows.slice(0, 15),
        [],
        1,
      );
      let calls = 0,
        reads = 0;
      const providers = new Providers(async () => {
        calls++;
        return {
          choices: [
            {
              message: {
                content: JSON.stringify({ ...result, needsMore: true }),
              },
            },
          ],
        };
      });
      const ports = {
        check: async () => {},
        read: async (title: string) => {
          const n = reads++;
          const available =
            mode === "empty-body" || (mode === "first-only" && n < 10);
          return {
            title,
            text: mode === "first-only" && n < 10 ? "Useful public body" : "",
            available,
          };
        },
      };
      const record = await buildPortrait(
        db,
        providers,
        config,
        input,
        ports,
        new AbortController().signal,
      );
      expect(calls).toBe(1);
      expect(reads).toBe(15);
      expect(record).toMatchObject({
        status: "ready",
        pagesRead: 15,
        pagesAvailable: mode === "first-only" ? 10 : 0,
        expansionSkipped: "no-new-content",
        portrait: { ...result, needsMore: true },
      });
      expect(record.usage.requests).toBe(1);
      // Historical ready records stay usable without a paid rebuild after the prompt changes.
      await db.portraits.put({ ...record, promptVersion: undefined });
      await buildPortrait(
        db,
        providers,
        config,
        input,
        ports,
        new AbortController().signal,
      );
      expect(calls).toBe(1);
      expect(reads).toBe(15);
      expect(
        (await db.portraits.get(folder.id))?.promptVersion,
      ).toBeUndefined();
    } finally {
      db.close();
    }
  },
);

it("resumes a legacy draft with no new content without replaying either model call", async () => {
  const db = new Database(`legacy-draft-${crypto.randomUUID()}`);
  try {
    const input = await portraitInput(
      folder,
      [folder],
      rows.slice(0, 15),
      [],
      1,
    );
    await db.portraits.put({
      folderId: folder.id,
      sourceHash: input.sourceHash,
      modelRevision: 1,
      status: "expanding",
      step: 2,
      draft: { ...result, needsMore: true },
      titleCount: 15,
      pagesRead: 10,
      pagesAvailable: 0,
      updatedAt: Date.now(),
      usage: { requests: 1, measured: 1, input: 10, output: 5 },
    });
    const transport = vi.fn();
    const record = await buildPortrait(
      db,
      new Providers(transport),
      config,
      input,
      {
        check: async () => {},
        read: async (title) => ({ title, text: "", available: false }),
      },
      new AbortController().signal,
    );
    expect(transport).not.toHaveBeenCalled();
    expect(record).toMatchObject({
      status: "ready",
      pagesRead: 15,
      pagesAvailable: 0,
      expansionSkipped: "no-new-content",
      portrait: { needsMore: true },
    });
    expect(record.usage.requests).toBe(1);
  } finally {
    db.close();
  }
});

it("deduplicates concurrent cold-start portrait reads into a single DB scan and fingerprint pass", async () => {
  const db = new Database(`portrait-dedup-${crypto.randomUUID()}`);
  try {
    const input = await portraitInput(
      folder,
      [folder],
      rows.slice(0, 5),
      [],
      1,
    );
    await db.folders.put(folder);
    await db.bookmarks.bulkPut(rows.slice(0, 5));
    await db.meta.put({ key: "treeRevision", value: 1 });
    await db.portraits.put({
      folderId: folder.id,
      sourceHash: input.sourceHash,
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: 5,
      pagesRead: 0,
      pagesAvailable: 0,
      portrait: { ...result, needsMore: false },
      updatedAt: Date.now(),
      usage: { requests: 1, measured: 1, input: 10, output: 5 },
    });
    const spy = vi.spyOn(db.portraits, "toArray");
    const [a, b, c, d] = await Promise.all([
      currentPortraits(db, config, []),
      currentPortraitPurposes(db, config, []),
      currentPortraitDetails(db, config, []),
      resolveCurrentPortraits(db, config, []),
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(a.get("f")).toContain("AI 工具");
    expect(b.get("f")).toBe("AI 工具");
    expect(c.get("f")?.includes).toEqual(["工具"]);
    expect(d.details.get("f")?.purpose).toBe("AI 工具");
  } finally {
    db.close();
  }
});

it.each(["own folder", "neighbor folder", "excluded site"])(
  "stops reusing a portrait and its draft when a bookmark leaves scope: %s",
  async (change) => {
    const db = new Database(`portrait-scope-${crypto.randomUUID()}`);
    try {
      const privateFolder = { ...folder, id: "private", path: "Private" };
      const neighbor = { ...folder, id: "neighbor", path: "Neighbor" };
      const folders = [folder, privateFolder, neighbor];
      const hidden = {
        ...rows[0]!,
        id: "hidden",
        title: "Formerly permitted evidence",
        url: "https://sample.test/page",
        parentId: change === "neighbor folder" ? neighbor.id : folder.id,
      };
      await db.folders.bulkPut(folders);
      await db.bookmarks.bulkPut([...rows.slice(0, 12), hidden]);
      const excluded = ["https://excluded.test"];
      const ignored = [privateFolder.id];
      const input = async () => {
        const own = await db.bookmarks
          .where("parentId")
          .equals(folder.id)
          .toArray();
        const nearby = await db.bookmarks
          .where("parentId")
          .equals(neighbor.id)
          .toArray();
        return portraitInput(folder, folders, own, excluded, 1, ignored, {
          bookmarksByFolder: new Map([[neighbor.id, nearby]]),
        });
      };
      const before = await input();
      const stored: PortraitRecord = {
        folderId: folder.id,
        modelRevision: 1,
        status: "ready",
        step: 1,
        sourceHash: before.sourceHash,
        structuralHash: before.structuralHash,
        neighborHash: before.neighborHash,
        baselineBookmarkIds: before.bookmarkIds,
        portrait: { ...result, purpose: hidden.title },
        titleCount: before.titles.length,
        pagesRead: 0,
        pagesAvailable: 0,
        updatedAt: 1,
        usage: { requests: 1, measured: 1, input: 5, output: 5 },
      };
      expect(portraitDataPrompt(before, [])).toContain(hidden.title);
      await db.portraits.put(stored);
      await db.bookmarks.put(rows[12]!);
      await db.meta.put({ key: "treeRevision", value: 2 });
      expect(
        (
          await resolveCurrentPortraits(db, config, excluded, ignored)
        ).softStale.has(folder.id),
      ).toBe(true);
      await db.bookmarks.delete(rows[12]!.id);
      await db.bookmarks.update(
        hidden.id,
        change === "excluded site"
          ? { url: "https://excluded.test/page" }
          : { parentId: privateFolder.id },
      );
      await db.meta.put({ key: "treeRevision", value: 3 });
      const after = await resolveCurrentPortraits(
        db,
        config,
        excluded,
        ignored,
      );
      expect(after.value.has(folder.id)).toBe(false);
      expect(after.details.has(folder.id)).toBe(false);
      expect(after.purposes.has(folder.id)).toBe(false);

      await db.portraits.put({
        ...stored,
        status: "expanding",
        step: 2,
        draft: stored.portrait,
        portrait: undefined,
      });
      const send = vi.fn(async (_config, _path, body) => {
        expect(JSON.stringify(body)).not.toContain(hidden.title);
        return { choices: [{ message: { content: JSON.stringify(result) } }] };
      });
      const rebuilt = await buildPortrait(
        db,
        new Providers(send),
        config,
        await input(),
        {
          check: async () => {},
          read: async (title) => ({ title, text: "", available: false }),
        },
        new AbortController().signal,
      );
      expect(send).toHaveBeenCalledOnce();
      expect(rebuilt.step).toBe(1);
    } finally {
      db.close();
    }
  },
);

it("deduplicates extended tracking params and normalizes invisible/whitespace chars via shared text helpers", () => {
  const dirty: Bookmark[] = [
    {
      id: "1",
      parentId: "f",
      index: 0,
      title: "  Vitest\u200b   Guide\ufeff  ",
      url: "https://vitest.dev/guide/?utm_source=x&spm=1001&vd_source=abc",
    },
    {
      id: "2",
      parentId: "f",
      index: 1,
      title: "Vitest Guide Duplicate",
      url: "https://vitest.dev/guide/?fbclid=zzz",
    },
    {
      id: "3",
      parentId: "f",
      index: 2,
      title: "   \u200b\u202a  ",
      url: "https://vitest.dev/empty-title",
    },
  ];
  const sampled = representatives(dirty, 10);
  expect(sampled.map((b) => b.id)).toEqual(["1"]);
});

it("applies soft vs strict freshness rules across bookmark deltas, structural changes, emptied folders and legacy records", async () => {
  const db = new Database(`soft-stale-${crypto.randomUUID()}`);
  try {
    const twenty = rows.slice(0, 20);
    const neighbor: Folder = {
      ...folder,
      id: "n1",
      title: "Docs",
      path: "AI / Docs",
    };
    const folders = [folder, neighbor];
    const baseInput = await portraitInput(folder, folders, twenty, [], 1);
    expect(baseInput.structuralHash).toBe(
      await computeStructuralHash(folder.path, [neighbor.path], [], 1),
    );
    expect(baseInput.bookmarkIds).toHaveLength(20);

    await db.folders.bulkPut(folders);
    await db.bookmarks.bulkPut(twenty);
    await db.meta.put({ key: "treeRevision", value: 1 });
    const readyRecord: PortraitRecord = {
      folderId: folder.id,
      sourceHash: baseInput.sourceHash,
      structuralHash: baseInput.structuralHash,
      baselineBookmarkIds: baseInput.bookmarkIds,
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: 20,
      pagesRead: 0,
      pagesAvailable: 0,
      portrait: result,
      updatedAt: Date.now(),
      usage: { requests: 1, measured: 1, input: 10, output: 5 },
    };
    await db.portraits.put(readyRecord);

    // 1. Small delta: +3 bookmarks (diff = 3 < 5 && 3 < Math.ceil(20 * 0.2) = 4) -> softStale in "soft", invalid in "strict"
    await db.bookmarks.bulkPut(rows.slice(20, 23));
    await db.meta.put({ key: "treeRevision", value: 2 });
    const softSmall = await resolveCurrentPortraits(db, config, []);
    expect(softSmall.value.has("f")).toBe(true);
    expect(softSmall.softStale.has("f")).toBe(true);
    const strictSmall = await resolveCurrentPortraits(
      db,
      config,
      [],
      [],
      "strict",
    );
    expect(strictSmall.value.size).toBe(0);
    expect(strictSmall.softStale.size).toBe(0);

    // 2. Exact 20% threshold on 10-item baseline: diff = 2 -> 2 < Math.ceil(10 * 0.2) = 2 is false -> hard-invalidated
    const ten = rows.slice(0, 10);
    const tenInput = await portraitInput(folder, folders, ten, [], 1);
    const tenRecord: PortraitRecord = {
      ...readyRecord,
      sourceHash: tenInput.sourceHash,
      structuralHash: tenInput.structuralHash,
      baselineBookmarkIds: tenInput.bookmarkIds,
    };
    const twelveInput = await portraitInput(
      folder,
      folders,
      rows.slice(0, 12),
      [],
      1,
    );
    expect(isPortraitSoftStale(tenRecord, twelveInput, 1, "soft")).toBe(false);

    // 3. >= 5 delta on 20-item baseline -> diff = 5 -> 5 < 5 is false -> hard-invalidated
    await db.bookmarks.bulkPut(rows.slice(23, 25));
    await db.meta.put({ key: "treeRevision", value: 3 });
    expect((await resolveCurrentPortraits(db, config, [])).value.size).toBe(0);

    // Restore small delta (23 items) so structural checks below are isolated
    await db.bookmarks.bulkDelete(["23", "24"]);
    await db.meta.put({ key: "treeRevision", value: 4 });
    expect(
      (await resolveCurrentPortraits(db, config, [])).softStale.has("f"),
    ).toBe(true);

    // 4. Structural mismatches (neighbor added, folder renamed, excludedOrigins changed, modelRevision changed)
    await db.folders.put({
      ...folder,
      id: "n2",
      title: "Other",
      path: "AI / Other",
    });
    await db.meta.put({ key: "treeRevision", value: 5 });
    expect((await resolveCurrentPortraits(db, config, [])).value.size).toBe(0);
    await db.folders.delete("n2");
    await db.folders.put({ ...folder, path: "AI / Renamed" });
    await db.meta.put({ key: "treeRevision", value: 6 });
    expect((await resolveCurrentPortraits(db, config, [])).value.size).toBe(0);
    await db.folders.put(folder);
    await db.meta.put({ key: "treeRevision", value: 7 });
    expect(
      (await resolveCurrentPortraits(db, config, ["https://example.com"])).value
        .size,
    ).toBe(0);
    expect(
      (
        await resolveCurrentPortraits(
          db,
          { ...config, revision: 2, contentRevision: 2 },
          [],
        )
      ).value.size,
    ).toBe(0);

    // 5. Emptied folder -> hard-invalidated
    await db.bookmarks.clear();
    await db.meta.put({ key: "treeRevision", value: 8 });
    expect((await resolveCurrentPortraits(db, config, [])).value.size).toBe(0);

    // 6. Legacy record lacking structuralHash/baselineBookmarkIds: valid when sourceHash matches, invalid on mismatch
    await db.bookmarks.bulkPut(twenty);
    await db.meta.put({ key: "treeRevision", value: 9 });
    await db.portraits.put({
      ...readyRecord,
      structuralHash: undefined,
      baselineBookmarkIds: undefined,
    });
    const legacyMatch = await resolveCurrentPortraits(db, config, []);
    expect(legacyMatch.value.has("f")).toBe(true);
    expect(legacyMatch.softStale.has("f")).toBe(false);
    await db.bookmarks.put(rows[20]!);
    await db.meta.put({ key: "treeRevision", value: 10 });
    expect((await resolveCurrentPortraits(db, config, [])).value.size).toBe(0);
  } finally {
    db.close();
  }
});

it("splits system/data prompts, enables json mode, allows omitted excludes, filters unavailable pages, and omits empty portraitText lines", async () => {
  const db = new Database(`prompt-split-${crypto.randomUUID()}`);
  try {
    const input = await portraitInput(
      folder,
      [folder],
      rows.slice(0, 5),
      [],
      1,
    );
    const sys = portraitSystemPrompt("zh-CN");
    expect(sys).not.toContain("excludes");
    const dataStr = portraitDataPrompt(input, [
      { title: "Unavailable", text: "ignored", available: false },
      { title: "Whitespace", text: "   \n\t ", available: true },
      { title: "Readable", text: "Actual article body", available: true },
    ]);
    const parsedData = JSON.parse(dataStr.slice("DATA:\n".length));
    expect(parsedData.pages).toEqual([
      { title: "Readable", text: "Actual article body" },
    ]);

    const parsedNoExcludes = parsePortrait(
      JSON.stringify({
        purpose: "开发工具",
        includes: ["CLI"],
        distinctions: [],
        needsMore: false,
      }),
    );
    expect(parsedNoExcludes.excludes).toEqual([]);
    expect(portraitText(parsedNoExcludes)).toBe("用途：开发工具\n收录：CLI");
    expect(
      portraitText({
        purpose: "综合收藏",
        includes: [],
        excludes: [],
        distinctions: ["区别于文档"],
        needsMore: true,
      }),
    ).toBe(
      "用途：综合收藏\n相邻目录区别：区别于文档\n资料不足，范围尚不确定；请结合实际收藏判断。",
    );

    let capturedBody: any;
    const providers = new Providers(async (_c, _p, body) => {
      capturedBody = body;
      return {
        choices: [
          {
            message: {
              content: JSON.stringify({
                purpose: "AI 工具集",
                includes: ["Agent"],
                distinctions: [],
                needsMore: false,
              }),
            },
          },
        ],
      };
    });
    const record = await buildPortrait(
      db,
      providers,
      config,
      input,
      {
        check: async () => {},
        read: async () => ({
          title: "Readable",
          text: "Useful body",
          available: true,
        }),
      },
      new AbortController().signal,
    );
    expect(capturedBody.messages[0].role).toBe("system");
    expect(capturedBody.messages[1].role).toBe("user");
    expect(capturedBody.messages[1].content).toContain("DATA:\n");
    expect(capturedBody.response_format).toEqual({ type: "json_object" });
    expect(record.portrait?.excludes).toEqual([]);
    expect(record.structuralHash).toBe(input.structuralHash);
    expect(record.baselineBookmarkIds).toEqual(input.bookmarkIds);
  } finally {
    db.close();
  }
});

it("enriches neighbor context within budget without altering sourceHash/structuralHash or leaking private/excluded URLs", async () => {
  const neighborA: Folder = {
    ...folder,
    id: "n-a",
    title: "Docs",
    path: "AI / Docs",
  };
  const neighborB: Folder = {
    ...folder,
    id: "n-b",
    title: "Demos",
    path: "AI / Demos",
  };
  const folders = [folder, neighborA, neighborB];
  const base = await portraitInput(
    folder,
    folders,
    rows.slice(0, 4),
    ["https://excluded.test"],
    1,
  );
  const enriched = await portraitInput(
    folder,
    folders,
    rows.slice(0, 4),
    ["https://excluded.test"],
    1,
    [],
    {
      bookmarksByFolder: new Map([
        [
          "n-a",
          [
            {
              id: "na-1",
              parentId: "n-a",
              index: 0,
              title: "  官方参考文档\u200b  ",
              url: "https://docs.example/ref",
            },
          ],
        ],
        [
          "n-b",
          [
            {
              id: "nb-private",
              parentId: "n-b",
              index: 0,
              title: "Local Admin",
              url: "http://localhost:3000/admin",
            },
            {
              id: "nb-excluded",
              parentId: "n-b",
              index: 1,
              title: "Excluded Secret",
              url: "https://excluded.test/secret",
            },
            {
              id: "nb-1",
              parentId: "n-b",
              index: 2,
              title: "Playwright Demo",
              url: "https://demo.example/pw",
            },
            {
              id: "nb-2",
              parentId: "n-b",
              index: 3,
              title: "Audio Synth Demo",
              url: "https://demo.example/audio",
            },
          ],
        ],
      ]),
    },
  );
  expect(enriched.sourceHash).toBe(base.sourceHash);
  expect(enriched.structuralHash).toBe(base.structuralHash);
  expect(enriched.neighborHash).toBeTruthy();
  expect(enriched.neighborHash).not.toBe(base.neighborHash);
  expect(enriched.neighbors).toEqual([
    "AI / Demos [examples: Playwright Demo; Audio Synth Demo]",
    "AI / Docs [examples: 官方参考文档]",
  ]);

  // Budget enforcement across 12 long neighbors
  const manyNeighbors: Folder[] = Array.from({ length: 12 }, (_, i) => ({
    ...folder,
    id: `many-${i}`,
    title: `N${i}`,
    path: `AI / ${"LongFolderPath-".repeat(6)}${i}`,
  }));
  const budgeted = await portraitInput(
    folder,
    [folder, ...manyNeighbors],
    rows.slice(0, 4),
    [],
    1,
    [],
    {
      bookmarksByFolder: new Map(
        manyNeighbors.map((nf, idx) => [
          nf.id,
          [
            {
              id: `m-${idx}`,
              parentId: nf.id,
              index: 0,
              title: `Long Bookmark Example ${"X".repeat(60)} ${idx}`,
              url: `https://many-${idx}.example/doc`,
            },
          ],
        ]),
      ),
    },
  );
  const totalChars = budgeted.neighbors.reduce((sum, s) => sum + s.length, 0);
  expect(totalChars).toBeLessThanOrEqual(1800);
});

it("keeps sibling portraits valid in strict mode after initial batch generation from empty DB, invalidates on neighbor bookmark change, and rejects missing neighborHash", async () => {
  const db = new Database(`portrait-neighbor-strict-${crypto.randomUUID()}`);
  const folderA: Folder = {
    ...folder,
    id: "a",
    title: "核心目录",
    path: "AI / 核心目录",
  };
  const folderB: Folder = {
    ...folder,
    id: "b",
    title: "相邻目录",
    path: "AI / 相邻目录",
  };
  const allFolders = [folderA, folderB];
  const bmA: Bookmark[] = Array.from({ length: 6 }, (_, i) => ({
    id: `a-${i}`,
    parentId: "a",
    index: i,
    title: `Core Tool ${i}`,
    url: `https://core.example/${i}`,
  }));
  const bmBDesign: Bookmark[] = [
    {
      id: "b-1",
      parentId: "b",
      index: 0,
      title: "Figma UI Kit",
      url: "https://design.example/figma",
    },
  ];
  const bmBTax: Bookmark[] = [
    {
      id: "b-1",
      parentId: "b",
      index: 0,
      title: "年度税务申报指南",
      url: "https://tax.example/filing",
    },
  ];
  try {
    await db.folders.bulkPut(allFolders);
    await db.bookmarks.bulkPut([...bmA, ...bmBDesign]);
    await db.meta.put({ key: "treeRevision", value: 1 });

    // 1. Batch-generate both sibling folders from an empty portrait table using one snapshot.
    const bmMap = new Map<string, Bookmark[]>([
      ["a", bmA],
      ["b", bmBDesign],
    ]);
    const inputA = await portraitInput(folderA, allFolders, bmA, [], 1, [], {
      bookmarksByFolder: bmMap,
    });
    const inputB = await portraitInput(
      folderB,
      allFolders,
      bmBDesign,
      [],
      1,
      [],
      { bookmarksByFolder: bmMap },
    );

    let modelCalls = 0;
    const providers = new Providers(async () => {
      modelCalls++;
      return {
        choices: [
          {
            message: {
              content: JSON.stringify({
                ...result,
                purpose: `生成说明 v${modelCalls}`,
                needsMore: false,
              }),
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      };
    });
    const read = async () => ({
      title: "Page",
      text: "Body",
      available: true,
    });

    const builtA = await buildPortrait(
      db,
      providers,
      config,
      inputA,
      { read, check: async () => {} },
      new AbortController().signal,
    );
    const builtB = await buildPortrait(
      db,
      providers,
      config,
      inputB,
      { read, check: async () => {} },
      new AbortController().signal,
    );
    expect(modelCalls).toBe(2);
    expect(builtA.neighborHash).toBe(inputA.neighborHash);
    expect(builtB.neighborHash).toBe(inputB.neighborHash);

    // Strict mode MUST immediately accept BOTH freshly batch-generated sibling portraits!
    const strictInitial = await resolveCurrentPortraits(
      db,
      config,
      [],
      [],
      "strict",
    );
    expect(strictInitial.value.has("a")).toBe(true);
    expect(strictInitial.value.has("b")).toBe(true);
    expect(strictInitial.softStale.size).toBe(0);

    // Same neighbor context hits buildPortrait cache.
    await buildPortrait(
      db,
      providers,
      config,
      inputA,
      { read, check: async () => {} },
      new AbortController().signal,
    );
    expect(modelCalls).toBe(2);

    // 2. Neighbor B's bookmark changes from "Figma UI Kit" to "年度税务申报指南".
    await db.bookmarks.put(bmBTax[0]!);
    await db.meta.put({ key: "treeRevision", value: 2 });
    const bmMapTax = new Map<string, Bookmark[]>([
      ["a", bmA],
      ["b", bmBTax],
    ]);
    const inputATax = await portraitInput(folderA, allFolders, bmA, [], 1, [], {
      bookmarksByFolder: bmMapTax,
    });
    expect(inputATax.neighborHash).not.toBe(inputA.neighborHash);
    expect(inputATax.structuralHash).toBe(inputA.structuralHash);

    // Strict mode invalidates A; soft mode keeps A usable as soft-stale.
    const strictAfterChange = await resolveCurrentPortraits(
      db,
      config,
      [],
      [],
      "strict",
    );
    expect(strictAfterChange.value.has("a")).toBe(false);
    const softAfterChange = await resolveCurrentPortraits(
      db,
      config,
      [],
      [],
      "soft",
    );
    expect(softAfterChange.value.has("a")).toBe(true);
    expect(softAfterChange.softStale.has("a")).toBe(true);

    // buildPortrait regenerates A when neighbor evidence changes (does not hit stale cache).
    const rebuiltA = await buildPortrait(
      db,
      providers,
      config,
      inputATax,
      { read, check: async () => {} },
      new AbortController().signal,
    );
    expect(modelCalls).toBe(3);
    expect(rebuiltA.neighborHash).toBe(inputATax.neighborHash);

    // 3. A stored record missing neighborHash is rejected in strict mode (no silent bypass).
    await db.portraits.update("a", { neighborHash: undefined });
    await db.meta.put({ key: "portraitRevision", value: 99 });
    const strictMissingHash = await resolveCurrentPortraits(
      db,
      config,
      [],
      [],
      "strict",
    );
    expect(strictMissingHash.value.has("a")).toBe(false);
    const softMissingHash = await resolveCurrentPortraits(
      db,
      config,
      [],
      [],
      "soft",
    );
    expect(softMissingHash.value.has("a")).toBe(true);
    expect(softMissingHash.softStale.has("a")).toBe(true);
  } finally {
    db.close();
  }
});

it("records cachedInputTokens from portrait generation into usageSummary", async () => {
  const db = new Database(`portrait-cached-usage-${crypto.randomUUID()}`);
  try {
    const input = await portraitInput(
      folder,
      [folder],
      rows.slice(0, 5),
      [],
      1,
    );
    const providers = new Providers(async () => ({
      choices: [
        {
          message: {
            content: JSON.stringify({ ...result, needsMore: false }),
          },
        },
      ],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 120,
        prompt_tokens_details: { cached_tokens: 800 },
      },
    }));
    const record = await buildPortrait(
      db,
      providers,
      config,
      input,
      {
        read: async () => ({ title: "Page", text: "Content", available: true }),
        check: async () => {},
      },
      new AbortController().signal,
    );
    expect(record.usage).toEqual({
      requests: 1,
      measured: 1,
      input: 1000,
      output: 120,
      cachedInput: 800,
    });
    const summary = await usageSummary(db);
    expect(summary.totals).toEqual({
      requests: 1,
      inputTokens: 1000,
      outputTokens: 120,
      cachedInputTokens: 800,
    });
    expect(summary.models).toEqual([
      expect.objectContaining({
        capability: "text",
        provider: config.provider,
        model: config.model,
        requests: 1,
        inputTokens: 1000,
        outputTokens: 120,
        cachedInputTokens: 800,
      }),
    ]);
  } finally {
    db.close();
  }
});

it("reuses a Chat LLM configured under jev when text is unset, ignores typesafe-jev, and isolates revisions", async () => {
  const jevChat = {
    ...defaults("jev"),
    provider: "OpenAI" as const,
    protocol: "openai" as const,
    model: "gpt-6.2-sol",
    revision: 1,
  };
  const jevTypesafe = {
    ...defaults("jev"),
    provider: "TypeSafe" as const,
    protocol: "typesafe-jev" as const,
    model: "jev-latest",
    revision: 1,
  };
  const explicitText = {
    ...defaults("text"),
    provider: "DeepSeek" as const,
    protocol: "openai" as const,
    model: "deepseek-flash",
    revision: 1,
  };

  expect(resolvePortraitModelConfig(undefined, jevChat)).toBe(jevChat);
  expect(resolvePortraitModelConfig(undefined, jevTypesafe)).toBeUndefined();
  expect(resolvePortraitModelConfig(explicitText, jevChat)).toBe(explicitText);

  // Namespaced negative vs positive revisions prevent collision when both have revision=1.
  expect(portraitModelRevision(jevChat)).toBe(-1);
  expect(portraitModelRevision(explicitText)).toBe(1);

  const db = new Database(`jev-reuse-${crypto.randomUUID()}`);
  try {
    await db.folders.put(folder);
    await db.bookmarks.bulkPut(rows.slice(0, 3));
    const input = await portraitInput(
      folder,
      [folder],
      rows.slice(0, 3),
      [],
      portraitModelRevision(jevChat),
    );
    const providers = new Providers(async () => ({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({ ...result, needsMore: false }),
          },
        },
      ],
    }));
    const built = await buildPortrait(
      db,
      providers,
      jevChat,
      input,
      {
        read: async () => ({ title: "P", text: "Body", available: true }),
        check: async () => {},
      },
      new AbortController().signal,
    );
    expect(built.modelRevision).toBe(-1);
    const activeWithJev = await currentPortraits(db, jevChat, []);
    expect(activeWithJev.has("f")).toBe(true);
    // Once an independent text model (also revision=1) is configured, old jev portraits cleanly invalidate.
    const activeWithExplicitText = await currentPortraits(db, explicitText, []);
    expect(activeWithExplicitText.size).toBe(0);
  } finally {
    db.close();
  }
});

it("preserves an existing ready portrait if forced regeneration fails or aborts mid-run", async () => {
  const db = new Database(`portrait-preserve-${crypto.randomUUID()}`);
  try {
    const input = await portraitInput(
      folder,
      [folder],
      rows.slice(0, 5),
      [],
      1,
    );
    const existing: PortraitRecord = {
      folderId: folder.id,
      sourceHash: input.sourceHash,
      structuralHash: input.structuralHash,
      neighborHash: input.neighborHash,
      baselineBookmarkIds: input.bookmarkIds,
      modelRevision: 1,
      status: "ready",
      step: 1,
      titleCount: 5,
      pagesRead: 5,
      pagesAvailable: 4,
      portrait: {
        purpose: "手工精修的目录说明",
        includes: ["保留内容"],
        excludes: [],
        distinctions: [],
        needsMore: false,
      },
      updatedAt: 1000,
      usage: { requests: 1, measured: 1, input: 100, output: 40 },
    };
    await db.portraits.put(existing);

    const failingProviders = new Providers(async () => {
      throw new ServiceError("network");
    });
    await expect(
      buildPortrait(
        db,
        failingProviders,
        config,
        input,
        {
          force: true,
          check: async () => {},
          read: async (title) => ({ title, text: "Body", available: true }),
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow();

    const after = await db.portraits.get(folder.id);
    expect(after?.status).toBe("ready");
    expect(after?.portrait?.purpose).toBe("手工精修的目录说明");
    expect(after?.usage.requests).toBe(2);
  } finally {
    db.close();
  }
});
