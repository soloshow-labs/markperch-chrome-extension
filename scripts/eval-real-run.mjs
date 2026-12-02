#!/usr/bin/env node
// Real-website holdout benchmark & baseline-diff runner for MarkPerch.
// Runs MarkPerch's actual TypeScript recall, fusion, evidence-packing, and Chat LLM
// decision modules against a frozen real-website snapshot (strict leave-one-out holdout:
// all evaluated bookmarks are removed from the reference tree, title index, domain history,
// and folder counts so zero data leakage occurs).
//
// Usage:
//   Free offline recall + prompt/cost diagnostic across all cases:
//     node scripts/eval-real-run.mjs --dataset data/eval-personal-500.json --dry-run
//
//   Live LLM evaluation (supports OpenAI-compatible, Anthropic, Ollama):
//     EVAL_ENDPOINT=https://api.deepseek.com/v1 EVAL_MODEL=deepseek-chat EVAL_API_KEY=... \
//       node scripts/eval-real-run.mjs --dataset data/eval-personal-500.json \
//       --limit 50 --strategy fast --save data/eval-runs/baseline-50.json
//
//   Compare a new run against a saved baseline:
//     EVAL_ENDPOINT=... EVAL_MODEL=... EVAL_API_KEY=... \
//       node scripts/eval-real-run.mjs --dataset data/eval-personal-500.json \
//       --limit 50 --compare data/eval-runs/baseline-50.json \
//       --save data/eval-runs/after-opt-50.json
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

async function loadEnvFile(filePath) {
  try {
    const raw = await readFile(resolve(filePath), "utf8");
    const out = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      out[key] = val;
    }
    return out;
  } catch {
    return {};
  }
}

function parseArgs(argv) {
  const opts = {
    dataset: "data/eval-personal-500.json",
    envFile: "data/.eval.env",
    dryRun: false,
    limit: 0,
    offset: 0,
    strategy: "fast",
    singleShotLimit: 0,
    embedModel: "",
    embedTopK: 20,
    cacheDir: "data/eval-cache",
    concurrency: 3,
    language:
      (process.env.EVAL_LANGUAGE ?? "zh-CN").trim() === "en" ? "en" : "zh-CN",
    save: "",
    compare: "",
    onlyRich: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dataset" && argv[i + 1]) opts.dataset = argv[++i];
    else if (arg === "--env" && argv[i + 1]) opts.envFile = argv[++i];
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--limit" && argv[i + 1])
      opts.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === "--offset" && argv[i + 1])
      opts.offset = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === "--strategy" && argv[i + 1])
      opts.strategy = argv[++i] === "thorough" ? "thorough" : "fast";
    else if (arg === "--single-shot-limit" && argv[i + 1])
      opts.singleShotLimit = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === "--embed-model" && argv[i + 1])
      opts.embedModel = argv[++i];
    else if (arg === "--embed-topk" && argv[i + 1])
      opts.embedTopK = Math.max(5, Math.min(48, Number(argv[++i]) || 20));
    else if (arg === "--cache-dir" && argv[i + 1]) opts.cacheDir = argv[++i];
    else if (arg === "--concurrency" && argv[i + 1])
      opts.concurrency = Math.max(1, Math.min(10, Number(argv[++i]) || 3));
    else if (arg === "--save" && argv[i + 1]) opts.save = argv[++i];
    else if (arg === "--compare" && argv[i + 1]) opts.compare = argv[++i];
    else if (arg === "--only-rich") opts.onlyRich = true;
  }
  return opts;
}

function normalizeVec(vec) {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  const norm = Math.sqrt(sum);
  if (!norm || !Number.isFinite(norm)) return null;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

function dotVec(a, b) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

export function normalizeEndpointUrl(raw) {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    const pathname = u.pathname.replace(/\/+$/, "");
    return `${u.origin.toLowerCase()}${pathname}`;
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}

/**
 * Resolve embedding endpoint & credentials without leaking the chat API key to
 * an independent embedding endpoint.
 */
export function resolveEmbedCredentials({
  endpoint,
  apiKey,
  rawEmbedEndpoint,
  explicitEmbedKey,
}) {
  const chatEndpoint = (endpoint ?? "").trim();
  const embedEndpoint = (rawEmbedEndpoint ?? "").trim() || chatEndpoint;
  const sameEndpoint =
    Boolean(embedEndpoint) &&
    Boolean(chatEndpoint) &&
    normalizeEndpointUrl(embedEndpoint) === normalizeEndpointUrl(chatEndpoint);
  const embedApiKey =
    (explicitEmbedKey ?? "").trim() ||
    (sameEndpoint ? (apiKey ?? "").trim() : "");
  return { embedEndpoint, embedApiKey };
}

export function hashEmbedText(embedModel, text) {
  return createHash("sha256")
    .update(`${embedModel}\0${text}`)
    .digest("hex")
    .slice(0, 24);
}

export function folderEmbedText(folder, profiles) {
  return (profiles.get(folder.id) || `目录：${folder.path}`).slice(0, 2048);
}

export function pageEmbedText(item) {
  return `${item.page.title}\n${item.page.description}\n${(item.page.headings ?? []).join("\n")}\n${item.page.text}`
    .trim()
    .slice(0, 2048);
}

/**
 * Partition items into content-hash cache hits and missing/stale entries that
 * must be (re-)embedded. Legacy array-only cache entries without a content hash
 * are treated as stale and refreshed automatically.
 */
export function planEmbeddingUpdates(items, cachedMap, embedModel) {
  const hits = new Map();
  const missing = [];
  for (const item of items) {
    const hash = hashEmbedText(embedModel, item.text);
    const entry = cachedMap?.[item.id];
    if (
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      entry.hash === hash &&
      Array.isArray(entry.vec) &&
      entry.vec.length > 0
    ) {
      hits.set(item.id, new Float32Array(entry.vec));
    } else {
      missing.push({ id: item.id, text: item.text, hash });
    }
  }
  return { hits, missing };
}

/**
 * Mirror production `decideWithChatLLM` Case B shortlist gate:
 * check `baseRecalled.length >= 6` BEFORE expanding neighbors.
 */
export function buildEvalShortlist({
  baseRecalled,
  folders,
  folderCounts,
  effectiveSingleShotLimit,
  strategy = "fast",
  expandShortlistNeighborhood,
}) {
  const writable = folders.filter((f) => f.canAddChildren !== false);
  const writableIds = new Set(writable.map((f) => f.id));
  const filteredBase = baseRecalled.filter((id) => writableIds.has(id));
  const under6 = filteredBase.length < 6;
  const expanded =
    strategy === "fast" &&
    writable.length > effectiveSingleShotLimit &&
    !under6;
  const fused48 = expanded
    ? expandShortlistNeighborhood(filteredBase, writable, folderCounts, 48)
    : filteredBase;
  return { fused48, under6, expanded };
}

const MULTI_TOPIC_MEGA_SITES = new Set([
  "github.com",
  "zhihu.com",
  "youtube.com",
  "bilibili.com",
  "medium.com",
  "x.com",
  "twitter.com",
  "reddit.com",
  "juejin.cn",
  "csdn.net",
  "substack.com",
  "notion.so",
  "notion.site",
  "mp.weixin.qq.com",
  "weibo.com",
  "jianshu.com",
  "cnblogs.com",
  "stackoverflow.com",
  "wikipedia.org",
  "arxiv.org",
  "huggingface.co",
  "v2ex.com",
  "news.ycombinator.com",
]);

function hostOf(rawUrl) {
  try {
    return new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isMultiTopicMegaSite(host) {
  if (!host) return true;
  for (const domain of MULTI_TOPIC_MEGA_SITES) {
    if (host === domain || host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

function approxTokens(text) {
  let cjk = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) > 0x2e7f) cjk++;
  }
  return Math.round(cjk * 1.1 + (text.length - cjk) / 3.8);
}

function pct(num, den) {
  if (!den) return "0.0%";
  return `${((num / den) * 100).toFixed(1)}%`;
}

function relationOf(predictedId, expectedId, folderById) {
  if (!predictedId) return "no-match";
  if (predictedId === expectedId) return "exact";
  const pred = folderById.get(predictedId);
  const exp = folderById.get(expectedId);
  if (!pred || !exp) return "wrong";
  if (pred.id === exp.parentId) return "parent";
  if (exp.id === pred.parentId) return "child";
  if (pred.parentId === exp.parentId) return "sibling";
  const predTop = pred.path.split(" / ").slice(0, 2).join(" / ");
  const expTop = exp.path.split(" / ").slice(0, 2).join(" / ");
  if (predTop === expTop) return "same-branch";
  return "wrong";
}

function buildMarkdownSummary(report, diff) {
  const lines = [];
  lines.push(`# MarkPerch 真实网站分类评测报告`);
  lines.push("");
  lines.push(`- 时间：${report.timestamp}`);
  lines.push(
    `- 数据集：\`${report.dataset}\`（${report.scope.cases} 条测试页 / ${report.scope.folders} 个目录 / 留出库 ${report.scope.trainBookmarks} 条书签）`,
  );
  lines.push(
    `- 模式：${report.dryRun ? "离线召回与成本诊断 (--dry-run)" : `真实模型 (${report.live.model}, strategy=${report.strategy})`}`,
  );
  lines.push("");
  lines.push(`## 1. 网页正文提取质量`);
  lines.push(
    `- 富正文（>=200 字）：${report.extraction.rich} (${pct(report.extraction.rich, report.scope.cases)}) | 仅摘要/标题结构：${report.extraction.metaOnly} (${pct(report.extraction.metaOnly, report.scope.cases)}) | 仅标题回退：${report.extraction.titleOnly} (${pct(report.extraction.titleOnly, report.scope.cases)})`,
  );
  lines.push(`- 平均正文长度：${report.extraction.avgExcerptChars} 字符`);
  lines.push("");
  lines.push(`## 2. 留出法本地召回（0 数据泄漏）`);
  lines.push(
    `- 平均融合候选目录数：${report.recall.avgShortlistLen} / 48 | 候选不足 6 个（被迫跳过 Fast 走全树粗筛）：${report.recall.shortlistUnder6Count}/${report.scope.cases} (${pct(report.recall.shortlistUnder6Count, report.scope.cases)})`,
  );
  lines.push("");
  lines.push(`| 指标 | 命中数 | 召回率 |`);
  lines.push(`| --- | --- | --- |`);
  for (const [k, v] of Object.entries(report.recall.summary)) {
    lines.push(`| ${k} | ${v.hits}/${v.total} | ${v.rate} |`);
  }
  lines.push("");
  lines.push(`### 按目标目录留出后剩余书签数拆分的 Fused Top-48 召回`);
  for (const [d, s] of Object.entries(report.recall.byHoldoutDensity)) {
    lines.push(
      `- \`${d}\`：Top-15 = ${s.top15.hits}/${s.top15.total} (${s.top15.rate})，Top-48 = ${s.top48.hits}/${s.top48.total} (${s.top48.rate})`,
    );
  }
  lines.push("");
  lines.push(`### 按正文提取质量拆分的 Fused Top-48 召回`);
  for (const [q, s] of Object.entries(report.recall.byQuality)) {
    lines.push(
      `- \`${q}\`：Top-15 = ${s.top15.hits}/${s.top15.total} (${s.top15.rate})，Top-48 = ${s.top48.hits}/${s.top48.total} (${s.top48.rate})`,
    );
  }
  lines.push("");
  lines.push(`### 按顶级分类拆分的 Fused Top-48 召回（Top 15）`);
  lines.push(`| 分类 | 样本数 | Top-15 | Top-48 |`);
  lines.push(`| --- | --- | --- | --- |`);
  for (const row of report.recall.byCategory.slice(0, 15)) {
    lines.push(
      `| ${row.category} | ${row.total} | ${row.top15Rate} | ${row.top48Rate} |`,
    );
  }
  lines.push("");
  lines.push(`## 3. Prompt 与调用路径结构（${report.scope.folders} 个目录）`);
  lines.push(
    `- 全量目录清单字符数：${report.prompt.fullCatalogChars} 字符（约 ${report.prompt.fullCatalogEstTokens} Tokens）`,
  );
  lines.push(`- 触发路径：${report.prompt.routingPath}`);
  lines.push(
    `- Fast Top-48 精排平均 Prompt：${report.prompt.avgFastShortlistChars} 字符（约 ${report.prompt.avgFastShortlistEstTokens} Tokens）`,
  );
  lines.push(
    `- Coarse 全树扫描分组数：${report.prompt.coarseGroupCount} 组（单页粗筛合计约 ${report.prompt.coarseTotalEstTokens} 输入 Tokens）`,
  );

  if (report.live) {
    lines.push("");
    lines.push(`## 4. 真实模型分类准确率`);
    lines.push(
      `- **Exact Top-1**：${report.live.exactTop1.hits}/${report.live.exactTop1.total} (${report.live.exactTop1.rate})`,
    );
    lines.push(
      `- **Exact Top-3**：${report.live.exactTop3.hits}/${report.live.exactTop3.total} (${report.live.exactTop3.rate})`,
    );
    lines.push(
      `- **近邻命中（精确 / 父子 / 同父兄弟）**：${report.live.nearHitTop1.hits}/${report.live.nearHitTop1.total} (${report.live.nearHitTop1.rate})`,
    );
    lines.push(
      `- **同大类命中**：${report.live.sameBranchTop1.hits}/${report.live.sameBranchTop1.total} (${report.live.sameBranchTop1.rate})`,
    );
    lines.push(
      `- **未推荐（No-Match）**：${report.live.noMatchCount} | **误选空父目录**：${report.live.emptyContainerMistakes}`,
    );
    lines.push(
      `- **Fast 单步直出率**：${report.live.fastPathDirectRate} | **平均请求次数/页**：${report.live.avgCallsPerPage}`,
    );
    lines.push(
      `- **平均延迟**：${report.live.avgLatencyMs} ms${report.live.p50LatencyMs ? `（P50=${report.live.p50LatencyMs} ms / P90=${report.live.p90LatencyMs} ms）` : ""} | **总 Tokens**：in=${report.live.totalInputTokens} (cached=${report.live.totalCachedInputTokens}), out=${report.live.totalOutputTokens}`,
    );
    lines.push("");
    lines.push(`### 错题四维归因`);
    for (const [k, v] of Object.entries(report.live.attribution)) {
      lines.push(`- \`${k}\`：${v}`);
    }
    if (report.live.topConfusions.length) {
      lines.push("");
      lines.push(`### Top 混淆目录对`);
      for (const pair of report.live.topConfusions.slice(0, 15)) {
        lines.push(
          `- (${pair.count}x) \`${pair.expected}\` → \`${pair.predicted}\``,
        );
      }
    }
  }

  if (diff) {
    lines.push("");
    lines.push(`## 5. 与基线对比（\`${diff.baseline}\`）`);
    lines.push(`- 共同样本数：${diff.sharedCases}`);
    lines.push(`- Recall@48 变化：${diff.recall48Delta}`);
    if (diff.liveDelta) {
      lines.push(`- Exact Top-1 变化：${diff.liveDelta.exactTop1}`);
      lines.push(`- Exact Top-3 变化：${diff.liveDelta.exactTop3}`);
      lines.push(`- 平均输入 Tokens 变化：${diff.liveDelta.avgInputTokens}`);
      lines.push(`- 平均延迟变化：${diff.liveDelta.avgLatencyMs}`);
      lines.push(
        `- 修复（错→对）：${diff.liveDelta.fixed.length} 条 | 退化（对→错）：${diff.liveDelta.regressed.length} 条`,
      );
    }
  }
  return lines.join("\n") + "\n";
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  const fileEnv = await loadEnvFile(opts.envFile);
  const envOf = (key) => (process.env[key] ?? fileEnv[key] ?? "").trim();
  const providerHint = envOf("EVAL_PROVIDER");
  let endpoint = envOf("EVAL_ENDPOINT");
  let model = envOf("EVAL_MODEL");
  let apiKey = envOf("EVAL_API_KEY");
  let protocol = envOf("EVAL_PROTOCOL");
  const jevApiKey = envOf("EVAL_JEV_API_KEY");
  const embedModel = (opts.embedModel || envOf("EVAL_EMBED_MODEL")).trim();
  const rawEmbedEndpoint = envOf("EVAL_EMBED_ENDPOINT");
  const explicitEmbedKey = envOf("EVAL_EMBED_API_KEY");
  if (envOf("EVAL_LANGUAGE") === "en") opts.language = "en";

  const dataset = JSON.parse(await readFile(resolve(opts.dataset), "utf8"));
  const folders = dataset.folders;
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const parentMap = new Map(folders.map((f) => [f.id, f.parentId]));

  let selectedCases = dataset.cases;
  if (opts.onlyRich) {
    selectedCases = selectedCases.filter((c) => c.extractQuality === "rich");
  }
  if (opts.offset > 0) selectedCases = selectedCases.slice(opts.offset);
  if (opts.limit > 0) selectedCases = selectedCases.slice(0, opts.limit);

  // Strict leave-one-out holdout: remove ALL test bookmarks (by ID and canonical URL)
  // from the training/reference tree so zero data leakage can happen!
  const holdoutIds = new Set(dataset.cases.map((c) => c.bookmark.id));
  const holdoutCanon = new Set(
    dataset.cases.map((c) => c.bookmark.canonicalUrl).filter(Boolean),
  );

  const server = await createServer({
    configFile: false,
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const [
      decisionMod,
      orchestratorMod,
      fusionMod,
      frontierMod,
      lexicalMod,
      pageQueryMod,
      folderSearchMod,
      titleSearchMod,
      refLibMod,
      refSrcMod,
      packingMod,
      typesMod,
      urlCleanMod,
      catalogMod,
      clientMod,
      configMod,
      transportMod,
    ] = await Promise.all([
      server.ssrLoadModule("/src/recommendation/decision-llm.ts"),
      server.ssrLoadModule("/src/recommendation/orchestrator.ts"),
      server.ssrLoadModule("/src/recommendation/fusion.ts"),
      server.ssrLoadModule("/src/recommendation/tree-frontier.ts"),
      server.ssrLoadModule("/src/search/lexical-recall.ts"),
      server.ssrLoadModule("/src/search/page-query.ts"),
      server.ssrLoadModule("/src/search/folder-search.ts"),
      server.ssrLoadModule("/src/search/title-search.ts"),
      server.ssrLoadModule("/src/recommendation/reference-library.ts"),
      server.ssrLoadModule("/src/recommendation/reference-source.ts"),
      server.ssrLoadModule("/src/recommendation/evidence-packing.ts"),
      server.ssrLoadModule("/src/recommendation/types.ts"),
      server.ssrLoadModule("/src/bookmarks/url-clean.ts"),
      server.ssrLoadModule("/src/providers/catalog.ts"),
      server.ssrLoadModule("/src/providers/client.ts"),
      server.ssrLoadModule("/src/providers/config.ts"),
      server.ssrLoadModule("/src/providers/transport.ts"),
    ]);

    // Reuse MarkPerch's built-in provider catalog when EVAL_PROVIDER or endpoint matches.
    const catalogEntries = Object.values(catalogMod.providerCatalog);
    const matchedCatalog =
      (providerHint
        ? catalogEntries.find(
            (p) => p.id.toLowerCase() === providerHint.toLowerCase(),
          )
        : undefined) ??
      (endpoint
        ? catalogEntries.find(
            (p) =>
              p.endpoint &&
              p.endpoint.replace(/\/+$/, "").toLowerCase() ===
                endpoint.replace(/\/+$/, "").toLowerCase(),
          )
        : undefined);
    const providerId = matchedCatalog?.id ?? "Custom";
    if (!endpoint && matchedCatalog?.endpoint)
      endpoint = matchedCatalog.endpoint;
    if (!model && matchedCatalog?.models?.jev?.[0])
      model = matchedCatalog.models.jev[0];
    if (!protocol) protocol = matchedCatalog?.protocol ?? "openai";
    protocol =
      protocol === "anthropic"
        ? "anthropic"
        : protocol === "typesafe-jev"
          ? "typesafe-jev"
          : "openai";
    if (protocol === "typesafe-jev" && jevApiKey && !process.env.EVAL_API_KEY) {
      apiKey = jevApiKey;
    }
    const dryRun = opts.dryRun || !endpoint || !model;
    if (!dryRun) {
      endpoint = configMod.endpoint(endpoint);
      if (embedModel && rawEmbedEndpoint) configMod.endpoint(rawEmbedEndpoint);
    }
    const { embedEndpoint, embedApiKey } = resolveEmbedCredentials({
      endpoint,
      apiKey,
      rawEmbedEndpoint,
      explicitEmbedKey,
    });
    const embedActive = !dryRun && Boolean(embedModel && embedEndpoint);
    const effectiveSingleShotLimit =
      opts.singleShotLimit > 0
        ? opts.singleShotLimit
        : decisionMod.SINGLE_SHOT_FOLDER_LIMIT;
    const adaptiveFrontier = frontierMod.buildAdaptiveFrontier(
      folders.filter((f) => f.canAddChildren !== false),
    );

    const trainBookmarks = dataset.bookmarks.filter((b) => {
      if (holdoutIds.has(b.id)) return false;
      const canon = urlCleanMod.canonicalUrlKey(b.url) || b.url;
      if (holdoutCanon.has(canon)) return false;
      return true;
    });

    // Build real production local indexes from holdout-clean training bookmarks
    const folderSearch = folderSearchMod.createFolderSearch(folders);
    const titleChunks = await titleSearchMod.buildTitleSnapshot(trainBookmarks);
    const restoredTitleSearch = titleSearchMod.restoreTitleSearch([
      ...titleChunks.map((c) => ({
        id: c.key,
        generation: "eval",
        exportKey: c.key,
        serialized: c.data,
      })),
      {
        id: "rows-0",
        generation: "eval",
        rows: trainBookmarks,
      },
    ]);
    const refRecords = trainBookmarks.flatMap((b) => {
      const project = refLibMod.referenceProject(b.url);
      return project && folderById.has(b.parentId)
        ? [{ id: b.id, folderId: b.parentId, project, title: b.title }]
        : [];
    });
    const referenceLibrary = refLibMod.createReferenceLibrary(
      folders,
      refRecords,
      [],
      { cohort: "eval-holdout" },
    );
    const profiles = new Map();
    const byFolder = new Map();
    const folderCounts = new Map();
    const domainCounts = new Map();
    for (const bm of trainBookmarks) {
      const list = byFolder.get(bm.parentId) ?? [];
      list.push(bm);
      byFolder.set(bm.parentId, list);
      folderCounts.set(bm.parentId, (folderCounts.get(bm.parentId) ?? 0) + 1);
      const host = hostOf(bm.url);
      if (host && !isMultiTopicMegaSite(host)) {
        let map = domainCounts.get(host);
        if (!map) {
          map = new Map();
          domainCounts.set(host, map);
        }
        map.set(bm.parentId, (map.get(bm.parentId) ?? 0) + 1);
      }
    }
    for (const f of folders) {
      if (!folderCounts.has(f.id)) folderCounts.set(f.id, 0);
      profiles.set(
        f.id,
        titleSearchMod.profileText(f, byFolder.get(f.id) ?? []),
      );
    }
    const domainFolders = new Map();
    for (const [host, counts] of domainCounts) {
      domainFolders.set(
        host,
        [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([id]) => id),
      );
    }

    const parentFolderIds = new Set(folders.map((f) => f.parentId));
    const emptyContainerIds = new Set(
      folders
        .filter(
          (f) =>
            parentFolderIds.has(f.id) && (folderCounts.get(f.id) ?? 0) === 0,
        )
        .map((f) => f.id),
    );

    // Optional real semantic embedding recall (reusing MarkPerch's exact Providers.embed + profileText).
    // Strictly disabled in --dry-run / offline mode so zero network calls occur.
    let embedInputTokens = 0;
    let folderVectors = null;
    const pageVectors = new Map();
    if (embedActive) {
      const embedCatalog = catalogEntries.find(
        (p) =>
          p.endpoint &&
          p.endpoint.replace(/\/+$/, "").toLowerCase() ===
            embedEndpoint.replace(/\/+$/, "").toLowerCase(),
      );
      const embedConfig = {
        ...configMod.defaults("embedding"),
        provider: embedCatalog?.id ?? "Custom",
        protocol: "openai",
        endpoint: embedEndpoint,
        model: embedModel,
        revision: 1,
        noAuth: !embedApiKey,
      };
      const embedVault = {
        secret: async () => embedApiKey,
        config: async () => embedConfig,
      };
      const embedTransport = transportMod.createTransport(
        embedVault,
        async () => true,
        fetch,
        45000,
      );
      const embedProviders = new clientMod.Providers(embedTransport).measure(
        () => {},
        (i) => {
          embedInputTokens += i;
        },
      );
      const cacheKey = createHash("sha256")
        .update(
          JSON.stringify([
            resolve(opts.dataset),
            normalizeEndpointUrl(embedEndpoint),
            embedModel,
          ]),
        )
        .digest("hex")
        .slice(0, 16);
      const cachePath = resolve(opts.cacheDir, `embed-${cacheKey}.json`);
      let cached = { folders: {}, pages: {} };
      try {
        const parsedCache = JSON.parse(await readFile(cachePath, "utf8"));
        if (parsedCache && typeof parsedCache === "object") {
          cached = {
            folders:
              parsedCache.folders && typeof parsedCache.folders === "object"
                ? parsedCache.folders
                : {},
            pages:
              parsedCache.pages && typeof parsedCache.pages === "object"
                ? parsedCache.pages
                : {},
          };
        }
      } catch {
        /* Fresh cache. */
      }
      const folderItems = folders.map((f) => ({
        id: f.id,
        text: folderEmbedText(f, profiles),
      }));
      const folderPlan = planEmbeddingUpdates(
        folderItems,
        cached.folders,
        embedModel,
      );
      if (folderPlan.missing.length) {
        console.error(
          `[eval-embed] Embedding ${folderPlan.missing.length} folder profiles via ${embedModel}...`,
        );
        const batchSize = embedCatalog?.embeddingBatchLimit ?? 16;
        for (let i = 0; i < folderPlan.missing.length; i += batchSize) {
          const batch = folderPlan.missing.slice(i, i + batchSize);
          const vecs = await embedProviders.embed(
            embedConfig,
            batch.map((item) => item.text),
          );
          for (let j = 0; j < batch.length; j++) {
            const unit = normalizeVec(vecs[j]);
            if (unit) {
              cached.folders[batch[j].id] = {
                hash: batch[j].hash,
                vec: Array.from(unit),
              };
              folderPlan.hits.set(batch[j].id, unit);
            }
          }
        }
      }
      const pageItems = selectedCases.map((c) => ({
        id: c.id,
        text: pageEmbedText(c),
      }));
      const pagePlan = planEmbeddingUpdates(
        pageItems,
        cached.pages,
        embedModel,
      );
      if (pagePlan.missing.length) {
        console.error(
          `[eval-embed] Embedding ${pagePlan.missing.length} test pages via ${embedModel}...`,
        );
        const batchSize = embedCatalog?.embeddingBatchLimit ?? 16;
        for (let i = 0; i < pagePlan.missing.length; i += batchSize) {
          const batch = pagePlan.missing.slice(i, i + batchSize);
          const vecs = await embedProviders.embed(
            embedConfig,
            batch.map((item) => item.text),
          );
          for (let j = 0; j < batch.length; j++) {
            const unit = normalizeVec(vecs[j]);
            if (unit) {
              cached.pages[batch[j].id] = {
                hash: batch[j].hash,
                vec: Array.from(unit),
              };
              pagePlan.hits.set(batch[j].id, unit);
            }
          }
        }
      }
      if (folderPlan.missing.length || pagePlan.missing.length) {
        await mkdir(dirname(cachePath), { recursive: true });
        await writeFile(cachePath, JSON.stringify(cached), "utf8");
      }
      folderVectors = folders
        .map((f) => ({
          id: f.id,
          unit: folderPlan.hits.get(f.id) ?? null,
        }))
        .filter((r) => r.unit);
      for (const c of selectedCases) {
        const vec = pagePlan.hits.get(c.id);
        if (vec) pageVectors.set(c.id, vec);
      }
    }

    // Extraction & recall metrics
    let folderSearchHits15 = 0;
    let titleSearchHits15 = 0;
    let lexicalHits15 = 0;
    let refLibHits15 = 0;
    let semanticHits15 = 0;
    let weakDomainHits = 0;
    let fusedHits5 = 0;
    let fusedHits15 = 0;
    let fusedHits30 = 0;
    let fusedHits48 = 0;
    let fusedNearHits48 = 0;
    let fusedUnder6 = 0;
    let totalFusedLen = 0;
    const densityRecall = {
      "zero-remaining": { total: 0, h15: 0, h48: 0 },
      "1-to-4-remaining": { total: 0, h15: 0, h48: 0 },
      "5-plus-remaining": { total: 0, h15: 0, h48: 0 },
    };

    const qualityRecall = {
      rich: { total: 0, h15: 0, h48: 0 },
      "meta-only": { total: 0, h15: 0, h48: 0 },
      "title-only": { total: 0, h15: 0, h48: 0 },
    };
    const categoryRecall = new Map();
    const recallMissSamples = [];
    const caseDiagnostics = [];

    const fastPromptSizes = [];
    const fastPromptTokens = [];
    let totalExcerptChars = 0;

    // Pre-compute recall for every case (100% deterministic, zero LLM cost)
    const preparedCases = [];
    for (const c of selectedCases) {
      totalExcerptChars += (c.page.text ?? "").length;
      const packed = packingMod.packPage(c.page);
      const compactState = typesMod.compactPageState(c.page);
      const recallQuery = pageQueryMod.pageRecallQuery(c.page);

      // Measure individual recall channels (matching production orchestrator.ts)
      const qRaw = c.page.title;
      const directFolderIds = folderSearch(qRaw, 20).map((h) => h.folderId);
      const directTitleIds = restoredTitleSearch(
        qRaw.slice(0, 256),
        folders,
        20,
      ).map((h) => h.folderId);
      const localLimit = folders.length > 150 ? 30 : 20;
      const refLimit = folders.length > 150 ? 36 : 15;
      const localHits = (
        await lexicalMod.lexicalRecall(
          recallQuery,
          async (q) => folderSearch(q, 20),
          async (q) => restoredTitleSearch(q.slice(0, 256), folders, 20),
          async (qs, limit = 20) =>
            qs.map((q) => restoredTitleSearch(q.slice(0, 256), folders, limit)),
          localLimit,
        )
      )
        .filter((h) => folderById.has(h.folderId))
        .slice(0, localLimit);
      const localIds = localHits.map((h) => h.folderId);
      const referenceIds = refSrcMod.rankReferenceFoldersForPage(
        referenceLibrary,
        c.page,
        refLimit,
        undefined,
        packed,
      );
      const pageHost = hostOf(c.page.url);
      const weakDomainIds =
        pageHost && !isMultiTopicMegaSite(pageHost)
          ? (domainFolders.get(pageHost) ?? [])
          : [];
      let semanticIds = [];
      const pVec = pageVectors.get(c.id);
      if (folderVectors && pVec) {
        semanticIds = folderVectors
          .map((fv) => ({ id: fv.id, score: dotVec(pVec, fv.unit) }))
          .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
          .slice(0, opts.embedTopK)
          .map((x) => x.id);
      }
      const baseRecalled = fusionMod.diversify(
        fusionMod
          .fuse(
            [
              localIds,
              referenceIds,
              semanticIds,
              [],
              ...(weakDomainIds.length ? [[...weakDomainIds]] : []),
            ],
            64,
            [1, 1.3, 1.3, 1.2, 0.85],
          )
          .filter((id) => folderById.has(id)),
        parentMap,
        48,
      );
      const { fused48, under6 } = buildEvalShortlist({
        baseRecalled,
        folders,
        folderCounts,
        effectiveSingleShotLimit,
        strategy: opts.strategy,
        expandShortlistNeighborhood: fusionMod.expandShortlistNeighborhood,
      });
      totalFusedLen += fused48.length;
      if (under6) fusedUnder6++;

      const exp = c.expectedFolderId;
      const hitFolder15 = directFolderIds.slice(0, 15).includes(exp);
      const hitTitle15 = directTitleIds.slice(0, 15).includes(exp);
      const hitLex15 = localIds.slice(0, 15).includes(exp);
      const hitRef15 = referenceIds.slice(0, 15).includes(exp);
      const hitSem15 = semanticIds.slice(0, 15).includes(exp);
      const hitWeak = weakDomainIds.includes(exp);
      const rank48 = fused48.indexOf(exp);
      const hit5 = rank48 >= 0 && rank48 < 5;
      const hit15 = rank48 >= 0 && rank48 < 15;
      const hit30 = rank48 >= 0 && rank48 < 30;
      const hit48 = rank48 >= 0;
      const nearHit48 =
        hit48 ||
        fused48.some((id) => {
          const rel = relationOf(id, exp, folderById);
          return rel === "parent" || rel === "child" || rel === "sibling";
        });

      if (hitFolder15) folderSearchHits15++;
      if (hitTitle15) titleSearchHits15++;
      if (hitLex15) lexicalHits15++;
      if (hitRef15) refLibHits15++;
      if (hitSem15) semanticHits15++;
      if (hitWeak) weakDomainHits++;
      if (hit5) fusedHits5++;
      if (hit15) fusedHits15++;
      if (hit30) fusedHits30++;
      if (hit48) fusedHits48++;
      if (nearHit48) fusedNearHits48++;

      const remaining = folderCounts.get(exp) ?? 0;
      const dBucket =
        remaining === 0
          ? densityRecall["zero-remaining"]
          : remaining <= 4
            ? densityRecall["1-to-4-remaining"]
            : densityRecall["5-plus-remaining"];
      dBucket.total++;
      if (hit15) dBucket.h15++;
      if (hit48) dBucket.h48++;

      const qBucket =
        qualityRecall[c.extractQuality] ?? qualityRecall["title-only"];
      qBucket.total++;
      if (hit15) qBucket.h15++;
      if (hit48) qBucket.h48++;

      const catBucket = categoryRecall.get(c.topCategory) ?? {
        total: 0,
        h15: 0,
        h48: 0,
      };
      catBucket.total++;
      if (hit15) catBucket.h15++;
      if (hit48) catBucket.h48++;
      categoryRecall.set(c.topCategory, catBucket);

      if (!hit48 && recallMissSamples.length < 30) {
        recallMissSamples.push({
          id: c.id,
          title: c.page.title.slice(0, 80),
          url: c.page.url,
          extractQuality: c.extractQuality,
          expected: c.expectedFolderPath,
          holdoutRemainingInFolder: remaining,
          fusedCount: fused48.length,
          top5Recalled: fused48
            .slice(0, 5)
            .map((id) => folderById.get(id)?.path ?? id),
        });
      }

      preparedCases.push({
        c,
        packed,
        compactState,
        localIds,
        referenceIds,
        semanticIds,
        weakDomainIds,
        fused48,
        under6,
        rank48,
        hit48,
      });
    }

    // Measure exact prompt sizes & coarse-group count on real 822 folders via mock provider
    const dummyConfig = {
      ...configMod.defaults("jev"),
      provider: "Custom",
      protocol,
      endpoint: endpoint || "https://example.invalid/v1",
      model: model || "dry-run-model",
      revision: 1,
    };
    const fullCatalog = decisionMod.formatStaticCatalog(folders);
    let coarseGroupCount = 0;
    let coarseTotalChars = 0;
    let coarseTotalEstTokens = 0;

    // Sample first 20 pages with >= 6 pre-expansion recalled folders in dry-run to measure fast shortlist prompt size accurately
    for (const item of preparedCases.filter((p) => !p.under6).slice(0, 20)) {
      let promptLen = 0;
      let promptTok = 0;
      await decisionMod.decideWithChatLLM({
        folders,
        evidence: item.c.page,
        packed: item.packed,
        compactState: item.compactState,
        config: dummyConfig,
        providers: {
          text: async (_cfg, prompt, _s, reqOpts) => {
            if (reqOpts?.system?.includes('{"branches"')) {
              return JSON.stringify({ branches: ["b0", "b1"] });
            }
            if (reqOpts?.maxTokens === 256) {
              return JSON.stringify({ keys: ["f0", "f1"] });
            }
            promptLen = prompt.length;
            promptTok = approxTokens(prompt);
            return JSON.stringify({
              mode: "match",
              matches: [{ key: "f0", score: 0.9, reason: "dry-run" }],
            });
          },
        },
        profiles,
        folderCounts,
        referenceExamples: (ids, page, packed) =>
          refSrcMod.referenceExamplesForPage(
            referenceLibrary,
            ids,
            page,
            undefined,
            packed,
          ),
        referenceEvidence: (ids, page, packed) =>
          refSrcMod.referenceEvidenceForPage(
            referenceLibrary,
            ids,
            page,
            profiles,
            undefined,
            undefined,
            packed,
          ),
        localIds: item.localIds,
        referenceIds: item.referenceIds,
        semanticIds: item.semanticIds,
        preferences: [],
        weakDomainIds: item.weakDomainIds,
        strategy: opts.strategy,
        ...(opts.singleShotLimit > 0
          ? { singleShotFolderLimit: opts.singleShotLimit }
          : {}),
        language: opts.language,
        concurrency: 2,
        check: async () => {},
        signal: new AbortController().signal,
      });
      if (promptLen > 0) {
        fastPromptSizes.push(promptLen);
        fastPromptTokens.push(promptTok);
      }
    }

    // Measure thorough coarse-scan calls on 1 sample page
    if (preparedCases[0]) {
      const item = preparedCases[0];
      await decisionMod.decideWithChatLLM({
        folders,
        evidence: item.c.page,
        packed: item.packed,
        compactState: item.compactState,
        config: dummyConfig,
        providers: {
          text: async (_cfg, prompt, _s, reqOpts) => {
            if (reqOpts?.system?.includes('{"branches"')) {
              coarseGroupCount++;
              coarseTotalChars += prompt.length;
              coarseTotalEstTokens += approxTokens(prompt);
              return JSON.stringify({ branches: ["b0", "b1"] });
            }
            if (reqOpts?.maxTokens === 256) {
              coarseGroupCount++;
              coarseTotalChars += prompt.length;
              coarseTotalEstTokens += approxTokens(prompt);
              return JSON.stringify({ keys: ["f0", "f1"] });
            }
            return JSON.stringify({
              matches: [{ key: "f0", score: 0.9, reason: "dry-run" }],
            });
          },
        },
        profiles,
        folderCounts,
        referenceExamples: (ids, page, packed) =>
          refSrcMod.referenceExamplesForPage(
            referenceLibrary,
            ids,
            page,
            undefined,
            packed,
          ),
        referenceEvidence: (ids, page, packed) =>
          refSrcMod.referenceEvidenceForPage(
            referenceLibrary,
            ids,
            page,
            profiles,
            undefined,
            undefined,
            packed,
          ),
        localIds: item.localIds,
        referenceIds: item.referenceIds,
        semanticIds: item.semanticIds,
        preferences: [],
        weakDomainIds: item.weakDomainIds,
        strategy: "thorough",
        singleShotFolderLimit: effectiveSingleShotLimit,
        language: opts.language,
        concurrency: 2,
        check: async () => {},
        signal: new AbortController().signal,
      });
    }

    // Optional live LLM run
    let liveSummary;
    if (!dryRun) {
      const liveConfig = {
        ...configMod.defaults("jev"),
        provider: providerId,
        protocol,
        endpoint,
        model,
        revision: 1,
        noAuth: !apiKey,
      };
      const vaultStub = {
        secret: async () => apiKey,
        config: async () => liveConfig,
      };
      const transport = transportMod.createTransport(
        vaultStub,
        async () => true,
        fetch,
        45000,
      );
      const baseProviders = new clientMod.Providers(transport);

      let exactTop1 = 0;
      let exactTop3 = 0;
      let nearHitTop1 = 0;
      let sameBranchTop1 = 0;
      let noMatchCount = 0;
      let emptyContainerMistakes = 0;
      let fastPathDirect = 0;
      let totalCalls = 0;
      let totalLatencyMs = 0;
      const latenciesMs = [];
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let totalCachedInputTokens = 0;
      const attribution = {
        extraction_weak: 0,
        recall_miss_top48: 0,
        near_sibling_confusion: 0,
        llm_decision_error: 0,
      };
      const confusions = new Map();
      let completed = 0;
      let idx = 0;

      async function evalWorker() {
        while (idx < preparedCases.length) {
          const item = preparedCases[idx++];
          if (!item) break;
          let callsForPage = 0;
          let pageIn = 0;
          let pageOut = 0;
          let pageCached = 0;
          const measured = baseProviders.measure(
            () => {
              callsForPage++;
            },
            (i, o, _cfg, cached = 0) => {
              pageIn += i;
              pageOut += o;
              pageCached += cached;
            },
          );
          const t0 = Date.now();
          let out = { accepted: [], reasons: {}, scores: {} };
          let errorText = "";
          try {
            if (protocol === "typesafe-jev") {
              const rec = await orchestratorMod.recommend(
                folders,
                item.c.page,
                false,
                {
                  policy: "bookmark",
                  strategy: opts.strategy,
                  language: opts.language,
                  providers: measured,
                  jev: liveConfig,
                  profiles,
                  folderCounts,
                  referenceExamples: (ids, page, packed) =>
                    refSrcMod.referenceExamplesForPage(
                      referenceLibrary,
                      ids,
                      page,
                      undefined,
                      packed,
                    ),
                  referenceEvidence: (ids, page, packed) =>
                    refSrcMod.referenceEvidenceForPage(
                      referenceLibrary,
                      ids,
                      page,
                      profiles,
                      undefined,
                      undefined,
                      packed,
                    ),
                  lexical: async () =>
                    item.localIds.map((folderId, rank) => {
                      const f = folderById.get(folderId);
                      return {
                        folderId,
                        title: f?.title ?? "",
                        path: f?.path ?? "",
                        rank,
                        source: "title",
                      };
                    }),
                  semanticReady: false,
                  semantic: async () => [],
                  preferences: [],
                  weakDomainIds: item.weakDomainIds,
                  concurrency: 2,
                  check: async () => {},
                },
                new AbortController().signal,
              );
              out = {
                accepted: rec.best ? [rec.best, ...rec.alternatives] : [],
                reasons: rec.reasons ?? {},
                scores: rec.scores ?? {},
              };
            } else {
              out = await decisionMod.decideWithChatLLM({
                folders,
                evidence: item.c.page,
                packed: item.packed,
                compactState: item.compactState,
                config: liveConfig,
                providers: measured,
                profiles,
                folderCounts,
                referenceExamples: (ids, page, packed) =>
                  refSrcMod.referenceExamplesForPage(
                    referenceLibrary,
                    ids,
                    page,
                    undefined,
                    packed,
                  ),
                referenceEvidence: (ids, page, packed) =>
                  refSrcMod.referenceEvidenceForPage(
                    referenceLibrary,
                    ids,
                    page,
                    profiles,
                    undefined,
                    undefined,
                    packed,
                  ),
                localIds: item.localIds,
                referenceIds: item.referenceIds,
                semanticIds: item.semanticIds,
                preferences: [],
                weakDomainIds: item.weakDomainIds,
                strategy: opts.strategy,
                ...(opts.singleShotLimit > 0
                  ? { singleShotFolderLimit: opts.singleShotLimit }
                  : {}),
                language: opts.language,
                concurrency: 2,
                check: async () => {},
                signal: new AbortController().signal,
              });
            }
          } catch (err) {
            errorText = err instanceof Error ? err.message : String(err);
          }
          const latencyMs = Date.now() - t0;
          totalLatencyMs += latencyMs;
          latenciesMs.push(latencyMs);
          totalCalls += callsForPage;
          totalInputTokens += pageIn;
          totalOutputTokens += pageOut;
          totalCachedInputTokens += pageCached;
          if (callsForPage === 1) fastPathDirect++;

          const top1 = out.accepted[0] ?? null;
          const top3 = out.accepted.slice(0, 3);
          const exp = item.c.expectedFolderId;
          const rel = relationOf(top1, exp, folderById);
          const isExact1 = rel === "exact";
          const isExact3 = top3.includes(exp);
          const isNear1 =
            isExact1 ||
            rel === "parent" ||
            rel === "child" ||
            rel === "sibling";
          const isSameBranch1 = isNear1 || rel === "same-branch";

          if (isExact1) exactTop1++;
          if (isExact3) exactTop3++;
          if (isNear1) nearHitTop1++;
          if (isSameBranch1) sameBranchTop1++;
          if (!top1) noMatchCount++;
          if (top1 && emptyContainerIds.has(top1)) emptyContainerMistakes++;

          let cause = null;
          if (!isExact1) {
            if (
              !item.hit48 &&
              !item.under6 &&
              opts.strategy === "fast" &&
              folders.length > effectiveSingleShotLimit
            ) {
              cause =
                item.c.extractQuality === "title-only"
                  ? "extraction_weak"
                  : "recall_miss_top48";
            } else if (item.c.extractQuality === "title-only") {
              cause = "extraction_weak";
            } else if (isNear1) {
              cause = "near_sibling_confusion";
            } else {
              cause = "llm_decision_error";
            }
            attribution[cause]++;
            const pairKey = `${item.c.expectedFolderPath} ||| ${top1 ? (folderById.get(top1)?.path ?? top1) : "<NO_MATCH>"}`;
            confusions.set(pairKey, (confusions.get(pairKey) ?? 0) + 1);
          }

          caseDiagnostics.push({
            id: item.c.id,
            title: item.c.page.title.slice(0, 100),
            url: item.c.page.url,
            extractQuality: item.c.extractQuality,
            expectedId: exp,
            expectedPath: item.c.expectedFolderPath,
            recalledRank48: item.rank48,
            predictedTop3: top3.map((id) => ({
              id,
              path: folderById.get(id)?.path ?? id,
              score: out.scores[id] ?? 0,
              reason: out.reasons[id] ?? "",
            })),
            relation: rel,
            exactTop1: isExact1,
            exactTop3: isExact3,
            cause,
            calls: callsForPage,
            latencyMs,
            inputTokens: pageIn,
            outputTokens: pageOut,
            cachedInputTokens: pageCached,
            ...(errorText ? { error: errorText } : {}),
          });

          completed++;
          if (completed % 10 === 0 || completed === preparedCases.length) {
            console.error(
              `[eval-live] ${completed}/${preparedCases.length} | Top-1=${pct(exactTop1, completed)} | Top-3=${pct(exactTop3, completed)} | Near=${pct(nearHitTop1, completed)} | avgMs=${Math.round(totalLatencyMs / completed)}`,
            );
          }
        }
      }

      await Promise.all(
        Array.from({ length: opts.concurrency }, () => evalWorker()),
      );

      const n = preparedCases.length;
      const sortedLat = [...latenciesMs].sort((a, b) => a - b);
      const percentile = (arr, p) =>
        arr.length
          ? arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * p))]
          : 0;
      liveSummary = {
        endpoint: new URL(endpoint).origin,
        model,
        protocol,
        exactTop1: { hits: exactTop1, total: n, rate: pct(exactTop1, n) },
        exactTop3: { hits: exactTop3, total: n, rate: pct(exactTop3, n) },
        nearHitTop1: { hits: nearHitTop1, total: n, rate: pct(nearHitTop1, n) },
        sameBranchTop1: {
          hits: sameBranchTop1,
          total: n,
          rate: pct(sameBranchTop1, n),
        },
        noMatchCount,
        emptyContainerMistakes,
        fastPathDirectRate: pct(fastPathDirect, n),
        avgCallsPerPage: Number((totalCalls / Math.max(1, n)).toFixed(2)),
        avgLatencyMs: Math.round(totalLatencyMs / Math.max(1, n)),
        p50LatencyMs: percentile(sortedLat, 0.5),
        p90LatencyMs: percentile(sortedLat, 0.9),
        totalInputTokens,
        totalOutputTokens,
        totalCachedInputTokens,
        attribution,
        topConfusions: [...confusions.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 20)
          .map(([k, count]) => {
            const [expected, predicted] = k.split(" ||| ");
            return { expected, predicted, count };
          }),
      };
    } else {
      for (const item of preparedCases) {
        caseDiagnostics.push({
          id: item.c.id,
          title: item.c.page.title.slice(0, 100),
          url: item.c.page.url,
          extractQuality: item.c.extractQuality,
          expectedId: item.c.expectedFolderId,
          expectedPath: item.c.expectedFolderPath,
          recalledRank48: item.rank48,
        });
      }
    }

    const total = preparedCases.length;
    const avgFastChars = fastPromptSizes.length
      ? Math.round(
          fastPromptSizes.reduce((a, b) => a + b, 0) / fastPromptSizes.length,
        )
      : 0;

    const report = {
      timestamp: new Date().toISOString(),
      dataset: opts.dataset,
      dryRun,
      strategy: opts.strategy,
      scope: {
        folders: folders.length,
        trainBookmarks: trainBookmarks.length,
        cases: total,
      },
      extraction: {
        rich: qualityRecall.rich.total,
        metaOnly: qualityRecall["meta-only"].total,
        titleOnly: qualityRecall["title-only"].total,
        avgExcerptChars: Math.round(totalExcerptChars / Math.max(1, total)),
      },
      recall: {
        avgShortlistLen: Number(
          (totalFusedLen / Math.max(1, total)).toFixed(1),
        ),
        shortlistUnder6Count: fusedUnder6,
        summary: {
          folderSearchTop15: {
            hits: folderSearchHits15,
            total,
            rate: pct(folderSearchHits15, total),
          },
          titleIndexTop15: {
            hits: titleSearchHits15,
            total,
            rate: pct(titleSearchHits15, total),
          },
          lexicalRecallTop15: {
            hits: lexicalHits15,
            total,
            rate: pct(lexicalHits15, total),
          },
          referenceLibraryTop15: {
            hits: refLibHits15,
            total,
            rate: pct(refLibHits15, total),
          },
          ...(embedActive
            ? {
                semanticTop15: {
                  hits: semanticHits15,
                  total,
                  rate: pct(semanticHits15, total),
                },
              }
            : {}),
          weakDomainHit: {
            hits: weakDomainHits,
            total,
            rate: pct(weakDomainHits, total),
          },
          fusedTop5: { hits: fusedHits5, total, rate: pct(fusedHits5, total) },
          fusedTop15: {
            hits: fusedHits15,
            total,
            rate: pct(fusedHits15, total),
          },
          fusedTop30: {
            hits: fusedHits30,
            total,
            rate: pct(fusedHits30, total),
          },
          fusedTop48: {
            hits: fusedHits48,
            total,
            rate: pct(fusedHits48, total),
          },
          fusedNearTop48: {
            hits: fusedNearHits48,
            total,
            rate: pct(fusedNearHits48, total),
          },
        },
        byHoldoutDensity: Object.fromEntries(
          Object.entries(densityRecall).map(([k, v]) => [
            k,
            {
              top15: { hits: v.h15, total: v.total, rate: pct(v.h15, v.total) },
              top48: { hits: v.h48, total: v.total, rate: pct(v.h48, v.total) },
            },
          ]),
        ),
        byQuality: Object.fromEntries(
          Object.entries(qualityRecall).map(([k, v]) => [
            k,
            {
              top15: { hits: v.h15, total: v.total, rate: pct(v.h15, v.total) },
              top48: { hits: v.h48, total: v.total, rate: pct(v.h48, v.total) },
            },
          ]),
        ),
        byCategory: [...categoryRecall.entries()]
          .map(([category, v]) => ({
            category,
            total: v.total,
            top15Hits: v.h15,
            top15Rate: pct(v.h15, v.total),
            top48Hits: v.h48,
            top48Rate: pct(v.h48, v.total),
          }))
          .sort((a, b) => b.total - a.total),
        recallMissSamples,
      },
      prompt: {
        fullCatalogChars: fullCatalog.length,
        fullCatalogEstTokens: approxTokens(fullCatalog),
        routingPath:
          folders.length > effectiveSingleShotLimit
            ? adaptiveFrontier.usable
              ? `Case B (>${effectiveSingleShotLimit} folders): adaptive frontier (${adaptiveFrontier.branches.length} branches) -> fast Top-40+escape / thorough 2-stage routing`
              : `Case C (>${effectiveSingleShotLimit} flat folders): fast Top-48 shortlist -> coarse-scan fallback`
            : `Case A (<=${effectiveSingleShotLimit} folders): single-shot`,
        ...(embedActive ? { embedModel, embedInputTokens } : {}),
        avgFastShortlistChars: avgFastChars,
        avgFastShortlistEstTokens: fastPromptTokens.length
          ? Math.round(
              fastPromptTokens.reduce((a, b) => a + b, 0) /
                fastPromptTokens.length,
            )
          : 0,
        coarseGroupCount,
        coarseTotalChars,
        coarseTotalEstTokens,
      },
      ...(liveSummary ? { live: liveSummary } : {}),
      cases: caseDiagnostics,
    };

    // Baseline diffing
    let diff = null;
    if (opts.compare) {
      const base = JSON.parse(await readFile(resolve(opts.compare), "utf8"));
      const baseById = new Map((base.cases ?? []).map((c) => [c.id, c]));
      const curById = new Map(caseDiagnostics.map((c) => [c.id, c]));
      let shared = 0;
      let baseR48 = 0;
      let curR48 = 0;
      let baseT1 = 0;
      let curT1 = 0;
      let baseT3 = 0;
      let curT3 = 0;
      const fixed = [];
      const regressed = [];
      for (const [id, cur] of curById) {
        const prev = baseById.get(id);
        if (!prev) continue;
        shared++;
        if (prev.recalledRank48 >= 0) baseR48++;
        if (cur.recalledRank48 >= 0) curR48++;
        if (
          typeof prev.exactTop1 === "boolean" &&
          typeof cur.exactTop1 === "boolean"
        ) {
          if (prev.exactTop1) baseT1++;
          if (cur.exactTop1) curT1++;
          if (prev.exactTop3) baseT3++;
          if (cur.exactTop3) curT3++;
          if (!prev.exactTop1 && cur.exactTop1)
            fixed.push({ id, title: cur.title, expected: cur.expectedPath });
          if (prev.exactTop1 && !cur.exactTop1)
            regressed.push({
              id,
              title: cur.title,
              expected: cur.expectedPath,
              nowPredicted: cur.predictedTop3?.[0]?.path ?? "<NO_MATCH>",
            });
        }
      }
      diff = {
        baseline: opts.compare,
        sharedCases: shared,
        recall48Delta: `${baseR48}/${shared} (${pct(baseR48, shared)}) -> ${curR48}/${shared} (${pct(curR48, shared)})`,
        ...(liveSummary && base.live
          ? {
              liveDelta: {
                exactTop1: `${baseT1}/${shared} (${pct(baseT1, shared)}) -> ${curT1}/${shared} (${pct(curT1, shared)})`,
                exactTop3: `${baseT3}/${shared} (${pct(baseT3, shared)}) -> ${curT3}/${shared} (${pct(curT3, shared)})`,
                avgInputTokens: `${Math.round(base.live.totalInputTokens / Math.max(1, base.scope.cases))} -> ${Math.round(liveSummary.totalInputTokens / Math.max(1, total))}`,
                avgLatencyMs: `${base.live.avgLatencyMs}ms -> ${liveSummary.avgLatencyMs}ms`,
                fixed,
                regressed,
              },
            }
          : {}),
      };
    }

    if (opts.save) {
      const savePath = resolve(opts.save);
      await mkdir(dirname(savePath), { recursive: true });
      await writeFile(
        savePath,
        JSON.stringify({ ...report, diff }, null, 2) + "\n",
        "utf8",
      );
      const mdPath = savePath.replace(/\.json$/i, ".md");
      await writeFile(mdPath, buildMarkdownSummary(report, diff), "utf8");
    }

    const { cases: _omit, ...consoleReport } = report;
    console.log(
      JSON.stringify({ ...consoleReport, ...(diff ? { diff } : {}) }, null, 2),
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
