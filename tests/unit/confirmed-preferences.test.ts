import { expect, it } from "vitest";
import {
  applyConfirmedPreferences,
  matchConfirmedSamples,
  type ConfirmedSample,
} from "../../src/recommendation/confirmed-preferences";
import type {
  PageEvidence,
  RecommendationResult,
} from "../../src/recommendation/types";

const page: PageEvidence = {
  title: "Playwright",
  url: "https://current.test/",
  description: "",
  headings: [],
  text: "",
  truncated: false,
  mode: "metadata",
};
const result: RecommendationResult = {
  status: "complete",
  best: "a",
  alternatives: ["b", "c", "d"],
  folders: [],
  local: [],
  timings: {},
};
function sample(
  id: string,
  title = `Playwright ${id}`,
  parentId = "b",
  url = `https://history.test/${id}`,
): ConfirmedSample {
  return { id, title, parentId, url };
}
const rank = (samples: ConfirmedSample[], input = page, base = result) =>
  applyConfirmedPreferences(base, matchConfirmedSamples(samples, input));

it("requires repeated independent confirmations and only reorders accepted candidates", () => {
  expect(rank([sample("one")]).best).toBe("a");
  const ranked = rank([sample("one"), sample("two")]);
  expect([ranked.best, ...ranked.alternatives]).toEqual(["b", "a", "c", "d"]);
  expect(ranked.preference).toEqual({
    matchedExamples: 2,
    supportedFolders: 1,
    applied: true,
  });
  expect(result.best).toBe("a");
  expect(
    rank([
      sample("one", undefined, "outside"),
      sample("two", undefined, "outside"),
    ]).best,
  ).toBe("a");
});

it("deduplicates URLs, tracking parameters, fragments and repeated titles", () => {
  expect(
    rank([
      sample(
        "one",
        "Playwright intro",
        "b",
        "https://history.test/x?utm_source=first#one",
      ),
      sample(
        "two",
        "Playwright guide",
        "b",
        "https://history.test/x?utm_source=second#two",
      ),
    ]).preference?.matchedExamples,
  ).toBe(1);
  expect(
    rank([sample("one", "Playwright Intro"), sample("two", "playwright intro")])
      .best,
  ).toBe("a");
  expect(
    rank([sample("one", undefined, "b", page.url), sample("two")]).best,
  ).toBe("a");
});

it("keeps the original ranking when multiple folders have repeated support", () => {
  const ranked = rank([
    sample("one"),
    sample("two"),
    sample("three", undefined, "c"),
    sample("four", undefined, "c"),
  ]);
  expect(ranked.best).toBe("a");
  expect(ranked.preference?.supportedFolders).toBe(2);
  expect(
    rank([
      sample("one"),
      sample("two"),
      sample("three", undefined, "outside"),
      sample("four", undefined, "outside"),
    ]).best,
  ).toBe("a");
});

it("discards conflicting destinations for the same URL or title", () => {
  const evidence = matchConfirmedSamples(
    [
      sample("one", "Playwright intro", "b", "https://history.test/x"),
      sample("two", "Playwright intro", "c", "https://history.test/x"),
    ],
    page,
  );
  expect(evidence.conflictingPages).toBe(1);
  expect(evidence.matches).toEqual([]);
  expect(
    matchConfirmedSamples(
      [
        sample("one", "Playwright intro"),
        sample("two", "Playwright intro", "c"),
      ],
      page,
    ).matches,
  ).toEqual([]);
});

it("matches Chinese topics without requiring spaces, with bounded evidence per folder", () => {
  const input = { ...page, title: "视频修复与画质增强" };
  const samples = [
    "视频修复画质增强案例",
    "视频修复画质增强实践",
    "视频修复画质增强模型",
    "视频修复画质增强教程",
  ].map((title, i) => sample(String(i), title));
  const ranked = rank(samples, input);
  expect(ranked.best).toBe("b");
  expect(ranked.preference?.matchedExamples).toBe(3);
});

it("does not learn hostname rules, generic words or partial word matches", () => {
  for (const title of ["GitHub AI Tools", "Java", "Browser automation"]) {
    const input = { ...page, title, url: "https://history.test/new" };
    expect(
      matchConfirmedSamples(
        [
          sample("one", "JavaScript GitHub AI Tools"),
          sample("two", "JavaScript official docs"),
        ],
        input,
      ).matches,
    ).toEqual([]);
  }
});

it("does not convert incomplete or empty recommendations into confident results", () => {
  const evidence = matchConfirmedSamples([sample("one"), sample("two")], page);
  const incomplete = { ...result, status: "incomplete" as const };
  const empty = { ...result, status: "no-match" as const, best: null };
  expect(applyConfirmedPreferences(incomplete, evidence)).toBe(incomplete);
  expect(applyConfirmedPreferences(empty, evidence)).toBe(empty);
});

it("deduplicates expanded tracking parameters via stripTrackingParams and ignores shared TOPIC_STOPWORDS", () => {
  expect(
    rank([
      sample(
        "one",
        "Playwright intro",
        "b",
        "https://history.test/doc?spm=1001.1&vd_source=a&id=42#s1",
      ),
      sample(
        "two",
        "Playwright guide",
        "b",
        "https://history.test/doc?id=42&gbraid=abc&igshid=xyz&mc_cid=99#s2",
      ),
    ]).preference?.matchedExamples,
  ).toBe(1);
  expect(
    matchConfirmedSamples(
      [
        sample("one", "开源免费 AI 大模型工具文档指南"),
        sample("two", "开源免费 LLM 工具教程"),
      ],
      { ...page, title: "AI 大模型工具文档" },
    ).matches,
  ).toEqual([]);
});
