# 日常增强套件 (`y7nt-essentials`)

官方仓库 Manifest vNext GUI 日常增强套件，整合常见桌面效率能力，**零外部运行时依赖**、MIT 开源、跨平台（Windows / Linux / macOS）。

> **核心不变量：未启用的子功能 = 0 监听器、0 观察器、0 `<style>` 注入、0 额外开销。**

## 安装方式

```bash
# 直连 GitHub
y7nt plugin install official/y7nt-essentials --mirror direct

# 使用 gh-proxy 加速
y7nt plugin install official/y7nt-essentials --mirror gh-proxy

# 其他备选加速镜像
y7nt plugin install official/y7nt-essentials --mirror ghfast
y7nt plugin install official/y7nt-essentials --mirror ghproxy-net
```

> 镜像仅用于传输加速，安装器会在解包前强制校验 `registry.json` 中的 SHA-256 摘要，校验失败立即中止。

## 替代的旧版插件

`lite_tools` · `directly_jump` · `window_on_top` · `kill-update` · `markdown_it` · `DemoMode`

## 功能与配置项 (`configSchema`)

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `directLink` | `true` | 解析 QQ 重定向链接（`c.pc.qq.com` / `c.gj.qq.com` 的 `pfurl`/`url`/`target` 参数），仅放行 `http:`/`https:`，拒绝 `javascript:`、`file:`、`data:` 等危险协议。 |
| `customBrowserPath` | `""` | 可选浏览器可执行文件绝对路径，使用 `execFile(..., { shell: false })` 安全启动，留空使用系统默认浏览器。 |
| `windowOnTop` | `true` | 安全切换当前窗口置顶状态，跟踪每个窗口状态并在销毁/停用时自动清理。 |
| `markdownRender` | `true` | 零依赖、防 XSS 的 Markdown 渲染（标题、粗体/斜体/删除线、行内代码、带复制按钮的代码块、安全外链 `rel="noopener noreferrer"`、列表、引用），全程使用 `createElement` + `textContent`。 |
| `uiDeclutter` | `false` | 纯 CSS 隐藏侧边栏冗余角标与干扰横幅。 |
| `demoPrivacyMode` | `false` | 演示隐私模式：模糊头像与昵称，支持 `Ctrl+Shift+P`（macOS 支持 `Cmd+Shift+P`）快速切换。 |
| `quietUpdate` | `true` | 仅通过定向 IPC 过滤抑制本地自动更新弹窗提示（零二进制修改、零通配符拦截、不影响用户手动操作）。 |

## 权限声明与安全边界

- `manifestVersion: 2`，`securityProfile: "safe"`，`mode: ["gui"]`
- 推导权限等级 (`tier`): **`elevated`**（因声明 `ipc:transform`、`window:control`）
- 最小权限：`ipc:observe`、`ipc:transform`、`window:observe`、`window:control`、`fs:plugin-data`
- 禁用 API：无 `sendSync`、无 `setInterval(`、无 `XMLHttpRequest`、无 `innerHTML`、无通配符 IPC
- 生命周期：全部监听/观察/样式统一通过 `ctx.effect` 与 LIFO 清理函数回收

## 本地测试

```bash
node --test plugins/essentials/test/essentials.test.mjs
```

## 许可证

[MIT](../../LICENSE) © 2026 psenY
