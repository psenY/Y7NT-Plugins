/**
 * MIT License — Y7NT OneBot v11 protocol types (clean-room).
 */

export type OneBotMessageFormat = "array" | "string";

export interface OneBotConfig {
  [key: string]: unknown;
  enableHttp: boolean;
  enableWs: boolean;
  reverseWsUrls: string[];
  accessToken: string;
  heartbeatIntervalMs: number;
  messageFormat: OneBotMessageFormat;
  webhookUrls: string[];
  webhookSecret: string;
}

export const DEFAULT_ONEBOT_CONFIG: OneBotConfig = {
  enableHttp: true,
  enableWs: true,
  reverseWsUrls: [],
  accessToken: "",
  heartbeatIntervalMs: 30000,
  messageFormat: "array",
  webhookUrls: [],
  webhookSecret: "",
};

/** Safe scalar value inside a CQ segment data map. */
export type CqParamValue = string | number | boolean | undefined;

export interface OneBotSegment {
  type: string;
  data: Record<string, CqParamValue>;
}

export type OneBotMessageInput = string | OneBotSegment[];

export interface OneBotSender {
  user_id: number;
  nickname: string;
  card?: string;
  sex?: "male" | "female" | "unknown";
  age?: number;
  area?: string;
  level?: string;
  role?: "owner" | "admin" | "member";
  title?: string;
}

export interface OneBotActionRequest {
  action: string;
  params?: Record<string, unknown>;
  echo?: unknown;
}

export type OneBotRetcode = 0 | 1200 | 1400 | 1404 | 1501;

export interface OneBotActionResponse<T = unknown> {
  status: "ok" | "failed";
  retcode: OneBotRetcode;
  data: T;
  message?: string;
  wording?: string;
  echo?: unknown;
}

export interface OneBotBaseEvent {
  time: number;
  self_id: number;
  post_type: "message" | "notice" | "request" | "meta_event";
}

export interface OneBotPrivateMessageEvent extends OneBotBaseEvent {
  post_type: "message";
  message_type: "private";
  sub_type: "friend" | "group" | "other";
  message_id: number | string;
  user_id: number;
  message: OneBotSegment[] | string;
  raw_message: string;
  font: number;
  sender: OneBotSender;
}

export interface OneBotGroupMessageEvent extends OneBotBaseEvent {
  post_type: "message";
  message_type: "group";
  sub_type: "normal" | "anonymous" | "notice";
  message_id: number | string;
  group_id: number;
  user_id: number;
  anonymous: Record<string, unknown> | null;
  message: OneBotSegment[] | string;
  raw_message: string;
  font: number;
  sender: OneBotSender;
}

export type OneBotMessageEvent = OneBotPrivateMessageEvent | OneBotGroupMessageEvent;

export interface OneBotGroupRecallNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: "group_recall";
  group_id: number;
  user_id: number;
  operator_id: number;
  message_id: number | string;
}

export interface OneBotFriendRecallNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: "friend_recall";
  user_id: number;
  message_id: number | string;
}

export interface OneBotGroupBanNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: "group_ban";
  sub_type: "ban" | "lift_ban";
  group_id: number;
  operator_id: number;
  user_id: number;
  duration: number;
}

export interface OneBotGroupAdminNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: "group_admin";
  sub_type: "set" | "unset";
  group_id: number;
  user_id: number;
}

export interface OneBotGroupIncreaseNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: "group_increase";
  sub_type: "approve" | "invite";
  group_id: number;
  operator_id: number;
  user_id: number;
}

export interface OneBotGroupDecreaseNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: "group_decrease";
  sub_type: "leave" | "kick" | "kick_me";
  group_id: number;
  operator_id: number;
  user_id: number;
}

export interface OneBotPokeNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: "notify";
  sub_type: "poke";
  group_id?: number;
  user_id: number;
  target_id: number;
}

export interface OneBotGroupUploadFile {
  id: string;
  name: string;
  size: number;
  busid: number;
}

export interface OneBotGroupUploadNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: "group_upload";
  group_id: number;
  user_id: number;
  file: OneBotGroupUploadFile;
}

export interface OneBotFriendAddNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: "friend_add";
  user_id: number;
}

export type OneBotNoticeEvent =
  | OneBotGroupRecallNoticeEvent
  | OneBotFriendRecallNoticeEvent
  | OneBotGroupBanNoticeEvent
  | OneBotGroupAdminNoticeEvent
  | OneBotGroupIncreaseNoticeEvent
  | OneBotGroupDecreaseNoticeEvent
  | OneBotPokeNoticeEvent
  | OneBotGroupUploadNoticeEvent
  | OneBotFriendAddNoticeEvent;

export interface OneBotFriendRequestEvent extends OneBotBaseEvent {
  post_type: "request";
  request_type: "friend";
  user_id: number;
  comment: string;
  flag: string;
}

export interface OneBotGroupRequestEvent extends OneBotBaseEvent {
  post_type: "request";
  request_type: "group";
  sub_type: "add" | "invite";
  group_id: number;
  user_id: number;
  comment: string;
  flag: string;
}

export type OneBotRequestEvent = OneBotFriendRequestEvent | OneBotGroupRequestEvent;

export interface OneBotStatus {
  online: boolean;
  good: boolean;
  [key: string]: unknown;
}

export interface OneBotLifecycleMetaEvent extends OneBotBaseEvent {
  post_type: "meta_event";
  meta_event_type: "lifecycle";
  sub_type: "enable" | "disable" | "connect";
}

export interface OneBotHeartbeatMetaEvent extends OneBotBaseEvent {
  post_type: "meta_event";
  meta_event_type: "heartbeat";
  status: OneBotStatus;
  interval: number;
}

export type OneBotMetaEvent = OneBotLifecycleMetaEvent | OneBotHeartbeatMetaEvent;

export type OneBotEvent =
  | OneBotMessageEvent
  | OneBotNoticeEvent
  | OneBotRequestEvent
  | OneBotMetaEvent;

/** NTQQ-like raw message element shape (defensive structural type). */
export interface NtMsgElement {
  elementType?: number;
  elementId?: string;
  textElement?: {
    content?: string;
    atType?: number;
    atUid?: string;
    atNtUid?: string;
    atTinyId?: string;
  };
  faceElement?: {
    faceIndex?: number;
    faceText?: string;
    faceType?: number;
  };
  picElement?: {
    fileName?: string;
    sourcePath?: string;
    originImageUrl?: string;
    md5HexStr?: string;
    fileSize?: string | number;
    summary?: string;
    picWidth?: number;
    picHeight?: number;
  };
  pttElement?: {
    fileName?: string;
    filePath?: string;
    md5HexStr?: string;
    duration?: number;
    fileSize?: string | number;
  };
  videoElement?: {
    fileName?: string;
    filePath?: string;
    thumbPath?: string;
    md5HexStr?: string;
    fileTime?: number;
    fileSize?: string | number;
  };
  replyElement?: {
    replayMsgId?: string;
    replayMsgSeq?: string;
    sourceMsgIdInRecords?: string;
    senderUin?: string;
    senderUid?: string;
    senderUidStr?: string;
  };
  multiForwardMsgElement?: {
    resId?: string;
    xmlContent?: string;
    fileName?: string;
  };
  arkElement?: {
    bytesData?: string;
  };
  grayTipElement?: {
    subElementType?: number;
    pokeElement?: {
      type?: number;
      strength?: number;
      senderUin?: string;
      targetUin?: string;
    };
    xmlElement?: {
      templId?: string;
      content?: string;
    };
  };
  fileElement?: {
    fileName?: string;
    filePath?: string;
    fileSize?: string | number;
    fileUuid?: string;
    fileMd5?: string;
    fileBizId?: number;
  };
}

export interface NtRawMessage {
  msgId?: string;
  msgRandom?: string;
  msgSeq?: string;
  chatType?: number;
  peerUid?: string;
  peerUin?: string;
  senderUid?: string;
  senderUin?: string;
  sendNickName?: string;
  sendMemberName?: string;
  msgTime?: string | number;
  elements?: NtMsgElement[];
  recallTime?: string;
}

export type OneBotActionHandler = (
  params: Record<string, unknown>,
) => Promise<OneBotActionResponse> | OneBotActionResponse;

export function okResponse<T>(data: T, echo?: unknown): OneBotActionResponse<T> {
  const resp: OneBotActionResponse<T> = {
    status: "ok",
    retcode: 0,
    data,
  };
  if (echo !== undefined) {
    resp.echo = echo;
  }
  return resp;
}

export function failResponse(
  retcode: Exclude<OneBotRetcode, 0>,
  message: string,
  echo?: unknown,
  wording?: string,
): OneBotActionResponse<null> {
  const resp: OneBotActionResponse<null> = {
    status: "failed",
    retcode,
    data: null,
    message,
    wording: wording ?? message,
  };
  if (echo !== undefined) {
    resp.echo = echo;
  }
  return resp;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeConfig(raw: Record<string, unknown> | undefined): OneBotConfig {
  const source = raw ?? {};
  const enableHttp =
    typeof source.enableHttp === "boolean" ? source.enableHttp : DEFAULT_ONEBOT_CONFIG.enableHttp;
  const enableWs =
    typeof source.enableWs === "boolean" ? source.enableWs : DEFAULT_ONEBOT_CONFIG.enableWs;
  const reverseWsUrls = Array.isArray(source.reverseWsUrls)
    ? source.reverseWsUrls.filter((u): u is string => typeof u === "string" && u.trim().length > 0).map((u) => u.trim())
    : [];
  const accessToken =
    typeof source.accessToken === "string" ? source.accessToken : DEFAULT_ONEBOT_CONFIG.accessToken;
  const rawInterval = source.heartbeatIntervalMs;
  const heartbeatIntervalMs =
    typeof rawInterval === "number" && Number.isFinite(rawInterval) && rawInterval >= 0
      ? Math.min(Math.floor(rawInterval), 300000)
      : DEFAULT_ONEBOT_CONFIG.heartbeatIntervalMs;
  const messageFormat: OneBotMessageFormat =
    source.messageFormat === "string" ? "string" : "array";
  const webhookUrls = Array.isArray(source.webhookUrls)
    ? source.webhookUrls.filter((u): u is string => typeof u === "string" && u.trim().length > 0).map((u) => u.trim())
    : [];
  const webhookSecret =
    typeof source.webhookSecret === "string"
      ? source.webhookSecret
      : DEFAULT_ONEBOT_CONFIG.webhookSecret;

  return {
    enableHttp,
    enableWs,
    reverseWsUrls,
    accessToken,
    heartbeatIntervalMs,
    messageFormat,
    webhookUrls,
    webhookSecret,
  };
}
