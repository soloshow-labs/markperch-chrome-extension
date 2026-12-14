// Chinese source messages are the default; English is the explicit alternate UI.
export const en: Record<string, string> = {
  // P2 UI/UX, theme, workbench, usage, backup & portraits
  外观主题: "Appearance theme",
  跟随系统: "System",
  浅色: "Light",
  深色: "Dark",
  "主题：深色（点击切换）": "Theme: Dark (click to switch)",
  "主题：浅色（点击切换）": "Theme: Light (click to switch)",
  "主题：跟随系统（点击切换）": "Theme: System (click to switch)",
  打开归签设置: "Open MarkPerch settings",
  精简标题: "Clean title",
  清空搜索: "Clear search",
  目录路径: "Folder path",
  根目录: "Root",
  返回上一级: "Up one level",
  返回顶层: "Top level",
  首选: "Best",
  备选: "Alt",
  本地线索: "Local match",
  "匹配度 {0}%": "Fit {0}%",
  "快捷键 Alt+{0}": "Shortcut Alt+{0}",
  "建议新建：{0}": "Suggested folder: {0}",
  "本次推荐未使用“参考收藏”。":
    "This recommendation ran without Use existing bookmarks.",
  "本次未使用向量召回；推荐模型仍可能参考部分历史书签标题。":
    "Vector recall was not used; the recommendation model may still see sample bookmark titles.",
  "本次已结合向量召回与部分历史书签标题，补充可能合适的目录。":
    "Vector recall and sample bookmark titles helped expand candidate folders.",
  "未开启，推荐时不会使用向量召回（推荐模型仍可能参考部分历史书签标题）。已保存的配置和目录资料会保留。":
    "Off. Vector recall will not be used in recommendations (the recommendation model may still see sample bookmark titles). Saved settings and folder data are kept.",
  "手动收藏免费可用；开启后可自动推荐目录。":
    "Manual bookmarking is free; turn on AI for automatic folder suggestions.",
  设置分组: "Settings sections",
  "AI 模型与服务": "AI & Models",
  常规与入口: "General & Entry",
  隐私与排除范围: "Privacy & Exclusions",
  "索引、用量与备份": "Index, Usage & Backup",
  "开启“AI 推荐”后，可在此配置不使用 AI 的网站和排除目录。":
    "Turn on AI recommendations to configure excluded sites and ignored folders here.",
  服务商账号池: "Shared provider accounts",
  "在这里统一维护常用厂商的加密 API Key，供“AI 推荐”、“网页分析”和“参考收藏”复用，无需重复填写。":
    "Manage encrypted API keys once here and reuse them across AI recommendation, page analysis, and embeddings.",
  "尚未保存共享账号。也可在各模型卡片中勾选“保存为共享账号”。":
    "No shared accounts yet. You can also check Save as shared account on any model card.",
  "＋ 添加共享服务商账号": "+ Add shared provider account",
  账号名称: "Account name",
  "例如：OpenAI 主账号": "e.g. OpenAI primary",
  自定义服务商: "Custom provider",
  账号: "account",
  自定义账号: "Custom account",
  免密钥: "No key",
  保存共享账号: "Save shared account",
  删除: "Delete",
  "已删除共享账号。": "Shared account deleted.",
  "删除失败，请重试。": "Could not delete account. Try again.",
  "请检查 Base URL（公网仅支持 HTTPS，本地支持 http://localhost）。":
    "Check the Base URL (HTTPS for public endpoints, http://localhost for local services).",
  "请先填写此账号的 API Key。": "Enter an API key for this account first.",
  "共享账号已加密保存。": "Shared account encrypted and saved.",
  本地用量统计: "Local usage statistics",
  "仅在本地按日累计请求次数与服务端返回的 Token 数量，不上传任何页面或书签内容。":
    "Counts daily requests and provider-reported tokens locally only. No page or bookmark content is uploaded.",
  "近 7 天": "Last 7 days",
  "近 30 天": "Last 30 days",
  请求次数: "Requests",
  "输入 Tokens": "Input tokens",
  "输出 Tokens": "Output tokens",
  "合计 Tokens": "Total tokens",
  "所选时间范围内暂无模型调用记录。":
    "No model usage recorded in the selected range.",
  "{0} 次 · {1} tokens": "{0} reqs · {1} tokens",
  "用量统计暂不可用。": "Usage statistics are unavailable right now.",
  配置备份与恢复: "Backup & restore",
  "导出或导入目录说明、排除范围、外观偏好及模型路由信息。为保障安全，导出文件绝不包含任何 API Key。":
    "Export or import folder descriptions, exclusions, appearance settings, and model routing. Exported files never include API keys.",
  "导出备份（不含密钥）": "Export backup (no keys)",
  "导入备份 JSON": "Import backup JSON",
  选择备份文件: "Choose backup file",
  "已导出无密钥备份（含 {0} 条目录说明）。":
    "Exported key-free backup ({0} folder descriptions).",
  "导出失败，请重试。": "Export failed. Try again.",
  "已导入备份（同步 {0} 条目录说明，不含 API Key）。刷新页面后所有选项将更新。":
    "Backup imported ({0} folder descriptions, no API keys). Reload the page to refresh all fields.",
  "导入失败，请检查文件格式。": "Import failed. Check the backup JSON file.",
  备份文件过大: "Backup file is too large.",
  "备份文件不是有效的 JSON": "Backup file is not valid JSON.",
  备份文件格式无效: "Invalid backup file format.",
  "备份中的 AI 排除网站格式无效。": "Invalid AI exclusion list in the backup.",
  "合并后 AI 排除网站超过 500 个。":
    "The merged AI exclusion list exceeds 500 sites.",
  "合并后 AI 排除目录超过 5000 个。":
    "The merged AI exclusion list exceeds 5000 folders.",
  "设置已改变，请刷新设置页后重试。":
    "Settings changed. Reload this page and try again.",
  不支持的备份文件版本: "Unsupported backup file version.",
  "搜索目录路径或用途说明…": "Search folder paths or descriptions…",
  搜索目录说明: "Search folder descriptions",
  全部: "All",
  需确认: "Review needed",
  待生成: "Pending",
  "{0} 条标题": "{0} titles",
  "尚未生成目录说明，可点击下方按钮单独生成或手动填写用途说明。":
    "No description generated yet. Generate one for this folder or enter a manual purpose below.",
  编辑用途说明: "Edit description",
  "重新生成（可能收费）": "Regenerate (may cost)",
  "单独生成（可能收费）": "Generate this folder (may cost)",
  目录用途: "Folder purpose",
  收录范围: "Included topics",
  相邻目录区别: "Distinctions from neighbors",
  多个主题用分号分隔: "Separate topics with semicolons",
  "与相邻目录的区别，分号分隔（可选）":
    "Differences from sibling folders, separated by semicolons (optional)",
  保存说明: "Save description",
  "用途说明不能为空。": "Folder purpose cannot be empty.",
  "加载更多（已显示 {0}/{1}）": "Load more ({0}/{1} shown)",
  "当前筛选条件下没有匹配的目录。": "No folders match the current filter.",
  "未找到该目录，可能已移动或删除。":
    "Folder not found; it may have been moved or removed.",
  "已重新生成“{0}”的目录说明。": 'Regenerated description for "{0}".',
  "正在读取网页内容…你也可以直接搜索。":
    "Reading page content… you can also search manually.",
  "正在初筛书签目录…你也可以直接搜索。":
    "Screening bookmark folders… you can also search manually.",
  "正在比较候选目录…你也可以直接搜索。":
    "Comparing candidate folders… you can also search manually.",
  "正在校验目录适配度…": "Checking folder fit…",
  "＋ 建议新建：{0}": "+ Create suggested folder: {0}",
  "位于 {0}": "Under {0}",
  接口协议: "API protocol",
  "OpenAI 兼容（/chat/completions）": "OpenAI compatible (/chat/completions)",
  "Anthropic 原生（/messages）": "Anthropic native (/messages)",
  "TypeSafe Jev（/systemone）": "TypeSafe Jev (/systemone)",
  "复用共享账号（可选）": "Reuse shared account (optional)",
  "本项独立填写 API Key": "Use dedicated API key for this service",
  拉取模型: "Fetch models",
  "向量维度（可选，留空默认）": "Embedding dimensions (optional)",
  "例如 512 或 1024": "e.g. 512 or 1024",
  " 保存为共享账号，供其他功能复用":
    " Save as shared account for reuse in other capabilities",
  "Ollama（本地）": "Ollama (Local)",
  "本地服务可留空（如 Ollama）": "Optional for local services (e.g. Ollama)",
  "已选择共享账号，无需重复填写 API Key。":
    "Shared account selected; no need to re-enter API key.",
  "已切换至本地服务，API Key 可留空。":
    "Switched to local service; API key can be left blank.",
  "已识别本机服务地址，API Key 可留空。":
    "Loopback address detected; API key can be left blank.",
  "正在拉取可用模型列表…": "Fetching available models…",
  "已拉取 {0} 个可用模型，可在下拉框中选择。":
    "Fetched {0} models; select one from the list.",
  "未返回模型列表，可选择“自定义模型”手动填写。":
    "No models returned; select Custom model to enter one manually.",
  "拉取模型列表失败，可手动填写自定义模型名称。":
    "Failed to fetch model list; enter a custom model ID instead.",
  "向量维度需为 64–8192 之间的整数，或留空。":
    "Dimensions must be an integer between 64 and 8192, or blank.",
  推荐速度策略: "Recommendation speed strategy",
  "极速优先（推荐 · 单次精排，低延迟）": "Fast (Recommended · single-pass)",
  "全量扫描（大目录多轮深度比较）": "Thorough (multi-round scan)",
  "用于收藏目录推荐，支持主流大模型（OpenAI / Claude / Gemini / DeepSeek / 通义千问 / 本地 Ollama 等）、TypeSafe Jev 及自定义服务。":
    "Recommends bookmark folders using mainstream LLMs (OpenAI, Claude, Gemini, DeepSeek, Qwen, local Ollama, etc.), TypeSafe Jev, or custom endpoints.",
  "比较当前网页和已有目录的相似度，补充候选目录，辅助 AI 选择。先更新参考资料，之后随推荐使用，可能收费。":
    "Compares the current page with existing folders to add candidates for AI selection. Update reference data first; it is then used during recommendations and may cost.",
  "可直接切换主流模型或点击“拉取模型”获取最新列表，也支持自定义模型 ID 与本地 Ollama。":
    "Switch between mainstream models, click Fetch models for live IDs, or enter a custom model ID (including local Ollama).",
  "请检查 Base URL 和模型名；公网仅支持 HTTPS 地址，本机仅支持 localhost / 127.0.0.1。":
    "Check the Base URL and model name. Public endpoints require HTTPS; loopback HTTP is allowed for localhost / 127.0.0.1.",
  "用于“深入分析”当前网页，以及根据已有收藏生成目录说明。仅点击对应按钮时调用，可能收费。":
    "Used to analyze the current page further or generate folder descriptions from existing bookmarks. Runs only when you click the corresponding button and may cost.",
  "比较当前网页和已有目录的相似度，补充候选目录，交给 Jev 选择。先更新参考资料，之后随推荐使用，可能收费。":
    "Compares the current page with existing folders to add candidates for Jev to choose from. Update reference data first; it is then used during recommendations and may cost.",
  "根据目录里的收藏标题和部分网页内容生成用途说明，使用上方模型，可能收费。不移动书签；可以跳过，不影响普通推荐或“参考收藏”。":
    "Generates folder descriptions from bookmark titles and some page content using the model above; this may cost. Bookmarks are not moved. You can skip this and still use regular recommendations and existing bookmark references.",

  "已有 {0} 个目录可供参考。部分资料有变化，可点“更新参考资料”补充；不会自动更新或收费。":
    "Reference data is available for {0} folders. Some data has changed; click Update reference data to refresh it. Updating never starts or incurs charges automatically.",
  "可用 · 待更新": "Available · Update available",
  "已配置 · 未测试": "Configured · Not tested",
  连接失败: "Connection failed",
  测试中: "Testing",
  "已保存，未发送模型请求。可直接使用；只有排查连接问题时才需要测试。":
    "Saved without sending a model request. You can use the service directly; testing is only needed to troubleshoot a connection.",
  "先在“网页分析”中保存模型和 API Key，再点本页的“生成目录说明”。如需授权，浏览器会提示；授权本身免费，生成可能收费，不用先测试连接。":
    "Save a model and API key under Page analysis, then click Generate folder descriptions on this page. The browser will ask for access if needed. Granting access is free; generation may cost. No connection test is required.",
  "上次只更新了一部分资料。请点“更新参考资料”继续，完成前不会用于推荐。":
    "Only some reference data was updated. Click Update reference data to continue. It is not used until the update finishes.",
  "参考已有目录和收藏标题，补充可能合适的收藏位置。先更新一次参考资料，之后推荐时会自动使用，可能收费。":
    "Uses existing folders and bookmark titles to find more possible destinations. Update reference data first; it will then be used with recommendations and may cost.",
  "参考资料需要更新。请点“更新参考资料”，不用重新填写 Key，也不用生成目录说明。":
    "Reference data needs updating. Click Update reference data. You do not need to re-enter your key or generate folder descriptions.",
  待更新: "Update needed",
  打开生成页面: "Open description generator",
  "把目录路径、收藏标题和已有说明转换成供推荐比较的资料，保存在本机。使用本项 Embedding 模型，可能收费；不用先生成目录说明，不会移动或修改书签。更换模型可能需要全部重算。":
    "Converts folder paths, bookmark titles and any existing descriptions into local reference data for recommendations. Uses this embedding model and may cost. Generating folder descriptions first is not required. Bookmarks are not moved or changed. Changing models may require rebuilding all reference data.",
  "更新参考资料（可能收费）": "Update reference data (may cost)",
  "更新未完成，暂时不会用于推荐。请点“更新参考资料”重试，可能再次收费。":
    "The update did not finish, so the data is not used yet. Click Update reference data to retry; this may cost again.",
  "服务已设置。请点“更新参考资料”，完成后即可使用，不用先生成目录说明。":
    "Service configured. Click Update reference data to start using it. Generating folder descriptions first is not required.",
  "模型已设置。打开生成页面后，再点击生成才会调用模型。":
    "Model configured. Opening the generator makes no model call; generation starts only when you click Generate there.",
  "正在更新参考资料…": "Updating reference data...",
  "正在更新参考资料（{0}/{1} 个目录），完成前不会用于推荐。":
    "Updating reference data ({0}/{1} folders). It is not used until the update finishes.",
  "生成目录说明（可选）": "Generate folder descriptions (optional)",
  "给每个目录写一段用途说明，帮助 AI 理解它。使用“网页分析”的模型，生成时另行收费。可以跳过，不影响“参考收藏”的使用。":
    "Writes a purpose description for each folder to help AI understand it. Uses the Page analysis model and may cost separately. You can skip this and still use existing bookmarks in recommendations.",
  "选择比较内容相似度的模型（Embedding）。更换后需更新参考资料；保存配置不收费。":
    "Choose an embedding model to compare content meaning. After changing it, update reference data. Saving settings is free.",
  "需要先配置“网页分析”的模型和 API Key，再来生成说明。":
    "Set up a model and API key under Page analysis before generating descriptions.",
  "打开这些网站时，不会调用 AI，仍可手动收藏。每行填一个网站，点击“保存排除网站”生效。修改后，“参考收藏”需要更新参考资料；已发送的数据无法撤回。":
    "AI is not called on these sites. You can still bookmark them manually. Enter one site per line and click Save excluded sites. After changes, update reference data for Use existing bookmarks. Previously sent data cannot be recalled.",
  "保存不收费。修改后，“参考收藏”需要更新参考资料；已发送的数据无法撤回。":
    "Saving is free. After changes, update reference data for Use existing bookmarks. Previously sent data cannot be recalled.",
  "本次完成 {0} 个目录，说明已保存在本机。如已开启“参考收藏”，请回设置页点击“更新参考资料”更新。":
    "Finished {0} folders. Descriptions are saved locally. If Use existing bookmarks is on, click Update reference data in settings.",
  "生成的说明会用于后续推荐。如已开启“参考收藏”，请回设置页点击“更新参考资料”更新，可能收费。":
    "Descriptions help future recommendations. If Use existing bookmarks is on, click Update reference data in settings; this may cost.",
  "使用前：在设置页的“网页分析”中保存模型和 API Key，再点“测试连接”授权服务地址。测试和生成都可能收费。":
    "Before use, save your model and API key under Page analysis in settings, then click Test connection to allow service access. Testing and generation may cost.",
  "只保存生成的说明，不保存原始正文，不移动或修改书签。费用由你设置的“网页分析”服务收取。":
    "Only generated descriptions are saved, not source page text. Bookmarks are not moved or changed. Your configured Page analysis provider charges for usage.",
  "生成的说明会用于后续推荐。如已开启“参考收藏”，请回设置页点击“整理目录”更新，可能收费。":
    "Descriptions help future recommendations. If Use existing bookmarks is on, click Prepare folders in settings to update the data; this may cost.",
  "本次完成 {0} 个目录，说明已保存在本机。如已开启“参考收藏”，请回设置页点击“整理目录”更新。":
    "Finished {0} folders. Descriptions are saved locally. If Use existing bookmarks is on, click Prepare folders in settings to update the data.",
  "先在“AI 设置”中配置“AI 推荐”和“网页分析”。点击后会更仔细地分析网页，再推荐一次，可能额外收费。":
    "Set up AI recommendations and Page analysis under AI settings first. This takes a closer look at the page and recommends again; it may cost extra.",
  "本次由 Jev 推荐，未使用“参考收藏”。":
    "Jev made this recommendation without Use existing bookmarks.",
  "本次已参考已有收藏，补充可能合适的目录。":
    "Existing bookmarks helped add more possible folders to this recommendation.",
  "请先在设置页的“网页分析”中选择模型、填写 API Key 并保存，再返回这里生成目录说明。":
    "Choose a model, enter an API key and save under Page analysis in settings, then return here to generate folder descriptions.",
  "保存失败，请重试。": "Could not save. Please try again.",
  网页分析: "Page analysis",
  参考收藏: "Use existing bookmarks",
  搜索维护: "Search maintenance",
  本地搜索: "Local search",
  排除网站: "Excluded sites",
  排除目录: "Excluded folders",
  收藏记录: "Bookmark choices",
  发送内容与费用: "Data and costs",
  "已排除 {0} 个网站": "{0} sites excluded",
  "已选 {0} 个目录": "{0} folders selected",
  有未保存的修改: "Unsaved changes",
  "开启后，打开收藏面板时会自动推荐目录，可能收费。手动收藏免费，保存前由你确认。":
    "When on, opening the bookmark panel starts recommendations automatically and may cost. Manual bookmarking is free, and you confirm before saving.",
  "会发送当前页标题、去掉参数的网址、简介和部分正文，以及相关目录路径、收藏标题和目录用途说明。不读取输入框，不保存完整正文。推荐、深入分析和测试连接可能收费；点“确认收藏”保存书签时，不会再调用 AI。配置中收起或展开的箭头，只控制显示，不会关闭功能。":
    "Sends the page title, URL without query parameters, description and some page text, plus relevant folder paths, bookmark titles and folder descriptions. Input fields are excluded and full page text is not stored. Recommendations, deeper analysis and connection tests may cost. Saving a bookmark makes no extra AI call. Collapsing settings only hides their fields; it does not turn a feature off.",
  "打开这些网站时，不会调用 AI，仍可手动收藏。每行填一个网站，点击“保存排除网站”生效。修改后，“参考收藏”需要重新整理目录；已发送的数据无法撤回。":
    "AI is not called on these sites. You can still bookmark them manually. Enter one site per line and click Save excluded sites. After changes, prepare folder data again for Use existing bookmarks. Previously sent data cannot be recalled.",
  "记住你手动选过的目录，帮助以后推荐，不额外收费。清除记录不会删除书签。":
    "Remembers folders you choose manually to help future suggestions at no extra cost. Clearing these records does not delete bookmarks.",
  "勾选你不希望 AI 使用的目录，子目录也会一起排除。它们不会出现在 AI 推荐中，仍可手动选择。点击“保存排除目录”生效。":
    "Select folders you want to keep out of AI suggestions. Their subfolders are also excluded. You can still choose them manually. Click Save exclusions to apply.",
  "保存不收费。修改后，“参考收藏”需要重新整理目录；已发送的数据无法撤回。":
    "Saving is free. After changes, prepare folder data again for Use existing bookmarks. Previously sent data cannot be recalled.",
  "更仔细地分析网页，帮助重新选择收藏目录。点击“深入分析”时使用，可能额外收费。":
    "Looks at the page more closely to help choose a folder again. Used when you click Analyze further; this may cost extra.",
  "参考已有目录和收藏标题，补充可能合适的收藏位置。首次需要整理目录，之后推荐时会自动参考，可能收费。":
    "Uses existing folders and bookmark titles to find more possible destinations. Prepare folder data once first; it will then be used with recommendations and may cost.",
  " 推荐时参考已有收藏": " Use existing bookmarks in recommendations",
  "未开启，推荐时不会参考已有收藏。已保存的配置和目录资料会保留。":
    "Off. Existing bookmarks will not be used in recommendations. Saved settings and folder data are kept.",
  "已设置。仅在收藏面板点“深入分析”，或在目录说明页点击生成时使用；普通推荐不会调用此模型。":
    "Configured. Used only when you click Analyze further in the bookmark panel or generate folder descriptions. Regular recommendations do not call this model.",
  "服务已设置，还差一步：点击“整理目录”，完成后才会用于推荐。":
    "Service configured. One step left: click Prepare folders. This feature joins recommendations after preparation finishes.",
  "上次只整理了一部分目录。请点“整理目录”继续，完成前不会用于推荐。":
    "Only some folders were prepared. Click Prepare folders to continue. This feature is not used until preparation finishes.",
  "正在整理目录（{0}/{1} 个），完成前不会用于推荐。":
    "Preparing folders ({0}/{1}). This feature is not used until preparation finishes.",
  "整理未完成，暂时不会用于推荐。请点“整理目录”重试，可能再次收费。":
    "Preparation did not finish. This feature is not used yet. Click Prepare folders to retry; this may cost again.",
  "目录或模型有变化。请点“整理目录”更新后再使用。":
    "Folders or model settings changed. Click Prepare folders to update the data before use.",
  "已准备好，推荐时会自动参考已有收藏，可能收费。":
    "Ready. Existing bookmarks will be used automatically with recommendations; this may cost.",
  可使用: "Available",
  还差一步: "One step left",
  整理中: "Preparing",
  已就绪: "Ready",
  设置网页分析: "Set up page analysis",
  设置参考收藏: "Set up existing bookmarks",
  整理目录用途: "Describe folder purposes",
  "提前为目录生成用途说明，供以后推荐时参考。进入后再点击生成才会调用模型，可能收费。":
    "Generate folder descriptions ahead of time to help future recommendations. Opening this page is free; generating descriptions calls the model and may cost.",
  "选择比较内容相似度的模型（Embedding）。更换后需重新整理目录；保存配置不收费。":
    "Choose an embedding model to compare content meaning. After changing it, prepare folder data again. Saving settings is free.",
  "整理目录（可能收费）": "Prepare folders (may cost)",
  "整理时会把目录路径、用途说明和部分收藏标题发给这个模型，可能按多个目录收费，不发送收藏的网址或正文。完成后保存在本机供以后推荐使用；更换模型可能需要全部重算。":
    "Preparation sends folder paths, descriptions and some bookmark titles to this model. Processing multiple folders may cost. Bookmark URLs and page text are not sent. Results are stored locally for future recommendations; changing models may require preparing all folders again.",
  "请先打开“推荐时参考已有收藏”。":
    "Turn on Use existing bookmarks in recommendations first.",
  自定义模型名称: "Custom model name",
  请选择模型: "Choose a model",
  自定义模型: "Custom model",
  "选择模型或填写自定义名称，保存后生效；实际可用模型以服务商账户为准。":
    "Choose a model or enter a custom name, then save. Availability depends on your provider account.",
  "请选择 Embedding 模型；更换后需手动更新相似内容检索。保存不会调用模型。":
    "Choose an embedding model. After changing it, update similarity data manually. Saving does not call the model.",
  读取中: "Loading",
  已开启: "On",
  需授权: "Permission needed",
  未开启: "Off",
  "已允许显示网页按钮，切回网页或刷新后生效。":
    "The floating button is allowed. Return to the page or reload it.",
  "打开时会申请网站访问权限；工具栏收藏和快捷键可直接使用。":
    "Turning this on requests site access. The toolbar button and shortcut work without it.",
  "已授权，可收藏受限页面。": "Allowed. Restricted pages can be bookmarked.",
  "未授权，在受限页面点击工具栏可按需申请。":
    "Not allowed. Use the toolbar on a restricted page to request access.",
  读取失败: "Could not load",
  "读取设置失败，请重新打开设置页重试。":
    "Could not load settings. Reopen this page and try again.",
  保存中: "Saving",
  "未开启：需要允许网站访问权限。可再次打开开关重试。":
    "Not enabled: allow site access, then try the switch again.",
  "设置已保存，切回网页或刷新后生效。":
    "Saved. Return to the page or reload it.",
  "操作未完成，已恢复原开关状态，请重试。":
    "Could not save. The previous switch state has been restored. Try again.",
  "权限撤回未完成，请重试。": "Could not revoke permission. Try again.",
  资料不足: "Not enough information",
  就绪: "Ready",
  "待更新 / 未完成": "Update needed / incomplete",
  "处理中或已暂停。": "In progress or paused.",
  "另一个目录说明页面正在处理，请在那里查看进度。":
    "Another folder description page is running. Check its progress there.",
  "已停止，完成的目录说明已保留。继续可能重发上次未完成的模型请求。":
    "Stopped. Completed descriptions are kept. Continuing may resend an unfinished model request.",
  "请输入 1–1000 的目录数量。": "Enter a folder count from 1 to 1000.",
  "暂时无法开始，请重新打开本页。": "Could not start. Reopen this page.",
  "请先在“设置 → 更多设置 → 页面理解”保存模型名称和 API Key，再测试连接并返回本页。":
    "Save a model name and API key under Settings → Page understanding, then return here.",
  不参与推荐的目录: "Folders excluded from AI",
  "勾选后，目录及子目录不用于 AI 推荐，仍可手动收藏。点击“保存排除目录”后生效。":
    "Selected folders and their subfolders stay out of AI recommendations. Manual bookmarking still works. Click Save exclusions to apply.",
  搜索目录名称或完整路径: "Search folder names or full paths",
  搜索排除目录: "Search excluded folders",
  可排除的书签目录: "Folders available to exclude",
  保存排除目录: "Save exclusions",
  重新加载目录: "Reload folders",
  "保存免费。旧的相似内容检索资料会停用，需要时再手动更新。已发送的数据无法撤回。":
    "Saving is free. Existing similarity data will be disabled; update it manually when needed. Sent data cannot be recalled.",
  已删除的目录: "Deleted folder",
  "，先显示 100 个，请搜索缩小范围":
    "; showing the first 100. Narrow your search",
  "（随上级排除）": " (excluded with parent)",
  "目录读取失败，请点击重新加载。":
    "Could not load folders. Click Reload folders.",
  "排除目录已保存，目录搜索会自动更新。":
    "Exclusions saved. Folder search updates automatically.",
  "保存失败，请重新加载后再试。": "Could not save. Reload and try again.",
  归签: "Bookmarks",
  关闭收藏面板: "Close bookmark panel",
  选择收藏目录: "Choose a bookmark folder",
  网页标题: "Page title",
  "搜索目录、路径或拼音…": "Search folders, paths or pinyin…",
  搜索目录: "Search folders",
  最近使用: "Recently used",
  保存到: "Save to",
  尚未选择目录: "No folder selected",
  浏览目录树: "Browse folders",
  刷新: "Refresh",
  新目录名称: "New folder name",
  "＋ 在所选目录中新建": "＋ New folder under selection",
  创建并选中: "Create and select",
  确认收藏: "Save bookmark",
  操作未完成: "Could not complete the action",
  "输入关键词，或浏览现有目录树": "Search by keyword or browse your folders",
  搜索结果: "Search results",
  "没有匹配目录，试试路径或拼音": "No matching folders. Try a path or pinyin.",
  目录列表: "Folders",
  "← 返回顶层": "← Back to root",
  浏览子目录: "Browse subfolders",
  此目录下没有其他可选目录: "No other selectable folders here",
  显示更多: "Show more",
  确认修改: "Save changes",
  "已收藏：确认后修改这条书签":
    "Already bookmarked: confirm to update this bookmark",
  书签: "Bookmark",
  撤销最近保存: "Undo last save",
  "存在多条收藏，请先选择要修改的记录":
    "Multiple bookmarks found. Choose one to edit.",
  "原目录已不可用，请重新选择":
    "The original folder is unavailable. Choose another.",
  请先选择要修改的已有书签: "Choose an existing bookmark to edit first",
  "已保存，可撤销最近操作": "Saved. You can undo this action.",
  "结果待核对：请在 Chrome 书签中确认，切勿反复创建。":
    "Result needs checking: verify it in Chrome bookmarks before trying to create it again.",
  "书签已变化或已存在，请刷新后重新确认。":
    "The bookmark changed or already exists. Refresh and check again.",
  "目标目录已不存在或不可写，请重新选择。":
    "The target folder is missing or read-only. Choose another.",
  "保存未完成，请刷新后重试。": "Could not save. Refresh and try again.",
  请先选择父目录: "Choose a parent folder first",
  "目录已创建，确认收藏后才保存网页":
    "Folder created. The page is saved only when you confirm the bookmark.",
  "创建结果待核对，请刷新目录树查看。":
    "Creation result needs checking. Refresh the folder tree.",
  "未创建：请检查父目录或是否已有同名目录。":
    "Not created. Check the parent folder and any existing folder with this name.",
  已撤销收藏: "Bookmark save undone",
  "书签已被修改，未覆盖外部变更。":
    "The bookmark has changed. External changes were preserved.",
  "撤销结果待核对，暂不重复执行。":
    "Undo result needs checking. It will not be repeated automatically.",
  当前无法撤销: "Cannot undo right now",
  "连接收藏页面…": "Connecting to the page…",
  "此页面需要额外授权，才能读取标题和网址。":
    "Extra permission is needed to read this page's title and URL.",
  允许收藏受限页面: "Allow restricted-page bookmarks",
  "Chrome 需要标签页权限才能提供此页面的标题和网址。该权限可以读取所有标签页的标题和网址；归签仅在你主动收藏时使用，不读取正文。":
    "Chrome needs tab access for this page's title and URL. This permission can read titles and URLs of all tabs. MarkPerch uses it when you actively bookmark, without reading page content.",
  授权并继续: "Allow and continue",
  "未获得权限，暂时无法收藏此页面。你可以重新授权，或继续收藏普通网页。":
    "Permission was not granted. Try again or bookmark a regular webpage.",
  "授权未完成，请重试。": "Permission request did not complete. Try again.",
  会话未建立: "No active session",
  "正在建立安全会话…": "Establishing a secure session…",
  重新连接: "Reconnect",
  "正在重新连接…": "Reconnecting…",
  "AI 推荐": "AI recommendations",
  "推荐目录（可能收费）": "Recommend folders (may cost)",
  深入分析: "Analyze further",
  取消分析: "Cancel analysis",
  "已取消分析，可继续手动选择；已发出的请求可能收费。":
    "Analysis canceled. You can choose manually. Requests already sent may still be charged.",
  "AI 设置": "AI settings",
  查看推荐详情: "Recommendation details",
  更多操作: "More actions",
  "需先在“AI 设置”配置“推荐服务”和“页面理解”。点击后重新分析并推荐，可能额外收费。":
    "Configure Recommendation service and Page understanding in AI settings first. This action analyzes and recommends again and may cost extra.",
  "重新推荐（可能收费）": "Recommend again (may cost)",
  "此站点已排除，不读取或上传正文。请手动选择目录。":
    "This site is excluded. Page content is not read or uploaded. Choose a folder manually.",
  "请在“AI 设置”保存推荐服务配置，并开启 AI 推荐。":
    "Save the recommendation service in AI settings and turn AI recommendations on.",
  "页面、目录或配置已变化，请重新推荐。":
    "The page, folders or settings changed. Request a new recommendation.",
  "上次推荐结果已不可用（缓存过期、请求中断或后台重启），未自动重发；重试可能再次计费。":
    "The previous result is unavailable after expiry, interruption or a background restart. No request was resent automatically. Retrying may cost again.",
  "可手动选择或重试。": "Choose manually or try again.",
  "没有找到足够适合的目录。可以深入分析，或手动选择、新建目录。":
    "No suitable folder found. Analyze further, choose manually or create a folder.",
  "推荐已就绪，请确认目录后收藏。":
    "Recommendations are ready. Confirm the folder before saving.",
  " · 正文不可用，仅使用标题和网址":
    " · Page content unavailable; using title and URL only",
  " · 已参考多次收藏确认调整首选（本地）":
    " · Preferred folder adjusted using repeated confirmations (local)",
  " · 匹配到历史确认样例，保持原推荐顺序":
    " · Prior confirmations matched; original ranking kept",
  "本次只读取了部分正文。": "Only part of the page content was read.",
  "本次使用基础推荐，未使用相似内容检索。":
    "Basic recommendation used; similarity search was not used.",
  "本次已使用相似内容检索补充候选。":
    "Similarity search added candidates for this recommendation.",
  "备选 · ": "Alternative · ",
  "首选 · ": "Top choice · ",
  "本地线索 · ": "Local hint · ",
  "正在进一步理解网页…你也可以手动选目录。":
    "Analyzing the page further… You can still choose manually.",
  "正在推荐目录…你也可以直接搜索。":
    "Recommending folders… You can also search directly.",
  "推荐未能启动，请重试。": "Could not start recommendations. Try again.",
  "请求中断，请重试。": "Request interrupted. Try again.",
  "推荐未完成，请重试。": "Recommendation did not complete. Try again.",
  "此站点已排除，保留手动收藏。":
    "This site is excluded. Manual bookmarking is available.",
  "可手动选目录。自动推荐需在“AI 设置”保存推荐服务配置并开启。":
    "You can choose manually. For automatic recommendations, configure the recommendation service and enable AI in AI settings.",
  "可重新推荐，或继续保留当前目录。":
    "Request another recommendation or keep the current folder.",
  "AI 设置暂不可用，手动收藏仍可使用。":
    "AI settings are unavailable. Manual bookmarking still works.",
  "目录或配置已变化，旧推荐已失效；可重新推荐。":
    "Folders or settings changed. The previous recommendation expired; request a new one.",
  "自动推荐收藏目录，保存前仍由你确认。开启后会发送网页内容和目录资料给 AI，可能收费；手动收藏免费。":
    "Suggests bookmark folders for you to confirm. When enabled, page content and folder information are sent to AI and may incur charges. Manual bookmarking is free.",
  查看发送内容与费用说明: "Data sent and possible charges",
  "发送当前页的标题、去除参数的网址、描述、章节和最多6000字符正文片段，以及目录路径、代表书签标题和有效目录说明。不读取输入框，不保存完整正文。推荐服务和相似内容检索可能收费；深入分析仅在主动点击时调用页面理解服务。保存网页本身不会再调用模型。请先保存服务配置并授权访问；测试连接也可能计费。":
    "Sends the page title, URL without parameters, description, headings and up to 6000 characters of content, plus folder paths, sample bookmark titles and valid folder descriptions. Input fields are not read and full page content is not stored. Recommendation and similarity services may charge; page understanding runs only when requested. Saving the bookmark does not make another model call. Save the service settings and allow access first. Connection tests may also cost.",
  " 打开收藏面板时，自动推荐目录":
    " Automatically recommend when the bookmark panel opens",
  每行填写一个网站地址: "One website URL per line",
  "不使用 AI 的网站": "Sites excluded from AI",
  "这些网站仍可手动收藏。保存后，旧的相似内容检索资料会停用，需要时再手动更新；已发送的数据无法撤回。":
    "Manual bookmarking still works on these sites. Saving disables old similarity data; update it manually when needed. Sent data cannot be recalled.",
  正在开启: "Turning on",
  正在关闭: "Turning off",
  待配置: "Setup needed",
  "完成 AI 推荐配置": "Set up AI recommendations",
  自定义: "Custom",
  服务配置: "Service settings",
  "完成配置后才会启用。": "Complete setup to enable this feature.",
  清除学习记录: "Clear learning records",
  刷新记录数量: "Refresh record count",
  "本地学习统计读取失败，可点击刷新重试。":
    "Could not load local learning statistics. Click Refresh to retry.",
  保存排除网站: "Save excluded sites",
  本地收藏学习记录: "Local bookmark learning",
  "参考你手动选择的目录调整推荐，不额外收费。清除只停用学习记录，不删除书签。":
    "Uses your manual folder choices to adjust recommendations at no extra model cost. Clearing disables learning records and keeps your bookmarks.",
  "设置读取失败，请重新打开设置页。":
    "Could not load settings. Reopen this page.",
  "正在保存，请稍后重试。": "Saving. Try again shortly.",
  "未开启：请允许访问推荐服务地址后重试。":
    "Not enabled: allow access to the recommendation service and try again.",
  "请完成服务配置后再开启。": "Complete the service setup before enabling.",
  "请重新开启 AI 推荐，并按提示允许访问服务地址。":
    "Turn AI recommendations on again and allow access to the service address.",
  "保存失败，已恢复原设置。": "Could not save. Previous settings restored.",
  "服务地址无效，请重新配置。": "Invalid service address. Update the settings.",
  "排除网站已保存。": "Excluded sites saved.",
  "学习记录已停用，书签未改动。之后的手动选择会重新积累记录。":
    "Learning records disabled. Bookmarks are unchanged. Future manual choices will build new records.",
  "未能清除，请重试。": "Could not clear records. Try again.",
  "推荐设置读取失败，请重新打开设置页。":
    "Could not load recommendation settings. Reopen this page.",
  "服务信息已保存，开启操作已取消。":
    "Service settings saved. Enabling was canceled.",
  "推荐设置正在保存，请稍后重试。":
    "Recommendation settings are being saved. Try again shortly.",
  "扩展未响应，请重新打开面板":
    "The extension did not respond. Reopen the panel.",
  推荐服务: "Recommendation service",
  页面理解: "Page understanding",
  相似内容检索: "Similarity search",
  "可选 AI 功能与维护": "Optional AI features and maintenance",
  可选: "Optional",
  "Jev 用于普通目录推荐，打开收藏面板或点击“重新推荐”时调用，可能收费。":
    "Jev provides folder recommendations when you open the panel or request them again. Calls may incur charges.",
  "用于收藏面板的“深入分析”和“生成目录说明”，可能收费。":
    "Used when you choose Analyze further or Generate folder descriptions. Calls may incur charges.",
  "开关开启且资料就绪后，随 AI 推荐调用，补充相近主题的目录，可能收费。":
    "When enabled with valid data, adds related folders during AI recommendations. Calls may incur charges.",
  " 在 AI 推荐中使用相似内容检索":
    " Use similarity search in AI recommendations",
  重新读取检索开关: "Reload similarity switch",
  "服务地址无效，请修改后重试。":
    "Invalid service address. Edit it and try again.",
  "未开启：请允许访问此服务地址后重试。":
    "Not enabled: allow access to this service and try again.",
  "开关未保存，请重新读取后重试。":
    "The switch was not saved. Reload it and try again.",
  "操作未完成，请重试。": "Could not complete the action. Try again.",
  填写服务商提供的模型名称: "Enter the model name from your provider",
  保存服务信息: "Save service settings",
  保存配置: "Save settings",
  取消: "Cancel",
  "测试连接（可能收费）": "Test connection (may cost)",
  "清除 API Key": "Clear API key",
  "当前状态：": "Current status: ",
  "读取失败，请重新读取服务配置。":
    "Could not load. Reload the service settings.",
  "正在读取…": "Loading…",
  "无法读取开关，请重试。": "Could not read the switch. Try again.",
  "正在读取检索开关…": "Loading similarity switch…",
  "未开启，不会为推荐调用此服务。已有配置和资料会保留。":
    "Off. This service is not called for recommendations. Saved settings and data are kept.",
  "有未保存的修改，保存后生效。": "Unsaved changes. Save to apply them.",
  "未配置。填写 API Key 后保存。": "Not configured. Enter an API key and save.",
  "未配置。填写模型名称和 API Key 后保存。":
    "Not configured. Enter a model name and API key, then save.",
  "仅点击“深入分析”或“生成目录说明”时使用；普通推荐不会调用此模型。":
    "Used only for Analyze further and Generate folder descriptions. Regular recommendations do not call this model.",
  "服务信息已保存。是否自动推荐，请看下方“AI 推荐”开关。":
    "Service settings saved. The AI recommendations switch controls automatic use.",
  "无法读取检索资料状态，请稍后重试。":
    "Could not read the similarity data status. Try again shortly.",
  "尚未建立资料，不参与推荐。请点击“更新相似内容检索”。":
    "No data yet. Not used for recommendations. Click Update similarity data.",
  "资料不完整，不参与推荐。请点击“更新相似内容检索”。":
    "Data is incomplete. Not used for recommendations. Click Update similarity data.",
  "更新失败或中断，不参与推荐。请手动重试。":
    "Update failed or was interrupted. Not used for recommendations. Retry manually.",
  "资料已过期，不参与推荐。请点击“更新相似内容检索”。":
    "Data is outdated. Not used for recommendations. Click Update similarity data.",
  "资料可用，随 AI 推荐自动使用，可能收费。":
    "Data is valid and used during AI recommendations. Calls may incur charges.",
  待保存: "Unsaved",
  未配置: "Not configured",
  "已配置 · 手动调用": "Configured · manual use",
  信息已保存: "Settings saved",
  更新中: "Updating",
  状态未知: "Status unknown",
  待更新资料: "Data update needed",
  设置页面理解: "Set up page understanding",
  配置相似内容检索: "Set up similarity search",
  保存并开启: "Save and enable",
  保存修改: "Save changes",
  "确认下面的服务商、模型和 API Key，再点“保存并开启”。保存不调用模型。":
    "Check the provider, model and API key below, then click Save and enable. Saving does not call the model.",
  "普通目录推荐使用此模型；保存配置不会调用模型。":
    "This model provides regular folder recommendations. Saving settings does not call it.",
  "信息未修改，无需保存": "No changes to save",
  "保存服务信息并开启；此步不调用模型":
    "Save service settings and enable; no model call at this step",
  "保存服务信息；不改变 AI 推荐开关":
    "Save service settings without changing the AI recommendations switch",
  "已加密保存；输入新 Key 可替换，留空保留":
    "Saved encrypted; enter a replacement key or leave blank to keep it",
  "填写 API Key": "Enter API key",
  "服务商已修改，请填写对应的 API Key 后保存。":
    "Provider changed. Enter its API key and save.",
  "服务地址已修改，请重新填写 API Key 后保存。":
    "Service address changed. Enter the API key again and save.",
  "请先填写模型名称。": "Enter a model name first.",
  "请先填写此服务的 API Key。": "Enter this service's API key first.",
  "未开启：请允许访问服务地址后重试，或关闭开关取消配置。":
    "Not enabled: allow service access and retry, or turn the switch off to cancel setup.",
  "API Key 已清除。": "API key cleared.",
  "服务信息已保存。": "Service settings saved.",
  "已保存，未发送模型请求。可点“测试连接”检查，测试可能收费。":
    "Saved without sending a model request. Use Test connection if needed; the test may cost.",
  保存失败: "Could not save",
  "正在测试连接…": "Testing connection…",
  "连接正常。": "Connection successful.",
  "测试未完成，请重试。": "Test did not complete. Try again.",
  "API Key 管理": "API key management",
  服务商: "Provider",
  模型名称: "Model name",
  "服务地址（Base URL）": "Service address (Base URL)",
  "默认地址和模型一般无需修改；自定义服务需支持 Jev。":
    "The default address and model usually need no changes. A custom service must support Jev.",
  "使用聊天模型，填写服务商提供的模型名称和地址；服务需支持 OpenAI 兼容接口。":
    "Use a chat model. Enter its provider's model name and address. The service must support the OpenAI-compatible API.",
  "使用 Embedding 模型（比较内容相似度），填写服务商提供的名称和地址；服务需支持 OpenAI 兼容接口。":
    "Use an Embedding model for content similarity. Enter its provider's model name and address. The service must support the OpenAI-compatible API.",
  "API Key 仅在本机加密保存，不同步。留空保留原值；更换服务商或地址需重新填写。清除后此服务无法调用。":
    "The API key is encrypted locally and is not synced. Leave blank to keep it. Changing provider or address requires a new key. Clearing it prevents calls to this service.",
  管理目录说明: "Manage folder descriptions",
  "进入管理页后，点击“生成目录说明”才会调用本项模型。":
    "Opening the manager is free. This model runs when you click Generate folder descriptions.",
  重新读取服务配置: "Reload service settings",
  "配置读取失败，请重试；手动收藏仍可使用。":
    "Could not load settings. Try again. Manual bookmarking still works.",
  本地搜索维护: "Local search maintenance",
  "目录搜索会自动更新，只有搜索异常时才需要修复。":
    "Folder search updates automatically. Repair it only if search is not working.",
  "修复本地搜索（免费）": "Repair local search (free)",
  "更新相似内容检索（可能收费）": "Update similarity data (may cost)",
  "更新会发送目录路径、说明和代表书签标题，可能收费；不发送书签网址或正文。更换模型可能全部重算；中断后手动重试也可能再次收费。":
    "Updates send folder paths, descriptions and sample bookmark titles, without bookmark URLs or content, and may cost. A model change may require a full rebuild. Manually retrying after an interruption may also cost again.",
  书签标题: "Bookmark titles",
  目录资料: "Folder information",
  保存搜索资料: "Saving search data",
  检索资料: "Search data",
  等待处理: "Waiting",
  处理中: "In progress",
  可用: "Available",
  失败: "Failed",
  "中断，需确认重试": "Interrupted; confirm retry",
  目录搜索: "Folder search",
  "资料不完整，未使用": "Data incomplete; not used",
  已过期: "Outdated",
  条书签: "bookmarks",
  个目录: "folders",
  "正在准备目录搜索…": "Preparing folder search…",
  "暂时无法读取搜索资料状态。":
    "Could not read the search data status right now.",
  "已开始处理，可关闭设置页，稍后回来查看进度。":
    "Started. You can close settings and return later to check progress.",
  未能开始: "Could not start",
  "请先打开相似内容检索开关。": "Turn similarity search on first.",
  "请先填写本项的模型名称和 API Key，并保存配置。":
    "Enter this service's model name and API key, then save.",
  "权限申请未完成。": "Permission request did not complete.",
  "收藏当前页面（Alt+Shift+M）；拖动调整位置，松手后靠右":
    "Bookmark this page (Alt+Shift+M); drag to move, release to dock right",
  打开归签收藏面板: "Open MarkPerch bookmarks",
  在此网站隐藏悬浮按钮: "Hide the floating button on this site",
  归签收藏面板: "MarkPerch bookmarks",
  请重新打开归签: "Please reopen MarkPerch",
  "已保存，点击打开收藏面板可撤销": "Saved. Open the bookmark panel to undo",
  "暂时无法隐藏，请重试": "Could not hide the button. Try again",
  "共 {0} 个目录；说明可用 {1} 个，待生成或更新 {2} 个。":
    "{0} folders; {1} descriptions ready, {2} to generate or update.",
  "模型用量（tokens，计费单位）：输入 {0} / 输出 {1}；请求 {2}，已返回用量 {3}。未返回用量的请求也可能计费。":
    "Model usage (tokens): {0} input / {1} output; {2} requests, {3} reporting usage. Requests without usage reports may also be charged.",
  "{0} 条标题 · 尝试读取 {1} 个网页 · 获得内容 {2} 个\n{3}":
    "{0} titles · {1} pages attempted · {2} pages with content\n{3}",
  "上次未完成：{0}；请主动继续。":
    "Previous attempt incomplete: {0}. Continue manually.",
  "处理 {0}/{1}：{2}": "Processing {0}/{1}: {2}",
  "本次完成 {0} 个目录。目录说明已保存；如使用相似内容检索，可回设置页更新。":
    "Completed {0} folders. Descriptions saved; update similarity data in settings if you use it.",
  "已停止：{0} 已完成目录说明保留。":
    "Stopped: {0} Completed descriptions are kept.",
  "{0} · 取消排除": "{0} · Remove exclusion",
  "已选 {0} 个目录，连同子目录共忽略 {1} 个。匹配 {2} 个目录{3}。":
    "{0} folders selected, {1} excluded including subfolders. {2} matches{3}.",
  "展开 {0} 的子目录": "Expand subfolders of {0}",
  "最近保存：{0}": "Last saved: {0}",
  "{0} 个可选目录 · 本地收藏无需模型配置":
    "Available folders: {0} · Manual bookmarking needs no model setup",
  "AI 推荐未完成。{0}": "AI recommendation incomplete. {0}",
  "模型用量 {0} tokens（计费单位）；{1}/{2} 次请求返回用量。":
    "Model usage: {0} tokens; {1}/{2} requests reported usage.",
  "面板等待 {0} 秒。": "Panel wait time: {0}s.",
  "面板等待 {0} 秒（含请求前准备 {1} 秒）。":
    "Panel wait time: {0}s (including {1}s before the request).",
  "生成该结果耗时 {0} 秒。": "Generating this result took {0}s.",
  "生成该结果耗时 {0} 秒（{1}）。": "Generating this result took {0}s ({1}).",
  "提取 {0}s": "extract {0}s",
  "准备 {0}s": "prep {0}s",
  "分析 {0}s": "analysis {0}s",
  "向量 {0}s": "vector {0}s",
  "初筛 {0}s": "route {0}s",
  "精排 {0}s": "rank {0}s",
  "校验 {0}s": "verify {0}s",
  "服务配置 · {0} · {1}": "Service settings · {0} · {1}",
  "可参考的手选记录：{0} 条。这是记录数量，不是准确率。":
    "{0} eligible manual-choice records. This is a count, not an accuracy score.",
  "正在更新资料（{0}/{1} 个目录），暂不参与推荐。":
    "Updating data ({0}/{1} folders). Not used for recommendations yet.",
  "{0}服务配置": "{0} settings",
  "已完成 {0}/{1} 个目录；请手动更新，可能收费":
    "{0}/{1} folders complete; update manually (may cost)",
  " · 沿用 {0}，新处理 {1}": " · {0} reused, {1} newly processed",
  "页面或单个目录信息超过推荐预算，未跳过任何目录；请缩短过长目录路径或手动选择。":
    "The page or a folder exceeds the recommendation budget. No folders were skipped; shorten long folder paths or choose manually.",
  "本地索引尚未就绪，请等待或重试本地索引后再构建语义索引。":
    "The local index is not ready. Wait or repair it before building similarity data.",
  "语义向量不完整，尚未启用。请点击构建 / 重试语义索引继续；会复用可用向量，仅补算缺失或变化的内容，可能计费。":
    "Similarity vectors are incomplete and not enabled. Update similarity data to continue. Valid vectors are reused; missing or changed content may incur charges.",
  "请检查 Base URL 和模型名；仅支持不含账号、参数的 HTTPS 地址。":
    "Check the Base URL and model name. Only HTTPS addresses without credentials or query parameters are supported.",
  "凭据不可用，请清除后重新填写；若多块配置同时失效，先清除全部 Key。":
    "Credentials are unavailable. Clear and enter them again. If several services fail together, clear all affected keys first.",
  "配置已被其他窗口修改，请重新加载设置。":
    "Settings changed in another window. Reload settings.",
  "请先授予此服务地址的访问权限。":
    "Allow access to this service address first.",
  "认证失败，请检查 API Key 和对应服务区域。":
    "Authentication failed. Check the API key and service region.",
  "服务限流或额度不足，请检查账户后手动重试。":
    "Rate limit or insufficient quota. Check the account and retry manually.",
  "请求超时，未自动重试；服务端可能已计费。":
    "Request timed out without automatic retry. The service may have charged it.",
  "请求已取消，服务端可能已处理。":
    "Request canceled. The service may already have processed it.",
  "网络请求失败，未自动重试；请检查地址与网络。":
    "Network request failed without automatic retry. Check the address and connection.",
  "服务拒绝请求，请检查模型、协议和账户能力。":
    "The service rejected the request. Check the model, protocol and account access.",
  "服务返回的数据不符合此能力的格式，未使用该结果。":
    "The service returned an unsupported response format. The result was not used.",
  "本地存储不可用；未保存配置或索引，请重试。":
    "Local storage is unavailable. Settings or index data were not saved. Try again.",
  未授权的页面: "Unauthorized page",
  页面已改变: "The page changed",
  请在扩展设置页操作: "Use the extension settings page for this action",
  不支持的站点地址: "Unsupported website address",
  未授权的窗口: "Unauthorized window",
  "页面已改变，请重新打开面板": "The page changed. Reopen the panel.",
  "会话失效，请重新打开面板": "Session expired. Reopen the panel.",
  "书签已改变，请刷新": "The bookmark changed. Refresh the panel.",
  目录已改变: "The folder changed",
  不支持的操作: "Unsupported action",
  "操作未完成，请刷新或重新打开面板":
    "The action did not complete. Refresh or reopen the panel.",
  界面语言: "Interface language",
  应用并刷新: "Apply and reload",
  "切换语言会刷新本页；请先保存其他修改。已打开的收藏面板重新打开后生效。":
    "Applying a language reloads this page. Save other changes first. Reopen any bookmark panels to use the new language.",
  "语言未保存，请重试。": "Language was not saved. Try again.",
  "用途：{0}\n收录：{1}\n不收录：{2}\n相邻目录区别：{3}{4}":
    "Purpose: {0}\nIncludes: {1}\nExcludes: {2}\nDifferences from nearby folders: {3}{4}",
  "\n资料不足，范围尚不确定；请结合实际收藏判断。":
    "\nNot enough information to establish the scope. Check your actual bookmarks.",
  "MarkPerch · 归签设置": "MarkPerch · Settings",
  归签设置: "MarkPerch settings",
  "手动收藏免费，AI 推荐按需开启。":
    "Manual bookmarking is free. Enable AI recommendations when you need them.",
  "可选 AI 服务": "Optional AI services",
  收藏入口: "Bookmark shortcuts",
  "点击工具栏的归签图标，或按": "Click MarkPerch in the toolbar, or press ",
  "打开收藏面板。": " to open the bookmark panel.",
  在网页上显示悬浮按钮: "Show the floating button on webpages",
  修改快捷键: "Change keyboard shortcut",
  在部分网站隐藏悬浮按钮: "Hide the floating button on specific sites",
  "只隐藏网页按钮，不影响工具栏收藏和 AI 推荐。":
    "Hides only the floating button. The toolbar and AI recommendations still work.",
  保存隐藏网站: "Save hidden sites",
  "开关自动保存，无需再点保存。": "The switch saves automatically.",
  更多设置: "More settings",
  "AI 使用范围与维护": "AI scope and maintenance",
  "AI 使用范围": "AI scope",
  高级与维护: "Advanced and maintenance",
  受限页面权限: "Restricted-page access",
  "收藏 Chrome 内部页面时按需申请。此权限允许读取所有标签页的标题和网址，不读取正文。":
    "Requested when bookmarking Chrome internal pages. Allows reading all tab titles and URLs, without page content.",
  撤回标签页权限: "Revoke tab access",
  "MarkPerch · 目录说明": "MarkPerch · Folder descriptions",
  "← 返回设置": "← Back to settings",
  目录说明: "Folder descriptions",
  "整理目录用途，供 AI 推荐参考。普通推荐不要求先生成。":
    "Describe folder purposes to help AI recommendations. This is optional for regular recommendations.",
  "使用前：在“设置 → 更多设置 → 页面理解”保存配置，再点“测试连接”授权服务地址。测试和生成都可能收费。":
    "Before using: save Page understanding settings and allow service access. A connection test is optional. Testing and generation may incur charges.",
  "读取哪些内容，如何计费": "Data access and charges",
  "每目录最多参考30条标题和10–20个公开网页，发送目录路径、标题及少量正文。不使用登录信息；读不到网页时使用标题，并遵守网站和目录排除设置。":
    "Uses up to 30 titles and 10–20 public pages per folder. Sends folder paths, titles and brief content. No login credentials are used. Falls back to titles when pages are unavailable and follows site and folder exclusions.",
  "只保存生成的说明，不保存原始正文，不移动或修改书签。费用按页面理解服务用量计算。":
    "Saves generated descriptions only, without raw content or moving bookmarks. Charges depend on your page understanding service usage.",
  "生成时请保持本页打开。停止或关闭页面后，已完成部分保留，已发出的请求仍可能收费；下次继续也可能再次收费。":
    "Keep this page open during generation. Stopping or closing keeps completed work. Sent requests may still be charged, and continuing later may cost again.",
  "本次最多生成的目录数（1–1000）": "Maximum folders this run (1–1000)",
  "生成目录说明（可能收费）": "Generate descriptions (may cost)",
  停止生成: "Stop generation",
  刷新状态: "Refresh status",
  "正在读取目录…": "Loading folders…",
  查看用量记录: "Usage records",
  "生成的说明会自动用于后续推荐。若要用于相似内容检索，请回设置页更新其资料，更新可能收费。":
    "Generated descriptions are used in later recommendations. To use them in similarity search, update its data in settings; updates may incur charges.",
  "归签 · 收藏": "MarkPerch · Bookmark",
  "会话存储不可用，请重新打开浏览器":
    "Session storage is unavailable. Reopen the browser.",
  请通过原页面工具栏重新打开收藏面板:
    "Reopen the bookmark panel from the original page toolbar.",
  "页面已关闭，请通过原页面工具栏重新打开收藏面板":
    "The page was closed. Reopen the panel from the original page toolbar.",
  "页面已改变，请通过原页面工具栏重新打开收藏面板":
    "The page changed. Reopen the panel from the original page toolbar.",
  "设置已改变，请重新加载目录设置。":
    "Settings changed. Reload the folder settings.",
  "目录已不存在，请重新加载目录设置。":
    "The folder no longer exists. Reload the folder settings.",
  连接正常: "Connection OK",
  "已完成 {0}/{1} 个目录 · 已用 {2} 秒":
    "Completed {0}/{1} folders · Elapsed {2} s",
  "读取网页（第 {0} 批）：{1}/{2}；读不到时使用收藏标题。":
    "Reading pages (batch {0}): {1}/{2}. Bookmark titles are used when pages cannot be read.",
  "等待模型返回（第 {0} 次）…": "Waiting for the model (request {0})…",
  "正在保存目录说明…": "Saving the folder description…",
  "目录参考库范围超过限制。":
    "The folder reference library exceeds its size limit.",
  "目录参考库含重复目录。": "The reference library contains duplicate folders.",
  "缓存来源项目冲突。": "Cached source identities conflict.",
  "参考收藏缺少身份或重复。":
    "A reference bookmark has a missing or duplicate identity.",
  "参考库候选目录无效。":
    "A candidate folder in the reference library is invalid.",
  "上次测试：{0}。仅代表当时结果，重开页面不会自动重测。":
    "Last tested: {0}. This was the result at that time. Reopening this page does not run another test.",
  "\n说明已生成，目录用途仍需确认；不是生成失败。":
    "\nThe description was generated, but the folder purpose needs review. Generation did not fail.",
  "已生成 · 需确认": "Generated · Review needed",
  已生成: "Generated",
  "正文 {0}/{1}": "Page bodies {0}/{1}",
  "{0} 条收藏标题 · 尝试读取 {1} 个网页 · 读到正文 {2} 个\n{3}":
    "{0} bookmark titles · Tried {1} pages · Read {2} page bodies\n{3}",
  "未读到可用正文；说明根据目录名称和收藏标题生成，不代表生成失败。":
    "No usable page body was read. The description uses the folder name and bookmark titles; generation did not fail.",
  "补读没有新正文，已保留已有说明，本次未再请求模型。":
    "The extra pages supplied no new body text. The existing description was kept without another model request for this expansion.",
  清理追踪参数: "Clean URL",
  "已清理 {0} 项 · 恢复": "Cleaned {0} · Restore",
  "移除追踪参数：{0}": "Remove tracking params: {0}",
  点击恢复原始网址: "Click to restore original URL",
  疑似已收藏: "Possibly already bookmarked",
  "以下书签与当前页面仅追踪参数或锚点不同，点击可定位其目录：":
    "These bookmarks differ only by tracking parameters or anchor. Click to select that folder:",
  置顶目录: "Pinned",
  "置顶目录 {0}": "Pin folder {0}",
  "取消置顶 {0}": "Unpin folder {0}",
  移除书签: "Remove",
  再次点击确认移除: "Confirm remove",
  "已移除书签，可立即恢复": "Bookmark removed. You can restore it now.",
  "已移除：{0}": "Removed: {0}",
  恢复书签: "Restore",
  已恢复书签: "Bookmark restored.",
  "书签已被外部修改或已删除，请刷新后查看。":
    "This bookmark was modified externally or already deleted. Refresh to check.",
  "移除未完成，请刷新后重试。":
    "Removal did not finish. Refresh and try again.",
  "目录已改变，请刷新": "The folder changed. Refresh and try again.",
  本地快选: "Quick pick",
  "已先给出本地快选，AI 正在精排…":
    "Instant local quick picks ready — AI is refining…",
  "已流式返回首选，正在补全细节…":
    "Top match streamed — completing remaining options…",
  "恢复未完成，请刷新后重试。": "Could not restore. Refresh and try again.",
  "已导入备份（生效 {0} 条目录说明，恢复 {1} 项模型路由，不含 API Key）。":
    "Backup imported ({0} active folder descriptions, {1} model routes restored, no API keys).",
  "有 {0} 项模型路由需补填 API Key 后启用。":
    "{0} model route(s) need an API key before use.",
  "保留了本机 {0} 项已配置凭据的模型路由。":
    "Kept {0} local model route(s) with existing credentials.",
  "保留了本机 {0} 条较新且有效的目录说明。":
    "Kept {0} newer valid local folder description(s).",
  "有 {0} 条目录说明因目录内容或模型变化需在“目录说明”页确认或重新生成。":
    "{0} folder description(s) need review or regeneration on the Folder descriptions page.",
  "有 {0} 个排除目录未能按路径唯一匹配，请在“隐私与排除范围”手动核对。":
    "{0} excluded folder(s) could not be uniquely matched by path; check Privacy & Exclusions.",
  "另有 {0} 项目录路径未能在当前配置唯一匹配，已跳过。":
    "{0} other folder path(s) could not be uniquely matched and were skipped.",
  "刷新页面后所有选项将更新。": "Reload the page to refresh all fields.",

  // Wave 2 Track G — Panel, Footer Toast & Recommendation Panel
  撤销: "Undo",
  保持打开: "Keep open",
  "已保存 · {0} 秒后自动关闭": "Saved · auto-closing in {0}s",
  编辑原书签: "Edit existing",
  "{0} 个可选目录": "{0} available folders",
  推荐: "Recommend",
  详情: "Details",
  重试: "Retry",
  "快捷键 {0}": "Shortcut {0}",

  // Wave 2 Track H — Options Workbench, Profiles, Policy, Usage & Auto-Close
  填写账号名称: "Enter account name",
  "修改 Base URL 后，已绑定的功能（{0}）需在上方模型卡片重新保存以同步新地址。":
    "After changing the Base URL, re-save the bound capabilities ({0}) in the model cards above to sync the new endpoint.",
  "请先填写账号名称。": "Enter an account name first.",
  "将解除以下功能的共享密钥绑定（保留模型与地址配置）：":
    "This will unlink the shared key from the following capabilities (model and endpoint settings are kept):",
  "确定删除此共享账号？": "Delete this shared account?",
  确认删除: "Confirm delete",
  "编辑 / 更换 Key": "Edit / Replace key",
  高级推荐策略: "Advanced recommendation policy",
  目录说明失效策略: "Folder description freshness policy",
  "软过期（推荐 · 少量书签变动仍沿用旧说明）":
    "Soft expiry (Recommended · keep descriptions across minor bookmark changes)",
  "严格刷新（目录或书签变化即失效）":
    "Strict refresh (invalidate on any folder or bookmark change)",
  "跳过向量召回的目录数上限（0–350）":
    "Max folders to skip vector recall (0–350)",
  "Fast 模式下，可用目录数不超过此阈值时跳过向量请求；设 0 表示始终启用，默认 32。":
    "In Fast mode, skip embedding requests when eligible folders do not exceed this limit; set 0 to always run it (default 32).",
  "Fast 模式向量等待上限（毫秒，100–5000）":
    "Fast-mode vector wait limit (ms, 100–5000)",
  "超过此时间未返回即放弃等待向量召回，避免拖慢推荐，默认 800。":
    "Stop waiting for vector recall after this timeout to keep recommendations fast (default 800).",
  保存高级策略: "Save advanced policy",
  "严格刷新 · {0} 目录 · {1}ms": "Strict · {0} folders · {1}ms",
  "软过期 · {0} 目录 · {1}ms": "Soft expiry · {0} folders · {1}ms",
  "全量 · 严格刷新 · {0} 目录 · {1}ms":
    "Thorough · Strict · {0} folders · {1}ms",
  "全量 · 软过期 · {0} 目录 · {1}ms":
    "Thorough · Soft expiry · {0} folders · {1}ms",
  "未单独配置；默认复用“AI 推荐”模型。打开生成页面后，再点击生成才会调用模型。":
    "Not separately configured; reuses the AI recommendations model by default. Opening the generator page does not call the model until you click Generate.",
  "已切换至本地 Ollama，API Key 可留空；点击“拉取模型”可自动读取本机已装模型。":
    "Switched to local Ollama (no API key required). Click Fetch models to read locally installed models.",
  "已自动检测到本机 Ollama 模型：{0}。":
    "Auto-detected local Ollama model: {0}.",
  "已拉取 {0} 个可用模型，并自动选中 {1}。":
    "Fetched {0} available models and selected {1}.",
  "跳过向量召回的目录数上限需为 0–350 之间的整数。":
    "The folder limit for skipping vector recall must be an integer between 0 and 350.",
  "Fast 模式向量等待上限需为 100–5000 之间的整数（毫秒）。":
    "The Fast-mode vector wait limit must be an integer between 100 and 5000 (ms).",
  "高级策略已保存。": "Advanced policy saved.",
  "缓存命中 Tokens": "Cached input tokens",
  "命中率 {0}%": "Hit rate {0}%",
  保存后行为: "After saving",
  "收藏后自动关闭弹窗（2.5 秒内可撤销）":
    "Auto-close panel after saving (undoable for 2.5s)",
  "开启后，保存书签时显示 2.5 秒倒计时，期间可点“撤销”或“保持打开”；关闭后将留在面板继续编辑。":
    "When enabled, saving shows a 2.5-second countdown where you can click Undo or Keep open. When disabled, the panel stays open for editing.",
  "设置已保存。": "Settings saved.",

  // Wave 2 Track I — Portraits Manager & Soft-Stale Badge
  "用途：{0}": "Purpose: {0}",
  "收录：{0}": "Includes: {0}",
  "不收录：{0}": "Excludes: {0}",
  "相邻目录区别：{0}": "Differences from nearby folders: {0}",
  "略有变化 · 沿用中（可按需刷新）":
    "Slightly changed · still in use (refresh optional)",
  按状态筛选: "Filter by status",
  "通过网页悬浮按钮打开，未自动调用 AI；点击「推荐」开始，或通过工具栏图标 / 快捷键打开以自动推荐。":
    "Opened from the floating page button — AI did not run automatically. Click Recommend to start, or open via toolbar icon / shortcut for automatic recommendations.",
};
