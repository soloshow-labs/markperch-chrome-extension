#!/usr/bin/env node
// Opt-in golden accuracy evaluation harness for MarkPerch's recommendation pipeline.
// Runs against the real TypeScript production modules via Vite SSR loader (zero runtime deps).
//
// Usage:
//   Dry-run (zero network calls, verifies recall lift + prompt structure + cache prefix):
//     node scripts/eval-accuracy.mjs --dry-run
//
//   Live evaluation against any OpenAI-compatible, Anthropic, or local Ollama endpoint:
//     EVAL_ENDPOINT=https://api.deepseek.com/v1 EVAL_MODEL=deepseek-chat EVAL_API_KEY=... \
//       node scripts/eval-accuracy.mjs
//
//   A/B comparison (baseline without portraits/counts/cross-lingual rank vs. upgraded):
//     EVAL_ENDPOINT=http://127.0.0.1:11434/v1 EVAL_MODEL=qwen2.5:7b \
//       node scripts/eval-accuracy.mjs --compare
import { createServer } from "vite";

const args = new Set(process.argv.slice(2));
const compareMode = args.has("--compare");
const forceDryRun = args.has("--dry-run");
const endpoint = (process.env.EVAL_ENDPOINT ?? "").trim();
const model = (process.env.EVAL_MODEL ?? "").trim();
const apiKey = (process.env.EVAL_API_KEY ?? "").trim();
const protocol =
  (process.env.EVAL_PROTOCOL ?? "openai").trim() === "anthropic"
    ? "anthropic"
    : "openai";
const language =
  (process.env.EVAL_LANGUAGE ?? "zh-CN").trim() === "en" ? "en" : "zh-CN";
const dryRun = forceDryRun || !endpoint || !model;

function buildTaxonomy() {
  const rawFolders = [
    // Group 1: 开发与工程
    {
      id: "g-dev",
      parentId: "root",
      title: "开发与工程",
      path: "书签栏 / 开发与工程",
      count: 0,
    },
    {
      id: "dev-fe",
      parentId: "g-dev",
      title: "前端框架",
      path: "书签栏 / 开发与工程 / 前端框架",
      count: 28,
      portrait: {
        purpose: "React、Vue、Svelte 等现代前端框架与构建工具",
        includes: ["React", "Vue", "Next.js", "Vite"],
        distinctions: ["不含纯 UI 设计规范（放UI设计系统）", "不含后端框架"],
      },
      bookmarks: [
        "React Documentation - Learn React Hooks and Components",
        "Vite | Next Generation Frontend Tooling",
        "Next.js by Vercel - The React Framework",
        "Svelte 5 Runes and Compiler Guide",
      ],
    },
    {
      id: "dev-be",
      parentId: "g-dev",
      title: "后端与架构",
      path: "书签栏 / 开发与工程 / 后端与架构",
      count: 22,
      portrait: {
        purpose: "服务端框架、微服务通信与分布式系统架构",
        includes: ["Go", "Rust", "gRPC", "分布式架构"],
        distinctions: ["不含数据库引擎（放数据库与存储）"],
      },
      bookmarks: [
        "Axum - Ergonomic and modular web framework in Rust",
        "gRPC High performance open source universal RPC framework",
        "Go Standard Library net/http and Concurrency Patterns",
      ],
    },
    {
      id: "dev-auto",
      parentId: "g-dev",
      title: "浏览器自动化",
      path: "书签栏 / 开发与工程 / 浏览器自动化",
      count: 15,
      portrait: {
        purpose: "端到端测试、无头浏览器驱动与网页爬虫自动化",
        includes: ["Playwright", "Puppeteer", "CDP", "E2E 测试"],
        distinctions: ["不含日常 Chrome 扩展开发（放Chrome扩展与脚本）"],
      },
      bookmarks: [
        "Playwright - Fast and reliable end-to-end testing for modern web apps",
        "Puppeteer - Headless Chrome Node.js API",
        "Chrome DevTools Protocol Viewer",
      ],
    },
    {
      id: "dev-db",
      parentId: "g-dev",
      title: "数据库与存储",
      path: "书签栏 / 开发与工程 / 数据库与存储",
      count: 19,
      portrait: {
        purpose: "关系型、向量、KV 数据库与存储引擎",
        includes: ["PostgreSQL", "SQLite", "Redis", "pgvector"],
        distinctions: ["不含商业智能看板平台（放数据分析与看板）"],
      },
      bookmarks: [
        "PostgreSQL: The World's Most Advanced Open Source Relational Database",
        "DuckDB - An in-process SQL OLAP database management system",
        "SQLite WAL Mode and Indexing Internals",
      ],
    },
    {
      id: "dev-ops",
      parentId: "g-dev",
      title: "运维与容器",
      path: "书签栏 / 开发与工程 / 运维与容器",
      count: 17,
      portrait: {
        purpose: "Docker、Kubernetes、CI/CD 与基础设施即代码",
        includes: ["Docker", "Kubernetes", "GitHub Actions", "Terraform"],
        distinctions: ["不含本地 Shell 工具（放终端与命令行）"],
      },
      bookmarks: [
        "Kubernetes Production-Grade Container Orchestration",
        "Docker Compose Specification and Multi-Stage Builds",
        "Terraform Infrastructure as Code Documentation",
      ],
    },
    {
      id: "dev-sec",
      parentId: "g-dev",
      title: "安全与认证",
      path: "书签栏 / 开发与工程 / 安全与认证",
      count: 9,
      portrait: {
        purpose: "Web 安全、OAuth/Passkey 认证与漏洞防护指南",
        includes: ["OAuth 2.1", "WebAuthn", "OWASP", "CSP"],
        distinctions: ["不含日常在线小工具"],
      },
      bookmarks: [
        "OWASP Top Ten Web Application Security Risks",
        "WebAuthn.guide - Passkeys and Public Key Authentication",
      ],
    },
    {
      id: "dev-perf",
      parentId: "g-dev",
      title: "性能调优",
      path: "书签栏 / 开发与工程 / 性能调优",
      count: 0, // Empty leaf folder — must remain valid!
    },
    // Group 2: AI 与大模型
    {
      id: "g-ai",
      parentId: "root",
      title: "AI 与大模型",
      path: "书签栏 / AI 与大模型",
      count: 0,
    },
    {
      id: "ai-apps",
      parentId: "g-ai",
      title: "AI 工具与产品",
      path: "书签栏 / AI 与大模型 / AI 工具与产品",
      count: 41,
      portrait: {
        purpose: "面向终端用户的 AI 聊天、搜索、写作与音视频成品应用",
        includes: ["ChatGPT", "Perplexity", "AI 视频生成", "AI 办公成品"],
        distinctions: ["不含开发者 SDK 与开源推理框架（放AI框架与Agent）"],
      },
      bookmarks: [
        "Perplexity AI - Answer Engine and Research Assistant",
        "Runway Gen-3 Alpha - AI Video Generation Studio",
        "NotebookLM - AI Research Assistant by Google",
      ],
    },
    {
      id: "ai-fw",
      parentId: "g-ai",
      title: "AI 框架与 Agent",
      path: "书签栏 / AI 与大模型 / AI 框架与 Agent",
      count: 34,
      portrait: {
        purpose: "面向开发者的 LLM 应用框架、Agent 编排、MCP 与推理服务",
        includes: ["LangGraph", "MCP", "vLLM", "Agent SDK"],
        distinctions: [
          "不含终端消费产品（放AI工具与产品）",
          "不含底层预训练代码（放模型训练与微调）",
        ],
      },
      bookmarks: [
        "vLLM: High-throughput and memory-efficient inference engine for LLMs",
        "Model Context Protocol (MCP) Specification and SDK",
        "LangGraph - Stateful Multi-Actor Agent Orchestration",
      ],
    },
    {
      id: "ai-train",
      parentId: "g-ai",
      title: "模型训练与微调",
      path: "书签栏 / AI 与大模型 / 模型训练与微调",
      count: 16,
      portrait: {
        purpose: "预训练、LoRA/SFT 微调、对齐强化学习与模型评测",
        includes: ["PyTorch", "LoRA", "RLHF", "GRPO", "预训练"],
        distinctions: ["不含上层 Agent 编排 SDK（放AI框架与Agent）"],
      },
      bookmarks: [
        "Unsloth - Fine-tune Llama and Qwen models 2x faster with LoRA",
        "MiniMind - Train a small language model from scratch in PyTorch",
        "TRL - Transformer Reinforcement Learning for SFT and DPO",
      ],
    },
    {
      id: "ai-prompt",
      parentId: "g-ai",
      title: "Prompt 与工作流",
      path: "书签栏 / AI 与大模型 / Prompt 与工作流",
      count: 18,
      portrait: {
        purpose: "提示词工程技巧、结构化输出模板与 Prompt 评估",
        includes: ["Prompt Engineering", "System Prompt", "Few-shot"],
        distinctions: ["不含完整编程推理框架（放AI框架与Agent）"],
      },
      bookmarks: [
        "Anthropic Prompt Engineering Interactive Guide",
        "OpenAI Structured Outputs and Prompt Caching Best Practices",
      ],
    },
    {
      id: "ai-paper",
      parentId: "g-ai",
      title: "论文与前沿研究",
      path: "书签栏 / AI 与大模型 / 论文与前沿研究",
      count: 24,
      portrait: {
        purpose: "arXiv 学术论文、模型技术报告与前沿机制研究",
        includes: ["arXiv", "Technical Report", "Transformer", "Scaling Laws"],
        distinctions: ["不含商业产品官网与普通教程"],
      },
      bookmarks: [
        "Attention Is All You Need - arXiv:1706.03762",
        "DeepSeek-R1: Incentivizing Reasoning Capability in LLMs via RL",
      ],
    },
    // Group 3: 设计与创意
    {
      id: "g-design",
      parentId: "root",
      title: "设计与创意",
      path: "书签栏 / 设计与创意",
      count: 0,
    },
    {
      id: "des-sys",
      parentId: "g-design",
      title: "UI 设计系统",
      path: "书签栏 / 设计与创意 / UI 设计系统",
      count: 21,
      portrait: {
        purpose: "设计规范、无障碍组件库、Design Tokens 与排版指南",
        includes: ["Figma", "Radix UI", "Design Tokens", "排版系统"],
        distinctions: ["不含纯图标与图片下载站（放图标与素材）"],
      },
      bookmarks: [
        "Radix Primitives - Unstyled accessible UI components",
        "Apple Human Interface Guidelines - Typography and Layout",
        "Tailwind CSS Design Tokens and Color Palette",
      ],
    },
    {
      id: "des-asset",
      parentId: "g-design",
      title: "图标与素材",
      path: "书签栏 / 设计与创意 / 图标与素材",
      count: 14,
      portrait: {
        purpose: "开源 SVG 图标库、矢量插画与免版权图库",
        includes: ["Lucide", "Heroicons", "SVG 图标", "Unsplash"],
        distinctions: ["不含完整组件设计规范（放UI设计系统）"],
      },
      bookmarks: [
        "Lucide - Beautiful & consistent open source SVG icons",
        "Phosphor Icons - Flexible icon family for interfaces",
        "Unsplash - Free High-Resolution Stock Photos",
      ],
    },
    {
      id: "des-viz",
      parentId: "g-design",
      title: "图表与可视化",
      path: "书签栏 / 设计与创意 / 图表与可视化",
      count: 12,
      portrait: {
        purpose: "白板绘图、架构流程图与交互式前端图表库",
        includes: ["Excalidraw", "Mermaid", "D3.js", "ECharts"],
        distinctions: ["不含企业 BI 数据库看板（放数据分析与看板）"],
      },
      bookmarks: [
        "Excalidraw - Virtual whiteboard for sketching hand-drawn diagrams",
        "Apache ECharts - JavaScript Interactive Charting Library",
        "Mermaid - Diagramming and charting tool for Markdown",
      ],
    },
    {
      id: "des-insp",
      parentId: "g-design",
      title: "交互灵感与案例",
      path: "书签栏 / 设计与创意 / 交互灵感与案例",
      count: 19,
      portrait: {
        purpose: "优秀产品落地页、微交互动效与网页视觉画廊",
        includes: ["Landing Page", "Mobbin", "Awwwards", "动效案例"],
        distinctions: ["不含前端底层框架（放前端框架）"],
      },
      bookmarks: [
        "Mobbin - Mobile & Web Design Inspiration Reference",
        "Godly - Astronomically good web design inspiration",
      ],
    },
    // Group 4: 产品与增长
    {
      id: "g-prod",
      parentId: "root",
      title: "产品与增长",
      path: "书签栏 / 产品与增长",
      count: 0,
    },
    {
      id: "prod-indie",
      parentId: "g-prod",
      title: "独立开发与出海",
      path: "书签栏 / 产品与增长 / 独立开发与出海",
      count: 26,
      portrait: {
        purpose: "独立开发者收款、SaaS 定价、上线发布与全球化变现",
        includes: ["Stripe", "Lemon Squeezy", "Indie Hacker", "SaaS 变现"],
        distinctions: ["不含纯前后端代码框架"],
      },
      bookmarks: [
        "Stripe Billing - Subscriptions and SaaS Pricing Infrastructure",
        "Lemon Squeezy - Merchant of Record for SaaS and Digital Products",
        "Product Hunt Launch Guide for Indie Makers",
      ],
    },
    {
      id: "prod-bi",
      parentId: "g-prod",
      title: "数据分析与看板",
      path: "书签栏 / 产品与增长 / 数据分析与看板",
      count: 11,
      portrait: {
        purpose: "产品埋点分析、漏斗实验与企业 BI 数据看板",
        includes: ["PostHog", "Apache Superset", "Metabase", "A/B 测试"],
        distinctions: ["不含前端通用绘图库（放图表与可视化）"],
      },
      bookmarks: [
        "Apache Superset - Modern Data Exploration and BI Platform",
        "PostHog - Open Source Product Analytics, Session Replay and Feature Flags",
        "Metabase - Business Intelligence Dashboards and SQL Analytics",
      ],
    },
    {
      id: "prod-seo",
      parentId: "g-prod",
      title: "SEO 与内容营销",
      path: "书签栏 / 产品与增长 / SEO 与内容营销",
      count: 8,
      portrait: {
        purpose: "搜索引擎优化、关键词分析与内容增长渠道",
        includes: ["Google Search Console", "Ahrefs", "SEO 审计", "Newsletter"],
        distinctions: ["不含产品界面设计"],
      },
      bookmarks: [
        "Ahrefs SEO Learning Center - Technical SEO and Keyword Research",
        "Google Search Central - Structured Data and Indexing Documentation",
      ],
    },
    // Group 5: 效率与工具
    {
      id: "g-eff",
      parentId: "root",
      title: "效率与工具",
      path: "书签栏 / 效率与工具",
      count: 0,
    },
    {
      id: "eff-pkm",
      parentId: "g-eff",
      title: "笔记与知识管理",
      path: "书签栏 / 效率与工具 / 笔记与知识管理",
      count: 20,
      portrait: {
        purpose: "双链笔记、稍后阅读、RSS 与个人知识库软件",
        includes: ["Obsidian", "Notion", "Readwise", "RSS 阅读器"],
        distinctions: ["不含程序员终端工具"],
      },
      bookmarks: [
        "Obsidian - Local-first Markdown Knowledge Base and Backlinks",
        "Readwise Reader - Read-it-later App for Articles, PDFs and RSS",
      ],
    },
    {
      id: "eff-cli",
      parentId: "g-eff",
      title: "终端与命令行",
      path: "书签栏 / 效率与工具 / 终端与命令行",
      count: 16,
      portrait: {
        purpose: "终端模拟器、Shell 效率增强与现代 CLI 命令行工具",
        includes: ["Ghostty", "ripgrep", "fzf", "tmux", "Zsh"],
        distinctions: ["不含云端容器编排（放运维与容器）"],
      },
      bookmarks: [
        "Ghostty - Fast, feature-rich, and cross-platform terminal emulator",
        "ripgrep (rg) - Recursively search directories for regex patterns",
        "fzf - Command-line fuzzy finder for terminal workflows",
      ],
    },
    {
      id: "eff-ext",
      parentId: "g-eff",
      title: "Chrome 扩展与脚本",
      path: "书签栏 / 效率与工具 / Chrome 扩展与脚本",
      count: 14,
      portrait: {
        purpose: "浏览器扩展开发框架、Manifest V3 文档与油猴用户脚本",
        includes: ["WXT", "Manifest V3", "Chrome Extensions", "Tampermonkey"],
        distinctions: ["不含 Playwright/Puppeteer 爬虫测试（放浏览器自动化）"],
      },
      bookmarks: [
        "WXT - Next-gen Web Extension Framework for Chrome and Firefox",
        "Chrome for Developers - Manifest V3 Extension Service Workers",
        "Tampermonkey - Userscript Manager for Modern Browsers",
      ],
    },
    {
      id: "eff-util",
      parentId: "g-eff",
      title: "在线小工具",
      path: "书签栏 / 效率与工具 / 在线小工具",
      count: 23,
      portrait: {
        purpose: "打开即用的网页格式转换、正则测试、图片压缩与编码工具",
        includes: ["regex101", "Squoosh", "JSON 格式化", "在线转换"],
        distinctions: ["不含需要安装的开发框架或 CLI"],
      },
      bookmarks: [
        "regex101 - Online regex tester and debugger for JavaScript and Python",
        "Squoosh - Compress and compare web images in browser",
        "CyberChef - The Cyber Swiss Army Knife for encoding and decoding",
      ],
    },
    // Group 6: 学习与阅读
    {
      id: "g-learn",
      parentId: "root",
      title: "学习与阅读",
      path: "书签栏 / 学习与阅读",
      count: 0,
    },
    {
      id: "learn-blog",
      parentId: "g-learn",
      title: "技术博客与周刊",
      path: "书签栏 / 学习与阅读 / 技术博客与周刊",
      count: 29,
      portrait: {
        purpose: "高质量个人工程博客、架构复盘长文与技术周刊",
        includes: ["工程博客", "Weekly", "Postmortem", "深度技术文章"],
        distinctions: ["不含 arXiv 学术论文（放论文与前沿研究）"],
      },
      bookmarks: [
        "Simon Willison's Weblog - Practical Engineering Notes and AI Tools",
        "Stripe Engineering Blog - Scaling Payment Infrastructure",
        "ByteByteGo Newsletter - System Design Weekly",
      ],
    },
    {
      id: "learn-course",
      parentId: "g-learn",
      title: "书籍与系统课程",
      path: "书签栏 / 学习与阅读 / 书籍与系统课程",
      count: 15,
      portrait: {
        purpose: "大学公开课、系统开源电子教材与经典技术书单",
        includes: ["MIT 6.824", "CS144", "开源教材", "系统课程"],
        distinctions: ["不含零散单篇博客"],
      },
      bookmarks: [
        "MIT 6.5840 Distributed Systems Course Schedule and Labs",
        "Crafting Interpreters - Free Online Book by Robert Nystrom",
      ],
    },
    {
      id: "learn-lang",
      parentId: "g-learn",
      title: "英语与外语学习",
      path: "书签栏 / 学习与阅读 / 英语与外语学习",
      count: 0, // Empty leaf folder #2 — must remain valid!
    },
  ];

  const folders = rawFolders.map((f, index) => ({
    id: f.id,
    parentId: f.parentId,
    title: f.title,
    path: f.path,
    canAddChildren: true,
    canModifySelf: true,
    index,
    revision: 1,
  }));
  const folderCounts = new Map(rawFolders.map((f) => [f.id, f.count]));
  const folderPortraits = new Map(
    rawFolders.filter((f) => f.portrait).map((f) => [f.id, f.portrait]),
  );
  const folderPurposes = new Map(
    rawFolders.filter((f) => f.portrait).map((f) => [f.id, f.portrait.purpose]),
  );
  const referenceRecords = [];
  let seq = 1;
  for (const f of rawFolders) {
    for (const title of f.bookmarks ?? []) {
      const id = `bm-${seq++}`;
      referenceRecords.push({
        id,
        folderId: f.id,
        project: `https://ref.example/${id}`,
        title,
      });
    }
  }
  const groupIds = new Set(
    rawFolders
      .filter(
        (f) => f.count === 0 && rawFolders.some((c) => c.parentId === f.id),
      )
      .map((f) => f.id),
  );
  return {
    folders,
    folderCounts,
    folderPortraits,
    folderPurposes,
    referenceRecords,
    groupIds,
  };
}

const GOLDEN_CASES = [
  // Cross-lingual + confusable sibling boundaries
  {
    id: "c01",
    category: "cross-lingual",
    expected: ["dev-auto"],
    page: {
      title: "Browser-Use Playwright Runner - Automated Web Testing",
      url: "https://github.com/example/browser-runner",
      description:
        "Headless Chromium E2E test automation and reliable DOM selectors built on Playwright and CDP.",
      headings: ["Playwright E2E Testing", "Headless Browser Automation"],
      tags: ["playwright", "e2e", "browser-automation"],
      text: "Run cross-browser automated end-to-end tests with auto-waiting, tracing, and Chrome DevTools Protocol.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c02",
    category: "boundary",
    expected: ["ai-fw"],
    page: {
      title: "PydanticAI - Agent Framework for Python Developers",
      url: "https://ai.pydantic.dev/",
      description:
        "Type-safe Python agent SDK with MCP tool integration, structured responses, and streaming.",
      headings: ["Build Production Agents", "MCP Server Support"],
      tags: ["agent", "mcp", "llm-sdk"],
      text: "PydanticAI brings FastAPI ergonomics to GenAI application development with dependency injection and tool calling.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c03",
    category: "boundary",
    expected: ["ai-apps"],
    page: {
      title: "Kling AI - Next-Gen AI Video & Image Creative Studio",
      url: "https://klingai.example.com/",
      description:
        "Turn text prompts and photos into cinematic 1080p videos directly in your browser.",
      headings: ["Text to Video", "Image to Video"],
      tags: ["ai-video", "creative-tool"],
      text: "Create realistic short films and product promos with one click. Built for creators, marketers, and storytellers.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c04",
    category: "boundary",
    expected: ["ai-train"],
    page: {
      title: "Axolotl - Post-Training, LoRA SFT and GRPO Fine-Tuning",
      url: "https://github.com/axolotl-ai-cloud/axolotl",
      description:
        "Streamline post-training of open-weight LLMs with QLoRA, DPO, GRPO, and multi-GPU FSDP.",
      headings: ["Fine-tuning Config", "LoRA and RLHF"],
      tags: ["pytorch", "lora", "fine-tuning"],
      text: "Train and align Llama, Qwen, and Mistral checkpoints using YAML configs, DeepSpeed, and FlashAttention.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c05",
    category: "boundary",
    expected: ["ai-prompt"],
    page: {
      title: "Prompting Guide: Chain-of-Thought & JSON Schema Templates",
      url: "https://prompting.example.dev/techniques",
      description:
        "Practical system prompt patterns, few-shot examples, and prompt caching layout tips.",
      headings: ["System Prompt Structure", "Few-Shot Evaluation"],
      tags: ["prompt-engineering", "system-prompt"],
      text: "Learn how to structure stable system instructions, avoid conflicting rubrics, and test prompt regressions.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c06",
    category: "boundary",
    expected: ["ai-paper"],
    page: {
      title: "[2503.12345] Scaling Test-Time Compute for Reasoning Models",
      url: "https://arxiv.org/abs/2503.12345",
      description:
        "Abstract: We study compute-optimal test-time scaling laws across mathematical reasoning benchmarks.",
      headings: ["Abstract", "Methodology", "Scaling Law Experiments"],
      tags: ["arxiv", "technical-report", "reasoning"],
      text: "Preprint submitted to arXiv cs.CL. We analyze verifier-guided search versus reinforcement learning compute budgets.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c07",
    category: "cross-lingual",
    expected: ["dev-db"],
    page: {
      title: "pgvector - Open-Source Vector Similarity Search for Postgres",
      url: "https://github.com/pgvector/pgvector",
      description:
        "Store embeddings alongside relational data in PostgreSQL with HNSW and IVFFlat indexes.",
      headings: ["Installation", "HNSW Index Tuning"],
      tags: ["postgresql", "vector-database", "sql"],
      text: "Exact and approximate nearest neighbor search using L2 distance, inner product, and cosine distance inside Postgres.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c08",
    category: "cross-lingual",
    expected: ["prod-bi"],
    page: {
      title: "Lightdash - Open Source BI & SQL Analytics Dashboards",
      url: "https://www.lightdash.example.com/",
      description:
        "Self-serve business intelligence dashboards, funnel charts, and metrics layer connected to dbt.",
      headings: ["Business Intelligence for Teams", "Explore SQL Metrics"],
      tags: ["bi", "analytics", "dashboards"],
      text: "Empower product managers and analysts to query warehouse tables, build KPI dashboards, and track retention.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c09",
    category: "boundary",
    expected: ["des-viz"],
    page: {
      title: "tldraw - Infinite Canvas & Collaborative Diagramming SDK",
      url: "https://tldraw.example.dev/",
      description:
        "Sketch architecture diagrams, flowcharts, and interactive drawings on a fast HTML canvas.",
      headings: ["Infinite Whiteboard", "Custom Shapes and Arrows"],
      tags: ["whiteboard", "diagrams", "visualization"],
      text: "Draw crisp system architecture sketches, wireframes, and interactive charts directly in React apps.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c10",
    category: "cross-lingual",
    expected: ["des-asset"],
    page: {
      title: "Tabler Icons - 5,800+ Free MIT-Licensed SVG Icons",
      url: "https://tabler.io/icons",
      description:
        "Pixel-perfect open-source SVG icons customizable in stroke width and color for web apps.",
      headings: ["Browse SVG Icons", "Copy SVG or React Component"],
      tags: ["svg", "icons", "assets"],
      text: "Search over 5,800 free vector icons ready to download as SVG, PNG, or sprite sheets.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c11",
    category: "boundary",
    expected: ["des-sys"],
    page: {
      title:
        "Base UI - Unstyled Accessible Component Primitives & Design Tokens",
      url: "https://base-ui.example.com/",
      description:
        "Accessible dialogs, menus, focus management, and semantic design tokens for building a design system.",
      headings: ["Design System Foundations", "Accessibility & ARIA"],
      tags: ["design-system", "ui-primitives", "accessibility"],
      text: "Comprehensive guidelines for component states, contrast tokens, and keyboard navigation specifications.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c12",
    category: "cross-lingual",
    expected: ["eff-cli"],
    page: {
      title: "Zellij - A Terminal Workspace and Multiplexer with Batteries",
      url: "https://zellij.dev/",
      description:
        "Modern Rust terminal multiplexer with floating panes, layouts, and plugin system for shell workflows.",
      headings: ["Terminal Multiplexer", "Keybindings and Layouts"],
      tags: ["terminal", "cli", "tmux-alternative"],
      text: "Manage split panes, persistent sessions, and zsh workflows seamlessly inside Ghostty, Alacritty, or iTerm2.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c13",
    category: "cross-lingual",
    expected: ["eff-ext"],
    page: {
      title: "Plasmo & Manifest V3 Chrome Extension Messaging Patterns",
      url: "https://docs.plasmo.example.com/messaging",
      description:
        "Build Chrome extensions with service workers, content scripts, shadow DOM UI, and chrome.storage.",
      headings: ["Manifest V3 Background Service Worker", "Content Script UI"],
      tags: ["chrome-extension", "manifest-v3", "browser-extension"],
      text: "Type-safe runtime messaging between popup, options page, content script, and Chrome Web Store packaging.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c14",
    category: "cross-lingual",
    expected: ["eff-pkm"],
    page: {
      title: "Logseq - Privacy-First Outliner & Local Markdown Knowledge Graph",
      url: "https://logseq.com/",
      description:
        "Organize daily notes, bidirectional backlinks, PDF annotations, and personal knowledge locally.",
      headings: ["Bi-directional Links", "Local Markdown Files"],
      tags: ["pkm", "notes", "markdown", "knowledge-base"],
      text: "A local-first note-taking workspace for connecting ideas, flashcards, and reading highlights.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c15",
    category: "cross-lingual",
    expected: ["prod-indie"],
    page: {
      title: "Paddle vs Stripe: Global SaaS Checkout, Tax & Subscription Guide",
      url: "https://indie.example.com/saas-payments",
      description:
        "How solo founders handle VAT, pricing tiers, annual plans, and global payouts for indie SaaS.",
      headings: ["Merchant of Record", "SaaS Pricing Experiments"],
      tags: ["saas", "indie-hacker", "stripe", "monetization"],
      text: "Lessons from launching micro-SaaS products overseas, reducing churn, and picking payment gateways.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c16",
    category: "standard",
    expected: ["dev-fe"],
    page: {
      title: "TanStack Router - Type-Safe Routing for React Applications",
      url: "https://tanstack.com/router",
      description:
        "Full-featured React router with 100% inferred TypeScript search params and Vite code splitting.",
      headings: ["React Routing", "Vite Integration"],
      tags: ["react", "typescript", "vite", "frontend"],
      text: "Built-in data caching, loaders, and nested layouts for modern single-page React applications.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c17",
    category: "standard",
    expected: ["dev-be"],
    page: {
      title: "ConnectRPC - Simple, Reliable Type-Safe gRPC for Go & Node",
      url: "https://connectrpc.com/",
      description:
        "Build browser- and gRPC-compatible Protobuf APIs in Go and Rust microservices.",
      headings: ["Protobuf Microservices", "Streaming RPC"],
      tags: ["grpc", "go", "backend", "microservices"],
      text: "Drop-in gRPC server and client libraries supporting HTTP/1.1, HTTP/2, and idiomatic Go handlers.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c18",
    category: "standard",
    expected: ["dev-ops"],
    page: {
      title: "OrbStack vs Docker Desktop: Lightweight Containers & K8s",
      url: "https://orbstack.dev/docs/containers",
      description:
        "Fast local Docker containers, Kubernetes clusters, and CI build caching for macOS.",
      headings: ["Docker Compose", "Local Kubernetes Cluster"],
      tags: ["docker", "kubernetes", "devops"],
      text: "Run production-parity container stacks, multi-stage builds, and Kubernetes manifests with low CPU overhead.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c19",
    category: "standard",
    expected: ["dev-sec"],
    page: {
      title: "OAuth 2.1 PKCE and Passkey Security Checklist for Web Apps",
      url: "https://oauth.net/2.1/",
      description:
        "Consolidates OAuth 2.0 best practices: mandatory PKCE, refresh token rotation, and CSRF protection.",
      headings: ["PKCE Authorization Flow", "Token Security"],
      tags: ["oauth", "security", "webauthn"],
      text: "Protect single-page apps and Chrome extensions against token leakage, XSS, and open redirects.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c20",
    category: "empty-leaf",
    expected: ["dev-perf"],
    page: {
      title: "Core Web Vitals: Optimizing INP, LCP & Main-Thread Latency",
      url: "https://web.dev/articles/optimize-inp",
      description:
        "Profile long tasks, reduce layout thrashing, and speed up browser rendering performance.",
      headings: ["Interaction to Next Paint", "Profiling Flamegraphs"],
      tags: ["performance", "web-vitals", "profiling"],
      text: "Step-by-step performance tuning: yield to the main thread, eliminate forced reflows, and benchmark frame drops.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c21",
    category: "empty-leaf",
    expected: ["learn-lang"],
    page: {
      title: "BBC Learning English - 6 Minute English & Grammar Reference",
      url: "https://www.bbc.co.uk/learningenglish",
      description:
        "Improve everyday English vocabulary, pronunciation, listening comprehension, and idioms.",
      headings: ["English Vocabulary", "Pronunciation Workshop"],
      tags: ["english", "language-learning", "vocabulary"],
      text: "Free audio lessons, transcripts, and grammar quizzes for intermediate and advanced English learners.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c22",
    category: "standard",
    expected: ["eff-util"],
    page: {
      title: "JSON Crack & Online Base64 / JWT / Diff Inspector",
      url: "https://tools.example.dev/json-formatter",
      description:
        "Instant browser-based JSON formatter, regex debugger, timestamp converter, and text diff tool.",
      headings: ["Format & Validate JSON", "No Login Required"],
      tags: ["online-tool", "json", "regex"],
      text: "Paste raw JSON, JWT tokens, or URL-encoded strings to decode and compare directly in your browser.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c23",
    category: "standard",
    expected: ["prod-seo"],
    page: {
      title: "Technical SEO Audit: Sitemaps, Canonical Tags & Core Indexing",
      url: "https://seo.example.com/technical-audit",
      description:
        "Fix crawl budget waste, canonical conflicts, and structured schema markup in Google Search Console.",
      headings: ["Crawlability & Indexing", "Keyword Cannibalization"],
      tags: ["seo", "search-console", "content-marketing"],
      text: "Complete checklist for improving organic search impressions, backlink profiles, and meta tag CTR.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c24",
    category: "standard",
    expected: ["learn-blog"],
    page: {
      title: "Cloudflare Engineering Blog: How We Cut P99 Latency by 60%",
      url: "https://blog.cloudflare.example.com/p99-postmortem",
      description:
        "Deep engineering write-up on lock contention, memory allocators, and production incident lessons.",
      headings: ["Root Cause Postmortem", "Architecture Lessons"],
      tags: ["engineering-blog", "postmortem"],
      text: "Every week our infrastructure engineers publish deep dives on real production incidents and architectural tradeoffs.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "c25",
    category: "standard",
    expected: ["learn-course"],
    page: {
      title: "Operating Systems: Three Easy Pieces (Free Online Textbook)",
      url: "https://pages.cs.wisc.edu/~remzi/OSTEP/",
      description:
        "Complete university OS textbook and homework labs covering virtualization, concurrency, and persistence.",
      headings: ["Course Chapters", "Homework & Projects"],
      tags: ["textbook", "computer-science", "course"],
      text: "Free online chapters and lecture assignments used in undergraduate operating systems courses worldwide.",
      truncated: false,
      mode: "body",
    },
  },
  // 5 explicit no-match cases (completely outside this developer/product taxonomy)
  {
    id: "nm01",
    category: "no-match",
    expected: [],
    page: {
      title: "Authentic Sichuan Mapo Tofu Recipe - Crispy Chili & Doubanjiang",
      url: "https://recipes.example.com/mapo-tofu",
      description:
        "Step-by-step home cooking recipe with silken tofu, Sichuan peppercorns, and Pixian bean paste.",
      headings: ["Ingredients", "Cooking Instructions"],
      tags: ["recipe", "sichuan-food", "cooking"],
      text: "Simmer diced tofu gently for 6 minutes, thicken with cornstarch slurry, and finish with freshly ground hua jiao.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "nm02",
    category: "no-match",
    expected: [],
    page: {
      title: "Kyoto 5-Day Autumn Foliage Travel Itinerary & JR Pass Guide",
      url: "https://travel.example.com/kyoto-autumn",
      description:
        "Best temples in Arashiyama, Kiyomizu-dera sunrise spots, ryokan stays, and train passes.",
      headings: ["Day 1: Higashiyama", "Hotel & Transport Tips"],
      tags: ["travel", "kyoto", "itinerary"],
      text: "Plan your November Japan trip with crowd-free morning walks, bus passes, and local kaiseki dinner reservations.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "nm03",
    category: "no-match",
    expected: [],
    page: {
      title: "16-Week Marathon Training Plan for Sub-4 Hour Finishers",
      url: "https://running.example.com/marathon-plan",
      description:
        "Weekly mileage buildup, tempo runs, long-run fueling gels, and taper schedule.",
      headings: ["Base Mileage", "Race Day Pacing"],
      tags: ["marathon", "running", "fitness"],
      text: "Gradually build from 40 km to 70 km per week with Zone 2 aerobic runs, hill repeats, and recovery days.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "nm04",
    category: "no-match",
    expected: [],
    page: {
      title: "2026 Personal Income Tax Brackets and Standard Deduction Table",
      url: "https://finance.example.gov/tax-brackets",
      description:
        "Marginal tax rates, filing deadlines, retirement IRA contribution limits, and deductions.",
      headings: ["Single vs Married Filing", "Deduction Limits"],
      tags: ["personal-finance", "tax"],
      text: "Review updated personal tax brackets, child tax credit phaseouts, and quarterly estimated tax due dates.",
      truncated: false,
      mode: "body",
    },
  },
  {
    id: "nm05",
    category: "no-match",
    expected: [],
    page: {
      title: "Monstera Deliciosa Houseplant Care: Light, Watering & Soil Mix",
      url: "https://plants.example.com/monstera-care",
      description:
        "How to encourage leaf fenestration, prevent root rot, and propagate stem cuttings indoors.",
      headings: ["Chunky Aroid Soil", "Humidity & Pruning"],
      tags: ["houseplants", "gardening"],
      text: "Keep soil airy with orchid bark and perlite, water only when the top two inches feel dry, and wipe dusty leaves.",
      truncated: false,
      mode: "body",
    },
  },
];

function simpleLexicalTitleRecall(folders, queryTokens, titleTokensFn) {
  const qSet = new Set(queryTokens);
  return folders
    .map((f) => {
      const fTokens = titleTokensFn(f.path);
      let hits = 0;
      for (const t of fTokens) if (qSet.has(t)) hits++;
      return { id: f.id, hits };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .map((x) => x.id);
}

function approxTokens(text) {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) cjk++;
    else other++;
  }
  return Math.ceil(cjk * 0.72 + other * 0.27);
}

async function run() {
  const server = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  try {
    const decisionMod = await server.ssrLoadModule(
      "/src/recommendation/decision-llm.ts",
    );
    const refMod = await server.ssrLoadModule(
      "/src/recommendation/reference-library.ts",
    );
    const typesMod = await server.ssrLoadModule("/src/recommendation/types.ts");
    const queryMod = await server.ssrLoadModule("/src/search/page-query.ts");
    const titleMod = await server.ssrLoadModule("/src/search/title-search.ts");
    const clientMod = await server.ssrLoadModule("/src/providers/client.ts");
    const transportMod = await server.ssrLoadModule(
      "/src/providers/transport.ts",
    );
    const configMod = await server.ssrLoadModule("/src/providers/config.ts");
    if (!dryRun) configMod.endpoint(endpoint);

    const inferProvider = () => {
      const explicit = (process.env.EVAL_PROVIDER ?? "").trim();
      if (explicit && configMod.providerIds.includes(explicit)) return explicit;
      if (protocol === "anthropic") return "Anthropic";
      const lower = endpoint.toLowerCase();
      if (lower.includes("deepseek")) return "DeepSeek";
      if (lower.includes("openai.com")) return "OpenAI";
      if (lower.includes("generativelanguage.googleapis.com"))
        return "Google Gemini";
      if (lower.includes("dashscope")) return "Alibaba DashScope";
      if (lower.includes(":11434")) return "Ollama";
      return "Custom";
    };

    const {
      folders,
      folderCounts,
      folderPortraits,
      folderPurposes,
      referenceRecords,
      groupIds,
    } = buildTaxonomy();
    const lib = refMod.createReferenceLibrary(
      folders.map((f) => ({ id: f.id, path: f.path })),
      referenceRecords,
      [],
      { cohort: "golden-eval" },
    );

    const referenceEvidence = (ids, page) => {
      const rows = lib.select(ids, page);
      return new Map(
        rows.map((r) => [
          r.folderId,
          refMod.referenceCriterion(r, folderPurposes.get(r.folderId)),
        ]),
      );
    };

    const runVariant = async (mode) => {
      const upgraded = mode === "upgraded";
      const capturedPrompts = [];
      const capturedPrefixes = [];
      let lexicalTop15Hits = 0;
      let fusedTop15Hits = 0;
      let crossLingualLexicalHits = 0;
      let crossLingualFusedHits = 0;
      let crossLingualTotal = 0;
      let posTotal = 0;
      let top1Correct = 0;
      let top3Correct = 0;
      let noMatchTotal = 0;
      let noMatchCorrect = 0;
      let groupMistakes = 0;
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let totalLatencyMs = 0;
      const failures = [];

      const liveProviders = dryRun
        ? null
        : new clientMod.Providers(
            transportMod.createTransport(
              { secret: async () => apiKey },
              async () => true,
              fetch,
              60_000,
            ),
          );
      const liveConfig = {
        ...configMod.defaults("jev"),
        provider: inferProvider(),
        protocol,
        endpoint,
        model,
        ...(apiKey ? {} : { noAuth: true }),
      };

      for (const item of GOLDEN_CASES) {
        const page = upgraded ? item.page : { ...item.page, tags: undefined };
        const qTokens = titleMod.titleTokens(queryMod.pageRecallQuery(page));
        const localIds = simpleLexicalTitleRecall(
          folders,
          qTokens,
          titleMod.titleTokens,
        );
        const refIds = upgraded ? lib.rankFolders(page, 15) : [];
        const combinedTop15 = [...new Set([...localIds, ...refIds])].slice(
          0,
          15,
        );

        if (item.expected.length) {
          posTotal++;
          const hitLex = item.expected.some((id) =>
            localIds.slice(0, 15).includes(id),
          );
          const hitFused = item.expected.some((id) =>
            combinedTop15.includes(id),
          );
          if (hitLex) lexicalTop15Hits++;
          if (hitFused) fusedTop15Hits++;
          if (item.category === "cross-lingual") {
            crossLingualTotal++;
            if (hitLex) crossLingualLexicalHits++;
            if (hitFused) crossLingualFusedHits++;
          }
        } else {
          noMatchTotal++;
        }

        const compact = typesMod.compactPageState(page);
        let providerInput = 0;
        let providerOutput = 0;
        const measuredProviders = dryRun
          ? {
              text: async (_cfg, prompt, _sig, opts) => {
                capturedPrompts.push(prompt);
                capturedPrefixes.push(
                  prompt.slice(0, opts?.cachePrefixLength ?? 0),
                );
                // Deterministic stub response for dry-run structural check.
                return JSON.stringify(
                  item.expected.length
                    ? {
                        matches: [
                          {
                            key: `f${folders.findIndex((f) => f.id === item.expected[0])}`,
                            score: 0.9,
                            reason: "dry-run",
                          },
                        ],
                      }
                    : { matches: [], noMatch: true },
                );
              },
            }
          : liveProviders.measure(
              () => {},
              (inp, out) => {
                providerInput += inp;
                providerOutput += out;
              },
            );

        const t0 = performance.now();
        const out = await decisionMod.decideWithChatLLM({
          folders,
          evidence: page,
          compactState: compact,
          config: liveConfig,
          providers: measuredProviders,
          profiles: new Map(),
          folderPurposes: upgraded ? folderPurposes : undefined,
          folderPortraits: upgraded ? folderPortraits : undefined,
          folderCounts: upgraded ? folderCounts : undefined,
          referenceEvidence,
          localIds,
          referenceIds: refIds,
          semanticIds: [],
          preferences: [],
          strategy: "fast",
          language,
          concurrency: 2,
          check: async () => {},
          signal: new AbortController().signal,
        });
        totalLatencyMs += performance.now() - t0;
        totalInputTokens += providerInput;
        totalOutputTokens += providerOutput;

        if (!dryRun) {
          if (item.expected.length) {
            const top1 = out.accepted[0];
            if (top1 && item.expected.includes(top1)) top1Correct++;
            if (
              out.accepted.slice(0, 3).some((id) => item.expected.includes(id))
            )
              top3Correct++;
            else
              failures.push({
                id: item.id,
                category: item.category,
                expected: item.expected,
                got: out.accepted,
              });
            if (top1 && groupIds.has(top1)) groupMistakes++;
          } else {
            if (!out.accepted.length) noMatchCorrect++;
            else
              failures.push({
                id: item.id,
                category: item.category,
                expected: ["no-match"],
                got: out.accepted,
              });
          }
        }
      }

      // Structural & prompt-cache invariants
      const staticCatalog = decisionMod.formatStaticCatalog(folders);
      const uniquePrefixes = new Set(capturedPrefixes);
      const avgPromptChars = capturedPrompts.length
        ? Math.round(
            capturedPrompts.reduce((s, p) => s + p.length, 0) /
              capturedPrompts.length,
          )
        : 0;
      const staticTokens = approxTokens(staticCatalog);
      const avgPromptTokens = capturedPrompts.length
        ? Math.round(
            capturedPrompts.reduce((s, p) => s + approxTokens(p), 0) /
              capturedPrompts.length,
          )
        : 0;

      // Verify static prefix stays 100% byte-identical across:
      // 1) saving a bookmark into an existing leaf folder (28 -> 29)
      // 2) saving the FIRST bookmark into an empty parent container (0 -> 1)
      // 3) invalidating a folder's portrait after saving a new bookmark into it
      const leafSavedCounts = new Map(folderCounts);
      leafSavedCounts.set("dev-fe", (leafSavedCounts.get("dev-fe") ?? 0) + 1);
      const groupFirstSaveCounts = new Map(folderCounts);
      groupFirstSaveCounts.set("g-dev", 1);
      const portraitsAfterInvalidation = new Map(folderPortraits);
      portraitsAfterInvalidation.delete("dev-fe");
      const purposesAfterInvalidation = new Map(folderPurposes);
      purposesAfterInvalidation.delete("dev-fe");
      const prefixForState = async (countsMap, purposesMap, portraitsMap) => {
        let seenPrefix = "";
        await decisionMod.decideWithChatLLM({
          folders,
          evidence: GOLDEN_CASES[0].page,
          compactState: typesMod.compactPageState(GOLDEN_CASES[0].page),
          config: liveConfig,
          providers: {
            text: async (_c, prompt, _s, opts) => {
              seenPrefix = prompt.slice(0, opts?.cachePrefixLength ?? 0);
              return JSON.stringify({
                matches: [{ key: "f3", score: 0.9, reason: "check" }],
              });
            },
          },
          profiles: new Map(),
          folderPurposes: upgraded ? purposesMap : undefined,
          folderPortraits: upgraded ? portraitsMap : undefined,
          folderCounts: upgraded ? countsMap : undefined,
          referenceEvidence,
          localIds: [],
          referenceIds: [],
          semanticIds: [],
          preferences: [],
          strategy: "fast",
          language,
          concurrency: 2,
          check: async () => {},
          signal: new AbortController().signal,
        });
        return seenPrefix;
      };
      const basePrefix = await prefixForState(
        folderCounts,
        folderPurposes,
        folderPortraits,
      );
      const leafSavePrefix = await prefixForState(
        leafSavedCounts,
        folderPurposes,
        folderPortraits,
      );
      const groupFirstSavePrefix = await prefixForState(
        groupFirstSaveCounts,
        folderPurposes,
        folderPortraits,
      );
      const portraitInvalidatedPrefix = await prefixForState(
        leafSavedCounts,
        purposesAfterInvalidation,
        portraitsAfterInvalidation,
      );
      const cachePrefixStableAfterSave = basePrefix === leafSavePrefix;
      const cachePrefixStableAfterGroupFirstSave =
        basePrefix === groupFirstSavePrefix;
      const cachePrefixStableAfterPortraitInvalidation =
        basePrefix === portraitInvalidatedPrefix;

      // Verify lossless > tree reconstruction + dynamic EMPTY CONTAINERS listing
      const lines = staticCatalog.split("\n");
      const stack = [];
      let roundTripOk = true;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(/^(f\d+)\s*\|\s*([^|]+)/);
        if (!m) {
          roundTripOk = false;
          break;
        }
        const rawLabel = m[2].trim();
        const dm = rawLabel.match(/^(>+)\s+(.+)$/);
        const depth = dm ? dm[1].length : 0;
        const name = dm ? dm[2].trim() : rawLabel;
        stack.length = depth;
        const rebuilt = depth === 0 ? name : `${stack[depth - 1]} / ${name}`;
        stack[depth] = rebuilt;
        const folderIdx = Number(m[1].slice(1));
        if (rebuilt !== folders[folderIdx].path) roundTripOk = false;
      }
      const emptyContainerMatch = (capturedPrompts[0] ?? "").match(
        /EMPTY CONTAINERS:\s*([^\n]+)/,
      );
      const emptyContainerKeys = emptyContainerMatch
        ? emptyContainerMatch[1]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean).length
        : 0;
      const avgDynamicScopeHints = capturedPrompts.length
        ? Math.round(
            (capturedPrompts.reduce(
              (s, p) => s + (p.match(/scope:/g)?.length ?? 0),
              0,
            ) /
              capturedPrompts.length) *
              10,
          ) / 10
        : undefined;
      const avgDynamicVsHints = capturedPrompts.length
        ? Math.round(
            (capturedPrompts.reduce(
              (s, p) => s + (p.match(/vs:/g)?.length ?? 0),
              0,
            ) /
              capturedPrompts.length) *
              10,
          ) / 10
        : undefined;

      return {
        mode,
        dryRun,
        dataset: {
          folders: folders.length,
          groups: groupIds.size,
          cases: GOLDEN_CASES.length,
          positive: posTotal,
          noMatch: noMatchTotal,
        },
        recall: {
          titleOnlyTop15: `${lexicalTop15Hits}/${posTotal} (${Math.round((lexicalTop15Hits / posTotal) * 100)}%)`,
          fusedTop15: `${fusedTop15Hits}/${posTotal} (${Math.round((fusedTop15Hits / posTotal) * 100)}%)`,
          crossLingualTitleOnly: `${crossLingualLexicalHits}/${crossLingualTotal} (${Math.round((crossLingualLexicalHits / crossLingualTotal) * 100)}%)`,
          crossLingualFused: `${crossLingualFusedHits}/${crossLingualTotal} (${Math.round((crossLingualFusedHits / crossLingualTotal) * 100)}%)`,
        },
        prompt: {
          staticCatalogChars: staticCatalog.length,
          staticCatalogEstTokens: staticTokens,
          avgPromptChars,
          avgPromptEstTokens: avgPromptTokens,
          cachePrefixStable: dryRun ? uniquePrefixes.size === 1 : undefined,
          cachePrefixStableAfterSave,
          cachePrefixStableAfterGroupFirstSave,
          cachePrefixStableAfterPortraitInvalidation,
          losslessTreeRoundTrip: roundTripOk,
          emptyContainerKeys,
          avgDynamicScopeHints,
          avgDynamicVsHints,
        },
        ...(dryRun
          ? {}
          : {
              live: {
                endpoint: new URL(endpoint).origin,
                model,
                protocol,
                top1Accuracy: `${top1Correct}/${posTotal} (${Math.round((top1Correct / posTotal) * 100)}%)`,
                top3HitRate: `${top3Correct}/${posTotal} (${Math.round((top3Correct / posTotal) * 100)}%)`,
                noMatchAccuracy: `${noMatchCorrect}/${noMatchTotal} (${Math.round((noMatchCorrect / noMatchTotal) * 100)}%)`,
                groupContainerMistakes: groupMistakes,
                avgLatencyMs: Math.round(totalLatencyMs / GOLDEN_CASES.length),
                totalInputTokens,
                totalOutputTokens,
                failures,
              },
            }),
      };
    };

    const reports = compareMode
      ? [await runVariant("baseline"), await runVariant("upgraded")]
      : [await runVariant("upgraded")];

    console.log(
      JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2),
    );
    for (const r of reports) {
      if (!r.prompt.losslessTreeRoundTrip) {
        console.error("FAIL: lossless tree round-trip check failed!");
        process.exitCode = 1;
      }
      if (r.dryRun && !r.prompt.cachePrefixStable) {
        console.error("FAIL: static cache prefix drifted across pages!");
        process.exitCode = 1;
      }
      if (!r.prompt.cachePrefixStableAfterSave) {
        console.error(
          "FAIL: static cache prefix invalidated after saving a bookmark!",
        );
        process.exitCode = 1;
      }
      if (!r.prompt.cachePrefixStableAfterGroupFirstSave) {
        console.error(
          "FAIL: static cache prefix invalidated after first bookmark in empty parent container!",
        );
        process.exitCode = 1;
      }
      if (!r.prompt.cachePrefixStableAfterPortraitInvalidation) {
        console.error(
          "FAIL: static cache prefix invalidated after portrait fingerprint invalidation!",
        );
        process.exitCode = 1;
      }
    }
  } finally {
    await server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
