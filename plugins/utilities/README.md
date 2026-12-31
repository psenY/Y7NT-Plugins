# 效率工具箱 (`y7nt-utilities`)

官方仓库按需触发的轻量化效率工具插件（Manifest vNext，`manifestVersion: 2`、`MIT`、零外部运行时依赖、零后台任务）。

替代旧版插件：`qr_code`、`deepl_plugin`、`translate`。

## 安装方式

```bash
# 直连 GitHub
y7nt plugin install official/y7nt-utilities --mirror direct

# 使用 gh-proxy 加速
y7nt plugin install official/y7nt-utilities --mirror gh-proxy

# 其他备选加速镜像
y7nt plugin install official/y7nt-utilities --mirror ghfast
y7nt plugin install official/y7nt-utilities --mirror ghproxy-net
```

> 镜像仅用于传输加速，安装器会在解包前强制校验 `registry.json` 中的 SHA-256 摘要，校验失败立即中止。

## 核心功能

1. **本地二维码识别**（`enableQrDecode`，默认 `true`）
   - 使用 Chromium 144 / Electron 40 原生 `BarcodeDetector({ formats: ["qr_code"] })`。
   - **100% 本地离线**：零网络上传；运行环境不支持时优雅提示。
   - 打开解析链接前严格校验 `http:` / `https:`，拒绝 `javascript:`、`data:`、`file:`、`vbscript:`、`ftp:` 等危险协议。

2. **按需划词翻译**（`enableTranslate`，默认 `false`）
   - **默认关闭**：用户显式开启前不注册翻译 IPC 处理器、零网络请求。
   - 支持 `openai-compatible`、`deepl` 与 `custom` 接口，选中文字后点击浮窗按需触发。
   - 强制要求 `https:` 远端地址（本地测试仅放行 `127.0.0.1`、`localhost`、`[::1]`）。
   - 使用 `AbortController` 实现 `15 s` 超时控制，限制响应体上限 `1 MiB`，非 2xx 或超限时立即取消流。
   - `translateApiKey` 仅驻留主进程内存，永不下发渲染进程或写入日志。

3. **快捷安全保存**（`enableQuickSave`，默认 `true`）
   - 仅保存图片/表情包至插件隔离目录 `dataDir/saved/`。
   - 跨平台 Windows + POSIX 文件名净化（去除路径穿越/`..`/NUL/控制字符，转义 `CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9` 等保留设备名）。
   - 严格扩展名白名单（`.png`、`.jpg`、`.jpeg`、`.gif`、`.webp`、`.bmp`、`.avif`、`.ico`）。
   - 采用临时文件（`wx`，`0o600`）+ 原子 `rename` 写入，拒绝符号链接目标，单文件上限 `20 MiB`。

## 权限声明

- `securityProfile`: `"safe"`
- 声明权限：`["window:observe", "network:external", "fs:plugin-data"]`
- 推导权限等级 (`tier`): **`elevated`**（因按需划词翻译功能声明 `network:external`）

## 配置项 (`configSchema`)

| 配置项 | 类型 | 默认值 | 密钥 | 说明 |
| --- | --- | --- | --- | --- |
| `enableQrDecode` | `boolean` | `true` | 否 | 右键图片本地 `BarcodeDetector` 二维码识别 |
| `enableTranslate` | `boolean` | `false` | 否 | 默认关闭的按需划词翻译 |
| `translateProvider` | `enum` | `"openai-compatible"` | 否 | `openai-compatible`、`deepl` 或 `custom` |
| `translateEndpoint` | `string` | `""` | 否 | HTTPS 翻译接口地址（本地允许 loopback `http://`） |
| `translateApiKey` | `string` | `""` | **是** | 仅主进程保存的 API 密钥 |
| `translateModel` | `string` | `"gpt-4o-mini"` | 否 | `openai-compatible` / `custom` 使用的模型名 |
| `targetLang` | `string` | `"zh-CN"` | 否 | 默认目标语言代码 |
| `enableQuickSave` | `boolean` | `true` | 否 | 原子安全快捷保存至插件数据目录 |

## 本地测试

```bash
npm run typecheck
node --test plugins/utilities/test/utilities.test.mjs
```

## 许可证

[MIT](../../LICENSE) © 2026 psenY
