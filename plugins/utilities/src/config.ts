/**
 * Configuration types, defaults, normalization, IPC channel constants,
 * and secret-redaction helpers for `y7nt-utilities`.
 */

export type TranslateProvider = "openai-compatible" | "deepl" | "custom";

export interface UtilitiesConfig extends Record<string, unknown> {
  enableQrDecode: boolean;
  enableTranslate: boolean;
  translateProvider: TranslateProvider;
  translateEndpoint: string;
  translateApiKey: string;
  translateModel: string;
  targetLang: string;
  enableQuickSave: boolean;
}

/**
 * Safe subset exposed to preload/renderer processes.
 * `translateApiKey` is intentionally omitted so secrets never cross into renderer memory.
 */
export interface PublicUtilitiesConfig {
  enableQrDecode: boolean;
  enableTranslate: boolean;
  translateProvider: TranslateProvider;
  translateEndpoint: string;
  hasApiKey: boolean;
  translateModel: string;
  targetLang: string;
  enableQuickSave: boolean;
}

export const DEFAULT_UTILITIES_CONFIG: UtilitiesConfig = {
  enableQrDecode: true,
  enableTranslate: false,
  translateProvider: "openai-compatible",
  translateEndpoint: "",
  translateApiKey: "",
  translateModel: "gpt-4o-mini",
  targetLang: "zh-CN",
  enableQuickSave: true,
};

export const UTILITIES_IPC_CHANNELS = {
  GET_CONFIG: "y7nt-utilities:get-config",
  CONFIG_UPDATED: "y7nt-utilities:config-updated",
  TRANSLATE: "y7nt-utilities:translate",
  OPEN_QR_URL: "y7nt-utilities:open-qr-url",
  QUICK_SAVE: "y7nt-utilities:quick-save",
} as const;

const VALID_PROVIDERS = new Set<TranslateProvider>([
  "openai-compatible",
  "deepl",
  "custom",
]);

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asTrimmedString(value: unknown, fallback: string, maxLen = 4096): string {
  if (typeof value !== "string") {
    return fallback;
  }
  const trimmed = value.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function asProvider(value: unknown, fallback: TranslateProvider): TranslateProvider {
  if (typeof value === "string" && VALID_PROVIDERS.has(value as TranslateProvider)) {
    return value as TranslateProvider;
  }
  return fallback;
}

export function normalizeConfig(
  raw: Partial<Record<string, unknown>> | null | undefined,
): UtilitiesConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_UTILITIES_CONFIG };
  }
  return {
    enableQrDecode: asBoolean(raw.enableQrDecode, DEFAULT_UTILITIES_CONFIG.enableQrDecode),
    enableTranslate: asBoolean(raw.enableTranslate, DEFAULT_UTILITIES_CONFIG.enableTranslate),
    translateProvider: asProvider(
      raw.translateProvider,
      DEFAULT_UTILITIES_CONFIG.translateProvider,
    ),
    translateEndpoint: asTrimmedString(
      raw.translateEndpoint,
      DEFAULT_UTILITIES_CONFIG.translateEndpoint,
      2048,
    ),
    translateApiKey: asTrimmedString(
      raw.translateApiKey,
      DEFAULT_UTILITIES_CONFIG.translateApiKey,
      2048,
    ),
    translateModel:
      asTrimmedString(raw.translateModel, DEFAULT_UTILITIES_CONFIG.translateModel, 256) ||
      DEFAULT_UTILITIES_CONFIG.translateModel,
    targetLang:
      asTrimmedString(raw.targetLang, DEFAULT_UTILITIES_CONFIG.targetLang, 32) ||
      DEFAULT_UTILITIES_CONFIG.targetLang,
    enableQuickSave: asBoolean(raw.enableQuickSave, DEFAULT_UTILITIES_CONFIG.enableQuickSave),
  };
}

export function redactConfigForRenderer(config: UtilitiesConfig): PublicUtilitiesConfig {
  return {
    enableQrDecode: config.enableQrDecode,
    enableTranslate: config.enableTranslate,
    translateProvider: config.translateProvider,
    translateEndpoint: config.translateEndpoint,
    hasApiKey: config.translateApiKey.length > 0,
    translateModel: config.translateModel,
    targetLang: config.targetLang,
    enableQuickSave: config.enableQuickSave,
  };
}

export function normalizePublicConfig(
  raw: Partial<Record<string, unknown>> | null | undefined,
): PublicUtilitiesConfig {
  if (!raw || typeof raw !== "object") {
    return redactConfigForRenderer(DEFAULT_UTILITIES_CONFIG);
  }
  return {
    enableQrDecode: asBoolean(raw.enableQrDecode, DEFAULT_UTILITIES_CONFIG.enableQrDecode),
    enableTranslate: asBoolean(raw.enableTranslate, DEFAULT_UTILITIES_CONFIG.enableTranslate),
    translateProvider: asProvider(
      raw.translateProvider,
      DEFAULT_UTILITIES_CONFIG.translateProvider,
    ),
    translateEndpoint: asTrimmedString(
      raw.translateEndpoint,
      DEFAULT_UTILITIES_CONFIG.translateEndpoint,
      2048,
    ),
    hasApiKey: asBoolean(raw.hasApiKey, false),
    translateModel:
      asTrimmedString(raw.translateModel, DEFAULT_UTILITIES_CONFIG.translateModel, 256) ||
      DEFAULT_UTILITIES_CONFIG.translateModel,
    targetLang:
      asTrimmedString(raw.targetLang, DEFAULT_UTILITIES_CONFIG.targetLang, 32) ||
      DEFAULT_UTILITIES_CONFIG.targetLang,
    enableQuickSave: asBoolean(raw.enableQuickSave, DEFAULT_UTILITIES_CONFIG.enableQuickSave),
  };
}

/**
 * Redacts an API key (and any Bearer / DeepL-Auth-Key token patterns) from arbitrary text.
 */
export function redactSecret(message: string, secret?: string): string {
  let out = message;
  if (typeof secret === "string" && secret.length > 0) {
    out = out.split(secret).join("[REDACTED]");
  }
  out = out.replace(/Bearer\s+[^\s"',;]+/gi, "Bearer [REDACTED]");
  out = out.replace(/DeepL-Auth-Key\s+[^\s"',;]+/gi, "DeepL-Auth-Key [REDACTED]");
  return out;
}
