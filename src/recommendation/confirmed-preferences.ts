import type { Bookmark, Folder, SaveOperation } from "../contracts/domain";
import { sameBookmark } from "../contracts/domain";
import {
  normalizeText,
  segmentWords,
  stripTrackingParams,
  TOPIC_STOPWORDS,
} from "../shared/text";
import type { Database } from "../storage/database";
import {
  feedbackKind,
  isLearningFeedback,
  type FeedbackKind,
} from "./save-feedback";
import {
  excluded,
  type PageEvidence,
  type RecommendationResult,
} from "./types";

const HISTORY_LIMIT = 200;
function terms(text: string) {
  return new Set(
    segmentWords(text).filter(
      (t) => t.length > 1 && !/^\d+$/.test(t) && !TOPIC_STOPWORDS.has(t),
    ),
  );
}
function pageIdentity(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password)
      return null;
    url.hash = "";
    stripTrackingParams(url.searchParams);
    url.searchParams.sort();
    return url.href;
  } catch {
    return null;
  }
}
export type ConfirmedSample = Pick<
  Bookmark,
  "id" | "url" | "title" | "parentId"
>;
export type PreferenceMatch = {
  folderId: string;
  // Local provenance only; never passed to a provider or returned to the panel.
  samples: { bookmarkId: string; terms: string[] }[];
};
export type PreferenceEvidence = {
  matches: PreferenceMatch[];
  conflictingPages: number;
};

/** Only confirmed saves whose bookmark still has the acknowledged state may contribute. */
async function loadConfirmedHistory(
  db: Database,
  folders: Folder[],
  excludedOrigins: string[],
) {
  const writable = new Set(
    folders.filter((f) => f.canAddChildren).map((f) => f.id),
  );
  return db.transaction(
    "r",
    db.operations,
    db.preferenceEvents,
    db.bookmarks,
    async () => {
      const operations = await db.operations
        .orderBy("updatedAt")
        .reverse()
        .limit(HISTORY_LIMIT)
        .toArray();
      const [events, current] = await Promise.all([
        db.preferenceEvents.bulkGet(operations.map((op) => op.id)),
        db.bookmarks.bulkGet(operations.map((op) => op.after?.id ?? "")),
      ]);
      const records = operations.flatMap(
        (
          op: SaveOperation,
          i,
        ): { sample: ConfirmedSample; kind: FeedbackKind }[] => {
          const b = op.after;
          if (
            events[i]?.status !== "active" ||
            op.phase !== "applied" ||
            !b ||
            !sameBookmark(current[i] ?? null, b) ||
            !writable.has(b.parentId) ||
            excluded(b.url, excludedOrigins)
          )
            return [];
          return [
            {
              sample: {
                id: b.id,
                url: b.url,
                title: b.title.slice(0, 200),
                parentId: b.parentId,
              },
              kind: feedbackKind(op.intent),
            },
          ];
        },
      );
      return { scanned: operations.length, records };
    },
  );
}

export async function loadConfirmedSamples(
  db: Database,
  folders: Folder[],
  excludedOrigins: string[],
) {
  return (await loadConfirmedHistory(db, folders, excludedOrigins)).records
    .filter((r) => isLearningFeedback(r.kind))
    .map((r) => r.sample);
}

export async function confirmedPreferenceSummary(
  db: Database,
  folders: Folder[],
  excludedOrigins: string[],
) {
  const { scanned, records } = await loadConfirmedHistory(
    db,
    folders,
    excludedOrigins,
  );
  const counts: Record<FeedbackKind, number> = {
    manual: 0,
    corrected: 0,
    accepted: 0,
    retained: 0,
    unknown: 0,
  };
  for (const record of records) counts[record.kind]++;
  return {
    scanned,
    valid: records.length,
    counts,
    learningEligible: counts.manual + counts.corrected,
  };
}
export type PreferenceSummary = Awaited<
  ReturnType<typeof confirmedPreferenceSummary>
>;

/** Topic matches, never hostname rules. One URL and one title count at most once. */
export function matchConfirmedSamples(
  samples: ConfirmedSample[],
  page: PageEvidence,
): PreferenceEvidence {
  const queryTitle = normalizeText(page.title.slice(0, 200));
  const titleTerms = terms(page.title.slice(0, 512));
  const queryTerms = terms(
    `${page.title.slice(0, 512)} ${page.description.slice(0, 512)}`,
  );
  const currentPage = pageIdentity(page.url);
  const pages = new Map<string, ConfirmedSample[]>();
  for (const sample of samples.slice(0, HISTORY_LIMIT)) {
    const key = pageIdentity(sample.url);
    if (!key || key === currentPage) continue; // Reopening an existing bookmark cannot vote for itself.
    const group = pages.get(key) ?? [];
    group.push(sample);
    pages.set(key, group);
  }
  const grouped = new Map<
    string,
    { sample: ConfirmedSample; shared: string[] }[]
  >();
  let conflictingPages = 0;
  for (const records of pages.values()) {
    const sample = records[0]!;
    const sampleTerms = terms(sample.title);
    const shared = [...sampleTerms].filter((t) => queryTerms.has(t));
    const titleShared = shared.filter((t) => titleTerms.has(t));
    const exact =
      queryTitle.length >= 4 && normalizeText(sample.title) === queryTitle;
    const multiTopicMatch =
      shared.length >= 2 &&
      titleShared.length >= 1 &&
      shared.length / Math.max(1, sampleTerms.size) >= 0.4;
    // A named tool can form a narrow topic with one word; still needs repeated confirmations to reorder.
    const namedTopic =
      titleTerms.size <= 2 &&
      titleShared.some((t) => /^[a-z][a-z0-9+#.-]{4,}$/i.test(t));
    if (!shared.length || !(exact || multiTopicMatch || namedTopic)) continue;
    if (new Set(records.map((r) => r.parentId)).size !== 1) {
      conflictingPages++;
      continue;
    }
    const rows = grouped.get(sample.parentId) ?? [];
    rows.push({ sample, shared });
    grouped.set(sample.parentId, rows);
  }
  // Identical titles saved in different folders are conflicting evidence, not independent support.
  const titleFolders = new Map<string, Set<string>>();
  for (const [folderId, rows] of grouped)
    for (const { sample } of rows) {
      const key = normalizeText(sample.title),
        ids = titleFolders.get(key) ?? new Set();
      ids.add(folderId);
      titleFolders.set(key, ids);
    }
  const matches: PreferenceMatch[] = [];
  for (const [folderId, rows] of grouped) {
    const seen = new Set<string>();
    const evidence: PreferenceMatch["samples"] = [];
    for (const { sample, shared } of rows) {
      const title = normalizeText(sample.title);
      if (seen.has(title) || titleFolders.get(title)!.size !== 1) continue;
      seen.add(title);
      evidence.push({ bookmarkId: sample.id, terms: shared });
      if (evidence.length === 3) break;
    }
    if (evidence.length) matches.push({ folderId, samples: evidence });
  }
  return { matches, conflictingPages };
}

/** Adjust only already accepted candidates; never add a candidate, reject a folder or call a model. */
export function applyConfirmedPreferences(
  result: RecommendationResult,
  evidence: PreferenceEvidence,
): RecommendationResult {
  if (!result.best || !["complete", "basic"].includes(result.status))
    return result;
  const accepted = [result.best, ...result.alternatives];
  // Conflicting repeated support remains a conflict even outside the accepted set.
  const supported = evidence.matches.filter((m) => m.samples.length >= 2);
  const preferred =
    supported.length === 1 && accepted.includes(supported[0]!.folderId)
      ? supported[0]!.folderId
      : null;
  const applied = !!preferred && preferred !== result.best;
  const ranked = applied
    ? [preferred!, ...accepted.filter((id) => id !== preferred)]
    : accepted;
  return {
    ...result,
    best: ranked[0]!,
    alternatives: ranked.slice(1),
    preference: {
      matchedExamples: evidence.matches.reduce(
        (n, m) => n + m.samples.length,
        0,
      ),
      supportedFolders: supported.length,
      applied,
    },
  };
}
