/**
 * Core types, defaults, and targeted channel constants for `y7nt-anti-recall`.
 * Pure TypeScript with zero runtime dependencies.
 */

export const PLUGIN_ID = "y7nt-anti-recall";
export const SERVICE_ID = "y7nt.anti-recall";

export const IPC_UI_CHANNELS = {
  getState: "y7nt:anti-recall:get-state",
  getHistory: "y7nt:anti-recall:get-history",
  clearHistory: "y7nt:anti-recall:clear-history",
  recalledEvent: "y7nt:anti-recall:recalled",
  stateEvent: "y7nt:anti-recall:state",
} as const;

/**
 * Targeted inbound IPC channels only. Wildcard "*" is strictly forbidden.
 */
export const TARGET_INBOUND_CHANNELS = [
  "IPC_DOWN_2",
  "RM_IPC_TO_RENDERER",
  "RM_IPCFROM_MAIN2",
  "RM_IPCFROM_MAIN1",
  "nodeIKernelMsgListener/onRecvMsg",
  "nodeIKernelMsgListener/onRecvActiveMsg",
  "nodeIKernelMsgListener/onMsgInfoListUpdate",
  "nodeIKernelMsgListener/onRecvRecallMsg",
] as const;

export const CACHE_CMD_NAMES: ReadonlySet<string> = new Set([
  "nodeIKernelMsgListener/onRecvMsg",
  "nodeIKernelMsgListener/onRecvActiveMsg",
]);

export const RECALL_CMD_NAMES: ReadonlySet<string> = new Set([
  "nodeIKernelMsgListener/onMsgInfoListUpdate",
  "nodeIKernelMsgListener/onRecvRecallMsg",
]);

export interface AntiRecallConfig extends Record<string, unknown> {
  enabled: boolean;
  maxCachedMessages: number;
  retentionHours: number;
  persistLocally: boolean;
  excludedPeers: string;
  badgeText: string;
}

export const DEFAULT_CONFIG: AntiRecallConfig = {
  enabled: true,
  maxCachedMessages: 2000,
  retentionHours: 72,
  persistLocally: false,
  excludedPeers: "",
  badgeText: "已撤回",
};

export interface CachedMessage {
  msgId: string;
  msgSeq: string;
  peerUid: string;
  peerAliases: string[];
  chatType: number;
  senderUid: string;
  senderName: string;
  preview: string;
  msgTimeMs: number;
  cachedAtMs: number;
  recalled: boolean;
  recalledAtMs?: number;
  operatorUid?: string;
  operatorName?: string;
  badgeText?: string;
}

export interface RecallRecord {
  msgId: string;
  peerUid: string;
  chatType: number;
  senderUid: string;
  senderName: string;
  operatorUid: string;
  operatorName: string;
  originalPreview: string;
  msgTimeMs: number;
  recalledAtMs: number;
  badgeText: string;
}

export interface RecallQuery {
  search?: string;
  peerUid?: string;
  limit?: number;
}

export interface AntiRecallBadgeMeta {
  recalled: true;
  badgeText: string;
  originalPreview: string;
  recalledAtMs: number;
  operatorUid: string;
  operatorName: string;
}

export interface AntiRecallStateSnapshot {
  enabled: boolean;
  badgeText: string;
  persistLocally: boolean;
  maxCachedMessages: number;
  retentionHours: number;
  cacheSize: number;
  recallCount: number;
  excludedPeerCount: number;
}

export interface AntiRecallServiceApi {
  getState(): AntiRecallStateSnapshot;
  getHistory(query?: RecallQuery): RecallRecord[];
  clearHistory(): number;
  flush(): void;
}

export interface PersistedRecallFile {
  schemaVersion: 1;
  savedAtMs: number;
  records: RecallRecord[];
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.trunc(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

export function normalizeConfig(raw: Record<string, unknown> | undefined): AntiRecallConfig {
  const src = raw ?? {};
  const enabled = typeof src.enabled === "boolean" ? src.enabled : DEFAULT_CONFIG.enabled;
  const maxCachedMessages = clampInt(
    src.maxCachedMessages,
    DEFAULT_CONFIG.maxCachedMessages,
    100,
    20000,
  );
  const retentionHours = clampInt(
    src.retentionHours,
    DEFAULT_CONFIG.retentionHours,
    1,
    720,
  );
  const persistLocally =
    typeof src.persistLocally === "boolean"
      ? src.persistLocally
      : DEFAULT_CONFIG.persistLocally;
  const excludedPeers =
    typeof src.excludedPeers === "string"
      ? src.excludedPeers
      : DEFAULT_CONFIG.excludedPeers;
  const rawBadge = typeof src.badgeText === "string" ? src.badgeText.trim() : "";
  const badgeText =
    rawBadge.length > 0 ? rawBadge.slice(0, 32) : DEFAULT_CONFIG.badgeText;

  return {
    enabled,
    maxCachedMessages,
    retentionHours,
    persistLocally,
    excludedPeers,
    badgeText,
  };
}

/**
 * Parses comma, semicolon, or newline separated peer identifiers into a normalized Set.
 */
export function parseExcludedPeers(raw: string): Set<string> {
  const result = new Set<string>();
  if (!raw) return result;
  const parts = raw.split(/[,;\r\n]+/);
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.length > 0) {
      result.add(trimmed);
    }
  }
  return result;
}
