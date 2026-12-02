# 参与开发

项目目前处于 MIT 开源早期迭代阶段（Chrome MV3 扩展）。请先阅读 [README](README.md)、[隐私说明](PRIVACY.md)及[已知限制](docs/architecture.zh.md#9-已知限制与当前完成程度)。

## 本地验证

使用 Node.js 22.12+、npm 和 Python 3（打包测试需要 Python 3）。在仓库根目录执行：

```sh
npm ci
npm run typecheck
npm run format:check
npm test
npm run test:package
npm run build
npm run check:artifact
npm run check:licenses
```

测试使用合成数据及模拟模型回执，不需要 API Key。`npm ci` 会联网下载依赖并执行 WXT prepare。构建会更新 `.output/chrome-mv3`；若浏览器正使用该目录，请在副本中验证。执行 `npm run package:zip` 可在本地生成经审计的离线发行 ZIP（输出位于被忽略的 `releases/` 目录）。

## 提交问题与改动

普通问题请在托管仓库的 Issues 描述插件版本、Chrome 版本、复现步骤、预期和实际结果。推荐错误请提供公开 URL、匿名化期望目录与实际结果；不要发 Key、完整书签树或模型账号账单原件。安全问题按 [SECURITY.md](SECURITY.md) 私下处理。

保持一个改动解决一个具体问题。涉及设置、权限、模型调用或数据存储时，同步更新文档，并给出正常与失败场景的验证结果。新增收费请求、重试或批处理必须明确展示触发条件与费用，不以隐藏的自动调用替代用户选择。

不要提交 `.env*`、`data/`、浏览器配置、运行数据库、临时截图、依赖或安装包。合成测试用的示例域名与假凭据应清楚标注。贡献代码按本项目 MIT 许可证提供；新增依赖或升级运行依赖时同步复核第三方许可声明。

## 界面语言与截图

界面使用中文原文作消息键，英文维护在 src/i18n/en.ts。新增界面文案时同时补齐英文；动态值用编号占位符，勿翻译用户的书签或目录内容。设置页的语言偏好独立保存，首次默认中文；常驻悬浮入口使用 src/i18n/launcher.ts 的小词典。测试检查占位符、错误处理与中英文保存流程。

README 中的截图来自实际界面与演示数据，位于 docs/images。勿用个人书签、真实 Key 或账单更新这些图片。详细实现保留在 docs/architecture.zh.md。
