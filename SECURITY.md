# 安全策略

## 三级权限模型

官方插件仓库中的每个插件都必须在 `manifest.json` 中声明最小权限集合，Y7NT 宿主按以下三级分类管理：

| 等级 | 标识 | 典型权限 | 审批策略 |
| --- | --- | --- | --- |
| Tier 0 | `safe`（标准权限） | `fs:plugin-data`、`storage:global`、`window:observe`、`preload:register`、`scheme:register`、`ipc:observe` | 无需额外提权审批即可启用 |
| Tier 1 | `elevated`（增强权限） | `ipc:transform`、`window:control`、`network:external`、`router:http`、`router:ws`、`storage:account`（及未知自定义权限） | 必须经过用户显式授权 |
| Tier 2 | `kernel`（内核权限） | `native:read`、`native:listener`、`native:service`（或 `securityProfile: "bot"`） | 必须勾选风险确认后方可启用 |

若插件升级引入了原有授权记录未覆盖的新权限，Y7NT 会将其标记为待重新审批状态，用户确认前不会授予新增能力。

## SHA-256 归档校验底线

- 所有发布包均由 [`scripts/zip.mjs`](./scripts/zip.mjs) 通过纯 Node 确定性打包生成（压缩方式 `0` / STORE、按 UTF-8 路径排序、固定 DOS 时间戳 `1980-01-01 00:00:00`、统一文件权限 `0644`）。
- 同一版本在 Windows 与 Linux 上构建出的 ZIP 归档具有完全一致的 SHA-256 摘要。
- [`registry.json`](./registry.json) 的每个条目都固定记录 `sha256` 与 `sizeBytes`；`scripts/verify-registry.mjs` 与 Y7NT 宿主安装器在解包前均执行严格核对，**任意不一致都会立即拒绝安装**。
- 镜像加速预设（直连 GitHub `direct`、`gh-proxy`、`ghfast`、`ghproxy.net` 或自定义 `https://` 前缀）**仅负责传输加速**；遇 SHA-256 校验失败时**绝不自动切换镜像或降级跳过校验**。
- 每个 GitHub Release 均附带 `release-assets/checksums.txt` 供用户独立校验。

## OneBot v11 `bot` 模式安全边界

`y7nt-bot-onebot11` 运行在 `bot` 安全档位（Tier 2 `kernel`），并遵循以下隔离边界：

- **默认仅监听回环地址**：HTTP 与 WebSocket 路由通过 Y7NT 宿主路由器默认绑定在 `127.0.0.1`。
- **强制鉴权校验**：支持通过 `accessToken`（SHA-256 + `timingSafeEqual`）与 Webhook HMAC-SHA1 签名校验，严禁硬编码或打印任何密钥与令牌。
- **来源标记防回环**：Bot 发起的出站操作携带 `origin: "bot"` 标记，事件订阅自动忽略自身来源，避免自激回环。
- **按账号隔离**：账号状态通过 `ctx.isolate(accountId, uid)` 隔离，登出时自动销毁回收。
- **禁止原生二进制产物**：仓库内禁止出现任何 `.dll`、`.exe`、`.node`、`.so`、`.dylib` 或 `.asar` 文件。

## 供应链与合规保障

每次提交与 CI 都会通过 `npm test` 强制验证以下不变量：

- 根仓库及全部插件 `package.json` **零外部运行时 `dependencies`**。
- 仅允许 MIT 等宽松许可证，严禁 `GPL` / `AGPL` / `LGPL` 依赖。
- 插件源码中严禁出现 `sendSync`、`setInterval(`、`XMLHttpRequest`。
- 全部插件均具备合法的 Manifest vNext（`manifestVersion: 2`）描述文件。

## 漏洞报告

如在官方插件仓库的代码或构建/索引链路中发现安全问题，请勿公开提交 Issue，请通过 [GitHub Security Advisories](https://github.com/psenY/Y7NT-Plugins/security/advisories/new) 私密报告。
