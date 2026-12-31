import type {
  EffectDisposer,
  PluginContext,
  SettingsSchemaField,
} from "@y7nt/sdk";
import {
  buildDiagnosticReport,
  capturePerfSnapshot,
  exportDiagnosticsToFile,
  summarizeWindows,
} from "./metrics";
import { ScopedIpcSniffer, SnifferScopeError } from "./sniffer";
import {
  clampInteger,
  DEFAULT_DEVTOOLS_CONFIG,
  DEVTOOLS_IPC_CHANNELS,
  isPlainRecord,
  MAX_ENTRIES,
  MIN_ENTRIES,
  normalizeDevtoolsConfig,
  PLUGIN_ID,
  SETTINGS_PAGE_ID,
  type CapturedIpcEntry,
  type DevtoolsActionResult,
  type DevtoolsConfig,
  type DevtoolsState,
  type DiagnosticExportResult,
  type PerfWaterfallSnapshot,
  type SnifferFilterInput,
  type SnifferStatus,
} from "./types";

export interface IpcMainLike {
  handle(channel: string, listener: (_event: unknown, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

export interface DevtoolsControllerOptions {
  ipcMain?: IpcMainLike;
}

function extractIpcMain(mod: unknown): IpcMainLike | undefined {
  if (!isPlainRecord(mod)) return undefined;
  const candidate = isPlainRecord(mod["ipcMain"])
    ? mod["ipcMain"]
    : isPlainRecord(mod["default"]) && isPlainRecord(mod["default"]["ipcMain"])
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
      key: "maxEntries",
      type: "integer",
      title: "环形缓冲区上限",
      description: "IPC 抓取环形缓冲区的最大记录条数（O(1) 覆盖最旧记录），范围 50-5000",
      default: DEFAULT_DEVTOOLS_CONFIG.maxEntries,
      minimum: MIN_ENTRIES,
      maximum: MAX_ENTRIES,
    },
    {
      key: "redactSecrets",
      type: "boolean",
      title: "自动脱敏敏感信息",
      description: "在存储与展示前递归脱敏 Bearer Token、密钥、Cookie、UIN/UID 与账号字段（诊断导出始终强制脱敏）",
      default: DEFAULT_DEVTOOLS_CONFIG.redactSecrets,
    },
    {
      key: "defaultChannelFilter",
      type: "string",
      title: "默认通道过滤词",
      description: "面板打开时预填的默认 IPC 通道前缀或命令名",
      default: DEFAULT_DEVTOOLS_CONFIG.defaultChannelFilter,
      maxLength: 256,
    },
  ];
}

function sanitizeConfigPatch(partial: unknown): Partial<DevtoolsConfig> {
  if (!isPlainRecord(partial)) return {};
  const patch: Partial<DevtoolsConfig> = {};

  if ("maxEntries" in partial) {
    patch.maxEntries = clampInteger(
      partial["maxEntries"],
      MIN_ENTRIES,
      MAX_ENTRIES,
      DEFAULT_DEVTOOLS_CONFIG.maxEntries,
    );
  }
  if ("redactSecrets" in partial && typeof partial["redactSecrets"] === "boolean") {
    patch.redactSecrets = partial["redactSecrets"];
  }
  if ("defaultChannelFilter" in partial && typeof partial["defaultChannelFilter"] === "string") {
    patch.defaultChannelFilter = partial["defaultChannelFilter"].trim().slice(0, 256);
  }

  return patch;
}

export class DevtoolsController {
  readonly sniffer: ScopedIpcSniffer;
  private readonly ctx: PluginContext<DevtoolsConfig>;
  private readonly disposers: EffectDisposer[] = [];
  private readonly probeAbort = new AbortController();
  private panelOpenState = false;
  private disposed = false;

  constructor(ctx: PluginContext<DevtoolsConfig>) {
    this.ctx = ctx;
    const cfg = this.getConfig();
    this.sniffer = new ScopedIpcSniffer({
      ipc: ctx.electron.ipc,
      pluginId: PLUGIN_ID,
      maxEntries: cfg.maxEntries,
      redactSecrets: cfg.redactSecrets,
    });
  }

  get panelOpen(): boolean {
    return this.panelOpenState;
  }

  getConfig(): DevtoolsConfig {
    return normalizeDevtoolsConfig(this.ctx.config.get());
  }

  buildState(): DevtoolsState {
    const config = this.getConfig();
    return {
      panelOpen: this.panelOpenState,
      config,
      sniffer: this.sniffer.getStatus(),
      windows: summarizeWindows(this.ctx.electron.listWindows(), config.redactSecrets),
    };
  }

  openPanel(): DevtoolsActionResult<DevtoolsState> {
    if (this.disposed) {
      return { ok: false, error: "DevTools controller has been disposed." };
    }
    this.panelOpenState = true;
    return { ok: true, data: this.buildState() };
  }

  /**
   * Closes the DevTools panel and immediately detaches all IPC listeners.
   */
  closePanel(): DevtoolsActionResult<DevtoolsState> {
    this.panelOpenState = false;
    this.sniffer.stop();
    return { ok: true, data: this.buildState() };
  }

  startCapture(filterInput: unknown): DevtoolsActionResult<SnifferStatus> {
    if (this.disposed) {
      return { ok: false, error: "DevTools controller has been disposed." };
    }
    if (!this.panelOpenState) {
      return {
        ok: false,
        error: "DevTools panel is closed. Open panel before starting IPC capture.",
      };
    }
    if (!isPlainRecord(filterInput)) {
      return {
        ok: false,
        error: "Invalid sniffer filter object.",
      };
    }

    try {
      const status = this.sniffer.start(filterInput as SnifferFilterInput);
      return { ok: true, data: status };
    } catch (err) {
      if (err instanceof SnifferScopeError) {
        return { ok: false, error: err.message };
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  stopCapture(): DevtoolsActionResult<SnifferStatus> {
    const status = this.sniffer.stop();
    return { ok: true, data: status };
  }

  clearEntries(): DevtoolsActionResult<SnifferStatus> {
    const status = this.sniffer.clear();
    return { ok: true, data: status };
  }

  getEntries(limit?: unknown, query?: unknown): CapturedIpcEntry[] {
    const parsedLimit = typeof limit === "number" && Number.isFinite(limit) ? limit : undefined;
    const parsedQuery = typeof query === "string" ? query : undefined;
    return this.sniffer.getEntries(parsedLimit, parsedQuery);
  }

  async getPerfSnapshot(sampleEventLoopMs?: unknown): Promise<PerfWaterfallSnapshot> {
    const status = this.sniffer.getStatus();
    const probeMs =
      typeof sampleEventLoopMs === "number" && Number.isFinite(sampleEventLoopMs)
        ? sampleEventLoopMs
        : undefined;
    return capturePerfSnapshot(this.ctx, {
      snifferActive: status.active,
      capturedIpcCount: status.entryCount,
      droppedIpcCount: status.droppedCount,
      sampleEventLoopMs: probeMs,
      signal: this.probeAbort.signal,
    });
  }

  async exportDiagnostics(persistToDisk = false): Promise<DiagnosticExportResult> {
    try {
      const config = this.getConfig();
      const status = this.sniffer.getStatus();
      const perf = await capturePerfSnapshot(this.ctx, {
        snifferActive: status.active,
        capturedIpcCount: status.entryCount,
        droppedIpcCount: status.droppedCount,
      });
      const report = buildDiagnosticReport({
        config,
        perf,
        windows: this.ctx.electron.listWindows(),
        ipcSamples: this.sniffer.getEntries(),
        logs: this.ctx.logger.recent(100),
      });

      if (persistToDisk) {
        const saved = exportDiagnosticsToFile(this.ctx.paths.dataDir, report);
        return {
          ok: true,
          filePath: saved.filePath,
          byteSize: saved.byteSize,
          report,
        };
      }

      const jsonBytes = Buffer.byteLength(JSON.stringify(report, null, 2), "utf8");
      return {
        ok: true,
        byteSize: jsonBytes,
        report,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async updateConfig(partial: unknown): Promise<DevtoolsActionResult<DevtoolsConfig>> {
    try {
      const patch = sanitizeConfigPatch(partial);
      const updated = normalizeDevtoolsConfig(await this.ctx.config.patch(patch));
      this.sniffer.setMaxEntries(updated.maxEntries);
      this.sniffer.setRedactSecrets(updated.redactSecrets);
      return { ok: true, data: updated };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private isTrustedIpcSender(event: unknown): boolean {
    if (!isPlainRecord(event)) return true;
    const sender = event["sender"];
    if (!isPlainRecord(sender)) return true;
    const senderId = sender["id"];
    if (typeof senderId !== "number" || !Number.isFinite(senderId)) return false;
    const windows = this.ctx.electron.listWindows();
    if (windows.length === 0) return false;
    return windows.some((win) => !win.isDestroyed() && win.webContentsId === senderId);
  }

  registerIpcHandlers(ipcMain: IpcMainLike): void {
    const bindings: Array<[string, (_event: unknown, ...args: unknown[]) => unknown]> = [
      [DEVTOOLS_IPC_CHANNELS.openPanel, () => this.openPanel()],
      [DEVTOOLS_IPC_CHANNELS.closePanel, () => this.closePanel()],
      [DEVTOOLS_IPC_CHANNELS.getState, () => this.buildState()],
      [DEVTOOLS_IPC_CHANNELS.startCapture, (_evt, filter) => this.startCapture(filter)],
      [DEVTOOLS_IPC_CHANNELS.stopCapture, () => this.stopCapture()],
      [DEVTOOLS_IPC_CHANNELS.clearEntries, () => this.clearEntries()],
      [DEVTOOLS_IPC_CHANNELS.getEntries, (_evt, limit, query) => this.getEntries(limit, query)],
      [DEVTOOLS_IPC_CHANNELS.getPerfSnapshot, (_evt, sampleMs) => this.getPerfSnapshot(sampleMs)],
      [
        DEVTOOLS_IPC_CHANNELS.exportDiagnostics,
        (_evt, persist) => this.exportDiagnostics(persist === true),
      ],
      [DEVTOOLS_IPC_CHANNELS.updateConfig, (_evt, partial) => this.updateConfig(partial)],
    ];

    for (const [channel, handler] of bindings) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, ...args) => {
        if (!this.isTrustedIpcSender(event)) {
          throw new Error("Rejected DevTools IPC call from untracked sender.");
        }
        return handler(event, ...args);
      });
      this.disposers.push(() => {
        ipcMain.removeHandler(channel);
      });
    }
  }

  async start(ipcMainOverride?: IpcMainLike): Promise<void> {
    const unbindConfig = this.ctx.config.onChange((next) => {
      if (this.disposed) return;
      const cfg = normalizeDevtoolsConfig(next);
      this.sniffer.setMaxEntries(cfg.maxEntries);
      this.sniffer.setRedactSecrets(cfg.redactSecrets);
    });
    this.disposers.push(unbindConfig);

    const unbindSettings = this.ctx.electron.registerSettingsPage({
      id: SETTINGS_PAGE_ID,
      title: "调试与性能面板",
      order: 60,
      fields: buildSettingsFields(),
    });
    this.disposers.push(unbindSettings);

    const ipcMain = ipcMainOverride ?? resolveHostIpcMain();
    if (ipcMain) {
      this.registerIpcHandlers(ipcMain);
    }

    // Zero IPC listeners attached on startup; panel starts closed.
    this.ctx.logger.info("y7nt-devtools activated (0 IPC listeners attached)", {
      panelOpen: this.panelOpenState,
      ipcRegistered: Boolean(ipcMain),
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.panelOpenState = false;
    this.probeAbort.abort();
    this.sniffer.dispose();

    // LIFO teardown of registered disposers.
    while (this.disposers.length > 0) {
      const dispose = this.disposers.pop();
      if (!dispose) continue;
      try {
        void dispose();
      } catch (err) {
        this.ctx.logger.warn("devtools disposer error", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}

let activeController: DevtoolsController | undefined;

export async function activate(
  ctx: PluginContext<DevtoolsConfig>,
  options: DevtoolsControllerOptions = {},
): Promise<void> {
  if (activeController) {
    activeController.dispose();
    activeController = undefined;
  }
  const controller = new DevtoolsController(ctx);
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

export function getActiveController(): DevtoolsController | undefined {
  return activeController;
}

export {
  buildDiagnosticReport,
  capturePerfSnapshot,
  exportDiagnosticsToFile,
  normalizePluginPerfRow,
  sampleEventLoopOnce,
  summarizeWindows,
} from "./metrics";
export {
  isSensitiveKey,
  REDACTED_VALUE,
  redactString,
  redactUrlString,
  redactValue,
} from "./redact";
export {
  extractCmdName,
  matchesSnifferFilter,
  normalizeSnifferFilter,
  RingBuffer,
  ScopedIpcSniffer,
  SnifferScopeError,
} from "./sniffer";
export * from "./types";
