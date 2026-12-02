import type { Hit } from "../contracts/domain";
import {
  EXPANSION_STOPWORDS,
  normalizeText,
  segmentWords,
} from "../shared/text";

const SOURCE_PRIORITY: Record<Hit["source"], number> = {
  name: 3,
  path: 2,
  title: 1,
  pinyin: 0,
};

function hitWeight(hit: Hit): number {
  // Pinyin subsequence matches serve interactive keyboard lookup, not automated webpage recall,
  // where English terms frequently false-match long romanized Chinese paths.
  if (hit.source === "pinyin") return 0;
  if (hit.source === "name") return hit.rank <= 2 ? 2.6 : 1.5;
  return 1;
}

/** Shared production/evaluation query expansion and rank fusion. */
export async function lexicalRecall(
  query: string,
  folders: (q: string) => Promise<Hit[]>,
  titles: (q: string) => Promise<Hit[]>,
  titlesBatch?: (
    queries: readonly string[],
    limit?: number,
  ) => Promise<Hit[][]>,
  limit = 20,
) {
  const tokens = [
    ...new Set(
      segmentWords(query).filter(
        (word) => word.length >= 2 && !EXPANSION_STOPWORDS.has(word),
      ),
    ),
  ].slice(0, 6);
  const normalizedQuery = normalizeText(query);
  const titleQueries =
    query.trim() && !(tokens.length === 1 && tokens[0] === normalizedQuery)
      ? [query, ...tokens]
      : tokens;
  const [folderBatches, titleBatches] = await Promise.all([
    Promise.all(tokens.map((token) => folders(token))),
    titlesBatch
      ? titleQueries.length
        ? titlesBatch(titleQueries)
        : Promise.resolve([] as Hit[][])
      : Promise.all(titleQueries.map((q) => titles(q))),
  ]);
  const hits = [...folderBatches.flat(), ...titleBatches.flat()];
  const scores = new Map<string, { hit: Hit; score: number }>();
  for (const hit of hits) {
    const weight = hitWeight(hit);
    if (weight <= 0) continue;
    const previous = scores.get(hit.folderId);
    const bestHit =
      !previous ||
      SOURCE_PRIORITY[hit.source] > SOURCE_PRIORITY[previous.hit.source]
        ? hit
        : previous.hit;
    scores.set(hit.folderId, {
      hit: bestHit,
      score: (previous?.score ?? 0) + weight / (60 + hit.rank),
    });
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, limit))
    .map(({ hit }, rank) => ({ ...hit, rank }));
}
