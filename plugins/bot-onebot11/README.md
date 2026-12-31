# OneBot v11 (`y7nt-bot-onebot11`)

官方仓库首选 **OneBot v11** 协议插件（MIT 洁净室实现，零外部运行时依赖，支持 Windows / Linux / macOS，兼容 `gui` 与 `headless` 模式）。

## 安装方式

```bash
# 直连 GitHub
y7nt plugin install official/y7nt-bot-onebot11 --mirror direct

# 使用 gh-proxy 加速
y7nt plugin install official/y7nt-bot-onebot11 --mirror gh-proxy

# 其他备选加速镜像
y7nt plugin install official/y7nt-bot-onebot11 --mirror ghfast
y7nt plugin install official/y7nt-bot-onebot11 --mirror ghproxy-net
```

> 镜像仅用于传输加速，安装器会在解包前强制校验 `registry.json` 中的 SHA-256 摘要，校验失败立即中止。

## 权限声明

- `securityProfile`: `"bot"`
- 推导权限等级 (`tier`): **`kernel`**（Tier 2，启用前需明确确认风险）
- `category`: `"bot"`
- 替代旧版插件：`OneBotApi-JS`
- 声明权限：`native:read`、`native:listener`、`native:service`、`router:http`、`router:ws`、`network:external`、`storage:account`

## 支持的传输方式

插件通过 Y7NT 宿主路由器挂载（使用 `{ auth: false }` 由插件自行校验 `accessToken`），实际挂载路径示例：

| 传输方式 | 宿主挂载路径 / 配置项 | 鉴权方式 |
| --- | --- | --- |
| **HTTP API** | `GET/POST /plugins/y7nt-bot-onebot11/api/onebot/v11/:action`、`POST /plugins/y7nt-bot-onebot11/api/onebot/v11` | `Authorization: Bearer <token>` 或 `?access_token=<token>`（SHA-256 + `timingSafeEqual`） |
| **正向 WebSocket** | `/ws/plugins/y7nt-bot-onebot11/ws`（通过 `ctx.router.ws`） | `Authorization: Bearer <token>` 或 `?access_token=<token>`；含慢消费者 `bufferedAmount` 保护 |
| **反向 WebSocket** | `reverseWsUrls`（Node 22+ 内置 `WebSocket`） | `X-Self-ID`、`X-Client-Role: Universal`、`Authorization: Bearer <token>`，指数退避 + 抖动重连 |
| **HTTP POST Webhook** | `webhookUrls` + `webhookSecret` | `X-Signature: sha1=<hex>`（HMAC-SHA1），超时取消与有界并发重试 |

## 配置项 (`configSchema`)

- `enableHttp`（`boolean`，默认 `true`）：启用 HTTP API。
- `enableWs`（`boolean`，默认 `true`）：启用正向 WebSocket。
- `reverseWsUrls`（`string[]`，默认 `[]`）：反向 WebSocket 地址列表。
- `accessToken`（`string`，密钥，默认 `""`）：访问令牌（留空时仅建议在本地回环环境下使用）。
- `heartbeatIntervalMs`（`integer`，默认 `30000`，范围 `0..300000`）：`meta_event` 心跳间隔，`0` 关闭（基于链式 `unref()` `setTimeout`）。
- `messageFormat`（`"array" | "string"`，默认 `"array"`）：事件上报消息格式（消息段数组或 CQ 码字符串）。
- `webhookUrls`（`string[]`，默认 `[]`）：HTTP POST 事件上报地址列表。
- `webhookSecret`（`string`，密钥，默认 `""`）：Webhook HMAC-SHA1 签名密钥。

## 框架接入示例

### 1. NoneBot2 (`nonebot-adapter-onebot` v11)

在 `.env.prod` 中配置反向 WebSocket：

```env
DRIVER=~fastapi
ONEBOT_ACCESS_TOKEN=your-secret-token
```

在 Y7NT 插件配置中填写：

```json
{
  "reverseWsUrls": ["ws://127.0.0.1:8080/onebot/v11/ws"],
  "accessToken": "your-secret-token",
  "messageFormat": "array"
}
```

### 2. Koishi (`@koishijs/plugin-adapter-onebot`)

推荐使用反向 WebSocket（`ws-reverse`）：

```yaml
plugins:
  adapter-onebot:
    protocol: ws-reverse
    path: /onebot
    token: your-secret-token
```

对应 Y7NT 插件配置：

```json
{
  "reverseWsUrls": ["ws://127.0.0.1:5140/onebot"],
  "accessToken": "your-secret-token"
}
```

### 3. AstrBot

在 AstrBot 管理面板新增 **QQ 个人号 (aiocqhttp / OneBot v11)** 适配器：

- 反向 WebSocket 主机：`127.0.0.1`
- 端口：`6199`
- Token：`your-secret-token`

对应 Y7NT 插件配置：

```json
{
  "reverseWsUrls": ["ws://127.0.0.1:6199/ws"],
  "accessToken": "your-secret-token"
}
```

## 已实现的 40 个 Action

- **基础信息**：`get_login_info`, `get_status`, `get_version_info`, `can_send_image`, `can_send_record`, `clean_cache`
- **消息**：`send_private_msg`, `send_group_msg`, `send_msg`, `delete_msg`, `get_msg`, `get_forward_msg`, `get_group_msg_history`, `mark_msg_as_read`
- **群管理**：`set_group_kick`, `set_group_ban`, `set_group_whole_ban`, `set_group_admin`, `set_group_card`, `set_group_name`, `set_group_leave`, `set_group_special_title`
- **请求处理**：`set_friend_add_request`, `set_group_add_request`
- **好友与群信息**：`send_like`, `get_stranger_info`, `get_friend_list`, `delete_friend`, `get_group_info`, `get_group_list`, `get_group_member_info`, `get_group_member_list`
- **精华与文件**：`get_essence_msg_list`, `set_essence_msg`, `delete_essence_msg`, `get_group_root_files`, `get_group_files_by_folder`, `upload_group_file`
- **互动**：`send_group_poke`, `send_friend_poke`

## 已支持的事件

- `message`：`private`、`group`
- `notice`：`group_recall`、`friend_recall`、`group_ban`、`group_admin`、`group_increase`、`group_decrease`、`notify/poke`、`group_upload`、`friend_add`
- `request`：`friend`、`group`
- `meta_event`：`lifecycle/connect`、`lifecycle/disable`、`heartbeat`

> 原生事件订阅仅绑定规范内核服务名（`NodeIKernelMsgService`、`NodeIKernelGroupService`、`NodeIKernelBuddyService`），避免别名重复订阅造成双重触发。

## 许可证

[MIT](../../LICENSE)
