#!/usr/bin/env node
// Collects and freezes a reproducible real-website benchmark snapshot from a Chrome
// bookmarks export (HTML or native Chrome JSON) using MarkPerch's actual page
// extraction module (`src/page/extract.ts`).
//
// Personal datasets MUST be written under `data/` (gitignored).
//
// Usage:
//   node scripts/eval-real-collect.mjs \
//     --input data/bookmarks.html \
//     --output data/eval-personal-500.json \
//     --count 500 \
//     --exclude "Company / Internal" \
//     --exclude "Misc / Archive"
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { fetchPublicPage } from "./lib/public-web-fetch.mjs";

function parseArgs(argv) {
  const opts = {
    input: "",
    output: "data/eval-personal-500.json",
    count: 500,
    seed: 20261129,
    concurrency: 16,
    timeoutMs: 8000,
    excludes: [],
    replaceDead: true,
    resume: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input" && argv[i + 1]) opts.input = argv[++i];
    else if (arg === "--output" && argv[i + 1]) opts.output = argv[++i];
    else if (arg === "--count" && argv[i + 1])
      opts.count = Math.max(1, Number(argv[++i]) || 500);
    else if (arg === "--seed" && argv[i + 1])
      opts.seed = Number(argv[++i]) || 20261129;
    else if (arg === "--concurrency" && argv[i + 1])
      opts.concurrency = Math.max(1, Math.min(32, Number(argv[++i]) || 16));
    else if (arg === "--timeout" && argv[i + 1])
      opts.timeoutMs = Math.max(2000, Number(argv[++i]) || 8000);
    else if (arg === "--exclude" && argv[i + 1]) opts.excludes.push(argv[++i]);
    else if (arg === "--no-replace-dead") opts.replaceDead = false;
    else if (arg === "--no-resume") opts.resume = false;
  }
  return opts;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, rand) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function normalizePathPattern(p) {
  return p
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" / ");
}

function matchesExcludedPath(folderPath, patterns) {
  if (!patterns.length) return false;
  const norm = normalizePathPattern(folderPath);
  for (const raw of patterns) {
    const pat = normalizePathPattern(raw);
    if (!pat) continue;
    if (
      norm === pat ||
      norm.startsWith(`${pat} / `) ||
      norm.endsWith(` / ${pat}`) ||
      norm.includes(` / ${pat} / `) ||
      folderPath.includes(raw)
    ) {
      return true;
    }
  }
  return false;
}

function parseChromeBookmarksHtml(html) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const folders = [];
  const bookmarks = [];
  let nextFolderId = 1;
  let nextBookmarkId = 1;

  function walk(dl, parentId, parentPath) {
    let folderIndex = 0;
    let bmIndex = 0;
    for (const child of dl.children) {
      if (child.tagName === "DT") {
        const h3 = Array.from(child.children).find((el) => el.tagName === "H3");
        const a = Array.from(child.children).find((el) => el.tagName === "A");
        const subDl = Array.from(child.children).find(
          (el) => el.tagName === "DL",
        );
        if (h3) {
          const title = h3.textContent.trim();
          const id = `f${nextFolderId++}`;
          const path = parentPath ? `${parentPath} / ${title}` : title;
          folders.push({
            id,
            parentId,
            title,
            path,
            index: folderIndex++,
            canAddChildren: true,
            canModifySelf: parentId !== "0",
            revision: 1,
          });
          if (subDl) walk(subDl, id, path);
        } else if (a) {
          const url = (a.getAttribute("href") ?? "").trim();
          const title = a.textContent.trim();
          if (parentId !== "0") {
            bookmarks.push({
              id: `b${nextBookmarkId++}`,
              parentId,
              parentPath,
              index: bmIndex++,
              title,
              url,
            });
          }
        }
      } else if (child.tagName === "DL") {
        walk(child, parentId, parentPath);
      }
    }
  }

  const rootDl = doc.querySelector("dl");
  if (rootDl) walk(rootDl, "0", "");
  return { folders, bookmarks };
}

function parseChromeBookmarksJson(raw) {
  const data = JSON.parse(raw);
  const folders = [];
  const bookmarks = [];
  let nextFolderId = 1;
  let nextBookmarkId = 1;

  function walkNode(node, parentId, parentPath, idx) {
    if (!node || typeof node !== "object") return;
    if (node.type === "url" && typeof node.url === "string") {
      if (parentId !== "0") {
        bookmarks.push({
          id: `b${nextBookmarkId++}`,
          parentId,
          parentPath,
          index: idx,
          title: String(node.name ?? "").trim(),
          url: node.url.trim(),
        });
      }
      return;
    }
    const title = String(node.name ?? "").trim();
    const id = `f${nextFolderId++}`;
    const path = parentPath ? `${parentPath} / ${title}` : title;
    folders.push({
      id,
      parentId,
      title,
      path,
      index: idx,
      canAddChildren: true,
      canModifySelf: parentId !== "0",
      revision: 1,
    });
    if (Array.isArray(node.children)) {
      node.children.forEach((child, i) => walkNode(child, id, path, i));
    }
  }

  const roots = data.roots ?? {};
  let rootIdx = 0;
  for (const key of ["bookmark_bar", "other", "synced"]) {
    if (roots[key]) walkNode(roots[key], "0", "", rootIdx++);
  }
  return { folders, bookmarks };
}

function topCategoryOf(folderPath) {
  const parts = folderPath.split(" / ");
  if (parts[0] === "书签栏" && parts.length >= 2) return parts[1];
  return parts[0] ?? folderPath;
}

/**
 * Deterministic stratified candidate ordering across folders:
 * - Prioritizes folders with >= 2 bookmarks so leave-one-out holdout still leaves
 *   reference bookmarks in the folder, while also sampling single-bookmark folders.
 * - Uses round-robin across folders (within shuffled strata) so no single giant
 *   folder monopolizes the 500 cases.
 */
function buildStratifiedQueue(bookmarks, rand) {
  const byFolder = new Map();
  for (const bm of bookmarks) {
    const list = byFolder.get(bm.parentId) ?? [];
    list.push(bm);
    byFolder.set(bm.parentId, list);
  }
  const multiFolders = [];
  const singleFolders = [];
  for (const [folderId, list] of byFolder) {
    const shuffled = shuffle(list, rand);
    if (shuffled.length >= 2) {
      // Reserve at least 1 bookmark in each multi-bookmark folder so the holdout
      // split leaves training/reference examples in the folder.
      multiFolders.push({
        folderId,
        items: shuffled.slice(
          0,
          Math.max(1, Math.floor(shuffled.length * 0.5)),
        ),
      });
    } else {
      singleFolders.push({ folderId, items: shuffled });
    }
  }

  const ordered = [];
  const activeMulti = shuffle(multiFolders, rand);
  // First pass: up to 1 per multi-bookmark folder, interleaved with ~15% single-bookmark folders
  // so the 500-item sample mirrors real bookmark distributions while covering hundreds of folders.
  const shuffledSingles = shuffle(singleFolders, rand);
  let singleCursor = 0;
  const maxSingleQuota = Math.min(
    shuffledSingles.length,
    Math.floor(activeMulti.length * 0.25),
  );

  let round = 0;
  while (true) {
    let addedInRound = 0;
    for (const bucket of activeMulti) {
      if (round < bucket.items.length) {
        ordered.push({ ...bucket.items[round], holdoutBucket: "multi" });
        addedInRound++;
        if (
          round === 0 &&
          singleCursor < maxSingleQuota &&
          ordered.length % 5 === 0
        ) {
          ordered.push({
            ...shuffledSingles[singleCursor++].items[0],
            holdoutBucket: "single",
          });
        }
      }
    }
    if (addedInRound === 0) break;
    round++;
  }
  while (singleCursor < shuffledSingles.length) {
    ordered.push({
      ...shuffledSingles[singleCursor++].items[0],
      holdoutBucket: "single",
    });
  }
  return ordered;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

export async function fetchWithPublicRedirects(
  initialUrl,
  publicUrlFn,
  {
    fetcher = fetchPublicPage,
    signal,
    headers,
    maxRedirects = MAX_REDIRECTS,
  } = {},
) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const safeUrl = publicUrlFn(currentUrl);
    if (!safeUrl) {
      return {
        ok: false,
        blocked: true,
        reason: hop === 0 ? "blocked-url" : "blocked-redirect",
        finalUrl: currentUrl,
      };
    }
    const res = await fetcher(safeUrl.href, {
      redirect: "manual",
      signal,
      headers,
    });
    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers.get("location");
      await res.body?.cancel?.().catch(() => {});
      if (!location) {
        return {
          ok: false,
          blocked: false,
          reason: `http-${res.status}`,
          res,
          finalUrl: safeUrl.href,
        };
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, safeUrl).href;
      } catch {
        return {
          ok: false,
          blocked: true,
          reason: "blocked-redirect",
          finalUrl: location,
        };
      }
      if (!publicUrlFn(nextUrl)) {
        return {
          ok: false,
          blocked: true,
          reason: "blocked-redirect",
          finalUrl: nextUrl,
        };
      }
      if (hop === maxRedirects) {
        return {
          ok: false,
          blocked: true,
          reason: "too-many-redirects",
          finalUrl: nextUrl,
        };
      }
      currentUrl = nextUrl;
      continue;
    }
    return {
      ok: true,
      blocked: false,
      res,
      finalUrl: safeUrl.href,
    };
  }
  return {
    ok: false,
    blocked: true,
    reason: "too-many-redirects",
    finalUrl: currentUrl,
  };
}

export function buildCaseRecord(bm, source) {
  const cachedPage = source.evidence ?? source.page ?? fallbackEvidence(bm);
  const previousBookmarkTitle = source.bookmark?.title;
  const pageTitle =
    source.extractQuality === "title-only" &&
    previousBookmarkTitle &&
    cachedPage.title === previousBookmarkTitle
      ? bm.title
      : cachedPage.title || bm.title;
  return {
    id: `real-${bm.id}`,
    bookmark: {
      id: bm.id,
      parentId: bm.parentId,
      title: bm.title,
      url: bm.url,
      canonicalUrl: bm.canonicalUrl,
    },
    expectedFolderId: bm.parentId,
    expectedFolderPath: bm.parentPath,
    topCategory: topCategoryOf(bm.parentPath),
    holdoutBucket: bm.holdoutBucket,
    fetchStatus: source.fetchStatus,
    extractQuality: source.extractQuality,
    fetchLatencyMs: source.latencyMs ?? source.fetchLatencyMs ?? 0,
    page: {
      ...cachedPage,
      url: bm.url,
      title: pageTitle,
    },
  };
}

export function buildSkippedDeadRecord(bm, source) {
  return {
    id: bm.id,
    url: bm.url,
    folderPath: bm.parentPath,
    fetchStatus: source.fetchStatus,
  };
}

export async function fetchAndExtract(
  bm,
  extractPage,
  timeoutMs,
  publicUrlFn,
  fetcher = fetchPublicPage,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const nav = await fetchWithPublicRedirects(bm.url, publicUrlFn, {
      fetcher,
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
      },
    });
    if (!nav.ok) {
      return {
        ok: false,
        dead: nav.blocked,
        fetchStatus: nav.reason,
        latencyMs: Date.now() - started,
        evidence: fallbackEvidence(bm),
        extractQuality: "title-only",
      };
    }
    const res = nav.res;
    const status = res.status;
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!res.ok) {
      return {
        ok: false,
        dead: status === 404 || status === 410 || status >= 500,
        fetchStatus: `http-${status}`,
        latencyMs: Date.now() - started,
        evidence: fallbackEvidence(bm),
        extractQuality: "title-only",
      };
    }
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml") &&
      !contentType.includes("text/plain")
    ) {
      return {
        ok: true,
        dead: false,
        fetchStatus: `non-html:${contentType.split(";")[0]}`,
        latencyMs: Date.now() - started,
        evidence: fallbackEvidence(bm),
        extractQuality: "title-only",
      };
    }
    // Cap response body read at 1.5 MB so huge pages cannot stall collection.
    const reader = res.body?.getReader();
    const chunks = [];
    let totalBytes = 0;
    const MAX_BYTES = 1_500_000;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          totalBytes += value.byteLength;
          if (totalBytes >= MAX_BYTES) {
            await reader.cancel().catch(() => {});
            break;
          }
        }
      }
    }
    const rawHtml = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString(
      "utf8",
    );
    const finalUrl = nav.finalUrl || res.url || bm.url;
    const dom = new JSDOM(rawHtml, { url: finalUrl });
    const extracted = extractPage(dom.window.document);
    // Keep original bookmark URL so holdout URL matches and domain extraction reflects saved URL;
    // fill bookmark title if extracted page title is empty or a generic Cloudflare/bot gate.
    const rawTitle = (extracted.title ?? "").trim();
    const looksBlockedTitle =
      /^(just a moment|attention required|access denied|403 forbidden|404 not found|verify you are human|安全验证|请稍候)/i.test(
        rawTitle,
      );
    if (looksBlockedTitle) {
      return {
        ok: false,
        dead: false,
        fetchStatus: "bot-wall",
        latencyMs: Date.now() - started,
        evidence: fallbackEvidence(bm),
        extractQuality: "title-only",
      };
    }
    const evidence = {
      ...extracted,
      url: bm.url,
      title: rawTitle || bm.title,
    };
    const textLen = (evidence.text ?? "").trim().length;
    const descLen = (evidence.description ?? "").trim().length;
    const headingsCount = evidence.headings?.length ?? 0;
    const extractQuality =
      textLen >= 200
        ? "rich"
        : descLen >= 30 || headingsCount >= 2 || textLen >= 60
          ? "meta-only"
          : "title-only";
    return {
      ok: true,
      dead: false,
      fetchStatus: `http-${status}`,
      latencyMs: Date.now() - started,
      evidence,
      extractQuality,
    };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = name === "AbortError" || /abort|timeout/i.test(msg);
    return {
      ok: false,
      dead: true,
      fetchStatus: isTimeout ? "timeout" : "network-error",
      latencyMs: Date.now() - started,
      evidence: fallbackEvidence(bm),
      extractQuality: "title-only",
    };
  } finally {
    clearTimeout(timer);
  }
}

function fallbackEvidence(bm) {
  return {
    title: bm.title,
    url: bm.url,
    description: "",
    headings: [],
    text: "",
    truncated: false,
    mode: "metadata",
  };
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.input) {
    console.error(
      "Usage: node scripts/eval-real-collect.mjs --input data/bookmarks.html [--output data/eval-personal-500.json] [--count 500] [--exclude <path>]",
    );
    process.exit(1);
  }

  const server = await createServer({
    configFile: false,
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const [extractMod, evidenceMod, urlCleanMod] = await Promise.all([
      server.ssrLoadModule("/src/page/extract.ts"),
      server.ssrLoadModule("/src/portraits/evidence.ts"),
      server.ssrLoadModule("/src/bookmarks/url-clean.ts"),
    ]);

    const raw = await readFile(resolve(opts.input), "utf8");
    const parsed = raw.trimStart().startsWith("{")
      ? parseChromeBookmarksJson(raw)
      : parseChromeBookmarksHtml(raw);

    const excludedFolderIds = new Set(
      parsed.folders
        .filter((f) => matchesExcludedPath(f.path, opts.excludes))
        .map((f) => f.id),
    );
    const keptFolders = parsed.folders.filter(
      (f) => !excludedFolderIds.has(f.id),
    );
    const keptFolderSet = new Set(keptFolders.map((f) => f.id));

    // Keep ALL non-excluded HTTP(S) bookmarks for the holdout reference tree,
    // and select public unique-canonical-URL bookmarks as sampling candidates.
    const allKeptBookmarks = parsed.bookmarks.filter(
      (b) => keptFolderSet.has(b.parentId) && /^https?:\/\//i.test(b.url),
    );
    const seenCanonical = new Set();
    const publicCandidates = [];
    for (const bm of allKeptBookmarks) {
      if (!evidenceMod.publicURL(bm.url)) continue;
      const canon = urlCleanMod.canonicalUrlKey(bm.url) || bm.url;
      if (seenCanonical.has(canon)) continue;
      seenCanonical.add(canon);
      publicCandidates.push({ ...bm, canonicalUrl: canon });
    }

    const rand = mulberry32(opts.seed);
    const queue = buildStratifiedQueue(publicCandidates, rand);

    // Load previously fetched cache if resuming
    const cachedByUrl = new Map();
    if (opts.resume) {
      try {
        const prev = JSON.parse(await readFile(resolve(opts.output), "utf8"));
        for (const item of prev.cases ?? []) {
          cachedByUrl.set(item.bookmark.url, item);
        }
        for (const item of prev.skippedDead ?? []) {
          cachedByUrl.set(item.url, { skippedDead: true, ...item });
        }
      } catch {
        /* Fresh collection. */
      }
    }

    console.error(
      `[collect] folders=${keptFolders.length} (excluded ${excludedFolderIds.size}), ` +
        `keptBookmarks=${allKeptBookmarks.length}, publicUniqueCandidates=${publicCandidates.length}, ` +
        `target=${opts.count}, cached=${cachedByUrl.size}`,
    );

    const cases = [];
    const skippedDead = [];
    let cursor = 0;
    let fetchedCount = 0;

    async function worker() {
      while (cases.length < opts.count && cursor < queue.length) {
        const idx = cursor++;
        const bm = queue[idx];
        if (!bm) break;

        const cached = cachedByUrl.get(bm.url);
        if (cached) {
          if (cached.skippedDead) {
            if (opts.replaceDead) {
              skippedDead.push(buildSkippedDeadRecord(bm, cached));
              continue;
            }
          } else {
            if (cases.length < opts.count)
              cases.push(buildCaseRecord(bm, cached));
            continue;
          }
        }

        const res = await fetchAndExtract(
          bm,
          extractMod.extractPage,
          opts.timeoutMs,
          evidenceMod.publicURL,
        );
        fetchedCount++;
        if (opts.replaceDead && res.dead && cases.length < opts.count) {
          skippedDead.push(buildSkippedDeadRecord(bm, res));
        } else if (cases.length < opts.count) {
          cases.push(buildCaseRecord(bm, res));
        }

        if (fetchedCount % 25 === 0 || cases.length === opts.count) {
          const rich = cases.filter((c) => c.extractQuality === "rich").length;
          const meta = cases.filter(
            (c) => c.extractQuality === "meta-only",
          ).length;
          const titleOnly = cases.filter(
            (c) => c.extractQuality === "title-only",
          ).length;
          console.error(
            `[collect] progress: ${cases.length}/${opts.count} collected (rich=${rich}, meta=${meta}, titleOnly=${titleOnly}, skippedDead=${skippedDead.length}, scanned=${cursor}/${queue.length})`,
          );
        }
      }
    }

    await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));

    // Deterministic order by original queue order
    const orderMap = new Map(queue.map((b, i) => [b.id, i]));
    cases.sort(
      (a, b) =>
        (orderMap.get(a.bookmark.id) ?? 0) - (orderMap.get(b.bookmark.id) ?? 0),
    );
    const finalCases = cases.slice(0, opts.count);

    const qualitySummary = {
      rich: finalCases.filter((c) => c.extractQuality === "rich").length,
      metaOnly: finalCases.filter((c) => c.extractQuality === "meta-only")
        .length,
      titleOnly: finalCases.filter((c) => c.extractQuality === "title-only")
        .length,
    };
    const distinctFolders = new Set(finalCases.map((c) => c.expectedFolderId))
      .size;
    const byCategory = {};
    for (const c of finalCases) {
      byCategory[c.topCategory] = (byCategory[c.topCategory] ?? 0) + 1;
    }

    const dataset = {
      schemaVersion: 1,
      collectedAt: new Date().toISOString(),
      sourceFile: basename(opts.input),
      seed: opts.seed,
      excludes: opts.excludes,
      stats: {
        totalFolders: keptFolders.length,
        totalBookmarks: allKeptBookmarks.length,
        caseCount: finalCases.length,
        distinctCaseFolders: distinctFolders,
        skippedDeadCount: skippedDead.length,
        qualitySummary,
        byCategory,
      },
      folders: keptFolders,
      bookmarks: allKeptBookmarks.map((b) => ({
        id: b.id,
        parentId: b.parentId,
        index: b.index,
        title: b.title,
        url: b.url,
      })),
      cases: finalCases,
      skippedDead,
    };

    const outPath = resolve(opts.output);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(dataset, null, 2) + "\n", "utf8");
    console.log(
      JSON.stringify(
        {
          output: opts.output,
          stats: dataset.stats,
        },
        null,
        2,
      ),
    );
  } finally {
    await server.close();
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
