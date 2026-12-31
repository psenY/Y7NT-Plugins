import { join } from "node:path";
import type {
  EffectDisposer,
  PluginContext,
  SettingsSchemaField,
  TrackedWindow,
} from "@y7nt/sdk";
import {
  buildStylePayloads,
  sanitizeCssColor,
  sanitizeFontFamily,
  sanitizeLocalWallpaperPath,
} from "./css-builder";
import {
  parseEnabledSnippets,
  reorderEnabledSnippets,
  serializeEnabledSnippets,
  setSnippetEnabledInOrder,
  SnippetStore,
  SnippetStoreError,
} from "./snippet-store";
import {
  clampNumber,
  DEFAULT_STYLE_CONFIG,
  normalizeStyleConfig,
  SETTINGS_PAGE_ID,
  STYLE_STUDIO_IPC_CHANNELS,
  type SnippetSummary,
  type StyleStudioActionResult,
  type StyleStudioConfig,
  type StyleStudioState,
  type StyleStudioUpdatePayload,
} from "./types";

export interface IpcMainLike {
  handle(channel: string, listener: (_event: unknown, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

export interface StyleStudioControllerOptions {
  ipcMain?: IpcMainLike;
  watchDebounceMs?: number;
  maxSnippetBytes?: number;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractIpcMain(mod: unknown): IpcMainLike | undefined {
  if (!isObjectRecord(mod)) return undefined;
  const candidate = isObjectRecord(mod["ipcMain"])
    ? mod["ipcMain"]
    : isObjectRecord(mod["default"]) && isObjectRecord(mod["default"]["ipcMain"])
      ? mod["default"]["ipcMain"]
      : undefined;
  if (!candidate) return undefined;
  if (typeof candidate["handle"] !== "function" || typeof candidate["removeHandler"] !== "function") {
    return undefined;
  }
  return candidate as unknown as IpcMainLike;
}

function resolveHostIpcMain(): IpcMainLike | undefined {
  try {
    const mod = require("electron") as unknown;
    return extractIpcMain(mod);
  } catch {
    return undefined;
  }
}

function buildSettingsFields(): SettingsSchemaField[] {
  return [
    {
      key: "fontFamily",
      type: "string",
      title: "字体家族",
      description: "全局界面字体回退链（留空保持 QQNT 默认）",
      default: DEFAULT_STYLE_CONFIG.fontFamily,
      maxLength: 256,
    },
    {
      key: "fontSizePx",
      type: "integer",
      title: "基准字号",
      description: "消息与界面基准字号（px），范围 10-28",
      default: DEFAULT_STYLE_CONFIG.fontSizePx,
      minimum: 10,
      maximum: 28,
    },
    {
      key: "bubbleRadiusPx",
      type: "integer",
      title: "气泡圆角",
      description: "聊天气泡圆角半径（px），范围 0-28",
      default: DEFAULT_STYLE_CONFIG.bubbleRadiusPx,
      minimum: 0,
      maximum: 28,
    },
    {
      key: "accentColor",
      type: "string",
      title: "强调色",
      description: "自定义主题强调色（hex / rgb / hsl / oklch / 标准色名）",
      default: DEFAULT_STYLE_CONFIG.accentColor,
      maxLength: 64,
    },
    {
      key: "wallpaperPath",
      type: "string",
      title: "本地壁纸路径",
      description: "仅支持本地图片路径或 local:/// URL",
      default: DEFAULT_STYLE_CONFIG.wallpaperPath,
      maxLength: 512,
    },
    {
      key: "wallpaperOpacity",
      type: "number",
      title: "壁纸不透明度",
      description: "背景壁纸层不透明度，范围 0-1",
      default: DEFAULT_STYLE_CONFIG.wallpaperOpacity,
      minimum: 0,
      maximum: 1,
    },
    {
      key: "enabledSnippets",
      type: "string",
      title: "已启用代码片段",
      description: "按加载顺序排列的逗号分隔 .css 片段文件名列表",
      default: DEFAULT_STYLE_CONFIG.enabledSnippets,
      maxLength: 4096,
    },
  ];
}

function sanitizeConfigPatch(partial: unknown): Partial<StyleStudioConfig> {
  if (!isObjectRecord(partial)) {
    return {};
  }
  const patch: Partial<StyleStudioConfig> = {};

  if ("fontFamily" in partial) {
    const raw = typeof partial["fontFamily"] === "string" ? partial["fontFamily"].trim() : "";
    patch.fontFamily = raw === "" ? "" : sanitizeFontFamily(raw);
    if (raw !== "" && patch.fontFamily === "") {
      throw new SnippetStoreError("INVALID_FONT_FAMILY", "Font family contains disallowed CSS characters or syntax.");
    }
  }
  if ("fontSizePx" in partial) {
    patch.fontSizePx = Math.round(clampNumber(partial["fontSizePx"], 10, 28, DEFAULT_STYLE_CONFIG.fontSizePx));
  }
  if ("bubbleRadiusPx" in partial) {
    patch.bubbleRadiusPx = Math.round(clampNumber(partial["bubbleRadiusPx"], 0, 28, DEFAULT_STYLE_CONFIG.bubbleRadiusPx));
  }
  if ("accentColor" in partial) {
    const raw = typeof partial["accentColor"] === "string" ? partial["accentColor"].trim() : "";
    patch.accentColor = raw === "" ? "" : sanitizeCssColor(raw);
    if (raw !== "" && patch.accentColor === "") {
      throw new SnippetStoreError("INVALID_COLOR", "Accent color is not a valid safe CSS color.");
    }
  }
  if ("wallpaperPath" in partial) {
    const raw = typeof partial["wallpaperPath"] === "string" ? partial["wallpaperPath"].trim() : "";
    patch.wallpaperPath = raw === "" ? "" : sanitizeLocalWallpaperPath(raw);
    if (raw !== "" && patch.wallpaperPath === "") {
      throw new SnippetStoreError(
        "INVALID_WALLPAPER",
        "Wallpaper path must be a safe local raster image path or local:/// URL.",
      );
    }
  }
  if ("wallpaperOpacity" in partial) {
    patch.wallpaperOpacity = clampNumber(partial["wallpaperOpacity"], 0, 1, DEFAULT_STYLE_CONFIG.wallpaperOpacity);
  }
  if ("enabledSnippets" in partial) {
    const raw = typeof partial["enabledSnippets"] === "string" ? partial["enabledSnippets"] : "";
    patch.enabledSnippets = serializeEnabledSnippets(parseEnabledSnippets(raw));
  }

  return patch;
}

function toSummaries(
  snippets: ReadonlyArray<{
    name: string;
    sizeBytes: number;
    updatedAt: number;
    enabled: boolean;
    order: number;
  }>,
): SnippetSummary[] {
  return snippets.map((entry) => ({
    name: entry.name,
    sizeBytes: entry.sizeBytes,
    updatedAt: entry.updatedAt,
    enabled: entry.enabled,
    order: entry.order,
  }));
}

export class StyleStudioController {
  readonly store: SnippetStore;
  private readonly ctx: PluginContext<StyleStudioConfig>;
  private readonly disposers: EffectDisposer[] = [];
  private safeModeReset = false;
  private configListenerAttached = false;
  private disposed = false;

  constructor(ctx: PluginContext<StyleStudioConfig>, options: StyleStudioControllerOptions = {}) {
    this.ctx = ctx;
    this.store = new SnippetStore({
      dataDir: ctx.paths.dataDir,
      debounceMs: options.watchDebounceMs,
      maxBytes: options.maxSnippetBytes,
      onError: (err) => {
        ctx.logger.warn("snippet-store warning", { message: err.message });
      },
    });
  }

  getConfig(): StyleStudioConfig {
    return normalizeStyleConfig(this.ctx.config.get());
  }

  buildState(resetFlag = false): StyleStudioState {
    const config = this.getConfig();
    const snapshot = this.store.list(config.enabledSnippets);
    const snippetContents: Record<string, string> = {};
    for (const entry of snapshot.snippets) {
      snippetContents[entry.name] = entry.css;
    }
    const styles = resetFlag || this.safeModeReset ? [] : buildStylePayloads(config, snapshot.snippets);
    return {
      config,
      snippets: toSummaries(snapshot.snippets),
      snippetContents,
      styles,
      warnings: snapshot.warnings,
      reset: resetFlag || this.safeModeReset,
    };
  }

  broadcast(targetWindow?: TrackedWindow, resetFlag = false): StyleStudioUpdatePayload {
    const state = this.buildState(resetFlag);
    const payload: StyleStudioUpdatePayload = {
      styles: state.styles,
      config: state.config,
      snippets: state.snippets,
      warnings: state.warnings,
      reset: state.reset,
    };

    const windows = targetWindow ? [targetWindow] : this.ctx.electron.listWindows();
    for (const win of windows) {
      if (win.isDestroyed()) continue;
      try {
        win.send(STYLE_STUDIO_IPC_CHANNELS.stylesUpdated, payload);
      } catch (err) {
        this.ctx.logger.warn("failed to push styles to window", {
          windowId: win.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return payload;
  }

  async saveSnippet(name: unknown, content: unknown): Promise<StyleStudioActionResult> {
    try {
      if (typeof name !== "string" || typeof content !== "string") {
        return { ok: false, error: "Snippet name and content must be strings." };
      }
      this.safeModeReset = false;
      this.store.writeSnippet(name, content);
      this.broadcast();
      return { ok: true, state: this.buildState() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async deleteSnippet(name: unknown): Promise<StyleStudioActionResult> {
    try {
      if (typeof name !== "string") {
        return { ok: false, error: "Snippet name must be a string." };
      }
      this.store.deleteSnippet(name);
      const current = this.getConfig();
      const nextEnabled = serializeEnabledSnippets(
        parseEnabledSnippets(current.enabledSnippets).filter((item) => item !== name),
      );
      if (nextEnabled !== current.enabledSnippets) {
        await this.ctx.config.patch({ enabledSnippets: nextEnabled });
      }
      this.broadcast();
      return { ok: true, state: this.buildState() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async setSnippetEnabled(name: unknown, enabled: unknown): Promise<StyleStudioActionResult> {
    try {
      if (typeof name !== "string" || typeof enabled !== "boolean") {
        return { ok: false, error: "Invalid arguments for setSnippetEnabled." };
      }
      // Ensure target snippet exists and passes all safety checks before enabling.
      if (enabled) {
        this.store.readSnippet(name);
        this.safeModeReset = false;
      }
      const current = this.getConfig();
      const nextList = setSnippetEnabledInOrder(current.enabledSnippets, name, enabled);
      await this.ctx.config.patch({ enabledSnippets: serializeEnabledSnippets(nextList) });
      this.broadcast();
      return { ok: true, state: this.buildState() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async reorderSnippets(order: unknown): Promise<StyleStudioActionResult> {
    try {
      if (!Array.isArray(order) || order.some((item) => typeof item !== "string")) {
        return { ok: false, error: "Order must be an array of snippet filenames." };
      }
      const current = this.getConfig();
      const available = this.store.list(current.enabledSnippets).snippets.map((s) => s.name);
      const reordered = reorderEnabledSnippets(order as string[], available);
      await this.ctx.config.patch({ enabledSnippets: serializeEnabledSnippets(reordered) });
      this.safeModeReset = false;
      this.broadcast();
      return { ok: true, state: this.buildState() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async updateConfig(partial: unknown): Promise<StyleStudioActionResult> {
    try {
      const safePatch = sanitizeConfigPatch(partial);
      this.safeModeReset = false;
      await this.ctx.config.patch(safePatch);
      if (!this.configListenerAttached) {
        this.broadcast();
      }
      return { ok: true, state: this.buildState() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async resetStyles(): Promise<StyleStudioActionResult> {
    try {
      this.safeModeReset = true;
      await this.ctx.config.patch({
        fontFamily: DEFAULT_STYLE_CONFIG.fontFamily,
        fontSizePx: DEFAULT_STYLE_CONFIG.fontSizePx,
        bubbleRadiusPx: DEFAULT_STYLE_CONFIG.bubbleRadiusPx,
        accentColor: DEFAULT_STYLE_CONFIG.accentColor,
        wallpaperPath: DEFAULT_STYLE_CONFIG.wallpaperPath,
        wallpaperOpacity: DEFAULT_STYLE_CONFIG.wallpaperOpacity,
        enabledSnippets: DEFAULT_STYLE_CONFIG.enabledSnippets,
      });
      this.broadcast(undefined, true);
      this.ctx.logger.info("emergency style reset executed");
      return { ok: true, state: this.buildState(true) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  registerIpcHandlers(ipcMain: IpcMainLike): void {
    const bindings: Array<[string, (_event: unknown, ...args: unknown[]) => unknown]> = [
      [STYLE_STUDIO_IPC_CHANNELS.getState, () => this.buildState()],
      [STYLE_STUDIO_IPC_CHANNELS.saveSnippet, (_evt, name, content) => this.saveSnippet(name, content)],
      [STYLE_STUDIO_IPC_CHANNELS.deleteSnippet, (_evt, name) => this.deleteSnippet(name)],
      [STYLE_STUDIO_IPC_CHANNELS.setSnippetEnabled, (_evt, name, enabled) => this.setSnippetEnabled(name, enabled)],
      [STYLE_STUDIO_IPC_CHANNELS.reorderSnippets, (_evt, order) => this.reorderSnippets(order)],
      [STYLE_STUDIO_IPC_CHANNELS.updateConfig, (_evt, partial) => this.updateConfig(partial)],
      [STYLE_STUDIO_IPC_CHANNELS.resetStyles, () => this.resetStyles()],
    ];

    for (const [channel, handler] of bindings) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
      this.disposers.push(() => {
        ipcMain.removeHandler(channel);
      });
    }
  }

  async start(ipcMainOverride?: IpcMainLike): Promise<void> {
    this.store.ensureDir();

    const unwatchChange = this.store.onChange(() => {
      if (!this.disposed) {
        this.broadcast();
      }
    });
    this.disposers.push(unwatchChange);

    this.store.startWatching(() => this.getConfig().enabledSnippets);
    this.disposers.push(() => {
      this.store.dispose();
    });

    const unbindConfig = this.ctx.config.onChange(() => {
      if (!this.disposed) {
        this.broadcast();
      }
    });
    this.configListenerAttached = true;
    this.disposers.push(() => {
      this.configListenerAttached = false;
      void unbindConfig();
    });

    const unbindWindow = this.ctx.electron.onWindowCreated((win) => {
      if (!this.disposed) {
        this.broadcast(win);
      }
    });
    this.disposers.push(unbindWindow);

    const unbindSettings = this.ctx.electron.registerSettingsPage({
      id: SETTINGS_PAGE_ID,
      title: "样式工坊",
      order: 40,
      fields: buildSettingsFields(),
    });
    this.disposers.push(unbindSettings);

    const ipcMain = ipcMainOverride ?? resolveHostIpcMain();
    if (ipcMain) {
      this.registerIpcHandlers(ipcMain);
    }

    this.broadcast();
    this.ctx.logger.info("y7nt-style-studio activated", {
      snippetsDir: join(this.ctx.paths.dataDir, "snippets"),
      ipcRegistered: Boolean(ipcMain),
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // Broadcast a clear-only payload without mutating saved config so injected CSS is removed on deactivate.
    try {
      this.broadcast(undefined, true);
    } catch {
      // Best-effort clear broadcast during teardown.
    }
    this.configListenerAttached = false;
    while (this.disposers.length > 0) {
      const dispose = this.disposers.pop();
      if (!dispose) continue;
      try {
        void dispose();
      } catch (err) {
        this.ctx.logger.warn("style-studio disposer error", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.store.dispose();
  }
}

let activeController: StyleStudioController | undefined;

export async function activate(
  ctx: PluginContext<StyleStudioConfig>,
  options: StyleStudioControllerOptions = {},
): Promise<void> {
  if (activeController) {
    activeController.dispose();
    activeController = undefined;
  }
  const controller = new StyleStudioController(ctx, options);
  activeController = controller;
  ctx.effect(() => {
    controller.dispose();
    if (activeController === controller) {
      activeController = undefined;
    }
  });
  await controller.start(options.ipcMain);
}

export function deactivate(): void {
  if (activeController) {
    activeController.dispose();
    activeController = undefined;
  }
}

export function getActiveController(): StyleStudioController | undefined {
  return activeController;
}

export { buildStylePayloads, sanitizeCssColor, sanitizeFontFamily, sanitizeLocalWallpaperPath, sanitizeSnippetCss } from "./css-builder";
export { SnippetStore, SnippetStoreError, validateSnippetName } from "./snippet-store";
export * from "./types";
