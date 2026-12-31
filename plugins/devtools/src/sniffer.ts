import type { EffectDisposer, IpcBus, IpcDirection, IpcPacket } from "@y7nt/sdk";
import { redactString, redactValue, sanitizePreviewOnly } from "./redact";
import {
  clampInteger,
  DEFAULT_MAX_ENTRIES,
  isPlainRecord,
  MAX_ENTRIES,
  MIN_ENTRIES,
  type CapturedIpcEntry,
  type NormalizedSnifferFilter,
  type SnifferDirectionFilter,
  type SnifferFilterInput,
  type SnifferStatus,
} from "./types";

export class SnifferScopeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SnifferScopeError";
    this.code = code;
  }
}

/**
 * Fixed-capacity O(1) circular ring buffer.
 * Overwrites the oldest slot in place when full.
 */
export class RingBuffer<T> {
  private buffer: Array<T | undefined>;
  private head = 0;
  private count = 0;
  private dropped = 0;
  private cap: number;

  constructor(capacity: number) {
    this.cap = clampInteger(capacity, 1, MAX_ENTRIES, DEFAULT_MAX_ENTRIES);
    this.buffer = new Array<T | undefined>(this.cap);
  }

  get capacity(): number {
    return this.cap;
  }

  get size(): number {
    return this.count;
  }

  get droppedCount(): number {
    return this.dropped;
  }

  push(item: T): void {
    const writeIndex = (this.head + this.count) % this.cap;
    this.buffer[writeIndex] = item;
    if (this.count < this.cap) {
      this.count++;
    } else {
      this.head = (this.head + 1) % this.cap;
      this.dropped++;
    }
  }

  toArray(limit?: number): T[] {
    const take =
      limit === undefined ? this.count : Math.max(0, Math.min(this.count, Math.floor(limit)));
    if (take === 0) return [];
    const startOffset = this.count - take;
    const out: T[] = new Array<T>(take);
    for (let i = 0; i < take; i++) {
      const idx = (this.head + startOffset + i) % this.cap;
      out[i] = this.buffer[idx] as T;
    }
    return out;
  }

  clear(): void {
    this.buffer = new Array<T | undefined>(this.cap);
    this.head = 0;
    this.count = 0;
    this.dropped = 0;
  }

  resize(nextCapacity: number): void {
    const clamped = clampInteger(nextCapacity, 1, MAX_ENTRIES, this.cap);
    if (clamped === this.cap) return;
    const existing = this.toArray();
    const kept = existing.length > clamped ? existing.slice(existing.length - clamped) : existing;
    const evicted = existing.length - kept.length;
    this.cap = clamped;
    this.buffer = new Array<T | undefined>(this.cap);
    this.head = 0;
    this.count = 0;
    this.dropped += evicted;
    for (const item of kept) {
      this.buffer[this.count] = item;
      this.count++;
    }
  }
}

function cleanStringList(raw: readonly string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function normalizeSnifferFilter(input: SnifferFilterInput | undefined): NormalizedSnifferFilter {
  const safeInput = input ?? {};
  const allowAll = safeInput.allowAll === true;
  const channels = cleanStringList(safeInput.channels);
  const channelPrefixes = cleanStringList(safeInput.channelPrefixes);
  const cmdNames = cleanStringList(safeInput.cmdNames);
  const direction: SnifferDirectionFilter =
    safeInput.direction === "up" || safeInput.direction === "down" ? safeInput.direction : "both";

  const hasWildcard =
    channels.some((c) => c === "*" || c.includes("*")) ||
    channelPrefixes.some((p) => p === "*" || p.includes("*"));

  if (hasWildcard && !allowAll) {
    throw new SnifferScopeError(
      "WILDCARD_DISALLOWED",
      "Wildcard IPC capture ('*') is rejected by default. Provide an explicit channel, prefix, or cmdName (or set allowAll: true explicitly).",
    );
  }

  const hasScope = channels.length > 0 || channelPrefixes.length > 0 || cmdNames.length > 0;
  if (!hasScope && !allowAll) {
    throw new SnifferScopeError(
      "EMPTY_SCOPE",
      "Scoped IPC filter required. Specify at least one exact channel, channel prefix, or cmdName before starting capture.",
    );
  }

  if (allowAll && !hasScope) {
    return {
      channels: [],
      channelPrefixes: [],
      cmdNames: [],
      direction,
      allowAll: true,
      mode: "all",
    };
  }

  const mode = channels.length > 0 && channelPrefixes.length === 0 ? "exact" : "prefix-or-cmd";
  return {
    channels,
    channelPrefixes,
    cmdNames,
    direction,
    allowAll,
    mode,
  };
}

export function extractCmdName(args: readonly unknown[]): string | undefined {
  const maxInspect = Math.min(args.length, 2);
  for (let i = 0; i < maxInspect; i++) {
    const item = args[i];
    if (!isPlainRecord(item)) continue;
    const direct = item["cmdName"];
    if (typeof direct === "string" && direct.trim().length > 0) {
      return direct.trim();
    }
    const eventName = item["eventName"];
    if (typeof eventName === "string" && eventName.trim().length > 0) {
      return eventName.trim();
    }
    const nested = item["data"];
    if (isPlainRecord(nested)) {
      const nestedCmd = nested["cmdName"];
      if (typeof nestedCmd === "string" && nestedCmd.trim().length > 0) {
        return nestedCmd.trim();
      }
      const nestedEvent = nested["eventName"];
      if (typeof nestedEvent === "string" && nestedEvent.trim().length > 0) {
        return nestedEvent.trim();
      }
    }
    const payload = item["payload"];
    if (isPlainRecord(payload)) {
      const payloadCmd = payload["cmdName"];
      if (typeof payloadCmd === "string" && payloadCmd.trim().length > 0) {
        return payloadCmd.trim();
      }
    }
  }
  return undefined;
}

export function estimatePacketBytes(value: unknown): number {
  const seen = new WeakSet<object>();
  try {
    const json = JSON.stringify(value, (_key, v: unknown) => {
      if (typeof v === "bigint") return v.toString();
      if (v && typeof v === "object") {
        if (seen.has(v)) return "[Circular]";
        seen.add(v);
      }
      return v;
    });
    return typeof json === "string" ? Buffer.byteLength(json, "utf8") : 0;
  } catch {
    return 0;
  }
}

export function matchesSnifferFilter(
  filter: NormalizedSnifferFilter,
  packet: Readonly<IpcPacket>,
  cmdName: string | undefined,
): boolean {
  if (filter.direction !== "both" && packet.direction !== filter.direction) {
    return false;
  }
  if (filter.mode === "all") {
    return true;
  }

  let channelMatched = false;
  if (filter.channels.length > 0 && filter.channels.includes(packet.channel)) {
    channelMatched = true;
  }
  if (!channelMatched && filter.channelPrefixes.length > 0) {
    channelMatched = filter.channelPrefixes.some((prefix) => packet.channel.startsWith(prefix));
  }

  const hasChannelConstraints = filter.channels.length > 0 || filter.channelPrefixes.length > 0;
  if (hasChannelConstraints && !channelMatched) {
    return false;
  }

  if (filter.cmdNames.length > 0) {
    if (!cmdName) return false;
    return filter.cmdNames.some((target) => cmdName === target || cmdName.startsWith(target));
  }

  return channelMatched;
}

export interface ScopedIpcSnifferOptions {
  ipc: IpcBus;
  pluginId: string;
  maxEntries?: number;
  redactSecrets?: boolean;
}

/**
 * On-demand scoped IPC sniffer.
 *
 * Guarantees:
 * - Zero IPC listeners attached upon construction.
 * - Attaches `ipc.observe` ONLY inside `start(filter)`.
 * - Immediately detaches ALL listeners on `stop()` or `dispose()`.
 * - Rejects empty or wildcard capture unless `allowAll: true` is explicitly supplied.
 */
export class ScopedIpcSniffer {
  private readonly ipc: IpcBus;
  private readonly pluginId: string;
  private readonly ring: RingBuffer<CapturedIpcEntry>;
  private readonly disposers: EffectDisposer[] = [];
  private activeFilter: NormalizedSnifferFilter | null = null;
  private redactSecrets: boolean;
  private nextId = 1;
  private disposed = false;

  constructor(options: ScopedIpcSnifferOptions) {
    this.ipc = options.ipc;
    this.pluginId = options.pluginId;
    const cap = clampInteger(options.maxEntries, MIN_ENTRIES, MAX_ENTRIES, DEFAULT_MAX_ENTRIES);
    this.ring = new RingBuffer<CapturedIpcEntry>(cap);
    this.redactSecrets = options.redactSecrets ?? true;
  }

  get active(): boolean {
    return this.disposers.length > 0;
  }

  get listenerCount(): number {
    return this.disposers.length;
  }

  setMaxEntries(maxEntries: number): void {
    this.ring.resize(clampInteger(maxEntries, MIN_ENTRIES, MAX_ENTRIES, DEFAULT_MAX_ENTRIES));
  }

  setRedactSecrets(enabled: boolean): void {
    this.redactSecrets = Boolean(enabled);
  }

  getStatus(): SnifferStatus {
    return {
      active: this.active,
      listenerCount: this.listenerCount,
      filter: this.activeFilter
        ? {
            channels: [...this.activeFilter.channels],
            channelPrefixes: [...this.activeFilter.channelPrefixes],
            cmdNames: [...this.activeFilter.cmdNames],
            direction: this.activeFilter.direction,
            allowAll: this.activeFilter.allowAll,
            mode: this.activeFilter.mode,
          }
        : null,
      entryCount: this.ring.size,
      droppedCount: this.ring.droppedCount,
      capacity: this.ring.capacity,
    };
  }

  start(filterInput: SnifferFilterInput): SnifferStatus {
    if (this.disposed) {
      throw new SnifferScopeError("DISPOSED", "Cannot start IPC sniffer after disposal.");
    }
    const filter = normalizeSnifferFilter(filterInput);

    // Always detach any previous listeners before attaching new ones.
    this.stop();
    this.activeFilter = filter;

    const observeOptions: { direction?: IpcDirection; pluginId: string } = {
      pluginId: this.pluginId,
    };
    if (filter.direction !== "both") {
      observeOptions.direction = filter.direction;
    }

    const handlePacket = (packet: Readonly<IpcPacket>): void => {
      if (this.disposed || !this.activeFilter) return;
      const cmdName = extractCmdName(packet.args);
      if (!matchesSnifferFilter(this.activeFilter, packet, cmdName)) {
        return;
      }

      const argsPreview = this.redactSecrets
        ? (redactValue(packet.args) as unknown[])
        : (sanitizePreviewOnly(packet.args) as unknown[]);
      const safeChannel = this.redactSecrets ? redactString(packet.channel, 256) : packet.channel;
      const safeCmdName =
        cmdName !== undefined
          ? this.redactSecrets
            ? redactString(cmdName, 256)
            : cmdName
          : undefined;
      const safeOrigin =
        packet.origin !== undefined
          ? this.redactSecrets
            ? redactString(packet.origin, 128)
            : packet.origin
          : undefined;

      const entry: CapturedIpcEntry = {
        id: this.nextId++,
        timestamp: typeof packet.timestamp === "number" ? packet.timestamp : Date.now(),
        channel: safeChannel,
        direction: packet.direction,
        argsPreview: Array.isArray(argsPreview) ? argsPreview : [argsPreview],
        byteEstimate: estimatePacketBytes(argsPreview),
        redacted: this.redactSecrets,
      };
      if (safeCmdName !== undefined) entry.cmdName = safeCmdName;
      if (typeof packet.webContentsId === "number") entry.webContentsId = packet.webContentsId;
      if (safeOrigin !== undefined) entry.origin = safeOrigin;

      this.ring.push(entry);
    };

    if (filter.channels.length > 0 && filter.channelPrefixes.length === 0) {
      for (const channel of filter.channels) {
        const dispose = this.ipc.observe(channel, handlePacket, observeOptions);
        this.disposers.push(dispose);
      }
    } else {
      const dispose = this.ipc.observe("*", handlePacket, observeOptions);
      this.disposers.push(dispose);
    }

    return this.getStatus();
  }

  stop(): SnifferStatus {
    this.activeFilter = null;
    while (this.disposers.length > 0) {
      const dispose = this.disposers.pop();
      if (!dispose) continue;
      try {
        void dispose();
      } catch {
        // Ensure remaining disposers still run cleanly.
      }
    }
    return this.getStatus();
  }

  clear(): SnifferStatus {
    this.ring.clear();
    return this.getStatus();
  }

  getEntries(limit?: number, query?: string): CapturedIpcEntry[] {
    const items = this.ring.toArray();
    const trimmedQuery = typeof query === "string" ? query.trim().toLowerCase() : "";
    const filtered =
      trimmedQuery.length === 0
        ? items
        : items.filter((entry) => {
            if (entry.channel.toLowerCase().includes(trimmedQuery)) return true;
            if (entry.cmdName && entry.cmdName.toLowerCase().includes(trimmedQuery)) return true;
            if (entry.origin && entry.origin.toLowerCase().includes(trimmedQuery)) return true;
            return false;
          });

    if (limit === undefined) {
      return filtered;
    }
    const take = Math.max(0, Math.floor(limit));
    if (take === 0) return [];
    return filtered.length > take ? filtered.slice(filtered.length - take) : filtered;
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }
}
