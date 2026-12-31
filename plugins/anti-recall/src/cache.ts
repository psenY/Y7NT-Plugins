/**
 * Bounded O(1) Map-order LRU message cache & recall history store.
 *
 * Design guarantees:
 * - Zero `setInterval` polling: TTL pruning runs lazily on writes and reads.
 * - O(1) LRU promotion and eviction via JS `Map` insertion ordering.
 * - Peer exclusion filter applied before caching or recording recalls.
 * - Optional debounced atomic JSON persistence (unref'd `setTimeout`, temp+rename).
 */

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  DEFAULT_CONFIG,
  parseExcludedPeers,
  type CachedMessage,
  type PersistedRecallFile,
  type RecallQuery,
  type RecallRecord,
} from "./types";

export const PERSIST_FILENAME = "recall-history.json";
const DEFAULT_DEBOUNCE_MS = 1200;
const DEFAULT_QUERY_LIMIT = 200;
const MAX_QUERY_LIMIT = 2000;

export interface AntiRecallCacheOptions {
  dataDir?: string;
  maxEntries?: number;
  retentionHours?: number;
  persistLocally?: boolean;
  excludedPeers?: string;
  debounceMs?: number;
  now?: () => number;
}

export interface RecordRecallInput {
  msgId: string;
  peerUid: string;
  peerAliases?: readonly string[];
  chatType: number;
  senderUid: string;
  senderName: string;
  operatorUid: string;
  operatorName: string;
  originalPreview: string;
  msgTimeMs: number;
  recalledAtMs?: number;
  badgeText: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function atomicWriteJsonSync(filePath: string, payload: PersistedRecallFile): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  const serialized = `${JSON.stringify(payload)}\n`;
  try {
    writeFileSync(tmpPath, serialized, "utf8");
    try {
      renameSync(tmpPath, filePath);
    } catch {
      // Windows fallback when destination exists and blocks atomic replace
      try {
        unlinkSync(filePath);
      } catch {
        // Ignore missing destination
      }
      renameSync(tmpPath, filePath);
    }
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

function parseRecallRecord(raw: unknown): RecallRecord | undefined {
  if (!isPlainObject(raw)) return undefined;
  if (typeof raw.msgId !== "string" || raw.msgId.length === 0) return undefined;
  if (typeof raw.peerUid !== "string") return undefined;
  if (typeof raw.originalPreview !== "string") return undefined;
  if (typeof raw.recalledAtMs !== "number" || !Number.isFinite(raw.recalledAtMs)) {
    return undefined;
  }
  return {
    msgId: raw.msgId,
    peerUid: raw.peerUid,
    chatType: typeof raw.chatType === "number" && Number.isFinite(raw.chatType) ? raw.chatType : 0,
    senderUid: typeof raw.senderUid === "string" ? raw.senderUid : "",
    senderName: typeof raw.senderName === "string" ? raw.senderName : "",
    operatorUid: typeof raw.operatorUid === "string" ? raw.operatorUid : "",
    operatorName: typeof raw.operatorName === "string" ? raw.operatorName : "",
    originalPreview: raw.originalPreview,
    msgTimeMs:
      typeof raw.msgTimeMs === "number" && Number.isFinite(raw.msgTimeMs)
        ? raw.msgTimeMs
        : raw.recalledAtMs,
    recalledAtMs: raw.recalledAtMs,
    badgeText:
      typeof raw.badgeText === "string" && raw.badgeText.length > 0
        ? raw.badgeText
        : DEFAULT_CONFIG.badgeText,
  };
}

export class AntiRecallCache {
  private readonly messages = new Map<string, CachedMessage>();
  private readonly recalls = new Map<string, RecallRecord>();
  private readonly now: () => number;
  private readonly persistPath: string | undefined;
  private readonly debounceMs: number;

  private maxEntries: number;
  private ttlMs: number;
  private persistLocally: boolean;
  private excludedPeers: Set<string>;
  private minMsgCachedAtMs = Infinity;
  private minRecalledAtMs = Infinity;

  private persistTimer: ReturnType<typeof setTimeout> | undefined;
  private dirty = false;

  constructor(options: AntiRecallCacheOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxEntries = Math.max(1, Math.trunc(options.maxEntries ?? DEFAULT_CONFIG.maxCachedMessages));
    const hours = Math.max(1, options.retentionHours ?? DEFAULT_CONFIG.retentionHours);
    this.ttlMs = hours * 3600 * 1000;
    this.persistLocally = options.persistLocally ?? DEFAULT_CONFIG.persistLocally;
    this.excludedPeers = parseExcludedPeers(options.excludedPeers ?? DEFAULT_CONFIG.excludedPeers);
    this.debounceMs = Math.max(0, Math.trunc(options.debounceMs ?? DEFAULT_DEBOUNCE_MS));
    this.persistPath = options.dataDir ? join(options.dataDir, PERSIST_FILENAME) : undefined;

    if (this.persistLocally && this.persistPath) {
      this.loadFromDisk();
    }
  }

  getPersistPath(): string | undefined {
    return this.persistPath;
  }

  getCacheSize(): number {
    this.pruneExpired(this.now());
    return this.messages.size;
  }

  getRecallCount(): number {
    this.pruneExpired(this.now());
    return this.recalls.size;
  }

  getExcludedPeerCount(): number {
    return this.excludedPeers.size;
  }

  isExcluded(peerUid: string, aliases?: readonly string[]): boolean {
    if (this.excludedPeers.size === 0) return false;
    if (peerUid && this.excludedPeers.has(peerUid)) return true;
    if (aliases) {
      for (const alias of aliases) {
        if (alias && this.excludedPeers.has(alias)) return true;
      }
    }
    return false;
  }

  updateOptions(options: {
    maxEntries?: number;
    retentionHours?: number;
    persistLocally?: boolean;
    excludedPeers?: string;
  }): void {
    if (options.maxEntries !== undefined) {
      this.maxEntries = Math.max(1, Math.trunc(options.maxEntries));
      this.evictMessagesToCap();
      this.evictRecallsToCap();
    }
    if (options.retentionHours !== undefined) {
      this.ttlMs = Math.max(1, options.retentionHours) * 3600 * 1000;
      this.pruneExpired(this.now());
    }
    if (options.excludedPeers !== undefined) {
      this.excludedPeers = parseExcludedPeers(options.excludedPeers);
    }
    if (options.persistLocally !== undefined) {
      const wasEnabled = this.persistLocally;
      this.persistLocally = options.persistLocally;
      if (!this.persistLocally) {
        this.cancelPersistTimer();
        this.dirty = false;
      } else if (!wasEnabled && this.persistPath) {
        this.loadFromDisk();
      }
    }
  }

  /**
   * Inserts or updates a cached inbound message using O(1) Map-order LRU semantics.
   * Returns `false` if the peer is excluded or the message ID is invalid.
   */
  cacheMessage(msg: CachedMessage): boolean {
    if (!msg.msgId || msg.msgId.length === 0) return false;
    if (this.isExcluded(msg.peerUid, msg.peerAliases)) return false;

    const currentTime = this.now();
    this.pruneExpired(currentTime);

    const cachedAtMs = Number.isFinite(msg.cachedAtMs) ? msg.cachedAtMs : currentTime;
    if (currentTime - cachedAtMs >= this.ttlMs) {
      return false;
    }

    const existing = this.messages.get(msg.msgId);
    const entry: CachedMessage = {
      ...msg,
      peerAliases: [...msg.peerAliases],
      cachedAtMs,
      recalled: existing?.recalled ?? msg.recalled,
      recalledAtMs: existing?.recalledAtMs ?? msg.recalledAtMs,
      operatorUid: existing?.operatorUid ?? msg.operatorUid,
      operatorName: existing?.operatorName ?? msg.operatorName,
      badgeText: existing?.badgeText ?? msg.badgeText,
    };

    // O(1) move-to-MRU via delete + set
    if (existing !== undefined) {
      this.messages.delete(msg.msgId);
    }
    this.messages.set(msg.msgId, entry);
    if (cachedAtMs < this.minMsgCachedAtMs) {
      this.minMsgCachedAtMs = cachedAtMs;
    }

    this.evictMessagesToCap();
    return true;
  }

  /**
   * Looks up a cached message and promotes it to MRU in O(1).
   * Returns `undefined` if missing or expired.
   */
  getMessage(msgId: string): CachedMessage | undefined {
    const entry = this.messages.get(msgId);
    if (!entry) return undefined;

    const currentTime = this.now();
    if (currentTime - entry.cachedAtMs >= this.ttlMs) {
      this.messages.delete(msgId);
      return undefined;
    }

    // O(1) LRU promotion
    this.messages.delete(msgId);
    this.messages.set(msgId, entry);
    return entry;
  }

  /**
   * Records a recalled message and marks any cached copy as recalled.
   * Returns `undefined` if the peer is excluded or the record is already expired.
   */
  recordRecall(input: RecordRecallInput): RecallRecord | undefined {
    if (!input.msgId || input.msgId.length === 0) return undefined;

    const cached = this.getMessage(input.msgId);
    const peerUid = input.peerUid || cached?.peerUid || "";
    const aliases = input.peerAliases ?? cached?.peerAliases;
    if (this.isExcluded(peerUid, aliases)) {
      return undefined;
    }

    const currentTime = this.now();
    this.pruneExpired(currentTime);

    const recalledAtMs =
      input.recalledAtMs !== undefined && Number.isFinite(input.recalledAtMs)
        ? input.recalledAtMs
        : currentTime;
    if (currentTime - recalledAtMs >= this.ttlMs) {
      return undefined;
    }

    const record: RecallRecord = {
      msgId: input.msgId,
      peerUid,
      chatType: input.chatType || cached?.chatType || 0,
      senderUid: input.senderUid || cached?.senderUid || "",
      senderName: input.senderName || cached?.senderName || "",
      operatorUid: input.operatorUid || input.senderUid || cached?.senderUid || "",
      operatorName: input.operatorName || input.senderName || cached?.senderName || "",
      originalPreview: input.originalPreview || cached?.preview || "[消息已撤回，无本地缓存]",
      msgTimeMs: input.msgTimeMs || cached?.msgTimeMs || recalledAtMs,
      recalledAtMs,
      badgeText: input.badgeText || DEFAULT_CONFIG.badgeText,
    };

    if (cached) {
      cached.recalled = true;
      cached.recalledAtMs = record.recalledAtMs;
      cached.operatorUid = record.operatorUid;
      cached.operatorName = record.operatorName;
      cached.badgeText = record.badgeText;
    }

    if (this.recalls.has(record.msgId)) {
      this.recalls.delete(record.msgId);
    }
    this.recalls.set(record.msgId, record);
    if (recalledAtMs < this.minRecalledAtMs) {
      this.minRecalledAtMs = recalledAtMs;
    }

    this.evictRecallsToCap();
    this.markDirty();
    return { ...record };
  }

  /**
   * Searches stored recall records (newest first).
   */
  searchRecalls(query?: RecallQuery): RecallRecord[] {
    this.pruneExpired(this.now());

    const peerFilter = query?.peerUid?.trim() ?? "";
    const term = query?.search?.trim().toLowerCase() ?? "";
    const rawLimit = query?.limit ?? DEFAULT_QUERY_LIMIT;
    const limit = Math.max(1, Math.min(MAX_QUERY_LIMIT, Math.trunc(rawLimit)));

    const matched: RecallRecord[] = [];
    for (const record of this.recalls.values()) {
      if (peerFilter.length > 0 && record.peerUid !== peerFilter) {
        continue;
      }
      if (term.length > 0) {
        const haystack = [
          record.originalPreview,
          record.senderName,
          record.senderUid,
          record.peerUid,
          record.operatorName,
          record.operatorUid,
          record.msgId,
        ]
          .join("\n")
          .toLowerCase();
        if (!haystack.includes(term)) {
          continue;
        }
      }
      matched.push({ ...record });
    }

    matched.sort((a, b) => b.recalledAtMs - a.recalledAtMs);
    return matched.length > limit ? matched.slice(0, limit) : matched;
  }

  /**
   * Clears all cached messages and recall records in memory and removes the persisted file if present.
   */
  clearHistory(): number {
    const cleared = this.recalls.size;
    this.messages.clear();
    this.recalls.clear();
    this.minMsgCachedAtMs = Infinity;
    this.minRecalledAtMs = Infinity;
    this.cancelPersistTimer();
    this.dirty = false;

    if (this.persistPath && existsSync(this.persistPath)) {
      try {
        unlinkSync(this.persistPath);
      } catch {
        // Best-effort removal
      }
    }
    return cleared;
  }

  /**
   * Flushes any pending debounced recall records atomically to disk.
   */
  flush(): void {
    this.cancelPersistTimer();
    if (!this.dirty || !this.persistLocally || !this.persistPath) {
      return;
    }

    this.pruneExpired(this.now());
    const payload: PersistedRecallFile = {
      schemaVersion: 1,
      savedAtMs: this.now(),
      records: [...this.recalls.values()],
    };
    atomicWriteJsonSync(this.persistPath, payload);
    this.dirty = false;
  }

  /**
   * Clean teardown: cancels debounce timer and flushes pending writes if enabled.
   */
  dispose(): void {
    this.flush();
    this.cancelPersistTimer();
  }

  private evictMessagesToCap(): void {
    while (this.messages.size > this.maxEntries) {
      const oldestKey = this.messages.keys().next().value;
      if (oldestKey === undefined) break;
      this.messages.delete(oldestKey);
    }
  }

  private evictRecallsToCap(): void {
    let evicted = false;
    while (this.recalls.size > this.maxEntries) {
      const oldestKey = this.recalls.keys().next().value;
      if (oldestKey === undefined) break;
      this.recalls.delete(oldestKey);
      evicted = true;
    }
    if (evicted) {
      this.markDirty();
    }
  }

  /**
   * Lazy TTL sweep guarded by O(1) minimum-timestamp checks.
   */
  private pruneExpired(currentTime: number): void {
    const cutoff = currentTime - this.ttlMs;

    if (this.minMsgCachedAtMs <= cutoff) {
      let nextMin = Infinity;
      for (const [key, entry] of this.messages) {
        if (entry.cachedAtMs <= cutoff) {
          this.messages.delete(key);
        } else if (entry.cachedAtMs < nextMin) {
          nextMin = entry.cachedAtMs;
        }
      }
      this.minMsgCachedAtMs = nextMin;
    }

    if (this.minRecalledAtMs <= cutoff) {
      let nextMin = Infinity;
      let removed = false;
      for (const [key, record] of this.recalls) {
        if (record.recalledAtMs <= cutoff) {
          this.recalls.delete(key);
          removed = true;
        } else if (record.recalledAtMs < nextMin) {
          nextMin = record.recalledAtMs;
        }
      }
      this.minRecalledAtMs = nextMin;
      if (removed) {
        this.markDirty();
      }
    }
  }

  private markDirty(): void {
    if (!this.persistLocally || !this.persistPath) return;
    this.dirty = true;
    if (this.debounceMs === 0) {
      this.flush();
      return;
    }
    if (this.persistTimer !== undefined) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      try {
        this.flush();
      } catch {
        // Leave dirty flag intact so next flush retries cleanly
        this.dirty = true;
      }
    }, this.debounceMs);
    if (typeof this.persistTimer.unref === "function") {
      this.persistTimer.unref();
    }
  }

  private cancelPersistTimer(): void {
    if (this.persistTimer !== undefined) {
      clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
    }
  }

  private loadFromDisk(): void {
    if (!this.persistPath || !existsSync(this.persistPath)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.persistPath, "utf8"));
    } catch {
      return;
    }
    if (!isPlainObject(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.records)) {
      return;
    }

    const cutoff = this.now() - this.ttlMs;
    for (const raw of parsed.records) {
      const record = parseRecallRecord(raw);
      if (!record) continue;
      if (record.recalledAtMs <= cutoff) continue;
      if (this.isExcluded(record.peerUid)) continue;
      if (this.recalls.has(record.msgId)) {
        this.recalls.delete(record.msgId);
      }
      this.recalls.set(record.msgId, record);
      if (record.recalledAtMs < this.minRecalledAtMs) {
        this.minRecalledAtMs = record.recalledAtMs;
      }
    }
    this.evictRecallsToCap();
  }
}
