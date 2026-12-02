import { describe, expect, it } from "vitest";
import {
  diversify,
  expandShortlistNeighborhood,
  fuse,
} from "../../src/recommendation/fusion";

describe("rank fusion and shortlist neighborhood expansion", () => {
  it("applies weighted RRF without letting deep tail noise outrank a strong #1 match", () => {
    const local = Array.from({ length: 28 }, (_, i) => `l-${i}`);
    local[25] = "tail-noise";
    const reference = Array.from({ length: 30 }, (_, i) => `r-${i}`);
    reference[0] = "strong-ref";
    reference[26] = "tail-noise";

    const ranked = fuse([local, reference], 10, [1, 1.3]);
    expect(ranked[0]).toBe("strong-ref");
    expect(ranked.indexOf("strong-ref")).toBeLessThan(
      ranked.indexOf("tail-noise"),
    );
  });

  it("diversifies immediate branches before appending deferred siblings", () => {
    const ids = ["a1", "a2", "a3", "a4", "b1"];
    const parent = new Map([
      ["a1", "pa"],
      ["a2", "pa"],
      ["a3", "pa"],
      ["a4", "pa"],
      ["b1", "pb"],
    ]);
    expect(diversify(ids, parent, 5)).toEqual(["a1", "a2", "a3", "b1", "a4"]);
  });

  it("expands compact children and non-root siblings around top anchors without disturbing top order", () => {
    const writable = [
      { id: "bar", parentId: "root" },
      { id: "ai", parentId: "bar" },
      { id: "video", parentId: "ai" },
      { id: "avatar", parentId: "video" },
      { id: "avatar-img", parentId: "avatar" },
      { id: "avatar-ui", parentId: "avatar" },
      { id: "avatar-3d", parentId: "avatar" },
      // Top-level sibling under bookmark bar should NOT be expanded as a sibling of "ai".
      { id: "top-unrelated", parentId: "bar" },
    ];
    const counts = new Map([
      ["avatar-ui", 4],
      ["avatar-3d", 2],
      ["top-unrelated", 50],
    ]);
    const expanded = expandShortlistNeighborhood(
      ["avatar-img", "ai"],
      writable,
      counts,
      10,
    );
    // Preserves direct top hits first.
    expect(expanded.slice(0, 2)).toEqual(["avatar-img", "ai"]);
    // Brings in compact non-root siblings of avatar-img and direct child of ai.
    expect(expanded).toContain("avatar-ui");
    expect(expanded).toContain("avatar-3d");
    expect(expanded).toContain("video");
    // Does not pull unrelated top-level siblings of root-bar children.
    expect(expanded).not.toContain("top-unrelated");
  });
});
