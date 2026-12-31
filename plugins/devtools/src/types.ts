import type { IpcDirection, LogEntry } from "@y7nt/sdk";

export const PLUGIN_ID = "y7nt-devtools";
export const PLUGIN_VERSION = "0.1.0";
export const SETTINGS_PAGE_ID = "y7nt-devtools:studio";

export const MIN_ENTRIES = 50;
export const MAX_ENTRIES = 5000;
export const DEFAULT_MAX_ENTRIES = 500;
export const DEFAULT_SLOW_CALL_THRESHOLD_MS = 50;

export const DEVTOOLS_IPC_CHANNELS = {
  openPanel: "y7nt-devtools:openPanel",
  closePanel: "y7nt-devtools:closePanel",
  getState: "y7nt-devtools:getState",
  startCapture: "y7nt-devtools:startCapture",
  stopCapture: "y7nt-devtools:stopCapture",
  clearEntries: "y7nt-devtools:clearEntries",
  getEntries: "y7nt-devtools:getEntries",
  getPerfSnapshot: "y7nt-devtools:getPerfSnapshot",
  exportDiagnostics: "y7nt-devtools:exportDiagnostics",
  updateConfig: "y7nt-devtools:updateConfig",
} as const;

export interface DevtoolsConfig extends Record<string, unknown> {
  maxEntries: number;
  redactSecrets: boolean;
  defaultChannelFilter: string;
}

export const DEFAULT_DEVTOOLS_CONFIG: Readonly<DevtoolsConfig> = Object.freeze({
  maxEntries: DEFAULT_MAX_ENTRIES,
  redactSecrets: true,
  defaultChannelFilter: "",
});

export type SnifferDirectionFilter = IpcDirection | "both";

export interface SnifferFilterInput {
  channels?: readonly string[];
  channelPrefixes?: readonly string[];
  cmdNames?: readonly string[];
  direction?: SnifferDirectionFilter;
  allowAll?: boolean;
}

export interface NormalizedSnifferFilter {
  channels: string[];
  channelPrefixes: string[];
  cmdNames: string[];
  direction: SnifferDirectionFilter;
  allowAll: boolean;
  mode: "exact" | "prefix-or-cmd" | "all";
}

export interface CapturedIpcEntry {
  id: number;
  timestamp: number;
  channel: string;
  direction: IpcDirection;
  cmdName?: string;
  webContentsId?: number;
  origin?: string;
  argsPreview: unknown[];
  byteEstimate: number;
  redacted: boolean;
}

export interface SnifferStatus {
  active: boolean;
  listenerCount: number;
  filter: NormalizedSnifferFilter | null;
  entryCount: number;
  droppedCount: number;
  capacity: number;
}

export interface EventLoopSnapshot {
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  meanMs?: number;
  sampleCount: number;
  source: "host" | "on-demand-probe" | "unavailable";
  sampledAt: number;
}

export interface PluginPerfRow {
  pluginId: string;
  invocations: number;
  errors: number;
  timeouts: number;
  avgMs: number;
  maxMs: number;
  lastDurationMs: number;
  slowCalls: number;
  throttled: number;
  circuitOpen: boolean;
  consecutiveErrors: number;
}

export interface PerfWaterfallSnapshot {
  capturedAt: number;
  slowThresholdMs: number;
  eventLoop: EventLoopSnapshot;
  plugins: PluginPerfRow[];
  totalPlugins: number;
  totalSlowCalls: number;
  totalThrottled: number;
  windowCount: number;
  snifferActive: boolean;
  capturedIpcCount: number;
  droppedIpcCount: number;
}

export interface WindowSummary {
  id: number;
  webContentsId: number;
  role: string;
  title: string;
  visible: boolean;
  destroyed: boolean;
}

export interface DiagnosticReport {
  schemaVersion: 1;
  exportedAt: string;
  plugin: {
    id: string;
    version: string;
    securityProfile: "safe";
    tier: "safe";
  };
  platform: string;
  nodeVersion: string;
  electronVersion?: string;
  config: Record<string, unknown>;
  perf: PerfWaterfallSnapshot;
  windows: WindowSummary[];
  ipcSamples: CapturedIpcEntry[];
  logs: LogEntry[];
  redacted: true;
}

export interface DiagnosticExportResult {
  ok: boolean;
  filePath?: string;
  report?: DiagnosticReport;
  byteSize?: number;
  error?: string;
}

export interface DevtoolsState {
  panelOpen: boolean;
  config: DevtoolsConfig;
  sniffer: SnifferStatus;
  windows: WindowSummary[];
  perf?: PerfWaterfallSnapshot;
}

export interface DevtoolsActionResult<T = DevtoolsState> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface DevtoolsBridge {
  openPanel(): Promise<DevtoolsActionResult<DevtoolsState>>;
  closePanel(): Promise<DevtoolsActionResult<DevtoolsState>>;
  getState(): Promise<DevtoolsState>;
  startCapture(filter: SnifferFilterInput): Promise<DevtoolsActionResult<SnifferStatus>>;
  stopCapture(): Promise<DevtoolsActionResult<SnifferStatus>>;
  clearEntries(): Promise<DevtoolsActionResult<SnifferStatus>>;
  getEntries(limit?: number, query?: string): Promise<CapturedIpcEntry[]>;
  getPerfSnapshot(sampleEventLoopMs?: number): Promise<PerfWaterfallSnapshot>;
  exportDiagnostics(persistToDisk?: boolean): Promise<DiagnosticExportResult>;
  updateConfig(partial: Partial<DevtoolsConfig>): Promise<DevtoolsActionResult<DevtoolsConfig>>;
}

export function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

export function normalizeDevtoolsConfig(raw: unknown): DevtoolsConfig {
  const rec = isPlainRecord(raw) ? raw : {};
  const defaultChannelFilter =
    typeof rec["defaultChannelFilter"] === "string"
      ? rec["defaultChannelFilter"].trim().slice(0, 256)
      : DEFAULT_DEVTOOLS_CONFIG.defaultChannelFilter;
  return {
    maxEntries: clampInteger(rec["maxEntries"], MIN_ENTRIES, MAX_ENTRIES, DEFAULT_MAX_ENTRIES),
    redactSecrets:
      typeof rec["redactSecrets"] === "boolean"
        ? rec["redactSecrets"]
        : DEFAULT_DEVTOOLS_CONFIG.redactSecrets,
    defaultChannelFilter,
  };
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
