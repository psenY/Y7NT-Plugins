# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/) 规范。

## [Unreleased]

## [1.0.0] - 2026-12-31

面向 Y7NT **`v1.0.0`** 的首个正式发布版本：完成全部 6 款官方插件的 QQNT **`9.9.33`** 兼容性加固、安全防护升级、深浅色主题适配、全局合规扫描增强及开源协作模板补齐。

### Fixed & Hardened

- **`y7nt-bot-onebot11`（主力首选 OneBot v11 协议插件）：**
  - `get_friend_list` 优先调用 1 参数 `getBuddyList([noCache])`，在缺少列表键或参数数量不匹配时自动回退至 3 参数 `getBuddyListV2([noCache, 0, ""])`。
  - 新增 `UixConvert` 异步 `resolveUid` / `resolveUin` 转换（兼容 `Map` 与普通对象解包）并缓存至 `PeerIdCache`，接入 C2C/群聊/用户动作。
  - `callServiceAsync` 严格校验原生 `{ result: nonZero }` 返回值，避免失败调用被误报为成功。
  - `delete_msg` / `get_msg` / `get_forward_msg` 支持可选 `group_id` / `user_id`，无法解析会话时返回 `1404`，不再硬编码空 `peerUid`。
  - 撤回事件检测兼容 `grayTipElement.revokeElement` 与 `msgType === 5 && subMsgType === 12`（并映射 `origMsgId` / `origMsgSeq` / `operatorUid` / `origMsgSenderUid`）。
  - `onLogout` 时自动清空 `PeerIdCache` 与事件去重缓存，防止跨账号数据残留。
  - 追踪并清理正向 WS 连接监听器；反向 WS 发送增加 `bufferedAmount` 背压保护与 `removeEventListener` 清理；`accessToken` 为空时输出启动警告；缺失 `action` 的根 `POST` 请求返回 HTTP `400`。
  - 补充 `package.json` 的 `engines.node >= 22.0.0` 约束。
- **`y7nt-devtools`（调试与性能面板）：**
  - `y7nt:perf` 兼容宿主 `PerfProfiler.getSnapshot()` 与既有 `getEventLoopSnapshot` / `listPluginMetrics` 双重契约。
  - `ipcMain.handle` 增加受信任窗口 `webContents.id` 校验。
  - 脱敏正则补全 `webhookSecret`、`appSecret`、`signingKey`、`sessionId`、`bkn`、`gtk`、`senderUin`/`targetUin`/`userUin`、`senderUid`/`targetUid`/`userUid`，并修正 `guid`/`uuid` 误判。
  - `sampleEventLoopOnce` 定时器调用 `unref()`；诊断导出目录增加 `lstat` 符号链接检查；采样来源标签中文化。
- **`y7nt-anti-recall`（防撤回）：**
  - `origMsgId` 缺失时回退使用 `revokeElement.origMsgSeq`；对 `msgType === 5 && subMsgType === 12` 灰条撤回消息保留并补全 `revokeElement.wording` 原文摘要。
  - 弹窗样式改为 CSS 变量 + `prefers-color-scheme` 深浅色自适应；暴露 `window.__y7ntAntiRecallCreateBadge` 辅助函数。
- **`y7nt-style-studio`（样式工坊）：**
  - `dispose()` 广播仅清理样式的载荷（`reset: true, styles: []`），不修改已保存配置。
  - 加固 CSS 片段消毒逻辑，拦截 `url("//...")`、`url("file:///...")`、`image-set(...)` 远程 URL、非白名单 `@import` 以及反斜杠转义绕过。
  - `onStylesUpdated` 同步刷新 `state.snippetContents`，暴露 `window.__y7ntStyleStudioMount`，消除 `updateConfig` 重复广播，修正 `local:/// URL` 文档文案。
- **`y7nt-essentials`（日常增强套件）：**
  - 使用 `reloadQueue` 串行化 `config.onChange` 重载并在 `teardown` 中等待完成。
  - 为 `.ml-area .ml-list` 消息容器增加有界惰性观察器（挂载后及卸载时自动断开）。
  - `validateBrowserExecutablePath` 拒绝 SMB UNC 路径（`\\server\share\...`）。
  - Markdown 代码块复制反馈定时器在卸载时自动清理。
- **`y7nt-utilities`（效率工具箱）：**
  - `quick-save` 写入前对 `targetDir` 执行 `lstat` 符号链接检查。
  - 悬浮面板与按钮配色适配 CSS 变量与 `prefers-color-scheme`。

### Changed & Added
- **工程脚本与合规加固：** `scripts/test.mjs` 全局合规扫描新增 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `eval(` 检查；`scripts/build.mjs` 默认发布标签改为从根 `package.json` 的 `v${version}` 动态读取。
- **开源协作文档：** 新增 `CHANGELOG.md`、`CONTRIBUTING.md`、`.github/ISSUE_TEMPLATE/bug_report.yml`、`.github/PULL_REQUEST_TEMPLATE.md`。
- **端到端验证：** 全部 6 款插件通过 Wave 2 `npm run typecheck` / `npm run build` / `npm test`（`90/90`）/ `npm run verify:registry`，并接入 Y7NT 宿主跨仓库端到端测试（`cross-repo-vnext-e2e.test.mjs`）。

## [0.2.0] - 2026-12-30

### 新增

- 发布 6 个零外部运行时依赖、MIT 协议的 Manifest vNext 官方插件：
  - `y7nt-bot-onebot11`（OneBot v11 协议插件，支持 HTTP / 正向 WS / 反向 WS / Webhook）
  - `y7nt-essentials`（直链跳转、窗口置顶、防 XSS Markdown、界面精简、演示隐私模式、静默更新提示）
  - `y7nt-anti-recall`（有界 LRU 内存防撤回缓存、TTL 惰性清理、排除列表与历史弹窗）
  - `y7nt-style-studio`（主题变量、本地 `local:///` 壁纸、热重载 CSS 片段与紧急重置）
  - `y7nt-devtools`（按需作用域 IPC 嗅探、性能瀑布快照与强制脱敏诊断导出）
  - `y7nt-utilities`（本地二维码识别、按需划词翻译与原子安全快捷保存）
- 建立纯 Node 确定性打包链路（`scripts/build.mjs` + `scripts/zip.mjs`）与 `registry.json` SHA-256 校验（`scripts/verify-registry.mjs`）。
- 启用 GitHub Actions CI（Linux/Windows × Node 22/24）与标签自动发布工作流。
