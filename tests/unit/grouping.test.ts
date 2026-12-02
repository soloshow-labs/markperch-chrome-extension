import { expect, it } from "vitest";
import { groupFolders, estimate } from "../../src/recommendation/grouping";
const options = {
  maximumChoices: 255,
  noneSlots: 1,
  contextBudget: 24000,
  stateCost: 1000,
  estimate,
};
it("covers every directory including parents and empty folders with space for none", () => {
  const items = Array.from({ length: 600 }, (_, i) => ({
    id: String(i),
    description: `目录 ${i}`,
  }));
  const groups = groupFolders(items, options);
  expect(groups.every((g) => g.length + 1 <= 255)).toBe(true);
  expect(groups.flat()).toEqual(items);
  expect(new Set(groups.flat().map((f) => f.id)).size).toBe(600);
  expect(
    groupFolders(items, { ...options, contextBudget: 2000 }).length,
  ).toBeGreaterThan(groups.length);
});
it("fails explicitly rather than silently dropping an oversized directory", () => {
  expect(() =>
    groupFolders([{ id: "a", description: "x".repeat(30000) }], options),
  ).toThrow("context-budget");
});
