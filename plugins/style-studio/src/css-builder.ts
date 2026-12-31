import {
  clampNumber,
  normalizeStyleConfig,
  STYLE_ID_SNIPPET_PREFIX,
  STYLE_ID_VARS,
  STYLE_ID_WALLPAPER,
  type SnippetEntry,
  type StylePayload,
  type StyleStudioConfig,
} from "./types";

const MAX_FONT_FAMILY_LENGTH = 256;
const MAX_COLOR_LENGTH = 64;
const MAX_WALLPAPER_LENGTH = 512;

const FORBIDDEN_VALUE_RE = /[\u0000-\u001f\u007f;{}<>\\]|\/\*|\*\/|@import\b|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:|url\s*\(/i;

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NAMED_COLOR_RE = /^[a-z]{3,32}$/i;
const FUNC_COLOR_RE = /^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(([0-9.,%\s/+-]+)\)$/i;

const FONT_NAME_UNQUOTED_RE = /^[\p{L}\p{N}_\- ]{1,64}$/u;
const FONT_NAME_QUOTED_RE = /^(?:"([\p{L}\p{N}_\- .]{1,64})"|'([\p{L}\p{N}_\- .]{1,64})')$/u;

const ALLOWED_WALLPAPER_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".avif",
]);

const REMOTE_OR_DANGEROUS_SCHEME_RE =
  /^\s*(?:https?|ftp|file|data|javascript|vbscript|blob|about|chrome|devtools):/i;
const WIN_DRIVE_PATH_RE = /^[a-zA-Z]:[\\/]/;
const WIN_DRIVE_NORM_RE = /^[a-zA-Z]:$/;

const SNIPPET_CLOSING_STYLE_RE = /<\s*\/\s*style\b/gi;
const SNIPPET_EXPRESSION_RE = /expression\s*\(/gi;
const SNIPPET_JS_SCHEME_RE = /(?:javascript|vbscript)\s*:/gi;
const SNIPPET_UNSAFE_URL_RE =
  /url\s*\(\s*(['"]?)\s*(?:https?|ftp|file|data|javascript|vbscript|blob|\/\/)[^)]*\)/gi;
const SNIPPET_IMAGE_SET_RE =
  /(?:-webkit-)?image-set\s*\([^)]*(?:https?|ftp|file|data|javascript|vbscript|blob|\/\/)[^)]*\)/gi;
const SNIPPET_ANY_IMPORT_RE =
  /@import\s+(?!url\s*\(\s*['"]?local:\/\/\/|['"]local:\/\/\/)[^;]*;?/gi;
const CSS_ESCAPE_RE = /\\([0-9a-fA-F]{1,6})\s?|\\([^\r\n\f0-9a-fA-F])/g;

/**
 * Decodes CSS backslash escape sequences for security token inspection so
 * obfuscated tokens like `\75rl(...)`, `u\rl(...)`, or `\69mport` cannot bypass sanitization.
 */
function normalizeCssEscapesForCheck(css: string): string {
  return css.replace(CSS_ESCAPE_RE, (_match, hex?: string, literal?: string) => {
    if (hex) {
      const code = Number.parseInt(hex, 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return "";
    }
    return literal ?? "";
  });
}

export function sanitizeFontFamily(raw: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_FONT_FAMILY_LENGTH) {
    return "";
  }
  if (FORBIDDEN_VALUE_RE.test(trimmed)) {
    return "";
  }

  const rawParts = trimmed.split(",");
  const safeParts: string[] = [];

  for (const rawPart of rawParts) {
    const part = rawPart.trim();
    if (part.length === 0) continue;

    const quotedMatch = FONT_NAME_QUOTED_RE.exec(part);
    if (quotedMatch) {
      const inner = (quotedMatch[1] ?? quotedMatch[2] ?? "").trim();
      if (inner.length === 0 || inner.includes("..")) return "";
      safeParts.push(`"${inner}"`);
      continue;
    }

    if (!FONT_NAME_UNQUOTED_RE.test(part)) {
      return "";
    }
    const normalized = part.replace(/\s+/g, " ");
    safeParts.push(normalized.includes(" ") ? `"${normalized}"` : normalized);
  }

  if (safeParts.length === 0) return "";
  const joined = safeParts.join(", ");
  return joined.length <= MAX_FONT_FAMILY_LENGTH ? joined : "";
}

export function sanitizeCssColor(raw: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_COLOR_LENGTH) {
    return "";
  }
  if (FORBIDDEN_VALUE_RE.test(trimmed)) {
    return "";
  }
  if (HEX_COLOR_RE.test(trimmed) || NAMED_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  const funcMatch = FUNC_COLOR_RE.exec(trimmed);
  if (funcMatch) {
    const fn = funcMatch[1]?.toLowerCase() ?? "";
    const args = funcMatch[2]?.trim() ?? "";
    if (args.length === 0) return "";
    return `${fn}(${args})`;
  }
  return "";
}

function hasAllowedWallpaperExt(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const lastDot = lower.lastIndexOf(".");
  if (lastDot < 0) return false;
  return ALLOWED_WALLPAPER_EXTS.has(lower.slice(lastDot));
}

function hasTraversalOrUnsafeSegment(segments: readonly string[]): boolean {
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      return true;
    }
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return true;
    }
    if (
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0")
    ) {
      return true;
    }
  }
  return false;
}

function encodeSegmentSafe(segment: string): string {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  return encodeURIComponent(decoded);
}

/**
 * Strictly validates and normalizes a local wallpaper path to a safe `local:///...` URL.
 * Rejects remote schemes (`http:`, `https:`, `ftp:`, `data:`, `javascript:`, `vbscript:`),
 * SVG images, traversal segments (`..`), UNC paths, and CSS injection delimiters.
 */
export function sanitizeLocalWallpaperPath(raw: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_WALLPAPER_LENGTH) {
    return "";
  }
  if (/[\u0000-\u001f\u007f;{}<>'"()`?#]/.test(trimmed)) {
    return "";
  }
  if (/\/\*|\*\/|expression\s*\(|url\s*\(/i.test(trimmed)) {
    return "";
  }
  if (REMOTE_OR_DANGEROUS_SCHEME_RE.test(trimmed)) {
    return "";
  }
  // Reject Windows UNC network shares (`\\server\share` or `//server/share`)
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
    return "";
  }

  let body = trimmed;
  if (/^local:\/\//i.test(body)) {
    // Require triple-slash `local:///...` so arbitrary remote hostnames are rejected.
    if (!/^local:\/\/\//i.test(body)) {
      return "";
    }
    body = body.slice("local://".length); // keeps leading "/"
  }

  // Normalize Windows path separators for analysis.
  const isWinDrive = WIN_DRIVE_PATH_RE.test(body);
  const isLocalWinDrive = /^\/[a-zA-Z]:[\\/]/.test(body);
  let normalized = body.replace(/\\/g, "/");

  if (isLocalWinDrive) {
    normalized = normalized.slice(1); // strip leading "/" before drive letter
  }

  if (isWinDrive || isLocalWinDrive) {
    const drive = normalized.slice(0, 2);
    const rest = normalized.slice(2);
    if (!WIN_DRIVE_NORM_RE.test(drive) || rest.includes(":")) {
      return "";
    }
    const rawSegments = rest.split("/").filter((s) => s.length > 0);
    if (rawSegments.length === 0 || hasTraversalOrUnsafeSegment(rawSegments)) {
      return "";
    }
    const lastSeg = rawSegments[rawSegments.length - 1] ?? "";
    if (!hasAllowedWallpaperExt(lastSeg)) {
      return "";
    }
    const encoded = rawSegments.map(encodeSegmentSafe).join("/");
    return `local:///${drive.toUpperCase()}/${encoded}`;
  }

  if (!normalized.startsWith("/")) {
    return "";
  }

  if (normalized.includes(":")) {
    return "";
  }

  const rawSegments = normalized.split("/").filter((s) => s.length > 0);
  if (rawSegments.length === 0 || hasTraversalOrUnsafeSegment(rawSegments)) {
    return "";
  }
  const lastSeg = rawSegments[rawSegments.length - 1] ?? "";
  if (!hasAllowedWallpaperExt(lastSeg)) {
    return "";
  }

  const encoded = rawSegments.map(encodeSegmentSafe).join("/");
  return `local:///${encoded}`;
}

/**
 * Sanitizes raw user CSS snippet content so it cannot break out of `<style>`
 * tags or trigger remote URL fetches / legacy script execution vectors.
 */
export function sanitizeSnippetCss(rawCss: string): string {
  if (typeof rawCss !== "string") return "";
  const withoutNull = rawCss.replace(/\u0000/g, "");
  // Normalize obfuscated backslash escapes only when they hide dangerous CSS tokens
  const decodedCheck = normalizeCssEscapesForCheck(withoutNull);
  const hasEscapedToken =
    withoutNull !== decodedCheck &&
    /(?:url\s*\(|@import\b|expression\s*\(|image-set\s*\(|(?:javascript|vbscript|file)\s*:)/i.test(
      decodedCheck,
    );
  const normalized = hasEscapedToken ? decodedCheck : withoutNull;
  return normalized
    .replace(SNIPPET_CLOSING_STYLE_RE, "/* blocked-style-close */")
    .replace(SNIPPET_ANY_IMPORT_RE, "/* blocked-import */")
    .replace(SNIPPET_IMAGE_SET_RE, "none")
    .replace(SNIPPET_UNSAFE_URL_RE, "none")
    .replace(SNIPPET_EXPRESSION_RE, "/* blocked-expression */(")
    .replace(SNIPPET_JS_SCHEME_RE, "blocked:");
}

export function buildThemeVariablesCss(rawConfig: StyleStudioConfig): string {
  const config = normalizeStyleConfig(rawConfig);
  const lines: string[] = [
    "/* y7nt-style-studio:vars */",
    ":root {",
    `  --y7nt-font-size: ${config.fontSizePx}px;`,
    `  --y7nt-bubble-radius: ${config.bubbleRadiusPx}px;`,
  ];

  const fontFamily = sanitizeFontFamily(config.fontFamily);
  if (fontFamily.length > 0) {
    lines.push(`  --y7nt-font-family: ${fontFamily};`);
  }

  const accentColor = sanitizeCssColor(config.accentColor);
  if (accentColor.length > 0) {
    lines.push(`  --y7nt-accent-color: ${accentColor};`);
    lines.push(`  --brand_standard: ${accentColor};`);
  }

  lines.push("}");

  if (fontFamily.length > 0) {
    lines.push(
      "body, .message-content__wrapper {",
      "  font-family: var(--y7nt-font-family);",
      "}",
    );
  }

  lines.push(
    ".message-content__wrapper, .msg-content-container {",
    "  font-size: var(--y7nt-font-size);",
    "  border-radius: var(--y7nt-bubble-radius);",
    "}",
  );

  return lines.join("\n");
}

export function buildWallpaperCss(rawConfig: StyleStudioConfig): string {
  const config = normalizeStyleConfig(rawConfig);
  const opacity = clampNumber(config.wallpaperOpacity, 0, 1, 0);
  if (opacity <= 0) {
    return "";
  }
  const safeUrl = sanitizeLocalWallpaperPath(config.wallpaperPath);
  if (safeUrl.length === 0) {
    return "";
  }

  const opacityFormatted = Number(opacity.toFixed(3));
  return [
    "/* y7nt-style-studio:wallpaper */",
    "body::before {",
    '  content: "";',
    "  position: fixed;",
    "  inset: 0;",
    "  z-index: 0;",
    "  pointer-events: none;",
    `  background-image: url("${safeUrl}");`,
    "  background-size: cover;",
    "  background-position: center;",
    "  background-repeat: no-repeat;",
    `  opacity: ${opacityFormatted};`,
    "}",
  ].join("\n");
}

export function buildStylePayloads(
  config: StyleStudioConfig,
  snippets: readonly SnippetEntry[],
): StylePayload[] {
  const payloads: StylePayload[] = [];

  payloads.push({
    id: STYLE_ID_VARS,
    css: buildThemeVariablesCss(config),
    source: "vars",
  });

  const wallpaperCss = buildWallpaperCss(config);
  if (wallpaperCss.length > 0) {
    payloads.push({
      id: STYLE_ID_WALLPAPER,
      css: wallpaperCss,
      source: "wallpaper",
    });
  }

  const enabledSnippets = snippets
    .filter((entry) => entry.enabled)
    .sort((a, b) => a.order - b.order);

  for (const snippet of enabledSnippets) {
    const safeCss = sanitizeSnippetCss(snippet.css);
    if (safeCss.trim().length === 0) continue;
    payloads.push({
      id: `${STYLE_ID_SNIPPET_PREFIX}${snippet.name}`,
      css: `/* y7nt-style-studio:snippet:${snippet.name} */\n${safeCss}`,
      source: "snippet",
      name: snippet.name,
    });
  }

  return payloads;
}
