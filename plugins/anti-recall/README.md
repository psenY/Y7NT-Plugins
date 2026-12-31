# 防撤回 (`y7nt-anti-recall`)

官方仓库仅本地防撤回插件，适用于 [Y7NT](https://github.com/psenY/Y7NT)（`manifestVersion: 2`、`MIT`、零外部运行时依赖）。

## 安装方式

```bash
# 直连 GitHub
y7nt plugin install official/y7nt-anti-recall --mirror direct

# 使用 gh-proxy 加速
y7nt plugin install official/y7nt-anti-recall --mirror gh-proxy

# 其他备选加速镜像或自定义前缀
y7nt plugin install official/y7nt-anti-recall --mirror ghfast
y7nt plugin install official/y7nt-anti-recall --mirror ghproxy-net
```

> 镜像仅用于传输加速，Y7NT 安装器会在解包前强制校验 `registry.json` 中的 SHA-256 摘要，校验失败立即中止。

## 核心特性

- **有界 O(1) LRU 缓存**：基于 JavaScript `Map` 插入顺序实现 O(1) 命中提升与超限淘汰（默认 `2000` 条，可配置 `100`–`20000`）。
- **零轮询 TTL 过期**：不使用 `setInterval`，在读写路径结合最小时间戳守卫惰性清理过期消息与撤回记录（默认 `72` 小时）。
- **精准入站拦截**：仅监听定向入站通道（含 Electron 40 的 `RM_IPCFROM_MAIN2` / `RM_IPCFROM_MAIN1` 及兼容通道），严格白名单匹配 `nodeIKernelMsgListener/onRecvMsg`、`onRecvActiveMsg`、`onMsgInfoListUpdate`、`onRecvRecallMsg`。绝不使用 `"*"` 通配符监听，绝不修改 `direction: "up"` 出站包。
- **会话排除列表**：支持通过 `excludedPeers`（逗号/分号/换行分隔 `peerUid`、群号或 QQ 号）跳过缓存、撤回记录与角标注入。
- **可选防抖原子本地持久化**：`persistLocally` 默认关闭（纯内存模式）。启用后使用 `unref()` 防抖 `setTimeout` + 临时文件 `rename` 原子写入插件数据目录，停用时自动刷盘；`clearHistory()` 会同步清空内存并删除磁盘文件。
- **防 XSS 界面**：撤回角标与可搜索撤回记录弹窗完全使用 `document.createElement` + `textContent` 构建，支持 `Esc` 关闭与实时筛选。
- **零外部运行时依赖**：仅使用 Node.js 22+ 标准库与 Web DOM API。

## 权限声明

- `securityProfile`: `"safe"`
- 推导权限等级 (`tier`): **`elevated`**（因声明 `ipc:transform`）
- `category`: `"privacy"`
- 替代旧版插件：`anti_recall`

| 权限 | 用途 |
| --- | --- |
| `ipc:observe` | 只读观察入站消息并写入有界内存缓存 |
| `ipc:transform` | 仅在检测到非排除会话的入站撤回更新时，保留原文预览并注入灰色角标元数据 |
| `fs:plugin-data` | 可选：将撤回记录原子持久化到插件专属数据目录 |

## 配置项 (`configSchema`)

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 启停防撤回；关闭时立即注销全部 IPC 监听器 |
| `maxCachedMessages` | `integer` | `2000` | 最大缓存消息数（`100` – `20000`） |
| `retentionHours` | `integer` | `72` | 保留时长（小时，`1` – `720`） |
| `persistLocally` | `boolean` | `false` | 是否原子持久化撤回记录到本地 JSON |
| `excludedPeers` | `string` | `""` | 逗号/换行分隔的排除会话 ID |
| `badgeText` | `string` | `"已撤回"` | 灰色撤回角标文字（`1` – `32` 字符） |

## 安全边界

- 仅监听入站 (`direction: "down"`) 定向通道，**零 `"*"` 通配符**。
- **零 `sendSync`**、**零 `setInterval(`**、**零 `XMLHttpRequest`**、**零 `innerHTML` / `outerHTML`**。
- 默认纯内存运行，启用本地持久化时也仅写入插件隔离目录 `recall-history.json`。

## 本地测试

```bash
node --test plugins/anti-recall/test/anti-recall.test.mjs
```

## 许可证

[MIT](../../LICENSE) © 2026 psenY
