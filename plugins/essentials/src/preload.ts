/**
 * `y7nt-essentials` preload script.
 *
 * Exposes a minimal frozen bridge via `contextBridge.exposeInMainWorld`
 * using asynchronous `ipcRenderer.invoke` only (zero `sendSync`).
 */

import {
  ESSENTIALS_IPC_CHANNELS,
  type EssentialsConfig,
  normalizeConfig,
} from "./config";
import { type DirectLinkOpenResult, extractDirectLink } from "./direct-link";

export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (_event: unknown, ...args: unknown[]) => void): void;
  removeListener(
    channel: string,
    listener: (_event: unknown, ...args: unknown[]) => void,
  ): void;
}

export interface ContextBridgeLike {
  exposeInMainWorld(apiKey: string, api: unknown): void;
}

export interface EssentialsPreloadBridge {
  openDirectLink(url: string): Promise<DirectLinkOpenResult>;
  toggleWindowPin(): Promise<boolean>;
  getWindowPinState(): Promise<boolean>;
  getConfig(): Promise<EssentialsConfig>;
  onConfigUpdated(handler: (next: EssentialsConfig) => void): () => void;
}

export function createPreloadBridge(
  ipcRenderer: IpcRendererLike,
): EssentialsPreloadBridge {
  const bridge: EssentialsPreloadBridge = {
    async openDirectLink(url: string): Promise<DirectLinkOpenResult> {
      const safeTarget = extractDirectLink(url);
      if (!safeTarget) {
        return { ok: false, reason: "blocked-unsafe-url" };
      }
      const res = await ipcRenderer.invoke(
        ESSENTIALS_IPC_CHANNELS.OPEN_EXTERNAL,
        safeTarget,
      );
      if (res && typeof res === "object" && "ok" in res) {
        return res as DirectLinkOpenResult;
      }
      return { ok: true, url: safeTarget };
    },

    async toggleWindowPin(): Promise<boolean> {
      const res = await ipcRenderer.invoke(ESSENTIALS_IPC_CHANNELS.TOGGLE_PIN);
      return Boolean(res);
    },

    async getWindowPinState(): Promise<boolean> {
      const res = await ipcRenderer.invoke(ESSENTIALS_IPC_CHANNELS.GET_PIN_STATE);
      return Boolean(res);
    },

    async getConfig(): Promise<EssentialsConfig> {
      const res = await ipcRenderer.invoke(ESSENTIALS_IPC_CHANNELS.GET_CONFIG);
      return normalizeConfig(
        res && typeof res === "object" ? (res as Partial<Record<string, unknown>>) : null,
      );
    },

    onConfigUpdated(handler: (next: EssentialsConfig) => void): () => void {
      const listener = (_event: unknown, payload: unknown): void => {
        const next = normalizeConfig(
          payload && typeof payload === "object"
            ? (payload as Partial<Record<string, unknown>>)
            : null,
        );
        handler(next);
      };
      ipcRenderer.on(ESSENTIALS_IPC_CHANNELS.CONFIG_UPDATED, listener);
      return () => {
        ipcRenderer.removeListener(ESSENTIALS_IPC_CHANNELS.CONFIG_UPDATED, listener);
      };
    },
  };

  return Object.freeze(bridge);
}

function loadElectronPreload():
  | { contextBridge?: ContextBridgeLike; ipcRenderer?: IpcRendererLike }
  | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("electron") as unknown;
    if (mod && typeof mod === "object") {
      return mod as { contextBridge?: ContextBridgeLike; ipcRenderer?: IpcRendererLike };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

const electronPreload = loadElectronPreload();
if (electronPreload?.contextBridge && electronPreload?.ipcRenderer) {
  electronPreload.contextBridge.exposeInMainWorld(
    "y7ntEssentials",
    createPreloadBridge(electronPreload.ipcRenderer),
  );
}
