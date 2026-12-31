# Y7NT Utilities 效率工具箱 (`y7nt-utilities`)

Official safe, **100% user-triggered** utility plugin for Y7NT (Manifest vNext v2). Zero external runtime dependencies, zero background tasks, MIT licensed.

Replaces legacy plugins: `qr_code`, `deepl_plugin`, `translate`.

## Features

1. **Local QR Code Decoding** (`enableQrDecode`, default `true`)
   - Uses Chromium 144 / Electron 40 native `BarcodeDetector({ formats: ["qr_code"] })`.
   - **100% local**: zero network upload, gracefully reports capability unavailable when the runtime lacks `BarcodeDetector` or `qr_code` support.
   - Strict `http:` / `https:` URL validation before opening any decoded URL; dangerous schemes (`javascript:`, `data:`, `file:`, `vbscript:`, `ftp:`, etc.) are blocked.

2. **On-Demand Translation** (`enableTranslate`, default `false`)
   - **Disabled by default** — zero IPC handlers registered and zero network calls until explicitly enabled by the user.
   - Supports `openai-compatible`, `deepl`, and `custom` providers via selection-based floating translate button.
   - Enforces `https:` for all remote endpoints (`http:` permitted only for exact loopback hosts `127.0.0.1`, `localhost`, `[::1]`).
   - `15 s` request timeout via `AbortController`, cancels response body on non-2xx or oversized responses, and enforces a `1 MiB` response size cap.
   - `translateApiKey` is held strictly in the main process, never sent to the renderer, and redacted from error messages and logs.

3. **Safe Local Quick-Save** (`enableQuickSave`, default `true`)
   - Saves images/stickers exclusively under the plugin's `dataDir/saved/` directory.
   - Cross-platform Windows + POSIX filename sanitization (strips traversal/`..`/NUL/control chars, prefixes reserved Windows device names `CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9`).
   - Strict image extension allowlist (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp`, `.avif`, `.ico`).
   - Atomic temp-file (`wx`, `0o600`) + `rename` write, symlink target refusal, and `20 MiB` size cap.

## Permissions & Tier

- `securityProfile`: `"safe"`
- `permissions`: `["window:observe", "network:external", "fs:plugin-data"]`
- Derived permission tier: **`elevated`** (due to explicit opt-in `network:external` for user-triggered translation requests).

## Configuration

| Key | Type | Default | Secret | Description |
| --- | --- | --- | --- | --- |
| `enableQrDecode` | `boolean` | `true` | No | Local `BarcodeDetector` QR decoding on image context menu. |
| `enableTranslate` | `boolean` | `false` | No | Opt-in on-demand selection translation. |
| `translateProvider` | `enum` | `"openai-compatible"` | No | `"openai-compatible"`, `"deepl"`, or `"custom"`. |
| `translateEndpoint` | `string` | `""` | No | HTTPS API endpoint (`http://127.0.0.1` / `localhost` allowed for local tests). |
| `translateApiKey` | `string` | `""` | **Yes** | Main-process-only API key (never exposed to renderer or logs). |
| `translateModel` | `string` | `"gpt-4o-mini"` | No | Model name for `openai-compatible` / `custom`. |
| `targetLang` | `string` | `"zh-CN"` | No | Default translation target language. |
| `enableQuickSave` | `boolean` | `true` | No | Sanitized atomic quick-save to plugin data dir. |

## Development & Verification

```bash
npm run typecheck
node --test plugins/utilities/test/utilities.test.mjs
```
