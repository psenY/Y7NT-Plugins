/**
 * Shared configuration schema, defaults, normalization, and IPC channel constants
 * for `y7nt-essentials`.
 *
 * Strictly browser-safe (zero Node / Electron imports).
 */

export interface EssentialsConfig extends Record<string, unknown> {
  directLink: boolean;
  customBrowserPath: string;
  windowOnTop: boolean;
  markdownRender: boolean;
  uiDeclutter: boolean;
  demoPrivacyMode: boolean;
  quietUpdate: boolean;
}

export const PLUGIN_ID = "y7nt-essentials";

export const DEFAULT_ESSENTIALS_CONFIG: Readonly<EssentialsConfig> = Object.freeze({
  directLink: true,
  customBrowserPath: "",
  windowOnTop: true,
  markdownRender: true,
  uiDeclutter: false,
  demoPrivacyMode: false,
  quietUpdate: true,
});

export const ESSENTIALS_IPC_CHANNELS = Object.freeze({
  OPEN_EXTERNAL: "y7nt-essentials:direct-link:open",
  TOGGLE_PIN: "y7nt-essentials:window-pin:toggle",
  GET_PIN_STATE: "y7nt-essentials:window-pin:get-state",
  GET_CONFIG: "y7nt-essentials:config:get",
  CONFIG_UPDATED: "y7nt-essentials:config:updated",
});

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function readBrowserPath(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || hasControlChars(trimmed)) {
    return "";
  }
  return trimmed;
}

export function normalizeConfig(
  raw?: Partial<Record<string, unknown>> | null,
): EssentialsConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_ESSENTIALS_CONFIG };
  }
  return {
    directLink: readBoolean(raw.directLink, DEFAULT_ESSENTIALS_CONFIG.directLink),
    customBrowserPath: readBrowserPath(raw.customBrowserPath),
    windowOnTop: readBoolean(raw.windowOnTop, DEFAULT_ESSENTIALS_CONFIG.windowOnTop),
    markdownRender: readBoolean(raw.markdownRender, DEFAULT_ESSENTIALS_CONFIG.markdownRender),
    uiDeclutter: readBoolean(raw.uiDeclutter, DEFAULT_ESSENTIALS_CONFIG.uiDeclutter),
    demoPrivacyMode: readBoolean(raw.demoPrivacyMode, DEFAULT_ESSENTIALS_CONFIG.demoPrivacyMode),
    quietUpdate: readBoolean(raw.quietUpdate, DEFAULT_ESSENTIALS_CONFIG.quietUpdate),
  };
}
