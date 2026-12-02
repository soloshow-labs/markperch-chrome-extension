import { expect, it } from "vitest";
import { pageRecallQuery } from "../../src/search/page-query";
import { lexicalRecall } from "../../src/search/lexical-recall";

it("keeps a short product name and its public identity without sensitive URL fields", () => {
  const query = pageRecallQuery({
    title: "Flow",
    headings: [],
    url: "https://username:password@labs.google/fx/tools/flow?token=secret#private",
  });
  expect(query).toContain("Flow");
  expect(query).toContain("https://labs.google/fx/tools/flow");
  expect(query).not.toMatch(/username|password|token|secret|private/);
});

it("preserves original title and heading prefix without widening the local query budget", () => {
  const page = {
    title: "a".repeat(230),
    headings: ["important heading"],
    url: "https://site.test/tool",
  };
  const original = `${page.title} ${page.headings.join(" ")}`;
  const query = pageRecallQuery(page);
  expect(query.startsWith(original)).toBe(true);
  expect(query.length).toBeLessThanOrEqual(256);
  expect(pageRecallQuery({ ...page, title: "b".repeat(300) })).toBe(
    "b".repeat(256),
  );
});

it("does not add unsupported or invalid page identities", () => {
  for (const url of ["chrome://extensions/", "file:///private/file", "invalid"])
    expect(pageRecallQuery({ title: "Document", headings: [], url })).toBe(
      "Document",
    );
});

it("reserves bounded space for a description even when the title is very long", () => {
  const page = {
    title: "x".repeat(512),
    description: "container orchestration deployment",
    headings: ["Download"],
    url: "https://username:password@acorn.example/?token=secret",
  };
  const query = pageRecallQuery(page);
  expect(query).toContain(page.description);
  expect(query.length).toBeLessThanOrEqual(256);
  expect(query).not.toMatch(/username|password|token|secret/);
});

it("prioritizes tag slots ahead of a long multi-word title without starving title or description", () => {
  const query = pageRecallQuery({
    title:
      "Building Resilient Distributed Event Streaming Pipelines Using Modern Cloud Native Architectures",
    tags: ["Kafka", "Streaming", "Microservices"],
    description: "Partition rebalancing and consumer lag monitoring guide.",
    headings: [],
    url: "https://events.example/kafka",
  });
  expect(query.length).toBeLessThanOrEqual(256);
  const tokens = query.split(/\s+/);
  // First 6 tokens allocate 3 tags -> 2 title -> 1 description
  expect(tokens.slice(0, 6)).toEqual([
    "Kafka",
    "Streaming",
    "Microservices",
    "Building",
    "Resilient",
    "Partition",
  ]);
});

it("reserves title and description slots even when 6+ tags are provided and keeps URL intact", () => {
  const query = pageRecallQuery({
    title: "Vite Bundler Guide",
    tags: [
      "Frontend",
      "Rollup",
      "ESBuild",
      "Tooling",
      "HMR",
      "Plugin",
      "TypeScript",
    ],
    description: "Fast module resolution for web apps.",
    headings: [],
    url: "https://vite.example/guide",
  });
  expect(query.length).toBeLessThanOrEqual(256);
  const tokens = query.split(/\s+/);
  expect(tokens.slice(0, 6)).toEqual([
    "Frontend",
    "Rollup",
    "ESBuild",
    "Vite",
    "Bundler",
    "Fast",
  ]);
  expect(query).toContain("https://vite.example/guide");
  expect(query).toContain("Fast module resolution for web apps.");
});

it("surfaces description tokens in the first 6 slots alongside a long title when tags are absent", () => {
  const query = pageRecallQuery({
    title:
      "Understanding Memory Ownership Borrow Checker Lifetimes Zero Cost Abstractions",
    description: "Rust compiler diagnostics tutorial.",
    headings: [],
    url: "https://rust.example/book",
  });
  expect(query.length).toBeLessThanOrEqual(256);
  const tokens = query.split(/\s+/);
  // No tags -> Pass 1 gives 2 title + 1 description; Pass 2 cascades remaining 3 to title
  expect(tokens.slice(0, 6)).toContain("Rust");
  expect(tokens.slice(0, 6)).toContain("Understanding");
  expect(query).toContain("Rust compiler diagnostics tutorial.");
  expect(query).toContain("https://rust.example/book");
});

it("skips >48-char or <2-char synthetic tokens and strips invisible control characters", () => {
  const query = pageRecallQuery({
    title: `A ${"z".repeat(60)} Valid\u200BTitle`,
    tags: ["X", "GraphQL\u200D"],
    description: "Schema\u0007 federation",
    headings: [],
    url: "https://api.example/graphql",
  });
  expect(query.length).toBeLessThanOrEqual(256);
  expect(query.startsWith("GraphQL Valid Title Schema")).toBe(true);
  expect(query).not.toMatch(/[\u200B\u200D\u0007]/);
});

it("caps slotPrefix without starving original title/headings or truncating URL mid-path", () => {
  const longTags = Array.from(
    { length: 8 },
    (_, i) => `LongCategoryTagName${i}${"x".repeat(22)}`,
  );
  const longTitle =
    "Comprehensive Architecture Guide for Distributed Storage Engines";
  const longDesc =
    "Detailed walkthrough of log-structured merge trees, compaction strategies, and write-ahead recovery.";
  const url = "https://storage.example.org/docs/lsm-architecture";

  const query = pageRecallQuery({
    title: longTitle,
    tags: longTags,
    description: longDesc,
    headings: ["Compaction Overview"],
    url,
  });
  expect(query.length).toBeLessThanOrEqual(256);
  expect(query).toContain("Comprehensive Architecture Guide");
  expect(query).toContain(url);

  const shortTitleQuery = pageRecallQuery({
    title: "Go",
    tags: ["Golang", "Concurrency", "Channels"],
    description:
      "Effective Go programming patterns for structured concurrency, context cancellation, worker pools, and error handling.",
    headings: [],
    url: "https://golang.example.org/doc/effective_go_guide",
  });
  expect(shortTitleQuery.length).toBeLessThanOrEqual(256);
  expect(shortTitleQuery).toContain("Go");
  expect(shortTitleQuery).toContain(
    "https://golang.example.org/doc/effective_go_guide",
  );
  expect(shortTitleQuery).not.toContain("effective_ ");
});

it("skips generic schema and og:type noise tags when allocating recall expansion slots", () => {
  const query = pageRecallQuery({
    title: "BullMQ Message Queue for NodeJS",
    tags: ["object", "WebApplication", "SoftwareApplication", "Redis"],
    description: "Background job processing with Redis streams.",
    headings: [],
    url: "https://github.com/taskforcesh/bullmq",
  });
  const tokens = query.split(/\s+/).slice(0, 6);
  expect(tokens).not.toContain("object");
  expect(tokens).not.toContain("WebApplication");
  expect(tokens).not.toContain("SoftwareApplication");
  expect(query).not.toContain("WebApplication");
  expect(tokens).toContain("Redis");
  expect(tokens).toContain("BullMQ");
});

it("falls back to body text when only generic metadata noise tags are present", async () => {
  const page = {
    title: "Home",
    description: "",
    tags: ["WebApplication", "object"],
    headings: [],
    text: "PostgreSQL schema migrations and zero-downtime indexing guide for production relational databases.",
    url: "https://db.example/",
  };
  const query = pageRecallQuery(page);
  expect(query).not.toMatch(/WebApplication|object/i);
  expect(query).toMatch(/PostgreSQL/i);
  expect(query).toMatch(/schema/i);
  expect(query).toMatch(/migrations/i);

  const searchedTokens: string[] = [];
  await lexicalRecall(
    query,
    async (token) => {
      searchedTokens.push(token);
      return [];
    },
    async () => [],
  );
  expect(searchedTokens).not.toContain("webapplication");
  expect(searchedTokens).toContain("postgresql");
  expect(searchedTokens).toContain("schema");
  expect(searchedTokens).toContain("migrations");
});
