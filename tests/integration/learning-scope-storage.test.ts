import { expect, it, vi } from "vitest";
import { indexHarness } from "../helpers/index-harness";
import { saveIgnoredFolders } from "../../src/settings/learning-scope";
import { recommendationDefaults } from "../../src/recommendation/types";

it("persists folder scope separately from site exclusions and fences old generations without a provider call", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.finish();
    const previous = {
      ...recommendationDefaults,
      enabled: true,
      excludedOrigins: ["https://private.example"],
      revision: 7,
    };
    const write = vi.fn(async () => {}),
      invalidate = vi.fn();
    await saveIgnoredFolders(
      h.db,
      {
        read: async () => previous,
        write,
        folders: () => h.db.folders.toArray(),
        invalidate,
      },
      ["folder", "folder"],
      7,
    );
    expect(write).toHaveBeenCalledWith({
      ...previous,
      ignoredFolderIds: ["folder"],
      revision: 8,
    });
    expect((await h.db.meta.get("learningScopeRevision"))?.value).toBe(2);
    expect(invalidate).toHaveBeenCalledOnce();
    expect(await h.indexer.searchTitles("Playwright")).toEqual([]);
    expect(h.calls).toBe(0);
  } finally {
    h.close();
  }
});
it("rejects stale settings and nonexistent new roots, without overwriting saved policy", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    const write = vi.fn(async () => {});
    const ports = {
      read: async () => ({ ...recommendationDefaults, revision: 2 }),
      write,
      folders: () => h.db.folders.toArray(),
      invalidate: vi.fn(),
    };
    await expect(
      saveIgnoredFolders(h.db, ports, ["folder"], 1),
    ).rejects.toThrow("设置已改变");
    await expect(
      saveIgnoredFolders(h.db, ports, ["nonexistent"], 2),
    ).rejects.toThrow("目录已不存在");
    expect(write).not.toHaveBeenCalled();
  } finally {
    h.close();
  }
});
it("keeps old work stale after failed Chrome storage writes and permits removing deleted saved roots", async () => {
  const h = await indexHarness();
  try {
    await h.refresh();
    await h.finish();
    const previous = {
      ...recommendationDefaults,
      ignoredFolderIds: ["deleted"],
    };
    const write = vi.fn(async () => {
      throw Error("disk full");
    });
    await expect(
      saveIgnoredFolders(
        h.db,
        {
          read: async () => previous,
          write,
          folders: () => h.db.folders.toArray(),
          invalidate: vi.fn(),
        },
        [],
        0,
      ),
    ).rejects.toThrow("disk full");
    expect((await h.db.meta.get("learningScopeRevision"))?.value).toBe(2);
    expect(
      (await h.indexer.indexProgress()).find((j) => j.id === "local")?.stale,
    ).toBe(true);
    expect(h.calls).toBe(0);
  } finally {
    h.close();
  }
});
