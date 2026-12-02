import { publicPageURL, type PageEvidence } from "../recommendation/types";
import { packPage } from "../recommendation/evidence-packing";
import { EXPANSION_STOPWORDS, cleanText, segmentWords } from "../shared/text";

/** Generic document/schema metadata tags that should not consume recall expansion slots. */
const METADATA_TAG_NOISE = new Set([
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

function takeUniqueTokens(
  source: string,
  seen: Set<string>,
  out: string[],
  limit: number,
  extraStopwords?: ReadonlySet<string>,
) {
  if (!source || out.length >= limit) return;
  for (const word of segmentWords(source, false)) {
    if (out.length >= limit) break;
    if (word.length < 2 || word.length > 48) continue;
    const lower = word.toLowerCase();
    if (
      EXPANSION_STOPWORDS.has(lower) ||
      extraStopwords?.has(lower) ||
      seen.has(lower)
    )
      continue;
    seen.add(lower);
    out.push(word);
  }
}

const MAX_QUERY_LEN = 256;
const MAX_SLOT_PREFIX_LEN = 96;
const MIN_ORIGINAL_RESERVE = 48;

function joinBoundedSlots(
  slots: string[],
  maxLen = MAX_SLOT_PREFIX_LEN,
): string {
  const kept: string[] = [];
  let len = 0;
  for (const token of slots) {
    const nextLen = kept.length === 0 ? token.length : len + 1 + token.length;
    if (kept.length > 0 && nextLen > maxLen) break;
    kept.push(token);
    len = nextLen;
  }
  return kept.join(" ");
}

function allocateExpansionSlots(
  tags: string,
  title: string,
  description: string,
): string {
  const seen = new Set<string>();
  const slots: string[] = [];
  // Pass 1: reserve slots per tier (tags: 3 -> title: 2 -> description: 1)
  takeUniqueTokens(tags, seen, slots, 3, METADATA_TAG_NOISE);
  takeUniqueTokens(title, seen, slots, Math.min(6, slots.length + 2));
  takeUniqueTokens(description, seen, slots, Math.min(6, slots.length + 1));
  // Pass 2: cascade remaining slots in priority order tags -> title -> description
  takeUniqueTokens(tags, seen, slots, 6, METADATA_TAG_NOISE);
  takeUniqueTokens(title, seen, slots, 6);
  takeUniqueTokens(description, seen, slots, 6);
  return joinBoundedSlots(slots, MAX_SLOT_PREFIX_LEN);
}

function safeSlice(value: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  if (value.length <= maxLen) return value;
  const sliced = value.slice(0, maxLen);
  return /[\uD800-\uDBFF]$/.test(sliced) ? sliced.slice(0, -1) : sliced;
}

function hasTopicalTagToken(tag: string): boolean {
  for (const word of segmentWords(tag, false)) {
    if (word.length < 2 || word.length > 48) continue;
    const lower = word.toLowerCase();
    if (EXPANSION_STOPWORDS.has(lower) || METADATA_TAG_NOISE.has(lower))
      continue;
    return true;
  }
  return false;
}

function cleanTopicalTags(tags: readonly string[] | undefined): string {
  if (!tags?.length) return "";
  return cleanText(tags.filter(hasTopicalTagToken).join(" "));
}

/** Keep identity context and reserve bounded space for the page's stated purpose. */
export function pageRecallQuery(
  page: Pick<PageEvidence, "title" | "headings" | "url"> &
    Partial<Pick<PageEvidence, "description" | "text" | "tags">>,
) {
  const titleText = cleanText(page.title);
  const headingsText = cleanText(page.headings.join(" "));
  const tagPart = cleanTopicalTags(page.tags);
  const description = cleanText(page.description ?? "");
  const fallbackText =
    !tagPart && !description && page.text?.trim()
      ? cleanText(
          packPage({
            title: page.title,
            description: "",
            headings: page.headings,
            text: page.text,
          }).text,
        )
      : "";
  const descOrFallback = description || fallbackText;
  const url = publicPageURL(page.url);

  if (!tagPart && !descOrFallback) {
    const original = `${page.title} ${page.headings.join(" ")}`.trim();
    const withUrl = url && original ? `${original} ${url}` : original || url;
    if (url && withUrl.length <= MAX_QUERY_LEN) return withUrl;
    return safeSlice(original || url, MAX_QUERY_LEN).trim();
  }

  const slotPrefix = allocateExpansionSlots(tagPart, titleText, descOrFallback);
  const boundedTags = safeSlice(tagPart, 96).trim();
  const boundedDesc = safeSlice(descOrFallback, 120).trim();
  const contextRaw = safeSlice(
    [boundedTags, boundedDesc].filter(Boolean).join(" "),
    160,
  ).trim();
  const originalRaw = [titleText, headingsText].filter(Boolean).join(" ");
  const minOrig = Math.min(originalRaw.length, MIN_ORIGINAL_RESERVE);

  const slotLen = slotPrefix.length;
  const withMinOrigLen =
    slotLen > 0 && minOrig > 0 ? slotLen + 1 + minOrig : slotLen + minOrig;
  const urlCandidate = url && url.length <= 96 ? url : "";
  const withUrlLen = urlCandidate
    ? withMinOrigLen > 0
      ? withMinOrigLen + 1 + urlCandidate.length
      : urlCandidate.length
    : withMinOrigLen;
  const includedUrl =
    urlCandidate && withUrlLen <= MAX_QUERY_LEN ? urlCandidate : "";
  const reservedBaseLen = includedUrl ? withUrlLen : withMinOrigLen;

  const contextBudget =
    reservedBaseLen > 0
      ? Math.min(160, Math.max(0, MAX_QUERY_LEN - reservedBaseLen - 1))
      : 160;
  let effectiveContext =
    contextBudget > 0 && contextRaw
      ? safeSlice(contextRaw, contextBudget).trim()
      : "";
  if (effectiveContext === slotPrefix) effectiveContext = "";

  const fixedLen = [slotPrefix, effectiveContext, includedUrl]
    .filter(Boolean)
    .join(" ").length;
  const originalBudget =
    fixedLen > 0 ? Math.max(0, MAX_QUERY_LEN - fixedLen - 1) : MAX_QUERY_LEN;
  const original =
    originalBudget > 0 && originalRaw
      ? safeSlice(originalRaw, originalBudget).trim()
      : "";

  return safeSlice(
    [slotPrefix, original, effectiveContext, includedUrl]
      .filter(Boolean)
      .join(" "),
    MAX_QUERY_LEN,
  ).trim();
}
