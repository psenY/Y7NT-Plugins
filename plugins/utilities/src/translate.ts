/**
 * On-demand ONLY translator supporting `openai-compatible`, `deepl`, and `custom`.
 *
 * Security invariants:
 * - Disabled by default (`enableTranslate: false` => zero network calls).
 * - Enforces `https:` for all remote endpoints (`http:` allowed only for exact
 *   loopback hosts `127.0.0.1`, `localhost`, `[::1]`).
 * - `15 s` request timeout via `AbortController` (no polling, no intervals).
 * - Cancels `response.body` on non-2xx and oversized responses.
 * - `1 MiB` maximum response size guard.
 * - Never logs or leaks `translateApiKey`.
 */

import { type TranslateProvider, type UtilitiesConfig, redactSecret } from "./config";

export const TRANSLATE_TIMEOUT_MS = 15_000;
export const TRANSLATE_MAX_RESPONSE_BYTES = 1024 * 1024;
export const TRANSLATE_MAX_INPUT_CHARS = 16_000;

export type TranslateErrorReason =
  | "disabled"
  | "empty-text"
  | "text-too-long"
  | "missing-endpoint"
  | "invalid-endpoint"
  | "insecure-endpoint"
  | "timeout"
  | "aborted"
  | "http-error"
  | "response-too-large"
  | "invalid-response"
  | "network-error";

export type TranslateResult =
  | {
      ok: true;
      provider: TranslateProvider;
      targetLang: string;
      translatedText: string;
    }
  | {
      ok: false;
      reason: TranslateErrorReason;
      message: string;
      status?: number;
    };

export interface EndpointValidationResult {
  ok: true;
  url: string;
}

export interface EndpointValidationFailure {
  ok: false;
  reason: "missing-endpoint" | "invalid-endpoint" | "insecure-endpoint";
  message: string;
}

export interface TranslateOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
  targetLang?: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Validates that a translation endpoint uses `https:`, except for exact loopback
 * hosts (`127.0.0.1`, `localhost`, `[::1]`) where `http:` is permitted for local tests.
 */
export function validateTranslateEndpoint(
  rawEndpoint: string,
): EndpointValidationResult | EndpointValidationFailure {
  const trimmed = rawEndpoint.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      reason: "missing-endpoint",
      message: "Translation endpoint is not configured.",
    };
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return {
      ok: false,
      reason: "invalid-endpoint",
      message: "Translation endpoint contains invalid control characters.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      reason: "invalid-endpoint",
      message: "Translation endpoint is not a valid URL.",
    };
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      reason: "invalid-endpoint",
      message: "Translation endpoint must not embed credentials.",
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (host.length === 0) {
    return {
      ok: false,
      reason: "invalid-endpoint",
      message: "Translation endpoint is missing a hostname.",
    };
  }

  if (parsed.protocol === "https:") {
    return { ok: true, url: parsed.toString() };
  }

  if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(host)) {
    return { ok: true, url: parsed.toString() };
  }

  return {
    ok: false,
    reason: "insecure-endpoint",
    message: "Translation endpoint must use https: (http: is only allowed for localhost/127.0.0.1/[::1]).",
  };
}

function resolveProviderUrl(provider: TranslateProvider, baseUrl: string): string {
  const parsed = new URL(baseUrl);
  const path = parsed.pathname.replace(/\/+$/, "");

  if (provider === "openai-compatible") {
    if (path === "") {
      parsed.pathname = "/v1/chat/completions";
    } else if (path.endsWith("/v1")) {
      parsed.pathname = `${path}/chat/completions`;
    }
    return parsed.toString();
  }

  if (provider === "deepl") {
    if (path === "") {
      parsed.pathname = "/v2/translate";
    }
    return parsed.toString();
  }

  return parsed.toString();
}

export function normalizeDeeplTargetLang(targetLang: string): string {
  const key = targetLang.trim().toLowerCase();
  switch (key) {
    case "zh":
    case "zh-cn":
    case "zh-sg":
    case "zh-hans":
      return "ZH-HANS";
    case "zh-tw":
    case "zh-hk":
    case "zh-hant":
      return "ZH-HANT";
    case "en":
      return "EN";
    case "en-us":
      return "EN-US";
    case "en-gb":
      return "EN-GB";
    case "pt":
    case "pt-br":
      return "PT-BR";
    case "pt-pt":
      return "PT-PT";
    default:
      return targetLang.trim().toUpperCase();
  }
}

function buildRequest(
  provider: TranslateProvider,
  text: string,
  targetLang: string,
  model: string,
  apiKey: string,
): { headers: Record<string, string>; body: string } {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };

  if (provider === "deepl") {
    if (apiKey.length > 0) {
      headers.authorization = `DeepL-Auth-Key ${apiKey}`;
    }
    return {
      headers,
      body: JSON.stringify({
        text: [text],
        target_lang: normalizeDeeplTargetLang(targetLang),
      }),
    };
  }

  if (apiKey.length > 0) {
    headers.authorization = `Bearer ${apiKey}`;
  }

  if (provider === "openai-compatible") {
    return {
      headers,
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          {
            role: "system",
            content: `Translate the user's text into ${targetLang}. Reply with the translation only.`,
          },
          {
            role: "user",
            content: text,
          },
        ],
      }),
    };
  }

  return {
    headers,
    body: JSON.stringify({
      text,
      targetLang,
      model,
    }),
  };
}

function extractTranslatedText(
  provider: TranslateProvider,
  payload: unknown,
): string | undefined {
  if (!payload || typeof payload !== "object") {
    return undefined;
  }
  const obj = payload as Record<string, unknown>;

  if (provider === "openai-compatible") {
    const choices = obj.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      return undefined;
    }
    const first = choices[0];
    if (!first || typeof first !== "object") {
      return undefined;
    }
    const message = (first as Record<string, unknown>).message;
    if (!message || typeof message !== "object") {
      return undefined;
    }
    const content = (message as Record<string, unknown>).content;
    return typeof content === "string" && content.trim().length > 0
      ? content.trim()
      : undefined;
  }

  if (provider === "deepl") {
    const translations = obj.translations;
    if (!Array.isArray(translations) || translations.length === 0) {
      return undefined;
    }
    const first = translations[0];
    if (!first || typeof first !== "object") {
      return undefined;
    }
    const text = (first as Record<string, unknown>).text;
    return typeof text === "string" && text.trim().length > 0
      ? text.trim()
      : undefined;
  }

  for (const field of ["translatedText", "translation", "result", "text"]) {
    const val = obj[field];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

async function cancelResponseBodySafely(response: Response): Promise<void> {
  try {
    if (response.body && typeof response.body.cancel === "function") {
      await response.body.cancel();
    }
  } catch {
    // Best-effort stream cleanup.
  }
}

async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; reason: "response-too-large" }> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await cancelResponseBodySafely(response);
      return { ok: false, reason: "response-too-large" };
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, reason: "response-too-large" };
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, text: new TextDecoder("utf-8").decode(merged) };
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    return { ok: false, reason: "response-too-large" };
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(buffer) };
}

/**
 * Translates text on-demand using the configured provider.
 * Always fails closed when disabled and never leaks `config.translateApiKey`.
 */
export async function translateText(
  text: string,
  config: UtilitiesConfig,
  options: TranslateOptions = {},
): Promise<TranslateResult> {
  if (!config.enableTranslate) {
    return {
      ok: false,
      reason: "disabled",
      message: "Translation is disabled in plugin configuration.",
    };
  }

  if (typeof text !== "string" || text.trim().length === 0) {
    return {
      ok: false,
      reason: "empty-text",
      message: "Cannot translate empty text.",
    };
  }

  const trimmedText = text.trim();
  if (trimmedText.length > TRANSLATE_MAX_INPUT_CHARS) {
    return {
      ok: false,
      reason: "text-too-long",
      message: `Input text exceeds maximum length (${TRANSLATE_MAX_INPUT_CHARS} characters).`,
    };
  }

  const endpointCheck = validateTranslateEndpoint(config.translateEndpoint);
  if (!endpointCheck.ok) {
    return endpointCheck;
  }

  const targetLang = (options.targetLang ?? config.targetLang).trim() || "zh-CN";
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      reason: "network-error",
      message: "Fetch API is not available in this runtime.",
    };
  }

  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : TRANSLATE_TIMEOUT_MS;
  const maxBytes =
    typeof options.maxResponseBytes === "number" && options.maxResponseBytes > 0
      ? options.maxResponseBytes
      : TRANSLATE_MAX_RESPONSE_BYTES;

  const requestUrl = resolveProviderUrl(config.translateProvider, endpointCheck.url);
  const { headers, body } = buildRequest(
    config.translateProvider,
    trimmedText,
    targetLang,
    config.translateModel,
    config.translateApiKey,
  );

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = (): void => {
    controller.abort();
  };

  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      return {
        ok: false,
        reason: "aborted",
        message: "Translation request was aborted.",
      };
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const response = await fetchImpl(requestUrl, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
      redirect: "error",
    });

    if (!response.ok) {
      await cancelResponseBodySafely(response);
      return {
        ok: false,
        reason: "http-error",
        status: response.status,
        message: redactSecret(
          `Translation request failed with HTTP ${response.status}.`,
          config.translateApiKey,
        ),
      };
    }

    const bodyResult = await readResponseTextWithLimit(response, maxBytes);
    if (!bodyResult.ok) {
      return {
        ok: false,
        reason: "response-too-large",
        message: `Translation response exceeded maximum size (${maxBytes} bytes).`,
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyResult.text);
    } catch {
      return {
        ok: false,
        reason: "invalid-response",
        message: "Translation provider returned invalid JSON.",
      };
    }

    const translatedText = extractTranslatedText(config.translateProvider, parsed);
    if (!translatedText) {
      return {
        ok: false,
        reason: "invalid-response",
        message: "Translation provider response did not contain translated text.",
      };
    }

    return {
      ok: true,
      provider: config.translateProvider,
      targetLang,
      translatedText: redactSecret(translatedText, config.translateApiKey),
    };
  } catch (err) {
    if (timedOut) {
      return {
        ok: false,
        reason: "timeout",
        message: `Translation request timed out after ${timeoutMs} ms.`,
      };
    }
    if (controller.signal.aborted) {
      return {
        ok: false,
        reason: "aborted",
        message: "Translation request was aborted.",
      };
    }
    const rawMsg = err instanceof Error ? err.message : "unknown network error";
    return {
      ok: false,
      reason: "network-error",
      message: redactSecret(`Translation request failed: ${rawMsg}`, config.translateApiKey),
    };
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}
