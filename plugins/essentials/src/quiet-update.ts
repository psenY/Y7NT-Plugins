/**
 * Targeted IPC filter suppressing ONLY local update-nag prompt packets.
 *
 * Security invariants:
 * - Zero binary patching.
 * - Zero wildcard `"*"` IPC interception.
 * - Never blocks user-initiated / manual update checks or unrelated channels.
 * - Disabled mode registers 0 IPC transforms.
 */

import type { EffectDisposer, IpcBus, IpcPacket, IpcTransformResult } from "@y7nt/sdk";
import { PLUGIN_ID } from "./config";

/** Explicit allowlist of local update-nag notification channels. */
export const QUIET_UPDATE_CHANNELS: readonly string[] = Object.freeze([
  "nodeIKernelUpdaterService/onUpdateAvailable",
  "nodeIKernelUpdaterService/notifyUpdatePrompt",
  "nodeIKernelUpdaterService/showUpdateDialog",
  "QQ_UPDATE_PROMPT",
  "app:update-available",
]);

const QUIET_UPDATE_CHANNEL_SET = new Set<string>(QUIET_UPDATE_CHANNELS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Returns `true` only for automatic local update-nag prompt packets on exact
 * allowlisted channels. Explicit user-initiated/manual actions pass through.
 */
export function isLocalUpdateNagPacket(packet: Readonly<IpcPacket>): boolean {
  if (!QUIET_UPDATE_CHANNEL_SET.has(packet.channel)) {
    return false;
  }
  const first = packet.args[0];
  if (isRecord(first)) {
    if (first.userInitiated === true || first.manual === true) {
      return false;
    }
  }
  return true;
}

export function filterUpdateNagPacket(packet: IpcPacket): IpcTransformResult {
  if (isLocalUpdateNagPacket(packet)) {
    return { action: "drop", reason: "quiet-update-suppressed" };
  }
  return { action: "pass" };
}

export function setupQuietUpdate(ipc: IpcBus, enabled: boolean): EffectDisposer {
  if (!enabled) {
    return () => {};
  }

  const disposers: EffectDisposer[] = [];
  for (const channel of QUIET_UPDATE_CHANNELS) {
    disposers.push(
      ipc.transform(channel, (packet) => filterUpdateNagPacket(packet), {
        direction: "down",
        pluginId: PLUGIN_ID,
      }),
    );
  }

  return () => {
    for (let i = disposers.length - 1; i >= 0; i--) {
      const dispose = disposers[i];
      if (dispose) {
        void dispose();
      }
    }
    disposers.length = 0;
  };
}
