import { describe, expect, it } from "vitest";
import type { Folder } from "../../src/contracts/domain";
import {
  buildAdaptiveFrontier,
  formatFrontierCriteria,
  safeChars,
} from "../../src/recommendation/tree-frontier";

function makeFolder(
  id: string,
  parentId: string,
  title: string,
  path: string,
  index = 0,
): Folder {
  return {
    id,
    parentId,
    title,
    path,
    index,
    canAddChildren: true,
    canModifySelf: parentId !== "0",
    revision: 1,
  };
}

describe("adaptive tree frontier", () => {
  it("truncates strings by Unicode code points without splitting emoji surrogate pairs", () => {
    const s = safeChars("🚀🔥测试目录标题", 2);
    expect(s).toBe("🚀🔥");
    expect(/[\uD800-\uDBFF]$/.test(s)).toBe(false);
    expect(safeChars("  hello\u200B  world  ", 20)).toBe("hello world");
  });

  it("expands mega branches while keeping small branches compact and covers 100% of folders", () => {
    const folders: Folder[] = [makeFolder("root", "0", "书签栏", "书签栏", 0)];
    // 1 mega branch with 8 sub-branches * 10 leaves = 89 folders (> 50 threshold)
    folders.push(makeFolder("ai", "root", "AI", "书签栏 / AI", 0));
    for (let s = 1; s <= 8; s++) {
      const subId = `ai-s${s}`;
      folders.push(
        makeFolder(subId, "ai", `AI子${s}`, `书签栏 / AI / AI子${s}`, s),
      );
      for (let l = 1; l <= 10; l++) {
        folders.push(
          makeFolder(
            `${subId}-l${l}`,
            subId,
            `主题${l}`,
            `书签栏 / AI / AI子${s} / 主题${l}`,
            l,
          ),
        );
      }
    }
    // 10 normal branches with 8 leaves each (= 9 folders each, <= 50 threshold)
    for (let b = 1; b <= 10; b++) {
      const bId = `cat-${b}`;
      folders.push(makeFolder(bId, "root", `分类${b}`, `书签栏 / 分类${b}`, b));
      for (let l = 1; l <= 8; l++) {
        folders.push(
          makeFolder(
            `${bId}-l${l}`,
            bId,
            `条目${l}`,
            `书签栏 / 分类${b} / 条目${l}`,
            l,
          ),
        );
      }
    }

    const frontier = buildAdaptiveFrontier(folders);
    expect(frontier.usable).toBe(true);
    // 8 expanded AI sub-branches + 10 normal branches = 18 frontier branches (out of 180 folders)
    expect(frontier.branches).toHaveLength(18);
    expect(frontier.expandedAncestors.has("root")).toBe(true);
    expect(frontier.expandedAncestors.has("ai")).toBe(true);
    expect(frontier.skeletonText).toContain("b0: 书签栏 / AI / AI子1");
    expect(frontier.skeletonText).toContain("10 sub:");

    // Expanding AI sub-branch 1 includes its 11 folders + expanded ancestor "ai" ONLY when "ai" has direct bookmarks
    const countsWithDirect = new Map([["ai", 3]]);
    const expandedWithAnc = frontier.expandBranches(
      ["b0"],
      ["cat-10-l1"],
      countsWithDirect,
    );
    const expandedIds = expandedWithAnc.map((f) => f.id);
    expect(expandedIds).toContain("ai-s1");
    expect(expandedIds).toContain("ai-s1-l10");
    expect(expandedIds).toContain("ai");
    expect(expandedIds).toContain("cat-10-l1");
    expect(expandedIds).not.toContain("root");

    const expandedEmptyAnc = frontier.expandBranches(
      ["b0"],
      [],
      new Map([["ai", 0]]),
    );
    expect(expandedEmptyAnc.map((f) => f.id)).not.toContain("ai");

    // TypeSafe Jev choice map stays safely below 255 keys
    const criteria = formatFrontierCriteria(frontier);
    expect(criteria.none).toBeTruthy();
    expect(Object.keys(criteria)).toHaveLength(19);
  });

  it("escalates subtree threshold automatically for huge trees and marks flat trees unusable", () => {
    // 100 groups * 3 leaves = 401 folders -> with targetMaxBranches=30, 100 > 30 so escalates to root? No, 100 groups under 5 super-groups of 80 folders each!
    const huge: Folder[] = [makeFolder("root", "0", "Root", "Root", 0)];
    for (let s = 1; s <= 5; s++) {
      const sId = `super-${s}`;
      huge.push(makeFolder(sId, "root", `Super${s}`, `Root / Super${s}`, s));
      for (let g = 1; g <= 10; g++) {
        const gId = `${sId}-g${g}`;
        huge.push(
          makeFolder(gId, sId, `Grp${g}`, `Root / Super${s} / Grp${g}`, g),
        );
        for (let l = 1; l <= 6; l++) {
          huge.push(
            makeFolder(
              `${gId}-l${l}`,
              gId,
              `Leaf${l}`,
              `Root / Super${s} / Grp${g} / Leaf${l}`,
              l,
            ),
          );
        }
      }
    }
    // At threshold 50: 50 groups (each size 7). With targetMaxBranches=20: escalates to threshold 80 -> 5 super branches (each size 71 <= 80)!
    const frontier = buildAdaptiveFrontier(huge, { targetMaxBranches: 20 });
    expect(frontier.usable).toBe(true);
    expect(frontier.maxSubtreeUsed).toBe(80);
    expect(frontier.branches).toHaveLength(5);

    // Pathological flat tree: 300 sibling folders with no hierarchy -> unusable (graceful fallback)
    const flat = Array.from({ length: 300 }, (_, i) =>
      makeFolder(`flat-${i}`, "0", `Flat ${i}`, `Flat ${i}`, i),
    );
    const flatFrontier = buildAdaptiveFrontier(flat);
    expect(flatFrontier.usable).toBe(false);
  });

  it("handles malformed cyclic parent references without infinite loops", () => {
    const cyclic: Folder[] = [
      makeFolder("a", "b", "A", "A", 0),
      makeFolder("b", "a", "B", "B", 1),
      makeFolder("c", "0", "C", "C", 2),
      makeFolder("d", "c", "D", "C / D", 0),
    ];
    const frontier = buildAdaptiveFrontier(cyclic);
    expect(frontier.branches.length).toBeGreaterThanOrEqual(2);
    expect(
      frontier.expandBranches(
        frontier.branches.map((b) => b.key),
        [],
      ).length,
    ).toBeGreaterThanOrEqual(3);
  });
});
