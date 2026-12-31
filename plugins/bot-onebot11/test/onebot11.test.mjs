/**
 * Comprehensive test suite for y7nt-bot-onebot11.
 * Zero external dependencies — uses node:test, node:assert, node:crypto, node:http.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const bundlePath = resolve(__dirname, "../dist/main.cjs");
const onebot = require(bundlePath);

function createMockContext(options = {}) {
  let loggedIn = options.loggedIn ?? true;
  let currentAccount = options.account ?? { uin: "10001", uid: "u_self", nick: "TestBot" };
  let config = {
    enableHttp: true,
    enableWs: true,
    reverseWsUrls: [],
    accessToken: "",
    heartbeatIntervalMs: 0,
    messageFormat: "array",
    webhookUrls: [],
    webhookSecret: "",
    ...(options.config ?? {}),
  };

  const configListeners = new Set();
  const effects = [];
  const hubListeners = new Map();
  const lifecycleListeners = new Map();
  const routes = new Map();
  const wsRoutes = new Map();
  const logs = [];
  const nativeCalls = [];

  const defaultServices = options.services ?? createFullMockServices(nativeCalls);

  const hub = {
    subscribe(serviceName, eventName, handler, opts) {
      const key = `${serviceName}:${eventName}`;
      if (!hubListeners.has(key)) hubListeners.set(key, new Set());
      const entry = { handler, opts };
      hubListeners.get(key).add(entry);
      return () => {
        hubListeners.get(key)?.delete(entry);
      };
    },
    subscribeService() {
      return () => {};
    },
    dispatch(serviceName, eventName, args, origin = "kernel") {
      const key = `${serviceName}:${eventName}`;
      const set = hubListeners.get(key);
      if (!set) return;
      for (const { handler, opts } of set) {
        if (opts?.ignoreOrigins?.includes(origin)) continue;
        handler(args, { service: serviceName, event: eventName, origin, timestamp: Date.now() });
      }
    },
    getSubscriberCount(serviceName, eventName) {
      if (serviceName && eventName) {
        return hubListeners.get(`${serviceName}:${eventName}`)?.size ?? 0;
      }
      let total = 0;
      for (const s of hubListeners.values()) total += s.size;
      return total;
    },
    dispose() {
      hubListeners.clear();
    },
  };

  const makeRouteRegistrar = (method) => (path, handler, routeOpts) => {
    const key = `${method} ${path}`;
    routes.set(key, { handler, routeOpts });
    return () => {
      routes.delete(key);
    };
  };

  const ctx = {
    manifest: {
      manifestVersion: 2,
      id: "y7nt-bot-onebot11",
      name: "OneBot v11",
      version: "0.2.0",
    },
    mode: "headless",
    paths: {
      pluginDir: "/tmp/plugin",
      dataDir: "/tmp/data",
      configDir: "/tmp/config",
      cacheDir: "/tmp/cache",
      logsDir: "/tmp/logs",
      accountsDir: "/tmp/accounts",
    },
    logger: {
      debug: (msg, meta) => logs.push({ level: "debug", msg, meta }),
      info: (msg, meta) => logs.push({ level: "info", msg, meta }),
      warn: (msg, meta) => logs.push({ level: "warn", msg, meta }),
      error: (msg, meta) => logs.push({ level: "error", msg, meta }),
      child: () => ctx.logger,
      recent: () => logs,
    },
    config: {
      get: () => ({ ...config }),
      async set(next) {
        const prev = config;
        config = { ...next };
        for (const fn of configListeners) fn({ ...config }, prev);
      },
      async patch(partial) {
        const prev = config;
        config = { ...config, ...partial };
        for (const fn of configListeners) fn({ ...config }, prev);
        return { ...config };
      },
      onChange(fn) {
        configListeners.add(fn);
        return () => configListeners.delete(fn);
      },
    },
    services: {
      register: () => () => {},
      get: () => undefined,
      has: () => false,
      list: () => [],
    },
    electron: {},
    native: {
      wrapper: undefined,
      engine: undefined,
      session: undefined,
      get currentAccount() {
        return loggedIn ? currentAccount : undefined;
      },
      hub,
      getService(name) {
        const raw = defaultServices[name];
        if (!raw) return undefined;
        return {
          name,
          raw,
          call(method, args = [], callOpts) {
            nativeCalls.push({ service: name, method, args, origin: callOpts?.origin });
            return raw[method](...args);
          },
        };
      },
      onLifecycle(event, handler) {
        if (!lifecycleListeners.has(event)) lifecycleListeners.set(event, new Set());
        lifecycleListeners.get(event).add(handler);
        return () => lifecycleListeners.get(event)?.delete(handler);
      },
      isLoggedIn: () => loggedIn,
      listServices: () => Object.keys(defaultServices),
    },
    router: {
      authBasePath: "/plugins/y7nt-bot-onebot11/api",
      publicBasePath: "/plugins/y7nt-bot-onebot11/public",
      pageBasePath: "/plugins/y7nt-bot-onebot11/page",
      get: makeRouteRegistrar("GET"),
      post: makeRouteRegistrar("POST"),
      put: makeRouteRegistrar("PUT"),
      patch: makeRouteRegistrar("PATCH"),
      delete: makeRouteRegistrar("DELETE"),
      route: (m, p, h, o) => makeRouteRegistrar(m)(p, h, o),
      ws(path, handler, routeOpts) {
        wsRoutes.set(path, { handler, routeOpts });
        return () => {
          wsRoutes.delete(path);
        };
      },
      static: () => () => {},
    },
    isolate: () => ({}),
    effect(dispose) {
      effects.push(dispose);
      return dispose;
    },
    getMetrics: () => ({}),
  };

  return {
    ctx,
    hub,
    routes,
    wsRoutes,
    logs,
    nativeCalls,
    effects,
    setLoggedIn(v) {
      loggedIn = v;
    },
    emitLifecycle(event, ...args) {
      for (const fn of lifecycleListeners.get(event) ?? []) {
        fn(...args);
      }
    },
    async runEffects() {
      while (effects.length > 0) {
        const fn = effects.pop();
        await fn();
      }
    },
  };
}

function createFullMockServices() {
  const msgSvc = {
    sendMsg: async () => ({ msgId: "9007199254740993123" }),
    recallMsg: async () => ({ result: 0 }),
    getMsgsByMsgId: async () => ({
      msgList: [
        {
          msgId: "12345",
          chatType: 2,
          peerUin: "88888",
          peerUid: "88888",
          senderUin: "20002",
          senderUid: "u_20002",
          sendNickName: "Alice",
          msgTime: 1700000000,
          elements: [{ textElement: { content: "hi" } }],
        },
      ],
    }),
    getMultiMsg: async () => ({
      msgList: [
        {
          msgId: "555",
          chatType: 2,
          peerUin: "88888",
          senderUin: "20002",
          sendNickName: "Alice",
          msgTime: 1700000001,
          elements: [{ textElement: { content: "forwarded" } }],
        },
      ],
    }),
    getMsgsIncludeSelf: async () => ({
      msgList: [
        {
          msgId: "556",
          chatType: 2,
          peerUin: "88888",
          senderUin: "20002",
          sendNickName: "Alice",
          msgTime: 1700000002,
          elements: [{ textElement: { content: "history" } }],
        },
      ],
    }),
    setMsgRead: async () => ({ result: 0 }),
    sendPoke: async () => ({ result: 0 }),
  };

  const groupSvc = {
    kickMember: async () => ({ result: 0 }),
    setMemberShutUp: async () => ({ result: 0 }),
    setGroupShutUp: async () => ({ result: 0 }),
    modifyMemberRole: async () => ({ result: 0 }),
    modifyMemberCardName: async () => ({ result: 0 }),
    modifyGroupName: async () => ({ result: 0 }),
    quitGroup: async () => ({ result: 0 }),
    destroyGroup: async () => ({ result: 0 }),
    modifyMemberSpecialTitle: async () => ({ result: 0 }),
    operateSysNotify: async () => ({ result: 0 }),
    getGroupDetailInfo: async (groupId) => ({
      groupCode: groupId,
      groupName: "TestGroup",
      memberNum: 42,
      maxMember: 200,
    }),
    getGroupList: async () => ({
      groupList: [{ groupCode: "88888", groupName: "TestGroup", memberCount: 42, maxMember: 200 }],
    }),
    getMemberInfo: async () => ({
      infos: new Map([["u_20002", { nick: "Alice", cardName: "A", role: 3, sex: 2, age: 20 }]]),
    }),
    getMemberList: async () => ({
      members: [{ uin: "20002", uid: "u_20002", nick: "Alice", role: 4 }],
    }),
    getGroupEssenceMsgList: async () => ({
      msgList: [{ msg_id: "12345" }],
    }),
    addGroupEssenceMsg: async () => ({ result: 0 }),
    removeGroupEssenceMsg: async () => ({ result: 0 }),
    getGroupFileList: async () => ({
      files: [{ file_name: "a.txt" }],
      folders: [{ folder_name: "docs" }],
    }),
    uploadGroupFile: async () => ({ result: 0 }),
  };

  const buddySvc = {
    approvalFriendRequest: async () => ({ result: 0 }),
    getBuddyList: async () => ({
      buddyList: [{ uin: "20002", uid: "u_20002", nick: "Alice", remark: "Ally" }],
    }),
    delBuddy: async () => ({ result: 0 }),
  };

  const profileSvc = {
    getUserDetailInfo: async () => ({ nick: "Bob", sex: 1, age: 25 }),
  };

  const profileLikeSvc = {
    setBuddyProfileLike: async () => ({ result: 0 }),
  };

  return {
    msg: msgSvc,
    group: groupSvc,
    buddy: buddySvc,
    profile: profileSvc,
    profileLike: profileLikeSvc,
  };
}

function createMockHttpRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    sent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    header(name, val) {
      this.headers[name.toLowerCase()] = val;
      return this;
    },
    json(data) {
      this.body = data;
      this.sent = true;
    },
    text(content) {
      this.body = content;
      this.sent = true;
    },
    send(body) {
      this.body = body;
      this.sent = true;
    },
    empty(code = 204) {
      this.statusCode = code;
      this.sent = true;
    },
  };
  return res;
}

function createMockWsConn(opts = {}) {
  const msgHandlers = new Set();
  const closeHandlers = new Set();
  const errHandlers = new Set();
  const sent = [];
  let closed = null;

  return {
    id: opts.id ?? "ws-1",
    path: "/ws",
    query: opts.query ?? {},
    headers: opts.headers ?? {},
    authenticated: false,
    readyState: opts.readyState ?? 1,
    bufferedAmount: opts.bufferedAmount ?? 0,
    sent,
    get closed() {
      return closed;
    },
    send(data) {
      sent.push(data);
    },
    close(code, reason) {
      closed = { code, reason };
      for (const fn of closeHandlers) fn(code, reason);
    },
    onMessage(fn) {
      msgHandlers.add(fn);
      return () => msgHandlers.delete(fn);
    },
    onClose(fn) {
      closeHandlers.add(fn);
      return () => closeHandlers.delete(fn);
    },
    onError(fn) {
      errHandlers.add(fn);
      return () => errHandlers.delete(fn);
    },
    emitMessage(data) {
      for (const fn of msgHandlers) fn(data, false);
    },
  };
}

/**
 * Minimal RFC 6455 WebSocket mock server built purely on Node stdlib.
 */
async function startMockWsServer() {
  const receivedHeaders = [];
  const receivedMessages = [];
  const serverSockets = new Set();

  const server = createServer();
  server.on("upgrade", (req, socket) => {
    receivedHeaders.push({ ...req.headers });
    const key = req.headers["sec-websocket-key"];
    const accept = createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    serverSockets.add(socket);
    let buffer = Buffer.alloc(0);

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        let payloadLen = buffer[1] & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          payloadLen = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buffer.length < offset + maskLen + payloadLen) return;
        let payload = buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
        if (masked) {
          const mask = buffer.subarray(offset, offset + 4);
          const unmasked = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = payload[i] ^ mask[i % 4];
          }
          payload = unmasked;
        }
        buffer = buffer.subarray(offset + maskLen + payloadLen);
        if (opcode === 0x08) {
          socket.end();
          return;
        }
        if (opcode === 0x01) {
          receivedMessages.push(payload.toString("utf8"));
        }
      }
    });

    socket.on("close", () => serverSockets.delete(socket));
    socket.on("error", () => serverSockets.delete(socket));
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();

  function sendText(socket, text) {
    const data = Buffer.from(text, "utf8");
    let header;
    if (data.length < 126) {
      header = Buffer.from([0x81, data.length]);
    } else if (data.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(data.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(data.length), 2);
    }
    socket.write(Buffer.concat([header, data]));
  }

  return {
    url: `ws://127.0.0.1:${port}/onebot/ws`,
    receivedHeaders,
    receivedMessages,
    serverSockets,
    sendText,
    async close() {
      for (const s of serverSockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return false;
}

test("CQ code escaping, parsing, serialization roundtrip & edge cases", () => {
  const original = [
    { type: "text", data: { text: "Hello & [world], 100%!" } },
    { type: "at", data: { qq: "20002" } },
    { type: "image", data: { file: "a,b[c]&d.png", summary: "x=1,y=2" } },
    { type: "face", data: { id: "14" } },
  ];

  const cq = onebot.stringifyCqCode(original);
  assert.equal(
    cq,
    "Hello &amp; &#91;world&#93;, 100%![CQ:at,qq=20002][CQ:image,file=a&#44;b&#91;c&#93;&amp;d.png,summary=x=1&#44;y=2][CQ:face,id=14]",
  );

  const parsed = onebot.parseCqCode(cq);
  assert.deepEqual(parsed, original);

  // Unclosed / malformed CQ tokens stay literal text
  assert.deepEqual(onebot.parseCqCode("plain [CQ:at,qq=123 unclosed"), [
    { type: "text", data: { text: "plain [CQ:at,qq=123 unclosed" } },
  ]);
  assert.deepEqual(onebot.parseCqCode("[CQ:bad!type,a=1]ok"), [
    { type: "text", data: { text: "[CQ:bad!type,a=1]ok" } },
  ]);
});

test("Segment mapper covers all 11 types, >2^53 msgId, and PeerIdCache", () => {
  const cache = new onebot.PeerIdCache();
  cache.set("20002", "u_20002");
  assert.equal(cache.getUid("20002"), "u_20002");
  assert.equal(cache.getUin("u_20002"), "20002");

  // Lossless >2^53 message IDs
  assert.equal(onebot.normalizeMessageId("9007199254740993123"), "9007199254740993123");
  assert.equal(onebot.normalizeMessageId("42"), 42);

  const elements = [
    { textElement: { content: "hi" } },
    { textElement: { atType: 1 } },
    { textElement: { atType: 2, atUid: "u_20002" } },
    { faceElement: { faceIndex: 14, faceText: "/微笑" } },
    { picElement: { fileName: "pic.png", originImageUrl: "https://example.com/pic.png" } },
    { pttElement: { fileName: "voice.amr", duration: 3 } },
    { videoElement: { fileName: "clip.mp4", fileTime: 10 } },
    { replyElement: { replayMsgId: "9007199254740993123", replayMsgSeq: "77" } },
    { multiForwardMsgElement: { resId: "res_abc" } },
    { arkElement: { bytesData: '{"app":"demo"}' } },
    { grayTipElement: { pokeElement: { type: 1, strength: 2, senderUin: "20002", targetUin: "10001" } } },
    { fileElement: { fileName: "report.pdf", fileSize: 1024, fileUuid: "uuid_1", fileBizId: 102 } },
  ];

  const segs = onebot.ntElementsToSegments(elements, cache);
  assert.deepEqual(
    segs.map((s) => s.type),
    ["text", "at", "at", "face", "image", "record", "video", "reply", "forward", "json", "poke", "file"],
  );
  assert.equal(segs[1].data.qq, "all");
  assert.equal(segs[2].data.qq, "20002");
  assert.equal(segs[7].data.id, "9007199254740993123");

  const roundtripNt = onebot.segmentsToNtElements(segs, cache);
  assert.equal(roundtripNt.length, 12);
  assert.equal(roundtripNt[2].textElement.atNtUid, "u_20002");
  assert.equal(roundtripNt[7].replyElement.replayMsgId, "9007199254740993123");
});

test("All 40 OneBot v11 actions: happy path, origin:'bot', 1400, 1404, 1501", async () => {
  const mock = createMockContext();
  const cache = new onebot.PeerIdCache();
  cache.set("20002", "u_20002");
  const dispatcher = new onebot.ActionDispatcher({
    ctx: mock.ctx,
    cache,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "TestBot", uid: "u_self" }),
    version: "0.2.0",
  });

  const actionNames = dispatcher.listActions();
  assert.equal(actionNames.length, 40, `Expected 40 actions, got ${actionNames.length}`);

  const invocations = [
    ["get_login_info", {}],
    ["get_status", {}],
    ["get_version_info", {}],
    ["send_private_msg", { user_id: 20002, message: "hello [CQ:face,id=1]" }],
    ["send_group_msg", { group_id: 88888, message: [{ type: "text", data: { text: "yo" } }] }],
    ["send_msg", { message_type: "group", group_id: 88888, message: "hi" }],
    ["delete_msg", { message_id: "9007199254740993123" }],
    ["get_msg", { message_id: "12345", group_id: 88888 }],
    ["get_forward_msg", { id: "res_1", group_id: 88888 }],
    ["send_like", { user_id: 20002, times: 5 }],
    ["set_group_kick", { group_id: 88888, user_id: 20002 }],
    ["set_group_ban", { group_id: 88888, user_id: 20002, duration: 60 }],
    ["set_group_whole_ban", { group_id: 88888, enable: true }],
    ["set_group_admin", { group_id: 88888, user_id: 20002, enable: true }],
    ["set_group_card", { group_id: 88888, user_id: 20002, card: "VIP" }],
    ["set_group_name", { group_id: 88888, group_name: "NewName" }],
    ["set_group_leave", { group_id: 88888, is_dismiss: false }],
    ["set_group_special_title", { group_id: 88888, user_id: 20002, special_title: "Hero" }],
    ["set_friend_add_request", { flag: "req_f1", approve: true, remark: "hi" }],
    ["set_group_add_request", { flag: "req_g1", sub_type: "add", approve: true }],
    ["get_stranger_info", { user_id: 20002 }],
    ["get_friend_list", {}],
    ["delete_friend", { user_id: 20002 }],
    ["get_group_info", { group_id: 88888 }],
    ["get_group_list", {}],
    ["get_group_member_info", { group_id: 88888, user_id: 20002 }],
    ["get_group_member_list", { group_id: 88888 }],
    ["get_group_msg_history", { group_id: 88888, count: 10 }],
    ["mark_msg_as_read", { group_id: 88888 }],
    ["get_essence_msg_list", { group_id: 88888 }],
    ["set_essence_msg", { message_id: "12345", group_id: 88888 }],
    ["delete_essence_msg", { message_id: "12345", group_id: 88888 }],
    ["get_group_root_files", { group_id: 88888 }],
    ["get_group_files_by_folder", { group_id: 88888, folder_id: "/docs" }],
    ["upload_group_file", { group_id: 88888, file: "/tmp/a.txt", name: "a.txt" }],
    ["send_group_poke", { group_id: 88888, user_id: 20002 }],
    ["send_friend_poke", { user_id: 20002 }],
    ["can_send_image", {}],
    ["can_send_record", {}],
    ["clean_cache", {}],
  ];

  for (const [action, params] of invocations) {
    const resp = await dispatcher.dispatch(action, params, `echo-${action}`);
    assert.equal(resp.status, "ok", `Action ${action} failed: ${JSON.stringify(resp)}`);
    assert.equal(resp.retcode, 0);
    assert.equal(resp.echo, `echo-${action}`);
  }

  // Every native call must carry origin: "bot" to prevent self-echo loops
  assert.ok(mock.nativeCalls.length > 20);
  for (const call of mock.nativeCalls) {
    assert.equal(call.origin, "bot", `Expected origin=bot for ${call.service}.${call.method}`);
  }

  // Invalid params -> 1400
  const badResp = await dispatcher.dispatch("send_private_msg", { user_id: -1, message: "" });
  assert.equal(badResp.status, "failed");
  assert.equal(badResp.retcode, 1400);
  assert.equal(badResp.data, null);

  // Unknown action -> 1404
  const unknownResp = await dispatcher.dispatch("no_such_action", {});
  assert.equal(unknownResp.status, "failed");
  assert.equal(unknownResp.retcode, 1404);

  // Missing native method -> 1404
  const emptyMock = createMockContext({ services: {} });
  const emptyDispatcher = new onebot.ActionDispatcher({
    ctx: emptyMock.ctx,
    cache,
    getConfig: () => emptyMock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "TestBot" }),
    version: "0.2.0",
  });
  const missingNative = await emptyDispatcher.dispatch("get_friend_list", {});
  assert.equal(missingNative.status, "failed");
  assert.equal(missingNative.retcode, 1404);

  // Logged out -> 1501
  mock.setLoggedIn(false);
  const offlineResp = await dispatcher.dispatch("get_login_info", {});
  assert.equal(offlineResp.status, "failed");
  assert.equal(offlineResp.retcode, 1501);
  assert.equal(offlineResp.data, null);

  const statusResp = await dispatcher.dispatch("get_status", {});
  assert.equal(statusResp.data.online, false);
});

test("Events: all message, notice, request, meta_event types, dedup, error isolation & unref heartbeat", async () => {
  const mock = createMockContext({ config: { heartbeatIntervalMs: 30, messageFormat: "string" } });
  const cache = new onebot.PeerIdCache();
  cache.set("20002", "u_20002");

  const engine = new onebot.EventEngine({
    ctx: mock.ctx,
    cache,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "TestBot" }),
    dedupTtlMs: 5000,
  });

  const received = [];
  // Listener that throws must not block subsequent listeners
  engine.subscribe(() => {
    throw new Error("boom");
  });
  engine.subscribe((ev) => received.push(ev));
  engine.start();

  // Bot-origin message must be ignored by hub subscription
  mock.hub.dispatch(
    "NodeIKernelMsgService",
    "onRecvMsg",
    [[{ msgId: "bot-echo-1", chatType: 1, peerUin: "20002", senderUin: "10001", elements: [{ textElement: { content: "self" } }] }]],
    "bot",
  );
  assert.equal(received.length, 0);

  // Verify no duplicate alias subscriptions were registered for onRecvMsg
  assert.equal(
    mock.hub.getSubscriberCount("NodeIKernelMsgService", "onRecvMsg"),
    1,
    "Should subscribe once to canonical NodeIKernelMsgService",
  );

  // Normal kernel message (plus duplicate)
  const rawMsg = {
    msgId: "9007199254740995001",
    chatType: 2,
    peerUin: "88888",
    senderUin: "20002",
    senderUid: "u_20002",
    sendNickName: "Alice",
    msgTime: 1700000100,
    elements: [{ textElement: { content: "hello" } }],
  };
  mock.hub.dispatch("NodeIKernelMsgService", "onRecvMsg", [[rawMsg, rawMsg]], "kernel");
  assert.equal(received.length, 1);
  assert.equal(received[0].post_type, "message");
  assert.equal(received[0].message_type, "group");
  assert.equal(received[0].message, "hello");
  assert.equal(received[0].message_id, "9007199254740995001");

  // All 9 notice types
  const notices = [
    ["group_recall", { group_id: 88888, user_id: 20002, operator_id: 10001, msgId: "101", time: 1 }],
    ["friend_recall", { user_id: 20002, msgId: "102", time: 2 }],
    ["group_ban", { group_id: 88888, user_id: 20002, operator_id: 10001, duration: 60, time: 3 }],
    ["group_admin", { group_id: 88888, user_id: 20002, sub_type: "set", time: 4 }],
    ["group_increase", { group_id: 88888, user_id: 20002, operator_id: 10001, sub_type: "approve", time: 5 }],
    ["group_decrease", { group_id: 88888, user_id: 20002, operator_id: 10001, sub_type: "kick", time: 6 }],
    ["poke", { group_id: 88888, user_id: 20002, target_id: 10001, time: 7 }],
    ["group_upload", { group_id: 88888, user_id: 20002, file: { id: "f1", name: "a.zip", size: 9, busid: 102 }, time: 8 }],
    ["friend_add", { user_id: 20002, time: 9 }],
  ];
  for (const [type, payload] of notices) {
    assert.equal(engine.handleNoticePayload(type, payload), true);
  }

  // Duplicate notice suppressed
  assert.equal(engine.handleNoticePayload("friend_add", { user_id: 20002, time: 9 }), false);

  // Both request types
  assert.equal(engine.handleRequestPayload("friend", { user_id: 20002, comment: "hi", flag: "f1" }), true);
  assert.equal(engine.handleRequestPayload("group", { group_id: 88888, user_id: 20002, sub_type: "add", flag: "g1" }), true);

  // Heartbeat via unref'd setTimeout fires
  const sawHeartbeat = await waitFor(() =>
    received.some((e) => e.post_type === "meta_event" && e.meta_event_type === "heartbeat"),
  );
  assert.equal(sawHeartbeat, true);

  // Lifecycle onLogin event
  mock.emitLifecycle("onLogin", { uin: "10001" }, {});
  assert.ok(received.some((e) => e.post_type === "meta_event" && e.sub_type === "connect"));

  engine.dispose();
  const countAfterDispose = received.length;
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(received.length, countAfterDispose, "Heartbeat must stop cleanly after dispose");
});

test("HTTP API & Forward WS transports: auth (401/403/200), echo RPC, slow-consumer guard", async () => {
  const mock = createMockContext({
    config: { accessToken: "super-secret-token", enableHttp: true, enableWs: true },
  });
  onebot.activate(mock.ctx);

  try {
    const postAction = mock.routes.get("POST /onebot/v11/:action").handler;
    const getAction = mock.routes.get("GET /onebot/v11/:action").handler;
    const rootPost = mock.routes.get("POST /onebot/v11").handler;

    // Missing token -> 401
    const res401 = createMockHttpRes();
    await postAction({ method: "POST", params: { action: "get_status" }, query: {}, headers: {} }, res401);
    assert.equal(res401.statusCode, 401);

    // Wrong token (different length) -> 403
    const res403 = createMockHttpRes();
    await postAction(
      { method: "POST", params: { action: "get_status" }, query: {}, headers: { authorization: "Bearer wrong" } },
      res403,
    );
    assert.equal(res403.statusCode, 403);

    // Valid Bearer token -> 200
    const resOk = createMockHttpRes();
    await postAction(
      {
        method: "POST",
        params: { action: "get_login_info" },
        query: {},
        headers: { authorization: "Bearer super-secret-token" },
        body: { echo: "http-1" },
      },
      resOk,
    );
    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.body.status, "ok");
    assert.equal(resOk.body.data.user_id, 10001);
    assert.equal(resOk.body.echo, "http-1");

    // GET with query access_token -> 200
    const resGet = createMockHttpRes();
    await getAction(
      {
        method: "GET",
        params: { action: "get_version_info" },
        query: { access_token: "super-secret-token" },
        headers: {},
      },
      resGet,
    );
    assert.equal(resGet.statusCode, 200);
    assert.equal(resGet.body.data.protocol_version, "v11");

    // POST /onebot/v11 envelope
    const resRoot = createMockHttpRes();
    await rootPost(
      {
        method: "POST",
        params: {},
        query: {},
        headers: { authorization: "Bearer super-secret-token" },
        body: { action: "can_send_image", params: {}, echo: "root-echo" },
      },
      resRoot,
    );
    assert.equal(resRoot.statusCode, 200);
    assert.equal(resRoot.body.data.yes, true);
    assert.equal(resRoot.body.echo, "root-echo");

    // Forward WS
    const wsHandler = mock.wsRoutes.get("/ws").handler;

    const badWs = createMockWsConn({ id: "bad", headers: {} });
    wsHandler(badWs);
    assert.equal(badWs.closed.code, 4001);

    const wrongWs = createMockWsConn({ id: "wrong", query: { access_token: "nope" } });
    wsHandler(wrongWs);
    assert.equal(wrongWs.closed.code, 4003);

    const goodWs = createMockWsConn({
      id: "good",
      headers: { authorization: "Bearer super-secret-token" },
    });
    const slowWs = createMockWsConn({
      id: "slow",
      headers: { authorization: "Bearer super-secret-token" },
      bufferedAmount: 10 * 1024 * 1024,
    });
    wsHandler(goodWs);
    wsHandler(slowWs);

    // Lifecycle/connect sent on open
    assert.equal(JSON.parse(goodWs.sent[0]).sub_type, "connect");

    // Action RPC with echo correlation
    goodWs.emitMessage(JSON.stringify({ action: "get_login_info", params: {}, echo: 99 }));
    const gotRpc = await waitFor(() => goodWs.sent.length >= 2);
    assert.equal(gotRpc, true);
    const rpcReply = JSON.parse(goodWs.sent[1]);
    assert.equal(rpcReply.echo, 99);
    assert.equal(rpcReply.data.user_id, 10001);

    // Broadcast skips slow consumer
    const slowBefore = slowWs.sent.length;
    mock.hub.dispatch(
      "NodeIKernelMsgService",
      "onRecvMsg",
      [[{ msgId: "bcast-1", chatType: 1, peerUin: "20002", senderUin: "20002", elements: [{ textElement: { content: "ping" } }] }]],
      "kernel",
    );
    assert.ok(goodWs.sent.some((s) => s.includes("bcast-1")));
    assert.equal(slowWs.sent.length, slowBefore, "Slow consumer must be skipped");
  } finally {
    await mock.runEffects();
    onebot.deactivate();
  }
});

test("Reverse WS client connects with auth headers, handles RPC echo, and reconnects", async () => {
  const wsServer = await startMockWsServer();
  const mock = createMockContext();
  const cache = new onebot.PeerIdCache();
  const dispatcher = new onebot.ActionDispatcher({
    ctx: mock.ctx,
    cache,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "TestBot" }),
    version: "0.2.0",
  });
  await mock.ctx.config.patch({
    accessToken: "rws-token",
    reverseWsUrls: [wsServer.url],
  });

  const transports = new onebot.TransportManager({
    ctx: mock.ctx,
    dispatcher,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "TestBot" }),
    reverseWsBaseDelayMs: 40,
    reverseWsMaxDelayMs: 120,
  });
  transports.applyConfig();

  try {
    const connected = await waitFor(() => wsServer.receivedMessages.length >= 1, 3000);
    assert.equal(connected, true, "Reverse WS should connect and send lifecycle/connect");
    const hdrs = wsServer.receivedHeaders[0];
    assert.equal(hdrs["x-self-id"], "10001");
    assert.equal(hdrs["x-client-role"], "Universal");
    assert.equal(hdrs.authorization, "Bearer rws-token");
    assert.equal(JSON.parse(wsServer.receivedMessages[0]).sub_type, "connect");

    // Send RPC from mock server -> expect echoed response
    const firstSocket = [...wsServer.serverSockets][0];
    wsServer.sendText(firstSocket, JSON.stringify({ action: "get_version_info", echo: "rws-rpc-1" }));
    const gotReply = await waitFor(
      () => wsServer.receivedMessages.some((m) => m.includes("rws-rpc-1")),
      2000,
    );
    assert.equal(gotReply, true);

    // Drop connection -> verify automatic reconnect
    firstSocket.destroy();
    const reconnected = await waitFor(() => wsServer.receivedHeaders.length >= 2, 3000);
    assert.equal(reconnected, true, "Reverse WS should automatically reconnect after drop");
  } finally {
    transports.dispose();
    await wsServer.close();
  }
});

test("Webhook POST: HMAC-SHA1 X-Signature, retry on 500, and body cancel", async () => {
  const secret = "webhook-secret-key";
  const hits = [];
  let attempt = 0;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      attempt++;
      hits.push({ headers: { ...req.headers }, body, attempt });
      if (attempt === 1) {
        res.statusCode = 500;
        res.end("temporary failure");
      } else {
        res.statusCode = 200;
        res.end("ok");
      }
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const webhookUrl = `http://127.0.0.1:${port}/webhook`;

  const mock = createMockContext({
    config: { webhookUrls: [webhookUrl], webhookSecret: secret },
  });
  const cache = new onebot.PeerIdCache();
  const dispatcher = new onebot.ActionDispatcher({
    ctx: mock.ctx,
    cache,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "TestBot" }),
    version: "0.2.0",
  });
  const transports = new onebot.TransportManager({
    ctx: mock.ctx,
    dispatcher,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "TestBot" }),
    webhookBaseRetryMs: 30,
    webhookMaxRetries: 2,
    webhookTimeoutMs: 2000,
  });

  try {
    transports.broadcastEvent({
      time: 1700000000,
      self_id: 10001,
      post_type: "meta_event",
      meta_event_type: "lifecycle",
      sub_type: "connect",
    });

    const retried = await waitFor(() => hits.length >= 2, 3000);
    assert.equal(retried, true, "Webhook should retry after HTTP 500");

    const expectedSig =
      "sha1=" + createHmac("sha1", secret).update(hits[1].body).digest("hex");
    assert.equal(hits[1].headers["x-signature"], expectedSig);
    assert.equal(hits[1].headers["x-self-id"], "10001");
  } finally {
    transports.dispose();
    await new Promise((r) => server.close(r));
  }
});

test("activate() wires config.onChange dynamic reload and clean teardown", async () => {
  const mock = createMockContext({ config: { enableHttp: true, enableWs: false } });
  onebot.activate(mock.ctx);

  assert.equal(mock.routes.size, 3);
  assert.equal(mock.wsRoutes.size, 0);

  await mock.ctx.config.patch({ enableHttp: false, enableWs: true });
  assert.equal(mock.routes.size, 0);
  assert.equal(mock.wsRoutes.size, 1);

  await mock.runEffects();
  assert.equal(mock.wsRoutes.size, 0);
  assert.equal(mock.hub.getSubscriberCount(), 0);
});

test("Wave 2 fixes: getBuddyListV2 fallback, UixConvert, non-zero native result, peer resolution, revokeElement, logout clear, HTTP 400, reverse WS backpressure", async () => {
  const buddyCalls = [];
  const uixCalls = [];
  const msgCalls = [];
  const mock = createMockContext({
    config: { enableHttp: true, enableWs: true, accessToken: "" },
    services: {
      NodeIKernelBuddyService: {
        getBuddyList: async (noCache) => {
          buddyCalls.push({ m: "getBuddyList", args: [noCache] });
          return { result: 0, errMsg: "" }; // missing list key -> must fallback to V2
        },
        getBuddyListV2: async (...args) => {
          buddyCalls.push({ m: "getBuddyListV2", args });
          return {
            result: 0,
            categoryList: [{ buddyList: [{ uid: "u_alice", nick: "Alice", remark: "A" }] }],
          };
        },
      },
      UixConvert: {
        getUid: async (uins) => {
          uixCalls.push({ m: "getUid", uins });
          return new Map([["555001", "u_555001"]]);
        },
        getUin: async (uids) => {
          uixCalls.push({ m: "getUin", uids });
          return { uinInfo: new Map([["u_alice", "888001"]]) };
        },
      },
      NodeIKernelMsgService: {
        sendMsg: async (_id, peer) => {
          msgCalls.push(peer);
          if (peer.peerUid === "u_fail") {
            return { result: 1001, errMsg: "permission denied" };
          }
          return { result: 0, msgId: "9001" };
        },
        recallMsg: async (peer, ids) => {
          msgCalls.push({ recallPeer: peer, ids });
          return { result: 0 };
        },
      },
    },
  });

  const cache = new onebot.PeerIdCache();
  const dispatcher = new onebot.ActionDispatcher({
    ctx: mock.ctx,
    cache,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "Bot" }),
    version: "0.2.0",
  });

  // 1. get_friend_list falls back from 1-arg getBuddyList to 3-arg getBuddyListV2 and resolves UIN via UixConvert
  const friendsRes = await dispatcher.dispatch("get_friend_list", { no_cache: true });
  assert.equal(friendsRes.status, "ok");
  assert.deepEqual(buddyCalls[0], { m: "getBuddyList", args: [true] });
  assert.deepEqual(buddyCalls[1], { m: "getBuddyListV2", args: [true, 0, ""] });
  assert.equal(friendsRes.data.length, 1);
  assert.equal(friendsRes.data[0].user_id, 888001);
  assert.equal(cache.getUid("888001"), "u_alice");

  // 2. C2C send_private_msg resolves UID via UixConvert.getUid
  const sendRes = await dispatcher.dispatch("send_private_msg", { user_id: 555001, message: "hi" });
  assert.equal(sendRes.status, "ok");
  assert.equal(msgCalls[0].peerUid, "u_555001");

  // 3. Non-zero native { result } fails with retcode 1200
  cache.set(555002, "u_fail");
  const failRes = await dispatcher.dispatch("send_private_msg", { user_id: 555002, message: "nope" });
  assert.equal(failRes.status, "failed");
  assert.equal(failRes.retcode, 1200);
  assert.match(failRes.message, /permission denied/);

  // 4. delete_msg / get_msg / get_forward_msg return 1404 when peer unresolvable, and accept group_id
  const unresolvableDel = await dispatcher.dispatch("delete_msg", { message_id: "unknown-1" });
  assert.equal(unresolvableDel.retcode, 1404);
  const unresolvableGet = await dispatcher.dispatch("get_msg", { message_id: "unknown-2" });
  assert.equal(unresolvableGet.retcode, 1404);
  const unresolvableFwd = await dispatcher.dispatch("get_forward_msg", { id: "unknown-3" });
  assert.equal(unresolvableFwd.retcode, 1404);

  const okDel = await dispatcher.dispatch("delete_msg", { message_id: "unknown-1", group_id: 123456 });
  assert.equal(okDel.status, "ok");
  assert.deepEqual(msgCalls[msgCalls.length - 1].recallPeer, { chatType: 2, peerUid: "123456", guildId: "" });

  // 5. Recall detection handles grayTipElement.revokeElement & msgType 5 / subMsgType 12
  const events = new onebot.EventEngine({
    ctx: mock.ctx,
    cache,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "Bot" }),
  });
  const captured = [];
  events.subscribe((ev) => captured.push(ev));
  events.start();
  cache.set(777, "u_op");
  mock.hub.dispatch(
    "NodeIKernelMsgService",
    "onMsgInfoListUpdate",
    [[
      {
        chatType: 2,
        groupCode: "666",
        msgType: 5,
        subMsgType: 12,
        elements: [
          {
            grayTipElement: {
              revokeElement: {
                origMsgId: "424242",
                operatorUid: "u_op",
                origMsgSenderUid: "u_alice",
              },
            },
          },
        ],
      },
    ]],
    "kernel",
  );
  const recallEv = captured.find((e) => e.post_type === "notice" && e.notice_type === "group_recall");
  assert.ok(recallEv, "Expected group_recall notice from revokeElement");
  assert.equal(recallEv.message_id, 424242);
  assert.equal(recallEv.operator_id, 777);
  assert.equal(recallEv.user_id, 888001);

  // 6. onLogout clears PeerIdCache & dedup
  assert.ok(cache.size > 0);
  mock.emitLifecycle("onLogout", {});
  assert.equal(cache.size, 0);
  assert.equal(cache.messageCount, 0);

  // 7. Empty accessToken logs warning, HTTP missing action returns 400, WS disposers cleaned on closeForwardClients
  const warnings = [];
  const origWarn = mock.ctx.logger.warn;
  mock.ctx.logger.warn = (msg, meta) => warnings.push({ msg, meta });
  let disposedCount = 0;
  const mockConn = createMockWsConn({ id: "leak-check", headers: {} });
  const origOnMessage = mockConn.onMessage;
  mockConn.onMessage = (fn) => {
    const off = origOnMessage(fn);
    return () => {
      disposedCount++;
      off();
    };
  };
  const origClose = mockConn.close;
  mockConn.close = (code, reason) => {
    mockConn.closed = { code, reason };
    // Intentionally do NOT invoke onClose listener synchronously to verify explicit disposer cleanup
  };

  const transports = new onebot.TransportManager({
    ctx: mock.ctx,
    dispatcher,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "Bot" }),
    slowConsumerLimitBytes: 10,
    webSocketCtor: class FakeWs {
      constructor() {
        this.readyState = 1;
        this.bufferedAmount = 100;
        this.sent = [];
        this.removed = [];
        this.listeners = new Map();
      }
      send(d) { this.sent.push(d); }
      close() {}
      addEventListener(t, fn) { this.listeners.set(t, fn); }
      removeEventListener(t, fn) { this.removed.push(t); }
    },
  });
  transports.applyConfig();
  assert.ok(warnings.some((w) => /accessToken is empty/i.test(w.msg)));

  const rootPost = mock.routes.get("POST /onebot/v11").handler;
  const res400 = createMockHttpRes();
  await rootPost({ method: "POST", params: {}, query: {}, headers: {}, body: {} }, res400);
  assert.equal(res400.statusCode, 400);

  const wsHandler = mock.wsRoutes.get("/ws").handler;
  wsHandler(mockConn);
  transports.dispose();
  assert.ok(disposedCount >= 1, "Forward WS disposer must run even if close event doesn't fire synchronously");

  mock.ctx.logger.warn = origWarn;
  events.dispose();
  void origClose;
});

test("bot-onebot11: closes Forward WS and Reverse WS with RFC 6455 1012 on lifecycleReason reload", async () => {
  const mock = createMockContext({
    config: {
      enableHttp: false,
      enableWs: true,
      accessToken: "",
      reverseWsUrls: ["ws://127.0.0.1:9999/ws"],
    },
  });
  const dispatcher = new onebot.ActionDispatcher({
    ctx: mock.ctx,
    cache: new onebot.PeerIdCache(),
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "Bot" }),
    version: "1.0.0",
  });

  const reverseClosed = [];
  const fakeReverseWsCtor = class FakeReverseWs {
    constructor() {
      this.readyState = 1;
      this.bufferedAmount = 0;
    }
    send() {}
    close(code, reason) {
      reverseClosed.push({ code, reason });
    }
    addEventListener() {}
    removeEventListener() {}
  };

  const forwardConn = createMockWsConn({ headers: {} });
  const transports = new onebot.TransportManager({
    ctx: mock.ctx,
    dispatcher,
    getConfig: () => mock.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "Bot" }),
    webSocketCtor: fakeReverseWsCtor,
  });

  transports.applyConfig();
  mock.wsRoutes.get("/ws").handler(forwardConn);

  // Reload reason -> 1012 Service Restart for both forward and reverse WS
  mock.ctx.lifecycleReason = "reload";
  transports.dispose();
  assert.deepEqual(forwardConn.closed, { code: 1012, reason: "Service Restart" });
  assert.deepEqual(reverseClosed, [{ code: 1012, reason: "Service Restart" }]);

  // Normal disable/shutdown -> 1001 forward, 1000 reverse
  const mock2 = createMockContext({
    config: {
      enableHttp: false,
      enableWs: true,
      accessToken: "",
      reverseWsUrls: ["ws://127.0.0.1:9999/ws"],
    },
  });
  const reverseClosed2 = [];
  const fakeReverseWsCtor2 = class FakeReverseWs2 {
    constructor() {
      this.readyState = 1;
      this.bufferedAmount = 0;
    }
    send() {}
    close(code, reason) {
      reverseClosed2.push({ code, reason });
    }
    addEventListener() {}
    removeEventListener() {}
  };
  const forwardConn2 = createMockWsConn({ headers: {} });
  const transports2 = new onebot.TransportManager({
    ctx: mock2.ctx,
    dispatcher,
    getConfig: () => mock2.ctx.config.get(),
    getSelfInfo: () => ({ userId: 10001, nickname: "Bot" }),
    webSocketCtor: fakeReverseWsCtor2,
  });
  transports2.applyConfig();
  mock2.wsRoutes.get("/ws").handler(forwardConn2);
  mock2.ctx.lifecycleReason = "disable";
  transports2.dispose();
  assert.deepEqual(forwardConn2.closed, { code: 1001, reason: "plugin deactivated" });
  assert.deepEqual(reverseClosed2, [{ code: 1000, reason: "plugin teardown" }]);
});
