import type { Folder } from "../contracts/domain";
import { cleanText } from "../shared/text";

const DEFAULT_SUBTREE_THRESHOLDS = [50, 80, 120, 200, 350] as const;

export type FrontierBranch = {
  key: string;
  folder: Folder;
  subtreeIds: string[];
  childTitles: string[];
  label: string;
};

export type AdaptiveFrontier = {
  branches: FrontierBranch[];
  usable: boolean;
  maxSubtreeUsed: number;
  skeletonText: string;
  branchByKey: ReadonlyMap<string, FrontierBranch>;
  folderToBranchKey: ReadonlyMap<string, string>;
  expandedAncestors: ReadonlySet<string>;
  expandBranches: (
    branchKeys: readonly string[],
    supplementIds: readonly string[],
    folderCounts?: ReadonlyMap<string, number>,
    maxFolders?: number,
  ) => Folder[];
};

export type AdaptiveFrontierOptions = {
  /** Maximum branch entries in the routing frontier (default 220, safely below 255 choice caps). */
  targetMaxBranches?: number;
  /** Number of child folder titles previewed per branch (default 4). */
  maxChildPreviews?: number;
  /** Max Unicode code points per previewed child folder title (default 18). */
  maxChildTitleChars?: number;
  /** Max Unicode code points per branch path (default 140). */
  maxPathChars?: number;
};

/** Codepoint-safe text truncation that never splits UTF-16 surrogate pairs (e.g. emoji). */
export function safeChars(value: string, maxCodePoints: number): string {
  if (maxCodePoints <= 0) return "";
  const cleaned = cleanText(value);
  if (cleaned.length <= maxCodePoints) return cleaned;
  return Array.from(cleaned).slice(0, maxCodePoints).join("");
}

/**
 * Compress a hierarchical bookmark tree into a bounded semantic branch frontier.
 * Large branches whose subtree exceeds the adaptive threshold expand one level
 * deeper until the entire tree is covered by <= targetMaxBranches compact nodes.
 */
export function buildAdaptiveFrontier(
  folders: readonly Folder[],
  options: AdaptiveFrontierOptions = {},
): AdaptiveFrontier {
  const targetMaxBranches = Math.max(
    8,
    Math.min(240, options.targetMaxBranches ?? 220),
  );
  const maxChildPreviews = Math.max(0, options.maxChildPreviews ?? 4);
  const maxChildTitleChars = Math.max(6, options.maxChildTitleChars ?? 18);
  const maxPathChars = Math.max(40, options.maxPathChars ?? 140);

  const byId = new Map<string, Folder>();
  for (const f of folders) byId.set(f.id, f);

  const children = new Map<string, Folder[]>();
  const roots: Folder[] = [];
  for (const f of folders) {
    if (byId.has(f.parentId) && f.parentId !== f.id) {
      const list = children.get(f.parentId) ?? [];
      list.push(f);
      children.set(f.parentId, list);
    } else {
      roots.push(f);
    }
  }

  const subtreeIds = new Map<string, string[]>();
  const visiting = new Set<string>();
  const collectSubtree = (id: string): string[] => {
    const cached = subtreeIds.get(id);
    if (cached) return cached;
    if (visiting.has(id)) return [];
    visiting.add(id);
    const list = [id];
    for (const child of children.get(id) ?? []) {
      list.push(...collectSubtree(child.id));
    }
    visiting.delete(id);
    subtreeIds.set(id, list);
    return list;
  };
  for (const r of roots) collectSubtree(r.id);
  for (const f of folders) {
    if (!subtreeIds.has(f.id)) collectSubtree(f.id);
  }

  const buildAtThreshold = (maxSubtree: number) => {
    const picked: Folder[] = [];
    const expandedAncestors = new Set<string>();
    const covered = new Set<string>();
    const expand = (node: Folder) => {
      if (covered.has(node.id)) return;
      const kids = children.get(node.id) ?? [];
      const sub = subtreeIds.get(node.id) ?? [node.id];
      if (kids.length > 0 && sub.length > maxSubtree) {
        covered.add(node.id);
        expandedAncestors.add(node.id);
        for (const kid of kids) expand(kid);
      } else {
        picked.push(node);
        for (const id of sub) covered.add(id);
      }
    };
    for (const r of roots) expand(r);
    for (const f of folders) {
      if (!covered.has(f.id)) {
        picked.push(f);
        for (const id of subtreeIds.get(f.id) ?? [f.id]) covered.add(id);
      }
    }
    return { picked, expandedAncestors };
  };

  let chosenThreshold: number = DEFAULT_SUBTREE_THRESHOLDS[0];
  let best = buildAtThreshold(chosenThreshold);
  for (const threshold of DEFAULT_SUBTREE_THRESHOLDS) {
    const attempt = buildAtThreshold(threshold);
    chosenThreshold = threshold;
    best = attempt;
    if (attempt.picked.length <= targetMaxBranches) break;
  }

  const branchByKey = new Map<string, FrontierBranch>();
  const folderToBranchKey = new Map<string, string>();
  const branches: FrontierBranch[] = best.picked.map((folder, index) => {
    const key = `b${index}`;
    const sub = subtreeIds.get(folder.id) ?? [folder.id];
    const childTitles = (children.get(folder.id) ?? []).map((c) => c.title);
    const pathLabel = safeChars(folder.path, maxPathChars);
    const preview =
      maxChildPreviews > 0 && childTitles.length > 0
        ? ` [${sub.length - 1} sub: ${childTitles
            .slice(0, maxChildPreviews)
            .map((t) => safeChars(t, maxChildTitleChars))
            .join(", ")}${childTitles.length > maxChildPreviews ? "..." : ""}]`
        : "";
    const label = `${pathLabel}${preview}`;
    const entry: FrontierBranch = {
      key,
      folder,
      subtreeIds: sub,
      childTitles,
      label,
    };
    branchByKey.set(key, entry);
    for (const id of sub) {
      if (!folderToBranchKey.has(id)) folderToBranchKey.set(id, key);
    }
    return entry;
  });

  const skeletonText = branches.map((b) => `${b.key}: ${b.label}`).join("\n");
  const usable =
    branches.length >= 2 &&
    branches.length <= targetMaxBranches &&
    branches.length <= Math.floor(folders.length * 0.7);

  const expandBranches = (
    branchKeys: readonly string[],
    supplementIds: readonly string[],
    folderCounts?: ReadonlyMap<string, number>,
    maxFolders = 160,
  ): Folder[] => {
    const cap = Math.max(1, maxFolders);
    const selectedIds: string[] = [];
    const seen = new Set<string>();
    const push = (id: string) => {
      if (seen.has(id) || selectedIds.length >= cap) return;
      if (!byId.has(id)) return;
      seen.add(id);
      selectedIds.push(id);
    };

    for (const key of branchKeys) {
      const branch = branchByKey.get(key);
      if (!branch) continue;
      for (const id of branch.subtreeIds) push(id);
      // Include any expanded ancestor along this branch if it holds bookmarks directly.
      let ancestorId = branch.folder.parentId;
      let guard = 0;
      while (ancestorId && guard++ < 32) {
        if (
          best.expandedAncestors.has(ancestorId) &&
          (folderCounts?.get(ancestorId) ?? 0) > 0
        ) {
          push(ancestorId);
        }
        ancestorId = byId.get(ancestorId)?.parentId ?? "";
      }
    }

    // Union top local/semantic recall hits for cross-branch recall safety.
    let addedSupplements = 0;
    for (const id of supplementIds) {
      if (addedSupplements >= 15 || selectedIds.length >= cap) break;
      if (!seen.has(id) && byId.has(id)) {
        seen.add(id);
        selectedIds.push(id);
        addedSupplements++;
      }
    }

    return selectedIds.map((id) => byId.get(id)!).filter(Boolean);
  };

  return {
    branches,
    usable,
    maxSubtreeUsed: chosenThreshold,
    skeletonText,
    branchByKey,
    folderToBranchKey,
    expandedAncestors: best.expandedAncestors,
    expandBranches,
  };
}

/** Build a TypeSafe Jev `/systemone` choice map from a branch frontier. */
export function formatFrontierCriteria(
  frontier: AdaptiveFrontier,
  noneLabel = "None of these bookmark branches fits this webpage.",
): Record<string, string> {
  const criteria: Record<string, string> = { none: noneLabel };
  for (const branch of frontier.branches) {
    criteria[branch.key] = branch.label;
  }
  return criteria;
}
