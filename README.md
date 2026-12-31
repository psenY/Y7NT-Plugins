# Y7NT-Plugins（官方插件仓库）

面向 [Y7NT](https://github.com/psenY/Y7NT)（`v1.1.0` 插件热重载正式版）的**官方插件仓库**（Manifest vNext，`manifestVersion: 2`，当前目标发布版本 **`v1.1.0`**，详见 [CHANGELOG.md](./CHANGELOG.md)）。

本仓库内全部插件均采用 MIT 许可证、**零外部运行时依赖**，严禁使用 `sendSync`、`setInterval(`、`XMLHttpRequest`、`innerHTML`、`outerHTML`、`insertAdjacentHTML`、`eval(` 等高风险 API（由 `scripts/test.mjs` 自动拦截），并通过纯 Node 确定性打包为 ZIP 归档，附带写入 [`registry.json`](./registry.json) 的 SHA-256 摘要校验。

## `v1.1.0` 零预加载热重载架构

- **全面移除官方 `preload.cjs`：** 5 款 GUI 插件（`anti-recall`、`devtools`、`essentials`、`style-studio`、`utilities`）已删除 `src/preload.ts` 与 `entry.preload`，合计精简 **`26,857 B`（`26.23 KiB`）** 发布产物（源码 `-19,511 B` / `-564` 行）。
- **声明式 `ipcChannels` 白名单：** 各 GUI 插件在 `manifest.json` 中显式声明 `ipcChannels: { invoke, events }`（`y7nt-anti-recall`: 3/2、`y7nt-devtools`: 10/0、`y7nt-essentials`: 4/1、`y7nt-style-studio`: 7/1、`y7nt-utilities`: 4/1），零宿主管控前缀；由宿主通过隔离世界注入最小作用域 `{ invoke, on, ipc }`，不暴露无作用域 `window.y7nt.invoke` 或原始 `ipcRenderer`。
- **渲染端 HMR 生命周期：** 统一导出具名 `activate(toolkit, { signal })` 与 `deactivate()`，样式标签统一附加 `data-y7nt-plugin="<id>"`，配合宿主 `2,000 ms` 生命周期超时与异常自动清扫。
- **`y7nt-bot-onebot11` 优雅重载：** 检测 `ctx.lifecycleReason === "reload"` 时，正向与反向 WebSocket 统一以 RFC 6455 **`1012 Service Restart`** 关闭（禁用/关机保持 **`1001` / `1000`**）。
- **验证指标：** 本仓库 **91/91** 测试通过，`verify:registry` 全部 6 个归档校验通过；在 Y7NT 宿主中完成 **301/301** 测试、**9/9** 50 周期浸泡泄漏门禁及 **`39.1 ms`** 6 插件批量热重载实测。

## 插件清单

| 插件 ID | 名称 | 分类 | `securityProfile` | 实际权限等级 (`tier`) | 简介 |
| --- | --- | --- | --- | --- | --- |
| **`y7nt-bot-onebot11`** | OneBot v11 | `bot` | `bot` | `kernel`（Tier 2，需确认风险） | 官方插件仓库首选 OneBot v11 协议插件（HTTP / 正向 WS / 反向 WS / Webhook），已针对 QQNT `9.9.33` 加固 |
| `y7nt-essentials` | 日常增强套件 | `essentials` | `safe` | `elevated`（Tier 1，含 `ipc:transform` / `window:control`） | 直链跳转（拒绝 SMB UNC）、窗口置顶、防 XSS Markdown、界面精简、演示隐私模式、静默更新提示 |
| `y7nt-anti-recall` | 防撤回 | `privacy` | `safe` | `elevated`（Tier 1，含 `ipc:transform`） | 仅本地有界 LRU 防撤回缓存、灰条撤回兼容、深浅色自适应与可搜索历史记录 |
| `y7nt-style-studio` | 样式工坊 | `theme` | `safe` | `safe`（Tier 0 标准权限，无需额外授权） | 字体、字号、圆角、强调色、本地 `local:///` 壁纸、热重载加固 CSS 片段与卸载自动清理 |
| `y7nt-devtools` | 调试与性能面板 | `devtools` | `safe` | `safe`（Tier 0 标准权限，无需额外授权） | 按需定向 IPC 抓包、宿主 `y7nt:perf` 性能瀑布流与强制深度脱敏诊断导出 |
| `y7nt-utilities` | 效率工具箱 | `utility` | `safe` | `elevated`（Tier 1，含 `network:external`） | 本地二维码识别、默认关闭的按需划词翻译与安全原子快捷保存（含符号链接防护） |

> 权限等级以 `manifest.json` 实际声明的权限集合和 `scripts/build.mjs` 自动推导结果为准。Y7NT 设置面板默认**不给**普通插件或第三方 LLQQNT v4 插件贴绿色「安全」背书徽标；仅在需要额外权限或检测到风险时显示对应提示。

## `y7nt-bot-onebot11` 快速对接与 QQNT `9.9.33` 加固亮点

- **框架对接指南（NoneBot2 / Koishi / AstrBot）：** 请参阅主仓库文档 **[OneBot v11 快速对接指南](https://github.com/psenY/Y7NT/blob/main/docs/onebot-v11-quickstart.md)**。
- **QQNT `9.9.33` 兼容性与安全加固（`v1.0.0`）：**
  - `get_friend_list` 优先调用 1 参数 `getBuddyList([noCache])`，在缺少列表键或参数数量不匹配时自动回退至 3 参数 `getBuddyListV2([noCache, 0, ""])`；
  - 接入 `UixConvert` 异步 `resolveUid` / `resolveUin` 并缓存至 `PeerIdCache`，`onLogout` 时自动清空防止跨账号残留；
  - `callServiceAsync` 严格校验原生 `{ result: nonZero }` 返回值；`delete_msg` / `get_msg` / `get_forward_msg` 无法解析会话时返回 `1404`；
  - 撤回事件兼容 `grayTipElement.revokeElement` 与 `msgType === 5 && subMsgType === 12`；
  - 强化 WS 监听清理、反向 WS `bufferedAmount` 背压保护、空 `accessToken` 启动警告与根 `POST` 缺失 `action` 返回 HTTP `400`。

## 下载与访问方式（镜像加速与校验）

所有官方插件均可在 Y7NT 设置面板 **`插件商店`** 或命令行中安装，并支持以下访问方式：

| 预设名称 | 前缀 / 参数 | 说明 |
| --- | --- | --- |
| **直连 GitHub** | `--mirror direct`（无前缀） | 默认直连 `github.com` / `raw.githubusercontent.com` |
| **`gh-proxy`** | `--mirror gh-proxy`（`https://gh-proxy.com/`） | 国内常用 GitHub 下载加速代理 |
| **`ghfast`** | `--mirror ghfast`（`https://ghfast.top/`） | 备选加速代理 |
| **`ghproxy.net`** | `--mirror ghproxy-net`（`https://ghproxy.net/`） | 备选加速代理 |
| **自定义镜像前缀** | `--mirror https://your-mirror.example/` | 仅接受 `https://` 协议前缀（本地测试允许 loopback `http://`） |

命令行安装示例：

```bash
# 直连 GitHub（失败时默认自动按序回退至加速镜像）
y7nt plugin install official/y7nt-essentials --mirror direct

# 使用 gh-proxy / ghfast / ghproxy-net 加速
y7nt plugin install official/y7nt-bot-onebot11 --mirror gh-proxy
y7nt plugin install official/y7nt-essentials --mirror ghfast
y7nt plugin install official/y7nt-essentials --mirror ghproxy-net

# 使用自定义 HTTPS 镜像前缀
y7nt plugin install official/y7nt-essentials --mirror https://your-mirror.example/
```

**强制 SHA-256 校验（Fail-Closed）：** 镜像仅用于传输加速，Y7NT 在解包前会强制比对 [`registry.json`](./registry.json) 中固定的 `sha256` 与实际 ZIP 字节摘要。任何校验不匹配或哈希缺失都会立即中止并报错，**绝不会回退或跳过校验**。

## 分级权限模型

Y7NT 对 Manifest vNext 插件执行 3 级权限模型：

- **`safe`（Tier 0 标准权限，无需额外授权）：** 仅涉及 `fs:plugin-data`、`storage:global`、`window:observe`、`preload:register`、`scheme:register`、`ipc:observe`。
- **`elevated`（Tier 1 扩展权限）：** 涉及 `ipc:transform`、`window:control`、`network:external`、`router:http`、`router:ws`、`storage:account` 或未知自定义权限，需用户显式授权。
- **`kernel`（Tier 2 内核权限）：** 涉及原生 `wrapper.node` 能力（`native:read`、`native:listener`、`native:service`）或 `securityProfile: "bot"`，启用前需明确确认风险。

完整威胁模型与 `bot` 模式隔离边界见 [`SECURITY.md`](./SECURITY.md)。

## 本地开发、构建与校验

本仓库在 [`shared/y7nt-types.ts`](./shared/y7nt-types.ts) 中镜像了 `@y7nt/sdk` 的结构化类型定义，无需从 npm 拉取 `@y7nt/sdk` 即可独立完成类型检查、打包与测试。

```bash
npm ci
npm run typecheck
npm run build
npm test
npm run verify:registry
```

`scripts/build.mjs` 会自动发现 `plugins/*/manifest.json`，使用 `esbuild` 打包 `src/{main,renderer,index}.ts`（零预加载架构已移除 `preload` 入口），通过纯 Node [`scripts/zip.mjs`](./scripts/zip.mjs) 生成确定性 STORE 模式 ZIP 至 `release-assets/<id>-<version>.zip`，输出 `release-assets/checksums.txt`，并生成根 [`registry.json`](./registry.json)（`schemaVersion: 1`，默认发布标签动态读取根 `package.json` 的 `v${version}`）。

如需手动指定 `releaseBaseUrl` 标签或本地热重载调试：

```bash
node scripts/build.mjs --release-tag v1.1.0

# 使用 Y7NT CLI 监听本地插件产物变更并防抖热重载
y7nt dev --watch ./plugins/y7nt-essentials --profile <dir> --debounce-ms 250
y7nt plugin reload y7nt-essentials --profile <dir> --json
```

## CI、发布与贡献

- **CI (`.github/workflows/ci.yml`)：** `ubuntu-latest` / `windows-latest` × Node `22` / `24` 四任务矩阵，执行 `npm ci`、`npm run typecheck`、`npm run build`、`npm test` 与 `npm run verify:registry`。
- **Release (`.github/workflows/release.yml`)：** 推送 `v*` 标签后自动生成确定性 ZIP 归档、校验 `registry.json` 摘要，并将 `release-assets/*.zip` 与 `release-assets/checksums.txt` 上传至 GitHub Release。
- **参与贡献：** 请参阅 [`CONTRIBUTING.md`](./CONTRIBUTING.md) 与 [`CHANGELOG.md`](./CHANGELOG.md)。

## 许可证

[MIT](./LICENSE) © 2026 psenY
