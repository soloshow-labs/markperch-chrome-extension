import { expect, it } from "vitest";
import {
  exampleDescription,
  packPage,
} from "../../src/recommendation/evidence-packing";
const page = {
  title: "Minimal editorial illustration skill",
  description: "",
  headings: [],
  text: "Create minimalist illustrations for articles with quiet paper and poetic line art.",
};

it("handles translated GitHub titles and keeps bare names when there is no description", () => {
  expect(
    exampleDescription(
      "GitHub - org/tool: 用于训练模型。 --- org/tool: Train models. · GitHub",
    ),
  ).toBe("用于训练模型。");
  expect(exampleDescription("org/tool")).toBe("org/tool");
  expect(exampleDescription("Course: Introduction to AI")).toBe(
    "Course: Introduction to AI",
  );
});
it("marks duplicated title evidence as insufficient without inventing a body", () => {
  const p = packPage({
    title: "Product Showcase",
    description: "",
    headings: [],
    text: "  Product Showcase  ",
  });
  expect(p.quality).toBe("title-only");
  expect(p.text).toBe("");
  expect(
    packPage({ ...page, text: "", description: "A course for beginners" })
      .quality,
  ).toBe("limited");
});
it("prioritizes useful later content over long installation and download material", () => {
  const p = packPage({
    ...page,
    title: "Model training toolkit",
    text:
      "Download Windows Ubuntu AppImage installers from Releases. ".repeat(24) +
      " This toolkit supports parameter-efficient model training and fine-tuning on consumer GPUs.\nIt provides a training dataset editor and evaluation tools.",
    headings: ["Download", "Quick Start", "Training features"],
  });
  expect(p.text).toContain("parameter-efficient");
  expect(p.text).toContain("dataset editor");
  expect(p.headings).toEqual(["Training features"]);
  expect(p.text.length).toBeLessThanOrEqual(720);
});
it("preserves comma-connected meaning in page excerpts", () => {
  const sentence =
    "This tool does not generate models, it trains and evaluates existing models.";
  const p = packPage({ ...page, title: "Training models", text: sentence });
  expect(p.text).toBe(sentence);
});

it("clips mixed CJK/ASCII without collapsing to a lone leading English token", () => {
  const cjkTitle =
    "React 框架在大型企业级前端应用中的状态管理、服务端渲染、代码分割、缓存策略、微前端架构设计与核心链路性能优化完整实践指南与案例分析";
  const cjkHeading =
    "TypeScript 类型体操与大型全栈工程架构设计中的泛型约束、条件类型推断与编译性能优化详细实践说明";
  const p = packPage({
    title: cjkTitle.repeat(2),
    description: "",
    headings: [cjkHeading],
    text: "正文介绍前端工程架构。",
  });
  expect(p.title.length).toBeLessThanOrEqual(180);
  expect(p.title).toContain("框架在大型企业级前端应用中的状态管理");
  expect(p.title).not.toBe("React…");
  expect(p.headings[0]!.length).toBeLessThanOrEqual(80);
  expect(p.headings[0]).toContain("类型体操与大型全栈工程架构设计");
  expect(p.headings[0]).not.toBe("TypeScript…");
});

it("clips ASCII on word boundaries only when splitting mid-word near a space", () => {
  const longHeading =
    "Comprehensive guide to distributed transaction coordination architecture patterns";
  const p1 = packPage({
    title: "Distributed Transactions",
    description: "",
    headings: [longHeading],
    text: "Short body.",
  });
  // 80-char clip ends mid-word ("patter|ns") -> snaps back before "patterns"
  expect(p1.headings[0]).toBe(
    "Comprehensive guide to distributed transaction coordination architecture…",
  );

  // When char 79 ends a complete word right before a space, do not drop that word
  // 66 + 4 + 1 + 8 = 79 chars ("... four boundary"), char 79 is " "
  const shiftedBoundary = "alpha ".repeat(11) + "four boundary next";
  const exact79 = shiftedBoundary.slice(0, 79);
  expect(exact79.endsWith("boundary")).toBe(true);
  expect(shiftedBoundary[79]).toBe(" ");
  const p2 = packPage({
    title: "Boundary",
    description: "",
    headings: [shiftedBoundary],
    text: "Short body.",
  });
  expect(p2.headings[0]).toBe(`${exact79}…`);

  // Single >24-char token without nearby space keeps prefix instead of wiping back
  const noSpaceLong = "Lead " + "x".repeat(90);
  const p3 = packPage({
    title: "Long token",
    description: "",
    headings: [noSpaceLong],
    text: "Short body.",
  });
  expect(p3.headings[0]).toHaveLength(80);
  expect(p3.headings[0]).toContain("xxxxxxxx");
});

it("ranks general-domain sentences by position and title/description overlap without domain heuristics", () => {
  const p = packPage({
    title: "Sourdough Bread Fermentation Guide",
    description: "Wild yeast starter hydration and oven spring baking steps.",
    headings: ["Ingredients", "Related Posts"],
    text: [
      "Welcome to our weekly newsletter archive.",
      "Maintain your wild yeast starter at warm room temperature for active fermentation.",
      "High hydration dough builds gluten strength during slow cold proofing before baking.",
      "Random side note about kitchen towels.",
    ].join("\n"),
  });
  expect(p.text).toContain("wild yeast starter");
  expect(p.text).toContain("hydration dough");
  expect(p.headings).toEqual(["Ingredients"]);
});

it("removes footer noise on short pages unless query overlap indicates license/copyright relevance", () => {
  const shortPage = packPage({
    title: "GraphQL Schema Design",
    description: "Best practices for typed APIs.",
    headings: ["Schema Rules", "Related Posts", "版权声明"],
    text: [
      "Use explicit input types for mutations.",
      "Copyright 2026 Example Corp. All rights reserved.",
      "版权声明：转载请注明出处。",
      "扫码关注公众号获取更多文章。",
    ].join("\n"),
  });
  expect(shortPage.text).toContain("explicit input types");
  expect(shortPage.text).not.toMatch(
    /Copyright|All rights reserved|版权声明|扫码关注/,
  );
  expect(shortPage.headings).toEqual(["Schema Rules"]);

  const licensePage = packPage({
    title: "MIT License Comparison",
    description: "Open source license permissions and copyright notice rules.",
    headings: ["MIT License", "Related Posts"],
    text: [
      "The MIT License permits commercial reuse with copyright notice retention.",
      "Related posts about travel photography.",
    ].join("\n"),
  });
  expect(licensePage.text).toContain("MIT License permits commercial reuse");
  expect(licensePage.text).not.toContain("Related posts");
  expect(licensePage.headings).toEqual(["MIT License"]);
});

it("drops all footer noise on short footer-only pages without leaking boilerplate", () => {
  const footerOnly = packPage({
    title: "Python Asyncio",
    description: "Coroutines and event loops.",
    headings: ["Related Posts"],
    text: [
      "Copyright 2026 Acme Corp. All rights reserved.",
      "Related posts: Best ramen in Tokyo.",
      "版权声明：未经允许禁止转载。",
      "扫码关注微信公众号。",
    ].join("\n"),
  });
  expect(footerOnly.text).toBe("");
  expect(footerOnly.headings).toEqual([]);
});

it("does not penalize license-topic sentences on long pages and handles CJK Extension B in clip", () => {
  const filler = Array.from(
    { length: 12 },
    (_, i) =>
      `Section ${i} describes general repository layout and contributor onboarding workflows in detail.`,
  );
  const longLicensePage = packPage({
    title: "Apache License Compliance",
    description: "Software license patent grant and notice obligations.",
    headings: [],
    text: [
      ...filler,
      "The Apache license grants patent rights and requires preserving copyright notices in distributions.",
    ].join("\n"),
  });
  expect(longLicensePage.text).toContain("Apache license grants patent rights");

  const extBTitle =
    "Rust " +
    "𠀀".repeat(10) +
    "系统编程与异步运行时架构设计指南" +
    "详细实践说明".repeat(25);
  const packedExtB = packPage({
    title: extBTitle,
    description: "",
    headings: [],
    text: "Short body.",
  });
  expect(packedExtB.title.length).toBeLessThanOrEqual(180);
  expect(packedExtB.title).not.toBe("Rust…");
});
