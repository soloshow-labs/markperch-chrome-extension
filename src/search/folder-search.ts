import fuzzysort from "fuzzysort";
import { normalize, romanize } from "./normalize";
import type { Folder, Hit } from "../contracts/domain";
export function createFolderSearch(folders: Folder[]) {
  const docs = folders
    .filter((f) => f.canAddChildren)
    .map((folder) => ({
      folder,
      name: fuzzysort.prepare(normalize(folder.title)),
      path: fuzzysort.prepare(normalize(folder.path)),
      roman: fuzzysort.prepare(romanize(folder.path).join(" ")),
    }));
  return (query: string, limit: number): Hit[] => {
    const q = normalize(query).slice(0, 256);
    const n = Math.max(1, Math.min(50, limit));
    if (!q) return [];
    const hits = new Map<string, Hit & { tier: number; score: number }>();
    for (const [key, source] of [
      ["name", "name"],
      ["path", "path"],
      ["roman", "pinyin"],
    ] as const) {
      for (const result of fuzzysort.go(q, docs, {
        key,
        limit: Math.max(n * 4, 100),
        threshold: 0.15,
      })) {
        const f = result.obj.folder;
        const leaf = normalize(f.title);
        const tier =
          source === "name"
            ? leaf === q
              ? 0
              : leaf.includes(q)
                ? 1
                : 2
            : source === "path"
              ? 3
              : 4;
        const old = hits.get(f.id);
        if (
          !old ||
          tier < old.tier ||
          (tier === old.tier && result.score > old.score)
        )
          hits.set(f.id, {
            folderId: f.id,
            title: f.title,
            path: f.path,
            rank: 0,
            source,
            tier,
            score: result.score,
          });
      }
    }
    return [...hits.values()]
      .sort(
        (a, b) =>
          a.tier - b.tier ||
          b.score - a.score ||
          a.path.localeCompare(b.path) ||
          a.folderId.localeCompare(b.folderId),
      )
      .slice(0, n)
      .map(({ tier, score, ...hit }, i) => ({ ...hit, rank: i + 1 }));
  };
}
