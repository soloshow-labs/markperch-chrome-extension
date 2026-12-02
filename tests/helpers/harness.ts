import type { BookmarkGateway } from "../../src/bookmarks/gateway";
import { asBookmark } from "../../src/bookmarks/gateway";
import type {
  TreeNode,
  SaveInput,
  CreateFolderInput,
} from "../../src/contracts/domain";
import { Database } from "../../src/storage/database";
import { Mutations } from "../../src/bookmarks/operations";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
export async function harness() {
  const db = new Database(`test-${crypto.randomUUID()}`);
  await db.open();
  const nodes = new Map<string, TreeNode>([
    ["root", { id: "root", title: "" }],
    [
      "bar",
      {
        id: "bar",
        parentId: "root",
        title: "书签栏",
        folderType: "bookmarks-bar",
      },
    ],
    ["folder", { id: "folder", parentId: "bar", title: "测试" }],
  ]);
  let counter = 0,
    creates = 0,
    inverse = 0,
    writes = 0,
    fail = "";
  const g: BookmarkGateway = {
    async getTree() {
      const root = structuredClone(nodes.get("root")!);
      const walk = (n: TreeNode) => {
        n.children = [...nodes.values()]
          .filter((x) => x.parentId === n.id)
          .map((x) => structuredClone(x));
        n.children.forEach(walk);
      };
      walk(root);
      return [root];
    },
    async get(id) {
      return structuredClone(nodes.get(id) ?? null);
    },
    async findExact(url) {
      return [...nodes.values()].filter((x) => x.url === url).map(asBookmark);
    },
    async create(input) {
      creates++;
      writes++;
      const n = { id: `new-${++counter}`, index: 0, ...input };
      nodes.set(n.id, n);
      return structuredClone(n);
    },
    async update(id, changes) {
      writes++;
      inverse++;
      const n = nodes.get(id);
      if (!n) throw Error("missing");
      Object.assign(n, changes);
      return asBookmark(n);
    },
    async move(id, parentId) {
      writes++;
      inverse++;
      const n = nodes.get(id);
      if (!n || !nodes.has(parentId)) throw Error("missing");
      n.parentId = parentId;
      return asBookmark(n);
    },
    async remove(id) {
      writes++;
      inverse++;
      if (!nodes.get(id)?.url) throw Error("not bookmark");
      nodes.delete(id);
    },
  };
  const serial = createWriteCoordinator();
  const createService = () =>
    new Mutations(
      db,
      g,
      serial,
      async () => true,
      () => {},
      async (point) => {
        if (point === fail) {
          fail = "";
          throw Error("simulated crash");
        }
      },
    );
  let service = createService();
  const input: SaveInput = {
    operationId: "save-1",
    sessionId: "valid",
    page: {
      kind: "document",
      tabId: 1,
      documentId: "top",
      url: "https://example.test/",
      revision: 0,
    },
    folderId: "folder",
    title: "原标题",
    url: "https://example.test/",
    target: { kind: "create" },
    feedback: { version: 1, selection: "manual" },
  };
  const folderInput: CreateFolderInput = {
    operationId: "folder-1",
    sessionId: "valid",
    parentId: "bar",
    title: "新目录",
  };
  return {
    db,
    g,
    nodes,
    input,
    folderInput,
    get service() {
      return service;
    },
    get creates() {
      return creates;
    },
    get writes() {
      return writes;
    },
    get inverse() {
      return inverse;
    },
    failAt(point: string) {
      fail = point;
    },
    async restart() {
      db.close();
      await db.open();
      service = createService();
    },
    close() {
      db.close();
    },
  };
}
