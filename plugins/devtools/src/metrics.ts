import { lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type {
  LogEntry,
  PluginContext,
  TrackedWindow,
  WatchdogMetrics,
} from "@y7nt/sdk";
import { redactString, redactValue } from "./redact";
import {
  DEFAULT_SLOW_CALL_THRESHOLD_MS,
  isPlainRecord,
  PLUGIN_ID,
  PLUGIN_VERSION,
  type CapturedIpcEntry,
  type DevtoolsConfig,
  type DiagnosticReport,
  type EventLoopSnapshot,
  type PerfWaterfallSnapshot,
  type PluginPerfRow,
  type WindowSummary,
} from "./types";

const HOST_PERF_SERVICE_IDS = ["y7nt:perf", "perf", "y7nt:metrics", "metrics"] as const;
const MAX_PROBE_MS = 250;
const MIN_PROBE_MS = 10;

interface HostEventLoopLike {
  p50Ms?: unknown;
  p95Ms?: unknown;
  maxMs?: unknown;
  meanMs?: unknown;
  p50?: unknown;
  p95?: unknown;
  max?: unknown;
  mean?: unknown;
  sampleCount?: unknown;
  samples?: unknown;
  count?: unknown;
  sampledAt?: unknown;
}

interface HostPluginMetricLike extends Partial<WatchdogMetrics> {
  pluginId: string;
  calls?: number;
  avgMs?: number;
  maxMs?: number;
  slowCalls?: number;
  throttled?: boolean | number;
  throttledCount?: number;
}

interface HostPerfSnapshotLike {
  eventLoopLag?: HostEventLoopLike;
  eventLoop?: HostEventLoopLike;
  plugins?: readonly HostPluginMetricLike[];
}

interface HostPerfServiceLike {
  getSnapshot?(): HostPerfSnapshotLike | undefined;
  getEventLoopStats?(): HostEventLoopLike | undefined;
  getEventLoopSnapshot?(): HostEventLoopLike | undefined;
  listPluginMetrics?(): readonly HostPluginMetricLike[];
  getAllPluginMetrics?(): readonly HostPluginMetricLike[];
  getWatchdogMetrics?(): readonly HostPluginMetricLike[] | Record<string, HostPluginMetricLike>;
}

function toFiniteNonNeg(value: unknown, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.round(value * 100) / 100;
}

function findHostPerfService(ctx: PluginContext<DevtoolsConfig>): HostPerfServiceLike | undefined {
  for (const serviceId of HOST_PERF_SERVICE_IDS) {
    const candidate = ctx.services.get<unknown>(serviceId);
    if (isPlainRecord(candidate)) {
      return candidate as HostPerfServiceLike;
    }
  }
  return undefined;
}

function parseHostEventLoop(raw: unknown): EventLoopSnapshot | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const candidate = raw as HostEventLoopLike;
  const p50 = candidate.p50Ms ?? candidate.p50;
  const p95 = candidate.p95Ms ?? candidate.p95;
  const max = candidate.maxMs ?? candidate.max;
  if (typeof p50 !== "number" && typeof p95 !== "number" && typeof max !== "number") {
    return undefined;
  }
  const mean = candidate.meanMs ?? candidate.mean;
  const samples = candidate.sampleCount ?? candidate.samples ?? candidate.count;
  const snapshot: EventLoopSnapshot = {
    p50Ms: toFiniteNonNeg(p50),
    p95Ms: toFiniteNonNeg(p95),
    maxMs: toFiniteNonNeg(max),
    sampleCount: typeof samples === "number" && Number.isFinite(samples) ? Math.max(0, Math.floor(samples)) : 0,
    source: "host",
    sampledAt:
      typeof candidate.sampledAt === "number" && Number.isFinite(candidate.sampledAt)
        ? candidate.sampledAt
        : Date.now(),
  };
  if (typeof mean === "number" && Number.isFinite(mean)) {
    snapshot.meanMs = toFiniteNonNeg(mean);
  }
  return snapshot;
}

/**
 * Performs a single bounded on-demand event-loop delay measurement.
 * Immediately disables the histogram in `finally` — never leaves a background timer active.
 */
export async function sampleEventLoopOnce(
  durationMs = 25,
  signal?: AbortSignal,
): Promise<EventLoopSnapshot> {
  const clampedMs = Math.max(MIN_PROBE_MS, Math.min(MAX_PROBE_MS, Math.round(durationMs)));
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    histogram.enable();
    await new Promise<void>((resolvePromise) => {
      if (signal?.aborted) {
        resolvePromise();
        return;
      }
      onAbort = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        resolvePromise();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => {
        timer = undefined;
        resolvePromise();
      }, clampedMs);
    });
    const toMs = (ns: number): number =>
      Number.isFinite(ns) && ns > 0 ? Math.round((ns / 1_000_000) * 100) / 100 : 0;

    return {
      p50Ms: toMs(histogram.percentile(50)),
      p95Ms: toMs(histogram.percentile(95)),
      maxMs: toMs(histogram.max),
      meanMs: toMs(histogram.mean),
      sampleCount: Math.max(0, histogram.count),
      source: "on-demand-probe",
      sampledAt: Date.now(),
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (onAbort && signal) {
      signal.removeEventListener("abort", onAbort);
    }
    histogram.disable();
  }
}

export function normalizePluginPerfRow(
  raw: HostPluginMetricLike,
  slowThresholdMs = DEFAULT_SLOW_CALL_THRESHOLD_MS,
): PluginPerfRow {
  const invocations = raw.invocations ?? raw.calls;
  const avgMs = raw.avgDurationMs ?? raw.avgMs;
  const maxMs = raw.maxDurationMs ?? raw.maxMs;
  const lastDurationMs = raw.lastDurationMs ?? 0;
  const derivedSlow =
    typeof raw.slowCalls === "number" && Number.isFinite(raw.slowCalls)
      ? Math.max(0, Math.floor(raw.slowCalls))
      : lastDurationMs > slowThresholdMs
        ? 1
        : 0;
  const throttledCount =
    typeof raw.throttledCount === "number" && Number.isFinite(raw.throttledCount)
      ? Math.max(0, Math.floor(raw.throttledCount))
      : typeof raw.throttled === "number" && Number.isFinite(raw.throttled)
        ? Math.max(0, Math.floor(raw.throttled))
        : raw.throttled === true || raw.circuitOpen
          ? 1
          : 0;

  return {
    pluginId: redactString(String(raw.pluginId || "unknown"), 128),
    invocations: Math.max(0, Math.floor(toFiniteNonNeg(invocations))),
    errors: Math.max(0, Math.floor(toFiniteNonNeg(raw.errors))),
    timeouts: Math.max(0, Math.floor(toFiniteNonNeg(raw.timeouts))),
    avgMs: toFiniteNonNeg(avgMs),
    maxMs: toFiniteNonNeg(maxMs),
    lastDurationMs: toFiniteNonNeg(lastDurationMs),
    slowCalls: derivedSlow,
    throttled: throttledCount,
    circuitOpen: Boolean(raw.circuitOpen),
    consecutiveErrors: Math.max(0, Math.floor(toFiniteNonNeg(raw.consecutiveErrors))),
  };
}

function collectHostPluginMetrics(
  service: HostPerfServiceLike | undefined,
  snapshot: HostPerfSnapshotLike | undefined,
): HostPluginMetricLike[] {
  if (snapshot && Array.isArray(snapshot.plugins)) {
    return [...snapshot.plugins];
  }
  if (!service) return [];
  try {
    if (typeof service.listPluginMetrics === "function") {
      const list = service.listPluginMetrics();
      if (Array.isArray(list)) return [...list];
    }
    if (typeof service.getAllPluginMetrics === "function") {
      const list = service.getAllPluginMetrics();
      if (Array.isArray(list)) return [...list];
    }
    if (typeof service.getWatchdogMetrics === "function") {
      const raw = service.getWatchdogMetrics();
      if (Array.isArray(raw)) return [...raw];
      if (isPlainRecord(raw)) {
        return Object.values(raw).filter((entry): entry is HostPluginMetricLike => isPlainRecord(entry));
      }
    }
  } catch {
    return [];
  }
  return [];
}

export function summarizeWindows(windows: readonly TrackedWindow[], redact = true): WindowSummary[] {
  return windows.map((win) => {
    const safeTitle = redact ? redactString(win.title ?? "", 160) : win.title ?? "";
    return {
      id: win.id,
      webContentsId: win.webContentsId,
      role: win.role,
      title: safeTitle,
      visible: win.isVisible(),
      destroyed: win.isDestroyed(),
    };
  });
}

export interface CapturePerfOptions {
  snifferActive: boolean;
  capturedIpcCount: number;
  droppedIpcCount: number;
  slowThresholdMs?: number;
  sampleEventLoopMs?: number;
  signal?: AbortSignal;
}

/**
 * Captures an on-demand performance waterfall snapshot.
 * Zero polling, zero persistent timers.
 */
export async function capturePerfSnapshot(
  ctx: PluginContext<DevtoolsConfig>,
  options: CapturePerfOptions,
): Promise<PerfWaterfallSnapshot> {
  const slowThresholdMs = options.slowThresholdMs ?? DEFAULT_SLOW_CALL_THRESHOLD_MS;
  const service = findHostPerfService(ctx);

  let snapshot: HostPerfSnapshotLike | undefined;
  let eventLoop: EventLoopSnapshot | undefined;
  if (service) {
    try {
      if (typeof service.getSnapshot === "function") {
        const rawSnap = service.getSnapshot();
        if (isPlainRecord(rawSnap)) {
          snapshot = rawSnap as HostPerfSnapshotLike;
          eventLoop = parseHostEventLoop(snapshot.eventLoopLag ?? snapshot.eventLoop);
        }
      }
      if (!eventLoop) {
        const raw =
          typeof service.getEventLoopSnapshot === "function"
            ? service.getEventLoopSnapshot()
            : typeof service.getEventLoopStats === "function"
              ? service.getEventLoopStats()
              : undefined;
        eventLoop = parseHostEventLoop(raw);
      }
    } catch {
      eventLoop = undefined;
    }
  }

  if (!eventLoop && typeof options.sampleEventLoopMs === "number" && options.sampleEventLoopMs > 0) {
    try {
      eventLoop = await sampleEventLoopOnce(options.sampleEventLoopMs, options.signal);
    } catch {
      eventLoop = undefined;
    }
  }

  if (!eventLoop) {
    eventLoop = {
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
      sampleCount: 0,
      source: "unavailable",
      sampledAt: Date.now(),
    };
  }

  const byPlugin = new Map<string, PluginPerfRow>();
  for (const rawMetric of collectHostPluginMetrics(service, snapshot)) {
    if (!rawMetric || typeof rawMetric.pluginId !== "string") continue;
    const row = normalizePluginPerfRow(rawMetric, slowThresholdMs);
    byPlugin.set(row.pluginId, row);
  }

  try {
    const selfMetric = ctx.getMetrics();
    if (selfMetric && !byPlugin.has(selfMetric.pluginId)) {
      const row = normalizePluginPerfRow(selfMetric, slowThresholdMs);
      byPlugin.set(row.pluginId, row);
    }
  } catch {
    // Host watchdog metrics unavailable in minimal test harness.
  }

  const plugins = Array.from(byPlugin.values()).sort((a, b) => {
    if (b.avgMs !== a.avgMs) return b.avgMs - a.avgMs;
    return a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0;
  });

  let totalSlowCalls = 0;
  let totalThrottled = 0;
  for (const row of plugins) {
    totalSlowCalls += row.slowCalls;
    totalThrottled += row.throttled;
  }

  return {
    capturedAt: Date.now(),
    slowThresholdMs,
    eventLoop,
    plugins,
    totalPlugins: plugins.length,
    totalSlowCalls,
    totalThrottled,
    windowCount: ctx.electron.listWindows().length,
    snifferActive: options.snifferActive,
    capturedIpcCount: options.capturedIpcCount,
    droppedIpcCount: options.droppedIpcCount,
  };
}

export interface BuildDiagnosticReportInput {
  config: DevtoolsConfig;
  perf: PerfWaterfallSnapshot;
  windows: readonly TrackedWindow[];
  ipcSamples: readonly CapturedIpcEntry[];
  logs: readonly LogEntry[];
}

/**
 * Builds a strictly redacted diagnostic JSON report.
 * Always enforces deep redaction regardless of live-viewer `redactSecrets` toggle.
 */
export function buildDiagnosticReport(input: BuildDiagnosticReportInput): DiagnosticReport {
  const redactedConfig = redactValue(input.config) as Record<string, unknown>;
  const redactedPerf = redactValue(input.perf) as PerfWaterfallSnapshot;
  const redactedWindows = summarizeWindows(input.windows, true);
  const redactedSamples = input.ipcSamples.map((entry) => ({
    id: entry.id,
    timestamp: entry.timestamp,
    channel: redactString(entry.channel, 256),
    direction: entry.direction,
    ...(entry.cmdName !== undefined ? { cmdName: redactString(entry.cmdName, 256) } : {}),
    ...(typeof entry.webContentsId === "number" ? { webContentsId: entry.webContentsId } : {}),
    ...(entry.origin !== undefined ? { origin: redactString(entry.origin, 128) } : {}),
    argsPreview: redactValue(entry.argsPreview) as unknown[],
    byteEstimate: entry.byteEstimate,
    redacted: true,
  }));
  const redactedLogs = redactValue(input.logs) as LogEntry[];

  const report: DiagnosticReport = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    plugin: {
      id: PLUGIN_ID,
      version: PLUGIN_VERSION,
      securityProfile: "safe",
      tier: "safe",
    },
    platform: process.platform,
    nodeVersion: process.version,
    config: redactedConfig,
    perf: redactedPerf,
    windows: redactedWindows,
    ipcSamples: redactedSamples,
    logs: redactedLogs,
    redacted: true,
  };

  if (typeof process.versions.electron === "string") {
    report.electronVersion = process.versions.electron;
  }

  return report;
}

function assertPathContained(baseDir: string, targetPath: string): void {
  const rel = relative(resolve(baseDir), resolve(targetPath));
  if (rel.startsWith("..") || rel.includes("..\\") || rel.includes("../")) {
    throw new Error("Diagnostic export path escaped plugin exports directory.");
  }
}

/**
 * Atomically writes a redacted diagnostic JSON report inside `<dataDir>/exports/`.
 */
export function exportDiagnosticsToFile(
  dataDir: string,
  report: DiagnosticReport,
  fileStamp?: string,
): { filePath: string; byteSize: number } {
  const exportsDir = resolve(dataDir, "exports");
  try {
    const existing = lstatSync(exportsDir);
    if (existing.isSymbolicLink()) {
      throw new Error("Refusing to write diagnostics into a symlinked exports directory.");
    }
    if (!existing.isDirectory()) {
      throw new Error("Diagnostic exports path exists and is not a directory.");
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw err;
    }
    mkdirSync(exportsDir, { recursive: true });
    const created = lstatSync(exportsDir);
    if (created.isSymbolicLink()) {
      throw new Error("Refusing to write diagnostics into a symlinked exports directory.");
    }
  }

  const stamp = (fileStamp ?? new Date().toISOString())
    .replace(/[^0-9A-Za-z_-]/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 48);
  const fileName = `y7nt-devtools-diag-${stamp}.json`;
  const targetPath = join(exportsDir, fileName);
  const tempPath = join(exportsDir, `.${fileName}.${process.pid}.${Date.now()}.tmp`);

  assertPathContained(exportsDir, targetPath);
  assertPathContained(exportsDir, tempPath);

  const payload = `${JSON.stringify(report, null, 2)}\n`;
  const byteSize = Buffer.byteLength(payload, "utf8");
  writeFileSync(tempPath, payload, "utf8");
  renameSync(tempPath, targetPath);

  return { filePath: targetPath, byteSize };
}
