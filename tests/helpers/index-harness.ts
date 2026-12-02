import { harness } from "./harness";
import { CredentialDatabase, Vault } from "../../src/credentials/vault";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
import { Providers } from "../../src/providers/client";
import { Indexer } from "../../src/indexing/scheduler";
import { Mirror } from "../../src/bookmarks/mirror";
import type { PortraitFreshness } from "../../src/recommendation/types";
export async function indexHarness(options?: {
  freshness: () => PortraitFreshness;
  excludedOrigins: string[];
}) {
  const h = await harness();
  h.nodes.set("b1", {
    id: "b1",
    parentId: "folder",
    title: "浏览器自动化 Playwright 教程",
    url: "https://example.test/one",
  });
  const credentials = new CredentialDatabase(
    `index-vault-${crypto.randomUUID()}`,
  );
  const vault = new Vault(credentials, createWriteCoordinator());
  let time = Date.now(),
    calls = 0;
  let ignoredRoots: string[] = [];
  let checkpoint: (point: string) => Promise<void> = async () => {};
  let transport: (body: any) => Promise<unknown> = async (body) => ({
    data: body.input.map((_: string, index: number) => ({
      index,
      embedding: [1, 0.5],
    })),
  });
  const providers = new Providers(async (_config, _path, body) => {
    calls++;
    return transport(body);
  });
  let mirror = new Mirror(h.db, h.g);
  let indexer = new Indexer(
    h.db,
    vault,
    providers,
    () => time,
    (point) => checkpoint(point),
    async () => options?.excludedOrigins ?? [],
    async () => ignoredRoots,
    async () => options?.freshness() ?? "soft",
  );
  return {
    ...h,
    vault,
    credentials,
    get indexer() {
      return indexer;
    },
    get calls() {
      return calls;
    },
    setCheckpoint(fn: typeof checkpoint) {
      checkpoint = fn;
    },
    setTransport(fn: typeof transport) {
      transport = fn;
    },
    async ignoreFolders(ids: string[]) {
      ignoredRoots = [...ids];
      await h.db.meta.put({
        key: "learningScopeRevision",
        value: ((await h.db.meta.get("learningScopeRevision"))?.value ?? 0) + 1,
      });
    },
    async refresh() {
      mirror.invalidate();
      await mirror.refresh();
      await indexer.ensureIndex();
    },
    async finish() {
      for (let n = 0; n < 100 && (await indexer.runBatch("local")); n++) {}
    },
    async configure(model = "fixture") {
      await vault.save({
        capability: "embedding",
        provider: "OpenAI",
        endpoint: "https://example.test/v1",
        model,
        secret: "synthetic-only",
        expectedRevision: (await vault.config("embedding"))?.revision ?? 0,
      });
    },
    async restart() {
      h.db.close();
      await h.db.open();
      time += 61_000;
      mirror = new Mirror(h.db, h.g);
      indexer = new Indexer(
        h.db,
        vault,
        providers,
        () => time,
        (point) => checkpoint(point),
        async () => options?.excludedOrigins ?? [],
        async () => ignoredRoots,
        async () => options?.freshness() ?? "soft",
      );
    },
    close() {
      credentials.close();
      h.close();
    },
  };
}
