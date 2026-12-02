const TRACKING_PREFIXES = ["utm_"];

const TRACKING_EXACT = new Set([
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "msclkid",
  "ttclid",
  "twclid",
  "yclid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "igsh",
  "_hsenc",
  "_hsmi",
  "hsctatracking",
  "mkt_tok",
  "vero_id",
  "oly_enc_id",
  "oly_anon_id",
  "ref_src",
  "ref_url",
  "spm",
  "spm_id_from",
  "from_spmid",
  "vd_source",
  "share_source",
  "share_medium",
  "share_plat",
  "share_session_id",
  "share_tag",
  "share_times",
]);

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  if (TRACKING_EXACT.has(lower)) return true;
  return TRACKING_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

/**
 * Deletes tracking/click-ID query parameters from a URLSearchParams instance in place.
 * Returns true if any parameter was removed.
 */
export function stripTrackingParams(params: URLSearchParams): boolean {
  let removed = false;
  for (const key of [...new Set(params.keys())]) {
    if (isTrackingParam(key)) {
      params.delete(key);
      removed = true;
    }
  }
  return removed;
}

function parseHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Strips universally recognized tracking/click-ID query parameters from an HTTP(S) URL.
 * Preserves content query parameters and the #hash fragment intact.
 */
export function cleanTrackingUrl(rawUrl: string): {
  cleaned: string;
  removedParams: string[];
} {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed || !parsed.search) return { cleaned: rawUrl, removedParams: [] };
  const removedParams: string[] = [];
  const kept = new URLSearchParams();
  for (const [key, value] of parsed.searchParams.entries()) {
    if (isTrackingParam(key)) {
      if (!removedParams.includes(key)) removedParams.push(key);
    } else {
      kept.append(key, value);
    }
  }
  if (!removedParams.length) return { cleaned: rawUrl, removedParams: [] };
  const query = kept.toString();
  parsed.search = query ? `?${query}` : "";
  return { cleaned: parsed.toString(), removedParams };
}

/**
 * Produces a canonical comparison key for read-only fuzzy duplicate detection:
 * strips tracking parameters, #hash fragments, default ports, and trailing slashes,
 * and sorts remaining query parameters.
 */
export function canonicalUrlKey(rawUrl: string): string {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) return "";
  const kept: [string, string][] = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!isTrackingParam(key)) kept.push([key, value]);
  }
  kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const params = new URLSearchParams();
  for (const [key, value] of kept) params.append(key, value);
  const path =
    parsed.pathname.length > 1
      ? parsed.pathname.replace(/\/+$/, "")
      : parsed.pathname;
  const query = params.toString();
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${path}${query ? `?${query}` : ""}`;
}

/**
 * Validates that a bookmark save URL either matches the active page URL verbatim
 * or is its exact tracking-parameter-cleaned variant (never an arbitrary URL).
 */
export function isAllowedBookmarkUrl(
  targetUrl: string,
  pageUrl: string,
): boolean {
  if (targetUrl === pageUrl) return true;
  return targetUrl === cleanTrackingUrl(pageUrl).cleaned;
}

/**
 * Returns the single URL accepted by `Mutations.save` when editing an existing
 * bookmark from a similar (non-identical) page URL, or `null` when no URL can
 * satisfy both `isAllowedBookmarkUrl(url, pageUrl)` and
 * `isAllowedBookmarkUrl(url, bookmarkUrl)` (e.g. differing `#hash` fragments).
 */
export function editableSimilarBookmarkUrl(
  pageUrl: string,
  bookmarkUrl: string,
): string | null {
  const cleanedPage = cleanTrackingUrl(pageUrl).cleaned;
  for (const candidate of [bookmarkUrl, cleanedPage, pageUrl]) {
    if (
      isAllowedBookmarkUrl(candidate, pageUrl) &&
      isAllowedBookmarkUrl(candidate, bookmarkUrl)
    ) {
      return candidate;
    }
  }
  return null;
}
