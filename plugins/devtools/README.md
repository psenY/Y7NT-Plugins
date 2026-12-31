# 调试与性能面板 (`y7nt-devtools`)

官方仓库 **Tier 0 标准权限** 调试与性能分析插件，适用于 [Y7NT](https://github.com/psenY/Y7NT)（`manifestVersion: 2`、`MIT`、零外部运行时依赖）。

## 安装方式

```bash
# 直连 GitHub
y7nt plugin install official/y7nt-devtools --mirror direct

# 使用 gh-proxy 加速
y7nt plugin install official/y7nt-devtools --mirror gh-proxy

# 其他备选加速镜像
y7nt plugin install official/y7nt-devtools --mirror ghfast
y7nt plugin install official/y7nt-devtools --mirror ghproxy-net
```

> 镜像仅用于传输加速，安装器会在解包前强制校验 `registry.json` 中的 SHA-256 摘要，校验失败立即中止。

## 权限声明

- `securityProfile`: `"safe"`
- 推导权限等级 (`tier`): **`safe`**（Tier 0 标准权限，无需额外提权审批）
- 声明权限：`["ipc:observe", "window:observe", "fs:plugin-data"]`
- 替代旧版插件：`chii_devtools`、`ll-perf-probe`

## 核心特性

- **未打开面板 = 零监听器**：启动时挂载 **0** 个 `ipc.observe` 监听器，面板关闭期间始终保持 0 监听；关闭或停用时立即解除全部监听。
- **按需定向 IPC 抓包**：要求填写明确的通道名、通道前缀或 `cmdName` 过滤条件（默认拒绝空条件与通配符 `*`）；使用 O(1) 有界环形缓冲区 `RingBuffer`，上限由 `maxEntries`（`50`–`5000`）控制。
- **深度敏感信息脱敏**：入库与导出前递归脱敏 `Bearer` Token、`Basic` 鉴权、JWT、`Authorization` / `Cookie` / `Set-Cookie` 请求头、URL 查询参数以及 `token` / `secret` / `password` / `uin` / `uid` / `account` 字段；安全处理循环引用、`Map`、`Set`、`Error`、`BigInt` 与二进制视图。
- **按需性能瀑布流**：手动刷新时读取宿主事件循环延迟分位数（`p50 / p95 / max`）与插件耗时统计，零后台轮询；提供单次有界 `monitorEventLoopDelay` 采样，结束后在 `finally` 中立即禁用。
- **强制脱敏诊断导出**：导出原子 JSON 文件至 `<pluginData>/exports/y7nt-devtools-diag-<timestamp>.json`。即使实时视图关闭了 `redactSecrets`，导出文件仍**强制执行脱敏**且忽略窗口 URL。
- **防 XSS 自适应界面**：完全使用 `createElement` + `textContent` 构建（零 `innerHTML`），兼容 QQNT 深浅主题变量，支持 `Esc` 清空过滤词。

## 配置项 (`configSchema`)

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `maxEntries` | `integer` | `500` | 环形缓冲区上限（`50` – `5000`） |
| `redactSecrets` | `boolean` | `true` | 实时查看时是否脱敏（诊断导出始终强制脱敏） |
| `defaultChannelFilter` | `string` | `""` | 默认通道过滤词（最长 `256` 字符） |

## 本地测试

```bash
npm run typecheck
node --test plugins/devtools/test/devtools.test.mjs
```

## 许可证

[MIT](../../LICENSE)
