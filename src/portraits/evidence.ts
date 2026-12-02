import type { Bookmark, Folder } from "../contracts/domain";
import { ignoredFolderSet } from "../bookmarks/learning-scope";
import { ServiceError } from "../providers/config";
import {
  cleanText,
  normalizeText,
  segmentWords,
  stripTrackingParams,
} from "../shared/text";
export const PORTRAIT_VERSION = "portrait-30-10-20-v2";
const NEIGHBOR_TOTAL_BUDGET = 1800;
export function publicURL(value: string): URL | undefined {
  try {
    const u = new URL(value);
    const hostname = u.hostname.replace(/\.+$/, "");
    if (
      !/^https?:$/.test(u.protocol) ||
      u.username ||
      u.password ||
      !hostname.includes(".") ||
      /(^|\.)(localhost|local|localdomain|internal|home\.arpa)$/.test(
        hostname,
      ) ||
      /^(0|10|127|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168)\./.test(hostname)
    )
      return;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
      const [a = 0, b = 0, c = 0] = hostname.split(".").map(Number);
      if (
        a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 192 &&
          ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
        (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113)
      )
        return;
    }
    return u;
  } catch {
    return;
  }
}
function identity(u: URL) {
  u.hash = "";
  stripTrackingParams(u.searchParams);
  u.searchParams.sort();
  return u.href;
}
/** Bounded, deterministic title diversity. A hostname is a soft preference, not a hard cap. */
export function representatives(rows: Bookmark[], limit = 30): Bookmark[] {
  const seenUrls = new Set<string>(),
    seenTitles = new Set<string>();
  const candidates = rows.slice(0, 500).flatMap((row) => {
    const u = publicURL(row.url),
      title = normalizeText(row.title).slice(0, 512);
    if (!u || !title || seenTitles.has(title)) return [];
    const key = identity(u);
    if (seenUrls.has(key)) return [];
    seenUrls.add(key);
    seenTitles.add(title);
    const tokens = new Set(segmentWords(title, false));
    return [{ row, host: u.hostname, tokens }];
  });
  const result: Bookmark[] = [],
    covered = new Set<string>(),
    hosts = new Map<string, number>();
  while (
    result.length < Math.min(30, Math.max(0, limit)) &&
    candidates.length
  ) {
    let best = 0,
      score = -Infinity;
    candidates.forEach((c, i) => {
      const novelty =
        [...c.tokens].filter((t) => !covered.has(t)).length /
        Math.max(1, c.tokens.size);
      const value = novelty + 0.15 / (1 + (hosts.get(c.host) ?? 0));
      if (value > score) {
        best = i;
        score = value;
      }
    });
    const [chosen] = candidates.splice(best, 1);
    result.push(chosen!.row);
    for (const token of chosen!.tokens) covered.add(token);
    hosts.set(chosen!.host, (hosts.get(chosen!.host) ?? 0) + 1);
  }
  return result;
}
export type PortraitNeighborContext = {
  bookmarksByFolder?: ReadonlyMap<string, readonly Bookmark[]>;
};
export type PortraitInput = {
  folder: Folder;
  titles: Bookmark[];
  neighbors: string[];
  sourceHash: string;
  structuralHash?: string;
  neighborHash?: string;
  bookmarkIds?: string[];
  hasPrivacyExclusions?: boolean;
};
async function sha256Hex(data: string): Promise<string> {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
export async function computeStructuralHash(
  folderPath: string,
  neighborPaths: readonly string[],
  excludedOrigins: readonly string[],
  modelRevision: number,
): Promise<string> {
  return sha256Hex(
    JSON.stringify([
      PORTRAIT_VERSION,
      folderPath,
      [...neighborPaths].sort(),
      [...excludedOrigins].sort(),
      modelRevision,
    ]),
  );
}
export type PortraitFingerprints = {
  safe: Bookmark[];
  neighborFolders: Folder[];
  sourceHash: string;
  structuralHash: string;
  bookmarkIds: string[];
};
export async function portraitFingerprints(
  folder: Folder,
  folders: Folder[],
  rows: Bookmark[],
  excludedOrigins: string[],
  modelRevision: number,
  ignoredFolderIds: string[] = [],
): Promise<PortraitFingerprints> {
  const ignored = ignoredFolderSet(folders, ignoredFolderIds);
  if (ignored.has(folder.id)) throw new ServiceError("conflict");
  const safe = rows
    .filter((b) => {
      const u = publicURL(b.url);
      return u && !excludedOrigins.includes(u.origin);
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const neighborFolders = folders
    .filter(
      (f) =>
        !ignored.has(f.id) &&
        f.id !== folder.id &&
        (f.parentId === folder.parentId || f.parentId === folder.id),
    )
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const neighborPaths = neighborFolders.map((f) => f.path);
  const [sourceHash, structuralHash] = await Promise.all([
    sha256Hex(
      JSON.stringify([
        PORTRAIT_VERSION,
        folder.path,
        neighborPaths,
        safe.map((b) => [b.id, b.title, b.url]),
        [...excludedOrigins].sort(),
        modelRevision,
      ]),
    ),
    computeStructuralHash(
      folder.path,
      neighborPaths,
      excludedOrigins,
      modelRevision,
    ),
  ]);
  return {
    safe,
    neighborFolders,
    sourceHash,
    structuralHash,
    bookmarkIds: safe.map((b) => b.id),
  };
}
export async function portraitInput(
  folder: Folder,
  folders: Folder[],
  rows: Bookmark[],
  excludedOrigins: string[],
  modelRevision: number,
  ignoredFolderIds: string[] = [],
  neighborContext?: PortraitNeighborContext,
): Promise<PortraitInput> {
  const { safe, neighborFolders, sourceHash, structuralHash, bookmarkIds } =
    await portraitFingerprints(
      folder,
      folders,
      rows,
      excludedOrigins,
      modelRevision,
      ignoredFolderIds,
    );
  const slicedNeighbors = neighborFolders.slice(0, 12);
  let usedNeighborChars = 0;
  let hasNeighborExamples = false;
  const neighbors: string[] = [];
  for (let i = 0; i < slicedNeighbors.length; i++) {
    const nf = slicedNeighbors[i]!;
    const basePath = nf.path.slice(0, 160);
    const reserveForRest = (slicedNeighbors.length - 1 - i) * 60;
    let entry = basePath;
    const rawBookmarks = neighborContext?.bookmarksByFolder?.get(nf.id);
    if (rawBookmarks?.length) {
      const safeNeighbor = rawBookmarks
        .filter((b) => {
          const u = publicURL(b.url);
          return u && !excludedOrigins.includes(u.origin);
        })
        .sort((a, b) => a.id.localeCompare(b.id));
      const repTitles = representatives(safeNeighbor, 3)
        .map((b) => cleanText(b.title).slice(0, 50))
        .filter(Boolean);
      if (repTitles.length) {
        const candidate = `${basePath} [examples: ${repTitles.join("; ")}]`;
        if (
          usedNeighborChars + candidate.length + reserveForRest <=
          NEIGHBOR_TOTAL_BUDGET
        ) {
          entry = candidate;
          hasNeighborExamples = true;
        }
      }
    }
    if (usedNeighborChars + entry.length > NEIGHBOR_TOTAL_BUDGET) {
      const allowed = NEIGHBOR_TOTAL_BUDGET - usedNeighborChars;
      if (allowed <= 0) break;
      entry = entry.slice(0, allowed);
    }
    usedNeighborChars += entry.length;
    neighbors.push(entry);
  }
  const neighborHash = hasNeighborExamples
    ? await sha256Hex(JSON.stringify([PORTRAIT_VERSION, neighbors]))
    : undefined;
  return {
    folder,
    titles: representatives(safe),
    neighbors,
    sourceHash,
    structuralHash,
    ...(neighborHash ? { neighborHash } : {}),
    bookmarkIds,
    hasPrivacyExclusions:
      excludedOrigins.length > 0 || ignoredFolderIds.length > 0,
  };
}
