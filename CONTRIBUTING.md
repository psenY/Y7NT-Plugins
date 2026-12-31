# 贡献指南

感谢你向 **官方插件仓库**（`psenY/Y7NT-Plugins`）提交问题反馈或代码贡献！

## 核心原则

在提交 PR 前，请确认改动符合以下仓库不变量：

1. **许可证**：全部源码与依赖必须为 MIT 等宽松许可证，禁止引入 `GPL` / `AGPL` / `LGPL` 代码或依赖。
2. **零外部运行时依赖**：根 `package.json` 与各插件 `package.json` 不得添加运行时 `dependencies`。
3. **零二进制产物**：仓库内禁止提交 `.dll`、`.exe`、`.node`、`.so`、`.dylib`、`.asar` 文件。
4. **安全编码约束**：插件源码禁止使用 `sendSync`、`setInterval(`、`XMLHttpRequest`、`innerHTML`、`outerHTML`、`insertAdjacentHTML`、`eval(`，禁止使用 `any` 与 `@ts-ignore`。
5. **Manifest vNext 规范**：每个插件必须声明 `manifestVersion: 2`，申请最小权限集合，并使用中文 `name` / `description` / `configSchema`。
6. **品牌表述**：统一使用「官方仓库」或「官方插件仓库」。

## 本地开发与验证

环境要求：Node.js `>= 22.0.0`。

```bash
npm ci
npm run typecheck
npm run build
npm test
npm run verify:registry
```

## 提交 PR 流程

1. 从 `main` 分支切出特性或修复分支。
2. 为改动补充或更新对应的单元测试（位于 `plugins/<id>/test/*.test.mjs`）。
3. 确认 `npm run typecheck`、`npm run build`、`npm test`、`npm run verify:registry` 全部通过。
4. 请勿在普通 PR 中手动修改版本号或跳过 SHA-256 校验；版本发布由维护者统一触发。
5. 使用 [PR 模板](./.github/PULL_REQUEST_TEMPLATE.md) 清晰描述改动原因、影响范围与验证结果。

## 安全漏洞报告

如发现安全隐患，请勿公开提交 Issue，请前往 [GitHub Security Advisories](https://github.com/psenY/Y7NT-Plugins/security/advisories/new) 私密报告。
