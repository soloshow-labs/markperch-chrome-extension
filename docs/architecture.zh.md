# MarkPerch · 归签

把当前网页放进你已有的 Chrome 书签目录。先保证手动搜索和收藏可用，再按需使用 AI 推荐；最终由用户确认保存。

当前版本：**0.1.0**。更新日期：**2026-12-02**。MIT 开源版本。

采用 [MIT 许可证](../LICENSE)。模型服务需要使用者自己的 Key（本地 Ollama 等本机服务可免密钥），项目不提供公共额度；手动收藏免费。数据流与权限见 [隐私说明](../PRIVACY.md)，依赖版权见 [第三方声明](../THIRD_PARTY_NOTICES.md)。

## 快速开始

普通使用者：从项目 GitHub Releases 下载发行 ZIP，解压后按 [安装使用指南](install-guide.md) 在 Chrome 加载扩展。项目尚未上架应用商店。

开发者：使用 Node.js 22，在检出或解压的仓库根目录执行：

```sh
npm ci
npm run build
```

打开 `chrome://extensions`，开启开发者模式，加载 `.output/chrome-mv3`。先用工具栏按钮完成一次手动收藏；需要 AI 时再到扩展设置填写自己的服务配置。开发验证与贡献见 [CONTRIBUTING.md](../CONTRIBUTING.md)。

代码目录为你检出的 `markperch-chrome-extension` 仓库根目录，本地开发主分支为 `main`。

| 文档                                                | 读者与内容                                                        |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| 本文                                                | 开发架构：当前功能、技术实现、模型、数据与已知限制                |
| [离线安装包安装与使用指南](install-guide.md)        | 普通用户：使用现成 ZIP 安装、填写 Key、收藏与更新                 |
| [English installation guide](install-guide.en.md)   | End users (English): unpacked ZIP install, AI setup, and upgrades |

## 1. 开发初衷与产品边界

用户已有数百个层级目录和数千条书签。收藏一篇文章或一个工具时，真正费时的往往是回忆自己的目录结构、区分几个相近目录，以及判断网页的主要用途。

归签希望利用用户原有的分类习惯：先让手动查找和保存足够可靠，再用网页内容、目录完整路径、已有收藏样例和目录画像辅助选择。AI 给出首选及备选，用户确认后才写入 Chrome 书签。

难点并不只是识别网页主题。例如，同一个项目既能创作又能发布内容，用户可能主要把它当成创作工具；“创建新的 Agent Skills”和“发现/安装 Agent Skills”共享许多词，但使用目的不同。目录名和网页关键词都不足以单独决定归属。历史收藏位置也是参考标签，可能已经过时，不能无条件当作正确答案。

当前范围：

- Chrome 原生书签是事实来源；插件维护镜像与派生索引，不接管书签所有权。
- 不依赖项目自建后端、账号中心或统一计费服务；每位使用者自行配置模型服务。
- 自动推荐不会自行批量移动、合并或删除书签目录。
- 手动搜索、收藏、编辑和撤销可在不配置模型的情况下使用。
- 暂未实现跨浏览器产品、团队共享分类系统或浏览器内本地模型推理（已支持不含密钥的配置、模型路由与目录说明 JSON 导入导出）。

界面语言支持简体中文和英文，首次默认简体中文。设置页“界面语言”选择后点击“应用并刷新”；该偏好仅保存在 `chrome.storage.local.language`，不改目录、书签、Key、模型提示或已有索引。界面文案集中在 `src/i18n/`，常驻悬浮入口使用独立的小词典（`src/i18n/launcher.ts`）。主题统一由 `src/ui/theme.ts` 通过 `document.documentElement.dataset.resolvedTheme`（`"dark" | "light"`）驱动。

## 2. 现有功能

| 功能                   | 行为与边界                                                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 快速打开               | 工具栏按钮、`Alt + Shift + M` 快捷键（macOS 对应 Option），以及用户授权后启用的右侧贴边书签图标（平时收起，悬停展开，支持拖动并自动靠右保留高度，点击 × 在当前网站隐藏）；支持单实例防重复弹窗，打开回退/收藏弹窗时定位在当前浏览器窗口右上角并做多屏防越界修正 |
| 目录搜索               | 按目录名、完整路径、拼音和首字母查找（含 IME 组合输入防护与 ~80ms 防抖）；同名目录通过路径区分                                                                                                                                                                  |
| 收藏与新建目录         | 先选择目录再确认收藏；新建目录输入框支持按 `Enter` 直接创建（创建本身不会收藏网页）；开启 `autoCloseAfterSave`（默认开启）后，保存成功展示 2.5 秒可撤销/可保持打开倒计时（悬停或聚焦暂停），关闭该选项后留在面板继续编辑                                        |
| 已收藏页面编辑         | 同一 URL 一条记录时直接编辑，多条时先选择记录；提供“疑似已收藏”（仅追踪参数或锚点差异）直达“编辑原书签”入口，并支持移除书签后立即恢复                                                                                                                           |
| 撤销最近保存           | 根据持久操作记录撤销；发现书签被外部改动时阻止覆盖，不保证恢复旧兄弟排序                                                                                                                                                                                        |
| AI 推荐                | 用户明确开启后，打开面板自动推荐；支持 Chat LLM（OpenAI 兼容 / Anthropic 原生，含 SSE 流式增量预览）与 TypeSafe Jev 双引擎，返回最多 1 个首选 + 3 个备选（可附 `suggestedFolder` 新建建议）；手选后迟到结果不能覆盖手选                                         |
| 深入分析               | 用户主动点击时补充网页用途分析再推荐；在 Chat LLM 且未配置独立网页分析模型时单步直传约 3,000 字正文，配置了独立模型时保留两步总结；不是失败后自动追加的收费步骤                                                                                                 |
| 本地标题索引           | 监听 Chrome 书签变化更新标题检索与目录证据，支持批量标题查询与短生命周期只读搜索缓存                                                                                                                                                                            |
| 语义索引               | 独立开关默认关闭；开启并主动构建目录向量后，有效且完整时按策略门控用于补充候选，相同输入指纹可复用旧向量                                                                                                                                                        |
| 目录画像               | 主动批量读取部分公开收藏网页，用文本模型整理目录用途；支持“软过期（soft）”策略，在结构一致且仅有少量书签增减时沿用旧说明并标记提示                                                                                                                              |
| 共享账号池、用量与备份 | 支持将常用服务商凭据加密保存为共享账号并跨能力复用（支持内联编辑换 Key 与两步确认解除绑定）；按日统计本地请求、输入/输出及缓存命中 Tokens（命中率 %）；支持 v2 无密钥 JSON 备份导出与恢复                                                                       |
| 忽略目录               | 忽略所选目录及后代的推荐、索引、画像与学习，仍允许手动选中收藏；规则按目录 ID 跟随改名和移动                                                                                                                                                                    |
| 排除站点               | 按完整 origin 排除 AI 数据处理；对应历史标题也不进入新的云索引和偏好证据                                                                                                                                                                                        |
| 收藏反馈               | 根据有效手选记录，在已通过模型校验的前 4 项中进行受约束的本地排序调整，并作为弱线索供模型客观参考；提供统计与清除入口                                                                                                                                           |
| 受限页面回退           | 普通网页无法注入时打开扩展弹窗窗口；必要时按需申请可选 `tabs` 权限读取标题和 URL                                                                                                                                                                                |

URL 的“是否已收藏”采用保守匹配（仅按规范化路径与查询，不因域名相同误判为同一网页），注意不要与“疑似已收藏”（忽略常见追踪参数/锚点）及偏好学习中的去重标识混淆。

## 3. 服务配置与模型选择

| 能力     | 用途                             | 协议                                                                                           | 配置                                                                                                                                                                             |
| -------- | -------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 推荐服务 | 目录粗筛/精排与适配度检查        | OpenAI 兼容 (`/chat/completions`)、Anthropic 原生 (`/messages`) 或 TypeSafe Jev (`/systemone`) | 可选主流大模型（OpenAI / Claude / Gemini / DeepSeek / 通义千问 / 本地 Ollama 等）、TypeSafe Jev（默认 `https://api.typesafe.ai/v1`，`jev-latest`）或自定义端点；可复用共享账号池 |
| 网页分析 | 独立模型的深入分析、生成目录说明 | OpenAI 兼容 (`/chat/completions`) 或 Anthropic 原生 (`/messages`)                              | 可配置任意兼容聊天服务；普通推荐不自动调用，未配置独立模型时 Chat LLM 的深入分析复用推荐模型                                                                                     |
| 参考收藏 | 目录描述与当前网页的向量检索     | `/embeddings`                                                                                  | 需支持浮点 Embedding 的服务；独立开关默认关闭，配置后还需主动更新参考资料                                                                                                        |

模型调用约定与保护：

- **共享账号池**：服务商账号池将 Base URL、协议与加密密钥统一维护，供三项能力复用；支持内联编辑名称/地址/更换 Key（修改 Base URL 后会提示已绑定能力重新保存同步），删除前两步确认并列明受影响的能力绑定，解除绑定后保留各能力原有模型与地址配置。
- **确定性与思考控制**：`decision` 与 `portrait` 结构化任务在非推理模型上显式固定 `temperature: 0`；对主流推理模型（DeepSeek、Z.AI、DashScope、Ollama、Google Gemini、OpenRouter、OpenAI）在 `portrait`/`analysis`/`test` 等任务自动关闭或降档思考预算；连接测试使用 `maxTokens: 256`，避免推理模型因输出配额过小误报 `text-output-limit`。
- **深入分析策略**：触发 `deep = true` 时，仅当配置了独立 `text`（网页分析）模型才执行“两步总结”（`task: "analysis", maxTokens: 512`）；若使用 Chat LLM 推荐且未配置独立 `text` 模型，则在单次决策请求中直接附带约 3,000 字清洗正文，减少一次往返与计费。
- **当前插件不附带公共 Key 或免费统一额度，也不在浏览器内运行本地模型**；但支持连接本机运行的服务（如 Ollama）。

设置交互（设置页分为 **AI 模型与服务**、**常规与入口**、**隐私与排除范围**、**索引、用量与备份** 4 个独立标签页）：

1. 可选能力正常关闭态使用灰色中性徽章（`neutral`）；首次开启 AI 推荐后完成服务配置并授权服务地址才显示绿色“已开启”。保存配置本身不请求模型。
2. 网页分析保存后显示蓝色“已配置 · 未测试”；手动连接测试成功/失败及配置 revision 持久化在凭据库中，配置或 Key 修改后清除过期回执。
3. 参考收藏需开关开启且存在有效完整资料；书签变动后尽量复用未变目录向量。
4. 高级推荐策略卡片支持配置 `portraitFreshness`（`soft` / `strict`）、`semanticSkipFolderLimit`（`0–350`，默认 `32`）与 `semanticTimeoutMs`（`100–5000` ms，默认 `800`）；`autoCloseAfterSave` 位于“常规与入口”。

公网服务地址须为不含账号、查询参数和 fragment 的 HTTPS URL；本机回环地址支持 `http://localhost` / `http://127.0.0.1`（如 Ollama 等本机服务可留空 API Key）。

## 4. 技术栈与模块分工

当前是 TypeScript + WXT 构建的 Chrome Manifest V3 扩展，UI 由原生 DOM/HTML/CSS 实现，没有引入 React，也没有配套业务服务端。

| 组件                            | 当前版本/实现 | 用途                                             |
| ------------------------------- | ------------- | ------------------------------------------------ |
| WXT                             | 0.21.4        | 扩展入口发现、开发与打包                         |
| TypeScript                      | 7.0.2         | 类型检查与模块开发                               |
| Dexie                           | 4.4.6         | IndexedDB 数据、索引任务、操作日志、用量与凭据库 |
| fuzzysort                       | 4.0.2         | 目录名称与路径的模糊检索                         |
| pinyin-pro                      | 3.29.4        | 中文目录拼音和首字母检索                         |
| FlexSearch                      | 0.8.212       | 历史书签标题检索；标题命中映射回父目录           |
| Mozilla Readability             | 0.6.0         | 有界 DOM 副本中的正文抽取                        |
| Valibot                         | 1.5.0         | 扩展消息与数据契约校验                           |
| Vitest / jsdom / fake-indexeddb | 见锁文件      | 单元、集成与模拟存储测试                         |

版本以 [package.json](../package.json) 和 `package-lock.json` 为准。Manifest 声明最低 Chrome 134；历史安装记录验证过 Chrome 153，不能据此声称已在 134 实机验收。构建使用过 Node.js 22，不把它表述为已经验证的唯一兼容版本。

```mermaid
flowchart TD
    U[用户打开收藏面板] --> P[页面悬浮入口 / 扩展独立弹窗]
    P --> B[后台 Service Worker：窗口管理、徽章同步、会话与消息校验]
    B --> C[Chrome bookmarks API]
    C --> M[本地镜像、操作日志、标题索引]
    B --> E[用户启用 AI 后：预热与有界网页证据]
    E --> R[推荐编排：Chat LLM 精排 / Jev 分组 + 多信号召回]
    M --> R
    V[有效目录画像与语义向量] --> R
    R --> A[用户配置的模型服务]
    A --> P
    P --> S[用户确认收藏]
    S --> B
```

| 路径                                                                                              | 维护职责                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [entrypoints/background.ts](../entrypoints/background.ts) & [src/background/](../src/background/) | 后台总装配与模块化拆解：`badge-sync.ts`（O(1) 懒构建映射与 `tabs.onUpdated` 去重）、`window-manager.ts`（单实例防重复弹窗与当前浏览器右上角多屏防越界定位）、`handlers/{settings,ai,panel,portraits-backup}.ts`（含 `cachedExtract` 5 秒预热与只读搜索 1.5 秒短缓存） |
| `entrypoints/content.ts`、`entrypoints/extractor.content.ts`                                      | 轻量网页入口（`src/page/launcher.ts`）与按需抽取器（`src/page/extract.ts`），构建校验严禁常驻脚本引入 `shared/text`、`valibot`、`dexie` 或 `i18n/en`                                                                                                                  |
| `entrypoints/fallback/`、`options/`、`portraits/`                                                 | 独立收藏弹窗、设置工作台、目录说明管理三端页面（原旧版 `entrypoints/panel/` 已移除）                                                                                                                                                                                  |
| [src/shared/text.ts](../src/shared/text.ts)                                                       | 统一共享的 `Intl.Segmenter("zh")` 实例、`cleanText`/`normalizeText`/`segmentWords`、扩展/主题停用词表，以及对 `src/bookmarks/url-clean.ts` 的重导出                                                                                                                   |
| [src/bookmarks/](../src/bookmarks/)                                                               | Chrome 网关（含 `getChildren` 局部读取）、镜像、收藏/编辑/撤销、写入串行化、学习范围                                                                                                                                                                                  |
| [src/application/](../src/application/)                                                           | 标签页/文档会话、入口注册、手选状态与回退绑定                                                                                                                                                                                                                         |
| [src/recommendation/](../src/recommendation/)                                                     | 推荐服务、Chat LLM 精排与 Jev 分组、证据打包、融合、参考库与偏好调整                                                                                                                                                                                                  |
| [src/search/](../src/search/)                                                                     | 目录检索、标题索引、页面查询与并发/批量本地召回                                                                                                                                                                                                                       |
| [src/indexing/](../src/indexing/)                                                                 | 索引状态机、预归一化向量缓存、批量标题搜索与向量复用                                                                                                                                                                                                                  |
| [src/portraits/](../src/portraits/)                                                               | 画像取样、结构哈希与软过期策略、公开网页读取与结果校验                                                                                                                                                                                                                |
| [src/providers/](../src/providers/)                                                               | 三类模型协议、多断点 Prompt Cache 传递、SSE 流式纠错与用量解析                                                                                                                                                                                                        |
| [src/credentials/vault.ts](../src/credentials/vault.ts)                                           | 本地凭据加密、共享账号池、模型配置版本与安全删绑                                                                                                                                                                                                                      |
| [src/storage/database.ts](../src/storage/database.ts)                                             | 业务 IndexedDB（v5）定义、缓存命中 Token 统计与 `pruneHistoryTables` 历史清理                                                                                                                                                                                         |
| `src/contracts/`、`src/settings/`                                                                 | Valibot 消息/领域契约、本地/语义设置及 v2 无密钥备份序列化                                                                                                                                                                                                            |
| [src/ui/](../src/ui/)                                                                             | 面板子组件 `panel/{page-card,folder-browser,footer-bar,keyboard}.ts`、设置子组件 `settings/{service-card,index-maintenance}.ts`、样式分层 `styles/{tokens,base,panel,options,portraits}.css`（及兼容聚合 `styles.css`）与 `theme.ts`                                  |
| `tests/`、`scripts/`                                                                              | 单元/集成/浏览器测试、产物/许可检查、准确率基线脚本与临时 Chrome 验证                                                                                                                                                                                                 |

## 5. 推荐究竟如何完成

主要入口是 [service.ts](../src/recommendation/service.ts)，算法编排在 [orchestrator.ts](../src/recommendation/orchestrator.ts)。这条链路结合本地实时快选（`Quick pick`）、并发词法与可控语义召回，以及 Chat LLM / Jev 精排。

### 5.1 网页抽取、预热与证据打包

1. **打开前预热与版本校验**：后台在打开独立弹窗前异步触发 `cachedExtract(page)`（5 秒 TTL 缓存）减少首屏等待；过程中记录书签树、画像、学习范围及模型配置 revision，页面导航或版本变化时丢弃过期结果。
2. **有界抽取（`src/page/extract.ts`）**：复制有界 DOM 时跳过 `ASIDE`/`DIALOG`/`MENU` 与表单/可编辑区域/脚本，透传裁剪后的 `class`/`id` 辅助正文识别，限制 `head meta` 读取上限 100 条，安全有界解析 `application/ld+json`（最多扫描 12 个节点、解析 4 个、单块上限 16 KB）提取结构化 `tags`。输出正文字符与 URL 仍受严格预算与去参清洗约束。
3. **通用证据打包（`src/recommendation/evidence-packing.ts`）**：移除领域硬编码规则，改用通用位置权重、标题/描述词覆盖度及页脚噪声过滤选择关键片段，并以中英混排安全的 `clip()` 截断。单次推荐内缓存 `packPage(evidence)` 结果避免重复计算。

### 5.2 双引擎决策：Chat LLM 精排与 Jev 路径

#### Chat LLM 精排（`src/recommendation/decision-llm.ts`）

- **Case A（单次直排）**：当可写目录数不超过上限（支持 Prompt Cache 的云端厂商或 `thorough` 策略 `<= 1,000`，`CACHED_SINGLE_SHOT_FOLDER_LIMIT`；本地/非缓存端点在 `fast` 策略 `<= 350`，`SINGLE_SHOT_FOLDER_LIMIT`）且序列化静态目录、用途与证据不超过 `48,000` 字符（且总 prompt 不超 `88,000`）时，直接单次请求全树精排；目录 `<= 32` 时附带全量参考示例，否则优先取前 15 个召回目录的示例与前 12 个重点详情。
- **Case B（大规模目录由粗到细）**：
  - 在 `fast` 策略且存在至少 6 个召回候选时，先对前 48 个召回候选做 shortlist 尝试（经加权 RRF、分支分散与 `expandShortlistNeighborhood` 紧凑邻域补全）；若最高分 `>= 0.72`（`FAST_CONFIDENCE_THRESHOLD`）直接返回。
  - 否则将全部目录按最多 `180` 个或 `44,000` 字符切分为粗筛组并发执行 `runCoarseScan`（每组保留最多 6 个），与前 24 个召回候选合并；若合并后超过 64 个则按每组 48 个分层缩减（每组保留 8 个）。
- **防详情饥饿的优先级填充**：终排构建 `CANDIDATE DETAILS` 时，按四级优先级收集最多 24 个候选（前 15 个展示更丰富示例）：(1) 粗筛与召回交集；(2) 按粗筛分组轮询各取前 2，避免大目录树下后段分组被挤出；(3) 其余 `recalled`；(4) 其余粗筛候选。随后按剩余 `charBudget`（`88,000` 减去静态目录、用途、空容器与当前页段落后留 64 字符余量）填入，杜绝长目录截断或细节饥饿。
- **分段评分锚点与 SSE 增量预览**：系统提示定义校准分段（`>= 0.85` 强直接契合、`0.65–0.84` 明确相关契合、`< 0.50` 弱/无关），由 `SCORE_THRESHOLD = 0.65` 过滤返回最多 4 个目录（无合适目录时支持输出 `suggestedFolder`）。流式输出仅在增量 delta 包含 `"}"` 时触发 `extractPartialDecision`，消除 O(chunks²) 重复解析并同步更新界面预览快照；`transport.ts` 同步负责 SSE 流内错误识别与读块级超时控制。

#### 多断点 Prompt Cache 与缓存统计

- **静态树前缀稳定性**：`formatStaticCatalog` 仅依据目录拓扑格式化无损 `fN | >+ title` 树，完全与书签数量、目录画像有效性解耦，并置入用户消息最前端。
- **双断点提示词布局**：消息依次拼接 `staticPrefix`、`FOLDER PURPOSES`、`EMPTY CONTAINERS`、`CANDIDATE DETAILS`、`PAGE DATA`，向 `Providers.text()` 传递 `cacheBreakpoints`（在 `staticPrefix` 末尾与 `FOLDER PURPOSES` 末尾设断点）、兼容字段 `cachePrefixLength` 以及 `promptCacheKey`（基于 `staticPrefix` 计算的双 FNV-1a 哈希键）。
- **协议映射与统计**：Anthropic 原生与 OpenRouter `anthropic/*` 自动注入 `cache_control: { type: "ephemeral" }` 断点；OpenAI/OpenRouter 携带 `prompt_cache_key`。`Providers.measure()` 从响应的 `cache_read_input_tokens`、`cached_tokens` 或 `prompt_cache_hit_tokens` 提取 `cachedInput`，写入 `RecommendationResult.usage` 与 `usageLogs.cachedInputTokens`（为 0 时省略），在设置页展示“缓存命中 Tokens”与“命中率 %”。

#### TypeSafe Jev 路径

保留分组并发初筛与独立适配检查：可写目录 `<= 48`（且不超预算）直入终筛；超限时按最多 255 项或 24,000 UTF-8 字节分组、最多并发 3 组缩减；最终对最多 8 个候选逐项做适配打分，保留 `>= 0.7` 的前 4 项。

### 5.3 词法召回、可控语义门控与弱召回边界

- **词法召回（`page-query.ts` & `lexical-recall.ts`）**：`pageRecallQuery` 按 `tags(3) → title(2) → description(1)` 配额抽取最多 6 个扩展词槽（总长 `<= 256`），跳过对长网页的整句 `fuzzysort`，并发执行目录名搜索与 `searchTitlesBatch` 批量标题索引检索；`romanize()` 单次调用同时输出全拼与首字母。
- **Fast 模式可配置语义门控**：仅在语义开关开启、模型配置完整且当前目录向量指纹与模型版本一致时参与；新增两个用户可调参数（默认针对延迟优化）：
  - `semanticSkipFolderLimit`（默认 `32`，`0–350`）：`fast` 模式下可用目录数不超过该阈值时跳过 Embedding 请求；
  - `semanticTimeoutMs`（默认 `800` ms，`100–5000`）：`fast` 模式下对 Embedding 查询限时等待，超时立即触发 `AbortController.abort()` 并无缝降级继续推荐。
- **弱召回边界与本地偏好**：
  - 系统统计历史书签域名分布时，显式排除 `MULTI_TOPIC_MEGA_SITES` 内的 23 个泛化大站（如 `github.com`、`zhihu.com`、`youtube.com`、`bilibili.com`、`medium.com`、`x.com`、`reddit.com`、`juejin.cn`、`csdn.net`、`stackoverflow.com`、`wikipedia.org`、`arxiv.org`、`huggingface.co` 等）。
  - 其余垂直站点的历史域名命中（`weakDomainIds`）与确认偏好命中目录只作为融合候选（`recalled`）向 `CANDIDATE DETAILS` 提供真实书签标题线索与本地快选预览，供模型结合网页内容客观判断，**绝不建立硬域名映射规则**。
  - `applyConfirmedPreferences` 仍只重排已经通过模型阈值校验的前 4 项结果（需至少 2 条无冲突独立网页支持）。

### 5.4 深入分析策略

点击“深入分析”（`deep = true`）时：若已配置独立 `text`（网页分析）模型，则先发起 `task: "analysis", maxTokens: 512` 总结再推荐；若使用 Chat LLM 推荐且未配置独立 `text` 模型，则跳过二次请求，直接将约 3,000 字清洗正文送入单步决策请求。

## 6. 索引与目录说明怎样更新

- **本地标题索引与性能路径**：`Indexer`（`src/indexing/scheduler.ts`）改用 `bulkGet` 核验 `revision()`、预归一化向量缓存并用 `for` 循环点积计算、缓存 `referenceRows()`，并提供 `searchTitlesBatch` 批量标题查询；`BookmarkGateway.getChildren(parentId)` 替换了 3 处全树 `getTree()` 调用。
- **目录画像（软过期与提示词升级）**：
  - **软过期策略（`portraitFreshness`，默认 `"soft"`）**：每次生成记录 `structuralHash`（覆盖 `PORTRAIT_VERSION`、目录路径、邻居路径、排除站点列表与 `modelRevision`）、`neighborHash`（当邻居附带样本标题时，对实际传入模型的 `neighbors` 内容计算指纹）和 `baselineBookmarkIds`。在 `"soft"` 模式下，`status === "ready"`、`modelRevision` 与 `structuralHash` 一致且当前及基线均非空时，可容许对称增删书签差异 `< 5` 条**且** `< 20%`。设置了排除网站或目录时，还要求基线书签全部留在当前允许范围内，且邻居样本指纹一致。沿用的说明标记为 `softStale`（管理页展示「略有变化 · 沿用中（可按需刷新）」）。若目录改名/移动、邻居结构变动、排除站点变更、模型更换、目录清空或选择 `"strict"` 策略且内容或 `neighborHash` 失配，则立即失效；备份导出/导入同样保留并校验 `neighborHash`。
  - **提示词与管理页优化**：系统指令迁入 `options.system` + `json: true`，禁止模型编造 `excludes`（保存时强制 `excludes = []`），过滤 `available: false` 的空页，并为 `neighbors` 在 `1,800` 字符总预算内从相邻目录经当前排除规则过滤后的书签中选取最多 3 条代表标题作为补充证据（生成、推荐校验与备份恢复统一采用这一无环证据源，避免目录说明之间互相依赖）。目录说明页使用单次 `Map` 分组 + `Promise.all` 消除 O(F×B) 阻塞，“全部”筛选展示所有目录（省略空的 `不收录：` 与 `相邻目录区别：` 行），批量生成按单卡增量更新 DOM，并在生成/手动保存后发送 `portrait-notify` RPC 通知后台刷新缓存。
- **索引复用与安全边界**：日常增删改书签无需手工更新本地标题索引；云画像与语义向量仍按需主动更新，更换 API Key 不作废已生成的目录说明和可用向量，中断任务不自动重放收费请求。

## 7. 数据存储、权限与分发

插件数据保存在**使用者自己的 Chrome 配置文件、对应扩展源的存储中**，不默认写入项目目录。扩展 ID 和 Chrome 配置文件影响隔离范围，不能把开发机路径当成所有用户统一的数据位置。

| 数据                                                 | 位置                                                                                                                   | 是否项目自建服务器保存                    |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 真实书签与目录                                       | Chrome 原生 `bookmarks`                                                                                                | 否；Chrome 自身同步行为由 Chrome 设置决定 |
| 目录/书签镜像、保存/撤销日志、学习记录               | IndexedDB：`markperch`（v5）                                                                                           | 否                                        |
| 索引任务、标题索引块、目录描述、向量、画像、用量日志 | 同一 `markperch` 数据库（`usageLogs` 新增可选 `cachedInputTokens`）                                                    | 否                                        |
| 模型配置、共享账号池、API Key 密文、加密 CryptoKey   | 独立 IndexedDB：`markperch-credentials`                                                                                | 否                                        |
| UI/推荐/高级策略设置、排除站点、忽略目录等           | `chrome.storage.local`（含 `autoCloseAfterSave`、`portraitFreshness`、`semanticSkipFolderLimit`、`semanticTimeoutMs`） | 否                                        |
| 请求认领、页面预热、回退会话等短期状态               | `chrome.storage.session` 及内存                                                                                        | 否                                        |
| 开发机个人复核资料                                   | 项目 `data/*.local`，由 Git 忽略                                                                                       | 不是用户运行数据库，不随安装包分发        |

- **历史日志自动清理**：`pruneHistoryTables(db, keepLimit = 500)` 通过持久化在 `db.meta` 中的 `historyPruneCounter` 在后台 `Mutations` 累计每 25 次终态写入（`HISTORY_PRUNE_INTERVAL = 25`）时低频触发一次，并在 service worker 启动及 `chrome.runtime.onStartup` 时结合 `hasExcessPrunableHistory` 按可清理终态记录数做兜底检查；每张历史表保留最近 500 条终态记录，保护未决恢复行与活跃 `undoOperations` 引用的 `operations`，并级联清理对应的 `preferenceEvents`。

### 权限为什么需要

Manifest 必需权限为 `bookmarks`（读写原生书签）、`storage`（设置/会话）、`activeTab` 与 `scripting`（主动操作时打开面板及按需读取）、`alarms`（索引任务恢复）。

`tabs` 是可选权限，主要用于内部页等回退场景；HTTP/HTTPS 站点访问采用可选主机权限（按需授予悬浮按钮、模型端点或公开网页读取权限，没有默认全站声明）。`window-manager.ts` 在定位多显示器弹窗时仅于运行时按需探测可选的 `chrome.system.display`，未在 `manifest.json` 声明额外权限。

### API Key 的保护程度

凭据与共享账号池使用 AES-GCM 256 加密、随机 IV，并与能力及端点绑定；配置有 `revision` 防止多窗口覆盖，`contentRevision` 单独标记模型身份。非导出的 CryptoKey 保存在同一本地凭据库中；清理索引不会连带清除 Key。

### 分发、备份与迁移原则

- **v2 无密钥备份与恢复**：已提供面向普通用户的 JSON 导出/导入功能（`src/settings/backup.ts`、`src/ui/backup-settings.ts`），通过后台 `backup-export-snapshot` 与 `backup-apply-portraits` RPC 收口处理；导出包含界面/保存后行为/高级推荐策略、排除站点、按路径匹配的忽略目录、非密钥模型路由与目录说明，并在导出前后执行 `assertBackupContainsNoSecrets` 零密钥校验。导入旧版 v2 备份时缺失的新字段自动安全回退默认值，已有本机生效凭据不被无密钥路由直接覆盖。
- **不直接迁移底层库**：给其他使用者交付新构建的扩展包即可，不要把 `data/*.local`、个人数据库、API Key 或模型缓存一并分发；跨扩展 ID 的加密凭据库与本地向量索引仍不直接拷贝迁移。

## 8. 工程设计重点

这些是有源码与测试支持的工程设计，和“真实推荐准确率高”是两种不同结论。

1. **保留用户控制权。** 模型不直接写书签；确认保存、手选优先、自动关闭倒计时支持悬停暂停/撤销/保持打开，降低迟到结果和误判的影响。
2. **围绕 Chrome 事实做一致性保护。** 写入有持久日志、串行协调、定期终端日志清理与前后状态核查；撤销检测外部冲突，未决操作不盲目重放。全部 IndexedDB 写操作（含画像通知与备份应用）统一经后台 Service Worker 收口。
3. **没有把模型故障变成收藏故障。** 手动搜索可独立使用；本地快选、流式预览、基础/完整推荐、无匹配和失败有明确分层状态。
4. **Prompt Cache 稳定性与低延迟兼顾。** 静态结构化目录树置首且与书签数/画像状态解耦，配合双断点 `cacheBreakpoints` 与 Fast 模式语义门控，在规模目录上兼顾首字节响应与重复请求成本。
5. **重视索引新鲜度和收费边界。** 分代发布、结构哈希软过期、向量指纹复用、在途认领与不自动重发，减少无效重建与重复计费。
6. **有明确的数据和权限边界。** 网页入口轻量且与文本/校验库隔离；服务地址按需授权；泛化大站不参与域名弱召回；传输禁用 Cookie、重定向并做 SSE 错误/读块超时保护。
7. **反馈有来源。** 区分手选、纠正、接受首选和保留原目录；避免把“用户没有改”当成正确训练标签。

## 9. 已知限制与当前完成程度

- 已具备免费手动收藏、双引擎可选 AI 推荐与 v2 无密钥配置/画像备份恢复的主要功能，但整体推荐准确率受具体云端模型和个人目录习惯影响。推荐供参考，保存前需核对目录。
- 页面主用途、同名路径、父子目录和个人分类习惯可能造成误判；登录页、反爬、客户端渲染或内容不足时，网页证据可能不完整。
- 粗筛之后仍有分组淘汰、最终排序和适配阈值，正确目录可能在中途丢失。**Chat LLM `0.65` 与 Jev `0.7` 阈值及偏好调整规则尚未独立实测校准。**
- 大规模目录一次推荐仍可能包含多次模型请求；目录规模和证据长度影响费用与耗时，没有固定一次请求或固定延迟保证。
- 模型请求默认约 20 秒超时，推荐任务有约 120 秒期限（Fast 模式 Embedding 额外受 `semanticTimeoutMs` 门控）。失败不自动重试；取消或超时不保证服务端未处理或未计费。用量统计依赖回执，不是完整账单系统。
- 目录说明（超出软过期阈值或结构变更时）和语义向量仍需主动更新；已有部分向量或 `ready` 标签不足以替代完整性和版本检查。
- 未决写入仍缺完整人工消歧界面；显示“结果待核对”时先查 Chrome 书签，避免重复保存。存储故障时不能绕过持久日志保护。
- 尚未完成应用商店分发、跨浏览器支持与跨扩展 ID 的加密凭据/向量迁移。安装包存在不表示浏览器已经重新加载它。

优先按真实使用中的网页链接、期望目录、实际结果和版本定位问题。免费复核先行；需要收费测试时另行给出范围、预算和停止条件，获批后再执行。

## 10. 安装、开发与验证

### 本地构建

```sh
cd markperch-chrome-extension
npm ci
npm run typecheck
npm test
npm run build
npm run check:artifact
```

`npm ci` 按锁文件安装依赖并运行 WXT prepare，可能访问网络；`npm test` 使用本地合成/模拟数据，不是收费真实模型验收。

**`npm run build` 会更新 `.output/chrome-mv3`。若 Chrome 正加载该目录，应先规划产物备份或在隔离副本构建，确认后再替换并重新加载，避免把“编译成功”误当成“用户已升级”。**

1. Chrome 打开 `chrome://extensions`，开启开发者模式。
2. 加载已解压扩展：项目 `.output/chrome-mv3`。
3. 固定工具栏图标；先检查不配模型时的手动收藏流程。
4. 需要 AI 时先打开推荐开关，填写 Key 后点击“保存并开启”，授权相应服务地址；手动收藏无需模型。
5. 更新后在扩展管理页重新加载，刷新原网页，再验证实际功能。

### 常用命令

| 命令                                                   | 用途与注意事项                                                                                                                               |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                          | WXT Chrome 开发模式                                                                                                                          |
| `npm run typecheck`                                    | TypeScript 静态检查                                                                                                                          |
| `npm test`                                             | 产品单元/集成回归                                                                                                                            |
| `npm run build`                                        | 构建当前源码；更新默认产物目录                                                                                                               |
| `npm run package:zip`                                  | 构建、检查并生成离线发行 ZIP；需 Python 3，只收录运行文件和安装说明，排除调试映射与个人资料                                                  |
| `npm run test:package`                                 | 离线验证打包边界及防泄露规则                                                                                                                 |
| `npm run check:licenses`                               | 核对实际打入浏览器代码的组件版本、许可证与版权文件                                                                                           |
| `npm run check:artifact`                               | 检查 Manifest、权限、网页入口依赖、MV3 worker 和包体等；不证明推荐质量                                                                       |
| `node scripts/check-artifact.mjs /绝对路径/chrome-mv3` | 检查指定隔离构建产物                                                                                                                         |
| `node scripts/eval-accuracy.mjs --dry-run`             | 离线免费校验推荐基线（本地召回率、无损树往返、`cachePrefixStable` 等）；不带 `--dry-run` 的 `npm run eval:accuracy` 会调用真实模型并产生费用 |
| `npm run format:check`                                 | 按项目脚本检查代码格式，具体范围见 `package.json`                                                                                            |

不要把连接测试、画像构建、语义构建、真实重新推荐或全量 `eval:accuracy` 放入“免费自动回归”而不披露：这些都可能产生费用。测试环境中的假响应只能证明协议与流程。

## 11. 源码、安装包和个人资料

源码、依赖锁文件、有效测试和维护与使用说明纳入本地 `main` 的提交。使用 `git log -1 --oneline` 查看当前提交，使用 `git status` 确认工作区。

以下内容保持 Git 忽略，不是克隆仓库时自动带有的资料：

- `node_modules/`、`.wxt/`、`.output/`：依赖和生成产物；可按构建步骤重建。
- `releases/`：本机打包快照；执行 `npm run package:zip` 生成最新发行 ZIP。
- `data/*.local`、`.env*`：个人复核输入和本机配置；不随插件或源码提交分发。

个人数据、历史安装包和临时扫描资料不属于开源交付。安装包和干净源码包都是生成时的快照，源码修改不会自动更新它们，对外交付前须重新构建和检查。

当前 Git 状态和提交历史以本机实际仓库为准；维护说明不假设旧提交或私有备份仍然存在，不自动推送或改写历史。不要把密钥、个人身份或浏览器数据库放入 Git。

维护文档只说明当前代码和现有功能，不依赖历史实验回执或临时会话目录才能理解项目。后续变更同步更新对应文档；不要把开发快照或开发者浏览器数据库导入正式安装包。

问题与贡献见 [CONTRIBUTING.md](../CONTRIBUTING.md)，安全报告见 [SECURITY.md](../SECURITY.md)，版本说明见 [CHANGELOG.md](../CHANGELOG.md)。
