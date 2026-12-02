export {
  canonicalUrlKey,
  cleanTrackingUrl,
  isAllowedBookmarkUrl,
  stripTrackingParams,
} from "../bookmarks/url-clean";

/** Shared Chinese/mixed-script word segmenter instance. */
export const zhSegmenter = new Intl.Segmenter("zh", { granularity: "word" });

/** Strip invisible/control/bidi characters, collapse whitespace, and trim (preserves case). */
export function cleanText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(
      /[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** NFKC-normalize, cleanText, and lowercase. */
export function normalizeText(value: string): string {
  return cleanText(value).toLowerCase();
}

/** Extract word-like segments via zhSegmenter (optionally normalized). */
export function segmentWords(value: string, normalize = true): string[] {
  const input = normalize ? normalizeText(value) : cleanText(value);
  if (!input) return [];
  const words: string[] = [];
  for (const part of zhSegmenter.segment(input)) {
    if (part.isWordLike) words.push(part.segment);
  }
  return words;
}

/** Function-word stopwords skipped during lexical query expansion. */
export const EXPANSION_STOPWORDS: ReadonlySet<string> = new Set(
  "the and for with from this that your you are how using use of to in on is as by an at or it be its".split(
    " ",
  ),
);

/** Broader topic/boilerplate stopwords skipped during preference & reference matching. */
export const TOPIC_STOPWORDS: ReadonlySet<string> = new Set(
  "the and for with from this that your you are can how using use home github project open source software tool tools free online official docs documentation guide tutorial ai llm api 中文 官方 网站 一个 一款 可以 提供 支持 用于 基于 通过 使用 项目 工具 平台 系统 开源 免费 教程 文档 指南 学习 人工智能 大模型 of to in on is as by an at or it be its".split(
    " ",
  ),
);
