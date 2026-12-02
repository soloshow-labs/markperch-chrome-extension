import {
  cleanText,
  normalizeText,
  stripTrackingParams,
  TOPIC_STOPWORDS,
  zhSegmenter,
} from "../shared/text";
import { packPage, exampleDescription } from "./evidence-packing";
import type { PageEvidence } from "./types";

export type PackedPage = ReturnType<typeof packPage>;

export const REFERENCE_VERSION = "filed-reference-v2";
export type ReferenceRecord = {
  id: string;
  folderId: string;
  project: string;
  title: string;
};
export type ReferenceSnippet = {
  id: string;
  project: string;
  cohort: string;
  role: "training" | "query";
  description: string;
  text: string;
};
export type ReferenceExample = {
  id: string;
  project: string;
  title: string;
  excerpt: string;
  source:
    | "cached-description"
    | "cached-description-and-body"
    | "cached-body"
    | "bookmark-title";
  selection: "nearest" | "coverage";
  matchedTerms: string[];
};
export type FolderReferences = {
  folderId: string;
  path: string;
  projects: number;
  describedProjects: number;
  selected: ReferenceExample[];
};
const CJK_SINGLE = /^[\u4e00-\u9fff]$/;
const CJK_SHORT_WORD = /^[\u4e00-\u9fff]{2,3}$/;
const ASCII_TOKEN = /^[a-z0-9][a-z0-9.+_-]*$/;
const GENERIC_QUERY_TAGS = new Set([
  "object",
  "website",
  "webpage",
  "webapplication",
  "softwareapplication",
  "article",
  "techarticle",
  "blogposting",
  "newsarticle",
  "profile",
  "product",
  "中文",
]);

const terms = (s: string) => {
  const cleaned = cleanText(s);
  const out = new Set<string>();
  if (!cleaned) return out;
  let prev = "";
  for (const part of zhSegmenter.segment(cleaned)) {
    if (!part.isWordLike) {
      prev = "";
      continue;
    }
    const rawSeg = part.segment;
    const t = rawSeg.toLowerCase();
    if (t.length > 1 && !TOPIC_STOPWORDS.has(t) && !/^\d+$/.test(t)) {
      out.add(t);
    }
    // Split camelCase / acronym ASCII tokens (e.g. "macFTP" -> "mac", "ftp"; "HTMLParser" -> "html", "parser").
    if (/[a-z][A-Z]|[A-Z]{2,}[a-z]/.test(rawSeg)) {
      const splitParts = rawSeg
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .toLowerCase()
        .split(/\s+/);
      for (const sub of splitParts) {
        if (sub.length > 1 && !TOPIC_STOPWORDS.has(sub) && !/^\d+$/.test(sub)) {
          out.add(sub);
        }
      }
    }
    // Recover contiguous CJK compounds split by Intl.Segmenter (e.g. "发"+"卡" -> "发卡", "数字"+"人" -> "数字人").
    if (prev && CJK_SINGLE.test(t)) {
      if (CJK_SINGLE.test(prev) || CJK_SHORT_WORD.test(prev)) {
        const compound = prev + t;
        if (!TOPIC_STOPWORDS.has(compound)) out.add(compound);
      }
    }
    prev = t;
  }
  return out;
};

function addWeightedTerms(
  target: Map<string, number>,
  source: string,
  weight: number,
) {
  if (!source || weight <= 0) return;
  for (const t of terms(source)) {
    const prev = target.get(t) ?? 0;
    if (weight > prev) target.set(t, weight);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileLeafMatcher(leaf: string): RegExp | null {
  const norm = normalizeText(leaf);
  if (!norm || TOPIC_STOPWORDS.has(norm) || /^\d+$/.test(norm)) return null;
  if (ASCII_TOKEN.test(norm)) {
    // Require >= 3 chars and token boundaries for pure ASCII names so "go"/"ai" don't false-match substrings.
    if (norm.length < 3) return null;
    return new RegExp(`(?<![a-z0-9])${escapeRegExp(norm)}(?![a-z0-9])`, "i");
  }
  if (norm.length < 2) return null;
  return new RegExp(escapeRegExp(norm), "i");
}

const dot = (a: Map<string, number>, b: Map<string, number>) => {
  let value = 0;
  for (const [t, w] of a) value += w * (b.get(t) ?? 0);
  return value;
};
const unit = (values: Map<string, number>) => {
  const norm = Math.hypot(...values.values()) || 1;
  return new Map([...values].map(([t, w]) => [t, w / norm]));
};

/** Canonical identity only; a host is never used as a category or filing rule. */
export function referenceProject(raw: string) {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
    u.hash = "";
    stripTrackingParams(u.searchParams);
    if (u.hostname === "github.com") {
      const parts = u.pathname.split("/").filter(Boolean);
      if (parts.length >= 2)
        return `github:${parts.slice(0, 2).join("/").toLowerCase()}`;
    }
    u.searchParams.sort();
    return u.href;
  } catch {
    return null;
  }
}

/** Construct from an explicitly isolated historical cohort, never query answers. No IO. */
export function createReferenceLibrary(
  folders: { id: string; path: string }[],
  records: ReferenceRecord[],
  snippets: ReferenceSnippet[],
  options: { cohort: string; excludedProjects?: ReadonlySet<string> },
) {
  if (!options.cohort || records.length > 50_000 || folders.length > 10_000)
    throw Error("目录参考库范围超过限制。");
  const allowed = new Map(folders.map((f) => [f.id, f.path]));
  if (allowed.size !== folders.length) throw Error("目录参考库含重复目录。");
  const cached = new Map<string, ReferenceSnippet>();
  for (const s of snippets) {
    if (
      s.role !== "training" ||
      s.cohort !== options.cohort ||
      !s.project ||
      options.excludedProjects?.has(s.project)
    )
      continue;
    const old = cached.get(s.id);
    if (old && old.project !== s.project) throw Error("缓存来源项目冲突。");
    if (!old || (!old.description && s.description)) cached.set(s.id, s);
  }
  const ids = new Set<string>();
  const identities = new Map<string, string>();
  const groups = new Map<
    string,
    Map<string, Omit<ReferenceExample, "selection" | "matchedTerms">>
  >();
  for (const r of records) {
    const key = `${r.folderId}\0${r.id}`;
    if (
      !r.id ||
      !r.project ||
      ids.has(key) ||
      (identities.has(r.id) && identities.get(r.id) !== r.project)
    )
      throw Error("参考收藏缺少身份或重复。");
    ids.add(key);
    identities.set(r.id, r.project);
    if (!allowed.has(r.folderId) || options.excludedProjects?.has(r.project))
      continue;
    const title = cleanText(exampleDescription(r.title)).slice(0, 512);
    if (!title) continue;
    const s = cached.get(r.id);
    const valid = s?.project === r.project ? s : undefined;
    const description = cleanText(valid?.description.slice(0, 512) ?? "");
    const body = valid?.text
      ? packPage({ title, description, headings: [], text: valid.text }).text
      : "";
    // Reserve room for actual body facts even when metadata is present. The
    // provider's 260-character projection must not cut away the body again.
    const bodyText = cleanText(body);
    const supplement = bodyText
      .toLowerCase()
      .startsWith(description.toLowerCase())
      ? bodyText.slice(description.length).trim()
      : bodyText;
    const combined = !!description && !!supplement;
    const prefix = combined ? description.slice(0, 100) : description;
    const excerpt = combined
      ? `${prefix} ${supplement.slice(0, 259 - prefix.length)}`
      : (description || bodyText).slice(0, 260);
    const row = {
      id: r.id,
      project: r.project,
      title,
      excerpt,
      source: combined
        ? ("cached-description-and-body" as const)
        : description
          ? ("cached-description" as const)
          : excerpt
            ? ("cached-body" as const)
            : ("bookmark-title" as const),
    };
    const byProject = groups.get(r.folderId) ?? new Map();
    const old = byProject.get(r.project);
    // Multiple URLs for one project cannot manufacture independent support.
    if (
      !old ||
      (!old.excerpt && excerpt) ||
      (!!old.excerpt === !!excerpt && r.id.localeCompare(old.id) < 0)
    )
      byProject.set(r.project, row);
    groups.set(r.folderId, byProject);
  }
  const df = new Map<string, number>();
  const raw = [...groups].flatMap(([folderId, rows]) =>
    [...rows.values()].map((row) => ({
      ...row,
      folderId,
      terms: terms(row.title + " " + row.excerpt),
    })),
  );
  const folderSpecs = new Map<
    string,
    { termWeights: Map<string, number>; leafMatcher: RegExp | null }
  >();
  for (const [folderId, path] of allowed) {
    const segments = path
      .split(" / ")
      .map((s) => s.trim())
      .filter(Boolean);
    const leaf = segments[segments.length - 1] ?? "";
    // Skip root bookmark bar container segment when path has hierarchy.
    const ancestors =
      segments.length > 2 ? segments.slice(1, -1).join(" ") : "";
    const termWeights = new Map<string, number>();
    addWeightedTerms(termWeights, leaf, 2.2);
    addWeightedTerms(termWeights, ancestors, 0.9);
    folderSpecs.set(folderId, {
      termWeights,
      leafMatcher: compileLeafMatcher(leaf),
    });
  }
  const docCount = raw.length + folderSpecs.size;
  for (const r of raw) for (const t of r.terms) df.set(t, (df.get(t) ?? 0) + 1);
  for (const spec of folderSpecs.values()) {
    for (const t of spec.termWeights.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const idf = (t: string) =>
    1 + Math.log((1 + docCount) / (1 + (df.get(t) ?? 0)));
  const vector = (ts: Set<string>) =>
    unit(new Map([...ts].filter((t) => df.has(t)).map((t) => [t, idf(t)])));
  const weightedVector = (weights: Map<string, number>) =>
    unit(
      new Map(
        [...weights]
          .filter(([t]) => df.has(t))
          .map(([t, w]) => [t, w * idf(t)]),
      ),
    );
  const indexed = new Map<
    string,
    ((typeof raw)[number] & { vector: Map<string, number> })[]
  >();
  for (const r of raw) {
    const rows = indexed.get(r.folderId) ?? [];
    rows.push({ ...r, vector: vector(r.terms) });
    indexed.set(r.folderId, rows);
  }
  for (const rows of indexed.values())
    rows.sort((a, b) => a.id.localeCompare(b.id));
  const folderIndex = new Map<
    string,
    { vector: Map<string, number>; leafMatcher: RegExp | null }
  >();
  for (const [folderId, spec] of folderSpecs) {
    folderIndex.set(folderId, {
      vector: weightedVector(spec.termWeights),
      leafMatcher: spec.leafMatcher,
    });
  }
  const queryCache = new WeakMap<
    PackedPage,
    {
      tagsKey: string;
      queryTerms: Set<string>;
      queryVector: Map<string, number>;
      normTitle: string;
      normMeta: string;
    }
  >();
  const resolveQuery = (
    page: Pick<PageEvidence, "title" | "description" | "headings" | "text"> &
      Partial<Pick<PageEvidence, "tags">>,
    precomputedPacked?: PackedPage,
  ) => {
    const tagsKey = (page.tags ?? []).join("\0");
    const cachedQuery = precomputedPacked
      ? queryCache.get(precomputedPacked)
      : undefined;
    if (cachedQuery && cachedQuery.tagsKey === tagsKey) return cachedQuery;
    const packed = precomputedPacked ?? packPage(page);
    const cleanTags = (page.tags ?? [])
      .filter((t) => !GENERIC_QUERY_TAGS.has(normalizeText(t)))
      .join(" ");
    const queryWeights = new Map<string, number>();
    addWeightedTerms(queryWeights, packed.title, 2.5);
    addWeightedTerms(queryWeights, packed.description, 1.6);
    addWeightedTerms(queryWeights, packed.headings.join(" "), 1.5);
    addWeightedTerms(queryWeights, cleanTags, 1.1);
    addWeightedTerms(queryWeights, packed.text, 0.65);
    const queryTerms = new Set(queryWeights.keys());
    const queryVector = weightedVector(queryWeights);
    const normTitle = normalizeText(packed.title);
    const normMeta = normalizeText(
      [packed.description, ...packed.headings].filter(Boolean).join(" "),
    );
    const entry = { tagsKey, queryTerms, queryVector, normTitle, normMeta };
    if (precomputedPacked) queryCache.set(precomputedPacked, entry);
    return entry;
  };
  return {
    version: REFERENCE_VERSION,
    inventory: {
      folders: allowed.size,
      records: raw.length,
      described: raw.filter((r) => r.excerpt).length,
    },
    select(
      ids: string[],
      page: Pick<PageEvidence, "title" | "description" | "headings" | "text"> &
        Partial<Pick<PageEvidence, "tags">>,
      excludedProjects: ReadonlySet<string> = new Set(),
      precomputedPacked?: PackedPage,
    ): FolderReferences[] {
      if (
        ids.length > 255 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !allowed.has(id))
      )
        throw Error("参考库候选目录无效。");
      const { queryTerms, queryVector } = resolveQuery(page, precomputedPacked);
      return ids.map((folderId) => {
        const rows = (indexed.get(folderId) ?? []).filter(
          (r) => !excludedProjects.has(r.project),
        );
        const ranked = rows
          .map((r) => ({ r, score: dot(queryVector, r.vector) }))
          .sort((a, b) => b.score - a.score || a.r.id.localeCompare(b.r.id));
        const chosen: {
          r: (typeof rows)[number];
          selection: ReferenceExample["selection"];
        }[] = [];
        for (const { r, score } of ranked) {
          if (score <= 0 || chosen.length >= 2) break;
          if (
            chosen.some(
              (x) => normalizeText(x.r.title) === normalizeText(r.title),
            )
          )
            continue;
          chosen.push({ r, selection: "nearest" });
        }
        // Preserve a different positive use as evidence, without inventing a cluster name.
        while (chosen.length < 3) {
          const coverage = rows
            .filter(
              (r) =>
                !chosen.some(
                  (x) =>
                    x.r.project === r.project ||
                    normalizeText(x.r.title) === normalizeText(r.title),
                ),
            )
            .map((r) => ({
              r,
              novelty: chosen.length
                ? 1 - Math.max(...chosen.map((x) => dot(r.vector, x.r.vector)))
                : Number(!!r.excerpt),
            }))
            .sort(
              (a, b) =>
                b.novelty - a.novelty ||
                Number(!!b.r.excerpt) - Number(!!a.r.excerpt) ||
                a.r.id.localeCompare(b.r.id),
            );
          if (!coverage[0]) break;
          chosen.push({ r: coverage[0].r, selection: "coverage" });
        }
        return {
          folderId,
          path: allowed.get(folderId)!,
          projects: rows.length,
          describedProjects: rows.filter((r) => r.excerpt).length,
          selected: chosen.map(({ r, selection }) => ({
            id: r.id,
            project: r.project,
            title: r.title,
            excerpt: r.excerpt,
            source: r.source,
            selection,
            matchedTerms: [...r.terms]
              .filter((t) => queryTerms.has(t))
              .slice(0, 12),
          })),
        };
      });
    },
    /**
     * Ranks folders directly by TF-IDF similarity of their historical bookmark titles against the page.
     * Bridges cross-lingual gaps (e.g. English webpage vs. Chinese folder holding English bookmarks)
     * with zero network calls.
     */
    rankFolders(
      page: Pick<PageEvidence, "title" | "description" | "headings" | "text"> &
        Partial<Pick<PageEvidence, "tags">>,
      limit = 15,
      excludedProjects: ReadonlySet<string> = new Set(),
      precomputedPacked?: PackedPage,
    ): string[] {
      const { queryTerms, queryVector, normTitle, normMeta } = resolveQuery(
        page,
        precomputedPacked,
      );
      if (!queryTerms.size && !normTitle && !normMeta) return [];
      const scored: { folderId: string; score: number }[] = [];
      for (const [folderId, folderEntry] of folderIndex) {
        const rows = indexed.get(folderId);
        let top1 = 0;
        let top2 = 0;
        let top3 = 0;
        if (rows && queryVector.size) {
          for (const r of rows) {
            if (excludedProjects.has(r.project)) continue;
            const s = dot(queryVector, r.vector);
            if (s > top1) {
              top3 = top2;
              top2 = top1;
              top1 = s;
            } else if (s > top2) {
              top3 = top2;
              top2 = s;
            } else if (s > top3) {
              top3 = s;
            }
          }
        }
        const bmScore = top1 + 0.35 * top2 + 0.15 * top3;
        const pathSim =
          queryVector.size && folderEntry.vector.size
            ? dot(queryVector, folderEntry.vector)
            : 0;
        let leafBonus = 0;
        if (folderEntry.leafMatcher) {
          if (normTitle && folderEntry.leafMatcher.test(normTitle)) {
            leafBonus = 0.5;
          } else if (normMeta && folderEntry.leafMatcher.test(normMeta)) {
            leafBonus = 0.22;
          }
        }
        const score = bmScore + pathSim * 0.85 + leafBonus;
        if (score > 0) scored.push({ folderId, score });
      }
      return scored
        .sort(
          (a, b) => b.score - a.score || a.folderId.localeCompare(b.folderId),
        )
        .slice(0, limit)
        .map((x) => x.folderId);
    },
  };
}

/** Provider projection omits internal identities and URL fields. Source text remains data. */
export function referenceCriterion(
  reference: FolderReferences,
  inferredPurpose?: string,
) {
  return JSON.stringify({
    path: reference.path,
    ...(inferredPurpose
      ? {
          inferredPurpose: cleanText(inferredPurpose).slice(0, 240),
          purposeSource: "unverified model interpretation",
        }
      : {}),
    historicalExamples: reference.selected.map((e) => ({
      title: e.title.slice(0, 180),
      excerpt: e.excerpt.slice(0, 260),
      source: e.source,
      role: e.selection,
    })),
    evidence: reference.selected.length
      ? reference.selected.some((e) => !!e.excerpt)
        ? "has-cached-excerpts"
        : "titles-only"
      : "no-examples",
  });
}
