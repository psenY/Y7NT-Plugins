import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = resolve(__dirname, "..");
const SRC_DIR = join(PLUGIN_DIR, "src");

let tempBuildDir;
let cacheMod;
let interceptorMod;
let mainMod;
let rendererMod;

async function compileModule(srcName, outName, platform, format) {
  const outFile = join(tempBuildDir, outName);
  await esbuild({
    entryPoints: [join(SRC_DIR, srcName)],
    outfile: outFile,
    bundle: true,
    platform,
    target: platform === "browser" ? "es2023" : "node22",
    format,
    external: ["electron"],
    logLevel: "silent",
  });
  return import(pathToFileURL(outFile).href);
}

before(async () => {
  tempBuildDir = mkdtempSync(join(tmpdir(), "y7nt-anti-recall-test-"));
  [cacheMod, interceptorMod, mainMod, rendererMod] = await Promise.all([
    compileModule("cache.ts", "cache.mjs", "node", "esm"),
    compileModule("interceptor.ts", "interceptor.mjs", "node", "esm"),
    compileModule("main.ts", "main.mjs", "node", "esm"),
    compileModule("renderer.ts", "renderer.mjs", "browser", "esm"),
  ]);
});

after(() => {
  if (tempBuildDir) {
    rmSync(tempBuildDir, { recursive: true, force: true });
  }
});

/**
 * Minimal pure-JS DOM stub for testing XSS-safety (`textContent` only)
 * and `Esc` modal closing without a browser engine.
 */
function createMockDocument() {
  const byId = new Map();
  const docListeners = new Map();

  function makeNode(tagName) {
    const children = [];
    const attrs = new Map();
    const listeners = new Map();
    let idVal = "";
    let textVal = "";

    const node = {
      tagName: tagName.toUpperCase(),
      parentNode: null,
      className: "",
      type: "",
      value: "",
      children,
      get firstChild() {
        return children[0] ?? null;
      },
      get id() {
        return idVal;
      },
      set id(v) {
        if (idVal) byId.delete(idVal);
        idVal = String(v);
        if (idVal) byId.set(idVal, node);
      },
      get textContent() {
        return textVal;
      },
      set textContent(v) {
        textVal = String(v);
      },
      get innerHTML() {
        throw new Error("innerHTML access is strictly forbidden in anti-recall renderer");
      },
      set innerHTML(_v) {
        throw new Error("innerHTML assignment is strictly forbidden in anti-recall renderer");
      },
      setAttribute(name, val) {
        attrs.set(name, String(val));
        if (name === "id") node.id = String(val);
      },
      getAttribute(name) {
        return attrs.get(name) ?? null;
      },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
          if (child.id && byId.get(child.id) === child) {
            byId.delete(child.id);
          }
        }
        return child;
      },
      addEventListener(type, fn) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(event) {
        const ev = { target: node, ...event };
        for (const fn of [...(listeners.get(event.type) ?? [])]) {
          fn(ev);
        }
      },
      listenerCount(type) {
        return listeners.get(type)?.size ?? 0;
      },
    };
    return node;
  }

  const head = makeNode("head");
  const body = makeNode("body");
  const documentElement = makeNode("html");
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  return {
    head,
    body,
    documentElement,
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => byId.get(id) ?? null,
    addEventListener(type, fn) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(docListeners.get(event.type) ?? [])]) {
        fn(event);
      }
    },
    listenerCount(type) {
      return docListeners.get(type)?.size ?? 0;
    },
  };
}

function collectTextContents(node, out = []) {
  if (node.textContent) out.push(node.textContent);
  for (const child of node.children ?? []) {
    collectTextContents(child, out);
  }
  return out;
}

function createMockContext(initialConfig = {}, dataDir) {
  let currentConfig = { ...initialConfig };
  const configListeners = new Set();
  const effectDisposers = [];
  const registeredTransforms = [];
  const registeredObservers = [];
  const registeredPreloads = [];
  const services = new Map();
  const sentMessages = [];

  const mockWindow = {
    id: 1,
    webContentsId: 101,
    role: "main",
    url: "app://./index.html",
    title: "QQ",
    createdAt: Date.now(),
    isDestroyed: () => false,
    isVisible: () => true,
    send: (channel, payload) => {
      sentMessages.push({ channel, payload });
    },
  };

  const ctx = {
    manifest: JSON.parse(readFileSync(join(PLUGIN_DIR, "manifest.json"), "utf8")),
    mode: "gui",
    paths: {
      pluginDir: PLUGIN_DIR,
      dataDir,
      configDir: dataDir,
      cacheDir: dataDir,
      logsDir: dataDir,
      accountsDir: dataDir,
    },
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      child: () => ctx.logger,
      recent: () => [],
    },
    config: {
      get: () => ({ ...currentConfig }),
      set: async (next) => {
        const prev = currentConfig;
        currentConfig = { ...next };
        for (const fn of [...configListeners]) fn({ ...currentConfig }, { ...prev });
      },
      patch: async (partial) => {
        const prev = currentConfig;
        currentConfig = { ...currentConfig, ...partial };
        for (const fn of [...configListeners]) fn({ ...currentConfig }, { ...prev });
        return { ...currentConfig };
      },
      onChange: (handler) => {
        configListeners.add(handler);
        return () => configListeners.delete(handler);
      },
    },
    services: {
      register: (id, impl) => {
        services.set(id, impl);
        return () => {
          if (services.get(id) === impl) services.delete(id);
        };
      },
      get: (id) => services.get(id),
      has: (id) => services.has(id),
      list: () => [...services.keys()],
    },
    electron: {
      preloads: {
        register: (entry) => {
          registeredPreloads.push(entry);
          return () => {
            const idx = registeredPreloads.indexOf(entry);
            if (idx >= 0) registeredPreloads.splice(idx, 1);
          };
        },
        list: () => [...registeredPreloads],
        unregister: () => false,
        sync: () => {},
      },
      ipc: {
        observe: (channel, handler, options) => {
          const rec = { channel, handler, options };
          registeredObservers.push(rec);
          return () => {
            const idx = registeredObservers.indexOf(rec);
            if (idx >= 0) registeredObservers.splice(idx, 1);
          };
        },
        transform: (channel, handler, options) => {
          const rec = { channel, handler, options };
          registeredTransforms.push(rec);
          return () => {
            const idx = registeredTransforms.indexOf(rec);
            if (idx >= 0) registeredTransforms.splice(idx, 1);
          };
        },
        emit: async (packet) => {
          for (const rec of [...registeredTransforms]) {
            if (rec.channel !== packet.channel) continue;
            if (rec.options?.direction && rec.options.direction !== packet.direction) continue;
            const res = await rec.handler(packet);
            if (res.action !== "pass") return res;
          }
          return { action: "pass" };
        },
      },
      registerScheme: () => () => {},
      listSchemes: () => [],
      listWindows: () => [mockWindow],
      getWindowsByRole: () => [mockWindow],
      onWindowCreated: () => () => {},
      onWindowDestroyed: () => () => {},
      registerSettingsPage: () => () => {},
    },
    native: {
      wrapper: undefined,
      engine: undefined,
      session: undefined,
      currentAccount: undefined,
      hub: {
        subscribe: () => () => {},
        subscribeService: () => () => {},
        dispatch: () => {},
        getSubscriberCount: () => 0,
        dispose: () => {},
      },
      getService: () => undefined,
      onLifecycle: () => () => {},
      isLoggedIn: () => false,
      listServices: () => [],
    },
    router: {
      authBasePath: "",
      publicBasePath: "",
      pageBasePath: "",
      get: () => () => {},
      post: () => () => {},
      put: () => () => {},
      patch: () => () => {},
      delete: () => () => {},
      route: () => () => {},
      ws: () => () => {},
      static: () => () => {},
    },
    isolate: () => {
      throw new Error("isolate not expected");
    },
    effect: (dispose) => {
      effectDisposers.push(dispose);
      return dispose;
    },
    getMetrics: () => ({
      pluginId: "y7nt-anti-recall",
      invocations: 0,
      errors: 0,
      timeouts: 0,
      consecutiveErrors: 0,
      circuitOpen: false,
      lastDurationMs: 0,
      maxDurationMs: 0,
      avgDurationMs: 0,
    }),
  };

  const disposeAllEffects = () => {
    for (let i = effectDisposers.length - 1; i >= 0; i--) {
      effectDisposers[i]?.();
    }
    effectDisposers.length = 0;
  };

  return {
    ctx,
    registeredTransforms,
    registeredObservers,
    registeredPreloads,
    services,
    sentMessages,
    disposeAllEffects,
  };
}

describe("y7nt-anti-recall manifest & static guardrails", () => {
  it("declares valid Manifest vNext metadata and configSchema", () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, "manifest.json"), "utf8"));
    assert.equal(manifest.manifestVersion, 2);
    assert.equal(manifest.id, "y7nt-anti-recall");
    assert.equal(manifest.name, "防撤回");
    assert.equal(manifest.version, "1.1.0");
    assert.equal(manifest.license, "MIT");
    assert.equal(manifest.securityProfile, "safe");
    assert.equal(manifest.category, "privacy");
    assert.deepEqual(manifest.replaces, ["anti_recall"]);
    assert.deepEqual(manifest.mode, ["gui"]);
    assert.deepEqual(manifest.platforms, ["win32", "linux", "darwin"]);
    assert.deepEqual(manifest.entry, {
      main: "./dist/main.cjs",
      renderer: "./dist/renderer.mjs",
    });
    assert.equal(existsSync(join(SRC_DIR, "preload.ts")), false);
    assert.deepEqual(manifest.ipcChannels, {
      invoke: [
        "y7nt:anti-recall:get-state",
        "y7nt:anti-recall:get-history",
        "y7nt:anti-recall:clear-history",
      ],
      events: [
        "y7nt:anti-recall:recalled",
        "y7nt:anti-recall:state",
      ],
    });
    assert.deepEqual(manifest.permissions, [
      "ipc:observe",
      "ipc:transform",
      "fs:plugin-data",
    ]);

    const schema = manifest.configSchema;
    assert.equal(schema.enabled.default, true);
    assert.equal(schema.maxCachedMessages.default, 2000);
    assert.equal(schema.maxCachedMessages.minimum, 100);
    assert.equal(schema.maxCachedMessages.maximum, 20000);
    assert.equal(schema.retentionHours.default, 72);
    assert.equal(schema.retentionHours.minimum, 1);
    assert.equal(schema.retentionHours.maximum, 720);
    assert.equal(schema.persistLocally.default, false);
    assert.equal(schema.excludedPeers.default, "");
    assert.equal(schema.badgeText.default, "已撤回");
  });

  it("contains zero forbidden APIs, wildcards, innerHTML, any, or @ts-ignore in src/", () => {
    const stripComments = (source) =>
      source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "");
    const files = readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    assert.ok(files.length >= 5);
    for (const file of files) {
      const text = stripComments(readFileSync(join(SRC_DIR, file), "utf8"));
      assert.equal(/\bsendSync\b/.test(text), false, `${file} must not use sendSync`);
      assert.equal(/\bsetInterval\s*\(/.test(text), false, `${file} must not use setInterval(`);
      assert.equal(/\bXMLHttpRequest\b/.test(text), false, `${file} must not use XMLHttpRequest`);
      assert.equal(/\binnerHTML\b/.test(text), false, `${file} must not use innerHTML`);
      assert.equal(/\bouterHTML\b/.test(text), false, `${file} must not use outerHTML`);
      assert.equal(/@ts-ignore\b/.test(text), false, `${file} must not use @ts-ignore`);
      assert.equal(/:\s*any\b/.test(text), false, `${file} must not use explicit any`);
      assert.equal(/["']\*["']/.test(text), false, `${file} must not use "*" wildcard`);
    }
  });
});

describe("AntiRecallCache LRU, TTL, exclusions, search, and persistence", () => {
  it("enforces bounded O(1) LRU eviction cap and promotes accessed entries", () => {
    let clock = 1_000_000;
    const cache = new cacheMod.AntiRecallCache({
      maxEntries: 3,
      retentionHours: 24,
      now: () => clock,
    });

    const makeMsg = (id) => ({
      msgId: id,
      msgSeq: id,
      peerUid: "u_peer_1",
      peerAliases: [],
      chatType: 1,
      senderUid: "u_sender",
      senderName: "Alice",
      preview: `msg-${id}`,
      msgTimeMs: clock,
      cachedAtMs: clock,
      recalled: false,
    });

    assert.equal(cache.cacheMessage(makeMsg("1")), true);
    assert.equal(cache.cacheMessage(makeMsg("2")), true);
    assert.equal(cache.cacheMessage(makeMsg("3")), true);
    assert.equal(cache.getCacheSize(), 3);

    // Promote "1" to MRU so "2" becomes the LRU entry
    assert.equal(cache.getMessage("1")?.preview, "msg-1");

    assert.equal(cache.cacheMessage(makeMsg("4")), true);
    assert.equal(cache.getCacheSize(), 3);
    assert.equal(cache.getMessage("2"), undefined, "LRU entry '2' must be evicted");
    assert.equal(cache.getMessage("1")?.preview, "msg-1");
    assert.equal(cache.getMessage("3")?.preview, "msg-3");
    assert.equal(cache.getMessage("4")?.preview, "msg-4");
  });

  it("prunes expired messages and recall records lazily on write and read", () => {
    let clock = 10_000_000;
    const hourMs = 3600 * 1000;
    const cache = new cacheMod.AntiRecallCache({
      maxEntries: 100,
      retentionHours: 2,
      now: () => clock,
    });

    cache.cacheMessage({
      msgId: "old-1",
      msgSeq: "1",
      peerUid: "p1",
      peerAliases: [],
      chatType: 1,
      senderUid: "s1",
      senderName: "Alice",
      preview: "old message",
      msgTimeMs: clock,
      cachedAtMs: clock,
      recalled: false,
    });
    cache.recordRecall({
      msgId: "old-1",
      peerUid: "p1",
      chatType: 1,
      senderUid: "s1",
      senderName: "Alice",
      operatorUid: "s1",
      operatorName: "Alice",
      originalPreview: "old message",
      msgTimeMs: clock,
      badgeText: "已撤回",
    });

    // Advance past 2h TTL
    clock += 2 * hourMs + 1000;

    // Writing a fresh message must prune expired entries
    cache.cacheMessage({
      msgId: "fresh-1",
      msgSeq: "2",
      peerUid: "p1",
      peerAliases: [],
      chatType: 1,
      senderUid: "s1",
      senderName: "Alice",
      preview: "fresh message",
      msgTimeMs: clock,
      cachedAtMs: clock,
      recalled: false,
    });

    assert.equal(cache.getMessage("old-1"), undefined);
    assert.equal(cache.getCacheSize(), 1);
    assert.equal(cache.getRecallCount(), 0);
    assert.deepEqual(cache.searchRecalls(), []);
  });

  it("honors excludedPeers across caching and recall recording", () => {
    const cache = new cacheMod.AntiRecallCache({
      maxEntries: 100,
      retentionHours: 24,
      excludedPeers: "group_secret,\n 123456789 ; u_private ",
    });

    assert.equal(
      cache.cacheMessage({
        msgId: "ex-1",
        msgSeq: "1",
        peerUid: "group_secret",
        peerAliases: [],
        chatType: 2,
        senderUid: "s1",
        senderName: "Bob",
        preview: "classified",
        msgTimeMs: 1,
        cachedAtMs: 1,
        recalled: false,
      }),
      false,
    );

    assert.equal(
      cache.cacheMessage({
        msgId: "ex-2",
        msgSeq: "2",
        peerUid: "u_other",
        peerAliases: ["123456789"],
        chatType: 2,
        senderUid: "s1",
        senderName: "Bob",
        preview: "alias excluded",
        msgTimeMs: 1,
        cachedAtMs: 1,
        recalled: false,
      }),
      false,
    );

    assert.equal(
      cache.recordRecall({
        msgId: "ex-3",
        peerUid: "u_private",
        chatType: 1,
        senderUid: "u_private",
        senderName: "Carol",
        operatorUid: "u_private",
        operatorName: "Carol",
        originalPreview: "should not be recorded",
        msgTimeMs: 1,
        badgeText: "已撤回",
      }),
      undefined,
    );

    assert.equal(cache.getCacheSize(), 0);
    assert.equal(cache.getRecallCount(), 0);
  });

  it("supports debounced atomic JSON persistence and clearHistory()", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "y7nt-ar-persist-"));
    try {
      const clock = Date.now();
      const cache = new cacheMod.AntiRecallCache({
        dataDir,
        maxEntries: 100,
        retentionHours: 24,
        persistLocally: true,
        debounceMs: 25,
        now: () => clock,
      });

      cache.recordRecall({
        msgId: "p-1",
        peerUid: "group_42",
        chatType: 2,
        senderUid: "u_a",
        senderName: "Alice",
        operatorUid: "u_a",
        operatorName: "Alice",
        originalPreview: "persisted hello world",
        msgTimeMs: clock - 1000,
        recalledAtMs: clock,
        badgeText: "已撤回",
      });

      // Wait for debounced unref'd setTimeout flush
      await new Promise((r) => setTimeout(r, 80));

      const persistPath = cache.getPersistPath();
      assert.ok(persistPath && existsSync(persistPath));
      const filesAfterWrite = readdirSync(dataDir);
      assert.deepEqual(filesAfterWrite, ["recall-history.json"]);

      // Reload into a brand-new cache instance
      const reloaded = new cacheMod.AntiRecallCache({
        dataDir,
        maxEntries: 100,
        retentionHours: 24,
        persistLocally: true,
        debounceMs: 0,
        now: () => clock,
      });
      assert.equal(reloaded.getRecallCount(), 1);
      assert.equal(reloaded.searchRecalls()[0].originalPreview, "persisted hello world");

      // clearHistory removes both in-memory entries and persisted file
      assert.equal(reloaded.clearHistory(), 1);
      assert.equal(reloaded.getRecallCount(), 0);
      assert.equal(existsSync(persistPath), false);

      cache.dispose();
      reloaded.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("does not write anything to disk when persistLocally is false", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "y7nt-ar-memonly-"));
    try {
      const cache = new cacheMod.AntiRecallCache({
        dataDir,
        persistLocally: false,
        debounceMs: 0,
      });
      cache.recordRecall({
        msgId: "m-1",
        peerUid: "u_1",
        chatType: 1,
        senderUid: "u_1",
        senderName: "Alice",
        operatorUid: "u_1",
        operatorName: "Alice",
        originalPreview: "memory only",
        msgTimeMs: Date.now(),
        badgeText: "已撤回",
      });
      cache.dispose();
      assert.deepEqual(readdirSync(dataDir), []);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("filters recall history case-insensitively and orders newest-first", () => {
    const cache = new cacheMod.AntiRecallCache({ maxEntries: 100, retentionHours: 24 });
    const base = Date.now();
    cache.recordRecall({
      msgId: "1",
      peerUid: "g1",
      chatType: 2,
      senderUid: "u1",
      senderName: "Alice",
      operatorUid: "u1",
      operatorName: "Alice",
      originalPreview: "Buy MILK tomorrow",
      msgTimeMs: base - 3000,
      recalledAtMs: base - 3000,
      badgeText: "已撤回",
    });
    cache.recordRecall({
      msgId: "2",
      peerUid: "g2",
      chatType: 2,
      senderUid: "u2",
      senderName: "Bob",
      operatorUid: "admin1",
      operatorName: "AdminOne",
      originalPreview: "meeting notes",
      msgTimeMs: base - 1000,
      recalledAtMs: base - 1000,
      badgeText: "已撤回",
    });
    cache.recordRecall({
      msgId: "3",
      peerUid: "g1",
      chatType: 2,
      senderUid: "u3",
      senderName: "Charlie",
      operatorUid: "u3",
      operatorName: "Charlie",
      originalPreview: "milkshake recipe",
      msgTimeMs: base - 2000,
      recalledAtMs: base - 2000,
      badgeText: "已撤回",
    });

    const milk = cache.searchRecalls({ search: "milk" });
    assert.deepEqual(milk.map((r) => r.msgId), ["3", "1"]);

    const peerG1 = cache.searchRecalls({ peerUid: "g1", limit: 1 });
    assert.deepEqual(peerG1.map((r) => r.msgId), ["3"]);

    const byOperator = cache.searchRecalls({ search: "adminone" });
    assert.deepEqual(byOperator.map((r) => r.msgId), ["2"]);
  });
});

describe("AntiRecallInterceptor inbound handling & outbound pass-through", () => {
  it("caches inbound onRecvMsg, preserves preview on recall, and injects gray badge without mutating input", () => {
    const clock = 1_700_000_000_000;
    const cache = new cacheMod.AntiRecallCache({
      maxEntries: 100,
      retentionHours: 24,
      now: () => clock,
    });
    const events = [];
    const interceptor = new interceptorMod.AntiRecallInterceptor({
      cache,
      getConfig: () => ({
        enabled: true,
        maxCachedMessages: 100,
        retentionHours: 24,
        persistLocally: false,
        excludedPeers: "",
        badgeText: "已撤回",
      }),
      onRecall: (rec) => events.push(rec),
      now: () => clock,
    });

    const inboundRecv = {
      channel: "IPC_DOWN_2",
      direction: "down",
      timestamp: clock,
      args: [
        { type: "request" },
        {
          cmdName: "nodeIKernelMsgListener/onRecvMsg",
          payload: {
            msgList: [
              {
                msgId: "7412345678901234567",
                msgSeq: "99",
                peerUid: "group_100",
                chatType: 2,
                senderUid: "u_alice",
                sendNickName: "Alice",
                msgTime: Math.floor(clock / 1000),
                elements: [
                  { textElement: { content: "秘密消息\u0007!" } },
                  { picElement: { summary: "cat" } },
                ],
              },
            ],
          },
        },
      ],
    };

    const recvRes = interceptor.handlePacket(inboundRecv);
    assert.equal(recvRes.action, "pass");
    assert.equal(cache.getCacheSize(), 1);
    assert.equal(
      cache.getMessage("7412345678901234567").preview,
      "秘密消息! [图片: cat]",
    );

    const originalRecallMsg = {
      msgId: "7412345678901234567",
      peerUid: "group_100",
      chatType: 2,
      senderUid: "u_alice",
      recallTime: String(Math.floor((clock + 5000) / 1000)),
      elements: [
        {
          grayTipElement: {
            revokeElement: {
              operatorUid: "u_alice",
              operatorNick: "Alice",
              origMsgSenderUid: "u_alice",
              origMsgSenderNick: "Alice",
              wording: "Alice撤回了一条消息",
            },
          },
        },
      ],
    };

    const recallPacket = {
      channel: "IPC_DOWN_2",
      direction: "down",
      timestamp: clock + 5000,
      args: [
        { type: "request" },
        {
          cmdName: "nodeIKernelMsgListener/onMsgInfoListUpdate",
          payload: { msgList: [originalRecallMsg] },
        },
      ],
    };

    const recallRes = interceptor.handlePacket(recallPacket);
    assert.equal(recallRes.action, "replace");
    assert.equal(originalRecallMsg.__y7ntAntiRecall, undefined, "input packet must not be mutated");

    const replacedMsg = recallRes.args[1].payload.msgList[0];
    assert.equal(replacedMsg.__y7ntAntiRecall.recalled, true);
    assert.equal(replacedMsg.__y7ntAntiRecall.badgeText, "已撤回");
    assert.equal(
      replacedMsg.__y7ntAntiRecall.originalPreview,
      "秘密消息! [图片: cat]",
    );
    assert.equal(replacedMsg.elements[0].textElement.content, "秘密消息! [图片: cat]");
    assert.equal(events.length, 1);
    assert.equal(events[0].msgId, "7412345678901234567");
  });

  it("never inspects or modifies outbound packets (direction: 'up') or unrelated cmdNames", () => {
    const cache = new cacheMod.AntiRecallCache({ maxEntries: 100, retentionHours: 24 });
    const interceptor = new interceptorMod.AntiRecallInterceptor({
      cache,
      getConfig: () => ({
        enabled: true,
        maxCachedMessages: 100,
        retentionHours: 24,
        persistLocally: false,
        excludedPeers: "",
        badgeText: "已撤回",
      }),
    });

    const outbound = {
      channel: "IPC_DOWN_2",
      direction: "up",
      timestamp: Date.now(),
      args: [
        {},
        {
          cmdName: "nodeIKernelMsgListener/onMsgInfoListUpdate",
          payload: {
            msgList: [{ msgId: "out-1", peerUid: "p1", recalled: true, content: "outbound" }],
          },
        },
      ],
    };
    assert.deepEqual(interceptor.handlePacket(outbound), { action: "pass" });
    assert.equal(cache.getRecallCount(), 0);

    const unrelated = {
      channel: "IPC_DOWN_2",
      direction: "down",
      timestamp: Date.now(),
      args: [
        {},
        {
          cmdName: "nodeIKernelProfileListener/onProfileSimpleChanged",
          payload: { msgList: [{ msgId: "u-1", peerUid: "p1", recalled: true }] },
        },
      ],
    };
    assert.deepEqual(interceptor.handlePacket(unrelated), { action: "pass" });
    assert.equal(cache.getRecallCount(), 0);
  });
});

describe("renderer XSS-safety and Esc modal close", () => {
  it("renders untrusted payloads strictly via textContent and closes cleanly on Escape", () => {
    const doc = createMockDocument();
    let closedCount = 0;
    const xssPayload = `<img src=x onerror="alert(1)"><script>window.pwned=true</script>`;

    const modal = rendererMod.createRecallHistoryModal(doc, {
      records: [
        {
          msgId: "xss-1",
          peerUid: "group_99",
          chatType: 2,
          senderUid: "u_bad",
          senderName: "<b>Attacker</b>",
          operatorUid: "u_bad",
          operatorName: "<b>Attacker</b>",
          originalPreview: xssPayload,
          msgTimeMs: Date.now(),
          recalledAtMs: Date.now(),
          badgeText: "已撤回",
        },
      ],
      onClose: () => {
        closedCount += 1;
      },
    });

    assert.equal(doc.getElementById("y7nt-anti-recall-modal"), modal.element);
    assert.equal(doc.listenerCount("keydown"), 1);

    const allTexts = collectTextContents(modal.element);
    assert.ok(allTexts.includes(xssPayload), "XSS payload must remain literal textContent");
    assert.ok(allTexts.includes("<b>Attacker</b>"), "sender HTML must remain literal textContent");
    assert.ok(allTexts.includes("已撤回"));

    doc.dispatchEvent({ type: "keydown", key: "Escape" });
    assert.equal(closedCount, 1);
    assert.equal(doc.getElementById("y7nt-anti-recall-modal"), null);
    assert.equal(doc.listenerCount("keydown"), 0, "keydown listener must be removed on close");
  });
});

describe("main activate/deactivate lifecycle and preload bridge", () => {
  it("registers targeted inbound transforms only, respects dynamic enable toggle, flushes on deactivate", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "y7nt-ar-life-"));
    try {
      const mock = createMockContext(
        {
          enabled: true,
          maxCachedMessages: 500,
          retentionHours: 24,
          persistLocally: true,
          excludedPeers: "",
          badgeText: "已撤回",
        },
        dataDir,
      );

      mainMod.activate(mock.ctx);

      assert.equal(mock.registeredObservers.length, 0);
      assert.ok(mock.registeredTransforms.length > 0);
      for (const tr of mock.registeredTransforms) {
        assert.notEqual(tr.channel, "*", "must never register wildcard IPC transform");
        assert.equal(tr.options?.direction, "down", "must only listen to inbound direction");
      }

      const svc = mock.services.get("y7nt.anti-recall");
      assert.ok(svc);

      await mock.ctx.electron.ipc.emit({
        channel: "IPC_DOWN_2",
        direction: "down",
        timestamp: Date.now(),
        args: [
          {},
          {
            cmdName: "nodeIKernelMsgListener/onRecvMsg",
            payload: {
              msgList: [
                {
                  msgId: "life-1",
                  peerUid: "p_life",
                  chatType: 1,
                  senderUid: "u_life",
                  sendNickName: "Bob",
                  elements: [{ textElement: { content: "lifecycle test msg" } }],
                },
              ],
            },
          },
        ],
      });

      const emitRecall = await mock.ctx.electron.ipc.emit({
        channel: "IPC_DOWN_2",
        direction: "down",
        timestamp: Date.now(),
        args: [
          {},
          {
            cmdName: "nodeIKernelMsgListener/onMsgInfoListUpdate",
            payload: {
              msgList: [
                {
                  msgId: "life-1",
                  peerUid: "p_life",
                  chatType: 1,
                  senderUid: "u_life",
                  recalled: true,
                },
              ],
            },
          },
        ],
      });

      assert.equal(emitRecall.action, "replace");
      assert.equal(svc.getState().recallCount, 1);
      assert.equal(mock.sentMessages.length, 1);
      assert.equal(mock.sentMessages[0].channel, "y7nt:anti-recall:recalled");

      // Disabling removes all IPC listeners cleanly
      await mock.ctx.config.patch({ enabled: false });
      assert.equal(mock.registeredTransforms.length, 0);

      // Re-enabling re-attaches targeted inbound listeners
      await mock.ctx.config.patch({ enabled: true });
      assert.ok(mock.registeredTransforms.length > 0);

      // Deactivating disposes listeners and flushes pending atomic persistence
      mainMod.deactivate();
      mock.disposeAllEffects();
      assert.equal(mock.registeredTransforms.length, 0);
      assert.equal(mock.services.has("y7nt.anti-recall"), false);
      assert.equal(existsSync(join(dataDir, "recall-history.json")), true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("creates async-only toolkit bridge and cleans up style/globals/listeners on deactivate", async () => {
    const handlers = new Map();
    const toolkit = {
      invoke: async (channel) => {
        if (channel === "y7nt:anti-recall:get-state") return { enabled: true, recallCount: 2 };
        if (channel === "y7nt:anti-recall:get-history") return [];
        if (channel === "y7nt:anti-recall:clear-history") return 2;
        return null;
      },
      on: (channel, fn) => {
        handlers.set(channel, fn);
        return () => {
          if (handlers.get(channel) === fn) handlers.delete(channel);
        };
      },
    };
    const bridge = rendererMod.createBridgeFromToolkit(toolkit);

    assert.deepEqual(await bridge.getState(), { enabled: true, recallCount: 2 });
    assert.deepEqual(await bridge.getHistory(), []);
    assert.equal(await bridge.clearHistory(), 2);

    const received = [];
    const off = bridge.onRecalled((r) => received.push(r));
    handlers.get("y7nt:anti-recall:recalled")?.({ msgId: "1" });
    assert.deepEqual(received, [{ msgId: "1" }]);
    off();
    assert.equal(handlers.has("y7nt:anti-recall:recalled"), false);

    // Verify named activate(toolkit, { signal }) / deactivate() HMR hygiene
    const doc = createMockDocument();
    const fakeWin = {};
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = doc;
    globalThis.window = fakeWin;
    try {
      const ac = new AbortController();
      rendererMod.activate(toolkit, { signal: ac.signal });
      const styleEl = doc.getElementById("y7nt-anti-recall-style");
      assert.ok(styleEl);
      assert.equal(styleEl.getAttribute("data-y7nt-plugin"), "y7nt-anti-recall");
      assert.equal(typeof fakeWin.__y7ntAntiRecallOpenHistory, "function");
      assert.equal(typeof fakeWin.__y7ntAntiRecallCreateBadge, "function");
      assert.equal(handlers.has("y7nt:anti-recall:recalled"), true);

      rendererMod.deactivate();
      assert.equal(doc.getElementById("y7nt-anti-recall-style"), null);
      assert.equal(fakeWin.__y7ntAntiRecallOpenHistory, undefined);
      assert.equal(fakeWin.__y7ntAntiRecallCreateBadge, undefined);
      assert.equal(handlers.has("y7nt:anti-recall:recalled"), false);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it("falls back to origMsgSeq and preserves wording on msgType 5 subMsgType 12 gray-tip recalls", () => {
    const cache = new cacheMod.AntiRecallCache({ maxEntries: 50, retentionHours: 24 });
    cache.cacheMessage({
      msgId: "seq-888",
      msgSeq: "seq-888",
      peerUid: "group_x",
      peerAliases: [],
      chatType: 2,
      senderUid: "u_sender",
      senderName: "Alice",
      preview: "被撤回的原文",
      msgTimeMs: Date.now(),
      cachedAtMs: Date.now(),
      recalled: false,
    });
    const interceptor = new interceptorMod.AntiRecallInterceptor({
      cache,
      getConfig: () => ({
        enabled: true,
        maxCachedMessages: 50,
        retentionHours: 24,
        persistLocally: false,
        excludedPeers: "",
        badgeText: "已撤回",
      }),
    });
    const res = interceptor.handlePacket({
      channel: "IPC_DOWN_2",
      direction: "down",
      timestamp: Date.now(),
      args: [
        {},
        {
          cmdName: "nodeIKernelMsgListener/onRecvMsg",
          payload: { msgList: [] },
        },
      ],
    });
    assert.equal(res.action, "pass");

    const recallRes = interceptor.handlePacket({
      channel: "IPC_DOWN_2",
      direction: "down",
      timestamp: Date.now(),
      args: [
        {},
        {
          cmdName: "nodeIKernelMsgListener/onMsgInfoListUpdate",
          payload: {
            msgList: [
              {
                msgId: "gray-tip-1",
                msgType: 5,
                subMsgType: 12,
                peerUid: "group_x",
                chatType: 2,
                elements: [
                  {
                    grayTipElement: {
                      revokeElement: {
                        origMsgSeq: "seq-888",
                        operatorUid: "u_sender",
                        wording: "Alice撤回了一条消息",
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    });
    assert.equal(recallRes.action, "replace");
    const updatedMsg = recallRes.args[1].payload.msgList[0];
    assert.equal(updatedMsg.__y7ntAntiRecall.originalPreview, "被撤回的原文");
    assert.equal(updatedMsg.elements[0].grayTipElement.revokeElement.wording, "Alice撤回了一条消息（原消息：被撤回的原文）");
  });
});
