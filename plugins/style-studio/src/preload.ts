import {
  STYLE_STUDIO_IPC_CHANNELS,
  type StyleStudioActionResult,
  type StyleStudioBridge,
  type StyleStudioConfig,
  type StyleStudioState,
  type StyleStudioUpdatePayload,
} from "./types";

export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (_event: unknown, ...args: unknown[]) => void): void;
  removeListener(channel: string, listener: (_event: unknown, ...args: unknown[]) => void): void;
}

export interface ContextBridgeLike {
  exposeInMainWorld(apiKey: string, api: unknown): void;
}

export const PRELOAD_GLOBAL_KEY = "y7ntStyleStudio";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createPreloadBridge(ipc: IpcRendererLike): StyleStudioBridge {
  const bridge: StyleStudioBridge = {
    async getState(): Promise<StyleStudioState> {
      const result = await ipc.invoke(STYLE_STUDIO_IPC_CHANNELS.getState);
      return result as StyleStudioState;
    },
    async saveSnippet(name: string, content: string): Promise<StyleStudioActionResult> {
      const result = await ipc.invoke(STYLE_STUDIO_IPC_CHANNELS.saveSnippet, name, content);
      return result as StyleStudioActionResult;
    },
    async deleteSnippet(name: string): Promise<StyleStudioActionResult> {
      const result = await ipc.invoke(STYLE_STUDIO_IPC_CHANNELS.deleteSnippet, name);
      return result as StyleStudioActionResult;
    },
    async setSnippetEnabled(name: string, enabled: boolean): Promise<StyleStudioActionResult> {
      const result = await ipc.invoke(STYLE_STUDIO_IPC_CHANNELS.setSnippetEnabled, name, enabled);
      return result as StyleStudioActionResult;
    },
    async reorderSnippets(order: readonly string[]): Promise<StyleStudioActionResult> {
      const result = await ipc.invoke(STYLE_STUDIO_IPC_CHANNELS.reorderSnippets, [...order]);
      return result as StyleStudioActionResult;
    },
    async updateConfig(partial: Partial<StyleStudioConfig>): Promise<StyleStudioActionResult> {
      const result = await ipc.invoke(STYLE_STUDIO_IPC_CHANNELS.updateConfig, partial);
      return result as StyleStudioActionResult;
    },
    async resetStyles(): Promise<StyleStudioActionResult> {
      const result = await ipc.invoke(STYLE_STUDIO_IPC_CHANNELS.resetStyles);
      return result as StyleStudioActionResult;
    },
    onStylesUpdated(handler: (payload: StyleStudioUpdatePayload) => void): () => void {
      const wrapped = (_event: unknown, payload: unknown) => {
        if (isRecord(payload)) {
          handler(payload as unknown as StyleStudioUpdatePayload);
        }
      };
      ipc.on(STYLE_STUDIO_IPC_CHANNELS.stylesUpdated, wrapped);
      return () => {
        ipc.removeListener(STYLE_STUDIO_IPC_CHANNELS.stylesUpdated, wrapped);
      };
    },
  };

  return Object.freeze(bridge);
}

export function attachPreloadBridge(
  ipc: IpcRendererLike,
  contextBridge: ContextBridgeLike,
  key = PRELOAD_GLOBAL_KEY,
): StyleStudioBridge {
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
    if (!isRecord(loaded)) return;

    const ipcCandidate = loaded["ipcRenderer"];
    const bridgeCandidate = loaded["contextBridge"];
    if (!isRecord(ipcCandidate) || !isRecord(bridgeCandidate)) return;
    if (
      typeof ipcCandidate["invoke"] !== "function" ||
      typeof ipcCandidate["on"] !== "function" ||
      typeof ipcCandidate["removeListener"] !== "function" ||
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
