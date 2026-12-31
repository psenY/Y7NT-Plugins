/**
 * MIT License — OneBot v11 action dispatcher (40 actions, clean-room).
 *
 * Error code conventions:
 * - 1400: Invalid or missing parameters
 * - 1404: Action or underlying native service method not found / unsupported
 * - 1501: Host is not logged in
 * - 1200: Runtime error invoking native service
 */

import type { KernelServiceProxy, PluginContext } from "@y7nt/sdk";
import {
  extractMessageInput,
  NT_CHAT_TYPE,
  normalizeMessageId,
  parseSafeUin,
  PeerIdCache,
  segmentsToNtElements,
  stringifyMessageId,
  ntMessageToEvent,
} from "./mapper.js";
import type {
  NtRawMessage,
  OneBotActionHandler,
  OneBotActionResponse,
  OneBotConfig,
  OneBotSegment,
} from "./types.js";
import { failResponse, isRecord, okResponse } from "./types.js";

export interface ActionDispatcherDeps {
  ctx: PluginContext<OneBotConfig>;
  cache: PeerIdCache;
  getConfig: () => OneBotConfig;
  getSelfInfo: () => { userId: number; nickname: string; uid?: string };
  version: string;
}

export class ActionDispatcher {
  private readonly deps: ActionDispatcherDeps;
  private readonly handlers: Map<string, OneBotActionHandler>;

  constructor(deps: ActionDispatcherDeps) {
    this.deps = deps;
    this.handlers = this.buildHandlers();
  }

  listActions(): string[] {
    return [...this.handlers.keys()];
  }

  hasAction(action: string): boolean {
    return this.handlers.has(action);
  }

  async dispatch(
    action: string,
    params?: Record<string, unknown>,
    echo?: unknown,
  ): Promise<OneBotActionResponse> {
    const cleanAction = action.trim();
    if (!cleanAction) {
      return failResponse(1400, "missing action name", echo);
    }

    const handler = this.handlers.get(cleanAction);
    if (!handler) {
      return failResponse(1404, `unsupported action: ${cleanAction}`, echo);
    }

    const safeParams = isRecord(params) ? params : {};
    try {
      const result = await handler(safeParams);
      if (echo !== undefined) {
        return { ...result, echo };
      }
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.ctx.logger.warn(`OneBot action "${cleanAction}" failed`, { error: message });
      return failResponse(1200, message, echo);
    }
  }

  private isLoggedIn(): boolean {
    return this.deps.ctx.native.isLoggedIn();
  }

  private requireLogin(): OneBotActionResponse<null> | undefined {
    if (!this.isLoggedIn()) {
      return failResponse(1501, "account is not logged in");
    }
    return undefined;
  }

  private callService(
    serviceNames: readonly string[],
    methodNames: readonly string[],
    args: readonly unknown[],
  ): { ok: true; value: unknown } | { ok: false; response: OneBotActionResponse<null> } {
    for (const serviceName of serviceNames) {
      const svc = this.deps.ctx.native.getService(serviceName);
      if (!svc) continue;
      const found = findCallableMethod(svc, methodNames);
      if (!found) continue;
      try {
        const value = svc.call(found, args, { origin: "bot" });
        return { ok: true, value };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, response: failResponse(1200, `${serviceName}.${found} failed: ${msg}`) };
      }
    }
    return {
      ok: false,
      response: failResponse(
        1404,
        `native method unavailable (${serviceNames.join("|")}).(${methodNames.join("|")})`,
      ),
    };
  }

  private async callServiceAsync(
    serviceNames: readonly string[],
    methodNames: readonly string[],
    args: readonly unknown[],
  ): Promise<{ ok: true; value: unknown } | { ok: false; response: OneBotActionResponse<null> }> {
    const syncRes = this.callService(serviceNames, methodNames, args);
    if (!syncRes.ok) return syncRes;
    try {
      const value = await Promise.resolve(syncRes.value);
      const nativeErr = checkNativeResultError(value);
      if (nativeErr !== undefined) {
        return { ok: false, response: failResponse(1200, nativeErr) };
      }
      return { ok: true, value };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, response: failResponse(1200, msg) };
    }
  }

  private async resolveUid(userId: number): Promise<string> {
    const uinStr = String(userId);
    const cached = this.deps.cache.getUid(uinStr);
    if (cached) return cached;

    for (const serviceName of ["UixConvert", "NodeIKernelUixConvertService", "uixConvert"]) {
      const svc = this.deps.ctx.native.getService(serviceName);
      if (!svc) continue;
      const method = findCallableMethod(svc, ["getUid"]);
      if (!method) continue;
      try {
        const res = await Promise.resolve(svc.call(method, [[uinStr]], { origin: "bot" }));
        const mapped = extractIdConversionValue(res, uinStr, ["uidInfo", "uids", "data"]);
        if (mapped) {
          this.deps.cache.set(uinStr, mapped);
          return mapped;
        }
      } catch {
        // Fallback to cache/raw uin if conversion service fails.
      }
    }
    return this.deps.cache.resolveUidOrSelf(userId);
  }

  private async resolveUin(uid: string): Promise<number> {
    const trimmed = uid.trim();
    if (!trimmed) return 0;
    const cached = this.deps.cache.getUin(trimmed);
    if (cached) return parseSafeUin(cached);
    if (/^\d+$/.test(trimmed)) return parseSafeUin(trimmed);

    for (const serviceName of ["UixConvert", "NodeIKernelUixConvertService", "uixConvert"]) {
      const svc = this.deps.ctx.native.getService(serviceName);
      if (!svc) continue;
      const method = findCallableMethod(svc, ["getUin"]);
      if (!method) continue;
      try {
        const res = await Promise.resolve(svc.call(method, [[trimmed]], { origin: "bot" }));
        const mapped = extractIdConversionValue(res, trimmed, ["uinInfo", "uins", "data"]);
        const parsed = mapped ? parseSafeUin(mapped) : 0;
        if (parsed > 0) {
          this.deps.cache.set(parsed, trimmed);
          return parsed;
        }
      } catch {
        // Ignore conversion errors and fall back to 0.
      }
    }
    return 0;
  }

  private async resolveActionPeer(
    params: Record<string, unknown>,
    cached?: { chatType: number; peerUid: string },
  ): Promise<{ chatType: number; peerUid: string; guildId: string } | undefined> {
    if (cached && cached.peerUid) {
      return { chatType: cached.chatType, peerUid: cached.peerUid, guildId: "" };
    }
    const groupId = readPositiveInt(params.group_id);
    if (groupId !== undefined) {
      return { chatType: NT_CHAT_TYPE.GROUP, peerUid: String(groupId), guildId: "" };
    }
    const userId = readPositiveInt(params.user_id);
    if (userId !== undefined) {
      const peerUid = await this.resolveUid(userId);
      return { chatType: NT_CHAT_TYPE.C2C, peerUid, guildId: "" };
    }
    return undefined;
  }

  private async fetchBuddyList(
    noCache: boolean,
  ): Promise<{ ok: true; value: unknown } | { ok: false; response: OneBotActionResponse<null> }> {
    const serviceNames = ["buddy", "NodeIKernelBuddyService", "buddyService"] as const;
    let foundService: KernelServiceProxy | undefined;
    let foundServiceName = "";
    for (const name of serviceNames) {
      const svc = this.deps.ctx.native.getService(name);
      if (svc) {
        foundService = svc;
        foundServiceName = name;
        break;
      }
    }
    if (!foundService) {
      return {
        ok: false,
        response: failResponse(
          1404,
          `native method unavailable (${serviceNames.join("|")}).(getBuddyList|getBuddyListV2)`,
        ),
      };
    }

    const hasV1 = Boolean(findCallableMethod(foundService, ["getBuddyList"]));
    const hasV2 = Boolean(findCallableMethod(foundService, ["getBuddyListV2"]));
    if (!hasV1 && !hasV2) {
      return {
        ok: false,
        response: failResponse(
          1404,
          `native method unavailable (${foundServiceName}).(getBuddyList|getBuddyListV2)`,
        ),
      };
    }

    const invokeMethod = async (
      method: string,
      args: readonly unknown[],
    ): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> => {
      try {
        const value = await Promise.resolve(foundService.call(method, args, { origin: "bot" }));
        const nativeErr = checkNativeResultError(value);
        if (nativeErr !== undefined) {
          return { ok: false, error: nativeErr };
        }
        return { ok: true, value };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };

    const callV2Fallback = async (): Promise<
      { ok: true; value: unknown } | { ok: false; response: OneBotActionResponse<null> }
    > => {
      const v2Three = await invokeMethod("getBuddyListV2", [noCache, 0, ""]);
      if (v2Three.ok) {
        return { ok: true, value: v2Three.value };
      }
      if (isArgCountMismatchError(v2Three.error)) {
        const v2One = await invokeMethod("getBuddyListV2", [noCache]);
        if (v2One.ok) return { ok: true, value: v2One.value };
        return { ok: false, response: failResponse(1200, v2One.error) };
      }
      return { ok: false, response: failResponse(1200, v2Three.error) };
    };

    if (hasV1) {
      const v1Res = await invokeMethod("getBuddyList", [noCache]);
      if (v1Res.ok) {
        if (hasBuddyListKey(v1Res.value) || !hasV2) {
          return { ok: true, value: v1Res.value };
        }
        // Live QQNT 9.9.x: getBuddyList(noCache) may resolve { result: 0, errMsg: "" } without list key
        return callV2Fallback();
      }
      if (hasV2) {
        return callV2Fallback();
      }
      if (isArgCountMismatchError(v1Res.error)) {
        const v1Three = await invokeMethod("getBuddyList", [noCache, 0, ""]);
        if (v1Three.ok) return { ok: true, value: v1Three.value };
        return { ok: false, response: failResponse(1200, v1Three.error) };
      }
      return { ok: false, response: failResponse(1200, v1Res.error) };
    }

    return callV2Fallback();
  }

  private async sendMessageInternal(
    chatType: number,
    targetId: number,
    segments: OneBotSegment[],
  ): Promise<OneBotActionResponse> {
    const loginErr = this.requireLogin();
    if (loginErr) return loginErr;

    const peerUid =
      chatType === NT_CHAT_TYPE.GROUP ? String(targetId) : await this.resolveUid(targetId);
    const peer = {
      chatType,
      peerUid,
      guildId: "",
    };
    const msgElements = segmentsToNtElements(segments, this.deps.cache);
    const callRes = await this.callServiceAsync(
      ["msg", "NodeIKernelMsgService", "msgService"],
      ["sendMsg"],
      ["0", peer, msgElements, new Map<string, unknown>()],
    );
    if (!callRes.ok) return callRes.response;

    const rawId = extractReturnedMsgId(callRes.value);
    const onebotId = normalizeMessageId(rawId);
    const selfInfo = this.deps.getSelfInfo();
    if (rawId) {
      this.deps.cache.rememberMessage({
        msgId: rawId,
        onebotId,
        chatType,
        peerUid,
        peerId: targetId,
        senderId: selfInfo.userId,
        senderName: selfInfo.nickname,
        time: Math.floor(Date.now() / 1000),
        message: segments,
        rawMessage: "",
      });
    }
    return okResponse({ message_id: onebotId });
  }

  private buildHandlers(): Map<string, OneBotActionHandler> {
    const map = new Map<string, OneBotActionHandler>();

    // 1. get_login_info
    map.set("get_login_info", () => {
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;
      const self = this.deps.getSelfInfo();
      return okResponse({
        user_id: self.userId,
        nickname: self.nickname,
      });
    });

    // 2. get_status
    map.set("get_status", () => {
      const online = this.isLoggedIn();
      return okResponse({
        online,
        good: online,
      });
    });

    // 3. get_version_info
    map.set("get_version_info", () => {
      return okResponse({
        app_name: "y7nt-bot-onebot11",
        app_version: this.deps.version,
        protocol_version: "v11",
      });
    });

    // 4. send_private_msg
    map.set("send_private_msg", async (params) => {
      const userId = readPositiveInt(params.user_id);
      if (userId === undefined) return failResponse(1400, "invalid user_id");
      const { segments } = extractMessageInput(params);
      if (!segments || segments.length === 0) return failResponse(1400, "invalid message");
      return this.sendMessageInternal(NT_CHAT_TYPE.C2C, userId, segments);
    });

    // 5. send_group_msg
    map.set("send_group_msg", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      if (groupId === undefined) return failResponse(1400, "invalid group_id");
      const { segments } = extractMessageInput(params);
      if (!segments || segments.length === 0) return failResponse(1400, "invalid message");
      return this.sendMessageInternal(NT_CHAT_TYPE.GROUP, groupId, segments);
    });

    // 6. send_msg
    map.set("send_msg", async (params) => {
      const msgType = typeof params.message_type === "string" ? params.message_type : undefined;
      const groupId = readPositiveInt(params.group_id);
      const userId = readPositiveInt(params.user_id);
      const { segments } = extractMessageInput(params);
      if (!segments || segments.length === 0) return failResponse(1400, "invalid message");

      if (msgType === "group" || (msgType === undefined && groupId !== undefined)) {
        if (groupId === undefined) return failResponse(1400, "invalid group_id");
        return this.sendMessageInternal(NT_CHAT_TYPE.GROUP, groupId, segments);
      }
      if (msgType === "private" || (msgType === undefined && userId !== undefined)) {
        if (userId === undefined) return failResponse(1400, "invalid user_id");
        return this.sendMessageInternal(NT_CHAT_TYPE.C2C, userId, segments);
      }
      return failResponse(1400, "missing message_type, group_id, or user_id");
    });

    // 7. delete_msg
    map.set("delete_msg", async (params) => {
      const msgId = readMessageId(params.message_id);
      if (!msgId) return failResponse(1400, "invalid message_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const cached = this.deps.cache.getMessage(msgId);
      const peer = await this.resolveActionPeer(params, cached);
      if (!peer) {
        return failResponse(1404, "cannot resolve message peer; provide group_id or user_id");
      }
      const res = await this.callServiceAsync(
        ["msg", "NodeIKernelMsgService", "msgService"],
        ["recallMsg"],
        [peer, [msgId]],
      );
      if (!res.ok) return res.response;
      this.deps.cache.deleteMessage(msgId);
      return okResponse(null);
    });

    // 8. get_msg
    map.set("get_msg", async (params) => {
      const msgId = readMessageId(params.message_id);
      if (!msgId) return failResponse(1400, "invalid message_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const cached = this.deps.cache.getMessage(msgId);
      if (cached) {
        const format = this.deps.getConfig().messageFormat;
        return okResponse({
          time: cached.time,
          message_type: cached.chatType === NT_CHAT_TYPE.GROUP ? "group" : "private",
          message_id: cached.onebotId,
          real_id: cached.onebotId,
          sender: { user_id: cached.senderId, nickname: cached.senderName },
          message: format === "string" ? cached.rawMessage : cached.message,
          raw_message: cached.rawMessage,
        });
      }

      const peer = await this.resolveActionPeer(params);
      if (!peer) {
        return failResponse(1404, "message not found and peer cannot be resolved");
      }
      const res = await this.callServiceAsync(
        ["msg", "NodeIKernelMsgService", "msgService"],
        ["getMsgsByMsgId"],
        [peer, [msgId]],
      );
      if (!res.ok) return res.response;
      const list = extractArray(res.value, ["msgList"]);
      const first = list[0];
      if (!isRecord(first)) return failResponse(1404, "message not found");
      const ev = ntMessageToEvent(
        first as unknown as NtRawMessage,
        this.deps.getSelfInfo().userId,
        this.deps.cache,
        this.deps.getConfig().messageFormat,
      );
      if (!ev) return failResponse(1404, "message not found");
      return okResponse({
        time: ev.time,
        message_type: ev.message_type,
        message_id: ev.message_id,
        real_id: ev.message_id,
        sender: ev.sender,
        message: ev.message,
        raw_message: ev.raw_message,
      });
    });

    // 9. get_forward_msg
    map.set("get_forward_msg", async (params) => {
      const id = readNonEmptyString(params.id ?? params.message_id);
      if (!id) return failResponse(1400, "invalid id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const cached = this.deps.cache.getMessage(id);
      const peer = await this.resolveActionPeer(params, cached);
      if (!peer) {
        return failResponse(1404, "cannot resolve forward message peer; provide group_id or user_id");
      }
      const res = await this.callServiceAsync(
        ["msg", "NodeIKernelMsgService", "msgService"],
        ["getMultiMsg"],
        [peer, id, id],
      );
      if (!res.ok) return res.response;
      const list = extractArray(res.value, ["msgList", "messages"]);
      const selfId = this.deps.getSelfInfo().userId;
      const fmt = this.deps.getConfig().messageFormat;
      const messages = list
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .map((item) => {
          const ev = ntMessageToEvent(item as unknown as NtRawMessage, selfId, this.deps.cache, fmt);
          return ev
            ? {
                time: ev.time,
                sender: ev.sender,
                content: ev.message,
                message: ev.message,
              }
            : { content: [] };
        });
      return okResponse({ message: messages, messages });
    });

    // 10. send_like
    map.set("send_like", async (params) => {
      const userId = readPositiveInt(params.user_id);
      if (userId === undefined) return failResponse(1400, "invalid user_id");
      const times = readOptionalInt(params.times, 1);
      if (times === undefined || times < 1 || times > 20) {
        return failResponse(1400, "times must be between 1 and 20");
      }
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["profileLike", "NodeIKernelProfileLikeService", "profile"],
        ["setBuddyProfileLike"],
        [{ friendUid: uid, sourceId: 71, doLikeCount: times }],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 11. set_group_kick
    map.set("set_group_kick", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const userId = readPositiveInt(params.user_id);
      if (groupId === undefined || userId === undefined) {
        return failResponse(1400, "invalid group_id or user_id");
      }
      const rejectAdd = params.reject_add_request === true;
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["kickMember", "kickMemberV2"],
        [String(groupId), [uid], rejectAdd, ""],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 12. set_group_ban
    map.set("set_group_ban", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const userId = readPositiveInt(params.user_id);
      if (groupId === undefined || userId === undefined) {
        return failResponse(1400, "invalid group_id or user_id");
      }
      const duration = readOptionalInt(params.duration, 1800);
      if (duration === undefined || duration < 0) {
        return failResponse(1400, "invalid duration");
      }
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["setMemberShutUp"],
        [String(groupId), [{ uid, timeStamp: duration }]],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 13. set_group_whole_ban
    map.set("set_group_whole_ban", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      if (groupId === undefined) return failResponse(1400, "invalid group_id");
      const enable = params.enable !== false;
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["setGroupShutUp"],
        [String(groupId), enable],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 14. set_group_admin
    map.set("set_group_admin", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const userId = readPositiveInt(params.user_id);
      if (groupId === undefined || userId === undefined) {
        return failResponse(1400, "invalid group_id or user_id");
      }
      const enable = params.enable !== false;
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["modifyMemberRole"],
        [String(groupId), uid, enable ? 3 : 2],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 15. set_group_card
    map.set("set_group_card", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const userId = readPositiveInt(params.user_id);
      if (groupId === undefined || userId === undefined) {
        return failResponse(1400, "invalid group_id or user_id");
      }
      const card = typeof params.card === "string" ? params.card : "";
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["modifyMemberCardName"],
        [String(groupId), uid, card],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 16. set_group_name
    map.set("set_group_name", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const groupName = readNonEmptyString(params.group_name);
      if (groupId === undefined || !groupName) {
        return failResponse(1400, "invalid group_id or group_name");
      }
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["modifyGroupName"],
        [String(groupId), groupName, false],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 17. set_group_leave
    map.set("set_group_leave", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      if (groupId === undefined) return failResponse(1400, "invalid group_id");
      const isDismiss = params.is_dismiss === true;
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        [isDismiss ? "destroyGroup" : "quitGroup"],
        [String(groupId)],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 18. set_group_special_title
    map.set("set_group_special_title", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const userId = readPositiveInt(params.user_id);
      if (groupId === undefined || userId === undefined) {
        return failResponse(1400, "invalid group_id or user_id");
      }
      const title = typeof params.special_title === "string" ? params.special_title : "";
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["modifyMemberSpecialTitle", "setMemberSpecialTitle"],
        [String(groupId), uid, title],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 19. set_friend_add_request
    map.set("set_friend_add_request", async (params) => {
      const flag = readNonEmptyString(params.flag);
      if (!flag) return failResponse(1400, "invalid flag");
      const approve = params.approve !== false;
      const remark = typeof params.remark === "string" ? params.remark : "";
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["buddy", "NodeIKernelBuddyService", "buddyService"],
        ["approvalFriendRequest"],
        [{ friendUid: flag, accept: approve, remark }],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 20. set_group_add_request
    map.set("set_group_add_request", async (params) => {
      const flag = readNonEmptyString(params.flag);
      if (!flag) return failResponse(1400, "invalid flag");
      const subType =
        params.sub_type === "invite" || params.type === "invite" ? "invite" : "add";
      const approve = params.approve !== false;
      const reason = typeof params.reason === "string" ? params.reason : "";
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["operateSysNotify"],
        [false, { operateType: approve ? 1 : 2, targetMsg: { seq: flag, type: subType === "invite" ? 2 : 1, postscript: reason } }],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 21. get_stranger_info
    map.set("get_stranger_info", async (params) => {
      const userId = readPositiveInt(params.user_id);
      if (userId === undefined) return failResponse(1400, "invalid user_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["profile", "NodeIKernelProfileService", "profileService"],
        ["getUserDetailInfo", "fetchBuddyInfo"],
        [uid],
      );
      if (!res.ok) return res.response;
      const profile = isRecord(res.value) ? res.value : {};
      const nickname = readStringField(profile, ["nick", "nickname", "simpleInfo.coreInfo.nick"]) || String(userId);
      const sex = normalizeSex(profile.sex);
      const age = readOptionalInt(profile.age, 0) ?? 0;
      return okResponse({
        user_id: userId,
        nickname,
        sex,
        age,
      });
    });

    // 22. get_friend_list
    map.set("get_friend_list", async (params) => {
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const noCache = params.no_cache === true;
      const res = await this.fetchBuddyList(noCache);
      if (!res.ok) return res.response;
      const rawList = extractBuddyList(res.value);
      const friends: Array<{ user_id: number; nickname: string; remark: string }> = [];
      for (const item of rawList) {
        if (!isRecord(item)) continue;
        let uin = parseSafeUin(
          typeof item.uin === "string" || typeof item.uin === "number"
            ? item.uin
            : typeof item.user_id === "string" || typeof item.user_id === "number"
              ? item.user_id
              : undefined,
        );
        const uid = typeof item.uid === "string" ? item.uid.trim() : "";
        if (uin <= 0 && uid) {
          uin = await this.resolveUin(uid);
        }
        if (uid && uin > 0) {
          this.deps.cache.set(uin, uid);
        }
        friends.push({
          user_id: uin,
          nickname: readStringField(item, ["nick", "nickname"]) || String(uin),
          remark: readStringField(item, ["remark"]) || "",
        });
      }
      return okResponse(friends);
    });

    // 23. delete_friend
    map.set("delete_friend", async (params) => {
      const userId = readPositiveInt(params.user_id);
      if (userId === undefined) return failResponse(1400, "invalid user_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["buddy", "NodeIKernelBuddyService", "buddyService"],
        ["delBuddy"],
        [{ friendUid: uid, tempBlock: false, tempBothDel: true }],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 24. get_group_info
    map.set("get_group_info", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      if (groupId === undefined) return failResponse(1400, "invalid group_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["getGroupDetailInfo", "getGroupInfo"],
        [String(groupId)],
      );
      if (!res.ok) return res.response;
      const info = isRecord(res.value) ? res.value : {};
      return okResponse({
        group_id: groupId,
        group_name: readStringField(info, ["groupName", "group_name"]) || String(groupId),
        member_count: readOptionalInt(info.memberNum ?? info.member_count, 0) ?? 0,
        max_member_count: readOptionalInt(info.maxMember ?? info.max_member_count, 0) ?? 0,
      });
    });

    // 25. get_group_list
    map.set("get_group_list", async () => {
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["getGroupList"],
        [false],
      );
      if (!res.ok) return res.response;
      const rawList = extractArray(res.value, ["groupList", "groups", "data"]);
      const groups = rawList
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .map((item) => {
          const groupId = parseSafeUin(
            typeof item.groupCode === "string" || typeof item.groupCode === "number"
              ? item.groupCode
              : typeof item.group_id === "string" || typeof item.group_id === "number"
                ? item.group_id
                : undefined,
          );
          return {
            group_id: groupId,
            group_name: readStringField(item, ["groupName", "group_name"]) || String(groupId),
            member_count: readOptionalInt(item.memberCount ?? item.member_count, 0) ?? 0,
            max_member_count: readOptionalInt(item.maxMember ?? item.max_member_count, 0) ?? 0,
          };
        });
      return okResponse(groups);
    });

    // 26. get_group_member_info
    map.set("get_group_member_info", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const userId = readPositiveInt(params.user_id);
      if (groupId === undefined || userId === undefined) {
        return failResponse(1400, "invalid group_id or user_id");
      }
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["getMemberInfo"],
        [String(groupId), [uid], params.no_cache === true],
      );
      if (!res.ok) return res.response;
      const member = extractMemberRecord(res.value, uid);
      return okResponse(normalizeGroupMember(groupId, userId, member));
    });

    // 27. get_group_member_list
    map.set("get_group_member_list", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      if (groupId === undefined) return failResponse(1400, "invalid group_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["getMemberList", "getNextMemberList"],
        [String(groupId), params.no_cache === true],
      );
      if (!res.ok) return res.response;
      const rawList = extractArray(res.value, ["members", "memberList", "result", "data"]);
      const members = rawList
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .map((item) => {
          const uin = parseSafeUin(
            typeof item.uin === "string" || typeof item.uin === "number"
              ? item.uin
              : typeof item.user_id === "string" || typeof item.user_id === "number"
                ? item.user_id
                : undefined,
          );
          if (typeof item.uid === "string" && uin > 0) {
            this.deps.cache.set(uin, item.uid);
          }
          return normalizeGroupMember(groupId, uin, item);
        });
      return okResponse(members);
    });

    // 28. get_group_msg_history
    map.set("get_group_msg_history", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      if (groupId === undefined) return failResponse(1400, "invalid group_id");
      const messageSeq = stringifyMessageId(
        typeof params.message_seq === "string" || typeof params.message_seq === "number"
          ? params.message_seq
          : 0,
      );
      const count = readOptionalInt(params.count, 20);
      if (count === undefined || count < 1 || count > 100) {
        return failResponse(1400, "count must be between 1 and 100");
      }
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["msg", "NodeIKernelMsgService", "msgService"],
        ["getMsgsIncludeSelf", "getMsgs"],
        [{ chatType: NT_CHAT_TYPE.GROUP, peerUid: String(groupId), guildId: "" }, messageSeq, count, true],
      );
      if (!res.ok) return res.response;
      const rawList = extractArray(res.value, ["msgList", "messages"]);
      const selfId = this.deps.getSelfInfo().userId;
      const fmt = this.deps.getConfig().messageFormat;
      const messages = rawList
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .map((item) => ntMessageToEvent(item as unknown as NtRawMessage, selfId, this.deps.cache, fmt))
        .filter((ev): ev is NonNullable<typeof ev> => ev !== undefined);
      return okResponse({ messages });
    });

    // 29. mark_msg_as_read
    map.set("mark_msg_as_read", async (params) => {
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;
      const groupId = readPositiveInt(params.group_id);
      const userId = readPositiveInt(params.user_id);
      const msgId = readMessageId(params.message_id);
      const cached = msgId ? this.deps.cache.getMessage(msgId) : undefined;
      const peer = cached
        ? { chatType: cached.chatType, peerUid: cached.peerUid, guildId: "" }
        : groupId !== undefined
          ? { chatType: NT_CHAT_TYPE.GROUP, peerUid: String(groupId), guildId: "" }
          : userId !== undefined
            ? { chatType: NT_CHAT_TYPE.C2C, peerUid: await this.resolveUid(userId), guildId: "" }
            : undefined;
      if (!peer) return failResponse(1400, "missing group_id, user_id, or message_id");

      const res = await this.callServiceAsync(
        ["msg", "NodeIKernelMsgService", "msgService"],
        ["setMsgRead"],
        [peer],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 30. get_essence_msg_list
    map.set("get_essence_msg_list", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      if (groupId === undefined) return failResponse(1400, "invalid group_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["getGroupEssenceMsgList"],
        [String(groupId), 1, 20],
      );
      if (!res.ok) return res.response;
      const list = extractArray(res.value, ["msgList", "essenceList", "data"]);
      return okResponse(list);
    });

    // 31. set_essence_msg
    map.set("set_essence_msg", async (params) => {
      const msgId = readMessageId(params.message_id);
      if (!msgId) return failResponse(1400, "invalid message_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const cached = this.deps.cache.getMessage(msgId);
      const groupId = readPositiveInt(params.group_id) ?? cached?.peerId;
      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["addGroupEssenceMsg", "setEssenceMsg"],
        [String(groupId ?? ""), msgId],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 32. delete_essence_msg
    map.set("delete_essence_msg", async (params) => {
      const msgId = readMessageId(params.message_id);
      if (!msgId) return failResponse(1400, "invalid message_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const cached = this.deps.cache.getMessage(msgId);
      const groupId = readPositiveInt(params.group_id) ?? cached?.peerId;
      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["removeGroupEssenceMsg", "deleteEssenceMsg"],
        [String(groupId ?? ""), msgId],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 33. get_group_root_files
    map.set("get_group_root_files", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      if (groupId === undefined) return failResponse(1400, "invalid group_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["getGroupFileList"],
        [String(groupId), "/"],
      );
      if (!res.ok) return res.response;
      const data = isRecord(res.value) ? res.value : {};
      return okResponse({
        files: extractArray(data, ["files", "fileList"]),
        folders: extractArray(data, ["folders", "folderList"]),
      });
    });

    // 34. get_group_files_by_folder
    map.set("get_group_files_by_folder", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const folderId = readNonEmptyString(params.folder_id);
      if (groupId === undefined || !folderId) {
        return failResponse(1400, "invalid group_id or folder_id");
      }
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["getGroupFileList"],
        [String(groupId), folderId],
      );
      if (!res.ok) return res.response;
      const data = isRecord(res.value) ? res.value : {};
      return okResponse({
        files: extractArray(data, ["files", "fileList"]),
        folders: extractArray(data, ["folders", "folderList"]),
      });
    });

    // 35. upload_group_file
    map.set("upload_group_file", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const file = readNonEmptyString(params.file);
      const name = readNonEmptyString(params.name);
      if (groupId === undefined || !file || !name) {
        return failResponse(1400, "invalid group_id, file, or name");
      }
      const folder = typeof params.folder === "string" ? params.folder : "/";
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const res = await this.callServiceAsync(
        ["group", "NodeIKernelGroupService", "groupService"],
        ["uploadGroupFile"],
        [String(groupId), file, name, folder],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 36. send_group_poke
    map.set("send_group_poke", async (params) => {
      const groupId = readPositiveInt(params.group_id);
      const userId = readPositiveInt(params.user_id);
      if (groupId === undefined || userId === undefined) {
        return failResponse(1400, "invalid group_id or user_id");
      }
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["msg", "NodeIKernelMsgService", "msgService"],
        ["sendPoke", "sendGroupPoke"],
        [String(groupId), uid],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 37. send_friend_poke
    map.set("send_friend_poke", async (params) => {
      const userId = readPositiveInt(params.user_id);
      if (userId === undefined) return failResponse(1400, "invalid user_id");
      const loginErr = this.requireLogin();
      if (loginErr) return loginErr;

      const uid = await this.resolveUid(userId);
      const res = await this.callServiceAsync(
        ["msg", "NodeIKernelMsgService", "msgService"],
        ["sendPoke", "sendFriendPoke"],
        [uid],
      );
      if (!res.ok) return res.response;
      return okResponse(null);
    });

    // 38. can_send_image
    map.set("can_send_image", () => {
      return okResponse({ yes: this.isLoggedIn() });
    });

    // 39. can_send_record
    map.set("can_send_record", () => {
      return okResponse({ yes: this.isLoggedIn() });
    });

    // 40. clean_cache
    map.set("clean_cache", () => {
      this.deps.cache.clear();
      return okResponse(null);
    });

    return map;
  }
}

function findCallableMethod(
  service: KernelServiceProxy,
  methodNames: readonly string[],
): string | undefined {
  const raw = service.raw;
  if (!isRecord(raw)) return undefined;
  for (const name of methodNames) {
    if (typeof raw[name] === "function") {
      return name;
    }
  }
  return undefined;
}

function readPositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const num = Number(value.trim());
    if (Number.isSafeInteger(num) && num > 0) {
      return num;
    }
  }
  return undefined;
}

function readOptionalInt(value: unknown, fallback: number): number | undefined {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const num = Number(value.trim());
    if (Number.isSafeInteger(num)) return num;
  }
  return undefined;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function readMessageId(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    const s = stringifyMessageId(value);
    return s.length > 0 ? s : undefined;
  }
  return undefined;
}

function extractReturnedMsgId(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return stringifyMessageId(value);
  }
  if (isRecord(value)) {
    const candidate = value.msgId ?? value.message_id ?? value.id;
    if (
      typeof candidate === "string" ||
      typeof candidate === "number" ||
      typeof candidate === "bigint"
    ) {
      return stringifyMessageId(candidate);
    }
  }
  return String(Date.now());
}

function checkNativeResultError(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.result === "number" && value.result !== 0) {
    const errMsg =
      typeof value.errMsg === "string" && value.errMsg.trim().length > 0
        ? value.errMsg.trim()
        : typeof value.message === "string" && value.message.trim().length > 0
          ? value.message.trim()
          : `native error code ${value.result}`;
    return `${errMsg} (result=${value.result})`;
  }
  return undefined;
}

function isArgCountMismatchError(errorMessage: string): boolean {
  return /argc|argument|arg count|wrong number of args|too few arguments|expected\s+\d+/i.test(
    errorMessage,
  );
}

function hasBuddyListKey(value: unknown): boolean {
  if (Array.isArray(value)) return true;
  if (!isRecord(value)) return false;
  return (
    Array.isArray(value.buddyList) ||
    Array.isArray(value.friends) ||
    Array.isArray(value.data) ||
    Array.isArray(value.categoryList)
  );
}

function extractBuddyList(value: unknown): unknown[] {
  const direct = extractArray(value, ["buddyList", "friends", "data"]);
  if (direct.length > 0) return direct;
  if (isRecord(value) && Array.isArray(value.categoryList)) {
    const collected: unknown[] = [];
    for (const cat of value.categoryList) {
      if (isRecord(cat) && Array.isArray(cat.buddyList)) {
        collected.push(...cat.buddyList);
      }
    }
    return collected;
  }
  return direct;
}

function extractIdConversionValue(
  response: unknown,
  key: string,
  containerKeys: readonly string[],
): string | undefined {
  if (response instanceof Map) {
    const direct = response.get(key);
    return typeof direct === "string" && direct.trim().length > 0 ? direct.trim() : undefined;
  }
  if (!isRecord(response)) return undefined;
  if (typeof response[key] === "string" && response[key].trim().length > 0) {
    return response[key].trim();
  }
  for (const containerKey of containerKeys) {
    const container = response[containerKey];
    if (container instanceof Map) {
      const hit = container.get(key);
      if (typeof hit === "string" && hit.trim().length > 0) return hit.trim();
    } else if (isRecord(container)) {
      const hit = container[key];
      if (typeof hit === "string" && hit.trim().length > 0) return hit.trim();
    }
  }
  return undefined;
}

function extractArray(value: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return [];
  for (const key of keys) {
    const field = value[key];
    if (Array.isArray(field)) return field;
  }
  return [];
}

function readStringField(obj: Record<string, unknown>, paths: readonly string[]): string {
  for (const path of paths) {
    const parts = path.split(".");
    let cur: unknown = obj;
    for (const part of parts) {
      if (!isRecord(cur)) {
        cur = undefined;
        break;
      }
      cur = cur[part];
    }
    if (typeof cur === "string" && cur.length > 0) return cur;
  }
  return "";
}

function normalizeSex(value: unknown): "male" | "female" | "unknown" {
  if (value === 1 || value === "male") return "male";
  if (value === 2 || value === "female") return "female";
  return "unknown";
}

function extractMemberRecord(value: unknown, uid: string): Record<string, unknown> {
  if (!isRecord(value)) return {};
  if (isRecord(value.infos) && isRecord(value.infos[uid])) {
    return value.infos[uid];
  }
  if (value.infos instanceof Map) {
    const hit: unknown = value.infos.get(uid);
    if (isRecord(hit)) return hit;
  }
  return value;
}

function normalizeGroupMember(
  groupId: number,
  userId: number,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const roleVal = raw.role;
  const role =
    roleVal === 4 || roleVal === "owner"
      ? "owner"
      : roleVal === 3 || roleVal === "admin"
        ? "admin"
        : "member";
  return {
    group_id: groupId,
    user_id: userId,
    nickname: readStringField(raw, ["nick", "nickname"]) || String(userId),
    card: readStringField(raw, ["cardName", "card"]) || "",
    sex: normalizeSex(raw.sex),
    age: readOptionalInt(raw.age, 0) ?? 0,
    area: readStringField(raw, ["area"]) || "",
    join_time: readOptionalInt(raw.joinTime ?? raw.join_time, 0) ?? 0,
    last_sent_time: readOptionalInt(raw.lastSpeakTime ?? raw.last_sent_time, 0) ?? 0,
    level: readStringField(raw, ["memberLevel", "level"]) || "0",
    role,
    unfriendly: false,
    title: readStringField(raw, ["memberSpecialTitle", "title"]) || "",
    title_expire_time: 0,
    card_changeable: true,
  };
}
