export interface StyleStudioConfig extends Record<string, unknown> {
  fontFamily: string;
  fontSizePx: number;
  bubbleRadiusPx: number;
  accentColor: string;
  wallpaperPath: string;
  wallpaperOpacity: number;
  enabledSnippets: string;
}

export const DEFAULT_STYLE_CONFIG: Readonly<StyleStudioConfig> = Object.freeze({
  fontFamily: "",
  fontSizePx: 14,
  bubbleRadiusPx: 10,
  accentColor: "",
  wallpaperPath: "",
  wallpaperOpacity: 0.15,
  enabledSnippets: "",
});

export const MAX_SNIPPET_BYTES = 512 * 1024;
export const SNIPPET_DIR_NAME = "snippets";
export const STYLE_DATA_ATTR = "data-y7nt-style";
export const STYLE_ID_VARS = "y7nt-style-studio:vars";
export const STYLE_ID_WALLPAPER = "y7nt-style-studio:wallpaper";
export const STYLE_ID_SNIPPET_PREFIX = "y7nt-style-studio:snippet:";
export const SETTINGS_PAGE_ID = "y7nt-style-studio";

export const STYLE_STUDIO_IPC_CHANNELS = Object.freeze({
  getState: "y7nt-style-studio:getState",
  saveSnippet: "y7nt-style-studio:saveSnippet",
  deleteSnippet: "y7nt-style-studio:deleteSnippet",
  setSnippetEnabled: "y7nt-style-studio:setSnippetEnabled",
  reorderSnippets: "y7nt-style-studio:reorderSnippets",
  updateConfig: "y7nt-style-studio:updateConfig",
  resetStyles: "y7nt-style-studio:resetStyles",
  stylesUpdated: "y7nt-style-studio:stylesUpdated",
} as const);

export interface SnippetSummary {
  name: string;
  sizeBytes: number;
  updatedAt: number;
  enabled: boolean;
  order: number;
}

export interface SnippetEntry extends SnippetSummary {
  css: string;
}

export interface SnippetReadWarning {
  name: string;
  reason: string;
}

export interface StylePayload {
  id: string;
  css: string;
  source: "vars" | "wallpaper" | "snippet";
  name?: string;
}

export interface StyleStudioState {
  config: StyleStudioConfig;
  snippets: SnippetSummary[];
  snippetContents: Record<string, string>;
  styles: StylePayload[];
  warnings: SnippetReadWarning[];
  reset?: boolean;
}

export interface StyleStudioActionResult<T = StyleStudioState> {
  ok: boolean;
  state?: T;
  error?: string;
}

export interface StyleStudioUpdatePayload {
  styles: StylePayload[];
  config: StyleStudioConfig;
  snippets: SnippetSummary[];
  warnings: SnippetReadWarning[];
  reset?: boolean;
}

export interface StyleStudioBridge {
  getState(): Promise<StyleStudioState>;
  saveSnippet(name: string, content: string): Promise<StyleStudioActionResult>;
  deleteSnippet(name: string): Promise<StyleStudioActionResult>;
  setSnippetEnabled(name: string, enabled: boolean): Promise<StyleStudioActionResult>;
  reorderSnippets(order: readonly string[]): Promise<StyleStudioActionResult>;
  updateConfig(partial: Partial<StyleStudioConfig>): Promise<StyleStudioActionResult>;
  resetStyles(): Promise<StyleStudioActionResult>;
  onStylesUpdated(handler: (payload: StyleStudioUpdatePayload) => void): () => void;
}

export function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  if (num < min) return min;
  if (num > max) return max;
  return num;
}

export function normalizeStyleConfig(raw?: Partial<StyleStudioConfig> | Record<string, unknown>): StyleStudioConfig {
  const src = raw ?? {};
  return {
    fontFamily: typeof src["fontFamily"] === "string" ? src["fontFamily"] : DEFAULT_STYLE_CONFIG.fontFamily,
    fontSizePx: Math.round(clampNumber(src["fontSizePx"], 10, 28, DEFAULT_STYLE_CONFIG.fontSizePx)),
    bubbleRadiusPx: Math.round(clampNumber(src["bubbleRadiusPx"], 0, 28, DEFAULT_STYLE_CONFIG.bubbleRadiusPx)),
    accentColor: typeof src["accentColor"] === "string" ? src["accentColor"] : DEFAULT_STYLE_CONFIG.accentColor,
    wallpaperPath: typeof src["wallpaperPath"] === "string" ? src["wallpaperPath"] : DEFAULT_STYLE_CONFIG.wallpaperPath,
    wallpaperOpacity: clampNumber(src["wallpaperOpacity"], 0, 1, DEFAULT_STYLE_CONFIG.wallpaperOpacity),
    enabledSnippets:
      typeof src["enabledSnippets"] === "string" ? src["enabledSnippets"] : DEFAULT_STYLE_CONFIG.enabledSnippets,
  };
}
