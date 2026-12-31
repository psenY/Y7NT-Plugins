/**
 * Main-process entrypoint for `y7nt-anti-recall`.
 *
 * Lifecycle guarantees:
 * - Zero `"*"` wildcard IPC listeners.
 * - Zero listeners attached when `config.enabled === false`.
 * - Zero outbound protocol modification (`direction: "down"` only).
 * - Clean LIFO teardown via `ctx.effect` and synchronous persistence flush on deactivate.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  EffectDisposer,
  PluginContext,
  PluginLifecycleHooks,
} from "@y7nt/sdk";
import { AntiRecallCache } from "./cache";
import { AntiRecallInterceptor } from "./interceptor";
import {
  IPC_UI_CHANNELS,
  PLUGIN_ID,
  SERVICE_ID,
  TARGET_INBOUND_CHANNELS,
  normalizeConfig,
  type AntiRecallConfig,
  type AntiRecallServiceApi,
  type AntiRecallStateSnapshot,
  type RecallQuery,
  type RecallRecord,
} from "./types";

interface ElectronIpcMainLike {
  handle?(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown): void;
  removeHandler?(channel: string): void;
}

function getOptionalIpcMain(): ElectronIpcMainLike | undefined {
  try {
    // Only present inside Electron main runtime; cleanly absent in standalone Node tests.
    const electronMod = (globalThis as { __electron?: { ipcMain?: ElectronIpcMainLike } }).__electron;
    if (electronMod?.ipcMain) {
      return electronMod.ipcMain;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

let activeTeardown: (() => void) | undefined;

export function activate(ctx: PluginContext<AntiRecallConfig>): void {
  let config: AntiRecallConfig = normalizeConfig(ctx.config.get());

  const cache = new AntiRecallCache({
    dataDir: ctx.paths.dataDir,
    maxEntries: config.maxCachedMessages,
    retentionHours: config.retentionHours,
    persistLocally: config.persistLocally,
    excludedPeers: config.excludedPeers,
  });

  const buildState = (): AntiRecallStateSnapshot => ({
    enabled: config.enabled,
    badgeText: config.badgeText,
    persistLocally: config.persistLocally,
    maxCachedMessages: config.maxCachedMessages,
    retentionHours: config.retentionHours,
    cacheSize: cache.getCacheSize(),
    recallCount: cache.getRecallCount(),
    excludedPeerCount: cache.getExcludedPeerCount(),
  });

  const broadcast = (channel: string, payload: unknown): void => {
    try {
      const windows = ctx.electron.listWindows();
      for (const win of windows) {
        if (!win.isDestroyed()) {
          win.send(channel, payload);
        }
      }
    } catch {
      // Ignore transient window teardown errors
    }
  };

  const interceptor = new AntiRecallInterceptor({
    cache,
    getConfig: () => config,
    onRecall: (record: RecallRecord) => {
      broadcast(IPC_UI_CHANNELS.recalledEvent, record);
    },
  });

  let ipcDisposers: EffectDisposer[] = [];

  const detachIpcListeners = (): void => {
    const toDispose = ipcDisposers;
    ipcDisposers = [];
    for (let i = toDispose.length - 1; i >= 0; i--) {
      const fn = toDispose[i];
      if (fn) {
        void fn();
      }
    }
  };

  const attachIpcListeners = (): void => {
    if (ipcDisposers.length > 0) return;
    for (const channel of TARGET_INBOUND_CHANNELS) {
      const off = ctx.electron.ipc.transform(
        channel,
        (packet) => interceptor.handlePacket(packet),
        {
          direction: "down",
          priority: 10,
          pluginId: PLUGIN_ID,
        },
      );
      ipcDisposers.push(off);
    }
  };

  if (config.enabled) {
    attachIpcListeners();
  }

  // Dynamic config updates without restarting QQ
  const offConfig = ctx.config.onChange((nextRaw) => {
    const next = normalizeConfig(nextRaw);
    const wasEnabled = config.enabled;
    config = next;

    cache.updateOptions({
      maxEntries: next.maxCachedMessages,
      retentionHours: next.retentionHours,
      persistLocally: next.persistLocally,
      excludedPeers: next.excludedPeers,
    });

    if (next.enabled && !wasEnabled) {
      attachIpcListeners();
    } else if (!next.enabled && wasEnabled) {
      detachIpcListeners();
    }

    broadcast(IPC_UI_CHANNELS.stateEvent, buildState());
  });
  ctx.effect(offConfig);

  // Register preload bridge if bundle exists
  const preloadPath = join(ctx.paths.pluginDir, "dist", "preload.cjs");
  if (existsSync(preloadPath)) {
    const offPreload = ctx.electron.preloads.register({
      id: "__y7nt_anti_recall_preload__",
      type: "frame",
      filePath: preloadPath,
      ownerId: PLUGIN_ID,
    });
    ctx.effect(offPreload);
  }

  // Service API for host/tests/renderer bridge
  const serviceApi: AntiRecallServiceApi = {
    getState: buildState,
    getHistory: (query?: RecallQuery) => cache.searchRecalls(query),
    clearHistory: () => {
      const cleared = cache.clearHistory();
      broadcast(IPC_UI_CHANNELS.stateEvent, buildState());
      return cleared;
    },
    flush: () => cache.flush(),
  };

  const offService = ctx.services.register(SERVICE_ID, serviceApi);
  ctx.effect(offService);

  // Optional ipcMain handlers when running in Electron main process
  const ipcMain = getOptionalIpcMain();
  if (ipcMain && typeof ipcMain.handle === "function") {
    ipcMain.handle(IPC_UI_CHANNELS.getState, () => serviceApi.getState());
    ipcMain.handle(IPC_UI_CHANNELS.getHistory, (_event, query) => {
      const safeQuery =
        query && typeof query === "object" && !Array.isArray(query)
          ? (query as RecallQuery)
          : undefined;
      return serviceApi.getHistory(safeQuery);
    });
    ipcMain.handle(IPC_UI_CHANNELS.clearHistory, () => serviceApi.clearHistory());

    ctx.effect(() => {
      ipcMain.removeHandler?.(IPC_UI_CHANNELS.getState);
      ipcMain.removeHandler?.(IPC_UI_CHANNELS.getHistory);
      ipcMain.removeHandler?.(IPC_UI_CHANNELS.clearHistory);
    });
  }

  const teardown = (): void => {
    detachIpcListeners();
    cache.dispose();
    if (activeTeardown === teardown) {
      activeTeardown = undefined;
    }
  };

  activeTeardown = teardown;
  ctx.effect(teardown);
}

export function deactivate(): void {
  activeTeardown?.();
}

const plugin: PluginLifecycleHooks<AntiRecallConfig> = {
  activate,
  deactivate,
};

export default plugin;
