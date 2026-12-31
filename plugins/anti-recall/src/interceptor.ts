/**
 * Targeted inbound IPC interceptor for `y7nt-anti-recall`.
 *
 * Security invariants:
 * - Zero `"*"` wildcard observers or transforms.
 * - Zero outbound (`direction: "up"`) packet inspection or mutation.
 * - Strict `cmdName` allowlist (`onRecvMsg`, `onRecvActiveMsg`,
 *   `onMsgInfoListUpdate`, `onRecvRecallMsg`).
 * - Pure non-mutating copy-on-write transform when injecting recall metadata.
 */

import type { IpcPacket, IpcTransformResult } from "@y7nt/sdk";
import { AntiRecallCache } from "./cache";
import {
  CACHE_CMD_NAMES,
  RECALL_CMD_NAMES,
  type AntiRecallBadgeMeta,
  type AntiRecallConfig,
  type CachedMessage,
  type RecallRecord,
} from "./types";

const MAX_PREVIEW_LENGTH = 500;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

interface EnvelopeLocation {
  argIndex: number;
  cmdName: string;
  envelope: Record<string, unknown>;
  payload: Record<string, unknown>;
  /** True when `payload` is the envelope itself (direct cmdName channel). */
  isDirectPayload: boolean;
}

interface RecallDetection {
  recalled: boolean;
  recalledAtMs: number;
  isGrayTipRecall: boolean;
  targetMsgId?: string;
  targetMsgSeq?: string;
  operatorUid: string;
  operatorName: string;
  senderUid: string;
  senderName: string;
  fallbackPreview: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "bigint") return value.toString();
  return "";
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function normalizeTimestampMs(raw: unknown, fallbackMs: number): number {
  const num = asNumber(raw, 0);
  if (num <= 0) return fallbackMs;
  // QQNT msgTime / recallTime are often Unix seconds (10 digits)
  return num < 10_000_000_000 ? num * 1000 : num;
}

function sanitizePreviewText(raw: string): string {
  const cleaned = raw.replace(CONTROL_CHARS_RE, "").trim();
  if (cleaned.length <= MAX_PREVIEW_LENGTH) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_PREVIEW_LENGTH)}…`;
}

/**
 * Extracts a safe plain-text summary preview from a QQNT message object.
 */
export function extractMessagePreview(msg: Record<string, unknown>): string {
  const parts: string[] = [];
  const elements = msg.elements;

  if (Array.isArray(elements)) {
    for (const el of elements) {
      if (!isRecord(el)) continue;

      const textEl = el.textElement;
      if (isRecord(textEl) && typeof textEl.content === "string") {
        const text = textEl.content;
        if (text.length > 0) parts.push(text);
        continue;
      }

      const picEl = el.picElement;
      if (isRecord(picEl)) {
        const summary = asString(picEl.summary).trim();
        parts.push(summary ? `[图片: ${summary}]` : "[图片]");
        continue;
      }

      if (isRecord(el.pttElement)) {
        parts.push("[语音]");
        continue;
      }

      if (isRecord(el.videoElement)) {
        parts.push("[视频]");
        continue;
      }

      const fileEl = el.fileElement;
      if (isRecord(fileEl)) {
        const fileName = asString(fileEl.fileName).trim();
        parts.push(fileName ? `[文件: ${fileName}]` : "[文件]");
        continue;
      }

      if (isRecord(el.faceElement)) {
        const faceText = asString(el.faceElement.faceText).trim();
        parts.push(faceText ? `[表情: ${faceText}]` : "[表情]");
        continue;
      }

      const marketFaceEl = el.marketFaceElement;
      if (isRecord(marketFaceEl)) {
        const faceName = asString(marketFaceEl.faceName).trim();
        parts.push(faceName ? `[动画表情: ${faceName}]` : "[动画表情]");
        continue;
      }

      if (isRecord(el.replyElement)) {
        parts.push("[回复]");
        continue;
      }

      if (isRecord(el.arkElement)) {
        parts.push("[卡片消息]");
        continue;
      }

      if (isRecord(el.multiForwardMsgElement)) {
        parts.push("[聊天记录]");
        continue;
      }
    }
  }

  if (parts.length > 0) {
    return sanitizePreviewText(parts.join(" "));
  }

  // Direct text/preview fallback for simplified message records
  const directContent = asString(msg.content) || asString(msg.preview);
  if (directContent.length > 0) {
    return sanitizePreviewText(directContent);
  }

  return "";
}

function collectPeerAliases(msg: Record<string, unknown>): string[] {
  const aliases = new Set<string>();
  const peerUin = asString(msg.peerUin);
  const groupCode = asString(msg.groupCode);
  const senderUin = asString(msg.senderUin);
  if (peerUin) aliases.add(peerUin);
  if (groupCode) aliases.add(groupCode);
  if (senderUin) aliases.add(senderUin);
  return [...aliases];
}

function extractSenderName(msg: Record<string, unknown>): string {
  return (
    asString(msg.sendMemberName) ||
    asString(msg.sendRemarkName) ||
    asString(msg.sendNickName) ||
    asString(msg.senderName) ||
    asString(msg.senderUin) ||
    asString(msg.senderUid)
  );
}

/**
 * Converts a raw inbound QQNT message object into a `CachedMessage`.
 */
export function toCachedMessage(
  msg: Record<string, unknown>,
  nowMs: number,
): CachedMessage | undefined {
  const msgId = asString(msg.msgId);
  if (!msgId) return undefined;

  const peerUid = asString(msg.peerUid);
  const senderUid = asString(msg.senderUid);
  const preview = extractMessagePreview(msg);
  if (!preview) {
    // Do not cache empty non-content gray-tip stubs
    return undefined;
  }

  return {
    msgId,
    msgSeq: asString(msg.msgSeq),
    peerUid,
    peerAliases: collectPeerAliases(msg),
    chatType: asNumber(msg.chatType, 0),
    senderUid,
    senderName: extractSenderName(msg),
    preview,
    msgTimeMs: normalizeTimestampMs(msg.msgTime, nowMs),
    cachedAtMs: nowMs,
    recalled: false,
  };
}

/**
 * Detects whether a message update represents a recall event.
 */
export function detectRecallInfo(
  msg: Record<string, unknown>,
  nowMs: number,
  forceRecall = false,
): RecallDetection | undefined {
  let recalled = forceRecall || msg.recalled === true;
  let recalledAtMs = nowMs;
  let isGrayTipRecall = asNumber(msg.msgType, 0) === 5 && asNumber(msg.subMsgType, 0) === 12;
  let targetMsgId: string | undefined;
  let targetMsgSeq: string | undefined;
  let operatorUid = "";
  let operatorName = "";
  let senderUid = asString(msg.senderUid);
  let senderName = extractSenderName(msg);
  let fallbackPreview = "";

  const recallTimeRaw = msg.recallTime;
  const recallTimeStr = asString(recallTimeRaw).trim();
  if (recallTimeStr.length > 0 && recallTimeStr !== "0") {
    recalled = true;
    recalledAtMs = normalizeTimestampMs(recallTimeRaw, nowMs);
  }

  if (isGrayTipRecall) {
    recalled = true;
  }

  const elements = msg.elements;
  if (Array.isArray(elements)) {
    for (const el of elements) {
      if (!isRecord(el)) continue;
      const grayTip = el.grayTipElement;
      if (!isRecord(grayTip)) continue;
      const revokeEl = grayTip.revokeElement;
      if (!isRecord(revokeEl)) continue;

      recalled = true;
      const maybeOrigMsgId = asString(revokeEl.origMsgId) || asString(revokeEl.msgId);
      const maybeOrigMsgSeq = asString(revokeEl.origMsgSeq);
      if (maybeOrigMsgId) {
        targetMsgId = maybeOrigMsgId;
      } else if (maybeOrigMsgSeq) {
        targetMsgSeq = maybeOrigMsgSeq;
        targetMsgId = maybeOrigMsgSeq;
      }
      operatorUid = asString(revokeEl.operatorUid) || operatorUid;
      operatorName =
        asString(revokeEl.operatorMemRemark) ||
        asString(revokeEl.operatorRemark) ||
        asString(revokeEl.operatorNick) ||
        operatorName;
      senderUid = asString(revokeEl.origMsgSenderUid) || senderUid;
      senderName =
        asString(revokeEl.origMsgSenderMemRemark) ||
        asString(revokeEl.origMsgSenderNick) ||
        senderName;
      const wording = asString(revokeEl.wording).trim();
      if (wording && !fallbackPreview) {
        fallbackPreview = sanitizePreviewText(wording);
      }
    }
  }

  if (!recalled) {
    return undefined;
  }

  const extracted = extractMessagePreview(msg);
  if (extracted) {
    fallbackPreview = extracted;
  }

  return {
    recalled: true,
    recalledAtMs,
    isGrayTipRecall,
    targetMsgId,
    targetMsgSeq,
    operatorUid: operatorUid || senderUid,
    operatorName: operatorName || senderName,
    senderUid,
    senderName,
    fallbackPreview,
  };
}

function findEnvelope(packet: IpcPacket<unknown>): EnvelopeLocation | undefined {
  const args = packet.args;
  if (!Array.isArray(args)) return undefined;

  // Prefer checking arg[1] then arg[0] (Electron 40 dual IPC layout)
  const indices = args.length >= 2 ? [1, 0] : [0];
  for (const idx of indices) {
    const candidate = args[idx];
    if (!isRecord(candidate)) continue;
    const cmdName =
      typeof candidate.cmdName === "string"
        ? candidate.cmdName
        : typeof candidate.eventName === "string"
          ? candidate.eventName
          : undefined;
    if (cmdName) {
      const payload = isRecord(candidate.payload) ? candidate.payload : candidate;
      return {
        argIndex: idx,
        cmdName,
        envelope: candidate,
        payload,
        isDirectPayload: payload === candidate,
      };
    }
  }

  // Fallback for tests or direct cmdName-keyed channels
  if (CACHE_CMD_NAMES.has(packet.channel) || RECALL_CMD_NAMES.has(packet.channel)) {
    for (const idx of indices) {
      const candidate = args[idx];
      if (!isRecord(candidate)) continue;
      if (
        Array.isArray(candidate.msgList) ||
        Array.isArray(candidate.msgInfoList) ||
        Array.isArray(candidate.recallList)
      ) {
        return {
          argIndex: idx,
          cmdName: packet.channel,
          envelope: candidate,
          payload: candidate,
          isDirectPayload: true,
        };
      }
    }
  }

  return undefined;
}

function findMessageListKey(payload: Record<string, unknown>): "msgList" | "msgInfoList" | "recallList" | undefined {
  if (Array.isArray(payload.msgList)) return "msgList";
  if (Array.isArray(payload.msgInfoList)) return "msgInfoList";
  if (Array.isArray(payload.recallList)) return "recallList";
  return undefined;
}

function hasUsableTextElement(elements: unknown): boolean {
  if (!Array.isArray(elements)) return false;
  for (const el of elements) {
    if (!isRecord(el)) continue;
    if (isRecord(el.textElement) && typeof el.textElement.content === "string" && el.textElement.content.trim().length > 0) {
      return true;
    }
    if (
      isRecord(el.picElement) ||
      isRecord(el.pttElement) ||
      isRecord(el.videoElement) ||
      isRecord(el.fileElement) ||
      isRecord(el.arkElement) ||
      isRecord(el.multiForwardMsgElement)
    ) {
      return true;
    }
  }
  return false;
}

export interface AntiRecallInterceptorOptions {
  cache: AntiRecallCache;
  getConfig: () => AntiRecallConfig;
  onRecall?: (record: RecallRecord) => void;
  now?: () => number;
}

export class AntiRecallInterceptor {
  private readonly cache: AntiRecallCache;
  private readonly getConfig: () => AntiRecallConfig;
  private readonly onRecall: ((record: RecallRecord) => void) | undefined;
  private readonly now: () => number;

  constructor(options: AntiRecallInterceptorOptions) {
    this.cache = options.cache;
    this.getConfig = options.getConfig;
    this.onRecall = options.onRecall;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Handles a targeted inbound IPC packet.
   * Always returns `{ action: "pass" }` for outbound packets, disabled mode,
   * unmatched `cmdName`, excluded peers, and ordinary non-recalled messages.
   */
  handlePacket(packet: IpcPacket<unknown>): IpcTransformResult<unknown> {
    const config = this.getConfig();
    if (!config.enabled) {
      return { action: "pass" };
    }

    // Strict outbound pass-through invariant
    if (packet.direction !== "down") {
      return { action: "pass" };
    }

    const location = findEnvelope(packet);
    if (!location) {
      return { action: "pass" };
    }

    const isCacheCmd = CACHE_CMD_NAMES.has(location.cmdName);
    const isRecallCmd = RECALL_CMD_NAMES.has(location.cmdName);
    if (!isCacheCmd && !isRecallCmd) {
      return { action: "pass" };
    }

    const listKey = findMessageListKey(location.payload);
    if (!listKey) {
      return { action: "pass" };
    }

    const rawList = location.payload[listKey];
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return { action: "pass" };
    }

    const nowMs = this.now();

    if (isCacheCmd) {
      for (const item of rawList) {
        if (!isRecord(item)) continue;
        const cached = toCachedMessage(item, nowMs);
        if (cached) {
          this.cache.cacheMessage(cached);
        }
      }
      return { action: "pass" };
    }

    // Recall / msgInfoListUpdate handling
    const forceRecall = location.cmdName === "nodeIKernelMsgListener/onRecvRecallMsg";
    let modified = false;
    let clonedList: unknown[] | undefined;

    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (!isRecord(item)) continue;

      const detection = detectRecallInfo(item, nowMs, forceRecall);
      if (!detection) continue;

      const msgId = detection.targetMsgId || asString(item.msgId);
      if (!msgId) continue;

      const cached = this.cache.getMessage(msgId);
      const peerUid = asString(item.peerUid) || cached?.peerUid || "";
      const peerAliases = collectPeerAliases(item);
      if (cached) {
        for (const alias of cached.peerAliases) {
          if (!peerAliases.includes(alias)) peerAliases.push(alias);
        }
      }

      if (this.cache.isExcluded(peerUid, peerAliases)) {
        continue;
      }

      const originalPreview =
        cached?.preview ||
        detection.fallbackPreview ||
        "[消息已撤回，无本地缓存]";

      const record = this.cache.recordRecall({
        msgId,
        peerUid,
        peerAliases,
        chatType: asNumber(item.chatType, cached?.chatType ?? 0),
        senderUid: detection.senderUid || cached?.senderUid || "",
        senderName: detection.senderName || cached?.senderName || "",
        operatorUid: detection.operatorUid,
        operatorName: detection.operatorName,
        originalPreview,
        msgTimeMs: normalizeTimestampMs(item.msgTime, cached?.msgTimeMs ?? detection.recalledAtMs),
        recalledAtMs: detection.recalledAtMs,
        badgeText: config.badgeText,
      });

      if (!record) continue;

      if (!clonedList) {
        clonedList = [...rawList];
      }

      const badgeMeta: AntiRecallBadgeMeta = {
        recalled: true,
        badgeText: config.badgeText,
        originalPreview: record.originalPreview,
        recalledAtMs: record.recalledAtMs,
        operatorUid: record.operatorUid,
        operatorName: record.operatorName,
      };

      const clonedMsg: Record<string, unknown> = {
        ...item,
        __y7ntAntiRecall: badgeMeta,
      };

      // Preserve original preview:
      // - For msgType === 5 && subMsgType === 12 gray-tip recall messages,
      //   enrich `revokeElement.wording` instead of prepending an ignored textElement.
      // - For stripped normal messages, prepend a safe textElement carrying the cached preview.
      if (detection.isGrayTipRecall && Array.isArray(item.elements)) {
        let enriched = false;
        clonedMsg.elements = item.elements.map((el) => {
          if (!isRecord(el) || !isRecord(el.grayTipElement) || !isRecord(el.grayTipElement.revokeElement)) {
            return el;
          }
          const revokeEl = el.grayTipElement.revokeElement;
          const prevWording = asString(revokeEl.wording).trim();
          const nextWording =
            prevWording && !prevWording.includes(record.originalPreview)
              ? `${prevWording}（原消息：${record.originalPreview}）`
              : prevWording || record.originalPreview;
          enriched = true;
          return {
            ...el,
            grayTipElement: {
              ...el.grayTipElement,
              revokeElement: {
                ...revokeEl,
                wording: nextWording,
              },
            },
          };
        });
        if (!enriched && !hasUsableTextElement(item.elements)) {
          clonedMsg.elements = [
            {
              elementType: 1,
              textElement: {
                content: record.originalPreview,
              },
            },
            ...item.elements,
          ];
        }
      } else if (!hasUsableTextElement(item.elements)) {
        const existingElements = Array.isArray(item.elements) ? [...item.elements] : [];
        clonedMsg.elements = [
          {
            elementType: 1,
            textElement: {
              content: record.originalPreview,
            },
          },
          ...existingElements,
        ];
      }

      clonedList[i] = clonedMsg;
      modified = true;

      this.onRecall?.(record);
    }

    if (!modified || !clonedList) {
      return { action: "pass" };
    }

    const nextPayload: Record<string, unknown> = {
      ...location.payload,
      [listKey]: clonedList,
    };
    const nextEnvelope: Record<string, unknown> = location.isDirectPayload
      ? nextPayload
      : {
          ...location.envelope,
          payload: nextPayload,
        };
    const nextArgs = [...packet.args];
    nextArgs[location.argIndex] = nextEnvelope;

    return {
      action: "replace",
      args: nextArgs,
    };
  }
}
