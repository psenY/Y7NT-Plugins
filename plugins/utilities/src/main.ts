/**
 * `y7nt-utilities` main-process entrypoint (Manifest vNext).
 *
 * Guarantees:
 * - 100% user-triggered (zero background tasks, zero periodic polling).
 * - Disabled sub-features register zero IPC handlers.
 * - `translateApiKey` stays strictly in main-process memory; renderer only ever
 *   receives redacted `PublicUtilitiesConfig` (`hasApiKey: boolean`).
 * - Clean LIFO teardown via `ctx.effect`.
 * - Strictly async IPC and strict TypeScript (no synchronous IPC, no legacy XHR, no unsafe casts).
 */

import { join } from "node:path";
import type { EffectDisposer, PluginContext } from "@y7nt/sdk";
import {
  DEFAULT_UTILITIES_CONFIG,
  UTILITIES_IPC_CHANNELS,
  type PublicUtilitiesConfig,
  type UtilitiesConfig,
  normalizeConfig,
  redactConfigForRenderer,
  redactSecret,
} from "./config";
import { type QrOpenUrlResult, checkQrUrlForOpen } from "./qr";
import { type QuickSaveResult, quickSaveImage } from "./quick-save";
import { type TranslateOptions, type TranslateResult, translateText } from "./translate";

interface ElectronShellLike {
  openExternal(url: string): Promise<void>;
}

interface ElectronIpcMainEventLike {
  sender?: { id: number };
}

interface ElectronIpcMainLike {
  handle(
    channel: string,
    listener: (event: ElectronIpcMainEventLike, ...args: unknown[]) => unknown,
  ): void;
  removeHandler(channel: string): void;
}

export interface ElectronModuleLike {
  shell?: ElectronShellLike;
  ipcMain?: ElectronIpcMainLike;
}

function loadElectronModule(): ElectronModuleLike | undefined {
  try {
    const mod = require("electron") as unknown;
    if (mod && typeof mod === "object") {
      return mod as ElectronModuleLike;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function runLifo(disposers: EffectDisposer[]): Promise<void> {
  const snapshot = disposers.splice(0, disposers.length);
  for (let i = snapshot.length - 1; i >= 0; i--) {
    const dispose = snapshot[i];
    if (dispose) {
      await dispose();
    }
  }
}

function toUint8Array(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return undefined;
}

export interface MainLifecycleDeps {
  electron?: ElectronModuleLike;
  fetchImpl?: typeof fetch;
  translateTimeoutMs?: number;
  maxTranslateResponseBytes?: number;
  maxQuickSaveBytes?: number;
}

export interface UtilitiesMainHandle {
  getConfig(): UtilitiesConfig;
  getPublicConfig(): PublicUtilitiesConfig;
  translate(text: string, targetLang?: string): Promise<TranslateResult>;
  openQrUrl(rawUrl: string): Promise<QrOpenUrlResult>;
  quickSave(req: { filename: string; data: Uint8Array; fallbackExt?: string }): Promise<QuickSaveResult>;
  dispose(): Promise<void>;
}

/**
 * Mounts enabled `y7nt-utilities` main-process handlers onto a `PluginContext`.
 * Exported for deterministic unit testing alongside `activate`/`deactivate`.
 */
export function mountUtilitiesMain(
  ctx: PluginContext<UtilitiesConfig>,
  deps: MainLifecycleDeps = {},
): UtilitiesMainHandle {
  const electronMod = deps.electron ?? loadElectronModule();
  const saveDir = join(ctx.paths.dataDir, "saved");

  let currentConfig: UtilitiesConfig = normalizeConfig(ctx.config.get());
  let featureDisposers: EffectDisposer[] = [];
  let disposed = false;
  let reloadQueue: Promise<void> = Promise.resolve();

  const registerIpcHandler = (
    channel: string,
    handler: (event: ElectronIpcMainEventLike, ...args: unknown[]) => unknown,
  ): EffectDisposer | undefined => {
    const ipcMain = electronMod?.ipcMain;
    if (!ipcMain) {
      return undefined;
    }
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, handler);
    return () => {
      ipcMain.removeHandler(channel);
    };
  };

  const translateSafe = async (text: string, targetLang?: string): Promise<TranslateResult> => {
    const options: TranslateOptions = {
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.translateTimeoutMs,
      maxResponseBytes: deps.maxTranslateResponseBytes,
      targetLang,
    };
    const result = await translateText(text, currentConfig, options);
    if (!result.ok) {
      ctx.logger.warn("On-demand translate failed", {
        provider: currentConfig.translateProvider,
        reason: result.reason,
        status: result.status,
        message: redactSecret(result.message, currentConfig.translateApiKey),
      });
    } else {
      ctx.logger.info("On-demand translate completed", {
        provider: result.provider,
        targetLang: result.targetLang,
        inputLength: text.length,
        outputLength: result.translatedText.length,
      });
    }
    return result;
  };

  const openQrUrlSafe = async (rawUrl: string): Promise<QrOpenUrlResult> => {
    if (!currentConfig.enableQrDecode) {
      return { ok: false, reason: "disabled" };
    }
    const check = checkQrUrlForOpen(rawUrl);
    if (!check.allowed) {
      ctx.logger.warn("Blocked unsafe QR URL", { reason: check.reason });
      return { ok: false, reason: check.reason };
    }
    const shell = electronMod?.shell;
    if (!shell || typeof shell.openExternal !== "function") {
      return { ok: false, reason: "shell-unavailable" };
    }
    try {
      await shell.openExternal(check.url);
      return { ok: true, url: check.url };
    } catch (err) {
      const detail = err instanceof Error ? err.message : "open-external-failed";
      return { ok: false, reason: detail };
    }
  };

  const quickSaveSafe = async (req: {
    filename: string;
    data: Uint8Array;
    fallbackExt?: string;
  }): Promise<QuickSaveResult> => {
    const result = await quickSaveImage({
      enabled: currentConfig.enableQuickSave,
      targetDir: saveDir,
      filename: req.filename,
      data: req.data,
      fallbackExt: req.fallbackExt,
      maxBytes: deps.maxQuickSaveBytes,
    });
    if (!result.ok) {
      ctx.logger.warn("Quick save failed", {
        reason: result.reason,
        message: result.message,
      });
    } else {
      ctx.logger.info("Quick save completed", {
        filename: result.filename,
        sizeBytes: result.sizeBytes,
      });
    }
    return result;
  };

  const applySubFeatures = (config: UtilitiesConfig): void => {
    if (disposed) {
      return;
    }

    // Always expose redacted config read handler when running under Electron IPC.
    const offConfig = registerIpcHandler(UTILITIES_IPC_CHANNELS.GET_CONFIG, () =>
      redactConfigForRenderer(currentConfig),
    );
    if (offConfig) {
      featureDisposers.push(offConfig);
    }

    // On-demand translate handler (registered ONLY when explicitly enabled).
    if (config.enableTranslate) {
      const offTranslate = registerIpcHandler(
        UTILITIES_IPC_CHANNELS.TRANSLATE,
        (_event, rawText, rawTargetLang) => {
          if (typeof rawText !== "string") {
            return {
              ok: false,
              reason: "empty-text",
              message: "Translation text must be a string.",
            } satisfies TranslateResult;
          }
          const targetLang = typeof rawTargetLang === "string" ? rawTargetLang : undefined;
          return translateSafe(rawText, targetLang);
        },
      );
      if (offTranslate) {
        featureDisposers.push(offTranslate);
      }
    }

    // Safe QR URL opener (registered ONLY when local QR decoding is enabled).
    if (config.enableQrDecode) {
      const offOpenQr = registerIpcHandler(
        UTILITIES_IPC_CHANNELS.OPEN_QR_URL,
        (_event, rawUrl) => {
          if (typeof rawUrl !== "string") {
            return { ok: false, reason: "invalid-url" } satisfies QrOpenUrlResult;
          }
          return openQrUrlSafe(rawUrl);
        },
      );
      if (offOpenQr) {
        featureDisposers.push(offOpenQr);
      }
    }

    // Safe local quick-save handler (registered ONLY when enabled).
    if (config.enableQuickSave) {
      const offQuickSave = registerIpcHandler(
        UTILITIES_IPC_CHANNELS.QUICK_SAVE,
        (_event, rawReq) => {
          if (!rawReq || typeof rawReq !== "object") {
            return {
              ok: false,
              reason: "invalid-filename",
              message: "Invalid quick-save payload.",
            } satisfies QuickSaveResult;
          }
          const payload = rawReq as Record<string, unknown>;
          const bytes = toUint8Array(payload.data);
          if (typeof payload.filename !== "string" || !bytes) {
            return {
              ok: false,
              reason: "empty-data",
              message: "Quick-save requires a filename string and binary data.",
            } satisfies QuickSaveResult;
          }
          return quickSaveSafe({
            filename: payload.filename,
            data: bytes,
            fallbackExt: typeof payload.fallbackExt === "string" ? payload.fallbackExt : undefined,
          });
        },
      );
      if (offQuickSave) {
        featureDisposers.push(offQuickSave);
      }
    }
  };

  applySubFeatures(currentConfig);

  const offConfigChange = ctx.config.onChange((next) => {
    if (disposed) {
      return;
    }
    const normalized = normalizeConfig(next);
    currentConfig = normalized;
    reloadQueue = reloadQueue.then(async () => {
      await runLifo(featureDisposers);
      if (disposed) {
        return;
      }
      applySubFeatures(normalized);
      const redacted = redactConfigForRenderer(normalized);
      for (const win of ctx.electron.listWindows()) {
        if (!win.isDestroyed()) {
          win.send(UTILITIES_IPC_CHANNELS.CONFIG_UPDATED, redacted);
        }
      }
    });
  });

  const teardown: EffectDisposer = async () => {
    if (disposed) {
      return;
    }
    disposed = true;
    await offConfigChange();
    await reloadQueue;
    await runLifo(featureDisposers);
  };

  ctx.effect(teardown);

  return {
    getConfig: () => ({ ...currentConfig }),
    getPublicConfig: () => redactConfigForRenderer(currentConfig),
    translate: translateSafe,
    openQrUrl: openQrUrlSafe,
    quickSave: quickSaveSafe,
    dispose: () => Promise.resolve(teardown()),
  };
}

let activeHandle: UtilitiesMainHandle | undefined;

export function activate(ctx: PluginContext<UtilitiesConfig>): void {
  if (activeHandle) {
    void activeHandle.dispose();
    activeHandle = undefined;
  }
  const initialConfig = normalizeConfig(ctx.config.get() ?? DEFAULT_UTILITIES_CONFIG);
  ctx.logger.info("Activating y7nt-utilities", {
    enableQrDecode: initialConfig.enableQrDecode,
    enableTranslate: initialConfig.enableTranslate,
    translateProvider: initialConfig.translateProvider,
    hasApiKey: initialConfig.translateApiKey.length > 0,
    enableQuickSave: initialConfig.enableQuickSave,
  });
  activeHandle = mountUtilitiesMain(ctx);
}

export async function deactivate(): Promise<void> {
  const handle = activeHandle;
  activeHandle = undefined;
  if (handle) {
    await handle.dispose();
  }
}
