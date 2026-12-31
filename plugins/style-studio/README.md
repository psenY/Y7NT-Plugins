# Y7NT Style Studio 样式工坊 (`y7nt-style-studio`)

Official **Tier 0 SAFE** CSS snippet, theme variables, and local wallpaper studio plugin for [Y7NT](https://github.com/psenY/Y7NT).

- **Security Tier**: `safe` (Tier 0 — auto-approved, zero permission prompt on install)
- **Permissions**: `["fs:plugin-data", "window:observe"]`
- **Replaces (legacy v4)**: `transitio`, `background_plugin`, `telegram_theme`, `mspring_theme`
- **License**: MIT · Zero external runtime dependencies

## Features

- **Declarative Theme Controls**: Customize font family, base font size (`10–28px`), chat bubble radius (`0–28px`), and accent color via safe CSS custom properties (`<style data-y7nt-style="y7nt-style-studio:vars">`).
- **Local-Only Wallpaper Layer**: Strictly sanitized `local:///` raster wallpaper overlay (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`, `.avif`) with configurable opacity (`0–1`). Blocks `http:`, `https:`, `ftp:`, `data:`, `javascript:`, `vbscript:`, `.svg`, UNC shares, path traversal (`..`), and CSS injection payloads.
- **Hot-Reloading CSS Snippets**: Drop `.css` files into `<pluginData>/snippets/` or manage them in the UI. Uses debounced `fs.watch` (`unref`'d `setTimeout`, zero `setInterval`), atomic temp-file renames, ordered enable/disable lists, strict filename traversal & symlink-escape checks, and a `512 KB` per-snippet cap.
- **XSS-Safe UI & QQNT Tokens**: Built entirely with DOM APIs and `textContent` (zero `innerHTML`) using QQNT dark/light CSS variables.
- **Emergency Safe-Mode Reset**: Press **`Ctrl+Shift+R`** (or `Cmd+Shift+R` on macOS), or invoke IPC `y7nt-style-studio:resetStyles`, to immediately clear every injected `<style data-y7nt-style>` element and reset theme settings to defaults.

## Configuration (`configSchema`)

| Key | Type | Default | Constraints |
| --- | --- | --- | --- |
| `fontFamily` | `string` | `""` | max 256 chars, strict font token sanitization |
| `fontSizePx` | `integer` | `14` | `10` – `28` |
| `bubbleRadiusPx` | `integer` | `10` | `0` – `28` |
| `accentColor` | `string` | `""` | hex / named / `rgb` / `hsl` / `oklch` allowlist |
| `wallpaperPath` | `string` | `""` | local raster path or `local:///` URL only |
| `wallpaperOpacity` | `number` | `0.15` | `0` – `1` |
| `enabledSnippets` | `string` | `""` | ordered comma-separated `.css` filenames |

## Local Development & Verification

From the `Y7NT-Plugins` repository root:

```bash
npm run typecheck
node --test plugins/style-studio/test/style-studio.test.mjs
```

## License

[MIT](../../LICENSE)
