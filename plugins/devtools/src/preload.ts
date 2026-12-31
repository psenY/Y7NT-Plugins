import {
  DEVTOOLS_IPC_CHANNELS,
  isPlainRecord,
  type CapturedIpcEntry,
  type DevtoolsActionResult,
  type DevtoolsBridge,
  type DevtoolsConfig,
  type DevtoolsState,
  type DiagnosticExportResult,
  type PerfWaterfallSnapshot,
  type SnifferFilterInput,
  type SnifferStatus,
} from "./types";

export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}

export interface ContextBridgeLike {
  exposeInMainWorld(apiKey: string, api: unknown): void;
}

export const PRELOAD_GLOBAL_KEY = "y7ntDevtools";

export function createPreloadBridge(ipc: IpcRendererLike): DevtoolsBridge {
  const bridge: DevtoolsBridge = {
    async openPanel(): Promise<DevtoolsActionResult<DevtoolsState>> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.openPanel);
      return result as DevtoolsActionResult<DevtoolsState>;
    },
    async closePanel(): Promise<DevtoolsActionResult<DevtoolsState>> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.closePanel);
      return result as DevtoolsActionResult<DevtoolsState>;
    },
    async getState(): Promise<DevtoolsState> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.getState);
      return result as DevtoolsState;
    },
    async startCapture(filter: SnifferFilterInput): Promise<DevtoolsActionResult<SnifferStatus>> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.startCapture, filter);
      return result as DevtoolsActionResult<SnifferStatus>;
    },
    async stopCapture(): Promise<DevtoolsActionResult<SnifferStatus>> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.stopCapture);
      return result as DevtoolsActionResult<SnifferStatus>;
    },
    async clearEntries(): Promise<DevtoolsActionResult<SnifferStatus>> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.clearEntries);
      return result as DevtoolsActionResult<SnifferStatus>;
    },
    async getEntries(limit?: number, query?: string): Promise<CapturedIpcEntry[]> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.getEntries, limit, query);
      return Array.isArray(result) ? (result as CapturedIpcEntry[]) : [];
    },
    async getPerfSnapshot(sampleEventLoopMs?: number): Promise<PerfWaterfallSnapshot> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.getPerfSnapshot, sampleEventLoopMs);
      return result as PerfWaterfallSnapshot;
    },
    async exportDiagnostics(persistToDisk = false): Promise<DiagnosticExportResult> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.exportDiagnostics, persistToDisk);
      return result as DiagnosticExportResult;
    },
    async updateConfig(
      partial: Partial<DevtoolsConfig>,
    ): Promise<DevtoolsActionResult<DevtoolsConfig>> {
      const result = await ipc.invoke(DEVTOOLS_IPC_CHANNELS.updateConfig, partial);
      return result as DevtoolsActionResult<DevtoolsConfig>;
    },
  };

  return Object.freeze(bridge);
}

export function attachPreloadBridge(
  ipc: IpcRendererLike,
  contextBridge: ContextBridgeLike,
  key = PRELOAD_GLOBAL_KEY,
): DevtoolsBridge {
  const bridge = createPreloadBridge(ipc);
  contextBridge.exposeInMainWorld(key, bridge);
  return bridge;
}

function tryBootstrapElectronPreload(): void {
  if (typeof process === "undefined" || typeof process.versions?.electron !== "string") {
    return;
  }
  if (typeof require !== "function") {
    return;
  }
  try {
    const moduleName = "electron";
    const loaded: unknown = require(moduleName);
    if (!isPlainRecord(loaded)) return;

    const ipcCandidate = loaded["ipcRenderer"];
    const bridgeCandidate = loaded["contextBridge"];
    if (!isPlainRecord(ipcCandidate) || !isPlainRecord(bridgeCandidate)) return;
    if (
      typeof ipcCandidate["invoke"] !== "function" ||
      typeof bridgeCandidate["exposeInMainWorld"] !== "function"
    ) {
      return;
    }

    attachPreloadBridge(
      ipcCandidate as unknown as IpcRendererLike,
      bridgeCandidate as unknown as ContextBridgeLike,
    );
  } catch {
    // Non-Electron preload context or unavailable bridge.
  }
}

tryBootstrapElectronPreload();
