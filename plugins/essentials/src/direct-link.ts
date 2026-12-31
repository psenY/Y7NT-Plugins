/**
 * Safe direct-link extraction and external URL opener.
 *
 * - Extracts destination URLs from QQ redirect wrappers
 *   (`c.pc.qq.com/middlem.html`, `c.pc.qq.com/index.html`, etc.) via
 *   `pfurl`, `url`, and `target` query parameters.
 * - Strictly enforces an `http:` / `https:` protocol allowlist.
 * - Rejects `javascript:`, `file:`, `data:`, `vbscript:`, control chars, etc.
 * - Browser launch uses `execFile` (NEVER shell interpolation).
 * - Note: renderer `window.open` interception relies on host `setWindowOpenHandler`
 *   integration; this module handles targeted IPC channels and delegated anchor clicks.
 */

import type { EffectDisposer, IpcBus, IpcPacket, IpcTransformResult } from "@y7nt/sdk";
import { ESSENTIALS_IPC_CHANNELS, PLUGIN_ID, hasControlChars } from "./config";

const MAX_URL_LENGTH = 8192;
const MAX_REDIRECT_DEPTH = 5;
const MAX_DECODE_PASSES = 3;

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);
const QQ_REDIRECT_HOSTS = new Set(["c.pc.qq.com", "c.gj.qq.com"]);
const QQ_REDIRECT_PATHS = new Set([
  "/middlem.html",
  "/index.html",
  "/ios.html",
  "/middleb.html",
]);
const REDIRECT_PARAM_KEYS = ["pfurl", "url", "target"] as const;

/** Exact IPC channels carrying external-link open requests (no wildcard `"*"`). */
export const DIRECT_LINK_IPC_CHANNELS: readonly string[] = Object.freeze([
  "nodeIKernelMsgService/openExternalUrl",
  "y7nt:openExternal",
  ESSENTIALS_IPC_CHANNELS.OPEN_EXTERNAL,
]);

export type UrlValidationResult =
  | { ok: true; url: string }
  | { ok: false; reason: string };

export interface DirectLinkOpenResult {
  ok: boolean;
  url?: string;
  via?: "browser" | "shell";
  reason?: string;
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { shell: false; windowsHide: boolean },
) => Promise<void> | void;

export interface DirectLinkOpenOptions {
  customBrowserPath?: string;
  openExternal?: (url: string) => Promise<void> | void;
  execFile?: ExecFileFn;
  isAbsolutePath?: (filePath: string) => boolean;
  isExistingFile?: (filePath: string) => boolean;
}

export function validateExternalUrl(raw: string): UrlValidationResult {
  if (typeof raw !== "string") {
    return { ok: false, reason: "invalid-type" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "empty-url" };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, reason: "url-too-long" };
  }
  if (hasControlChars(trimmed)) {
    return { ok: false, reason: "control-chars" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "malformed-url" };
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return { ok: false, reason: `disallowed-protocol:${parsed.protocol}` };
  }
  if (parsed.hostname.length === 0) {
    return { ok: false, reason: "missing-hostname" };
  }

  return { ok: true, url: parsed.href };
}

function isQqRedirectUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (!QQ_REDIRECT_HOSTS.has(host)) {
    return false;
  }
  const path = parsed.pathname.toLowerCase();
  return QQ_REDIRECT_PATHS.has(path);
}

function decodeBounded(value: string): string {
  let current = value;
  for (let i = 0; i < MAX_DECODE_PASSES; i++) {
    if (!current.includes("%")) {
      break;
    }
    try {
      const next = decodeURIComponent(current);
      if (next === current) {
        break;
      }
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

/**
 * Unwraps QQ redirect URLs to their final validated `http:` / `https:` target.
 * Returns `null` if the input or the extracted destination fails validation.
 */
export function extractDirectLink(
  rawUrl: string,
  maxDepth: number = MAX_REDIRECT_DEPTH,
): string | null {
  let candidate = rawUrl;
  let lastValidUrl: string | null = null;

  for (let depth = 0; depth <= maxDepth; depth++) {
    const validated = validateExternalUrl(candidate);
    if (!validated.ok) {
      return null;
    }

    const parsed = new URL(validated.url);
    if (!isQqRedirectUrl(parsed)) {
      return parsed.href;
    }

    let extractedParam: string | null = null;
    for (const key of REDIRECT_PARAM_KEYS) {
      const value = parsed.searchParams.get(key);
      if (typeof value === "string" && value.trim().length > 0) {
        extractedParam = decodeBounded(value.trim());
        break;
      }
    }

    if (extractedParam === null) {
      lastValidUrl = parsed.href;
      break;
    }

    candidate = extractedParam;
  }

  return lastValidUrl;
}

export function isUncPath(filePath: string): boolean {
  return filePath.startsWith("\\\\") || /^\/\/[^/]/.test(filePath);
}

export function isAbsoluteCrossPlatformPath(filePath: string): boolean {
  if (isUncPath(filePath)) {
    return false;
  }
  if (filePath.startsWith("/")) {
    return true;
  }
  // Windows drive-letter path (e.g. C:\Program Files\... or C:/Program Files/...)
  if (/^[a-zA-Z]:[\\/]/.test(filePath)) {
    return true;
  }
  return false;
}

export function validateBrowserExecutablePath(
  rawPath: string,
  isAbsolutePath: (p: string) => boolean = isAbsoluteCrossPlatformPath,
  isExistingFile?: (p: string) => boolean,
): { ok: true; path: string } | { ok: false; reason: string } {
  if (typeof rawPath !== "string") {
    return { ok: false, reason: "invalid-browser-path" };
  }
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "empty-browser-path" };
  }
  if (hasControlChars(trimmed)) {
    return { ok: false, reason: "browser-path-control-chars" };
  }
  if (isUncPath(trimmed)) {
    return { ok: false, reason: "browser-path-unc-disallowed" };
  }
  if (!isAbsolutePath(trimmed)) {
    return { ok: false, reason: "browser-path-not-absolute" };
  }
  if (isExistingFile && !isExistingFile(trimmed)) {
    return { ok: false, reason: "browser-executable-not-found" };
  }
  return { ok: true, path: trimmed };
}

export async function openDirectLink(
  rawUrl: string,
  options: DirectLinkOpenOptions,
): Promise<DirectLinkOpenResult> {
  const targetUrl = extractDirectLink(rawUrl);
  if (!targetUrl) {
    return { ok: false, reason: "blocked-unsafe-url" };
  }

  const configuredBrowser = (options.customBrowserPath ?? "").trim();
  if (configuredBrowser.length > 0) {
    const browserCheck = validateBrowserExecutablePath(
      configuredBrowser,
      options.isAbsolutePath,
      options.isExistingFile,
    );
    if (!browserCheck.ok) {
      return { ok: false, reason: browserCheck.reason };
    }
    if (!options.execFile) {
      return { ok: false, reason: "exec-file-unavailable" };
    }
    try {
      await options.execFile(browserCheck.path, [targetUrl], {
        shell: false,
        windowsHide: true,
      });
      return { ok: true, url: targetUrl, via: "browser" };
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : "browser-launch-failed",
      };
    }
  }

  if (!options.openExternal) {
    return { ok: false, reason: "shell-open-external-unavailable" };
  }

  try {
    await options.openExternal(targetUrl);
    return { ok: true, url: targetUrl, via: "shell" };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "shell-open-failed",
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Transforms an IPC packet carrying an external URL string or `{ url: string }` object.
 * - Drops packets targeting disallowed schemes (`javascript:`, `file:`, `data:`, etc.).
 * - Replaces QQ redirect wrapper URLs with their direct `http:`/`https:` target.
 * - Passes through unrelated shapes untouched.
 */
export function transformDirectLinkPacket(
  packet: IpcPacket,
): IpcTransformResult {
  if (!DIRECT_LINK_IPC_CHANNELS.includes(packet.channel)) {
    return { action: "pass" };
  }
  if (packet.args.length === 0) {
    return { action: "pass" };
  }

  const first = packet.args[0];
  if (typeof first === "string") {
    const resolved = extractDirectLink(first);
    if (resolved === null) {
      return { action: "drop", reason: "blocked-unsafe-external-url" };
    }
    if (resolved !== first) {
      return { action: "replace", args: [resolved, ...packet.args.slice(1)] };
    }
    return { action: "pass" };
  }

  if (isRecord(first) && typeof first.url === "string") {
    const raw = first.url;
    const resolved = extractDirectLink(raw);
    if (resolved === null) {
      return { action: "drop", reason: "blocked-unsafe-external-url" };
    }
    if (resolved !== raw) {
      return {
        action: "replace",
        args: [{ ...first, url: resolved }, ...packet.args.slice(1)],
      };
    }
    return { action: "pass" };
  }

  return { action: "pass" };
}

export interface SetupDirectLinkDeps {
  ipc: IpcBus;
  enabled: boolean;
}

export function setupDirectLink(deps: SetupDirectLinkDeps): EffectDisposer {
  if (!deps.enabled) {
    return () => {};
  }

  const disposers: EffectDisposer[] = [];
  for (const channel of DIRECT_LINK_IPC_CHANNELS) {
    disposers.push(
      deps.ipc.transform(
        channel,
        (packet) => transformDirectLinkPacket(packet),
        { pluginId: PLUGIN_ID },
      ),
    );
  }

  return () => {
    for (let i = disposers.length - 1; i >= 0; i--) {
      const dispose = disposers[i];
      if (dispose) {
        void dispose();
      }
    }
    disposers.length = 0;
  };
}
