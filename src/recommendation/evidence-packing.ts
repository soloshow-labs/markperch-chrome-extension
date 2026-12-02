import {
  EXPANSION_STOPWORDS,
  cleanText,
  normalizeText,
  segmentWords,
} from "../shared/text";
import type { PageEvidence } from "./types";

const tokens = (s: string) =>
  new Set(
    segmentWords(s).filter((w) => w.length > 1 && !EXPANSION_STOPWORDS.has(w)),
  );
const overlap = (s: string, query: Set<string>) =>
  [...tokens(s)].filter((x) => query.has(x)).length;

const CJK_RE =
  /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]|\p{Script=Han}/u;

/** Keep a whole-word prefix when splitting an ASCII word near a space. Never split a surrogate pair. */
function clip(s: string, limit: number): string {
  s = cleanText(s);
  if (s.length <= limit) return s;
  let prefix = s.slice(0, Math.max(0, limit - 1));
  if (/[\uD800-\uDBFF]$/.test(prefix)) prefix = prefix.slice(0, -1);
  if (
    /[A-Za-z0-9]$/.test(prefix) &&
    /[A-Za-z0-9]/.test(s[prefix.length] ?? "")
  ) {
    const lastSpace = prefix.lastIndexOf(" ");
    if (lastSpace > 0 && prefix.length - lastSpace <= 24) {
      const tail = prefix.slice(lastSpace + 1);
      if (!CJK_RE.test(tail)) {
        prefix = prefix.slice(0, lastSpace).trimEnd();
      }
    }
  }
  return prefix + "…";
}

/** GitHub titles often spend the entire small budget on owner/repo. Retain the description. */
export function exampleDescription(title: string): string {
  const parts = title.slice(0, 4096).split(/\s+---\s+/);
  // Translated titles repeat the same project: prefer the first description with useful text.
  const descriptions = parts
    .map((part) =>
      cleanText(part)
        .replace(/^GitHub\s*-\s*/i, "")
        .replace(/\s*[·|]\s*GitHub\s*$/i, ""),
    )
    .map((part) => part.replace(/^[\w.-]+\/[\w.-]+\s*[:：]\s*/, "").trim());
  return descriptions.find((s) => s.length >= 4) || cleanText(title);
}

function phrases(text: string, page: boolean): string[] {
  return text
    .slice(0, 6000)
    .split(
      page
        ? /\n+|(?<=[。！？；;])\s*|(?<=[.!?])\s+/
        : /\n+|(?<=[。！？；;])\s*|(?<=[.!?])\s+|[，,]\s*/,
    )
    .map(cleanText)
    .filter(Boolean);
}
const boilerplate =
  /\b(download|install(?:ation)?|quick\s*start|windows|ubuntu|appimage|npm|pip)\b|下载|安装|快速开始/i;
const footerNoise =
  /\b(license|copyright|all\s+rights\s+reserved|related\s+posts)\b|相关推荐|版权声明|扫码关注/i;

/** Rank existing phrases only; never use the reference folder or fetch additional content. */
function select(
  text: string,
  query: Set<string>,
  budget: number,
  page = false,
): string {
  const rawPhrases = phrases(text, page);
  const ranked = rawPhrases
    .filter((s) => !page || !footerNoise.test(s) || overlap(s, query) > 0)
    .map((s, i) => {
      const hits = overlap(s, query);
      const posWeight = 2 / (1 + i / 4);
      const shortPenalty = s.length < 12 ? 1 : 0;
      const noisePenalty =
        page &&
        (boilerplate.test(s) ||
          (footerNoise.test(s) && hits === 0) ||
          /give.*star|contribut|thank|感谢|致谢|├──|└──|~\//i.test(s))
          ? 8
          : 0;
      const scopePenalty =
        !page &&
        /父级|邻居|相邻目录/.test(s) &&
        !/此处|本目录|本文件夹|侧重|聚焦/.test(s)
          ? 4
          : 0;
      return {
        s,
        i,
        score:
          hits * 2 + posWeight - shortPenalty - noisePenalty - scopePenalty,
      };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const chosen: { s: string; i: number }[] = [];
  let remaining = budget;
  for (const item of ranked) {
    if (remaining < 16) break;
    if (chosen.some((x) => x.s === item.s)) continue;
    // A long first paragraph must not crowd out short, informative phrases later on.
    if (item.s.length > remaining && chosen.length) continue;
    const value = clip(item.s, remaining);
    chosen.push({ s: value, i: item.i });
    remaining -= value.length + 1;
  }
  return chosen
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s)
    .join(page ? "\n" : " ");
}

export function packPage(
  page: Pick<PageEvidence, "title" | "description" | "headings" | "text">,
) {
  const title = cleanText(page.title.slice(0, 512));
  const body = cleanText(page.text.slice(0, 6000));
  const redundant =
    !body ||
    normalizeText(body) === normalizeText(title) ||
    normalizeText(body) === normalizeText(page.description);
  const queryTokens = tokens(title + " " + page.description.slice(0, 512));
  const usefulHeadings = page.headings
    .slice(0, 12)
    .filter(
      (h) =>
        !boilerplate.test(h) &&
        (!footerNoise.test(h) || overlap(h, queryTokens) > 0),
    );
  const quality =
    redundant && !cleanText(page.description) && !usefulHeadings.length
      ? "title-only"
      : redundant || body.length < 160
        ? "limited"
        : "body";
  return {
    title: clip(
      title.replace(/^GitHub\s*-\s*/i, "").replace(/\s*[·|]\s*GitHub$/i, ""),
      180,
    ),
    description: clip(page.description, 180),
    headings: usefulHeadings.slice(0, 3).map((h) => clip(h, 80)),
    text: redundant ? "" : select(page.text, queryTokens, 720, true),
    quality,
  };
}
