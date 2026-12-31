# Y7NT-Plugins

Official Manifest vNext (`manifestVersion: 2`) plugin repository for [Y7NT](https://github.com/psenY/Y7NT).

All plugins in this repository are MIT-licensed, ship **zero external runtime dependencies**, avoid forbidden legacy patterns (`sendSync`, `setInterval(`, `XMLHttpRequest`), and are distributed as deterministic ZIP archives verified by SHA-256 digests in [`registry.json`](./registry.json).

## Official Plugins

| Plugin ID | Name | Category | Security Tier | Summary |
| --- | --- | --- | --- | --- |
| `y7nt-bot-onebot11` | OneBot v11 | `bot` | `kernel` (`bot` profile) | Official OneBot v11 HTTP/WebSocket/Reverse-WS adapter on the Y7NT loopback router |
| `y7nt-essentials` | Essentials | `essentials` | `elevated` / `kernel` | Core desktop quality-of-life enhancements and workspace tweaks |
| `y7nt-anti-recall` | Anti-Recall | `privacy` | `kernel` | Local-only recall interception and message retention per account |
| `y7nt-style-studio` | Style Studio | `theme` | `safe` / `elevated` | Declarative theme, typography, and CSS customization studio |
| `y7nt-devtools` | DevTools | `devtools` | `safe` / `elevated` | Diagnostics, IPC inspector, and structured log viewer |
| `y7nt-utilities` | Utilities | `utility` | `safe` / `elevated` | Lightweight everyday helpers with declarative config UI |

> Plugins are being landed in milestones under `plugins/<dir>/`. Until a plugin lands, `scripts/build.mjs` and `scripts/verify-registry.mjs` operate cleanly on an empty registry.

## Security Tiers

Y7NT enforces a 3-tier permission model for Manifest vNext plugins:

- **`safe` (Tier 0)** — Plugin-private data, global storage, read-only window/IPC observation, preload and scheme registration. Auto-approved.
- **`elevated` (Tier 1)** — IPC transformation, window control, external networking, local HTTP/WS router, account-isolated storage, and any unknown custom permission. Requires explicit user approval.
- **`kernel` (Tier 2)** — Native `wrapper.node` access (`native:read`, `native:listener`, `native:service`) or `securityProfile: "bot"`. Requires explicit risk acknowledgment before enabling.

See [`SECURITY.md`](./SECURITY.md) for the full threat model and `bot`-mode isolation boundary.

## Standalone Typecheck & Build

This repository mirrors the structural `@y7nt/sdk` TypeScript contracts in [`shared/y7nt-types.ts`](./shared/y7nt-types.ts) so all plugins build and typecheck standalone in CI without requiring `@y7nt/sdk` on npm.

```bash
npm ci
npm run typecheck
npm run build
npm test
npm run verify:registry
```

### Build & Deterministic Registry

`scripts/build.mjs` discovers every `plugins/*/manifest.json`, bundles whichever of `src/{main,preload,renderer,index}.ts` exist with `esbuild`, packages reproducible stored-method ZIPs into `release-assets/<id>-<version>.zip` using pure Node (`scripts/zip.mjs`), writes `release-assets/checksums.txt`, and generates root `registry.json` (`schemaVersion: 1`).

Pass `--release-tag <tag>` (or set `RELEASE_TAG`) to override `releaseBaseUrl`:

```bash
node scripts/build.mjs --release-tag v0.1.0
```

## CI & Release Flow

- **CI (`.github/workflows/ci.yml`)**: 4-job matrix (`ubuntu-latest`, `windows-latest` × Node `22`, `24`) running `npm ci`, `npm run typecheck`, `npm run build`, `npm test`, and `npm run verify:registry`.
- **Release (`.github/workflows/release.yml`)**: triggered on tags matching `v*`, builds deterministic ZIP archives for that tag, verifies `registry.json` digests, and uploads `release-assets/*.zip` and `release-assets/checksums.txt` to the GitHub Release.

## License

[MIT](./LICENSE) © 2026 psenY
