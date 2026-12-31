import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, "..");
const SRC_DIR = join(PLUGIN_ROOT, "src");
const DIST_DIR = join(PLUGIN_ROOT, "dist");

const mainBundle = require(join(DIST_DIR, "main.cjs"));
const rendererBundle = await import(pathToFileURL(join(DIST_DIR, "renderer.mjs")).href);

// Also load pure source helpers compiled directly by building a lightweight check on bundles/exports.
// Wait: esbuild bundles only exports from main.ts / preload.ts / renderer.ts.
// We'll export direct-link / markdown / ui-declutter / quiet-update helpers from test imports via dist?
// Better: build clean imports from mainBundle & rendererBundle — wait, let's check what we need!
// Actually, Node 22 supports type stripping? No, better to expose pure test helpers OR check exports.
// Let's check which exports exist on mainBundle and rendererBundle and also verify source with TS!

/** Minimal mock IPC bus recording every registration and dispatching transforms. */
function createMockIpcBus() {
  const transforms = [];
  const observers = [];
  return {
    transforms,
    observers,
    observe(channel, handler, options) {
      const entry = { channel, handler, options, disposed: false };
      observers.push(entry);
      return () => {
        entry.disposed = true;
        const idx = observers.indexOf(entry);
        if (idx !== -1) observers.splice(idx, 1);
      };
    },
    transform(channel, handler, options) {
      const entry = { channel, handler, options, disposed: false };
      transforms.push(entry);
      return () => {
        entry.disposed = true;
        const idx = transforms.indexOf(entry);
        if (idx !== -1) transforms.splice(idx, 1);
      };
    },
    async emit(packet) {
      let current = packet;
      for (const entry of [...transforms]) {
        if (entry.channel === current.channel) {
          const res = await entry.handler(current);
          if (res.action === "drop") return res;
          if (res.action === "replace") {
            current = { ...current, args: res.args };
          }
        }
      }
      for (const entry of [...observers]) {
        if (entry.channel === current.channel) {
          await entry.handler(current);
        }
      }
      return current === packet
        ? { action: "pass" }
        : { action: "replace", args: current.args };
    },
  };
}

function createMockContext(initialConfig) {
  let configState = { ...initialConfig };
  const configListeners = [];
  const effects = [];
  const windowDestroyedListeners = [];
  const sentMessages = [];
  const ipc = createMockIpcBus();
  const mockWindows = [
    {
      id: 1,
      webContentsId: 101,
      role: "main",
      url: "app://main",
      title: "QQ",
      createdAt: 0,
      isDestroyed: () => false,
      isVisible: () => true,
      send(channel, ...args) {
        sentMessages.push({ channel, args });
      },
    },
  ];

  const ctx = {
    manifest: JSON.parse(readFileSync(join(PLUGIN_ROOT, "manifest.json"), "utf8")),
    mode: "gui",
    paths: {
      pluginDir: PLUGIN_ROOT,
      dataDir: PLUGIN_ROOT,
      configDir: PLUGIN_ROOT,
      cacheDir: PLUGIN_ROOT,
      logsDir: PLUGIN_ROOT,
      accountsDir: PLUGIN_ROOT,
    },
    logger: {
      debug() {},
      info() {},
      warn() {},
      error() {},
      child() {
        return this;
      },
      recent() {
        return [];
      },
    },
    config: {
      get: () => ({ ...configState }),
      async set(next) {
        const prev = configState;
        configState = { ...next };
        for (const fn of [...configListeners]) fn({ ...configState }, prev);
      },
      async patch(partial) {
        const prev = configState;
        configState = { ...configState, ...partial };
        for (const fn of [...configListeners]) fn({ ...configState }, prev);
        return { ...configState };
      },
      onChange(handler) {
        configListeners.push(handler);
        return () => {
          const idx = configListeners.indexOf(handler);
          if (idx !== -1) configListeners.splice(idx, 1);
        };
      },
    },
    electron: {
      ipc,
      listWindows: () => mockWindows,
      onWindowDestroyed(handler) {
        windowDestroyedListeners.push(handler);
        return () => {
          const idx = windowDestroyedListeners.indexOf(handler);
          if (idx !== -1) windowDestroyedListeners.splice(idx, 1);
        };
      },
      onWindowCreated() {
        throw new Error("Unexpected onWindowCreated listener");
      },
    },
    effect(dispose) {
      effects.push(dispose);
      return dispose;
    },
  };

  return {
    ctx,
    ipc,
    effects,
    configListeners,
    windowDestroyedListeners,
    sentMessages,
    emitWindowDestroyed(windowId) {
      for (const fn of [...windowDestroyedListeners]) fn(windowId);
    },
    async runEffectsLifo() {
      for (let i = effects.length - 1; i >= 0; i--) {
        await effects[i]();
      }
      effects.length = 0;
    },
  };
}

function createFakeBrowserWindow(id = 1, webContentsId = 101) {
  let alwaysOnTop = false;
  let destroyed = false;
  const calls = [];
  return {
    id,
    webContents: { id: webContentsId },
    calls,
    isDestroyed: () => destroyed,
    isAlwaysOnTop: () => alwaysOnTop,
    setAlwaysOnTop(flag) {
      calls.push(flag);
      alwaysOnTop = flag;
    },
    destroy() {
      destroyed = true;
    },
  };
}

function createFakeElectron(windows = [createFakeBrowserWindow(1, 101)]) {
  const openedUrls = [];
  const handlers = new Map();
  const handleCalls = [];
  return {
    openedUrls,
    handlers,
    handleCalls,
    shell: {
      async openExternal(url) {
        openedUrls.push(url);
      },
    },
    ipcMain: {
      handle(channel, fn) {
        handleCalls.push(channel);
        handlers.set(channel, fn);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    BrowserWindow: {
      getAllWindows: () => windows,
      getFocusedWindow: () => windows[0] ?? null,
      fromId: (id) => windows.find((w) => w.id === id) ?? null,
    },
  };
}

/** Minimal deterministic DOM mock (strictly no innerHTML). */
class FakeNode {
  constructor(nodeType, tagName = "") {
    this.nodeType = nodeType;
    this.tagName = tagName;
    this.parentNode = null;
    this.childNodes = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this._text = "";
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get textContent() {
    if (this.nodeType === 3) return this._text;
    if (this.childNodes.length === 0) return this._text;
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(value) {
    this.childNodes = [];
    this._text = String(value);
  }
  appendChild(child) {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx !== -1) list.splice(idx, 1);
  }
  dispatchEvent(ev) {
    const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...ev };
    let cursor = this;
    while (cursor) {
      const list = cursor.listeners.get(event.type) ?? [];
      for (const fn of [...list]) fn(event);
      cursor = cursor.parentNode;
    }
    return event;
  }
  matches(selector) {
    const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
    return parts.some((part) => {
      if (part.startsWith("[") && part.endsWith("]")) {
        const attrName = part.slice(1, -1);
        return this.attributes.has(attrName);
      }
      if (part.startsWith(".")) {
        const cls = this.getAttribute("class") ?? "";
        return cls.split(/\s+/).includes(part.slice(1));
      }
      return this.tagName.toLowerCase() === part.toLowerCase();
    });
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createFakeDocument() {
  const root = new FakeNode(1, "html");
  const head = new FakeNode(1, "head");
  const body = new FakeNode(1, "body");
  root.appendChild(head);
  root.appendChild(body);
  const doc = new FakeNode(9, "#document");
  root.parentNode = doc;
  doc.documentElement = root;
  doc.head = head;
  doc.body = body;
  doc.createElement = (tag) => new FakeNode(1, tag.toUpperCase());
  doc.createTextNode = (text) => {
    const n = new FakeNode(3, "#text");
    n._text = String(text);
    return n;
  };
  doc.getElementById = (id) => {
    const find = (node) => {
      if (node.nodeType === 1 && node.getAttribute("id") === id) return node;
      for (const child of node.childNodes) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    return find(root);
  };
  return doc;
}

class FakeMutationObserver {
  static instances = [];
  static reset() {
    FakeMutationObserver.instances = [];
  }
  constructor(callback) {
    this.callback = callback;
    this.observed = [];
    this.disconnected = false;
    FakeMutationObserver.instances.push(this);
  }
  observe(target, options) {
    this.observed.push({ target, options });
  }
  disconnect() {
    this.disconnected = true;
  }
  triggerAdded(nodes) {
    this.callback([{ addedNodes: nodes }]);
  }
}

function findElements(root, predicate, out = []) {
  if (root.nodeType === 1 && predicate(root)) out.push(root);
  for (const child of root.childNodes ?? []) {
    findElements(child, predicate, out);
  }
  return out;
}

describe("y7nt-essentials manifest & static guardrails", () => {
  it("declares valid Manifest vNext with expected metadata and zero deps", () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, "manifest.json"), "utf8"));
    const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, "package.json"), "utf8"));
    assert.equal(manifest.manifestVersion, 2);
    assert.equal(manifest.id, "y7nt-essentials");
    assert.equal(manifest.license, "MIT");
    assert.equal(manifest.securityProfile, "safe");
    assert.equal(manifest.category, "essentials");
    assert.deepEqual(manifest.mode, ["gui"]);
    assert.deepEqual(manifest.platforms, ["win32", "linux", "darwin"]);
    assert.deepEqual(manifest.replaces, [
      "lite_tools",
      "directly_jump",
      "window_on_top",
      "kill-update",
      "markdown_it",
      "DemoMode",
    ]);
    assert.deepEqual(manifest.entry, {
      main: "./dist/main.cjs",
      renderer: "./dist/renderer.mjs",
    });
    assert.equal(existsSync(join(SRC_DIR, "preload.ts")), false);
    assert.deepEqual(manifest.ipcChannels, {
      invoke: [
        "y7nt-essentials:direct-link:open",
        "y7nt-essentials:window-pin:toggle",
        "y7nt-essentials:window-pin:get-state",
        "y7nt-essentials:config:get",
      ],
      events: ["y7nt-essentials:config:updated"],
    });
    assert.deepEqual(manifest.permissions, [
      "ipc:observe",
      "ipc:transform",
      "window:observe",
      "window:control",
      "fs:plugin-data",
    ]);
    assert.equal(manifest.configSchema.directLink.default, true);
    assert.equal(manifest.configSchema.customBrowserPath.default, "");
    assert.equal(manifest.configSchema.windowOnTop.default, true);
    assert.equal(manifest.configSchema.markdownRender.default, true);
    assert.equal(manifest.configSchema.uiDeclutter.default, false);
    assert.equal(manifest.configSchema.demoPrivacyMode.default, false);
    assert.equal(manifest.configSchema.quietUpdate.default, true);
    assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0);
    assert.ok(existsSync(join(DIST_DIR, "main.cjs")));
    assert.equal(existsSync(join(DIST_DIR, "preload.cjs")), false);
    assert.ok(existsSync(join(DIST_DIR, "renderer.mjs")));
  });

  it("contains zero forbidden APIs, innerHTML, any, @ts-ignore, or wildcard IPC", () => {
    const files = readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    assert.ok(files.length >= 8);
    for (const file of files) {
      const text = readFileSync(join(SRC_DIR, file), "utf8");
      const codeOnly = text
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      assert.equal(/\bsendSync\b/.test(codeOnly), false, `${file} must not use sendSync`);
      assert.equal(/\bsetInterval\s*\(/.test(codeOnly), false, `${file} must not use setInterval`);
      assert.equal(/\bXMLHttpRequest\b/.test(codeOnly), false, `${file} must not use XMLHttpRequest`);
      assert.equal(/\binnerHTML\b/.test(codeOnly), false, `${file} must not use innerHTML`);
      assert.equal(/\bouterHTML\b/.test(codeOnly), false, `${file} must not use outerHTML`);
      assert.equal(/:\s*any\b/.test(codeOnly), false, `${file} must not use explicit any`);
      assert.equal(/@ts-ignore\b/.test(text), false, `${file} must not use @ts-ignore`);
      assert.equal(/@ts-expect-error\b/.test(text), false, `${file} must not use @ts-expect-error`);
      assert.equal(
        /\bipc\.(observe|transform)\(\s*["']\*["']/.test(codeOnly),
        false,
        `${file} must not register wildcard IPC`,
      );
    }
  });
});

describe("disabled sub-feature zero-listener invariant", () => {
  it("registers 0 IPC transforms, 0 observers, and 0 window listeners when all features disabled", async () => {
    const mock = createMockContext({
      directLink: false,
      customBrowserPath: "",
      windowOnTop: false,
      markdownRender: false,
      uiDeclutter: false,
      demoPrivacyMode: false,
      quietUpdate: false,
    });
    const fakeElectron = createFakeElectron();
    const handle = mainBundle.mountEssentialsMain(mock.ctx, { electron: fakeElectron });

    assert.equal(mock.ipc.transforms.length, 0);
    assert.equal(mock.ipc.observers.length, 0);
    assert.equal(mock.windowDestroyedListeners.length, 0);
    assert.equal(fakeElectron.handlers.has("y7nt-essentials:direct-link:open"), false);
    assert.equal(fakeElectron.handlers.has("y7nt-essentials:window-pin:toggle"), false);
    assert.equal(fakeElectron.handlers.has("y7nt-essentials:window-pin:get-state"), false);

    await handle.dispose();
  });

  it("attaches 0 DOM listeners, 0 MutationObservers, and 0 <style> tags when renderer features disabled", () => {
    FakeMutationObserver.reset();
    const doc = createFakeDocument();
    const msgContainer = doc.createElement("div");
    doc.body.appendChild(msgContainer);

    const handle = rendererBundle.mountEssentialsRenderer({
      document: doc,
      messageContainer: msgContainer,
      config: {
        directLink: false,
        customBrowserPath: "",
        windowOnTop: false,
        markdownRender: false,
        uiDeclutter: false,
        demoPrivacyMode: false,
        quietUpdate: false,
      },
      openDirectLink: () => {},
      MutationObserverCtor: FakeMutationObserver,
    });

    assert.equal(doc.listeners.size, 0);
    assert.equal(FakeMutationObserver.instances.length, 0);
    assert.equal(doc.head.childNodes.length, 0);
    handle.dispose();
  });
});

describe("direct-link extraction, validation, and safe launcher", () => {
  it("unwraps QQ redirect URLs across pfurl, url, target, and double encoding", async () => {
    const mock = createMockContext({
      directLink: true,
      customBrowserPath: "",
      windowOnTop: false,
      markdownRender: false,
      uiDeclutter: false,
      demoPrivacyMode: false,
      quietUpdate: false,
    });
    const fakeElectron = createFakeElectron();
    const handle = mainBundle.mountEssentialsMain(mock.ctx, { electron: fakeElectron });

    const cases = [
      [
        "https://c.pc.qq.com/middlem.html?pfurl=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1",
        "https://example.com/a?b=1",
      ],
      [
        "https://c.pc.qq.com/index.html?url=http%253A%252F%252Fexample.org%252Fpath",
        "http://example.org/path",
      ],
      [
        "https://c.gj.qq.com/ios.html?target=https%3A%2F%2Fgithub.com%2FpsenY%2FY7NT",
        "https://github.com/psenY/Y7NT",
      ],
    ];

    for (const [wrapped, expected] of cases) {
      const ipcRes = await mock.ipc.emit({
        channel: "nodeIKernelMsgService/openExternalUrl",
        direction: "up",
        args: [wrapped],
        timestamp: Date.now(),
      });
      assert.deepEqual(ipcRes, { action: "replace", args: [expected] });

      const openRes = await handle.openExternal(wrapped);
      assert.deepEqual(openRes, { ok: true, url: expected, via: "shell" });
    }

    // Object payload form
    const objRes = await mock.ipc.emit({
      channel: "y7nt:openExternal",
      direction: "up",
      args: [{ url: "https://c.pc.qq.com/middlem.html?pfurl=https%3A%2F%2Fdocs.example.com", source: "chat" }],
      timestamp: Date.now(),
    });
    assert.deepEqual(objRes, {
      action: "replace",
      args: [{ url: "https://docs.example.com/", source: "chat" }],
    });

    await handle.dispose();
  });

  it("rejects javascript:, file:, data:, vbscript:, control chars, and malicious redirect targets", async () => {
    const mock = createMockContext({
      directLink: true,
      customBrowserPath: "",
      windowOnTop: false,
      markdownRender: false,
      uiDeclutter: false,
      demoPrivacyMode: false,
      quietUpdate: false,
    });
    const fakeElectron = createFakeElectron();
    const handle = mainBundle.mountEssentialsMain(mock.ctx, { electron: fakeElectron });

    const badUrls = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "https://example.com/\ninjected",
      "https://c.pc.qq.com/middlem.html?pfurl=javascript%3Aalert(1)",
      "https://c.pc.qq.com/index.html?url=file%3A%2F%2F%2FC%3A%2FWindows%2Fwin.ini",
      "https://c.pc.qq.com/middlem.html?target=data%3Atext%2Fhtml%2Cevil",
    ];

    for (const bad of badUrls) {
      const ipcRes = await mock.ipc.emit({
        channel: "nodeIKernelMsgService/openExternalUrl",
        direction: "up",
        args: [bad],
        timestamp: Date.now(),
      });
      assert.equal(ipcRes.action, "drop", `Expected drop for ${bad}`);
      const openRes = await handle.openExternal(bad);
      assert.equal(openRes.ok, false, `Expected blocked open for ${bad}`);
    }

    assert.equal(fakeElectron.openedUrls.length, 0);
    await handle.dispose();
  });

  it("launches configured customBrowserPath via execFile with shell: false", async () => {
    const execCalls = [];
    const mock = createMockContext({
      directLink: true,
      customBrowserPath: "/usr/bin/chromium",
      windowOnTop: false,
      markdownRender: false,
      uiDeclutter: false,
      demoPrivacyMode: false,
      quietUpdate: false,
    });
    const fakeElectron = createFakeElectron();
    const handle = mainBundle.mountEssentialsMain(mock.ctx, {
      electron: fakeElectron,
      isAbsolutePath: () => true,
      isExistingFile: () => true,
      execFile: async (file, args, options) => {
        execCalls.push({ file, args, options });
      },
    });

    const trickyUrl = "https://example.com/?q=$(whoami)&a=1";
    const res = await handle.openExternal(trickyUrl);
    assert.equal(res.ok, true);
    assert.equal(res.via, "browser");
    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].file, "/usr/bin/chromium");
    assert.deepEqual(execCalls[0].args, [new URL(trickyUrl).href]);
    assert.deepEqual(execCalls[0].options, { shell: false, windowsHide: true });
    assert.equal(fakeElectron.openedUrls.length, 0);

    await handle.dispose();
  });

  it("rejects relative or non-existent customBrowserPath", async () => {
    const mock = createMockContext({
      directLink: true,
      customBrowserPath: "relative/browser",
      windowOnTop: false,
      markdownRender: false,
      uiDeclutter: false,
      demoPrivacyMode: false,
      quietUpdate: false,
    });
    const handle = mainBundle.mountEssentialsMain(mock.ctx, {
      electron: createFakeElectron(),
      isAbsolutePath: (p) => p.startsWith("/"),
      isExistingFile: () => false,
    });
    const relRes = await handle.openExternal("https://example.com");
    assert.equal(relRes.ok, false);
    assert.equal(relRes.reason, "browser-path-not-absolute");

    await mock.ctx.config.patch({ customBrowserPath: "/missing/browser" });
    await new Promise((r) => setTimeout(r, 10));
    const missingRes = await handle.openExternal("https://example.com");
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.reason, "browser-executable-not-found");

    await handle.dispose();
  });

  it("intercepts QQ redirect anchor clicks in renderer without touching normal links", () => {
    const doc = createFakeDocument();
    const opened = [];
    const redirectAnchor = doc.createElement("a");
    redirectAnchor.setAttribute(
      "href",
      "https://c.pc.qq.com/middlem.html?pfurl=https%3A%2F%2Fexample.com%2Fdocs",
    );
    const normalAnchor = doc.createElement("a");
    normalAnchor.setAttribute("href", "https://example.com/normal");
    doc.body.appendChild(redirectAnchor);
    doc.body.appendChild(normalAnchor);

    const handle = rendererBundle.mountEssentialsRenderer({
      document: doc,
      messageContainer: null,
      config: {
        directLink: true,
        customBrowserPath: "",
        windowOnTop: false,
        markdownRender: false,
        uiDeclutter: false,
        demoPrivacyMode: false,
        quietUpdate: false,
      },
      openDirectLink: (url) => opened.push(url),
    });

    const ev1 = redirectAnchor.dispatchEvent({ type: "click" });
    assert.equal(ev1.defaultPrevented, true);
    assert.deepEqual(opened, ["https://example.com/docs"]);

    const ev2 = normalAnchor.dispatchEvent({ type: "click" });
    assert.equal(ev2.defaultPrevented, false);
    assert.equal(opened.length, 1);

    handle.dispose();
  });
});

describe("window-pin controller & cleanup", () => {
  it("toggles always-on-top, tracks state, drops destroyed windows, and unpins on dispose", async () => {
    const win1 = createFakeBrowserWindow(1, 101);
    const fakeElectron = createFakeElectron([win1]);
    const mock = createMockContext({
      directLink: false,
      customBrowserPath: "",
      windowOnTop: true,
      markdownRender: false,
      uiDeclutter: false,
      demoPrivacyMode: false,
      quietUpdate: false,
    });
    const handle = mainBundle.mountEssentialsMain(mock.ctx, { electron: fakeElectron });

    const toggleHandler = fakeElectron.handlers.get("y7nt-essentials:window-pin:toggle");
    const stateHandler = fakeElectron.handlers.get("y7nt-essentials:window-pin:get-state");
    assert.equal(typeof toggleHandler, "function");
    assert.equal(typeof stateHandler, "function");

    assert.equal(stateHandler({ sender: { id: 101 } }), false);
    assert.equal(toggleHandler({ sender: { id: 101 } }), true);
    assert.equal(win1.isAlwaysOnTop(), true);
    assert.equal(stateHandler({ sender: { id: 101 } }), true);
    assert.equal(handle.pinController.getTrackedCount(), 1);

    mock.emitWindowDestroyed(1);
    assert.equal(handle.pinController.getTrackedCount(), 0);

    // Re-pin then dispose should reset window back to unpinned and clean listeners
    assert.equal(toggleHandler({ sender: { id: 101 } }), false);
    assert.equal(toggleHandler({ sender: { id: 101 } }), true);
    assert.equal(win1.isAlwaysOnTop(), true);

    await handle.dispose();
    assert.equal(win1.isAlwaysOnTop(), false);
    assert.equal(mock.windowDestroyedListeners.length, 0);
    assert.equal(fakeElectron.handlers.has("y7nt-essentials:window-pin:toggle"), false);
  });
});

describe("markdown safe rendering & XSS protection", () => {
  it("renders headings, bold, italic, strike, inline code, fenced code with copy, safe links, lists, and blockquotes", async () => {
    FakeMutationObserver.reset();
    const doc = createFakeDocument();
    const container = doc.createElement("div");
    doc.body.appendChild(container);

    const msg = doc.createElement("div");
    msg.setAttribute("data-y7nt-md-source", "1");
    msg.textContent = [
      "# Title",
      "",
      "Hello **bold** *italic* ~~gone~~ `inline` [Docs](https://example.com/a)",
      "",
      "> Quote line",
      "",
      "- One",
      "- Two",
      "",
      "1. First",
      "2. Second",
      "",
      "```ts",
      "const x = 1 < 2;",
      "```",
    ].join("\n");
    container.appendChild(msg);

    const copied = [];
    const handle = rendererBundle.mountEssentialsRenderer({
      document: doc,
      messageContainer: container,
      config: {
        directLink: false,
        customBrowserPath: "",
        windowOnTop: false,
        markdownRender: true,
        uiDeclutter: false,
        demoPrivacyMode: false,
        quietUpdate: false,
      },
      copyText: async (text) => {
        copied.push(text);
      },
      MutationObserverCtor: FakeMutationObserver,
    });

    // Observer attached ONLY to message container, never document.body
    assert.equal(FakeMutationObserver.instances.length, 1);
    assert.equal(FakeMutationObserver.instances[0].observed.length, 1);
    assert.equal(FakeMutationObserver.instances[0].observed[0].target, container);

    assert.equal(msg.getAttribute("data-y7nt-md-rendered"), "1");
    assert.equal(findElements(msg, (e) => e.tagName === "H1").length, 1);
    assert.equal(findElements(msg, (e) => e.tagName === "STRONG").length, 1);
    assert.equal(findElements(msg, (e) => e.tagName === "EM").length, 1);
    assert.equal(findElements(msg, (e) => e.tagName === "DEL").length, 1);
    assert.equal(findElements(msg, (e) => e.tagName === "BLOCKQUOTE").length, 1);
    assert.equal(findElements(msg, (e) => e.tagName === "UL").length, 1);
    assert.equal(findElements(msg, (e) => e.tagName === "OL").length, 1);
    assert.equal(findElements(msg, (e) => e.tagName === "LI").length, 4);
    assert.ok(findElements(msg, (e) => e.tagName === "CODE").length >= 2);

    const anchors = findElements(msg, (e) => e.tagName === "A");
    assert.equal(anchors.length, 1);
    assert.equal(anchors[0].getAttribute("href"), "https://example.com/a");
    assert.equal(anchors[0].getAttribute("rel"), "noopener noreferrer");

    const copyButtons = findElements(msg, (e) => e.tagName === "BUTTON");
    assert.equal(copyButtons.length, 1);
    copyButtons[0].dispatchEvent({ type: "click" });
    await Promise.resolve();
    assert.deepEqual(copied, ["const x = 1 < 2;"]);

    handle.dispose();
    assert.equal(FakeMutationObserver.instances[0].disconnected, true);
    assert.equal(doc.getElementById("y7nt-essentials-markdown-css"), null);
  });

  it("neutralizes XSS payloads (<script>, onerror, javascript:, file:, data:) on dynamic messages", () => {
    FakeMutationObserver.reset();
    const doc = createFakeDocument();
    const container = doc.createElement("div");
    doc.body.appendChild(container);

    const handle = rendererBundle.mountEssentialsRenderer({
      document: doc,
      messageContainer: container,
      config: {
        directLink: false,
        customBrowserPath: "",
        windowOnTop: false,
        markdownRender: true,
        uiDeclutter: false,
        demoPrivacyMode: false,
        quietUpdate: false,
      },
      MutationObserverCtor: FakeMutationObserver,
    });

    const evilMsg = doc.createElement("div");
    evilMsg.setAttribute("data-y7nt-md-source", "1");
    evilMsg.textContent = [
      "<script>alert(1)</script>",
      "<img src=x onerror=alert(1)>",
      "[bad1](javascript:alert(1))",
      "[bad2](file:///etc/passwd)",
      "[bad3](data:text/html,<script>alert(1)</script>)",
      '[attr](https://example.com/" onclick="alert(1))',
    ].join("\n");
    container.appendChild(evilMsg);
    FakeMutationObserver.instances[0].triggerAdded([evilMsg]);

    assert.equal(findElements(evilMsg, (e) => e.tagName === "SCRIPT").length, 0);
    assert.equal(findElements(evilMsg, (e) => e.tagName === "IMG").length, 0);
    const anchors = findElements(evilMsg, (e) => e.tagName === "A");
    for (const a of anchors) {
      const href = a.getAttribute("href") ?? "";
      assert.ok(href.startsWith("https://"), `Unexpected anchor href: ${href}`);
      assert.equal(a.getAttribute("onclick"), null);
      assert.equal(a.getAttribute("onerror"), null);
      assert.equal(a.getAttribute("rel"), "noopener noreferrer");
    }
    assert.ok(evilMsg.textContent.includes("<script>alert(1)</script>"));
    assert.ok(evilMsg.textContent.includes("javascript:alert(1)"));

    handle.dispose();
  });
});

describe("ui-declutter CSS & Demo Privacy blur mode", () => {
  it("injects pure declutter CSS and toggles Demo Privacy via Ctrl+Shift+P with clean teardown", () => {
    const doc = createFakeDocument();
    const handle = rendererBundle.mountEssentialsRenderer({
      document: doc,
      messageContainer: null,
      config: {
        directLink: false,
        customBrowserPath: "",
        windowOnTop: false,
        markdownRender: false,
        uiDeclutter: true,
        demoPrivacyMode: true,
        quietUpdate: false,
      },
    });

    const declutterStyle = doc.getElementById("y7nt-essentials-declutter-css");
    assert.ok(declutterStyle);
    assert.ok(declutterStyle.textContent.includes("display: none !important"));

    const privacyStyle = doc.getElementById("y7nt-essentials-demo-privacy-css");
    assert.ok(privacyStyle);
    assert.ok(privacyStyle.textContent.includes("filter: blur("));
    assert.equal(doc.documentElement.getAttribute("data-y7nt-demo-privacy"), "on");

    // Non-matching hotkey ignored
    const other = doc.dispatchEvent({
      type: "keydown",
      key: "p",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    });
    assert.equal(other.defaultPrevented, false);
    assert.equal(doc.documentElement.getAttribute("data-y7nt-demo-privacy"), "on");

    // Ctrl+Shift+P toggles off
    const toggleOff = doc.dispatchEvent({
      type: "keydown",
      key: "P",
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      altKey: false,
    });
    assert.equal(toggleOff.defaultPrevented, true);
    assert.equal(doc.documentElement.getAttribute("data-y7nt-demo-privacy"), null);

    // Cmd+Shift+P toggles back on
    const toggleOn = doc.dispatchEvent({
      type: "keydown",
      key: "p",
      ctrlKey: false,
      metaKey: true,
      shiftKey: true,
      altKey: false,
    });
    assert.equal(toggleOn.defaultPrevented, true);
    assert.equal(doc.documentElement.getAttribute("data-y7nt-demo-privacy"), "on");

    handle.dispose();
    assert.equal(doc.getElementById("y7nt-essentials-declutter-css"), null);
    assert.equal(doc.getElementById("y7nt-essentials-demo-privacy-css"), null);
    assert.equal(doc.documentElement.getAttribute("data-y7nt-demo-privacy"), null);
    assert.equal((doc.listeners.get("keydown") ?? []).length, 0);
  });
});

describe("quiet-update targeted IPC filter", () => {
  it("suppresses only local update-nag packets on exact allowlisted channels", async () => {
    const mock = createMockContext({
      directLink: false,
      customBrowserPath: "",
      windowOnTop: false,
      markdownRender: false,
      uiDeclutter: false,
      demoPrivacyMode: false,
      quietUpdate: true,
    });
    const handle = mainBundle.mountEssentialsMain(mock.ctx, { electron: createFakeElectron() });

    assert.ok(mock.ipc.transforms.length > 0);
    assert.equal(
      mock.ipc.transforms.some((t) => t.channel === "*"),
      false,
      "Must never register wildcard '*' transform",
    );

    const dropped = await mock.ipc.emit({
      channel: "nodeIKernelUpdaterService/showUpdateDialog",
      direction: "down",
      args: [{ version: "9.9.99" }],
      timestamp: Date.now(),
    });
    assert.equal(dropped.action, "drop");

    const manualPass = await mock.ipc.emit({
      channel: "nodeIKernelUpdaterService/showUpdateDialog",
      direction: "down",
      args: [{ version: "9.9.99", userInitiated: true }],
      timestamp: Date.now(),
    });
    assert.equal(manualPass.action, "pass");

    const unrelatedPass = await mock.ipc.emit({
      channel: "nodeIKernelMsgService/onRecvMsg",
      direction: "down",
      args: [{ msg: "hi" }],
      timestamp: Date.now(),
    });
    assert.equal(unrelatedPass.action, "pass");

    await handle.dispose();
    assert.equal(mock.ipc.transforms.length, 0);
  });
});

describe("activate/deactivate lifecycle, hot config reload, and preload bridge", () => {
  it("activates, reacts to config changes, and deactivates cleanly via ctx.effect", async () => {
    const mock = createMockContext({
      directLink: true,
      customBrowserPath: "",
      windowOnTop: true,
      markdownRender: true,
      uiDeclutter: false,
      demoPrivacyMode: false,
      quietUpdate: true,
    });

    mainBundle.activate(mock.ctx);
    assert.ok(mock.ipc.transforms.length > 0);
    assert.equal(mock.windowDestroyedListeners.length, 1);

    // Disable all main-process features live
    await mock.ctx.config.patch({
      directLink: false,
      windowOnTop: false,
      quietUpdate: false,
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(mock.ipc.transforms.length, 0);
    assert.equal(mock.windowDestroyedListeners.length, 0);
    assert.equal(mock.sentMessages.length, 1);
    assert.equal(mock.sentMessages[0].channel, "y7nt-essentials:config:updated");

    // Re-enable quietUpdate then deactivate via ctx.effect
    await mock.ctx.config.patch({ quietUpdate: true });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(mock.ipc.transforms.length > 0);

    await mainBundle.deactivate();
    assert.equal(mock.ipc.transforms.length, 0);
    assert.equal(mock.configListeners.length, 0);
    // Double dispose via ctx.effect is idempotent
    await mock.runEffectsLifo();
  });

  it("toolkit bridge blocks unsafe URLs before invoking IPC, tags styles, and honors AbortSignal", async () => {
    const invoked = [];
    const listeners = new Map();
    const toolkit = {
      async invoke(channel, ...args) {
        invoked.push({ channel, args });
        if (channel === "y7nt-essentials:window-pin:toggle") return true;
        if (channel === "y7nt-essentials:window-pin:get-state") return true;
        if (channel === "y7nt-essentials:config:get") {
          return {
            directLink: true,
            windowOnTop: true,
            markdownRender: true,
            uiDeclutter: true,
            demoPrivacyMode: true,
            quietUpdate: true,
          };
        }
        return { ok: true, url: args[0], via: "shell" };
      },
      on(channel, fn) {
        listeners.set(channel, fn);
        return () => {
          if (listeners.get(channel) === fn) listeners.delete(channel);
        };
      },
    };
    const bridge = rendererBundle.createBridgeFromToolkit(toolkit);

    const blocked = await bridge.openDirectLink("javascript:alert(1)");
    assert.equal(blocked.ok, false);
    assert.equal(invoked.length, 0);

    const allowed = await bridge.openDirectLink(
      "https://c.pc.qq.com/middlem.html?pfurl=https%3A%2F%2Fexample.com",
    );
    assert.equal(allowed.ok, true);
    assert.equal(invoked[0].channel, "y7nt-essentials:direct-link:open");
    assert.equal(invoked[0].args[0], "https://example.com/");

    assert.equal(await bridge.toggleWindowPin(), true);
    assert.equal(await bridge.getWindowPinState(), true);
    const cfg = await bridge.getConfig();
    assert.equal(cfg.directLink, true);

    let received;
    const unsub = bridge.onConfigUpdated((next) => {
      received = next;
    });
    listeners.get("y7nt-essentials:config:updated")?.({ uiDeclutter: true });
    assert.equal(received.uiDeclutter, true);
    unsub();
    assert.equal(listeners.has("y7nt-essentials:config:updated"), false);

    // Verify activate(toolkit, { signal }) tags all 3 style tags and cleans up on deactivate
    const doc = createFakeDocument();
    doc.childNodes.push(doc.documentElement);
    const msgContainer = doc.createElement("div");
    msgContainer.setAttribute("class", "chat-msg-area");
    msgContainer.setAttribute("data-y7nt-message-container", "1");
    doc.body.appendChild(msgContainer);
    const prevDoc = globalThis.document;
    globalThis.document = doc;
    try {
      const ac = new AbortController();
      await rendererBundle.activate(toolkit, { signal: ac.signal });
      for (const id of [
        "y7nt-essentials-markdown-css",
        "y7nt-essentials-declutter-css",
        "y7nt-essentials-demo-privacy-css",
      ]) {
        const el = doc.getElementById(id);
        assert.ok(el, `${id} must be mounted`);
        assert.equal(el.getAttribute("data-y7nt-plugin"), "y7nt-essentials");
      }

      rendererBundle.deactivate();
      for (const id of [
        "y7nt-essentials-markdown-css",
        "y7nt-essentials-declutter-css",
        "y7nt-essentials-demo-privacy-css",
      ]) {
        assert.equal(doc.getElementById(id), null, `${id} must be removed on deactivate`);
      }

      // Already-aborted signal must not mount anything
      const aborted = new AbortController();
      aborted.abort();
      await rendererBundle.activate(toolkit, { signal: aborted.signal });
      assert.equal(doc.getElementById("y7nt-essentials-declutter-css"), null);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("rejects SMB UNC browser executable paths via openExternal", async () => {
    const mock = createMockContext({
      directLink: true,
      customBrowserPath: "\\\\server\\share\\browser.exe",
      windowOnTop: false,
      markdownRender: false,
      uiDeclutter: false,
      demoPrivacyMode: false,
      quietUpdate: false,
    });
    const handle = mainBundle.mountEssentialsMain(mock.ctx, {
      electron: createFakeElectron(),
      isExistingFile: () => true,
    });
    try {
      const unc = await handle.openExternal("https://example.com");
      assert.equal(unc.ok, false);
      assert.equal(unc.reason, "browser-path-unc-disallowed");

      await mock.ctx.config.patch({ customBrowserPath: "//server/share/browser" });
      await new Promise((r) => setTimeout(r, 10));
      const uncPosix = await handle.openExternal("https://example.com");
      assert.equal(uncPosix.ok, false);
      assert.equal(uncPosix.reason, "browser-path-unc-disallowed");
    } finally {
      await handle.dispose();
    }
  });

  it("attaches markdown lazily when message container appears after mount", () => {
    const doc = createFakeDocument();
    const observers = [];
    class FakeLazyObserver {
      constructor(cb) {
        this.cb = cb;
        this.disconnected = false;
        observers.push(this);
      }
      observe() {}
      disconnect() {
        this.disconnected = true;
      }
    }
    const handle = rendererBundle.mountEssentialsRenderer({
      document: doc,
      config: {
        directLink: false,
        customBrowserPath: "",
        windowOnTop: false,
        markdownRender: true,
        uiDeclutter: false,
        demoPrivacyMode: false,
        quietUpdate: false,
      },
      MutationObserverCtor: FakeLazyObserver,
    });
    assert.equal(observers.length, 1);
    assert.equal(observers[0].disconnected, false);
    handle.dispose();
    assert.equal(observers[0].disconnected, true);
  });
});
