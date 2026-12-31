/**
 * MIT License — Bidirectional NTQQ <-> OneBot v11 segment & event mapper (clean-room).
 */

import { parseCqCode, stringifyCqCode } from "./cqcode.js";
import type {
  NtMsgElement,
  NtRawMessage,
  OneBotGroupMessageEvent,
  OneBotMessageEvent,
  OneBotMessageFormat,
  OneBotMessageInput,
  OneBotPrivateMessageEvent,
  OneBotSegment,
  OneBotSender,
} from "./types.js";
import { isRecord } from "./types.js";

const MAX_CACHE_ENTRIES = 10_000;
const MAX_MSG_CACHE_ENTRIES = 5_000;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

/**
 * NTQQ elementType numeric constants (best-effort standard layout).
 */
export const NT_ELEMENT_TYPE = {
  TEXT: 1,
  PIC: 2,
  FILE: 3,
  PTT: 4,
  VIDEO: 5,
  FACE: 6,
  REPLY: 7,
  GRAY_TIP: 8,
  ARK: 10,
  MULTI_FORWARD: 16,
} as const;

export const NT_CHAT_TYPE = {
  C2C: 1,
  GROUP: 2,
} as const;

export interface CachedMessageRecord {
  msgId: string;
  onebotId: number | string;
  chatType: number;
  peerUid: string;
  peerId: number;
  senderId: number;
  senderName: string;
  time: number;
  message: OneBotSegment[];
  rawMessage: string;
}

/**
 * Bounded bidirectional UIN <-> UID cache plus recent message lookup table.
 */
export class PeerIdCache {
  private readonly uinToUid = new Map<string, string>();
  private readonly uidToUin = new Map<string, string>();
  private readonly msgById = new Map<string, CachedMessageRecord>();
  private readonly maxEntries: number;
  private readonly maxMessages: number;

  constructor(maxEntries = MAX_CACHE_ENTRIES, maxMessages = MAX_MSG_CACHE_ENTRIES) {
    this.maxEntries = maxEntries;
    this.maxMessages = maxMessages;
  }

  set(uin: string | number | undefined, uid: string | undefined): void {
    if (uin === undefined || uid === undefined) return;
    const uinStr = String(uin).trim();
    const uidStr = uid.trim();
    if (!uinStr || !uidStr) return;

    this.evictIfNeeded(this.uinToUid, this.maxEntries);
    this.evictIfNeeded(this.uidToUin, this.maxEntries);
    this.uinToUid.delete(uinStr);
    this.uidToUin.delete(uidStr);
    this.uinToUid.set(uinStr, uidStr);
    this.uidToUin.set(uidStr, uinStr);
  }

  getUid(uin: string | number): string | undefined {
    const key = String(uin).trim();
    return key ? this.uinToUid.get(key) : undefined;
  }

  getUin(uid: string): string | undefined {
    const key = uid.trim();
    return key ? this.uidToUin.get(key) : undefined;
  }

  resolveUidOrSelf(uinOrUid: string | number): string {
    const raw = String(uinOrUid).trim();
    return this.uinToUid.get(raw) ?? raw;
  }

  resolveUinNumber(uidOrUin: string | number | undefined): number {
    if (typeof uidOrUin === "number" && Number.isFinite(uidOrUin)) {
      return Math.trunc(uidOrUin);
    }
    if (typeof uidOrUin !== "string") return 0;
    const raw = uidOrUin.trim();
    if (!raw) return 0;
    const mapped = this.uidToUin.get(raw) ?? raw;
    return parseSafeUin(mapped);
  }

  rememberMessage(record: CachedMessageRecord): void {
    const key = record.msgId;
    if (!key) return;
    this.evictIfNeeded(this.msgById, this.maxMessages);
    this.msgById.delete(key);
    this.msgById.set(key, record);
  }

  getMessage(messageId: string | number): CachedMessageRecord | undefined {
    const key = stringifyMessageId(messageId);
    if (!key) return undefined;
    return this.msgById.get(key);
  }

  deleteMessage(messageId: string | number): boolean {
    const key = stringifyMessageId(messageId);
    return key ? this.msgById.delete(key) : false;
  }

  clear(): void {
    this.uinToUid.clear();
    this.uidToUin.clear();
    this.msgById.clear();
  }

  get size(): number {
    return this.uinToUid.size;
  }

  get messageCount(): number {
    return this.msgById.size;
  }

  private evictIfNeeded<K, V>(map: Map<K, V>, limit: number): void {
    if (map.size < limit) return;
    const oldest = map.keys().next();
    if (!oldest.done) {
      map.delete(oldest.value);
    }
  }
}

/**
 * Safely normalizes an NTQQ message ID that may exceed JS `Number.MAX_SAFE_INTEGER` (2^53 - 1).
 * Returns a `number` when lossless, otherwise preserves exact decimal `string`.
 */
export function normalizeMessageId(raw: string | number | bigint | undefined): number | string {
  if (raw === undefined) return 0;
  if (typeof raw === "bigint") {
    if (raw >= MIN_SAFE_BIGINT && raw <= MAX_SAFE_BIGINT) {
      return Number(raw);
    }
    return raw.toString(10);
  }
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) ? raw : Math.trunc(raw);
  }
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  if (/^-?\d+$/.test(trimmed)) {
    try {
      const big = BigInt(trimmed);
      if (big >= MIN_SAFE_BIGINT && big <= MAX_SAFE_BIGINT) {
        return Number(big);
      }
      return big.toString(10);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export function stringifyMessageId(raw: string | number | bigint | undefined): string {
  if (raw === undefined) return "";
  if (typeof raw === "bigint") return raw.toString(10);
  if (typeof raw === "number") return Number.isFinite(raw) ? String(Math.trunc(raw)) : "";
  return raw.trim();
}

export function parseSafeUin(raw: string | number | undefined): number {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) {
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed)) {
        return parsed;
      }
    }
  }
  return 0;
}

export function normalizeUnixTime(raw: string | number | undefined): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const num = Number(raw.trim());
    if (Number.isFinite(num) && num > 0) {
      return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
    }
  }
  return Math.floor(Date.now() / 1000);
}

/**
 * Normalizes OneBot message input (CQ string or segment array) into a segment array.
 */
export function normalizeMessageInput(
  input: unknown,
  autoEscape = false,
): OneBotSegment[] | undefined {
  if (typeof input === "string") {
    if (autoEscape) {
      return input.length > 0 ? [{ type: "text", data: { text: input } }] : [];
    }
    return parseCqCode(input);
  }
  if (Array.isArray(input)) {
    const segments: OneBotSegment[] = [];
    for (const item of input) {
      if (!isRecord(item) || typeof item.type !== "string" || item.type.length === 0) {
        return undefined;
      }
      const dataRecord: OneBotSegment["data"] = {};
      if (isRecord(item.data)) {
        for (const [k, v] of Object.entries(item.data)) {
          if (
            typeof v === "string" ||
            typeof v === "number" ||
            typeof v === "boolean" ||
            v === undefined
          ) {
            dataRecord[k] = v;
          } else if (v !== null) {
            dataRecord[k] = JSON.stringify(v);
          }
        }
      }
      segments.push({ type: item.type, data: dataRecord });
    }
    return segments;
  }
  return undefined;
}

/**
 * Maps NTQQ message elements to OneBot v11 segments.
 */
export function ntElementsToSegments(
  elements: readonly NtMsgElement[] | undefined,
  cache: PeerIdCache,
): OneBotSegment[] {
  if (!elements || elements.length === 0) return [];
  const out: OneBotSegment[] = [];

  for (const el of elements) {
    if (el.textElement) {
      const te = el.textElement;
      if (te.atType === 1) {
        out.push({ type: "at", data: { qq: "all" } });
      } else if (te.atType === 2) {
        const uidOrUin = te.atUid || te.atNtUid || te.atTinyId || "";
        const uin = cache.resolveUinNumber(uidOrUin);
        out.push({ type: "at", data: { qq: uin > 0 ? String(uin) : uidOrUin } });
      } else if (typeof te.content === "string" && te.content.length > 0) {
        out.push({ type: "text", data: { text: te.content } });
      }
      continue;
    }

    if (el.faceElement) {
      const id = el.faceElement.faceIndex ?? 0;
      const data: OneBotSegment["data"] = { id: String(id) };
      if (el.faceElement.faceText) {
        data.text = el.faceElement.faceText;
      }
      out.push({ type: "face", data });
      continue;
    }

    if (el.picElement) {
      const pe = el.picElement;
      const file = pe.fileName || pe.md5HexStr || pe.sourcePath || "";
      const data: OneBotSegment["data"] = { file };
      const url = pe.originImageUrl || pe.sourcePath;
      if (url) data.url = url;
      if (pe.summary) data.summary = pe.summary;
      if (pe.fileSize !== undefined) data.file_size = String(pe.fileSize);
      out.push({ type: "image", data });
      continue;
    }

    if (el.pttElement) {
      const ptt = el.pttElement;
      const data: OneBotSegment["data"] = {
        file: ptt.fileName || ptt.md5HexStr || ptt.filePath || "",
      };
      if (ptt.filePath) data.path = ptt.filePath;
      if (ptt.duration !== undefined) data.duration = ptt.duration;
      out.push({ type: "record", data });
      continue;
    }

    if (el.videoElement) {
      const ve = el.videoElement;
      const data: OneBotSegment["data"] = {
        file: ve.fileName || ve.md5HexStr || ve.filePath || "",
      };
      if (ve.filePath) data.path = ve.filePath;
      if (ve.thumbPath) data.thumb = ve.thumbPath;
      if (ve.fileTime !== undefined) data.duration = ve.fileTime;
      out.push({ type: "video", data });
      continue;
    }

    if (el.replyElement) {
      const re = el.replyElement;
      const rawId = re.replayMsgId || re.sourceMsgIdInRecords || re.replayMsgSeq || "0";
      const normalized = normalizeMessageId(rawId);
      const data: OneBotSegment["data"] = { id: String(normalized) };
      if (re.replayMsgSeq) data.seq = re.replayMsgSeq;
      out.push({ type: "reply", data });
      continue;
    }

    if (el.multiForwardMsgElement) {
      const mf = el.multiForwardMsgElement;
      const data: OneBotSegment["data"] = {
        id: mf.resId || mf.fileName || "",
      };
      if (mf.xmlContent) data.content = mf.xmlContent;
      out.push({ type: "forward", data });
      continue;
    }

    if (el.arkElement) {
      out.push({
        type: "json",
        data: { data: el.arkElement.bytesData ?? "{}" },
      });
      continue;
    }

    if (el.grayTipElement?.pokeElement) {
      const poke = el.grayTipElement.pokeElement;
      const data: OneBotSegment["data"] = {
        type: String(poke.type ?? 1),
        id: String(poke.strength ?? 0),
      };
      if (poke.senderUin) data.sender_id = poke.senderUin;
      if (poke.targetUin) data.target_id = poke.targetUin;
      out.push({ type: "poke", data });
      continue;
    }

    if (el.fileElement) {
      const fe = el.fileElement;
      const data: OneBotSegment["data"] = {
        file: fe.fileName || fe.fileUuid || fe.filePath || "",
      };
      if (fe.fileName) data.name = fe.fileName;
      if (fe.filePath) data.path = fe.filePath;
      if (fe.fileSize !== undefined) data.file_size = String(fe.fileSize);
      if (fe.fileUuid) data.file_id = fe.fileUuid;
      if (fe.fileBizId !== undefined) data.busid = fe.fileBizId;
      out.push({ type: "file", data });
      continue;
    }
  }

  return out;
}

/**
 * Maps OneBot v11 segments back to NTQQ-compatible message elements.
 */
export function segmentsToNtElements(
  segments: readonly OneBotSegment[],
  cache: PeerIdCache,
): NtMsgElement[] {
  const out: NtMsgElement[] = [];

  for (const seg of segments) {
    switch (seg.type) {
      case "text": {
        const content = seg.data.text === undefined ? "" : String(seg.data.text);
        out.push({
          elementType: NT_ELEMENT_TYPE.TEXT,
          textElement: { content, atType: 0 },
        });
        break;
      }
      case "at": {
        const qq = seg.data.qq === undefined ? "" : String(seg.data.qq).trim();
        if (qq === "all") {
          out.push({
            elementType: NT_ELEMENT_TYPE.TEXT,
            textElement: { content: "@全体成员", atType: 1, atUid: "", atNtUid: "" },
          });
        } else {
          const uid = cache.resolveUidOrSelf(qq);
          out.push({
            elementType: NT_ELEMENT_TYPE.TEXT,
            textElement: { content: `@${qq}`, atType: 2, atUid: qq, atNtUid: uid },
          });
        }
        break;
      }
      case "face": {
        const faceIndex = Number(seg.data.id ?? 0);
        out.push({
          elementType: NT_ELEMENT_TYPE.FACE,
          faceElement: {
            faceIndex: Number.isFinite(faceIndex) ? Math.trunc(faceIndex) : 0,
            faceText: seg.data.text !== undefined ? String(seg.data.text) : undefined,
          },
        });
        break;
      }
      case "image": {
        const file = seg.data.file !== undefined ? String(seg.data.file) : "";
        const url = seg.data.url !== undefined ? String(seg.data.url) : undefined;
        out.push({
          elementType: NT_ELEMENT_TYPE.PIC,
          picElement: {
            fileName: file,
            sourcePath: file,
            originImageUrl: url,
            summary: seg.data.summary !== undefined ? String(seg.data.summary) : undefined,
          },
        });
        break;
      }
      case "record": {
        const file = seg.data.file !== undefined ? String(seg.data.file) : "";
        out.push({
          elementType: NT_ELEMENT_TYPE.PTT,
          pttElement: {
            fileName: file,
            filePath: seg.data.path !== undefined ? String(seg.data.path) : file,
          },
        });
        break;
      }
      case "video": {
        const file = seg.data.file !== undefined ? String(seg.data.file) : "";
        out.push({
          elementType: NT_ELEMENT_TYPE.VIDEO,
          videoElement: {
            fileName: file,
            filePath: seg.data.path !== undefined ? String(seg.data.path) : file,
            thumbPath: seg.data.thumb !== undefined ? String(seg.data.thumb) : undefined,
          },
        });
        break;
      }
      case "reply": {
        const rawReplyId = seg.data.id;
        const replyId =
          typeof rawReplyId === "string" || typeof rawReplyId === "number"
            ? stringifyMessageId(rawReplyId)
            : "";
        const cached = replyId ? cache.getMessage(replyId) : undefined;
        out.push({
          elementType: NT_ELEMENT_TYPE.REPLY,
          replyElement: {
            replayMsgId: replyId,
            sourceMsgIdInRecords: replyId,
            replayMsgSeq: seg.data.seq !== undefined ? String(seg.data.seq) : undefined,
            senderUin: cached ? String(cached.senderId) : undefined,
          },
        });
        break;
      }
      case "forward": {
        out.push({
          elementType: NT_ELEMENT_TYPE.MULTI_FORWARD,
          multiForwardMsgElement: {
            resId: seg.data.id !== undefined ? String(seg.data.id) : "",
            xmlContent: seg.data.content !== undefined ? String(seg.data.content) : undefined,
          },
        });
        break;
      }
      case "json": {
        out.push({
          elementType: NT_ELEMENT_TYPE.ARK,
          arkElement: {
            bytesData: seg.data.data !== undefined ? String(seg.data.data) : "{}",
          },
        });
        break;
      }
      case "poke": {
        const pokeType = Number(seg.data.type ?? 1);
        const strength = Number(seg.data.id ?? 0);
        out.push({
          elementType: NT_ELEMENT_TYPE.GRAY_TIP,
          grayTipElement: {
            subElementType: 1,
            pokeElement: {
              type: Number.isFinite(pokeType) ? Math.trunc(pokeType) : 1,
              strength: Number.isFinite(strength) ? Math.trunc(strength) : 0,
            },
          },
        });
        break;
      }
      case "file": {
        const file = seg.data.file !== undefined ? String(seg.data.file) : "";
        out.push({
          elementType: NT_ELEMENT_TYPE.FILE,
          fileElement: {
            fileName: seg.data.name !== undefined ? String(seg.data.name) : file,
            filePath: seg.data.path !== undefined ? String(seg.data.path) : file,
            fileUuid: seg.data.file_id !== undefined ? String(seg.data.file_id) : undefined,
          },
        });
        break;
      }
      default: {
        // Fallback preserve unknown segments as text CQ code for transparency.
        out.push({
          elementType: NT_ELEMENT_TYPE.TEXT,
          textElement: { content: stringifyCqCode([seg]), atType: 0 },
        });
        break;
      }
    }
  }

  return out;
}

/**
 * Formats segments according to configured messageFormat ("array" | "string").
 */
export function formatMessageOutput(
  segments: OneBotSegment[],
  format: OneBotMessageFormat,
): { message: OneBotSegment[] | string; rawMessage: string } {
  const rawMessage = stringifyCqCode(segments);
  return {
    message: format === "string" ? rawMessage : segments,
    rawMessage,
  };
}

/**
 * Normalizes an NTQQ raw message record into a OneBot v11 message event.
 */
export function ntMessageToEvent(
  msg: NtRawMessage,
  selfId: number,
  cache: PeerIdCache,
  messageFormat: OneBotMessageFormat,
): OneBotMessageEvent | undefined {
  if (!msg || typeof msg !== "object") return undefined;

  if (msg.senderUin && msg.senderUid) {
    cache.set(msg.senderUin, msg.senderUid);
  }
  if (msg.peerUin && msg.peerUid && msg.chatType === NT_CHAT_TYPE.C2C) {
    cache.set(msg.peerUin, msg.peerUid);
  }

  const segments = ntElementsToSegments(msg.elements, cache);
  const { message, rawMessage } = formatMessageOutput(segments, messageFormat);
  const msgIdStr = stringifyMessageId(msg.msgId);
  const onebotId = normalizeMessageId(msgIdStr || "0");
  const senderId =
    msg.senderUin !== undefined
      ? parseSafeUin(msg.senderUin)
      : cache.resolveUinNumber(msg.senderUid);
  const peerId =
    msg.peerUin !== undefined
      ? parseSafeUin(msg.peerUin)
      : cache.resolveUinNumber(msg.peerUid);
  const time = normalizeUnixTime(msg.msgTime);
  const nickname = msg.sendNickName || msg.sendMemberName || String(senderId);

  const sender: OneBotSender = {
    user_id: senderId,
    nickname,
  };
  if (msg.sendMemberName) {
    sender.card = msg.sendMemberName;
  }

  if (msgIdStr) {
    cache.rememberMessage({
      msgId: msgIdStr,
      onebotId,
      chatType: msg.chatType ?? NT_CHAT_TYPE.C2C,
      peerUid: msg.peerUid ?? String(peerId),
      peerId,
      senderId,
      senderName: nickname,
      time,
      message: segments,
      rawMessage,
    });
  }

  if (msg.chatType === NT_CHAT_TYPE.GROUP) {
    const ev: OneBotGroupMessageEvent = {
      time,
      self_id: selfId,
      post_type: "message",
      message_type: "group",
      sub_type: "normal",
      message_id: onebotId,
      group_id: peerId,
      user_id: senderId,
      anonymous: null,
      message,
      raw_message: rawMessage,
      font: 0,
      sender,
    };
    return ev;
  }

  const ev: OneBotPrivateMessageEvent = {
    time,
    self_id: selfId,
    post_type: "message",
    message_type: "private",
    sub_type: "friend",
    message_id: onebotId,
    user_id: senderId,
    message,
    raw_message: rawMessage,
    font: 0,
    sender,
  };
  return ev;
}

export function extractMessageInput(params: Record<string, unknown>): {
  segments: OneBotSegment[] | undefined;
  rawInput: OneBotMessageInput | undefined;
} {
  const autoEscape = params.auto_escape === true;
  const raw = params.message;
  const segments = normalizeMessageInput(raw, autoEscape);
  const rawInput: OneBotMessageInput | undefined =
    typeof raw === "string" ? raw : Array.isArray(raw) ? segments : undefined;
  return { segments, rawInput };
}
