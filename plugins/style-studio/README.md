# 样式工坊 (`y7nt-style-studio`)

官方仓库 **Tier 0 标准权限** CSS 片段、主题变量与本地壁纸定制插件，适用于 [Y7NT](https://github.com/psenY/Y7NT)（`manifestVersion: 2`、`MIT`、零外部运行时依赖）。

## 安装方式

```bash
# 直连 GitHub
y7nt plugin install official/y7nt-style-studio --mirror direct

# 使用 gh-proxy 加速
y7nt plugin install official/y7nt-style-studio --mirror gh-proxy

# 其他备选加速镜像
y7nt plugin install official/y7nt-style-studio --mirror ghfast
y7nt plugin install official/y7nt-style-studio --mirror ghproxy-net
```

> 镜像仅用于传输加速，安装器会在解包前强制校验 `registry.json` 中的 SHA-256 摘要，校验失败立即中止。

## 权限声明

- `securityProfile`: `"safe"`
- 推导权限等级 (`tier`): **`safe`**（Tier 0 标准权限，无需额外提权审批）
- 声明权限：`["fs:plugin-data", "window:observe"]`
- 替代旧版插件：`transitio`、`background_plugin`、`telegram_theme`、`mspring_theme`

## 核心特性

- **声明式主题控制**：通过安全 CSS 自定义属性（`<style data-y7nt-style="y7nt-style-studio:vars">`）调整字体家族、基准字号（`10–28px`）、聊天气泡圆角（`0–28px`）与强调色。
- **仅限本地壁纸层**：严格校验 `local:///` 位图壁纸路径（`.png`、`.jpg`、`.jpeg`、`.webp`、`.gif`、`.bmp`、`.avif`），支持不透明度调节（`0–1`）。拒绝 `http:`、`https:`、`ftp:`、`data:`、`javascript:`、`vbscript:`、`.svg`、UNC 路径、路径穿越（`..`）及 CSS 注入载荷。
- **CSS 片段热重载**：将 `.css` 片段放入 `<pluginData>/snippets/` 或直接在面板内管理；采用防抖 `fs.watch`（`unref` 的 `setTimeout`，零 `setInterval`）、原子临时文件重命名、顺序启停、路径穿越/符号链接逃逸校验与单文件 `512 KB` 上限。
- **防 XSS 界面**：全程使用原生 DOM API 与 `textContent`（零 `innerHTML`），适配 QQNT 深浅主题变量。
- **一键紧急重置**：按下 **`Ctrl+Shift+R`**（macOS 为 `Cmd+Shift+R`），或调用 IPC `y7nt-style-studio:resetStyles`，立即清除全部注入样式并恢复默认设置。

## 配置项 (`configSchema`)

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `fontFamily` | `string` | `""` | 字体家族回退链（最长 `256` 字符，严格净化） |
| `fontSizePx` | `integer` | `14` | 基准字号（`10` – `28` px） |
| `bubbleRadiusPx` | `integer` | `10` | 气泡圆角（`0` – `28` px） |
| `accentColor` | `string` | `""` | 强调色（hex / 标准色名 / `rgb` / `hsl` / `oklch`） |
| `wallpaperPath` | `string` | `""` | 本地壁纸路径或 `local:///` URL |
| `wallpaperOpacity` | `number` | `0.15` | 壁纸不透明度（`0` – `1`） |
| `enabledSnippets` | `string` | `""` | 按顺序逗号分隔的 `.css` 片段文件名 |

## 本地测试

```bash
npm run typecheck
node --test plugins/style-studio/test/style-studio.test.mjs
```

## 许可证

[MIT](../../LICENSE)
