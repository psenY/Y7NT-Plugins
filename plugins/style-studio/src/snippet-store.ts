import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  watch,
  writeSync,
  type FSWatcher,
} from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import {
  MAX_SNIPPET_BYTES,
  SNIPPET_DIR_NAME,
  type SnippetEntry,
  type SnippetReadWarning,
} from "./types";

const MAX_SNIPPET_NAME_LENGTH = 128;
const INVALID_FILENAME_CHARS_RE = /[\u0000-\u001f\u007f<>:"/\\|?*]/;
const WINDOWS_RESERVED_STEM_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const DEFAULT_WATCH_DEBOUNCE_MS = 120;

export class SnippetStoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SnippetStoreError";
    this.code = code;
  }
}

export function validateSnippetName(rawName: string): string {
  if (typeof rawName !== "string") {
    throw new SnippetStoreError("INVALID_NAME", "Snippet name must be a string.");
  }
  const trimmed = rawName.trim();
  if (trimmed.length === 0 || trimmed !== rawName) {
    throw new SnippetStoreError("INVALID_NAME", "Snippet name must not be empty or padded with whitespace.");
  }
  if (trimmed.length > MAX_SNIPPET_NAME_LENGTH) {
    throw new SnippetStoreError("INVALID_NAME", `Snippet name exceeds ${MAX_SNIPPET_NAME_LENGTH} characters.`);
  }
  if (INVALID_FILENAME_CHARS_RE.test(trimmed)) {
    throw new SnippetStoreError("INVALID_NAME", "Snippet name contains forbidden characters.");
  }
  if (trimmed.includes("..")) {
    throw new SnippetStoreError("PATH_TRAVERSAL", "Snippet name must not contain traversal segments.");
  }
  if (trimmed.startsWith(".")) {
    throw new SnippetStoreError("INVALID_NAME", "Hidden dotfiles are not allowed as snippets.");
  }
  if (trimmed.endsWith(".") || trimmed.endsWith(" ")) {
    throw new SnippetStoreError("INVALID_NAME", "Snippet name must not end with a dot or space.");
  }
  if (extname(trimmed).toLowerCase() !== ".css") {
    throw new SnippetStoreError("INVALID_EXTENSION", "Snippet filename must end with .css.");
  }
  const stem = trimmed.slice(0, -4);
  if (stem.length === 0) {
    throw new SnippetStoreError("INVALID_NAME", "Snippet filename stem must not be empty.");
  }
  if (WINDOWS_RESERVED_STEM_RE.test(stem.split(".")[0] ?? "")) {
    throw new SnippetStoreError("INVALID_NAME", "Snippet name uses a reserved device name.");
  }
  return trimmed;
}

export function parseEnabledSnippets(raw: string | readonly string[] | undefined): string[] {
  const parts =
    typeof raw === "string"
      ? raw.split(",")
      : Array.isArray(raw)
        ? raw
        : [];
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const part of parts) {
    if (typeof part !== "string") continue;
    const candidate = part.trim();
    if (candidate.length === 0) continue;
    try {
      const valid = validateSnippetName(candidate);
      if (!seen.has(valid)) {
        seen.add(valid);
        ordered.push(valid);
      }
    } catch {
      // Ignore invalid entries from persisted config safely.
    }
  }
  return ordered;
}

export function serializeEnabledSnippets(names: readonly string[]): string {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const name of names) {
    const valid = validateSnippetName(name);
    if (!seen.has(valid)) {
      seen.add(valid);
      clean.push(valid);
    }
  }
  return clean.join(",");
}

export function setSnippetEnabledInOrder(
  currentOrder: string | readonly string[],
  name: string,
  enabled: boolean,
): string[] {
  const valid = validateSnippetName(name);
  const list = parseEnabledSnippets(currentOrder).filter((item) => item !== valid);
  if (enabled) {
    list.push(valid);
  }
  return list;
}

export function reorderEnabledSnippets(
  requestedOrder: readonly string[],
  availableNames: readonly string[],
): string[] {
  const allowed = new Set(availableNames);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of requestedOrder) {
    const valid = validateSnippetName(item);
    if (allowed.has(valid) && !seen.has(valid)) {
      seen.add(valid);
      result.push(valid);
    }
  }
  return result;
}

function isContained(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function resolveRealPathStrict(targetPath: string): string {
  return typeof realpathSync.native === "function"
    ? realpathSync.native(targetPath)
    : realpathSync(targetPath);
}

export interface SnippetStoreSnapshot {
  snippets: SnippetEntry[];
  warnings: SnippetReadWarning[];
}

export type SnippetChangeListener = (snapshot: SnippetStoreSnapshot) => void;

export interface SnippetStoreOptions {
  dataDir: string;
  debounceMs?: number;
  maxBytes?: number;
  onError?: (err: Error) => void;
}

export class SnippetStore {
  readonly snippetsDir: string;
  readonly maxBytes: number;
  private readonly debounceMs: number;
  private readonly onError?: (err: Error) => void;
  private watcher: FSWatcher | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<SnippetChangeListener>();
  private disposed = false;

  constructor(options: SnippetStoreOptions) {
    this.snippetsDir = resolve(join(options.dataDir, SNIPPET_DIR_NAME));
    this.maxBytes = options.maxBytes ?? MAX_SNIPPET_BYTES;
    this.debounceMs = options.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS;
    this.onError = options.onError;
  }

  ensureDir(): string {
    if (existsSync(this.snippetsDir)) {
      const stat = lstatSync(this.snippetsDir);
      if (stat.isSymbolicLink()) {
        throw new SnippetStoreError("SYMLINK_FORBIDDEN", "Snippets directory must not be a symlink.");
      }
      if (!stat.isDirectory()) {
        throw new SnippetStoreError("INVALID_DIR", "Snippets path is not a directory.");
      }
    } else {
      mkdirSync(this.snippetsDir, { recursive: true });
    }
    return resolveRealPathStrict(this.snippetsDir);
  }

  private resolveSafeTargetPath(name: string): { rootReal: string; targetPath: string } {
    const valid = validateSnippetName(name);
    const rootReal = this.ensureDir();
    const targetPath = resolve(join(this.snippetsDir, valid));

    const preRel = relative(resolve(this.snippetsDir), targetPath);
    if (preRel.startsWith("..") || isAbsolute(preRel) || preRel.includes("/") || preRel.includes("\\")) {
      throw new SnippetStoreError("PATH_TRAVERSAL", "Resolved snippet path escapes snippets directory.");
    }

    if (existsSync(targetPath)) {
      const stat = lstatSync(targetPath);
      if (stat.isSymbolicLink()) {
        throw new SnippetStoreError("SYMLINK_FORBIDDEN", "Symlinks are forbidden in snippets directory.");
      }
      if (!stat.isFile()) {
        throw new SnippetStoreError("INVALID_FILE", "Snippet target must be a regular file.");
      }
      const targetReal = resolveRealPathStrict(targetPath);
      if (!isContained(rootReal, targetReal)) {
        throw new SnippetStoreError("SYMLINK_ESCAPE", "Snippet real path escapes snippets directory.");
      }
    }

    return { rootReal, targetPath };
  }

  list(enabledOrder: string | readonly string[] = ""): SnippetStoreSnapshot {
    const rootReal = this.ensureDir();
    const orderList = parseEnabledSnippets(enabledOrder);
    const orderMap = new Map<string, number>();
    orderList.forEach((name, idx) => orderMap.set(name, idx));

    const warnings: SnippetReadWarning[] = [];
    const entries: SnippetEntry[] = [];
    const dirEntries = readdirSync(this.snippetsDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );

    for (const dirent of dirEntries) {
      // Skip atomic temp files created during concurrent writes.
      if (dirent.name.startsWith(".tmp-")) {
        continue;
      }

      const fullPath = join(this.snippetsDir, dirent.name);
      if (dirent.isSymbolicLink()) {
        warnings.push({ name: dirent.name, reason: "symlink-forbidden" });
        continue;
      }
      if (!dirent.isFile()) {
        continue;
      }

      let validName: string;
      try {
        validName = validateSnippetName(dirent.name);
      } catch (err) {
        warnings.push({
          name: dirent.name,
          reason: err instanceof SnippetStoreError ? err.code : "invalid-name",
        });
        continue;
      }

      try {
        const stat = lstatSync(fullPath);
        if (stat.isSymbolicLink()) {
          warnings.push({ name: validName, reason: "symlink-forbidden" });
          continue;
        }
        if (!stat.isFile()) {
          continue;
        }
        const realFile = resolveRealPathStrict(fullPath);
        if (!isContained(rootReal, realFile)) {
          warnings.push({ name: validName, reason: "symlink-escape" });
          continue;
        }
        if (stat.size > this.maxBytes) {
          warnings.push({ name: validName, reason: "size-limit-exceeded" });
          continue;
        }
        const content = readFileSync(fullPath, "utf8");
        const byteLength = Buffer.byteLength(content, "utf8");
        if (byteLength > this.maxBytes) {
          warnings.push({ name: validName, reason: "size-limit-exceeded" });
          continue;
        }
        const orderIndex = orderMap.get(validName);
        entries.push({
          name: validName,
          css: content,
          sizeBytes: byteLength,
          updatedAt: Math.round(stat.mtimeMs),
          enabled: orderIndex !== undefined,
          order: orderIndex ?? Number.MAX_SAFE_INTEGER,
        });
      } catch {
        warnings.push({ name: validName, reason: "read-error" });
      }
    }

    entries.sort((a, b) => {
      if (a.enabled !== b.enabled) {
        return a.enabled ? -1 : 1;
      }
      if (a.enabled && b.enabled && a.order !== b.order) {
        return a.order - b.order;
      }
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });

    // Normalize display order indices for disabled entries too.
    const normalizedEntries = entries.map((entry, idx) => ({
      ...entry,
      order: entry.enabled ? entry.order : orderList.length + idx,
    }));

    return { snippets: normalizedEntries, warnings };
  }

  readSnippet(name: string): string {
    const { targetPath } = this.resolveSafeTargetPath(name);
    if (!existsSync(targetPath)) {
      throw new SnippetStoreError("NOT_FOUND", `Snippet "${name}" does not exist.`);
    }
    const stat = lstatSync(targetPath);
    if (stat.size > this.maxBytes) {
      throw new SnippetStoreError("SIZE_LIMIT", `Snippet "${name}" exceeds ${this.maxBytes} bytes.`);
    }
    const content = readFileSync(targetPath, "utf8");
    if (Buffer.byteLength(content, "utf8") > this.maxBytes) {
      throw new SnippetStoreError("SIZE_LIMIT", `Snippet "${name}" exceeds ${this.maxBytes} bytes.`);
    }
    return content;
  }

  writeSnippet(name: string, content: string): { name: string; sizeBytes: number } {
    if (typeof content !== "string") {
      throw new SnippetStoreError("INVALID_CONTENT", "Snippet content must be a string.");
    }
    const sizeBytes = Buffer.byteLength(content, "utf8");
    if (sizeBytes > this.maxBytes) {
      throw new SnippetStoreError(
        "SIZE_LIMIT",
        `Snippet "${name}" is ${sizeBytes} bytes, exceeding the ${this.maxBytes} byte limit.`,
      );
    }

    const { rootReal, targetPath } = this.resolveSafeTargetPath(name);
    const validName = validateSnippetName(name);
    const nonce = randomBytes(8).toString("hex");
    const tmpName = `.tmp-${process.pid}-${nonce}.css`;
    const tmpPath = resolve(join(rootReal, tmpName));

    let fd: number | undefined;
    try {
      fd = openSync(tmpPath, "wx", 0o600);
      writeSync(fd, content, undefined, "utf8");
      closeSync(fd);
      fd = undefined;

      // Re-verify target wasn't swapped for a symlink between checks.
      if (existsSync(targetPath) && lstatSync(targetPath).isSymbolicLink()) {
        throw new SnippetStoreError("SYMLINK_FORBIDDEN", "Refusing to overwrite a symlink.");
      }

      renameSync(tmpPath, targetPath);
      return { name: validName, sizeBytes };
    } catch (err) {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // ignore close failure
        }
      }
      if (existsSync(tmpPath)) {
        try {
          unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
      throw err;
    }
  }

  deleteSnippet(name: string): boolean {
    const { targetPath } = this.resolveSafeTargetPath(name);
    if (!existsSync(targetPath)) {
      return false;
    }
    const stat = lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      throw new SnippetStoreError("SYMLINK_FORBIDDEN", "Refusing to delete a symlink.");
    }
    unlinkSync(targetPath);
    return true;
  }

  onChange(listener: SnippetChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  startWatching(getEnabledOrder: () => string | readonly string[] = () => ""): void {
    if (this.disposed || this.watcher) {
      return;
    }
    this.ensureDir();

    const scheduleReload = () => {
      if (this.disposed) return;
      if (this.debounceTimer !== undefined) {
        clearTimeout(this.debounceTimer);
      }
      const timer = setTimeout(() => {
        this.debounceTimer = undefined;
        if (this.disposed) return;
        try {
          const snapshot = this.list(getEnabledOrder());
          for (const listener of this.listeners) {
            try {
              listener(snapshot);
            } catch (err) {
              this.reportError(err);
            }
          }
        } catch (err) {
          this.reportError(err);
        }
      }, this.debounceMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      this.debounceTimer = timer;
    };

    try {
      const watcher = watch(this.snippetsDir, { persistent: false }, (_eventType, filename) => {
        if (typeof filename === "string" && filename.startsWith(".tmp-")) {
          return;
        }
        scheduleReload();
      });
      watcher.on("error", (err) => {
        this.reportError(err);
      });
      this.watcher = watcher;
    } catch (err) {
      this.reportError(err);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore close failure
      }
      this.watcher = undefined;
    }
    this.listeners.clear();
  }

  private reportError(err: unknown): void {
    if (this.onError) {
      this.onError(err instanceof Error ? err : new Error(String(err)));
    }
  }
}
