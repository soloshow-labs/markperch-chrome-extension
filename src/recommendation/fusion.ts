/** Rank fusion, never compare raw probabilities from different Choice groups. */
export function fuse(
  lists: string[][],
  limit: number,
  weights?: readonly number[],
): string[] {
  const scores = new Map<string, number>();
  lists.forEach((list, listIndex) => {
    const weight = weights?.[listIndex] ?? 1;
    if (weight <= 0) return;
    [...new Set(list)].forEach((id, rank) =>
      scores.set(id, (scores.get(id) ?? 0) + weight / (20 + rank)),
    );
  });
  return [...scores]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id]) => id);
}

/** Supplementary retrieval cannot let one immediate branch occupy every slot. */
export function diversify(
  ids: string[],
  parent: Map<string, string>,
  limit: number,
) {
  const selected: string[] = [],
    deferred: string[] = [];
  const counts = new Map<string, number>();
  for (const id of ids) {
    const branch = parent.get(id) ?? id;
    if ((counts.get(branch) ?? 0) < 3) {
      selected.push(id);
      counts.set(branch, (counts.get(branch) ?? 0) + 1);
    } else deferred.push(id);
  }
  return [...selected, ...deferred].slice(0, limit);
}

/**
 * On large trees (>350 folders), fills trailing shortlist slots with compact
 * direct children and non-root siblings of the highest-confidence recalled anchors
 * without disturbing the top direct ranking.
 */
export function expandShortlistNeighborhood(
  recalled: readonly string[],
  writable: readonly { id: string; parentId: string }[],
  folderCounts?: ReadonlyMap<string, number>,
  limit = 48,
): string[] {
  if (recalled.length === 0 || limit <= 0) return [];
  const writableSet = new Set<string>();
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  for (const f of writable) {
    writableSet.add(f.id);
    parentOf.set(f.id, f.parentId);
    const list = childrenOf.get(f.parentId) ?? [];
    list.push(f.id);
    childrenOf.set(f.parentId, list);
  }
  const countOf = (id: string) => folderCounts?.get(id) ?? 0;
  const reserve = Math.min(10, Math.floor(limit / 4));
  const directKeep = Math.min(recalled.length, Math.max(1, limit - reserve));
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (id: string): boolean => {
    if (out.length >= limit || seen.has(id) || !writableSet.has(id))
      return false;
    seen.add(id);
    out.push(id);
    return true;
  };
  for (const id of recalled.slice(0, directKeep)) push(id);

  // Gather compact children & non-root siblings around top anchor hits.
  const recalledRank = new Map(recalled.map((id, idx) => [id, idx]));
  const neighborPool: string[] = [];
  const queued = new Set<string>(seen);
  const sortCandidates = (ids: readonly string[]) =>
    [...ids].sort(
      (a, b) =>
        (recalledRank.get(a) ?? 9999) - (recalledRank.get(b) ?? 9999) ||
        countOf(b) - countOf(a) ||
        a.localeCompare(b),
    );
  const anchors = recalled.slice(0, Math.min(8, limit));
  for (const anchorId of anchors) {
    let addedForAnchor = 0;
    const directChildren = childrenOf.get(anchorId) ?? [];
    if (directChildren.length > 0 && directChildren.length <= 12) {
      for (const childId of sortCandidates(directChildren)) {
        if (addedForAnchor >= 3) break;
        if (queued.has(childId)) continue;
        queued.add(childId);
        neighborPool.push(childId);
        addedForAnchor++;
      }
    }
    const parentId = parentOf.get(anchorId);
    // Only expand siblings when parent is at least one level below top-level containers.
    const grandParentId = parentId ? parentOf.get(parentId) : undefined;
    const siblings = parentId ? (childrenOf.get(parentId) ?? []) : [];
    if (
      parentId &&
      grandParentId &&
      writableSet.has(parentId) &&
      writableSet.has(grandParentId) &&
      siblings.length > 1 &&
      siblings.length <= 10
    ) {
      for (const sibId of sortCandidates(siblings)) {
        if (addedForAnchor >= 4) break;
        if (queued.has(sibId)) continue;
        queued.add(sibId);
        neighborPool.push(sibId);
        addedForAnchor++;
      }
    }
  }

  for (const id of neighborPool) {
    if (out.length >= limit) break;
    push(id);
  }
  for (const id of recalled.slice(directKeep)) {
    if (out.length >= limit) break;
    push(id);
  }
  return out;
}
