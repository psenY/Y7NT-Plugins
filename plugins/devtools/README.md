# Y7NT DevTools 调试与性能面板 (`y7nt-devtools`)

Official **Tier 0 SAFE** developer & performance studio plugin for [Y7NT](https://github.com/psenY/Y7NT).

- **Security Tier**: `safe` (Tier 0 — auto-approved, zero permission prompt on install)
- **Permissions**: `["ipc:observe", "window:observe", "fs:plugin-data"]`
- **Replaces (legacy v4)**: `chii_devtools`, `ll-perf-probe`
- **License**: MIT · Zero external runtime dependencies

## Features

- **Zero Listeners When Closed**: Starts with **0** `ipc.observe` listeners on activation and keeps **0** listeners while the panel is closed. Opening the panel does not auto-attach listeners; closing or deactivating detaches every listener immediately.
- **On-Demand Scoped IPC Sniffer**: Requires an explicit exact channel, channel prefix, or `cmdName` filter (rejects empty and wildcard `*` capture by default unless `allowAll: true` is explicitly passed). Uses an O(1) bounded circular `RingBuffer` capped by `maxEntries` (`50–5000`).
- **Deep Secret / Token / UIN Redaction**: Recursively sanitizes `Bearer` tokens, `Basic` auth, JWTs, `Authorization` / `Cookie` / `Set-Cookie` headers, URL query tokens, and `token` / `secret` / `password` / `authorization` / `cookie` / `uin` / `uid` / `account` fields before buffering or exporting. Handles circular references, `Map`, `Set`, `Error`, `BigInt`, and binary views safely.
- **On-Demand Performance Waterfall**: Reads host Event-Loop delay percentiles (`p50 / p95 / max`) and per-plugin watchdog metrics (`avgMs`, `slowCalls`, `throttled`) on manual refresh — zero background polling or persistent timers. Also provides a bounded single-shot `monitorEventLoopDelay` probe that immediately disables itself in `finally`.
- **Strictly Redacted Diagnostic JSON Export**: Exports redacted reports atomically under `<pluginData>/exports/y7nt-devtools-diag-<timestamp>.json`. Redaction is always enforced on export even if `redactSecrets` is toggled off for live inspection; window URLs are omitted.
- **XSS-Safe Dark/Light UI**: Rendered exclusively via `createElement` and `textContent` (zero `innerHTML`). Supports QQNT CSS variables with light/dark fallbacks, manual refresh buttons, and `Esc` to clear the filter input.

## Configuration (`configSchema`)

| Key | Type | Default | Constraints |
| --- | --- | --- | --- |
| `maxEntries` | `integer` | `500` | `50` – `5000` |
| `redactSecrets` | `boolean` | `true` | Diagnostic export always redacts |
| `defaultChannelFilter` | `string` | `""` | max 256 chars |

## Local Development & Verification

From the `Y7NT-Plugins` repository root:

```bash
npm run typecheck
node --test plugins/devtools/test/devtools.test.mjs
```

## License

[MIT](../../LICENSE)
