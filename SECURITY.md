# Security Policy

## 3-Tier Permission Model

Every official plugin declares the minimal set of permissions it requires in `manifest.json`. Y7NT classifies plugins into three tiers:

| Tier | Label | Representative Permissions | Approval Policy |
| --- | --- | --- | --- |
| Tier 0 | `safe` | `fs:plugin-data`, `storage:global`, `window:observe`, `preload:register`, `scheme:register`, `ipc:observe` | Enabled directly without escalation prompt |
| Tier 1 | `elevated` | `ipc:transform`, `window:control`, `network:external`, `router:http`, `router:ws`, `storage:account` *(plus unknown custom permissions)* | Explicit user approval required |
| Tier 2 | `kernel` | `native:read`, `native:listener`, `native:service` *(or `securityProfile: "bot"`)* | Explicit risk acknowledgment checkbox required |

Whenever a plugin update introduces permissions not covered by a user's existing grant record, Y7NT marks the plugin for re-review before granting the new capabilities.

## SHA-256 Archive Verification

- Release archives are built exclusively by [`scripts/zip.mjs`](./scripts/zip.mjs) using pure Node deterministic ZIP generation (method `0` / STORE, sorted UTF-8 entry paths, fixed DOS timestamp `1980-01-01 00:00:00`, normalized Unix mode `0644`).
- The resulting archives produce identical SHA-256 digests across Windows and Linux.
- Every entry in [`registry.json`](./registry.json) pins both `sha256` and `sizeBytes`; `scripts/verify-registry.mjs` and the Y7NT host installer reject any mismatch before extracting files.
- `release-assets/checksums.txt` is attached to every GitHub Release for independent verification.

## OneBot v11 `bot`-Mode Boundary

`y7nt-bot-onebot11` operates under the `bot` security profile with strict boundaries:

- **Loopback by default**: HTTP, SSE, and WebSocket endpoints bind to the Y7NT host router on `127.0.0.1` unless explicitly configured otherwise.
- **Authenticated APIs**: Privileged routes enforce host Bearer token / OneBot access token authentication. No secrets or tokens are hardcoded or logged.
- **Origin tagging**: Outbound actions initiated by the Bot adapter are tagged with `origin: "bot"` so listeners can distinguish them from `"ui"` traffic and prevent self-echo loops.
- **Per-account isolation**: Account state is scoped via `ctx.isolate(accountId, uid)` and disposed automatically on logout.
- **No dynamic native binaries**: No `.dll`, `.exe`, `.node`, `.so`, `.dylib`, or `.asar` artifacts are permitted anywhere in this repository.

## Supply-Chain & Compliance Guarantees

`npm test` enforces repository-wide invariants on every commit and CI run:

- Zero external runtime `dependencies` in root and plugin `package.json` files.
- MIT / permissive licensing only (zero `GPL` / `AGPL` / `LGPL` dependencies).
- Zero `sendSync`, `setInterval(`, or `XMLHttpRequest` usage in plugin source files.
- Valid Manifest vNext (`manifestVersion: 2`) descriptors for every plugin.

## Reporting a Vulnerability

If you discover a security issue in any official plugin or in the build/registry pipeline, please report it privately via [GitHub Security Advisories](https://github.com/psenY/Y7NT-Plugins/security/advisories/new) instead of opening a public issue.
