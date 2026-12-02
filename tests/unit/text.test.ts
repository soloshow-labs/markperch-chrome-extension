import { describe, expect, it } from "vitest";
import {
  EXPANSION_STOPWORDS,
  TOPIC_STOPWORDS,
  canonicalUrlKey,
  cleanText,
  cleanTrackingUrl,
  isAllowedBookmarkUrl,
  normalizeText,
  segmentWords,
  stripTrackingParams,
  zhSegmenter,
} from "../../src/shared/text";

describe("shared text and URL primitives", () => {
  it("cleans NFKC, invisible/bidi/control chars, and collapses whitespace while preserving case", () => {
    const dirty =
      "  ＡＩ\u200b\u0007\u202e  Engineering\ufeff\t\nGuide   2026  ";
    expect(cleanText(dirty)).toBe("AI Engineering Guide 2026");
    expect(normalizeText(dirty)).toBe("ai engineering guide 2026");
  });

  it("segments Chinese, English, and mixed text via shared zhSegmenter", () => {
    const parts = [...zhSegmenter.segment("前端工程化 TypeScript 指南")]
      .filter((s) => s.isWordLike)
      .map((s) => s.segment);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    expect(parts).toContain("TypeScript");

    expect(segmentWords("  React\u200b 前端 工具  ")).toEqual([
      "react",
      "前端",
      "工具",
    ]);
    expect(segmentWords("  React\u200b 前端 工具  ", false)).toEqual([
      "React",
      "前端",
      "工具",
    ]);
    expect(segmentWords("  React\u200b 性能优化  ")).toEqual(
      [...zhSegmenter.segment("react 性能优化")]
        .filter((s) => s.isWordLike)
        .map((s) => s.segment),
    );
    expect(segmentWords("   ---   ")).toEqual([]);
  });

  it("keeps EXPANSION_STOPWORDS narrower than TOPIC_STOPWORDS", () => {
    for (const word of ["the", "and", "for", "with", "its"]) {
      expect(EXPANSION_STOPWORDS.has(word)).toBe(true);
      expect(TOPIC_STOPWORDS.has(word)).toBe(true);
    }
    for (const term of ["ai", "llm", "api", "github", "docs", "tutorial"]) {
      expect(EXPANSION_STOPWORDS.has(term)).toBe(false);
      expect(TOPIC_STOPWORDS.has(term)).toBe(true);
    }
    expect(TOPIC_STOPWORDS.has("大模型")).toBe(true);
    expect(TOPIC_STOPWORDS.has("开源")).toBe(true);
  });

  it("re-exports URL helpers and strips tracking parameters in place", () => {
    const params = new URLSearchParams(
      "utm_source=x&utm_medium=y&fbclid=123&spm_id_from=333&q=vitest&page=2",
    );
    expect(stripTrackingParams(params)).toBe(true);
    expect(params.toString()).toBe("q=vitest&page=2");
    expect(stripTrackingParams(params)).toBe(false);

    const cleaned = cleanTrackingUrl(
      "https://example.com/post?utm_campaign=launch&id=7#sec",
    );
    expect(cleaned.cleaned).toBe("https://example.com/post?id=7#sec");
    expect(cleaned.removedParams).toEqual(["utm_campaign"]);
    expect(canonicalUrlKey("https://EXAMPLE.com/post/?id=7&fbclid=1#sec")).toBe(
      "https://example.com/post?id=7",
    );
    expect(
      isAllowedBookmarkUrl(
        "https://example.com/post?id=7#sec",
        "https://example.com/post?utm_campaign=launch&id=7#sec",
      ),
    ).toBe(true);
  });
});
