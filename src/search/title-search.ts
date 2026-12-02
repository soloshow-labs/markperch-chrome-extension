import { representatives } from "../portraits/evidence";
import { Index } from "flexsearch";
import type { Bookmark, Folder, Hit } from "../contracts/domain";
import type { IndexChunk } from "../indexing/types";
import { segmentWords } from "../shared/text";
export function titleTokens(text: string): string[] {
  return segmentWords(text);
}
export function titleIndex() {
  return new Index({
    tokenize: "forward",
    encode: titleTokens,
    fastupdate: false,
  });
}
export async function buildTitleSnapshot(
  rows: Bookmark[],
): Promise<{ key: string; data: string }[]> {
  const index = titleIndex();
  for (const row of rows) index.add(row.id, row.title.slice(0, 4096));
  const chunks: { key: string; data: string }[] = [];
  await index.export(async (key, data) => {
    chunks.push({ key, data });
  });
  return chunks;
}
export function restoreTitleSearch(chunks: IndexChunk[]) {
  const index = titleIndex();
  const records = new Map<string, Bookmark>();
  for (const chunk of chunks) {
    if (chunk.exportKey !== undefined && chunk.serialized !== undefined)
      index.import(chunk.exportKey, chunk.serialized);
    for (const row of chunk.rows ?? []) records.set(row.id, row);
  }
  return (query: string, folders: Folder[], limit = 20): Hit[] => {
    const writable = new Map(
      folders.filter((f) => f.canAddChildren).map((f) => [f.id, f]),
    );
    const scores = new Map<string, number>(),
      counts = new Map<string, number>(),
      urls = new Set<string>();
    const ids = index.search(query, { limit: 200 });
    for (let rank = 0; rank < ids.length; rank++) {
      const row = records.get(String(ids[rank]));
      if (
        !row ||
        !writable.has(row.parentId) ||
        urls.has(row.url) ||
        (counts.get(row.parentId) ?? 0) >= 3
      )
        continue;
      urls.add(row.url);
      counts.set(row.parentId, (counts.get(row.parentId) ?? 0) + 1);
      scores.set(
        row.parentId,
        (scores.get(row.parentId) ?? 0) + 1 / (rank + 10),
      );
    }
    return [...scores]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([id], rank) => {
        const f = writable.get(id)!;
        return {
          folderId: id,
          title: f.title,
          path: f.path,
          rank,
          source: "title",
        };
      });
  };
}
export function profileText(folder: Folder, bookmarks: Bookmark[]): string {
  const samples = representatives(bookmarks, 30);
  const header = `目录：${folder.path.slice(0, 720)}\n代表标题：`;
  const budget = Math.max(
    1,
    Math.floor(
      (1800 - header.length - Math.max(0, samples.length - 1)) /
        Math.max(1, samples.length),
    ),
  );
  return (
    header +
    samples
      .map((b) => b.title.trim().slice(0, Math.min(160, budget)))
      .join("；")
  );
}
