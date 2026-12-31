/**
 * Preload bridge for `y7nt-anti-recall`.
 *
 * Strictly async (`ipcRenderer.invoke` / `ipcRenderer.on`).
 * Zero `sendSync`, zero `XMLHttpRequest`, zero `setInterval`, zero Node fs exposure.
 */

import { IPC_UI_CHANNELS, type AntiRecallStateSnapshot, type RecallQuery, type RecallRecord } from "./types";

interface ContextBridgeLike {
  exposeInMainWorld(apiKey: string, api: unknown): void;
}

interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (_event: unknown, payload: unknown) => void): void;
  removeListener(channel: string, listener: (_event: unknown, payload: unknown) => void): void;
}

export interface AntiRecallRendererBridge {
  getState(): Promise<AntiRecallStateSnapshot>;
  getHistory(query?: RecallQuery): Promise<RecallRecord[]>;
  clearHistory(): Promise<number>;
  onRecalled(handler: (record: RecallRecord) => void): () => void;
  onStateChange(handler: (state: AntiRecallStateSnapshot) => void): () => void;
}

function getElectronBridge(): { contextBridge?: ContextBridgeLike; ipcRenderer?: IpcRendererLike } {
  try {
    // Dynamic require avoids breaking pure Node test environments without Electron.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electronMod = require("electron") as {
      contextBridge?: ContextBridgeLike;
      ipcRenderer?: IpcRendererLike;
    };
    return electronMod;
  } catch {
    return {};
  }
}

export function createRendererBridge(ipcRenderer: IpcRendererLike): AntiRecallRendererBridge {
  return {
    getState: async () => {
      return (await ipcRenderer.invoke(IPC_UI_CHANNELS.getState)) as AntiRecallStateSnapshot;
    },
    getHistory: async (query?: RecallQuery) => {
      return (await ipcRenderer.invoke(IPC_UI_CHANNELS.getHistory, query)) as RecallRecord[];
    },
    clearHistory: async () => {
      return (await ipcRenderer.invoke(IPC_UI_CHANNELS.clearHistory)) as number;
    },
    onRecalled: (handler) => {
      const wrapped = (_event: unknown, payload: unknown): void => {
        if (payload && typeof payload === "object") {
          handler(payload as RecallRecord);
        }
      };
      ipcRenderer.on(IPC_UI_CHANNELS.recalledEvent, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_UI_CHANNELS.recalledEvent, wrapped);
      };
    },
    onStateChange: (handler) => {
      const wrapped = (_event: unknown, payload: unknown): void => {
        if (payload && typeof payload === "object") {
          handler(payload as AntiRecallStateSnapshot);
        }
      };
      ipcRenderer.on(IPC_UI_CHANNELS.stateEvent, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_UI_CHANNELS.stateEvent, wrapped);
      };
    },
  };
}

const { contextBridge, ipcRenderer } = getElectronBridge();
if (contextBridge && ipcRenderer) {
  const bridge = createRendererBridge(ipcRenderer);
  try {
    contextBridge.exposeInMainWorld("y7ntAntiRecall", bridge);
  } catch {
    // Ignore duplicate registration across soft reloads
  }
}
