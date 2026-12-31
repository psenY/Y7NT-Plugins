/**
 * `y7nt-essentials` main-process entrypoint (Manifest vNext).
 *
 * Strictly enforces:
 * - Disabled sub-feature = 0 IPC transforms, 0 listeners, 0 observers, 0 overhead.
 * - All active disposers are registered with `ctx.effect` for LIFO teardown.
 * - Zero `sendSync`, zero `setInterval(`, zero `XMLHttpRequest`, zero wildcard `"*"`.
 * - Safe external launch via `shell.openExternal` or `execFile` (`shell: false`).
 */

import { execFile as nodeExecFile } from "node:child_process";
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { EffectDisposer, PluginContext } from "@y7nt/sdk";
import {
  DEFAULT_ESSENTIALS_CONFIG,
  ESSENTIALS_IPC_CHANNELS,
  type EssentialsConfig,
  normalizeConfig,
} from "./config";
import {
  type DirectLinkOpenResult,
  type ExecFileFn,
  openDirectLink,
  setupDirectLink,
} from "./direct-link";
import { setupQuietUpdate } from "./quiet-update";
import {
  type PinnableWindow,
  WindowPinController,
  setupWindowPin,
} from "./window-pin";

interface ElectronShellLike {
  openExternal(url: string): Promise<void>;
}

interface ElectronBrowserWindowLike extends PinnableWindow {
  webContents?: { id: number };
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

interface ElectronModuleLike {
  shell?: ElectronShellLike;
  ipcMain?: ElectronIpcMainLike;
  BrowserWindow?: {
    getAllWindows(): ElectronBrowserWindowLike[];
    getFocusedWindow(): ElectronBrowserWindowLike | null;
    fromId?(id: number): ElectronBrowserWindowLike | null;
  };
}

function loadElectronModule(): ElectronModuleLike | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("electron") as unknown;
    if (mod && typeof mod === "object") {
      return mod as ElectronModuleLike;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function defaultIsExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

const defaultExecFile: ExecFileFn = (file, args, options) => {
  return new Promise<void>((resolve, reject) => {
    const child = nodeExecFile(
      file,
      [...args],
      { shell: options.shell, windowsHide: options.windowsHide },
      (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      },
    );
    if (child && typeof child.unref === "function") {
      child.unref();
    }
  });
};

async function runLifo(disposers: EffectDisposer[]): Promise<void> {
  const snapshot = disposers.splice(0, disposers.length);
  for (let i = snapshot.length - 1; i >= 0; i--) {
    const dispose = snapshot[i];
    if (dispose) {
      await dispose();
    }
  }
}

export interface MainLifecycleDeps {
  electron?: ElectronModuleLike;
  execFile?: ExecFileFn;
  isExistingFile?: (filePath: string) => boolean;
  isAbsolutePath?: (filePath: string) => boolean;
}

export interface EssentialsMainHandle {
  readonly pinController: WindowPinController;
  getConfig(): EssentialsConfig;
  openExternal(rawUrl: string): Promise<DirectLinkOpenResult>;
  dispose(): Promise<void>;
}

/**
 * Mounts enabled `y7nt-essentials` main-process sub-features onto a PluginContext.
 * Exported for deterministic unit testing alongside `activate`/`deactivate`.
 */
export function mountEssentialsMain(
  ctx: PluginContext<EssentialsConfig>,
  deps: MainLifecycleDeps = {},
): EssentialsMainHandle {
  const electronMod = deps.electron ?? loadElectronModule();
  const execFileFn = deps.execFile ?? defaultExecFile;
  const isExistingFileFn = deps.isExistingFile ?? defaultIsExistingFile;
  const isAbsolutePathFn = deps.isAbsolutePath ?? isAbsolute;

  const pinController = new WindowPinController();
  let currentConfig: EssentialsConfig = normalizeConfig(ctx.config.get());
  let featureDisposers: EffectDisposer[] = [];
  let reloadQueue: Promise<void> = Promise.resolve();
  let disposed = false;

  const resolveWindowById = (windowId: number): PinnableWindow | undefined => {
    const bw = electronMod?.BrowserWindow;
    if (!bw) {
      return undefined;
    }
    if (typeof bw.fromId === "function") {
      return bw.fromId(windowId) ?? undefined;
    }
    return bw.getAllWindows().find((w) => w.id === windowId);
  };

  const resolveWindowForEvent = (
    event: ElectronIpcMainEventLike | undefined,
  ): PinnableWindow | undefined => {
    const bw = electronMod?.BrowserWindow;
    if (!bw) {
      return undefined;
    }
    const senderId = event?.sender?.id;
    if (typeof senderId === "number") {
      const matched = bw.getAllWindows().find((w) => w.webContents?.id === senderId);
      if (matched) {
        return matched;
      }
    }
    return bw.getFocusedWindow() ?? bw.getAllWindows()[0];
  };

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

  const openExternalSafe = (rawUrl: string): Promise<DirectLinkOpenResult> => {
    return openDirectLink(rawUrl, {
      customBrowserPath: currentConfig.customBrowserPath,
      openExternal: electronMod?.shell
        ? (url) => electronMod.shell!.openExternal(url)
        : undefined,
      execFile: execFileFn,
      isAbsolutePath: isAbsolutePathFn,
      isExistingFile: isExistingFileFn,
    });
  };

  const applySubFeatures = (config: EssentialsConfig): void => {
    if (disposed) {
      return;
    }
    // 1. Direct link unwrapping & safe external opener
    if (config.directLink) {
      featureDisposers.push(
        setupDirectLink({
          ipc: ctx.electron.ipc,
          enabled: true,
        }),
      );
      const offOpen = registerIpcHandler(
        ESSENTIALS_IPC_CHANNELS.OPEN_EXTERNAL,
        (_event, rawUrl) => {
          if (typeof rawUrl !== "string") {
            return { ok: false, reason: "invalid-url-argument" };
          }
          return openExternalSafe(rawUrl);
        },
      );
      if (offOpen) {
        featureDisposers.push(offOpen);
      }
    }

    // 2. Window always-on-top toggle
    if (config.windowOnTop) {
      const pinHandle = setupWindowPin({
        enabled: true,
        controller: pinController,
        onWindowDestroyed: (handler) => ctx.electron.onWindowDestroyed(handler),
        resolveWindow: resolveWindowById,
        unpinOnDispose: true,
      });
      featureDisposers.push(pinHandle.dispose);

      const offToggle = registerIpcHandler(
        ESSENTIALS_IPC_CHANNELS.TOGGLE_PIN,
        (event) => pinController.toggle(resolveWindowForEvent(event)),
      );
      if (offToggle) {
        featureDisposers.push(offToggle);
      }

      const offGetState = registerIpcHandler(
        ESSENTIALS_IPC_CHANNELS.GET_PIN_STATE,
        (event) => pinController.isPinned(resolveWindowForEvent(event)),
      );
      if (offGetState) {
        featureDisposers.push(offGetState);
      }
    }

    // 3. Quiet update-nag IPC filter (targeted channels only, zero wildcard)
    if (config.quietUpdate) {
      featureDisposers.push(setupQuietUpdate(ctx.electron.ipc, true));
    }

    // 4. Read-only config handler for preload/renderer when running inside Electron
    if (electronMod?.ipcMain) {
      const offConfig = registerIpcHandler(
        ESSENTIALS_IPC_CHANNELS.GET_CONFIG,
        () => ({ ...currentConfig }),
      );
      if (offConfig) {
        featureDisposers.push(offConfig);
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
    reloadQueue = reloadQueue
      .then(async () => {
        if (disposed) {
          return;
        }
        await runLifo(featureDisposers);
        if (disposed) {
          return;
        }
        applySubFeatures(normalized);
        for (const win of ctx.electron.listWindows()) {
          if (!win.isDestroyed()) {
            win.send(ESSENTIALS_IPC_CHANNELS.CONFIG_UPDATED, { ...normalized });
          }
        }
      })
      .catch((err) => {
        ctx.logger.warn("Failed reloading y7nt-essentials config", {
          error: err instanceof Error ? err.message : String(err),
        });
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
    pinController,
    getConfig: () => ({ ...currentConfig }),
    openExternal: openExternalSafe,
    dispose: () => Promise.resolve(teardown()),
  };
}

let activeHandle: EssentialsMainHandle | undefined;

export function activate(ctx: PluginContext<EssentialsConfig>): void {
  if (activeHandle) {
    void activeHandle.dispose();
    activeHandle = undefined;
  }
  const initialConfig = normalizeConfig(ctx.config.get() ?? DEFAULT_ESSENTIALS_CONFIG);
  ctx.logger.info("Activating y7nt-essentials", {
    directLink: initialConfig.directLink,
    windowOnTop: initialConfig.windowOnTop,
    markdownRender: initialConfig.markdownRender,
    uiDeclutter: initialConfig.uiDeclutter,
    demoPrivacyMode: initialConfig.demoPrivacyMode,
    quietUpdate: initialConfig.quietUpdate,
  });
  activeHandle = mountEssentialsMain(ctx);
}

export async function deactivate(): Promise<void> {
  const handle = activeHandle;
  activeHandle = undefined;
  if (handle) {
    await handle.dispose();
  }
}
