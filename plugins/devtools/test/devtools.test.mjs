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
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, describe, it } from "node:test";
import { build as esbuild } from "esbuild";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = resolve(TEST_DIR, "..");
const SRC_DIR = join(PLUGIN_DIR, "src");

let workDir;
let mainMod;
let rendererMod;

async function bundleForTest(entryFile, outFile, platform, format = "esm") {
  await esbuild({
    entryPoints: [entryFile],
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
  workDir = mkdtempSync(join(tmpdir(), "y7nt-devtools-test-"));
  const buildDir = join(workDir, "bundles");
  mainMod = await bundleForTest(join(SRC_DIR, "main.ts"), join(buildDir, "main.mjs"), "node", "esm");
  rendererMod = await bundleForTest(join(SRC_DIR, "renderer.ts"), join(buildDir, "renderer.mjs"), "browser", "esm");
});

after(() => {
  if (workDir && existsSync(workDir)) {
    rmSync(workDir, { recursive: true, force: true });
  }
});

function createMockIpcBus() {
  const observers = new Set();
  return {
    get count() {
      return observers.size;
    },
    get channels() {
      return Array.from(observers).map((o) => o.channel);
    },
    observe(channel, handler, options = {}) {
      const record = { channel, handler, options };
      observers.add(record);
      return () => {
        observers.delete(record);
      };
    },
    transform() {
      throw new Error("Tier 0 y7nt-devtools must NEVER call ipc.transform()");
    },
    async emit(packet) {
      for (const obs of Array.from(observers)) {
        if (obs.options.direction && obs.options.direction !== packet.direction) {
          continue;
        }
        if (obs.channel !== "*" && obs.channel !== packet.channel) {
          continue;
        }
        await obs.handler(packet);
      }
      return { action: "pass" };
    },
  };
}

function createMockIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
    async invoke(channel, ...args) {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`No handler for ${channel}`);
      return fn({}, ...args);
    },
  };
}

function createMockContext(dataDir, options = {}) {
  let config = { ...mainMod.DEFAULT_DEVTOOLS_CONFIG, ...(options.initialConfig ?? {}) };
  const ipc = createMockIpcBus();
  const configListeners = new Set();
  const settingsPages = [];
  const effects = [];
  const services = new Map(Object.entries(options.services ?? {}));
  const logs = options.logs ?? [];
  const windows = options.windows ?? [
    {
      id: 1,
      webContentsId: 101,
      role: "main",
      url: "https://example.invalid/chat?token=SUPER_SECRET_URL_TOKEN&uin=123456789",
      title: "QQ 主窗口 uin=123456789",
      createdAt: Date.now(),
      isDestroyed: () => false,
      isVisible: () => true,
      send: () => {},
    },
  ];

  const ctx = {
    manifest: JSON.parse(readFileSync(join(PLUGIN_DIR, "manifest.json"), "utf8")),
    mode: "gui",
    paths: {
      pluginDir: PLUGIN_DIR,
      dataDir,
      configDir: join(dataDir, "config"),
      cacheDir: join(dataDir, "cache"),
      logsDir: join(dataDir, "logs"),
      accountsDir: join(dataDir, "accounts"),
    },
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      child() {
        return this;
      },
      recent: (limit = 100) => logs.slice(-limit),
    },
    config: {
      get: () => ({ ...config }),
      set: async (next) => {
        const prev = config;
        config = { ...next };
        for (const fn of configListeners) fn(config, prev);
      },
      patch: async (partial) => {
        const prev = config;
        config = { ...config, ...partial };
        for (const fn of configListeners) fn(config, prev);
        return { ...config };
      },
      onChange: (fn) => {
        configListeners.add(fn);
        return () => configListeners.delete(fn);
      },
    },
    services: {
      register: (id, impl) => {
        services.set(id, impl);
        return () => services.delete(id);
      },
      get: (id) => services.get(id),
      has: (id) => services.has(id),
      list: () => Array.from(services.keys()),
    },
    electron: {
      preloads: {
        register: () => () => {},
        list: () => [],
        unregister: () => false,
        sync: () => {},
      },
      ipc,
      registerScheme: () => () => {},
      listSchemes: () => [],
      listWindows: () => windows,
      getWindowsByRole: (role) => windows.filter((w) => w.role === role),
      onWindowCreated: () => () => {},
      onWindowDestroyed: () => () => {},
      registerSettingsPage: (page) => {
        settingsPages.push(page);
        return () => {
          const idx = settingsPages.indexOf(page);
          if (idx >= 0) settingsPages.splice(idx, 1);
        };
      },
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
      authBasePath: "/auth",
      publicBasePath: "/pub",
      pageBasePath: "/page",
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
      throw new Error("not implemented in test mock");
    },
    effect: (dispose) => {
      effects.push(dispose);
      return dispose;
    },
    getMetrics: () => ({
      pluginId: "y7nt-devtools",
      invocations: 12,
      errors: 0,
      timeouts: 0,
      consecutiveErrors: 0,
      circuitOpen: false,
      lastDurationMs: 2.5,
      maxDurationMs: 6.2,
      avgDurationMs: 1.8,
    }),
  };

  return {
    ctx,
    ipc,
    configListeners,
    settingsPages,
    effects,
    runEffectsLifo: () => {
      while (effects.length > 0) {
        const fn = effects.pop();
        if (fn) fn();
      }
    },
  };
}

function createFakeDom() {
  let innerHtmlAssignments = 0;

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.className = "";
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this._textContent = "";
      this.value = "";
      this.type = "";
      this.placeholder = "";
      this.disabled = false;
      this.listeners = new Map();

      Object.defineProperty(this, "innerHTML", {
        get() {
          throw new Error("Forbidden innerHTML read in y7nt-devtools renderer");
        },
        set() {
          innerHtmlAssignments++;
          throw new Error("Forbidden innerHTML write in y7nt-devtools renderer");
        },
      });
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join("");
    }

    set textContent(val) {
      this._textContent = String(val ?? "");
      if (this._textContent === "") {
        this.children = [];
      } else {
        this.children = [];
      }
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }

    querySelector(selector) {
      const m = /^style\[([^=\]]+)="([^"]+)"\]$/.exec(selector);
      if (!m) return null;
      const [, attr, val] = m;
      const visit = (node) => {
        if (node.tagName === "STYLE" && node.getAttribute(attr) === val) return node;
        for (const child of node.children) {
          const hit = visit(child);
          if (hit) return hit;
        }
        return null;
      };
      return visit(this);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      const set = this.listeners.get(event.type);
      if (!set) return;
      for (const fn of Array.from(set)) {
        fn(event);
      }
    }

    findByText(text) {
      if (this._textContent === text) return this;
      for (const child of this.children) {
        const hit = child.findByText(text);
        if (hit) return hit;
      }
      return null;
    }

    findAllByTag(tag) {
      const upper = tag.toUpperCase();
      const out = [];
      const visit = (node) => {
        if (node.tagName === upper) out.push(node);
        for (const child of node.children) visit(child);
      };
      visit(this);
      return out;
    }

    findAllByClass(cls) {
      const out = [];
      const visit = (node) => {
        const classes = String(node.className || "").split(/\s+/);
        if (classes.includes(cls)) out.push(node);
        for (const child of node.children) visit(child);
      };
      visit(this);
      return out;
    }
  }

  const doc = {
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
  };
  doc.documentElement = new FakeElement("html", doc);
  doc.head = new FakeElement("head", doc);
  doc.body = new FakeElement("body", doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  return {
    doc,
    getInnerHtmlAssignments: () => innerHtmlAssignments,
  };
}

describe("manifest & Tier 0 SAFE compliance", () => {
  it("declares valid Manifest vNext Tier 0 SAFE metadata", () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, "manifest.json"), "utf8"));
    assert.equal(manifest.manifestVersion, 2);
    assert.equal(manifest.id, "y7nt-devtools");
    assert.equal(manifest.version, "1.1.0");
    assert.equal(manifest.license, "MIT");
    assert.equal(manifest.securityProfile, "safe");
    assert.equal(manifest.category, "devtools");
    assert.deepEqual(manifest.replaces, ["chii_devtools", "ll-perf-probe"]);
    assert.deepEqual(manifest.permissions, ["ipc:observe", "window:observe", "fs:plugin-data"]);
    assert.deepEqual(manifest.entry, {
      main: "./dist/main.cjs",
      renderer: "./dist/renderer.mjs",
    });
    assert.equal(existsSync(join(SRC_DIR, "preload.ts")), false);
    assert.deepEqual(manifest.ipcChannels, {
      invoke: [
        "y7nt-devtools:openPanel",
        "y7nt-devtools:closePanel",
        "y7nt-devtools:getState",
        "y7nt-devtools:startCapture",
        "y7nt-devtools:stopCapture",
        "y7nt-devtools:clearEntries",
        "y7nt-devtools:getEntries",
        "y7nt-devtools:getPerfSnapshot",
        "y7nt-devtools:exportDiagnostics",
        "y7nt-devtools:updateConfig",
      ],
      events: [],
    });
    assert.equal(manifest.configSchema.maxEntries.default, 500);
    assert.equal(manifest.configSchema.maxEntries.minimum, 50);
    assert.equal(manifest.configSchema.maxEntries.maximum, 5000);
    assert.equal(manifest.configSchema.redactSecrets.default, true);
    assert.equal(manifest.configSchema.defaultChannelFilter.default, "");
  });

  it("has zero external runtime dependencies", () => {
    const pkg = JSON.parse(readFileSync(join(PLUGIN_DIR, "package.json"), "utf8"));
    assert.equal(pkg.license, "MIT");
    assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0);
  });

  it("contains zero forbidden APIs, innerHTML, any, or @ts-ignore in src/", () => {
    const files = readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    assert.ok(files.length >= 6);
    for (const file of files) {
      const text = readFileSync(join(SRC_DIR, file), "utf8");
      assert.doesNotMatch(text, /\bsendSync\b/, `${file} must not reference sendSync`);
      assert.doesNotMatch(text, /\bsetInterval\s*\(/, `${file} must not use setInterval`);
      assert.doesNotMatch(text, /\bXMLHttpRequest\b/, `${file} must not use XMLHttpRequest`);
      assert.doesNotMatch(text, /\binnerHTML\b/, `${file} must not use innerHTML`);
      assert.doesNotMatch(text, /@ts-ignore\b/, `${file} must not use @ts-ignore`);
      assert.doesNotMatch(text, /:\s*any\b|\bas\s+any\b/, `${file} must not use any`);
    }
  });
});

describe("deep secret / token / UIN redaction", () => {
  it("redacts sensitive fields recursively including nested objects, arrays, Map, Set, and Error", () => {
    const circular = { label: "ok", secret: "HIDDEN_SECRET" };
    circular.self = circular;

    const input = {
      channel: "nodeIKernelMsgService/sendMsg",
      fluid: "non-sensitive-fluid",
      build: "release-1",
      accessToken: "abc-token-123",
      headers: {
        Authorization: "Bearer super.secret.token",
        Cookie: "skey=@123456; uin=o0123456789",
        "Set-Cookie": "p_skey=xyz",
      },
      credentials: {
        password: "my-password",
        client_secret: "cs-999",
      },
      user: {
        uin: "123456789",
        selfUin: "987654321",
        targetUid: "u_abcdef",
        qqAccount: "123456789@qq.com",
      },
      metaMap: new Map([
        ["token", "map-token"],
        ["safeKey", "visible"],
      ]),
      bag: new Set(["Authorization: Bearer inner-bearer-val"]),
      err: new Error("Failed with password=inline-pw and uin=44556677"),
      rawBytes: new Uint8Array([1, 2, 3, 4]),
      bigId: 9007199254740993n,
      circular,
    };

    const sanitized = mainMod.redactValue(input);
    const json = JSON.stringify(sanitized);

    for (const leaked of [
      "abc-token-123",
      "super.secret.token",
      "@123456",
      "p_skey=xyz",
      "my-password",
      "cs-999",
      "123456789",
      "987654321",
      "u_abcdef",
      "map-token",
      "inner-bearer-val",
      "inline-pw",
      "44556677",
      "HIDDEN_SECRET",
    ]) {
      assert.ok(!json.includes(leaked), `Redacted output leaked: ${leaked}`);
    }

    assert.equal(sanitized.channel, "nodeIKernelMsgService/sendMsg");
    assert.equal(sanitized.fluid, "non-sensitive-fluid");
    assert.equal(sanitized.build, "release-1");
    assert.equal(sanitized.accessToken, "[REDACTED]");
    assert.equal(sanitized.metaMap.safeKey, "visible");
    assert.equal(sanitized.metaMap.token, "[REDACTED]");
    assert.equal(sanitized.rawBytes, "[Uint8Array:4B]");
    assert.equal(sanitized.bigId, "[BigInt:9007199254740993]");
    assert.equal(sanitized.circular.self, "[Circular]");
  });

  it("redacts Bearer tokens, JWTs, Basic auth, inline kv, JSON kv, and URL params in strings", () => {
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1aW4iOiIxMjM0NTY3ODkwIn0.abcdef1234567890";
    const sample = [
      "Authorization: Bearer tok_live_987654",
      `jwt=${jwt}`,
      "Basic dXNlcjpwYXNzMTIzNA==",
      "https://api.example.com/v1/info?token=urltok&uin=778899&page=2",
      '{"secret":"json-sec","account":"acc-001","ok":true}',
    ].join("\n");

    const redacted = mainMod.redactString(sample);
    for (const secret of [
      "tok_live_987654",
      "eyJhbGci",
      "dXNlcjpwYXNzMTIzNA==",
      "urltok",
      "778899",
      "json-sec",
      "acc-001",
    ]) {
      assert.ok(!redacted.includes(secret), `String redaction leaked: ${secret}`);
    }
    assert.ok(redacted.includes("page=2"));
    assert.ok(redacted.includes('"ok":true'));
  });
});

describe("RingBuffer & ScopedIpcSniffer", () => {
  it("caps entries in O(1) ring buffer preserving chronological order and tracking drops", () => {
    const ring = new mainMod.RingBuffer(3);
    ring.push(1);
    ring.push(2);
    ring.push(3);
    ring.push(4);
    ring.push(5);
    assert.equal(ring.size, 3);
    assert.equal(ring.droppedCount, 2);
    assert.deepEqual(ring.toArray(), [3, 4, 5]);
    assert.deepEqual(ring.toArray(2), [4, 5]);

    ring.resize(2);
    assert.equal(ring.size, 2);
    assert.equal(ring.droppedCount, 3);
    assert.deepEqual(ring.toArray(), [4, 5]);

    ring.clear();
    assert.equal(ring.size, 0);
    assert.equal(ring.droppedCount, 0);
  });

  it("rejects empty and wildcard capture by default", () => {
    const ipc = createMockIpcBus();
    const sniffer = new mainMod.ScopedIpcSniffer({ ipc, pluginId: "y7nt-devtools" });
    assert.equal(ipc.count, 0);

    assert.throws(() => sniffer.start({}), mainMod.SnifferScopeError);
    assert.throws(() => sniffer.start({ channels: ["*"] }), mainMod.SnifferScopeError);
    assert.throws(() => sniffer.start({ channelPrefixes: ["*"] }), mainMod.SnifferScopeError);
    assert.equal(ipc.count, 0);
  });

  it("attaches exact-channel listeners on start, filters direction/cmdName, redacts payload, and detaches on stop", async () => {
    const ipc = createMockIpcBus();
    const sniffer = new mainMod.ScopedIpcSniffer({
      ipc,
      pluginId: "y7nt-devtools",
      maxEntries: 50,
      redactSecrets: true,
    });

    const started = sniffer.start({
      channels: ["nodeIKernelMsgService/onRecvMsg"],
      cmdNames: ["onRecvMsg"],
      direction: "down",
    });
    assert.equal(started.active, true);
    assert.equal(ipc.count, 1);
    assert.deepEqual(ipc.channels, ["nodeIKernelMsgService/onRecvMsg"]);

    // Ignored: wrong direction
    await ipc.emit({
      channel: "nodeIKernelMsgService/onRecvMsg",
      direction: "up",
      args: [{ cmdName: "onRecvMsg", token: "should-not-capture" }],
      timestamp: 1000,
    });
    // Ignored: wrong channel
    await ipc.emit({
      channel: "other/channel",
      direction: "down",
      args: [{ cmdName: "onRecvMsg" }],
      timestamp: 1001,
    });
    // Ignored: wrong cmdName
    await ipc.emit({
      channel: "nodeIKernelMsgService/onRecvMsg",
      direction: "down",
      args: [{ cmdName: "otherCmd" }],
      timestamp: 1002,
    });
    // Captured and redacted
    await ipc.emit({
      channel: "nodeIKernelMsgService/onRecvMsg",
      direction: "down",
      args: [{ cmdName: "onRecvMsg", uin: "55667788", authorization: "Bearer raw-jwt" }],
      origin: "kernel",
      webContentsId: 7,
      timestamp: 1003,
    });

    const entries = sniffer.getEntries();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].cmdName, "onRecvMsg");
    assert.equal(entries[0].redacted, true);
    assert.equal(entries[0].argsPreview[0].uin, "[REDACTED]");
    assert.equal(entries[0].argsPreview[0].authorization, "[REDACTED]");

    // Restarting replaces listeners cleanly without leaking duplicates.
    sniffer.start({ channelPrefixes: ["nodeIKernel"] });
    assert.equal(ipc.count, 1);

    const stopped = sniffer.stop();
    assert.equal(stopped.active, false);
    assert.equal(stopped.listenerCount, 0);
    assert.equal(ipc.count, 0);
  });

  it("caps captured IPC entries at configured maxEntries", async () => {
    const ipc = createMockIpcBus();
    const sniffer = new mainMod.ScopedIpcSniffer({
      ipc,
      pluginId: "y7nt-devtools",
      maxEntries: 50,
    });
    sniffer.start({ channels: ["chan/a"] });

    for (let i = 0; i < 65; i++) {
      await ipc.emit({
        channel: "chan/a",
        direction: "down",
        args: [{ seq: i }],
        timestamp: 2000 + i,
      });
    }

    const status = sniffer.getStatus();
    assert.equal(status.entryCount, 50);
    assert.equal(status.droppedCount, 15);
    const entries = sniffer.getEntries();
    assert.equal(entries[0].argsPreview[0].seq, 15);
    assert.equal(entries[49].argsPreview[0].seq, 64);
    sniffer.dispose();
    assert.equal(ipc.count, 0);
  });
});

describe("metrics snapshot & redacted diagnostic export", () => {
  it("reads host perf snapshot and supports bounded on-demand event-loop probe", async () => {
    const dataDir = join(workDir, "metrics-host");
    const { ctx } = createMockContext(dataDir, {
      services: {
        "y7nt:perf": {
          getEventLoopStats: () => ({ p50Ms: 1.4, p95Ms: 4.8, maxMs: 12.1, sampleCount: 120 }),
          listPluginMetrics: () => [
            {
              pluginId: "y7nt-anti-recall",
              invocations: 50,
              errors: 1,
              timeouts: 0,
              consecutiveErrors: 0,
              circuitOpen: false,
              lastDurationMs: 65,
              maxDurationMs: 90,
              avgDurationMs: 14.2,
              slowCalls: 3,
              throttled: 1,
            },
          ],
        },
      },
    });

    const snap = await mainMod.capturePerfSnapshot(ctx, {
      snifferActive: false,
      capturedIpcCount: 0,
      droppedIpcCount: 0,
    });

    assert.equal(snap.eventLoop.source, "host");
    assert.equal(snap.eventLoop.p50Ms, 1.4);
    assert.equal(snap.eventLoop.p95Ms, 4.8);
    assert.equal(snap.eventLoop.maxMs, 12.1);
    assert.equal(snap.totalPlugins, 2);
    assert.equal(snap.totalSlowCalls, 3);
    assert.equal(snap.totalThrottled, 1);

    const probe = await mainMod.sampleEventLoopOnce(15);
    assert.equal(probe.source, "on-demand-probe");
    assert.ok(probe.p50Ms >= 0);
    assert.ok(probe.p95Ms >= 0);
    assert.ok(probe.maxMs >= 0);
  });

  it("forces strict redaction on diagnostic export even when live redactSecrets is false", () => {
    const dataDir = join(workDir, "diag-export");
    const { ctx } = createMockContext(dataDir, {
      initialConfig: { redactSecrets: false },
    });

    const report = mainMod.buildDiagnosticReport({
      config: { maxEntries: 500, redactSecrets: false, defaultChannelFilter: "token=abc123" },
      perf: {
        capturedAt: Date.now(),
        slowThresholdMs: 50,
        eventLoop: { p50Ms: 1, p95Ms: 2, maxMs: 3, sampleCount: 10, source: "host", sampledAt: Date.now() },
        plugins: [],
        totalPlugins: 0,
        totalSlowCalls: 0,
        totalThrottled: 0,
        windowCount: 1,
        snifferActive: false,
        capturedIpcCount: 1,
        droppedIpcCount: 0,
      },
      windows: ctx.electron.listWindows(),
      ipcSamples: [
        {
          id: 1,
          timestamp: Date.now(),
          channel: "test/auth",
          direction: "up",
          argsPreview: [{ token: "UNREDACTED_LIVE_TOKEN", uin: "99887766" }],
          byteEstimate: 42,
          redacted: false,
        },
      ],
      logs: [
        {
          timestamp: Date.now(),
          level: "info",
          scope: "test",
          message: "login Bearer LOG_BEARER_SECRET",
        },
      ],
    });

    assert.equal(report.redacted, true);
    const saved = mainMod.exportDiagnosticsToFile(dataDir, report, "2026-12-31T10-00-00Z");
    assert.ok(existsSync(saved.filePath));
    assert.ok(saved.filePath.includes("exports"));

    const rawDisk = readFileSync(saved.filePath, "utf8");
    for (const secret of [
      "UNREDACTED_LIVE_TOKEN",
      "99887766",
      "LOG_BEARER_SECRET",
      "SUPER_SECRET_URL_TOKEN",
      "123456789",
      "abc123",
    ]) {
      assert.ok(!rawDisk.includes(secret), `Exported JSON leaked: ${secret}`);
    }

    const parsed = JSON.parse(rawDisk);
    assert.equal(parsed.windows[0].url, undefined);
    assert.equal(parsed.ipcSamples[0].redacted, true);
  });
});

describe("preload & XSS-safe renderer", () => {
  it("exposes a frozen async-only toolkit bridge and cleans up style/globals/panel on deactivate", async () => {
    const calls = [];
    const toolkit = {
      invoke: async (channel, ...args) => {
        calls.push({ channel, args });
        if (channel === mainMod.DEVTOOLS_IPC_CHANNELS.getEntries) return [];
        if (channel === mainMod.DEVTOOLS_IPC_CHANNELS.getState) {
          return {
            panelOpen: true,
            config: { ...mainMod.DEFAULT_DEVTOOLS_CONFIG },
            sniffer: {
              active: false,
              listenerCount: 0,
              filter: null,
              entryCount: 0,
              droppedCount: 0,
              capacity: 500,
            },
            windows: [],
          };
        }
        return { ok: true };
      },
      on: () => () => {},
    };

    const bridge = rendererMod.createBridgeFromToolkit(toolkit);
    assert.equal(Object.isFrozen(bridge), true);

    await bridge.openPanel();
    await bridge.startCapture({ channels: ["a/b"] });
    await bridge.stopCapture();
    await bridge.closePanel();
    await bridge.exportDiagnostics(true);

    assert.deepEqual(
      calls.map((c) => c.channel),
      [
        mainMod.DEVTOOLS_IPC_CHANNELS.openPanel,
        mainMod.DEVTOOLS_IPC_CHANNELS.startCapture,
        mainMod.DEVTOOLS_IPC_CHANNELS.stopCapture,
        mainMod.DEVTOOLS_IPC_CHANNELS.closePanel,
        mainMod.DEVTOOLS_IPC_CHANNELS.exportDiagnostics,
      ],
    );

    const { doc } = createFakeDom();
    const fakeWin = {};
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = doc;
    globalThis.window = fakeWin;
    try {
      const ac = new AbortController();
      doc.querySelectorAll = (selector) => {
        const out = [];
        const m = /^style\[([^=\]]+)="([^"]+)"\]$/.exec(selector);
        if (!m) return out;
        const [, attr, val] = m;
        const visit = (node) => {
          if (node.tagName === "STYLE" && node.getAttribute(attr) === val) out.push(node);
          for (const child of node.children ?? []) visit(child);
        };
        visit(doc.documentElement);
        return out;
      };
      calls.length = 0;
      rendererMod.activate(toolkit, { signal: ac.signal });
      assert.equal(typeof fakeWin.__y7ntDevtoolsMount, "function");

      const container = doc.createElement("div");
      doc.body.appendChild(container);
      fakeWin.__y7ntDevtoolsMount(container);
      const styleEl = doc.head.querySelector('style[data-y7nt-plugin="y7nt-devtools"]');
      assert.ok(styleEl);

      rendererMod.deactivate();
      assert.equal(fakeWin.__y7ntDevtoolsMount, undefined);
      assert.equal(doc.head.querySelector('style[data-y7nt-plugin="y7nt-devtools"]'), null);
      assert.equal(
        calls.some((c) => c.channel === mainMod.DEVTOOLS_IPC_CHANNELS.closePanel),
        true,
      );
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it("renders entries without innerHTML, clears filter on Esc, and closes panel on dispose", async () => {
    const { doc, getInnerHtmlAssignments } = createFakeDom();
    const container = doc.createElement("div");
    doc.body.appendChild(container);

    let closeCalled = 0;
    const xssPayload = '<img src=x onerror="alert(1)">';
    const bridge = {
      openPanel: async () => ({
        ok: true,
        data: {
          panelOpen: true,
          config: { ...mainMod.DEFAULT_DEVTOOLS_CONFIG },
          sniffer: {
            active: false,
            listenerCount: 0,
            filter: null,
            entryCount: 1,
            droppedCount: 0,
            capacity: 500,
          },
          windows: [],
        },
      }),
      closePanel: async () => {
        closeCalled++;
        return { ok: true };
      },
      getState: async () => ({
        panelOpen: true,
        config: { ...mainMod.DEFAULT_DEVTOOLS_CONFIG },
        sniffer: {
          active: false,
          listenerCount: 0,
          filter: null,
          entryCount: 1,
          droppedCount: 0,
          capacity: 500,
        },
        windows: [],
      }),
      startCapture: async () => ({ ok: true }),
      stopCapture: async () => ({ ok: true }),
      clearEntries: async () => ({ ok: true }),
      getEntries: async () => [
        {
          id: 1,
          timestamp: Date.UTC(2026, 11, 31, 10, 0, 0),
          channel: xssPayload,
          direction: "down",
          argsPreview: [xssPayload],
          byteEstimate: 48,
          redacted: true,
        },
      ],
      getPerfSnapshot: async () => ({
        capturedAt: Date.now(),
        slowThresholdMs: 50,
        eventLoop: { p50Ms: 1.2, p95Ms: 2.3, maxMs: 5.4, sampleCount: 20, source: "host", sampledAt: Date.now() },
        plugins: [
          {
            pluginId: xssPayload,
            invocations: 3,
            errors: 0,
            timeouts: 0,
            avgMs: 1.1,
            maxMs: 2.2,
            lastDurationMs: 1.0,
            slowCalls: 0,
            throttled: 0,
            circuitOpen: false,
            consecutiveErrors: 0,
          },
        ],
        totalPlugins: 1,
        totalSlowCalls: 0,
        totalThrottled: 0,
        windowCount: 1,
        snifferActive: false,
        capturedIpcCount: 1,
        droppedIpcCount: 0,
      }),
      exportDiagnostics: async () => ({ ok: true, filePath: "/tmp/diag.json", byteSize: 123 }),
      updateConfig: async () => ({ ok: true }),
    };

    const handle = rendererMod.mountDevtoolsUI(container, bridge, doc);
    await handle.refresh();
    await handle.refreshPerf();

    assert.equal(getInnerHtmlAssignments(), 0);
    assert.ok(container.textContent.includes(xssPayload));

    const input = container.findAllByTag("input")[0];
    input.value = "nodeIKernelMsgService";
    let prevented = false;
    input.dispatchEvent({
      type: "keydown",
      key: "Escape",
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(input.value, "");

    handle.dispose();
    assert.equal(closeCalled, 1);
    assert.equal(container.children.length, 0);
  });
});

describe("activate / deactivate lifecycle & zero-listener invariant", () => {
  it("keeps 0 IPC listeners when panel is closed and detaches immediately on closePanel/deactivate", async () => {
    const dataDir = join(workDir, "lifecycle");
    const { ctx, ipc, configListeners, settingsPages, runEffectsLifo } = createMockContext(dataDir);
    const ipcMain = createMockIpcMain();

    await mainMod.activate(ctx, { ipcMain });
    assert.equal(ipc.count, 0, "Must attach 0 IPC listeners after activate()");
    assert.equal(settingsPages.length, 1);
    assert.equal(ipcMain.handlers.size, 10);

    // Reject capture while panel is closed.
    const blocked = await ipcMain.invoke(mainMod.DEVTOOLS_IPC_CHANNELS.startCapture, {
      channels: ["nodeIKernelMsgService/sendMsg"],
    });
    assert.equal(blocked.ok, false);
    assert.equal(ipc.count, 0);

    // Opening panel alone still keeps 0 IPC listeners.
    const opened = await ipcMain.invoke(mainMod.DEVTOOLS_IPC_CHANNELS.openPanel);
    assert.equal(opened.ok, true);
    assert.equal(opened.data.panelOpen, true);
    assert.equal(ipc.count, 0);

    // Explicitly starting scoped capture attaches listener.
    const started = await ipcMain.invoke(mainMod.DEVTOOLS_IPC_CHANNELS.startCapture, {
      channels: ["nodeIKernelMsgService/sendMsg"],
    });
    assert.equal(started.ok, true);
    assert.equal(ipc.count, 1);

    await ipc.emit({
      channel: "nodeIKernelMsgService/sendMsg",
      direction: "up",
      args: [{ msg: "hello", token: "secret-abc" }],
      timestamp: Date.now(),
    });
    const entries = await ipcMain.invoke(mainMod.DEVTOOLS_IPC_CHANNELS.getEntries);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].argsPreview[0].token, "[REDACTED]");

    // Closing panel immediately detaches ALL IPC listeners.
    const closed = await ipcMain.invoke(mainMod.DEVTOOLS_IPC_CHANNELS.closePanel);
    assert.equal(closed.ok, true);
    assert.equal(closed.data.panelOpen, false);
    assert.equal(closed.data.sniffer.listenerCount, 0);
    assert.equal(ipc.count, 0);

    // Re-open, start again, then tear down via ctx.effect LIFO.
    await ipcMain.invoke(mainMod.DEVTOOLS_IPC_CHANNELS.openPanel);
    await ipcMain.invoke(mainMod.DEVTOOLS_IPC_CHANNELS.startCapture, {
      channelPrefixes: ["nodeIKernel"],
    });
    assert.equal(ipc.count, 1);

    runEffectsLifo();
    mainMod.deactivate();
    assert.equal(ipc.count, 0);
    assert.equal(settingsPages.length, 0);
    assert.equal(configListeners.size, 0);
    assert.equal(ipcMain.handlers.size, 0);
    assert.equal(mainMod.getActiveController(), undefined);
  });

  it("supports PerfProfiler.getSnapshot contract, sender check, extended redaction, guid/uuid, and symlink guard", async () => {
    const dataDir = join(workDir, "wave2-devtools");
    const { ctx } = createMockContext(dataDir, {
      services: {
        "y7nt:perf": {
          getSnapshot: () => ({
            eventLoopLag: { p50: 2.2, p95: 8.5, max: 19.3, samples: 40 },
            plugins: [
              {
                pluginId: "y7nt-utilities",
                calls: 12,
                avgMs: 3.5,
                maxMs: 9.1,
                slowCalls: 1,
                throttled: 0,
              },
            ],
          }),
        },
      },
    });
    const snap = await mainMod.capturePerfSnapshot(ctx, {
      snifferActive: false,
      capturedIpcCount: 0,
      droppedIpcCount: 0,
    });
    assert.equal(snap.eventLoop.source, "host");
    assert.equal(snap.eventLoop.p50Ms, 2.2);
    assert.equal(snap.eventLoop.p95Ms, 8.5);
    assert.equal(snap.eventLoop.maxMs, 19.3);
    assert.equal(snap.eventLoop.sampleCount, 40);
    const utilRow = snap.plugins.find((p) => p.pluginId === "y7nt-utilities");
    assert.ok(utilRow);
    assert.equal(utilRow.invocations, 12);
    assert.equal(utilRow.avgMs, 3.5);
    assert.equal(utilRow.maxMs, 9.1);

    // Redaction covers new keys and avoids guid/uuid false positives
    const raw =
      '{"webhookSecret":"s1","appSecret":"s2","signingKey":"s3","sessionId":"s4","bkn":"123","gtk":"456","senderUin":"111","targetUin":"222","userUin":"333","senderUid":"u_1","targetUid":"u_2","userUid":"u_3","guid":"keep-me","uuid":"keep-me-2"}';
    const redacted = mainMod.redactString(raw);
    for (const leak of ["s1", "s2", "s3", "s4", "123", "456", "111", "222", "333", "u_1", "u_2", "u_3"]) {
      assert.equal(redacted.includes(`"${leak}"`), false, `Expected ${leak} to be redacted in ${redacted}`);
    }
    assert.equal(mainMod.isSensitiveKey("guid"), false);
    assert.equal(mainMod.isSensitiveKey("uuid"), false);
    assert.equal(mainMod.isSensitiveKey("requestUuid"), false);
    assert.equal(mainMod.isSensitiveKey("senderUid"), true);

    // ipcMain sender validation rejects untracked webContents.id when sender object is present
    const ipcMain = createMockIpcMain();
    await mainMod.activate(ctx, { ipcMain });
    const handler = ipcMain.handlers.get(mainMod.DEVTOOLS_IPC_CHANNELS.getState);
    assert.throws(() => handler({ sender: { id: 99999 } }), /untracked sender/i);
    mainMod.deactivate();
  });
});
