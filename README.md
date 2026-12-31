# Y7NT-Plugins（官方插件仓库）

面向 [Y7NT](https://github.com/psenY/Y7NT) 的官方插件仓库（Manifest vNext，`manifestVersion: 2`）。

本仓库内全部插件均采用 MIT 许可证、**零外部运行时依赖**，禁止使用 `sendSync`、`setInterval(`、`XMLHttpRequest`、`innerHTML` 等高风险遗留 API，并通过纯 Node 确定性打包为 ZIP 归档，附带写入 [`registry.json`](./registry.json) 的 SHA-256 摘要校验。

## 插件清单

| 插件 ID | 名称 | 分类 | `securityProfile` | 实际权限等级 (`tier`) | 简介 |
| --- | --- | --- | --- | --- | --- |
| `y7nt-bot-onebot11` | OneBot v11 | `bot` | `bot` | `kernel`（Tier 2，需确认风险） | 官方仓库首选 OneBot v11 协议插件（HTTP / 正向 WS / 反向 WS / Webhook） |
| `y7nt-essentials` | 日常增强套件 | `essentials` | `safe` | `elevated`（Tier 1，含 `ipc:transform` / `window:control`） | 直链跳转、窗口置顶、防 XSS Markdown、界面精简、演示隐私模式、静默更新提示 |
| `y7nt-anti-recall` | 防撤回 | `privacy` | `safe` | `elevated`（Tier 1，含 `ipc:transform`） | 仅本地有界 LRU 防撤回缓存、TTL 惰性清理、排除列表与可搜索历史记录 |
| `y7nt-style-studio` | 样式工坊 | `theme` | `safe` | `safe`（Tier 0 标准权限） | 字体、字号、圆角、强调色、本地壁纸与热重载 CSS 片段 |
| `y7nt-devtools` | 调试与性能面板 | `devtools` | `safe` | `safe`（Tier 0 标准权限） | 按需定向 IPC 抓包、性能瀑布流与强制脱敏诊断导出 |
| `y7nt-utilities` | 效率工具箱 | `utility` | `safe` | `elevated`（Tier 1，含 `network:external`） | 本地二维码识别、默认关闭的按需划词翻译与安全原子快捷保存 |

> 权限等级说明以 `manifest.json` 实际声明的权限集合和 `scripts/build.mjs` 自动推导结果为准。

## 下载与访问方式（镜像加速与校验）

所有官方插件均可在 Y7NT 设置面板「插件市场」或命令行中安装，并支持以下访问方式：

| 预设名称 | 前缀 / 参数 | 说明 |
| --- | --- | --- |
| 直连 GitHub | `--mirror direct`（无前缀） | 默认直连 `github.com` / `raw.githubusercontent.com` |
| `gh-proxy` | `--mirror gh-proxy`（`https://gh-proxy.com/`） | 国内常用 GitHub 下载加速代理 |
| `ghfast` | `--mirror ghfast`（`https://ghfast.top/`） | 备选加速代理 |
| `ghproxy.net` | `--mirror ghproxy-net`（`https://ghproxy.net/`） | 备选加速代理 |
| 自定义镜像前缀 | `--mirror https://your-mirror.example/` | 仅接受 `https://` 协议前缀（本地测试允许 loopback `http://`） |

命令行安装示例：

```bash
# 直连 GitHub
y7nt plugin install official/y7nt-essentials --mirror direct

# 使用 gh-proxy 加速
y7nt plugin install official/y7nt-essentials --mirror gh-proxy

# 使用 ghfast 或 ghproxy.net 加速
y7nt plugin install official/y7nt-essentials --mirror ghfast
y7nt plugin install official/y7nt-essentials --mirror ghproxy-net

# 使用自定义镜像前缀
y7nt plugin install official/y7nt-essentials --mirror https://your-mirror.example/
```

**强制 SHA-256 校验**：镜像仅用于传输加速，Y7NT 在解包前会强制比对 [`registry.json`](./registry.json) 中固定的 `sha256` 与实际 ZIP 字节摘要。任何校验不匹配都会立即中止并报错，**绝不会回退或跳过校验**。

## 分级权限模型

Y7NT 对 Manifest vNext 插件执行 3 级权限模型：

- **`safe`（Tier 0 标准权限）**：仅涉及 `fs:plugin-data`、`storage:global`、`window:observe`、`preload:register`、`scheme:register`、`ipc:observe`，安装时无需额外提权审批。
- **`elevated`（Tier 1 增强权限）**：涉及 `ipc:transform`、`window:control`、`network:external`、`router:http`、`router:ws`、`storage:account` 或未知自定义权限，需用户显式授权。
- **`kernel`（Tier 2 内核权限）**：涉及原生 `wrapper.node` 能力（`native:read`、`native:listener`、`native:service`）或 `securityProfile: "bot"`，启用前需明确确认风险。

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

`scripts/build.mjs` 会自动发现 `plugins/*/manifest.json`，使用 `esbuild` 打包 `src/{main,preload,renderer,index}.ts`，通过纯 Node [`scripts/zip.mjs`](./scripts/zip.mjs) 生成确定性 STORE 模式 ZIP 至 `release-assets/<id>-<version>.zip`，输出 `release-assets/checksums.txt`，并生成根 [`registry.json`](./registry.json)（`schemaVersion: 1`，包含 `author`、`license`、`homepage`、`tier`、`securityProfile` 与 `sha256`）。

可通过 `--release-tag <tag>`（或环境变量 `RELEASE_TAG`）覆盖 `releaseBaseUrl`：

```bash
node scripts/build.mjs --release-tag v0.2.0
```

## CI 与发布流程

- **CI (`.github/workflows/ci.yml`)**：`ubuntu-latest` / `windows-latest` × Node `22` / `24` 四任务矩阵，执行 `npm ci`、`npm run typecheck`、`npm run build`、`npm test` 与 `npm run verify:registry`。
- **Release (`.github/workflows/release.yml`)**：推送 `v*` 标签后自动生成确定性 ZIP 归档、校验 `registry.json` 摘要，并将 `release-assets/*.zip` 与 `release-assets/checksums.txt` 上传至 GitHub Release。

## 许可证

[MIT](./LICENSE) © 2026 psenY
