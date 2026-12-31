# Y7NT Essentials (`y7nt-essentials`)

官方 Manifest vNext 安全 GUI 日常增强套件，整合常见桌面增强能力，**零外部运行时依赖**、MIT 开源、跨平台（Windows / Linux / macOS）。

> **核心不变量：未启用的子功能 = 0 监听器、0 观察器、0 `<style>` 注入、0 额外开销。**

## 替代的旧版插件

`lite_tools` · `directly_jump` · `window_on_top` · `kill-update` · `markdown_it` · `DemoMode`

## 功能与配置项 (`configSchema`)

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `directLink` | `true` | 解析 QQ 重定向链接（`c.pc.qq.com` / `c.gj.qq.com` 的 `pfurl`/`url`/`target` 参数），仅放行 `http:`/`https:`，拒绝 `javascript:`、`file:`、`data:` 等危险协议。 |
| `customBrowserPath` | `""` | 可选浏览器可执行文件绝对路径。使用 `execFile(..., { shell: false })` 安全启动，绝不进行 shell 字符串拼接。留空使用系统默认浏览器。 |
| `windowOnTop` | `true` | 安全切换当前窗口置顶状态，跟踪每个窗口状态并在销毁/停用时自动清理。 |
| `markdownRender` | `true` | 零依赖、防 XSS 的 Markdown 渲染（标题、粗体/斜体/删除线、行内代码、带复制按钮的代码块、安全外链 `rel="noopener noreferrer"`、列表、引用）。仅在启用时对消息容器挂载 `MutationObserver`，全程使用 `createElement` + `textContent`。 |
| `uiDeclutter` | `false` | 纯 CSS 隐藏侧边栏冗余角标与干扰横幅。 |
| `demoPrivacyMode` | `false` | 演示隐私模式：模糊头像与昵称，支持 `Ctrl+Shift+P`（macOS 支持 `Cmd+Shift+P`）快速切换。 |
| `quietUpdate` | `true` | 仅通过定向 IPC 过滤抑制本地自动更新弹窗提示（零二进制修改、零通配符 `"*"` 拦截、不影响用户手动操作）。 |

## 安全边界

- **Manifest vNext**: `manifestVersion: 2`, `securityProfile: "safe"`, `mode: ["gui"]`
- **最小权限**: `ipc:observe`, `ipc:transform`, `window:observe`, `window:control`, `fs:plugin-data`
- **禁用 API**: 无 `sendSync`、无 `setInterval(`、无 `XMLHttpRequest`、无 `innerHTML`、无通配符 IPC
- **生命周期**: 全部监听/观察/样式统一通过 `ctx.effect` 与 LIFO 清理函数回收

## 测试

```bash
npm test
```

## License

MIT © 2026 psenY
