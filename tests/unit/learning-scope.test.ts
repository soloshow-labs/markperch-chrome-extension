import { expect, it } from "vitest";
import {
  ignoredFolderSet,
  learningFolders,
} from "../../src/bookmarks/learning-scope";
import type { Folder } from "../../src/contracts/domain";
const f = (id: string, parentId: string, path = id): Folder => ({
  id,
  parentId,
  path,
  title: id,
  index: 0,
  revision: 0,
  canAddChildren: true,
  canModifySelf: true,
});

it("tracks renamed/moved roots and new descendants by ID, not similar path names", () => {
  const folders = [
    f("ignore", "new-parent", "Renamed"),
    f("child", "ignore"),
    f("grandchild", "child"),
    f("similar", "other", "Renamed / child"),
  ];
  expect([...ignoredFolderSet(folders, ["ignore"])].sort()).toEqual([
    "child",
    "grandchild",
    "ignore",
  ]);
  expect(learningFolders(folders, ["ignore"]).map((x) => x.id)).toEqual([
    "similar",
  ]);
  expect(learningFolders(folders, [])).toEqual(folders);
  expect(
    learningFolders([f("child", "elsewhere")], ["ignore"]).map((x) => x.id),
  ).toEqual(["child"]);
});
it("terminates on cycles, nested selections and removed root IDs", () => {
  const ignored = ignoredFolderSet(
    [f("a", "b"), f("b", "a")],
    ["a", "b", "missing"],
  );
  expect([...ignored].sort()).toEqual(["a", "b", "missing"]);
});
