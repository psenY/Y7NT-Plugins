/**
 * 100% local QR code decoder using Chromium 144 / Electron 40 native `BarcodeDetector`.
 *
 * Guarantees:
 * - Zero network uploads (decoding runs purely on the local device).
 * - Graceful capability-unavailable fallback when `BarcodeDetector` or `qr_code` is absent.
 * - Strict `http:` / `https:` URL validation before opening any decoded URL.
 */

export interface DetectedBarcodeLike {
  readonly rawValue: string;
  readonly format?: string;
}

export interface BarcodeDetectorInstanceLike {
  detect(source: unknown): Promise<DetectedBarcodeLike[]>;
}

export interface BarcodeDetectorConstructorLike {
  new (options?: { formats?: string[] }): BarcodeDetectorInstanceLike;
  getSupportedFormats?: () => Promise<string[]>;
}

export interface QrGlobalLike {
  BarcodeDetector?: BarcodeDetectorConstructorLike;
}

export interface QrDecodedEntry {
  rawValue: string;
  isUrlLike: boolean;
  isSafeUrl: boolean;
  safeUrl?: string;
  blockedReason?: string;
}

export type QrDecodeResult =
  | {
      ok: true;
      found: boolean;
      results: QrDecodedEntry[];
    }
  | {
      ok: false;
      reason: "disabled" | "unavailable" | "invalid-input" | "decode-error";
      message: string;
    };

export type QrUrlCheckResult =
  | {
      allowed: true;
      url: string;
    }
  | {
      allowed: false;
      reason: string;
    };

export type QrOpenUrlResult =
  | {
      ok: true;
      url: string;
    }
  | {
      ok: false;
      reason: string;
    };

// Detects scheme prefixes such as `javascript:`, `data:`, `file:`, `vbscript:`, `https:`, etc.
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
// Detects ASCII control characters (including CR/LF/TAB/NUL)
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Validates whether a decoded QR value is safe to open externally.
 * Only `http:` and `https:` URLs without control characters are allowed.
 */
export function checkQrUrlForOpen(rawValue: string): QrUrlCheckResult {
  if (typeof rawValue !== "string") {
    return { allowed: false, reason: "invalid-url" };
  }
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return { allowed: false, reason: "empty-url" };
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return { allowed: false, reason: "control-characters" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, reason: "malformed-url" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { allowed: false, reason: `blocked-protocol:${parsed.protocol}` };
  }

  if (parsed.hostname.length === 0) {
    return { allowed: false, reason: "missing-host" };
  }

  return { allowed: true, url: parsed.toString() };
}

/**
 * Annotates a decoded QR payload with URL safety metadata.
 * Plain text values are preserved without being treated as blocked URLs.
 */
export function inspectDecodedQrValue(rawValue: string): QrDecodedEntry {
  const trimmed = rawValue.trim();
  const isUrlLike = SCHEME_PREFIX_RE.test(trimmed) || /^\/\//.test(trimmed);

  if (!isUrlLike) {
    return {
      rawValue,
      isUrlLike: false,
      isSafeUrl: false,
    };
  }

  const check = checkQrUrlForOpen(trimmed);
  if (check.allowed) {
    return {
      rawValue,
      isUrlLike: true,
      isSafeUrl: true,
      safeUrl: check.url,
    };
  }

  return {
    rawValue,
    isUrlLike: true,
    isSafeUrl: false,
    blockedReason: check.reason,
  };
}

function getDefaultQrGlobal(): QrGlobalLike {
  return globalThis as unknown as QrGlobalLike;
}

export async function isQrDetectorAvailable(
  env: QrGlobalLike = getDefaultQrGlobal(),
): Promise<boolean> {
  const ctor = env.BarcodeDetector;
  if (typeof ctor !== "function") {
    return false;
  }
  if (typeof ctor.getSupportedFormats === "function") {
    try {
      const formats = await ctor.getSupportedFormats();
      if (Array.isArray(formats) && !formats.includes("qr_code")) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

export interface DecodeQrOptions {
  enabled?: boolean;
  env?: QrGlobalLike;
}

/**
 * Decodes QR code(s) from a local image source using native `BarcodeDetector`.
 * Never transmits image data over the network.
 */
export async function decodeQrLocal(
  source: unknown,
  options: DecodeQrOptions = {},
): Promise<QrDecodeResult> {
  if (options.enabled === false) {
    return {
      ok: false,
      reason: "disabled",
      message: "Local QR decoding is disabled.",
    };
  }

  if (source === null || source === undefined) {
    return {
      ok: false,
      reason: "invalid-input",
      message: "No image source provided for QR decoding.",
    };
  }

  const env = options.env ?? getDefaultQrGlobal();
  const ctor = env.BarcodeDetector;
  if (typeof ctor !== "function") {
    return {
      ok: false,
      reason: "unavailable",
      message: "Native BarcodeDetector API is not available in this runtime.",
    };
  }

  const supported = await isQrDetectorAvailable(env);
  if (!supported) {
    return {
      ok: false,
      reason: "unavailable",
      message: "BarcodeDetector does not support the qr_code format in this runtime.",
    };
  }

  try {
    const detector = new ctor({ formats: ["qr_code"] });
    const detected = await detector.detect(source);
    const list = Array.isArray(detected) ? detected : [];
    const results: QrDecodedEntry[] = [];

    for (const item of list) {
      if (item && typeof item.rawValue === "string" && item.rawValue.length > 0) {
        results.push(inspectDecodedQrValue(item.rawValue));
      }
    }

    return {
      ok: true,
      found: results.length > 0,
      results,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown decode error";
    return {
      ok: false,
      reason: "decode-error",
      message: `Local QR decode failed: ${detail}`,
    };
  }
}
