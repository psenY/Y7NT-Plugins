export const REDACTED_VALUE = "[REDACTED]";

export interface RedactOptions {
  maxDepth?: number;
  maxArrayLength?: number;
  maxObjectKeys?: number;
  maxStringLength?: number;
}

const DEFAULT_MAX_DEPTH = 10;
const DEFAULT_MAX_ARRAY_LENGTH = 100;
const DEFAULT_MAX_OBJECT_KEYS = 80;
const DEFAULT_MAX_STRING_LENGTH = 2048;

/**
 * Normalized (lowercase, separators stripped) key names that are always redacted.
 */
const SENSITIVE_KEY_EXACT = new Set([
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authtoken",
  "csrftoken",
  "bottoken",
  "secret",
  "clientsecret",
  "appsecret",
  "webhooksecret",
  "password",
  "passwd",
  "pwd",
  "passphrase",
  "authorization",
  "proxyauthorization",
  "auth",
  "cookie",
  "setcookie",
  "apikey",
  "xapikey",
  "privatekey",
  "signingkey",
  "sessionid",
  "sessionkey",
  "skey",
  "pskey",
  "clientkey",
  "gtk",
  "bkn",
  "uin",
  "selfuin",
  "targetuin",
  "useruin",
  "senderuin",
  "uid",
  "selfuid",
  "targetuid",
  "useruid",
  "senderuid",
  "account",
  "accountid",
  "credential",
  "credentials",
  "jwt",
  "bearer",
]);

const SENSITIVE_KEY_FRAGMENTS = [
  "token",
  "secret",
  "password",
  "passwd",
  "authorization",
  "cookie",
  "apikey",
  "privatekey",
  "credential",
  "skey",
  "pskey",
  "clientkey",
  "accountid",
];

const BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9\-._~+/]+=*/gi;
const BASIC_RE = /\b(Basic)\s+[A-Za-z0-9+/=]{6,}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const HEADER_KV_RE =
  /\b(authorization|proxy-authorization|cookie|set-cookie)\s*:\s*[^\r\n]+/gi;
const INLINE_KV_RE =
  /\b(token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|secret|client[_-]?secret|app[_-]?secret|webhook[_-]?secret|signing[_-]?key|session[_-]?id|password|passwd|pwd|authorization|cookie|set-cookie|api[_-]?key|x-api-key|uin|self[_-]?uin|sender[_-]?uin|target[_-]?uin|user[_-]?uin|uid|self[_-]?uid|sender[_-]?uid|target[_-]?uid|user[_-]?uid|account|account[_-]?id|skey|pskey|clientkey|bkn|gtk)\s*([:=])\s*(?:"([^"]*)"|'([^']*)'|([^\s,&;}\]]+))/gi;
const JSON_KV_RE =
  /("(?:token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|secret|client[_-]?secret|app[_-]?secret|webhook[_-]?secret|signing[_-]?key|session[_-]?id|password|passwd|pwd|authorization|cookie|set-cookie|api[_-]?key|x-api-key|uin|self[_-]?uin|sender[_-]?uin|target[_-]?uin|user[_-]?uin|uid|self[_-]?uid|sender[_-]?uid|target[_-]?uid|user[_-]?uid|account|account[_-]?id|skey|pskey|clientkey|bkn|gtk)"\s*:\s*)(?:"[^"]*"|\d+)/gi;

const URL_SENSITIVE_PARAMS = new Set([
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "auth",
  "authorization",
  "secret",
  "password",
  "passwd",
  "pwd",
  "cookie",
  "api_key",
  "apikey",
  "key",
  "uin",
  "uid",
  "account",
  "account_id",
  "skey",
  "pskey",
  "sig",
  "signature",
]);

export function normalizeFieldKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeFieldKey(key);
  if (normalized.length === 0) return false;
  if (SENSITIVE_KEY_EXACT.has(normalized)) return true;
  if (normalized === "uin" || normalized.endsWith("uin") || normalized.startsWith("uin")) {
    return true;
  }
  if (normalized === "uid" || normalized.endsWith("uid") || normalized.startsWith("uid")) {
    // Avoid false positives like "fluid" / "build" / "rebuild" / "guid" / "uuid"
    if (
      normalized === "fluid" ||
      normalized === "build" ||
      normalized === "rebuild" ||
      normalized === "guid" ||
      normalized === "uuid" ||
      normalized.endsWith("guid") ||
      normalized.endsWith("uuid")
    ) {
      return false;
    }
    return true;
  }
  if (normalized === "account" || normalized.endsWith("account") || normalized.startsWith("account")) {
    return true;
  }
  for (const fragment of SENSITIVE_KEY_FRAGMENTS) {
    if (normalized.includes(fragment)) {
      return true;
    }
  }
  return false;
}

export function redactUrlString(raw: string): string {
  try {
    const parsed = new URL(raw);
    let mutated = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (URL_SENSITIVE_PARAMS.has(key.toLowerCase()) || isSensitiveKey(key)) {
        parsed.searchParams.set(key, REDACTED_VALUE);
        mutated = true;
      }
    }
    if (parsed.username !== "" || parsed.password !== "") {
      parsed.username = REDACTED_VALUE;
      parsed.password = REDACTED_VALUE;
      mutated = true;
    }
    return mutated ? parsed.toString() : raw;
  } catch {
    return raw;
  }
}

export function redactString(input: string, maxLength = DEFAULT_MAX_STRING_LENGTH): string {
  if (input.length === 0) return input;

  let output = input;

  if (output.includes("://")) {
    output = output.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (match) => redactUrlString(match));
  }

  output = output.replace(BEARER_RE, "$1 " + REDACTED_VALUE);
  output = output.replace(BASIC_RE, "$1 " + REDACTED_VALUE);
  output = output.replace(JWT_RE, REDACTED_VALUE);
  output = output.replace(HEADER_KV_RE, (_m, name: string) => `${name}: ${REDACTED_VALUE}`);
  output = output.replace(JSON_KV_RE, (_m, prefix: string) => `${prefix}"${REDACTED_VALUE}"`);
  output = output.replace(
    INLINE_KV_RE,
    (_m, name: string, sep: string, dbl?: string, sgl?: string) => {
      if (dbl !== undefined) return `${name}${sep}"${REDACTED_VALUE}"`;
      if (sgl !== undefined) return `${name}${sep}'${REDACTED_VALUE}'`;
      return `${name}${sep}${REDACTED_VALUE}`;
    },
  );

  if (output.length > maxLength) {
    return `${output.slice(0, maxLength)}…[truncated:${output.length}]`;
  }
  return output;
}

function redactRecursive(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  opts: Required<RedactOptions>,
): unknown {
  if (value === null || value === undefined) return value;

  const t = typeof value;
  if (t === "string") {
    return redactString(value as string, opts.maxStringLength);
  }
  if (t === "number" || t === "boolean") {
    return value;
  }
  if (t === "bigint") {
    return `[BigInt:${(value as bigint).toString()}]`;
  }
  if (t === "symbol") {
    return String(value);
  }
  if (t === "function") {
    const fnName = (value as { name?: string }).name || "anonymous";
    return `[Function:${fnName}]`;
  }

  const obj = value as object;
  if (seen.has(obj)) {
    return "[Circular]";
  }
  if (depth >= opts.maxDepth) {
    return "[MaxDepth]";
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "[Invalid Date]" : value.toISOString();
  }
  if (value instanceof RegExp) {
    return value.toString();
  }
  if (value instanceof Uint8Array) {
    return `[Uint8Array:${value.byteLength}B]`;
  }
  if (value instanceof ArrayBuffer) {
    return `[ArrayBuffer:${value.byteLength}B]`;
  }
  if (ArrayBuffer.isView(value)) {
    return `[ArrayBufferView:${value.byteLength}B]`;
  }
  if (value instanceof Error) {
    return {
      name: redactString(value.name, opts.maxStringLength),
      message: redactString(value.message, opts.maxStringLength),
    };
  }

  seen.add(obj);
  try {
    if (Array.isArray(value)) {
      const limit = Math.min(value.length, opts.maxArrayLength);
      const out: unknown[] = [];
      for (let i = 0; i < limit; i++) {
        out.push(redactRecursive(value[i], depth + 1, seen, opts));
      }
      if (value.length > limit) {
        out.push(`[+${value.length - limit} items]`);
      }
      return out;
    }

    if (value instanceof Set) {
      const out: unknown[] = [];
      let count = 0;
      for (const entry of value) {
        if (count >= opts.maxArrayLength) {
          out.push(`[+${value.size - count} items]`);
          break;
        }
        out.push(redactRecursive(entry, depth + 1, seen, opts));
        count++;
      }
      return out;
    }

    if (value instanceof Map) {
      const out: Record<string, unknown> = {};
      let count = 0;
      for (const [k, v] of value.entries()) {
        if (count >= opts.maxObjectKeys) {
          out["__truncated__"] = `[+${value.size - count} entries]`;
          break;
        }
        const keyStr = String(k);
        out[keyStr] = isSensitiveKey(keyStr)
          ? REDACTED_VALUE
          : redactRecursive(v, depth + 1, seen, opts);
        count++;
      }
      return out;
    }

    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const out: Record<string, unknown> = {};
    const limit = Math.min(keys.length, opts.maxObjectKeys);
    for (let i = 0; i < limit; i++) {
      const key = keys[i];
      if (key === undefined) continue;
      if (isSensitiveKey(key)) {
        out[key] = REDACTED_VALUE;
      } else {
        out[key] = redactRecursive(record[key], depth + 1, seen, opts);
      }
    }
    if (keys.length > limit) {
      out["__truncated__"] = `[+${keys.length - limit} keys]`;
    }
    return out;
  } finally {
    seen.delete(obj);
  }
}

export function redactValue<T = unknown>(value: T, options: RedactOptions = {}): unknown {
  const opts: Required<RedactOptions> = {
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxArrayLength: options.maxArrayLength ?? DEFAULT_MAX_ARRAY_LENGTH,
    maxObjectKeys: options.maxObjectKeys ?? DEFAULT_MAX_OBJECT_KEYS,
    maxStringLength: options.maxStringLength ?? DEFAULT_MAX_STRING_LENGTH,
  };
  return redactRecursive(value, 0, new WeakSet<object>(), opts);
}

/**
 * Shallow-safe bounded preview serializer used when redaction is explicitly disabled.
 * Still handles circular references, BigInt, binary views, and depth limits safely.
 */
export function sanitizePreviewOnly(value: unknown, options: RedactOptions = {}): unknown {
  const opts: Required<RedactOptions> = {
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxArrayLength: options.maxArrayLength ?? DEFAULT_MAX_ARRAY_LENGTH,
    maxObjectKeys: options.maxObjectKeys ?? DEFAULT_MAX_OBJECT_KEYS,
    maxStringLength: options.maxStringLength ?? DEFAULT_MAX_STRING_LENGTH,
  };
  return cloneBounded(value, 0, new WeakSet<object>(), opts);
}

function cloneBounded(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  opts: Required<RedactOptions>,
): unknown {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string") {
    const s = value as string;
    return s.length > opts.maxStringLength
      ? `${s.slice(0, opts.maxStringLength)}…[truncated:${s.length}]`
      : s;
  }
  if (t === "number" || t === "boolean") return value;
  if (t === "bigint") return `[BigInt:${(value as bigint).toString()}]`;
  if (t === "symbol") return String(value);
  if (t === "function") return `[Function:${(value as { name?: string }).name || "anonymous"}]`;

  const obj = value as object;
  if (seen.has(obj)) return "[Circular]";
  if (depth >= opts.maxDepth) return "[MaxDepth]";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "[Invalid Date]" : value.toISOString();
  if (value instanceof RegExp) return value.toString();
  if (value instanceof Uint8Array) return `[Uint8Array:${value.byteLength}B]`;
  if (value instanceof ArrayBuffer) return `[ArrayBuffer:${value.byteLength}B]`;
  if (ArrayBuffer.isView(value)) return `[ArrayBufferView:${value.byteLength}B]`;
  if (value instanceof Error) return { name: value.name, message: value.message };

  seen.add(obj);
  try {
    if (Array.isArray(value)) {
      const limit = Math.min(value.length, opts.maxArrayLength);
      const out: unknown[] = [];
      for (let i = 0; i < limit; i++) {
        out.push(cloneBounded(value[i], depth + 1, seen, opts));
      }
      if (value.length > limit) out.push(`[+${value.length - limit} items]`);
      return out;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const out: Record<string, unknown> = {};
    const limit = Math.min(keys.length, opts.maxObjectKeys);
    for (let i = 0; i < limit; i++) {
      const key = keys[i];
      if (key === undefined) continue;
      out[key] = cloneBounded(record[key], depth + 1, seen, opts);
    }
    if (keys.length > limit) out["__truncated__"] = `[+${keys.length - limit} keys]`;
    return out;
  } finally {
    seen.delete(obj);
  }
}
