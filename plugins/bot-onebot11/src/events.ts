/**
 * MIT License — OneBot v11 event pipeline, TTL dedup, and heartbeat scheduler (clean-room).
 *
 * Strictly uses chained unref'd `setTimeout` for periodic heartbeats (never repeating interval timers).
 */

import type { EffectDisposer, PluginContext } from "@y7nt/sdk";
import {
  normalizeMessageId,
  normalizeUnixTime,
  ntMessageToEvent,
  parseSafeUin,
  PeerIdCache,
} from "./mapper.js";
import type {
  NtRawMessage,
  OneBotConfig,
  OneBotEvent,
  OneBotFriendAddNoticeEvent,
  OneBotFriendRecallNoticeEvent,
  OneBotFriendRequestEvent,
  OneBotGroupAdminNoticeEvent,
  OneBotGroupBanNoticeEvent,
  OneBotGroupDecreaseNoticeEvent,
  OneBotGroupIncreaseNoticeEvent,
  OneBotGroupRecallNoticeEvent,
  OneBotGroupRequestEvent,
  OneBotGroupUploadNoticeEvent,
  OneBotHeartbeatMetaEvent,
  OneBotLifecycleMetaEvent,
  OneBotPokeNoticeEvent,
} from "./types.js";
import { isRecord } from "./types.js";

export type OneBotEventListener = (event: OneBotEvent) => void | Promise<void>;

const DEFAULT_DEDUP_TTL_MS = 60_000;
const MAX_DEDUP_ENTRIES = 5_000;

/**
 * Bounded TTL deduplication cache to prevent duplicate event delivery.
 */
export class EventDeduplicator {
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs = DEFAULT_DEDUP_TTL_MS, maxEntries = MAX_DEDUP_ENTRIES) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  /**
   * Returns `true` if `key` is new (and records it), or `false` if seen within TTL.
   */
  checkAndMark(key: string, now = Date.now()): boolean {
    if (!key) return true;
    const existing = this.seen.get(key);
    if (existing !== undefined && now - existing < this.ttlMs) {
      return false;
    }

    if (this.seen.size >= this.maxEntries) {
      this.prune(now);
      if (this.seen.size >= this.maxEntries) {
        const oldest = this.seen.keys().next();
        if (!oldest.done) {
          this.seen.delete(oldest.value);
        }
      }
    }

    this.seen.delete(key);
    this.seen.set(key, now);
    return true;
  }

  prune(now = Date.now()): void {
    for (const [k, ts] of this.seen) {
      if (now - ts >= this.ttlMs) {
        this.seen.delete(k);
      }
    }
  }

  clear(): void {
    this.seen.clear();
  }

  get size(): number {
    return this.seen.size;
  }
}

export interface EventEngineDeps {
  ctx: PluginContext<OneBotConfig>;
  cache: PeerIdCache;
  getConfig: () => OneBotConfig;
  getSelfInfo: () => { userId: number; nickname: string; uid?: string };
  dedupTtlMs?: number;
}

export class EventEngine {
  private readonly deps: EventEngineDeps;
  private readonly dedup: EventDeduplicator;
  private readonly listeners = new Set<OneBotEventListener>();
  private readonly subscriptions: EffectDisposer[] = [];
  private heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(deps: EventEngineDeps) {
    this.deps = deps;
    this.dedup = new EventDeduplicator(deps.dedupTtlMs);
  }

  subscribe(listener: OneBotEventListener): EffectDisposer {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(): void {
    this.disposed = false;
    this.wireNativeSubscriptions();
    this.restartHeartbeat();
  }

  restartHeartbeat(): void {
    this.stopHeartbeat();
    if (this.disposed) return;
    const interval = this.deps.getConfig().heartbeatIntervalMs;
    if (interval <= 0) return;

    const scheduleNext = (): void => {
      if (this.disposed) return;
      const ms = this.deps.getConfig().heartbeatIntervalMs;
      if (ms <= 0) return;
      const timer = setTimeout(() => {
        this.heartbeatTimer = undefined;
        if (this.disposed) return;
        this.emitHeartbeat();
        scheduleNext();
      }, ms);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      this.heartbeatTimer = timer;
    };

    scheduleNext();
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  /**
   * Emits a normalized OneBot event with TTL dedup and per-listener error isolation.
   */
  emit(event: OneBotEvent, dedupKey?: string): boolean {
    if (this.disposed) return false;
    if (dedupKey && !this.dedup.checkAndMark(dedupKey)) {
      return false;
    }
    for (const listener of this.listeners) {
      try {
        const maybePromise = listener(event);
        if (maybePromise && typeof maybePromise.then === "function") {
          void maybePromise.catch((err) => {
            this.deps.ctx.logger.warn("OneBot async event listener error", {
              postType: event.post_type,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
      } catch (err) {
        this.deps.ctx.logger.warn("OneBot event listener error", {
          postType: event.post_type,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return true;
  }

  emitLifecycle(subType: OneBotLifecycleMetaEvent["sub_type"]): void {
    const ev: OneBotLifecycleMetaEvent = {
      time: Math.floor(Date.now() / 1000),
      self_id: this.deps.getSelfInfo().userId,
      post_type: "meta_event",
      meta_event_type: "lifecycle",
      sub_type: subType,
    };
    this.emit(ev);
  }

  emitHeartbeat(): void {
    const online = this.deps.ctx.native.isLoggedIn();
    const ev: OneBotHeartbeatMetaEvent = {
      time: Math.floor(Date.now() / 1000),
      self_id: this.deps.getSelfInfo().userId,
      post_type: "meta_event",
      meta_event_type: "heartbeat",
      status: {
        online,
        good: online,
      },
      interval: this.deps.getConfig().heartbeatIntervalMs,
    };
    this.emit(ev);
  }

  /**
   * Normalizes and emits a batch of raw NTQQ messages.
   */
  handleRawMessages(rawMessages: readonly unknown[]): number {
    let emitted = 0;
    const selfId = this.deps.getSelfInfo().userId;
    const format = this.deps.getConfig().messageFormat;
    for (const raw of rawMessages) {
      if (!isRecord(raw)) continue;
      const recallPayload = extractRecallNoticePayload(raw);
      if (recallPayload) {
        const noticeType = recallPayload.chatType === 2 ? "group_recall" : "friend_recall";
        if (this.handleNoticePayload(noticeType, recallPayload.payload)) {
          emitted++;
        }
        continue;
      }
      const ev = ntMessageToEvent(raw as unknown as NtRawMessage, selfId, this.deps.cache, format);
      if (!ev) continue;
      const key = `msg:${ev.message_type}:${String(ev.message_id)}`;
      if (this.emit(ev, key)) {
        emitted++;
      }
    }
    return emitted;
  }

  /**
   * Normalizes and emits a typed OneBot notice event from raw kernel payloads.
   */
  handleNoticePayload(eventName: string, raw: Record<string, unknown>): boolean {
    const selfId = this.deps.getSelfInfo().userId;
    const notice = buildNoticeEvent(eventName, raw, selfId, this.deps.cache);
    if (!notice) return false;
    const key = buildNoticeDedupKey(notice);
    return this.emit(notice, key);
  }

  /**
   * Normalizes and emits a typed OneBot request event from raw kernel payloads.
   */
  handleRequestPayload(eventName: string, raw: Record<string, unknown>): boolean {
    const selfId = this.deps.getSelfInfo().userId;
    const request = buildRequestEvent(eventName, raw, selfId, this.deps.cache);
    if (!request) return false;
    const key = `req:${request.request_type}:${request.flag}`;
    return this.emit(request, key);
  }

  dispose(): void {
    this.disposed = true;
    this.stopHeartbeat();
    while (this.subscriptions.length > 0) {
      const dispose = this.subscriptions.pop();
      if (!dispose) continue;
      try {
        void dispose();
      } catch {
        // Ignore teardown errors from host subscriptions.
      }
    }
    this.listeners.clear();
    this.dedup.clear();
  }

  private wireNativeSubscriptions(): void {
    const { hub } = this.deps.ctx.native;
    const opts = {
      ignoreOrigins: ["bot"],
      pluginId: this.deps.ctx.manifest.id,
    };

    // Subscribe only to canonical kernel service names to avoid duplicate triggers across aliases
    for (const serviceName of ["NodeIKernelMsgService"]) {
      this.subscriptions.push(
        hub.subscribe(
          serviceName,
          "onRecvMsg",
          (args) => {
            const first = args[0];
            if (Array.isArray(first)) {
              this.handleRawMessages(first);
            } else if (isRecord(first)) {
              this.handleRawMessages([first]);
            }
          },
          opts,
        ),
      );
      this.subscriptions.push(
        hub.subscribe(
          serviceName,
          "onMsgInfoListUpdate",
          (args) => {
            const first = args[0];
            const items = Array.isArray(first) ? first : isRecord(first) ? [first] : [];
            for (const item of items) {
              if (!isRecord(item)) continue;
              const recallPayload = extractRecallNoticePayload(item);
              if (recallPayload) {
                this.handleNoticePayload(
                  recallPayload.chatType === 2 ? "group_recall" : "friend_recall",
                  recallPayload.payload,
                );
              }
            }
          },
          opts,
        ),
      );
      this.subscriptions.push(
        hub.subscribe(
          serviceName,
          "onNotice",
          (args) => {
            const first = args[0];
            if (isRecord(first) && typeof first.notice_type === "string") {
              this.handleNoticePayload(first.notice_type, first);
            }
          },
          opts,
        ),
      );
    }

    for (const serviceName of ["NodeIKernelGroupService"]) {
      this.subscriptions.push(
        hub.subscribe(
          serviceName,
          "onGroupNotifiesUpdated",
          (args) => {
            const list = Array.isArray(args[1]) ? args[1] : Array.isArray(args[0]) ? args[0] : [];
            for (const item of list) {
              if (!isRecord(item)) continue;
              this.handleRequestPayload("group", item);
            }
          },
          opts,
        ),
      );
      this.subscriptions.push(
        hub.subscribe(
          serviceName,
          "onGroupEvent",
          (args) => {
            const first = args[0];
            if (isRecord(first) && typeof first.type === "string") {
              this.handleNoticePayload(first.type, first);
            }
          },
          opts,
        ),
      );
    }

    for (const serviceName of ["NodeIKernelBuddyService"]) {
      this.subscriptions.push(
        hub.subscribe(
          serviceName,
          "onBuddyReqChange",
          (args) => {
            const payload = args[0];
            const list =
              isRecord(payload) && Array.isArray(payload.buddyReqs)
                ? payload.buddyReqs
                : Array.isArray(payload)
                  ? payload
                  : isRecord(payload)
                    ? [payload]
                    : [];
            for (const item of list) {
              if (!isRecord(item)) continue;
              this.handleRequestPayload("friend", item);
            }
          },
          opts,
        ),
      );
      this.subscriptions.push(
        hub.subscribe(
          serviceName,
          "onBuddyAdd",
          (args) => {
            const first = args[0];
            if (isRecord(first)) {
              this.handleNoticePayload("friend_add", first);
            }
          },
          opts,
        ),
      );
    }

    this.subscriptions.push(
      this.deps.ctx.native.onLifecycle("onLogin", () => {
        this.emitLifecycle("connect");
      }),
    );
    this.subscriptions.push(
      this.deps.ctx.native.onLifecycle("onLogout", () => {
        this.emitLifecycle("disable");
        this.deps.cache.clear();
        this.dedup.clear();
      }),
    );
  }
}

export function buildNoticeEvent(
  noticeType: string,
  raw: Record<string, unknown>,
  selfId: number,
  cache: PeerIdCache,
):
  | OneBotGroupRecallNoticeEvent
  | OneBotFriendRecallNoticeEvent
  | OneBotGroupBanNoticeEvent
  | OneBotGroupAdminNoticeEvent
  | OneBotGroupIncreaseNoticeEvent
  | OneBotGroupDecreaseNoticeEvent
  | OneBotPokeNoticeEvent
  | OneBotGroupUploadNoticeEvent
  | OneBotFriendAddNoticeEvent
  | undefined {
  const time = normalizeUnixTime(readNumOrStr(raw.time ?? raw.msgTime ?? raw.recallTime));
  const groupId = parseSafeUin(readNumOrStr(raw.group_id ?? raw.groupCode ?? raw.peerUin));
  const userId = resolveUin(raw.user_id ?? raw.senderUin ?? raw.userUid ?? raw.senderUid, cache);
  const operatorId = resolveUin(
    raw.operator_id ?? raw.operatorUin ?? raw.operatorUid ?? raw.senderUin,
    cache,
  );

  switch (noticeType) {
    case "group_recall":
      return {
        time,
        self_id: selfId,
        post_type: "notice",
        notice_type: "group_recall",
        group_id: groupId,
        user_id: userId,
        operator_id: operatorId || userId,
        message_id: normalizeMessageId(readNumOrStr(raw.message_id ?? raw.msgId)),
      };
    case "friend_recall":
      return {
        time,
        self_id: selfId,
        post_type: "notice",
        notice_type: "friend_recall",
        user_id: userId,
        message_id: normalizeMessageId(readNumOrStr(raw.message_id ?? raw.msgId)),
      };
    case "group_ban": {
      const duration = Math.max(0, Number(raw.duration ?? 0) || 0);
      const subType =
        raw.sub_type === "lift_ban" || duration === 0 ? "lift_ban" : "ban";
      return {
        time,
        self_id: selfId,
        post_type: "notice",
        notice_type: "group_ban",
        sub_type: subType,
        group_id: groupId,
        operator_id: operatorId,
        user_id: userId,
        duration,
      };
    }
    case "group_admin": {
      const subType = raw.sub_type === "unset" || raw.enable === false ? "unset" : "set";
      return {
        time,
        self_id: selfId,
        post_type: "notice",
        notice_type: "group_admin",
        sub_type: subType,
        group_id: groupId,
        user_id: userId,
      };
    }
    case "group_increase": {
      const subType = raw.sub_type === "invite" ? "invite" : "approve";
      return {
        time,
        self_id: selfId,
        post_type: "notice",
        notice_type: "group_increase",
        sub_type: subType,
        group_id: groupId,
        operator_id: operatorId,
        user_id: userId,
      };
    }
    case "group_decrease": {
      const subType =
        raw.sub_type === "kick_me"
          ? "kick_me"
          : raw.sub_type === "kick"
            ? "kick"
            : "leave";
      return {
        time,
        self_id: selfId,
        post_type: "notice",
        notice_type: "group_decrease",
        sub_type: subType,
        group_id: groupId,
        operator_id: operatorId || userId,
        user_id: userId,
      };
    }
    case "poke":
    case "notify/poke": {
      const targetId = resolveUin(raw.target_id ?? raw.targetUin ?? raw.targetUid, cache);
      const ev: OneBotPokeNoticeEvent = {
        time,
        self_id: selfId,
        post_type: "notice",
        notice_type: "notify",
        sub_type: "poke",
        user_id: userId,
        target_id: targetId,
      };
      if (groupId > 0) {
        ev.group_id = groupId;
      }
      return ev;
    }
    case "group_upload": {
      const fileObj = isRecord(raw.file) ? raw.file : {};
      return {
        time,
        self_id: selfId,
        post_type: "notice",
        notice_type: "group_upload",
        group_id: groupId,
        user_id: userId,
        file: {
          id: String(fileObj.id ?? raw.fileId ?? ""),
          name: String(fileObj.name ?? raw.fileName ?? ""),
          size: Number(fileObj.size ?? raw.fileSize ?? 0) || 0,
          busid: Number(fileObj.busid ?? raw.busid ?? 0) || 0,
        },
      };
    }
    case "friend_add":
      return {
        time,
        self_id: selfId,
        post_type: "notice",
        notice_type: "friend_add",
        user_id: userId,
      };
    default:
      return undefined;
  }
}

export function buildRequestEvent(
  requestType: string,
  raw: Record<string, unknown>,
  selfId: number,
  cache: PeerIdCache,
): OneBotFriendRequestEvent | OneBotGroupRequestEvent | undefined {
  const time = normalizeUnixTime(readNumOrStr(raw.time ?? raw.reqTime));
  const user1Uin = isRecord(raw.user1) ? raw.user1.uin : undefined;
  const userId = resolveUin(
    raw.user_id ?? raw.friendUin ?? user1Uin ?? raw.friendUid ?? raw.userUid,
    cache,
  );
  const comment = String(raw.comment ?? raw.extWords ?? raw.postscript ?? "");
  const flag = String(raw.flag ?? raw.seq ?? raw.friendUid ?? `${time}:${userId}`);

  if (requestType === "friend") {
    return {
      time,
      self_id: selfId,
      post_type: "request",
      request_type: "friend",
      user_id: userId,
      comment,
      flag,
    };
  }
  if (requestType === "group") {
    const groupId = parseSafeUin(
      readNumOrStr(raw.group_id ?? raw.groupCode ?? (isRecord(raw.group) ? raw.group.groupCode : undefined)),
    );
    const subType =
      raw.sub_type === "invite" || raw.type === 2 ? "invite" : "add";
    return {
      time,
      self_id: selfId,
      post_type: "request",
      request_type: "group",
      sub_type: subType,
      group_id: groupId,
      user_id: userId,
      comment,
      flag,
    };
  }
  return undefined;
}

function buildNoticeDedupKey(notice: ReturnType<typeof buildNoticeEvent>): string | undefined {
  if (!notice) return undefined;
  switch (notice.notice_type) {
    case "group_recall":
      return `notice:group_recall:${notice.group_id}:${String(notice.message_id)}`;
    case "friend_recall":
      return `notice:friend_recall:${notice.user_id}:${String(notice.message_id)}`;
    case "group_ban":
      return `notice:group_ban:${notice.group_id}:${notice.user_id}:${notice.duration}:${notice.time}`;
    case "group_admin":
      return `notice:group_admin:${notice.group_id}:${notice.user_id}:${notice.sub_type}:${notice.time}`;
    case "group_increase":
      return `notice:group_increase:${notice.group_id}:${notice.user_id}:${notice.time}`;
    case "group_decrease":
      return `notice:group_decrease:${notice.group_id}:${notice.user_id}:${notice.time}`;
    case "notify":
      return `notice:poke:${notice.group_id ?? 0}:${notice.user_id}:${notice.target_id}:${notice.time}`;
    case "group_upload":
      return `notice:group_upload:${notice.group_id}:${notice.file.id}:${notice.time}`;
    case "friend_add":
      return `notice:friend_add:${notice.user_id}:${notice.time}`;
  }
}

function readNumOrStr(value: unknown): string | number | undefined {
  if (typeof value === "string" || typeof value === "number") return value;
  return undefined;
}

function extractRecallNoticePayload(
  item: Record<string, unknown>,
): { chatType: number; payload: Record<string, unknown> } | undefined {
  let recalled = Boolean(item.recallTime && String(item.recallTime) !== "0");
  let origMsgId: string | undefined;
  let operatorUid: string | undefined;
  let origMsgSenderUid: string | undefined;

  if (Number(item.msgType ?? 0) === 5 && Number(item.subMsgType ?? 0) === 12) {
    recalled = true;
  }

  if (Array.isArray(item.elements)) {
    for (const el of item.elements) {
      if (!isRecord(el)) continue;
      const grayTip = el.grayTipElement;
      if (!isRecord(grayTip)) continue;
      const revokeEl = grayTip.revokeElement;
      if (!isRecord(revokeEl)) continue;
      recalled = true;
      if (typeof revokeEl.origMsgId === "string" || typeof revokeEl.origMsgId === "number") {
        origMsgId = String(revokeEl.origMsgId);
      } else if (typeof revokeEl.msgId === "string" || typeof revokeEl.msgId === "number") {
        origMsgId = String(revokeEl.msgId);
      } else if (typeof revokeEl.origMsgSeq === "string" || typeof revokeEl.origMsgSeq === "number") {
        origMsgId = String(revokeEl.origMsgSeq);
      }
      if (typeof revokeEl.operatorUid === "string" && revokeEl.operatorUid.trim().length > 0) {
        operatorUid = revokeEl.operatorUid.trim();
      }
      if (
        typeof revokeEl.origMsgSenderUid === "string" &&
        revokeEl.origMsgSenderUid.trim().length > 0
      ) {
        origMsgSenderUid = revokeEl.origMsgSenderUid.trim();
      }
    }
  }

  if (!recalled) return undefined;

  const chatType = Number(item.chatType ?? 1);
  const payload: Record<string, unknown> = { ...item };
  if (origMsgId !== undefined) {
    payload.msgId = origMsgId;
    payload.message_id = origMsgId;
  }
  if (operatorUid !== undefined) {
    payload.operatorUid = operatorUid;
  }
  if (origMsgSenderUid !== undefined) {
    payload.senderUid = origMsgSenderUid;
  }
  return { chatType, payload };
}

function resolveUin(value: unknown, cache: PeerIdCache): number {
  const raw = readNumOrStr(value);
  if (raw === undefined) return 0;
  return cache.resolveUinNumber(raw);
}
