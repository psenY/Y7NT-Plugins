/**
 * Safe local image/sticker quick-save helper.
 *
 * Security invariants:
 * - Filename sanitization strips path traversal (`..`, `/`, `\`), NUL/control bytes,
 *   Windows forbidden characters, and prefixes reserved Windows device names.
 * - Strict image extension allowlist (fails closed on `.exe`, `.svg`, `.html`, etc.).
 * - `20 MiB` maximum payload size cap.
 * - Atomic temp-file (`wx` exclusive create, mode `0o600`) + rename write.
 * - Containment check ensures final path stays inside `targetDir` and rejects symlinks.
 */

import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

export const MAX_QUICK_SAVE_BYTES = 20 * 1024 * 1024;
const MAX_FILENAME_LENGTH = 120;

export const ALLOWED_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".avif",
  ".ico",
]);

const RESERVED_WINDOWS_NAMES: ReadonlySet<string> = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;
const WINDOWS_FORBIDDEN_RE = /[<>:"/\\|?*]/g;

export type SanitizeFilenameResult =
  | {
      ok: true;
      filename: string;
      stem: string;
      ext: string;
    }
  | {
      ok: false;
      reason: "invalid-filename" | "disallowed-extension" | "empty-filename";
      message: string;
    };

export type QuickSaveResult =
  | {
      ok: true;
      filename: string;
      filePath: string;
      sizeBytes: number;
    }
  | {
      ok: false;
      reason:
        | "disabled"
        | "invalid-filename"
        | "disallowed-extension"
        | "empty-filename"
        | "empty-data"
        | "too-large"
        | "path-escape"
        | "symlink-target"
        | "io-error";
      message: string;
    };

export interface QuickSaveOptions {
  targetDir: string;
  filename: string;
  data: Uint8Array;
  fallbackExt?: string;
  enabled?: boolean;
  overwrite?: boolean;
  maxBytes?: number;
}

/**
 * Sanitizes a candidate image filename for cross-platform Windows + POSIX safety.
 */
export function sanitizeSaveFilename(
  rawName: string,
  fallbackExt = ".png",
): SanitizeFilenameResult {
  if (typeof rawName !== "string") {
    return {
      ok: false,
      reason: "invalid-filename",
      message: "Filename must be a string.",
    };
  }

  // Strip NUL and control characters first, then take only the last path segment
  // across both POSIX `/` and Windows `\` separators.
  const withoutControls = rawName.replace(CONTROL_CHARS_RE, "");
  const segments = withoutControls.split(/[\\/]+/).filter((s) => s.length > 0);
  const rawBase = segments.length > 0 ? segments[segments.length - 1] ?? "" : "";

  if (rawBase.length === 0 || rawBase === "." || rawBase === "..") {
    return {
      ok: false,
      reason: "empty-filename",
      message: "Filename is empty or contains only traversal segments.",
    };
  }

  // Replace Windows forbidden chars and collapse repeated dots / traversal hints.
  const cleanedBase = rawBase
    .replace(WINDOWS_FORBIDDEN_RE, "_")
    .replace(/\.{2,}/g, ".")
    .trim()
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "");

  if (cleanedBase.length === 0) {
    return {
      ok: false,
      reason: "empty-filename",
      message: "Filename is empty after sanitization.",
    };
  }

  const lastDot = cleanedBase.lastIndexOf(".");
  let rawStem: string;
  let ext: string;

  if (lastDot > 0) {
    rawStem = cleanedBase.slice(0, lastDot);
    ext = cleanedBase.slice(lastDot).toLowerCase();
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        reason: "disallowed-extension",
        message: `File extension "${ext}" is not in the allowed image extension list.`,
      };
    }
  } else {
    const normalizedFallback = fallbackExt.trim().toLowerCase();
    if (!ALLOWED_IMAGE_EXTENSIONS.has(normalizedFallback)) {
      return {
        ok: false,
        reason: "disallowed-extension",
        message: `Fallback extension "${normalizedFallback}" is not allowed.`,
      };
    }
    rawStem = cleanedBase;
    ext = normalizedFallback;
  }

  let stem = rawStem
    .replace(/\s+/g, "_")
    .replace(/[.]+$/g, "")
    .replace(/^[.]+/g, "");

  if (stem.length === 0) {
    stem = "image";
  }

  // Protect against Windows reserved device names (with or without extension).
  const firstToken = (stem.split(".")[0] ?? stem).toLowerCase();
  if (RESERVED_WINDOWS_NAMES.has(firstToken) || RESERVED_WINDOWS_NAMES.has(stem.toLowerCase())) {
    stem = `_${stem}`;
  }

  const maxStemLen = Math.max(1, MAX_FILENAME_LENGTH - ext.length);
  if (stem.length > maxStemLen) {
    stem = stem.slice(0, maxStemLen).replace(/[.]+$/g, "");
    if (stem.length === 0) {
      stem = "image";
    }
  }

  return {
    ok: true,
    filename: `${stem}${ext}`,
    stem,
    ext,
  };
}

function isInsideDirectory(baseDir: string, candidatePath: string): boolean {
  const absBase = resolve(baseDir);
  const absCandidate = resolve(candidatePath);
  const rel = relative(absBase, absCandidate);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

async function resolveTargetPath(
  targetDir: string,
  stem: string,
  ext: string,
  overwrite: boolean,
): Promise<{ ok: true; filename: string; filePath: string } | { ok: false; reason: "path-escape" | "symlink-target" | "io-error"; message: string }> {
  const maxAttempts = overwrite ? 1 : 1000;

  for (let i = 0; i < maxAttempts; i++) {
    const filename = i === 0 ? `${stem}${ext}` : `${stem}-${i}${ext}`;
    const candidatePath = join(targetDir, filename);

    if (!isInsideDirectory(targetDir, candidatePath)) {
      return {
        ok: false,
        reason: "path-escape",
        message: "Resolved save path escapes the plugin data directory.",
      };
    }

    try {
      const stat = await lstat(candidatePath);
      if (stat.isSymbolicLink()) {
        return {
          ok: false,
          reason: "symlink-target",
          message: "Refusing to overwrite a symbolic link target.",
        };
      }
      if (overwrite) {
        return { ok: true, filename, filePath: candidatePath };
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return { ok: true, filename, filePath: candidatePath };
      }
      return {
        ok: false,
        reason: "io-error",
        message: "Failed to inspect target save path.",
      };
    }
  }

  const fallbackFilename = `${stem}-${randomUUID().slice(0, 8)}${ext}`;
  const fallbackPath = join(targetDir, fallbackFilename);
  if (!isInsideDirectory(targetDir, fallbackPath)) {
    return {
      ok: false,
      reason: "path-escape",
      message: "Resolved save path escapes the plugin data directory.",
    };
  }
  return { ok: true, filename: fallbackFilename, filePath: fallbackPath };
}

/**
 * Safely writes image/sticker bytes to `targetDir` using atomic temp-file + rename.
 */
export async function quickSaveImage(options: QuickSaveOptions): Promise<QuickSaveResult> {
  if (options.enabled === false) {
    return {
      ok: false,
      reason: "disabled",
      message: "Quick save is disabled in plugin configuration.",
    };
  }

  const sanitized = sanitizeSaveFilename(options.filename, options.fallbackExt ?? ".png");
  if (!sanitized.ok) {
    return sanitized;
  }

  if (!(options.data instanceof Uint8Array)) {
    return {
      ok: false,
      reason: "empty-data",
      message: "Image data must be a Uint8Array.",
    };
  }

  if (options.data.byteLength === 0) {
    return {
      ok: false,
      reason: "empty-data",
      message: "Cannot save an empty image.",
    };
  }

  const maxBytes =
    typeof options.maxBytes === "number" && options.maxBytes > 0
      ? options.maxBytes
      : MAX_QUICK_SAVE_BYTES;
  if (options.data.byteLength > maxBytes) {
    return {
      ok: false,
      reason: "too-large",
      message: `Image exceeds maximum allowed size (${maxBytes} bytes).`,
    };
  }

  const targetDir = resolve(options.targetDir);
  let tempPath: string | undefined;

  try {
    try {
      const dirStat = await lstat(targetDir);
      if (dirStat.isSymbolicLink()) {
        return {
          ok: false,
          reason: "symlink-target",
          message: "Refusing to save into a symbolic link target directory.",
        };
      }
      if (!dirStat.isDirectory()) {
        return {
          ok: false,
          reason: "io-error",
          message: "Save target directory path exists and is not a directory.",
        };
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
      await mkdir(targetDir, { recursive: true });
      const createdStat = await lstat(targetDir);
      if (createdStat.isSymbolicLink()) {
        return {
          ok: false,
          reason: "symlink-target",
          message: "Refusing to save into a symbolic link target directory.",
        };
      }
    }
    const resolvedTarget = await resolveTargetPath(
      targetDir,
      sanitized.stem,
      sanitized.ext,
      options.overwrite === true,
    );
    if (!resolvedTarget.ok) {
      return resolvedTarget;
    }

    tempPath = join(targetDir, `.${resolvedTarget.filename}.${process.pid}.${randomUUID()}.tmp`);
    if (!isInsideDirectory(targetDir, tempPath)) {
      return {
        ok: false,
        reason: "path-escape",
        message: "Temporary write path escapes the plugin data directory.",
      };
    }

    const handle = await open(tempPath, "wx", 0o600);
    try {
      await handle.writeFile(options.data);
      await handle.sync();
    } finally {
      await handle.close();
    }

    await rename(tempPath, resolvedTarget.filePath);
    tempPath = undefined;

    return {
      ok: true,
      filename: resolvedTarget.filename,
      filePath: resolvedTarget.filePath,
      sizeBytes: options.data.byteLength,
    };
  } catch (err) {
    if (tempPath) {
      await unlink(tempPath).catch(() => undefined);
    }
    const detail = err instanceof Error ? err.message : "unknown IO error";
    return {
      ok: false,
      reason: "io-error",
      message: `Failed to save image: ${detail}`,
    };
  }
}
