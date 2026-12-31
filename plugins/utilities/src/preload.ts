/**
 * `y7nt-utilities` preload script.
 *
 * Exposes a minimal frozen bridge via `contextBridge.exposeInMainWorld`
 * using asynchronous `ipcRenderer.invoke` only (no synchronous IPC).
 * Never exposes `translateApiKey` to the renderer process.
 */

import {
  type PublicUtilitiesConfig,
  UTILITIES_IPC_CHANNELS,
  normalizePublicConfig,
} from "./config";
import { type QrOpenUrlResult, checkQrUrlForOpen } from "./qr";
import { type QuickSaveResult } from "./quick-save";
import { type TranslateResult } from "./translate";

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

export interface QuickSaveRequest {
  filename: string;
  data: Uint8Array;
  fallbackExt?: string;
}

export interface UtilitiesPreloadBridge {
  getConfig(): Promise<PublicUtilitiesConfig>;
  onConfigUpdated(handler: (next: PublicUtilitiesConfig) => void): () => void;
  translate(text: string, targetLang?: string): Promise<TranslateResult>;
  openQrUrl(url: string): Promise<QrOpenUrlResult>;
  quickSave(req: QuickSaveRequest): Promise<QuickSaveResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function createPreloadBridge(
  ipcRenderer: IpcRendererLike,
): UtilitiesPreloadBridge {
  const bridge: UtilitiesPreloadBridge = {
    async getConfig(): Promise<PublicUtilitiesConfig> {
      const res = await ipcRenderer.invoke(UTILITIES_IPC_CHANNELS.GET_CONFIG);
      return normalizePublicConfig(isRecord(res) ? res : null);
    },

    onConfigUpdated(handler: (next: PublicUtilitiesConfig) => void): () => void {
      const listener = (_event: unknown, payload: unknown): void => {
        handler(normalizePublicConfig(isRecord(payload) ? payload : null));
      };
      ipcRenderer.on(UTILITIES_IPC_CHANNELS.CONFIG_UPDATED, listener);
      return () => {
        ipcRenderer.removeListener(UTILITIES_IPC_CHANNELS.CONFIG_UPDATED, listener);
      };
    },

    async translate(text: string, targetLang?: string): Promise<TranslateResult> {
      if (typeof text !== "string" || text.trim().length === 0) {
        return {
          ok: false,
          reason: "empty-text",
          message: "Cannot translate empty text.",
        };
      }
      const res = await ipcRenderer.invoke(
        UTILITIES_IPC_CHANNELS.TRANSLATE,
        text,
        targetLang,
      );
      if (isRecord(res) && typeof res.ok === "boolean") {
        return res as unknown as TranslateResult;
      }
      return {
        ok: false,
        reason: "invalid-response",
        message: "Unexpected translate response from main process.",
      };
    },

    async openQrUrl(url: string): Promise<QrOpenUrlResult> {
      const check = checkQrUrlForOpen(url);
      if (!check.allowed) {
        return { ok: false, reason: check.reason };
      }
      const res = await ipcRenderer.invoke(UTILITIES_IPC_CHANNELS.OPEN_QR_URL, check.url);
      if (isRecord(res) && typeof res.ok === "boolean") {
        return res as unknown as QrOpenUrlResult;
      }
      return { ok: false, reason: "invalid-response" };
    },

    async quickSave(req: QuickSaveRequest): Promise<QuickSaveResult> {
      if (!req || typeof req.filename !== "string" || !(req.data instanceof Uint8Array)) {
        return {
          ok: false,
          reason: "empty-data",
          message: "Invalid quick-save request.",
        };
      }
      const res = await ipcRenderer.invoke(UTILITIES_IPC_CHANNELS.QUICK_SAVE, {
        filename: req.filename,
        data: req.data,
        fallbackExt: req.fallbackExt,
      });
      if (isRecord(res) && typeof res.ok === "boolean") {
        return res as unknown as QuickSaveResult;
      }
      return {
        ok: false,
        reason: "io-error",
        message: "Unexpected quick-save response from main process.",
      };
    },
  };

  return Object.freeze(bridge);
}

function loadElectronPreload():
  | { contextBridge?: ContextBridgeLike; ipcRenderer?: IpcRendererLike }
  | undefined {
  try {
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
    "y7ntUtilities",
    createPreloadBridge(electronPreload.ipcRenderer),
  );
}
